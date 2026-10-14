// 每次运行展示过的表格卡片上的对象与数（同一标题重发的替换前一张；运行结束清掉）：show_card 记，运行保护核对正文里同一对象的数
// （shared/cards/card-text.ts，2026-10-14 走查 P0-2）。单独成模块，运行保护引用它不牵进卡片工具的依赖。
import { onRunFinished } from "../run-hooks";
import type { CardFacts } from "../../../shared/cards/card-text.ts";

const factsByRun = new Map<string, Map<string, CardFacts>>();
onRunFinished((e) => {
  factsByRun.delete(e.runId);
});

export function noteCardFacts(runId: string, facts: CardFacts): void {
  if (!runId) return;
  const m = factsByRun.get(runId) ?? new Map<string, CardFacts>();
  m.set(facts.title, facts);
  factsByRun.set(runId, m);
  if (factsByRun.size > 500) factsByRun.delete(factsByRun.keys().next().value as string);
}

export const cardFactsOfRun = (runId: string): CardFacts[] => [...(factsByRun.get(runId)?.values() ?? [])];
