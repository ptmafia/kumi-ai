/**
 * 分群的时间段和条件要一致（真实模型走查 11 严重 4）：说明写「上个月订单金额超过 1000 的会员」，条件却是
 * sum(link.流水, 订单金额) > 1000（全部时间累计），卡上照着说明写了「上个月」，命中的人也不对。
 *
 * 看声明，不看标题和说明里的字眼（语言无关设计 3.1，WP10：审计 #64——「지난달」「el mes pasado」认不出）：
 * 分群的 window 声明看哪段时间——期间预设（metric() 不写期间时用它），或 "cumulative"（全部时间累计）。和 where 核对：
 * - 条件只有累计（沿关系的 sum / count 这类汇总，没有 metric() / daysInRow()）：要声明 window: "cumulative"——
 *   没声明退回（让模型确认「是累计」，或改成按期间算的 metric()）；声明了期间预设也退回（说的期间条件里没有）；
 * - 声明了期间预设、条件里却没有任何和时间有关的部分（只看属性）：退回（window 不起作用，说的期间和命中的人对不上）；
 * - 声明了 "cumulative"、条件里却有不写期间的 metric()（metric() 要一个期间）：退回。
 */
import { exprCalls, tryParseExpr, walkExpr, type Expr } from "../../../shared/ontology/expr.ts";
import type { ChangeOp, OntologyDef } from "../../../shared/ontology/types.ts";

const local = (n: string) => n.slice(n.indexOf(".") + 1);

/** 条件里有没有沿关系的累计汇总（sum / count / min / max，全部时间）；exists() 只问「有没有关联」，不算 */
function hasLinkAggregate(e: Expr): boolean {
  let found = false;
  walkExpr(e, (n) => {
    if (n.k === "agg" && n.fn !== "exists") found = true;
  });
  return found;
}

/** 这批变更里 window 和条件对不上的分群：给模型的退回说明；没有返回 null */
export function segmentPeriodRefusal(after: OntologyDef, changes: ChangeOp[]): string | null {
  const names = new Set(changes.filter((c) => c.kind === "segment" && c.op !== "remove").map((c) => c.name));
  const lines: string[] = [];
  for (const g of after.segments ?? []) {
    if (!names.has(g.name) && !names.has(local(g.name))) continue;
    const parsed = tryParseExpr(g.where);
    if (!("expr" in parsed)) continue;
    const calls = exprCalls(parsed.expr);
    const periodic = calls.metrics.length > 0 || calls.daysInRow.length > 0;
    const cumulative = hasLinkAggregate(parsed.expr);
    const w = g.window;
    // i18n-ignore：以下是给模型看的工具错误
    if (!periodic && cumulative && w !== "cumulative")
      lines.push(
        w === undefined
          ? `分群「${g.name}」的条件「${g.where}」只有沿关系的汇总（sum / count 是全部时间累计），没声明看哪段时间：本来就是累计的，在分群上写 "window": "cumulative"（标题、说明也写「累计」）；` +
              `要按期间算（例如上个月）就用指标写，例如 "metric('<指标名>', 'last_month') > 1000"，并把 window 写成那个期间。`
          : `分群「${g.name}」声明的 window 是 "${w}"，但条件「${g.where}」里没有期间（沿关系的 sum / count 是全部时间累计），卡上和命中的人都会和说的期间对不上。` +
              `要按期间算就用指标写，例如 "metric('<指标名>', '${w}') > 1000"；本来就是累计的，把 window 改成 "cumulative"，标题、说明也写「累计」。`,
      );
    else if (w !== undefined && w !== "cumulative" && !periodic && !cumulative)
      lines.push(`分群「${g.name}」声明的 window 是 "${w}"，但条件「${g.where}」里没有和时间有关的部分（只看属性），window 不起作用：要按期间筛就在条件里用 metric('<指标名>', '${w}')；不按时间筛就去掉 window。`);
    else if (w === "cumulative" && calls.metrics.some((m) => m.period === null))
      lines.push(`分群「${g.name}」声明的 window 是 "cumulative"，但条件「${g.where}」里的 metric() 没写期间（metric() 要一个期间）：在 metric() 里写期间（例如 metric('<指标名>', 'last_30_days')），或把 window 改成那个期间。`);
  }
  return lines.length ? `这批变更还不能保存：\n${lines.join("\n")}` : null;
}
