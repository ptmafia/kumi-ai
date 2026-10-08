# 应用（Apps as Extensions）

设计：`docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md`。

## 模型

- 应用是资产：`artifact` / `format: "app"`，带 `manifest`（studio-app.json）、`ownerId`、`visibility`（`private` 默认 / `workspace` 分享到空间）、`version`、`iconData`（发布时内联的图标）。
- 应用标识 `appRef`：`res:<资产 id>`。
- 每个人在每个空间里各自安装（`app_installs`）：固定到菜单与顺序、已授权的权限、Agent 插槽绑定。
- 应用数据是资产：每个应用在每个空间按需建数据表（`asset_tables`，个人表归使用者所有、默认私有；共享表默认成员可编辑），行存在 `table_rows`。数据表出现在资产库里，可以查看行、分享、删除。单值 ≤ 256 KB，一个应用在一个空间的总量 `APP_DATA_MAX_BYTES`（默认 20 MB）。
- 只有作者能修改、下线、删除、改分享；删除时清掉所有人的安装与数据。

## 创建

内置技能 `app-creator`（`server/engine/builtin-skills/app-creator/`）：Agent 有沙箱工具、平台与空间都开了应用发布时自动提供。
模板 `templates/vite-ts/` 带 `studio-sdk.js`、`studio-app.json`、相对路径构建。`publish_app` 读取项目里的 `studio-app.json`（发布目录或上两级），
发布后为作者自动安装并固定，作者的插槽默认绑定当前 Agent。资产库里的 HTML 资产「发布为应用」成为没有权限的纯展示应用。

## 运行与能力

- 应用页 `#/apps/res:<id>`：授权页（权限说明、插槽绑定）→ 应用栏 + `AppFrame`（`src/components/AppFrame.tsx`，固定 sandbox，只接受 https）。
- SDK ↔ 宿主桥（`src/features/apps/bridge.ts`）：只处理来自当前 AppFrame 且 origin 等于应用发布地址的消息；握手后转发到 `POST /api/apps/:ref/invoke`。
- 能力清单（`server/engine/apps/capabilities.ts`）：

| 能力 | 权限 |
|---|---|
| `user.get` | `user.read` |
| `data.get/set/list/delete`（scope user / shared） | `data.user` / `data.shared`（共享数据写入需编辑权限） |
| `assets.list/read/save` | `assets.read` / `assets.write` |
| `agents.chat`（流式，SSE） | `agents.chat:<插槽>` |

每次调用：应用可用 → 已安装 → 权限已授权（授权 ∩ 当前 manifest）→ 速率（`APP_INVOKE_PER_MINUTE`，默认 120/分钟/应用/用户）→ 以当前用户身份执行 → 审计 `app.invoke`。
新版本多申请的权限在用户确认前不生效。Agent 运行中需要审批的操作由用户在应用栏里批准，应用只收到 `approval_pending`。

## 应用商店

- 平台管理员：`.env` 的 `PLATFORM_ADMIN_USER_IDS`（逗号分隔的用户 ID，个人菜单里能看到自己的 ID；不按邮箱——Studio 不验证邮箱）。侧边栏多「商店管理」（`#/store`）；应用页 ⋯ 菜单里「上架到应用商店」。
- 上架 = 快照：每次发布都把构建产物存成 zip（`bundleSha`）；上架时从源应用当前版本重新发布成独立脚本 `s-<12 位 hex>`，快照 zip 另存在
  `DATA_DIR/artifacts/__store__/`。作者之后的更新不影响商店，直到管理员「更新上架版本」。下架 = 商店脚本换墓碑；重新上架从快照恢复。源应用删除后商店版本照常。
- 商店应用的 `appRef` 是 `store:<上架 id>`。任何空间的成员都能在「探索应用 → 推荐 → 应用商店」安装到当前空间；数据（数据表按安装空间）、资产、Agent 能力都只作用于安装方空间。
- 接口：`GET /api/store/listings`（普通用户只看上架中的）、`POST /api/store/listings {ref}`、`POST /api/store/listings/:id/update|delist|relist`。

## 应用工具（给 Agent 用）

- manifest 声明 `tools`（名称、说明、JSON Schema 参数、`effect: read | write`、可选 `approval`）与 `network`（工具代码的出网白名单，精确主机名）；
  实现写在 `studio-app.json` 旁的 `tools.js`（单文件 ESM）。发布时进构建产物（`/.studio/tools.js`，不对外暴露），与 Studio 的包装器
  （`server/engine/apps/tool-wrapper.ts`）作为同一个 Workers for Platforms 脚本的两个模块上传；商店快照同样带上。
