/**
 * A/B 测试收尾（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 24；设计 §4.4「收尾：三种结局，语义分清」、§4.5「结论回流」、§4.6 确认卡分级；检查点 CP-9、CP-11）的接口契约。
 * 服务端 server/abtests/promote.ts（编排）、server/abtests/learning.ts（结论 → 背景信息）；界面 src/features/abtests/PromoteCard.tsx、EndDialogs.tsx、AbTestView.tsx。
 *
 *   GET  /api/ab-tests/:id/promote-plan    → AbPromotePlan（推全版本 B 的确认卡：三件事——版本 B 写成页面的新修订并重新发布；Ptengine 里这个测试停止投放；结论写进本体）
 *   POST /api/ab-tests/:id/promote { fingerprint }  → AbTestView（人确认后开始：测试中 → 推全中，后台 lp_abtest_promote action promote，逐步可恢复）
 *   GET  /api/ab-tests/:id/keep-plan       → AbKeepPlan（保留原版并结束的确认卡：Ptengine 里停止投放；页面恢复只有原版；结论写进本体）
 *   POST /api/ab-tests/:id/keep { fingerprint }     → AbTestView（后台 action keep）
 *   POST /api/ab-tests/:id/end/retry       → AbTestView（推全 / 保留原版 / 撤回推全停在某一步失败：从那一步接着做）
 *   POST /api/ab-tests/:id/end/skip-wait | abandon | cancel-undo → AbTestView（失败时的其他出口，见 AbEndProgress.exits；都在界面上经确认）
 *   GET  /api/ab-tests/:id/undo-plan       → AbUndoPromotePlan（撤回推全的确认卡：页面写回原版并重新发布；测试不会重新开始）
 *   POST /api/ab-tests/:id/promote/undo { fingerprint } → AbTestView（后台 action undo）
 *   GET  /api/ab-tests/:id/delete-plan     → AbDeletePlan（删除测试的确认卡：不可逆；进行中的要先停止）
 *   POST /api/ab-tests/:id/delete { fingerprint }   → { deleted: true }（删掉 Ptengine 里的记录（经内部写门禁，只删草稿 / 已停止的）→ 彻底删除测试资产，
 *                                                   排清理版本 B 在 Ptengine 里的区块配置；结论（背景信息）随测试一起删除）
 *
 * 推全（lp_abtest_promote，键 = 测试 id；先记阶段再做、每步幂等、失败停在那一步等人重试；多节点由 scheduled_jobs 认领与接手）：
 *   promote_write       版本 B → 页面：存一个新版本（对照组的外壳 + 版本 B 的区块 = 访客在版本 B 看到的那一份），草稿写成同样的版本 B（一笔可撤回的修订，条件写）；
 *   promote_deploy      按单版发布这个新版本（成品带一次性的去重样式：同一 data-pt-id 的第二个块隐藏），记成线上版本（与「测试中发布原版新版本」在同一把页面行锁里串行）；
 *   promote_transition  过渡：stopOtherVersionTraffic（版本 B 100%），让还拿到旧成品的访客也看到版本 B；5.0 记录上 Ptengine 不支持时跳过（CP-9）；
 *   promote_settle      等新成品生效：回读线上 HTML 带这一版的标记，再等生效常量（默认 5 分钟，CP-11，ABTEST_PROMOTE_SETTLE_MS）；
 *   promote_pause       pauseEngageV4 停掉这条体验记录，回读状态是停止（SDK 不再下发它）；
 *   promote_record      结论写进本体（ab_tests.conclusion 的 record：按页面 / 企划 / 商品 / 改了哪几块写成背景记录，find_context 检索得到）→ 已推全。
 *   不用「停测」（关 A/B、只留版本 B 继续投放）：那会让 SDK 一直把版本 B 的改动叠在已经是版本 B 的页面上。
 * 保留原版并结束（action keep）：keep_pause（pauseEngageV4，回读停止）→ 已保留原版 → keep_redeploy（页面恢复单版编译，与没有测试时逐字节一致）→ keep_record。
 * 撤回推全（action undo，只在已推全、页面线上仍是推全那一版时）：undo_write（草稿写回原版，一笔修订）→ undo_deploy（重新发布原版那一版）。测试不会重新开始，结论留着。
 * 界面只叫「A/B 测试 / 测试」。
 */
import { msg } from "../i18n/index.ts";
import type { AbVariantKey } from "./winrule.ts";

export const AB_PROMOTE_STAGES = ["promote_write", "promote_deploy", "promote_transition", "promote_settle", "promote_pause", "promote_record"] as const;
export type AbPromoteStage = (typeof AB_PROMOTE_STAGES)[number];
export const AB_KEEP_STAGES = ["keep_pause", "keep_redeploy", "keep_record"] as const;
export type AbKeepStage = (typeof AB_KEEP_STAGES)[number];
export const AB_UNDO_STAGES = ["undo_write", "undo_deploy"] as const;
export type AbUndoStage = (typeof AB_UNDO_STAGES)[number];
export type AbEndStage = AbPromoteStage | AbKeepStage | AbUndoStage;
export type AbEndAction = "promote" | "keep" | "undo";

