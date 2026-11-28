/** ライセンスの表記（GET /api/notices。ADR 0015 の決定 2） */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { NoticeSet, NoticesResponse } from "@turnlane/core/api";
import type { HealthReport } from "../src/health.ts";
import { createApp } from "../src/http/app.ts";
import { SseHub } from "../src/http/sse.ts";
import { coreNotice, repoNotices } from "../src/notices.ts";

const TOKEN = "a".repeat(64);
const PORT = 7317;
const HOST = `127.0.0.1:${PORT}`;
const ROOT = join(import.meta.dir, "../../..");

const health = () => ({ ok: true }) as unknown as HealthReport;
const admin = { backup: () => ({ date: "2026-10-02", path: "/x.db" }) };

async function get(notices?: readonly NoticeSet[]) {
  const app = createApp({
    token: TOKEN,
    port: PORT,
    hub: new SseHub(),
    health,
    admin,
    ...(notices ? { notices } : {}),
  });
  const r = await app.request(`http://${HOST}/api/notices`, {
    headers: { host: HOST, authorization: `Bearer ${TOKEN}` },
  });
  return { status: r.status, body: (await r.json()) as NoticesResponse };
}

describe("GET /api/notices", () => {
  test("リポジトリの直下から本体の分を読む（MIT の全文と第三者の部品の表記）", () => {
    const [core, ...rest] = repoNotices(ROOT);
    expect(rest).toEqual([]);
    expect(core).toMatchObject({ id: "turnlane", ext: false, name: "Turnlane" });
    expect(core?.license).toStartWith("MIT License");
    expect(core?.thirdParty).toStartWith("# Third-party notices");
    // ファイルの無い場所（単一バイナリの中など）は空
    expect(repoNotices(join(ROOT, "no-such-dir"))).toEqual([]);
  });

  test("渡された一覧をそのまま返す（本体が先、拡張が後）", async () => {
    const sets: NoticeSet[] = [
      coreNotice("MIT License\n", "# T\n"),
      { id: "x1", ext: true, name: "X", license: "Terms", thirdParty: null },
    ];
    const r = await get(sets);
    expect(r.status).toBe(200);
    expect(r.body.notices).toEqual([
      { id: "turnlane", ext: false, name: "Turnlane", license: "MIT License", thirdParty: "# T" },
      { id: "x1", ext: true, name: "X", license: "Terms", thirdParty: null },
    ]);
  });

  test("渡されなければ空の一覧（認証は本体の /api と同じ）", async () => {
    expect((await get()).body).toEqual({ notices: [] });
    const app = createApp({ token: TOKEN, port: PORT, hub: new SseHub(), health, admin });
    const r = await app.request(`http://${HOST}/api/notices`, { headers: { host: HOST } });
    expect(r.status).toBe(401);
  });
});
