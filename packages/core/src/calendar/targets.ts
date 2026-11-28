/**
 * 新しい予定の書き先にできるカレンダー（予定の作成の書き先の選択。D-093）。画面（作成のポップオーバー）と拡張の口
 * （ExtDeps.calendar.eventTargets）が同じ規則を使う: 書き込めて無視していない（role = source）カレンダーと、
 * 設定の書き先（Calendar.app のデフォルトカレンダー。無視していても含める）
 */
export function isEventTarget(
  c: { id: string; writable: boolean; role: string },
  defaultId: string | null | undefined,
): boolean {
  return (c.writable && c.role === "source") || c.id === defaultId;
}

/** 書き先の並び: アカウントごと（アカウント名・名前の順。アカウントの無いものは先頭） */
export function compareEventTargets(
  a: { account: string | null; name: string },
  b: { account: string | null; name: string },
): number {
  return (a.account ?? "").localeCompare(b.account ?? "") || a.name.localeCompare(b.name);
}
