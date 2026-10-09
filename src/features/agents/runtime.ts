/** "模型与运行"分区的纯函数（spec §9.2）：模型连接选项、推理档位提示、数字字段的单位与说明（字段名取自 FIELD_LABEL）。 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { t } from "@/lib/i18n";
import { NUMBER_FIELDS, type NumberField } from "./model";
import { pickDefaultProvider } from "../../../shared/default-model.ts";

/** 协议显示名，与设置页一致（基线 §6） */
export const PROTOCOL_LABEL: Record<string, string> = { openai: t("OpenAI 兼容"), anthropic: "Anthropic", openrouter: "OpenRouter" };
const DEMO_OPTION = { value: "demo", label: t("演示模型 · 固定流程，无真实模型调用") };

type ProviderData = { model?: string; protocol?: string; supportsReasoning?: boolean };

/** 选项里显示协议，以及是否支持推理（spec §9.2）。 */
export function providerLabel(p: Resource): string {
  const d = (p.data ?? {}) as ProviderData;
  const protocol = d.protocol ? (PROTOCOL_LABEL[d.protocol] ?? d.protocol) : "";
  return [p.name, d.model, protocol, d.supportsReasoning ? t("支持推理") : t("不支持推理")].filter(Boolean).join(" · ");
}

/** 演示模型排第一；所选连接已被删除时留一个占位选项，否则下拉框显示成空白（校验会提示重新选择）。 */
export function providerOptions(resources: Resource[], currentId: string, defaultId?: string | null): { value: string; label: string }[] {
  const providers = resources.filter((r) => r.kind === "provider");
  const def = pickDefaultProvider(providers, defaultId)?.id;
  const opts = [DEMO_OPTION, ...providers.map((p) => ({ value: p.id, label: p.id === def ? t("{label} · 工作空间默认", { label: providerLabel(p) }) : providerLabel(p) }))];
  if (currentId !== "demo" && !opts.some((o) => o.value === currentId)) opts.push({ value: currentId, label: t("已删除的模型连接") });
  return opts;
}

/** 推理档位只在连接标了 supportsReasoning 时生效（基线 §3 ⚠）：不生效时提示，控件仍然可以设置。 */
export function reasoningHint(providerId: string, resources: Resource[]): string | null {
  if (providerId === "demo") return t("演示模型不使用推理，档位不会生效");
  const p = resources.find((r) => r.kind === "provider" && r.id === providerId);
  if (!p) return null;
  return (p.data as ProviderData)?.supportsReasoning ? null : t("这个模型连接不支持推理，档位不会生效");
}

export const REASONING_OPTIONS: { value: AgentConfig["reasoningLevel"]; label: string }[] = [
  { value: "off", label: t("toggle::关闭") },
  { value: "minimal", label: t("最少") },
  { value: "low", label: t("低") },
  { value: "medium", label: t("中") },
  { value: "high", label: t("高") },
  { value: "xhigh", label: t("很高") },
  { value: "max", label: t("最大") },
];

/** 数字字段的范围说明（文案沿用旧编辑器，AgentEditor.tsx:690-790）：范围、单位与说明写成一整句。字段名不在这里，取自 FIELD_LABEL。 */
export function rangeHelp(field: NumberField): string {
  const { min, max } = NUMBER_FIELDS[field];
  switch (field) {
    case "maxTurns":
      return t("范围 {min}–{max}。一轮包含一次模型响应及其工具调用。", { min, max });
    case "timeoutSeconds":
      return t("范围 {min}–{max} 秒。包含等待工具确认的时间。", { min, max });
    case "approvalTimeoutSeconds":
      return t("范围 {min}–{max} 秒。超过后只终止这一个等待确认的动作，运行继续。", { min, max });
    case "temperature":
      return t("范围 {min}–{max}。模型支持时生效，较低值更稳定。", { min, max });
    default:
      return t("范围 {min}–{max}。", { min, max });
  }
}
