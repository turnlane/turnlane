/** turnlane free と MCP の get_free_slots（m2-api.md 46 章）。一時 HOME でデーモンを起動して通す */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nullLogger } from "@turnlane/collectors";
import { FakeClock, putSetting, resolvePaths, type TurnlanePaths } from "@turnlane/core";
import { type RunningDaemon, startDaemon } from "../../daemon/src/main.ts";
import { freeCommand } from "../src/commands/free.ts";
import { handleMessage } from "../src/commands/mcp.ts";
import type { CliEnv } from "../src/env.ts";
import { setLang } from "../src/lang.ts";
import { FakeLaunchctl } from "../src/launchctl.ts";

let home: string;
let daemon: RunningDaemon | null = null;
let out: string[] = [];

afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  setLang("en");
  rmSync(home, { recursive: true, force: true });
});

// 2026-11-30（月）13:07 JST。計画の目安は既定の 10:00〜19:00、稼働日は月〜金
const NOW = Date.parse("2026-11-30T13:07:00+09:00");
const jst = (d: string, hhmm: string) => Date.parse(`${d}T${hhmm}:00+09:00`);

async function setup(): Promise<{ env: CliEnv; paths: TurnlanePaths }> {
  home = mkdtempSync(join(tmpdir(), "turnlane-cli-free-"));
  const paths0 = resolvePaths({ HOME: home }, home);
  out = [];
  daemon = await startDaemon({
    paths: paths0,
    logger: nullLogger,
    port: 0,
    ingest: false,
    calendar: false,
    clock: new FakeClock(NOW),
  });
  putSetting(daemon.mutateCtx, "tz", "Asia/Tokyo");
  // 12/1 10:00〜12:00 に busy な予定（題は返さない）
  const db = new Database(paths0.dbPath);
  db.run(
    `INSERT INTO calendar (id, provider, external_id, name, role, is_writable, created_at, updated_at)
     VALUES ('cal1', 'eventkit', 'cal1', 'Private', 'source', 0, 0, 0)`,
  );
  db.run(
    `INSERT INTO calendar_event (id, calendar_id, external_id, occurrence_start, title, start_at, end_at, all_day, status,
       availability, is_own_timeblock, has_attendees, has_meeting_link, fetched_at)
     VALUES ('e1', 'cal1', 'e1', ?, 'Dentist', ?, ?, 0, 'confirmed', 'busy', 0, 0, 0, 0)`,
    [jst("2026-12-01", "10:00"), jst("2026-12-01", "10:00"), jst("2026-12-01", "12:00")],
  );
  db.close();
  const paths = { ...paths0, port: daemon.port };
  const env: CliEnv = {
    paths,
    launchctl: new FakeLaunchctl(() => "x"),
    out: (s) => out.push(s),
    err: (s) => out.push(`ERR ${s}`),
    execPath: "/usr/local/bin/bun",
    vars: { HOME: home },
  };
  return { env, paths };
}

const base = { tz: false, copy: false, json: false };

