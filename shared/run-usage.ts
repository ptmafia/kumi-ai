// 子 Agent 的用量汇总（pi-durable 迁移恢复批 V3）。
//
// durable 轨道下 call_agent 的子 Agent 跑在任务拥有的子会话里，用量各自计量：子运行行记它自己的 tokens / 成本 / 积分，
// 父运行行只记父运行自己的（不再上卷，避免同一份用量记两次）。父运行详情要看到「这次回答连同子 Agent 一共用了多少」，
// 服务端按 runs.parentRunId 把每个顶层运行下面（含多层委派）的子运行合计成 subagents，前端把它加进这次回答与会话页头的统计。

/** 一个顶层运行下面全部子 Agent 运行（含孙级）的用量合计 */
export type SubagentUsage = {
  /** 子 Agent 运行次数 */
  runs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** 模型费用（美元，按连接单价） */
  cost: number;
  /** 用 Kumi 模型扣的毫积分 */
  credits: number;
};

type UsageRow = {
  id: string;
  parentRunId?: string | null;
  inputTokens?: number | string | null;
  outputTokens?: number | string | null;
  cacheReadTokens?: number | string | null;
  cacheWriteTokens?: number | string | null;
  cost?: number | string | null;
  credits?: number | string | null;
};

const n = (v: unknown) => Number(v) || 0;

/** 按 parentRunId 把子运行（含多层委派）的用量合计到各自的顶层运行上；没有子运行的顶层运行不在结果里 */
export function subagentUsageByRoot(rows: readonly UsageRow[]): Map<string, SubagentUsage> {
  const parent = new Map<string, string>();
  for (const r of rows) if (r.parentRunId) parent.set(r.id, r.parentRunId);
  const rootOf = (id: string) => {
    let cur = id;
    for (let i = 0; i < 16 && parent.has(cur); i++) cur = parent.get(cur)!;
    return cur;
  };
  const out = new Map<string, SubagentUsage>();
  for (const r of rows) {
    if (!r.parentRunId) continue;
    const root = rootOf(r.id);
    const u = out.get(root) ?? { runs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0, credits: 0 };
    u.runs += 1;
    u.inputTokens += n(r.inputTokens);
    u.outputTokens += n(r.outputTokens);
    u.cacheReadTokens += n(r.cacheReadTokens);
    u.cacheWriteTokens += n(r.cacheWriteTokens);
    u.cost += n(r.cost);
    u.credits += n(r.credits);
    out.set(root, u);
  }
  return out;
}

/** 一次运行连同它的子 Agent 的用量（父运行自己的 + subagents）；没有 subagents 时就是它自己的 */
export function withSubagentUsage<R extends Omit<UsageRow, "id" | "parentRunId"> & { subagents?: SubagentUsage }>(r: R): {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number;
  credits: number;
} {
  const s = r.subagents;
  return {
    inputTokens: n(r.inputTokens) + (s?.inputTokens ?? 0),
    outputTokens: n(r.outputTokens) + (s?.outputTokens ?? 0),
    cacheReadTokens: n(r.cacheReadTokens) + (s?.cacheReadTokens ?? 0),
    cacheWriteTokens: n(r.cacheWriteTokens) + (s?.cacheWriteTokens ?? 0),
    cost: n(r.cost) + (s?.cost ?? 0),
    credits: n(r.credits) + (s?.credits ?? 0),
  };
}
