/**
 * A/B 测试进行中的报告、判胜与动作（计划 2026-11-22-ptengine-native Task 23；设计 §4.3）的接口契约。服务端 server/abtests/report.ts、running.ts，
 * 界面 src/features/abtests/AbTestView.tsx（落地页「优化」页签的「A/B 测试」、A/B 测试资产详情、编辑器测试设置里是同一份视图）。
 *
 *   GET  /api/ab-tests/:id/report[?refresh=1]   → AbTestReport（对页面 view；报告只读 A/B 层：5.0 experience_abtest_report、4.0 A/B 分析，不读 experience_report；
 *                                                  缓存 10 分钟、跨节点失效；refresh 每个测试每分钟一次）
 *   GET  /api/ab-tests/:id/traffic-plan?b=N     → AbTrafficPlan（改流量的确认卡；编辑者以上 + 页面 edit + 档案 edit）
 *   POST /api/ab-tests/:id/traffic { b, fingerprint }  → AbTestView（人确认后开始：后台 lp_abtest_publish action traffic，保存 → 重新发布，可恢复）
 *   GET  /api/ab-tests/:id/stop-plan            → AbStopPlan（停止的确认卡）
 *   POST /api/ab-tests/:id/stop { fingerprint, conclusion }  → AbTestView（停投放 → 页面恢复只有原版重新部署 → 记结论（可选「未判出胜者」），可恢复）
 *   POST /api/ab-tests/:id/running/retry        → AbTestView（改流量 / 停止停在某一步失败：从那一步接着做）
 * 界面只叫「A/B 测试 / 测试」。
 */
import { msg } from "../i18n/index.ts";
import type { AbJudgement, AbVariantKey } from "./winrule.ts";
import type { AbWinRule } from "./schema.ts";

/** 改流量：保存新比例 → 重新发布让它生效（Ptengine 改流量只保存，运行中的要再发布一次） */
export const AB_TRAFFIC_STAGES = ["traffic_save", "traffic_publish"] as const;
export type AbTrafficStage = (typeof AB_TRAFFIC_STAGES)[number];
/** 停止：停掉 Ptengine 里的投放 → 页面恢复只有原版（单版编译重新部署） */
export const AB_STOP_STAGES = ["stop_pause", "stop_redeploy"] as const;
export type AbStopStage = (typeof AB_STOP_STAGES)[number];

export const AB_RUNNING_STAGE_LABEL: Record<AbTrafficStage | AbStopStage, string> = {
  traffic_save: msg("abtest-stage::在 Ptengine 保存新比例"),
  traffic_publish: msg("abtest-stage::让新比例生效"),
  stop_pause: msg("abtest-stage::停掉 Ptengine 里的投放"),
  stop_redeploy: msg("abtest-stage::页面恢复成只有原版"),
};

/**
 * 测试结论：kind 是数据给的结果（b_won 版本 B 胜出 / control_won 原版胜出 / no_winner 未判出胜者）；怎么收尾的看测试状态（已推全 / 已保留原版 / 已停止）。
 * record：写进本体的背景记录（shared/abtests/promote.ts AbLearning：那一刻的数冻结在这里，find_context 按页面 / 商品 / 改了哪几块检索得到）。
 */
export type AbConclusion = { kind: "no_winner" | "b_won" | "control_won"; note: string | null; by: string; at: number; record?: import("./promote.ts").AbLearning | null };

/**
 * 区块成绩按版本切（第 2 期区块数据的解释层，page_block_metrics 带 experienceId + versionIds）：两个版本都有数的区块，流失率差几个百分点。
 * state：ready 有数；no_variant_config 版本 B 在 Ptengine 里还没有区块配置（区块配置写入的开关打开后由 Kumi 写，见 LAUNCH-CHECKLIST）；
 * not_tracked 页面的区块数据还没接上；unavailable 这次没取到。
 */
