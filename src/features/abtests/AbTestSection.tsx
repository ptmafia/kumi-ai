import { useEffect, useState } from "react";
import { ArrowUpRight, Plus, RefreshCw, SquareSplitHorizontal } from "lucide-react";
import type { AbTestPrereq, AbTestSummary } from "../../../shared/abtests/api.ts";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import { LP_EDITOR_VARIANT_B } from "@/app/routes";
import { go } from "@/app/useRoute";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatDay, formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { Section } from "@/features/forms/publish/ui";
import { displayHost } from "@/features/domains/model";
import { abTestPrereq } from "./api";
import { AB_STATUS_LABEL, abOnlyPrereq, prereqView, variantTabLabel } from "./model";
import { useNewAbTest } from "./NewAbTestEntry";
import type { AbTests } from "./useAbTests";
import { useAlign } from "./AlignDialog";
import { PublishProgress } from "./PublishProgress";
import { AbTestView } from "./AbTestView";

/**
 * 落地页「优化」页签里的「A/B 测试」（设计 §4.1，静态稿 p3-01 入口 1）：一句场景说明 + 右上「新建 A/B 测试」（前提不满足时照常可点，点开说明原因并给同一个按钮）；
 *   进行中——草稿 / 发布中：名称、状态、版本 B 改了几处 +「在编辑器里改版本 B」；测试中 / 推全中：进行中面板（AbTestView：报告、判胜进度、区块成绩、改流量、停止；与资产详情同一份）；
 *   还没有——档案与地址一行（接上 Ptengine 的三步在页签顶部的共享卡里说，这里只补说套餐、新版分析这些 A/B 测试自己的前提）；
 *   已结束——这一页结束过的测试（已推全 / 保留原版 / 已停止），点开看结果。
 * 同一页同时只有一个没结束的测试：有进行中的时不给「新建」。
 */
