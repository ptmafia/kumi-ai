/**
 * 落地页的导出与数据（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」「数据」）：
 * - ZIP 自托管（GET …/zip?version=）：index.html（图片与字体相对路径、信标照样注入，自托管的页面数据也回到 Kumi；代码标签按现在的设置合并注入）+ img/* + fonts/*（子集）。不给 version 用草稿现编。
 * - 复制成品到资产库（POST …/copy-to-assets?version=）：成品变成页面资产（图片内联成 data: 地址，合计超过 8MB 时保留原地址），不带信标。
 * - 数据（GET …/stats?from&to）：按天的打开 / 点击 / 提交（区间里没数据的日子补 0），点击按埋点名、提交按表单，提交率 = 提交 ÷ 打开。
 */
import type { ServerResponse } from "node:http";
import { zipSync } from "fflate";
import { repo } from "../db/data-source.ts";
import { Assets, Forms, LandingPages, LandingPageStats } from "../db/entities.ts";
import { In } from "typeorm";
import { readStoredBytes } from "../engine/assets.ts";
import { createAsset } from "../assets/repo.ts";
import { fail, requireEdit, type Context } from "../store";
import { IMAGE_MIME, imageRefsIn } from "../../shared/images.ts";
import type { LandingPageStats as Stats, LandingPageStatsDay } from "../../shared/landing-pages/api.ts";
import { compilePage, compileFor, mediaShasOf, type PageSeoInput } from "./compile.ts";
import { asUser, issuesOf, loadPage, plannedHost, versionCompiled, versionRow, versionSource } from "./service.ts";
import { faviconIcons, snapshotFor, versionSnapshot } from "./seo.ts";
import { publicBaseUrl } from "../oauth.ts";
import { todayOf } from "./beacon.ts";
import type { PublishedFont } from "../../shared/fonts/files.ts";

/** 要导出的那一份成品：给了 version 用那一版（连同它的 SEO 快照），否则草稿现编（SEO 用现在的设置） */
async function documentOf(ctx: Context, id: string, version: number | null, withFonts = false): Promise<{ name: string; pageId: string; source: string; document: string; issues: ReturnType<typeof issuesOf>; seo: PageSeoInput; fonts: PublishedFont[] }> {
  const { asset, row } = await loadPage(ctx, id);
  // 自托管的页面地址不知道：og:image 的绝对地址按规范地址，没有就按发布地址（还没发布按将要发布的地址）
  const pageUrlOf = async (canonical: string) => canonical || row.publishedUrl || (await plannedHost(ctx, row.slug, publicBaseUrl())).url;
  if (version !== null) {
    // 版本里存下的成品原样用（不重编）
    const v = await versionRow(ctx, row, version);
    const snapshot = await versionSnapshot(v);
    const source = await versionSource(v);
    // 字体（下载 ZIP 时）：与发布同一份清单（这一版没算过就算一次并记下）
    const fonts = !withFonts ? [] : await (await import("../fonts/publish.ts")).fontsForVersion(ctx.workspaceId, v, source, await mediaShasOf(ctx.workspaceId, row.id));
    return { name: asset.name, pageId: row.id, source, document: (await versionCompiled(v)) ?? "", issues: issuesOf(v), seo: { snapshot, pageUrl: await pageUrlOf(snapshot?.seo.canonical ?? ""), icon32Sha: v.icon32Sha, icon180Sha: v.icon180Sha }, fonts };
  }
  const c = await compileFor(ctx, row.draft);
  const snapshot = await snapshotFor(ctx, row);
  const icons = await faviconIcons(ctx, snapshot.favicon);
  // 草稿现编：字体现算（不落库）
  const fonts = !withFonts ? [] : await (await import("../fonts/publish.ts")).computeFonts(ctx.workspaceId, row.draft, await mediaShasOf(ctx.workspaceId, row.id), c.document);
  return { name: asset.name, pageId: row.id, source: row.draft, document: c.document, issues: c.issues, seo: { snapshot, pageUrl: await pageUrlOf(snapshot.seo.canonical), icon32Sha: icons?.s32 ?? null, icon180Sha: icons?.s180 ?? null }, fonts };
}

const notCompiled = (): never => fail(409, "这一版没能生成成品，请在编辑器里检查页面结构", undefined, { code: "lp_not_compiled" });

