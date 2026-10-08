# 应用（Apps as Extensions）

设计：`docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md`。

## 模型

- 应用是资产：`artifact` / `format: "app"`，带 `manifest`（kumi-app.json）、`ownerId`、`visibility`（`private` 默认 / `workspace` 分享到工作空间）、`version`、`iconData`（发布时内联的图标）。
- 应用标识 `appRef`：`res:<资产 id>`（商店应用是 `store:<上架 id>`）。
- 显示名与地址分开：显示名就是资产名（发布时起的标题，之后可以改名），界面上处处显示它；`manifest.name` 只是项目里的技术名。访问地址里的标识（`address`，`^[a-z0-9][a-z0-9-]{1,39}$`）只有能编辑的人看得到，用 `POST /api/apps/:ref/address` 改：重新发布到新脚本，旧地址失效，名称、版本、分享、安装都不变。
- 每个人在每个工作空间里各自安装（`app_installs`）：固定到侧边栏与顺序（固定的超过 5 个时其余收进「更多」）、已授权的权限、Agent 插槽绑定。分享应用给工作空间时可以通知成员。
- 应用数据是资产：每个应用在每个工作空间按需建数据表（`asset_tables`，个人表归使用者所有、默认私有；共享表默认成员可编辑），行存在 `table_rows`。数据表出现在资产库里，可以查看行、分享、删除。单值 ≤ 256 KB，一个应用在一个工作空间的总量 `APP_DATA_MAX_BYTES`（默认 20 MB）。
- 只有作者能修改、下线、删除、改分享；删除时清掉所有人的安装与数据。

## 创建

入口是「探索应用」里的「创建应用」：描述想要什么、从团队模板开始，或接着改已有的应用（`POST /api/apps/create`），都会打开应用构建助手的会话。前置条件（`GET /api/apps/create/readiness`）：编辑者以上、平台配置了应用发布且工作空间已开启、有执行服务（平台托管的执行环境配了就满足）；不满足时编辑者可以「通知所有者」。

内置技能 `app-creator`（`server/engine/builtin-skills/app-creator/`）：Agent 有沙箱工具、平台与工作空间都开了应用发布时自动提供。
模板 `templates/vite-ts/` 带 `kumi-sdk.js`（及类型 `kumi-sdk.d.ts`）、`kumi-app.json`、相对路径构建。`publish_app` 读取项目里的 `kumi-app.json`（发布目录或上两级），
发布后为作者自动安装并固定，作者的插槽默认绑定当前 Agent。资产库里的 HTML 资产「发布为应用」成为没有权限的纯展示应用。

## 运行与能力

- 应用页 `#/apps/res:<id>`：授权页（权限说明、插槽绑定）→ 应用栏 + `AppFrame`（`src/components/AppFrame.tsx`，固定 sandbox，只接受 https）。
- 应用打不开时显示 Kumi 自己的状态页，可以重试或在新窗口打开。
- SDK：ESM 模块 `kumi-sdk.js`，`import { kumi, KumiError } from "./kumi-sdk.js"`。`kumi` 只在 iframe 里（被 Kumi 嵌入时）存在，否则是 `undefined`。方法：`ready()`、`user.get()`、`data.user.*` / `data.shared.*`（get / set / list / delete）、`assets.list / read / save`、`agents.chat(slot, input, { sessionId?, onDelta?, onEvent?, signal? })`、`integrations.call(integration, action, input)`、底层的 `invoke(capability, args)`；失败抛 `KumiError { status, message, code? }`。
- SDK ↔ 宿主桥（`src/features/apps/bridge.ts`）：postMessage 握手 `kumi:hello` / `kumi:welcome` 后锁定来源，之后用 `kumi:request` / `kumi:chunk` / `kumi:response` / `kumi:cancel`。只处理来自当前 AppFrame 且 origin 等于应用发布地址的消息，转发到 `POST /api/apps/:ref/invoke`。
- 能力清单（`server/engine/apps/capabilities.ts`）：

| 能力 | 权限 |
|---|---|
| `user.get` | `user.read` |
| `data.get/set/list/delete`（scope user / shared） | `data.user` / `data.shared`（共享数据写入需编辑权限） |
| `assets.list/read/save` | `assets.read` / `assets.write` |
| `agents.chat`（流式，SSE） | `agents.chat:<插槽>` |
| `integrations.call` | `integrations.call:<集成标识>` |

每次调用：应用可用 → 已安装 → 权限已授权（授权 ∩ 当前 manifest）→ 速率（`APP_INVOKE_PER_MINUTE`，默认 120/分钟/应用/用户）→ 以当前用户身份执行 → 审计 `app.invoke`。
新版本多申请的权限在用户确认前不生效。Agent 运行中需要确认的操作由用户在应用栏里确认，应用只收到 `approval_pending`。

