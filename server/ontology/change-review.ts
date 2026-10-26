/**
 * 本体变更清单的评审与「待处理」（计划 M2-5，设计 §3.8）。评审单复用 server/engine/reviews.ts，不另做一套。
 *
 *   GET  /ontology/:id/changes                     待处理清单：草稿里要人处理的变更（分组、分类、前后对比、评审结论）、检查变化的待处理发现、
 *                                                  进行中的评审单、你能做什么
 *   POST /ontology/:id/changes/review              { reviewerIds, dueAt?, instructions? } 把必须评审、还没通过的条目整理成本体变更清单，发起评审
 *   POST /ontology/:id/changes/decide              { ids, verdict, comment? } 能发布的人直接通过 / 退回（记在草稿 reviewed）
 *   POST /ontology/:id/changes/revert              { ids } 撤回这些修改：草稿恢复成已发布的样子（编辑者以上）
 *   GET  /ontology/:id/changes/history             评审记录：最近的通过 / 退回，谁、何时、怎么评审的、在哪个版本发布（review-log.ts）
 *
 * 评审单关闭钩子（卡片 ontology_changes，来自会话里的 save_ontology / propose_ontology_changes / show_ontology_changes，或本页发起）：
 *   每组结论写进草稿 reviewed（不依赖模型）；只写内容没变的条目（哈希对得上）。退回的批注一起记下；来自会话的，结论照常写回会话。
 * 发布检查：Agent 提出、必须评审、还没通过的条目拦发布。
 * 所有者同意（个人信息）复用 M2-10 的 POST /ontology/consents 与 /consents/request，这里不另做。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { repo } from "../db/data-source.ts";
import { AssetReviews, ReviewReviewers } from "../db/entities.ts";
import { audit, fail, parse, requireInteractive, type Context } from "../store";
import { requestLocale } from "../locale";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { issue } from "../../shared/ontology/issues.ts";
import { applyChanges, diffDefs } from "../../shared/ontology/diff.ts";
import {
  changeCounts,
  changeHash,
  draftChangeItems,
  groupItems,
  groupVerdicts,
  pendingOverview,
  type ChangeItem,
  type OntologyChangesData,
} from "../../shared/ontology/changes.ts";
import { noteText } from "../../shared/ontology/build/profile.ts";
import { emptyDef, type ChangeOp, type OntologyDef } from "../../shared/ontology/types.ts";
import { withCoreTitles } from "../../shared/ontology/core-titles.ts";
import type { CardDetails } from "../../shared/cards/types.ts";
import { canPublishOf, getOntology, ontologyData } from "./defs.ts";
import { consentCoverage, isConsentOwner } from "./consents.ts";
import { updateDraft } from "./auto-apply.ts";
import { getAsset } from "../assets/repo";
import { registerPublishCheck } from "./publish.ts";
import type { CompareView } from "./compare.ts";
import { registerReviewCloseHook, startCardReview, type ReviewClosedInfo } from "../engine/reviews.ts";
import { logReview, reviewHistory, reviewHistoryCount, type ReviewMeta, type Verdict } from "./review-log.ts";

type Helpers = { send: (res: ServerResponse, data: unknown, status?: number) => void; json: (req: IncomingMessage, max?: number) => Promise<any> };

/** 本页发起的评审单的来源标识（同一个本体同时只有一张进行中的） */
export const pageReviewStepId = (ontologyId: string) => `ontology:${ontologyId}`;

/** 卡片标题（按发起人的语言） */
export const changesCardTitle = (name: string, locale: Locale) => translate(locale, msg("本体变更 · {name}"), { name });

/** 服务端生成的「本体变更清单」卡片 */
export function changesCard(data: OntologyChangesData, locale: Locale, o: { reviewable?: boolean } = {}): CardDetails {
  return {
    kind: "card",
    v: 1,
    card: {
      type: "ontology_changes",
      title: changesCardTitle(data.ontologyName, locale),
      ...(data.summary ? { subtitle: data.summary } : {}),
      data,
      sources: [],
      actions: o.reviewable ? [{ id: "review", label: translate(locale, msg("发起评审")), kind: "review", style: "primary" }] : [],
      warnings: [],
    },
    verification: { status: "no_numbers", checked: 0, unverified: [], invalidSources: [] },
  } as CardDetails;
}

