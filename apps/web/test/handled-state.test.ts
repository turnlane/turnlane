/**
 * 対応済み（ADR 0028、ux-mvp 4.4）: 作業項目の状態が your_turn・needs_input のままでも、デーモンが自分の番に無い訳として
 * `offTurn: "handled"` を付けた項目は、AI のレーンの線・詳細パネルの見出し・ホバー・AI の画面の札で完了と同じ色にし、
 * 言葉は「対応済み」。猶予中（grace）と AI 完了（ai_done）は今までどおり。画面は自分で自分の番と突き合わせない
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AiRunDetail,
  type DayDetail,
  stoppedKind,
  type WorkItemDetail,
} from "@turnlane/core/web";
import { blocksOf } from "../src/board/AiLane.tsx";
import { aiHoverOf } from "../src/components/AiHoverCard.tsx";
import { dayAiBlocks } from "../src/day/layout.ts";
import { en } from "../src/i18n/en.ts";
import { ja } from "../src/i18n/ja.ts";
import { taskAiLabel } from "../src/launch/TaskAiLine.tsx";
import { aiHeadOf } from "../src/panel/ai-state.ts";

const MIN = 60_000;
const H = 60 * MIN;
const A0 = Date.UTC(2026, 9, 1, 15, 0);
const at = (h: number, m = 0) => A0 + h * H + m * MIN;
const axis = { start: A0, end: A0 + 24 * H };
const fmt = { clock: () => "13:34", dur: (ms: number) => `${Math.round(ms / MIN)}m` };

const run = (id: string, start: number, end: number): AiRunDetail => ({
  turnId: id,
  start,
  end,
  open: false,
  toolCalls: 1,
  editedFiles: 0,
  inputTokens: null,
  outputTokens: null,
  endedWith: "question",
  tool: "claude_code",
});
type Item = DayDetail["aiLane"][number];
const item = (p: Partial<Item>): Item => ({
  id: "w",
  title: "w",
  titleSource: null,
  status: "your_turn",
  reason: "question",
  estimated: false,
  sources: [],
  repoRoot: "/w/app",
  branch: "feat/x",
  prRef: null,
  aiMs: 0,
  youMs: 0,
  idleMs: 0,
  turns: 1,
  carriedFrom: null,
  runs: [run("t1", at(13), at(13, 34))],
  waits: [],
  ...p,
});

describe("AI のレーンの線", () => {
  test("handled は完了の線（3日ボード・デイビュー）。元の項目の状態は変えない", () => {
    const x = item({
      status: "needs_input",
      reason: "hook:permission_request",
      offTurn: "handled",
    });
    const col = { aiLane: [x], axis, phase: "today" as const, plannedHours: null };
    expect(dayAiBlocks(col, at(14)).map((b) => b.status)).toEqual(["done"]);
    const board = blocksOf({ ...col, date: "2026-10-02" } as never, at(14));
    expect(board.map((b) => [b.status, b.item.reason])).toEqual([["done", "handled"]]);
    expect(x.status).toBe("needs_input");
  });
  test("猶予中・AI 完了・付いていない自分の番はそのまま", () => {
    for (const offTurn of ["grace", "ai_done", undefined] as const) {
      const col = {
        aiLane: [item({ ...(offTurn ? { offTurn } : {}) })],
        axis,
        phase: "today" as const,
        plannedHours: null,
      };
      expect(dayAiBlocks(col, at(14)).map((b) => b.status)).toEqual(["your_turn"]);
    }
  });
});

describe("ホバーと詳細パネルの見出し", () => {
  test("ホバー: handled は「対応済み」、待ちの長さを出さない", () => {
    const h = aiHoverOf(item({ offTurn: "handled" }), at(14));
    expect([h.status, h.head, h.durMs, h.idleMs]).toEqual(["done", "status.handled", null, null]);
    expect(aiHoverOf(item({ offTurn: "grace" }), at(14)).head).toBe("status.your_turn");
  });
  test("詳細の見出し: handled は完了のアイコンで「対応済み」、することは無し", () => {
    const d = {
      workItem: { ...item({ offTurn: "handled" }), lastActivityAt: at(13, 34) },
      turns: [run("t1", at(13), at(13, 34))],
      waits: [],
      artifacts: [],
      followUps: [],
      permissionKind: null,
      errorKind: null,
      graceMs: 15 * MIN,
    } as unknown as WorkItemDetail;
    const h = aiHeadOf(d, at(14), fmt);
    expect([h.status, h.head, h.sub, h.durMs, h.todo.key, h.blocked]).toEqual([
      "done",
      "status.handled",
      null,
      null,
      "ai.todo.none",
      false,
    ]);
    expect(h.hint).toEqual({ key: "ai.hint.ended", params: { time: "13:34" } });
    // ターンが開いたまま（許可待ちのまま対応不要にした）なら終わった時刻を出さない
    const open = aiHeadOf(
      { ...d, turns: [{ ...run("t1", at(13), at(14)), open: true }] } as WorkItemDetail,
      at(14),
      fmt,
    );
    expect([open.head, open.hint]).toEqual(["status.handled", null]);
    const ask = aiHeadOf(
      { ...d, workItem: { ...d.workItem, offTurn: "ai_done", reason: "pr_open" } } as never,
      at(14),
      fmt,
    );
    expect(ask.head).toBe("ai.head.aiDone");
  });
});

describe("AI の画面の札と言葉", () => {
  test("プロセスが残っている handled は「対応済み · プロセスが残っている」", () => {
    expect(stoppedKind({ process: "alive", status: "your_turn", offTurn: "handled" })).toBe(
      "handled",
    );
    expect(ja["ai.live.label.handled"]).toBe("対応済み · プロセスが残っている");
    expect(en["ai.live.label.handled"]).toBe("Handled · process still running");
  });
  test("言葉: 対応済み / Handled", () => {
    expect(ja["status.handled"]).toBe("対応済み");
    expect(en["status.handled"]).toBe("Handled");
  });
  test("画面は自分で自分の番と突き合わせない（デーモンの offTurn を shownItem で読むだけ）", () => {
    const src = readFileSync(join(import.meta.dir, "../src/panel/ai-state.ts"), "utf8");
    expect(src).toContain("shownItem(d.workItem)");
    expect(src).not.toMatch(/useQueue/);
  });
});

describe("頼んだタスクの AI の札（TaskAiView）", () => {
  test("今の待ちのタスクを人が閉じた（offTurn が handled）: 完了の印・薄い色で「対応済み」", () => {
    for (const state of ["your_turn", "needs_input"] as const)
      expect(taskAiLabel({ state, offTurn: "handled" }, false)).toEqual({
        kind: "handled",
        icon: "done",
        key: "status.handled",
        quiet: true,
      });
  });
  test("タスクの無い待ち（offTurn なし）・猶予中・AI 完了は今までどおり", () => {
    expect(taskAiLabel({ state: "needs_input" }, false)).toMatchObject({
      kind: "needs_input",
      icon: "needs_input",
      key: "launch.state.needs_input",
      quiet: false,
    });
    expect(taskAiLabel({ state: "your_turn", offTurn: "grace" }, false)).toMatchObject({
      kind: "your_turn",
      key: "launch.state.your_turn",
    });
    expect(taskAiLabel({ state: "done_check", offTurn: "ai_done" }, false)).toMatchObject({
      kind: "done_check",
      key: "launch.state.done_check",
    });
  });
  test("片付けの途中は対応済みより先", () => {
    expect(taskAiLabel({ state: "your_turn", offTurn: "handled" }, true).kind).toBe("cleaning");
  });
});
