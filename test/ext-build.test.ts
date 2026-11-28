/** build.ts --ext（ADR 0015）: extension.json の読み込みと、組み込む一覧のモジュール */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { USAGE } from "../scripts/build-app.ts";
import {
  daemonListSource,
  extArgs,
  extNoticeSet,
  mergeUsage,
  noticeSets,
  noticesSource,
  readExtManifest,
  readExtManifests,
  webListSource,
} from "../scripts/ext-manifest.ts";

const FIXTURE = resolve(import.meta.dir, "ext-fixture");

describe("拡張の組み込み", () => {
  test("指定なし（公開のビルド）: デーモンの一覧は空、Web は空の実装のまま", () => {
    expect(daemonListSource([])).toContain(
      "export const extensions: DaemonExtensionFactory[] = [];",
    );
    expect(webListSource([])).toBeNull();
  });

  test("テスト用の拡張: 両方の入口を絶対パスで import する", () => {
    const m = readExtManifest(FIXTURE);
    expect(m.id).toBe("test");
    expect(m.daemon).toBe(resolve(import.meta.dir, "../apps/daemon/test/ext-fixture/daemon.ts"));
    const d = daemonListSource([m]);
    expect(d).toContain(`import ext0 from ${JSON.stringify(m.daemon)};`);
    expect(d).toContain("= [ext0];");
    expect(webListSource([m])).toContain(`import ext0 from ${JSON.stringify(m.web)};`);
  });

  test("--ext を繰り返せる。id の重複・壊れた extension.json は失敗", () => {
    expect(extArgs(["--skip-web", "--ext", "a", "--out", "o", "--ext", "b"])).toEqual(["a", "b"]);
    expect(() => readExtManifests([FIXTURE, FIXTURE])).toThrow(/duplicate/);
    const dir = mkdtempSync(join(tmpdir(), "turnlane-extm-"));
    try {
      expect(() => readExtManifest(dir)).toThrow(/extension.json/);
      writeFileSync(join(dir, "extension.json"), JSON.stringify({ id: "x1", daemon: "/abs.ts" }));
      expect(() => readExtManifest(dir)).toThrow(/relative/);
      writeFileSync(join(dir, "extension.json"), JSON.stringify({ id: "Bad" }));
      expect(() => readExtManifest(dir)).toThrow(/invalid id/);
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "d.ts"), "export default () => ({});\n");
      writeFileSync(join(dir, "extension.json"), JSON.stringify({ id: "x1", daemon: "src/d.ts" }));
      expect(readExtManifest(dir)).toMatchObject({ id: "x1", web: null });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("usage: NS…UsageDescription の説明を Info.plist 用に集める。本体のキー・形の違うキー・食い違いは断る", () => {
    const dir = mkdtempSync(join(tmpdir(), "turnlane-extu-"));
    const write = (usage: unknown, id = "x1") =>
      writeFileSync(join(dir, "extension.json"), JSON.stringify({ id, usage }));
    try {
      expect(readExtManifest(FIXTURE).usage).toEqual({});
      write({ NSLocalNetworkUsageDescription: "Checks an address you enter." });
      const m = readExtManifest(dir);
      expect(m.usage).toEqual({ NSLocalNetworkUsageDescription: "Checks an address you enter." });
      expect(mergeUsage([m], Object.keys(USAGE))).toEqual(m.usage);
      expect(mergeUsage([m, { ...m, id: "x2" }], [])).toEqual(m.usage);
      expect(() =>
        mergeUsage(
          [m, { ...m, id: "x2", usage: { NSLocalNetworkUsageDescription: "Other." } }],
          [],
        ),
      ).toThrow(/differs/);
      write({ NSCalendarsFullAccessUsageDescription: "Mine." });
      expect(() => mergeUsage([readExtManifest(dir)], Object.keys(USAGE))).toThrow(
        /set by the app/,
      );
      write({ CFBundleName: "x" });
      expect(() => readExtManifest(dir)).toThrow(/UsageDescription/);
      write({ NSLocalNetworkUsageDescription: "" });
      expect(() => readExtManifest(dir)).toThrow(/non-empty/);
      write(["x"]);
      expect(() => readExtManifest(dir)).toThrow(/object/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("notices: 拡張のライセンスの文と第三者の部品の表記を、本体の分の後に並べる", () => {
    const m = readExtManifest(FIXTURE);
    expect(m.notices).toEqual({
      name: "Test extension",
      license: join(FIXTURE, "LICENSE.txt"),
      thirdParty: join(FIXTURE, "THIRD_PARTY_NOTICES.md"),
    });
    const set = extNoticeSet(m);
    expect(set).toMatchObject({ id: "test", ext: true, name: "Test extension" });
    expect(set?.license).toStartWith("Test extension license");
    expect(set?.thirdParty).toContain("example-package");
    const root = resolve(import.meta.dir, "..");
    const sets = noticeSets([m], root);
    expect(sets.map((x) => [x.id, x.ext])).toEqual([
      ["turnlane", false],
      ["test", true],
    ]);
    expect(sets[0]?.license).toContain("MIT License");
    expect(sets[0]?.thirdParty).toContain("# Third-party notices");
    // 拡張なし（公開のビルド）は本体の分だけ
    expect(noticeSets([], root).map((x) => x.id)).toEqual(["turnlane"]);
    // notices の無い拡張は一覧に出ない
    expect(noticeSets([{ ...m, notices: null }], root).map((x) => x.id)).toEqual(["turnlane"]);
    const src = noticesSource(sets);
    expect(src).toContain("export const notices: NoticeSet[] = [");
    expect(src).toContain('"name":"Test extension"');
  });

  test("notices: 名前と license は必須、パスは相対で、ファイルがあること。thirdParty は省ける", () => {
    const dir = mkdtempSync(join(tmpdir(), "turnlane-extn-"));
    const write = (notices: unknown) =>
      writeFileSync(join(dir, "extension.json"), JSON.stringify({ id: "x1", notices }));
    try {
      writeFileSync(join(dir, "EULA.md"), "Terms\n");
      write({ name: "X", license: "EULA.md" });
      expect(readExtManifest(dir).notices).toEqual({
        name: "X",
        license: join(dir, "EULA.md"),
        thirdParty: null,
      });
      expect(extNoticeSet(readExtManifest(dir))?.thirdParty).toBeNull();
      write({ license: "EULA.md" });
      expect(() => readExtManifest(dir)).toThrow(/notices.name/);
      write({ name: "X" });
      expect(() => readExtManifest(dir)).toThrow(/notices.license is required/);
      write({ name: "X", license: "/etc/hosts" });
      expect(() => readExtManifest(dir)).toThrow(/relative/);
      write({ name: "X", license: "EULA.md", thirdParty: "NOPE.md" });
      expect(() => readExtManifest(dir)).toThrow(/not found/);
      write("x");
      expect(() => readExtManifest(dir)).toThrow(/object/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
