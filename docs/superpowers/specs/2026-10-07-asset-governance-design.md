# 资产治理：规模化列表、所有权转移、成员离职交接

用户要求（2026-10-07）：「接下来按照建议做，而且一定要生产级，这是 ToB 客户的产品，一定要保证稳定性和健壮性，同时保证架构的可扩展」。
建议的三项：资产库分页与数据库侧权限过滤；转移所有权与移出成员时交接；终审遗留的两个问题。系统未上线，不做向前兼容。

## 1. 目录闭包表（权限继承的数据基础）

现状：权限按 `parentId` 逐级向上查（每个资产最多 64 次查询），列表把整个空间的资产读进内存再算权限。几万条资产时慢，且没法分页。

新增 `asset_paths(ancestorId, assetId, depth)`：每个资产到它自己（depth 0）以及每一级上级目录各一行。
- 主键 (ancestorId, assetId)，索引 (assetId)。
- 建资产：插入自身一行 + 父目录的全部祖先行（depth + 1）。
- 移动（含「回收 / 删除目录时把无权处理的内容移回根目录」「恢复时上级已不在」）：统一走 `setParent()`，在一个事务里删掉子树与旧祖先之间的行、插入子树与新祖先的笛卡尔积。
- 彻底删除：删除这些资产的全部行。
- 迁移：按 parentId 逐层生成。

## 2. 权限计算批量化

`permissionsOf(ctx, rows)` 一次查出这些资产的全部祖先（闭包表 join assets）与当前用户在这些祖先上的授权，内存里按现有规则计算。没有逐级查询，查询次数与资产数无关（固定 2 次）。规则不变（docs/ARCHITECTURE.md「资产与权限」）。

## 3. 数据库侧过滤 + 游标分页

「看得到」翻译成 SQL（与内存规则等价，测试逐条对照）：
```
deletedAt 条件 AND workspaceId = ? AND kind IN (...) [AND parentId = ?]
AND (
  -- 工作空间所有者角色（非 API Key）：配置类，或非私有的内容
  (:isOwnerRole AND (kind IN (配置类) OR visibility <> 'private'))
  OR EXISTS (
    SELECT 1 FROM asset_paths p JOIN assets f ON f.id = p.ancestorId
    LEFT JOIN asset_grants g ON g.assetId = p.ancestorId AND g.userId = :me
    WHERE p.assetId = a.id AND (f.ownerId = :me OR g.userId IS NOT NULL
      OR (p.depth = 0 AND a.visibility IN ('view','edit'))
      OR (p.depth > 0 AND f.visibility IN ('view','edit')))
  )
)
AND（API Key 限定了 Agent 时：Agent 只看范围内的；会话只看范围内 Agent 的——join sessions.agentId）
```
- 回收站（scope=trash）只列能管理的：同样的结构，条件换成 owner / manage 授权 / 所有者角色规则，并按角色封顶（查看者、编辑者 Key 为空）。
- 搜索：名称、描述的不区分大小写包含（LOWER LIKE，转义 % 与 _）。
- 排序与游标：目录在前，其余按更新时间倒序，同时间按 id；游标是 (isFolder, updatedAt, id) 的不透明编码，翻页稳定、不重不漏。每页默认 50，最多 200。
- 返回 `{ items, ancestors, nextCursor }`；当前页的权限级别用第 2 节的批量计算。
- 新索引：assets (workspaceId, deletedAt, parentId, updatedAt)。
- 前端资产库「加载更多」（滚到底自动加载）；筛选、搜索变化时从第一页重来；请求按序号丢弃过期响应。

## 4. 所有权转移

`POST /assets/:id/transfer { toUserId, keepAccess = true, includeContents = false }`
- 谁能转：资产的所有者；工作空间所有者角色（管理操作，可转任何资产，但不因此获得查看权）。API Key 不能转。
- 转给谁：本空间的成员，角色不能是查看者；不能转给自己。
- keepAccess：原所有者保留「可编辑」授权（同主流网盘）。
- includeContents（目录）：目录下原所有者拥有的内容一起转（同一事务）。
- 应用：新所有者已有同名应用（nameKey）时 409（发布按「作者 + 名字」找已有应用，重名会冲突）；转移后由新所有者负责发布、下线。
- 审计 `asset.transfer`。

## 5. 移出成员时交接

