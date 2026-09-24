# ORM 多数据库持久层 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把持久层从 `node:sqlite` 裸 SQL 换成 TypeORM，用一份 `EntitySchema` 同时支持 sqlite / mysql / postgres，不配置环境变量时默认 sqlite。

**Architecture:** 新增 `server/db/` 承载连接、实体与迁移；`server/store.ts` 保留全部现有导出名与参数，只把返回值改成 `Promise`，内部换成 TypeORM Repository；调用方（`api.ts` / `runtime.ts` / `studio/*` / `tests/`）只加 `await`。方言由 `DATABASE_URL` 的 scheme 单一决定，三者互斥。

**Tech Stack:** TypeORM 1.1.1（`EntitySchema`，无装饰器）、better-sqlite3 13.x、mysql2 3.x、pg 8.x、Node 22 内置 test runner、tsx、esbuild。

**Spec:** `docs/superpowers/specs/2026-09-23-orm-multi-database-design.md`

## Global Constraints

- **Node ≥ 22.19.0**，ESM（`"type": "module"`），全部相对 import 带 `.ts` 后缀由 tsx/esbuild 解析。
- **禁止装饰器。** `tsconfig.json` 未开 `experimentalDecorators` / `emitDecoratorMetadata`，且 esbuild 不支持后者。实体一律用 `EntitySchema` 纯对象声明。**不要**为了用装饰器去改 tsconfig。
- **`synchronize` 全程为 `false`**，任何环境都不开——它会对存量库做破坏性重建。
- **方言判定只有一个来源**：`DATABASE_URL`。不引入 `DB_DIALECT` 或分离的 host/port/user 变量。scheme 不认识直接抛错退出，**禁止回退 sqlite**。
- **时间戳保持毫秒整数**，不转 `Date` / `timestamp`。`shared/types.ts` 里全是 `number`。
- **用户可见错误文案保持中文**，与现有 `fail(404, "会话不存在")` 一致。改造中不得把中文提示换成英文或 ORM 原始错误。
- **所有 key 列 `length: 255`**（主键 / 唯一 / 外键 / 索引列）。mysql 的 `TEXT` 不能做主键或唯一索引。
- **大 JSON 列在 mysql 上必须是 `longtext`**：`runs.snapshot`、`messages.data`、`messages.content`、`events.data`、`actions.args`、`actions.result`、`resource_versions.data`、`resources.data`（8 列，spec §4.3 已订正为 8，此处曾遗漏 `resources.data`，一并订正）。
- **提交纪律（本仓库有多个 Claude 会话与子代理并发工作，每条都已实测）：**
  1. 用 `git commit -- <路径>` 形式，不要 `git add` 后裸 `git commit`——index 是共享的（主检出一份，每个 worktree 各一份，**同一 worktree 内的控制者与子代理共用**），裸提交会把整个 index 打包，带走他人暂存的文件。
  2. **逐个列出文件，绝不写目录。** `git commit -- server/` 会从工作区取走该目录下**所有人**的未提交改动，等价于范围缩小版的 `git add -A`。pathspec 匹配面有多大它就拿多大——单文件时是保护，目录时是武器。这个坑比裸提交更危险，因为它伪装成了解药：用了「正确的命令形式」反而更不会怀疑自己。
  3. 新建文件必须先 `git add <精确路径>`（pathspec 匹配不上未跟踪文件，会报 `did not match any file(s) known to git`），但要和提交写成**同一条命令链**。
  4. **编辑到提交之间也是窗口**：pathspec 只保证「我不拿走别人的」，不保证「我的未提交改动不被别人的 `git add -A` 拿走」。把编辑与提交压进同一条链。
  5. `-m` 必须在 `--` 前面——`--` 之后的一切都被当成 pathspec，包括 `-m` 和消息本身。
  6. 做过 `git add -p` 部分暂存时不能用这个形式（它取整份工作区文件，会覆盖你挑出来的那部分）。
- **实体常量必须在 `initDb()` 之后才能解构。** `buildEntities()` 在 `initDb()` 内部才给 `server/db/entities.ts` 的模块级 `let` 导出赋值，而 `const { Users } = await import(...)` 是**快照**而非活绑定——在 `initDb()` 之前解构拿到的是 `undefined`。实测：

  ```
  const { X } = await import(m); init();   →  X 是 undefined   ← 坏
  const ns = await import(m);    init();   →  ns.X 是活的      ← 可以
  import { X } from m;                     →  X 是活的         ← 可以
  ```

  这个 bug 最阴的地方在于**它伪装成预期失败**：Task 4 与 Task 5 的 Step 4 本来就写着「此时预期 FAIL（还没 migration，建不出表）」，而 `undefined` 导致的失败看起来一模一样。任何时候看到预期中的失败，**都要核实失败原因是不是你预期的那个**。

- **TypeORM 1.x 拒绝 `where` 对象里的 `null`。** `repo.update({ activeRun: null }, …)` 会抛 `Null value encountered in property 'activeRun'… IsNull() must be used`。这直接关系到 spec §6.3 赖以成立的那条会话互斥语句（`runtime.ts:520`、`studio/wiring.ts:367` 的 `activeRun IS NULL`）。两种可用写法：`IsNull()` 辅助函数，或 QueryBuilder 的原始字符串条件 `.where("activeRun IS NULL")`。**不要**用 `{ activeRun: null }`。

- **不要动**：`server/studio/sessions.ts` 的 JSONL 会话正文存储、`sessions.migratedAt` 语义、`storagePath` / `activeBranch` / `lastPreview` / `needsResume` 四个派生列的用途。本次只换持久层。

## 前置条件

**前置条件已满足（2026-09-24）。** harness 迁移第 3 期的 `server/runtime.ts` 删除已落地于 `feat/harness-migration` 的 `158b946`，1478 → 483 行；本方已独立复测确认，未采信对方自述。 Task 1–5 只新增 `server/db/` 下的文件，不碰既有代码，可以先做。

顺序不能反，理由不是「避免冲突」而是**避免做废工**：Task 17 要删掉 `runtime.ts` 里被 AgentHarness 取代的一大块代码，而本计划 Task 8 要改的调用点中，`runtime.ts` 占 18 处。对方先删，这 18 处根本不需要改；本计划先改，那部分工作全部作废，还要额外处理一次合并冲突。

**Task 8 的调用点数字必须在删除落地后重新测量。** **删除后重测（2026-09-24，对 `feat/harness-migration`）：server 68 处**——`store.ts` 17、`api.ts` 15、`studio/approval.ts` 8、`auth.ts` 7、`oauth.ts` 5、`studio/wiring.ts` 3、`studio/tools.ts` 3、`index.ts` 3、`studio/sessions.ts` 2、`seed.ts` 2、`studio/events.ts` 1、`skills.ts` 1、**`runtime.ts` 1**（删除前 18）。**tests 102 处**（`runtime-parity.test.ts` 936 行已整体删除）、**scripts 2 处**。合计 172。

删除前的旧值是 server 84 / tests 105 / 合计 191，已作废——留在这里只为说明重测确实改变了结论：`runtime.ts` 从 18 处降到 1 处。沿用旧数字的后果不只是估算偏差——实现者会去找一批**已经不存在的调用点**，然后怀疑自己的搜索方式不对、反复扩大搜索面，而不是怀疑数字本身。这种失败很难查。重测命令：

```bash
grep -rn "db\.prepare\|db\.exec" --include="*.ts" server | awk -F: '{print $1}' | sort | uniq -c | sort -rn
```

> **这些数字是实测的，不是估算的。** 本计划初稿 server 侧写的是「~130 处」——逐文件数字全部正确（相加恰为 84），唯独聚合值是凭印象写的、从未相加。另一会话按上面这条命令核对时发现差了 46 处才暴露出来。差 46 足以让实现者以为自己漏了一大片，进而扩大搜索面去改一些本不该改的东西。**逐文件量过 ≠ 聚合值可信。**
>
> 同理，`tests/` 侧初稿写「~90 处」，实测 105——期间另两个会话新增了测试文件。**任何跨会话并发的仓库里，昨天测的数字今天就可能不准。**

## 执行顺序修正（最终全分支审查后，2026-09-23）

**任务编号不等于执行顺序。** 按编号顺序执行会让应用对着真实数据库坏掉四个任务之久。必须按下列顺序：

```
Task 1 → 2 → 3 → 4 → 5        （已完成：server/db/ 基础层，最终审查 clean）
   ↓
Task 5A（新增，见下）          位置 INSERT 改具名列
   ↓
Task 11                        存量 sqlite 的 seq 改造
   ↓
Task 6 → 7 → 8 → 9 → 10 → 12 → 13
```

### 为什么不能按编号走

两个问题其实是同一个：

1. **Task 7 的 `auditEntries` 要按 `seq` 分页，而 `seq` 要到 Task 11 才存在。** 实测确认：对现役库执行会得到 `no such column: audit.seq`。按编号走的话，应用从 Task 7 到 Task 11 之间一直是坏的。
2. **加上 `seq` 会让 4 处位置 INSERT 立刻失效**：`server/runtime.ts:1320`、`tests/session-migration-read.test.ts:130`、`tests/session-migration-read.test.ts:374`、`tests/migrate-sessions.test.ts:90` 都写的是 `INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)`——8 个占位符，而加 `seq` 后 `messages` 变成 9 列。

所以既不能先加 `seq`（位置 INSERT 会炸），也不能先改 `auditEntries`（列还不存在）。**先拆掉位置依赖，再加列。**

### Task 5A：位置 INSERT 改具名列

> **范围已塌缩（2026-09-24 复测）。** `server/runtime.ts:1320` 那处位置 INSERT **随 `executeRun` 一起被删除了**——消息写入现在走 `branch.appendMessage()`，`server` 目录里 `INSERT INTO messages` 已一处不剩。本任务现在只剩 3 处测试文件。

**Files:** Modify `tests/session-migration-read.test.ts:130,374`、`tests/migrate-sessions.test.ts:90`

把这 3 处 `INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)` 改成显式列名形式：

```sql
INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)
```

**这个改动在新旧两种 schema 下都正确**，与 ORM 改造完全解耦，可以独立交付、独立回滚。它也是 Task 11 能安全提前的前提。

验收：`npm test` 全绿；改完后对着一份 `data/studio.sqlite` 的**副本**跑一次现有应用路径，确认消息仍能正常写入读出。

> `seq` 落地后 `rowid` 依然可用且与 `seq` 相等（sqlite 的 `INTEGER PRIMARY KEY` 就是 rowid 别名），所以旧路径里 `ORDER BY rowid` 的读取不受影响——只有位置 INSERT 有依赖。

---

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `server/db/config.ts` | 解析 `DATABASE_URL` → `DataSourceOptions`；无配置时给 sqlite 默认值。纯函数，无副作用，可独立测试 |
| `server/db/entities.ts` | 15 张表的 `EntitySchema` 与对应行类型。唯一的表结构真相源 |
| `server/db/data-source.ts` | `initDb()` / `closeDb()` / `repo()` / `tx()` / `getDataSource()`。连接生命周期与事务 |
| `server/db/migrations/1758000000000-Baseline.ts` | 基线：新库建全表；存量 sqlite 识别为已应用 |
| `server/db/migrations/1758000001000-MessageAuditSeq.ts` | `messages` / `audit` 加自增 `seq` 主键，存量继承 `rowid` |
| `server/store.ts` | 既有导出全部保留，改 async，内部换 Repository |
| `tests/helpers/db.ts` | 测试夹具：建库、清库、种子数据、断言查询。用例不再含 SQL |

---

### Task 1: 依赖就位、mysql 容器、列类型实测

这是 spec §4.3 点名的**唯一未经实测的假设**，必须最先证伪：TypeORM 在 mysql 上对大字段的默认列类型映射。放在第一个任务，避免写到一半才发现数据写不进去（严格模式）或被静默截断（非严格模式）。

**Files:**
- Modify: `package.json`
- Create: `scripts/verify-column-types.ts`

- [ ] **Step 1: 安装依赖**

```bash
cd /Users/nathan/Downloads/pi-agent-studio-local
npx --yes pnpm@11.25.0 add typeorm@1.1.1 better-sqlite3@13 mysql2@3 pg@8 reflect-metadata
npx --yes pnpm@11.25.0 add -D @types/better-sqlite3 @types/pg
```

- [ ] **Step 2: 起 mysql 容器**

宿主已有 `postgres:16-alpine`（5432）与 `redis:7-alpine`（6379），缺 mysql。用 3307 避开可能存在的本机 mysql：

```bash
docker run -d --name pi-studio-mysql \
  -e MYSQL_ROOT_PASSWORD=studio \
  -e MYSQL_DATABASE=studio \
  -p 3307:3306 \
  mysql:8

# 等就绪（最多 60 秒）
for i in $(seq 1 30); do
  docker exec pi-studio-mysql mysqladmin ping -uroot -pstudio --silent 2>/dev/null && break
  sleep 2
done
docker exec pi-studio-mysql mysqladmin ping -uroot -pstudio --silent && echo "mysql ready"
```

postgres 上建独立库，避免与 `mastra-ai-lp-service` 现有数据混在一起：

```bash
docker exec mastra-ai-lp-service-postgres-1 psql -U postgres -c "CREATE DATABASE studio;" 2>&1 | tail -1
```

> postgres 容器的用户名若不是 `postgres`，用 `docker exec mastra-ai-lp-service-postgres-1 env | grep POSTGRES_` 查出实际值再替换。

- [ ] **Step 3: 写实测脚本**

