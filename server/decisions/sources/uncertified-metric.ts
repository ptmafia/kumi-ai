/**
 * 「等你处理」· 口径还没认证（有空再看）：公共本体还在用通行算法（默认口径）、没人认过，给能发布公共本体的人。
 * 推荐「认证为团队口径」；理由 = 最近 7 天有几个问题按这些口径回答过（本体用量记录 asked）+ 几个指标在用通行算法。撤回 = 撤回认证（发布过新版本后不能撤）。
 */
import { MoreThan } from "typeorm";
import { msg } from "../../../shared/i18n/index.ts";
import { deferAction, dt } from "../../../shared/decisions.ts";
import { repo } from "../../db/data-source.ts";
import { OntoGaps } from "../../db/entities.ts";
import { registerDecisionSource } from "../registry.ts";

const WEEK = 7 * 86_400_000;

registerDecisionSource({
  kind: "uncertified_metric",
  async list(ctx, now) {
    if (ctx.role === "viewer" || ctx.role === "member") return [];
    const { basisStatus } = await import("../../ontology/certification.ts");
    const s = await basisStatus(ctx);
    if (s.state !== "default" || !s.canConfirm) return [];
    const { getOntology } = await import("../../ontology/defs.ts");
    const core = await getOntology(ctx, "core", { need: "view" });
    const asked = await repo(OntoGaps).count({ where: { workspaceId: ctx.workspaceId, ontologyId: core.id, kind: "asked", lastSeenAt: MoreThan(now - WEEK) } });
    const reason = asked
      ? dt(msg("decisions::最近 7 天有 {asked} 个问题按这些口径回答过；{n} 个指标在用通行算法，还没人认过"), { asked, n: s.defaults })
      : dt(msg("decisions::{n} 个指标在用通行算法，还没人认过；认证后回答下面写「已认证」"), { n: s.defaults });
    return [
      {
        id: `uncertified_metric:${core.id}`,
        kind: "uncertified_metric",
        urgency: "later",
        title: dt(msg("decisions::公共口径还没认证")),
        blocker: dt(msg("decisions::全队在用通行算法，还没人认过")),
        since: Number(core.updatedAt ?? now),
        score: 45,
        recommendation: { text: dt(msg("decisions::认证为团队口径")), reason, actionId: "certify" },
        actions: [{ id: "certify", label: dt(msg("decisions::认证")), undo: "revert" }, deferAction()],
        link: { name: "ontology", ontologyId: core.id, tab: "metrics" },
      },
    ];
  },
  async decide(ctx) {
    const { confirmDefaultBasis } = await import("../../ontology/default-core.ts");
    await confirmDefaultBasis(ctx, "zh");
    return { done: dt(msg("decisions::已认证为团队口径，回答下面会写「已认证」")), revert: { label: dt(msg("decisions::撤回认证")), data: null } };
  },
  async revert(ctx) {
    const { unconfirmDefaultBasis } = await import("../../ontology/default-core.ts");
    await unconfirmDefaultBasis(ctx, "zh");
    return { done: dt(msg("decisions::已撤回认证，回到通行算法")) };
  },
});
