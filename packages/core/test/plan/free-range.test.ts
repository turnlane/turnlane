import { describe, expect, test } from "bun:test";
import { wallToEpoch } from "../../src/dates.ts";
import {
  daySlots,
  FREE_RANGE_MAX_DAYS,
  type FreeDayInput,
  freeDateLabel,
  freeRange,
  freeText,
  gmtOffset,
  rangeDays,
  resolveFreeRange,
  tzLine,
} from "../../src/plan/free-range.ts";

const TOKYO = "Asia/Tokyo";
const NY = "America/New_York";

/** tz の壁時計 `YYYY-MM-DD` `HH:MM` → epoch ms */
function at(date: string, hhmm: string, tz = TOKYO): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  return wallToEpoch(y, mo, d, h * 60 + mi, tz);
}
const iv = (date: string, a: string, b: string, tz = TOKYO) => ({
  start: at(date, a, tz),
  end: at(date, b, tz),
});

function day(
  date: string,
  o: Partial<FreeDayInput> & { hours?: [string, string] | null; tz?: string } = {},
): FreeDayInput {
  const tz = o.tz ?? TOKYO;
  const hours = o.hours === undefined ? (["10:00", "19:00"] as [string, string]) : o.hours;
  return {
    date,
    logicalPhase: o.logicalPhase ?? "future",
    plannedHours: hours ? iv(date, hours[0], hours[1], tz) : null,
    workday: o.workday ?? true,
    timeBlocks: o.timeBlocks ?? [],
  };
}

// 2026-11-29（日）9:00 JST を「今」にする
const NOW = at("2026-11-29", "09:00");

describe("freeRange（期間の空き。デイビューの空き枠と同じ決まり）", () => {
  test("busy な予定と時間ブロックを引き、最低の長さに足りない枠と空きの無い日は飛ばす", () => {
    const days = [
      day("2026-11-30", { timeBlocks: [iv("2026-11-30", "16:00", "16:30")] }),
      day("2026-12-01"),
      day("2026-12-02"),
    ];
    const busy = [
      iv("2026-11-30", "12:00", "14:00"),
      // 12/1 は計画の目安の間ずっと埋まっている
      iv("2026-12-01", "09:00", "19:30"),
      // 12/2: 10:00〜10:20 の空き（20 分）は最低 30 分に足りない
      iv("2026-12-02", "10:20", "18:00"),
    ];
    expect(freeRange(days, busy, NOW, 30)).toEqual([
      {
        date: "2026-11-30",
        slots: [
          iv("2026-11-30", "10:00", "12:00"),
          iv("2026-11-30", "14:00", "16:00"),
          iv("2026-11-30", "16:30", "19:00"),
        ],
      },
      { date: "2026-12-02", slots: [iv("2026-12-02", "18:00", "19:00")] },
    ]);
    // 最低の長さを下げると 20 分の枠も出る（15 分単位で切る決まりは同じ）
    expect(freeRange(days.slice(2), busy, NOW, 15)[0]?.slots[0]).toEqual(
      iv("2026-12-02", "10:00", "10:15"),
    );
  });

  test("計画の目安の無い曜日・稼働日でない日・過去の日は飛ばす", () => {
    const days = [
      day("2026-11-28", { logicalPhase: "past" }),
      day("2026-12-05", { hours: null }),
      day("2026-12-07", { workday: false }),
      day("2026-12-08"),
    ];
    expect(freeRange(days, [], NOW, 30).map((d) => d.date)).toEqual(["2026-12-08"]);
  });

  test("日をまたぐ予定は両方の日の空きから引く", () => {
    const days = [day("2026-11-30", { hours: ["10:00", "23:00"] }), day("2026-12-01")];
    const overnight = { start: at("2026-11-30", "22:00"), end: at("2026-12-01", "11:30") };
    expect(freeRange(days, [overnight], NOW, 30)).toEqual([
      { date: "2026-11-30", slots: [iv("2026-11-30", "10:00", "22:00")] },
      { date: "2026-12-01", slots: [iv("2026-12-01", "11:30", "19:00")] },
    ]);
  });

  test("今日は今より後だけ（15 分単位に切り上げ）。今日の残りが最低の長さに足りなければ今日は出さない", () => {
    const today = day("2026-11-29", { logicalPhase: "today" });
    // 今 13:07 → 13:15 から
    const t1 = at("2026-11-29", "13:07");
    expect(daySlots(today, [], t1)).toEqual([iv("2026-11-29", "13:15", "19:00")]);
    // 今 18:40 → 18:45〜19:00 の 15 分しか残らない
    const t2 = at("2026-11-29", "18:40");
    expect(freeRange([today, day("2026-11-30")], [], t2, 30).map((d) => d.date)).toEqual([
      "2026-11-30",
    ]);
    expect(freeRange([today], [], t2, 15)).toEqual([
      { date: "2026-11-29", slots: [iv("2026-11-29", "18:45", "19:00")] },
    ]);
    // 計画の目安の終わりを過ぎていれば今日は空
    expect(freeRange([today], [], at("2026-11-29", "19:30"), 15)).toEqual([]);
  });

  test("夏時間の切り替わり（America/New_York の 2026-11-01）でも壁時計の 9:00〜17:00 のまま", () => {
    const now = at("2026-10-30", "08:00", NY);
    const days = ["2026-10-30", "2026-11-02"].map((d) =>
      day(d, { tz: NY, hours: ["09:00", "17:00"] }),
    );
    const r = freeRange(days, [iv("2026-11-02", "12:00", "13:00", NY)], now, 30);
    const text = freeText(r, {
      lang: "en",
      tz: NY,
      today: "2026-10-30",
      from: "2026-10-30",
      to: "2026-11-02",
      minMinutes: 30,
      withTz: true,
      now,
    });
    expect(text).toBe(
      [
        "Fri, Oct 30: 9:00–17:00",
        "Mon, Nov 2: 9:00–12:00, 13:00–17:00",
        // UTC との差が期間の中で変わるので名前だけ
        "Time zone: America/New_York",
      ].join("\n"),
    );
    expect(gmtOffset(at("2026-10-30", "09:00", NY), NY)).toBe("GMT-4");
    expect(gmtOffset(at("2026-11-02", "09:00", NY), NY)).toBe("GMT-5");
  });
});

