/**
 * 空き時間を送る（ux-mvp 4.25、m2-api.md 46 章）: 期間と最低の長さを選ぶと、そのまま貼れる文（1 日 1 行、時刻だけ）が
 * その場に出て、「コピー」でクリップボードへ入れる。文は手で直してからコピーできる（直した文はこの画面を閉じるまで）。
 *
 * - 期間: 今日から 3 日 / 7 日（既定）/ 14 日 / 日付を指定（両端を含めて 31 日まで）
 * - 最低の長さ: 30 分（既定）/ 60 分 / 90 分
 * - 時間帯の 1 行（既定は足さない）
 * - 文の言語は画面の言語。決まりと文はデーモンが作る（`GET /api/free-slots`）
 * - 開き方: ⌘K の「空き時間を送る」、キー（既定 ⇧F）、上部バーの「空き時間」、デイビューの上部の「空き」
 * - Esc・背景の押下・× で閉じる。⌘⏎ でコピー
 */
import { useQuery } from "@tanstack/react-query";
import type { FreeSlotsResponse } from "@turnlane/core/api";
import { addDays, FREE_RANGE_MAX_DAYS, rangeDays } from "@turnlane/core/web";
import { Copy, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/index.tsx";
import { api, unwrap } from "../lib/api.ts";
import { isImeKey } from "../lib/ime.ts";
import { setUi, toast, useUi } from "../lib/store.ts";
import { tipProps } from "./Tooltip.tsx";
import { Button } from "./ui.tsx";

type Span = "3" | "7" | "14" | "custom";
const SPANS: Span[] = ["3", "7", "14", "custom"];
const MINS = [30, 60, 90] as const;

export function FreeTextDialog() {
  const open = useUi((s) => s.freeOpen);
  if (!open) return null;
  return <FreeTextBody />;
}

function FreeTextBody() {
  const { t, locale } = useI18n();
  const titleId = useId();
  const [span, setSpan] = useState<Span>("7");
  const [min, setMin] = useState<number>(30);
  const [withTz, setWithTz] = useState(false);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const back = useRef<Element | null>(null);

  const customBad =
    span === "custom" &&
    (from === null || to === null || to < from || rangeDays(from, to) > FREE_RANGE_MAX_DAYS);
  const query = span === "custom" ? { from: from ?? "", to: to ?? "" } : { days: span };
  const q = useQuery({
    queryKey: ["freeText", span, from, to, min, withTz, locale] as const,
    queryFn: () =>
      unwrap<FreeSlotsResponse>(
        api.api["free-slots"].$get({
          query: {
            ...query,
            min: String(min),
            lang: locale,
            ...(withTz ? { tz: "1" as const } : {}),
          },
        }),
      ),
    enabled: !customBad,
    staleTime: 0,
    gcTime: 0,
    placeholderData: (prev) => prev,
  });
  const data = q.data;
  // 選び直したら文を作り直す（手で直した分は捨てる）
  useEffect(() => {
    if (data) setDraft(data.text);
  }, [data]);
  // 日付の指定を開いたときの初めの値は、今出している期間
  const pickCustom = () => {
    if (data) {
      setFrom(data.from);
      setTo(data.to);
    }
    setSpan("custom");
  };

  // 開いたら文の欄にフォーカスし、閉じたら開く前の場所へ返す
  useEffect(() => {
    back.current = document.activeElement;
    setTimeout(() => area.current?.focus({ preventScroll: true }), 0);
    return () => {
      const el = back.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
    };
  }, []);

  const close = () => setUi({ freeOpen: false });
  const copy = async () => {
    const text = draft.trim();
    if (text === "") return;
    try {
      await navigator.clipboard.writeText(text);
      toast(t("free.copied"));
      close();
    } catch {
      toast(t("free.copyFailed"));
    }
  };

  const loading = q.isFetching && !data;
  const failed = q.isError && !data;
  const status = customBad
    ? t("free.tooLong", { n: FREE_RANGE_MAX_DAYS })
    : failed
      ? t("free.error")
      : loading
        ? t("free.loading")
        : null;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 背景のクリックで閉じる
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc は枠のキーで閉じる
    <div
      className="fixed inset-0 z-40 flex items-start justify-center bg-black/30 pt-24"
      onClick={close}
      data-testid="free-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex w-[560px] max-w-[90vw] flex-col rounded-pop border border-line bg-raised shadow-pop"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (isImeKey(e.nativeEvent)) return;
          // 画面のキー（j・k・⇧F など）を後ろに渡さない
          e.stopPropagation();
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void copy();
          }
        }}
        data-testid="free-dialog"
      >
        <div className="flex h-11 items-center justify-between border-line border-b pr-2 pl-4">
          <h2 id={titleId} className="font-semibold text-fg text-section">
            {t("free.title")}
          </h2>
          <button
            type="button"
            onClick={close}
            className="inline-flex size-7 items-center justify-center rounded-control text-fg2 hover:bg-sunken hover:text-fg"
            {...tipProps(t("action.close"), "esc")}
            data-testid="free-close"
          >
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col gap-2.5 px-4 pt-3 pb-2">
          <Field label={t("free.range")}>
            <Segmented
              label={t("free.range")}
              value={span}
              options={SPANS.map((v) => ({
                v,
                label: v === "custom" ? t("free.custom") : t("free.days", { n: Number(v) }),
              }))}
              onChange={(v) => (v === "custom" ? pickCustom() : setSpan(v))}
              testId="free-range"
            />
          </Field>
          {span === "custom" ? (
            <Field label="">
              <span className="flex items-center gap-1.5 text-body text-fg2">
                <DateInput
                  label={t("free.from")}
                  value={from ?? ""}
                  onChange={(v) => {
                    setFrom(v);
                    if (to !== null && v > to) setTo(v);
                  }}
                  testId="free-from"
                />
                <span aria-hidden="true">–</span>
                <DateInput
                  label={t("free.to")}
                  value={to ?? ""}
                  min={from ?? undefined}
                  max={from ? addDays(from, FREE_RANGE_MAX_DAYS - 1) : undefined}
                  onChange={setTo}
                  testId="free-to"
                />
              </span>
            </Field>
          ) : null}
          <Field label={t("free.min")}>
            <span className="flex flex-1 items-center justify-between gap-3">
              <Segmented
                label={t("free.min")}
                value={String(min)}
                options={MINS.map((m) => ({ v: String(m), label: fmtMin(m, locale) }))}
                onChange={(v) => setMin(Number(v))}
                testId="free-min"
              />
              <label className="flex cursor-pointer items-center gap-1.5 text-body text-fg2">
                <input
                  type="checkbox"
                  checked={withTz}
                  onChange={(e) => setWithTz(e.target.checked)}
                  className="accent-[var(--dl-accent)]"
                  data-testid="free-tz"
                />
                {t("free.tz")}
              </label>
            </span>
          </Field>
        </div>

        <div className="px-4 pb-3">
          <textarea
            ref={area}
            value={status ?? draft}
            readOnly={status !== null}
            onChange={(e) => setDraft(e.target.value)}
            // 行の数に合わせる（4〜14 行。超えたら中でスクロール）
            rows={Math.min(14, Math.max(4, (status ?? draft).split("\n").length + 1))}
            spellCheck={false}
            aria-label={t("free.textLabel")}
            className={`block w-full resize-none rounded-card border border-line bg-sunken px-3 py-2 text-body leading-6 outline-none focus-visible:border-fg3 ${status !== null ? "text-fg3" : "text-fg"}`}
            data-testid="free-text"
          />
        </div>

        <div className="flex min-h-11 items-center justify-between gap-3 border-line border-t py-2 pr-3 pl-4">
          <span className="text-fg3 text-meta">{t("free.hint")}</span>
          <Button
            variant="primary"
            onClick={() => void copy()}
            disabled={status !== null || draft.trim() === ""}
            data-testid="free-copy"
          >
            <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
            {t("free.copy")}
            <span className="font-mono text-micro opacity-70">⌘⏎</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

