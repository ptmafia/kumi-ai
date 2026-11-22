import { useCallback, useEffect, useState } from "react";
import { Earth } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { getDomain, type DomainView } from "./api";
import { Dot } from "./DomainStatus";
import { CheckNowButton, GuideFooterNote, SetupGuideBody, guideTitle, useCelebration, useGuideActions, useGuidePolling } from "./SetupGuide";
import { displayHost, statusCopy } from "./model";

export type AddedDomain = { id: string; host: string; unicode: string };

/** domain_add 的结果（server/domains/tools.ts：{ ok, id, host, unicode, … }）里取出新域名 */
export function parseAddedDomain(resultText: string | undefined): AddedDomain | undefined {
  if (!resultText) return undefined;
  try {
    // 结果前面可能有步骤标记、「用户在确认前修改了参数…」一行：从第一行以 { 开头的地方取 JSON
    const json = resultText.match(/^\{[\s\S]*$/m)?.[0];
    if (!json) return undefined;
    const v = JSON.parse(json);
    if (v?.ok !== true || typeof v.id !== "string" || !v.id || typeof v.host !== "string") return undefined;
    return { id: v.id, host: v.host, unicode: typeof v.unicode === "string" ? v.unicode : v.host };
  } catch {
    return undefined;
  }
}

/**
 * 对话里确认「添加域名」之后，在原处显示的结果卡（计划 Task 9 遗留，并入 Task 8）：接入指引与实时检测状态——
 * 与资产库的接入指引同一份（进度、两条记录可复制、逐条检测结果、证书 / 冲突 / 过期、Ptengine 采集登记），接入中每 15 秒刷新、可「立即检测」，
 * 不用等 Agent 转述记录。三条提示收起，「打开详情」看全。
 */
export function DomainAddedCard({ added }: { added: AddedDomain }) {
  const [view, setView] = useState<DomainView | null>(null);
  const [error, setError] = useState<{ gone: boolean; message: string } | null>(null);
  const load = useCallback(() => {
    setError(null);
    getDomain(added.id).then(setView, (e) => {
      const err = e as ApiError;
      setError({ gone: err.status === 404, message: err.message });
    });
  }, [added.id]);
  useEffect(load, [load]);
  const actions = useGuideActions(view, setView);
  useGuidePolling(view, setView);
  const celebrate = useCelebration(view);
  const host = displayHost(added.host, added.unicode).primary;
  const copy = view ? statusCopy({ status: view.status, lastCheckCode: view.check.code, checkDetail: view.check.detail, nextAction: view.nextAction, profileAssetId: view.profile?.id ?? null }) : null;
  return (
    <section aria-label={t("已添加域名 {host}", { host })} data-domain-added={added.id} data-domain-added-status={view?.status} className="flex max-w-xl min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface px-3 py-3">
      <header className="flex min-w-0 items-start gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2">
          <Earth className="size-4 text-ink-3" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-ui font-medium [overflow-wrap:anywhere] text-ink">{view ? guideTitle(view) : t("已添加域名 {host}", { host })}</p>
          <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-ink-3">
            {view?.status === "active" ? (
              <span>{view.profile ? t("计入档案「{name}」", { name: view.profile.name ?? t("看不到的档案") }) : t("没有归属档案")}</span>
            ) : (
              <>
                <span className="[overflow-wrap:anywhere]" data-user-content>
                  {host}
                </span>
                {copy && (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap">
                    <Dot tone={copy.tone} />
                    {copy.label}
                  </span>
                )}
              </>
            )}
          </p>
        </div>
        <Button variant="secondary" size="sm" className="shrink-0" onClick={() => go({ name: "asset", assetId: added.id })}>
          {t("打开详情")}
        </Button>
      </header>
      {error ? (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-2 text-caption text-err-fg">
          {error.gone ? t("这个域名已经删除了，或者你看不到它了。") : t("接入状态没取到：{error}", { error: error.message })}
          {!error.gone && (
            <Button size="sm" variant="secondary" onClick={load}>
              {t("重试")}
            </Button>
          )}
        </p>
      ) : !view ? (
        <Skeleton className="h-24" />
      ) : (
        <>
          <SetupGuideBody view={view} actions={actions} celebrate={celebrate} tips={false} />
          {view.status !== "active" && view.status !== "expired" && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-2.5">
              <GuideFooterNote view={view} />
              <CheckNowButton view={view} actions={actions} variant="secondary" />
            </div>
          )}
        </>
      )}
    </section>
  );
}
