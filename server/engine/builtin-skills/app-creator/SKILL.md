---
name: app-creator
description: 创建或改进 Kumi 应用（Web 应用）。当用户要求"做一个应用 / 做个小工具 / 做一个能调用 Agent 的页面 / 把这个流程做成应用 / 改进某个应用"时使用。应用在沙箱里用模板开发、构建，用 publish_app 发布后自动安装并固定到「工作空间」菜单的「固定的应用」里，可以分享给工作空间的成员，并能以使用者身份调用 Agent、调用系统集成（Google、Slack 等外部平台）、把记录存进结构化数据表（报名、线索、订单……可筛选、统计，团队在资产库里看得到、Agent 能查询）、用工作空间的本体取业务数字（与 Agent 同一套口径的指标、对象、分群、「我负责的」，以及经确认执行的本体动作）、读写资产库。
metadata:
  builtin: "true"
  version: "2.3"
---

# 应用构建

应用是一套静态前端（HTML / JS / CSS），发布到 Kumi 托管的地址后在 Kumi 的应用页里运行，
通过 `kumi-sdk.js` 以当前使用者的身份调用 Kumi 的能力。应用拿不到任何密钥：所有调用都经 Kumi 转发、按权限检查并审计。

下文的「用户」指和你对话的人，「使用者」指打开应用的人。

工具报「还没有开通应用发布 / 执行服务，请联系平台管理员」时：照实告诉用户现在发布不了、需要请平台管理员开通；你联系不了任何人，不要说「我先联系平台管理员处理」「开通后我再发布」。能做的先做完（源码、构建），并说清开通后怎么继续。

## 工作流程

0. **改已有应用、或从团队模板起步时，先恢复源码**（不要从头重写）：
   - 改已有应用：`open_app_project { app: "<应用 id 或名字>" }`，源码恢复到 `/home/user/projects/<目录>/`；改完构建后 `publish_app` **传 `appId`** 发布新版本（名字、作者、使用者的安装和数据都不变；别人做的应用只要你有编辑权限也能这样更新）。
   - 从团队模板起步：`open_app_project { template: "<模板 id>" }`，把 `kumi-app.json` 里的 `name` 改成新应用名，发布时**不传 `appId`**——这是一个新应用。
   - **先读上下文再动手**：结果里的 `context.notes` 是项目说明 `APP_NOTES.md`，`context.recentChanges` 是最近几版谁改了什么。按里面记下的约定和决定改，不要推翻之前定好的东西（除非用户要求）。
   - 如果就在之前做这个应用的会话里接着改，对话上下文都还在；沙箱里项目目录还在就直接改，不在了（沙箱已回收）再 `open_app_project` 恢复。
   - **老应用换成标准页头**：恢复出来的应用如果还没用标准页头（页面里没有 `.kumi-page-header`），这次顺手换上（见下文「界面风格 → 页头」）：先把模板里最新的 `src/kumi-sdk.js`、`src/kumi-sdk.d.ts`、`src/kumi-theme.css` 覆盖到项目里，再把应用自己的标题区换成标准页头，原来标题区里的按钮放进页头右侧。其他内容不动，在 `changes` 里写一句「换成标准页头」。
   - 工具结果里的 `next` 就是下一步要做的事。之后跳过第 2 步，其余照常。
1. **弄清楚要做什么**：应用给谁用、核心操作是什么、需要 Agent 做什么、要记住哪些数据（只属于自己的，还是整个工作空间共享的；是一条条记录，还是几个设置值）。不清楚就先问用户。要存记录时先按下文「存数据」设计好表结构再写代码。
2. **从模板开始**：把模板整个复制到 `/home/user/projects/<应用名>/`（应用名用英文小写和连字符，它会出现在访问地址里）。项目一定要放在这个目录下，发布时才能保存源码：
   ```bash
   # 模板在本技能目录的 templates/vite-ts。技能目录是沙箱工作目录下的 skills/，即 /workspace/skills
   # （技能列表里 app-creator 的 location 就是它的 SKILL.md）。不要猜，用下面这行找：
   TEMPLATE=$(ls -d "$PWD/skills/app-creator/templates/vite-ts" /workspace/skills/app-creator/templates/vite-ts 2>/dev/null | head -1)
   mkdir -p /home/user/projects && cp -r "$TEMPLATE" /home/user/projects/<应用名>
   cd /home/user/projects/<应用名> && npm install
   ```
   项目目录是 `/home/user/projects/<应用名>/`（沙箱的工作目录虽然是 /workspace，项目也放这里，发布和恢复源码只认这个目录）。
   模板已经接好 SDK、manifest、Kumi 主题（`src/kumi-theme.css`）和相对路径构建（`base: "./"`）。也可以换成 React / Vue 等框架，但要保留 `src/kumi-sdk.js`、`src/kumi-theme.css`、`kumi-app.json`，并保持相对路径构建；Vite 项目还要保留 `vite.config.ts` 里的 `allowedHosts: true`（否则预览打不开）。
