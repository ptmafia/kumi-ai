/**
 * 评审记录（方案 A：「待处理」空了也查得到谁在什么时候认可了哪些口径改动）。只读，不另起存储，复用审计：
 *
 *   - 每次评审（确认卡上确认、评审单关闭、本页直接通过 / 退回）写一条审计 ontology.review：
 *     detail = { name, verdict, via, items（条数）, at, changes（改了什么，业务名）, sessionId?, reviewId?, comment? }；
 *     同一次评审里有通过也有退回时按结论各写一条。
 *   - 发布时，这一版用到的评审结论（草稿 reviewed，发布后会清掉）记进发布审计 detail.reviewed（publishedReviews）。
 *   - 评审记录与版本按「变更 id + 评审时间」对上：哪条评审在哪个版本发布、哪个版本的改动由谁评审 / 确认。
 *
 *   GET /ontology/:id/changes/history     最近的评审记录（能看这个本体的人都能看；会话编号只给能打开那个会话的人）
 * 旧记录（补记来源之前写的）没有条目与会话：照样列出谁、何时、几项。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Audit, ReviewReviewers } from "../db/entities.ts";
import { audit, ownSession, type Context } from "../store";
import type { ChangeItem } from "../../shared/ontology/changes.ts";
import type { ChangeOp, OntologyDef } from "../../shared/ontology/types.ts";
import type { PublishedReview, ReviewLogEntry, ReviewLogItem, ReviewVia, VersionReview } from "../../shared/ontology/review-log.ts";
import { getOntology } from "./defs.ts";

const REVIEW = "ontology.review";
const PUBLISHES = ["ontology.publish", "ontology.auto_apply", "ontology.rollback"];

export type Verdict = { item: ChangeItem; verdict: "approve" | "reject"; comment?: string };
export type ReviewMeta = { via: ReviewVia; at: number; sessionId?: string; reviewId?: string };

const logItem = (i: ChangeItem): ReviewLogItem => ({ id: i.id, op: i.op, kind: i.kind, section: i.section, name: i.name, ...(i.type ? { type: i.type } : {}), title: i.title, ...(i.owner ? { owner: i.owner } : {}) });

/** 记一次评审（写进草稿 reviewed 之后调用；written 是真的写进去的条目） */
export async function logReview(ctx: Context, ontology: { id: string; name: string }, written: Verdict[], meta: ReviewMeta): Promise<void> {
  for (const verdict of ["approve", "reject"] as const) {
    const list = written.filter((w) => w.verdict === verdict);
    if (!list.length) continue;
    const comments = [...new Set(list.map((w) => w.comment?.trim()).filter((c): c is string => !!c))];
    await audit(ctx, REVIEW, ontology.id, {
      name: ontology.name,
      verdict,
      via: meta.via,
      items: list.length,
      at: meta.at,
      changes: list.map((w) => logItem(w.item)),
      ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
      ...(meta.reviewId ? { reviewId: meta.reviewId } : {}),
      ...(comments.length ? { comment: comments.join("\n") } : {}),
    });
  }
}

/** 发布时：这一版用到的评审结论（草稿 reviewed 里、变更在这一版里的），记进发布审计 */
export function publishedReviews(reviewed: OntologyDef["reviewed"], changes: Pick<ChangeOp, "id">[]): PublishedReview[] {
  if (!reviewed) return [];
  const ids = new Set(changes.map((c) => c.id));
  return Object.entries(reviewed)
    .filter(([id]) => ids.has(id))
    .map(([id, r]) => ({ id, at: r.at, by: r.by, verdict: r.verdict, ...(r.via ? { via: r.via } : {}), ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.reviewId ? { reviewId: r.reviewId } : {}) }));
}

type Row = { seq: number | string; id: string; userId: string; action: string; detail: string; createdAt: number | string };
const parse = (s: string): Record<string, any> => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

async function rowsOf(workspaceId: string, ontologyId: string, actions: string[], take: number): Promise<(Row & { d: Record<string, any> })[]> {
  const rows = (await repo(Audit).find({ where: { workspaceId, target: ontologyId, action: In(actions) }, order: { seq: "DESC" }, take })) as unknown as Row[];
  return rows.map((r) => ({ ...r, d: parse(r.detail) }));
}

/** 评审单里提交了结论的人（按评审单） */
async function reviewersOf(reviewIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!reviewIds.length) return out;
  const rows = await repo(ReviewReviewers).find({ where: { reviewId: In([...new Set(reviewIds)]) } });
  for (const r of rows) if (r.respondedAt) out.set(r.reviewId, [...(out.get(r.reviewId) ?? []), r.userId]);
  for (const [k, v] of out) out.set(k, v.sort());
  return out;
}

