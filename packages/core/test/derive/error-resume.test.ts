/**
 * エラーの後に同じターンが続いた（`/login` の後など）ときの状態と、手で完了にしたときのエラーの扱いの表駆動テスト。
 * - API エラー（StopFailure）の後に同じターンが続いて Stop で終わった: エラーにしない（記録がまだエラーでも）
 * - 続けた先でまたエラーになった: エラー。続いている途中: 実行中
 * - 手で完了にした（manual_done_at）・再開のタスクを手で閉じた: エラーの状態を出さない。新しいターンで外れる。
 *   実行中・許可待ちは隠さない
 */
import { describe, expect, test } from "bun:test";
import {
  deriveStatus,
  desiredFollowUps,
  type HookFact,
  reconcileFollowUps,
  type TurnFact,
  type WorkItemFacts,
} from "../../src/derive/index.ts";
import { at, facts, followUp, hook, SETTINGS, session, shuffled, TIMING, turn } from "./helpers.ts";

const status = (f: WorkItemFacts, now: number) => {
  const a = deriveStatus(f, now, SETTINGS, TIMING);
  expect(deriveStatus(shuffled(f), now, SETTINGS, TIMING)).toEqual(a);
  return a;
};
const desired = (f: WorkItemFacts, now: number) =>
  desiredFollowUps(f, status(f, now), now, SETTINGS, TIMING);

/** 10:00 の hh:mm:ss → 時刻 */
const sec = (s: number) => at("10:00") + s * 1000;

/** 実機の形: 指示 → 認証のエラー → /login（成功の通知） → 続けて Stop で終わる → idle の通知 */
const resumedHooks = (): HookFact[] => [
  hook("UserPromptSubmit", sec(0)),
  hook("StopFailure", sec(1), { errorType: "authentication_failed" }),
  hook("Notification", sec(24), { notificationType: "auth_success" }),
  hook("UserPromptSubmit", sec(29)),
  hook("UserPromptSubmit", sec(32)),
  hook("Stop", sec(54)),
  hook("Notification", sec(114), { notificationType: "idle_prompt" }),
];

const withTurn = (t: TurnFact, hooks: HookFact[], p: Partial<WorkItemFacts> = {}) =>
  facts({
    turns: [t],
    sessions: [session({ lastActivityAt: t.endedAt ?? sec(43) })],
    hooks,
    ...p,
  });

