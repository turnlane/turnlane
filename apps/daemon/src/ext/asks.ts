/**
 * 拡張の部品のうち、図つきの問い（MCP の ask_user。ADR 0022）を読む・答える・閉じるもの（ADR 0025）。画面の口
 * （`GET /api/asks/:id`・`POST /api/asks/:id/answer`・`/dismiss`）と同じ AskService の関数を呼び、検証と閉じ方の規則を
 * 二重に持たない。
 *
 * - 中身は今までどおりデーモンのメモリ（AskStore）にだけある。ここは呼ばれた瞬間に写して返すだけで、何も保存しない
 * - 問いの本体（get）と図の中身（figure）は分けて読む（図は 1 つ 200 KB まであるため）。図は web の枠と同じ
 *   sanitizeFigure を通した静的な HTML / SVG
 * - 変化の知らせ（subscribe）は ID・カード・状態だけ。SSE には何も足さない
 * - このモジュールはロガーを受け取らない（中身をログに出す口を作らない。AskService のログは ID と数だけ）
 */
import { sanitizeFigure } from "@turnlane/core";
import type { AskFigureInput, AskView } from "@turnlane/core/api";
import type { AskService } from "../ask/index.ts";
import { OpError } from "../derive/ops.ts";
import type { ExtAskFigure, ExtAskView, ExtDeps, ExtResult } from "./types.ts";

/** HTTP の ai ルートが取り込みの無いときに返すものと同じ */
const NOT_RUNNING = { ok: false, status: 409, error: "ingestion is not running" } as const;
const NOT_FOUND = { ok: false, status: 404, error: "ask_not_found" } as const;
const CLOSED = { ok: false, status: 409, error: "ask_closed" } as const;
const NO_FIGURE = { ok: false, status: 404, error: "no_figure" } as const;
const INVALID = { ok: false, status: 400, error: "invalid_input" } as const;

/** OpError を同じ形の結果にする（`invalid_input: <項目>` は HTTP の `{ error }` と同じ invalid_input）。ほかの例外はそのまま */
function settle<T>(f: () => T): ExtResult<T> {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (!(e instanceof OpError)) throw e;
    if (e.message.startsWith("invalid_input")) return INVALID;
    return { ok: false, status: e.status, error: e.message };
  }
}

function figureOf(f: AskFigureInput): ExtAskFigure {
  return "html" in f ? { bytes: new TextEncoder().encode(f.html).length } : { error: f.error };
}

/** 画面の形（AskView）から、図の中身を外した形 */
function toExtView(v: AskView): ExtAskView {
  return {
    id: v.id,
    workItemId: v.workItemId,
    state: v.state,
    createdAt: v.createdAt,
    closedAt: v.closedAt,
    ...(v.question !== undefined ? { question: v.question } : {}),
    ...(v.context !== undefined ? { context: v.context } : {}),
    ...(v.options
      ? {
          options: v.options.map((o) => ({
            n: o.n,
            label: o.label,
            description: o.description,
            recommended: o.recommended,
            ...(o.figure ? { figure: figureOf(o.figure) } : {}),
          })),
        }
      : {}),
    ...(v.explain ? { explain: figureOf(v.explain) } : {}),
  };
}

export function extAskAccess(asks: () => AskService | null): ExtDeps["ai"]["asks"] {
  return {
    list(o = {}) {
      const s = asks();
      if (!s) return [];
      return s.store
        .live()
        .filter((r) => r.workItemId !== null)
        .filter((r) => o.workItemId === undefined || r.workItemId === o.workItemId)
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
        .map((r) => ({
          id: r.id,
          workItemId: r.workItemId,
          state: r.state === "answered" ? ("answered" as const) : ("open" as const),
          createdAt: r.createdAt,
          answeredAt: r.answeredAt,
        }));
    },
    get(askId) {
      const s = asks();
      if (!s) return NOT_RUNNING;
      const v = s.store.view(askId);
      return v ? { ok: true, value: toExtView(v) } : NOT_FOUND;
    },
    figure(askId, which) {
      const s = asks();
      if (!s) return NOT_RUNNING;
      const r = s.store.get(askId);
      if (!r) return NOT_FOUND;
      if (r.state !== "open" || !r.content) return CLOSED;
      const f =
        which === "explain"
          ? r.content.explain
          : Number.isInteger(which)
            ? r.content.options[which - 1]?.figure
            : undefined;
      if (!f) return NO_FIGURE;
      return {
        ok: true,
        value: "html" in f ? { html: sanitizeFigure(f.html) } : { error: f.error },
      };
    },
    answer(askId, input) {
      const s = asks();
      if (!s) return NOT_RUNNING;
      return settle(() => s.answer(askId, input));
    },
    dismiss(askId) {
      const s = asks();
      if (!s) return NOT_RUNNING;
      return settle(() => {
        s.dismiss(askId);
        return { state: "dismissed" as const };
      });
    },
    subscribe(l) {
      const s = asks();
      if (!s) return () => {};
      // 拡張の例外で問いの状態の変化（返す・閉じる・MCP のプロセスへの知らせ）を止めない
      const off = s.store.onChange((r) => {
        try {
          l({ id: r.id, workItemId: r.workItemId, state: r.state, live: s.store.isLive(r) });
        } catch {}
      });
      return () => {
        off();
      };
    },
  };
}
