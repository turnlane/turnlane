/**
 * AI の作業の詳細を広げた画面（ux-mvp 4.24）。ウインドウのほぼ全体を覆うモーダル（画面の外枠に 1 つ。AppShell）。枠は図つきの
 * 問いと共通（OverlayFrame）:
 *
 * - 頭: 件名、状態（詳細パネルと同じ言葉）、プロジェクト · ブランチ、右にパネルの主ボタンと同じ開き方（副の見た目）と閉じる
 * - 中（スクロールする所）: 最後の返答の全文（本文の幅は 760px まで、真ん中）。待ちがあれば、その理由と問いの全文
 *   （パネルの「待っている理由」「答える」と同じ中身。問いの全文を出す間は、同じ文の最後の返答は出さない）。その上に
 *   これまでのやり取り（Transcript.tsx。上へ動かすと前の分を読む。開いたときは最後の返答が見える位置）。最後の返答・問いも
 *   AI の発言なので、一覧の AI の文と同じく面の無い地の文（会話の続きとして読める）。問いは左に状態の色の細い線
 * - 下に固定: 入力。状態に応じてパネルと同じ部品 — 次の指示（送れるとき・送れない理由）、答える（待ちのとき）、
 *   図つきの問いがあるときは「問いを広げる」
 * - 枠の幅が 1100px 以上なら右に細い列（成果・この項目の流れ）。狭いときは本文の下に続ける
 * - 書きかけの文はパネルと共有（lib/detail-expand.ts）。状態が変わったら中身と入力の種類がその場で変わる。項目が消えたら
 *   パネルと同じ言葉と「閉じる」
 *
 * 新しく保存するものは無い（会話の文は開いている間だけ読み、閉じたら捨てる。ADR 0026）
 */
import type { WorkItemDetail, WorkItemStatus } from "@turnlane/core/web";
import { fmtDuration } from "@turnlane/core/web";
import { GitBranch, Maximize2, MessagesSquare } from "lucide-react";
import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useLastReply } from "../data/last-reply.ts";
import { useWorkItem } from "../data/queries.ts";
import { useTranscript } from "../data/transcript.ts";
import { useI18n } from "../i18n/index.tsx";
import { ApiError } from "../lib/api.ts";
import { openAskOverlay } from "../lib/ask-expand.ts";
import { closeDetailOverlay, takeDetailFocus, useDetailOverlay } from "../lib/detail-expand.ts";
import { whereName } from "../lib/where.ts";
import { AiResultSection, useAiDetailModel, useAiPrimary } from "../panel/AiPanel.tsx";
import { ActionButton } from "../panel/PanelFrame.tsx";
import { AnswerPart } from "./AnswerSection.tsx";
import { FlowSection } from "./Flow.tsx";
import { LastReplySection } from "./LastReply.tsx";
import { NextInstruction } from "./NextInstruction.tsx";
import { OverlayFrame } from "./OverlayFrame.tsx";
import { StatusIcon } from "./StatusIcon.tsx";
import {
  NewReplyBadge,
  TranscriptList,
  talkLastRole,
  talkTailKey,
  useTalkScroll,
} from "./Transcript.tsx";
import { WhyBlock } from "./TurnWhy.tsx";
import { Button, Kbd } from "./ui.tsx";

export function DetailOverlay() {
  const s = useDetailOverlay();
  if (!s) return null;
  return createPortal(<DetailOverlayHost key={s.workItemId} id={s.workItemId} />, document.body);
}

/**
 * 本文の列（760px まで）と右の列（枠の幅 1100px 以上で 300px）。下に固定する入力も同じ列に揃える。
 * 狭いときは 1 列（760px まで、真ん中）で、右の列は本文の下に続ける
 */
const COLUMNS =
  "mx-auto grid w-full grid-cols-[minmax(0,760px)] justify-center gap-x-10 px-6 @[1100px]:grid-cols-[minmax(0,760px)_minmax(0,300px)]";
/** 右の列は広いとき、本文と一緒に流れず上に留まる（会話が長くても成果と流れが見える） */
const ASIDE = "@[1100px]:sticky @[1100px]:top-6 @[1100px]:self-start";

