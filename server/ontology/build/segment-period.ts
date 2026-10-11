/**
 * 分群的说法和条件要一致（真实模型走查 11 严重 4）：说明写「上个月订单金额超过 1000 的会员」，条件却是
 * sum(link.流水, 订单金额) > 1000（全部时间累计），卡上照着说明写了「上个月」，命中的人也不对。
 * 标题或说明里写了期间（上个月、本周、最近 7 天……），条件里却没有按期间算的 metric() / daysInRow()：退回，给按期间写的改法。
 */
import { exprCalls, tryParseExpr } from "../../../shared/ontology/expr.ts";
import type { ChangeOp, OntologyDef } from "../../../shared/ontology/types.ts";

// i18n-ignore：用来匹配的词表，不是界面文案
const PERIOD_WORDS = /(上个?月|本月|这个月|上周|本周|这周|上个星期|这个星期|最近\s*\d+\s*天|近\s*\d+\s*天|过去\s*\d+\s*天|昨天|今天|今年|去年|本季度|上季度|last (?:month|week|\d+ days)|this (?:month|week))/i;

const local = (n: string) => n.slice(n.indexOf(".") + 1);

/** 这批变更里说法带期间、条件却不按期间算的分群：给模型的退回说明；没有返回 null */
export function segmentPeriodRefusal(after: OntologyDef, changes: ChangeOp[]): string | null {
  const names = new Set(changes.filter((c) => c.kind === "segment" && c.op !== "remove").map((c) => c.name));
  const lines: string[] = [];
  for (const g of after.segments ?? []) {
    if (!names.has(g.name) && !names.has(local(g.name))) continue;
    const said = [g.title, g.description].filter(Boolean).join(" ");
    const word = said.match(PERIOD_WORDS)?.[0];
    if (!word) continue;
    const parsed = tryParseExpr(g.where);
    if (!("expr" in parsed)) continue;
    const calls = exprCalls(parsed.expr);
    if (calls.metrics.length || calls.daysInRow.length) continue;
    // i18n-ignore：给模型看的工具错误
    lines.push(
      `分群「${g.name}」的标题或说明写了「${word}」，但条件「${g.where}」里没有期间（沿关系的 sum / count 是全部时间累计），卡上和命中的人都会和说法对不上。` +
        `要按期间算就用指标写，例如 "metric('<指标名>', 'last_month') > 1000"（期间也可以写在分群的 window 里）；本来就是累计的，就把标题、说明改成「累计」。`,
    );
  }
  return lines.length ? `这批变更还不能保存：\n${lines.join("\n")}` : null;
}
