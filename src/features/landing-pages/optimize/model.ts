// 落地页「优化」页签（#/landing-pages/:id/optimize）的纯函数：发布页顶部状态条上「这页正在优化」的小标签。不调接口、不碰 DOM。
import type { AbTestStatus } from "../../../../shared/abtests/schema.ts";
import { t } from "@/lib/i18n";

export type OptimizeBadge = { key: "abtest" | "onsite"; label: string };

/**
 * 发布页状态条上的小标签（点了去「优化」页签）：A/B 测试在跑（发布中 / 测试中 / 推全中）、站内触达有在投的（投放中 / 发布中 / 定时 / 更新中）。
 * 草稿、已结束的不算；都没有时是空数组（不显示）。
 */
export function optimizeBadges(i: { abStatus: AbTestStatus | null; onsiteLive: number }): OptimizeBadge[] {
  const out: OptimizeBadge[] = [];
  if (i.abStatus === "running") out.push({ key: "abtest", label: t("A/B 测试中") });
  else if (i.abStatus === "publishing") out.push({ key: "abtest", label: t("A/B 测试发布中") });
  else if (i.abStatus === "promoting") out.push({ key: "abtest", label: t("A/B 测试推全中") });
  if (i.onsiteLive > 0) out.push({ key: "onsite", label: t("站内触达 {n} 条在投", { n: i.onsiteLive }) });
  return out;
}
