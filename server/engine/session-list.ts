// 会话列表（规模化审查 S-04 / S-05 / S-10，docs/product-review/2026-10-08-scale-review.md）：
//   GET /sessions          游标分页；按类型（默认只列真实会话）、归档、Agent 筛选；按名称与最后一次提问搜索；第一页带总数
//   GET /sessions/active   运行中轮询的轻量接口：只返回正在运行的会话、运行状态与等你处理的数（侧栏「等你处理 N」据此算出）
//   bootstrap              只带「最近」（真实会话、未归档、最近 30 个）与运行中的会话
// 未读（运行状态）：会话行带 unread（最近一次运行结束在我的已读点之后），bootstrap 与 /sessions/active 带未读会话数（server/engine/session-reads.ts）
// 可见性 = 会话资产的权限（自己的 + 分享给我的 + 所在目录分享给我的；工作空间所有者也看不到别人的私有会话），
// 与 server/assets/query.ts 是同一套规则的 SQL；当前页再用 visibleConversations 精确核对一遍（两道保险）。
import { parseSessionBuild } from "../../shared/assistant.ts";
import { sessionPreview } from "../../shared/session-preview.ts";
import type { SessionBuild } from "../../shared/types.ts";
import type { SelectQueryBuilder } from "typeorm";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Actions, Runs, Sessions, type SessionRow } from "../db/entities.ts";
import { fail, now, type Context } from "../store";
import { visibleConversations } from "../assets/repo";
import { workspaceRedactor } from "../redact";
import { SESSION_KINDS, type SessionKind } from "../../shared/session-kind.ts";
import { readPoints } from "./session-reads.ts";

export type SessionListFilter = {
  kinds: readonly SessionKind[];
  /** true = 只列已归档；false = 只列未归档；null = 都列 */
  archived: boolean | null;
  agentId?: string;
  q?: string;
  ids?: string[];
};

/** 对外的会话行（shared/types.ts 的 Session）：archived 是 0/1；运行中的带运行状态与等你处理的数（侧边栏「等你处理」用） */
export type ListedSession = {
  id: string;
  agentId: string;
  name: string;
  archived: number;
  activeRun: string | null;
  activeRunStatus?: string | null;
  /** 等你处理的确认与提问数（这个会话里运行中的运行，含子 Agent 的） */
  pendingCount?: number;
  createdAt: number;
  updatedAt: number;
  appRef: string | null;
  kind: SessionKind;
  lastPreview: string | null;
  /** 最近一次运行在我上次打开之后才结束（只在 true 时出现；从没打开过的会话不算） */
  unread?: true;
  /** 搭建模式标记（server/engine/build-modes.ts）：会话列表显示「搭建 · X」；没搭建过的会话没有 */
  build?: SessionBuild;
};

const COLUMNS = ["id", "agentId", "name", "archived", "activeRun", "createdAt", "updatedAt", "appRef", "kind", "lastPreview", "lastFinishedAt", "build"] as const;
const VISIBLE = ["view", "edit"];
const likePattern = (q: string) => `%${q.toLowerCase().replace(/[!%_]/g, (c) => "!" + c)}%`;

/** sessions s 连上会话资产 a，按筛选与可见性缩小范围（不排序、不分页） */
function base(ctx: Context, f: SessionListFilter): SelectQueryBuilder<SessionRow> {
  const qb = repo(Sessions)
    .createQueryBuilder("s")
    .innerJoin("assets", "a", "a.id = s.id AND a.workspaceId = s.workspaceId")
    .where("s.workspaceId = :ws", { ws: ctx.workspaceId })
    .andWhere("a.deletedAt IS NULL")
    .andWhere("a.kind = 'conversation'");
  if (f.kinds.length < SESSION_KINDS.length) qb.andWhere("s.kind IN (:...kinds)", { kinds: f.kinds.length ? [...f.kinds] : ["-"] });
  // 布尔字面量两种数据库都认（better-sqlite3 不能绑定布尔参数，pg 的布尔列不能和整数比较）
  if (f.archived !== null) qb.andWhere(`s.archived = ${f.archived ? "TRUE" : "FALSE"}`);
  if (f.agentId) qb.andWhere("s.agentId = :agentId", { agentId: f.agentId });
  if (f.ids) qb.andWhere("s.id IN (:...ids)", { ids: f.ids.length ? f.ids : ["-"] });
  const q = f.q?.trim();
  if (q) qb.andWhere("(LOWER(s.name) LIKE :q ESCAPE '!' OR LOWER(s.lastPreview) LIKE :q ESCAPE '!')", { q: likePattern(q) });
  if (ctx.agentScope?.length) qb.andWhere("s.agentId IN (:...agentScope)", { agentScope: ctx.agentScope });
  if (ctx.system) return qb;
  // 自己的；或者本会话 / 所在目录对我有授权、目录归我、对全员可见（asset_paths 含自身 depth 0）
  const me = ctx.userId || "-";
  const shared = qb
    .subQuery()
    .select("1")
    .from("asset_paths", "p")
    .innerJoin("assets", "f", "f.id = p.ancestorId")
    .leftJoin("asset_grants", "g", "g.assetId = p.ancestorId AND g.userId = :me")
    .where("p.assetId = a.id")
    .andWhere("(f.ownerId = :me OR g.userId IS NOT NULL OR f.visibility IN (:...visible))")
    .getQuery();
  qb.andWhere(`(a.ownerId = :me OR EXISTS ${shared})`, { me, visible: VISIBLE });
  return qb;
}

