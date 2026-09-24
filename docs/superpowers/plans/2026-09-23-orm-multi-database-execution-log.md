# ORM 多数据库改造：执行记录

本文件是 SDD 执行台账（原位于 git 忽略的 `.superpowers/sdd/`）的存档，保留全部裁定（Ruling A–CC）的依据与"裁错的代价"、每个任务的审查结论、以及延后项。计划见同目录 `2026-09-23-orm-multi-database.md`，spec 见 `docs/superpowers/specs/2026-09-23-orm-multi-database-design.md`，运维说明见 `docs/DATABASE.md`。

## 交付状态（2026-09-24）

- 全部任务完成（1–5、5A、11、4B、12A、6–10、12、13），每个任务均经独立审查；最终全分支审查 + 一次修复波 + 范围化复审均通过。
- `npm run check` 0 错误；`npm test` 366 pass / 0 fail；`npm run test:pg` 341 / 0；`npm run test:mysql` 341 / 0（sqlite 专属用例在 pg/mysql 下跳过）。
- 真实存量库副本升级验收：15 张表行数一致、messages/audit 的 seq 顺序与原 rowid 一致、重启幂等、生产 bundle 迁移正常。

## 后续项（审查判定"不阻断合并"，按价值排序）

1. `upsertSessionRow` 的"不得在外层 tx 内调用"只靠注释：导出 `isInsideTx()` 做运行时守卫。
2. `resource_versions(resourceId, version)` 加唯一约束，作为 FOR UPDATE 之外的兜底（需新迁移）。
3. `run_finished` 写入失败会连带回滚 runs 终态：catch 里单独重试写终态。
4. sqlite 下锁外 `save()/remove()` 的拒绝不确定（取决于当时是否有别的 tx 在途）：改为直接包装 EntityManager 方法做确定性检测。
5. approval `register()` 同 aid 双钩子互相覆盖 resolver：加 `if (!pending.has(aid))` 守卫（当前 harness 顺序执行 before_tool，不会触发）。
6. 既有问题：幂等键全局唯一而非按工作区；`importSkill` 查重是 check-then-act；删除 Agent 的 existsBy 未过滤 activeRun 导致文案不准。
7. 测试侧：部分测试文件仍泄漏 `$TMPDIR`；若干并发用例只在 sqlite 下严格证明其性质。

---

以下为台账原文。

# SDD ledger — plan: docs/superpowers/plans/2026-09-23-orm-multi-database.md

**Spec:** `docs/superpowers/specs/2026-09-23-orm-multi-database-design.md`（可达，已读）
**Worktree:** `.claude/worktrees/orm-multi-db`，分支 `feat/orm-multi-database`，基于 `7360d60`
**基线:** `tsc --noEmit` 零错误；`npm test` 270 tests / 268 pass / 0 fail / 2 skip
**本次执行范围:** Task 1–5。Task 6 起需等 harness 第 3 期（另一会话的 Task 16/17）落地，见计划「前置条件」。

---

## 预检冲突扫描

### 逐任务自洽性（Task 1–5）

| 任务 | 自身文本是否自洽 | 结论 |
|---|---|---|
| 1 | 实测脚本断言的列类型 ↔ Step 4 的预期结论 ↔ Step 5 写回 spec | ✅ 自洽。Step 4 明确写了三种结果分支（`plain` 也完整 / `big` 也被截断 / 符合预期），不是单一假设 |
| 2 | 7 条测试 ↔ `resolveDbConfig` 实现 ↔ 产出的 `DbConfig` 联合类型 | ✅ 自洽。空串、缺省、四种 scheme、未知 scheme 均有对应分支 |
| 3 | 5 条测试 ↔ `buildEntities` 实现 ↔ 15 张表定义 | ⚠️ 见冲突 B；另：「所有主键与唯一列都带 length」这条测试弱于实际约束（只查 `primary \|\| unique`，漏了纯索引/外键列），但不构成矛盾 |
| 4 | 6 条测试 ↔ 实现 ↔ Step 4 预期 FAIL | ✅ 自洽。Step 4 明确说明此时缺 migration 必然失败，Task 5 回来转绿 |
| 5 | 3 条测试 ↔ 建表 SQL ↔ Task 3 的列定义 | ⚠️ 见冲突 A；`idempotency.key` 的反引号→双引号替换较脆弱，但功能正确 |

### 跨任务接口配对（共享文件或接口的每一对）

| 任务对 | 一方产出 | 另一方消费 | 结论 |
|---|---|---|---|
| 1 → 3 | mysql 大字段列类型实测结论 | `bigText` 是否仍需 `longtext` 分支 | ✅ 依赖已在 Task 1 Step 5 与 Task 3 中双向注明 |
| 2 → 3 | `DbConfig["type"]`（`"better-sqlite3" \| "mysql" \| "postgres"`） | `buildEntities(dialect)` 的 `dialect === "mysql"` 判断 | ✅ 字面量一致 |
| 2 → 4 | `resolveDbConfig()` → `DbConfig` | `initDb()` 按 `cfg.type` 三分支构造 DataSource | ✅ 三个分支与联合类型成员一一对应 |
| 3 → 4 | `buildEntities(type)` → `EntitySchema[]` | `entities` 传入 DataSource | ✅ |
| 3 → 5 | 15 张表的列定义 | migration 的建表 SQL 必须与之一致 | ⚠️ **冲突 A**（migration 加载方式）；列定义本身逐列比对一致 |
| 3 → 4/6 | 行类型（`createdAt: number` 等） | Repository 读回值的实际类型 | ❌ **冲突 B** |
| 4 → 5 | `initDb()` 内 `runMigrations()` | 迁移类被发现并执行 | ❌ **冲突 A** |
| 5 → 4 | 建表完成 | Task 4 遗留的失败测试转绿 | ✅ Task 5 Step 4 显式回跑 Task 4 的测试 |

---

## 裁定（执行前）

### Ruling A：migration 必须显式 import 类，不能用 glob

**冲突**：Task 4 的 `migrations: ["server/db/migrations/*.ts"]` 与 Global Constraints 里「esbuild 打包」这条相矛盾。`npm run build` 是 `esbuild server/index.ts --bundle --outfile=dist/server.js`——glob 只是个字符串，esbuild 看不见它指向的文件，迁移类不会被打进 bundle；生产环境跑 `node dist/server.js` 时，`server/db/migrations/*.ts` 相对 cwd 也不存在。结果是**开发环境迁移正常、生产环境静默不建表**。

**裁定**：`server/db/data-source.ts` 显式 import 两个迁移类并以数组形式传入：

```ts
import { Baseline1758000000000 } from "./migrations/1758000000000-Baseline.ts";
import { MessageAuditSeq1758000001000 } from "./migrations/1758000001000-MessageAuditSeq.ts";
// …
migrations: [Baseline1758000000000, MessageAuditSeq1758000001000],
```

Task 4 实现时先只 import 基线（Task 5 尚未创建第二个），Task 11 创建 seq 迁移时补上第二个 import。

**依据**：spec 是约束来源，Global Constraints 明确要求兼容现有 esbuild 打包；glob 写法是计划的实现细节缺陷，不是 spec 要求。

**若裁错的代价**：显式 import 需要在每次新增迁移时改一行 `data-source.ts`（glob 不用）。代价极小，且换来生产环境可用。

### Ruling B：bigint 列加 transformer，让行类型声明为真

**冲突**：Task 3 把全部毫秒时间戳与自增列声明为 `type: "bigint"`，同时把行类型写成 `createdAt: number` / `seq: number` / `id: number`。但 TypeORM 官方文档明确：**bigint 映射到 JS 时是 `string` 而非 `number`**。于是行类型是假的——`repo(Users).findOneBy(...)` 返回的 `createdAt` 运行时是字符串，而 TS 以为是数字。Task 6 只提到「在 unpack 层统一 `Number()` 转换」，覆盖不了绕过 `unpack` 的直接 Repository 调用（Task 5/11 的测试、Task 12 的夹具都会直接读）。

这正是 spec §6 那类**编译器抓不到的静默失败**：`row.createdAt > Date.now()` 在字符串上是字典序比较，不报错，结果错。

**裁定**：给 bigint 列统一加 TypeORM 列 transformer，在驱动边界完成转换，使声明的 `number` 行类型处处为真：

```ts
// server/db/entities.ts
const bigintToNumber = {
  to: (v: number | null) => v,
  from: (v: string | number | null) => (v === null || v === undefined ? null : Number(v)),
};
const ms = (o = {}) => ({ type: "bigint", transformer: bigintToNumber, ...o });
```

