/**
 * turnlane mcp: stdio の MCP サーバ（phase0-plan 3.5、M2-10）。デーモンの HTTP API を叩くだけで、DB を直接開かない。
 * - 改行区切りの JSON-RPC 2.0（MCP の stdio トランスポート）
 * - MCP からの書き込みは本人の「操作」に数えない（x-turnlane-client を付けない。W22）
 * - add_task は source=mcp、source_ref=mcp:<clientInfo.name>:<cwd>。既定は Inbox。source と external_id は
 *   両方指定か両方省略（片方だけはエラー）で、指定時は (source, external_id) で冪等
 * - 削除・一括更新のツールは作らない（安全設計）。会話本文は受け取らない・返さない
 * - ask_user（ADR 0022）は答えが来るまで返らないので、メッセージは並行に処理する（待っている間もほかの呼び出しに答える）。
 *   notifications/cancelled で、その呼び出しを取り消す（応答は送らない）
 */
import { createInterface } from "node:readline";
import { aiWorkState, baseUrl, readToken, type TurnlanePaths, VERSION } from "@turnlane/core";
import type {
  BoardResponse,
  FreeSlotsResponse,
  InboxResponse,
  OffTurn,
  QueueResponse,
  ReportResponse,
  TaskDetailResponse,
  TaskView,
  TaskWriteResponse,
} from "@turnlane/core/api";
import { dayDiff, shiftByDays } from "@turnlane/core/web";
import type { CliEnv } from "../env.ts";
import {
  ASK_USER_DESCRIPTION,
  ASK_USER_SCHEMA,
  AskToolError,
  type CallContext,
  runAskUser,
} from "./mcp-ask.ts";
import { titleOf } from "./tasks.ts";

type Json = Record<string, unknown>;

interface Tool {
  name: string;
  description: string;
  inputSchema: Json;
  run: (args: Json, ctx: McpContext, call: CallContext) => Promise<unknown>;
}

export interface McpContext {
  paths: TurnlanePaths;
  client: string;
  cwd: string;
  /** 呼んだ AI のプロセス（このプロセスの親）。ask_user をその AI のセッションのカードに付ける */
  pid?: number | null;
}

/** MCP のツールからデーモンを呼ぶ（Bearer のみ。本人の操作には数えない） */
async function api<T>(
  ctx: McpContext,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl(ctx.paths.port)}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${readToken(ctx.paths.tokenPath)}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    const code = (data as { error?: string } | null)?.error ?? `http_${res.status}`;
    const field = (data as { field?: string } | null)?.field;
    throw new McpToolError(field ? `${code}: ${field}` : code);
  }
  return { status: res.status, data: data as T };
}

export class McpToolError extends Error {}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function brief(t: TaskView) {
  return {
    id: t.id,
    title: titleOf(t),
    status: t.status,
    date: t.scheduledDate,
    estimate_min: t.estimateMin,
    source: t.origin.externalSource ?? t.origin.source,
  };
}

async function today(ctx: McpContext): Promise<string> {
  return (await api<InboxResponse>(ctx, "GET", "/api/inbox")).data.today;
}

async function dayInfo(ctx: McpContext, date: string) {
  const b = (await api<BoardResponse>(ctx, "GET", `/api/board?from=${date}&to=${date}`)).data;
  const d = b.days[0];
  const q = (await api<QueueResponse>(ctx, "GET", "/api/queue")).data;
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    date,
    events: (d?.events ?? []).map((e) => ({
      title: e.title,
      start: iso(e.start),
      end: iso(e.end),
    })),
    tasks: (d?.tasks ?? []).map(brief),
    time_blocks: (d?.timeBlocks ?? []).map((x) => ({
      task_id: x.taskId,
      start: iso(x.start),
      end: iso(x.end),
    })),
    free_ms: d?.totals.freeMs ?? 0,
    planned_ms: d?.totals.plannedMs ?? 0,
    your_turn: q.items.filter((x) => x.followUps.some((f) => f.status === "open")).length,
  };
}

