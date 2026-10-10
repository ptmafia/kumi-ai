/**
 * 会话卡片「来源：」点开的只读口径（计划 M1-12 第 4 项）：按卡片上标的口径版本显示当时的定义。
 * - 卡片的口径版本和当前一样：用当前已发布的定义；
 * - 不一样：按卡片记下的本体版本（ontologyV；旧卡片没有时取「这个指标还是那个版本」的最近一次发布）从版本历史取当时的定义，
 *   并提示「当前已是 vN」，给「查看当前口径」；
 * - 取不到（版本被清理、没有权限、找不到对应发布）：退回当前版本并注明。
 * 加载函数可注入，便于测试。
 */
import { t } from "@/lib/i18n";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import { metricDefOf } from "./metricsModel";
import type { OntologyDetail, VersionEntry } from "./types";

export type CardMetricTarget = { ontology: string; name: string; version: number; ontologyV?: number };
export type CardMetricDeps = {
  loadDetail: (ref: string) => Promise<OntologyDetail>;
  /** 场景页要共享核心的已发布定义（复用的核心指标、类型标题） */
  loadCore?: () => Promise<OntologyDef | null>;
  loadVersions: (ref: string) => Promise<VersionEntry[]>;
  /** 取某个已发布版本的整份定义 */
  loadVersionDef: (v: number, ref: string) => Promise<OntologyDef>;
};
export type CardMetricMode = "current" | "card" | "fallback";
export type CardMetric = {
  detail: OntologyDetail;
  core: OntologyDef | null;
  /** 当前已发布（没发布过是草稿）的定义 */
  currentDef: OntologyDef;
  /** 要显示的定义：mode = card 时是卡片当时的，否则同 currentDef */
  def: OntologyDef;
  mode: CardMetricMode;
  cardVersion: number;
  /** 当前的口径版本（指标不在了时是 null） */
  currentVersion: number | null;
  /** 取到的历史本体版本 */
  ontologyV?: number;
};

/** 指标的口径版本还是 version 的那次发布：卡片记了本体版本且对得上就用它，否则取最近的一次 */
export function versionForCard(versions: VersionEntry[], name: string, version: number, ontologyV?: number): number | null {
  if (ontologyV && versions.some((x) => x.v === ontologyV)) return ontologyV;
  const hit = [...versions].sort((a, b) => b.v - a.v).find((x) => x.metricVersions?.[name] === version);
  return hit?.v ?? null;
}

export async function loadCardMetric(target: CardMetricTarget, deps: CardMetricDeps): Promise<CardMetric> {
  const detail = await deps.loadDetail(target.ontology);
  const ref = detail.data.layer === "core" ? "core" : detail.id;
  const core = detail.data.layer === "core" || !deps.loadCore ? null : await deps.loadCore().catch(() => null);
  const currentDef = detail.data.published ?? detail.data.draft;
  const now = metricDefOf(currentDef, core, target.name);
  const currentVersion = now ? (now.def.version ?? 1) : null;
  const base = { detail, core, currentDef, cardVersion: target.version, currentVersion };
  if (currentVersion === target.version) return { ...base, def: currentDef, mode: "current" };
  try {
    const versions = await deps.loadVersions(ref);
    const v = versionForCard(versions, target.name, target.version, target.ontologyV);
    if (v === null) return { ...base, def: currentDef, mode: "fallback" };
    const def = await deps.loadVersionDef(v, ref);
    if (!metricDefOf(def, core, target.name)) return { ...base, def: currentDef, mode: "fallback" };
    return { ...base, def, mode: "card", ontologyV: v };
  } catch {
    return { ...base, def: currentDef, mode: "fallback" };
  }
}

/** 抽屉顶上的一句话（版本没变时没有） */
export function cardMetricNote(m: Pick<CardMetric, "mode" | "cardVersion" | "currentVersion">): string | null {
  if (m.mode === "current") return null;
  if (m.mode === "card") return m.currentVersion === null ? t("这是卡片计算时的口径 v{v}。这个指标现在已经不在本体里了。", { v: m.cardVersion }) : t("这是卡片计算时的口径 v{v}。当前已是 v{now}。", { v: m.cardVersion, now: m.currentVersion });
  return m.currentVersion === null ? t("取不到卡片计算时的口径 v{v}。", { v: m.cardVersion }) : t("取不到卡片计算时的口径 v{v}，下面是当前的 v{now}。", { v: m.cardVersion, now: m.currentVersion });
}
