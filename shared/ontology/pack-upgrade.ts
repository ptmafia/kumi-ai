// 数据包升级进了草稿、还没处理时的说明（server/ontology/default-core.ts upgradePlatformPack 记在设置 packs[platform].upgrade）。
// 本体页「待处理」顶上一行、「等你处理」那一条都按它写。纯函数、前后端共用。
import { sourcePlatform } from "./standard-actions.ts";
import type { OntologyDef, OntologySettings, Platform } from "./types.ts";

export type PackUpgradeNotice = { platform: Platform; from: string; to: string; changes: number };

/** 草稿里还有这次升级带来的东西（某个来源是新版本、已发布里不是）时给说明；发布了、被拒掉了就没有 */
export function packUpgradeNotices(d: { settings?: OntologySettings | null; draft?: OntologyDef | null; published?: OntologyDef | null }): PackUpgradeNotice[] {
  const out: PackUpgradeNotice[] = [];
  for (const [platform, rec] of Object.entries(d.settings?.packs ?? {}) as [Platform, NonNullable<OntologySettings["packs"]>[Platform]][]) {
    const u = rec?.upgrade;
    if (!u || u.to !== rec?.version) continue;
    const pubVersion = new Map((d.published?.types ?? []).flatMap((t) => (t.sources ?? []).map((s) => [`${t.name}/${s.id}`, s.pack?.version ?? ""] as const)));
    const pending = (d.draft?.types ?? []).some((t) => !t.retired && (t.sources ?? []).some((s) => sourcePlatform(s) === platform && s.pack?.version === u.to && pubVersion.get(`${t.name}/${s.id}`) !== u.to));
    if (pending) out.push({ platform, from: u.from, to: u.to, changes: u.changes });
  }
  return out;
}
