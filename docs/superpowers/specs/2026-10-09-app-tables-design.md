# 应用的结构化数据表（App Tables）设计

日期：2026-10-09 · 分支 `feat/app-tables` · 来源：用户「做应用的 skill 我想支持存储的，所以 skill 中需要知道资产的创建逻辑，比如了解资产 table 类型，然后创建该类型，并存储到 table 中」

## 0. 现状与目标

现状（main 7e79234）：应用只有键值存储 `kumi.data.user/shared.get/set/list/delete`，落在 `asset_tables`（每个应用每个空间每个人一张）+ `table_rows(tableId, key, value)`。
值是任意 JSON，服务端不知道结构：不能按字段筛选、排序、统计，资产库只能逐行看 JSON，Agent 看不到这些数据。

目标：数据表成为有结构的一等资产。应用在 `kumi-app.json` 里声明表结构，SDK 按列插入 / 查询 / 统计，服务端按结构校验；
资产库按列显示、筛选、编辑、导出；Agent 被 @ 了数据表就能查、能做带出处的卡片；app-creator 技能教 Agent 怎么设计和使用。

## 1. 决定（含需要用户拍板的，按推荐先实现）

| # | 问题 | 决定 / 推荐 | 理由 |
|---|---|---|---|
| D1 | 存储方式 | 沿用 `table_rows`：一行一条记录，`value` 是这行的 JSON；加 **固定的索引槽位列**（4 个文本槽、4 个数值槽、2 个唯一槽），被声明为索引 / 唯一的列写进槽位，复合索引 `(tableId, 槽位)`；没索引的列用三种数据库各自的 JSON 函数在本表范围内过滤 | 三种数据库一份迁移、运行时不做 DDL（不会因为发布应用而建索引、锁表，多实例也没有「谁来建索引」的问题）；唯一约束由数据库保证（并发安全）；行数有上限，没索引的过滤是「本表内扫描」，代价可控。详见 §3 |
| D2 | 权限 | **并入现有的 `data.user` / `data.shared`**，不新增 `tables.read:<表>` / `tables.write:<表>` | 授权页对使用者有意义的边界是「只属于我的」还是「全空间共享的」；表都是应用自己的数据，按表、按读写再拆，授权页变长却不多保护什么（应用代码本来就能读写自己的每张表）。只读工具不能写由现有的只读令牌保证。声明了 user 表必须申请 `data.user`，shared 表必须申请 `data.shared`，发布时校验。授权页在这两项下面列出表名 |
| D3 | 键值 API 留不留 | **保留**，定位为「小的单值」：偏好、草稿、界面状态、计数器 | 键值存储一行代码就能用，强行建表反而啰嗦；记录类数据（报名、线索、订单、日志）用表。技能里写明怎么选。键值存储仍是名字为空的那张表（资产库显示为「键 / 值」） |
| D4 | 表什么时候建 | 安装时建好（共享表 + 安装者自己的个人表），之后第一次用到时兜底再建 | 装好就在资产库里看得到；兜底处理安装之后才新增的表与商店应用 |
| D5 | 删除列 / 删除表 | **不删数据**：从 manifest 里去掉的列标为「已停用」（数据保留、不再返回、不参与校验，同名加回来就恢复）；去掉的表保留为资产（标「应用已不再使用」），需要时在资产库里手动删 | 回滚到旧版本、误删列都不会丢数据，也就不需要「破坏性变更确认」这一步。代价：停用列的数据仍占配额（行大小、总量） |
| D6 | 会丢数据的变更 | **拒绝发布**，错误写明哪张表、哪一列、多少行不符合，以及改法（加新列 / 新表） | 发布是 Agent 调用的，「确认」要么流于形式、要么得让用户懂数据迁移；拒绝 + 给出改法最安全 |
| D7 | 写数据的 Agent 工具 | **做** `table_insert` / `table_update`（不做删除），默认关，Agent 设置「允许写数据表」打开才有；只能写本会话 @ 过的表；每次都要确认；按当前用户的资产编辑权限 | 营销场景里 Agent 把线索、结果记进团队表是高频需求；范围由用户 @ 圈定 + 逐次确认 + 开关，风险可控。删除行只在资产库里由人做 |
| D8（用户拍板） | 配额 | 推荐：沿用 `APP_DATA_MAX_BYTES`（默认 20 MB，每应用每空间，键值与表合计）；每表行数 `APP_TABLE_MAX_ROWS` 默认 50,000；每行 ≤ 64 KB | 先按单实例小团队的量级定，上线定价时再按套餐调（记入 LAUNCH-CHECKLIST） |
| D9（用户拍板） | 共享表的行可以被谁改 | 表级 `rowPolicy`：`anyone`（默认，空间成员都能改删任何一行）/ `creator`（只能改删自己建的行；表的管理者——工作空间所有者——都能改） | 报名表、意见箱这类「每人只管自己那条」的场景需要；默认保持现在的语义 |