async function loaded(ctx: Context, ref: string) {
  const a = await getOntology(ctx, ref, { need: "view" });
  const d = ontologyData(a);
  const cov = await consentCoverage(ctx.workspaceId);
  // 场景：引用的公共类型只在公共本体里有标题（走查 11 G6：「引用的公共类型 · store」）
  const core = d.layer === "scenario" ? await getOntology(ctx, "core", { need: "view" }).then((c) => ontologyData(c).published, () => null) : null;
  return { a, d, draft: d.draft ?? emptyDef(), core, piiConsented: (t: string, p: string) => cov.covers(a.id, t, p) };
}

/** 草稿里要人处理的变更 → 卡片数据（发起评审用：必须评审、还没通过的） */
export async function pendingChangesData(ctx: Context, ref: string, o: { summary?: string; only?: (i: ChangeItem) => boolean } = {}): Promise<OntologyChangesData> {
  const { a, d, draft, core, piiConsented } = await loaded(ctx, ref);
  const items = withCoreTitles(draftChangeItems({ published: d.published, draft, layer: d.layer, piiConsented }), core).filter(o.only ?? (() => true));
  return { ontologyId: a.id, ontologyName: a.name, layer: d.layer, target: d.layer === "core" ? "core" : d.slug, ...(o.summary ? { summary: o.summary } : {}), groups: groupItems(items), counts: changeCounts(items) };
}

const reviewable = (i: ChangeItem) => i.mustReview && i.review?.verdict !== "approve" && i.classification !== "owner";

export type ChangeListView = {
  id: string;
  name: string;
  layer: "core" | "scenario";
  /** 草稿相对已发布的全部变更数 */
  total: number;
  /** 要人处理的变更（分组） */
  groups: ReturnType<typeof groupItems>;
  counts: ReturnType<typeof changeCounts>;
  /** 检查变化里不带变更的待处理发现（来源报错、字段消失……；句子已按请求语言翻好） */
  findings: { id: string; text: string; next?: unknown }[];
  /** 和总览公共本体卡「待处理 N 项」同一个数 */
  pending: number;
  /** 评审记录有几条（待处理空的时候选哪句说明、给不给「查看评审记录」） */
  history: number;
  /** 本页发起的、进行中的评审单 */
  review: { id: string; status: string; responded: number; total: number; dueAt: number } | null;
  can: { review: boolean; decide: boolean; revert: boolean; consent: boolean };
  /** 变更前后（P1 E2）：口径 / 动作分组的评审卡下多一行；没有要比较的变更时 null */
  compare: CompareView | null;
};

export async function changeList(ctx: Context, ref: string, locale: Locale): Promise<ChangeListView> {
  const { a, d, draft, core, piiConsented } = await loaded(ctx, ref);
  const all = diffDefs(d.published, draft);
  const p = pendingOverview({ published: d.published, draft, layer: d.layer, piiConsented });
  const row = await repo(AssetReviews).findOne({ where: { workspaceId: ctx.workspaceId, sessionId: "", stepId: pageReviewStepId(a.id), status: "open" } });
  let review: ChangeListView["review"] = null;
  if (row) {
    const rs = await repo(ReviewReviewers).findBy({ reviewId: row.id });
    review = { id: row.id, status: row.status, responded: rs.filter((x) => x.respondedAt).length, total: rs.length, dueAt: Number(row.dueAt) };
  }
  const canEdit = a.permission === "edit" || a.permission === "manage";
  return {
    id: a.id,
    name: a.name,
    layer: d.layer,
    total: all.length,
    groups: groupItems(withCoreTitles(p.items, core)),
    counts: changeCounts(p.items),
    findings: p.drift.map((x) => ({ id: x.id, text: noteText(x.text, locale), ...(x.next ? { next: x.next } : {}) })),
    pending: p.count,
    history: await reviewHistoryCount(ctx, a.id),
    review,
    can: { review: canEdit && !ctx.apiKeyId, decide: canPublishOf(d.layer, a.permission), revert: canEdit, consent: isConsentOwner(ctx) },
    compare: await compareOf(ctx, a.id, locale),
  };
}

