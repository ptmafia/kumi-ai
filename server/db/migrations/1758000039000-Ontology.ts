import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 本体（docs/superpowers/specs/2026-10-10-ontology-design.md §1.7.1；计划 docs/superpowers/plans/2026-10-10-ontology-p0.md §A.8）：13 张表。
 *   asset_ontologies      本体资产明细（id = locator）：layer、slug、草稿 / 已发布定义（大文本）、v、哈希、设置；
 *                         唯一 (workspaceId, slug)、(workspaceId, coreMarker)——公共本体行 coreMarker = 1、场景为 NULL，每个工作空间只有一个公共本体。
 *   onto_versions         每次发布 / 自动应用 / 回滚的不可变快照；唯一 (workspaceId, ontologyId, v)。
 *   onto_objects          对象：id 是确定性 _oid；key 与文本槽 t1..t6、唯一槽 u1 / u2 二进制排序；数值槽 n1..n4、时间槽 d1 / d2（毫秒）；
 *                         唯一 (ws, type, key)、(ws, type, u1)、(ws, type, u2)；每个槽位一个 (ws, type, 槽位) 索引。
 *   onto_links            关系对象；唯一 (ws, link, fromId, toId)，反查 (ws, link, toId)。
 *   onto_extensions       场景对公共本体对象的扩展值；唯一 (ws, ontologyId, objectId)。
 *   onto_object_versions  对象的变更历史（自增主键）。
 *   onto_violations       验证规则违反（constraint 是保留字，列名 constraintName）。
 *   onto_identities / onto_sync_states / onto_sync_runs / onto_quarantine / onto_consents / onto_suppressions：P1 用，P0 只建表。
 * 每个索引都以 workspaceId 开头。三方言写法同 1758000030000-Reviews / 1758000036000-AppTables：建表前查存在，索引重复（mysql 1061）忽略，可重复执行。
 * mysql 最长的索引 (workspaceId 64 + type 80 + key 255) × 4 字节 ≈ 1.6 KB，在 3,072 字节上限内。
 */
export const ONTOLOGY_TABLES = [
  "asset_ontologies", "onto_versions", "onto_objects", "onto_links", "onto_extensions", "onto_object_versions", "onto_violations",
  "onto_identities", "onto_sync_states", "onto_sync_runs", "onto_quarantine", "onto_consents", "onto_suppressions",
] as const;

