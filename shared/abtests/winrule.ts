/**
 * A/B 测试的严格判胜口径（计划 2026-11-22-ptengine-native Task 23；检查点 CP-12；设计 §4.3）。服务端（server/abtests/report.ts、ontology.ts）与界面共用，纯函数。
 *
 * 照 Ptengine 前端 experience/src/views/experience/report/abtest/utils/winnerRule.ts（judgeWinner，origin/develop 35292a5），它逐条对齐老后端
 * engagev4-report.service.ts calculateBestVersion（backend origin/develop f06a8bb16 :1373-1412）：
 *   - 曝光人数为 0 的版本不参与；有效版本少于 2 个不判；
 *   - 样本不够（有版本曝光 / 达成不到门槛）直接「样本不足」，不找候选、不说谁领先；
 *   - 候选 = 参与版本里胜率最高的一个（并列取靠前的：对照组在前；胜率缺的版本跳过）；
 *   - 判出胜者 = 候选胜率 ≥ 设定的胜率门槛
 *              且 每个版本曝光人数 ≥ 100（AB_MIN_VISITORS：Ptengine 胜率列的样本门槛 PROB_MIN_SAMPLE，metrics.ts:245）
 *              且 每个版本达成人数 ≥ max(30, 设定的「每版至少达成」)（Ptengine 固定 30：AB_TEST_LEAST_CONVERSION_THRESHOLD / WIN_MIN_GOAL_UU；
 *                Kumi 的设置下限就是 30，默认 100——两者取严的）
 *              且 测试天数（首尾两天都算，档案时区）≥ 设定的天数。比较全部用 >=。
 * 数字都算在原始报告上（Ptengine 的曝光 UU、目标达成 UU）：达成率 = 达成 ÷ 曝光，提升 = 版本 B 达成率 ÷ 原版达成率 − 1（两代同一个算法，Ptengine 自己界面里的数以它为准）；
 * 胜率取 Ptengine 算的（贝叶斯，probabilityToBeBest / bestRate，0–1）。
 * 估计还需几天：按到今天为止每天的平均曝光、达成速度推还差多少天够样本，和还差几天够天数取大的；胜率能不能到门槛估不出（取决于两个版本真实差多少），单独说明。
 */
export const AB_MIN_VISITORS = 100;
export const AB_MIN_GOAL_UU = 30;

export type AbVariantKey = "control" | "b";

/** 报告里的一个版本（原始数，率与提升由 judgeAbTest 算） */
export type AbReportRow = {
  key: AbVariantKey;
  /** Ptengine 里的版本编号（对照组 / 版本 B） */
  versionId: string;
  /** 曝光人数（UU） */
  visitors: number;
  /** 达成人数（目标达成 UU） */
  conversions: number;
  /** Ptengine 算的胜率（0–1）；任一版本曝光不到 100 时 Ptengine 不算（null） */
  winRate: number | null;
};

export type AbWinRuleInput = { minConversions: number; minDays: number; minWinRate: number };

/** 判胜条件的一项：current = 现在的（曝光 / 达成取两个版本里少的那个；胜率取领先版本的，%） */
export type AbCondition =
  | { kind: "days"; current: number; target: number; met: boolean }
  | { kind: "visitors"; current: number; target: number; met: boolean }
  | { kind: "conversions"; current: number; target: number; met: boolean }
  | { kind: "win_rate"; current: number | null; target: number; met: boolean };

/** 一个版本的数：达成率（0–1）、提升（版本 B 对原版，比例）——样本不足时仍照算，界面按 enough 决定显示数还是「—」 */
export type AbVersionResult = AbReportRow & {
  rate: number | null;
  uplift: number | null;
  /** 这个版本离样本门槛还差多少（0 = 够了） */
  visitorsShort: number;
  conversionsShort: number;
};

export type AbJudgement = {
  /** insufficient 样本不够（有版本曝光 / 达成不到门槛，或有效版本不到 2 个）；pending 样本够了、天数或胜率还没到；winner 判出胜者 */
  status: "insufficient" | "pending" | "winner";
  versions: AbVersionResult[];
  /** 判出的胜者（winner 时）或现在领先的（pending 时胜率唯一最高且 > 0）；没有为 null */
  leader: AbVariantKey | null;
  winner: AbVariantKey | null;
  conditions: AbCondition[];
  days: number;
  /** 胜率要样本够才有（Ptengine 的门槛）：没有时界面写「—」 */
  winRateAvailable: boolean;
  /** 估计还要几天够样本与天数（0 = 这两项都够了）；估不出（还没有一个达成、还没有天数）为 null */
  estimateDays: number | null;
  /** 样本与天数都够了只差胜率：胜率要看两个版本真实差多少，估不出天数 */
  onlyWinRateLeft: boolean;
};

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** 每个版本至少要多少达成（Ptengine 的 30 与设置取严的） */
export const conversionsTarget = (rule: Pick<AbWinRuleInput, "minConversions">): number => Math.max(AB_MIN_GOAL_UU, Math.floor(rule.minConversions));

