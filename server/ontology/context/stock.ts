// 广告活动 → 主推商品 → 现在的库存（feat/ctx-inventory）。「库存都没了你还投啥」：
// - 先按活动落地页（Meta 广告创意里的商品页链接，类型 campaign_landing）对到 Shopify 商品（按商品链接名）；
// - 对不上的（落地页是活动页、首页）按「活动主推商品」对照表（背景信息，kind = mapping，属性 campaign / product）对；
// - 商品的库存按款式算：在售、开了库存跟踪的款式可售数量合计；全部为 0 = 缺货，≤ 低库存阈值或有款式缺货 = 低库存。
// 只读，实时取数（Shopify、Meta 各一两次调用）；取不到时给出原因，不编。规则条件 stock()、回答附带、暂停活动的提示、背景信息检索共用。
import type { Context } from "../../store";
import { lowStockThreshold } from "../packs/shopify.ts";
import { fetchLive } from "../live.ts";
import { queryObjects } from "../objects.ts";
import type { OntologyRuntime, RuntimeType } from "../runtime.ts";
import { isContextType } from "../../../shared/ontology/context.ts";

export type StockLevel = "out" | "low" | "ok" | "unknown";
export type ProductStock = {
  handle: string;
  title: string;
  /** 品类（Shopify 的商品类型） */
  type?: string | null;
  /** 在售、跟踪库存的款式可售数量合计（没有款式数据时用商品的库存合计） */
  available: number | null;
  /** 款式数、其中缺货的、低库存的 */
  variants: number;
  outVariants: number;
  lowVariants: number;
  level: StockLevel;
  status: string | null;
  url: string | null;
  /** 怎么对上的：落地页的商品链接 / 对照表 */
  via: "landing_url" | "mapping";
  evidence: string;
};
export type CampaignRef = { oid?: string; id?: string | null; name: string };
export type CampaignStock = { campaign: CampaignRef; products: ProductStock[]; level: StockLevel };
export type StockResult = { items: CampaignStock[]; threshold: number; fetchedAt: number | null; errors: string[] };

