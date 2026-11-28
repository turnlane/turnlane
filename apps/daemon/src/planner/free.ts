/**
 * 期間の空き（GET /api/free-slots。m2-api.md 46 章）。日ごとの空き枠はデイビューの空き枠と同じ関数（core の daySlots）で、
 * ボードの列（計画の目安・稼働日・論理日の区分・時間ブロック）と busy な予定（終日・取り消し・自分の時間ブロックの予定を
 * 除く）から作る。文は core の freeText。予定の題・場所・カレンダー名は使わない。
 */
import type { Database } from "bun:sqlite";
import { addDays, dayStartMs, type TurnlaneSettings, type WorkdayRule } from "@turnlane/core";
import type { FreeSlotsResponse } from "@turnlane/core/api";
import {
  FREE_MIN_DEFAULT,
  FREE_MIN_HIGHEST,
  FREE_MIN_LOWEST,
  type FreeLang,
  type FreeRangeError,
  freeRange,
  freeText,
  resolveFreeRange,
} from "@turnlane/core/web";
import { buildBoard } from "./board.ts";
import { readMeta } from "./common.ts";
import { busyIntervals } from "./day.ts";

export interface FreeRangeQuery {
  from?: string | undefined;
  to?: string | undefined;
  days?: number | undefined;
  minMinutes?: number | undefined;
  lang?: FreeLang | undefined;
  /** 文の最後に時間帯の 1 行を足す */
  withTz?: boolean | undefined;
}

export type FreeRangeResult =
  | { ok: true; value: FreeSlotsResponse }
  | { ok: false; error: FreeRangeError | "bad_min" };

export function buildFreeRange(
  db: Database,
  settings: TurnlaneSettings,
  now: number,
  rev: number,
  q: FreeRangeQuery,
  defaultLang: FreeLang,
  rule: WorkdayRule = { weekdays: settings.workdays, holidays: new Set() },
): FreeRangeResult {
  const meta = readMeta(settings, now, rev);
  const minMinutes = q.minMinutes ?? FREE_MIN_DEFAULT;
  if (
    !Number.isInteger(minMinutes) ||
    minMinutes < FREE_MIN_LOWEST ||
    minMinutes > FREE_MIN_HIGHEST
  )
    return { ok: false, error: "bad_min" };
  const range = resolveFreeRange({ today: meta.today, from: q.from, to: q.to, days: q.days });
  if (!range.ok) return range;
  const { from, to } = range;
  const lang = q.lang ?? defaultLang;
  const days = db.transaction(() => {
    const board = buildBoard(db, settings, now, rev, from, to, rule);
    // busy な予定は期間の論理日の全体で 1 回読む（日ごとの窓で切る）
    const busy = busyIntervals(
      db,
      dayStartMs(from, settings.tz, settings.dayBoundary),
      dayStartMs(addDays(to, 1), settings.tz, settings.dayBoundary),
    );
    return freeRange(board.days, busy, now, minMinutes);
  })();
  const text = freeText(days, {
    lang,
    tz: settings.tz,
    today: meta.today,
    from,
    to,
    minMinutes,
    withTz: q.withTz === true,
    now,
  });
  return { ok: true, value: { ...meta, from, to, minMinutes, lang, days, text } };
}
