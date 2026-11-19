/**
 * 落地页列表 / 新建 / 发布 / 数据页的纯函数（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8、§14，静态稿 05、07；
 * tests/landing-pages-pages.test.ts）。
 */
import type { Tone } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { LandingPageAdMatch, LandingPageHost, LandingPageStatsDay, LandingPageStatus, LandingPageSummary } from "../../../shared/landing-pages/api.ts";
import type { ModuleListRow } from "@/features/modules/ModuleListPage";

// ── 托管方式（界面不写供应商名） ──

/** edge = 工作空间开了应用发布，发到独立的站点地址；kumi = Kumi 自己托管（/s/<地址>/） */
export function hostingLabel(host: LandingPageHost): { title: string; hint: string } {
  return host === "edge"
    ? { title: t("应用发布（独立站点）"), hint: t("和工作空间里的应用一样，发到独立的站点地址，全球就近访问。") }
    : { title: t("Kumi 托管"), hint: t("页面由 Kumi 直接提供，地址在 Kumi 的域名下。工作空间开通应用发布后，下次发布改为发到独立站点。") };
}

// ── 列表 ──

export const LP_STATUS: Record<LandingPageStatus, { label: () => string; tone: Tone }> = {
  draft: { label: () => t("lp-status::草稿"), tone: "neutral" },
  published: { label: () => t("lp-status::已发布"), tone: "ok" },
};

/** 列表的一行：名字下面写线上第几版与最近 7 天的打开 / 提交 */
export function landingRow(p: LandingPageSummary): ModuleListRow {
  const s = LP_STATUS[p.status] ?? LP_STATUS.draft;
  const detail =
    p.status === "published" && p.publishedVersion
      ? t("线上第 {v} 版 · 近 7 天打开 {views} 次、提交 {submits} 次", { v: p.publishedVersion, views: p.last7d.views, submits: p.last7d.submits })
      : t("还没发布");
  return { id: p.id, name: p.name, status: { label: s.label(), tone: s.tone }, detail, updatedAt: p.updatedAt, ownerName: p.ownerName };
}

// ── 数据页 ──

export type SeriesDay = LandingPageStatsDay & { rate: number | null };

/** 提交率 = 提交 ÷ 打开；没有打开时没有提交率 */
export const submitRate = (views: number, submits: number): number | null => (views > 0 ? submits / views : null);

const pad = (n: number) => String(n).padStart(2, "0");
/** YYYY-MM-DD 加 n 天（按 UTC 算，避开夏令时） */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const x = new Date(Date.UTC(y!, m! - 1, d! + n));
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
}

/** 按天的序列：from..to 每天一行，没有数据的日子补 0；范围外的行不要 */
export function statsSeries(days: LandingPageStatsDay[], from: string, to: string): SeriesDay[] {
  const by = new Map(days.map((d) => [d.day, d]));
  const out: SeriesDay[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) {
    const x = by.get(d);
    const views = x?.views ?? 0;
    const clicks = x?.clicks ?? 0;
    const submits = x?.submits ?? 0;
    out.push({ day: d, views, clicks, submits, rate: submitRate(views, submits) });
  }
  return out;
}

// ── 发布页 ──

/** 「广告落地页匹配」这一行：本体里真有落地页地址对上这页的广告对象时才有（设计 §8 最后一条，做不到的不放） */
export function adMatchRow(m: LandingPageAdMatch | undefined): { text: string } | null {
  if (!m || m.count <= 0) return null;
  return { text: t("本体里有 {n} 个对象（{types}）的落地页地址就是这页", { n: m.count, types: m.types.join("、") }) };
}

// ── 新建：照 Figma 还原 ──

/** figma.com 的设计稿 / 文件链接 */
export function isFigmaUrl(s: string): boolean {
  try {
    const u = new URL(s.trim());
    // i18n-ignore：结构——认 Figma 链接的主机与路径；没命中就提示不是设计稿链接，不发
    return u.protocol === "https:" && /(^|\.)figma\.com$/i.test(u.hostname) && /^\/(design|file|proto)\//.test(u.pathname);
  } catch {
    return false;
  }
}

/** 「照 Figma 还原」发进搭建会话的第一条话：链接 + 用户补的要求 */
export function figmaPrompt(url: string, extra: string): string {
  const more = extra.trim();
  return more
    ? t("照这份 Figma 设计稿还原成落地页：{url}\n补充要求：{extra}", { url: url.trim(), extra: more })
    : t("照这份 Figma 设计稿还原成落地页：{url}", { url: url.trim() });
}

/** 「这页在本体里」：落地页对象写没写进去（类型在本体里的状态，设计 §8「本体」、§14-4 同一套） */
export type LpOntologyState = "after_publish" | "live" | "draft" | "missing" | "unknown";
export function lpOntologyStatus(p: { published: boolean; onto: { published: string[]; draft: string[] } | null }): { state: LpOntologyState; text: string } {
  if (!p.published) return { state: "after_publish", text: t("第一次发布时写进本体：「落地页」对象（名称、地址、线上版本、转化目标），每天的打开、点击、提交写成「落地页每日数据」") };
  if (!p.onto) return { state: "unknown", text: t("看不到本体的状态：你没有本体的查看权限") };
  if (p.onto.published.includes("landing_page")) return { state: "live", text: t("已写进本体：「今天」、指标和自动规则能直接用这页的数据") };
  if (p.onto.draft.includes("landing_page")) return { state: "draft", text: t("「落地页」类型在本体草稿里：本体发布后自动写入（打开这页时补上），最近 30 天的数据一起补上") };
  return { state: "missing", text: t("本体里还没有「落地页」类型：有本体编辑权限的人打开这页时会建好") };
}

/**
 * 改地址时预览新地址：Kumi 托管把路径里 /s/<地址> 那一段换掉；独立站点的地址由模板生成（站点名 lp-<地址>），只换主机名或路径里
 * 等于 lp-<地址> 的那一段。按 URL 结构换，不做整串替换（地址名碰巧出现在域名别处时不会误换）。
 */
export function addressPreview(planned: { host: LandingPageHost; url: string }, slug: string, next: string): string {
  const name = next || "…";
  let u: URL;
  try {
    u = new URL(planned.url);
  } catch {
    return planned.url;
  }
  const segs = u.pathname.split("/");
  if (planned.host === "kumi") {
    const i = segs.lastIndexOf(slug);
    if (i > 0 && segs[i - 1] === "s") segs[i] = name;
    return `${u.protocol}//${u.host}${segs.join("/")}${u.search}`;
  }
  const edge = `lp-${slug}`;
  const labels = u.hostname.split(".");
  const h = labels.indexOf(edge);
  if (h >= 0) {
    labels[h] = `lp-${name}`;
    return `${u.protocol}//${labels.join(".")}${u.port ? `:${u.port}` : ""}${u.pathname}${u.search}`;
  }
  const p = segs.lastIndexOf(edge);
  if (p >= 0) segs[p] = `lp-${name}`;
  return `${u.protocol}//${u.host}${segs.join("/")}${u.search}`;
}
