/**
 * 拡張の組み込み（ADR 0015）: `--ext <dir>` の dir にある `extension.json` を読み、デーモンと Web の一覧のモジュールを作る。
 *
 *   { "id": "<拡張の id>", "daemon": "<dir からの相対パス>", "web": "<dir からの相対パス>",
 *     "usage": { "NS<…>UsageDescription": "<説明>" },
 *     "notices": { "name": "<画面に出す名前>", "license": "<dir からの相対パス>", "thirdParty": "<dir からの相対パス>" } }
 *
 * daemon / web はどちらか片方でもよい。usage（省略可）は、拡張の動作が macOS の許可を求めるときの説明の文で、
 * build-app.ts が Turnlane.app の Info.plist に入れる（デーモンの許可は責任のあるアプリの Turnlane.app に帰属するため）。
 * キーは `NS…UsageDescription` の形だけ受け、本体が自分で入れる説明（build-app.ts の USAGE）は上書きできない。
 * notices（省略可。Turnlane.app に組み込むときは必須）は、拡張のライセンスの文と、拡張が同梱する第三者の部品の表記
 * （thirdParty は省略可）のファイル。build.ts が設定の「このアプリについて」の一覧に入れ、build-app.ts が
 * Contents/Resources/Notices/ext-<id>/ に写す（ADR 0015 の決定 2）。本体は拡張の名前を知らず、ここから受け取るだけ。
 * デーモンのモジュールは DaemonExtensionFactory、Web のモジュールは WebExtension を default export する。生成するファイルは .build/ に置く（リポジトリには入れない）
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { repoNotices } from "../apps/daemon/src/notices.ts";
import type { NoticeSet } from "../packages/core/src/api/notices.ts";

export interface ExtManifest {
  id: string;
  dir: string;
  daemon: string | null;
  web: string | null;
  /** Info.plist に入れる許可の説明（キー → 文）。無ければ空 */
  usage: Record<string, string>;
  /** ライセンスの表記（絶対パス）。無ければ null */
  notices: ExtNoticeFiles | null;
}

export interface ExtNoticeFiles {
  name: string;
  license: string;
  thirdParty: string | null;
}

const ID_RE = /^[a-z][a-z0-9]{1,23}$/;

export function readExtManifest(dir: string): ExtManifest {
  const abs = resolve(dir);
  const file = join(abs, "extension.json");
  if (!existsSync(file)) throw new Error(`--ext ${dir}: extension.json not found`);
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const id = raw.id;
  if (typeof id !== "string" || !ID_RE.test(id)) throw new Error(`${file}: invalid id`);
  const entry = (k: "daemon" | "web") => {
    const v = raw[k];
    if (v === undefined || v === null) return null;
    if (typeof v !== "string" || isAbsolute(v)) throw new Error(`${file}: ${k} must be relative`);
    const p = resolve(abs, v);
    if (!existsSync(p)) throw new Error(`${file}: ${k} entry not found: ${v}`);
    return p;
  };
  return {
    id,
    dir: abs,
    daemon: entry("daemon"),
    web: entry("web"),
    usage: usageOf(raw.usage, file),
    notices: noticesOf(raw.notices, abs, file),
  };
}

function noticesOf(v: unknown, dir: string, file: string): ExtNoticeFiles | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "object" || Array.isArray(v))
    throw new Error(`${file}: notices must be an object`);
  const o = v as Record<string, unknown>;
  const name = o.name;
  if (typeof name !== "string" || !name.trim() || name.length > 60)
    throw new Error(`${file}: notices.name must be a non-empty string (60 characters or fewer)`);
  const path = (k: "license" | "thirdParty", required: boolean): string | null => {
    const p = o[k];
    if (p === undefined || p === null) {
      if (required) throw new Error(`${file}: notices.${k} is required`);
      return null;
    }
    if (typeof p !== "string" || isAbsolute(p))
      throw new Error(`${file}: notices.${k} must be relative`);
    const abs = resolve(dir, p);
    if (!existsSync(abs)) throw new Error(`${file}: notices.${k} not found: ${p}`);
    return abs;
  };
  return {
    name: name.trim(),
    license: path("license", true) as string,
    thirdParty: path("thirdParty", false),
  };
}

/** 拡張の表記（設定の「このアプリについて」と GET /api/notices の 1 項目）。notices の無い拡張は null */
export function extNoticeSet(m: ExtManifest): NoticeSet | null {
  if (!m.notices) return null;
  const third = m.notices.thirdParty ? readFileSync(m.notices.thirdParty, "utf8").trim() : "";
  return {
    id: m.id,
    ext: true,
    name: m.notices.name,
    license: readFileSync(m.notices.license, "utf8").trim(),
    thirdParty: third || null,
  };
}