/**
 * 空き枠（GET /api/free-slots。m2-api.md 46 章）: 計画の窓（計画の目安。今日は今より後。D-106）から予定と時間ブロックを
 * 引いたもの。デイビューの空き枠と同じ決まり（15 分単位）。date だけなら今までどおりその日（最低 15 分）、from・to・days
 * なら期間（最低 30 分）。どちらも日ごとの枠と貼る文（text。時刻だけで予定の題は入れない）を返す
 */
async function freeSlots(ctx: McpContext, a: Json) {
  const date = str(a.date);
  const from = str(a.from);
  const to = str(a.to);
  const days = num(a.days);
  const ranged = from !== undefined || to !== undefined || days !== undefined;
  if (date !== undefined && ranged)
    throw new McpToolError("give date, or from with to or days, not both");
  const min = num(a.min_minutes) ?? (ranged || date === undefined ? 30 : 15);
  const lang = a.lang === "en" || a.lang === "ja" ? a.lang : undefined;
  const q = new URLSearchParams({
    ...(date !== undefined ? { from: date, to: date } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(days !== undefined ? { days: String(Math.round(days)) } : {}),
    min: String(Math.round(min)),
    ...(lang ? { lang } : {}),
    ...(a.include_timezone === true ? { tz: "1" } : {}),
  });
  const r = (await api<FreeSlotsResponse>(ctx, "GET", `/api/free-slots?${q}`)).data;
  const slot = (s: { start: number; end: number }) => ({
    start: new Date(s.start).toISOString(),
    end: new Date(s.end).toISOString(),
    minutes: Math.round((s.end - s.start) / 60_000),
  });
  const out = r.days.map((d) => ({ date: d.date, slots: d.slots.map(slot) }));
  return {
    from: r.from,
    to: r.to,
    timezone: r.tz,
    min_minutes: r.minMinutes,
    // date だけの呼び方（今までの形）: その日の枠
    ...(date !== undefined ? { slots: out[0]?.slots ?? [] } : {}),
    days: out,
    text: r.text,
  };
}

export const TOOLS: Tool[] = [
  {
    name: "add_task",
    description:
      "Add a task to Turnlane (goes to the Inbox unless a date is given). Pass source and external_id together to make it idempotent.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        estimate_min: { type: "number" },
        project: { type: "string" },
        notes: { type: "string" },
        source: {
          type: "string",
          description: "lowercase id of the external service, e.g. github",
        },
        external_id: { type: "string" },
        url: { type: "string" },
      },
      required: ["title"],
    },
    run: async (a, ctx) => {
      const title = str(a.title);
      if (!title) throw new McpToolError("title is required");
      const source = str(a.source);
      const externalId = str(a.external_id);
      if ((source === undefined) !== (externalId === undefined))
        throw new McpToolError("source and external_id must be given together");
      const r = await api<TaskWriteResponse>(ctx, "POST", "/api/tasks", {
        title,
        ...(str(a.project) ? { projectName: a.project } : {}),
        source: "mcp",
        client: ctx.client,
        cwd: ctx.cwd,
        ...(str(a.date) ? { date: a.date } : {}),
        ...(num(a.estimate_min) !== undefined
          ? { estimateMin: Math.round(a.estimate_min as number) }
          : {}),
        ...(str(a.notes) ? { notes: a.notes } : {}),
        ...(source && externalId
          ? { external: { source, id: externalId, ...(str(a.url) ? { url: a.url } : {}) } }
          : {}),
      });
      return {
        task: r.data.task ? brief(r.data.task) : null,
        created: r.data.created ?? false,
        ...(r.data.skipped ? { skipped: r.data.skipped } : {}),
      };
    },
  },
  {
    name: "list_tasks",
    description:
      'List tasks for a date (default today), the Inbox with date "inbox", or with date "past" the tasks left as todo or doing on days before today (newest date first; each task keeps its own date).',
    inputSchema: {
      type: "object",
      properties: { date: { type: "string" }, include_done: { type: "boolean" } },
    },
    run: async (a, ctx) => {
      let tasks: TaskView[];
      if (a.date === "inbox")
        tasks = (await api<InboxResponse>(ctx, "GET", "/api/inbox")).data.tasks;
      else if (a.date === "past") {
        const t = await today(ctx);
        const col = (await api<BoardResponse>(ctx, "GET", `/api/board?from=${t}&to=${t}`)).data
          .days[0];
        tasks = (col?.pastRemaining ?? []).flatMap((g) => g.tasks);
      } else {
        const date = str(a.date) ?? (await today(ctx));
        tasks =
          (await api<BoardResponse>(ctx, "GET", `/api/board?from=${date}&to=${date}`)).data.days[0]
            ?.tasks ?? [];
      }
      return {
        tasks: tasks.filter((t) => a.include_done === true || t.status !== "done").map(brief),
      };
    },
  },
  {
    name: "get_today",
    description:
      "Today's events, tasks, time blocks, free time and the number of items waiting on the user.",
    inputSchema: { type: "object", properties: {} },
    run: async (_a, ctx) => dayInfo(ctx, await today(ctx)),
  },
  {
    name: "get_day",
    description: "Same as get_today for any date.",
    inputSchema: { type: "object", properties: { date: { type: "string" } }, required: ["date"] },
    run: async (a, ctx) => dayInfo(ctx, str(a.date) ?? (await today(ctx))),
  },
  {
    name: "get_free_slots",
    description:
      "Free time: your planned hours (the plan guide in settings) minus busy events and time blocks, in 15-minute steps; today only after now. Pass date for one day (slots, at least 15 min by default), or from with to or days for a range (up to 31 days, both ends included; with no dates, today and the next 6 days; at least 30 min by default). Days without planned hours or free time are left out. Returns the slots per day and text: one line per day with times only (no event titles, places or calendar names), ready to paste when someone asks when you are free. lang picks the language of text (default: the app's language); include_timezone adds a time zone line.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD. One day" },
        from: { type: "string", description: "YYYY-MM-DD. First day of the range (default today)" },
        to: { type: "string", description: "YYYY-MM-DD. Last day of the range (included)" },
        days: { type: "number", description: "Number of days from from (1-31, default 7)" },
        min_minutes: { type: "number", description: "Shortest slot to include (15-1440)" },
        lang: { type: "string", enum: ["en", "ja"] },
        include_timezone: { type: "boolean" },
      },
    },
    run: async (a, ctx) => freeSlots(ctx, a),
  },
  {
    name: "schedule_task",
    description: "Move a task to a date; with start (HH:MM) also place it on the timeline.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        date: { type: "string" },
        start: { type: "string" },
        duration_min: { type: "number" },
      },
      required: ["task_id", "date"],
    },
    run: async (a, ctx) => {
      const id = str(a.task_id);
      const date = str(a.date);
      if (!id || !date) throw new McpToolError("task_id and date are required");
      // タスクの時間ブロックは1つ（ボードの DnD・キーの移動と同じ。m2-api 14章）。新しく作り足さず、今のブロックを動かす。
      // 以前は作り足していたので、前の日付・時刻のブロックが残ることがある。それは消さずに残す（削除のツールは作らない）
      const before = (await api<TaskDetailResponse>(ctx, "GET", `/api/tasks/${id}`)).data;
      const current = before.blocks.at(-1) ?? null;
      const r = await api<TaskWriteResponse>(ctx, "POST", `/api/tasks/${id}/move`, { date });
      const start = str(a.start);
      if (!(start && /^\d{1,2}:\d{2}$/.test(start))) {
        // 日付だけ変えたら、時間に置いたタスクは同じ時刻のまま日をずらす
        const from = before.task.scheduledDate;
        if (current && from && from !== date) {
          const n = dayDiff(from, date);
          await api(ctx, "PATCH", `/api/time-blocks/${current.id}`, {
            startAt: shiftByDays(current.start, n, before.tz),
            endAt: shiftByDays(current.end, n, before.tz),
          });
        }
      } else {
        const b = (await api<BoardResponse>(ctx, "GET", `/api/board?from=${date}&to=${date}`)).data;
        const d = b.days[0];
        if (!d) throw new McpToolError("bad_date");
        const [h, m] = start.split(":").map(Number) as [number, number];
        // その論理日の 0:00（暦の時間軸ではなく、日付区切りより前の時刻は翌日として置く）
        const base = d.logical.start - b.dayBoundary * 60_000;
        let at = base + (h * 60 + m) * 60_000;
        if (h * 60 + m < b.dayBoundary) at += 86_400_000;
        const dur = (num(a.duration_min) ?? r.data.task?.estimateMin ?? 30) * 60_000;
        if (current)
          await api(ctx, "PATCH", `/api/time-blocks/${current.id}`, {
            startAt: at,
            endAt: at + dur,
          });
        else
          await api(ctx, "POST", "/api/time-blocks", { taskId: id, startAt: at, endAt: at + dur });
      }
      return { task: r.data.task ? brief(r.data.task) : null };
    },
  },
  {
    name: "complete_task",
    description: "Complete a task by task_id, or by source + external_id.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        source: { type: "string" },
        external_id: { type: "string" },
      },
    },
    run: async (a, ctx) => {
      let id = str(a.task_id);
      if (!id) {
        const source = str(a.source);
        const ext = str(a.external_id);
        if (!source || !ext) throw new McpToolError("task_id or source + external_id is required");
        const r = await api<{ task: TaskView }>(
          ctx,
          "GET",
          `/api/tasks/by-external?source=${encodeURIComponent(source)}&id=${encodeURIComponent(ext)}`,
        );
        id = r.data.task.id;
      }
      const r = await api<TaskWriteResponse>(ctx, "POST", `/api/tasks/${id}/complete`);
      return { task: r.data.task ? brief(r.data.task) : null };
    },
  },
  {
    name: "list_your_turn",
    description:
      "AI work items waiting on the user (permission, question, PR review, error, resume after the usage limit).",
    inputSchema: { type: "object", properties: {} },
    run: async (_a, ctx) => {
      const q = (await api<QueueResponse>(ctx, "GET", "/api/queue")).data;
      return {
        items: q.items
          .filter((x) => x.followUps.some((f) => f.status === "open"))
          .map((x) => ({
            title: x.title,
            status: x.status,
            repo: x.repoRoot?.split("/").at(-1) ?? null,
            branch: x.branch,
            // 上限待ちが明けた後の再開は resume_limit（新しい値。中身は resume_error の行）
            kinds: x.followUps.map((f) => (f.limit ? "resume_limit" : f.kind)),
            waiting_min: Math.round((q.now - x.waitingSince) / 60_000),
          })),
      };
    },
  },
  {
    name: "get_ai_work",
    description:
      "AI work items (title, status, AI time) for a date. No conversation text is stored. " +
      "An item that is not on the user's Your turn is never returned as your_turn or needs_input: it is done with a reason " +
      "(handled = the user already dealt with it; grace = it asked and becomes Your turn after the grace period; " +
      "pr_open, edits or hook:stop = the AI finished). A done item with reason rate_limit stopped at the usage limit and can be resumed once it resets. To tell the user how many items wait on them, use get_today or list_your_turn.",
    inputSchema: { type: "object", properties: { date: { type: "string" } } },
    run: async (a, ctx) => {
      const date = str(a.date) ?? (await today(ctx));
      const r = await api<{
        days: {
          items: {
            title: string | null;
            status: string;
            reason: string | null;
            offTurn?: OffTurn;
            aiMs: number;
          }[];
        }[];
      }>(ctx, "GET", `/api/work-items?date=${date}&days=1`);
      return {
        items: (r.data.days[0]?.items ?? []).map((x) => {
          // 自分の番に無い your_turn・needs_input は完了の側の状態と理由（ADR 0028 の offTurn）、利用上限で止まったものは
          // done・rate_limit（画面の「利用上限」）。画面・CLI と同じ判定（core の aiWorkState）
          const s = aiWorkState(x);
          return {
            title: x.title,
            status: s?.status ?? x.status,
            ...(s ? { reason: s.reason } : {}),
            ai_min: Math.round(x.aiMs / 60_000),
          };
        }),
      };
    },
  },
  {
    name: "report_ai_work",
    description:
      "Report the state of work done by your own script or agent so it shows in Turnlane next to Claude Code and Codex. " +
      "Send scheduled with at for a planned run, started when you begin, waiting when you need the user (it shows on their Your turn right away), and done or error at the end. " +
      "Same fields as `turnlane ai report`. Text is cut to short limits; do not send secrets or whole conversations.",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "your lowercase id (2-32 of a-z, 0-9, _), e.g. myscript",
        },
        id: { type: "string", description: "id of this piece of work, unique within source" },
        state: {
          type: "string",
          enum: ["scheduled", "started", "running", "waiting", "done", "error"],
          description: "scheduled = will start at `at` and is not running yet",
        },
        title: { type: "string", description: "short title (needed on the first report)" },
        project: { type: "string", description: "project name (created if missing)" },
        wait: {
          type: "object",
          description: "required when state is waiting",
          properties: {
            kind: { type: "string", enum: ["question", "permission"] },
            text: { type: "string" },
            options: { type: "array", items: { type: "string" } },
            label: { type: "string" },
          },
          required: ["kind", "text"],
        },
        error: {
          type: "object",
          properties: { kind: { type: "string" } },
          required: ["kind"],
        },
        url: { type: "string", description: "where the user answers (http(s) or an app URL)" },
        at: {
          type: "number",
          description: "epoch ms of the event (default now); for scheduled, when it will start",
        },
        client_id: {
          type: "string",
          description: "idempotency key (UUIDv7); one is added if missing",
        },
      },
      required: ["source", "id", "state"],
    },
    run: async (a, ctx) => {
      const body = { ...a, client_id: str(a.client_id) ?? Bun.randomUUIDv7() };
      const r = await api<ReportResponse>(ctx, "POST", "/api/ai/reports", body);
      return { accepted: true, work_item_id: r.data.workItemId, queued: r.data.queued };
    },
  },
  {
    name: "ask_user",
    description: ASK_USER_DESCRIPTION,
    inputSchema: ASK_USER_SCHEMA,
    run: (a, ctx, call) => runAskUser(a, { ...ctx, pid: ctx.pid ?? null }, call),
  },
  {
    name: "get_daily_report",
    description:
      "The daily note in Markdown for a date (default today). Past days are the note saved at the day boundary.",
    inputSchema: { type: "object", properties: { date: { type: "string" } } },
    run: async (a, ctx) => {
      const date = str(a.date) ?? "today";
      const r = await api<{
        markdown?: string;
        exportMarkdown?: string;
        saved?: boolean;
        error?: string;
      }>(ctx, "GET", `/api/reports/daily/${encodeURIComponent(date)}`);
      if (r.status !== 200 || typeof r.data.markdown !== "string")
        throw new McpToolError(r.data.error ?? `http_${r.status}`);
      // AI 要約がある日は先頭に Summary を付けたもの（M4-6）
      return {
        date,
        saved: r.data.saved === true,
        markdown: r.data.exportMarkdown ?? r.data.markdown,
      };
    },
  },
];

