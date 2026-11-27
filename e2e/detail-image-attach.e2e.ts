/**
 * 指示に画像を添える（ADR 0029、ux-mvp 4.24 の追記）の E2E（dev-board --design instruct --lang en）。画像は合成のバイト列。
 *
 * - 広げた画面の次の指示の欄に画像を落とすと、ドラッグ中は破線の枠と「Drop to attach the image」、落とすとカーソルの位置に
 *   画像のパスが入る（デーモンが一時 HOME の下に 0600 で書いたもの。パスに空白が無い）
 * - 欄で画像を貼る（⌘V の paste のイベント）と、カーソルの位置にもう 1 つのパスが入る
 * - 画像でないもの・中身が画像でないもの・10MB を超えるものは入れず、分かる言葉を出す。文字を打つと消える
 * - 細い詳細パネルの欄にも落とせる
 * - ⌘⏎ で今までどおり送れる（送った印）
 *
 * TURNLANE_E2E_SHOTS=<dir> なら明るい・暗い × 落とす途中・入った後・失敗 のスクリーンショットを残す
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import type { Ctx, Suite } from "./harness.ts";

const A = "Three-day board column widths";

const shots = () => process.env.TURNLANE_E2E_SHOTS;

async function shoot(page: Page, name: string) {
  const dir = shots();
  if (!dir) return;
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((x) => {
      document.documentElement.dataset.theme = x;
    }, theme);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(dir, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

/** 合成のファイル（種類と中身）。bytes は先頭のバイト、size まで 0 で埋める */
interface FakeFile {
  name: string;
  type: string;
  head: number[];
  size?: number;
}
const PNG: FakeFile = {
  name: "screenshot one.png",
  type: "image/png",
  head: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  size: 64,
};
const GIF: FakeFile = {
  name: "pasted.gif",
  type: "image/gif",
  head: [...Buffer.from("GIF89a")],
  size: 32,
};

/** DataTransfer にファイルを入れた JSHandle（ページの中で作る） */
function transfer(page: Page, files: FakeFile[]) {
  return page.evaluateHandle((fs) => {
    const dt = new DataTransfer();
    for (const f of fs) {
      const b = new Uint8Array(f.size ?? f.head.length);
      b.set(f.head);
      dt.items.add(new File([b], f.name, { type: f.type }));
    }
    return dt;
  }, files);
}

async function drag(zone: Locator, page: Page, files: FakeFile[]) {
  const dt = await transfer(page, files);
  await zone.dispatchEvent("dragenter", { dataTransfer: dt });
  await zone.dispatchEvent("dragover", { dataTransfer: dt });
  return dt;
}

async function drop(zone: Locator, page: Page, files: FakeFile[]) {
  const dt = await drag(zone, page, files);
  await zone.dispatchEvent("drop", { dataTransfer: dt });
}

const PATH_RE = /\/[^\s]*\/turnlane-devboard-[^\s/]+\/images\/img-\d{13}-[0-9a-f]{12}\.(png|gif)/g;

async function waitValue(input: Locator, pred: (v: string) => boolean, ms = 10000) {
  const deadline = Date.now() + ms;
  let v = await input.inputValue();
  while (!pred(v) && Date.now() < deadline) {
    await input.page().waitForTimeout(100);
    v = await input.inputValue();
  }
  return v;
}

