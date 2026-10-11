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
import type { ChangeItem, OntologyChangesData } from "../../shared/ontology/changes.ts";
import type { Context } from "../store";
import { canPublishOf, ontologyData } from "./defs.ts";
import { ontologyLinks } from "./build/links.ts";

/** 工作空间里能发布这个本体的成员（公共本体要能管理，场景要能编辑） */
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

/**
 * 「待处理」里实际的按钮怎么说（和 ChangesPanel 一致）：含个人信息、要所有者同意的是「同意保存」，其余必须评审的 1 条是「通过」、
 * 多条是「全部通过（N 条）」（走查 10：只有 1 项、按钮是「同意保存」，助手却叫用户点「全部通过」）。不知道条目时按旧说法。
 */
export function pendingButtonsText(items?: Pick<ChangeItem, "mustReview" | "classification" | "ownerNeed" | "review">[]): string {
  if (!items) return "点「通过」（多项时点「全部通过」）";
  const consent = items.filter((i) => i.classification === "owner" && i.ownerNeed === "consent").length;
  const review = items.filter((i) => i.mustReview && i.classification !== "owner" && i.review?.verdict !== "approve").length;
  const parts: string[] = [];
  if (consent) parts.push(`含个人信息的${consent > 1 ? ` ${consent} 条` : "那条"}点「同意保存」（要工作空间所有者）`);
  if (review === 1) parts.push(consent ? "其余那条点「通过」" : "点「通过」");
  else if (review > 1) parts.push(`${consent ? "其余的" : ""}点「全部通过（${review} 条）」`);
  return parts.join("，") || "点「通过」";
}

/** 只有运行者自己能发布时的说法（给模型看）；还有别人能发布时 null。items：这次要处理的条目（按钮说法跟着它们） */
export async function soleReviewerText(ctx: Context, ontologyId: string, name: string, layer: "core" | "scenario", items?: Pick<ChangeItem, "mustReview" | "classification" | "ownerNeed" | "review">[]): Promise<string | null> {
  const people = await ontologyPublishers(ctx, ontologyId);
  if (people.length !== 1 || people[0] !== ctx.userId) return null;
  // i18n-ignore：给模型看的工具错误
  return interpolate(
    "工作空间里能发布「{name}」的只有用户自己，发起评审找不到别人看：不要发起评审。请用户在本体页「待处理」里直接{buttons}，再点发布。把这个 Markdown 链接给用户：[去待处理]({pending})（不要放进反引号）。",
    { name, buttons: pendingButtonsText(items), pending: ontologyLinks({ id: ontologyId, layer }).pending },
  );
}

registerReviewGuard("ontology_changes", async (tc, card) => {
  const d = card.data as Partial<OntologyChangesData> | undefined;
  if (!d?.ontologyId) return null;
  return soleReviewerText(tc.ctx, d.ontologyId, d.ontologyName ?? card.title, d.layer === "scenario" ? "scenario" : "core", d.groups?.flatMap((g) => g.items));
});
