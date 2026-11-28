/**
 * 期間の空き（「いつ空いていますか」に答える文。m2-api.md 46 章）。
 *
 * 空きの決まりはデイビューの空き枠（`freeSlots`。計画の目安の窓から busy な予定と時間ブロックを引いた区間、15 分単位、
 * 今日は今より後）と同じで、ここでは期間に広げる所と文にする所だけを持つ。
 *
 * - 期間は from〜to の日付（両端を含む）。最大 31 日
 * - 計画の目安の無い日（稼働日でない・目安の無い曜日）と、最低の長さに届く空きの無い日は返さない
 * - 文は 1 日 1 行。時刻のほかは何も入れない（予定の題・場所・カレンダー名を入れない）
 */
import type { Interval } from "../api/common.ts";
import { addDays, isLocalDate, wallClock } from "../dates.ts";
import { fmtClock } from "../format.ts";
import { freeSlots, planWindow } from "./capacity.ts";

/** 期間の上限（日数。両端を含む） */
export const FREE_RANGE_MAX_DAYS = 31;
/** 期間を指定しないときの日数（今日から） */
export const FREE_RANGE_DEFAULT_DAYS = 7;
/** 最低の長さ（分）の既定 */
export const FREE_MIN_DEFAULT = 30;
/** 最低の長さ（分）の下限と上限。下限は空き枠の単位（15 分） */
export const FREE_MIN_LOWEST = 15;
export const FREE_MIN_HIGHEST = 24 * 60;

export type FreeLang = "en" | "ja";

/** 1 日分の材料（ボードの列の値をそのまま渡す） */
export interface FreeDayInput {
  date: string;
  /** 論理日の今日・過去・未来（デイビューの空き枠と同じく論理日で決める） */
  logicalPhase: "past" | "today" | "future";
  /** その日の計画の目安。無い曜日は null */
  plannedHours: Interval | null;
  /** 稼働日か（null は稼働日として扱う） */
  workday: boolean | null;
  /** その日の時間ブロック */
  timeBlocks: readonly Interval[];
}

export interface FreeDay {
  date: string;
  slots: Interval[];
}

/**
 * 1 日の空き枠（デイビューの freeSlots と同じ: 計画の窓 − busy な予定 − 時間ブロック。今日は今より後）。
 * busy は期間ぶんをまとめて渡してよい（窓で切る）
 */
export function daySlots(day: FreeDayInput, busy: readonly Interval[], now: number): Interval[] {
  const window = planWindow({
    phase: day.logicalPhase,
    now,
    planned: day.plannedHours,
    workday: day.workday,
  });
  return freeSlots(
    window,
    [...busy, ...day.timeBlocks.map((b) => ({ start: b.start, end: b.end }))],
    day.logicalPhase === "today" ? now : null,
  );
}

/** 期間の空き: 日ごとに最低の長さ以上の枠だけを残し、枠の無い日は飛ばす */
export function freeRange(
  days: readonly FreeDayInput[],
  busy: readonly Interval[],
  now: number,
  minMinutes: number,
): FreeDay[] {
  const minMs = minMinutes * 60_000;
  const out: FreeDay[] = [];
  for (const d of days) {
    const slots = daySlots(d, busy, now).filter((s) => s.end - s.start >= minMs);
    if (slots.length > 0) out.push({ date: d.date, slots });
  }
  return out;
}

export type FreeRangeError = "bad_date" | "bad_range" | "too_long";

/**
 * 期間を決める: from（既定は今日）から、to か days（既定 7 日）まで。to と days の両方は bad_range、
 * from が to より後も bad_range、31 日を超えたら too_long
 */
export function resolveFreeRange(q: {
  today: string;
  from?: string | undefined;
  to?: string | undefined;
  days?: number | undefined;
}): { ok: true; from: string; to: string } | { ok: false; error: FreeRangeError } {
  if (q.to !== undefined && q.days !== undefined) return { ok: false, error: "bad_range" };
  const from = q.from ?? q.today;
  if (!isLocalDate(from) || (q.to !== undefined && !isLocalDate(q.to)))
    return { ok: false, error: "bad_date" };
  if (q.days !== undefined) {
    if (!Number.isInteger(q.days) || q.days < 1) return { ok: false, error: "bad_range" };
    if (q.days > FREE_RANGE_MAX_DAYS) return { ok: false, error: "too_long" };
  }
  const to = q.to ?? addDays(from, (q.days ?? FREE_RANGE_DEFAULT_DAYS) - 1);
  if (to < from) return { ok: false, error: "bad_range" };
  if (rangeDays(from, to) > FREE_RANGE_MAX_DAYS) return { ok: false, error: "too_long" };
  return { ok: true, from, to };
}

