/**
 * 会話をさかのぼる（GET /api/work-items/:id/transcript。ADR 0026、m2-api 43 章）の結合テスト。拡張の部品 ai.transcript と
 * 同じ結果になること、続きの取得、読めないとき、読んだ文が DB・ログに残らないことを確かめる。本文はすべて合成のダミー。
 * SSE・MCP・エクスポートに出ないことの全体の確かめは test/privacy.test.ts
 */
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { LogFields, MetaOnlyLogger } from "@turnlane/collectors";
import { putSetting } from "@turnlane/core";
import type { TranscriptPage } from "@turnlane/core/api";
import { MASK } from "@turnlane/core/web";
import { extSessionAccess } from "../src/ext/sessions.ts";
import { createApp } from "../src/http/app.ts";
import { type AiEnv, makeAiEnv } from "./helpers/env.ts";
import { claudeTranscript, codexRollout } from "./helpers/transcript.ts";

const TOKEN = "t".repeat(64);
const HOST = "127.0.0.1:7317";
const MIN = 60_000;
const T0 = Date.UTC(2026, 9, 2, 0, 0);
/** 伏せ字の規則に当たらない番兵（長いでたらめな文字列は伏せ字になる） */
const SENTINEL = "ばんぺいのことば";
/** 合成の鍵（本物ではない） */
const FAKE_KEY = `sk-proj${"Rr5Tt4Uu".repeat(4)}`;
const SID = "cccccccc-0000-4000-8000-000000000001";

let env: AiEnv;
afterEach(async () => {
  await env?.cleanup();
});

function captureLogger(): { logger: MetaOnlyLogger; lines: [string, LogFields | undefined][] } {
  const lines: [string, LogFields | undefined][] = [];
  const push = (e: string, f?: LogFields) => void lines.push([e, f]);
  return { lines, logger: { debug: push, info: push, warn: push, error: push } };
}

function setup() {
  const log = captureLogger();
  env = makeAiEnv({ now: T0, logger: log.logger });
  env.git.repos.set("/w/app", "/w/app");
  env.git.defaults.set("/w/app", "main");
  const app = createApp({
    token: TOKEN,
    port: 7317,
    hub: env.hub,
    health: () => ({}) as never,
    admin: { backup: () => ({ date: "", path: "" }) },
    ai: () => env.ai.deps,
  });
  const get = async (id: string, q: Record<string, string> = {}) => {
    const qs = new URLSearchParams(q).toString();
    const r = await app.request(
      `http://${HOST}/api/work-items/${id}/transcript${qs ? `?${qs}` : ""}`,
      { headers: { host: HOST, authorization: `Bearer ${TOKEN}` } },
    );
    return { status: r.status, headers: r.headers, body: (await r.json()) as TranscriptPage };
  };
  const tr = claudeTranscript(join(env.home, ".claude"), {
    sid: SID,
    cwd: "/w/app",
    branch: "feat/talk",
  });
  const idOf = () =>
    env.sqlite.query<{ id: string }, []>("SELECT id FROM work_item").get()?.id ?? "none";
  const ext = () =>
    extSessionAccess({
      sqlite: env.sqlite,
      db: env.mutate.db,
      now: () => env.clock.now(),
      ai: env.ai,
    });
  return { get, tr, idOf, ext, log };
}

/** DB のすべての表に needle が無い */
function dbHasNot(needle: string): void {
  const tables = env.sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all();
  expect(tables.length).toBeGreaterThan(10);
  for (const t of tables)
    expect(
      `${t.name} ${JSON.stringify(env.sqlite.query(`SELECT * FROM "${t.name}"`).all())}`,
    ).not.toContain(needle);
}

/**
 * 長い会話（turns 往復。各往復は 指示 → 文とツール → 文 の 3 項目）。番兵は AI の文とツールの引数だけに入れる
 * （指示の 1 行目は ADR 0018 の保存の範囲）
 */
function longTalk(tr: ReturnType<typeof claudeTranscript>, turns: number) {
  for (let i = 0; i < turns; i++) {
    const t = T0 + i * 10 * MIN;
    tr.human(t, { text: `指示 ${i}` });
    tr.assistantText(t + 1000, `読みます ${i}`);
    const tu = tr.toolUse(t + 2000, "Read", { file_path: `/w/app/${SENTINEL}-${i}.ts` });
    tr.toolResult(t + 3000, tu);
    tr.assistantEnd(t + 5 * MIN, `返答 ${i} ${SENTINEL}`);
  }
}