type Cursor = { u: number; id: string };
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decodeCursor(s: string | null | undefined): Cursor | null {
  if (!s) return null;
  try {
    const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    if (Number.isFinite(c.u) && typeof c.id === "string") return c;
  } catch {
    /* 落到下面报错 */
  }
  fail(400, "翻页参数无效，请刷新后重试");
}

/** 行 → 对外形状：最后一次提问按工作空间的密钥脱敏（与会话详情一致）；运行中的补上运行状态 */
async function wire(ctx: Context, rows: SessionRow[]): Promise<ListedSession[]> {
  if (!rows.length) return [];
  const hide = await workspaceRedactor(ctx.workspaceId);
  const runIds = rows.map((r) => r.activeRun).filter((x): x is string => !!x);
  const status = new Map<string, string>();
  if (runIds.length)
    for (const r of await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, id: In(runIds) }, select: { id: true, status: true } })) status.set(r.id, r.status);
  // 在等人的会话：数一下等你处理的确认与提问（这个会话里还在跑的运行上的，含子 Agent 的）——侧栏「等你处理 N」与会话里的运行状态条同一个数
  // 只数我发起的运行：别人发起的运行在等的确认只有他能处理（安全复审 K，approval.ts decideApproval）
  const { runInitiator } = await import("./approval.ts");
  const waitingIds: string[] = [];
  /** 在等别人处理的会话：pendingCount 明确给 0（前端不再按 1 算） */
  const othersWaiting = new Set<string>();
  for (const r of rows)
    if (r.activeRun && status.get(r.activeRun) === "awaiting_approval") {
      if ((await runInitiator(ctx.workspaceId, r.activeRun).catch(() => null)) === ctx.userId) waitingIds.push(r.id);
      else othersWaiting.add(r.id);
    }
  const pending = new Map<string, number>();
  if (waitingIds.length)
    for (const r of await repo(Actions)
      .createQueryBuilder("x")
      .innerJoin("runs", "r", "r.id = x.runId")
      .select("r.sessionId", "sessionId")
      .addSelect("COUNT(*)", "n")
      .where("x.workspaceId = :ws", { ws: ctx.workspaceId })
      .andWhere("x.status IN (:...st)", { st: ["awaiting_approval", "awaiting_input"] })
      .andWhere("r.status IN (:...rs)", { rs: ["running", "awaiting_approval"] })
      .andWhere("r.sessionId IN (:...ids)", { ids: waitingIds })
      .groupBy("r.sessionId")
      .getRawMany<{ sessionId: string; n: string | number }>())
      pending.set(r.sessionId, Number(r.n));
  // 未读：有已读记录、且最近一次运行结束在已读点之后（没有记录 = 从没打开过，不亮）
  const reads = await readPoints(ctx.userId, rows.filter((r) => r.lastFinishedAt != null).map((r) => r.id));
  const isUnread = (r: SessionRow) => r.lastFinishedAt != null && reads.has(r.id) && Number(r.lastFinishedAt) > reads.get(r.id)!;
  return rows.map((r) => ({
    id: r.id,
    agentId: r.agentId,
    name: r.name,
    archived: r.archived ? 1 : 0,
    activeRun: r.activeRun,
    ...(r.activeRun ? { activeRunStatus: status.get(r.activeRun) ?? null } : {}),
    ...(pending.has(r.id) ? { pendingCount: pending.get(r.id) } : othersWaiting.has(r.id) ? { pendingCount: 0 } : {}),
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    appRef: r.appRef,
    kind: (SESSION_KINDS as readonly string[]).includes(r.kind) ? (r.kind as SessionKind) : "conversation",
    lastPreview: r.lastPreview ? String(hide(sessionPreview(r.lastPreview))) || null : null,
    ...(isUnread(r) ? { unread: true as const } : {}),
    ...((b) => (b ? { build: b } : {}))(parseSessionBuild(r.build ?? null)),
  }));
}

/** 未读会话数（侧栏「最近」的提示）：自己看得到的真实会话、未归档，最近一次运行结束在我的已读点之后。一条 SQL */
export async function unreadSessionCount(ctx: Context): Promise<number> {
  if (!ctx.userId) return 0;
  return base(ctx, { kinds: ["conversation"], archived: false })
    .innerJoin("session_reads", "sr", "sr.sessionId = s.id AND sr.userId = :reader", { reader: ctx.userId })
    .andWhere("s.lastFinishedAt > sr.readAt")
    .getCount();
}

