# 应用即扩展（Apps as Extensions）设计

日期：2026-10-06　状态：已确认（用户：直接执行，只验收最终交付；系统未上线，不做向前兼容）

## 0. 目标与共识

用户原话（2026-10-06）：内置一个「创建应用」技能，应用部署到 Cloudflare，资产库可直接打开，可固定到菜单栏；菜单里有「探索应用」；
「我通过 agent 创建的应用，可以直接集成到系统中，成为系统的一个能力，一切扩展都是应用」；「应用也是资产……整个系统对于每个人都可以个性化的，
而且应用可以分享给其他人」；「应用商店要做」；应用把自己的工具给 Agent 调用「这次做，用工具后端」。

对话中确认的决策：

| # | 决策 |
|---|---|
| D1 | 应用能以当前用户身份调用 Studio（不只是嵌入页面） |
| D2 | 个人安装 + 空间内分享；另有平台级应用商店 |
| D3 | v1 能力：调用 Agent、应用数据存储、读写资产库、读取用户与空间信息；能力清单可扩展到以后任何资产与数据能力 |
| D4 | 应用前端是静态站点；完整后端以后再开放，manifest 预留 `backend` |
| D5 | 调用方式：先做宿主转发（postMessage），SDK 与服务端协议按「短期令牌直连」设计，以后换传输即可在 Studio 之外运行 |
| D6 | 商店只由平台管理员上架（精选），上架即快照 |
| D7 | 应用可声明工具给 Agent 调用，工具代码作为「工具后端」跑在 Workers for Platforms 上，只能被 Studio 签名调用 |

假设（用户已认可）：现有内置页面（Agents / 连接 / 资产库）不改造成应用；创建者更新应用后安装者自动用新版，新增权限需安装者确认后才生效。

不做：用户提交上架的审核队列、评分评论、付费；应用自带的对外后端（除工具后端外）；在 Studio 之外运行应用。

## 1. 分阶段实施

三个阶段各自一份实施计划、各自可合并可测试：

1. **应用核心**（§2–§6）：数据模型、运行时与 SDK、能力清单、内置技能 `app-creator`、菜单与「探索应用」（空间内）。
2. **应用商店**（§7）：平台管理员、上架快照、跨空间安装。
3. **应用工具后端**（§8）：manifest 声明工具、发布带 `tools.js` 的用户 Worker、Agent 调用、出网管控。

## 2. 数据模型

### 2.1 应用资产（现有 `artifact` / `format: "app"` 的扩展）

在 `AppAssetData`（server/studio/cloudflare-publish.ts）上新增：

- `manifest: AppManifest`（§2.4），必填。没有 `studio-app.json` 的站点发布时生成 `{ name, permissions: [], agents: {}, tools: [] }`（纯展示应用）。
- `ownerId: string`：创建者（发布时的 `ctx.userId`），必填。
- `visibility: "private" | "workspace"`：默认 `private`。（商店不是第三档，商店是快照，见 §7。）
- `version: number`：每次重新发布 +1（首发 1）。

可见性规则（服务端过滤，所有列表与读取接口一致）：`format: "app"` 的资产只对 `ownerId === 当前用户` 或 `visibility === "workspace"` 可见；
其他资产维持现状。

### 2.2 新表 `app_installs`

| 列 | 说明 |
|---|---|
| id | 主键 |
| workspaceId | 安装所在空间 |
| userId | 安装者 |
| appRef | `res:<资产 id>`（空间内应用）或 `store:<listing id>`（商店应用） |
| pinned / position | 是否固定到菜单、菜单顺序 |
| grantedScopes | 已授权的权限（JSON 数组） |
| grantedVersion | 授权时的应用版本 |
| agentBindings | 插槽 → Agent id（JSON） |
| toolAgents | 启用了本应用工具的 Agent 列表（§8，阶段 3 起用） |
| createdAt / updatedAt | |

唯一约束 `(workspaceId, userId, appRef)`。创建者发布应用时自动为自己安装并固定，授权 = manifest 全部权限，插槽绑定到创建时指定的 Agent。

