// 老会话迁入 durable 存储（迁移计划 §5.3 恢复批 V5；§6「旧格式会话不迁移」因 3008 上有真实会话改为一次性迁移）。
//
// 迁谁：sessions 行里 storagePath 非空（JSONL 文件或 db:// 旧提交日志，session_meta.storageVersion = 1）或 messages 表
// 有行的会话，且还没有 durable 存储（session_meta.storageVersion = 2）。启动时幂等执行一遍：
// 迁过的会话有了 storageVersion = 2，下一次直接跳过。
//
// 怎么迁（映射规则）：
//   - 读：旧正文（JSONL 文件 / db:// 旧提交日志）由 legacy-read.ts 的最小解析器回放出全部条目、各分支 tip 与标签（不依赖旧 Core 包），
//     messages 表按旧读法 readSessionDetail 的四种状态规则合并（migratedAt 非空只取正文；有 storagePath 又有 messages 行时两边按时间
//     排序；只有 messages 行时只取它）。
//   - 主分支（main lane tip 的祖先链）→ 根 conversation，按原顺序逐条：
//       message user → pi.user；assistant → pi.assistant；toolResult → pi.tool-result（data.diagnostics 空）——model 都是原消息；
//       custom 且显示 → kumi.note（write.ts noteEntry，读路径按 data.message 原样还原）；custom 不显示 → kumi.hidden（model 为 user 文字）；
//       compaction → pi.compaction（model 为摘要，head = retainedTail 第一条在新存储里的条目，上下文与旧的「摘要 + 保留尾巴 + 之后」一致）；
//       branch_summary → kumi.hidden（与旧 convertToLlm 同一段文字）；custom 条目（非消息）与用量条目不带（旧运行时也不进上下文）。
//     messages 表的行另在 data.legacy 记原来的 runId / createdAt（读路径优先用它，与旧读法一致；JSONL 条目旧读法本来就按时间对运行）。
//   - 子 Agent 的 lane（runs.lane = sub:<runId>）→ 独立的 ownerless conversation；
//   - 被切走的兄弟分支 → 从根 conversation 分叉点 fork 出的 ownerless conversation（分叉点在第一条之前时为独立 conversation）；
//   - 条目标签、lane → conversation、fork 清单记在 session 文档 kumi.legacy 里（收尾批 E1 的分支界面按它读）。
//   - pi.agent 的模型 / 工具不迁：durable 运行每次开始按 Agent 重新 configure。旧的进行中状态（pi.op.* / pending）不迁。
//
// 怎么写（原子）：先在内存里用一个 Harness（只有内置任务，不跑任何东西）把全部提交建出来，记下每次提交的 writes；
// 再在一个数据库事务里：把旧的 db:// 提交日志与 session_meta 改挂到 `<id>~legacy` 名下（旧数据先不删，收尾批确认后再删）、
// 插入 storageVersion = 2 的 session_meta 与全部提交、把资产库里「存下的消息」的 entryId 换成新条目号。事务失败什么都不变，
// 下次启动再试；两个实例同时迁同一个会话时主键冲突让后到的回滚。JSONL 文件与 messages 表原样保留。
import { inflateRows, offloadPayload } from "../../blobs/payload.ts";
import { join } from "node:path";
import { In } from "typeorm";
import {
  Harness,
  MemoryStorage,
  ROOT_CONVERSATION_ID,
  createRegistry,
  defineDoc,
  type ConversationId,
  type EntryDraft,
  type EntryId,
  type EntryRecord,
  type Seq,
  type StorageWrite,
} from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { isUniqueViolation, repo, tx } from "../../db/data-source.ts";
import { AssetMessages, Assets, Messages, Runs, SessionCommits, SessionMeta, Sessions } from "../../db/entities.ts";
import { dataDir, now } from "../../store";
import { log } from "../../log";
import { DURABLE_STORAGE_VERSION, DurableDbStorage, type DurableStoreAddress } from "./storage.ts";
import { noteEntry, type KumiNoteMessage } from "./write.ts";
import { conversationEntries, withDurableReader, type DurableReader } from "./read.ts";
import { forgetSessionState } from "./replay-cache.ts";
import { branchPath, legacyJsonlPath, readDbLog, readJsonlLog, type LegacyEntry, type LegacyLog } from "./legacy-read.ts";

