// 计量（计划 §A.7；B2）：每次模型请求 / 每段沙箱分钟写一行 usage_events，Kumi 模型同事务扣积分（B3 的 deduct）。B0 只有桩。
import type { UsageSource } from "../../shared/billing/types.ts";
import type { Resource } from "../../shared/types.ts";
import type { streamFor } from "../runtime.ts";
import { notImplemented } from "./stub.ts";

export type MeterInput = {
  workspaceId: string;
  userId: string;
  source: UsageSource;
  sourceRef?: string | null;
  runId?: string | null;
  agentId?: string | null;
  providerId: string | null;
  model: string | null;
  managed: boolean;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

/** 记一次模型用量；credits 是毫积分，out = 透支用光 */
export async function meterModelUsage(_m: MeterInput): Promise<{ eventId: string; credits: number; out: boolean }> {
  return notImplemented("meterModelUsage", "B2");
}

/** 记平台托管沙箱的分钟数（B6 调用） */
export async function meterSandboxMinutes(_m: { workspaceId: string; userId: string; runId?: string | null; sessionId: string; minutes: number }): Promise<{ eventId: string; out: boolean }> {
  return notImplemented("meterSandboxMinutes", "B2");
}

/** 成本（微美元），读 model_prices 缓存，按 at 时生效的价格 */
export function costMicros(_model: string, _usage: MeterInput["usage"], _at: number): number {
  return notImplemented("costMicros", "B2");
}

/** 启动时把 shared/billing/models.ts 的单价同步进 model_prices */
export async function syncModelPrices(): Promise<void> {
  return notImplemented("syncModelPrices", "B2");
}

/** 不经 harness 的三处（会话标题、Agent 起草、评估评判）用：包住 streamFor，结束时记用量 */
export function meteredStream(_provider: Resource, _meta: Omit<MeterInput, "usage" | "providerId" | "model" | "managed">): ReturnType<typeof streamFor> {
  return notImplemented("meteredStream", "B2");
}