`seq` / `events.id` 这类自增主键同样加。Task 6 的「在 unpack 层统一 `Number()`」相应降级为冗余保险，保留无害。

Task 3 需补一条测试：写入 `createdAt: 1700000000000` 后读回，断言 `typeof row.createdAt === "number"` 且数值相等。

**依据**：spec 明确要求「时间戳保持毫秒整数」且 `shared/types.ts` 全是 `number`；transformer 是让实现符合该约束的最小改动。

**若裁错的代价**：transformer 对超出 `Number.MAX_SAFE_INTEGER` 的值会丢精度。本项目 bigint 只存毫秒时间戳（约 1.7e12）与自增序号，距离 9e15 有三个数量级余量，不构成实际风险。

---

## 执行记录

- Task 1: dispatched (model sonnet, BASE 7360d60) — 依赖就位、mysql 容器、列类型实测

### Ruling C：Task 6 开工前必须向 harness 会话确认 runtime.ts 已删

**来源**：`pi-agent-studio-local-04` 主动同步（2026-09-23）。其 Task 17 要删除 `server/runtime.ts`（当前 1478 行）中被 AgentHarness 取代的一大块代码。

**冲突**：计划 Task 8 统计的 ~130 处 server 调用点里，`runtime.ts` 占 18 处。若我先把这些调用点迁到 TypeORM、对方随后整块删除同一批代码，**这部分工作全部作废**，且额外制造一次合并冲突。顺序反过来则这 18 处根本不需要改。

**裁定**：
1. 计划「前置条件」由「等 Task 16/17 完成」收紧为 **「Task 6 开工前，先向 `pi-agent-studio-local-04` 确认 `runtime.ts` 的删除是否已落地」**——以对方确认为准，不以时间推断。
2. Task 8 的调用点统计（`runtime.ts` 18 处、server 合计 ~130 处）在 Task 17 落地后**必须重新测量**，不能沿用计划里的旧数字。
3. 若对方长期受阻无法推进，再重新评估是否我方先行并承担冲突，届时另立裁定。

**依据**：spec 与计划都未规定跨会话顺序，此为执行期协调决定。少做废工是纯收益，等待成本仅为时序。

**若裁错的代价**：若对方迟迟不动而我一直等，ORM 落地被拖延。代价是时间，不是正确性，且可随时改判先行。

**待办（Task 1 落定后执行）**：把第 1、2 条写进计划文档的「前置条件」小节。现在不改是因为 Task 1 的实现者正在同一个 worktree 里提交，共用 index——此刻提交会重演串提交事故。
- Task 1: stalled — 实现者以为挂了后台 docker pull 并等待通知，实测无任何 pull 进程（docker 守护进程健康 29.5.2，无 mysql 镜像/容器）。已带诊断恢复，指示改用前台 `docker pull mysql:8`（600s 超时），并说明 postgres 侧可先行。此时尚无提交，改动全在工作区。
- Ruling C 第 1、2 条已写入计划前置条件（commit 3ecb005），台账待办清空。
- 计划缺陷修正（commit e5960d7）：另一会话指出目录 pathspec 的镜像风险，核查发现计划里踩了两次——Task 8 的 `server/`、Task 12 的 `tests/`，恰是动文件最多的两个任务。已改为逐个列出文件；Global Constraints 的提交纪律从 1 条扩为 6 条。此为计划文本缺陷，非实现缺陷，无需进入任务审查循环。
- 计划/spec 数字修正（commit e355a41）：另一会话核对发现 server 调用点聚合值错误。实测确认：server **84**（非 ~130）、tests **105**（非 ~90）、scripts 2，合计 191。诊断——逐文件数字全对（相加恰为 84），唯独聚合值凭印象写、从未相加。差 46 足以让实现者以为漏了一大片而扩大搜索面。已在计划中记为来源说明。
- 计划修正（commit 3e8ba6f 附近）：Task 12 标注 `tests/runtime-parity.test.ts` 在旧运行时路径删除后应整体删除而非改造，开始前需确认其存在性并相应调整文件清单/提交路径/计数。
- Task 1: 实现者报 DONE（commit 10fbe4b，5 文件 529 行）。`tsc` 干净；`npm test` 270/268pass/0fail/2skip，与基线一致无回归。
- Task 1: 审查已派发（model sonnet，范围 534a435..10fbe4b——只含实现者提交，剔除期间我自己的 4 个文档提交）。特别要求审查者判定一点：实现者修改了任务书提供的探针脚本（`big` 列类型改为按方言取值），需判断这是否削弱了测量本身，而非接受其陈述的理由。

### 待裁定（等审查结论后一并处理）：spec 对 mysql 超限行为的描述需要修正

实测结论：mysql 8 默认 `STRICT_TRANS_TABLES` 下，`text` 列写入超 64KB 是
**INSERT 期报错**（`QueryFailedError: Data too long for column 'plain' at row 1`）
并整条回滚，**不是静默截断**。

但 spec 多处写的是「静默截断」，并据此把该风险定级为「高（数据损坏且不报错）」
（§9 风险表、§4.3 正文、§1 概述）。这个描述在默认配置下不准确。

准确表述应是**条件性的**：严格模式（mysql 5.7+ 默认）下报错，非严格模式下才静默
截断。风险依然成立——因为部署方可能关掉严格模式，且报错发生在写入时、对用户表现
为运行失败——但「静默」这个定性要改。

这条重要，因为我向用户陈述过「三类编译器抓不到的静默失败」，其中就包含这一条。
定性错了会让人对风险的优先级判断失准。等审查结论回来后一并修正，避免与审查者
正在读的文件产生churn。
- Task 1: 审查结论 **Approved**（spec ✅，1 Important + 2 Minor + 2 ⚠️）。审查者对探针修改的判定：查 `PostgresDriver.js` 的 `supportedDataTypes` 确认 `longtext` 不在 postgres 支持列表，并逐字节确认 `plain` 列两分支相同——判为正当修正而非结果导向调整，核心测量完好。
- Task 1: ⚠️ 之一（容器/库是否真实存在）已由控制者核实：`pi-studio-mysql` 运行中（3307），mysql 与 postgres 两侧 `studio` 库均存在。⚠️ 之二（实测是否按描述发生）将由修复轮次的重跑产生新证据，顺带解决。
- Task 1: minor (deferred): 7 个新依赖里 6 个用 caret 范围（`^13.0.3` 等），项目既有依赖几乎全是精确固定版本。`--frozen-lockfile` 使实际风险低，留给最终全分支审查triage。
- Task 1: minor (deferred): `pnpm-workspace.yaml` 的 `better-sqlite3: true` 是 `pnpm add` 的正当副作用，提交信息已披露，非越界。
- Task 1: fix round 1/5 dispatched — Important：提交版探针把两列写进同一条 INSERT，mysql 侧 `plain` 超限即整条中止，**从未跑到 `big` 的往返检查**；「`big` 往返完整」这个已写进 spec §4.3 的结论，其证据是一个跑完即删、未提交的脚本，仓库里无从复现。后续 Task 3 要照此结论定 15 张表的列类型，证据链不能断在已删除的文件上。要求拆成两条独立语句，使一次有记录的运行同时产出两个事实。
- Task 1: 修复轮次 1 实现完成（commit 4a06416）。范围化复审已派发（model sonnet，范围 10fbe4b..4a06416）。特别要求复审者核对一点：修复顺带重写了 spec §4.3 的实测结论段落，需确认**引用的输出确实是提交版脚本能打印出来的**——若引用了脚本产不出的输出，等于以更隐蔽的形式重现了本次要修的缺陷。
- Task 1: fix round 1/5 (1 addressed, 0 open — 探针 big 往返不可复现；commits 10fbe4b..4a06416)。复审逐行比对 spec 引用输出与脚本 `console.log`，确认一致，隐蔽复发路径已堵。
- **Task 1: complete (commits 7360d60..4a06416, review clean)**

### Ruling D：「静默截断」改为条件性表述（commit 7819509）

**冲突**：Task 1 实测确认 mysql 8 默认 `STRICT_TRANS_TABLES` 下超限是 INSERT 期报错并整条回滚，非静默截断。实现者把结论写进 §4.3「实测结论」（spec:168/186），但**没有回头改 §4.3 正文的原始论断**（spec:136「后果是运行中静默截断，不是报错」）——同一份文档出现两处相反描述，读到哪一处取决于读者从哪里进来。

**裁定**：统一为条件性表述——严格模式（5.7 起默认）报错、非严格模式截断，两者都不可接受，`bigText` 分支照常必需。风险表该行标为「已由 Task 1 实测确认并关闭」。spec 2 处、plan 3 处已改。