const cc = BACKGROUND_CONTEXT;

/** 旧数据改挂的会话号后缀（session_commits / session_meta 的 sessionId） */
export const LEGACY_SUFFIX = "~legacy";
export const legacyKey = (sessionId: string) => `${sessionId}${LEGACY_SUFFIX}`;

/** 迁移记录（session 文档）：子 Agent lane → conversation、兄弟分支 fork、条目标签（新条目号 → 标签） */
export type LegacyDocValue = {
  source: string;
  migratedAt: number;
  subLanes: Record<string, number>;
  forks: { conversationId: number; at: number | null }[];
  labels: Record<string, string>;
};
export const KumiLegacyDoc = defineDoc<LegacyDocValue>({
  kind: "kumi.legacy",
  version: 1,
  scope: "session",
  initial: () => ({ source: "", migratedAt: 0, subLanes: {}, forks: [], labels: {} }),
  // 只记增量（1.1 时没写即不写基线；1.4 起必须显式给出）
  checkpointWhen: () => false,
});

/** messages 表迁来的条目在 data.legacy 里带原来的运行号与时间 */
export type LegacyEntryInfo = { runId?: string; createdAt?: number };
export function legacyEntryInfo(entry: EntryRecord): LegacyEntryInfo | undefined {
  const d = entry.data as { legacy?: LegacyEntryInfo } | undefined;
  return d && typeof d === "object" && !Array.isArray(d) && d.legacy && typeof d.legacy === "object" ? d.legacy : undefined;
}

// ---------- 读旧会话 ----------

type AnyMessage = { role: string; content?: unknown; timestamp?: number; [k: string]: unknown };
/** 迁移的最小单位：一条旧消息（或摘要），带排序用的时间与可选的旧 messages 表信息 */
type Item =
  | { kind: "message"; oldId: string; message: AnyMessage; at: number; legacy?: LegacyEntryInfo }
  | { kind: "compaction"; oldId: string; summary: string; retainedTail: AnyMessage[]; at: number }
  | { kind: "branch_summary"; oldId: string; summary: string; at: number };

type LegacySession = {
  root: Item[];
  subLanes: { lane: string; items: Item[] }[];
  /** 兄弟分支：分叉点（主分支上的旧条目号；null = 第一条之前）与分支上的条目 */
  forks: { at: string | null; items: Item[] }[];
  labels: Map<string, string>;
  source: string;
};

function itemOf(e: LegacyEntry): Item | null {
  const at = (e as { timestamp?: number }).timestamp ?? 0;
  if (e.type === "message") {
    const m = (e as { message: AnyMessage }).message;
    if (!m || typeof m !== "object") return null;
    return { kind: "message", oldId: e.id, message: m, at: typeof m.timestamp === "number" ? m.timestamp : at };
  }
  if (e.type === "compaction") return { kind: "compaction", oldId: e.id, summary: e.summary ?? "", retainedTail: (e.retainedTail ?? []) as AnyMessage[], at };
  if (e.type === "branch_summary") return e.summary ? { kind: "branch_summary", oldId: e.id, summary: e.summary, at } : null;
  return null;
}

function ancestors(byId: Map<string, LegacyEntry>, start: string | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur = start ?? null;
  while (cur && !seen.has(cur) && byId.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = byId.get(cur)!.parentId;
  }
  return out.reverse();
}

/** 旧 JSONL 会话文件的绝对路径 */
const jsonlFile = (workspaceId: string, sessionId: string) => join(dataDir, "sessions", legacyJsonlPath(workspaceId, sessionId));

/** 读旧正文（JSONL 或 db:// 旧提交日志）；不在了返回 undefined */
async function readBody(workspaceId: string, sessionId: string, storagePath: string): Promise<LegacyLog | undefined> {
  if (storagePath.startsWith("db://")) {
    const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
    if (!meta || Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) return undefined;
    return readDbLog(workspaceId, sessionId, Number(meta.storageVersion));
  }
  return readJsonlLog(jsonlFile(workspaceId, sessionId));
}

