/**
 * 指示に添える画像（ADR 0029、ux-mvp 4.24 の追記）: Mac の画面が落とした・貼った画像を受け取り、一時の場所にファイルとして
 * 書いてパスを返す。web はそのパスを入力欄の文に入れ、送るときは今までどおり文字として端末に打つ（配達の経路は変えない）。
 *
 * - 置き場は OS の一時ディレクトリの下の Turnlane 用のフォルダだけ（データのフォルダ・DB・エクスポート・バックアップに入れない）。
 *   フォルダは 0700、ファイルは 0600。パスに空白を含めない（端末に打つ文字が割れないように）
 * - 名前はこちらで付ける（`img-<受け取った時刻 ms>-<乱数 12 桁>.<拡張子>`）。元のファイル名は受け取らない
 * - 受けるのは中身のバイトが png / jpeg / gif / webp のものだけ。大きさは IMAGE_MAX_BYTES まで
 * - 古いもの（IMAGE_MAX_AGE_MS を過ぎたもの）はデーモンの起動時と受け取りのたびに消す。決まりは imageExpired の 1 か所
 * - 画像の中身もファイル名もログに出さない（ログに出すのは消した件数と失敗の種類だけ）。DB に書かない
 */
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorFields, type MetaOnlyLogger } from "@turnlane/collectors";

/** 1 枚の大きさの上限（10MB） */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** これより古いものは消す（24 時間） */
export const IMAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type ImageKind = "png" | "jpeg" | "gif" | "webp";
const EXT: Record<ImageKind, string> = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp" };

/** こちらで付けた名前だけを扱う（ほかのファイルは消さない） */
const NAME_RE = /^img-(\d{13})-[0-9a-f]{12}\.(png|jpg|gif|webp)$/;

/** 中身の先頭のバイトで種類を決める。どれでもなければ null */
export function sniffImage(b: Uint8Array): ImageKind | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  // GIF87a / GIF89a
  if (
    b.length >= 6 &&
    at(0, 0x47, 0x49, 0x46, 0x38) &&
    (b[4] === 0x37 || b[4] === 0x39) &&
    b[5] === 0x61
  )
    return "gif";
  // RIFF....WEBP
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    return "webp";
  return null;
}

/** こちらで付ける名前 */
export function imageName(kind: ImageKind, now: number, rand: string): string {
  return `img-${String(Math.max(0, Math.floor(now))).padStart(13, "0")}-${rand}.${EXT[kind]}`;
}

/**
 * 消す決まり（ここだけ）: こちらで付けた名前のもので、受け取った時刻（名前の中の時刻）から maxAgeMs 以上たったもの。
 * 時計が大きく戻った（名前の時刻が今より maxAgeMs 以上先）ものも消す。こちらの名前でないものは消さない
 */
export function imageExpired(name: string, now: number, maxAgeMs = IMAGE_MAX_AGE_MS): boolean {
  const m = NAME_RE.exec(name);
  if (!m) return false;
  const age = now - Number(m[1]);
  return age >= maxAgeMs || age <= -maxAgeMs;
}

/**
 * 置き場の既定: OS の一時ディレクトリ（macOS は利用者ごとの /var/folders/…/T）の下の `turnlane-images`。一時ディレクトリの
 * パスに空白があれば /tmp の下にする。/tmp は利用者の間で共有なので、名前に uid を付ける
 */
export function defaultImageDir(
  base: string = tmpdir(),
  uid: number = process.getuid?.() ?? 0,
): string {
  if (!/\s/.test(base) && base !== "/tmp" && base !== "/private/tmp")
    return join(base, "turnlane-images");
  return join("/tmp", `turnlane-images-${uid}`);
}

export type ImageSaveResult =
  | { ok: true; path: string; kind: ImageKind; bytes: number }
  | { ok: false; error: "empty" | "too_large" | "not_image" | "unavailable" };

export interface ImageDropOptions {
  dir: string;
  now: () => number;
  logger: MetaOnlyLogger;
  maxBytes?: number;
  maxAgeMs?: number;
  /** 名前の乱数（テスト用） */
  rand?: () => string;
}

export class ImageDrop {
  readonly dir: string;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  constructor(private readonly o: ImageDropOptions) {
    if (/\s/.test(o.dir)) throw new Error("image dir must not contain whitespace");
    this.dir = o.dir;
    this.maxBytes = o.maxBytes ?? IMAGE_MAX_BYTES;
    this.maxAgeMs = o.maxAgeMs ?? IMAGE_MAX_AGE_MS;
  }

  get limitBytes(): number {
    return this.maxBytes;
  }

  /** 起動時: 古いものを消す（フォルダが無ければ何もしない。作るのは受け取るときだけ） */
  start(): void {
    this.sweep();
  }

  /** 古いものを消す。消した件数を返す */
  sweep(): number {
    let names: string[];
    try {
      if (!this.ownDir(false)) return 0;
      names = readdirSync(this.dir);
    } catch (e) {
      this.o.logger.warn("images.sweep_failed", errorFields(e));
      return 0;
    }
    const now = this.o.now();
    let n = 0;
    for (const name of names) {
      if (!imageExpired(name, now, this.maxAgeMs)) continue;
      try {
        rmSync(join(this.dir, name), { force: true });
        n++;
      } catch (e) {
        this.o.logger.warn("images.remove_failed", errorFields(e));
      }
    }
    if (n > 0) this.o.logger.info("images.swept", { count: n });
    return n;
  }

  /** 1 枚を受け取って書く。書く前に古いものを消す */
  save(bytes: Uint8Array): ImageSaveResult {
    if (bytes.length === 0) return { ok: false, error: "empty" };
    if (bytes.length > this.maxBytes) return { ok: false, error: "too_large" };
    const kind = sniffImage(bytes);
    if (!kind) return { ok: false, error: "not_image" };
    this.sweep();
    try {
      this.ownDir(true);
      const rand = this.o.rand?.() ?? randomBytes(6).toString("hex");
      const path = join(this.dir, imageName(kind, this.o.now(), rand));
      // wx: 同じ名前があれば失敗（上書きしない）。0600
      writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
      chmodSync(path, 0o600);
      return { ok: true, path, kind, bytes: bytes.length };
    } catch (e) {
      this.o.logger.error("images.write_failed", errorFields(e));
      return { ok: false, error: "unavailable" };
    }
  }

  /**
   * 置き場が自分のフォルダ（リンクでない・持ち主が自分）であることを確かめ、0700 にする。create なら無ければ作る。
   * 無くて create でなければ false。ほかの持ち主・リンク・ファイルなら例外（書かない）
   */
  private ownDir(create: boolean): boolean {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(this.dir);
    } catch {
      if (!create) return false;
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      st = lstatSync(this.dir);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("image dir is not a directory");
    const uid = process.getuid?.();
    if (uid !== undefined && st.uid !== uid) throw new Error("image dir is not owned by this user");
    if ((st.mode & 0o777) !== 0o700) chmodSync(this.dir, 0o700);
    return true;
  }
}
