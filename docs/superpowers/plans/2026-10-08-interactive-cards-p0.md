# 交互卡片 P0 实施计划

设计：[2026-10-08-interactive-ui-design.md](../specs/2026-10-08-interactive-ui-design.md)（§14 分阶段、§15 与 composer 分工、§16 默认决定已确认）。
分支：`feat/interactive-cards`（worktree `/Users/nathan/Downloads/kumi-cards`）。交付分两批：

- **第一批**：P0.3 卡片 + P0.4 先预览后确认（合 main、三库全绿、7 个走查 + cards-walkthrough 的卡片 / 确认卡部分）。
- **第二批**：P0.2 提问（等 composer 的 `SchemaForm` / `shared/schema-form.ts` 合进 main；在等的时候先做 `human-wait.ts` 抽取）+ P0.5 开关、内置技能、文档收尾。

## 0. 前置核对：MCP SDK 1.27.1

结论（2026-10-08 实测，`InMemoryTransport` 起一对 Server / Client）：

| 项 | 结果 |
|---|---|
| `tools/list` 的 `tools[]._meta`（含 `ui.resourceUri`、`ui.visibility`、任意键） | 原样透传 |
| `CallToolResult.structuredContent` 与结果级 `_meta` | 原样透传（`CallToolResultSchema` 声明了 `structuredContent`，`_meta` 走 Result 基类） |
| `resources/read` 的 `contents[]._meta`（`ui.csp`、`prefersBorder`）与 `mimeType: text/html;profile=mcp-app` | 原样透传 |
| 客户端在 `initialize` 里声明 `capabilities.extensions["io.modelcontextprotocol/ui"]` | **会发出去**（线上抓包可见）；但 TS 类型 `ClientCapabilities` 没有 `extensions` 字段，需要类型断言。用同版本 SDK 写的服务端解析时会丢掉这个键（`ClientCapabilitiesSchema` 不是 passthrough）——这是服务端的问题，按 ext-apps 写的服务端用的是新版 SDK |

→ P1 **不需要升级 SDK**。一致性测试要用 `@modelcontextprotocol/ext-apps`：2.x 依赖 MCP SDK v2 拆包与 zod 4，不能用；1.x 里 `1.0.0` 的 peer 是 `@modelcontextprotocol/sdk ^1.24.0`（兼容 1.27.1），`1.7.x` 要 `^1.29.0`。P1.1 选 1.x 中 peer 兼容 1.27.1 的最新版作开发依赖；要用 1.7 的新方法时再评估升级到 SDK 1.29（影响面：`server/mcp.ts` 的连接与 OAuth、`tests/connections-mcp.test.ts`、`tests/mcp-resilience.test.ts`）。

## 1. 文件地图（第一批）

| 文件 | 作用 |
|---|---|
| `shared/cards/types.ts` | 卡片类型、`CardSpec` / `ResolvedCard` / `CardAction` / `ImageRef` / `PreviewSpec` / `PreviewView` |
| `shared/cards/schema.ts` | 每种 type 的 zod 结构（条数、长度、大小上限）；`parseCardData(type, data)` |
| `shared/cards/values.ts` | Value 写法：`$ref` / `$calc` 的识别与计算、JSON Pointer、数字字符串解析、核对容差 |
| `shared/channel-rules.ts` | 渠道规则（Google 全角计 2、Meta 建议值、邮件退订检查），卡片与预览共用 |
| `shared/card-action.ts` | `<card_action>` 块的生成、解析与剥离；人话一行（三语） |
| `shared/step-marker.ts` | `[step:<id>]` 标记的生成与剥离（after_tool 加、前端与评估读结果时剥） |
| `server/engine/cards/verify.ts` | 来源核对：收集出处、取值、直接数字比对、`$calc`、降级判定，span `kumi.card.verify` |
| `server/engine/cards/show-card.ts` | `show_card` 工具（`prepareArguments` 容错、每次运行最多 8 张、`replay: "safe"`） |
| `server/engine/cards/sources.ts` | 读本会话可当出处的工具结果（主分支 + 本次运行派生的子 lane） |
| `server/engine/cards/preview.ts` | 集成动作 `preview` 声明的校验、lookups、`PreviewView` 生成、`editable` 越界检测、修改比对 |
| `server/engine/interactive.ts` | `uiAvailability(tc)`：按会话类型 / API Key / Agent 开关决定 show_card（ask_user 第二批） |
| `server/engine/tool-hooks.ts` | `after_tool` 钩子：加 `[step:id]`；修改后执行的说明 |
| `server/db/migrations/1758000029000-InteractiveUi.ts` | `actions.kind/preview/editedArgs/answer`、`asset_messages.card` |
| `src/features/cards/` | `registry.tsx`、`CardFrame.tsx`、11 种卡片、`charts/`（自绘 SVG）、`CardView.tsx`、`PreviewView.tsx` |
| `src/components/AssetFrame.tsx` | 新增无脚本模式（邮件 HTML） |
| `src/features/conversation/ApprovalCard.tsx` | 预览、修改、修改后执行 |
| `scripts/cards-walkthrough.mjs` | 假模型脚本化运行生成全部卡片 + 带预览的确认卡；几何检查与三语截图 |

## 2. 任务（每项先写失败的测试）

### P0.3 卡片