const NO_CALL: CallContext = { signal: new AbortController().signal, progress: () => {} };

/** 1つの JSON-RPC メッセージを処理する（通知なら null） */
export async function handleMessage(
  msg: Json,
  state: { ctx: McpContext },
  call: CallContext = NO_CALL,
): Promise<Json | null> {
  const id = msg.id as string | number | undefined;
  const method = msg.method as string | undefined;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });
  if (id === undefined) return null; // 通知（notifications/initialized など）
  switch (method) {
    case "initialize": {
      const p = (msg.params ?? {}) as { protocolVersion?: string; clientInfo?: { name?: string } };
      const name = p.clientInfo?.name;
      if (typeof name === "string" && /^[\w.@/-]{1,64}$/.test(name)) state.ctx.client = name;
      return reply({
        protocolVersion: p.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "turnlane", version: VERSION },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case "tools/call": {
      const p = (msg.params ?? {}) as { name?: string; arguments?: Json };
      const tool = TOOLS.find((t) => t.name === p.name);
      if (!tool) return fail(-32602, `unknown tool: ${p.name}`);
      try {
        const out = await tool.run(p.arguments ?? {}, state.ctx, call);
        return reply({
          content: [{ type: "text", text: JSON.stringify(out) }],
          structuredContent: out,
        });
      } catch (e) {
        const message =
          e instanceof McpToolError || e instanceof AskToolError
            ? e.message
            : e instanceof Error && /fetch|connect/i.test(e.message)
              ? "daemon_not_running"
              : "error";
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${method}`);
  }
}

/**
 * stdio の読み書き（並行）。リクエストごとに処理を走らせ、終わった順に応答を 1 行ずつ書く。notifications/cancelled は
 * その呼び出しを取り消す（応答は書かない）。入力が閉じたら（AI が終わった）、待っている呼び出しを取り消してから終える
 */
export async function serveMcp(
  input: NodeJS.ReadableStream,
  write: (line: string) => void,
  state: { ctx: McpContext },
): Promise<void> {
  const inflight = new Map<string, { abort: AbortController; done: Promise<void> }>();
  const keyOf = (id: unknown) => JSON.stringify(id ?? null);
  const rl = createInterface({ input });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "parse error" },
        }),
      );
      continue;
    }
    if (msg.method === "notifications/cancelled") {
      const rid = (msg.params as { requestId?: unknown } | undefined)?.requestId;
      inflight.get(keyOf(rid))?.abort.abort();
      continue;
    }
    if (msg.id === undefined) continue; // ほかの通知（notifications/initialized など）
    const key = keyOf(msg.id);
    const abort = new AbortController();
    const token = ((msg.params as { _meta?: { progressToken?: unknown } } | undefined)?._meta
      ?.progressToken ?? null) as string | number | null;
    let n = 0;
    const call: CallContext = {
      signal: abort.signal,
      progress: (message) => {
        if (token === null || abort.signal.aborted) return;
        n += 1;
        write(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "notifications/progress",
            params: { progressToken: token, progress: n, message },
          }),
        );
      },
    };
    const done = handleMessage(msg, state, call)
      .then((out) => {
        // 取り消した呼び出しには応答を書かない（MCP の取り消し）
        if (out && !abort.signal.aborted) write(JSON.stringify(out));
      })
      .catch(() => {})
      .finally(() => {
        if (inflight.get(key)?.abort === abort) inflight.delete(key);
      });
    inflight.set(key, { abort, done });
  }
  // 入力が閉じた: 待っている呼び出し（ask_user）を取り消し、Turnlane の問いを閉じてから終える（上限 3 秒）
  for (const x of inflight.values()) x.abort.abort();
  await Promise.race([
    Promise.all([...inflight.values()].map((x) => x.done)),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
}

export async function mcpCommand(env: CliEnv): Promise<number> {
  const state = {
    ctx: {
      paths: env.paths,
      client: "unknown",
      cwd: process.cwd(),
      pid: process.ppid > 1 ? process.ppid : null,
    },
  };
  await serveMcp(process.stdin, (l) => process.stdout.write(`${l}\n`), state);
  return 0;
}
