# 应用的数据表（kumi.tables）参考

应用的记录类数据存在**数据表**里：在 `kumi-app.json` 的 `tables` 里声明结构，Kumi 按结构校验每一次写入。
每张表是工作空间资产库里的一个「数据表」资产：团队可以按列查看、筛选、排序、导出 CSV，有编辑权限的人能直接改行；
用户在会话里 @ 这张表，Agent 就能用 `query_table` 查询和统计，结果能直接做成卡片。

目录：1 什么时候用表 · 2 设计表结构（2.4 唯一约束与去重） · 3 声明 · 4 SDK · 5 查询、翻页与统计 · 6 错误处理 · 7 权限 · 8 改表结构（重新发布）· 9 限制 · 10 示例「活动报名表」 · 11 示例「线索收集 + 看板」

## 1. 什么时候用表，什么时候用键值

| 数据 | 用 | 例子 |
|---|---|---|
| 一条条的记录，会越来越多 | 数据表 | 报名、线索、订单、反馈、任务、日志、打卡、投放记录 |
| 要按字段筛选、排序、统计 | 数据表 | 「上午场有多少人」「每个渠道花了多少」 |
| 团队要在资产库里看、导出；Agent 要读 | 数据表 | 共享名单、线索池 |
| 几个小的单值 | 键值 `kumi.data` | 偏好设置、表单草稿、上次选的筛选、计数器 |

不要把一个列表整个存进一个键值（`data.shared.set("signups", [...])`）：并发写会互相覆盖，超过 256 KB 就存不下，团队和 Agent 也读不了。

## 2. 设计表结构

先在 `APP_NOTES.md` 的「数据」一节写下每张表：表名、给谁（个人 / 共享）、每一列的名字、类型、是否必填、主键、要筛选排序的列。

### 2.1 列类型

| type | 存什么 | 写入时 | 适合 |
|---|---|---|---|
| `text` | 一行文字 | 去首尾空白；默认 ≤ 1000 字，`maxLength` 可改（≤ 10000）；建索引 / 唯一时 ≤ 255 | 姓名、公司、标题 |
| `long_text` | 长文字 | ≤ 50000 字；不能建索引、排序 | 备注、正文、反馈内容 |
| `number` | 数字 | 有限数；数字字符串会转成数字 | 数量、分数 |
| `currency` | 金额（数字） | 同 number；列上写 `currency`（ISO 代码，默认 CNY）只用于显示 | 预算、花费、客单价 |
| `percentage` | 比例（数字） | **存 0.12 表示 12%** | 转化率、折扣 |
| `date` | `"YYYY-MM-DD"` | 必须是真实日期；默认值可写 `"$today"`（UTC 日期） | 活动日期、生日 |
| `datetime` | ISO 8601 | 规范成 UTC，如 `2026-10-09T01:30:00.000Z`；也接受毫秒时间戳；默认值可写 `"$now"` | 报名时间、跟进时间 |
| `boolean` | true / false | 只接受布尔值 | 是否到场、是否付费 |
| `single_select` | 选项之一 | 必须在 `options` 里 | 状态、阶段、渠道 |
| `multi_select` | 选项数组 | 每项在 `options` 里，去重，按 options 顺序存；不能排序 | 标签、兴趣 |
| `link` | http(s) 链接 | ≤ 2000（索引列 ≤ 255） | 落地页、资料链接 |
| `email` | 邮箱 | 校验格式，**转成小写** | 联系邮箱 |
| `user` | 工作空间成员的用户 id | 必须是本空间成员；默认值 `"$me"` = 当前使用者 | 负责人、提交人 |
| `json` | 任意 JSON | ≤ 32 KB；只能判断空不空 | 少量结构化附加信息（尽量拆成列） |

`options` 写成字符串数组 `["新线索", "已联系"]`，或 `[{ "value": "won", "label": "赢单", "color": "green" }]`（存 value，显示 label）。最多 100 项。

空值：没写、`null`、空字符串、空数组都算空。`required: true` 的列不能为空；查询结果里空列是 `null`。

### 2.2 个人表还是共享表（scope）

