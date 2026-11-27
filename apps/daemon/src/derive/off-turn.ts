/**
 * 画面に出す状態（ADR 0028）: your_turn・needs_input の作業項目のうち、自分の番（queue()）に無いものの訳を 1 か所で決める
 * （core の offTurnOf）。結果は項目の `offTurn` として、ボード・デイビュー・詳細・AI の画面・検索の応答と、拡張の day.get、
 * GET /api/work-items（CLI の turnlane ai・MCP の get_ai_work が読む）、頼んだタスクの AI（TaskAiView）に付ける。作業項目の
 * 状態の列・集計の値は変えない
 */
import type { Database } from "bun:sqlite";
import { type derive, offTurnOf, type TurnlaneSettings } from "@turnlane/core";
import type { OffTurn } from "@turnlane/core/api";
import { graceQueue, queuedWorkItemIds, SHOWN_KINDS } from "./views.ts";

export type OffTurnMap = ReadonlyMap<string, OffTurn>;

/**
 * 作業項目 → 自分の番に無い訳。your_turn・needs_input で、自分の番に無いものだけ（隠した項目は除く）。
 * waits は runner のセッションの待ち（猶予中の問い。graceQueue と同じ）、asking は図つきの問いが開いているカード
 */
export function offTurnMap(
  db: Database,
  settings: TurnlaneSettings,
  now: number,
  waits: ReadonlyMap<string, derive.SessionWait>,
  asking: ReadonlySet<string>,
): Map<string, OffTurn> {
  const out = new Map<string, OffTurn>();
  const rows = db
    .query<
      { id: string; status: string; status_reason: string | null; closed_current: number },
      []
    >(
      // 今の待ちのタスク: 今の状態になった時刻以後に作られた YOUR TURN のタスク（queue() と同じ種類）で、閉じたもの
      `SELECT w.id, w.status, w.status_reason,
              EXISTS (SELECT 1 FROM follow_up f WHERE f.work_item_id = w.id AND f.deleted_at IS NULL
                AND f.kind IN (${SHOWN_KINDS.map((k) => `'${k}'`).join(",")})
                AND f.status IN ('done', 'dismissed', 'expired', 'superseded')
                AND f.created_at >= w.status_changed_at) AS closed_current
       FROM work_item w
       WHERE w.deleted_at IS NULL AND w.hidden_at IS NULL AND w.status IN ('your_turn', 'needs_input')`,
    )
    .all();
  if (rows.length === 0) return out;
  const queued = queuedWorkItemIds(db);
  const left = rows.filter((r) => !queued.has(r.id));
  if (left.length === 0) return out;
  const grace = new Set(graceQueue(db, settings, now, waits).map((x) => x.workItemId));
  for (const r of left) {
    const v = offTurnOf(
      { status: r.status, reason: r.status_reason },
      {
        queued: false,
        grace: grace.has(r.id),
        asking: asking.has(r.id),
        closedCurrent: r.closed_current === 1,
      },
    );
    if (v) out.set(r.id, v);
  }
  return out;
}

/** 項目に offTurn を付ける（無ければそのまま） */
export function withOffTurn<T extends { id: string }>(
  x: T,
  m: OffTurnMap,
): T & { offTurn?: OffTurn } {
  const v = m.get(x.id);
  return v ? { ...x, offTurn: v } : x;
}

/**
 * 頼んだタスクの AI（TaskAiView。launch/views.ts の aiByTask）のための入口。タスクの一覧はボード・Inbox・詳細・検索など多くの
 * 応答から組み立てられ、どれも DB だけを受け取るので、AI の仕組み（ai.ts）が DB ごとに offTurnMap の作り方を置いておく。
 * 置かれていない（AI の仕組みの無いテストなど）ときは空
 */
const providers = new WeakMap<Database, () => OffTurnMap>();

export function provideOffTurn(db: Database, fn: () => OffTurnMap): void {
  providers.set(db, fn);
}

export function offTurnFor(db: Database): OffTurnMap {
  return providers.get(db)?.() ?? new Map();
}
