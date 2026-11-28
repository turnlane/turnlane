/**
 * ライセンスの表記（ADR 0015 の決定 2）。設定の「このアプリについて」と `turnlane licenses` が読む。
 * 本体の分（LICENSE と THIRD_PARTY_NOTICES.md）が先頭で、拡張を組み込んだビルドだけ拡張の分が続く
 */

/** 1 つの配布の単位（本体か、1 つの拡張）の表記 */
export interface NoticeSet {
  /** 本体は `turnlane`、拡張は拡張の id */
  id: string;
  /** 拡張の分か（本体は false） */
  ext: boolean;
  /** 画面に出す名前（本体は `Turnlane`、拡張は extension.json の notices.name） */
  name: string;
  /** ライセンスの全文 */
  license: string;
  /** 第三者の部品の表記（Markdown のまま）。無ければ null */
  thirdParty: string | null;
}

/** GET /api/notices */
export interface NoticesResponse {
  notices: NoticeSet[];
}

/** 第三者の部品の表記（生成した THIRD_PARTY_NOTICES.md）の表の行の数（部品の件数）。表の頭と区切りの行は数えない */
export function thirdPartyCount(md: string | null): number {
  if (!md) return 0;
  let n = 0;
  let inTable = false;
  for (const line of md.split("\n")) {
    if (!line.startsWith("|")) {
      inTable = false;
      continue;
    }
    if (!inTable) {
      // 表の頭（1 行目）
      inTable = true;
      continue;
    }
    if (/^\|[\s|:-]+\|$/.test(line)) continue;
    n++;
  }
  return n;
}
