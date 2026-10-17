import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Network, PencilLine, Plus, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { canEdit as roleCanEdit, isOwner } from "@/app/permissions";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime, formatListTime } from "@/lib/format";
import { locale, t } from "@/lib/i18n";
import type { Bootstrap } from "../../../shared/types";
import { buildOntology, loadOntology, loadOverview } from "./api";
import { BusinessSummary } from "./BusinessSummary";
import { useBenchmarkQuestions } from "./benchmark";
import { COUNT, filterScenarios, listDetailsToggleLabel, scenarioCounts, summaryStatus } from "./model";
import { LoadFailed, SectionHead, StatusLine } from "./parts";
import { NewScenarioDialog } from "./NewScenarioDialog";
import { TemplateDialog } from "./TemplateDialog";
import { ONTOLOGY_TAB_HELP } from "./tabs";
import type { OntologyDetail, OntologyOverview, OntologySummary, Person } from "./types";

/**
 * 本体总览 #/ontology（设计 §5.0，计划 M1-9）：上面是公共本体卡，下面是场景列表（搜索、「我的」）。
 * 还没有本体时主按钮「新建本体」（打开 Kumi 的搭建模式，设计 §4.6），次要入口「用营销起步模板开始」；成员看到「请编辑者搭建本体」。
 * 有场景后页头是「新建场景本体」（同样交给 Kumi，效果图 06a；还没有场景时这个按钮在场景区的空状态里）；场景区另有「手动新建」（填名称和标识）。公共本体在回收站里时说明情况并给恢复入口。
 */
