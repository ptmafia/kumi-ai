/**
 * 验证规则「说了做不到的事」（走查 12 N15；审计 #41）：验证规则只在录入、导入时检查（拦下或提醒），不会把数据排除出统计；
 * 公共本体里旧规则写着「测试单不算进效果统计」，而用到的度量并没有筛选，测试单实际仍算进指标——和页面说明「不会把数据排除出统计」矛盾。
 *
 * 规则的本意是不是「不算进统计」看结构标记 excludeFromStats（写规则的模型按意思声明，任何语言都一样），不再按说明文字认
 * （「테스트 주문은 통계에서 제외」这类说法以前认不出、能保存，数据仍算进指标）：
 * - unbackedExclusionClaim(c, def, core)：声明了 excludeFromStats，作用类型上却没有带筛选的度量（说法没有落地）。
 * 界面（规则与指令页签）在这样的规则下写明实际行为；保存时（change-set）退回这类规则，让搭建模式给度量加筛选。纯函数。
 */
import type { ConstraintDef, OntologyDef } from "./types.ts";

/** 类型上有没有带筛选的度量（场景时也看公共本体的度量） */
function hasFilteredMeasure(type: string, def: Pick<OntologyDef, "measures">, core?: Pick<OntologyDef, "measures"> | null): boolean {
  const tail = (n: string) => n.slice(n.lastIndexOf(".") + 1);
  return [...(def.measures ?? []), ...(core?.measures ?? [])].some((m) => (m.on === type || tail(m.on) === tail(type)) && typeof m.filter === "string" && !!m.filter.trim());
}

/** 验证规则声明了「不算进统计」（excludeFromStats），但作用类型上没有带筛选的度量：说法没有落地，数据实际仍算进指标 */
export function unbackedExclusionClaim(c: Pick<ConstraintDef, "on" | "excludeFromStats">, def: Pick<OntologyDef, "measures">, core?: Pick<OntologyDef, "measures"> | null): boolean {
  if (c.excludeFromStats !== true || typeof c.on !== "string" || !c.on) return false;
  return !hasFilteredMeasure(c.on, def, core);
}
