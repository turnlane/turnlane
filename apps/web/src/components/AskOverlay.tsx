/**
 * 図つきの問い（ADR 0022。ux-mvp 4.23）を広げた画面。ウインドウのほぼ全体を覆うモーダル（画面の外枠に 1 つ。AppShell）:
 *
 * - 全体（full）: 上に問いと背景（全幅）、案を横に 1 列に並べ（2〜4 列。図はカードの幅いっぱい）、その下に AI の説明を全幅。
 *   メモと返すボタンは下に固定（本文だけがスクロール）。狭いと案は 2 列・1 列に折り返す。キーと動きはパネルの節と同じ（AskBody を layout="full" で使う）。
 *   選んだ案とメモはパネルと共有。返したら閉じる
 * - 案の図 1 枚（figure）: 押した図だけを大きく。Esc で元へ（全体から開いたら全体、パネルから開いたらパネル）
 * - モーダル（枠は AI の作業の詳細を広げた画面と共通。OverlayFrame）: 背景は inert、Tab は枠の中を回る、Esc（と閉じるボタン・
 *   背景の押下）で 1 段戻り、開いた部品へフォーカスを返す。画面のキー（j・k・e・Space など）は背景に届かない。大きな図の枠を
 *   押してフォーカスが枠の中へ移ったら枠の外へ戻す（枠の中のキーは画面に届かず Esc が効かなくなるため。スクロールはホイールで効く）
 * - 広げている間に問いが閉じたら（ほかで返した・AI 側で打ち切られた・消えた）、パネルと同じ言葉を出し、Esc・閉じるで閉じる
 * - 図の枠は今と同じ sandbox と CSP（FigureFrame）
 */
import type { AskView } from "@turnlane/core/web";
import { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { askKey, useAsk, useAskSent } from "../data/ask.ts";
import { queryClient } from "../data/client.ts";
import { useQueue } from "../data/queries.ts";
import { useI18n } from "../i18n/index.tsx";
import {
  type AskOverlayState,
  backAskOverlay,
  dropAskDraft,
  takeAskFocus,
  useAskOverlay,
} from "../lib/ask-expand.ts";
import { AskBody, AskStatus } from "./AskSection.tsx";
import { FigureFrame } from "./FigureFrame.tsx";
import { OverlayFrame } from "./OverlayFrame.tsx";
import { Button, Kbd } from "./ui.tsx";

export function AskOverlay() {
  const s = useAskOverlay();
  if (!s) return null;
  return createPortal(<AskOverlayHost key={s.askId} s={s} />, document.body);
}

function AskOverlayHost({ s }: { s: AskOverlayState }) {
  const q = useAsk(s.askId);
  const sentAt = useAskSent(s.askId);
  const queue = useQueue().data;
  const tz = queue?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  // 自分の番から問いの行が消えたら（ほかで返した・閉じた・打ち切られた）問いを読み直す。パネルの節は消えても、ここは残って言葉を出す
  const listed = queue
    ? queue.items.some((x) => x.followUps.some((f) => f.askUser === s.askId))
    : null;
  useEffect(() => {
    if (listed === false) void queryClient.invalidateQueries({ queryKey: askKey(s.askId) });
  }, [listed, s.askId]);
  const v = q.data;
  const closed = q.isError || (v !== undefined && v.state !== "open");
  useEffect(() => {
    if (closed) dropAskDraft(s.askId);
  }, [closed, s.askId]);
  return <AskOverlayView s={s} v={v} isError={q.isError} sentAt={sentAt} tz={tz} />;
}

/** 広げた画面の見た目と動き（状態は外から。テストでも使う） */
export function AskOverlayView({
  s,
  v,
  isError,
  sentAt,
  tz,
}: {
  s: AskOverlayState;
  v: AskView | undefined;
  isError: boolean;
  sentAt: number | null;
  tz: string;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const open = v?.state === "open" ? v : undefined;
  const option =
    s.figure !== null ? (open?.options ?? []).find((o) => o.n === s.figure) : undefined;
  const view = s.figure !== null ? "figure" : "full";

  const title =
    view === "figure" && option ? t("ask.figureTitle", { label: option.label }) : t("ask.title");
  const gone = (
    <div className="flex flex-1 items-center justify-center p-6" data-testid="ask-overlay-closed">
      <div className="flex flex-col items-center gap-3">
        <AskStatus v={v} isError={isError} sentAt={sentAt} tz={tz} />
        <Button onClick={backAskOverlay} data-testid="ask-overlay-dismiss">
          {t("action.close")}
          <Kbd>esc</Kbd>
        </Button>
      </div>
    </div>
  );
  // 全体は図を出している間も隠して残す（スクロールの位置と、図を開いた部品へ戻るフォーカスのため）
  const fullBody =
    s.full && open ? (
      <div className={view === "full" ? "contents" : "hidden"} data-testid="ask-overlay-full">
        <AskBody key={open.id} v={open} workItemId={s.workItemId} layout="full" />
      </div>
    ) : null;
  // 枠の中は 3 つの場所に固定（全体・図・閉じた）。場所を変えると全体が作り直されてしまう
  const figureBody =
    view === "figure" && option?.figure && "html" in option.figure ? (
      <div className="flex min-h-0 flex-1 p-6">
        <FigureFrame
          html={option.figure.html}
          title={t("ask.figureTitle", { label: option.label })}
          className="h-full w-full rounded-card border border-line border-dashed bg-sunken"
          testId="ask-figure-frame"
          focusable={false}
          mode="canvas"
        />
      </div>
    ) : null;
  const goneBody = (view === "full" ? fullBody : figureBody) ? null : gone;

  return (
    <OverlayFrame
      titleId={titleId}
      onBack={backAskOverlay}
      takeFocus={takeAskFocus}
      stage={`${view}|${s.figure ?? ""}`}
      testId="ask-overlay"
      view={view}
      header={
        <>
          <h2 id={titleId} className="min-w-0 flex-1 truncate font-medium text-body text-fg">
            {title}
          </h2>
          {open && sentAt !== null ? (
            <AskStatus v={open} isError={false} sentAt={sentAt} tz={tz} />
          ) : null}
        </>
      }
    >
      {fullBody}
      {figureBody}
      {goneBody}
    </OverlayFrame>
  );
}
