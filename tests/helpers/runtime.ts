// 双轨（迁移计划 §5.2：KUMI_RUNTIME=durable 开关只在运行批存在，收尾批删除）：
// 只验证旧运行时内部实现（AgentHarness 注册表、lane、JSONL、崩溃落定、子 lane、navigateTree、pi TelemetryContext）的用例，
// 在 durable 轨道下跳过，并写明由哪一批在新运行时下重做 / 删除。
export const durableTrack = (): boolean => process.env.KUMI_RUNTIME === "durable";

/** 旧运行时专属：durable 轨道跳过（reason 写清哪一批接手） */
export function oldRuntimeOnly(reason: string): { skip: string | false } {
  return { skip: durableTrack() ? `旧运行时专属（${reason}）` : false };
}