**依据**：实测结果优先于设计期预判；文档内部一致性是硬要求。

**若裁错的代价**：若某部署确实关闭了严格模式，「报错」的表述会让人低估风险——所以保留了非严格模式下静默截断的说明，没有单方面改成「会报错」。

**顺带记录一个模式**：实现者「新增正确结论但不回头改原论断」，与预检发现的「规则写对了、实例写错了」同形——**新增比修正容易，而新增produces完成感**。
- Task 2: dispatched (model haiku, BASE 7819509) → 实现者报 DONE（commit 759d962，2 文件 80 行）。测试 277/275pass/0fail/2skip（基线 270/268，新增 7 条）。
- Task 2: 审查已派发（model sonnet，范围 7819509..759d962）。特别要求判两点：(1) RED 证据是真的还是事后补的——从没红过的测试无法证明它在验证什么；(2) 7 条测试是否真有鉴别力，逐条问「换成错误实现它还会通过吗」，尤其「未知 scheme 抛错」那条在静默回退 sqlite 的实现下是否仍然通过。
- Task 2: 审查结论 **Approved**（spec ✅，0 Critical / 0 Important / 2 Minor / 1 ⚠️）。审查逐条验证 7 条测试的鉴别力，含关键一条的推理：`"postgresql://".startsWith("postgres://")` 为 false（第 9 字符 `:` vs `q` 分叉），故单分支实现必然在第二次循环失败。
- Task 2: ⚠️（RED 证据是否真实）**已由控制者验证为真**：移走 `server/db/config.ts` 后重跑 `npx tsx --test tests/db-config.test.ts`，得到与实现者自述逐字一致的 `ERR_MODULE_NOT_FOUND` 及完整路径，`pass 0 / fail 1`；随即还原，工作树干净。
- Task 2: minor (deferred): 无用例覆盖纯空白 `DATABASE_URL`（`"   "`）与大写 scheme（`"MYSQL://…"`）。经检视两者行为都安全（`.trim()` 使前者落到未配置分支即 sqlite；后者落到 throw 分支即 fail-fast），但属推断而非断言。留给最终全分支审查triage。
- **Task 2: complete (commits 7819509..759d962, review clean)**

### Ruling E：默认参数不是缺陷，缺陷在我的 Interfaces 摘要行（commit 见下）

**审查发现**：`resolveDbConfig(env: NodeJS.ProcessEnv = process.env)` 的默认参数被标为「未经请求的新增」，建议留意 Task 4 不要依赖零参数调用。

**核查**：审查读漏。计划 Step 3 的实现代码本来就带该默认值（plan:284），且 **Task 4 的 `initDb()`（plan:833）与 Task 11 的迁移（plan:2036）都是零参数调用**——默认参数是硬依赖，不是多余。

**裁定**：驳回该 Minor，不作为缺陷。真正的缺陷是计划 Task 2 的 Interfaces 摘要行（plan:201）把签名写成无默认值形式，与同一任务的正文代码不一致——审查者按摘要判断就会误报。已补齐摘要并注明两处依赖调用。

**依据**：以实现代码与下游调用为准；同一任务内摘要与正文冲突时，正文是被执行的那个。

**若裁错的代价**：若将来确实要求显式传入 env，Task 4/11 的调用点需同步修改——共 2 处，成本极低。

**模式记录**：这是「摘要与正文脱节」——摘要写完后正文继续演进而摘要没跟上。与 Ruling D 的「新增正确结论但不回头改原论断」、预检的「规则写对了但实例写错了」同属一类：**局部正确、全局失配，且每一处单看都没问题。**
- Ruling E 的文档修正已提交（commit 24f5ca0）。
- Task 3: dispatched (model sonnet, BASE 24f5ca0) — 15 张表的 EntitySchema。派发时携带 **Ruling B 作为强制修改**：全部 bigint 列（含 `messages.seq`/`audit.seq`/`events.id` 三个自增主键）必须挂 `bigintToNumber` transformer，并补一条任务书没有的测试断言 `typeof row.createdAt === "number"`。同时明确禁止为过编译而改行类型为 `any` 或加 `@ts-ignore`——类型安全是本次改造的核心收益，悄悄放弃比不做更糟，遇到这种情况应报 BLOCKED。
- Task 3: 实现者报 DONE_WITH_CONCERNS（commit 5331caa）。测试 283/281pass/0fail/2skip（基线 277/275，新增 6 条）；`tsc` 干净。

### Ruling F：自增主键的列类型必须按方言取值（采纳实现者的偏离）

**实现者的 concern**：任务书把 `messages.seq` / `audit.seq` / `events.id` 三个自增主键在三方言下都声明为 `type: "bigint"`，但 sqlite 建库时报
`AUTOINCREMENT is only allowed on an INTEGER PRIMARY KEY`。已自行改为按方言取类型（sqlite `"integer"`，mysql/postgres `"bigint"`）。

**控制者独立验证**（未采信自述）：
```
INTEGER  → 建表成功
BIGINT   → AUTOINCREMENT is only allowed on an INTEGER PRIMARY KEY
```
sqlite 要求 rowid 别名列的声明类型**逐字是 `INTEGER`**，`BIGINT` 不满足。实现者的诊断与修正都正确。

**裁定**：采纳。这是任务书的缺陷，不是实现者越界。

**这暴露了预检扫描的一次漏判**：扫描表里「3 → 5」那行我写的是「列定义本身逐列比对一致」——实际不一致。Task 5 的 migration 对 sqlite 用的是 `INTEGER PRIMARY KEY AUTOINCREMENT`（正确），Task 3 的 EntitySchema 却写 `bigint`（错误）。**同一份计划里两个任务对同一列的类型说法相反，而我声称比对过。** 与 Ruling E 同类：我做了「比对」这个动作，动作本身产生了完成感，但没有真的逐列对下去。

**这条缺陷是被 Ruling B 强制新增的那条真实建库测试抓到的**——而那条测试是为验证 bigint transformer 加的，与自增类型无关。记录这个巧合的价值在于：**要求"真的建一次库"比要求"断言某个具体行为"覆盖面大得多**，因为前者会撞上所有建库期约束。

**若裁错的代价**：若 sqlite 某天允许 BIGINT 自增，这个分支会成为多余的条件判断——纯冗余，无害。
- Task 3: 审查结论 **Needs fixes**（spec ✅，1 Important + 3 Minor）。审查完成了逐列对照 `server/store.ts`（15 张 CREATE TABLE + 7 个 addColumn），确认列名/可空性/默认值全部一致，无未解释的偏差。
- Task 3: fix round 1/5 dispatched — Important：`tests/db-entities.test.ts:79` 的 `findOneByOrFail({ id: "u_1" } as any)`。审查把该行隔离出来、用项目真实 tsconfig 标志单独类型检查，证明**不加 cast 也是零错误**，即 `as any` 完全不必要。位置最糟：这正是为证明类型正确性而强制新增的那条测试，cast 把要证明的东西擦掉了——测试照样绿，但不再证明任何事。且与实现者 self-review 的「没有使用 any 绕过行类型」直接矛盾，说明该条 self-review 是按印象写的。已要求一并 grep 全 diff 确认无第二处。
- Task 3: minor (deferred): `buildEntities()` 重新赋值模块级 `let` 导出，同进程内对不同方言调用两次会让导出名静默指向不同对象。**这条要带给 Task 4/5 的实现者作为注意事项**（不要每进程调用多于一次）。
- Task 3: minor (deferred): 三方言一致性测试只比对列名，不比对列类型。
- Task 3: minor (deferred): 无静态断言 mysql/postgres 的 `seqType` 解析为 `"bigint"`（仅 sqlite 分支被真实建库测试覆盖）。**下游有覆盖**：Task 5 Step 5 会用真实 pg/mysql 容器跑建表，seqType 错了那里会失败——故不提升为 Important。
- Task 3: fix round 1/5 (1 addressed, 0 open — 类型证明测试里多余的 as any；commits 5331caa..24345d5)。复审独立重跑 `tsc --noEmit` 确认零错误，并**逐条核对了实现者「剩余 any 均为任务书原文」的归因**——7 处全部在任务书里找到逐字对应（含行号），无一处实现者引入。归因属实。
- **Task 3: complete (commits 24f5ca0..24345d5, review clean)**
- Task 4: dispatched (model sonnet, BASE 24345d5) — 连接生命周期、事务与唯一键冲突识别。派发时携带 **Ruling A 作为强制修改**（migration 必须显式 import 类，不能用 glob——esbuild 打包看不见 glob 字符串，会导致生产环境静默不建表），以及 Task 3 遗留的 Minor（`buildEntities()` 重新赋值模块级 let 导出，每进程不得调用多于一次）。
- Task 4: 实现者报 DONE_WITH_CONCERNS（commit 9f8f5e7）。基线 283 条完全不变；本文件 6 条中 2 通过、4 条按设计预期失败，且已确认失败原因均为 `no such table` 而非连接/模块/类型错误。

