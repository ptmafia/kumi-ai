// 个人记忆的数据层（设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md §3、§6）：
//   - 开关：工作空间整体开关（workspaces.settings.personalMemory.enabled，默认开，所有者改）× 每人的「记忆」「参考聊天记录」（memberships 两列）；
//   - 「关于你」的增删改查：一律按 (workspaceId, userId = 本人) 过滤——别人（包括管理员）读不到；
//   - 写入都过 shared/personal-memory.ts 的规则（不记的内容：格式规则 + 模型声明的 flags）与去重：定义同一个说法的、同类里相似度 ≥ 0.6 的
//     当作同一件事，新的覆盖旧的、来源换成这次；
//   - 结构（kind、term / aliases / rule，语言无关设计 3.1）存在 kind / structure 两列，提示与快速通道按它匹配（memoryEntryOf）；
//   - 审计只记开关切换与清空，不记内容。
import { In, IsNull } from "typeorm";
import { getDataSource, repo, tx } from "../db/data-source.ts";
import { Assets, Memberships, SessionDigests, Sessions, UserMemories, Workspaces, type UserMemoryRow } from "../db/entities.ts";
import { audit, fail, id as newId, requireInteractive, requireOwner, type Context } from "../store";
import { msg } from "../../shared/i18n/index.ts";
import { MEMORY_KINDS, isOneOf } from "../../shared/declared/index.ts";
import { isWorkRole } from "../../shared/onboarding.ts";
import {
  MEMORY_CONTENT_MAX,
  MEMORY_PER_USER_MAX,
  SAME_MEMORY,
  memoryRejectReason,
  memorySimilarity,
  normalizeCategory,
  sameDefinedTerm,
  type MemoryCategory,
  type MemoryEntry,
  type MemoryFlags,
  type MemoryRejectReason,
  type MemoryStructure,
  type PersonalMemoryItem,
  type PersonalMemorySettings,
} from "../../shared/personal-memory.ts";

export type MemoryOwner = { workspaceId: string; userId: string };
export type MemoryOrigin = "auto" | "user" | "agent";

const settingsOf = (raw: string | null | undefined): Record<string, any> => {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
};

// ---------------------------------------------------------------- 开关

/** 工作空间有没有打开个人记忆（所有者可以整体关掉；没设置过 = 开） */
export async function workspaceMemoryEnabled(workspaceId: string): Promise<boolean> {
  const w = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, settings: true } });
  return settingsOf(w?.settings).personalMemory?.enabled !== false;
}

/** 所有者整体打开 / 关闭（审计记开关，不记内容）。关掉后不注入、不整理；已有的记忆保留，成员仍能在个性化里查看、删除 */
export async function setWorkspaceMemoryEnabled(ctx: Context, enabled: boolean): Promise<{ enabled: boolean }> {
  requireOwner(ctx);
  requireInteractive(ctx);
  const w = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
  const prev = settingsOf(w?.settings);
  await repo(Workspaces).update({ id: ctx.workspaceId }, { settings: JSON.stringify({ ...prev, personalMemory: { ...(prev.personalMemory ?? {}), enabled } }) });
  await audit(ctx, "settings.personalMemory", ctx.workspaceId, { enabled });
  return { enabled };
}

/** 这个人在这个工作空间里实际生效的开关（工作空间关了就都是关） */
export async function memoryActive(o: MemoryOwner): Promise<{ memory: boolean; chatHistory: boolean }> {
  const m = await repo(Memberships).findOne({ where: { workspaceId: o.workspaceId, userId: o.userId }, select: { workspaceId: true, userId: true, memoryOn: true, chatRefOn: true } });
  if (!m || !(await workspaceMemoryEnabled(o.workspaceId))) return { memory: false, chatHistory: false };
  return { memory: Number(m.memoryOn ?? 1) === 1, chatHistory: Number(m.chatRefOn ?? 1) === 1 };
}

/** 个性化页的开关状态：自己的两个开关 + 工作空间是否打开 */
export async function memorySettings(ctx: Context): Promise<PersonalMemorySettings> {
  requireInteractive(ctx);
  const m = await repo(Memberships).findOne({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, select: { workspaceId: true, userId: true, memoryOn: true, chatRefOn: true } });
  return { workspaceEnabled: await workspaceMemoryEnabled(ctx.workspaceId), memory: Number(m?.memoryOn ?? 1) === 1, chatHistory: Number(m?.chatRefOn ?? 1) === 1 };
}

