/**
 * AI の作業の詳細を広げる（ux-mvp 4.24）の状態。詳細パネル（AiPanel・自分の番の画面の詳細）の入力と、広げた画面
 * （components/DetailOverlay.tsx）の入力が同じものを読む。図つきの問いの広げ方（lib/ask-expand.ts）に合わせる:
 *
 * - 下書き（次の指示の文・答えの文・hook で返す問いの選んだ案・送っている途中）: 項目ごとに web のメモリにだけ持つ。
 *   広げても戻しても消えない。次の指示と答えは別の欄（入力の種類が変わっても、もう一方の書きかけは消えない）。
 *   送れたら空にする。保存しない（会話の文は Mac の外にも DB にも出さない。ADR 0005）
 * - 広げた画面: 項目 1 つ。Esc・閉じるで閉じ、開いた部品（opener）へフォーカスを返す（返すのは広げた画面が消えた後。takeDetailFocus）
 * - キー: f で広げる（入力欄の外。その項目に開いている図つきの問いがあれば問いが先。広げた画面・ほかの浮いた部品が開いて
 *   いる間は受けない）。判定は純粋関数（detailKeyAction）
 */
import { useSyncExternalStore } from "react";

// ---------- 下書き ----------

/** hook で返す問い（ADR 0023）の 1 問の選んだもの。番号は 0 始まり、text は「自分で書く」 */
export interface HookPick {
  options: number[];
  text: string;
}

export interface DetailDraft {
  /** 次の指示の文 */
  instruct: string;
  instructBusy: boolean;
  /** 答えの文（問い・回答・エラーの待ち） */
  answer: string;
  /** hook で返す問いの選んだもの（問いごと。null はまだ何も選んでいない） */
  picks: HookPick[] | null;
  answerBusy: boolean;
}

const EMPTY: DetailDraft = {
  instruct: "",
  instructBusy: false,
  answer: "",
  picks: null,
  answerBusy: false,
};
const drafts = new Map<string, DetailDraft>();
const draftListeners = new Set<() => void>();

export function getDetailDraft(workItemId: string): DetailDraft {
  return drafts.get(workItemId) ?? EMPTY;
}

export function setDetailDraft(workItemId: string, patch: Partial<DetailDraft>): void {
  drafts.set(workItemId, { ...getDetailDraft(workItemId), ...patch });
  for (const f of draftListeners) f();
}

/** 待ちが閉じたら（送った・もう進んでいた）答えの下書きを捨てる。次の指示の書きかけは残す */
export function dropAnswerDraft(workItemId: string): void {
  const d = drafts.get(workItemId);
  if (!d) return;
  setDetailDraft(workItemId, { answer: "", picks: null });
}

export function useDetailDraft(workItemId: string): DetailDraft {
  return useSyncExternalStore(
    (f) => {
      draftListeners.add(f);
      return () => draftListeners.delete(f);
    },
    () => getDetailDraft(workItemId),
    () => getDetailDraft(workItemId),
  );
}

/** hook で返す問いの選んだもの（問いの数に合わせる。数が変わったら空から） */
export function picksFor(d: DetailDraft, count: number): HookPick[] {
  if (d.picks && d.picks.length === count) return d.picks;
  return Array.from({ length: count }, () => ({ options: [], text: "" }));
}

// ---------- 広げた画面 ----------

export interface DetailOverlayState {
  workItemId: string;
}

let overlay: DetailOverlayState | null = null;
let opener: HTMLElement | null = null;
let pendingFocus: HTMLElement | null = null;
const overlayListeners = new Set<() => void>();

function setOverlay(next: DetailOverlayState | null): void {
  overlay = next;
  for (const f of overlayListeners) f();
}

export function getDetailOverlay(): DetailOverlayState | null {
  return overlay;
}

export function useDetailOverlay(): DetailOverlayState | null {
  return useSyncExternalStore(
    (f) => {
      overlayListeners.add(f);
      return () => overlayListeners.delete(f);
    },
    getDetailOverlay,
    getDetailOverlay,
  );
}

/** 項目の詳細を広げる（el は閉じたときにフォーカスを返す部品） */
export function openDetailOverlay(workItemId: string, el: HTMLElement | null): void {
  opener = el;
  pendingFocus = null;
  setOverlay({ workItemId });
}

/** 閉じる（Esc・閉じるボタン・背景の押下）。refocus が false なら開いた部品へ戻さない（ほかの広げた画面へ移るとき） */
export function closeDetailOverlay(refocus = true): void {
  pendingFocus = refocus ? opener : null;
  opener = null;
  setOverlay(null);
}

/** 閉じたときに返す先を受け取る（1 回だけ） */
export function takeDetailFocus(): HTMLElement | null {
  const el = pendingFocus;
  pendingFocus = null;
  return el;
}

// ---------- キー ----------

export interface DetailKeyInput {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  /** 文字を入れる欄の中 */
  inText: boolean;
}

export interface DetailKeyContext {
  /** 広げられる項目（報告の項目は最後の返答・次の指示を持たないので広げない） */
  enabled: boolean;
  /** その項目に開いている図つきの問いがある（f は問いを広げる。問いが先） */
  hasAsk: boolean;
  /** 広げた画面（この画面・図つきの問い）が開いている */
  overlayOpen: boolean;
  /** ほかの浮いた部品（メニュー・パレット・確認）が開いている */
  floating: boolean;
}

/** 押したキー → 広げるか（純粋関数）。f だけ。入力欄の中・修飾付き・問いがある・ほかが開いている間は受けない */
export function detailKeyAction(e: DetailKeyInput, c: DetailKeyContext): "expand" | null {
  if (e.key !== "f" || e.metaKey || e.ctrlKey || e.altKey || e.inText) return null;
  if (!c.enabled || c.hasAsk || c.overlayOpen || c.floating) return null;
  return "expand";
}

/** テスト用: 状態を空にする */
export function resetDetailExpandForTest(): void {
  drafts.clear();
  overlay = null;
  opener = null;
  pendingFocus = null;
}
