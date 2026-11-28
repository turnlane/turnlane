/**
 * 拡張に渡す予定の事実（ExtDeps.calendar.events。ADR 0015）。空き時間と同じ busy の判定で、時刻付きの予定だけ。
 * 会議の判定は集中モードの対象（isFocusTarget の meetings）と同じ。題名・場所・参加者・会議リンクは渡さない
 */
import type { Database } from "bun:sqlite";
import { derive } from "@turnlane/core";
import { compareEventTargets, isEventTarget, isFocusTarget } from "@turnlane/core/web";
import type { CalendarDeps } from "../calendar/index.ts";
import type { ExtCalendarEvent, ExtEventTargets } from "./types.ts";

/**
 * 新しい予定の書き先（ExtDeps.calendar.eventTargets）。選択肢は画面の予定の作成と同じ規則（core の isEventTarget）。
 * 既定は Calendar.app のデフォルトカレンダー（書き込めるときだけ）。渡すのは ID・名前・色だけ（アカウント名は渡さない）
 */
export function extEventTargets(cal: CalendarDeps | undefined): ExtEventTargets {
  const none = (state: ExtEventTargets["state"]): ExtEventTargets => ({
    state,
    defaultId: null,
    calendars: [],
  });
  if (!cal) return none("unavailable");
  const st = cal.status();
  if (!st.connected) return none("not_connected");
  if (st.authorization !== null && st.authorization !== "fullAccess") return none("no_access");
  if (st.events.helperOutdated) return none("helper_outdated");
  const def = st.events.defaultCalendar === "ok" ? (st.events.calendar?.id ?? null) : null;
  const list = cal
    .calendars()
    .filter((c) => c.writable && isEventTarget(c, def))
    .sort(compareEventTargets);
  if (list.length === 0) return none("no_calendar");
  return {
    state: "ok",
    defaultId: def !== null && list.some((c) => c.id === def) ? def : null,
    calendars: list.map((c) => ({ id: c.id, name: c.name, color: c.color })),
  };
}

export function extCalendarEvents(db: Database, from: number, to: number): ExtCalendarEvent[] {
  return db
    .query<
      {
        id: string;
        start_at: number;
        end_at: number;
        status: derive.CalendarEventFact["status"];
        availability: derive.CalendarEventFact["availability"];
        self_response: derive.CalendarEventFact["selfResponse"];
        role: derive.CalendarEventFact["calendarRole"];
        has_attendees: number | null;
        has_meeting_link: number | null;
      },
      [number, number]
    >(
      `SELECT e.id, e.start_at, e.end_at, e.status, e.availability, e.self_response, c.role,
              e.has_attendees, e.has_meeting_link
         FROM calendar_event e JOIN calendar c ON c.id = e.calendar_id
        WHERE c.role = 'source' AND e.is_own_timeblock = 0 AND e.all_day = 0
          AND (e.status IS NULL OR e.status <> 'cancelled') AND e.end_at > ? AND e.start_at < ?
        ORDER BY e.start_at, e.id`,
    )
    .all(from, to)
    .flatMap((r) => {
      const busy = derive.isBusyEvent({
        startAt: r.start_at,
        endAt: r.end_at,
        status: r.status,
        availability: r.availability,
        selfResponse: r.self_response,
        isOwnTimeblock: false,
        calendarRole: r.role,
      });
      if (!busy) return [];
      const meeting = isFocusTarget(
        {
          id: r.id,
          title: null,
          start: r.start_at,
          end: r.end_at,
          allDay: false,
          busy,
          hasAttendees: r.has_attendees === null ? null : r.has_attendees === 1,
          hasMeetingLink: r.has_meeting_link === null ? null : r.has_meeting_link === 1,
        },
        "meetings",
      );
      return [{ id: r.id, start: r.start_at, end: r.end_at, meeting }];
    });
}
