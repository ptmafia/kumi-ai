// 学一下的写入、结果与撤回（docs/superpowers/specs/2026-10-26-l-design.md §2–§4、§7）。
//   - applyLearning：确认后按条写进去——背景信息（需要时按模板建类；带结束日期、旧的没有结束日期 → 新增一行，否则改写旧行并记下改之前的值）、
//     团队记忆、个人记忆；口径不写（awaiting_check，Kumi 接着在对话里出本体变更卡）；成员的团队条目先给他写一条个人记忆、交给所有者（pending_owner）。
//     原文存成资产库里的一个页面（来源本来就是资产时直接引用）。每条一行 learn_items，target 记写进了哪，撤回按它。
//   - batchView：结果卡现取（口径发布了吗、所有者点头了吗）；revertItem / revertBatch：学的人撤回。
//   - acceptTeam / dismissTeam / undoAccept：所有者在「等你处理」里拍板（server/decisions/sources/learned.ts）。
import { randomUUID } from "node:crypto";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { LearnItems, type LearnItemRow } from "../db/entities.ts";
import { ApiError, fail, type Context } from "../store";
import { log } from "../log.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { CONTEXT_SOURCE_PROP } from "../../shared/ontology/context.ts";
import { paragraphsOf, type LearnBatchItem, type LearnBatchView, type LearnKind, type LearnRoute, type LearnStatus, type LearnText } from "../../shared/learn.ts";
import type { LearnPlan, PlannedItem } from "./plan.ts";
import { userName } from "./plan.ts";
import { verifyQuote } from "../../shared/declared/quote.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const newId = (p: string) => `${p}_${randomUUID().replaceAll("-", "")}`;
const parse = <T>(s: string | null | undefined, fb: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fb;
  } catch {
    return fb;
  }
};
const errText = (e: unknown): LearnText => (e instanceof ApiError ? { m: e.message, ...(e.params ? { p: e.params as never } : {}) } : { m: msg("learn::没记进去：{reason}"), p: { reason: e instanceof Error ? e.message : String(e) } });

/** 写进了哪（撤回按它） */
export type LearnTarget =
  | { type: "context"; typeName: string; inserted: string[]; replaced?: { oid: string; prev: Record<string, unknown>; version?: number } }
  | { type: "team_memory"; id: string }
  | { type: "personal_memory"; id: string }
  | { type: "ontology"; term: string; /** 学的时候这个叫法的指标定义（没有为 null）：定义变了、发布了才算生效 */ sig?: string | null };

/** 存在 input 列里的：模型给的一条 + 算好的写法（所有者事后点头时照它写） */
type Stored = { input: PlannedItem["input"]; rows?: Record<string, unknown>[]; typeName?: string; templateId?: string; replaceOid?: string; replaceRow?: Record<string, unknown>; locale: Locale; sourceLabel: string; personalContent?: string };