- `"scope": "user"`：每个使用者一张，只有自己看得到（资产库里也是私有的）。个人笔记、我的待办、我的草稿箱。
- `"scope": "shared"`：全工作空间一张。报名名单、线索池、团队看板。工作空间的查看者只能读，成员以上能写。
- 共享表可以加 `"rowPolicy": "creator"`：成员只能改、删自己添加的行（工作空间所有者都能改）。报名表、意见箱用它，防止别人改掉你的报名。默认 `"anyone"`。

**scope 发布后不能改**（数据不会在个人表和共享表之间搬）。要改就换一个表名。

### 2.3 主键

- 有天然唯一的字段（邮箱、手机号、订单号、工号）就写 `"primaryKey": "email"`：同一个值再插入会得到 `unique_violation`，`get(id)` / `update(id)` / `delete(id)` 的 id 就是这个值。主键列自动必填、**不能修改、发布后不能换**。
- 没有就不写：系统生成 `_id`（按创建先后递增），用 `row._id` 去 get / update / delete。

### 2.4 索引与唯一约束

- 经常用来**筛选或排序**的列加 `"index": true`：等于、范围、排序走索引。文本类（text、select、email、link、user、date、datetime）最多 4 个，数值类（number、currency、percentage、boolean）最多 4 个。
- 没加索引的列也能筛选、排序（在这张表里扫描，几万行以内很快）；`contains`（包含）总是扫描。
- **一列不能重复**（但又不是主键）：在列上写 `"unique": true`。
- **几列合起来不能重复**：在表上写 `"unique": [["email", "session"]]`（组合唯一，每组 2–4 列）。「同一邮箱同一场次不能重复报名」「同一个人同一天只能打一次卡」「同一订单同一商品只有一行」都用它。
- 列上的 unique 与表上的组合唯一**合计最多 2 个**（主键另算）。long_text、multi_select、json 不能建索引，也不能放进唯一约束。
- 重复写入（insert、insertMany、update 都算）得到 `KumiError`，`code: "unique_violation"`，`details.columns` 是撞上的约束的列，例如 `["email", "session"]`。

比较规则（单列与组合一样）：按存进去的值比较——文本去掉首尾空白，邮箱转成小写，数字 `2`、`"2"`、`2.0` 相同，时间按 UTC 比较。文本**区分大小写**：要不区分大小写去重就用 `email` 类型，或在写入前统一转小写。
**任何一列为空，这一行就不参与这个唯一约束**（和数据库的 NULL 一样）：要强制「每个人每场只能报一次」，把这几列都设成 `required: true`。

#### 用唯一约束做幂等与去重

- **不要「先查再插」**：`query` 看没有重复再 `insert`，两个人同时提交时两边都查不到，就会插进两行。把「不能重复」写成唯一约束，由 Kumi 在服务端（数据库的唯一索引）保证——同时提交只有一个成功，另一个得到 `unique_violation`。
- 前端照常 `insert`，**把 `unique_violation` 当作正常结果处理**：提示「你已经报过这一场了」、高亮 `details.columns` 里的输入框，必要时用这几列 `query` 出已有的那一行，给「查看 / 修改我的报名」的入口。不要自动重试同样的值。
- 防止重复点击、网络重试造成重复：给表加一个前端生成的请求 id 列（例如 `"name": "request_id", "type": "text", "unique": true, "maxLength": 64`），每次打开表单生成一个 `crypto.randomUUID()`，提交带上；重试时撞上 `unique_violation` 就说明上一次已经成功了。
- 「有就改、没有就加」：先 `insert`，捕获 `unique_violation` 后按这几列 `query` 出那一行再 `update`。
- 已经上线的表要加唯一约束：重新发布时如果已有重复，发布会被拒绝并列出重复的值和行的 `_id`；先在资产库里删掉或改掉重复的行，再发布。

### 2.5 系统字段

每行都有，只读，可以筛选和排序：`_id`、`_createdAt`、`_updatedAt`（毫秒时间戳）、`_createdBy`、`_updatedBy`（用户 id）。
已经有 `_createdAt` 就不用再加「创建时间」列；要让用户自己填的时间（预约时间）才单独加列。

## 3. 在 kumi-app.json 里声明

