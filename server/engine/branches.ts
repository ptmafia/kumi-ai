// 会话分支（spec §4 Phase 5）：树读取、导航、编辑重发 / 重新生成、条目标签。
//
// 全部建立在 harness 与 Session 已有的能力上：
//   - 树：Session.findEntries() 给全部条目（每条带 parentId / seq），Branch.getTipId() 给各 lane 的 tip；
//   - 导航：lane.navigateTree(targetId)——tip 移到目标条目，之后的对话从那里长出新分支；
//   - 重发：navigateTree(用户条目的 parentId) 后照常发起一次运行，就是一个新的兄弟分支；
//   - 标签：Session.setLabel / getLabel。
//
// lane 归属（第一部分账本 S3 结论）：子 Agent 的 lane 从根建，它们的条目与主分支根级条目
// 互为"兄弟"，读树时必须按 sub lane 的 tip 上溯把它们标出来，不参与兄弟计算。
//   main ：主 lane 当前 tip 的祖先链（含 tip）
//   sub  ：任一 sub:* lane tip 的祖先链，且不在 main 上
//   alt  ：其余（被切走的历史分支）
import { BACKGROUND_CONTEXT, type Entry } from "@earendil-works/pi-agent-core";
import { IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs, Sessions } from "../db/entities.ts";
import { ApiError, ownSession, resource, requireRun, fail, type Context } from "../store";
import { stripMentionBlock } from "../../shared/mention";
import { openSessionStore } from "./sessions";
import { acquireHarness } from "./registry";
import { createHarness } from "./harness";
import { runWithHarness } from "./wiring";
import type { AgentConfig, Resource } from "../../shared/types";

export type TreeNode = {
  id: string;
  parentId: string | null;
  seq: number;
  timestamp: number;
  type: Entry["type"];
  role?: string;
  preview?: string;
  label?: string;
  lane: "main" | "sub" | "alt";
};
export type SiblingInfo = { index: number; total: number; targets: string[] };
export type SessionTree = { tipId: string | null; nodes: TreeNode[]; siblings: Record<string, SiblingInfo> };

const PREVIEW_CHARS = 80;

/**
 * 当前分支之外（备选分支，不含子 Agent 的 lane）的用户提问数。会话页头的「N 轮」与工具调用、tokens、费用写在同一行，
 * 后几项是整个会话所有运行的合计（运行不记录属于哪条分支，只能按时间猜）；轮数按「当前显示的提问 + 这里的数」算，口径一致。
 */
export const otherBranchUserMessages = (tree: SessionTree): number =>
  tree.nodes.filter((n) => n.lane === "alt" && n.type === "message" && n.role === "user").length;

