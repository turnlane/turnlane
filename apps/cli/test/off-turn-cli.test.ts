/**
 * 自分の番に無い your_turn・needs_input（ADR 0028 の offTurn）を、CLI の turnlane ai と MCP の get_ai_work が画面と同じ判定で
 * 出す。デーモンが付ける offTurn（apps/daemon/test/off-turn.test.ts で確かめる）を、偽の GET /api/work-items で渡して読む
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { resolvePaths } from "@turnlane/core";
import type { AiDaysView, AiItem } from "@turnlane/daemon";
import { aiCommand } from "../src/commands/ai.ts";
import { handleMessage } from "../src/commands/mcp.ts";
import type { CliEnv } from "../src/env.ts";
import { setLang } from "../src/lang.ts";
import { FakeLaunchctl } from "../src/launchctl.ts";

let home: string;
let server: ReturnType<typeof Bun.serve> | null = null;
let out: string[] = [];

afterEach(() => {
  server?.stop(true);
  server = null;
  setLang("en");
  rmSync(home, { recursive: true, force: true });
});

const base: Omit<AiItem, "id" | "title" | "status" | "reason"> = {
  titleSource: null,
  estimated: false,
  tools: ["claude_code"],
  repoRoot: "/w/app",
  scratch: false,
  branch: "feat/x",
  prRef: null,
  aiMs: 10 * 60_000,
  turns: 1,
  idleMs: 0,
  carriedFrom: null,
};

/** デーモンの並び（自分の番に有るもの → 対応済みは完了と同じ並び） */
const ITEMS: AiItem[] = [
  // 自分の番に有る許可待ち
  { ...base, id: "w1", title: "queued", status: "needs_input", reason: "hook:permission_request" },
  // 今の待ちのタスクが作られていない許可待ち（プログラム経由など）: 状態のまま
  {
    ...base,
    id: "w2",
    title: "untasked",
    status: "needs_input",
    reason: "hook:permission_request",
  },
  // 猶予中の問い
  { ...base, id: "w3", title: "grace", status: "your_turn", reason: "question", offTurn: "grace" },
  // PR の確認（自分の番に無い）
  { ...base, id: "w4", title: "pr", status: "your_turn", reason: "pr_open", offTurn: "ai_done" },
  // 今の待ちのタスクを人が閉じた
  {
    ...base,
    id: "w5",
    title: "handled",
    status: "needs_input",
    reason: "hook:permission_request",
    offTurn: "handled",
  },
  { ...base, id: "w6", title: "done", status: "done", reason: "ended" },
  // 利用上限で止まった（画面は「利用上限」）
  { ...base, id: "w7", title: "limit", status: "done", reason: "rate_limit" },
];

function setup(): CliEnv {
  home = mkdtempSync(join(tmpdir(), "turnlane-cli-offturn-"));
  const paths0 = resolvePaths({ HOME: home }, home);
  mkdirSync(dirname(paths0.tokenPath), { recursive: true });
  writeFileSync(paths0.tokenPath, "a".repeat(64));
  const view: AiDaysView = {
    today: "2026-10-02",
    days: [{ date: "2026-10-02", aiMs: 0, idleMs: 0, expired: 0, idleByRepo: [], items: ITEMS }],
  };
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/api/health") return Response.json({ ok: true });
      if (u.pathname === "/api/work-items") return Response.json(view);
      if (u.pathname === "/api/inbox") return Response.json({ today: "2026-10-02", tasks: [] });
      return Response.json({ error: "not_found" }, { status: 404 });
    },
  });
  out = [];
  return {
    paths: { ...paths0, port: server.port as number },
    launchctl: new FakeLaunchctl(() => "x"),
    out: (s) => out.push(s),
    err: (s) => out.push(`ERR ${s}`),
    execPath: "/usr/local/bin/bun",
    vars: { HOME: home },
  };
}

