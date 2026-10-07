# 生产加固（2026-10-07）

用户要求：产品要上生产，稳定第一，服务更新时服务不断；完成全部 review 修复后支持中英日三语。
本文件汇总 6 路只读审查（稳定性/生命周期、数据层、安全、外部依赖韧性、前端健壮性、运维）的结论与处置，
是这轮工作的权威清单（SDD 账本是易失 scratch，结论落这里）。

## 部署契约（决定）

- 生产形态：PostgreSQL（或 MySQL）+ `SESSION_STORE=db` + ≥2 个实例 + 稳定 `INSTANCE_ID` + 共享 `DATA_DIR` 卷。
  sqlite / JSONL 仍是单机默认形态，但**不能零停机**（一个数据目录一个进程），文档写明。
- 滚动发布：`maxUnavailable=0, maxSurge=1`；`/api/readyz` 做就绪探针、`/api/livez` 做存活探针；
  SIGTERM 后先排空（drain）再停；`terminationGracePeriodSeconds ≥ DRAIN_TIMEOUT_MS + SHUTDOWN_GRACE_MS + 30s`。
- 迁移：只做 expand/contract（新版本的 schema 必须能被旧版本代码使用）；跨实例迁移锁；可单独 `migrate` 一步执行。
- 应用发布保持路径模式（用户 2026-10-06 决定），同源风险写进文档，不在本轮改。

## 工作分组

### A 生命周期与零停机（我）
- A1 进程级 `unhandledRejection` / `uncaughtException`：记录（带栈）→ 走同一套优雅停机 → exit(1)。
- A2 进程锁：锁内容 `{pid, host, bootId, startedAt}`；pid==自己 / 主机或启动不同 → 视为陈旧；多实例（DATABASE_URL）必须显式 INSTANCE_ID。
- A3 健康检查：`/api/livez`（事件循环活着）、`/api/readyz`（初始化完成、未在排空、DB `SELECT 1` 1s 内、前端产物存在）。不鉴权、不过 CSRF。
- A4 排空：`lifecycle` 模块持有 draining 状态。SIGTERM → readyz 503 → 等 `PRESTOP_DELAY_MS` → 停止接新连接、新运行回 503 + Retry-After →
  在途运行**自然跑完**（`DRAIN_TIMEOUT_MS`，每轮重读运行表，覆盖后起的子运行 / nextRun 接力）→ 剩余的以「服务升级」原因取消并等 `SHUTDOWN_GRACE_MS` →
  关 SSE（destroy，客户端从 events 表续传）→ 各收尾步骤带超时 → 刷事件、关库 → 退出；整体有硬截止看门狗。
- A5 HTTP 超时：`keepAliveTimeout 65s`、`headersTimeout 66s`，可配。
- A6 配置校验 `validateConfig()`：枚举、数字严格解析、生产（`NODE_ENV=production`）下：`HOST` 默认 0.0.0.0、Cookie Secure 由 https 的 `STUDIO_PUBLIC_URL` 推出、禁止隧道、多实例前提齐全；`MAX_CONCURRENT_RUNS` 可配。
- A7 迁移：pg advisory lock / mysql GET_LOCK 包住 runMigrations；pg `lock_timeout`；`MIGRATE_ON_START=false` + `npm run migrate`。
- A8 DB 连接：池大小、连接超时、语句超时、idle-in-transaction 超时可配；`initDb` 连接失败带退避重试。
- A9 运行所有权：心跳只续本进程内存里的运行，续不上（被别人回收）就本地中止；收尾 UPDATE 带 `status IN running` 条件；
  自己心跳最近失败过就不回收别人；`interruptRuns` 补发 `run_finished{interrupted}`；运行硬看门狗（timeoutSeconds + 宽限仍未落定 → 强制落定、释放会话锁）。
- A10 主密钥：支持 `STUDIO_ENCRYPTION_KEY`；库里存密钥指纹，不匹配拒绝启动；只有空库才自动生成。

