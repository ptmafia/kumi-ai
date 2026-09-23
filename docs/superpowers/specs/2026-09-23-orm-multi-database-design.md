# Pi Studio 持久层设计：引入 ORM，一份定义支持 sqlite / mysql / postgres

**日期：** 2026-09-23
**状态：** 待评审
**目标：** 用一份实体定义同时支持三种数据库，默认 sqlite 零配置，通过环境变量切换到 mysql 或 postgres

---

## 1. 背景

### 1.1 现状

持久层是 `node:sqlite` 的 `DatabaseSync`，全部裸 SQL，15 张表的建表语句压在 `server/store.ts` 顶部一个 `db.exec()` 里。

| 范围 | 规模 |
|---|---|
| `server/` 的 SQL 调用点 | **84 处**（`runtime.ts` 18、`store.ts` 17、`api.ts` 15、`studio/approval.ts` 8、`auth.ts` 7、`oauth.ts` 5、`studio/wiring.ts` 3、`studio/tools.ts` 3、`index.ts` 3、`studio/sessions.ts` 2、`seed.ts` 2、`skills.ts` 1） |
| `tests/` 直接操作 `db` | **105 处**，跨 11 个测试文件 |
| `transaction()` 同步回调 | 6 处 |
| 表数量 | 15 |
| 存量数据 | `data/studio.sqlite`，2.2MB 真实数据 |

### 1.2 本次要解决的问题

只支持 sqlite。部署到需要 mysql 或 postgres 的环境时无路可走，而 `DatabaseSync` 是**同步 API**，与这两者的异步驱动在接口形态上不兼容，无法靠加一层适配绕过。

### 1.3 核心诉求

**一份实体定义，多种数据库。** 这是选型的首要标准，其余（贴近现有 SQL 风格、打包体积、迁移工具链成熟度）都是次要。

### 1.4 明确不在本次范围

- **会话正文存储**：JSONL + `migratedAt` 标记 + `storagePath` 等 4 个派生列是 harness 迁移刚交付的设计（见 `2026-09-21-harness-migration-design.md` §4.1），本次只换持久层，不动那套设计。
- **表结构优化**：时间戳不改成原生 `timestamp`、布尔不改语义，一切服从「存量数据无缝延续」。唯一的结构改动是 §5.2 的 `seq` 列，那是跨方言正确性的硬需求，不是优化。
- **连接池调优、读写分离、分库分表**：本次只做单库多方言。

---

## 2. 选型

### 2.1 判定标准与结果

「一份定义跑多库」是硬标准。按此逐个核实（2026-09-23 查证）：

| ORM | 版本 | 一份定义跑多库 | 依据 |
|---|---|---|---|
| **Drizzle** | 0.45.3 | **✗** | schema 方言绑定，`sqliteTable` / `pgTable` / `mysqlTable` 是三套独立构造器 |
| **Prisma** | 8.0.0-rc.15（7.10 稳定） | **✗** | `datasource.provider` 必须是字面量，**不支持 `env()`**；官方在 issue #1487 明确表态不做 |
| **TypeORM** | 1.1.1 | **✓** | 一套 entity，`DataSource({ type })` 运行时选驱动 |
| **MikroORM** | 7.2.1 | **✓** | 一套 entity，驱动包分离，平台差异由 ORM 生成对应 SQL |
| **Sequelize** | 6.37.8 | ✓ | 一套 model + `dialect` 配置；TS 类型推导弱，v7 长期未稳 |

**Prisma 也不满足**这一点容易被误判——provider 写死在 schema 里，切库要改文件重新 `generate`，与「一份配置」是两回事。

### 2.2 决定：TypeORM 1.x + `EntitySchema`

真正的候选只有 TypeORM 和 MikroORM。选 TypeORM，三个理由：