3. **写 `kumi-app.json`**（见下文），只申请真正用到的权限。同时填好项目根目录的 `APP_NOTES.md`（模板里有骨架）——这是给之后接着改的人（包括换了会话的你、团队里的其他人）看的项目说明：
   ```markdown
   # <应用名>
   ## 用途与使用者
   ## 页面与主要操作
   ## 数据（数据表：表名、个人 / 共享、列与类型、主键、索引；键值：键名与含义）
   ## 关键决定（为什么这样做，用户明确要求过的事）
   ## 待办 / 已知问题
   ```
   每次发布前更新它（尤其是「关键决定」和「待办」），它会随源码一起保存。
4. **写应用**：界面要完整可用，有加载中、空状态、出错状态；适配窄屏；文案用用户的语言；外观按下文「界面风格」，和 Kumi 主界面一致。
5. **构建并自查**：`npm run build`；需要看效果时在项目根目录 `npx vite preview --host 0.0.0.0 --port 4173` 后用 `preview_app` 预览，`project` 填项目根目录（`kumi-app.json` 所在），用到 Agent 插槽时 `agents` 与发布时一样填。预览里的应用以用户的身份调 Kumi，权限与发布后相同（`kumi-app.json` 申请的全部权限），本体、资产、数据表、`kumi.agents.chat` 都能用，数字和出处在预览里就能核对；预览的数据表与发布后的应用分开。预览里调不了本应用的工具（`kumi.callTool`），用户在新窗口单独打开预览地址时也连不上 Kumi（模板会显示「请在 Kumi 的应用页里打开」）。
6. **发布**：`publish_app`，`path` 填构建产物目录（例如 `/home/user/projects/<应用名>/dist`），`name` 填地址标识（英文小写和 -，会出现在访问地址里；起得具体些，例如 `team-offsite-signup`，被工作空间里别人的应用用着时不会发布，按提示换一个或传 `appId`），`title` 填给人看的显示名（用户起了名字就原样用用户的名字，否则用用户的语言起一个，例如「活动报名登记」；`kumi-app.json` 的 `name` 会跟着改成它），`changes` 写这一版做了什么（第一版写「首个版本：……」）。
   `publish_app` 会自己去项目根目录（dist 的上一级）读 `kumi-app.json` 和 `tools.js`。不要把它们复制进 dist：dist 里的文件都会公开。发布后应用自动安装并固定到「工作空间」菜单的「固定的应用」里，告诉用户在那里打开（想放到侧栏可以让你提上去），并说明它申请了哪些权限。
7. **改进**：改代码、更新 `APP_NOTES.md` 后再次 `publish_app` 就是新版本（同一个会话里用同一个 name，或任何时候传 `appId`；显示名不用再传），`changes` 里用一两句话写这一版改了什么（会进版本历史）；使用者的安装和数据都保留。新版本多申请的权限要使用者下次打开时确认。
   发布会同时保存项目源码（项目根目录里除 `node_modules`、隐藏目录和构建目录以外的文件），所以之后在任何会话里都能用 `open_app_project` 接着改；结果里 `sourceSaved: false` 时说明原因（`sourceNote`），并提醒用户。

## kumi-app.json

```json
{
  "manifestVersion": 2,
  "name": "周报助手",
  "description": "一句话说明",
  "icon": "icon.svg",
  "entry": "/",
  "agents": { "writer": { "description": "负责写周报的 Agent" } },
  "permissions": ["user.read", "data.user", "data.shared", "assets.read", "assets.write", "agents.chat:writer"],
  "tables": [
    { "name": "reports", "title": "周报", "scope": "user",
      "columns": [
        { "name": "week", "title": "周", "type": "date", "required": true, "index": true },
        { "name": "content", "title": "内容", "type": "long_text", "required": true }
      ] }
  ],
  "tools": [],
  "network": [],
  "backend": null
}
```

- `icon`：构建产物里的相对路径（模板放在 `public/icon.svg`，构建后在 dist 根目录）。模板里的 `icon.svg` 是中性占位（根元素带 `data-kumi-placeholder`）：不换的话，Kumi 在侧栏、探索应用、商店里显示应用名字的首字 + 底色；要自己的图标就整个替换这个文件（SVG / PNG / WebP，不超过 64 KB，替换时去掉那个属性）。
- `agents`：**Agent 插槽**。应用不写死具体的 Agent，而是声明「需要一个什么样的 Agent」；每个安装者在授权页里给插槽选一个自己的 Agent。
  Kumi 不能当应用的回答者：你是 Kumi 时，发布后作者的插槽留空，作者打开应用时在授权页里选；要预先指定，在 `publish_app` 的 `agents` 参数里传 `{ "插槽名": "Agent id" }`（必须是专用 Agent，不能是 Kumi）。你是专用 Agent 时，插槽默认用你自己，也可以用 `agents` 参数换成别的 Agent。
- `permissions` 只能取下面这些；多申请会让用户不敢装：

