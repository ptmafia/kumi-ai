# Pi Studio 缺口收敛实现计划

> **状态：Phase 1-8 全部完成**，25 个测试全绿，`npm run check` / `build` / `smoke` 均通过。
>
> **执行方式：** 本会话内自执行（executing-plans），每个 Phase 一个 TDD 循环，Phase 结束跑全量 `npm test && npm run check`。

**Goal:** 把架构 review 中列出的缺口逐项补齐，让 Pi Studio 具备可被外部系统调用、可恢复的人在回路、可成长的记忆、以及 Agent 组合能力。

**Architecture:** 全部改动收敛在现有四个模块内（`store.ts` 建模与校验、`api.ts` 路由、`runtime.ts` 工具与运行、`auth.ts` 身份），不引入新的进程、队列或外部服务。新增能力一律先落 SQLite 再暴露 API，保持「落库先于副作用」这条既有不变式。

**Tech Stack:** Node 22 · TypeScript · SQLite(better-sqlite3) · zod · Pi Core 0.85.1 · React 19

**Spec:** 架构 review 与缺口分析（artifact: Pi Studio 架构解剖 v2）

## Global Constraints

- 所有出站请求必须经 `safeFetch`，不得绕过私有地址拦截
- 所有密钥落库必须经 `encrypt()`，读取经 `decrypt()`
- 新增外部副作用必须走 `perform()` 账本，保持幂等
- schema 变更走 `PRAGMA user_version` 迁移，不破坏既有数据
- 错误文案使用中文，与既有风格一致
- 每个 Phase 结束：`npm test` 全绿 + `npm run check` 无错 + `npx prettier --write`

---

## Phase 1 — 真 bug 与成本字段

**Files:** `server/runtime.ts`, `tests/integration.test.ts`

- [x] 修 `JSON.stringify(memories).slice(0, 18000)`：改为按条目边界累加，超预算即停，产出永远是合法 JSON
- [x] `modelFor()` 的 `cost` 从写死 0 改为读 provider 配置的单价
- [x] providerSchema 增加 `inputCost` / `outputCost`（每百万 token 单价，默认 0）

**验收:** 新增测试：21 条超长记忆注入后，提示词中记忆段仍可 `JSON.parse`。

## Phase 2 — 记忆可成长

**Files:** `server/runtime.ts`, `server/store.ts`, `tests/integration.test.ts`

- [x] 新工具 `update_memory(id, title?, content?)`：只能改本 agent 可见的记忆，需 `memoryWrite`
- [x] 新工具 `forget_memory(id)`：软删除（置 `enabled=false`），保留审计痕迹
- [x] `remember` 写入前做标题去重：同名则转为更新而非新增
- [x] 注入改为 token 预算制（按字符估算，默认 12000），在条目边界截断，并告知模型「还有 N 条未注入，可用 search_memory」

**验收:** 测试覆盖：更新后内容变化、软删除后不再注入也不被检索、同名 remember 不产生第二条。

## Phase 3 — HITL 可恢复

**Files:** `server/runtime.ts`, `server/api.ts`, `server/store.ts`, `src/components/Conversations.tsx`, `tests/integration.test.ts`

- [x] `actions` 表增加 `decidedBy`、`reason`、`expiresAt` 列（迁移到 user_version=2）
- [x] `decideAction` 支持 `reason` 参数，拒绝理由回传给模型作为工具结果
- [x] 审批独立超时：agentSchema 增加 `approvalTimeoutSeconds`（默认 300），到点自动拒绝该动作但不终止整个 run
- [x] 「始终允许」：agentSchema 增加 `autoApprove: string[]`（工具名白名单），`perform()` 命中则跳过审批并记 `auto_approved`
- [x] 审批决策改为 DB 优先：`decideAction` 先写 DB，`liveRuns` 中无 resolver 时不再直接 409，而是返回「该运行已不在本进程，决策已记录」
- [x] 前端：拒绝按钮弹出可选理由输入；卡片增加「始终允许此工具」勾选

**验收:** 测试覆盖：带理由拒绝后工具结果含该理由、autoApprove 命中不产生 approval_required、审批超时只终止单个动作。

## Phase 4 — 外部 API 调用

**Files:** `server/store.ts`, `server/auth.ts`, `server/api.ts`, `tests/integration.test.ts`

