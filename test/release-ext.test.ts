/**
 * The release build with extensions (ADR 0015, ADR 0030): the build marks itself as a release build, and the
 * `--check-app` script given to `bun run release` runs on the app and stops the release when it fails
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDefines } from "../scripts/build.ts";
import { reuseExtensionsRefusal } from "../scripts/release/reuse.ts";
import { runCheckApp } from "../scripts/release.ts";

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("buildDefines", () => {
  test("a release build embeds __TURNLANE_RELEASE__; other builds do not", () => {
    const base = { version: "0.9.0", commit: "abc1234" };
    expect(buildDefines({ ...base, release: true })).toEqual([
      "--define",
      '__TURNLANE_VERSION__="0.9.0"',
      "--define",
      '__TURNLANE_COMMIT__="abc1234"',
      "--define",
      "__TURNLANE_RELEASE__=true",
    ]);
    expect(buildDefines({ ...base, release: false }).join(" ")).not.toContain(
      "__TURNLANE_RELEASE__",
    );
    // an unreadable commit is left out
    expect(buildDefines({ version: "0.9.0", commit: "", release: false })).toEqual([
      "--define",
      '__TURNLANE_VERSION__="0.9.0"',
    ]);
  });
});

describe("runCheckApp", () => {
  test("runs `bun <script> <app>`: exit 0 passes, anything else is an error", () => {
    dir = mkdtempSync(join(tmpdir(), "turnlane-check-app-"));
    const app = join(dir, "Turnlane.app");
    mkdirSync(app);
    const okScript = join(dir, "ok.ts");
    writeFileSync(
      okScript,
      'const a = process.argv[2] ?? "";\nprocess.exit(a.endsWith("/Turnlane.app") ? 0 : 3);\n',
    );
    expect(runCheckApp(okScript, app)).toBeNull();
    const ngScript = join(dir, "ng.ts");
    writeFileSync(ngScript, 'console.error("missing something");\nprocess.exit(1);\n');
    expect(runCheckApp(ngScript, app)).toBe(`--check-app ${ngScript} failed (exit 1)`);
  });
});

describe("reuseExtensionsRefusal", () => {
  test("a set built with other extensions than --ext is refused, not rebuilt", () => {
    const dir = "/r/dist/release/v0.9.0";
    expect(reuseExtensionsRefusal({ dir, actual: ["one"], want: ["one"] })).toBeNull();
    expect(reuseExtensionsRefusal({ dir, actual: ["b", "a"], want: ["a", "b"] })).toBeNull();
    expect(reuseExtensionsRefusal({ dir, actual: [], want: [] })).toBeNull();
    // unreadable: the app check reports it
    expect(reuseExtensionsRefusal({ dir, actual: null, want: ["one"] })).toBeNull();
    const missingExt = reuseExtensionsRefusal({ dir, actual: ["one"], want: [] });
    expect(missingExt).toContain("was built with extensions (one), but this run has no --ext");
    expect(missingExt).toContain("--rebuild");
    expect(reuseExtensionsRefusal({ dir, actual: [], want: ["one"] })).toContain(
      "was built with extensions (none), but this run has --ext for one",
    );
  });
});
