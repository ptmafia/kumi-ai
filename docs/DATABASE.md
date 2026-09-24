# 数据库

持久层基于 TypeORM，实体一律用 `EntitySchema` 纯对象声明（仓库禁止装饰器：`tsconfig.json`
未开 `experimentalDecorators` / `emitDecoratorMetadata`，esbuild 也不支持后者）。支持三种方言：
sqlite（默认）、PostgreSQL、MySQL。相关代码在 `server/db/`：`config.ts`（方言判定）、
`data-source.ts`（初始化、事务、锁）、`entities.ts`（实体定义）、`migrations/`（迁移）。

## 1. 三种配置形态

方言的唯一判定来源是环境变量 `DATABASE_URL` 的协议（scheme），不引入 `DB_DIALECT` 或分离的
host/port/user 变量：

| 配置 | 方言 | 说明 |
| --- | --- | --- |
| 不设置 `DATABASE_URL` | sqlite | 默认行为，库文件在 `${DATA_DIR}/studio.sqlite` |
| `DATABASE_URL=file:./data/studio.sqlite` | sqlite | 显式指定路径 |
| `DATABASE_URL=postgres://user:password@host:5432/db`（或 `postgresql://`） | PostgreSQL | |
| `DATABASE_URL=mysql://user:password@host:3306/db` | MySQL | |

三选一，互斥。协议认不出会直接抛错退出（`server/db/config.ts` 的 `resolveDbConfig`），
**不会**静默回退到 sqlite——生产环境如果协议写错，启动失败远比悄悄用错数据库更安全。

为什么用单变量而不是分离的 host/port/user 参数：分离变量配得出"声明 mysql 却填了 pg
端口"这类自相矛盾的状态；单个 URL 的协议本身就是唯一真相来源，不存在这种组合。

本地开发默认零依赖：不配置 `DATABASE_URL` 时用 sqlite（`better-sqlite3`），不需要额外启动
任何数据库服务。

## 2. 迁移

启动时（`initDb()`，`server/db/data-source.ts`）自动执行 `source.runMigrations()`，不需要
手动跑迁移命令，三种方言共用同一份迁移类列表（显式 `import` 而非 glob，因为生产构建用
esbuild 打包，glob 字符串在打包后找不到迁移文件所在目录）。`synchronize` 在所有环境下都是
`false`，不依赖它做表结构同步或重建。

当前迁移：

- `1758000000000-Baseline`：建立全部基线表结构，三方言通用。
- `1758000001000-MessageAuditSeq`：只在 sqlite 上执行，给存量库的 `messages` / `audit` 补
  自增 `seq` 主键（继承原 `rowid`），并补齐历史版本缺失的若干列（`actions.decidedBy` /
  `reason`、`sessions.storagePath` / `activeBranch` / `lastPreview` / `needsResume` /
  `migratedAt`）。新建的库（含 pg / mysql）基线里已是新结构，这个迁移直接跳过。

### 存量 sqlite 升级注意事项

只有当 `showMigrations()` 判断确实有待执行的迁移时，`initDb()` 才会在跑迁移之前对 sqlite
库做一次备份；没有待跑迁移的库完全跳过，既不备份也不做任何 checkpoint。全新安装（本次启动
前库文件还不存在）同样不备份——没有可丢的数据，留一份空库备份只会让人误以为那是可用的备份。
备份文件与库文件一样收紧为 `0600`（它是库的完整副本，含加密后的 secret）。

备份用 `VACUUM INTO`（不是简单复制文件）快照到 `${database}.pre-seq.bak`
（`server/db/config.ts` 的 `preSeqBackupPath`），过程：先 `VACUUM INTO` 到同目录下的
`<备份路径>.tmp`，成功后 `renameSync` 原地替换为最终备份文件——同一文件系统内的 rename
是原子操作，`VACUUM INTO` 半路失败或进程被杀掉，旧备份都不会丢，不会出现两头都没有效备份
的中间状态。`VACUUM INTO` 本身是内部一致的完整快照，含 WAL 里已提交但未 checkpoint 的
数据，不需要独占锁，也不会被其他连接的只读事务卡住。备份失败会直接抛错拒绝迁移，不会在
没有备份的前提下改库。

