/**
 * 「次の指示」の入力欄（Issue #9、ADR 0019 の Decision 11）: AI の詳細パネルの「最後の返答」の下。待ちの無いセッションに、
 * 「答える」と同じ口で次の指示を届ける。送れるか（プロセスが動いている・ターンの終わり・待ちが無い・端末のタブ）は
 * デーモンが最後の返答の応答（`instruct`）で返す。送れないときは理由を短い 1 行で出す。
 *
 * - 入力欄 1 つ（複数行。⌘⏎ で送る）と「送る · <届け先>」。文は送ったら消す（画面に残さない）
 * - 書きかけの文は項目ごとの共有の下書き（lib/detail-expand.ts）: パネルと広げた画面（ux-mvp 4.24）で同じ文。送れなく
 *   なっても（動き出した・待ちになった）消さず、また送れるようになったら出す。layout が full なら広げた画面の下に固定する形
 *   （入力欄は 5 行から伸びる）
 * - 画像を落とす・貼る（ADR 0029）: 入力欄（節）に画像を落とすか、入力欄で画像を貼ると、デーモンが一時の場所に書いた画像の
 *   パスがカーソルの位置に入る（useImageAttach）。ドラッグ中は入力欄の枠を破線にして「ここに落とすと画像を添えます」、
 *   受け取り中と失敗は下の 1 行に出す
 * - 送った後は、その項目の次の取り込み（状態・最後の活動が変わる）まで「12:34 に送りました · 確認済み」の 1 行（web の状態だけ）
 */
import type { InstructBlocked, InstructCheck } from "@turnlane/core/web";
import { fmtClock } from "@turnlane/core/web";
import { ImagePlus } from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { useSentMark } from "../data/answer.ts";
import { instructKey, sendInstruction } from "../data/last-reply.ts";
import { openTask } from "../data/mutations.ts";
import { useQueue } from "../data/queries.ts";
import { type MessageKey, useI18n } from "../i18n/index.tsx";
import { setDetailDraft, useDetailDraft } from "../lib/detail-expand.ts";
import { isImeKey } from "../lib/ime.ts";
import { openAnswer } from "./AnswerSection.tsx";
import { AutoGrowTextarea } from "./AutoGrowTextarea.tsx";
import { Button } from "./ui.tsx";
import { useImageAttach } from "./useImageAttach.ts";

/** 送れない理由 → 1 行の文 */
const BLOCKED: Record<Exclude<InstructBlocked, "off">, MessageKey> = {
  session_ended: "instruct.ended",
  process_unknown: "instruct.unknown",
  wait_open: "instruct.waitOpen",
  turn_in_progress: "instruct.running",
  unreadable: "ai.lastReply.unreadable",
  unsupported: "answer.cantSend",
  not_found: "instruct.notFound",
};

