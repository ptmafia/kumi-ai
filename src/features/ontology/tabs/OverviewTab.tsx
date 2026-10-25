import { Fragment, useEffect, useState, type ReactNode } from "react";
import { ChevronRight, ClipboardCheck, FileJson, MessageSquareText, MessagesSquare, Network, PencilLine, PlugZap, Rocket, Settings2, Sparkles } from "lucide-react";
import { go } from "@/app/useRoute";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { formatFullTime, formatListTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ChangeOp, OntologyDef } from "../../../../shared/ontology/types.ts";
import { BusinessSummary } from "../BusinessSummary";
import { askKumi } from "@/features/home/openKumi";
import { answerableQuestions, useBenchmarkStatus } from "../benchmark";
import { sourceName } from "../readable";
import { buildOntology, loadVersions, ontologyRefinePrompt, ontologyTarget, scenarioBuildPrompt } from "../api";
import { DraftDiff } from "../DraftDiff";
import { DataAccessSection, useDataAccess } from "../DataAccessSection";
import { COUNT, VERSION_KIND_LABEL, changeSummary, detailStatus, publishBlockedReason } from "../model";
import { askableQuestions, connectPrefill, gapItems, gapNames, heroPlan, readinessLine, withData, type HeroAction } from "../overviewModel";
import { draftPrefill, publishWhy, reviewWhy } from "../contentModel";
import { ManageRow, SectionHead } from "../parts";
import { settingFields } from "../settingsModel";
import type { OntologyDetail, VersionEntry } from "../types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { scrollMotion } from "@/lib/motion";

/**
 * 概览页签（计划 M2-9 第 1 条，参考 Fivetran / Segment / dbt Cloud 的概览：状态一句话 + 一个主按钮，管理项收在下面）：
 * 1. 主行动区：这套本体讲的是什么（业务摘要）、现在能不能用（版本、Kumi 能不能用、基准问题能回答几道）、下一步——按状态只有一个主按钮
 *    （检查并发布 / 去接数据 / 去问问题），下面是可以问的问题。发布后 Kumi 就能用（单一主助手 S1-4）；「去接数据」「让 Kumi 完善」打开 Kumi 的搭建模式（批 2 S2-5）；
 * 2. 要人处理的：待处理（本体变更清单）、数据接入清单、未发布的修改（第一次起草时默认收起，全是新增）；
 * 3. 「管理」：设置、限定使用它的 Agent（只读）、检查变化、分组规则、个人信息与同意、版本——每项一行现状，点开看细节；要人处理时写成提醒色并展开。
 * 还是空的时只有一个主按钮：公共本体「用营销起步模板开始」，场景「导入定义」。
 */
