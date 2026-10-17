// 算指标时顺带的背景（feat/ctx-inventory）：按广告活动看花费 / ROAS 时，这些活动的主推商品缺货、库存低就在结果里指出来
// （「库存都没了还在投」）；问「为什么」「怎么调」「离目标还差多少」时提醒 Kumi 去查背景信息。
// 只读、限时（默认 4 秒，超时或出错就不附带，不影响算出的数）。
import type { Context } from "../../store";
import { msg } from "../../../shared/i18n/index.ts";
import { isContextType } from "../../../shared/ontology/context.ts";
import { fetchLive } from "../live.ts";
import type { OntologyRuntime } from "../runtime.ts";
import { campaignStock, stockReady, stockSentence } from "./stock.ts";

/** 附带库存最多看几个活动（结果里排在前面的） */
export const ATTACH_CAMPAIGNS_MAX = 20;
const ATTACH_TIMEOUT_MS = Number(process.env.KUMI_CONTEXT_ATTACH_MS) > 0 ? Number(process.env.KUMI_CONTEXT_ATTACH_MS) : 4000;
/** 用户在问原因、要建议、对目标 */
const WHY = /为什么|为啥|原因|怎么回事|掉了|下降|下滑|变差|涨了|上升|怎么调|该怎么|建议|目标|还差|策略|why|reason|drop|declin|should we|recommend|target|goal|なぜ|理由|下が|目標|どうすれば/i;

type MetricOut = { metric: { name: string }; rows: { group: Record<string, unknown> }[]; answerNotes: string[] } & Record<string, unknown>;

/**
 * 限时：到时返回 null。run 拿到的 signal 在到时（或调用方取消）时中止——到时后底层取数（实时取数 / 集成调用）跟着中止、
 * 释放到平台的连接，而不是在后台接着跑完（2026-10-17）
 */
const withTimeout = <T>(run: (signal: AbortSignal) => Promise<T>, ms: number, outer?: AbortSignal): Promise<T | null> => {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => {
    timer = setTimeout(() => {
      r(null);
      ac.abort(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    }, ms);
    timer.unref?.();
  });
  return Promise.race([run(outer ? AbortSignal.any([outer, ac.signal]) : ac.signal), late])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
};

/** 结果里出现的广告活动（按分组值；筛选写了活动名称的也算）→ 编号与名称 */
async function campaignsOf(ctx: Context, rt: OntologyRuntime, out: MetricOut, filters: Record<string, unknown> | undefined, signal?: AbortSignal) {
  const oids = new Set<string>();
  const names = new Set<string>();
  for (const r of out.rows.slice(0, ATTACH_CAMPAIGNS_MAX)) {
    const g = r.group.campaign as { id?: string; title?: string } | null | undefined;
    if (g && typeof g === "object" && g.id) oids.add(g.id);
  }
  const f = filters?.campaign;
  for (const v of Array.isArray(f) ? f : f && typeof f === "object" && Array.isArray((f as { in?: unknown[] }).in) ? (f as { in: unknown[] }).in : f !== undefined ? [f] : [])
    if (typeof v === "string") (/^o[a-z2-7]{20}$/.test(v) ? oids : names).add(v);
  if (!oids.size && !names.size) return [];
  const live = await fetchLive(ctx, rt, "campaign", { signal });
  return live.rows
    .filter((c) => oids.has(String(c._oid)) || names.has(String(c.name ?? "")))
    .slice(0, ATTACH_CAMPAIGNS_MAX)
    .map((c) => ({ oid: String(c._oid), id: c.external_id ? String(c.external_id) : null, name: String(c.name ?? "") }));
}

/**
 * 给 compute_metric 的结果附带背景：stock（主推商品缺货 / 库存低的句子）与回答要求；问原因时提示查背景信息。
 * 不改数字；出错、超时都不附带。
 */