export const AB_END_STAGE_LABEL: Record<AbEndStage, string> = {
  promote_write: msg("abtest-stage::把版本 B 写成页面的新版本"),
  promote_deploy: msg("abtest-stage::按单个版本重新发布页面"),
  promote_transition: msg("abtest-stage::让所有访客都看到版本 B"),
  promote_settle: msg("abtest-stage::等新页面在各地生效"),
  promote_pause: msg("abtest-stage::停掉 Ptengine 里的测试"),
  promote_record: msg("abtest-stage::结论写进本体"),
  keep_pause: msg("abtest-stage::停掉 Ptengine 里的测试"),
  keep_redeploy: msg("abtest-stage::页面恢复成只有原版"),
  keep_record: msg("abtest-stage::结论写进本体"),
  undo_write: msg("abtest-stage::草稿写回原版"),
  undo_deploy: msg("abtest-stage::重新发布原版"),
};

export const endStagesOf = (a: AbEndAction): readonly AbEndStage[] => (a === "promote" ? AB_PROMOTE_STAGES : a === "keep" ? AB_KEEP_STAGES : AB_UNDO_STAGES);
export const endActionOf = (stage: unknown): AbEndAction | null =>
  (AB_PROMOTE_STAGES as readonly unknown[]).includes(stage) ? "promote" : (AB_KEEP_STAGES as readonly unknown[]).includes(stage) ? "keep" : (AB_UNDO_STAGES as readonly unknown[]).includes(stage) ? "undo" : null;

/** 推全 / 保留原版 / 撤回推全的进度（AbTestView.end；别的时候 null）。waitUntil：等新页面生效的那一步要等到什么时候（毫秒） */
export type AbEndProgress = {
  action: AbEndAction;
  stage: AbEndStage;
  done: AbEndStage[];
  failed: { stage: AbEndStage; code: string; message: string } | null;
  running: boolean;
  waitUntil: number | null;
  /**
   * 失败停下时除「重试」之外的出口（都要人确认）：skip_wait 回读一直看不到新页面时跳过等待、接着停掉 Ptengine 里的测试（POST …/end/skip-wait）；
   * abandon 推全写回 / 重新发布没做成、页面还是原版时放弃推全、回到测试中（POST …/end/abandon，草稿里刚写的版本 B 一并撤回）；
   * cancel_undo 撤回推全没做成时不撤了（POST …/end/cancel-undo，测试仍是已推全）
   */
  exits: ("skip_wait" | "abandon" | "cancel_undo")[];
};

/** 卡上的判胜数（现在的报告；取不到为 null）：胜出的是谁、胜率（胜出 / 领先版本的，0–1）、版本 B 相对原版的提升（0.12 = +12%）、测了几天 */
export type AbResultNumbers = { winner: AbVariantKey | null; leader: AbVariantKey | null; winRate: number | null; uplift: number | null; days: number | null };

/** 推全 / 保留原版确认卡共用的部分 */
type EndPlanBase = {
  testId: string;
  name: string;
  profile: { id: string; name: string };
  url: string | null;
  page: { id: string; name: string };
  result: AbResultNumbers;
  /** 结论会怎么写（按卡的界面语言写好的一句话，写进本体的就是它） */
  sentence: string;
  /** 不能做的原因：非空时不给确认 */
  blocking: { code: string; text: string }[];
  /** 提醒（还没判出胜者、原版草稿里有没发布的改动……） */
  warnings: string[];
  fingerprint: string;
};

/** 推全版本 B 的确认卡（界面对话框与 Agent 的 abtest_promote forced 确认卡同一份） */
export type AbPromotePlan = EndPlanBase & {
  /** 页面线上现在是第几版（对照组）；推全后多一个新版本 */
  fromVersion: number;
  /** 改了哪几块（人话：「「首屏」旧 → 新」） */
  summary: string[];
  /** 失败停在某一步后接着做时：从哪一步开始 */
  resumeFrom: AbPromoteStage | null;
};

/** 保留原版并结束的确认卡 */
export type AbKeepPlan = EndPlanBase & { resumeFrom: AbKeepStage | null };

/** 撤回推全的确认卡：页面从推全那一版（toVersion）回到原版（fromVersion） */
export type AbUndoPromotePlan = { testId: string; name: string; page: { id: string; name: string }; url: string | null; promotedVersion: number; originalVersion: number; blocking: { code: string; text: string }[]; fingerprint: string };

/** 删除测试的确认卡（不可逆）：remote = Ptengine 里还有这条记录、会一起删掉；live = 进行中，要先停止（blocking 里写着） */
export type AbDeletePlan = { testId: string; name: string; status: string; page: { id: string; name: string } | null; remote: boolean; conclusion: boolean; blocking: { code: string; text: string }[]; fingerprint: string };

/**
 * 写进本体的测试结论（ab_tests.conclusion 的 record；server/abtests/learning.ts 按它给 find_context 出背景条目）：
 * 结论那一刻的数冻结在这里，之后报告怎么变都不改它。sentence 是写的时候按发起人的界面语言写好的一句话。
 */
export type AbLearning = {
  sentence: string;
  action: "promoted" | "kept" | "stopped";
  page: { id: string; name: string };
  plan: { id: string; name: string } | null;
  /** 企划里引用的商品（企划素材「商品」槽的对象名） */
  products: string[];
  /** 改了哪几块（块名 = 企划段落名，页面从企划做成时） */
  blocks: string[];
  /** 改了什么（「「首屏」旧 → 新」） */
  changes: string[];
  hypothesis: string;
  goal: string | null;
  result: AbResultNumbers;
  /** 测试从哪天到哪天（档案时区 YYYY-MM-DD） */
  from: string | null;
  to: string | null;
};

/** 背景条目的类别名（find_context 的 types 里写它只查 A/B 测试结论） */
export const AB_LEARNING_TYPE = "abtest.conclusion";
