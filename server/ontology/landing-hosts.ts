/**
 * 网站站点按广告落地页自动对上（P 流 docs/superpowers/specs/2026-10-25-p-design.md §二 C）：一个 Ptengine 账号能看几个站点时，
 * 和 Meta 广告落地页同一个域名的那个就是要看的站点——先答后建直接用，「从账号里选」预先选好。
 *
 * - adLandingHosts：用已经接好的 Meta 集成读一页活动（带前 10 条广告的创意，和「活动落地页」同一组字段），取落地页链接的主机；
 *   没接 Meta、没选广告账户、平台报错都返回空（不推荐，照旧让人选，不报错）；
 * - suggestSite：候选里「站点域名」（同一条记录上带出来的设置，数据包里标 siteDomain）和落地页主机对上的那一个：
 *   同域名（去掉 www.）优先，其次落地页在站点的子域名上（取最具体的）；对上的不止一个就不推荐。
 */
import type { Context } from "../store";
import { log } from "../log";

/** 主机规范化：小写、去掉协议 / 路径 / 端口、去掉开头的 www. */
export function normHost(s: string): string {
  const h = String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .split(/[/?#:]/)[0];
  return h.replace(/^www\./, "");
}

/** 一段 JSON 里所有落地页链接（link / link_url / website_url）的主机，去重、保持出现顺序 */
export function hostsIn(data: unknown): string[] {
  const text = JSON.stringify(data ?? null);
  const out: string[] = [];
  // i18n-ignore：结构 · Meta 创意 JSON 的固定字段名（link / link_url / website_url），不是自然语言；没命中就是没有落地页，不推荐站点
  for (const m of text.matchAll(/"(?:link|link_url|website_url)":"(https?:\/\/[^"\s]+)"/g)) {
    const h = normHost(m[1].replace(/\\\//g, "/"));
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

export type SiteSuggestion = { value: string; domain: string };

/** 候选（同一条记录上带着站点域名 also[key]）里和落地页主机对上的唯一那个；没有或不止一个返回 null */
export function suggestSite(options: { value: string; also?: Record<string, string> }[], key: string, hosts: string[]): SiteSuggestion | null {
  if (!hosts.length) return null;
  const hs = hosts.map(normHost).filter(Boolean);
  const withDomain = options.map((o) => ({ o, d: normHost(o.also?.[key] ?? "") })).filter((x) => x.d);
  const exact = withDomain.filter((x) => hs.includes(x.d));
  if (exact.length) return exact.length === 1 ? { value: exact[0].o.value, domain: exact[0].d } : null;
  // 落地页在站点的子域名上：取最具体的那个（shop.jp.kumi.example → jp.kumi.example，不是 kumi.example）；一样具体的不止一个就不推荐
  const sub = withDomain.filter((x) => hs.some((h) => h.endsWith("." + x.d))).sort((a, b) => b.d.length - a.d.length);
  if (!sub.length || (sub.length > 1 && sub[1].d.length === sub[0].d.length)) return null;
  return { value: sub[0].o.value, domain: sub[0].d };
}

/** 已接好的 Meta 广告的落地页主机（values 里要有 meta_account_id）；取不到返回 [] */
export async function adLandingHosts(ctx: Context, values: Record<string, string>): Promise<string[]> {
  const account = values.meta_account_id?.trim();
  if (!account) return [];
  try {
    const { platformCandidates } = await import("./packs/sources.ts");
    const { byPlatform, integrations } = await platformCandidates(ctx);
    const cand = byPlatform.meta.find((c) => c.ready && c.connected && !c.missing.includes("list_campaigns"));
    const integ = cand ? integrations.get(cand.id) : undefined;
    if (!integ) return [];
    const { META_LANDING_FIELDS } = await import("./packs/meta.ts");
    const { callSource } = await import("./mcp-source.ts");
    const { engineMaxResponseBytes } = await import("../integrations/engine.ts");
    const res = await callSource(ctx, integ, "list_campaigns", { ad_account_id: account, fields: META_LANDING_FIELDS, limit: "25" }, { maxBytes: engineMaxResponseBytes() });
    return res.ok ? hostsIn((res.data as { data?: unknown })?.data ?? res.data) : [];
  } catch (e) {
    log.info("[ptengine] 读广告落地页失败，不推荐站点", { err: e instanceof Error ? e.message : String(e) });
    return [];
  }
}