1. **装饰器会直接搞挂现有构建。** 项目用 `esbuild --bundle` 打包（`package.json` 的 `build` 脚本），而 **esbuild 不支持 `emitDecoratorMetadata`**；`tsconfig.json` 也未开启任何 decorator 选项。TypeORM 的 `EntitySchema` 是纯对象声明 API，完全绕开该问题，也贴合本项目无装饰器的函数式风格。
2. **MikroORM 的 Unit of Work 会改变写入语义。** 它要 `em.flush()` 才落库，而现有代码是「写了就落」的命令式风格——`audit()` 靠 try/catch 吞异常保证不打断请求、`transaction()` 是同步块、`contextForApiKey()` 顺手更新 `lastUsedAt`，全部建立在立即写入的假设上。TypeORM 的 Repository 立即写入，迁移时语义不变。
3. TypeORM 1.0（2026-06）重启维护，且原生改用 **better-sqlite3 + mysql2**，正好是本项目需要的三个驱动。

**`EntitySchema` API 形态**（已查证）：

```ts
new EntitySchema<T>({
  name: "...",
  columns: { id: { type: String, primary: true, length: 255 }, ... },
  indices: [{ name: "...", unique: true, columns: ["..."] }],
  relations: { ... },
})
// → new DataSource({ type, entities: [XSchema] })
// → dataSource.getRepository<T>(XSchema)
```

---

## 3. 配置

### 3.1 单一环境变量，天然互斥

```
（不配置）                                             → sqlite，${DATA_DIR}/studio.sqlite
DATABASE_URL=file:./data/studio.sqlite                → better-sqlite3
DATABASE_URL=postgres://user:pw@localhost:5432/studio → postgres
DATABASE_URL=mysql://user:pw@localhost:3306/studio    → mysql
```

用**单变量**实现互斥，而不是 `DB_DIALECT` + 多套分离的 host/port/user 变量。后者配得出「声明 mysql 却填了 pg 参数」的矛盾状态；单变量物理上不可能出现两个方言同时生效。

**scheme 不认识就启动即失败**，不静默回退 sqlite——静默降级会让生产环境误以为在用 pg，是比启动失败严重得多的故障模式。

### 3.2 目录

```
server/db/
  config.ts       解析 DATABASE_URL → DataSourceOptions；无配置时给 sqlite 默认值
  entities.ts     15 张表的 EntitySchema —— 唯一的表结构真相源
  data-source.ts  建 DataSource、导出 repository 取用与 tx()
  migrations/     TypeORM migration 文件
```

`server/store.ts` **保留全部现有导出**（`authorize` / `resource` / `resources` / `addResource` / `updateResource` / `ownSession` / `ownRun` / `createApiKey` / `contextForApiKey` / `audit` / `auditEntries` …），签名不变、只加 `async`，内部换成 TypeORM Repository。`api.ts` / `runtime.ts` / `studio/*` 只需加 `await`，不需要认识新持久层。

---

## 4. 实体定义

15 张表各一个 `EntitySchema`，**不分方言**：`users`、`auth_sessions`、`workspaces`、`memberships`、`resources`、`sessions`、`runs`、`messages`、`events`、`actions`、`api_keys`、`oauth_states`、`audit`、`resource_versions`、`idempotency`。

### 4.1 列类型映射

TypeORM 官方明确写着 **"Column types are database-type specific"**——它**不做**列类型的跨方言归一。用 JS 原生类型是可移植路径：

| 现有 SQL | EntitySchema | 说明 |
|---|---|---|
| `id TEXT PRIMARY KEY` | `{ type: String, primary: true, length: 255 }` | 见 §4.2 |
| `createdAt INTEGER NOT NULL` | `{ type: "bigint", nullable: false }` | **保持毫秒整数，不转 `Date`** |
| `archived INTEGER NOT NULL DEFAULT 0` | `{ type: Boolean, default: false }` | |
| `data TEXT NOT NULL`（JSON 字符串） | 见 §4.3 | |

时间戳保持整数，是因为存量数据是毫秒整数且 `shared/types` 里全部声明为 `number`；转类型会同时破坏存量延续和类型契约。

### 4.2 为什么所有 key 列都要 `length: 255`

