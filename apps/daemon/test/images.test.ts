/**
 * 指示に添える画像（ADR 0029）: 中身の確かめ（png / jpeg / gif / webp）、消す決まり（偽の時計）、置き場（0700・0600・
 * 空白の無いパス・自分のフォルダだけ）、受け口 POST /api/images（クッキーだけ・Origin・上限・種類）、ログに中身も名前も
 * 出さないこと、拡張の口に出ないこと。画像はすべて合成のバイト列
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LogFields, MetaOnlyLogger } from "@turnlane/collectors";
import { nullLogger } from "@turnlane/collectors";
import { resolvePaths } from "@turnlane/core";
import { createApp } from "../src/http/app.ts";
import { cookieValue } from "../src/http/auth.ts";
import { SseHub } from "../src/http/sse.ts";
import {
  defaultImageDir,
  IMAGE_MAX_AGE_MS,
  IMAGE_MAX_BYTES,
  ImageDrop,
  imageExpired,
  imageName,
  sniffImage,
} from "../src/images/index.ts";
import { startDaemon } from "../src/main.ts";

const TOKEN = "e".repeat(64);
const PORT = 7317;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const T0 = Date.UTC(2026, 10, 27, 1, 0);
const H = 60 * 60 * 1000;

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const GIF = new TextEncoder().encode("GIF89a\x01\x00");
const WEBP = new Uint8Array([
  ...new TextEncoder().encode("RIFF"),
  4,
  0,
  0,
  0,
  ...new TextEncoder().encode("WEBPVP8 "),
]);

class MemLogger implements MetaOnlyLogger {
  lines: string[] = [];
  private push(level: string, event: string, fields?: LogFields) {
    this.lines.push(JSON.stringify({ level, event, ...fields }));
  }
  debug(e: string, f?: LogFields) {
    this.push("debug", e, f);
  }
  info(e: string, f?: LogFields) {
    this.push("info", e, f);
  }
  warn(e: string, f?: LogFields) {
    this.push("warn", e, f);
  }
  error(e: string, f?: LogFields) {
    this.push("error", e, f);
  }
}

let base: string;
let dir: string;
let now: number;
let logger: MemLogger;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "turnlane-images-test-"));
  dir = join(base, "images");
  now = T0;
  logger = new MemLogger();
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

let seq = 0;
const makeDrop = (o: { maxBytes?: number } = {}) =>
  new ImageDrop({
    dir,
    now: () => now,
    logger,
    rand: () => (seq++).toString(16).padStart(12, "0"),
    ...o,
  });

describe("中身のバイトで種類を確かめる", () => {
  test.each([
    ["png", PNG],
    ["jpeg", JPEG],
    ["gif", GIF],
    ["webp", WEBP],
  ] as const)("%s", (kind, bytes) => {
    expect(sniffImage(bytes)).toBe(kind);
  });
  test.each([
    ["空", new Uint8Array()],
    ["文字", new TextEncoder().encode("hello world, not an image")],
    ["SVG", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["PDF", new TextEncoder().encode("%PDF-1.7")],
    [
      "RIFF だが WAVE",
      new Uint8Array([
        ...new TextEncoder().encode("RIFF"),
        4,
        0,
        0,
        0,
        ...new TextEncoder().encode("WAVE"),
      ]),
    ],
    ["PNG の頭が欠けた", PNG.slice(0, 7)],
    ["GIF の版が違う", new TextEncoder().encode("GIF88a")],
  ])("%s は画像でない", (_, bytes) => {
    expect(sniffImage(bytes)).toBeNull();
  });
});

describe("消す決まり（imageExpired）", () => {
  const name = (at: number) => imageName("png", at, "0123456789ab");
  test.each([
    ["受け取った直後", 0, false],
    ["23 時間 59 分", 24 * H - 60_000, false],
    ["ちょうど 24 時間", 24 * H, true],
    ["2 日", 48 * H, true],
    ["時計が少し戻った（1 時間先の名前）", -1 * H, false],
    ["時計が大きく戻った（24 時間先の名前）", -24 * H, true],
  ] as const)("%s → %p", (_, age, expired) => {
    expect(imageExpired(name(T0), T0 + age)).toBe(expired);
  });
  test("こちらで付けた名前でないものは消さない", () => {
    for (const n of [
      "notes.txt",
      "img-1.png",
      "img-0000000000000-0123456789ab.svg",
      "IMG_0001.PNG",
    ])
      expect(imageExpired(n, T0 + 100 * 24 * H)).toBe(false);
  });
  test("上限は 24 時間・10MB", () => {
    expect(IMAGE_MAX_AGE_MS).toBe(24 * H);
    expect(IMAGE_MAX_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe("置き場", () => {
  test("既定は一時ディレクトリの下の turnlane-images。空白があれば /tmp の下に uid 付き", () => {
    expect(defaultImageDir("/var/folders/ab/xyz/T/", 501)).toBe(
      "/var/folders/ab/xyz/T/turnlane-images",
    );
    expect(defaultImageDir("/Users/a b/tmp", 501)).toBe("/tmp/turnlane-images-501");
    expect(defaultImageDir("/tmp", 501)).toBe("/tmp/turnlane-images-501");
    expect(/\s/.test(defaultImageDir())).toBe(false);
  });
  test("空白を含む置き場は受け付けない", () => {
    expect(() => new ImageDrop({ dir: "/tmp/a b", now: () => now, logger })).toThrow();
  });
  test("フォルダは 0700、ファイルは 0600。名前はこちらで付ける", () => {
    const r = makeDrop().save(PNG);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(r.path).mode & 0o777).toBe(0o600);
    expect(r.path.startsWith(`${dir}/img-`)).toBe(true);
    expect(r.path.endsWith(".png")).toBe(true);
    expect(/\s/.test(r.path)).toBe(false);
    expect(new Uint8Array(readFileSync(r.path))).toEqual(PNG);
  });
  test("種類ごとの拡張子", () => {
    const d = makeDrop();
    const ext = [JPEG, GIF, WEBP].map((b) => {
      const r = d.save(b);
      return r.ok ? r.path.split(".").pop() : null;
    });
    expect(ext).toEqual(["jpg", "gif", "webp"]);
  });
  test("広すぎる権限のフォルダは 0700 に直す", () => {
    mkdirSync(dir, { mode: 0o755 });
    expect(makeDrop().save(PNG).ok).toBe(true);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });
  test("置き場がリンクなら書かない", () => {
    const other = join(base, "other");
    mkdirSync(other);
    symlinkSync(other, dir);
    expect(makeDrop().save(PNG)).toEqual({ ok: false, error: "unavailable" });
    expect(readdirSync(other)).toEqual([]);
  });
});

describe("受け取りと消す時", () => {
  test("空・大きすぎ・画像でないものは書かない", () => {
    const d = makeDrop({ maxBytes: 16 });
    expect(d.save(new Uint8Array())).toEqual({ ok: false, error: "empty" });
    expect(d.save(new Uint8Array(17).fill(0x89))).toEqual({ ok: false, error: "too_large" });
    expect(d.save(new TextEncoder().encode("plain text"))).toEqual({
      ok: false,
      error: "not_image",
    });
    expect(existsSync(dir)).toBe(false);
  });
  test("起動時に古いものを消し、新しいものとほかのファイルは残す", () => {
    const d = makeDrop();
    const old = d.save(PNG);
    now = T0 + 20 * H;
    const fresh = d.save(JPEG);
    writeFileSync(join(dir, "keep.txt"), "x");
    now = T0 + 25 * H;
    const restarted = makeDrop();
    restarted.start();
    expect(old.ok && existsSync(old.path)).toBe(false);
    expect(fresh.ok && existsSync(fresh.path)).toBe(true);
    expect(existsSync(join(dir, "keep.txt"))).toBe(true);
  });
  test("受け取るたびに古いものを消す", () => {
    const d = makeDrop();
    const a = d.save(PNG);
    now = T0 + 24 * H;
    const b = d.save(GIF);
    expect(a.ok && existsSync(a.path)).toBe(false);
    expect(b.ok && existsSync(b.path)).toBe(true);
  });
  test("フォルダが無ければ起動時に作らない", () => {
    makeDrop().start();
    expect(existsSync(dir)).toBe(false);
  });
  test("ログに中身も名前も出さない（消した件数だけ）", () => {
    const d = makeDrop();
    const r = d.save(PNG);
    now = T0 + 30 * H;
    d.start();
    const log = logger.lines.join("\n");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(log.includes(r.path.split("/").pop() ?? "?")).toBe(false);
      expect(log.includes(dir)).toBe(false);
    }
    expect(log).toContain('"count":1');
  });
});

describe("POST /api/images", () => {
  const makeApp = (drop: ImageDrop | undefined, extRoutes: { id: string; app: never }[] = []) =>
    createApp({
      token: TOKEN,
      port: PORT,
      hub: new SseHub(),
      health: () => ({}) as never,
      admin: { backup: () => ({ date: "", path: "" }) },
      images: () => drop,
      extRoutes,
    });
  const cookie = `turnlane_session=${cookieValue(TOKEN)}`;
  const post = (
    app: ReturnType<typeof makeApp>,
    body: Uint8Array,
    headers: Record<string, string> = {},
  ) =>
    app.request(`http://${HOST}/api/images`, {
      method: "POST",
      body,
      headers: {
        host: HOST,
        cookie,
        origin: ORIGIN,
        "content-type": "application/octet-stream",
        ...headers,
      },
    });

  test("画面（クッキー）から画像を受けてパスを返す", async () => {
    const r = await post(makeApp(makeDrop()), PNG);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const { path } = (await r.json()) as { path: string };
    expect(path.startsWith(`${dir}/img-`)).toBe(true);
    expect(existsSync(path)).toBe(true);
  });
  test("Bearer（CLI・MCP・拡張）は 403 で、書かない", async () => {
    const r = await post(makeApp(makeDrop()), PNG, {
      cookie: "",
      authorization: `Bearer ${TOKEN}`,
    });
    expect(r.status).toBe(403);
    expect(existsSync(dir)).toBe(false);
  });
  test("認証なしは 401、よその Origin は 403、Origin なしのクッキーは 403", async () => {
    const app = makeApp(makeDrop());
    expect((await post(app, PNG, { cookie: "" })).status).toBe(401);
    expect((await post(app, PNG, { origin: "http://evil.example" })).status).toBe(403);
    const noOrigin = await app.request(`http://${HOST}/api/images`, {
      method: "POST",
      body: PNG,
      headers: { host: HOST, cookie },
    });
    expect(noOrigin.status).toBe(403);
    expect(existsSync(dir)).toBe(false);
  });
  test("画像でなければ 415 not_image、空は 400 empty、大きすぎは 413 too_large", async () => {
    const app = makeApp(makeDrop({ maxBytes: 64 }));
    const notImage = await post(app, new TextEncoder().encode("%PDF-1.7"));
    expect(notImage.status).toBe(415);
    expect(await notImage.json()).toEqual({ error: "not_image" });
    const empty = await post(app, new Uint8Array());
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "empty" });
    const big = new Uint8Array(65);
    big.set(PNG);
    const tooLarge = await post(app, big);
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ error: "too_large" });
    const exact = new Uint8Array(64);
    exact.set(PNG);
    expect((await post(app, exact)).status).toBe(200);
  });
  test("置き場が無ければ 409", async () => {
    const r = await post(makeApp(undefined), PNG);
    expect(r.status).toBe(409);
  });
  test("拡張の口（/api/ext/<id>/images）には無い", async () => {
    const r = await makeApp(makeDrop()).request(`http://${HOST}/api/ext/fixture/images`, {
      method: "POST",
      body: PNG,
      headers: { host: HOST, cookie, origin: ORIGIN },
    });
    expect(r.status).toBe(404);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("デーモンに組み込む", () => {
  test("起動時に古いものを消し、データのフォルダには書かない。置き場を渡さなければ受けない", async () => {
    const home = join(base, "home");
    mkdirSync(home);
    const paths = resolvePaths({ HOME: home }, home);
    // デーモンは本物の時計で起動するので、古いものは今の 2 日前に受け取ったことにする
    now = Date.now() - 48 * H;
    const old = makeDrop().save(PNG);
    now = Date.now();
    const fresh = makeDrop().save(GIF);
    const daemon = await startDaemon({ paths, logger: nullLogger, port: 0, images: { dir } });
    try {
      expect(old.ok && existsSync(old.path)).toBe(false);
      expect(fresh.ok && existsSync(fresh.path)).toBe(true);
    } finally {
      await daemon.stop();
    }
    expect(readdirSync(paths.dataDir).some((n) => n.startsWith("img-") || n === "images")).toBe(
      false,
    );
    const plain = await startDaemon({ paths, logger: nullLogger, port: 0 });
    try {
      const r = await fetch(`${plain.url}/api/images`, {
        method: "POST",
        body: PNG,
        headers: { cookie: `turnlane_session=${cookieValue(plain.token)}`, origin: plain.url },
      });
      expect(r.status).toBe(409);
    } finally {
      await plain.stop();
    }
  });
});