- 用户在应用页「权限 → 给 Agent 用的工具」里勾选 Agent（`app_installs.toolAgents`，按人）。Agent 运行时按「本次运行的用户」的安装编译成 harness 工具
  `app_<应用名>_<哈希>__<工具名>`；写入类一律审批；API Key 触发的运行不带应用工具。
- 调用链：Studio 签名（`CF_DISPATCH_SECRET`，HMAC 覆盖时间戳、脚本名、白名单、正文哈希，5 分钟时间窗）→ 分发 Worker 验签、按次把白名单交给 outbound Worker
  （`pi-studio-dispatch-outbound`）→ 包装器只认验签后的调用 → `tools.js`。工具拿到的 `studio` 用应用令牌（`app_…`，只能调本应用的 invoke，
  权限 = 应用已生效的权限，TTL = 超时 + 30 秒）回调 `STUDIO_PUBLIC_URL`；没配公网地址时 `studio` 为 null。
- 已在真实账号验证：工具回调本地 Studio（cloudflared 隧道）存取数据成功；白名单内主机 200、白名单外 403；伪造的直接调用 403。

## 已知限制

- 应用工具回调 Studio 需要 Studio 有公网地址（`STUDIO_PUBLIC_URL`）；本地开发设 `STUDIO_PUBLIC_TUNNEL=cloudflared`，启动时自动开 cloudflared 临时隧道（地址每次启动不同，需要安装 cloudflared）。
- 发布用路径形式（`https://<分发 Worker>/<应用>/`）时，所有应用共用同一个来源：宿主桥按源区分不了同一部署里的不同应用，应用之间也能读到彼此的
  localStorage（「设置 → 应用发布」里会提示）。生产环境切到子域名形式，每个应用一个来源：

  ```bash
  CF_ACCOUNT_ID=… CF_API_TOKEN=… CF_DISPATCH_SECRET=<.env 里的同一个> \
    node scripts/cloudflare-publish-setup.mjs --apps-domain apps.example.com --zone example.com
  # 然后把打印出的 CF_PUBLISH_URL_TEMPLATE=https://{name}.apps.example.com/ 写进 .env 并重启；已发布的应用重新发布一次即换到新地址
  ```

  脚本会建 `*.apps.example.com` 的代理 DNS 与路由（已存在就跳过）。证书：Universal SSL 只覆盖 `*.example.com` 一级，
  比 zone 深一级以上需要 Advanced Certificate Manager；也可以单独准备一个域名直接做 apps-domain。Cloudflare 沙箱的预览同理
  （桥接 Worker 的 `PREVIEW_HOSTNAME` + `CF_SANDBOX_PREVIEW_DOMAIN`）。

## 运维要点

- 环境变量：`CF_DISPATCH_SECRET`（必填，工具验签）、`STUDIO_PUBLIC_URL`（工具回调）、`PLATFORM_ADMIN_USER_IDS`、`APP_INVOKE_PER_MINUTE`、
  `APP_DATA_MAX_BYTES`、`APP_TOOL_TIMEOUT_MS`、`SSE_HEARTBEAT_MS`（默认 15 秒）。改分发 Worker 的验签密钥时 Studio 与分发 Worker 要同时换。
- 速率限制按实例计数（与 API Key 的限流一致）；多实例部署时总上限约为「实例数 × APP_INVOKE_PER_MINUTE」。
- 审计：有副作用的能力调用与被拒的调用写 `app.invoke`；上架 / 下架写 `store.*`；分享写 `app.share`。
- 应用与商店接口只接受登录用户（不接受 API Key）；应用工具的令牌只能调 invoke，不能调 `agents.chat`，只读工具的令牌只读，调用结束即作废。
- 会话在空间内可见：私有应用的公开地址会出现在发布它的那次会话里（地址本身是公开的 Cloudflare 地址，不含凭据）。需要更强隔离时用子域名形式并配合 Cloudflare Access。
- 应用由「作者 + 规范化的应用名」识别：同名重新发布更新原应用、沿用原脚本名；同一作者并发发布同名应用会排队。
- outbound Worker 启用后，用户 Worker 不能用 `connect()` 开 TCP（Cloudflare 文档），出网只能经白名单。
