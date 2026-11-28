/**
 * 配布物にビルドした人の場所（ホームのパス。ユーザー名を含む）を入れない（ADR 0031）。
 *
 *   bun scripts/build-paths.ts rustflags        # シェル（Rust）の CARGO_ENCODED_RUSTFLAGS（apps/desktop/scripts/build.sh が使う）
 *   bun scripts/build-paths.ts check <app>...   # .app の中の全ファイルを探し、見つかれば一覧を出して exit 1
 *
 * - Rust: panic の場所（ファイル名）に依存の crate（cargo のレジストリ）と標準ライブラリ（rust-src のある sysroot）の
 *   絶対パスが入る。`--remap-path-prefix` で置き換える（cargo の trim-paths は 1.92 ではまだ不安定）
 * - Swift: リンカがデバッグの記号（オブジェクトとソースの絶対パス）を実行ファイルに残す。`-Xlinker -S` で入れない。
 *   `#filePath` 用に `-file-prefix-map` も付ける（native/calendar-helper/scripts/build-app.sh）
 * - 探す文字列は実行時に決める（os.homedir()・$HOME・その実体・リポジトリの場所）。実物をリポジトリに書かない
 */
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

/** 短すぎる文字列（`/` など）は探さない（何にでも当たる） */
const MIN_NEEDLE = 5;

export interface Needle {
  /** 出力に出す名前（パスの実物は出さない） */
  label: string;
  value: string;
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * 探す文字列: ビルドした人のホーム（os.homedir()、$HOME、その実体）とリポジトリの場所。末尾の / は落とし、
 * 重複と短すぎるものは除く
 */
export function buildPathNeedles(
  o: { home?: string; envHome?: string | undefined; root?: string } = {},
): Needle[] {
  const home = o.home ?? homedir();
  const envHome = "envHome" in o ? o.envHome : process.env.HOME;
  const root = o.root ?? ROOT;
  const raw: Needle[] = [
    { label: "the home folder", value: home },
    ...(envHome ? [{ label: "the home folder", value: envHome }] : []),
    { label: "the home folder", value: realOrSelf(home) },
    { label: "the repository folder", value: root },
    { label: "the repository folder", value: realOrSelf(root) },
  ];
  const seen = new Set<string>();
  const out: Needle[] = [];
  for (const n of raw) {
    const value = n.value.replace(/\/+$/, "");
    if (value.length < MIN_NEEDLE || seen.has(value)) continue;
    seen.add(value);
    out.push({ label: n.label, value });
  }
  return out;
}

function count(buf: Buffer, needle: Buffer): number {
  let c = 0;
  for (let i = buf.indexOf(needle); i >= 0; i = buf.indexOf(needle, i + needle.length)) c++;
  return c;
}

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const s = lstatSync(p);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) yield* files(p);
    else if (s.isFile()) yield p;
  }
}

export interface BuildPathHit {
  /** .app からの相対パス */
  file: string;
  label: string;
  count: number;
}

/** .app（かフォルダ）の中の全ファイル（symlink はたどらない）で、探す文字列が何回出るか。0 回のものは返さない */
export function findBuildPaths(dir: string, needles: readonly Needle[]): BuildPathHit[] {
  const bufs = needles.map((n) => ({ label: n.label, buf: Buffer.from(n.value) }));
  const hits: BuildPathHit[] = [];
  for (const f of files(dir)) {
    const data = readFileSync(f);
    // 同じ名前の文字列（ホームとその実体など）は 1 行にまとめる。リポジトリはホームの中にあれば両方に数える
    const byLabel = new Map<string, number>();
    for (const n of bufs) {
      const c = count(data, n.buf);
      if (c > 0) byLabel.set(n.label, (byLabel.get(n.label) ?? 0) + c);
    }
    for (const [label, c] of byLabel) hits.push({ file: relative(dir, f), label, count: c });
  }
  return hits;
}

/** 問題の行（checkBundle・release の確かめの形）。パスの実物は出さない */
export function buildPathProblems(dir: string, needles: readonly Needle[]): string[] {
  return findBuildPaths(dir, needles).map(
    (h) => `build path in ${h.file}: ${h.label} (${h.count} time${h.count === 1 ? "" : "s"})`,
  );
}

/**
 * シェル（Rust）の rustflags。後に書いたものが勝つので、広い（ホーム）→ 狭い（cargo・sysroot・リポジトリ）の順。
 * CARGO_ENCODED_RUSTFLAGS は 0x1f 区切り（パスに空白があってもよい）
 */
export function rustRemapFlags(o: {
  home: string;
  cargoHome: string;
  sysroot: string | null;
  root: string;
}): string[] {
  const pairs: [string, string][] = [
    [o.home, "~"],
    [o.cargoHome, "/cargo"],
    ...(o.sysroot ? ([[o.sysroot, "/rustc-sysroot"]] as [string, string][]) : []),
    [o.root, "/turnlane"],
  ];
  return pairs
    .filter(([from]) => from.replace(/\/+$/, "").length >= MIN_NEEDLE)
    .map(([from, to]) => `--remap-path-prefix=${from.replace(/\/+$/, "")}=${to}`);
}

export const ENCODED_SEP = "\x1f";

function rustSysroot(): string | null {
  const p = Bun.spawnSync(["rustc", "--print", "sysroot"], {
    cwd: join(ROOT, "apps/desktop/src-tauri"),
    stdout: "pipe",
    stderr: "pipe",
  });
  const s = p.stdout.toString().trim();
  return p.exitCode === 0 && s ? s : null;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "rustflags") {
    const home = homedir();
    const flags = rustRemapFlags({
      home,
      cargoHome: process.env.CARGO_HOME || join(home, ".cargo"),
      sysroot: rustSysroot(),
      root: ROOT,
    });
    // 外から渡された CARGO_ENCODED_RUSTFLAGS・RUSTFLAGS は前に残す
    const given =
      process.env.CARGO_ENCODED_RUSTFLAGS ||
      (process.env.RUSTFLAGS ?? "").split(/\s+/).filter(Boolean).join(ENCODED_SEP);
    process.stdout.write([given, ...flags].filter(Boolean).join(ENCODED_SEP));
  } else if (cmd === "check" && rest.length > 0) {
    const needles = buildPathNeedles();
    let bad = 0;
    for (const app of rest) {
      const problems = buildPathProblems(resolve(app), needles);
      for (const p of problems) console.log(p);
      console.log(
        `${app}: ${problems.length === 0 ? "no build paths" : `${problems.length} file(s) with build paths`}`,
      );
      bad += problems.length;
    }
    process.exit(bad === 0 ? 0 : 1);
  } else {
    console.error("usage: bun scripts/build-paths.ts rustflags | check <app>...");
    process.exit(2);
  }
}