## 2. Manifest：`tables`

```json
{
  "manifestVersion": 2,
  "name": "活动报名",
  "permissions": ["user.read", "data.shared"],
  "tables": [
    {
      "name": "signups",
      "title": "报名记录",
      "scope": "shared",
      "primaryKey": "email",
      "rowPolicy": "creator",
      "columns": [
        { "name": "email", "title": "邮箱", "type": "email", "required": true },
        { "name": "name", "title": "姓名", "type": "text", "required": true, "maxLength": 50 },
        { "name": "session", "title": "场次", "type": "single_select", "options": ["上午", "下午"], "index": true },
        { "name": "guests", "title": "同行人数", "type": "number", "default": 0 },
        { "name": "owner", "title": "登记人", "type": "user", "default": "$me" },
        { "name": "signed_at", "title": "报名时间", "type": "datetime", "default": "$now", "index": true }
      ]
    }
  ]
}
```

- 表：`name`（`^[a-z][a-z0-9_]{0,39}$`，不能是 `list` / `table` / `then`）、`title`（≤ 60，默认 = name）、`description`（≤ 300）、`scope`（`user` 每人一张 / `shared` 全空间一张）、
  `primaryKey`（可选，列名；不写时用系统生成的 `_id`）、`rowPolicy`（只对 shared 有意义）、`columns`（1–50 列）。一个应用最多 20 张表。
- 列：`name`（同上规则，`_` 开头的是系统字段）、`title`、`type`、`required`、`default`、`options`（选择类）、`index`、`unique`、`maxLength`（text）、`currency`（currency，ISO 代码，默认 `CNY`）、`renamedFrom`（改名，见 §5）。
- 每表最多 4 个 `index` 列（文本类、数值类各最多 4 个），最多 2 个 `unique` 列；主键自动唯一。
- 权限：有 user 表必须申请 `data.user`，有 shared 表必须申请 `data.shared`，否则发布报错。

### 2.1 列类型

| type | 值（JSON） | 校验 / 规范化 | 可索引 | 可做的过滤 |
|---|---|---|---|---|
| `text` | 字符串 | 去首尾空白；≤ maxLength（默认 1000，最多 10000）；索引 / 唯一列 ≤ 255 | ✓ | eq ne gt lt contains in empty |
| `long_text` | 字符串 | ≤ 50000 | ✗ | contains empty |
| `number` | 数字 | 有限数 | ✓ | eq ne gt lt in empty |
| `currency` | 数字（金额） | 有限数，`currency` 只是显示 | ✓ | 同 number |
| `percentage` | 数字（比例，0.12 = 12%） | 有限数 | ✓ | 同 number |
| `date` | `"YYYY-MM-DD"` | 真实存在的日期；默认 `$today` | ✓ | eq ne gt lt in empty |
| `datetime` | ISO 8601，规范成 UTC `YYYY-MM-DDTHH:mm:ss.sssZ` | 也接受毫秒时间戳；默认 `$now` | ✓ | 同 date |
| `boolean` | true / false | — | ✓ | eq ne empty |
| `single_select` | 字符串 | 在 options 里 | ✓ | eq ne in empty |
| `multi_select` | 字符串数组 | 去重，每项在 options 里 | ✗ | contains（含某项）in（含任一项）empty |
| `link` | 字符串 | http(s) URL，≤ 2000（索引列 ≤ 255） | ✓ | eq ne contains empty |
| `email` | 字符串 | 邮箱格式，≤ 254，去空白 | ✓ | eq ne contains in empty |
| `user` | 用户 id | 必须是本工作空间成员；默认 `$me` | ✓ | eq ne in empty |
| `json` | 任意 JSON | 序列化后 ≤ 32 KB | ✗ | empty |