/** 一页会话（按最近活动倒序）；没有游标（第一页）时带总数 */
export async function listSessions(
  ctx: Context,
  f: SessionListFilter,
  o: { cursor?: string | null; limit: number; withTotal?: boolean },
): Promise<{ items: ListedSession[]; nextCursor: string | null; total?: number }> {
  const cursor = decodeCursor(o.cursor);
  const qb = base(ctx, f).select(COLUMNS.map((c) => `s.${c}`));
  if (cursor) qb.andWhere("(s.updatedAt < :cu OR (s.updatedAt = :cu AND s.id < :cid))", { cu: cursor.u, cid: cursor.id });
  const rows = await qb.orderBy("s.updatedAt", "DESC").addOrderBy("s.id", "DESC").take(o.limit + 1).getMany();
  const page = rows.slice(0, o.limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > o.limit && last ? encodeCursor({ u: Number(last.updatedAt), id: last.id }) : null;
  // 第二道保险：当前页按资产权限精确核对（SQL 与 acl.ts 的内存规则是同一套）
  const ok = ctx.system ? null : await visibleConversations(ctx, page.map((r) => r.id));
  const items = await wire(ctx, ok ? page.filter((r) => ok.has(r.id)) : page);
  const total = (o.withTotal ?? !cursor) ? await base(ctx, f).getCount() : undefined;
  return { items, nextCursor, ...(total !== undefined ? { total } : {}) };
}

/** 正在运行的会话（任何类型，自己看得到的）：侧边栏「等你处理」、轮询是否继续、Agent 能否删除 */
export async function activeSessions(ctx: Context): Promise<ListedSession[]> {
  const rows = await base(ctx, { kinds: SESSION_KINDS, archived: null })
    .select(COLUMNS.map((c) => `s.${c}`))
    .andWhere("s.activeRun IS NOT NULL")
    .orderBy("s.updatedAt", "DESC")
    .addOrderBy("s.id", "DESC")
    .take(200)
    .getMany();
  const ok = ctx.system ? null : await visibleConversations(ctx, rows.map((r) => r.id));
  return wire(ctx, ok ? rows.filter((r) => ok.has(r.id)) : rows);
}

/**
 * 近 days 天每个 Agent 的顶层运行次数（Agent 列表的「近 7 天 n 次运行」），只数自己看得到的会话。
 * 按运行实际回答的 Agent（runs.agentId）算：会话里 @ 点名的回答记在被点名的 Agent 名下（at-agent 设计 §3.6）。
 */
export async function agentRunCounts(ctx: Context, days = 7): Promise<Record<string, number>> {
  const qb = base(ctx, { kinds: SESSION_KINDS, archived: null })
    .innerJoin("runs", "r", "r.sessionId = s.id")
    .andWhere("r.createdAt >= :since", { since: now() - days * 86400_000 })
    .andWhere("r.parentRunId IS NULL")
    .andWhere("r.agentId <> ''")
    .select("r.agentId", "agentId")
    .addSelect("COUNT(*)", "n")
    .groupBy("r.agentId");
  const out: Record<string, number> = {};
  for (const r of await qb.getRawMany<{ agentId: string; n: string | number }>()) out[r.agentId] = Number(r.n);
  return out;
}

/** 查询串 → 筛选。kind：逗号分隔或 all，默认 conversation；archived：0 / 1 / all，默认 0 */
export function sessionFilterFrom(url: URL): { filter: SessionListFilter; cursor: string | null; limit: number } {
  const kindParam = url.searchParams.get("kind") || "conversation";
  const kinds = kindParam === "all" ? [...SESSION_KINDS] : kindParam.split(",").filter(Boolean);
  if (!kinds.length || kinds.some((k) => !(SESSION_KINDS as readonly string[]).includes(k))) fail(400, "会话类型不正确");
  const a = url.searchParams.get("archived") ?? "0";
  if (!["0", "1", "all"].includes(a)) fail(400, "archived 只能是 0、1 或 all");
  const ids = url.searchParams.get("ids");
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
  return {
    filter: {
      kinds: kinds as SessionKind[],
      archived: a === "all" ? null : a === "1",
      agentId: url.searchParams.get("agentId") || undefined,
      q: (url.searchParams.get("q") || "").slice(0, 200) || undefined,
      ...(ids !== null ? { ids: ids.split(",").filter(Boolean).slice(0, 100) } : {}),
    },
    cursor: url.searchParams.get("cursor"),
    limit,
  };
}

/** 每个 Agent 最近一次真实会话（kind = conversation）的活动时间，只数自己看得到的：Agent 列表「最近使用」排序 */
export async function agentLastUsedAt(ctx: Context): Promise<Record<string, number>> {
  const rows = await base(ctx, { kinds: ["conversation"], archived: null })
    .select("s.agentId", "agentId")
    .addSelect("MAX(s.updatedAt)", "at")
    .groupBy("s.agentId")
    .getRawMany<{ agentId: string; at: string | number }>();
  const out: Record<string, number> = {};
  for (const r of rows) out[r.agentId] = Number(r.at);
  return out;
}
