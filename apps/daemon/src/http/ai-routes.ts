/**
 * AI 取り込み・自分の番の API（phase0-plan 3.4 のうち M1 で使うもの）。
 * 入力は手で検証する（M2 で Zod スキーマを core/types.ts に置くときに置き換える）。
 */

import { zValidator } from "@hono/zod-validator";
import { isLocalDate, OPEN_ACTIONS } from "@turnlane/core";
import type {
  AiLiveResponse,
  AwayResponse,
  GlanceResponse,
  LastReplyResponse,
  LiveItem,
  OpenAction,
  QueueResponse,
  QueueSummaryResponse,
  ReadMeta,
  ReportPlanView,
  TranscriptPage,
  TranscriptQuery,
} from "@turnlane/core/api";
import { backToTurnInput, mergeWorkItemInput, snoozeInput } from "@turnlane/core/api";
import { queueSummary, type UpdateMenuItem } from "@turnlane/core/web";
import { Hono } from "hono";
import { z } from "zod";
import type { HookWaits } from "../answer/hook-waits.ts";
import type { Answerer } from "../answer/index.ts";
import { answerInput, instructInput } from "../answer/input.ts";
import type { AskService } from "../ask/index.ts";
import type { OffTurnMap } from "../derive/off-turn.ts";
import { OpError, type UserOps } from "../derive/ops.ts";
import type { AiDaysView, QueueItem, queueExtras } from "../derive/views.ts";
import type { FocusService } from "../focus/service.ts";
import type { Opener } from "../open/index.ts";
import type { ReportReceiver } from "../report/index.ts";

export interface SourceView {
  id: string;
  tool: string;
  rootPath: string;
  profileLabel: string | null;
  enabled: boolean;
  hooksState: string;
  /**
   * MCP の登録（D-145）: installed / none / outdated（別の turnlane を指す）/ unreadable（設定が読めない）/
   * unknown（Claude Code / Codex 以外、同意の前）
   */
  mcpState: "installed" | "none" | "outdated" | "unreadable" | "unknown";
  /** Claude Code の hooks が今の形より古い（hook で答えるハンドラが無い等。turnlane hooks install で入れ直す。ADR 0023） */
  hooksUpdate?: boolean;
  healthLevel: string;
  healthReason: string | null;
  detectedVersion: string | null;
  lastIngestAt: number | null;
  lastHookAt: number | null;
  excludeGlobs: string[];
  includeGlobs: string[];
}

export interface AiDeps {
  days(date: string | undefined, days: number): AiDaysView;
  detail(id: string): unknown;
  /**
   * 待っている件の中身を表示の瞬間に読む（D-207、ADR 0005 の追記 2）。AI 項目が無ければ null。結果は応答にだけ入れ、
   * ログ・SSE・MCP・通知には出さない
   */
  glance(id: string): GlanceResponse | null;
  /**
   * AI の最後の発言を表示の瞬間に読む（ADR 0019 の Decision 10）。AI 項目が無ければ null。結果は応答にだけ入れ、
   * ログ・SSE・MCP・通知には出さない
   */
  lastReply(id: string): Promise<LastReplyResponse | null>;
  /**
   * 会話を範囲で読む（ADR 0026。広げた画面）。拡張の部品 `ai.transcript` と同じ readTranscriptFor を通る。AI 項目が無ければ
   * null。結果は応答にだけ入れ、DB・ログ・SSE・MCP・通知には出さない
   */
  transcript(id: string, q: TranscriptQuery): TranscriptPage | null;
  /** 保存した待ちの中身の件数（設定 › データ。ADR 0018） */
  storedDetail(): { instructions: number; waits: number };
  /** 保存した待ちの中身を消す（指示の 1 行目と待ちの中身。ADR 0018） */
  clearStoredDetail(): { instructions: number; waits: number };
  queue(): QueueItem[];
  /** 猶予中の問い（D-245。返答タスクの無い問いの待ち。GET /api/queue の grace だけに出す） */
  graceQueue?(): QueueItem[];
  /** リセット前の上限待ち（GET /api/queue の limitWaits。自分の番の画面の「後で」だけに出す） */
  limitQueue?(): QueueItem[];
  /**
   * 自分の番に無い your_turn・needs_input の訳（ADR 0028。derive/off-turn.ts）。画面に出す状態のために、ボード・デイビュー・
   * 詳細・AI の画面・検索の項目に `offTurn` として付ける
   */
  offTurn?(): OffTurnMap;
  /** AI の画面の生きている AI 項目の候補（GET /api/ai/live。m2-api 33章） */
  live?(): Promise<LiveItem[]>;
  /** 離れていた間のまとめ（ux-mvp 4.13、D-214 (2)）。出さないときは digest: null */
  away(): Promise<AwayResponse>;
  /** まとめを閉じる（key = 戻った時刻。同じ離席のまとめはもう出さない） */
  dismissAway(key: string): void;
  /** タスクから開く（D-059。m2-api 13章） */
  opener: Opener;
  /** Turnlane から答える（D-238。m2-api 31章） */
  answerer: Answerer;
  /** スヌーズのプリセットの時刻（明日朝 = 次の稼働日の計画の目安の開始。D-064・D-106） */
  snoozeUntil(preset: "30m" | "1h" | "tomorrow_morning"): number;
  queueExtras(): ReturnType<typeof queueExtras>;
  meta(): ReadMeta;
  ops: UserOps;
  sources(): SourceView[];
  patchSource(
    id: string,
    p: {
      enabled?: boolean;
      excludeGlobs?: string[];
      includeGlobs?: string[];
      profileLabel?: string;
    },
  ): void;
  rescan(): Promise<void>;
  reingest(sourceId?: string): Promise<void>;
  rederive(opts: { waitSince?: string }): unknown;
  ingestStatus(): { backfillDone: boolean };
  /** 外の作業の報告（ADR 0021。m2-api 37 章） */
  reports: ReportReceiver;
  /** 図つきの問い（MCP の ask_user。ADR 0022。m2-api 41 章） */
  asks: AskService;
  /** hook で答える（ADR 0023）: 待っている Claude Code の PermissionRequest の hook（メモリだけ） */
  hookWaits: HookWaits;
  /** 報告の予定（state scheduled。0.8.1。AI の画面の「後で」） */
  plans?(): ReportPlanView[];
}

