/**
 * 站内触达的发布、更新投放、停止（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；设计 §9.10、§9.18 Q9）：确认卡的数据、后台编排的步骤、进度视图。
 * 服务端（server/onsite/publish.ts）、会话确认卡与 MCP Apps 确认卡（src/features/onsite/*Card.tsx）、编辑页（Task 30）共用。
 *
 * 确认卡分级（设计 §9.10）：新建草稿、改创意、改草稿的规则、画布预览不影响访客，直接执行可撤回；
 * 发布（开始投放 / 排期）、改投放中的人群或页面、更新投放（文案 / 出现时机 / 频次 / 排期）、停止、删除都是 forced 确认卡——Solo、免确认名单都不放行。
 * 卡上的文字由服务端按看卡的人的语言写好（会话、MCP Apps、编辑页同一份），指纹在确认时带回、在状态转换的同一条条件写里核对。
 *
 * 编排（后台任务 onsite_publish，键 = 这条的资产 id；幂等键 = 资产 id + 创意修订号）：
 *   发布 / 更新投放：compile 编译信封与投放字段 → record 建 / 更新 Ptengine 记录（v1 走 4.0 createEngageV4 / updateEngageV4，POPUP / STICKY_BAR、isABTest: false）
 *                    → verify 回读核对类型、人群、页面规则、出现时机、排期、两端信封哈希（不一致补写一次，仍不一致不发布）→ publish 发布或排期 → redeploy（有页面事件触发时重新部署对应 Kumi 页）。
 *   停止：pause 停止投放（pauseEngageV4，回读状态）→ redeploy（有页面事件触发时重新部署，去掉触发代码）。
 *   步骤记在行上（stage = "<动作>:<步骤>"，先记再做；崩溃 / 换节点从这一步重做，每一步幂等）；失败停在那一步，错误记在行上，等人「重试」或「放弃」。
 */
import { msg } from "../i18n/index.ts";
import type { OnsiteEngageVersion, OnsiteForm, OnsiteStatus } from "./schema.ts";

/**
 * 后台编排的动作：publish 发布（草稿 / 已停止 → 投放）、update 更新投放、follow 页面换了地址后跟着更新（不出卡：是人改页面地址的后果）、
 * revert 放弃一次没做完的更新（把 Ptengine 恢复成上一次生效的内容，Kumi 的设置回到那一份；不出卡：恢复的是人之前确认过的）、stop 停止
 */
export const ONSITE_JOB_ACTIONS = ["publish", "update", "follow", "revert", "stop"] as const;
export type OnsiteJobAction = (typeof ONSITE_JOB_ACTIONS)[number];

/** 发布 / 更新投放的步骤 */
export const ONSITE_PUBLISH_STAGES = ["compile", "record", "verify", "publish", "redeploy"] as const;
/** 停止的步骤 */
export const ONSITE_STOP_STAGES = ["pause", "redeploy"] as const;
export type OnsiteStage = (typeof ONSITE_PUBLISH_STAGES)[number] | (typeof ONSITE_STOP_STAGES)[number];
export const stagesOf = (a: OnsiteJobAction): readonly OnsiteStage[] => (a === "stop" ? ONSITE_STOP_STAGES : ONSITE_PUBLISH_STAGES);

/** 行上 stage 列的写法：「动作:步骤」（例如 publish:verify、stop:pause）；解不出返回 null */
export function parseStage(raw: string | null | undefined): { action: OnsiteJobAction; stage: OnsiteStage } | null {
  const [a, s] = String(raw ?? "").split(":");
  if (!(ONSITE_JOB_ACTIONS as readonly string[]).includes(a ?? "")) return null;
  const action = a as OnsiteJobAction;
  return (stagesOf(action) as readonly string[]).includes(s ?? "") ? { action, stage: s as OnsiteStage } : null;
}
export const stageKey = (action: OnsiteJobAction, stage: OnsiteStage): string => `${action}:${stage}`;

/** 步骤名（界面按 t() 翻译；源文案） */
export const ONSITE_STAGE_LABEL: Record<OnsiteJobAction, Record<string, string>> = {
  publish: { compile: msg("onsite-stage::编译弹窗"), record: msg("onsite-stage::在 Ptengine 建好投放"), verify: msg("onsite-stage::核对人群、页面和弹窗内容"), publish: msg("onsite-stage::开始投放"), redeploy: msg("onsite-stage::重新发布页面（加上触发代码）") },
  update: { compile: msg("onsite-stage::编译弹窗"), record: msg("onsite-stage::把改动写进 Ptengine"), verify: msg("onsite-stage::核对人群、页面和弹窗内容"), publish: msg("onsite-stage::让改动生效"), redeploy: msg("onsite-stage::重新发布页面（加上 / 去掉触发代码）") },
  follow: { compile: msg("onsite-stage::按新地址编译"), record: msg("onsite-stage::把新地址写进 Ptengine"), verify: msg("onsite-stage::核对人群、页面和弹窗内容"), publish: msg("onsite-stage::让新地址生效"), redeploy: msg("onsite-stage::重新发布页面（加上 / 去掉触发代码）") },
  revert: { compile: msg("onsite-stage::取出上一次生效的内容"), record: msg("onsite-stage::把 Ptengine 恢复成上一次的内容"), verify: msg("onsite-stage::核对人群、页面和弹窗内容"), publish: msg("onsite-stage::让恢复的内容生效"), redeploy: msg("onsite-stage::重新发布页面（加上 / 去掉触发代码）") },
  stop: { pause: msg("onsite-stage::停止投放"), redeploy: msg("onsite-stage::重新发布页面（去掉触发代码）") },
};

