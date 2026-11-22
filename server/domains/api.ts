// 客户自定义域名的接口（设计 docs/superpowers/specs/2026-11-22-domains.md §3.3、§3.4、§3.8；契约 shared/domains/api.ts）：
//   GET    /api/domains                       → { enabled, items, used, limit }
//   POST   /api/domains                       { host, profileAssetId?, registerPtengine? } → 详情（registerPtengine = 明确勾选登记进档案采集范围，开关开时才登记）
//   GET    /api/domains/:id                   → 详情（两条 DNS 记录、逐条检测结果、证书状态、使用中的页面、下一步）
//   PATCH  /api/domains/:id                   { profileAssetId, confirm?, registerPtengine? } → 详情（有已发布页面时先 409 domain_profile_confirm）
//   DELETE /api/domains/:id?takeDownAll=1&removeFromProfile=1 → { ok, ptengineRemove? }（有已发布页面时 409 domain_has_pages）
//   POST   /api/domains/:id/check | reissue | restart → 详情
//   PUT    /api/domains/:id/routing           { redirectHost?: 主机 | null, notFoundPageId?: 页面 id | null } → 详情（C2 整域跳转 / C4 自己的 404 页）
//   GET    /api/domains/:id/path-check?path=&pageId= → { path, status }（路径实时检查：available / taken / invalid / reserved / too_long）
//   POST   /api/domains/:id/redeploy { mode: retry | continue } → 详情（换档案后页面的重新部署：重试 / 继续）
//   POST   /api/domains/:id/ptengine/recheck  → 详情 + recheck（Ptengine 档案设置里看到了 / 没看到）
//   POST   /api/domains/:id/ptengine/register { confirm: true } → 详情（开关关着 409 ptengine_reg_unavailable）
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parse, type Context } from "../store";
import { requestLocale } from "../locale.ts";
import { addDomain, checkDomainPath, checkNow, deleteDomain, domainView, isDomainId, listDomains, redeployDomain, reissueDomain, restartDomain, setDomainProfile, setDomainRouting } from "./service.ts";
import { recheckRegistration, registerTrackingDomain } from "./ptengine-reg.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const assetRef = z.string().trim().min(1).max(80);

export async function handleDomainsApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  if (parts.length === 1) {
    if (method === "GET") return send(res, await listDomains(ctx)), true;
    if (method === "POST") {
      const b = parse(z.object({ host: z.string().max(2048), profileAssetId: assetRef.nullable().optional(), registerPtengine: z.boolean().optional() }).strict(), await json(req, 8 * 1024));
      return send(res, await addDomain(ctx, b)), true;
    }
    return false;
  }
  const id = parts[1];
  if (!isDomainId(id)) return false;
  if (parts.length === 2) {
    if (method === "GET") return send(res, await domainView(ctx, id)), true;
    if (method === "PATCH") {
      const b = parse(z.object({ profileAssetId: assetRef.nullable(), confirm: z.boolean().optional(), registerPtengine: z.boolean().optional() }).strict(), await json(req, 8 * 1024));
      return send(res, await setDomainProfile(ctx, id, b, requestLocale(req))), true;
    }
    if (method === "DELETE") {
      const on = (k: string) => ["1", "true"].includes(url.searchParams.get(k) ?? "");
      const r = await deleteDomain(ctx, id, { takeDownAll: on("takeDownAll"), removeFromProfile: on("removeFromProfile") }, requestLocale(req));
      return send(res, { ok: true, ...r }), true;
    }
    return false;
  }
  if (parts.length === 3 && parts[2] === "routing" && method === "PUT") {
    const b = parse(z.object({ redirectHost: z.string().max(253).nullable().optional(), notFoundPageId: assetRef.nullable().optional() }).strict(), await json(req, 4 * 1024));
    return send(res, await setDomainRouting(ctx, id, b)), true;
  }
  if (parts.length === 3 && parts[2] === "path-check" && method === "GET") {
    const q = parse(z.object({ path: z.string().max(1000), pageId: z.string().max(80).optional() }), { path: url.searchParams.get("path") ?? "", ...(url.searchParams.get("pageId") ? { pageId: url.searchParams.get("pageId") } : {}) });
    return send(res, await checkDomainPath(ctx, id, q.path, q.pageId ?? null)), true;
  }
  if (parts.length === 3 && method === "POST") {
    if (parts[2] === "check") return send(res, await checkNow(ctx, id)), true;
    if (parts[2] === "reissue") return send(res, await reissueDomain(ctx, id)), true;
    if (parts[2] === "restart") return send(res, await restartDomain(ctx, id)), true;
    if (parts[2] === "redeploy") {
      const b = parse(z.object({ mode: z.enum(["retry", "continue"]) }).strict(), await json(req, 1024));
      return send(res, await redeployDomain(ctx, id, b.mode, requestLocale(req))), true;
    }
  }
  if (parts.length === 4 && parts[2] === "ptengine" && method === "POST") {
    if (parts[3] === "recheck") {
      const { recheck } = await recheckRegistration(ctx, id, requestLocale(req));
      return send(res, { ...(await domainView(ctx, id)), recheck }), true;
    }
    if (parts[3] === "register") {
      // 正文只收明确勾选；站点编号一律用档案自己的，不收调用方给的
      const b = parse(z.object({ confirm: z.boolean().optional() }).strict(), await json(req, 1024));
      await registerTrackingDomain(ctx, id, b);
      return send(res, await domainView(ctx, id)), true;
    }
  }
  return false;
}