/** 改自己的开关（审计记开关切换，不记内容） */
export async function setMemorySettings(ctx: Context, b: { memory?: boolean; chatHistory?: boolean }): Promise<PersonalMemorySettings> {
  requireInteractive(ctx);
  const patch: { memoryOn?: number; chatRefOn?: number } = {};
  if (b.memory !== undefined) patch.memoryOn = b.memory ? 1 : 0;
  if (b.chatHistory !== undefined) patch.chatRefOn = b.chatHistory ? 1 : 0;
  if (Object.keys(patch).length) {
    await repo(Memberships).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, patch);
    await audit(ctx, "memory.settings", ctx.userId, { ...(b.memory !== undefined ? { memory: b.memory } : {}), ...(b.chatHistory !== undefined ? { chatHistory: b.chatHistory } : {}) });
  }
  return memorySettings(ctx);
}

// ---------------------------------------------------------------- 「关于你」

/** 自己的全部条目（最近确认的在前） */
export async function ownMemories(o: MemoryOwner): Promise<UserMemoryRow[]> {
  return repo(UserMemories).find({ where: { workspaceId: o.workspaceId, userId: o.userId }, order: { confirmedAt: "DESC" } });
}

/** 库里一行的结构（没有声明过的为 null；写坏了的按没有） */
export function structureOf(r: Pick<UserMemoryRow, "kind" | "structure">): MemoryStructure | null {
  if (!isOneOf(r.kind, MEMORY_KINDS)) return null;
  let extra: { term?: unknown; aliases?: unknown; rule?: unknown; role?: unknown } = {};
  try {
    extra = JSON.parse(r.structure || "{}") ?? {};
  } catch {
    extra = {};
  }
  const term = typeof extra.term === "string" && extra.term.trim() ? extra.term : undefined;
  const aliases = Array.isArray(extra.aliases) ? extra.aliases.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
  const rule = typeof extra.rule === "string" && extra.rule.trim() ? extra.rule : undefined;
  return { kind: r.kind, ...(term ? { term } : {}), ...(aliases.length ? { aliases } : {}), ...(rule ? { rule } : {}), ...(isWorkRole(extra.role) ? { role: extra.role } : {}) };
}

/** 结构 → 两列的值（null = 清空） */
export function structureColumns(st: MemoryStructure | null | undefined): { kind: string | null; structure: string | null } {
  if (!st) return { kind: null, structure: null };
  const { kind, ...rest } = st;
  return { kind, structure: Object.keys(rest).length ? JSON.stringify(rest) : null };
}

/** 提示 / 快速通道用的一条：原文 + 结构 */
export function memoryEntryOf(r: UserMemoryRow): MemoryEntry {
  return { content: r.content, ...(structureOf(r) ?? {}) };
}

/** 这个人当前生效的个人记忆（「记忆」开关关着、工作空间关了就是空的；读失败按没有） */
export async function activeMemoryEntries(o: MemoryOwner): Promise<MemoryEntry[]> {
  if (!o.userId) return [];
  try {
    if (!(await memoryActive(o)).memory) return [];
    return (await ownMemories(o)).map(memoryEntryOf);
  } catch {
    return [];
  }
}

/** 只补结构、不改内容（后台整理给没有结构的旧记忆补声明）：返回改没改到 */
export async function setMemoryStructure(o: MemoryOwner, memoryId: string, st: MemoryStructure, at: number): Promise<boolean> {
  const r = await repo(UserMemories).update({ id: memoryId, workspaceId: o.workspaceId, userId: o.userId }, { ...structureColumns(st), updatedAt: at });
  return Number(r.affected ?? 0) > 0;
}

