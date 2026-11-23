// A/B 测试进行中面板的纯函数（计划 2026-11-22-ptengine-native Task 23；设计 §4.3）：每个版本的数怎么写（样本不足时写「—」与还差多少）、
// 判胜条件逐项的进度、估计还需几天、结论与胜出的说法、区块成绩那一句。界面只叫「A/B 测试 / 测试」。不调接口、不碰 DOM。
import { t } from "@/lib/i18n";
import type { AbBlockExplain, AbConclusion } from "../../../shared/abtests/report.ts";
import { AB_MIN_VISITORS, type AbCondition, type AbJudgement, type AbVariantKey, type AbVersionResult } from "../../../shared/abtests/winrule.ts";

export const DASH = "—";
export const variantName = (k: AbVariantKey) => (k === "b" ? t("abtest-variant::版本 B") : t("abtest-variant::原版"));
/** 两个版本的叫法（落地页 A/B：原版 / 版本 B；站内触达的可选 A/B：不显示 / 显示 或 原版 / 版本 B，Task 32）——已经按界面语言翻好 */
export type VariantNames = { control: string; b: string };
export const defaultVariantNames = (): VariantNames => ({ control: variantName("control"), b: variantName("b") });

const int = (n: number) => n.toLocaleString();
/** 百分数（输入 0–1） */
export const pctText = (x: number | null | undefined, digits = 1) => (typeof x === "number" && Number.isFinite(x) ? `${(Math.round(x * 100 * 10 ** digits) / 10 ** digits).toFixed(digits).replace(/\.0+$/, "")}%` : DASH);
/** 提升：+12.3% / −4% / 0%（输入比例） */
export function upliftText(x: number | null | undefined): string {
  if (typeof x !== "number" || !Number.isFinite(x)) return DASH;
  const v = Math.round(x * 1000) / 10;
  if (v === 0) return "0%";
  return `${v > 0 ? "+" : "−"}${Math.abs(v).toFixed(1).replace(/\.0$/, "")}%`;
}

/** 一个版本一行的数：样本够了才写达成率、提升、胜率；不够时写「—」，旁边说还差多少 */
export type VersionCells = { visitors: string; conversions: string; rate: string; uplift: string; winRate: string; short: string | null };
export function versionCells(v: AbVersionResult, j: Pick<AbJudgement, "winRateAvailable" | "status">): VersionCells {
  const enough = v.visitorsShort === 0 && v.conversionsShort === 0;
  const parts: string[] = [];
  if (v.visitorsShort > 0) parts.push(t("还差 {n} 人看到", { n: int(v.visitorsShort) }));
  if (v.conversionsShort > 0) parts.push(t("还差 {n} 个达成", { n: int(v.conversionsShort) }));
  return {
    visitors: int(v.visitors),
    conversions: int(v.conversions),
    rate: v.visitors > 0 ? pctText(v.rate, 2) : DASH,
    uplift: v.key === "control" ? t("基准") : enough && j.status !== "insufficient" ? upliftText(v.uplift) : DASH,
    winRate: j.winRateAvailable ? pctText(v.winRate) : DASH,
    short: parts.length ? parts.join(t("、")) : null,
  };
}

/** 判胜条件一项：标题、现在 / 门槛、进度（0–1） */
export function conditionView(c: AbCondition): { key: AbCondition["kind"]; label: string; value: string; ratio: number; met: boolean } {
  const ratio = c.current === null ? 0 : Math.max(0, Math.min(1, c.target > 0 ? c.current / c.target : 1));
  switch (c.kind) {
    case "days":
      return { key: c.kind, label: t("测试天数"), value: t("{a} / {b} 天", { a: c.current, b: c.target }), ratio, met: c.met };
    case "visitors":
      return { key: c.kind, label: t("每个版本看到的人"), value: t("{a} / {b} 人", { a: int(c.current), b: int(c.target) }), ratio, met: c.met };
    case "conversions":
      return { key: c.kind, label: t("每个版本的达成"), value: t("{a} / {b} 个", { a: int(c.current), b: int(c.target) }), ratio, met: c.met };
    default:
      return { key: c.kind, label: t("胜率"), value: c.current === null ? t("{a} / {b}%", { a: DASH, b: c.target }) : t("{a}% / {b}%", { a: c.current, b: c.target }), ratio, met: c.met };
  }
}

