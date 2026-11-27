/**
 * 広げた画面で会話をさかのぼる（ux-mvp 4.24、ADR 0026）: 読んだ範囲のつなぎ方（前の分・新しい返答・抜け・セッションの
 * 切り替わり）、最後の返答と重ねない規則、スクロールの位置（いつもの位置・上に足したときに保つ・下を追うか）、一覧の描き方
 * （発言者と時刻・ツールの 1 行・はじめの印・読めないとき）。応答は合成の値（デーモンには行かない）
 */
import { describe, expect, test } from "bun:test";
import type { TranscriptEntry } from "@turnlane/core/web";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TranscriptList, talkLastRole, talkTailKey } from "../src/components/Transcript.tsx";
import type { TalkView } from "../src/data/transcript.ts";
import { I18nProvider } from "../src/i18n/index.tsx";
import {
  following,
  homeTop,
  keepAfterPrepend,
  lastShownBelow,
  listedEntries,
  mergeAfter,
  mergeTail,
  prependOlder,
  refreshCursor,
  TALK_PAD,
  type TalkRange,
  talkNote,
  talkSpacing,
  talkTime,
  toolNames,
} from "../src/lib/transcript.ts";

const TZ = "Asia/Tokyo";
/** 2026-11-27 10:00 JST */
const T = Date.UTC(2026, 10, 27, 1, 0);

const e = (
  n: number,
  role: "user" | "assistant" = n % 2 ? "assistant" : "user",
  o: Partial<TranscriptEntry> = {},
): TranscriptEntry => ({
  cursor: `${n.toString(36)}.s1`,
  role,
  text: `${role} ${n}`,
  truncated: false,
  masked: false,
  at: T + n * 60_000,
  tools: [],
  toolCount: 0,
  ...o,
});
const range = (ns: number[], hasBefore = true, sessionId = "s1"): TalkRange => ({
  sessionId,
  entries: ns.map((n) => e(n)),
  hasBefore,
});
const cursors = (r: TalkRange) => r.entries.map((x) => x.cursor);

describe("読んだ範囲のつなぎ方", () => {
  test("前の分を上に足す。重なりは捨てる。1 件も読めなければ終わりにする", () => {
    const r = prependOlder(range([5, 6, 7]), { entries: [e(3), e(4), e(5)], hasBefore: true });
    expect(cursors(r)).toEqual(["3.s1", "4.s1", "5.s1", "6.s1", "7.s1"]);
    expect(r.hasBefore).toBe(true);
    expect(prependOlder(range([5]), { entries: [e(1)], hasBefore: false }).hasBefore).toBe(false);
    expect(prependOlder(range([5]), { entries: [], hasBefore: true }).hasBefore).toBe(false);
  });

  test("末尾を読み直す: 重なればそこから置き換える（伸びた最後の項目も新しい中身）", () => {
    const cur = range([1, 2, 3, 4]);
    const grown = { ...e(4), text: "assistant 4 and more" };
    const m = mergeTail(cur, { sessionId: "s1", entries: [e(3), grown, e(5)], hasBefore: true });
    expect(m.kind).toBe("merge");
    if (m.kind === "gap") throw new Error();
    expect(cursors(m.range)).toEqual(["1.s1", "2.s1", "3.s1", "4.s1", "5.s1"]);
    expect(m.range.entries[3]?.text).toBe("assistant 4 and more");
    // 手元の古い分は残す（前へたどった位置を失わない）
    expect(m.range.hasBefore).toBe(true);
    // 前の項目の中身は同じもの（描き直さない）
    expect(m.range.entries[0]).toBe(cur.entries[0] as TranscriptEntry);
  });

  test("末尾が手元の最初の項目まで含むなら末尾に置き換える。重ならなければ gap。セッションが変われば置き換える", () => {
    const cur = range([3, 4]);
    const m = mergeTail(cur, {
      sessionId: "s1",
      entries: [e(2), e(3), e(4), e(5)],
      hasBefore: false,
    });
    expect(m.kind === "merge" && cursors(m.range)).toEqual(["2.s1", "3.s1", "4.s1", "5.s1"]);
    expect(mergeTail(cur, { sessionId: "s1", entries: [e(30), e(31)], hasBefore: true }).kind).toBe(
      "gap",
    );
    expect(mergeTail(cur, { sessionId: "s2", entries: [e(1)], hasBefore: false }).kind).toBe(
      "reset",
    );
    expect(mergeTail(null, { sessionId: "s1", entries: [e(1)], hasBefore: false }).kind).toBe(
      "reset",
    );
  });

  test("抜けを after で埋める。after に渡すのは最後の 1 つ前", () => {
    const cur = range([1, 2, 3]);
    expect(refreshCursor(cur)).toBe("2.s1");
    expect(refreshCursor(range([1]))).toBeNull();
    const r = mergeAfter(cur, "2.s1", [{ ...e(3), text: "longer" }, e(4)]);
    expect(cursors(r)).toEqual(["1.s1", "2.s1", "3.s1", "4.s1"]);
    expect(r.entries[2]?.text).toBe("longer");
  });
});

