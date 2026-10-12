import { useEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { memoryFlags, setMemoryWrite } from "../../../../shared/agent-memory";
import { appFlags, setAppCreator, setSandboxTools } from "../../../../shared/agent-sandbox";
import { AppGapNote, SandboxGapNote, appGapOf } from "../appReadiness";
import { builtinEnvOf } from "../../../../shared/builtin-skills.ts";
import type { AgentConfig } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { readOnlyGuard } from "@/components/readOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { go } from "@/app/useRoute";
import { useConfirm } from "@/components/useConfirm";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, LIMITS, NUMBER_FIELDS, OPTIONAL_NUMBER_FIELDS, cleanTemplates, type AgentDraft, type NumberField } from "../model";
import { isKumiProvider, MINUTE_FIELDS, REASONING_OPTIONS, minutesToSeconds, rangeHelp, readableSeconds, reasoningHint, secondsToMinutes } from "../runtime";
import { fieldDomId, type AdvancedGroup } from "../sections";
import { PromptTemplatesEditor } from "./BasicSections";
import { AutoApproveList } from "./CapabilitySections";
import { FormField, SwitchRow } from "./FormField";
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
    const approve = d.autoApprove.length === 1 ? t("1 个免确认工具") : t("{n} 个免确认工具", { n: d.autoApprove.length });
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

function Permissions({ form, readOnly, data, agentId }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  const [confirmEl, ask] = useConfirm();
  return (
    <div className="flex flex-col gap-3">
      {confirmEl}
      <div>
        <SwitchRow
          id={fieldDomId("soloMode")}
          title={FIELD_LABEL.soloMode}
          description={t("不停下来问你，所有工具调用（包括写入外部系统）都直接执行，每一步记在操作审计里。对所有使用这个 Agent 的人生效。")}
          note={d.soloMode === true ? t("已开启：工具调用不会再弹出确认") : undefined}
        >
          <Switch
            checked={d.soloMode === true}
            onCheckedChange={(v) =>
              // 打开会让所有使用这个 Agent 的人的工具调用都不再确认：先说清楚再开；关闭是收紧，直接生效
              v
                ? ask({
                    title: t("开启自动运行？"),
                    description: t("保存后，所有人使用这个 Agent（以及它委派的子 Agent）时，工具调用都不再等人确认，只记录在审计里。开启前确认它的工具和权限可以无人值守地运行。"),
                    confirmLabel: t("开启自动运行"),
                    onConfirm: async () => form.set("soloMode", true),
                  })
                : form.set("soloMode", false)
            }
            aria-label={FIELD_LABEL.soloMode}
            {...guard}
          />
        </SwitchRow>
        <SwitchRow
          id={fieldDomId("memoryWrite")}
          title={FIELD_LABEL.memoryWrite}
          description={t("把你明确要它记住的事写进专属记忆，随时可以查看和删除。")}
          note={!d.memoryEnabled ? t("打开时会一并打开「{field}」", { field: FIELD_LABEL.memoryEnabled }) : undefined}
        >
          {/* 随时可开：打开时一并打开记忆，与新建页「调整」同一条规则（shared/agent-memory.ts） */}
          <Switch checked={d.memoryWrite && d.memoryEnabled} onCheckedChange={(v) => form.update(setMemoryWrite(memoryFlags(d), v))} aria-label={FIELD_LABEL.memoryWrite} {...guard} />
        </SwitchRow>
        <SwitchRow
          id={fieldDomId("sandboxTools")}
          title={FIELD_LABEL.sandboxTools}
          description={t("能执行命令、读写文件，在隔离的执行环境里运行；平台没有开通执行服务时不生效。")}
          // 能做应用要它（shared/agent-sandbox.ts）：关掉时能做应用跟着关
          note={
            d.sandboxTools && !builtinEnvOf(data.settings).sandbox ? (
              <SandboxGapNote data={data} />
            ) : d.appCreator && d.sandboxTools ? (
              t("「{field}」需要它，关掉会一并关掉", { field: FIELD_LABEL.appCreator })
            ) : undefined
          }
        >
          <Switch checked={d.sandboxTools} onCheckedChange={(v) => form.update(setSandboxTools(appFlags(d), v))} aria-label={FIELD_LABEL.sandboxTools} {...guard} />
        </SwitchRow>
        {d.sandboxTools && (
          <SwitchRow id={fieldDomId("sandboxConfirm")} title={FIELD_LABEL.sandboxConfirm} description={t("打开后，每次运行命令、写入或编辑文件前都要你确认。关着时这些操作只在隔离的执行环境里进行，不会碰到外部系统。")}>
            <Switch checked={d.sandboxConfirm === true} onCheckedChange={(v) => form.set("sandboxConfirm", v)} aria-label={FIELD_LABEL.sandboxConfirm} {...guard} />
          </SwitchRow>
        )}
        <SwitchRow id={fieldDomId("skillCreator")} title={FIELD_LABEL.skillCreator} description={t("让它把一套做法存成技能并绑定给自己，每次保存都要你确认。")}>
          <Switch checked={d.skillCreator === true} onCheckedChange={(v) => form.set("skillCreator", v)} aria-label={FIELD_LABEL.skillCreator} {...guard} />
        </SwitchRow>
        <SwitchRow
          id={fieldDomId("appCreator")}
          title={FIELD_LABEL.appCreator}
          description={t("让它按你的需求做成应用并发布，发布前都要你确认。")}
          note={
            appGapOf(data) ? (
              <AppGapNote data={data} />
            ) : !d.sandboxTools ? (
              t("打开时会一并打开「{field}」", { field: FIELD_LABEL.sandboxTools })
            ) : undefined
          }
        >
          {/* 工作空间没准备好时不能打开（已经开着的可以关）；打开时一并打开沙箱 */}
          <Switch
            checked={d.appCreator && d.sandboxTools}
            disabled={!!appGapOf(data) && !(d.appCreator && d.sandboxTools)}
            onCheckedChange={(v) => form.update(setAppCreator(appFlags(d), v))}
            aria-label={FIELD_LABEL.appCreator}
            {...guard}
          />
        </SwitchRow>
        <SwitchRow id={fieldDomId("integrationCreator")} title={FIELD_LABEL.integrationCreator} description={t("让它查文档、接入新的外部平台，保存与试调用写操作都要你确认。")}>
          <Switch checked={d.integrationCreator === true} onCheckedChange={(v) => form.set("integrationCreator", v)} aria-label={FIELD_LABEL.integrationCreator} {...guard} />
        </SwitchRow>
        <SwitchRow id={fieldDomId("ontologyCreator")} title={FIELD_LABEL.ontologyCreator} description={t("让它盘点数据来源、取样核对数字，帮你搭建和完善本体。改本体要你确认，它不能发布。")}>
          <Switch checked={d.ontologyCreator === true} onCheckedChange={(v) => form.set("ontologyCreator", v)} aria-label={FIELD_LABEL.ontologyCreator} {...guard} />
        </SwitchRow>
        <SwitchRow
          id={fieldDomId("workspaceAssets")}
          title={FIELD_LABEL.workspaceAssets}
          description={t("按你说的话，在你有权查看的页面、文件、数据表、应用和对话里查找并读取，不用 @。关掉后只能读你 @ 的内容。")}
        >
          <Switch checked={d.workspaceAssets !== false} onCheckedChange={(v) => form.set("workspaceAssets", v)} aria-label={FIELD_LABEL.workspaceAssets} {...guard} />
        </SwitchRow>
        <SwitchRow id={fieldDomId("tableWrite")} title={FIELD_LABEL.tableWrite} description={t("会话里 @ 了数据表时，能往里面加行、改行，每次都要你确认。没 @ 数据表时不起作用。")}>
          <Switch checked={d.tableWrite === true} onCheckedChange={(v) => form.set("tableWrite", v)} aria-label={FIELD_LABEL.tableWrite} {...guard} />
        </SwitchRow>
      </div>
      <AutoApproveList form={form} readOnly={readOnly} data={data} agentId={agentId} />
    </div>
  );
}

