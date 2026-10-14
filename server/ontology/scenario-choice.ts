// 新建场景时撞上已有的同类场景（2026-10-14 晚复测 P1-2）：「+ → 新建本体 + 我想复盘 Meta 广告投放效果」，工作空间里已经有
// 「[走查] Meta 投放复盘」，Kumi 自己定了「在它基础上补」，第一张卡只问「这次想补哪些」，没有「新开」的选项。
// 规则：这个对话在新建场景（场景还没建）时，提问卡里说到了已有的场景，就必须带一个「新开一个场景」的选项；没有就退回，写明怎么改。
import type { ToolContext } from "../engine/tools";
import { listAssets } from "../assets/repo.ts";
import { pendingScenarioOf } from "./builder-tools.ts";

const norm = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

/** 「新开 / 新建一个场景」这类选项（三语） */
export const NEW_SCENARIO_OPTION = /新(开|建)[^，。,.]{0,8}场景|另(开|建)[^，。,.]{0,8}场景|\bnew scenario\b|\bstart (a )?new\b|新しい(シナリオ|場面)|新規(シナリオ|作成)/i;

type Opt = { const?: unknown; title?: unknown; description?: unknown };
type Field = { title?: unknown; description?: unknown; oneOf?: Opt[]; items?: { oneOf?: Opt[] } };

/** 表单里所有选项的文字（标题 + 说明） */
function optionTexts(schema: unknown): string[] {
  const props = ((schema as { properties?: Record<string, Field> } | null)?.properties ?? {}) as Record<string, Field>;
  const out: string[] = [];
  for (const f of Object.values(props)) for (const o of [...(f?.oneOf ?? []), ...(f?.items?.oneOf ?? [])]) out.push([o.title, o.description].filter((x) => typeof x === "string").join(" "));
  return out;
}

/** 表单与标题、说明里说到的已有场景名（纯函数） */
export function existingScenarioMentioned(text: string, names: string[]): string | null {
  const t = norm(text);
  return names.find((n) => norm(n).length >= 2 && t.includes(norm(n))) ?? null;
}

/** 有没有「新开一个场景」的选项（纯函数） */
export const hasNewScenarioOption = (schema: unknown): boolean => optionTexts(schema).some((t) => NEW_SCENARIO_OPTION.test(t));

/** ask_user 出卡前：新建场景时说到已有场景、却没给「新开」选项 → 退回说明（给模型）；否则 null */
export async function newScenarioChoiceRefusal(tc: ToolContext, q: { title: string; description?: string; form: unknown }): Promise<string | null> {
  const pending = await pendingScenarioOf(tc).catch(() => null);
  if (!pending) return null;
  const scenarios = (await listAssets(tc.ctx, { kinds: ["ontology"] })).filter((a) => (a.summary as { layer?: string } | undefined)?.layer === "scenario").map((a) => a.name);
  if (!scenarios.length) return null;
  const props = Object.values(((q.form as { properties?: Record<string, Field> } | null)?.properties ?? {}) as Record<string, Field>);
  const text = [q.title, q.description ?? "", ...props.flatMap((f) => [f?.title, f?.description].filter((x): x is string => typeof x === "string")), ...optionTexts(q.form)].join("\n");
  const hit = existingScenarioMentioned(text, scenarios);
  if (!hit || hasNewScenarioOption(q.form)) return null;
  // i18n-ignore：给模型看的工具错误
  return (
    `这个对话在新建场景，这张卡说的是已有的场景「${hit}」，但没有给「新开一个场景」的选项——不要替用户定「在已有的上面补」。` +
    `改成先单选问一次「接着哪一套」：选项写「接着完善场景「${hit}」」和「新开一个场景${pending.name ? `「${pending.name}」` : ""}」（按你的判断标推荐），用户选了再往下问要补什么；用户在输入框里说了要新开或接着改时，照用户说的做。`
  );
}
