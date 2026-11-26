/**
 * 拡張の部品のうち、図つきの問い（ADR 0022）を読む・答える・閉じる（ai.asks。ADR 0025）の結合テスト。画面の口と同じ
 * 結果・閉じ方になること、待ち（ai.wait）が問いの ID を示すこと、中身がどこにも残らないこと（ADR 0022 の番兵）を確かめる。
 * 本文はすべて合成のダミー（一時 HOME。オーナーのデーモン・データには触れない）
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LogFields, MetaOnlyLogger } from "@turnlane/collectors";
import { putSetting } from "@turnlane/core";
import type {
  AskCreateResponse,
  AskResultResponse,
  QueueResponse,
  WaitResponse,
} from "@turnlane/core/api";
import { extAskAccess } from "../src/ext/asks.ts";
import { extSessionAccess } from "../src/ext/sessions.ts";
import type { ExtAskChange, ExtResult } from "../src/ext/types.ts";
import { createApp } from "../src/http/app.ts";
import { type AiEnv, makeAiEnv, present } from "./helpers/env.ts";
import { claudeTranscript } from "./helpers/transcript.ts";

const TOKEN = "e".repeat(64);
const HOST = "127.0.0.1:7317";
const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.UTC(2026, 9, 2, 0, 0);
const Q = "SENTINEL_EXTASKQ_4d2a which layout?";
const CTX = "SENTINEL_EXTASKCTX_8e61 two panes";
const OPT = "SENTINEL_EXTASKOPT_c3b9";
const FIG = "SENTINEL_EXTASKFIG_17f0";
const NOTE = "SENTINEL_EXTASKNOTE_a5e2 keep the left one narrow";
const MARKS = [
  "SENTINEL_EXTASKQ_4d2a",
  "SENTINEL_EXTASKCTX_8e61",
  OPT,
  FIG,
  "SENTINEL_EXTASKNOTE_a5e2",
];

let env: AiEnv;
afterEach(async () => {
  await env?.cleanup();
});

const logs: string[] = [];
const capture: MetaOnlyLogger = {
  debug: (e: string, f?: LogFields) => logs.push(`${e} ${JSON.stringify(f ?? {})}`),
  info: (e: string, f?: LogFields) => logs.push(`${e} ${JSON.stringify(f ?? {})}`),
  warn: (e: string, f?: LogFields) => logs.push(`${e} ${JSON.stringify(f ?? {})}`),
  error: (e: string, f?: LogFields) => logs.push(`${e} ${JSON.stringify(f ?? {})}`),
};

const FIGURE_RAW = `<svg viewBox="0 0 480 320" onload="x()"><script>alert(1)</script><a href="https://example.invalid/">${FIG}</a><text>${FIG}</text></svg>`;

const askBody = (p: Record<string, unknown> = {}) => ({
  question: Q,
  context: CTX,
  options: [
    {
      label: "Two panes",
      description: `${OPT} side by side`,
      recommended: true,
      figure: { html: FIGURE_RAW },
    },
    { label: "One pane", description: "as it is now" },
    { label: "Tabs", description: "hidden behind tabs", figure: { error: "too_large" } },
  ],
  explain: { html: `<h1>${FIG}</h1>` },
  pid: 4242,
  ...p,
});

async function setup() {
  logs.length = 0;
  env = makeAiEnv({ now: T0, logger: capture });
  putSetting(env.mutate, "turn.store_detail", true);
  present(env.sqlite, T0 - H, T0 + 14 * H);
  const events: string[] = [];
  env.hub.subscribe((m) => events.push(JSON.stringify(m)));
  env.git.repos.set("/w/app", "/w/app");
  env.git.defaults.set("/w/app", "main");
  const tr = claudeTranscript(join(env.home, ".claude"), {
    sid: "77777777-0000-4000-8000-0000000000b1",
    cwd: "/w/app",
    branch: "feat/layout",
  });
  tr.human(T0, { text: "layout" });
  tr.toolUse(T0 + MIN, "mcp__turnlane__ask_user", { question: Q });
  env.clock.set(T0 + 2 * MIN);
  await env.ai.supervisor.detect();
  await env.ai.supervisor.beginIngest();
  await env.sync();
  env.sqlite.run(
    "UPDATE ai_session SET live_status = 'busy', live_pid = 4242, live_checked_at = ?",
    [env.clock.now()],
  );
  const app = createApp({
    token: TOKEN,
    port: 7317,
    hub: env.hub,
    health: () => ({}) as never,
    admin: { backup: () => ({ date: "", path: "" }) },
    ai: () => env.ai.deps,
    recordUserOp: env.ai.recordUserOp,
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
  const asks = extAskAccess(() => env.ai.deps.asks);
  const changes: ExtAskChange[] = [];
  const unsubscribe = asks.subscribe((c) => changes.push(c));
  const session = extSessionAccess({
    sqlite: env.sqlite,
    db: env.mutate.db,
    now: () => env.clock.now(),
    ai: env.ai,
  });
  const open = async () => {
    const c = await call<AskCreateResponse>("POST", "/api/asks", askBody());
    expect(c.status).toBe(201);
    return c.body;
  };
  const followUp = (askId: string) =>
    env.sqlite
      .query<{ status: string; close_reason: string | null }, [string]>(
        "SELECT status, close_reason FROM follow_up WHERE artifact_ref = ?",
      )
      .get(`ask_user:${askId}:ask`);
  return { call, asks, session, changes, unsubscribe, events, open, followUp };
}

/** データディレクトリの全ファイルと DB の全テーブル・SSE・ログに目印が無いか */
function leaks(events: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const s = readFileSync(p).toString("latin1");
        for (const m of MARKS) if (s.includes(m)) found.push(`${p}: ${m}`);
      }
    }
  };
  walk(env.dataDir);
  for (const t of env.sqlite
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()) {
    const rows = JSON.stringify(env.sqlite.query(`SELECT * FROM "${t.name}"`).all());
    for (const m of MARKS) if (rows.includes(m)) found.push(`table ${t.name}: ${m}`);
  }
  for (const e of events) for (const m of MARKS) if (e.includes(m)) found.push(`sse: ${m}`);
  for (const l of logs) for (const m of MARKS) if (l.includes(m)) found.push(`log: ${m}`);
  return found;
}

