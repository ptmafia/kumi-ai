/**
 * 落地页的数据信标（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「发布」、§9）：
 *
 *   OPTIONS|POST /api/public/landing-pages/:id/events   { kind: "view" | "click" | "submit", key? }
 *
 * - 由 server/api.ts 在 ensureOrigin（CSRF 检查）之前经 server/modules/public-router.ts 分派：边缘站点、自托管的 ZIP、Kumi 托管页都往这里发。
 *   CORS 回 `*`、永不带凭据；不读也不发 Cookie。正文按 JSON 解析（信标发 text/plain，跨域不触发预检）。
 * - 只收已发布、资产还在的页面；按 IP + 页面、按页面限流（跨节点共享的数据库计数，server/cluster/ratelimit.ts）；正文 ≤ 4KB；打开不带 key。
 * - key 只收线上那一版的白名单（版本行 trackKeys：页面里的埋点名、Kumi 表单的公开码，发布时由版本源算出；页面挂着没结束的 A/B 测试时并上版本 B 的），别的 key 记成 ''（照样计数，不按 key 分开）：
 *   匿名访客造不出无数个 key 把统计表撑大。
 * - 按天聚合进 landing_page_stats（day 是工作空间时区的本地日期，key 没有时为 ''），先插一行 0 再 +1（两条语句，计数不会丢）；
 *   之后按节流把这一天写进本体「落地页日数据」对象（ontology.ts 的可恢复定时任务，类型已发布才写）。
 * - 时区与白名单只在进程内缓存加速：改时区、发布 / 下线时经跨节点失效通道（server/cluster/invalidate.ts）清掉各节点的，另有短 TTL 兜底。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { repo } from "../db/data-source.ts";
import { Assets, LandingPages, LandingPageStats, LandingPageVersions } from "../db/entities.ts";
import { ApiError, fail } from "../store";
import { clientIp } from "../auth.ts";
import { ExpiringMap } from "../rate-window.ts";
import { rateLimit, _resetRateLimitsForTests } from "../cluster/ratelimit.ts";
import { onInvalidate } from "../cluster/invalidate.ts";
import { requestLocale } from "../locale.ts";
import { msg, translate } from "../../shared/i18n/index.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import type { BeaconKind } from "../../shared/landing-pages/api.ts";

const KINDS: BeaconKind[] = ["view", "click", "submit"];
const MAX_BODY = 4 * 1024;
const LIMITS = { perIpPageMinute: 120, perPageMinute: 20_000 } as const;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Max-Age": "600",
};

// ── 工作空间时区（按天聚合用） ─────────────────────────────────────────

const zones = new ExpiringMap<{ tz: string; until: number }>((v) => v.until);
// 改了工作空间时区（server/workspace-timezone.ts）：各节点清掉这个工作空间的
onInvalidate("ws-tz", (ws) => (ws ? zones.delete(ws) : zones.clear()));

async function zoneOf(workspaceId: string): Promise<string> {
  const hit = zones.get(workspaceId);
  if (hit) return hit.tz;
  const { storedWorkspaceTimezone } = await import("../workspace-timezone.ts");
  const tz = (await storedWorkspaceTimezone(workspaceId).catch(() => null)) || "UTC";
  zones.set(workspaceId, { tz, until: Date.now() + 10 * 60_000 });
  return tz;
}

/** 工作空间时区的今天（YYYY-MM-DD） */
export async function todayOf(workspaceId: string, at = Date.now()): Promise<string> {
  return dateInZone(at, await zoneOf(workspaceId));
}

// ── 记数 ───────────────────────────────────────────────────────────────

/** 一次计数：没有这一行先插 0（并发时只有一个插进去），再 +1 */
export async function bump(workspaceId: string, pageId: string, day: string, kind: BeaconKind, key: string): Promise<void> {
  await repo(LandingPageStats).createQueryBuilder().insert().values({ pageId, day, kind, key, workspaceId, count: 0 }).orIgnore().execute();
  await repo(LandingPageStats)
    .createQueryBuilder()
    .update()
    .set({ count: () => `"count" + 1` })
    .where(`"pageId" = :p AND day = :d AND kind = :k AND "key" = :key`, { p: pageId, d: day, k: kind, key })
    .execute();
}

/** 埋点名 / 表单：去掉控制字符与首尾空白，最多 128 字；打开不带 key */
export function cleanKey(kind: BeaconKind, raw: unknown): string {
  if (kind === "view" || typeof raw !== "string") return "";
  // i18n-ignore：结构 · 去掉控制字符（与语言无关）
  return raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 128);
}

