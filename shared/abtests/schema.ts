/**
 * A/B 测试（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 19；设计 2026-11-22-ptengine-native-design.md §4）的状态机与设置 schema。
 * 服务端（server/abtests/*）与编辑器（src/features/abtests，Task 20）共用。
 *
 * - 状态：draft 草稿（版本 B 可改、设置可改，不影响访客）→ publishing 发布中 → running 测试中 → promoting 推全中 → promoted 已推全 / kept 保留原版并结束 / stopped 已停止。
 *   发布中途失败退回 draft（页面照常显示原版，草稿可重试）。每一步的阶段与错误记在行上（ab_tests.stage / error），转移一律条件写（WHERE status = 原状态）。
 * - 设置：名称（就是资产名，不在这里）与假设、流量（合计必须 100%）、目标、判胜条件、防闪烁。**没有受众**：A/B 测试面向全部访客
 *   （Ptengine 一侧受众固定写「全部访客」），按人群投放属于站内触达（第 5 期）。schema 是 strict 的：带 audience 之类多余的键一律 400。
 */
import { z } from "zod";

export const AB_TEST_STATUSES = ["draft", "publishing", "running", "promoting", "promoted", "kept", "stopped"] as const;
export type AbTestStatus = (typeof AB_TEST_STATUSES)[number];
/** 占着这一页的状态（同一页同时只允许一个，CP-11）：结束的（promoted / kept / stopped）不占 */
export const AB_TEST_ACTIVE: readonly AbTestStatus[] = ["draft", "publishing", "running", "promoting"];
/** 正在影响真实访客或正在对外写的状态：不能进回收站、不能彻底删除，页面也不能进回收站（先停止） */
export const AB_TEST_LIVE: readonly AbTestStatus[] = ["publishing", "running", "promoting"];
export const AB_TEST_ENDED: readonly AbTestStatus[] = ["promoted", "kept", "stopped"];

/** 合法的状态转移（服务端 transitionAbTest 只按这张表放行） */
export const AB_TEST_TRANSITIONS: Readonly<Record<AbTestStatus, readonly AbTestStatus[]>> = {
  draft: ["publishing"],
  // 发布成功 → running；中途失败退回 draft（不留半成品，草稿可重试）
  publishing: ["running", "draft"],
  // 推全走 promoting（写回修订 → 过渡 → 等生效 → 停记录 → 写结论，逐步可恢复）；保留原版 / 停止的后台步骤记在 stage 上
  running: ["promoting", "kept", "stopped"],
  // 推全写回 / 重新发布停在某一步、页面还是原版时可以放弃推全：回到测试中（Ptengine 里的测试一直在投放）
  promoting: ["promoted", "running"],
  promoted: [],
  kept: [],
  stopped: [],
};
export const canTransition = (from: AbTestStatus, to: AbTestStatus): boolean => AB_TEST_TRANSITIONS[from].includes(to);

/** 接口代际：建测试时按前提检查定下，写进行里，之后不变（设计 §4.7） */
export const AB_ENGAGE_VERSIONS = ["v5", "v4"] as const;
export type AbEngageVersion = (typeof AB_ENGAGE_VERSIONS)[number];

export const AB_DEFAULT_TRAFFIC = { control: 50, b: 50 } as const;
/** 判胜条件默认：每版至少 100 次达成、至少 7 天、胜率 ≥ 95%（设计 §4.2；判胜口径照 Ptengine 前端 winnerRule.ts，CP-12） */
export const AB_DEFAULT_WIN_RULE = { minConversions: 100, minDays: 7, minWinRate: 95 } as const;

/**
 * 转化目标：页面上的 Kumi 表单提交 / 指定 CTA（按 data-pt-id）点击（两者都映射为 ptengine.track 事件，Task 22，CP-8），
 * 或档案里已有的 Ptengine 转化目标（目标编号，同 shared/landing-pages/block-metrics.ts GOAL_ID_RE）。null = 还没选（发布前检查会拦）。
 */
// i18n-ignore：结构 · Ptengine 转化目标编号（uuid 或数字，与 block-metrics.ts GOAL_ID_RE 一致）与 data-pt-id 的写法
const goalId = z.string().regex(/^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{1,20})$/i);
// i18n-ignore：结构 · data-pt-id 的字符集（与语言无关）
const ptId = z.string().regex(/^[A-Za-z][\w-]{0,79}$/);
export const abGoalSchema = z.union([
  z.object({ kind: z.literal("form_submit") }).strict(),
  z.object({ kind: z.literal("cta_click"), ptId }).strict(),
  z.object({ kind: z.literal("ptengine_goal"), goalId }).strict(),
]);
export type AbGoal = z.infer<typeof abGoalSchema>;

export const abTrafficSchema = z.object({ control: z.number().int().min(1).max(99), b: z.number().int().min(1).max(99) }).strict();
export type AbTraffic = z.infer<typeof abTrafficSchema>;