- 空值：没写、`null`、空字符串、空数组都是「空」，存储时不写这个键。`required` 的列不能为空。
- `options`：字符串数组或 `{ value, label?, color? }` 数组，≤ 100 项，value ≤ 100 字。
- 系统字段（只读，每行都有）：`_id`（主键的字符串形式）、`_createdAt` / `_updatedAt`（毫秒）、`_createdBy` / `_updatedBy`（用户 id）。可以用来过滤与排序。

## 3. 存储（三种数据库）

### 3.1 表结构（迁移 `1758000036000-AppTables`）

- `asset_tables` 加 `name`（`VARCHAR(64)`，默认 `''`；`''` 是键值存储）、`schema`（大文本，可空：当前生效的表结构 JSON，键值存储为空）、`schemaHash`（`VARCHAR(64)`，默认 `''`）。
  唯一索引改为 `(workspaceId, appRef, name, userId)`。
- `table_rows` 加 `createdAt` / `createdBy` / `updatedBy`，与槽位：`t1..t4`（文本，`VARCHAR(255)`）、`n1..n4`（`DOUBLE`）、`u1, u2`（文本，唯一）。
  索引 `(tableId, t1)` … `(tableId, n4)`、`(tableId, createdAt)`，唯一索引 `(tableId, u1)`、`(tableId, u2)`（三种数据库的唯一索引都允许多个 NULL）。
- 文本槽位用二进制排序：pg `COLLATE "C"`、mysql `utf8mb4_bin`、sqlite 默认 BINARY。三种数据库的比较与排序因此一致：大小写敏感、按码点排序（mysql 默认排序规则大小写不敏感，不这样做会和另外两个不一样）。

### 3.2 一行怎么存

- `key` = 主键：声明了 `primaryKey` 时是那一列的规范字符串（数字用 JSON 写法），否则系统生成 `r` + 时间 + 随机。主键列不能改（`primary_key_immutable`）。
- `value` = 这一行所有非空列的 JSON（不含系统字段）；`size` = 它的字节数。
- 槽位：表结构里给每个索引 / 唯一列分配一个槽位（文本类 → t，数值类与布尔 → n，唯一 → u）；写行时同时写槽位。组合唯一（表上的 `unique`，第六轮走查后加，见 §11）也占一个 u 槽位，存组合键的哈希。日期、时间按规范字符串存文本槽（字符串顺序 = 时间顺序）。
- 过滤 / 排序用到的列：有槽位就用槽位（走索引）；没有就用 JSON 表达式：
  - sqlite `json_extract(value, '$."col"')`；pg `(value::jsonb ->> 'col')`（文本加 `COLLATE "C"`，数值 `::double precision`）；mysql `JSON_UNQUOTE(JSON_EXTRACT(value, '$."col"'))`（数值 `CAST(... AS DOUBLE)`）。
  - 多选：sqlite `EXISTS (SELECT 1 FROM json_each(value, '$."col"') WHERE value = ?)`；pg `(value::jsonb -> 'col') ? :v`；mysql `JSON_CONTAINS(JSON_EXTRACT(value, '$."col"'), JSON_QUOTE(?))`。
  - `contains`（文本）：`LOWER(expr) LIKE LOWER(%v%) ESCAPE '!'`——三种数据库都不区分大小写。
- 空值永远排在最后（升序降序都是），用 `(expr IS NULL)` 作第一排序键；同值按 `key` 升序，保证翻页稳定。

### 3.3 能力与限制（写进文档）