function messageText(m: any): string {
  return typeof m?.content === "string"
    ? m.content
    : (m?.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

function ancestors(byId: Map<string, Entry>, start: string | null): string[] {
  const out: string[] = [];
  let cur = start;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    out.push(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return out;
}

async function idleSession(ctx: Context, sessionId: string) {
  const s = await ownSession(ctx, sessionId, "edit");
  if (s.activeRun) fail(409, "会话正在运行，请先停止或等待它结束");
  return s;
}

/** 读整棵会话树：节点、各自的 lane 归属、主分支上每条用户消息的兄弟信息。 */
export async function sessionTree(ctx: Context, sessionId: string): Promise<SessionTree> {
  await ownSession(ctx, sessionId);
  // durable 会话（含迁来的老会话，旧正文仍留在原处）：分支改 fork 之前（收尾批 E1）没有树，不去打开旧格式正文
  const { isDurableSession } = await import("./durable/read.ts");
  if (await isDurableSession(ctx.workspaceId, sessionId)) return { tipId: null, nodes: [], siblings: {} };
  const session = await openSessionStore(ctx, sessionId);
  const entries = await session.findEntries({ order: "asc" }, BACKGROUND_CONTEXT);
  const byId = new Map(entries.map((e) => [e.id, e] as const));
  const main = await session.branch("main", BACKGROUND_CONTEXT);
  const tipId = main ? await main.getTipId(BACKGROUND_CONTEXT) : null;
  const mainPath = new Set(ancestors(byId, tipId));

  const subRows = (await repo(Runs).find({
    where: { workspaceId: ctx.workspaceId, sessionId, lane: Not(IsNull()) },
    select: { lane: true },
  })) as { lane: string }[];
  const sub = new Set<string>();
  for (const { lane } of subRows) {
    const branch = await session.branch(lane, BACKGROUND_CONTEXT);
    if (!branch) continue;
    for (const id of ancestors(byId, await branch.getTipId(BACKGROUND_CONTEXT)))
      if (!mainPath.has(id)) sub.add(id);
  }

  const nodes: TreeNode[] = [];
  for (const e of entries) {
    const label = await session.getLabel(e.id, BACKGROUND_CONTEXT);
    const node: TreeNode = {
      id: e.id,
      parentId: e.parentId,
      seq: e.seq,
      timestamp: e.timestamp,
      type: e.type,
      lane: mainPath.has(e.id) ? "main" : sub.has(e.id) ? "sub" : "alt",
      ...(label ? { label } : {}),
    };
    if (e.type === "message") {
      const m = (e as any).message;
      node.role = m?.role;
      node.preview = messageText(m).slice(0, PREVIEW_CHARS);
    } else if (e.type === "compaction" || e.type === "branch_summary") {
      node.preview = String((e as any).summary ?? "").slice(0, PREVIEW_CHARS);
    }
    nodes.push(node);
  }

  // 兄弟：同一 parentId 下、不属于 sub lane 的用户消息条目（seq 顺序）；每个兄弟的 target 是
  // 它的子树里 seq 最大的非 sub 节点（叶子）——切分支要落到那条分支的末端，不是用户消息本身。
  const children = new Map<string | null, Entry[]>();
  for (const e of entries) {
    if (sub.has(e.id)) continue;
    const list = children.get(e.parentId) ?? [];
    list.push(e);
    children.set(e.parentId, list);
  }
  const leafOf = (rootId: string): string => {
    let best = byId.get(rootId)!;
    const stack = [best];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur.seq > best.seq) best = cur;
      for (const c of children.get(cur.id) ?? []) stack.push(c);
    }
    return best.id;
  };
  const siblings: Record<string, SiblingInfo> = {};
  for (const e of entries) {
    if (!mainPath.has(e.id) || e.type !== "message" || (e as any).message?.role !== "user") continue;
    const group = (children.get(e.parentId) ?? []).filter(
      (c) => c.type === "message" && (c as any).message?.role === "user",
    );
    siblings[e.id] = {
      index: group.findIndex((c) => c.id === e.id),
      total: group.length,
      targets: group.map((c) => leafOf(c.id)),
    };
  }
  return { tipId, nodes, siblings };
}

/** 在这个会话的注册表 harness 的主 lane 上执行一个分支操作。不存在时按 Agent 建一个不带工具的
 * 实例（configHash 标记为导航专用，下一次运行会按自己的配置重建）。 */
async function withMainLane<T>(
  ctx: Context,
  sessionId: string,
  agentId: string,
  fn: (lane: Awaited<ReturnType<Awaited<ReturnType<typeof createHarness>>["lane"]>>) => Promise<T>,
): Promise<T> {
  const agent = (await resource(ctx, agentId, "agent")) as Resource<AgentConfig>;
  const acquired = await acquireHarness(ctx, sessionId, async () => ({
    harness: await createHarness(ctx, agent, sessionId, [], undefined, undefined, [], { strict: true }),
    configHash: "branches:nav",
    mcpConnections: [],
  }));
  try {
    const lane = await acquired.entry.harness.lane("main", BACKGROUND_CONTEXT);
    return await fn(lane);
  } finally {
    acquired.release();
  }
}

/** 把主 lane 的 tip 移到 targetId（null = 回到空会话起点）。会话运行中 409。 */
export async function navigateSession(
  ctx: Context,
  sessionId: string,
  targetId: string | null,
): Promise<{ tipId: string | null }> {
  requireRun(ctx);
  const s = await idleSession(ctx, sessionId);
  if (targetId !== null) {
    const tree = await sessionTree(ctx, sessionId);
    const node = tree.nodes.find((n) => n.id === targetId);
    if (!node) fail(404, "目标条目不存在");
    if (node.lane === "sub") fail(400, "不能切换到子 Agent 的分支");
  }
  return withSessionLock(ctx, sessionId, () =>
    withMainLane(ctx, sessionId, s.agentId, async (lane) => {
      const r = await lane.navigateTree(targetId, { summarize: false }, BACKGROUND_CONTEXT);
      if (!r.ok) {
        if (r.error._tag === "LaneBusy") fail(409, "会话上一次运行还没有收尾，请稍后重试");
        fail(400, "切换分支失败：{error}", { error: r.error._tag });
      }
      return { tipId: await lane.getTipId(BACKGROUND_CONTEXT) };
    }),
  );
}

/**
 * 从主分支上的一条用户消息重发：tip 退到它的父条目，再以 text（缺省 = 原文，即"重新生成"）
 * 发起一次新运行——新的用户消息与原来的那条成为兄弟分支。
 */
export async function resendFrom(
  ctx: Context,
  sessionId: string,
  userEntryId: string,
  text?: string,
  /** 由谁回答（会话里 @ 点名）：undefined = 沿用原消息的点名块（没有就是主 Agent），null = 主 Agent，字符串 = 改由它回答 */
  agentId?: string | null,
): Promise<{ runId: string }> {
  requireRun(ctx);
  const s = await idleSession(ctx, sessionId);
  const session = await openSessionStore(ctx, sessionId);
  const entry = await session.getEntry(userEntryId, BACKGROUND_CONTEXT);
  if (!entry || entry.type !== "message" || (entry as any).message?.role !== "user")
    fail(400, "只能从用户消息重发");
  const tree = await sessionTree(ctx, sessionId);
  const node = tree.nodes.find((n) => n.id === userEntryId);
  if (!node || node.lane !== "main") fail(400, "只能从当前分支上的用户消息重发");
  // 原文开头的点名块（shared/mention.ts）不当正文重发：回答者由 agentId / 点名块决定，runWithHarness 重新写
  const original = stripMentionBlock(messageText((entry as any).message));
  const input = (text ?? original.text).trim();
  if (!input) fail(400, "重发的内容不能为空");
  const responder = agentId === undefined ? (original.mention?.id ?? s.agentId) : (agentId ?? s.agentId);
  // 导航放进运行请求里，由 driveKumiRun 在会话锁内、accept 之前执行：归档 / API Key /
  // 并发等预检失败时树纹丝不动（第二部分评审 I1 / I2）。
  try {
    const { runId } = await runWithHarness(ctx, responder, sessionId, {
      kind: "prompt",
      text: input,
      navigateTo: entry!.parentId,
    });
    return { runId };
  } catch (e) {
    // 沿用的回答者已经不能用了（删除、取消分享、改回草稿）：409，界面给「改由主 Agent 回答」（带 agentId: null 重发）
    if (agentId === undefined && responder !== s.agentId && e instanceof ApiError && (e.code === "agent_unavailable" || e.code === "agent_draft"))
      throw new ApiError(409, e.source, { ...(e.params ? { params: e.params } : {}), code: "agent_unavailable" });
    throw e;
  }
}

/** 用 sessions.activeRun 做一次短暂的会话锁（与运行互斥）：拿不到就是正在运行 → 409。 */
async function withSessionLock<T>(ctx: Context, sessionId: string, fn: () => Promise<T>): Promise<T> {
  const lockId = "nav:" + Math.random().toString(36).slice(2);
  const took = await repo(Sessions).update(
    { id: sessionId, workspaceId: ctx.workspaceId, activeRun: IsNull() },
    { activeRun: lockId },
  );
  if (!took.affected) fail(409, "会话正在运行，请先停止或等待它结束");
  try {
    return await fn();
  } finally {
    await repo(Sessions).update({ id: sessionId, activeRun: lockId }, { activeRun: null }).catch(() => undefined);
  }
}

/** 给条目打标签（null 清除）。会话运行中 409。 */
export async function labelEntry(
  ctx: Context,
  sessionId: string,
  entryId: string,
  label: string | null,
): Promise<void> {
  requireRun(ctx);
  await idleSession(ctx, sessionId);
  const session = await openSessionStore(ctx, sessionId);
  const entry = await session.getEntry(entryId, BACKGROUND_CONTEXT);
  if (!entry) fail(404, "条目不存在");
  const trimmed = label?.trim() ?? "";
  if (trimmed.length > 60) fail(400, "标签最多 60 个字");
  await session.setLabel(entryId, trimmed || undefined, BACKGROUND_CONTEXT);
}

/**
 * 往空闲会话的主分支末尾追加一条消息（评审结论写回会话，server/engine/reviews.ts）：与导航同一把会话锁、同一个主 lane，
 * lane 空闲时 appendMessage 直接提交。会话正在运行（或被别的操作占着）时 409，由调用方稍后再写。
 */
export async function appendToIdleSession(ctx: Context, sessionId: string, agentId: string, message: Parameters<Awaited<ReturnType<Awaited<ReturnType<typeof createHarness>>["lane"]>>["appendMessage"]>[0]): Promise<string> {
  // durable 会话：经宿主 write 提交（durable/write.ts），不走旧会话存储
  const { isDurableSession } = await import("./durable/read.ts");
  if (await isDurableSession(ctx.workspaceId, sessionId)) {
    const { appendDurableNote } = await import("./durable/write.ts");
    return appendDurableNote(ctx.workspaceId, sessionId, message as never);
  }
  return withSessionLock(ctx, sessionId, () => withMainLane(ctx, sessionId, agentId, (lane) => lane.appendMessage(message, BACKGROUND_CONTEXT)));
}
