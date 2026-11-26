/**
 * セッションの記録を範囲で読む（ADR 0024。拡張の部品 `ExtDeps.ai.transcript`、ADR 0026。広げた画面の
 * `GET /api/work-items/:id/transcript`）: 呼ばれた瞬間に、その AI 項目のセッションの記録（Claude Code のトランスクリプト）を
 * 読み、人の指示と AI の文の項目を古い順に返す。拡張の部品と HTTP の口はどちらも readTranscriptFor を通る（規則を二重に持たない）。
 *
 * - 読んだ文は返すだけ。DB・ログ・SSE・MCP・通知・記録・エクスポートに渡さない。このモジュールはロガーを受け取らない
 * - 読むセッションは最後の返答と同じ（`sessionOf`: AI 項目の最後のターンのセッション）。カーソルにはセッションが入って
 *   いて、同じ AI 項目のセッションならそれを読む（読んでいる途中で新しいセッションが始まっても、前のセッションを続けて読める）
 * - 伏せ字と長さの上限は core の transcriptTextOf、項目の区切りは collectors の claudeTranscriptRange
 * - 設定「行に中身を出す」（turn.show_detail）がオフなら記録を読まない（off）
 * - Codex・報告などは unsupported
 */
import type { Database } from "bun:sqlite";
import { claudeTranscriptRange, findClaudeTranscript } from "@turnlane/collectors";
import { getSetting, transcriptLimit, transcriptTextOf } from "@turnlane/core";
import type { TranscriptPage, TranscriptQuery } from "@turnlane/core/api";
import { type SessionRow, sessionOf } from "./index.ts";

/** カーソル: `<位置の36進>.<ai_session.id>` */
const encode = (sessionId: string, offset: number) => `${offset.toString(36)}.${sessionId}`;

function decode(c: string): { sessionId: string; offset: number } | null {
  const i = c.indexOf(".");
  if (i <= 0 || i > 12) return null;
  const head = c.slice(0, i);
  if (!/^[0-9a-z]+$/.test(head)) return null;
  const offset = Number.parseInt(head, 36);
  const sessionId = c.slice(i + 1);
  if (!Number.isSafeInteger(offset) || !sessionId || sessionId.length > 64) return null;
  return { sessionId, offset };
}

/** その AI 項目のターンを持つセッション（カーソルのセッションがこの項目のものか確かめる） */
function sessionById(db: Database, workItemId: string, sessionId: string): SessionRow | null {
  return (
    db
      .query<SessionRow, [string, string]>(
        `SELECT s.id, s.tool, s.external_id, s.file_path, s.source_id, src.root_path, NULL AS turn_key
         FROM ai_session s JOIN ai_source src ON src.id = s.source_id
         WHERE s.id = ? AND EXISTS (SELECT 1 FROM ai_turn t WHERE t.session_id = s.id AND t.work_item_id = ?)`,
      )
      .get(sessionId, workItemId) ?? null
  );
}

/** 報告のセッション（ADR 0021）は記録のファイルが無い */
function isReport(db: Database, sessionId: string): boolean {
  return (
    db
      .query<{ e: string | null }, [string]>("SELECT entrypoint AS e FROM ai_session WHERE id = ?")
      .get(sessionId)?.e === "report"
  );
}

/** 記録を範囲で読む。AI 項目が無ければ null */
export function readTranscript(
  db: Database,
  workItemId: string,
  q: TranscriptQuery,
  o: { now: number; showDetail: boolean },
): TranscriptPage | null {
  const wi = db
    .query<{ id: string }, [string]>("SELECT id FROM work_item WHERE id = ? AND deleted_at IS NULL")
    .get(workItemId);
  if (!wi) return null;
  const base = { workItemId, readAt: o.now };
  if (!o.showDetail) return { ...base, state: "off" };
  if (q.before !== undefined && q.after !== undefined) return { ...base, state: "bad_cursor" };
  const raw = q.before ?? q.after;
  let s: SessionRow | null;
  let offset: number | undefined;
  if (raw !== undefined) {
    const c = typeof raw === "string" ? decode(raw) : null;
    s = c ? sessionById(db, workItemId, c.sessionId) : null;
    if (!c || !s) return { ...base, state: "bad_cursor" };
    offset = c.offset;
  } else {
    s = sessionOf(db, workItemId, null);
    if (!s) return { ...base, state: "none" };
  }
  if (s.tool !== "claude_code" || isReport(db, s.id)) return { ...base, state: "unsupported" };
  const path = findClaudeTranscript(s.root_path, s.file_path, s.external_id);
  if (!path) return { ...base, state: "gone" };
  const limit = transcriptLimit(q.limit);
  const r = claudeTranscriptRange(path, {
    limit,
    ...(offset !== undefined
      ? q.before !== undefined
        ? { before: offset }
        : { after: offset }
      : {}),
  });
  if (!r.ok)
    return {
      ...base,
      state:
        r.reason === "missing" ? "gone" : r.reason === "bad_cursor" ? "bad_cursor" : "unreadable",
    };
  const sessionId = s.id;
  return {
    ...base,
    state: "ok",
    sessionId,
    entries: r.entries.map((e) => ({
      cursor: encode(sessionId, e.offset),
      role: e.role,
      ...transcriptTextOf(e.text),
      at: e.at,
      tools: e.tools,
      toolCount: e.toolCount,
    })),
    hasBefore: r.hasBefore,
    hasAfter: r.hasAfter,
  };
}

/**
 * 設定「行に中身を出す」（turn.show_detail）を読んで readTranscript を呼ぶ。拡張の部品（ext/sessions.ts）と HTTP の口
 * （GET /api/work-items/:id/transcript）が同じこの関数を通る。AI 項目が無ければ null
 */
export function readTranscriptFor(
  sqlite: Database,
  db: Parameters<typeof getSetting>[0],
  workItemId: string,
  q: TranscriptQuery,
  now: number,
): TranscriptPage | null {
  return readTranscript(sqlite, workItemId, q, {
    now,
    showDetail: getSetting<unknown>(db, "turn.show_detail") !== false,
  });
}
