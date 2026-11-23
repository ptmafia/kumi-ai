/**
 * 站内触达的接口契约（server/onsite/api.ts 与界面（Task 30）共用；计划 2026-11-22-ptengine-native Task 26，设计 §9）。
 * 资产类型 onsite_message（类型名「站内触达」/ Web 接客 / On-site messaging），默认工作空间成员可编辑（可改可见范围），进回收站。
 *
 * 登录或 API Key + 工作空间；读 = 对这条有 view；写 = 编辑者以上 + 对这条 edit。
 *   GET    /api/onsite-messages/profile-for?pageId=… | ?url=…  → OnsiteProfileFor（新建对话框预判：这条会落到哪个档案；推不出时给候选让人选）
 *   POST   /api/onsite-messages   CreateOnsiteInput            → OnsiteView（建草稿，不调 Ptengine；编辑者以上、对页面 / 档案 view；
 *                                                               推不出档案 409 onsite_profile_required（details.candidates）；选的档案与推出的不一致 400 onsite_profile_mismatch；
 *                                                               工作空间里一个能用的档案都没有 409 onsite_no_profile_available）
 *   GET    /api/onsite-messages/:id                             → OnsiteView
 *   GET    /api/onsite-messages/:id/prereq                      → OnsitePrereq（按顺序给出第一个不满足的原因与下一步动作）
 *   POST   /api/onsite-messages/:id/prereq/recheck  {}          → OnsitePrereq（成员以上；重新读档案套餐、客户站网址时重新读档案的采集域名；
 *                                                               同一档案每分钟一次，跨节点，429 onsite_recheck_throttled）
 * 人群与规则（Task 28）：
 *   GET    /api/onsite-messages/audiences?profileId=…  → OnsiteAudienceList（档案的人群 = 本体「人群」对象；档案 view；同一档案一分钟内最多读一次 Ptengine）
 *   PUT    /api/onsite-messages/:id/targeting  OnsiteTargetingInput → OnsiteTargetingResult（草稿 / 已停止时改人群、规则、客户站网址；编辑者以上 + edit；
 *                                                               投放中的走「更新投放」确认卡，Task 29）
 *   POST   /api/onsite-messages/:id/site-check  {}              → OnsiteSiteCheckResult（抓一次客户站页面找追踪代码；本地 / 内网地址 400 onsite_site_private）
 *   POST   /api/onsite-messages/:id/site-check/manual { installed } → OnsiteSiteCheckResult（「我已通过标签管理器安装」）
 *   POST   /api/onsite-messages/personas  OnsitePersonaBatchInput → { items: OnsiteView[] }（企划里「给所有画像做站内触达」：一个画像一条，共用页面与出现时机）
 *   POST   /api/onsite-messages/persona-suggestions { planId, persona, profileId } → OnsitePersonaSuggestions（AI 推荐 1–3 个人群 + 依据，或一组条件人群；只读）
 *   POST   /api/onsite-messages/persona-link { planId, persona, segment | null, onsiteId? } → { planRev, changed, view? }
 *                                                               （采用推荐：画像记下关联 = 一笔可撤回的企划修订；给了 onsiteId 时这条的人群一并改成画像 + 这个人群）
 * 发布、更新投放、停止（Task 29，server/onsite/publish.ts；确认卡 OnsitePlan 见 shared/onsite/publish.ts；编辑者以上 + 这条 edit + 档案 edit，登录使用）：
 *   POST   /api/onsite-messages/publish-plan { ids }               → OnsitePlan（一条或批量 N 条；失败停在某一步时 resumeFrom）
 *   POST   /api/onsite-messages/publish { ids, fingerprint }       → { items: OnsiteView[] }（卡变了 409 onsite_plan_changed，details.plan 是新卡；阻止项 409 onsite_blocked）
 *   POST   /api/onsite-messages/:id/update-plan OnsiteUpdateInput   → OnsitePlan（投放中：只列改动，人群 / 页面高亮；没改动阻止 onsite_no_changes）
 *   POST   /api/onsite-messages/:id/update { …OnsiteUpdateInput, fingerprint } → OnsiteView
 *   GET    /api/onsite-messages/:id/stop-plan                       → OnsitePlan；POST …/:id/stop { fingerprint } → OnsiteView
 *   POST   /api/onsite-messages/:id/job/retry | /job/discard  {}    → OnsiteView（停在某一步：从这一步接着做 / 放弃：发布回到草稿或已停止，更新恢复成上一次生效的内容）
 *   POST   /api/onsite-messages/:id/sync  {}                        → OnsiteView（立即同步状态与「在 Ptengine 里被改过」；成员以上，每条每分钟一次 429 onsite_sync_throttled）
 *   POST   /api/onsite-messages/:id/drift/adopt  {}                 → OnsiteView（以 Ptengine 为准更新 Kumi；读不回来的 409 onsite_drift_unadoptable）
 * 回收站、彻底删除走资产接口（/api/assets/:id …）：发布中 / 已排期 / 投放中 / 更新投放中的 409 onsite_live（先停止）；
 * 彻底删除时 Ptengine 里 Kumi 建的记录交给可恢复的后台清理（server/onsite/remote-delete.ts）。
 */
