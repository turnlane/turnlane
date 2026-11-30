/**
 * 空き時間を送る（ux-mvp 4.25、m2-api.md 46 章）の E2E。dev-board --lang ja（今は 2026-10-02（金）13:20 JST、偽のカレンダー）:
 *
 * 1. デイビューの上部の「空き」を押すと小さな画面が開き、文は `GET /api/free-slots`（今日から 7 日・30 分以上）と同じ
 * 2. 期間（3 日）・最低の長さ（60 分）・時間帯の行を選ぶと、その場で文が変わる。日付の指定は 31 日まで
 * 3. 文は手で直せて、⌘⏎（コピー）で直した文がクリップボードに入り、画面が閉じる
 * 4. ⌘K の「空き時間を送る」と ⇧F でも開き、Esc で閉じる
 * 5. 文に予定の題は入らない
 * 6. 上部バーの「空き時間」（「記録」の隣）を押しても、キー（Tab で届いて Enter）でも開き、今日から 7 日・30 分で始まる。
 *    ボード・デイビュー以外（自分の番）にも出る。1024px でも上部バーがあふれない
 *
 * TURNLANE_E2E_SHOTS=<dir> なら、日本語の明るい・英語の暗い で画面と上部バーを撮る
 */
import { join } from "node:path";
import type { Page } from "playwright";
import type { BoardResponse, FreeSlotsResponse } from "../packages/core/src/api/index.ts";
import type { Ctx, Suite } from "./harness.ts";

/** 上部バーだけを撮る */
async function shootHeader(page: Page, name: string) {
  const dir = process.env.TURNLANE_E2E_SHOTS;
  if (!dir) return;
  await page.waitForTimeout(250);
  await page
    .locator("header")
    .first()
    .screenshot({ path: join(dir, `free-header-${name}.png`) });
}

/** 上部バーがあふれていないか（折り返さず、はみ出したら省く。D-193 B-1）と、「空き時間」がバーの中に見えているか */
async function headerFits(page: Page): Promise<{ ok: boolean; detail: string }> {
  return page.evaluate(() => {
    const h = document.querySelector("header") as HTMLElement;
    const b = document.querySelector('[data-testid="open-free"]') as HTMLElement | null;
    if (!b) return { ok: false, detail: "no button" };
    const hr = h.getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const ok =
      h.scrollWidth <= h.clientWidth + 1 &&
      br.left >= hr.left &&
      br.right <= hr.right &&
      br.width > 0;
    return { ok, detail: `${h.scrollWidth}/${h.clientWidth} omit=${h.dataset.omit}` };
  });
}

/**
 * Tab で上部バーの「空き時間」まで進める。WebKit（macOS の既定）は Tab でボタンに止まらず、⌥Tab で止まる
 * （システム設定の「キーボードナビゲーション」がオンなら Tab で止まる）
 */
async function tabTo(page: Page, testId: string, max = 60): Promise<boolean> {
  const webkit = page.context().browser()?.browserType().name() === "webkit";
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(webkit ? "Alt+Tab" : "Tab");
    const at = await page.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    if (at === testId) return true;
  }
  return false;
}

async function shoot(page: Page, name: string) {
  const dir = process.env.TURNLANE_E2E_SHOTS;
  if (!dir) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(dir, `free-${name}.png`) });
}

const dialog = '[data-testid="free-dialog"]';
const area = '[data-testid="free-text"]';

/** 文の欄が want になるまで待つ */
async function textBecomes(page: Page, want: string, ms = 4000): Promise<string> {
  const end = Date.now() + ms;
  let v = await page.locator(area).inputValue();
  while (v !== want && Date.now() < end) {
    await page.waitForTimeout(100);
    v = await page.locator(area).inputValue();
  }
  return v;
}