export function AbTestSection({
  ab,
  record,
  canEdit,
  yieldPrimary,
  connectKey,
  onPublish,
  onPickDomain,
}: {
  ab: AbTests;
  record: LandingPageRecord;
  canEdit: boolean;
  /**
   * 页签顶部前提卡在时主按钮留给它：这里的按钮（新建、对齐、改版本 B）都是次按钮。
   * null = 页面接 Ptengine 的情况还没取到：按加载中（不先摆出主按钮再改成次按钮）
   */
  yieldPrimary: boolean | null;
  /** 页面接 Ptengine 的情况（前提卡里选好档案、重新连接、重新检查之后会变）：变了就重新查前提 */
  connectKey?: string;
  onPublish: () => void;
  onPickDomain: () => void;
}) {
  const align = useAlign({ testId: ab.test?.id ?? null, onDone: () => void ab.reload() });
  const [prereq, setPrereq] = useState<AbTestPrereq | null>(null);
  // 前提（还没有测试时显示档案一行 / 原因一行）：发布、换地址、接 Ptengine 的情况变了之后重新查
  useEffect(() => {
    let live = true;
    void abTestPrereq(record.id).then(
      (p) => live && setPrereq(p),
      () => live && setPrereq(null),
    );
    return () => void (live = false);
  }, [record.id, record.publishedVersion, record.url, record.domain?.id, connectKey]);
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
  const why = prereq && !prereq.ok && abOnlyPrereq(prereq.code) ? prereqView(prereq, { host, url: record.url }) : null;
  const test = ab.test;
  // 列表与接 Ptengine 的情况都取到了才摆内容和按钮（按钮的主次取决于后者）
  const loaded = ab.loaded && yieldPrimary !== null;
  const [more, setMore] = useState(false);
  const ended = more ? ab.ended : ab.ended.slice(0, ENDED_SHOWN);
  return (
    <Section
      title={t("A/B 测试")}
      description={t("拿不准的改动先测再定：做一个版本 B，一部分访客看原版、一部分看 B，按转化目标比出哪个更好。")}
      id="lp-abtest"
      actions={
        canEdit &&
        loaded &&
        !test && (
          <Button size="sm" variant={yieldPrimary ? "secondary" : "primary"} disabled={entry.busy} onClick={() => void entry.start()} data-lp-abtest-new>
            {entry.busy ? <Spinner className="size-3.5" /> : <Plus />}
            {t("新建 A/B 测试")}
          </Button>
        )
      }
    >
      <div data-lp-abtest={!loaded ? "loading" : test ? test.status : ab.error ? "error" : "none"} className="flex min-w-0 flex-col gap-2.5">
        {!loaded ? (
          <Skeleton className="h-12" />
        ) : !test && ab.error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg">
            <span className="min-w-0 flex-1">{t("这页的 A/B 测试没取到：{error}", { error: ab.error })}</span>
            <Button size="sm" variant="secondary" onClick={() => void ab.reload()}>
              {t("重试")}
            </Button>
          </div>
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
          <div className="flex min-w-0 flex-col gap-2.5 rounded-md border border-border-soft p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <SquareSplitHorizontal aria-hidden className="size-4 shrink-0 text-accent-ink" />
              <span data-user-content className="min-w-0 flex-1 truncate text-ui font-medium text-ink" title={test.name}>
                {test.name}
              </span>
              <StatusPill tone={test.status === "draft" ? "neutral" : "info"}>{AB_STATUS_LABEL[test.status]}</StatusPill>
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
                <Button size="sm" variant={yieldPrimary ? "secondary" : "primary"} disabled={align.busy} onClick={align.run} data-lp-abtest-align>
                  {align.busy ? <Spinner className="size-3.5" /> : <RefreshCw />}
                  {t("对齐到新线上版本")}
                </Button>
              )}
              <Button size="sm" variant={test.status === "draft" && !ab.health?.baseOutdated && !yieldPrimary ? "primary" : "secondary"} onClick={openB} data-lp-abtest-open>
                <ArrowUpRight />
                {canEdit && test.status === "draft" ? t("在编辑器里改版本 B") : t("在编辑器里看版本 B")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {ab.ended.length === 0 && (
              <p className="m-0 text-caption text-ink-2" data-lp-abtest-empty>
                {t("这页还没有做过 A/B 测试。")}
              </p>
            )}
            {prereq?.ok && prereq.profile ? (
              <p className="m-0 min-w-0 truncate text-caption text-ink-3" data-lp-abtest-profile>
                {t("档案「{profile}」· {url}", { profile: prereq.profile.name, url: record.url ?? host ?? "" })}
              </p>
            ) : why ? (
              <p className="m-0 min-w-0 text-caption text-ink-3" data-lp-abtest-why>
                {why.title}
              </p>
            ) : null}
            {!canEdit && <p className="m-0 text-caption text-ink-3">{t("新建 A/B 测试要这个页面的编辑权限。")}</p>}
          </>
        )}
        {loaded && !(ab.error && !test) && ab.ended.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1.5" data-lp-abtest-ended={ab.ended.length}>
            <h4 className="m-0 text-caption font-medium text-ink-3">{t("{label} · {n}", { label: t("abtest-group::已结束"), n: ab.ended.length })}</h4>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {ended.map((x) => (
                <EndedLine key={x.id} test={x} />
              ))}
            </ul>
            {ab.ended.length > ENDED_SHOWN && (
              <Button variant="link" size="sm" className="h-auto self-start p-0" aria-expanded={more} onClick={() => setMore((v) => !v)} data-lp-abtest-more>
                {more ? t("收起") : t("另有 {n} 个已结束的", { n: ab.ended.length - ENDED_SHOWN })}
              </Button>
            )}
          </div>
        )}
      </div>
      {entry.dialog}
      {align.dialog}
    </Section>
  );
}

const ENDED_SHOWN = 3;

/** 已结束的一个测试：名称（点开看结果）、结论、结束日期 */
function EndedLine({ test }: { test: AbTestSummary }) {
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border border-border-soft px-2.5 py-1.5" data-lp-abtest-ended-line={test.status}>
      <button
        type="button"
        className="relative hit-area flex min-w-0 flex-1 rounded-xs text-left text-ui text-ink outline-none hover:underline focus-visible:shadow-focus"
        title={t("看「{name}」的结果", { name: test.name })}
        onClick={() => go({ name: "asset", assetId: test.id })}
        data-user-content
      >
        <span className="min-w-0 truncate">{test.name}</span>
      </button>
      <StatusPill tone={test.status === "promoted" ? "ok" : "neutral"}>{AB_STATUS_LABEL[test.status]}</StatusPill>
      <span className="shrink-0 text-caption text-ink-3 tabular-nums" title={formatFullTime(test.updatedAt)}>{formatDay(test.updatedAt)}</span>
    </li>
  );
}