export function OverviewTab({
  detail,
  core: coreDef,
  changes,
  onStart,
  onImport,
  onVersions,
  onSettings,
  onPublish,
  onImportData,
  pending,
  blocking = 0,
  consentPending = 0,
  manage,
  synced,
}: {
  detail: OntologyDetail;
  /** 场景页：公共本体的已发布定义（摘要里引用的公共类型） */
  core: OntologyDef | null;
  changes: ChangeOp[];
  onStart: () => void;
  onImport: () => void;
  onVersions: () => void;
  /** 打开本体设置（场景页去公共本体的设置） */
  onSettings: () => void;
  /** 打开发布检查 */
  onPublish?: () => void;
  /** 上传文件导入（数据接入清单里团队维护的类型还没有数据时） */
  onImportData?: (type: string) => void;
  /** 「待处理」（本体变更清单，计划 M2-5）：放在主行动区下面 */
  pending?: ReactNode;
  /** 待处理里拦着发布的条数（Agent 提出、还没通过）：主按钮先去处理它们 */
  blocking?: number;
  /** 其中要工作空间所有者「同意保存」的条数：说明照按钮写（走查 11 G1） */
  consentPending?: number;
  /** 「管理」里的其余几行：检查变化、分组规则、个人信息与同意（OntologyDetailPage 传入） */
  manage?: ReactNode;
  /** 已同步到 Kumi 的类型显示名（S 按需同步）：摘要里不再说「不保存副本」 */
  synced?: string[];
}) {
  const status = detailStatus(detail);
  const core = detail.data.layer === "core";
  const ref = core ? "core" : detail.id;
  const refreshKey = `${detail.data.draftHash}:${detail.data.v}`;
  const [versions, setVersions] = useState<VersionEntry[] | null>(null);
  useEffect(() => {
    loadVersions(ref).then(setVersions, () => setVersions([]));
  }, [ref, detail.data.v]);
  const unpublished = status.key === "draft" || status.key === "dirty";
  /** 基准问题：现在（已发布的版本）能回答几道、可以问哪些；有修改时另看草稿（发布后能回答几道） */
  const benchNow = useBenchmarkStatus(detail.data.v > 0 ? ref : null, false, refreshKey);
  const benchDraft = useBenchmarkStatus(status.key !== "empty" && unpublished ? ref : null, true, refreshKey);
  /** 数据接入清单：主行动区的「还缺」和下面的清单共用（公共本体、编辑者） */
  const access = useDataAccess(core && detail.canEdit && status.key !== "empty", refreshKey);

  if (status.key === "empty")
    return (
      <EmptyState
        className="flex-none"
        icon={Network}
        title={core ? t("公共本体还是空的") : t("这个场景还是空的")}
        description={
          <>
            {core
              ? t("公共本体放跨场景共用的对象类型、指标和来源。用营销起步模板开始最快：选好平台，对象类型、关系和指标都预先放好。")
              : t("场景本体引用公共本体的类型，再加上自己的对象、口径和动作。点「让 Kumi 完善」，告诉 Kumi 你要分析什么，它会一步步问你；也可以用营销起步模板，或者导入一份定义。")}
            {!detail.canEdit && <span className="mt-2 block">{t("请编辑者搭建本体。")}</span>}
          </>
        }
        action={
          detail.canEdit ? (
            core ? (
              <Button onClick={onStart}>
                <Sparkles />
                {t("用营销起步模板开始")}
              </Button>
            ) : (
              <div className="flex flex-wrap justify-center gap-2" data-ontology-scenario-empty-actions>
                <Button onClick={() => buildOntology(scenarioBuildPrompt(detail.name), ontologyTarget(detail))} data-ontology-scenario-build>
                  <MessagesSquare />
                  {t("让 Kumi 完善")}
                </Button>
                <Button variant="secondary" onClick={onStart} data-ontology-scenario-template>
                  <Sparkles />
                  {t("用模板起步")}
                </Button>
                <Button variant="ghost" onClick={onImport}>
                  <FileJson />
                  {t("导入定义")}
                </Button>
              </div>
            )
          ) : undefined
        }
      />
    );

  const blocked = publishBlockedReason(detail);
  const gaps = gapItems(access);
  const agents = detail.boundAgents;
  const plan = heroPlan({ status: status.key, canEdit: detail.canEdit, canPublish: detail.canPublish && !!onPublish, gaps: gaps.length, blocking });
  // 可以问的：已发布的版本能回答的（没发布过时按草稿举例，问题不可点）
  const bench = detail.data.v > 0 ? benchNow : benchDraft;
  const questions = askableQuestions(bench ? answerableQuestions(bench) : undefined, access);
  const count = (b: typeof bench) => {
    const a = b?.answerability;
    return a && a.rate !== null ? { a: a.answerable, total: a.total + (a.awaitingPlatform ?? 0) + (a.excluded ?? 0) } : null;
  };
  // 能回答几道与「数据接入」同一个口径：定义上能答、还要先接数据的题不算
  const ready = (b: typeof bench) => withData(count(b), b ? answerableQuestions(b) : undefined, access);
  const readiness = readinessLine({ status: status.key, v: detail.data.v, now: detail.data.v > 0 ? ready(benchNow) : null, after: unpublished ? ready(benchDraft) : null });
  const unlock = gaps.reduce((n, x) => n + x.questions.length, 0);

  const run: Record<HeroAction, () => void> = {
    publish: () => onPublish?.(),
    connect: () => buildOntology(connectPrefill(gaps), ontologyTarget(detail)),
    ask: () => askKumi(questions?.[0] ?? ""),
    review: () => document.querySelector("[data-ontology-changes-pending]")?.scrollIntoView({ block: "start", behavior: scrollMotion() }),
    // 让 Kumi 完善：打开 Kumi 的搭建模式并预填意图（批 2 S2-5）
    assistant: () => buildOntology(core && status.key === "draft" ? draftPrefill(detail.data.draft) : ontologyRefinePrompt(detail.name, core ? "core" : detail.id), ontologyTarget(detail)),
  };
  const ICON: Record<HeroAction, typeof Rocket> = { review: ClipboardCheck, publish: Rocket, connect: PlugZap, ask: MessageSquareText, assistant: PencilLine };
  const LABEL: Record<HeroAction, string> = {
    publish: t("检查并发布"),
    connect: t("去接入数据"),
    ask: t("去问问题"),
    assistant: t("让 Kumi 完善"),
    review: t("先处理待处理（{n} 项）", { n: blocking }),
  };
  const DATA: Record<HeroAction, string> = { publish: "next-publish", connect: "next-connect", ask: "next-ask", assistant: "next-assistant", review: "next-review" };
  const button = (k: HeroAction, primary: boolean) => {
    const Icon = ICON[k];
    return (
      <Button key={k} variant={primary ? "primary" : "secondary"} onClick={run[k]} data-hero-primary={primary || undefined} {...{ [`data-ontology-${DATA[k]}`]: true }}>
        <Icon />
        {LABEL[k]}
      </Button>
    );
  };
  /** 主按钮下面一句：为什么是这一步 */
  const why: Partial<Record<HeroAction, ReactNode>> = {
    publish: status.key === "draft" ? publishWhy(detail.data.draft) : t("发布后，Kumi 立即用新的定义回答。"),
    connect: t("还缺 {names}：接上后还能多回答 {n} 道题。Kumi 在一个对话里帮你接好——缺平台就接平台，缺表格就请你上传。", { names: gapNames(gaps), n: unlock }),
    assistant: blocked ?? undefined,
    review: reviewWhy(changes, detail.data.draft, { consent: consentPending, blocking }),
    ask: t("打开 Kumi 新会话，问题已经填好"),
  };
  const actions = plan.primary ? (
    <div className="flex w-full flex-col gap-2" data-ontology-hero-actions data-ontology-hero-action={plan.primary}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {button(plan.primary, true)}
        {plan.secondary.map((k) => button(k, false))}
        {/* 「去问问题」的说明短，和按钮放一行（效果图 06b） */}
        {plan.primary === "ask" && <span className="text-caption text-ink-3">{why.ask}</span>}
      </div>
      {plan.primary !== "ask" && why[plan.primary] && <p className="m-0 text-caption text-ink-3">{why[plan.primary]}</p>}
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-6" data-ontology-overview>
      <div data-ontology-hero>
        <BusinessSummary
          def={detail.data.published ?? detail.data.draft}
          core={coreDef}
          published={detail.data.v > 0}
          benchmarks={questions}
          synced={synced}
          status={readiness}
          actions={actions}
        />
      </div>

      {pending}

      {core && detail.canEdit && <DataAccessSection items={access} def={detail.data.draft} onTemplate={onStart} onUpload={onImportData} />}

      {unpublished && <UnpublishedChanges core={coreDef} detail={detail} changes={changes} first={status.key === "draft"} />}

      <section className="flex flex-col gap-2" aria-labelledby="ontology-manage">
        <h2 id="ontology-manage" className="m-0 text-ui font-semibold text-ink">
          {t("管理")}
        </h2>
        <div className="flex flex-col rounded-lg border border-border-soft bg-surface" data-ontology-manage>
          {!core && <CoreRefRow detail={detail} />}
          <SettingsRow detail={detail} onSettings={onSettings} />
          <ScopedAgentsRow agents={agents} />
          {manage}
          <VersionsRow versions={versions} onVersions={onVersions} />
        </div>
      </section>
    </div>
  );
}

