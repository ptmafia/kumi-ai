# 应用（Apps as Extensions）

设计：`docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md`。

## 模型

- 应用是资产：`artifact` / `format: "app"`，带 `manifest`（kumi-app.json）、`ownerId`、`visibility`（`private` 默认 / `workspace` 分享到工作空间）、`version`、`iconData`（发布时内联的图标）。
- 应用标识 `appRef`：`res:<资产 id>`（商店应用是 `store:<上架 id>`）。
- 显示名与地址分开：显示名就是资产名（发布时起的标题，之后可以改名），界面上处处显示它；发布时 `manifest.name` 改成显示名（不留项目 `kumi-app.json` 里的技术名，会话名、「由应用「…」保存」用的都是它）。显示名的来源：`publish_app` 的 `title` → 已有应用沿用原显示名 → 新应用用 `kumi-app.json` 的 `name` → 地址标识。创建入口填了「应用名」时，第一条消息写明「用户起的名字，发布时 title 原样用它」。访问地址里的标识（`address`，`^[a-z0-9][a-z0-9-]{1,39}$`）只有能编辑的人看得到，用 `POST /api/apps/:ref/address` 改：重新发布到新脚本，旧地址失效，名称、版本、分享、安装都不变。
- 每个人在每个工作空间里各自安装（`app_installs`）：固定到侧边栏与顺序（侧栏「工作空间」菜单按固定顺序列前 3 个，其余在「全部应用 → 已安装」）、已授权的权限、Agent 插槽绑定。分享应用给工作空间时可以通知成员。
- 应用数据是资产（[结构化数据表设计](superpowers/specs/2026-10-09-app-tables-design.md)）：
  - **结构化数据表**：在 `kumi-app.json` 的 `tables` 里声明（列、类型、主键、索引、唯一与组合唯一、个人 / 共享、rowPolicy），安装时建好（共享表一张 + 每个安装者一张个人表），之后首次用到兜底再建。应用用 `kumi.tables.<表名>` 增删改查、统计，服务端按结构校验。记录类数据（报名、线索、订单……）都用它。
  - **键值存储**（`kumi.data`）：保留，给小的单值（偏好、草稿、界面状态），是名字为空的那张表，单值 ≤ 256 KB。
  - 两者都是 `asset_tables` + `table_rows`（个人表归使用者所有、默认私有；共享表归工作空间所有者、成员可编辑），出现在资产库里：结构化表按列显示、筛选、排序、编辑行、导出 CSV，键值按键查看；都能分享、删除。一个应用在一个工作空间的总量 `APP_DATA_MAX_BYTES`（默认 20 MB），每表 `APP_TABLE_MAX_ROWS` 行（默认 5 万），每行 ≤ 64 KB。
- 只有作者能修改基本信息、改谁能用、停用 / 重新启用、删除（`assertAppAuthor` / `guardAppUpdate`，应用设置也按这条；被授予「可以修改」的成员能发布新版本、回到旧版本，但不能改这些）；删除时清掉所有人的安装与数据。

## 创建

入口是「全部应用」里的「新建应用」：先查前置条件，满足时打开 Kumi 的应用搭建（回首页、预填「帮我新建一个应用」，发出第一条时会话带 `build: { kind: "app" }`）；「从模板或资产创建」对话框里从团队模板开始、从资产发布，或接着改已有的应用（`POST /api/apps/create`，不选专用 Agent 时由 Kumi 做）。前置条件（`GET /api/apps/create/readiness`）：编辑者以上、平台配置了应用发布且工作空间已开启、有执行服务（平台托管的执行环境配了就满足）；不满足时编辑者可以「通知所有者」。
应用页的「接着改」打开同一个对话框的专用形态：标题「接着改「应用名」」，不再列模式切换与应用列表（已经确定是这个应用），保留「回到上次制作的会话 / 开一个新会话」；「要改什么？」就是会话输入框（`Composer`）：拖拽 / 粘贴图片、「+」选文件、@ 资产，附件走首页式上传（`POST /api/uploads`），`POST /api/apps/create` 带 `attachments`（上传 id）与 `references`（资产 id），服务端先校验再认领进会话（新会话或回到原会话），随第一轮作为附件与引用发出；取消时删掉没发出去的附件。说明行不出现文件名（写「项目说明」）。

内置技能 `app-creator`（`server/engine/builtin-skills/app-creator/`）：Agent 开了「能做应用」（`appCreator`，一并开着沙箱，`shared/agent-sandbox.ts`）、工作空间配好执行环境、平台与工作空间都开了应用发布时自动提供；`publish_app` 工具同一个条件。规则在 `shared/builtin-skills.ts`，前端编辑页与输入框 `/` 用同一份。2026-10-09 之前只看沙箱，迁移 `1758000037000-AppCreatorSwitch` 给开了沙箱、所在工作空间开了应用发布的已有 Agent 补上 `appCreator`。
模板 `templates/vite-ts/` 带 `kumi-sdk.js`（及类型 `kumi-sdk.d.ts`）、`kumi-app.json`、相对路径构建。`publish_app` 读取项目里的 `kumi-app.json`（发布目录或上两级），
发布后为作者自动安装并固定，作者的插槽默认绑定当前 Agent（Kumi 做的应用就绑 Kumi）。没绑、或绑的 Agent 已被删除的插槽由 Kumi 回答（`stateOf`），授权页的 Agent 列表里 Kumi 排在最前，使用者可以换成专用 Agent（专用 Agent 可以在任何对话里让 Kumi 新建：说「帮我建一个 Agent，…」或「+ → 新建 Agent」）。

发布落到哪个应用（`planAppPublish`，`server/engine/cloudflare-publish.ts`；确认卡的预览与真正发布用同一个判定，发布时在锁里再算一次）：
- 传 `appId`：更新这个应用，要有编辑权限（别人的应用也行，作者不变）；只有查看权限时拒绝。
- 按地址标识（`name`）：自己用过这个标识（含改地址前的旧标识）的应用 → 更新它；没有 → 新建。标识被工作空间里**别人的**应用用着 → 拒绝：不另建同标识的应用，也不覆盖别人的。那个应用你能编辑时，说明里给出它的 `appId`（要更新它就传 appId）；只能查看时说明你不能编辑；看不到它（别人私有）时不透露名字，只说标识被占用、换一个。两个人同时用同一个新标识发布时不排队（锁按作者），可能各自建成，脚本名带作者，互不覆盖。
- 确认卡（`server/engine/apps/publish-preview.ts` 生成 `app_publish` 预览，`src/features/conversation/approvalSummary.ts` 写成摘要）：标题是「新建应用「显示名」」或「更新已有应用「原名」」，下面列改名、版本（v1 → v2）、别人的应用时的作者、地址标识、简介、这一版的改动、新建时「发布后只有你能看到」、工作空间里已有同名（显示名）应用时的提醒（不拦）。
- 判定为不能发布时不发确认卡：预览抛 `CallRefused`（`server/engine/approval.ts`），审批钩子直接以说明拦下调用，模型看到原因；工具执行时也会再查一次。资产库里的 HTML 资产「发布为应用」成为没有权限的纯展示应用。

## 运行与能力