describe("エラーの後に同じターンが続いた", () => {
  test("記録が追いついた（completed・end_turn）: エラーにせず、待たずに done。再開のタスクも作らない", () => {
    const f = withTurn(turn({ start: sec(0), end: sec(54) }), resumedHooks());
    expect(status(f, sec(120))).toEqual({ status: "done", reason: "ended", estimated: true });
    expect(desired(f, sec(120)).filter((x) => x.kind === "resume_error")).toEqual([]);
  });

  test("続けて問いで終わった: 自分の番（question）", () => {
    const f = withTurn(
      turn({ start: sec(0), end: sec(54), endedWith: "question" }),
      resumedHooks(),
    );
    expect(status(f, sec(120))).toEqual({
      status: "your_turn",
      reason: "question",
      estimated: true,
    });
  });

  test("記録がまだエラー（取り込みが遅れている・旧版のパーサの行）でも、最後の StopFailure の後に Stop があればエラーにしない", () => {
    const t = turn({ start: sec(0), end: sec(1), status: "error", endedWith: "error" });
    const f = withTurn(t, resumedHooks());
    expect(status(f, sec(120)).status).not.toBe("error");
    expect(desired(f, sec(120)).filter((x) => x.kind === "resume_error")).toEqual([]);
  });

  test("続いている途中（記録は running、Stop はまだ）: 実行中", () => {
    const t = turn({ start: sec(0), end: null });
    const f = withTurn(t, resumedHooks().slice(0, 5));
    expect(status(f, sec(50)).status).toBe("running");
  });

  test("続けた先でまたエラーになった: エラー", () => {
    const t = turn({ start: sec(0), end: sec(60), status: "error", endedWith: "error" });
    const f = withTurn(t, [
      ...resumedHooks().slice(0, 5),
      hook("StopFailure", sec(60), { errorType: "server_error" }),
    ]);
    expect(status(f, sec(120))).toEqual({
      status: "error",
      reason: "hook:stop_failure",
      estimated: false,
    });
  });

  test("Stop の後にまた StopFailure（最後がエラー）: エラー", () => {
    const t = turn({ start: sec(0), end: sec(80), status: "error", endedWith: "error" });
    const f = withTurn(t, [
      ...resumedHooks().slice(0, 6),
      hook("StopFailure", sec(80), { errorType: "authentication_failed" }),
    ]);
    expect(status(f, sec(120)).status).toBe("error");
  });

  test("続かなかった（エラーで終わり、/login だけ）: エラーのまま", () => {
    const t = turn({ start: sec(0), end: sec(1), status: "error", endedWith: "error" });
    const f = withTurn(t, resumedHooks().slice(0, 3));
    expect(status(f, sec(120)).status).toBe("error");
  });

  test("利用枠（rate_limit）は今までどおり: 続かなければ上限待ち、fired の後は止まっていない", () => {
    const t = turn({ start: sec(0), end: sec(1), status: "error", endedWith: "error" });
    const limited = withTurn(t, [
      hook("UserPromptSubmit", sec(0)),
      hook("StopFailure", sec(1), { errorType: "rate_limit" }),
    ]);
    expect(status(limited, sec(120))).toEqual({
      status: "done",
      reason: "rate_limit",
      estimated: false,
    });
    const fired = withTurn(turn({ start: sec(0), end: null }), [
      hook("UserPromptSubmit", sec(0)),
      hook("StopFailure", sec(1), { errorType: "rate_limit" }),
      hook("Notification", sec(30), { notificationType: "quota_auto_resume_fired" }),
    ]);
    expect(status(fired, sec(40)).status).toBe("running");
  });
});

