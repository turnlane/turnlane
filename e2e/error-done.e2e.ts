/**
 * エラーのカードを完了にする E2E: 自分の番の画面でエラーの行（再開のタスク）を選んで `Space`（完了）を押すと、行が
 * 自分の番から外れ、カードの状態もエラーでなくなる（以前は再開のタスクだけが閉じ、カードは 1 時間エラーのままだった）。
 * 続けてカードを手で完了にする（manual_done_at）と done（manual）。
 *
 * dev-board --design queue --lang en: 今は 2026-10-02（金）17:10 JST。api-gateway の fix/auth-refresh は 16:28 に API エラーで
 * 止まっている（エラーの状態は 17:28 まで）
 */
import type { Page } from "playwright";
import type { QueueResponse, WorkItemDetail } from "../packages/core/src/api/index.ts";
import type { Ctx, Suite } from "./harness.ts";

async function settle(page: Page, ms = 250) {
  await page.waitForTimeout(ms);
}

async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  let v = await f();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 150));
    v = await f();
  }
  return v;
}

const listRow = (page: Page, id: string) =>
  page.locator(`[data-kind="turn"][data-id="${id}"]:not([data-later])`);

async function run(t: Ctx) {
  const { page, board } = t;
  const queue = () => board.api<QueueResponse>("GET", "/queue");
  const detail = (id: string) => board.api<WorkItemDetail>("GET", `/work-items/${id}`);
  await page.goto(board.url.replace(/next=[^&]*/, "next=%2Fqueue"));
  await page.waitForSelector('[data-kind="turn"]', { timeout: 15000 });
  await settle(page, 400);

  const item = (await queue()).items.find((x) => x.status === "error");
  t.check("API: the queue has an error row", item !== undefined);
  if (!item) return;
  const id = item.workItemId;
  t.check(
    "API: the error row has an open Resume task",
    item.followUps.some((f) => f.kind === "resume_error" && f.status === "open"),
    JSON.stringify(item.followUps),
  );
  t.check("queue: the error row is shown", (await listRow(page, id).count()) === 1);

  // Space（完了）: 再開のタスクを閉じる。行は自分の番から外れ、カードもエラーでなくなる
  await listRow(page, id).click();
  await settle(page);
  await page.keyboard.press("Space");
  const after = await until(
    () => listRow(page, id).count(),
    (n) => n === 0,
  );
  t.check("Space: the error row leaves Your turn", after === 0, String(after));
  const q = await queue();
  t.check(
    "API: the card is no longer in the queue",
    !q.items.some((x) => x.workItemId === id),
    JSON.stringify(q.items.map((x) => [x.workItemId, x.status])),
  );
  const d1 = await until(
    () => detail(id),
    (d) => d.workItem.status !== "error",
  );
  t.check(
    "API: completing the Resume task clears the error status",
    d1.workItem.status === "done",
    `${d1.workItem.status} ${d1.workItem.reason}`,
  );

  // カードを手で完了にする: done（manual）
  await board.api("PATCH", `/work-items/${id}`, { manualDone: true });
  const d2 = await until(
    () => detail(id),
    (d) => d.workItem.reason === "manual",
  );
  t.check(
    "API: marking the card done shows done (manual)",
    d2.workItem.status === "done" && d2.workItem.reason === "manual",
    `${d2.workItem.status} ${d2.workItem.reason}`,
  );
}

export const errorDoneSuite: Suite = {
  name: "error-done",
  args: ["--design", "queue", "--lang", "en"],
  run,
};