mysql 的 `TEXT` **不能直接做主键或唯一索引**，必须是 `varchar(n)`。255 × 4 字节（utf8mb4）= 1020 字节，远低于 InnoDB 单列索引 3072 字节上限；`memberships` 的复合主键 `(workspaceId, userId)` 合计 2040 字节，同样安全。

受影响的列包括所有 `id`、`workspaceId`、`userId`、`sessionId`、`runId`、`resourceId`、`auth_sessions.token`、`api_keys.hash`（sha256 十六进制 64 字符）、`oauth_states.state`、`idempotency.key`。

**`idempotency.key` 需额外注意**：它来自外部调用方的请求头（`api.ts` 的 `Idempotency-Key`），长度不可控。**超过 255 字符一律拒绝并返回 400，不截断。**截断会把两个不同的幂等键折叠成同一个，使幂等保证失效——这比报错严重。不加此限制时 mysql 会报错而 sqlite 静默接受，正是方言差异导致的线上不一致。

### 4.3 大 JSON 列必须是 `longtext`

mysql 的 `TEXT` 上限 64KB。以下 **8** 列明确会超过：`runs.snapshot`、`messages.data`、`messages.content`、`events.data`、`actions.args`、`actions.result`、`resources.data`、`resource_versions.data`。

> `resources.data` 是执行期补上的——本节初稿漏了它，却列进了它的副本 `resource_versions.data`，内部自相矛盾。它装的是 agent 配置（`prompt` 上限 40000 字符）与 MCP 工具数组（`tools` 最多 200 个任意 JSON Schema），200 个工具定义轻松超过 64KB。副本需要 `longtext`，原件当然也需要。

用错类型的后果取决于 mysql 的 `sql_mode`：**严格模式（5.7 起为默认）下是 INSERT 期报错并整条回滚；关掉严格模式则静默截断**。两者都不可接受——前者是运行时故障，后者是数据损坏。已由 Task 1 实测确认，见下方「实测结论」。处理方式是一个按方言取值的表达式：

```ts
const bigText = options.type === "mysql" ? "longtext" : "text";
```

约 5 行，不是为此重建一层方言工厂。

**验证要求：实现的第一步就用真实 mysql 容器 `SHOW CREATE TABLE` 核对建出来的实际列类型**，不依赖对 TypeORM 默认映射的推断。这一条是本设计中唯一未经实测确认的映射假设，必须最先证伪。

#### 实测结论（2026-09-23）

用 `scripts/verify-column-types.ts` 对 mysql 8（容器 `pi-studio-mysql`，端口 3307）与 postgres 16（容器 `mastra-ai-lp-service-postgres-1` 的独立 `studio` 库）各建一张探针表，写读 100KB 字符串。假设**被证实**：

**mysql**（`SHOW CREATE TABLE` 原文）：

```
CREATE TABLE `column_type_probe` (
  `id` varchar(255) NOT NULL,
  `plain` text NOT NULL,
  `big` longtext NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
```

`plain` 与 `big` 各自单独 insert 一行（`scripts/verify-column-types.ts` 把两列拆成两条独立语句，避免同一条语句里 `plain` 超限连带让 `big` 那半永远测不到）：

```
plain 写入 100000 **失败**（mysql TEXT 上限 64KB 触发，非吞错）：Data too long for column 'plain' at row 1
big   写入 100000 读回 100000 完整
```

- `plain`（TypeORM 可移植写法 `type: "text"`）落成 mysql 的 `text`，64KB 上限。100KB 写入**不是静默截断，而是 insert 直接报错**：`QueryFailedError: Data too long for column 'plain' at row 1`（mysql 8 默认 `sql_mode` 含 `STRICT_TRANS_TABLES`，超限数据在严格模式下拒绝写入而非截断保存）。这比 spec 原文预判的“静默截断”更安全，但仍然是**运行时错误**，业务代码必须按 `bigText` 分支避免碰到它，不能依赖“至少会报错”兜底。
- `big`（显式 `type: "longtext"`）落成 mysql 的 `longtext`，100KB 完整往返。

