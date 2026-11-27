/**
 * 指示に画像を添える（ADR 0029、ux-mvp 4.24 の追記）: 次の指示の入力欄に画像を落とす・貼ると、デーモンが一時の場所に書いた
 * 画像のパスを、入力欄のカーソルの位置に文字として入れる。送るときは今までどおり文字として端末に打つ。
 *
 * - 判定（どのファイルを送るか・どこに入れるか・失敗の言葉）は純粋関数。送るのは uploadImage だけ
 * - 画像の中身もパスも web のメモリ（入力欄の下書き）にだけ置く。保存しない
 */
import type { MessageKey } from "../i18n/index.tsx";

/** 1 枚の上限（デーモンと同じ 10MB。超えたものは送らずに断る） */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** ファイルの最小の形（File と同じ形。テストで作れるように） */
export interface FileLike {
  type: string;
  size: number;
}

/** 落とした・貼ったもののうち、ファイルが 1 つでもあるか（文字だけのドラッグ・貼り付けは今までどおり） */
export function hasFiles(types: readonly string[] | DOMStringList | undefined): boolean {
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    const t = "item" in types ? types.item(i) : (types as readonly string[])[i];
    if (t === "Files") return true;
  }
  return false;
}

export type ImageCheck = "ok" | "not_image" | "too_large";

/** 送る前の確かめ（種類はデーモンが中身のバイトで確かめ直す） */
export function checkImageFile(f: FileLike): ImageCheck {
  if (!IMAGE_TYPES.has(f.type)) return "not_image";
  if (f.size > IMAGE_MAX_BYTES) return "too_large";
  return "ok";
}

/**
 * カーソルの位置（選んだ範囲は置き換える）にパスを入れる。前後の文字と続かないように、前が空白・改行でなければ空白を 1 つ、
 * 後ろが空白・改行でなければ空白を 1 つ足す。複数のパスは空白で区切る。caret は入れた後のカーソルの位置
 */
export function insertPaths(
  text: string,
  start: number,
  end: number,
  paths: readonly string[],
): { text: string; caret: number } {
  if (paths.length === 0) return { text, caret: end };
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  const before = text.slice(0, s);
  const after = text.slice(e);
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const tail = after.length === 0 || !/^\s/.test(after) ? " " : "";
  const ins = `${lead}${paths.join(" ")}${tail}`;
  return { text: before + ins + after, caret: before.length + ins.length };
}

/** 失敗のコード → 画面の言葉 */
export function imageErrorKey(code: string): MessageKey {
  if (code === "too_large") return "image.tooLarge";
  if (code === "not_image" || code === "empty") return "image.notImage";
  return "image.failed";
}

export type UploadResult = { ok: true; path: string } | { ok: false; code: string };

/** 1 枚を送る（POST /api/images。本文は画像そのもの。元のファイル名は送らない） */
export async function uploadImage(file: Blob): Promise<UploadResult> {
  try {
    const res = await fetch("/api/images", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/octet-stream" },
      body: file,
    });
    const body = (await res.json().catch(() => ({}))) as { path?: unknown; error?: unknown };
    if (res.ok && typeof body.path === "string") return { ok: true, path: body.path };
    return { ok: false, code: typeof body.error === "string" ? body.error : `http_${res.status}` };
  } catch {
    return { ok: false, code: "network" };
  }
}