/** API に返すフォローアップ（DB の行から必要な列だけ） */
export interface FollowUpView {
  id: string;
  workItemId: string;
  kind: string;
  status: string;
  triggerAt: number;
  snoozeUntil: number | null;
  engagedAt: number | null;
  closedAt: number | null;
  closeReason: string | null;
  taskId: string | null;
}

function fuView(r: {
  id: string;
  work_item_id: string;
  kind: string;
  status: string;
  trigger_at: number;
  snooze_until: number | null;
  engaged_at: number | null;
  closed_at: number | null;
  close_reason: string | null;
  task_id: string | null;
}): FollowUpView {
  return {
    id: r.id,
    workItemId: r.work_item_id,
    kind: r.kind,
    status: r.status,
    triggerAt: r.trigger_at,
    snoozeUntil: r.snooze_until,
    engagedAt: r.engaged_at,
    closedAt: r.closed_at,
    closeReason: r.close_reason,
    taskId: r.task_id,
  };
}

function bad(message: string): never {
  throw new OpError(400, message);
}

async function body(c: { req: { json(): Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const v = await c.req.json();
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : bad("body must be an object");
  } catch (e) {
    if (e instanceof OpError) throw e;
    return {};
  }
}

const strList = (v: unknown, k: string): string[] | undefined => {
  if (v === undefined) return undefined;
  return Array.isArray(v) && v.every((x) => typeof x === "string")
    ? (v as string[])
    : bad(`${k} must be a string array`);
};

const patchWorkItemInput = z.object({
  titleUser: z.string().max(500).nullable().optional(),
  hidden: z.boolean().optional(),
  manualDone: z.boolean().optional(),
});
const openRef = {
  followUpId: z.string().min(1).max(64).optional(),
  workItemId: z.string().min(1).max(64).optional(),
};
/** ID はどちらか1つ。開く先（パス・URL・コマンド）は受け取らない（m2-api 13章） */
const oneId = (v: { followUpId?: string | undefined; workItemId?: string | undefined }) =>
  (v.followUpId === undefined) !== (v.workItemId === undefined);
const openInput = z
  .object({ ...openRef, action: z.enum(OPEN_ACTIONS as [OpenAction, ...OpenAction[]]).optional() })
  .strict()
  .refine(oneId);
const openQuery = z.object(openRef).strict().refine(oneId);
const ref = (v: { followUpId?: string | undefined; workItemId?: string | undefined }) => ({
  ...(v.followUpId !== undefined ? { followUpId: v.followUpId } : {}),
  ...(v.workItemId !== undefined ? { workItemId: v.workItemId } : {}),
});
const bulkInput = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(500) });