/** 卡上的一条（批量发布时列 N 条） */
export type OnsiteCardItem = {
  id: string;
  name: string;
  form: OnsiteForm;
  /** 形式的叫法（弹窗 · 居中 / 悬浮条 · 顶部…） */
  formLabel: string;
  /** 一句文案（创意里的标题；没有时第一段文字） */
  copy: string | null;
  /** 人群（名 + 规模：本体里还没有规模指标时只有名字）；kind 给界面挑图标 */
  audience: { kind: "all" | "segment" | "persona" | "condition"; label: string; size: string | null };
  /** 页面（逐条，人话：Kumi 页写页面名 + 地址；客户站写「地址等于 / 包含 / 开头是 …」） */
  pages: string[];
  /** 何时出现、之后不再出现、频次、设备、排期（都是人话，按档案时区） */
  start: string;
  frequency: string;
  device: string;
  schedule: string;
  /** 翻译时做的替换（想离开在手机上换成停留 N 秒…），如实写在卡上 */
  notes: string[];
  /** 出现时机是页面事件：投放 / 停止时会重新发布这些 Kumi 页 */
  pageEvent: boolean;
};

/** 更新投放卡上的一项改动；highlight = 人群或页面变了（卡上高亮） */
export type OnsiteChange = { field: "audience" | "pages" | "creative" | "start" | "frequency" | "device" | "schedule" | "placement" | "name" | "goal" | "ptengine"; label: string; before: string; after: string; highlight: boolean };

export type OnsiteBlock = { id: string | null; code: string; text: string; details?: Record<string, unknown> };

/** 确认卡（发布 / 更新投放 / 停止） */
export type OnsitePlan = {
  /** delete 删除（只草稿 / 已停止）；retry / discard 停在某一步时接着做 / 放弃（Agent 的 onsite_job） */
  action: "publish" | "update" | "stop" | "delete" | "retry" | "discard";
  items: OnsiteCardItem[];
  /** 所属档案（批量时各条可能不同：每条一个，去重） */
  profiles: { id: string; name: string; sid: string }[];
  /** 本月投放人数配额（曝光人数，monthlyCampaignViewUsers；-1 不限；没读到 null） */
  quota: { used: number | null; limit: number | null } | null;
  engageVersion: OnsiteEngageVersion | null;
  /** 更新投放：只列改动（人群 / 页面变了高亮） */
  changes: OnsiteChange[];
  /** 更新投放：在 Ptengine 里被改过、这次用 Kumi 的设置盖回去 */
  resync: boolean;
  warnings: string[];
  blocking: OnsiteBlock[];
  /** 上次停在哪一步（失败后接着做）；新的一次 null */
  resumeFrom: OnsiteStage | null;
  /** 删除 / 接着做 / 放弃卡上的几件事（服务端按语言写好） */
  facts?: string[];
  fingerprint: string;
};

/** 进度（发布 / 更新 / 停止在后台一步步做；没在做也没停在某一步时 null） */
export type OnsiteProgress = {
  action: OnsiteJobAction;
  stage: OnsiteStage;
  stages: OnsiteStage[];
  done: OnsiteStage[];
  failed: { stage: OnsiteStage; code: string; message: string; liveInPtengine: boolean } | null;
  running: boolean;
  /** 失败时能不能放弃（发布：回到草稿 / 已停止；更新：回到原来的投放；停止、Ptengine 里其实已经在投放的不能放弃） */
  canDiscard: boolean;
  /** 失败时能不能直接停止（停止接替这一步：更新 / 跟着地址更新 / 恢复停在半路，投放中重新部署失败，发布停在半路且 Ptengine 里已经建了记录；停止本身失败只给重试） */
  canStop: boolean;
};

/** 「在 Ptengine 里被改过」：同步时比对关键字段（类型、人群、页面规则、出现时机、排期、两端信封、名称、状态之外） */
export type OnsiteDrift = { fields: OnsiteChange["field"][]; at: number };

/** 状态在卡上的说法 */
export const ONSITE_STATUS_LABEL: Record<OnsiteStatus, string> = { draft: msg("onsite-status::草稿"), publishing: msg("onsite-status::发布中"), scheduled: msg("onsite-status::已排期"), live: msg("onsite-status::投放中"), updating: msg("onsite-status::更新投放中"), stopped: msg("onsite-status::已停止") };

/** 卡上的提示：影响真实访客、配额 */
export const ONSITE_CARD_NOTE = {
  publish: msg("影响真实访客：发布后，符合条件的访客会看到它，通常几分钟内生效。"),
  update: msg("影响真实访客：改动对新的访问生效，通常几分钟内。"),
  stop: msg("访客不会再看到这条站内触达，已有的数据保留；之后可以重新开始（再确认一次）。"),
  quota: msg("曝光计入档案「{name}」的月投放人数配额"),
} as const;
