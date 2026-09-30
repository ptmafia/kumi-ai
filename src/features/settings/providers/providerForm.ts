import type { OpenRouterModel, Resource } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";

/** 模型连接（spec §12.2、基线 §6）：列表标签与抽屉表单。数字字段在表单里存文本，保存时才转成数字，清空不会变成 0。 */
export type Protocol = "openai" | "anthropic" | "openrouter";
export const PROTOCOL_LABEL: Record<Protocol, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic", openrouter: "OpenRouter" };
export const PROTOCOL_OPTIONS: { value: Protocol; label: string }[] = [
  { value: "openai", label: "OpenAI / OpenAI 兼容接口" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "openrouter", label: "OpenRouter" },
];
export const BASE_URL: Record<Protocol, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
};

export type ProviderDraft = {
  name: string;
  protocol: Protocol;
  baseUrl: string;
  model: string;
  secret: string;
  contextWindow: string;
  inputCost: string;
  outputCost: string;
  cacheRetention: "short" | "long" | "none";
  maxRetries: string;
  supportsReasoning: boolean;
  supportsImages: boolean;
};
export type ProviderField = keyof ProviderDraft;
export type ProviderErrors = Partial<Record<ProviderField, string>>;
/** 会出错的字段按页面顺序排列，值是控件的 DOM id：点「保存」时聚焦第一个出错的字段。 */
export const PROVIDER_FIELD_DOM: [ProviderField, string][] = [
  ["name", "provider-name"],
  ["baseUrl", "provider-baseurl"],
  ["model", "provider-model"],
  ["secret", "provider-secret"],
  ["contextWindow", "provider-context"],
  ["inputCost", "provider-input-cost"],
  ["outputCost", "provider-output-cost"],
  ["maxRetries", "provider-max-retries"],
];

/**
 * 能不能提交（与 connections/form.ts 的 canSubmitConnection 同一套判断）：抽屉没有打开（包括正在播退场动画）、
 * 只读、正在保存/测试、或已有连接但没有改动时，按 Enter 或点「保存」都不该发起请求；这条连接在别处被删掉了
 * （终审 I1）时，抽屉留着草稿，但不能再提交。ProviderDrawer 的 onSubmit 和「保存」按钮的 disabled 共用这个判断。
 */
export function canSubmitProvider(state: { deletedElsewhere: boolean; readOnly: boolean; busy: boolean; open: boolean; hasResource: boolean; dirty: boolean }): boolean {
  return state.open && !state.deletedElsewhere && !state.readOnly && !state.busy && (!state.hasResource || state.dirty);
}

const protocolOf = (v: unknown): Protocol => (v === "anthropic" || v === "openrouter" ? v : "openai");

export function providerDraftFrom(r: Resource | null): ProviderDraft {
  const d = r?.data ?? {};
  return {
    name: r?.name ?? "",
    protocol: protocolOf(d.protocol),
    baseUrl: d.baseUrl ?? BASE_URL.openai,
    model: d.model ?? "",
    secret: "",
    contextWindow: String(d.contextWindow ?? 128000),
    inputCost: String(d.inputCost ?? 0),
    outputCost: String(d.outputCost ?? 0),
    cacheRetention: d.cacheRetention === "long" || d.cacheRetention === "none" ? d.cacheRetention : "short",
    maxRetries: String(d.maxRetries ?? 2),
    supportsReasoning: !!d.supportsReasoning,
    supportsImages: !!d.supportsImages,
  };
}

/** 只有新建时，切换协议会覆盖 Base URL（基线 §6）。 */
export function withProtocol(d: ProviderDraft, protocol: Protocol, isNew: boolean): ProviderDraft {
  return isNew ? { ...d, protocol, baseUrl: BASE_URL[protocol] } : { ...d, protocol };
}

/** 模型 ID 精确匹配 OpenRouter 目录里的某一项时，自动填上下文窗口（基线 §6）。 */
export function withModel(d: ProviderDraft, model: string, catalogue: OpenRouterModel[]): ProviderDraft {
  const hit = d.protocol === "openrouter" ? catalogue.find((m) => m.id === model) : undefined;
  return hit?.contextWindow ? { ...d, model, contextWindow: String(hit.contextWindow) } : { ...d, model };
}

