# 资产模型重构：一切皆资产（2026-10-07）

## 1. 目标（用户原话要点）

- 任何类型都可以被资产化；资产化后都能做**权限与分享**；权限只需要控制 asset。
- 每种类型：一张 `assets` 主表 + 具体的 detail 表，通过 `locatorId` 关联明细；列表需要的通用信息冗余在 `assets`。
- 常见资产：文件、目录（可嵌套）、应用、skill、agent、agent message、table（应用的持久化存储 = 一张表）……
- 不考虑历史兼容（未上线、无真实用户），按生产最佳实践重构；中间不需要确认。

## 2. 数据模型

### 2.1 `assets`（主表，所有类型共用）

| 列 | 说明 |
|---|---|
| `id` PK | 沿用 `<kind 前缀>_<uuid>` 格式（**工具名 `tool_<id 后 12 位>`、`mcp_<id 后 8 位>_…` 依赖它**，自动批准名单里存的就是这些名字） |
| `workspaceId` | 所属工作空间 |
| `kind` | `folder` `file` `page` `app` `skill` `agent` `tool` `mcp` `provider` `memory` `conversation` `message` `table` |
| `locatorId` | 明细行 id（folder 为空） |
| `parentId` | 所在目录（folder 资产 id），空 = 根目录；目录可嵌套，禁止成环 |
| `name` / `description` | 冗余展示 |
| `ownerId` | 所有者（创建者；系统创建的为工作空间所有者） |
| `visibility` | 对工作空间全体成员的授权：`private` / `view` / `edit` |
| `summary` | 冗余的列表展示字段（JSON，小）：如 file 的 mimeType / size、app 的 url / iconData / 状态、conversation 的最后一条预览、table 的行数 |
| `size` | 字节数（file / page / table），统计与配额用 |
| `hasSecret` | 冗余：明细里是否存了密钥 |
| `version` | 当前版本号（有版本历史的类型） |
| `createdBy` / `updatedBy` / `createdAt` / `updatedAt` | |
| `deletedAt` | 回收站（软删除）；30 天后由保留期清理彻底删除 |

索引：`(workspaceId, kind, deletedAt)`、`(workspaceId, parentId)`、`(locatorId)`、`(ownerId)`。

### 2.2 明细表（每种类型一张，主键 = `assets.locatorId`）

| kind | 明细表 | 内容 |
|---|---|---|
| agent | `asset_agents` | `config`（AgentConfig JSON） |
| skill | `asset_skills` | `description` `body` `frontmatter` `files` `version` `digest`（文件仍在 DATA_DIR/skills） |
| tool | `asset_tools` | `config`、`secret`（加密） |
| mcp | `asset_mcps` | `config`、`secret`（加密，含 OAuth 凭证） |
| provider | `asset_providers` | `config`、`secret`（加密） |
| memory | `asset_memories` | `content` `scope` `agentId` `enabled` `source` |
| page | `asset_pages` | `content`（HTML，≤1MB）、`agentId` `sessionId` |
| file | `asset_files` | `fileName` `mimeType` `size` `sha`（内容寻址 blob）`entries`、`agentId` `sessionId` |
| app | `asset_apps` | `nameKey`（唯一：工作空间 + 所有者 + nameKey）`scriptName` `url` `manifest` `version` `bundleSha` `iconData` `publishedAt` `unpublishedAt` `sourceAssetId` … |
| conversation | `sessions`（原表即明细） | 会话行；正文仍在 JSONL / session_commits |
| message | `asset_messages` | 保存下来的一条 Agent 消息：`content`（Markdown）`sessionId` `entryId` `agentId` |
| table | `asset_tables` | `appRef` `scope`（user / shared）`userId`；数据行在 `table_rows(tableId, key, value, size, updatedAt)` |
| folder | 无 | |

### 2.3 权限

- `asset_grants(assetId, userId, permission, grantedBy, createdAt)`：单个成员的授权，`view` / `edit` / `manage`。
- 有效权限（取最大，再按角色封顶）：
  1. 工作空间**所有者**角色：`manage` 一切资产；
  2. 资产 `ownerId`：`manage`；
  3. `visibility`（全体成员）：`view` / `edit`；
  4. 本资产及**所有上级目录**上给这个用户的授权（目录授权对其中所有内容生效）；
  5. 角色封顶：查看者（viewer）最多 `view`；API Key 按其角色封顶，限定了 Agent 的 Key 只能碰范围内的 Agent 及其会话。
