// 运行时 / 实例层按名字找条目（走查 11 X2）：读工具（describe_ontology、query_objects、compute_metric、分群、关系）
// 和写工具（propose_ontology_changes / save_ontology，shared/ontology/change-names.ts）用同一套规则——
// 全名、短名、误加了场景前缀的公共本体名都认；对上不止一个时报歧义并列出能写的全名（shared/ontology/names.ts 的 lookupKey）。
import { fail } from "../store";
import { lookupKey } from "../../shared/ontology/names.ts";

/**
 * 找到返回存的全名；找不到返回 null（调用方按自己的文案报「没有…」）；有歧义直接 400 ambiguous_name，列出候选。
 * titles：按标题、同义词也认的话给出（第一个当显示用的标题）。
 */
export function pickName<T>(map: ReadonlyMap<string, T>, name: string, titles?: (v: T) => (string | undefined)[]): string | null {
  const r = lookupKey(map, name, titles);
  if (r.ok) return r.name;
  if (r.reason === "ambiguous") fail(400, "「{name}」有歧义，可能是：{choices}。写全名区分", { name: String(name).slice(0, 80), choices: r.candidates.join("、") }, { code: "ambiguous_name", details: { candidates: r.candidates } });
  return null;
}