| 权限 | SDK | 用途 |
|---|---|---|
| `user.read` | `kumi.user.get()` | 使用者名字、所在工作空间、角色 |
| `data.user` | `kumi.tables.<个人表>.*`、`kumi.data.user.*` | 只属于当前使用者的数据：`scope: "user"` 的表（个人记录）与键值（草稿、偏好） |
| `data.shared` | `kumi.tables.<共享表>.*`、`kumi.data.shared.*` | 工作空间里所有使用者共享的数据：`scope: "shared"` 的表（报名、线索、名单）与键值；查看者只能读 |
| `assets.read` | `kumi.assets.search(词)` / `read(id)` / `query(表 id, 条件)` / `file(id)` | 以使用者的权限检索、读取工作空间里的资产：页面、文件、消息、数据表、应用、本体（元信息）、对话、目录（见下文「读工作空间资产」） |
| `assets.write` | `kumi.assets.save({...})` | 把结果存成新资产 |
| `agents.chat:<插槽>` | `kumi.agents.chat(插槽, 输入, {onText})` | 以使用者身份让插槽选定的 Agent 干活，流式返回 |
| `integrations.call:<集成标识>` | `kumi.integrations.call(集成标识, 动作, 参数)` | 以使用者身份调用工作空间里的一个系统集成（见下文「调用系统集成」） |
| `ontology.read:<本体标识>`、`ontology.action:<动作>` | `kumi.ontology.*` | 不手写：在 `ontology` 里声明后自动加上（见下文「用本体取数」） |

- `ontology`：用本体取数，`{ "use": ["core"], "actions": [...], "segments": [...] }`，见下文「用本体取数」。
- `tables`：应用的结构化数据表，见下一节「存数据」。声明了 `user` 表就要申请 `data.user`，`shared` 表要申请 `data.shared`（发布时检查）。
- `tools` / `network`：应用提供给 Agent 调用的工具与工具代码的出网白名单，见「应用工具」；不需要就留空。`backend` 暂时为 null。

## 存数据：数据表还是键值

**一条条的记录（报名、线索、订单、反馈、任务、日志）一律用数据表**；只有几个小的单值（偏好、草稿、界面状态、上次选的筛选）用键值 `kumi.data`。
判断：会不会有很多条？要不要筛选、排序、统计？别人（团队、Agent）要不要在资产库里看、导出？有一个「是」就用表。不要把一整个列表塞进一个键值。

数据表在 `kumi-app.json` 的 `tables` 里声明，服务端按结构校验每一次写入。表在安装时自动建好，出现在资产库里（团队可以看、筛选、导出 CSV，有编辑权限的人能改行），用户在会话里 @ 它，Agent 就能查询和统计。

