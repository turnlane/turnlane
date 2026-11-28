/** turnlane licenses（ADR 0015 の決定 2）。一時 HOME でデーモンを起動して通す */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nullLogger } from "@turnlane/collectors";
import { FakeClock, resolvePaths } from "@turnlane/core";
import type { NoticeSet, NoticesResponse } from "@turnlane/core/api";
import { type RunningDaemon, startDaemon } from "../../daemon/src/main.ts";
import { coreNotice } from "../../daemon/src/notices.ts";
import { licensesCommand } from "../src/commands/licenses.ts";
import type { CliEnv } from "../src/env.ts";
import { setLang } from "../src/lang.ts";
import { FakeLaunchctl } from "../src/launchctl.ts";

let home: string;
let daemon: RunningDaemon | null = null;
let out: string[] = [];

afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  rmSync(home, { recursive: true, force: true });
});

async function setup(notices?: NoticeSet[]): Promise<CliEnv> {
  home = mkdtempSync(join(tmpdir(), "turnlane-cli-licenses-"));
  const paths0 = resolvePaths({ HOME: home }, home);
  out = [];
  daemon = await startDaemon({
    paths: paths0,
    logger: nullLogger,
    port: 0,
    ingest: false,
    clock: new FakeClock(Date.UTC(2026, 9, 2, 9, 0)),
    ...(notices ? { notices } : {}),
  });
  return {
    paths: { ...paths0, port: daemon.port },
    launchctl: new FakeLaunchctl(() => "x"),
    out: (s) => out.push(s),
    err: (s) => out.push(`ERR ${s}`),
    execPath: "/usr/local/bin/bun",
    vars: { HOME: home },
  };
}

describe("turnlane licenses", () => {
  test("ソースから動かすデーモン: 本体の MIT の全文と第三者の部品の表記", async () => {
    setLang("en");
    const env = await setup();
    expect(await licensesCommand(env, { json: false })).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Turnlane (Turnlane itself · MIT License)");
    expect(text).toContain("Permission is hereby granted");
    expect(text).toContain("# Third-party notices");
    expect(text).not.toContain("extension in this build");
  });

  test("拡張を組み込んだデーモン: 本体の後に拡張の表記。--json は API の形", async () => {
    setLang("ja");
    const env = await setup([
      coreNotice("MIT License\n", null),
      { id: "x1", ext: true, name: "X", license: "X terms", thirdParty: "| a | 1 |" },
    ]);
    expect(await licensesCommand(env, { json: false })).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Turnlane (本体 · MIT ライセンス)");
    expect(text).toContain("X (このビルドに入っている拡張 · 本体とは別のライセンス)");
    expect(text.indexOf("MIT License")).toBeLessThan(text.indexOf("X terms"));
    expect(text).toContain("| a | 1 |");
    out = [];
    expect(await licensesCommand(env, { json: true })).toBe(0);
    const body = JSON.parse(out.join("")) as NoticesResponse;
    expect(body.notices.map((n) => n.id)).toEqual(["turnlane", "x1"]);
    setLang("en");
  });

  test("デーモンが動いていなければ 1", async () => {
    setLang("en");
    const env = await setup();
    await daemon?.stop();
    daemon = null;
    expect(await licensesCommand(env, { json: false })).toBe(1);
    expect(out.some((l) => l.startsWith("ERR "))).toBe(true);
  });
});
