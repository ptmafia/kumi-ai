# 应用（Apps as Extensions）

设计：`docs/superpowers/specs/2026-10-06-apps-as-extensions-design.md`。

## 模型

- 应用是资产：`artifact` / `format: "app"`，带 `manifest`（studio-app.json）、`ownerId`、`visibility`（`private` 默认 / `workspace` 分享到空间）、`version`、`iconData`（发布时内联的图标）。
- 应用标识 `appRef`：`res:<资产 id>`。
- 每个人在每个空间里各自安装（`app_installs`）：固定到菜单与顺序、已授权的权限、Agent 插槽绑定。
- 应用数据（`app_data`）按 (应用, 安装空间, 用户) 隔离；`userId` 为空串是空间共享数据。单值 ≤ 256 KB，总量 `APP_DATA_MAX_BYTES`（默认 20 MB）。
- 只有作者能修改、下线、删除、改分享；删除时清掉所有人的安装与数据。

## 创建

内置技能 `app-creator`（`server/studio/builtin-skills/app-creator/`）：Agent 有沙箱工具、平台与空间都开了应用发布时自动提供。
模板 `templates/vite-ts/` 带 `studio-sdk.js`、`studio-app.json`、相对路径构建。`publish_app` 读取项目里的 `studio-app.json`（发布目录或上两级），
发布后为作者自动安装并固定，作者的插槽默认绑定当前 Agent。资产库里的 HTML 资产「发布为应用」成为没有权限的纯展示应用。

## 运行与能力

- 应用页 `#/apps/res:<id>`：授权页（权限说明、插槽绑定）→ 应用栏 + `AppFrame`（`src/components/AppFrame.tsx`，固定 sandbox，只接受 https）。
- SDK ↔ 宿主桥（`src/features/apps/bridge.ts`）：只处理来自当前 AppFrame 且 origin 等于应用发布地址的消息；握手后转发到 `POST /api/apps/:ref/invoke`。
- 能力清单（`server/studio/apps/capabilities.ts`）：

| 能力 | 权限 |
|---|---|
| `user.get` | `user.read` |
| `data.get/set/list/delete`（scope user / shared） | `data.user` / `data.shared`（共享数据写入需编辑权限） |
| `assets.list/read/save` | `assets.read` / `assets.write` |
| `agents.chat`（流式，SSE） | `agents.chat:<插槽>` |

每次调用：应用可用 → 已安装 → 权限已授权（授权 ∩ 当前 manifest）→ 速率（`APP_INVOKE_PER_MINUTE`，默认 120/分钟/应用/用户）→ 以当前用户身份执行 → 审计 `app.invoke`。
新版本多申请的权限在用户确认前不生效。Agent 运行中需要审批的操作由用户在应用栏里批准，应用只收到 `approval_pending`。

## 已知限制

- 发布用路径形式（`https://<分发 Worker>/<应用>/`）时，所有应用共用同一个源：宿主桥按源区分不了同一部署里的不同应用，应用之间也能读到彼此的 localStorage。
  生产环境用子域名形式（`CF_PUBLISH_URL_TEMPLATE=https://{name}.apps.example.com/`，需要通配 DNS 与路由，见 `sandbox/cloudflare-dispatch/README.md`），每个应用一个源。