const value = <T>(r: ExtResult<T>): T => {
  if (!r.ok) throw new Error(`not ok: ${r.status} ${r.error}`);
  return r.value;
};

describe("ai.asks: 読む", () => {
  test("一覧・本体（図の中身は付けず有無と大きさ）・図を 1 つずつ（取り除いた後の HTML）", async () => {
    const { asks, open, events } = await setup();
    const c = await open();
    const brief = asks.list();
    expect(brief).toEqual([
      {
        id: c.id,
        workItemId: c.workItemId,
        state: "open",
        createdAt: T0 + 2 * MIN,
        answeredAt: null,
      },
    ]);
    expect(asks.list({ workItemId: c.workItemId ?? "" })).toHaveLength(1);
    expect(asks.list({ workItemId: "other" })).toEqual([]);

    const v = value(asks.get(c.id));
    expect(v).toMatchObject({
      id: c.id,
      workItemId: c.workItemId,
      state: "open",
      createdAt: T0 + 2 * MIN,
      closedAt: null,
      question: Q,
      context: CTX,
    });
    expect(v.options).toEqual([
      {
        n: 1,
        label: "Two panes",
        description: `${OPT} side by side`,
        recommended: true,
        figure: { bytes: new TextEncoder().encode(FIGURE_RAW).length },
      },
      { n: 2, label: "One pane", description: "as it is now", recommended: false },
      {
        n: 3,
        label: "Tabs",
        description: "hidden behind tabs",
        recommended: false,
        figure: { error: "too_large" },
      },
    ]);
    expect(v.explain).toEqual({ bytes: new TextEncoder().encode(`<h1>${FIG}</h1>`).length });
    // 本体には図の中身が入らない
    expect(JSON.stringify(v)).not.toContain("<svg");

    const f1 = value(asks.figure(c.id, 1));
    expect("html" in f1 && f1.html).toContain(`<text>${FIG}</text>`);
    expect("html" in f1 && f1.html).not.toContain("<script");
    expect("html" in f1 && f1.html).not.toContain("onload");
    expect("html" in f1 && f1.html).not.toContain("example.invalid");
    expect(value(asks.figure(c.id, "explain"))).toEqual({ html: `<h1>${FIG}</h1>` });
    expect(value(asks.figure(c.id, 3))).toEqual({ error: "too_large" });
    expect(asks.figure(c.id, 2)).toEqual({ ok: false, status: 404, error: "no_figure" });
    expect(asks.figure(c.id, 9)).toEqual({ ok: false, status: 404, error: "no_figure" });
    expect(asks.figure(c.id, 1.5)).toEqual({ ok: false, status: 404, error: "no_figure" });
    expect(asks.get("nope")).toEqual({ ok: false, status: 404, error: "ask_not_found" });
    expect(asks.figure("nope", 1)).toEqual({ ok: false, status: 404, error: "ask_not_found" });
    expect(leaks(events)).toEqual([]);
  });

  test("待ち（ai.wait・GET /wait）は kind none で問いの ID を示す。端末で答える口（ai.answer）は使えない", async () => {
    const { call, session, open } = await setup();
    const c = await open();
    const wi = c.workItemId ?? "";
    const w = value(await session.wait(wi));
    expect(w.kind).toBe("none");
    expect(w.askUser).toBe(c.id);
    expect(w.question).toBeUndefined();
    const http = await call<WaitResponse>("GET", `/api/work-items/${wi}/wait`);
    expect(http.body.askUser).toBe(c.id);
    expect(await session.answer(wi, { text: "1" })).toEqual({
      ok: false,
      status: 409,
      error: "wait_closed",
    });
    // 自分の番の一覧: 理由 ask_user、返答タスクに askUser
    const q = await call<QueueResponse>("GET", "/api/queue");
    const item = q.body.items.find((x) => x.workItemId === wi);
    expect(item?.reason).toBe("ask_user");
    expect(item?.followUps[0]?.askUser).toBe(c.id);
  });

  test("取り込みが動いていなければ list は空、ほかは 409", () => {
    const asks = extAskAccess(() => null);
    const off = { ok: false, status: 409, error: "ingestion is not running" } as const;
    expect(asks.list()).toEqual([]);
    expect(asks.get("x")).toEqual(off);
    expect(asks.figure("x", 1)).toEqual(off);
    expect(asks.answer("x", { note: "n" })).toEqual(off);
    expect(asks.dismiss("x")).toEqual(off);
    expect(typeof asks.subscribe(() => {})).toBe("function");
  });
});

