/**
 * 対応済み（ADR 0028、ux-mvp 4.1、R83）の E2E: 許可待ちを対応不要にすると、作業項目の状態は needs_input のまま
 * （AI が次に動くまで）だが、自分の番の一覧・件数から外れ、デイビューと 3 日ボードの AI のレーンの線は完了（✓・灰）、
 * ホバーと詳細パネルの見出しは「対応済み」。猶予中の問いは今までどおり自分の番の見出し。
 *
 * dev-board --design answer --lang ja: 今は 2026-10-02（金）17:10 JST。iTerm2 の許可待ち（auth refresh）と、猶予の間の問い
 * （アイコンのコントラスト。17:06 に止まった）がある。
 *
 * TURNLANE_E2E_SHOTS=<dir> なら明るい・暗い で、デイビュー（レーンと詳細パネル）と 3 日ボードを撮る
 */
import { join } from "node:path";
import type { Page } from "playwright";
import type { AiDaysView } from "../apps/daemon/src/derive/views.ts";
import type {
  QueueResponse,
  QueueSummaryResponse,
  WorkItemDetail,
} from "../packages/core/src/api/index.ts";
import { countedTurns } from "../packages/core/src/notify/plan.ts";
import type { Ctx, Suite } from "./harness.ts";

async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms = 6000): Promise<T> {
  const end = Date.now() + ms;
  let v = await f();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 150));
    v = await f();
  }
  return v;
}

async function shoot(page: Page, name: string) {
  const dir = process.env.TURNLANE_E2E_SHOTS;
  if (!dir) return;
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((x) => {
      document.documentElement.dataset.theme = x;
    }, theme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(dir, `handled-${name}-${theme}.png`) });
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "light";
  });
}

async function run(t: Ctx) {
  const { page, board } = t;
  const queue = () => board.api<QueueResponse>("GET", "/queue");
  const detail = (id: string) => board.api<WorkItemDetail>("GET", `/work-items/${id}`);
  await page.setViewportSize({ width: 1440, height: 900 });

  const q0 = await queue();
  const perm = q0.items.find(
    (x) => x.status === "needs_input" && x.followUps.some((f) => f.kind === "approve"),
  );
  const grace = q0.grace?.[0];
  t.check("API: the permission row is in Your turn", perm !== undefined);
  t.check("API: the grace question is in the grace rows", grace !== undefined);
  if (!perm || !grace) return;
  const id = perm.workItemId;
  const approve = perm.followUps.find((f) => f.kind === "approve");
  t.check("API: the permission row has an open approve task", approve !== undefined);
  if (!approve) return;
  t.check(
    "API: while in Your turn, the detail has no offTurn",
    (await detail(id)).workItem.offTurn === undefined,
  );

  // 対応不要にする: 状態は needs_input のまま、自分の番から外れ、offTurn は handled
  await board.api("POST", `/follow-ups/${approve.id}/dismiss`);
  const d = await until(
    () => detail(id),
    (x) => x.workItem.offTurn === "handled",
  );
  t.check(
    "API: the status stays needs_input and offTurn is handled",
    d.workItem.status === "needs_input" && d.workItem.offTurn === "handled",
    `${d.workItem.status} ${d.workItem.offTurn}`,
  );
  const q1 = await queue();
  t.check(
    "API: the item left Your turn",
    !q1.items.some((x) => x.workItemId === id),
    JSON.stringify(q1.items.map((x) => x.title)),
  );
  const sum = await board.api<QueueSummaryResponse>("GET", "/queue/summary");
  t.check(
    "API: the menu bar count matches Your turn",
    sum.count === countedTurns(q1.items),
    `${sum.count} ${countedTurns(q1.items)}`,
  );
  t.check(
    "API: the grace question is still grace",
    (await detail(grace.workItemId)).workItem.offTurn === "grace",
  );
  // CLI（turnlane ai）・MCP（get_ai_work）が読む一覧: 状態の値はそのまま、同じ offTurn が付く（ADR 0028 の追記）
  const list = await board.api<AiDaysView>("GET", "/work-items?days=1");
  const row = (x: string) => list.days[0]?.items.find((i) => i.id === x);
  t.check(
    "API: the work-items list keeps needs_input and adds offTurn handled",
    row(id)?.status === "needs_input" && row(id)?.offTurn === "handled",
    JSON.stringify(row(id)),
  );
  t.check(
    "API: the work-items list marks the grace question as grace",
    row(grace.workItemId)?.offTurn === "grace",
    JSON.stringify(row(grace.workItemId)),
  );

  // デイビュー: 線は完了、ホバーは「対応済み」
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fday"));
  const block = page.locator(`[data-kind="ai"][data-id="${id}"]`).last();
  await block.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  t.check(
    "day: the handled line is drawn as done",
    (await block.locator("[data-bar]").first().getAttribute("data-bar")) === "done",
  );
  const graceBar = await page
    .locator(`[data-kind="ai"][data-id="${grace.workItemId}"] [data-bar]`)
    .last()
    .getAttribute("data-bar");
  t.check(
    "day: the grace question keeps the your-turn line",
    graceBar === "your_turn",
    graceBar ?? "",
  );
  const turnCount = await page.getByTestId("count-turn").innerText();
  t.check(
    "top bar: the count matches Your turn",
    turnCount.includes(String(countedTurns(q1.items))),
    turnCount,
  );
  await block.hover();
  const hover = page.getByTestId("ai-hover");
  await hover.waitFor({ timeout: 5000 });
  const hoverText = await hover.innerText();
  t.check("day: the hover says 対応済み", hoverText.includes("対応済み"), hoverText);
  t.check("day: the hover does not say 入力待ち", !hoverText.includes("入力待ち"), hoverText);

  // 詳細パネル: ✓ と「対応済み」、琥珀の面は無い
  await block.click();
  const state = page.getByTestId("ai-state");
  await state.waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  const stateText = await state.innerText();
  t.check("panel: the head says 対応済み", stateText.includes("対応済み"), stateText);
  t.check(
    "panel: the head icon is done and not blocked",
    (await state.locator("[data-status]").first().getAttribute("data-status")) === "done" &&
      (await state.getAttribute("data-blocked")) === null,
  );
  // 撮る: 詳細パネルを開いたまま、対応済みの線にホバー（吹き出しの「対応済み」）
  await block.hover();
  await hover.waitFor({ timeout: 5000 });
  await shoot(page, "day");
  await page.mouse.move(5, 5);

  // 3 日ボードの今日の列も同じ
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fboard"));
  const b3 = page.locator(`[data-kind="ai"][data-id="${id}"] [data-bar]`).last();
  await b3.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  t.check(
    "board: the handled line is drawn as done",
    (await b3.getAttribute("data-bar")) === "done",
  );
  await b3.hover();
  await page.getByTestId("ai-hover").waitFor({ timeout: 5000 });
  t.check(
    "board: the hover says 対応済み",
    (await page.getByTestId("ai-hover").innerText()).includes("対応済み"),
  );
  await shoot(page, "board");
}

export const handledStateSuite: Suite = {
  name: "handled-state",
  args: ["--design", "answer", "--lang", "ja"],
  run,
};
