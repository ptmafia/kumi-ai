/**
 * 站内触达的前提检查（计划 2026-11-22-ptengine-native Task 26；设计 §9.7、§9.9、§9.16-8；检查点 CP-18）。与 A/B 测试的 abTestPrereq、落地页的 analysisState 同一个风格：
 * 按顺序取第一个不满足的，给原因码（shared/onsite/api.ts ONSITE_PREREQ_CODES）与下一步动作（allowed = 调用者自己能不能做，不能做时 contact 是该找谁）。
 *
 *   0. 人群与规则严格读（读坏 → onsite_audience_invalid / onsite_rules_invalid；规则互相矛盾也是 onsite_rules_invalid，reason = 问题码）；
 *   1. 档案：在、不在回收站、调用者看得到 → onsite_no_profile（reason missing / trashed / no_access）；
 *   1b. 人群（Task 28）：画像还没选人群 → onsite_persona_unlinked；人群对象没了 / 不是人群 / 属于别的档案 → onsite_segment_missing / _not_audience / _other_profile；
 *   2. 档案连接正常 → onsite_profile_reconnect（读套餐时凭证被拒也落到这里）；
 *   3. 套餐（server/integrations/ptengine/package.ts，以档案连接凭证内部只读）：没读到 → onsite_plan_unchecked；查不到套餐 / 施策数上限是 0 → onsite_plan_excludes_onsite；
 *      还没在 Ptengine 建记录且施策数到上限 → onsite_plan_campaign_limit；这条用到的能力套餐不含 → onsite_plan_excludes_audience / _js_trigger / _ab（onsiteNeeds）；
 *   4. 投放目标——Kumi 页：复用落地页的分析状态（页面在档案域名上、域名绑的就是这个档案、等 Ptengine 登记），动作原样沿用；
 *      客户站：主机名在档案采集范围（coveredBy，与 Ptengine SDK 同口径；工作空间里同名域名绑了这个档案时按它的登记状态）→ 追踪代码检测（server/onsite/sitecheck.ts 写 siteCheck；
 *      还没检测是「未检测」而不是放行）。
 *   4b. 冲突（Task 28）：同页同位置已有投放中的悬浮条 → onsite_sticky_slot_taken；同页同人群的弹窗只放进 conflicts 提醒。
 *   5. 接口代际：v1 一律 4.0；开关 PTENGINE_ONSITE_V5 打开、档案在 5.0 发布名单且开通了新版分析时 5.0（onsiteEngageVersionFor）。
 */
import { ApiError, fail, ROLE_RANK, type Context } from "../store";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, Memberships, Users, type OnsiteMessageRow } from "../db/entities.ts";
import { getAsset } from "../assets/repo.ts";
import { rateLimit } from "../cluster/ratelimit.ts";
import { ptengineOnsiteV5, ptengineV5PublishSids } from "../config.ts";
import { coveredBy } from "../../shared/domains/host.ts";
import { jsonOfRow, onsiteNeeds, parseAudience, type OnsiteEngageVersion, type OnsiteForm, type OnsiteSiteCheck } from "../../shared/onsite/schema.ts";
import { parseRules, rulesProblem, type OnsiteConflict } from "../../shared/onsite/rules.ts";
import { resolveAudience } from "./audience.ts";
import type { OnsitePlanCaps, OnsitePrereq, OnsitePrereqAction, OnsitePrereqCode, OnsiteTargetView } from "../../shared/onsite/api.ts";
import type { AnalysisStateKind } from "../../shared/landing-pages/block-metrics.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";
import type { PtxPackage } from "../integrations/ptengine/package.ts";
import { loadOnsite, normalizeSiteUrl } from "./service.ts";

const ONSITE_RECHECK_WINDOW_MS = 60_000;