### Ruling G：采纳 ESM 解构顺序修正，并预先修掉 Task 5/6/7 的同一 bug（commit 728963a）

**实现者的 concern**：任务书测试代码把 `const { Users, Workspaces } = await import(...)` 写在 `initDb()` 之前，会导致那 4 条测试永远因 `undefined` 而非「表不存在」失败。

**控制者独立验证**（未采信自述）：
```
const { X } = await import(m); init();  → X = undefined   （快照）
const ns = await import(m);             → ns.X 是活的
import { X } from m                     → X 是活的
```
`buildEntities()` 在 `initDb()` 内部才给模块级 `let` 导出赋值，故提前解构必然拿到 `undefined`。实现者的诊断与修正都正确。

**裁定**：采纳。且**扫描发现计划里还有 3 处同样的 bug**（Task 5 的 962、Task 6 的 1172、Task 7 的 1381），已一并预先修掉——否则那三个任务的实现者会各踩一次，各烧一个修复轮次。Global Constraints 补入该约束与实测证据。

**这个 bug 的形态值得单独记**：后果是**假失败伪装成预期失败**。Task 4 与 Task 5 的 Step 4 本来就写着「此时预期 FAIL（还没 migration）」，而 `undefined` 导致的失败看起来完全一样。我在派发 Task 4 时恰好写了「必须分辨预期失败与意外失败」——而我自己的计划里就埋着一个现成的例子。

**这也说明 Task 3 的 Minor #1 被我低估了**：我当时记的是「不要每进程调用 buildEntities 多于一次」，而真正的危害面更大——**任何在 initDb() 之前对这些导出的解构或别名都会静默拿到 undefined**。危害不在于调用次数，在于读取时机。

**若裁错的代价**：无。顺序调整不改变任何语义，只是让读取发生在赋值之后。
- Task 4: 审查结论 **Approved**（spec ✅，0 Critical / 0 Important / 1 Minor / 1 ⚠️ 越界）。审查独立重跑测试复现 2 pass / 4 fail 且 4 条失败全为 `no such table`（非 `EntityMetadataNotFoundError`，即 Ruling G 的修正确实生效）；独立跑 `tsc --noEmit` 零错误；并去 `node_modules/typeorm/repository/Repository.d.ts:23` 与 `data-source/DataSource.d.ts:183` 核实 `ObjectLiteral` 约束确为 typeorm@1.1.1 真实要求，非编造理由。三处偏离全部成立。
- Task 4: 审查确认未走禁止的捷径：`synchronize: false` 硬编码无可达 true 路径，`data-source.ts` 内无任何 DDL，迁移骨架 `up()`/`down()` 为空。
- Task 4: minor (deferred): `mkdirSync(..., { mode: 0o700 })` 的权限收紧未在任务书中提及，建议补一行注释说明是沿用 `store.ts` 的既有加固而非静默新增行为。
- **Task 4: complete (commits 24345d5..9f8f5e7, review clean)**
- 计划文本对齐（commit 见下）：Task 4 段落的 glob → 显式 import（Ruling A）、测试的 initDb 顺序（Ruling G）。至此计划与实现无已知分歧。
- Task 5: 实现者报 DONE（commit 82d9b04），带三个发现。测试 292/290pass/0fail/2skip（283 既有 + Task 4 遗留 4 条转绿 + 本任务新增 3 条）。审查已派发（model sonnet，范围 c0e3ee4..82d9b04）。

### Ruling H：Step 5 的三方言冒烟命令是空操作（我的计划缺陷）

**实现者的发现**：`tests/db-data-source.test.ts:8` 有一行无条件的 `delete process.env.DATABASE_URL;`，所以任务书 Step 5 写的
```
DATABASE_URL="postgres://…" npx tsx --test tests/db-data-source.test.ts
DATABASE_URL="mysql://…"    npx tsx --test tests/db-data-source.test.ts
```
**在 `initDb()` 读到那个变量之前就把它删了**——两条命令实际都跑的 sqlite。

**控制者验证**：直接读源文件确认，第 8 行的 `delete` 无条件执行。发现成立。

**严重性**：Step 5 存在的全部意义就是尽早发现方言差异（占位符、大小写、自增主键、布尔、大字段），而它**不具备这个能力**，却会报绿。这是「验证动作看起来做了、实际没做」的又一个实例，与 Ruling D/E/F 同类。

**连带后果**：实现者为真正验证 pg/mysql 用了一个**未提交的临时脚本**——于是三方言证据仓库里无从复现，**与 Task 1 被审查抓出的那个 Important 完全同型**。

**裁定**：作为 Task 5 的修复轮次处理。修法不是给那两条命令打补丁，而是让受影响的测试文件**尊重外部传入的 `DATABASE_URL`**：仅在未提供时才删除并设置 sqlite 临时目录。这同时也是 Task 12 的 `setupTestDb` 夹具需要的语义，提前落地不算超范围。

**若裁错的代价**：若某些单元测试确实必须强制 sqlite（例如断言 sqlite 专有行为），改成尊重外部变量会让它们在 `TEST_DB=pg` 下失败。缓解：只改需要跨方言跑的文件，逐个确认。

**待办**：修复轮次里一并让三方言证据可从提交产物复现（提交冒烟脚本，或让 Step 5 命令真正生效）。
- Task 5: 审查结论 **Approved**（spec ✅，0 Critical / 0 Important / 1 Minor / 1 ⚠️）。审查逐列对照 15 张表与 `entities.ts`，**零分歧**；两处自报修复（postgres camelCase 引号、mysql TEXT DEFAULT 括号化）均验证为正确、必要、三方言一致应用，且确认无「部分应用」。审查自行跑了 `tests/db-migration-baseline.test.ts` 3/3 通过、输出干净。
- Task 5: ⚠️ pg/mysql「全绿」的证据仅存在于未提交的临时脚本，审查标为 "unverified assertion, not evidence"。**与 Task 1 的那个 Important 完全同型。** 已按 Ruling H 派发修复轮次。
- Task 5: fix round 1/5 dispatched — 让 `tests/db-data-source.test.ts` 尊重外部 `DATABASE_URL`（外部传入时用 `dropSchema: true`，否则临时目录跑 sqlite），使任务书 Step 5 的三条命令真正生效、三方言证据可从提交产物复现。已授权它改 Task 4 的文件（仅限 env 处理与 dropSchema 两处），并明确禁止把 `db-migration-baseline.test.ts` 改成跨方言——那个文件用 `sqlite_master` 查表、预造旧结构库，本来就是 sqlite 专属，强行跨方言会毁掉它验证「存量库原样保留」的能力。
- Task 5: minor (deferred): `entities.ts` 的 `BIG_TEXT_COLUMNS` 常量漏 `resources.data`（代码用了 `big()`，常量没列）。源头是 spec 清单先漏的，**spec 侧已修**（7 列 → 8 列，commit 见下）；`entities.ts` 那个常量留给最终全分支审查。该遗漏有内部矛盾：清单里有副本 `resource_versions.data` 却没有原件。
- Task 5: fix round 1/5 (1 addressed, 0 open — 三方言证据不可复现；commits 82d9b04..7f705c6)。复审按要求**用独立于测试输出的证据**（直接 psql/mysql 客户端在运行前后查容器）确立了每次调用实际连的库：无 DATABASE_URL 时两个容器均无表且 ./data 不存在；pg 运行后 16 张表且含 ws_a/ws_ok/u1；mysql 同。pg/mysql 各跑第二遍均通过，证明 dropSchema 生效。四条边界全部守住。
- **Task 5: complete (commits c0e3ee4..7f705c6, review clean)**

## 本批交付完成：Task 1–5 全部 complete，review clean
Task 6 起需等 harness 第 3 期的 `runtime.ts` 删除落地（见计划「前置条件」与 Ruling C）。

## 最终全分支审查（model opus，范围 7360d60..7f705c6）

结论 **Not ready**：3 Important + 若干 Minor。审查逐条用实测而非阅读确立，并明确列出它复核（而非继承）了哪些前置结论。