```json
{
  "manifestVersion": 2,
  "name": "event-signup",
  "permissions": ["user.read", "data.shared"],
  "tables": [
    {
      "name": "signups",
      "title": "报名记录",
      "description": "活动报名名单",
      "scope": "shared",
      "rowPolicy": "creator",
      "unique": [["email", "session"]],
      "columns": [
        { "name": "email", "title": "邮箱", "type": "email", "required": true, "index": true },
        { "name": "name", "title": "姓名", "type": "text", "required": true, "maxLength": 50 },
        { "name": "company", "title": "公司", "type": "text", "maxLength": 100 },
        { "name": "session", "title": "场次", "type": "single_select", "options": ["上午", "下午"], "required": true, "index": true },
        { "name": "guests", "title": "同行人数", "type": "number", "default": 0 },
        { "name": "attended", "title": "已到场", "type": "boolean", "default": false },
        { "name": "signed_at", "title": "报名时间", "type": "datetime", "default": "$now", "index": true }
      ]
    }
  ]
}
```

- 表名、列名：小写字母开头，只用小写字母、数字、`_`，≤ 40。表名不能是 `list`、`table`、`then`。
- `title` 是给人看的名字（资产库的列头、Agent 看到的说明），用用户的语言写。
- 一个应用最多 20 张表，一张表最多 50 列。
- 有 `scope: "user"` 的表要申请 `data.user`，有 `scope: "shared"` 的表要申请 `data.shared`。不需要另外的权限。

表在使用者安装应用时自动建好（共享表 + 他自己的个人表），之后第一次用到时兜底建。资产库里的名字是「应用名 · 表的 title」。

## 4. SDK

前端（`src/kumi-sdk.js`）和 `tools.js` 里的 `kumi` 用法相同：

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
await kumi!.ready();

type Signup = { email: string; name: string; company?: string; session: "上午" | "下午"; guests: number; attended: boolean; signed_at: string };
const signups = kumi!.tables.table<Signup>("signups");   // 或 kumi.tables.signups（不带类型）

const row = await signups.insert({ email, name, session: "上午" });          // 返回完整的行（含默认值与系统字段）
await signups.insertMany([{ … }, { … }]);                                    // ≤ 500 行，全部成功或全部失败
const one = await signups.get(row._id);                                      // 主键 / _id；没有返回 null
await signups.update(one!._id, { guests: 2 }, { expectedUpdatedAt: one!._updatedAt }); // patch 里 null = 清空
await signups.delete(one!._id);                                              // { deleted: true | false }
const { rows, nextCursor, users } = await signups.query({ where, sort, limit, cursor });
const n = await signups.count({ where });
const { groups } = await signups.aggregate({ where, groupBy, metrics, sort, limit });
const tables = await kumi!.tables.list();                                    // 声明的表与列（只列有权限的）
```

- `insert` 不需要传有默认值的列，也不需要传系统字段；传了以 `_` 开头的键会被忽略（可以把读出来的行改完直接传回去）。
- `update` 只改给了的列；主键列不能改。并发改同一行时传 `expectedUpdatedAt`，别人先改过会得到 `conflict`，提示刷新。
- `query` 结果里的 `users` 是结果中出现的用户（user 列、创建人、修改人）的 `{ id: 名字 }`，用来显示名字。

## 5. 查询、翻页与统计

### 5.1 where

```ts
{ session: "上午" }                                  // 等于
{ guests: { gt: 0 } }                                // 大于；gte、lt、lte 同理
{ session: { ne: "下午" } }                          // 不等于（空值也算「不等于」）
{ company: { contains: "kumi" } }                    // 包含（拉丁字母不区分大小写）
{ session: { in: ["上午", "下午"] } }                // 是其中之一（≤ 100 个）
{ company: { empty: true } }                         // 为空；false = 不为空
{ tags: { contains: "vip" } } / { tags: { in: ["vip", "new"] } }   // 多选：含某项 / 含任一项
{ signed_at: { gte: "2026-10-01", lt: "2026-11-01" } }             // 日期、时间范围（日期写 YYYY-MM-DD）
{ _createdBy: me.user.id }                           // 系统字段
{ session: "上午", guests: { gt: 0, lte: 5 } }       // 多个条件是「且」，最多 20 个
```

- 文本的「等于」区分大小写（email 列写入时已转小写，查询时也会转）。
- 只有「且」，没有「或」：要「A 或 B」用 `in`，或者查两次。
- 每种类型能用的条件：text 全部；number / currency / percentage / date / datetime：eq ne gt gte lt lte in empty；select / user：eq ne in empty；multi_select：contains in empty；long_text：contains empty；boolean：eq ne empty；json：empty。

### 5.2 排序与翻页

```ts
let cursor: string | null = null;
const all: Row[] = [];
do {
  const page = await signups.query({ where: { session: "上午" }, sort: "-signed_at", limit: 100, cursor });
  all.push(...page.rows);
  cursor = page.nextCursor;
} while (cursor && all.length < 1000);
```

- `sort`：`"列"` 升序、`"-列"` 降序，或 `{ column, direction }`。只能按一列排，同值按主键排；空值永远在最后。不写时按创建先后（`_createdAt` 升序）。
- `limit` 1–200，默认 50。**列表页必须翻页**：显示前 50 条 +「加载更多」，不要一次把整张表读回来。
- `cursor` 只对同一个 `sort` 有效；换了排序要从头查。
- 总数用 `count({ where })`，不要用 `rows.length`。

### 5.3 统计

```ts
// 每个场次的人数与同行人数合计，按人数从多到少
const { groups } = await signups.aggregate({
  groupBy: "session",
  metrics: [{ op: "count" }, { op: "sum", column: "guests", as: "guests" }],
  sort: "-count",
});
// → [{ group: "上午", count: 42, guests: 15 }, { group: "下午", count: 30, guests: 8 }]