import { z } from "zod";
import type { AnalysisAction, AnalysisStateKind } from "../landing-pages/block-metrics.ts";
import { ONSITE_FORMS, onsiteAudienceSchema, onsiteTargetSchema, personaRefSchema, segmentRefSchema, type OnsiteAudience, type OnsiteEngageVersion, type OnsiteForm, type OnsiteNeeds, type OnsitePersonaRef, type OnsiteSegmentRef, type OnsiteSiteCheck, type OnsiteStart, type OnsiteStatus } from "./schema.ts";
import { rulesSchema, startSchema, type OnsiteCondition, type OnsiteConflict, type OnsiteRules } from "./rules.ts";
import type { OnsiteDrift, OnsiteProgress } from "./publish.ts";

/**
 * 前提检查不满足的原因（按检查顺序，取第一个）：
 *   onsite_audience_invalid 这条的人群读不出来（库里那一格坏了：前提检查与发布严格读，绝不当成全部访客）；
 *   onsite_no_profile 档案不在了 / 在回收站 / 看不到（reason missing | trashed | no_access）；
 *   onsite_profile_reconnect 档案需要重新连接（reason = 档案的 statusReason）；
 *   onsite_plan_unchecked 这次没能读到档案套餐（Ptengine 没回答或回错；reason = 错误码），可重新检查；
 *   onsite_plan_excludes_onsite 套餐不能建站内触达（reason no_campaigns：施策数上限是 0）。旧套餐体系的档案按旧套餐读（施策数、useABTest；按人群投放与 JS 触发旧规则不设门），
 *     旧套餐也查不到时按 Ptengine 旧规则放行（planState legacy_unknown），建记录时 PTX_PACKAGE_LIMIT_ERROR 由发布编排映射原因码——不会说成「套餐不含」；
 *   onsite_plan_campaign_limit 施策数到上限（还没在 Ptengine 建记录时才查：Ptengine 前端 usage < limit 才能新建，-1 不限）；
 *   onsite_plan_excludes_audience 选了人群但套餐不含按人群投放（useCampaignUserGroupAndSession）——可改成全部访客；
 *   onsite_plan_excludes_js_trigger 出现时机是页面事件但套餐不含 JS 触发（useCampaignJSTrigger）；
 *   onsite_plan_excludes_ab 做成了 A/B 测试但套餐不含 A/B（useCampaignAbTest）；
 *   onsite_page_missing 投放的 Kumi 页不在了 / 在回收站 / 看不到；
 *   onsite_page_not_on_domain Kumi 页没发布在档案域名上（reason = 分析状态：not_published / kumi_address / domain_issue）；
 *   onsite_page_no_profile 页面所在域名没绑档案 / 看不到那个档案（reason = 分析状态 no_profile / no_access）；
 *   onsite_page_other_profile 页面所在域名属于别的档案（这条属于且只属于建草稿时定下的档案）；
 *   onsite_awaiting_registration 主机名不在档案的采集范围（Kumi 页：域名等 Ptengine 登记；客户站：网址的主机名没被档案采集域名覆盖）；
 *   onsite_site_unchecked 客户站还没检测追踪代码；onsite_site_no_tracking 客户站页面里没找到这个档案的追踪代码。
 * Task 28 加的（人群与规则）：
 *   onsite_rules_invalid 这条的规则读不出来或互相矛盾（reason = 规则的原因码 onsite_rules_*）；
 *   onsite_persona_unlinked 从画像出发、还没选人群（画像没关联人群：选一个推荐的人群或改成条件人群）；onsite_persona_missing 画像不在企划里了（改名 / 删除 / 企划进了回收站）；
 *   onsite_segment_missing 人群对象没了（Ptengine 里删了分群 / 本体里删了）；onsite_segment_not_audience 选的对象不是「人群」；
 *   onsite_segment_other_profile 人群属于别的档案（访客身份按档案算）；
 *   onsite_sticky_slot_taken 同一页同一位置已经有一条悬浮条在投放（同一位置只能有一条；同页同人群的弹窗只提醒，见 conflicts）。
 */
