/**
 * 缺什么自己提（流 g，docs/superpowers/specs/2026-10-26-g-design.md）：记一笔、数门槛、列出过了门槛的前 3 条。
 *
 * 记从哪来（都是这里的 recordSuggestion）：
 *   - report_ontology_gap 的新种类（模型声明：connection / action / dashboard / report / skill，server/ontology/tools.ts）；
 *   - 回答下面「X 的数据还没接入」那一刻（server/engine/connect-first.ts offerMissing，平台是专名，不让模型多调一次）；
 *   - 本体动作因为集成里缺写动作被拦下那一刻（server/ontology/tools.ts）；
 *   - 「学一下」读到材料依赖它（流 l 调 proposeSuggestion，算明说想要）。
 * 只存叫法、人、会话、运行、时间，不存原话。开工、核对、撤回在 ./fill.ts；「等你处理」的来源在 server/decisions/sources/suggestion.ts。
 */
import { In, MoreThanOrEqual } from "typeorm";
import { repo, isUniqueViolation } from "../db/data-source.ts";
import { SuggestionHits, Suggestions, type SuggestionRow } from "../db/entities.ts";
import { id, type Context } from "../store.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { GAP_TERM_MAX, GAP_WINDOW_DAYS } from "../../shared/ontology/gaps.ts";
import { PLATFORM_NAMES } from "../../shared/platform-names.ts";
import { STANDARD_PLATFORMS, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import type { SuggestionLineView } from "../../shared/suggestions.ts";
import type { DecisionText } from "../../shared/decisions.ts";
import { isEligible, SUGGEST_MAX_OPEN, SUGGEST_COOLDOWN_DAYS, suggestionFacts, type SuggestionDetail, type SuggestionFacts, type SuggestionKind } from "../../shared/suggestions.ts";

const DAY = 86_400_000;
const NEED_MAX = 200;

export type SuggestionWhere = { workspaceId: string; userId: string; sessionId: string; runId: string };
export type SuggestionEvent = {
  kind: SuggestionKind;
  term: string;
  need?: string;
  platform?: string;
  integrationId?: string;
  integrationName?: string;
  actionTitle?: string;
  /** 明说想要（模型声明 wish，或「学一下」） */
  wished?: boolean;
  via?: SuggestionDetail["via"];
};

export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return (s ? JSON.parse(s) : fallback) ?? fallback;
  } catch {
    return fallback;
  }
};
export const detailOf = (r: Pick<SuggestionRow, "detail" | "term">): SuggestionDetail => ({ term: r.term, ...parseJson<Partial<SuggestionDetail>>(r.detail, {}) });

/** 话里点名的标准平台（按专名表认，任何语言写法一样）；认不出 null。只认有内置模板 / 授权的平台：Kumi 建得出来的才提 */
export function standardPlatformOf(term: string): StandardPlatform | null {
  const t = String(term ?? "");
  if (!t.trim()) return null;
  const direct = t.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (Object.hasOwn(STANDARD_PLATFORMS, direct)) return direct as StandardPlatform;
  for (const p of PLATFORM_NAMES) if (p.standard && (p.re.test(t) || p.loose?.test(t))) return p.standard;
  return null;
}

/** 同一件事的键：连接按平台；动作按集成（或平台）+ 操作；其余按叫法规范化 */
function keyOf(e: SuggestionEvent, platform: StandardPlatform | null): string {
  if (e.kind === "connection") return platform ?? "";
  if (e.kind === "action") return `${e.integrationId || platform || ""}:${normalizeText(e.actionTitle || e.term)}`;
  return normalizeText(e.term);
}

/**
 * 记一笔（每次运行同一件事只算一次）。返回建议 id 与现在的状态；不记的（认不出平台、叫法为空、不再提、已补上）返回 null。
 * 先不着（冷却中）只累计次数；过了冷却再碰到从头算（since = now，清掉「想要」）。失败由调用方吞掉，不影响回答。
 */
