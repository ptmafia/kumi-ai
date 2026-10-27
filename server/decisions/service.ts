/**
 * 「等你处理」（决策台）服务：把各来源（./registry.ts）的事项汇成一份清单，执行拍板、撤回、「先不」，记回执（decision_receipts）。
 * 页面（GET /api/decisions）、首页「今天」那一行、对话里的「现在有什么要我决定」都读 listDecisions 的同一份结果。
 * 契约：docs/superpowers/specs/2026-10-26-decision-contract.md。
 */
import { And, IsNull, MoreThan, MoreThanOrEqual } from "typeorm";
import { repo } from "../db/data-source.ts";
import { DecisionReceipts, type DecisionReceiptRow } from "../db/entities.ts";
import { fail, id, type Context } from "../store.ts";
import { log } from "../log.ts";
import { addDays } from "../../shared/ontology/time.ts";
import { ymdInZone, zonedTime } from "../../shared/automations.ts";
import { msg } from "../../shared/i18n/index.ts";
import {
  DECISION_DEFAULT_URGENCY,
  DECISION_KINDS,
  dt,
  isDecisionKind,
  normalizeDecisionItem,
  rankDecisions,
  type DecisionDesk,
  type DecisionGap,
  type DecisionItem,
  type DecisionKind,
  type DecisionReceipt,
  type DecisionRoute,
  type DecisionText,
} from "../../shared/decisions.ts";
import { decisionSource, decisionSources } from "./registry.ts";

/** 一类来源最多等多久（超过算这次取不到，不拖住整页） */
export const DECISION_SOURCE_TIMEOUT_MS = 8_000;
/** 「先不」的保留按钮编号 */
export const DEFER_ACTION = "defer";

let loaded: Promise<unknown> | null = null;
const loadSources = () => (loaded ??= import("./sources/index.ts"));

function requireUser(ctx: Context) {
  if (ctx.apiKeyId || !ctx.userId) fail(403, "这个接口只对登录用户开放");
}

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

async function dayStart(workspaceId: string, now: number, plusDays = 0): Promise<number> {
  const { workspaceTimezone } = await import("../workspace-timezone.ts");
  const tz = await workspaceTimezone(workspaceId);
  return zonedTime(addDays(ymdInZone(now, tz), plusDays), 0, 0, tz);
}

/** 「正在重新做」的标记过了多久算这次没做完（进程中途挂掉）：回执回到上一个样子、能再点 */
export const REDO_STALE_MS = 5 * 60_000;
type ResultJson = { state?: string; redo?: boolean; at?: number; prev?: string | null; text?: DecisionText };
/** 回执上现在算数的结果：「正在重新做」时用标记里存的上一句（没过 5 分钟时不给重新做） */
function effectiveResult(raw: string | null): { raw: string | null; res: ResultJson | null; redoing: boolean } {
  const res = parse<ResultJson | null>(raw, null);
  if (res?.state !== "redoing") return { raw, res, redoing: false };
  const prev = res.prev ?? null;
  return { raw: prev, res: parse<ResultJson | null>(prev, null), redoing: Date.now() - Number(res.at ?? 0) < REDO_STALE_MS };
}

function receiptOf(r: DecisionReceiptRow): DecisionReceipt {
  const rev = parse<{ label?: DecisionText; redo?: DecisionText } | null>(r.revert, null);
  // 撤回真的做成了（结果写 done、来源没说「只是提交了评审」）才给「重新做」；正在重新做时不给
  const eff = effectiveResult(r.result);
  const res = eff.res;
  const redo = r.revertedAt != null && !eff.redoing && rev?.redo && res?.state === "done" && res.redo !== false ? rev.redo : undefined;
  return {
    id: r.id,
    itemId: r.itemId,
    kind: r.kind as DecisionKind,
    actionId: r.actionId,
    title: parse<DecisionText>(r.title, { m: "" }),
    done: parse<DecisionText>(r.done, { m: "" }),
    by: r.userId,
    at: Number(r.createdAt),
    ...(rev?.label && r.revertedAt == null ? { revertLabel: rev.label, ...(r.revertDelay ? { revertDelay: true } : {}) } : {}),
    ...(r.revertedAt != null ? { revertedAt: Number(r.revertedAt) } : {}),
    ...(redo ? { redoLabel: redo, ...(r.revertDelay ? { redoDelay: true } : {}) } : {}),
    ...(eff.raw ? { result: parse(eff.raw, undefined) } : {}),
    ...(r.until != null ? { until: Number(r.until) } : {}),
    ...(r.link ? { link: parse<DecisionRoute | undefined>(r.link, undefined) } : {}),
  };
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });

/** 现在「先不」着的事（until 还没到、没撤回） */
async function deferredIds(ctx: Context, now: number): Promise<Set<string>> {
  const rows = await repo(DecisionReceipts).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, actionId: "defer", until: MoreThan(now), revertedAt: IsNull() }, select: { itemId: true } });
  return new Set(rows.map((r) => r.itemId));
}

/** 一类来源的事项（合格的、没「先不」的）；出错 / 超时记成 gap */
async function listKind(ctx: Context, kind: DecisionKind, now: number): Promise<{ items: DecisionItem[]; gap?: DecisionGap }> {
  const src = decisionSource(kind);
  if (!src) return { items: [] };
  try {
    const raw = await withTimeout(src.list(ctx, now), DECISION_SOURCE_TIMEOUT_MS);
    const out: DecisionItem[] = [];
    for (const x of raw) {
      const n = x && x.kind === kind ? normalizeDecisionItem(x) : null;
      if (n) out.push(n);
      else log.warn("decisions.item_dropped", { kind, id: (x as { id?: unknown })?.id });
    }
    return { items: out };
  } catch (e) {
    log.warn("decisions.source_failed", { kind, error: String(e instanceof Error ? e.message : e).slice(0, 300) });
    return { items: [], gap: { kind } };
  }
}

/** 这个人现在要定的全部事（排好序）、取不到的类、今天处理过的 */
export async function listDecisions(ctx: Context, o: { now?: number } = {}): Promise<DecisionDesk> {
  requireUser(ctx);
  await loadSources();
  const now = o.now ?? Date.now();
  const kinds = decisionSources().map((s) => s.kind);
  const [lists, deferred, handled, watching, waiting] = await Promise.all([
    Promise.all(kinds.map((k) => listKind(ctx, k, now))),
    deferredIds(ctx, now),
    handledToday(ctx, now),
    watchingFor(ctx).catch(() => undefined),
    Promise.all(decisionSources().map((s) => (s.waiting ? s.waiting(ctx, now).catch(() => []) : Promise.resolve([])))).then((x) => x.flat()),
  ]);
  const seen = new Set<string>();
  const items: DecisionItem[] = [];
  for (const l of lists)
    for (const x of l.items) {
      if (deferred.has(x.id) || seen.has(x.id)) continue;
      seen.add(x.id);
      items.push(x);
    }
  const gaps = lists.flatMap((l) => (l.gap ? [l.gap] : [])).sort((a, b) => DECISION_KINDS.indexOf(a.kind) - DECISION_KINDS.indexOf(b.kind));
  const refreshIn = Math.max(0, ...decisionSources().map((s) => s.refreshIn?.(ctx) ?? 0));
  return { items: rankDecisions(items), gaps, handled, ...(watching ? { watching } : {}), ...(waiting.length ? { waiting } : {}), ...(refreshIn ? { refreshIn } : {}), at: now };
}

/** Kumi 在替你盯什么（空着也让人放心）：我建的、在跑的自动规则与自动化，我看得到的连接；都没有不给 */
async function watchingFor(ctx: Context): Promise<DecisionDesk["watching"]> {
  if (ctx.role === "viewer") return undefined;
  const { OntoRules, Automations } = await import("../db/entities.ts");
  const { listAssets } = await import("../assets/repo.ts");
  const [rules, automations, conns] = await Promise.all([
    repo(OntoRules).count({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "active" } }),
    repo(Automations).count({ where: { workspaceId: ctx.workspaceId, createdBy: ctx.userId, status: "active" } }),
    listAssets({ ...ctx, trusted: false, system: false }, { kinds: ["integration", "mcp"], withData: false }).then((l) => l.length),
  ]);
  return rules || automations || conns ? { rules, automations, connections: conns } : undefined;
}

/**
 * 有没有卡着的事（只问卡着那几类来源，都只读库）：today_brief 在首轮工具满了时会让位，有卡着的事时不让——
 * 用户问「现在有什么要我决定」时它得在（按数据判断，不按问法猜）。出错当没有。
 */
