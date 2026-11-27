/**
 * 指示に画像を添える（ADR 0029）の web 側: どれを送るか（種類・大きさ）、パスをカーソルの位置に入れる形、失敗の言葉、
 * 次の指示の入力欄の見え方（広げた画面だけに「画像は落とすか ⌘V で貼る」、送れないときは落とす所を付けない）。
 * 落とす・貼るの通しは e2e（detail-image-attach）
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { InstructCheck } from "@turnlane/core/web";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextInstruction } from "../src/components/NextInstruction.tsx";
import { en } from "../src/i18n/en.ts";
import { I18nProvider } from "../src/i18n/index.tsx";
import { ja } from "../src/i18n/ja.ts";
import { resetDetailExpandForTest } from "../src/lib/detail-expand.ts";
import {
  checkImageFile,
  hasFiles,
  IMAGE_MAX_BYTES,
  imageErrorKey,
  insertPaths,
} from "../src/lib/image-attach.ts";

const P = "/var/folders/xy/T/turnlane-images/img-1795741200000-0123456789ab.png";
const Q = "/var/folders/xy/T/turnlane-images/img-1795741200001-0123456789ac.jpg";

describe("どれを送るか", () => {
  test.each([
    ["image/png", 10, "ok"],
    ["image/jpeg", IMAGE_MAX_BYTES, "ok"],
    ["image/gif", 1, "ok"],
    ["image/webp", 1, "ok"],
    ["image/png", IMAGE_MAX_BYTES + 1, "too_large"],
    ["image/svg+xml", 10, "not_image"],
    ["image/heic", 10, "not_image"],
    ["application/pdf", 10, "not_image"],
    ["", 10, "not_image"],
  ] as const)("%s %d → %s", (type, size, want) => {
    expect(checkImageFile({ type, size })).toBe(want);
  });
  test("ファイルのドラッグだけを受ける（文字のドラッグは今までどおり）", () => {
    expect(hasFiles(["Files"])).toBe(true);
    expect(hasFiles(["text/plain", "Files"])).toBe(true);
    expect(hasFiles(["text/plain"])).toBe(false);
    expect(hasFiles(undefined)).toBe(false);
  });
  test("上限はデーモンと同じ 10MB", () => {
    expect(IMAGE_MAX_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe("カーソルの位置にパスを入れる", () => {
  test.each([
    ["空の欄", "", 0, 0, [P], `${P} `],
    ["文の後ろ", "これを見て", 5, 5, [P], `これを見て ${P} `],
    ["文の途中（前後に空白を足す）", "左右", 1, 1, [P], `左 ${P} 右`],
    ["空白の後ろには足さない", "見て ", 3, 3, [P], `見て ${P} `],
    ["改行の間（前後に空白を足さない）", "a\n\nb", 2, 2, [P], `a\n${P}\nb`],
    ["選んだ範囲は置き換える", "ここを置き換え", 2, 7, [P], `ここ ${P} `],
    ["2 枚は空白で区切る", "", 0, 0, [P, Q], `${P} ${Q} `],
    ["位置が文より後ろなら末尾", "abc", 99, 99, [P], `abc ${P} `],
  ] as const)("%s", (_, text, s, e, paths, want) => {
    const r = insertPaths(text, s, e, paths);
    expect(r.text).toBe(want);
    // カーソルはパス（と後ろの空白）の後ろ = 残した後ろの文の手前
    expect(r.caret).toBe(want.length - text.slice(Math.min(e, text.length)).length);
  });
  test("パスが無ければ変えない", () => {
    expect(insertPaths("abc", 1, 1, [])).toEqual({ text: "abc", caret: 1 });
  });
});

describe("失敗の言葉", () => {
  test.each([
    ["too_large", "image.tooLarge"],
    ["not_image", "image.notImage"],
    ["empty", "image.notImage"],
    ["forbidden", "image.failed"],
    ["network", "image.failed"],
    ["http_500", "image.failed"],
  ] as const)("%s → %s", (code, key) => {
    expect(imageErrorKey(code)).toBe(key);
  });
  test("日本語と英語の両方がある", () => {
    for (const k of [
      "image.drop",
      "image.hint",
      "image.uploading",
      "image.tooLarge",
      "image.notImage",
      "image.failed",
    ] as const) {
      expect(en[k]).toBeTruthy();
      expect(ja[k]).toBeTruthy();
    }
    expect(ja["image.tooLarge"]).toContain("10MB");
    expect(en["image.tooLarge"]).toContain("10 MB");
  });
});

const OK: InstructCheck = {
  ok: true,
  via: "tmux",
  terminal: "Ghostty",
  landing: "Ghostty · main:1.0",
  multiline: true,
};

function render(el: ReactElement, locale: "ja" | "en" = "ja") {
  const client = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], el),
    ),
  );
}

describe("次の指示の入力欄", () => {
  beforeEach(() => resetDetailExpandForTest());
  test("広げた画面は「画像は落とすか ⌘V で貼る」を出す。細いパネルは出さない（落とす・貼るはどちらもできる）", () => {
    const full = render(
      createElement(NextInstruction, { workItemId: "w", version: "v", check: OK, layout: "full" }),
    );
    const panel = render(
      createElement(NextInstruction, { workItemId: "w", version: "v", check: OK }),
    );
    expect(full).toContain("画像は落とすか ⌘V で貼る");
    expect(panel).not.toContain("画像は落とすか");
    const fullEn = render(
      createElement(NextInstruction, { workItemId: "w", version: "v", check: OK, layout: "full" }),
      "en",
    );
    expect(fullEn).toContain("Drop or ⌘V an image");
  });
  test("ドラッグしていない間は落とす所の札を出さない", () => {
    const full = render(
      createElement(NextInstruction, { workItemId: "w", version: "v", check: OK, layout: "full" }),
    );
    expect(full).not.toContain('data-testid="ai-instruct-drop"');
    expect(full).not.toContain("border-dashed");
  });
});
