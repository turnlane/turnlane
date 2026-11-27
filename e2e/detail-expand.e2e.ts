/**
 * AI の作業の詳細を広げる（ux-mvp 4.24）の E2E。
 *
 * - detail-expand（dev-board --design instruct --lang en）: 最後の返答の見出しの「広げる」、入力欄の中の f は広げない、
 *   パネルで書きかけた文が広げた画面に出る（共有）、返答の全文と本文の幅・文字の大きさ、背景は inert、広いと右の列・
 *   狭いと下、⌘⏎ で送る → 送った印、取り込みの後はその場で「動作中です」に変わる、Esc で閉じてフォーカスが「広げる」へ戻る。
 *   終わったセッションは送れない理由と「端末で開く」
 * - detail-expand-wait（--design answer）: 待ちの項目を f で広げると、中に問いの全文、下に選択肢と入力欄。選んだ番号は
 *   閉じてもパネルの「答える」に残る。送れない端末は理由と「開く」、許可待ちは「許可する」
 * - detail-expand-ask（--design instruct。端末のセッションのカードに図つきの問いを開く）: 図つきの問いのある項目では f は問いを広げる（問いが先）。詳細の「広げる」は押せて、
 *   下に「問いを広げる」
 *
 * TURNLANE_E2E_SHOTS=<dir> なら明るい・暗い × 広い・狭い × 次の指示・待ち・送れない のスクリーンショットを残す
 */
import { join } from "node:path";
import type { Page } from "playwright";
import type { AskCreateResponse } from "../packages/core/src/api/index.ts";
import type { Ctx, Suite } from "./harness.ts";

const A = "Three-day board column widths";
const B = "Deploy guide";

const shots = () => process.env.TURNLANE_E2E_SHOTS;

/** 明るい・暗い × 広い（1440）・狭い（960）で撮る。撮った後は明るい・1440 に戻す */
async function shoot(page: Page, name: string) {
  const dir = shots();
  if (!dir) return;
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((x) => {
      document.documentElement.dataset.theme = x;
    }, theme);
    for (const w of [1440, 960]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(dir, `${name}-${theme}-${w}.png`) });
    }
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function idOf(t: Ctx, title: string): Promise<string> {
  const days = await t.board.api<{ days: { items: { id: string; title: string | null }[] }[] }>(
    "GET",
    "/work-items",
  );
  return days.days.flatMap((d) => d.items).find((x) => x.title === title)?.id ?? "";
}

async function openCard(t: Ctx, title: string) {
  const card = t.page.locator(`[data-kind="ai"][data-id="${await idOf(t, title)}"]`).first();
  await card.waitFor({ timeout: 15000 });
  await card.click({ force: true });
  await t.page.getByTestId("ai-panel").waitFor({ timeout: 10000 });
}

