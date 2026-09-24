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

  > （2026-09-24 预检修正，Ruling S / N15）上面引用的行号已过时：`runtime.ts:520` 那条语句随旧运行时一起删除，现在**唯一**的会话互斥语句在 `studio/wiring.ts:356`（并发检查在 :349、事务在 :353）。

- **事务体内只允许数据库调用。**（2026-09-24 预检修正，Ruling L 第 3 条）`tx()` / `transaction()` 的回调里禁止 `await` 网络请求、文件读写、定时器或任何非数据库的异步操作。sqlite 方言下 `tx()` 持有进程内互斥锁贯穿整个事务（Task 4B），事务体里多等一毫秒，全站所有数据库访问就多排队一毫秒；await 一个外部 HTTP 调用就等于把整个服务卡住。pg/mysql 下同样会长时间占住连接与行锁。需要外部调用的，放到事务之前算好、或事务提交之后再做。代码审查按这一条把关。

- **不要动**：`server/studio/sessions.ts` 的 JSONL 会话正文存储、`sessions.migratedAt` 语义、`storagePath` / `activeBranch` / `lastPreview` / `needsResume` 四个派生列的用途。本次只换持久层。

## 前置条件

**前置条件已满足（2026-09-24）。** harness 迁移第 3 期的 `server/runtime.ts` 删除已落地于 `feat/harness-migration` 的 `158b946`，1478 → 483 行；本方已独立复测确认，未采信对方自述。 Task 1–5 只新增 `server/db/` 下的文件，不碰既有代码，可以先做。

顺序不能反，理由不是「避免冲突」而是**避免做废工**：Task 17 要删掉 `runtime.ts` 里被 AgentHarness 取代的一大块代码，而本计划 Task 8 要改的调用点中，`runtime.ts` 占 18 处。对方先删，这 18 处根本不需要改；本计划先改，那部分工作全部作废，还要额外处理一次合并冲突。

**Task 8 的调用点数字必须在删除落地后重新测量。** **删除后重测（2026-09-24，对 `feat/harness-migration`）：server 68 处**——`store.ts` 17、`api.ts` 15、`studio/approval.ts` 8、`auth.ts` 7、`oauth.ts` 5、`studio/wiring.ts` 3、`studio/tools.ts` 3、`index.ts` 3、`studio/sessions.ts` 2、`seed.ts` 2、`studio/events.ts` 1、`skills.ts` 1、**`runtime.ts` 1**（删除前 18）。**tests 102 处**（`runtime-parity.test.ts` 936 行已整体删除）、**scripts 2 处**。合计 172。

删除前的旧值是 server 84 / tests 105 / 合计 191，已作废——留在这里只为说明重测确实改变了结论：`runtime.ts` 从 18 处降到 1 处。沿用旧数字的后果不只是估算偏差——实现者会去找一批**已经不存在的调用点**，然后怀疑自己的搜索方式不对、反复扩大搜索面，而不是怀疑数字本身。这种失败很难查。重测命令：

```bash
grep -rn "db\.prepare\|db\.exec" --include="*.ts" server | awk -F: '{print $1}' | sort | uniq -c | sort -rn
```

> （2026-09-24 预检修正，Ruling S / N13）上面这条单行 grep **漏掉跨行的 `db\n  .prepare(`**，数字普遍偏低（api.ts 15 vs 27、wiring.ts 3 vs 7）。以 `.prepare(` 计数为准（见 `preflight-batch2.md`）：**server** store 32、api 27、approval 9、auth 8、wiring 7、oauth 7、tools 5、sessions 4、runtime 3、index 3、seed 2、skills 1、events 1；**tests** studio-tools 45、studio-wiring 38、studio-approval 23、migrate-sessions 13、integration 8、studio-events 8、session-migration-read 6、studio-sessions 4、oauth-token-refresh 3，unit / artifact-kind / studio-models / studio-models-reasoning-retry / studio-harness 各 1；**scripts** migrate-sessions 4。这些数字只作核对参考，漏改与否以 `tsc` 为准。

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
Task 4B（新增，见下）          事务上下文（AsyncLocalStorage）与 sqlite 串行化
   ↓
Task 12A（新增，见下）         测试夹具 tests/helpers/db.ts 先行
   ↓
Task 6 → 7 → 8 → 9 → 10 → 12 → 13
```

> （2026-09-24 预检修正，第二批预检 Ruling L/M）完整顺序：**Task 11 → 4B → 12A → 6 → 7 → 8 → 9 → 10 → 12 → 13**。
> - **插入 4B（Ruling L）**：Task 6 的 `transaction → tx(async () => fn())` 丢掉了 EntityManager，pg/mysql 下块内语句不在事务里（F1）；better-sqlite3 驱动全程只有一个 queryRunner，并发 `tx()` 双双 reject 且半提交（F2）。Task 6/9/10 都建立在"事务有效"之上，必须先修。
> - **插入 12A（Ruling M）**：Task 10 的测试 import `tests/helpers/db.ts`，原本要到 Task 12 才创建（F5）；且 Task 6 删掉 `db` 导出后 13 个测试文件拿不到 `db`，Task 7–10 期间没有回归网（N16）。夹具必须在 Task 6 之前就绪。
> - **11 排在 4B 之前（Ruling L 末注）**：迁移由 TypeORM 自己的 queryRunner 执行，不走 `tx()`，不依赖 4B。
> - **Task 12 位置不变（Ruling M）**：只剩逐文件迁移测试与三方言脚本；Task 8 逐文件改 server 代码时同步改对应测试。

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

### Task 4B：事务上下文与 sqlite 串行化

> （2026-09-24 预检修正，Ruling L）新增任务，排在 Task 11 之后、Task 12A 之前。修两个数据正确性问题：
> - **F1**：Task 4 的 `repo()` 永远走 `ds.manager`。Task 6 的 `transaction(fn) = tx(async () => fn())` 把 `tx()` 传入的 EntityManager 丢掉，块内调用的是全局 `repo()`——pg/mysql 下那是连接池里的**另一个连接**，块内语句根本不在事务里，出错也不回滚。sqlite 只有一个连接，恰好把问题掩盖了。
> - **F2**：`BetterSqlite3Driver.createQueryRunner()` 是 `this.queryRunner ??= new BetterSqlite3QueryRunner(this)`（`node_modules/typeorm/driver/better-sqlite3/BetterSqlite3Driver.js:40-42`），全进程**只有一个** queryRunner。`EntityManager.transaction()` 对它 `startTransaction()`，而 `AbstractSqliteQueryRunner.startTransaction` 在 `transactionDepth > 0` 时发 `SAVEPOINT`——两个并发请求的事务就这样叠在同一个连接上互相踩。控制者复现（`scratchpad/txrace2.mts`）：两次并发 `tx(insert)` **都 reject**，却有 1 行写进去了。另外，单连接上别的请求的非事务语句会被并进正在进行的事务，随它一起提交或回滚。
>
> 只改 `server/db/data-source.ts` 与一个新测试文件，`tx()` / `repo()` 的签名不变。

**Files:**
- Modify: `server/db/data-source.ts`（`tx()`:80-82、`repo()`:71-73、`initDb()` 的 sqlite 分支:43-52）——行号取自 Task 11 之前；Task 11 在同一文件加了 import 与 WAL checkpoint，落地后会下移几行，以函数名为准
- Create: `tests/db-tx.test.ts`

**Interfaces:**
- Consumes: Task 4 的 `initDb` / `getDataSource`、Task 3 的 `Workspaces`
- Produces（签名与 Task 4 完全相同，只改语义）：
  - `tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T>` —— 用 `AsyncLocalStorage` 携带当前 EntityManager；**嵌套调用直接加入外层事务**（不开 SAVEPOINT，内层抛错即整个外层回滚）；sqlite 下整个事务持有进程内互斥锁
  - `repo<T>(schema): Repository<T>` —— 在活动事务的异步上下文里返回 `manager.getRepository(schema)`，否则 `ds.manager.getRepository(schema)`。**这就是 Task 6 `transaction(fn)` 不传 manager 也正确的原因**：块内的 `repo()` 自动落进事务
  - 不新增导出。ALS 实例与锁都是模块私有的

**拦截点（读过 TypeORM 1.1.1 源码后确定）：**

| 事实 | 位置 |
|---|---|
| better-sqlite3 驱动的 queryRunner 是进程级单例 | `BetterSqlite3Driver.js:40-42` `createQueryRunner(mode) { this.queryRunner ??= new BetterSqlite3QueryRunner(this); return this.queryRunner; }` |
| 所有 SQL（Repository、QueryBuilder、`ds.query`、`ds.manager.*`）最终都调这个实例的 `query()` | `BetterSqlite3QueryRunner.js:76` `async query(query, parameters = [], useStructuredResult = false)`，内部 `getStmt()` → `stmt.all/run` |
| 事务的 `BEGIN TRANSACTION` / `COMMIT` / `ROLLBACK` / `SAVEPOINT` 也走 `this.query()` | `AbstractSqliteQueryRunner.js:79`（BEGIN）、`:99`（COMMIT）、`:117`（ROLLBACK）、`:82`（SAVEPOINT） |
| `EntityManager.transaction()` 在 `startTransaction()` **之前**就已进入我们的调用栈，回调拿到的是 `queryRunner.manager` | `EntityManager.js:80-84` |
| `release()` 对 sqlite 只清缓存，不置 `isReleased` | `AbstractSqliteQueryRunner.js:44-48` |

所以**单例 queryRunner 实例上的 `query` 方法是唯一收口点**：在它上面包一层，就能同时管住事务内与事务外的每一条语句。判断"调用方是否正处在持锁事务里"靠 ALS：`tx()` 在 `txContext.run(ctx, …)` 里调用 `ds.transaction()`，于是 BEGIN、事务体里的每个 await、COMMIT/ROLLBACK 都继承同一个 `ctx`；别的请求的调用栈里 `getStore()` 是 `undefined`（或是它们自己的 ctx）。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/db-tx.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 与 tests/db-data-source.test.ts 同一道闸：外部 DATABASE_URL 会被 dropSchema，
// 必须显式 DB_SMOKE=1 才跑，否则拒绝执行。
if (process.env.DATABASE_URL && process.env.DB_SMOKE !== "1")
  throw new Error("检测到 DATABASE_URL 但未显式传 DB_SMOKE=1：本文件会对该库执行 dropSchema，拒绝执行。");
// DATA_DIR 一律 mkdtemp：pg/mysql 下应用仍可能往 DATA_DIR 写 JSONL，不能落进真实 ./data
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-tx-"));

const { initDb, closeDb, repo, tx } = await import("../server/db/data-source.ts");
await initDb({ dropSchema: !!process.env.DATABASE_URL });
after(async () => { await closeDb(); });
// initDb() 之后才解构实体（Global Constraints 的 ESM 那条）
const { Workspaces } = await import("../server/db/entities.ts");

const ws = (id: string) => ({ id, name: id, createdAt: Date.now(), settings: "{}", secret: null });
const exists = async (id: string) => !!(await repo(Workspaces).findOneBy({ id }));
/** 可由测试手动放行的闸门。只用于在测试里制造交错；生产代码的事务体禁止这样 await
 * 非数据库操作（Global Constraints「事务体内只允许数据库调用」）。 */
function gate() { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }

test("并发两次 tx() 都成功，两行都读得回（F2）", async () => {
  const results = await Promise.allSettled([
    tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_c1")); }),
    tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_c2")); }),
  ]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"],
    JSON.stringify(results.map((r) => r.status === "rejected" ? String(r.reason) : "ok")));
  assert.equal(await exists("ws_c1"), true);
  assert.equal(await exists("ws_c2"), true);
});

test("事务体里用全局 repo() 写入，抛错时同样回滚（F1）", async () => {
  await assert.rejects(tx(async () => {
    await repo(Workspaces).insert(ws("ws_f1"));   // 故意不用 m：Task 6 的 transaction() 就是这样用的
    throw new Error("boom");
  }), /boom/);
  assert.equal(await exists("ws_f1"), false, "块内的 repo() 必须落进事务");
});

test("事务回滚期间，另一请求的非事务写入必须留存", async () => {
  const g = gate(), order: string[] = [];
  const inTx = tx(async () => {
    await repo(Workspaces).insert(ws("ws_rb"));
    await g.p;                                    // 事务开着，停在这里
    throw new Error("rollback-me");
  }).catch((e) => { order.push("tx-rolled-back"); throw e; });
  await new Promise((r) => setImmediate(r));      // 让事务先 BEGIN 并写入
  // 另一个"请求"：不在任何 tx() 里。sqlite 下它必须排队到事务结束之后，
  // 而不是被并进这个即将回滚的事务。不能在放行闸门前 await 它——sqlite 下会互等。
  const outside = repo(Workspaces).insert(ws("ws_outside")).then(() => { order.push("outside-done"); });
  await new Promise((r) => setImmediate(r));
  g.open();
  await assert.rejects(inTx, /rollback-me/);
  await outside;
  assert.equal(await exists("ws_rb"), false);
  assert.equal(await exists("ws_outside"), true, "别人的非事务写入不能随这个事务一起回滚");
  if (!process.env.DATABASE_URL)
    assert.deepEqual(order, ["tx-rolled-back", "outside-done"], "sqlite 下事务外语句必须排在持锁事务之后");
});

test("嵌套 tx() 加入外层事务：内层写入随外层一起回滚", async () => {
  await assert.rejects(tx(async () => {
    await repo(Workspaces).insert(ws("ws_outer"));
    await tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_inner")); });
    throw new Error("outer-fails");
  }), /outer-fails/);
  assert.equal(await exists("ws_outer"), false);
  assert.equal(await exists("ws_inner"), false);
});

test("失败的事务不会卡死锁：之后的 tx() 与普通语句照常执行", async () => {
  await assert.rejects(tx(async () => { throw new Error("x"); }), /x/);
  await tx(async (m) => { await m.getRepository(Workspaces).insert(ws("ws_after")); });
  assert.equal(await exists("ws_after"), true);
});

test("事务结束后，从事务体里漏出去的异步回调不再被视为事务内", async () => {
  let late!: Promise<unknown>;
  await tx(async () => {
    // 故意违反约束：在事务体里起一个事务结束后才执行的写入
    late = new Promise((r) => setTimeout(r, 20)).then(() => repo(Workspaces).insert(ws("ws_late")));
  });
  await late;   // 不应抛 "Transaction is not started" / QueryRunnerAlreadyReleased
  assert.equal(await exists("ws_late"), true);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/db-tx.test.ts`
