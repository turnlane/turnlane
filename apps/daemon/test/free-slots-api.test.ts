/**
 * 期間の空き（GET /api/free-slots。m2-api.md 46 章）: デイビューの空き枠と同じ決まりを期間に広げ、日ごとの枠と貼る文を返す。
 * 予定の題・カレンダー名は返さない。
 */
import { afterEach, describe, expect, test } from "bun:test";
import { putSetting } from "@turnlane/core";
import type { DayResponse, FreeSlotsResponse } from "@turnlane/core/api";
import { createApp } from "../src/http/app.ts";
import { createPlanner } from "../src/planner/index.ts";
import { type AiEnv, makeAiEnv } from "./helpers/env.ts";

const TOKEN = "e".repeat(64);
const PORT = 7317;
const HOST = `127.0.0.1:${PORT}`;
// 2026-11-30（月）13:07 JST。計画の目安は既定の 10:00〜19:00、稼働日は月〜金
const T0 = Date.parse("2026-11-30T13:07:00+09:00");
const jst = (d: string, hhmm: string) => Date.parse(`${d}T${hhmm}:00+09:00`);

let env: AiEnv;
afterEach(async () => {
  await env?.cleanup();
});

function setup() {
  env = makeAiEnv({ now: T0 });
  const planner = createPlanner({
    sqlite: env.sqlite,
    mutate: env.mutate,
    clock: env.clock,
    hub: env.hub,
    ai: env.ai,
  });
  const app = createApp({
    token: TOKEN,
    port: PORT,
    hub: env.hub,
    health: () => ({}) as never,
    admin: { backup: () => ({ date: "", path: "" }) },
    ai: () => env.ai.deps,
    planner: () => planner,
  });
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const r = await app.request(`http://${HOST}${path}`, {
      method,
      headers: {
        host: HOST,
        authorization: `Bearer ${TOKEN}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as T };
  };
  const now = env.clock.now();
  env.sqlite
    .query(
      `INSERT INTO calendar (id, provider, external_id, name, role, is_writable, created_at, updated_at)
       VALUES ('cal1', 'eventkit', 'cal1', 'Secret calendar', 'source', 0, ?, ?)`,
    )
    .run(now, now);
  return { call };
}

function addEvent(id: string, start: number, end: number, o: { allDay?: [string, string] } = {}) {
  env.sqlite
    .query(
      `INSERT INTO calendar_event (id, calendar_id, external_id, occurrence_start, title, location, start_at, end_at, all_day,
         start_date, end_date, status, availability, is_own_timeblock, fetched_at)
       VALUES (?, 'cal1', ?, ?, 'Secret title', 'Secret room', ?, ?, ?, ?, ?, 'confirmed', 'busy', 0, ?)`,
    )
    .run(
      id,
      id,
      start,
      start,
      end,
      o.allDay ? 1 : 0,
      o.allDay?.[0] ?? null,
      o.allDay?.[1] ?? null,
      env.clock.now(),
    );
}

describe("GET /api/free-slots", () => {
  test("既定は今日から 7 日・最低 30 分。稼働日でない日と空きの無い日は飛ばし、文は 1 日 1 行", async () => {
    const { call } = setup();
    putSetting(env.mutate, "ui.language", "ja");
    // 今日 14:00〜15:00 の予定。火曜の夜から水曜の 11:30 まで続く予定（日をまたぐ）
    addEvent("e1", jst("2026-11-30", "14:00"), jst("2026-11-30", "15:00"));
    addEvent("e2", jst("2026-12-01", "18:00"), jst("2026-12-02", "11:30"));
    // 木曜は終日の予定（終日はデイビューと同じく空きから引かない）、金曜は一日中埋まっている
    addEvent("e3", jst("2026-12-03", "00:00"), jst("2026-12-04", "00:00"), {
      allDay: ["2026-12-03", "2026-12-04"],
    });
    addEvent("e4", jst("2026-12-04", "09:00"), jst("2026-12-04", "20:00"));
    // 今日 16:00〜17:00 に置いたタスク
    const t = await call<{ task: { id: string } }>("POST", "/api/tasks", {
      raw: "Write outline",
      date: "2026-11-30",
    });
    await call("POST", "/api/time-blocks", {
      taskId: t.body.task.id,
      startAt: jst("2026-11-30", "16:00"),
      endAt: jst("2026-11-30", "17:00"),
    });

    const r = await call<FreeSlotsResponse>("GET", "/api/free-slots");
    expect(r.status).toBe(200);
    expect([r.body.from, r.body.to, r.body.minMinutes, r.body.lang]).toEqual([
      "2026-11-30",
      "2026-12-06",
      30,
      "ja",
    ]);
    expect(r.body.days.map((d) => d.date)).toEqual([
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ]);
    // 今日は今（13:07）より後を 15 分に切り上げ
    expect(r.body.days[0]?.slots).toEqual([
      { start: jst("2026-11-30", "13:15"), end: jst("2026-11-30", "14:00") },
      { start: jst("2026-11-30", "15:00"), end: jst("2026-11-30", "16:00") },
      { start: jst("2026-11-30", "17:00"), end: jst("2026-11-30", "19:00") },
    ]);
    expect(r.body.text).toBe(
      [
        "11/30(月) 13:15–14:00、15:00–16:00、17:00–19:00",
        "12/1(火) 10:00–18:00",
        "12/2(水) 11:30–19:00",
        "12/3(木) 10:00–19:00",
      ].join("\n"),
    );
    // 予定の題・場所・カレンダー名は返さない
    const raw = JSON.stringify(r.body);
    expect(raw).not.toContain("Secret");
    expect(raw).not.toContain("Write outline");

    // 今日の枠はデイビューの空き枠と同じ
    const day = await call<DayResponse>("GET", "/api/day/2026-11-30");
    expect(r.body.days[0]?.slots).toEqual(day.body.day.freeSlots);
  });

  test("期間・最低の長さ・言語・時間帯の 1 行を指定できる。空きが無ければその旨の 1 行", async () => {
    const { call } = setup();
    addEvent("e1", jst("2026-12-01", "10:45"), jst("2026-12-01", "18:00"));
    const r = await call<FreeSlotsResponse>(
      "GET",
      "/api/free-slots?from=2026-12-01&to=2026-12-01&min=60&lang=en&tz=1",
    );
    expect(r.body.text).toBe("Tue, Dec 1: 18:00–19:00\nTime zone: Asia/Tokyo (GMT+9)");
    // 設定の言語が無ければ英語
    const none = await call<FreeSlotsResponse>(
      "GET",
      "/api/free-slots?from=2026-12-05&days=2&min=30",
    );
    expect(none.body.days).toEqual([]);
    expect(none.body.text).toBe("No free time of 30 min or more from Sat, Dec 5 to Sun, Dec 6.");
    const ja = await call<FreeSlotsResponse>(
      "GET",
      "/api/free-slots?from=2026-12-05&days=2&lang=ja",
    );
    expect(ja.body.text).toBe("12/5(土)〜12/6(日) に 30 分以上の空きはありません。");
  });

  test("期間は 31 日まで。to と days の両方・逆向き・形の違う値は 400", async () => {
    const { call } = setup();
    expect((await call("GET", "/api/free-slots?days=31")).status).toBe(200);
    expect((await call("GET", "/api/free-slots?from=2026-12-01&to=2026-12-31")).status).toBe(200);
    for (const [q, error] of [
      ["days=32", "too_long"],
      ["from=2026-12-01&to=2027-01-01", "too_long"],
      ["to=2026-12-01&days=3", "bad_range"],
      ["from=2026-12-02&to=2026-12-01", "bad_range"],
      ["days=0", "bad_range"],
      ["from=2026-02-30", "bad_date"],
      ["min=10", "bad_min"],
      ["min=1441", "bad_min"],
      ["min=abc", "invalid_input"],
      ["lang=fr", "invalid_input"],
    ] as const) {
      const r = await call<{ error: string }>("GET", `/api/free-slots?${q}`);
      expect([q, r.status, r.body.error]).toEqual([q, 400, error]);
    }
  });
});
