/**
 * 広げた画面で会話をさかのぼる（ux-mvp 4.24 の「会話をさかのぼる」、ADR 0026）の E2E。
 *
 * detail-transcript（dev-board --design instruct --long-talk --lang en）:
 * - 広げる → 開いたときは最後の返答が見え、下に入力欄。その上にこれまでのやり取り（発言者と時刻、ツールは 1 行）
 * - 上へ動かすと前の分が出る。足したときに見ていた項目の位置が飛ばない。いちばん古い所で「会話のはじめ」
 * - 文字は選べる。上を読んでいる途中に下で指示を書いて ⌘⏎ で送る → AI が返す → 位置は動かず「新しい返答」→ 押すと
 *   最後の返答の位置へ
 * - Codex の作業（さかのぼれない）: 1 行と、最後の返答はそのまま
 *
 * TURNLANE_E2E_SHOTS=<dir> なら明るい・暗い で、開いたとき・さかのぼった所・新しい返答の印・読めないとき を撮る
 */
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import type { Ctx, Suite } from "./harness.ts";

const A = "Three-day board column widths";
const CX = "Stock display check";

const shots = () => process.env.TURNLANE_E2E_SHOTS;

/**
 * 明るい・暗い × 広い（1440）・狭い（960）で撮る。撮った後は明るい・1440 に戻す（狭くすると位置が動くので、
 * 撮る前の位置に戻してから撮る）
 */
async function shoot(page: Page, name: string) {
  const dir = shots();
  if (!dir) return;
  const sc = page.getByTestId("detail-overlay-scroll");
  const top = await sc.evaluate((el) => el.scrollTop);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((x) => {
      document.documentElement.dataset.theme = x;
    }, theme);
    for (const w of [1440, 960]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(250);
      if (w === 1440) await sc.evaluate((el, y) => el.scrollTo(0, y), top);
      await page.waitForTimeout(50);
      await page.screenshot({ path: join(dir, `transcript-${name}-${theme}-${w}.png`) });
    }
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(250);
  await sc.evaluate((el, y) => el.scrollTo(0, y), top);
  await page.waitForTimeout(100);
}

/** 自分の指示の箱と AI の文の並び方（右寄せ・幅・はみ出し・面）。狭い幅でも同じ形か */
async function bubbleShape(overlay: Locator) {
  return overlay.getByTestId("detail-overlay-main").evaluate((main) => {
    const col = main.getBoundingClientRect();
    const users = [
      ...main.querySelectorAll<HTMLElement>(
        '[data-testid="talk-entry"][data-role="user"] [data-testid="talk-text"]',
      ),
    ];
    const ais = [
      ...main.querySelectorAll<HTMLElement>(
        '[data-testid="talk-entry"][data-role="assistant"] [data-testid="talk-text"]',
      ),
    ];
    const rightAligned = users.every(
      (u) => Math.abs(u.getBoundingClientRect().right - col.right) <= 1,
    );
    const capped = users.every((u) => u.getBoundingClientRect().width <= col.width * 0.75 + 1);
    const fits = users.every((u) => u.scrollWidth <= u.clientWidth + 1);
    const widths = users.map((u) => u.getBoundingClientRect().width);
    const aiFull = ais.every(
      (a) =>
        Math.abs(a.getBoundingClientRect().left - col.left) <= 1 &&
        Math.abs(a.getBoundingClientRect().width - col.width) <= 1,
    );
    const aiPlain = ais.every((a) => {
      const cs = getComputedStyle(a);
      return cs.backgroundColor === "rgba(0, 0, 0, 0)" && cs.borderTopWidth === "0px";
    });
    return {
      n: users.length,
      rightAligned,
      capped,
      fits,
      fitContent: widths.length > 1 && Math.min(...widths) < Math.max(...widths) - 40,
      aiFull,
      aiPlain,
    };
  });
}

async function idOf(t: Ctx, title: string): Promise<string> {
  const days = await t.board.api<{ days: { items: { id: string; title: string | null }[] }[] }>(
    "GET",
    "/work-items",
  );
  return days.days.flatMap((d) => d.items).find((x) => x.title === title)?.id ?? "";
}

async function expand(t: Ctx, title: string): Promise<Locator> {
  const { page } = t;
  const card = page.locator(`[data-kind="ai"][data-id="${await idOf(t, title)}"]`).first();
  await card.waitFor({ timeout: 15000 });
  await card.click({ force: true });
  const panel = page.getByTestId("ai-panel");
  await panel.waitFor({ timeout: 10000 });
  const button = panel.getByTestId("detail-expand");
  await button.waitFor({ timeout: 10000 });
  await button.click();
  const overlay = page.getByTestId("detail-overlay");
  await overlay.waitFor({ timeout: 5000 });
  return overlay;
}

