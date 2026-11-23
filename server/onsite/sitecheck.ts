/**
 * 客户站追踪代码检测（计划 2026-11-22-ptengine-native Task 28；设计 §9.9）：投到客户站的站内触达要那个页面装着这条所属档案的追踪代码，
 * Ptengine 的 SDK 才会在访客浏览器里判定人群、触发并显示弹窗。
 *
 * - 检测（checkOnsiteSite）：抓一次这条的网址（server/engine/web-tools.ts fetchResource：每一跳都过 safeFetch——不连本地 / 内网地址、带账号密码的地址拒绝、
 *   最多 5 跳、整次 15 秒、只读前 256KB），在 HTML 里找这个档案的追踪代码（server/landing-pages/code.ts hasPtengineTag：`<script src=".../ptengine.../<sid>.js">`，
 *   js.ptengine.jp / .com / 测试环境，以及旧写法 setAccount,<sid>；注释里的不算）。结果三态记在行上（siteCheck + siteCheckedAt）：
 *   found 找到了 / missing 没找到 / manual 人说「我已通过标签管理器安装」。打不开（超时、HTTP 错、不是网页）不改行上的结论，如实返回原因。
 *   页面里有 Google 跟踪代码管理器时一并告诉界面（tagManager），找不到时提示「可能装在标签管理器里」。
 * - 「我已通过标签管理器安装」（markOnsiteInstalled）：勾了按已安装处理（manual）；取消勾选回到「未检测」（null），要重新检测。
 *   发布 24 小时后还没有曝光时提醒「可能没装上」由日同步（Task 31）判断。
 * - 写一律条件写：网址还是检测时那个才写（网址在检测期间被改了，这次结果作废）。
 * 都要对这条有编辑权限（编辑者以上 + edit）；检测按这条（每分钟 6 次）与工作空间（每分钟 20 次）限流，跨节点。
 */
import { repo } from "../db/data-source.ts";
import { OnsiteMessages, type OnsiteMessageRow } from "../db/entities.ts";
import { ApiError, audit, fail, now, type Context } from "../store";
import { rateLimit } from "../cluster/ratelimit.ts";
import type { OnsiteSiteCheck } from "../../shared/onsite/schema.ts";
import type { OnsiteSiteCheckResult } from "../../shared/onsite/api.ts";
import { loadOnsite } from "./service.ts";

/** 抓页面：整次时限、最多读多少（追踪代码按 Ptengine 的安装说明在 <head> 里；只扫前 256KB，扫描本身线性） */
const SITE_FETCH_TIMEOUT_MS = 15_000;
const SITE_FETCH_MAX = 256 * 1024;
const SITE_CHECK_PER_MIN = 6;
/** 整个工作空间每分钟最多检测几次（跨节点）：防止拿它当抓取器 */
const SITE_CHECK_WS_PER_MIN = 20;

/** Google 跟踪代码管理器（gtm.js 或 GTM- 容器号）：追踪代码可能装在里面，抓下来的 HTML 里看不到 */
// i18n-ignore：结构 · 标签管理器的脚本地址与容器号写法（与语言无关；没命中只是不提示「可能装在标签管理器里」）
const TAG_MANAGER_RE = /googletagmanager\.com\/gtm\.js|\bGTM-[A-Z0-9]{4,}\b/;

/** 在页面 HTML 里找这个档案的追踪代码（纯函数，测试与检测共用） */
export async function trackingInHtml(html: string, sid: string): Promise<{ found: boolean; tagManager: boolean }> {
  const { hasPtengineTag } = await import("../landing-pages/code.ts");
  const head = html.slice(0, SITE_FETCH_MAX);
  return { found: hasPtengineTag(head, sid), tagManager: head.includes("googletagmanager.com/gtm.js") || TAG_MANAGER_RE.test(head) };
}

/** 打不开：行上的结论不动 */
const unreachable = (row: OnsiteMessageRow, reason: string): OnsiteSiteCheckResult => ({
  siteCheck: (row.siteCheck as OnsiteSiteCheck | null) ?? null,
  checkedAt: row.siteCheckedAt == null ? null : Number(row.siteCheckedAt),
  outcome: "unreachable",
  reason,
  tagManager: false,
});