/** 测试天数（首尾两天都算）：起止都是 YYYY-MM-DD（档案时区）；解析不了为 0 */
export function testDays(start: string, end: string): number {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.round((b - a) / 86_400_000) + 1;
}

export function judgeAbTest(input: { rows: readonly AbReportRow[]; rule: AbWinRuleInput; days: number }): AbJudgement {
  const { rule, days } = input;
  // 对照组在前（Ptengine makeBaseLine：有效对照组排第一）；并列时取靠前的
  const rows = [...input.rows].sort((a, b) => (a.key === b.key ? 0 : a.key === "control" ? -1 : 1));
  const needConv = conversionsTarget(rule);
  const control = rows.find((r) => r.key === "control");
  const rateOf = (r: AbReportRow) => (r.visitors > 0 ? r.conversions / r.visitors : null);
  const cRate = control ? rateOf(control) : null;
  const versions: AbVersionResult[] = rows.map((r) => {
    const rate = rateOf(r);
    const uplift = r.key === "control" || rate === null || cRate === null || cRate === 0 ? null : rate / cRate - 1;
    return { ...r, rate, uplift, visitorsShort: Math.max(0, AB_MIN_VISITORS - r.visitors), conversionsShort: Math.max(0, needConv - r.conversions) };
  });
  const valid = versions.filter((v) => v.visitors > 0);
  const scope = valid.length >= 2 ? valid : versions;
  const minVisitors = scope.length ? Math.min(...scope.map((v) => v.visitors)) : 0;
  const minConv = scope.length ? Math.min(...scope.map((v) => v.conversions)) : 0;
  const sampleMet = valid.length >= 2 && scope.every((v) => v.visitorsShort === 0 && v.conversionsShort === 0);
  const winRateAvailable = valid.length >= 2 && minVisitors >= AB_MIN_VISITORS && valid.some((v) => finite(v.winRate));
  // 候选只在样本够了之后才找（Ptengine judgeWinner：样本不够直接 insufficient、没有候选）：胜率最高，并列取靠前的（同老后端 findMaxBy 的 prev >= curr）；
  // 胜率缺的版本跳过
  let best: AbVersionResult | null = null;
  let tied = false;
  if (sampleMet)
    for (const v of valid) {
      if (!finite(v.winRate)) continue;
      if (!best || v.winRate > best.winRate!) {
        best = v;
        tied = false;
      } else if (v.winRate === best.winRate) tied = true;
    }
  const bestRate = best?.winRate ?? null;
  const daysMet = days >= rule.minDays;
  const rateMet = bestRate !== null && bestRate >= rule.minWinRate / 100;
  const status: AbJudgement["status"] = !sampleMet ? "insufficient" : rateMet && daysMet ? "winner" : "pending";
  const leader = best && (status === "winner" || (!tied && best.winRate! > 0)) ? best.key : null;
  const conditions: AbCondition[] = [
    { kind: "days", current: days, target: rule.minDays, met: daysMet },
    { kind: "visitors", current: minVisitors, target: AB_MIN_VISITORS, met: valid.length >= 2 && minVisitors >= AB_MIN_VISITORS },
    { kind: "conversions", current: minConv, target: needConv, met: valid.length >= 2 && minConv >= needConv },
    { kind: "win_rate", current: bestRate === null ? null : Math.round(bestRate * 1000) / 10, target: rule.minWinRate, met: rateMet },
  ];
  // 估计：每个版本按到今天为止每天的平均速度，还差多少天够曝光、够达成；和还差几天够天数取大的
  let sampleDays: number | null = 0;
  for (const v of versions) {
    for (const [short, got] of [
      [v.visitorsShort, v.visitors],
      [v.conversionsShort, v.conversions],
    ] as const) {
      if (short <= 0) continue;
      if (days <= 0 || got <= 0) {
        sampleDays = null;
        break;
      }
      const need = Math.ceil(short / (got / days));
      if (sampleDays !== null) sampleDays = Math.max(sampleDays, need);
    }
    if (sampleDays === null) break;
  }
  const estimateDays = sampleDays === null ? null : Math.max(sampleDays, Math.max(0, rule.minDays - days));
  return {
    status,
    versions,
    leader,
    winner: status === "winner" ? leader : null,
    conditions,
    days,
    winRateAvailable,
    estimateDays,
    onlyWinRateLeft: sampleMet && daysMet && !rateMet,
  };
}
