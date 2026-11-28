/**
 * 拡張点（デーモン側。ADR 0015）。拡張はビルドのときに組み込む（scripts/build.ts --ext <dir>）。公開のビルドでは一覧が空。
 *
 * 拡張のモジュールは、`DaemonExtHost` を受け取って `DaemonExtension` を返す関数を default export する。実行時に import して
 * よいのは型だけ（`import type`）で、zod などの実体は host から受け取る（拡張のリポジトリの依存とデーモンの依存を分けるため）。
 *
 * 拡張点の名前は機能に寄せず一般的にする（launcher・presence・calendar・notify・review・ai・power・day）。
 * 本体は「拡張が使えるか」を判定しない。判定が要るなら拡張の中で行う
 */
import type { Database } from "bun:sqlite";
import type { MetaOnlyLogger } from "@turnlane/collectors";
import type { Clock, ExtMigration, FolderTrust, MutateCtx, TurnlaneSettings } from "@turnlane/core";
import type {
  AiLaunchInput,
  AiLaunchOptions,
  AiLaunchResult,
  AiLaunchTool,
  AnswerInput,
  AnswerResult,
  AskAnswerInput,
  AskAnswerResponse,
  AskFigureView,
  AskState,
  ClaudeLimits,
  CreateTaskInput,
  DayDetail,
  FreeSlotsResponse,
  InstructCheck,
  InstructInput,
  InstructResult,
  Interval,
  QueueItem,
  TaskView,
  TimeBlockView,
  TranscriptPage,
  TranscriptQuery,
  WaitResponse,
  WorkCheckView,
  WorkDiffView,
  WorktreeCleanupResult,
} from "@turnlane/core/api";
import type { SummaryFailure } from "@turnlane/core/report";
import type { Hono } from "hono";
import type { z } from "zod";
import type { AiLaunchTrigger } from "../launch/service.ts";
import type { PowerState } from "./power.ts";

/** 拡張点の版（本体の core に置き、Web と共有する） */
export { EXT_API_VERSION } from "@turnlane/core";
export type { PowerState } from "./power.ts";

/** 拡張が受け取る実体（実行時の依存を host から渡す） */
export interface DaemonExtHost {
  apiVersion: number;
  z: typeof z;
}

export interface ExtStarted {
  stop(): void | Promise<void>;
}

export interface DaemonExtension {
  /** 小文字の英数字（2〜24文字）。設定のキー `ext.<id>.`、テーブル `ext_<id>_`、ルート `/api/ext/<id>/` に使う */
  id: string;
  apiVersion: number;
  /** 設定のキー（`ext.<id>.<名前>` の完全な名前 → 値の型）。turnlane config と /api/config で本体のキーと同じに扱う */
  configSchemas?: Record<string, z.ZodType>;
  /** 拡張のテーブル（`ext_<id>_` の接頭辞）。本体の連番とは別に、並びの順に1回だけ適用する */
  migrations?: ExtMigration[];
  /** `/api/ext/<id>/*` の下のルート。認証（Bearer・クッキー）は本体の /api と同じものを先に通す */
  routes?: (app: Hono, deps: ExtDeps) => void;
  /** デーモンの起動の最後に呼ぶ（タイマー等）。stop はデーモンの停止のときに呼ぶ */
  start?: (deps: ExtDeps) => ExtStarted | undefined;
}

/** 拡張のモジュールの default export */
export type DaemonExtensionFactory = (host: DaemonExtHost) => DaemonExtension;

/**
 * AI の1回の実行の結果。schema を渡し、CLI が構造化の出力に対応していれば json に検証済みの値（CLI が schema で検証したもの）。
 * 対応していない版では json は無く、text に応答の文がそのまま入る（呼び出し側が読み取る）
 */
export type OneShotResult =
  | { ok: true; text: string; json?: unknown }
  | { ok: false; failure: SummaryFailure };

/**
 * 人のいないときの起動（`launcher.launch` の `{ unattended: true }`）で、端末を開かなかったとき。何も作らない（worktree・起動の行）
 * - screen_locked: 画面がロックされていた（ロックが外れてからもう一度呼ぶ）
 * - not_opened: 端末を開けなかった（コピーには落とさない。起動の行は failed）
 */
export interface LaunchDeferred {
  outcome: "locked";
  reason: "screen_locked" | "not_opened";
}

/**
 * 拡張の部品の呼び出しの結果（ADR 0024）。失敗は対応する HTTP の API の状態コードと `{ error }` の言葉と同じ
 * （404 not_found、409 の理由、400 invalid_input、取り込みが動いていなければ 409 `ingestion is not running`）
 */
