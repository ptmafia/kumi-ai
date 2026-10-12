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
// server/engine/filesystem.ts 里的一个真实契约缺陷，用 `.create()` 会在任何非空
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
import { BACKGROUND_CONTEXT, type ChordContext } from "./agent-types.ts";
import { createAsset } from "../assets/repo";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { JsonlSessionRepo, JSONL_STORAGE_VERSION, type JsonlSessionMetadata, type Session } from "@earendil-works/pi-agent-core";
import { createLocalFileSystem } from "./filesystem";
import { dataDir, fail, id, now, ownSession, resource, transaction, type Context } from "../store";
import type { SessionKind } from "../../shared/session-kind.ts";
// 本文件已有局部变量 repo（JsonlSessionRepo），ORM 的 repo() 换个名字避免遮蔽
import { repo as dbRepo, tx, isUniqueViolation } from "../db/data-source.ts";
import { SessionCommits, SessionMeta, SessionOwners, Sessions } from "../db/entities.ts";
import { DURABLE_STORAGE_VERSION } from "./durable/storage.ts";
import { DbSessionRepo, dbSessionPath } from "./db-session/repo";

/** 会话正文存哪里（spec Phase 10）：SESSION_STORE=db 走数据库提交日志，默认 jsonl 文件。运行时读取，测试可切换。 */
export function sessionStoreKind(): "jsonl" | "db" {
  return process.env.SESSION_STORE === "db" ? "db" : "jsonl";
}
const dbSessionRepo = new DbSessionRepo();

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

/** 每个缓存会话最近一次被取用的时间：只读打开（看会话详情）的会话没有 harness 管它的生命周期，要靠空闲淘汰 */
const lastUsed = new Map<string, number>();
export const _openSessionKeysForTests = () => [...openSessions.keys()];

/**
 * 关掉空闲超过 idleMs、且没有 harness 在用的缓存会话（只看过的会话不能永久常驻内存）。
 * inUse 默认看 harness 注册表：harness 持有的会话由它自己的空闲淘汰（HARNESS_IDLE_MS）负责。
 */
export async function evictIdleSessions(idleMs: number, inUse?: (workspaceId: string, sessionId: string) => boolean): Promise<number> {
  const busy = inUse ?? (await import("./registry")).peekHarness;
  const t = Date.now();
  let n = 0;
  for (const [key, promise] of [...openSessions]) {
    if (t - (lastUsed.get(key) ?? 0) < idleMs) continue;
    const [workspaceId, sessionId] = key.split("\0");
    if (busy(workspaceId, sessionId)) continue;
    openSessions.delete(key);
    lastUsed.delete(key);
    n++;
    // 不等关完（淘汰是后台清理），但把「关闭在途」登记下来：这期间重新打开同一个会话要先等它关完，
    // 否则会撞上存储层「已经打开」的保护，或者两个实例同时持有同一份正文
    const closing = promise
      .then((s) => s.close(BACKGROUND_CONTEXT as ChordContext))
      .catch(() => undefined)
      .finally(() => {
        if (closingSessions.get(key) === closing) closingSessions.delete(key);
      });
    closingSessions.set(key, closing);
  }
  return n;
}
/** 被淘汰、还在关闭途中的会话（key → 关完落定）：openSessionStore 重新打开前先等它 */
const closingSessions = new Map<string, Promise<void>>();
/** 缓存项（open 的 Promise）→ 它打开出来的 Session：关闭时只清掉属于自己的缓存项 */
const sessionOfEntry = new WeakMap<Promise<Session<JsonlSessionMetadata>>, Session<JsonlSessionMetadata>>();
const SESSION_CACHE_IDLE_MS = Math.max(60_000, Number(process.env.SESSION_CACHE_IDLE_MS) || 10 * 60_000);
setInterval(() => void evictIdleSessions(SESSION_CACHE_IDLE_MS).catch(() => undefined), 60_000).unref();

function cacheKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}\0${sessionId}`;
}

/** 把 openSessions 缓存的失效钩到 Session.close() 上：Core 的 close() 本身没有
 * "通知调用方我关闭了、把我从你的缓存里删掉"这个机制（repo 内部有自己独立的
 * openSessions 登记表，靠 StorageBackedSession 构造时传入的 onClose 回调清理，
 * 但那是 repo 私有状态，我们这层的 openSessions 缓存够不着）。不挂这个钩子，
 * close() 之后再次 openSessionStore 会命中缓存、返回同一个已关闭的死实例，
 * 后续任何操作都抛 "Session is closed"，且没有自我修复路径。
 *
 * 在真正关闭完成后（而不是调用 close() 的那一刻）才清缓存，是为了跟 Core 自己
 * repo.openSessions 的清理时机保持一致：真正的存储关闭需要时间，过早清缓存会
 * 让并发的 openSessionStore 在 repo 内部状态还没清理干净时就去重新 open，撞上
 * repo 自己的 "Session is already open" 保护。
 *
 * 不比较缓存里是不是"还是这同一个 promise"就直接删——本模块对同一个 key 永远
 * 只有一个在途的 open（cache miss 才会新建 promise，新建之前旧 key 必然已经
 * 被这里删掉或被失败分支删掉），所以不存在"删错了别人刚放进去的新 entry"的
 * 竞态，不需要额外的身份校验来自证。 */
function invalidateCacheOnClose<S extends { close(context: ChordContext): Promise<void> }>(
  session: S,
  key: string,
): S {
  const originalClose = session.close.bind(session);
  session.close = ((context: ChordContext) => {
    const closed = originalClose(context);
    closed.finally(() => {
      // 只清自己的缓存项：被淘汰后、关完之前，同一个 key 可能已经重新打开了一个新实例，不能把它删掉
      const cur = openSessions.get(key);
      if (cur && sessionOfEntry.get(cur) !== (session as unknown)) return;
      openSessions.delete(key);
      lastUsed.delete(key);
    });
    return closed;
  }) as S["close"];
  return session;
}

/** 校验 workspaceId/sessionId 不能被用来做路径穿越或跨工作空间转移。
 *
 * sessionIndexPath 是纯字符串拼接，靠调用方保证两个片段各自都是"一段安全的
 * 目录/文件名"。只在 filesystem.ts 的 root 边界上做防护不够：那只保证不逃出
 * data/sessions/ 整体，守不住"每个工作空间一个目录"这个更细的隔离粒度——
 * 例如 sessionId="../ws_a/same_id" 拼接后 normalize 会净落进另一个工作空间的
 * 目录，而不会留下越出 data/sessions/ 根目录的残余 "../"，所以骗得过 root 边界
 * 检查。必须在这里就地拒绝，不能指望下游巧合挡住。 */
function assertSafePathSegment(value: string, label: string): void {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label}不能为空`);
  }
  if (value.includes("/") || value.includes("\\")) {
    throw new Error(`${label}不能包含路径分隔符`);
  }
  if (value === "." || value === "..") {
    throw new Error(`${label}不能是 "." 或 ".."`);
  }
  if (value.startsWith(".")) {
    throw new Error(`${label}不能以 "." 开头`);
  }
}

/** 会话正文 jsonl 文件相对 data/sessions/ 的路径：`<workspaceId>/<sessionId>.jsonl`。
 * workspaceId 与 sessionId 都必须是"一段安全的名字"，两者都要校验（见
 * assertSafePathSegment 的注释）。 */
export function sessionIndexPath(workspaceId: string, sessionId: string): string {
  assertSafePathSegment(workspaceId, "workspaceId");
  assertSafePathSegment(sessionId, "sessionId");
  return `${workspaceId}/${sessionId}.jsonl`;
}

type SessionRow = { storagePath: string | null; createdAt: number } | undefined;

/**
 * 确保会话行存在并记录 storagePath。返回已存在行的旧值；本次新插入时返回 undefined。
 * 导出仅供测试直接覆盖并发路径。
 *
 * 并发语义（final review batch 2, Minor 2）：查-改-插放在一个事务里，但事务本身
 * 只在 sqlite 上串行（tx() 持进程锁）。pg 的默认隔离级别下，两个并发调用
 * 可以都查不到行、都去 INSERT，后插的一方撞主键——事务挡不住这种 check-then-act。
 * 这里让主键做裁决：撞了唯一冲突就在**事务之外**重跑一遍（此时行已由对方提交，
 * 走"已存在"分支）。不能在同一个事务里 catch 了接着查：pg 上失败的语句会让整个
 * 事务进入 aborted 状态（25P02），后续语句全部失败。因此本函数也不能在外层 tx()
 * 里调用（openSessionStore 还要做文件 IO，本来就不会在事务里调用）。
 *
 * 只重试一次：如果重跑仍然撞冲突，说明这个 id 已被别的工作空间占用（sessions.id
 * 是全局主键，查询条件却带 workspaceId），那是真错误，照常抛出。
 */