1. **共享结构**：`shared/cards/*`、`shared/channel-rules.ts`。单测 `tests/cards-schema.test.ts`、`tests/channel-rules.test.ts`：每种 type 的边界、Google 全角计数与硬性条数、Meta 建议值、邮件退订。
2. **来源核对**：`verify.ts` + `sources.ts`。单测 `tests/cards-verify.test.ts`：直接数字的容差与百分比互认、数字字符串、`$ref` 取值失败、`$calc` 八种运算与 3 层嵌套、整行 `$ref` + `map`（≤ 200 行）、出处不存在 / 是错误结果 / 是 `show_card`、降级判定、`email.recipients`。
3. **工具与钩子**：`show_card` 编译进工具集（`uiAvailability`）；`after_tool` 加 `[step:id]`；系统提示词不变（工具说明自带用法）。集成测 `tests/cards-show-card.test.ts`：核对通过与降级两条路径的 `content` / `details`；第 9 张报错；`prepareArguments`；API Key / 应用会话没有 `show_card`；`interactiveUi: false` 没有；刷新（读会话详情）后 `details` 还在；`[step:]` 在结果里、前端剥掉。
4. **卡片动作**：`POST /sessions/:id/runs` 与 `POST /runs/:id/steer` 接 `cardAction`；`shared/card-action.ts`。集成测：发消息带人话 + `<card_action>`；运行中走 `nextRun`；`stepId` 不是 `show_card`、`actionId` 不在卡片、`state` 里的 id 不在卡片、批注超长 → 400；查看者 403。
5. **存为消息资产**：迁移 `InteractiveUi`；`POST /assets/messages` 的 `entryId` 指向 `show_card` 结果；资产详情用同一套卡片组件渲染。三库迁移测试 `tests/db-migration-interactive-ui.test.ts`。
6. **前端**：注册表（`type → 组件`、`toolName → 组件`）；把 `Transcript.tsx` 里按工具名硬编码的 `ArtifactCard` / `FileArtifactCard` / `PreviewCard` / `AppPublishedCard` / `IntegrationCard` / `NeedsConnectionCard` / 发布失败卡迁进注册表；`show_card` 的步骤在步骤列表里隐藏、卡片作为独立块出现在原位置；11 种卡片 + `CardFrame`（标题、副标题、出处、动作栏、降级说明）+ 自绘 SVG 图表（折线、柱状、堆叠柱、环形，`ResizeObserver` 重排，高 240）。组件测 `tests/cards-ui.test.ts`（renderToStaticMarkup）：降级说明、出处、表格「更多」、邮件无脚本 iframe、动作按钮 `requires: selection`、查看者只读。
7. **文档**：`docs/CARDS.md`（组件目录与 JSON、数值写法、核对规则、预览声明格式）。

### P0.4 先预览后确认

8. **声明与校验**：`integrationActionSchema` 加 `preview`；`validateIntegration` 校验组件存在、Pointer 语法、`editable` 在参数 schema 里、lookup 是同一集成的读操作、`fields` / `impact` 只引用参数或 lookup。单测 `tests/integrations-preview.test.ts`。
9. **审批钩子生成预览**：`ToolContext.previews`（与 `approvalPolicy` 同一模式，每次现读最新定义）；钩子插行前跑 lookups（5 秒、失败标「没能取到」不阻塞、照常审计 `integration.call`），`PreviewView` 脱敏后存 `actions.preview`、随 `approval_required` 发；Solo / 免确认名单同样生成并存档。
10. **修改后执行**：`POST /actions/:id/decision` 收 `args`；越界 400「只能修改预览里标出的内容」；JSON Schema 校验（harness 同一个 `validateToolArguments`）；写 `editedArgs`、审计 `action.edit`（原值 / 改后值脱敏）；钩子返回 `{ args }`，harness 再校验；`after_tool` 在结果前加「用户在确认前修改了参数……」；崩溃重放返回 `editedArgs`；`approval_decided` 带 `edited`；`GET /runs/:id` 带 `kind` / `preview` / `editedArgs`。集成测 `tests/engine-preview-edit.test.ts`。
11. **前端确认卡**：参数表上方渲染预览组件（`meta_ad` / `google_ad` / `email` / `channel_post` / `diff` / `table`）；影响面；渠道规则警告实时更新；「修改」→ 可编辑字段变输入框 → 「修改后执行」；1280×640 下按钮栏 sticky。
12. **integration-creator**：SKILL.md 加预览写法；`references/meta.md`、`references/google.md` 加广告创建、RSA 创建 / 改预算的 `preview`；新增 `references/email.md`（SendGrid、Mailchimp、Amazon SES）。
13. **测试接口走一遍**：cards-walkthrough 里起假 Meta / Google Ads / 邮件平台，集成带 `preview`，脚本化模型调写操作，截图确认卡（中英日、1280×800 / 1280×640 / 窄屏），修改主题后执行，核对平台收到的是改后的值。

### 第一批收尾

14. i18n（`shared/i18n/locales/{en,ja}/cards.ts`）、`tests/i18n.test.ts`、design-lint；`docs/API.md`、`docs/ARCHITECTURE.md`、`docs/DATABASE.md`、`README.md`、`docs/copy-style.md` 术语表。
15. 合 main → `tsc` 0 → 三库全量 → `npm run build` → 7 个走查 + cards-walkthrough。

## 3. 关键取舍

- **图表自绘**：不引 `d3-scale` / `d3-shape`。四种图只需要线性 / 分类刻度与折线、矩形、扇形路径，手写约 200 行，不加依赖、不动 lockfile。
- **`[step:id]` 是独立的首个内容块**（`{type:"text", text:"[step:call_x]"}`），不改各工具的正文；前端、评估、来源核对读文本前统一剥掉。只加在非错误结果上（错误结果本来就不能当出处）。
- **卡片存为资产**：`asset_messages` 加可空的 `card` 列（`ResolvedCard` + 核对结果的 JSON），`content` 存卡片的文字版（搜索、摘要、导出照常用）。
- **修改后执行的说明**：审批钩子在内存里按 `toolCallId` 记下改动（崩溃重放时从 `actions.editedArgs` 重建），`after_tool` 读它加说明，不在每个工具结果上查库。