升级一个较老版本的存量 sqlite 库时，预期看到：启动日志里迁移执行、库同目录下出现
`studio.sqlite.pre-seq.bak`、`messages` / `audit` 表多出 `seq` 列。之后重启（迁移已跑过）
不会再生成新的备份文件。

## 3. 并发与锁语义

- **sqlite**：全部数据库访问在进程内串行化（`better-sqlite3` 只有一个连接/一个
  `queryRunner`）。`tx()` 事务持有一把进程内互斥锁贯穿整个事务，事务外的单条语句也排
  同一把锁。等锁超过 `DB_LOCK_WARN_MS`（默认 5000ms，仅供测试/排障调整）会打印一次
  `console.error`，附等待方与当前持有方的调用栈，只记日志不抛错。
- **隐式事务在 sqlite 上被拒绝**：TypeORM 的 `repo().save()` / `remove()` /
  `softRemove()` 等方法会在没有显式事务时自己开一个隐式事务；sqlite 下这类调用如果不在
  `tx()` 里会直接报错（"sqlite 下禁止在 tx() 之外开启事务"），因为并发的隐式事务会打乱
  上面这把进程内锁的语义。需要写操作的地方要么显式 `tx(m => …)`，要么传
  `{ transaction: false }`。
- **`tx()` 回调里只允许数据库调用**，不能 `await` 网络请求、文件读写、定时器等任何非
  数据库的异步操作。sqlite 下事务体内多等一毫秒，全站所有数据库访问就多排队一毫秒；
  pg/mysql 下同样会长时间占住连接与行锁。需要外部调用的，放到事务之前算好、或提交之后
  再做。
- **pg / mysql** 没有这把进程内锁，并发由数据库自身的连接池与隔离级别兜底；`tx()` 支持
  `{ serializable: true }` 用 `SERIALIZABLE` 隔离级别开事务，供少数"先查后写、且没有唯一
  约束可以裁决冲突"的场景使用，冲突方以 `isSerializationFailure()` 识别错误后由调用方
  重试。

## 4. 测试

四条命令，脚本已内置各自需要的环境变量：

```bash
npm test          # sqlite，全量
npm run test:pg   # postgres，全量（DB_SMOKE=1 + --test-concurrency=1，脚本内置）
npm run test:mysql # mysql，全量（同上）
npm run test:all  # 依次跑完上面三条
```

`test:pg` / `test:mysql` 连接的是本项目专用的测试容器：`pi-studio-pg`（映射到本机 5433）、
`pi-studio-mysql`（映射到本机 3307），不是系统默认端口，**不会**碰 5432。sqlite-only 的用
例（比如验证 `VACUUM INTO` 备份、进程内锁看门狗）在 pg/mysql 套件下会被跳过而不是失败。

旧的手工调用形式 `DB_SMOKE=1 DATABASE_URL=… npx tsx --test …` 已被测试夹具主动拒绝，
现在只支持上面这四条 `npm run` 命令。

`scripts/migrate-sessions.ts` 是 sqlite-only 脚本（历史 JSONL 会话迁移工具），不支持
pg/mysql。

## 5. 已知的方言差异

- **大 JSON / 正文列在 mysql 上是 `longtext`**：`runs.snapshot`、`messages.data`、
  `messages.content`、`events.data`、`actions.args`、`actions.result`、
  `resource_versions.data`、`resources.data` 共 8 列。mysql 的 `TEXT` 只有 64KB 上限，
  这些列的内容（完整消息结构、运行快照等）可能超过，所以 mysql 下一律用 `longtext`；
  sqlite / postgres 下是普通 `text`，没有这个上限问题。
- **所有 key 列（主键 / 唯一 / 外键 / 索引列）统一 `length: 255`**：mysql 的 `TEXT` 不能
  做主键或唯一索引，必须是定长 `varchar(n)`；为了三方言用同一份 schema，sqlite / postgres
  下这些列也一样是 `varchar(255)`。
- **`Idempotency-Key` 请求头限长 255 个字符**（`server/api.ts`）：直接对应上面的 key 列
  长度上限，幂等表的 `key` 列存不下更长的值，超过会在应用层直接返回 400，而不是等数据库
  报错。
