/**
 * 拡張の部品のうち、記録を範囲で読む・次の指示・答える（ADR 0024）の結合テスト。HTTP の API と同じ結果になること、
 * 送る前の確かめが落ちたら端末を探しも送りもしないこと、読んだ文が DB に残らないことを確かめる。
 * OS は偽物（起動した引数を記録する）。本文はすべて合成のダミー
 */
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { putSetting } from "@turnlane/core";
import type { TranscriptPage } from "@turnlane/core/api";
import { MASK } from "@turnlane/core/web";
import { extSessionAccess } from "../src/ext/sessions.ts";
import { createApp } from "../src/http/app.ts";
import { LIST_CLIENTS_FORMAT, LIST_PANES_FORMAT } from "../src/open/locate.ts";
import { type AiEnv, makeAiEnv } from "./helpers/env.ts";
import { type ClaudeWriter, claudeTranscript, codexRollout } from "./helpers/transcript.ts";

const TOKEN = "e".repeat(64);
const HOST = "127.0.0.1:7317";
const MIN = 60_000;
const T0 = Date.UTC(2026, 9, 2, 0, 0);
const TMUX = "/opt/homebrew/bin/tmux";
const SENTINEL = "SENTINEL_EXTSESSION_51b7";
/** 合成の鍵（本物ではない） */
const FAKE_KEY = `sk-proj${"Qq7Ww6Ee".repeat(4)}`;
const SID = "bbbbbbbb-0000-4000-8000-000000000001";

let env: AiEnv;
afterEach(async () => {
  await env?.cleanup();
});

const ps = (pid: number) => `/bin/ps -o ppid=,tty=,comm= -p ${pid}`;

type Turn = "ended" | "running" | "question";
type Proc = "alive" | "gone";