### 2.3 新表 `app_data`

| 列 | 说明 |
|---|---|
| appRef | 同上 |
| workspaceId | 安装所在空间 |
| userId | `data.user` 为用户 id；`data.shared` 为空串 |
| key | ≤ 200 字符 |
| value | JSON 文本，单值 ≤ 256 KB |
| updatedAt | |

主键 `(appRef, workspaceId, userId, key)`。每个 `(appRef, workspaceId)` 总量上限 `APP_DATA_MAX_BYTES`（默认 20 MB）。应用作者看不到安装方的数据。

### 2.4 AppManifest（项目根目录 `studio-app.json`）

```json
{
  "manifestVersion": 1,
  "name": "周报助手",
  "description": "一句话简介",
  "icon": "icon.svg",
  "entry": "/",
  "agents": { "writer": { "description": "负责写周报的 Agent" } },
  "permissions": ["agents.chat:writer", "data.user", "data.shared", "assets.read", "assets.write", "user.read"],
  "tools": [],
  "network": [],
  "backend": null
}
```

- `permissions` 只能取能力清单（§4.2）里注册过的权限名；`agents.chat:<插槽>` 的插槽必须在 `agents` 里声明。
- `tools`、`network` 在阶段 3 生效（§8）；`backend` 预留，非 null 时发布报错「暂不支持」。
- 服务端用 zod 校验，未知字段拒绝，非法 manifest 发布失败并给出原因。

### 2.5 生命周期

- **更新**：同名重新发布 → `version + 1`，Cloudflare 脚本原地更新；安装者自动用新版。新版 `permissions` 比 `grantedScopes` 多出的部分在安装者下次打开时请求确认，确认前这些权限的调用被拒（原有权限照常）。插槽新增同理。
- **取消分享**（`workspace → private`）：非作者的安装者打开时显示「应用已不再分享」，安装记录与数据保留，重新分享即恢复。
- **删除**：先按现有逻辑下线（墓碑），再删安装记录与 `app_data`。

## 3. 运行时：应用页与 AppFrame

- 路由 `/apps/:ref`（`ref` 为 `res:…` 或 `store:…`）：左侧 Studio 菜单，右侧顶部窄应用栏 + 整块 `AppFrame`。
- 应用栏：图标、名称、版本、固定开关、分享（作者）、权限管理（查看 / 撤销）、进行中的审批（§4.4）。
- `AppFrame`：`<iframe sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-same-origin">`，src 为应用发布地址（不同源，
  `allow-same-origin` 只让应用访问它自己的源，碰不到 Studio）。设计规范规则 5 为 `AppFrame` 加明确例外（与 AssetFrame 并列），PreviewFrame 的可信主机名单照旧。
- 首次打开 / 有待确认的新权限 / 插槽未绑定 → 先显示授权页，确认后才加载 AppFrame。
- 失效状态（已下线、取消分享、商店下架）显示说明与返回入口，不加载 AppFrame。

## 4. 能力调用

### 4.1 SDK 与传输

- `studio-sdk.js`：零依赖手写 ESM，就放在技能模板里（`server/studio/builtin-skills/app-creator/templates/vite-ts/src/`），随应用打包；类型在同目录 `studio-sdk.d.ts`。
- 接口：`studio.ready()`、`studio.user.get()`、`studio.agents.chat(slot, input, { onDelta, signal })`、`studio.data.user|shared.get/set/list/delete`、
  `studio.assets.list/read/save`，以及通用的 `studio.invoke(capability, args)`。
- 传输抽象 `Transport { start(onMessage); send(msg); stop() }`（消息级）。v1 实现 `postMessageTransport`；工具后端的包装器用令牌直连（同一套能力名与参数）。
- 握手：SDK 发 `{type:"studio:hello", protocol:1}`；宿主回 `{type:"studio:welcome", protocol:1, appRef, version}`。协议不兼容时 SDK 抛出明确错误。
- 每条请求带 `id`；响应 `{id, ok, value|error}`；流式片段 `{id, chunk}`；结束 `{id, done}`。

