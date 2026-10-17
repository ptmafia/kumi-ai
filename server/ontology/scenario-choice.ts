// 新建场景时撞上已有的同类场景（2026-10-14 晚复测 P1-2）：「+ → 新建本体 + 我想复盘 Meta 广告投放效果」，工作空间里已经有
// 「[走查] Meta 投放复盘」，Kumi 自己定了「在它基础上补」，第一张卡只问「这次想补哪些」，没有「新开」的选项。
// 规则：这个对话在新建场景（场景还没建）时，提问卡里说到了已有的场景，就必须带一个「新开一个场景」的选项；没有就退回，写明怎么改。
// 「说到已有场景」「新开」都看选项声明（x-kumi-option-role、x-kumi-scenario），不按选项文字认（语言无关设计 3.1，WP10：审计 #20 #55）；
// 判断本身是纯函数 newScenarioChoiceProblem（shared/ontology/decisions.ts），这里只取场景列表、写退回。
import type { ToolContext } from "../engine/tools";
import { listAssets } from "../assets/repo.ts";
import { ontologyData } from "./defs.ts";
import { pendingScenarioOf } from "./builder-tools.ts";
import { newScenarioChoiceProblem, type ScenarioRef } from "../../shared/ontology/decisions.ts";

/** ask_user 出卡前：新建场景时说到已有场景、却没给「新开」选项 → 退回说明（给模型）；否则 null */
export async function newScenarioChoiceRefusal(tc: ToolContext, q: { title: string; description?: string; form: unknown }): Promise<string | null> {
  const pending = await pendingScenarioOf(tc).catch(() => null);
  if (!pending) return null;
  const scenarios: ScenarioRef[] = (await listAssets(tc.ctx, { kinds: ["ontology"], withData: true }))
    .filter((a) => (a.summary as { layer?: string } | undefined)?.layer === "scenario")
    .map((a) => {
      let slug: string | undefined;
      try {
        slug = a.data ? ontologyData(a as never).slug : undefined;
      } catch {
        slug = undefined;
      }
      return { id: a.id, name: a.name, ...(slug ? { slug } : {}) };
    });
  const p = newScenarioChoiceProblem(q.form, [q.title, q.description ?? ""], scenarios);
  if (!p) return null;
  // i18n-ignore：给模型看的工具错误
  if (p.kind === "unresolved")
    return `选项写的 "x-kumi-scenario": ${JSON.stringify(p.ref)} 对不上这个工作空间里的任何场景：写已有场景的 id（${scenarios.slice(0, 8).map((s) => `${s.name} = ${s.id}`).join("；")}）。`;
  // i18n-ignore：给模型看的工具错误
  return (
    `这个对话在新建场景，这张卡说的是已有的场景「${p.hit.name}」，但没有给「新开一个场景」的选项——不要替用户定「在已有的上面补」。` +
    `改成先单选问一次「接着哪一套」：一个选项是接着完善「${p.hit.name}」（声明 "x-kumi-option-role": "existing_scenario", "x-kumi-scenario": ${JSON.stringify(p.hit.id)}），` +
    `一个选项是新开一个场景${pending.name ? `「${pending.name}」` : ""}（声明 "x-kumi-option-role": "new_scenario"），选项文字用用户的语言写，按你的判断标推荐；用户选了再往下问要补什么；用户在输入框里说了要新开或接着改时，照用户说的做。`
  );
}