Expected（sqlite）：FAIL。第一条应以 `cannot start a transaction within a transaction` 或 `Transaction is not started yet` 失败（即 F2）；第三条的 `order` 断言失败或 `ws_outside` 被一起回滚。第二条在 sqlite 上**可能已经通过**——单连接掩盖了 F1，这正是 Step 5 要在 pg/mysql 上跑的原因。**核实失败原因是上述之一，而不是模块加载错误。**

- [ ] **Step 3: 实现**

```ts
// server/db/data-source.ts —— 在现有文件上改，其余部分不动
import { AsyncLocalStorage } from "node:async_hooks";
import { DataSource, type EntityManager, type EntitySchema, type ObjectLiteral,
  type QueryRunner, type Repository } from "typeorm";

/**
 * 当前异步上下文所在的事务。manager 在 ds.transaction() 回调里才拿到，
 * 所以先建 ctx、进 ALS，再在回调里回填——BEGIN 发出时 ALS 里已经有 ctx，
 * sqlite 的语句锁才能认出 BEGIN 属于持锁事务。
 * active 在事务落定后置 false：事务体里漏出去的 fire-and-forget 回调仍会继承
 * 这个 ctx，不能让它在事务结束后还被当成"事务内"（绕过锁、用已结束的 manager）。
 */
type TxCtx = { manager: EntityManager | null; holdsSqliteLock: boolean; active: boolean };
const txContext = new AsyncLocalStorage<TxCtx>();

/** sqlite 进程内互斥锁：一条 promise 链。尾巴吞掉 rejection，前一个失败不影响后一个。 */
let sqliteTail: Promise<unknown> = Promise.resolve();
function withSqliteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = sqliteTail.then(() => fn());
  sqliteTail = run.then(() => undefined, () => undefined);
  return run;
}

const isSqlite = (s: DataSource) => s.options.type === "better-sqlite3";
const liveCtx = () => { const c = txContext.getStore(); return c?.active ? c : undefined; };

/**
 * sqlite 专有：把单例 queryRunner 的 query() 包一层，让事务外的单条语句也排进
 * 同一把锁。better-sqlite3 驱动全进程只有一个 queryRunner（BetterSqlite3Driver
 * createQueryRunner 的 `??=`），Repository / QueryBuilder / ds.query / 事务的
 * BEGIN/COMMIT 最终都调它的 query()——这是唯一收口点。
 * 调用方处在持锁事务的 ALS 上下文里 → 直通；否则为这一条语句单独取锁。
 * 单条语句执行期间也进一个 holdsSqliteLock 的 ctx，防止 TypeORM 内部在 query()
 * 里再调 this.query()（如 loadTableRecords）时自己等自己。
 */
function installSqliteStatementLock(source: DataSource): void {
  const qr = source.createQueryRunner();
  if (qr !== source.createQueryRunner())
    throw new Error("better-sqlite3 驱动不再复用单个 queryRunner，sqlite 串行化的前提失效，请复核 data-source.ts");
  const original = qr.query.bind(qr) as QueryRunner["query"];
  qr.query = ((...args: Parameters<QueryRunner["query"]>) => {
    if (liveCtx()?.holdsSqliteLock) return original(...args);
    return withSqliteLock(() =>
      txContext.run({ manager: null, holdsSqliteLock: true, active: true }, () => original(...args)));
  }) as QueryRunner["query"];
}
```

`initDb()` 的 sqlite 分支在 `runMigrations()` **之后**、`ds = source` 之前安装拦截（迁移期间 `ds` 尚未发布，不可能有并发访问；迁移本身不走 `tx()`，与 Task 11 无关）：

```ts
    await source.runMigrations();
    if (cfg.type === "better-sqlite3") installSqliteStatementLock(source);
    ds = source;
```

`repo()` 与 `tx()`：

```ts
export function repo<T extends ObjectLiteral>(schema: EntitySchema<T>): Repository<T> {
  return (liveCtx()?.manager ?? getDataSource().manager).getRepository(schema);
}

/**
 * 事务。与旧的同步 transaction() 有语义差别：async 版每个 await 都是调度点。
 * - 块内的 repo() 经 ALS 自动落进本事务（不必显式用参数 m）。
 * - 嵌套调用直接加入外层事务，不开 SAVEPOINT：内层抛错会让整个外层回滚。
 * - sqlite：整个事务持有进程内互斥锁，事务外的语句也排同一把锁（见
 *   installSqliteStatementLock），所以事务体内禁止 await 任何非数据库操作
 *   （Global Constraints）。pg/mysql：由数据库自身隔离级别兜底。
 * check-then-act 仍须另行加固（spec §6.3、本计划 Task 9）。
 */
export function tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
  const outer = liveCtx();
  if (outer?.manager) return fn(outer.manager);
  const source = getDataSource();
  const needLock = isSqlite(source) && !outer?.holdsSqliteLock;
  const run = () => {
    const ctx: TxCtx = { manager: null, holdsSqliteLock: isSqlite(source), active: true };
    return txContext
      .run(ctx, () => source.transaction((m) => { ctx.manager = m; return fn(m); }))
      .finally(() => { ctx.active = false; });
  };
  return needLock ? withSqliteLock(run) : run();
}
```

> 为什么不用 `ds.transaction` 自带的并发控制：TypeORM 对 sqlite 没有任何进程内排队，`transactionSupport === "nested"` 只意味着"已在事务里就开 SAVEPOINT"，而那个"已在事务里"是**别的请求**的事务。为什么不给每个请求开新连接：better-sqlite3 驱动不支持，`createQueryRunner` 写死了复用。
>
> 代价（Ruling L）：sqlite 下所有数据库访问完全串行。better-sqlite3 本身同步阻塞，吞吐几乎无损；真正的风险是某个事务体违反约束去 await 外部调用，卡住全站——靠 Global Constraints 与审查把关。

- [ ] **Step 4: 跑测试确认通过（sqlite）**

```bash
npx tsx --test tests/db-tx.test.ts
npx tsx --test tests/db-data-source.test.ts tests/db-migration-baseline.test.ts tests/db-migration-seq.test.ts
```
Expected: 全绿。`tests/db-data-source.test.ts` 原有 6 条不受影响（签名未变）。

- [ ] **Step 5: pg / mysql 冒烟——证明块内语句真的在事务里**

pg 用**本项目自己的容器与端口**：5432 上跑的是别的项目的容器（`mastra-ai-lp-service-postgres-1`），**禁止连接、禁止停止它**（Ruling R）。

```bash
docker ps --format '{{.Names}}' | grep -qx pi-studio-pg || \
  docker run -d --name pi-studio-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=studio \
    -p 5433:5432 postgres:16-alpine
TEST_DB=pg DB_SMOKE=1 npx tsx --test tests/db-tx.test.ts      # 127.0.0.1:5433（pi-studio-pg）
TEST_DB=mysql DB_SMOKE=1 npx tsx --test tests/db-tx.test.ts   # 127.0.0.1:3307（pi-studio-mysql）
```

> （2026-09-24 Task 12 修正）冒烟改为经 `tests/helpers/db.ts` 的 `TEST_DB` 选方言，默认连 5433 / 3307，可用 `TEST_PG_URL` / `TEST_MYSQL_URL` 覆盖。旧写法 `DB_SMOKE=1 DATABASE_URL=… npx tsx --test …`（不设 `TEST_DB`）现在会被夹具拒绝执行——否则它会静默跑 sqlite 并报绿。
Expected: 两者全绿。**第二条（全局 `repo()` 写入后回滚）是 F1 的真正验证**，它在 sqlite 上测不出来；这里任何一方失败都说明 ALS 没有把 manager 带进事务体，停下排查。

- [ ] **Step 6: 提交**

```bash
git add tests/db-tx.test.ts && git commit -F- -- server/db/data-source.ts tests/db-tx.test.ts <<'EOF'
fix(db): tx() 用 AsyncLocalStorage 携带事务，sqlite 下进程内串行化

repo() 原先永远走 ds.manager：pg/mysql 下事务体里的 repo() 拿的是连接池
里的另一个连接，块内语句根本不在事务里，出错也不回滚（sqlite 单连接恰好
把问题掩盖）。现在 tx() 把 EntityManager 放进 ALS，repo() 在事务上下文里
自动取它；嵌套 tx() 直接加入外层事务。

better-sqlite3 驱动全进程只有一个 queryRunner，并发 tx() 会叠在同一个
连接上：实测两个并发事务都 reject、却有一行已写入。现在 tx() 持有进程内
互斥锁贯穿整个事务，事务外的单条语句在单例 queryRunner.query() 这个收口
点排同一把锁，别的请求的语句不会被并进别人的事务、随之回滚。

Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
EOF
```

**验收：** sqlite 下 `tests/db-tx.test.ts` 6 条全绿、Task 4/5/11 的 db 测试不回归；pg（5433）与 mysql（3307）下 `DB_SMOKE=1` 各跑一次全绿；`npm run check` 零错误；`server/db/data-source.ts` 的导出列表与签名与 Task 4 一致。

---

### Task 12A：测试夹具先行

> （2026-09-24 预检修正，Ruling M）原 Task 12 Step 1 整体移到这里，排在 Task 4B 之后、Task 6 之前。原因：Task 10 的测试 import `./helpers/db.ts`，按旧顺序它要到 Task 12 才存在（F5）；Task 6 删掉 `db` 导出后 13 个测试文件拿不到 `db`，Task 7–10 期间没有回归网（N16）。Task 12 其余步骤（逐文件迁移测试、三方言脚本）位置不变。同时按 Ruling R 修正夹具：DATA_DIR 一律 mkdtemp、pg/mysql 需 `DB_SMOKE=1` 显式确认、删掉多余的第二次 `runMigrations()`、pg 默认用本项目自己的 5433 容器。
>
> 代价（Ruling M）：夹具先于使用者写成，接口可能需要在 Task 6/9/10 里小幅扩充（例如 Task 10 需要种 agent 与会话）。扩充时改这个文件并把它加进那个任务的提交 pathspec。

**Files:**
- Create: `tests/helpers/db.ts`
- Create: `tests/helpers-db.test.ts`

**Interfaces:**
- Consumes: Task 4B 的 `initDb` / `closeDb` / `repo` / `tx` / `getDataSource`、Task 3 的实体
- Produces:
  - `testDialect(): "sqlite" | "pg" | "mysql"` — 读 `TEST_DB`，供 sqlite 专属测试 `{ skip: testDialect() !== "sqlite" }`（Task 12 用）
  - `setupTestDb(label: string): Promise<void>` — 建临时 DATA_DIR 并初始化库
  - `teardownTestDb(): Promise<void>`
  - `seedWorkspace(opts?): Promise<{ ctx: Context; workspaceId: string; userId: string }>`
  - `seedUser(id, email?): Promise<void>`
  - `countRows(table): Promise<number>`
  - `lastEventOfType(runId, type): Promise<any | null>`
  - `messagesOfSession(sessionId): Promise<MessageRow[]>` — 按 `seq` 排序

**与 Task 4B 语义的关系**：夹具一律用 `repo()`，不接收也不传 EntityManager。于是同一个夹具函数在测试顶层调用时走 `ds.manager`，在测试自己的 `tx()` 里调用时自动落进那个事务（随它提交或回滚）。`seedWorkspace` 的三次 INSERT 包在一个 `tx()` 里，要么全有要么全无。

- [ ] **Step 1: 写失败的测试**

```ts
// tests/helpers-db.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

await setupTestDb("helpers");
after(async () => { await teardownTestDb(); });

test("DATA_DIR 一律落在系统临时目录，任何方言都不碰 ./data", () => {
  assert.ok(process.env.DATA_DIR?.startsWith(tmpdir()), process.env.DATA_DIR);
});

test("seedWorkspace 建出用户、工作空间与 owner 成员关系", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_h1", userId: "u_h1" });
  assert.deepEqual(ctx, { workspaceId: "ws_h1", userId: "u_h1", role: "owner" });
  assert.equal(await countRows("memberships"), 1);
});

test("在测试自己的 tx() 里调用夹具，随事务一起回滚（Task 4B 语义）", async () => {
  const { tx } = await import("../server/db/data-source.ts");
  const before = await countRows("workspaces");
  await assert.rejects(tx(async () => {
    await seedWorkspace({ workspaceId: "ws_h2", userId: "u_h2" });
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(await countRows("workspaces"), before);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/helpers-db.test.ts`
Expected: FAIL，`./helpers/db.ts` 不存在

- [ ] **Step 3: 写夹具**