async function readLegacy(row: { id: string; workspaceId: string; storagePath: string | null; migratedAt: number | null }): Promise<LegacySession> {
  const { id: sessionId, workspaceId } = row;
  const out: LegacySession = { root: [], subLanes: [], forks: [], labels: new Map(), source: "" };
  // messages 表（spec 早期的正文）：migratedAt 非空时 JSONL 里已经有同一段历史，不再取
  const tableItems: Item[] = row.migratedAt
    ? []
    : (
        // 超过 64 KB 的旧消息由迁移 1758000080900 转存进对象存储，这里取回原文
        await inflateRows(
          workspaceId,
          await repo(Messages).find({
            where: { workspaceId, sessionId },
            select: { seq: true, id: true, role: true, content: true, data: true, runId: true, createdAt: true },
            order: { seq: "ASC" },
          }),
          "content",
          "data",
        )
      ).map((m) => {
        let message: AnyMessage;
        try {
          message = JSON.parse(m.data);
        } catch {
          message = { role: m.role, content: m.content };
        }
        if (!message || typeof message !== "object") message = { role: m.role, content: m.content };
        return { kind: "message" as const, oldId: m.id, message, at: Number(m.createdAt), legacy: { runId: m.runId, createdAt: Number(m.createdAt) } };
      });
  const sources: string[] = [];
  if (tableItems.length) sources.push("messages");

  let mainItems: Item[] = [];
  const log = row.storagePath ? await readBody(workspaceId, sessionId, row.storagePath) : undefined;
  if (row.storagePath && log) {
    sources.push(row.storagePath.startsWith("db://") ? "db" : "jsonl");
    const { entries, byId } = log;
    // 与旧读法 branch.findEntries oldestFirst 同序（主分支路径）
    const mainPath = branchPath(log, "main") ?? [];
    const onMain = new Set(mainPath);
    const covered = new Set(mainPath);
    mainItems = mainPath.map((id) => itemOf(byId.get(id)!)).filter((x): x is Item => !!x);
    // 子 Agent 的 lane（从根建，与主分支不相交）
    const laneRows = (await repo(Runs).find({ where: { workspaceId, sessionId }, select: { id: true, lane: true }, order: { createdAt: "ASC" } })) as { lane: string | null }[];
    for (const lane of [...new Set(laneRows.map((r) => r.lane).filter((l): l is string => !!l))]) {
      const lanePath = branchPath(log, lane);
      if (!lanePath) continue;
      const path = lanePath.filter((id) => !onMain.has(id));
      for (const id of path) covered.add(id);
      const items = path.map((id) => itemOf(byId.get(id)!)).filter((x): x is Item => !!x);
      if (items.length) out.subLanes.push({ lane, items });
    }
    // 兄弟分支：没被主分支 / 子 lane 盖住的叶子，各自从分叉点往下
    const hasChild = new Set(entries.map((e) => e.parentId).filter((p): p is string => !!p));
    for (const e of entries) {
      if (covered.has(e.id) || hasChild.has(e.id)) continue;
      const path = ancestors(byId, e.id);
      let cut = -1;
      for (let i = path.length - 1; i >= 0; i--)
        if (onMain.has(path[i])) {
          cut = i;
          break;
        }
      const own = path.slice(cut + 1).sort((a, b) => byId.get(a)!.seq - byId.get(b)!.seq);
      const items = own.map((id) => itemOf(byId.get(id)!)).filter((x): x is Item => !!x);
      if (items.length) out.forks.push({ at: cut >= 0 ? path[cut] : null, items });
    }
    for (const e of entries) {
      const label = log.labels.get(e.id);
      if (label) out.labels.set(e.id, label);
    }
  }
  // 顺序与旧读法（readSessionDetail）给人看的一致：有正文且没标 migratedAt 时，messages 表与正文合在一起按消息时间稳定排序
  // （工具运行中用户插进来的话，时间早于工具结果，排在它前面）；摘要等不显示的条目跟着路径上的前一条走。
  // 给模型的上下文：durable 把每个工具结果挪回它的调用后面（orderToolResults），与旧的按路径顺序相同。
  if (row.storagePath && !row.migratedAt) {
    let key = 0;
    const keyed = [...tableItems.map((item) => ({ item, key: item.at })), ...mainItems.map((item) => ({ item, key: item.kind === "message" ? (key = item.at) : key }))];
    out.root = keyed.sort((a, b) => a.key - b.key).map((x) => x.item);
  } else out.root = tableItems.length ? tableItems : mainItems;
  out.source = sources.join("+") || "empty";
  return out;
}

