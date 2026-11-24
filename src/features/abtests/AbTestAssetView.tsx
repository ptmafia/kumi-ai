// A/B 测试资产详情 #/assets/:id（计划 2026-11-22-ptengine-native Task 23；设计 §4.3、§4.5）：测的是哪个落地页、假设、目标、判胜条件，
// 下面是与落地页「优化」页签的「A/B 测试」同一份的进行中 / 结束后视图（AbTestView）。草稿与发布中只写状态并指到编辑器（设置与发布在那里）。
// 判出胜者的提醒通知带 intent（promote / keep）打开到这里：AbTestView 滚到结论处。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { api } from "@/api";
import { go, useRoute } from "@/app/useRoute";
import { LP_EDITOR_VARIANT_B } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { AbTestView as AbTestViewData } from "../../../shared/abtests/api.ts";
import type { AbTestReport } from "../../../shared/abtests/report.ts";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import { getAbTest } from "./api";
import { AbTestView } from "./AbTestView";
import { PublishProgress } from "./PublishProgress";
import { AB_STATUS_LABEL } from "./model";
import { DeleteTestZone } from "./EndDialogs";
import { notifyAbTestsChanged } from "./useAbTests";

export function AbTestAssetView({ assetId }: { assetId: string }) {
  const route = useRoute();
  const intent = route.name === "asset" ? (route.intent ?? null) : null;
  const [test, setTest] = useState<AbTestViewData | null>(null);
  const [page, setPage] = useState<LandingPageRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 下方进行中视图取到的报告（undefined = 还在取）：顶部「转化目标」的 Ptengine 目标名与进行中面板「目标「…」」同一份
  const [report, setReport] = useState<AbTestReport | null | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const v = await getAbTest(assetId);
      setTest(v);
      setPage(await api<LandingPageRecord>(`/landing-pages/${encodeURIComponent(v.pageId)}`).catch(() => null));
    } catch (e) {
      setError((e as { message?: string })?.message ?? t("没能打开这个 A/B 测试"));
    }
  }, [assetId]);
  useEffect(() => void load(), [load]);
  if (error)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {error}
      </p>
    );
  if (!test)
    return (
      <div className="mx-auto flex max-w-[720px] flex-col gap-3" role="status" aria-label={t("正在加载…")}>
        <Skeleton className="h-16" />
        <Skeleton className="h-40" />
      </div>
    );
  const canEdit = test.permission !== "view";
  const s = test.settings;
  const started = test.status !== "draft" && test.status !== "publishing";
  // Ptengine 目标写目标名（报告里的，与进行中面板同一叫法）；报告还在取时占位，没取到名字（未开始、这次没取到）时写编号
  const ptName = s.goal?.kind === "ptengine_goal" && report?.goal?.id === s.goal.goalId ? report.goal.name : null;
  const goal: ReactNode = !s.goal ? (
    t("还没定")
  ) : s.goal.kind === "form_submit" ? (
    t("Kumi 表单提交")
  ) : s.goal.kind === "cta_click" ? (
    t("点击页面上的按钮")
  ) : ptName ? (
    <span className="break-words" data-user-content data-abtest-goal-name>
      {ptName}
    </span>
  ) : started && report === undefined ? (
    <Skeleton className="inline-block h-3 w-24 align-middle" aria-label={t("正在加载…")} />
  ) : (
    t("Ptengine 转化目标（{id}）", { id: s.goal.goalId })
  );
  return (
    <div className="mx-auto flex w-full max-w-[720px] min-w-0 flex-col gap-5" data-abtest-asset={test.status}>
      <section className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-caption text-ink-3">{t("测的是落地页")}</span>
          {page ? (
            <button type="button" className="relative hit-area min-w-0 rounded-xs text-caption font-medium text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "landingPageEdit", id: test.pageId, tab: "optimize" })}>
              <span className="block truncate" data-user-content>
                {page.name}
              </span>
            </button>
          ) : (
            <span className="text-caption text-ink-3">{t("（看不到这个落地页）")}</span>
          )}
          <span className="min-w-0 flex-1" />
          <Button size="sm" variant="secondary" onClick={() => go({ name: "landingPageEdit", id: test.pageId, section: LP_EDITOR_VARIANT_B })} data-abtest-asset-open-b>
            <ArrowUpRight />
            {canEdit && test.status === "draft" ? t("在编辑器里改版本 B") : t("在编辑器里看版本 B")}
          </Button>
        </div>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption">
          <dt className="text-ink-3">{t("假设")}</dt>
          <dd className="m-0 break-words text-ink" data-user-content>
            {s.hypothesis || <span className="text-ink-3">{t("还没写")}</span>}
          </dd>
          <dt className="text-ink-3">{t("转化目标")}</dt>
          <dd className="m-0 text-ink">{goal}</dd>
          <dt className="text-ink-3">{t("判胜条件")}</dt>
          <dd className="m-0 text-ink">{t("每版至少 {c} 个达成、至少 {d} 天、胜率 ≥ {r}%", { c: s.winRule.minConversions, d: s.winRule.minDays, r: s.winRule.minWinRate })}</dd>
          <dt className="text-ink-3">{t("abtest::档案")}</dt>
          <dd className="m-0 text-ink" data-user-content>
            {test.profile.name ?? test.profile.sid}
          </dd>
        </dl>
      </section>
      {started ? (
        <section aria-label={t("测试结果")} className="flex min-w-0 flex-col gap-2">
          <h3 className="m-0 text-ui font-medium text-ink">{t("测试结果")}</h3>
          <AbTestView test={test} canEdit={canEdit} onChange={setTest} intent={intent} onReport={setReport} />
        </section>
      ) : (
        <section className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <StatusPill tone="neutral">{AB_STATUS_LABEL[test.status]}</StatusPill>
            <span className="text-caption text-ink-3">{test.status === "draft" ? t("还没发布：访客只看到原版。在编辑器的测试设置里改设置、发布。") : t("正在发布。")}</span>
          </div>
          {test.publish && <PublishProgress test={test} canEdit={canEdit} onChange={setTest} />}
        </section>
      )}
      {test.permission === "manage" && (
        <DeleteTestZone
          test={test}
          onDeleted={() => {
            notifyAbTestsChanged(test.pageId);
            go({ name: "assets" });
          }}
        />
      )}
    </div>
  );
}