### B 外部依赖韧性（并行 agent）
- B1 模型请求：去掉整体 60s 截止，改「首字节超时 + 空闲超时（每块重置）」；运行级 timeoutSeconds 兜底。
- B2 模型请求正文上限 2MB → 放宽到 32MB（其余调用保持）。
- B3 MCP：SSE / 流式不设整体超时；断线重连一次；连接失败发 run_notice；并行连接 + 总截止 + 运行信号。
- B4 执行超时统一：外部 / Cloudflare 执行服务与 E2B 同一默认（600s）；模型给的 bash 超时夹到剩余运行时间；E2B 命令响应中止信号。
- B5 E2B：沙箱 id 按会话落库、任意实例 `Sandbox.connect` 复用；停机只释放不销毁；acquire 发现沙箱已死就重建；文件操作 / release 也续期。
- B6 Cloudflare：429/5xx 按 Retry-After 退避重试；发布锁改 DB 唯一约束 / 咨询锁；先存产物再上传再写库。
- B7 重试只留一层（pi-ai 内层），harness 层 0–1 次。
- B8 每个工作空间的并发运行上限与沙箱数上限。

### C 安全（我）
- C1 成员邀请：不再用所有者设的密码建号 / 静默复用已有账号；改邀请链接（一次性 token，受邀人设密码或登录后接受）。
- C2 API Key：agent 范围在 runWithHarness / ownSession / ownRun 统一强制；API Key 不能审批、不能改自动批准、不能改资源（或按范围）。
- C3 MCP OAuth 回调绑定发起用户（登录态 + 用户匹配）；redirect 统一用 `STUDIO_PUBLIC_URL`。
- C4 `TRUST_PROXY` 取真实客户端 IP；登录按 IP + 邮箱限流；限流表定期清理。
- C5 生产 Cookie：`__Host-` 前缀 + Secure；HTTP 头：HSTS、CSP（含 frame-ancestors）、X-Frame-Options。
- C6 首次初始化需要 `SETUP_TOKEN`（生产）。
- C7 500 错误：对外通用消息 + 请求 id，日志里记栈。
- C8 会话图片只放行图片 MIME + `CSP: sandbox`；非法 Bearer 不能走到建空间；登录用户不存在时也算 scrypt。

### D 数据层（我）
- D1 索引迁移：runs(status, heartbeatAt)、runs(instanceId, status)、runs(sessionId, createdAt)、sessions(activeRun)、过期字段。
- D2 保留期清理任务：events / spans / run_commands / idempotency / 过期令牌，按天批量删，可配。
- D3 幂等键：主键 (workspaceId, key)，先占位后执行。
- D4 删除 Agent 走会话删除路径（清会话正文 / 上传）。
- D5 SSE 跨实例事件空洞：跟随者对 id 空洞做短时回补。
- D6 SSE 轮询退避 + 鉴权结果缓存；只读会话缓存 LRU 淘汰。

### E 可观测性与运维（我）
- E1 结构化日志（JSON / pretty）、请求 id、访问日志、`LOG_LEVEL`。
- E2 `/api/metrics`（Prometheus，令牌保护）：运行数、拒绝数、HTTP、DB、SSE 连接、沙箱等。
- E3 Dockerfile、`docs/DEPLOY.md`（环境变量表、探针、滚动发布手册、备份恢复、密钥管理）、k8s 示例清单。

### F 前端健壮性（并行 agent）
- F1 SSE：无限次指数退避重连（可见时）、`online` / `visibilitychange` 立即重连、心跳看门狗、干净关闭也续传、只有 401/403/404 停。
- F2 API 客户端：默认超时、非 JSON 错误体友好提示、幂等 GET 对 502/503/504 自动重试一次；401 统一处理不丢页面状态。
- F3 根错误边界 + 侧边栏边界 + 逐条消息边界。
- F4 版本检查：服务端回 `x-app-version`，不一致提示刷新。
- F5 草稿持久化（localStorage，安全封装）。
- F6 流式渲染：消息组件 memo、增量按帧合批。
- F7 离线页文案与自动重试；预览保活与图片重试的退避。
- F8 因服务升级中断的运行：明确提示 +「继续」。

### H 资产模型重构（用户 2026-10-07 要求；生产加固完成后做，排在国际化之前，避免先翻译再重写）
用户原话要点：任何类型都可以被资产化；资产化后都能做权限与分享；每种类型一张 asset 主表 + 具体 detail 表，
通过 locatorId 关联明细；列表需要的通用信息冗余到 asset 表；权限只控制 asset。常见资产：
1 文件 2 目录（可嵌套）3 应用 4 skill 5 agent 6 agent message（会话消息）7 table（应用的持久化存储 = 一张表，存个性化数据）8 其他。
不考虑历史兼容（系统未上线、无真实用户），按生产最佳实践重构，中间不需要确认。
- 设计要点（实施前写 spec）：`assets(id, workspaceId, kind, locatorId, parentId(目录树), name, ownerId, visibility, 冗余展示字段, createdAt, updatedAt, deletedAt)`；
  各类明细表；统一的 ACL（`asset_grants(assetId, principal(user/workspace/role), permission)`）与分享；目录嵌套与移动；
  现有 resources / artifact / app / app_data / sessions 等迁到新模型；API 与前端资产库统一按 asset 列表 + 类型明细渲染。

