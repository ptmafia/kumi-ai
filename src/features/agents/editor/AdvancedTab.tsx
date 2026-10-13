import type { ReactNode } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { memoryFlags, setMemoryWrite } from "../../../../shared/agent-memory";
import { appFlags, setAppCreator, setSandboxTools } from "../../../../shared/agent-sandbox";
import { AppGapNote, SandboxGapNote, appGapOf } from "../appReadiness";
import { builtinEnvOf } from "../../../../shared/builtin-skills.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { go } from "@/app/useRoute";
import { useConfirm } from "@/components/useConfirm";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, LIMITS, cleanTemplates, type AgentDraft, type NumberField } from "../model";
import { isKumiProvider, REASONING_OPTIONS, readableSeconds, reasoningHint } from "../runtime";
import { fieldDomId, type AdvancedGroup } from "../sections";
import { PromptTemplatesEditor } from "./BasicSections";
import { FormField } from "./FormField";
import { AutoApproveItems, PermissionSwitch, ReasoningPick, RunLimitInput, confirmAutoRun, permissionDescription } from "./PermissionControls";
import type { AgentForm, SectionProps } from "./useAgentForm";

const optionLabel = (v: string) => REASONING_OPTIONS.find((o) => o.value === v)?.label ?? v;

/** 各组标题行右侧的摘要（收起时也看得到现在是什么设置） */
export function groupSummary(group: AdvancedGroup, d: AgentDraft): string {
  if (group === "permissions") {
    // 设置清晰度走查 A-04：以前写「Solo 开 · … · N 项已开启」——Solo 既单独写又算进 N 项（数了两次），N 项也看不出是哪几项。
    // 现在：自动运行：开 / 关 · 免确认工具数 · 开着的能力直接列名字（与新建页「权限」行同一套短名）
    const on = [
      d.sandboxTools ? (d.sandboxConfirm ? t("代码执行（执行前确认）") : FIELD_LABEL.sandboxTools) : null,
      d.memoryWrite && d.memoryEnabled ? FIELD_LABEL.memoryWrite : null,
      d.skillCreator ? FIELD_LABEL.skillCreator : null,
      d.appCreator && d.sandboxTools ? FIELD_LABEL.appCreator : null,
      d.integrationCreator ? FIELD_LABEL.integrationCreator : null,
      d.ontologyCreator ? FIELD_LABEL.ontologyCreator : null,
      d.workspaceAssets ? FIELD_LABEL.workspaceAssets : null,
      d.tableWrite ? FIELD_LABEL.tableWrite : null,
    ].filter(Boolean);
    const solo = d.soloMode ? t("自动运行：开") : t("自动运行：关");
    const approve = d.autoApprove.length === 1 ? t("1 个自动执行的操作") : t("{n} 个自动执行的操作", { n: d.autoApprove.length });
    return [solo, approve, ...(on.length ? [on.join(t("、"))] : [])].join(" · ");
  }
  if (group === "limits") {
    const sec = Number(d.timeoutSeconds.trim());
    return t("最多 {turns} 轮 · {time} · 思考：{level}", { turns: d.maxTurns.trim() || "?", time: d.timeoutSeconds.trim() && Number.isFinite(sec) ? readableSeconds(sec) : "?", level: optionLabel(d.reasoningLevel) });
  }
  const n = cleanTemplates(d.promptTemplates).length;
  return n === 1 ? t("1 条") : t("{n} 条", { n });
}

const GROUP_TITLE: Record<AdvancedGroup, string> = { permissions: t("权限"), limits: t("模型与运行"), templates: FIELD_LABEL.promptTemplates };

/**
 * 「高级」页签（spec 2026-10-09-agent-create §4）：一般不用改。权限、运行限制、提示词模板三组，默认收起，标题行写着摘要；
 * 有出错的字段时那一组自动展开（页面在 open 里加上它）。
 */
export function AdvancedTab(props: SectionProps & { open: ReadonlySet<AdvancedGroup>; onToggle: (g: AdvancedGroup) => void }) {
  const { form, open, onToggle } = props;
  return (
    <div className="flex flex-col gap-3 pt-4 pb-5">
      <p className="m-0 text-caption text-ink-3">{t("一般不用改。需要时再展开。")}</p>
      {(["permissions", "limits", "templates"] as const).map((g) => (
        <Disclosure key={g} id={g} title={GROUP_TITLE[g]} summary={groupSummary(g, form.draft)} open={open.has(g)} onToggle={() => onToggle(g)}>
          {g === "permissions" ? <Permissions {...props} /> : g === "limits" ? <Limits {...props} /> : <PromptTemplatesEditor form={form} readOnly={props.readOnly} />}
        </Disclosure>
      ))}
    </div>
  );
}

