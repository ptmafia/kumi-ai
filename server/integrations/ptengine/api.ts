// Ptengine 接口（设计 2026-11-19 §14、§15；契约见 shared/ptengine.ts）。登录用户（Cookie）；导入 / 重新连接不收 API Key。
//   POST /api/ptengine/login                     { email, password }       → 需要验证码（verify）或可选的档案（pick）
//   POST /api/ptengine/login/verify              { ticket, code }          → pick
//   POST /api/ptengine/login/profiles            { ticket }                → pick（票据有效时刷新列表）
//   POST /api/ptengine/import                    { ticket, sids, parentId? } → 导入结果与本体初始化
//   GET  /api/ptengine/profiles/:id                                          → 档案详情（连接状态、域名、追踪代码、被谁用着）
//   POST /api/ptengine/profiles/:id/reconnect    { ticket }                → 重新连接
//   GET  /api/ptengine/profiles/:id/init                                     → 导入后一键初始化的清单（从库里推导，init.ts）
//   GET  /api/ptengine/init?ids=a,b                                          → 几个档案的清单一次取（完成页轮询）
//   POST /api/ptengine/profiles/:id/init/retry   { step }                  → 重试一步（ontology / assign / v5），返回清单
//   POST /api/ptengine/profiles/:id/init/undo    { domainId, redo? }       → 撤回（redo = 撤销撤回）自动归属的域名，返回清单
//   POST /api/ptengine/:profileId/graphql                                    → 代理（server/integrations/ptengine/proxy.ts）
//   *    /api/ptengine/:profileId/rest/<path>                                → 代理
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { parse, type Context } from "../../store";
import { requestLocale } from "../../locale.ts";
import { importProfiles, listImportable, reconnectProfile, startLogin, verifyLogin } from "./auth.ts";
import { isProfileId, profileDetail } from "./profiles.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

const ticket = z.string().min(10).max(8000);

export async function handlePtengineApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, url: URL, h: Helpers): Promise<boolean> {
  const { send, json } = h;
  if (parts[1] === "login" && method === "POST") {
    if (parts.length === 2) {
      const b = parse(z.object({ email: z.string().trim().min(1).max(320), password: z.string().min(1).max(512) }).strict(), await json(req, 4096));
      return send(res, await startLogin(ctx, b)), true;
    }
    if (parts.length === 3 && parts[2] === "verify") {
      const b = parse(z.object({ ticket, code: z.string().trim().min(4).max(12) }).strict(), await json(req, 16 * 1024));
      return send(res, await verifyLogin(ctx, b)), true;
    }
    if (parts.length === 3 && parts[2] === "profiles") {
      const b = parse(z.object({ ticket }).strict(), await json(req, 16 * 1024));
      return send(res, await listImportable(ctx, b.ticket)), true;
    }
    return false;
  }
  if (parts[1] === "import" && parts.length === 2 && method === "POST") {
    const b = parse(z.object({ ticket, sids: z.array(z.string().trim().min(1).max(32)).min(1).max(200), parentId: z.string().max(80).nullable().optional() }).strict(), await json(req, 64 * 1024));
    return send(res, await importProfiles(ctx, { ...b, locale: requestLocale(req) })), true;
  }
  if (parts[1] === "init" && parts.length === 2 && method === "GET") {
    const { initViews } = await import("./init.ts");
    const ids = String(url.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(isProfileId);
    return send(res, await initViews(ctx, ids, requestLocale(req))), true;
  }
  if (parts[1] === "profiles" && parts[2] && isProfileId(parts[2])) {
    const id = parts[2];
    if (parts.length === 3 && method === "GET") return send(res, await profileDetail(ctx, id)), true;
    if (parts.length === 4 && parts[3] === "reconnect" && method === "POST") {
      const b = parse(z.object({ ticket }).strict(), await json(req, 16 * 1024));
      return send(res, await reconnectProfile(ctx, id, b)), true;
    }
    if (parts[3] === "init") {
      const { initView, retryInitStep, undoAssign } = await import("./init.ts");
      const ui = requestLocale(req);
      if (parts.length === 4 && method === "GET") return send(res, await initView(ctx, id, ui)), true;
      if (parts.length === 5 && parts[4] === "retry" && method === "POST") {
        const b = parse(z.object({ step: z.enum(["ontology", "assign", "v5"]) }).strict(), await json(req, 4096));
        return send(res, await retryInitStep(ctx, id, b.step, ui)), true;
      }
      if (parts.length === 5 && parts[4] === "undo" && method === "POST") {
        const b = parse(z.object({ domainId: z.string().min(1).max(80), redo: z.boolean().optional() }).strict(), await json(req, 4096));
        return send(res, await undoAssign(ctx, id, b.domainId, !!b.redo, ui)), true;
      }
      return false;
    }
    return false;
  }
  if (parts[1] && isProfileId(parts[1])) {
    const { handleProxy } = await import("./proxy.ts");
    if (parts[2] === "graphql" && parts.length === 3) return handleProxy(req, res, ctx, parts[1], "graphql", "", "");
    if (parts[2] === "rest" && parts.length >= 4) {
      // 原样取路径（parts 是按 / 切过的，保留编码）
      const prefix = `/api/ptengine/${parts[1]}/rest/`;
      const rest = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : parts.slice(3).join("/");
      return handleProxy(req, res, ctx, parts[1], "rest", rest, url.search);
    }
  }
  return false;
}
