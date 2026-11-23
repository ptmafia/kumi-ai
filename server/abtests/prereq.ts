/**
 * A/B 测试的前提检查（计划 2026-11-22-ptengine-native Task 19；设计 §4.1「前提检查」、§4.7；检查点 CP-15）。入口始终在，点开说明原因并给对应按钮——
 * 不出现「建得出、发不出」的测试：新建（service.ts createAbTest）先过这一关，结果里的 engageVersion 写进行、之后不变。
 *
 * 按顺序取第一个不满足的（原因码见 shared/abtests/api.ts AB_PREREQ_CODES）：
 *   1. 页面在档案域名上：复用落地页的分析状态（server/landing-pages/block-metrics.ts analysisState，发布页、编辑器、Agent 同一份推导）——
 *      还没发布 / Kumi 地址 / 域名出问题 → abtest_not_on_domain；域名没绑档案 / 看不到档案 → abtest_no_profile；等 Ptengine 登记 → abtest_awaiting_registration；
 *      动作原样沿用分析状态的（allowed / contact / api / href 同一套）；
 *   2. 档案连接正常（分析状态 reconnect；读套餐时凭证被拒也落到这里）→ abtest_profile_reconnect；
 *   3. 档案套餐含 A/B 测试：读套餐用 server/integrations/ptengine/package.ts ptxPackageOf（与站内触达共用一份：固定文档、按档案缓存 10 分钟、没读到 30 秒、跨节点失效）——
 *      新套餐 ptxPrivilege.useCampaignAbTest、旧套餐 privilege.useABTest（Ptengine 前端 usePlanLimit.tsx checkOldAuth / ExperienceTypeSelect.vue:58-83 同一口径）。
 *      读到且不含 → abtest_plan_excludes_ab（动作：到 Ptengine 升级、重新检查）；没读到 → abtest_plan_unchecked（reason = Ptengine 错误码，可重新检查）；
 *      旧套餐表里也查不到（legacy_unknown）→ 按 Ptengine 旧规则放行，建记录时 PTX_PACKAGE_LIMIT_ERROR 映射成 abtest_engage_plan。
 *      Ptengine 后端建体验记录时并不强制 A/B 这一项（privilege.check.guard.ts:43-75），所以 Kumi 自己守住。「重新检查」同一档案每分钟一次，fresh 读让所有节点丢掉缓存；
 *   4. 档案能发布 A/B：engageVersionFor（下）——名单内走 5.0，名单外走 4.0，都不行 → abtest_profile_cannot_publish。
 *      名单内但新版分析还没探测过（v5Status 为空）先只读探测一次；探测不成 → abtest_profile_cannot_publish（reason v5_unchecked，给「重新检查」）。
 */
import { ApiError, fail, ROLE_RANK, type Context } from "../store";
import { log } from "../log";
import { rateLimit } from "../cluster/ratelimit.ts";
import { ptengineAbtestV4, ptengineV5PublishSids } from "../config.ts";
import type { AbPrereqAction, AbPrereqCode, AbTestPrereq } from "../../shared/abtests/api.ts";
import type { AbEngageVersion } from "../../shared/abtests/schema.ts";
import type { AnalysisState, AnalysisStateKind } from "../../shared/landing-pages/block-metrics.ts";

/** 「重新检查」套餐的间隔（套餐本身的读取与缓存在 server/integrations/ptengine/package.ts ptxPackageOf，站内触达与 A/B 测试共用一份） */
const AB_PLAN_RECHECK_WINDOW_MS = 60_000;

/**
 * 接口代际（设计 §4.7；CP-15）：档案在 5.0 发布名单（PTENGINE_V5_PUBLISH_SIDS，与 Ptengine 前端门控 VITE_EXPERIENCE_PUBLISH_SIDS 同步）里、
 * 且开通了新版分析（5.0 的报告 experience_abtest_report 走 data-query，要 ptengineV5；没开通时建得出、看不到报告）→ v5；
 * 否则 PTENGINE_ABTEST_V4 开着 → v4；都不行 → null（reason：名单内但没开通新版分析 v5_not_enabled / 名单外且 4.0 关着 v4_off）。
 */
export function engageVersionFor(sid: string, v5Status: string | null, env: NodeJS.ProcessEnv = process.env): { version: AbEngageVersion | null; reason: "v5_not_enabled" | "v4_off" | null } {
  const listed = ptengineV5PublishSids(env).has(sid);
  if (listed && v5Status !== "not_enabled") return { version: "v5", reason: null };
  if (ptengineAbtestV4(env)) return { version: "v4", reason: null };
  return { version: null, reason: listed ? "v5_not_enabled" : "v4_off" };
}

/** 分析状态 → 前两步的原因码（不在表里的状态说明前两步都满足了：块数据只是解释层，不是硬依赖） */
const STEP_OF: Partial<Record<AnalysisStateKind, AbPrereqCode>> = {
  not_published: "abtest_not_on_domain",
  kumi_address: "abtest_not_on_domain",
  domain_issue: "abtest_not_on_domain",
  no_profile: "abtest_no_profile",
  no_access: "abtest_no_profile",
  awaiting_registration: "abtest_awaiting_registration",
  reconnect: "abtest_profile_reconnect",
};

/** 前提检查（对页面 view 即可；看不到页面 404） */
export async function abTestPrereq(ctx: Context, pageId: string): Promise<AbTestPrereq> {
  const { analysisState } = await import("../landing-pages/block-metrics.ts");
  const state = await analysisState(ctx, pageId);
  return prereqFrom(ctx, state);
}