```ts
// scripts/verify-column-types.ts
// 验证 spec §4.3 的假设：TypeORM 在 mysql 上对大字段的默认列类型映射。
// 只建表、打印实际 DDL、写读一个 100KB 字符串，然后删表。不碰任何业务数据。
import "reflect-metadata";
import { DataSource, EntitySchema } from "typeorm";

const probe = new EntitySchema<{ id: string; plain: string; big: string }>({
  name: "column_type_probe",
  columns: {
    id: { type: String, primary: true, length: 255 },
    // 故意用 TypeORM 的可移植写法，看它在 mysql 上落成什么
    plain: { type: "text", nullable: false },
    // spec §4.3 主张必须显式指定
    big: { type: "longtext", nullable: false },
  },
});

const url = process.argv[2];
if (!url) throw new Error("用法: tsx scripts/verify-column-types.ts <DATABASE_URL>");

const isMysql = url.startsWith("mysql:");
const ds = new DataSource(
  isMysql
    ? { type: "mysql", url, entities: [probe], synchronize: true, logging: false }
    : { type: "postgres", url, entities: [probe], synchronize: true, logging: false },
);

await ds.initialize();
try {
  const ddl = isMysql
    ? (await ds.query("SHOW CREATE TABLE column_type_probe"))[0]["Create Table"]
    : (
        await ds.query(
          `SELECT column_name, data_type FROM information_schema.columns
           WHERE table_name='column_type_probe' ORDER BY ordinal_position`,
        )
      )
        .map((r: any) => `${r.column_name} ${r.data_type}`)
        .join("\n");
  console.log("=== 实际列类型 ===");
  console.log(ddl);

  // 100KB 往返：mysql 的 TEXT 上限 64KB，若 plain 落成 TEXT 会在这里暴露
  const payload = "x".repeat(100_000);
  const r = ds.getRepository(probe);
  await r.insert({ id: "probe1", plain: payload, big: payload });
  const back = await r.findOneByOrFail({ id: "probe1" });
  console.log("=== 100KB 往返 ===");
  console.log(`plain 写入 ${payload.length} 读回 ${back.plain.length}`, back.plain.length === payload.length ? "完整" : "**被截断**");
  console.log(`big   写入 ${payload.length} 读回 ${back.big.length}`, back.big.length === payload.length ? "完整" : "**被截断**");
} finally {
  await ds.query("DROP TABLE IF EXISTS column_type_probe");
  await ds.destroy();
}
```

- [ ] **Step 4: 跑实测，记录结论**

```bash
npx tsx scripts/verify-column-types.ts "mysql://root:studio@127.0.0.1:3307/studio"
npx tsx scripts/verify-column-types.ts "postgres://postgres:postgres@127.0.0.1:5432/studio"
```

**预期**：mysql 下 `plain` 落成 `text`、100KB 往返**被截断**（或 insert 直接报错），`big` 落成 `longtext`、往返完整。

**如果 `plain` 也完整**，说明 TypeORM 的默认映射比 spec 假设的宽，把结论写进 spec §4.3 并简化 Task 3 的 `bigText` 处理。**如果 `big` 也被截断**，说明 `longtext` 声明方式不对，先查明再继续——**不要带着未验证的映射往下写**。

- [ ] **Step 5: 把实测结论写回 spec 并提交**

在 `docs/superpowers/specs/2026-09-23-orm-multi-database-design.md` §4.3 末尾追加一段「实测结论（YYYY-MM-DD）」，写明两个方言下 `plain` / `big` 的实际列类型与往返结果。

```bash
git commit -F- -- docs/superpowers/specs/2026-09-23-orm-multi-database-design.md scripts/verify-column-types.ts package.json pnpm-lock.yaml <<'EOF'
chore(db): 引入 TypeORM 与三方言驱动，实测 mysql 大字段列类型映射

spec §4.3 唯一未经实测的假设已验证，结论写回 spec。mysql 容器跑在 3307
避开本机可能存在的实例，postgres 用独立 studio 库避免与现有服务混用。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 2: `DATABASE_URL` 解析

**Files:**
- Create: `server/db/config.ts`
- Test: `tests/db-config.test.ts`

**Interfaces:**
- Produces: `resolveDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig`——**默认参数是必须的**，Task 4 的 `initDb()` 与 Task 11 的迁移都零参数调用它；其中
  `type DbConfig = { type: "better-sqlite3"; database: string } | { type: "mysql"; url: string } | { type: "postgres"; url: string }`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-config.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { resolveDbConfig } from "../server/db/config.ts";

test("不配置 DATABASE_URL 时默认 sqlite，落在 DATA_DIR 下", () => {
  const c = resolveDbConfig({ DATA_DIR: "/tmp/pi-x" } as any);
  assert.equal(c.type, "better-sqlite3");
  assert.equal((c as any).database, "/tmp/pi-x/studio.sqlite");
});

test("DATA_DIR 也不配置时回落到 ./data", () => {
  const c = resolveDbConfig({} as any);
  assert.equal(c.type, "better-sqlite3");
  assert.ok((c as any).database.endsWith("/data/studio.sqlite"));
});

test("file: scheme 显式指定 sqlite 路径", () => {
  const c = resolveDbConfig({ DATABASE_URL: "file:./data/custom.sqlite" } as any);
  assert.equal(c.type, "better-sqlite3");
  assert.ok((c as any).database.endsWith("/data/custom.sqlite"));
});

test("postgres 与 postgresql 两种 scheme 都识别", () => {
  for (const u of [
    "postgres://u:p@localhost:5432/studio",
    "postgresql://u:p@localhost:5432/studio",
  ]) {
    const c = resolveDbConfig({ DATABASE_URL: u } as any);
    assert.equal(c.type, "postgres");
    assert.equal((c as any).url, u);
  }
});

test("mysql scheme 识别", () => {
  const u = "mysql://root:studio@127.0.0.1:3307/studio";
  const c = resolveDbConfig({ DATABASE_URL: u } as any);
  assert.equal(c.type, "mysql");
  assert.equal((c as any).url, u);
});

test("不认识的 scheme 抛错，且绝不回退 sqlite", () => {
  assert.throws(
    () => resolveDbConfig({ DATABASE_URL: "mongodb://localhost/studio" } as any),
    /DATABASE_URL/,
  );
});

test("空字符串视为未配置", () => {
  const c = resolveDbConfig({ DATABASE_URL: "" } as any);
  assert.equal(c.type, "better-sqlite3");
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-config.test.ts`
Expected: FAIL，`Cannot find module '../server/db/config.ts'`

- [ ] **Step 3: 实现**

```ts
// server/db/config.ts
import { resolve, join } from "node:path";

export type DbConfig =
  | { type: "better-sqlite3"; database: string }
  | { type: "mysql"; url: string }
  | { type: "postgres"; url: string };

/**
 * 方言的唯一判定来源是 DATABASE_URL 的 scheme —— 用单变量实现互斥，配不出
 * "声明 mysql 却填了 pg 参数" 的矛盾状态。不配置即 sqlite。
 *
 * 认不出的 scheme 一律抛错，绝不回退 sqlite：静默降级会让生产环境误以为在用
 * pg，是比启动失败严重得多的故障模式。
 */
export function resolveDbConfig(env: NodeJS.ProcessEnv = process.env): DbConfig {
  const dataDir = resolve(env.DATA_DIR || "./data");
  const url = (env.DATABASE_URL || "").trim();
  if (!url) return { type: "better-sqlite3", database: join(dataDir, "studio.sqlite") };
  if (url.startsWith("file:"))
    return { type: "better-sqlite3", database: resolve(url.slice("file:".length)) };
  if (url.startsWith("postgres://") || url.startsWith("postgresql://"))
    return { type: "postgres", url };
  if (url.startsWith("mysql://")) return { type: "mysql", url };
  throw new Error(
    `DATABASE_URL 的协议无法识别：${url.split("://")[0]}://…\n` +
      `支持的形式：file:./data/studio.sqlite、postgres://…、postgresql://…、mysql://…\n` +
      `不配置 DATABASE_URL 则默认使用 sqlite。`,
  );
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/db-config.test.ts`
Expected: PASS，7 个用例全绿

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/db/config.ts tests/db-config.test.ts <<'EOF'
feat(db): DATABASE_URL 解析，单变量决定方言且默认 sqlite

用单变量实现三方言互斥。认不出的 scheme 抛错而不回退 sqlite——静默降级
会让生产环境误以为在用 pg。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 3: 15 张表的 `EntitySchema`

**Files:**
- Create: `server/db/entities.ts`
- Test: `tests/db-entities.test.ts`

**Interfaces:**
- Consumes: `resolveDbConfig` (Task 2)
- Produces: `buildEntities(dialect: DbConfig["type"]): EntitySchema<any>[]`，以及各行类型
  `UserRow` / `AuthSessionRow` / `WorkspaceRow` / `MembershipRow` / `ResourceRow` / `SessionRow` / `RunRow` / `MessageRow` / `EventRow` / `ActionRow` / `ApiKeyRow` / `OAuthStateRow` / `AuditRow` / `ResourceVersionRow` / `IdempotencyRow`，
  以及各 `EntitySchema` 常量 `Users` / `AuthSessions` / `Workspaces` / `Memberships` / `Resources` / `Sessions` / `Runs` / `Messages` / `Events` / `Actions` / `ApiKeys` / `OAuthStates` / `Audit` / `ResourceVersions` / `Idempotency`

> 实体是方言无关的**一份**定义。`buildEntities` 接收方言只为了给大 JSON 列选 `longtext`（spec §4.3），不是为每种方言建一套 schema。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-entities.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { buildEntities, BIG_TEXT_COLUMNS } from "../server/db/entities.ts";

test("三方言产出同样的表集合与列集合", () => {
  const shape = (d: any) =>
    buildEntities(d)
      .map((e: any) => `${e.options.name}:${Object.keys(e.options.columns).sort().join(",")}`)
      .sort();
  const sqlite = shape("better-sqlite3");
  assert.deepEqual(shape("mysql"), sqlite);
  assert.deepEqual(shape("postgres"), sqlite);
});

test("共 15 张表", () => {
  assert.equal(buildEntities("better-sqlite3").length, 15);
});

test("大 JSON 列在 mysql 上是 longtext，其余方言是 text", () => {
  const byName = (d: any) =>
    Object.fromEntries(buildEntities(d).map((e: any) => [e.options.name, e.options.columns]));
  const my = byName("mysql");
  const lite = byName("better-sqlite3");
  for (const [table, col] of BIG_TEXT_COLUMNS) {
    assert.equal(my[table][col].type, "longtext", `${table}.${col} 在 mysql 上必须是 longtext`);
    assert.equal(lite[table][col].type, "text", `${table}.${col} 在 sqlite 上应为 text`);
  }
});

test("所有主键与唯一列都带 length，否则 mysql 建不出索引", () => {
  for (const e of buildEntities("mysql") as any[]) {
    for (const [name, col] of Object.entries<any>(e.options.columns)) {
      if ((col.primary || col.unique) && col.type === String)
        assert.ok(col.length, `${e.options.name}.${name} 是键列，必须指定 length`);
    }
  }
});

test("messages 与 audit 以自增 seq 为主键，id 降为唯一列", () => {
  const byName = Object.fromEntries(
    buildEntities("better-sqlite3").map((e: any) => [e.options.name, e.options.columns]),
  );
  for (const t of ["messages", "audit"]) {
    assert.equal(byName[t].seq.primary, true, `${t}.seq 必须是主键`);
    assert.equal(byName[t].seq.generated, "increment");
    assert.ok(!byName[t].id.primary, `${t}.id 不再是主键`);
    assert.equal(byName[t].id.unique, true);
  }
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-entities.test.ts`
Expected: FAIL，模块不存在

- [ ] **Step 3: 实现**

完整列定义对照 `server/store.ts:29-52` 的建表语句，外加 `store.ts:58-76` 的 7 个 `addColumn` 补列。以下给出全部 15 张表：