export async function recordSuggestion(w: SuggestionWhere, e: SuggestionEvent, now = Date.now()): Promise<{ id: string; status: string } | null> {
  const term = String(e.term ?? "").trim().slice(0, GAP_TERM_MAX);
  if (!term || !w.workspaceId || !w.userId) return null;
  const platform = e.kind === "connection" || e.kind === "action" ? ((e.platform && Object.hasOwn(STANDARD_PLATFORMS, e.platform) ? (e.platform as StandardPlatform) : null) ?? standardPlatformOf(term)) : null;
  if (e.kind === "connection" && !platform) return null;
  if (e.kind === "action" && !platform && !e.integrationId) return null;
  const key = keyOf(e, platform).slice(0, 255);
  if (!key || key === ":") return null;
  const add: Partial<SuggestionDetail> = {};
  if (platform) add.platform = platform;
  if (e.integrationId) add.integrationId = String(e.integrationId).slice(0, 80);
  if (e.integrationName) add.integrationName = String(e.integrationName).slice(0, 120);
  if (e.actionTitle) add.actionTitle = String(e.actionTitle).slice(0, 80);
  if (e.need?.trim()) add.need = e.need.trim().slice(0, NEED_MAX);
  if (e.via?.title) add.via = { kind: "learn", title: String(e.via.title).slice(0, 120), ...(e.via.sessionId ? { sessionId: e.via.sessionId } : {}) };
  const where = { workspaceId: w.workspaceId, kind: e.kind, key };
  const rows = repo(Suggestions);
  let row: SuggestionRow | null = null;
  for (let attempt = 0; attempt < 2 && !row; attempt++) {
    row = await rows.findOne({ where });
    if (row) break;
    try {
      const sid = id("sg");
      await rows.insert({ id: sid, ...where, term, detail: JSON.stringify(add), wishedBy: e.wished ? w.userId : null, status: "open", until: null, since: now, fillSessionId: null, receiptId: null, decidedBy: null, decidedAt: null, doneAt: null, result: null, firstSeenAt: now, lastSeenAt: now });
      row = await rows.findOneByOrFail({ id: sid });
      await addHit(row.id, w, now);
      return { id: row.id, status: row.status };
    } catch (err) {
      if (!(isUniqueViolation(err) && attempt === 0)) throw err;
    }
  }
  const r = row!;
  if (r.status === "muted") return null;
  // 补上了的又碰到：先看建出来的还在不在（连接断了、看板删了就从头算）；还在就不记
  if (r.status === "done") {
    const { stillFilled } = await import("./fill.ts");
    if (await stillFilled(r)) return null;
  }
  const patch: Partial<SuggestionRow> = { lastSeenAt: now };
  const prev = parseJson<Partial<SuggestionDetail>>(r.detail, {});
  if (r.status === "done") {
    Object.assign(patch, { status: "open", until: null, since: now, wishedBy: e.wished ? w.userId : null, receiptId: null, decidedBy: null, decidedAt: null, doneAt: null, fillSessionId: null, result: null, detail: JSON.stringify({ ...add, ...prev, ...(add.integrationId ? { integrationId: add.integrationId } : {}) }) });
  } else if (r.status === "dismissed" && (r.until ?? 0) <= now) {
    Object.assign(patch, { status: "open", until: null, since: now, wishedBy: e.wished ? w.userId : null, term, detail: JSON.stringify({ ...prev, ...add }) });
  } else {
    if (e.wished && !r.wishedBy) patch.wishedBy = w.userId;
    // 先记下的「要做成什么样」不被后来别人的说法覆盖；平台、集成这类结构字段以最新的为准
    const merged = { ...prev, ...add, ...(prev.need ? { need: prev.need } : {}), ...(prev.via ? { via: prev.via } : {}) };
    if (JSON.stringify(merged) !== JSON.stringify(prev)) patch.detail = JSON.stringify(merged);
  }
  await rows.update({ id: r.id, workspaceId: w.workspaceId }, patch);
  await addHit(r.id, w, now);
  return { id: r.id, status: String(patch.status ?? r.status) };
}

