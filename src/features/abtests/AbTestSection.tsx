import { useEffect, useState } from "react";
import { ArrowUpRight, SquareSplitHorizontal } from "lucide-react";
import type { AbTestPrereq } from "../../../shared/abtests/api.ts";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import { LP_EDITOR_VARIANT_B } from "@/app/routes";
import { go } from "@/app/useRoute";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { Section } from "@/features/forms/publish/ui";
import { displayHost } from "@/features/domains/model";
import { abTestPrereq } from "./api";
import { AB_STATUS_LABEL, prereqView, variantTabLabel } from "./model";
import { useNewAbTest } from "./NewAbTestEntry";
import type { AbTests } from "./useAbTests";
import { useAlign } from "./AlignDialog";
import { PublishProgress } from "./PublishProgress";
import { AbTestView } from "./AbTestView";
import { RefreshCw } from "lucide-react";

/**
 * 发布页「地址与版本」里的「A/B 测试」小节（紧跟「版本」；设计 §4.1，静态稿 p3-01 入口 1）：
 *   还没有测试——一句话说清 A/B 测试做什么 +「新建 A/B 测试」（前提不满足时按钮照常在，点开说明原因并给同一个按钮）+ 档案与地址一行；
 *   草稿 / 发布中——名称、状态、版本 B 改了几处 +「在编辑器里打开版本 B」；
 *   测试中 / 推全中——进行中面板（AbTestView：报告、判胜进度、区块成绩、改流量、停止、在 Ptengine 打开报告；与资产详情同一份，Task 23）；
 *   最近一个测试已结束、还没有新的——一行「上次的 A/B 测试「…」已停止 · 看结果」。
 */
export function AbTestSection({ ab, record, canEdit, onPublish, onPickDomain }: { ab: AbTests; record: LandingPageRecord; canEdit: boolean; onPublish: () => void; onPickDomain: () => void }) {
  const align = useAlign({ testId: ab.test?.id ?? null, onDone: () => void ab.reload() });
  const [prereq, setPrereq] = useState<AbTestPrereq | null>(null);
  // 前提（还没有测试时显示档案一行 / 原因一行）：发布、换地址之后重新查
  useEffect(() => {
    let live = true;
    void abTestPrereq(record.id).then(
      (p) => live && setPrereq(p),
      () => live && setPrereq(null),
    );
    return () => void (live = false);
  }, [record.id, record.publishedVersion, record.url, record.domain?.id]);
  const openB = () => go({ name: "landingPageEdit", id: record.id, section: LP_EDITOR_VARIANT_B });
  const entry = useNewAbTest({
    page: { id: record.id, url: record.url, domain: record.domain ? { id: record.domain.id, host: record.domain.host } : null, unpublished: !!record.publishedVersion && record.hasUnpublishedChanges, liveVersion: record.publishedVersion },
    onCreated: openB,
    onUndone: () => void ab.reload(),
    onBusy: openB,
    onPublish,
    onPickDomain,
  });
  const host = record.domain ? displayHost(record.domain.host).primary : null;
  const why = prereq && !prereq.ok ? prereqView(prereq, { host, url: record.url }) : null;
  const test = ab.test;
  return (
    <Section title={t("A/B 测试")} description={t("由 Ptengine 分流、算胜率")} id="lp-abtest">
      <div data-lp-abtest={test ? test.status : ab.loaded ? "none" : "loading"} className="flex min-w-0 flex-col gap-2.5">
        {!ab.loaded ? (
          <Skeleton className="h-12" />
        ) : test && (test.status === "running" || test.status === "promoting") ? (
          <>
            <div className="flex min-w-0 items-center gap-2">
              <SquareSplitHorizontal aria-hidden className="size-4 shrink-0 text-accent-ink" />
              <span data-user-content className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={test.name}>
                {test.name}
              </span>
              <Button size="sm" variant="ghost" onClick={() => go({ name: "asset", assetId: test.id })} data-lp-abtest-detail>
                <ArrowUpRight />
                {t("详情")}
              </Button>
            </div>
            <AbTestView test={test} canEdit={canEdit} onChange={ab.adopt} />
          </>
        ) : test ? (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SquareSplitHorizontal aria-hidden className="size-4 shrink-0 text-accent-ink" />
              <span data-user-content className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={test.name}>
                {test.name}
              </span>
              <StatusPill tone={test.status === "draft" ? "neutral" : test.status === "running" ? "ok" : "info"}>{AB_STATUS_LABEL[test.status]}</StatusPill>
            </div>
            <p className="m-0 text-caption text-ink-3">
              {test.status === "draft"
                ? t("{changes}。改版本 B 不影响访客；发布测试前访客只看到原版。", { changes: variantTabLabel(ab.changes?.length ?? null) })
                : t("{changes}。", { changes: variantTabLabel(ab.changes?.length ?? null) })}
            </p>
            {test.publish && <PublishProgress test={test} canEdit={canEdit} onChange={ab.adopt} />}
            {ab.health?.baseOutdated && (
              <p className="m-0 text-caption text-warn-fg" data-lp-abtest-outdated>
                {ab.health.publishedVersion
                  ? t("原版发布了第 {now} 版，测试还对着第 {old} 版：把版本 B 对齐到新的线上版本，测试才比得上现在的页面。", { now: ab.health.publishedVersion, old: test.baseVersion })
                  : t("原版发布了新版本，测试还对着旧的：把版本 B 对齐到新的线上版本。")}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {ab.health?.baseOutdated && canEdit && test.status === "draft" && (
                <Button size="sm" disabled={align.busy} onClick={align.run} data-lp-abtest-align>
                  {align.busy ? <Spinner className="size-3.5" /> : <RefreshCw />}
                  {t("对齐到新线上版本")}
                </Button>
              )}
              <Button size="sm" variant={test.status === "draft" && !ab.health?.baseOutdated ? "primary" : "secondary"} onClick={openB} data-lp-abtest-open>
                <ArrowUpRight />
                {canEdit && test.status === "draft" ? t("在编辑器里改版本 B") : t("在编辑器里看版本 B")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="m-0 text-caption text-ink-2">{t("拿不准的改动先测再定：做一个版本 B，一部分访客看原版、一部分看 B，按转化目标比出哪个更好。")}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              {canEdit && (
                <Button size="sm" disabled={entry.busy} onClick={() => void entry.start()} data-lp-abtest-new>
                  {entry.busy && <Spinner className="size-3.5" />}
                  {t("新建 A/B 测试")}
                </Button>
              )}
              {prereq?.ok && prereq.profile ? (
                <span className="min-w-0 truncate text-caption text-ink-3" data-lp-abtest-profile>
                  {t("档案「{profile}」· {url}", { profile: prereq.profile.name, url: record.url ?? host ?? "" })}
                </span>
              ) : why ? (
                <span className="min-w-0 text-caption text-ink-3" data-lp-abtest-why>
                  {why.title}
                </span>
              ) : null}
            </div>
            {!canEdit && <p className="m-0 text-caption text-ink-3">{t("新建 A/B 测试要这个页面的编辑权限。")}</p>}
            {ab.last && (
              <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-ink-3" data-lp-abtest-last={ab.last.status}>
                <span className="min-w-0 truncate">
                  {t("上次的 A/B 测试「{name}」{status}", { name: ab.last.name, status: AB_STATUS_LABEL[ab.last.status] })}
                </span>
                <button type="button" className="relative hit-area rounded-xs text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "asset", assetId: ab.last!.id })}>
                  {t("看结果")}
                </button>
              </p>
            )}
          </>
        )}
      </div>
      {entry.dialog}
      {align.dialog}
    </Section>
  );
}
