/**
 * セッションの記録を範囲で読む（ADR 0024）の型。拡張の部品 `ExtDeps.ai.transcript` と、広げた画面の
 * `GET /api/work-items/:id/transcript`（ADR 0026。no-store）が返す（どちらも同じ関数を通る）。
 * 要求のたびに記録を読むだけで、DB・ログ・SSE・MCP・エクスポートには出さない。
 */
import type { EpochMs } from "./common.ts";

/**
 * 読めたか
 * - ok: 読めた（項目が 0 件のこともある）
 * - none: AI 項目にセッションが無い
 * - gone: 記録が無い・消えている
 * - unreadable: 記録はあるが読めない
 * - off: 設定「行に中身を出す」（turn.show_detail）がオフ（記録を読まない）
 * - unsupported: 範囲で読めない取り込み元（Codex・報告など）
 * - bad_cursor: before / after がこの AI 項目の記録の位置でない（記録が書き換わった・別の項目の位置）
 */
export type TranscriptState =
  | "ok"
  | "none"
  | "gone"
  | "unreadable"
  | "off"
  | "unsupported"
  | "bad_cursor";

export interface TranscriptEntry {
  /** 項目の位置（そのまま before / after に渡す。中身の形に頼らない） */
  cursor: string;
  /** user: 人の指示。assistant: AI の文とツールの呼び出し */
  role: "user" | "assistant";
  /** 文（伏せ字の後、TRANSCRIPT_ENTRY_MAX 字まで）。ツールだけの AI の項目は null */
  text: string | null;
  /** 長さの上限で切った */
  truncated: boolean;
  /** 伏せ字を入れた */
  masked: boolean;
  /** 項目の始まりの時刻。読めなければ null */
  at: EpochMs | null;
  /** 使ったツールの名前（呼んだ順。引数と結果は出さない。40 個まで） */
  tools: string[];
  /** ツールの呼び出しの数（tools が切れていても数える） */
  toolCount: number;
}

export interface TranscriptPage {
  workItemId: string;
  state: TranscriptState;
  /** 読んだセッション（ai_session.id）。state が ok のとき */
  sessionId?: string;
  /** 古い順。state が ok のとき */
  entries?: TranscriptEntry[];
  /** entries[0] より古い項目がある（before に entries[0].cursor を渡すと続きを読める） */
  hasBefore?: boolean;
  /** 最後の項目より新しい項目がある（after に最後の cursor を渡す）。末尾の項目は、動作中なら後で文やツールが増えうる */
  hasAfter?: boolean;
  readAt: EpochMs;
}

export interface TranscriptQuery {
  /** この項目より古い方を読む */
  before?: string;
  /** この項目より新しい方を読む（before と同時には渡さない） */
  after?: string;
  /** 件数（1〜50。既定 20） */
  limit?: number;
}