const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** 原文存成页面：每段一个 <p id="p{n}">（段号和卡上的「第 N 段」一致） */
export function sourcePageHtml(name: string, full: string): string {
  const ps = paragraphsOf(full);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title></head><body><h1>${escapeHtml(name)}</h1>${ps.map((p, i) => `<p id="p${i + 1}">${escapeHtml(p)}</p>`).join("")}</body></html>`;
}

/** 这次写的东西能不能看：有团队条目（含交给所有者的）时全员可看（所有者要能点开出处），否则只有自己 */
async function storeSource(ctx: Context, plan: LearnPlan, sessionId: string | null, team: boolean, locale: Locale): Promise<string | null> {
  if (plan.source.assetId) return plan.source.assetId;
  const { createAsset } = await import("../assets/repo.ts");
  const { maskPersonalText } = await import("../../shared/pii-text.ts");
  // 对话来源：只存含原话的那几条消息（不把同一会话里别的话公开出去），一律打码
  const full = plan.source.kind === "conversation" ? plan.source.texts.filter((t) => plan.items.some((x) => verifyQuote(x.quote, [t]))).join("\n\n") : plan.source.full;
  const a = await createAsset(asUser(ctx), "page", plan.source.name.slice(0, 120), { content: sourcePageHtml(plan.source.name, maskPersonalText(full)), description: translate(locale, msg("learn::学一下的原文")), agentId: "", sessionId: "" }, { visibility: team ? "view" : "private" });
  return a.id;
}

/** 背景信息：按需建类、新增或改写；返回写进了哪 */
async function writeContext(ctx: Context, s: Stored, tcLike: { ctx: Context; sessionId: string; runId: string }): Promise<LearnTarget> {
  const { getOntology, ontologyData } = await import("../ontology/defs.ts");
  const core = ontologyData(await getOntology(asUser(ctx), "core"));
  let typeName = s.typeName!;
  if (!(core.published?.types ?? []).some((t) => t.name === typeName)) {
    const { defineContextType } = await import("../ontology/context/tools.ts");
    const r = await defineContextType(tcLike as never, { template: s.templateId });
    typeName = r.type.name;
    if (!r.published) fail(409, "「{type}」这一类还没生效：{reason}", { type: r.type.title, reason: r.pendingNote || "—" });
  }
  const { loadInstanceRuntime } = await import("../ontology/catalog.ts");
  const { insertObject, updateObject } = await import("../ontology/objects.ts");
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const rows = (s.rows ?? []).map((r) => ({ ...r, [CONTEXT_SOURCE_PROP]: s.sourceLabel }));
  // 带结束日期的新原则、旧的一直有效：两条都留（这段时间按新的，过了自然回到旧的）；否则改写旧的那条
  const keepOld = !!s.replaceRow && !!s.input.end && !s.replaceRow.end_date;
  if (s.replaceOid && !keepOld && rows.length === 1) {
    // 现取那一条（出卡后可能有人改过、删了）：改之前的值按现在的记，撤回时按写入后的版本核对
    const { getObject } = await import("../ontology/objects.ts");
    const cur = await getObject(asUser(ctx), irt, s.replaceOid);
    if (!cur) fail(404, "要替换的那条已经不在了");
    const values = cur as Record<string, unknown>;
    // 时间字段一起写（新的没写就清空），不然旧的结束日期会让新原则悄悄失效
    const patch = { ...Object.fromEntries((TIME_FIELDS[s.templateId ?? ""] ?? []).map((k) => [k, null])), ...rows[0] };
    const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, values[k] ?? null]));
    const w = await updateObject(asUser(ctx), irt, s.replaceOid, patch);
    return { type: "context", typeName, inserted: [], replaced: { oid: s.replaceOid, prev, version: Number(w.object._version) } };
  }
  const inserted: string[] = [];
  for (const r of rows) inserted.push(String((await insertObject(asUser(ctx), irt, typeName, r)).object._oid));
  return { type: "context", typeName, inserted };
}

/** 各模板的时间字段（替换时一起写） */
const TIME_FIELDS: Record<string, string[]> = { strategy: ["start_date", "end_date"], monthly_featured: ["start_date", "end_date"], decision_log: ["decision_date"] };

/** 这个叫法现在的指标定义（标题或同义词对上的那一个；没有为 null） */
async function metricSig(ctx: Context, term: string): Promise<string | null> {
  try {
    const { getOntology, ontologyData } = await import("../ontology/defs.ts");
    const d = ontologyData(await getOntology({ ...ctx, system: true }, "core"));
    const t = term.trim().toLowerCase();
    const m = (d.published?.metrics ?? []).find((x) => "title" in x && [x.title, ...((x as { synonyms?: string[] }).synonyms ?? [])].some((y) => String(y ?? "").trim().toLowerCase() === t));
    if (!m) return null;
    const { version: _v, certified: _c, ...def } = m as unknown as Record<string, unknown>;
    return JSON.stringify(def);
  } catch {
    return null;
  }
}

/** 写团队的那份（所有者自己学、或在「等你处理」里点头） */
async function writeTeam(ctx: Context, kind: LearnKind, s: Stored, title: string, after: string, tcLike: { ctx: Context; sessionId: string; runId: string }): Promise<{ status: LearnStatus; target: LearnTarget }> {
  if (kind === "definition") return { status: "awaiting_check", target: { type: "ontology", term: s.input.term ?? title, sig: await metricSig(ctx, s.input.term ?? title) } };
  if (kind === "note") {
    const { addResource } = await import("../store");
    const m = await addResource(asUser(ctx), "memory", title.slice(0, 80), { content: after, scope: "workspace", agentId: "", enabled: true, source: "learn" });
    return { status: "active", target: { type: "team_memory", id: m.id } };
  }
  return { status: "active", target: await writeContext(ctx, s, tcLike) };
}

/** 写一条个人记忆：单独一行（不和已有的合并、不挤掉旧的；满了先拦），撤回只删它自己 */
async function writePersonal(ctx: Context, userId: string, content: string, sessionId: string | null): Promise<string> {
  const { writeMemory, ownMemories } = await import("../memory/store.ts");
  const { MEMORY_PER_USER_MAX, MEMORY_CONTENT_MAX } = await import("../../shared/personal-memory.ts");
  const o = { workspaceId: ctx.workspaceId, userId };
  if ((await ownMemories(o)).length >= MEMORY_PER_USER_MAX) fail(409, "个人记忆满了：先在「个性化」里删几条");
  const w = await writeMemory(o, { content, category: "preference", sourceSessionId: sessionId, origin: "user", confidence: 100, noMerge: true }, Date.now());
  if (!w.ok && w.reason === "too_long") fail(400, "这条太长了，记忆每条最多 {n} 字", { n: MEMORY_CONTENT_MAX }, { code: w.reason });
  if (!w.ok) fail(400, "这条不适合记成记忆（比如含密钥、个人信息或只用一次的数字）", undefined, { code: w.reason });
  return (w as { id: string }).id;
}

/** 撤回一处写入 */
async function undoTarget(ctx: Context, t: LearnTarget | null, owner: { userId: string }): Promise<void> {
  if (!t) return;
  if (t.type === "context") {
    const { loadInstanceRuntime } = await import("../ontology/catalog.ts");
    const { deleteObject, updateObject } = await import("../ontology/objects.ts");
    const irt = await loadInstanceRuntime(ctx.workspaceId);
    for (const oid of t.inserted) await deleteObject(asUser(ctx), irt, oid, "user");
    if (t.replaced)
      await updateObject(asUser(ctx), irt, t.replaced.oid, t.replaced.prev, t.replaced.version ? { expectedVersion: t.replaced.version } : {}).catch((e) => {
        if (e instanceof ApiError && e.status === 409) fail(409, "这条后来又被改过，不能自动撤回：在本体页手动改回");
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      });
  } else if (t.type === "team_memory") {
    const { purgeAsset } = await import("../assets/repo.ts");
    await purgeAsset(asUser(ctx), t.id).catch((e) => {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    });
  } else if (t.type === "personal_memory") {
    const { deleteMemory } = await import("../memory/store.ts");
    await deleteMemory({ workspaceId: ctx.workspaceId, userId: owner.userId }, t.id);
  }
}

export type ApplyResult = { batchId: string; assetId: string | null; items: { index: number; kind: LearnKind; route: LearnRoute; status: LearnStatus; title: string; error?: LearnText }[] };

/** 确认后写进去（skip：用户勾掉的序号；记不进去的本来就不写） */
export async function applyLearning(tc: { ctx: Context; sessionId: string; runId: string }, plan: LearnPlan, skip: Set<number>, o: { locale?: Locale; now?: number } = {}): Promise<ApplyResult> {
  const ctx = tc.ctx;
  const now = o.now ?? Date.now();
  const locale = o.locale ?? "zh";
  const todo = plan.items.filter((x) => !skip.has(x.index) && !x.disabled);
  if (!todo.length) fail(400, "一条都没勾：没有要记的");
  const batchId = newId("lb");
  const team = todo.some((x) => x.route !== "personal");
  const assetId = await storeSource(ctx, plan, tc.sessionId || null, team, locale);
  const sourceLabel = translate(locale, msg("learn::学一下 · {name}"), { name: plan.source.name });
  const out: ApplyResult["items"] = [];
  for (const it of todo) {
    const stored: Stored = { input: it.input, ...(it.rows ? { rows: it.rows } : {}), ...(it.typeName ? { typeName: it.typeName } : {}), ...(it.templateId ? { templateId: it.templateId } : {}), ...(it.replaceOid ? { replaceOid: it.replaceOid, replaceRow: it.replaceRow } : {}), locale, sourceLabel };
    let status: LearnStatus = "active";
    let target: LearnTarget | null = null;
    let personalId: string | null = null;
    let error: LearnText | null = null;
    try {
      if (it.route === "team") ({ status, target } = await writeTeam(ctx, it.kind, stored, it.title, it.after, tc));
      else if (it.route === "personal") target = { type: "personal_memory", id: await writePersonal(ctx, ctx.userId, it.after, tc.sessionId || null) };
      else {
        status = "pending_owner";
        // 所有者点头前先作为他自己的记忆生效（口径类不先生效：定下来之前仍按现在的口径算；个人记忆关着时只交给所有者）
        // 个人那份写不进去（太长、满了……）也照样交给所有者，只是不先对他生效
        if (it.kind !== "definition" && !it.personalOff) {
          stored.personalContent = translate(locale, msg("learn::团队还没定（已交给 {owner}）：{text}"), { owner: plan.ownerName, text: it.after });
          personalId = await writePersonal(ctx, ctx.userId, stored.personalContent, tc.sessionId || null).catch((e) => {
            log.warn("learn.personal_copy_failed", { error: String(e instanceof Error ? e.message : e).slice(0, 200) });
            return null;
          });
          if (!personalId) delete stored.personalContent;
        }
      }
    } catch (e) {
      status = "failed";
      error = errText(e);
      log.warn("learn.write_failed", { kind: it.kind, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
    const row: LearnItemRow = {
      id: newId("li"),
      workspaceId: ctx.workspaceId,
      batchId,
      idx: it.index,
      userId: ctx.userId,
      sessionId: tc.sessionId || null,
      sourceName: plan.source.name,
      sourceAssetId: assetId,
      kind: it.kind,
      route: it.route,
      status,
      title: it.title,
      before: it.before,
      after: it.after,
      usage: it.usage,
      quote: it.quote,
      paragraph: it.paragraph,
      input: JSON.stringify(stored),
      target: target ? JSON.stringify(target) : null,
      personalId,
      error: error ? JSON.stringify(error) : null,
      decidedBy: null,
      decidedAt: null,
      createdAt: now,
    };
    await repo(LearnItems).insert(row);
    out.push({ index: it.index, kind: it.kind, route: it.route, status, title: it.title, ...(error ? { error } : {}) });
  }
  // 学到的东西依赖还没接的平台（「按 Shopify 成本价算」而 Shopify 没接）：生成一条「建议补上」，写明出自这份材料（流 g 设计 §7）
  const { suggestFromLearned } = await import("../suggestions/learn-hook.ts");
  await suggestFromLearned(ctx, todo.filter((x) => out.find((o) => o.index === x.index)?.status !== "failed"), { name: plan.source.name, sessionId: tc.sessionId || null }, now);
  return { batchId, assetId, items: out };
}

async function batchRows(ctx: Context, batchId: string): Promise<LearnItemRow[]> {
  const rows = await repo(LearnItems).find({ where: { workspaceId: ctx.workspaceId, batchId: String(batchId) }, order: { idx: "ASC" } });
  if (!rows.length) fail(404, "找不到这次学一下");
  return rows;
}

/** 口径类：这个叫法的指标定义和学的时候不一样了（新加了、或改了），而且已经发布 → 已生效 */
async function definitionLive(ctx: Context, t: LearnTarget | null): Promise<boolean> {
  if (t?.type !== "ontology") return false;
  const now = await metricSig(ctx, t.term);
  return now !== null && now !== (t.sig ?? null);
}

const OPEN: Record<LearnKind, LearnBatchItem["open"]> = { strategy: "context", decision: "context", featured: "context", note: "team_memory", definition: "ontology", preference: "personal_memory" };

/** 结果卡：学的人看到能撤回的；别人（看得到这个会话的）只读 */
export async function batchView(ctx: Context, batchId: string): Promise<LearnBatchView> {
  const rows = await batchRows(ctx, batchId);
  const first = rows[0];
  const mine = first.userId === ctx.userId;
  if (!mine) {
    const { getAsset } = await import("../assets/repo.ts");
    const ok = first.sessionId ? await getAsset(asUser(ctx), first.sessionId, { withData: false }).then(() => true, () => false) : false;
    if (!ok) fail(404, "找不到这次学一下");
  }
  const names = new Map<string, string>();
  const nameOf = async (id: string) => (names.has(id) ? names.get(id)! : (names.set(id, (await userName(id)) || "—"), names.get(id)!));
  const items: LearnBatchItem[] = [];
  for (const r of rows) {
    let status = r.status as LearnStatus;
    // 只读：不在这里改库（每次打开现算）
    if (status === "awaiting_check" && (await definitionLive(ctx, parse<LearnTarget | null>(r.target, null)))) status = "active";
    const decidedByOther = r.route === "owner" && !!r.decidedBy;
    const canRevert = mine && !decidedByOther && (status === "pending_owner" || status === "awaiting_check" || (status === "active" && r.kind !== "definition"));
    // 所有者没采用、但还留给他的那份（个人记忆）才能撤回
    const declinedMine = mine && status === "declined" && !!r.personalId;
    items.push({
      id: r.id,
      index: Number(r.idx),
      kind: r.kind as LearnKind,
      title: r.title,
      route: r.route as LearnRoute,
      status,
      ...(r.error ? { error: parse<LearnText>(r.error, { m: "" }) } : {}),
      ...(r.decidedBy ? { decidedBy: await nameOf(r.decidedBy) } : {}),
      canRevert: canRevert || declinedMine,
      ...(r.personalId ? { personal: true } : {}),
      ...((): { start?: string } => {
        const st = parse<Stored | null>(r.input, null)?.input?.start;
        return st && r.kind !== "decision" ? { start: st } : {};
      })(),
      ...((): { ref?: { type: string; oid: string } } => {
        const t = parse<LearnTarget | null>(r.target, null);
        const oid = t?.type === "context" ? (t.inserted[0] ?? t.replaced?.oid) : undefined;
        return t?.type === "context" && oid ? { ref: { type: t.typeName, oid } } : {};
      })(),
      open: OPEN[r.kind as LearnKind],
    });
  }
  const { workspaceOwner } = await import("../assets/repo.ts");
  return { batchId: first.batchId, source: { name: first.sourceName, ...(first.sourceAssetId ? { assetId: first.sourceAssetId } : {}) }, items, ...(rows.some((r) => r.route === "owner") ? { owner: await nameOf(await workspaceOwner(ctx.workspaceId)) } : {}), mine, at: Number(first.createdAt) };
}

/** 撤回一条（学的人） */
export async function revertItem(ctx: Context, itemId: string): Promise<LearnBatchView> {
  const r = await repo(LearnItems).findOne({ where: { id: String(itemId), workspaceId: ctx.workspaceId } });
  if (!r) fail(404, "找不到这一条");
  await revertRow(ctx, r!);
  return batchView(ctx, r!.batchId);
}

async function revertRow(ctx: Context, r: LearnItemRow): Promise<void> {
  if (r.userId !== ctx.userId) fail(403, "只有学的人能撤回");
  if (r.status === "reverted") fail(409, "已经撤回过了");
  if (r.status === "failed") fail(409, "这一条没记进去，不用撤回");
  if (r.route === "owner" && r.decidedBy && r.status !== "declined") fail(403, "团队的那份是所有者定的：要撤回请找他在「等你处理」里撤回");
  if (r.kind === "definition" && (r.status === "active" || (r.status === "awaiting_check" && (await definitionLive(ctx, parse<LearnTarget | null>(r.target, null)))))) fail(409, "这个口径已经发布生效：要回到原来的口径，在本体页回滚到上一版");
  // 先占住（防两次撤回同时进来）
  const claimed = await repo(LearnItems).update({ id: r.id, status: r.status }, { status: "reverted" });
  if (!claimed.affected) fail(409, "已经撤回过了");
  try {
    await undoTarget(ctx, parse<LearnTarget | null>(r.target, null), { userId: r.userId });
    if (r.personalId) await undoTarget(ctx, { type: "personal_memory", id: r.personalId }, { userId: r.userId });
  } catch (e) {
    await repo(LearnItems).update({ id: r.id }, { status: r.status });
    throw e;
  }
}

/** 全部撤回（学的人）：能撤的都撤 */
export async function revertBatch(ctx: Context, batchId: string): Promise<LearnBatchView> {
  const rows = await batchRows(ctx, batchId);
  if (rows[0].userId !== ctx.userId) fail(403, "只有学的人能撤回");
  const view = await batchView(ctx, batchId);
  const can = new Set(view.items.filter((x) => x.canRevert).map((x) => x.id));
  for (const r of rows) if (can.has(r.id)) await revertRow(ctx, (await repo(LearnItems).findOneByOrFail({ id: r.id })) as LearnItemRow);
  return batchView(ctx, batchId);
}

// ---------------------------------------------------------------- 所有者在「等你处理」里拍板

/** 交给所有者、还没定的批（别人学的；按批分组，最早的在前） */
export async function pendingTeamBatches(ctx: Context): Promise<{ batchId: string; userId: string; sessionId: string | null; sourceName: string; sourceAssetId: string | null; createdAt: number; rows: LearnItemRow[] }[]> {
  const rows = await repo(LearnItems).find({ where: { workspaceId: ctx.workspaceId, status: "pending_owner" }, order: { createdAt: "ASC", idx: "ASC" }, take: 400 });
  const by = new Map<string, LearnItemRow[]>();
  for (const r of rows) if (r.userId !== ctx.userId) (by.get(r.batchId) ?? by.set(r.batchId, []).get(r.batchId)!).push(r);
  return [...by.values()].map((rs) => ({ batchId: rs[0].batchId, userId: rs[0].userId, sessionId: rs[0].sessionId, sourceName: rs[0].sourceName, sourceAssetId: rs[0].sourceAssetId, createdAt: Number(rs[0].createdAt), rows: rs }));
}

/** 所有者点头（ids：只记这几条；不给 = 全部还在等的）：团队那份写进去、成员自己那份收回；返回撤回要的数据 */
export async function acceptTeam(ctx: Context, batchId: string, ids?: string[], o: { now?: number } = {}): Promise<{ accepted: string[]; failed: LearnText[]; definitions: { id: string; term: string; after: string; quote: string; who: string; source: string }[] }> {
  const now = o.now ?? Date.now();
  const rows = (await batchRows(ctx, batchId)).filter((r) => r.status === "pending_owner" && (!ids || ids.includes(r.id)));
  const accepted: string[] = [];
  const failed: LearnText[] = [];
  const definitions: { id: string; term: string; after: string; quote: string; who: string; source: string }[] = [];
  for (const r of rows) {
    // 先占住（成员同时撤回、两处同时记下时只有一处能写）：没占到就跳过
    const claimed = await repo(LearnItems).update({ id: r.id, status: "pending_owner" }, { status: "accepting" });
    if (!claimed.affected) continue;
    const s = parse<Stored>(r.input, null as never);
    try {
      const { status, target } = await writeTeam(ctx, r.kind as LearnKind, s, r.title, r.after, { ctx, sessionId: r.sessionId ?? "", runId: "" });
      if (r.personalId) await undoTarget(ctx, { type: "personal_memory", id: r.personalId }, { userId: r.userId }).catch(() => {});
      await repo(LearnItems).update({ id: r.id }, { status, target: JSON.stringify(target), personalId: null, error: null, decidedBy: ctx.userId, decidedAt: now });
      accepted.push(r.id);
      if (r.kind === "definition") definitions.push({ id: r.id, term: s.input.term ?? r.title, after: r.after, quote: r.quote, who: (await userName(r.userId)) || "—", source: r.sourceName });
    } catch (e) {
      // 这一条没记下：留在清单里（写明原因），别的照常
      const err = errText(e);
      failed.push(err);
      await repo(LearnItems).update({ id: r.id }, { status: "pending_owner", error: JSON.stringify(err) });
      log.warn("learn.accept_failed", { error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    }
  }
  return { accepted, failed, definitions };
}

/** 所有者撤回点头：团队那份拿掉、成员自己那份恢复、这件事回到清单（成员已经撤回的不动） */
export async function undoAccept(ctx: Context, ids: string[]): Promise<void> {
  const rows = await repo(LearnItems).find({ where: { workspaceId: ctx.workspaceId, id: In(ids) } });
  for (const r of rows) {
    if (r.route !== "owner" || !r.decidedBy || (r.status !== "active" && r.status !== "awaiting_check")) continue;
    const claimed = await repo(LearnItems).update({ id: r.id, status: r.status }, { status: "accepting" });
    if (!claimed.affected) continue;
    try {
      await undoTarget(ctx, parse<LearnTarget | null>(r.target, null), { userId: r.userId });
    } catch (e) {
      await repo(LearnItems).update({ id: r.id }, { status: r.status });
      throw e;
    }
    const s = parse<Stored>(r.input, null as never);
    let personalId: string | null = null;
    if (s?.personalContent) personalId = await writePersonal({ ...ctx, userId: r.userId }, r.userId, s.personalContent, r.sessionId).catch(() => null);
    await repo(LearnItems).update({ id: r.id }, { status: "pending_owner", target: null, personalId, decidedBy: null, decidedAt: null });
  }
}

/** 所有者不用：成员自己那份留着（他可以自己撤回），改写成「只对你」——不再写「团队还没定」 */
export async function dismissTeam(ctx: Context, batchId: string, o: { now?: number } = {}): Promise<number> {
  const rows = (await batchRows(ctx, batchId)).filter((r) => r.status === "pending_owner");
  const { updateMemory } = await import("../memory/store.ts");
  let n = 0;
  for (const r of rows) {
    const claimed = await repo(LearnItems).update({ id: r.id, status: "pending_owner" }, { status: "declined", decidedBy: ctx.userId, decidedAt: o.now ?? Date.now() });
    if (!claimed.affected) continue;
    n++;
    if (r.personalId) {
      const s = parse<Stored>(r.input, null as never);
      await updateMemory({ workspaceId: ctx.workspaceId, userId: r.userId }, r.personalId, { content: translate(s?.locale ?? "zh", msg("learn::只对你：{text}"), { text: r.after }) }, Date.now()).catch((e) => log.warn("learn.dismiss_rewrite_failed", { error: String(e instanceof Error ? e.message : e).slice(0, 200) }));
    }
  }
  return n;
}

/** 回答用到了学来的背景信息：条目 id → 学到的那一条（来源行「学到的」，server/ontology/context/tools.ts find_context） */
export async function learnedByOids(workspaceId: string, oids: string[]): Promise<Map<string, LearnItemRow>> {
  const out = new Map<string, LearnItemRow>();
  if (!oids.length) return out;
  const rows = await repo(LearnItems).find({ where: { workspaceId, status: "active", kind: In(["strategy", "decision", "featured"]) }, order: { createdAt: "DESC" }, take: 500 });
  const want = new Set(oids);
  for (const r of rows) {
    const t = parse<LearnTarget | null>(r.target, null);
    if (t?.type !== "context") continue;
    for (const oid of [...t.inserted, ...(t.replaced ? [t.replaced.oid] : [])]) if (want.has(oid) && !out.has(oid)) out.set(oid, r);
  }
  return out;
}