```ts
// tests/helpers/db.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../../server/store.ts";

/**
 * 三方言共用的测试夹具。TEST_DB 选方言，默认 sqlite（本地与 CI 零依赖）。
 * pg / mysql 下所有测试文件共用同一个库、每个文件 dropSchema 重建，因此
 * test:pg / test:mysql 必须 --test-concurrency=1 串行跑（Task 12 Step 2）。
 * 夹具一律用 repo()：在调用方的 tx() 里自动落进那个事务（Task 4B）。
 */
export function testDialect(): "sqlite" | "pg" | "mysql" {
  const kind = process.env.TEST_DB || "sqlite";
  if (kind === "sqlite" || kind === "pg" || kind === "mysql") return kind;
  throw new Error(`TEST_DB 只支持 sqlite | pg | mysql，收到 ${kind}`);
}

export function testDbUrl(): string | undefined {
  const kind = testDialect();
  if (kind === "sqlite") return undefined;
  // 与 tests/db-data-source.test.ts 同一道闸：共享库会被 dropSchema，必须显式确认
  if (process.env.DB_SMOKE !== "1")
    throw new Error(`TEST_DB=${kind} 会对目标库执行 dropSchema，请显式传 DB_SMOKE=1`);
  if (kind === "pg")
    // 5433 是本项目自己的 pi-studio-pg 容器（Task 4B Step 5）；5432 属于别的项目，禁止连接
    return process.env.TEST_PG_URL || "postgres://postgres:postgres@127.0.0.1:5433/studio";
  return process.env.TEST_MYSQL_URL || "mysql://root:studio@127.0.0.1:3307/studio";
}

export async function setupTestDb(label: string): Promise<void> {
  // DATA_DIR 一律 mkdtemp：pg/mysql 下 JSONL 会话文件等仍写 DATA_DIR，不能落进真实 ./data
  process.env.DATA_DIR = mkdtempSync(join(tmpdir(), `pi-studio-${label}-`));
  const url = testDbUrl();
  if (url) process.env.DATABASE_URL = url;
  else delete process.env.DATABASE_URL;
  const { initDb } = await import("../../server/db/data-source.ts");
  // initDb 内部已 runMigrations()，不再重复调用。共享库每次跑前清空，sqlite 用新临时目录
  await initDb({ dropSchema: !!url });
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
  const { repo, tx } = await import("../../server/db/data-source.ts");
  const { Workspaces, Memberships } = await import("../../server/db/entities.ts");
  // 调用方已在 tx() 里时，这个 tx() 直接加入外层事务（Task 4B 的嵌套语义）
  await tx(async () => {
    await seedUser(userId);
    await repo(Workspaces).insert({
      id: workspaceId, name: opts.name ?? "Fixture",
      createdAt: Date.now(), settings: "{}", secret: null,
    });
    await repo(Memberships).insert({ workspaceId, userId, role: "owner" });
  });
  return { ctx: { workspaceId, userId, role: "owner" }, workspaceId, userId };
}

export async function countRows(table: string): Promise<number> {
  const { repo } = await import("../../server/db/data-source.ts");
  const { Users } = await import("../../server/db/entities.ts");
  // 经 repo().manager 取当前上下文的 manager：在调用方的 tx() 里时能看到未提交的行
  const r: any[] = await repo(Users).manager.query(`SELECT COUNT(*) AS c FROM ${table}`);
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

> `tests/helpers/db.ts` 不匹配 `tests/*.test.ts`，不会被当成测试文件跑。

- [ ] **Step 4: 跑测试确认通过**

```bash
npx tsx --test tests/helpers-db.test.ts
TEST_DB=pg DB_SMOKE=1 npx tsx --test tests/helpers-db.test.ts
TEST_DB=mysql DB_SMOKE=1 npx tsx --test tests/helpers-db.test.ts
TEST_DB=pg npx tsx --test tests/helpers-db.test.ts   # 预期：拒绝执行（缺 DB_SMOKE）
```
Expected: 前三条全绿；第四条以「请显式传 DB_SMOKE=1」失败。

- [ ] **Step 5: 提交**

```bash
git add tests/helpers/db.ts tests/helpers-db.test.ts && git commit -F- -- tests/helpers/db.ts tests/helpers-db.test.ts <<'EOF'
test: 三方言测试夹具先行，供 Task 6–10 的新测试使用

原计划 Task 12 才建 tests/helpers/db.ts，但 Task 10 的测试已经 import 它，
且 Task 6 删掉 db 导出后既有测试失去回归网。提前交付。

DATA_DIR 一律 mkdtemp；pg/mysql 需显式 DB_SMOKE=1（会 dropSchema）；pg 默认
连本项目自己的 5433 容器。夹具一律走 repo()，在调用方的 tx() 里自动加入
那个事务。去掉 initDb 之后多余的第二次 runMigrations()。

Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
EOF
```

**验收：** 三方言下 `tests/helpers-db.test.ts` 全绿；缺 `DB_SMOKE` 时 pg/mysql 拒绝执行；`npm test` 不回归。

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

> （2026-09-24 预检修正，Ruling P / F8）原写 `cd` 进主检出，改为本 worktree。Task 1 已完成，此处只为不再误导后来的读者。

```bash
cd /Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/orm-multi-db
npx --yes pnpm@11.25.0 add typeorm@1.1.1 better-sqlite3@13 mysql2@3 pg@8 reflect-metadata
npx --yes pnpm@11.25.0 add -D @types/better-sqlite3 @types/pg
```

- [ ] **Step 2: 起 mysql 容器**

宿主已有 `postgres:16-alpine`（5432，属于别的项目，禁止连接；本项目 pg 冒烟用 Task 4B 建的 5433 `pi-studio-pg`）与 `redis:7-alpine`（6379），缺 mysql。用 3307 避开可能存在的本机 mysql：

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
npx tsx scripts/verify-column-types.ts "postgres://postgres:postgres@127.0.0.1:5433/studio"   # （2026-09-24 Task 12 修正）原为 5432，属于别的项目，禁止连接；改连本项目 pi-studio-pg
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
TEST_DB=pg DB_SMOKE=1 npx tsx --test tests/db-data-source.test.ts      # 127.0.0.1:5433（pi-studio-pg）
TEST_DB=mysql DB_SMOKE=1 npx tsx --test tests/db-data-source.test.ts   # 127.0.0.1:3307（pi-studio-mysql）
```

> （2026-09-24 Task 12 修正）原写法 `DB_SMOKE=1 DATABASE_URL=…:5432…` 已作废：5432 属于别的项目，禁止连接（Ruling R）；方言改由 `TEST_DB` 选择，只设 `DATABASE_URL` 不设 `TEST_DB` 会被夹具拒绝执行。
Expected: 三者均绿。**若 mysql 报索引或列长度错误，回 Task 3 修 `length`，不要在 migration 里打补丁绕过。**

> `DB_SMOKE=1` 是显式确认：本文件对目标库（现经 `TEST_DB` 选择，见上）会执行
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
- Modify: `server/store.ts:24-77`（`db` 导出于 :24、建表 :28-53、`addColumn` 段 :55-77）、`:131-141`（`transaction`）、`:150-317`（鉴权与资源族）、`:405`（`validateResource`）
- Test: `tests/store-resources.test.ts`

> （2026-09-24 预检修正，Ruling L / N / S）行号按当前代码更新（`db` 实际在 :24）。`addColumn` 段可以安全删掉，是因为 Task 11 已把它移进 seq 迁移的 sqlite 分支（Ruling N / N6）——**开工前确认 Task 11 已落地且迁移里有这 7 列的幂等加列**，否则早于这 7 列的存量库会在本任务后读写失败。`transaction()` 的正确性依赖 Task 4B（块内 `repo()` 经 ALS 落进事务），不要在本任务里改 `server/db/data-source.ts`。

**Interfaces:**
- Consumes: Task 4B 的 `initDb` / `repo` / `tx`（ALS 事务上下文）、Task 3 的实体、Task 12A 的夹具（可选）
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
  // 真的回滚，并断言内容恢复（2026-09-24 预检修正，Ruling S / N9）
  const back = await store.rollbackResource(ctx, r.id, versions[0].version);
  assert.equal(back.data.description, "v1");
  assert.equal((await store.resource(ctx, r.id)).data.description, "v1");
});

test("并发 updateResource 同一资源，版本号不重复", async () => {
  // archiveResource 的 MAX(version)+1 再 INSERT 是 check-then-act；updateResource
  // 包进 transaction 后由 Task 4B 保证串行（Ruling S / N5）
  const r = await store.addResource(ctx, "tool" as any, "C", { description: "c0", type: "builtin" });
  await Promise.all([1, 2, 3].map((i) =>
    store.updateResource(ctx, r.id, "C", { description: `c${i}`, type: "builtin" })));
  const vs = (await store.resourceVersions(ctx, r.id)).map((v) => v.version);
  assert.equal(new Set(vs).size, vs.length, `版本号重复：${vs}`);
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

> （2026-09-24 预检修正，Ruling S / N9）上面写的「缺 `seq`」已过时——Task 11 此时已落地。预判真正先失败的是「transaction 抛错时整体回滚」（旧的同步 `transaction` 在 async 回调抛错之前就 COMMIT 了）以及回滚断言，但**预期失败原因以实际运行为准**：记录实际的失败信息，确认它来自同步/异步不匹配，而不是模块加载或 `undefined` 实体（Global Constraints 的 ESM 那条）。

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
  // 保留原函数名与调用形态，内部转调 TypeORM 事务。不传 manager 也正确：块内的
  // repo() 经 Task 4B 的 AsyncLocalStorage 自动落进本事务，嵌套调用加入外层事务。
  // 与同步版不同，块内每个 await 都是调度点，check-then-act 必须另行加固（spec §6.3）；
  // 块内禁止 await 非数据库操作（Global Constraints）。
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

> （2026-09-24 预检修正，Ruling S / N5）「照搬原文」有一处例外：`archiveResource` 的 `MAX(version)+1` 再 INSERT 在 async 化后是 check-then-act，并发更新同一资源会产生重复版本号（`resource_versions` 上没有唯一约束兜底）。`updateResource` 整体包进 `transaction`：
>
> ```ts
> export async function updateResource(ctx: Context, rid: string, name: string, data: any, secret?: string) {
>   return transaction(async () => {
>     const old = await resource(ctx, rid);
>     await archiveResource(ctx, old);          // MAX(version)+1 与 INSERT 同在事务内
>     await repo(Resources).update({ id: rid, workspaceId: ctx.workspaceId },
>       { name, data: JSON.stringify(data), updatedAt: now() });
>     if (secret !== undefined)
>       await repo(Resources).update({ id: rid, workspaceId: ctx.workspaceId },
>         { secret: secret ? encrypt(secret) : null });
>     return resource(ctx, rid, old.kind);
>   });
> }
> ```
>
> `rollbackResource` 调 `updateResource`，因此也在事务内（嵌套 `tx()` 加入外层）。sqlite 下由 Task 4B 的锁串行；pg/mysql 下默认隔离级别仍可能两个事务读到同一个 MAX——本任务的并发测试只在 sqlite 上跑，pg/mysql 的覆盖留给 Task 12 的三方言全量，若届时失败再给 `resource_versions(resourceId,version)` 加唯一约束并按 Task 9 的模式重试。

> **`bigint` 列的读回类型**：TypeORM 把 `bigint` 映射成 **string** 而非 number。所有读到的 `createdAt` / `updatedAt` / `expiresAt` 等必须 `Number(...)` 转回，否则 `shared/types.ts` 的 `number` 契约会被破坏，前端时间显示会出错。在 `unpack()` 与各 `unpackKey()` 里统一转换，**不要散落到调用方**。

- [ ] **Step 4: 跑测试确认通过**

```bash
npx tsx --test tests/store-resources.test.ts
npx tsx --test tests/db-config.test.ts tests/db-entities.test.ts tests/db-data-source.test.ts tests/db-migration-baseline.test.ts
```
Expected: 全绿

- [ ] **Step 5: 提交**

> （2026-09-24 预检修正，Ruling S）新建的测试文件必须先 `git add`，否则 pathspec 报 `did not match`（Global Constraints 提交纪律第 3 条）。

```bash
git add tests/store-resources.test.ts && git commit -F- -- server/store.ts tests/store-resources.test.ts <<'EOF'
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
- Modify: `server/store.ts:462-569`
- Test: `tests/store-apikeys-audit.test.ts`

> （2026-09-24 预检修正，Ruling S / N8）行号按当前代码更新；「audit 写入失败绝不抛错」测试改为传 `workspaceId: null` 触发 NOT NULL，并断言那条确实没写进去。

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
  // workspaceId 为 null 触发 NOT NULL 约束——三方言都会稳定失败，audit 必须吞掉。
  // （2026-09-24 预检修正，Ruling S / N8：原写法用超长 target，sqlite 的 TEXT 没有
  // 长度上限，根本不会失败，测试等于 assert.ok(true)。）
  const before = (await store.auditEntries(ctx, 1000, 0)).entries.length;
  await assert.doesNotReject(
    store.audit({ ...ctx, workspaceId: null as any }, "act_null", "t_null", { a: 1 }),
  );
  // 断言写入确实失败了（否则这条测试没有验证"吞错"）
  const after = (await store.auditEntries(ctx, 1000, 0)).entries;
  assert.equal(after.length, before);
  assert.equal(after.some((e: any) => e.action === "act_null"), false);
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

> （2026-09-24 预检修正，Ruling S）新建的测试文件必须先 `git add`（同 Task 6）。

```bash
git add tests/store-apikeys-audit.test.ts && git commit -F- -- server/store.ts tests/store-apikeys-audit.test.ts <<'EOF'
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
- Modify（`.prepare(` 计数）: `server/auth.ts`（8 处）、`server/oauth.ts`（7 处）、`server/seed.ts`（2 处）、`server/index.ts`（3 处）、`server/skills.ts`（1 处）、`server/studio/approval.ts`（9 处）、`server/studio/wiring.ts`（7 处）、`server/studio/tools.ts`（5 处）、`server/studio/sessions.ts`（4 处）、`server/studio/events.ts`（1 处，另 `:160` 调 async 化的 store 函数）、`server/api.ts`（27 处）、`server/runtime.ts`（3 处，另有被 28 处调用的 `emit()`）
- Modify（无 SQL，但调用即将 async 的 `resource` / `resourceSecret` / `resources`）: `server/mcp.ts`（:13、:27）、`server/studio/harness.ts`（:110、:264、:306、:322）、`server/studio/models.ts`（:55、:109）
- Modify（sqlite 专属一次性脚本）: `scripts/migrate-sessions.ts`（:75 `import { db }`、:128 rowid、:178 `wal_checkpoint`）
- Modify（同步适配对应测试，Ruling M）: `tests/integration.test.ts`、`tests/oauth-token-refresh.test.ts`、`tests/studio-approval.test.ts`、`tests/studio-wiring.test.ts`、`tests/studio-tools.test.ts`、`tests/studio-sessions.test.ts`、`tests/session-migration-read.test.ts`、`tests/studio-events.test.ts`、`tests/studio-models.test.ts`、`tests/studio-models-reasoning-retry.test.ts`、`tests/studio-harness.test.ts`、`tests/migrate-sessions.test.ts`、`tests/unit.test.ts`、`tests/artifact-kind.test.ts`
- 不改：`server/network.ts`（只 import 同步的 `fail`）
- Create: `docs/superpowers/plans/2026-09-23-await-audit.md`（§6.1 的人工核对清单）

> （2026-09-24 预检修正，Ruling P / S）文件清单按 `grep -rln 'from "\.\./store"\|from "\./store"\|from "\.\./\.\./server/store"' server scripts` 重新生成（F7），补上 `studio/events.ts`、`mcp.ts`、`studio/harness.ts`、`studio/models.ts`、`scripts/migrate-sessions.ts`；`server/index.ts` 用的是 `await import("./store")`，这条 grep 抓不到，手动保留。计数改用 `.prepare(` 口径（N13）。`tsconfig` 的 include 覆盖 `scripts`，不改 `scripts/migrate-sessions.ts` 则 Step 5 的「tsc 零错误」做不到。
>
> **测试同步适配（Ruling M / N16）**：Task 6 删掉 `db` 导出后，上列 14 个测试文件在调用处抛 TypeError。本任务每改完一个 server 文件，就把对应测试改到能跑——`{ db }` 解构换成 Task 12A 的 `setupTestDb` / `seedWorkspace` / `countRows` 等，store 调用补 `await`。只求恢复回归网，**不求**本任务里清干净所有 SQL、rowid 断言与方言参数化，那些留给 Task 12。

**Interfaces:**
- Consumes: Task 6 / Task 7 的全部 async 导出
- Produces: 无新接口，只是调用方适配

- [ ] **Step 1: 生成待核对清单**

`tsc` 抓得到绝大多数漏 `await`（后续属性访问会类型报错），但**抓不到纯 truthy 检查**——`if (!s)` 对 Promise 永远为 false（spec §6.1）。先把这类位置全部列出来：

> （2026-09-24 预检修正，Ruling P / F8、N14）删掉了原来那行 `cd` 到主检出根目录的命令——那是**主检出**（别的分支、别的会话在用），grep 会扫错代码树，清单还会写进别人的工作区。在本 worktree（`/Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/orm-multi-db`）根目录执行。grep 只抓单行 `if (!fn(`，跨行写法（如 `mcp.ts:27` 的 `const key = resourceSecret(...)`）和 `.map(... resource(...))`（`harness.ts:264,306`）抓不到——**真值陷阱以 `tsc` 为准，这份清单只作辅助**。

```bash
{
  echo "# 漏 await 的 truthy 检查核对清单"
  echo
  echo "tsc 抓不到这些：Promise 恒为 truthy，\`if (!x)\` 永不触发。逐条人工确认。"
  echo
  grep -rnE "if \(!?(await )?[a-zA-Z_]+\(" --include="*.ts" server scripts \
    | grep -E "resource|ownSession|ownRun|authorize|apiKey|contextForApiKey|workspaces" \
    | sed 's/^/- [ ] /'
} > docs/superpowers/plans/2026-09-23-await-audit.md
wc -l docs/superpowers/plans/2026-09-23-await-audit.md
```

- [ ] **Step 2: 按依赖顺序逐文件加 `await`**

顺序：`auth.ts` → `oauth.ts` → `seed.ts` → `index.ts` → `skills.ts` → `mcp.ts` → `studio/models.ts` → `studio/harness.ts` → `studio/sessions.ts` → `studio/events.ts` → `studio/tools.ts` → `studio/approval.ts` → `studio/wiring.ts` → `api.ts` → `runtime.ts` → `scripts/migrate-sessions.ts`。

每个文件的做法一致：
1. 把 `db.prepare(...).get/all/run(...)` 换成对应实体的 Repository 调用；
2. 调用 `store.ts` 的 async 导出处补 `await`；
3. 包含这些调用的函数本身加 `async`，其调用者再加 `await`，一路上推；
4. 改完立刻 `npx tsc --noEmit`，**这一文件的报错清零再动下一个**；
5. 把对应的测试文件改到能跑（Ruling M），跑一次该测试再动下一个。

> （2026-09-24 预检修正，Ruling P）以下四处是本任务必须按指定方式处理的，不能只"加 await"：
>
> **`scripts/migrate-sessions.ts` 归属本任务（F7）。** 它是 sqlite 专属的一次性脚本，只面向存量 sqlite：保留它自己的 `node:sqlite` / better-sqlite3 直连（打开 `join(dataDir, "studio.sqlite")`），**不再从 store 取 `db`**（`dataDir` / `now` / `Context` 照常从 store import）。`:128` 的 `ORDER BY createdAt,rowid` 与 `:178` 的 `wal_checkpoint` 保留不动。
>
> **rowid 读取点**：`server/api.ts:715` 与 `server/runtime.ts:410` 的 `ORDER BY rowid` 改为按 `seq` 排序（Task 11 之后存量库与新库都有 `seq`）。`scripts/migrate-sessions.ts:128` 保留 rowid（理由同上）。
>
> **`emit()` 串行化（N2）。** `server/runtime.ts:68` 的 `emit()` 被 28 处调用，多数在同步的事件订阅回调里，没法 await——**同步签名不变**。内部按 runId 维护一条 promise 链串行写入，失败只记日志：
>
> ```ts
> // pg/mysql 连接池下，fire-and-forget 的并发 INSERT 提交顺序不等于 id 顺序，
> // api.ts:134 的 `id > ?` 游标会永久跳过晚提交的小 id。同一 runId 的事件排成一条
> // 链串行写入，保证提交顺序与 id 顺序一致。跨 runId 仍并行。
> const emitChains = new Map<string, Promise<void>>();
> export function emit(ctx: Context, runId: string, type: string, data: any): void {
>   const prev = emitChains.get(runId) ?? Promise.resolve();
>   const next = prev
>     .then(() => repo(Events).insert({ workspaceId: ctx.workspaceId, runId, type,
>       data: JSON.stringify(data), createdAt: now() }))
>     .then(() => undefined, (e) => { console.error("[emit] 事件写入失败", runId, type, e); });
>   emitChains.set(runId, next);
>   void next.finally(() => { if (emitChains.get(runId) === next) emitChains.delete(runId); });
> }
> /** 等某个 runId 当前已提交的事件全部落库。测试在 emit 之后立即读 events 表时用。 */
> export function eventsFlushed(runId: string): Promise<void> {
>   return emitChains.get(runId) ?? Promise.resolve();
> }
> ```
>
> 原先同步写入时，emit 返回即已落库；现在不是。凡是测试或业务代码在 emit 之后立刻读 events 表的地方，先 `await eventsFlushed(runId)`。
>
> 代价（Ruling P）：同一运行的事件写入有毫秒级排队延迟。
>
> **`approval.ts` 的 `pending.set`（N3）。** 当前 `pending.set(aid, resolvePromise)` 在 `:333`，排在 INSERT（`:284`）、`UPDATE runs`（`:306`）和两次 emit 之后。async 化后这些 await 夹在「行已以 awaiting_approval 可见」与「resolver 已登记」之间，决策来得够快就会落进 `decideApproval` 的 `!resolve` 分支、被改成 'expired'。**把 `pending.set` 挪到 INSERT 之后的第一个 await 之前**（resolver 所在的 Promise 需相应提前构造）。

`server/index.ts:46` 的启动清理要在 `initDb()` 之后（2026-09-24 预检修正，Ruling S：原写 :42）：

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

`server/api.ts:948` 的 `INSERT OR IGNORE`：

> （2026-09-24 预检修正，Ruling P / N1、S / N15）行号按当前代码更新（原写 :934 → 现 :948；下面的 json_extract 原写 :562 → 现 :572）。**255 长度校验必须放在 `:923` 读取请求头处、`dispatchRun`（`:940`）之前**——原片段放在 `dispatchRun` 之后、INSERT 之前，运行已经启动了才返回 400，客户端重试会再起一个重复运行。

```ts
// :923 读取请求头处，dispatchRun 之前：
const idempotencyKey = String(req.headers["idempotency-key"] || "");
// 幂等键来自外部请求头，长度不可控。超过 255 一律拒绝，不截断——截断会把两个
// 不同的键折叠成同一个，使幂等保证失效（spec §4.2）。
if (idempotencyKey.length > 255)
  fail(400, "Idempotency-Key 长度不能超过 255 个字符");