| 项 | 值 |
|---|---|
| 每表行数 | `APP_TABLE_MAX_ROWS`，默认 50,000 |
| 每行大小 | 64 KB（含停用列的数据） |
| 每应用每空间总量 | `APP_DATA_MAX_BYTES`，默认 20 MB（键值与所有表合计） |
| 每表 | ≤ 50 列，≤ 4 个索引列（文本、数值各 ≤ 4），≤ 2 个唯一列 |
| 查询 | 条件全部是「且」，≤ 20 个；`in` ≤ 100 个值；一页默认 50、最多 200 行；单列排序（+ 主键兜底）；游标翻页 |
| 统计 | `count` / `sum` / `avg` / `min` / `max`，可按一列分组（日期、时间列可按 day / month / year 分桶），≤ 200 组 |
| 性能 | 索引列的等值、范围、排序走索引；没索引的列在本表内扫描（5 万行量级，毫秒到百毫秒级）；`contains` 总是扫描 |
| 不支持 | 跨表 join、或条件、多列排序、全文搜索、事务（单次 `insertMany` 是原子的，≤ 500 行） |

## 4. 运行时

### 4.1 能力（`server/engine/apps/capabilities.ts`，权限见 D2）

| 能力 | 参数 | 返回 |
|---|---|---|
| `tables.list` | — | 声明的表：`{ name, title, description, scope, primaryKey, rowPolicy, columns }`（只列有权限的 scope） |
| `tables.insert` | `{ table, row }` | 新行（含系统字段） |
| `tables.insertMany` | `{ table, rows }`（≤ 500） | `{ rows }`，全部成功或全部失败 |
| `tables.get` | `{ table, id }` | 行或 `null` |
| `tables.update` | `{ table, id, patch, expectedUpdatedAt? }` | 新行；patch 里 `null` 是清空 |
| `tables.delete` | `{ table, id }` | `{ deleted }` |
| `tables.query` | `{ table, where?, sort?, limit?, cursor? }` | `{ rows, nextCursor, users }`（`users`：结果里出现的 user 列的 `{ id: 名字 }`） |
| `tables.count` | `{ table, where? }` | 数字 |
| `tables.aggregate` | `{ table, where?, groupBy?, metrics, sort?, limit? }` | `{ groups: [{ group?, count?, sum_amount?, … }] }` |

- `where`：`{ 列: 值 }`（等于）或 `{ 列: { eq | ne | gt | gte | lt | lte | contains | in | empty: … } }`，多个条件是「且」。`ne` 也匹配空值。
- `sort`：`"列"` / `"-列"`（降序）或 `{ column, direction }`。
- `metrics`：`[{ op: "count" }, { op: "sum", column: "amount", as?: "total" }]`，结果键名默认 `count` / `<op>_<列>`；`groupBy`：`"列"` 或 `{ column, bucket: "day" | "month" | "year" }`。
- 写入（insert / update / delete）是写能力：只读工具令牌不能调、成功记审计 `app.invoke`；shared 表的写入要成员以上（查看者只读）；`rowPolicy: creator` 时只能改删自己建的行。
- 错误码（`KumiError.code`，`details` 带 `{ column?, reason? }`）：`table_not_found`（404，manifest 没声明）、`invalid_row`（400）、`unknown_column`（400）、`invalid_query`（400）、
  `duplicate`（409，主键或唯一列重复）、`row_not_found`（404）、`conflict`（409，`expectedUpdatedAt` 不一致）、`primary_key_immutable`（400）、`not_row_creator`（403）、`row_too_large` / `row_limit` / `quota_exceeded`（413）、`permission_denied`（403，缺权限）。

### 4.2 并发

- 写入在事务里：pg / mysql 先对 `asset_tables` 这一行加共享锁（`FOR SHARE`），核对 `schemaHash` 没变再写；主键 / 唯一冲突由数据库判定后转成 `duplicate`。
- 行数与总量上限在同一个事务里用 `COUNT` / `SUM` 查；pg / mysql 下并发最多超出「并发数 × 单行上限」（与键值存储相同）。
- 死锁 / 序列化失败按数据库建议重试（与键值存储同一套）。

## 5. 表结构变更（重新发布）

每张已存在的表在 `asset_tables.schema` 里存着它当前的结构；manifest 里的是目标结构。

