/**
 * A/B 测试的接口契约（server/abtests/api.ts 与 src/features/abtests 共用；计划 2026-11-22-ptengine-native Task 19，设计 §4）。
 * 界面一律叫「A/B 测试 / 测试」；Ptengine 一侧承载它的记录在代码里叫「体验记录」（engage），不出现在界面上。
 *
 * 登录或 API Key + 工作空间；A/B 测试的可见范围跟随它的落地页（看不到页面就看不到测试，能改页面才能改测试）；写 = 编辑者以上。
 *   GET    /api/landing-pages/:id/ab-test-prereq          → AbTestPrereq（对页面 view）：按顺序给出第一个不满足的原因与下一步动作
 *   POST   /api/landing-pages/:id/ab-test-prereq/recheck  {} → AbTestPrereq（成员以上；重新读档案套餐；同一档案每分钟一次，跨节点，429 abtest_plan_recheck_throttled）
 *   GET    /api/landing-pages/:id/ab-tests                → { tests: AbTestSummary[] }（这一页的测试，新的在前；看不到的、在回收站里的不列）
 *   POST   /api/landing-pages/:id/ab-tests                { from?: { sessionId, stepId, key } } → AbTestView（新建：版本 B 从线上版复制；
 *                                                         from = 第 2 期 AI 区块建议，版本 B 预填它的改动、名称与假设取建议的标题与依据；
 *                                                         前提不满足 409 abtest_prereq（details.prereq）；这一页已有没结束的测试 409 abtest_page_busy（details.id））
 *   GET    /api/ab-tests/:id                              → AbTestView
 *   PATCH  /api/ab-tests/:id                              { name?, settings?: AbTestSettingsPatch } → AbTestView（只在草稿时；不影响访客，直接执行；
 *                                                         流量合计不是 100% 400 abtest_traffic_sum；不是草稿 409 abtest_not_draft）
 *   GET    /api/ab-tests/:id/variant                      → AbVariantSource（版本 B 的整份源：<head>、页面设置这些两版共用的部分取原版现在的）
 *   PUT    /api/ab-tests/:id/variant                      { baseRev, source } → { rev, source? }（编辑器保存版本 B：只能改块的内容、增删块、移动块；
 *                                                         只收区块：交来的外壳与原版现在的不一致 409 abtest_shell_changed（details.what，多半是原版的共用部分刚被改过，刷新）；
 *                                                         修订号过期 409 stale_rev；不是草稿 409 abtest_variant_locked）
 *   POST   /api/ab-tests/:id/variant/revisions/:rev/undo  → AbVariantSource（撤回版本 B 的一笔修订：之后又有改动 409 undo_blocked）
 *   GET    /api/ab-tests/:id/changes                      → { blocks: AbChangedBlock[], anchors（版本 B 新加 / 挪了的块挨着的原版块）, baseOutdated, publishedVersion, problems, issues }（「B 改了」：按 data-pt-id 对比建测试时的线上版本
 *                                                       （baseVersion，发布时的对照组）与版本 B 的顶层区块；problems / issues = 版本 B 现在发布不了的原因（改动清单的问题、版本 B 自己的阻止项），
 *                                                       草稿阶段不影响原版发布、在测试侧提示；对照组过时（baseOutdated）时 problems / issues 为空，先对齐）
 *   POST   /api/ab-tests/:id/align   { resolutions? }     → AbAlignResult（把版本 B 对齐到新的线上版本；冲突块列出让人决定 keep_b / take_live；一笔可撤回的修订）
 *   GET    /api/ab-tests/:id/publish-plan                 → AbPublishPlan（发布确认卡：改了哪几块、并集重新发布说明、档案、比例、目标、提醒与阻止项、指纹；编辑者以上 + 页面 edit；
 *                                                       草稿 → 这次发布，发布停在某一步失败 → 接着做（resumeFrom）；正在发布 409 abtest_publishing，别的状态 409 abtest_not_draft）
 *   POST   /api/ab-tests/:id/publish { fingerprint }      → AbTestView（人确认后开始发布：卡上内容变了 409 abtest_plan_changed（details.plan 是新卡）；有阻止项 409 abtest_publish_blocked；
 *                                                       要登录使用，API Key 403 abtest_login_required；原版刚发布了新版本 409 abtest_base_outdated。后台编排 lp_abtest_publish，进度看 publish）
 *   POST   /api/ab-tests/:id/publish/retry                → AbTestView（发布 / 放弃发布停在某一步失败：从那一步接着做；没有失败 409 abtest_not_failed）
 *   POST   /api/ab-tests/:id/publish/discard              → AbTestView（放弃发布：删掉 Ptengine 里的草稿（建过的话）、测试回到草稿、页面恢复单版；只在发布失败时，409 abtest_cannot_discard）
 *   GET    /api/ab-tests/:id/report[?refresh=1]           → AbTestReport（进行中的报告与判胜、区块成绩按版本切、在 Ptengine 打开报告；契约见 shared/abtests/report.ts）
 *   POST   /api/ab-tests/:id/preview                      → { url }（测试中：在网站上看版本 B 的预览地址，Ptengine 签的预览 key；不在测试中 409 abtest_preview_unavailable）
 *   GET    /api/ab-tests/:id/traffic-plan?b=N             → AbTrafficPlan（改流量的确认卡）；POST /api/ab-tests/:id/traffic { b, fingerprint } → AbTestView；POST …/traffic/cancel → AbTestView
 *   GET    /api/ab-tests/:id/stop-plan                    → AbStopPlan（停止的确认卡）；POST /api/ab-tests/:id/stop { fingerprint, conclusion } → AbTestView
 *   POST   /api/ab-tests/:id/running/retry                → AbTestView（改流量 / 停止停在某一步失败：从那一步接着做）
 *   推全版本 B / 保留原版并结束 / 撤回推全 / 删除测试：GET …/promote-plan、keep-plan、undo-plan、delete-plan → 确认卡；POST …/promote、keep、promote/undo { fingerprint } → AbTestView；
 *                                                       POST …/delete { fingerprint } → { deleted: true }；POST …/end/retry → AbTestView（契约见 shared/abtests/promote.ts）
 * 回收站、彻底删除也走资产接口（/api/assets/:id …）：进行中的（发布中 / 测试中 / 推全中）409 abtest_running；彻底删除时 Ptengine 里 Kumi 建的记录一起删（删不掉时整个删除不做）；
 * 分享、转移所有权 400 abtest_visibility_follows_page。
 */