/** 一覧の表記: 本体（リポジトリの直下のファイル）の後に、notices を持つ拡張を並びの順に */
export function noticeSets(ms: readonly ExtManifest[], root: string): NoticeSet[] {
  return [...repoNotices(root), ...ms.flatMap((m) => extNoticeSet(m) ?? [])];
}

/** .build/notices.gen.ts の中身（turnlaned の単一バイナリに埋め込む） */
export function noticesSource(sets: readonly NoticeSet[]): string {
  return [
    "// 自動生成（scripts/build.ts）。ライセンスの表記（ADR 0015 の決定 2）。本体と組み込んだ拡張",
    'import type { NoticeSet } from "../packages/core/src/api/notices.ts";',
    `export const notices: NoticeSet[] = ${JSON.stringify(sets)};`,
    "",
  ].join("\n");
}

const USAGE_KEY_RE = /^NS[A-Za-z]+UsageDescription$/;

function usageOf(v: unknown, file: string): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v))
    throw new Error(`${file}: usage must be an object`);
  const out: Record<string, string> = {};
  for (const [k, text] of Object.entries(v as Record<string, unknown>)) {
    if (!USAGE_KEY_RE.test(k))
      throw new Error(`${file}: usage key ${k} is not NS…UsageDescription`);
    if (typeof text !== "string" || !text.trim() || text.length > 500)
      throw new Error(`${file}: usage ${k} must be a non-empty string (500 characters or fewer)`);
    out[k] = text;
  }
  return out;
}

/**
 * 拡張の許可の説明をまとめる。本体が入れるキー（reserved）と、2 つの拡張が同じキーに違う文を書くことは断る
 */
export function mergeUsage(
  ms: readonly ExtManifest[],
  reserved: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of ms)
    for (const [k, text] of Object.entries(m.usage)) {
      if (reserved.includes(k)) throw new Error(`extension ${m.id}: usage ${k} is set by the app`);
      if (out[k] !== undefined && out[k] !== text)
        throw new Error(`extension ${m.id}: usage ${k} differs from another extension`);
      out[k] = text;
    }
  return out;
}

export function readExtManifests(dirs: readonly string[]): ExtManifest[] {
  const out = dirs.map(readExtManifest);
  const ids = out.map((m) => m.id);
  const dup = ids.find((x, i) => ids.indexOf(x) !== i);
  if (dup) throw new Error(`duplicate extension id: ${dup}`);
  return out;
}

/** `--ext <dir>` を繰り返し読める */
export function extArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  args.forEach((a, i) => {
    const v = args[i + 1];
    if (a === "--ext" && v) out.push(v);
  });
  return out;
}

/** デーモンの一覧（`export const extensions = [...]`）。拡張が無ければ空の一覧 */
export function daemonListSource(ms: readonly ExtManifest[]): string {
  const xs = ms.filter((m) => m.daemon);
  return [
    "// 自動生成（scripts/build.ts）。組み込む拡張（ADR 0015）。公開のビルドでは空",
    'import type { DaemonExtensionFactory } from "../apps/daemon/src/ext/types.ts";',
    ...xs.map((m, i) => `import ext${i} from ${JSON.stringify(m.daemon)};`),
    `export const extensions: DaemonExtensionFactory[] = [${xs.map((_, i) => `ext${i}`).join(", ")}];`,
    "",
  ].join("\n");
}

/** Web の一覧（Vite の alias `@turnlane/ext-web` の先）。拡張が無ければ null（alias は空の実装 apps/web/src/ext/none.ts） */
export function webListSource(ms: readonly ExtManifest[]): string | null {
  const xs = ms.filter((m) => m.web);
  if (xs.length === 0) return null;
  return [
    "// 自動生成（scripts/build.ts）。組み込む拡張（ADR 0015）",
    'import type { WebExtension } from "../apps/web/src/ext/types.ts";',
    ...xs.map((m, i) => `import ext${i} from ${JSON.stringify(m.web)};`),
    `export const extensions: WebExtension[] = [${xs.map((_, i) => `ext${i}`).join(", ")}];`,
    "",
  ].join("\n");
}

/** .build/ に一覧を書き、Web の一覧のパス（無ければ null）を返す */
export function writeExtLists(
  buildDir: string,
  ms: readonly ExtManifest[],
): { daemon: string; web: string | null } {
  mkdirSync(buildDir, { recursive: true });
  const daemon = join(buildDir, "extensions.gen.ts");
  writeFileSync(daemon, daemonListSource(ms));
  const src = webListSource(ms);
  const web = src ? join(buildDir, "ext-web.gen.ts") : null;
  if (web && src) writeFileSync(web, src);
  return { daemon, web };
}