// 按月统计（日期 / 时间列可以按 day / month / year 分桶，UTC）
await signups.aggregate({ groupBy: { column: "signed_at", bucket: "month" }, metrics: [{ op: "count" }] });
// → [{ group: "2026-10", count: 50 }, …]

// 不分组：整张表（或 where 范围内）的合计
await deals.aggregate({ where: { stage: "won" }, metrics: [{ op: "sum", column: "amount" }, { op: "avg", column: "amount" }] });
// → [{ sum_amount: 128000, avg_amount: 32000 }]
```

- `op`：`count`（不写 column = 行数；写 column = 该列不为空的行数）、`sum` / `avg`（数值列）、`min` / `max`（数值、日期、文本）。最多 10 个。
- 结果的键名默认 `count`、`<op>_<列>`，可以用 `as` 改。分组的值在 `group`，空值是 `null`（排在最后）。
- `sort`：`"group"` 或某个指标的键名（降序加 `-`）；最多 200 组，超出时 `truncated: true`。
- 看板、仪表盘的数字一律用 aggregate 让 Kumi 算，不要把行读回来自己加（又慢又会漏掉没翻到的页）。

## 6. 错误处理

失败抛 `KumiError`：`status`、按使用者语言写好的 `message`、程序判断用的 `code`、细节 `details`。界面上要把 `message` 显示出来。

| code | status | 什么时候 | 界面怎么做 |
|---|---|---|---|
| `invalid_row` | 400 | 某一列不合法（必填为空、不是选项、格式不对） | `details.column` 是列名：在那一栏下面显示 message |
| `unknown_column` | 400 | 写了 manifest 里没有的列 | 代码 bug，改代码 |
| `invalid_query` | 400 | where / sort / cursor 不对 | 代码 bug |
| `table_not_found` | 404 | manifest 没声明这张表 | 声明后重新发布 |
| `unique_violation` | 409 | 主键、唯一列或组合唯一重复（`details.columns` 是约束的列，例如 `["email", "session"]`） | 「你已经报过这一场了」，高亮这几个输入框；不要自动重试（见 2.4） |
| `row_not_found` | 404 | update 的行不存在（被删了） | 刷新列表 |
| `conflict` | 409 | `expectedUpdatedAt` 对不上（别人刚改过） | 「这一条刚被别人改过」+ 刷新 |
| `primary_key_immutable` | 400 | update 改了主键 | 不要改主键；删了重建 |
| `not_row_creator` | 403 | `rowPolicy: creator` 的表改别人的行 | 只给自己的行显示编辑按钮（比较 `_createdBy` 与 `user.get()` 的 id） |
| `permission_denied` | 403 | 缺 `data.user` / `data.shared`（使用者撤销了授权） | 提示到应用的权限里重新授权 |
| （无 code） | 403 | 查看者写共享表 | 查看者只显示只读界面 |
| `row_too_large` / `row_limit` / `quota_exceeded` | 413 | 一行超过 64 KB / 表超过 5 万行 / 应用数据超过 20 MB | 提示清理旧数据；大文件存资产 |
| （无 code） | 429 | 调用太频繁（每分钟 120 次） | 合并请求：用 insertMany、aggregate |

```ts
async function submit(form: Signup) {
  try {
    await kumi!.tables.signups.insert(form);
    showToast("报名成功");
  } catch (e) {
    if (!(e instanceof KumiError)) throw e;
    if (e.code === "unique_violation") return showError("你已经报过这一场了", e.details?.columns);
    if (e.code === "invalid_row" && e.details?.column) return showFieldError(e.details.column, e.message);
    showError(e.message);
  }
}
```

## 7. 权限

- 个人表要 `data.user`，共享表要 `data.shared`，使用者安装时一起确认；授权页会列出表名。每次调用都在服务端检查，写操作记审计。
- 共享表：查看者只能读；成员以上能写；`rowPolicy: "creator"` 时只能改删自己的行（所有者例外）。
- 个人表：每个人只看得到自己的。
- `tools.js` 里声明为 `effect: "read"` 的工具只能读表，写会被拒绝（403）。
- 资产库里，个人表是使用者自己的私有资产；共享表归工作空间所有者、成员可编辑，可以像其他资产一样分享、移动、删除。

## 8. 改表结构（重新发布）

每次 `publish_app`，Kumi 把新的 `tables` 和已经存在的表（所有使用者、所有工作空间）对比；表在下一次被访问时按新结构改写。

| 改动 | 结果 |
|---|---|
| 加表 | 直接生效 |
| 加列 | 生效；写了 `default` 的给已有行补上。**必填又没有 default 的新列，表里已有数据时拒绝**——加 default 或者先不设必填 |
| 改列名 | 新列写 `"renamedFrom": "旧名"`，数据跟着走；之后的版本可以去掉 renamedFrom |
| 去掉一列 | 列停用：数据保留但不再返回、不再校验；以后同名加回来，数据恢复 |
| 去掉一张表 | 表留在资产库里（标「应用已不再使用」），数据不动 |
| 改 title、说明、选项的显示名 / 颜色、加选项、改 default、加减索引、去掉唯一（单列或组合）、放宽必填、增大 maxLength | 直接生效 |
| 设为必填 | 已有空值时：有 default 就补上，否则拒绝 |
| 加唯一（列上的 unique 或表上的组合唯一） | 已有重复值时拒绝，错误里写明重复的值和行的 `_id`（别人的个人表只给数量） |
| 减小 maxLength、删选项 | 已有数据超长 / 还在用那个选项时拒绝 |
| 改类型 | 每个值都能转换才生效，否则拒绝（见下） |
| 改 scope、改 primaryKey、改主键列的类型 | 拒绝：用一个新的表名 |

能转换的类型：number ↔ currency ↔ percentage；任何类型 → text / long_text；text → number / date / datetime / boolean / single_select / email / link（每个值都要合法）；single_select → multi_select；multi_select → single_select（每行最多一项）；date → datetime；datetime → date（时间都是 00:00 UTC 时）。

被拒绝时 `publish_app` 返回错误，写明哪张表、哪一列、多少行不符合。**不要为了发布成功去删数据**：改用新的列（例如 `amount_num`）或新的表名，必要时在应用里加一个「迁移」按钮把旧列的值算出来写进新列。

## 9. 限制

- 每张表最多 5 万行（`row_limit`），每行 ≤ 64 KB（含停用列的数据）。
- 一个应用在一个工作空间所有表 + 键值合计默认 20 MB（`quota_exceeded`）。
- 每个使用者对每个应用每分钟最多 120 次调用（界面与工具合计）。
- 没有跨表 join、没有「或」条件、只能单列排序、没有全文搜索；`insertMany` 是唯一的原子批量写。
- 大文件（图片、PDF）不要放进表：用 `kumi.assets.save` 存成资产，表里存资产 id。

## 10. 示例：活动报名表

需求：市场部办一场活动，分上午、下午两场；同事把报名链接发给客户经理，客户经理替客户登记；**同一邮箱同一场次不能重复报名**（可以两场都报）；每个人只能改自己登记的；页面上显示上午 / 下午各多少人；主办方要导出名单。

`kumi-app.json`：

```json
{
  "manifestVersion": 2,
  "name": "event-signup",
  "description": "活动报名登记与统计",
  "icon": "icon.svg",
  "entry": "/",
  "agents": {},
  "permissions": ["user.read", "data.shared"],
  "tables": [
    {
      "name": "signups",
      "title": "报名记录",
      "scope": "shared",
      "rowPolicy": "creator",
      "unique": [["email", "session"]],
      "columns": [
        { "name": "email", "title": "邮箱", "type": "email", "required": true, "index": true },
        { "name": "name", "title": "姓名", "type": "text", "required": true, "maxLength": 50 },
        { "name": "company", "title": "公司", "type": "text", "maxLength": 100, "index": true },
        { "name": "session", "title": "场次", "type": "single_select", "options": ["上午", "下午"], "required": true, "index": true },
        { "name": "guests", "title": "同行人数", "type": "number", "default": 0 },
        { "name": "owner", "title": "登记人", "type": "user", "default": "$me" }
      ]
    }
  ],
  "tools": [],
  "network": [],
  "backend": null
}
```

要点：一个人可以报两场，所以邮箱不是主键；「同一邮箱同一场次不能重复」写成组合唯一 `[["email", "session"]]`，邮箱和场次都必填（空值不参与唯一约束）。不要在前端先 `query` 再 `insert` 来查重。

`src/main.ts`（要点）：

```ts
import "./kumi-theme.css";
import "./style.css";
import { kumi, KumiError } from "./kumi-sdk.js";

