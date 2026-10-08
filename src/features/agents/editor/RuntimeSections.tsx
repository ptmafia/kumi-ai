import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { AgentConfig } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { readOnlyGuard } from "@/components/readOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { go } from "@/app/useRoute";
import { useConfirm } from "@/components/useConfirm";
import { t } from "@/lib/i18n";
import { FIELD_LABEL, LIMITS, NUMBER_FIELDS, type NumberField } from "../model";
import { REASONING_OPTIONS, providerOptions, rangeHelp, reasoningHint } from "../runtime";
import { FormField, Section } from "./FormField";
import type { AgentForm, SectionProps } from "./useAgentForm";

function SwitchRow({ title, description, note, children }: { title: string; description: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-divider py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">{description}</p>
        {note && <p className="mt-0.5 mb-0 text-caption text-ink-3">{note}</p>}
      </div>
      {children}
    </div>
  );
}

/** 记忆与资产（spec §9.2）：memoryWrite 依赖 memoryEnabled；artifactEnabled 已由 normalizeAgent 按 !== false 读取。 */
export function MemorySection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  // 有权限但条件不满足才禁用（spec §14.1 规则 2）；查看者一律只读不置灰
  const writeBlocked = !readOnly && !d.memoryEnabled;
  const [confirmEl, ask] = useConfirm();
  return (
    <Section id="memory" title={t("记忆与资产")}>
      {confirmEl}
      <div className="rounded-lg border border-border-soft bg-surface px-3">
        <SwitchRow title={FIELD_LABEL.memoryEnabled} description={t("加载工作空间记忆与当前 Agent 专属记忆。会话历史会独立保存。")}>
          <Switch checked={d.memoryEnabled} onCheckedChange={(v) => form.set("memoryEnabled", v)} aria-label={FIELD_LABEL.memoryEnabled} {...guard} />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.memoryWrite}
          description={t("允许 Agent 把用户明确要求记住的事实写入专属记忆，你可以随时查看和删除。")}
          note={writeBlocked ? t("先开启「{field}」", { field: FIELD_LABEL.memoryEnabled }) : undefined}
        >
          <Switch
            checked={d.memoryWrite}
            disabled={writeBlocked}
            onCheckedChange={(v) => form.set("memoryWrite", v)}
            aria-label={FIELD_LABEL.memoryWrite}
            {...guard}
          />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.artifactEnabled}
          description={t("允许 Agent 把它生成的 HTML 页面（图表、报表、看板等）直接存进资产库，你可以在那里预览、下载和长期保管。")}
        >
          <Switch checked={d.artifactEnabled} onCheckedChange={(v) => form.set("artifactEnabled", v)} aria-label={FIELD_LABEL.artifactEnabled} {...guard} />
        </SwitchRow>
        <SwitchRow title={FIELD_LABEL.interactiveUi} description={t("打开后，Agent 可以用卡片展示数据和选项，也可以用表单向你提问。")}>
          <Switch checked={d.interactiveUi !== false} onCheckedChange={(v) => form.set("interactiveUi", v)} aria-label={FIELD_LABEL.interactiveUi} {...guard} />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.sandboxTools}
          description={t("给 Agent 加上执行命令、读文件、写文件、编辑文件四个工具，在「工作空间设置 → 执行服务」的隔离沙箱里运行，默认不用你逐次确认（每一步都能在会话里查看）；发布应用、写外部系统仍然要确认。没配置执行服务时不生效。")}
        >
          <Switch checked={d.sandboxTools} onCheckedChange={(v) => form.set("sandboxTools", v)} aria-label={FIELD_LABEL.sandboxTools} {...guard} />
        </SwitchRow>
        {d.sandboxTools && (
          <SwitchRow title={FIELD_LABEL.sandboxConfirm} description={t("打开后，沙箱里每次执行命令、写入或编辑文件前都要你确认。")}>
            <Switch checked={d.sandboxConfirm === true} onCheckedChange={(v) => form.set("sandboxConfirm", v)} aria-label={FIELD_LABEL.sandboxConfirm} {...guard} />
          </SwitchRow>
        )}
        <SwitchRow
          title={FIELD_LABEL.skillCreator}
          description={t("带上内置的「技能构建」技能：Agent 可以把一套做法整理成技能包（说明、脚本、参考资料），保存到工作空间并绑定给自己，马上就能用。每次保存都需要你确认。")}
        >
          <Switch checked={d.skillCreator === true} onCheckedChange={(v) => form.set("skillCreator", v)} aria-label={FIELD_LABEL.skillCreator} {...guard} />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.integrationCreator}
          description={t("带上内置的「集成构建」技能：Agent 可以查文档、起草接入外部平台的系统集成，请你在界面里填凭据或授权，再逐个试调用动作。保存集成和试调用写操作都需要你确认；密钥不会经过对话。")}
        >
          <Switch checked={d.integrationCreator === true} onCheckedChange={(v) => form.set("integrationCreator", v)} aria-label={FIELD_LABEL.integrationCreator} {...guard} />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.soloMode}
          description={t("Agent 自己跑完整个任务：工具调用不再等你确认（都记在审计里），子 Agent 也一样；中断过、结果不明的调用不会自动重试。长任务记得调高「最大轮数」和「运行时限」。")}
          note={d.soloMode === true ? t("已开启：工具调用不会再弹出确认") : undefined}
        >
          <Switch
            checked={d.soloMode === true}
            onCheckedChange={(v) =>
              // 打开会让所有使用这个 Agent 的人的工具调用都不再确认：先说清楚再开；关闭是收紧，直接生效
              v
                ? ask({
                    title: t("开启免确认独立运行？"),
                    description: t("保存后，所有人使用这个 Agent（以及它委派的子 Agent）时，工具调用都不再等人确认，只记录在审计里。开启前确认它的工具和权限可以无人值守地运行。"),
                    confirmLabel: t("开启"),
                    onConfirm: async () => form.set("soloMode", true),
                  })
                : form.set("soloMode", false)
            }
            aria-label={FIELD_LABEL.soloMode}
            {...guard}
          />
        </SwitchRow>
      </div>
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
        {t("关闭长期记忆不会删除已有记忆。需要移除内容时，请前往记忆管理。")}
        <Button variant="link" size="sm" onClick={() => go({ name: "connections", tab: "memory" })}>
          {t("管理记忆")}
          <ArrowUpRight />
        </Button>
      </p>
    </Section>
  );
}