describe("resolveFreeRange（期間。両端を含み、最大 31 日）", () => {
  const today = "2026-11-29";
  test.each([
    { q: {}, want: { ok: true, from: today, to: "2026-12-05" } },
    { q: { days: 3 }, want: { ok: true, from: today, to: "2026-12-01" } },
    {
      q: { from: "2026-12-01", days: 1 },
      want: { ok: true, from: "2026-12-01", to: "2026-12-01" },
    },
    {
      q: { from: "2026-12-01", to: "2026-12-31" },
      want: { ok: true, from: "2026-12-01", to: "2026-12-31" },
    },
    { q: { to: "2026-12-29" }, want: { ok: true, from: today, to: "2026-12-29" } },
    { q: { days: FREE_RANGE_MAX_DAYS }, want: { ok: true, from: today, to: "2026-12-29" } },
    { q: { to: "2026-12-30" }, want: { ok: false, error: "too_long" } },
    { q: { days: 32 }, want: { ok: false, error: "too_long" } },
    { q: { days: 0 }, want: { ok: false, error: "bad_range" } },
    { q: { days: 1.5 }, want: { ok: false, error: "bad_range" } },
    { q: { to: "2026-12-01", days: 3 }, want: { ok: false, error: "bad_range" } },
    { q: { from: "2026-12-02", to: "2026-12-01" }, want: { ok: false, error: "bad_range" } },
    { q: { from: "2026-13-01" }, want: { ok: false, error: "bad_date" } },
    { q: { to: "tomorrow" }, want: { ok: false, error: "bad_date" } },
  ])("$q", ({ q, want }) => {
    expect(resolveFreeRange({ today, ...q })).toEqual(want as never);
  });
  test("rangeDays は両端を含む", () => {
    expect(rangeDays("2026-11-29", "2026-11-29")).toBe(1);
    expect(rangeDays("2026-12-30", "2027-01-05")).toBe(7);
  });
});

