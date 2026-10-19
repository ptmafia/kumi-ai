// 算指标时顺带的背景（feat/ctx-inventory）：按广告活动看花费 / ROAS 时，这些活动的主推商品缺货、库存低就在结果里指出来
// （「库存都没了还在投」）；有背景条目时附上各类条数，提醒 Kumi 问原因 / 要建议时去查（不看用户的话怎么问，语言无关设计 #91）。
// 只读、限时（默认 4 秒，超时或出错就不附带，不影响算出的数）。
import type { Context } from "../../store";
import { msg } from "../../../shared/i18n/index.ts";
import { contextCountNote, isContextType } from "../../../shared/ontology/context.ts";
import { fetchLive } from "../live.ts";
import type { OntologyRuntime } from "../runtime.ts";
import { campaignStock, stockReady, stockSentence } from "./stock.ts";

/** 附带库存最多看几个活动（结果里排在前面的） */
export const ATTACH_CAMPAIGNS_MAX = 20;
const ATTACH_TIMEOUT_MS = Number(process.env.KUMI_CONTEXT_ATTACH_MS) > 0 ? Number(process.env.KUMI_CONTEXT_ATTACH_MS) : 4000;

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

/** 各类背景条目有几条：团队记的（全部条数）+ 这段时间的外部事件等（按期间）；同一类只算一次 */
async function contextCounts(ctx: Context, rt: OntologyRuntime, period: { from: string; to: string } | undefined): Promise<{ title: string; count: number }[]> {
  const { countObjects } = await import("../objects.ts");
  const { backgroundCounts } = await import("../signals/tools.ts");
  const team = [...rt.types.values()].filter((t) => isContextType(t) && t.context!.kind !== "signal" && t.context!.kind !== "mapping");
  const [own, bg] = await Promise.all([
    Promise.all(team.map(async (t) => ({ type: t.name, title: t.title || t.name, count: await countObjects(ctx, rt as never, t.name).catch(() => 0) }))),
    period ? backgroundCounts(ctx as never, rt, period).catch(() => []) : Promise.resolve([]),
  ]);
  const out = [...own];
  for (const c of bg) if (!out.some((x) => x.type === c.type)) out.push(c);
  return out.filter((c) => c.count > 0);
}

/**
 * 给 compute_metric 的结果附带背景：stock（主推商品缺货 / 库存低的句子）与回答要求；有背景条目时附各类条数（要不要查由模型按问题判断）。
 * 不改数字；出错、超时都不附带。
 */
export async function attachContext(ctx: Context, rt: OntologyRuntime, out: MetricOut, o: { filters?: Record<string, unknown>; groupBy?: string[]; signal?: AbortSignal; timeoutMs?: number }): Promise<void> {
  const ms = o.timeoutMs ?? ATTACH_TIMEOUT_MS;
  const m = rt.metrics.get(out.metric.name);
  const dims = m?.def.dimensions ?? [];
  const byCampaign = dims.includes("campaign") && ((o.groupBy ?? []).includes("campaign") || o.filters?.campaign !== undefined);
  const period = (out as { period?: { from: string; to: string } }).period;
  // 两件事并行、各自限时（总时长不叠加）：主推商品库存；背景条目的条数（只数条数，不读内容）
  const hasContext = [...rt.types.values()].some((t) => isContextType(t));
  const [stock, counts] = await Promise.all([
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
    hasContext || period ? withTimeout(() => contextCounts(ctx, rt, period), ms) : Promise.resolve(null),
  ]);
  const lines = (stock?.items ?? []).map((s) => stockSentence(s, stock!.threshold)).filter((x): x is string => !!x);
  if (lines.length) {
    out.stock = lines;
    out.answerNotes.push(`Stock alert (live from Shopify): ${lines.join("; ")}. When answering about spend / ROAS, point this out in your answer (money is still being spent on a product that is out of stock) and suggest restocking or pausing the related campaign first (if the user asked to pause, call the pause action: its confirmation card is the user's confirmation); don't just report the numbers.`);
  }
  const note = contextCountNote(counts ?? [], period);
  if (note) out.answerNotes.push(note);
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