- **发布时检查**（`publish_app`、商店「更新上架版本」、回滚都走这一步）：对这个应用所有已存在的表（所有空间、所有人）算出变更并检查数据，不通过就拒绝发布，错误逐条写明。
- **应用变更**：在表第一次被访问时（应用、资产库、Agent 任一入口），一个事务里改写全部行并更新 `schema`；pg / mysql 先 `FOR UPDATE` 锁住这张表的 `asset_tables` 行。记审计 `table.migrate`。

| 变更 | 处理 |
|---|---|
| 加表 | 自动 |
| 加列 | 自动；有 `default` 的给已有行补上；必填又没有 default 且表里已有行 → 拒绝 |
| 改名 | 新列写 `"renamedFrom": "旧名"`，数据随列名迁移 |
| 去掉列 | 停用（数据保留，不返回；同名加回来恢复，类型不同按改类型处理） |
| 去掉表 | 表保留为资产，标「应用已不再使用」；数据不动 |
| 改 title / description / options 的显示名、颜色 / currency / 加选项 / 改 default / 放宽 required / 增大 maxLength / 加减索引 / 去掉唯一 | 自动（索引变化时重写槽位） |
| 设为必填 | 已有空值时：有 default 就补上，否则拒绝 |
| 加唯一 / 改主键以外的唯一 | 已有重复值 → 拒绝 |
| 减小 maxLength / 删选项 | 已有值超长 / 用到被删的选项 → 拒绝 |
| 改类型 | 逐个值转换（见下），有一个转不了就拒绝；全部能转则自动 |
| 改 scope / 改 primaryKey | 拒绝（用一个新的表名） |

类型转换：number ↔ currency ↔ percentage 直接；任何类型 → text / long_text（转成显示文字，json 转 JSON 文本）；text → number（能解析的数字）、date / datetime（能解析的日期）、boolean（true/false/是/否/1/0）、
single_select（值在 options 里）、email / link / user（格式合法）；single_select → multi_select；multi_select → single_select（每行最多一项）；date ↔ datetime（datetime → date 只在时间是 00:00 UTC 时）；其他组合拒绝。

## 6. 资产库

- 数据表资产详情（`#/assets/:id`）：表格视图，列头显示列名与类型图标，点列头排序（再点降序），筛选栏（列 + 条件 + 值，可加多条），「加载更多」游标翻页，显示行数。
- 有编辑权限的人：新增行、点行编辑（按列类型的表单：选择框、日期、开关、用户选择…）、删除行；同样走服务端校验，记审计 `table.row.insert/update/delete`。
- 「导出 CSV」：当前筛选与排序下的全部行（≤ 行数上限），UTF-8 带 BOM，列头用 title；记审计 `table.export`。
- 键值存储（名字为空的表）保持「键 / 值」视图。
- 分享、转移、删除与其他资产一样；应用已不再使用的表显示提示。
- 接口：`GET /assets/:id/table`（结构与统计）、`POST /assets/:id/table/query`、`POST /assets/:id/table/rows`、`PATCH /assets/:id/table/rows/:rowId`、`DELETE /assets/:id/table/rows/:rowId`、`GET /assets/:id/table/export.csv`。

## 7. Agent

- **@ 数据表**：数据表成为可引用的类型（`REFERENCE_KINDS` 加 `table`）。引用块里写表结构（列、类型、选项）与行数，提示用 `query_table`。
- **`query_table`**（只读、免确认、幂等；会话的引用范围里有数据表或目录时提供）：`{ id, where?, sort?, limit?, cursor?, aggregate?: { groupBy?, metrics } }`。
  返回 `{ id, name, columns, total, rows, nextCursor? }` 或 `{ …, groups }`。结果带 `[step:…]`，卡片直接 `$ref`：`<id>#/rows/0/amount`、`<id>#/groups/1/sum_amount`、整列 `"rows": { "$ref": "<id>#/groups", "map": { … } }`。
- `read_reference` 读数据表 = 不带条件的 `query_table`（结构 + 第一页）。
- **`table_insert` / `table_update`**（D7）：Agent 设置「允许写数据表」（`AgentConfig.tableWrite`，默认关）开了才有；只能写引用范围里、当前用户有编辑权限的表；每次确认（Solo 模式按 Solo 的规则）；同样校验，记审计。