async function loadUrlTarget(ctx: Context, id: string) {
  const { row } = await loadOnsite(ctx, id, "edit");
  if (!row.siteUrl) fail(400, "这条站内触达投在 Kumi 落地页上，不用检测追踪代码", undefined, { code: "onsite_site_not_url" });
  return row;
}

/** 条件写检测结论：网址还是 url 才写；返回写没写成 */
async function writeCheck(workspaceId: string, id: string, url: string, check: OnsiteSiteCheck | null, at: number | null): Promise<boolean> {
  const r = await repo(OnsiteMessages).update({ id, workspaceId, siteUrl: url }, { siteCheck: check, siteCheckedAt: at, updatedAt: now() });
  return !!r.affected;
}

/**
 * 检测一次（POST /onsite-messages/:id/site-check）。抓到页面 → found / missing 写进行；打不开不改结论（outcome unreachable + 原因）；
 * 网址指向本地 / 内网 → 400 onsite_site_private（safeFetch 拒绝，一个请求都不发到那里）。
 */
export async function checkOnsiteSite(ctx: Context, id: string): Promise<OnsiteSiteCheckResult> {
  const row = await loadUrlTarget(ctx, id);
  const rl = await rateLimit(`onsite-site-check:${row.id}`, SITE_CHECK_PER_MIN, 60_000);
  if (!rl.ok) fail(429, "检测得太频繁了，{n} 秒后再试", { n: rl.retryAfter }, { code: "onsite_site_check_throttled", details: { retryAfter: rl.retryAfter } });
  const wl = await rateLimit(`onsite-site-check-ws:${ctx.workspaceId}`, SITE_CHECK_WS_PER_MIN, 60_000);
  if (!wl.ok) fail(429, "检测得太频繁了，{n} 秒后再试", { n: wl.retryAfter }, { code: "onsite_site_check_throttled", details: { retryAfter: wl.retryAfter, scope: "workspace" } });
  const url = row.siteUrl!;
  // 先过一遍地址校验（同 safeFetch 的规则）：指向本地 / 内网的明确拒绝；域名解析不了等按「打不开」如实返回
  const { validateUrl } = await import("../network.ts");
  const bad = await validateUrl(url).then(
    () => null,
    (e: unknown) => {
      if (e instanceof ApiError && e.code === "private_address") fail(400, "这个网址指向本地或内网地址，Kumi 不会去访问它：请填写公开的页面地址", undefined, { code: "onsite_site_private" });
      return e instanceof ApiError ? (e.code ?? `HTTP_${e.status}`) : "unreachable";
    },
  );
  if (bad) return unreachable(row, bad);
  const { fetchResource, decodeHtml } = await import("../engine/web-tools.ts");
  const got = await fetchResource(url, {
    accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
    max: SITE_FETCH_MAX,
    timeoutMs: SITE_FETCH_TIMEOUT_MS,
    accepts: (t) => !t || t === "text/html" || t === "application/xhtml+xml",
  });
  // 跳转到了本地 / 内网（safeFetch 每一跳都拒绝）也是 refused：如实按打不开返回
  if (!got.ok) return unreachable(row, got.code === "http_error" ? `HTTP_${got.status ?? 0}` : got.code);
  const t = await trackingInHtml(decodeHtml(got.bytes, got.contentType), row.sid);
  const check: OnsiteSiteCheck = t.found ? "found" : "missing";
  const at = now();
  if (!(await writeCheck(ctx.workspaceId, row.id, url, check, at))) fail(409, "检测期间这条的网址被改了：按新的网址重新检测", undefined, { code: "onsite_site_changed" });
  await audit(ctx, "onsite_message.site_check", row.id, { check, finalUrl: got.url }).catch(() => undefined);
  return { siteCheck: check, checkedAt: at, outcome: check, reason: null, tagManager: t.tagManager };
}

