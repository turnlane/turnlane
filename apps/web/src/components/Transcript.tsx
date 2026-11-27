/**
 * 広げた画面の「これまでのやり取り」（ux-mvp 4.24 の「会話をさかのぼる」、ADR 0026）: 最後の返答（待ちなら問い）の節の
 * 上に、同じセッションの自分の指示と AI の文を古い順に並べる。読むだけ（検索・返信・差分・コピー用のボタンは無い。文字の選択と
 * コピーはふつうにできる）。
 *
 * - チャットの形: 自分の指示は右に寄せた角丸の箱（沈んだ面。幅は中身に合わせ、列の 75% まで。上に時刻だけを右寄せで薄く）、
 *   AI の文は左から列いっぱいの地の文（面も枠も無い。頭に `AI` と時刻を薄く）。読み上げは発言者と時刻が名前
 * - 同じ人の続きは詰め、話し手が変わる所は広げる（lib/transcript.ts の talkSpacing）
 * - ツールの呼び出しは畳んだ 1 行（名前と回数だけ。中身は読まない）
 * - Markdown は最後の返答と同じ描画器。8,000 字で切った項目は「続きは端末で」
 * - いちばん古い所まで来たら「会話のはじめ」。読めない・対応していないときは 1 行（最後の返答の節はそのまま出る）
 * - 最後の項目が下の「最後の返答」の節と同じ文なら一覧には出さない（lib/transcript.ts の listedEntries）
 *
 * スクロール（useTalkScroll）: 開いたとき・下を追っている間は「いつもの位置」（最後の返答の節が見える位置）に置く。上へ
 * 動かして上端に近づいたら前の分を読み、足した高さだけ位置を下げて見ている所を動かさない。上を読んでいる途中に新しい返答が
 * 来たら位置を動かさず「新しい返答」を出し、押すといつもの位置へ戻る
 */
import type { TranscriptEntry } from "@turnlane/core/web";
import { ArrowDown, Wrench } from "lucide-react";
import { memo, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TalkView } from "../data/transcript.ts";
import { useI18n } from "../i18n/index.tsx";
import {
  following,
  homeTop,
  keepAfterPrepend,
  listedEntries,
  TALK_NEAR_TOP,
  type TalkSpacing,
  talkNote,
  talkSpacing,
  talkTime,
  toolNames,
} from "../lib/transcript.ts";
import { Markdown } from "./Markdown.tsx";

export function TranscriptList({
  talk,
  below,
  today,
  tz,
}: {
  talk: TalkView;
  /** 下の節が出しているもの（最後の返答が読めている・問いの全文を出している） */
  below: { replyOk: boolean; questionShown: boolean };
  today: string;
  tz: string;
}) {
  const { t } = useI18n();
  const note = talkNote(talk.status === "loading" || talk.status === "failed" ? null : talk.status);
  if (note)
    return (
      <p className="text-fg3 text-meta" data-testid="talk-note" data-state={note}>
        {t(`talk.${note}`)}
      </p>
    );
  const r = talk.range;
  if (talk.status !== "ok" || !r) return null;
  const entries = listedEntries(r.entries, below);
  if (entries.length === 0 && !r.hasBefore) return null;
  return (
    <section
      className="flex flex-col"
      aria-label={t("talk.title")}
      data-testid="talk"
      data-count={entries.length}
    >
      {r.hasBefore ? (
        <p className="text-center text-[11px] text-fg3" data-testid="talk-older" aria-live="polite">
          {talk.olderFailed ? t("talk.failed") : talk.loadingOlder ? t("talk.loading") : " "}
        </p>
      ) : (
        <div
          className="flex items-center gap-3 text-[11px] text-fg3"
          data-testid="talk-start"
          role="note"
        >
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
          {t("talk.start")}
          <span className="h-px flex-1 bg-line" aria-hidden="true" />
        </div>
      )}
      {entries.map((e, i) => (
        <TalkEntry
          key={e.cursor}
          e={e}
          spacing={talkSpacing(entries[i - 1]?.role ?? null, e.role)}
          today={today}
          tz={tz}
        />
      ))}
    </section>
  );
}