/**
 * GET /api/work-items/:id/transcript の問い合わせ（ADR 0026）。位置は前の応答の cursor をそのまま（形は readTranscript が
 * 確かめる）。件数は 1〜50（既定 20。範囲の外は transcriptLimit が収める）
 */
const transcriptQuery = z
  .object({
    before: z.string().min(1).max(80).optional(),
    after: z.string().min(1).max(80).optional(),
    limit: z
      .string()
      .regex(/^\d{1,3}$/)
      .optional(),
  })
  .strict();

/** POST /api/asks/:id/answer（案の名前とメモ。中身の検証は core の parseAskAnswer） */
const askAnswerInput = z.object({
  choice: z.string().max(200).optional(),
  note: z.string().max(4000).optional(),
});

/** POST /api/asks の本文の上限（図 5 つ × 200 KB と文。JSON の書き方で膨らむぶんを見込む） */
const ASK_BODY_MAX = 3 * 1024 * 1024;

/** 入力の検証に失敗したら 400 { error: "invalid_input" } */
const invalid = (r: { success: boolean }, c: { json: (b: unknown, s: 400) => Response }) => {
  if (!r.success) return c.json({ error: "invalid_input" }, 400);
};

export function createAiRoutes(
  get: () => AiDeps | undefined,
  /** デスクトップアプリがつながっているか（QueueResponse.desktopNotifier。desktop-shell.md 3.4） */
  desktopNotifier: () => boolean = () => false,
  /** 集中モード（QueueResponse.focus と、メニューバーの件数に足す表示。D-097） */
  focus: () => Pick<FocusService, "queueFocus" | "summaryExtras"> | undefined = () => undefined,
  /** メニューバーの更新の知らせ（M6-17。新しい版が無ければ null） */
  updateMenu: () => UpdateMenuItem | null = () => null,
) {
  const deps = () => {
    const d = get();
    if (!d) throw new OpError(409, "ingestion is not running");
    return d;
  };
  return (
    new Hono()
      .onError((e, c) => {
        if (e instanceof OpError) return c.json({ error: e.message }, e.status);
        throw e;
      })
      // 外の作業の報告（ADR 0021。m2-api 37 章）: 検証して spool に 1 行追記し、すぐ取り込む。だめなら項目の名前だけ
      .post("/ai/reports", async (c) => {
        const body = await c.req.json().catch(() => undefined);
        const r = await deps().reports.receive(body);
        if (r.ok) return c.json(r.body, 202);
        if (r.status === 400) return c.json({ error: "invalid_input", field: r.field }, 400);
        return c.json({ error: r.error }, 500);
      })
      // 図つきの問い（MCP の ask_user。ADR 0022。m2-api 41 章）。中身はメモリにだけあり、応答は no-store
      .post("/asks", async (c) => {
        c.header("Cache-Control", "no-store");
        const len = Number(c.req.header("content-length") ?? "0");
        if (len > ASK_BODY_MAX) return c.json({ error: "too_large" }, 413);
        const body = await c.req.json().catch(() => undefined);
        try {
          return c.json(await deps().asks.create(body), 201);
        } catch (e) {
          if (e instanceof OpError && e.message.startsWith("invalid_input: "))
            return c.json({ error: "invalid_input", field: e.message.slice(15) }, 400);
          throw e;
        }
      })
      .get("/asks/:id/result", async (c) => {
        c.header("Cache-Control", "no-store");
        const w = Number(c.req.query("wait") ?? "0");
        return c.json(
          await deps().asks.result(c.req.param("id"), Number.isFinite(w) ? Math.floor(w) : 0),
        );
      })
      .post("/asks/:id/cancel", (c) => {
        deps().asks.cancel(c.req.param("id"));
        return c.json({ state: "cancelled" });
      })
      .get("/asks/:id", (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(deps().asks.view(c.req.param("id")));
      })
      .post("/asks/:id/answer", zValidator("json", askAnswerInput, invalid), (c) => {
        c.header("Cache-Control", "no-store");
        try {
          return c.json(deps().asks.answer(c.req.param("id"), c.req.valid("json")));
        } catch (e) {
          if (e instanceof OpError && e.message.startsWith("invalid_input: "))
            return c.json({ error: "invalid_input", field: e.message.slice(15) }, 400);
          throw e;
        }
      })
      .post("/asks/:id/dismiss", (c) => {
        deps().asks.dismiss(c.req.param("id"));
        return c.json({ state: "dismissed" });
      })
      // hook で答える（ADR 0023。m2-api 42 章）: Claude Code の PermissionRequest の hook が待ちを開き、答えを long-poll で
      // 待つ。本文は識別子とツールの名前だけ（ツールの入力は受け取らない）。応答は no-store
      .post("/hook-waits", async (c) => {
        c.header("Cache-Control", "no-store");
        const len = Number(c.req.header("content-length") ?? "0");
        if (len > 4096) return c.json({ error: "too_large" }, 413);
        const body = await c.req.json().catch(() => undefined);
        return c.json(deps().hookWaits.open(body));
      })
      .get("/hook-waits/:id/result", async (c) => {
        c.header("Cache-Control", "no-store");
        const w = Number(c.req.query("wait") ?? "0");
        const r = await deps().hookWaits.result(
          c.req.param("id"),
          Number.isFinite(w) ? Math.floor(w) : 0,
        );
        return r ? c.json(r) : c.json({ error: "not_found" }, 404);
      })
      .post("/hook-waits/:id/cancel", (c) => {
        const ok = deps().hookWaits.cancel(c.req.param("id"));
        return ok ? c.json({ state: "cancelled" }) : c.json({ error: "not_found" }, 404);
      })
      .get("/ai/reports/sources", (c) => c.json(deps().reports.sources()))
      // 予定の詳細パネル（0.8.1。m2-api 37 章）: 報告の作業 1 つ。AI の項目になったら workItemId が入る
      .get("/ai/reports/:source/:id", (c) => {
        const r = deps().reports.item(c.req.param("source"), c.req.param("id"));
        return r ? c.json(r) : c.json({ error: "not_found" }, 404);
      })
      .post("/ai/reports/:source/:id/hide", (c) => {
        const ok = deps().reports.hidePlan(c.req.param("source"), c.req.param("id"));
        return ok ? c.json({ hidden: true }) : c.json({ error: "not_found" }, 404);
      })
      .post("/ai/reports/:source/:id/open", async (c) => {
        const d = deps();
        const r = d.reports.item(c.req.param("source"), c.req.param("id"));
        if (!r) return c.json({ error: "not_found" }, 404);
        if (!r.url) return c.json({ error: "unavailable" }, 409);
        return c.json(await d.opener.openUrl(r.url));
      })
      .get("/work-items", (c) => {
        const date = c.req.query("date");
        if (date !== undefined && !isLocalDate(date)) bad("date must be YYYY-MM-DD");
        const days = Number(c.req.query("days") ?? "1");
        if (!Number.isInteger(days) || days < 1 || days > 62) bad("days must be 1..62");
        return c.json(deps().days(date, days));
      })
      .get("/work-items/:id", (c) => {
        const d = deps().detail(c.req.param("id"));
        return d ? c.json(d) : c.json({ error: "not_found" }, 404);
      })
      // 待っている件の中身（D-207）。読んだ中身はこの応答にだけ入れる。ブラウザ・WebView にも残さない（no-store）
      .get("/work-items/:id/glance", (c) => {
        c.header("Cache-Control", "no-store");
        const g = deps().glance(c.req.param("id"));
        return g ? c.json(g) : c.json({ error: "not_found" }, 404);
      })
      // 最後の返答（ADR 0019 の Decision 10）: 開いた瞬間に記録から読む。保存しない。ブラウザ・WebView にも残さない（no-store）
      .get("/work-items/:id/last-reply", async (c) => {
        c.header("Cache-Control", "no-store");
        const r = await deps().lastReply(c.req.param("id"));
        return r ? c.json(r) : c.json({ error: "not_found" }, 404);
      })
      // 会話をさかのぼる（ADR 0026。広げた画面）: 求めたときに記録を範囲で読む。保存しない・ログに出さない（no-store）
      .get("/work-items/:id/transcript", zValidator("query", transcriptQuery, invalid), (c) => {
        c.header("Cache-Control", "no-store");
        const v = c.req.valid("query");
        const r = deps().transcript(c.req.param("id"), {
          ...(v.before !== undefined ? { before: v.before } : {}),
          ...(v.after !== undefined ? { after: v.after } : {}),
          ...(v.limit !== undefined ? { limit: Number(v.limit) } : {}),
        });
        return r ? c.json(r) : c.json({ error: "not_found" }, 404);
      })
      // Turnlane から答える（D-238）: 待ちの中身（問いの全文は表示の瞬間に読む。保存しない）と届け先。no-store
      .get("/work-items/:id/wait", async (c) => {
        c.header("Cache-Control", "no-store");
        const w = await deps().answerer.wait(c.req.param("id"));
        return w ? c.json(w) : c.json({ error: "not_found" }, 404);
      })
      // 次の指示（Issue #9）: 待ちの無いセッションに、答えると同じ口で届ける。送る前の条件を満たさなければ 409（理由の言葉）。
      // 文は保存しない（ログは文字数と届け先の種類だけ）
      .post("/work-items/:id/instruct", zValidator("json", instructInput, invalid), async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(await deps().answerer.instruct(c.req.param("id"), c.req.valid("json")));
      })
      // 答えをその端末のタブに文字として届ける。答えの文は保存しない（ログは文字数と届け先の種類だけ）
      .post("/work-items/:id/answer", zValidator("json", answerInput, invalid), async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(await deps().answerer.answer(c.req.param("id"), c.req.valid("json")));
      })
      // 保存した待ちの中身（ADR 0018、D-218）: 件数と、消す操作
      .get("/stored-detail", (c) => c.json(deps().storedDetail()))
      .delete("/stored-detail", (c) => c.json(deps().clearStoredDetail()))
      .patch("/work-items/:id", zValidator("json", patchWorkItemInput, invalid), (c) => {
        const b = c.req.valid("json");
        deps().ops.patchWorkItem(c.req.param("id"), {
          ...(b.titleUser !== undefined ? { titleUser: b.titleUser } : {}),
          ...(b.hidden !== undefined ? { hidden: b.hidden } : {}),
          ...(b.manualDone !== undefined ? { manualDone: b.manualDone } : {}),
        });
        return c.json({ ok: true });
      })
      // AI カードを別の AI カードへ落とした統合（m2-api 19章）
      .post("/work-items/:id/merge", zValidator("json", mergeWorkItemInput, invalid), (c) => {
        const d = deps();
        d.ops.mergeWorkItem(c.req.param("id"), c.req.valid("json").intoId);
        return c.json({ rev: d.meta().rev, ok: true });
      })
      // リセット前の上限待ちの対応不要（自分の番の画面の「後で」。m2-api 2.3）: 明けた後の「再開できる」を出さない
      .post("/work-items/:id/dismiss-limit", (c) => {
        const d = deps();
        return c.json({
          rev: d.meta().rev,
          followUp: fuView(d.ops.dismissLimit(c.req.param("id"))),
        });
      })
      // 自分の番に戻す（u・ホバー・右クリック。m2-api 2.3）: 閉じた行・問い返し中の行を open に。手で閉じるか新しい記録が
      // 来るまで残る。followUpId を省けばカードの問い返し中の行 → 最後に閉じた行 → 無ければ返答タスクを作る
      .post("/work-items/:id/back-to-turn", zValidator("json", backToTurnInput, invalid), (c) => {
        const d = deps();
        const r = d.ops.backToTurnItem(c.req.param("id"), c.req.valid("json").followUpId);
        return c.json({ rev: d.meta().rev, followUp: fuView(r.row), changed: r.changed });
      })
      // AI カードの y: 返答タスクを手で作る（D-066 (2)。phase0-plan 3.3）
      .post("/work-items/:id/reply-task", (c) => {
        const d = deps();
        const r = d.ops.createReplyTask(c.req.param("id"));
        return c.json(
          {
            rev: d.meta().rev,
            followUp: r.row ? fuView(r.row) : null,
            created: r.created,
            taskId: r.taskId,
          },
          r.created ? 201 : 200,
        );
      })
      .get("/open/options", zValidator("query", openQuery, invalid), (c) =>
        c.json(deps().opener.options(ref(c.req.valid("query")))),
      )
      .get("/open/apps", (c) => c.json(deps().opener.apps()))
      .post("/open", zValidator("json", openInput, invalid), async (c) => {
        const b = c.req.valid("json");
        return c.json(
          await deps().opener.open({ ...ref(b), ...(b.action ? { action: b.action } : {}) }),
        );
      })
      .get("/queue", (c) => {
        const d = deps();
        return c.json({
          ...d.meta(),
          items: d.queue(),
          grace: d.graceQueue?.() ?? [],
          limitWaits: d.limitQueue?.() ?? [],
          ...d.queueExtras(),
          desktopNotifier: desktopNotifier(),
          focus: focus()?.queueFocus() ?? null,
        } satisfies QueueResponse);
      })
      // AI の画面（ux-mvp 4.19）: 生きている AI 項目の候補。節への振り分けは画面（core の liveSections）
      .get("/ai/live", async (c) => {
        const d = deps();
        return c.json({
          ...d.meta(),
          items: (await d.live?.()) ?? [],
          plans: d.plans?.() ?? [],
        } satisfies AiLiveResponse);
      })
      // 離れていた間のまとめ（ux-mvp 4.13、D-214 (2)）。保存は閉じた印だけ。通知は出さない
      .get("/away", async (c) => {
        c.header("Cache-Control", "no-store");
        return c.json(await deps().away());
      })
      .post(
        "/away/dismiss",
        zValidator("json", z.object({ key: z.string().regex(/^\d{1,16}$/) }).strict(), invalid),
        (c) => {
          deps().dismissAway(c.req.valid("json").key);
          return c.json({ ok: true });
        },
      )
      // メニューバーの件数（desktop-shell.md 4.1）。サイドバー・タブタイトルと同じ数（visibleQueue）
      .get("/queue/summary", (c) => {
        const d = deps();
        const update = updateMenu();
        return c.json({
          ...queueSummary(d.queue()),
          rev: d.meta().rev,
          ...(focus()?.summaryExtras() ?? {}),
          ...(update ? { update } : {}),
        } satisfies QueueSummaryResponse);
      })
      .post("/follow-ups/bulk-dismiss", zValidator("json", bulkInput, invalid), (c) =>
        c.json({ dismissed: deps().ops.bulkDismiss(c.req.valid("json").ids) }),
      )
      .post("/follow-ups/:id/engage", (c) => c.json(fuView(deps().ops.engage(c.req.param("id")))))
      .post("/follow-ups/:id/snooze", zValidator("json", snoozeInput, invalid), (c) => {
        const b = c.req.valid("json");
        // 「明日朝」はクライアントが決めずにサーバーに任せる（m2-api.md 2.2）
        const until = b.preset !== undefined ? deps().snoozeUntil(b.preset) : b.until;
        if (typeof until !== "number") bad("until is required");
        return c.json(fuView(deps().ops.snooze(c.req.param("id"), until)));
      })
      .post("/follow-ups/:id/dismiss", (c) => c.json(fuView(deps().ops.dismiss(c.req.param("id")))))
      .post("/follow-ups/:id/complete", (c) =>
        c.json(fuView(deps().ops.complete(c.req.param("id")))),
      )
      // 手での完了の取り消し（⌘Z。D-139 (3)）
      .post("/follow-ups/:id/reopen", (c) => c.json(fuView(deps().ops.reopen(c.req.param("id")))))

      .get("/sources", (c) => c.json({ sources: deps().sources(), ...deps().ingestStatus() }))
      .patch("/sources/:id", async (c) => {
        const b = await body(c);
        const p: {
          enabled?: boolean;
          excludeGlobs?: string[];
          includeGlobs?: string[];
          profileLabel?: string;
        } = {};
        if (b.enabled !== undefined)
          p.enabled = typeof b.enabled === "boolean" ? b.enabled : bad("enabled");
        const ex = strList(b.excludeGlobs, "excludeGlobs");
        if (ex) p.excludeGlobs = ex;
        const inc = strList(b.includeGlobs, "includeGlobs");
        if (inc) p.includeGlobs = inc;
        if (b.profileLabel !== undefined)
          p.profileLabel =
            typeof b.profileLabel === "string" ? b.profileLabel : bad("profileLabel");
        deps().patchSource(c.req.param("id"), p);
        return c.json({ ok: true });
      })
      .post("/sources/rescan", async (c) => {
        await deps().rescan();
        return c.json({ ok: true });
      })
      .post("/admin/reingest", async (c) => {
        const b = await body(c);
        const source = typeof b.source === "string" ? b.source : undefined;
        await deps().reingest(source);
        return c.json({ ok: true });
      })
      .post("/admin/rederive", async (c) => {
        const b = await body(c);
        const since = b.waitSince;
        if (since !== undefined && (typeof since !== "string" || !isLocalDate(since)))
          bad("waitSince must be YYYY-MM-DD");
        return c.json(deps().rederive(since ? { waitSince: since as string } : {}));
      })
  );
}
