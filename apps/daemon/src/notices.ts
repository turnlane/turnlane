/**
 * ライセンスの表記（ADR 0015 の決定 2。`GET /api/notices`）。単一バイナリでは scripts/build.ts が作る
 * .build/notices.gen.ts の一覧（本体の LICENSE・THIRD_PARTY_NOTICES.md と、組み込んだ拡張の extension.json の notices）を
 * bin.ts が渡す。ソースから動かすとき（dev:daemon・dev-board・テスト）は、リポジトリの直下のファイルから本体の分を読む
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { NoticeSet } from "@turnlane/core/api";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

export const CORE_NOTICE_ID = "turnlane";

/** 本体の分 */
export function coreNotice(license: string, thirdParty: string | null): NoticeSet {
  return {
    id: CORE_NOTICE_ID,
    ext: false,
    name: "Turnlane",
    license: license.trim(),
    thirdParty: thirdParty?.trim() || null,
  };
}

/** リポジトリの直下の LICENSE と THIRD_PARTY_NOTICES.md から本体の分を読む。LICENSE が無ければ空（単一バイナリの中など） */
export function repoNotices(root = REPO_ROOT): NoticeSet[] {
  const license = join(root, "LICENSE");
  if (!existsSync(license)) return [];
  const third = join(root, "THIRD_PARTY_NOTICES.md");
  return [
    coreNotice(
      readFileSync(license, "utf8"),
      existsSync(third) ? readFileSync(third, "utf8") : null,
    ),
  ];
}