/** 线上版本的 key 白名单（按页面 + 版本缓存 1 分钟） */
const allow = new ExpiringMap<{ click: Set<string>; submit: Set<string>; until: number }>((v) => v.until);
async function allowedKeys(pageId: string, version: number): Promise<{ click: Set<string>; submit: Set<string> }> {
  const k = `${pageId}:${version}`;
  const hit = allow.get(k);
  if (hit) return hit;
  const v = await repo(LandingPageVersions).findOne({ where: { pageId, version }, select: { pageId: true, version: true, trackKeys: true } });
  let raw: { click?: unknown; submit?: unknown } = {};
  try {
    raw = JSON.parse(v?.trackKeys || "{}");
  } catch {
    /* 坏数据按空 */
  }
  const set = (x: unknown) => new Set(Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
  // 页面挂着没结束的 A/B 测试：版本 B 的埋点名与表单也收（并集编译，server/abtests/union.ts）；读不到版本 B 时只收线上那一版的
  const variant = await (await import("../abtests/union.ts")).unionTrackKeys(pageId).catch(() => null);
  const out = { click: set([...(Array.isArray(raw.click) ? raw.click : []), ...(variant?.click ?? [])]), submit: set([...(Array.isArray(raw.submit) ? raw.submit : []), ...(variant?.submit ?? [])]), until: Date.now() + 60_000 };
  allow.set(k, out);
  return out;
}

// 发布 / 下线 / 改地址 / 进回收站（server/landing-pages/hosting.ts forgetHosted 广播）：各节点清掉白名单缓存（按页面 + 版本，1 分钟 TTL 兜底）
onInvalidate("lp", () => allow.clear());

/** 计数在数据库里（server/cluster/ratelimit.ts）：多个节点合计受同一个上限约束 */
async function hit(key: string, limit: number): Promise<boolean> {
  return (await rateLimit(`lp:${key}`, limit, 60_000)).ok;
}

/** 测试用：清空限流计数 */
export async function resetBeaconRateLimits(): Promise<void> {
  await _resetRateLimitsForTests("lp:");
  allow.clear();
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers["content-length"]) > MAX_BODY) fail(413, "请求内容过大", undefined, { code: "body_too_large" });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) fail(413, "请求内容过大", undefined, { code: "body_too_large" });
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
  } catch {
    fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
  }
}

function send(req: IncomingMessage, res: ServerResponse, status: number, body?: unknown): void {
  const json = body === undefined ? undefined : JSON.stringify(body);
  res.writeHead(status, { ...(json ? { "Content-Type": "application/json; charset=utf-8" } : {}), "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff", ...(status === 413 ? { Connection: "close" } : {}), ...CORS });
  res.end(req.method === "HEAD" ? undefined : json);
}

export async function handleBeacon(req: IncomingMessage, res: ServerResponse, rawId: string): Promise<void> {
  try {
    if (req.method === "OPTIONS") return send(req, res, 204);
    let id = "";
    try {
      id = decodeURIComponent(rawId);
    } catch {
      fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
    }
    const row = id.length <= 64 ? await repo(LandingPages).findOne({ where: { id }, select: { id: true, workspaceId: true, publishedVersion: true } }) : null;
    const asset = row?.publishedVersion ? await repo(Assets).findOne({ where: { id: row.id }, select: { id: true, deletedAt: true } }) : null;
    if (!row || !asset || (asset.deletedAt !== null && asset.deletedAt !== undefined)) fail(404, "找不到这个页面", undefined, { code: "page_not_found" });
    const ip = clientIp(req);
    if (!(await hit(`ip:${row!.id}:${ip}`, LIMITS.perIpPageMinute)) || !(await hit(`page:${row!.id}`, LIMITS.perPageMinute)))
      throw new ApiError(429, msg("请求太频繁了，请一分钟后再试"), { code: "rate_limited", retryAfter: 60 });
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "请求体必须是 JSON 对象", undefined, { code: "invalid_body" });
    const kind = (body as { kind?: unknown }).kind as BeaconKind;
    if (!KINDS.includes(kind)) fail(400, "事件类型只能是 view、click 或 submit", undefined, { code: "invalid_body" });
    const day = await todayOf(row!.workspaceId);
    let key = cleanKey(kind, (body as { key?: unknown }).key);
    if (key) {
      const ok = await allowedKeys(row!.id, row!.publishedVersion!);
      if (!(kind === "click" ? ok.click : ok.submit).has(key)) key = "";
    }
    await bump(row!.workspaceId, row!.id, day, kind, key);
    const { scheduleDailySync } = await import("./ontology.ts");
    // 排「写进本体」失败不影响这次计数（已经记上了）：记日志，照常 204
    await scheduleDailySync(row!.workspaceId, row!.id, day).catch((e) => console.warn("[landing-pages] 排每日数据写本体失败：" + (e instanceof Error ? e.message : String(e))));
    send(req, res, 204);
  } catch (e) {
    const ui = requestLocale(req);
    if (e instanceof ApiError && e.status < 500) {
      if (e.retryAfter) res.setHeader("Retry-After", String(e.retryAfter));
      return send(req, res, e.status, { error: e.localized(ui), ...(e.code ? { code: e.code } : {}) });
    }
    console.warn("[landing-pages] 信标出错：" + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
    send(req, res, 500, { error: translate(ui, "服务出错了，请稍后重试") });
  }
}