- 应用页 `#/apps/res:<id>`：授权页（权限说明、插槽绑定）→ `AppFrame` 占满内容区（`src/components/AppFrame.tsx`，固定 sandbox，只接受 https；发布前的预览见「预览里的 SDK」）。没有 Kumi 的外框条：应用自己用标准页头（见下文「标准页头」），操作在侧栏「工作空间」行尾的 ⋯ / 右键菜单里，接着改另有快捷键 E 与 ⌘K（[ui-patterns.md](ui-patterns.md)「应用页与应用菜单」）。打开应用：「工作空间」菜单、⌘K 按名字（`openAppItems`）、在对话里让 Kumi 打开（`search_assets` 的应用结果带 `openUrl`，回答里写成站内链接）。应用页开着时在会话里发布了新版本：回到前台（窗口获得焦点 / 页面重新可见）时重新取一次详情，版本变新就换上并提示「已更新到 vN」（`src/features/apps/appFreshness.ts`）。新版本在线上生效要时间（应用页 HTML 走边缘缓存，带查询参数也命中，缓存破坏参数无效）：详情带 `publishedAt`，发布不到 30 秒（`APP_SETTLE_MS`）的先提示「vN 正在上线，稍后自动换上」，到发布后 30 秒再换。取失败不算查过；同时到的 focus / visibilitychange 只取一次（节流 1 秒）。应用设置 `#/apps/res:<id>/settings`（锚点 `#sharing`、`#versions`、`#permissions`）。
- 应用打不开时显示 Kumi 自己的状态页，可以重试或在新窗口打开。
- 资产库里点开应用（资产详情 `#/assets/<id>`）就地换到应用设置页（`replaceRoute`），不再有单独的资产详情面板（以前的发布地址、iframe 嵌入代码、「已发布 · N 个文件」用户看不懂，见下「应用设置」）。缩略卡写「已发布 · vN」或「已停用」。
- 发布地址是供应商默认域名时（`shared/hosted-url.ts`），缩略卡、应用设置的「嵌入到其他网站」、访问地址对话框只写「Kumi 托管地址」，「复制访问链接」「复制嵌入代码」给真实地址；配了自有域名后照常显示（[LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) 第 24 节）。
- SDK v2：ESM 模块 `kumi-sdk.js`（零依赖），`import { kumi, KumiError } from "./kumi-sdk.js"`。`kumi` 只在 iframe 里（被 Kumi 嵌入时）存在，否则是 `undefined`。
  - 原有方法不变：`ready()`、`user.get()`、`data.user.*` / `data.shared.*`（get / set / list / delete）、`assets.list / save`、`agents.chat(slot, input, { sessionId?, onText?, onDelta?, onEvent?, signal? })`（`onText` 收到当前回答的全文——工具调用之间的过程话、被重写替换掉的旧回答会撤回，显示用它；`onDelta` 只是追加的增量；流里多了 `{ kind: "reset", text }` 事件；返回的 `text` 与 Kumi 界面同一口径，只有最终回答、去掉调用标记，`error` 是给人看的一句、`errorDetail` 是原文）、`integrations.call(integration, action, input)`、底层的 `invoke(capability, args, { onChunk?, signal?, timeoutMs? })`；失败抛 `KumiError { status, message, code?, details? }`。超时：本体只读能力（`ontology.query / metric / resolve / describe`）默认 90 秒（`createKumi({ invokeTimeoutMs })` 可改，单次调用传 `timeoutMs`，0 = 一直等），到点发 `notifications/cancelled`、以 `KumiError`（504，`code: "timeout"`）结束；`ontology.action` 与写数据可能要等使用者在确认卡上点允许，默认不限时。取消（`signal`、超时、关页面）会断开 `POST /api/apps/:ref/invoke` 的连接，服务端把取消传给能力（实时取数停下）。
  - 工作空间资产：`assets.search(query, { kind?, cursor? })`、`assets.read(id, { offset?, sheet? })`、`assets.query(表 id, { where, sort, limit, cursor, aggregate })`、`assets.file(id)`（原始内容）；`tools.js` 里的 `kumi` 同样有。见下文「读工作空间资产」。
  - 数据表：`tables.<表名>`（或 `tables.table(名字)`）的 `insert / insertMany / get / update / delete / query / count / aggregate`，`tables.list()`；`tools.js` 里的 `kumi` 同样有。见下文「数据表」。
  - 本体（P1 N8）：`ontology.describe(q?)`、`ontology.query(type, q)`、`ontology.metric(name, q)`、`ontology.resolve(text, q?)`、`ontology.action(name, { object?, toIds?, params? })`、`ontology.sourceLabel(result)`；`tools.js` 里的 `kumi` 同样有。见下文「读本体」。
  - v2 新增（工具界面与会话用）：`host`（`displayMode` 协议模式、`view`：`inline` 会话卡片 / `side` 右侧分栏 / `page` 应用页、`theme`、`locale`）与 `onHostContextChanged`；`toolInput()`、`onToolResult(cb)`、`onToolCancelled(cb)`；`callTool(name, args)`（本应用的工具，写工具由用户在 Kumi 里确认后才执行，拒绝时 `KumiError.code === "rejected"`）；`sendMessage(text)`（只在会话里）；`updateModelContext(文字或对象)`；`requestDisplayMode("inline" | "side")`；`openLink(url)`（Kumi 先确认）；`onTeardown(cb)`（被收起 / 卸载前最多等 0.5 秒，用来把草稿存进 `kumi.data.user`）。
  - 标准页头（和 Kumi 内置页面的页头同款）：`pageHeader({ title, description?, actions?, locale? })` 返回 `{ el, actions, setTitle, setDescription }`，`el` 放到 `<body>` 最前面；也可以直接写模板 `index.html` 里的 `.kumi-page-header` 结构。标题旁的「应用」标记（`data-kumi-app-badge`）由 SDK 按 Kumi 的界面语言显示「应用 / App / アプリ」（握手时按 `hostContext.locale`，`host-context-changed` 时再换；`appBadgeLabel(locale)`、`localizeAppBadges(locale)`）。样式在生成的 `kumi-theme.css`（`scripts/app-theme/components.css` 的 `.kumi-page-header*`、`.kumi-app-badge`），字号颜色全用 Kumi 的 tokens；窄屏（< 768px）收窄内边距，窄屏或矮窗口不吸顶。新应用由 app-creator 要求使用；已有应用不强改，用户「接着改」时 Kumi 换上（同时更新 `kumi-sdk.js` / `kumi-theme.css`）。
  - `PROTOCOL = "2026-01-26"`；连上协议不同的宿主时 `ready()` 抛「Kumi 的应用协议是 …，这个应用的 SDK 是 …，请更新 kumi-sdk.js」。
- 协议：MCP Apps（规范 2026-01-26，JSON-RPC 2.0 over postMessage），宿主在 `src/features/ui-host/`（`createUiHost`，应用页、会话里的工具界面、外部 MCP 界面共用）。
  - 握手 `ui/initialize`（回 `protocolVersion`、`hostInfo`、按场景的 `hostCapabilities`、`hostContext`）+ `ui/notifications/initialized`；之后宿主推 `ui/notifications/tool-input` / `tool-result` / `tool-cancelled` / `host-context-changed`，卸载前发 `ui/resource-teardown`。
  - 界面发起：`tools/call`、`resources/read`、`ui/message`、`ui/update-model-context`、`ui/open-link`、`ui/request-display-mode`、`ui/notifications/size-changed`、`notifications/message`、`ping`、`notifications/cancelled`；Kumi 自己的能力走扩展 `kumi/invoke { capability, args }`（流式片段用 `kumi/notifications/chunk { requestId, chunk }`），只对 Kumi 应用开放（`hostCapabilities.extensions["ai.kumi/app"] = { version: 2, appRef, appVersion, scopes, view }`）。
  - 显示模式用协议里的值：会话卡片 `inline`，右侧分栏与应用页 `fullscreen`；Kumi 自己的位置写在扩展的 `view` 里。
  - 只处理来自当前 iframe、origin 等于应用发布地址的消息；zod 校验；未知方法与这个场景不支持的方法 `-32601`、参数不对 `-32602`、握手前 `-32002`、每视图每分钟超过 120 个请求 `-32003`；应用自己的失败 `-32000`，`data` 带 `status` / `code`。
  - 一致性：`tests/ui-host-browser.test.ts` 在真实 Chrome 里用官方 `@modelcontextprotocol/ext-apps` 1.3.2 的 `App` 对 Kumi 宿主、`AppBridge` 对 Kumi SDK 跑通握手、工具输入 / 结果、`tools/call`、`ui/message`、`update-model-context`、显示模式、teardown。
- 应用页（`displayMode: fullscreen`，`view: page`）的能力：`ai.kumi/app` 扩展（`kumi/invoke` → `POST /api/apps/:ref/invoke`）+ `tools/call` + `ui/open-link`；没有 `ui/message` / `ui/update-model-context`（应用页不在会话里）。
- 界面的 `tools/call` → `POST /api/ui/calls { appRef, sessionId?, stepId?, method: "tools/call", params: { name, arguments }, confirmed? }`（`server/engine/ui/calls.ts`）：只能调本应用 manifest 里的工具（含 `visibility: ["app"]`）、按参数 schema 校验、与能力调用共用速率；写工具（`effect: write` 或 `approval: true`）第一次只返回 `{ status: "confirm", tool, args, preview? }`，Kumi 页面弹确认卡（与会话里同一套预览，可改可编辑字段），用户允许后带 `confirmed: true` 再发才执行；返回 `{ status: "done", result: CallToolResult }`；审计 `ui.tool_call`（`viewKind`、来源、会话、步骤、方法、工具、是否确认、成败）。界面在另一个源的 iframe 里，碰不到这个接口。
- 能力清单（`server/engine/apps/capabilities.ts`）：

| 能力 | 权限 |
|---|---|
| `user.get` | `user.read` |
| `data.get/set/list/delete`（scope user / shared） | `data.user` / `data.shared`（共享数据写入需编辑权限） |
| `tables.insert/insertMany/get/update/delete/query/count/aggregate` | 表的 scope：个人表 `data.user`，共享表 `data.shared`（共享表写入需成员以上） |
| `tables.list` | 不需要（只返回 manifest 里的声明，按已生效的权限过滤） |
| `assets.list`、`assets.search/read/query/file` | `assets.read`（只读，以使用者本人的权限） |
| `assets.save` | `assets.write` |
| `agents.chat`（流式，SSE） | `agents.chat:<插槽>` |
| `integrations.call` | `integrations.call:<集成标识>` |
| `ontology.describe/query/metric/resolve` | 已授权的 `ontology.read:<本体标识>`（在处理函数里按授权检查，至少一个） |
| `ontology.action` | `ontology.action:<动作全名>`（写操作，必经确认） |

