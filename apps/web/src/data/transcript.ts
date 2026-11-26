/**
 * 会話をさかのぼる（GET /api/work-items/:id/transcript。ADR 0026）: 広げた画面を開いている間だけ読み、閉じたら捨てる
 * （部品の状態に持つだけ。TanStack Query のキャッシュにも置かない）。
 *
 * - 開いたとき: 末尾から 1 回分（デーモンの既定の 20 件）
 * - 上へ動かしたとき（loadOlder）: 一番上の項目の位置を before に渡して前の 1 回分を上に足す
 * - 項目の状態・最後の活動（version）が変わったとき: 末尾を読み直してつなぐ（新しい返答・伸びた最後の項目）。重ならなければ
 *   after で抜けを埋める。セッションが変わったら読み直した末尾に置き換える
 */
import type { TranscriptPage, TranscriptState } from "@turnlane/core/web";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, unwrap } from "../lib/api.ts";
import {
  mergeAfter,
  mergeTail,
  prependOlder,
  refreshCursor,
  type TalkRange,
} from "../lib/transcript.ts";

/** 抜けを埋めるときに 1 回に読む件数と、読む回数の上限 */
const FILL_LIMIT = 50;
const FILL_ROUNDS = 10;

export interface TalkView {
  /** loading: 最初の読み込みの前。failed: 読み込みが落ちた（通信など） */
  status: "loading" | "failed" | TranscriptState;
  range: TalkRange | null;
  loadingOlder: boolean;
  olderFailed: boolean;
  /** 前の分を上に足した回数（部品が見ている位置を保つ合図） */
  prepends: number;
  loadOlder: () => void;
}

type Q = { before?: string; after?: string; limit?: string };

function fetchPage(id: string, query: Q): Promise<TranscriptPage> {
  return unwrap<TranscriptPage>(
    api.api["work-items"][":id"].transcript.$get({ param: { id }, query }),
  );
}

const tailOf = (p: TranscriptPage) => ({
  sessionId: p.sessionId ?? "",
  entries: p.entries ?? [],
  hasBefore: p.hasBefore ?? false,
});

type State = Omit<TalkView, "loadOlder">;
const INITIAL: State = {
  status: "loading",
  range: null,
  loadingOlder: false,
  olderFailed: false,
  prepends: 0,
};

export function useTranscript(workItemId: string, version: string, enabled = true): TalkView {
  // 正は ref（読み込みの結果は最新の状態に対してつなぐ）。描き直しは state で起こす
  const store = useRef<State>(INITIAL);
  const [, rerender] = useState(0);
  const alive = useRef(true);
  const seq = useRef(0);
  const commit = useCallback((next: Partial<State>) => {
    store.current = { ...store.current, ...next };
    if (alive.current) rerender((n) => n + 1);
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const my = ++seq.current;
    const stale = () => !alive.current || my !== seq.current;
    try {
      const tail = await fetchPage(workItemId, {});
      if (stale()) return;
      if (tail.state !== "ok") {
        commit({ status: tail.state, range: null });
        return;
      }
      const m = mergeTail(store.current.range, tailOf(tail));
      if (m.kind !== "gap") {
        commit({ status: "ok", range: m.range });
        return;
      }
      // 末尾の 1 回分より多く増えた: 手元の続きから after で埋める
      let after = store.current.range ? refreshCursor(store.current.range) : null;
      for (let i = 0; after && i < FILL_ROUNDS; i++) {
        const p = await fetchPage(workItemId, { after, limit: String(FILL_LIMIT) });
        if (stale()) return;
        const cur = store.current.range;
        if (p.state !== "ok" || !cur) {
          commit({ status: "ok", range: { ...tailOf(tail) } });
          return;
        }
        const next = mergeAfter(cur, after, p.entries ?? []);
        commit({ status: "ok", range: next });
        if (!p.hasAfter) return;
        after = next.entries.at(-1)?.cursor ?? null;
      }
    } catch {
      if (stale()) return;
      // 一時の失敗は今の中身のまま
      if (!store.current.range) commit({ status: "failed" });
    }
  }, [workItemId, commit]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 項目の状態・最後の活動が変わったら読み直す
  useEffect(() => {
    if (enabled) void refresh();
  }, [refresh, version, enabled]);

  const loadOlder = useCallback(() => {
    const s = store.current;
    const first = s.range?.entries[0]?.cursor;
    if (s.loadingOlder || !s.range?.hasBefore || !first) return;
    const sessionId = s.range.sessionId;
    commit({ loadingOlder: true, olderFailed: false });
    void (async () => {
      try {
        const p = await fetchPage(workItemId, { before: first });
        if (!alive.current) return;
        const cur = store.current.range;
        if (p.state === "ok" && cur && cur.sessionId === sessionId && p.sessionId === sessionId) {
          commit({
            loadingOlder: false,
            range: prependOlder(cur, tailOf(p)),
            prepends: store.current.prepends + 1,
          });
          return;
        }
        // 記録が書き換わった（位置が合わない）・セッションが変わった: 末尾から読み直す
        if (p.state === "bad_cursor" || p.state === "ok") {
          commit({ loadingOlder: false, range: null });
          await refresh();
          return;
        }
        commit({ loadingOlder: false, olderFailed: true });
      } catch {
        if (alive.current) commit({ loadingOlder: false, olderFailed: true });
      }
    })();
  }, [workItemId, commit, refresh]);

  return { ...store.current, loadOlder };
}
