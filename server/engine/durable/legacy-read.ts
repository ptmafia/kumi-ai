// 旧格式会话正文的最小解析器（只给 V5 老会话迁移 migrate-sessions.ts 用，上线确认后连同迁移模块一起删，见 docs/LAUNCH-CHECKLIST.md）。
//
// 旧运行时（0.99 的 Core 包，已从依赖里移除）的会话正文有两种存法，内容是同一种「提交日志」：
//   - JSONL：DATA_DIR/sessions/<workspaceId>/<sessionId>.jsonl。第一行是 header（{ kind: "header", v: 4, ... }），
//     之后每行一次提交：一个写入对象，或写入对象的数组。最后一行没有换行符 = 写到一半（旧存储打开时同样忽略它）。
//   - db://：session_meta.storageVersion = 1 + session_commits 行（每行一次提交，writes 是写入数组的 JSON），按 seq 回放。
// 写入（CommittedWrite）的形状：
//   { kind: "entry", id, parentId, type, seq, timestamp, message? | summary + retainedTail? | customType + data? ... }
//   { kind: "value", op: "set" | "delete", seq, namespace, key, value? }   —— 用到 pi.branch.tip（分支 / lane 的 tip）与 pi.entry.label（标签）
//   { kind: "usage" | "list", ... }                                         —— 迁移用不到，跳过
// 只解析迁移用得到的部分：条目、各分支 tip、条目标签；认不出的写入跳过。日志本身坏了（JSON 解析不了、条目号重复、父条目不存在）
// 照旧存储的做法拒绝打开——迁移报错、这个会话留着旧数据下次再试，而不是迁出一段残缺的历史。
// messages 表（最早的正文格式）由 migrate-sessions.ts 直接读，这里不涉及。
import { inflateRows } from "../../blobs/payload.ts";
import { existsSync, readFileSync } from "node:fs";
import { repo } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta } from "../../db/entities.ts";

/** 旧日志里的一个条目（只留迁移用得到的字段） */
export type LegacyEntry = {
  id: string;
  parentId: string | null;
  seq: number;
  type: string;
  timestamp: number;
  message?: unknown;
  summary?: string;
  retainedTail?: unknown[];
  customType?: string;
};

/** 回放后的旧会话：条目（按 seq）、分支名 → tip（null = 空分支）、条目号 → 标签 */
export type LegacyLog = {
  entries: LegacyEntry[];
  byId: Map<string, LegacyEntry>;
  tips: Map<string, string | null>;
  labels: Map<string, string>;
};

const BRANCH_TIP = "pi.branch.tip";
const ENTRY_LABEL = "pi.entry.label";
/** 旧 JSONL header 的格式版本（Kumi 只写过 v4） */
const JSONL_FORMAT_VERSION = 4;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function emptyLog(): LegacyLog {
  return { entries: [], byId: new Map(), tips: new Map(), labels: new Map() };
}

/** 回放一次提交（写入数组）。认不出的写入跳过；条目号重复 / 父条目不存在抛错 */
export function replayCommit(log: LegacyLog, writes: unknown): void {
  const list = Array.isArray(writes) ? writes : [writes];
  for (const w of list) {
    if (!isRecord(w)) continue;
    if (w.kind === "entry") {
      if (typeof w.id !== "string") continue;
      const parentId = typeof w.parentId === "string" ? w.parentId : null;
      if (log.byId.has(w.id)) throw new Error(`旧会话日志里条目号重复：${w.id}`);
      if (parentId !== null && !log.byId.has(parentId)) throw new Error(`旧会话日志里父条目不存在：${parentId}`);
      const e: LegacyEntry = {
        id: w.id,
        parentId,
        seq: Number(w.seq) || 0,
        type: String(w.type ?? ""),
        timestamp: Number(w.timestamp) || 0,
      };
      if ("message" in w) e.message = w.message;
      if (typeof w.summary === "string") e.summary = w.summary;
      if (Array.isArray(w.retainedTail)) e.retainedTail = w.retainedTail;
      if (typeof w.customType === "string") e.customType = w.customType;
      log.entries.push(e);
      log.byId.set(e.id, e);
    } else if (w.kind === "value" && typeof w.key === "string") {
      const del = w.op === "delete";
      if (w.namespace === BRANCH_TIP) {
        if (del) log.tips.delete(w.key);
        else if (w.op === "set") log.tips.set(w.key, typeof w.value === "string" ? w.value : null);
      } else if (w.namespace === ENTRY_LABEL) {
        if (del) log.labels.delete(w.key);
        else if (w.op === "set" && typeof w.value === "string") log.labels.set(w.key, w.value);
      }
    }
  }
}