// ---------- 旧条目 → durable 条目 ----------

const COMPACTION_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const COMPACTION_SUFFIX = "\n</summary>";
const BRANCH_PREFIX = "The following is a summary of a branch that this conversation came back from:\n\n<summary>\n";
const BRANCH_SUFFIX = "</summary>";

const userText = (text: string, timestamp: number) => ({ role: "user" as const, content: [{ type: "text" as const, text }], timestamp });
const textOfContent = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("\n") : "";
const withLegacy = (data: Record<string, unknown>, legacy?: LegacyEntryInfo) => (legacy ? { ...data, legacy } : data);

/** 一条旧消息 → durable 条目草稿；认不出的角色返回 null（旧 convertToLlm 也丢掉） */
function messageDraft(m: AnyMessage, legacy?: LegacyEntryInfo): EntryDraft | null {
  const ts = typeof m.timestamp === "number" ? m.timestamp : (legacy?.createdAt ?? now());
  const message = typeof m.timestamp === "number" ? m : { ...m, timestamp: ts };
  const data = legacy ? { legacy } : undefined;
  switch (m.role) {
    case "user":
      return { kind: "pi.user", model: [message as never], ...(data ? { data } : {}) };
    case "assistant":
      return { kind: "pi.assistant", model: [message as never], ...(data ? { data } : {}) };
    case "toolResult":
      return { kind: "pi.tool-result", model: [message as never], data: withLegacy({ diagnostics: [] }, legacy) as never };
    case "custom": {
      if ((m as { display?: unknown }).display === false)
        return { kind: "kumi.hidden", model: [userText(textOfContent(m.content), ts)], data: withLegacy({ type: String((m as { customType?: unknown }).customType ?? "custom") }, legacy) as never };
      const e = noteEntry(message as unknown as KumiNoteMessage);
      return { kind: e.kind, model: e.model, data: withLegacy(e.data as Record<string, unknown>, legacy) as never };
    }
    case "compactionSummary":
      return { kind: "kumi.hidden", model: [userText(COMPACTION_PREFIX + String((m as { summary?: unknown }).summary ?? "") + COMPACTION_SUFFIX, ts)], data: { type: "compaction_summary" } };
    case "branchSummary":
      return { kind: "kumi.hidden", model: [userText(BRANCH_PREFIX + String((m as { summary?: unknown }).summary ?? "") + BRANCH_SUFFIX, ts)], data: { type: "branch_summary" } };
    default:
      return null;
  }
}

const sameMessage = (a: AnyMessage, b: AnyMessage) => a.role === b.role && a.timestamp === b.timestamp && textOfContent(a.content) === textOfContent(b.content);