describe("freeText（貼る文）", () => {
  const days = [
    {
      date: "2026-11-30",
      slots: [iv("2026-11-30", "10:00", "12:00"), iv("2026-11-30", "14:00", "16:00")],
    },
    { date: "2026-12-01", slots: [iv("2026-12-01", "09:30", "11:00")] },
    { date: "2026-12-03", slots: [iv("2026-12-03", "13:00", "18:30")] },
  ];
  const base = {
    tz: TOKYO,
    today: "2026-11-29",
    from: "2026-11-29",
    to: "2026-12-05",
    minMinutes: 30,
    now: NOW,
  };

  test("日本語: 1 日 1 行 `11/30(月) 10:00–12:00、14:00–16:00`", () => {
    expect(freeText(days, { ...base, lang: "ja" })).toBe(
      ["11/30(月) 10:00–12:00、14:00–16:00", "12/1(火) 9:30–11:00", "12/3(木) 13:00–18:30"].join(
        "\n",
      ),
    );
  });

  test("英語: `Mon, Nov 30: 10:00–12:00, 14:00–16:00`", () => {
    expect(freeText(days, { ...base, lang: "en" })).toBe(
      [
        "Mon, Nov 30: 10:00–12:00, 14:00–16:00",
        "Tue, Dec 1: 9:30–11:00",
        "Thu, Dec 3: 13:00–18:30",
      ].join("\n"),
    );
  });

  test("時間帯の 1 行は選んだときだけ最後に足す", () => {
    expect(
      freeText(days, { ...base, lang: "ja", withTz: true })
        .split("\n")
        .at(-1),
    ).toBe("時間帯: Asia/Tokyo (GMT+9)");
    expect(
      freeText(days, { ...base, lang: "en", withTz: true })
        .split("\n")
        .at(-1),
    ).toBe("Time zone: Asia/Tokyo (GMT+9)");
    expect(tzLine([], "Asia/Kolkata", "en", NOW)).toBe("Time zone: Asia/Kolkata (GMT+5:30)");
  });

  test("年をまたぐときは今日と年の違う日だけ年を出す", () => {
    const today = "2026-12-29";
    const xs = [
      { date: "2026-12-30", slots: [iv("2026-12-30", "10:00", "12:00")] },
      { date: "2027-01-04", slots: [iv("2027-01-04", "10:00", "12:00")] },
    ];
    const o = { ...base, today, from: today, to: "2027-01-04" };
    expect(freeText(xs, { ...o, lang: "ja" })).toBe(
      "12/30(水) 10:00–12:00\n2027/1/4(月) 10:00–12:00",
    );
    expect(freeText(xs, { ...o, lang: "en" })).toBe(
      "Wed, Dec 30: 10:00–12:00\nMon, Jan 4, 2027: 10:00–12:00",
    );
  });

  test("空きが無いときは期間と最低の長さを 1 行で", () => {
    expect(freeText([], { ...base, lang: "ja" })).toBe(
      "11/29(日)〜12/5(土) に 30 分以上の空きはありません。",
    );
    expect(freeText([], { ...base, lang: "en" })).toBe(
      "No free time of 30 min or more from Sun, Nov 29 to Sat, Dec 5.",
    );
    expect(freeText([], { ...base, to: base.from, minMinutes: 60, lang: "en" })).toBe(
      "No free time of 60 min or more on Sun, Nov 29.",
    );
    expect(freeText([], { ...base, lang: "ja", withTz: true })).toBe(
      "11/29(日)〜12/5(土) に 30 分以上の空きはありません。\n時間帯: Asia/Tokyo (GMT+9)",
    );
  });

  test("時刻のほかは何も入れない（行は日付と時刻と区切りだけ）", () => {
    for (const lang of ["ja", "en"] as const)
      for (const line of freeText(days, { ...base, lang }).split("\n"))
        expect(line).toMatch(
          /^(\d{1,2}\/\d{1,2}\([月火水木金土日]\)|[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}:) \d{1,2}:\d{2}–\d{1,2}:\d{2}((、|, )\d{1,2}:\d{2}–\d{1,2}:\d{2})*$/,
        );
  });

  test("freeDateLabel", () => {
    expect(freeDateLabel("2026-11-30", "ja", "2026-11-29")).toBe("11/30(月)");
    expect(freeDateLabel("2026-11-30", "en", "2026-11-29")).toBe("Mon, Nov 30");
    expect(freeDateLabel("2025-12-31", "en", "2026-01-02")).toBe("Wed, Dec 31, 2025");
  });

  test("時刻は 24 時間で先頭の 0 を付けない（画面の時刻と同じ）", () => {
    expect(
      freeText([{ date: "2026-11-30", slots: [iv("2026-11-30", "09:00", "21:45")] }], {
        ...base,
        lang: "en",
      }),
    ).toBe("Mon, Nov 30: 9:00–21:45");
  });
});