**postgres**（`information_schema.columns`）：

```
id character varying
plain text
big text
```

```
plain 写入 100000 读回 100000 完整
big   写入 100000 读回 100000 完整
```

（探针脚本按 §4.3 的 `bigText` 表达式取值——postgres 分支用 `"text"` 而非 `"longtext"`，因为 `longtext` 是 mysql 专有类型，TypeORM 在 postgres 上会在建表前的元数据校验阶段直接抛 `DataTypeNotSupportedError`，这一点在实测中先于列类型探测本身被发现。）`plain` 与 `big` 100KB 均完整往返（postgres 的 `text` 本就无长度上限）。

**结论对 Task 3 的影响**：`bigText = options.type === "mysql" ? "longtext" : "text"` 分支按原设计保留，不简化——`plain` 在 postgres 上碰巧完整，但在 mysql 上确认会出问题（报错而非静默截断，但同样不可接受），两个方言必须区别对待。

---

## 5. 方言差异的落点

### 5.1 五处方言敏感 SQL

| 位置 | 现状 | 处理 |
|---|---|---|
| `store.ts:41` | `events.id INTEGER PRIMARY KEY AUTOINCREMENT` | ORM `generated: "increment"` |
| `oauth.ts:47` | `INSERT OR REPLACE INTO oauth_states` | QueryBuilder `.orUpdate()` |
| `api.ts:934` | `INSERT OR IGNORE INTO idempotency` | QueryBuilder `.orIgnore()` |
| `store.ts:26,132` | `PRAGMA` / `BEGIN IMMEDIATE` | `dataSource.transaction()`；PRAGMA 收进 sqlite 分支的连接初始化 |
| `api.ts:562` | `json_extract(data,'$.agentId')` | **下沉到应用层**，见下 |

`json_extract` 那处的作用是删除某 agent 名下的 memory 资源。跨方言 JSON 路径查询在三方言语法完全不同（`json_extract` / `jsonb #>>` / `JSON_EXTRACT`），而 memory 资源在单个工作空间内数量级很小。因此改为：查出该工作空间的 memory 资源 → 在 JS 里过滤 `agentId` → `DELETE ... WHERE id IN (...)`。零方言依赖，比维护三份 JSON 路径 SQL 干净。

### 5.2 `rowid` 是消息顺序的权威依据，必须替换

`rowid` 是 **sqlite 专有伪列**，pg 和 mysql 都没有。现有代码有 6 处（`server/` 5 处 + `scripts/` 1 处）+ 5 处测试依赖它：

| 位置 | 用途 |
|---|---|
| `api.ts:705` | 读会话历史 `ORDER BY rowid` |
| `runtime.ts:1261` | 重建对话上下文 `ORDER BY rowid` |
| `runtime.ts:488` | 取最后一条 assistant 消息 `ORDER BY rowid DESC LIMIT 1` |
| `store.ts:542-543` | **审计日志分页游标就是 `rowid`** |
| `scripts/migrate-sessions.ts:128` | 按 `(createdAt, rowid)` 重建对话链 |
| `tests/` 5 处 | 同上语义的断言 |

这不是可绕过的细节：`messages` 和 `audit` 都是 TEXT 随机主键、`createdAt` 只到毫秒，**同毫秒内写入的多条消息，没有 `rowid` 就没有确定顺序**——对话链的正确性直接依赖它。

**方案：把这两张表的主键换成自增 `seq`，原 `id` 降为唯一列。**

```
sqlite:  seq INTEGER PRIMARY KEY AUTOINCREMENT,  id TEXT UNIQUE
pg:      seq BIGSERIAL PRIMARY KEY,              id TEXT UNIQUE
mysql:   seq BIGINT AUTO_INCREMENT PRIMARY KEY,  id VARCHAR(255) UNIQUE
```

这个形态是被两个硬约束同时逼出来的，不是偏好：

- **sqlite 的自增列必须是 `INTEGER PRIMARY KEY`**——sqlite 不支持非主键的自增列；
- **mysql 的 `AUTO_INCREMENT` 列必须被索引**，且每表至多一个。