/** 未发布的修改：和已发布版本的差异。第一次起草（全是新增）时默认收起，只写一句摘要 */
function UnpublishedChanges({ detail, changes, first, core = null }: { detail: OntologyDetail; changes: ChangeOp[]; first: boolean; core?: OntologyDef | null }) {
  // 第一次起草全是新增、改动多的时候默认收起（待处理里已经逐条列了助手提的修改）；只改了几处时直接展开
  const [open, setOpen] = useState(!first && changes.length <= 6);
  return (
    <section data-ontology-unpublished className="flex flex-col gap-3 rounded-lg border border-warn-border bg-surface p-4">
      <SectionHead
        title={first ? t("还没发布") : t("未发布的修改")}
        description={first ? t("检查下面的内容；发布后，Kumi 才会用这套定义回答。") : t("和当前生效的 v{v} 相比，发布后生效。", { v: detail.data.v })}
      />
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="relative hit-area -ml-1 inline-flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-ui text-ink-2 outline-none hover:text-ink focus-visible:shadow-focus"
        data-ontology-unpublished-toggle
      >
        <ChevronRight aria-hidden className={cn("size-4 transition-transform duration-fast", open && "rotate-90")} />
        {changeSummary(changes) || t("查看改了什么")}
      </button>
      {open && <DraftDiff changes={changes} def={detail.data.draft} before={detail.data.published} core={core} hideSummary />}
    </section>
  );
}

