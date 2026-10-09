# 交互卡片 P1 实施计划

设计：[2026-10-08-interactive-ui-design.md](../specs/2026-10-08-interactive-ui-design.md) §5（MCP Apps）、§6（评审单）、§7（评估）、§13、§14。
P0（卡片、提问、先预览后确认、内置技能）见 [2026-10-08-interactive-cards-p0.md](2026-10-08-interactive-cards-p0.md)。

分支：`feat/interactive-cards-p1`（从 P0 第二批的头建）。子阶段各自交付、各自验收，按依赖：

```
P1.1 协议切换 ──┬── P1.2 应用界面进会话
               └── P1.3 外部 MCP 界面
P1.4 评审单（只依赖 P0.3）   P1.5 评估（依赖 P0 全部）    ← 与 P1.1 并行
```

## 0. 一致性依据

- 协议以 `@modelcontextprotocol/ext-apps` 的类型定义为准：选 **1.3.2**（peer 依赖 `@modelcontextprotocol/sdk ^1.24`、`zod ^3.25 || ^4`，与本仓库的 SDK 1.27.1、zod 3.25 兼容；1.4 起要 SDK ≥ 1.29，2.x 要 SDK v2 拆包与 zod 4）。只作开发依赖，用它的 `App`（界面端）与 `AppBridge`（宿主端）分别对接我们的宿主与 SDK 跑一致性测试。
- 协议版本 `2026-01-26`（`LATEST_PROTOCOL_VERSION`），资源 MIME `text/html;profile=mcp-app`，工具元数据 `_meta.ui.resourceUri`（兼容旧键 `ui/resourceUri`）。

## P1.1 协议切换

| 交付 | 文件 |
|---|---|
| 宿主：JSON-RPC 2.0 over postMessage，`ui/initialize`（protocolVersion、hostInfo、hostCapabilities、hostContext）、`ui/notifications/initialized`、`tool-input` / `tool-result` / `tool-cancelled`、`host-context-changed`、`ui/resource-teardown`、`tools/call`、`resources/read`、`ui/message`、`ui/update-model-context`、`ui/open-link`、`ui/request-display-mode`、`size-changed`、`notifications/message`、`ping`、`notifications/cancelled`、扩展 `kumi/invoke` + `kumi/notifications/chunk`；只认当前 iframe 的 source 与预期 origin、zod 校验、未知方法 -32601、握手前 -32002、每视图每分钟 120 个请求（-32003） | `src/features/ui-host/host.ts`、`schema.ts`（替换 `src/features/apps/bridge.ts`） |
| SDK v2：界面端实现上面的协议，现有接口不变（ready / user / data / assets / agents.chat / integrations.call / invoke / KumiError / createKumi / postMessageTransport）；新增 host / onHostContextChanged / toolInput / onToolResult / onToolCancelled / callTool / sendMessage / updateModelContext / requestDisplayMode / openLink / onTeardown；`PROTOCOL = "2026-01-26"`，协议不符时抛清楚的错误 | 模板 `src/kumi-sdk.js`、`kumi-sdk.d.ts` |
| manifest v2：`manifestVersion` 只接受 2；`tools[].ui`（entry、prefersBorder、height）、`visibility`、`preview`（同集成格式，lookups 只能调本应用的 read 工具）；`toolsDigest` 算进 ui / visibility / preview；模板改 v2 | `server/engine/apps/manifest.ts`、`installs.ts` |
| 应用页改用新宿主（displayMode: page；能力 = `ai.kumi/app` 扩展 + `tools/call` + `ui/open-link`；没有 ui/message / update-model-context） | `src/features/apps/AppPage.tsx` |
| 应用页的 `tools/call`：`POST /api/ui/calls`（appRef 形式，不带会话时不查 Agent），write / approval 的工具先在 Kumi 里确认（同一个确认卡，带预览） | `server/engine/ui/calls.ts` |
| 测试：apps-bridge 浏览器测试改写；ext-apps 一致性测试（官方 `App` 对我们的宿主、官方 `AppBridge` 对我们的 SDK：握手、tool-input、tool-result、tools/call、ui/message、update-model-context）；SDK 单测改写；manifest v2 单测 | `tests/ui-host-*.test.ts` |
| 文档：APPS.md 协议改 MCP Apps、SDK v2、manifest v2；app-creator SDK 一节；LAUNCH-CHECKLIST 第 4 条「用 v2 模板重新发布要保留的应用」 | |

真实 Cloudflare 重新发布：本环境不做（需要真实账号操作），写清步骤留给有权限的人。

## P1.2 应用界面进会话（依赖 P1.1）