// …:940 dispatchRun 之后，:948 原 INSERT OR IGNORE 处：
if (idempotencyKey)
  await repo(Idempotency).createQueryBuilder().insert()
    .values({ key: idempotencyKey, workspaceId: ctx.workspaceId,
      runId: startedRunId, sessionId: session.id, createdAt: Date.now() })
    .orIgnore().execute();
```

`server/api.ts:572` 的 `json_extract` —— 下沉到应用层（spec §5.1）：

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

> （2026-09-24 预检修正，Ruling M）测试已在 Step 2 逐文件同步适配，这里 `npm test` 应当全绿；剩下的失败不能再推给 Task 12，除非失败点确属 Task 12 的范围（rowid 断言、方言参数化）并逐条记下。

- [ ] **Step 6: 提交**

> （2026-09-24 预检修正，Ruling P / M）pathspec 补上新增的 5 个 server/scripts 文件与 14 个同步适配的测试文件；`git add` 与提交写成同一条命令链。

```bash
git add docs/superpowers/plans/2026-09-23-await-audit.md && git commit -F- -- server/auth.ts server/oauth.ts server/seed.ts server/index.ts server/skills.ts server/mcp.ts server/studio/models.ts server/studio/harness.ts server/studio/sessions.ts server/studio/events.ts server/studio/tools.ts server/studio/approval.ts server/studio/wiring.ts server/api.ts server/runtime.ts scripts/migrate-sessions.ts tests/integration.test.ts tests/oauth-token-refresh.test.ts tests/studio-approval.test.ts tests/studio-wiring.test.ts tests/studio-tools.test.ts tests/studio-sessions.test.ts tests/session-migration-read.test.ts tests/studio-events.test.ts tests/studio-models.test.ts tests/studio-models-reasoning-retry.test.ts tests/studio-harness.test.ts tests/migrate-sessions.test.ts tests/unit.test.ts tests/artifact-kind.test.ts docs/superpowers/plans/2026-09-23-await-audit.md <<'EOF'
refactor(server): 调用方异步化，收口三处方言专有 SQL