export async function hasBlockingDecisions(ctx: Context, now = Date.now()): Promise<boolean> {
  if (ctx.apiKeyId || !ctx.userId) return false;
  await loadSources();
  const kinds = decisionSources().map((x) => x.kind).filter((k) => DECISION_DEFAULT_URGENCY[k] === "blocking");
  const deferred = await deferredIds(ctx, now).catch(() => new Set<string>());
  const lists = await Promise.all(kinds.map((k) => listKind(ctx, k, now)));
  return lists.some((l) => l.items.some((x) => !deferred.has(x.id) && x.urgency === "blocking"));
}

/** 今天（工作空间时区）处理过的，最新的在前；「先不」不算处理 */
export async function handledToday(ctx: Context, now: number): Promise<DecisionReceipt[]> {
  const start = await dayStart(ctx.workspaceId, now);
  const rows = await repo(DecisionReceipts).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId, createdAt: And(MoreThanOrEqual(start), MoreThan(0)) }, order: { createdAt: "DESC" }, take: 100 });
  return rows.filter((r) => r.actionId !== DEFER_ACTION).map(receiptOf);
}

const inflight = new Set<string>();

/**
 * 拍板：这件事此刻必须还在他的清单里（重新问一次来源，不信前端传来的内容）；按钮必须存在；要写一句话的必须写了。
 * 「先不」（defer）由决策台自己记：到 deferDays 天后的 0 点（工作空间时区）之前不出现。
 */
export async function decide(ctx: Context, itemId: string, actionId: string, input?: string, o: { now?: number } = {}): Promise<DecisionReceipt> {
  requireUser(ctx);
  await loadSources();
  const now = o.now ?? Date.now();
  const kind = String(itemId).split(":")[0];
  if (!isDecisionKind(kind) || !decisionSource(kind)) fail(404, "这件事已经处理过了，或者已经不需要你定了");
  const lockKey = `${ctx.workspaceId}:${itemId}`;
  if (inflight.has(lockKey)) fail(409, "这件事正在处理，稍等一下");
  inflight.add(lockKey);
  try {
    const { items, gap } = await listKind(ctx, kind, now);
    if (gap) fail(503, "这部分暂时取不到，稍后再试");
    const item = items.find((x) => x.id === itemId);
    if (!item) fail(409, "这件事已经处理过了，或者已经不需要你定了");
    const action = item.actions.find((a) => a.id === actionId);
    if (!action || action.open) fail(400, "没有这个选项");
    const text = typeof input === "string" ? input.trim().slice(0, 2000) : "";
    if (action.input?.required && !text) fail(400, "先写一句再提交");
    const receiptId = id("dr");
    const base = { id: receiptId, workspaceId: ctx.workspaceId, userId: ctx.userId, itemId, kind, actionId, title: JSON.stringify(item.title), createdAt: now, revertedAt: null, result: null };
    if (action.id === DEFER_ACTION) {
      const until = await dayStart(ctx.workspaceId, now, Math.max(1, Math.round(action.deferDays ?? 1)));
      await repo(DecisionReceipts).insert({ ...base, done: JSON.stringify(dt(msg("decisions::先放着，到时候再出现"))), revert: JSON.stringify({ label: dt(msg("decisions::撤销")), data: null }), revertDelay: 0, until, link: item.link ? JSON.stringify(item.link) : null });
      return receiptOf((await repo(DecisionReceipts).findOneByOrFail({ id: receiptId })) as DecisionReceiptRow);
    }
    const out = await decisionSource(kind)!.decide(ctx, { item, action, ...(text ? { input: text } : {}), receiptId, now });
    const link = out.link ?? item.link;
    await repo(DecisionReceipts).insert({
      ...base,
      done: JSON.stringify(out.done),
      revert: out.revert ? JSON.stringify({ ...out.revert, ...(out.redo ? { redo: out.redo.label } : {}) }) : null,
      revertDelay: action.undo === "delay" ? 1 : 0,
      until: null,
      link: link ? JSON.stringify(link) : null,
    });
    return receiptOf((await repo(DecisionReceipts).findOneByOrFail({ id: receiptId })) as DecisionReceiptRow);
  } finally {
    inflight.delete(lockKey);
  }
}