/** 往一个 conversation 依次写一组 Item；返回旧条目号 → 新条目号 */
async function appendItems(harness: Harness, conversationId: ConversationId, items: Item[], idMap: Map<string, number>): Promise<number> {
  const CHUNK = 100;
  // 本 conversation 里已写的消息（旧消息 + 新条目号），给摘要找保留尾巴的起点
  const written: { message: AnyMessage; id: number }[] = [];
  let count = 0;
  for (let i = 0; i < items.length; i += CHUNK) {
    const chunk = items.slice(i, i + CHUNK);
    await harness.commit(async (t) => {
      for (const item of chunk) {
        let draft: EntryDraft | null;
        if (item.kind === "message") draft = messageDraft(item.message, item.legacy);
        else if (item.kind === "branch_summary") draft = { kind: "kumi.hidden", model: [userText(BRANCH_PREFIX + item.summary + BRANCH_SUFFIX, item.at)], data: { type: "branch_summary" } };
        else {
          // 旧上下文 = 摘要 + retainedTail + 之后的条目。retainedTail 是摘要之前最后几条消息的拷贝：找到第一条在本 conversation
          // 里对应的条目当 head；空尾巴 = 从摘要本身开始；对不上时按条数往回数
          const tail = item.retainedTail.filter((m) => m.role !== "compactionSummary" && m.role !== "branchSummary");
          let head: EntryId | "self" = "self";
          if (tail.length) {
            const first = tail[0];
            const hit = [...written].reverse().find((w) => sameMessage(w.message, first));
            const byCount = written[written.length - tail.length];
            const target = hit ?? byCount ?? written[0];
            if (target) head = target.id as EntryId;
          }
          draft = { kind: "pi.compaction", head, model: [userText(COMPACTION_PREFIX + item.summary + COMPACTION_SUFFIX, item.at)], data: { reason: "threshold" } };
        }
        if (!draft) continue;
        const rec = await t.appendEntry(conversationId, draft);
        idMap.set(item.oldId, Number(rec.id));
        if (item.kind === "message") written.push({ message: item.message, id: Number(rec.id) });
        count++;
      }
    }, cc);
  }
  return count;
}

type Built = { commits: { seq: number; writes: string }[]; idMap: Map<string, number>; entries: number };

