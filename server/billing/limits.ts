// 按套餐的限额（计划 B4；设计 5.3、5.4、6.4）：统一的 402、数据配额（套餐值与环境变量取小）、席位与成员上限、超出配额列表、账号菜单那一行的状态。
//
// 402 的约定（前端 useUpgradePrompt 统一处理，B7 弹升级对话框）：
//   code = plan_required | seat_required（另外三种 credits_exhausted / payment_overdue / models_paused 由 B3 / B5 / B10 抛）
//   details = { feature, limit?, used?, plan?（建议升级到的套餐）, current（当前套餐）, previewable?（seat_required：能自助加席位时 true，B7 弹席位确认框） }
// 提示里写套餐名与上限：套餐名按请求的语言翻译（localized 里把 {plan} 换成译名）。
//
// 环境变量（ONTOLOGY_MAX_*、APP_TABLE_MAX_ROWS、APP_DATA_MAX_BYTES）= 「内部」套餐的值，也是全局上限：
// 套餐值比它小时到了上限 402 plan_required；否则还是原来的 413（行为与计费前一致）。
import { In, IsNull } from "typeorm";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { planFrom } from "../../shared/billing/catalog.ts";
import { PLAN_LABEL } from "../../shared/billing/plans.ts";
import { type Entitlements, type PlanId, type SubscriptionStatus } from "../../shared/billing/types.ts";
import type { BillingErrorCode, BillingErrorData } from "../../shared/billing/errors.ts";
import { repo } from "../db/data-source.ts";
import { AssetOntologies, Assets } from "../db/entities.ts";
import { ApiError, fail, type Context } from "../store.ts";
import { loadCatalog } from "./catalog.ts";
import { editorCount, entitlements, memberCount, planOfRow, subscriptionOf } from "./subscriptions.ts";
import { balanceView } from "./credits.ts";

/** 每项权益到了上限时的提示（{plan} 套餐名、{limit} 上限、{mb} 兆字节） */
const LIMIT_MESSAGE: Partial<Record<keyof Entitlements, string>> = {
  apps: msg("{plan}最多 {limit} 个应用：现有的照常使用，要新建请升级套餐"),
  ontologyScenarios: msg("{plan}最多 {limit} 个场景本体：现有的照常使用，要新建请升级套餐"),
  evals: msg("{plan}不含评估：升级套餐后可以发起评估"),
  apiKeys: msg("{plan}不含 API Key：升级套餐后可以创建"),
  membersMax: msg("{plan}最多 {limit} 位成员和查看者：要邀请更多人，请升级套餐"),
  editorSeatsIncluded: msg("{plan}最多 {limit} 位编辑者（含所有者）：要增加编辑者，请升级套餐"),
  ontologyMaxObjects: msg("{plan}最多 {limit} 个本体对象：现有的照常使用，要新增请升级套餐"),
  ontologyMaxLinks: msg("{plan}最多 {limit} 条本体关系：现有的照常使用，要新增请升级套餐"),
  appTableRows: msg("{plan}每张表最多 {limit} 行：要新增行，请升级套餐"),
  appDataBytes: msg("{plan}的应用数据最多 {mb} MB：要写入更多，请升级套餐"),
  rules: msg("{plan}最多 {limit} 条自动规则：现有的照常运行，要新建请升级套餐"),
  ruleAgent: msg("{plan}的自动规则不能请 Agent 分析：升级套餐后可用"),
  writeActions: msg("{plan}不能经集成改广告平台里的设置：升级套餐后可用"),
};
const GENERIC_MESSAGE = msg("{plan}不含这项功能：升级套餐后可用");
const SEAT_MESSAGE = msg("编辑者席位已用完（{used} / {limit}）：要增加编辑者，先加一个席位");
const SEAT_OFFLINE_MESSAGE = msg("编辑者席位已用完（{used} / {limit}）：请联系我们增加席位");

/** 升级对话框按这个顺序推荐：第一个满足的公开套餐 */
const UPGRADE_ORDER: PlanId[] = ["starter", "pro", "enterprise"];

/** 满足「这项权益再多一个」的最便宜的公开套餐（当前上架版本）；都不满足或就是当前套餐时没有 */
async function suggestPlan(feature: keyof Entitlements, need: number, current: PlanId): Promise<PlanId | undefined> {
  const catalog = await loadCatalog();
  for (const id of UPGRADE_ORDER) {
    if (id === current) continue;
    const v = planFrom(catalog, id).entitlements[feature];
    if (typeof v === "boolean" ? v : v === null || (typeof v === "number" && v >= need)) return id;
  }
  return undefined;
}

