/**
 * セッションの記録を範囲で読む（ADR 0024）の純粋な部分: 記録から取り出した 1 項目の文を、応答の形にする（伏せ字 → 長さの
 * 上限で切る）。記録の読み方（項目の区切り・人の指示の見分け）は collectors の claudeTranscriptRange。
 */
import { redact } from "./glance/redact.ts";

/**
 * 1 項目の文の上限。最後の返答（2,000 字）より長く持つ: 範囲で読むのは会話の流れを追うためで、長い返答の途中で切れると
 * 追えない。送れる指示の上限（ANSWER_MAX 4,000 字）の倍にし、自分の送った指示は切らずに読めるようにする
 */
export const TRANSCRIPT_ENTRY_MAX = 8000;
/** 1 回に読む件数の上限と既定 */
export const TRANSCRIPT_LIMIT_MAX = 50;
export const TRANSCRIPT_LIMIT_DEFAULT = 20;

/** 文 → 伏せ字の後に上限で切った文。伏せ字は切る前に通す（鍵の途中で切れて規則に当たらないのを防ぐ。lastReplyOf と同じ） */
export function transcriptTextOf(raw: string | null | undefined): {
  text: string | null;
  truncated: boolean;
  masked: boolean;
} {
  const s = raw?.trim();
  if (!s) return { text: null, truncated: false, masked: false };
  const r = redact(s);
  const truncated = r.text.length > TRANSCRIPT_ENTRY_MAX;
  return {
    text: truncated ? `${r.text.slice(0, TRANSCRIPT_ENTRY_MAX - 1)}…` : r.text,
    truncated,
    masked: r.masked,
  };
}

/** 件数を 1〜50 に収める（数でなければ既定） */
export function transcriptLimit(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return TRANSCRIPT_LIMIT_DEFAULT;
  return Math.min(TRANSCRIPT_LIMIT_MAX, Math.max(1, Math.floor(n)));
}
