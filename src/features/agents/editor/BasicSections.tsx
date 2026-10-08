import { Plus, X } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { readOnlyGuard } from "@/components/readOnly";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { COLOR_OPTIONS, FIELD_LABEL, LIMITS, STATUS_LABEL } from "../model";
import { fieldDomId } from "../sections";
import { FormField, Section } from "./FormField";
import type { SectionProps } from "./useAgentForm";

// 字段名一律取自 FIELD_LABEL，颜色选项取自 COLOR_OPTIONS（冲突确认框、版本差异用的也是它们）

/** 草稿 / 就绪各是什么意思（走查 K-28）：之前只是页头一个可点的徽标，看不出区别 */
const STATUS_HINT: Record<"draft" | "ready", string> = {
  draft: t("还在调试：同事也能用，但首页不会默认选它。"),
  ready: t("调好了，可以给团队用：首页默认优先选就绪的 Agent。"),
};

/** 基本信息（spec §9.2）：名称、描述、状态、标识颜色、开场问题。 */
export function BasicSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  return (
    <Section id="basic" title={t("基本信息")}>
      <FormField field="name" label={FIELD_LABEL.name} error={form.shown.name}>
        {(a) => (
          <Input
            {...a}
            value={d.name}
            maxLength={LIMITS.name}
            readOnly={readOnly}
            placeholder={t("例如：增长分析助手")}
            onChange={(e) => form.set("name", e.target.value)}
            onBlur={() => form.touch("name")}
          />
        )}
      </FormField>
      <FormField field="description" label={FIELD_LABEL.description} help={t("用一句话说明它能完成什么任务。显示在 Agent 列表和首页。")} error={form.shown.description}>
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={d.description}
            maxLength={LIMITS.description}
            readOnly={readOnly}
            placeholder={t("分析业务数据，给出可执行的增长建议")}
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
      <div className="flex flex-col gap-1.5">
        <span id="agent-status-label" className="text-ui font-medium text-ink">
          {FIELD_LABEL.status}
        </span>
        <div role="radiogroup" aria-labelledby="agent-status-label" className="grid grid-cols-2 gap-2">
          {(["draft", "ready"] as const).map((s) => {
            const on = d.status === s;
            return (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => form.set("status", s)}
                {...guard}
                className={cn(
                  "flex flex-col gap-0.5 rounded-lg border px-3 py-2 text-left outline-none transition-colors duration-120 focus-visible:shadow-focus",
                  on ? "border-ink bg-surface" : "border-border-soft bg-surface hover:bg-hover",
                )}
              >
                <span className="text-ui font-medium text-ink">{STATUS_LABEL[s]}</span>
                <span className="text-caption text-ink-3">{STATUS_HINT[s]}</span>
              </button>
            );
          })}
        </div>
        <FieldDescription>{t("保存后生效。")}</FieldDescription>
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
                aria-label={t("开场问题 {n}", { n: i + 1 })}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${fieldDomId(field)}-error` : undefined}
                placeholder={t("例如：诊断本周落地页的转化漏斗")}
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
                aria-label={t("删除开场问题 {n}", { n: i + 1 })}
                onClick={() => form.set("starters", list.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {list.length === 0 && <p className="m-0 text-caption text-ink-3">{readOnly ? t("没有配置开场问题。") : t("还没有开场问题。")}</p>}
      {form.shown.starters && <FieldError>{form.shown.starters}</FieldError>}
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" disabled={full} onClick={() => form.set("starters", [...list, ""])}>
            <Plus />
            {t("添加开场问题")}
          </Button>
          {full && <span className="text-caption text-ink-3">{t("最多 {n} 条", { n: LIMITS.starters })}</span>}
        </div>
      )}
      <FieldDescription>{t("显示在首页输入框下方，点一下就填进输入框，不会直接发送。每条不超过 {n} 字。", { n: LIMITS.starter })}</FieldDescription>
    </div>
  );
}

/** 指令（spec §9.2）：系统提示词，等宽大输入框，右下角字数，上限 40000。 */
export function PromptSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  return (
    <Section id="prompt" title={t("指令")} description={t("说明职责、工作步骤、输出要求和边界。详细方法放进技能，外部操作交给工具；技能正文在运行时按需加载。")}>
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
      <PromptTemplatesEditor form={form} readOnly={readOnly} />
    </Section>
  );
}

/** 提示词模板（spec Phase 3）：会话里用 `/名字 参数` 调用；正文支持 $1…$9、$ARGUMENTS。最多 20 条。 */
function PromptTemplatesEditor({ form, readOnly }: Pick<SectionProps, "form" | "readOnly">) {
  const list = form.draft.promptTemplates;
  const full = list.length >= LIMITS.promptTemplates;
  const update = (i: number, patch: Partial<(typeof list)[number]>) => form.set("promptTemplates", list.map((tpl, j) => (j === i ? { ...tpl, ...patch } : tpl)));
  return (
    <div id={fieldDomId("promptTemplates")} tabIndex={-1} className="flex flex-col gap-3 outline-none">
      <span className="text-ui font-medium text-ink">{FIELD_LABEL.promptTemplates}</span>
      {list.map((tpl, i) => {
        const nameField = `promptTemplates.${i}.name`;
        const contentField = `promptTemplates.${i}.content`;
        const nameErr = form.shown[nameField];
        const contentErr = form.shown[contentField];
        return (
          <div key={i} className="flex flex-col gap-2 rounded-lg border border-border-soft p-3">
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Input
                  id={fieldDomId(nameField)}
                  value={tpl.name}
                  maxLength={LIMITS.templateName}
                  readOnly={readOnly}
                  aria-label={t("模板 {n} 名字", { n: i + 1 })}
                  aria-invalid={nameErr ? true : undefined}
                  placeholder={t("名字，例如 weekly（会话里输入 /weekly 调用）")}
                  className="font-mono"
                  onChange={(e) => update(i, { name: e.target.value })}
                  onBlur={() => form.touch(nameField)}
                />
                {nameErr && <FieldError id={`${fieldDomId(nameField)}-error`}>{nameErr}</FieldError>}
              </div>
              <Input
                value={tpl.description ?? ""}
                maxLength={200}
                readOnly={readOnly}
                aria-label={t("模板 {n} 说明", { n: i + 1 })}
                placeholder={t("一句话说明（可选）")}
                className="w-2/5"
                onChange={(e) => update(i, { description: e.target.value })}
              />
              {!readOnly && (
                <Button variant="ghost" size="icon-sm" className="mt-0.5" aria-label={t("删除模板 {n}", { n: i + 1 })} onClick={() => form.set("promptTemplates", list.filter((_, j) => j !== i))}>
                  <X />
                </Button>
              )}
            </div>
            <Textarea
              id={fieldDomId(contentField)}
              rows={3}
              value={tpl.content}
              maxLength={LIMITS.templateContent}
              readOnly={readOnly}
              aria-label={t("模板 {n} 正文", { n: i + 1 })}
              aria-invalid={contentErr ? true : undefined}
              placeholder={t("正文。$1、$2 取第几个参数，$ARGUMENTS 取全部参数。")}
              className="font-mono text-caption"
              onChange={(e) => update(i, { content: e.target.value })}
              onBlur={() => form.touch(contentField)}
            />
            {contentErr && <FieldError id={`${fieldDomId(contentField)}-error`}>{contentErr}</FieldError>}
          </div>
        );
      })}
      {list.length === 0 && <p className="m-0 text-caption text-ink-3">{readOnly ? t("没有配置提示词模板。") : t("还没有提示词模板。")}</p>}
      {form.shown.promptTemplates && <FieldError>{form.shown.promptTemplates}</FieldError>}
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" disabled={full} onClick={() => form.set("promptTemplates", [...list, { name: "", content: "" }])}>
            <Plus />
            {t("添加模板")}
          </Button>
          {full && <span className="text-caption text-ink-3">{t("最多 {n} 条", { n: LIMITS.promptTemplates })}</span>}
        </div>
      )}
      <FieldDescription>{t("会话输入框里输入 / 可以看到模板与已绑定技能的列表，`/名字 参数` 一次调用。")}</FieldDescription>
    </div>
  );
}
