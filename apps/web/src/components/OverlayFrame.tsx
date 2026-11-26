/**
 * 広げた画面の枠（図つきの問い・AI の作業の詳細で共通。ux-mvp 4.23・4.24）: ウインドウのほぼ全体（四方 24px を残す）を覆う
 * モーダル。外形は rounded-pop・bg-raised・枠線・影、背景を 50% 暗くする。
 *
 * - 背景は inert（開いている間だけ。もとから inert のものには触れない）。閉じたら inert を外した後で、開いた部品へフォーカスを返す
 * - Esc・閉じるボタン・背景の押下で onBack。Tab は枠の中を回る。枠の外（body など）から来たキーは画面に渡さない
 * - 開いたとき・段（stage）が変わったとき、フォーカスが枠の外なら枠に置く（キーが画面に届かないように）
 * - 図の枠（iframe）を押してフォーカスが枠の中へ移ったら枠の外へ戻す（枠の中のキーは画面に届かず Esc が効かなくなるため）
 */
import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useI18n } from "../i18n/index.tsx";
import { focusBack, trapIndex } from "../lib/ask-expand.ts";
import { isImeKey } from "../lib/ime.ts";
import { tipProps } from "./Tooltip.tsx";

const FOCUSABLE =
  'button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';

export function OverlayFrame({
  titleId,
  onBack,
  takeFocus,
  stage,
  header,
  headerClassName = "h-11",
  testId,
  view,
  children,
}: {
  /** 題名の要素の id（dialog の aria-labelledby） */
  titleId: string;
  /** Esc・閉じる・背景の押下 */
  onBack: () => void;
  /** 戻ったときにフォーカスを返す部品を受け取る（1 回だけ） */
  takeFocus: () => HTMLElement | null;
  /** 段（変わったらフォーカスを置き直す） */
  stage?: string;
  /** 頭の中身（閉じるボタンは枠が右端に足す） */
  header: ReactNode;
  headerClassName?: string;
  /** `<testId>`・`<testId>-backdrop`・`<testId>-close` */
  testId: string;
  /** data-view */
  view?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const backdrop = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const back = useRef(onBack);
  back.current = onBack;
  const take = useRef(takeFocus);
  take.current = takeFocus;

  // 背景を inert にする（開いている間だけ。もとから inert のものには触れない）
  useEffect(() => {
    const me = backdrop.current;
    if (!me) return;
    const set: Element[] = [];
    for (const el of Array.from(document.body.children)) {
      if (el === me || el.hasAttribute("inert")) continue;
      el.setAttribute("inert", "");
      set.push(el);
    }
    return () => {
      for (const el of set) el.removeAttribute("inert");
      // 閉じた: inert を外した後で、開いた部品へフォーカスを返す
      focusBack(take.current());
    };
  }, []);

  // 開いたとき・段が変わったとき、フォーカスが枠の外（消えた部品・背景）なら枠に置く（キーが画面に届く）。
  // 段が戻ったときは、その段を開いた部品へ返す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 段が変わったときに置き直す
  useEffect(() => {
    if (focusBack(take.current())) return;
    const box = dialog.current;
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
  }, [stage]);

  // Esc で戻る、Tab は枠の中を回る、枠の外（body など）から来たキーは画面に渡さない
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      const box = dialog.current;
      if (!box) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        back.current();
        return;
      }
      if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const els = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (el) => el.getClientRects().length > 0,
        );
        const i = trapIndex(
          els.length,
          els.indexOf(document.activeElement as HTMLElement),
          e.shiftKey,
        );
        e.preventDefault();
        e.stopPropagation();
        (els[i] ?? box).focus();
        return;
      }
      if (!(e.target instanceof Node && backdrop.current?.contains(e.target))) e.stopPropagation();
    };
    const onBlur = () => {
      setTimeout(() => {
        const a = document.activeElement;
        if (a instanceof HTMLIFrameElement && dialog.current?.contains(a))
          dialog.current.focus({ preventScroll: true });
      }, 0);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 背景の押下で閉じる。キーは画面に渡さない
    <div
      ref={backdrop}
      className="fixed inset-0 z-50 flex bg-black/50 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) back.current();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      data-testid={`${testId}-backdrop`}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-pop border border-line bg-raised shadow-pop"
        style={{ outline: "none" }}
        data-testid={testId}
        data-view={view}
      >
        <header
          className={`flex shrink-0 items-center gap-3 border-line border-b px-4 ${headerClassName}`}
        >
          {header}
          <button
            type="button"
            onClick={() => back.current()}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-fg2 hover:bg-sunken hover:text-fg"
            {...tipProps(t("action.close"), "esc")}
            data-testid={`${testId}-close`}
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