export type ExtResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: 400 | 404 | 409; error: string };

/** calendar.freeRange の問い（m2-api.md 46 章） */
export interface ExtFreeRangeQuery {
  from?: string;
  to?: string;
  days?: number;
  minMinutes?: number;
  lang?: "en" | "ja";
  /** 文の最後に時間帯の 1 行を足す（既定は足さない） */
  withTz?: boolean;
}

/** 時刻付きの予定の事実（題名・場所・参加者は渡さない） */
export interface ExtCalendarEvent {
  id: string;
  start: number;
  end: number;
  /** 会議（参加者か会議リンクがある。集中モードの対象と同じ判定） */
  meeting: boolean;
}

/**
 * 図つきの問い（ADR 0022・0025）の図の有無。中身は `ai.asks.figure` で 1 つずつ読む。bytes は中身（取り除く前）の
 * UTF-8 のバイト数。error は MCP のプロセスが読めなかった・大きすぎた図（画面は「図を読めませんでした」）
 */
export type ExtAskFigure = { bytes: number } | { error: "too_large" | "unreadable" };

/** 開いている図つきの問いの一覧の 1 件（`ai.asks.list`。中身は付けない） */
export interface ExtAskBrief {
  id: string;
  workItemId: string | null;
  /**
   * open = 答えを待っている。answered = 返した（AI 側の MCP のプロセスが受け取るまでの数秒〜1 分。受け取ると一覧から
   * 消える。カードはそれまで回答待ちのまま）
   */
  state: "open" | "answered";
  createdAt: number;
  answeredAt: number | null;
}

/**
 * 図つきの問い（`ai.asks.get`）。画面の `GET /api/asks/:id`（AskView）と同じで、図の中身の代わりに有無と大きさ。
 * question・context・options・explain は state が open の間だけ付く（閉じた・返した問いは状態と時刻だけ）
 */
export interface ExtAskView {
  id: string;
  workItemId: string | null;
  state: AskState;
  createdAt: number;
  /** 閉じた時刻（返した問いは返した時刻）。開いていれば null */
  closedAt: number | null;
  question?: string;
  context?: string;
  options?: {
    /** 1 始まり。`ai.asks.figure(id, n)` の n */
    n: number;
    /** 答えの choice に渡す名前 */
    label: string;
    description: string;
    recommended: boolean;
    figure?: ExtAskFigure;
  }[];
  /** 説明のページ（`ai.asks.figure(id, "explain")`） */
  explain?: ExtAskFigure;
}

/** 問いの状態が変わった（開いた・カードが決まった・返した・AI が受け取った・閉じた）。中身は付けない */
export interface ExtAskChange {
  id: string;
  workItemId: string | null;
  state: AskState;
  /** まだ一覧（`ai.asks.list`）に出る（開いている、または返したが AI がまだ受け取っていない） */
  live: boolean;
}

/**
 * 新しい予定の書き先（`calendar.eventTargets`。画面の予定の作成と同じ選択肢と既定）。中身（予定）は付けない。
 * state は予定を作れるか: ok = 作れる、unavailable = カレンダーの部品が無い（カレンダーを使わない起動）、
 * not_connected = ヘルパにつながっていない、no_access = カレンダーの許可が無い、helper_outdated = ヘルパが古い
 * （予定を作れない版）、no_calendar = 書き込めるカレンダーが無い
 */
export interface ExtEventTargets {
  state: "ok" | "unavailable" | "not_connected" | "no_access" | "helper_outdated" | "no_calendar";
  /** 既定の書き先（Calendar.app のデフォルトカレンダー。書き込めて、選択肢にあるときだけ。無ければ null） */
  defaultId: string | null;
  /** 書き先の選択肢（core の isEventTarget。アカウント・名前の順）。color はカレンダーアプリの色（#rrggbb か null） */
  calendars: { id: string; name: string; color: string | null }[];
}

/** `calendar.createEvent` で作った予定（題名は返さない。必要なら day.get で読む） */
export interface ExtCreatedEvent {
  id: string;
  /** 書いたカレンダー（calendar.id） */
  calendarId: string;
  start: number;
  end: number;
}

/** ExtDeps.tasks.update で変えられるもの */
export interface ExtTaskPatch {
  title?: string;
  notes?: string | null;
  estimateMin?: number | null;
  /** 置く日（論理日）。null は Inbox */
  date?: string | null;
}