describe("GET /api/work-items/:id/transcript（ADR 0026）", () => {
  test("末尾から 20 件。before で前の分、after で新しい分。拡張の部品と同じ応答。no-store。DB・ログに文が残らない", async () => {
    const { get, tr, idOf, ext, log } = setup();
    longTalk(tr, 10);
    env.clock.set(T0 + 200 * MIN);
    await env.sync();
    const id = idOf();
    const tail = await get(id);
    expect(tail.status).toBe(200);
    expect(tail.headers.get("cache-control")).toBe("no-store");
    expect(tail.body.state).toBe("ok");
    expect(tail.body.entries?.length).toBe(20);
    expect(tail.body.hasBefore).toBe(true);
    expect(tail.body.entries?.at(-1)?.text).toBe(`返答 9 ${SENTINEL}`);
    // ツールは名前と数だけ（引数は出さない）
    const withTool = tail.body.entries?.find((e) => e.toolCount > 0);
    expect(withTool?.tools).toEqual(["Read"]);
    expect(JSON.stringify(tail.body)).not.toContain(".ts");
    // 拡張の部品と同じ（同じ関数を通る）
    const viaExt = ext().transcript(id);
    expect(viaExt).toEqual({ ok: true, value: tail.body });

    const first = tail.body.entries?.[0]?.cursor ?? "";
    const older = await get(id, { before: first });
    expect(older.body.state).toBe("ok");
    expect(older.body.entries?.length).toBe(10);
    expect(older.body.hasBefore).toBe(false);
    expect(older.body.entries?.[0]?.text).toBe("指示 0");
    // つなげると重ならず、抜けもない（古い順）
    const all = [...(older.body.entries ?? []), ...(tail.body.entries ?? [])];
    expect(new Set(all.map((e) => e.cursor)).size).toBe(30);
    expect(all.filter((e) => e.role === "user").map((e) => e.text)).toEqual(
      Array.from({ length: 10 }, (_, i) => `指示 ${i}`),
    );
    const limited = await get(id, { before: first, limit: "3" });
    expect(limited.body.entries?.length).toBe(3);
    expect(limited.body.hasBefore).toBe(true);

    // 新しい返答が増えたら、末尾の 1 つ前を after に渡して取り直す
    tr.human(T0 + 120 * MIN, { text: "もう一つ" });
    tr.assistantEnd(T0 + 121 * MIN, "足しました。");
    const penult = tail.body.entries?.at(-2)?.cursor ?? "";
    const newer = await get(id, { after: penult });
    expect(newer.body.entries?.map((e) => e.text)).toEqual([
      `返答 9 ${SENTINEL}`,
      "もう一つ",
      "足しました。",
    ]);
    expect(newer.body.hasAfter).toBe(false);

    await env.sync();
    // AI の文は保存しない（指示の 1 行目は ADR 0018 の保存の範囲なので番兵を入れていない）
    dbHasNot(SENTINEL);
    // ログに文を出さない
    expect(JSON.stringify(log.lines)).not.toContain(SENTINEL);
    expect(JSON.stringify(log.lines)).not.toContain("指示 ");
  });

  test("伏せ字と 8,000 字の上限は拡張と同じ", async () => {
    const { get, tr, idOf } = setup();
    tr.human(T0, { text: `鍵は ${FAKE_KEY}` });
    tr.assistantEnd(T0 + MIN, "長".repeat(9000));
    env.clock.set(T0 + 5 * MIN);
    await env.sync();
    const r = await get(idOf());
    const [u, a] = r.body.entries ?? [];
    expect(u?.masked).toBe(true);
    expect(u?.text).toContain(MASK);
    expect(JSON.stringify(r.body)).not.toContain(FAKE_KEY);
    expect(a?.truncated).toBe(true);
    expect(a?.text?.length).toBe(8000);
    dbHasNot(FAKE_KEY);
  });

  test("読めないとき: off（設定がオフ。読まない）・gone・bad_cursor・知らない項目は 404・問い合わせの形が違えば 400", async () => {
    const { get, tr, idOf } = setup();
    tr.human(T0, { text: "直して" });
    tr.assistantEnd(T0 + MIN, "直しました。");
    env.clock.set(T0 + 5 * MIN);
    await env.sync();
    const id = idOf();
    putSetting(env.mutate, "turn.show_detail", false);
    expect((await get(id)).body).toEqual({ workItemId: id, state: "off", readAt: T0 + 5 * MIN });
    putSetting(env.mutate, "turn.show_detail", true);
    expect((await get(id, { before: "zz" })).body.state).toBe("bad_cursor");
    expect((await get(id, { before: "0.other", after: "0.other" })).body.state).toBe("bad_cursor");
    const nf = await get("no-such-item");
    expect(nf.status).toBe(404);
    for (const q of [{ limit: "x" }, { limit: "1000" }, { other: "1" }, { before: "" }]) {
      const bad = await get(id, q);
      expect(bad.status).toBe(400);
    }
    // 範囲の外の件数は 1〜50 に収める
    expect((await get(id, { limit: "0" })).body.entries?.length).toBe(1);
    rmSync(tr.path);
    const gone = await get(id);
    expect(gone.status).toBe(200);
    expect(gone.body.state).toBe("gone");
  });

  test("Codex は unsupported（最後の返答は今までどおり読める）", async () => {
    const { get } = setup();
    const c = codexRollout(join(env.home, ".codex"), {
      sid: "cccccccc-0000-4000-8000-000000000002",
      cwd: "/w/app",
      at: T0,
    });
    c.turn(T0 + MIN, T0 + 2 * MIN, "Here are the changes.");
    env.clock.set(T0 + 10 * MIN);
    await env.sync();
    const id = env.sqlite.query<{ id: string }, []>("SELECT id FROM work_item").get()?.id ?? "";
    expect((await get(id)).body.state).toBe("unsupported");
  });

  test("認証が無ければ読まない（ほかの画面用の口と同じ）", async () => {
    const { tr, idOf } = setup();
    tr.human(T0, { text: SENTINEL });
    env.clock.set(T0 + 5 * MIN);
    await env.sync();
    const app = createApp({
      token: TOKEN,
      port: 7317,
      hub: env.hub,
      health: () => ({}) as never,
      admin: { backup: () => ({ date: "", path: "" }) },
      ai: () => env.ai.deps,
    });
    const r = await app.request(`http://${HOST}/api/work-items/${idOf()}/transcript`, {
      headers: { host: HOST },
    });
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain(SENTINEL);
  });
});