type Signup = { email: string; name: string; company?: string; session: string; guests: number; owner: string };
const signups = kumi!.tables.table<Signup>("signups");
let me = "";
let cursor: string | null = null;

async function init() {
  await kumi!.ready();
  me = (await kumi!.user.get()).user.id;
  await Promise.all([loadStats(), loadPage(true)]);
}

async function loadStats() {
  const { groups } = await signups.aggregate({ groupBy: "session", metrics: [{ op: "count" }, { op: "sum", column: "guests", as: "guests" }] });
  renderStats(groups); // [{ group: "上午", count, guests }, …]
}

async function loadPage(reset = false) {
  if (reset) cursor = null;
  const page = await signups.query({ sort: "-_createdAt", limit: 50, cursor });
  renderRows(page.rows, page.users, { append: !reset, canEdit: (r) => r._createdBy === me });
  cursor = page.nextCursor;
  showLoadMore(!!cursor);
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  submit.disabled = true;
  try {
    await signups.insert({ email: f.email.value, name: f.name.value, company: f.company.value, session: f.session.value, guests: Number(f.guests.value) || 0 });
    form.reset();
    await Promise.all([loadStats(), loadPage(true)]);
  } catch (err) {
    // 同一邮箱同一场次已经报过（两个人同时提交也只会成功一个）：当作正常结果提示，不要重试
    if (err instanceof KumiError && err.code === "unique_violation") showError(`${f.email.value} 已经报过${f.session.value}场了`, err.details?.columns);
    else if (err instanceof KumiError && err.code === "invalid_row") showFieldError(err.details?.column, err.message);
    else showError((err as Error).message);
  } finally {
    submit.disabled = false;
  }
});
```

主办方在资产库打开「活动报名 · 报名记录」就能筛选、导出 CSV；在会话里 @ 这张表问「上午场有哪些公司」，Agent 用 `query_table` 查。

## 11. 示例：线索收集 + 看板

需求：销售团队把线索录进来，按阶段在看板上拖动；看板顶部显示每个阶段的数量和金额；Agent 能帮忙录线索、查本月赢单。

```json
"permissions": ["user.read", "data.shared"],
"tables": [
  {
    "name": "leads",
    "title": "线索",
    "scope": "shared",
    "columns": [
      { "name": "company", "title": "公司", "type": "text", "required": true, "maxLength": 100, "index": true },
      { "name": "contact", "title": "联系人", "type": "text", "maxLength": 50 },
      { "name": "email", "title": "邮箱", "type": "email", "unique": true },
      { "name": "stage", "title": "阶段", "type": "single_select", "required": true, "default": "new", "index": true,
        "options": [{ "value": "new", "label": "新线索" }, { "value": "contacted", "label": "已联系" }, { "value": "proposal", "label": "方案中" }, { "value": "won", "label": "赢单" }, { "value": "lost", "label": "输单" }] },
      { "name": "amount", "title": "预计金额", "type": "currency", "currency": "CNY", "index": true },
      { "name": "source", "title": "来源", "type": "single_select", "options": ["官网", "展会", "转介绍", "广告"] },
      { "name": "tags", "title": "标签", "type": "multi_select", "options": ["重点", "复购", "海外"] },
      { "name": "owner", "title": "负责人", "type": "user", "default": "$me", "index": true },
      { "name": "next_at", "title": "下次跟进", "type": "datetime", "index": true },
      { "name": "note", "title": "备注", "type": "long_text" }
    ]
  }
],
"tools": [
  { "name": "add_lead", "description": "录入一条销售线索（公司必填）", "effect": "write",
    "parameters": { "type": "object", "properties": { "company": { "type": "string" }, "contact": { "type": "string" }, "email": { "type": "string" }, "amount": { "type": "number" }, "source": { "type": "string", "enum": ["官网", "展会", "转介绍", "广告"] } }, "required": ["company"] } },
  { "name": "pipeline_summary", "description": "各阶段的线索数与预计金额", "effect": "read", "parameters": { "type": "object", "properties": {} } }
]
```

看板（`src/main.ts` 要点）：

```ts
const leads = kumi!.tables.leads;
const STAGES = ["new", "contacted", "proposal", "won", "lost"];

