/**
 * 指标的认证（T 可信与可控，设计 docs/superpowers/specs/2026-10-25-t-design.md §1）：谁、何时把这个口径定为团队口径。
 * - certificationOf：指标自己的认证（发布时记，shared/ontology/version.ts certifyMetrics）；公共本体指标没有时，
 *   默认口径已确认（defaultBasis.state = confirmed）就按确认人与确认时间；还是默认口径时没有（卡片写「默认口径」）。
 * - certificationView：认证人换成显示名给界面；系统身份不写人；已经不在工作空间的不露 id（left）。
 * 只给界面（compute_metric 的 details），不进给模型的结果。
 */
import type { Context } from "../store";
import type { OntologyRuntime } from "./runtime.ts";
import { memberNames } from "./owners.ts";

export type Certification = { by: string; at: number };
export type CertificationView = { by: string | null; left?: true; at: number; /** 认证人的 id（界面上是自己时写「你」） */ id?: string };

export function certificationOf(rt: OntologyRuntime, metricName: string): Certification | null {
  // 用草稿算（变更前后对比、评估）：草稿里的认证不算数
  if (rt.draft) return null;
  const m = rt.metrics.get(metricName);
  if (!m) return null;
  // by 为空串 = 自动应用改过、没人认证（不退回成默认口径的确认人）
  if (m.def.certified) return m.def.certified.by && typeof m.def.certified.at === "number" ? { by: m.def.certified.by, at: m.def.certified.at } : null;
  const basis = rt.settings?.defaultBasis;
  if (m.scope === "core" && rt.core && basis?.state === "confirmed" && basis.confirmedAt) return { by: basis.confirmedBy || "system", at: basis.confirmedAt };
  return null;
}

export async function certificationView(ctx: Context, c: Certification): Promise<CertificationView> {
  if (!c.by || c.by === "system") return { by: null, at: c.at };
  const n = (await memberNames(ctx, [c.by])).get(c.by);
  if (!n || n.left) return { by: null, left: true, at: c.at };
  return { by: n.name, at: c.at, id: c.by };
}