describe("ai.asks: 返す・閉じる", () => {
  test("画面と同じ検証で返し、AI の long-poll に戻る。返した後は一覧に answered、受け取られたら消える", async () => {
    const { call, asks, open, changes, events, followUp } = await setup();
    const c = await open();
    expect(asks.answer(c.id, { choice: "Nope" })).toEqual({
      ok: false,
      status: 400,
      error: "invalid_input",
    });
    expect(asks.answer(c.id, {})).toEqual({ ok: false, status: 400, error: "invalid_input" });
    expect(asks.answer(c.id, { note: "x".repeat(4001) })).toEqual({
      ok: false,
      status: 400,
      error: "invalid_input",
    });
    env.clock.set(T0 + 5 * MIN);
    expect(asks.answer(c.id, { choice: "One pane", note: NOTE })).toEqual({
      ok: true,
      value: { state: "answered", answeredAt: T0 + 5 * MIN },
    });
    // AI がまだ受け取っていない: 一覧には answered で残る。中身はもう読めない
    expect(asks.list()).toEqual([
      expect.objectContaining({ id: c.id, state: "answered", answeredAt: T0 + 5 * MIN }),
    ]);
    expect(value(asks.get(c.id)).question).toBeUndefined();
    expect(asks.figure(c.id, 1)).toEqual({ ok: false, status: 409, error: "ask_closed" });
    expect(asks.answer(c.id, { note: "again" })).toEqual({
      ok: false,
      status: 409,
      error: "ask_closed",
    });
    expect((await call<AskResultResponse>("GET", `/api/asks/${c.id}/result`)).body).toEqual({
      state: "answered",
      choice: "One pane",
      note: NOTE,
    });
    await env.ai.runner.runNow();
    expect(asks.list()).toEqual([]);
    expect(followUp(c.id)).toMatchObject({ status: "done", close_reason: "auto:answered" });
    // 変化の知らせ（ID・状態だけ）: 開いた → 返した（まだ一覧に出る）→ AI が受け取った
    const mine = changes.filter((x) => x.id === c.id);
    expect(mine[0]).toMatchObject({ state: "open", live: true, workItemId: c.workItemId });
    expect(mine.map((x) => [x.state, x.live]).slice(-2)).toEqual([
      ["answered", true],
      ["answered", false],
    ]);
    expect(JSON.stringify(changes)).not.toContain("SENTINEL");
    expect(leaks(events)).toEqual([]);
  });

  test("メモだけでも返せる", async () => {
    const { call, asks, open } = await setup();
    const c = await open();
    expect(value(asks.answer(c.id, { note: "both?" })).state).toBe("answered");
    expect((await call<AskResultResponse>("GET", `/api/asks/${c.id}/result`)).body).toEqual({
      state: "answered",
      note: "both?",
    });
  });

  test("閉じる: 返答タスクも対応不要、AI には dismissed。2 回目は 409、知らない問いは 404", async () => {
    const { call, asks, open, followUp } = await setup();
    const c = await open();
    expect(asks.dismiss(c.id)).toEqual({ ok: true, value: { state: "dismissed" } });
    expect(followUp(c.id)?.status).toBe("dismissed");
    expect((await call<AskResultResponse>("GET", `/api/asks/${c.id}/result`)).body.state).toBe(
      "dismissed",
    );
    expect(asks.dismiss(c.id)).toEqual({ ok: false, status: 409, error: "ask_closed" });
    expect(asks.dismiss("nope")).toEqual({ ok: false, status: 404, error: "ask_not_found" });
    expect(value(asks.get(c.id))).toMatchObject({ state: "dismissed" });
  });

  test("AI 側で打ち切られた問いに返すと 409 ask_closed（get の state は cancelled）", async () => {
    const { call, asks, open } = await setup();
    const c = await open();
    await call("POST", `/api/asks/${c.id}/cancel`);
    expect(asks.answer(c.id, { choice: "One pane" })).toEqual({
      ok: false,
      status: 409,
      error: "ask_closed",
    });
    expect(value(asks.get(c.id)).state).toBe("cancelled");
  });

  test("知らせの購読を外したら呼ばれない。拡張の例外で問いの流れは止まらない", async () => {
    const { asks, open, changes, unsubscribe } = await setup();
    const off = asks.subscribe(() => {
      throw new Error("boom");
    });
    unsubscribe();
    const c = await open();
    expect(changes).toEqual([]);
    expect(value(asks.answer(c.id, { note: "ok" })).state).toBe("answered");
    off();
  });
});
