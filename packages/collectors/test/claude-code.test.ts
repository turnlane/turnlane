import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import claudeCode, { CLAUDE_CODE } from "../src/adapters/claude-code/index.ts";
import { readTranscript } from "../src/adapters/claude-code/transcript.ts";
import type { NormalizedEvent, TurnEvent } from "../src/index.ts";
import {
  fixtureCtx,
  readAll,
  reduceEvents,
  rootFor,
  runGoldenSuite,
  runIncrementalSuite,
  runSentinelSuite,
  withRootJail,
} from "../src/testing/index.ts";

const FIXTURES = join(import.meta.dir, "fixtures/claude_code");

runGoldenSuite(claudeCode, FIXTURES);
runIncrementalSuite(claudeCode, FIXTURES);
runSentinelSuite(claudeCode, FIXTURES);

async function eventsOf(caseName: string): Promise<NormalizedEvent[]> {
  const dir = join(FIXTURES, "2.1.x", caseName);
  return withRootJail([dir], () => readAll(claudeCode, rootFor(claudeCode, dir), fixtureCtx()));
}
const turns = (events: NormalizedEvent[]) =>
  Object.values(reduceEvents(events).turns) as Omit<TurnEvent, "kind">[];

describe("claude_code: パースの規則（ai-session-ingestion 1.1）", () => {
  test("合成ケース: 締めの決まり文句・API エラー・本当の質問・task-notification・pr-link の初出", async () => {
    const ev = await eventsOf("synthetic-closing-error");
    const t = turns(ev);
    expect(t.map((x) => [x.status, x.endedWith ?? null, x.initiator, x.closingQuestion])).toEqual([
      ["completed", "question", "human", true],
      ["error", "error", "queued", false],
      ["completed", "question", "human", false],
      ["running", null, "system", false],
    ]);
    expect(t[0]?.editedFiles).toBe(1);
    expect(t[0]?.durationMs).toBe(9500);
    expect(t[0]?.tokens).toEqual({ input: 22, output: 25, cacheRead: 210 });
    expect(t[3]?.pendingQuestion).toBe(true);
    // pr-link は2回出ているが artifact は1件
    expect(ev.filter((e) => e.kind === "artifact")).toHaveLength(1);
    const s = Object.values(reduceEvents(ev).sessions)[0];
    expect(s?.title).toBe("Fixture synthetic title");
    expect(s?.hasHumanInput).toBe(true);
    expect(s?.model).toBe("claude-opus-4-8");
  });

  test("サブエージェントは親子付けだけ（ターンを出さない）。ターン内でブランチが変わると終了時点の値", async () => {
    const ev = await eventsOf("subagent-branch-switch");
    const sessions = Object.values(reduceEvents(ev).sessions);
    const sub = sessions.find((s) => s.isSubagent);
    const main = sessions.find((s) => !s.isSubagent);
    expect(sub?.parent?.externalId).toBe(main?.ref.externalId);
    expect(ev.some((e) => e.kind === "turn" && e.ref.externalId === sub?.ref.externalId)).toBe(
      false,
    );
    const ts = turns(ev);
    expect(new Set(ts.map((x) => x.gitBranch)).size).toBeGreaterThan(1);
    expect(ts.some((x) => x.initiator === "system")).toBe(true);
    // 最後のレコードが最後の応答（end_turn）なので、サブエージェントは終わっている
    expect(sub?.endedAt).toBe(Date.parse("2026-09-01T09:03:04.409Z"));
  });

  test("書き込み途中の末尾行は読まない", async () => {
    const full = turns(await eventsOf("question-end"));
    const partial = turns(await eventsOf("partial-tail"));
    expect(partial.length).toBeLessThanOrEqual(full.length);
    expect(full.at(-1)?.endedWith).toBe("question");
  });

  test("privacy.storeTitles=false ならタイトルを出さない", async () => {
    const dir = join(FIXTURES, "2.1.x", "synthetic-closing-error");
    const ev = await readAll(
      claudeCode,
      rootFor(claudeCode, dir),
      fixtureCtx({ privacy: { storeTitles: false } }),
    );
    expect(JSON.stringify(ev)).not.toContain("Fixture synthetic title");
  });
});