import type { AnalysisAction, AnalysisStateKind } from "../landing-pages/block-metrics.ts";
import type { AbEngageVersion, AbTestSettings, AbTestStatus } from "./schema.ts";
import type { AbPublishProgress } from "./publish.ts";
import type { AbConclusion, AbRunningProgress } from "./report.ts";
import type { AbEndProgress } from "./promote.ts";

/**
 * 前提检查不满足的原因（按检查顺序，取第一个）：
 *   abtest_not_on_domain 页面没发布在档案域名上（还没发布 / 发在 Kumi 地址 / 域名出问题；reason = 分析状态）；
 *   abtest_no_profile 域名没绑档案 / 看不到域名所属的档案；abtest_awaiting_registration 等 Ptengine 登记采集域名；
 *   abtest_profile_reconnect 档案需要重新连接；
 *   abtest_plan_excludes_ab 档案的 Ptengine 套餐不含 A/B 测试（新套餐 useCampaignAbTest / 旧套餐 useABTest，server/integrations/ptengine/package.ts ptxPackageOf，与站内触达共用；
 *     旧套餐表里也查不到时按 Ptengine 旧规则放行，建记录时 PTX_PACKAGE_LIMIT_ERROR 由发布编排映射）；
 *   abtest_plan_unchecked 这次没能读到套餐（Ptengine 没回答或回了错误；reason = Ptengine 的错误码），可重试；
 *   abtest_profile_cannot_publish 这个档案还不能发布 A/B 测试（reason v4_off：不在 5.0 发布名单里且 4.0 关着；v5_not_enabled：在名单里但没开通新版分析、4.0 又关着；
 *     v5_unchecked：在名单里、新版分析还没探测过，这次只读探测也没成功——给「重新检查」）。
 */
export const AB_PREREQ_CODES = [
  "abtest_not_on_domain",
  "abtest_no_profile",
  "abtest_awaiting_registration",
  "abtest_profile_reconnect",
  "abtest_plan_excludes_ab",
  "abtest_plan_unchecked",
  "abtest_profile_cannot_publish",
] as const;
export type AbPrereqCode = (typeof AB_PREREQ_CODES)[number];

/** 下一步动作：前两步沿用分析状态的动作（同一套 kind、allowed、contact、api / href）；套餐一步多两个 */
export type AbPrereqAction =
  | AnalysisAction
  | { kind: "upgrade_plan"; allowed: boolean; href: string; contact?: null }
  | { kind: "recheck_plan"; allowed: boolean; api: string; contact?: { name: string } | null; needs?: "login" };

