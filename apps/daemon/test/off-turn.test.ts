/**
 * 画面に出す状態（ADR 0028）: 作業項目の状態が your_turn・needs_input のままでも、自分の番（queue()）に無ければ `offTurn` を
 * 付ける。猶予中の問いは grace、人が対応を済ませたものは handled。付けるのはボード・デイビュー・詳細・AI の画面・検索と
 * 拡張の day.get で、作業項目の状態の列・GET /api/work-items（CLI・MCP が読む）・自分の番の件数は変えない
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { putSetting } from "@turnlane/core";
import type { WorkItemDetail } from "@turnlane/core/api";
import { queueSummary } from "@turnlane/core/web";
import { createPlanner } from "../src/planner/index.ts";
import { type AiEnv, makeAiEnv, present } from "./helpers/env.ts";
import { claudeTranscript } from "./helpers/transcript.ts";

const MIN = 60_000;
const T0 = Date.UTC(2026, 9, 2, 1, 0);

let env: AiEnv;
afterEach(async () => {
  await env?.cleanup();
});

function setup() {
  env = makeAiEnv({ now: T0 });
  env.git.repos.set("/w/app", "/w/app");
  env.git.defaults.set("/w/app", "main");
  env.git.branches.set("/w/app", "feat/x");
  const root = join(env.home, ".claude");
  const spool = join(env.dataDir, "spool");
  mkdirSync(spool, { recursive: true });
  const lines: string[] = [];
  const hook = (sid: string, name: string, at: number, extra: Record<string, string> = {}) => {
    lines.push(
      JSON.stringify({
        v: 1,
        tool: "claude_code",
        received_at: at,
        config_root: root,
        hook_event_name: name,
        session_id: sid,
        ...extra,
      }),
    );
    writeFileSync(join(spool, "hooks-20261002.jsonl"), `${lines.join("\n")}\n`);
  };
  const item = () =>
    env.sqlite
      .query<{ id: string; status: string; status_reason: string }, []>(
        "SELECT id, status, status_reason FROM work_item WHERE deleted_at IS NULL",
      )
      .get() as { id: string; status: string; status_reason: string };
  const openFollowUp = () =>
    env.sqlite
      .query<{ id: string; kind: string }, []>(
        "SELECT id, kind FROM follow_up WHERE status = 'open' AND deleted_at IS NULL",
      )
      .get();
  const planner = createPlanner({
    sqlite: env.sqlite,
    mutate: env.mutate,
    clock: env.clock,
    hub: env.hub,
    ai: env.ai,
  });
  const detail = () => env.ai.deps.detail(item().id) as WorkItemDetail;
  const today = "2026-10-02";
  return { root, hook, item, openFollowUp, planner, detail, today };
}

describe("自分の番に無い your_turn・needs_input の訳", () => {
  test("許可待ちを対応不要にした: 状態は needs_input のまま、画面には handled。自分の番の件数は 0", async () => {
    const { root, hook, item, openFollowUp, planner, detail, today } = setup();
    const sid = "77777777-0000-4000-8000-000000000001";
    const tr = claudeTranscript(root, { sid, cwd: "/w/app", branch: "feat/x" });
    tr.human(T0);
    hook(sid, "UserPromptSubmit", T0);
    hook(sid, "PermissionRequest", T0 + 5 * MIN, { tool_name: "Bash" });
    env.clock.set(T0 + 6 * MIN);
    await env.sync();
    expect(item().status).toBe("needs_input");
    // 自分の番に有る間は付けない
    expect(env.ai.deps.queue().map((x) => x.workItemId)).toEqual([item().id]);
    expect(env.ai.deps.offTurn?.().size).toBe(0);
    expect(detail().workItem.offTurn).toBeUndefined();

    const fu = openFollowUp();
    expect(fu?.kind).toBe("approve");
    env.ai.deps.ops.dismiss(fu?.id as string);
    env.clock.set(T0 + 7 * MIN);
    await env.sync();
    // 状態の列はそのまま（AI が次に動くまで）
    expect(item().status).toBe("needs_input");
    expect(env.ai.deps.queue()).toEqual([]);
    expect(queueSummary(env.ai.deps.queue()).count).toBe(0);
    expect([...(env.ai.deps.offTurn?.() ?? [])]).toEqual([[item().id, "handled"]]);
    // 画面の項目（詳細・デイビュー・ボード・検索・AI の画面）
    expect(detail().workItem).toMatchObject({ status: "needs_input", offTurn: "handled" });
    const lane = planner.day(today).day.aiLane;
    expect(lane.map((x) => [x.status, x.offTurn])).toEqual([["needs_input", "handled"]]);
    const board = planner.board(today, today);
    expect(board.days[0]?.aiLane?.map((x) => x.offTurn)).toEqual(["handled"]);
    const hits = planner.search("feat", 5).aiItems;
    expect(hits.map((x) => x.offTurn)).toEqual(["handled"]);
    // AI の画面は候補に入るときだけ（テストの環境ではプロセスの有無が分からない）
    for (const l of (await env.ai.deps.live?.()) ?? []) expect(l.offTurn).toBe("handled");
    // CLI・MCP が読む一覧（GET /api/work-items）は変えない
    const days = env.ai.deps.days(today, 1);
    const flat = JSON.stringify(days);
    expect(flat).not.toContain("offTurn");
    expect(flat).toContain("needs_input");
  });

  test("返答タスクを作らない設定: タスクの無い your_turn は付けない（自分の番のまま）", async () => {
    const { root, hook, item, detail } = setup();
    putSetting(env.mutate, "followup.kinds", { reply: false });
    present(env.sqlite, T0 - 60 * MIN, T0 + 3 * 60 * MIN);
    const sid = "77777777-0000-4000-8000-000000000003";
    const tr = claudeTranscript(root, { sid, cwd: "/w/app", branch: "feat/x" });
    tr.human(T0);
    hook(sid, "UserPromptSubmit", T0);
    tr.assistantEnd(T0 + 2 * MIN, "Which option should we take?", { durationMs: 2 * MIN });
    hook(sid, "Stop", T0 + 2 * MIN);
    env.clock.set(T0 + 30 * MIN);
    await env.sync();
    expect(item()).toMatchObject({ status: "your_turn", status_reason: "question" });
    expect(env.ai.deps.queue()).toEqual([]);
    expect(detail().workItem.offTurn).toBeUndefined();
    expect(env.ai.deps.offTurn?.().size).toBe(0);
  });

  test("前の待ちの閉じたタスクだけなら付けない（今の待ちにタスクが無い）", async () => {
    const { root, hook, item, openFollowUp, detail } = setup();
    const sid = "77777777-0000-4000-8000-000000000004";
    const tr = claudeTranscript(root, { sid, cwd: "/w/app", branch: "feat/x" });
    tr.human(T0);
    hook(sid, "UserPromptSubmit", T0);
    hook(sid, "PermissionRequest", T0 + 5 * MIN, { tool_name: "Bash" });
    env.clock.set(T0 + 6 * MIN);
    await env.sync();
    const fu = openFollowUp();
    env.ai.deps.ops.dismiss(fu?.id as string);
    env.clock.set(T0 + 7 * MIN);
    await env.sync();
    expect(detail().workItem.offTurn).toBe("handled");
    // 返答タスクを作らない設定にしてから、次のターンが問いで終わる（今の待ちのタスクは作られない）
    putSetting(env.mutate, "followup.kinds", { reply: false });
    tr.assistantEnd(T0 + 9 * MIN, "Done with that. Which option next?", { durationMs: 9 * MIN });
    hook(sid, "Stop", T0 + 9 * MIN);
    tr.human(T0 + 10 * MIN);
    hook(sid, "UserPromptSubmit", T0 + 10 * MIN);
    tr.assistantEnd(T0 + 12 * MIN, "Which option should we take?", { durationMs: 2 * MIN });
    hook(sid, "Stop", T0 + 12 * MIN);
    env.clock.set(T0 + 40 * MIN);
    await env.sync();
    expect(item()).toMatchObject({ status: "your_turn", status_reason: "question" });
    expect(detail().workItem.offTurn).toBeUndefined();
  });

  test("猶予中の問いは grace、返答タスクができたら付けない", async () => {
    const { root, hook, item, detail, planner, today } = setup();
    present(env.sqlite, T0 - 60 * MIN, T0 + 3 * 60 * MIN);
    const sid = "77777777-0000-4000-8000-000000000002";
    const tr = claudeTranscript(root, { sid, cwd: "/w/app", branch: "feat/x" });
    tr.human(T0);
    hook(sid, "UserPromptSubmit", T0);
    tr.assistantEnd(T0 + 2 * MIN, "Which option should we take?", { durationMs: 2 * MIN });
    hook(sid, "Stop", T0 + 2 * MIN);
    env.clock.set(T0 + 3 * MIN);
    await env.sync();
    expect(item()).toMatchObject({ status: "your_turn", status_reason: "question" });
    expect(env.ai.deps.queue()).toEqual([]);
    expect(env.ai.deps.graceQueue?.().map((x) => x.workItemId)).toEqual([item().id]);
    expect(detail().workItem.offTurn).toBe("grace");
    expect(planner.day(today).day.aiLane.map((x) => x.offTurn)).toEqual(["grace"]);

    env.clock.set(T0 + 20 * MIN);
    await env.sync();
    expect(env.ai.deps.queue().map((x) => x.workItemId)).toEqual([item().id]);
    expect(detail().workItem.offTurn).toBeUndefined();
  });
});