按依赖顺序逐文件加 await（auth → oauth → seed → index → skills → mcp →
studio/* → api → runtime → scripts/migrate-sessions），每个文件 tsc 清零
再动下一个，并同步把对应测试改到能跑。

emit() 保持同步签名，内部按 runId 串行写入，保证 events 的提交顺序与 id
顺序一致（SSE 的 id>? 游标不跳号）；approval 的 pending.set 提前到 INSERT
之后的第一个 await 之前。scripts/migrate-sessions.ts 保留自己的 sqlite
直连，不再从 store 取 db。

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
- Modify: `server/auth.ts:126-145`（`signUp`）、`server/api.ts:374-420`（`/members` 添加成员）、`server/oauth.ts:51-56`（`takePendingAuth`）
- Test: `tests/concurrent-register.test.ts`

> （2026-09-24 预检修正，Ruling Q）范围扩到三处：添加成员改为 `insert().orIgnore()` 再 SELECT（F9：pg 上「捕获冲突后在同一事务里回查」必然 25P02）；`takePendingAuth` 的 SELECT→DELETE 改为检查影响行数（N4，安全相关）；isSetup 的 `COUNT` 检查与建首个账户同在一个 `tx()`（N17）。实际函数是 `signUp(input: any, isSetup = false)`（`auth.ts:126`，内部自己跑 zod 解析），不是 `register`。测试用 Task 12A 的夹具约定（mkdtemp DATA_DIR、`DB_SMOKE=1` 才连 pg/mysql）。

**Interfaces:**
- Consumes: Task 4 的 `isUniqueViolation`、Task 4B 的 `tx`（sqlite 串行、pg/mysql 真事务）、Task 12A 的 `setupTestDb` / `seedWorkspace` / `countRows`

- [ ] **Step 1: 写失败的测试**

```ts
// tests/concurrent-register.test.ts
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, countRows } from "./helpers/db.ts";

process.env.ALLOW_SIGNUP = "true";
await setupTestDb("concur");   // mkdtemp DATA_DIR；TEST_DB=pg|mysql 需 DB_SMOKE=1（Task 12A）

const auth = await import("../server/auth.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Users, Memberships, OAuthStates } = await import("../server/db/entities.ts");
after(async () => { await teardownTestDb(); });

test("同一邮箱并发注册：恰好一个成功，另一个是 409 而非 500", async () => {
  const body = { email: "race@x.com", name: "R", password: "pw12345678" };
  const results = await Promise.allSettled([
    auth.signUp(body, false),
    auth.signUp(body, false),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
  const bad = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  assert.equal(ok.length, 1, `应恰好一个成功，实际 ${ok.length}`);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.status, 409, "必须是 409，不能是约束冲突导致的 500");
  assert.equal(bad[0].reason.message, "此邮箱已注册");
  // 成功一方的行确实落库（2026-09-24 预检修正，Ruling Q）：F2 那种"报成功、实际没写入"
  // 或"报失败、却写进去了"的情形，只看状态码抓不到
  const row = await repo(Users).findOneBy({ email: "race@x.com" });
  assert.equal(row?.id, ok[0].value.id, "成功返回的用户必须真的在 users 表里");
  assert.equal(await repo(Users).countBy({ email: "race@x.com" }), 1);
});

test("isSetup 并发、不同邮箱：只建出一个初始账户（N17）", async () => {
  // 需要空的 users 表，先清掉上一条的行。不用 clear()：它在 pg 上是 TRUNCATE，
  // 被外键引用的表会直接报错
  await repo(Users).createQueryBuilder().delete().execute();
  const results = await Promise.allSettled([
    auth.signUp({ email: "a@setup.x", name: "A", password: "pw12345678" }, true),
    auth.signUp({ email: "b@setup.x", name: "B", password: "pw12345678" }, true),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const bad = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(bad.reason.status, 409);
  assert.equal(bad.reason.message, "初始账户已经创建");
  assert.equal(await countRows("users"), 1);
});

test("takePendingAuth 并发重放：只有一方拿到 state（N4）", async () => {
  const oauth = await import("../server/oauth.ts");
  await repo(OAuthStates).insert({ state: "st_race", workspaceId: "w", resourceId: "r",
    userId: "u", expiresAt: Date.now() + 60_000 });
  const got = await Promise.all([oauth.takePendingAuth("st_race"), oauth.takePendingAuth("st_race")]);
  assert.equal(got.filter(Boolean).length, 1, "同一个 state 只能被消费一次");
});

// 添加成员：pg 上"捕获唯一冲突后在同一事务里继续查询"必然 25P02（F9）。
// 这是正常业务路径（给第二个工作空间加一个已存在的用户），不是偶发竞态。
// sqlite 上测不出来，所以这条在 TEST_DB=pg / mysql（DB_SMOKE=1）下才有意义，
// 但三方言都跑——sqlite 上它是普通的功能回归。
test("添加已存在的用户为第二个工作空间的成员：200，且重复添加是 409", async () => {
  const { handleApi } = await import("../server/api.ts");
  const app: Server = createServer((req, res) => void handleApi(req, res));
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + (app.address() as any).port;
  try {
    const call = async (path: string, body: any, cookie?: string, ws?: string) => {
      const r = await fetch(base + "/api" + path, { method: "POST",
        headers: { "Content-Type": "application/json",
          ...(cookie ? { cookie } : {}), ...(ws ? { "x-workspace-id": ws } : {}) },
        body: JSON.stringify(body) });
      return { status: r.status, body: await r.json(), cookie: r.headers.get("set-cookie")?.split(";")[0] };
    };
    const owner = await call("/auth/signup", { email: "own@m.x", name: "O", password: "pw12345678" });
    const other = await seedWorkspace({ workspaceId: "ws_m2", userId: "u_exist" });   // u_exist 已存在
    const boot = await fetch(base + "/api/bootstrap", { headers: { cookie: owner.cookie! } }).then((r) => r.json());
    const ws = boot.workspace.id;
    const member = { email: "u_exist@example.com", name: "E", password: "pw12345678", role: "viewer" };
    const first = await call("/members", member, owner.cookie, ws);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await call("/members", member, owner.cookie, ws);
    assert.equal(again.status, 409);
    assert.equal(again.body.error ?? again.body.message, "此用户已经是成员");
    assert.equal(await repo(Memberships).countBy({ workspaceId: ws, userId: other.userId }), 1);
    assert.equal(await repo(Users).countBy({ email: "u_exist@example.com" }), 1, "不能新建重复用户");
  } finally {
    await new Promise((r) => app.close(r));
  }
});
```

> 错误体的字段名（`error` 还是 `message`）以 `server/api.ts` 的 `send` 实现为准；`/bootstrap` 的返回形状以 `tests/integration.test.ts:413` 的用法为准。`seedWorkspace` 建的用户邮箱是 `${id}@example.com`（Task 12A）。

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/concurrent-register.test.ts`
Expected: FAIL —— 并发注册两个都成功（竞态）或失败的那个是 500；isSetup 并发建出两个初始账户；`takePendingAuth` 两方都拿到 state。添加成员那条在 sqlite 上可能已通过，pg 上应以 500（25P02）失败，Step 4 验证。

- [ ] **Step 3: 改造实现**

原则（借用 harness 迁移线的概括）：**让数据库的约束做裁决，应用层只负责把错误翻译回业务语义**，比应用层自己抢锁更稳。不用 `SELECT ... FOR UPDATE`——sqlite 不支持，会重新引入方言分支。

> （2026-09-24 预检修正，Ruling Q）函数名按实际代码改为 `signUp(input, isSetup = false)`。`COUNT` 检查与建账户本来就在同一个 `transaction()` 里——Task 4B 之后这才真的成立：sqlite 下整个事务持锁串行，两个 isSetup 请求不可能都读到 0；pg/mysql 下由事务保证（N17）。

```ts
// server/auth.ts
import { isUniqueViolation } from "./db/data-source.ts";

export async function signUp(input: any, isSetup = false) {
  const data = parse(accountSchema, input);
  return transaction(async () => {
    // COUNT 与下面的 INSERT 同在一个 tx() 里（Task 4B），isSetup 并发不会建出两个初始账户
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

> pg 注意：`users.email` 冲突是本事务里**最后一条**语句，捕获后直接 `fail(409)` 让事务回滚，不在已 aborted 的事务里继续发查询——所以这里的"捕获冲突"在 pg 上是安全的。下面的添加成员不同，它冲突后还要继续查。

`server/api.ts:374-420` 的添加成员——**不能**用「INSERT 捕获冲突后在同一事务里回查」：pg 上语句一失败整个事务进入 aborted 状态，之后的查询都报 `25P02`；而「给第二个工作空间添加已存在用户」是正常业务，每次都走冲突分支（F9）。改为：

```ts
// server/api.ts —— POST /members
const uid = await transaction(async () => {
  // 1) 用户"存在则复用"：INSERT … 冲突时什么都不做（三方言分别生成
  //    ON CONFLICT DO NOTHING / INSERT IGNORE / INSERT OR IGNORE），不会让 pg 事务 abort
  await repo(Users).createQueryBuilder().insert()
    .values({ id: id("usr"), email: body.email, name: body.name,
      password: hashPassword(body.password), createdAt: now() })
    .orIgnore().execute();
  // 2) 再 SELECT 取 id——无论刚插入的还是既有的
  const u = await repo(Users).findOneByOrFail({ email: body.email });
  // 3) memberships 的唯一冲突放在最后一条语句，映射为 409；不再先 SELECT 再 INSERT
  try {
    await repo(Memberships).insert({ workspaceId: ctx.workspaceId, userId: u.id, role: body.role });
  } catch (e) {
    if (isUniqueViolation(e)) fail(409, "此用户已经是成员");
    throw e;
  }
  return u.id;
});
await audit(ctx, "member.add", uid, { role: body.role });
return send(res, { ok: true });
```

`server/oauth.ts:51-56` 的 `takePendingAuth`（N4，安全相关）：SELECT→DELETE 在 async 化后是 check-then-act，两个并发重放请求都能通过。改为 DELETE 后检查影响行数：

```ts
export async function takePendingAuth(state: string): Promise<PendingAuth | null> {
  await sweep();
  const row = await repo(OAuthStates).findOneBy({ state });
  if (!row) return null;
  // 谁删掉了这一行，谁才算消费了这个 state；另一方的 affected 为 0
  const r = await repo(OAuthStates).delete({ state });
  if (r.affected !== 1) return null;
  return { workspaceId: row.workspaceId, resourceId: row.resourceId, userId: row.userId /* …其余字段照原样 */ };
}
```

> `DeleteResult.affected` 在 better-sqlite3 / pg / mysql 驱动下都会填充；实现时用本任务的测试在三方言上各确认一次。

- [ ] **Step 4: 跑测试确认通过**

> （2026-09-24 预检修正，Ruling Q / R）pg 改连本项目自己的 5433 容器（5432 属于别的项目，禁止连接）；方言经 Task 12A 夹具的 `TEST_DB` + `DB_SMOKE=1` 选择，不再直接传 `DATABASE_URL`。pg 那一行是添加成员（F9）的真正验证。

```bash
npx tsx --test tests/concurrent-register.test.ts
TEST_DB=pg DB_SMOKE=1 npx tsx --test tests/concurrent-register.test.ts      # 127.0.0.1:5433
TEST_DB=mysql DB_SMOKE=1 npx tsx --test tests/concurrent-register.test.ts   # 127.0.0.1:3307
```
Expected: 三方言均 PASS，4 条用例全绿

- [ ] **Step 5: 提交**

```bash
git add tests/concurrent-register.test.ts && git commit -F- -- server/auth.ts server/api.ts server/oauth.ts tests/concurrent-register.test.ts <<'EOF'
fix(auth): check-then-act 改为依赖唯一约束，并发注册回到 409 而非 500

异步化后 transaction() 失去"事件循环阻塞"这层隐形保护，而 BEGIN
IMMEDIATE 在 pg/mysql 无等价物。先 SELECT 再 INSERT 的写法在并发下两个
事务都会读到"邮箱不存在"，UNIQUE 约束兜住数据但错误退化成 500。

改为直接 INSERT、捕获唯一键冲突翻译回 409——让数据库的约束做裁决，应用
层只负责把错误翻译回业务语义。不用 SELECT FOR UPDATE（sqlite 不支持，
会重新引入方言分支）。三方言均有并发测试覆盖。

添加成员改为 insert().orIgnore() 再 SELECT：pg 上捕获冲突后在同一事务里
继续查询必然 25P02，而给第二个工作空间加已存在用户是正常业务。
takePendingAuth 以 DELETE 的影响行数判定谁消费了 state，并发重放只有
一方成功。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 10: 并发上限的槽位预留

> （2026-09-24 预检修正，Ruling O / S）本任务的代码片段、行号与消费者表已对照当前 `server/studio/wiring.ts` 与 `server/studio/tools.ts` 重写：
> - 预留占位改用 **deferred Promise**（沿用 `tools.ts:999-1004` 的现有先例），**不放宽 `harnessRuns` 的类型、不用字符串占位**——字符串会让 `drainHarnessRuns` 的 `Promise.allSettled` 把占位当成已落定、停机时提前返回（N7）。`server/studio/concurrency.ts` 因此不改。
> - `harnessTopLevelRuns.add` 与 finally 里的 `harnessTopLevelRuns.delete` / `harnessCancelReasons.delete` **原样保留**（F6）。原片段整段替换 runWithHarness 却漏了它们，照抄会让 584fa91 的限制 H 修复退回去：早到的取消又被静默丢弃。
> - `call_agent` 的占位提前到并发检查（`tools.ts:960`）之后、两次 INSERT（`:965` sessions、`:982` runs）之前。
> - 行号：wiring 检查在 :349、事务在 :353（互斥语句 :356）、登记在 :374/:384；tools 检查在 :960，登记在 :999-1004，释放在 :1276-1277（N15）。消费者表去掉已删除的 `liveRuns`，补上 `drainHarnessRuns` / `whenRunSettles`。
> - 测试夹具来自 Task 12A（F5 已随执行顺序修正解决）。

spec §6.3 第三类。`studio/wiring.ts:349` 与 `studio/tools.ts:960` 的全局并发上限是
**纯内存聚合判断**（`totalRunCount() = harnessRuns.size`），数据库约束
表达不了「同一时刻至多 12 个在途运行」这种跨行条件，所以 Task 9 的「让约束做裁决」
这条路在这里走不通。

它现在安全，靠的是从检查到登记之间**一个 `await` 都没有**：

| 行 | 内容 | 本计划改动后 |
|---|---|---|
| 341–348 | `ownSession` / `resource` / `resourceSecret` | Task 6 改成 async → 出现 await（在检查之前，无害） |
| 349 | `totalRunCount() >= MAX_CONCURRENT_RUNS` 检查 | 不变 |
| 353–372 | `transaction(() => { … })`，内含 :356 的会话互斥 UPDATE 与 runs INSERT | Task 6 改成 async → **出现 await** |
| 374 | `harnessTopLevelRuns.add(runId)` | 提前到检查之后同一 tick |
| 384 | `harnessRuns.set(runId, driving)` 登记槽位 | 占位提前到检查之后同一 tick，此处替换为真正的驱动 Promise |

第 353 行变成让出点后，两个并发请求可以都在 `totalRunCount() === 11` 时通过检查，
双双登记，实际跑出 13 个运行。**没有任何约束会报错**，只是上限静默失效。

**Files:**
- Modify: `server/studio/wiring.ts:334-387`（`runWithHarness`）、`server/studio/tools.ts:960-1004`（`call_agent` 的检查、两次 INSERT 与占位）
- Test: `tests/concurrency-limit.test.ts`

**Interfaces:**
- Consumes: `totalRunCount` / `MAX_CONCURRENT_RUNS` / `harnessRuns` / `drainHarnessRuns`（`server/studio/concurrency.ts`，**不改其导出与类型**）、Task 12A 的 `setupTestDb` / `teardownTestDb` / `seedWorkspace`
- Produces: 无新导出；`harnessRuns` 仍是 `Map<string, Promise<void>>`，占位期间的值是一个在运行落定（或预留失败）时 resolve 的 deferred Promise

- [ ] **Step 1: 写失败的测试**