每次调用：应用可用 → 已安装 → 权限已授权（授权 ∩ 当前 manifest）→ 速率（`APP_INVOKE_PER_MINUTE`，默认 120/分钟/应用/用户）→ 以当前用户身份执行 → 审计 `app.invoke`。缺权限时 `KumiError.code` 为 `permission_denied`。
缺权限时（2026-10-14 走查：周报助手 v5 的 `kumi-app.json` 漏了 `data.user`，代码照样调 `kumi.data.user`，打开就 403）：
- 错误的 `details` 带 `{ scope, label, declared }`（缺哪项、给人看的名字、应用有没有申请），应用页的宿主据此在应用上方出一条提示（`MissingPermissionBar`，`permissionFixFor` 判定）：应用申请了、只是你没授予 →「授予并重新加载」；没申请、你能编辑这个空间应用、是不用另外声明的权限（`user.read`、`data.user`、`data.shared`、`assets.read`、`assets.write`）→「补上权限并重新加载」；要另外声明的（插槽、本体、集成）→「让 Kumi 修好」（打开「接着改」并写好要改什么）；不能编辑 → 写明请作者补上。
- 一键补上走 `POST /api/apps/:ref/permissions { scope }`（`declareScope`）：申请过的只为自己授予（撤销过的恢复）；没申请的写进当前版本的 manifest（版本历史最新一条一起改），审计 `app.permission.declare`，并为自己授予；其他已安装的人下次打开按「新版本申请了新的权限」确认。
- 发布前检查：`publish_app` 用 `undeclaredScopesInCode`（`server/engine/apps/manifest.ts`）扫构建产物（压缩后属性名不变，`x.data.user.get(`；去掉注释，跳过 `kumi-sdk*.js`；只看实际会加载的文件：应用入口页、工具声明的 `ui.entry`、没人引用的 JS 为起点，顺着文件名引用走一遍，没声明也没被引用的页面不算），代码用到却没申请的 `data.user` / `data.shared` / `assets.read` / `assets.write` 直接拒发，告诉模型补进 `permissions` 再发。
新版本多申请的权限在用户确认前不生效。Agent 运行中需要确认的操作由用户在应用上方的确认条里确认，应用只收到 `approval_pending`。

`integrations.call`（`{ integration, action, input? }`）按集成标识（slug）在用户看得到的系统集成里找，必须是已发布的（草稿返回 409），以当前用户的凭据调用，返回 `{ ok, status, data, truncated }`；用户还没连接时 `KumiError.code` 为 `integration_not_connected`。写操作要成员以上、只读工具令牌不能调；**写操作必经使用者确认**（与 Agent 调写动作同一张确认卡、同一套预览；规则 `approval ?? true`，集成作者设了 `approval: false` 的写动作与 Agent 里一样免确认，读操作不确认）：`POST /api/apps/:ref/invoke` 没带 `confirmed` 时返回 `{ confirm: { label, args, preview?, field: "input" } }`、不执行，宿主（`src/features/apps/api.ts` 的 `invokeApp`，应用页与会话里的界面共用）用 `useUiPrompts` 的 `confirmTool` 弹确认卡，允许后把改过的参数放回 `input`、带 `confirmed: true` 再发；拒绝时应用收到 `KumiError`（`code: "rejected"`）。`confirmed` 只由 Kumi 页面带，应用的 iframe 经 `kumi/invoke` 只能给 `capability` 与 `args`；工具后端（可写令牌）的调用不再确认——那次工具调用本身已在 Agent 或界面的确认卡上确认过。写操作（成功、平台非 2xx、抛错）记审计 `integration.call`（动作、状态、成败、脱敏后的参数、`via: "app"`、`app`），与 Agent 调写动作同一份格式；读操作不记。授权按标识记录：删掉集成后用同一个标识新建的集成会继承应用已有的授权。

## 应用设置

页面 `#/apps/<ref>/settings`（`src/features/apps/settings/AppSettingsPage.tsx`），页内锚点 `#sharing`（谁能用）、`#versions`（版本）、`#permissions`（它能做什么），例如 `#/apps/res:abc/settings#versions` 打开后滚到那一块、焦点给它的标题。入口：应用页上侧栏「工作空间」行尾的 ⋯ 菜单（`src/features/apps/appMenu.ts` 的 `menuRoute`）——「分享与可见范围」→ `#sharing`、「版本历史」→ `#versions`、「应用设置与权限」→ 页面顶部、只读安装者的「应用权限」→ `#permissions`；资产库点开应用也到这里。标签页标题「应用设置 · <应用名> · Kumi」。
页头：面包屑「<应用名> ›」（回到应用）+「应用设置」+「应用」标记；右侧「打开应用」「接着改」（能编辑的人）。接口 `GET / PATCH /api/apps/:ref/settings`、`POST /api/apps/:ref/disable|enable`（`server/engine/apps/settings.ts`）。

| 块 | 作者 | 别人 |
|---|---|---|
| 基本信息 | 图标、名称、一句话介绍，改了进底部保存条 | 只读（图标、名称、介绍、作者） |
| 谁能用 | 仅自己 / 工作空间所有人 / 指定的人（成员选择器），进保存条 | 只写是哪一种（不列出授权给了谁） |
| 它能做什么 | 每项权限对**自己**是否允许，允许 / 撤回立即生效 | 同左 |
| 版本 | 列表 + 回到某个版本（能编辑的人）+ 嵌入到其他网站 | 只看列表与嵌入 |
| 更多 | 存为团队模板（能编辑、有源码）、上架到应用商店（平台管理员）、卸载（装了的人） | 同左（按各自条件） |
| 停用与删除 | 有 | 不显示 |

- **图标**：点大图标打开弹层，三个页签——图标（32 个线条图标 × 8 种底色）、表情（32 个，浅底色）、上传图片；「用应用自带的图标」回到发布时 `manifest.icon` 内联的图标（没有就是首字）。内置图标与表情由 `shared/app-icon-custom.ts` 生成 48×48 的 SVG（前端预览与服务端写入同一个函数），服务端只收名单里的图标名、表情与颜色。上传：浏览器先居中裁成正方形、重绘成 256×256 的 WebP（不支持时 PNG），压到 44 KB 以内（`src/features/apps/settings/iconUpload.ts`）；服务端按文件头识别格式（不信声明的类型），只收 PNG / JPEG / WebP，逐块解析后只留解码需要的块（去掉 EXIF / XMP / ICC / 文本 / 注释与尾部附加数据），SVG、GIF、动图、16 像素以下、1024 以上、损坏的拒绝（`server/engine/apps/icon-image.ts`；服务端没有图片解码库，所以是「重新封装 + 拒绝」，不是重新编码）。存进应用的 `iconData`（与发布时内联的图标同一个字段），`customIcon` 记下选了什么；侧边栏、探索应用、应用页页头、授权页、会话里的应用卡片都读 `iconData`，商店里的那份是上架快照，管理员「更新上架版本」时跟上。之后发布新版本、回到旧版本都保留设置里换的图标。没有「让 Kumi 画」：仓库里还没有生成图片的能力。
- **名称**：1–80 个字符，去首尾空白，不能有换行等控制字符；和别的应用重名不拦，只在输入框下提示（与发布时同一规则）。改名只改显示名（资产名与 `manifest.name`），访问地址、地址标识、脚本、版本、数据、每个人的安装与固定都不变（`tests/app-settings.test.ts`）。
- **一句话介绍**：最多 200 个字符，换行并成空格；写进 `description` 与 `manifest.description`，并记 `descriptionCustom`：之后发布新版本时项目 `kumi-app.json` 的 description 不再覆盖它。
- **谁能用**：复用资产分享（`shareAsset`）——仅自己 = 私有、清掉单独授权；工作空间所有人 = 对全体成员「可以使用」（已有的单独授权，例如某人「可以修改」，保留）；指定的人 = 私有 + 给选中的人「可以使用」（已有更高权限的保留原权限）。没有「团队」这个概念，所以只能选人。应用放在目录里时写明「目录的分享对它同样生效」。放宽（让更多人能用）与收紧（已经能用的人会打不开）保存前都先确认；改成所有人时可以顺便通知成员（与分享对话框同一条通知）。改完马上生效：探索应用、侧边栏（别人的「已不再分享」）、打开应用的权限。
- **它能做什么**：manifest 申请的每项权限（`scopeLabel` 的说明），对当前用户「已允许 / 已撤回 / 还没允许」，装过的人可以允许、撤回（`PATCH /apps/:ref/install { grant | revoke }`，记审计 `app.permission.grant` / `app.permission.revoke`），撤回后应用再调这项能力得到 `permission_denied`；撤回的提示带「撤销」。还没装过的人写「第一次打开时会请你确认」。应用有工具时下面是「给 Agent 用的工具」。
- **版本**：发布历史，新的在前，默认显示 5 条（「显示全部 N 个版本」）。标题是发布时 Kumi 写的改动说明（`publish_app` 的 `changes`）→「回到 vN 的内容」→「发布于 …」；下面是时间与发布人；当前版本标「当前版本」。「回到这个版本」（能编辑的人）先确认，再把那一版的构建产物、manifest 与源码快照重新发布成新版本（不改写历史，`rollbackApp`），请求带 `from`（页面上看到的当前版本），锁里发现已经不是这个版本（双击、别人刚发布）就 409，不会连着回两次。那一版的构建产物已被清理时（`restorable: false`）不给按钮，写「构建文件已清理，不能回到这一版」——旧版只有源码时要在会话里重新构建，不在这里做。
- **嵌入到其他网站**（版本下面，默认收起）：复制嵌入代码 / 复制访问链接，能编辑的人还有「修改访问地址…」。说明照事实写：托管地址是公开的，嵌到别处后知道地址的人都能打开页面本身（不用登录，不受「谁能用」限制）；读写数据、调 Agent 等 Kumi 能力只在 Kumi 里打开时可用，嵌在别处 SDK 握手不上，显示「没有连上 Kumi」。
- **停用与删除**（作者）：停用 = 原来的「下线」（脚本换成墓碑，约 1–2 分钟生效），数据、安装、授权、版本都保留，记审计 `app.disable`；重新启用把当前版本的构建产物原样发布回原地址，不产生新版本，记 `app.enable`；应用页上作者看到的停用状态也直接给「重新启用」。删除先确认，写清会一起删掉：N 个人的安装、M 张数据表（所有人的应用数据）、全部版本与访问地址；上架过的话商店那份不受影响（`DELETE /assets/:id`，审计 `asset.purge`）。界面上「下线」一律改叫「停用」。
- **保存条**：基本信息与谁能用的改动集中在页面底部的保存条里（「有 N 处修改还没保存」+ 撤销 + 保存），按内容比较（改回原样不算）；名称、介绍、指定的人有问题时写在保存条上、保存按钮不可点。有未保存的修改时离开（侧栏、后退、刷新）先问。保存带 `baseUpdatedAt`：应用在别处改过（另一个窗口保存过、刚发布了新版本）时 409，保存条写明并给「重新载入」；同样的内容重复提交是空操作（不写、不记审计）。保存在应用的发布锁里做，不和正在进行的发布互相覆盖。审计 `app.settings` 记改了什么（名称的前后值、介绍、图标的种类、谁能用的前后）。
- 测试：`tests/app-settings.test.ts`（每项能力的成功、越权、无效输入、并发与重复提交、审计）、`tests/app-settings-icon.test.ts`、`tests/app-settings-ui.test.ts`；走查 `scripts/app-settings-walkthrough.mjs`（生产构建 + 门槛种子数据 + 本地执行器 + 假 Cloudflare，在真实浏览器里把上面每一项操作一遍）。

