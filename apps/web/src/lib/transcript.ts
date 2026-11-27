/**
 * 広げた画面で会話をさかのぼる（ux-mvp 4.24 の「会話をさかのぼる」、ADR 0026）の純粋な部分: 読んだ範囲のつなぎ方、
 * 最後の返答と重ねない規則、時刻の出し方、スクロールの位置。画面の部品は components/Transcript.tsx、読み込みは
 * data/transcript.ts。読んだ項目は広げている間だけ部品の状態に持ち、閉じたら捨てる（保存しない）
 */
import type { TranscriptEntry, TranscriptState } from "@turnlane/core/web";
import { wallClock } from "@turnlane/core/web";

/** 読んだ範囲（古い順） */
export interface TalkRange {
  sessionId: string;
  entries: TranscriptEntry[];
  /** entries[0] より古い項目がある */
  hasBefore: boolean;
}

/**
 * 末尾を読み直した結果をつなぐ（新しい返答・伸びた最後の項目）。
 * - まだ何も無い・セッションが変わった: 読んだ末尾に置き換える（reset）
 * - 末尾の最初の項目が手元にある: そこから後ろを末尾で置き換える（最後の項目が伸びていても新しい中身になる）
 * - 末尾が手元の最初の項目まで含む: 末尾に置き換える
 * - 重ならない（末尾の 1 回の量より多く増えた）: gap。呼ぶ側は after で抜けを埋める
 */
export function mergeTail(
  cur: TalkRange | null,
  tail: { sessionId: string; entries: TranscriptEntry[]; hasBefore: boolean },
): { kind: "reset" | "merge"; range: TalkRange } | { kind: "gap" } {
  const reset = { kind: "reset" as const, range: { ...tail } };
  if (!cur || cur.sessionId !== tail.sessionId || cur.entries.length === 0) return reset;
  const head = tail.entries[0];
  if (!head) return reset;
  const i = cur.entries.findIndex((e) => e.cursor === head.cursor);
  if (i >= 0)
    return {
      kind: "merge",
      range: { ...cur, entries: [...cur.entries.slice(0, i), ...tail.entries] },
    };
  const first = cur.entries[0]?.cursor;
  if (tail.entries.some((e) => e.cursor === first)) return { kind: "merge", range: { ...tail } };
  return { kind: "gap" };
}

/** after で読んだ続きをつなぐ（after の項目までを残し、その後ろを読んだもので置き換える） */
export function mergeAfter(cur: TalkRange, after: string, entries: TranscriptEntry[]): TalkRange {
  const i = cur.entries.findIndex((e) => e.cursor === after);
  const keep = i >= 0 ? cur.entries.slice(0, i + 1) : cur.entries;
  const seen = new Set(keep.map((e) => e.cursor));
  return { ...cur, entries: [...keep, ...entries.filter((e) => !seen.has(e.cursor))] };
}

/** 前の分（before で読んだもの）を上に足す。同じ位置は重ねない */
export function prependOlder(
  cur: TalkRange,
  page: { entries: TranscriptEntry[]; hasBefore: boolean },
): TalkRange {
  const seen = new Set(cur.entries.map((e) => e.cursor));
  const older = page.entries.filter((e) => !seen.has(e.cursor));
  // 1 件も読めずに「まだ前がある」（1 回に読む量の上限で項目が取れなかった）ときは、続きの位置が無いので終わりにする
  return {
    ...cur,
    entries: [...older, ...cur.entries],
    hasBefore: older.length > 0 && page.hasBefore,
  };
}

/** 末尾を読み直すときに after に渡す位置（最後の項目は伸びうるので、その 1 つ前）。無ければ末尾から読む */
export function refreshCursor(r: TalkRange): string | null {
  return r.entries.length >= 2 ? (r.entries.at(-2)?.cursor ?? null) : null;
}