/** 数字字段：失焦时校验，超出范围在字段下方标红并写明范围；空值就是错误，不再变成 0（spec §9.5）。 */
function NumberInput({ form, field, readOnly }: { form: AgentForm; field: NumberField; readOnly: boolean }) {
  const spec = NUMBER_FIELDS[field];
  return (
    <FormField field={field} label={FIELD_LABEL[field]} help={rangeHelp(field)} error={form.shown[field]}>
      {(a) => (
        <Input
          {...a}
          type="number"
          inputMode={spec.integer ? "numeric" : "decimal"}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={form.draft[field]}
          readOnly={readOnly}
          onChange={(e) => form.set(field, e.target.value)}
          onBlur={() => form.touch(field)}
        />
      )}
    </FormField>
  );
}

/** 模型与运行（spec §9.2）：模型连接（显示协议与推理支持）、模型名覆盖（仅非演示时显示，切回演示仍保存）、数字字段、推理档位。 */
export function RuntimeSection({ form, readOnly, data }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  const hint = reasoningHint(d.providerId, data.resources);
  return (
    <Section id="runtime" title={t("模型与运行")}>
      <FormField field="providerId" label={FIELD_LABEL.providerId} error={form.shown.providerId}>
        {(a) => (
          <Pick
            label={FIELD_LABEL.providerId}
            value={d.providerId}
            onChange={(v) => form.set("providerId", v)}
            options={providerOptions(data.resources, d.providerId)}
            {...a}
            {...guard}
          />
        )}
      </FormField>
      {d.providerId === "demo" ? (
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">
          {t("演示模式只用于验证技能加载、工具调用和会话流程。要处理真实任务，请选择已配置的模型连接。")}
        </p>
      ) : (
        <FormField field="model" label={FIELD_LABEL.model} help={t("可选。留空时使用模型连接中的默认名称。")} error={form.shown.model}>
          {(a) => (
            <Input
              {...a}
              value={d.model}
              maxLength={LIMITS.model}
              readOnly={readOnly}
              placeholder={t("使用连接的默认模型")}
              onChange={(e) => form.set("model", e.target.value)}
              onBlur={() => form.touch("model")}
            />
          )}
        </FormField>
      )}
      <div className="grid grid-cols-2 gap-4">
        <NumberInput form={form} field="maxTurns" readOnly={readOnly} />
        <NumberInput form={form} field="maxTokens" readOnly={readOnly} />
        <NumberInput form={form} field="timeoutSeconds" readOnly={readOnly} />
        <NumberInput form={form} field="approvalTimeoutSeconds" readOnly={readOnly} />
        <FormField field="reasoningLevel" label={FIELD_LABEL.reasoningLevel} help={hint ?? t("档位越高思考越久、成本越高。")}>
          {(a) => (
            <Pick
              label={FIELD_LABEL.reasoningLevel}
              value={d.reasoningLevel}
              onChange={(v) => form.set("reasoningLevel", v as AgentConfig["reasoningLevel"])}
              options={REASONING_OPTIONS}
              {...a}
              {...guard}
            />
          )}
        </FormField>
        <NumberInput form={form} field="temperature" readOnly={readOnly} />
      </div>
      <Button variant="link" size="sm" className="self-start" onClick={() => go({ name: "settings", tab: "models" })}>
        {t("管理模型连接")}
        <ArrowUpRight />
      </Button>
    </Section>
  );
}