/** 场景：引用的公共本体 */
function CoreRefRow({ detail }: { detail: OntologyDetail }) {
  return (
    <ManageRow
      title={t("公共本体")}
      status={detail.core && detail.core.v > 0 ? t("引用公共本体 v{v}：场景总是用公共本体最新的已发布版本。", { v: detail.core.v }) : t("公共本体还没有发布：先发布公共本体，场景才能引用它的类型。")}
      tone={detail.core && detail.core.v > 0 ? "neutral" : "warn"}
      actions={
        <Button variant="secondary" size="sm" onClick={() => go({ name: "ontologyCore" })}>
          {t("打开公共本体")}
        </Button>
      }
    />
  );
}

/** 「设置」一行：公共本体写时区、币种、来源参数缺几项 + 「去填写 / 编辑设置」；场景说明用公共本体的设置 */
function SettingsRow({ detail, onSettings }: { detail: OntologyDetail; onSettings: () => void }) {
  const core = detail.data.layer === "core";
  const s = detail.data.settings;
  const fields = core ? settingFields([detail.data.draft, detail.data.published], s?.values ?? {}) : [];
  const required = fields.filter((f) => f.required);
  const missing = required.filter((f) => f.missing);
  const platformOf = (slug: string) => sourceName(detail.data.draft.types.flatMap((x) => x.sources ?? []).find((x) => x.integration === slug) ?? { integration: slug });
  const status = !core
    ? t("场景用公共本体的时区、币种和来源参数。")
    : missing.length
      ? t("还有 {n} 项来源参数没填，{platforms} 的数据现在查不到。", { n: missing.length, platforms: joinList([...new Set(missing.flatMap((f) => f.uses.map((u) => platformOf(u.integration))))]) })
      : t("时区 {tz} · 币种 {currency}", { tz: s?.timezone || "UTC", currency: s?.currency || "USD" }) + (required.length ? " · " + t("账户设置 {n} 项已填", { n: required.length }) : "");
  return (
    <ManageRow
      title={t("设置")}
      status={status}
      tone={missing.length ? "warn" : "neutral"}
      data-ontology-settings-summary
      actions={
        <Button variant="secondary" size="sm" onClick={onSettings} data-ontology-settings-open>
          <Settings2 />
          {!core ? t("打开公共本体的设置") : detail.canEdit ? (missing.length ? t("去填写") : t("编辑设置")) : t("查看设置")}
        </Button>
      }
    />
  );
}