export class Ontology1758000039000 implements MigrationInterface {
  name = "Ontology1758000039000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const SECRET = d === "mysql" ? "MEDIUMTEXT" : "TEXT";
    const MS = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const DOUBLE = d === "postgres" ? "DOUBLE PRECISION" : d === "mysql" ? "DOUBLE" : "REAL";
    // 二进制排序的文本：区分大小写、按码点，三库比较与排序一致（sqlite 本来就是 BINARY）
    const BIN = (n = 255) => (d === "mysql" ? `VARCHAR(${n}) COLLATE utf8mb4_bin` : d === "postgres" ? 'TEXT COLLATE "C"' : "TEXT");
    const SEQ_PK = d === "postgres" ? "BIGSERIAL PRIMARY KEY" : d === "mysql" ? "BIGINT AUTO_INCREMENT PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(", ")})`;
      const u = unique ? "UNIQUE " : "";
      try {
        await q.query(d === "mysql" ? `CREATE ${u}INDEX ${name} ON ${on}` : `CREATE ${u}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    const WS = c("workspaceId", `${VC(64)} NOT NULL`);
    const ONTO = c("ontologyId", `${VC(64)} NOT NULL`);
    const OID = (name: string) => c(name, `${VC(24)} NOT NULL`);

    // ---- 定义 ----
    await create("asset_ontologies", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      c("layer", `${VC(16)} NOT NULL`),
      c("slug", `${VC(40)} NOT NULL`),
      c("coreMarker", "INTEGER NULL"),
      c("draft", `${BIG} NOT NULL`),
      c("published", `${BIG} NULL`),
      c("v", "INTEGER NOT NULL DEFAULT 0"),
      c("draftHash", `${VC(32)} NOT NULL`),
      c("publishedHash", `${VC(32)} NULL`),
      c("settings", `${BIG} NOT NULL`),
      c("publishedAt", `${MS} NULL`),
    ]);
    await index("uq_asset_ontologies_slug", "asset_ontologies", ["workspaceId", "slug"], true);
    await index("uq_asset_ontologies_core", "asset_ontologies", ["workspaceId", "coreMarker"], true);

    await create("onto_versions", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("v", "INTEGER NOT NULL"),
      c("definition", `${BIG} NOT NULL`),
      c("definitionHash", `${VC(32)} NOT NULL`),
      c("changes", `${BIG} NOT NULL`),
      c("metricVersions", `${BIG} NOT NULL`),
      c("kind", `${VC(16)} NOT NULL`),
      c("publishedBy", `${VC(64)} NOT NULL`),
      c("publishedAt", `${MS} NOT NULL`),
    ]);
    await index("uq_onto_versions_v", "onto_versions", ["workspaceId", "ontologyId", "v"], true);

    // ---- 对象 ----
    const TS = ["t1", "t2", "t3", "t4", "t5", "t6"];
    const NS = ["n1", "n2", "n3", "n4"];
    const DS = ["d1", "d2"];
    await create("onto_objects", [
      c("id", `${VC(24)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("type", `${VC(80)} NOT NULL`),
      c("key", `${BIN(255)} NOT NULL`),
      c("value", `${BIG} NOT NULL`),
      c("sealed", `${SECRET} NULL`),
      c("valueHash", `${VC(64)} NOT NULL`),
      c("origin", `${VC(16)} NOT NULL`),
      c("sources", `${BIG} NOT NULL`),
      c("version", "INTEGER NOT NULL DEFAULT 1"),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("sourceUpdatedAt", `${MS} NULL`),
      c("syncedAt", `${MS} NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("updatedBy", `${VC(64)} NOT NULL`),
      c("deletedAt", `${MS} NULL`),
      c("deletedReason", `${VC(40)} NULL`),
      c("expiresAt", `${MS} NULL`),
      ...TS.map((s) => c(s, `${BIN(255)} NULL`)),
      ...NS.map((s) => c(s, `${DOUBLE} NULL`)),
      ...DS.map((s) => c(s, `${MS} NULL`)),
      c("u1", `${BIN(255)} NULL`),
      c("u2", `${BIN(255)} NULL`),
    ]);
    await index("uq_onto_objects_key", "onto_objects", ["workspaceId", "type", "key"], true);
    for (const s of [...TS, ...NS, ...DS]) await index(`idx_onto_objects_${s}`, "onto_objects", ["workspaceId", "type", s]);
    await index("idx_onto_objects_updated", "onto_objects", ["workspaceId", "type", "updatedAt"]);
    await index("uq_onto_objects_u1", "onto_objects", ["workspaceId", "type", "u1"], true);
    await index("uq_onto_objects_u2", "onto_objects", ["workspaceId", "type", "u2"], true);
    await index("idx_onto_objects_expires", "onto_objects", ["workspaceId", "expiresAt"]);
    // 删场景时按本体整批删
    await index("idx_onto_objects_ontology", "onto_objects", ["workspaceId", "ontologyId"]);

    await create("onto_links", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("link", `${VC(120)} NOT NULL`),
      OID("fromId"),
      OID("toId"),
      c("basis", `${VC(16)} NOT NULL`),
      c("evidence", `${BIG} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("deletedAt", `${MS} NULL`),
    ]);
    await index("uq_onto_links_pair", "onto_links", ["workspaceId", "link", "fromId", "toId"], true);
    await index("idx_onto_links_to", "onto_links", ["workspaceId", "link", "toId"]);

    await create("onto_extensions", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      OID("objectId"),
      c("value", `${BIG} NOT NULL`),
      c("version", "INTEGER NOT NULL DEFAULT 1"),
      c("updatedAt", `${MS} NOT NULL`),
      c("updatedBy", `${VC(64)} NOT NULL`),
      ...["t1", "t2", "t3"].map((s) => c(s, `${BIN(255)} NULL`)),
      ...["n1", "n2"].map((s) => c(s, `${DOUBLE} NULL`)),
    ]);
    await index("uq_onto_extensions_object", "onto_extensions", ["workspaceId", "ontologyId", "objectId"], true);
    for (const s of ["t1", "t2", "t3", "n1", "n2"]) await index(`idx_onto_extensions_${s}`, "onto_extensions", ["workspaceId", "ontologyId", s]);

    await create("onto_object_versions", [
      c("id", SEQ_PK),
      WS,
      OID("objectId"),
      c("version", "INTEGER NOT NULL"),
      c("diff", `${BIG} NOT NULL`),
      c("origin", `${VC(16)} NOT NULL`),
      c("by", `${VC(64)} NOT NULL`),
      c("at", `${MS} NOT NULL`),
    ]);
    await index("idx_onto_object_versions_object", "onto_object_versions", ["workspaceId", "objectId", "version"]);

    await create("onto_violations", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("constraintName", `${VC(120)} NOT NULL`),
      OID("objectId"),
      c("detail", `${BIG} NOT NULL`),
      c("firstSeenAt", `${MS} NOT NULL`),
      c("resolvedAt", `${MS} NULL`),
    ]);
    await index("idx_onto_violations_constraint", "onto_violations", ["workspaceId", "constraintName", "resolvedAt"]);
    await index("idx_onto_violations_object", "onto_violations", ["workspaceId", "objectId"]);