/** 本体が拡張に渡す部品 */
export interface ExtDeps {
  id: string;
  /** DB。拡張が書いてよいのは自分のテーブル（ext_<id>_）と自分の設定だけ。本体のテーブルは読むだけにする */
  sqlite: Database;
  mutate: MutateCtx;
  clock: Clock;
  logger: MetaOnlyLogger;
  /** 拡張用のディレクトリ（`<データ>/ext/<id>`。0700 で作る） */
  dataDir: string;
  settings: {
    /** 設定の値（本体・拡張のどちらのキーも読める） */
    get<T = unknown>(key: string): T | undefined;
    /** 拡張のキー（`ext.<id>.*`）だけ書ける。値は configSchemas で検証する */
    set(key: string, value: unknown): unknown;
    /** 本体の設定（タイムゾーン・日付の区切り・稼働曜日など） */
    core(): TurnlaneSettings;
  };
  events: {
    /** Web に知らせる（SSE の `ext` イベント。Web は `["ext", id]` のキャッシュを取り直す）。データは載せない */
    publish(): void;
    /** 本体の SSE の種類（task・work_item・follow_up・calendar・settings・day_boundary など）を購読する */
    subscribe(l: (type: string) => void): () => void;
  };
  tasks: {
    /** add_task と同じ（source と externalId で冪等） */
    /** 同じ source・externalId のタスクを消していたら null（作り直さない） */
    create(input: CreateTaskInput): TaskView | null;
    get(id: string): TaskView | null;
    byExternal(source: string, externalId: string): TaskView | null;
    complete(id: string): void;
    /**
     * 完了を取り消す（画面の「元に戻す」と同じ。未完了に戻す）。followUps は完了で一緒に閉じた自分の番（開き直す）。
     * 完了していない・無い・消したタスクは null（完了していないタスクは何も変えずにそのまま返す）
     */
    reopen(id: string, o?: { followUps?: readonly string[] }): TaskView | null;
    /**
     * 題名・メモ・見積（分）・日付（null は Inbox）を変える（画面の編集と同じ）。渡したものだけ変える。
     * 無いタスク・消したタスクは null
     */
    update(id: string, patch: ExtTaskPatch): TaskView | null;
    /** タスクを消す（画面の削除と同じ。時間ブロックは残り、タスクと一緒に表示から消える）。無ければ何もしない */
    remove(id: string): void;
    /** タスクの時間ブロック（開始の順）。無いタスクは空 */
    blocks(id: string): TimeBlockView[];
  };
  /** 時間ブロック（Turnlane の中だけ。カレンダーには書かない。画面で時間に置くのと同じ） */
  timeBlocks: {
    /** タスクの時間ブロックを作る。無いタスクは例外 */
    create(b: { taskId: string; startAt: number; endAt: number }): TimeBlockView;
    /** 開始・終わりを変える。無いブロックは null */
    update(id: string, p: { startAt?: number; endAt?: number }): TimeBlockView | null;
    /** 外す。無ければ何もしない */
    remove(id: string): void;
  };
  /** 自分の番の一覧（画面と同じ） */
  queue(): QueueItem[];
  /**
   * 猶予中の問い（GET /api/queue の grace。D-245）: AI が問いで止まったが、返答タスクがまだ無い（猶予の間）。行に grace が付き、
   * followUps は空。猶予が過ぎて返答タスクができたら queue() の行になる。画面は自分の番の一覧の末尾に薄く出す（件数・通知には
   * 入れない）。待ちの始まりの古い順（ADR 0028）
   */
  graceQueue(): QueueItem[];
  /** タスクから AI に頼む（ADR 0014）。デーモンが起動の部品を持たないとき（テスト等）は available() が false */
  launcher: {
    available(): boolean;
    options(taskId: string | null): Promise<AiLaunchOptions>;
    launch(input: AiLaunchInput, trigger: AiLaunchTrigger): Promise<AiLaunchResult>;
    /**
     * 人のいないときの起動。画面がロックされていれば何もせず `locked` を返す（ロック中に開ける端末では待たずに起動する。
     * waitsWhileLocked）。Orca は前面に出さずに開き、端末を開けなければコピーに落とさず `locked`（not_opened）を返す。
     * 呼び出し側は、ロックが外れてからもう一度呼べる
     */
    launch(
      input: AiLaunchInput,
      trigger: AiLaunchTrigger,
      o: { unattended: true },
    ): Promise<AiLaunchResult | LaunchDeferred>;
    /**
     * 人のいないときの起動が、画面のロック中に待つか（いまの端末の設定で決まる。Orca は待たない）。説明の文言を変えるのに使う。
     * 起動の部品が無いときは true
     */
    waitsWhileLocked(): boolean;
    /**
     * Claude Code がそのアカウントでフォルダを信頼しているか（設定のファイルの `projects[<パス>].hasTrustDialogAccepted` だけを
     * 読む。worktree は元のリポジトリ、git の中はリポジトリのルートまでの親も見る）。信頼していないと、対話モードの claude は
     * 「このフォルダを信頼しますか」で止まり、人のいないときの起動はセッションにならない。claudeAccount を省くと起動と同じ既定。
     * Codex・読めない・起動の部品が無いときは unknown
     */
    folderTrust(o: {
      repo: string;
      tool?: AiLaunchTool;
      claudeAccount?: string | null;
      taskId?: string | null;
    }): FolderTrust;
    /**
     * フォルダの信頼のために、いつもの端末でそのフォルダの claude を開く（前面に出す。信頼は人が選ぶ。本体は設定のファイルに
     * 書かない）。開けなければコマンドをコピーする
     */
    openForTrust(o: { repo: string; claudeAccount?: string | null }): Promise<{
      outcome: "opened" | "opened_copied" | "copied";
      app: string | null;
      command: string | null;
    }>;
    /**
     * 依頼の worktree と手元のブランチを捨てる（AI 詳細パネルの「worktree を消す」を確認の後に押したのと同じ。未コミットの
     * 変更・取り込まれていないコミットも消える）。タスク・PR・リモートのブランチには触らない。確認は呼び出し側の画面が出す。
     * worktree の無い依頼は removed: false（missing）
     */
    discard(launchId: string): Promise<WorktreeCleanupResult>;
  };
  /** 在席（ADR 0013） */
  presence: {
    spans(from: number, to: number): Interval[];
    /** 最後に Mac を使っていた時刻（在席の区間の終わり。記録が無ければ null） */
    lastActiveAt(): number | null;
  };
  calendar: {
    /** busy な時刻付きの予定（和集合） */
    busy(from: number, to: number): Interval[];
    /**
     * その日の空き枠（デイビューと同じ: 計画の目安の窓から busy な予定と時間ブロックを引いた区間。15分単位、今日は今より後。
     * 稼働日でない日は空）
     */
    freeSlots(date: string): Interval[];
    /**
     * 期間の空きと貼る文（`GET /api/free-slots` と同じ。m2-api.md 46 章）。日ごとの空き枠は freeSlots と同じ決まりで、
     * 最低の長さ（既定 30 分。15〜1440）に届く枠だけ、空きの無い日は入れない。期間は from（既定は今日）から to か
     * days（既定 7 日）まで、両端を含めて 31 日まで。文の言語の既定は設定の言語（「システム」なら英語）。
     * 予定の題・場所・カレンダー名は返さない。入力が合わなければ 400（bad_date・bad_range・too_long・bad_min）
     */
    freeRange(q?: ExtFreeRangeQuery): ExtResult<FreeSlotsResponse>;
    /** 稼働日か（設定の稼働曜日と、祝日のカレンダーの祝日） */
    isWorkday(date: string): boolean;
    /** busy な時刻付きの予定（終日・取り消し・自分の時間ブロックは除く）。開始の順 */
    events(from: number, to: number): ExtCalendarEvent[];
    /** 新しい予定の書き先と、予定を作れるか（画面の予定の作成と同じ選択肢・既定） */
    eventTargets(): ExtEventTargets;
    /**
     * 予定を作る（画面の予定の作成 `POST /api/calendar-events` と同じ検証・書き方。ヘルパが EventKit で書く。ADR 0012）。
     * calendarId（eventTargets の id）を省くと Calendar.app のデフォルトカレンダー。終日の予定は作れない（画面と同じ）。
     * 400 invalid_input（題名が空・500 字を超える・終わりが始まりより前）、409 はヘルパの言葉（helper_not_connected・
     * helper_outdated・calendar_unavailable など）、カレンダーがまだ同期されていなければ 409 not_synced
     */
    createEvent(p: {
      title: string;
      start: number;
      end: number;
      calendarId?: string;
    }): Promise<ExtResult<ExtCreatedEvent>>;
    /**
     * 予定を消す（画面の削除 `DELETE /api/calendar-events/:id` と同じ。編集できる予定だけ）。
     * 404 not_found、409 は編集できない理由かヘルパの言葉
     */
    deleteEvent(id: string): Promise<ExtResult<{ ok: true }>>;
  };
  notify: {
    /**
     * 通知を止める条件を足す（閉店モード・集中モードの後に当てる）。止めたものは onHeld に渡す。返した関数で外す
     */
    hold(filter: (item: QueueItem) => boolean, onHeld?: (items: QueueItem[]) => void): () => void;
  };
  /** 確認支援（ADR 0014 の 7） */
  review: {
    check(launchId: string): Promise<WorkCheckView>;
    runTests(launchId: string): void;
    /**
     * 差分の中身: ファイルごとの追加・削除と、上限つきの抜粋（unified・前後2行）。範囲は check の差分と同じ。
     * maxFiles（既定 30・最大 200）・maxBytes（抜粋の上限。既定 12000・最大 64000）。git でない・分からなければ null
     */
    diff(
      launchId: string,
      o?: { maxFiles?: number; maxBytes?: number },
    ): Promise<WorkDiffView | null>;
  };
  /**
   * AI の作業（ADR 0024 の部品は transcript・instructCheck・instruct・wait・answer、ADR 0025 は asks）。本体はこれらを自分から呼ばない。
   * 読んだ文・送った文は本体の DB・ログ・SSE・MCP・エクスポートに入らない（拡張が渡された文をどう扱うかは拡張の責任）
   */
  ai: {
    /**
     * セッションの記録を範囲で読む。AI 項目の最後のセッションの記録（Claude Code）から、人の指示と AI の文の項目を古い順に
     * 返す（各項目に位置・役割・文・時刻・使ったツールの名前。thinking・ツールの引数と結果は出さない）。before も after も
     * 無ければ末尾から limit 件（1〜50。既定 20）。文は伏せ字の後に 8,000 字で切る。呼ぶたびに記録を読み、何も保存しない。
     * 設定「行に中身を出す」がオフなら off（読まない）。Codex・報告は unsupported。AI 項目が無ければ 404 not_found
     */
    transcript(workItemId: string, q?: TranscriptQuery): ExtResult<TranscriptPage>;
    /**
     * 次の指示を送れるか（`GET /api/work-items/:id/last-reply` の `instruct` と同じ判定。端末を探すのは、設定・プロセス・
     * 待ち・ターンの終わりの確かめが通った後だけ）。AI 項目が無ければ 404 not_found
     */
    instructCheck(workItemId: string): Promise<ExtResult<InstructCheck>>;
    /**
     * 次の指示を送る（`POST /api/work-items/:id/instruct` と同じ検証・確かめ・結果。送れなければ 409 と理由の言葉、入力が
     * 合わなければ 400 invalid_input）。文は保存しない
     */
    instruct(workItemId: string, input: InstructInput): Promise<ExtResult<InstructResult>>;
    /**
     * 待ちの中身と届け先（`GET /api/work-items/:id/wait` と同じ。問いの全文は呼んだ瞬間に読む）。カードに図つきの問いが
     * 開いていれば kind は none で `askUser` にその ID が付く（答えは下の `asks` で返す。ADR 0025）
     */
    wait(workItemId: string): Promise<ExtResult<WaitResponse>>;
    /**
     * 待ちに答える（`POST /api/work-items/:id/answer` と同じ 3 つの形 `{ text }`・`{ allow: true }`・`{ choices }`、同じ検証・
     * 確かめ・結果。待ちが閉じていれば 409 wait_closed で送らない）。答えは保存しない。図つきの問いには使えない（409 wait_closed）
     */
    answer(workItemId: string, input: AnswerInput): Promise<ExtResult<AnswerResult>>;
    /**
     * 図つきの問い（MCP の ask_user。ADR 0022・0025）。画面の `/api/asks/:id`・`/answer`・`/dismiss` と同じ関数・検証・
     * 閉じ方。中身はデーモンのメモリにだけあり、呼んだ瞬間に写して返す（本体は保存しない。拡張も保存しない）。
     * 取り込みが動いていなければ list は空、ほかは 409 `ingestion is not running`
     */
    asks: {
      /**
       * 開いている問い（返したが AI がまだ受け取っていないものを含む）を新しい順に。workItemId を渡せばそのカードだけ。
       * 自分の番（`queue()`）では、同じ問いが `followUps[].askUser` に出る
       */
      list(o?: { workItemId?: string }): ExtAskBrief[];
      /** 問いの本体（図の中身は付けない）。知らない問い（デーモンの再起動で消えた・控えの 1 時間を過ぎた）は 404 ask_not_found */
      get(askId: string): ExtResult<ExtAskView>;
      /**
       * 図の中身を 1 つ（which は案の n か "explain"）。web の枠と同じく外へ移る口を取り除いた静的な HTML / SVG（`{ html }`。
       * 1 つ 200 KB まで）、読めなかった図は `{ error }`。描くときは sandbox（スクリプトなし）と `FIGURE_CSP` の枠に入れ、
       * `ASK_FIGURE_VARS` の CSS 変数を渡す。404 ask_not_found・no_figure（その位置に図が無い）、409 ask_closed
       */
      figure(askId: string, which: number | "explain"): ExtResult<AskFigureView>;
      /**
       * 返す（画面の「返す」と同じ）。choice は案の label、note はメモ（4,000 字まで）。メモだけでもよい。
       * 400 invalid_input（知らない案・空・長すぎる）、404 ask_not_found、409 ask_closed（もう返した・閉じた・AI 側で
       * 打ち切られた。どれかは get の state で分かる）
       */
      answer(askId: string, input: AskAnswerInput): ExtResult<AskAnswerResponse>;
      /** 閉じる（画面の「閉じる」と同じ。返答タスクも対応不要にし、AI には dismissed）。404 ask_not_found、409 ask_closed */
      dismiss(askId: string): ExtResult<{ state: "dismissed" }>;
      /**
       * 問いの状態の変化を知る（ID・カード・状態だけ。本体の SSE には何も足さない）。返した関数で外す。
       * `events.subscribe` の follow_up でも開いた・閉じたは分かるが、返した瞬間と AI が受け取った瞬間はこちらでしか分からない
       */
      subscribe(l: (c: ExtAskChange) => void): () => void;
    };
    /** 利用者の claude / codex の CLI を1回だけ動かす（日報の要約と同じ起動の仕方。ツールなし・セッションを保存しない） */
    runOneShot(o: {
      tool: "claude_code" | "codex";
      input: string;
      timeoutMs?: number;
      /**
       * 応答の形（JSON Schema）。Claude は `--output-format json --json-schema`、Codex は `--output-schema` で渡し、
       * 結果の json に入る。CLI の版が対応していなければ渡さずに文で返す（json なし）
       */
      schema?: Record<string, unknown>;
      /**
       * Claude のアカウント（設定ディレクトリの絶対パス）。`~/.claude` 以外は CLAUDE_CONFIG_DIR を付け、`~/.claude` なら
       * 消す。省略すると今までどおりデーモンの環境のまま。Codex では使わない
       */
      claudeAccount?: string | null;
    }): Promise<OneShotResult>;
  };
  power: {
    /** システムのアイドルスリープを止める（ディスプレイは止めない）。返した関数で外す */
    keepAwake(reason: string): () => void;
    /**
     * 電源とふたの状態を読む（`pmset -g batt` と `ioreg -r -k AppleClamshellState`。root 不要・読むだけ）。読めない値は null。
     * 変化の購読は無い（必要なときに呼ぶ）
     */
    state(): Promise<PowerState>;
  };
  /** 1 日のビュー（ADR 0024） */
  day: {
    /** 今日の論理日（設定のタイムゾーンと日付の区切り。`/api/inbox` の today と同じ） */
    today(): string;
    /**
     * その日のデイビュー（`GET /api/day/:date` の day と同じ: 予定・タスク・時間ブロック・実績・AI の作業の帯・集計・
     * 空き枠）。予定の題名を含む。日付の形（YYYY-MM-DD）でなければ null。
     * AI の作業の帯の項目の status は作業項目の状態のまま。your_turn・needs_input で自分の番（queue()）に無いものには
     * `offTurn`（grace = 猶予中の問い、ai_done = AI 完了、handled = 今の待ちのタスクを人が閉じた。タスクが作られていない待ちには付かない）が付く。画面に出す状態は本体と
     * 同じく core の shownItem で決める（ADR 0028）
     */
    get(date: string): DayDetail | null;
  };
  /** 利用枠 */
  limits: {
    /**
     * Claude の利用枠の最新の値（本体が起動した Claude のセッションの statusLine が送ったもの）。account は設定ディレクトリの
     * 絶対パス（省略すると `~/.claude`）。届いていない（Pro・Max の契約でない・まだ応答が無い・受け口が使われていない）、
     * またはどの枠もリセットの時刻を過ぎていれば null
     */
    claude(account?: string): ClaudeLimits | null;
  };
}
