/**
 * 拡張点の予定の書き先・作成・削除（ExtDeps.calendar.eventTargets・createEvent・deleteEvent）: 偽のカレンダー
 * （FakeCalendarProvider）を組み込んだデーモンに、テスト用の拡張のルートから書く。画面の予定の作成と同じ選択肢・
 * 同じ検証・同じヘルパの書き方になること、カレンダーの許可やヘルパが無いときの state を確かめる
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nullLogger } from "@turnlane/collectors";
import { FakeClock, resolvePaths } from "@turnlane/core";
import { FakeCalendarProvider, type HelperCalendar } from "../src/calendar/provider.ts";
import type { ExtEventTargets } from "../src/ext/types.ts";
import { type RunningDaemon, startDaemon } from "../src/main.ts";
import fixture from "./ext-fixture/daemon.ts";

let home: string;
let daemon: RunningDaemon | null = null;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "turnlane-ext-cal-"));
});
afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  rmSync(home, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 8, 14, 1, 0); // 2026-09-14 10:00 JST
const H = 3_600_000;

const calendars: HelperCalendar[] = [
  {
    id: "ek-work",
    title: "Work",
    sourceTitle: "Example",
    sourceType: "calDAV",
    colorHex: "#6b8cc7",
    allowsModify: true,
    type: "calDAV",
  },
  {
    id: "ek-home",
    title: "Home",
    sourceTitle: "Example",
    sourceType: "calDAV",
    colorHex: "#e08a5a",
    allowsModify: true,
    type: "calDAV",
  },
  {
    id: "ek-shared",
    title: "Team (read-only)",
    sourceTitle: "Example",
    sourceType: "calDAV",
    colorHex: "#888888",
    allowsModify: false,
    type: "calDAV",
  },
];

const call = (d: RunningDaemon, method: string, path: string, body?: unknown) =>
  fetch(`${d.url}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${d.token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

async function start(provider: FakeCalendarProvider | false) {
  daemon = await startDaemon({
    paths: resolvePaths({ HOME: home }, home),
    logger: nullLogger,
    port: 0,
    ingest: false,
    clock: new FakeClock(T0),
    calendar: provider === false ? false : { provider },
    extensions: [fixture],
  });
  if (provider !== false) await call(daemon, "POST", "/calendar/sync");
  return daemon;
}

const targets = async (d: RunningDaemon) =>
  (await (await call(d, "GET", "/ext/test/event-targets")).json()) as ExtEventTargets;

describe("calendar.eventTargets・createEvent・deleteEvent", () => {
  test("書き先は書き込めるカレンダーだけ（名前と色）。既定は Calendar.app のデフォルト。作ると画面の予定と同じに出て、消せる", async () => {
    const provider = new FakeCalendarProvider({ calendars: structuredClone(calendars) });
    provider.defaultCalendarId = "ek-work";
    const d = await start(provider);
    const t = await targets(d);
    expect(t.state).toBe("ok");
    expect(t.calendars.map((c) => c.name)).toEqual(["Home", "Work"]);
    expect(t.calendars[0]).toEqual({ id: expect.any(String), name: "Home", color: "#e08a5a" });
    expect(JSON.stringify(t)).not.toContain("Example"); // アカウント名は渡さない
    const work = t.calendars.find((c) => c.name === "Work");
    const homeCal = t.calendars.find((c) => c.name === "Home");
    expect(t.defaultId).toBe(work?.id ?? "");

    // 既定のカレンダーへ
    const r1 = await call(d, "POST", "/ext/test/calendar-events", {
      title: "  Dentist ",
      start: T0 + 2 * H,
      end: T0 + 3 * H,
    });
    expect(r1.status).toBe(200);
    const e1 = (await r1.json()) as { id: string; calendarId: string; start: number; end: number };
    expect(e1).toMatchObject({ calendarId: work?.id, start: T0 + 2 * H, end: T0 + 3 * H });
    expect(provider.events.find((e) => e.title === "Dentist")?.calendarId).toBe("ek-work");
    // 選んだカレンダーへ
    const r2 = await call(d, "POST", "/ext/test/calendar-events", {
      title: "Gym",
      start: T0 + 4 * H,
      end: T0 + 5 * H,
      calendarId: homeCal?.id,
    });
    expect(((await r2.json()) as { calendarId: string }).calendarId).toBe(homeCal?.id ?? "");
    expect(provider.events.find((e) => e.title === "Gym")?.calendarId).toBe("ek-home");
    // 画面のデイビューにも出る
    const day = (await (await call(d, "GET", "/day/2026-09-14")).json()) as {
      day: { events: { id: string; title: string | null }[] };
    };
    expect(day.day.events.find((e) => e.id === e1.id)?.title).toBe("Dentist");

    // 検証は画面と同じ（空・長すぎる・逆さま）
    for (const bad of [
      { title: "  ", start: T0, end: T0 + H },
      { title: "x".repeat(501), start: T0, end: T0 + H },
      { title: "x", start: T0 + H, end: T0 },
    ]) {
      const r = await call(d, "POST", "/ext/test/calendar-events", bad);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: "invalid_input" });
    }

    // 消す（画面の削除と同じ）。もう一度は not_found
    const del = await call(d, "DELETE", `/ext/test/calendar-events/${e1.id}`);
    expect(await del.json()).toEqual({ ok: true });
    expect(provider.writes.filter((w) => w.method === "removeEvent").length).toBe(1);
    expect(provider.events.some((e) => e.title === "Dentist")).toBe(false);
    const again = await call(d, "DELETE", `/ext/test/calendar-events/${e1.id}`);
    expect(again.status).toBe(404);
  });

  test("作れないとき: カレンダーを使わない起動・許可が無い・ヘルパが古い・書けるカレンダーが無い", async () => {
    let d = await start(false);
    expect(await targets(d)).toEqual({ state: "unavailable", defaultId: null, calendars: [] });
    const r = await call(d, "POST", "/ext/test/calendar-events", {
      title: "x",
      start: T0,
      end: T0 + H,
    });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "calendar_unavailable" });
    await d.stop();
    daemon = null;

    const denied = new FakeCalendarProvider({
      calendars: structuredClone(calendars),
      authorization: "denied",
    });
    d = await start(denied);
    expect((await targets(d)).state).toBe("no_access");
    await d.stop();
    daemon = null;

    const old = new FakeCalendarProvider({ calendars: structuredClone(calendars) });
    old.version = "0.3.0";
    d = await start(old);
    expect((await targets(d)).state).toBe("helper_outdated");
    await d.stop();
    daemon = null;

    const ro = new FakeCalendarProvider({
      calendars: structuredClone(calendars).map((c) => ({ ...c, allowsModify: false })),
    });
    d = await start(ro);
    expect((await targets(d)).state).toBe("no_calendar");
  });
});