/** 最後のターンの形・プロセス・端末のタブ（tmux）を作る。HTTP の口と拡張の部品の両方を返す */
async function setup(o: { turn?: Turn; proc?: Proc } = {}) {
  const turn = o.turn ?? "ended";
  const proc = o.proc ?? "alive";
  env = makeAiEnv({ now: T0 });
  putSetting(env.mutate, "ui.language", "ja");
  env.git.repos.set("/w/app", "/w/app");
  env.git.defaults.set("/w/app", "main");
  env.open.dirs.add("/w/app");
  env.open.files.add("/Applications/Ghostty.app");
  const app = createApp({
    token: TOKEN,
    port: 7317,
    hub: env.hub,
    health: () => ({}) as never,
    admin: { backup: () => ({ date: "", path: "" }) },
    ai: () => env.ai.deps,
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
  const tr = claudeTranscript(join(env.home, ".claude"), {
    sid: SID,
    cwd: "/w/app",
    branch: "feat/ext",
  });
  tr.human(T0, { text: `列の幅を直して ${SENTINEL}` });
  if (turn === "ended") tr.assistantEnd(T0 + MIN, `直しました。${SENTINEL}`);
  else if (turn === "question")
    tr.assistantEnd(T0 + MIN, `右の列はどうしますか？\n1. 同じ幅にする\n2. そのまま`);
  else {
    tr.assistantText(T0 + MIN - 1000, "テストを走らせます。");
    tr.toolUse(T0 + MIN, "Bash", { command: `bun test ${SENTINEL}` });
  }
  const now = T0 + 20 * MIN;
  env.clock.set(now);
  await env.sync();
  env.sqlite.run(
    "UPDATE ai_session SET live_status = ?, live_pid = 4242, live_checked_at = ?",
    proc === "gone" ? ["gone", now] : [turn === "running" ? "busy" : "idle", now],
  );
  env.open.outputs.set(ps(4242), "4000 ttys007 claude");
  env.open.outputs.set(ps(4000), `3900 ttys007 ${TMUX}`);
  env.open.outputs.set(`/bin/ps -o args= -p 4000`, "tmux -L work new-session");
  env.open.outputs.set(
    [TMUX, "-u", "-L", "work", "list-panes", "-a", "-F", LIST_PANES_FORMAT].join(" "),
    "/dev/ttys007\t%3\tmain\t1\t0\n",
  );
  env.open.outputs.set(
    [TMUX, "-u", "-L", "work", "list-clients", "-F", LIST_CLIENTS_FORMAT].join(" "),
    "/dev/ttys002\t5000\tmain\t100\n",
  );
  env.open.outputs.set(ps(5000), "4900 ttys002 tmux");
  env.open.outputs.set(ps(4900), "1 ?? /Applications/Ghostty.app/Contents/MacOS/ghostty");
  // 端末を探しに行ったか（ps・tmux の呼び出し）を数える
  const captures: string[] = [];
  const capture = env.open.capture.bind(env.open);
  env.open.capture = async (argv) => {
    captures.push(argv.join(" "));
    return capture(argv);
  };
  const wi =
    env.sqlite.query<{ id: string }, []>("SELECT id FROM work_item WHERE deleted_at IS NULL").get()
      ?.id ?? "none";
  const ext = extSessionAccess({
    sqlite: env.sqlite,
    db: env.mutate.db,
    now: () => env.clock.now(),
    ai: env.ai,
  });
  return { call, tr, wi, captures, ext };
}

/** 端末に Enter が届いたら、Claude が自分の指示を記録に書いた形にする（確かめが 3 秒待たずに済む） */
function claudeReactsTo(tr: ClaudeWriter) {
  const run = env.open.run.bind(env.open);
  env.open.run = async (argv, opts) => {
    const ok = await run(argv, opts);
    if (argv.at(-1) === "Enter") tr.human(T0 + 21 * MIN, { text: "(next)" });
    return ok;
  };
}

/** DB のすべての表に needle が無い */
function dbHasNot(needle: string): void {
  for (const t of env.sqlite
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .all())
    expect(JSON.stringify(env.sqlite.query(`SELECT * FROM "${t.name}"`).all())).not.toContain(
      needle,
    );
}

const page = (r: { ok: true; value: TranscriptPage } | { ok: false }): TranscriptPage => {
  if (!r.ok) throw new Error("not ok");
  return r.value;
};

describe("ai.transcript（記録を範囲で読む）", () => {
  test("人の指示と AI の文を古い順に。ツールは名前だけ。伏せ字。カーソルの前後。読んだ文は DB に残らない", async () => {
    const { tr, wi, ext } = await setup();
    tr.human(T0 + 2 * MIN, { text: `鍵を設定して ${FAKE_KEY}` });
    tr.assistantText(T0 + 2 * MIN + 500, "設定を読みます。");
    tr.toolUse(T0 + 2 * MIN + 600, "Read", { file_path: `/w/app/${SENTINEL}.env` });
    tr.toolResult(T0 + 2 * MIN + 700, "tu-x");
    tr.assistantEnd(T0 + 3 * MIN, `設定しました。export OPENAI_API_KEY=${FAKE_KEY}`);
    const p = page(ext.transcript(wi));
    expect(p.state).toBe("ok");
    expect(p.readAt).toBe(env.clock.now());
    expect(p.entries?.map((e) => [e.role, e.text?.slice(0, 6) ?? null, e.tools])).toEqual([
      ["user", "列の幅を直し", []],
      ["assistant", "直しました。", []],
      ["user", "鍵を設定して", []],
      ["assistant", "設定を読みま", ["Read"]],
      ["assistant", "設定しました", []],
    ]);
    expect(p.entries?.[3]?.toolCount).toBe(1);
    expect(p.entries?.[0]?.at).toBe(T0);
    const out = JSON.stringify(p);
    expect(out).not.toContain(FAKE_KEY);
    expect(out).toContain(MASK);
    expect(p.entries?.[2]?.masked).toBe(true);
    // ツールの引数は出さない
    expect(out).not.toContain(".env");
    expect(p).toMatchObject({ hasBefore: false, hasAfter: false });

    const tail = page(ext.transcript(wi, { limit: 2 }));
    expect(tail.entries?.map((e) => e.role)).toEqual(["assistant", "assistant"]);
    expect(tail.hasBefore).toBe(true);
    const older = page(ext.transcript(wi, { before: tail.entries?.[0]?.cursor ?? "", limit: 2 }));
    expect(older.entries?.map((e) => e.text?.slice(0, 6))).toEqual([
      "直しました。",
      "鍵を設定して",
    ]);
    expect(older).toMatchObject({ hasBefore: true, hasAfter: true });
    const newer = page(ext.transcript(wi, { after: older.entries?.[1]?.cursor ?? "", limit: 50 }));
    expect(newer.entries?.map((e) => e.cursor)).toEqual(tail.entries?.map((e) => e.cursor));
    expect(newer.hasAfter).toBe(false);
    dbHasNot(SENTINEL);
    dbHasNot(FAKE_KEY);
  });

  test("長い文は 8,000 字で切る（最後の返答の 2,000 字より長い）", async () => {
    const { tr, wi, ext } = await setup();
    tr.human(T0 + 2 * MIN, { text: "長く書いて" });
    tr.assistantEnd(T0 + 3 * MIN, "あ".repeat(9000));
    const last = page(ext.transcript(wi)).entries?.at(-1);
    expect(last?.truncated).toBe(true);
    expect(last?.text?.length).toBe(8000);
  });

  test("状態: 設定「行に中身を出す」がオフなら off（読まない）、記録が消えたら gone、カーソルが合わなければ bad_cursor、項目が無ければ 404", async () => {
    const { tr, wi, ext } = await setup();
    const p = page(ext.transcript(wi));
    putSetting(env.mutate, "turn.show_detail", false);
    expect(page(ext.transcript(wi))).toEqual({
      workItemId: wi,
      state: "off",
      readAt: env.clock.now(),
    });
    putSetting(env.mutate, "turn.show_detail", true);
    for (const c of ["", "zz", "0.other-session", `${"9".repeat(20)}.x`])
      expect(page(ext.transcript(wi, { before: c })).state).toBe("bad_cursor");
    // 行の始まりでない位置
    const first = p.entries?.[1]?.cursor ?? "";
    const shifted = `${(Number.parseInt(first.split(".")[0] ?? "", 36) + 1).toString(36)}.${first.split(".").slice(1).join(".")}`;
    expect(page(ext.transcript(wi, { after: shifted })).state).toBe("bad_cursor");
    expect(page(ext.transcript(wi, { before: first, after: first })).state).toBe("bad_cursor");
    expect(ext.transcript("no-such-item")).toEqual({ ok: false, status: 404, error: "not_found" });
    rmSync(tr.path);
    expect(page(ext.transcript(wi)).state).toBe("gone");
  });

  test("Codex は unsupported", async () => {
    env = makeAiEnv({ now: T0 });
    env.git.repos.set("/w/app", "/w/app");
    const c = codexRollout(join(env.home, ".codex"), { sid: SID, cwd: "/w/app", at: T0 });
    c.turn(T0 + MIN, T0 + 2 * MIN, "Here are the changes.");
    env.clock.set(T0 + 10 * MIN);
    await env.sync();
    const wi = env.sqlite.query<{ id: string }, []>("SELECT id FROM work_item").get()?.id ?? "";
    const ext = extSessionAccess({
      sqlite: env.sqlite,
      db: env.mutate.db,
      now: () => env.clock.now(),
      ai: env.ai,
    });
    expect(page(ext.transcript(wi)).state).toBe("unsupported");
  });
});

describe("ai.instructCheck・ai.instruct（次の指示）は HTTP と同じ", () => {
  test("送れる: 判定は last-reply の instruct と同じ。送ると文と Enter（HTTP と同じ結果の形）", async () => {
    const { call, wi, ext, tr } = await setup();
    const lr = await call<{ instruct: unknown }>("GET", `/api/work-items/${wi}/last-reply`);
    expect(await ext.instructCheck(wi)).toEqual({ ok: true, value: lr.body.instruct as never });
    claudeReactsTo(tr);
    const r = await ext.instruct(wi, { text: "右の列も同じ幅に。" });
    expect(r).toMatchObject({
      ok: true,
      value: {
        delivered: true,
        confirmed: true,
        via: "tmux",
        message: "送りました · Ghostty · main:1.0",
      },
    });
    expect(env.open.runs).toEqual([
      [TMUX, "-u", "-L", "work", "send-keys", "-t", "%3", "-l", "--", "右の列も同じ幅に。"],
      [TMUX, "-u", "-L", "work", "send-keys", "-t", "%3", "Enter"],
    ]);
  });

  test.each([
    [{ turn: "running" }, "turn_in_progress"],
    [{ turn: "question" }, "wait_open"],
  ] as const)("%o: HTTP と同じ 409 %s で送らない", async (o, reason) => {
    const { call, wi, ext } = await setup(o);
    const http = await call<{ error: string }>("POST", `/api/work-items/${wi}/instruct`, {
      text: "次",
    });
    expect(http).toEqual({ status: 409, body: { error: reason } });
    expect(await ext.instruct(wi, { text: "次" })).toEqual({
      ok: false,
      status: 409,
      error: reason,
    });
    expect(await ext.instructCheck(wi)).toMatchObject({ ok: true, value: { ok: false, reason } });
    expect(env.open.runs.some((x) => x.includes("send-keys"))).toBe(false);
  });

  test("プロセスが終わっている: 送らず、端末を探しにも行かない（ps・tmux を 1 度も呼ばない）", async () => {
    for (const turn of ["ended", "running", "question"] as const) {
      const { wi, ext, captures } = await setup({ turn, proc: "gone" });
      expect(await ext.instructCheck(wi)).toEqual({
        ok: true,
        value: { ok: false, reason: "session_ended", terminal: null },
      });
      expect(await ext.instruct(wi, { text: "次はこれ" })).toEqual({
        ok: false,
        status: 409,
        error: "session_ended",
      });
      expect(env.open.runs).toEqual([]);
      expect(captures).toEqual([]);
      await env.cleanup();
    }
  });

  test("入力の検証は HTTP と同じ 400 invalid_input。項目が無ければ 404。取り込みが無ければ 409", async () => {
    const { call, wi, ext } = await setup();
    for (const body of [{ text: "" }, { text: "x", allow: true }, { text: "x".repeat(4001) }, {}]) {
      expect((await call("POST", `/api/work-items/${wi}/instruct`, body)).status).toBe(400);
      expect(await ext.instruct(wi, body as never)).toEqual({
        ok: false,
        status: 400,
        error: "invalid_input",
      });
    }
    expect(env.open.runs).toEqual([]);
    expect(await ext.instructCheck("no-such-item")).toEqual({
      ok: false,
      status: 404,
      error: "not_found",
    });
    expect(await ext.instruct("no-such-item", { text: "x" })).toEqual({
      ok: false,
      status: 404,
      error: "not_found",
    });
    const none = extSessionAccess({
      sqlite: env.sqlite,
      db: env.mutate.db,
      now: () => env.clock.now(),
      ai: null,
    });
    expect(await none.instruct(wi, { text: "x" })).toEqual({
      ok: false,
      status: 409,
      error: "ingestion is not running",
    });
  });
});

describe("ai.wait・ai.answer（答える）は HTTP と同じ", () => {
  test("待ちの中身は GET /wait と同じ。答えは HTTP と同じ形で届く", async () => {
    const { call, wi, ext, tr } = await setup({ turn: "question" });
    const http = await call("GET", `/api/work-items/${wi}/wait`);
    expect(http.status).toBe(200);
    expect(await ext.wait(wi)).toEqual({ ok: true, value: http.body as never });
    expect(http.body).toMatchObject({ kind: "question", options: [{ n: 1 }, { n: 2 }] });
    claudeReactsTo(tr);
    const r = await ext.answer(wi, { text: "1" });
    expect(r).toMatchObject({ ok: true, value: { delivered: true, confirmed: true, via: "tmux" } });
    expect(env.open.runs).toEqual([
      [TMUX, "-u", "-L", "work", "send-keys", "-t", "%3", "-l", "--", "1"],
      [TMUX, "-u", "-L", "work", "send-keys", "-t", "%3", "Enter"],
    ]);
  });

  test("待ちが閉じていれば HTTP と同じ 409 wait_closed で送らない。許可でない待ちに allow は 400。入力の検証は 400", async () => {
    const closed = await setup({ turn: "ended" });
    const http = await closed.call("POST", `/api/work-items/${closed.wi}/answer`, { text: "1" });
    expect(http).toEqual({ status: 409, body: { error: "wait_closed" } });
    expect(await closed.ext.answer(closed.wi, { text: "1" })).toEqual({
      ok: false,
      status: 409,
      error: "wait_closed",
    });
    expect(env.open.runs).toEqual([]);
    expect(closed.captures).toEqual([]);
    await env.cleanup();

    const q = await setup({ turn: "question" });
    expect((await q.call("POST", `/api/work-items/${q.wi}/answer`, { allow: true })).status).toBe(
      400,
    );
    expect(await q.ext.answer(q.wi, { allow: true })).toEqual({
      ok: false,
      status: 400,
      error: "invalid_input",
    });
    for (const body of [{ text: "" }, { text: "1", allow: true }, { choices: [] }]) {
      expect((await q.call("POST", `/api/work-items/${q.wi}/answer`, body)).status).toBe(400);
      expect(await q.ext.answer(q.wi, body as never)).toEqual({
        ok: false,
        status: 400,
        error: "invalid_input",
      });
    }
    expect(env.open.runs).toEqual([]);
  });

  test("設定「Turnlane から答える」がオフ: HTTP と同じ 409 answer_off", async () => {
    const { call, wi, ext } = await setup({ turn: "question" });
    putSetting(env.mutate, "turn.answer", false);
    expect(await call("POST", `/api/work-items/${wi}/answer`, { text: "1" })).toEqual({
      status: 409,
      body: { error: "answer_off" },
    });
    expect(await ext.answer(wi, { text: "1" })).toEqual({
      ok: false,
      status: 409,
      error: "answer_off",
    });
    expect(await ext.instruct(wi, { text: "1" })).toEqual({ ok: false, status: 409, error: "off" });
    expect(env.open.runs).toEqual([]);
  });
});
