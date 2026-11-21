import type { MigrationInterface, QueryRunner } from "typeorm";
import { randomUUID } from "node:crypto";
import { assetKindFor, describe, encodeDetail, sizeOf, summarize, DETAIL_TABLE, type AssetKind } from "../../assets/codecs.ts";

/**
 * 资产模型（docs/superpowers/specs/2026-10-07-asset-model-design.md）：assets 主表 + 各类型明细表 + 授权 + 版本 + 数据表。
 * 把 resources / resource_versions / sessions / app_data 搬进新模型后删掉旧表（上线前的一次性破坏性迁移，用户确认不需要兼容）。
 *
 * 搬迁时保持现有的可见范围：以前空间里人人可见的产物（页面、文件）与会话搬过来是「全体成员可查看」；
 * 应用按原来的作者与分享状态；新建的内容才按新的默认（私有）。所有者取原应用作者 / 应用会话的发起人，其余取工作空间所有者。
 */
export class AssetModel1758000019000 implements MigrationInterface {
  name = "AssetModel1758000019000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (_n: number) => "TEXT";
    const BIG = "TEXT";
    const MS = d === "postgres" ? "BIGINT" : "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : "INTEGER";
    const FALSE = d === "postgres" ? "FALSE" : "0";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const tableExists = async (t: string) =>
      d === "better-sqlite3"
        ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0
        : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await tableExists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(",")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(",")})`;
      await q.query(`CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${on}`);
    };

    // ---------- 新表 ----------
    await create("assets", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("kind", `${VC(32)} NOT NULL`),
      c("locatorId", VC(64)),
      c("parentId", VC(64)),
      c("name", "TEXT NOT NULL"),
      c("description", "TEXT NOT NULL"),
      c("ownerId", `${VC(64)} NOT NULL`),
      c("visibility", `${VC(16)} NOT NULL`),
      c("summary", `${BIG} NOT NULL`),
      c("size", `${MS} NOT NULL DEFAULT 0`),
      c("hasSecret", `${BOOL} NOT NULL DEFAULT ${FALSE}`),
      c("version", "INTEGER NOT NULL DEFAULT 0"),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("updatedBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("deletedAt", MS),
      `FOREIGN KEY (${Q("workspaceId")}) REFERENCES ${Q("workspaces")}(${Q("id")}) ON DELETE CASCADE`,
    ]);
    await index("idx_assets_workspace_kind", "assets", ["workspaceId", "kind", "deletedAt"]);
    await index("idx_assets_parent", "assets", ["workspaceId", "parentId"]);
    await index("idx_assets_locator", "assets", ["locatorId"]);
    await index("idx_assets_owner", "assets", ["workspaceId", "ownerId"]);
    await create("asset_grants", [
      c("assetId", `${VC(64)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("permission", `${VC(16)} NOT NULL`),
      c("grantedBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      `PRIMARY KEY (${Q("assetId")}, ${Q("userId")})`,
    ]);
    await index("idx_asset_grants_user", "asset_grants", ["userId"]);
    await create("asset_versions", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("assetId", `${VC(64)} NOT NULL`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("version", "INTEGER NOT NULL"),
      c("name", "TEXT NOT NULL"),
      c("snapshot", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
    ]);
    await index("uq_asset_versions", "asset_versions", ["assetId", "version"], true);
    for (const t of ["asset_agents", "asset_skills", "asset_tools", "asset_mcps", "asset_providers", "asset_memories"])
      await create(t, [c("id", `${VC(64)} PRIMARY KEY`), c("config", `${BIG} NOT NULL`), c("secret", "TEXT")]);
    await create("asset_pages", [c("id", `${VC(64)} PRIMARY KEY`), c("content", `${BIG} NOT NULL`), c("agentId", `${VC(64)} NOT NULL`), c("sessionId", `${VC(64)} NOT NULL`)]);
    await create("asset_files", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("fileName", "TEXT NOT NULL"),
      c("mimeType", `${VC(200)} NOT NULL`),
      c("size", `${MS} NOT NULL`),
      c("sha", `${VC(64)} NOT NULL`),
      c("entries", BIG),
      c("agentId", `${VC(64)} NOT NULL`),
      c("sessionId", `${VC(64)} NOT NULL`),
    ]);
    await index("idx_asset_files_sha", "asset_files", ["sha"]);
    await create("asset_apps", [c("id", `${VC(64)} PRIMARY KEY`), c("nameKey", `${VC(200)} NOT NULL`), c("scriptName", `${VC(128)} NOT NULL`), c("data", `${BIG} NOT NULL`)]);
    await index("idx_asset_apps_name", "asset_apps", ["nameKey"]);
    await index("idx_asset_apps_script", "asset_apps", ["scriptName"]);
    await create("asset_messages", [c("id", `${VC(64)} PRIMARY KEY`), c("content", `${BIG} NOT NULL`), c("sessionId", `${VC(64)} NOT NULL`), c("entryId", `${VC(64)} NOT NULL`), c("agentId", `${VC(64)} NOT NULL`)]);
    await create("asset_tables", [
      c("id", `${VC(64)} PRIMARY KEY`),
      c("workspaceId", `${VC(64)} NOT NULL`),
      c("appRef", `${VC(128)} NOT NULL`),
      c("scope", `${VC(16)} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
    ]);
    await index("uq_asset_tables_app", "asset_tables", ["workspaceId", "appRef", "userId"], true);
    await create("table_rows", [
      c("tableId", `${VC(64)} NOT NULL`),
      c("key", `${VC(200)} NOT NULL`),
      c("value", `${BIG} NOT NULL`),
      c("size", "INTEGER NOT NULL"),
      c("updatedAt", `${MS} NOT NULL`),
      `PRIMARY KEY (${Q("tableId")}, ${Q("key")})`,
    ]);

    // ---------- 搬数据 ----------
    // 按列名直接写（不经实体元数据）：之后的迁移改过这些表的列（例如 1758000080800 把页面正文、版本快照搬进对象存储），
    // 经实体写会和当时的表结构对不上；sqlite 的布尔按 1 / 0 写
    const insert = async (t: string, values: Record<string, unknown>) => {
      const keys = Object.keys(values).filter((k) => values[k] !== undefined);
      const params = keys.map((k) => (typeof values[k] === "boolean" && d === "better-sqlite3" ? (values[k] ? 1 : 0) : values[k]));
      await q.query(`INSERT INTO ${Q(t)} (${keys.map(Q).join(", ")}) VALUES (${keys.map((_, i) => (d === "postgres" ? "$" + (i + 1) : "?")).join(", ")})`, params);
    };
    const n = (v: unknown) => Number(v ?? 0);
    const owners = new Map<string, string>();
    for (const m of (await q.query(`SELECT ${Q("workspaceId")}, ${Q("userId")} FROM ${Q("memberships")} WHERE ${Q("role")} = 'owner'`)) as any[])
      if (!owners.has(m.workspaceId)) owners.set(m.workspaceId, m.userId);
    const ownerOf = (ws: string) => owners.get(ws) ?? "system";
    const locator = (kind: string) => `${kind}d_${randomUUID().replaceAll("-", "")}`;
    const parse = (s: string) => {
      try {
        return JSON.parse(s || "{}");
      } catch {
        return {};
      }
    };
    const assetKinds = new Map<string, AssetKind>();
    const appNames = new Map<string, string>();

    if (await tableExists("resources")) {
      const rows = (await q.query(`SELECT * FROM ${Q("resources")}`)) as any[];
      for (const r of rows) {
        const data = parse(r.data);
        const kind = assetKindFor(r.kind, data);
        assetKinds.set(r.id, kind);
        if (kind === "app") appNames.set(`res:${r.id}`, data?.manifest?.name || r.name);
        const detail = encodeDetail(kind, data);
        const loc = DETAIL_TABLE[kind] ? locator(kind) : null;
        if (detail && loc) await insert(DETAIL_TABLE[kind]!, { id: loc, ...detail, ...(["agent", "skill", "tool", "mcp", "provider", "memory"].includes(kind) ? { secret: r.secret ?? null } : {}) });
        const ownerId = kind === "app" && data?.ownerId ? data.ownerId : ownerOf(r.workspaceId);
        const visibility =
          kind === "app" ? (data?.visibility === "workspace" ? "view" : "private")
          : kind === "page" || kind === "file" ? "view"
          : kind === "tool" || kind === "mcp" || kind === "provider" ? "view"
          : "edit";
        await insert("assets", {
          id: r.id,
          workspaceId: r.workspaceId,
          kind,
          locatorId: loc,
          parentId: null,
          name: r.name,
          description: describe(kind, data),
          ownerId,
          visibility,
          summary: JSON.stringify(summarize(kind, data)),
          size: sizeOf(kind, data),
          hasSecret: !!r.secret,
          version: 0,
          createdBy: ownerId,
          updatedBy: ownerId,
          createdAt: n(r.createdAt),
          updatedAt: n(r.updatedAt),
          deletedAt: null,
        });
      }
    }
    if (await tableExists("resource_versions")) {
      const seen = new Set<string>();
      const maxVersion = new Map<string, number>();
      for (const v of (await q.query(`SELECT * FROM ${Q("resource_versions")}`)) as any[]) {
        const kind = assetKinds.get(v.resourceId);
        if (!kind) continue;
        const key = `${v.resourceId}\0${v.version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await insert("asset_versions", {
          id: v.id,
          assetId: v.resourceId,
          workspaceId: v.workspaceId,
          version: n(v.version),
          name: v.name,
          snapshot: JSON.stringify({ kind, data: parse(v.data) }),
          createdAt: n(v.createdAt),
          createdBy: v.createdBy || "system",
        });
        maxVersion.set(v.resourceId, Math.max(maxVersion.get(v.resourceId) ?? 0, n(v.version)));
      }
      for (const [id, version] of maxVersion) await q.manager.createQueryBuilder().update("assets").set({ version }).where("id = :id", { id }).execute();
    }
    // 会话 → conversation 资产（明细就是 sessions 行本身，locatorId = 会话 id）
    for (const s of (await q.query(`SELECT * FROM ${Q("sessions")}`)) as any[]) {
      const ownerId = s.appUserId || ownerOf(s.workspaceId);
      await insert("assets", {
        id: s.id,
        workspaceId: s.workspaceId,
        kind: "conversation",
        locatorId: s.id,
        parentId: null,
        name: s.name || "会话",
        description: "",
        ownerId,
        visibility: s.appUserId ? "private" : "view",
        summary: JSON.stringify(summarize("conversation", { agentId: s.agentId, appRef: s.appRef ?? "" })),
        size: 0,
        hasSecret: false,
        version: 0,
        createdBy: ownerId,
        updatedBy: ownerId,
        createdAt: n(s.createdAt),
        updatedAt: n(s.updatedAt),
        deletedAt: null,
      });
    }
    // 应用数据 → 数据表资产
    if (await tableExists("app_data")) {
      if (await tableExists("store_listings"))
        for (const l of (await q.query(`SELECT ${Q("id")}, ${Q("name")} FROM ${Q("store_listings")}`)) as any[]) appNames.set(`store:${l.id}`, l.name);
      const groups = new Map<string, any[]>();
      for (const r of (await q.query(`SELECT * FROM ${Q("app_data")}`)) as any[]) {
        const k = `${r.workspaceId}\0${r.appRef}\0${r.userId}`;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      for (const [k, rows] of groups) {
        const [workspaceId, appRef, userId] = k.split("\0");
        const shared = userId === "";
        const tableId = locator("table");
        const t = Date.now();
        await insert("asset_tables", { id: tableId, workspaceId, appRef, scope: shared ? "shared" : "user", userId });
        let bytes = 0;
        for (const r of rows) {
          bytes += n(r.size);
          await insert("table_rows", { tableId, key: r.key, value: r.value, size: n(r.size), updatedAt: n(r.updatedAt) });
        }
        const ownerId = shared ? ownerOf(workspaceId) : userId;
        await insert("assets", {
          id: `table_${randomUUID().replaceAll("-", "")}`,
          workspaceId,
          kind: "table",
          locatorId: tableId,
          parentId: null,
          name: `${appNames.get(appRef) || "应用"} · ${shared ? "共享数据" : "我的数据"}`,
          description: "",
          ownerId,
          visibility: shared ? "edit" : "private",
          summary: JSON.stringify(summarize("table", { appRef, scope: shared ? "shared" : "user", rows: rows.length })),
          size: bytes,
          hasSecret: false,
          version: 0,
          createdBy: ownerId,
          updatedBy: ownerId,
          createdAt: t,
          updatedAt: t,
          deletedAt: null,
        });
      }
    }

    // ---------- 删旧表 ----------
    for (const t of ["resource_versions", "resources", "app_data"]) if (await tableExists(t)) await q.query(`DROP TABLE ${Q(t)}`);
  }

  public async down(): Promise<void> {
    throw new Error("AssetModel 迁移不支持回滚（旧表已删除）");
  }
}
