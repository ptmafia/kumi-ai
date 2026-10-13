import { useEffect, useState, type ReactNode } from "react";
import { Cable, CircleAlert, MessagesSquare, PencilLine, Rocket } from "lucide-react";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { DescribeDialog } from "./DescribeDialog";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { joinList, t } from "@/lib/i18n";
import type { Issue } from "../../../shared/ontology/issues.ts";
import { buildOntology, errorCode, loadPublishCheck, ontologyTarget, publishOntology } from "./api";
import { fixPrefill } from "./overviewModel";
import { DraftDiff } from "./DraftDiff";
import { integrationIssues, integrationPrefill, issueText, metricBumps, missingIntegrationsLine, publishHeadline, unavailableMetrics } from "./model";
import { go } from "@/app/useRoute";
import { buildIntegration } from "@/features/connections/integrations/api";
import { PiiConsentActions } from "./ConsentsPanel";
import { LoadFailed } from "./parts";
import { benchmarkLine, loadBenchmark, type BenchmarkStatus } from "./benchmark";
import { CompareLine, useCompare } from "./CompareLine";
import type { CompareView } from "../../../shared/ontology/compare.ts";
import { startCompare } from "./api";
import type { OntologyDetail, PublishCheck } from "./types";

/**
 * 发布（计划 M1-9，copy-style 第 14 条）：先做发布前检查——有缺项就列出缺什么、不能发布；
 * 没有缺项时按实际数据写：版本号、变更摘要、口径变化（v2 → v3）、暂不可算的指标、受影响的场景与 Agent、违反与其他提醒。
 */