- 含义：`view` 可读、可在 Agent 里引用 / 运行；`edit` 可修改内容、在目录里增删；`manage` 可分享（改授权与可见性）、移动到别处、删除。
- 默认可见性：配置类（agent、skill、tool、mcp、provider、工作空间级 memory）= `edit`，但 tool / mcp / provider 仍只有 `manage`（所有者角色或创建者）能改（含密钥）——它们的 `visibility` 为 `view`；内容类（conversation、file、page、app、message、folder、Agent 级 memory、table（个人））= `private`；应用的共享数据表 = `edit`。
- 引用：Agent 绑定的技能 / 工具 / MCP / 模型连接 / 子 Agent，在**绑定时**要求操作者对被引用资产有 `view`；运行时按 Agent 的配置加载（不再逐个校验运行者权限），这样分享出去的 Agent 能正常运行。
- 列表、bootstrap、搜索只返回有 `view` 的资产；读写接口统一在资产层检查，业务代码不再自己判断可见性。

### 2.4 版本

`asset_versions(id, assetId, version, name, snapshot, createdAt, createdBy)`：每次修改前的明细快照（最近 20 个），回滚经资产层（需要 `edit`）。

## 3. 服务端结构

- `server/assets/`：
  - `repo.ts`：资产与明细的读写（每种类型一个 codec：明细行 ↔ `data`）、冗余字段计算、版本、软删除；
  - `acl.ts`：有效权限计算（含目录链）、`requireAsset(ctx, id, level)`；
  - `api.ts`：`/api/assets` 路由。
- `server/store.ts` 的 `resource()` / `resources()` / `addResource()` / `updateResource()` / `resourceSecret()` / `rollbackResource()` / `resourceVersions()` 保留函数形状，内部改为资产层（带权限检查）。`artifact` 作为兼容的「类型族」：读写时映射到 page / file / app 三种资产，`data.format` 由类型合成，现有调用方不用改。
- 直接读 `resources` 表的地方（脱敏、主密钥核对、OAuth、应用 LIKE 查询、资产文件版本校验、技能回滚）全部改走资产层。
- 应用数据 `app_data` → `table` 资产 + `table_rows`；会话创建时同时建 conversation 资产。

## 4. API（新增）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/assets?parentId=&kind=&q=&scope=all\|mine\|shared\|trash` | 列表（只含冗余字段，不含正文） |
| GET | `/assets/:id` | 资产 + 明细 + 我的有效权限 +（manage 时）授权列表 |
| POST | `/assets/folders` | 新建目录 `{name, parentId?}` |
| PATCH | `/assets/:id` | 改名 / 描述 / 移动（`parentId`；需要本资产 manage 与目标目录 edit） |
| PUT | `/assets/:id/sharing` | `{visibility, grants:[{userId, permission}]}`（manage） |
| DELETE | `/assets/:id` | 移到回收站（manage）；`?purge=1` 彻底删除（回收站里） |
| POST | `/assets/:id/restore` | 从回收站恢复 |
| POST | `/assets/messages` | 把会话里的一条消息存成资产 `{sessionId, entryId}` |
| GET | `/assets/:id/rows` | 数据表资产的行（分页） |
| GET | `/workspace/people` | 本空间成员（id、名字、邮箱、角色），分享选人用（所有成员可读） |

原有 `/resources`、`/skills`、`/assets/:id/publish` 等照常，统一经资产层鉴权。

## 5. 前端

- **资产库**（`#/assets`）变成统一的资产浏览器：面包屑 + 目录、类型筛选（全部 / 文件 / 页面 / 应用 / 技能 / Agent / 会话 / 消息 / 数据表 / 连接）、范围（全部 / 我的 / 分享给我的 / 回收站）、新建目录、移动、重命名、分享、删除 / 恢复。点开按类型跳到各自的详情（Agent → 编辑器、会话 → 对话、应用 → 应用页、技能 → 技能抽屉、页面 / 文件 → 资产详情、数据表 → 行查看、消息 → 消息查看）。
- **分享对话框**（通用组件）：全体成员（不可见 / 可查看 / 可编辑）+ 指定成员与权限；显示继承自上级目录的授权。入口：资产库、Agent 编辑器、会话标题栏、应用页（替换原来的「分享到空间」开关）、资产详情。
- 会话消息的「存为资产」操作。

## 6. 迁移

一次性迁移（上线前，允许破坏旧表）：建新表 → 把 `resources` / `resource_versions` / `app_data` / `sessions` 逐行搬进新模型（`artifact` 按 format 拆成 page / file / app；应用的 ownerId / visibility 搬到资产；会话建 conversation 资产，所有者取最早一次运行的发起人、取不到用工作空间所有者）→ 删除 `resources`、`resource_versions`、`app_data`。三方言（sqlite / pg / mysql）都要过。

## 7. 清理

保留期任务：回收站超过 30 天的资产彻底删除；内容寻址的 blob（文件、应用包）没有任何资产 / 版本 / 商店快照引用时删除。

## 8. 不在本轮

商店上架项仍是平台级（不属于任何工作空间），不做成资产；跨工作空间分享不做。
