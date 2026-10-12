import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Plus, X } from "lucide-react";
import { KIND_ICON } from "@/features/assets/assetIcon";
import { readOnlyGuard } from "@/components/readOnly";
import { StatusPill } from "@/components/StatusPill";
import { ChoiceList } from "@/components/ChoiceList";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { go } from "@/app/useRoute";
import { loadOntology } from "@/features/ontology/api";
import { t } from "@/lib/i18n";
import { FIELD_LABEL, LIMITS, danglingOntologyIds } from "../model";
import { fieldDomId } from "../sections";
import { actionOptionsOf, bindingOf, layerLabel, ontologyLimitReason, ontologyOptions, orphanActions, toggleAction, toggleOntology, versionLabel, type ActionOption } from "../ontologyBinding";
import { Group } from "./FormField";
import type { SectionProps } from "./useAgentForm";

const OntologyIcon = KIND_ICON.ontology;

/**
 * 能力页签的「本体」一节（设计 2026-10-10-ontology §4.1、计划 D.2）：绑定公共本体或场景（「资产只通过 @ 给 Agent」的唯一例外），
 * 再勾 Agent 可以执行的动作（默认一个都不选）。没有已发布的本体时说明并给「去本体」。
 */
export function OntologySection({ form, readOnly, data }: SectionProps) {
  const binding = bindingOf(form.draft);
  const options = useMemo(() => ontologyOptions(data.resources), [data.resources]);
  const byId = new Map(options.map((o) => [o.id, o]));
  const bound = binding.ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const dangling = danglingOntologyIds(form.draft, data.resources).length;
  const [picking, setPicking] = useState(false);
  const [actions, setActions] = useState<ActionOption[] | null>(null);
  const guard = readOnlyGuard(readOnly);
  const set = (next: typeof binding) => form.set("ontology", next);
  const actionsOf = (id: string) => (actions ?? []).filter((a) => a.ontologyId === id).map((a) => a.name);

  // 绑定的本体里已发布的动作（读详情；本体页改了定义、再回来时重新读）
  const key = bound.map((o) => `${o.id}@${o.v}`).join(",");
  useEffect(() => {
    let live = true;
    if (!bound.length) {
      setActions([]);
      return;
    }
    setActions(null);
    Promise.all(bound.map((o) => loadOntology(o.id).then((d) => actionOptionsOf({ id: o.id, name: o.name, data: d.data })).catch(() => [] as ActionOption[]))).then((lists) => {
      if (live) setActions(lists.flat());
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const orphans = actions ? orphanActions(binding, actions) : [];
  const published = options.some((o) => o.v > 0);

  return (
    <Group
      id="ontology"
      title={FIELD_LABEL.ontology}
      description={t("Agent 用本体里的对象、关系和指标口径回答问题。绑定场景时，它引用的公共本体类型一起带上。")}
      aside={
        !readOnly &&
        options.length > 0 && (
          <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setPicking(true)}>
            <Plus />
            {t("选择本体")}
          </Button>
        )
      }
    >
      <div id={fieldDomId("ontology")} tabIndex={-1} className="flex flex-col gap-3 outline-none">
        {form.shown.ontology && <p className="m-0 text-caption text-err-fg">{form.shown.ontology}</p>}
        {bound.length === 0 ? (
          <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
            {published ? t("还没有绑定本体。") : t("还没有已发布的本体。")}
            <Button variant="link" size="sm" onClick={() => go({ name: "ontology" })}>
              {t("去本体")}
              <ArrowUpRight />
            </Button>
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col rounded-lg border border-border-soft bg-surface p-0 px-3" data-ontology-list>
            {bound.map((o) => (
              <li key={o.id} className="flex items-start gap-3 border-b border-divider py-2.5 last:border-0">
                <OntologyIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="min-w-0 truncate text-ui font-medium text-ink" title={o.name}>
                      {o.name}
                    </span>
                    <StatusPill tone="neutral" icon={null}>
                      {layerLabel(o.layer)}
                    </StatusPill>
                    <StatusPill tone={o.v > 0 ? "neutral" : "warn"} icon={null} className={o.v > 0 ? "font-mono" : undefined}>
                      {versionLabel(o)}
                    </StatusPill>
                  </span>
                  {o.description && <span className="line-clamp-2 text-caption text-ink-3">{o.description}</span>}
                  {o.v === 0 && <span className="block text-caption text-warn-fg">{t("还没有发布，发布后 Agent 才能用它。")}</span>}
                </span>
                {!readOnly && (
                  <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: o.name })} onClick={() => set(toggleOntology(binding, o.id, actionsOf))}>
                    <X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {dangling > 0 && <p className="m-0 text-caption text-warn-fg">{dangling === 1 ? t("配置里还有 1 个已删除的本体，保存时会自动移除。") : t("配置里还有 {n} 个已删除的本体，保存时会自动移除。", { n: dangling })}</p>}
        {bound.length > 0 && (
          <div className="flex flex-col gap-1.5" data-ontology-actions>
            <h3 className="m-0 text-ui font-semibold text-ink">{t("可以执行的动作")}</h3>
            <p className="m-0 text-caption text-ink-3">{t("默认不选：Agent 只查数、算指标。选上的动作每次执行前都要你确认。")}</p>
            {actions === null ? (
              <p className="m-0 text-caption text-ink-3">{t("加载中…")}</p>
            ) : actions.length === 0 && orphans.length === 0 ? (
              <p className="m-0 text-caption text-ink-3">{t("绑定的本体里还没有动作。")}</p>
            ) : (
              <ChoiceList
                label={t("可以执行的动作")}
                aside={<span className="text-micro text-ink-3">{t("最多 {n} 个", { n: LIMITS.ontologyActions })}</span>}
                checkboxProps={guard}
                onToggle={(name) => set(toggleAction(binding, name))}
                items={[
                  ...actions.map((a) => ({
                    id: a.name,
                    label: a.title,
                    searchText: `${a.name} ${a.description ?? ""}`,
                    checked: binding.actions.includes(a.name),
                    tags: (
                      <StatusPill tone="neutral" icon={null} className="font-mono">
                        {a.name}
                      </StatusPill>
                    ),
                    description: [a.ontologyName, a.description].filter(Boolean).join(" · "),
                    hint: a.approval ? <span className="mt-1 block text-caption text-ink-3">{t("必须确认：{note}", { note: a.approval })}</span> : undefined,
                  })),
                  // 本体里已经没有的动作（定义改了）：列出来好取消
                  ...orphans.map((name) => ({ id: name, label: name, checked: true, hint: <span className="mt-1 block text-caption text-warn-fg">{t("绑定的本体里已经没有这个动作，运行时不提供")}</span> })),
                ]}
              />
            )}
          </div>
        )}
      </div>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>{t("选择本体")}</DialogTitle>
            <DialogDescription>{t("绑定公共本体可以看到全部公共类型；绑定场景只看到场景和它引用的公共类型。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ChoiceList
              label={t("选择本体")}
              aside={<span className="text-micro text-ink-3">{t("最多 {n} 个", { n: LIMITS.ontologyIds })}</span>}
              checkboxProps={guard}
              onToggle={(id) => set(toggleOntology(binding, id, actionsOf))}
              items={options.map((o) => {
                const reason = readOnly ? null : ontologyLimitReason(binding, o.id);
                return {
                  id: o.id,
                  label: o.name,
                  searchText: `${o.slug} ${o.description}`,
                  checked: binding.ids.includes(o.id),
                  disabled: !!reason,
                  tooltip: reason ?? undefined,
                  leading: <OntologyIcon aria-hidden className="size-4 shrink-0 text-ink-3" />,
                  tags: (
                    <>
                      <StatusPill tone="neutral" icon={null}>
                        {layerLabel(o.layer)}
                      </StatusPill>
                      <StatusPill tone={o.v > 0 ? "neutral" : "warn"} icon={null}>
                        {versionLabel(o)}
                      </StatusPill>
                    </>
                  ),
                  description: o.description || undefined,
                  hint: o.v === 0 ? <span className="mt-1 block text-caption text-warn-fg">{t("还没有发布，发布后 Agent 才能用它。")}</span> : undefined,
                };
              })}
            />
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setPicking(false)}>{t("完成")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Group>
  );
}