/** 在内存里建出 durable 存储的全部提交 */
async function build(legacy: LegacySession): Promise<Built> {
  const memory = new MemoryStorage();
  const commits: { seq: number; writes: string }[] = [];
  const storage = new Proxy(memory, {
    get(target, prop) {
      if (prop === "commit")
        return async (writes: readonly StorageWrite[]) => {
          const prepared = target.prepareCommit(writes);
          commits.push({ seq: Number(prepared.seq), writes: JSON.stringify(prepared.writes) });
          return prepared.apply();
        };
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, cc);
  const idMap = new Map<string, number>();
  let entries = 0;
  try {
    const root = await harness.root(cc);
    entries += await appendItems(harness, root.id, legacy.root, idMap);
    const subLanes: Record<string, number> = {};
    for (const { lane, items } of legacy.subLanes) {
      const conv = await harness.commit((t) => t.createConversation({ ownership: { kind: "ownerless" } }), cc);
      entries += await appendItems(harness, conv.id, items, idMap);
      subLanes[lane] = Number(conv.id);
    }
    const forks: LegacyDocValue["forks"] = [];
    for (const f of legacy.forks) {
      const at = f.at === null ? undefined : idMap.get(f.at);
      const conv = await harness.commit(
        (t) => (at === undefined ? t.createConversation({ ownership: { kind: "ownerless" } }) : t.forkConversation(root.id, at as EntryId, { ownership: { kind: "ownerless" } })),
        cc,
      );
      entries += await appendItems(harness, conv.id, f.items, idMap);
      forks.push({ conversationId: Number(conv.id), at: at ?? null });
    }
    const labels: Record<string, string> = {};
    for (const [oldId, label] of legacy.labels) {
      const n = idMap.get(oldId);
      if (n !== undefined) labels[String(n)] = label;
    }
    await harness.commit(async (t) => {
      const doc = await t.doc(KumiLegacyDoc);
      doc.source = legacy.source;
      doc.migratedAt = now();
      doc.subLanes = subLanes;
      doc.forks = forks;
      doc.labels = labels;
    }, cc);
  } finally {
    await harness.close(cc).catch(() => undefined);
  }
  // 落库前按 DurableDbStorage.open 的方式回放一遍：日志有问题就不写
  const check = new MemoryStorage();
  for (const c of commits) check.prepareCommit(JSON.parse(c.writes) as StorageWrite[], c.seq as Seq).apply();
  return { commits, idMap, entries };
}

// ---------- 落库 ----------

type Row = { id: string; workspaceId: string; storagePath: string | null; migratedAt: number | null; createdAt: number };

/** 测试用：落库的每批条数、每批插入前的钩子（注入失败，验证整体回滚） */
type PersistHooks = { batchSize?: number; beforeBatch?: (batch: number) => void };
let persistHooks: PersistHooks | undefined;
export function _setPersistHooksForTests(h: PersistHooks | undefined): void {
  persistHooks = h;
}

/**
 * 原子写入；已经是 durable（别的实例先迁完）返回 false。两个实例同时迁同一个会话时，两边都可能在事务里读到「还没迁」：
 * 后提交的一方插 session_meta 时撞唯一键（pg 上等前一方提交后报错，整个事务回滚）——这时重读元数据，已是 durable 就当跳过。
 */
async function persist(row: Row, built: Built): Promise<boolean> {
  try {
    return await persistOnce(row, built);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const meta = await repo(SessionMeta).findOne({ where: { sessionId: row.id }, select: { sessionId: true, storageVersion: true } });
    if (meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) return false;
    throw e;
  }
}

async function persistOnce(row: Row, built: Built): Promise<boolean> {
  const { id: sessionId, workspaceId } = row;
  const backup = legacyKey(sessionId);
  if (backup.length > 64) throw new Error(`会话号过长，无法保留旧数据：${sessionId}`);
  const ts = now();
  const batch = persistHooks?.batchSize ?? 50;
  return tx(async () => {
    const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true, createdAt: true } });
    if (meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) return false;
    if (meta) {
      // 旧的 db:// 正文：提交日志与元数据改挂到 <id>~legacy，腾出 (sessionId, seq) 主键
      await repo(SessionCommits).update({ sessionId, workspaceId }, { sessionId: backup });
      await repo(SessionMeta).update({ sessionId, workspaceId }, { sessionId: backup });
    }
    await repo(SessionMeta).insert({ sessionId, workspaceId, createdAt: meta ? Number(meta.createdAt) : Number(row.createdAt) || ts, storageVersion: DURABLE_STORAGE_VERSION, updatedAt: ts });
    // 单条超过 64 KB 的提交内容存进对象存储、库里留引用（与 storage.ts 写入时同一规则）
    for (const c of built.commits) c.writes = await offloadPayload(workspaceId, c.writes);
    for (let i = 0, n = 1; i < built.commits.length; i += batch, n++) {
      persistHooks?.beforeBatch?.(n);
      await repo(SessionCommits).insert(built.commits.slice(i, i + batch).map((c) => ({ sessionId, seq: c.seq, workspaceId, writes: c.writes, timestamp: ts })));
    }
    // 资产库里存下的消息：entryId 换成新条目号
    // 只改本工作空间的（asset_messages 没有 workspaceId 列，按资产行限定；安全复审 R）
    const found = await repo(AssetMessages).find({ where: { sessionId }, select: { id: true, entryId: true } });
    // asset_messages 的 id 是明细行号（assets.locatorId）
    const mine = found.length ? new Set((await repo(Assets).find({ where: { locatorId: In(found.map((x) => x.id)), workspaceId }, select: { id: true, locatorId: true } })).map((a) => a.locatorId)) : new Set<string | null>();
    const saved = found.filter((x) => mine.has(x.id));
    for (const s of saved) {
      const n = built.idMap.get(s.entryId);
      if (n !== undefined) await repo(AssetMessages).update({ id: s.id }, { entryId: String(n) });
    }
    return true;
  });
}

export type SessionMigrationResult = { status: "migrated" | "skipped"; entries: number };

