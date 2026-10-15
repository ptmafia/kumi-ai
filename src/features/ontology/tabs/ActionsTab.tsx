import { Zap } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { locale, t } from "@/lib/i18n";
import { approvalSentence, automatableSentence, integrationActionSentence, preconditionSentence, reviewSentence, reviewerLabel } from "../../../../shared/ontology/action-readable.ts";
import type { OntologyDef } from "../../../../shared/ontology/types.ts";
import type { Person } from "../types";
import { ACTION_OP_LABEL, type DiffMarks } from "../model";
import { MarkPill, TechDetails } from "../parts";

/**
 * 动作页签（设计 §5.1 第 6 条）：名称、作用对象、做什么（新建 / 修改 / 关联…）、内部动作、前置条件、强制确认的条件。
 * 内部动作改 Kumi 里团队维护的对象；集成动作（P1 N3）经集成改广告平台的设置，每次都先问人。
 * 前置条件、强制确认、先请别人评审（P1 N4）、会改哪个平台、能不能在自动规则里自动执行都写成句子（shared/ontology/action-readable.ts）；表达式只在技术细节里。
 */
/**
 * 评审人写的是成员（id / 邮箱 / 名字）时显示成员名（界面扫描 I5：以前直接显示 usr_… 内部 id）。
 * 查不到的：id 不给人看——成员列表取到了还对不上写「已不在工作空间的成员」，没取到写「一位成员」；邮箱、名字原样。
 */
export function reviewerNames(people: readonly Pick<Person, "id" | "name" | "email">[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of people) {
    const name = p.name || p.email;
    m.set(p.id, name);
    if (p.email) m.set(p.email, name).set(p.email.toLowerCase(), name);
  }
  return m;
}
export const reviewerDisplay = (ref: string, names: ReadonlyMap<string, string>, lang: ReturnType<typeof locale>): string => {
  const label = reviewerLabel(ref, lang, names);
  if (label !== ref || !/^usr_[A-Za-z0-9]+$/.test(ref)) return label;
  // 成员列表还没取到（或取不到）时只说「一位成员」，取到了还对不上才是已经离开
  return names.size ? t("已不在工作空间的成员") : t("一位成员");
};

export function ActionsTab({ def, marks, typeTitle, core = null, people = [] }: { def: OntologyDef; marks: DiffMarks; typeTitle: (name: string) => string; core?: OntologyDef | null; people?: readonly Person[] }) {
  const lang = locale();
  const names = reviewerNames(people);
  /** 动作作用的类型的属性（句子里用标题）：本单元或公共本体里按名字找 */
  const propsOf = (on: string | undefined) => (on ? (def.types.find((x) => x.name === on || x.name.endsWith(`.${on}`)) ?? core?.types.find((x) => x.name === on))?.properties ?? [] : []);
  if (!def.actions.length)
    return <EmptyState className="flex-none" icon={Zap} title={t("还没有动作")} description={t("动作让 Kumi 能改团队维护的对象，例如新建营销活动、把广告活动关联进来；改之前检查验证规则。")} />;
  return (
    <ul aria-label={t("tab::动作")} className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0">
      {def.actions.map((a) => (
        <li key={a.name} data-ontology-action={a.name} className="flex flex-col gap-1 border-b border-divider px-4 py-3 last:border-b-0">
          <span className="flex flex-wrap items-center gap-2">
            <span data-user-content className="min-w-0 text-ui font-medium text-ink">
              {a.title || a.name}
            </span>
            <StatusPill tone="neutral" icon={null}>
              {ACTION_OP_LABEL[a.op] ?? a.op}
            </StatusPill>
            {a.kind === "integration" ? (
              <StatusPill tone="info" icon={null} title={t("经集成改广告平台里的设置，每次都先请你确认")}>
                {t("集成动作")}
              </StatusPill>
            ) : (
              <StatusPill tone="neutral" icon={null} title={t("改 Kumi 里团队维护的对象，不调用外部系统")}>
                {t("内部动作")}
              </StatusPill>
            )}
            <MarkPill mark={marks.actions.get(a.name)} />
          </span>
          {a.on && (
            <span className="text-caption text-ink-3">
              {t("作用于")} <span data-user-content>{typeTitle(a.on)}</span>
            </span>
          )}
          {a.description && (
            <span data-user-content className="text-caption text-ink-2">
              {a.description}
            </span>
          )}
          {a.kind === "integration" && a.integration?.length ? (
            <span className="text-caption text-ink-2" data-ontology-action-sentence="integration">
              {integrationActionSentence(a.integration.map((b) => b.standard), lang)}
            </span>
          ) : null}
          {(a.preconditions ?? []).map((c) => {
            const s = preconditionSentence(c, propsOf(a.on), lang);
            return s ? (
              <span key={c} className="text-caption text-ink-3" data-ontology-action-sentence="precondition">
                {s}
              </span>
            ) : null;
          })}
          {a.approval && (
            <span className="text-caption text-ink-3" data-ontology-action-sentence="approval">
              {approvalSentence(a.approval.note, lang)}
            </span>
          )}
          {a.review && (
            <span className="text-caption text-ink-3" data-ontology-action-sentence="review">
              {reviewSentence(a.review.note, a.review.reviewers.map((r) => reviewerDisplay(r, names, lang)), lang)}
            </span>
          )}
          {a.automatable && (
            <span className="text-caption text-ink-3" data-ontology-action-sentence="automatable">
              {automatableSentence(lang)}
            </span>
          )}
          <TechDetails
            rows={[
              { label: t("标识"), value: a.name },
              { label: t("前置条件"), value: (a.preconditions ?? []).join(" ; ") },
              { label: t("先确认的条件"), value: a.approval?.when ?? "" },
              { label: t("先评审的条件"), value: a.review?.when ?? "" },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}
