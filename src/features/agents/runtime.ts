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
  return [p.name, d.model, protocol, d.supportsReasoning ? t("推理模型") : null].filter(Boolean).join(" · ");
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
  if (providerId === "demo") return t("演示模型没有思考等级，这项不生效");
  const p = resources.find((r) => r.kind === "provider" && r.id === providerId);
  if (!p) return null;
  return (p.data as ProviderData)?.supportsReasoning ? null : t("这个模型连接不是推理模型，思考等级不生效。可以在「工作空间设置 → 模型连接」里换一个推理模型。");
}

export const REASONING_OPTIONS: { value: AgentConfig["reasoningLevel"]; label: string }[] = [
  { value: "off", label: t("toggle::关闭") },
  { value: "minimal", label: t("最少") },
  { value: "low", label: t("低") },
  { value: "medium", label: t("中") },
  { value: "high", label: t("高") },
  { value: "xhigh", label: t("极高") },
  { value: "max", label: t("最大") },
];

/**
 * 按分钟填的时长字段（数据里仍是秒）：运行时间上限、等你处理的时长上限。按秒填、旁边再写「现在是 6 小时」不直观
 * （设置清晰度走查 2026-10-09）。
 */
export const MINUTE_FIELDS: ReadonlySet<NumberField> = new Set<NumberField>(["timeoutSeconds", "approvalTimeoutSeconds"]);
/** 秒 → 输入框里的分钟数（最多两位小数，去掉末尾的 0） */
export const secondsToMinutes = (raw: string): string => {
  const n = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(n)) return raw;
  return String(Math.round((n / 60) * 100) / 100);
};
/** 输入框里的分钟数 → 秒（不是数字时原样返回，交给校验报错） */
export const minutesToSeconds = (raw: string): string => {
  const v = raw.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(v)) return raw;
  return String(Math.round(Number(v) * 60));
};

/** 数字字段的说明：先说它管什么、调了会怎样，再写范围。字段名不在这里，取自 FIELD_LABEL。 */
export function rangeHelp(field: NumberField): string {
  const { min, max } = NUMBER_FIELDS[field];
  switch (field) {
    case "maxTurns":
      return t("Agent 最多做几步（一步 = 想一次 + 调用这一步要用的工具）。范围 {min}–{max}。", { min, max });
    case "timeoutSeconds":
      return t("一次运行最多干多久，按分钟填，范围 {min}–{max}。等你确认或回答的时间不算。", { min: readableSeconds(min), max: readableSeconds(max) });
    case "approvalTimeoutSeconds":
      return t("Agent 请你确认或回答后最多等多久，按分钟填，范围 {min}–{max}。超时后这个操作按不同意处理、提问按没人回答处理，运行接着往下做。", { min: readableSeconds(min), max: readableSeconds(max) });
    case "temperature":
      return t("越低回答越稳定、每次越一致；越高越多变。留空 = 用模型默认值（推荐；Claude Sonnet 5 及更新的模型只接受默认值，填了也不会发送）。范围 {min}–{max}。", { min, max });
    case "maxTokens":
      return t("模型每一步最多写多长（按 token 计，1 个 token 约 1 个汉字）。长报告被截断时调大。范围 {min}–{max}。", { min, max });
    default:
      return t("范围 {min}–{max}。", { min, max });
  }
}

/**
 * 秒数的易读写法（运行时间上限的摘要、新建页的「权限 / 限制」行）：「6 小时」「2 小时 30 分」「3 分钟」「1 分 30 秒」「45 秒」。
 * 不是整数或 ≤ 0 时原样写「N 秒」。
 */
export function readableSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return t("{n} 秒", { n: sec });
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h && !m && !r) return t("{h} 小时", { h });
  if (h) return r ? t("{h} 小时 {m} 分 {s} 秒", { h, m, s: r }) : t("{h} 小时 {m} 分", { h, m });
  if (m && !r) return t("{m} 分钟", { m });
  if (m) return t("{m} 分 {s} 秒", { m, s: r });
  return t("{n} 秒", { n: r });
}