const INT = /^\d+$/;
const DECIMAL = /^\d+(\.\d+)?$/;
function num(text: string, { min, max, integer }: { min: number; max: number; integer: boolean }): number | null {
  const t = text.trim();
  if (!(integer ? INT : DECIMAL).test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}
const RANGE = {
  contextWindow: { min: 4096, max: 2000000, integer: true },
  inputCost: { min: 0, max: 10000, integer: false },
  outputCost: { min: 0, max: 10000, integer: false },
  maxRetries: { min: 0, max: 5, integer: true },
} as const;
const RANGE_TEXT: Record<keyof typeof RANGE, string> = {
  contextWindow: "请输入 4096 到 2000000 之间的整数",
  inputCost: "请输入 0 到 10000 之间的数字",
  outputCost: "请输入 0 到 10000 之间的数字",
  maxRetries: "请输入 0 到 5 之间的整数",
};

/** 与服务端 providerSchema 一致的校验；没有已存密钥时 API Key 必填（基线 §6）。 */
export function validateProvider(d: ProviderDraft, { hasSecret }: { hasSecret: boolean }): ProviderErrors {
  const e: ProviderErrors = {};
  if (!d.name.trim()) e.name = "请输入连接名称";
  else if (d.name.trim().length > 80) e.name = "名称最多 80 个字";
  if (!d.baseUrl.trim()) e.baseUrl = "请输入 Base URL";
  else if (!/^https?:\/\//i.test(d.baseUrl.trim())) e.baseUrl = "Base URL 要以 http:// 或 https:// 开头";
  if (!d.model.trim()) e.model = "请输入模型 ID";
  else if (d.model.trim().length > 200) e.model = "模型 ID 最多 200 个字符";
  if (!hasSecret && !d.secret.trim()) e.secret = "请填写 API Key；无密钥的本地兼容服务可以填 local";
  for (const k of Object.keys(RANGE) as (keyof typeof RANGE)[]) if (num(d[k], RANGE[k]) === null) e[k] = RANGE_TEXT[k];
  return e;
}

export function toProviderPayload(d: ProviderDraft) {
  return {
    kind: "provider" as const,
    name: d.name.trim(),
    data: {
      protocol: d.protocol,
      baseUrl: d.baseUrl.trim(),
      model: d.model.trim(),
      contextWindow: Number(d.contextWindow),
      inputCost: Number(d.inputCost),
      outputCost: Number(d.outputCost),
      cacheRetention: d.cacheRetention,
      supportsReasoning: d.supportsReasoning,
      supportsImages: d.supportsImages,
      maxRetries: Number(d.maxRetries),
    },
    // 留空表示保持原密钥（基线 §6）
    ...(d.secret.trim() ? { secret: d.secret.trim() } : {}),
  };
}

/** "128k 上下文"（spec §12.2 新增）。 */
export const contextLabel = (n: number) => `${Math.round(n / 1000)}k 上下文`;

export function providerPills(r: Resource): Pill[] {
  const d = r.data ?? {};
  return [
    { tone: "neutral", icon: null, label: PROTOCOL_LABEL[protocolOf(d.protocol)] },
    r.hasSecret ? { tone: "ok", icon: "shield", label: "密钥已加密保存" } : { tone: "warn", icon: "alert", label: "尚未设置密钥" },
    ...(d.supportsReasoning ? [{ tone: "neutral" as const, icon: null, label: "推理" }] : []),
    ...(d.supportsImages ? [{ tone: "neutral" as const, icon: null, label: "图片" }] : []),
    { tone: "neutral", icon: null, label: contextLabel(d.contextWindow ?? 128000) },
  ];
}

/** 测试成功："连接成功：" + 回复的前 70 个字（基线 §6）。 */
export const testSuccessText = (message: string) => `连接成功：${message.slice(0, 70)}`;
export const testFailureText = (message: string) => `连接测试失败：${message}，请检查 Base URL、API Key 与网络连通性`;
