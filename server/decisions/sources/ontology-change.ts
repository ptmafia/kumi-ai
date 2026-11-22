/**
 * 「等你处理」· 本体里要人看的变化（有空再看）：本体页「待处理」里有东西、我能决定变更的本体。
 * 推荐交给 Kumi 整理（去本体页的「待处理」，那里有「让 Kumi 处理」）；理由 = 几项改动等人定、几项检查发现。
 */
import { msg } from "../../../shared/i18n/index.ts";
import { deferAction, dt, type DecisionItem } from "../../../shared/decisions.ts";
import { registerDecisionSource } from "../registry.ts";
import { packUpgradeNotices } from "../../../shared/ontology/pack-upgrade.ts";
import { platformLabel } from "../../../shared/ontology/labels.ts";

/** 最多看几个本体（控制每次打开的开销；只算待处理数，并行） */
const ONTOLOGIES_MAX = 50;

registerDecisionSource({
  kind: "ontology_change",
  async list(ctx, now) {
    if (ctx.role === "viewer" || ctx.role === "member") return [];
    const { listAssets } = await import("../../assets/repo.ts");
    const { pendingSummary } = await import("../../ontology/change-review.ts");
    const all = (await listAssets({ ...ctx, trusted: false, system: false }, { kinds: ["ontology"], withData: false })).slice(0, ONTOLOGIES_MAX);
    const sums = await Promise.all(all.map((a) => pendingSummary(ctx, a.id).then((v) => ({ a, v })).catch(() => null)));
    const out: DecisionItem[] = [];
    for (const x of sums) {
      if (!x) continue;
      const { a, v } = x;
      if (!v.canDecide || v.reviewing) continue;
      // 数据包升级进了草稿（只新增，等能发布的人发布）：草稿改动不算「要人看」的条目，单独说清楚这一批是哪来的
      // （default-core.ts upgradePlatformPack；本体页「待处理」顶上同一句）
      const notice = await (async () => {
        try {
          const { getOntology, ontologyData } = await import("../../ontology/defs.ts");
          const d = ontologyData(await getOntology(ctx, a.id));
          return d.layer === "core" ? (packUpgradeNotices(d)[0] ?? null) : null;
        } catch {
          return null;
        }
      })();
      if (v.pending <= 0 && !notice) continue;
      const findings = v.findings;
      const changes = Math.max(0, v.pending - findings);
      out.push({
        id: `ontology_change:${a.id}`,
        kind: "ontology_change",
        urgency: "later",
        title: notice
          ? dt(msg("decisions::「{name}」{platform} 数据包已升级，新增 {n} 项待确认"), { name: v.name, platform: platformLabel(notice.platform, notice.platform), n: notice.changes })
          : dt(msg("decisions::「{name}」有 {n} 项要人看"), { name: v.name, n: v.pending }),
        blocker: dt(msg("decisions::本体 · 待处理")),
        since: Number(a.updatedAt ?? now),
        score: 50,
        recommendation: notice
          ? { text: dt(msg("decisions::去本体确认")), reason: dt(msg("decisions::数据包新版本带来的类型和指标已放进草稿，已有的口径一项没改；发布后全团队按新的数据包取数")), actionId: "open" }
          : { text: dt(msg("decisions::交给 Kumi 整理")), reason: dt(msg("decisions::{changes} 项改动等人定、{findings} 项检查发现（数据源字段变了、叫法要定等）；Kumi 会整理成一张变更清单给你确认"), { changes, findings }), actionId: "open" },
        actions: [{ id: "open", label: dt(msg("decisions::去处理")), undo: "none", open: { name: "ontology", ontologyId: a.id, tab: "pending" } }, deferAction()],
        link: { name: "ontology", ontologyId: a.id, tab: "pending" },
      });
    }
    return out;
  },
  async decide() {
    throw new Error("only defer");
  },
});
