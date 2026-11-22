import { useCallback, useEffect, useState } from "react";
import { ExternalLink, RefreshCw, TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/CopyButton";
import { StatusPill } from "@/components/StatusPill";
import { go } from "@/app/useRoute";
import { formatFullTime, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { ptengineProfile, type PtengineProfileDetail } from "./api";
import { PtengineLoginDialog } from "./PtengineLoginDialog";
import { InitCard } from "./InitChecklist";
import { ProfileDomains } from "@/features/domains/ProfileDomains";

/** 连接失效的原因说人话 */
function reasonText(reason: string | null): string {
  if (reason === "expired") return t("连接凭证过期了（一段时间没能续上）。");
  if (reason === "renew_failed") return t("续期时 Ptengine 不再接受这份凭证：登录的账号可能改了密码、被停用，或不再能访问这个档案。");
  if (reason === "rejected") return t("Ptengine 不再接受这份凭证：登录的账号可能改了密码、被停用，或不再能访问这个档案。");
  return "";
}

/**
 * Ptengine 档案详情（资产详情页的正文，src/features/assets/OtherAssetPage.tsx；设计 2026-11-19 §15）：
 * 连接状态与「重新连接」、初始化清单（与导入完成页同一份）、档案编号与区域、Ptengine 那边登记的采集域名（只读）、追踪代码、被哪些本体用着、在 Ptengine 里打开。
 */
export function ProfileView({ assetId, onChanged }: { assetId: string; onChanged?: () => void }) {
  const [d, setD] = useState<PtengineProfileDetail | null>(null);
  const [error, setError] = useState("");
  const [reconnecting, setReconnecting] = useState(false);
  const load = useCallback(() => {
    ptengineProfile(assetId).then(
      (x) => (setD(x), setError("")),
      (e) => setError((e as Error).message),
    );
  }, [assetId]);
  useEffect(load, [load]);

  if (error)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {t("档案加载失败：{error}", { error })}
      </p>
    );
  if (!d) return <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>;
  const lost = d.status === "reconnect";
  const area = d.area === "EN" ? t("全球（EN）") : t("日本（JP）");
  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-5" data-pt-profile>
      {lost ? (
        <Alert variant="warning" data-pt-status="reconnect">
          <TriangleAlert />
          <AlertTitle>{t("连接已失效，本体和 Agent 暂时取不到这个档案的数据")}</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{[reasonText(d.statusReason), d.canReconnect ? t("重新登录一次 Ptengine 就能恢复。") : t("请档案的管理者重新连接。")].filter(Boolean).join("")}</span>
            {d.canReconnect && (
              <Button size="sm" onClick={() => setReconnecting(true)} data-pt-reconnect>
                <RefreshCw />
                {t("重新连接")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ) : (
        <section className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-pt-status="connected">
          <StatusPill tone="ok">{t("已连接")}</StatusPill>
          <span className="text-ui text-ink-2">{t("用 {email} 的 Ptengine 账号连接，凭证自动续期", { email: d.account.email })}</span>
          {d.canReconnect && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setReconnecting(true)} data-pt-reconnect>
              <RefreshCw />
              {t("重新连接…")}
            </Button>
          )}
        </section>
      )}

      {/* 导入后一键初始化：与导入完成页同一份清单（Task 10） */}
      <InitCard profileId={d.id} />

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("档案")}</h2>
        <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 rounded-lg border border-border-soft bg-surface px-4 py-3 text-ui">
          <dt className="text-ink-3">{t("档案编号")}</dt>
          <dd className="m-0 flex min-w-0 items-center gap-1">
            <span className="font-mono text-ink">{d.sid}</span>
            <CopyButton text={d.sid} label={t("复制")} labelClassName="sr-only" className="-my-1" />
          </dd>
          <dt className="text-ink-3">{t("区域")}</dt>
          <dd className="m-0 text-ink">{area}</dd>
          {d.timeZone && (
            <>
              <dt className="text-ink-3">{t("时区")}</dt>
              <dd className="m-0 text-ink">{d.timeZone}</dd>
            </>
          )}
          {lost && (
            <>
              <dt className="text-ink-3">{t("连接账号")}</dt>
              <dd className="m-0 min-w-0 truncate text-ink">{d.account.email}</dd>
            </>
          )}
          <dt className="text-ink-3">{t("导入")}</dt>
          <dd className="m-0 text-ink" title={formatFullTime(d.importedAt)}>
            {[formatTime(d.importedAt), d.importedBy].filter(Boolean).join(" · ")}
          </dd>
          {/* 重新连接过（不是导入时的那一次）才写「最近连接」 */}
          {d.connectedAt - d.importedAt > 60_000 && (
            <>
              <dt className="text-ink-3">{t("最近连接")}</dt>
              <dd className="m-0 text-ink" title={formatFullTime(d.connectedAt)}>
                {[formatTime(d.connectedAt), d.connectedBy].filter(Boolean).join(" · ")}
              </dd>
            </>
          )}
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("采集域名")}</h2>
        {d.domains.length ? (
          <ul aria-label={t("采集域名")} className="m-0 flex list-none flex-wrap gap-1.5 p-0" data-pt-domains>
            {d.domains.map((x) => (
              <li key={x} className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-caption text-ink-2">
                {x}
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("Ptengine 里还没有登记采集域名。")}</p>
        )}
        <p className="m-0 text-caption text-ink-3">{t("来自 Ptengine：只有这些域名上的访问会被采集。要增减，在 Ptengine 的档案设置里改，重新连接后这里会更新。")}</p>
      </section>

      {/* 归在这个档案下的客户域名（发到这些域名上的落地页自动带上本档案的追踪代码；Task 8） */}
      <ProfileDomains profileId={d.id} canAdd={d.permission === "edit" || d.permission === "manage"} />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-caption font-semibold text-ink-2">{t("追踪代码")}</h2>
          <CopyButton text={d.trackingSnippet} label={t("复制代码")} />
        </div>
        <pre className="m-0 overflow-x-auto rounded-lg border border-border-soft bg-surface-2 px-3 py-2.5 font-mono text-caption text-ink-2" data-pt-snippet>
          {d.trackingSnippet}
        </pre>
        <p className="m-0 text-caption text-ink-3">{t("放进网站每个页面的 <head> 里，Ptengine 才能采集访问、点击和热图。")}</p>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="m-0 text-caption font-semibold text-ink-2">{t("用在哪")}</h2>
        {d.dependents.length ? (
          <ul aria-label={t("用在哪")} className="m-0 flex list-none flex-col gap-1 p-0" data-pt-dependents>
            {d.dependents.map((x) => (
              <li key={x.id} className="text-ui">
                <Button variant="link" size="sm" className="h-auto p-0 text-ui" onClick={() => go({ name: "ontologyScene", id: x.id })}>
                  {x.name}
                </Button>
                <span className="text-caption text-ink-3"> · {t("本体的 Ptengine 数据源")}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有本体用它取数。在本体设置里把「Ptengine 站点」选成这个档案就能用上。")}</p>
        )}
      </section>

      <div>
        <Button variant="secondary" size="sm" asChild>
          <a href={d.ptengineUrl} target="_blank" rel="noreferrer noopener">
            <ExternalLink />
            {t("在 Ptengine 打开")}
          </a>
        </Button>
      </div>

      <PtengineLoginDialog
        open={reconnecting}
        mode={{ kind: "reconnect", profileId: d.id, name: d.name, sid: d.sid, email: d.account.email }}
        onClose={() => setReconnecting(false)}
        onDone={() => {
          load();
          onChanged?.();
        }}
      />
    </div>
  );
}