```ts
// tests/concurrency-limit.test.ts
import test, { before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("concurrency");
const { harnessRuns, totalRunCount, MAX_CONCURRENT_RUNS, drainHarnessRuns } =
  await import("../server/studio/concurrency.ts");
const { runWithHarness, whenRunSettles } = await import("../server/studio/wiring.ts");
const store = await import("../server/store.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Sessions } = await import("../server/db/entities.ts");

let ctx: any, agentId = "";
const fillers: string[] = [];
async function seedSession(sid: string) {
  await repo(Sessions).insert({ id: sid, workspaceId: ctx.workspaceId, agentId, name: sid,
    archived: 0, activeRun: null, createdAt: Date.now(), updatedAt: Date.now() } as any);
}
before(async () => {
  ({ ctx } = await seedWorkspace());
  // demo provider：不需要 API Key，runWithHarness 会一路走到并发检查
  agentId = (await store.addResource(ctx, "agent" as any, "A", { providerId: "demo" } as any)).id;
  for (const s of ["sess_a", "sess_b", "sess_busy"]) await seedSession(s);
});
afterEach(() => { for (const f of fillers.splice(0)) harnessRuns.delete(f); });
after(async () => { await drainHarnessRuns(2000); harnessRuns.clear(); await teardownTestDb(); });

function fillTo(n: number) {
  for (let i = totalRunCount(); i < n; i++) {
    const f = `filler_${i}`; fillers.push(f);
    harnessRuns.set(f, new Promise<void>(() => {}));
  }
}

test("并发发起时不会突破 MAX_CONCURRENT_RUNS", async () => {
  fillTo(MAX_CONCURRENT_RUNS - 1);   // 占满 11 个槽位，留最后一个
  // 两个请求同时抢最后一个槽位：必须恰好一个成功、一个 429
  const results = await Promise.allSettled([
    runWithHarness(ctx, agentId, "sess_a", "hi"),
    runWithHarness(ctx, agentId, "sess_b", "hi"),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  // （2026-09-24 预检修正，Ruling Q/O）不只看 totalRunCount 上界：必须恰好一成一败，
  // 且失败的那个是 429——否则"两个都 500"（F2 那种事务踩踏）也能满足 <= 上界
  assert.equal(ok.length, 1, JSON.stringify(results.map((r) => r.status === "rejected" ? String(r.reason) : "ok")));
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason?.status, 429, "失败的一方必须是 429");
  assert.ok(totalRunCount() <= MAX_CONCURRENT_RUNS,
    `并发上限被突破：totalRunCount()=${totalRunCount()} > ${MAX_CONCURRENT_RUNS}`);
  await whenRunSettles((ok[0] as PromiseFulfilledResult<any>).value.runId);
});

test("预留期间 whenRunSettles 返回可等待的 Promise，drainHarnessRuns 不会提前返回", async () => {
  const p = runWithHarness(ctx, agentId, "sess_a", "hi");
  // runWithHarness 在检查之前有 await（ownSession 等），先让它走到同步预留点
  let rid: string | undefined;
  for (let i = 0; i < 50 && !rid; i++) {
    await new Promise((r) => setImmediate(r));
    rid = [...harnessRuns.keys()].find((k) => !k.startsWith("filler_"));
  }
  assert.ok(rid, "应已在 harnessRuns 里登记占位");
  const w = whenRunSettles(rid!);
  assert.ok(w instanceof Promise, "占位必须是 Promise，不能是其它值");
  const { runId } = await p;
  await w;   // 运行落定时占位随之 resolve
  assert.equal(harnessRuns.has(runId), false);
});

test("会话互斥失败（409）时释放预留的槽位", async () => {
  await repo(Sessions).update({ id: "sess_busy" }, { activeRun: "run_someone_else" } as any);
  const before = totalRunCount();
  await assert.rejects(runWithHarness(ctx, agentId, "sess_busy", "hi"), (e: any) => e.status === 409);
  assert.equal(totalRunCount(), before, "失败路径必须释放预留，否则槽位泄漏");
});

test("call_agent 子运行在占位状态下父运行被中止，totalRunCount() 回落", async () => {
  // 依 tests/studio-tools.test.ts 里现有的 call_agent 夹具搭建父/子 Agent；
  // 在子运行已占位、lane 尚未建好时对父运行 abortRunCascade，断言 totalRunCount()
  // 回落到中止前的值。具体搭建方式以 studio-tools 的现有用例为准。
});
```

> 最后一条是占位：实现时按 `tests/studio-tools.test.ts` 现有的 call_agent 用例补全，**不得留空提交**。若 `runWithHarness` 在并发检查之前就因资源不存在而抛错，测试就验不到目标行为——实现时先确认请求确实走到了 `wiring.ts:349` 的检查（可临时加日志确认，提交前删掉）。

- [ ] **Step 2: 跑测试确认失败**

Run: `npx tsx --test tests/concurrency-limit.test.ts`
Expected: FAIL，第一条两个请求都成功（`totalRunCount()` 变成 13），或第二条找不到占位。**核实失败原因不是 F2 那种事务踩踏**（Task 4B 已落地时不应出现 `cannot start a transaction within a transaction`）。

- [ ] **Step 3: 实现槽位预留**

```ts
// server/studio/wiring.ts —— runWithHarness（对照当前 :334-387 改写）
export async function runWithHarness(
  ctx: Context,
  agentId: string,
  sessionId: string,
  input: string,
): Promise<{ runId: string; status: string }> {
  requireEdit(ctx);
  const session = await ownSession(ctx, sessionId);
  if (session.archived) fail(409, "请先取消归档再继续会话");
  const agent = (await resource(ctx, agentId, "agent")) as Resource<AgentConfig>;
  const cfg = agent.data;
  if (cfg.providerId !== "demo") {
    const p = await resource(ctx, cfg.providerId, "provider");
    if (!(await resourceSecret(ctx, p.id))) fail(400, "该模型连接尚未设置 API Key");
  }

  // ↓ 从检查到预留必须在同一个同步区间内完成：中间任何一个 await 都会让第二个并发
  // 请求在槽位已被占用的情况下仍然读到旧的 totalRunCount（spec §6.3 第三类）。
  // 改造前这段天然原子（transaction 是同步的），异步化后必须显式预留。
  if (totalRunCount() >= MAX_CONCURRENT_RUNS)
    fail(429, "当前运行数量已达上限，请稍后重试");
  const runId = id("run");
  // 占位是 deferred Promise（与 tools.ts call_agent 的先例一致），不是特殊值：
  // whenRunSettles / drainHarnessRuns 拿到它都能正确等待，运行落定或预留失败时 resolve。
  let releaseSlot: () => void = () => {};
  harnessRuns.set(runId, new Promise<void>((resolve) => { releaseSlot = resolve; }));
  // 与占位同一 tick 登记为在途顶层运行：lane 建好之前到达的取消靠这张表认出来
  //（限制 H 的修复，584fa91）。
  harnessTopLevelRuns.add(runId);
  // ↑ 以上不得有 await

  const release = () => {
    harnessRuns.delete(runId);
    harnessTopLevelRuns.delete(runId);
    // driveStudioRun 的 finally 已经删过一次；这里兜住在那之后、收尾落库期间
    // 到达的取消重新写入的那一条，否则会永久留在表里。
    harnessCancelReasons.delete(runId);
    releaseSlot();
  };

  try {
    await transaction(async () => {
      // 单条条件更新的原子性来自语句本身，与事件循环无关，三方言一致（spec §6.3 第一类）
      const changed = await repo(Sessions)
        .createQueryBuilder().update()
        .set({ activeRun: runId, updatedAt: now() })
        .where("id = :sid AND workspaceId = :ws AND activeRun IS NULL",
          { sid: sessionId, ws: ctx.workspaceId })
        .execute();
      if (!changed.affected) fail(409, "这个会话正在运行，请等待完成或停止当前任务");
      await repo(Runs).insert({
        id: runId, workspaceId: ctx.workspaceId, sessionId, status: "running",
        mode: cfg.providerId === "demo" ? "demo" : "live",
        snapshot: JSON.stringify(agent), createdAt: now(),
      } as any);
    });
  } catch (e) {
    release();   // 预留必须在每条失败路径上释放，否则槽位泄漏
    throw e;
  }

  const driving = driveStudioRun(ctx, runId, sessionId, agent, input).finally(release);
  harnessRuns.set(runId, driving);   // 用真正的驱动 Promise 替换占位

  return { runId, status: "running" };
}
```

`server/studio/tools.ts` 的 `call_agent`：把 `:999-1004` 的占位整段**上移**到 `:960` 的并发检查之后、`:965` 的 sessions INSERT 之前；两次 INSERT 改 async 后包一层 try/catch，失败时释放占位再抛：

```ts
        if (totalRunCount() >= MAX_CONCURRENT_RUNS)
          fail(429, "当前运行数量已达上限，请稍后重试");

        const childSessionId = id("session");
        const childRunId = id("run");
        // 占位紧跟检查、同一 tick（原先在两次 INSERT 之后——INSERT 改 async 后那就成了
        // 检查与登记之间的让出点）。释放仍在下方 try 的 finally 里（:1276-1277）。
        let releaseChildSlot: () => void = () => {};
        harnessRuns.set(childRunId, new Promise<void>((resolve) => { releaseChildSlot = resolve; }));
        try {
          await repo(Sessions).insert({ /* …原 :965 的列 */ } as any);
          await repo(Runs).insert({ /* …原 :982 的列 */ } as any);
        } catch (e) {
          harnessRuns.delete(childRunId);
          releaseChildSlot();
          throw e;
        }
```

原 `:994-998` 关于"占位 Promise 只用于计数、不代表可被 whenRunSettles 等待"的注释随占位一起上移，内容不变。

- [ ] **Step 4: 核对 `harnessRuns` 的所有消费者**

值类型没有放宽，`tsc` 不会报任何新错误——正因如此，每个消费者都要人工确认它对"占位期间的 deferred Promise"行为正确：

```bash
grep -rn "harnessRuns\|harnessTopLevelRuns\|harnessCancelReasons" --include="*.ts" server tests
```

已知消费者（2026-09-24 对照当前代码，实现时仍需 grep 复核有无新增）：

| 消费者 | 位置 | 占位期间的行为 |
|---|---|---|
| `totalRunCount()` | `studio/concurrency.ts:29` | 只数 `size`，把占位计入——这正是占位的目的 ✅ |
| `whenRunSettles(runId)` | `studio/wiring.ts:65` | 返回占位 Promise；它在运行落定（`release`）时 resolve，语义与驱动 Promise 一致 ✅ |
| `drainHarnessRuns(graceMs)` | `studio/concurrency.ts:110`（`server/index.ts:142` 停机时调用） | 对每个 key 调 `abortRunCascade`（占位期间无 lane，幂等无害），再 `Promise.allSettled(values)`——占位未 resolve，**不会提前返回** ✅ |
| `cancelStudioRun` / `steerStudioRun` | `studio/wiring.ts:264-276`、`:469` | 判的是 `harnessTopLevelRuns` / `harnessRunLanes`，不读 `harnessRuns`。`harnessTopLevelRuns.add` 已提前到占位同一 tick，早到的取消会被记下 ✅ |
| `abortRunCascade` | `studio/concurrency.ts:75` | 遍历 `cascadeLanes` / `cascadeParent`，不读 `harnessRuns` ✅ |
| `call_agent` 子运行 | `studio/tools.ts:999-1004`（上移后紧跟 :960）、释放 `:1276-1277` | 自己登记/释放，见下方警告 |

> **`call_agent` 的占位泄漏风险（必须覆盖）**：子运行的释放写在 `finally` 里，而那个
> `finally` **只有子运行自己的 `drive()` 落定后才会跑**。父运行终止时不会让它落定——
> 这正是 `abortRunCascade` 存在的原因（见 `studio/concurrency.ts` 顶部注释关于"孤儿子
> 运行导致槽位泄漏"的那段）。占位上移后，从占位到进入 `try`（两次 INSERT）、以及进入
> `try` 到 `cascadeLanes.set`（`:1099`）之间，子运行都还没有 lane，父运行的级联中止
> 触达不到它。**这段窗口里被父运行连带中止的路径要一并释放**，否则占位永远不被
> resolve 也不被删除，槽位永久泄漏，表现是反复触发后全新的合法运行开始收到 429。
>
> 对应测试：Step 1 的最后一条——子运行处于占位状态时中止父运行，断言 `totalRunCount()`
> 回落到中止前的值。

- [ ] **Step 5: 跑测试确认通过**

```bash
npx tsx --test tests/concurrency-limit.test.ts
npx tsx --test tests/studio-wiring.test.ts tests/studio-tools.test.ts tests/graceful-shutdown.test.ts   # 限制 H、call_agent、停机 drain 不回归
npm run check
```
Expected: PASS；`tsc` 零错误

- [ ] **Step 6: 提交**