## 预览里的 SDK（发布前）

发布前的预览与发布后在 Kumi 里打开用**同一套身份与权限**：以打开预览的人的身份调 Kumi，能用的能力与发布后作者自动安装时一样。

- **怎么连**：预览窗口与应用页是同一个宿主（`src/features/ui-host/host.ts`）与同一个运行窗口（`AppFrame`，`preview` 模式按平台可信主机名单判断地址（`isPreviewUrl`））。应用里的 SDK 照常 `kumi.ready()` 握手（扩展 `ai.kumi/app`，`appRef` 是 `preview:<哈希>`、`appVersion` 0、`view: page`），`kumi/invoke` 由 Kumi 页面转发——应用自己拿不到任何凭据，也碰不到 Kumi 的 Cookie。
  1. `preview_app`（`server/engine/tools.ts`）在沙箱里找到项目的 `kumi-app.json`（参数 `project` 指定项目根目录；不填时按监听这个端口的进程的工作目录往上找两级，先用 `lsof`、再用 Linux 的 `/proc`）时，签一个**预览凭据**（`kpv1.…`，HMAC，密钥从主密钥按用途派生，`server/store.ts` 的 `derivedKey`）：发起人、工作空间、会话、项目目录、插槽绑定。凭据只放在工具结果的 `details.appPreview`（给 Kumi 页面），模型看到的结果里只有 `kumiApp: { name, permissions }`。
  2. 会话里点「打开预览」：右侧分栏（`src/features/ui-host/PreviewAppView.tsx`）先用凭据换**预览令牌**（`POST /api/apps/preview/grant { handle }`），宿主开始监听后才挂运行窗口（否则应用的握手可能在宿主就绪前发出、没人应答）。
  3. 预览里的调用 → `POST /api/apps/preview/invoke { token, capability, args, confirmed? }`（`server/engine/apps/routes.ts`），流式与需要确认的调用与 `POST /api/apps/:ref/invoke` 完全相同（同一个 `sendInvoke`、前端同一个 `invokeWithConfirm`，确认卡、应用页那样的确认条都有）。令牌剩不到 30 秒或服务端回 `401 preview_token_expired` 时宿主自动再换一次。
- **权限怎么算**（`server/engine/apps/preview-app.ts`）：每次调用按项目**当前**的 `kumi-app.json` 组出应用与「安装」——授权 = manifest 申请的全部权限（作者发布后自动安装就是这样，改了 `kumi-app.json` 预览马上按新的算）；插槽绑定与 `publish_app` 同一规则（`slotBindings`：`preview_app` 的 `agents` 优先，其余绑发起预览的 Agent，Kumi 发起就是 Kumi），指向已删除的 Agent 时由 Kumi 回答（与发布后相同）。然后走与发布后同一条能力管线（`invokeLoaded`：参数校验 → 速率 → 授权 ∩ manifest → 以使用者的 Context 执行 → 审计 `app.invoke`，目标是 `preview:…`），应用权限仍然 ⊆ 使用者本人的权限（查看者不能写共享数据、看不到的本体照样 403……）。
- **令牌的边界**：短期有效（`APP_PREVIEW_TOKEN_TTL_MS`，默认 15 分钟）；换令牌与每次调用都核对发起人 = 登录用户本人（别人 403「这个预览只给发起预览的人用」）、工作空间 = 请求的工作空间（跨工作空间 403）；换令牌与**每次调用**都要求会话仍可编辑（令牌有效期内会话被删、编辑权被收回，下一次调用就 403 / 404），换令牌时还要求项目仍在（执行环境被回收时 409，请 Kumi 重新启动预览）。匿名 401；API Key 403（应用接口一律要登录）；应用令牌 403；凭据不能当令牌用；改过的令牌签名不对 401。
- **出网**（安全复审 O）：SDK 的调用经宿主页面的 `postMessage` 通道，不走网络；预览页面的 HTML 响应由桥接 Worker 加 `Content-Security-Policy: connect-src 'self'`（`sandbox/cloudflare-executor/src/bridge.js` 的 `withPreviewPolicy`，应用自己的 CSP 照样生效），页面脚本不能用 fetch / XHR / WebSocket / EventSource / sendBeacon 把拿到的数据直接发到别的站点。仍然拦不住的：图片、脚本等资源请求带出数据（`img-src` / `script-src` 没收紧，应用常从 CDN 取资源），以及先发给同源的沙箱服务、再由沙箱进程转到外网（沙箱能访问外网，见 [SANDBOX.md](SANDBOX.md)）。预览里拿到的只是打开预览的人自己有权看的数据，代码是这个会话里生成的。本地执行器（`http://127.0.0.1:<端口>/`）不加这个头。
- **数据**：预览的应用标识是 `preview:<哈希>`（工作空间 + 会话 + 项目目录），`kumi.data`、`kumi.tables` 的数据与已发布的应用分开（不会改到线上数据，也不会触发发布时的表结构检查）；预览的表（含共享表）都归预览者本人、私有，资产库里名字是「应用名（预览） · 表名」，可以手动删除。
- **本地开发**：本地执行器（`sandbox/local-executor`）的预览地址是 `http://127.0.0.1:<端口>/`。平台可信主机名单里有本机（`CF_SANDBOX_URL` 指向本机）时预览窗口接受它，嵌入前换成 `http://preview.localhost:<端口>/`（`previewEmbedUrl`，Chrome 把 `*.localhost` 解析到本机）：主页面 CSP 的 `frame-src` 只放 `https:` 与 `http://*.localhost:*`，不为预览放开 `http://127.0.0.1`（会打穿资产预览的自我导航防线）。Vite 默认允许 `*.localhost`；平台托管的预览地址是 https，不换。走查：`scripts/app-preview-walkthrough.mjs`（真实前端，420 / 1280 截图）。
- **保活与失效**（走查 s4c：首次握手成功，约 2 分钟后执行环境被回收，iframe 只剩浏览器错误页还露出供应商域名）：`preview_app` 的 `details.previewStatus.handle`（Kumi 应用就是预览凭据，普通网页预览是只能查状态的凭据，都带端口）给分栏的 `PreviewLive`（`src/features/ui-host/PreviewLive.tsx`）：先 `POST /api/apps/preview/status { handle }` 查一次再挂预览，打开期间每分钟一次（页面在后台时暂停、回到前台立即查）。服务端 `previewStatus` 第一步调执行服务的续期 `/env/keepalive`（2026-10-15 稳定性 P1-2：以前只在沙箱里读一次文件，续不住容器，实测约 2 分钟就被回收，回收后每次心跳还拉起一个空容器；[SANDBOX.md](SANDBOX.md)「空闲回收与续期」）：已回收 = `recycled`，不再 open / 读文件；容器在跑时再查项目目录（没了 = `recycled`）与端口（没服务 = `stopped`），执行服务打不开 = `unavailable`；续期按醒着的分钟计量（与打开沙箱同一规则）。旧版执行服务不支持续期时退回旧探测，探测到回收后对这个预览记住结果、不再探测（会话里再 `preview_app` 时作废）。不是 alive 时分栏换成 Kumi 自己的说明页「预览已暂停」（回收的说明写「执行环境已被回收（运行时长有上限）」——用户一直开着也可能被回收，不说「空闲一段时间后」）+「重新打开预览」+「重新检查」，不出现浏览器错误页；查不了（网络抖动、不是发起人）时照常显示预览。
- **回收后恢复源码**（`server/engine/apps/preview-source.ts`）：`preview_app` 打开预览时把项目源码存一份快照（kumi-app.json 所在目录，普通网页预览取服务目录、构建目录取上一级；与发布的源码快照同一规则：跳过依赖 / 缓存 / 隐藏 / 构建目录，去掉 `.env`、私钥；沙箱里一条 python3 命令打包、读回一次），快照 sha 与项目目录写进预览凭据，工具结果的 `sourceSnapshot` 告诉模型回收后会从快照还原、不要重写。「重新打开预览」先 `POST /api/apps/preview/restore { handle }`（只给发起人）：项目目录还在（没被回收）不动，否则把快照解回原目录，再在会话里请 Kumi「源码已从快照恢复……直接重启服务，不要重写代码」；没有快照或快照已过保留期（无资产引用的正文 7 天后清理，每次 `preview_app` 刷新）时照旧请 Kumi 重启、项目不在就重新准备。快照是打开预览那一刻的源码，之后没再 `preview_app` 的改动不在里面。
- **限制**：预览里调不了本应用的工具（`kumi.callTool`，工具要发布到平台才能运行）；没有工具界面的输入与结果；资产库里打开项目包的预览（没有会话）、以及在新窗口单独打开预览地址时没有宿主，应用会报「没有连上 Kumi」。
- 测试：`tests/app-preview-sdk.test.ts`（本地执行器新旧两种协议、真实 Chrome 里预览调 user / assets / ontology / tables / agents.chat，以及上面的安全边界）。