`GET /members/:userId/handover` → 他拥有的资产数（按类型，含回收站）、API Key 数、正在运行的会话数。
`DELETE /members/:userId?transferTo=<userId>`：
- 他名下有资产时必须指定接收人（否则 409，带统计）；接收人规则同第 4 节。
- 一个事务里：全部资产转给接收人（不给离开的人保留访问）、撤销他在本空间的全部授权、吊销他在本空间创建的全部 API Key、删除成员关系；应用重名冲突时整体 409 并列出冲突，什么都不改。
- 审计 `member.remove`（带接收人与转移数量）。

## 6. API Key 跟着成员资格走（新发现的安全问题）

- 鉴权时校验 Key 的创建者仍是该空间成员，否则拒绝；Key 的有效角色 = min(Key 的角色, 成员当前角色)（被降级的成员，其 Key 同步降级）。
- 移出成员时吊销其 Key（第 5 节）。

## 7. 终审遗留

- 删除 Agent：清理开始前先把 Agent 资产标记为删除中（deletedAt），新会话无法再基于它创建；清理失败恢复标记；清理末尾再扫一次残留会话。
- 「仍被引用、无法删除」的 409 只列出调用者看得到的 Agent 名字，其余写「另外 N 个你无权查看的 Agent」。

## 8. 验收

- 三库全量测试；新增：闭包表维护（建、移动、回收移回根、恢复、彻底删除）、SQL 过滤与内存规则逐条等价（随机生成目录树与授权做对照）、分页不重不漏、转移与交接的各条规则与失败回滚、API Key 成员资格、两个遗留问题。
- 规模测试：一个空间 2 万个资产（多层目录、授权）时，资产库一页的查询次数固定、耗时在预算内（sqlite 下 < 300ms）。
- 三语言界面走查；独立终审。

## 9. 第二部分（用户 2026-10-07 追加）
原话：「可以通过链接分享，资产中也显示工具，外部服务和记忆，能分类即可，分享到空间开关合并进统一的分享对话框，智能体的记忆按用户隔离，分享给你时，需要有通知」。

### 9.1 链接分享
`asset_links(id, tokenHash, assetId, workspaceId, audience, createdBy, createdAt, expiresAt, revokedAt)`，令牌只存哈希。两种：
- **空间内链接**（audience = workspace）：持链接的本空间成员打开时获得「可查看」授权（记入分享设置，可撤销）。适用于所有类型。
- **公开链接**（audience = public）：任何人无需登录、只读打开。只用于能独立呈现的内容：页面、文件、存下来的消息。默认关闭，由工作空间所有者在设置里开启「允许公开链接」（ToB 合规要求）；关闭后已有公开链接立即失效。
- 都可以设过期时间、随时撤销；创建、撤销、公开访问都审计；公开访问按 IP 限流。
- 公开页面经沙箱 iframe 呈现（与资产预览同一套 CSP），文件按原 MIME 下载并带 `Content-Disposition: attachment`（防止同源执行）。

### 9.2 资产库显示工具、外部服务（MCP）、记忆
加入资产库的类型筛选；它们不能放进目录（与 Agent、技能一样），点开去「连接与能力」对应的页签。模型连接仍只在设置里。

### 9.3 应用的「分享到空间」并入统一分享对话框
应用页去掉单独的开关，改为打开通用分享对话框（应用的可见性 / 授权即资产的）；`PATCH /apps/:ref { visibility }` 删除。

### 9.4 Agent 记忆按用户隔离
- Agent 级记忆归「运行这次任务的用户」所有、私有；运行时检索、写入、更新、遗忘只针对这个用户在这个 Agent 上的记忆（API Key 的运行按 Key 的创建者；应用发起的按应用使用者）。
- 工作空间级记忆仍是团队共享（成员可编辑）。
- 连接页的记忆列表：工作空间级记忆 + 我自己的 Agent 级记忆；不再能看到别人的 Agent 级记忆（工作空间所有者也看不到，隐私优先）。
- 迁移：已有的 Agent 级记忆按 createdBy 归属创建者、设为私有。

### 9.5 通知
`notifications(id, workspaceId, userId, kind, actorId, assetId, data, createdAt, readAt)`。
- 产生：被授予权限（新授权或权限提升）、收到所有权转移、成员离职交接给你、通过空间内链接获得访问不通知。
- 接口：`GET /notifications?cursor=`（分页）、`GET /notifications/unread-count`、`POST /notifications/read { ids? }`（不带 ids = 全部已读）。
- 界面：侧栏「通知」入口带未读数（随 bootstrap 刷新与轮询更新），列表点开跳到资产。
- 保留期：已读 90 天、未读 180 天后清理。邮件 / Webhook 推送留作后续（需要邮件基础设施）。