export const ONSITE_PREREQ_CODES = [
  "onsite_audience_invalid",
  "onsite_rules_invalid",
  "onsite_no_profile",
  "onsite_profile_reconnect",
  "onsite_plan_unchecked",
  "onsite_plan_excludes_onsite",
  "onsite_plan_campaign_limit",
  "onsite_plan_excludes_audience",
  "onsite_persona_unlinked",
  "onsite_persona_missing",
  "onsite_segment_missing",
  "onsite_segment_not_audience",
  "onsite_segment_other_profile",
  "onsite_plan_excludes_js_trigger",
  "onsite_plan_excludes_ab",
  "onsite_page_missing",
  "onsite_page_not_on_domain",
  "onsite_page_no_profile",
  "onsite_page_other_profile",
  "onsite_awaiting_registration",
  "onsite_site_unchecked",
  "onsite_site_no_tracking",
  "onsite_sticky_slot_taken",
] as const;
export type OnsitePrereqCode = (typeof ONSITE_PREREQ_CODES)[number];

type Contact = { name: string } | null;
/**
 * 下一步动作：Kumi 页的几步沿用落地页分析状态的动作（同一套 kind / allowed / contact / api / href）；其余：
 *   upgrade_plan 到 Ptengine 升级套餐（href）；recheck_plan 重新检查（api，成员以上）；reconnect 重新连接档案（档案 manage）；request_access 要档案的查看权限；
 *   restore_profile 到回收站恢复档案；use_all_visitors 人群改成全部访客；change_trigger 换一个出现时机；turn_off_ab 不做 A/B 测试（这三项改的是这条草稿，要对它 edit）；
 *   choose_audience 换一个人群（画像没关联 / 人群没了 / 属于别的档案；api = 档案的人群列表）；edit_rules 改投放规则；change_placement 换位置或先停掉占位的那条；
 *   open_ptengine_settings 打开 Ptengine 档案设置（手动登记采集域名）；check_site 检测客户站追踪代码（api）；install_tracking 安装说明；mark_installed 「我已通过标签管理器安装」（api）。
 *   allowed = 调用者自己能不能做，不能做时 contact 是该找谁。
 */
export type OnsitePrereqAction =
  | AnalysisAction
  | { kind: "upgrade_plan" | "open_ptengine_settings"; allowed: boolean; href: string; contact?: null }
  | { kind: "recheck_plan"; allowed: boolean; api: string; contact?: Contact }
  | { kind: "restore_profile" | "use_all_visitors" | "change_trigger" | "turn_off_ab" | "check_site" | "install_tracking" | "mark_installed" | "choose_audience" | "edit_rules" | "change_placement"; allowed: boolean; api?: string; contact?: Contact };

/** 档案套餐里与站内触达有关的几项（getProfileNpPackageInfo.ptxPrivilege / ptxPrivilegeUsage；Ptengine backend np-package.service.ts buildPtxPrivilegeType） */
export type OnsitePlanCaps = {
  /** 哪套套餐体系：np 新套餐 / legacy 旧套餐（旧套餐没有按人群投放、JS 触发的门，也没有月投放人数配额） */
  scheme: "np" | "legacy";
  /** 施策数上限（CREATE_CAMPAIGN；-1 不限）与已用（countEngageByProfileId） */
  campaigns: number | null;
  campaignsUsed: number | null;
  audience: boolean;
  jsTrigger: boolean;
  abTest: boolean;
  /** 本月投放人数配额（曝光人数，monthlyCampaignViewUsers；-1 不限）与已用——发布确认卡上写「曝光计入档案的月投放人数配额」 */
  monthlyViewUsers: number | null;
  monthlyViewUsersUsed: number | null;
};

export type OnsiteTargetView =
  | { kind: "page"; pageId: string; name: string | null; analysis: AnalysisStateKind | null; url: string | null }
  | { kind: "url"; url: string; host: string; covered: boolean; siteCheck: OnsiteSiteCheck | null };