/**
 * 数字字段：失焦时校验，超出范围在字段下方标红并写明范围；空值就是错误，不再变成 0（spec §9.5）。
 * 时长字段按分钟填（MINUTE_FIELDS），数据里仍存秒：输入框里的文字单独记着，免得「1.」这类正在输入的值被换算吞掉。
 */
function NumberInput({ form, field, readOnly, note }: { form: AgentForm; field: NumberField; readOnly: boolean; note?: string }) {
  const spec = NUMBER_FIELDS[field];
  const minutes = MINUTE_FIELDS.has(field);
  const stored = form.draft[field];
  const [text, setText] = useState(() => (minutes ? secondsToMinutes(stored) : stored));
  // 外部改了值（撤销、合并别人的改动、恢复版本）时跟上；自己输入的那份换算回去相同就不动
  useEffect(() => {
    if (minutes && minutesToSeconds(text) !== stored) setText(secondsToMinutes(stored));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, minutes]);
  const sec = Number(stored);
  const now = minutes && stored.trim() && Number.isFinite(sec) && sec > 0 ? t("现在是 {time}。", { time: readableSeconds(sec) }) : null;
  const help = [rangeHelp(field), now, note].filter(Boolean).join(" ");
  return (
    <FormField field={field} label={minutes ? t("{label}（分钟）", { label: FIELD_LABEL[field] }) : FIELD_LABEL[field]} help={help} error={form.shown[field]}>
      {(a) => (
        <Input
          {...a}
          type="number"
          inputMode={spec.integer && !minutes ? "numeric" : "decimal"}
          min={minutes ? Math.round((spec.min / 60) * 100) / 100 : spec.min}
          max={minutes ? spec.max / 60 : spec.max}
          step={minutes ? "any" : spec.step}
          value={minutes ? text : stored}
          // 温度留空 = 不设，用模型默认值（走查 11 X1）
          placeholder={OPTIONAL_NUMBER_FIELDS.has(field) ? t("默认") : undefined}
          readOnly={readOnly}
          onChange={(e) => {
            if (!minutes) return form.set(field, e.target.value);
            setText(e.target.value);
            form.set(field, minutesToSeconds(e.target.value));
          }}
          onBlur={() => form.touch(field)}
        />
      )}
    </FormField>
  );
}

function Limits({ form, readOnly, data }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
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
        <FormField field="reasoningLevel" label={FIELD_LABEL.reasoningLevel} help={hint ?? t("模型回答前想多久。越高想得越久、回答越慢、费用越高；会话里可以只对某一条消息调高。")}>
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