- **Important 1**：mysql 一个外键都没建——migration 用列内联 `REFERENCES`，mysql 解析后静默丢弃。实测 `KEY_COLUMN_USAGE`：mysql 0 行 / pg 9 行 / sqlite 9 行。
- **Important 2**：4 个级联外键在计划里就漏了（`messages.workspaceId`、`messages.sessionId`、`events.runId`、`actions.runId`）。其余 6 张表的外键都保留了，属不一致遗漏。`api.ts:578/787` 删会话时依赖该级联。
- **Important 3**：索引助手按名字判重，`idx_audit_workspace` 定义已改但在现役库上永久停留旧定义。
- 审查实测确认 **spec §6.3 赖以成立的「单条条件更新 + 查影响行数」在三方言下都返回正确值**（first=1 / second=0）——若某驱动返回 undefined，Task 9/10 会静默失效。
- 审查实测确认**存量库安全**：对 4.6MB 真实库的副本跑基线，只新增 `migrations` 表与一个索引，0 行被改动，13/15 实体可正常读取（`messages`/`audit` 因缺 `seq` 不可读，正是 Task 11 待办）。

- 修复波已派发并完成（commit 6b197fa，7 条 findings 一次性修复）。实现者报 FK 数 mysql 0→13、pg 9→13，三方言级联计数 0/0/0/0。范围化复审已派发（恰好一次，按流程）。

### Ruling I：修正任务执行顺序，新增 Task 5A（commit 见下）

**冲突**（审查发现，控制者验证）：
1. Task 7 的 `auditEntries` 按 `seq` 分页，而 `seq` 要到 Task 11 才存在——按编号走，应用对着真实库坏四个任务之久。
2. 加 `seq` 会让 4 处位置 INSERT 立刻失效（`runtime.ts:1320`、`session-migration-read.test.ts:130,374`、`migrate-sessions.test.ts:90`，均为 8 占位符 vs 9 列）。

两者互锁：不能先加列，也不能先改分页。

**裁定**：新增 **Task 5A**（位置 INSERT 改具名列，新旧 schema 下都正确、与 ORM 解耦、可独立回滚），然后 Task 11 提前到 Task 6 之前。写成「执行顺序修正」小节而非物理重编号——13 个任务重编过一次，再编易错，且编号已被台账与提交信息引用。

**依据**：spec 要求存量库无缝延续且应用可用；任何让应用持续损坏数个任务的顺序都不满足。

**若裁错的代价**：多一个小任务（4 处单行改动）。若实际不需要，Task 5A 可独立回滚且不影响其他任务。

### Ruling J：TypeORM null-in-where 限制写入 Global Constraints

审查实测：`repo.update({ activeRun: null }, …)` 抛 `Null value encountered in property 'activeRun'… IsNull() must be used`。直接关系到 spec §6.3 赖以成立的会话互斥语句（`runtime.ts:520`、`wiring.ts:367`）。已写入 Global Constraints，注明两种可用写法（`IsNull()` 或 QueryBuilder 原始字符串条件），并明确禁止 `{ activeRun: null }`。属于「照直觉写就会错、且错得很晚才发现」的限制。
- 修复波复审：**全部 7 条 ADDRESSED，无新增破坏**。实测复现：FK 数三方言均 13（9 原有 + 4 恢复）；级联删除三方言均全部归 0；`DB_SMOKE` 缺失时在导入数据库模块之前就抛错；4.6MB 存量库副本 14 张表行数逐一不变，只多出 TypeORM 自己的 `migrations` 记账表。额外核实 FK 列定义未被改动、建表顺序满足 mysql/pg 的 CREATE 时约束要求。

### Ruling K：本批完成后**不删除**此工作区

**流程默认**：最终审查干净后删除 `<workspace>`，「git 历史就是记录」。

**裁定：不删。** 本计划 13 个任务只完成 5 个，Tasks 5A/6–13 将在同一份计划上继续。而流程自身的恢复逻辑正是读取 `<workspace>/progress.md` 来判断哪些任务已完成——删掉它，后续会话会**重新派发已完成的任务**，而流程文档明确把这一条列为「观察到的最昂贵的失败」。

此外台账里有 git 历史没有的东西：10 条裁定的完整推理与「裁错的代价」、8 项延后 minor、以及若干跨任务陷阱（`buildEntities` 的模块级 `let`、ESM 解构时机、索引助手按名判重）。这些正是 Tasks 6–13 的实现者需要而提交信息里没有的。

**若裁错的代价**：工作区目录继续占用磁盘（几百 KB，且是 git 忽略的）。相比重复派发整批任务的代价可以忽略。

**重新评估时点**：Task 13 完成、整份计划交付之后。

## 本批最终状态：Task 1–5 complete，最终全分支审查 + 修复波 + 复审均 clean
分支 `feat/orm-multi-database`，范围 7360d60..（修复波 6b197fa 之后）。
后续从「执行顺序修正」小节的顺序继续：Task 5A → Task 11 → Task 6 …

## 收尾（finishing-a-development-branch）
- 集成前在待集成树上重跑完整测试：292 tests / 290 pass / 0 fail / 2 skip，工作区干净。
- 环境：worktree（`.claude/worktrees/orm-multi-db`），命名分支 `feat/orm-multi-database`。
- 基准分支经用户确认为 `feat/harness-migration`。
- **用户选择：保持原样（Option 3）。** 分支与 worktree 均保留，不合并、不删除、无清理动作。
- 下次继续：从「执行顺序修正」小节的顺序走 —— Task 5A（位置 INSERT 改具名列）→ Task 11（seq 迁移）→ Task 6。**Task 6 之前须先向 harness 会话确认 `runtime.ts` 删除已落地（Ruling C）。**

## 前置条件解除（2026-09-24）

harness 第 3 期的 `runtime.ts` 删除已落地于 `feat/harness-migration` 的 `158b946`。**按 Ruling C 独立复测，未采信对方自述**，结果与其一致：

| 指标 | 删除前 | 删除后 |
|---|---:|---:|
| `runtime.ts` 行数 | 1478 | 483 |
| server 调用点 | 84 | **68**（`runtime.ts` 18 → 1） |
| tests 调用点 | 105 | **102**（`runtime-parity.test.ts` 936 行整体删除） |
| 合计 | 191 | 172 |

**Task 5A 范围塌缩**：`server/runtime.ts:1320` 的位置 INSERT 随 `executeRun` 一起被删，`server` 目录里 `INSERT INTO messages` 一处不剩；只余 3 处测试文件（`session-migration-read.test.ts:130,374`、`migrate-sessions.test.ts:90`）。

**重测确实改变了结论**——沿用旧数字会让实现者去 `runtime.ts` 里找 18 处调用点，而那里只剩 1 处。这正是当初立 Ruling C 的理由。

对方另提供两条与本计划相关的信息（未复测，记录备查）：
- 旧运行时的 `liveRuns` 内存表已删净，`totalRunCount()` 只数 `harnessRuns` —— 意味着 `UPDATE sessions SET activeRun=? WHERE … AND activeRun IS NULL` + 查影响行数**现在是唯一**挡住并发运行的机制，spec §6.3 第一类的重要性上升。
- 其在 `studio/events.ts` 新增一处 `UPDATE actions`（修工具执行完不更新终态的缺陷），即 68 中的那 1 处 events.ts。

**状态：Tasks 5A/11/6 的阻塞已解除，等待用户决定是否继续。** 上一批已按用户选择「保持原样」收尾。

## 第二批（2026-09-24 续）

- 合入 feat/harness-migration（merge 3e5d655），带进限制 B/C/D/H 修复、Field 修复。合并后 `tsc` 通过，`npm test` 302 pass / 0 fail。
- 合并后重测调用点：server 68（逐文件与上次一致）、tests 104（+2，来自 integration 的流中途取消用例与 studio-tools 的 waitForEvent/types 辅助函数）、scripts 2。
- 位置 INSERT 仍为 3 处测试文件（migrate-sessions:90、session-migration-read:130/374），与 Task 5A 范围一致。
- Task 5A: dispatched (haiku, BASE 3e5d655) → DONE b0d9625
- Task 5A: 审查 Approved（sonnet，0 issue）。⚠️ 两项由控制者自行核实：真实库副本 `pragma_table_info('messages')` 列序 = id,workspaceId,sessionId,runId,role,content,data,createdAt，具名 INSERT 写入后逐列读回正确。
- **Task 5A: complete (commits 3e5d655..b0d9625, review clean)**

## 预检扫描（第二批：Task 11/6/7/8/9/10/12/13）

完整表格见同目录 `preflight-batch2.md`（opus 只读扫描，对照合并后的现有代码）。10 BLOCKING / 17 NON-BLOCKING。F2 由控制者独立复现（scratchpad/txrace2.mts：两个并发 tx 均 reject，rows=1）。