### 4.2 宿主校验与服务端能力清单

宿主（Studio 页面）只处理同时满足以下条件的消息：`event.source === 当前 AppFrame.contentWindow`，且 `event.origin === 应用发布地址的 origin`。
通过后调用 `POST /api/apps/:ref/invoke { capability, args }`（流式能力用 SSE 响应）。

服务端 `server/studio/apps/capabilities.ts`：每项能力 `{ name, scope(args) → 权限名, schema, handler(ctx, app, args, emit) }`，统一注册。每次调用：

1. 解析 `appRef`，确认当前用户在当前空间已安装且应用可用（未下线 / 未取消分享 / 未下架）；
2. 检查 `scope(args)` ∈ `grantedScopes`；
3. 以当前用户的 `Context` 执行（应用权限 ⊆ 用户本人权限，如查看者不能写资产）；
4. 写审计 `app.invoke`（应用、用户、能力、成败），速率限制每应用每用户 `APP_INVOKE_PER_MINUTE`（默认 120）。

v1 能力：

| 能力 | 权限 | 说明 |
|---|---|---|
| `user.get` | `user.read` | 当前用户姓名、空间名、角色 |
| `agents.chat` | `agents.chat:<插槽>` | 按插槽绑定的 Agent 新建会话（标记 `source: app:<ref>`）并运行，流式返回文本增量、工具开始 / 结束、等待审批、最终结果；可传 `sessionId` 续聊（只能续本应用为本用户建的会话） |
| `data.get/set/list/delete` | `data.user` / `data.shared` | 键值存储（§2.3） |
| `assets.list/read` | `assets.read` | 列出与读取当前空间资产（受 §2.1 可见性约束；文件按 base64，单次 ≤ 10 MB） |
| `assets.save` | `assets.write` | 把 HTML / 文件存成新资产 |

### 4.3 短期令牌（预留，阶段 3 起被工具后端使用）

`issueAppToken(ctx, appRef, scopes, ttl)` → 不透明令牌（库里存哈希），绑定 `(workspaceId, userId, appRef, scopes, expiresAt)`。
`/api/apps/:ref/invoke` 同时接受「登录态（宿主转发）」与「`Authorization: Bearer app_…`（令牌）」，两条路径走同一套检查。

### 4.4 审批

应用触发的 Agent 运行遇到需审批的工具调用时，应用只收到 `{kind:"approval_pending"}`；确认由宿主在应用栏里弹出（复用现有 ApprovalBanner / 审批接口），
用户亲自点。应用没有批准接口。

## 5. 创建流程（内置技能 `app-creator`）

- 位置与机制同现有内置 skill-creator；仅当工作空间沙箱与应用发布都可用时提供给 Agent。
- 技能包：`SKILL.md`（设计原则、SDK 用法、manifest 规范、权限最小化、什么时候用插槽、发布前用 `preview_app` 自查）、
  `templates/vite-ts/`（已接好 `studio-sdk.js`、`studio-app.json`、相对 base）、`studio-sdk.js`。
- `publish_app` 扩展：
  - 读取项目里的 `studio-app.json`（发布目录或其上级项目目录），校验后写入 `manifest`；没有 manifest 时按纯展示应用发布；
  - 参数新增 `agents?: Record<插槽, agentId>`：创建者自己那份的插槽绑定（缺省时，插槽绑定到当前运行的 Agent）；
  - 记录 `ownerId`、`version`，为创建者自动安装并固定；
  - 返回值新增 `appUrl: "/apps/res:<id>"`；会话里的应用卡片「打开」跳 `/apps/:ref`。
- 资产库里没有 manifest 的 HTML 资产「发布为应用」→ 纯展示应用（无权限），同样可安装 / 固定。

## 6. 界面