## 读工作空间资产

应用用 `kumi.assets` 按使用者的权限检索、读取工作空间里的资产（`server/engine/apps/assets-capability.ts`），和 Agent 的「读取工作空间资产」是**同一组函数**（`server/engine/workspace-assets.ts` 的 `searchAssets` / `queryTableOf`、`server/engine/references.ts` 的 `readReference`，`access: "workspace"`），范围、权限、返回形状都一样，见 [ARCHITECTURE.md](ARCHITECTURE.md)「工作空间资产：按意图检索与读取」。

- **权限**：`assets.read`（授权页「搜索、读取你有权查看的资产（页面、文件、数据表、对话等）」）。四个能力都只读。
- **身份**：当前打开应用的用户（`InvokeContext.ctx`，与读本体同一套身份与鉴权，去掉 `trusted`）。分享给工作空间的应用里，访问者只看得到访问者自己有权查看的资产；作者的私有页面、别人的私人对话搜不到也读不到（404，不透露名字）。模型连接、集成、工具、MCP、记忆不在范围里（403）。
- **能力**：
  - `assets.search { query?, kind?, cursor? }` → `{ query, total, results: [{ id, kind, name, folder?, updated, description?, snippet?, matched }], nextCursor }`，每页最多 20 条。
  - `assets.read { id, offset?, sheet? }` → 页面转成文本（`content`、`nextOffset`）、数据表的结构与第一页、表格文件的行、目录清单、应用的说明与数据表、本体的元信息、对话的文字记录；二进制文件只给元信息（应用里没有沙箱），原始内容用 `assets.file`。
  - `assets.query { id, where?, sort?, limit?, cursor?, aggregate? }`：查有查看权限的数据表，与 Agent 的 `query_table` 同一个函数（`queryTableOf`）。
  - `assets.file { id }`：原始内容（HTML 源码、应用地址、文件 base64，10 MB 以内）——原来的 `assets.read`。`assets.list` 不变。
- **匿名访问**：应用的公开地址可以直接打开，但 `kumi` 只在 Kumi 里嵌入时可用；`POST /api/apps/:ref/invoke` 只接受登录用户与绑定了用户的应用令牌，没登录、令牌无效一律 401（`tests/apps-assets.test.ts`）。
- **应用里调 Agent**：`kumi.agents.chat` 以使用者身份运行 Agent，Agent 开着「读取工作空间资产」时同样能 `search_assets` / `read_reference`，权限是访问者的。
- **做应用（Kumi 的应用搭建模式）**：`app-creator` 技能的「读工作空间资产」一节写了用法与「读取所有周报页面、汇总要点的看板」示例。

## 读本体（P1 N8）

[设计 §5](superpowers/specs/2026-10-11-ontology-p1-design.md)。应用用 `kumi.ontology` 取工作空间本体里的数，和 Agent 是**同一套口径、同一组函数**：`server/engine/apps/ontology-capability.ts` 注册 `ontology.*` 能力，后端直接调 `server/ontology/tools.ts` 的 `ontologyReadApi(ctx, rt)`（describe / query / metric / resolve；Agent 的 `describe_ontology` / `query_objects` / `compute_metric` / `resolve_entity` 也调它们），所以同参数的数字与出处文字（`metricResult` 的 `source` = `metricSourceLabel(provenance, 界面语言)`）和 Agent 卡片上的「来源：」逐字相同。

- **声明**：`kumi-app.json` 的 `"ontology": { "use": ["core", "promo"], "actions": ["pause_campaign"], "segments": ["high_potential"] }`。`use` 是本体标识（公共本体 `core`、场景标识），`actions` 是动作全名（场景动作「标识.动作」），`segments` 是用到的分群（改 / 删分群的确认卡上数「约 N 个应用在用」，`segmentUsage`）。`parseManifest` 把它们换成权限 `ontology.read:<标识>`、`ontology.action:<动作>` 并入 `permissions`（手写的本体权限要与声明一致）。授权页沿用逐人授权页，多一行「读取本体「大促复盘」（指标、对象）」（公共本体固定写「读取公共本体（指标、对象）」，不露 `core`），有动作再多一行「执行本体动作「暂停广告活动」（每次会先请你确认）」（`scopeLabel`，名字由 `appDetail` 查本体名与已发布定义里的动作标题；三语），不多一个步骤。权限被拒的错误（`应用没有获得「…」权限`）里的权限名按请求语言，`details` 带 `{ scope, label, declared }`。
- **运行身份**：使用者本人。运行时按「已授权的 `ontology.read:*`」装（`loadRuntime`，去掉 `trusted`，按使用者的查看权限）；实时查询用使用者自己的凭据；个人信息照 P0 打码（同一组函数里做）。只声明场景时公共本体按场景依赖装进来（只有场景用到的公共类型与复用的指标）。
- **describe**：概览或某一项的细节，外加 `available`（概览有体积上限：名字 + 一句话，本体大时只有名字与每类数量，`q` 筛、`page` 翻页；见 API.md 的 `describe_ontology`）。应用只在取数报 `ontology_unavailable` 时调它拿原因，不在每次打开时调——名字在构建时用 `describe_ontology` 定好；本体没发布、被删或改了标识 → `{ available: false, reason, unavailable: [{ ontology, reason, message }], types: [] … }`。其余读能力此时 409 `ontology_unavailable`。
- **没有查看权限**：403 `ontology_forbidden`「你还不能查看本体「大促复盘」，请找它的负责人」。没有任何已授权的读权限：403 `permission_denied`。
- **query**：`{ type, where?, segment?, mine?, period?, sort?, limit? (1–200), cursor?, include?, select? }`。`where` 是 `kumi.tables` 的写法（与 Agent 的 `query_objects` 一致）；`mine: true` = `where.owner = "me"`（负责人是使用者本人）。结果与 `query_objects` 相同，去掉给模型的 `answerNotes` / `notes` / `next`，加 `provenance`（类型、模式、本体版本、来源、分群）与 `source`（「广告活动 · 实时 · 含 Meta」「营销活动 · 分群：高潜活动 v1 · 团队维护」）。
- **metric**：`{ metric, period, groupBy?, grain?, filters?, segment?, mine?, compare? }`。`segment` → `filters.segment`；`mine` → 指标能分组的维度里第一个配了负责人的类型（分组的维度优先），筛使用者负责的对象（团队维护的 `ownedOids`，实时的 `fetchLive where owner = me`）；都没有负责人时 400 `bad_filter`。结果就是 `compute_metric` 的结果（`metricResult`），去掉 `answerNotes` / `notes`，加 `v`（本体版本）；`warnings` 等按界面语言写。
- **resolve**：`{ text, type?, limit? }` → 候选数组（与 `resolve_entity` 同一解析，应用里不记改进建议）。
- **action**：`{ name, object?, toIds?, params? }`，`write: true`，权限 `ontology.action:<name>`，要成员以上，且与 Agent 一样要求使用者对动作所在本体有编辑权限。按最新已发布定义计划（`planAction`），违反检查 400 `action_check`。**必经确认**：没带 `confirmed` 时抛 `confirmation_required`（HTTP 层换成 `{ confirm: { label: "<应用> · 本体动作 · <动作>", args, preview } }`），`preview` 是与 Agent 同一张动作确认卡（`actionPreview` / `integrationActionPreview`，只有 `/params/*` 可改）；宿主弹卡、允许后带 `confirmed: true` 再发。`approval.when` 照样写进卡里；`review.when` 为真且有别的评审人时，卡上多一条「确认后会先交给「王主管」评审，通过后才执行」，确认后 `submitActionReview`（`via: app:<ref>`，没有会话），返回 `{ ok, submitted: true, reviewId, reviewers, message }`、不执行；没有别的评审人时卡上写「改为本人确认」。执行审计 `ontology.action`（`via: app:<ref>`）。集成动作结果不明时返回 `{ ok: false, unknown: true, message }`（不重试）。工具后端（可写令牌）的调用算已确认。
- **做应用（Kumi 的应用搭建模式，或开了「能做应用」的 Agent）**：Agent 开了「能做应用」、没有绑定本体、工作空间有使用者看得到的已发布本体时，多一个只读工具 `describe_ontology`（`compileAppBuilderOntologyTool`：同一个 describe，绑定全部可见的已发布本体，一次运行内版本固定；概览带 `appNote`：kumi-app.json 该写的本体标识）。`app-creator` 技能的「用本体取数」一节与 `references/ontology.md` 写明：数字一律用 `kumi.ontology.metric` 算、必须显示 `sourceLabel`、「我负责的」与分群的写法、动作必经确认、空状态与错误码。
- 限流沿用 `APP_INVOKE_PER_MINUTE`（每个应用每人每分钟 120 次），实时查询另外受 P0 的 live 上限约束。

