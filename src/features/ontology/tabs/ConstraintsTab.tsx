import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, Sparkles } from "lucide-react";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { locale, t } from "@/lib/i18n";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import { buildOntology, loadViolations } from "../api";
import { SEVERITY_LABEL, countOf, type DiffMarks } from "../model";
import { MarkPill, SectionHead, TechDetails } from "../parts";
import { constraintConsequence, constraintFixPrefill, constraintText, legacyGuidanceFixPrefill } from "../readable";
import { Say } from "../parts";
import type { ConstraintViolations } from "../types";
import { msg } from "../../../../shared/i18n/index.ts";
import { guidanceSentence } from "../../../../shared/ontology/guidance-sentence.ts";
import { isMetricReuse } from "../../../../shared/ontology/types.ts";
import { unbackedExclusionClaim } from "../../../../shared/ontology/constraint-claims.ts";

const violatorCount = (n: number) => countOf(n, msg("1 条数据不符合"), msg("{n} 条数据不符合"));

/**
 * 验证规则页签（设计 §5.1 第 4 条）：分「验证规则」与「说明」两组。验证规则行：作用对象、一句话（违反时给用户看的话）、表达式（等宽）、
 * 严重程度（拒绝 / 提醒）、当前违反数（按已发布定义对已存对象全量检查；点开看是哪些对象，计划 M1-10）。
 * 说明是写给 Agent 的口径提示（例如「日本市场金额是 JPY，不换算」），不做检查。
 * 写法不完整的验证规则（旧形状、缺 on / check / severity / message）不崩：写「这条验证规则写法不完整：缺少…」，能编辑的人可以交给 Kumi 修正。
 * 服务端读取时会先补全旧验证规则（shared/ontology/upgrade.ts），补不全的转成标了 legacy 的说明：说明组里标「旧写法，待处理」，同样给修正入口；
 * 这里的降级显示兜底没经过补全的定义（例如直接传进来的草稿）。验证规则写了标题（title）时句子用标题，翻出来的规则写在下面。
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
  /** 场景页：公共本体的已发布定义（验证规则作用在公共类型上时取标题、关系） */
  core: OntologyDef | null;
  marks: DiffMarks;
  typeTitle: (name: string) => string;
  ontologyRef: string;
  /** 本体名（交给 Kumi 修正时写进预填） */
  ontologyName: string;
  /** 能编辑：写法不完整的验证规则给「交给 Kumi 修正」 */
  canEdit: boolean;
  /** 发布过（违反数按已发布定义算） */
  published: boolean;
  onOpenObject: (type: string, oid: string) => void;
}) {
  const [counts, setCounts] = useState<Map<string, ConstraintViolations> | null>(null);
  /** 交给 Kumi 修正：打开 Kumi 的本体搭建，预填要改的那条 */
  const fixWithKumi = (prefill: string) => buildOntology(prefill, { id: ontologyRef, name: ontologyName, layer: ontologyRef === "core" ? "core" : "scenario" });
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
        title={t("还没有验证规则和 AI 指令")}
        description={t("验证规则在写入对象时检查，例如「结束日期不能早于开始日期」；AI 指令告诉 Kumi 怎么理解数据，例如「日本市场的金额是 JPY，不换算」。")}
      />
    );
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <SectionHead title={t("验证规则")} description={t("录入或导入数据时检查是否合规；可以设成拦下或只提醒。不会把数据排除出统计。")} />
        {def.constraints.length ? (
          <ul aria-label={t("验证规则")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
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
                      <span className="text-caption text-ink-3">{t("这条验证规则现在不会检查数据。")}</span>
                      {canEdit && (
                        <Button size="sm" variant="secondary" onClick={() => fixWithKumi(constraintFixPrefill(ontologyName, ontologyRef, c))} data-ontology-constraint-fix={c.name}>
                          <Sparkles />
                          {t("交给 Kumi 修正")}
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
                      {unbackedExclusionClaim(c, def, core) && (
                        // 标了「不算进统计」（excludeFromStats），度量却没有筛选（走查 12 N15；审计 #41）：写清实际行为，和上面的页签说明一致
                        <div role="note" data-ontology-constraint-claim={c.name} className="flex flex-col items-start gap-1.5">
                          <span className="text-caption text-warn-fg">{t("这条规则标了「不算进统计」，但验证规则只在录入、导入时检查：这些数据现在仍算进指标。")}</span>
                          {canEdit && (
                            <Button size="sm" variant="secondary" onClick={() => fixWithKumi(t("修正本体「{name}」（{id}）里的验证规则「{constraint}」：它标了这些数据不算进统计，但用到的度量没有筛选，数据仍算进指标。如果本意是统计时排除，给用到的度量加筛选条件，并把说明改成实际行为；如果只是录入时提醒，去掉「不算进统计」的标记，把说明和提示改成「仍算进统计」。", { name: ontologyName, id: ontologyRef, constraint: x.sentence }))} data-ontology-constraint-claim-fix={c.name}>
                              <Sparkles />
                              {t("交给 Kumi 修正")}
                            </Button>
                          )}
                        </div>
                      )}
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
          <p className="m-0 text-ui text-ink-3">{t("还没有验证规则。")}</p>
        )}
      </section>
      <section className="flex flex-col gap-2">
        <SectionHead title={t("AI 指令")} description={t("写给 Kumi 和 Agent 的提醒，用这个本体回答、问到相关的词时才用上，例如「退款单不算进销售额」。不做检查。")} />
        {def.guidance.length ? (
          <ul aria-label={t("AI 指令")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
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
                  // 读取时补不全的旧验证规则：先当 AI 指令保留（发布检查提示待处理，不挡发布），能编辑的人交给 Kumi 改成度量筛选 / 普通说明 / 删掉
                  <div role="note" data-ontology-guidance-legacy={g.name} className="flex flex-col items-start gap-1.5">
                    <span className="text-caption text-warn-fg">{t("从旧写法的验证规则转来，先当 AI 指令保留：现在不会检查数据，也不会把数据排除在统计外。")}</span>
                    {canEdit && (
                      <Button size="sm" variant="secondary" onClick={() => fixWithKumi(legacyGuidanceFixPrefill(ontologyName, ontologyRef, g))} data-ontology-guidance-fix={g.name}>
                        <Sparkles />
                        {t("交给 Kumi 修正")}
                      </Button>
                    )}
                  </div>
                )}
                <Say p={guidanceSentence(g, { type: typeTitle, metric: metricTitle }, locale())} className="text-caption text-ink-3" />
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ui text-ink-3">{t("还没有 AI 指令。")}</p>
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

/** 一条验证规则的违反数：0 写「没有违反」；有违反的可点开；来源类型不做全量检查；没发布写「发布后检查」 */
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