describe("turnlane ai: 画面と同じ言葉", () => {
  test("日本語: 対応済み・AI 完了。猶予中とタスクの無い待ちは状態のまま", async () => {
    const env = setup();
    setLang("ja");
    expect(await aiCommand(env, { json: false })).toBe(0);
    const row = (title: string) => out.find((l) => l.includes(` ${title} `))?.trim();
    expect(row("queued")).toStartWith("ブロック中");
    expect(row("untasked")).toStartWith("ブロック中");
    expect(row("grace")).toStartWith("自分の番");
    expect(row("pr")).toStartWith("AI 完了");
    expect(row("handled")).toStartWith("対応済み");
    expect(row("done")).toStartWith("完了");
    expect(row("limit")).toStartWith("利用上限");
    // 並びはデーモンの並び（対応済みは完了の側。daemon のテストで確かめる）のまま
    const titles = ["queued", "untasked", "grace", "pr", "handled", "done", "limit"];
    const order = out
      .filter((l) => l.startsWith("  "))
      .map((l) => titles.find((t) => l.includes(` ${t} `)));
    expect(order).toEqual(titles);
  });

  test("英語: Handled・AI done・Usage limit（画面の英語と同じ）", async () => {
    const env = setup();
    expect(await aiCommand(env, { json: false })).toBe(0);
    const row = (title: string) => out.find((l) => l.includes(` ${title} `))?.trim();
    expect(row("handled")).toStartWith("Handled");
    expect(row("pr")).toStartWith("AI done");
    expect(row("queued")).toStartWith("BLOCKED");
    expect(row("limit")).toStartWith("Usage limit");
  });

  test("--json は MCP と同じ: 自分の番に無いものは done と理由。offTurn は残す", async () => {
    const env = setup();
    expect(await aiCommand(env, { json: true })).toBe(0);
    const v = JSON.parse(out[0] as string) as AiDaysView;
    const s = Object.fromEntries(
      (v.days[0]?.items ?? []).map((x) => [x.title, [x.status, x.reason, x.offTurn ?? null]]),
    );
    expect(s).toEqual({
      queued: ["needs_input", "hook:permission_request", null],
      untasked: ["needs_input", "hook:permission_request", null],
      grace: ["done", "grace", "grace"],
      pr: ["done", "pr_open", "ai_done"],
      handled: ["done", "handled", "handled"],
      done: ["done", "ended", null],
      limit: ["done", "rate_limit", null],
    });
  });
});

describe("MCP get_ai_work", () => {
  test("自分の番に無いものは your_turn・needs_input と読めない（done と理由）。ほかは今までの形", async () => {
    const env = setup();
    const state = { ctx: { paths: env.paths, client: "claude-code", cwd: "/w/app" } };
    const r = (await handleMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_ai_work", arguments: { date: "2026-10-02" } },
      },
      state,
    )) as { result: { isError?: boolean; structuredContent?: { items: unknown[] } } };
    expect(r.result.isError).toBeUndefined();
    expect(r.result.structuredContent?.items).toEqual([
      { title: "queued", status: "needs_input", ai_min: 10 },
      { title: "untasked", status: "needs_input", ai_min: 10 },
      { title: "grace", status: "done", reason: "grace", ai_min: 10 },
      { title: "pr", status: "done", reason: "pr_open", ai_min: 10 },
      { title: "handled", status: "done", reason: "handled", ai_min: 10 },
      { title: "done", status: "done", ai_min: 10 },
      // 利用上限で止まったものは状態は done のまま、理由 rate_limit（CLI の --json と同じ値）
      { title: "limit", status: "done", reason: "rate_limit", ai_min: 10 },
    ]);
  });

  test("説明文に値の意味と件数の読み方がある", async () => {
    const r = (await handleMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      {
        ctx: {
          paths: resolvePaths({ HOME: "/nonexistent" }, "/nonexistent"),
          client: "x",
          cwd: "/",
        },
      },
    )) as { result: { tools: { name: string; description: string }[] } };
    const d = r.result.tools.find((t) => t.name === "get_ai_work")?.description ?? "";
    expect(d).toContain("handled");
    expect(d).toContain("grace");
    expect(d).toContain("list_your_turn");
    expect(d).toContain("rate_limit");
    home = mkdtempSync(join(tmpdir(), "turnlane-cli-offturn-"));
  });
});