/**
 * 限定使用它的 Agent（单一主助手设计 §4.4，效果图 06b）：只读一行。列出范围里有这套本体的专用 Agent（点名字进它的「范围」页签），
 * 右边写「在 Agent 的设置里改」；注明 Kumi 不受限制，所有已发布的本体都能用。
 */
function ScopedAgentsRow({ agents }: { agents: { id: string; name: string }[] }) {
  const kumi = t("Kumi 不受限制，所有已发布的本体都能用。");
  return (
    <ManageRow
      title={t("限定使用它的 Agent")}
      status={
        agents.length ? (
          <span>
            {agents.length === 1 ? t("1 个 Agent 只用这套本体回答：") : t("{n} 个 Agent 只用这套本体回答：", { n: agents.length })}
            {agents.map((a, i) => (
              <Fragment key={a.id}>
                {i > 0 && t("、")}
                {/* 头像和名字不拆行；顿号、句号紧跟在名字后面（420 宽不落到行首） */}
                <span className="whitespace-nowrap text-ink-2">
                  <AgentAvatar name={a.name} size="xs" className="mr-1 inline-flex align-[-5px]" />
                  <span data-user-content>{a.name}</span>
                </span>
              </Fragment>
            ))}
            {t("。")}
            {kumi}
          </span>
        ) : (
          t("还没有 Agent 限定使用它。") + kumi
        )
      }
      data-ontology-agents
      actions={<span className="text-caption text-ink-3">{t("在 Agent 的设置里改")}</span>}
    >
      {/* 展开：逐个打开它的「范围」页签（状态行在折叠按钮里，不能再放按钮） */}
      {agents.length > 0 && (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {agents.map((a) => (
            <li key={a.id}>
              <Button variant="secondary" size="sm" onClick={() => go({ name: "agent", agentId: a.id, tab: "scope" })} data-ontology-scoped-agent>
                <AgentAvatar name={a.name} size="2xs" />
                <span data-user-content>{a.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </ManageRow>
  );
}

/** 版本：最近一版写在现状里，点开看最近三版，右边「版本历史」 */
function VersionsRow({ versions, onVersions }: { versions: VersionEntry[] | null; onVersions: () => void }) {
  const last = versions?.[0];
  return (
    <ManageRow
      title={t("版本")}
      status={!versions ? null : last ? <span title={formatFullTime(last.publishedAt)}>{t("当前 v{v} · {time}发布", { v: last.v, time: formatListTime(last.publishedAt) })}</span> : t("还没有发布过。")}
      data-ontology-versions
      actions={
        versions && versions.length > 0 ? (
          <Button variant="link" size="sm" onClick={onVersions}>
            {t("版本历史")}
          </Button>
        ) : undefined
      }
    >
      {versions && versions.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {versions.slice(0, 3).map((x) => (
            <li key={x.v} className="text-ui text-ink-2">
              <span className="font-mono font-semibold text-ink">v{x.v}</span>
              {" · "}
              <span title={formatFullTime(x.publishedAt)}>{formatListTime(x.publishedAt)}</span>
              {" · "}
              {VERSION_KIND_LABEL[x.kind]}
              {" · "}
              {COUNT.changes(x.changes)}
            </li>
          ))}
        </ul>
      )}
    </ManageRow>
  );
}