export type AbBlockRow = { blockId: string; name: string; control: { impressions: number; exitRate: number } | null; b: { impressions: number; exitRate: number } | null; exitDelta: number | null };
export type AbBlockExplain = {
  state: "ready" | "no_variant_config" | "not_tracked" | "unavailable";
  device: "pc" | "phone" | null;
  rows: AbBlockRow[];
  /** 差最大的那一块（样本够的）：「版本 B 的首屏流失率低 9 个点」 */
  headline: { blockId: string; name: string; delta: number } | null;
};

export type AbTestReport = {
  testId: string;
  /** not_started 还没发布 / 正在发布；ready 有报告；unavailable 这次没取到（problem 说原因，可重试）；reconnect 档案要重新连接 */
  state: "not_started" | "ready" | "unavailable" | "reconnect";
  problem: { code: string; message: string } | null;
  /** 报告的日期范围（档案时区，含两端）：发布那天到今天（结束了到结束那天） */
  range: { start: string; end: string; timeZone: string } | null;
  goal: { id: string; name: string | null } | null;
  rule: AbWinRule;
  traffic: { control: number; b: number };
  judgement: AbJudgement | null;
  blocks: AbBlockExplain | null;
  /** 在 Ptengine 打开报告（CP-16：4.0 记录都给；5.0 记录不给——新界面的 Experience 区按邮箱白名单放行，客户打开是 404）；不给为 null */
  openInPtengine: string | null;
  conclusion: AbConclusion | null;
  /** 「A/B 测试判出胜者」提醒规则（公共本体里那一条模板规则；还没建为 null）：面板上写「判出胜者时提醒你 · 管理提醒」 */
  reminder: { ruleId: string; ontologyId: string } | null;
  /** 测试期间原版发布过的新版本（版本 B 里没在测试的块跟着换了）：第几版、哪天（档案时区；取不到档案时按 UTC） */
  rebases: { version: number; day: string }[];
  /** 日成绩与判出胜者提醒还没接上本体时的原因与谁能处理；接上了为 null */
  ontology: AbOntologyNote | null;
  fetchedAt: number;
};

/**
 * 「A/B 测试」类型还没进已发布的公共本体（日成绩写不进去、判出胜者的提醒建不了）：
 * draft = Ptengine 数据包升级在公共本体草稿里等发布；missing = 草稿里也没有（升级被拒掉、或本体里还没有 Ptengine 数据包）。
 * publishers = 能发布公共本体的人（名字）；canPublish = 看的人自己能发布（给「去本体发布」）
 */
export type AbOntologyNote = { state: "draft" | "missing"; publishers: string[]; canPublish: boolean };

/** 改流量的确认卡（界面对话框与 Agent 的 forced 确认卡同一份） */
export type AbTrafficPlan = {
  testId: string;
  name: string;
  profile: { id: string; name: string };
  url: string | null;
  from: { control: number; b: number };
  to: { control: number; b: number };
  /** 不能改的原因（不是测试中、开关关着、档案要重新连接、对档案没有编辑权限……）：非空时不给确认 */
  blocking: { code: string; text: string }[];
  fingerprint: string;
};

/** 停止的确认卡 */
export type AbStopPlan = {
  testId: string;
  name: string;
  profile: { id: string; name: string };
  url: string | null;
  /** 现在的判胜结论（有胜者时卡上提醒：判出胜者了，Task 24 用推全 / 保留原版收尾更合适） */
  winner: AbVariantKey | null;
  days: number | null;
  blocking: { code: string; text: string }[];
  fingerprint: string;
  /** 会话里 Agent 的确认卡：这次停止会不会记结论「未判出胜者」（按工具参数，默认不记）；界面对话框里由勾选决定，不带这一项 */
  conclusion?: boolean;
};

/** 测试视图里改流量 / 停止的进度（与发布进度同一种写法：AbTestView.running） */
export type AbRunningProgress = {
  action: "traffic" | "stop";
  stage: AbTrafficStage | AbStopStage;
  done: (AbTrafficStage | AbStopStage)[];
  failed: { stage: AbTrafficStage | AbStopStage; code: string; message: string } | null;
  running: boolean;
  /** 改流量时：改成多少（版本 B 的百分比） */
  targetB: number | null;
};