export type OnsitePrereq = {
  id: string;
  ok: boolean;
  code: OnsitePrereqCode | null;
  /** 原因的细分（missing / trashed / no_access / 分析状态名 / no_package / no_campaigns / Ptengine 错误码 / statusReason） */
  reason: string | null;
  /** 第一个是主按钮 */
  actions: OnsitePrereqAction[];
  /** 能发布时走哪一代接口（v1 = v4；开关 PTENGINE_ONSITE_V5 打开且档案在 5.0 发布名单、开通了新版分析时 v5）；不能发布时 null */
  engageVersion: OnsiteEngageVersion | null;
  profile: { id: string; name: string; sid: string } | null;
  target: OnsiteTargetView;
  /** 这条用到了哪些要套餐另外开的能力 */
  needs: OnsiteNeeds;
  /** 套餐（没走到这一步、没读到、旧套餐也查不到时 null） */
  plan: OnsitePlanCaps | null;
  /** 套餐读到哪一步：read 读到了 / legacy_unknown 旧套餐体系且查不到（按旧规则放行）/ unchecked 没读到 / null 没走到这一步 */
  planState: "read" | "legacy_unknown" | "unchecked" | null;
  planCheckedAt: number | null;
  /** 与正在投放的几条的冲突（同页同人群的弹窗：提醒；同页同位置的悬浮条：阻止，原因码 onsite_sticky_slot_taken）；没走到这一步时空 */
  conflicts: OnsiteConflict[];
};

/** 新建对话框预判：页面 / 网址会落到哪个档案（derived = 推出来的；candidates = 推不出或推出多个时让人选的） */
export type OnsiteProfileFor = {
  profile: { id: string; name: string; sid: string } | null;
  /** page_domain 页面所在域名绑的档案 / site_domain 网址的主机名是工作空间里绑了档案的域名 / covered 主机名被档案采集域名覆盖 / only 只有这一个档案 / null 推不出 */
  via: "page_domain" | "site_domain" | "covered" | "only" | null;
  candidates: { id: string; name: string; sid: string }[];
};

export type OnsiteError = { stage: string | null; code: string; message: string; at: number };

export type OnsiteSummary = {
  id: string;
  name: string;
  form: OnsiteForm;
  status: OnsiteStatus;
  profileAssetId: string;
  createdAt: number;
  updatedAt: number;
};

export type OnsiteView = OnsiteSummary & {
  start: OnsiteStart;
  brief: string | null;
  audience: OnsiteAudience;
  personaRef: OnsitePersonaRef | null;
  /** 投放的 Kumi 页（规则里的 Kumi 页面，Task 28 维护）；客户站时为空 */
  pageRefs: string[];
  siteUrl: string | null;
  siteCheck: OnsiteSiteCheck | null;
  /** 最近一次检测（或标记）的时间 */
  siteCheckedAt: number | null;
  /** 投放规则（形状由 Task 28 shared/onsite/rules.ts 定义；新建时只有 pages） */
  rules: unknown;
  profile: { id: string; sid: string; name: string | null };
  engageId: string | null;
  engageVersion: OnsiteEngageVersion | null;
  /** 创意的修订号（Task 27；0 = 还没有创意）与已投放的修订号 */
  creativeRev: number;
  publishedRev: number | null;
  stage: string | null;
  error: OnsiteError | null;
  createdBy: string;
  publishedAt: number | null;
  stoppedAt: number | null;
  permission: "view" | "edit" | "manage";
  /** 发布 / 更新投放 / 停止在后台做到哪一步、停在哪一步（Task 29，shared/onsite/publish.ts）；没在做时 null */
  progress: OnsiteProgress | null;
  /** 同步时发现 Ptengine 里被改过（Task 29）：给「用 Kumi 的设置重新发布」/「以 Ptengine 为准更新 Kumi」 */
  drift: OnsiteDrift | null;
  /** 最近一次与 Ptengine 同步状态的时间 */
  syncedAt: number | null;
  /**
   * 现在在 Ptengine 里跑着的可选 A/B（Task 32；上一次发布 / 更新写进去的那一份，不是本地还没投出去的改动）：哪种、这一轮从什么时候开始、第一次判出胜者的时间、
   * 正在结束时留下哪一版（结束做完前）；没在跑为 null
   */
  ab: { kind: "holdout" | "creative"; startedAt: number | null; wonAt: number | null; ending: "control" | "b" | null } | null;
};

// ── 人群与规则（Task 28）──────────────────────────────────────────────