async function run(t: Ctx) {
  const { page, board } = t;
  await page.setViewportSize({ width: 1440, height: 900 });
  // クリップボードに書いた文を見る
  await page.addInitScript(() => {
    const g = globalThis as unknown as { __copied: string | null };
    g.__copied = null;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (s: string) => {
          g.__copied = s;
          return Promise.resolve();
        },
      },
    });
  });
  const free = (q: string) => board.api<FreeSlotsResponse>("GET", `/free-slots?${q}`);

  const def = await free("lang=ja");
  t.check(
    "API: 7 days from today, at least 30 min",
    def.from === def.today && def.minMinutes === 30,
  );
  t.check("API: some free time in the next 7 days", def.days.length > 0, def.text);
  const b = await board.api<BoardResponse>("GET", `/board?from=${def.from}&to=${def.to}`);
  const titles = b.days
    .flatMap((d) => d.events.map((e) => e.title))
    .filter((x): x is string => x !== null && x.length > 2);
  t.check(
    "API: no event titles in the text",
    titles.length > 0 && titles.every((x) => !def.text.includes(x)),
    titles.join(", "),
  );

  // 1. デイビューの上部の「空き」から開く
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fday"));
  await page.waitForSelector('[data-testid="day-free"]', { timeout: 15000 });
  await page.waitForTimeout(300);
  await page.locator('[data-testid="day-free"]').click();
  await page.waitForSelector(dialog, { timeout: 3000 });
  t.check(
    "dialog: opens from Free in the day view with the same text as the API",
    (await textBecomes(page, def.text)) === def.text,
  );
  await shoot(page, "ja-light-7days");

  // 2. 3 日・60 分・時間帯
  await page.locator('[data-testid="free-range"] [data-value="3"]').click();
  await page.locator('[data-testid="free-min"] [data-value="60"]').click();
  await page.locator('[data-testid="free-tz"]').check();
  const three = await free("days=3&min=60&lang=ja&tz=1");
  t.check(
    "dialog: 3 days, 60 min and the time zone line change the text in place",
    (await textBecomes(page, three.text)) === three.text &&
      three.text.endsWith("時間帯: Asia/Tokyo (GMT+9)"),
    await page.locator(area).inputValue(),
  );
  await shoot(page, "ja-light-3days-60");

  // 日付の指定（31 日まで）
  await page.locator('[data-testid="free-range"] [data-value="custom"]').click();
  await page.waitForSelector('[data-testid="free-from"]');
  await page.locator('[data-testid="free-to"]').fill("2026-11-30");
  await page.waitForTimeout(300);
  const tooLong = await page.locator(area).inputValue();
  t.check(
    "dialog: more than 31 days is not asked and says why",
    tooLong.includes("31 日まで") && (await page.locator('[data-testid="free-copy"]').isDisabled()),
    tooLong,
  );
  await page.locator('[data-testid="free-to"]').fill("2026-10-09");
  const custom = await free("from=2026-10-02&to=2026-10-09&min=60&lang=ja&tz=1");
  t.check(
    "dialog: picked dates give the same text as the API",
    (await textBecomes(page, custom.text)) === custom.text,
    await page.locator(area).inputValue(),
  );

  // 3. 手で直して ⌘⏎ でコピー
  await page.locator(area).fill(`来週なら\n${custom.text}`);
  await page.locator(area).press("Meta+Enter");
  await page.waitForSelector(dialog, { state: "detached", timeout: 3000 }).catch(() => {});
  const copied = await page.evaluate(
    () => (globalThis as unknown as { __copied: string | null }).__copied,
  );
  t.check("copy: the edited text is copied", copied === `来週なら\n${custom.text}`, String(copied));
  t.check("copy: the dialog closes", (await page.locator(dialog).count()) === 0);

  // 4. ⌘K と ⇧F、Esc
  await page.keyboard.press("Meta+k");
  await page.getByTestId("command-palette").waitFor({ timeout: 3000 });
  await page.keyboard.type("空き時間");
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  t.check(
    "palette: “空き時間を送る” opens it",
    await page
      .waitForSelector(dialog, { timeout: 3000 })
      .then(() => true)
      .catch(() => false),
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector(dialog, { state: "detached", timeout: 2000 }).catch(() => {});
  t.check("Esc closes it", (await page.locator(dialog).count()) === 0);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Shift+F");
  t.check(
    "key: ⇧F opens it (back to 7 days)",
    await page
      .waitForSelector(dialog, { timeout: 3000 })
      .then(() => true)
      .catch(() => false),
  );
  t.check("key: back to the defaults", (await textBecomes(page, def.text)) === def.text);
  await page.keyboard.press("Escape");
  await page.waitForSelector(dialog, { state: "detached", timeout: 2000 }).catch(() => {});

  // 6. 上部バーの「空き時間」: 「記録」の直後・「新規」の前
  const order = await page.evaluate(() =>
    [...document.querySelectorAll("header [data-testid]")]
      .map((e) => e.getAttribute("data-testid"))
      .filter((x) => x === "open-record" || x === "open-free" || x === "new-button"),
  );
  t.check(
    "header: Free time sits right after Record, before New",
    order.join(",") === "open-record,open-free,new-button",
    order.join(","),
  );
  await shootHeader(page, "ja-light");
  await page.getByTestId("open-free").click();
  t.check(
    "header: clicking Free time opens it with 7 days from today",
    (await page
      .waitForSelector(dialog, { timeout: 3000 })
      .then(() => true)
      .catch(() => false)) && (await textBecomes(page, def.text)) === def.text,
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector(dialog, { state: "detached", timeout: 2000 }).catch(() => {});
  // キーで届く: Tab で進めて Enter
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  const reached = await tabTo(page, "open-free");
  t.check(
    "header: Tab reaches Free time (with the focus ring)",
    reached &&
      (await page.evaluate(() => document.activeElement?.matches(":focus-visible") ?? false)),
  );
  await page.keyboard.press("Enter");
  t.check(
    "header: Enter on Free time opens it",
    await page
      .waitForSelector(dialog, { timeout: 3000 })
      .then(() => true)
      .catch(() => false),
  );
  await page.keyboard.press("Escape");
  await page.waitForSelector(dialog, { state: "detached", timeout: 2000 }).catch(() => {});
  // ボード・デイビュー以外（自分の番）でも出て、開く
  await page.goto(`${board.base}/queue`);
  await page.waitForSelector('[data-testid="open-free"]', { timeout: 10000 });
  t.check(
    "header: Your turn has Free time but no Record",
    (await page.getByTestId("open-record").count()) === 0,
  );
  await page.getByTestId("open-free").click();
  t.check(
    "header: Free time opens it from Your turn too",
    (await page
      .waitForSelector(dialog, { timeout: 3000 })
      .then(() => true)
      .catch(() => false)) && (await textBecomes(page, def.text)) === def.text,
  );
  await page.keyboard.press("Escape");
  // 狭い幅（最小 1024px）: あふれない
  for (const path of ["/day", "/board", "/queue"]) {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(`${board.base}${path}`);
    await page.waitForSelector('[data-testid="open-free"]', { timeout: 10000 });
    await page.waitForTimeout(400);
    const fit = await headerFits(page);
    t.check(`header: fits at 1024px on ${path} (ja)`, fit.ok, fit.detail);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // 英語・暗い
  await board.api("PUT", "/settings/ui", { language: "en", theme: "dark" });
  await page.goto(`${board.base}/day`);
  await page.waitForSelector('[data-testid="day-free"]', { timeout: 15000 });
  await page.waitForTimeout(300);
  await page.locator('[data-testid="day-free"]').click();
  await page.waitForSelector(dialog, { timeout: 3000 });
  const en = await free("lang=en");
  t.check("en: English text", (await textBecomes(page, en.text)) === en.text, en.text);
  await shoot(page, "en-dark-7days");
  await page.locator('[data-testid="free-range"] [data-value="14"]').click();
  await page.locator('[data-testid="free-min"] [data-value="90"]').click();
  await page.locator('[data-testid="free-tz"]').check();
  const en14 = await free("days=14&min=90&lang=en&tz=1");
  t.check("en: 14 days, 90 min", (await textBecomes(page, en14.text)) === en14.text, en14.text);
  await shoot(page, "en-dark-14days-90");
  await page.keyboard.press("Escape");
  await page.waitForSelector(dialog, { state: "detached", timeout: 2000 }).catch(() => {});
  await shootHeader(page, "en-dark");
  for (const path of ["/day", "/board"]) {
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(`${board.base}${path}`);
    await page.waitForSelector('[data-testid="open-free"]', { timeout: 10000 });
    await page.waitForTimeout(400);
    const fit = await headerFits(page);
    t.check(`header: fits at 1024px on ${path} (en)`, fit.ok, fit.detail);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await board.api("PUT", "/settings/ui", { language: "ja", theme: "light" });
}

export const freeTextSuite: Suite = {
  name: "free-text",
  args: ["--lang", "ja"],
  run,
};