async function addHit(suggestionId: string, w: SuggestionWhere, now: number): Promise<void> {
  try {
    await repo(SuggestionHits).insert({ id: id("sgh"), workspaceId: w.workspaceId, suggestionId, sessionId: w.sessionId || "", runId: w.runId, userId: w.userId, at: now });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
}

/**
 * 「学一下」读到材料依赖还没有的数据 / 看板 / 报告 / 技能（流 l 调，设计 §7）：算明说想要（一次就提），记下出处。
 * ctx = 发起学一下的人。认不出 / 不再提 / 已补上的返回 null。
 */
export async function proposeSuggestion(ctx: Context, e: Omit<SuggestionEvent, "wished"> & { via: NonNullable<SuggestionEvent["via"]> }, now = Date.now()): Promise<{ id: string; status: string; eligible: boolean } | null> {
  const r = await recordSuggestion({ workspaceId: ctx.workspaceId, userId: ctx.userId, sessionId: e.via.sessionId ?? "", runId: `learn:${id("l")}` }, { ...e, wished: true }, now);
  if (!r) return null;
  const open = await openSuggestions(ctx.workspaceId, now, { limit: 1000 });
  return { ...r, eligible: open.some((x) => x.row.id === r.id) };
}

export type OpenSuggestion = { row: SuggestionRow; detail: SuggestionDetail; facts: SuggestionFacts; hits: { userId: string; sessionId: string; runId: string; at: number }[] };

/** 这些建议这一轮（since 之后）的命中（最近 30 天内） */
export async function hitsOf(workspaceId: string, rows: SuggestionRow[], now: number) {
  if (!rows.length) return new Map<string, OpenSuggestion["hits"]>();
  const hits = await repo(SuggestionHits).find({ where: { workspaceId, suggestionId: In(rows.map((r) => r.id)), at: MoreThanOrEqual(now - GAP_WINDOW_DAYS * DAY) }, order: { at: "ASC" } });
  const since = new Map(rows.map((r) => [r.id, Math.max(r.since, now - GAP_WINDOW_DAYS * DAY)]));
  const out = new Map<string, OpenSuggestion["hits"]>();
  for (const h of hits) {
    if (h.at < (since.get(h.suggestionId) ?? 0)) continue;
    const list = out.get(h.suggestionId) ?? [];
    list.push({ userId: h.userId, sessionId: h.sessionId, runId: h.runId, at: Number(h.at) });
    out.set(h.suggestionId, list);
  }
  return out;
}

/** 过了门槛的建议，按「次数 × 人数」排，最多 3 条（o.limit 只给内部判断用） */
export async function openSuggestions(workspaceId: string, now = Date.now(), o: { limit?: number } = {}): Promise<OpenSuggestion[]> {
  const rows = await repo(Suggestions).find({ where: { workspaceId, status: In(["open", "failed"]), lastSeenAt: MoreThanOrEqual(now - GAP_WINDOW_DAYS * DAY) } });
  const hits = await hitsOf(workspaceId, rows, now);
  const out: OpenSuggestion[] = [];
  for (const r of rows) {
    const h = hits.get(r.id) ?? [];
    const facts = suggestionFacts(h, now, Number(r.since));
    if (!facts.total || !isEligible(r, facts, now)) continue;
    out.push({ row: r, detail: detailOf(r), facts, hits: h });
  }
  const raw = (x: OpenSuggestion) => Math.max(1, x.facts.week) * Math.max(1, x.facts.users) + (x.row.wishedBy ? 1 : 0);
  return out.sort((a, b) => raw(b) - raw(a) || Number(b.row.lastSeenAt) - Number(a.row.lastSeenAt) || (a.row.id < b.row.id ? -1 : 1)).slice(0, o.limit ?? SUGGEST_MAX_OPEN);
}

/** 先不：冷却到 now + 30 天 */
export const cooldownUntil = (now: number) => now + SUGGEST_COOLDOWN_DAYS * DAY;

/**
 * 对话里那一行（会话详情 runs[].suggestions，设计 §5）：这个会话碰到过的建议，挂在最近碰到它的那一轮。
 * 没过门槛的不写；所有者先不 / 不再提的，所有者自己不写、别人写一句「这次先不补」；所有者的连接类「已提」不写（回答下面已有「连接 X」）；
 * 搭建会话、行内「停下」只给拍板的那个人；「现在补上」带上与「等你处理」同一份三行（补上之后 / 你要做的 / 花多少），条件不够时不给。出错不影响会话详情。
 */
export async function suggestionLinesFor(ctx: Context, sessionId: string, now = Date.now()): Promise<Map<string, SuggestionLineView[]>> {
  const out = new Map<string, SuggestionLineView[]>();
  const hits = await repo(SuggestionHits).find({ where: { workspaceId: ctx.workspaceId, sessionId }, order: { at: "ASC" } });
  if (!hits.length) return out;
  const latest = new Map<string, string>();
  for (const h of hits) latest.set(h.suggestionId, h.runId);
  const load = () => repo(Suggestions).find({ where: { workspaceId: ctx.workspaceId, id: In([...latest.keys()]) } });
  let rows = await load();
  // 正在补的：只核对这个会话碰到的这几条（授权填好、自动发布后不一定有新的一轮），回到这个会话就能看到「已补上」
  if (rows.some((r) => r.status === "building")) {
    const { reconcileSuggestions } = await import("./fill.ts");
    await reconcileSuggestions(ctx.workspaceId, now, { rows });
    rows = await load();
  }
  const isOwner = ctx.role === "owner";
  const { Memberships, Users } = await import("../db/entities.ts");
  const owners = await repo(Memberships).find({ where: { workspaceId: ctx.workspaceId, role: "owner" }, select: { userId: true } });
  const ids = [...new Set([...owners.map((o) => o.userId), ...rows.flatMap((r) => [r.decidedBy, r.wishedBy]).filter((x): x is string => !!x)])];
  const users = ids.length ? await repo(Users).find({ where: { id: In(ids) }, select: { id: true, name: true, email: true } }) : [];
  const nameOf = (uid: string) => {
    if (uid === ctx.userId) return "";
    const u = users.find((x) => x.id === uid);
    return u?.name || u?.email?.split("@")[0] || "—";
  };
  const open = new Map((await openSuggestions(ctx.workspaceId, now)).map((x) => [x.row.id, x]));
  const { suggestionSubject } = await import("../../shared/suggestions.ts");
  const { fillable, offerOf } = await import("./copy.ts");
  for (const r of rows) {
    const o = open.get(r.id);
    const state: SuggestionLineView["state"] | null =
      r.status === "building" ? "building" : r.status === "done" ? "done" : r.status === "failed" ? "failed" : o ? "proposed" : (r.status === "dismissed" || r.status === "muted") && !isOwner && r.decidedBy ? "declined" : null;
    if (!state) continue;
    if (state === "proposed" && isOwner && r.kind === "connection") continue;
    const d = detailOf(r);
    const res = parseJson<{ reason?: DecisionText; automationId?: string; appId?: string }>(r.result, {});
    const mine = !!r.decidedBy && r.decidedBy === ctx.userId;
    const offer = isOwner && (state === "proposed" || state === "failed") && o && fillable(r.kind as SuggestionKind, d) ? await offerOf(ctx, r.kind as SuggestionKind, d, now) : null;
    const line: SuggestionLineView = {
      id: r.id,
      itemId: `suggestion:${r.id}`,
      kind: r.kind as SuggestionKind,
      ...(r.kind === "connection" && d.platform ? { platform: d.platform } : {}),
      state,
      subject: suggestionSubject(r.kind as SuggestionKind, d),
      owners: owners.map((x) => nameOf(x.userId)).filter(Boolean),
      week: o?.facts.week ?? 0,
      ...(r.wishedBy ? { wishedBy: nameOf(r.wishedBy) } : {}),
      ...(r.decidedBy && state !== "proposed" ? { by: nameOf(r.decidedBy) } : {}),
      ...(state === "done" && r.doneAt ? { at: Number(r.doneAt) } : state === "building" && r.decidedAt ? { at: Number(r.decidedAt) } : {}),
      ...(mine && r.fillSessionId && (state === "building" || state === "failed") ? { fillSessionId: r.fillSessionId } : {}),
      ...(mine && state === "building" && r.receiptId ? { receiptId: r.receiptId } : {}),
      ...(state === "done" && res.automationId ? { target: { name: "automation" as const, id: res.automationId } } : state === "done" && res.appId ? { target: { name: "app" as const, id: res.appId } } : state === "building" && mine && res.automationId ? { target: { name: "automation" as const, id: res.automationId } } : {}),
      ...(state === "failed" && res.reason && isOwner ? { reason: res.reason } : {}),
      ...(state === "failed" && isOwner && res.automationId ? { target: { name: "automation" as const, id: res.automationId } } : {}),
      canFill: !!offer?.canFill,
      ...(offer?.canFill ? { offer: { after: offer.after, todo: offer.todo, cost: offer.cost } } : {}),
    };
    const runId = latest.get(r.id)!;
    out.set(runId, [...(out.get(runId) ?? []), line]);
  }
  return out;
}

/** 「不再提」的建议（设置 → 个性化 → 不再提的建议；只给所有者） */
export async function mutedSuggestions(ctx: Context): Promise<{ id: string; kind: SuggestionKind; title: import("../../shared/decisions.ts").DecisionText; at: number }[]> {
  if (ctx.role !== "owner") {
    const { fail } = await import("../store.ts");
    fail(403, "只有所有者能管理建议补上");
  }
  const { suggestionTitle } = await import("../../shared/suggestions.ts");
  const rows = await repo(Suggestions).find({ where: { workspaceId: ctx.workspaceId, status: "muted" }, order: { decidedAt: "DESC" }, take: 100 });
  return rows.map((r) => ({ id: r.id, kind: r.kind as SuggestionKind, title: suggestionTitle(r.kind as SuggestionKind, detailOf(r)), at: Number(r.decidedAt ?? r.lastSeenAt) }));
}

/** 恢复一条「不再提」：从头算（再碰到、过了门槛才提） */
export async function unmuteSuggestion(ctx: Context, sid: string, now = Date.now()): Promise<{ ok: true }> {
  const { fail } = await import("../store.ts");
  if (ctx.role !== "owner") fail(403, "只有所有者能管理建议补上");
  const r = await repo(Suggestions).update({ id: sid, workspaceId: ctx.workspaceId, status: "muted" }, { status: "open", since: now, until: null, wishedBy: null, decidedBy: null, decidedAt: null });
  if (!r.affected) fail(404, "这条建议已经不在了");
  return { ok: true };
}