export function PublishDialog({
  detail,
  core = null,
  onClose,
  onPublished,
  onDraftChanged,
  isOwner = false,
}: {
  detail: OntologyDetail;
  core?: OntologyDef | null;
  /** 你是工作空间所有者：含个人信息的类型能就地同意保存（计划 M2-10） */
  isOwner?: boolean;
  onClose: () => void;
  onPublished: (d: OntologyDetail) => void;
  /** 在这里补了说明（草稿变了）：页面换成新的详情，发布检查重新做 */
  onDraftChanged?: (d: OntologyDetail) => void;
}) {
  const [describing, setDescribing] = useState(false);
  /** 刚在「去补说明」里补了几条（写在提醒上面，不弹提示） */
  const [described, setDescribed] = useState(0);
  const [current, setCurrent] = useState(detail);
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const [check, setCheck] = useState<PublishCheck | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  /** 发布时服务端拒绝（检查之后数据变了）：显示服务端给的问题 */
  const [blocked, setBlocked] = useState<Issue[] | null>(null);
  const load = () => {
    setLoadError("");
    setCheck(null);
    setBlocked(null);
    loadPublishCheck(ref).then(setCheck, (e) => setLoadError((e as Error).message));
  };
  useEffect(load, [ref, current.data.draftHash]);
  /** 基准问题的可答率（草稿）：确认框里写一行，没过的题在问题 / 提醒清单里（计划 M2-6） */
  const [bench, setBench] = useState<BenchmarkStatus | null>(null);
  useEffect(() => {
    loadBenchmark(ref, true).then(setBench, () => setBench(null));
  }, [ref, current.data.draftHash]);
  const benchText = benchmarkLine(bench);
  /**
   * 变更前后（P1 E2）：一行结果；还在比较时每 10 秒刷新，比较完重新做发布检查。
   * 结果对不上当前草稿、或还在改完后的 60 秒防抖里：现在就开始（打开发布就是改完了，不用再等防抖）。
   */
  const [compare, reloadCompare] = useCompare(ref, [current.data.draftHash], 10_000);
  const [kicked, setKicked] = useState("");
  useEffect(() => {
    if (!compare?.needed || !(compare.status === null || compare.status === "waiting") || !current.canEdit || kicked === current.data.draftHash) return;
    setKicked(current.data.draftHash);
    startCompare(ref).then(reloadCompare, () => undefined);
  }, [compare, current.canEdit, current.data.draftHash, kicked, ref]); // eslint-disable-line react-hooks/exhaustive-deps
  const compareStatus = compare?.status ?? null;
  const [lastCompareStatus, setLastCompareStatus] = useState(compareStatus);
  useEffect(() => {
    // 比较刚结束：发布检查跟着换成结果（拦或不拦）
    if (lastCompareStatus !== compareStatus) {
      if (lastCompareStatus === "waiting" || lastCompareStatus === "running") load();
      setLastCompareStatus(compareStatus);
    }
  }, [compareStatus]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 只差变更前后还在比较：照常显示发布确认，发布按钮写「正在做前后对比（约 N 分钟）」 */
  const pendingOnly = (check?.problems ?? []).length > 0 && (check?.problems ?? []).every((p) => p.code === "compare_pending") && !blocked;
  const problems = blocked ?? (pendingOnly ? [] : (check?.problems ?? []));
  // 已发布、草稿和发布的一样：没有要发布的（基准问题、导入的数据保存后就生效，不用发布；走查 10：点了发布才报「没有要发布的改动」）
  const upToDate = current.data.v > 0 && current.data.draftHash === current.data.publishedHash;
  const canGo = !!check && check.ok && !blocked && !upToDate;
  const publish = async () => {
    if (!check || busy) return;
    setBusy(true);
    try {
      const next = await publishOntology(ref, check.draftHash);
      toast.success(t("已发布 v{v}", { v: next.v }));
      onClose();
      onPublished(next);
    } catch (e) {
      const code = errorCode(e);
      if (code === "publish_blocked") setBlocked(((e as { details?: { problems?: Issue[] } }).details?.problems ?? []) as Issue[]);
      else if (code === "conflict") {
        toast.error(t("草稿刚被别人改过，已重新检查"));
        load();
      } else toast.error(t("发布失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const def = current.data.draft;
  const ints = integrationIssues(problems, def);
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{upToDate ? t("已经是最新版本") : check && !problems.length ? t("发布 v{v}？", { v: check.v }) : problems.length ? t("还不能发布") : t("发布")}</DialogTitle>
          <DialogDescription>
            {upToDate
              ? t("草稿和已发布的 v{v} 一样，没有要发布的改动。基准问题、导入的数据保存后就生效，不用发布。", { v: current.data.v })
              : problems.length
              ? t("有 {n} 个问题要先解决。改好草稿后再发布。", { n: problems.length })
              : detail.data.layer === "core"
                ? t("发布后，Kumi 和限定使用公共本体或引用它的场景的 Agent 立即用新的定义回答。")
                : t("发布后，Kumi 和限定使用这个场景的 Agent 立即用新的定义回答。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {loadError ? (
            <LoadFailed message={loadError} onRetry={load} />
          ) : !check ? (
            <Spinner label={t("正在检查…")} />
          ) : problems.length ? (
            <>
              {benchText && (
                <p data-ontology-benchmark-rate className="m-0 text-ui text-ink">
                  {benchText.text}
                </p>
              )}
              <CompareLine view={compare} defaultOpen={!!compare?.bad} />
              {missingIntegrationsLine(ints.missing) && (
                <p data-ontology-missing-integrations className="m-0 text-ui text-ink">
                  {missingIntegrationsLine(ints.missing)}
                </p>
              )}
              {/* 含个人信息属性、要所有者同意的：下面那一行用业务名写清楚并给按钮，这里不再列一遍技术名 */}
              {problems.some((p) => p.code !== "native_pii") && <IssueList issues={problems.filter((p) => p.code !== "native_pii")} tone="err" />}
              <PiiConsentActions problems={problems} ontologyRef={ref} ontologyTitle={detail.name} def={def} isOwner={isOwner} onGranted={load} />
            </>
          ) : (
            <>
              <PublishSummary check={check} def={def} before={detail.data.published} core={core} bench={bench} compare={compare} />
              {described > 0 && (
                <p role="status" data-ontology-described className="m-0 text-caption text-ok-fg">
                  {t("已补上 {n} 条说明，会随这次发布生效", { n: described })}
                </p>
              )}
              {check.warnings.some((w) => w.code === "lint_no_description") && (
                <div className="flex flex-col items-start gap-2" data-ontology-describe-hint>
                  <IssueList issues={check.warnings.filter((w) => w.code === "lint_no_description")} tone="warn" />
                  {current.canEdit && (
                    <Button size="sm" variant="secondary" onClick={() => setDescribing(true)} data-ontology-describe-open>
                      <PencilLine />
                      {t("去补说明")}
                    </Button>
                  )}
                </div>
              )}
              {check.warnings.some((w) => w.code !== "lint_no_description") && <IssueList issues={check.warnings.filter((w) => w.code !== "lint_no_description")} tone="warn" />}
            </>
          )}
        </DialogBody>
        <DialogFooter
          start={
            ints.missing.length ? (
              <Button variant="ghost" onClick={() => buildIntegration(integrationPrefill(ints.missing))} data-ontology-open-integration-assistant>
                <Cable />
                {t("接入数据")}
              </Button>
            ) : ints.unready.length ? (
              <Button variant="ghost" onClick={() => go({ name: "connections", tab: "integrations" })}>
                <Cable />
                {t("去系统集成")}
              </Button>
            ) : undefined
          }
        >
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {problems.length ? t("关闭") : t("取消")}
          </Button>
          {/* 还不能发布：除了关闭，交给 Kumi 逐条处理（打开 Kumi 的搭建模式，预填问题清单；走查 8） */}
          {problems.length > 0 && current.canEdit && (
            <Button
              onClick={() => {
                onClose();
                buildOntology(fixPrefill(detail.data.layer === "core" ? t("公共本体") : t("场景「{name}」", { name: detail.name }), problems.map(issueText)), ontologyTarget(detail));
              }}
              data-ontology-publish-fix
            >
              <MessagesSquare />
              {t("交给 Kumi 处理")}
            </Button>
          )}
          {!problems.length && !upToDate && (
            <Button disabled={!canGo || busy || pendingOnly} onClick={() => void publish()} data-ontology-publish-confirm>
              {pendingOnly ? <Spinner aria-hidden /> : <Rocket />}
              {busy ? t("发布中…") : pendingOnly ? t("正在做前后对比（约 {n} 分钟）", { n: compare?.etaMinutes ?? 1 }) : t("发布")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      {describing && (
        <DescribeDialog
          detail={current}
          core={core}
          onClose={() => setDescribing(false)}
          onSaved={(d, n) => {
            setDescribed((x) => x + n);
            setCurrent(d);
            onDraftChanged?.(d);
          }}
        />
      )}
    </Dialog>
  );
}

/**
 * 发布确认的正文（发布对话框与会话里的发布确认卡共用，效果图 05）：版本与变更摘要、基准问题、变更前后、改了哪些、口径变化、
 * 暂不可算的指标、引用它的场景、会用新版本的 Agent。不含「去补说明」与提醒（对话框自己放）。
 */
export function PublishSummary({ check, def, before, core = null, bench, compare }: { check: PublishCheck; def: OntologyDef; before: OntologyDef | null; core?: OntologyDef | null; bench: BenchmarkStatus | null; compare: CompareView | null }) {
  const benchText = benchmarkLine(bench);
  const bumps = metricBumps(check, def);
  const unavailable = unavailableMetrics(check, def);
  return (
    <>
      <p data-ontology-publish-headline className="m-0 text-ui font-medium text-ink">
        {publishHeadline(check)}
      </p>
      {benchText && (
        <p data-ontology-benchmark-rate className={benchText.low ? "m-0 text-ui text-warn-fg" : "m-0 text-ui text-ink-2"}>
          {benchText.text}
        </p>
      )}
      <CompareLine view={compare} defaultOpen={!!compare?.bad} />
      <DraftDiff changes={check.plan.changes} def={def} before={before} core={core} hideSummary />
      {bumps.length > 0 && (
        <Block title={t("口径变化")}>
          {bumps.map((b) => (
            <li key={b.name} data-user-content>{t("{title}：v{from} → v{to}", { title: b.title, from: b.from, to: b.to })}</li>
          ))}
        </Block>
      )}
      {unavailable.length > 0 && (
        <Block title={t("暂不可算的指标")}>
          {unavailable.map((m) => (
            <li key={m.name} data-user-content>{m.reason ? t("{title}：{reason}", { title: m.title, reason: m.reason }) : m.title}</li>
          ))}
        </Block>
      )}
      {check.plan.affectedScenarios.length > 0 && (
        <Block title={t("引用公共本体的场景")}>
          <li>{joinList(check.plan.affectedScenarios.map((s) => s.name))}</li>
        </Block>
      )}
      <Block title={t("会用新版本的 Agent")}>
        <li>{joinList(["Kumi", ...check.plan.affectedAgents.map((a) => a.name)])}</li>
      </Block>
    </>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="m-0 text-caption font-medium text-ink-3">{title}</h3>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-ui text-ink">{children}</ul>
    </section>
  );
}

/** 问题 / 提醒清单：文案 + 位置（定义里的路径，等宽小字） */
export function IssueList({ issues, tone }: { issues: Issue[]; tone: "err" | "warn" }) {
  return (
    <ul
      role={tone === "err" ? "alert" : undefined}
      data-ontology-issues={tone}
      className={tone === "err" ? "m-0 flex list-none flex-col gap-2 rounded-md bg-err-surface p-3 text-err-fg" : "m-0 flex list-none flex-col gap-2 rounded-md bg-warn-surface p-3 text-warn-fg"}
    >
      {issues.map((i, k) => (
        <li key={k} className="flex items-start gap-2 text-ui" title={i.path || undefined}>
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0">
            {issueText(i)}
          </span>
        </li>
      ))}
    </ul>
  );
}