- [x] 新表 `api_keys(id, workspaceId, name, hash, role, agentIds, createdAt, lastUsedAt, expiresAt, revokedAt)`
- [x] `createApiKey()` 返回一次性明文 `pi_<base64url>`，库中只存 `sha()`
- [x] `requestContext()` 增加 Bearer 分支：`Authorization: Bearer pi_...` 解析出 workspace + role + agent 作用域
- [x] Bearer 请求跳过 `ensureOrigin`（CSRF 只对 cookie 有意义），但必须校验 key 未过期未吊销
- [x] `Context` 增加 `agentScope?: string[]`，`resource()` 取 agent 时校验作用域
- [x] 一步式入口 `POST /agents/:id/runs`：自动建临时 session，`?stream=1` 直接返回 SSE
- [x] Run 级幂等：`Idempotency-Key` 头，同 key 24h 内返回同一 runId
- [x] 按 key 限流：每 key 每分钟 60 次、并发 run 4 个
- [x] Key 管理 API：`GET/POST /api-keys`、`DELETE /api-keys/:id`

**验收:** 测试覆盖：Bearer 可创建运行、作用域外 agent 返回 403、重复 Idempotency-Key 返回同一 runId、吊销后 401。

## Phase 5 — Agent 调 Agent

**Files:** `server/runtime.ts`, `server/store.ts`, `tests/integration.test.ts`

- [x] agentSchema 增加 `subAgentIds: string[]`（最多 5）
- [x] 新工具 `call_agent(name, input)`：同步执行子 agent 并返回其最终文本
- [x] 深度限制：`Context` 携带 `depth`，超过 3 层拒绝
- [x] 循环检测：调用链记录 agentId 集合，重复出现即拒绝
- [x] 成本归集：子 run 的 token 计入父 run 统计
- [x] 子 run 的审批冒泡到父 run 的事件流

**验收:** 测试覆盖：父 agent 能拿到子 agent 输出、A→B→A 被拒、深度超限被拒。

## Phase 6 — 版本与回滚

**Files:** `server/store.ts`, `server/api.ts`, `tests/integration.test.ts`

- [x] 新表 `resource_versions(id, resourceId, workspaceId, version, name, data, createdAt, createdBy)`
- [x] `updateResource()` 写入前自动存档旧版本，保留最近 20 版
- [x] `GET /resources/:id/versions` 列出版本
- [x] `POST /resources/:id/rollback` 回滚到指定版本（回滚本身也产生新版本）

**验收:** 测试覆盖：改三次后有三条历史、回滚后内容正确且版本数加一。

## Phase 7 — MCP OAuth

**Files:** `server/mcp.ts`, `server/store.ts`, `server/api.ts`, `tests/integration.test.ts`

- [x] mcpSchema 增加 `auth: "none" | "bearer" | "oauth"`
- [x] 实现 `StudioOAuthProvider` 满足 SDK 的 `OAuthClientProvider` 接口，token 与 client 信息经 `encrypt` 存 `resources.secret`
- [x] `GET /mcp/:id/authorize` 返回授权跳转 URL；`GET /mcp/oauth/callback` 完成换取
- [x] `state` 绑定 workspaceId + resourceId + 10 分钟过期，存内存 Map
- [x] token 刷新交给 SDK `auth()`，provider 负责持久化

**验收:** 测试覆盖：本地 fixture 充当授权服务器，走完 PKCE 全流程后 token 已加密落库。

## Phase 8 — 审计日志

**Files:** `server/store.ts`, `server/api.ts`, `tests/integration.test.ts`

- [x] 新表 `audit(id, workspaceId, userId, action, target, detail, createdAt)`
- [x] 资源增删改、成员变更、API key 创建吊销、沙箱配置变更写审计
- [x] `GET /audit` 分页查询，owner 限定

**验收:** 测试覆盖：创建并删除 provider 后审计表有两条对应记录。

---

## 本批不做（需外部依赖或属独立产品线）

| 项                                 | 原因                                                     |
| ---------------------------------- | -------------------------------------------------------- |
| Eval 子系统                        | 数据集 + judge + 对比视图是完整产品线，应独立立项        |
| RAG / 知识库                       | 需引入向量库依赖，与「本地零外部依赖」定位冲突，需先决策 |
| 记忆语义检索                       | 同上，需 embedding 服务                                  |
| 多模态输入                         | 需前端上传链路 + 各 provider 能力探测，独立一批          |
| SSE 改事件总线推送                 | 属性能优化，当前 180ms 轮询在单机规模下无瓶颈            |
| cron / 入站 webhook 触发器         | 需调度器与重试语义设计，依赖 Phase 4 的 API key 先落地   |
| OpenAI 兼容 `/v1/chat/completions` | 依赖 Phase 4，可作为其后续增量                           |
