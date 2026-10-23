// 会话分支的记录（收尾批 E1：分支改 fork）。
//
// durable 的条目只追加、不能改写，「切到另一条分支」= 换一个 conversation 当主分支：
//   - 编辑重发 / 重新生成：从当前主分支在「这一轮之前」fork 出新的 ownerless conversation，新消息提交到它上面；
//   - 切换分支：主分支指向另一个已有的 conversation（或在某条消息处再 fork 一个）。
// 哪个 conversation 是主分支、有哪些分支、条目标签，记在 session 文档 kumi.branch 里（与 fork 同一次提交写）。
// 根 conversation（pi-durable 的 ROOT_CONVERSATION_ID）始终是一条分支；迁来的老会话的兄弟分支记在 kumi.legacy.forks 里
// （durable/migrate-sessions.ts），读的时候并进来，标签同理（kumi.branch.labels 覆盖 kumi.legacy.labels，空串 = 已清除）。
//
// 单独成文件：读路径（read.ts）与宿主（host.ts）都要它，只依赖 pi-durable 的文档定义。
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID, defineDoc, type ConversationId } from "@earendil-works/pi-durable";
import type { DurableReader } from "./read.ts";

const cc = BACKGROUND_CONTEXT;

export type BranchDocValue = {
  /** 主分支（当前显示、新消息提交到的）conversation；0 = 根 conversation */
  current: number;
  /** fork 出来的分支 conversation（按创建先后） */
  forks: number[];
  /** 条目标签（条目号 → 标签；空串 = 清除了迁来的标签） */
  labels: Record<string, string>;
};

export const KumiBranchDoc = defineDoc<BranchDocValue>({
  kind: "kumi.branch",
  version: 1,
  scope: "session",
  initial: () => ({ current: 0, forks: [], labels: {} }),
  // 只记增量（1.1 时没写即不写基线；1.4 起必须显式给出）
  checkpointWhen: () => false,
});

/** 迁来的老会话的分支记录（kumi.legacy，只读用到的两项） */
type LegacyBranches = { forks?: { conversationId: number }[]; labels?: Record<string, string> };

async function sessionDoc<T>(storage: DurableReader, kind: string): Promise<T | undefined> {
  const rec = await storage.findDocument({ kind, scope: { kind: "session" } }, "current", cc);
  if (!rec) return undefined;
  return (await storage.document(rec.id, "current", cc))?.value as T | undefined;
}

export const ROOT_CONVERSATION = ROOT_CONVERSATION_ID as ConversationId;

/** 主分支的 conversation 号（没有记录或记的 conversation 不在了 → 根） */
export async function mainConversationId(storage: DurableReader): Promise<ConversationId> {
  const doc = await sessionDoc<BranchDocValue>(storage, KumiBranchDoc.definition.kind);
  const cur = Number(doc?.current) || 0;
  if (!cur || String(cur) === String(ROOT_CONVERSATION)) return ROOT_CONVERSATION;
  return (await storage.conversation(cur as unknown as ConversationId, cc)) ? (cur as unknown as ConversationId) : ROOT_CONVERSATION;
}

export type BranchRecords = {
  main: ConversationId;
  /** 全部分支 conversation：根、fork 出来的、迁来的兄弟分支（去重，按号） */
  branches: ConversationId[];
  /** 合并后的标签（已清除的不在里面） */
  labels: Map<string, string>;
};

/** 读分支记录（kumi.branch 并上迁来的 kumi.legacy） */
export async function branchRecords(storage: DurableReader): Promise<BranchRecords> {
  const doc = await sessionDoc<BranchDocValue>(storage, KumiBranchDoc.definition.kind);
  const legacy = await sessionDoc<LegacyBranches>(storage, "kumi.legacy");
  const ids = new Set<number>([Number(ROOT_CONVERSATION)]);
  for (const f of legacy?.forks ?? []) ids.add(Number(f.conversationId));
  for (const f of doc?.forks ?? []) ids.add(Number(f));
  const branches: ConversationId[] = [];
  for (const id of [...ids].sort((a, b) => a - b))
    if (await storage.conversation(id as unknown as ConversationId, cc)) branches.push(id as unknown as ConversationId);
  const labels = new Map<string, string>();
  for (const [k, v] of Object.entries({ ...(legacy?.labels ?? {}), ...(doc?.labels ?? {}) })) if (v) labels.set(k, v);
  return { main: await mainConversationId(storage), branches, labels };
}
