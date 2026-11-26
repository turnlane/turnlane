/**
 * AI の作業の詳細を広げる（ux-mvp 4.24）の入口: 「最後の返答」の見出しの右（最後の返答が隠れている間は「答える」の見出し、
 * 自分の番の画面の詳細は題名の右）の「広げる」のボタンと、キーの f。図つきの問いの「広げる」と同じアイコン・言葉・ツールチップ。
 * f は入力欄の外だけ。その項目に開いている図つきの問いがあれば f は問いを広げる（問いが先。ボタンは押せる）。広げた画面・
 * ほかの浮いた部品が開いている間は受けない（lib/detail-expand.ts の detailKeyAction）
 */
import { Maximize2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useI18n } from "../i18n/index.tsx";
import { getAskOverlay } from "../lib/ask-expand.ts";
import {
  detailKeyAction,
  dropAnswerDraft,
  getDetailOverlay,
  openDetailOverlay,
} from "../lib/detail-expand.ts";
import { isTextEntry } from "../lib/editable.ts";
import { isImeKey } from "../lib/ime.ts";
import { floating } from "./AskSection.tsx";
import { tipProps } from "./Tooltip.tsx";

export function DetailExpandButton({
  workItemId,
  size = "sm",
}: {
  workItemId: string;
  /** sm: 節の見出しの右（24px）。md: 詳細の題名の右（閉じるボタンと同じ 28px） */
  size?: "sm" | "md";
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={(e) => openDetailOverlay(workItemId, e.currentTarget)}
      className={`inline-flex shrink-0 items-center justify-center rounded-control text-fg2 hover:bg-sunken hover:text-fg ${
        size === "md" ? "size-7" : "-my-1 size-6"
      }`}
      {...tipProps(t("ask.expand"), "f")}
      data-testid="detail-expand"
      data-detail-expand={workItemId}
    >
      <Maximize2 size={size === "md" ? 16 : 14} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
}

/** 閉じたときにフォーカスを返すボタン（画面に出ている「広げる」。無ければ今のフォーカス） */
function openerOf(workItemId: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(
    `[data-detail-expand="${CSS.escape(workItemId)}"]`,
  );
  if (el) return el;
  const a = document.activeElement;
  return a instanceof HTMLElement && a !== document.body ? a : null;
}

/** 詳細を出している間の f（入力欄の外）。enabled が false（報告の項目）・hasAsk（問いが先）なら受けない */
export function useDetailExpandKey(
  workItemId: string | null,
  opts: { enabled: boolean; hasAsk: boolean },
): void {
  const ctx = useRef({ workItemId, ...opts });
  ctx.current = { workItemId, ...opts };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      const c = ctx.current;
      if (!c.workItemId) return;
      const a = detailKeyAction(
        {
          key: e.key,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          inText: isTextEntry(e.target),
        },
        {
          enabled: c.enabled,
          hasAsk: c.hasAsk,
          overlayOpen: getDetailOverlay() !== null || getAskOverlay() !== null,
          floating: floating(),
        },
      );
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      openDetailOverlay(c.workItemId, openerOf(c.workItemId));
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, []);
}

/**
 * 答えの書きかけは待ちごと: 出していた待ち（ターン・種類）が閉じた・別の待ちに変わったら捨てる（次の指示の書きかけは残す）
 */
export function useDropAnswerOnWaitChange(
  workItemId: string,
  wait: { turnId: string | null; kind: string } | null | undefined,
): void {
  const key = wait ? `${wait.turnId ?? ""}|${wait.kind}` : null;
  const prev = useRef(key);
  useEffect(() => {
    if (prev.current !== null && prev.current !== key) dropAnswerDraft(workItemId);
    prev.current = key;
  }, [workItemId, key]);
}
