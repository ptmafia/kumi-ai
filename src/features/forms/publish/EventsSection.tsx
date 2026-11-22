import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, X } from "lucide-react";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { allQuestions, defaultTargets, EVENT_NAME_PATTERN, newId, type EventRule, type EventTargets, type EventTrigger, type FormDef } from "../../../../shared/forms/form.ts";
import { opsForQuestion } from "../../../../shared/forms/lint.ts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { updateFormSettings } from "../api";
import { ConditionRow, defaultValue } from "../editor/LogicPanel";
import { Hint, Section } from "./ui";

const TRIGGERS: Array<{ value: EventTrigger; label: () => string }> = [
  { value: "view", label: () => t("表单出现在屏幕上") },
  { value: "start", label: () => t("开始作答") },
  { value: "step_complete", label: () => t("完成一步") },
  { value: "answer_match", label: () => t("某题答案满足条件") },
  { value: "submit", label: () => t("提交成功") },
  { value: "error", label: () => t("提交失败") },
  { value: "close", label: () => t("关掉弹窗") },
];
const TARGETS: Array<{ key: keyof EventTargets; label: () => string }> = [
  { key: "window", label: () => t("页面事件（CustomEvent）") },
  { key: "dataLayer", label: () => t("dataLayer（GTM 等）") },
  { key: "ptengine", label: () => t("ptengine.track（页面装了 Ptengine 时）") },
  { key: "parent", label: () => t("再往上一层页面（postMessage）") },
];

/**
 * 自定义事件（设计 §14-3）：答题过程中在你的网页上派发事件，给 GTM、分析工具或你自己的代码用。
 * 只在表单内嵌或弹窗放到你自己的网站时生效；Kumi 托管的链接页不派发。随设置保存，立即生效、不用重新发布。
 */
export function EventsSection({ record, def, canEdit, onRecord }: { record: FormRecord; def: FormDef; canEdit: boolean; onRecord: (r: FormRecord) => void }) {
  const [rules, setRules] = useState<EventRule[]>(record.settings.events);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRules(record.settings.events), [record.settings.events]);
  const dirty = JSON.stringify(rules) !== JSON.stringify(record.settings.events);
  const bad = rules.filter((r) => !EVENT_NAME_PATTERN.test(r.name) || (r.trigger === "answer_match" && !r.condition));
  const questions = allQuestions(def).map((x) => x.q);
  const set = (id: string, p: Partial<EventRule>) => setRules((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const save = async () => {
    setBusy(true);
    try {
      onRecord(await updateFormSettings(record.id, { events: rules }));
      toast.success(t("自定义事件已保存，立即生效"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section
      title={t("自定义事件")}
      description={t("答题过程中在你的网页上派发事件，给 GTM、分析工具或你自己的代码用。只在你把表单内嵌或弹窗放到自己网站时生效；Kumi 托管的链接页不派发。")}
      actions={
        canEdit && (
          <Button
            variant="secondary"
            size="sm"
            disabled={rules.length >= 50}
            onClick={() => setRules((rs) => [...rs, { id: newId("ev_"), trigger: "submit", name: "form:submit", targets: defaultTargets() }])}
          >
            <Plus />
            {t("加一个事件")}
          </Button>
        )
      }
    >
      <Hint>{t("内置事件总会派发，不用另外加：kumi_form_submit（提交成功）、kumi_form_step_complete（完成一步）。它们不带答案；kumi_ 开头的名字留给内置事件。")}</Hint>
      {rules.length === 0 && <Hint>{t("还没有自定义事件。")}</Hint>}
      {rules.map((r) => (
        <div key={r.id} className="flex min-w-0 flex-col gap-2 rounded-md border border-border-soft p-3" data-event-rule>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <div className="flex min-w-[10rem] flex-1 flex-col gap-1">
              <Label className="text-caption text-ink-2">{t("什么时候")}</Label>
              <Select
                value={r.trigger}
                disabled={!canEdit}
                onValueChange={(v) => {
                  const trigger = v as EventTrigger;
                  const q = questions[0];
                  const condition = trigger === "answer_match" && !r.condition && q ? { questionId: q.id, op: opsForQuestion(q)[0]!, value: defaultValue(q, opsForQuestion(q)[0]!, def) } : r.condition;
                  set(r.id, { trigger, ...(trigger === "step_complete" ? { stepId: r.stepId ?? "*" } : {}), ...(condition ? { condition } : {}) });
                }}
              >
                <SelectTrigger aria-label={t("什么时候")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TRIGGERS.filter((x) => x.value !== "answer_match" || questions.length > 0).map((x) => (
                    <SelectItem key={x.value} value={x.value}>
                      {x.label()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {r.trigger === "step_complete" && (
              <div className="flex min-w-[8rem] flex-col gap-1">
                <Label className="text-caption text-ink-2">{t("哪一步")}</Label>
                <Select value={r.stepId ?? "*"} disabled={!canEdit} onValueChange={(v) => set(r.id, { stepId: v })}>
                  <SelectTrigger aria-label={t("哪一步")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="*">{t("任意一步")}</SelectItem>
                    {def.steps.map((s, i) => (
                      <SelectItem key={s.id} value={s.id}>
                        {t("第 {n} 步", { n: i + 1 })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="flex min-w-[10rem] flex-1 flex-col gap-1">
              <Label className="text-caption text-ink-2">{t("事件名")}</Label>
              <Input
                className="font-mono"
                aria-label={t("事件名")}
                aria-invalid={!EVENT_NAME_PATTERN.test(r.name) || undefined}
                value={r.name}
                disabled={!canEdit}
                maxLength={64}
                onChange={(e) => set(r.id, { name: e.target.value })}
              />
            </div>
            {canEdit && (
              <Button variant="ghost" size="icon-sm" aria-label={t("删除这个事件")} onClick={() => setRules((rs) => rs.filter((x) => x.id !== r.id))}>
                <X />
              </Button>
            )}
          </div>
          {!EVENT_NAME_PATTERN.test(r.name) && <p className="m-0 text-micro text-err-fg">{t("事件名以字母开头，只用字母、数字和 : . _ -，最多 64 个字符，不能以 kumi_ 开头。")}</p>}
          {r.trigger === "answer_match" && r.condition && (
            <div className="max-w-xl">
              <ConditionRow form={def} cond={r.condition} questions={questions} disabled={!canEdit} locale={def.defaultLocale} onChange={(condition) => set(r.id, { condition })} />
            </div>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {TARGETS.map((x) => (
              <label key={x.key} className="flex items-center gap-1.5 text-caption text-ink-2">
                <Checkbox checked={r.targets[x.key]} disabled={!canEdit} onCheckedChange={(v) => set(r.id, { targets: { ...r.targets, [x.key]: v === true } })} />
                {x.label()}
              </label>
            ))}
          </div>
        </div>
      ))}
      {canEdit && dirty && (
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={busy || bad.length > 0} onClick={() => void save()}>
            {busy && <Spinner className="size-3.5" />}
            {t("保存事件")}
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRules(record.settings.events)}>
            {t("放弃修改")}
          </Button>
        </div>
      )}
      <Hint>{t("事件里带着表单编号、答卷编号、第几步、语言和全部答案（按字段名）。")}</Hint>
    </Section>
  );
}