describe("turnlane free", () => {
  test("既定は今日から 7 日・最低 30 分。--copy で文をそのままクリップボードへ", async () => {
    const { env } = await setup();
    let copied = "";
    expect(
      await freeCommand(env, {
        ...base,
        lang: "ja",
        copy: true,
        copier: async (t) => {
          copied = t;
          return true;
        },
      }),
    ).toBe(0);
    const text = [
      "11/30(月) 13:15–19:00",
      "12/1(火) 12:00–19:00",
      "12/2(水) 10:00–19:00",
      "12/3(木) 10:00–19:00",
      "12/4(金) 10:00–19:00",
    ].join("\n");
    expect(out[0]).toBe(text);
    expect(copied).toBe(text);
    expect(out.at(-1)).toBe("ERR Copied to the clipboard.");
  });

  test("--from・--days・--min・--tz・--json。文の言語は CLI の言語", async () => {
    const { env } = await setup();
    setLang("en");
    expect(
      await freeCommand(env, { ...base, from: "2026-12-01", days: "1", min: "180", tz: true }),
    ).toBe(0);
    expect(out[0]).toBe("Tue, Dec 1: 12:00–19:00\nTime zone: Asia/Tokyo (GMT+9)");
    out = [];
    expect(
      await freeCommand(env, { ...base, from: "2026-12-05", to: "2026-12-06", json: true }),
    ).toBe(0);
    const j = JSON.parse(out[0] as string) as { days: unknown[]; text: string; minMinutes: number };
    expect(j.days).toEqual([]);
    expect(j.minMinutes).toBe(30);
    expect(j.text).toBe("No free time of 30 min or more from Sat, Dec 5 to Sun, Dec 6.");
    expect(out[0]).not.toContain("Dentist");
  });

  test("入力の誤りは 2 で、理由を出す", async () => {
    const { env } = await setup();
    const cases: [Partial<Parameters<typeof freeCommand>[1]>, string][] = [
      [{ from: "12/1" }, "--from must be YYYY-MM-DD"],
      [{ to: "2026-12-03", days: "3" }, "Use --to or --days, not both"],
      [{ days: "32" }, "--days must be 1-31"],
      [{ min: "5" }, "--min must be 15-1440 (minutes)"],
      [{ lang: "fr" }, "--lang must be en or ja"],
      [{ from: "2026-12-01", to: "2027-01-05" }, "The range can be up to 31 days"],
      [{ from: "2026-12-03", to: "2026-12-01" }, "--to must not be before --from"],
    ];
    for (const [o, msg] of cases) {
      out = [];
      expect(await freeCommand(env, { ...base, ...o })).toBe(2);
      expect(out).toEqual([`ERR ${msg}`]);
    }
  });
});

describe("MCP の get_free_slots", () => {
  async function call(paths: TurnlanePaths, args: Record<string, unknown>) {
    const r = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_free_slots", arguments: args },
      },
      { ctx: { paths, client: "claude-code", cwd: "/w/app" } },
    )) as {
      result: {
        isError?: boolean;
        content?: { text: string }[];
        structuredContent?: Record<string, unknown>;
      };
    };
    return r.result;
  }

  test("date だけの呼び方は今までどおり slots を返し（最低 15 分）、text も付く", async () => {
    const { paths } = await setup();
    const r = await call(paths, { date: "2026-12-01" });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent?.slots).toEqual([
      {
        start: new Date(jst("2026-12-01", "12:00")).toISOString(),
        end: new Date(jst("2026-12-01", "19:00")).toISOString(),
        minutes: 420,
      },
    ]);
    expect(r.structuredContent?.min_minutes).toBe(15);
    expect(r.structuredContent?.text).toBe("Tue, Dec 1: 12:00–19:00");
  });

  test("期間（from と days）では日ごとの枠と文を返す。予定の題は入れない", async () => {
    const { paths } = await setup();
    const r = await call(paths, { from: "2026-12-01", days: 2, min_minutes: 60, lang: "ja" });
    const s = r.structuredContent as {
      from: string;
      to: string;
      timezone: string;
      days: { date: string }[];
      text: string;
      slots?: unknown;
    };
    expect([s.from, s.to, s.timezone]).toEqual(["2026-12-01", "2026-12-02", "Asia/Tokyo"]);
    expect(s.days.map((d) => d.date)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(s.slots).toBeUndefined();
    expect(s.text).toBe("12/1(火) 12:00–19:00\n12/2(水) 10:00–19:00");
    expect(JSON.stringify(r)).not.toContain("Dentist");
    // 引数なしは今日から 7 日
    const d = (await call(paths, {})).structuredContent as { from: string; to: string };
    expect([d.from, d.to]).toEqual(["2026-11-30", "2026-12-06"]);
  });

  test("date と期間の両方・31 日を超える期間はエラー", async () => {
    const { paths } = await setup();
    expect((await call(paths, { date: "2026-12-01", days: 3 })).isError).toBe(true);
    const long = await call(paths, { days: 40 });
    expect(long.isError).toBe(true);
    expect(long.content?.[0]?.text).toContain("too_long");
  });
});
