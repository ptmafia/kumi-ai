/**
 * 本体变更清单的评审守卫（真实模型走查 9 严重 5：助手没问就 start_review，评审人留空，而工作空间里只有一个能发布的人）：
 * 能发布这个本体的只有运行者自己时，不发起评审、不弹确认卡，告诉模型请用户在「待处理」里直接通过。
 * 注册到 start_review 的按卡片类型检查（server/engine/cards/start-review.ts）。
 */
import { repo } from "../db/data-source.ts";
import { Memberships } from "../db/entities.ts";
import { getAsset } from "../assets/repo";
import { registerReviewGuard } from "../engine/cards/start-review.ts";
import { interpolate } from "../../shared/i18n/index.ts";
import type { OntologyChangesData } from "../../shared/ontology/changes.ts";
import type { Context } from "../store";
import { canPublishOf, ontologyData } from "./defs.ts";
import { ontologyLinks } from "./build/links.ts";

/** 工作空间里能发布这个本体的成员（核心要能管理，场景要能编辑） */
export async function ontologyPublishers(ctx: Pick<Context, "workspaceId">, ontologyId: string): Promise<string[]> {
  const members = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId }, select: { userId: true, role: true } });
  const out: string[] = [];
  for (const m of members) {
    try {
      const a = await getAsset({ workspaceId: ctx.workspaceId, userId: m.userId, role: m.role as Context["role"] }, ontologyId, { kinds: ["ontology"] });
      if (canPublishOf(ontologyData(a).layer, a.permission)) out.push(m.userId);
    } catch {
      /* 看不到这个本体 */
    }
  }
  return out;
}

/** 只有运行者自己能发布时的说法（给模型看）；还有别人能发布时 null */
export async function soleReviewerText(ctx: Context, ontologyId: string, name: string, layer: "core" | "scenario"): Promise<string | null> {
  const people = await ontologyPublishers(ctx, ontologyId);
  if (people.length !== 1 || people[0] !== ctx.userId) return null;
  // i18n-ignore：给模型看的工具错误
  return interpolate(
    "工作空间里能发布「{name}」的只有用户自己，发起评审找不到别人看：不要发起评审。请用户在本体页「待处理」里直接点「通过」（多项时点「全部通过」），再点发布。把这个 Markdown 链接给用户：[去待处理]({pending})（不要放进反引号）。",
    { name, pending: ontologyLinks({ id: ontologyId, layer }).pending },
  );
}

registerReviewGuard("ontology_changes", async (tc, card) => {
  const d = card.data as Partial<OntologyChangesData> | undefined;
  if (!d?.ontologyId) return null;
  return soleReviewerText(tc.ctx, d.ontologyId, d.ontologyName ?? card.title, d.layer === "scenario" ? "scenario" : "core");
});
