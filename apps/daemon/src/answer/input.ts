/**
 * 答える・次の指示の入力の形（m2-api 31・35 章）。HTTP のルート（`POST /api/work-items/:id/answer`・`/instruct`）と
 * 拡張の部品（`ExtDeps.ai.answer`・`ai.instruct`。ADR 0024）が同じ検証を通す
 */
import { ANSWER_MAX } from "@turnlane/core";
import { z } from "zod";

/** 答え: 文か、許可待ちの「許可する」（m2-api 31章）。どれか 1 つ */
export const answerInput = z.union([
  z.object({ text: z.string().min(1).max(ANSWER_MAX) }).strict(),
  z.object({ allow: z.literal(true) }).strict(),
  // AskUserQuestion の問いごとの答え（届け先が hook のときだけ。ADR 0023）。中身の検証は core の parseAskChoices
  z
    .object({
      choices: z
        .array(
          z.union([
            z.object({ options: z.array(z.number().int().min(0).max(63)).min(1).max(64) }).strict(),
            z.object({ text: z.string().min(1).max(ANSWER_MAX) }).strict(),
          ]),
        )
        .min(1)
        .max(16),
    })
    .strict(),
]);

/** 次の指示: 文だけ（m2-api 35章） */
export const instructInput = z.object({ text: z.string().min(1).max(ANSWER_MAX) }).strict();
