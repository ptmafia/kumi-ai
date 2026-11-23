/**
 * 读档案的 Ptengine 套餐（站内触达的前提检查用；计划 2026-11-22-ptengine-native Task 26、设计 §9.7 / §9.9 / §9.10）。
 * 以档案连接凭证经内部只读 GraphQL（proxy.ts callInternalGraphql，固定文档 client.ts NP_PACKAGE_PTX_QUERY，不进代理白名单、浏览器与 Agent 调不到）读
 * getProfileNpPackageInfo(profileId) 的 ptxPrivilege / ptxPrivilegeUsage——Ptengine backend np-package.resolver.ts:67-71（只过登录校验）
 * → np-package.service.ts:270-322 queryProfilePackageInfo（查不到套餐记录返回 null，:272-275）。
 *
 * 语义照 Ptengine：
 *   - 布尔权限 = 配置值 === 1（np-package.service.ts:609-633 buildPtxPrivilegeType）；查不到套餐 / 字段缺省 → 当作没有（前端 usePlanLimit.tsx:184-195 同样把缺省当 falsy）；
 *   - 施策数 campaigns = CREATE_CAMPAIGN 上限，-1 不限（:121 UNLIMITED）；已用 = countEngageByProfileId（np-package-usage.service.ts:194-196）；
 *     能不能新建按前端口径 usage < limit（usePlanLimit.tsx:192-195 CREATE；后端建记录时 privilege.check.guard.ts:30-40 → verifyPtxPrivilege 再校验，超限回 PTX_PACKAGE_LIMIT_ERROR）。
 * 结论按档案缓存 10 分钟（没读到的 30 秒），各节点一份 live-cache，「重新检查」经跨节点失效通道让所有节点一起丢掉。凭证被拒时 forward 已标档案需要重新连接，原样抛 ptengine_reconnect。
 */
import { ApiError, type Context } from "../../store";
import { log } from "../../log";
import { cacheGet, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration } from "../../ontology/live-cache.ts";
import type { LoadedProfile } from "./profiles.ts";

export const PTX_PACKAGE_CACHE_MS = 10 * 60_000;
export const PTX_PACKAGE_FAIL_CACHE_MS = 30_000;

/** 读到的套餐（null 字段 = Ptengine 没给） */
export type PtxPackage = {
  campaigns: number | null;
  campaignsUsed: number | null;
  audience: boolean;
  jsTrigger: boolean;
  abTest: boolean;
  monthlyViewUsers: number | null;
  monthlyViewUsersUsed: number | null;
};
export type PtxPackageRead = { state: "read"; pkg: PtxPackage; at: number } | { state: "no_package"; at: number } | { state: "unchecked"; reason: string; at: number };

/** -1 = 不限 */
export const PTX_UNLIMITED = -1;

/** 施策数还能不能新建一条（Ptengine 前端 CREATE 口径：不限，或已用 < 上限；读不到上限当作不能） */
export function canCreateCampaign(pkg: PtxPackage): boolean {
  if (pkg.campaigns === PTX_UNLIMITED) return true;
  if (pkg.campaigns === null) return false;
  return (pkg.campaignsUsed ?? 0) < pkg.campaigns;
}

const scopeOf = (profileId: string) => `ptxpkg:${profileId}`;
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

/** 档案的套餐（缓存）；fresh 时先让所有节点丢掉这个档案的缓存再读 */
export async function ptxPackageOf(ctx: Context, p: LoadedProfile, o: { fresh?: boolean } = {}): Promise<PtxPackageRead> {
  const ws = ctx.workspaceId;
  const scope = scopeOf(p.asset.id);
  if (o.fresh) await invalidateLiveScope(ws, scope);
  const key = `ptxpkg:${ws}:${p.asset.id}:${p.row.sid}`;
  const hit = cacheGet<PtxPackageRead>(key);
  if (hit) return hit.value;
  const gen = liveGeneration(ws);
  const scopeGen = liveScopeGeneration(ws, scope);
  const at = Date.now();
  let out: PtxPackageRead;
  try {
    const { callInternalGraphql } = await import("./proxy.ts");
    const { errorCodeOf, NP_PACKAGE_PTX_QUERY } = await import("./client.ts");
    const r = await callInternalGraphql(ctx, p, { query: NP_PACKAGE_PTX_QUERY, variables: { profileId: p.row.sid } });
    type Info = { ptxPrivilege?: Record<string, unknown> | null; ptxPrivilegeUsage?: Record<string, unknown> | null } | null;
    const body = r.json as { data?: { getProfileNpPackageInfo?: Info } } | null;
    const code = errorCodeOf(body);
    if (r.status >= 400 || code || !body || !("data" in body)) out = { state: "unchecked", reason: code || `HTTP_${r.status}`, at };
    else {
      const info = body.data?.getProfileNpPackageInfo ?? null;
      if (info === null) out = { state: "no_package", at };
      else {
        const pr = info.ptxPrivilege ?? {};
        const us = info.ptxPrivilegeUsage ?? {};
        out = {
          state: "read",
          at,
          pkg: {
            campaigns: int(pr.campaigns),
            campaignsUsed: int(us.campaigns),
            audience: pr.useCampaignUserGroupAndSession === true,
            jsTrigger: pr.useCampaignJSTrigger === true,
            abTest: pr.useCampaignAbTest === true,
            monthlyViewUsers: int(pr.monthlyCampaignViewUsers),
            monthlyViewUsersUsed: int(us.monthlyCampaignViewUsers),
          },
        };
      }
    }
  } catch (e) {
    if (!(e instanceof ApiError) || e.code === "ptengine_reconnect") throw e;
    log.warn("[ptengine] 读档案套餐没成功", { profileId: p.asset.id, err: e.code });
    out = { state: "unchecked", reason: e.code ?? `HTTP_${e.status}`, at };
  }
  cachePut(ws, key, out, { at, ttlMs: out.state === "unchecked" ? PTX_PACKAGE_FAIL_CACHE_MS : PTX_PACKAGE_CACHE_MS, gen, scope, scopeGen });
  return out;
}
