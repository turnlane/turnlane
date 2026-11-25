/**
 * セッションの記録を範囲で読む（ADR 0024）: Claude Code のトランスクリプトから、人の指示と AI の文の項目を古い順に取り出す。
 * 位置（カーソル）は項目の始まりの行のバイト位置。要求のたびにファイルを読み、何も持たない。
 *
 * - ここの関数は本文を返す。呼び出し元（デーモン）は戻り値を応答にだけ入れ、DB・ログ・SSE・MCP・通知・エクスポートに
 *   渡さない。伏せ字と長さの上限は呼び出し元（core の transcriptEntryOf）で通す
 * - 人の指示はパーサのターンの始まりと同じ規則: `origin.kind` が human で isMeta でない user レコードと、Agent SDK の上の
 *   アプリの入力（origin が無く promptSource が sdk、本文が文字列。entrypoint が sdk-* のものは除く。D-360）。
 *   task-notification・自動圧縮の要約（isCompactSummary）・メタの user・中断の印・ツールの結果は指示にしない
 * - AI の項目: assistant レコードの text ブロック（thinking は出さない）と tool_use の名前（引数と結果は出さない）。文の後に
 *   続くツールだけの呼び出しは同じ項目にまとめ、ツールの後に文が来たら新しい項目にする（文だけが続くときは改行 2 つで
 *   つなぐ。最後の返答と同じ）。サブエージェント（isSidechain）は見ない
 * - 人の指示・task-notification・中断の印は AI の項目の区切り
 * - ファイルの読み取りは io（withRootJail が差し替える）を通す。認証ファイルの名前は開かない
 */
import { io, isForbiddenFile } from "./io.ts";
import { promptText } from "./prompt-traits.ts";

/** 1 回の要求で読むバイト数の上限（画像の行が並ぶ記録でも読み終わるように。超えたら続きありとして返す） */
export const RANGE_SCAN_MAX = 32 * 1024 * 1024;
/** 最初に読む窓の大きさ（足りなければ倍にする） */
const FIRST_WINDOW = 256 * 1024;
/** 1 行の上限。超えた行は読まない（画像・大きなツールの結果の行。指示ならその項目は出ない） */
export const RANGE_LINE_MAX = 4 * 1024 * 1024;
/** 1 項目に並べるツールの名前の上限（超えた分は数だけ） */
export const RANGE_TOOLS_MAX = 40;

export interface RawTranscriptEntry {
  /** 項目の始まりの行のバイト位置 */
  offset: number;
  role: "user" | "assistant";
  /** 伏せ字の前の文。ツールだけの AI の項目は null */
  text: string | null;
  /** 項目の始まりの時刻（ms）。読めなければ null */
  at: number | null;
  /** 使ったツールの名前（呼んだ順。同じ名前も並べる。RANGE_TOOLS_MAX まで） */
  tools: string[];
  /** ツールの呼び出しの数（tools が切れていても数える） */
  toolCount: number;
}

export type RangeReadFail = "missing" | "unreadable" | "bad_cursor";

export interface RangeQuery {
  /** この位置の項目より前（古い方）を読む */
  before?: number;
  /** この位置の項目より後（新しい方）を読む */
  after?: number;
  limit: number;
}

export interface RangeResult {
  ok: true;
  entries: RawTranscriptEntry[];
  /** entries[0] より古い項目がある */
  hasBefore: boolean;
  /** 最後の項目より新しい項目がある */
  hasAfter: boolean;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

interface Line {
  offset: number;
  value: unknown;
}

/** 読んだ範囲の行を項目にまとめる（古い順）。窓の始まりの状態は分からないので、最初の項目は欠けていることがある */
function group(lines: readonly Line[]): RawTranscriptEntry[] {
  const out: RawTranscriptEntry[] = [];
  let cur: (RawTranscriptEntry & { parts: string[] }) | null = null;
  let entrypoint: string | undefined;
  const close = () => {
    if (cur) {
      const { parts, ...e } = cur;
      out.push({ ...e, text: parts.length > 0 ? parts.join("\n\n") : null });
    }
    cur = null;
  };
  for (const { offset, value } of lines) {
    const r = rec(value);
    if (r.isSidechain === true) continue;
    const ep = str(r.entrypoint);
    if (ep) entrypoint ??= ep;
    const at = typeof r.timestamp === "string" ? Date.parse(r.timestamp) : Number.NaN;
    const time = Number.isFinite(at) ? at : null;
    if (r.type === "user") {
      if (r.isMeta === true || r.isCompactSummary === true) continue;
      const content = rec(r.message).content;
      const first = Array.isArray(content)
        ? rec(content.find((c) => rec(c).type === "text")).text
        : content;
      const interrupt = typeof first === "string" && first.startsWith("[Request interrupted");
      const origin =
        str(rec(r.origin).kind) ??
        (r.promptSource === "sdk" &&
        typeof content === "string" &&
        !interrupt &&
        !(ep ?? entrypoint ?? "").startsWith("sdk-")
          ? "human"
          : undefined);
      if (origin === "human" && !interrupt) {
        close();
        const t = promptText(content)?.trim();
        out.push({
          offset,
          role: "user",
          text: t ? t : null,
          at: time,
          tools: [],
          toolCount: 0,
        });
        continue;
      }
      // task-notification・中断の印は AI の項目の区切り（項目にはしない）。ツールの結果などは読み飛ばす
      if (origin === "task-notification" || interrupt) close();
      continue;
    }
    if (r.type !== "assistant") continue;
    const content = rec(r.message).content;
    if (!Array.isArray(content)) continue;
    for (const b0 of content) {
      const b = rec(b0);
      if (b.type === "text") {
        const t = typeof b.text === "string" ? b.text.trim() : "";
        if (!t) continue;
        // ツールの後の文は新しい項目
        if (cur && (cur.role !== "assistant" || cur.toolCount > 0)) close();
        cur ??= {
          offset,
          role: "assistant",
          text: null,
          at: time,
          tools: [],
          toolCount: 0,
          parts: [],
        };
        cur.parts.push(t);
      } else if (b.type === "tool_use") {
        if (cur && cur.role !== "assistant") close();
        cur ??= {
          offset,
          role: "assistant",
          text: null,
          at: time,
          tools: [],
          toolCount: 0,
          parts: [],
        };
        cur.toolCount++;
        if (cur.tools.length < RANGE_TOOLS_MAX && typeof b.name === "string")
          cur.tools.push(b.name.slice(0, 120));
      }
    }
  }
  close();
  return out;
}

/** [start, end) を読み、完全な行（JSON）を古い順に。start > 0 なら最初の欠けた行を捨てる */
function readLines(
  path: string,
  start: number,
  end: number,
): { ok: true; lines: Line[]; firstFull: number } | { ok: false } {
  let buf: Buffer;
  try {
    buf = io.readRange(path, start, end - start);
  } catch {
    return { ok: false };
  }
  const lines: Line[] = [];
  let pos = 0;
  if (start > 0) {
    // start の直前が改行でなければ、最初の改行までは欠けた行
    let prev: Buffer;
    try {
      prev = io.readRange(path, start - 1, 1);
    } catch {
      return { ok: false };
    }
    if (prev[0] !== 0x0a) {
      const nl = buf.indexOf(0x0a);
      pos = nl < 0 ? buf.length : nl + 1;
    }
  }
  const firstFull = start + pos;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    // 最後の改行の無い行は書きかけかもしれない（窓の終わりがファイルの終わりのときだけ読む）
    const lineEnd = nl < 0 ? buf.length : nl;
    const len = lineEnd - pos;
    if (len > 0 && len <= RANGE_LINE_MAX) {
      try {
        lines.push({ offset: start + pos, value: JSON.parse(buf.toString("utf8", pos, lineEnd)) });
      } catch {}
    }
    pos = lineEnd + 1;
  }
  return { ok: true, lines, firstFull };
}