/** 「我已通过标签管理器安装」（POST /onsite-messages/:id/site-check/manual { installed }）：勾上 = manual；取消 = 回到未检测 */
export async function markOnsiteInstalled(ctx: Context, id: string, installed: boolean): Promise<OnsiteSiteCheckResult> {
  const row = await loadUrlTarget(ctx, id);
  // 已经检测到了的，勾不勾都是已安装：不把「找到了」降成手动
  if (installed && row.siteCheck === "found") return { siteCheck: "found", checkedAt: Number(row.siteCheckedAt), outcome: "found", reason: null, tagManager: false };
  const check: OnsiteSiteCheck | null = installed ? "manual" : null;
  const at = installed ? now() : null;
  if (!(await writeCheck(ctx.workspaceId, row.id, row.siteUrl!, check, at))) fail(409, "这条的网址刚被改过：刷新后再操作", undefined, { code: "onsite_site_changed" });
  await audit(ctx, "onsite_message.site_manual", row.id, { installed }).catch(() => undefined);
  return { siteCheck: check, checkedAt: at, outcome: installed ? "manual" : null, reason: null, tagManager: false };
}

/**
 * 新建对话框里先检测客户站（POST /onsite-messages/site-check { url, profileId? }；Task 30）：这个网址落到哪个档案（同建草稿的推导 profileFor），
 * 再抓一次页面找那个档案（或人选的 profileId，须是候选之一）的追踪代码。不写库：建好草稿后界面再按这条记一次结论（POST /:id/site-check）。
 * 编辑者以上；与按条检测共用工作空间的限流（每分钟 20 次，跨节点）。
 */
export async function precheckSite(ctx: Context, input: { url: string; profileId?: string }): Promise<import("../../shared/onsite/api.ts").OnsiteSitePrecheck> {
  const { requireEdit, authorize } = await import("../store");
  requireEdit(ctx.apiKeyId ? ctx : await authorize(ctx.userId, ctx.workspaceId));
  const { profileFor, normalizeSiteUrl } = await import("./service.ts");
  const s = normalizeSiteUrl(input.url);
  const r = await profileFor(ctx, { url: s.url });
  const base = { url: s.url, host: s.host, profile: r.profile, via: (r.via === "site_domain" || r.via === "covered" ? r.via : null) as "site_domain" | "covered" | null, candidates: r.candidates, hidden: r.hidden, outcome: null, reason: null, tagManager: false };
  if (r.hidden) return base;
  const pick = r.profile ?? (input.profileId ? (r.candidates.find((c) => c.id === input.profileId) ?? null) : null);
  if (input.profileId && !pick) fail(400, "选的档案不在可选范围里：请从列出的档案里选", undefined, { code: "onsite_profile_mismatch", details: { candidates: r.candidates } });
  if (!pick) return base;
  const wl = await rateLimit(`onsite-site-check-ws:${ctx.workspaceId}`, SITE_CHECK_WS_PER_MIN, 60_000);
  if (!wl.ok) fail(429, "检测得太频繁了，{n} 秒后再试", { n: wl.retryAfter }, { code: "onsite_site_check_throttled", details: { retryAfter: wl.retryAfter, scope: "workspace" } });
  const { validateUrl } = await import("../network.ts");
  const bad = await validateUrl(s.url).then(
    () => null,
    (e: unknown) => {
      if (e instanceof ApiError && e.code === "private_address") fail(400, "这个网址指向本地或内网地址，Kumi 不会去访问它：请填写公开的页面地址", undefined, { code: "onsite_site_private" });
      return e instanceof ApiError ? (e.code ?? `HTTP_${e.status}`) : "unreachable";
    },
  );
  const out = { ...base, profile: pick };
  if (bad) return { ...out, outcome: "unreachable", reason: bad };
  const { fetchResource, decodeHtml } = await import("../engine/web-tools.ts");
  const got = await fetchResource(s.url, { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", max: SITE_FETCH_MAX, timeoutMs: SITE_FETCH_TIMEOUT_MS, accepts: (t) => !t || t === "text/html" || t === "application/xhtml+xml" });
  if (!got.ok) return { ...out, outcome: "unreachable", reason: got.code === "http_error" ? `HTTP_${got.status ?? 0}` : got.code };
  const t = await trackingInHtml(decodeHtml(got.bytes, got.contentType), pick.sid);
  return { ...out, outcome: t.found ? "found" : "missing", tagManager: t.tagManager };
}