/** 档案里的一个人群（本体「人群」对象 = Ptengine 分群）。规模（近 7 天访客）本体里还没有对应指标，不给数字 */
export type OnsiteAudienceItem = { ref: OnsiteSegmentRef; name: string; rule: string | null; segmentId: string };
export type OnsiteAudienceList = {
  profile: { id: string; name: string; sid: string };
  /** ready 本体里有「人群」类型；pending 类型还在本体草稿里等能发布公共本体的人发布（这时列表为空） */
  ontology: "ready" | "pending";
  items: OnsiteAudienceItem[];
  /** 这次没能从 Ptengine 读到最新的分群（错误码，例如 ptengine_reconnect）：列表是本体里已有的 */
  stale: string | null;
};

export type OnsitePersonaSuggestions = {
  profile: { id: string; name: string; sid: string };
  /** 画像现在关联的人群（有就直接用它） */
  linked: { persona: string; segment: OnsiteSegmentRef; name: string } | null;
  /** AI 推荐的 1–3 个（附一句依据：画像 JTBD ↔ 人群条件） */
  segments: (OnsiteAudienceItem & { reason: string })[];
  /** 人群都对不上时，按画像给的一组条件人群（只用能准确翻译的条件） */
  conditions: { conditions: OnsiteCondition[]; reason: string } | null;
  ontology: "ready" | "pending";
  stale: string | null;
};

export type OnsiteSiteCheckResult = {
  /** 行上的结论：found 找到了 / missing 没找到 / manual 人说已通过标签管理器安装 / null 未检测 */
  siteCheck: OnsiteSiteCheck | null;
  checkedAt: number | null;
  /** 这一次的结果：unreachable = 页面打不开（结论不变，reason 是原因：timeout / HTTP_404 / too_many_redirects / refused …） */
  outcome: OnsiteSiteCheck | "unreachable" | null;
  reason: string | null;
  /** 页面里有 Google 跟踪代码管理器：没找到时提示「可能装在标签管理器里」 */
  tagManager: boolean;
};

/** 改人群 / 规则 / 客户站网址（草稿或已停止时；给了哪项改哪项）。baseUpdatedAt：读到时的 updatedAt，期间被别人改过 409 onsite_stale */
export const onsiteTargetingSchema = z
  .object({
    baseUpdatedAt: z.number().int().optional(),
    audience: onsiteAudienceSchema.optional(),
    rules: rulesSchema.optional(),
    siteUrl: z.string().min(1).max(2048).optional(),
  })
  .strict();
export type OnsiteTargetingInput = z.infer<typeof onsiteTargetingSchema>;
export type OnsiteTargetingResult = { view: OnsiteView; conflicts: OnsiteConflict[] };

/** 更新投放的提议（Task 29）：投放中改人群 / 规则（不给 = 不改）；resync = 在 Ptengine 里被改过、用 Kumi 的设置盖回 */
export const onsiteUpdateSchema = z.object({ audience: onsiteAudienceSchema.optional(), rules: rulesSchema.optional(), resync: z.boolean().optional() }).strict();
export type OnsiteUpdateInput = z.infer<typeof onsiteUpdateSchema>;

/** 企划里批量建（一个画像一条；共用投到哪、形式、出现时机） */
export const onsitePersonaBatchSchema = z
  .object({
    planId: personaRefSchema.shape.planId,
    personas: z.array(z.string().min(1).max(80)).min(1).max(10),
    target: onsiteTargetSchema,
    profileId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
    form: z.enum(ONSITE_FORMS).optional(),
    start: startSchema.optional(),
  })
  .strict();
export type OnsitePersonaBatchInput = z.infer<typeof onsitePersonaBatchSchema>;