- **侧边栏**：Agents / 连接 / 资产库之下新增「应用」分组：已固定的应用（图标 + 名称，可拖动排序，⋯ 取消固定）+「探索应用」。收起时只显示图标。
  固定列表随 bootstrap 下发（`apps.pinned`），避免首屏额外请求。
- **探索应用 `/apps`**：页签「推荐」（阶段 1 = 本空间分享；阶段 2 起分「商店」「本空间分享」两块）、「我的」、「已安装」。卡片：图标、名称、简介、作者、版本、安装数。
  详情：权限、插槽、来源、实时预览（AppFrame 只读预览不授予任何权限）、安装 / 打开。「我的」里每个应用可：分享 / 取消分享、继续修改（新会话，带上项目说明）、删除。
- **资产库**：应用资产主按钮「打开应用」→ `/apps/res:<id>`；嵌入代码、下线、重新发布移到详情页。

## 7. 应用商店（阶段 2）

- **平台管理员**：`.env` 的 `PLATFORM_ADMIN_USER_IDS`（逗号分隔的用户 ID，个人菜单里能看到自己的 ID；不按邮箱——Studio 不验证邮箱）。bootstrap 下发 `isPlatformAdmin`；侧边栏多「商店管理」。
- **新表 `store_listings`**：`id, sourceAppId, sourceWorkspaceId, name, manifest, version, scriptName, url, status(listed|delisted), listedBy, listedAt, updatedAt`。
- **上架 = 快照**：管理员可上架自己可见的应用。上架时把该版本的静态资源（与阶段 3 的 `tools.js`）复制发布为独立脚本 `s-<listing 短 id>`，
  商店里跑的就是这份。创建者后续更新不影响商店版本，直到管理员「更新上架版本」（生成新快照，安装者按 §2.5 的权限规则跟进）。
- **下架**：脚本改墓碑；安装者打开时显示「已下架」，数据保留。
- **跨空间安装**：任何空间的成员在「推荐 → 商店」安装到当前空间：确认权限、把插槽绑定到自己在本空间的 Agent。数据、资产、Agent 能力都只作用于安装方空间。
- 商店应用不出现在资产库（它不是安装方空间的资产）；作者所在空间的资产库照常显示原应用。

## 8. 应用工具后端（阶段 3）

### 8.1 声明

```json
"tools": [
  { "name": "create_weekly_report", "description": "生成并保存一份周报", "parameters": { "type": "object", "properties": { "week": { "type": "string" } }, "required": ["week"] }, "effect": "write" }
],
"network": ["api.example.com"]
```

- `effect: "read" | "write"`；`write` 一律需审批，`read` 免审批（manifest 只能更严格：可写 `"approval": true`）。
- 工具实现放在项目的 `tools.js`（ESM，`export default { async create_weekly_report(args, studio) { … } }`）。

### 8.2 发布

- 有 `tools` 时项目根目录（`studio-app.json` 旁）要有 `tools.js`：单文件 ESM，`export default { 工具名: async (args, { studio }) => 结果 }`。
  发布时它随构建产物存进 bundle（路径 `/.studio/tools.js`，不作为静态资源上传），与 Studio 提供的包装器 `worker.js` 作为同一脚本的两个模块上传。
- 包装器：`/__studio/tools/<name>` 走工具（只认分发 Worker 打上的 `x-studio-verified` 标记），其余请求交给静态资源（`env.ASSETS`）。

### 8.3 调用（2026-10-06 实测后的设计）

1. Agent 运行编译工具时，按「本次运行的用户」在本空间的安装记录挑出：已安装、可用、该 Agent 在 `toolAgents` 里的应用工具；
   包装成普通 harness 工具（名称 `app_<应用短名>_<4 位哈希>__<工具名>`，审批按 §8.1），与 MCP / 自定义工具同等审计、脱敏。API Key 触发的运行不带应用工具。
