// 会话仓库：会话正文（消息树、分支、条目）存 JSONL 文件，SQLite 只留索引与元数据。
//
// 物理路径固定为 data/sessions/<workspaceId>/<sessionId>.jsonl（见设计文档 §4.1/§4.4：
// 删除租户 = 删目录 + 删 SQLite 行，满足 APPI 删除权）。
//
// 实现说明（与 brief 字面描述「用 JsonlSessionRepo 构造」有一处刻意偏离，原因如下）：
//
// `JsonlSessionRepo.create()` 自己算目录/文件名——按 cwd 分桶成 `--<cwd 编码>--/`
// 目录、文件名再加 `<createdAt 时间戳>_<id>` 前缀（见其 dist 源码 sessionDirectoryName()/
// sessionFileName()，两者都是模块私有函数，没有任何选项能关掉）。这套命名跟本任务
// 要求的扁平路径 `<workspaceId>/<sessionId>.jsonl` 结构性不兼容，无法通过传参绕开。
//
// 更严重的是：实测发现 `JsonlSessionRepo` 的目录分桶逻辑本身在 `createLocalFileSystem`
// 上会直接崩溃——`repo.root()`/`resolveCreateDestination()` 用 `fileSystem.absolutePath()`
// 算出一个真实操作系统绝对路径后，会把它原样喂回 `fileSystem.joinPath()`/`exists()`，
// 但 `createLocalFileSystem`（Task 2）的 `safeRelative()` 对任何看起来是绝对路径的输入
// 一律拒绝（`resolveTextual` 里 `posixPath.isAbsolute` 分支），哪怕这个"绝对路径"就是
// 它自己的 root。这与 Core 的接口文档矛盾——`FileSystem` 类型注释明确写着
// "Paths passed to methods may be absolute or relative to cwd."——所以这是
// server/studio/filesystem.ts 里的一个真实契约缺陷，用 `.create()` 会在任何非空
// workspace 目录下 100% 复现（已用一次性脚本验证，见 task-4-report.md）。
//
// 本任务不允许改 filesystem.ts（Task 2 刚定稿），JsonlStorage（真正做路径可控读写的
// 底层类）也没有从包的 exports 字段里公开、深路径导入会被 Node 的 ERR_PACKAGE_PATH_NOT_EXPORTED
// 拒绝（同样已实测确认），所以两条"正统"路线都走不通。
//
// 折中方案：完全不调用 `repo.create()`，只用 `repo.open()`——它只是把我们给的
// `JsonlSessionMetadata.path` 原样交给 `JsonlStorage.open()` 去读，从不触发那条
// 会崩溃的绝对路径分桶逻辑。新会话第一次打开时，我们自己按 Core 文档里
// `JsonlStorageHeader` 的形状手写那一行 header JSON（`kind:"header"` 那一行，
// 跟 repo.create() 内部写的字节完全一样，格式版本号 `v:4` 是该类型定义里的字面量
// 常量，包没有导出，这里按文档固定值镜像），再统一走 `repo.open()`。分支/条目/
// 提交格式之后全部交给 Core 处理，我们没有重新发明 JSONL 存储格式，只是跳过了
// `create()` 这一层有缺陷的路径计算。
import { join } from "node:path";
import {
  BACKGROUND_CONTEXT,
  JsonlSessionRepo,
  JSONL_STORAGE_VERSION,
  type Context as ChordContext,
  type JsonlSessionMetadata,
  type Session,
} from "@earendil-works/pi-agent-core";
import { createLocalFileSystem } from "./filesystem";
import { dataDir, db, now, type Context } from "../store";

/** JsonlStorageHeader.v 的字面量版本号。包没有导出这个常量（见文件头注释），
 * 但它是稳定的公开线上格式标记，跟 JsonlSessionRepo.create() 内部写的值一致。 */
const JSONL_FORMAT_VERSION = 4;

const sessionsFileSystem = createLocalFileSystem(join(dataDir, "sessions"));

/** 每个工作空间一个 JsonlSessionRepo 实例，避免重复构造；仓库自身的 openSessions
 * 登记表也借此按工作空间隔离，同一会话不会被同时 open 两次。 */
const repoByWorkspace = new Map<string, JsonlSessionRepo>();
function repoFor(workspaceId: string): JsonlSessionRepo {
  let repo = repoByWorkspace.get(workspaceId);
  if (!repo) {
    repo = new JsonlSessionRepo({ fileSystem: sessionsFileSystem, sessionsRoot: "." });
    repoByWorkspace.set(workspaceId, repo);
  }
  return repo;
}