/** 面板顶上那一句结论（names 给了按它称呼两个版本：站内触达的可选 A/B） */
export function verdictLine(j: AbJudgement, names?: VariantNames): { title: string; detail: string; tone: "ok" | "info" | "neutral" } {
  if (names) return namedVerdict(j, names);
  if (j.status === "winner" && j.winner) {
    const w = j.versions.find((v) => v.key === j.winner)!;
    const b = j.versions.find((v) => v.key === "b");
    return {
      title: j.winner === "b" ? t("版本 B 胜出") : t("原版胜出"),
      detail: j.winner === "b" ? t("胜率 {p}，达成率比原版 {u}。判胜条件全部满足。", { p: pctText(w.winRate), u: upliftText(b?.uplift) }) : t("原版的胜率 {p}，版本 B 的达成率 {u}。判胜条件全部满足。", { p: pctText(w.winRate), u: upliftText(b?.uplift) }),
      tone: "ok",
    };
  }
  if (j.status === "pending") {
    const p = pctText(j.versions.find((v) => v.key === j.leader)?.winRate);
    const lead = j.leader === "b" ? t("现在版本 B 领先（胜率 {p}），还不是结论。", { p }) : j.leader === "control" ? t("现在原版领先（胜率 {p}），还不是结论。", { p }) : t("两个版本现在差不多。");
    return { title: t("样本够了，还在等胜率或天数"), detail: lead, tone: "info" };
  }
  return { title: t("样本还不够，先别下结论"), detail: t("每个版本至少要 {n} 人看到、达成数也要够，Ptengine 才会算胜率。", { n: AB_MIN_VISITORS }), tone: "neutral" };
}

function namedVerdict(j: AbJudgement, n: VariantNames): { title: string; detail: string; tone: "ok" | "info" | "neutral" } {
  if (j.status === "winner" && j.winner) {
    const w = j.versions.find((v) => v.key === j.winner)!;
    const b = j.versions.find((v) => v.key === "b");
    return {
      title: t("「{name}」胜出", { name: n[j.winner] }),
      detail:
        j.winner === "b"
          ? t("胜率 {p}，「{b}」的达成率比「{control}」{u}。判胜条件全部满足。", { p: pctText(w.winRate), b: n.b, control: n.control, u: upliftText(b?.uplift) })
          : t("「{control}」的胜率 {p}，「{b}」的达成率 {u}。判胜条件全部满足。", { p: pctText(w.winRate), b: n.b, control: n.control, u: upliftText(b?.uplift) }),
      tone: "ok",
    };
  }
  if (j.status === "pending") {
    const leader = j.leader ? n[j.leader] : null;
    const p = pctText(j.versions.find((v) => v.key === j.leader)?.winRate);
    return { title: t("样本够了，还在等胜率或天数"), detail: leader ? t("现在「{name}」领先（胜率 {p}），还不是结论。", { name: leader, p }) : t("两个版本现在差不多。"), tone: "info" };
  }
  return { title: t("样本还不够，先别下结论"), detail: t("每个版本至少要 {n} 人看到、达成数也要够，Ptengine 才会算胜率。", { n: AB_MIN_VISITORS }), tone: "neutral" };
}

/** 估计还需几天那一行 */
export function estimateLine(j: AbJudgement): string | null {
  if (j.status === "winner") return null;
  if (j.onlyWinRateLeft) return t("样本和天数都够了，胜率还没到门槛：两个版本可能真的差不多，可以再等等，或停止测试。");
  if (j.estimateDays === null) return t("还没有达成，估不出要几天：先确认转化目标在页面上能被完成。");
  if (j.estimateDays === 0) return null;
  return t("按现在每天的人数，大约再过 {n} 天样本和天数都够；够了之后胜率到门槛才判出胜者。", { n: j.estimateDays });
}

/** 区块成绩那一句（「版本 B 的「首屏」流失率低 9 个百分点（手机）」）；没有时 null */
export function blockHeadline(b: AbBlockExplain | null): string | null {
  if (!b || b.state !== "ready" || !b.headline) return null;
  const device = b.device === "phone" ? t("手机") : "PC";
  const d = Math.abs(b.headline.delta);
  return b.headline.delta < 0
    ? t("版本 B 的「{name}」流失率低 {n} 个百分点（{device}）", { name: b.headline.name, n: d, device })
    : t("版本 B 的「{name}」流失率高 {n} 个百分点（{device}）", { name: b.headline.name, n: d, device });
}

/** 区块成绩不能给数时的说明 */
export function blockStateNote(b: AbBlockExplain | null): string | null {
  if (!b) return null;
  if (b.state === "no_variant_config") return t("版本 B 的区块数据还没接上：Kumi 写好版本 B 的区块配置后，这里按版本对比每一块的流失率。");
  if (b.state === "unavailable") return t("区块成绩这次没取到。");
  return null;
}

export function conclusionLabel(c: AbConclusion | null): string | null {
  if (!c) return null;
  return c.kind === "b_won" ? t("abtest-conclusion::版本 B 胜出") : c.kind === "control_won" ? t("abtest-conclusion::原版胜出") : t("abtest-conclusion::未判出胜者");
}