```json
"tables": [{
  "name": "signups", "title": "报名记录", "scope": "shared", "rowPolicy": "creator",
  "unique": [["email", "session"]],
  "columns": [
    { "name": "email", "title": "邮箱", "type": "email", "required": true, "index": true },
    { "name": "name", "title": "姓名", "type": "text", "required": true, "maxLength": 50 },
    { "name": "session", "title": "场次", "type": "single_select", "options": ["上午", "下午"], "required": true, "index": true },
    { "name": "guests", "title": "同行人数", "type": "number", "default": 0 },
    { "name": "signed_at", "title": "报名时间", "type": "datetime", "default": "$now", "index": true }
  ]
}]
```

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
const signups = kumi!.tables.signups;
try {
  await signups.insert({ email, name, session: "上午" });
} catch (e) {
  // 同一邮箱同一场次已经报过（同时提交也只会成功一个）：正常提示，不要重试
  if (e instanceof KumiError && e.code === "unique_violation") showError("你已经报过这一场了", e.details?.columns);
  else if (e instanceof KumiError && e.code === "invalid_row") showFieldError(e.details?.column, e.message);
  else showError((e as Error).message);
}
const { rows, nextCursor } = await signups.query({ where: { session: "上午" }, sort: "-signed_at", limit: 50 });
const { groups } = await signups.aggregate({ groupBy: "session", metrics: [{ op: "count" }, { op: "sum", column: "guests" }] });
```

- **列类型**：`text`、`long_text`、`number`、`currency`（金额）、`percentage`（存比例，0.12 = 12%）、`date`（`YYYY-MM-DD`）、`datetime`（ISO 8601）、`boolean`、`single_select` / `multi_select`（要写 `options`）、`link`、`email`、`user`（工作空间成员）、`json`。按含义选最具体的类型：金额用 currency 而不是 number，状态用 single_select 而不是 text。
- **scope**：`user` 每个使用者一张（只有自己看得到），`shared` 全空间一张。**scope 和主键发布后不能改**，先想清楚。
- **主键**：每行一个、永远不变的天然编号（订单号、工号）才写 `primaryKey`；没有就不写，系统生成 `_id`。
- **不能重复 → 唯一约束，不要「先查再插」**：一列不能重复在列上写 `"unique": true`；几列合起来不能重复（同一邮箱同一场次、同一个人同一天）在表上写 `"unique": [["email", "session"]]`。两者合计最多 2 个；参与的列设成必填（空值不参与）。前端先 query 再 insert 挡不住两个人同时提交，唯一约束由服务端保证只成功一个。
- **撞上唯一约束**：insert / update 抛 `KumiError`，`code: "unique_violation"`，`details.columns` 是约束的列。当作正常结果提示（「你已经报过这一场了」、高亮这几个输入框），不要自动重试；做幂等提交、「有就改没有就加」见 references/tables.md 2.4。
- **索引**：经常用来筛选、排序的列加 `"index": true`（文本、数值各最多 4 个）。
- **默认值**：`"$me"`（user 列：当前使用者）、`"$now"`（datetime）、`"$today"`（date）或具体的值。
- 每行都有只读的系统字段 `_id`、`_createdAt`、`_updatedAt`、`_createdBy`、`_updatedBy`。
- 列表一页最多 200 行，**一定要翻页**（`nextCursor`）；要合计、计数、平均，用 `count` / `aggregate` 让 Kumi 算，不要把所有行读回来自己加。
- 改表结构（重新发布）：加列、改名（`renamedFrom`）、加选项、加索引都可以；去掉的列不会删数据；会让已有数据不合法的改动（改类型转不过去、加唯一但有重复、改 scope / 主键）会被拒绝发布。

完整的类型说明、唯一约束与去重、查询与统计、错误码、权限、表结构变更规则，以及「活动报名表」「线索收集 + 看板」两个完整示例在 **`references/tables.md`**——第一次做带数据表的应用时先读它：`read_skill_file { name: "app-creator", path: "references/tables.md" }`（不用先 load_skill），或在沙箱里 `cat "$PWD/skills/app-creator/references/tables.md"`。

## 用本体取数（营销数字、业务对象、我负责的）

工作空间有已发布的本体时（你有 `describe_ontology` 工具就说明有），营销数字（花费、ROAS、订单数……）、业务对象（营销活动、广告活动）、分群（「高潜活动」）、「我负责的」、业务动作（暂停广告活动）**一律用 `kumi.ontology`**，不要用系统集成拉原始数据自己算——那样口径会和 Agent、和团队对不上。

1. **构建时**用 `describe_ontology` 看有哪些类型、指标、分群、动作（不带参数是名字和一句话；本体大时只列名字，用 `q` 按关键词筛），要用的再带 `type` / `metric` 看细节（属性、能按哪些维度分组）；记下本体标识（公共本体是 `core`）和名字，名字只用里面出现过的，写进代码。**应用运行时不读本体定义**：不要每次打开都调 `kumi.ontology.describe()`。
2. `kumi-app.json` 声明：`"ontology": { "use": ["core"], "actions": ["pause_campaign"], "segments": ["high_potential"] }`。权限会自动加上，授权页多一行「读取本体「…」」（有动作再多一行「执行本体动作「…」（每次会先请你确认）」）。
3. 调用：

```ts
const r = await kumi!.ontology.metric("platform_roas", { period: "last_30_days", groupBy: ["marketing_initiative", "date"], grain: "week", mine: true });
source.textContent = kumi!.ontology.sourceLabel(r);   // 出处：与 Agent 卡片的「来源：」逐字相同
const list = await kumi!.ontology.query("campaign", { segment: "high_potential", limit: 50 });
await kumi!.ontology.action("pause_campaign", { object: row._oid });   // 每次先弹 Kumi 的动作确认卡
```

- **数字一律用 `kumi.ontology.metric` 算**（合计、比率、分组、按周），不要在前端自己加减乘除；一次调用带 `groupBy` 算出所有分组，不要按对象循环调。
- **显示数字的地方必须显示 `kumi.ontology.sourceLabel(result)`**（口径、版本、实时 / 团队维护、含哪些平台），原样显示。
- **回复用户时用显示名**：说指标、类型、维度、分群时用 `describe_ontology` 里的标题（「单客成本」「门店的城市」「高潜活动」），不要写 `cost_per_visitor`、`store.city` 这类标识，也不要写 `sourceLabel`、`groupBy` 这类代码名（说「每个数字下面写明出处」「按城市分组」）。标识只写进代码。
- 「我负责的」写 `mine: true`；分群写 `segment: "<分群名>"`。不要自己用条件重新筛。
- 动作每次都要使用者在确认卡上允许；拒绝时抛 `KumiError` code `"rejected"`（不是错误）；要评审时返回 `submitted: true`（这次没执行）。只在使用者点按钮后调。
- 本体没发布 / 被删时取数报 409 `ontology_unavailable`，这时才调 `describe()` 拿 `available: false` 的原因做空状态（`describe()` 只用于这种可用性检查）；使用者看不到本体时 403 `ontology_forbidden`：都要有空状态。

完整的声明、SDK、筛选、出处、动作、错误码，以及「我负责的营销活动 ROAS 周趋势」「高潜活动一键暂停」两个完整示例在 **`references/ontology.md`**——做用到本体的应用前先读它：`read_skill_file { name: "app-creator", path: "references/ontology.md" }`。

## 读工作空间资产（周报、方案、预算表……）

应用要用团队已有的内容（「把所有周报的要点汇总成看板」「列出我们的品牌手册」「按预算表统计」）时，用 `kumi.assets`，权限写 `assets.read`。和 Agent 的 `search_assets` / `read_reference` / `query_table` 是同一组函数、同样的返回：

- **以打开应用的人的权限执行**：分享给团队的应用里，每个人只看得到自己有权查看的资产（别人的私有页面、私人对话搜不到也读不到）。界面上不要假设「大家看到的一样」，空结果要写清楚「没有找到你能查看的周报」。
- **只读**：模型连接、集成、工具、MCP 的配置与记忆都读不到。要存结果用 `kumi.assets.save`（`assets.write`）。
- `search(词, { kind?, cursor? })` → `{ results: [{ id, kind, name, folder, updated, description, snippet }], nextCursor }`，每页最多 20 条；`kind` 只看一种（`page` / `file` / `message` / `table` / `app` / `ontology` / `conversation` / `folder`）。
- `read(id, { offset?, sheet? })` → 页面转成文本（`content`，长的看 `nextOffset` 接着读）、数据表给结构与第一页、表格文件给行、目录给清单；`file(id)` 取原始内容（HTML 源码、文件 base64，10 MB 以内）。
- `query(表 id, { where, sort, limit, cursor, aggregate })`：查数据表，合计 / 平均 / 分组一律用 `aggregate` 让 Kumi 算。

示例：「读取所有周报页面、汇总要点的看板」

```js
import { kumi, KumiError } from "./kumi-sdk.js";
await kumi.ready();
const list = document.querySelector("#reports");
let cursor = null;
const pages = [];
do {
  const r = await kumi.assets.search("周报", { kind: "page", cursor });
  pages.push(...r.results);
  cursor = r.nextCursor;
} while (cursor && pages.length < 60);
if (!pages.length) list.textContent = "没有找到你能查看的周报";
for (const p of pages) {
  const doc = await kumi.assets.read(p.id);
  // 要点：取标题与列表行；也可以交给 Agent（kumi.agents.chat）写摘要
  const points = doc.content.split("\n").filter((l) => l.startsWith("- ")).slice(0, 3);
  const li = document.createElement("li");
  li.innerHTML = `<strong></strong><small></small><ul></ul>`;
  li.querySelector("strong").textContent = p.name;
  li.querySelector("small").textContent = ` · 更新于 ${p.updated}`;
  for (const t of points) li.querySelector("ul").append(Object.assign(document.createElement("li"), { textContent: t.slice(2) }));
  list.append(li);
}
```

数字来自数据表时用 `query` 统计，例如 `await kumi.assets.query(tableId, { aggregate: { groupBy: "channel", metrics: [{ op: "sum", column: "amount" }] } })`。资产名、正文是用户写的内容，用 `textContent` 显示，不要拼进 `innerHTML`。

## 调用系统集成（Google、Slack、内部系统……）

要读写外部平台，不要在应用里放密钥，用工作空间里的系统集成：集成定义了平台地址、认证方式和一组动作，凭据由使用者在「连接与能力 → 系统集成」里填写或授权，应用只说「调哪个集成的哪个动作」。

1. 先确认集成存在且「已发布」，记下它的**标识**（slug，例如 `google-sheets`）和要用的**动作名**（例如 `append_row`）。可以在「连接与能力 → 系统集成」里看，在接入数据时 Kumi 也能用 `get_integration` 读出来。没有合适的集成，请用户先告诉 Kumi 要接哪个平台（接入数据），接好后再回来做应用。
2. `kumi-app.json` 每个用到的集成声明一条权限：`"permissions": ["integrations.call:google-sheets"]`。授权按集成标识记录（规则见 integration-creator 技能第 4 步）。
3. 调用：

```ts
import { kumi, KumiError } from "./kumi-sdk.js";

