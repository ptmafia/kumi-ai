// 多语言评估集的场景目录与快速通道目录（E-decide-pick / route 用；与 eval/jev-decisions 的 data-a-ontology.ts、data-b-routing.ts 一致）。
// 目录：门槛种子里的 3 个真实场景（双 11 投放、618 投放、会员积分）+ 9 个补写的场景，共 12 个（R9 条件「候选最多 12 个」的上限），
// 故意放进易混的几对（双 11 / 黑五都在 11 月，会员积分 / 会员复购都按等级）。
import type { CatalogEntry } from "../../ontology/summary.ts";
import type { FastMetricEntry } from "../../../shared/fast-answer.ts";

/** segments：分群的叫法（门槛种子里双 11 的「高潜活动」、会员积分的「高价值会员」）；kind：结构标记（promo = 某次促销活动的复盘） */
export type Scenario = { slug: string; title: string; description: string; triggers: string[]; words: string[]; segments?: string[]; kind?: "promo" };
export const SCENARIOS: Scenario[] = [
  {"slug": "double11", "title": "双 11 投放", "description": "2025 年双 11 大促（11/1–11/11）的广告投放复盘。", "triggers": ["双 11", "双11", "大促"], "segments": ["高潜活动", "高潜力活动", "重点活动", "ROAS 连续 3 天低于 1.5"], "kind": "promo", "words": ["双 11 广告活动", "双 11 活动", "大促广告活动", "活动", "双 11 每日投放", "每日花费", "投放数据", "花费", "广告花费", "消耗", "ROAS（平台口径）", "ROAS", "ROI", "投产比", "广告支出回报", "平台 ROAS", "ROAS（归因口径）", "归因 ROAS", "店铺口径 ROAS"]},
  {"slug": "promo618", "title": "618 投放", "description": "2026 年 618 大促（6 月 1 日至 18 日）的广告投放复盘：10 个广告活动的花费与 ROAS（平台口径）。", "triggers": ["618", "年中大促"], "kind": "promo", "words": ["618 广告活动", "618 活动", "618 大促广告活动", "活动", "618 每日投放", "每日花费", "投放数据", "花费", "广告花费", "消耗", "ROAS（平台口径）", "ROAS", "ROI", "投产比", "广告支出回报", "平台 ROAS"]},
  {"slug": "points", "title": "会员积分", "description": "会员积分的获得与兑换、各等级会员的订单金额。", "triggers": ["积分兑换量", "人均订单金额", "人均消费"], "segments": ["高价值会员", "高消费会员"], "words": ["会员", "会员名单", "用户", "积分流水", "积分记录", "兑换积分合计", "积分兑换量", "人均订单金额（÷ 有订单的会员人数）", "人均订单金额", "人均消费", "人均兑换积分（÷ 有兑换的会员人数）", "人均兑换积分", "人均兑换"]},
  {"slug": "xhs_kol", "title": "小红书达人种草", "description": "小红书达人种草投放的复盘：每个达人的笔记曝光、互动和带来的成交。", "triggers": ["小红书", "达人", "种草"], "words": ["达人", "博主", "笔记", "曝光", "互动", "成交"]},
  {"slug": "member_repurchase", "title": "会员复购", "description": "按会员等级看复购率和客单价。", "triggers": ["复购", "回购", "老客"], "words": ["会员订单", "复购率", "客单价", "会员等级"]},
  {"slug": "google_search", "title": "Google 搜索广告", "description": "Google Ads 搜索广告系列每天的花费、转化和关键词表现。", "triggers": ["搜索广告", "关键词"], "words": ["搜索广告系列", "关键词", "花费", "转化", "CPA", "点击"]},
  {"slug": "shopify_orders", "title": "店铺订单", "description": "Shopify 店铺每天的订单数、客单价和销售额。", "triggers": ["订单", "客单价", "GMV"], "words": ["订单", "订单数", "客单价", "销售额"]},
  {"slug": "inventory", "title": "库存", "description": "各商品、各配色的可售库存与缺货情况。", "triggers": ["库存", "缺货", "SKU"], "words": ["商品", "配色", "可售库存", "库存"]},
  {"slug": "live_commerce", "title": "直播带货", "description": "抖音直播间各主播的带货 GMV、坑位费和订单。", "triggers": ["直播", "主播", "坑位费"], "words": ["主播", "直播间", "GMV", "坑位费", "订单数"]},
  {"slug": "site_traffic", "title": "网站访问", "description": "官网的会话数、独立用户、跳出率与落地页。", "triggers": ["网站", "落地页", "跳出率"], "words": ["会话数", "独立用户", "跳出率", "浏览量", "落地页"]},
  {"slug": "customer_service", "title": "客服工单", "description": "客服工单量、首次响应时长和差评原因。", "triggers": ["客服", "工单", "差评"], "words": ["工单", "工单量", "响应时长", "差评"]},
  {"slug": "blackfriday", "title": "黑五海外投放", "description": "2025 年黑五（Black Friday，11/28 前后）海外站 Meta 与 Google 投放复盘。", "triggers": ["黑五", "Black Friday", "海外大促"], "kind": "promo", "words": ["黑五广告活动", "活动", "花费", "广告花费", "消耗", "ROAS（平台口径）", "ROAS", "ROI", "投产比", "广告支出回报", "平台 ROAS"]},
];

/** 与 server/ontology/summary.ts catalogEntries 同样的权重与顺序：名称 3、标识 3、触发词 2、分群 / 指标 / 类型叫法 1（分群在前） */
export function catalog(): CatalogEntry[] {
  return SCENARIOS.map((s, i) => ({
    id: `onto_${i}`,
    slug: s.slug,
    layer: "scenario" as const,
    title: s.title,
    v: 1,
    description: s.description,
    types: 2,
    triggers: s.triggers.slice(0, 3),
    terms: [[s.title, 3], [s.slug, 3], ...s.triggers.map((w) => [w, 2] as [string, number]), ...[...new Set([...(s.segments ?? []), ...s.words])].map((w) => [w, 1] as [string, number])],
    ...(s.kind ? { kind: s.kind } : {}),
  }));
}

export const FAST_CATALOG: FastMetricEntry[] = [
  {"name": "core.spend", "terms": ["花费", "广告花费", "消耗", "ad spend", "cost", "広告費", "spend"], "spendVerb": true, "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
  {"name": "core.clicks", "terms": ["点击", "点击量", "clicks", "クリック", "クリック数"], "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
  {"name": "core.ctr", "terms": ["点击率", "CTR", "クリック率"], "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
  {"name": "core.platform_roas", "terms": ["ROAS（平台口径）", "ROAS", "平台 ROAS", "platform ROAS"], "qualifiers": ["平台口径", "platform-reported", "プラットフォーム基準"], "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
  {"name": "core.roas", "terms": ["ROAS", "投产比"], "qualifiers": ["店铺口径"]},
  {"name": "core.orders", "terms": ["订单数", "订单", "单量", "orders", "注文数"]},
  {"name": "core.cpa", "terms": ["CPA", "获客成本"], "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
  {"name": "core.conversion_value", "terms": ["转化价值", "conversion value"], "options": [{"dimension": "platform", "value": "meta", "label": "Meta"}, {"dimension": "platform", "value": "google_ads", "label": "Google Ads"}]},
];