/** 迁一个会话（已是 durable 就跳过）。读旧数据或落库失败时抛错，什么都不改 */
export async function migrateLegacySession(row: Row): Promise<SessionMigrationResult> {
  const meta = await repo(SessionMeta).findOne({ where: { sessionId: row.id, workspaceId: row.workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) return { status: "skipped", entries: 0 };
  const legacy = await readLegacy(row);
  const built = await build(legacy);
  const ok = await persist(row, built);
  if (ok) forgetSessionState({ workspaceId: row.workspaceId, sessionId: row.id });
  return { status: ok ? "migrated" : "skipped", entries: ok ? built.entries : 0 };
}

export type MigrationReport = { candidates: number; migrated: number; skipped: number; failed: number; entries: number; ms: number; failures: { sessionId: string; error: string }[] };

/** 需要迁的会话：有旧正文（storagePath 或 messages 行）、还没有 durable 存储 */
async function candidates(): Promise<Row[]> {
  const rows = (await repo(Sessions).find({ select: { id: true, workspaceId: true, storagePath: true, migratedAt: true, createdAt: true } })) as Row[];
  const durable = new Set(
    (await repo(SessionMeta).find({ where: { storageVersion: DURABLE_STORAGE_VERSION }, select: { sessionId: true } })).map((m) => m.sessionId),
  );
  const pending = rows.filter((r) => !durable.has(r.id));
  const withBody = pending.filter((r) => !!r.storagePath);
  const rest = pending.filter((r) => !r.storagePath);
  const fromTable = new Set<string>();
  for (let i = 0; i < rest.length; i += 500) {
    const ids = rest.slice(i, i + 500).map((r) => r.id);
    const wsOf = new Map(rest.slice(i, i + 500).map((r) => [r.id, r.workspaceId] as const));
    // messages 行要与会话同一工作空间才算（安全复审 R）
    for (const m of await repo(Messages).find({ where: { sessionId: In(ids) }, select: { seq: true, sessionId: true, workspaceId: true } })) if (wsOf.get(m.sessionId) === m.workspaceId) fromTable.add(m.sessionId);
  }
  return [...withBody, ...rest.filter((r) => fromTable.has(r.id))].sort((a, b) => a.createdAt - b.createdAt);
}

/** 同一会话在本进程里同时只迁一次（后台迁移与按需迁移撞上时后到的等前一个） */
const inflight = new Map<string, Promise<SessionMigrationResult>>();
function migrateOnce(row: Row): Promise<SessionMigrationResult> {
  const running = inflight.get(row.id);
  if (running) return running;
  const p = migrateLegacySession(row).finally(() => inflight.delete(row.id));
  inflight.set(row.id, p);
  return p;
}

/**
 * 迁移全部老会话（幂等）。一个会话失败不影响其它，失败的会话下次启动再试；它在 durable 轨道下的读写由
 * assertMigrated 拦住，不会建出一份空的新存储把旧历史盖掉。yieldEvery：每迁这么多个会话让出一次事件循环（后台迁移用，
 * 期间请求照常处理）。
 */
export async function migrateLegacySessions(o: { yieldEvery?: number } = {}): Promise<MigrationReport> {
  const started = Date.now();
  const report: MigrationReport = { candidates: 0, migrated: 0, skipped: 0, failed: 0, entries: 0, ms: 0, failures: [] };
  const rows = await candidates();
  report.candidates = rows.length;
  let n = 0;
  for (const row of rows) {
    if (o.yieldEvery && ++n % o.yieldEvery === 0) await new Promise((r) => setImmediate(r));
    try {
      const r = await migrateOnce(row);
      if (r.status === "migrated") {
        report.migrated++;
        report.entries += r.entries;
      } else report.skipped++;
    } catch (e) {
      report.failed++;
      report.failures.push({ sessionId: row.id, error: e instanceof Error ? e.message : String(e) });
      log.warn("老会话迁入 durable 存储失败", { sessionId: row.id, err: e });
    }
  }
  report.ms = Date.now() - started;
  if (report.candidates) log.info(`老会话迁移：${report.migrated} 个已迁（${report.entries} 条），${report.skipped} 个跳过，${report.failed} 个失败，用时 ${report.ms} ms`);
  return report;
}

/**
 * durable 轨道要给一个会话建新存储之前调用：有旧正文却还没迁（后台迁移还没轮到，或迁移失败过）就先迁一次，再失败就抛错——
 * 不让 durable 存储从空白开始，把旧历史盖掉。
 */
export async function assertMigrated(workspaceId: string, sessionId: string): Promise<void> {
  const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) return;
  const row = (await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, workspaceId: true, storagePath: true, migratedAt: true, createdAt: true } })) as Row | null;
  if (!row) return;
  if (!row.storagePath && !(await repo(Messages).exists({ where: { sessionId, workspaceId } }))) return;
  await migrateOnce(row);
}

