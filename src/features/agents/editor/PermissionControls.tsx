/**
 * 「权限」与「运行上限」的共用控件：Agent 编辑器「高级」页签（AdvancedTab）与「工作空间设置 → Kumi 助手 → 权限与执行」用同一套控件与文案。
 * 控件只管显示与交互（值、回调、只读），不选定 Agent 表单：编辑器传 form 的值，Kumi 设置传设置草稿。
 */
import { useEffect, useState, type ReactNode } from "react";
import { Undo2 } from "lucide-react";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { readOnlyGuard } from "@/components/readOnly";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToolLabeler } from "@/features/conversation/useToolLabeler";
import { t } from "@/lib/i18n";
import { FIELD_LABEL, NUMBER_FIELDS, OPTIONAL_NUMBER_FIELDS, type NumberField } from "../model";
import { MINUTE_FIELDS, REASONING_OPTIONS, minutesToSeconds, rangeHelp, readableSeconds, secondsToMinutes } from "../runtime";
import { fieldDomId } from "../sections";
import { FormField, SwitchRow } from "./FormField";

/** 开关的说明（打开后会怎样）：编辑器与 Kumi 设置共用 */
export const permissionDescription = {
  soloMode: () => t("不停下来问你，所有工具调用（包括写入外部系统）都直接执行，每一步记在操作审计里。对所有使用这个 Agent 的人生效。"),
  memoryWrite: () => t("把你明确要它记住的事写进专属记忆，随时可以查看和删除。"),
  sandboxTools: () => t("能执行命令、读写文件，在隔离的执行环境里运行；平台没有开通执行服务时不生效。"),
  sandboxConfirm: () => t("打开后，每次运行命令、写入或编辑文件前都要你确认。关着时这些操作只在隔离的执行环境里进行，不会碰到外部系统。"),
  skillCreator: () => t("让它把一套做法写成技能并绑定给自己，每次保存都要你确认。"),
  appCreator: () => t("让它按你的需求做成应用并发布，发布前都要你确认。"),
  integrationCreator: () => t("让它查文档、接入新的外部平台，保存与试调用写操作都要你确认。"),
  ontologyCreator: () => t("让它盘点数据来源、取样核对数字，帮你搭建和完善本体。改本体要你确认，它不能发布。"),
  workspaceAssets: () => t("按你说的话，在你有权查看的页面、文件、数据表、应用和对话里查找并读取，不用 @。关掉后只能读你 @ 的内容。"),
  tableWrite: () => t("会话里 @ 了数据表时，能往里面加行、改行，每次都要你确认。没 @ 数据表时不起作用。"),
  interactiveUi: () => t("用卡片展示数据和选项，用表单向你提问；一并提供「交互卡片技能」。"),
  artifactEnabled: () => t("把做好的报表、看板存进资产库。"),
};