`integrations.call`（`{ integration, action, input? }`）按集成标识（slug）在用户看得到的系统集成里找，必须是已发布的（草稿返回 409），以当前用户的凭据调用，返回 `{ ok, status, data, truncated }`；用户还没连接时 `KumiError.code` 为 `integration_not_connected`。写操作要成员以上、只读工具令牌不能调，记审计 `integration.call`。授权按标识记录：删掉集成后用同一个标识新建的集成会继承应用已有的授权。

## 应用商店

- 平台管理员：环境变量 `PLATFORM_ADMIN_USER_IDS`（逗号分隔的用户 ID，在「账号菜单 → 账号设置」里能看到并复制自己的 ID；不按邮箱——Kumi 不验证邮箱；API Key 永远不是平台管理员）。入口是「账号菜单 → 平台管理」（`#/store`）：不管在工作空间里是什么角色，平台管理员的账号菜单里都有「平台管理」；应用页 ⋯ 菜单里「上架到应用商店」。
- 上架 = 快照：每次发布都把构建产物存成 zip（`bundleSha`）；上架时从源应用当前版本重新发布成独立脚本 `s-<12 位 hex>`，快照 zip 另存在
  `DATA_DIR/artifacts/__store__/`。作者之后的更新不影响商店，直到管理员「更新上架版本」。下架 = 商店脚本换墓碑；重新上架从快照恢复。源应用删除后商店版本照常。
- 商店应用的 `appRef` 是 `store:<上架 id>`。任何工作空间的成员都能在「探索应用」里安装到当前工作空间（安装前可以预览，安装时可以选择不固定到侧边栏）；数据（数据表按安装工作空间）、资产、Agent 能力都只作用于安装方工作空间。
- 接口：`GET /api/store/listings`（普通用户只看上架中的）、`POST /api/store/listings {ref}`、`POST /api/store/listings/:id/update|delist|relist`。

## 应用工具（给 Agent 用）

- manifest 声明 `tools`（名称、说明、JSON Schema 参数、`effect: read | write`、可选 `approval`）与 `network`（工具代码的出网白名单，精确主机名）；
  实现写在 `kumi-app.json` 旁的 `tools.js`（单文件 ESM）。发布时进构建产物（`/.kumi/tools.js`，不对外暴露），与 Kumi 的包装器
  （`server/engine/apps/tool-wrapper.ts`）作为同一个 Workers for Platforms 脚本的两个模块上传；商店快照同样带上。
- 用户在应用页「权限 → 给 Agent 用的工具」里勾选 Agent（`app_installs.toolAgents`，按人）。Agent 运行时按「本次运行的用户」的安装编译成 harness 工具
  `app_<应用名>_<哈希>__<工具名>`；写入类一律审批；API Key 触发的运行不带应用工具。
- 调用链：Kumi 签名（`CF_DISPATCH_SECRET`，HMAC 覆盖时间戳、脚本名、白名单、正文哈希，5 分钟时间窗）→ 分发 Worker 验签、按次把白名单交给 outbound Worker
  （`kumi-dispatch-outbound`）→ 包装器只认验签后的调用 → `tools.js`。工具拿到的 `kumi` 用应用令牌（`app_…`，只能调本应用的 invoke，
  权限 = 应用已生效的权限，TTL = 超时 + 30 秒）回调 `KUMI_PUBLIC_URL`；没配公网地址时 `kumi` 为 null。
- 已在真实账号验证：工具回调本地 Kumi（cloudflared 隧道）存取数据成功；白名单内主机 200、白名单外 403；伪造的直接调用 403。

## 已知限制

- 应用工具回调 Kumi 需要 Kumi 有公网地址（`KUMI_PUBLIC_URL`）；本地开发设 `KUMI_PUBLIC_TUNNEL=cloudflared`，启动时自动开 cloudflared 临时隧道（地址每次启动不同，需要安装 cloudflared）。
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
  `APP_DATA_MAX_BYTES`、`APP_TOOL_TIMEOUT_MS`、`SSE_HEARTBEAT_MS`（默认 15 秒）。改分发 Worker 的验签密钥时 Kumi 与分发 Worker 要同时换。
- 速率限制按实例计数（与 API Key 的限流一致）；多实例部署时总上限约为「实例数 × APP_INVOKE_PER_MINUTE」。
- 审计：有副作用的能力调用与被拒的调用写 `app.invoke`；上架 / 下架写 `store.*`；分享写 `app.share`。
- 应用与商店接口只接受登录用户（不接受 API Key）；应用工具的令牌只能调 invoke，不能调 `agents.chat`，只读工具的令牌只读，调用结束即作废。
- 私有应用的公开地址会出现在发布它的那次会话里，会话分享给别人时对方也看得到（地址本身是公开的 Cloudflare 地址，不含凭据）。需要更强隔离时用子域名形式并配合 Cloudflare Access。
- 应用由「作者 + 规范化的应用名」识别：同名重新发布更新原应用、沿用原脚本名；同一作者并发发布同名应用会排队。
- outbound Worker 启用后，用户 Worker 不能用 `connect()` 开 TCP（Cloudflare 文档），出网只能经白名单。
