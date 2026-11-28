/**
 * turnlane free [--from YYYY-MM-DD] [--to YYYY-MM-DD | --days N] [--min <分>] [--lang en|ja] [--tz] [--copy] [--json]
 * （m2-api.md 46 章）: 期間の空きを 1 日 1 行の文で出す。既定は今日から 7 日・最低 30 分。デーモンの API を呼ぶだけ。
 */
import { isLocalDate } from "@turnlane/core";
import type { FreeSlotsResponse } from "@turnlane/core/api";
import { FREE_MIN_HIGHEST, FREE_MIN_LOWEST, FREE_RANGE_MAX_DAYS } from "@turnlane/core/web";
import { callApi } from "../client.ts";
import type { CliEnv } from "../env.ts";
import { lang, tr } from "../lang.ts";
import { type Copier, pbcopy, requireDaemon } from "./report.ts";

export interface FreeOptions {
  from?: string | undefined;
  to?: string | undefined;
  days?: string | undefined;
  min?: string | undefined;
  lang?: string | undefined;
  tz: boolean;
  copy: boolean;
  json: boolean;
  copier?: Copier;
}

const isInt = (s: string) => /^\d+$/.test(s);

/** 入力の誤り（デーモンに送る前に分かるもの）。無ければ null */
function badInput(o: FreeOptions): string | null {
  for (const [k, v] of [
    ["--from", o.from],
    ["--to", o.to],
  ] as const)
    if (v !== undefined && !isLocalDate(v))
      return tr(`${k} must be YYYY-MM-DD`, `${k} は YYYY-MM-DD`);
  if (o.to !== undefined && o.days !== undefined)
    return tr("Use --to or --days, not both", "--to と --days はどちらか 1 つ");
  if (
    o.days !== undefined &&
    !(isInt(o.days) && Number(o.days) >= 1 && Number(o.days) <= FREE_RANGE_MAX_DAYS)
  )
    return tr(`--days must be 1-${FREE_RANGE_MAX_DAYS}`, `--days は 1〜${FREE_RANGE_MAX_DAYS}`);
  if (
    o.min !== undefined &&
    !(isInt(o.min) && Number(o.min) >= FREE_MIN_LOWEST && Number(o.min) <= FREE_MIN_HIGHEST)
  )
    return tr(
      `--min must be ${FREE_MIN_LOWEST}-${FREE_MIN_HIGHEST} (minutes)`,
      `--min は ${FREE_MIN_LOWEST}〜${FREE_MIN_HIGHEST}（分）`,
    );
  if (o.lang !== undefined && o.lang !== "en" && o.lang !== "ja")
    return tr("--lang must be en or ja", "--lang は en か ja");
  return null;
}

/** デーモンが返した誤り（期間の向き・長さ）の文 */
function errorText(code: string | undefined): string {
  switch (code) {
    case "too_long":
      return tr(
        `The range can be up to ${FREE_RANGE_MAX_DAYS} days`,
        `期間は ${FREE_RANGE_MAX_DAYS} 日まで`,
      );
    case "bad_range":
      return tr("--to must not be before --from", "--to は --from より前にできません");
    case "bad_date":
      return tr("Date must be YYYY-MM-DD", "日付は YYYY-MM-DD");
    default:
      return tr("Request failed", "取得に失敗しました");
  }
}

export async function freeCommand(env: CliEnv, o: FreeOptions): Promise<number> {
  const bad = badInput(o);
  if (bad) {
    env.err(bad);
    return 2;
  }
  if (!(await requireDaemon(env))) return 1;
  const q = new URLSearchParams({
    ...(o.from ? { from: o.from } : {}),
    ...(o.to ? { to: o.to } : {}),
    ...(o.days ? { days: o.days } : {}),
    ...(o.min ? { min: o.min } : {}),
    // 文の言語は CLI の言語（--lang があればそれ）
    lang: o.lang ?? lang(),
    ...(o.tz ? { tz: "1" } : {}),
  });
  const res = await callApi<FreeSlotsResponse & { error?: string }>(
    env.paths,
    "GET",
    `/api/free-slots?${q}`,
  );
  if (!res.ok) {
    env.err(
      res.status === 400
        ? errorText(res.data?.error)
        : `${errorText(undefined)} (HTTP ${res.status})`,
    );
    return res.status === 400 ? 2 : 1;
  }
  const r = res.data;
  if (o.json) {
    const { from, to, tz, minMinutes, lang: l, days, text } = r;
    env.out(JSON.stringify({ from, to, tz, minMinutes, lang: l, days, text }));
  } else env.out(r.text);
  if (o.copy) {
    if (await (o.copier ?? pbcopy)(r.text))
      env.err(tr("Copied to the clipboard.", "クリップボードにコピーしました。"));
    else {
      env.err(tr("Could not copy to the clipboard.", "クリップボードにコピーできませんでした。"));
      return 1;
    }
  }
  return 0;
}