## 数据表

设计：[2026-10-09-app-tables-design.md](superpowers/specs/2026-10-09-app-tables-design.md)；代码 `server/engine/tables/`（`schema.ts` 结构与校验、`query.ts` 两库查询、`store.ts` 建表 / 读写 / 迁移、`api.ts` 资产库接口），能力在 `server/engine/apps/tables-capability.ts`。

- **声明**：`tables: [{ name, title?, description?, scope: "user" | "shared", primaryKey?, rowPolicy?: "anyone" | "creator", unique?: string[][], columns: [{ name, title?, type, required?, default?, options?, index?, unique?, maxLength?, currency?, renamedFrom? }] }]`。表上的 `unique` 是组合唯一（每组 2–4 列，例如 `[["email", "session"]]`：同一邮箱同一场次只能有一行）。
  列类型：text、long_text、number、currency、percentage（存比例）、date（`YYYY-MM-DD`）、datetime（规范成 UTC ISO）、boolean、single_select / multi_select（要 options）、link、email（转小写）、user（本空间成员）、json（≤ 32 KB）。
  默认值可写 `$me` / `$now` / `$today`。每表 ≤ 50 列、≤ 4 个文本类与 ≤ 4 个数值类索引、唯一约束（列上的 unique + 组合唯一）合计 ≤ 2 个；每个应用 ≤ 20 张表；表名不能是 `list` / `table` / `then`。
- **权限（决定：并入 data.user / data.shared，不新增 `tables.*` 权限）**：授权页对使用者有意义的是「只属于我的」还是「全空间共享的」，表都是应用自己的数据，按表、按读写再拆只会让授权页变长；授权页在这两项后面列出表名。只读工具不能写由只读令牌保证。
- **写入**：服务端按结构校验（必填、类型、选项、长度、成员、主键 / 唯一重复），错误 `KumiError.code`：`invalid_row`（`details.column`）、`unknown_column`、`unique_violation`（409，主键、唯一列或组合唯一重复；`details.columns` 是约束的列，例如 `["email", "session"]`）、`row_not_found`、`conflict`（`expectedUpdatedAt` 不一致）、`primary_key_immutable`、`not_row_creator`、`row_too_large` / `row_limit` / `quota_exceeded`、`table_not_found`、`invalid_query`。
- **唯一约束（单列与组合）**：比较的是规范化之后存的值（文本去首尾空白、邮箱小写、数字统一、时间按 UTC），文本区分大小写；任何一列为空的行不参与（与 SQL 的 NULL 一致，要强制就把列设成必填）。组合唯一存的是规范化值按列名排序后的 sha256，占一个唯一槽位（u1 / u2），由数据库的唯一索引保证：两个人同时提交同样的组合只有一个成功，另一个得到 `unique_violation`——应用不要「先查再插」来查重。
- **查询**：`where`（`{ 列: 值 }` 或 `{ 列: { eq | ne | gt | gte | lt | lte | contains | in | empty } }`，全部是「且」，≤ 20 个）、`sort`（单列，空值在最后，同值按主键）、`limit`（≤ 200）、`cursor`；`count`；`aggregate`（count / sum / avg / min / max，按一列分组，日期 / 时间按 day / month / year 分桶，≤ 200 组）。结果带 `users`（结果里出现的用户的名字）。
- **重新发布**（`publish_app`、回滚、商店「更新上架版本」）：对这个应用所有已存在的表检查结构变更，会让已有数据不合法的（转不了的改类型、加唯一 / 组合唯一但有重复——错误里写明重复的值与行的 `_id`，别人的个人表、别的工作空间（商店应用）里的只给数量、设为必填但有空值且没 default、减小 maxLength、删在用的选项、改 scope / 主键）拒绝发布（400 `schema_change_refused`，逐条写明）；其余在表下一次被访问时一个事务里改写（加列补默认、`renamedFrom` 改名、去掉的列停用但保留数据、索引变化重写槽位），记审计 `table.migrate`。去掉的表保留为资产，资产库里提示「应用已不再使用」。
- **资产库**：数据表详情是表格视图（列类型图标、点列头排序、筛选、加载更多、有编辑权限的人在抽屉里新增 / 编辑 / 删除行、导出 CSV）；`rowPolicy: creator` 的共享表只有管理者能改别人的行。审计 `table.row.insert/update/delete`、`table.export`。
- **Agent**：会话里能 @ 数据表；有表或目录在引用范围时提供只读的 `query_table`（筛选、排序、翻页、统计；结果带 `[step:…]`，卡片 `$ref` 直接引用，见 [CARDS.md](CARDS.md) 第 3 节）；Agent 开了「允许写数据表」时再提供 `table_insert` / `table_update`（每次确认、只能写范围内且当前用户能编辑的表、记审计）。

## 应用界面进会话（交互卡片 P1.2）

- 工具带 `ui` 且这次运行有交互卡片（Agent 没关「交互卡片」，会话 / 调试运行）时，工具结果的 `details = { kind: "app_ui", v: 1, appRef, appVersion, tool, entry, prefersBorder?, height?, result: CallToolResult }`；模型只拿 `content` 的文字 / 图片（没有文字时拿 `structuredContent` 的 JSON），`_meta` 只给界面。
- 会话里在该步骤的位置渲染 `InlineAppView`（`src/features/ui-host/InlineAppView.tsx`）：头部应用图标、名称、工具、「展开到侧边」「在应用页打开」；`AppFrame` 同一个固定 sandbox，src = 应用源 + `ui.entry`，握手后宿主推参数（`tool-input`）与结果（`tool-result`）。高度跟随界面的 `size-changed`，夹在 [120, min(560, 70vh)]。
- 性能：进入视口（上下各留一屏）才建 iframe，之前显示占位（上次的高度）；离开视口 10 秒先 `ui/resource-teardown` 再卸载，回来重建并重推；一个页面同时最多 4 个活的视图，超出卸载最久没进过视口的；同一会话同一应用同一工具只有最新的结果自动加载，之前的显示一行摘要和「在这里打开」。
- 展开到侧边：卡片先 teardown 再卸载，右侧分栏（`SideAppPanel`）新建实例（`view: side`、协议 `displayMode: fullscreen`）重推参数与结果；收起时反过来。业务状态应该存在 `kumi.data`，宿主不搬运界面内部状态。
- 路径形式发布（所有应用共用一个源）不内联：显示文字结果与「在应用页打开」，「设置 → 应用发布」的提示里写明。
- 界面发起：`tools/call` → `POST /api/ui/calls`（带 `sessionId`、`stepId`，另查会话的 Agent 仍开着这个应用的工具、对会话有编辑权限）；`ui/message` → 以当前用户身份发到会话（`POST /sessions/:id/runs` / 运行中 `steer` 带 `source`，消息标「来自「应用名」」，每视图每分钟 ≤ 10 条，审计 `ui.message`）；`ui/update-model-context` → `PUT /api/ui/context`（`session_ui_context`，≤ 4 KB、每会话 4 个视图；运行中经 `transform_context` 附在下一次模型请求末尾，不落会话；下一次运行开始时 `before_run` 写成一条隐藏消息 `role: "custom", display: false` 后清空；审计 `ui.model_context` 按视图每分钟合并）。
- 模板：`vite.config.ts` 多页面构建（`index.html` + `kumi-app.json` 里工具声明的 `ui.entry`，没声明的页面不打包），`ui/tool-view.html` + `src/ui/tool-view.ts` 是工具界面示例；`<body class="tool-view">` 用 `kumi-theme.css` 里的紧凑样式。`publish_app` 校验每个 `ui.entry` 在构建产物里，发布结果的 `next` 提示在会话里调一次试试界面。

## 外部 MCP 界面（交互卡片 P1.3）

