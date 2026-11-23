import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toHash } from "@/app/routes";
import { formatDay, formatListTime, formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { AddDomainDialog } from "./AddDomainDialog";
import { useDomainList } from "./DomainList";
import { DomainStatus } from "./DomainStatus";
import { displayHost, hostMeta, ptengineCell } from "./model";

/**
 * 档案详情「这个档案的域名」（设计 2026-11-22-domains.md §7 F-2；静态稿 p1-06）：归在这个档案下的客户域名（主机名 → 详情、状态、页面数、Ptengine 登记），
 * 「添加域名」原地打开添加对话框并预选这个档案。平台没配齐自定义域名时不显示。接入中的每 30 秒刷新（与资产库同一份列表）。
 */
export function ProfileDomains({ profileId, canAdd }: { profileId: string; canAdd: boolean }) {
  const domains = useDomainList(true);
  const [adding, setAdding] = useState(false);
  if (domains.data && !domains.enabled) return null;
  const mine = (domains.data?.items ?? []).filter((d) => d.profileAssetId === profileId).sort((a, b) => a.host.localeCompare(b.host));
  const atLimit = !!domains.data && domains.data.used >= domains.data.limit;
  return (
    <section className="flex flex-col gap-2" data-pt-profile-domains>
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 flex items-baseline gap-2 text-caption font-semibold text-ink-2">
          {t("这个档案的域名")}
          <span className="font-normal text-ink-3">{t("Kumi 落地页用")}</span>
        </h2>
        {canAdd && domains.enabled && (
          <Button variant="secondary" size="sm" disabled={atLimit} title={atLimit ? t("已添加 {used} / {limit} 个域名", { used: domains.data!.used, limit: domains.data!.limit }) : undefined} onClick={() => setAdding(true)} data-pt-add-domain>
            <Plus />
            {t("添加域名")}
          </Button>
        )}
      </div>
      {!domains.data ? (
        domains.error ? (
          <p role="alert" className="m-0 text-caption text-err-fg">
            {t("域名列表没取到：{error}", { error: domains.error })}{" "}
            <Button variant="link" size="sm" onClick={() => void domains.reload()}>
              {t("重试")}
            </Button>
          </p>
        ) : (
          <Skeleton className="h-12" />
        )
      ) : mine.length === 0 ? (
        <p className="m-0 text-ui text-ink-3">{t("还没有域名归在这个档案下。添加后，发到这个域名上的落地页自动带上本档案的追踪代码。")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-lg border border-border-soft bg-surface p-0" data-pt-domain-list>
          {mine.map((d) => {
            const shown = displayHost(d.host, d.unicode);
            const pt = ptengineCell(d.ptengineReg);
            const extra = [t("{n} 个页面", { n: d.pages }), d.ptengineReg === "needs_action" || d.ptengineReg === "failed" ? t("Ptengine {state}", { state: pt.label }) : null, d.status === "active" ? null : hostMeta(d, { day: formatDay, ago: formatListTime, time: formatTime })].filter(Boolean);
            return (
              <li key={d.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5" data-pt-domain={d.host}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Button variant="link" size="sm" asChild className="block w-fit max-w-full min-w-0 truncate text-left text-ui text-ink">
                    <a href={toHash({ name: "asset", assetId: d.id })} title={shown.secondary ? `${shown.primary} (${shown.secondary})` : shown.primary} data-user-content>
                      {shown.primary}
                    </a>
                  </Button>
                  <span className="text-caption text-ink-3">{extra.join(" · ")}</span>
                </div>
                <DomainStatus domain={d} compact className="shrink-0" />
              </li>
            );
          })}
        </ul>
      )}
      {/* 空状态那句已经说了同一件事，有域名时才写这一行 */}
      {mine.length > 0 && <p className="m-0 text-caption text-ink-3">{t("发到这些域名上的落地页自动带上本档案的追踪代码，数据计入本档案。")}</p>}
      {adding && <AddDomainDialog open initialProfileId={profileId} onClose={() => setAdding(false)} onAdded={() => void domains.reload()} onChanged={() => void domains.reload()} />}
    </section>
  );
}
