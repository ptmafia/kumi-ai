/**
 * 验证规则的说明「说了做不到的事」（走查 12 N15）：验证规则只在录入、导入时检查（拦下或提醒），不会把数据排除出统计；
 * 公共本体里旧规则写着「测试单不算进效果统计」，而用到的度量并没有筛选，测试单实际仍算进指标——和页面说明「不会把数据排除出统计」矛盾。
 *
 * - claimsExclusion(text)：文字声称「不算进 / 不计入 / 排除出统计」（「不会把…排除」「仍算进去」这类否定不算）；
 * - unbackedExclusionClaim(c, def, core)：验证规则的说明 / 提示这么说，而作用类型上没有带筛选的度量（说法没有落地）。
 * 界面（规则与指令页签）在这样的规则下写明实际行为；保存时（change-set）退回新写的这类规则，让构建助手改成度量筛选。纯函数。
 */
import type { ConstraintDef, OntologyDef } from "./types.ts";

// i18n-ignore：用来匹配的词表，不是界面文案
const CLAIM = /(不算进|不计入|不算在|不纳入|不进入?统计|排除出|排除在|剔除出|统计时排除|exclude[sd]? from|left out of|集計から除外|集計に含め(ない|ず))/i;
// i18n-ignore：用来匹配的词表
const NEGATED = /(不会把?[^。；;]{0,12}(排除|剔除)|仍(然)?算|照样算|也算进|还是算|都算进|still (count|included)|含めたまま)/i;

/** 文字声称这些数据不算进统计 */
export function claimsExclusion(text: string | null | undefined): boolean {
  const s = (text ?? "").trim();
  return !!s && CLAIM.test(s) && !NEGATED.test(s);
}

/** 类型上有没有带筛选的度量（场景时也看公共本体的度量） */
function hasFilteredMeasure(type: string, def: Pick<OntologyDef, "measures">, core?: Pick<OntologyDef, "measures"> | null): boolean {
  const tail = (n: string) => n.slice(n.lastIndexOf(".") + 1);
  return [...(def.measures ?? []), ...(core?.measures ?? [])].some((m) => (m.on === type || tail(m.on) === tail(type)) && typeof m.filter === "string" && !!m.filter.trim());
}

/** 验证规则说「不算进统计」，但作用类型上没有带筛选的度量：说法没有落地，数据实际仍算进指标 */
export function unbackedExclusionClaim(c: Pick<ConstraintDef, "on" | "description" | "message"> & { title?: string }, def: Pick<OntologyDef, "measures">, core?: Pick<OntologyDef, "measures"> | null): boolean {
  if (typeof c.on !== "string" || !c.on) return false;
  if (![c.title, c.description, c.message].some((x) => claimsExclusion(typeof x === "string" ? x : ""))) return false;
  return !hasFilteredMeasure(c.on, def, core);
}