/** 両端を含む日数 */
export function rangeDays(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

// ---------------------------------------------------------------------------------------------
// 文

function utcNoon(date: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
}

const fmts = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: string, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${locale}|${JSON.stringify(o)}`;
  let f = fmts.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...o, timeZone: "UTC" });
    fmts.set(k, f);
  }
  return f;
}

/**
 * 行の頭の日付。日本語 `11/30(月)`、英語 `Mon, Nov 30`。today と年が違う日だけ年を付ける
 * （`2027/1/4(月)`・`Mon, Jan 4, 2027`）
 */
export function freeDateLabel(date: string, lang: FreeLang, today: string): string {
  const d = utcNoon(date);
  const y = d.getUTCFullYear();
  const withYear = date.slice(0, 4) !== today.slice(0, 4);
  if (lang === "ja") {
    const wd = fmt("ja-JP", { weekday: "short" }).format(d);
    const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    return `${withYear ? `${y}/` : ""}${md}(${wd})`;
  }
  const wd = fmt("en-US", { weekday: "short" }).format(d);
  const mon = fmt("en-US", { month: "short" }).format(d);
  return `${wd}, ${mon} ${d.getUTCDate()}${withYear ? `, ${y}` : ""}`;
}

/** 枠 `10:00–12:00`（24 時間。先頭の 0 は付けない。画面の時刻と同じ） */
function slotText(s: Interval, tz: string): string {
  return `${fmtClock(s.start, tz)}–${fmtClock(s.end, tz)}`;
}

/** `GMT+9` / `GMT-4` / `GMT+5:30`（その時刻の UTC との差） */
export function gmtOffset(ms: number, tz: string): string {
  const w = wallClock(ms, tz);
  const diff = Math.round((Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - ms) / 60_000);
  // wallClock は秒を落とすので、分の境目で 1 分ずれないよう 15 分に丸める
  const q = Math.round(diff / 15) * 15;
  const sign = q < 0 ? "-" : "+";
  const a = Math.abs(q);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return `GMT${sign}${h}${m === 0 ? "" : `:${String(m).padStart(2, "0")}`}`;
}

/** 時間帯の 1 行。期間の中で UTC との差が 1 つなら `Asia/Tokyo (GMT+9)`、夏時間で変わるなら名前だけ */
export function tzLine(days: readonly FreeDay[], tz: string, lang: FreeLang, now: number): string {
  const offsets = new Set<string>();
  for (const d of days) for (const s of d.slots) offsets.add(gmtOffset(s.start, tz));
  if (offsets.size === 0) offsets.add(gmtOffset(now, tz));
  const name = offsets.size === 1 ? `${tz} (${[...offsets][0]})` : tz;
  return lang === "ja" ? `時間帯: ${name}` : `Time zone: ${name}`;
}

export interface FreeTextOptions {
  lang: FreeLang;
  tz: string;
  /** 今日の論理日（年を出すかの基準） */
  today: string;
  /** 期間（空きが無いときの文に使う） */
  from: string;
  to: string;
  minMinutes: number;
  /** 時間帯の 1 行を足す（既定は足さない） */
  withTz?: boolean;
  /** 時間帯の行の UTC との差を、空きが無いときに測る時刻 */
  now: number;
}

/**
 * 貼る文。1 日 1 行で、日本語 `11/30(月) 10:00–12:00、14:00–16:00`、英語 `Mon, Nov 30: 10:00–12:00, 14:00–16:00`。
 * 空きが無ければ「期間に N 分以上の空きはありません」の 1 行。withTz なら最後に時間帯の 1 行
 */
export function freeText(days: readonly FreeDay[], o: FreeTextOptions): string {
  const lines: string[] = [];
  if (days.length === 0) {
    const a = freeDateLabel(o.from, o.lang, o.today);
    const b = freeDateLabel(o.to, o.lang, o.today);
    const span = o.from === o.to ? a : o.lang === "ja" ? `${a}〜${b}` : `${a} to ${b}`;
    lines.push(
      o.lang === "ja"
        ? `${span} に ${o.minMinutes} 分以上の空きはありません。`
        : o.from === o.to
          ? `No free time of ${o.minMinutes} min or more on ${span}.`
          : `No free time of ${o.minMinutes} min or more from ${span}.`,
    );
  } else {
    for (const d of days) {
      const label = freeDateLabel(d.date, o.lang, o.today);
      const slots = d.slots.map((s) => slotText(s, o.tz)).join(o.lang === "ja" ? "、" : ", ");
      lines.push(o.lang === "ja" ? `${label} ${slots}` : `${label}: ${slots}`);
    }
  }
  if (o.withTz) lines.push(tzLine(days, o.tz, o.lang, o.now));
  return lines.join("\n");
}
