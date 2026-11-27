/**
 * 指示に添える画像の受け口（ADR 0029）: `POST /api/images`。本文は画像のバイト列そのもの（multipart にしない。元のファイル名を
 * 受け取らない）。Mac の画面（クッキー）だけが呼べる: Bearer（CLI・MCP・拡張）は 403。拡張の口（/api/ext）には付けない。
 * 応答は `{ path }`（一時の場所に書いた画像のパス）。中身もパスもログに出さない
 */
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ImageDrop } from "../images/index.ts";

export function createImageRoutes(
  get: () => ImageDrop | undefined,
  isScreen: (c: Context) => boolean,
  maxBytes: () => number,
) {
  return new Hono().post(
    "/images",
    async (c, next) => {
      // 本文を読む前に断る（大きい本文を受け切らない）
      if (!isScreen(c)) return c.json({ error: "forbidden" }, 403);
      if (!get()) return c.json({ error: "images_unavailable" }, 409);
      await next();
    },
    (c, next) =>
      bodyLimit({
        maxSize: maxBytes(),
        onError: (cc) => cc.json({ error: "too_large" }, 413),
      })(c, next),
    async (c) => {
      const drop = get();
      if (!drop) return c.json({ error: "images_unavailable" }, 409);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const r = drop.save(bytes);
      if (r.ok) return c.json({ path: r.path });
      const status =
        r.error === "too_large"
          ? 413
          : r.error === "unavailable"
            ? 500
            : r.error === "empty"
              ? 400
              : 415;
      return c.json({ error: r.error }, status);
    },
  );
}