```bash
git add tests/concurrency-limit.test.ts && git commit -F- -- server/studio/wiring.ts server/studio/tools.ts tests/concurrency-limit.test.ts <<'EOF'
fix(studio): 并发上限改为同步预留槽位，异步化后不再静默超限

MAX_CONCURRENT_RUNS 是纯内存聚合判断（harnessRuns.size），数据库约束表达
不了"同一时刻至多 12 个在途运行"这种跨行条件，所以 auth.ts 那条"让约束
做裁决"的路子在这里走不通。

它原本安全靠的是检查（wiring.ts:349）到登记（:384）之间一个 await 都
没有——transaction 当时是同步的。transaction 与 store 函数改成 async 后，
第 353 行成了让出点，两个并发请求会同时通过检查、跑出 13 个运行，且没有
任何约束会报错，只是上限静默失效。

改为检查通过后在同一个 tick 内写入 deferred Promise 占位（沿用 call_agent
的先例），并同时登记 harnessTopLevelRuns；驱动 Promise 就绪后替换，失败
路径一律释放并 resolve 占位。harnessRuns 类型不变，whenRunSettles 与
drainHarnessRuns 在占位期间照常正确等待。call_agent 的占位提前到两次
INSERT 之前。

Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 11: 存量 sqlite 的 `seq` 改造

**Files:**
- Create: `server/db/migrations/1758000001000-MessageAuditSeq.ts`
- Modify: `server/db/data-source.ts`（:7 之后补 import、:38 `migrations` 数组加一项、:43-52 sqlite 分支在 `runMigrations()` 前加 WAL checkpoint）
- Test: `tests/db-migration-seq.test.ts`

> （2026-09-24 预检修正，Ruling N）四处修正：
> 1. **注册迁移（F3）**：原 Files 与提交路径都没有 `data-source.ts`，而迁移不注册就不会跑（Ruling A 已把这件事分配给本任务）。
> 2. **`messages_new` 补回两个级联外键（F4）**：存量表（`store.ts:39`）与基线（`Baseline.ts:163-164` 的 `fk(...)`）都有 `workspaceId→workspaces`、`sessionId→sessions` 的 `ON DELETE CASCADE`；丢了它们，每个升级上来的库删除会话都会留下孤儿消息，升级库与新库的结构从此分叉。
> 3. **`store.ts:55-77` 的 `addColumn` 旧库升级段移入本迁移的 sqlite 分支（N6）**：基线只建缺失的表、从不给已存在的表加列；Task 6 要删掉 store.ts 里的那一段，必须先在这里接住。幂等：列已存在则跳过。
> 4. **备份前先 `PRAGMA wal_checkpoint(TRUNCATE)`（N10）**：WAL 模式下只拷主文件会漏掉 WAL 里已提交的数据（真实库旁边就挂着一个活的 `-wal`）。checkpoint 放在 `initDb()` 里 `runMigrations()` 之前——那时没有打开的事务，checkpoint 才能完整；迁移的 `up()` 已经在事务里，在那里做不完整。Step 5 演练改用 `sqlite3 .backup`。
>
> 实测更正（读 `node_modules/typeorm/migration/MigrationExecutor.js:214-216` 与 `BetterSqlite3QueryRunner.js:58-61`）：TypeORM 在开迁移事务**之前**调 `beforeMigration()`，better-sqlite3 驱动在那里执行 `PRAGMA foreign_keys = OFF`，提交后 `afterMigration()` 再打开。所以迁移期间外键检查是**关着的**（DROP/RENAME 不会触发级联），迁移结束后立即恢复。测试夹具仍须先插父行：迁移后外键已开，第 4 条用例的新 INSERT 需要父行存在。

**Interfaces:**
- Consumes: Task 5 的基线
- Produces: 迁移类 `MessageAuditSeq1758000001000`，已在 `data-source.ts` 注册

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

// 造旧结构的库：DDL 照抄 store.ts 旧版（messages 带两个级联外键、TEXT 主键、无 seq，
// 顺序权威是 rowid；sessions / actions 早于 addColumn 那 7 列）。
// 三条 createdAt 完全相同——这正是只能靠 rowid 分辨顺序的情形。
// 先插父行（2026-09-24 预检修正，Ruling N）：迁移后外键是开着的，第 4 条用例要用。
const legacy = new DatabaseSync(join(dir, "studio.sqlite"));
legacy.exec(`
  PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE workspaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,createdAt INTEGER NOT NULL,settings TEXT NOT NULL DEFAULT '{}',secret TEXT);
  CREATE TABLE sessions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,agentId TEXT NOT NULL,name TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,activeRun TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE runs(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,status TEXT NOT NULL,mode TEXT NOT NULL,snapshot TEXT NOT NULL,inputTokens INTEGER NOT NULL DEFAULT 0,outputTokens INTEGER NOT NULL DEFAULT 0,turns INTEGER NOT NULL DEFAULT 0,toolCalls INTEGER NOT NULL DEFAULT 0,error TEXT,createdAt INTEGER NOT NULL,finishedAt INTEGER);
  CREATE TABLE actions(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL,runId TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,toolCallId TEXT NOT NULL,name TEXT NOT NULL,args TEXT NOT NULL,status TEXT NOT NULL,result TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
  CREATE TABLE messages(id TEXT PRIMARY KEY,workspaceId TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,sessionId TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,runId TEXT NOT NULL,role TEXT NOT NULL,content TEXT NOT NULL,data TEXT NOT NULL,createdAt INTEGER NOT NULL);
  INSERT INTO workspaces(id,name,createdAt) VALUES('ws1','W',1700000000000);
  INSERT INTO sessions(id,workspaceId,agentId,name,createdAt,updatedAt) VALUES('s1','ws1','a1','S',1700000000000,1700000000000);
`);
const ins = legacy.prepare(
  "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)",
);
for (const [i, id] of ["m_first", "m_second", "m_third"].entries())
  ins.run(id, "ws1", "s1", "r1", "user", `第${i + 1}条`, "{}", 1700000000000);
// 故意不 checkpoint 就关闭之外再留一笔在 WAL 里：用第二个连接写入且不关闭，
// 模拟真实库旁边挂着活 -wal 的情形——备份必须包含这一行
const walWriter = new DatabaseSync(join(dir, "studio.sqlite"));
walWriter.exec("PRAGMA wal_autocheckpoint=0");
walWriter.prepare(
  "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES(?,?,?,?,?,?,?,?)",
).run("m_wal", "ws1", "s1", "r1", "user", "WAL里的", "{}", 1700000000000);
legacy.close();

const { initDb, closeDb, getDataSource } = await import("../server/db/data-source.ts");
await initDb();
walWriter.close();
after(async () => { await closeDb(); });

test("seq 继承原 rowid，同毫秒的历史顺序完全保留", async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT id, seq FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.id), ["m_first", "m_second", "m_third", "m_wal"]);
  assert.deepEqual(rows.map((r) => Number(r.seq)), [1, 2, 3, 4]);
});

test("正文一字未改", async () => {
  const rows: any[] = await getDataSource().query(
    "SELECT content FROM messages ORDER BY seq",
  );
  assert.deepEqual(rows.map((r) => r.content), ["第1条", "第2条", "第3条", "WAL里的"]);
});

test("迁移前自动留了备份，且包含 WAL 里已提交的行", () => {
  const bak = join(dir, "studio.sqlite.pre-seq.bak");
  assert.ok(existsSync(bak), "必须有迁移前备份");
  // （2026-09-24 预检修正，Ruling N / N10）只拷主文件会漏掉 WAL 里的 m_wal
  const b = new DatabaseSync(bak, { readOnly: true });
  const n = (b.prepare("SELECT COUNT(*) c FROM messages").get() as any).c;
  b.close();
  assert.equal(Number(n), 4, "备份必须包含 WAL 里已提交的数据");
});

test("重建后的 messages 保留两个级联外键（F4）", async () => {
  const fks: any[] = await getDataSource().query("PRAGMA foreign_key_list(messages)");
  assert.equal(fks.length, 2);
  assert.deepEqual(fks.map((f) => `${f.from}->${f.table}:${f.on_delete}`).sort(),
    ["sessionId->sessions:CASCADE", "workspaceId->workspaces:CASCADE"]);
  const bad: any[] = await getDataSource().query("PRAGMA foreign_key_check(messages)");
  assert.equal(bad.length, 0);
});

test("旧库缺的 7 列已幂等补上（原 store.ts addColumn 段，N6）", async () => {
  const cols = async (t: string) =>
    ((await getDataSource().query(`PRAGMA table_info(${t})`)) as any[]).map((c) => c.name);
  const actions = await cols("actions"), sessions = await cols("sessions");
  for (const c of ["decidedBy", "reason"]) assert.ok(actions.includes(c), `actions 缺 ${c}`);
  for (const c of ["storagePath", "activeBranch", "lastPreview", "needsResume", "migratedAt"])
    assert.ok(sessions.includes(c), `sessions 缺 ${c}`);
});

test("新插入的行 seq 继续自增且不与历史冲突", async () => {
  await getDataSource().query(
    "INSERT INTO messages(id,workspaceId,sessionId,runId,role,content,data,createdAt) VALUES('m_new','ws1','s1','r1','user','新','{}',1700000000001)",
  );
  const rows: any[] = await getDataSource().query("SELECT id,seq FROM messages ORDER BY seq");
  assert.equal(rows.at(-1).id, "m_new");
  assert.ok(Number(rows.at(-1).seq) > 4);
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

    // 原 store.ts:55-77 的 addColumn 旧库升级段，移到这里（2026-09-24 预检修正，
    // Ruling N / N6）。基线只建缺失的表、从不给已存在的表加列，Task 6 删掉 store.ts
    // 那一段之后，早于这 7 列的存量库全靠这里接住。幂等：列已存在则跳过；
    // 表不存在（新库，基线刚按新结构建好）时 table_info 为空，也跳过。
    // 必须放在下面 `if (!todo.length) return` 之前——不需要 seq 重建的库也可能缺列。
    const addColumn = async (table: string, column: string, definition: string) => {
      const cols: any[] = await q.query(`PRAGMA table_info(${table})`);
      if (cols.length > 0 && !cols.some((c) => c.name === column))
        await q.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    };
    await addColumn("actions", "decidedBy", "TEXT");
    await addColumn("actions", "reason", "TEXT");
    await addColumn("sessions", "storagePath", "TEXT");
    await addColumn("sessions", "activeBranch", "TEXT");
    await addColumn("sessions", "lastPreview", "TEXT");
    await addColumn("sessions", "needsResume", "INTEGER NOT NULL DEFAULT 0");
    await addColumn("sessions", "migratedAt", "INTEGER");

    const needs = async (t: string) => {
      const cols: any[] = await q.query(`PRAGMA table_info(${t})`);
      return cols.length > 0 && !cols.some((c) => c.name === "seq");
    };
    const todo = (await Promise.all([
      (await needs("messages")) ? "messages" : null,
      (await needs("audit")) ? "audit" : null,
    ])).filter(Boolean) as string[];
    if (!todo.length) return;

    // 重建表是不可逆操作，动手前留一份完整备份（data/ 下已有 .bak 先例）。
    // 只拷主文件是安全的，前提是 initDb() 已在 runMigrations() 之前做过
    // PRAGMA wal_checkpoint(TRUNCATE)（见下方 data-source.ts 改动）：WAL 里已提交的
    // 数据此时已并入主文件；本事务自己的未提交改动在 WAL / 页缓存里，不在主文件。
    const cfg = resolveDbConfig();
    if (cfg.type === "better-sqlite3" && existsSync(cfg.database))
      copyFileSync(cfg.database, `${cfg.database}.pre-seq.bak`);

    if (todo.includes("messages")) {
      await q.query(`CREATE TABLE messages_new(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE, workspaceId TEXT NOT NULL, sessionId TEXT NOT NULL,
        runId TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
        data TEXT NOT NULL, createdAt INTEGER NOT NULL,
        FOREIGN KEY(workspaceId) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY(sessionId) REFERENCES sessions(id) ON DELETE CASCADE)`);
      // ↑ 两个级联外键与存量表（store.ts:39）、基线（Baseline.ts:163-164）一致（Ruling N / F4）。
      // 迁移期间 TypeORM 已把 foreign_keys 关掉（beforeMigration），DROP/RENAME 不触发级联。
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

`server/db/data-source.ts` 的改动（2026-09-24 预检修正，Ruling N / F3、N10）——注册迁移，并在迁移前做 WAL checkpoint：

```ts
// :7 之后
import { MessageAuditSeq1758000001000 } from "./migrations/1758000001000-MessageAuditSeq.ts";

// :38
    migrations: [Baseline1758000000000, MessageAuditSeq1758000001000],

// :43-52 sqlite 分支，chmod 之后、runMigrations() 之前
      // seq 迁移会 copyFileSync 主文件做备份；WAL 里已提交的数据必须先并回主文件，
      // 否则备份会漏掉它们。此时还没有打开的事务，checkpoint 才能做完整——迁移的
      // up() 已经在事务里，在那里做不完整（先例：scripts/migrate-sessions.ts:178）。
      const [ck] = await source.query("PRAGMA wal_checkpoint(TRUNCATE)");
      if (ck && Number(ck.busy) !== 0)
        throw new Error("sqlite WAL checkpoint 未完成（有其他连接占用），拒绝在不完整备份的前提下迁移");
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx tsx --test tests/db-migration-seq.test.ts tests/db-migration-baseline.test.ts tests/db-data-source.test.ts`
Expected: PASS，`db-migration-seq` 6 个用例全绿（2026-09-24 预检修正，Ruling N：新增外键与补列两条，备份条加了 WAL 断言）；基线与 data-source 测试不回归

- [ ] **Step 5: 对真实存量库演练**

> （2026-09-24 预检修正，Ruling N / N10）worktree 里没有 `data/`，原来的 `cp data/studio.sqlite` 找不到文件；而且真实库旁边挂着活的 `-wal`，只 `cp` 主文件会漏数据。真实库在**主检出**的 `data/studio.sqlite`，**只读**：用 `sqlite3 -readonly … ".backup …"` 取一份一致的副本，绝不在真实库上跑迁移、绝不 `cd` 到主检出。

```bash
# 在本 worktree 根目录执行。用 .backup 取真实库的一致副本（含 WAL），绝不直接跑生产库
REAL=/Users/nathan/Downloads/pi-agent-studio-local/data/studio.sqlite
TMP=$(mktemp -d)
sqlite3 -readonly "$REAL" ".backup '$TMP/studio.sqlite'"
sqlite3 -readonly "$REAL" "SELECT COUNT(*) FROM messages; SELECT COUNT(*) FROM audit;"   # 迁移前行数
DATA_DIR="$TMP" npx tsx -e '
  const { initDb, getDataSource, closeDb } = await import("./server/db/data-source.ts");
  await initDb();
  const ds = getDataSource();
  const n = await ds.query("SELECT COUNT(*) c FROM messages");
  const head = await ds.query("SELECT id,seq FROM messages ORDER BY seq LIMIT 3");
  console.log("messages 行数:", n[0].c);
  console.log("前三条:", head);
  console.log("audit 行数:", (await ds.query("SELECT COUNT(*) c FROM audit"))[0].c);
  console.log("messages 外键:", await ds.query("PRAGMA foreign_key_list(messages)"));
  console.log("外键违例:", await ds.query("PRAGMA foreign_key_check"));
  await closeDb();
'
```
Expected: messages / audit 行数与迁移前一致，`seq` 从 1 起连续，messages 有 2 条外键；`foreign_key_check` 若有违例，逐条记下（存量库可能本来就有孤儿行，迁移不制造也不修复它们）。**行数对不上就停下排查，不要继续。**

- [ ] **Step 6: 提交**

```bash
git add server/db/migrations/1758000001000-MessageAuditSeq.ts tests/db-migration-seq.test.ts && git commit -F- -- server/db/migrations/1758000001000-MessageAuditSeq.ts server/db/data-source.ts tests/db-migration-seq.test.ts <<'EOF'
feat(db): 存量 sqlite 的 messages/audit 加自增 seq，值继承原 rowid

sqlite 不允许 ALTER TABLE ADD COLUMN 带 AUTOINCREMENT，走标准的建新表 →
INSERT…SELECT rowid AS seq → DROP → RENAME，单事务完成，动手前自动备份
到 studio.sqlite.pre-seq.bak（备份前 initDb 先 wal_checkpoint(TRUNCATE)，
不漏 WAL 里已提交的数据）。重建后的 messages 保留两个级联外键。

store.ts 的 addColumn 旧库升级段移入本迁移的 sqlite 分支，幂等执行，
为 Task 6 删除它做准备。迁移已在 data-source.ts 注册。

测试用三条 createdAt 完全相同的消息覆盖关键场景——那正是只能靠 rowid
分辨顺序的情形，seq 继承后历史顺序逐条一致。

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

### Task 12: 测试夹具层与三方言参数化

11 个既有测试文件里 105 处直接 `db.prepare(...)`

> **`tests/runtime-parity.test.ts` 很可能不该改造，而该整体删除。** 这个文件整体的存在意义是比对新旧两条运行时路径；harness 迁移第 3 期删掉旧路径之后，它比对的对象就没了，改到能过等于给一个已经消失的契约续命。开始本任务前先确认它是否还在——**若已被删除，它在本任务的文件清单、`git commit` 路径列表和 105 这个计数里都要一并去掉。**同理适用于任何在等待期间被删除的测试文件。，全部假设同步 API + sqlite 方言。抽到夹具层，用例本身不再含 SQL。

> （2026-09-24 预检修正，Ruling M / R）Step 1（`tests/helpers/db.ts`）已移到 **Task 12A**，这里不再重复。本任务剩下的是：逐文件把测试里残留的 SQL / rowid 断言收进夹具、三方言脚本、sqlite 专属文件的跳过机制、三方言全量。Task 8 已按 Ruling M 把各测试改到能跑，本任务在其基础上清干净。上面那段关于 `runtime-parity.test.ts` 的提醒已经兑现：该文件已删除，从文件清单与提交路径中去掉（否则 pathspec 报 `did not match`，整条提交失败）；「105 处」按 `.prepare(` 口径重计为下列逐文件数字。

**Files:**
- Modify（`.prepare(` 计数）: `tests/studio-tools.test.ts`（45 处）、`tests/studio-wiring.test.ts`（38 处）、`tests/studio-approval.test.ts`（23 处）、`tests/migrate-sessions.test.ts`（13 处）、`tests/integration.test.ts`（8 处）、`tests/studio-events.test.ts`（8 处）、`tests/session-migration-read.test.ts`（6 处）、`tests/studio-sessions.test.ts`（4 处）、`tests/oauth-token-refresh.test.ts`（3 处）、`tests/unit.test.ts`（1 处）、`tests/artifact-kind.test.ts`（1 处）、`tests/studio-models.test.ts`（1 处）、`tests/studio-models-reasoning-retry.test.ts`（1 处）、`tests/studio-harness.test.ts`（1 处）
- Modify（sqlite 专属，非 sqlite 方言下 skip）: `tests/db-migration-baseline.test.ts`、`tests/db-migration-seq.test.ts`（`tests/migrate-sessions.test.ts` 已在上一行）
- Modify: `package.json` 的 `test` 脚本
- Modify（按需扩充）: `tests/helpers/db.ts`（Task 12A 已创建；若本任务需要新增夹具函数）

**Interfaces:**
- Consumes: Task 12A 的全部夹具（`testDialect` / `setupTestDb` / `teardownTestDb` / `seedWorkspace` / `seedUser` / `countRows` / `lastEventOfType` / `messagesOfSession`）、Task 4B 的 `repo` / `tx`
- Produces: `test:pg` / `test:mysql` / `test:all` 脚本

- [ ] **Step 1: 写夹具** —— 已移到 **Task 12A**（2026-09-24 预检修正，Ruling M）。开工前确认 `tests/helpers/db.ts` 与 `tests/helpers-db.test.ts` 已提交且全绿。

- [ ] **Step 2: 改造 `package.json` 的测试脚本**

> （2026-09-24 预检修正，Ruling R / F10）`node --test` 默认**多进程并行**跑测试文件，而 pg/mysql 下所有文件共用同一个库、每个都 `dropSchema`，会互相清掉对方的表——`test:pg` / `test:mysql` 必须 `--test-concurrency=1`。沿用 `DB_SMOKE=1` 显式确认开关（Task 12A 的夹具缺它会拒绝执行）。

```json
"test": "node --import tsx --test tests/*.test.ts",
"test:pg": "TEST_DB=pg DB_SMOKE=1 node --import tsx --test --test-concurrency=1 tests/*.test.ts",
"test:mysql": "TEST_DB=mysql DB_SMOKE=1 node --import tsx --test --test-concurrency=1 tests/*.test.ts",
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

> （2026-09-24 预检修正，Ruling R / F10、N12）
> - **遗留的 rowid 断言**：`tests/migrate-sessions.test.ts:165,182,268`、`tests/session-migration-read.test.ts:269`、`tests/studio-wiring.test.ts:1631`（events，换成按 `id` 排序）。前两个文件是 sqlite 专属（见下），rowid 可以保留，但要确认它们在非 sqlite 方言下被跳过。
> - **sqlite 专属文件在非 sqlite 方言下 skip**：`tests/db-migration-baseline.test.ts`、`tests/db-migration-seq.test.ts`、`tests/migrate-sessions.test.ts` 顶部加 `const sqliteOnly = { skip: testDialect() !== "sqlite" && "sqlite 专属" };`，每个 `test(...)` 传入该选项（或整个文件包进 `describe(..., sqliteOnly, ...)`）。`tests/session-migration-read.test.ts` 若依赖 `node:sqlite` 直连造旧库，同样处理。
> - **DATA_DIR 一律 mkdtemp**：不再有文件自己设 `DATA_DIR` 后直接 `import store`——统一走 `setupTestDb(label)`。

**逐文件推进，改完一个就跑一个**：
```bash
npx tsx --test tests/studio-events.test.ts
```

- [ ] **Step 4: 三方言全量**

> （2026-09-24 预检修正，Ruling R）pg/mysql 用本项目自己的容器与端口：pg 是 `pi-studio-pg`（127.0.0.1:5433，Task 4B Step 5 建立），mysql 是 `pi-studio-mysql`（127.0.0.1:3307，Task 1）。**5432 被别的项目的容器（`mastra-ai-lp-service-postgres-1`）占用，禁止连接或停止它。**

```bash
docker ps --format '{{.Names}}' | grep -E '^pi-studio-(pg|mysql)$'   # 两个都在才继续
npm test           # sqlite
npm run test:pg    # 127.0.0.1:5433，串行
npm run test:mysql # 127.0.0.1:3307，串行
```
Expected: 三者全绿；pg/mysql 下 sqlite 专属文件显示为 skipped 而非 failed

- [ ] **Step 5: 提交**

> （2026-09-24 预检修正，Ruling R / N12）pathspec 去掉已删除的 `runtime-parity.test.ts`，补上 oauth-token-refresh、studio-models-reasoning-retry、artifact-kind、unit 与两个 sqlite 专属 db 测试；`tests/helpers/db.ts` 已在 Task 12A 跟踪，不再 `git add`。若本任务没有改 `tests/helpers/db.ts`，把它从 pathspec 去掉也可以（未修改的已跟踪文件留在 pathspec 里无害）。

```bash
git commit -F- -- tests/helpers/db.ts tests/studio-tools.test.ts tests/studio-wiring.test.ts tests/studio-approval.test.ts tests/studio-events.test.ts tests/migrate-sessions.test.ts tests/studio-sessions.test.ts tests/session-migration-read.test.ts tests/integration.test.ts tests/oauth-token-refresh.test.ts tests/unit.test.ts tests/artifact-kind.test.ts tests/studio-models.test.ts tests/studio-models-reasoning-retry.test.ts tests/studio-harness.test.ts tests/db-migration-baseline.test.ts tests/db-migration-seq.test.ts package.json <<'EOF'
test: 测试用例不再含 SQL，三方言参数化

测试里残留的 db.prepare(...) 收进 tests/helpers/db.ts（Task 12A），用例
通过 seedWorkspace / messagesOfSession / countRows 等夹具函数取数据。
按 rowid 排序的断言换成按 seq / id；sqlite 专属文件在非 sqlite 方言下跳过。

TEST_DB 选方言，默认 sqlite 保持本地与 CI 零依赖；新增 test:pg /
test:mysql / test:all 脚本，pg/mysql 串行跑（共用一个库、各自 dropSchema）
并要求 DB_SMOKE=1 显式确认。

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

> （2026-09-24 预检修正，Ruling R）pg/mysql 只连本项目自己的 `pi-studio-pg`（5433）与 `pi-studio-mysql`（3307）；5432 属于别的项目，禁止连接或停止。`test:pg` / `test:mysql` 已内含 `DB_SMOKE=1` 与 `--test-concurrency=1`（Task 12 Step 2）。

```bash
npm run check        # tsc 零错误
npm test             # sqlite 全量
npm run test:pg      # postgres 全量
npm run test:mysql   # mysql 全量
npm run build        # 确认 esbuild 打包不因 TypeORM 失败
```
Expected: 五条全绿。**`npm run build` 失败通常意味着某处引入了装饰器或 `emitDecoratorMetadata` 依赖，回查而不是改 tsconfig。**

- [ ] **Step 5: 真实存量库端到端演练**

> （2026-09-24 预检修正，Ruling S / N11）原写法在 worktree 里 `cp data/studio.sqlite` 并直接 `npm run dev`：worktree 的 `./data` 是空的，「真实存量库端到端」实际什么都没验到；而对主检出的真实库直接跑又会就地迁移生产数据。改为用 `sqlite3 .backup` 取真实库（主检出 `data/studio.sqlite`，只读）的一致副本，`DATA_DIR` 指向副本再跑。副本目录里还要带上真实库同目录下 `sessions/`（JSONL 会话正文）、`skills/` 与 `.encryption-key`，否则历史会话与已存密钥读不出来——拷贝它们同样只读源目录。

```bash
# 在本 worktree 根目录执行，绝不 cd 到主检出
REAL_DIR=/Users/nathan/Downloads/pi-agent-studio-local/data
E2E=$(mktemp -d)
sqlite3 -readonly "$REAL_DIR/studio.sqlite" ".backup '$E2E/studio.sqlite'"
cp -R "$REAL_DIR/sessions" "$E2E/sessions"
cp -R "$REAL_DIR/skills" "$E2E/skills"
cp "$REAL_DIR/.encryption-key" "$E2E/.encryption-key"
DATA_DIR="$E2E" npm run dev
# 浏览器打开，确认：历史会话列表、某个会话的消息顺序、审计日志翻页、
# 已有 API Key 仍可用、Agent 能正常发起一次运行
# 确认 $E2E/studio.sqlite.pre-seq.bak 已生成（seq 迁移在副本上跑过）
```

- [ ] **Step 6: 提交**

> （2026-09-24 预检修正，Ruling S）`docs/DATABASE.md` 是新建文件，必须先 `git add`（同 Task 6）。

```bash
git add docs/DATABASE.md && git commit -F- -- .env.example README.md docs/ARCHITECTURE.md docs/DATABASE.md <<'EOF'
docs: 补多数据库配置说明与三方言验收步骤

Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>
EOF
```

---

## 自查记录

**spec 覆盖**：§3 配置→Task 2；§4 实体与列类型→Task 1/3；§5.1 五处方言 SQL→Task 8；§5.2 rowid→Task 3（新库）+ Task 11（存量）；§6.1 truthy 陷阱→Task 8 Step 1/4 的核对清单；§6.2 改造顺序→Task 8 Step 2；§6.3 前两类 check-then-act→Task 9，第三类并发上限→Task 10；§7 存量迁移→Task 5 + Task 11；§8 测试→Task 12；§8.3 mysql 容器→Task 1 Step 2；§8.4 七项重点回归→分散在 Task 6/7/9/10/11 的用例中。

**已知的跨任务命名一致性**：`initDb` / `closeDb` / `repo` / `tx` / `getDataSource` / `isUniqueViolation`（Task 4 定义，Task 5–11 使用）；实体常量 `Users` / `Resources` / `Messages` 等（Task 3 定义，Task 5–11 使用）；`seq` 列名（Task 3 定义，Task 7 `auditEntries`、Task 11 迁移、Task 12 `messagesOfSession` 统一使用）。

**两处待实现时确认的细节**（已在对应任务中标注，不是占位符）：Task 1 的 mysql 列类型实测结论可能简化 Task 3 的 `bigText` 处理；Task 9 的 `auth.register` 实际导出签名以 `server/auth.ts` 为准。