/** 402 错误：提示的 {plan} 按请求语言换成套餐译名 */
function billingError(code: BillingErrorCode, message: string, params: Record<string, string | number>, data: Omit<BillingErrorData, "code">): ApiError {
  const e = new ApiError(402, message, { params, code, details: { ...data } });
  const plan = typeof params.plan === "string" ? params.plan : null;
  if (plan) e.localized = (locale: Locale) => translate(locale, e.source, { ...params, plan: translate(locale, plan) });
  return e;
}

/** 到了套餐的上限：402 plan_required（feature、上限、已用、建议的套餐、当前套餐） */
export async function planLimitError(workspaceId: string, feature: keyof Entitlements, o: { limit?: number; used?: number }): Promise<ApiError> {
  const current = planOfRow(await subscriptionOf(workspaceId));
  const suggested = await suggestPlan(feature, (o.used ?? 0) + 1, current);
  const params: Record<string, string | number> = { plan: PLAN_LABEL[current] };
  if (o.limit !== undefined) params.limit = o.limit;
  if (feature === "appDataBytes" && o.limit !== undefined) params.mb = Math.max(1, Math.round(o.limit / 1024 / 1024));
  return billingError("plan_required", LIMIT_MESSAGE[feature] ?? GENERIC_MESSAGE, params, {
    feature,
    ...(o.limit !== undefined ? { limit: o.limit } : {}),
    ...(o.used !== undefined ? { used: o.used } : {}),
    ...(suggested ? { plan: suggested } : {}),
    current,
  });
}

/**
 * 自动规则的每日额度（计划 B12）：套餐里是数字就按套餐；null（「内部」套餐、不限）= 环境变量现值
 * （ONTOLOGY_RULE_AGENT_RUNS_PER_DAY / ONTOLOGY_RULE_CHECKS_PER_DAY，行为与计费前一致）。
 */
export async function ruleDailyQuota(workspaceId: string, key: "ruleAgentRunsPerDay" | "ruleChecksPerDay", envValue: number): Promise<number> {
  const v = (await entitlements(workspaceId))[key];
  return typeof v === "number" ? v : envValue;
}

export type DataQuotaKey = "ontologyMaxObjects" | "ontologyMaxLinks" | "appTableRows" | "appDataBytes";
/** 数据配额：套餐值与环境变量（内部套餐的值、全局上限）取小。fromPlan = 上限来自套餐（到了要 402，不是 413） */
export async function quotaOf(workspaceId: string, key: DataQuotaKey, envMax: number): Promise<{ limit: number; fromPlan: boolean }> {
  const v = (await entitlements(workspaceId))[key];
  if (typeof v !== "number" || v >= envMax) return { limit: envMax, fromPlan: false };
  return { limit: v, fromPlan: true };
}

/**
 * 再加一位编辑者（改角色为所有者 / 编辑者、邀请编辑者、接受编辑者邀请）前的席位检查（设计 6.4）。
 * 上限 = max(套餐包含的编辑者席位, 订阅上已购席位)；免费版（不能加席位）→ 402 plan_required；
 * 付费套餐 → 402 seat_required（Stripe 订阅能自助加席位时 previewable: true，线下付款的提示联系我们）。
 * exceptEmail：这个邮箱的待接受邀请不算（重新邀请 / 接受这条邀请时它已经在计数里）。
 */
export async function checkEditorSeat(workspaceId: string, o: { exceptEmail?: string } = {}): Promise<void> {
  const ent = await entitlements(workspaceId);
  if (ent.editorSeatsIncluded === null) return;
  const sub = await subscriptionOf(workspaceId);
  const limit = Math.max(ent.editorSeatsIncluded, Number(sub.seats) || 0);
  const used = await editorCount(workspaceId, o);
  // B2：已安排下个周期减少席位时，以下期席位为上限（再多就要先撤回减少，不然下期席位比编辑者少）
  if (sub.seatsNext != null && used + 1 > Number(sub.seatsNext))
    fail(409, "已安排 {date} 起减到 {n} 个编辑者席位：要再加编辑者，先在「套餐与账单」撤回减少", { date: new Date(Number(sub.periodEnd)).toISOString().slice(0, 10), n: Number(sub.seatsNext) });
  if (used + 1 <= limit) return;
  if (!ent.extraEditors) throw await planLimitError(workspaceId, "editorSeatsIncluded", { limit, used });
  const previewable = sub.channel === "stripe" && (sub.status as SubscriptionStatus) === "active";
  throw billingError("seat_required", previewable ? SEAT_MESSAGE : SEAT_OFFLINE_MESSAGE, { used, limit }, { feature: "editorSeatsIncluded", limit, used, current: planOfRow(sub), previewable });
}