    // ---- P1：ID 映射、同步、同意（P0 只建表，不读写） ----
    await create("onto_identities", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      c("type", `${VC(80)} NOT NULL`),
      c("namespace", `${VC(80)} NOT NULL`),
      c("value", `${BIN(255)} NOT NULL`),
      OID("objectId"),
      c("rule", `${VC(120)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await index("uq_onto_identities_value", "onto_identities", ["workspaceId", "type", "namespace", "value"], true);
    await index("idx_onto_identities_object", "onto_identities", ["workspaceId", "objectId"]);

    await create("onto_sync_states", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("source", `${VC(120)} NOT NULL`),
      c("cursor", "TEXT NULL"),
      c("status", `${VC(16)} NOT NULL`),
      c("syncUserId", `${VC(64)} NULL`),
      c("failures", "INTEGER NOT NULL DEFAULT 0"),
      c("lastRunAt", `${MS} NULL`),
      c("nextRunAt", `${MS} NULL`),
      c("pausedAt", `${MS} NULL`),
      c("lastError", "TEXT NULL"),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("uq_onto_sync_states_source", "onto_sync_states", ["workspaceId", "ontologyId", "source"], true);

    await create("onto_sync_runs", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("source", `${VC(120)} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("counts", `${BIG} NOT NULL`),
      c("calls", "INTEGER NOT NULL DEFAULT 0"),
      c("cursorBefore", "TEXT NULL"),
      c("cursorAfter", "TEXT NULL"),
      c("error", "TEXT NULL"),
      c("startedAt", `${MS} NOT NULL`),
      c("finishedAt", `${MS} NULL`),
    ]);
    await index("idx_onto_sync_runs_source", "onto_sync_runs", ["workspaceId", "source", "startedAt"]);

    await create("onto_quarantine", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      ONTO,
      c("source", `${VC(120)} NOT NULL`),
      c("externalId", `${VC(255)} NULL`),
      c("fragment", `${BIG} NOT NULL`),
      c("reason", "TEXT NOT NULL"),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await index("idx_onto_quarantine_source", "onto_quarantine", ["workspaceId", "source", "createdAt"]);

    await create("onto_consents", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      c("version", "INTEGER NOT NULL"),
      c("scope", `${BIG} NOT NULL`),
      c("text", `${BIG} NOT NULL`),
      c("signedBy", `${VC(64)} NOT NULL`),
      c("signedAt", `${MS} NOT NULL`),
      c("revokedAt", `${MS} NULL`),
    ]);
    await index("uq_onto_consents_version", "onto_consents", ["workspaceId", "version"], true);

    await create("onto_suppressions", [
      c("id", `${VC(64)} NOT NULL PRIMARY KEY`),
      WS,
      c("namespace", `${VC(80)} NOT NULL`),
      c("value", `${BIN(255)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
    ]);
    await index("uq_onto_suppressions_value", "onto_suppressions", ["workspaceId", "namespace", "value"], true);
  }

  public async down(q: QueryRunner): Promise<void> {
    const QUOTE = q.connection.options.type === "mysql" ? "`" : '"';
    for (const t of [...ONTOLOGY_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS ${QUOTE}${t}${QUOTE}`);
  }
}