async function loadBoard() {
  // 每列最多显示 50 张，列头显示总数与金额（aggregate 算，不受显示条数限制）
  const [summary, ...columns] = await Promise.all([
    leads.aggregate({ groupBy: "stage", metrics: [{ op: "count" }, { op: "sum", column: "amount", as: "amount" }] }),
    ...STAGES.map((stage) => leads.query({ where: { stage }, sort: "-amount", limit: 50 })),
  ]);
  renderBoard(STAGES, columns, summary.groups);
}

async function moveCard(row: { _id: string; _updatedAt: number }, stage: string) {
  try {
    await leads.update(row._id, { stage }, { expectedUpdatedAt: row._updatedAt });
  } catch (e) {
    if (e instanceof KumiError && e.code === "conflict") showToast("这条线索刚被别人改过，已刷新");
    else showToast((e as Error).message);
  }
  await loadBoard();
}
```

`tools.js`：

```js
export default {
  async add_lead(args, { kumi }) {
    try {
      const r = await kumi.tables.leads.insert(args);
      return { content: [{ type: "text", text: `已录入线索「${r.company}」` }], structuredContent: r };
    } catch (e) {
      if (e.code === "unique_violation") return `这个邮箱已经有线索了：${args.email}`;
      throw e; // 其他错误原样交给 Agent
    }
  },
  async pipeline_summary(_args, { kumi }) {
    const { groups } = await kumi.tables.leads.aggregate({ groupBy: "stage", metrics: [{ op: "count" }, { op: "sum", column: "amount", as: "amount" }] });
    return { groups };
  },
};
```

用户在会话里 @「线索看板 · 线索」并问「这个月赢单多少、按负责人分」，Agent 用 `query_table` 的 aggregate（`where: { stage: "won", _updatedAt: { gte: 月初时间戳 } }`、`groupBy: "owner"`）拿到数字，再用 `show_card` 引用结果做成卡片。