### Ruling L：新增 Task 4B——事务上下文与 sqlite 串行化（F1 + F2）
- 裁定：Task 6 之前新增 Task 4B，只改 `server/db/data-source.ts`（及其测试）：
  1. `tx()` 用 `AsyncLocalStorage` 携带当前 EntityManager；`repo()` 返回 `(als.getStore()?.manager ?? ds.manager).getRepository(schema)`。嵌套 `tx()` 直接加入外层事务（不开 SAVEPOINT）。
  2. sqlite 方言：进程内异步互斥锁。`tx()` 持锁贯穿整个事务；**事务外的单条语句也要排队**——在 better-sqlite3 的 QueryRunner 的 `query` 这一个收口点拦截：调用方处于持锁事务的 ALS 上下文中则直通，否则为这一条语句获取锁。这样其它请求的语句不会被并入别人的事务、随之回滚。
  3. 新增 Global Constraint：事务体内只允许数据库调用，禁止 await 网络/文件/定时器（sqlite 下会阻塞全部数据库访问）。
  4. 测试：并发两次 `tx()` 都成功且两行都读得回；事务回滚期间另一请求的非事务写入必须留存；pg/mysql 下 `DB_SMOKE=1` 跑回滚测试证明块内语句真的在事务里。
- 依据：spec §6.3 的 check-then-act 与会话互斥都建立在"事务有效"之上；F1 让 pg/mysql 下事务形同虚设，F2 让 sqlite（默认方言）在并发下 500 且半提交。两者都是数据正确性问题。
- 若裁错的代价：sqlite 下所有数据库访问完全串行。better-sqlite3 本身是同步阻塞的，吞吐几乎无损；风险在于某个事务体违反约束 3 去 await 外部调用，会卡住全站——约束写进 Global Constraints 并由审查把关。

### Ruling M：测试夹具提前（F5、N16）
- 裁定：Task 12 Step 1（`tests/helpers/db.ts`）拆成 **Task 12A**，排在 Task 4B 之后、Task 6 之前。Task 12 其余步骤（逐文件迁移测试、三方言脚本）位置不变，但 Task 8 逐文件改 server 代码时同步改对应测试，避免 Task 6–10 期间回归网断掉。
- 若裁错的代价：夹具先于使用者写成，接口可能需要在 Task 6/9/10 里小幅扩充。

### Ruling N：Task 11 修正（F3、F4、N6、N10）
- 注册迁移：Files 与提交路径加 `server/db/data-source.ts`，写明 import 与 `migrations` 数组条目。
- `messages_new` 加回两个表级 `FOREIGN KEY ... ON DELETE CASCADE`（workspaceId、sessionId），测试断言 `PRAGMA foreign_key_list(messages)` 为 2 行；夹具先插父行。
- store.ts:55-76 的 `addColumn` 旧库升级段移入本迁移的 sqlite 分支（幂等：列存在则跳过），Task 6 才能安全删掉它。
- 备份前先 `PRAGMA wal_checkpoint(TRUNCATE)`；Step 5 演练用 `sqlite3 <真实库> ".backup <临时路径>"`，真实库路径为主检出的 `data/studio.sqlite`，只读。
- 代价若错：迁移多一步幂等加列，对新库是空操作。

### Ruling O：Task 10 片段对照现有代码重写（F6、N7）
- 预留占位改用 deferred Promise（沿用 tools.ts 现有先例），不放宽 `harnessRuns` 类型、不用 `"reserved"` 字符串；`harnessTopLevelRuns.add` 与 finally 里 `harnessTopLevelRuns.delete`/`harnessCancelReasons.delete` 原样保留；call_agent 的占位提前到并发检查之后、两次 INSERT 之前。消费者表去掉已删除的 `liveRuns`，补上 `drainHarnessRuns`/`whenRunSettles`。
- 代价若错：无——这是对齐现有代码，不改语义。

### Ruling P：Task 8 修正（F7、F8、N1、N2、N3、N14）
- 删掉 Step 1 的 `cd` 主检出；清单用 `grep -rln 'from "\.\./store"\|from "\./store"\|from "\.\./\.\./server/store"' server scripts` 重新生成（补 studio/events.ts、mcp.ts、studio/harness.ts、studio/models.ts、scripts/migrate-sessions.ts）。
- `scripts/migrate-sessions.ts` 归属 Task 8：它是 sqlite 专属一次性脚本，保留自己的 `node:sqlite`/better-sqlite3 直连，不再从 store 取 `db`；rowid 用法保留（脚本只面向存量 sqlite）。
- 幂等键 255 校验移到 api.ts 读取请求头处、`dispatchRun` 之前（N1）。
- `emit()`：同步签名不变（28 处调用点多在同步回调里），内部按 runId 维护 promise 链串行写入，失败只记日志；保证同一 runId 的 events 按提交顺序递增，SSE 的 `id>?` 游标不跳号（N2）。
- approval.ts：`pending.set` 挪到 INSERT 之后的第一个 await 之前（N3）。
- 真值陷阱以 `tsc` 为准，grep 清单只作辅助（N14）。
- 代价若错：emit 的串行化使同一运行的事件写入有排队延迟（毫秒级）。

### Ruling Q：Task 9 修正（F9、N4、N17）
- 添加成员：`insert().orIgnore()` 再 SELECT 取 id；memberships 的唯一冲突放在最后一条语句并映射为 409。补 pg 下"添加已存在用户"的测试（DB_SMOKE 分支）。
- `takePendingAuth`：DELETE 后检查影响行数为 1，否则返回 null（N4，安全相关）。
- isSetup 并发：`COUNT` 检查与建首个账户放进同一个 `tx()`（Ruling L 后 sqlite 串行、pg/mysql 由事务保证）（N17）。
- 并发注册测试补断言：成功一方的行确实落库。

### Ruling R：Task 12 修正（F10、N12）
- `test:pg`/`test:mysql` 加 `--test-concurrency=1`；DATA_DIR 一律 mkdtemp；沿用 DB_SMOKE 显式确认开关；sqlite 专属测试文件（db-migration-baseline、db-migration-seq、migrate-sessions）在非 sqlite 方言下 skip。删除 `setupTestDb` 里多余的第二次 `runMigrations()`。文件清单删 runtime-parity.test.ts，补 oauth-token-refresh、studio-models-reasoning-retry、artifact-kind、unit。
- pg/mysql 验收用独立容器与端口（5432 被别的项目的容器占用，禁止连接或停止它）。

### Ruling S：小项并入所属任务（N5、N8、N9、N11、N13、N15）
- N5：Task 6 把 `updateResource`（含 archiveResource 的 MAX(version)+1）包进 `transaction`。
- N8：Task 7 的 audit 失败测试改为传 `workspaceId: null` 触发 NOT NULL。
- N9：Task 6 的"可回滚"测试真的调用 `rollbackResource` 并断言内容恢复；预期失败原因以实际运行为准。
- N11：Task 13 Step 5 用 `DATA_DIR` 指向真实库的 `.backup` 副本。
- N13/N15：计划中的调用点数字改用 `.prepare(` 计数，过时行号改为当前行号（wiring 349/353/356、tools 960）。

### 更新后的执行顺序
Task 11 → 4B → 12A → 6 → 7 → 8 → 9 → 10 → 12 → 13
（11 不依赖 4B：迁移由 TypeORM 自己的 queryRunner 执行，不走 `tx()`。）

- 计划修订 commit 7012049（opus）。落实 L–S，另有偏离，控制者逐条采纳：
  - Ruling T：WAL checkpoint 放在 `initDb()` 的 `runMigrations()` 之前（checkpoint busy 则拒绝迁移），不放进迁移体——依据 MigrationExecutor.js:214-216 迁移在事务内、事务内 checkpoint 无法完整执行；另证实迁移期间 better-sqlite3 外键为 OFF（BetterSqlite3QueryRunner.js:58-61），与预检 F4 的说法相反。代价若错：启动时多一次 checkpoint，对新库是空操作。
  - Ruling U：ALS 上下文加 `active` 标记，事务落定后泄漏出去的回调不再被视为"在事务内"。代价若错：多一条测试与一个布尔字段。
  - Ruling V：pg 验收用独立容器 `pi-studio-pg` 端口 5433（5432 属于别的项目）。
  - Ruling W：Task 10 Step 1 的"占位状态下被父运行中止"测试在计划里是空壳，派发时要求实现者参照 tests/studio-tools.test.ts 的 call_agent 夹具补全，不得空提交。
  - Tasks 6/7/13 的提交补了 `git add`（新文件否则 pathspec 报错）。