### G 国际化（全部审查修复完成后）
中 / 英 / 日。前端文案集中、服务端错误改错误码 + 参数、日期数字按语言格式化、按浏览器语言默认 + 用户可切换。

## 不在本轮
- 应用改子域名模式（用户决定保持路径模式）。
- 主密钥轮换工具、信封加密（记录为后续）。
- 会话正文快照压缩（D 之后视耗时）。

## 执行结果（2026-10-07）

A–F 全部完成（分支 feat/prod-hardening，含合并进来的 feat/external-resilience、feat/frontend-hardening），
终审（独立审查）1 个 Critical、6 个 Important 已全部修复并有测试；验证：sqlite / pg / mysql 全量测试、
两实例零停机端到端测试（pg）、Docker 镜像实际构建运行、真实浏览器冒烟。

### 决定（Rulings）
- 不限定 Agent 的编辑者 API Key 保留审批与改自动批准的能力：docs/API.md 把它作为外部系统集成能力承诺过；
  限定了 Agent 的 Key 在所有入口按范围收口。代价：泄露的不限定 Key 可以批准自己发起的动作——文档要求按最小权限发放。
- 页面 CSP 头只保留 frame-ancestors：资产预览的 srcdoc / blob 文档继承页面 CSP，收紧 script-src 会让 HTML 资产失效。
  页面自身的 frame-src / img-src 限制仍在 index.html 的 meta 里。
- 应用发布保持路径模式（用户决定），同源风险写进 DEPLOY.md「安全要点」。
- 幂等表在上线前重建一次（1758000018000），之后的迁移遵守只加不删。

### 延后的小问题（Deferred minors）
- 发布锁 10 分钟 TTL 不续期：极端情况下（多次重试的超大发布）另一个实例可能拿到锁。
- 登录按邮箱的失败计数在每个实例内存里，多实例时有效上限 ×N；任何人都能锁住一个已知邮箱 15 分钟。
- 排空时项目预览沙箱（非会话沙箱）会被销毁，正在看预览的用户需要重新启动预览。
- `__Host-` Cookie 改名在第一次滚动发布期间会让已登录用户重新登录一次（上线前无影响）。

## H 资产模型重构：执行结果（2026-10-07）
设计见 `docs/superpowers/specs/2026-10-07-asset-model-design.md`。分支 feat/asset-model。
- 数据：`assets` 主表 + 11 张明细表 + `asset_grants` + `asset_versions` + `asset_tables` / `table_rows`；迁移 1758000019000 把 resources / resource_versions / sessions / app_data 搬进新模型后删旧表（sqlite / pg / mysql 都跑过）。
- 权限：统一在 `server/assets/acl.ts`；`/resources` 保留为兼容视图；新增 `/assets` 系列接口（列表、目录、分享、回收站、存消息、数据表行、成员）。
- 前端：资产库重做（目录、面包屑、全部 / 我的 / 共享给我 / 回收站、类型筛选、改名 / 移动 / 分享 / 删除 / 恢复）；通用分享对话框接在资产库、资产详情、会话、Agent 编辑器；会话回复可存到资产库；消息与数据表详情页。
- 保留期：回收站 30 天后彻底删除；文件正文无人引用 7 天后回收。

### 决定（Rulings）
- 工作空间所有者角色看不到别人的私有内容（会话、文件、页面……）——隐私优先；配置类资产（Agent、技能、连接、模型、记忆）所有者角色总能管理。代价：所有者无法替离职成员接手私有内容，需要先由该成员分享（后续可加「转移所有权」）。
- 运行内部只对配置类资产免检（`trusted`），系统维护全部免检（`system`）：Agent 不能借别人的运行读到私有内容。
- 删除 Agent 时连同所有会话一起清理，包括成员的私有会话（清理钩子以系统身份执行）。
- 子 Agent 被引用时仍可删除（与改造前一致，引用方保存时去掉绑定）；模型连接、技能、工具、MCP 被引用时 409。
- bootstrap 不带页面正文；资产详情与会话按需取。缩略图网格改成列表（列表页不再为每个页面挂 iframe）。
- 会话删除改为进回收站（可恢复）；`?purge=1` 彻底删除。