/** 这个人能不能打开这些会话（不能的不给会话编号） */
async function openable(ctx: Context, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const id of new Set(ids)) if (await ownSession(ctx, id).then(() => true, () => false)) out.add(id);
  return out;
}

const isReview = (r: { d: Record<string, any> }) => Number(r.d.items) > 0;

/** 有没有评审记录（「待处理」空状态选哪句说明） */
export async function reviewHistoryCount(ctx: Context, ontologyId: string): Promise<number> {
  return (await rowsOf(ctx.workspaceId, ontologyId, [REVIEW], 200)).filter(isReview).length;
}

/** 最近的评审记录（新的在前） */
export async function reviewHistory(ctx: Context, ref: string, limit = 50): Promise<ReviewLogEntry[]> {
  const a = await getOntology(ctx, ref, { need: "view" });
  const reviews = (await rowsOf(ctx.workspaceId, a.id, [REVIEW], 500)).filter(isReview).slice(0, limit);
  if (!reviews.length) return [];
  // 哪条评审在哪个版本发布：发布审计里记的评审结论（变更 id + 评审时间）
  const versionOf = new Map<string, number>();
  for (const p of await rowsOf(ctx.workspaceId, a.id, PUBLISHES, 500))
    for (const r of (Array.isArray(p.d.reviewed) ? p.d.reviewed : []) as PublishedReview[]) if (typeof p.d.v === "number") versionOf.set(`${r.id}\n${r.at}`, p.d.v);
  const reviewers = await reviewersOf(reviews.map((r) => r.d.reviewId).filter((x): x is string => typeof x === "string"));
  const sessions = await openable(ctx, reviews.map((r) => r.d.sessionId).filter((x): x is string => typeof x === "string"));
  return reviews.map((r) => {
    const d = r.d;
    const items = (Array.isArray(d.changes) ? d.changes : []) as ReviewLogItem[];
    const via: ReviewVia = d.via === "confirmed" || d.via === "review" ? d.via : "direct";
    const at = typeof d.at === "number" ? d.at : Number(r.createdAt);
    const v = items.map((i) => versionOf.get(`${i.id}\n${at}`)).find((x) => x !== undefined) ?? null;
    const sid = typeof d.sessionId === "string" ? d.sessionId : undefined;
    return {
      id: r.id,
      at,
      verdict: d.verdict === "approve" || d.verdict === "reject" ? d.verdict : null,
      via,
      by: via === "review" && typeof d.reviewId === "string" ? (reviewers.get(d.reviewId) ?? []) : [r.userId],
      ...(sid ? (sessions.has(sid) ? { sessionId: sid, sessionOpen: true } : { sessionOpen: false }) : {}),
      ...(typeof d.reviewId === "string" ? { reviewId: d.reviewId } : {}),
      ...(typeof d.comment === "string" && d.comment ? { comment: d.comment } : {}),
      items,
      count: Number(d.items) || items.length,
      v: d.verdict === "reject" ? null : v,
    };
  });
}

/** 版本历史：每个版本里的改动由谁评审 / 确认（按版本号；只算通过的） */
export async function versionReviews(ctx: Context, ontologyId: string): Promise<Map<number, VersionReview[]>> {
  const out = new Map<number, VersionReview[]>();
  const pubs = (await rowsOf(ctx.workspaceId, ontologyId, PUBLISHES, 500)).filter((p) => typeof p.d.v === "number" && Array.isArray(p.d.reviewed) && p.d.reviewed.length);
  if (!pubs.length) return out;
  const all = pubs.flatMap((p) => p.d.reviewed as PublishedReview[]);
  const reviewers = await reviewersOf(all.map((r) => r.reviewId).filter((x): x is string => !!x));
  const sessions = await openable(ctx, all.map((r) => r.sessionId).filter((x): x is string => !!x));
  for (const p of pubs) {
    const groups = new Map<string, VersionReview>();
    for (const r of p.d.reviewed as PublishedReview[]) {
      if (r.verdict !== "approve") continue;
      const via: ReviewVia = r.via ?? (r.by === "review" ? "review" : "direct");
      const by = via === "review" ? (r.reviewId ? (reviewers.get(r.reviewId) ?? []) : []) : [r.by];
      const sid = r.sessionId && sessions.has(r.sessionId) ? r.sessionId : undefined;
      const key = [via, by.join(","), r.reviewId ?? "", r.sessionId ?? ""].join("\n");
      const g = groups.get(key);
      if (g) g.items++;
      else groups.set(key, { via, verdict: "approve", by, items: 1, ...(sid ? { sessionId: sid } : {}), ...(r.reviewId ? { reviewId: r.reviewId } : {}) });
    }
    if (groups.size) out.set(p.d.v, [...groups.values()]);
  }
  return out;
}