export const abWinRuleSchema = z
  .object({
    // 下限 30：Ptengine 判胜固定要求每版至少 30 个达成（shared/abtests/winrule.ts AB_MIN_GOAL_UU），设得更低也判不出
    minConversions: z.number().int().min(30).max(1_000_000),
    // 天数与胜率门槛就是 Ptengine 记录上的 calculateDays / calculateConfidence（4.0 发布时写过去，两边判胜同一口径）：Ptengine 存整数（tinyint，百分数）
    minDays: z.number().int().min(1).max(365),
    minWinRate: z.number().int().min(50).max(99),
  })
  .strict();
export type AbWinRule = z.infer<typeof abWinRuleSchema>;

/** 整份设置（库里 ab_tests.settings 存的就是它）。没有受众字段 */
export const abTestSettingsSchema = z
  .object({
    hypothesis: z.string().max(2000),
    traffic: abTrafficSchema,
    goal: abGoalSchema.nullable(),
    winRule: abWinRuleSchema,
    antiFlicker: z.boolean(),
  })
  .strict();
export type AbTestSettings = z.infer<typeof abTestSettingsSchema>;

/** 改设置（PATCH）：每一项都可选，给了就整项替换；同样 strict */
export const abTestSettingsPatchSchema = abTestSettingsSchema.partial().strict();
export type AbTestSettingsPatch = z.infer<typeof abTestSettingsPatchSchema>;

/** 流量合计必须是 100%：不对时返回问题说明（界面与服务端同一个判断，Task 20 的滑杆也用它） */
export function trafficProblem(t: AbTraffic): "sum" | null {
  return t.control + t.b === 100 ? null : "sum";
}

export function defaultAbSettings(goal: AbGoal | null): AbTestSettings {
  return { hypothesis: "", traffic: { ...AB_DEFAULT_TRAFFIC }, goal, winRule: { ...AB_DEFAULT_WIN_RULE }, antiFlicker: true };
}

/**
 * 5.0（新版）测试的胜率门槛与天数由 Ptengine 固定：5.0 记录也走 createEngageV4 建，库里写死默认值
 * （backend engagev4.service.ts DEFAULT_CALCULATE_CONFIDENCE = 95 / DEFAULT_CALCULATE_DAYS = 7；experience winnerRule.ts DEFAULT_WIN_CONFIDENCE / DEFAULT_WIN_MIN_DAYS），
 * update_experience 没有改它们的入口。Kumi 对 v5 测试按同一口径判（面板、本体、提醒），设置里这两项只读；「每版至少达成」照常可设（Kumi 判胜取它与 30 的严者）。
 * Ptengine 开放写入后再放开（docs/LAUNCH-CHECKLIST.md CP-12）。
 */
export const AB_V5_FIXED_WIN = { minWinRate: 95, minDays: 7 } as const;

/** 这个测试实际用的判胜条件：v5 的胜率门槛与天数换成 Ptengine 固定的 */
export function effectiveWinRule(rule: AbWinRule, engageVersion: string | null | undefined): AbWinRule {
  return engageVersion === "v5" ? { ...rule, ...AB_V5_FIXED_WIN } : rule;
}

/** v5 测试要改胜率门槛或天数（与固定值不同）时返回 true（服务端拒：abtest_v5_win_rule_fixed） */
export function v5WinRuleChanged(rule: AbWinRule, engageVersion: string | null | undefined): boolean {
  return engageVersion === "v5" && (rule.minWinRate !== AB_V5_FIXED_WIN.minWinRate || rule.minDays !== AB_V5_FIXED_WIN.minDays);
}

/** 判胜条件逐项读：哪一项不合法只把那一项退回默认，人设的其余几项（天数、胜率门槛）留着 */
function winRuleOf(raw: unknown, d: AbWinRule): AbWinRule {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const shape = abWinRuleSchema.shape;
  const one = <K extends keyof AbWinRule>(k: K): AbWinRule[K] => {
    const x = shape[k].safeParse(r[k]);
    return x.success ? (x.data as AbWinRule[K]) : d[k];
  };
  return { minConversions: one("minConversions"), minDays: one("minDays"), minWinRate: one("minWinRate") };
}

/** 库里的设置读出来：坏数据按默认补齐（不让一行坏数据拖垮列表）；多余的键丢掉 */
export function settingsOfRow(raw: string | null | undefined, engageVersion?: string | null): AbTestSettings {
  const s = settingsOfRaw(raw);
  return engageVersion === "v5" ? { ...s, winRule: effectiveWinRule(s.winRule, "v5") } : s;
}

function settingsOfRaw(raw: string | null | undefined): AbTestSettings {
  let v: unknown = null;
  try {
    v = JSON.parse(raw || "null");
  } catch {
    v = null;
  }
  const base = defaultAbSettings(null);
  if (!v || typeof v !== "object") return base;
  const o = v as Record<string, unknown>;
  const pick = <T>(s: z.ZodType<T>, x: unknown, d: T): T => {
    const r = s.safeParse(x);
    return r.success ? r.data : d;
  };
  return {
    hypothesis: pick(z.string().max(2000), o.hypothesis, base.hypothesis),
    traffic: pick(abTrafficSchema, o.traffic, base.traffic),
    goal: pick(abGoalSchema.nullable(), o.goal, null),
    winRule: winRuleOf(o.winRule, base.winRule),
    antiFlicker: pick(z.boolean(), o.antiFlicker, true),
  };
}
