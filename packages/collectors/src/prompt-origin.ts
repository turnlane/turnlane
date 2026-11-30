/**
 * Claude Code の user レコードがどこから来たか（ターンの起点の判定。ai-session-ingestion 1.1、D-360）。取り込みのパーサ・
 * 記録を範囲で読む所・表示の瞬間に読む所（glance・最後の返答・ターンの終わり）が同じ規則を使うように、ここにだけ書く。
 *
 * - `origin.kind` があればそれ（human / task-notification など）
 * - Agent SDK の上のアプリ（T3 Code・Orca など）は人の入力に `origin` を書かず `promptSource` を `sdk` にする。本文は
 *   文字列（T3 Code）か、ブロックの配列（Orca。text のブロックが 1 つ以上で tool_result を含まないもの。image が混ざって
 *   よい）。これを human と同じに扱う。ただし entrypoint が `sdk-*`（プログラム経由。D-342）のもの、`isMeta`、中断の印
 *   （`[Request interrupted`）は人の指示にしない
 * - 本文に触れるのは型と中断の印の判定だけで、戻り値は種類の文字列か真偽値だけ
 */

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});

/** 中断の印の user レコードか（本文の最初の text が `[Request interrupted` で始まる） */
export function isInterruptMarker(raw: unknown): boolean {
  const content = rec(rec(raw).message).content;
  const first = Array.isArray(content)
    ? rec(content.find((c) => rec(c).type === "text")).text
    : content;
  return typeof first === "string" && first.startsWith("[Request interrupted");
}

/** 本文が人の入力の形か: 文字列か、tool_result を含まず text のブロックを 1 つ以上含む配列 */
function promptShaped(content: unknown): boolean {
  if (typeof content === "string") return true;
  if (!Array.isArray(content)) return false;
  let text = false;
  for (const c of content) {
    const t = rec(c).type;
    if (t === "tool_result") return false;
    if (t === "text") text = true;
  }
  return text;
}

/**
 * Agent SDK の上のアプリの人の入力か（origin が無く promptSource が sdk の user レコード）。entrypoint はレコードの値を
 * 使い、無ければ sessionEntrypoint（セッションで先に見た値）を使う
 */
export function isSdkAppPrompt(raw: unknown, sessionEntrypoint?: string): boolean {
  const r = rec(raw);
  if (r.type !== "user" || r.promptSource !== "sdk" || r.isMeta === true) return false;
  if (r.origin !== undefined && r.origin !== null) return false;
  const ep = typeof r.entrypoint === "string" && r.entrypoint ? r.entrypoint : sessionEntrypoint;
  if ((ep ?? "").startsWith("sdk-")) return false;
  return promptShaped(rec(r.message).content) && !isInterruptMarker(r);
}

/**
 * user レコードの起点の種類: `origin.kind`、無ければ Agent SDK の上のアプリの人の入力なら "human"、どちらでもなければ
 * undefined（ツールの結果・メタ・自動圧縮の要約など）
 */
export function claudePromptOrigin(raw: unknown, sessionEntrypoint?: string): string | undefined {
  const kind = rec(rec(raw).origin).kind;
  if (typeof kind === "string" && kind.length > 0) return kind;
  return isSdkAppPrompt(raw, sessionEntrypoint) ? "human" : undefined;
}