/** 要素がスクロールする所の見えている範囲に入っているか */
async function inView(scroll: Locator, el: Locator): Promise<boolean> {
  const [s, b] = await Promise.all([scroll.boundingBox(), el.boundingBox()]);
  return !!s && !!b && b.y >= s.y - 1 && b.y + Math.min(b.height, 40) <= s.y + s.height + 1;
}

async function run(t: Ctx) {
  const { page, board } = t;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  const overlay = await expand(t, A);
  const scroll = overlay.getByTestId("detail-overlay-scroll");
  const entries = overlay.getByTestId("talk-entry");
  await entries.first().waitFor({ timeout: 10000 });
  const reply = overlay.getByTestId("ai-last-reply-text");
  await reply.waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);

  // 開いたとき: 最後の返答が見え、下に入力欄。その上にこれまでのやり取り
  t.check("on open, the last reply is in view", await inView(scroll, reply));
  t.check(
    "the next-instruction box is pinned at the bottom",
    (await overlay
      .getByTestId("detail-overlay-footer")
      .getByTestId("ai-instruct-input")
      .count()) === 1,
  );
  const n0 = await entries.count();
  t.check("earlier messages sit above the last reply", n0 >= 10, String(n0));
  t.check(
    "it reads one page at a time (not the whole conversation)",
    n0 <= 20 && (await overlay.getByTestId("talk-start").count()) === 0,
    String(n0),
  );
  const lastText = (await reply.innerText()).trim();
  const listed = await entries.allInnerTexts();
  t.check(
    "the last reply is not repeated in the list",
    !listed.some((x) => x.includes(lastText.slice(0, 30))),
    lastText.slice(0, 40),
  );
  const labels = await entries.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  t.check(
    "each message is labelled with who said it and when",
    labels.some((l) => /^You · \d{1,2}:\d{2}$/.test(l ?? "")) &&
      labels.some((l) => /^AI · \d{1,2}:\d{2}$/.test(l ?? "")),
    labels.slice(0, 4).join(" / "),
  );
  await shoot(page, "open");
  const tools = overlay.getByTestId("talk-tools").first();
  t.check(
    "tool calls are one folded line with names only",
    (await tools.count()) === 1 && /tool calls?\s*·\s*(Read|Bash)/.test(await tools.innerText()),
    await tools.innerText(),
  );
  const userBg = await overlay
    .locator('[data-testid="talk-entry"][data-role="user"] [data-testid="talk-text"]')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  const aiBg = await overlay
    .locator('[data-testid="talk-entry"][data-role="assistant"] [data-testid="talk-text"]')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  t.check(
    "your messages have a faint surface; the AI's do not",
    userBg !== aiBg,
    `${userBg} / ${aiBg}`,
  );
  for (const w of [1440, 960]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(250);
    const b = await bubbleShape(overlay);
    t.check(
      `${w}px: your messages are right-aligned boxes, as wide as their text up to 75% of the column`,
      b.n > 0 && b.rightAligned && b.capped && b.fitContent,
      JSON.stringify(b),
    );
    t.check(`${w}px: long URLs and code blocks stay inside the box`, b.fits, JSON.stringify(b));
    t.check(
      `${w}px: the AI's messages run the full column with no surface or border`,
      b.aiFull && b.aiPlain,
      JSON.stringify(b),
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(250);
  const replyBg = await reply.evaluate((el) => getComputedStyle(el).backgroundColor);
  t.check(
    "the last reply at the bottom is plain text like the AI's other messages",
    replyBg === aiBg,
    `${replyBg} / ${aiBg}`,
  );
  const spacing = await entries.evaluateAll((els) =>
    els.slice(1).map((e) => ({
      s: (e as HTMLElement).dataset.spacing,
      m: Number.parseFloat(getComputedStyle(e).marginTop),
    })),
  );
  const same = spacing.filter((x) => x.s === "same").map((x) => x.m);
  const turn = spacing.filter((x) => x.s === "turn").map((x) => x.m);
  t.check(
    "messages from the same speaker sit closer than a change of speaker",
    same.length > 0 && turn.length > 0 && Math.max(...same) < Math.min(...turn),
    `${same[0]} / ${turn[0]}`,
  );
  const select = await overlay
    .getByTestId("talk-text")
    .first()
    .evaluate((el) => getComputedStyle(el).webkitUserSelect || getComputedStyle(el).userSelect);
  t.check("message text can be selected", select !== "none", select);

  // 上へ動かすと前の分が出る。見ていた項目の位置は飛ばない
  const before = await scroll.evaluate((sc) => {
    sc.scrollTop = 0;
    const first = sc.querySelector<HTMLElement>('[data-testid="talk-entry"]');
    return {
      cursor: first?.dataset.cursor ?? "",
      top: (first?.getBoundingClientRect().top ?? 0) - sc.getBoundingClientRect().top,
    };
  });
  await page
    .waitForFunction(
      (n) => document.querySelectorAll('[data-testid="talk-entry"]').length > n,
      n0,
      { timeout: 10000 },
    )
    .catch(() => {});
  await page.waitForTimeout(200);
  const n1 = await entries.count();
  t.check("scrolling up reads the earlier part", n1 > n0, `${n0} → ${n1}`);
  const after = await scroll.evaluate((sc, c) => {
    const el = sc.querySelector<HTMLElement>(`[data-cursor="${c}"]`);
    return (el?.getBoundingClientRect().top ?? -9999) - sc.getBoundingClientRect().top;
  }, before.cursor);
  t.check(
    "the message you were looking at does not jump when the earlier part is added",
    Math.abs(after - before.top) <= 3,
    `${before.top} → ${after}`,
  );
  // いちばん古い所まで
  for (let i = 0; i < 10 && (await overlay.getByTestId("talk-start").count()) === 0; i++) {
    await scroll.evaluate((sc) => {
      sc.scrollTop = 0;
    });
    await page.waitForTimeout(400);
  }
  t.check(
    "at the oldest message there is a Start of the conversation mark",
    (await overlay.getByTestId("talk-start").innerText()).includes("Start of the conversation"),
  );
  const firstLabel = await entries.first().getAttribute("aria-label");
  t.check(
    "the conversation starts with your first instruction",
    firstLabel === "You · 9:00",
    firstLabel ?? "",
  );
  const n2 = await entries.count();
  t.check("all 24 rounds are reachable", n2 >= 70, String(n2));
  await scroll.evaluate((sc) => {
    sc.scrollTop = 0;
  });
  await page.waitForTimeout(200);
  await shoot(page, "scrolled-back");

  // 上を読んでいる途中に、下で指示を書いて送る
  await scroll.evaluate((sc) => {
    sc.scrollTop = 600;
  });
  await page.waitForTimeout(200);
  const input = overlay.getByTestId("ai-instruct-input");
  await input.fill("Make the week view match too");
  await input.press("Meta+Enter");
  const toast = page.getByText("Sent · Ghostty · main:1.0").first();
  await toast.waitFor({ timeout: 10000 }).catch(() => {});
  t.check("⌘⏎ in the pinned box sends while reading earlier messages", (await toast.count()) > 0);
  const badge = overlay.getByTestId("talk-new");
  await badge.waitFor({ timeout: 15000 }).catch(() => {});
  t.check(
    "when the AI replies while you read above, a New reply mark appears",
    (await badge.count()) === 1,
  );
  const top = await scroll.evaluate((sc) => sc.scrollTop);
  t.check("the reading position does not move", Math.abs(top - 600) <= 3, String(top));
  const sentIn = async () =>
    (await entries.allInnerTexts()).some((x) => x.includes("(instruction)"));
  for (let i = 0; i < 20 && !(await sentIn()); i++) await page.waitForTimeout(250);
  t.check(
    "the instruction you sent is now in the conversation",
    await sentIn(),
    (await entries.allInnerTexts()).slice(-3).join(" | ").replaceAll("\n", " "),
  );
  await shoot(page, "new-reply");
  await badge.click();
  await page.waitForTimeout(300);
  const newReply = overlay.getByTestId("ai-last-reply-text");
  t.check(
    "pressing it goes down to the new reply",
    (await newReply.innerText()).includes("The columns line up now.") &&
      (await inView(scroll, newReply)) &&
      (await badge.count()) === 0,
  );
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  t.check("Esc closes it", (await overlay.count()) === 0);

  // さかのぼれない（Codex）: 1 行と、最後の返答はそのまま
  await page.keyboard.press("Escape");
  const cx = await expand(t, CX);
  const note = cx.getByTestId("talk-note");
  await note.waitFor({ timeout: 10000 }).catch(() => {});
  t.check(
    "a tool that can't be read back shows one line",
    (await note.count()) === 1 && (await note.getAttribute("data-state")) === "unsupported",
    (await note.count()) ? await note.innerText() : "",
  );
  const cxReply = cx.getByTestId("ai-last-reply-text");
  await cxReply.waitFor({ timeout: 10000 }).catch(() => {});
  t.check(
    "and the last reply is still shown",
    (await cxReply.count()) === 1 &&
      (await cxReply.innerText()).includes("The stock display looks right."),
  );
  await shoot(page, "unsupported");
}

export const detailTranscriptSuite: Suite = {
  name: "detail-transcript",
  args: ["--design", "instruct", "--long-talk", "--lang", "en"],
  run,
};