/** 問いの左の細い線（頭の状態のアイコンと同じ色。面は付けない） */
const WAIT_LINE: Partial<Record<WorkItemStatus, string>> = {
  needs_input: "border-needs",
  your_turn: "border-turn",
  error: "border-error",
};

function DetailOverlayHost({ id }: { id: string }) {
  const q = useWorkItem(id);
  const d = q.data;
  // 項目が消えた（404・非表示にした）。一時の失敗は前の中身のまま
  const gone =
    (q.error instanceof ApiError && q.error.status === 404) ||
    (!d && q.isError) ||
    d?.workItem.hidden === true;
  if (d && !gone) return <DetailOverlayLoaded id={id} d={d} />;
  return <DetailOverlayEmpty gone={gone} />;
}

/** 読み込み中・消えた項目（パネルと同じ言葉と「閉じる」） */
function DetailOverlayEmpty({ gone }: { gone: boolean }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <OverlayFrame
      titleId={titleId}
      onBack={closeDetailOverlay}
      takeFocus={takeDetailFocus}
      testId="detail-overlay"
      view={gone ? "gone" : "loading"}
      header={
        <h2 id={titleId} className="min-w-0 flex-1 truncate font-medium text-body text-fg">
          {t("ai.detail")}
        </h2>
      }
    >
      <div
        className="flex flex-1 items-center justify-center p-6"
        data-testid="detail-overlay-gone"
      >
        <div className="flex flex-col items-center gap-3">
          <p className="text-body text-fg3">{gone ? t("ai.notFound") : t("common.loading")}</p>
          {gone ? (
            <Button onClick={() => closeDetailOverlay()} data-testid="detail-overlay-dismiss">
              {t("action.close")}
              <Kbd>esc</Kbd>
            </Button>
          ) : null}
        </div>
      </div>
    </OverlayFrame>
  );
}

/** 下に固定する入力の種類（状態が変わるとその場で変わる） */
export type DetailInputKind = "ask" | "answer" | "instruct" | "none";

export function detailInputKind(m: {
  report: boolean;
  askId: string | null;
  canAnswer: boolean;
  instruct: boolean;
}): DetailInputKind {
  if (m.report) return "none";
  if (m.askId) return "ask";
  if (m.canAnswer) return "answer";
  return m.instruct ? "instruct" : "none";
}