/**
 * 接口代际（CP-18 / CP-19）：开关关着一律 v4（createEngageV4 POPUP / STICKY_BAR、isABTest: false）；开着时档案在 5.0 发布名单（PTENGINE_V5_PUBLISH_SIDS）
 * 且开通了新版分析（5.0 的报告走 data-query，要 ptengineV5）才 v5。不用「对照组 0%」冒充纯投放。
 */
export function onsiteEngageVersionFor(sid: string, v5Status: string | null | undefined, env: NodeJS.ProcessEnv = process.env): OnsiteEngageVersion {
  return ptengineOnsiteV5(env) && ptengineV5PublishSids(env).has(sid) && v5Status === "enabled" ? "v5" : "v4";
}

/** 分析状态 → 投放目标那一步的原因码（不在表里的说明页面这一侧都满足了：区块数据只是解释层；新版分析没开通不影响 4.0 投放） */
const PAGE_STEP: Partial<Record<AnalysisStateKind, OnsitePrereqCode>> = {
  not_published: "onsite_page_not_on_domain",
  kumi_address: "onsite_page_not_on_domain",
  domain_issue: "onsite_page_not_on_domain",
  no_profile: "onsite_page_no_profile",
  no_access: "onsite_page_no_profile",
  reconnect: "onsite_profile_reconnect",
  awaiting_registration: "onsite_awaiting_registration",
};

const canEdit = (perm: string | undefined) => perm === "edit" || perm === "manage";

async function nameOf(userId: string | null | undefined): Promise<{ name: string }> {
  if (!userId) return { name: "" };
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true } });
  return { name: u?.name ?? "" };
}

const capsOf = (pkg: PtxPackage): OnsitePlanCaps => ({
  scheme: pkg.scheme,
  campaigns: pkg.campaigns,
  campaignsUsed: pkg.campaignsUsed,
  audience: pkg.audience,
  jsTrigger: pkg.jsTrigger,
  abTest: pkg.abTest,
  monthlyViewUsers: pkg.monthlyViewUsers,
  monthlyViewUsersUsed: pkg.monthlyViewUsersUsed,
});

/** 前提检查（对这条 view 即可） */
export async function onsitePrereq(ctx: Context, id: string): Promise<OnsitePrereq> {
  const { asset, row } = await loadOnsite(ctx, id, "view");
  return prereqOf(ctx, asset, row, {});
}

/** 按另一份人群 / 规则做前提检查（Task 29 更新投放卡：提议的人群可能要套餐另外开的能力、页面可能换了）；不写库 */
export async function onsitePrereqFor(ctx: Context, id: string, override: Partial<OnsiteMessageRow> | null): Promise<OnsitePrereq> {
  const { asset, row } = await loadOnsite(ctx, id, "view");
  return prereqOf(ctx, asset, { ...row, ...(override ?? {}) }, {});
}

/**
 * 重新检查（成员以上；同一档案每分钟一次，跨节点）：让所有节点丢掉这个档案的套餐缓存再读；客户站网址的主机名还不在采集范围时，顺带重新读档案的采集域名（写回档案）。
 */
export async function recheckOnsitePrereq(ctx: Context, id: string): Promise<OnsitePrereq> {
  if (ROLE_RANK[ctx.role] < ROLE_RANK.member) fail(403, "查看者不能重新检查，请联系工作空间的成员或管理者");
  const { asset, row } = await loadOnsite(ctx, id, "view");
  const rl = await rateLimit(`onsite-recheck:${row.profileAssetId}`, 1, ONSITE_RECHECK_WINDOW_MS);
  if (!rl.ok) fail(429, "刚检查过，{n} 秒后可以再检查一次", { n: rl.retryAfter }, { code: "onsite_recheck_throttled", details: { retryAfter: rl.retryAfter } });
  return prereqOf(ctx, asset, row, { fresh: true });
}

