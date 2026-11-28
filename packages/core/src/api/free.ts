/**
 * 期間の空き（GET /api/free-slots。m2-api.md 46 章）: 日ごとの空き枠と、そのまま貼れる文。
 * 決まりはデイビューの空き枠と同じ（core の plan/free-range.ts）。予定の題・場所・カレンダー名は返さない。
 */
import { z } from "zod";
import type { Interval, LocalDate, ReadMeta } from "./common.ts";

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const intText = z
  .string()
  .regex(/^\d{1,4}$/)
  .transform(Number);

export const freeSlotsQuery = z.object({
  /** 始まりの日（既定は今日の論理日） */
  from: localDate.optional(),
  /** 終わりの日（両端を含む）。days とどちらか */
  to: localDate.optional(),
  /** from からの日数（1〜31。既定 7） */
  days: intText.optional(),
  /** 最低の長さ（分。15〜1440。既定 30） */
  min: intText.optional(),
  /** 文の言語（既定は設定の言語。「システム」なら英語） */
  lang: z.enum(["en", "ja"]).optional(),
  /** `1` なら文の最後に時間帯の 1 行を足す */
  tz: z.enum(["0", "1"]).optional(),
});

export interface FreeSlotsDay {
  date: LocalDate;
  /** 最低の長さ以上の空き枠（15 分単位。今日は今より後だけ） */
  slots: Interval[];
}

export interface FreeSlotsResponse extends ReadMeta {
  from: LocalDate;
  to: LocalDate;
  minMinutes: number;
  lang: "en" | "ja";
  /** 空きのある日だけ（計画の目安の無い日・空きの無い日は入れない） */
  days: FreeSlotsDay[];
  /** 貼る文（1 日 1 行。空きが無ければその旨の 1 行） */
  text: string;
}