### 延后的小问题（Deferred minors）
- 资产库列表没有分页（单个空间资产数上千时再加游标分页）。
- 「转移所有权」未做。
- 应用页的「分享到空间」开关与通用分享对话框并存（前者是 view 可见性的快捷方式）。
- 删除 Agent 的清理钩子没有「最后确认没有新会话」的收尾检查：清理期间新建的会话会留下来指向已删除的 Agent（终审 M5）。
- 删除被引用的连接时 409 提示里会列出调用者看不到的 Agent 名字（终审 M10）。

### 独立终审（2026-10-07）
8 个 Important 全部修复并有回归测试（tests/assets-review-fixes.test.ts，修复前 7/8 失败，I7 是性能问题）：只读分享不能插话 / 停止 / 审批（I1）；
只有目录、页面、文件、消息、会话能放进目录，删目录不连带删无权管理的内容，恢复只恢复同批（I2）；正文去重刷新修改时间、回收前复查（I3）；
回收扫描全部历史版本（I4）；应用只有作者能改名 / 分享 / 删除，工作空间所有者也不行（I5）；Agent 级记忆默认成员可编辑（I6）；
bootstrap 会话分批限量、明细批量读且不读页面正文（I7）；会话删除锁在清理失败时释放，遗留锁可接手（I8）。
顺带修了 M1（共享数据表归空间所有者）、M2（移出成员撤授权）、M3（资产库改会话名同步）、M4（会话进回收站检查运行）、M6（恢复只恢复同批）、
M7（回收站详情需管理权限）、M8（成员列表不对 API Key 开放）、M9（资产库刷新、过期响应、正文加载中的已保存判断），
以及 mysql 全量测试暴露的凭证并发合并丢字段（加锁读出的值才是最新的）。
不判断的两项按现状接受：使用共享 Agent 的成员能看到别人运行中写入的 Agent 记忆（记忆是 Agent 的，不是会话的）；有查看权限的人可以复制内容。

## 资产治理：执行结果（2026-10-07）
设计见 `docs/superpowers/specs/2026-10-07-asset-governance-design.md`，分支 feat/asset-governance。
- 规模：目录闭包表、权限批量计算（固定 2 次查询）、资产列表数据库侧过滤 + 游标分页；与内存规则随机树逐条对照、变异验证；2 万资产一页在预算内。
- 治理：所有权转移；移出成员交接（事务内先删成员关系、转资产、撤授权、吊销 Key、撤销其分享链接，提交后删个人记忆、停止其运行）；API Key 跟随成员资格与角色。
- 用户追加：链接分享（空间内 / 公开）、资产库显示工具 / MCP / 记忆、应用分享并入统一对话框、Agent 记忆按用户隔离、站内通知。
- 验收：三库全量、UI 走查、三语言走查、资产治理端到端走查（scripts/governance-walkthrough.mjs）、独立终审（4 个 Important 已修并有回归测试）。

### 决定（Rulings）
- 移出成员时可以把资产交接给工作空间所有者本人（交接是组织的数据归属，ToB 通常要求）；但平时工作空间所有者不能把别人的单个资产转给自己（防止借转移绕过隐私）。代价：离职交接后所有者能看到离职成员的私有会话——属于组织数据管理的预期。
- 个人 Agent 记忆随人删除，不交接、不能转移。
- 公开链接的限流是进程内按 IP（每分钟 60 次）：部署在反向代理后面必须配置 TRUST_PROXY，否则所有访客共用一个 IP（见 DEPLOY.md）。
- 资产库游标按更新时间：翻页期间被编辑的资产会跳到最前，后续页里不再出现（刷新即可），这是游标分页的常规取舍。

### 延后的小问题（Deferred minors）
- 彻底删除共享目录时，目录里调用者无权删除的子目录会被平铺移回根目录（失去层级）。
- 回收站里彻底删除目录仍按条目逐个处理（每条一个事务），中途失败时已删的不回滚（各条目独立、幂等，可重试）。
- 通知里的「资产已删除」按资产是否存在判断，不按当前是否有权限（失去权限的人能知道资产仍存在）。
- 资产库任何改动后回到第一页，丢失滚动位置。