- Task 11: dispatched (sonnet, BASE 7012049)
- Task 11: DONE 5f2c6ba（实测副本 messages 97→97、audit 18→18）；审查已派（opus）
- Task 11 审查（opus）：Needs fixes。数据安全核心正确（审查独立脚本比对新库/升级库结构一致）。Important 1（plan-mandated，源自我的 Ruling T）：每次启动都做 checkpoint 且 busy 即拒绝启动，已实测复现；Important 2：initDb 失败后 `initializing` 缓存了被拒的 promise、source 未销毁，进程内无法重试。另：报告的 RED 证据里 test 4 的失败原因不可信（该用例不看 seq，旧表本就有外键）。
### Ruling X：撤销 Ruling T 的 checkpoint 闸，改为"仅在有待执行迁移时 VACUUM INTO 备份"
- 裁定：删除 initDb 里的 checkpoint 与 busy 抛错，以及迁移体内的 copyFileSync。改为 initDb 中 sqlite 方言且 `await source.showMigrations()` 为 true 时，在 `runMigrations()` 之前执行 `VACUUM INTO '<备份路径>'`（一致快照、含 WAL 内容、不需要 checkpoint；VACUUM 不能在事务里，所以必须在迁移前）。备份失败则拒绝迁移（此时才是真正的安全问题）。无待执行迁移时不做任何备份/checkpoint。
- 依据：备份只在迁移时有意义；VACUUM INTO 同时解决 Minor 3（checkpoint 与拷贝之间的写入丢失、并发 checkpoint 撕裂拷贝）。
- 代价若错：迁移那一次启动多花一次整库拷贝的时间（4.6MB 级别可忽略）。
- Task 11: minor (deferred): 测试混用 node:sqlite 与 better-sqlite3 两份库，无法模拟"其它连接持锁"（改用 VACUUM INTO 后 WAL 用例需重写，见修复轮）；down() 提示文案写死备份路径；MessageAuditSeq.ts:41-44 多余的 Promise.all。
- Task 11: fix round 1/5 (4 addressed, 1 open — 删旧备份再 VACUUM INTO 非原子，可致零有效备份；+Minor initializing 先置空再 destroy 的竞态窗口; commits 5f2c6ba..08fd2dc)
- Task 11: fix round 2/5 (2 addressed, 0 open; 复审实测残留 tmp 会在每次尝试前被清掉; commits 08fd2dc..4b0fae6)
- Task 11: minor (deferred): 跨进程并发迁移共用固定 tmp 路径可能互删（与 Baseline 一样不防跨进程）；destroy-on-failure 与"残留 tmp"无专门测试。
- **Task 11: complete (commits 7012049..4b0fae6, review clean)**
- Task 4B: dispatched (opus, BASE 4b0fae6)
- Task 4B: DONE 8bd03a9（三方言 db-tx 6/6）；审查已派（opus）
- Task 4B 审查（opus）：Needs fixes。Important 1（plan-mandated）：TypeORM 的隐式事务（save/remove/softRemove 经 EntityPersistExecutor、ds.transaction、QB useTransaction）绕过 query() 锁，已复现"另一请求的 tx() 成功返回但写入被回滚"。
### Ruling Y：sqlite 下禁止锁外的隐式事务
- 裁定：包装共享 queryRunner 的 `startTransaction`：调用方不在持锁事务上下文中则抛中文错误（提示改用 `tx()` 或传 `{ transaction: false }`）；`tx()` 自己的 startTransaction 直通。加测试：锁外 `repo().save()` 被拒且不会与并发 `tx()` 交错。另采纳 Minor 2：锁等待超过 5 秒 `console.error` 打印等待者与持有者的调用栈，只记录不抛错；Minor 3：`tx()` JSDoc 写明"未 await 的调用会并入事务"。
- 依据：Task 4B 的核心承诺是"sqlite 下全部数据库访问串行"，隐式事务是已证实的缺口；抛错优于自动加锁——BEGIN/COMMIT 分散在多次 query() 调用里，无法在单一收口点安全持锁。
- 代价若错：以后写 store 代码时 `save()` 必须显式包 `tx()` 或关掉隐式事务，多一点样板。
- Task 4B: minor (deferred): `sqliteTail` 模块级、closeDb 不重置（只影响测试里永久挂起的事务）。
- Task 4B: fix round 1/5 (3 addressed, 0 open; commits 8bd03a9..de9be2d)。复审实测"另一 tx 开着时锁外 save() 不被拒"的残留：语句排到那个事务之后以自动提交执行，回滚变体 3 次、普通变体 5 次均无丢失、无回滚耦合。
- Task 4B: minor (deferred): 锁外 save/remove 的拒绝不确定（取决于当时是否有别的 tx 在途），可改为直接包装 EntityManager.save/remove 做确定性检测；看门狗在锁易手后可能记错持有者。
- **Task 4B: complete (commits 4b0fae6..de9be2d, review clean)**
- Task 12A: dispatched (sonnet, BASE de9be2d)
- Task 12A: 审查 Approved（sonnet）。
- Task 12A: minor (deferred, plan-mandated): teardownTestDb 不删 mkdtemp 目录，反复跑会在 $TMPDIR 累积；countRows 用字符串拼表名（仅测试内字面量调用）。
- **Task 12A: complete (commits de9be2d..24f482b, review clean)**
### Ruling Z：Task 6 → Task 8 之间允许 tsc 与全量测试为红
- 裁定：沿用计划安排——Task 6/7 只跑聚焦测试，调用方的 await 由 Task 8 补齐。每个任务的报告必须记录 `npm run check` 的错误数和 `npm test` 的失败数（逐文件），作为 Task 8 的对账基线；Task 8 结束时两者都必须回到 0。
- 依据：store 函数异步化是一次性签名变更，拆成"先改被调方、再改调用方"是计划的既定切分；强行每步保持全绿会把 Task 6/7/8 合成一个超大任务。
- 代价若错：这三个任务期间 studio/* 缺少回归网（Ruling M 已部分缓解）；若 Task 8 漏改，会在最后才暴露——由对账基线兜底。
- 注：brief 中的 Co-Authored-By 行写的是旧模型名，派发时要求改为当前行。
- Task 6: dispatched (sonnet, BASE 24f482b)
- Task 6: DONE a4250bc。Ruling Z 基线：tsc 652 错误；npm test 112 tests / 87 pass / 23 fail（15 个文件整体崩溃于静态 `import { db }` 或 Promise<Resource> 误用，另 artifact-kind 8 个子用例）。bigint：transformer 已转 number，unpack 未加转换。
- Task 6 → Task 7 携带：createApiKey 里对 resource() 的调用未 await，agentId 存在性校验静默失效。
- Task 6 → Task 8 携带：seed.ts / studio/events.ts / studio/sessions.ts / runtime.ts 静态具名 import `db`，ESM 加载期即 SyntaxError（服务在 Task 8 前无法启动，符合 Ruling Z）。
- Task 6: 审查 Approved（opus，三方言 scratch 冒烟 4/4）。
- Task 6: minor (deferred): resourceVersions 返回多了 resourceId/workspaceId 字段（API 形状变化，无敏感信息）；rollbackResource 的版本读取与校验在事务外（写入的是已读数据，无害）；concurrency 测试只在 sqlite。
- Task 6 → Task 8 携带：ownSession 返回实体行，archived/needsResume 变成 boolean 而非 0/1，api.ts:769 把 s.archived 回写进 update，需核对。
- **Task 6: complete (commits 24f482b..a4250bc, review clean)**
- Task 7: dispatched (sonnet, BASE a4250bc)
- Task 7: DONE 073de6c。tsc 648（store.ts 0）；npm test 23 fail 与 Task 6 基线同一集合。
- Task 7: 审查 Approved（sonnet）。
- Task 7: minor → 并入 Task 8：createApiKey 未知 agentId 仍 404 的回归测试未提交。
- **Task 7: complete (commits a4250bc..073de6c, review clean)**
- Task 8: dispatched (opus, BASE 073de6c)
- Task 8: DONE 718f41b。tsc 0；npm test 341/339 pass/0 fail/2 skip（连跑 3 次）；build + 真实启动 + demo 运行通过。超出 brief 的行为变更 3 处：runs 终态/释放会话锁/run_finished 同事务且 SSE 先读状态再读事件；decideApproval 条件更新防并发双决策；driveStudioRun 的 404 查找移入 try。未在 pg/mysql 上跑。
- Task 8 测试侧审查（sonnet）：Approved，逐行读完 16 个文件，无断言被放松；变更断言均因签名异步化而等价替换；新增 createApiKey 测试经变异验证有效。minor (deferred → Task 12): legacyDb 每次查询前 flush 全部 runId 的事件链，范围过宽。
- Task 8 服务端审查（opus）：Needs fixes。会话互斥、emit 链、审批顺序、租户隔离、真值陷阱（审查自写 TS 编译器 API 扫描）全部正确；超出 brief 的 3 处改动均判定正确且必要。Important 1：全局并发上限检查与登记之间隔了 await，已复现 20 个并发运行全部放行（上限 12），wiring.ts:353→395 与 tools.ts:966→1018 同型；复现脚本 scratchpad/cap-race.test.mts。
### Ruling AA：并发上限 TOCTOU 归 Task 10 修，不在 Task 8 开修复轮
- 裁定：该问题正是计划 Task 10「并发上限的槽位预留」的职责（Ruling O 已规定 deferred Promise 占位、检查后立即同步预留）。Task 8 标记完成，Important 1 带着复现脚本与审查结论一并交给 Task 10，Task 10 必须以该复现为 RED 用例。
- 同时交给 Task 10：Minor 1 —— `harnessTopLevelRuns.add` 在事务提交后才执行，早到的取消在 pg/mysql 上有窗口；改为事务前加入、失败时移除。
- 交给 Task 9：Minor 4 —— 审批 `settle` 注册前移到 INSERT 之前、失败时删除，彻底关掉 decide 抢在 pending.get 前的微任务竞态；Minor 5 —— 删除 Agent 的"有活跃会话"检查与删除分成了两次 await（check-then-act）。
- Minor 3（emit 在 tx 体内调用会并入事务）→ Task 9 一并加 JSDoc 约束，并让链式写入脱离调用方的 ALS 上下文。
- Minor 2（run_finished 写入失败会连带回滚 runs 终态）→ deferred，最终审查判断。
- 依据：同一缺陷在计划里已有专属任务，现在修等于提前做 Task 10 的一半，且两处修法会互相覆盖。
- 代价若错：Task 8 → Task 10 之间分支上并发上限不可靠——分支不发布、不合并，无实际暴露。
- **Task 8: complete (commits 073de6c..718f41b, 1 Important routed to Task 10 per Ruling AA)**
- Task 9: dispatched (opus, BASE 718f41b)，携带 Ruling AA 的 3 项
- Task 9: DONE_WITH_CONCERNS 1ff0d75, bc6050d。npm test 348/346/0 fail；concurrent-register 三方言各 3 次 5/5。关键偏离：brief 称 COUNT+INSERT 同事务在 pg/mysql 安全——实测不成立，新增 tx() SERIALIZABLE 选项 + setup 序列化失败重试返回 409。
- Task 9: 审查 Approved（opus；pg/mysql 3 路并发 setup×5 轮，每轮恰好 1 个账户）。
### Ruling BB：采纳 Task 9 偏离——tx() 增加 serializable 选项，仅 setup 使用
- 依据：brief 的前提（默认隔离级别下 COUNT+INSERT 同事务安全）经实测在 pg/mysql 不成立；单例唯一约束需要新迁移，advisory lock 引入方言分支，SERIALIZABLE 限定在 setup 一处代价最小。
- 代价若错：嵌套调用时 serializable 被静默忽略（Minor 2）；重试 5 次耗尽回落为无中文文案的 500（需 ≥6 路并发 setup，极不可能）。
- Task 9: minor (deferred): approval register() 同 aid 两个钩子会互相覆盖 resolver（当前 harness 逐个执行 before_tool 不会触发，建议 `if (!pending.has(aid))` 守卫）；嵌套 tx 请求 serializable 应抛错而非静默；mysql INSERT IGNORE 会把非重复类错误降为警告；删除 Agent 的 existsBy 未过滤 activeRun 导致文案不准、孤儿会话竞态（既有）；重试耗尽后无中文文案。
- **Task 9: complete (commits 718f41b..bc6050d, review clean)**
- Task 10: dispatched (opus, BASE bc6050d)，携带 Ruling AA 的 Important 1 + Minor 1 与 Ruling W
- Task 10: DONE 1e2915d。RED：20 并发全放行；GREEN：npm test 355/353/0 fail。自报既有问题 2 条：占位窗口内子运行中止报 invariant fault 而非'运行已终止'；call_agent 外层 resource() 抛错时子 run 行停在 running。
- Task 10: 审查 Approved（opus；三方言跑 concurrency-limit，sqlite 连跑 5 次；release 变异被测试抓到）。
- Task 10: minor (deferred): "恰好 12" 在 pg/mysql 依赖连接池顺序；Ruling W 测试只在 sqlite 下严格证明占位窗口；settleAll 对泄漏的占位无界等待（泄漏回归会表现为挂起）；停机 drain 无法中止仍在占位窗口的顶层运行（最多等 graceMs）；harnessTopLevelRuns 前移无专门测试；既有：占位窗口中止子运行报 invariant fault 文案、call_agent 外层 resource() 抛错时子 run 行停在 running（启动清理会标 interrupted）。
- **Task 10: complete (commits bc6050d..1e2915d, review clean)**
- Task 12: dispatched (opus, BASE 1e2915d)
- Task 12: DONE_WITH_CONCERNS a418828（修 pg/mysql 并发 updateResource 版本号重复，FOR UPDATE）+ 2daea12（测试去 SQL、三方言）。sqlite 353/0 fail/2 skip；pg 330/0/25 skip；mysql 330/0/25 skip。4 处断言 undefined→null。
- Task 12 审查（opus）：Needs fixes。FOR UPDATE 修复经核对正确且充分；迁移忠实、无断言削弱。Important 1：计划中旧的 DB_SMOKE+DATABASE_URL 冒烟命令现在静默跑 sqlite 并报绿（已复现：9 pass/0 skip 实为 sqlite），夹具 setupTestDb 静默删掉 DATABASE_URL 而非拒绝。
- Task 12: fix round 1/5 (2 addressed, 0 open；旧命令实测拒绝；三方言 359：sqlite 357、pg 334、mysql 334 pass，0 fail; commits 2daea12..cd850a8)
- Task 12: minor (deferred): 不经 setupTestDb 的测试文件仍泄漏 $TMPDIR；studio-wiring "卡住的操作"用例 teardown 后迟到写入会重建目录；resource_versions(resourceId,version) 无唯一约束兜底；store.ts 方言判断未复用 isSqlite。
- **Task 12: complete (commits 1e2915d..cd850a8, review clean)**
- Task 13: dispatched (sonnet, BASE cd850a8)
- Task 13: DONE 8a4d7a4。三方言全量 + build 绿；真实库副本验收 10 表行数一致、备份生成、原 data/ 未动；未验：浏览器 UI、API Key 调用路径（副本里没有 key）。
- Task 13: 审查 Approved（sonnet，30 条文档事实逐条对照代码全部 ✅）。
- **Task 13: complete (commits cd850a8..8a4d7a4, review clean)**
## 全部任务完成，进入最终全分支审查
- 最终全分支审查（opus，范围 5c76eef..8a4d7a4）：Ready after fixes。无代码阻断。Important 1：pg/mysql 下仍假设单实例（启动清理全库在途运行 + 进程内状态），文档未说明；Important 2：pg/mysql 下 DATA_DIR 仍须持久化（.encryption-key、sessions JSONL、skills），文档未说明。实测：真实库副本升级 15 表行数一致、seq 顺序与 rowid 一致、重启幂等、生产 bundle 迁移正常、mysql 8 列 longtext。deferred minors 逐条分诊：无一必须合并前修。
### Ruling CC：最终修复波范围
- 修：Important 1、2（文档）；Minor 1 patchAuth 加 pessimistic_write 锁；Minor 2 upsertSessionRow 并发唯一冲突改为捕获后回查（在事务外，避免 pg 25P02）；Minor 3 isUniqueViolation 精确匹配 SQLITE_CONSTRAINT_UNIQUE/PRIMARYKEY；Minor 4 备份文件 chmod 0600；Minor 5/6/7 文档更正（sqlite/pg 键列为 TEXT、mysql 字符集排序规则要求、连接池/TLS 仅经 URL）。
- 不修（记为后续）：Minor 8 既有问题（幂等键全局唯一而非按工作区、importSkill 查重竞态）；以及分诊表中全部 deferred minors。
- 代价若错：修复波变大一点；均为局部改动，由一次范围化复审把关。
- 最终修复波 DONE：fe56a05 796c6ac ce31f38 77d0a32 26b6e1e。sqlite 366/0、pg 341/0、mysql 341/0。
- 最终修复波复审（sonnet）：全部 ADDRESSED，无新破坏。后续项：upsertSessionRow 的'不得在外层 tx 内调用'只靠注释，建议导出 isInsideTx() 做运行时守卫。
