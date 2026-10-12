// 会话分支树（收尾批 E1：分支改 fork）的只读计算。
//
// 分支 = conversation（branch-doc.ts）：根、编辑重发 / 重新生成 fork 出来的、迁来的老会话的兄弟分支。每条分支的历史是
// fork-aware 的（继承分叉点之前的条目），条目号全会话唯一，所以两条分支共享的前缀是同一批条目。
//
// 「一轮」的起点：用户消息前面紧挨着的隐藏提示（kumi.hidden：资产提示、界面状态…，与这条消息一起提交的）算这一轮的，
// 分叉点是它们之前的那个条目（没有就是 null = 会话开头）。
// 兄弟：主分支上每条用户消息 U，分叉点 p；每条分支在 p 之后（只隔着隐藏提示）的那条用户消息就是 U 的一个兄弟。
// 同一条消息出现在多条分支里（后来又从它后面分过支）只算一个，切过去落到其中最近有新内容的那条分支。
// 迁来的老会话：兄弟分支各自带着从主分支分叉点往下的副本（migrate-sessions.ts），同一条旧消息在两条分支上是不同的条目号，
// 按「时间 + 正文」认成同一条。顺序按消息时间（与旧版按写入先后一致）。
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { branchRecords } from "./branch-doc.ts";
import { conversationEntries, displayMessage, isVisibleEntry } from "./read.ts";
import type { DurableDbStorage } from "./storage.ts";

const cc = BACKGROUND_CONTEXT;
const PREVIEW_CHARS = 80;

export type TreeNode = {
  id: string;
  parentId: string | null;
  seq: number;
  timestamp: number;
  /** message（用户 / 回答 / 工具结果 / 服务端消息）、compaction，其余为条目种类 */
  type: string;
  role?: string;
  preview?: string;
  label?: string;
  /** main：当前分支；sub：子 Agent；alt：其余分支 */
  lane: "main" | "sub" | "alt";
};
/** targets：切到第 i 个兄弟用的目标（`branch:<conversation 号>`，POST /navigate 的 targetId） */
export type SiblingInfo = { index: number; total: number; targets: string[] };
export type SessionTree = { tipId: string | null; nodes: TreeNode[]; siblings: Record<string, SiblingInfo> };
export type BranchTree = SessionTree & {
  main: ConversationId;
  branches: ConversationId[];
  /** 每条分支的完整历史（按先后） */
  histories: Map<string, EntryRecord[]>;
  /** 当前分支之外的提问数（页头「N 轮」口径，与旧版一致） */
  otherUserMessages: number;
};

export const BRANCH_TARGET_PREFIX = "branch:";
export const branchTarget = (conversationId: unknown) => `${BRANCH_TARGET_PREFIX}${String(conversationId)}`;
/** `branch:<n>` → conversation 号；不是这种写法返回 undefined */
export function parseBranchTarget(target: string): number | undefined {
  const m = /^branch:(\d+)$/.exec(target);
  return m ? Number(m[1]) : undefined;
}

const textOf = (m: any): string =>
  typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.filter((x: any) => x?.type === "text").map((x: any) => x.text).join("\n") : "";

/** 给人看的用户消息（pi.user，不含运行保护补的隐藏提醒） */
export const isUserEntry = (e: EntryRecord): boolean => e.kind === "pi.user" && isVisibleEntry(e);

const tsOf = (e: EntryRecord): number => {
  const m = displayMessage(e);
  const legacy = (e.data as { legacy?: { createdAt?: number } } | undefined)?.legacy?.createdAt;
  return typeof legacy === "number" ? legacy : typeof m?.timestamp === "number" ? m.timestamp : 0;
};
/** 同一条消息的认法：时间 + 正文（迁来的兄弟分支各有一份副本） */
const keyOf = (e: EntryRecord): string => `${tsOf(e)}\0${textOf(displayMessage(e))}`;

/** 这一轮的分叉点：用户消息 h[i] 前面紧挨着的隐藏提示之前的那个条目；没有 = null（会话开头） */
export function forkPointOf(h: readonly EntryRecord[], i: number): EntryRecord | null {
  let j = i;
  while (j > 0 && h[j - 1].kind === "kumi.hidden") j--;
  return j > 0 ? h[j - 1] : null;
}

/** 分支 h 在分叉点 p 之后（只隔着隐藏提示）的那条用户消息 */
function nextUserAfter(h: readonly EntryRecord[], index: Map<string, number>, p: EntryRecord | null): EntryRecord | undefined {
  let k = p === null ? 0 : (index.get(String(p.id)) ?? -2) + 1;
  if (k < 0) return undefined;
  while (k < h.length && h[k].kind === "kumi.hidden") k++;
  return k < h.length && isUserEntry(h[k]) ? h[k] : undefined;
}