/** 位置が行の始まりか（0 か、直前が改行） */
function lineStart(path: string, offset: number, size: number): boolean {
  if (offset === 0) return true;
  if (offset < 0 || offset > size || !Number.isInteger(offset)) return false;
  try {
    return io.readRange(path, offset - 1, 1)[0] === 0x0a;
  } catch {
    return false;
  }
}

/**
 * Claude Code のトランスクリプトを範囲で読む。before も after も無ければ末尾から limit 件。
 * before / after は前の応答の項目の位置（行の始まりでなければ bad_cursor）
 */
export function claudeTranscriptRange(
  path: string,
  q: RangeQuery,
): RangeResult | { ok: false; reason: RangeReadFail } {
  if (isForbiddenFile(path)) return { ok: false, reason: "unreadable" };
  const st = io.stat(path);
  if (!st?.isFile()) return { ok: false, reason: "missing" };
  const size = st.size;
  const limit = Math.max(1, Math.floor(q.limit));
  if (q.after !== undefined) {
    if (!lineStart(path, q.after, size)) return { ok: false, reason: "bad_cursor" };
    return forward(path, q.after, size, limit);
  }
  const end = q.before ?? size;
  if (q.before !== undefined && !lineStart(path, end, size))
    return { ok: false, reason: "bad_cursor" };
  return backward(path, end, size, limit, q.before !== undefined);
}

/** end より前の項目を後ろから limit 件 */
function backward(
  path: string,
  end: number,
  size: number,
  limit: number,
  fromCursor: boolean,
): RangeResult | { ok: false; reason: RangeReadFail } {
  let window = FIRST_WINDOW;
  for (;;) {
    const start = Math.max(0, end - window);
    const r = readLines(path, start, end);
    if (!r.ok) return { ok: false, reason: "unreadable" };
    let entries = group(r.lines);
    // 窓の最初の項目は、窓より前から続いているかもしれないので捨てる（ファイルの始まりから読んだときは捨てない）
    if (start > 0) entries = entries.slice(1);
    const scanned = end - start;
    if (entries.length > limit || start === 0 || scanned >= RANGE_SCAN_MAX) {
      const hasBefore = start > 0 || entries.length > limit;
      return {
        ok: true,
        entries: entries.slice(-limit),
        hasBefore,
        hasAfter: fromCursor && end < size,
      };
    }
    window *= 2;
  }
}

/** after の項目より後の項目を前から limit 件 */
function forward(
  path: string,
  after: number,
  size: number,
  limit: number,
): RangeResult | { ok: false; reason: RangeReadFail } {
  let window = FIRST_WINDOW;
  for (;;) {
    const end = Math.min(size, after + window);
    const r = readLines(path, after, end);
    if (!r.ok) return { ok: false, reason: "unreadable" };
    // after の位置の項目（カーソルの項目）は返さない
    let entries = group(r.lines).filter((e) => e.offset > after);
    const atEnd = end >= size;
    // 窓の最後の項目は、窓より後へ続いているかもしれないので捨てる（ファイルの終わりまで読んだときは捨てない）
    if (!atEnd) entries = entries.slice(0, -1);
    const scanned = end - after;
    if (entries.length > limit || atEnd || scanned >= RANGE_SCAN_MAX) {
      return {
        ok: true,
        entries: entries.slice(0, limit),
        hasBefore: true,
        hasAfter: entries.length > limit || !atEnd,
      };
    }
    window *= 2;
  }
}