export function NextInstruction({
  workItemId,
  version,
  check,
  layout = "panel",
}: {
  workItemId: string;
  /** 項目の状態と最後の活動（送った印をこの値の間だけ出す） */
  version: string;
  check: InstructCheck;
  /** panel: 詳細パネルの節の中。full: 広げた画面の下（ux-mvp 4.24） */
  layout?: "panel" | "full";
}) {
  const { t } = useI18n();
  const tz = useQueue().data?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const markKey = instructKey(workItemId, version);
  const sent = useSentMark(markKey);
  const draft = useDetailDraft(workItemId);
  const text = draft.instruct;
  const busy = draft.instructBusy;
  const setText = (instruct: string) => setDetailDraft(workItemId, { instruct });
  // 広げた画面は開いたらすぐ書ける（開いた 1 回だけ。読んでいる間に送れるようになってもフォーカスを奪わない）
  const area = useRef<HTMLTextAreaElement>(null);
  const image = useImageAttach(workItemId, area);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開いた 1 回だけ
  useEffect(() => {
    if (layout === "full") area.current?.focus({ preventScroll: true });
  }, []);
  if (!check.ok && check.reason === "off") return null;
  const full = layout === "full";
  const send = async () => {
    if (busy || !text.trim()) return;
    setDetailDraft(workItemId, { instructBusy: true });
    const r = await sendInstruction(workItemId, text, markKey);
    setDetailDraft(
      workItemId,
      r.ok ? { instructBusy: false, instruct: "" } : { instructBusy: false },
    );
  };
  const areaProps = {
    value: text,
    onChange: (e: ChangeEvent<HTMLTextAreaElement>) => {
      setText(e.target.value);
      if (image.error) image.clearError();
    },
    onPaste: image.onPaste,
    onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeKey(e)) return;
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void send();
      }
    },
    "aria-label": t("instruct.placeholder"),
    placeholder: t("instruct.placeholder"),
    maxLength: 4000,
    style: { outline: "none" },
    "data-testid": "ai-instruct-input",
  };
  const dropFrame = image.dragging ? " border-dashed border-accent" : "";
  const hint = image.error ? (
    <span
      className="min-w-0 flex-1 text-[11px] text-error"
      role="alert"
      data-testid="ai-instruct-image-error"
    >
      {t(image.error)}
    </span>
  ) : image.busy ? (
    <span
      className="min-w-0 flex-1 text-[11px] text-fg2"
      role="status"
      data-testid="ai-instruct-image-busy"
    >
      {t("image.uploading")}
    </span>
  ) : (
    <span className="min-w-0 flex-1 text-[11px] text-fg3">
      {t(check.ok && check.multiline ? "answer.hint" : "answer.hintFolded")}
      {full ? ` · ${t("image.hint")}` : ""}
    </span>
  );
  return (
    <div
      className="flex flex-col gap-2"
      data-testid="ai-instruct"
      {...(check.ok ? image.zoneProps : {})}
      data-dragging={image.dragging ? "" : undefined}
    >
      <span className="text-[11px] text-fg3">{t("instruct.title")}</span>
      {sent ? (
        <p className="text-fg2 text-meta" data-testid="ai-instruct-sent">
          {t(sent.confirmed ? "answer.sentConfirmed" : "answer.sentUnconfirmed", {
            time: fmtClock(sent.at, tz),
          })}
        </p>
      ) : null}
      {check.ok ? (
        <>
          <div className="relative">
            {full ? (
              <AutoGrowTextarea
                {...areaProps}
                ref={area}
                minRows={5}
                maxRows={14}
                className={`block w-full min-w-0 resize-y rounded-control border border-line bg-bg px-3 py-2 text-body text-fg placeholder:text-fg3 focus:border-fg3${dropFrame}`}
              />
            ) : (
              <textarea
                {...areaProps}
                ref={area}
                rows={2}
                className={`block min-h-[52px] w-full min-w-0 resize-y rounded-control border border-line bg-bg px-2.5 py-1.5 text-body text-fg placeholder:text-fg3 focus:border-fg3${dropFrame}`}
              />
            )}
            {image.dragging ? (
              <div
                className="pointer-events-none absolute inset-[2px] flex items-center justify-center gap-1.5 rounded-control bg-bg/85 text-accent text-meta"
                data-testid="ai-instruct-drop"
              >
                <ImagePlus size={14} aria-hidden />
                {t("image.drop")}
              </div>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {hint}
            <Button
              variant="primary"
              className="max-w-[70%] px-2"
              disabled={busy || !text.trim()}
              onClick={() => void send()}
              data-testid="ai-instruct-send"
            >
              <span className="min-w-0 truncate">
                {busy ? t("answer.sending") : t("answer.sendTo", { where: check.landing })}
              </span>
              <span className="font-mono text-micro opacity-70">⌘⏎</span>
            </Button>
          </div>
        </>
      ) : sent ? null : (
        <div className="flex flex-wrap items-center gap-2" data-testid="ai-instruct-blocked">
          <p className="min-w-0 flex-1 text-fg2 text-meta" data-reason={check.reason}>
            {t(BLOCKED[check.reason as Exclude<InstructBlocked, "off">])}
          </p>
          {check.reason === "session_ended" || check.reason === "process_unknown" ? (
            <Button
              className="shrink-0 px-2"
              onClick={() => void openTask({ workItemId, action: "session" })}
              data-testid="ai-instruct-open"
            >
              {t("instruct.openTerminal")}
            </Button>
          ) : check.reason === "wait_open" ? (
            <Button
              className="shrink-0 px-2"
              onClick={() => openAnswer(workItemId)}
              data-testid="ai-instruct-answer"
            >
              {t("answer.action")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
