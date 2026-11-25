import { describe, expect, test } from "bun:test";
import { MASK } from "../src/glance/redact.ts";
import { LAST_REPLY_MAX } from "../src/last-reply.ts";
import {
  TRANSCRIPT_ENTRY_MAX,
  TRANSCRIPT_LIMIT_DEFAULT,
  TRANSCRIPT_LIMIT_MAX,
  transcriptLimit,
  transcriptTextOf,
} from "../src/transcript.ts";

/** 合成の鍵（本物ではない） */
const FAKE_SK = `sk-proj${"q1W2e3R4".repeat(4)}`;

describe("transcriptTextOf（ADR 0024）", () => {
  test("文はそのまま。空・null は null", () => {
    expect(transcriptTextOf("  直しました。 \n")).toEqual({
      text: "直しました。",
      truncated: false,
      masked: false,
    });
    expect(transcriptTextOf(null)).toEqual({ text: null, truncated: false, masked: false });
    expect(transcriptTextOf(" ")).toEqual({ text: null, truncated: false, masked: false });
  });

  test("最後の返答より長く持つ（8,000 字で切って truncated、末尾は …）", () => {
    expect(TRANSCRIPT_ENTRY_MAX).toBeGreaterThan(LAST_REPLY_MAX);
    expect(transcriptTextOf("あ".repeat(LAST_REPLY_MAX + 10)).truncated).toBe(false);
    const r = transcriptTextOf("あ".repeat(TRANSCRIPT_ENTRY_MAX + 10));
    expect(r.truncated).toBe(true);
    expect(r.text?.length).toBe(TRANSCRIPT_ENTRY_MAX);
    expect(r.text?.endsWith("…")).toBe(true);
  });

  test("伏せ字は最後の返答と同じ規則。切る前に通す（境目にかかる鍵も伏せる）", () => {
    const r = transcriptTextOf(`export OPENAI_API_KEY=${FAKE_SK}`);
    expect(r.masked).toBe(true);
    expect(r.text).not.toContain(FAKE_SK);
    expect(r.text).toContain(MASK);
    const edge = transcriptTextOf(`${"x ".repeat(TRANSCRIPT_ENTRY_MAX / 2 - 10)}TOKEN=${FAKE_SK}`);
    expect(edge.text).not.toContain(FAKE_SK.slice(0, 12));
    expect(edge.masked).toBe(true);
  });

  test("件数は 1〜50（既定 20）", () => {
    expect(transcriptLimit(undefined)).toBe(TRANSCRIPT_LIMIT_DEFAULT);
    expect(transcriptLimit(Number.NaN)).toBe(TRANSCRIPT_LIMIT_DEFAULT);
    expect(transcriptLimit(0)).toBe(1);
    expect(transcriptLimit(500)).toBe(TRANSCRIPT_LIMIT_MAX);
    expect(transcriptLimit(7.9)).toBe(7);
  });
});