async function run(t: Ctx) {
  const { page, board } = t;
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  const days = await board.api<{ days: { items: { id: string; title: string | null }[] }[] }>(
    "GET",
    "/work-items",
  );
  const id = days.days.flatMap((d) => d.items).find((x) => x.title === A)?.id ?? "";
  const card = page.locator(`[data-kind="ai"][data-id="${id}"]`).first();
  await card.waitFor({ timeout: 15000 });
  await card.click({ force: true });
  const panel = page.getByTestId("ai-panel");
  await panel.waitFor({ timeout: 10000 });

  // 細い詳細パネルの欄にも落とせる
  const pZone = panel.getByTestId("ai-instruct");
  const pInput = panel.getByTestId("ai-instruct-input");
  await pInput.waitFor({ timeout: 10000 });
  await drop(pZone, page, [PNG]);
  const pv = await waitValue(pInput, (v) => /img-\d{13}/.test(v));
  t.check(
    "dropping an image on the panel's box inserts its path",
    /img-\d{13}-[0-9a-f]{12}\.png/.test(pv),
    pv,
  );
  await pInput.fill("");

  // 広げる
  await panel.getByTestId("detail-expand").click();
  const overlay = page.getByTestId("detail-overlay");
  await overlay.waitFor({ timeout: 5000 });
  const zone = overlay.getByTestId("ai-instruct");
  const input = overlay.getByTestId("ai-instruct-input");
  await input.waitFor({ timeout: 10000 });
  const hint = await zone.innerText();
  t.check(
    "the expanded box says images can be dropped or pasted",
    hint.includes("Drop or ⌘V an image"),
    hint,
  );

  await input.fill("Match this layout: ");
  // ドラッグ中: 破線の枠と札
  const dt = await drag(zone, page, [PNG]);
  const label = overlay.getByTestId("ai-instruct-drop");
  await label.waitFor({ timeout: 3000 }).catch(() => {});
  t.check(
    "while dragging, the box shows a dashed frame and Drop to attach the image",
    (await label.count()) === 1 &&
      (await label.innerText()).includes("Drop to attach the image") &&
      ((await input.getAttribute("class")) ?? "").includes("border-dashed"),
  );
  await shoot(page, "dragging");
  await zone.dispatchEvent("drop", { dataTransfer: dt });
  const v1 = await waitValue(input, (v) => /img-\d{13}/.test(v));
  const paths1 = v1.match(PATH_RE) ?? [];
  t.check(
    "dropping inserts the image path at the cursor",
    v1.startsWith("Match this layout: /") && paths1.length === 1,
    v1,
  );
  t.check("the drop frame goes away", (await label.count()) === 0);
  const p1 = paths1[0] ?? "";
  let mode = 0;
  try {
    mode = statSync(p1).mode & 0o777;
  } catch {}
  t.check("the image is written owner-only (0600)", mode === 0o600, mode.toString(8));
  t.check(
    "the path has no spaces and does not use the original name",
    !/\s/.test(p1) && !p1.includes("screenshot"),
    p1,
  );

  // 貼る（入力欄で ⌘V。ここでは paste のイベントを送る）: カーソルの位置に入る
  await input.focus();
  await page.keyboard.press("End");
  await page.keyboard.type("and ");
  const pdt = await transfer(page, [GIF]);
  await input.evaluate((el, d) => {
    const ev = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: d as DataTransfer,
    });
    el.dispatchEvent(ev);
  }, pdt);
  const v2 = await waitValue(input, (v) => (v.match(PATH_RE) ?? []).length === 2);
  t.check(
    "pasting an image inserts its path at the cursor",
    /and \/\S+\.gif $/.test(v2) && (v2.match(PATH_RE) ?? []).length === 2,
    v2,
  );
  await page.keyboard.type("thanks");
  t.check(
    "the cursor stays after the path, so typing goes on",
    (await input.inputValue()).endsWith(".gif thanks"),
  );
  await shoot(page, "attached");

  // 画像でないもの
  const before = await input.inputValue();
  await drop(zone, page, [
    { name: "notes.txt", type: "text/plain", head: [...Buffer.from("hello")] },
  ]);
  const err = overlay.getByTestId("ai-instruct-image-error");
  await err.waitFor({ timeout: 5000 }).catch(() => {});
  t.check(
    "a non-image file is refused with a clear message",
    (await err.count()) === 1 && (await err.innerText()).includes("Only images can be attached"),
  );
  t.check("nothing is inserted for it", (await input.inputValue()) === before);
  await shoot(page, "error");
  // 打つと消える
  await input.focus();
  await page.keyboard.type(".");
  t.check("typing clears the message", (await err.count()) === 0);

  // 中身が画像でない（種類だけ png）: デーモンが中身で断る
  await drop(zone, page, [
    { name: "fake.png", type: "image/png", head: [...Buffer.from("%PDF-1.7")] },
  ]);
  await err.waitFor({ timeout: 5000 }).catch(() => {});
  t.check(
    "a file that is not really an image is refused by the daemon",
    (await err.count()) === 1 && (await err.innerText()).includes("Only images can be attached"),
  );
  // 10MB を超える
  await drop(zone, page, [{ ...PNG, name: "big.png", size: 10 * 1024 * 1024 + 1 }]);
  await page.waitForTimeout(200);
  t.check(
    "an image over 10 MB is refused",
    (await err.count()) === 1 && (await err.innerText()).includes("too large"),
    (await err.count()) ? await err.innerText() : "",
  );

  // 送るのは今までどおり
  await input.focus();
  await page.keyboard.press("Meta+Enter");
  const sent = overlay.getByTestId("ai-instruct-sent");
  await sent.waitFor({ timeout: 10000 }).catch(() => {});
  t.check("Cmd+Enter sends the instruction with the paths as before", (await sent.count()) === 1);
}

export const detailImageAttachSuite: Suite = {
  name: "detail-image-attach",
  args: ["--design", "instruct", "--lang", "en"],
  run,
};