/**
 * 「等你处理」用的轻量版（server/decisions/sources/ontology-change.ts）：只算待处理几项、几项是检查发现、能不能决定、有没有进行中的评审；
 * 不算差异分组、评审记录与变更前后（那些只有本体页要）。
 */
export async function pendingSummary(ctx: Context, ref: string): Promise<{ id: string; name: string; pending: number; findings: number; canDecide: boolean; reviewing: boolean }> {
  const { a, d, draft, piiConsented } = await loaded(ctx, ref);
  const p = pendingOverview({ published: d.published, draft, layer: d.layer, piiConsented });
  const reviewing = p.count > 0 ? !!(await repo(AssetReviews).findOne({ where: { workspaceId: ctx.workspaceId, sessionId: "", stepId: pageReviewStepId(a.id), status: "open" }, select: { id: true } })) : false;
  return { id: a.id, name: a.name, pending: p.count, findings: p.drift.length, canDecide: canPublishOf(d.layer, a.permission), reviewing };
}

/** 变更前后的一行（读不出来时不显示，不影响清单） */
async function compareOf(ctx: Context, id: string, locale: Locale): Promise<CompareView | null> {
  try {
    const { compareStatus } = await import("./compare.ts");
    const v = await compareStatus(ctx, id, locale);
    return v.needed ? v : null;
  } catch {
    return null;
  }
}

/** 本页发起评审：必须评审、还没通过的条目整理成本体变更清单 */
async function startPageReview(ctx: Context, ref: string, b: { reviewerIds: string[]; dueAt?: number; instructions?: string }, locale: Locale) {
  const a = await getOntology(ctx, ref, { need: "edit" });
  const data = await pendingChangesData(ctx, a.id, { only: reviewable });
  if (!data.counts.total) fail(400, "没有要评审的条目：必须评审的都已经通过了");
  const open = await repo(AssetReviews).findOne({ where: { workspaceId: ctx.workspaceId, sessionId: "", stepId: pageReviewStepId(a.id), status: "open" } });
  if (open) fail(409, "这个本体已经有一张进行中的评审单：等它结束，或在评审单里撤销后再发起");
  const review = await startCardReview(ctx, { details: changesCard(data, locale), stepId: pageReviewStepId(a.id), reviewers: b.reviewerIds.map((userId) => ({ userId, required: true })), dueAt: b.dueAt, instructions: b.instructions });
  await audit(ctx, "ontology.review.start", a.id, { name: a.name, reviewId: review.id, items: data.counts.total });
  return review;
}

/**
 * 写评审结论进草稿（只写内容没变的条目），并记一条评审记录（审计 ontology.review，review-log.ts）：
 * 谁、何时、怎么评审的（确认卡 + 会话 / 评审单 / 本页）、改了什么。草稿里的结论发布后会清掉，评审记录留着。
 */
async function writeVerdicts(ctx: Context, ontology: { id: string; name: string }, verdicts: Verdict[], by: string, meta: Omit<ReviewMeta, "at">): Promise<number> {
  const written: Verdict[] = [];
  const at = Date.now();
  await updateDraft(ctx, ontology.id, (draft, d) => {
    written.length = 0;
    const current = new Map(diffDefs(d.published, draft).map((c) => [c.id, changeHash(c)]));
    const reviewed = { ...(draft.reviewed ?? {}) };
    for (const v of verdicts) {
      if (current.get(v.item.id) !== v.item.hash) continue;
      reviewed[v.item.id] = {
        by,
        at,
        verdict: v.verdict,
        hash: v.item.hash,
        via: meta.via,
        ...(v.comment ? { comment: v.comment } : {}),
        ...(meta.reviewId ? { reviewId: meta.reviewId } : {}),
        ...(meta.sessionId ? { sessionId: meta.sessionId } : {}),
      };
      written.push(v);
    }
    for (const id of Object.keys(reviewed)) if (!current.has(id)) delete reviewed[id];
    return { ...draft, ...(Object.keys(reviewed).length ? { reviewed } : {}) };
  });
  if (written.length) await logReview(ctx, ontology, written, { ...meta, at });
  return written.length;
}