/** 発言の前の空き（同じ人の続き 8px、話し手が変わる所 28px。最初の項目ははじめの印から 20px） */
const SPACING: Record<TalkSpacing, string> = { first: "mt-5", same: "mt-2", turn: "mt-7" };

/**
 * 自分の指示の箱: 右に寄せ、幅は中身に合わせて列の 75% まで。沈んだ面（暗いときは地との差が小さいので 1px の枠も）。
 * 長い語・URL は折り返し、コードの塊は箱の中で横にスクロールする
 */
const BUBBLE =
  "min-w-0 max-w-[75%] break-words [overflow-wrap:anywhere] rounded-[16px] border border-transparent bg-sunken px-4 py-2.5 dark:border-line";

const TalkEntry = memo(function TalkEntry({
  e,
  spacing,
  today,
  tz,
}: {
  e: TranscriptEntry;
  spacing: TalkSpacing;
  today: string;
  tz: string;
}) {
  const { t } = useI18n();
  const who = e.role === "user" ? t("talk.you") : t("talk.ai");
  const time = e.at !== null ? talkTime(e.at, today, tz) : null;
  const user = e.role === "user";
  return (
    <article
      className={`flex min-w-0 flex-col ${user ? "items-end gap-1" : "gap-1.5"} ${SPACING[spacing]}`}
      aria-label={time ? `${who} · ${time}` : who}
      data-testid="talk-entry"
      data-role={e.role}
      data-spacing={spacing}
      data-cursor={e.cursor}
    >
      {user ? (
        // 自分の指示は右寄せの箱で分かるので、頭は時刻だけ（名前は読み上げのラベルに残す）
        time ? (
          <span className="px-1 font-mono text-[11px] text-fg3" aria-hidden="true">
            {time}
          </span>
        ) : null
      ) : (
        <div className="flex items-baseline gap-2 text-[11px] text-fg3" aria-hidden="true">
          <span className="font-medium">{who}</span>
          {time ? <span className="font-mono">{time}</span> : null}
        </div>
      )}
      {e.text ? (
        <div
          className={user ? BUBBLE : "min-w-0 break-words [overflow-wrap:anywhere]"}
          data-testid="talk-text"
        >
          <Markdown text={e.text} />
        </div>
      ) : null}
      {e.toolCount > 0 ? (
        <p
          className="flex min-w-0 items-center gap-1.5 text-[11px] text-fg3"
          data-testid="talk-tools"
        >
          <Wrench size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
          <span className="shrink-0">{t("talk.tools", { count: e.toolCount })}</span>
          {e.tools.length > 0 ? (
            <span className="min-w-0 truncate font-mono" title={toolNames(e.tools)}>
              · {toolNames(e.tools)}
            </span>
          ) : null}
        </p>
      ) : null}
      {e.truncated ? <span className="text-[11px] text-fg3">{t("talk.truncated")}</span> : null}
      {e.masked ? <span className="text-[11px] text-fg3">{t("turn.why.redacted")}</span> : null}
    </article>
  );
});

/**
 * スクロールの位置（いつもの位置・上に足したときに保つ・新しい返答の印）。scroll は広げた画面のスクロールする所、
 * current は最後の返答（待ちなら問い）の節、content はスクロールする中身（高さの変化を見る）。bottomKey は下の中身
 * （一覧の末尾と最後の返答）の鍵で、変わったら「新しい返答」
 */