`seq` 当主键同时满足两者。

**安全性已核对：没有任何外键引用 `messages.id` 或 `audit.id`**（`messages` 被 `sessionId` / `workspaceId` 反向引用，`audit` 无入边），改主键不波及其他表。

---

## 6. 同步 → 异步级联

这是改动量最大的部分，且**不可避免**：`node:sqlite` 是同步 API，mysql2 与 pg 只有异步接口。`store.ts` 的每个导出函数变 `async`，沿 `api.ts` / `runtime.ts` / `studio/*` 一路传染，`transaction()` 改成 async 回调。

### 6.1 Promise truthy 陷阱

函数变 `async` 后：

```ts
const s = ownSession(ctx, sid);   // 漏了 await，s 是 Promise
if (!s) fail(404, "会话不存在");   // 永远不触发 —— Promise 恒为 truthy
```

**TypeScript 不会报错。** 绝大多数漏 `await` 会被 `npm run check`（`tsc --noEmit`）抓到，因为后续属性访问会产生类型错误；但**纯 truthy 检查这一类不会**。

**对策**：不依赖编译器。把 `server/` 中所有对 store 返回值做 `if (!x)` / `if (x)` / 三元判断的位置单独列成清单逐条核对。这份清单是实现阶段的交付物之一。

### 6.2 改造顺序

先 `server/db/` 与 `store.ts`（持久层自身），再按依赖顺序推 `auth.ts` → `oauth.ts` → `studio/*` → `api.ts` → `runtime.ts`，最后测试夹具。每步保持 `npm run check` 绿。

### 6.3 事务语义在三方言下不等价（check-then-act 必须显式加固）

`transaction()` 现在发的是 `BEGIN IMMEDIATE`——sqlite 专有的「开事务即抢写锁」。它在
pg 和 mysql **没有等价物**，TypeORM 的 `dataSource.transaction()` 发的是普通 `BEGIN`。

更关键的是第二层保护会随异步化一起消失：**同步执行时 JS 事件循环整个被阻塞，事务块内
的多条语句根本无法与其他请求交错**。改成 async 回调后，块内每个 `await` 都是一个调度
点，交错成为可能，此时只剩数据库自身的隔离级别兜底（pg 默认 READ COMMITTED，mysql 默认
REPEATABLE READ，sqlite 是 SERIALIZABLE）。

6 个 `transaction()` 调用点分两类：

| 调用点 | 模式 | 异步化后 |
|---|---|---|
| `runtime.ts:520`、`studio/wiring.ts:367` | `UPDATE ... WHERE activeRun IS NULL` + 检查影响行数 | **安全**。原子性来自单条 UPDATE 语句本身，与事件循环无关，三方言一致 |
| `api.ts:564`、`seed.ts:35` | 纯写入（DELETE / INSERT） | **安全**。无读后判断 |
| **`auth.ts:128`** | `SELECT COUNT(*)` → 判 → `SELECT ... WHERE email=?` → 判 → `INSERT` | **不安全**，见下 |
| **`api.ts:388`** | `SELECT id FROM users WHERE email=?` → 判 → 条件 `INSERT` | **不安全**，见下 |

「单条条件更新在 async 化后仍然安全」这一条有实测支撑：harness 迁移线上对会话互斥做过
真并发验证——`Promise.allSettled` 同时发起两次运行，结果恰好一个成功、一个 409；把同一
逻辑改成「先 SELECT 再 UPDATE」引入竞态窗口后，两个**都成功**（`actual:2 !== expected:1`）。
那个由 `await` 制造的交错窗口，正是本节所说「同步执行保护消失」的直接模拟，而条件更新
照样守住了。

后两处是 **check-then-act**：并发下两个事务可能都读到「邮箱不存在」而双双 INSERT。
`users.email UNIQUE` 会兜住数据正确性，但错误形态从干净的 `409 此邮箱已注册` 退化成
未捕获的约束冲突异常，返回 500。

