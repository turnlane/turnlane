/**
 * 配布物にビルドした人のホームのパスを入れない（ADR 0031）: 探す文字列・ファイルの走査・Rust の rustflags・
 * ビルドのスクリプトの引数。パスの実物はテストに書かず、実行時の値と合成の値だけを使う
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPathNeedles,
  buildPathProblems,
  ENCODED_SEP,
  findBuildPaths,
  rustRemapFlags,
} from "../scripts/build-paths.ts";

const ROOT = join(import.meta.dir, "..");
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "turnlane-build-paths-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("buildPathNeedles", () => {
  test("ホーム（os.homedir・$HOME）とリポジトリ。末尾の / を落とし、重複を除く", () => {
    const home = join(dir, "h");
    const n = buildPathNeedles({ home: `${home}/`, envHome: home, root: join(home, "repo") });
    expect(n).toEqual([
      { label: "the home folder", value: home },
      { label: "the repository folder", value: join(home, "repo") },
    ]);
  });

  test("短すぎる文字列（/ など）は探さない", () => {
    const n = buildPathNeedles({ home: "/", envHome: undefined, root: "/x" });
    expect(n).toEqual([]);
  });

  test("既定は実行時のホームを含む", () => {
    expect(buildPathNeedles().map((x) => x.value)).toContain(homedir().replace(/\/+$/, ""));
  });
});

describe("findBuildPaths", () => {
  test("全ファイルを数え、同じ名前の文字列は 1 行にまとめる。symlink はたどらない", () => {
    const app = join(dir, "A.app");
    const home = join(dir, "someone");
    mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
    mkdirSync(join(app, "Contents/Resources"), { recursive: true });
    writeFileSync(
      join(app, "Contents/MacOS/bin"),
      Buffer.concat([
        Buffer.from([0, 1, 2]),
        Buffer.from(`${home}/.cargo/a.rs\0${home}/.cargo/b.rs\0`),
      ]),
    );
    writeFileSync(join(app, "Contents/Resources/clean.txt"), "/cargo/registry/src/a.rs");
    writeFileSync(join(dir, "outside.txt"), home);
    symlinkSync(join(dir, "outside.txt"), join(app, "Contents/Resources/link"));
    const needles = [
      { label: "the home folder", value: home },
      { label: "the home folder", value: join(dir, "nobody") },
    ];
    expect(findBuildPaths(app, needles)).toEqual([
      { file: "Contents/MacOS/bin", label: "the home folder", count: 2 },
    ]);
    const p = buildPathProblems(app, needles);
    expect(p).toEqual(["build path in Contents/MacOS/bin: the home folder (2 times)"]);
    // 問題の行にパスの実物を出さない
    expect(p.join("\n")).not.toContain(home);
  });

  test("入っていなければ空", () => {
    const app = join(dir, "B.app");
    mkdirSync(join(app, "Contents"), { recursive: true });
    writeFileSync(join(app, "Contents/Info.plist"), "<plist/>");
    expect(buildPathProblems(app, buildPathNeedles())).toEqual([]);
  });

  test("check の CLI: 実行時のホームが入っていれば exit 1、無ければ 0", () => {
    const app = join(dir, "C.app");
    mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
    const exe = join(app, "Contents/MacOS/x");
    writeFileSync(exe, `${homedir()}/.cargo/registry/src/x.rs`);
    const run = () =>
      Bun.spawnSync([process.execPath, join(ROOT, "scripts/build-paths.ts"), "check", app], {
        stdout: "pipe",
        stderr: "pipe",
      });
    const bad = run();
    expect(bad.exitCode).toBe(1);
    expect(bad.stdout.toString()).toContain("build path in Contents/MacOS/x: the home folder");
    writeFileSync(exe, "/cargo/registry/src/x.rs");
    expect(run().exitCode).toBe(0);
  });
});

describe("rustRemapFlags", () => {
  test("広い（ホーム）→ 狭い（cargo・sysroot・リポジトリ）の順（rustc は後のものを優先する）", () => {
    const home = join(dir, "h");
    const f = rustRemapFlags({
      home,
      cargoHome: join(home, ".cargo/"),
      sysroot: join(home, ".rustup/toolchains/t"),
      root: join(home, "src/turnlane"),
    });
    expect(f).toEqual([
      `--remap-path-prefix=${home}=~`,
      `--remap-path-prefix=${join(home, ".cargo")}=/cargo`,
      `--remap-path-prefix=${join(home, ".rustup/toolchains/t")}=/rustc-sysroot`,
      `--remap-path-prefix=${join(home, "src/turnlane")}=/turnlane`,
    ]);
    expect(rustRemapFlags({ home: "/", cargoHome: "/c", sysroot: null, root: "/r" })).toEqual([]);
  });

  test("rustflags の CLI は 0x1f 区切りで、実行時のホームとリポジトリを置き換える", () => {
    const p = Bun.spawnSync([process.execPath, join(ROOT, "scripts/build-paths.ts"), "rustflags"], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: "", RUSTFLAGS: "-Cfoo=1" },
    });
    expect(p.exitCode).toBe(0);
    const flags = p.stdout.toString().split(ENCODED_SEP);
    expect(flags[0]).toBe("-Cfoo=1");
    expect(flags).toContain(`--remap-path-prefix=${homedir().replace(/\/+$/, "")}=~`);
    expect(flags.at(-1)).toBe(`--remap-path-prefix=${ROOT}=/turnlane`);
  });
});

describe("ビルドのスクリプト", () => {
  test("シェル（Rust）の build.sh は rustflags を CARGO_ENCODED_RUSTFLAGS に入れる", () => {
    const sh = readFileSync(join(ROOT, "apps/desktop/scripts/build.sh"), "utf8");
    expect(sh).toMatch(
      /CARGO_ENCODED_RUSTFLAGS="\$\(cd .* bun scripts\/build-paths\.ts rustflags\)"/,
    );
    expect(sh).toContain("export CARGO_ENCODED_RUSTFLAGS");
  });

  test("カレンダーヘルパ（Swift）はデバッグの記号を入れず、ソースの場所を相対にする", () => {
    const sh = readFileSync(join(ROOT, "native/calendar-helper/scripts/build-app.sh"), "utf8");
    expect(sh).toContain("-Xlinker -S");
    expect(sh).toMatch(/-Xswiftc -file-prefix-map -Xswiftc "\$\{HERE\}=\."/);
  });
});