/** 重新读档案套餐（同一档案每分钟一次，跨节点）：所有节点丢掉这个档案的套餐缓存，再检查一次 */
export async function recheckAbPlan(ctx: Context, pageId: string): Promise<AbTestPrereq> {
  // 会去调 Ptengine：成员以上（查看者只看结论，与 recheck_plan 动作的 allowed 一致）
  if (ROLE_RANK[ctx.role] < ROLE_RANK.member) fail(403, "查看者不能重新检查，请联系工作空间的成员或管理者");
  const { analysisState } = await import("../landing-pages/block-metrics.ts");
  const state = await analysisState(ctx, pageId);
  if (state.profile) {
    const rl = await rateLimit(`abplan-recheck:${state.profile.id}`, 1, AB_PLAN_RECHECK_WINDOW_MS);
    if (!rl.ok) fail(429, "刚检查过，{n} 秒后可以再检查一次", { n: rl.retryAfter }, { code: "abtest_plan_recheck_throttled", details: { retryAfter: rl.retryAfter } });
  }
  return prereqFrom(ctx, state, { fresh: !!state.profile });
}

async function prereqFrom(ctx: Context, state: AnalysisState, o: { fresh?: boolean } = {}): Promise<AbTestPrereq> {
  const base = { pageId: state.pageId, analysis: state.state, profile: state.profile, planCheckedAt: null as number | null };
  const blocked = (code: AbPrereqCode, reason: string | null, actions: AbPrereqAction[], extra: Partial<AbTestPrereq> = {}): AbTestPrereq => ({ ...base, ok: false, code, reason, actions, engageVersion: null, ...extra });
  const step = STEP_OF[state.state];
  if (step) return blocked(step, step === "abtest_profile_reconnect" ? state.reason : state.state, state.actions);
  // 走到这里档案看得到、连接正常
  const { loadProfile } = await import("../integrations/ptengine/profiles.ts");
  const p = await loadProfile(ctx, state.profile!.id, "view");
  let plan: Awaited<ReturnType<typeof import("../integrations/ptengine/package.ts").ptxPackageOf>>;
  try {
    const { ptxPackageOf } = await import("../integrations/ptengine/package.ts");
    plan = await ptxPackageOf(ctx, p, { fresh: o.fresh });
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "ptengine_reconnect")) throw e;
    // 读套餐时凭证被拒：档案已标成需要重新连接，按分析状态重新推一次（动作与发布页一致）
    const { analysisState } = await import("../landing-pages/block-metrics.ts");
    const again = await analysisState(ctx, state.pageId);
    return blocked("abtest_profile_reconnect", again.reason, again.actions);
  }
  const { ptengineAppUrl } = await import("../integrations/ptengine/profiles.ts");
  const recheck: AbPrereqAction = { kind: "recheck_plan", allowed: ROLE_RANK[ctx.role] >= ROLE_RANK.member, api: `/landing-pages/${state.pageId}/ab-test-prereq/recheck`, contact: null };
  const planAt = { planCheckedAt: plan.at };
  // 读到套餐（新套餐 useCampaignAbTest / 旧套餐 useABTest）且不含 A/B → 去升级；没读到 → 可重新检查；
  // 旧套餐体系里查不到这个档案的套餐（legacy_unknown）：按 Ptengine 旧规则放行，建记录时 PTX_PACKAGE_LIMIT_ERROR 由发布编排映射成 abtest_engage_plan
  if (plan.state === "read" && !plan.pkg.abTest) return blocked("abtest_plan_excludes_ab", null, [{ kind: "upgrade_plan", allowed: true, href: ptengineAppUrl(p.row.sid), contact: null }, recheck], planAt);
  if (plan.state === "unchecked") return blocked("abtest_plan_unchecked", plan.reason, [recheck], planAt);
  // 名单内、还没探测过新版分析（导入时探测失败或更早导入的）：先只读探测一次（与导入初始化同一个 probeV5），判不出就拦住、引导重新检查
  let v5Status = p.row.v5Status ?? null;
  if (v5Status === null && ptengineV5PublishSids().has(p.row.sid)) {
    try {
      const { probeV5 } = await import("../integrations/ptengine/init.ts");
      v5Status = await probeV5(ctx.workspaceId, p.asset.id);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      log.warn("[abtests] 名单内档案的新版分析探测没成功", { profileId: p.asset.id, err: e.code });
      return blocked("abtest_profile_cannot_publish", "v5_unchecked", [recheck], planAt);
    }
  }
  const v = engageVersionFor(p.row.sid, v5Status);
  if (!v.version) {
    // 名单内但没开通新版分析：开通后就能走 5.0（动作与分析状态的 v5_not_enabled 同一套）；4.0 关着的没有能自助的动作
    const actions: AbPrereqAction[] =
      v.reason === "v5_not_enabled"
        ? [
            { kind: "enable_v5", allowed: true, href: ptengineAppUrl(p.row.sid), contact: null },
            { kind: "recheck_v5", allowed: true, api: `/landing-pages/${state.pageId}/analysis/recheck`, contact: null },
          ]
        : [];
    return blocked("abtest_profile_cannot_publish", v.reason, actions, planAt);
  }
  return { ...base, ...planAt, ok: true, code: null, reason: null, actions: [], engageVersion: v.version };
}