// ---------- 后台迁移（性能报告 2026-10-13 §3.5：不阻塞启动与请求） ----------

/** 后台迁移还没跑完（或跑完仍有失败的会话）：读路径遇到旧格式会话时按需迁（assertMigrated） */
let pending = false;
let running: Promise<MigrationReport> | null = null;

export function legacyMigrationPending(): boolean {
  return pending;
}

/** 启动早期调用：后台迁移还没开始，但从现在起读写路径遇到旧格式会话就按需迁 */
export function markLegacyMigrationPending(): void {
  if (!running) pending = true;
}

/**
 * 启动后在后台迁移老会话：不等它、服务立即可用；每迁一个会话让出一次事件循环。还没轮到的会话被访问时由读写路径按需迁
 * （DurableDbStorage.open / create、withDurableReader 调 assertMigrated），与后台迁移在进程内去重。
 */
export function startLegacyMigration(): Promise<MigrationReport> {
  if (running) return running;
  pending = true;
  running = migrateLegacySessions({ yieldEvery: 1 })
    .then((r) => {
      pending = r.failed > 0;
      return r;
    })
    .catch((e) => {
      log.error("老会话迁移失败", { err: e });
      return { candidates: 0, migrated: 0, skipped: 0, failed: 1, entries: 0, ms: 0, failures: [{ sessionId: "", error: e instanceof Error ? e.message : String(e) }] };
    });
  return running;
}

/** 测试用 */
export function _resetLegacyMigrationForTests(): void {
  pending = false;
  running = null;
}

/** 删除会话时顺带清掉迁移前的旧数据（<id>~legacy 提交日志、JSONL 文件）；messages 行随 sessions 行级联删除 */
export async function deleteLegacySessionData(workspaceId: string, sessionId: string, storagePath: string | null | undefined): Promise<void> {
  const backup = legacyKey(sessionId);
  await repo(SessionCommits).delete({ sessionId: backup, workspaceId });
  await repo(SessionMeta).delete({ sessionId: backup, workspaceId });
  if (storagePath && !storagePath.startsWith("db://")) {
    const { rm } = await import("node:fs/promises");
    await rm(jsonlFile(workspaceId, sessionId), { force: true });
  }
}

// ---------- 读：迁来的子 Agent lane ----------

async function legacyDoc(storage: DurableReader): Promise<LegacyDocValue | undefined> {
  const rec = await storage.findDocument({ kind: KumiLegacyDoc.definition.kind, scope: { kind: "session" } }, "current", cc);
  if (!rec) return undefined;
  return (await storage.document(rec.id, "current", cc))?.value as unknown as LegacyDocValue | undefined;
}

/** 迁来的子 Agent lane 的条目（lane → 条目，按先后）；不是迁来的会话（没有 kumi.legacy 文档）返回 undefined */
export async function legacyLaneEntries(address: DurableStoreAddress, lanes: string[]): Promise<Map<string, EntryRecord[]> | undefined> {
  return withDurableReader(address, async (s) => {
    if (!s) return undefined;
    const doc = await legacyDoc(s);
    if (!doc) return undefined;
    const out = new Map<string, EntryRecord[]>();
    for (const lane of lanes) {
      const conv = doc.subLanes?.[lane];
      if (conv) out.set(lane, await conversationEntries(s, conv as unknown as ConversationId));
    }
    return out;
  });
}

/** 迁移记录（测试 / 收尾批 E1 用） */
export async function readLegacyDoc(address: DurableStoreAddress): Promise<LegacyDocValue | undefined> {
  return withDurableReader(address, async (s) => (s ? legacyDoc(s) : undefined));
}

export { ROOT_CONVERSATION_ID };