export const onsitePersonaSuggestSchema = z.object({ planId: personaRefSchema.shape.planId, persona: z.string().min(1).max(80), profileId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).strict();
export const onsitePersonaLinkSchema = z
  .object({ planId: personaRefSchema.shape.planId, persona: z.string().min(1).max(80), segment: segmentRefSchema.nullable(), onsiteId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() })
  .strict();

export type { OnsiteRules };

// ── 资产库列表、新建对话框、各处入口（Task 30）──────────────────────────
/*
 *   GET  /api/onsite-messages?profileId=&status=&pageId=&segment=<本体对象 id>  → OnsiteListResult（看得到的全部，按更新时间倒序；
 *        status = draft | scheduled | live | stopped | busy（发布中 / 更新投放中）；pageId = 投在这一页上的；segment = 人群是这个本体人群（含画像关联到它的））
 *   GET  /api/onsite-messages/profiles                         → OnsiteProfilesResult（看得到的档案：连接状态、套餐能不能建站内触达；新建对话框与列表横幅用）
 *   （资产库「近 7 天」三项走 GET /api/onsite-messages/stats?ids=…，Task 31 server/onsite/report.ts onsiteStats，单独加载）
 *   GET  /api/onsite-messages/personas?q=                      → OnsitePersonaOptions（新建对话框「从企划画像」：最近更新的企划里的画像，带 JTBD 一句与是否已关联人群）
 *   POST /api/onsite-messages/site-check { url, profileId? }   → OnsiteSitePrecheck（新建对话框里先检测客户站：这个网址落到哪个档案、页面里有没有它的追踪代码；不写库）
 *   POST /api/onsite-messages/:id/duplicate {}                 → OnsiteView（复制为新草稿：同一个人群、规则、投放页面与创意，名字加「副本」；编辑者以上）
 */
/** 列表上的一条（界面按语言把人群、出现时机、页面写成人话：src/features/onsite/model.ts listColumns） */
export type OnsiteListItem = {
  id: string;
  name: string;
  form: OnsiteForm;
  status: OnsiteStatus;
  permission: "view" | "edit" | "manage";
  /** 严格读的规则（读坏了 null：界面写「规则读不出来」） */
  rules: OnsiteRules | null;
  audience: OnsiteAudience;
  /** 本体人群（或画像关联的人群）的名字；看不到 / 没了时 null */
  segmentName: string | null;
  /** 规则里的 Kumi 页：名字与现在的地址（看不到的页 name = null） */
  pages: { id: string; name: string | null; url: string | null }[];
  siteUrl: string | null;
  profile: { id: string; name: string | null };
  createdBy: { id: string; name: string | null };
  updatedAt: number;
  publishedAt: number | null;
  stoppedAt: number | null;
  /** 后台在做哪一步（发布 / 更新投放 / 停止），停在了某一步时 failed */
  progress: { action: string; running: boolean; failed: boolean } | null;
  drift: boolean;
  error: { code: string; message: string } | null;
};
export type OnsiteListResult = { items: OnsiteListItem[] };

export type OnsiteProfileState = {
  id: string;
  name: string;
  sid: string;
  /** ok 已连接 / reconnect 需要重新连接 */
  status: "ok" | "reconnect";
  /** 调用者能不能重新连接（档案 manage）；不能时 contact 是档案的所有者 */
  canReconnect: boolean;
  contact: string | null;
  /** 套餐：ok 能建站内触达 / excluded 套餐不含或已到可投放数量上限 / unknown 没读到（不拦） */
  plan: "ok" | "excluded" | "unknown";
  /** 到 Ptengine 升级 / 打开档案设置 */
  ptengineUrl: string;
};
export type OnsiteProfilesResult = { items: OnsiteProfileState[]; /** 调用者能不能新建站内触达（编辑者以上；各处入口据此出不出「新建」） */ canCreate: boolean };

export type OnsitePersonaOption = { planId: string; planName: string; persona: string; job: string | null; linked: { name: string; segment: OnsiteSegmentRef } | null };
export type OnsitePersonaOptions = { items: OnsitePersonaOption[]; /** 企划比列出来的多（按更新时间取最近的，可以搜） */ more: boolean };

export const onsiteSitePrecheckSchema = z.object({ url: z.string().min(1).max(2048), profileId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() }).strict();
/** 新建对话框的客户站检测：profile = 这个网址落到的档案（推不出时 null，candidates 让人选）；outcome 对 profile（或给定的 profileId）的追踪代码 */
export type OnsiteSitePrecheck = {
  url: string;
  host: string;
  profile: { id: string; name: string; sid: string } | null;
  /** 推出来的方式：site_domain / covered；null = 不在任何档案的采集范围里（选了档案也要先在 Ptengine 里登记） */
  via: "site_domain" | "covered" | null;
  candidates: { id: string; name: string; sid: string }[];
  /** 网址的主机名属于一个调用者看不到的档案 */
  hidden: boolean;
  outcome: "found" | "missing" | "unreachable" | null;
  reason: string | null;
  tagManager: boolean;
};

/** 「一句话」起点的复述（POST /api/onsite-messages/interpret；Task 30 复核修正）：人群、形式与位置；理由按界面语言 */
export const onsiteInterpretSchema = z.object({ brief: z.string().trim().min(1).max(1000), profileId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() }).strict();
export type OnsiteInterpretation = {
  audience: OnsiteAudience;
  /** 人群是本体人群时它的名字 */
  segmentName: string | null;
  form: OnsiteForm;
  placement: "center" | "bottom_right" | "top" | "bottom";
  reason: string;
  profileId: string | null;
};