```ts
// server/db/entities.ts
import { EntitySchema, type EntitySchemaColumnOptions } from "typeorm";
import type { DbConfig } from "./config.ts";

/** 这些列存放的 JSON / 正文会超过 mysql TEXT 的 64KB 上限，必须是 longtext（spec §4.3）。 */
export const BIG_TEXT_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["runs", "snapshot"],
  ["messages", "data"],
  ["messages", "content"],
  ["events", "data"],
  ["actions", "args"],
  ["actions", "result"],
  ["resource_versions", "data"],
];

export type UserRow = { id: string; email: string; name: string; password: string; createdAt: number };
export type AuthSessionRow = { token: string; userId: string; expiresAt: number };
export type WorkspaceRow = { id: string; name: string; createdAt: number; settings: string; secret: string | null };
export type MembershipRow = { workspaceId: string; userId: string; role: string };
export type ResourceRow = { id: string; workspaceId: string; kind: string; name: string; data: string; secret: string | null; createdAt: number; updatedAt: number };
export type SessionRow = { id: string; workspaceId: string; agentId: string; name: string; archived: boolean; activeRun: string | null; createdAt: number; updatedAt: number; storagePath: string | null; activeBranch: string | null; lastPreview: string | null; needsResume: boolean; migratedAt: number | null };
export type RunRow = { id: string; workspaceId: string; sessionId: string; status: string; mode: string; snapshot: string; inputTokens: number; outputTokens: number; turns: number; toolCalls: number; error: string | null; createdAt: number; finishedAt: number | null };
export type MessageRow = { seq: number; id: string; workspaceId: string; sessionId: string; runId: string; role: string; content: string; data: string; createdAt: number };
export type EventRow = { id: number; workspaceId: string; runId: string; type: string; data: string; createdAt: number };
export type ActionRow = { id: string; workspaceId: string; runId: string; toolCallId: string; name: string; args: string; status: string; result: string | null; createdAt: number; updatedAt: number; decidedBy: string | null; reason: string | null };
export type ApiKeyRow = { id: string; workspaceId: string; userId: string; name: string; hash: string; role: string; agentIds: string; createdAt: number; lastUsedAt: number | null; expiresAt: number | null; revokedAt: number | null };
export type OAuthStateRow = { state: string; workspaceId: string; resourceId: string; userId: string; expiresAt: number };
export type AuditRow = { seq: number; id: string; workspaceId: string; userId: string; action: string; target: string; detail: string; createdAt: number };
export type ResourceVersionRow = { id: string; resourceId: string; workspaceId: string; version: number; name: string; data: string; createdAt: number; createdBy: string };
export type IdempotencyRow = { key: string; workspaceId: string; runId: string; sessionId: string; createdAt: number };

// 各 EntitySchema 由 buildEntities 内部构造后赋给这些导出，供 store.ts 取 Repository。
export let Users: EntitySchema<UserRow>;
export let AuthSessions: EntitySchema<AuthSessionRow>;
export let Workspaces: EntitySchema<WorkspaceRow>;
export let Memberships: EntitySchema<MembershipRow>;
export let Resources: EntitySchema<ResourceRow>;
export let Sessions: EntitySchema<SessionRow>;
export let Runs: EntitySchema<RunRow>;
export let Messages: EntitySchema<MessageRow>;
export let Events: EntitySchema<EventRow>;
export let Actions: EntitySchema<ActionRow>;
export let ApiKeys: EntitySchema<ApiKeyRow>;
export let OAuthStates: EntitySchema<OAuthStateRow>;
export let Audit: EntitySchema<AuditRow>;
export let ResourceVersions: EntitySchema<ResourceVersionRow>;
export let Idempotency: EntitySchema<IdempotencyRow>;

/**
 * 一份实体定义，三方言共用。dialect 参数只用来给 BIG_TEXT_COLUMNS 选列类型
 * （mysql 的 TEXT 上限 64KB，严格模式下超出即报错、非严格模式下静默截断），不是为每种方言建一套 schema。
 */
export function buildEntities(dialect: DbConfig["type"]): EntitySchema<any>[] {
  const bigText = dialect === "mysql" ? "longtext" : "text";
  // 键列（主键/唯一/外键/索引）在 mysql 上不能是 TEXT，必须 varchar(n)。
  const key = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: String, length: 255, ...o }) as EntitySchemaColumnOptions;
  const text = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "text", ...o }) as EntitySchemaColumnOptions;
  const big = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: bigText, ...o }) as EntitySchemaColumnOptions;
  // 毫秒时间戳保持整数，不转 Date：存量数据与 shared/types.ts 都是 number。
  const ms = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "bigint", ...o }) as EntitySchemaColumnOptions;
  const int = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "int", ...o }) as EntitySchemaColumnOptions;
  const bool = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: Boolean, ...o }) as EntitySchemaColumnOptions;

  Users = new EntitySchema<UserRow>({
    name: "users",
    columns: {
      id: key({ primary: true }),
      email: key({ unique: true, nullable: false }),
      name: text({ nullable: false }),
      password: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
  });

  AuthSessions = new EntitySchema<AuthSessionRow>({
    name: "auth_sessions",
    columns: {
      token: key({ primary: true }),
      userId: key({ nullable: false }),
      expiresAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_auth_sessions_user", columns: ["userId"] }],
  });

  Workspaces = new EntitySchema<WorkspaceRow>({
    name: "workspaces",
    columns: {
      id: key({ primary: true }),
      name: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      settings: text({ nullable: false, default: "{}" }),
      secret: text({ nullable: true }),
    },
  });

  Memberships = new EntitySchema<MembershipRow>({
    name: "memberships",
    columns: {
      workspaceId: key({ primary: true }),
      userId: key({ primary: true }),
      role: key({ nullable: false }),
    },
  });

  Resources = new EntitySchema<ResourceRow>({
    name: "resources",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      kind: key({ nullable: false }),
      name: text({ nullable: false }),
      data: big({ nullable: false }),
      secret: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_resources_workspace_kind", columns: ["workspaceId", "kind"] }],
  });

  Sessions = new EntitySchema<SessionRow>({
    name: "sessions",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      agentId: key({ nullable: false }),
      name: text({ nullable: false }),
      archived: bool({ nullable: false, default: false }),
      activeRun: key({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      // 以下四列是 harness 迁移引入的派生数据/索引列，语义见
      // docs/superpowers/specs/2026-09-21-harness-migration-design.md §4.1
      storagePath: text({ nullable: true }),
      activeBranch: text({ nullable: true }),
      lastPreview: text({ nullable: true }),
      needsResume: bool({ nullable: false, default: false }),
      // migratedAt 不是派生数据，是权威标记，不要动它的语义
      migratedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_sessions_workspace", columns: ["workspaceId", "updatedAt"] }],
  });

  Runs = new EntitySchema<RunRow>({
    name: "runs",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      status: key({ nullable: false }),
      mode: key({ nullable: false }),
      snapshot: big({ nullable: false }),
      inputTokens: int({ nullable: false, default: 0 }),
      outputTokens: int({ nullable: false, default: 0 }),
      turns: int({ nullable: false, default: 0 }),
      toolCalls: int({ nullable: false, default: 0 }),
      error: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      finishedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_runs_workspace", columns: ["workspaceId", "createdAt"] }],
  });

  // seq 当主键、id 降为唯一列：sqlite 的自增必须是 INTEGER PRIMARY KEY，
  // mysql 的 AUTO_INCREMENT 必须被索引，seq 当主键同时满足两者（spec §5.2）。
  // 没有任何外键引用 messages.id / audit.id，改主键不波及其他表。
  Messages = new EntitySchema<MessageRow>({
    name: "messages",
    columns: {
      seq: { type: "bigint", primary: true, generated: "increment" },
      id: key({ unique: true, nullable: false }),
      workspaceId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      runId: key({ nullable: false }),
      role: key({ nullable: false }),
      content: big({ nullable: false }),
      data: big({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_messages_session", columns: ["sessionId", "createdAt"] }],
  });

  Events = new EntitySchema<EventRow>({
    name: "events",
    columns: {
      id: { type: "bigint", primary: true, generated: "increment" },
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      type: key({ nullable: false }),
      data: big({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_events_run", columns: ["runId", "id"] }],
  });

  Actions = new EntitySchema<ActionRow>({
    name: "actions",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      toolCallId: key({ nullable: false }),
      name: text({ nullable: false }),
      args: big({ nullable: false }),
      status: key({ nullable: false }),
      result: big({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      decidedBy: text({ nullable: true }),
      reason: text({ nullable: true }),
    },
    indices: [{ name: "idx_actions_run", columns: ["runId"] }],
  });

  ApiKeys = new EntitySchema<ApiKeyRow>({
    name: "api_keys",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      name: text({ nullable: false }),
      hash: key({ unique: true, nullable: false }),
      role: key({ nullable: false }),
      agentIds: text({ nullable: false, default: "[]" }),
      createdAt: ms({ nullable: false }),
      lastUsedAt: ms({ nullable: true }),
      expiresAt: ms({ nullable: true }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_api_keys_workspace", columns: ["workspaceId"] }],
  });

  OAuthStates = new EntitySchema<OAuthStateRow>({
    name: "oauth_states",
    columns: {
      state: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      resourceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      expiresAt: ms({ nullable: false }),
    },
  });

  Audit = new EntitySchema<AuditRow>({
    name: "audit",
    columns: {
      seq: { type: "bigint", primary: true, generated: "increment" },
      id: key({ unique: true, nullable: false }),
      workspaceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      action: key({ nullable: false }),
      target: key({ nullable: false }),
      detail: text({ nullable: false, default: "{}" }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_audit_workspace", columns: ["workspaceId", "seq"] }],
  });

  ResourceVersions = new EntitySchema<ResourceVersionRow>({
    name: "resource_versions",
    columns: {
      id: key({ primary: true }),
      resourceId: key({ nullable: false }),
      workspaceId: key({ nullable: false }),
      version: int({ nullable: false }),
      name: text({ nullable: false }),
      data: big({ nullable: false }),
      createdAt: ms({ nullable: false }),
      createdBy: key({ nullable: false }),
    },
    indices: [{ name: "idx_resource_versions", columns: ["resourceId", "version"] }],
  });

  Idempotency = new EntitySchema<IdempotencyRow>({
    name: "idempotency",
    columns: {
      key: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
  });

  return [Users, AuthSessions, Workspaces, Memberships, Resources, Sessions, Runs,
    Messages, Events, Actions, ApiKeys, OAuthStates, Audit, ResourceVersions, Idempotency];
}
```

> **外键为何不用 `relations` 声明**：现有 schema 的 `ON DELETE CASCADE` 由 migration 里的建表 SQL 直接写出（Task 5），不走 TypeORM 的关系映射。理由是业务代码全程按 id 手工查询，从不用关系加载；引入 `relations` 会让 Repository 返回嵌套对象，反而与现有 `unpack(row)` 的扁平假设冲突。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/db-entities.test.ts`
Expected: PASS，5 个用例全绿

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/db/entities.ts tests/db-entities.test.ts <<'EOF'
feat(db): 15 张表的 EntitySchema，一份定义跨三方言

dialect 参数只用于给大 JSON 列选 longtext（mysql 的 TEXT 上限 64KB，
严格模式下超出即报错、非严格模式下静默截断），不是每方言一套 schema。测试断言三方言产出的表集合与
列集合完全一致，防止将来加列只改一处而漂移。

messages / audit 改为 seq 自增主键、id 降唯一列：sqlite 的自增必须是
INTEGER PRIMARY KEY，mysql 的 AUTO_INCREMENT 必须被索引，seq 当主键
同时满足两者。已核对无外键引用这两张表的 id。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 4: 连接生命周期与事务

**Files:**
- Create: `server/db/data-source.ts`
- Test: `tests/db-data-source.test.ts`

**Interfaces:**
- Consumes: `resolveDbConfig` (Task 2)、`buildEntities` 及各 `EntitySchema` 常量 (Task 3)
- Produces:
  - `initDb(opts?: { dropSchema?: boolean }): Promise<DataSource>` — 幂等，重复调用返回同一实例
  - `closeDb(): Promise<void>`
  - `getDataSource(): DataSource` — 未初始化时抛错
  - `repo<T>(schema: EntitySchema<T>): Repository<T>`
  - `tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T>`
  - `isUniqueViolation(e: unknown): boolean` — 三方言的唯一键冲突识别，Task 9 要用

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-data-source.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-ds-"));
delete process.env.DATABASE_URL;

const { initDb, closeDb, repo, tx, isUniqueViolation } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前——buildEntities() 在 initDb() 内部才给那些模块级
// 导出赋值，提前解构拿到的是 undefined 快照（见 Global Constraints 的 ESM 那条）。
await initDb();
const { Users, Workspaces } = await import("../server/db/entities.ts");
after(async () => { await closeDb(); });

test("initDb 幂等，重复调用返回同一实例", async () => {
  const a = await initDb();
  const b = await initDb();
  assert.equal(a, b);
});

test("Repository 立即写入，不需要 flush", async () => {
  await repo(Workspaces).insert({
    id: "ws_a", name: "A", createdAt: Date.now(), settings: "{}", secret: null,
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_a" }));
});

test("tx 成功时提交", async () => {
  await tx(async (m) => {
    await m.getRepository(Workspaces).insert({
      id: "ws_ok", name: "OK", createdAt: Date.now(), settings: "{}", secret: null,
    });
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_ok" }));
});

test("tx 抛错时整体回滚", async () => {
  await assert.rejects(
    tx(async (m) => {
      await m.getRepository(Workspaces).insert({
        id: "ws_bad", name: "BAD", createdAt: Date.now(), settings: "{}", secret: null,
      });
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await repo(Workspaces).findOneBy({ id: "ws_bad" }), null);
});

test("isUniqueViolation 能识别唯一键冲突", async () => {
  const row = { id: "u1", email: "a@b.c", name: "n", password: "p", createdAt: Date.now() };
  await repo(Users).insert(row);
  try {
    await repo(Users).insert({ ...row, id: "u2" });
    assert.fail("应当因 email 唯一约束而失败");
  } catch (e) {
    assert.equal(isUniqueViolation(e), true);
  }
});

test("普通错误不被误判成唯一键冲突", () => {
  assert.equal(isUniqueViolation(new Error("random")), false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-data-source.test.ts`
Expected: FAIL，模块不存在

- [ ] **Step 3: 实现**

