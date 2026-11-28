/**
 * turnlane licenses [--json]（ADR 0015 の決定 2）: 本体と、組み込んだ拡張のライセンスの全文と第三者の部品の表記。
 * 設定の「このアプリについて」と同じ GET /api/notices を読む（拡張の分はデーモンに組み込んだ拡張から来る。CLI は拡張を知らない）
 */
import type { NoticeSet, NoticesResponse } from "@turnlane/core/api";
import { callApi, daemonHealth } from "../client.ts";
import type { CliEnv } from "../env.ts";
import { notRunning, tr } from "../lang.ts";

/** 1 つの表記の文（見出し・ライセンスの全文・第三者の部品の表記） */
export function noticeText(n: NoticeSet): string {
  const kind = n.ext
    ? tr(
        "extension in this build · separate license",
        "このビルドに入っている拡張 · 本体とは別のライセンス",
      )
    : tr("Turnlane itself · MIT License", "本体 · MIT ライセンス");
  const rule = "=".repeat(72);
  const out = [rule, `${n.name} (${kind})`, rule, "", n.license, ""];
  if (n.thirdParty) out.push(n.thirdParty, "");
  return out.join("\n");
}

export async function licensesCommand(env: CliEnv, o: { json: boolean }): Promise<number> {
  if (!(await daemonHealth(env))) {
    env.err(notRunning());
    return 1;
  }
  const res = await callApi<NoticesResponse>(env.paths, "GET", "/api/notices");
  if (!res.ok) {
    env.err(tr(`Request failed (HTTP ${res.status})`, `取得に失敗しました（HTTP ${res.status}）`));
    return 1;
  }
  if (o.json) {
    env.out(JSON.stringify(res.data));
    return 0;
  }
  env.out(res.data.notices.map(noticeText).join("\n"));
  return 0;
}