/** 解析一个旧 JSONL 会话文件的内容 */
export function parseJsonlLog(content: string, where = "JSONL"): LegacyLog {
  // 最后一行没有换行符 = 写到一半的提交，与旧存储一样忽略
  const end = content.lastIndexOf("\n");
  const lines = end < 0 ? [] : content.slice(0, end).split("\n");
  if (!lines.length || !lines[0]) throw new Error(`旧会话文件缺少 header：${where}`);
  let header: unknown;
  try {
    header = JSON.parse(lines[0]);
  } catch (e) {
    throw new Error(`旧会话文件 header 无法解析：${where}`, { cause: e });
  }
  if (!isRecord(header) || header.kind !== "header" || header.v !== JSONL_FORMAT_VERSION) throw new Error(`旧会话文件格式不支持：${where}`);
  const log = emptyLog();
  for (let i = 1; i < lines.length; i++) {
    let writes: unknown;
    try {
      writes = JSON.parse(lines[i]);
    } catch (e) {
      throw new Error(`旧会话文件第 ${i + 1} 行无法解析：${where}`, { cause: e });
    }
    replayCommit(log, writes);
  }
  return log;
}

/** 校验路径片段（与旧 sessions.ts 的 sessionIndexPath 同一套规则：不能为空、不含分隔符、不以 "." 开头） */
function assertSafeSegment(value: string, label: string): void {
  if (typeof value !== "string" || !value || value.includes("/") || value.includes("\\") || value.startsWith("."))
    throw new Error(`${label}不是合法的路径片段：${value}`);
}

/** 旧 JSONL 会话文件相对 DATA_DIR/sessions 的路径：`<workspaceId>/<sessionId>.jsonl` */
export function legacyJsonlPath(workspaceId: string, sessionId: string): string {
  assertSafeSegment(workspaceId, "workspaceId");
  assertSafeSegment(sessionId, "sessionId");
  return `${workspaceId}/${sessionId}.jsonl`;
}

/** 读一个旧 JSONL 会话文件（绝对路径）；文件不存在返回 undefined */
export function readJsonlLog(file: string): LegacyLog | undefined {
  if (!existsSync(file)) return undefined;
  return parseJsonlLog(readFileSync(file, "utf8"), file);
}

/** 旧 db:// 提交日志（session_meta.storageVersion = 1）；不存在或已是别的版本返回 undefined */
export async function readDbLog(workspaceId: string, sessionId: string, storageVersion = 1): Promise<LegacyLog | undefined> {
  const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (!meta || Number(meta.storageVersion) !== storageVersion) return undefined;
  const rows = await inflateRows(workspaceId, await repo(SessionCommits).find({ where: { sessionId, workspaceId }, select: { seq: true, writes: true }, order: { seq: "ASC" } }), "writes");
  const log = emptyLog();
  for (const row of rows) {
    let writes: unknown;
    try {
      writes = JSON.parse(row.writes);
    } catch (e) {
      throw new Error(`会话 ${sessionId} 的旧提交日志 seq=${row.seq} 无法解析`, { cause: e });
    }
    replayCommit(log, writes);
  }
  return log;
}

/** 分支（或 lane）上的条目号，从根到 tip；分支不存在返回 undefined，空分支返回 [] */
export function branchPath(log: LegacyLog, name: string): string[] | undefined {
  if (!log.tips.has(name)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  let cur = log.tips.get(name) ?? null;
  while (cur !== null) {
    const e = log.byId.get(cur);
    if (!e) throw new Error(`旧会话日志的分支 ${name} 断了：缺条目 ${cur}`);
    if (seen.has(cur)) throw new Error(`旧会话日志的分支 ${name} 成环`);
    seen.add(cur);
    out.push(cur);
    cur = e.parentId;
  }
  return out.reverse();
}
