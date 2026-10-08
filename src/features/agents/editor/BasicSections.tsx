import { Plus, X } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { readOnlyGuard } from "@/components/readOnly";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { templateSlots } from "@/features/conversation/templateParams";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { COLOR_OPTIONS, FIELD_LABEL, LIMITS } from "../model";
import { fieldDomId } from "../sections";
import { FormField, Section } from "./FormField";
import type { SectionProps } from "./useAgentForm";

// 字段名一律取自 FIELD_LABEL，颜色选项取自 COLOR_OPTIONS（冲突确认框、版本差异用的也是它们）

/** 基本信息（spec §9.2）：名称、描述、标识颜色、开场问题。状态不在表单里：页头「发布」/ 菜单「改回草稿」。 */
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
                  "rounded-md p-0.5 outline-none transition-shadow duration-fast focus-visible:shadow-focus",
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

type TemplateParamList = NonNullable<SectionProps["form"]["draft"]["promptTemplates"][number]["params"]>;

/**
 * 模板参数说明：正文里用到 $1、$2… 时，每个位置一行（名字、说明、必填）。会话里选中这个模板时，按这些说明弹出参数表单；
 * 不填名字时表单里写「参数 1」。
 */
function TemplateParamsEditor({ index, content, params, readOnly, onChange }: { index: number; content: string; params: TemplateParamList; readOnly: boolean; onChange: (p: TemplateParamList) => void }) {
  const n = templateSlots(content).positions;
  if (!n) return null;
  const at = (j: number) => params[j] ?? { name: "" };
  const set = (j: number, patch: Partial<TemplateParamList[number]>) => {
    const next = Array.from({ length: Math.max(n, params.length) }, (_, k) => (k === j ? { ...at(k), ...patch } : at(k)));
    onChange(next);
  };
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1 p-0 text-caption text-ink-3">{t("参数（会话里选中这个模板时，按这里的说明弹出表单）")}</legend>
      {Array.from({ length: n }, (_, j) => {
        const p = at(j);
        const required = p.required !== false;
        return (
          <div key={j} className="flex min-w-0 items-center gap-2">
            <span className="w-7 shrink-0 font-mono text-caption text-ink-3">${j + 1}</span>
            <Input
              value={p.name}
              maxLength={40}
              readOnly={readOnly}
              aria-label={t("模板 {n} 参数 {k} 名字", { n: index + 1, k: j + 1 })}
              placeholder={t("名字，例如 部门")}
              className="h-7 w-1/3 min-w-0"
              onChange={(e) => set(j, { name: e.target.value })}
            />
            <Input
              value={p.description ?? ""}
              maxLength={200}
              readOnly={readOnly}
              aria-label={t("模板 {n} 参数 {k} 说明", { n: index + 1, k: j + 1 })}
              placeholder={t("说明（可选）")}
              className="h-7 min-w-0 flex-1"
              onChange={(e) => set(j, { description: e.target.value })}
            />
            <label className="flex shrink-0 items-center gap-1.5 text-caption text-ink-2">
              <Checkbox checked={required} disabled={readOnly} onCheckedChange={(v) => set(j, { required: v === true ? undefined : false })} aria-label={t("模板 {n} 参数 {k} 必填", { n: index + 1, k: j + 1 })} />
              {t("必填")}
            </label>
          </div>
        );
      })}
    </fieldset>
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
            <TemplateParamsEditor index={i} content={tpl.content} params={tpl.params ?? []} readOnly={readOnly} onChange={(params) => update(i, { params })} />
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
      <FieldDescription>{t("会话输入框里输入 / 选择模板；有参数时会弹出表单，也可以直接写 `/名字 参数`。")}</FieldDescription>
    </div>
  );
}