export async function upsertSessionRow(
  workspaceId: string,
  sessionId: string,
  storagePath: string,
): Promise<SessionRow> {
  try {
    return await upsertSessionRowOnce(workspaceId, sessionId, storagePath);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    return await upsertSessionRowOnce(workspaceId, sessionId, storagePath);
  }
}

function upsertSessionRowOnce(
  workspaceId: string,
  sessionId: string,
  storagePath: string,
): Promise<SessionRow> {
  return tx(async (): Promise<SessionRow> => {
    const existing = (await dbRepo(Sessions).findOne({
      where: { id: sessionId, workspaceId },
      select: { id: true, storagePath: true, createdAt: true },
    })) as SessionRow;
    const ts = now();
    if (existing) {
      if (existing.storagePath !== storagePath) {
        await dbRepo(Sessions).update(
          { id: sessionId, workspaceId },
          { storagePath, updatedAt: ts },
        );
      }
      return { storagePath: existing.storagePath, createdAt: existing.createdAt };
    }
    // 会话行不存在：这是一个全新会话（更常见的路径是上层「创建会话」接口已经插过一行，
    // 这里只是补 storagePath；但本仓库模块要能独立工作——测试里就是直接调
    // openSessionStore 而不先建行——所以缺行时自己插一条，agentId/name 留空，
    // 交给上层在自己的创建流程里回填）。
    await dbRepo(Sessions).insert({
      id: sessionId,
      workspaceId,
      agentId: "",
      name: "",
      archived: false,
      activeRun: null,
      createdAt: ts,
      updatedAt: ts,
      storagePath,
      activeBranch: null,
      lastPreview: null,
      needsResume: false,
    });
    return undefined;
  });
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
  lastUsed.set(key, Date.now());
  const cached = openSessions.get(key);
  if (cached) {
    // 终审 C3：多实例下别的实例可能写过这个会话（运行、导航、标签）。数据库存储能比对 max(seq) 判断
    // 缓存是否落后，落后就关掉重开；JSONL 存储不支持多实例（文档已写明），不做检查。
    let fresh = true;
    try {
      const s = await cached;
      fresh = await dbSessionRepo.isFresh(s);
      if (!fresh) await s.close(BACKGROUND_CONTEXT as ChordContext);
    } catch {
      fresh = true;
    }
    if (fresh) return cached;
    openSessions.delete(key);
  }

  const promise = (async (): Promise<Session<JsonlSessionMetadata>> => {
    // 刚被淘汰、还没关完：等旧实例关完再打开
    await closingSessions.get(key);
    // 已有行且已经有 JSONL 正文（升级前的会话）：不管 SESSION_STORE 是什么都继续用 JSONL（终审 I5）——
    // 历史不迁移、storagePath 不改写。
    const priorRow = (await dbRepo(Sessions).findOne({
      where: { id: sessionId, workspaceId },
      select: { id: true, storagePath: true },
    })) as { storagePath: string | null } | null;
    const priorIsJsonl = !!priorRow?.storagePath && !priorRow.storagePath.startsWith("db://");
    const priorIsDb = !!priorRow?.storagePath && priorRow.storagePath.startsWith("db://");
    if (priorIsDb || (sessionStoreKind() === "db" && !priorIsJsonl)) {
      // 数据库存储：sessions.storagePath 记 db://<id>（上层用它判断"有没有正文可读"），正文在
      // session_meta / session_commits（server/engine/db-session）。
      assertSafePathSegment(sessionId, "会话 id");
      const dbPath = dbSessionPath(sessionId);
      const existingRow = await upsertSessionRow(workspaceId, sessionId, dbPath);
      const session = await dbSessionRepo.openOrCreate(
        { id: sessionId, workspaceId, createdAt: existingRow?.createdAt ?? now() },
        BACKGROUND_CONTEXT as ChordContext,
      );
      return invalidateCacheOnClose(session as Session<JsonlSessionMetadata>, key);
    }
    const path = sessionIndexPath(workspaceId, sessionId);
    const existing = await upsertSessionRow(workspaceId, sessionId, path);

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
      // 与 Core 自己的 JsonlStorage.create()（写 tmp 再 renameFile 原子发布）
      // 保持一致：不直接 writeFile 到最终路径。窗口虽窄（只是全新会话首次创建
      // 的几十字节 header），但直接写在崩溃时会在目标路径留下半截文件；tmp+rename
      // 保证目标路径要么不存在、要么是完整的一行 header，不会有中间态。
      //
      // tmp 文件放在同一个工作空间目录下（而不是系统临时目录），保证和最终路径
      // 在同一个文件系统上——renameFile 遇跨设备会如实报 EXDEV/not_supported
      // 而不是退化成 copy+delete（filesystem.ts 的刻意设计），同目录内 rename
      // 不会触发这个分支。
      const tmpPath = `${path}.tmp-${randomBytes(6).toString("hex")}`;
      const writeResult = await sessionsFileSystem.writeFile(
        tmpPath,
        `${JSON.stringify(header)}\n`,
        BACKGROUND_CONTEXT,
      );
      if (!writeResult.ok) {
        throw new Error(`创建会话文件失败(写入临时文件): ${writeResult.error.message}`);
      }
      const renameResult = await sessionsFileSystem.renameFile(
        tmpPath,
        path,
        BACKGROUND_CONTEXT,
      );
      if (!renameResult.ok) {
        // 尽力清理 tmp 文件，不掩盖原始错误——清理失败与否都不影响下面抛出的错误。
        await sessionsFileSystem.remove(tmpPath, { force: true }, BACKGROUND_CONTEXT);
        throw new Error(`创建会话文件失败(重命名发布): ${renameResult.error.message}`);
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
    const session = await repoFor(workspaceId).open(
      metadata,
      BACKGROUND_CONTEXT as ChordContext,
    );
    return invalidateCacheOnClose(session, key);
  })();

  openSessions.set(key, promise);
  promise.then((s) => sessionOfEntry.set(promise, s), () => undefined);
  promise.catch(() => {
    // 打开失败：把缓存位清空，允许调用方重试，而不是把这个会话永久卡在一个失败的 Promise 上。
    if (openSessions.get(key) === promise) openSessions.delete(key);
  });
  return promise;
}

/** 关掉本进程缓存的这个会话（不删正文）：别的实例接管过这个会话后，本实例的内存态已经陈旧。 */
export async function closeSessionStore(ctx: Context, sessionId: string): Promise<void> {
  const key = cacheKey(ctx.workspaceId, sessionId);
  const cached = openSessions.get(key);
  openSessions.delete(key);
  if (!cached) return;
  try {
    await (await cached).close(BACKGROUND_CONTEXT as ChordContext);
  } catch {
    /* 关闭失败不影响后续重开 */
  }
}

/**
 * 删除一个会话的正文文件，并清掉它在 openSessions 里的缓存。
 *
 * 为什么需要这个函数：迁移前对话正文在 `messages` 表，靠
 * `sessionId REFERENCES sessions(id) ON DELETE CASCADE` 由 SQLite 连带删除；迁移到
 * jsonl 之后这条级联失效了，而删除路径没有补上对应的文件删除。缺了它，用户在界面上
 * 删掉的会话，正文仍然完整留在磁盘上。
 *
 * 优先用 sessions 行里记的 storagePath（那是权威值），行已经不在或从未落过
 * storagePath（会话建好但从未跑过运行）时回退到按约定重算路径——两种情况下文件都
 * 可能本就不存在，所以一律 force，不存在不算错误。
 *
 * 调用时机：必须在删除 sessions 行**之前**读 storagePath，或者由调用方先把路径取好。
 * 这里自己读，所以调用方应在 DELETE 之前调用本函数（见 server/api.ts 的会话删除分支）。
 */
export async function deleteSessionStorage(
  ctx: Context,
  sessionId: string,
): Promise<void> {
  const workspaceId = ctx.workspaceId;
  // 会话所有权租约（durable/ownership.ts）：不论正文是哪种格式都清掉（session_owners 只按 sessionId 记）
  await dbRepo(SessionOwners).delete({ sessionId });
  // durable 会话（session_meta.storageVersion = 2）：正文是 session_commits 上的提交日志，连同 session_meta 一起删。
  // 宿主（durable/host.ts）若还开着这个会话，调用方应先关掉它，否则它之后的提交会因 fencing（所有者行已不在）被拒。
  const meta = await dbRepo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION) {
    await dbRepo(SessionCommits).delete({ sessionId, workspaceId });
    await dbRepo(SessionMeta).delete({ sessionId, workspaceId });
    // 迁来的老会话（durable/migrate-sessions.ts）：迁移前的旧正文（<id>~legacy 提交日志、JSONL 文件）一并删掉
    const row = await dbRepo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, storagePath: true } });
    const { deleteLegacySessionData } = await import("./durable/migrate-sessions.ts");
    await deleteLegacySessionData(workspaceId, sessionId, row?.storagePath);
    return;
  }
  const row = await dbRepo(Sessions).findOne({
    where: { id: sessionId, workspaceId },
    select: { id: true, storagePath: true },
  });
  // 回退路径同样要过 sessionIndexPath 的路径段校验，不能直接拼字符串。
  const isDb = row?.storagePath ? row.storagePath.startsWith("db://") : sessionStoreKind() === "db";
  const path = isDb ? "" : row?.storagePath || sessionIndexPath(workspaceId, sessionId);

  // 先清缓存再删文件：反过来的话，两步之间任何一次 openSessionStore 都会拿到
  // 缓存里那个指向已删文件的 Session，后续写入会把文件重新变出来。
  const key = cacheKey(workspaceId, sessionId);
  const cached = openSessions.get(key);
  openSessions.delete(key);
  if (cached) {
    // 关掉底层存储句柄，别让它在文件已删之后还持有 fd。close() 失败不影响删除
    // 这件事本身（文件照删），所以只吞掉异常，不让它冒泡打断删除流程。
    try {
      await (await cached).close(BACKGROUND_CONTEXT);
    } catch {
      /* 关闭失败不阻断删除 */
    }
  }

  if (isDb) {
    await dbSessionRepo.delete({ id: sessionId, workspaceId }, BACKGROUND_CONTEXT as ChordContext);
    return;
  }
  const removed = await sessionsFileSystem.remove(
    path,
    { force: true },
    BACKGROUND_CONTEXT,
  );
  if (!removed.ok) {
    throw new Error(`删除会话正文失败: ${removed.error.message}`);
  }
}