export async function zipOf(ctx: Context, id: string, version: number | null): Promise<{ name: string; bytes: Uint8Array }> {
  const d = await documentOf(ctx, id, version, true);
  if (!d.document) notCompiled();
  // 自托管的 ZIP 带上合并后的代码标签（文件夹继承 + 页面自己的，按现在的设置；看不到的上级文件夹里的只给对这页有编辑权的人）；复制成页面资产不带（资产预览在沙箱里，不执行第三方代码）
  const row = await repo(LandingPages).findOne({ where: { id: d.pageId, workspaceId: ctx.workspaceId }, select: { id: true, settings: true } });
  const code = row ? (await (await import("./code.ts")).effectiveCodeFor(ctx.workspaceId, row, { viewer: ctx })).parts : null;
  const page = await compilePage(d.source, d.pageId, { document: d.document, issues: d.issues, seo: d.seo, fonts: d.fonts, code });
  const entries: Record<string, Uint8Array> = {};
  for (const [path, bytes] of Object.entries(page.files)) entries[path.replace(/^\//, "")] = bytes;
  return { name: d.name, bytes: zipSync(entries, { level: 6 }) };
}

export function sendDownload(res: ServerResponse, bytes: Uint8Array, contentType: string, title: string, ext: string): void {
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const name = `${title}-${stamp}.${ext}`.replace(/[\\/:*?"<>|\r\n]/g, "_");
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": bytes.byteLength,
    "Content-Disposition": `attachment; filename="landing-page-${stamp}.${ext}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "no-store",
  });
  res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

const INLINE_MAX = 8 * 1024 * 1024;

/** 成品复制成页面资产（编辑者以上） */
export async function copyToAssets(ctx: Context, id: string, version: number | null): Promise<{ id: string }> {
  requireEdit(ctx);
  const d = await documentOf(ctx, id, version);
  if (!d.document) notCompiled();
  let html = d.document;
  const have = await mediaShasOf(ctx.workspaceId, d.pageId);
  const refs = imageRefsIn(html).filter((r) => have.has(r.sha));
  const data = new Map<string, string>();
  let total = 0;
  for (const r of refs) {
    const bytes = await readStoredBytes(ctx, r.sha).catch(() => null);
    if (!bytes) continue;
    total += bytes.byteLength;
    if (total > INLINE_MAX) break;
    data.set(`${r.sha}.${r.ext}`, `data:${IMAGE_MIME[r.ext]};base64,${bytes.toString("base64")}`);
  }
  // i18n-ignore：结构 · 图片资产地址（与语言无关）；没命中就保留原地址
  html = html.replace(/(?:https?:\/\/[^\s"'()<>]*?)?\/api\/files\/[A-Za-z0-9_-]{1,80}\/([a-f0-9]{64}\.(?:png|jpg|gif|webp|avif))/g, (m, file: string) => data.get(file) ?? m);
  const a = await createAsset(asUser(ctx), "page", d.name.slice(0, 120), { content: html, agentId: "", sessionId: "" });
  return { id: a.id };
}

// ── 数据 ───────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 统计区间：都不给是最近 30 天（含今天）；最长 366 天 */
export async function statsRange(workspaceId: string, from?: string | null, to?: string | null, days?: number | null): Promise<{ from: string; to: string }> {
  if ((from && !DAY_RE.test(from)) || (to && !DAY_RE.test(to))) fail(400, "日期格式是 YYYY-MM-DD", undefined, { code: "invalid_period" });
  if (days !== null && days !== undefined && (!Number.isInteger(days) || days < 1 || days > 366)) fail(400, "一次最多看 366 天", undefined, { code: "invalid_period" });
  // 「最近 N 天」按工作空间时区的今天往回数（含今天）
  const end = to || (await todayOf(workspaceId));
  const start = from || addDays(end, -((days ?? 30) - 1));
  if (start > end) fail(400, "开始日期不能晚于结束日期", undefined, { code: "invalid_period" });
  if (Date.parse(end) - Date.parse(start) > 366 * 86_400_000) fail(400, "一次最多看 366 天", undefined, { code: "invalid_period" });
  return { from: start, to: end };
}

export async function pageStats(ctx: Context, id: string, period: { from?: string | null; to?: string | null; days?: number | null } = {}): Promise<Stats> {
  const { row } = await loadPage(ctx, id);
  const { from, to } = await statsRange(ctx.workspaceId, period.from, period.to, period.days);
  const rows = await repo(LandingPageStats)
    .createQueryBuilder("s")
    .where(`s."workspaceId" = :ws AND s."pageId" = :p AND s.day >= :from AND s.day <= :to`, { ws: ctx.workspaceId, p: row.id, from, to })
    .getMany();
  const byDay = new Map<string, LandingPageStatsDay>();
  for (let d = from; d <= to; d = addDays(d, 1)) byDay.set(d, { day: d, views: 0, clicks: 0, submits: 0 });
  const clicks = new Map<string, number>();
  const submits = new Map<string, number>();
  for (const r of rows) {
    const day = byDay.get(r.day);
    const n = Number(r.count);
    if (!day) continue;
    if (r.kind === "view") day.views += n;
    else if (r.kind === "click") {
      day.clicks += n;
      if (r.key) clicks.set(r.key, (clicks.get(r.key) ?? 0) + n);
    } else if (r.kind === "submit") {
      day.submits += n;
      if (r.key) submits.set(r.key, (submits.get(r.key) ?? 0) + n);
    }
  }
  const days = [...byDay.values()];
  const totals = days.reduce((t, d) => ({ views: t.views + d.views, clicks: t.clicks + d.clicks, submits: t.submits + d.submits }), { views: 0, clicks: 0, submits: 0 });
  const ranked = (m: Map<string, number>) => [...m].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  // 提交按表单：key 是表单的公开码，换成这个工作空间里那份表单的名字（找不到的——删了、别的空间——只给码）
  const byCode = new Map<string, string>();
  if (submits.size) {
    const forms = await repo(Forms).find({ where: { workspaceId: ctx.workspaceId, code: In([...submits.keys()]) }, select: { id: true, code: true } });
    const names = forms.length ? await repo(Assets).find({ where: { id: In(forms.map((f) => f.id)) }, select: { id: true, name: true } }) : [];
    for (const f of forms) {
      const n = names.find((a) => a.id === f.id)?.name;
      if (n) byCode.set(f.code, n);
    }
  }
  const submitsByKey = ranked(submits).map((r) => (byCode.has(r.key) ? { ...r, name: byCode.get(r.key)! } : r));
  return { from, to, days, totals: { ...totals, submitRate: totals.views ? totals.submits / totals.views : null }, clicksByKey: ranked(clicks), submitsByKey };
}