export type AbTestPrereq = {
  pageId: string;
  ok: boolean;
  /** 第一个不满足的原因；ok 时 null */
  code: AbPrereqCode | null;
  /** 原因的细分（分析状态名 / Ptengine 错误码 / v4_off / v5_not_enabled / v5_unchecked / 档案的 statusReason） */
  reason: string | null;
  /** 第一个是主按钮；allowed = 调用者自己能不能做，不能做时 contact 是该找谁 */
  actions: AbPrereqAction[];
  /** 能发布时走哪一代接口（建测试时写进行，之后不变）；不能发布时 null */
  engageVersion: AbEngageVersion | null;
  /** 页面现在的 Ptengine 分析状态（前两步的依据） */
  analysis: AnalysisStateKind;
  /** 页面所在域名的档案（看不到时 null） */
  profile: { id: string; name: string; sid: string } | null;
  /** 套餐最近一次读到的时间（没走到这一步时 null） */
  planCheckedAt: number | null;
};

export type AbTestError = { stage: string | null; code: string; message: string; at: number };

export type AbTestSummary = {
  id: string;
  name: string;
  pageId: string;
  status: AbTestStatus;
  engageVersion: AbEngageVersion;
  createdAt: number;
  updatedAt: number;
};

export type AbTestView = AbTestSummary & {
  /** 进行中各阶段的位置（publishing / promoting 等后台步骤） */
  stage: string | null;
  /** 最近一次发布 / 放弃发布停下的原因（按请求的界面语言） */
  error: AbTestError | null;
  /** 发布进度（发布中、或放弃发布的最后一步还没做完时；别的时候 null，shared/abtests/publish.ts） */
  publish: AbPublishProgress | null;
  settings: AbTestSettings;
  profile: { id: string; sid: string; name: string | null };
  /** Ptengine 体验记录的编号（发布后才有） */
  engageId: string | null;
  /** 版本 B 草稿的修订号（条件写用它） */
  variantRev: number;
  /** 建测试时页面线上的版本（版本 B 从它复制） */
  baseVersion: number;
  /** 来源：企划（页面从企划做成时）、AI 区块建议（lpbs:<调用号>:<编号>） */
  planId: string | null;
  origin: string | null;
  createdBy: string;
  publishedAt: number | null;
  endedAt: number | null;
  /** 调用者对它的权限（跟随页面） */
  permission: "view" | "edit" | "manage";
  /** 页面现在的线上版本；草稿阶段原版发布了新版本时与 baseVersion 不同（baseOutdated），要先「对齐到新的线上版本」（POST /ab-tests/:id/align） */
  publishedVersion: number | null;
  baseOutdated: boolean;
  /** 测试中改流量 / 停止的进度（shared/abtests/report.ts；别的时候 null） */
  running: AbRunningProgress | null;
  /** 测试结论（停止时可选记「未判出胜者」；推全 / 保留原版记谁胜出，record 是写进本体的背景记录） */
  conclusion: AbConclusion | null;
  /** 推全 / 保留原版 / 撤回推全的进度（shared/abtests/promote.ts；别的时候 null） */
  end: AbEndProgress | null;
  /** 推全写成的页面版本（推全写回之后才有） */
  promotedVersion: number | null;
  /** 撤回推全完成的时间（页面回到原版；测试不会重新开始） */
  undoneAt: number | null;
};

/** 对齐到新线上版本时的冲突块：both_changed 两边都改了 / removed_live 新线上版本里删了这块 / id_taken 新线上版本里已有同 id 的块 */
export type AbAlignConflict = { id: string; name: string; kind: "both_changed" | "removed_live" | "id_taken" };
/** POST /ab-tests/:id/align 的结果：有没决定的冲突时 aligned=false 且什么都没写 */
export type AbAlignResult = { aligned: boolean; conflicts: AbAlignConflict[]; baseVersion: number; rev: number };

export type AbVariantSource = { rev: number; source: string };

/** 「B 改了」的一个顶层区块（按 data-pt-id 对比）：modified 内容变了（moved 同时为 true 表示也挪了位置）/ added 版本 B 新增 / removed 版本 B 删掉 / moved 只挪了位置 */
export type AbChangedBlock = { id: string; name: string; change: "modified" | "added" | "removed" | "moved"; moved: boolean };
