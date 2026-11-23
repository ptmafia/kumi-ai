/**
 * 站内触达（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 26；设计 2026-11-22-ptengine-native-design.md §9）的状态机、起点、人群引用与页面目标。
 * 服务端（server/onsite/*）与界面（Task 30）共用。界面叫法：中「站内触达」/ 日「Web 接客」/ 英「On-site messaging」；形式「弹窗 / 悬浮条」。
 * Ptengine 一侧承载它的记录在代码里叫「体验记录」（engage），不出现在界面上。
 *
 * - 状态：draft 草稿（不影响访客，可删）→ publishing 发布中 → scheduled 已排期 | live 投放中 → updating 更新投放中 → stopped 已停止。
 *   转移一律条件写（WHERE status = 原状态，server/onsite/service.ts transitionOnsite）；阶段与错误记在行上（onsite_messages.stage / error）。
 * - 一条 = 一个人群 + 一份创意 + 一组投放规则；属于且只属于一个档案（由页面所在域名或客户站网址推出，推不出时才选）。
 * - 规则与条件人群的写法在 shared/onsite/rules.ts（Task 28）；这里定人群来源与引用、页面目标，以及前提检查要看的「这条用到了哪些套餐能力」。
 */
import { z } from "zod";
import { conditionsSchema, type OnsiteCondition } from "./rules.ts";

export const ONSITE_KIND = "onsite_message" as const;

export const ONSITE_STATUSES = ["draft", "publishing", "scheduled", "live", "updating", "stopped"] as const;
export type OnsiteStatus = (typeof ONSITE_STATUSES)[number];
/** 正在影响真实访客或正在对外写的状态：不能进回收站、不能彻底删除；档案也不能进回收站（先停止） */
export const ONSITE_LIVE: readonly OnsiteStatus[] = ["publishing", "scheduled", "live", "updating"];

/**
 * 合法的状态转移（服务端 transitionOnsite 只按这张表放行）：
 *   draft → publishing（人确认发布卡后）；publishing → scheduled | live（发布成功，按排期）| draft（第一次发布、还没在 Ptengine 建成就失败，退回草稿可重试）
 *   | stopped（停止后「重新开始」又没发成，回到已停止）；
 *   scheduled → live（到开始时间，同步）| updating | stopped；live → updating | stopped（停止或排期结束，同步）；
 *   updating → live | scheduled（更新投放完成或放弃后恢复）| stopped（更新停在某一步时直接停止、恢复时记录已不在或排期已过）；stopped → publishing（「重新开始」，再走发布卡）。
 */
export const ONSITE_TRANSITIONS: Readonly<Record<OnsiteStatus, readonly OnsiteStatus[]>> = {
  draft: ["publishing"],
  publishing: ["scheduled", "live", "draft", "stopped"],
  scheduled: ["live", "updating", "stopped"],
  live: ["updating", "stopped"],
  updating: ["live", "scheduled", "stopped"],
  stopped: ["publishing"],
};
export const canOnsiteTransition = (from: OnsiteStatus, to: OnsiteStatus): boolean => ONSITE_TRANSITIONS[from].includes(to);

/** 形式：弹窗（居中 / 右下角）、悬浮条（顶部 / 底部）——Ptengine 4.0 的 POPUP / STICKY_BAR */
export const ONSITE_FORMS = ["popup", "sticky_bar"] as const;
export type OnsiteForm = (typeof ONSITE_FORMS)[number];

/** 接口代际：第一次发布时按前提检查定下（v1 走 4.0，开关 PTENGINE_ONSITE_V5 打开且档案能走 5.0 时才 v5；CP-18） */
export const ONSITE_ENGAGE_VERSIONS = ["v4", "v5"] as const;
export type OnsiteEngageVersion = (typeof ONSITE_ENGAGE_VERSIONS)[number];

/** 新建的三个起点（设计 §9.5）：从本体人群 / 从企划画像 / 一句话 */
export const ONSITE_STARTS = ["segment", "persona", "sentence"] as const;
export type OnsiteStart = (typeof ONSITE_STARTS)[number];

// i18n-ignore：结构 · 资产 / 本体对象编号的字符集（与语言无关）
const assetId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
// i18n-ignore：结构 · 本体对象编号的字符集（与语言无关）
const objectId = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);

/** 本体人群对象的引用（= Ptengine 分群，属于档案；Task 28 解析成 Ptengine 分群 id 与规模） */
export const segmentRefSchema = z.object({ ontologyId: assetId, oid: objectId }).strict();
export type OnsiteSegmentRef = z.infer<typeof segmentRefSchema>;
/** 企划画像的引用：企划资产 + 画像名（企划里画像按名字唯一，shared/plans/schema.ts） */
export const personaRefSchema = z.object({ planId: assetId, name: z.string().min(1).max(80) }).strict();
export type OnsitePersonaRef = z.infer<typeof personaRefSchema>;