/**
 * 一覧の最後の項目を、下の「最後の返答」（待ちなら問い）の節が出すか。出すなら一覧では出さない（同じ文を 2 回出さない）。
 * AI の文の項目で、最後の返答が読めている（ok）か、問いの全文を出しているとき
 */
export function lastShownBelow(
  entries: TranscriptEntry[],
  below: { replyOk: boolean; questionShown: boolean },
): boolean {
  const last = entries.at(-1);
  return (
    !!last && last.role === "assistant" && !!last.text && (below.replyOk || below.questionShown)
  );
}

/** 一覧に出す項目（最後の返答の節が出すものを除く） */
export function listedEntries(
  entries: TranscriptEntry[],
  below: { replyOk: boolean; questionShown: boolean },
): TranscriptEntry[] {
  return lastShownBelow(entries, below) ? entries.slice(0, -1) : entries;
}

/**
 * 発言の前の空き: 同じ人の続きは詰め（same）、話し手が変わる所は広げる（turn）。一覧の最初の項目は first（はじめの印・
 * 読んでいる間の 1 行の下）
 */
export type TalkSpacing = "first" | "same" | "turn";

export function talkSpacing(
  prev: TranscriptEntry["role"] | null,
  role: TranscriptEntry["role"],
): TalkSpacing {
  if (prev === null) return "first";
  return prev === role ? "same" : "turn";
}

/** 発言の時刻。今日なら `9:05`、ほかの日なら `11/26 9:05`（ロケールに関係なく ASCII。fmtClock と同じ形） */
export function talkTime(ms: number, today: string, tz: string): string {
  const w = wallClock(ms, tz);
  const clock = `${w.hour}:${String(w.minute).padStart(2, "0")}`;
  const date = `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  return date === today ? clock : `${w.month}/${w.day} ${clock}`;
}

/** ツールの 1 行の名前（呼んだ順に、同じ名前は 1 つに。`Read ×3`） */
export function toolNames(tools: string[]): string {
  const n = new Map<string, number>();
  for (const t of tools) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].map(([name, c]) => (c > 1 ? `${name} ×${c}` : name)).join(", ");
}

/** 一覧の上に 1 行を出す状態（読めない・対応していない）。none（セッションが無い）・off（設定でオフ）は何も出さない */
export function talkNote(
  state: TranscriptState | null,
): "unsupported" | "gone" | "unreadable" | null {
  if (state === "unsupported" || state === "gone" || state === "unreadable") return state;
  if (state === "bad_cursor") return "unreadable";
  return null;
}

/** スクロールの位置の余白（px） */
export const TALK_PAD = 24;
/** 上からこの距離に入ったら前の分を読む（px） */
export const TALK_NEAR_TOP = 400;

/**
 * 開いたとき・下を追っているときの位置（「いつもの位置」）: 最後の返答（待ちなら問い）の節が見える位置。節が画面に収まれば
 * その下端を画面の下に、収まらなければ節の上端を画面の上に揃える
 */
export function homeTop(o: {
  currentTop: number;
  currentHeight: number;
  clientHeight: number;
  scrollHeight: number;
}): number {
  const max = Math.max(0, o.scrollHeight - o.clientHeight);
  const t =
    o.currentHeight + 2 * TALK_PAD > o.clientHeight
      ? o.currentTop - TALK_PAD
      : o.currentTop + o.currentHeight + TALK_PAD - o.clientHeight;
  return Math.min(max, Math.max(0, t));
}

/** いつもの位置（か、それより下）を見ているか。見ていれば新しい返答で下へ追う */
export function following(scrollTop: number, home: number): boolean {
  return scrollTop >= home - TALK_PAD;
}

/** 上に足した後の位置（足した高さだけ下げて、見ていた所を動かさない） */
export function keepAfterPrepend(prevTop: number, prevHeight: number, nextHeight: number): number {
  return prevTop + Math.max(0, nextHeight - prevHeight);
}
