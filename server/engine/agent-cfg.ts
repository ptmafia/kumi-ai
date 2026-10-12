// 工具里读「当前 Agent 的配置」的唯一入口（单一主助手计划 §0.2-1）：
// 主助手 Kumi 的有效配置是运行开始时按发起人权限算出来的（server/engine/kumi.ts resolveKumiConfig），放在 tc.effectiveCfg；
// 行上存的只是不随用户变化的部分（技能、集成、本体等列表是空的）。所以编译期门控与执行时复核一律读 agentCfgOf(tc)：
// 有有效配置用它，否则照旧每次重读 Agent 行（运行期间改了配置、撤销了权限，下一次调用就生效）。
import { resource, type Context } from "../store";
import type { AgentConfig } from "../../shared/types.ts";

export type AgentCfgSource = { ctx: Context; agentId: string; effectiveCfg?: AgentConfig };

export async function agentCfgOf(tc: AgentCfgSource): Promise<AgentConfig> {
  if (tc.effectiveCfg) return tc.effectiveCfg;
  return (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
}
