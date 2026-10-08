// 评估集回归的逐条对比（K-18）：用例记着加入评估集时那次评估的分数（基线），重跑后与基线、与上一次逐条比较。
// 服务端算好放进评估任务详情，前端与 API（接 CI）看到的是同一份结论。

/** 加入评估集时记下的原始分数：只留打出了分数的指标 */
export type CaseBaseline = { at: number; passed: boolean | null; evalRunId?: string; scores: { id: string; key: string; name: string; score: number }[] };
export type CompareTone = "improved" | "regressed" | "unchanged";
export type ScoreCompare = { before: number; after: number; tone: CompareTone; metrics: string[] };
export type ToneTally = { improved: number; regressed: number; unchanged: number; n: number };

type ScoreLike = { id: string; key?: string; name?: string; score?: number; skipped?: unknown; error?: unknown };

/** 差在这个范围内算持平（评判模型本身有波动） */
export const COMPARE_EPSILON = 0.05;

const scored = (list: ScoreLike[]) => list.filter((m): m is ScoreLike & { score: number } => typeof m.score === "number" && !m.skipped && !m.error);
const avg = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 1e4) / 1e4;

/**
 * 一条用例前后两次的代表分：两边都打了分的指标（按指标 id）求平均；没有共同指标时各取自己的平均
 * （例如原记录评的是任务完成度，回归评的是正确性）。任一边没有分数时返回 null。
 */
export function compareScores(before: ScoreLike[], after: ScoreLike[]): ScoreCompare | null {
  const b = scored(before);
  const a = scored(after);
  if (!b.length || !a.length) return null;
  const common = b.map((m) => m.id).filter((id) => a.some((x) => x.id === id));
  const pick = (list: typeof b) => (common.length ? list.filter((m) => common.includes(m.id)) : list).map((m) => m.score);
  const x = avg(pick(b));
  const y = avg(pick(a));
  const d = y - x;
  return { before: x, after: y, tone: d > COMPARE_EPSILON ? "improved" : d < -COMPARE_EPSILON ? "regressed" : "unchanged", metrics: common };
}

export function tallyTones(tones: (CompareTone | null | undefined)[]): ToneTally {
  const out: ToneTally = { improved: 0, regressed: 0, unchanged: 0, n: 0 };
  for (const t of tones) {
    if (!t) continue;
    out[t]++;
    out.n++;
  }
  return out;
}

/** 从一条评估结果取基线；一个分数都没有时不记 */
export function baselineOf(r: { scores: ScoreLike[]; passed: boolean | null; at: number; evalRunId?: string }): CaseBaseline | undefined {
  const scores = scored(r.scores).map((m) => ({ id: m.id, key: m.key ?? m.id, name: m.name ?? m.id, score: m.score }));
  if (!scores.length) return undefined;
  return { at: r.at, passed: r.passed, ...(r.evalRunId ? { evalRunId: r.evalRunId } : {}), scores };
}