/** 已打开的 Session，按 (workspaceId, sessionId) 缓存。`JsonlSessionRepo.open()`
 * 对同一 key 重复 open 会直接抛错，所以这层缓存不是性能优化，是正确性要求：
 * 保证同一会话在进程内只被 open 一次，重复调用 openSessionStore 拿到的是同一个
 * Session 实例。 */
const openSessions = new Map<string, Promise<Session<JsonlSessionMetadata>>>();

function cacheKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}\0${sessionId}`;
}

/** 会话正文 jsonl 文件相对 data/sessions/ 的路径：`<workspaceId>/<sessionId>.jsonl`。 */
export function sessionIndexPath(workspaceId: string, sessionId: string): string {
  return `${workspaceId}/${sessionId}.jsonl`;
}

type SessionRow = { storagePath: string | null; createdAt: number } | undefined;

function upsertSessionRow(
  workspaceId: string,
  sessionId: string,
  storagePath: string,
): SessionRow {
  const existing = db
    .prepare("SELECT storagePath, createdAt FROM sessions WHERE id=? AND workspaceId=?")
    .get(sessionId, workspaceId) as SessionRow;
  const ts = now();
  if (existing) {
    if (existing.storagePath !== storagePath) {
      db.prepare(
        "UPDATE sessions SET storagePath=?,updatedAt=? WHERE id=? AND workspaceId=?",
      ).run(storagePath, ts, sessionId, workspaceId);
    }
    return existing;
  }
  // 会话行不存在：这是一个全新会话（更常见的路径是上层「创建会话」接口已经插过一行，
  // 这里只是补 storagePath；但本仓库模块要能独立工作——测试里就是直接调
  // openSessionStore 而不先建行——所以缺行时自己插一条，agentId/name 留空，
  // 交给上层在自己的创建流程里回填）。
  db.prepare(
    `INSERT INTO sessions(id,workspaceId,agentId,name,archived,activeRun,createdAt,updatedAt,storagePath,activeBranch,lastPreview,needsResume)
     VALUES(?,?,?,?,0,NULL,?,?,?,NULL,NULL,0)`,
  ).run(sessionId, workspaceId, "", "", ts, ts, storagePath);
  return undefined;
}

/** 打开（或创建）一个会话，返回 Core 的 Session。会话正文按
 * data/sessions/<workspaceId>/<sessionId>.jsonl 存放；workspaceId 取自
 * ctx.workspaceId，不需要调用方额外传。 */
export async function openSessionStore(
  ctx: Context,
  sessionId: string,
): Promise<Session<JsonlSessionMetadata>> {
  const workspaceId = ctx.workspaceId;
  const key = cacheKey(workspaceId, sessionId);
  const cached = openSessions.get(key);
  if (cached) return cached;

  const promise = (async (): Promise<Session<JsonlSessionMetadata>> => {
    const path = sessionIndexPath(workspaceId, sessionId);
    const existing = upsertSessionRow(workspaceId, sessionId, path);

    const existsResult = await sessionsFileSystem.exists(path, BACKGROUND_CONTEXT);
    if (!existsResult.ok) {
      throw new Error(`检查会话文件失败: ${existsResult.error.message}`);
    }
    const createdAt = existing?.createdAt ?? now();
    if (!existsResult.value) {
      const header = {
        v: JSONL_FORMAT_VERSION,
        kind: "header" as const,
        id: sessionId,
        storageVersion: JSONL_STORAGE_VERSION,
        createdAt,
        cwd: workspaceId,
      };
      const writeResult = await sessionsFileSystem.writeFile(
        path,
        `${JSON.stringify(header)}\n`,
        BACKGROUND_CONTEXT,
      );
      if (!writeResult.ok) {
        throw new Error(`创建会话文件失败: ${writeResult.error.message}`);
      }
    }

    const metadata: JsonlSessionMetadata = {
      id: sessionId,
      createdAt,
      storageVersion: JSONL_STORAGE_VERSION,
      cwd: workspaceId,
      path,
      modifiedAt: createdAt,
    };
    return repoFor(workspaceId).open(metadata, BACKGROUND_CONTEXT as ChordContext);
  })();

  openSessions.set(key, promise);
  promise.catch(() => {
    // 打开失败：把缓存位清空，允许调用方重试，而不是把这个会话永久卡在一个失败的 Promise 上。
    if (openSessions.get(key) === promise) openSessions.delete(key);
  });
  return promise;
}
