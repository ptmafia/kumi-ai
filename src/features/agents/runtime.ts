/** "模型与运行"分区的纯函数（spec §9.2）：模型连接选项、推理档位提示、数字字段的单位与说明（字段名取自 FIELD_LABEL）。 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { NUMBER_FIELDS, type NumberField } from "./model";

/** 协议显示名，与设置页一致（基线 §6） */
export const PROTOCOL_LABEL: Record<string, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic", openrouter: "OpenRouter" };
export const DEMO_OPTION = { value: "demo", label: "演示模型 · 固定流程，无真实模型调用" };

type ProviderData = { model?: string; protocol?: string; supportsReasoning?: boolean };

/** 选项里显示协议，以及是否支持推理（spec §9.2）。 */
export function providerLabel(p: Resource): string {
  const d = (p.data ?? {}) as ProviderData;
  const protocol = d.protocol ? (PROTOCOL_LABEL[d.protocol] ?? d.protocol) : "";
  return [p.name, d.model, protocol, d.supportsReasoning ? "支持推理" : "不支持推理"].filter(Boolean).join(" · ");
}

/** 演示模型排第一；所选连接已被删除时留一个占位选项，否则下拉框显示成空白（校验会提示重新选择）。 */
export function providerOptions(resources: Resource[], currentId: string): { value: string; label: string }[] {
  const opts = [DEMO_OPTION, ...resources.filter((r) => r.kind === "provider").map((p) => ({ value: p.id, label: providerLabel(p) }))];
  if (currentId !== "demo" && !opts.some((o) => o.value === currentId)) opts.push({ value: currentId, label: "已删除的模型连接" });
  return opts;
}

/** 推理档位只在连接标了 supportsReasoning 时生效（基线 §3 ⚠）：不生效时提示，控件仍然可以设置。 */
export function reasoningHint(providerId: string, resources: Resource[]): string | null {
  if (providerId === "demo") return "演示模型不使用推理，档位不会生效";
  const p = resources.find((r) => r.kind === "provider" && r.id === providerId);
  if (!p) return null;
  return (p.data as ProviderData)?.supportsReasoning ? null : "此模型连接不支持推理，档位不会生效";
}

export const REASONING_OPTIONS: { value: AgentConfig["reasoningLevel"]; label: string }[] = [
  { value: "off", label: "关闭" },
  { value: "minimal", label: "最少" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "很高" },
  { value: "max", label: "最大" },
];

/** 数字字段的单位与说明（文案沿用旧编辑器，AgentEditor.tsx:690-790）。字段名不在这里，取自 FIELD_LABEL。 */
export const NUMBER_HELP: Record<NumberField, { unit?: string; text?: string }> = {
  maxTurns: { text: "一轮包含一次模型响应及其工具调用。" },
  maxTokens: {},
  timeoutSeconds: { unit: "秒", text: "包含等待工具确认的时间。" },
  approvalTimeoutSeconds: { unit: "秒", text: "超过后只终止这一个待批动作，运行继续。" },
  temperature: { text: "模型支持时生效，较低值更稳定。" },
};

export function rangeHelp(field: NumberField): string {
  const s = NUMBER_FIELDS[field];
  const h = NUMBER_HELP[field];
  return `范围 ${s.min}–${s.max}${h.unit ? ` ${h.unit}` : ""}。${h.text ?? ""}`;
}
