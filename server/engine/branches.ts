// 会话分支（收尾批 E1：分支改 pi-durable 的 fork）：树读取、切换分支、编辑重发 / 重新生成、条目标签。
//
// durable 的条目只追加，分支就是 conversation（durable/branch-doc.ts）：
//   - 编辑重发 / 重新生成：从主分支在这一轮之前的条目 fork 出新分支（tx.forkConversation，与 Conversation.fork 同一回事，
//     并在同一次提交里登记进 kumi.branch），新消息提交到新分支上——与原来那条用户消息互为兄弟。fork 在会话锁内、运行预检
//     之后才做（wiring → driveDurableRun 的 forkAt），预检失败分支不变。重发前先用 context({ at }) 预览新分支起点的上下文。
//   - 切换分支：主分支指向目标 conversation（`branch:<n>`）；目标是某个条目时，它是哪条分支的最后一条就切过去，
//     否则从它那里 fork 一条新的。
//   - 标签：kumi.branch.labels（迁来的老会话的标签在 kumi.legacy.labels，读时合并）。
// 子 Agent 的 conversation（runs.lane = conv:<n>、迁来的子 Agent lane）在树里标 sub，不参与兄弟、不能切过去。
import { IsNull } from "typeorm";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryId } from "@earendil-works/pi-durable";
import { repo } from "../db/data-source.ts";
import { Runs, Sessions } from "../db/entities.ts";
import { ApiError, ownSession, requireRun, fail, type Context } from "../store";
import { stripMentionBlock } from "../../shared/mention";
import { stripEditorContextBlock, type EditorContext } from "../../shared/editor-context.ts";
import { runWithHarness } from "./wiring";
import { laneConversation } from "./durable/lanes.ts";
import { displayMessage, isDurableSession, isVisibleEntry, withDurableReader } from "./durable/read.ts";
import { KumiBranchDoc } from "./durable/branch-doc.ts";
import { forkPointOf, isUserEntry, parseBranchTarget, readBranchTree, type BranchTree, type SessionTree } from "./durable/branch.ts";
import type { KumiNoteMessage } from "./durable/write.ts";
import type { HostedSession } from "./durable/host.ts";

export type { SessionTree, SiblingInfo, TreeNode } from "./durable/branch.ts";

const cc = BACKGROUND_CONTEXT;
const EMPTY_TREE = (): SessionTree => ({ tipId: null, nodes: [], siblings: {} });

/**
 * 当前分支之外（备选分支，不含子 Agent）的用户提问数。会话页头的「N 轮」与工具调用、tokens、费用写在同一行，
 * 后几项是整个会话所有运行的合计；轮数按「当前显示的提问 + 这里的数」算，口径一致。
 */
export const otherBranchUserMessages = (tree: SessionTree): number =>
  typeof (tree as Partial<BranchTree>).otherUserMessages === "number"
    ? (tree as BranchTree).otherUserMessages
    : tree.nodes.filter((n) => n.lane === "alt" && n.type === "message" && n.role === "user").length;