/**
 * 人群（设计 §9.7；一条一个人群）：全部访客 / 本体人群 / 企划画像（segment = 这条用的人群：建草稿时带上画像已关联的，采用推荐时同时写进这条与画像）/ 条件人群。
 * 除全部访客外都要档案套餐含按人群投放（useCampaignUserGroupAndSession：Ptengine 的「分群」与「访问条件」两种定向都由它管，
 * ptengine-frontend apps/experience/src/components/campaign/setting/CampaignSetting.vue:321-333 USE_CAMPAIN_USERGROUPS / USE_CAMPAIN_SESSION 都映射到它）。
 */
export type OnsiteAudience =
  | { source: "all" }
  | { source: "segment"; segment: OnsiteSegmentRef }
  | { source: "persona"; persona: OnsitePersonaRef; segment: OnsiteSegmentRef | null }
  | { source: "condition"; conditions: OnsiteCondition[] };

/** 页面目标：Kumi 落地页（页面换地址后规则跟着走，Task 28）或客户站网址 */
export const onsiteTargetSchema = z.union([z.object({ pageId: assetId }).strict(), z.object({ url: z.string().min(1).max(2048) }).strict()]);
export type OnsiteTarget = z.infer<typeof onsiteTargetSchema>;

/** 新建草稿的输入（POST /api/onsite-messages；Agent 的 onsite_draft 同一份，Task 29） */
export const createOnsiteSchema = z
  .object({
    start: z.enum(ONSITE_STARTS),
    /** segment 起点：本体人群；persona 起点：企划画像 */
    ref: z.union([segmentRefSchema, personaRefSchema]).optional(),
    /** 一句话（sentence 起点必填；另两个起点可带「想对谁、什么时候、说什么」的补充） */
    brief: z.string().trim().max(1000).optional(),
    target: onsiteTargetSchema,
    /** 推不出档案（或推出多个）时人选的档案；推得出时可不给，给了必须一致 */
    profileId: assetId.optional(),
    form: z.enum(ONSITE_FORMS).optional(),
    name: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type CreateOnsiteInput = z.infer<typeof createOnsiteSchema>;

/** 客户站追踪代码检测（Task 28 写）：null 还没检测 / found 找到了 / missing 没找到 / manual 人说已通过标签管理器安装 */
export const ONSITE_SITE_CHECKS = ["found", "missing", "manual"] as const;
export type OnsiteSiteCheck = (typeof ONSITE_SITE_CHECKS)[number];

/** 这条用到了哪些要套餐另外开的能力（前提检查逐项对照档案套餐） */
export type OnsiteNeeds = { audience: boolean; jsTrigger: boolean; abTest: boolean };

/**
 * 从人群与规则推出用到的能力：人群不是全部访客 → 按人群投放；出现时机是页面事件（Kumi 页主动调 ptengine.showPopup，Ptengine 侧设为 JS 触发）→ JS 触发；
 * 做成了 A/B 测试 → A/B。规则的完整形状由 Task 28 / Task 32 定义（start.kind = "page_event"、ab.enabled = true 这两个键由它们写）；这里只按这两个键读，读不到按没用到。
 */
export function onsiteNeeds(audience: OnsiteAudience, rules: unknown): OnsiteNeeds {
  const r = rules && typeof rules === "object" ? (rules as Record<string, unknown>) : {};
  const start = r.start && typeof r.start === "object" ? (r.start as Record<string, unknown>) : {};
  const ab = r.ab && typeof r.ab === "object" ? (r.ab as Record<string, unknown>) : {};
  return { audience: audience.source !== "all", jsTrigger: start.kind === "page_event", abTest: ab.enabled === true };
}

const audienceSchema = z.union([
  z.object({ source: z.literal("all") }).strict(),
  z.object({ source: z.literal("segment"), segment: segmentRefSchema }).strict(),
  z.object({ source: z.literal("persona"), persona: personaRefSchema, segment: segmentRefSchema.nullable() }).strict(),
  // 条件人群：只收 Kumi 能确定翻译的几种条件（shared/onsite/rules.ts conditionSchema）
  z.object({ source: z.literal("condition"), conditions: conditionsSchema }).strict(),
]);
/** 人群的写法（改人群的接口、Agent 工具共用） */
export const onsiteAudienceSchema = audienceSchema;

/**
 * 严格读人群（前提检查、发布用）：库里那一格不是合法的人群就返回 null——调用方给原因码拒绝（onsite_audience_invalid），
 * 绝不能把读坏的人群当成「全部访客」投出去。
 */
export function parseAudience(raw: string | null | undefined): OnsiteAudience | null {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? "");
  } catch {
    return null;
  }
  const r = audienceSchema.safeParse(v);
  return r.success ? (r.data as OnsiteAudience) : null;
}

/** 宽松读人群（只给展示）：读坏了按全部访客显示，不让一行坏数据拖垮详情；前提检查与发布一律用 parseAudience */
export function audienceForDisplay(raw: string | null | undefined): OnsiteAudience {
  return parseAudience(raw) ?? { source: "all" };
}

/** 库里的 JSON 列读出来（坏数据给默认值） */
export function jsonOfRow<T>(raw: string | null | undefined, d: T): T {
  try {
    const v = JSON.parse(raw || "null");
    return v === null || v === undefined ? d : (v as T);
  } catch {
    return d;
  }
}