## 8. SDK（`kumi-sdk.js` 与 `tools.js` 里的 `kumi`）

```ts
const t = kumi.tables.signups;                 // 或 kumi.tables.table("signups")
await t.insert({ email, name, session: "上午" });
await t.insertMany([...]);
const row = await t.get("a@example.com");
await t.update(row._id, { guests: 2 }, { expectedUpdatedAt: row._updatedAt });
await t.delete(row._id);
const { rows, nextCursor, users } = await t.query({ where: { session: "上午", guests: { gt: 0 } }, sort: "-signed_at", limit: 50 });
const n = await t.count({ where: { session: "下午" } });
const { groups } = await t.aggregate({ groupBy: "session", metrics: [{ op: "count" }, { op: "sum", column: "guests" }] });
const tables = await kumi.tables.list();
```

错误是 `KumiError { status, message, code, details }`（§4.1 的错误码）。类型在 `kumi-sdk.d.ts`（`TableApi<Row>`）。

## 9. app-creator 技能

`SKILL.md` 加「存数据：表还是键值」一节（何时用哪个、manifest 写法、SDK 要点、错误处理），详细参考放在 `references/tables.md`：
列类型、主键与索引怎么选、user 与 shared 怎么选、rowPolicy、查询 / 统计 / 翻页、表结构变更规则、完整示例「活动报名表」与「线索收集 + 看板」。
模板 `kumi-app.json` 带一张 `notes` 表（个人笔记），`main.ts` 演示 insert / query / delete。

## 10. 测试

- 单元：列类型校验与规范化、manifest 校验（表、列、权限对应）、变更计划（每类变更、转换、拒绝）、where / sort / cursor 解析。
- 三种数据库：插入 / 唯一 / 主键冲突、每种过滤在三库结果一致（含大小写、空值、多选、日期范围）、排序 + 游标翻页无重复无遗漏、count / 聚合 / 分桶、索引槽位与无索引列结果一致。
- 发布时检查与首次访问时迁移（加列补默认、改名、停用、改类型、拒绝的情况）、并发首访只迁移一次。
- 权限与隔离：缺 data.shared、查看者写共享表、rowPolicy creator、user 表按人隔离、按工作空间隔离（商店应用）、只读工具令牌。
- SDK 端到端（真实分发 Worker 跑 tools.js 与前端 SDK 的 Proxy）。
- Agent：@ 数据表、query_table 结果 + `show_card` 的 `$ref` 核对通过、table_insert 需要确认 / 开关、审计。
- 走查 `scripts/app-tables-walkthrough.mjs`：Agent 用 app-creator 做一个带表的应用（脚本模型、本地执行服务）→ 发布 → 安装 → 应用里写行 → 资产库看到表、筛选、编辑、导出 → 会话里 @ 表 → Agent 查询并出卡片；1280×800 / 1280×640 / 420 几何检查。

## 11. 实现记录（2026-10-09）

- 代码：`server/engine/tables/`（`schema.ts` manifest 校验、值规范化、槽位、变更计划与逐行转换；`query.ts` where / sort / 游标 / count / 聚合 → 三库 SQL；`store.ts` 建表、写事务、查重、配额、首访迁移、发布时检查；`api.ts` 资产库接口）、`server/engine/apps/tables-capability.ts`（能力）、`server/engine/tools.ts`（`query_table` / `table_insert` / `table_update`）、`server/engine/references.ts`（@ 数据表）、`src/features/assets/TableGrid.tsx` + `tableModel.ts`（表格视图）、SDK（模板 `kumi-sdk.js` / `.d.ts` 与 `tool-wrapper.ts`）。迁移 `1758000036000-AppTables`。
- 与设计的出入：
  - `ApiError` 加了 `details`（随错误响应发出），宿主桥、SDK、工具包装器一路带到 `KumiError.details`。
  - 能力的权限可以为空串（`tables.list` 不检查授权）；缺权限的拒绝统一带 `code: permission_denied`。
  - `cursor` 接受 `null`（应用可以把上一页的 `nextCursor` 直接传回来）。
  - 系统生成的主键 = `r` + 时间 + 进程内序号 + 随机：`insertMany` 同一毫秒里的行按插入顺序排。
  - 资产库编辑一行时主键不进表单（不能改），写在抽屉的说明里。
  - 聚合放在子查询里再排序（mysql `only_full_group_by`）。
