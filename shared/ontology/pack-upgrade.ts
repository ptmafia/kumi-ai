// 数据包升级进了草稿、还没处理时的说明（server/ontology/default-core.ts upgradePlatformPack 记在设置 packs[platform].upgrade）。
// 本体页「待处理」顶上一行、「等你处理」那一条都按它写。纯函数、前后端共用。
import { sourcePlatform } from "./standard-actions.ts";
import type { OntologyDef, OntologySettings, Platform } from "./types.ts";

export type PackUpgradeNotice = { platform: Platform; from: string; to: string; changes: number };

/**
 * 数据包里的 Kumi 原生类型（origin native，没有来源、也就没有来源上的 pack 标记）：升级只带来这些类型时也要认出来。
 * 与 server/ontology/packs/ptengine.ts 的 AB_TEST_TYPE / AB_VARIANT_TYPE / AB_DAILY_TYPE / AUDIENCE_TYPE / ONSITE_TYPE / ONSITE_DAILY_TYPE 一致（tests/ontology-packs.test.ts 核对）
 */
export const PACK_NATIVE_TYPES: Partial<Record<Platform, readonly string[]>> = { ptengine: ["ab_test", "ab_test_variant", "ab_test_daily", "audience_segment", "onsite_message", "onsite_daily"] };

/** 草稿里还有这次升级带来的东西（某个来源是新版本、已发布里不是）时给说明；发布了、被拒掉了就没有 */
export function packUpgradeNotices(d: { settings?: OntologySettings | null; draft?: OntologyDef | null; published?: OntologyDef | null }): PackUpgradeNotice[] {
  const out: PackUpgradeNotice[] = [];
  for (const [platform, rec] of Object.entries(d.settings?.packs ?? {}) as [Platform, NonNullable<OntologySettings["packs"]>[Platform]][]) {
    const u = rec?.upgrade;
    if (!u || u.to !== rec?.version) continue;
    const pubVersion = new Map((d.published?.types ?? []).flatMap((t) => (t.sources ?? []).map((s) => [`${t.name}/${s.id}`, s.pack?.version ?? ""] as const)));
    const native = new Set(PACK_NATIVE_TYPES[platform] ?? []);
    const pubNames = new Set((d.published?.types ?? []).filter((t) => !t.retired).map((t) => t.name));
    const pending = (d.draft?.types ?? []).some(
      (t) => !t.retired && ((t.sources ?? []).some((s) => sourcePlatform(s) === platform && s.pack?.version === u.to && pubVersion.get(`${t.name}/${s.id}`) !== u.to) || (native.has(t.name) && t.origin === "native" && !pubNames.has(t.name))),
    );
    if (pending) out.push({ platform, from: u.from, to: u.to, changes: u.changes });
  }
  return out;
}
