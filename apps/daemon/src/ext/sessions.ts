/**
 * 拡張の部品のうち、AI の作業の記録を読む・次の指示と答えを送るもの（ADR 0024）。HTTP のハンドラと同じ関数
 * （`readTranscript`、`Answerer` の wait・answer・instructCheck・instruct）を呼び、判定と送信の規則を二重に持たない。
 *
 * - 入力は HTTP と同じ zod の形（answer/input.ts）で検証する。合わなければ 400 invalid_input（HTTP と同じ）
 * - 送るのは拡張が呼んだときだけ。確かめ（終わったセッションに打たない・待ちが閉じていれば送らない・確かめが落ちたら
 *   端末を探さない）は Answerer の中にあり、ここから迂回する口は無い
 * - 読んだ文・送った文はここでログにも SSE にも出さない（このモジュールはロガーを受け取らない）
 */
import type { Database } from "bun:sqlite";
import { getSetting } from "@turnlane/core";
import type { AnswerInput, InstructInput } from "@turnlane/core/api";
import type { AiSystem } from "../ai.ts";
import { answerInput, instructInput } from "../answer/input.ts";
import { OpError } from "../derive/ops.ts";
import { readTranscript } from "../glance/transcript.ts";
import type { ExtDeps, ExtResult } from "./types.ts";

export interface ExtSessionParts {
  sqlite: Database;
  db: Parameters<typeof getSetting>[0];
  now: () => number;
  ai: AiSystem | null;
}

/** HTTP の ai ルートが取り込みの無いときに返すものと同じ */
const NOT_RUNNING = { ok: false, status: 409, error: "ingestion is not running" } as const;
const NOT_FOUND = { ok: false, status: 404, error: "not_found" } as const;
const INVALID = { ok: false, status: 400, error: "invalid_input" } as const;

/** OpError（HTTP では状態コードと `{ error }`）を同じ形の結果にする。ほかの例外はそのまま投げる */
async function settle<T>(f: () => Promise<T>): Promise<ExtResult<T>> {
  try {
    return { ok: true, value: await f() };
  } catch (e) {
    if (e instanceof OpError) return { ok: false, status: e.status, error: e.message };
    throw e;
  }
}

/** settle に加えて、null（AI 項目が無い）を 404 not_found にする（HTTP と同じ） */
async function settleFound<T>(f: () => Promise<T | null>): Promise<ExtResult<T>> {
  const r = await settle(f);
  if (!r.ok) return r;
  return r.value === null ? NOT_FOUND : { ok: true, value: r.value };
}

type SessionAccess = Pick<
  ExtDeps["ai"],
  "transcript" | "instructCheck" | "instruct" | "wait" | "answer"
>;

export function extSessionAccess(p: ExtSessionParts): SessionAccess {
  const answerer = () => p.ai?.deps.answerer ?? null;
  return {
    transcript(workItemId, q = {}) {
      const r = readTranscript(p.sqlite, workItemId, q, {
        now: p.now(),
        showDetail: getSetting<unknown>(p.db, "turn.show_detail") !== false,
      });
      return r ? { ok: true, value: r } : NOT_FOUND;
    },
    async instructCheck(workItemId) {
      const a = answerer();
      if (!a) return NOT_RUNNING;
      return settleFound(() => a.instructCheck(workItemId));
    },
    async instruct(workItemId, input: InstructInput) {
      const a = answerer();
      if (!a) return NOT_RUNNING;
      const v = instructInput.safeParse(input);
      if (!v.success) return INVALID;
      return settle(() => a.instruct(workItemId, v.data));
    },
    async wait(workItemId) {
      const a = answerer();
      if (!a) return NOT_RUNNING;
      return settleFound(() => a.wait(workItemId));
    },
    async answer(workItemId, input: AnswerInput) {
      const a = answerer();
      if (!a) return NOT_RUNNING;
      const v = answerInput.safeParse(input);
      if (!v.success) return INVALID;
      return settle(() => a.answer(workItemId, v.data as AnswerInput));
    },
  };
}