async function prereqOf(ctx: Context, asset: Awaited<ReturnType<typeof getAsset>>, row: OnsiteMessageRow, o: { fresh?: boolean }): Promise<OnsitePrereq> {
  const ws = ctx.workspaceId;
  // 规则与人群严格读：读坏了给原因码拒绝，绝不当成「全部页面 / 全部访客」投出去
  const rules = parseRules(row.rules);
  const audience = parseAudience(row.audience);
  const needs = onsiteNeeds(audience ?? { source: "all" }, rules ?? {});
  const editor = ROLE_RANK[ctx.role] >= ROLE_RANK.editor;
  const member = ROLE_RANK[ctx.role] >= ROLE_RANK.member;
  const msgEdit = editor && canEdit(asset.permission);
  const pages = jsonOfRow<string[]>(row.pageRefs, []);
  let target: OnsiteTargetView = pages.length
    ? { kind: "page", pageId: pages[0], name: null, analysis: null, url: null }
    : { kind: "url", url: row.siteUrl ?? "", host: row.siteUrl ? normalizeSiteUrl(row.siteUrl).host : "", covered: false, siteCheck: (row.siteCheck as OnsiteSiteCheck | null) ?? null };
  let profile: OnsitePrereq["profile"] = null;
  let plan: OnsitePlanCaps | null = null;
  let planCheckedAt: number | null = null;
  let planState: OnsitePrereq["planState"] = null;
  let conflicts: OnsiteConflict[] = [];
  const out = (code: OnsitePrereqCode | null, reason: string | null, actions: OnsitePrereqAction[], engageVersion: OnsiteEngageVersion | null = null): OnsitePrereq => ({
    id: row.id,
    ok: code === null,
    code,
    reason,
    actions,
    engageVersion,
    profile,
    target,
    needs,
    plan,
    planState,
    planCheckedAt,
    conflicts,
  });
  const recheck: OnsitePrereqAction = { kind: "recheck_plan", allowed: member, api: `/onsite-messages/${row.id}/prereq/recheck`, contact: member ? null : await nameOf(asset.ownerId) };
  /** 看不到档案时找谁：这条的所有者（就是自己时找工作空间所有者） */
  const accessContact = async () => {
    if (asset.ownerId && asset.ownerId !== ctx.userId) return nameOf(asset.ownerId);
    const m = await repo(Memberships).findOne({ where: { workspaceId: ws, role: "owner" }, select: { userId: true } });
    return nameOf(m?.userId);
  };

  // 0. 这条自己的人群读不出来（库里那一格坏了）：先改人群
  const editAction = async (kind: "use_all_visitors" | "edit_rules" | "choose_audience" | "change_placement", api?: string): Promise<OnsitePrereqAction> => ({ kind, allowed: msgEdit, ...(api ? { api } : {}), contact: msgEdit ? null : await nameOf(asset.ownerId) });
  if (!audience) return out("onsite_audience_invalid", null, [await editAction("use_all_visitors")]);
  if (!rules) return out("onsite_rules_invalid", null, [await editAction("edit_rules")]);
  const bad = rulesProblem(rules, row.form as OnsiteForm);
  if (bad) return out("onsite_rules_invalid", bad.code, [await editAction("edit_rules")]);

  // 1. 档案
  const profAsset = await repo(Assets).findOne({ where: { id: row.profileAssetId, workspaceId: ws }, select: { id: true, ownerId: true, deletedAt: true } });
  if (!profAsset) return out("onsite_no_profile", "missing", []);
  const profileOwner = () => nameOf(profAsset.ownerId);
  if (profAsset.deletedAt) {
    // 恢复档案要对它 manage（回收站里的资产按原权限）
    const manage = await getAsset({ ...ctx, trusted: false }, profAsset.id, { need: "manage", withData: false, includeDeleted: true }).then(() => true, () => false);
    return out("onsite_no_profile", "trashed", [{ kind: "restore_profile", allowed: manage, api: `/assets/${profAsset.id}/restore`, contact: manage ? null : await profileOwner() }]);
  }
  const { loadProfile, ptengineAppUrl, domainsOf } = await import("../integrations/ptengine/profiles.ts");
  let p: LoadedProfile;
  try {
    p = await loadProfile(ctx, profAsset.id, "view");
  } catch (e) {
    if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) throw e;
    return out("onsite_no_profile", "no_access", [{ kind: "request_access", allowed: false, contact: await accessContact() }]);
  }
  profile = { id: p.asset.id, name: p.asset.name, sid: p.row.sid };
  const reconnect = async (pr: LoadedProfile) =>
    out("onsite_profile_reconnect", pr.row.statusReason ?? null, [{ kind: "reconnect", allowed: pr.asset.permission === "manage" && !ctx.apiKeyId, contact: pr.asset.permission === "manage" && !ctx.apiKeyId ? null : await profileOwner() }]);

  // 1b. 人群：本体人群要还在、是「人群」、属于这个档案；画像要选好人群
  const ra = await resolveAudience(ws, audience, p.row.sid);
  if (!ra.ok) return out(ra.code as OnsitePrereqCode, null, [await editAction("choose_audience", `/onsite-messages/audiences?profileId=${encodeURIComponent(p.asset.id)}`), await editAction("use_all_visitors")]);

  // 2. 连接
  if (p.row.status !== "connected" || !p.row.secret) return reconnect(p);

  // 3. 套餐
  const { ptxPackageOf, canCreateCampaign } = await import("../integrations/ptengine/package.ts");
  let read: Awaited<ReturnType<typeof ptxPackageOf>>;
  try {
    read = await ptxPackageOf(ctx, p, { fresh: o.fresh });
  } catch (e) {
    if (!(e instanceof ApiError && e.code === "ptengine_reconnect")) throw e;
    // 凭证被拒：档案已标成需要重新连接（forward），按新的行再给动作
    return reconnect(await loadProfile(ctx, p.asset.id, "view"));
  }
  planCheckedAt = read.at;
  planState = read.state;
  const upgrade: OnsitePrereqAction = { kind: "upgrade_plan", allowed: true, href: ptengineAppUrl(p.row.sid), contact: null };
  if (read.state === "unchecked") return out("onsite_plan_unchecked", read.reason, [recheck]);
  // 旧套餐体系、旧套餐表里也查不到：按 Ptengine 旧规则放行（建记录时 PTX_PACKAGE_LIMIT_ERROR 由发布编排映射原因码），不说成「套餐不含」
  if (read.state === "read") {
    const pkg = read.pkg;
    plan = capsOf(pkg);
    if (pkg.campaigns === 0) return out("onsite_plan_excludes_onsite", "no_campaigns", [upgrade, recheck]);
    // 施策数只在还没在 Ptengine 建记录时查（建过的再发布 / 更新不占新名额；Ptengine 编辑时按 usage <= limit）
    if (!row.engageId && !canCreateCampaign(pkg)) return out("onsite_plan_campaign_limit", null, [upgrade, recheck]);
    const editAct = async (kind: "use_all_visitors" | "change_trigger" | "turn_off_ab"): Promise<OnsitePrereqAction> => ({ kind, allowed: msgEdit, contact: msgEdit ? null : await nameOf(asset.ownerId) });
    if (needs.audience && !pkg.audience) return out("onsite_plan_excludes_audience", null, [upgrade, await editAct("use_all_visitors"), recheck]);
    if (needs.jsTrigger && !pkg.jsTrigger) return out("onsite_plan_excludes_js_trigger", null, [upgrade, await editAct("change_trigger"), recheck]);
    if (needs.abTest && !pkg.abTest) return out("onsite_plan_excludes_ab", null, [upgrade, await editAct("turn_off_ab"), recheck]);
  }

  // 4. 投放目标
  if (target.kind === "page") {
    // 规则里的每一页都要满足（第一个不满足的那页放进 target）
    const { analysisState } = await import("../landing-pages/block-metrics.ts");
    for (const pageId of pages) {
      let state;
      try {
        state = await analysisState(ctx, pageId);
      } catch (e) {
        if (!(e instanceof ApiError && (e.status === 403 || e.status === 404))) throw e;
        target = { kind: "page", pageId, name: null, analysis: null, url: null };
        return out("onsite_page_missing", null, []);
      }
      const name = (await repo(Assets).findOne({ where: { id: pageId, workspaceId: ws }, select: { id: true, name: true } }))?.name ?? null;
      target = { kind: "page", pageId, name, analysis: state.state, url: state.url };
      // 页面所在域名绑的是别的档案：这条属于且只属于建草稿时定下的档案
      if (state.profile && state.profile.id !== p.asset.id) return out("onsite_page_other_profile", null, []);
      const step = PAGE_STEP[state.state];
      if (step) return out(step, step === "onsite_profile_reconnect" ? state.reason : state.state, state.actions);
    }
    if (pages.length > 1) {
      const first = pages[0]!;
      const st = await analysisState(ctx, first);
      target = { kind: "page", pageId: first, name: (await repo(Assets).findOne({ where: { id: first, workspaceId: ws }, select: { id: true, name: true } }))?.name ?? null, analysis: st.state, url: st.url };
    }
  } else {
    const host = target.host;
    const dom = host ? await repo(Domains).findOne({ where: { host, workspaceId: ws }, select: { id: true, profileAssetId: true, ptengineReg: true } }) : null;
    const covered = dom && dom.profileAssetId === p.asset.id ? dom.ptengineReg === "covered" || dom.ptengineReg === "registered" : !!host && coveredBy(host, domainsOf(p.row));
    if (!covered && o.fresh && host) {
      // 重新检查：重新读档案的采集域名（写回档案），再按新的列表算一次
      const { refreshProfileDomains } = await import("../domains/ptengine-reg.ts");
      const r = await refreshProfileDomains(ctx, p);
      if ("result" in r && r.result === "reconnect") return reconnect(await loadProfile(ctx, p.asset.id, "view"));
      if (!("result" in r) && coveredBy(host, r.domains)) target = { ...target, covered: true };
    }
    if (!covered && !target.covered) {
      target = { ...target, covered: false };
      return out("onsite_awaiting_registration", "host_not_covered", [{ kind: "open_ptengine_settings", allowed: true, href: ptengineAppUrl(p.row.sid), contact: null }, recheck]);
    }
    target = { ...target, covered: true };
    // 客户站追踪代码检测（server/onsite/sitecheck.ts 写 siteCheck）：还没检测是「未检测」，不当作通过
    const siteApi = `/onsite-messages/${row.id}/site-check`;
    if (target.siteCheck === null) return out("onsite_site_unchecked", null, [{ kind: "check_site", allowed: msgEdit, api: siteApi, contact: msgEdit ? null : await nameOf(asset.ownerId) }]);
    if (target.siteCheck === "missing")
      return out("onsite_site_no_tracking", null, [
        { kind: "install_tracking", allowed: true, contact: null },
        { kind: "mark_installed", allowed: msgEdit, api: `${siteApi}/manual`, contact: msgEdit ? null : await nameOf(asset.ownerId) },
        { kind: "check_site", allowed: msgEdit, api: siteApi, contact: msgEdit ? null : await nameOf(asset.ownerId) },
      ]);
  }

  // 4b. 冲突：同页同位置的悬浮条阻止；同页同人群的弹窗只提醒（放在 conflicts 里）
  const { onsiteConflictsFor } = await import("./rules.ts");
  conflicts = await onsiteConflictsFor(ws, row);
  if (conflicts.some((c) => c.level === "block")) return out("onsite_sticky_slot_taken", null, [await editAction("change_placement")]);

  // 5. 接口代际
  return out(null, null, [], (row.engageVersion as OnsiteEngageVersion | null) ?? onsiteEngageVersionFor(p.row.sid, p.row.v5Status));
}