/** 开关行：标题 + 说明 + 开关（只读时外观不变、不能改） */
export function PermissionSwitch({
  id,
  title,
  description,
  note,
  checked,
  onChange,
  disabled,
  readOnly = false,
}: {
  id?: string;
  title: string;
  description: ReactNode;
  note?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  return (
    <SwitchRow id={id} title={title} description={description} note={note}>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={title} {...readOnlyGuard(readOnly)} />
    </SwitchRow>
  );
}

/** 开启自动运行前的二次确认（打开会让所有人的工具调用不再确认；关闭是收紧，直接生效） */
export type ConfirmAsk = (o: { title: string; description: ReactNode; confirmLabel: string; onConfirm: () => Promise<void> }) => void;
export function confirmAutoRun(ask: ConfirmAsk, description: ReactNode, onConfirm: () => void) {
  ask({ title: t("开启自动运行？"), description, confirmLabel: t("开启自动运行"), onConfirm: async () => onConfirm() });
}

/** 免确认的工具：会话确认卡上勾「以后自动允许」后出现在这里，这里只能移除 */
export function AutoApproveItems({ list, onRemove, readOnly, resources, description }: { list: string[]; onRemove: (name: string) => void; readOnly: boolean; resources: Resource[]; description: ReactNode }) {
  const label = useToolLabeler(resources);
  return (
    <div id={fieldDomId("autoApprove")} tabIndex={-1} className="flex flex-col gap-1.5 outline-none">
      <p className="m-0 text-ui font-medium text-ink">{FIELD_LABEL.autoApprove}</p>
      <p className="m-0 text-caption text-ink-3">{description}</p>
      {list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有。")}</p>
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface px-3">
          {list.map((name) => {
            // 名字与类别都写人能读的（「计算器 · 工具」）；认不出的（工具已删除）写「已删除的工具」，不露出 tool_19af… 这类内部标识
            const info = label(name, {});
            const title = info.name && info.name !== name ? info.name : name.startsWith("int_") ? t("已删除的系统集成") : name.startsWith("mcp_") ? t("已删除的 MCP 服务") : t("已删除的工具");
            return (
              <div key={name} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-0">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium text-ink" title={title}>
                    {title}
                  </span>
                  <span className="block truncate text-micro text-ink-3">{info.kindLabel}</span>
                </span>
                {!readOnly && (
                  <Button variant="secondary" size="sm" onClick={() => onRemove(name)} aria-label={[t("恢复询问"), title].join(" · ")}>
                    <Undo2 />
                    {t("恢复询问")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * 运行上限的数字输入：失焦时校验，超出范围在字段下方标红并写明范围；空值就是错误，不再变成 0（spec §9.5）。
 * 时长字段按分钟填（MINUTE_FIELDS），值仍是秒：输入框里的文字单独记着，免得「1.」这类正在输入的值被换算吞掉。
 */
export function RunLimitInput({ field, value, onChange, onBlur, error, readOnly, note }: { field: NumberField; value: string; onChange: (v: string) => void; onBlur?: () => void; error?: string; readOnly: boolean; note?: string }) {
  const spec = NUMBER_FIELDS[field];
  const minutes = MINUTE_FIELDS.has(field);
  const [text, setText] = useState(() => (minutes ? secondsToMinutes(value) : value));
  // 外部改了值（撤销、合并别人的改动、恢复版本）时跟上；自己输入的那份换算回去相同就不动
  useEffect(() => {
    if (minutes && minutesToSeconds(text) !== value) setText(secondsToMinutes(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, minutes]);
  const sec = Number(value);
  const now = minutes && value.trim() && Number.isFinite(sec) && sec > 0 ? t("现在是 {time}。", { time: readableSeconds(sec) }) : null;
  const help = [rangeHelp(field), now, note].filter(Boolean).join(" ");
  return (
    <FormField field={field} label={minutes ? t("{label}（分钟）", { label: FIELD_LABEL[field] }) : FIELD_LABEL[field]} help={help} error={error}>
      {(a) => (
        <Input
          {...a}
          type="number"
          inputMode={spec.integer && !minutes ? "numeric" : "decimal"}
          min={minutes ? Math.round((spec.min / 60) * 100) / 100 : spec.min}
          max={minutes ? spec.max / 60 : spec.max}
          step={minutes ? "any" : spec.step}
          value={minutes ? text : value}
          // 温度留空 = 不设，用模型默认值（走查 11 X1）
          placeholder={OPTIONAL_NUMBER_FIELDS.has(field) ? t("默认") : undefined}
          readOnly={readOnly}
          onChange={(e) => {
            if (!minutes) return onChange(e.target.value);
            setText(e.target.value);
            onChange(minutesToSeconds(e.target.value));
          }}
          onBlur={onBlur}
        />
      )}
    </FormField>
  );
}

/** 思考等级：模型不支持时 hint 写明。auto：Kumi 多一个「自动」（WP21，按问题决定要不要多想；选了具体档位就每次按它） */
export function ReasoningPick({ value, onChange, hint, readOnly, auto = false }: { value: string; onChange: (v: AgentConfig["reasoningLevel"]) => void; hint: string | null; readOnly: boolean; auto?: boolean }) {
  const help = auto
    ? t("选「自动」时，Kumi 按问题决定：对比、诊断、做方案这类要多想的先想一想再答，简单的直接答。选具体档位就每次都按它。")
    : t("回答前想得多深。越高越周全，但回答更慢、花费更多；会话里可以只对某一条消息调高。");
  return (
    <FormField field="reasoningLevel" label={FIELD_LABEL.reasoningLevel} help={hint ?? help}>
      {(a) => <Pick label={FIELD_LABEL.reasoningLevel} value={value} onChange={(v) => onChange(v as AgentConfig["reasoningLevel"])} options={auto ? [{ value: "auto", label: t("reasoning::自动") }, ...REASONING_OPTIONS] : REASONING_OPTIONS} {...a} {...readOnlyGuard(readOnly)} />}
    </FormField>
  );
}