describe("最後の返答と重ねない", () => {
  test("最後が AI の文で、下の節が最後の返答（か問い）を出しているときだけ一覧から外す", () => {
    const es = [e(0), e(1)];
    expect(lastShownBelow(es, { replyOk: true, questionShown: false })).toBe(true);
    expect(lastShownBelow(es, { replyOk: false, questionShown: true })).toBe(true);
    expect(lastShownBelow(es, { replyOk: false, questionShown: false })).toBe(false);
    // 最後が自分の指示（まだ返答が無い）・ツールだけの AI の項目は外さない
    expect(lastShownBelow([e(0)], { replyOk: true, questionShown: false })).toBe(false);
    expect(
      lastShownBelow([e(0), e(1, "assistant", { text: null, toolCount: 2 })], {
        replyOk: true,
        questionShown: false,
      }),
    ).toBe(false);
    expect(listedEntries(es, { replyOk: true, questionShown: false }).map((x) => x.cursor)).toEqual(
      ["0.s1"],
    );
  });
});

describe("スクロールの位置", () => {
  test("いつもの位置: 最後の返答の節が収まれば下端を画面の下に、収まらなければ上端を画面の上に", () => {
    // 節は 3000〜3300px、画面は 800px、全体は 3500px
    expect(
      homeTop({ currentTop: 3000, currentHeight: 300, clientHeight: 800, scrollHeight: 3500 }),
    ).toBe(3000 + 300 + TALK_PAD - 800);
    // 長い返答は上端から読む
    expect(
      homeTop({ currentTop: 3000, currentHeight: 2000, clientHeight: 800, scrollHeight: 5500 }),
    ).toBe(3000 - TALK_PAD);
    // 短い会話は 0（上へ動かせない）
    expect(
      homeTop({ currentTop: 100, currentHeight: 100, clientHeight: 800, scrollHeight: 500 }),
    ).toBe(0);
  });

  test("いつもの位置かそれより下なら下を追う。上を読んでいる途中は追わない", () => {
    expect(following(1000, 1000)).toBe(true);
    expect(following(1000 - TALK_PAD + 1, 1000)).toBe(true);
    expect(following(500, 1000)).toBe(false);
  });

  test("上に足したら、足した高さだけ位置を下げて見ている所を動かさない", () => {
    expect(keepAfterPrepend(120, 3000, 4800)).toBe(1920);
    expect(keepAfterPrepend(120, 3000, 3000)).toBe(120);
  });
});

describe("時刻・ツール・読めないとき", () => {
  test("今日は 10:05、ほかの日は 11/26 10:05（ASCII）", () => {
    expect(talkTime(T + 5 * 60_000, "2026-11-27", TZ)).toBe("10:05");
    expect(talkTime(T - 24 * 3_600_000, "2026-11-27", TZ)).toBe("11/26 10:00");
  });

  test("ツールの名前は呼んだ順に同じ名前を 1 つに", () => {
    expect(toolNames(["Read", "Edit", "Read", "Bash", "Read"])).toBe("Read ×3, Edit, Bash");
  });

  test("1 行を出すのは対応していない・消えた・読めないときだけ", () => {
    expect(talkNote("unsupported")).toBe("unsupported");
    expect(talkNote("gone")).toBe("gone");
    expect(talkNote("bad_cursor")).toBe("unreadable");
    expect(talkNote("off")).toBeNull();
    expect(talkNote("none")).toBeNull();
    expect(talkNote("ok")).toBeNull();
  });
});

function view(o: Partial<TalkView>): TalkView {
  return {
    status: "ok",
    range: null,
    loadingOlder: false,
    olderFailed: false,
    prepends: 0,
    loadOlder: () => {},
    ...o,
  };
}

function html(
  talk: TalkView,
  locale: "ja" | "en" = "ja",
  below = { replyOk: true, questionShown: false },
) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { locale } as Parameters<typeof I18nProvider>[0],
      createElement(TranscriptList, { talk, below, today: "2026-11-27", tz: TZ }),
    ),
  );
}