/** 能发布的人直接通过 / 退回 */
async function decide(ctx: Context, ref: string, b: { ids: string[]; verdict: "approve" | "reject"; comment?: string }) {
  const a = await getOntology(ctx, ref, { need: "edit" });
  const d = ontologyData(a);
  if (!canPublishOf(d.layer, a.permission)) fail(403, "只有能发布这个本体的人可以直接通过或退回；其他人请发起评审");
  const items = draftChangeItems({ published: d.published, draft: d.draft ?? emptyDef(), layer: d.layer });
  const pick = items.filter((i) => b.ids.includes(i.id));
  if (!pick.length) fail(400, "这些条目已经不在草稿里了，请刷新");
  const n = await writeVerdicts(ctx, a, pick.map((item) => ({ item, verdict: b.verdict, ...(b.comment ? { comment: b.comment } : {}) })), ctx.userId, { via: "direct" });
  return { updated: n };
}

/** 变更条目的身份（种类 + 所属类型 + 名字）：确认卡上的条目与草稿相对已发布的条目按它对上（op 可能不同） */
export const changeKey = (i: Pick<ChangeItem, "kind" | "type" | "name">) => `${i.kind}\n${i.type ?? ""}\n${i.name}`;

/** 这个人能不能发布这个本体（公共本体要能管理，场景要能编辑）；看不到时 false */
export async function canPublishOntology(ctx: Context, ref: string): Promise<boolean> {
  try {
    const a = await getOntology(ctx, ref, { need: "view" });
    return canPublishOf(ontologyData(a).layer, a.permission);
  } catch {
    return false;
  }
}

/**
 * 搭建模式里，能发布这个本体的人在确认卡上点了允许（save_ontology）：这次写进草稿的必须评审条目直接记为评审通过——
 * 确认卡就是评审，不再到本体页「待处理」里再通过一次（单一主助手设计 §3.3「同一张卡，不叠加」）。
 * 不能发布的人照常走评审；含个人信息、要所有者同意的不在这里（同意另算）。返回记为通过的条目身份（changeKey）。
 * 评审记录写明是在哪个会话的确认卡上确认的（sessionId），发布后也查得到。
 */
export async function approveConfirmedChanges(ctx: Context, ref: string, keys: Set<string>, o: { sessionId?: string } = {}): Promise<Set<string>> {
  const a = await getOntology(ctx, ref, { need: "edit" });
  const d = ontologyData(a);
  if (!canPublishOf(d.layer, a.permission)) return new Set();
  const pick = draftChangeItems({ published: d.published, draft: d.draft ?? emptyDef(), layer: d.layer }).filter((i) => keys.has(changeKey(i)) && i.mustReview && i.classification !== "owner" && i.review?.verdict !== "approve");
  if (!pick.length) return new Set();
  await writeVerdicts(ctx, a, pick.map((item) => ({ item, verdict: "approve" as const })), ctx.userId, { via: "confirmed", ...(o.sessionId ? { sessionId: o.sessionId } : {}) });
  return new Set(pick.map(changeKey));
}

/** 一条变更的反操作（草稿恢复成改前的样子） */
function inverse(c: ChangeOp): ChangeOp {
  if (c.op === "add") return { ...c, op: "remove", value: undefined, before: c.value };
  if (c.op === "remove") return { ...c, op: "add", value: c.before, before: undefined };
  return { ...c, value: c.before, before: c.value };
}

/** 撤回草稿里的这些修改（恢复成已发布的样子） */
export async function revertChanges(ctx: Context, ref: string, ids: string[]) {
  const a = await getOntology(ctx, ref, { need: "edit" });
  let n = 0;
  await updateDraft(ctx, a.id, (draft, d) => {
    const pick = diffDefs(d.published, draft).filter((c) => ids.includes(c.id));
    n = pick.length;
    return pick.length ? applyChanges(draft, pick.map(inverse)) : draft;
  });
  if (!n) fail(400, "这些条目已经不在草稿里了，请刷新");
  await audit(ctx, "ontology.changes.revert", a.id, { name: a.name, items: n });
  return { reverted: n };
}

