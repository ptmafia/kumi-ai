/**
 * 读档案的 Ptengine 套餐（站内触达与 A/B 测试的前提检查共用；计划 2026-11-22-ptengine-native Task 26、设计 §9.7 / §9.9 / §9.10、§4.1）。
 * 以档案连接凭证经内部只读 GraphQL（proxy.ts callInternalGraphql，固定文档，不进代理白名单、浏览器与 Agent 调不到）读。Ptengine 有两套套餐体系：
 *
 * 1. 新套餐（np_package_profile 里有这个档案）：getProfileNpPackageInfo(profileId) 的 ptxPrivilege / ptxPrivilegeUsage（client.ts NP_PACKAGE_PTX_QUERY）——
 *    backend np-package.resolver.ts:67-71 → np-package.service.ts:270-322 queryProfilePackageInfo；布尔权限 = 配置值 === 1（:609-633 buildPtxPrivilegeType）；
 *    施策数 campaigns = CREATE_CAMPAIGN 上限，-1 不限（:121），已用 = countEngageByProfileId（np-package-usage.service.ts:194-196）。
 *    前端口径 usePlanLimit.tsx:184-195：数值型 -1 不限、CREATE 时 usage < limit；布尔缺省按 false。
 * 2. 旧套餐（getProfileNpPackageInfo 返回 null：np-package.service.ts:272-275，与 :1451-1454 isUseNpPackageProfile 同一判断）——**不等于没有权限**。Ptengine 对旧套餐的规则：
 *      - 建体验记录只校验 CREATE_CAMPAIGN（privilege.check.guard.ts:43-75：旧规则下 CREATE_CAMPAIGN 走 packageService.verifyPrivilege，USE_AB_TEST / USE_AI / USE_CODE_MODE 直接跳过）；
 *      - 体验编辑器里按人群 / 访问条件定向、JS 触发对旧套餐不设门（ptengine-frontend apps/experience/src/common/services/singleSpa.service.ts:242-249 checkPackageAuth：
 *        只有新套餐才发 ExperienceReachLimit，旧套餐直接放行）；
 *      - 选 A/B 时按旧套餐的 useABTest（apps/base/.../ExperienceTypeSelect.vue:58-83 verifyPtxPackage(…, isNpPackage = false) → usePlanLimit.tsx checkOldAuth，oldAuthKey useABTest）；
 *        施策数同样 -1 不限、usage < limit（checkOldAuth 的数值分支；上限 0 时当作没有）。
 *    读法：getProfilePackage(profileId)（client.ts PTX_LEGACY_PACKAGE_QUERY；package.service.ts:653-733 的 privilege.campaigns / useABTest、usage.campaigns），映射成同一个形状：
 *    audience / jsTrigger = true（旧规则不设门），abTest = useABTest，monthlyViewUsers = null（旧套餐没有这一项）。
 *    旧套餐表里也没有这个档案（privilege 为 null）→ state "legacy_unknown"：按旧规则放行，建记录时 Ptengine 回 PTX_PACKAGE_LIMIT_ERROR 再映射原因码（发布编排负责），
 *    不能说成「套餐不含 / 去升级」。
 *
 * 结论按档案缓存 10 分钟（没读到的 30 秒），各节点一份 live-cache，fresh 时经跨节点失效通道让所有节点一起丢掉。凭证被拒时 forward 已标档案需要重新连接，原样抛 ptengine_reconnect。
 */
import { ApiError, type Context } from "../../store";
import { log } from "../../log";
import { cacheGet, cachePut, invalidateLiveScope, liveGeneration, liveScopeGeneration } from "../../ontology/live-cache.ts";
import type { LoadedProfile } from "./profiles.ts";

export const PTX_PACKAGE_CACHE_MS = 10 * 60_000;
export const PTX_PACKAGE_FAIL_CACHE_MS = 30_000;