const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();
/** 「亚麻衬衫、真丝连衣裙」这类写在一格里的几个名字 */
export const splitNames = (s: unknown): string[] =>
  String(s ?? "")
    .split(/[、,，;；/|\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);

/** 本体里能不能看库存：有商品（或款式）类型 */
export const stockReady = (rt: OntologyRuntime) => rt.types.has("product") || rt.types.has("product_variant");

/** 活动主推商品对照表：kind = mapping、关联到广告活动和商品的背景信息类型 */
export function mappingTypeOf(rt: OntologyRuntime): RuntimeType | null {
  for (const t of rt.types.values()) {
    const c = t.context;
    if (!isContextType(t) || c?.kind !== "mapping") continue;
    const rel = c.relates ?? [];
    if (rel.some((r) => r.type === "campaign") && rel.some((r) => r.type === "product")) return t;
  }
  return null;
}

type Product = { handle: string; title: string; type: string | null; status: string | null; total: number | null; url: string | null };
type Variant = { handle: string; available: number; tracked: boolean; active: boolean };

/**
 * 商品目录（按链接名、名称找）：实时取商品与款式。
 * 给了 handles / titles 时只取这几件商品，不翻全店：按链接名要款式时一次直接读这几件商品的款式（商品从款式拼，get_product_inventory；
 * 集成里没有这个动作时按商品编号 product_ids:… 下推款式）；按名称时先在商品里找到链接名；
 * 名称对不上（对照表写的是商品名的一部分）时才退回取全部商品（只取商品、不取款式，商品一页 250 件）。
 * variants: false 只要商品（认品类用）。
 */
export async function productCatalog(
  ctx: Context,
  rt: OntologyRuntime,
  o: { signal?: AbortSignal; handles?: string[]; titles?: string[]; variants?: boolean; /** false：名称没精确对上也不退回取全部商品 */ fallback?: boolean } = {},
): Promise<{ products: Product[]; variants: Variant[]; fetchedAt: number | null; errors: string[] }> {
  const errors: string[] = [];
  let fetchedAt: number | null = null;
  const products: Product[] = [];
  const variants: Variant[] = [];
  const note = (r: Awaited<ReturnType<typeof fetchLive>>) => {
    fetchedAt = Math.max(fetchedAt ?? 0, r.fetchedAt);
    for (const s of r.sources) if (s.error) errors.push(`${s.label || s.integration}：${s.error.code}`);
  };
  const addProduct = (x: Record<string, unknown>) => {
    const handle = norm(x.handle);
    if (!handle || products.some((p) => p.handle === handle)) return;
    products.push({ handle, title: String(x.title ?? ""), type: x.product_type ? String(x.product_type) : null, status: x.status ? String(x.status) : null, total: typeof x.total_inventory === "number" ? x.total_inventory : null, url: null });
  };
  // 链接名只认写法像链接名的（字母、数字、连字符）：别的（商品名、活动名）不当链接名下推
  const handles = [...new Set((o.handles ?? []).map(norm).filter((h) => /^[a-z0-9][a-z0-9\-_.]*$/.test(h)))];
  const titles = [...new Set((o.titles ?? []).map((x) => String(x).trim()).filter(Boolean))];
  const targeted = !!(o.handles || o.titles);
  const withVariants = rt.types.has("product_variant") && o.variants !== false;
  if (rt.types.has("product")) {
    const fetchProducts = async (where?: Record<string, unknown>) => {
      try {
        const r = await fetchLive(ctx, rt, "product", { ...(where ? { where } : {}), signal: o.signal, engine: true });
        note(r);
        for (const x of r.rows) addProduct(x);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    };
    if (!targeted) await fetchProducts();
    else {
      // 按链接名、又要款式：商品从款式拼（按商品直接读库存一次调用就带着商品名、状态、链接），不另取商品；款式没取到时再取商品
      if (handles.length && !withVariants) await fetchProducts({ handle: { in: handles } });
      if (titles.length) await fetchProducts({ title: { in: titles } });
      // 对照表写的是商品名的一部分、按名称没对上：退回取全部商品再按包含找（只取商品）
      if (o.fallback !== false && titles.some((t) => !findProduct(products, t, true))) await fetchProducts();
    }
  }
  if (withVariants) {
    // 只取要看的商品的款式：targeted 时按商品链接名（下推成商品编号）；没指定商品时取全部（旧的调用方）
    const want = targeted ? [...new Set([...handles, ...titles.map((t) => findProduct(products, t)?.handle).filter((x): x is string => !!x)])] : null;
    if (!want || want.length) {
      try {
        const r = await fetchLive(ctx, rt, "product_variant", { ...(want ? { where: { product_handle: { in: want } } } : {}), signal: o.signal });
        note(r);
        for (const x of r.rows) {
          const handle = norm(x.product_handle);
          variants.push({ handle, available: typeof x.available === "number" ? x.available : 0, tracked: x.tracks_inventory !== false, active: !x.product_status || x.product_status === "active" });
          // 只有款式、没有商品类型时，从款式拼出商品
          let p = products.find((y) => y.handle === handle);
          if (!p) products.push((p = { handle, title: String(x.product_title ?? handle), type: x.product_type ? String(x.product_type) : null, status: x.product_status ? String(x.product_status) : null, total: null, url: null }));
          if (!p.url && x.product_url) p.url = String(x.product_url);
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
  }
  // 款式没取到（出错）的链接名：退回取商品（至少有库存合计）
  const missing = withVariants && rt.types.has("product") && errors.length ? handles.filter((h) => !products.some((p) => p.handle === h)) : [];
  if (missing.length) {
    try {
      const r = await fetchLive(ctx, rt, "product", { where: { handle: { in: missing } }, signal: o.signal, engine: true });
      note(r);
      for (const x of r.rows) addProduct(x);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { products, variants, fetchedAt, errors };
}

/** 一件商品现在的库存 */
export function stockOf(p: Product, variants: Variant[], threshold: number, via: ProductStock["via"], evidence: string): ProductStock {
  const vs = variants.filter((v) => v.handle === p.handle && v.active && v.tracked);
  const out = vs.filter((v) => v.available <= 0).length;
  const low = vs.filter((v) => v.available > 0 && v.available <= threshold).length;
  const available = vs.length ? vs.reduce((a, v) => a + Math.max(0, v.available), 0) : p.total;
  const level: StockLevel = available === null ? "unknown" : available <= 0 ? "out" : available <= threshold || out > 0 || low > 0 ? "low" : "ok";
  return { handle: p.handle, title: p.title, type: p.type, available, variants: vs.length, outVariants: out, lowVariants: low, level, status: p.status, url: p.url, via, evidence };
}

/** 按名称或链接名找商品：完全相同优先，其次互相包含（至少 2 个字） */
export function findProduct(products: Product[], name: string, exactOnly = false): Product | null {
  const n = norm(name);
  if (!n) return null;
  const exact = products.find((p) => p.handle === n || norm(p.title) === n);
  if (exact || exactOnly) return exact ?? null;
  // 写法里带了链接名（「Regina …（ブラック、リンク名 boots-reginapro-black）」）：同名的几件里按链接名选
  const byHandle = products.filter((p) => p.handle.length >= 3 && new RegExp(`(^|[^a-z0-9_\\-])${p.handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9_\\-])`).test(n));
  if (byHandle.length === 1) return byHandle[0];
  return n.length >= 2 ? (products.find((p) => norm(p.title).includes(n) || (norm(p.title).length >= 2 && n.includes(norm(p.title)))) ?? null) : null;
}

const worst = (ps: ProductStock[]): StockLevel => (ps.some((p) => p.level === "out") ? "out" : ps.some((p) => p.level === "low") ? "low" : ps.some((p) => p.level === "ok") ? "ok" : "unknown");

/** 几个广告活动各自的主推商品与库存；本体里没有商品类型时 items 为空 */
export async function campaignStock(ctx: Context, rt: OntologyRuntime, campaigns: CampaignRef[], o: { signal?: AbortSignal } = {}): Promise<StockResult> {
  const threshold = lowStockThreshold(rt.settings.values);
  const empty: StockResult = { items: [], threshold, fetchedAt: null, errors: [] };
  if (!campaigns.length || !stockReady(rt)) return empty;
  const errors: string[] = [];
  // 1. 落地页：活动编号 → 商品链接名
  const byCampaign = new Map<string, { handle: string; url: string }>();
  const ids = [...new Set(campaigns.map((c) => c.id).filter((x): x is string => !!x))];
  if (ids.length && rt.types.has("campaign_landing")) {
    try {
      const r = await fetchLive(ctx, rt, "campaign_landing", { where: { campaign_id: { in: ids.slice(0, 200) } }, signal: o.signal });
      for (const s of r.sources) if (s.error) errors.push(`${s.label || s.integration}：${s.error.code}`);
      for (const x of r.rows) if (x.product_handle) byCampaign.set(String(x.campaign_id), { handle: norm(x.product_handle), url: String(x.landing_url ?? "") });
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  // 2. 对照表：活动名称或编号 → 商品名称（几个）
  const mt = mappingTypeOf(rt);
  const mapping: { campaign: string; products: string[]; source: string }[] = [];
  if (mt) {
    const campaignProp = mt.context!.relates!.find((r) => r.type === "campaign")!.property;
    const productProp = mt.context!.relates!.find((r) => r.type === "product")!.property;
    const { rows } = await queryObjects(ctx, rt, mt.name, { limit: 200 });
    for (const r of rows as Record<string, unknown>[]) mapping.push({ campaign: norm(r[campaignProp]), products: splitNames(r[productProp]), source: String(r.source ?? "") });
  }
  // 只取这些活动对得上的商品（落地页的链接名、对照表写的商品名）及其款式，不翻全店
  const relevant = new Set(campaigns.map((c) => norm(c.name)));
  const campaignIds = new Set(campaigns.map((c) => norm(c.id)).filter(Boolean));
  const handles = [...byCampaign.values()].map((x) => x.handle);
  const titles = mapping.filter((m) => m.campaign && (relevant.has(m.campaign) || campaignIds.has(m.campaign) || [...relevant].some((n) => m.campaign.length >= 2 && n.includes(m.campaign)))).flatMap((m) => m.products);
  const cat = handles.length || titles.length ? await productCatalog(ctx, rt, { ...o, handles, titles }) : { products: [], variants: [], fetchedAt: null, errors: [] as string[] };
  errors.push(...cat.errors);
  const items: CampaignStock[] = campaigns.map((c) => {
    const out: ProductStock[] = [];
    const add = (p: Product | null, via: ProductStock["via"], evidence: string) => {
      if (p && !out.some((x) => x.handle === p.handle)) out.push(stockOf(p, cat.variants, threshold, via, evidence));
    };
    const land = c.id ? byCampaign.get(c.id) : undefined;
    if (land) add(cat.products.find((p) => p.handle === land.handle) ?? null, "landing_url", land.url);
    const name = norm(c.name);
    for (const m of mapping) {
      if (!m.campaign || !(m.campaign === name || (c.id && m.campaign === norm(c.id)) || (m.campaign.length >= 2 && name.includes(m.campaign)))) continue;
      for (const pn of m.products) add(findProduct(cat.products, pn), "mapping", m.source);
    }
    return { campaign: c, products: out, level: worst(out) };
  });
  return { items, threshold, fetchedAt: cat.fetchedAt, errors: [...new Set(errors)] };
}

/**
 * 几件商品（按链接名）各自现在的库存：规则条件里商品自己的 stock()（「主推商品「…」缺货就提醒我」只盯这件）。
 * 一次直接读这几件商品的款式（集成里有 get_product_inventory 时一次调用）；取不到的商品不在结果里
 */
export async function productStocks(ctx: Context, rt: OntologyRuntime, handles: string[], o: { signal?: AbortSignal } = {}): Promise<{ stocks: Map<string, ProductStock>; threshold: number; errors: string[] }> {
  const threshold = lowStockThreshold(rt.settings.values);
  const stocks = new Map<string, ProductStock>();
  const want = [...new Set(handles.map(norm).filter(Boolean))];
  if (!want.length || !stockReady(rt)) return { stocks, threshold, errors: [] };
  const cat = await productCatalog(ctx, rt, { ...o, handles: want });
  for (const h of want) {
    const p = cat.products.find((x) => x.handle === h);
    if (p) stocks.set(h, stockOf(p, cat.variants, threshold, "mapping", ""));
  }
  return { stocks, threshold, errors: cat.errors };
}

/** 给人和模型看的一句话：「新品种草 D」的主推商品「亚麻衬衫」现在缺货（2 个款式都是 0，按落地页对上） */
export function stockSentence(s: CampaignStock, threshold: number): string | null {
  const bad = s.products.filter((p) => p.level === "out" || p.level === "low");
  if (!bad.length) return null;
  const part = bad
    .map((p) => {
      const how = p.via === "landing_url" ? "按落地页对上" : "按「活动主推商品」对照表";
      if (p.level === "out") return `「${p.title}」现在缺货（可售 0${p.variants ? `，${p.variants} 个款式都没货` : ""}；${how}）`;
      const detail = p.outVariants ? `${p.outVariants} 个款式已缺货` : `不高于低库存阈值 ${threshold}`;
      return `「${p.title}」库存低（可售 ${p.available ?? "?"} 件，${detail}；${how}）`;
    })
    .join("；");
  return `「${s.campaign.name}」的主推商品${part}`;
}