/** 个性化页的列表：带来源对话的标题；对话删掉了标为 deleted（记忆保留） */
export async function listMemories(ctx: Context): Promise<PersonalMemoryItem[]> {
  requireInteractive(ctx);
  const rows = await ownMemories(ctx);
  const sids = [...new Set(rows.map((r) => r.sourceSessionId).filter((x): x is string => !!x))];
  const alive = new Map<string, string>();
  if (sids.length) {
    const sessions = await repo(Sessions).find({ where: { id: In(sids), workspaceId: ctx.workspaceId }, select: { id: true, name: true } });
    // 回收站里的对话也算删了：链接点进去打不开
    const live = new Set((await repo(Assets).find({ where: { id: In(sids), workspaceId: ctx.workspaceId, deletedAt: IsNull() }, select: { id: true } })).map((a) => a.id));
    for (const s of sessions) if (live.has(s.id)) alive.set(s.id, s.name);
  }
  return rows.map((r) => ({
    id: r.id,
    content: r.content,
    category: normalizeCategory(r.category),
    origin: r.origin as MemoryOrigin,
    confidence: Number(r.confidence),
    createdAt: Number(r.createdAt),
    confirmedAt: Number(r.confirmedAt),
    structure: structureOf(r),
    source: !r.sourceSessionId ? null : alive.has(r.sourceSessionId) ? { sessionId: r.sourceSessionId, title: alive.get(r.sourceSessionId)! } : { deleted: true as const },
  }));
}

export type WriteResult = { ok: true; id: string; action: "created" | "updated" } | { ok: false; reason: MemoryRejectReason };

/**
 * 写一条记忆（后台整理的「新增」、remember 工具、设置页里手动加都走这里）。过规则；同类里有相似的就更新那条（新的为准，来源换成这次），
 * 没有就新建；超过每人上限时先删最久没确认、置信度最低的那条。
 */
export async function writeMemory(
  o: MemoryOwner,
  m: {
    content: string;
    category: MemoryCategory | string;
    sourceSessionId?: string | null;
    origin: MemoryOrigin;
    confidence?: number;
    /** 用户自己写过的话（里面的词不算实现细节） */ userText?: string;
    /** 模型声明的结构（remember / 后台整理；shared/personal-memory.ts parseMemoryDeclaration 核对过的） */ structure?: MemoryStructure | null;
    /** 模型声明的拦截标记：任一为真就不记 */ flags?: MemoryFlags;
    /** 不和已有的相似记忆合并、也不挤掉旧的（学一下：每条单独一行，撤回只删它自己；满了由调用方先拦） */ noMerge?: boolean;
  },
  at: number,
): Promise<WriteResult> {
  const content = String(m.content ?? "").replace(/\s+/g, " ").trim();
  const reason = memoryRejectReason(content, { agentWritten: m.origin !== "user", question: m.userText, flags: m.flags });
  if (reason) return { ok: false, reason };
  const category = normalizeCategory(m.category);
  const confidence = clampConfidence(m.confidence);
  // 先读、再判相似、再插入 / 淘汰：同一个人的写入必须串行，否则并发整理会插出相似的两条、超过上限。
  // 在整理事务里调用时加入外层事务（锁已在事务开头拿过，重复拿同一把事务级锁不阻塞）
  return tx(async () => {
    await lockMemoryOwner(o);
    return writeLocked(o, { content, category, confidence, sourceSessionId: m.sourceSessionId, origin: m.origin, structure: m.structure ?? null, noMerge: m.noMerge }, at);
  });
}

/**
 * 自己存一条（T 可信与可控：对话里纠正后「存成我的记忆」）：只给本人；记忆开关关着 409；内容过规则（被拒 400）；
 * 来源是这个会话（会话要是自己能看到的，否则不记来源）。返回 id 与是新建还是更新了相似的那条（更新的不给撤回）。
 */
export async function addOwnMemory(ctx: Context, content: string, sessionId: string | null, at: number): Promise<{ id: string; action: "created" | "updated" }> {
  requireInteractive(ctx);
  const o = { workspaceId: ctx.workspaceId, userId: ctx.userId };
  if (!String(content ?? "").trim()) fail(400, "记忆内容不能为空");
  if (!(await memoryActive(o)).memory) fail(409, "你的个人记忆关着：先在个性化里打开");
  const own = sessionId ? await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId, createdBy: ctx.userId }, select: { id: true } }) : null;
  const r = await writeMemory(o, { content, category: "preference", sourceSessionId: own ? sessionId : null, origin: "user", confidence: 100 }, at);
  if (!r.ok && r.reason === "too_long") fail(400, "这条太长了，记忆每条最多 {n} 字", { n: MEMORY_CONTENT_MAX }, { code: r.reason });
  if (!r.ok) fail(400, "这条不适合记成记忆（比如含密钥、个人信息或只用一次的数字）", undefined, { code: r.reason });
  return { id: (r as { id: string }).id, action: (r as { action: "created" | "updated" }).action };
}