/** 读到的套餐（null 字段 = Ptengine 没给 / 这套体系里没有这一项） */
export type PtxPackage = {
  /** 哪套套餐体系：np 新套餐 / legacy 旧套餐 */
  scheme: "np" | "legacy";
  campaigns: number | null;
  campaignsUsed: number | null;
  audience: boolean;
  jsTrigger: boolean;
  abTest: boolean;
  monthlyViewUsers: number | null;
  monthlyViewUsersUsed: number | null;
};
/**
 * read：读到了（新套餐或旧套餐）；legacy_unknown：旧套餐体系、旧套餐表里也查不到——按 Ptengine 旧规则放行，由建记录时的 PTX_PACKAGE_LIMIT_ERROR 兜底；
 * unchecked：这次没读到（Ptengine 回错 / 不通），reason = 错误码。
 */
export type PtxPackageRead = { state: "read"; pkg: PtxPackage; at: number } | { state: "legacy_unknown"; at: number } | { state: "unchecked"; reason: string; at: number };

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

type Gql = { status: number; body: { data?: Record<string, unknown> | null } | null; code: string };

async function gql(ctx: Context, p: LoadedProfile, query: string): Promise<Gql> {
  const { callInternalGraphql } = await import("./proxy.ts");
  const { errorCodeOf } = await import("./client.ts");
  const r = await callInternalGraphql(ctx, p, { query, variables: { profileId: p.row.sid } });
  const body = r.json as Gql["body"];
  return { status: r.status, body, code: errorCodeOf(body) };
}
const failed = (g: Gql) => g.status >= 400 || !!g.code || !g.body || !("data" in g.body);

async function readPackage(ctx: Context, p: LoadedProfile, at: number): Promise<PtxPackageRead> {
  const { NP_PACKAGE_PTX_QUERY, PTX_LEGACY_PACKAGE_QUERY } = await import("./client.ts");
  const np = await gql(ctx, p, NP_PACKAGE_PTX_QUERY);
  if (failed(np)) return { state: "unchecked", reason: np.code || `HTTP_${np.status}`, at };
  const info = (np.body!.data?.getProfileNpPackageInfo ?? null) as { ptxPrivilege?: Record<string, unknown> | null; ptxPrivilegeUsage?: Record<string, unknown> | null } | null;
  if (info) {
    const pr = info.ptxPrivilege ?? {};
    const us = info.ptxPrivilegeUsage ?? {};
    return {
      state: "read",
      at,
      pkg: {
        scheme: "np",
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
  // 旧套餐体系（新套餐表里没有这个档案）
  const old = await gql(ctx, p, PTX_LEGACY_PACKAGE_QUERY);
  if (failed(old)) return { state: "unchecked", reason: old.code || `HTTP_${old.status}`, at };
  const pkg = (old.body!.data?.getProfilePackage ?? null) as { privilege?: Record<string, unknown> | null; usage?: Record<string, unknown> | null } | null;
  if (!pkg?.privilege) return { state: "legacy_unknown", at };
  return {
    state: "read",
    at,
    pkg: {
      scheme: "legacy",
      campaigns: int(pkg.privilege.campaigns),
      campaignsUsed: int(pkg.usage?.campaigns),
      audience: true,
      jsTrigger: true,
      abTest: pkg.privilege.useABTest === true,
      monthlyViewUsers: null,
      monthlyViewUsersUsed: null,
    },
  };
}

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
    out = await readPackage(ctx, p, at);
  } catch (e) {
    if (!(e instanceof ApiError) || e.code === "ptengine_reconnect") throw e;
    log.warn("[ptengine] 读档案套餐没成功", { profileId: p.asset.id, err: e.code });
    out = { state: "unchecked", reason: e.code ?? `HTTP_${e.status}`, at };
  }
  cachePut(ws, key, out, { at, ttlMs: out.state === "unchecked" ? PTX_PACKAGE_FAIL_CACHE_MS : PTX_PACKAGE_CACHE_MS, gen, scope, scopeGen });
  return out;
}
