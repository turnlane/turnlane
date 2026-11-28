/**
 * 設定の「このアプリについて」（ADR 0015 の決定 2）: 本体と、このビルドに組み込んだ拡張のライセンスの全文と、
 * それぞれが同梱する第三者の部品の表記。中身はデーモンの GET /api/notices（ビルドのときに埋め込んだ文）を出すだけで、
 * 本体は拡張の名前を知らない（拡張の分は extension.json の notices から来る。拡張の無いビルドでは本体の分だけ）
 */
import { useQuery } from "@tanstack/react-query";
import type { NoticeSet, NoticesResponse } from "@turnlane/core/web";
import { thirdPartyCount } from "@turnlane/core/web";
import { useT } from "../i18n/index.tsx";
import { api, unwrap } from "../lib/api.ts";

function useNotices() {
  return useQuery({
    queryKey: ["notices"],
    queryFn: () => unwrap<NoticesResponse>(api.api.notices.$get()),
    // ビルドのときに決まる文なので、開いている間は読み直さない
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function AboutSection() {
  const t = useT();
  const q = useNotices();
  return (
    <section className="flex flex-col gap-4" data-setting="licenses" data-testid="licenses">
      <div>
        <h2 className="text-section">{t("settings.about.licenses")}</h2>
        <p className="text-meta text-fg3">{t("settings.about.licenses.hint")}</p>
      </div>
      {q.isPending ? (
        <p className="text-meta text-fg3">{t("settings.about.loading")}</p>
      ) : q.isError ? (
        <p className="text-error text-meta">{t("settings.about.error")}</p>
      ) : (
        q.data.notices.map((n) => <NoticeBlock key={n.id} n={n} />)
      )}
    </section>
  );
}

function NoticeBlock({ n }: { n: NoticeSet }) {
  const t = useT();
  const count = thirdPartyCount(n.thirdParty);
  return (
    <div
      className="flex flex-col gap-1.5 rounded-card border border-line px-3 py-2.5"
      data-notice={n.id}
      data-ext={n.ext ? "1" : undefined}
    >
      <div>
        <h3 className="font-medium text-body">{n.name}</h3>
        <p className="text-meta text-fg3">
          {t(n.ext ? "settings.about.kind.ext" : "settings.about.kind.core")}
        </p>
      </div>
      <NoticeText label={t("settings.about.licenseText")} text={n.license} part="license" />
      {n.thirdParty ? (
        <NoticeText
          label={
            count > 0
              ? t("settings.about.thirdPartyCount", { count })
              : t("settings.about.thirdParty")
          }
          text={n.thirdParty}
          part="third-party"
        />
      ) : null}
    </div>
  );
}

/** 畳んだ全文（開くと枠の中でスクロールする。文字は選んでコピーできる） */
function NoticeText({ label, text, part }: { label: string; text: string; part: string }) {
  return (
    <details data-part={part}>
      <summary className="cursor-pointer select-none text-body text-fg2 hover:text-fg">
        {label}
      </summary>
      <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-control bg-sunken p-2 font-mono text-[11px] text-fg2 leading-[15px]">
        {text}
      </pre>
    </details>
  );
}
