/**
 * 上部バーの「空き時間」（ux-mvp 4.25）: 空き時間を送る画面を開くボタン。名前（aria-label）とツールチップ（「空き時間を文にして送る · ⇧F」）
 * を持ち、見た目は「記録」と同じ作り。狭いときはアイコンだけにしても名前は残す
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../src/i18n/index.tsx";
import { keyHint } from "../src/keys/keymap.ts";
import { FreeButton } from "../src/layout/AppShell.tsx";

// 今の表記（既定は shift+f。⌘ の無い文字は小文字のまま出す。デイビューの「空き」のツールチップと同じ）
const KEY = keyHint("shareFree");

test("「空き時間」のツールチップに出すキーがある", () => {
  expect(KEY.length).toBeGreaterThan(0);
});

function render(locale: "ja" | "en", compact = false): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale } as Parameters<typeof I18nProvider>[0],
      createElement(FreeButton, { compact }),
    ),
  );
}

const attr = (h: string, name: string) => h.match(new RegExp(`${name}="([^"]*)"`))?.[1];

describe("上部バーの「空き時間」", () => {
  test("日本語: 文字は「空き時間」、名前があり、ツールチップは「空き時間を文にして送る · ⇧F のキー」", () => {
    const h = render("ja");
    expect(h).toContain('type="button"');
    expect(h).toContain('data-testid="open-free"');
    expect(attr(h, "aria-label")).toBe("空き時間");
    expect(attr(h, "aria-haspopup")).toBe("dialog");
    expect(attr(h, "title")).toBe(`空き時間を文にして送る · ${KEY}`);
    expect(h).toContain(">空き時間</button>");
  });

  test("英語: Free time", () => {
    const h = render("en");
    expect(attr(h, "aria-label")).toBe("Free time");
    expect(attr(h, "title")).toBe(`Share free time as text · ${KEY}`);
    expect(h).toContain(">Free time</button>");
  });

  test("狭いときはアイコンだけ。名前とツールチップは残す", () => {
    const h = render("ja", true);
    expect(h).not.toContain(">空き時間</button>");
    expect(attr(h, "aria-label")).toBe("空き時間");
    expect(attr(h, "title")).toBe(`空き時間を文にして送る · ${KEY}`);
  });

  test("見た目は「記録」と同じ作り（高さ・角・余白・文字・ホバーの面）。「！」を使わない", () => {
    const h = render("ja");
    const cls = attr(h, "class") ?? "";
    for (const c of [
      "h-7",
      "rounded-card",
      "px-2.5",
      "gap-1.5",
      "text-body",
      "text-fg2",
      "hover:bg-sunken",
    ])
      expect(cls.split(" ")).toContain(c);
    expect(h).not.toMatch(/[!！]/);
  });

  test("上部バーでは「記録」の直後、「新規」の前に置き、ボード・デイビュー以外でも出す", () => {
    const src = readFileSync(join(import.meta.dir, "../src/layout/AppShell.tsx"), "utf8");
    const record = src.indexOf("{onDay || onBoard ? <RecordButton /> : null}");
    const free = src.indexOf("<FreeButton compact={omit >= 4} />");
    const add = src.indexOf("<NewButton compact={omit >= 4} />");
    expect(record).toBeGreaterThan(0);
    expect(free).toBeGreaterThan(record);
    expect(add).toBeGreaterThan(free);
  });
});
