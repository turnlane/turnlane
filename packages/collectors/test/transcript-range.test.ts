/**
 * 記録を範囲で読む（ADR 0024）: 合成の JSONL（本文はすべて合成のダミー）で、項目の区切り・人の指示の見分け・カーソルの前後
 * を確かめる
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeTranscriptRange, type RawTranscriptEntry } from "../src/transcript-range.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "turnlane-range-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 10, 1, 0, 0);
let n = 0;
const at = () => new Date(T0 + ++n * 1000).toISOString();
const human = (text: string, extra: object = {}) => ({
  type: "user",
  timestamp: at(),
  origin: { kind: "human" },
  promptSource: "typed",
  message: { role: "user", content: text },
  ...extra,
});
const assistant = (content: object[], extra: object = {}) => ({
  type: "assistant",
  timestamp: at(),
  message: { id: `m${++n}`, role: "assistant", content },
  ...extra,
});
const txt = (text: string) => ({ type: "text", text });
const tool = (name: string) => ({
  type: "tool_use",
  id: `tu${++n}`,
  name,
  input: { command: "(secret args)" },
});
const result = () => ({
  type: "user",
  timestamp: at(),
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: "x", content: "(secret output)" }],
  },
});

function write(records: object[], trailingNewline = true): string {
  const p = join(dir, "s.jsonl");
  writeFileSync(
    p,
    records.map((r) => JSON.stringify(r)).join("\n") + (trailingNewline ? "\n" : ""),
  );
  return p;
}

const brief = (es: RawTranscriptEntry[]) =>
  es.map((e) => [e.role, e.text, e.tools.join(",")].filter((x) => x).join(" | "));

function read(p: string, q: { before?: number; after?: number; limit: number }) {
  const r = claudeTranscriptRange(p, q);
  if (!r.ok) throw new Error(r.reason);
  return r;
}

describe("claudeTranscriptRange", () => {
  test("人の指示と AI の文を古い順に。文の後のツールは同じ項目、ツールの後の文は新しい項目。thinking・引数・結果は出さない", () => {
    const ask = human("(ask 1)");
    const p = write([
      { type: "summary", summary: "(title)" },
      ask,
      assistant([{ type: "thinking", thinking: "(thinking)" }]),
      assistant([txt("(plan)")]),
      assistant([tool("Read")]),
      result(),
      assistant([tool("Bash")]),
      result(),
      assistant([txt("(done 1)")]),
      assistant([txt("(done 2)")]),
      { type: "system", subtype: "turn_duration", durationMs: 1 },
    ]);
    const r = read(p, { limit: 50 });
    expect(brief(r.entries)).toEqual([
      "user | (ask 1)",
      "assistant | (plan) | Read,Bash",
      "assistant | (done 1)\n\n(done 2)",
    ]);
    expect(r.entries[1]?.toolCount).toBe(2);
    expect(r.hasBefore).toBe(false);
    expect(r.hasAfter).toBe(false);
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(JSON.stringify(r)).not.toContain("(thinking)");
    expect(r.entries[0]?.at).toBe(Date.parse(ask.timestamp));
  });

  test("指示でないもの: 自動圧縮の要約・メタ・task-notification・中断の印・サブエージェント・プログラム経由の SDK の入力", () => {
    const p = write([
      human("(ask)"),
      assistant([txt("(a1)")]),
      {
        type: "user",
        timestamp: at(),
        isCompactSummary: true,
        message: { role: "user", content: "(compact summary)" },
      },
      human("(meta)", { isMeta: true }),
      assistant([txt("(a2)")]),
      human("(notification)", { origin: { kind: "task-notification" } }),
      assistant([txt("(a3)")]),
      {
        type: "user",
        timestamp: at(),
        message: {
          role: "user",
          content: [{ type: "text", text: "[Request interrupted by user]" }],
        },
      },
      assistant([txt("(sidechain)")], { isSidechain: true }),
      {
        type: "user",
        timestamp: at(),
        entrypoint: "sdk-ts",
        promptSource: "sdk",
        message: { role: "user", content: "(program input)" },
      },
      assistant([txt("(a4)")]),
    ]);
    expect(brief(read(p, { limit: 50 }).entries)).toEqual([
      "user | (ask)",
      // 要約・メタは区切りにしない（同じ文のまとまり）。task-notification・中断の印は区切り
      "assistant | (a1)\n\n(a2)",
      "assistant | (a3)",
      "assistant | (a4)",
    ]);
  });

  test("Agent SDK の上のアプリの入力（origin が無く promptSource が sdk）は人の指示", () => {
    const p = write([
      {
        type: "user",
        timestamp: at(),
        entrypoint: "claude-desktop",
        promptSource: "sdk",
        message: { role: "user", content: "(app prompt)" },
      },
      assistant([txt("(reply)")]),
    ]);
    expect(brief(read(p, { limit: 50 }).entries)).toEqual([
      "user | (app prompt)",
      "assistant | (reply)",
    ]);
  });

  test("Agent SDK の上のアプリの入力で本文が text のブロックの配列（Orca）も、文字列と同じく人の指示", () => {
    const app = (content: unknown, entrypoint = "orca") => ({
      type: "user",
      timestamp: at(),
      entrypoint,
      promptSource: "sdk",
      message: { role: "user", content },
    });
    const p = write([
      app([{ type: "text", text: "(block prompt)" }]),
      assistant([txt("(r1)")]),
      app([{ type: "image" }, { type: "text", text: "(with image)" }]),
      assistant([txt("(r2)")]),
      app([{ type: "tool_result", tool_use_id: "x" }]),
      assistant([txt("(r3)")]),
      app([{ type: "text", text: "(program input)" }], "sdk-ts"),
      assistant([txt("(r4)")]),
    ]);
    expect(brief(read(p, { limit: 50 }).entries)).toEqual([
      "user | (block prompt)",
      "assistant | (r1)",
      "user | (with image)",
      // ツールの結果・sdk-* の入力は指示にも区切りにもしない
      "assistant | (r2)\n\n(r3)\n\n(r4)",
    ]);
  });

  test("ツールだけのターン: 文の無い AI の項目（text が null、ツールの名前だけ）", () => {
    const p = write([
      human("(go)"),
      assistant([tool("Edit")]),
      result(),
      assistant([tool("Write")]),
    ]);
    const r = read(p, { limit: 50 });
    expect(brief(r.entries)).toEqual(["user | (go)", "assistant | Edit,Write"]);
    expect(r.entries[1]?.text).toBeNull();
  });

  test("カーソルの前後: 末尾から limit 件 → before で古い方 → after で新しい方。続きの印", () => {
    const recs: object[] = [];
    for (let i = 1; i <= 7; i++) recs.push(human(`(q${i})`), assistant([txt(`(r${i})`)]));
    const p = write(recs);
    const tail = read(p, { limit: 4 });
    expect(brief(tail.entries)).toEqual([
      "user | (q6)",
      "assistant | (r6)",
      "user | (q7)",
      "assistant | (r7)",
    ]);
    expect(tail).toMatchObject({ hasBefore: true, hasAfter: false });
    const older = read(p, { before: tail.entries[0]?.offset ?? -1, limit: 4 });
    expect(brief(older.entries)).toEqual([
      "user | (q4)",
      "assistant | (r4)",
      "user | (q5)",
      "assistant | (r5)",
    ]);
    expect(older).toMatchObject({ hasBefore: true, hasAfter: true });
    const first = read(p, { before: older.entries[0]?.offset ?? -1, limit: 50 });
    expect(first.entries).toHaveLength(6);
    expect(first).toMatchObject({ hasBefore: false, hasAfter: true });
    const newer = read(p, { after: older.entries[1]?.offset ?? -1, limit: 3 });
    expect(brief(newer.entries)).toEqual(["user | (q5)", "assistant | (r5)", "user | (q6)"]);
    expect(newer).toMatchObject({ hasBefore: true, hasAfter: true });
    const last = read(p, { after: tail.entries[2]?.offset ?? -1, limit: 3 });
    expect(brief(last.entries)).toEqual(["assistant | (r7)"]);
    expect(last.hasAfter).toBe(false);
    const none = read(p, { after: tail.entries[3]?.offset ?? -1, limit: 3 });
    expect(none.entries).toEqual([]);
    expect(none.hasAfter).toBe(false);
  });

  test("窓を広げても区切りは同じ（大きな記録を 1 件ずつ後ろから読んだ結果が、全部を読んだ結果と一致する）", () => {
    const recs: object[] = [];
    const big = "x".repeat(40_000);
    for (let i = 1; i <= 30; i++) {
      recs.push(human(`(q${i})`));
      recs.push(assistant([txt(`(plan${i})`)]), assistant([tool("Read")]), result());
      recs.push(assistant([tool("Bash")]), result(), assistant([txt(`(r${i}) ${big}`)]));
      recs.push(assistant([txt(`(more${i})`)]));
    }
    const p = write(recs);
    const all = read(p, { limit: 50 });
    expect(all.hasBefore).toBe(true);
    // 後ろから 1 件ずつ
    const back: RawTranscriptEntry[] = [];
    let cur: number | undefined;
    for (;;) {
      const r = read(p, cur === undefined ? { limit: 1 } : { before: cur, limit: 1 });
      back.unshift(...r.entries);
      if (!r.hasBefore) break;
      cur = r.entries[0]?.offset;
    }
    expect(back).toHaveLength(90);
    expect(brief(back.slice(-50))).toEqual(brief(all.entries));
    // 前から 7 件ずつ
    const fwd: RawTranscriptEntry[] = [back[0] as RawTranscriptEntry];
    for (;;) {
      const r = read(p, { after: fwd.at(-1)?.offset ?? -1, limit: 7 });
      fwd.push(...r.entries);
      if (!r.hasAfter) break;
    }
    expect(brief(fwd)).toEqual(brief(back));
    expect(fwd.map((e) => e.offset)).toEqual(back.map((e) => e.offset));
  });

  test("最後の行に改行が無くても読む。位置が行の始まりでなければ bad_cursor、ファイルが無ければ missing", () => {
    const p = write([human("(q)"), assistant([txt("(r)")])], false);
    expect(brief(read(p, { limit: 5 }).entries)).toEqual(["user | (q)", "assistant | (r)"]);
    expect(claudeTranscriptRange(p, { before: 3, limit: 5 })).toEqual({
      ok: false,
      reason: "bad_cursor",
    });
    expect(claudeTranscriptRange(p, { after: 10_000_000, limit: 5 })).toEqual({
      ok: false,
      reason: "bad_cursor",
    });
    expect(claudeTranscriptRange(join(dir, "none.jsonl"), { limit: 5 })).toEqual({
      ok: false,
      reason: "missing",
    });
  });

  test("壊れた行・知らない型は読み飛ばす", () => {
    const p = join(dir, "s.jsonl");
    writeFileSync(
      p,
      [
        JSON.stringify(human("(q)")),
        "{not json",
        JSON.stringify({ type: "unknown-kind", timestamp: at() }),
        JSON.stringify(assistant([txt("(r)")])),
      ].join("\n"),
    );
    expect(brief(read(p, { limit: 5 }).entries)).toEqual(["user | (q)", "assistant | (r)"]);
  });
});
