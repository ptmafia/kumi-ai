// 场景本体候选的英文写法（意图判断 ontology_pick 与交给主模型的候选说明用；设计 §3.4「候选用英文写说明，名称保留原文」，计划 WP16）。
// 多语言实测：用户用西语 / 韩语提问时，候选写中文只有 67.5%，写成英文回到 77.5%；为每种语言各维护一份不划算（泰文 token 是英文的 2.5 倍）。
//
// 从哪来：本体发布后按版本生成、存在 onto_versions.labels 里的多语言叫法（server/ontology/name-labels.ts，WP17）——
//   名称 = 场景名的英文叫法（条目 scenario，英文里的几种叫法最多 3 个用「 / 」连起来：「Double 11 / Singles' Day」），说明 = 场景说明的英文一句（条目 describe:scenario），叫法 = 候选覆盖的叫法（coversOf）各自的英文叫法
//   （指标、类型、触发词等条目的原名 → 英文第一个；没有英文叫法的照用原文）。运行时把这一版的叫法挂在 RuntimeUnit.labels 上，目录条目带着它（CatalogEntry.labels）。
//   重启后照样有，不再有进程内缓存；还没生成（刚发布、生成失败）时照用原文，由 name-labels.ts 在后台补。
import type { CatalogEntry } from "./summary.ts";
import { coversOf, type CandidateEn } from "../engine/decide/kinds/ontology-pick.ts";
import { DESCRIBE_REF, labelIn } from "../../shared/ontology/name-labels.ts";

type Source = Pick<CatalogEntry, "terms" | "labels">;

/** 这一版叫法里「原名 → 英文第一个叫法」（不含场景说明） */
function englishNames(labels: NonNullable<CatalogEntry["labels"]>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [ref, set] of Object.entries(labels.items)) {
    if (ref === DESCRIBE_REF) continue;
    const en = labelIn(set, "en");
    if (!en) continue;
    for (const name of (labels.src?.[ref] ?? "").split("\u0001")) if (name.trim() && !out.has(name.trim())) out.set(name.trim(), en);
  }
  return out;
}

/** 候选的英文写法（没有可用的英文时返回 undefined，照用原文）。workspaceId 不再用（叫法挂在条目上），保留参数免得调用方改动 */
export function candidateEn(_workspaceId: string, e: Source): CandidateEn | undefined {
  const l = e.labels;
  if (!l?.items) return undefined;
  const names = [...new Set((l.items.scenario?.en ?? []).map((x) => x.trim()).filter(Boolean))].slice(0, 3);
  const name = names.length ? names.join(" / ") : undefined;
  const description = l.items[DESCRIBE_REF]?.en?.[0]?.trim() || undefined;
  if (!name && !description) return undefined;
  const dict = englishNames(l);
  const covers = [...new Set(coversOf(e).map((w) => dict.get(w) ?? w))];
  return { ...(name ? { name } : {}), ...(description ? { description } : {}), ...(covers.length ? { covers } : {}) };
}