function DetailOverlayLoaded({ id, d }: { id: string; d: WorkItemDetail }) {
  const { t } = useI18n();
  const titleId = useId();
  const m = useAiDetailModel(id, d);
  const { primary } = useAiPrimary(id, d, m.head);
  const reply = useLastReply(id, m.version, !m.report).data;
  const instruct = reply?.instruct;
  // これまでのやり取り（ADR 0026）。報告の項目には会話が無い
  const talk = useTranscript(id, m.version, !m.report);
  const scrollRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const kind = detailInputKind({
    report: m.report,
    askId: m.askId,
    canAnswer: m.canAnswer,
    instruct: !!instruct && !(!instruct.ok && instruct.reason === "off"),
  });
  // 問いの全文を「答える」が出す間は、同じ文の最後の返答と待っている理由は出さない（パネルと同じ）
  const questionShown = kind === "answer" && m.wait?.kind !== "permission";
  const replyOk = !questionShown && reply?.state === "ok" && !!reply.text;
  // 一覧の最後が AI の文なら、下の最後の返答（AI の発言）は同じ人の続きとして詰める
  const lastRole = talkLastRole(talk, { replyOk, questionShown });
  const { showNew, goHome } = useTalkScroll({
    scroll: scrollRef,
    current: currentRef,
    content: contentRef,
    talk,
    bottomKey: `${talkTailKey(talk)}|${reply?.state ?? ""}|${reply?.text?.length ?? 0}`,
  });
  const where = [whereName(d.workItem, t("ai.scratch")), d.workItem.branch]
    .filter(Boolean)
    .join(" · ");
  const header = (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 id={titleId} className="truncate font-semibold text-fg text-section">
          {m.heading || t("common.none")}
        </h2>
        <div
          className="flex min-w-0 items-center gap-1.5 text-fg2 text-meta"
          data-testid="detail-overlay-state"
        >
          <StatusIcon
            status={m.head.status}
            estimated={d.workItem.estimated}
            size={14}
            later={m.later !== null}
            title={false}
          />
          <span className="shrink-0 font-medium text-fg">{t(m.head.head)}</span>
          <span className="min-w-0 truncate">
            {m.head.sub ? ` · ${t(m.head.sub)}` : ""}
            {m.head.durMs !== null ? (
              <>
                {" · "}
                <span className="font-mono">{fmtDuration(m.head.durMs)}</span>
              </>
            ) : null}
          </span>
          {where ? (
            <span className="flex min-w-0 items-center gap-1 pl-2 text-fg3">
              {d.workItem.scratch && !d.workItem.repoRoot ? (
                <MessagesSquare size={13} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <GitBranch size={13} strokeWidth={1.5} aria-hidden="true" />
              )}
              <span className="min-w-0 truncate" data-testid="detail-overlay-where">
                {where}
              </span>
            </span>
          ) : null}
        </div>
      </div>
      {/* パネルの主ボタンと同じ開き方。広げた画面の主ボタンは下の「送る」（1 画面に 1 つ）なので副の見た目 */}
      <ActionButton onClick={primary} testId="detail-overlay-primary">
        {t(m.head.primary)}
      </ActionButton>
    </>
  );
  const input =
    kind === "ask" ? (
      <div className="flex flex-wrap items-center gap-2" data-testid="detail-overlay-ask">
        <p className="min-w-0 flex-1 text-body text-fg2">{t("detail.askOpen")}</p>
        <Button
          variant="primary"
          className="px-2"
          onClick={() => {
            const opener = document.querySelector<HTMLElement>('[data-testid="ask-expand"]');
            closeDetailOverlay(false);
            if (m.askId) openAskOverlay(m.askId, id, opener);
          }}
          data-testid="detail-overlay-ask-expand"
        >
          <Maximize2 size={14} strokeWidth={1.5} aria-hidden="true" />
          {t("detail.askExpand")}
        </Button>
      </div>
    ) : kind === "answer" ? (
      <AnswerPart workItemId={id} wait={m.wait} part="input" />
    ) : kind === "instruct" && instruct ? (
      <NextInstruction workItemId={id} version={m.version} check={instruct} layout="full" />
    ) : null;
  return (
    <OverlayFrame
      titleId={titleId}
      onBack={closeDetailOverlay}
      takeFocus={takeDetailFocus}
      testId="detail-overlay"
      view={kind}
      headerClassName="py-2.5"
      header={header}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-y-auto"
          style={{ overflowAnchor: "none" }}
          data-testid="detail-overlay-scroll"
        >
          <div ref={contentRef} className={`${COLUMNS} gap-y-8 py-6`}>
            <div
              className={`flex min-w-0 flex-col ${lastRole === "assistant" ? "gap-3" : "gap-7"}`}
              data-testid="detail-overlay-main"
            >
              {m.report ? null : (
                <TranscriptList
                  talk={talk}
                  below={{ replyOk, questionShown }}
                  today={d.today}
                  tz={m.tz}
                />
              )}
              <div
                ref={currentRef}
                className="flex min-w-0 flex-col gap-6"
                data-testid="detail-overlay-current"
              >
                {questionShown ? (
                  <div
                    className={`border-l-2 pl-3 ${WAIT_LINE[m.head.status] ?? "border-line"}`}
                    data-testid="detail-overlay-question"
                  >
                    <AnswerPart workItemId={id} wait={m.wait} part="question" />
                  </div>
                ) : m.view && !m.askId ? (
                  <WhyBlock view={m.view} prompt={m.glance?.prompt?.text} />
                ) : null}
                {questionShown || m.report ? null : (
                  <LastReplySection workItemId={id} version={m.version} part="reply" />
                )}
              </div>
            </div>
            <aside
              className={`flex min-w-0 flex-col gap-5 ${ASIDE}`}
              data-testid="detail-overlay-aside"
            >
              <AiResultSection pr={m.pr} checks={m.checks} />
              <FlowSection detail={d} now={m.now} tz={m.tz} />
            </aside>
          </div>
        </div>
        <NewReplyBadge show={showNew} onGo={goHome} />
      </div>
      {input ? (
        <div className="shrink-0 border-line border-t py-3" data-testid="detail-overlay-footer">
          <div className={COLUMNS}>
            <div className="min-w-0">{input}</div>
          </div>
        </div>
      ) : null}
    </OverlayFrame>
  );
}