export function OntologyPage({ data }: { data: Bootstrap }) {
  const role = data.workspace.role;
  const editable = roleCanEdit(role);
  const [overview, setOverview] = useState<OntologyOverview | null>(null);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<"all" | "mine">("all");
  const [creating, setCreating] = useState(false);
  // 版本、未发布的修改、待处理、引用公共类型：对营销人默认收起，展开才显示（乔布斯评审 P2-10）；本机记住选择
  const [details, setDetails] = useState(() => readDetails());
  const toggleDetails = () =>
    setDetails((v) => {
      writeDetails(!v);
      return !v;
    });
  const [starting, setStarting] = useState(false);
  /** 新建场景本体：交给 Kumi 一步步问（搭建模式，target.layer = scenario） */
  const newScenario = () => buildOntology(t("帮我新建一个场景本体，用来分析"), { layer: "scenario" });
  /** 公共本体的定义：开头的业务摘要与可以问的问题 */
  const [coreDetail, setCoreDetail] = useState<OntologyDetail | null>(null);
  const load = useCallback(() => {
    setError("");
    loadOverview().then(setOverview, (e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    load();
    api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
  }, [load]);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "";
  const coreV = overview?.core?.v;
  const coreUpdated = overview?.core?.updatedAt;
  useEffect(() => {
    if (!overview?.core) return setCoreDetail(null);
    loadOntology("core").then(setCoreDetail, () => setCoreDetail(null));
  }, [!!overview?.core, coreV, coreUpdated]); // eslint-disable-line react-hooks/exhaustive-deps
  const core = overview?.core ?? null;
  /** 能回答的基准问题：「可以问的问题」优先列它们（计划 M2-6） */
  const benchmarks = useBenchmarkQuestions(coreDetail ? "core" : null, (coreDetail?.data.v ?? 0) > 0);
  const coreEmpty = !!core && summaryStatus(core).key === "empty";
  const scenarios = overview ? filterScenarios(overview.scenarios, { q, mine: scope === "mine", userId: data.user.id }) : [];
  const hasScenarios = !!overview?.scenarios.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title={t("本体")}
        description={t(ONTOLOGY_TAB_HELP.overview)}
        actions={
          editable && core && hasScenarios ? (
            <Button onClick={newScenario} data-ontology-new-scenario>
              <Plus />
              {t("新建场景本体")}
            </Button>
          ) : undefined
        }
      />
      <div className="mx-4 mb-8 flex flex-col gap-6 md:mx-8">
        {error ? (
          <LoadFailed message={error} onRetry={load} />
        ) : !overview ? (
          <>
            <Skeleton className="h-28" />
            <Skeleton className="h-40" />
          </>
        ) : overview.coreTrashed ? (
          <CoreTrashed trashed={overview.coreTrashed} owner={isOwner(role)} onRestored={load} />
        ) : !core || (coreEmpty && !hasScenarios) ? (
          <EmptyState
            className="flex-none"
            icon={Network}
            title={t("还没有本体")}
            description={
              // 空状态只说能做什么、怎么开始，不先讲概念（一致性审查附录 A-13）
              editable ? t("告诉 Kumi 你们怎么看投放，它会把对象、指标和口径整理成一套本体，之后每个数字都按它算。") : t("本体整理了团队的对象、指标和口径，Kumi 按它回答。请编辑者新建本体。")
            }
            action={
              editable ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button onClick={() => buildOntology(t("帮我新建一个本体"))} data-ontology-assistant>
                    <Plus />
                    {t("新建本体")}
                  </Button>
                  <Button variant="secondary" onClick={() => setStarting(true)} data-ontology-start>
                    <Sparkles />
                    {t("用营销起步模板开始")}
                  </Button>
                </div>
              ) : undefined
            }
          />
        ) : (
          <>
            {coreDetail && <BusinessSummary def={coreDetail.data.published ?? coreDetail.data.draft} published={coreDetail.data.v > 0} benchmarks={benchmarks} questionsOnly />}
            <div className="-mb-3 flex justify-end">
              <Button size="sm" variant="ghost" aria-expanded={details} onClick={toggleDetails} data-ontology-details-toggle>
                {details ? <ChevronUp /> : <ChevronDown />}
                {listDetailsToggleLabel({ expanded: details, pending: core.pending ?? 0, editable })}
              </Button>
            </div>
            <CoreCard core={core} details={details} />
            <section aria-labelledby="ontology-scenarios" className="flex flex-col gap-3">
              <SectionHead
                title={t("场景本体")}
                description={t("在公共本体之上，加某个业务场景自己的对象、口径和动作。点「新建场景本体」，告诉 Kumi 你要分析什么，它会一步步问你。")}
                actions={
                  editable ? (
                    <Button size="sm" variant="ghost" onClick={() => setCreating(true)} data-ontology-scenario-manual>
                      <PencilLine />
                      {t("手动新建")}
                    </Button>
                  ) : undefined
                }
              />
              {hasScenarios && (
                <div className="flex flex-wrap items-center gap-3">
                  <SearchInput value={q} onChange={setQ} placeholder={t("搜索场景")} className="w-56 max-w-full" />
                  <FilterChips
                    aria-label={t("范围")}
                    value={scope}
                    onChange={setScope}
                    options={[
                      { value: "all", label: t("全部") },
                      { value: "mine", label: t("assets::我的") },
                    ]}
                  />
                </div>
              )}
              {!hasScenarios ? (
                <EmptyState
                  compact
                  className="flex-none rounded-lg border border-border-soft"
                  title={t("还没有场景本体")}
                  description={t("在公共本体之上，加某个业务场景自己的对象、口径和动作，例如「大促复盘」。")}
                  action={
                    editable ? (
                      <Button variant="secondary" onClick={newScenario} data-ontology-scratch>
                        <Plus />
                        {t("新建场景本体")}
                      </Button>
                    ) : undefined
                  }
                />
              ) : !scenarios.length ? (
                <EmptyState
                  compact
                  className="flex-none"
                  title={t("没有符合条件的场景")}
                  description={t("别的关键词，或者看全部场景。")}
                  action={
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setQ("");
                        setScope("all");
                      }}
                    >
                      {t("清空筛选")}
                    </Button>
                  }
                />
              ) : (
                <ul id="ontology-scenarios" aria-label={t("场景本体")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
                  {scenarios.map((s) => (
                    <ScenarioRow key={s.id} s={s} owner={nameOf(s.ownerId)} details={details} />
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
      {creating && <NewScenarioDialog onClose={() => setCreating(false)} onCreated={(id) => go({ name: "ontologyScene", id })} />}
      {starting && <TemplateDialog onClose={() => setStarting(false)} onStarted={(r) => go("questions" in r ? { name: "ontologyCore" } : { name: "ontologyCore", tab: "types" })} />}
    </div>
  );
}

/** 公共本体卡：状态、计数、限定使用它的 Agent（有的话）；有未发布的修改时写明下一步 */
const DETAILS_KEY = "kumi.ontology.listDetails";
function readDetails(): boolean {
  try {
    return globalThis.localStorage?.getItem(DETAILS_KEY) === "1";
  } catch {
    return false;
  }
}
function writeDetails(v: boolean): void {
  try {
    globalThis.localStorage?.setItem(DETAILS_KEY, v ? "1" : "0");
  } catch {
    // 存不了就只在本次有效
  }
}

function CoreCard({ core, details }: { core: OntologySummary; details: boolean }) {
  const s = summaryStatus(core);
  return (
    <section aria-label={t("公共本体")}>
      <button
        type="button"
        data-ontology-core-card
        onClick={() => go({ name: "ontologyCore" })}
        className="flex w-full items-start gap-3 rounded-lg border border-border-soft bg-surface p-4 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
      >
        <span aria-hidden className="inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg">
          <Network className="size-4" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="truncate text-ui font-semibold text-ink">{core.name}</span>
            {details && <StatusLine v={core.v} dirty={core.dirty} empty={false} />}
          </span>
          <span className="text-caption text-ink-3">{t("全团队共用的一份。所有来自集成的对象类型、指标和来源都在这里，各场景本体直接引用。")}</span>
          <span className="text-caption text-ink-2">
            {[COUNT.types(core.types), COUNT.metrics(core.metrics), COUNT.actions(core.actions), ...(core.agents ? [COUNT.agentsScoped(core.agents)] : [])].join(" · ")}
          </span>
          {details && (s.key === "draft" || s.key === "dirty") ? <span className="text-caption font-medium text-warn-fg">{t("有修改还没发布：打开公共本体，检查后发布")}</span> : null}
          {details && (core.pending ?? 0) > 0 && (
            <span data-ontology-core-pending className="text-caption font-medium text-warn-fg">
              {t("待处理 {n} 项：要人确认的修改或发现，打开公共本体处理", { n: core.pending ?? 0 })}
            </span>
          )}
        </span>
        <ChevronRight aria-hidden className="mt-2 size-4 shrink-0 text-ink-3" />
      </button>
    </section>
  );
}

function ScenarioRow({ s, owner, details }: { s: OntologySummary; owner: string; details: boolean }) {
  const st = summaryStatus(s);
  return (
    <li className="border-b border-divider last:border-b-0">
      <button
        type="button"
        data-ontology-scenario={s.slug}
        onClick={() => go({ name: "ontologyScene", id: s.id })}
        className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none hover:bg-hover focus-visible:shadow-focus"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span data-user-content className="min-w-0 truncate text-ui font-medium text-ink" title={s.name}>{s.name}</span>
            {details && <StatusLine v={s.v} dirty={s.dirty} empty={st.key === "empty"} className="hidden sm:flex" />}
          </span>
          <span data-user-content className="truncate text-caption text-ink-3" title={s.description || undefined}>
            {[owner, <span key="t" title={formatFullTime(s.updatedAt)}>{formatListTime(s.updatedAt)}</span>, s.description]
              .filter(Boolean)
              .flatMap((x, i) => (i ? [" · ", x] : [x]))}
          </span>
          <span className="text-caption text-ink-2">{scenarioCounts(s, { details }).join(" · ")}</span>
          {details && (
            <span className="sm:hidden">
              <StatusLine v={s.v} dirty={s.dirty} empty={st.key === "empty"} />
            </span>
          )}
        </span>
        <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-ink-3" />
      </button>
    </li>
  );
}

/** 公共本体在回收站里：说明情况；所有者直接恢复，其他人请所有者恢复 */
function CoreTrashed({ trashed, owner, onRestored }: { trashed: NonNullable<OntologyOverview["coreTrashed"]>; owner: boolean; onRestored: () => void }) {
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    setBusy(true);
    try {
      await post(`/assets/${encodeURIComponent(trashed.id)}/restore`);
      toast.success(t("已恢复公共本体"));
      onRestored();
    } catch (e) {
      toast.error(t("恢复失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Alert variant="warning" data-ontology-core-trashed>
      <RotateCcw aria-hidden />
      <AlertTitle>{t("公共本体在回收站里")}</AlertTitle>
      <AlertDescription>
        <p className="m-0">
          {t("「{name}」{time}被移到回收站，场景和 Kumi 暂时用不了它。恢复后一切照旧；30 天后会被彻底删除。", { name: trashed.name, time: formatListTime(trashed.deletedAt) })}
        </p>
        {owner ? (
          <Button size="sm" variant="secondary" className="mt-2" disabled={busy} onClick={() => void restore()}>
            {busy ? t("恢复中…") : t("恢复公共本体")}
          </Button>
        ) : (
          <p className="m-0 mt-1">{t("请工作空间所有者在资产库的回收站里恢复。")}</p>
        )}
      </AlertDescription>
    </Alert>
  );
}