**第三类：数据库约束表达不了的应用层聚合判断。**

`studio/wiring.ts:363` 与 `studio/tools.ts:876` 的全局并发上限：

```
if (totalRunCount() >= MAX_CONCURRENT_RUNS) fail(429, "当前运行数量已达上限…")
```

`totalRunCount()` 是 `liveRuns.size + harnessRuns.size`（`studio/concurrency.ts:28`），
纯内存 Map，与数据库无关。它现在安全，靠的正是本节所说的隐形保护——从检查到登记
之间**当前一个 `await` 都没有**：

| 行 | 内容 | 现状 |
|---|---|---|
| 355–362 | `ownSession` / `resource` / `resourceSecret` | 同步 |
| 363 | `totalRunCount() >= MAX_CONCURRENT_RUNS` | 检查 |
| 367–385 | `transaction(() => { … })` | **同步** |
| 387 | `harnessRuns.set(runId, driving)` | 登记槽位 |

整段同步执行，事件循环不交错，检查与登记因此是原子的。

**本设计把 `transaction()` 与那三个 store 函数改成 async 后，第 367 行就成了检查
与登记之间的让出点**：两个并发请求可以都在 `totalRunCount() === 11` 时通过检查，
双双登记，实际跑出 13 个运行。

这一类比前两类更难发现：**没有任何数据库约束能兜底**（"同一时刻至多 12 个在途运行"
是跨行聚合条件，不是行级约束），所以不会报错，只是上限静默失效。

**加固方式**：把槽位预留提到与检查同一个同步区间内——检查通过后立即向 `harnessRuns`
写入一个占位条目（同一个 tick，中间不得有 `await`），后续再替换成真正的驱动 Promise；
任何提前失败的路径都要在 `catch` / `finally` 里删掉这个预留。**不能**靠数据库解决。

---

**加固方式**：依赖唯一约束而非先读后判——捕获唯一键冲突并映射回原有的 409 与中文提示。
不用 `SELECT ... FOR UPDATE`，因为 sqlite 不支持该语法，会重新引入方言分支。

`server/index.ts:42` 启动时的 `UPDATE sessions SET activeRun=NULL WHERE activeRun IS
NOT NULL`（崩溃恢复清理）是单条语句，不受影响。

---

---

## 7. 存量数据迁移

目标：`data/studio.sqlite`（2.2MB）继续使用，**不导出、不重建**。

1. **基线迁移。** TypeORM migration 的第一支对 sqlite 只做校验：表已存在则跳过建表，把现有 15 张表 + 6 个 `addColumn` 补列（`actions.decidedBy`、`actions.reason`、`sessions.storagePath`、`sessions.activeBranch`、`sessions.lastPreview`、`sessions.needsResume`、`sessions.migratedAt`）认作已应用状态。
2. **`synchronize` 全程保持 `false`。** 它会对现有库做破坏性重建，在任何环境都不开。
3. **`messages` / `audit` 重建。** 单事务内「建新表 → `INSERT ... SELECT rowid AS seq, ...` → `DROP` → `RENAME`」，**`seq` 直接继承原 `rowid` 值**，历史排序与迁移前逐条一致。执行前自动备份 `studio.sqlite`（`data/` 下已有 `studio.sqlite.bak` 先例）。
4. **新库（pg / mysql）** 跑全套 migration 从零建表，无存量负担。

---

## 8. 测试

### 8.1 三方言参数化

`TEST_DB` 环境变量切换，**默认 sqlite**（本地与 CI 零依赖）：

```bash
npm test                # sqlite
TEST_DB=pg npm test     # 复用 docker 中已运行的 postgres:16-alpine
TEST_DB=mysql npm test  # 需新起 mysql:8 容器
```

三方言跑**同一批用例**，用以抓出占位符、大小写、自增主键、布尔值、`RETURNING`、大字段截断等方言差异。

### 8.2 测试夹具层