export function useTalkScroll({
  scroll,
  current,
  content,
  talk,
  bottomKey,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  current: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  talk: TalkView;
  bottomKey: string;
}): { showNew: boolean; goHome: () => void } {
  const follow = useRef(true);
  const snap = useRef({ top: 0, height: 0 });
  const seenPrepends = useRef(talk.prepends);
  const [showNew, setShowNew] = useState(false);
  const talkRef = useRef(talk);
  talkRef.current = talk;

  const home = () => {
    const sc = scroll.current;
    const cur = current.current;
    if (!sc || !cur) return 0;
    const top = cur.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    return homeTop({
      currentTop: top,
      currentHeight: cur.offsetHeight,
      clientHeight: sc.clientHeight,
      scrollHeight: sc.scrollHeight,
    });
  };
  const record = () => {
    const sc = scroll.current;
    if (sc) snap.current = { top: sc.scrollTop, height: sc.scrollHeight };
  };
  const maybeOlder = () => {
    const sc = scroll.current;
    const tk = talkRef.current;
    if (!sc || tk.status !== "ok" || !tk.range?.hasBefore || tk.loadingOlder || tk.olderFailed)
      return;
    if (sc.scrollTop < TALK_NEAR_TOP) tk.loadOlder();
  };
  const place = () => {
    const sc = scroll.current;
    if (!sc) return;
    if (follow.current) sc.scrollTop = home();
    record();
  };

  // 描くたびに: 前の分を上に足したなら位置を保ち、下を追っているならいつもの位置へ。上端に近ければ前の分を読む
  useLayoutEffect(() => {
    const sc = scroll.current;
    if (!sc) return;
    if (talk.prepends !== seenPrepends.current) {
      seenPrepends.current = talk.prepends;
      if (!follow.current)
        sc.scrollTop = keepAfterPrepend(snap.current.top, snap.current.height, sc.scrollHeight);
    }
    place();
    maybeOlder();
  });

  // 中身の高さが変わったら（最後の返答を読んだ・文字の大きさ・幅）、下を追っている間はいつもの位置へ
  // biome-ignore lint/correctness/useExhaustiveDependencies: 部品の寿命の間 1 回だけ付ける
  useEffect(() => {
    const sc = scroll.current;
    const el = content.current;
    if (!sc || !el) return;
    const ro = new ResizeObserver(() => {
      place();
      maybeOlder();
    });
    ro.observe(el);
    ro.observe(sc);
    const onScroll = () => {
      record();
      follow.current = following(sc.scrollTop, home());
      if (follow.current) setShowNew(false);
      maybeOlder();
    };
    sc.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      sc.removeEventListener("scroll", onScroll);
    };
  }, []);

  // 下の中身が変わった: 上を読んでいる途中なら位置を動かさず印を出す
  const firstKey = useRef(bottomKey);
  useEffect(() => {
    if (bottomKey === firstKey.current) return;
    firstKey.current = bottomKey;
    if (!follow.current) setShowNew(true);
  }, [bottomKey]);

  const goHome = () => {
    follow.current = true;
    setShowNew(false);
    place();
  };
  return { showNew, goHome };
}

/** 「新しい返答」の小さい印（スクロールする所の下の真ん中。押すといつもの位置へ） */
export function NewReplyBadge({ show, onGo }: { show: boolean; onGo: () => void }) {
  const { t } = useI18n();
  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
      aria-live="polite"
    >
      {show ? (
        <button
          type="button"
          onClick={onGo}
          className="pointer-events-auto inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-raised px-3 font-medium text-fg text-meta shadow-pop hover:border-fg3"
          data-testid="talk-new"
        >
          <ArrowDown size={14} strokeWidth={1.5} aria-hidden="true" />
          {t("talk.new")}
        </button>
      ) : null}
    </div>
  );
}

/** 一覧に出す最後の項目の話し手（下の最後の返答の節との空きを決める）。一覧を出さないときは null */
export function talkLastRole(
  talk: TalkView,
  below: { replyOk: boolean; questionShown: boolean },
): TranscriptEntry["role"] | null {
  if (talk.status !== "ok" || !talk.range) return null;
  return listedEntries(talk.range.entries, below).at(-1)?.role ?? null;
}

/** 一覧の末尾の鍵（新しい項目・伸びた最後の項目で変わる） */
export function talkTailKey(talk: TalkView): string {
  const last = talk.range?.entries.at(-1);
  return last
    ? `${talk.range?.sessionId}|${last.cursor}|${last.text?.length ?? 0}|${last.toolCount}`
    : "";
}