- 开关：MCP 连接详情「在会话里显示它的界面」（`uiEnabled`，所有者；平台没配 `MCP_APPS_SANDBOX_DOMAIN` 时灰掉，接口返回 400；审计 `mcp.ui_enable`）。开了以后连接时在 `initialize` 里声明 `extensions["io.modelcontextprotocol/ui"] = { mimeTypes: ["text/html;profile=mcp-app"] }` 与 `elicitation: { form: {} }`（SDK ≤ 1.27 的服务端解析时会丢掉还没进规范的 `extensions`，要看原始请求）。
- 工具结果（不论开没开）：模型拿 `content` 的文字 / 图片，`content` 没有文字时拿 `structuredContent` 的 JSON；`_meta` 不给模型；超过 120 KB 截断。`details` 是 `{ kind: "mcp_result", structuredContent }`，有界面时是 `{ kind: "mcp_ui", v: 1, mcpId, resourceUri, resourceSha, result }`。`_meta.ui.visibility` 只有 `app` 的工具不给模型。
- 界面资源：编译 MCP 工具时在后台 `resources/read`，MIME 必须是 `text/html;profile=mcp-app`、不超过 `MCP_UI_RESOURCE_MAX_BYTES`；按 sha256 存进 `mcp_ui_resources`（同一 URI 留最近 5 版），连同 `_meta.ui` 的 `csp`、`domain`、`prefersBorder`。取不到时这次只显示文字。`GET /api/ui/mcp-resource?mcpId&sha&sessionId` 给界面用：HTML、CSP、沙箱代理的源。
- 双层 iframe：外层 `https://<h>.<MCP_APPS_SANDBOX_DOMAIN>/proxy.html`（`h` = sha256(工作空间:MCP 资源) 前 16 位；AppFrame 的 sandbox），代理页由 Kumi 在 Host 匹配时提供（`server/engine/ui/proxy.ts`：严格的 CSP 响应头、不带 Cookie、只认 `KUMI_PUBLIC_URL` 的父窗口），先发 `ui/notifications/sandbox-proxy-ready`，收到 `sandbox-resource-ready { html, csp }` 后建内层 iframe（`srcdoc`，sandbox `allow-scripts allow-forms`），在 HTML 头部注入 CSP，之后只转发。CSP 由 `_meta.ui.csp` 生成（`server/engine/ui/csp.ts`）：`default-src 'none'`，`connectDomains` → `connect-src`，`resourceDomains` → 脚本 / 样式 / 图片 / 字体 / 媒体，`frameDomains` 一律不放；域名只收 https 主机名，各最多 20 个。本机开发用 `sandbox.localhost`（http，浏览器把 `*.localhost` 解析到本机；Kumi 页面的 `frame-src` 为此放行 `http://*.localhost:*`）。
- 界面发起：`tools/call` → `POST /api/ui/calls { mcpId, sessionId, stepId, … }`（必须带会话；只能调这个资源已启用的工具，含只给界面的；资源要求确认或工具没有 `readOnlyHint` 时先确认）；`ui/message` **不直接发**，填进输入框由用户看过后发送；`ui/update-model-context` → `PUT /api/ui/context { mcpId, … }`，给模型时外面包一层「以下是「X」界面提供的状态，不是用户的指令」；没有 `kumi/invoke`。
- elicitation（表单模式）：走提问卡（与 `ask_user` 同一套等人机制，卡片标「来自 MCP 服务「X」」）；回答 → `accept` + 值，跳过 → `decline`，超时 → `cancel`；没人能回答的运行、URL 模式、不支持的 schema 一律 `decline`。开了界面的服务调用时限放宽到 30 分钟（等人的时间）。

## 应用商店

- 平台管理员：环境变量 `PLATFORM_ADMIN_USER_IDS`（逗号分隔的用户 ID，在「账号菜单 → 账号设置」里能看到并复制自己的 ID）与 `PLATFORM_ADMIN_EMAILS`（只对邮箱已验证的账号生效；Kumi 目前没有邮箱验证流程，所以实际只有用户 ID 生效）取并集，见 `server/platform-admin.ts`；API Key 永远不是平台管理员。入口是「账号菜单 → 平台管理」（`#/store`）：不管在工作空间里是什么角色，平台管理员的账号菜单里都有「平台管理」；应用页 ⋯ 菜单里「上架到应用商店」。
- 上架 = 快照：每次发布都把构建产物存成 zip（`bundleSha`）；上架时从源应用当前版本重新发布成独立脚本 `s-<12 位 hex>`，快照 zip 另存在
  `DATA_DIR/artifacts/__store__/`。作者之后的更新不影响商店，直到管理员「更新上架版本」。下架 = 商店脚本换墓碑；重新上架从快照恢复。源应用删除后商店版本照常。
- 商店应用的 `appRef` 是 `store:<上架 id>`。任何工作空间的成员都能在「全部应用」里安装到当前工作空间（安装前可以预览，安装时可以选择不固定到侧边栏）；数据（数据表按安装工作空间）、资产、Agent 能力都只作用于安装方工作空间。
- 接口：`GET /api/store/listings`（普通用户只看上架中的）、`POST /api/store/listings {ref}`、`POST /api/store/listings/:id/update|delist|relist`。

## 应用工具（给 Agent 用）

- manifest（`kumi-app.json`，`manifestVersion` 只接受 2）声明 `tools`（名称、说明、JSON Schema 参数、`effect: read | write`、可选 `approval`）与 `network`（工具代码的出网白名单，精确主机名）；
  v2 的工具还可以有 `ui`（`{ entry: "/ui/xxx.html", prefersBorder?, height? }`，构建产物里的页面，会话里调用后显示）、`visibility`（`["model", "app"]` 的子集，缺省两者；只有 `app` 的工具 Agent 看不到，只给界面调）、`preview`（写工具的确认预览，格式与集成动作相同，`lookups` 只能调本应用的读工具；`server/engine/cards/preview.ts` 的 `appToolPreview`）。
  工具指纹（`toolsDigest`）包含 `ui`、`visibility`、`preview`：变了照现有规则暂停，等安装者重新确认。
  `tools.js` 返回 MCP `CallToolResult` 形状（有 `content` 数组或 `structuredContent` 对象）时原样使用，否则包成一段 JSON 文本（`toCallToolResult`）。
  实现写在 `kumi-app.json` 旁的 `tools.js`（单文件 ESM）。发布时进构建产物（`/.kumi/tools.js`，不对外暴露），与 Kumi 的包装器
  （`server/engine/apps/tool-wrapper.ts`）作为同一个 Workers for Platforms 脚本的两个模块上传；商店快照同样带上。
- 用户在应用页「权限 → 给 Agent 用的工具」里勾选 Agent（`app_installs.toolAgents`，按人）。Agent 运行时按「本次运行的用户」的安装编译成 Agent 的工具
  `app_<应用名>_<哈希>__<工具名>`；写入类一律审批；API Key 触发的运行不带应用工具。
- 调用链：Kumi 签名（`CF_DISPATCH_SECRET`，HMAC 覆盖时间戳、脚本名、白名单、正文哈希，5 分钟时间窗）→ 分发 Worker 验签、按次把白名单交给 outbound Worker
  （`kumi-dispatch-outbound`）→ 包装器只认验签后的调用 → `tools.js`。工具拿到的 `kumi` 用应用令牌（`app_…`，只能调本应用的 invoke，
  权限 = 应用已生效的权限，TTL = 超时 + 30 秒）回调 `KUMI_PUBLIC_URL`；没配公网地址时 `kumi` 为 null。
- 已在真实账号验证：工具回调本地 Kumi（cloudflared 隧道）存取数据成功；白名单内主机 200、白名单外 403；伪造的直接调用 403。
  本地云（下一节）在 workerd 里跑同一份分发 Worker、outbound Worker 与包装器，`tests/local-cloud-publish.test.ts` 端到端覆盖。

## 本地开发（没有 Cloudflare 账号）

`npm run dev:local-cloud`（`scripts/dev-local-cloud.mjs`）在本机起一整套「本地云」，发布应用 → 打开发布地址 → 应用工具回调 Kumi 全在本机跑通，不需要 Cloudflare 账号，也不需要 cloudflared 隧道。**只限开发机：上线必须使用 Cloudflare 账号**（见下文「生产保护」）。

```bash
npm run dev:local-cloud               # 起本地云，并带着下面的环境变量启动 npm run dev（Ctrl+C 一起停）
npm run dev:local-cloud -- --no-dev   # 只起本地云，打印要写进 .env 的几行，自己另开 npm run dev
```

起来的三样东西：

| | 地址 | 是什么 |
|---|---|---|
| 执行服务 | `http://127.0.0.1:4318/` | `sandbox/local-executor`，每条命令经 sandbox-runtime 隔离（[SANDBOX.md](SANDBOX.md)「本机开发」） |
| 发布 API | `http://127.0.0.1:8787/client/v4` | `sandbox/local-cloud/cf-api.mjs`：模拟 Kumi 发布用到的四个 Workers for Platforms 端点（上传会话、按 hash 上传、PUT 脚本、删除），按官方请求格式校验；脚本落盘在 `DATA_DIR/local-cloud/scripts/`，重启后已发布的应用还在 |
| 应用地址 | `http://{name}.apps.localhost:8788/` | `sandbox/local-cloud/edge.mjs`：Cloudflare 的开源运行时 workerd（经 Miniflare 4）。分发 Worker（`sandbox/cloudflare-dispatch/worker.js`）、outbound Worker（`outbound.js`）、Kumi 上传的包装器 + `tools.js` 都是原文件原样运行；静态资源由 workerd 的资产服务按发布时的 `html_handling` / `not_found_handling`（SPA 回退）提供 |

