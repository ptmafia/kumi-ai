// Kumi 用的模型低于推荐水平时，在关键环节提示一句（fix/sp-speed-model；本体实测：Claude Sonnet 5.5 约 88% 正确，gemini-2.5-flash 约 46%，
// 差距几乎全在改口径、分析上传的表格、跨层级问数这几类多步工作上）。
//
// - 什么时候算「关键环节」（只看结构信号，不读用户原话）：
//     metric_change：这次运行调了改本体 / 口径的工具（提议本体变更、保存本体变更、新建场景本体）；
//     table：用户这一轮带了表格附件（csv / tsv / xlsx / xls，按文件名后缀与类型）；
//     multi_hop：计算指标被退回「不能按 X 分组」（问的是跨一层以上关系或别的数据源的维度）。
// - 模型够不够：shared/billing/models.ts meetsRecommended（目录里标了推荐的那一档；自带 Key 连接按上游模型名对目录，认不出也提示）。
// - 怎么提示：一条 run_notice（data.model，界面 ModelNoticeLine 按语言出一句话 +「换模型」，打开「Kumi 助手 → 默认模型」，
//   用户自己选，不替他换；没有改设置权限的人只写请所有者换）。同一会话同一种环节只提示一次，每次运行最多一次。
// - 不改模型看到的内容，不拦运行。
import type { Context } from "../store.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { catalogModelOf, meetsRecommended, recommendedModel } from "../../shared/billing/models.ts";

import type { ModelMoment, ModelNotice } from "../../shared/model-hint.ts";
export type { ModelMoment };

/** 表格附件（按名字后缀或类型认） */
// i18n-ignore：文件后缀与 MIME 类型（结构：与语言无关；没命中只是这一轮不提示换模型）
export const isTableUpload = (u: { name?: string; mimeType?: string }): boolean =>
  /\.(csv|tsv|xlsx|xls)$/i.test(String(u.name ?? "")) || /^(text\/csv|text\/tab-separated-values|application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)$/i.test(String(u.mimeType ?? ""));

/** 改本体 / 口径的工具（tool_started 里是可读标签，server/ontology/change-tools.ts ONTOLOGY_CHANGE_LABELS） */
export const METRIC_CHANGE_TOOLS = ["propose_ontology_changes", "save_ontology", "create_scenario"] as const;
/** 计算指标被退回「不能按 X 分组」（server/ontology/metrics.ts bad_group_by 的固定句式，模型看到的是中文原文） */
// i18n-ignore：认的是服务端自己写的固定报错句式，不是用户的话（结构；没命中只是这一轮不提示换模型）
export const isGroupByRefusal = (text: string): boolean => /不能按「[^」]{1,80}」分组/.test(text);

const shown = new Map<string, Set<ModelMoment>>();
const runsShown = new Set<string>();
const SESSIONS_MAX = 5000;

/** 这次运行 Kumi 用的模型（连接 + 模型名）够不够推荐水平；不够时给出提示里要写的两个名字，够或是演示模型返回 null */
export async function belowRecommended(ctx: Context, cfg: Pick<AgentConfig, "providerId" | "model">): Promise<{ current: string; recommended: string } | null> {
  const rec = recommendedModel();
  if (!rec || !cfg.providerId || cfg.providerId === "demo") return null;
  const { resource } = await import("../store.ts");
  const p = await resource({ ...ctx, role: "owner", system: true }, cfg.providerId, "provider").catch(() => null);
  if (!p) return null;
  const d = (p.data ?? {}) as { protocol?: string; model?: string; inherited?: unknown };
  // 沿用来的连接锁定来源的模型（server/provider-inherit.ts lockedModelId）；Kumi 模型按选的模型（空 = 平台默认）
  const model = d.inherited ? String(d.model ?? "") : cfg.model || String(d.model ?? "");
  if (meetsRecommended(model) === true) return null;
  const known = catalogModelOf(model);
  return { current: d.protocol === "kumi" && known ? known.label : p.name, recommended: rec.label };
}

/**
 * 关键环节到了：Kumi 的顶层运行、模型低于推荐时发一条提示（同一会话同一种环节一次、每次运行一次）。出错一律吞掉（只是提示）
 */
export async function noteModelMoment(ctx: Context, o: { runId: string; sessionId: string; cfg: Pick<AgentConfig, "providerId" | "model" | "system">; parentRunId?: string; moment: ModelMoment }): Promise<boolean> {
  try {
    if (o.cfg.system !== "kumi" || o.parentRunId || runsShown.has(o.runId)) return false;
    const seen = shown.get(o.sessionId);
    if (seen?.has(o.moment)) return false;
    const below = await belowRecommended(ctx, o.cfg);
    if (!below || runsShown.has(o.runId)) return false;
    runsShown.add(o.runId);
    if (runsShown.size > SESSIONS_MAX) runsShown.delete(runsShown.values().next().value!);
    shown.set(o.sessionId, new Set([...(seen ?? []), o.moment]));
    if (shown.size > SESSIONS_MAX) shown.delete(shown.keys().next().value!);
    const { emit } = await import("../runtime.ts");
    const model: ModelNotice = { moment: o.moment, ...below };
    // text 是落库的中文原文（旧前端、导出用）；界面按 data.model 用当前语言出字
    emit(ctx, o.runId, "run_notice", { tone: "info", text: `这一步对模型要求高，现在用的「${below.current}」可能出错；推荐换成 ${below.recommended}。`, model });
    return true;
  } catch (e) {
    console.warn("[model-hint] 没能提示：" + (e instanceof Error ? e.message : String(e)));
    return false;
  }
}

/** 测试用：清掉「已经提示过」的记录 */
export function _resetModelHints(): void {
  shown.clear();
  runsShown.clear();
}