/** 撤回一次拍板：只有拍板的人能撤；撤过的不能再撤；「先不」的撤回 = 这件事马上回到清单 */
export async function revertDecision(ctx: Context, receiptId: string, o: { now?: number } = {}): Promise<DecisionReceipt> {
  requireUser(ctx);
  await loadSources();
  const now = o.now ?? Date.now();
  const row = await repo(DecisionReceipts).findOneBy({ id: String(receiptId), workspaceId: ctx.workspaceId, userId: ctx.userId });
  if (!row) fail(404, "找不到这次处理记录");
  if (row.revertedAt != null) fail(409, "已经撤回过了");
  const rev = parse<{ label?: DecisionText; data?: unknown } | null>(row.revert, null);
  if (!rev) fail(409, "这一步不能撤回");
  // 先占住（防两次撤回同时进来）：只有 revertedAt 还空着的那次能改到
  const claimed = await repo(DecisionReceipts).update({ id: row.id, revertedAt: IsNull() }, { revertedAt: now });
  if (!claimed.affected) fail(409, "已经撤回过了");
  if (row.actionId === DEFER_ACTION) return receiptOf({ ...row, revertedAt: now });
  const src = decisionSource(row.kind as DecisionKind);
  try {
    if (!src?.revert) fail(409, "这一步不能撤回");
    const out = await src.revert(ctx, { data: rev.data, receipt: receiptOf(row), now });
    // redo: false = 这次撤回没真的做回去（例如恢复要先评审），之后不给「重新做」
    const result = JSON.stringify({ state: "done", text: out.done, at: now, ...(out.redo === false ? { redo: false } : {}) });
    await repo(DecisionReceipts).update({ id: row.id }, { result });
    return receiptOf({ ...row, revertedAt: now, result });
  } catch (e) {
    await repo(DecisionReceipts).update({ id: row.id }, { revertedAt: null });
    throw e;
  }
}

/**
 * 撤回之后又要再做一次（p2「又要暂停」）：只有拍板的人、只有撤回成功过的、来源给过 redo 的；先占住（同时点两次只做一次），
 * 来源按撤回时那份 data 再做一次，回执回到「已执行」（新的结果与撤回方式，时间写这一次）。出错时回执原样（仍是撤回过的，还能再点）。
 */
export async function redoDecision(ctx: Context, receiptId: string, o: { now?: number } = {}): Promise<DecisionReceipt> {
  requireUser(ctx);
  await loadSources();
  const now = o.now ?? Date.now();
  const row = await repo(DecisionReceipts).findOneBy({ id: String(receiptId), workspaceId: ctx.workspaceId, userId: ctx.userId });
  if (!row) fail(404, "找不到这次处理记录");
  const rev = parse<{ label?: DecisionText; data?: unknown; redo?: DecisionText } | null>(row.revert, null);
  const src = decisionSource(row.kind as DecisionKind);
  const eff = effectiveResult(row.result);
  const res = eff.res;
  if (eff.redoing) fail(409, "这件事正在处理，稍等一下");
  if (row.revertedAt == null || !rev?.redo || !src?.redo || res?.state !== "done" || res.redo === false) fail(409, "这一步现在不用重新做");
  // 先占住：revertedAt 留着、结果写成「正在重新做」并存下上一句（别处看到的仍是上一句）——另一个标签页里旧的「恢复原样」（按 revertedAt 为空占）
  // 和第二次重新做都进不来；进程中途挂掉时过 5 分钟当作没做完（effectiveResult），能再点
  const claimed = await repo(DecisionReceipts).update({ id: row.id, revertedAt: row.revertedAt!, result: row.result! }, { result: JSON.stringify({ state: "redoing", at: Date.now(), prev: eff.raw }) });
  if (!claimed.affected) fail(409, "这件事正在处理，稍等一下");
  try {
    const out = await src!.redo!(ctx, { data: rev!.data, receipt: receiptOf(row), now });
    const patch = { done: JSON.stringify(out.done), revert: out.revert ? JSON.stringify({ ...out.revert, redo: rev!.redo }) : null, createdAt: now, revertedAt: null, result: null };
    await repo(DecisionReceipts).update({ id: row.id }, patch);
    return receiptOf({ ...row, ...patch, revertedAt: null, result: null });
  } catch (e) {
    await repo(DecisionReceipts).update({ id: row.id }, { result: eff.raw });
    throw e;
  }
}

/**
 * 来源在拍板之后补写结果（「补上」之后后台建好了 / 没建成）：这一行显示「✓ 已补上」或没建成的原因。
 * 不检查权限（由来源在自己的后台流程里调用），只按回执编号与工作空间找。
 */
export async function noteDecisionResult(workspaceId: string, receiptId: string, state: "done" | "failed", text: DecisionText, at = Date.now()): Promise<void> {
  await repo(DecisionReceipts).update({ id: receiptId, workspaceId }, { result: JSON.stringify({ state, text, at }) });
}
