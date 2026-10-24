// Kumi 模型（平台托管）目录（计划 §A.3；设计 9.1）。单价是「微美元 / 百万 tokens」整数（$1 / M = 1,000,000）。
// 来源：调研 docs/research/2026-10-11-pricing-billing.md 第 2 节（DeepSeek Flash 取官方峰时价；Claude 缓存写 = 输入 × 1.25）；
// 调研没有的取 pi-ai 内置目录（@earendil-works/pi-ai providers/all，2026-10-11）的官方价；两处都没有的标 TODO(上线前核对)。
// 没有单独「缓存写」计价的上游，缓存写按输入价记（保守，不少收）。上线前逐个按官网复核（docs/LAUNCH-CHECKLIST.md）。
import { msg } from "../i18n/index.ts";
import type { ModelTier, PlanId } from "./types.ts";

export type Upstream = "deepseek" | "openrouter" | "anthropic" | "openai";
export type ManagedModel = {
  id: string;
  label: string;
  tier: ModelTier;
  upstream: Upstream;
  upstreamModel: string;
  api: "openai-completions" | "anthropic-messages" | "openai-responses";
  /** 微美元 / 百万 tokens */
  prices: { input: number; cacheRead: number; cacheWrite: number; output: number };
  contextWindow: number;
  /** 默认模型（恰好一个） */
  default?: boolean;
  reasoning?: boolean;
  images?: boolean;
};

/** $ / 百万 tokens → 微美元 / 百万 tokens（整数） */
const usd = (n: number) => Math.round(n * 1_000_000);
const p = (input: number, output: number, cacheRead: number, cacheWrite = input) => ({ input: usd(input), output: usd(output), cacheRead: usd(cacheRead), cacheWrite: usd(cacheWrite) });

export const MANAGED_MODELS: ManagedModel[] = [
  // ── 经济 ──
  { id: "deepseek-flash", label: "DeepSeek Flash", tier: "economy", upstream: "deepseek", upstreamModel: "deepseek-v4-flash", api: "openai-completions", prices: p(0.3, 1.2, 0.006), contextWindow: 1_000_000, reasoning: true },
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna", tier: "economy", upstream: "openai", upstreamModel: "gpt-5.6-luna", api: "openai-responses", prices: p(0.2, 1.2, 0.02, 0.25), contextWindow: 272_000, default: true, reasoning: true, images: true },
  // ── 标准 ──
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", tier: "standard", upstream: "openrouter", upstreamModel: "google/gemini-3.8-flash", api: "openai-completions", prices: p(0.75, 3.75, 0.075), contextWindow: 1_048_576, reasoning: true, images: true },
  { id: "claude-haiku-4.5", label: "Claude Haiku 4.5", tier: "standard", upstream: "anthropic", upstreamModel: "claude-haiku-4-5", api: "anthropic-messages", prices: p(1, 5, 0.1, 1.25), contextWindow: 200_000, reasoning: true, images: true },
  // ── 高级 ──
  // TODO(上线前核对)：Claude Sonnet 5.5 的上游模型名（单价按调研第 2 节）
  { id: "claude-sonnet-5.5", label: "Claude Sonnet 5.5", tier: "premium", upstream: "anthropic", upstreamModel: "claude-sonnet-5-5", api: "anthropic-messages", prices: p(2, 10, 0.2, 2.5), contextWindow: 1_000_000, reasoning: true, images: true },
  { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", tier: "premium", upstream: "openai", upstreamModel: "gpt-5.6-sol", api: "openai-responses", prices: p(4, 20, 0.4, 5), contextWindow: 272_000, reasoning: true, images: true },
  // ── 旗舰 ──
  // TODO(上线前核对)：Claude Opus 5.5 的上游模型名（单价按调研第 2 节）
  { id: "claude-opus-5.5", label: "Claude Opus 5.5", tier: "flagship", upstream: "anthropic", upstreamModel: "claude-opus-5-5", api: "anthropic-messages", prices: p(4, 20, 0.2, 5), contextWindow: 1_000_000, reasoning: true, images: true },
];

export const UPSTREAM_BASE_URL: Record<Upstream, string> = {
  deepseek: "https://api.deepseek.com",
  openrouter: "https://openrouter.ai/api/v1",
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
};

/** 上游 Key 只从这些平台环境变量读（硬约束 2 的唯一例外，只在 kumi 协议的 auth.resolve() 里现取） */
export const UPSTREAM_KEY_ENV: Record<Upstream, string> = {
  deepseek: "KUMI_MODEL_KEY_DEEPSEEK",
  openrouter: "KUMI_MODEL_KEY_OPENROUTER",
  anthropic: "KUMI_MODEL_KEY_ANTHROPIC",
  openai: "KUMI_MODEL_KEY_OPENAI",
};

/** 模型档位显示名（§D） */
export const TIER_LABEL: Record<ModelTier, string> = { economy: msg("经济"), standard: msg("标准"), premium: msg("高级"), flagship: msg("旗舰") };

const TIER_ESTIMATE: Record<ModelTier, number> = { economy: 6, standard: 21, premium: 60, flagship: 110 };
/** 模型选择框的「一次分析约 X 积分」参考值（设计 2.2 参考值表） */
export function tierEstimate(tier: ModelTier): number {
  return TIER_ESTIMATE[tier];
}

export const managedModel = (id: string): ManagedModel | undefined => MANAGED_MODELS.find((m) => m.id === id);

/** 「Kumi 模型」连接的 protocol（计划 §0.2 第 4、5 条） */
export const KUMI_PROTOCOL = "kumi";
/**
 * 「Kumi 模型」连接在资源列表里带的可选模型（resources(ctx, "provider") 返回的 data.models；B1）。
 * allowed：套餐档位是否允许（resources() 按工作空间的套餐算，credits.ts 的 modelTierAccess）；requires：不允许时升级到哪个套餐能用；
 * estimate：「一次分析约 X 积分」。
 */
export type KumiModelOption = { id: string; label: string; tier: ModelTier; estimate: number; allowed: boolean; images: boolean; requires?: PlanId };