/**
 * 在当前事务里按 (workspaceId, userId) 串行化个人记忆的写入：pg 用事务级 advisory lock（提交 / 回滚时自动释放）；
 * sqlite 的事务本就持进程内锁、整段串行，不用再做什么。必须在 tx() / transaction() 里调用。
 */
export async function lockMemoryOwner(o: MemoryOwner): Promise<void> {
  if (getDataSource().options.type !== "postgres") return;
  await tx((m) => m.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user_memories:${o.workspaceId}:${o.userId}`]));
}

async function writeLocked(o: MemoryOwner, m: { content: string; category: MemoryCategory; confidence: number; sourceSessionId?: string | null; origin: MemoryOrigin; structure: MemoryStructure | null; noMerge?: boolean }, at: number): Promise<WriteResult> {
  const { content, category, confidence } = m;
  const existing = m.noMerge ? [] : await ownMemories(o);
  // 同一件事：定义的是同一个说法（按声明，与语言无关：「新客」的别名里有 new customer 也算），或文字足够像
  const same =
    (m.structure ? existing.find((e) => sameDefinedTerm(structureOf(e), m.structure)) : undefined) ??
    existing
      .map((e) => ({ e, s: memorySimilarity(e.content, content) }))
      .filter((x) => x.s >= SAME_MEMORY && (normalizeCategory(x.e.category) === category || x.s >= 0.85))
      .sort((a, b) => b.s - a.s)[0]?.e;
  if (same) {
    await repo(UserMemories).update(
      { id: same.id, workspaceId: o.workspaceId, userId: o.userId },
      {
        content,
        category,
        confirmedAt: at,
        updatedAt: at,
        confidence: Math.max(confidence, Number(same.confidence)),
        origin: m.origin,
        ...(m.sourceSessionId ? { sourceSessionId: m.sourceSessionId } : {}),
        // 新写的有结构就用新的；没有（用户在设置页写的）就清掉旧的——内容换了，旧结构不一定还对
        ...structureColumns(m.structure),
      },
    );
    return { ok: true, id: same.id, action: "updated" };
  }
  if (existing.length >= MEMORY_PER_USER_MAX) {
    const victim = [...existing].sort((a, b) => Number(a.confidence) - Number(b.confidence) || Number(a.confirmedAt) - Number(b.confirmedAt))[0];
    await repo(UserMemories).delete({ id: victim.id, workspaceId: o.workspaceId, userId: o.userId });
  }
  const id = newId("um");
  await repo(UserMemories).insert({ id, workspaceId: o.workspaceId, userId: o.userId, content, category, sourceSessionId: m.sourceSessionId ?? null, origin: m.origin, confidence, createdAt: at, confirmedAt: at, updatedAt: at, ...structureColumns(m.structure) });
  return { ok: true, id, action: "created" };
}

const clampConfidence = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 70;
  // 模型可能给 0–1 的小数，也可能给 0–100
  const pct = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
};

/** 改一条（只能改自己的）：内容过同样的规则；改的人是用户本人，置信度记满 */
export async function updateMemory(o: MemoryOwner, memoryId: string, b: { content?: string; category?: string }, at: number, origin: MemoryOrigin = "user"): Promise<UserMemoryRow> {
  const row = await repo(UserMemories).findOne({ where: { id: memoryId, workspaceId: o.workspaceId, userId: o.userId } });
  if (!row) fail(404, "这条记忆不存在");
  const content = b.content === undefined ? row!.content : String(b.content).replace(/\s+/g, " ").trim();
  if (b.content !== undefined) {
    const reason = memoryRejectReason(content);
    if (reason) fail(400, rejectMessage(reason));
  }
  // 内容改了：旧的结构（定义的说法、写数要求）不一定还对，清掉，等后台整理按新内容补声明
  const restructure = b.content !== undefined && content !== row!.content ? structureColumns(null) : {};
  const patch = { content, category: b.category === undefined ? row!.category : normalizeCategory(b.category), confirmedAt: at, updatedAt: at, origin, confidence: origin === "user" ? 100 : Number(row!.confidence), ...restructure };
  await repo(UserMemories).update({ id: memoryId, workspaceId: o.workspaceId, userId: o.userId }, patch);
  return { ...row!, ...patch };
}

/** 删一条（只能删自己的）；返回删没删到 */
export async function deleteMemory(o: MemoryOwner, memoryId: string): Promise<boolean> {
  const r = await repo(UserMemories).delete({ id: memoryId, workspaceId: o.workspaceId, userId: o.userId });
  return Number(r.affected ?? 0) > 0;
}

/**
 * 清空全部记忆：删掉自己在这个工作空间里的所有条目，对话摘要的正文也清空（参考聊天记录不再用到它们）；
 * 整理进度保留——已经整理过的旧对话不会再被整理一遍、把刚清掉的又学回来。审计只记条数。
 */
export async function clearMemories(ctx: Context): Promise<{ memories: number; summaries: number }> {
  requireInteractive(ctx);
  const m = await repo(UserMemories).delete({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  const s = await repo(SessionDigests).update({ workspaceId: ctx.workspaceId, userId: ctx.userId }, { summary: "", keywords: "", noticeCount: 0, noticeAt: null });
  const out = { memories: Number(m.affected ?? 0), summaries: Number(s.affected ?? 0) };
  await audit(ctx, "memory.clear", ctx.userId, out);
  return out;
}

/** 导出自己的个人记忆与对话摘要（账号数据导出；JSON） */
export async function exportMemories(ctx: Context): Promise<{ exportedAt: number; memories: PersonalMemoryItem[]; summaries: { sessionId: string; summary: string; keywords: string; updatedAt: number }[] }> {
  requireInteractive(ctx);
  const digests = await repo(SessionDigests).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, order: { updatedAt: "DESC" } });
  return {
    exportedAt: Date.now(),
    memories: await listMemories(ctx),
    summaries: digests.filter((d) => d.summary).map((d) => ({ sessionId: d.sessionId, summary: d.summary, keywords: d.keywords, updatedAt: Number(d.updatedAt) })),
  };
}

/** 规则拦下时给人看的说明 */
export function rejectMessage(reason: MemoryRejectReason): string {
  switch (reason) {
    case "secret":
      return msg("像密钥、Token 或密码的内容不会保存到记忆里");
    case "pii":
      return msg("邮箱、手机号、证件号这类个人信息不会保存到记忆里");
    case "others_pii":
      return msg("别人的个人信息不会保存到记忆里");
    case "business_number":
      return msg("会变的业务数字不保存到记忆里，以本体里的数据为准");
    case "one_off":
      return msg("一次性的请求不保存到记忆里，写成长期的偏好或事实再保存");
    case "reply_language":
      return msg("回答用什么语言按每条消息定，不保存到记忆里");
    case "accepted_choice":
      return msg("只是接受了某个口径或解释，不保存到记忆里；要长期按某个口径算，请明确说出来");
    case "too_long":
      return msg("记忆太长，请精简到 300 字以内");
    case "implementation":
      return msg("记忆里不写工具名、字段名、内部编号这类实现细节：换成业务说法再保存");
    default:
      return msg("记忆内容不能为空");
  }
}
export const MEMORY_MAX_LENGTH = MEMORY_CONTENT_MAX;

// ---------------------------------------------------------------- 对话摘要

/** 删掉一段对话的摘要与整理进度（删除对话时；它产生的记忆保留，来源显示为「已删除的对话」） */
export async function deleteSessionDigest(workspaceId: string, sessionId: string): Promise<void> {
  await repo(SessionDigests).delete({ workspaceId, sessionId });
}

/** 会话里「已更新记忆」的提示：只给对话的主人，有就返回改了几条 */
export async function memoryNotice(ctx: Context, sessionId: string): Promise<{ count: number; at: number } | null> {
  if (ctx.apiKeyId) return null;
  const d = await repo(SessionDigests).findOne({ where: { sessionId, workspaceId: ctx.workspaceId, userId: ctx.userId }, select: { sessionId: true, noticeCount: true, noticeAt: true } });
  if (!d || !Number(d.noticeCount) || !d.noticeAt) return null;
  return { count: Number(d.noticeCount), at: Number(d.noticeAt) };
}

/** 看过了：清掉提示 */
export async function dismissMemoryNotice(ctx: Context, sessionId: string): Promise<void> {
  requireInteractive(ctx);
  await repo(SessionDigests).update({ sessionId, workspaceId: ctx.workspaceId, userId: ctx.userId }, { noticeCount: 0, noticeAt: null });
}

/** 成员被移出工作空间：他在这里的个人记忆与摘要一起删掉（个人数据不留给工作空间） */
export async function forgetMember(workspaceId: string, userId: string): Promise<void> {
  await repo(UserMemories).delete({ workspaceId, userId });
  await repo(SessionDigests).delete({ workspaceId, userId });
}