describe("一覧の描き方", () => {
  test("発言者と時刻（読み上げの名前にも）、自分の指示は右寄せの箱、ツールは畳んだ 1 行、Markdown、最後の返答は出さない", () => {
    const r: TalkRange = {
      sessionId: "s1",
      hasBefore: false,
      entries: [
        e(0, "user", { text: "列の幅を **直して**" }),
        e(1, "assistant", { text: "読みます", tools: ["Read", "Read", "Edit"], toolCount: 3 }),
        e(2, "assistant", { text: "直しました（最後の返答）" }),
      ],
    };
    const out = html(view({ range: r }));
    expect(out).toContain('aria-label="これまでのやり取り"');
    expect(out).toContain('aria-label="自分 · 10:00"');
    expect(out).toContain('aria-label="AI · 10:01"');
    expect(out).toContain("<strong>直して</strong>");
    expect(out).toMatch(/data-role="user"[\s\S]*?bg-sunken/);
    expect(out).toMatch(/class="[^"]*items-end[^"]*"[^>]*data-role="user"/);
    expect(out).toContain("ツール 3 回");
    expect(out).toContain("Read ×2, Edit");
    expect(out).not.toContain("最後の返答）");
    expect(out).toContain('data-testid="talk-start"');
    expect(out).toContain("会話のはじめ");
    const en = html(view({ range: r }), "en");
    expect(en).toContain('aria-label="You · 10:00"');
    expect(en).toContain("3 tool calls");
    expect(en).toContain("Start of the conversation");
  });

  test("チャットの形: 自分の指示は右寄せで中身に合わせた幅（列の 75% まで）、頭は時刻だけ。AI の文は面も枠も無い", () => {
    const r: TalkRange = {
      sessionId: "s1",
      hasBefore: false,
      entries: [
        e(0, "user", { text: "短い指示" }),
        e(1, "assistant", { text: "AI の文" }),
        e(2, "user", { text: "次" }),
      ],
    };
    const out = html(view({ range: r }), "ja", { replyOk: false, questionShown: false });
    const user = /<article[^>]*data-role="user"[\s\S]*?<\/article>/.exec(out)?.[0] ?? "";
    const ai = /<article[^>]*data-role="assistant"[\s\S]*?<\/article>/.exec(out)?.[0] ?? "";
    expect(user).toContain("max-w-[75%]");
    expect(user).toMatch(/rounded-\[1[4-6]px\]/);
    expect(user).toContain("[overflow-wrap:anywhere]");
    // 名前は見出しに出さず読み上げのラベルに残す
    expect(user).toContain('aria-label="自分 · 10:00"');
    expect(user).not.toContain(">自分<");
    expect(user).toContain(">10:00<");
    expect(ai).toContain(">AI<");
    expect(ai).not.toContain("bg-sunken");
    expect(ai).not.toMatch(/\bborder\b/);
    expect(ai).not.toContain("rounded");
  });

  test("同じ人の続きは詰め、話し手が変わる所は広げる", () => {
    expect(talkSpacing(null, "user")).toBe("first");
    expect(talkSpacing("user", "user")).toBe("same");
    expect(talkSpacing("assistant", "assistant")).toBe("same");
    expect(talkSpacing("user", "assistant")).toBe("turn");
    expect(talkSpacing("assistant", "user")).toBe("turn");
    const r: TalkRange = {
      sessionId: "s1",
      hasBefore: false,
      entries: [e(0, "user"), e(1, "assistant"), e(2, "assistant"), e(3, "user")],
    };
    const out = html(view({ range: r }), "ja", { replyOk: false, questionShown: false });
    expect([...out.matchAll(/data-spacing="(\w+)"/g)].map((m) => m[1])).toEqual([
      "first",
      "turn",
      "same",
      "turn",
    ]);
    expect(talkLastRole(view({ range: r }), { replyOk: false, questionShown: false })).toBe("user");
    expect(
      talkLastRole(view({ status: "unsupported" }), { replyOk: true, questionShown: false }),
    ).toBe(null);
  });

  test("前がまだあれば「はじめ」は出さず、読んでいる間・読めなかったときの 1 行", () => {
    const r = range([1, 2, 3]);
    expect(html(view({ range: r }))).not.toContain("talk-start");
    expect(html(view({ range: r, loadingOlder: true }))).toContain("前のやり取りを読んでいます");
    expect(html(view({ range: r, olderFailed: true }), "en")).toContain(
      "Couldn&#x27;t read earlier messages",
    );
  });

  test("8,000 字で切った項目・伏せ字の印", () => {
    const r: TalkRange = {
      sessionId: "s1",
      hasBefore: false,
      entries: [e(0, "user", { truncated: true, masked: true })],
    };
    const out = html(view({ range: r }));
    expect(out).toContain("先頭の 8,000 字だけ");
    expect(out).toContain("伏せ");
  });

  test("読めない・対応していない: 1 行だけ（最後の返答の節は別に出る）。設定でオフ・セッションが無い・読む前は何も出さない", () => {
    expect(html(view({ status: "unsupported" }))).toContain("このツールの会話はさかのぼれません");
    expect(html(view({ status: "gone" }), "en")).toContain("The session log is gone");
    expect(html(view({ status: "unreadable" }))).toContain('data-state="unreadable"');
    expect(html(view({ status: "off" }))).toBe("");
    expect(html(view({ status: "none" }))).toBe("");
    expect(html(view({ status: "loading" }))).toBe("");
  });

  test("末尾の鍵は新しい項目・伸びた最後の項目で変わり、前の分を足しても変わらない", () => {
    const a = talkTailKey(view({ range: range([3, 4]) }));
    expect(talkTailKey(view({ range: range([2, 3, 4]) }))).toBe(a);
    expect(talkTailKey(view({ range: range([3, 4, 5]) }))).not.toBe(a);
    const grown = range([3, 4]);
    grown.entries[1] = { ...e(4), text: "assistant 4 and more" };
    expect(talkTailKey(view({ range: grown }))).not.toBe(a);
  });
});
