/**
 * 自分の番に無い your_turn・needs_input（ux-mvp 4.4 の「対応済み」、ADR 0028）。純粋関数にしてテストする。
 *
 * 作業項目の状態（work_item.status）は、人が対応を済ませた（自分の番を完了・対応不要にした、期限が切れた、別の待ちに
 * 置き換わった）後も、AI が次に動くまで your_turn・needs_input のまま残る。画面がそれをそのまま出すと、自分の番の一覧
 * （GET /api/queue の items）に無いのに「自分の番」「入力待ち」に見える。状態の列と集計は変えず、画面に出す状態だけを
 * デーモンの 1 か所（daemon の derive/off-turn.ts）でこの関数を使って決め、項目に `offTurn` として付ける:
 * - grace: 自分の番には無いが、猶予中の問い（GET /api/queue の grace）に有る
 * - ai_done: AI が終わり、PR・変更の確認（理由 pr_open・edits）か Stop の hook で終わった（hook:stop）もの。画面は今までどおり「AI 完了」
 * - handled: 今の待ちのタスクが作られ、閉じられた（人が対応を済ませた）。画面は「対応済み」、色は完了と同じ。今の待ちの
 *   タスクが作られていない（返答タスクを作らない設定、プログラム経由のセッションの許可待ちなど）ものには付けない（状態のまま）
 * 自分の番に有るもの・図つきの問いが開いている（返した後、AI が受け取るまでを含む）もの・ほかの状態は付けない（null）
 */
import type { OffTurn } from "./api/board.ts";
import type { WorkItemStatus } from "./api/common.ts";
import { isLimitStop } from "./live.ts";

export type { OffTurn } from "./api/board.ts";

/** 自分の番に無いとき「AI 完了」と出す理由（ai-state の AI 完了の見出しと同じ） */
export const AI_DONE_REASONS: ReadonlySet<string> = new Set(["pr_open", "edits", "hook:stop"]);

export interface OffTurnFacts {
  /** 自分の番（queue() の items。スヌーズ中・時間に置いた・問い返し中の行を含む）に有る */
  queued: boolean;
  /** 猶予中の問い（graceQueue()）に有る */
  grace: boolean;
  /** 図つきの問いが開いている（返した後、AI が受け取るまでを含む） */
  asking: boolean;
  /**
   * 今の待ちに当たる自分の番（YOUR TURN のタスク）が作られ、閉じられた（済み・対応不要・期限切れ・置き換え）。今の待ちの
   * 見分け方: 作業項目が今の状態になった時刻（status_changed_at）以後に作られたタスク。前の待ちの閉じたタスクだけなら false
   */
  closedCurrent: boolean;
}

export function offTurnOf(
  item: { status: string; reason: string | null },
  f: OffTurnFacts,
): OffTurn | null {
  if (item.status !== "your_turn" && item.status !== "needs_input") return null;
  if (f.queued || f.asking) return null;
  if (f.grace) return "grace";
  if (item.status === "your_turn" && item.reason !== null && AI_DONE_REASONS.has(item.reason))
    return "ai_done";
  // 今の待ちのタスクが作られていない（設定で作らない・プログラム経由など）ときは、人が対応したわけではないので付けない
  return f.closedCurrent ? "handled" : null;
}

/** 人が対応を済ませた（offTurn が handled） */
export const isHandled = (x: { offTurn?: OffTurn | undefined }): boolean => x.offTurn === "handled";

/**
 * 画面に出す状態: 対応を済ませた項目は完了（status done・理由 handled）として出す。ほかはそのまま。表示の入口（レーンの
 * ブロック・見出し・ホバー・AI の画面の行・検索）で使い、操作（答える・完了など）の判定には使わない
 */
export function shownItem<
  T extends { status: WorkItemStatus; reason?: string | null; offTurn?: OffTurn | undefined },
>(x: T): T {
  return isHandled(x) ? { ...x, status: "done", reason: "handled" } : x;
}

/**
 * 機械向けの口（MCP の get_ai_work、`turnlane ai --json`）の状態と理由。読むのは AI（秘書など）で、「自分の番が n 件」と人に
 * 伝える元になるので、自分の番に無い your_turn・needs_input（offTurn の付いたもの）を「自分の番」「入力待ち」と読めない形にする。
 * 状態の値は今ある値だけ使い、完了の側（done）に寄せて理由で分ける: handled（人が対応を済ませた）/ grace（猶予中の問い。
 * 返答タスクができると自分の番になる）/ AI 完了は作業項目の理由のまま（pr_open・edits・hook:stop）。offTurn の無いものはそのまま
 */
export function offTurnState(x: {
  status: string;
  reason: string | null;
  offTurn?: OffTurn | undefined;
}): { status: string; reason: string | null } {
  if (x.offTurn === "handled") return { status: "done", reason: "handled" };
  if (x.offTurn === "grace") return { status: "done", reason: "grace" };
  if (x.offTurn === "ai_done") return { status: "done", reason: x.reason };
  return { status: x.status, reason: x.reason };
}

/**
 * MCP の get_ai_work が理由を付ける項目の状態と理由（`turnlane ai --json` も同じ値）: 自分の番に無いもの（offTurnState）と、
 * 利用上限で止まったもの（live.ts の isLimitStop。画面は「利用上限」。状態は done のまま、理由は作業項目の値 rate_limit）。
 * ほかは null（理由を付けない、今までの形）
 */
export function aiWorkState(x: {
  status: string;
  reason: string | null;
  offTurn?: OffTurn | undefined;
}): { status: string; reason: string | null } | null {
  if (x.offTurn) return offTurnState(x);
  if (isLimitStop(x)) return { status: x.status, reason: x.reason };
  return null;
}