function Disclosure({ id, title, summary, open, onToggle, children }: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const body = `agent-advanced-${id}`;
  return (
    <section className="rounded-lg border border-border-soft bg-surface">
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={body}
          onClick={onToggle}
          className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
        >
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-ink-3 transition-transform duration-fast", open && "rotate-90")} />
          <span className="shrink-0 text-ui font-semibold text-ink">{title}</span>
          <span className="ml-auto min-w-0 truncate text-caption font-normal text-ink-3" title={summary}>
            {summary}
          </span>
        </button>
      </h2>
      <div id={body} hidden={!open} className="border-t border-divider px-3 pt-1 pb-3">
        {open && children}
      </div>
    </section>
  );
}

function Permissions({ form, readOnly, data }: SectionProps) {
  const d = form.draft;
  const [confirmEl, ask] = useConfirm();
  const d_ = permissionDescription;
  return (
    <div className="flex flex-col gap-3">
      {confirmEl}
      <div>
        <PermissionSwitch
          id={fieldDomId("soloMode")}
          title={FIELD_LABEL.soloMode}
          description={d_.soloMode()}
          note={d.soloMode === true ? t("已开启：工具调用不会再弹出确认") : undefined}
          checked={d.soloMode === true}
          // 打开会让所有使用这个 Agent 的人的工具调用都不再确认：先说清楚再开；关闭是收紧，直接生效
          onChange={(v) =>
            v
              ? confirmAutoRun(ask, t("保存后，所有人使用这个 Agent（以及它委派的子 Agent）时，工具调用都不再等人确认，只记录在审计里。开启前确认它的工具和权限可以无人值守地运行。"), () => form.set("soloMode", true))
              : form.set("soloMode", false)
          }
          readOnly={readOnly}
        />
        {/* 随时可开：打开时一并打开记忆，与新建页「调整」同一条规则（shared/agent-memory.ts） */}
        <PermissionSwitch
          id={fieldDomId("memoryWrite")}
          title={FIELD_LABEL.memoryWrite}
          description={d_.memoryWrite()}
          note={!d.memoryEnabled ? t("打开时会一并打开「{field}」", { field: FIELD_LABEL.memoryEnabled }) : undefined}
          checked={d.memoryWrite && d.memoryEnabled}
          onChange={(v) => form.update(setMemoryWrite(memoryFlags(d), v))}
          readOnly={readOnly}
        />
        <PermissionSwitch
          id={fieldDomId("sandboxTools")}
          title={FIELD_LABEL.sandboxTools}
          description={d_.sandboxTools()}
          // 能做应用要它（shared/agent-sandbox.ts）：关掉时能做应用跟着关
          note={
            d.sandboxTools && !builtinEnvOf(data.settings).sandbox ? (
              <SandboxGapNote data={data} />
            ) : d.appCreator && d.sandboxTools ? (
              t("「{field}」需要它，关掉会一并关掉", { field: FIELD_LABEL.appCreator })
            ) : undefined
          }
          checked={d.sandboxTools}
          onChange={(v) => form.update(setSandboxTools(appFlags(d), v))}
          readOnly={readOnly}
        />
        {d.sandboxTools && (
          <PermissionSwitch id={fieldDomId("sandboxConfirm")} title={FIELD_LABEL.sandboxConfirm} description={d_.sandboxConfirm()} checked={d.sandboxConfirm === true} onChange={(v) => form.set("sandboxConfirm", v)} readOnly={readOnly} />
        )}
        <PermissionSwitch id={fieldDomId("skillCreator")} title={FIELD_LABEL.skillCreator} description={d_.skillCreator()} checked={d.skillCreator === true} onChange={(v) => form.set("skillCreator", v)} readOnly={readOnly} />
        {/* 工作空间没准备好时不能打开（已经开着的可以关）；打开时一并打开沙箱 */}
        <PermissionSwitch
          id={fieldDomId("appCreator")}
          title={FIELD_LABEL.appCreator}
          description={d_.appCreator()}
          note={
            appGapOf(data) ? (
              <AppGapNote data={data} />
            ) : !d.sandboxTools ? (
              t("打开时会一并打开「{field}」", { field: FIELD_LABEL.sandboxTools })
            ) : undefined
          }
          checked={d.appCreator === true && d.sandboxTools}
          disabled={!!appGapOf(data) && !(d.appCreator && d.sandboxTools)}
          onChange={(v) => form.update(setAppCreator(appFlags(d), v))}
          readOnly={readOnly}
        />
        <PermissionSwitch id={fieldDomId("integrationCreator")} title={FIELD_LABEL.integrationCreator} description={d_.integrationCreator()} checked={d.integrationCreator === true} onChange={(v) => form.set("integrationCreator", v)} readOnly={readOnly} />
        <PermissionSwitch id={fieldDomId("ontologyCreator")} title={FIELD_LABEL.ontologyCreator} description={d_.ontologyCreator()} checked={d.ontologyCreator === true} onChange={(v) => form.set("ontologyCreator", v)} readOnly={readOnly} />
        <PermissionSwitch id={fieldDomId("workspaceAssets")} title={FIELD_LABEL.workspaceAssets} description={d_.workspaceAssets()} checked={d.workspaceAssets !== false} onChange={(v) => form.set("workspaceAssets", v)} readOnly={readOnly} />
        <PermissionSwitch id={fieldDomId("tableWrite")} title={FIELD_LABEL.tableWrite} description={d_.tableWrite()} checked={d.tableWrite === true} onChange={(v) => form.set("tableWrite", v)} readOnly={readOnly} />
      </div>
      <AutoApproveItems
        list={d.autoApprove}
        onRemove={(name) => form.set("autoApprove", d.autoApprove.filter((x) => x !== name))}
        readOnly={readOnly}
        resources={data.resources}
        description={t("在会话的确认卡上勾「以后自动执行」后出现在这里，对所有使用这个 Agent 的人生效；这里只能移除。")}
      />
    </div>
  );
}