11 个测试文件里 105 处直接 `db.prepare(...)` 建数据与断言，全部假设同步 API + sqlite 方言。这些抽到一个夹具层（建库 / 清库 / 塞种子数据 / 断言查询），夹具内部按方言分派，**用例本身不再含 SQL**。这是测试改造的主体工作量。

### 8.3 环境缺口

当前 docker 运行着 `postgres:16-alpine`（5432）与 `redis:7-alpine`（6379），**没有 mysql**。三方言全量测试需新起 `mysql:8` 容器，映射 3306，使用独立库名避免与现有服务冲突。

### 8.4 重点回归项

- `messages` 顺序：同毫秒连续写入多条，三方言下读回顺序一致（§5.2 的直接验证）
- `auditEntries` 分页：游标从 `rowid` 换成 `seq` 后翻页结果正确
- 大字段：mysql 下写入 >64KB 的 `runs.snapshot` 与 `messages.data`，读回完整无截断（§4.3 的直接验证）
- 事务回滚：`transaction()` 改 async 后，三方言下失败路径确实回滚
- 级联删除：删工作空间时子表连带清理，三方言一致
- 加密字段：`resources.secret` / `workspaces.secret` 的 AES-GCM 密文在三方言下往返一致
- 存量库：迁移后原有会话历史、审计记录、API Key 全部可读且顺序不变

---

## 9. 风险与取舍

| 风险 | 严重度 | 对策 |
|---|---|---|
| mysql 大字段超限 | **高**（严格模式下运行时报错；非严格模式下静默截断、数据损坏） | **已由 Task 1 实测确认并关闭**（commit `4a06416`）：`bigText` 分支保留，`longtext` 实测可完整往返 100KB |
| 漏 `await` 导致 truthy 检查失效 | **高**（鉴权/存在性检查静默失效） | §6.1 的人工清单核对，不依赖编译器 |
| `messages` / `audit` 重建时数据丢失 | **高** | 单事务 + 执行前自动备份；`seq` 继承 `rowid` 有专项测试 |
| TypeORM 列类型映射与预期不符 | 中 | 同 §4.3，最先证伪 |
| 改动面过大（191 处调用点）导致长时间半成品状态 | 中 | §6.2 的分步顺序，每步保持 `npm run check` 绿 |
| 异步化后 check-then-act 事务失去事件循环保护 | **高**（并发注册返回 500 而非 409） | §6.3，改为依赖唯一约束 + 冲突映射回 409 |
| 异步化后并发上限失去事件循环保护 | **高**（静默超限，无约束兜底、不报错） | §6.3 第三类，检查后同步预留 `harnessRuns` 槽位 |
| `idempotency.key` 超 255 在 mysql 报错 | 中 | §4.2，超长一律返回 400 拒绝，不截断 |

**主要取舍**：接受 191 处调用点（server 84 + tests 105 + scripts 2）的异步化改造成本，换取三数据库支持。没有更省的路径——同步/异步的鸿沟是驱动层面的，不能靠适配绕开；唯一的「省事」方案是 worker 线程 + `Atomics.wait` 把异步包成同步，那会阻塞事件循环并卡死 SSE 流，明确排除。

---

## 10. 分期

| 阶段 | 内容 | 完成标志 |
|---|---|---|
| 0 | mysql 容器就位；实测 TypeORM 三方言列类型映射（§4.3） | 大字段映射假设被证实或修正 |
| 1 | `server/db/`：config、15 张 EntitySchema、data-source、基线 migration | 三方言均能从零建表 |
| 2 | `store.ts` 换 TypeORM 并异步化 | `npm run check` 绿 |
| 3 | `auth.ts` / `oauth.ts` / `studio/*` / `api.ts` / `runtime.ts` 加 `await`；§6.1 清单核对；§6.3 两处 check-then-act 加固 | `npm run check` 绿；并发注册返回 409 有测试覆盖 |
| 4 | `messages` / `audit` 的 `seq` 改造 + 存量 sqlite 重建迁移 | 存量库迁移后顺序与内容一致 |
| 5 | 测试夹具层 + 三方言参数化 | 三方言全量测试均绿 |