async function runInstruct(t: Ctx) {
  const { page, board } = t;
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  await openCard(t, A);
  const panel = page.getByTestId("ai-panel");
  const overlay = page.getByTestId("detail-overlay");
  const expand = panel.getByTestId("detail-expand");
  await expand.waitFor({ timeout: 10000 });
  const head = await panel.getByTestId("ai-last-reply").locator("h3").boundingBox();
  const eb = await expand.boundingBox();
  t.check(
    "the Expand button sits to the right of the Last reply heading",
    !!head &&
      !!eb &&
      eb.x > head.x &&
      Math.abs(eb.y + eb.height / 2 - (head.y + head.height / 2)) < 6,
    JSON.stringify({ head, eb }),
  );
  t.check("its accessible name is Expand", (await expand.getAttribute("aria-label")) === "Expand");

  // パネルで書きかける。入力欄の中の f は文字になり、広げない
  const pInput = panel.getByTestId("ai-instruct-input");
  await pInput.waitFor({ timeout: 10000 });
  await pInput.click();
  await page.keyboard.type("draft from the panel f");
  await page.waitForTimeout(200);
  t.check("f inside the text box types an f and does not expand", (await overlay.count()) === 0);

  // 欄の外の f で広げる
  await expand.focus();
  await page.keyboard.press("f");
  await overlay.waitFor({ timeout: 5000 });
  t.check(
    "f outside the text box opens the expanded view as a modal dialog",
    (await overlay.getAttribute("role")) === "dialog" &&
      (await overlay.getAttribute("aria-modal")) === "true",
  );
  const titleId = await overlay.getAttribute("aria-labelledby");
  const title = titleId ? await page.locator(`[id="${titleId}"]`).innerText() : "";
  t.check("the dialog is labelled by the item's title", title.length > 0, title);
  t.check(
    "the background is inert",
    await page.evaluate(() => document.getElementById("root")?.hasAttribute("inert") ?? false),
  );
  const state = await overlay.getByTestId("detail-overlay-state").innerText();
  const pState = await panel
    .getByTestId("ai-state")
    .locator("span.font-medium")
    .first()
    .innerText();
  t.check(
    "the head shows the same state words as the panel",
    state.includes(pState),
    `${state} / ${pState}`,
  );
  t.check(
    "the head has the panel's open action",
    (await overlay.getByTestId("detail-overlay-primary").count()) === 1,
  );
  const oInput = overlay.getByTestId("ai-instruct-input");
  t.check(
    "the draft typed in the panel is in the expanded text box",
    (await oInput.inputValue()) === "draft from the panel f",
    await oInput.inputValue(),
  );
  const reply = overlay.getByTestId("ai-last-reply-text");
  t.check(
    "the full last reply is shown with Markdown",
    (await reply.locator("strong").innerText()).includes("Tests pass."),
  );
  const [mainBox, footer, scroll, aside] = await Promise.all([
    overlay.getByTestId("detail-overlay-main").boundingBox(),
    overlay.getByTestId("detail-overlay-footer").boundingBox(),
    overlay.getByTestId("detail-overlay-scroll").boundingBox(),
    overlay.getByTestId("detail-overlay-aside").boundingBox(),
  ]);
  const ob = await overlay.boundingBox();
  t.check(
    "the reading column is at most 760px and centred",
    !!mainBox && mainBox.width <= 761 && mainBox.width > 600,
    JSON.stringify(mainBox),
  );
  const fs = await reply.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el.querySelector("p") ?? el).fontSize),
  );
  const pfs = await panel
    .getByTestId("ai-last-reply-text")
    .evaluate((el) => Number.parseFloat(getComputedStyle(el.querySelector("p") ?? el).fontSize));
  t.check("the reply text is not smaller than in the panel", fs >= pfs, `${fs} / ${pfs}`);
  const [fullBg, panelBg] = await Promise.all([
    reply.evaluate((el) => getComputedStyle(el).backgroundColor),
    panel.getByTestId("ai-last-reply-text").evaluate((el) => getComputedStyle(el).backgroundColor),
  ]);
  t.check(
    "expanded, the last reply is plain text; the narrow panel keeps its surface",
    fullBg === "rgba(0, 0, 0, 0)" && panelBg !== "rgba(0, 0, 0, 0)",
    `${fullBg} / ${panelBg}`,
  );
  t.check(
    "the input is pinned under the scrolling body",
    !!footer &&
      !!scroll &&
      !!ob &&
      footer.y >= scroll.y + scroll.height - 1 &&
      footer.y + footer.height <= ob.y + ob.height + 1,
    JSON.stringify({ footer, scroll, ob }),
  );
  const ib = await oInput.boundingBox();
  t.check(
    "the expanded text box starts at about 5 rows",
    !!ib && ib.height >= 90,
    JSON.stringify(ib),
  );
  t.check(
    "wide (dialog ≥ 1100px): the side column is on the right",
    !!aside && !!mainBox && !!ob && ob.width >= 1100 && aside.x > mainBox.x + mainBox.width,
    JSON.stringify({ aside, mainBox, w: ob?.width }),
  );
  await page.setViewportSize({ width: 960, height: 900 });
  await page.waitForTimeout(250);
  {
    const [m2, a2] = await Promise.all([
      overlay.getByTestId("detail-overlay-main").boundingBox(),
      overlay.getByTestId("detail-overlay-aside").boundingBox(),
    ]);
    t.check(
      "narrow: the side column continues under the body",
      !!m2 && !!a2 && a2.y >= m2.y + m2.height - 1,
      JSON.stringify({ m2, a2 }),
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // 画面のキーは背景に届かない（j で選択が動かない・パネルは閉じない）
  await overlay.getByTestId("detail-overlay-close").focus();
  await page.keyboard.press("j");
  t.check("screen keys do not reach the background", (await overlay.count()) === 1);
  let inside = true;
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    inside &&= await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="detail-overlay"]')
          ?.contains(document.activeElement) ?? false,
    );
  }
  t.check("Tab stays inside the overlay", inside);
  await oInput.fill("Now do the same for the week view");
  t.check(
    "what is typed in the expanded view is in the panel too",
    (await pInput.inputValue()) === "Now do the same for the week view",
  );
  await shoot(page, "instruct");

  // ⌘⏎ で送る → 送った印。取り込みの後は広げたままその場で「動作中です」に変わる
  const sentLine = overlay
    .getByTestId("ai-instruct-sent")
    .waitFor({ timeout: 10000 })
    .then(() => overlay.getByTestId("ai-instruct-sent").innerText())
    .catch(() => "");
  await oInput.press("Meta+Enter");
  const toast = page.getByText("Sent · Ghostty · main:1.0").first();
  await toast.waitFor({ timeout: 10000 }).catch(() => {});
  t.check("⌘⏎ sends; a toast names the tab", (await toast.count()) > 0);
  const line = await sentLine;
  t.check("the expanded view shows the sent line", /^Sent at \d{1,2}:\d{2}/.test(line), line);
  const running = overlay.locator(
    '[data-testid="ai-instruct-blocked"] [data-reason="turn_in_progress"]',
  );
  await running.waitFor({ timeout: 10000 }).catch(() => {});
  t.check(
    "while expanded, the input changes in place when the agent starts working",
    (await running.count()) === 1 && (await overlay.count()) === 1,
  );
  t.check(
    "the sent text is cleared from the shared draft",
    (await overlay.getByTestId("ai-instruct-input").count()) === 0 && (await pInput.count()) === 0,
  );
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  const back = await page.evaluate(
    () => (document.activeElement as HTMLElement | null)?.dataset.testid ?? "",
  );
  t.check(
    "Esc closes it and focus returns to the Expand button",
    (await overlay.count()) === 0 && back === "detail-expand",
    back,
  );

  // 終わったセッション: 下に送れない理由と「端末で開く」
  await page.keyboard.press("Escape");
  await openCard(t, B);
  await panel.getByTestId("detail-expand").click();
  await overlay.waitFor({ timeout: 5000 });
  const blocked = overlay.getByTestId("ai-instruct-blocked");
  await blocked.waitFor({ timeout: 10000 }).catch(() => {});
  const why = (await blocked.count()) > 0 ? await blocked.innerText() : "";
  t.check(
    "a session that can't take input: the reason and Open in terminal, no text box",
    why.includes("This session has ended") &&
      (await overlay.getByTestId("ai-instruct-open").count()) === 1 &&
      (await overlay.getByTestId("ai-instruct-input").count()) === 0,
    why,
  );
  await shoot(page, "blocked");
  await overlay.getByTestId("detail-overlay-close").click();
  await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  t.check("the close button closes it", (await overlay.count()) === 0);
}

