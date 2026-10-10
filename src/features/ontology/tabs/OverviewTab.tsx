import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, FileJson, Network, Settings2, Sparkles } from "lucide-react";
import { go } from "@/app/useRoute";
import type { OntologyTab } from "@/app/routes";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { formatFullTime, formatListTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import type { ChangeOp, OntologyDef } from "../../../../shared/ontology/types.ts";
import { BusinessSummary } from "../BusinessSummary";
import { useBenchmarkQuestions } from "../benchmark";
import { sourceName } from "../readable";
import { loadVersions } from "../api";
import { DraftDiff } from "../DraftDiff";
import { DataAccessSection, NextStepsCard } from "../DataAccessSection";
import { COUNT, VERSION_KIND_LABEL, detailStatus, publishBlockedReason } from "../model";
import { SectionHead } from "../parts";
import { settingFields } from "../settingsModel";
import { ONTOLOGY_TAB_SOURCE } from "../tabs";
import type { OntologyDetail, VersionEntry } from "../types";

/**
 * 概览页签（设计 §5.1 第 1 条）：计数（点了去对应页签）、未发布的修改（草稿差异 + 发布）、共享核心（场景页）、
 * 设置（时区、币种、来源参数缺几项，计划 M1-12）、绑定的 Agent、最近版本。还是空的时只有一个主按钮：核心「用营销起步模板开始」，场景「导入定义」。
 */
export function OverviewTab({
  detail,
  core: coreDef,
  changes,
  onTab,
  onStart,
  onImport,
  onVersions,
  onSettings,
  onPublish,
  onImportData,
  pending,
}: {
  detail: OntologyDetail;
  /** 场景页：共享核心的已发布定义（摘要里引用的核心类型） */
  core: OntologyDef | null;
  changes: ChangeOp[];
  onTab: (tab: OntologyTab) => void;
  onStart: () => void;
  onImport: () => void;
  onVersions: () => void;
  /** 打开本体设置（场景页去共享核心的设置） */
  onSettings: () => void;
  /** 打开发布检查（起步后的「下一步」） */
  onPublish?: () => void;
  /** 上传文件导入（数据接入清单里团队维护的类型还没有数据时） */
  onImportData?: (type: string) => void;
  /** 「待处理」（本体变更清单，计划 M2-5）：放在「未发布的修改」下面 */
  pending?: ReactNode;
}) {
  const status = detailStatus(detail);
  const core = detail.data.layer === "core";
  const ref = core ? "core" : detail.id;
  const [versions, setVersions] = useState<VersionEntry[] | null>(null);
  useEffect(() => {
    loadVersions(ref).then(setVersions, () => setVersions([]));
  }, [ref, detail.data.v]);
  /** 能回答的基准问题：「可以问的问题」优先列它们（计划 M2-6） */
  const benchmarks = useBenchmarkQuestions(ref, detail.data.v > 0);

  if (status.key === "empty")
    return (
      <EmptyState
        className="flex-none"
        icon={Network}
        title={core ? t("共享核心还是空的") : t("这个场景还是空的")}
        description={
          <>
            {core
              ? t("共享核心放跨场景共用的对象类型、指标和来源。从模板开始最快：选好平台，对象类型、关系和指标都预先放好。")
              : t("导入一份场景定义：引用共享核心的类型，加上这个场景自己的对象、指标和动作。")}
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
              <Button onClick={onImport}>
                <FileJson />
                {t("导入定义")}
              </Button>
            )
          ) : undefined
        }
      />
    );

  const blocked = publishBlockedReason(detail);
  const stats: { tab: OntologyTab; n: number }[] = [
    { tab: "types", n: detail.counts.types },
    { tab: "links", n: detail.counts.links },
    { tab: "metrics", n: detail.counts.metrics },
    { tab: "actions", n: detail.counts.actions },
    { tab: "objects", n: detail.counts.objects },
  ];
  return (
    <div className="flex flex-col gap-6">
      {core && status.key === "draft" && detail.canEdit && <NextStepsCard canPublish={detail.canPublish && !!onPublish} onPublish={() => onPublish?.()} />}
      <BusinessSummary def={detail.data.published ?? detail.data.draft} core={coreDef} agents={detail.boundAgents} published={detail.data.v > 0} benchmarks={benchmarks} />
      <ul aria-label={t("计数")} className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map((s) => (
          <li key={s.tab}>
            <button
              type="button"
              onClick={() => onTab(s.tab)}
              className="flex w-full flex-col items-start gap-0.5 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
            >
              <span className="text-title-sm font-semibold tabular-nums text-ink">{s.n}</span>
              <span className="text-caption text-ink-3">{t(ONTOLOGY_TAB_SOURCE[s.tab])}</span>
            </button>
          </li>
        ))}
      </ul>

      {core && detail.canEdit && <DataAccessSection def={detail.data.draft} onTemplate={onStart} onUpload={onImportData} refreshKey={`${detail.data.draftHash}:${detail.data.v}`} />}

      {(status.key === "draft" || status.key === "dirty") && (
        <section data-ontology-unpublished className="flex flex-col gap-3 rounded-lg border border-warn-border bg-surface p-4">
          <SectionHead
            title={status.key === "draft" ? t("还没发布") : t("未发布的修改")}
            description={status.key === "draft" ? t("检查下面的内容；发布后，绑定它的 Agent 才会用这套定义回答。") : t("和当前生效的 v{v} 相比，发布后生效。", { v: detail.data.v })}
          />
          <DraftDiff changes={changes} def={detail.data.draft} before={detail.data.published} />
          {!detail.canPublish && blocked && <p className="m-0 text-caption text-ink-3">{blocked}</p>}
        </section>
      )}

      {pending}

      {!core && (
        <section className="flex flex-col gap-2">
          <SectionHead title={t("共享核心")} />
          <p className="m-0 flex flex-wrap items-center gap-x-2 text-ui text-ink-2">
            {detail.core && detail.core.v > 0
              ? t("引用共享核心 v{v}：场景总是用核心最新的已发布版本。", { v: detail.core.v })
              : t("共享核心还没有发布：先发布核心，场景才能引用它的类型。")}
            <Button variant="link" size="sm" onClick={() => go({ name: "ontologyCore" })}>
              {t("打开共享核心")}
            </Button>
          </p>
        </section>
      )}

      <SettingsSummary detail={detail} onSettings={onSettings} />

      <section className="flex flex-col gap-2">
        <SectionHead title={t("绑定的 Agent")} />
        {detail.boundAgents.length ? (
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {detail.boundAgents.map((a) => (
              <li key={a.id}>
                <Button variant="secondary" size="sm" data-user-content onClick={() => go({ name: "agent", agentId: a.id })}>
                  {a.name}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有 Agent 绑定它。在 Agent 编辑页的能力里绑定本体后，Agent 用这里的口径回答。")}</p>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <SectionHead
          title={t("最近版本")}
          actions={
            versions && versions.length > 0 ? (
              <Button variant="link" size="sm" onClick={onVersions}>
                {t("版本历史")}
              </Button>
            ) : undefined
          }
        />
        {!versions ? null : !versions.length ? (
          <p className="m-0 text-ui text-ink-3">{t("还没有发布过。")}</p>
        ) : (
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
      </section>
    </div>
  );
}

/** 「设置」一节：共享核心写时区、币种、来源参数缺几项 + 「编辑设置」；场景说明用共享核心的设置 */
function SettingsSummary({ detail, onSettings }: { detail: OntologyDetail; onSettings: () => void }) {
  const core = detail.data.layer === "core";
  const s = detail.data.settings;
  const fields = core ? settingFields([detail.data.draft, detail.data.published], s?.values ?? {}) : [];
  const required = fields.filter((f) => f.required);
  const missing = required.filter((f) => f.missing);
  const platformOf = (slug: string) => sourceName(detail.data.draft.types.flatMap((x) => x.sources ?? []).find((x) => x.integration === slug) ?? { integration: slug });
  return (
    <section className="flex flex-col gap-2" data-ontology-settings-summary>
      <SectionHead
        title={t("设置")}
        actions={
          <Button variant="secondary" size="sm" onClick={onSettings} data-ontology-settings-open>
            <Settings2 />
            {!core ? t("打开共享核心的设置") : detail.canEdit ? (missing.length ? t("去填写") : t("编辑设置")) : t("查看设置")}
          </Button>
        }
      />
      {core ? (
        <>
          <p className="m-0 text-ui text-ink-2">
            {t("时区 {tz} · 币种 {currency}", { tz: s?.timezone || "UTC", currency: s?.currency || "USD" })}
            {required.length > 0 && <> · {t("来源参数 {n} 项", { n: required.length })}</>}
          </p>
          {missing.length > 0 && (
            <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t("还有 {n} 项来源参数没填，{platforms} 的数据现在查不到。", { n: missing.length, platforms: joinList([...new Set(missing.flatMap((f) => f.uses.map((u) => platformOf(u.integration))))]) })}
              </span>
            </p>
          )}
          <p className="m-0 text-caption text-ink-3">{t("设置保存后立即生效，不用重新发布。")}</p>
        </>
      ) : (
        <p className="m-0 text-ui text-ink-3">{t("场景用共享核心的时区、币种和来源参数。")}</p>
      )}
    </section>
  );
}
