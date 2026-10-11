import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { locale, t } from "@/lib/i18n";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import { loadViolations, openOntologyAssistant } from "../api";
import { SEVERITY_LABEL, countOf, type DiffMarks } from "../model";
import { MarkPill, SectionHead, TechDetails } from "../parts";
import { constraintConsequence, constraintFixPrefill, constraintText, legacyGuidanceFixPrefill } from "../readable";
import { Say } from "../parts";
import type { ConstraintViolations } from "../types";
import { msg } from "../../../../shared/i18n/index.ts";
import { guidanceSentence } from "../../../../shared/ontology/guidance-sentence.ts";
import { isMetricReuse } from "../../../../shared/ontology/types.ts";

const violatorCount = (n: number) => countOf(n, msg("1 条数据不符合"), msg("{n} 条数据不符合"));

/**
 * 约束页签（设计 §5.1 第 4 条）：分「约束」与「说明」两组。约束行：作用对象、一句话（违反时给用户看的话）、表达式（等宽）、
 * 严重程度（拒绝 / 提醒）、当前违反数（按已发布定义对已存实例全量检查；点开看是哪些实例，计划 M1-10）。
 * 说明是写给 Agent 的口径提示（例如「日本市场金额是 JPY，不换算」），不做检查。
 * 写法不完整的约束（旧形状、缺 on / check / severity / message）不崩：写「这条约束写法不完整：缺少…」，能编辑的人可以交给构建助手修正。
 * 服务端读取时会先补全旧约束（shared/ontology/upgrade.ts），补不全的转成标了 legacy 的说明：说明组里标「旧写法，待处理」，同样给修正入口；
 * 这里的降级显示兜底没经过补全的定义（例如直接传进来的草稿）。约束写了标题（title）时句子用标题，翻出来的规则写在下面。
 */