2. 执行时 Studio 为这次调用签发应用令牌（`app_…`，库里只存哈希；scope = 应用已生效的权限，TTL = 工具超时 + 30 s），
   POST `<应用地址>__studio/tools/<name>`，体 `{args, studio: {url, token, ref}}`；头 `x-studio-allow`（出网白名单 = manifest.network + Studio 公网主机）与
   `x-studio-sig: t=<毫秒>,v=<HMAC-SHA256(STUDIO_DISPATCH_SECRET, t.脚本名.白名单.sha256(body))>`。
3. 分发 Worker 校验签名与 5 分钟时间窗：通过 → 打上 `x-studio-verified`、把白名单作为 outbound 参数传给 outbound Worker；`/__studio/` 下签名不对 → 403；
   其他请求（浏览器访问）白名单为空、并剥掉 `x-studio-verified`。**不再给每个应用发签名密钥**：用户 Worker 只能经分发 Worker 访问到，统一在分发 Worker 验签更简单。
4. 工具函数拿到的 `studio` 用令牌直连 `<STUDIO_PUBLIC_URL>/api/apps/:ref/invoke`——与前端 SDK 同一份能力清单与检查。Studio 没配 `STUDIO_PUBLIC_URL` 时 `studio` 为 null（工具不能回调）。
5. 超时 `APP_TOOL_TIMEOUT_MS`（默认 30 s），结果 ≤ 256 KB，超出截断并说明。

### 8.4 出网管控（2026-10-06 已在真实账号验证）

分发 Worker 的 dispatch namespace 绑定配置 outbound Worker（`pi-studio-outbound`，参数 `allow`）；每次调用 `env.DISPATCHER.get(name, {}, { outbound: { allow } })`。
outbound Worker 只放行 `allow` 里的主机（精确匹配主机名），其余 403。

### 8.5 启用

应用页的「权限」对话框里有「给 Agent 用的工具」：列出这个应用的工具，勾选哪些 Agent 可以用（写进当前用户这条安装记录的 `toolAgents`）。
（原设计放在 Agent 编辑页；安装是按人的，放在应用这边更直接——2026-10-06 实施时调整。）

## 8.6 实施中补充的约束（2026-10-07）

- 脚本名带作者：`a-<空间哈希>-<作者哈希>-<应用名>`，同空间不同人同名应用各自独立。
- 应用令牌：只能调 `POST /api/apps/:ref/invoke`；不能调 `agents.chat`（防止 Agent 与工具互相递归）；只读工具（effect:"read"）的令牌只读；调用结束即作废。
- 工具指纹：安装者确认时记下「工具 + 出网主机」指纹，新版本一变，应用工具先暂停，等安装者在授权页重新确认。
- 应用与商店接口只接受登录用户，不接受 API Key。
- 平台管理员按用户 ID（`PLATFORM_ADMIN_USER_IDS`）。

## 9. 安全

- 应用在不同源 + iframe 沙箱里；消息双重校验（source 与 origin）。
- 所有能力经服务端检查（已安装 + 已授权 + 用户本人有权限）；速率与容量上限；审计。
- 审批只在 Studio 里由用户确认。
- 应用令牌与工具签名密钥只存哈希 / 密文，并加入展示路径脱敏。
- 工具后端只接受 Studio 签名调用；出网白名单。

## 10. 测试

- 单元：manifest 校验、能力清单权限判定、可见性过滤、插槽解析、签名与令牌。
- 集成（tests/integration 风格）：发布 → 自动安装 → 授权 → invoke 各能力；分享 / 取消分享；更新后新增权限需确认；商店上架快照与跨空间安装隔离；工具调用经包装器（用 fake-cloudflare 扩展执行包装器）。
- 浏览器（真实 Chrome，沿用 tests/artifact-sandbox.test.ts）：SDK 握手、伪造 origin / 伪造 source 的消息被拒、流式 `agents.chat`。
- 真实 Cloudflare：Agent 用 `app-creator` 做出一个调用插槽 Agent 并读写数据的应用 → 发布 → 固定 → 另一账号安装使用；阶段 2 上架后跨空间安装；阶段 3 工具被 Agent 调用、出网白名单生效。