- 已知限制：`contains` 的大小写不敏感在 sqlite / pg 上只覆盖 ASCII 字母（`LOWER` 在 BINARY / `"C"` 排序下的行为），mysql 覆盖全部 Unicode；首访迁移在一个事务里改写整张表；「或」条件、多列排序、跨表查询都没有。
- 测试：`tests/app-tables-schema.test.ts`（纯函数）、`app-tables.test.ts`（能力管线、三库查询语义、游标、聚合、配额、权限与隔离、重新发布的检查与首访迁移、审计）、`app-tables-sdk.test.ts`（界面 SDK 经真宿主、tools.js 经真实分发 Worker）、`app-tables-agent.test.ts`（@ 表、`query_table` 与卡片 `$ref` 核对、写工具的开关与确认、资产库接口、CSV）、`app-tables-ui.test.ts`（表格视图的纯函数）；走查 `scripts/app-tables-walkthrough.mjs`。

### 11.1 组合唯一（第六轮真实模型走查后，2026-10-09）

- 起因：用户要「同一邮箱同一场次不能重复报名」，模型表达不了，退成前端「先查再插」——两个人同时提交会插进两行，服务端也挡不住。
- manifest：表上 `"unique": [["email", "session"]]`，每组 2–4 个不重复的列，不能含主键和 long_text / multi_select / json，组之间按列集合去重；列上的 `unique: true` 照旧。两者合计 ≤ 2 个（主键另算），因为只有 u1 / u2 两个唯一槽位——够用，不为它加迁移。写错时的提示能照着改（写成一维数组、只写一列、列不存在……）。
- 存储：`StoredSchema.uniques = [{ columns, slot }]`；槽位值 = sha256(JSON([[列名, 值], …]按列名排序))，列的顺序不影响；值是 `buildRow` 规范化之后的（文本去首尾空白、邮箱小写、数字 `2` / `"2"` / `2.0` 相同、时间转 UTC）。文本区分大小写，与单列唯一一致（单列唯一的槽位还用于筛选排序，不能折叠大小写；要不区分大小写用 email 类型或写入前转小写）。任一列为空 → NULL，不参与（与 SQL、单列唯一一致；要强制就设必填）。
- 槽位分配沿用旧槽位（按列集合识别），变更计划把组合唯一算进 `dataShape`：加 / 去组合唯一会改写行，变更摘要 `unique add email+session` / `unique drop …`。
- 并发：应用层先查重（同批内、表内），数据库唯一索引兜底；`write()` 捕获唯一冲突，按索引名（`uq_table_rows_u1/u2`）对回约束。测试里 pg / mysql 的并发提交确实走到了数据库这一层（每轮 6 个同时提交只成功 1 个）。
- 错误：主键、单列唯一、组合唯一统一 409 `unique_violation`，`details.columns`（主键是 `[主键列]` 或 `["_id"]`），取代原来的 `duplicate` + `details.column`（系统未上线，不保留旧码）。Agent 的 `table_insert` / `table_update` 撞上时在错误里告诉模型先用 `query_table` 查出已有那一行、再问用户；`query_table` 的列带 `unique: true`、结果带组合唯一。
- 发布检查：加唯一（单列或组合）时已有重复 → 拒绝，写明哪个约束、几组、每组的值与行 `_id`（最多 3 组、每组 5 行；`details.duplicates` 给程序）。只对发布者看得到的表给内容（本空间的共享表、他自己的个人表）；别人的个人表、其他工作空间（商店应用）只给数量。只有重复这一种问题时，提示改成「先在资产库删掉或改掉重复的行再发布」。
- 资产库：表格工具栏写「不能重复：「编号」、「邮箱」 + 「场次」」（含主键）。
- 测试：`tests/app-tables-unique.test.ts`（manifest、槽位、变更计划、写入、并发、绕过预检的数据库层、发布拒绝与隐私、首访迁移，三库）；走查 `scripts/app-tables-walkthrough.mjs` 加了组合唯一与同时提交。