/** 再加一位成员或查看者前的检查（免费版最多 5 人）：超了 402 plan_required（feature = membersMax） */
export async function checkMemberSlot(workspaceId: string, o: { exceptEmail?: string } = {}): Promise<void> {
  const max = (await entitlements(workspaceId)).membersMax;
  if (max === null) return;
  const used = await memberCount(workspaceId, o);
  if (used + 1 > max) throw await planLimitError(workspaceId, "membersMax", { limit: max, used });
}

/** 工作空间里的应用数（不含回收站；下线的应用仍算） */
export async function appCount(workspaceId: string): Promise<number> {
  return repo(Assets).count({ where: { workspaceId, kind: "app", deletedAt: IsNull() } });
}

/** 场景本体数（不含回收站；公共本体不算） */
export async function scenarioCount(workspaceId: string): Promise<number> {
  const ds = await repo(AssetOntologies).find({ where: { workspaceId, layer: "scenario" }, select: { id: true } });
  if (!ds.length) return 0;
  return repo(Assets).count({ where: { workspaceId, kind: "ontology", locatorId: In(ds.map((d) => d.id)), deletedAt: IsNull() } });
}

export type OverQuotaItem = { key: keyof Entitlements; used: number; limit: number };
/** 超出配额的项（降级后）：应用数、场景数、编辑者数、成员数。只列超出的；「套餐与账单」的当前套餐卡显示（B7） */
export async function overQuota(workspaceId: string): Promise<OverQuotaItem[]> {
  const ent = await entitlements(workspaceId);
  const out: OverQuotaItem[] = [];
  const add = async (key: keyof Entitlements, limit: number | null, count: () => Promise<number>) => {
    if (limit === null) return;
    const used = await count();
    if (used > limit) out.push({ key, used, limit });
  };
  await add("apps", ent.apps, () => appCount(workspaceId));
  await add("ontologyScenarios", ent.ontologyScenarios, () => scenarioCount(workspaceId));
  if (ent.editorSeatsIncluded !== null) {
    const sub = await subscriptionOf(workspaceId);
    await add("editorSeatsIncluded", Math.max(ent.editorSeatsIncluded, Number(sub.seats) || 0), () => editorCount(workspaceId));
  }
  await add("membersMax", ent.membersMax, () => memberCount(workspaceId));
  return out;
}

/**
 * resetsAt：积分用完后什么时候自动恢复（输入框上方提示写这个日期）：正常订阅是积分周期结束（下次发放套餐积分）；试用是试用结束
 * （之后转免费版、按免费版发积分）；逾期（新周期不发积分，对公转账要等到账）与不限额为 null
 */
export type BillingStatus = { plan: PlanId; status: SubscriptionStatus; trialEndsAt: number | null; available: number | null; resetsAt: number | null };
/**
 * 账号菜单那一行（GET /api/billing/status，所有角色）：套餐、状态、试用到期、可用积分（积分，向上取整；不限额度的 internal 为 null）。
 * 可用积分 = balanceView(ws).available（B3：顺带结转周期、清掉过期的加购）。
 */
export async function billingStatus(ctx: Context): Promise<BillingStatus> {
  const sub = await subscriptionOf(ctx.workspaceId);
  const ent = await entitlements(ctx.workspaceId);
  let available: number | null = null;
  let resetsAt: number | null = null;
  if (ent.monthlyCredits !== null) {
    const b = await balanceView(ctx.workspaceId);
    available = b.available;
    resetsAt = sub.status === "trialing" ? (sub.trialEndsAt == null ? null : Number(sub.trialEndsAt)) : sub.status === "past_due" ? null : Number(b.periodEnd);
  }
  return {
    plan: planOfRow(sub),
    status: sub.status as SubscriptionStatus,
    trialEndsAt: sub.trialEndsAt == null ? null : Number(sub.trialEndsAt),
    available,
    resetsAt,
  };
}