export function ConstraintsTab({
  def,
  core,
  marks,
  typeTitle,
  ontologyRef,
  ontologyName,
  canEdit,
  published,
  onOpenObject,
}: {
  def: OntologyDef;
  /** 场景页：共享核心的已发布定义（约束作用在核心类型上时取标题、关系） */
  core: OntologyDef | null;
  marks: DiffMarks;
  typeTitle: (name: string) => string;
  ontologyRef: string;
  /** 本体名（交给构建助手修正时写进预填） */
  ontologyName: string;
  /** 能编辑：写法不完整的约束给「交给构建助手修正」 */
  canEdit: boolean;
  /** 发布过（违反数按已发布定义算） */
  published: boolean;
  onOpenObject: (type: string, oid: string) => void;
}) {
  const [counts, setCounts] = useState<Map<string, ConstraintViolations> | null>(null);
  const metricTitle = (name: string) => {
    const m = [...def.metrics, ...(core?.metrics ?? [])].find((x) => !isMetricReuse(x) && x.name === name);
    return m && !isMetricReuse(m) ? m.title || name : name;
  };
  const [open, setOpen] = useState<{
    c: ConstraintViolations;
    message: string;
  } | null>(null);
  useEffect(() => {
    if (!published || !def.constraints.length) return;
    loadViolations(ontologyRef).then(
      (r) => setCounts(new Map(r.constraints.map((c) => [c.name, c]))),
      () => setCounts(new Map()),
    );
  }, [ontologyRef, published, def.constraints.length]);
  if (!def.constraints.length && !def.guidance.length)
    return (
      <EmptyState
        className="flex-none"
        icon={ShieldCheck}
        title={t("还没有约束和说明")}
        description={t("约束在写入实例时检查，例如「结束日期不能早于开始日期」；说明告诉 Agent 怎么理解数据，例如「日本市场的金额是 JPY，不换算」。")}
      />
    );
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <SectionHead title={t("约束")} description={t("保存数据时要满足的规定。")} />
        {def.constraints.length ? (
          <ul aria-label={t("约束")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {def.constraints.map((c, i) => {
              const x = constraintText(c, def, core);
              const problem = x.problem;
              return (
                <li key={c.name || `#${i}`} data-ontology-constraint={c.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
                  <span className="flex flex-wrap items-center gap-2">
                    <span data-user-content data-ontology-constraint-sentence className="min-w-0 text-ui font-medium text-ink">
                      {x.sentence}
                    </span>
                    {problem ? (
                      <StatusPill tone="warn" icon={null}>
                        {t("写法不完整")}
                      </StatusPill>
                    ) : (
                      <StatusPill tone={c.severity === "error" ? "err" : "warn"} icon={null}>
                        {SEVERITY_LABEL[c.severity]}
                      </StatusPill>
                    )}
                    <MarkPill mark={marks.constraints.get(c.name)} />
                  </span>
                  {problem ? (
                    // 写法不完整：写清缺什么；服务端也查不了它，不显示违反数
                    <div role="note" data-ontology-constraint-problem={c.name} className="flex flex-col items-start gap-1.5">
                      <span className="text-caption text-warn-fg">{problem.text}</span>
                      <span className="text-caption text-ink-3">{t("这条约束现在不会检查数据。")}</span>
                      {canEdit && (
                        <Button size="sm" variant="secondary" onClick={() => void openOntologyAssistant(() => {}, constraintFixPrefill(ontologyName, ontologyRef, c))} data-ontology-constraint-fix={c.name}>
                          <Sparkles />
                          {t("交给构建助手修正")}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <>
                      <Say p={constraintConsequence(c, x.sentence)} className="text-caption text-ink-2" />
                      {x.rule && x.rule !== x.sentence && (
                        <span data-user-content data-ontology-constraint-rule className="text-caption text-ink-2">
                          {x.rule}
                        </span>
                      )}
                      {c.description && c.description.trim() !== x.sentence && (
                        <span data-user-content className="text-caption text-ink-3">
                          {c.description}
                        </span>
                      )}
                      <ViolationLine v={counts?.get(c.name)} loading={published && counts === null} published={published} onOpen={(v) => setOpen({ c: v, message: x.sentence })} />
                    </>
                  )}
                  <TechDetails
                    rows={[
                      { label: t("作用于"), value: c.on ? <span data-user-content>{typeTitle(c.on)}</span> : null },
                      { label: t("标识"), value: c.name },
                      { label: t("表达式"), value: typeof c.check === "string" ? c.check : null },
                      {
                        label: t("原始写法"),
                        value: problem ? (
                          <code data-user-content className="font-mono break-all whitespace-pre-wrap">
                            {JSON.stringify(c)}
                          </code>
                        ) : null,
                      },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有约束。")}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <SectionHead title={t("说明")} description={t("写给 Agent 的口径提示，回答时照着理解数据，不做检查。")} />
        {def.guidance.length ? (
          <ul aria-label={t("说明")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
            {def.guidance.map((g) => (
              <li key={g.name} data-ontology-guidance={g.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span data-user-content className="min-w-0 text-ui text-ink">
                    {g.text}
                  </span>
                  {g.legacy && (
                    <StatusPill tone="warn" icon={null}>
                      {t("旧写法，待处理")}
                    </StatusPill>
                  )}
                  <MarkPill mark={marks.guidance.get(g.name)} />
                </span>
                {g.legacy && (
                  // 读取时补不全的旧约束：先当说明保留（发布检查提示待处理，不挡发布），能编辑的人交给构建助手改成度量筛选 / 普通说明 / 删掉
                  <div role="note" data-ontology-guidance-legacy={g.name} className="flex flex-col items-start gap-1.5">
                    <span className="text-caption text-warn-fg">{t("从旧写法的约束转来，先当说明保留：现在不会检查数据，也不会把数据排除在统计外。")}</span>
                    {canEdit && (
                      <Button size="sm" variant="secondary" onClick={() => void openOntologyAssistant(() => {}, legacyGuidanceFixPrefill(ontologyName, ontologyRef, g))} data-ontology-guidance-fix={g.name}>
                        <Sparkles />
                        {t("交给构建助手修正")}
                      </Button>
                    )}
                  </div>
                )}
                <Say p={guidanceSentence(g, { type: typeTitle, metric: metricTitle }, locale())} className="text-caption text-ink-3" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有说明。")}</p>
        )}
      </section>
      {open && (
        <Drawer
          open
          onClose={() => setOpen(null)}
          eyebrow={t("不符合这条规定的数据")}
          title={<span data-user-content>{open.message}</span>}
          description={t("按已发布的定义检查现有数据的结果；改正后会自动从这里消失。")}
          footer={
            <Button variant="secondary" onClick={() => setOpen(null)}>
              {t("关闭")}
            </Button>
          }
        >
          <div className="flex flex-col gap-2" data-ontology-violators={open.c.name}>
            <p className="m-0 text-ui text-ink-2">{violatorCount(open.c.count ?? 0)}</p>
            <ul className="m-0 flex list-none flex-col p-0">
              {open.c.items.map((it) => (
                <li key={it.oid} className="border-b border-divider py-1.5 last:border-b-0">
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0"
                    onClick={() => {
                      setOpen(null);
                      onOpenObject(open.c.on, it.oid);
                    }}
                  >
                    <span data-user-content>{it.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
            {(open.c.count ?? 0) > open.c.items.length && <p className="m-0 text-caption text-ink-3">{t("只列出前 {n} 个。", { n: open.c.items.length })}</p>}
          </div>
        </Drawer>
      )}
    </div>
  );
}

/** 一条约束的违反数：0 写「没有违反」；有违反的可点开；来源类型不做全量检查；没发布写「发布后检查」 */
function ViolationLine({ v, loading, published, onOpen }: { v: ConstraintViolations | undefined; loading: boolean; published: boolean; onOpen: (v: ConstraintViolations) => void }) {
  if (loading) return null;
  if (!published || !v) return <span className="text-caption text-ink-3">{t("发布后检查现有数据符不符合。")}</span>;
  if (v.count === null) return <span className="text-caption text-ink-3">{t("这类数据在平台里，Kumi 不检查。")}</span>;
  if (v.count === 0)
    return (
      <span className="flex items-center gap-1.5 text-caption text-ok-fg" data-ontology-violations="0">
        <ShieldCheck className="size-3.5" aria-hidden />
        {t("现有数据都符合")}
      </span>
    );
  return (
    <Button variant="link" size="sm" className="h-auto self-start p-0 text-warn-fg" onClick={() => onOpen(v)} data-ontology-violations={v.count}>
      <ShieldAlert className="size-3.5" aria-hidden />
      {violatorCount(v.count)}
    </Button>
  );
}