function messageText(m: any): string {
  return typeof m?.content === "string"
    ? m.content
    : (m?.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

async function idleSession(ctx: Context, sessionId: string) {
  const s = await ownSession(ctx, sessionId, "edit");
  if (s.activeRun) fail(409, "会话正在运行，请先停止或等待它结束");
  return s;
}

/** 子 Agent 的 conversation：durable 子运行（runs.lane = conv:<n>）与迁来的子 Agent lane */
async function subConversations(workspaceId: string, sessionId: string, legacySubLanes: Record<string, number> | undefined): Promise<number[]> {
  const rows = (await repo(Runs).find({ where: { workspaceId, sessionId }, select: { lane: true } })) as { lane: string | null }[];
  const out: number[] = [];
  for (const { lane } of rows) {
    const n = laneConversation(lane);
    if (n !== undefined) out.push(n);
  }
  for (const n of Object.values(legacySubLanes ?? {})) out.push(Number(n));
  return out;
}

/** 读整棵分支树（只读，不抢所有权）；不是 durable 会话或还没有正文时为 null */
async function branchTree(ctx: Context, sessionId: string): Promise<BranchTree | null> {
  if (!(await isDurableSession(ctx.workspaceId, sessionId))) return null;
  return withDurableReader({ workspaceId: ctx.workspaceId, sessionId }, async (s) => {
    if (!s) return null;
    const legacyRec = await s.findDocument({ kind: "kumi.legacy", scope: { kind: "session" } }, "current", cc);
    const legacy = legacyRec ? ((await s.document(legacyRec.id, "current", cc))?.value as { subLanes?: Record<string, number> } | undefined) : undefined;
    return readBranchTree(s, await subConversations(ctx.workspaceId, sessionId, legacy?.subLanes));
  });
}

/** 读整棵会话树：节点、各自的分支归属、主分支上每条用户消息的兄弟信息 */
export async function sessionTree(ctx: Context, sessionId: string): Promise<SessionTree> {
  await ownSession(ctx, sessionId);
  const tree = await branchTree(ctx, sessionId);
  if (!tree) return EMPTY_TREE();
  const { tipId, nodes, siblings } = tree;
  // otherUserMessages 不进 GET /tree 的结果（JSON 不带不可枚举属性），otherBranchUserMessages 读它
  return Object.defineProperty({ tipId, nodes, siblings }, "otherUserMessages", { value: tree.otherUserMessages, enumerable: false });
}

/**
 * 在这个会话的宿主会话上做一次性的事（拿所有权）：用完 release，多实例部署下随即交出所有权（durable/write.ts
 * withOneShotSession）；别的实例在跑时 409
 */
async function withHosted<T>(ctx: Context, sessionId: string, fn: (s: HostedSession) => Promise<T>): Promise<T> {
  const { withOneShotSession } = await import("./durable/write.ts");
  const { SessionBusyError } = await import("./durable/host.ts");
  try {
    return await withOneShotSession(ctx.workspaceId, sessionId, (s) => fn(s));
  } catch (e) {
    if (e instanceof SessionBusyError) fail(409, "会话正在运行，请先停止或等待它结束");
    throw e;
  }
}

type NavAction = { switchTo: ConversationId } | { forkFrom: ConversationId; at: EntryId | null };

/** 切换目标 → 要做的事 */
function navAction(tree: BranchTree, targetId: string | null): NavAction {
  if (targetId === null) return { forkFrom: tree.main, at: null };
  const conv = parseBranchTarget(targetId);
  if (conv !== undefined) {
    const b = tree.branches.find((x) => Number(x) === conv);
    if (!b) fail(404, "目标分支不存在");
    return { switchTo: b! };
  }
  const node = tree.nodes.find((n) => n.id === targetId);
  if (!node) fail(404, "目标条目不存在");
  if (node!.lane === "sub") fail(400, "不能切换到子 Agent 的分支");
  const hist = (b: ConversationId) => tree.histories.get(String(b)) ?? [];
  const lastId = (b: ConversationId) => Number(hist(b).at(-1)?.id ?? 0);
  // 它是哪条分支的最后一条（给人看的）：切过去；当前分支优先，其次最近有新内容的
  const ends = tree.branches.filter((b) => String([...hist(b)].reverse().find(isVisibleEntry)?.id) === targetId);
  if (ends.length) return { switchTo: ends.find((b) => String(b) === String(tree.main)) ?? ends.reduce((x, y) => (lastId(y) > lastId(x) ? y : x)) };
  const has = (b: ConversationId) => hist(b).some((e) => String(e.id) === targetId);
  const from = has(tree.main) ? tree.main : tree.branches.find(has)!;
  return { forkFrom: from, at: Number(targetId) as unknown as EntryId };
}

/**
 * 切换分支。targetId：`branch:<n>`（兄弟信息里给的目标）切到那条分支；条目号——它是某条分支的最后一条就切到那条分支，
 * 否则从它那里 fork 一条新分支；null = 新建一条空分支（回到会话起点）。会话运行中 409。
 */
export async function navigateSession(ctx: Context, sessionId: string, targetId: string | null): Promise<{ tipId: string | null }> {
  requireRun(ctx);
  await idleSession(ctx, sessionId);
  const tree = (await branchTree(ctx, sessionId)) ?? fail(400, "这个会话还没有可以切换的分支");
  const action = navAction(tree, targetId);
  await withSessionLock(ctx, sessionId, async () => {
    await withHosted(ctx, sessionId, async (s) => {
      if ("switchTo" in action) await s.switchMain(action.switchTo);
      else {
        if (String(action.forkFrom) !== String(s.root.id)) await s.switchMain(action.forkFrom);
        await s.forkMain(action.at);
      }
    });
  });
  return { tipId: (await branchTree(ctx, sessionId))?.tipId ?? null };
}

/**
 * 「从这里重新生成」的预览（Conversation.context({ at })）：从主分支上的这条用户消息重发时，新分支起点的上下文——
 * 不 fork、不写任何东西。at = 分叉点条目号（null = 会话开头，新分支从空白开始）。
 */
export async function resendPreview(
  ctx: Context,
  sessionId: string,
  userEntryId: string,
): Promise<{ at: string | null; text: string; messages: number; visible: { id: string; role: string }[] }> {
  await ownSession(ctx, sessionId);
  const tree = await branchTree(ctx, sessionId);
  const main = tree?.histories.get(String(tree.main)) ?? [];
  const i = main.findIndex((e) => String(e.id) === userEntryId);
  if (i < 0 || !isUserEntry(main[i])) fail(400, "只能从当前分支上的用户消息重发");
  const at = forkPointOf(main, i);
  const text = messageText(displayMessage(main[i]));
  if (at === null) return { at: null, text, messages: 0, visible: [] };
  // context({ at }) 给的就是 fork(at) 会带过去的上下文；分叉点不在主分支的历史里时它会报错
  const view = await withHosted(ctx, sessionId, (s) => s.root.context(cc, { at: at.id }));
  return {
    at: String(at.id),
    text,
    messages: view.messages.length,
    visible: view.entries.filter(isVisibleEntry).map((e) => ({ id: String(e.id), role: String(displayMessage(e)?.role ?? "") })),
  };
}

/**
 * 从主分支上的一条用户消息重发：从这一轮之前 fork 出新分支，以 text（缺省 = 原文，即「重新生成」）发起一次新运行——
 * 新的用户消息与原来的那条成为兄弟分支。
 */
export async function resendFrom(
  ctx: Context,
  sessionId: string,
  userEntryId: string,
  text?: string,
  /** 由谁回答（会话里 @ 点名）：undefined = 沿用原消息的点名块（没有就是主 Agent），null = 主 Agent，字符串 = 改由它回答 */
  agentId?: string | null,
  /** 编辑重发时编辑器现在的上下文（shared/editor-context.ts）：原文里旧的块不当正文，按这次的重新写 */
  editorContext?: EditorContext,
): Promise<{ runId: string }> {
  requireRun(ctx);
  const s = await idleSession(ctx, sessionId);
  const preview = await resendPreview(ctx, sessionId, userEntryId);
  // 原文开头的点名块（shared/mention.ts）不当正文重发：回答者由 agentId / 点名块决定，runWithHarness 重新写
  const original = stripMentionBlock(stripEditorContextBlock(preview.text).text);
  const input = (text ?? original.text).trim();
  if (!input) fail(400, "重发的内容不能为空");
  const responder = agentId === undefined ? (original.mention?.id ?? s.agentId) : (agentId ?? s.agentId);
  // fork 放进运行请求里，由 driveKumiRun 在会话锁内、预检之后执行：归档 / API Key / 并发等预检失败时分支纹丝不动
  try {
    const { runId } = await runWithHarness(ctx, responder, sessionId, { kind: "prompt", text: input, navigateTo: preview.at, ...(editorContext ? { editorContext } : {}) });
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
  const took = await repo(Sessions).update({ id: sessionId, workspaceId: ctx.workspaceId, activeRun: IsNull() }, { activeRun: lockId });
  if (!took.affected) fail(409, "会话正在运行，请先停止或等待它结束");
  try {
    return await fn();
  } finally {
    await repo(Sessions).update({ id: sessionId, activeRun: lockId }, { activeRun: null }).catch(() => undefined);
  }
}

/** 给条目打标签（null 清除）。会话运行中 409。 */
export async function labelEntry(ctx: Context, sessionId: string, entryId: string, label: string | null): Promise<void> {
  requireRun(ctx);
  await idleSession(ctx, sessionId);
  const tree = await branchTree(ctx, sessionId);
  if (!tree?.nodes.some((n) => n.id === entryId)) fail(404, "条目不存在");
  const trimmed = label?.trim() ?? "";
  if (trimmed.length > 60) fail(400, "标签最多 60 个字");
  await withSessionLock(ctx, sessionId, async () => {
    // 清除写空串：盖住迁来的同一条目的标签（branch-doc.ts 读时跳过空串）
    await withHosted(ctx, sessionId, (s) => s.harness.commit(async (tx) => void ((await tx.doc(KumiBranchDoc)).labels[entryId] = trimmed), cc));
  });
}

/**
 * 往会话的主分支末尾追加一条可见消息（评审结论、自动规则说明）：经宿主 write 提交（durable/write.ts），
 * 正在运行时排到下一个边界。返回 write 提交的编号。
 */
export async function appendToIdleSession(ctx: Context, sessionId: string, _agentId: string, message: KumiNoteMessage): Promise<string> {
  const { appendDurableNote } = await import("./durable/write.ts");
  return appendDurableNote(ctx.workspaceId, sessionId, message);
}