/**
 * 新建会话（会话页 POST /sessions、调试面板、评估、应用的 agents.chat、外部调用共用）；appRef = 由哪个应用发起。
 * kind = 会话类型（shared/session-kind.ts）：不传时带 appRef 的是 app，其余是 conversation。发起人 = 会话资产的所有者。
 */
export async function createSession(ctx: Context, agentId: string, name: string, o: { appRef?: string; appUserId?: string; kind?: SessionKind; approvalMode?: string | null } = {}) {
  const a = await resource(ctx, agentId, "agent"),
    sid = id("session");
  // 主助手 Kumi 的会话不能全自动（单一主助手设计 §3.1：写操作每次确认）
  if (o.approvalMode === "solo" && (a.data as { system?: unknown } | undefined)?.system === "kumi") fail(400, "Kumi 的写操作每次都要确认，不能用全自动");
  const kind: SessionKind = o.kind ?? (o.appRef ? "app" : "conversation");
  const createdBy = o.appUserId ?? ctx.userId ?? null;
  await transaction(async () => {
  await dbRepo(Sessions).insert({
    id: sid,
    workspaceId: ctx.workspaceId,
    agentId: a.id,
    name,
    archived: false,
    activeRun: null,
    createdAt: now(),
    updatedAt: now(),
    storagePath: null,
    activeBranch: null,
    lastPreview: null,
    needsResume: false,
    appRef: o.appRef ?? null,
    appUserId: o.appUserId ?? null,
    kind,
    createdBy,
    // 确认方式（shared/approval-mode.ts）：不传就跟随 Agent；能不能设由调用方（POST /sessions）检查
    approvalMode: o.approvalMode ?? null,
  });
  // 会话也是资产（docs/superpowers/specs/2026-10-07-asset-model-design.md）：默认私有，归创建者（应用发起的归使用者）
  await createAsset(ctx, "conversation", name, { agentId: a.id, appRef: o.appRef ?? "" }, { id: sid, locatorId: sid, ...(o.appUserId ? { ownerId: o.appUserId } : {}) });
  });
  return ownSession(ctx, sid);
}
