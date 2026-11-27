/**
 * AI の作業の詳細を広げる（ux-mvp 4.24）: f の優先順位（図つきの問いが先・入力欄の中・ほかが開いている間）、パネルと広げた
 * 画面で共有する下書き（次の指示・答え・hook の問いの選んだもの）、状態が変わったときの入力の種類、閉じたらフォーカスを返す先、
 * パネルと広げた画面の同じ部品の出し分け。応答はキャッシュに置いた合成の値（デーモンには行かない）
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InstructCheck, LastReplyResponse, WaitResponse } from "@turnlane/core/web";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerPart } from "../src/components/AnswerSection.tsx";
import { detailInputKind } from "../src/components/DetailOverlay.tsx";
import { LastReplySection } from "../src/components/LastReply.tsx";
import { NextInstruction } from "../src/components/NextInstruction.tsx";
import { waitKey } from "../src/data/answer.ts";
import { lastReplyKey } from "../src/data/last-reply.ts";
import { I18nProvider } from "../src/i18n/index.tsx";
import {
  closeDetailOverlay,
  type DetailKeyContext,
  type DetailKeyInput,
  detailKeyAction,
  dropAnswerDraft,
  getDetailDraft,
  getDetailOverlay,
  openDetailOverlay,
  picksFor,
  resetDetailExpandForTest,
  setDetailDraft,
  takeDetailFocus,
} from "../src/lib/detail-expand.ts";

const ID = "wi-1";
const V = "done|1";

function render(el: ReactElement, seed?: (c: QueryClient) => void, locale: "ja" | "en" = "ja") {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  seed?.(client);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], el),
    ),
  );
}

const OK: InstructCheck = {
  ok: true,
  via: "tmux",
  terminal: "Ghostty",
  landing: "Ghostty · main:1.0",
  multiline: true,
};

beforeEach(() => resetDetailExpandForTest());

describe("f で広げる（純粋関数）", () => {
  const key = (over: Partial<DetailKeyInput> = {}): DetailKeyInput => ({
    key: "f",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    inText: false,
    ...over,
  });
  const ctx = (over: Partial<DetailKeyContext> = {}): DetailKeyContext => ({
    enabled: true,
    hasAsk: false,
    overlayOpen: false,
    floating: false,
    ...over,
  });

  test("入力欄の外の f で広げる", () => {
    expect(detailKeyAction(key(), ctx())).toBe("expand");
  });

  test.each([
    ["図つきの問いがある（問いが先）", key(), ctx({ hasAsk: true })],
    ["入力欄の中", key({ inText: true }), ctx()],
    ["⌘f", key({ metaKey: true }), ctx()],
    ["⌃f", key({ ctrlKey: true }), ctx()],
    ["⌥f", key({ altKey: true }), ctx()],
    ["広げた画面が開いている", key(), ctx({ overlayOpen: true })],
    ["ほかの浮いた部品が開いている", key(), ctx({ floating: true })],
    ["報告の項目", key(), ctx({ enabled: false })],
    ["f 以外", key({ key: "F" }), ctx()],
  ] as const)("受けない: %s", (_, k, c) => {
    expect(detailKeyAction(k, c)).toBeNull();
  });
});

describe("広げた画面の開閉とフォーカスを返す先", () => {
  test("閉じたら開いた部品へ返す（1 回だけ）", () => {
    const el = { id: "opener" } as unknown as HTMLElement;
    openDetailOverlay(ID, el);
    expect(getDetailOverlay()).toEqual({ workItemId: ID });
    expect(takeDetailFocus()).toBeNull();
    closeDetailOverlay();
    expect(getDetailOverlay()).toBeNull();
    expect(takeDetailFocus()).toBe(el);
    expect(takeDetailFocus()).toBeNull();
  });

  test("問いを広げる画面へ移るときは返さない", () => {
    openDetailOverlay(ID, { id: "opener" } as unknown as HTMLElement);
    closeDetailOverlay(false);
    expect(takeDetailFocus()).toBeNull();
  });
});

describe("下書きの共有", () => {
  test("次の指示: パネルと広げた画面の入力欄に同じ文が出る", () => {
    setDetailDraft(ID, { instruct: "週の表示も同じように" });
    const panel = render(createElement(NextInstruction, { workItemId: ID, version: V, check: OK }));
    const full = render(
      createElement(NextInstruction, { workItemId: ID, version: V, check: OK, layout: "full" }),
    );
    for (const out of [panel, full]) {
      expect(out).toContain('data-testid="ai-instruct-input"');
      expect(out).toContain("週の表示も同じように");
    }
    // 広げた画面は 5 行から伸びる欄
    expect(full).toContain('rows="5"');
    expect(full).toContain("data-autogrow");
    expect(panel).toContain('rows="2"');
  });

  test("送れなくなっても書きかけは消えない（欄は隠れ、また送れるようになれば出る）", () => {
    setDetailDraft(ID, { instruct: "書きかけ" });
    const blocked = render(
      createElement(NextInstruction, {
        workItemId: ID,
        version: V,
        check: { ok: false, reason: "turn_in_progress", terminal: null },
        layout: "full",
      }),
    );
    expect(blocked).toContain("動作中です");
    expect(blocked).not.toContain("書きかけ");
    expect(getDetailDraft(ID).instruct).toBe("書きかけ");
    const again = render(
      createElement(NextInstruction, { workItemId: ID, version: V, check: OK, layout: "full" }),
    );
    expect(again).toContain("書きかけ");
  });

  test("答えと次の指示は別の欄。待ちが閉じたら答えだけ捨てる", () => {
    setDetailDraft(ID, { instruct: "次", answer: "2", picks: [{ options: [0], text: "" }] });
    dropAnswerDraft(ID);
    expect(getDetailDraft(ID)).toMatchObject({ instruct: "次", answer: "", picks: null });
  });

  test("hook の問いの選んだもの: 問いの数が合わなければ空から", () => {
    setDetailDraft(ID, { picks: [{ options: [1], text: "" }] });
    expect(picksFor(getDetailDraft(ID), 1)).toEqual([{ options: [1], text: "" }]);
    expect(picksFor(getDetailDraft(ID), 2)).toEqual([
      { options: [], text: "" },
      { options: [], text: "" },
    ]);
  });
});

describe("入力の種類（状態が変わるとその場で変わる）", () => {
  const base = { report: false, askId: null, canAnswer: false, instruct: true };
  test.each([
    ["送れる・送れない理由（動作中・終わった）", base, "instruct"],
    ["待ちになった（問い・許可・エラー）", { ...base, canAnswer: true }, "answer"],
    ["図つきの問いが開いた（問いが先）", { ...base, askId: "ask-1", canAnswer: false }, "ask"],
    ["「Turnlane から答える」がオフ", { ...base, instruct: false }, "none"],
    ["報告の項目", { ...base, report: true }, "none"],
  ] as const)("%s", (_, m, kind) => {
    expect(detailInputKind(m)).toBe(kind);
  });
});

function wait(over: Partial<WaitResponse> = {}): WaitResponse {
  return {
    workItemId: ID,
    followUpId: "fu-1",
    kind: "question",
    question: {
      text: "どちらで進めますか？\n\n1. 今のまま\n2. 直す",
      truncated: false,
      masked: false,
    },
    options: [
      { n: 1, label: "今のまま" },
      { n: 2, label: "直す" },
    ],
    canAllow: false,
    delivery: {
      deliverable: true,
      via: "tmux",
      terminal: "Ghostty",
      landing: "Ghostty · main:1.0",
      multiline: true,
    },
    readAt: 0,
    ...over,
  };
}

const seedWait = (w: WaitResponse) => (c: QueryClient) =>
  c.setQueryData([...waitKey(ID), "open"], w);

describe("広げた画面の「答える」: 問いは中、入力は下", () => {
  const brief = { kind: "question", turnId: "t1", followUpId: "fu-1" } as const;

  test("中（question）は問いの全文だけ。入力欄と送るは出さない", () => {
    const out = render(
      createElement(AnswerPart, { workItemId: ID, wait: brief, part: "question" }),
      seedWait(wait()),
    );
    expect(out).toContain('data-testid="answer-question"');
    expect(out).toContain("どちらで進めますか？");
    expect(out).not.toContain('data-testid="answer-input"');
    // AI の発言なので面を付けない地の文（パネルの「答える」は面のまま）
    expect(out).not.toContain("bg-sunken");
    const src = readFileSync(join(import.meta.dir, "../src/components/AnswerSection.tsx"), "utf8");
    expect(src).toMatch(
      /resize-y overflow-auto break-words rounded-\[8px\] bg-sunken[^"]*"\s+data-testid="answer-question"/,
    );
  });

  test("下（input）は選択肢・入力欄（5 行から）・送る。書きかけはパネルと同じ下書き", () => {
    setDetailDraft(ID, { answer: "2 で" });
    const out = render(
      createElement(AnswerPart, { workItemId: ID, wait: brief, part: "input" }),
      seedWait(wait()),
    );
    expect(out).not.toContain('data-testid="answer-question"');
    expect(out).toContain('data-testid="answer-option"');
    expect(out).toContain('rows="5"');
    expect(out).toContain("2 で");
    expect(out).toContain("送る · Ghostty · main:1.0");
  });

  test("送れない端末: 理由と「開く」", () => {
    const out = render(
      createElement(AnswerPart, { workItemId: ID, wait: brief, part: "input" }),
      seedWait(
        wait({
          delivery: {
            deliverable: false,
            via: null,
            terminal: "Warp",
            landing: null,
            multiline: false,
            reason: "unsupported",
          },
        }),
      ),
      "en",
    );
    expect(out).toContain('data-testid="answer-cant"');
    expect(out).toContain("Can&#x27;t send to this terminal");
    expect(out).toContain('data-testid="answer-open"');
    expect(out).not.toContain('data-testid="answer-input"');
  });

  test("許可待ち: 中には出さず、下に「許可する」", () => {
    const { question: _q, options: _o, ...rest } = wait();
    const w: WaitResponse = { ...rest, kind: "permission", canAllow: true };
    const pbrief = { ...brief, kind: "permission" } as const;
    expect(
      render(
        createElement(AnswerPart, { workItemId: ID, wait: pbrief, part: "question" }),
        seedWait(w),
      ),
    ).toBe("");
    expect(
      render(
        createElement(AnswerPart, { workItemId: ID, wait: pbrief, part: "input" }),
        seedWait(w),
      ),
    ).toContain('data-testid="answer-allow"');
  });
});

describe("最後の返答", () => {
  const seed = (r: Partial<LastReplyResponse>) => (c: QueryClient) =>
    c.setQueryData([...lastReplyKey(ID), V], { workItemId: ID, readAt: 0, ...r });
  const reply = {
    state: "ok",
    text: "直しました。\n\n- **幅**を揃えた",
    truncated: false,
    masked: false,
    instruct: OK,
  } as const;

  test("パネル: 見出しの右に「広げる f」", () => {
    const out = render(
      createElement(LastReplySection, { workItemId: ID, version: V, expand: true }),
      seed(reply),
    );
    expect(out).toContain('data-testid="detail-expand"');
    expect(out).toContain('aria-label="広げる"');
    // ツールチップは図つきの問いの「広げる」と同じ言葉とキー
    const src = readFileSync(join(import.meta.dir, "../src/components/DetailExpand.tsx"), "utf8");
    expect(src).toContain('tipProps(t("ask.expand"), "f")');
  });

  test("広げた画面（reply）: 返答の全文だけ（高さを切らない）。次の指示は下に固定するので出さない", () => {
    const out = render(
      createElement(LastReplySection, { workItemId: ID, version: V, part: "reply" }),
      seed(reply),
    );
    expect(out).toContain("<strong>幅</strong>");
    expect(out).not.toContain("max-height");
    expect(out).not.toContain('data-testid="ai-instruct"');
    expect(out).not.toContain('data-testid="detail-expand"');
  });

  test("広げた画面（reply）は面の無い地の文で、見出しは薄い小さい字。パネルの節は面のまま", () => {
    const full = render(
      createElement(LastReplySection, { workItemId: ID, version: V, part: "reply" }),
      seed(reply),
    );
    expect(full).not.toContain("bg-sunken");
    expect(full).toMatch(/<h3 class="[^"]*text-\[11px\] text-fg3[^"]*">最後の返答<\/h3>/);
    const panel = render(
      createElement(LastReplySection, { workItemId: ID, version: V }),
      seed(reply),
    );
    expect(panel).toMatch(/bg-sunken[^"]*"[^>]*data-testid="ai-last-reply-text"/);
  });
});