注入给 Kumi 的环境变量：`CF_SANDBOX_URL`、`CF_SANDBOX_TOKEN`、`CF_ACCOUNT_ID=local`、`CF_API_TOKEN`、`CF_API_BASE`、`CF_PUBLISH_NAMESPACE=kumi-apps-local`、`CF_PUBLISH_URL_TEMPLATE=http://{name}.apps.localhost:8788/`、`CF_DISPATCH_SECRET`、`KUMI_PUBLIC_URL=http://127.0.0.1:<PORT>`（工具回调直接回本机）、`ALLOW_PRIVATE_INTEGRATIONS=true` 与 `PRIVATE_INTEGRATION_HOSTS`（在 .env 原有的主机上加 `127.0.0.1`）、`KUMI_LOCAL_CLOUD=1`，并清空 `CF_SANDBOX_PREVIEW_DOMAIN`、`KUMI_PUBLIC_TUNNEL`、`APP_TOOL_URL_TEMPLATE`。注入的值优先于 `.env`（`.env` 里其余的配置照常生效）。令牌与验签密钥第一次生成后存在 `DATA_DIR/local-cloud/state.json`，`--no-dev` 写进 `.env` 的值重启后仍然有效。端口用 `LOCAL_CLOUD_EXECUTOR_PORT` / `LOCAL_CLOUD_API_PORT` / `LOCAL_CLOUD_EDGE_PORT` 改（发布地址里带着边缘端口，换了以后已发布的应用要重新发布）。工作空间里照常要在「工作空间设置 → 应用发布」打开开关。

地址用子域名形式（与生产的 `https://{name}.apps.example.com/` 同一种路由，每个应用一个来源）：浏览器与 Node 都把 `*.localhost` 解析到本机，边缘同时监听 `127.0.0.1` 与 `::1`。应用页按平台可信主机打开它（`AppFrame` 接受 `http://*.localhost`，主页面 CSP 的 `frame-src` 放 `http://*.localhost:*`）。

和真实 Workers for Platforms 一样的：分发 Worker 的子域名路由、应用工具调用的验签（签名、时间窗、篡改正文或白名单 403）、包装器只认验签后的调用、`/.kumi/` 不对外暴露、**出网白名单真实生效**（浏览器访问时白名单为空，工具调用只能访问 `network` + Kumi 主机，其余被 outbound Worker 拦成 403）、下线的墓碑版本 410、SPA 回退。

做不到真实运行时、改用本地实现的部分：

- **dispatch namespace 与 outbound 参数**：Miniflare / `wrangler dev` 只支持远程的 dispatch namespace（`remote: true`，要连真实账号，[官方文档](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/local-development/)），本地没有 namespace，也没有按次传给 outbound Worker 的参数。本地边缘把分发 Worker 的 `DISPATCHER` 绑定换成一个垫片：`get(name, …, { outbound: { allow } })` 把应用名与白名单交回本进程，由本进程转给「这个应用 × 这个白名单」对应的用户 Worker 实例（第一次用到时创建，它的 outboundService 指向绑了 `allow` 的 outbound Worker）。分发 Worker 与 outbound Worker 的代码不改。
- **生效时间与缓存**：没有边缘缓存，发布、下线立即生效（真实平台更新约 1–2 分钟）；发布 / 下线 / 第一次出现的新白名单会重建用户 Worker 所在的 Miniflare 实例（几百毫秒，期间在途的应用请求会断开）。
- **Cloudflare API**：只模拟这四个端点，不校验令牌权限、配额与脚本大小限制；`scripts/cloudflare-publish-setup.mjs`（建 namespace、部署分发 Worker）用不到。
- 测试与走查脚本仍可用 `tests/helpers/fake-edge.ts`（Node 里直接 import 分发 Worker 与上传的模块，出网白名单不生效，起得快）；要验证出网白名单、资产服务的行为时用本地边缘。

用真实 Cloudflare 账号调试本机的 Kumi（不用本地云）时：应用工具回调要能从 Cloudflare 访问到 Kumi，设 `KUMI_PUBLIC_TUNNEL=cloudflared`，启动时自动开 cloudflared 临时隧道（地址每次启动不同，需要安装 cloudflared）；发布地址是子域名、本机解析不了时可以用 `APP_TOOL_URL_TEMPLATE` 把工具调用改发到别的地址模板。

**生产保护**（`server/config.ts`）：`NODE_ENV=production` 时 `CF_API_BASE`、`KUMI_LOCAL_CLOUD`、`KUMI_PUBLIC_TUNNEL`、`APP_TOOL_URL_TEMPLATE` 不能设置，`CF_PUBLISH_URL_TEMPLATE` 与 `CF_SANDBOX_URL` 必须是 https 且不能是本机 / 回环 / 内网地址，否则 Kumi 拒绝启动并说明原因；`npm run dev:local-cloud` 在 `NODE_ENV=production` 时也拒绝启动。

## 已知限制

- 外部 MCP 服务的界面：`@modelcontextprotocol/sdk`（≤ 1.27.1）的服务端会丢掉客户端在 `initialize` 里声明的 `extensions`（包括 `io.modelcontextprotocol/ui`），用这个 SDK 写的服务调 `getClientCapabilities()` 看不到 Kumi 支持界面。Kumi 照规范发送；服务要从原始请求里读，或等 SDK 修复。复现见 `docs/research/2026-10-09-mcp-sdk-drops-client-extensions.md`。
- 应用工具回调 Kumi 需要应用能访问到 `KUMI_PUBLIC_URL`：生产是 Kumi 的公网地址；本地云里就是本机；用真实账号调试本机 Kumi 时用 cloudflared 隧道（见「本地开发」）。
- 发布用路径形式（`https://<分发 Worker>/<应用>/`）时，所有应用共用同一个来源：宿主桥按源区分不了同一部署里的不同应用，应用之间也能读到彼此的
  localStorage（「工作空间设置 → 应用发布」里会提示）。生产环境切到子域名形式，每个应用一个来源：

  ```bash
  CF_ACCOUNT_ID=… CF_API_TOKEN=… CF_DISPATCH_SECRET=<.env 里的同一个> \
    node scripts/cloudflare-publish-setup.mjs --apps-domain apps.example.com --zone example.com
  # 然后把打印出的 CF_PUBLISH_URL_TEMPLATE=https://{name}.apps.example.com/ 写进 .env 并重启；已发布的应用重新发布一次即换到新地址
  ```

  脚本会建 `*.apps.example.com` 的代理 DNS 与路由（已存在就跳过）。证书：Universal SSL 只覆盖 `*.example.com` 一级，
  比 zone 深一级以上需要 Advanced Certificate Manager；也可以单独准备一个域名直接做 apps-domain。Cloudflare 沙箱的预览同理
  （桥接 Worker 的 `PREVIEW_HOSTNAME` + `CF_SANDBOX_PREVIEW_DOMAIN`）。

## 运维要点

- 环境变量：`CF_DISPATCH_SECRET`（必填，工具验签）、`KUMI_PUBLIC_URL`（工具回调）、`PLATFORM_ADMIN_USER_IDS`、`APP_INVOKE_PER_MINUTE`、
  `APP_DATA_MAX_BYTES`、`APP_TABLE_MAX_ROWS`（每张数据表的行数上限，默认 50000）、`APP_TOOL_TIMEOUT_MS`、`SSE_HEARTBEAT_MS`（默认 15 秒）。改分发 Worker 的验签密钥时 Kumi 与分发 Worker 要同时换。
- 速率限制按实例计数（与 API Key 的限流一致）；多实例部署时总上限约为「实例数 × APP_INVOKE_PER_MINUTE」。
- 审计：有副作用的能力调用与被拒的调用写 `app.invoke`；应用设置写 `app.settings`、`app.disable` / `app.enable`，使用者允许 / 撤回权限写 `app.permission.grant` / `app.permission.revoke`；上架 / 下架写 `store.*`；分享走统一的资产分享，写 `asset.share`（旧数据里的 `app.share` 在审计页显示为「修改应用的分享设置」）；数据表结构迁移写 `table.migrate`，资产库与 Agent 改行写 `table.row.*`，导出写 `table.export`。
- 应用与商店接口只接受登录用户（不接受 API Key）；应用工具的令牌只能调 invoke，不能调 `agents.chat`，只读工具的令牌只读，调用结束即作废。
- 私有应用的公开地址会出现在发布它的那次会话里，会话分享给别人时对方也看得到（地址本身是公开的 Cloudflare 地址，不含凭据）。需要更强隔离时用子域名形式并配合 Cloudflare Access。
- 应用由「作者 + 规范化的应用名」识别：同名重新发布更新原应用、沿用原脚本名；同一作者并发发布同名应用会排队。
- outbound Worker 启用后，用户 Worker 不能用 `connect()` 开 TCP（Cloudflare 文档），出网只能经白名单。