// ── 评审单关闭：结论写回草稿 ──

async function onReviewClosed(info: ReviewClosedInfo) {
  const data = info.card.card.data as OntologyChangesData;
  const verdicts = groupVerdicts(info.summary);
  const sys: Context = { workspaceId: info.workspaceId, userId: info.createdBy, role: "owner", system: true };
  // 每个本体各记一条评审记录（场景里拆进公共本体的部分记在公共本体上）
  const write = async (ontology: { id: string; name: string }, groups: OntologyChangesData["groups"], prefix: string) => {
    const list = groups.flatMap((g) => {
      const v = verdicts.get(prefix + g.section);
      return v ? g.items.map((item) => ({ item, verdict: v.verdict, ...(v.comment ? { comment: v.comment } : {}) })) : [];
    });
    if (!list.length) return 0;
    try {
      return await writeVerdicts(sys, ontology, list, "review", { via: "review", reviewId: info.id });
    } catch {
      return 0; // 本体已经删了
    }
  };
  await write({ id: data.ontologyId, name: data.ontologyName }, data.groups, "");
  if (data.split) await write({ id: data.split.coreId, name: data.split.coreName }, data.split.groups, "core:");
}
registerReviewCloseHook("ontology_changes", onReviewClosed);

// ── 发布检查：Agent 提出、必须评审的条目要通过 ──

registerPublishCheck(async (input) => {
  // 默认本体（kind = default）同样要过：自动发布不能捎带助手提出、还没评审的口径改动
  if (input.kind !== "publish" && input.kind !== "default") return;
  // 要发布的定义去掉了构建元数据：「谁提出的」从草稿里读
  const a = await getAsset({ ...input.ctx, system: true }, input.ontology.id, { kinds: ["ontology"] });
  const build = ontologyData(a).draft?.build;
  const items = draftChangeItems({ published: input.published, draft: { ...(input.next as OntologyDef), build }, layer: input.ontology.layer }).filter((i) => i.blocking);
  if (!items.length) return;
  return {
    problems: [
      issue(
        "needs_review",
        "changes",
        msg("这些条目是助手提出的、必须评审，还没通过：{names}。在概览的「待处理」里发起评审，或由能发布的人直接通过"),
        // 度量和指标同名（「商机数」既是度量也是指标）时只列一次（走查 9：清单里同一个名字出现两次）
        { names: [...new Set(items.map((i) => (i.owner ? `${i.owner} · ${i.title}` : i.title)))].join("、") },
      ),
    ],
  };
});

// ── 接口 ──

export async function handleChangesApi(req: IncomingMessage, res: ServerResponse, ctx: Context, parts: string[], method: string, h: Helpers): Promise<boolean> {
  if (parts[2] !== "changes") return false;
  const ref = parts[1];
  const locale = requestLocale(req);
  if (parts.length === 3 && method === "GET") {
    h.send(res, await changeList(ctx, ref, locale));
    return true;
  }
  if (parts[3] === "history" && parts.length === 4 && method === "GET") {
    h.send(res, { entries: await reviewHistory(ctx, ref) });
    return true;
  }
  if (parts[3] === "review" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ reviewerIds: z.array(z.string().min(1).max(64)).min(1).max(20), dueAt: z.number().int().optional(), instructions: z.string().max(2000).optional() }), await h.json(req, 20_000));
    h.send(res, await startPageReview(ctx, ref, b, locale), 201);
    return true;
  }
  if (parts[3] === "decide" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(500), verdict: z.enum(["approve", "reject"]), comment: z.string().max(2000).optional() }), await h.json(req, 50_000));
    h.send(res, await decide(ctx, ref, b));
    return true;
  }
  if (parts[3] === "revert" && parts.length === 4 && method === "POST") {
    requireInteractive(ctx);
    const b = parse(z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(500) }), await h.json(req, 50_000));
    h.send(res, await revertChanges(ctx, ref, b.ids));
    return true;
  }
  return false;
}
