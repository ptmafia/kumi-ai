import type { Run, Session } from "../../../shared/types";
import type { Turn } from "./types";
import { formatTokens } from "@/lib/format";
import { totalTokens } from "../../../shared/billing/credits.ts";
import { withSubagentUsage } from "../../../shared/run-usage.ts";
import { locale, t } from "@/lib/i18n";
import { formatUsageCredits } from "@/features/billing/format";
import { plainTitle } from "../../../shared/session-title.ts";

/**
 * 页头统计是整场会话的累计值（spec §7.1）；只有存在真实模型运行、且已经有用量时才显示 token，不显示成本。
 * 同一行的数字口径一致，都按整个会话（含没在显示的其他分支）：工具调用、tokens、费用是全部顶层运行的合计
 * （运行不记录属于哪条分支，按分支拆只能按时间猜，不可靠）；「轮」= 用户提问的次数（一问一答算一轮）=
 * 当前显示的用户消息数 + 其他分支上的提问数（otherBranches，来自会话详情）。
 * 不能用 run.turns：那是 agent 循环里模型被调用的次数（每次工具结果回来都会再调一次），一条提问用了两次工具就会显示「3 轮」。
 */
export function sessionStats(runs: Run[], turns: Pick<Turn, "user">[], otherBranches = 0) {
  const live = runs.some((r) => r.mode === "live");
  return {
    turns: turns.filter((x) => x.user).length + otherBranches,
    toolCalls: runs.reduce((a, r) => a + (r.toolCalls || 0), 0),
    // 还没有用量（运行刚开始、模型还没返回）时不显示，避免页头出现「0 tokens」
    // tokens 口径（走查 12 N14）：含缓存命中与缓存写入（totalTokens），与每条回复下面的 tokens、「用量」页一致；
    // Anthropic 的 inputTokens 不含缓存，只加输入 + 输出会把 28.7k 写成几十
    // 子 Agent（call_agent）的用量各自记在子运行上、不上卷：顶层运行带的 subagents 合计一并算进来（shared/run-usage.ts）
    tokens: live ? runs.reduce((a, r) => a + totalTokens(withSubagentUsage(r)), 0) || null : null,
    /** 模型费用（美元）：按连接单价累计，只算自带 Key 的运行（用 Kumi 模型的运行扣积分，不显示美元）；只有演示运行时为 null */
    cost: live ? runs.reduce((a, r) => a + ((u) => (u.credits > 0 ? 0 : u.cost))(withSubagentUsage(r)), 0) : null,
  };
}

/** 运行详情的「约 X 积分」（计费 B8，设计 7.3）：只在用 Kumi 模型（runs.credits > 0，毫积分）时有，自带 Key 与演示模型是 null */
export function runCreditsText(milli: number | null | undefined): string | null {
  const m = Number(milli) || 0;
  return m > 0 ? t("约 {n} 积分", { n: formatUsageCredits(m, locale()) }) : null;
}

/** 页头那一行统计的文字（宽屏在页头，窄屏在 ⋯ 菜单里） */
export function sessionStatsText(runs: Run[], turns: Pick<Turn, "user">[], otherBranches = 0): string {
  const stats = sessionStats(runs, turns, otherBranches);
  // 用 Kumi 模型扣的积分（毫积分，计费 B8）；pg 的 BIGINT 可能是字符串
  const credits = runs.reduce((a, r) => a + withSubagentUsage(r).credits, 0);
  return (
    t("{turns} 轮 · {tools} 次工具调用", { turns: stats.turns, tools: stats.toolCalls }) +
    // 用 Kumi 模型（扣积分）时写积分、不写 tokens（B11 通读：tokens 会让人以为按字收费）
    (stats.tokens !== null && !(credits > 0) ? ` · ${formatTokens(stats.tokens)} tokens` : "") +
    (credits > 0 ? ` · ${runCreditsText(credits)}` : "") +
    (stats.cost !== null && stats.cost > 0 ? ` · $${stats.cost < 0.01 ? stats.cost.toFixed(5) : stats.cost.toFixed(3)}` : "")
  );
}

/**
 * 标题以 bootstrap 为准：侧栏改名、自动命名后，bootstrap 刷新即生效；会话页自己加载的那份只作兜底。
 * staleBootName（M4）：页头就地改名成功时 bootstrap 里的旧名。改名后本地加载的那份已经就地更新；
 * bootstrap 还没刷新回来（仍是这个旧名）之前先显示本地的，不闪回旧名。
 */
export const sessionTitle = (fromBootstrap?: Session, loaded?: Session, staleBootName?: string | null) => {
  const name = (fromBootstrap && fromBootstrap.name !== staleBootName ? fromBootstrap.name : loaded?.name) ?? fromBootstrap?.name;
  // 以前存下的带 Markdown 符号的名字显示成纯文本（走查 K-41）
  return name ? plainTitle(name) || name : t("会话");
};
