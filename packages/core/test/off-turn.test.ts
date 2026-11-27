/**
 * 自分の番に無い your_turn・needs_input の訳（ADR 0028）: 自分の番・図つきの問いに有れば付けない、猶予中は grace、
 * PR・変更の確認と Stop で終わったものは ai_done、ほかは handled。画面に出す状態は handled だけ完了に寄せる
 */
import { describe, expect, test } from "bun:test";
import type { WorkItemStatus } from "../src/api/common.ts";
import { taskAiState } from "../src/launch/index.ts";
import { isLimitStop } from "../src/live.ts";
import {
  AI_DONE_REASONS,
  aiWorkState,
  isHandled,
  offTurnOf,
  offTurnState,
  shownItem,
} from "../src/off-turn.ts";

const none = { queued: false, grace: false, asking: false, closedCurrent: true };

describe("offTurnOf", () => {
  const cases: [
    string,
    string,
    string | null,
    Partial<typeof none>,
    ReturnType<typeof offTurnOf>,
  ][] = [
    ["自分の番に有る your_turn", "your_turn", "question", { queued: true }, null],
    [
      "自分の番に有る needs_input",
      "needs_input",
      "hook:permission_request",
      { queued: true },
      null,
    ],
    ["返答を対応不要にした問い", "your_turn", "question", {}, "handled"],
    ["許可待ちを対応不要にした", "needs_input", "hook:permission_request", {}, "handled"],
    ["AskUserQuestion を済ませた", "needs_input", "ask_user_question", {}, "handled"],
    ["再開を対応不要にした", "your_turn", "resume_error", {}, "handled"],
    ["猶予中の問い", "your_turn", "question", { grace: true }, "grace"],
    ["猶予中は AI 完了の理由より先", "your_turn", "hook:stop", { grace: true }, "grace"],
    ["PR の確認（自分の番に無い）", "your_turn", "pr_open", {}, "ai_done"],
    ["変更の確認（自分の番に無い）", "your_turn", "edits", {}, "ai_done"],
    ["Stop で終わった（自分の番に無い）", "your_turn", "hook:stop", {}, "ai_done"],
    ["needs_input に AI 完了は無い", "needs_input", "edits", {}, "handled"],
    ["図つきの問いが開いている", "needs_input", "ask_user", { asking: true }, null],
    ["図つきの問いは猶予より先", "your_turn", "question", { asking: true, grace: true }, null],
    ["実行中", "running", null, {}, null],
    ["エラー", "error", "error", {}, null],
    // 今の待ちのタスクが作られていない（返答タスクを作らない設定・プログラム経由など）: 状態のまま
    ["返答タスクの無い問い", "your_turn", "question", { closedCurrent: false }, null],
    [
      "タスクの無い許可待ち",
      "needs_input",
      "hook:permission_request",
      { closedCurrent: false },
      null,
    ],
    // 猶予中・AI 完了はタスクの有無によらない
    ["タスクの無い猶予中", "your_turn", "question", { grace: true, closedCurrent: false }, "grace"],
    ["タスクの無い AI 完了", "your_turn", "pr_open", { closedCurrent: false }, "ai_done"],
    ["完了", "done", "ended", {}, null],
  ];
  for (const [name, status, reason, f, want] of cases)
    test(name, () => {
      expect(offTurnOf({ status, reason }, { ...none, ...f })).toBe(want);
    });

  test("AI 完了の理由は 3 つ", () => {
    expect([...AI_DONE_REASONS].sort()).toEqual(["edits", "hook:stop", "pr_open"]);
  });
});

describe("shownItem", () => {
  test("handled は完了・理由 handled として出す（元の値は変えない）", () => {
    const x: { id: string; status: WorkItemStatus; reason: string; offTurn: "handled" } = {
      id: "w1",
      status: "your_turn",
      reason: "question",
      offTurn: "handled",
    };
    expect(shownItem(x)).toEqual({ ...x, status: "done", reason: "handled" });
    expect(x.status).toBe("your_turn");
    expect(isHandled(x)).toBe(true);
  });
  test("grace・ai_done・付いていないものはそのまま", () => {
    for (const offTurn of ["grace", "ai_done", undefined] as const) {
      const x = { status: "your_turn" as const, reason: "question", offTurn };
      expect(shownItem(x)).toBe(x);
      expect(isHandled(x)).toBe(false);
    }
  });
});

describe("offTurnState（MCP の get_ai_work・turnlane ai --json）", () => {
  const cases: [
    string,
    string,
    string | null,
    "grace" | "ai_done" | "handled" | undefined,
    string,
    string | null,
  ][] = [
    [
      "対応済みは完了・理由 handled",
      "needs_input",
      "hook:permission_request",
      "handled",
      "done",
      "handled",
    ],
    ["対応済みの問いも同じ", "your_turn", "question", "handled", "done", "handled"],
    ["猶予中は完了・理由 grace", "your_turn", "question", "grace", "done", "grace"],
    ["AI 完了は完了・理由はそのまま", "your_turn", "pr_open", "ai_done", "done", "pr_open"],
    ["自分の番に有るものはそのまま", "your_turn", "question", undefined, "your_turn", "question"],
    [
      "タスクの無い待ちはそのまま",
      "needs_input",
      "hook:permission_request",
      undefined,
      "needs_input",
      "hook:permission_request",
    ],
    ["ほかの状態はそのまま", "done", "rate_limit", undefined, "done", "rate_limit"],
  ];
  for (const [name, status, reason, offTurn, wantStatus, wantReason] of cases)
    test(name, () => {
      expect(offTurnState({ status, reason, ...(offTurn ? { offTurn } : {}) })).toEqual({
        status: wantStatus,
        reason: wantReason,
      });
    });
});

describe("aiWorkState（MCP の get_ai_work が理由を付ける項目。turnlane ai --json も同じ）", () => {
  test("利用上限で止まったものは done のまま理由 rate_limit", () => {
    expect(aiWorkState({ status: "done", reason: "rate_limit" })).toEqual({
      status: "done",
      reason: "rate_limit",
    });
  });
  test("自分の番に無いものは offTurnState と同じ", () => {
    for (const offTurn of ["handled", "grace", "ai_done"] as const) {
      const x = { status: "your_turn", reason: "pr_open", offTurn };
      expect(aiWorkState(x)).toEqual(offTurnState(x));
    }
  });
  test("ほかは null（理由を付けない）", () => {
    expect(aiWorkState({ status: "done", reason: "ended" })).toBeNull();
    expect(aiWorkState({ status: "done", reason: null })).toBeNull();
    expect(aiWorkState({ status: "needs_input", reason: "hook:permission_request" })).toBeNull();
    // 理由が rate_limit でも状態が done でなければ上限待ちではない
    expect(aiWorkState({ status: "error", reason: "rate_limit" })).toBeNull();
  });
  test("判定は画面（isLimitStop）と頼んだタスクの AI の札（taskAiState の limit）と同じ", () => {
    const xs = [
      { status: "done", reason: "rate_limit" },
      { status: "done", reason: "ended" },
      { status: "error", reason: "rate_limit" },
      { status: "your_turn", reason: "resume_limit" },
    ] as const;
    for (const x of xs) {
      const limit = isLimitStop(x);
      expect(aiWorkState(x) !== null).toBe(limit);
      expect(
        taskAiState({ status: "linked", workItem: { ...x }, openFollowUp: null }) === "limit",
      ).toBe(limit);
    }
  });
});