/** 数字字段：共用的 RunLimitInput 接上 Agent 表单（值、失焦校验、错误） */
function NumberInput({ form, field, readOnly, note }: { form: AgentForm; field: NumberField; readOnly: boolean; note?: string }) {
  return <RunLimitInput field={field} value={form.draft[field]} onChange={(v) => form.set(field, v)} onBlur={() => form.touch(field)} error={form.shown[field]} readOnly={readOnly} note={note} />;
}

function Limits({ form, readOnly, data }: SectionProps) {
  const d = form.draft;
  const hint = reasoningHint(d.providerId, data.resources);
  return (
    <div className="flex flex-col gap-4 pt-3">
      {/* Kumi 模型在「基本 → 模型」里直接选，不用手填模型名 */}
      {d.providerId !== "demo" && !isKumiProvider(data.resources.find((r) => r.id === d.providerId)) && (
        <FormField field="model" label={FIELD_LABEL.model} help={t("一般留空，用模型连接里设好的模型。同一个连接下想换另一个模型时，填服务商给的模型名称。")} error={form.shown.model}>
          {(a) => (
            <Input
              {...a}
              value={d.model}
              maxLength={LIMITS.model}
              readOnly={readOnly}
              placeholder={t("留空：用连接里设好的模型")}
              onChange={(e) => form.set("model", e.target.value)}
              onBlur={() => form.touch("model")}
            />
          )}
        </FormField>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ReasoningPick value={d.reasoningLevel} onChange={(v) => form.set("reasoningLevel", v)} hint={hint} readOnly={readOnly} />
        {/* 深度思考打开时，Anthropic 等模型不接受随机性（server/engine/generation.ts）：写明，不让它悄悄不生效 */}
        <NumberInput form={form} field="temperature" readOnly={readOnly} note={d.reasoningLevel !== "off" && !hint ? t("思考等级不是「关闭」时，部分模型会忽略温度。") : undefined} />
        <NumberInput form={form} field="maxTurns" readOnly={readOnly} />
        <NumberInput form={form} field="timeoutSeconds" readOnly={readOnly} />
        <NumberInput form={form} field="maxTokens" readOnly={readOnly} />
        <NumberInput form={form} field="approvalTimeoutSeconds" readOnly={readOnly} />
      </div>
      <Button variant="link" size="sm" className="self-start" onClick={() => go({ name: "settings", tab: "models" })}>
        {t("管理模型连接")}
        <ArrowUpRight />
      </Button>
    </div>
  );
}