function nodeOf(e: EntryRecord, parentId: string | null, lane: TreeNode["lane"], labels: Map<string, string>): TreeNode {
  const id = String(e.id);
  const m = displayMessage(e);
  const isMessage = !!m && (e.kind === "pi.user" || e.kind === "pi.assistant" || e.kind === "pi.tool-result" || e.kind === "kumi.note");
  const node: TreeNode = { id, parentId, seq: Number(e.id), timestamp: tsOf(e), type: isMessage ? "message" : e.kind === "pi.compaction" ? "compaction" : e.kind, lane };
  if (isMessage) {
    node.role = m.role;
    node.preview = textOf(m).slice(0, PREVIEW_CHARS);
  } else if (e.kind === "pi.compaction") node.preview = textOf(e.model?.[0]).slice(0, PREVIEW_CHARS);
  const label = labels.get(id);
  if (label) node.label = label;
  return node;
}

/**
 * 读整棵分支树：节点（各自的分支归属）、主分支上每条用户消息的兄弟、页头要的「当前分支之外的提问数」。
 * subConversations：子 Agent 的 conversation（runs.lane = conv:<n>、迁来的子 Agent lane），节点标 sub，不参与兄弟计算。
 */
export async function readBranchTree(storage: DurableDbStorage, subConversations: readonly number[] = []): Promise<BranchTree> {
  const { main, branches, labels } = await branchRecords(storage);
  const histories = new Map<string, EntryRecord[]>();
  const indexes = new Map<string, Map<string, number>>();
  for (const b of branches) {
    const h = await conversationEntries(storage, b);
    histories.set(String(b), h);
    indexes.set(String(b), new Map(h.map((e, i) => [String(e.id), i] as const)));
  }
  const mainHist = histories.get(String(main)) ?? [];
  const onMain = new Set(mainHist.map((e) => String(e.id)));

  // 节点：各分支的条目（共享前缀只出一次），父节点 = 在所属分支历史里的前一条
  const nodes: TreeNode[] = [];
  const seen = new Set<string>();
  for (const b of [main, ...branches.filter((x) => String(x) !== String(main))]) {
    const h = histories.get(String(b)) ?? [];
    h.forEach((e, i) => {
      const id = String(e.id);
      if (seen.has(id)) return;
      seen.add(id);
      nodes.push(nodeOf(e, i > 0 ? String(h[i - 1].id) : null, onMain.has(id) ? "main" : "alt", labels));
    });
  }
  for (const c of new Set(subConversations)) {
    if (!(await storage.conversation(c as unknown as ConversationId, cc))) continue;
    const h = await conversationEntries(storage, c as unknown as ConversationId);
    h.forEach((e, i) => {
      const id = String(e.id);
      if (seen.has(id)) return;
      seen.add(id);
      nodes.push(nodeOf(e, i > 0 ? String(h[i - 1].id) : null, "sub", labels));
    });
  }
  nodes.sort((a, b) => a.seq - b.seq);

  // 兄弟
  const lastId = (b: ConversationId) => Number(histories.get(String(b))?.at(-1)?.id ?? 0);
  const siblings: Record<string, SiblingInfo> = {};
  mainHist.forEach((u, i) => {
    if (!isUserEntry(u)) return;
    const p = forkPointOf(mainHist, i);
    const groups = new Map<string, { entry: EntryRecord; convs: ConversationId[] }>();
    for (const b of branches) {
      const e = nextUserAfter(histories.get(String(b))!, indexes.get(String(b))!, p);
      if (!e) continue;
      const k = keyOf(e);
      const g = groups.get(k) ?? { entry: e, convs: [] };
      g.convs.push(b);
      groups.set(k, g);
    }
    const ordered = [...groups.entries()].sort(([, a], [, b]) => tsOf(a.entry) - tsOf(b.entry) || Number(a.entry.id) - Number(b.entry.id));
    const pick = (convs: ConversationId[]) =>
      convs.find((c) => String(c) === String(main)) ?? convs.reduce((best, c) => (lastId(c) > lastId(best) ? c : best), convs[0]);
    siblings[String(u.id)] = {
      index: Math.max(0, ordered.findIndex(([, g]) => g.convs.some((c) => String(c) === String(main)))),
      total: ordered.length,
      targets: ordered.map(([, g]) => branchTarget(pick(g.convs))),
    };
  });

  // 当前分支之外的提问（同一条消息的多份副本只算一次）
  const mainKeys = new Set(mainHist.filter(isUserEntry).map(keyOf));
  const other = new Set<string>();
  for (const h of histories.values()) for (const e of h) if (isUserEntry(e) && !onMain.has(String(e.id)) && !mainKeys.has(keyOf(e))) other.add(keyOf(e));

  const tip = [...mainHist].reverse().find(isVisibleEntry);
  return { main, branches, histories, tipId: tip ? String(tip.id) : null, nodes, siblings, otherUserMessages: other.size };
}