const Q = "Three-day board column widths";
const P = "token refresh";
const G = "deploy guide";

async function runWait(t: Ctx) {
  const { page, board } = t;
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  const row = (s: string) => page.locator('[data-kind="turn"]').filter({ hasText: s }).first();
  const overlay = page.getByTestId("detail-overlay");
  await row(Q).waitFor({ timeout: 15000 });
  await row(Q).click();
  await page.getByTestId("ai-panel").waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await page.keyboard.press("f");
  await overlay.waitFor({ timeout: 5000 });
  t.check(
    "a waiting item expands with the answer input",
    (await overlay.getAttribute("data-view")) === "answer",
  );
  const q = overlay.getByTestId("answer-question");
  await q.waitFor({ timeout: 10000 }).catch(() => {});
  const qt = (await q.count()) > 0 ? await q.innerText() : "";
  t.check("the body shows the full question", qt.includes("What should I do?"), qt);
  const qStyle = await q.evaluate((el) => {
    const line = el.closest<HTMLElement>('[data-testid="detail-overlay-question"]');
    return {
      bg: getComputedStyle(el).backgroundColor,
      line: line ? getComputedStyle(line).borderLeftWidth : "",
      lineColor: line ? getComputedStyle(line).borderLeftColor : "",
    };
  });
  t.check(
    "the question is plain text (no surface) with a thin status line on the left",
    qStyle.bg === "rgba(0, 0, 0, 0)" && qStyle.line === "2px",
    JSON.stringify(qStyle),
  );
  const main = await overlay.getByTestId("detail-overlay-main").boundingBox();
  const qb = await q.boundingBox();
  t.check("the question is in the scrolling body", !!main && !!qb && qb.y >= main.y - 1);
  const footer = overlay.getByTestId("detail-overlay-footer");
  const opts = footer.getByTestId("answer-option");
  t.check("the choices are buttons in the pinned input", (await opts.count()) === 3);
  await opts.nth(1).click();
  const input = footer.getByTestId("answer-input");
  t.check("a choice puts its number in the answer", (await input.inputValue()) === "2");
  t.check(
    "the send button names where it goes",
    (await footer.getByTestId("answer-send").innerText()).includes("Send · Ghostty · main:1.0"),
  );
  await shoot(page, "wait");
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  // 閉じても答えの書きかけはパネルの「答える」に残る
  await page.getByTestId("ai-answer").click();
  const pInput = page.getByTestId("ai-panel").getByTestId("answer-input");
  await pInput.waitFor({ timeout: 10000 });
  t.check("the answer draft is shared with the panel", (await pInput.inputValue()) === "2");
  // 答えている間は最後の返答の節が隠れるので「答える」の見出しに「広げる」
  t.check(
    "while answering, Expand moves to the Answer heading",
    (await page.getByTestId("answer").getByTestId("detail-expand").count()) === 1,
  );
  await page.getByTestId("answer").getByTestId("detail-expand").click();
  await overlay.waitFor({ timeout: 5000 });
  const oInput = overlay.getByTestId("answer-input");
  await oInput.fill("Make it the same width");
  await oInput.press("Meta+Enter");
  const toast = page.getByText(/^Sent( ·|, but couldn't confirm)/).first();
  await toast.waitFor({ timeout: 10000 }).catch(() => {});
  t.check("⌘⏎ sends the answer from the expanded view", (await toast.count()) > 0);
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

  // 送れない端末: 理由と「開く」
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  await row(G).waitFor({ timeout: 15000 });
  await row(G).click();
  await page.getByTestId("ai-panel").waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await page.keyboard.press("f");
  await overlay.waitFor({ timeout: 5000 });
  const cant = overlay.getByTestId("answer-cant");
  await cant.waitFor({ timeout: 10000 }).catch(() => {});
  const ct = (await cant.count()) > 0 ? await cant.innerText() : "";
  t.check(
    "an unsupported terminal: the reason and Open, no text box",
    ct.includes("Can't send to this terminal") &&
      ct.includes("Open") &&
      (await overlay.getByTestId("answer-input").count()) === 0,
    ct,
  );
  await page.keyboard.press("Escape");
  // 許可待ち: 中に待っている理由、下に「許可する」
  await row(P).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("f");
  await overlay.waitFor({ timeout: 5000 });
  await overlay
    .getByTestId("answer-permission")
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  t.check(
    "a permission wait: Allow in the pinned input",
    (await overlay.getByTestId("answer-allow").count()) === 1,
  );
  await page.keyboard.press("Escape");
}

async function runAsk(t: Ctx) {
  const { page, board } = t;
  // 端末の AI のカード（報告の項目ではない）に図つきの問いを開く: そのカードの作業ディレクトリから
  const days = await board.api<{
    days: { items: { id: string; title: string | null; repoRoot: string | null }[] }[];
  }>("GET", "/work-items");
  const card = days.days.flatMap((d) => d.items).find((x) => x.title === A);
  const c = await board.api<AskCreateResponse>("POST", "/asks", {
    question: "Where should the save button go?",
    options: [
      { label: "Bottom", description: "Pinned to the bottom." },
      { label: "Top right", description: "As it is now." },
    ],
    cwd: card?.repoRoot ?? "",
  });
  t.check(
    "API: the ask lands on the terminal session's card",
    !c.ownCard && c.workItemId === card?.id,
    JSON.stringify({ c, card }),
  );
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fqueue"));
  const row = page.locator(`[data-kind="turn"][data-id="${c.workItemId}"]`).first();
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await page.waitForSelector('[data-testid="ask"][data-state="open"]', { timeout: 5000 });
  await page.waitForTimeout(300);
  await page.keyboard.press("f");
  const ask = page.getByTestId("ask-overlay");
  await ask.waitFor({ timeout: 5000 }).catch(() => {});
  t.check(
    "with an open question, f expands the question first",
    (await ask.count()) === 1 && (await page.getByTestId("detail-overlay").count()) === 0,
  );
  await page.keyboard.press("Escape");
  await ask.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  const btn = page.getByTestId("queue-detail").getByTestId("detail-expand");
  t.check("the detail's Expand is still there", (await btn.count()) === 1);
  await btn.click();
  const overlay = page.getByTestId("detail-overlay");
  await overlay.waitFor({ timeout: 5000 });
  t.check(
    "the expanded detail offers to expand the question",
    (await overlay.getAttribute("data-view")) === "ask" &&
      (await overlay.getByTestId("detail-overlay-ask-expand").count()) === 1,
  );
  await overlay.getByTestId("detail-overlay-ask-expand").click();
  await ask.waitFor({ timeout: 5000 }).catch(() => {});
  t.check(
    "it switches to the expanded question",
    (await ask.count()) === 1 && (await overlay.count()) === 0,
  );
  await page.keyboard.press("Escape");
}

export const detailExpandSuite: Suite = {
  name: "detail-expand",
  args: ["--design", "instruct", "--lang", "en"],
  run: runInstruct,
};

export const detailExpandWaitSuite: Suite = {
  name: "detail-expand-wait",
  args: ["--design", "answer", "--lang", "en"],
  run: runWait,
};

export const detailExpandAskSuite: Suite = {
  name: "detail-expand-ask",
  args: ["--design", "instruct", "--lang", "en"],
  run: runAsk,
};