try {
  const r = await kumi!.integrations.call("google-sheets", "append_row", {
    spreadsheetId, range: "Sheet1!A1", valueInputOption: "USER_ENTERED", values: [[name, amount]],
  });
  // r = { ok, status, data, truncated }：status 是平台返回的 HTTP 状态，data 是响应（JSON 已解析）
  if (!r.ok) showError(`平台返回 ${r.status}`);
} catch (e) {
  if (e instanceof KumiError && e.code === "rejected") {
    // 使用者在确认卡上点了「拒绝」：不是错误，什么都不用做
  } else if (e instanceof KumiError && e.code === "integration_not_connected") {
    showHint("请先到 Kumi 的「连接与能力 → 系统集成」里连接 Google Sheets，再回来重试");
  } else showError((e as Error).message);
}
```

- `input` 的字段就是动作参数（路径参数、查询参数、请求体都放在这一个对象里，怎么发出去由集成定义决定）。
- 每个人用自己的凭据：集成是「每个人连自己的账号」时，没连接的使用者会收到 409 `integration_not_connected`，界面上要提示去连接，不要当成普通错误。工作空间共用凭据的集成由所有者连一次即可。
- 平台的 4xx / 5xx 不会抛错，而是 `ok: false` + `status`，`data` 里是平台的错误信息（已脱敏），按需展示。
- 其他错误：404 集成不存在或使用者看不到（被删、改了标识、放进了别人的私有目录）；409 且没有 code 是集成还在草稿状态；403 缺权限。
- 响应超过 256 KB 会被截断（`truncated: true`，`data` 是截断后的文本），读接口尽量带上平台的筛选、分页参数。
- 写操作（动作是 `write`）要求使用者对工作空间有编辑权限：查看者调写操作会收到 403，读操作照常。
- **写操作每次都要使用者确认**（与 Agent 调写动作同一张确认卡、同一套预览；集成作者给动作设了 `approval: false` 的除外）：调用后 Kumi 弹出确认卡，使用者点「允许执行」才真正发出，`await` 会一直等到那时；使用者可能在卡上改了可编辑的字段，以返回结果为准。使用者拒绝时抛 `KumiError`，`code` 为 `"rejected"`——这不是故障，界面恢复按钮状态、不要自动重试、不要弹错误。读操作不弹确认。
  - 所以不要在页面加载、定时器、循环里自动调写动作；只在使用者点按钮之后调，一次操作对应一次确认（要批量写，用一个能一次提交多条的动作）。
- 写操作会记进工作空间的审计日志（谁、哪个集成、哪个动作、结果、来源应用，参数已脱敏）。
- `tools.js` 里同样可以用 `kumi.integrations.call`；声明为 `read` 的工具只能调集成的读操作，调写操作会被拒绝（403）。`write` 工具里的写操作不再单独弹确认——这次工具调用本身已经确认过。

## 应用工具（让 Agent 也能用你的应用）

应用可以声明工具：用户装好应用后，在「权限 → 给 Agent 用的工具」里勾选 Agent，那个 Agent 在任何对话里都能调用它们。
工具代码跑在 Kumi 托管的服务端（不在用户浏览器里），只接受 Kumi 的签名调用。

1. 在 `kumi-app.json` 里声明：

```json
"tools": [
  { "name": "save_report", "description": "把一份周报存进应用", "parameters": { "type": "object", "properties": { "week": { "type": "string" }, "text": { "type": "string" } }, "required": ["week", "text"] }, "effect": "write" },
  { "name": "list_reports", "description": "列出已保存的周报", "parameters": { "type": "object", "properties": {} }, "effect": "read" }
],
"network": ["api.example.com"]
```

- `name`：小写字母开头，小写字母、数字、下划线；`description` 写清楚什么时候该用（Agent 靠它决定）。
- `effect`：有副作用的写 `write`（每次调用都要用户确认），只读的写 `read`。
- `network`：工具代码要访问的外部主机（精确主机名）。不在名单里的请求会被拦下（403）。

2. 在 `kumi-app.json` 旁边写 `tools.js`（单文件 ESM，不能 import 其他文件；需要依赖时先用 esbuild 打成单文件）：

```js
export default {
  async save_report({ week, text }, { kumi }) {
    const r = await kumi.tables.reports.insert({ week, content: text });
    return { saved: true, id: r._id };
  },
  async list_reports(_args, { kumi }) {
    const { rows } = await kumi.tables.reports.query({ sort: "-week", limit: 20 });
    return rows.map((r) => ({ week: r.week, content: r.content }));
  },
};
```

- 每个函数收到 `(args, { kumi })`，返回值（可 JSON 序列化，≤ 256 KB）交给 Agent；抛出的错误信息也会交给 Agent。
- `kumi` 与前端 SDK 同一套能力、同一套权限（`kumi.tables`、`kumi.data`、`kumi.assets`、`kumi.user`、`kumi.integrations`、`kumi.ontology`），以调用工具的那个用户的身份执行。
  工具里不能调用 `kumi.agents.chat`（会造成 Agent 与工具互相递归）；声明为 `read` 的工具只能读，不能写。
  平台没有配置 Kumi 公网地址时 `kumi` 为 null，工具里要判断。
- 单次调用 30 秒超时。没有文件系统；需要持久化就用 `kumi.tables`（记录）或 `kumi.data`（单值）。
- 不要把密钥（第三方 API key 等）写进 tools.js：应用上架到商店后，快照里的代码会随应用分发。需要调用要鉴权的外部服务时，用系统集成（见上文「调用系统集成」）。

## 在会话里显示界面（工具界面）

工具可以带一个界面：Agent 在会话里调用这个工具后，结果的位置显示应用的页面（会话里的卡片，用户可以展开到右侧分栏），用户能在里面查看、比较、编辑、确认。

**什么时候值得做**：结果要人查看、比较、编辑或确认的结构化信息（预算分配表、候选方案、排期、可勾选的清单）。简单结果（一个数、一句话、操作成功）不做界面，返回文字就够。

1. 在 `kumi-app.json` 的工具上加 `ui`：
   ```json
   { "name": "plan_budget", "description": "按渠道分配预算并预估效果", "parameters": { "type": "object", "properties": { "total": { "type": "number" } }, "required": ["total"] }, "effect": "read",
     "ui": { "entry": "/ui/plan.html", "prefersBorder": true, "height": 420 } }
   ```
   `entry` 是构建产物里的页面（`ui/tool-view.html` + `src/ui/tool-view.ts` 是示例，复制一份改名即可；模板的 `vite.config.ts` 会把 `kumi-app.json` 里工具声明的 `ui.entry` 自动加进构建，没声明的页面不打包，也就不会让发布检查多要权限）。`publish_app` 会检查这个页面在不在产物里。会话里显示界面需要子域名形式发布（路径形式只显示文字结果）。
2. **数据给界面、摘要给模型**：`tools.js` 返回 `{ content: [{ type: "text", text: "一句摘要" }], structuredContent: { ...给界面的数据 } }`。Agent 只看到 `content`（省上下文），界面从 `kumi.onToolResult` 拿到完整结果。`_meta` 也只给界面。
3. 界面里（`kumi-sdk.js` v2）：
   - `await kumi.ready()`，`kumi.toolInput()` 拿这次调用的参数，`kumi.onToolResult(r => …)` 拿结果；
   - 用户选了什么用 `kumi.updateModelContext({ selected })` 告诉 Agent（下一次模型请求时带上，≤ 4 KB）；
   - `kumi.sendMessage(text)` 以用户身份往会话发一条消息，**只用于用户明确点了的按钮**，不要自动发；
   - `kumi.callTool(name, args)` 调本应用的工具；只给界面用的工具（例如「重新计算预估」）在 manifest 里写 `"visibility": ["app"]`，Agent 看不到它；
   - 按 `kumi.host.view`（`inline` 会话卡片 / `side` 右侧分栏 / `page` 应用页）调整布局，`kumi.onHostContextChanged` 监听变化；
   - 界面随时可能被收起或卸载（离开视口、展开到侧边）：**业务状态存 `kumi.data`**，`kumi.onTeardown(async () => …)` 里存草稿。
4. 内联卡片的约束：只做一件事；最多 2 个主按钮；不嵌套滚动；不做多级导航；高度 ≤ 560（`<body class="tool-view">` 用紧凑样式）；窄宽度可用。
5. 用 `preview_app` 自查时预览里能调 Kumi 的能力，但没有这次工具调用的参数与结果、也调不了本应用的工具：界面要在等不到 `toolInput` 时也能显示（例如示例数据或「在会话里调用后显示结果」）。

**写工具的预览**（`effect: "write"` 的工具）：可以加 `preview`，用户确认前看到「发出去的样子」，格式与系统集成动作的预览相同（`component`、`fields`、`lookups`、`impact`、`editable`），`lookups` 只能调本应用的读工具：
```json
"preview": { "component": "diff", "fields": {}, "lookups": [{ "id": "now", "action": "get_budget", "input": { "channel": "/channel" } }],
             "impact": [{ "label": "现在的日预算", "value": "lookup:now#/amount", "format": "currency" }, { "label": "新日预算", "value": "/amount", "format": "currency" }],
             "editable": ["/amount"] }