describe("手で完了にしたエラー", () => {
  /** 10:00 に始まり 10:20 に認証のエラーで止まったターン */
  const failed = (p: Partial<WorkItemFacts> = {}) => {
    const t = turn({ start: at("10:00"), end: at("10:20"), status: "error", endedWith: "error" });
    const f = facts({
      turns: [t],
      sessions: [session({ lastActivityAt: at("10:20") })],
      hooks: [
        hook("UserPromptSubmit", at("10:00")),
        hook("StopFailure", at("10:20"), { errorType: "authentication_failed" }),
      ],
      ...p,
    });
    return { t, f };
  };

  test("manual_done_at がエラーより後: done（manual）。完了の前はエラー", () => {
    const { f } = failed();
    expect(status(f, at("10:25")).status).toBe("error");
    const done = { ...f, manualDoneAt: at("10:30") };
    expect(status(done, at("10:31"))).toEqual({
      status: "done",
      reason: "manual",
      estimated: false,
    });
  });

  test("完了の後に新しいターンが始まれば外れる（今までどおり判定し直す）", () => {
    const { f, t } = failed();
    const next = turn({ start: at("10:40"), end: null });
    const g = facts({
      ...f,
      turns: [t, next],
      sessions: [session({ lastActivityAt: at("10:40") })],
      hooks: [...f.hooks, hook("UserPromptSubmit", at("10:40"))],
      manualDoneAt: at("10:30"),
    });
    expect(status(g, at("10:41")).status).toBe("running");
  });

  test("同じカードの別のセッションが実行中なら、完了にしたエラーに隠れず実行中", () => {
    const { f, t } = failed();
    const other = turn({ start: at("10:05"), end: null, sessionId: "s2" });
    const g = facts({
      ...f,
      turns: [t, other],
      sessions: [
        session({ lastActivityAt: at("10:20") }),
        session({ id: "s2", externalId: "ext-s2", lastActivityAt: at("10:30") }),
      ],
      manualDoneAt: at("10:30"),
    });
    expect(status(g, at("10:31")).status).toBe("running");
  });

  test("許可待ち（needs_input）は手での完了より強い（AI が今人を待っている）", () => {
    const t = turn({ start: at("10:00"), end: null });
    const f = facts({
      turns: [t],
      sessions: [session({ lastActivityAt: at("10:10") })],
      hooks: [hook("UserPromptSubmit", at("10:00")), hook("PermissionRequest", at("10:10"))],
      manualDoneAt: at("10:30"),
    });
    expect(status(f, at("10:31")).status).toBe("needs_input");
  });

  test("再開のタスク: 完了の後は作らず、開いていれば manual で閉じる。閉じた行は次の derive で開き直さない", () => {
    const { f, t } = failed();
    const fu = followUp({ kind: "resume_error", triggerAt: at("10:20"), triggerTurnId: t.id });
    const open = { ...f, followUps: [fu], manualDoneAt: at("10:30") };
    expect(desired(open, at("10:30")).filter((x) => x.kind === "resume_error")).toEqual([]);
    expect(reconcileFollowUps(open, desired(open, at("10:30")), at("10:30"), SETTINGS)).toEqual([
      { type: "close", id: fu.id, status: "done", reason: "manual", at: at("10:30") },
    ]);
    const closed = {
      ...open,
      followUps: [{ ...fu, status: "done" as const, closedAt: at("10:30"), closeReason: "manual" }],
    };
    expect(reconcileFollowUps(closed, desired(closed, at("10:31")), at("10:31"), SETTINGS)).toEqual(
      [],
    );
    expect(status(closed, at("10:31")).status).toBe("done");
  });

  test("再開のタスクを手で完了・対応不要にした（manual_done_at なし）: エラーの状態を出さない", () => {
    const { f, t } = failed();
    for (const x of [
      { status: "done" as const, closeReason: "manual" },
      { status: "dismissed" as const, closeReason: "dismissed" },
    ]) {
      const fu = followUp({
        kind: "resume_error",
        triggerAt: at("10:20"),
        triggerTurnId: t.id,
        closedAt: at("10:25"),
        ...x,
      });
      const g = { ...f, followUps: [fu] };
      expect(status(g, at("10:26"))).toEqual({ status: "done", reason: "ended", estimated: true });
      // 閉じた行は作り直さない
      expect(reconcileFollowUps(g, desired(g, at("10:26")), at("10:26"), SETTINGS)).toEqual([]);
    }
  });

  test("自動で閉じた・前の停止の再開のタスクではエラーを消さない", () => {
    const { f, t } = failed();
    const expired = followUp({
      kind: "resume_error",
      triggerAt: at("10:20"),
      triggerTurnId: t.id,
      status: "expired",
      closedAt: at("10:25"),
      closeReason: "auto:expired",
    });
    expect(status({ ...f, followUps: [expired] }, at("10:26")).status).toBe("error");
    const older = followUp({
      kind: "resume_error",
      triggerAt: at("09:00"),
      triggerTurnId: "t-old",
      status: "done",
      closedAt: at("09:30"),
      closeReason: "manual",
    });
    expect(status({ ...f, followUps: [older] }, at("10:26")).status).toBe("error");
  });

  test("実機の順序: 記録はエラーのまま、再開のタスクを手で完了、その後に manual_done_at → エラーを出さない", () => {
    const t = turn({ start: sec(0), end: sec(1), status: "error", endedWith: "error" });
    const fu = followUp({
      kind: "resume_error",
      triggerAt: sec(1),
      triggerTurnId: t.id,
      status: "done",
      closedAt: at("10:06"),
      closeReason: "manual",
    });
    // Stop の hook が無い（届かなかった）場合でも、手での片付けで消える
    const f = withTurn(t, resumedHooks().slice(0, 5), { followUps: [fu] });
    expect(status(f, at("10:07")).status).not.toBe("error");
    expect(status({ ...f, manualDoneAt: at("10:24") }, at("10:25"))).toEqual({
      status: "done",
      reason: "manual",
      estimated: false,
    });
  });
});
