import { Plus, X } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, LIMITS } from "../model";
import { fieldDomId } from "../sections";
import { FormField, Section } from "./FormField";
import { readOnlyGuard } from "./readOnly";
import type { SectionProps } from "./useAgentForm";

// 字段名一律取自 FIELD_LABEL（冲突确认框、版本差异用的也是它）
const COLOR_OPTIONS = [
  { value: "blue", label: "蓝色" },
  { value: "violet", label: "紫色" },
  { value: "teal", label: "青色" },
];

/** 基本信息（spec §9.2）：名称、描述、标识颜色、开场问题。 */
export function BasicSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  return (
    <Section id="basic" title="基本信息">
      <FormField field="name" label={FIELD_LABEL.name} error={form.shown.name}>
        {(a) => (
          <Input
            {...a}
            value={d.name}
            maxLength={LIMITS.name}
            readOnly={readOnly}
            placeholder="例如：增长分析助手"
            onChange={(e) => form.set("name", e.target.value)}
            onBlur={() => form.touch("name")}
          />
        )}
      </FormField>
      <FormField field="description" label={FIELD_LABEL.description} help="用一句话说明它能完成什么任务。显示在 Agent 列表和首页。" error={form.shown.description}>
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={d.description}
            maxLength={LIMITS.description}
            readOnly={readOnly}
            placeholder="分析业务数据，给出可执行的增长建议"
            onChange={(e) => form.set("description", e.target.value)}
            onBlur={() => form.touch("description")}
          />
        )}
      </FormField>
      <div className="flex flex-col gap-1.5">
        <span id="agent-color-label" className="text-ui font-medium text-ink">
          {FIELD_LABEL.color}
        </span>
        <div role="radiogroup" aria-labelledby="agent-color-label" className="flex gap-2">
          {COLOR_OPTIONS.map((c) => {
            const on = d.color === c.value;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={c.label}
                onClick={() => form.set("color", c.value)}
                {...guard}
                className={cn(
                  "rounded-md p-0.5 outline-none transition-shadow duration-120 focus-visible:shadow-focus",
                  on ? "ring-2 ring-ink" : "ring-1 ring-border-strong",
                )}
              >
                <AgentAvatar color={c.value} size="md" />
              </button>
            );
          })}
        </div>
      </div>
      <StartersEditor form={form} readOnly={readOnly} />
    </Section>
  );
}

/** 开场问题（spec §9.2、§15.1）：可以添加或删除，最多 4 条，每条不超过 120 字。空行保存时丢掉。 */
function StartersEditor({ form, readOnly }: Pick<SectionProps, "form" | "readOnly">) {
  const list = form.draft.starters;
  const full = list.length >= LIMITS.starters;
  const update = (i: number, v: string) => form.set("starters", list.map((s, j) => (j === i ? v : s)));
  return (
    <div id={fieldDomId("starters")} tabIndex={-1} className="flex flex-col gap-2 outline-none">
      <span className="text-ui font-medium text-ink">{FIELD_LABEL.starters}</span>
      {list.map((s, i) => {
        const field = `starters.${i}`;
        const err = form.shown[field];
        return (
          <div key={i} className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Input
                id={fieldDomId(field)}
                value={s}
                maxLength={LIMITS.starter}
                readOnly={readOnly}
                aria-label={`开场问题 ${i + 1}`}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${fieldDomId(field)}-error` : undefined}
                placeholder="例如：诊断本周落地页的转化漏斗"
                onChange={(e) => update(i, e.target.value)}
                onBlur={() => form.touch(field)}
              />
              {err && <FieldError id={`${fieldDomId(field)}-error`}>{err}</FieldError>}
            </div>
            {!readOnly && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="mt-0.5"
                aria-label={`删除开场问题 ${i + 1}`}
                onClick={() => form.set("starters", list.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {list.length === 0 && <p className="m-0 text-caption text-ink-3">{readOnly ? "没有配置开场问题。" : "还没有开场问题。"}</p>}
      {form.shown.starters && <FieldError>{form.shown.starters}</FieldError>}
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" disabled={full} onClick={() => form.set("starters", [...list, ""])}>
            <Plus />
            添加开场问题
          </Button>
          {full && <span className="text-caption text-ink-3">最多 4 条</span>}
        </div>
      )}
      <FieldDescription>显示在首页输入框下方，点一下就填进输入框，不会直接发送。每条不超过 120 字。</FieldDescription>
    </div>
  );
}

/** 指令（spec §9.2）：系统提示词，等宽大输入框，右下角字数，上限 40000。 */
export function PromptSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  return (
    <Section id="prompt" title="指令" description="说明职责、工作步骤、输出要求和边界。详细方法放进 Skill，外部操作交给工具；技能正文在运行时按需加载。">
      <FormField field="prompt" label={FIELD_LABEL.prompt} error={form.shown.prompt} counter={`${d.prompt.length} / ${LIMITS.prompt}`}>
        {(a) => (
          <Textarea
            {...a}
            rows={16}
            value={d.prompt}
            maxLength={LIMITS.prompt}
            readOnly={readOnly}
            className="min-h-80 font-mono text-caption"
            onChange={(e) => form.set("prompt", e.target.value)}
            onBlur={() => form.touch("prompt")}
          />
        )}
      </FormField>
    </Section>
  );
}