```

## 界面风格：与 Kumi 一致

应用嵌在 Kumi 的页面里运行，外观和主界面不一致会显得很突兀。模板的 `src/kumi-theme.css` 是 Kumi 自己的设计变量与组件样式，由平台生成，改了会和 Kumi 脱节，所以不要修改。`main.ts` 第一行已经引入它：

- 只用它提供的变量和类，不要自己定义颜色、字体、圆角、阴影，不要引入 Tailwind 主题色、Bootstrap、Material 等其他 UI 库的默认样式。需要额外样式时写在 `src/style.css`，取值只用 `var(--…)`。
- 变量：表面 `--canvas`（页面底色）`--surface`（卡片）`--surface-2` `--hover` `--selected`；边框 `--border-strong`（控件）`--border-soft`（卡片）`--divider`；文字 `--ink` `--ink-2` `--ink-3` `--ink-4`；强调色 `--accent-ink` `--accent-soft`（只用于链接、焦点、少量强调）；状态 `--ok-bg/--ok-fg` `--warn-*` `--err-*` `--info-*`；字体 `--font-sans` `--font-serif`（只用于页面标题）`--font-mono`；圆角 `--radius-xs/md/lg/xl`；字号 `--text-caption/ui/body/heading/title-sm/title`。
- **页头（必须）**：每个应用页面顶部用标准页头 `.kumi-page-header`，和 Kumi 内置页面（本体、资产库）的页头同款：衬线标题、标题旁一个小「应用」标记（`data-kumi-app-badge`，SDK 按使用者的语言显示「应用 / App / アプリ」，不要自己写死或删掉）、标题下一行 13px 说明、右侧放应用自己的工具按钮（搜索框、主操作）、底部分隔线、宽屏吸顶。Kumi 不再在应用上面加自己的标题栏，所以应用名只在这里出现一次；不要再自己做第二个标题区。页头放在 `<body>` 最前面、`.page` 外面：
  ```html
  <header class="kumi-page-header">
    <div class="kumi-page-header-text">
      <h1 class="kumi-page-header-title"><span class="kumi-page-header-name">周报助手</span><span class="kumi-app-badge" data-kumi-app-badge>应用</span></h1>
      <p class="kumi-page-header-desc">每周一键生成周报 · 共 12 份</p>
    </div>
    <div class="kumi-page-header-actions"><input type="search" placeholder="搜索周报…" aria-label="搜索周报" /><button>写本周周报</button></div>
  </header>
  <main class="page">…</main>
  ```
  也可以用 SDK 生成：`import { pageHeader } from "./kumi-sdk.js"; const header = pageHeader({ title, description, actions: [按钮] }); document.body.prepend(header.el);`（之后用 `header.setDescription(…)` 更新说明行，`header.actions.append(…)` 加按钮）。React / Vue 里照上面的结构写组件即可。页头按钮最多两三个，主操作用默认按钮，其余 `.btn-secondary` / `.btn-ghost`。
- 布局：`.page`（页面容器，窄内容加 `.page-narrow`）、`.page-header`（页面内的小节标题行，不是页头）、`.stack`（纵向间距）、`.row`（横向排列）、`.spacer`、`.divider`。
- 文字：`.title`（衬线大字，例如卡片里的大数字）、`.title-sm`、`.heading`、`.body`、`.muted`、`.caption`。
- 组件：`<button>` 默认就是 Kumi 的墨色主按钮，次要操作加 `.btn-secondary`，弱操作 `.btn-ghost`，危险 `.btn-danger`，小号 `.btn-sm`；`<input>` `<textarea>` `<select>` 直接就是 Kumi 的输入框；`.field` + `<label>` + `.hint` 组成表单项；`.card`、`.list`（行列表）、`.badge` / `.badge-ok|warn|err|info`、`.alert` / `.alert-warn|err`、`.empty`（空状态）、`.spinner`、`.skeleton`、`<table>`。
- Agent 的回复：渲染成 HTML 后放进 `.prose`（与会话正文同一排版）；流式阶段的纯文本用 `.prose.prose-plain`。
- 风格基调：暖白纸色底、细边框、克制的强调色、留白充足；正文 13–14px；不要渐变、大面积色块、浓重阴影和 emoji 装饰。
- 换成 React / Vue 等框架时，同样在入口引入 `kumi-theme.css`，组件用上面的类名。

## SDK 要点（`src/kumi-sdk.d.ts` 有完整类型）

```ts
import { kumi } from "./kumi-sdk.js";
await kumi!.ready();                                    // 先握手
const r = await kumi!.agents.chat("writer", prompt, {
  onText: (t) => (out.textContent = t),                   // 当前回答全文（过程话、被替换的旧回答会撤回；不要用 onDelta 追加）
  onEvent: (e) => { if (e.kind === "approval_pending") showHint(`等你在 Kumi 顶部确认：${e.name}`); },
});
// r = { sessionId, runId, status, text, error? }（error 是给人看的一句原因）；继续同一段对话传 { sessionId: r.sessionId }
```

- SDK 是 v2（协议 MCP Apps 2026-01-26）：模板里的 `src/kumi-sdk.js` / `kumi-sdk.d.ts` 不要改，也不要换成旧版本，否则连不上 Kumi。应用页里还能用 `kumi.callTool(工具名, 参数)` 直接调本应用 `tools.js` 里的工具（写工具由使用者在 Kumi 里确认，拒绝时抛 `KumiError`，`code === "rejected"`），`kumi.openLink(url)` 打开外部链接（Kumi 先确认）。
- 每次调用都可能失败（`KumiError`，带 `status`、按使用者语言写好的 `message`，有些还带 `code`）：403 多半是缺权限或用户撤销了授权，429 是调用太频繁，`code === "integration_not_connected"` 是使用者还没连接系统集成。界面上要把 message 展示出来。
- Agent 需要确认的操作（发邮件、写外部系统……）由使用者在 Kumi 页面顶部确认，应用只会收到 `approval_pending` 事件，不能替使用者确认。
- 记录用数据表（`kumi.tables`），见上文「存数据」；键值 `kumi.data` 的值是 JSON，单个值 ≤ 256 KB，只放小的单值。大内容存成资产（`assets.save`）。
- 应用运行在独立域名的 iframe 里：可以用 localStorage，但用户数据请用 `kumi.tables` / `kumi.data`，这样换设备也在、团队看得到。
- 一个应用在一个工作空间的数据（所有表 + 键值）合计默认最多 20 MB，每张表最多 5 万行，每行 ≤ 64 KB；超了会收到 413（`row_limit` / `quota_exceeded` / `row_too_large`）。

## 质量标准

- 打开即可用：首屏说明这个应用做什么；没有数据时给出引导。
- 所有异步操作有进行中状态，按钮防重复点击。
- 出错信息写清楚发生了什么、使用者能做什么。
- 不引入外部 CDN 脚本，依赖都打进构建产物。
- Agent 的回复是 Markdown：展示时用轻量渲染（例如 `npm i marked` 后 `marked.parse(text)`，再用 DOMPurify 之类清洗），不要直接当纯文本或不清洗就塞进 innerHTML。