```ts
// server/db/data-source.ts
import "reflect-metadata";
import { DataSource, type EntityManager, type EntitySchema, type Repository } from "typeorm";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDbConfig } from "./config.ts";
import { buildEntities } from "./entities.ts";
import { Baseline1758000000000 } from "./migrations/1758000000000-Baseline.ts";

let ds: DataSource | null = null;
let initializing: Promise<DataSource> | null = null;

/**
 * 幂等初始化。并发调用共享同一个 Promise，避免重复建连接。
 * synchronize 永远为 false —— 它会对存量库做破坏性重建（spec §7）。
 */
export async function initDb(opts: { dropSchema?: boolean } = {}): Promise<DataSource> {
  if (ds?.isInitialized) return ds;
  if (initializing) return initializing;
  const cfg = resolveDbConfig();
  if (cfg.type === "better-sqlite3") mkdirSync(dirname(cfg.database), { recursive: true, mode: 0o700 });
  const entities = buildEntities(cfg.type);
  const source = new DataSource({
    ...(cfg.type === "better-sqlite3"
      ? { type: "better-sqlite3" as const, database: cfg.database }
      : cfg.type === "mysql"
        ? { type: "mysql" as const, url: cfg.url }
        : { type: "postgres" as const, url: cfg.url }),
    entities,
    synchronize: false,
    dropSchema: opts.dropSchema === true,
    // 显式 import 迁移类，不能用 glob：esbuild 打包时看不见 glob 字符串指向哪些
    // 文件，迁移类不会进 bundle；生产环境跑 dist/server.js 时那个路径也不存在。
    // 后果是开发环境迁移正常、生产环境一张表都不建且不报错。
    migrations: [Baseline1758000000000],
    logging: process.env.DB_LOGGING === "true",
  });
  initializing = (async () => {
    await source.initialize();
    if (cfg.type === "better-sqlite3")
      // 原 store.ts:26 的连接初始化，sqlite 专有
      for (const p of ["PRAGMA journal_mode=WAL", "PRAGMA foreign_keys=ON", "PRAGMA busy_timeout=5000"])
        await source.query(p);
    await source.runMigrations();
    ds = source;
    initializing = null;
    return source;
  })();
  return initializing;
}

export async function closeDb(): Promise<void> {
  if (ds?.isInitialized) await ds.destroy();
  ds = null;
  initializing = null;
}

export function getDataSource(): DataSource {
  if (!ds?.isInitialized) throw new Error("数据库尚未初始化，请先 await initDb()");
  return ds;
}

export function repo<T>(schema: EntitySchema<T>): Repository<T> {
  return getDataSource().getRepository(schema);
}

/**
 * 事务。注意与旧的同步 transaction() 有语义差别：同步版执行期间事件循环整个被
 * 阻塞，块内语句无法与其他请求交错；async 版每个 await 都是调度点，只剩数据库
 * 自身的隔离级别兜底。check-then-act 模式必须另行加固（spec §6.3、本计划 Task 9）。
 */
export function tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
  return getDataSource().transaction(fn);
}

/**
 * 三方言的唯一键冲突识别。用于把约束冲突翻译回业务语义的 409（spec §6.3）——
 * 让数据库的约束做裁决，应用层只负责把错误翻译回业务语义，比应用层自己抢锁更稳。
 */
export function isUniqueViolation(e: unknown): boolean {
  const x = e as any;
  if (!x) return false;
  // pg: 23505 | mysql: ER_DUP_ENTRY / 1062 | better-sqlite3: SQLITE_CONSTRAINT_UNIQUE
  const code = String(x.code ?? x.driverError?.code ?? "");
  if (code === "23505" || code === "ER_DUP_ENTRY") return true;
  if (code.startsWith("SQLITE_CONSTRAINT")) return true;
  if (Number(x.errno ?? x.driverError?.errno) === 1062) return true;
  return /unique|duplicate/i.test(String(x.message ?? ""));
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/db-data-source.test.ts`
Expected: FAIL —— 此时还没有 migration，`runMigrations()` 建不出表。**这是预期的**，进入 Task 5 后回来重跑。先确认失败原因是「表不存在」而不是连接错误。

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/db/data-source.ts tests/db-data-source.test.ts <<'EOF'
feat(db): 连接生命周期、事务与唯一键冲突识别

tx() 的 doc 注明与旧同步 transaction() 的语义差别：同步版靠事件循环阻塞
兜底，async 版没有这层，check-then-act 需另行加固。

isUniqueViolation 覆盖三方言的错误码（pg 23505 / mysql 1062 /
SQLITE_CONSTRAINT_*），供后续把约束冲突翻译回 409。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 5: 基线 migration

对新库建全表；对存量 sqlite 识别为已应用，一行数据不动。

**Files:**
- Create: `server/db/migrations/1758000000000-Baseline.ts`
- Test: `tests/db-migration-baseline.test.ts`

**Interfaces:**
- Consumes: Task 3 的实体、Task 4 的 `initDb`
- Produces: 迁移类 `Baseline1758000000000`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-migration-baseline.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "pi-studio-baseline-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 预先造一个"存量库"：用旧的建表语句建出 users 表并塞一行，
// 验证基线迁移不会重建它、数据还在。
const legacy = new DatabaseSync(join(dir, "studio.sqlite"));
legacy.exec(
  "CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,name TEXT NOT NULL,password TEXT NOT NULL,createdAt INTEGER NOT NULL)",
);
legacy.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run("u_legacy", "old@x.com", "老用户", "h", 1);
legacy.close();

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前——buildEntities() 在 initDb() 内部才给那些模块级
// 导出赋值，提前解构拿到的是 undefined 快照（见 Global Constraints 的 ESM 那条）。
await initDb();
const { Users, Workspaces } = await import("../server/db/entities.ts");
after(async () => { await closeDb(); });

test("存量库里的行没有被迁移动过", async () => {
  const u = await repo(Users).findOneBy({ id: "u_legacy" });
  assert.ok(u, "存量用户必须还在");
  assert.equal(u!.name, "老用户");
});

test("存量库缺的表被补建出来", async () => {
  await repo(Workspaces).insert({
    id: "ws_new", name: "N", createdAt: Date.now(), settings: "{}", secret: null,
  });
  assert.ok(await repo(Workspaces).findOneBy({ id: "ws_new" }));
});