describe("claude_code: 検出とライブ状態", () => {
  let home: string;
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  test("~/.claude と ~/.claude-*（projects/ があるもの）と CLAUDE_CONFIG_DIR を検出する。どの名前のものも有効", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    for (const d of [
      ".claude/projects",
      ".claude-acme/projects",
      ".claude-empty",
      "other/projects",
    ]) {
      mkdirSync(join(home, d), { recursive: true });
    }
    const roots = await claudeCode.detect({
      home,
      vars: { CLAUDE_CONFIG_DIR: join(home, "other") },
    });
    expect(roots.map((r) => [r.rootPath.slice(home.length), r.profileLabel])).toEqual([
      ["/.claude", "default"],
      ["/.claude-acme", "acme"],
      ["/other", "default"],
    ]);
  });

  test("sessions/<pid>.json だけを読み、*.key は開かない。pid が死んでいれば gone", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const root = join(home, ".claude");
    mkdirSync(join(root, "sessions"), { recursive: true });
    writeFileSync(
      join(root, "sessions", `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: "s-alive",
        status: "busy",
        statusUpdatedAt: 5,
      }),
    );
    writeFileSync(
      join(root, "sessions", "999999.json"),
      JSON.stringify({ pid: 999999, sessionId: "s-dead", status: "idle", updatedAt: 6 }),
    );
    writeFileSync(join(root, "sessions", `${process.pid}.abc.key`), "SECRET");
    // 既定の ~/.claude はホーム直下の .claude.json も候補（無ければ読まない）
    const live = await withRootJail([root, join(home, ".claude.json")], async () => {
      // .key を開こうとしたらルート内でも失敗させる
      return (await claudeCode.probeLive?.(rootFor(claudeCode, root))) ?? [];
    });
    const status = live.flatMap((l) => (l.kind === "live_status" ? [l] : []));
    expect(status.map((l) => [l.ref.externalId, l.status, l.at]).sort()).toEqual([
      ["s-alive", "busy", 5],
      ["s-dead", "gone", 6],
    ]);
  });

  test(".claude.json の利用枠のキャッシュ: 5 時間・7 日の枠の使用率と明ける時刻だけを出し、ほかのキーは出さない。mtime が変わったときだけ読む", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const root = join(home, ".claude");
    mkdirSync(join(root, "projects"), { recursive: true });
    const S = "SENTINEL_BODY_claude_json";
    const file = join(root, ".claude.json");
    const write = (fetchedAtMs: number, mtime: number, extra: object = {}) => {
      writeFileSync(
        file,
        JSON.stringify({
          numStartups: 3,
          oauthAccount: { accountUuid: S, emailAddress: S, organizationName: S },
          userID: S,
          projects: { [`/fixture/${S}`]: { history: [{ display: S }] } },
          cachedUsageUtilization: {
            fetchedAtMs,
            accountUuid: S,
            utilization: {
              five_hour: { utilization: 38, resets_at: "2026-10-23T06:10:00+00:00", note: S },
              seven_day: { utilization: 100, resets_at: "2026-10-23T17:59:59.647535+00:00" },
              seven_day_opus: { utilization: 5, resets_at: S },
              limits: [{ kind: "weekly_all", percent: 100, severity: S, is_active: true }],
              extra_usage: { is_enabled: false, label: S },
              ...extra,
            },
          },
        }),
      );
      utimesSync(file, mtime, mtime);
    };
    write(1792739655050, 1000);
    const r = rootFor(claudeCode, root);
    const probe = () =>
      withRootJail(
        [root, join(home, ".claude.json")],
        async () => (await claudeCode.probeLive?.(r)) ?? [],
      ).then((xs) => xs.filter((x) => x.kind === "claude_limits"));
    const first = await probe();
    expect(first).toEqual([
      {
        kind: "claude_limits",
        account: root,
        fetchedAt: 1792739655050,
        fiveHour: { pct: 38, resetsAt: Date.parse("2026-10-23T06:10:00Z") },
        sevenDay: { pct: 100, resetsAt: Date.parse("2026-10-23T17:59:59.647Z") },
      },
    ]);
    expect(JSON.stringify(first)).not.toContain(S);
    // mtime が同じなら読まない（中身が変わっていても）
    write(1792739999999, 1000);
    expect(await probe()).toEqual([]);
    // mtime が変わったら読み直す
    write(1792739999999, 2000);
    expect((await probe()).map((x) => (x.kind === "claude_limits" ? x.fetchedAt : 0))).toEqual([
      1792739999999,
    ]);
    // resets_at が null の枠は出さない。どの枠も無ければイベントを出さない
    writeFileSync(
      file,
      JSON.stringify({
        cachedUsageUtilization: {
          fetchedAtMs: 5,
          utilization: {
            five_hour: { utilization: 0, resets_at: null },
            seven_day: { utilization: 12, resets_at: "2026-10-24T00:00:00Z" },
          },
        },
      }),
    );
    utimesSync(file, 3000, 3000);
    expect(await probe()).toEqual([
      {
        kind: "claude_limits",
        account: root,
        fetchedAt: 5,
        sevenDay: { pct: 12, resetsAt: Date.parse("2026-10-24T00:00:00Z") },
      },
    ]);
    writeFileSync(file, JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: 6 } }));
    utimesSync(file, 4000, 4000);
    expect(await probe()).toEqual([]);
    // 壊れた JSON・無いファイルは何も出さない
    writeFileSync(file, `{"cachedUsageUtilization": ${S}`);
    utimesSync(file, 5000, 5000);
    expect(await probe()).toEqual([]);
    rmSync(file);
    expect(await probe()).toEqual([]);
  });

  test("既定の ~/.claude は <root>/.claude.json が無ければホーム直下の ~/.claude.json を読む。CLAUDE_CONFIG_DIR 付きのルートは親を見ない", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const S = "SENTINEL_BODY_home_claude_json";
    const dflt = join(home, ".claude");
    const other = join(home, ".claude-alt");
    for (const r of [dflt, other]) mkdirSync(join(r, "projects"), { recursive: true });
    const homeFile = join(home, ".claude.json");
    const body = (fetchedAtMs: number) =>
      JSON.stringify({
        oauthAccount: { emailAddress: S },
        cachedUsageUtilization: {
          fetchedAtMs,
          utilization: { seven_day: { utilization: 100, resets_at: "2026-10-24T00:00:00Z" } },
        },
      });
    writeFileSync(homeFile, body(7));
    utimesSync(homeFile, 1000, 1000);
    const probe = (root: string) =>
      withRootJail([root, homeFile], async () =>
        ((await claudeCode.probeLive?.(rootFor(claudeCode, root))) ?? []).filter(
          (x) => x.kind === "claude_limits",
        ),
      );
    const a = await probe(dflt);
    expect(a).toEqual([
      {
        kind: "claude_limits",
        account: dflt,
        fetchedAt: 7,
        sevenDay: { pct: 100, resetsAt: Date.parse("2026-10-24T00:00:00Z") },
      },
    ]);
    expect(JSON.stringify(a)).not.toContain(S);
    // mtime が同じなら読まない
    expect(await probe(dflt)).toEqual([]);
    // CLAUDE_CONFIG_DIR 付きのルートはホーム直下を見ない
    expect(await probe(other)).toEqual([]);
    // <root>/.claude.json があればそちらが先
    const own = join(dflt, ".claude.json");
    writeFileSync(own, body(9));
    utimesSync(own, 2000, 2000);
    expect((await probe(dflt)).map((x) => (x.kind === "claude_limits" ? x.fetchedAt : 0))).toEqual([
      9,
    ]);
  });

  test("許可リストに .claude.json の利用枠のキーだけを宣言している（ADR 0005）", () => {
    const keys = (claudeCode.allowlist as Record<string, readonly string[]>)[".claude.json"];
    expect(keys).toEqual([
      "cachedUsageUtilization.fetchedAtMs",
      "cachedUsageUtilization.utilization.five_hour.utilization",
      "cachedUsageUtilization.utilization.five_hour.resets_at",
      "cachedUsageUtilization.utilization.seven_day.utilization",
      "cachedUsageUtilization.utilization.seven_day.resets_at",
    ]);
  });

  test("サブエージェントの終わり: 最後の応答（end_turn）で endedAt、その後に活動があれば null（続きの読み込みでも同じ）", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const root = join(home, ".claude");
    const sid = "00000000-0000-4000-8000-0000000000a1";
    const p = join(root, "projects", "-fixture-repo-a");
    mkdirSync(join(p, sid, "subagents"), { recursive: true });
    const file = join(p, sid, "subagents", "agent-a1.jsonl");
    const rec = (o: object) =>
      JSON.stringify({ sessionId: sid, isSidechain: true, cwd: "/fixture/repo-a", ...o });
    const asst = (at: string, stop: string | null) =>
      rec({
        type: "assistant",
        timestamp: at,
        message: { id: at, stop_reason: stop, content: [] },
      });
    const lines = [
      rec({
        type: "user",
        timestamp: "2026-10-01T01:00:00.000Z",
        message: { content: "(prompt)" },
      }),
      asst("2026-10-01T01:00:05.000Z", "tool_use"),
    ];
    writeFileSync(file, `${lines.join("\n")}\n`);
    const r0 = rootFor(claudeCode, root);
    const stream = (await claudeCode.listStreams(r0, {})).find((s) => s.key.includes("subagents"));
    if (!stream) throw new Error("no subagent stream");
    const seen = (ev: NormalizedEvent[]) => ev.find((e) => e.kind === "session_seen");
    const a = await claudeCode.read(stream, null, fixtureCtx({ home }));
    expect(seen(a.events)).toMatchObject({ endedAt: null, isSubagent: true });
    writeFileSync(file, `${[...lines, asst("2026-10-01T01:02:00.000Z", "end_turn")].join("\n")}\n`);
    const b = await claudeCode.read(stream, a.next, fixtureCtx({ home }));
    expect(seen(b.events)).toMatchObject({ endedAt: Date.parse("2026-10-01T01:02:00.000Z") });
    writeFileSync(
      file,
      `${[
        ...lines,
        asst("2026-10-01T01:02:00.000Z", "end_turn"),
        rec({ type: "user", timestamp: "2026-10-01T01:03:00.000Z", message: { content: [] } }),
      ].join("\n")}\n`,
    );
    const c = await claudeCode.read(stream, b.next, fixtureCtx({ home }));
    expect(seen(c.events)).toMatchObject({ endedAt: null });
  });

  test("ストリームは本体とサブエージェントだけ（tool-results・memory は対象外）", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const root = join(home, ".claude");
    const p = join(root, "projects", "-x");
    mkdirSync(join(p, "s1", "subagents"), { recursive: true });
    mkdirSync(join(p, "s1", "tool-results"), { recursive: true });
    mkdirSync(join(p, "memory"), { recursive: true });
    for (const f of [
      "s1.jsonl",
      "s1/subagents/agent-a.jsonl",
      "s1/tool-results/x.txt",
      "memory/m.md",
    ]) {
      writeFileSync(join(p, f), "");
    }
    const streams = await claudeCode.listStreams(rootFor(claudeCode, root), {});
    expect(streams.map((s) => s.key).sort()).toEqual([
      "projects/-x/s1.jsonl",
      "projects/-x/s1/subagents/agent-a.jsonl",
    ]);
  });

  test("Codex の作業フォルダで動かしたセッション: キーと継続状態からフォルダ名を落とす（読むのは実際のパス。D-136）", async () => {
    home = mkdtempSync(join(tmpdir(), "turnlane-home-"));
    const root = join(home, ".claude");
    const cwd = join(home, "Documents/Codex/2026-10-08/SENTINEL-plan-the-trip");
    const enc = cwd.replaceAll(/[^A-Za-z0-9]/g, "-");
    const dateEnc = join(home, "Documents/Codex/2026-10-08").replaceAll(/[^A-Za-z0-9]/g, "-");
    const sid = "00000000-0000-4000-8000-000000000136";
    const p = join(root, "projects", enc);
    mkdirSync(join(p, sid, "subagents"), { recursive: true });
    const rec = (o: object) => JSON.stringify({ sessionId: sid, isSidechain: false, cwd, ...o });
    writeFileSync(
      join(p, `${sid}.jsonl`),
      `${[
        rec({
          type: "user",
          uuid: "u1",
          promptId: "p1",
          timestamp: "2026-10-08T01:00:00.000Z",
          origin: { kind: "human" },
          message: { role: "user", content: "(prompt)" },
        }),
      ].join("\n")}\n`,
    );
    writeFileSync(
      join(p, sid, "subagents", "agent-a.jsonl"),
      `${rec({ type: "user", timestamp: "2026-10-08T01:00:01.000Z" })}\n`,
    );
    const r0 = rootFor(claudeCode, root);
    const streams = await claudeCode.listStreams(r0, {});
    expect(streams.map((s) => s.key).sort()).toEqual([
      `projects/${dateEnc}/${sid}.jsonl`,
      `projects/${dateEnc}/${sid}/subagents/agent-a.jsonl`,
    ]);
    // 監視から来たパスも同じキー
    expect(claudeCode.streamFor(r0, join(p, `${sid}.jsonl`))?.key).toBe(
      `projects/${dateEnc}/${sid}.jsonl`,
    );
    for (const s of streams) {
      expect(s.path).toContain("SENTINEL");
      const r = await claudeCode.read(s, null, fixtureCtx({ home }));
      expect(r.events.length).toBeGreaterThan(0);
      const out = JSON.stringify({ events: r.events, next: r.next, key: s.key });
      expect(out).not.toContain("SENTINEL");
    }
  });
});

describe("claude_code: 題名（ai-session-ingestion 4.4）", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const SID = "00000000-0000-4000-8000-0000000000e1";
  const S = "SENTINEL_BODY_title_case";
  const common = {
    sessionId: SID,
    isSidechain: false,
    cwd: "/fixture/repo-e",
    gitBranch: "feat/branch-e",
    version: "2.1.287",
    entrypoint: "cli",
  };
  const rec = (o: object) => JSON.stringify({ ...common, ...o });
  /** 人の指示・AI の応答（本文に番兵）と、題名の行（ai-title / summary）のトランスクリプト */
  function write(titleLines: object[]): string {
    dir = mkdtempSync(join(tmpdir(), "turnlane-title-"));
    const p = join(dir, "projects", "-fixture-repo-e");
    mkdirSync(p, { recursive: true });
    const lines = [
      rec({
        type: "user",
        timestamp: "2026-09-03T01:00:00.000Z",
        uuid: "e0000000-0000-4000-8000-000000000001",
        promptId: "e1000000-0000-4000-8000-000000000001",
        origin: { kind: "human" },
        promptSource: "typed",
        message: { role: "user", content: `${S} prompt body` },
      }),
      rec({
        type: "assistant",
        timestamp: "2026-09-03T01:00:05.000Z",
        uuid: "e0000000-0000-4000-8000-000000000002",
        message: {
          id: "msg_e1",
          model: "claude-opus-4-8",
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
          content: [{ type: "text", text: `${S} assistant body` }],
        },
      }),
      ...titleLines.map((o) => JSON.stringify(o)),
    ];
    writeFileSync(join(p, `${SID}.jsonl`), `${lines.join("\n")}\n`);
    return dir;
  }
  const read = (d: string, storeTitles = true) =>
    withRootJail([d], () =>
      readAll(claudeCode, rootFor(claudeCode, d), fixtureCtx({ privacy: { storeTitles } })),
    );
  const titleOf = (ev: NormalizedEvent[]) =>
    Object.values(reduceEvents(ev).sessions).find((s) => s.ref.externalId === SID)?.title;

  test("summary の行（最新のもの）を ai-title より優先する。会話本文はイベントに乗らない", async () => {
    const d = write([
      { type: "ai-title", sessionId: SID, aiTitle: "Fixture ai title" },
      {
        type: "summary",
        summary: "Older fixture summary",
        leafUuid: "e0000000-0000-4000-8000-0000000000f1",
      },
      { type: "summary", summary: "Newer fixture summary", leafUuid: S },
    ]);
    const ev = await read(d);
    expect(titleOf(ev)).toBe("Newer fixture summary");
    const out = JSON.stringify(ev);
    expect(out).not.toContain("SENTINEL");
    expect(out).not.toContain("Older fixture summary");
  });

  test("summary は 80 文字で切る。storeTitles=false なら summary も出さない", async () => {
    const long = `Fixture summary ${"x".repeat(100)}`;
    const d = write([
      { type: "summary", summary: long, leafUuid: "e0000000-0000-4000-8000-0000000000f1" },
    ]);
    const t = titleOf(await read(d));
    expect([...(t ?? "")].length).toBe(80);
    expect(t?.startsWith("Fixture summary x")).toBe(true);
    const off = JSON.stringify(await read(d, false));
    expect(off).not.toContain("Fixture summary");
  });

  test("空同然の ai-title は保存しない（先頭から読んだときは題名を消す null）。相づち＋本文は相づちをはがす", async () => {
    expect(titleOf(await read(write([{ type: "ai-title", sessionId: SID, aiTitle: "OK" }])))).toBe(
      null,
    );
    rmSync(dir, { recursive: true, force: true });
    const pasted = write([
      { type: "ai-title", sessionId: SID, aiTitle: '<pasted_content id="c7b5">' },
    ]);
    expect(titleOf(await read(pasted))).toBe(null);
    rmSync(dir, { recursive: true, force: true });
    const ack = write([{ type: "ai-title", sessionId: SID, aiTitle: "OK。コミットしておいて" }]);
    expect(titleOf(await read(ack))).toBe("コミットしておいて");
  });

  test("題名を消す null は先頭からの読み直しのときだけ。続きの追記では題名に触れない", () => {
    const d = write([{ type: "ai-title", sessionId: SID, aiTitle: '<pasted_content id="c7b5">' }]);
    const path = join(d, "projects", "-fixture-repo-e", `${SID}.jsonl`);
    const stream = { key: "x", kind: "jsonl" as const, path, priority: "recent" as const };
    const ctx = fixtureCtx({ privacy: { storeTitles: true } });
    const seen = (ev: NormalizedEvent[]) => ev.find((e) => e.kind === "session_seen");
    const first = readTranscript(CLAUDE_CODE, 5, stream, null, ctx);
    const s1 = seen(first.events);
    expect(s1 && "title" in s1 ? s1.title : "absent").toBeNull();
    // 追記（同じ空同然の題名の行がもう 1 つ）: 続きの読みでは title を出さない
    writeFileSync(
      path,
      `${JSON.stringify({ type: "ai-title", sessionId: SID, aiTitle: "OK" })}\n`,
      { flag: "a" },
    );
    const next = readTranscript(CLAUDE_CODE, 5, stream, first.next, ctx);
    const s2 = seen(next.events);
    expect(s2).toBeDefined();
    expect(s2 && "title" in s2).toBe(false);
  });

  test("空同然の summary は飛ばして ai-title を使う", async () => {
    const d = write([
      { type: "ai-title", sessionId: SID, aiTitle: "Fixture ai title" },
      { type: "summary", summary: "ok", leafUuid: "e0000000-0000-4000-8000-0000000000f1" },
    ]);
    expect(titleOf(await read(d))).toBe("Fixture ai title");
  });
});

describe("claude_code: Agent SDK の上のアプリ（T3 Code など。D-360）", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const SID = "00000000-0000-4000-8000-0000000000f2";
  /** 人の入力 1 つ（記録の形は entrypoint と origin / promptSource で変える）と最後の応答のトランスクリプト */
  function write(shapes: { entrypoint: string; prompt: object }[]): string {
    dir = mkdtempSync(join(tmpdir(), "turnlane-app-"));
    const p = join(dir, "projects", "-fixture-repo-f");
    mkdirSync(p, { recursive: true });
    const lines = shapes.flatMap((s, i) => {
      const common = {
        sessionId: SID,
        isSidechain: false,
        cwd: "/fixture/repo-f",
        gitBranch: "feat/branch-f",
        version: "2.1.300",
        entrypoint: s.entrypoint,
      };
      return [
        {
          ...common,
          type: "user",
          timestamp: `2026-11-13T01:0${i}:00.000Z`,
          uuid: `f0000000-0000-4000-8000-00000000000${i}`,
          promptId: `f1000000-0000-4000-8000-00000000000${i}`,
          message: { role: "user", content: "(prompt)" },
          ...s.prompt,
        },
        {
          ...common,
          type: "assistant",
          timestamp: `2026-11-13T01:0${i}:30.000Z`,
          uuid: `f0000000-0000-4000-8000-00000000001${i}`,
          message: {
            id: `msg_f${i}`,
            stop_reason: "end_turn",
            content: [{ type: "text", text: "ok" }],
          },
        },
      ];
    });
    writeFileSync(join(p, `${SID}.jsonl`), `${lines.map((x) => JSON.stringify(x)).join("\n")}\n`);
    return dir;
  }
  const read = async (d: string) => {
    const ev = await withRootJail([d], () =>
      readAll(claudeCode, rootFor(claudeCode, d), fixtureCtx()),
    );
    return { ev, s: Object.values(reduceEvents(ev).sessions)[0], t: turns(ev) };
  };
  const T3 = { promptSource: "sdk", turnOrigin: "sdk" };
  const TYPED = { origin: { kind: "human" }, promptSource: "typed", turnOrigin: "human" };

  test("T3 Code の形（origin 無し・promptSource sdk・本文が文字列）は人のターン。hasHumanInput が真、noise が偽", async () => {
    const r = await read(write([{ entrypoint: "t3-code", prompt: T3 }]));
    expect(r.t.map((x) => [x.status, x.initiator])).toEqual([["completed", "human"]]);
    expect(r.s).toMatchObject({ entrypoint: "t3-code", hasHumanInput: true, noise: false });
  });

  test("合成フィクスチャ: 2 ターン、Agent ツールのサブエージェント（isSidechain）は親にまとまりターンを出さない", async () => {
    const ev = await eventsOf("t3-code-app");
    const t = turns(ev);
    expect(t.map((x) => [x.status, x.initiator, x.editedFiles])).toEqual([
      ["completed", "human", 0],
      ["completed", "human", 1],
    ]);
    const sessions = Object.values(reduceEvents(ev).sessions);
    const main = sessions.find((s) => !s.isSubagent);
    const sub = sessions.find((s) => s.isSubagent);
    expect(main).toMatchObject({ entrypoint: "t3-code", hasHumanInput: true, noise: false });
    expect(sub?.parent?.externalId).toBe(main?.ref.externalId);
    expect(sub?.hasHumanInput).toBe(false);
    expect(ev.some((e) => e.kind === "turn" && e.ref.externalId === sub?.ref.externalId)).toBe(
      false,
    );
  });

  test("entrypoint が sdk-*（プログラム経由。D-342）の promptSource sdk は今までどおりターンにしない（ノイズ）", async () => {
    for (const ep of ["sdk-cli", "sdk-ts", "sdk-py"]) {
      const r = await read(write([{ entrypoint: ep, prompt: T3 }]));
      expect(r.t).toEqual([]);
      expect(r.s).toMatchObject({ hasHumanInput: false, noise: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sdk-cli の途中に cli の人の入力が混じると、その入力だけがターン（D-342 の実機と同じ）", async () => {
    const r = await read(
      write([
        { entrypoint: "sdk-cli", prompt: T3 },
        { entrypoint: "cli", prompt: TYPED },
        { entrypoint: "sdk-cli", prompt: T3 },
      ]),
    );
    expect(r.t.map((x) => x.startedAt)).toEqual([Date.parse("2026-11-13T01:01:00.000Z")]);
    expect(r.s).toMatchObject({ entrypoint: "sdk-cli", hasHumanInput: true, noise: false });
  });

  test("cli の形（origin.kind human）は変わらない", async () => {
    const r = await read(write([{ entrypoint: "cli", prompt: TYPED }]));
    expect(r.t.map((x) => [x.status, x.initiator])).toEqual([["completed", "human"]]);
    expect(r.s).toMatchObject({ hasHumanInput: true, noise: false });
  });

  test("ツールの結果・text の無い配列・isMeta・isSidechain・中断の印は promptSource sdk でもターンにしない", async () => {
    for (const prompt of [
      {
        ...T3,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1" }] },
      },
      {
        ...T3,
        message: {
          role: "user",
          content: [
            { type: "text", text: "(prompt)" },
            { type: "tool_result", tool_use_id: "tu1" },
          ],
        },
      },
      { ...T3, message: { role: "user", content: [{ type: "image" }] } },
      { ...T3, message: { role: "user", content: [] } },
      { ...T3, isMeta: true },
      { ...T3, isSidechain: true },
      { ...T3, message: { role: "user", content: "[Request interrupted by user]" } },
      {
        ...T3,
        message: {
          role: "user",
          content: [{ type: "text", text: "[Request interrupted by user]" }],
        },
      },
    ]) {
      const r = await read(write([{ entrypoint: "t3-code", prompt }]));
      expect(r.t).toEqual([]);
      expect(r.s?.noise).toBe(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Orca の形: origin 無し・promptSource sdk・本文が text のブロックの配列 */
  const ORCA = (content: object[]) => ({
    promptSource: "sdk",
    userType: "external",
    message: { role: "user", content },
  });
  const STRING = (text: string) => ({ ...T3, message: { role: "user", content: text } });
  const readOne = (d: string) => {
    const path = join(d, "projects", "-fixture-repo-f", `${SID}.jsonl`);
    const stream = { key: "x", kind: "jsonl" as const, path, priority: "recent" as const };
    const ctx = fixtureCtx({ privacy: { storeTitles: true, storeDetails: true } });
    const r = readTranscript(CLAUDE_CODE, 10, stream, null, ctx);
    const carry = r.next.carry as { promptAt?: number; human: boolean };
    const t = turns(r.events).map((x) => [x.status, x.initiator, x.instruction ?? null]);
    const s = r.events.find((e) => e.kind === "session_seen");
    return { t, promptAt: carry.promptAt, human: carry.human, s };
  };

  test("Orca の形（本文が text のブロックの配列）は人のターン。件名・promptAt・ノイズが文字列の形と同じ", () => {
    const text = "Fix the flaky fixture test\n\nDetails follow.";
    const str = readOne(write([{ entrypoint: "t3-code", prompt: STRING(text) }]));
    rmSync(dir, { recursive: true, force: true });
    const arr = readOne(write([{ entrypoint: "t3-code", prompt: ORCA([{ type: "text", text }]) }]));
    expect(arr.t).toEqual([["completed", "human", "Fix the flaky fixture test"]]);
    expect(arr.t).toEqual(str.t);
    expect(arr.promptAt).toBe(0);
    expect(arr.promptAt).toBe(str.promptAt);
    expect(arr.s).toMatchObject({ hasHumanInput: true, noise: false });
    rmSync(dir, { recursive: true, force: true });
    // entrypoint が orca でも同じ（entrypoint の値は見ず、sdk-* でないことだけを見る）
    const orca = readOne(write([{ entrypoint: "orca", prompt: ORCA([{ type: "text", text }]) }]));
    expect(orca.t).toEqual(str.t);
    expect(orca.s).toMatchObject({ entrypoint: "orca", hasHumanInput: true, noise: false });
  });

  test("Orca の形に画像のブロックが混ざっても人のターン。件名は text のブロックから", () => {
    const r = readOne(
      write([
        {
          entrypoint: "orca",
          prompt: ORCA([
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
            { type: "text", text: "Match the layout in the screenshot" },
          ]),
        },
      ]),
    );
    expect(r.t).toEqual([["completed", "human", "Match the layout in the screenshot"]]);
    expect(r.human).toBe(true);
  });

  test("Orca の形でも entrypoint が sdk-* のものはターンにしない（D-342）", async () => {
    const r = await read(
      write([{ entrypoint: "sdk-ts", prompt: ORCA([{ type: "text", text: "(program input)" }]) }]),
    );
    expect(r.t).toEqual([]);
    expect(r.s).toMatchObject({ hasHumanInput: false, noise: true });
  });

  test("Orca の形の 2 つの指示とツールの結果: 指示ごとにターン、ツールの結果はターンを分けない", async () => {
    dir = mkdtempSync(join(tmpdir(), "turnlane-app-"));
    const p = join(dir, "projects", "-fixture-repo-f");
    mkdirSync(p, { recursive: true });
    const common = {
      sessionId: SID,
      isSidechain: false,
      cwd: "/fixture/repo-f",
      entrypoint: "orca",
    };
    const rows = [
      {
        ...common,
        type: "user",
        timestamp: "2026-11-13T01:00:00.000Z",
        uuid: "u1",
        promptId: "p1",
        ...ORCA([{ type: "text", text: "(first)" }]),
      },
      {
        ...common,
        type: "assistant",
        timestamp: "2026-11-13T01:00:10.000Z",
        message: {
          id: "m1",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "tu1", name: "Edit" }],
        },
      },
      {
        ...common,
        type: "user",
        timestamp: "2026-11-13T01:00:20.000Z",
        uuid: "u2",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1" }] },
      },
      {
        ...common,
        type: "assistant",
        timestamp: "2026-11-13T01:00:30.000Z",
        message: { id: "m2", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] },
      },
      {
        ...common,
        type: "user",
        timestamp: "2026-11-13T01:01:00.000Z",
        uuid: "u3",
        promptId: "p2",
        ...ORCA([{ type: "text", text: "(second)" }]),
      },
    ];
    writeFileSync(join(p, `${SID}.jsonl`), `${rows.map((x) => JSON.stringify(x)).join("\n")}\n`);
    const r = await read(dir);
    expect(r.t.map((x) => [x.turnKey, x.status, x.editedFiles])).toEqual([
      ["p1", "completed", 1],
      ["p2", "running", 0],
    ]);
  });
});

describe("claude_code: API エラーの後に同じターンが続いた（/login の後など）", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const SID = "00000000-0000-4000-8000-0000000000e7";
  const common = {
    sessionId: SID,
    isSidechain: false,
    cwd: "/fixture/repo-g",
    gitBranch: "feat/branch-g",
    version: "2.1.300",
    entrypoint: "cli",
  };
  let n = 0;
  const at = (sec: number) => `2026-11-20T09:07:${String(sec).padStart(2, "0")}.000Z`;
  const uuid = () => `e7000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const prompt = (sec: number) => ({
    ...common,
    type: "user",
    timestamp: at(sec),
    uuid: uuid(),
    promptId: `e7100000-0000-4000-8000-${String(sec).padStart(12, "0")}`,
    origin: { kind: "human" },
    promptSource: "suggestion_accepted",
    message: { role: "user", content: "(prompt)" },
  });
  const apiError = (sec: number, error = "authentication_failed") => ({
    ...common,
    type: "assistant",
    timestamp: at(sec),
    uuid: uuid(),
    isApiErrorMessage: true,
    error,
    message: {
      id: `msg_e${sec}`,
      model: "<synthetic>",
      stop_reason: "stop_sequence",
      content: [{ type: "text", text: "(api error)" }],
    },
  });
  const localCommand = (sec: number) => ({
    ...common,
    type: "system",
    subtype: "local_command",
    timestamp: at(sec),
    uuid: uuid(),
  });
  const reply = (sec: number, stop: string, content: object[]) => ({
    ...common,
    type: "assistant",
    timestamp: at(sec),
    uuid: uuid(),
    message: { id: `msg_r${sec}`, model: "claude-fixture", stop_reason: stop, content },
  });
  const toolUse = (sec: number) =>
    reply(sec, "tool_use", [{ type: "tool_use", id: `toolu_${sec}`, name: "Read" }]);
  const toolResult = (sec: number) => ({
    ...common,
    type: "user",
    timestamp: at(sec),
    uuid: uuid(),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${sec - 1}` }] },
  });
  const sys = (sec: number, subtype: string, extra: object = {}) => ({
    ...common,
    type: "system",
    subtype,
    timestamp: at(sec),
    uuid: uuid(),
    ...extra,
  });
  const resumed = [
    prompt(10),
    apiError(11),
    localCommand(39),
    localCommand(39),
    { type: "queue-operation", timestamp: at(39), sessionId: SID },
    reply(41, "tool_use", [{ type: "thinking", thinking: "(t)" }]),
    toolUse(42),
    toolResult(43),
  ];
  function write(lines: object[]): string {
    dir = mkdtempSync(join(tmpdir(), "turnlane-resume-"));
    const p = join(dir, "projects", "-fixture-repo-g");
    mkdirSync(p, { recursive: true });
    writeFileSync(join(p, `${SID}.jsonl`), `${lines.map((x) => JSON.stringify(x)).join("\n")}\n`);
    return dir;
  }
  const read = async (lines: object[]) => {
    const d = write(lines);
    const ev = await withRootJail([d], () =>
      readAll(claudeCode, rootFor(claudeCode, d), fixtureCtx()),
    );
    return turns(ev);
  };

  test("エラー → /login → 続けて end_turn で終わった: 1 ターンで completed（end_turn）", async () => {
    const t = await read([
      ...resumed,
      reply(50, "end_turn", [{ type: "text", text: "Done." }]),
      sys(50, "stop_hook_summary"),
      sys(50, "turn_duration", { durationMs: 40_000 }),
    ]);
    expect(t.map((x) => [x.status, x.endedWith ?? null])).toEqual([["completed", "end_turn"]]);
    expect(t[0]?.endedAt).toBe(Date.parse(at(50)));
  });

  test("続けて問いで終わった: completed（question）", async () => {
    const t = await read([
      ...resumed,
      reply(50, "end_turn", [{ type: "text", text: "Which option should I take?" }]),
      sys(50, "turn_duration", { durationMs: 40_000 }),
    ]);
    expect(t.map((x) => [x.status, x.endedWith ?? null])).toEqual([["completed", "question"]]);
  });

  test("続けた先でまたエラーになった: error のまま", async () => {
    const t = await read([...resumed, apiError(50)]);
    expect(t.map((x) => [x.status, x.endedWith ?? null])).toEqual([["error", "error"]]);
  });

  test("続けている途中（ツールの結果の後）: running", async () => {
    const t = await read(resumed);
    expect(t.map((x) => [x.status, x.endedWith ?? null])).toEqual([["running", null]]);
  });

  test("エラーで終わり、続かなかった（/login だけ）: error のまま", async () => {
    const t = await read([prompt(10), apiError(11), localCommand(39), localCommand(39)]);
    expect(t.map((x) => [x.status, x.endedWith ?? null])).toEqual([["error", "error"]]);
  });

  test("利用枠のエラー（rate_limit）の後に続けて終わったものも completed。続かなければ error のまま", async () => {
    const done = await read([
      prompt(10),
      apiError(11, "rate_limit"),
      toolUse(42),
      toolResult(43),
      reply(50, "end_turn", [{ type: "text", text: "Done." }]),
    ]);
    expect(done.map((x) => x.status)).toEqual(["completed"]);
    rmSync(dir, { recursive: true, force: true });
    const stopped = await read([prompt(10), apiError(11, "rate_limit")]);
    expect(stopped.map((x) => x.status)).toEqual(["error"]);
  });

  test("エラーの後の合成の応答（<synthetic>）だけでは続いたとみなさない", async () => {
    const t = await read([
      prompt(10),
      apiError(11),
      {
        ...reply(20, "stop_sequence", [{ type: "text", text: "(t)" }]),
        message: {
          id: "msg_s",
          model: "<synthetic>",
          stop_reason: "stop_sequence",
          content: [{ type: "text", text: "(t)" }],
        },
      },
    ]);
    expect(t.map((x) => x.status)).toEqual(["error"]);
  });

  test("エラーで終わったターンの後の新しい指示: 前のターンは error のまま、新しいターンは別", async () => {
    const t = await read([
      prompt(10),
      apiError(11),
      prompt(30),
      reply(35, "end_turn", [{ type: "text", text: "Done." }]),
    ]);
    expect(t.map((x) => x.status)).toEqual(["error", "completed"]);
  });

  test("途中まで読んで（エラーの直後）、続きを追記して読み直すと completed に直る", () => {
    const d = write([prompt(10), apiError(11)]);
    const path = join(d, "projects", "-fixture-repo-g", `${SID}.jsonl`);
    const stream = { key: "x", kind: "jsonl" as const, path, priority: "recent" as const };
    const ctx = fixtureCtx();
    const turnOf = (ev: NormalizedEvent[]) =>
      ev.find((e): e is TurnEvent => e.kind === "turn")?.status;
    const first = readTranscript(CLAUDE_CODE, 10, stream, null, ctx);
    expect(turnOf(first.events)).toBe("error");
    writeFileSync(
      path,
      `${[toolUse(42), toolResult(43), reply(50, "end_turn", [{ type: "text", text: "Done." }])]
        .map((x) => JSON.stringify(x))
        .join("\n")}\n`,
      { flag: "a" },
    );
    const next = readTranscript(CLAUDE_CODE, 10, stream, first.next, ctx);
    expect(turnOf(next.events)).toBe("completed");
  });
});