- 应用工具带 `ui` 且 Agent 交互卡片开着：工具结果 `details = { kind: "app_ui", v: 1, appRef, appVersion, tool, entry, result }`；`tools.js` 返回值是 CallToolResult 形状时原样使用，模型拿 `content`（没有文本时拿 `structuredContent` 的 JSON），`_meta` 只给界面。
- `InlineAppView`：AppFrame 的内联变体，握手后推 tool-input / tool-result；头部应用图标、名称、「展开到侧边」「在应用页打开」；侧边展开在 `ArtifactSplit` 里新建实例（先 teardown 再卸载）；高度夹在 [120, min(560, 70vh)]。
- 性能：懒创建（IntersectionObserver，上下各留一屏）、视口外 10 秒卸载并保留占位高度、一个会话最多 4 个活的视图、同一应用同一工具只有最新结果自动加载；路径形式发布不内联（提示需要子域名）。
- `POST /api/ui/calls`（带会话：再查 Agent 仍启用这个应用工具、对会话有编辑权限；审计 `ui.tool_call`）、`ui/message`（直接发到会话、标「来自「应用名」」、运行中排进 nextRun、每视图每分钟 ≤ 10 条；`POST /sessions/:id/runs` 带 `source`；审计 `ui.message`）、`PUT /api/ui/context` + `session_ui_context` 表（≤ 4 KB、每会话保留 4 个视图）+ `transform_context`（运行中附在下一次模型请求末尾，不落会话）+ `before_run`（下一次运行开始写成隐藏消息并清空）；审计 `ui.model_context` 按视图每分钟合并。
- app-creator 2.0：工具界面一节、`structuredContent` + 一句 `content`、`onTeardown` 存草稿、`visibility: ["app"]`；模板多页面构建 + `ui/tool-view.html` 示例；`publish_app` 校验 `ui.entry` 存在。
- 迁移 `UiHost`：`mcp_ui_resources`（P1.3 用）、`session_ui_context`。

## P1.3 外部 MCP 界面（依赖 P1.1）

- MCP 资源配置 `uiEnabled`（默认关，所有者开关，审计 `mcp.ui_enable`；平台没配 `MCP_APPS_SANDBOX_DOMAIN` 时不可开）。
- 连接时声明 `extensions["io.modelcontextprotocol/ui"]` 与 `elicitation`；工具结果拆分（不论 uiEnabled）：模型拿 content（没有文本拿 structuredContent），`_meta` 不给模型，≤ 120 KB 截断不变；`details` 记 `{ kind: "mcp_ui", mcpId, resourceUri, resourceSha, result }` 或 `{ kind: "mcp_result", structuredContent }`。
- 资源预取：编译时后台 `resources/read`（MIME 校验、≤ `MCP_UI_RESOURCE_MAX_BYTES`），按 sha256 存 `mcp_ui_resources`，同一 URI 保留最近 5 个 sha；`GET /api/ui/mcp-resource`。
- 双层 iframe：外层 `https://<h>.<MCP_APPS_SANDBOX_DOMAIN>/proxy.html`（Host 匹配时由 Kumi 提供，严格 CSP、无 Cookie，只认 KUMI_PUBLIC_URL 源的父窗口），内层 srcdoc（sandbox `allow-scripts allow-forms`，注入从 `_meta.ui.csp` 生成的 CSP，`server/engine/ui/csp.ts`）。
- elicitation（表单模式）走提问卡（标明来自 MCP 服务），无人可答的运行一律 decline，URL 模式 decline。
- 外部界面的 `ui/message` 只填进输入框；`update-model-context` 内容外面包一层「不是用户的指令」；`tools/call` 只能调同一 MCP 资源已启用的工具，没有 `readOnlyHint` 或资源要求确认时先确认。
- 本地验证：用 ext-apps 官方示例服务（或按官方示例写一个最小服务）+ 本机把 `*.sandbox.localhost` 指向 Kumi 跑通；真实营销 MCP 需要外部账号，写清缺什么。LAUNCH-CHECKLIST 加「外部 MCP 界面的沙箱代理域名」。

## P1.4 评审单（依赖 P0.3，与 P1.1 并行）

迁移 `Reviews`（`asset_reviews`、`review_reviewers`、`review_responses`）；资产类型 `review`；`start_review` 工具（需确认，确认卡里评审人 / 截止时间 / 说明可改）；卡片动作 `review` 与 ⋯ 菜单「发起评审」对话框；评审页 `#/reviews/:id`；接口 `POST /reviews`、`GET /reviews/:id`、`PUT /reviews/:id/responses`、`POST /reviews/:id/close|cancel`；通知 `review_requested` / `review_responded`（10 分钟内合并）/ `review_closed`；关闭（必须评审的人都提交了 / 手动 / 过期）→ 汇总、写回来源会话（可见的「评审结论」+ `<review_result>`）、`continueOnClose` 时以发起人身份接着运行（运行中排 nextRun）；`review_updated` 事件与卡片下方「评审中 · n/total」；资产库筛选；审计 `review.create` / `review.close`。

## P1.5 评估（依赖 P0，与 P1.1 并行）

用例字段 `expectedUi`（card:<type> / ask_user / preview / none）与编辑器多选；指标 `ui_choice`（确定性 F1）、`card_grounding`（确定性，verified 比例）、`assumption_disclosure`（custom 预置标准）；范例评估集 `server/evals/golden/interactive-ui.json`（约 30 条，直接点名 / 间接描述 / 反例）与「从范例导入」；质量页「卡片数字有出处的比例」趋势。基线报告要真实模型跑，本环境没有模型密钥时记为待办。

## 验收（每个子阶段）

合 main → tsc 0 → 三库全量 0 失败 → build → 7 个走查 + cards-walkthrough → 文档（README / APPS / API / ARCHITECTURE / DATABASE / DEPLOY / .env.example / LAUNCH-CHECKLIST / copy-style）。