export async function attachContext(ctx: Context, rt: OntologyRuntime, out: MetricOut, o: { filters?: Record<string, unknown>; groupBy?: string[]; userText?: string; signal?: AbortSignal; timeoutMs?: number }): Promise<void> {
  const ms = o.timeoutMs ?? ATTACH_TIMEOUT_MS;
  const m = rt.metrics.get(out.metric.name);
  const dims = m?.def.dimensions ?? [];
  const byCampaign = dims.includes("campaign") && ((o.groupBy ?? []).includes("campaign") || o.filters?.campaign !== undefined);
  const { asksWhy, backgroundMetricNote } = await import("../signals/tools.ts");
  const why = WHY.test(o.userText ?? "") || asksWhy(o.userText ?? "");
  const period = (out as { period?: { from: string; to: string } }).period;
  // 两件事并行、各自限时（总时长不叠加）：主推商品库存；同期外部事件等背景的条数（只数条数，不读内容）
  const [stock, bgNote] = await Promise.all([
    byCampaign && stockReady(rt) && rt.types.has("campaign")
      ? withTimeout(
          async (signal) => {
            const cs = await campaignsOf(ctx, rt, out, o.filters, signal);
            return cs.length ? campaignStock(ctx, rt, cs, { signal }) : null;
          },
          ms,
          o.signal,
        )
      : Promise.resolve(null),
    why && period ? withTimeout(() => backgroundMetricNote(ctx as never, rt, period), ms) : Promise.resolve(null),
  ]);
  const lines = (stock?.items ?? []).map((s) => stockSentence(s, stock!.threshold)).filter((x): x is string => !!x);
  if (lines.length) {
    out.stock = lines;
    out.answerNotes.push(`库存提醒（实时取自 Shopify）：${lines.join("；")}。回答花费 / ROAS 时点明这一点（商品没货还在花钱），建议先补货或暂停对应活动（暂停要用户确认），不要只报数字。`);
  }
  if (!why) return;
  // 一条就够：有同期外部事件等背景时用它（带条数）；否则有团队记的背景信息时提示去查
  if (bgNote) out.answerNotes.push(bgNote);
  else if ([...rt.types.values()].some((t) => isContextType(t)))
    out.answerNotes.push("用户在问原因或要建议：先调 find_context（期间、提到的活动 / 商品、地区、用户原话）看团队记下的背景信息（代言档期、季节主题、竞品、决策、目标与策略）和外部事件，引用时照 cite 写来源和日期；没有相关条目就别推测。");
}

/**
 * 暂停 / 恢复 / 调预算广告活动的确认卡提醒（只读、限时）：主推商品缺货时写「对应商品缺货，暂停能避免白花钱」，
 * 恢复或加预算时写「主推商品还缺货」。返回源文案 + 参数（前端按界面语言翻译），没有就是空数组。
 */
export async function campaignActionWarnings(ctx: Context, rt: OntologyRuntime, action: string, objectId: string, o: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ message: string; params: Record<string, string | number> }[]> {
  const local = action.split(".").pop() ?? action;
  if (!["pause_campaign", "resume_campaign", "adjust_campaign_budget"].includes(local) || !stockReady(rt) || !rt.types.has("campaign")) return [];
  const got = await withTimeout(
    async (signal) => {
      const live = await fetchLive(ctx, rt, "campaign", { signal });
      const c = live.rows.find((x) => String(x._oid) === objectId);
      if (!c) return null;
      return campaignStock(ctx, rt, [{ oid: objectId, id: c.external_id ? String(c.external_id) : null, name: String(c.name ?? "") }], { signal });
    },
    o.timeoutMs ?? ATTACH_TIMEOUT_MS,
    o.signal,
  );
  const item = got?.items[0];
  const bad = (item?.products ?? []).filter((p) => p.level === "out" || p.level === "low");
  return bad.map((p): { message: string; params: Record<string, string | number> } =>
    local === "pause_campaign"
      ? p.level === "out"
        ? { message: msg("对应商品「{product}」现在缺货（可售 0）：暂停能避免没货还在花钱，补货后再恢复"), params: { product: p.title } }
        : { message: msg("对应商品「{product}」库存低（可售 {n} 件）：暂停前可以先确认补货安排"), params: { product: p.title, n: p.available ?? 0 } }
      : p.level === "out"
        ? { message: msg("对应商品「{product}」现在缺货（可售 0）：继续投放会没货可卖"), params: { product: p.title } }
        : { message: msg("对应商品「{product}」库存低（可售 {n} 件）：加大投放前先确认补货"), params: { product: p.title, n: p.available ?? 0 } },
  );
}
