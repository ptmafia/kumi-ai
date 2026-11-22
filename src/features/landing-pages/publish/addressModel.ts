// 发布页「地址」行的纯函数（计划 2026-11-22-ptengine-native Task 8；设计 2026-11-22-domains.md §3.3、§7 E）：
// 域名下拉的分组（可用 / 接入中）、路径的实时规范化与报错、换地址时旧地址怎么处理、企划交接后的默认域名。
import type { DomainListItem, DomainPageRef } from "../../../../shared/domains/api.ts";
import { fullUrl, normalizePath, validatePath, type DomainEdge, type PathError } from "../../../../shared/domains/path.ts";
import { t } from "@/lib/i18n";
import { displayHost, statusCopy, type Tone } from "@/features/domains/model";

/** 下拉里的一个域名：可用的能选；接入中 / 需要处理的置灰并写状态 */
export type AddressOption = { id: string; host: string; label: string; profileAssetId: string | null; usable: boolean; status: string; tone: Tone };

/**
 * 域名下拉的两组：可用（已连接；页面现在就在这个域名上、域名暂时「需要处理」时也算——同址重发放行，被封禁除外）与
 * 不能选（等待 DNS / 证书签发中 / 证书已就绪等切 CNAME / 别的「需要处理」/ 设了跳转到别的域名：置灰 + 状态）。已过期的不列（要在资产库里重新开始）。各组按显示名排序。
 */
export function addressPicker(items: DomainListItem[], currentId: string | null): { usable: AddressOption[]; pending: AddressOption[] } {
  const usable: AddressOption[] = [];
  const pending: AddressOption[] = [];
  for (const d of items) {
    if (d.status === "expired") continue;
    const copy = statusCopy(d);
    // C2：设了跳转的域名整域 301，不能再发页面（服务端 lp_domain_redirects）
    const redirecting = d.status === "active" && !!d.redirectHost;
    const ok = (d.status === "active" && !redirecting) || (d.status === "attention" && d.id === currentId && d.lastCheckCode !== "HOSTNAME_BLOCKED");
    const status = redirecting ? t("跳转到 {host}", { host: displayHost(d.redirectHost!).primary }) : copy.label;
    const o: AddressOption = { id: d.id, host: d.host, label: displayHost(d.host, d.unicode).primary, profileAssetId: d.profileAssetId, usable: ok, status, tone: redirecting ? "neutral" : copy.tone };
    (ok ? usable : pending).push(o);
  }
  const by = (a: AddressOption, b: AddressOption) => a.label.localeCompare(b.label);
  return { usable: usable.sort(by), pending: pending.sort(by) };
}

/** 路径格里的内容 → 规范化后的路径、完整地址、要不要提示「会保存为」、错误 */
export type PathPreview = { path: string; url: string; normalized: boolean; error: PathError | null; root: boolean };

/**
 * 路径输入框里写的是去掉开头 / 的部分（前面的 / 画在格子外）。规范化同服务端（补开头的 /、合并重复的 /、去掉结尾的 /）；
 * 写的和规范化后的不一样（多了斜杠、空格）时提示「会保存为 …」。留空 = 根路径。
 */
export function pathPreview(host: string, input: string, edge: DomainEdge): PathPreview {
  const raw = String(input ?? "").trim();
  const path = normalizePath(raw);
  const error = validatePath(path);
  const typed = raw === "" ? "/" : raw.startsWith("/") ? raw : `/${raw}`;
  return { path, url: fullUrl(host, path, edge), normalized: typed !== path, error, root: path === "/" };
}

export const PATH_ERROR: Record<PathError, () => string> = {
  invalid: () => t("路径只能用英文字母、数字、- _ /"),
  reserved: () => t("__kumi 和 .well-known 是保留路径，换一个"),
  too_long: () => t("路径太长了（最多 255 个字符）"),
};

/** 路径被这个域名上别的在线页面占着（看得到的页面；看不到的由服务端在保存时报 lp_path_taken） */
export function pathHolder(path: string, pages: DomainPageRef[], selfId: string): DomainPageRef | null {
  return pages.find((p) => p.id !== selfId && normalizePath(p.path || "/") === path) ?? null;
}

/** 页面现在（或换到）的地址：Kumi 托管（/s/）、应用发布地址（独立站点）、客户域名 */
export type AddressEnd = { kind: "kumi" | "edge" | "domain"; url: string };

/**
 * 换地址时旧地址怎么处理（确认框里「旧地址」一行；页面已发布才问）：
 *   - 旧的是 Kumi 托管的 /s/ 地址、换到客户域名：自动跳到新地址，印过的二维码、投放链接都不失效；
 *   - 旧的是应用发布地址、换到客户域名：旧地址 301 到新地址（搜索引擎把收录并到新地址）；
 *   - 旧的是客户域名上的地址（换域名 / 换路径 / 回到 Kumi 地址）：1 分钟内停止访问（打开是 404）；
 *   - Kumi 地址之间改名字：旧地址马上打不开。
 * breaks = 旧地址会打不开（确认按钮用危险色，提醒换投放链接）。
 */
export function oldAddressCopy(from: AddressEnd, to: AddressEnd): { text: string; breaks: boolean } {
  if (from.kind === "domain") return { text: t("{old} 1 分钟内停止访问（打开是 404）：投放中的广告、发出去的链接要换成新地址", { old: from.url }), breaks: true };
  if (to.kind === "domain") {
    if (from.kind === "kumi") return { text: t("{old} 自动跳转到新地址，印过的二维码、投放链接都不失效", { old: from.url }), breaks: false };
    return { text: t("原来的应用发布地址 {old} 自动跳转到新地址，搜索引擎的收录也并过去", { old: from.url }), breaks: false };
  }
  return { text: t("{old} 马上打不开：投放中的广告、发出去的链接要换成新地址", { old: from.url }), breaks: true };
}

/**
 * 企划交接后的发布页默认选哪个域名：企划引用的 Ptengine 档案下只有一个可用（已连接）的域名时就是它，否则不预选。
 * 引用了多个档案时合在一起算（还是只有一个才预选）。
 */
export function planDefaultDomain(items: DomainListItem[], profileIds: string[]): DomainListItem | null {
  if (!profileIds.length) return null;
  const set = new Set(profileIds);
  const hits = items.filter((d) => d.status === "active" && d.profileAssetId && set.has(d.profileAssetId));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 改 Kumi 地址里的名字时撞上 slug 冷却（409 slug_cooling，details.retryAfter = 冷却还剩的秒数）：别的页面刚释放这个名字，
 * 各地缓存的旧映射最多 1 分钟才过期。就地倒计时，到 0 就能保存。left = 还剩几秒（≤ 0 时 null）
 */
export function slugCoolingCopy(left: number): string | null {
  if (left <= 0) return null;
  return t("这个名字刚被别的页面释放，{n} 秒后可用（各地缓存的旧地址要先过期）", { n: left });
}
