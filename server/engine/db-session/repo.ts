// 数据库会话仓库（spec §4 Phase 10）：create / open / delete。fork 不实现——Kumi 的分支功能建立在
// 同一会话内的条目树上（navigateTree / 兄弟分支），不依赖 Core 的 fork。
import { type ChordContext as Context } from "../agent-types.ts";
import { StorageBackedSession, type JsonlSessionMetadata, type Session } from "@earendil-works/pi-agent-core";
import { repo } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta } from "../../db/entities.ts";
import { now } from "../../store";
import { DB_STORAGE_VERSION, DbStorage } from "./storage";

/** 与 JSONL 仓库的元数据同形（path 记为 db://<id>），上层不用区分两种存储。 */
export type DbSessionMetadata = JsonlSessionMetadata & { workspaceId: string };

export function dbSessionPath(sessionId: string): string {
  return `db://${sessionId}`;
}

function metadataFor(o: { id: string; workspaceId: string; createdAt: number; modifiedAt?: number }): DbSessionMetadata {
  return {
    id: o.id,
    workspaceId: o.workspaceId,
    createdAt: o.createdAt,
    storageVersion: DB_STORAGE_VERSION,
    cwd: o.workspaceId,
    path: dbSessionPath(o.id),
    modifiedAt: o.modifiedAt ?? o.createdAt,
  };
}

/** Session → 它底下的 DbStorage（判断缓存新鲜度用；Session 自己不暴露 storage） */
const storageOf = new WeakMap<object, DbStorage>();

export class DbSessionRepo {
  /** 缓存的 Session 是否仍与数据库一致（别的实例没有写过新提交）。非本仓库打开的 Session 视为新鲜。 */
  async isFresh(session: object): Promise<boolean> {
    const storage = storageOf.get(session);
    return storage ? storage.isFresh() : true;
  }

  async exists(o: { id: string; workspaceId: string }): Promise<boolean> {
    return !!(await repo(SessionMeta).findOneBy({ sessionId: o.id, workspaceId: o.workspaceId }));
  }

  async create(o: { id: string; workspaceId: string; createdAt?: number }, context: Context): Promise<Session<DbSessionMetadata>> {
    if (await this.exists(o)) throw new Error(`Session already exists: ${o.id}`);
    const createdAt = o.createdAt ?? now();
    const storage = await DbStorage.create({ sessionId: o.id, workspaceId: o.workspaceId, createdAt }, context);
    const session = new StorageBackedSession(metadataFor({ id: o.id, workspaceId: o.workspaceId, createdAt }), storage);
    storageOf.set(session, storage);
    return session;
  }

  async open(o: { id: string; workspaceId: string }, context: Context): Promise<Session<DbSessionMetadata>> {
    const meta = await repo(SessionMeta).findOneBy({ sessionId: o.id, workspaceId: o.workspaceId });
    if (!meta) throw new Error(`Session does not exist: ${o.id}`);
    const storage = await DbStorage.open({ sessionId: o.id, workspaceId: o.workspaceId }, context);
    const session = new StorageBackedSession(
      metadataFor({ id: o.id, workspaceId: o.workspaceId, createdAt: Number(meta.createdAt), modifiedAt: Number(meta.updatedAt) }),
      storage,
    );
    storageOf.set(session, storage);
    return session;
  }

  /** 已存在就打开，否则新建。 */
  async openOrCreate(o: { id: string; workspaceId: string; createdAt?: number }, context: Context): Promise<Session<DbSessionMetadata>> {
    return (await this.exists(o)) ? this.open(o, context) : this.create(o, context);
  }

  async delete(o: { id: string; workspaceId: string }, _context: Context): Promise<void> {
    await repo(SessionCommits).delete({ sessionId: o.id, workspaceId: o.workspaceId });
    await repo(SessionMeta).delete({ sessionId: o.id, workspaceId: o.workspaceId });
  }
}