/** `30 分` / `30 min` */
function fmtMin(m: number, locale: "en" | "ja"): string {
  return locale === "ja" ? `${m} 分` : `${m} min`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-12 shrink-0 text-fg2 text-meta">{label}</span>
      {children}
    </div>
  );
}

/** 分割ボタン（作成の画面の LaunchSegmented と同じ見た目。Tab で入れる） */
function Segmented<V extends string>({
  value,
  options,
  onChange,
  label,
  testId,
}: {
  value: V;
  options: { v: V; label: string }[];
  onChange: (v: V) => void;
  label: string;
  testId: string;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: 分割ボタンのまとまり（fieldset の枠の既定の見た目を避ける）
    <div
      role="group"
      aria-label={label}
      className="flex gap-0.5 rounded-card bg-sunken p-0.5"
      data-testid={testId}
    >
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          aria-pressed={value === o.v}
          onClick={() => onChange(o.v)}
          className={`flex h-7 items-center whitespace-nowrap rounded-control px-3 text-body ${value === o.v ? "bg-raised text-fg shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_1px_var(--dl-border)]" : "text-fg2 hover:text-fg"}`}
          data-value={o.v}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function DateInput({
  label,
  value,
  onChange,
  min,
  max,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  min?: string | undefined;
  max?: string | undefined;
  testId: string;
}) {
  return (
    <input
      type="date"
      aria-label={label}
      value={value}
      min={min}
      max={max}
      onChange={(e) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) onChange(e.target.value);
      }}
      className="h-7 rounded-control border border-line bg-raised px-2 text-body text-fg outline-none focus-visible:border-fg3"
      data-testid={testId}
    />
  );
}