test("15 张表全部存在", async () => {
  const { getDataSource } = await import("../server/db/data-source.ts");
  const rows: any[] = await getDataSource().query(
    "SELECT name FROM sqlite_master WHERE type='table'",
  );
  const names = new Set(rows.map((r) => r.name));
  for (const t of ["users", "auth_sessions", "workspaces", "memberships", "resources",
    "sessions", "runs", "messages", "events", "actions", "api_keys", "oauth_states",
    "audit", "resource_versions", "idempotency"])
    assert.ok(names.has(t), `缺表 ${t}`);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-migration-baseline.test.ts`
Expected: FAIL，表不存在

- [ ] **Step 3: 实现**

```ts
// server/db/migrations/1758000000000-Baseline.ts
import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 基线迁移。对全新库建出 15 张表；对存量 sqlite（data/studio.sqlite 已有 2.2MB
 * 真实数据）逐表判断是否存在，存在则跳过，一行数据不动（spec §7）。
 *
 * 建表 SQL 按方言分支手写，而不是交给 synchronize —— synchronize 会对存量库做
 * 破坏性重建。列定义与 server/db/entities.ts 必须保持一致，改列时两处同改。
 */
export class Baseline1758000000000 implements MigrationInterface {
  name = "Baseline1758000000000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const KEY = d === "mysql" ? "VARCHAR(255)" : "TEXT";
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const TXT = d === "mysql" ? "TEXT" : "TEXT";
    const MS = d === "postgres" ? "BIGINT" : d === "mysql" ? "BIGINT" : "INTEGER";
    const INT = "INTEGER";
    const BOOL = d === "postgres" ? "BOOLEAN" : "INTEGER";
    const FALSE = d === "postgres" ? "FALSE" : "0";
    const SEQ =
      d === "postgres" ? "BIGSERIAL PRIMARY KEY"
      : d === "mysql" ? "BIGINT AUTO_INCREMENT PRIMARY KEY"
      : "INTEGER PRIMARY KEY AUTOINCREMENT";

    const has = async (t: string) => {
      if (d === "better-sqlite3")
        return (await q.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?", [t])).length > 0;
      return await q.hasTable(t);
    };
    const table = async (name: string, body: string) => {
      if (await has(name)) return;
      await q.query(`CREATE TABLE ${name}(${body})`);
    };
    const index = async (name: string, on: string) => {
      const stmt = d === "mysql"
        ? `CREATE INDEX ${name} ON ${on}`
        : `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`;
      try { await q.query(stmt); } catch (e: any) {
        // mysql 没有 IF NOT EXISTS，重复建索引报 1061，忽略即可
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };

    await table("users",
      `id ${KEY} PRIMARY KEY,email ${KEY} NOT NULL UNIQUE,name ${TXT} NOT NULL,password ${TXT} NOT NULL,createdAt ${MS} NOT NULL`);
    await table("auth_sessions",
      `token ${KEY} PRIMARY KEY,userId ${KEY} NOT NULL REFERENCES users(id) ON DELETE CASCADE,expiresAt ${MS} NOT NULL`);
    await table("workspaces",
      `id ${KEY} PRIMARY KEY,name ${TXT} NOT NULL,createdAt ${MS} NOT NULL,settings ${TXT} NOT NULL DEFAULT '{}',secret ${TXT}`);
    await table("memberships",
      `workspaceId ${KEY} NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,userId ${KEY} NOT NULL REFERENCES users(id) ON DELETE CASCADE,role ${KEY} NOT NULL,PRIMARY KEY(workspaceId,userId)`);
    await table("resources",
      `id ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,kind ${KEY} NOT NULL,name ${TXT} NOT NULL,data ${BIG} NOT NULL,secret ${TXT},createdAt ${MS} NOT NULL,updatedAt ${MS} NOT NULL`);
    await table("sessions",
      `id ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,agentId ${KEY} NOT NULL,name ${TXT} NOT NULL,archived ${BOOL} NOT NULL DEFAULT ${FALSE},activeRun ${KEY},createdAt ${MS} NOT NULL,updatedAt ${MS} NOT NULL,storagePath ${TXT},activeBranch ${TXT},lastPreview ${TXT},needsResume ${BOOL} NOT NULL DEFAULT ${FALSE},migratedAt ${MS}`);
    await table("runs",
      `id ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId ${KEY} NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,status ${KEY} NOT NULL,mode ${KEY} NOT NULL,snapshot ${BIG} NOT NULL,inputTokens ${INT} NOT NULL DEFAULT 0,outputTokens ${INT} NOT NULL DEFAULT 0,turns ${INT} NOT NULL DEFAULT 0,toolCalls ${INT} NOT NULL DEFAULT 0,error ${TXT},createdAt ${MS} NOT NULL,finishedAt ${MS}`);
    await table("messages",
      `seq ${SEQ},id ${KEY} NOT NULL UNIQUE,workspaceId ${KEY} NOT NULL,sessionId ${KEY} NOT NULL,runId ${KEY} NOT NULL,role ${KEY} NOT NULL,content ${BIG} NOT NULL,data ${BIG} NOT NULL,createdAt ${MS} NOT NULL`);
    await table("events",
      `id ${SEQ},workspaceId ${KEY} NOT NULL,runId ${KEY} NOT NULL,type ${KEY} NOT NULL,data ${BIG} NOT NULL,createdAt ${MS} NOT NULL`);
    await table("actions",
      `id ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL,runId ${KEY} NOT NULL,toolCallId ${KEY} NOT NULL,name ${TXT} NOT NULL,args ${BIG} NOT NULL,status ${KEY} NOT NULL,result ${BIG},createdAt ${MS} NOT NULL,updatedAt ${MS} NOT NULL,decidedBy ${TXT},reason ${TXT}`);
    await table("api_keys",
      `id ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,userId ${KEY} NOT NULL REFERENCES users(id) ON DELETE CASCADE,name ${TXT} NOT NULL,hash ${KEY} NOT NULL UNIQUE,role ${KEY} NOT NULL,agentIds ${TXT} NOT NULL DEFAULT '[]',createdAt ${MS} NOT NULL,lastUsedAt ${MS},expiresAt ${MS},revokedAt ${MS}`);
    await table("oauth_states",
      `state ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL,resourceId ${KEY} NOT NULL,userId ${KEY} NOT NULL,expiresAt ${MS} NOT NULL`);
    await table("audit",
      `seq ${SEQ},id ${KEY} NOT NULL UNIQUE,workspaceId ${KEY} NOT NULL,userId ${KEY} NOT NULL,action ${KEY} NOT NULL,target ${KEY} NOT NULL,detail ${TXT} NOT NULL DEFAULT '{}',createdAt ${MS} NOT NULL`);
    await table("resource_versions",
      `id ${KEY} PRIMARY KEY,resourceId ${KEY} NOT NULL,workspaceId ${KEY} NOT NULL,version ${INT} NOT NULL,name ${TXT} NOT NULL,data ${BIG} NOT NULL,createdAt ${MS} NOT NULL,createdBy ${KEY} NOT NULL`);
    await table("idempotency",
      `\`key\` ${KEY} PRIMARY KEY,workspaceId ${KEY} NOT NULL,runId ${KEY} NOT NULL,sessionId ${KEY} NOT NULL,createdAt ${MS} NOT NULL`
        .replaceAll("`", d === "postgres" ? '"' : "`"));

    await index("idx_resources_workspace_kind", "resources(workspaceId,kind)");
    await index("idx_sessions_workspace", "sessions(workspaceId,updatedAt)");
    await index("idx_runs_workspace", "runs(workspaceId,createdAt)");
    await index("idx_messages_session", "messages(sessionId,createdAt)");
    await index("idx_events_run", "events(runId,id)");
    await index("idx_actions_run", "actions(runId)");
    await index("idx_api_keys_workspace", "api_keys(workspaceId)");
    await index("idx_audit_workspace", "audit(workspaceId,seq)");
    await index("idx_resource_versions", "resource_versions(resourceId,version)");
    await index("idx_auth_sessions_user", "auth_sessions(userId)");
  }

  public async down(): Promise<void> {
    // 基线不提供回滚：它可能作用在有真实数据的存量库上，drop 掉就没了。
    throw new Error("基线迁移不支持回滚，请从备份恢复");
  }
}
```

> **存量 sqlite 的 `messages` / `audit` 此时还是旧结构**（TEXT 主键、无 `seq`）。基线只负责「缺表才建」，不改已有表。存量表的 `seq` 改造在 Task 11，与实体定义的对齐在那之前会有一段不一致——所以 Task 11 之前**不要**用存量库跑 `messages` / `audit` 相关的读写。

- [ ] **Step 4: 跑测试确认通过**

```bash
npx tsx --test tests/db-migration-baseline.test.ts
npx tsx --test tests/db-data-source.test.ts   # Task 4 遗留的失败在此转绿
```
Expected: 两个文件全绿

- [ ] **Step 5: 三方言冒烟**

```bash
npx tsx --test tests/db-data-source.test.ts   # 默认 sqlite，不需要 DB_SMOKE
DB_SMOKE=1 DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/studio" npx tsx --test tests/db-data-source.test.ts
DB_SMOKE=1 DATABASE_URL="mysql://root:studio@127.0.0.1:3307/studio" npx tsx --test tests/db-data-source.test.ts
```
Expected: 三者均绿。**若 mysql 报索引或列长度错误，回 Task 3 修 `length`，不要在 migration 里打补丁绕过。**

> `DB_SMOKE=1` 是显式确认：本文件对外部传入的 `DATABASE_URL` 会执行
> `dropSchema`，仅凭 `DATABASE_URL` 存在就清库是个坑——本地 shell 里若导出过
> `DATABASE_URL`（哪怕指向别的项目），裸跑 `npm test` 就会在不知情的情况下
> 清空那个库。缺这个 flag 时文件直接拒绝执行，不会静默清库或半途失败。

- [ ] **Step 6: 提交**

```bash
git commit -F- -- server/db/migrations/1758000000000-Baseline.ts tests/db-migration-baseline.test.ts <<'EOF'
feat(db): 基线 migration，新库建全表、存量 sqlite 原样保留

逐表判断存在性而非 synchronize——后者会对 2.2MB 存量库做破坏性重建。
down() 主动抛错：基线可能作用在有真实数据的库上，不提供回滚。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 6: `store.ts` 的资源与鉴权族改造

> **本任务起进入既有代码。开工前确认 harness 第 3 期（Task 16/17）已完成，并 `git status --short` 确认左列无 `M `（他人正卡在 add 与 commit 之间）。**

**Files:**
- Modify: `server/store.ts:22-26`（`db` 导出）、`:131-141`（`transaction`）、`:150-317`（鉴权与资源族）
- Test: `tests/store-resources.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `initDb` / `repo` / `tx`、Task 3 的实体
- Produces: 以下导出改为 async，参数与中文错误文案不变：
  - `authorize(userId, workspaceId): Promise<Context>`
  - `resource(ctx, rid, kind?): Promise<Resource>`
  - `resources(ctx, kind?): Promise<Resource[]>`
  - `resourceSecret(ctx, rid): Promise<string>`
  - `addResource(ctx, kind, name, data, secret?): Promise<Resource>`
  - `archiveResource(ctx, r): Promise<number>`
  - `resourceVersions(ctx, rid): Promise<Array<{...}>>`
  - `rollbackResource(ctx, rid, version): Promise<Resource>`
  - `updateResource(ctx, rid, name, data, secret?): Promise<Resource>`
  - `ownSession(ctx, sid): Promise<SessionRow>`
  - `ownRun(ctx, rid): Promise<RunRow>`
  - `workspaces(userId): Promise<Workspace[]>`
  - `validateResource(ctx, kind, input): Promise<any>`（内部调用 `resource()` 校验引用）
  - `transaction<T>(fn: () => Promise<T>): Promise<T>` — 转调 Task 4 的 `tx`
  - **移除 `export const db`**，改为从 `server/db/data-source.ts` 取 `repo` / `tx`
  - 保持同步不变：`id` / `now` / `sha` / `encrypt` / `decrypt` / `hashPassword` / `checkPassword` / `ApiError` / `fail` / `parse` / `unpack` / `requireEdit` / `requireOwner` / `requireAgentScope` 及全部 zod schema

- [ ] **Step 1: 写失败的测试**

```ts
// tests/store-resources.test.ts
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-store-"));
delete process.env.DATABASE_URL;

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前，理由同 Global Constraints 的 ESM 那条。
await initDb();
const { Workspaces, Memberships } = await import("../server/db/entities.ts");
const store = await import("../server/store.ts");

before(async () => {
  await repo(Workspaces).insert({
    id: "ws1", name: "W", createdAt: store.now(), settings: "{}", secret: null,
  });
  await repo(Memberships).insert({ workspaceId: "ws1", userId: "u1", role: "owner" });
});
after(async () => { await closeDb(); });

const ctx = { workspaceId: "ws1", userId: "u1", role: "owner" as const };

test("authorize 返回成员角色", async () => {
  assert.equal((await store.authorize("u1", "ws1")).role, "owner");
});

test("authorize 对非成员抛 403，文案保持中文", async () => {
  await assert.rejects(store.authorize("u_none", "ws1"), (e: any) => {
    assert.equal(e.status, 403);
    assert.equal(e.message, "你无权访问这个工作空间");
    return true;
  });
});

test("addResource 落库后能读回，data 已解析为对象", async () => {
  const r = await store.addResource(ctx, "tool" as any, "T", { description: "d", type: "builtin" });
  const back = await store.resource(ctx, r.id);
  assert.equal(back.name, "T");
  assert.equal(back.data.description, "d");
});

test("资源不属于当前工作空间时抛 404", async () => {
  const r = await store.addResource(ctx, "tool" as any, "T2", {});
  await assert.rejects(
    store.resource({ ...ctx, workspaceId: "ws_other" }, r.id),
    (e: any) => e.status === 404,
  );
});

test("密钥加密落库，resourceSecret 能原样取回且 hasSecret 为真", async () => {
  const r = await store.addResource(ctx, "provider" as any, "P", {}, "sk-secret");
  assert.equal(r.hasSecret, true);
  assert.equal((r as any).secret, undefined, "密钥不得随资源返回");
  assert.equal(await store.resourceSecret(ctx, r.id), "sk-secret");
});

test("updateResource 归档旧版本，可回滚", async () => {
  const r = await store.addResource(ctx, "tool" as any, "V", { description: "v1", type: "builtin" });
  await store.updateResource(ctx, r.id, "V", { description: "v2", type: "builtin" });
  const versions = await store.resourceVersions(ctx, r.id);
  assert.ok(versions.length >= 1);
  assert.equal(versions[0].data.description, "v1");
});

test("transaction 抛错时整体回滚", async () => {
  await assert.rejects(
    store.transaction(async () => {
      await store.addResource(ctx, "tool" as any, "ROLLBACK_ME", {});
      throw new Error("boom");
    }),
    /boom/,
  );
  const all = await store.resources(ctx, "tool" as any);
  assert.equal(all.filter((x) => x.name === "ROLLBACK_ME").length, 0);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/store-resources.test.ts`
Expected: FAIL —— 当前 `store.ts` 是同步的，`await store.authorize(...)` 虽能通过（await 非 Promise 值合法），但 `initDb` 与实体表结构尚未接上，`addResource` 会因缺 `seq` 等问题失败。确认失败原因，不要跳过。

- [ ] **Step 3: 改造实现**

逐个函数把 `db.prepare(...).get/all/run(...)` 换成 Repository 调用。示例（完整改造对照原文件逐个函数进行）：

```ts
// server/store.ts —— 顶部改动
import { repo, tx, initDb } from "./db/data-source.ts";
import { Resources, Memberships, Sessions, Runs, Workspaces as WorkspacesTable,
  ResourceVersions } from "./db/entities.ts";
// 删掉：import { DatabaseSync } from "node:sqlite";
// 删掉：export const db = new DatabaseSync(...) 及其后的 db.exec 建表、addColumn 段
export { initDb };

export function transaction<T>(fn: () => Promise<T>): Promise<T> {
  // 保留原函数名与调用形态，内部转调 TypeORM 事务。注意：与同步版不同，块内
  // 每个 await 都是调度点，check-then-act 必须另行加固（spec §6.3）。
  return tx(async () => fn());
}

export async function authorize(userId: string, workspaceId: string): Promise<Context> {
  const row = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!row) fail(403, "你无权访问这个工作空间");
  return { workspaceId, userId, role: row.role as Context["role"] };
}

export async function resource(ctx: Context, rid: string, kind?: Kind): Promise<Resource> {
  const row = await repo(Resources).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!row || (kind && row.kind !== kind)) fail(404, "找不到资源或资源不属于当前工作空间");
  return unpack(row);
}

export async function resources(ctx: Context, kind?: Kind): Promise<Resource[]> {
  const rows = await repo(Resources).find({
    where: kind ? { workspaceId: ctx.workspaceId, kind } : { workspaceId: ctx.workspaceId },
    order: { updatedAt: "DESC" },
  });
  return rows.map(unpack);
}

export async function addResource(
  ctx: Context, kind: Kind, name: string, data: any, secret = "",
): Promise<Resource> {
  const rid = id(kind), t = now();
  await repo(Resources).insert({
    id: rid, workspaceId: ctx.workspaceId, kind, name,
    data: JSON.stringify(data), secret: secret ? encrypt(secret) : null,
    createdAt: t, updatedAt: t,
  });
  return resource(ctx, rid);
}

export async function ownSession(ctx: Context, sid: string) {
  const s = await repo(Sessions).findOneBy({ id: sid, workspaceId: ctx.workspaceId });
  if (!s) fail(404, "会话不存在");
  return s;
}

export async function ownRun(ctx: Context, rid: string) {
  const r = await repo(Runs).findOneBy({ id: rid, workspaceId: ctx.workspaceId });
  if (!r) fail(404, "运行不存在");
  return r;
}

export async function workspaces(userId: string): Promise<Workspace[]> {
  return (await repo(Memberships)
    .createQueryBuilder("m")
    .innerJoin("workspaces", "w", "w.id = m.workspaceId")
    .select(["w.id AS id", "w.name AS name", "m.role AS role"])
    .where("m.userId = :userId", { userId })
    .orderBy("w.createdAt", "ASC")
    .getRawMany()) as Workspace[];
}
```

`archiveResource` / `resourceVersions` / `rollbackResource` / `updateResource` / `validateResource` 同样逐个改 async，SQL 语义照搬原文，**中文错误文案一字不改**。

> **`bigint` 列的读回类型**：TypeORM 把 `bigint` 映射成 **string** 而非 number。所有读到的 `createdAt` / `updatedAt` / `expiresAt` 等必须 `Number(...)` 转回，否则 `shared/types.ts` 的 `number` 契约会被破坏，前端时间显示会出错。在 `unpack()` 与各 `unpackKey()` 里统一转换，**不要散落到调用方**。

- [ ] **Step 4: 跑测试确认通过**

```bash
npx tsx --test tests/store-resources.test.ts
npx tsx --test tests/db-config.test.ts tests/db-entities.test.ts tests/db-data-source.test.ts tests/db-migration-baseline.test.ts
```
Expected: 全绿

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/store.ts tests/store-resources.test.ts <<'EOF'
refactor(store): 资源与鉴权族换 TypeORM Repository 并异步化

导出名、参数、中文错误文案全部不变，只把返回值改成 Promise。移除
module 级 db 导出与建表副作用，改为显式 initDb()。

bigint 列 TypeORM 读回是 string，在 unpack 层统一 Number() 转换，
不散落到调用方——shared/types.ts 全是 number。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 7: `store.ts` 的 API Key 与审计族改造

**Files:**
- Modify: `server/store.ts:461-568`
- Test: `tests/store-apikeys-audit.test.ts`

**Interfaces:**
- Consumes: Task 6 的 `repo` 引入与 `Context`
- Produces:
  - `createApiKey(ctx, name, role, agentIds, expiresAt): Promise<{ key: string; record: ApiKeyRecord }>`
  - `apiKey(ctx, rid): Promise<ApiKeyRecord>`
  - `apiKeys(ctx): Promise<ApiKeyRecord[]>`
  - `revokeApiKey(ctx, rid): Promise<{ ok: true }>`
  - `contextForApiKey(token): Promise<Context | null>`
  - `audit(ctx, action, target, detail?): Promise<void>` — **仍然永不抛错**
  - `auditEntries(ctx, limit?, before?): Promise<{ entries: Array<...> }>` — 游标由 `rowid` 换成 `seq`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/store-apikeys-audit.test.ts
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-keys-"));
delete process.env.DATABASE_URL;

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
// initDb() 必须在解构实体之前，理由同 Global Constraints 的 ESM 那条。
await initDb();
const { Workspaces, Memberships, Users } = await import("../server/db/entities.ts");
const store = await import("../server/store.ts");

const ctx = { workspaceId: "ws1", userId: "u1", role: "owner" as const };
before(async () => {
  await repo(Users).insert({ id: "u1", email: "a@b.c", name: "n", password: "p", createdAt: store.now() });
  await repo(Workspaces).insert({ id: "ws1", name: "W", createdAt: store.now(), settings: "{}", secret: null });
  await repo(Memberships).insert({ workspaceId: "ws1", userId: "u1", role: "owner" });
});
after(async () => { await closeDb(); });

test("创建的 Key 明文只返回一次，落库的是 sha 哈希", async () => {
  const { key, record } = await store.createApiKey(ctx, "k1", "editor", [], null);
  assert.ok(key.startsWith("pi_"));
  assert.equal(record.name, "k1");
  const ctx2 = await store.contextForApiKey(key);
  assert.equal(ctx2?.workspaceId, "ws1");
  assert.equal(ctx2?.role, "editor");
});

test("撤销后的 Key 不再解析出上下文", async () => {
  const { key, record } = await store.createApiKey(ctx, "k2", "viewer", [], null);
  await store.revokeApiKey(ctx, record.id);
  assert.equal(await store.contextForApiKey(key), null);
});

test("过期的 Key 不再解析出上下文", async () => {
  const { key } = await store.createApiKey(ctx, "k3", "viewer", [], Date.now() - 1000);
  assert.equal(await store.contextForApiKey(key), null);
});

test("API Key 不能授予 owner 权限", async () => {
  await assert.rejects(store.createApiKey(ctx, "k4", "owner" as any, [], null), (e: any) => {
    assert.equal(e.status, 400);
    assert.equal(e.message, "API Key 不能授予所有者权限");
    return true;
  });
});

test("audit 写入失败时绝不抛错", async () => {
  // target 超长会触发约束错误，audit 必须吞掉
  await store.audit(ctx, "x".repeat(300), "y".repeat(300), { a: 1 });
  assert.ok(true, "audit 不应抛出");
});

test("auditEntries 用 seq 做游标，翻页不重不漏", async () => {
  for (let i = 0; i < 5; i++) await store.audit(ctx, `act${i}`, `t${i}`);
  const p1 = await store.auditEntries(ctx, 2, 0);
  assert.equal(p1.entries.length, 2);
  const cursor = (p1.entries.at(-1) as any).seq;
  const p2 = await store.auditEntries(ctx, 2, Number(cursor));
  assert.equal(p2.entries.length, 2);
  const ids = new Set([...p1.entries, ...p2.entries].map((e: any) => e.id));
  assert.equal(ids.size, 4, "两页之间不得有重复条目");
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/store-apikeys-audit.test.ts`
Expected: FAIL

- [ ] **Step 3: 改造实现**

```ts
// server/store.ts —— 审计族要点
export async function audit(
  ctx: Context, action: string, target: string, detail: Record<string, any> = {},
): Promise<void> {
  // 与改造前一致：审计失败绝不打断请求。异步化后要捕获的是 rejected Promise，
  // 所以必须 await 在 try 内，不能漏掉 await——否则 rejection 会逃逸成
  // unhandledRejection 并可能终止进程。
  try {
    await repo(Audit).insert({
      id: id("aud"),
      workspaceId: ctx.workspaceId,
      userId: ctx.userId || `api-key:${ctx.apiKeyId || "unknown"}`,
      action, target, detail: JSON.stringify(detail), createdAt: now(),
    } as any);
  } catch {}
}

export async function auditEntries(ctx: Context, limit = 100, before = 0) {
  requireOwner(ctx);
  // 游标从 sqlite 专有的 rowid 换成 seq（spec §5.2）
  const qb = repo(Audit).createQueryBuilder("a")
    .where("a.workspaceId = :ws", { ws: ctx.workspaceId })
    .orderBy("a.seq", "DESC")
    .limit(limit);
  if (before) qb.andWhere("a.seq < :before", { before });
  const rows = await qb.getMany();
  return {
    entries: rows.map((r) => ({
      ...r, seq: Number(r.seq), createdAt: Number(r.createdAt), detail: JSON.parse(r.detail),
    })),
  };
}
```

`createApiKey` / `apiKey` / `apiKeys` / `revokeApiKey` / `contextForApiKey` 逐个改 async，`unpackKey` 里对 `createdAt` / `lastUsedAt` / `expiresAt` / `revokedAt` 做 `Number()` 转换（`null` 保持 `null`）。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/store-apikeys-audit.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/store.ts tests/store-apikeys-audit.test.ts <<'EOF'
refactor(store): API Key 与审计族异步化，审计游标从 rowid 换成 seq

audit() 的"永不抛错"契约在异步化后需要 await 在 try 内才成立——漏掉
await 会让 rejection 逃逸成 unhandledRejection，已在实现与注释中点明。

auditEntries 的分页游标原本是 sqlite 专有的 rowid，换成 seq 列，并加
测试断言两页之间不重不漏。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 8: 调用方加 `await` 并移除裸 SQL

**Files:**
- Modify: `server/auth.ts`（7 处）、`server/oauth.ts`（5 处）、`server/seed.ts`（2 处）、`server/index.ts`（3 处）、`server/skills.ts`（1 处）、`server/studio/approval.ts`（8 处）、`server/studio/wiring.ts`（3 处）、`server/studio/tools.ts`（3 处）、`server/studio/sessions.ts`（2 处）、`server/api.ts`（15 处）、`server/runtime.ts`（18 处）
- Create: `docs/superpowers/plans/2026-09-23-await-audit.md`（§6.1 的人工核对清单）

**Interfaces:**
- Consumes: Task 6 / Task 7 的全部 async 导出
- Produces: 无新接口，只是调用方适配

- [ ] **Step 1: 生成待核对清单**

`tsc` 抓得到绝大多数漏 `await`（后续属性访问会类型报错），但**抓不到纯 truthy 检查**——`if (!s)` 对 Promise 永远为 false（spec §6.1）。先把这类位置全部列出来：

```bash
cd /Users/nathan/Downloads/pi-agent-studio-local
{
  echo "# 漏 await 的 truthy 检查核对清单"
  echo
  echo "tsc 抓不到这些：Promise 恒为 truthy，\`if (!x)\` 永不触发。逐条人工确认。"
  echo
  grep -rnE "if \(!?(await )?[a-zA-Z_]+\(" --include="*.ts" server \
    | grep -E "resource|ownSession|ownRun|authorize|apiKey|contextForApiKey|workspaces" \
    | sed 's/^/- [ ] /'
} > docs/superpowers/plans/2026-09-23-await-audit.md
wc -l docs/superpowers/plans/2026-09-23-await-audit.md
```

- [ ] **Step 2: 按依赖顺序逐文件加 `await`**

顺序：`auth.ts` → `oauth.ts` → `seed.ts` → `index.ts` → `skills.ts` → `studio/sessions.ts` → `studio/tools.ts` → `studio/approval.ts` → `studio/wiring.ts` → `api.ts` → `runtime.ts`。

每个文件的做法一致：
1. 把 `db.prepare(...).get/all/run(...)` 换成对应实体的 Repository 调用；
2. 调用 `store.ts` 的 async 导出处补 `await`；
3. 包含这些调用的函数本身加 `async`，其调用者再加 `await`，一路上推；
4. 改完立刻 `npx tsc --noEmit`，**这一文件的报错清零再动下一个**。

`server/index.ts:42` 的启动清理要在 `initDb()` 之后：

```ts
await initDb();
await repo(Sessions).update({ activeRun: Not(IsNull()) }, { activeRun: null });
```

- [ ] **Step 3: 处理三处方言专有 SQL**

`server/oauth.ts:47` 的 `INSERT OR REPLACE`：

```ts
await repo(OAuthStates).upsert(
  { state, workspaceId: entry.workspaceId, resourceId: entry.resourceId,
    userId: entry.userId, expiresAt: now() + ttl },
  ["state"],
);
```

`server/api.ts:934` 的 `INSERT OR IGNORE`：

```ts
// 幂等键来自外部请求头，长度不可控。超过 255 一律拒绝，不截断——截断会把两个
// 不同的键折叠成同一个，使幂等保证失效（spec §4.2）。
if (idempotencyKey && idempotencyKey.length > 255)
  fail(400, "Idempotency-Key 长度不能超过 255 个字符");
if (idempotencyKey)
  await repo(Idempotency).createQueryBuilder().insert()
    .values({ key: idempotencyKey, workspaceId: ctx.workspaceId,
      runId: startedRunId, sessionId: session.id, createdAt: Date.now() })
    .orIgnore().execute();
```

`server/api.ts:562` 的 `json_extract` —— 下沉到应用层（spec §5.1）：

```ts
// json_extract 是 sqlite 专有，三方言语法完全不同。memory 资源在单个工作空间内
// 数量级很小，改为查出后在 JS 里过滤，零方言依赖。
const memories = await repo(Resources).find({
  where: { workspaceId: ctx.workspaceId, kind: "memory" },
  select: { id: true, data: true },
});
const doomed = memories
  .filter((m) => { try { return JSON.parse(m.data).agentId === r.id; } catch { return false; } })
  .map((m) => m.id);
if (doomed.length) await repo(Resources).delete({ id: In(doomed) });
```

- [ ] **Step 4: 逐条核对 truthy 清单**

打开 `docs/superpowers/plans/2026-09-23-await-audit.md`，逐条确认该处的 `await` 确实加上了，勾掉 checkbox。**这一步不能靠编译器，必须人工看每一行。**

- [ ] **Step 5: 全量类型检查与测试**

```bash
npm run check          # tsc --noEmit，必须零错误
npm test               # sqlite 下全量
```
Expected: `npm run check` 零错误；`npm test` 全绿（若测试夹具尚未改造会失败，那部分留给 Task 12，此时至少要确认失败原因全部来自夹具而非业务代码）

- [ ] **Step 6: 提交**

```bash
git add docs/superpowers/plans/2026-09-23-await-audit.md
git commit -F- -- server/auth.ts server/oauth.ts server/seed.ts server/index.ts server/skills.ts server/studio/sessions.ts server/studio/tools.ts server/studio/approval.ts server/studio/wiring.ts server/api.ts server/runtime.ts docs/superpowers/plans/2026-09-23-await-audit.md <<'EOF'
refactor(server): 调用方异步化，收口三处方言专有 SQL

按依赖顺序逐文件加 await（auth → oauth → seed → index → skills →
studio/* → api → runtime），每个文件 tsc 清零再动下一个。

三处方言专有 SQL 的处理：
- INSERT OR REPLACE → Repository.upsert()
- INSERT OR IGNORE  → QueryBuilder.orIgnore()，并对超过 255 的
  Idempotency-Key 返回 400 拒绝（截断会折叠不同的键，使幂等失效）
- json_extract      → 下沉到应用层用 JS 过滤，零方言依赖

附 docs/superpowers/plans/2026-09-23-await-audit.md：tsc 抓不到的
truthy 检查清单，逐条人工核对过。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 9: check-then-act 加固

spec §6.3：`auth.ts:128` 与 `api.ts:388` 现在靠「`BEGIN IMMEDIATE` 抢写锁 + 同步执行时事件循环整个被阻塞」两层保护，异步化后第二层消失，而 `BEGIN IMMEDIATE` 在 pg/mysql 无等价物。

**Files:**
- Modify: `server/auth.ts:128-145`、`server/api.ts:388-405`
- Test: `tests/concurrent-register.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `isUniqueViolation`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/concurrent-register.test.ts
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-concur-"));
process.env.ALLOW_SIGNUP = "true";
delete process.env.DATABASE_URL;

const { initDb, closeDb } = await import("../server/db/data-source.ts");
const auth = await import("../server/auth.ts");
before(async () => { await initDb(); });
after(async () => { await closeDb(); });

test("同一邮箱并发注册：恰好一个成功，另一个是 409 而非 500", async () => {
  const body = { email: "race@x.com", name: "R", password: "pw12345678" };
  const results = await Promise.allSettled([
    auth.register(body as any, false),
    auth.register(body as any, false),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const bad = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.equal(ok.length, 1, `应恰好一个成功，实际 ${ok.length}`);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.status, 409, "必须是 409，不能是约束冲突导致的 500");
  assert.equal(bad[0].reason.message, "此邮箱已注册");
});
```

> `auth.register` 的实际导出名与签名以 `server/auth.ts` 为准，若不同则按实际调整测试调用，但**断言内容不变**。

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/concurrent-register.test.ts`
Expected: FAIL —— 两个都成功（竞态），或失败的那个是 500 而非 409

- [ ] **Step 3: 改造实现**

原则（借用 harness 迁移线的概括）：**让数据库的约束做裁决，应用层只负责把错误翻译回业务语义**，比应用层自己抢锁更稳。不用 `SELECT ... FOR UPDATE`——sqlite 不支持，会重新引入方言分支。

```ts
// server/auth.ts
import { isUniqueViolation } from "./db/data-source.ts";

export async function register(data: RegisterInput, isSetup: boolean) {
  return transaction(async () => {
    const count = await repo(Users).count();
    if (isSetup && count > 0) fail(409, "初始账户已经创建");
    if (!isSetup && process.env.ALLOW_SIGNUP !== "true")
      fail(403, "开放注册未启用，请由工作空间所有者添加成员");
    const uid = id("usr");
    try {
      // 不再先 SELECT 再判断：并发下两个事务会同时读到"邮箱不存在"。改为直接
      // INSERT，让 users.email 的 UNIQUE 约束裁决，冲突时翻译回原有的 409。
      await repo(Users).insert({
        id: uid, email: data.email, name: data.name,
        password: hashPassword(data.password), createdAt: now(),
      });
    } catch (e) {
      if (isUniqueViolation(e)) fail(409, "此邮箱已注册");
      throw e;
    }
    // …后续建工作空间等逻辑不变
  });
}
```

`server/api.ts:388` 的添加成员同理：去掉先 `SELECT id FROM users WHERE email=?` 的判断，直接 INSERT 并捕获唯一键冲突；已存在时按原逻辑复用该用户 id（此处的语义是「存在则复用」，所以冲突分支要回查一次拿到既有 id，而非报错）。

- [ ] **Step 4: 跑测试确认通过**

```bash
npx tsx --test tests/concurrent-register.test.ts
DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/studio" npx tsx --test tests/concurrent-register.test.ts
DATABASE_URL="mysql://root:studio@127.0.0.1:3307/studio" npx tsx --test tests/concurrent-register.test.ts
```
Expected: 三方言均 PASS

- [ ] **Step 5: 提交**

```bash
git commit -F- -- server/auth.ts server/api.ts tests/concurrent-register.test.ts <<'EOF'
fix(auth): check-then-act 改为依赖唯一约束，并发注册回到 409 而非 500

异步化后 transaction() 失去"事件循环阻塞"这层隐形保护，而 BEGIN
IMMEDIATE 在 pg/mysql 无等价物。先 SELECT 再 INSERT 的写法在并发下两个
事务都会读到"邮箱不存在"，UNIQUE 约束兜住数据但错误退化成 500。

改为直接 INSERT、捕获唯一键冲突翻译回 409——让数据库的约束做裁决，应用
层只负责把错误翻译回业务语义。不用 SELECT FOR UPDATE（sqlite 不支持，
会重新引入方言分支）。三方言均有并发测试覆盖。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 10: 并发上限的槽位预留

spec §6.3 第三类。`studio/wiring.ts:363` 与 `studio/tools.ts:876` 的全局并发上限是
**纯内存聚合判断**（`totalRunCount() = liveRuns.size + harnessRuns.size`），数据库约束
表达不了「同一时刻至多 12 个在途运行」这种跨行条件，所以 Task 9 的「让约束做裁决」
这条路在这里走不通。

它现在安全，靠的是从检查到登记之间**一个 `await` 都没有**：

| 行 | 内容 | 本计划改动后 |
|---|---|---|
| 355–362 | `ownSession` / `resource` / `resourceSecret` | Task 6 改成 async → 出现 await |
| 363 | `totalRunCount() >= MAX_CONCURRENT_RUNS` 检查 | 不变 |
| 367–385 | `transaction(() => { … })` | Task 6 改成 async → **出现 await** |
| 387 | `harnessRuns.set(runId, driving)` 登记槽位 | 不变 |

第 367 行变成让出点后，两个并发请求可以都在 `totalRunCount() === 11` 时通过检查，
双双登记，实际跑出 13 个运行。**没有任何约束会报错**，只是上限静默失效。

**Files:**
- Modify: `server/studio/wiring.ts:363-387`、`server/studio/tools.ts:876-...`
- Test: `tests/concurrency-limit.test.ts`

**Interfaces:**
- Consumes: `totalRunCount` / `MAX_CONCURRENT_RUNS` / `harnessRuns`（`server/studio/concurrency.ts`，不改其导出）
- Produces: 无新导出；`harnessRuns` 的值类型放宽为 `Promise<void> | "reserved"`，占位期间为字符串常量

- [ ] **Step 1: 写失败的测试**

```ts
// tests/concurrency-limit.test.ts
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("concurrency");
const { harnessRuns, totalRunCount, MAX_CONCURRENT_RUNS } =
  await import("../server/studio/concurrency.ts");
const { runWithHarness } = await import("../server/studio/wiring.ts");

let ctx: any;
before(async () => { ({ ctx } = await seedWorkspace()); });
after(async () => { harnessRuns.clear(); await teardownTestDb(); });

test("并发发起时不会突破 MAX_CONCURRENT_RUNS", async () => {
  // 占满 11 个槽位，留最后一个
  for (let i = 0; i < MAX_CONCURRENT_RUNS - 1; i++)
    harnessRuns.set(`filler_${i}`, new Promise<void>(() => {}));
  assert.equal(totalRunCount(), MAX_CONCURRENT_RUNS - 1);

  // 两个请求同时抢最后一个槽位：必须恰好一个成功、一个 429
  const results = await Promise.allSettled([
    runWithHarness(ctx, "agent_x", "sess_a", "hi"),
    runWithHarness(ctx, "agent_x", "sess_b", "hi"),
  ]);
  const over = totalRunCount();
  assert.ok(
    over <= MAX_CONCURRENT_RUNS,
    `并发上限被突破：totalRunCount()=${over} > ${MAX_CONCURRENT_RUNS}`,
  );
  const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.ok(rejected.some((r) => r.reason?.status === 429), "应有一个请求收到 429");
});
```

> 测试里 `agent_x` / `sess_a` 需先用 `seedWorkspace` 之外的夹具建出来；若 `runWithHarness`
> 在并发检查之前就因资源不存在而抛错，测试就验不到目标行为。实现时先确认这两个请求
> 确实走到了第 363 行的检查（可临时加日志确认，提交前删掉）。

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/concurrency-limit.test.ts`
Expected: FAIL，`totalRunCount()` 变成 13 —— 两个请求都通过了检查

- [ ] **Step 3: 实现槽位预留**

```ts
// server/studio/wiring.ts
// 检查与预留必须在同一个同步区间内完成：中间任何一个 await 都会让第二个并发请求
// 在槽位已被占用的情况下仍然读到旧的 totalRunCount（spec §6.3 第三类）。
// 改造前这段天然原子（transaction 是同步的），异步化后必须显式预留。
if (totalRunCount() >= MAX_CONCURRENT_RUNS)
  fail(429, "当前运行数量已达上限，请稍后重试");

const runId = id("run");
harnessRuns.set(runId, "reserved");   // ← 与上面的检查同一个 tick，中间不得有 await

try {
  await transaction(async () => {
    const changed = await repo(Sessions)
      .createQueryBuilder().update()
      .set({ activeRun: runId, updatedAt: now() })
      .where("id = :sid AND workspaceId = :ws AND activeRun IS NULL",
        { sid: sessionId, ws: ctx.workspaceId })
      .execute();
    // 单条条件更新的原子性来自语句本身，与事件循环无关，三方言一致（spec §6.3 第一类）
    if (!changed.affected) fail(409, "这个会话正在运行，请等待完成或停止当前任务");
    await repo(Runs).insert({
      id: runId, workspaceId: ctx.workspaceId, sessionId, status: "running",
      mode: cfg.providerId === "demo" ? "demo" : "live",
      snapshot: JSON.stringify(agent), createdAt: now(),
    } as any);
  });
} catch (e) {
  harnessRuns.delete(runId);   // 预留必须在每条失败路径上释放，否则槽位泄漏
  throw e;
}

const driving = driveStudioRun(ctx, runId, sessionId, agent, input)
  .finally(() => { harnessRuns.delete(runId); });
harnessRuns.set(runId, driving);   // 用真正的 Promise 替换占位
```

`server/studio/concurrency.ts` 的 `harnessRuns` 值类型放宽：

```ts
/** runId -> 该次运行的后台驱动 Promise。"reserved" 是并发槽位的同步占位：
 * 检查通过后立刻写入，此时驱动 Promise 尚未创建（spec §6.3 第三类）。
 * whenRunSettles 等消费者必须跳过 "reserved" 条目。 */
export const harnessRuns = new Map<string, Promise<void> | "reserved">();
```

`server/studio/tools.ts:876` 的 `call_agent` 子运行同样处理：检查后立即预留，失败路径释放。

- [ ] **Step 4: 核对 `harnessRuns` 的所有消费者**

放宽值类型后，凡是把取出的值当 Promise 用的地方都要跳过 `"reserved"`：

```bash
grep -rn "harnessRuns" --include="*.ts" server tests
```

已知消费者与各自的处理（由 harness 迁移线提供，实现时仍需 grep 复核有无新增）：

| 消费者 | 位置 | 处理 |
|---|---|---|
| `whenRunSettles(runId)` | `studio/wiring.ts` | `await` 取出值，`tsc` 能抓到类型变化。`"reserved"` 需等待到被替换，或直接视为未落定 |
| `totalRunCount()` | `studio/concurrency.ts:28` | 只数 `size` 不取值，**不受影响**；但必须确认它把 `"reserved"` 也计入——这正是占位的目的 |
| `cancelStudioRun` / `steerStudioRun` | `studio/wiring.ts` | 只判存在性（按 `liveRuns.has` 分发新旧运行时），不取值 |
| `abortRunCascade` | `studio/concurrency.ts` | **重点核查**：遍历取 lane，是最可能漏掉 `"reserved"` 的地方 |
| `call_agent` 子运行 | `studio/tools.ts` | 自己登记/释放，见下方警告 |

> **`call_agent` 的占位泄漏风险（必须覆盖）**：子运行的释放写在 `finally` 里，而那个
> `finally` **只有子运行自己的 `drive()` 落定后才会跑**。父运行终止时不会让它落定——
> 这正是 `abortRunCascade` 存在的原因（见 `studio/concurrency.ts` 顶部注释关于"孤儿子
> 运行导致槽位泄漏"的那段）。改成占位形态后，**`"reserved"` 状态下被父运行连带中止的
> 路径要一并释放**，否则会留下永远不被替换也不被删除的占位条目，槽位永久泄漏，表现
> 是反复触发后全新的合法运行开始收到 429。
>
> 对应测试：在 `tests/concurrency-limit.test.ts` 里补一条——子运行处于 `"reserved"`
> 状态时中止父运行，断言 `totalRunCount()` 回落到中止前的值。

`tsc` 会抓到大部分（`Promise<void> | "reserved"` 不能直接 await 成 void），但**用 `.then()` 或传给 `Promise.race` 的地方可能漏过**，这几处必须人工看。

- [ ] **Step 5: 跑测试确认通过**

```bash
npx tsx --test tests/concurrency-limit.test.ts
npm run check
```
Expected: PASS；`tsc` 零错误

- [ ] **Step 6: 提交**

```bash
git commit -F- -- server/studio/wiring.ts server/studio/tools.ts server/studio/concurrency.ts tests/concurrency-limit.test.ts <<'EOF'
fix(studio): 并发上限改为同步预留槽位，异步化后不再静默超限

MAX_CONCURRENT_RUNS 是纯内存聚合判断（liveRuns.size + harnessRuns.size），
数据库约束表达不了"同一时刻至多 12 个在途运行"这种跨行条件，所以
auth.ts 那条"让约束做裁决"的路子在这里走不通。

它原本安全靠的是检查（wiring.ts:363）到登记（:387）之间一个 await 都
没有——transaction 当时是同步的。本次把 transaction 与三个 store 函数
改成 async 后，第 367 行成了让出点，两个并发请求会同时通过检查、跑出
13 个运行，且没有任何约束会报错，只是上限静默失效。

改为检查通过后在同一个 tick 内写入 "reserved" 占位，驱动 Promise 就绪
后替换，失败路径一律释放。harnessRuns 值类型相应放宽。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 11: 存量 sqlite 的 `seq` 改造

**Files:**
- Create: `server/db/migrations/1758000001000-MessageAuditSeq.ts`
- Test: `tests/db-migration-seq.test.ts`

**Interfaces:**
- Consumes: Task 5 的基线
- Produces: 迁移类 `MessageAuditSeq1758000001000`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-migration-seq.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "pi-studio-seq-"));
process.env.DATA_DIR = dir;
delete process.env.DATABASE_URL;

// 造旧结构的 messages：TEXT 主键、无 seq，顺序权威是 rowid。
// 三条 createdAt 完全相同——这正是只能靠 rowid 分辨顺序的情形。
const legacy = new DatabaseSync(join(dir, "studio.sqlite"));
legacy.exec(
  "CREATE TABLE messages(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,sessionId TEXT NOT NULL,runId TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL)",
);
const ins = legacy.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?)");
for (const [i, id] of ["m_first", "m_second", "m_third"].entries())
  ins.run(id, "ws1", "s1", "r1", "user", `第${i + 1}条`, "{}", 1700000000000);
legacy.close();

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
await initDb();
after(async () => { await closeDb(); });

test("seq 继承原 rowid，同毫秒的历史顺序完全保留", async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT id, seq FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.id), ["m_first", "m_second", "m_third"]);
  assert.deepEqual(rows.map((r) => Number(r.seq)), [1, 2, 3]);
});

test("正文一字未改", async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT content FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.content), ["第1条", "第2条", "第3条"]);
});

test("迁移前自动留了备份", () => {
  assert.ok(existsSync(join(dir, "studio.sqlite.pre-seq.bak")), "必须有迁移前备份");
});

test("新插入的行 seq 继续自增且不与历史冲突", async () => {
  await getDataSource().query(
    "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES('m_new','ws1','s1','r1','user','新','{}',1700000000001)",
  );
  const rows: any[] = await getDataSource().query("SELECT id,seq FROM messages ORDER BY seq");
  assert.equal(rows.at(-1).id, "m_new");
  assert.ok(Number(rows.at(-1).seq) > 3);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-migration-seq.test.ts`
Expected: FAIL，`messages` 无 `seq` 列

- [ ] **Step 3: 实现**

```ts
// server/db/migrations/1758000001000-MessageAuditSeq.ts
import type { MigrationInterface, QueryRunner } from "typeorm";
import { copyFileSync, existsSync } from "node:fs";
import { resolveDbConfig } from "../config.ts";

/**
 * 给存量 sqlite 的 messages / audit 加自增 seq 主键，值继承原 rowid（spec §5.2、§7）。
 *
 * sqlite 不允许 ALTER TABLE ADD COLUMN 带 AUTOINCREMENT，所以走标准的
 * 建新表 → INSERT…SELECT rowid AS seq → DROP → RENAME，在单事务里完成。
 *
 * 新库（含 pg / mysql）的这两张表在基线里已是新结构，本迁移直接跳过。
 */
export class MessageAuditSeq1758000001000 implements MigrationInterface {
  name = "MessageAuditSeq1758000001000";

  public async up(q: QueryRunner): Promise<void> {
    if (q.connection.options.type !== "better-sqlite3") return;

    const needs = async (t: string) => {
      const cols: any[] = await q.query(`PRAGMA table_info(${t})`);
      return cols.length > 0 && !cols.some((c) => c.name === "seq");
    };
    const todo = (await Promise.all([
      (await needs("messages")) ? "messages" : null,
      (await needs("audit")) ? "audit" : null,
    ])).filter(Boolean) as string[];
    if (!todo.length) return;

    // 重建表是不可逆操作，动手前留一份完整备份（data/ 下已有 .bak 先例）
    const cfg = resolveDbConfig();
    if (cfg.type === "better-sqlite3" && existsSync(cfg.database))
      copyFileSync(cfg.database, `${cfg.database}.pre-seq.bak`);

    if (todo.includes("messages")) {
      await q.query(`CREATE TABLE messages_new(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, workspaceId TEXT NOT NULL, sessionId TEXT NOT NULL,
        runId TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
        data TEXT NOT NULL, createdAt INTEGER NOT NULL)`);
      // seq 直接取原 rowid：历史排序与迁移前逐条一致
      await q.query(`INSERT INTO messages_new(seq,id,workspaceId,sessionId,runId,role,content,data,createdAt)
        SELECT rowid,id,workspaceId,sessionId,runId,role,content,data,createdAt FROM messages ORDER BY rowid`);
      await q.query("DROP TABLE messages");
      await q.query("ALTER TABLE messages_new RENAME TO messages");
      await q.query("CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(sessionId,createdAt)");
    }

    if (todo.includes("audit")) {
      await q.query(`CREATE TABLE audit_new(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, workspaceId TEXT NOT NULL, userId TEXT NOT NULL,
        action TEXT NOT NULL, target TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '{}', createdAt INTEGER NOT NULL)`);
      await q.query(`INSERT INTO audit_new(seq,id,workspaceId,userId,action,target,detail,createdAt)
        SELECT rowid,id,workspaceId,userId,action,target,detail,createdAt FROM audit ORDER BY rowid`);
      await q.query("DROP TABLE audit");
      await q.query("ALTER TABLE audit_new RENAME TO audit");
      await q.query("CREATE INDEX IF NOT EXISTS idx_audit_workspace ON audit(workspaceId,seq)");
    }
  }

  public async down(): Promise<void> {
    throw new Error("seq 迁移不支持回滚，请从 studio.sqlite.pre-seq.bak 恢复");
  }
}
```

> **TypeORM 的 migration 默认包在事务里**，DROP / RENAME 与 INSERT…SELECT 会一起提交或一起回滚。若实测发现 sqlite 驱动未包事务，在 `up()` 首尾显式 `BEGIN` / `COMMIT`。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/db-migration-seq.test.ts`
Expected: PASS，4 个用例全绿

- [ ] **Step 5: 对真实存量库演练**

```bash
# 复制一份真实库到临时目录演练，绝不直接跑生产库
TMP=$(mktemp -d)
cp data/studio.sqlite "$TMP/studio.sqlite"
DATA_DIR="$TMP" npx tsx -e '
  const { initDb, getDataSource, closeDb } = await import("./server/db/data-source.ts");
  await initDb();
  const ds = getDataSource();
  const n = await ds.query("SELECT COUNT(*) c FROM messages");
  const head = await ds.query("SELECT id,seq FROM messages ORDER BY seq LIMIT 3");
  console.log("messages 行数:", n[0].c);
  console.log("前三条:", head);
  await closeDb();
'
```
Expected: 行数与迁移前一致，`seq` 从 1 起连续。**行数对不上就停下排查，不要继续。**

- [ ] **Step 6: 提交**

```bash
git commit -F- -- server/db/migrations/1758000001000-MessageAuditSeq.ts tests/db-migration-seq.test.ts <<'EOF'
feat(db): 存量 sqlite 的 messages/audit 加自增 seq，值继承原 rowid

sqlite 不允许 ALTER TABLE ADD COLUMN 带 AUTOINCREMENT，走标准的建新表 →
INSERT…SELECT rowid AS seq → DROP → RENAME，单事务完成，动手前自动备份
到 studio.sqlite.pre-seq.bak。

测试用三条 createdAt 完全相同的消息覆盖关键场景——那正是只能靠 rowid
分辨顺序的情形，seq 继承后历史顺序逐条一致。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 12: 测试夹具层与三方言参数化

11 个既有测试文件里 105 处直接 `db.prepare(...)`

> **`tests/runtime-parity.test.ts` 很可能不该改造，而该整体删除。** 这个文件整体的存在意义是比对新旧两条运行时路径；harness 迁移第 3 期删掉旧路径之后，它比对的对象就没了，改到能过等于给一个已经消失的契约续命。开始本任务前先确认它是否还在——**若已被删除，它在本任务的文件清单、`git commit` 路径列表和 105 这个计数里都要一并去掉。**同理适用于任何在等待期间被删除的测试文件。，全部假设同步 API + sqlite 方言。抽到夹具层，用例本身不再含 SQL。

**Files:**
- Create: `tests/helpers/db.ts`
- Modify: `tests/studio-tools.test.ts`（29 处）、`tests/studio-wiring.test.ts`（21 处）、`tests/studio-approval.test.ts`（20 处）、`tests/studio-events.test.ts`（8 处）、`tests/migrate-sessions.test.ts`（6 处）、`tests/runtime-parity.test.ts`（4 处）、`tests/studio-sessions.test.ts`（3 处）、`tests/session-migration-read.test.ts`（3 处）、`tests/integration.test.ts`（2 处）、`tests/studio-models.test.ts`（1 处）、`tests/studio-harness.test.ts`（1 处）
- Modify: `package.json` 的 `test` 脚本

**Interfaces:**
- Consumes: Task 4 的 `initDb` / `closeDb` / `repo`、Task 3 的实体
- Produces:
  - `setupTestDb(label: string): Promise<void>` — 建临时库并初始化
  - `teardownTestDb(): Promise<void>`
  - `seedWorkspace(opts?): Promise<{ ctx: Context; workspaceId: string; userId: string }>`
  - `seedUser(id, email?): Promise<void>`
  - `countRows(table): Promise<number>`
  - `lastEventOfType(runId, type): Promise<any | null>`
  - `messagesOfSession(sessionId): Promise<MessageRow[]>` — 按 `seq` 排序

- [ ] **Step 1: 写夹具**

```ts
// tests/helpers/db.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../../server/store.ts";

/**
 * 三方言共用的测试夹具。TEST_DB 选方言，默认 sqlite（本地与 CI 零依赖）。
 * pg / mysql 下每个测试文件用独立 schema/库前缀，避免并行跑时互相踩。
 */
export function testDbUrl(label: string): string | undefined {
  const kind = process.env.TEST_DB || "sqlite";
  if (kind === "sqlite") {
    process.env.DATA_DIR = mkdtempSync(join(tmpdir(), `pi-studio-${label}-`));
    return undefined;
  }
  if (kind === "pg")
    return process.env.TEST_PG_URL || "postgres://postgres:postgres@127.0.0.1:5432/studio";
  if (kind === "mysql")
    return process.env.TEST_MYSQL_URL || "mysql://root:studio@127.0.0.1:3307/studio";
  throw new Error(`TEST_DB 只支持 sqlite | pg | mysql，收到 ${kind}`);
}

export async function setupTestDb(label: string): Promise<void> {
  const url = testDbUrl(label);
  if (url) process.env.DATABASE_URL = url;
  else delete process.env.DATABASE_URL;
  const { initDb, getDataSource } = await import("../../server/db/data-source.ts");
  await initDb({ dropSchema: !!url });   // 共享库上每次跑前清空，sqlite 用新临时目录
  if (url) await getDataSource().runMigrations();
}

export async function teardownTestDb(): Promise<void> {
  const { closeDb } = await import("../../server/db/data-source.ts");
  await closeDb();
}

export async function seedUser(id: string, email = `${id}@example.com`): Promise<void> {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Users } = await import("../../server/db/entities.ts");
  await repo(Users).insert({ id, email, name: id, password: "x", createdAt: Date.now() });
}

export async function seedWorkspace(
  opts: { workspaceId?: string; userId?: string; name?: string } = {},
): Promise<{ ctx: Context; workspaceId: string; userId: string }> {
  const workspaceId = opts.workspaceId ?? "ws_fixture";
  const userId = opts.userId ?? "u_fixture";
  const { repo } = await import("../../server/db/data-source.ts");
  const { Workspaces, Memberships } = await import("../../server/db/entities.ts");
  await seedUser(userId);
  await repo(Workspaces).insert({
    id: workspaceId, name: opts.name ?? "Fixture",
    createdAt: Date.now(), settings: "{}", secret: null,
  });
  await repo(Memberships).insert({ workspaceId, userId, role: "owner" });
  return { ctx: { workspaceId, userId, role: "owner" }, workspaceId, userId };
}

export async function countRows(table: string): Promise<number> {
  const { getDataSource } = await import("../../server/db/data-source.ts");
  const r: any[] = await getDataSource().query(`SELECT COUNT(*) AS c FROM ${table}`);
  return Number(r[0].c ?? r[0].count);
}

export async function messagesOfSession(sessionId: string) {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Messages } = await import("../../server/db/entities.ts");
  // 按 seq 排序，取代原先的 ORDER BY rowid
  return repo(Messages).find({ where: { sessionId }, order: { seq: "ASC" } });
}

export async function lastEventOfType(runId: string, type: string) {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Events } = await import("../../server/db/entities.ts");
  return repo(Events).findOne({ where: { runId, type }, order: { id: "DESC" } });
}
```

- [ ] **Step 2: 改造 `package.json` 的测试脚本**

```json
"test": "node --import tsx --test tests/*.test.ts",
"test:pg": "TEST_DB=pg node --import tsx --test tests/*.test.ts",
"test:mysql": "TEST_DB=mysql node --import tsx --test tests/*.test.ts",
"test:all": "npm test && npm run test:pg && npm run test:mysql"
```

> `tests/helpers/db.ts` 不匹配 `tests/*.test.ts`，不会被当成测试文件跑。

- [ ] **Step 3: 逐文件替换**

每个文件的改法一致：

```ts
// 改造前
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-events-"));
const { db, now, addResource } = await import("../server/store");
db.prepare("INSERT INTO workspaces(id,name,createdAt) VALUES(?,?,?)").run(workspaceId, "…", now());
db.prepare("INSERT INTO users(...) VALUES(?,?,?,?,?)").run("u_fixture", …);
db.prepare("INSERT INTO memberships(...) VALUES(?,?,?)").run(workspaceId, "u_fixture", "owner");

// 改造后
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
await setupTestDb("events");
const { now, addResource } = await import("../server/store.ts");
const { ctx, workspaceId } = await seedWorkspace({ workspaceId: "ws_studio_events_fixture" });
after(async () => { await teardownTestDb(); });
```

断言里的 `db.prepare("SELECT … ORDER BY rowid")` 一律换成 `messagesOfSession()` / `lastEventOfType()` / `countRows()`。

**逐文件推进，改完一个就跑一个**：
```bash
npx tsx --test tests/studio-events.test.ts
```

- [ ] **Step 4: 三方言全量**

```bash
npm test           # sqlite
npm run test:pg
npm run test:mysql
```
Expected: 三者全绿

- [ ] **Step 5: 提交**

```bash
git add tests/helpers/db.ts
git commit -F- -- tests/helpers/db.ts tests/studio-tools.test.ts tests/studio-wiring.test.ts tests/studio-approval.test.ts tests/studio-events.test.ts tests/migrate-sessions.test.ts tests/runtime-parity.test.ts tests/studio-sessions.test.ts tests/session-migration-read.test.ts tests/integration.test.ts tests/studio-models.test.ts tests/studio-harness.test.ts package.json <<'EOF'
test: 抽出三方言测试夹具，用例不再含 SQL

105 处直接 db.prepare(...) 收进 tests/helpers/db.ts，用例通过
seedWorkspace / messagesOfSession / countRows 等夹具函数取数据。
按 rowid 排序的断言一律换成按 seq。

TEST_DB 选方言，默认 sqlite 保持本地与 CI 零依赖；新增 test:pg /
test:mysql / test:all 脚本。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 13: 收尾——文档、示例配置与三方言验收

**Files:**
- Modify: `.env.example`、`README.md`、`docs/ARCHITECTURE.md`
- Create: `docs/DATABASE.md`

- [ ] **Step 1: 补 `.env.example`**

```bash
cat >> .env.example <<'EOF'

# 数据库。不配置即使用 sqlite（${DATA_DIR}/studio.sqlite），无需任何额外依赖。
# 配置后三选一，互斥——协议决定使用哪种数据库，认不出的协议会导致启动失败。
# DATABASE_URL=file:./data/studio.sqlite
# DATABASE_URL=postgres://user:password@localhost:5432/studio
# DATABASE_URL=mysql://user:password@localhost:3306/studio
EOF
```

- [ ] **Step 2: 写 `docs/DATABASE.md`**

内容涵盖：三种配置形态与默认行为；为什么用单变量（互斥）；迁移如何运行（启动时自动 `runMigrations`）；存量 sqlite 升级注意事项（`seq` 重建与 `.pre-seq.bak` 备份）；三方言测试怎么跑；已知的方言差异（大字段 `longtext`、key 列 255 长度上限、`Idempotency-Key` 255 限制）。

- [ ] **Step 3: 更新 `docs/ARCHITECTURE.md` 与 `README.md`** 中描述持久层为「node:sqlite 裸 SQL」的段落。

- [ ] **Step 4: 三方言全量验收**

```bash
npm run check        # tsc 零错误
npm test             # sqlite 全量
npm run test:pg      # postgres 全量
npm run test:mysql   # mysql 全量
npm run build        # 确认 esbuild 打包不因 TypeORM 失败
```
Expected: 五条全绿。**`npm run build` 失败通常意味着某处引入了装饰器或 `emitDecoratorMetadata` 依赖，回查而不是改 tsconfig。**

- [ ] **Step 5: 真实存量库端到端演练**

```bash
cp data/studio.sqlite data/studio.sqlite.pre-orm.bak
npm run dev
# 浏览器打开，确认：历史会话列表、某个会话的消息顺序、审计日志翻页、
# 已有 API Key 仍可用、Agent 能正常发起一次运行
```

- [ ] **Step 6: 提交**

```bash
git commit -F- -- .env.example README.md docs/ARCHITECTURE.md docs/DATABASE.md <<'EOF'
docs: 补多数据库配置说明与三方言验收步骤

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

## 自查记录

**spec 覆盖**：§3 配置→Task 2；§4 实体与列类型→Task 1/3；§5.1 五处方言 SQL→Task 8；§5.2 rowid→Task 3（新库）+ Task 11（存量）；§6.1 truthy 陷阱→Task 8 Step 1/4 的核对清单；§6.2 改造顺序→Task 8 Step 2；§6.3 前两类 check-then-act→Task 9，第三类并发上限→Task 10；§7 存量迁移→Task 5 + Task 11；§8 测试→Task 12；§8.3 mysql 容器→Task 1 Step 2；§8.4 七项重点回归→分散在 Task 6/7/9/10/11 的用例中。

**已知的跨任务命名一致性**：`initDb` / `closeDb` / `repo` / `tx` / `getDataSource` / `isUniqueViolation`（Task 4 定义，Task 5–11 使用）；实体常量 `Users` / `Resources` / `Messages` 等（Task 3 定义，Task 5–11 使用）；`seq` 列名（Task 3 定义，Task 7 `auditEntries`、Task 11 迁移、Task 12 `messagesOfSession` 统一使用）。

**两处待实现时确认的细节**（已在对应任务中标注，不是占位符）：Task 1 的 mysql 列类型实测结论可能简化 Task 3 的 `bigText` 处理；Task 9 的 `auth.register` 实际导出签名以 `server/auth.ts` 为准。
