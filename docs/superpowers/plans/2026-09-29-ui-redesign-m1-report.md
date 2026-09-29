# UI 重构 M1：核心页面（首页、会话页、全部会话页） 验收报告

- **计划**：[`2026-09-29-ui-redesign-m1-core.md`](2026-09-29-ui-redesign-m1-core.md)
- **设计**：[`../specs/2026-09-28-ui-redesign-design.md`](../specs/2026-09-28-ui-redesign-design.md)（§19 分期）
- **基线**：[`../specs/2026-09-28-ui-redesign-baseline.md`](../specs/2026-09-28-ui-redesign-baseline.md)
- **M0 报告**：[`2026-09-28-ui-redesign-m0-report.md`](2026-09-28-ui-redesign-m0-report.md)
- **分支**：`feat/ui-redesign`，范围 `3c5f4f0`（M1 计划提交）..`817bbfd`（Task 12 完成）
- **验收日期**：2026-09-29
- **本报告是独立文档**：SDD 账本 `.superpowers/sdd/2026-09-29-ui-redesign-m1-core/progress.md` 是临时文件，M1 结束后会被删除；下面所有判定、遗留问题都已从账本原样抄录，不依赖账本继续存在。

## 结论

M1 的交付物（首页、会话页、全部会话页，以及删除旧会话页/兼容组件）已经齐全。`npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy` 全部通过，测试从 M1 开始时的 351 个增加到 448 个，全部通过，0 跳过。

Task 13 用同一套 Playwright + 系统 Chrome 截取 mockup `04-shell.html`（首页部分）和 `05-conversation.html`，与本轮走查截图逐屏比对，**没有发现需要修复的问题**，也没有产生代码改动。这与 Task 9～11 在实现阶段各自做过的视觉复核结论一致（见"完成内容"表下方的逐条核对）。设计层面的已知偏差（圆角、资产卡描边色等）此前已由控制端裁定，列在"与计划的偏差"一节，不在本次范围内重新修改。

## 完成内容

| Task | 内容 | 提交 |
|---|---|---|
| 1 | 后端：`AgentConfig` 增加开场问题字段 `starters`（最多 4 条） | `9fe1732` |
| 2 | 后端：真实模型会话在首次运行后自动生成标题（`maybeGenerateTitle`） | `38a8117` |
| 3 | 外壳修补：卡住超过 20 秒的 bootstrap 请求被后台刷新取代；旧"运行"按钮改为带着 Agent 跳到首页 | `0bbf218` |
| 4 | 会话数据模型：工具名映射（历史 MCP 步骤用 Web Crypto 还原显示名）、轮次与步骤归并（`buildTurns`）、格式化 | `d7f4b91` `0653a3d` |
| 5 | 运行事件：reducer、`useRunStream`（SSE hook，含订阅代次 epoch）、首页 outbox | `6384af2` `0af9a96` |
| 6 | Composer 状态机与组件：发送 / 插话 / 排队 / 停止 / 归档 / 只读 | `8dd3fe1` `ac9704d` |
| 7 | 会话内容组件：消息、步骤时间线、审批卡、提示、资产卡片 | `f3d5cfd` |
| 8 | 资产沙箱组件（安全的新窗口打开）、资产分栏、保存弹窗 | `20ee728` `a6490c5` |
| 9 | 新会话页：页头、内容区、滚动、审批提醒、资产分栏，接入 `#/c/:id` | `8f00cc7` `9bc3f2a` `18f34df` `eaf6877` `9210427` |
| 10 | 新首页：问候、Agent 选择、开场问题，发送后在会话页发起运行，接入 `#/` | `275fa27` `7dba47b` |
| 11 | 全部会话页：搜索、进行中/已归档切换、行操作，接入 `#/sessions` | `21b3143` `bbde628` |
| 12 | 清理旧会话页与兼容组件（`Conversations.tsx`、`message.tsx`、`bubble.tsx`、`message-scroller.tsx` 等），走查/审计脚本改走首页→会话→审批→资产的新流程 | `817bbfd` |
| 13 | 验收：全量重验 + mockup 逐屏对照，未发现需要修复的问题，写本报告 | 本报告的提交 |

### 对照 Task 13 Step 2 的四条检查

1. **首页**：问候语衬线字体、composer 居中带轻阴影、Agent 选择器左下、开场问题两列卡片、演示提示在底部——全部符合。
2. **会话**：用户消息靠右纸色气泡（实测背景 `rgb(236,231,222)`，与画布 `rgb(250,248,244)` 可辨）；每轮开头单个 Agent 署名；步骤摘要一行，展开后左侧竖线、状态三重编码（图标+文字+底色）；审批卡暖色底、参数键值表、"拒绝/允许执行"一主一次；composer 发送按钮墨靛色（`Composer.tsx` 的发送/发送中/插话/其他发送方式四个按钮态共用同一个 `variant="accent"`，算同一处，不是四处）；页头顺序标题→Agent 胶囊→统计→⋯。全部符合。
3. **资产分栏**：右栏实测 664px / 主内容区（除侧栏）1188px ≈ 55.9%，约等于 56%；预览/代码可切换；下载、新窗口、保存到资产库均可用。符合。
4. **强调色五处**：逐屏目视没有发现额外墨靛色；另外用 `git grep -ln accent-ink 2044877 -- src` 静态核对，命中 10 个文件：`tokens.css` 是定义本身；`button.tsx` 定义了三个用到强调色的 variant——Composer 发送按钮用的 `accent`、「取消归档后继续」用的 `link`，以及没有被任何代码引用的 `brand`；其余 8 个全部落在品牌标记（`Brand.tsx`）、发送按钮（`Composer.tsx`）、焦点环（`control.ts`、`base.css` 的全局 `:focus-visible`）、链接（`HomePage.tsx`、`JsonView.tsx`、`empty.tsx`、`base.css` 的 `.prose-chat a`）、导航细条（`Sidebar.tsx`）五类之内。

详细的逐屏截图对照记录在 `.superpowers/sdd/2026-09-29-ui-redesign-m1-core/task-13-report.md`（该账本文件本次任务结束后会被删除，结论已经并入本报告）。

---

## 验证

### 命令与结果（Task 13 最终一轮，未发生修复，无需重跑）

| 命令 | 结果 |
|---|---|
| `npm run check` | 通过，无输出 |
| `npm test` | **448 个测试，448 个通过，0 个失败，0 个跳过** |
| `npm run build` | 通过。有一条 chunk 727.01 kB（gzip 220.94 kB）大于 500kB 的警告，M0 结束时是 692kB，属已知问题（见"遗留"） |
| `npm run walkthrough` | 22 张截图，没有页面错误 |
| `npm run audit:legacy` | 16 条断言全部通过，20 张截图 |

---

## 测试数量变化

| | 测试数 | 通过 | 跳过 |
|---|---|---|---|
| M1 开始时基线（`3c5f4f0`） | 351 | 351 | 0 |
| 现在（`817bbfd`，Task 13 实测） | 448 | 448 | 0 |

**新增/改动的测试文件**（`3c5f4f0..817bbfd`）：
- `tests/agent-starters.test.ts`（新增，Task 1 的 `starters` 字段）
- `tests/session-title.test.ts`（新增，Task 2 自动命名）
- `tests/bootstrap-loader.test.ts`（改动，Task 3 的过期请求处理）
- `tests/conversation-model.test.ts`（新增，284 行，Task 4 的 `buildTurns`/工具名映射，是本期最大的测试文件）
- `tests/format.test.ts`（新增，Task 4 的格式化函数）
- `tests/run-state.test.ts`（新增，175 行，Task 5 的 reducer 与 epoch 过滤）
- `tests/composer.test.ts`（新增，Task 6 的状态机）
- `tests/conversation-components.test.ts`（新增，Task 7 的消息/步骤/审批卡组件）
- `tests/asset-frame.test.ts`、`tests/artifact-sandbox.test.ts`（新增/扩充，Task 8 的资产沙箱，含真实 Chrome 浏览器测试）
- `tests/conversation-page.test.ts`（新增，Task 9 的会话页整合）
- `tests/home.test.ts`（新增，Task 10 首页）
- `tests/sessions-page.test.ts`（新增，Task 11 全部会话页）
- `tests/design-lint.test.ts`（改动，Task 12 清理旧组件后门禁范围调整）
- `tests/ui-primitives.test.ts`（减少 17 行，Task 12 删除旧兼容组件 `bubble`/`message` 相关用例）
- `tests/studio-*.test.ts`（各 1 行左右的小改动：Task 1 `9fe1732` 为满足新的 `AgentConfig` 类型，给测试夹具补上 `starters: []`）

---

## 截图目录

`/tmp` 下的内容机器重启后会丢失。走查可以用 `npm run build && npm run walkthrough` 随时重跑；mockup 截图可以用 `/tmp/m1-acceptance/shoot-mockups.mjs` 重新生成（该脚本临时写在 `/tmp`，不入库）。

| 目录 | 内容 |
|---|---|
| `/tmp/pi-ui-walkthrough/2026-09-29T01-53-48-895Z/` | Task 13 官方走查，22 张截图，0 页面错误 |
| `/tmp/pi-ui-audit-legacy/2026-09-29T01-54-11-618Z/` | Task 13 兼容性审计，16 条断言全部通过，20 张截图 |
| `/tmp/m1-acceptance/` | Task 13 的 mockup 对照截图：`04-shell-full.png`、`04-shell-home-only.png`、`05-conversation-full.png`、`05-conversation-fr1.png`（运行中+审批）、`05-conversation-fr2.png`（资产分栏）、`05-conversation-grid2.png`（composer 状态/步骤展开/错误/压缩） |

---

## 与计划的偏差

### A. 计划阶段的裁定（Rulings M1-1 到 M1-9，原样抄录自账本"Rulings（计划阶段）"一节）

- **Ruling M1-1**：历史消息里 MCP 工具的显示名，前端用 Web Crypto 计算 SHA-256 还原；非安全上下文里没有 crypto.subtle 时，显示内部名。— 后端只在运行期间保存这张映射表，也没有导出接口；按"后端只做两处小改动"的边界，不为此加接口。— **判断错的代价**：通过局域网 http 访问时，历史 MCP 步骤显示内部哈希名。
- **Ruling M1-2**：旧页面的"运行"按钮，以及编辑器的"保存并运行"，都改为带着 Agent 跳到首页，不再先建一个空会话。— spec §8 规定"开始对话"不预先创建会话；顺带修掉 M0 遗留的刷新失败误报。— **判断错的代价**：多了一次输入步骤（需要在首页打字）。
- **Ruling M1-3**：从首页发送走 outbox：先建会话、跳转，再由会话页发送。— spec §6 要求发送失败时在会话页原地显示错误并能重试。— **判断错的代价**：如果在跳转中途刷新页面，这条输入会丢（会话已建好，但是空的）。
- **Ruling M1-4**："新窗口打开"用一个没有脚本的外层页面，里面放一个同样沙箱的 iframe，不直接打开资产的 blob URL。— blob URL 会继承本站 origin，资产里的脚本就能读到本站的存储；spec 的原意是"沙箱规则与预览一致"。— **判断错的代价**：没有，更安全。
- **Ruling M1-5**：用户气泡圆角用 `rounded-xl rounded-br-xs`（18/18/4/18），不为 spec 的 16/16/4/16 新增 token。— 16px 不在圆角刻度内，18px 的视觉差异可以忽略。— **判断错的代价**：圆角大 2px。
- **Ruling M1-6**：资产卡片"正在查看"时用墨色描边，不用 mockup 里的墨靛描边。— 强调色只能用在五处（spec §4.1）。— **判断错的代价**：与 mockup 略有出入。
- **Ruling M1-7**："显示最近 300 个会话"只在会话数达到 300 时才显示。— 会话很少时写这句话会让人困惑。— **判断错的代价**：没有。
- **Ruling M1-8**：审批卡的"以后自动允许"文案显示工具标签「名称」，请求里传的是原始工具名。— 原始名是内部哈希，用户看不懂。— **判断错的代价**：没有。
- **Ruling M1-9**：错误按来源分三类（send、run、stream）。连接中断（stream）时按钮是"重新连接"（重新加载会话），不是"重试"（重发输入）。— 在断线情况下重发输入，会让模型把同一个任务再做一遍。— **判断错的代价**：没有。

### B. 执行过程中的裁定（原样抄录自账本 Progress 里所有以"Ruling:"开头的条目，按 Task 标注出处）

- **Task 4**：评审的 3 条 Important 都修（F1 子 Agent 步骤按时间区间归属；F2 awaiting 匹配依次回退为"同名工具的第一个未完成步骤"和"转发名称对应的 call_agent 步骤"；F3 同一条消息里的多个调用按上一个调用的结果时间计算起点），另外修 6 条 Minor（F4–F9），清单见 task-4-fix1.md。— 后端是顺序执行工具的，审批发生在 tool_start 之前，参数会被规范化；这些都是真实场景，后面的 UI 直接依赖这个模型。— **判断错的代价**：没有。
- **Task 5**：两条 Important 都修（F1 增加订阅代次 epoch，reset 与 sent 时 +1，事件按代次过滤；F2 流在没有 run_finished 的情况下结束，按 streamLost 处理，并 reload 一次），另外修 7 条 Minor，并加上 pendingUser 来配合 Task 4 的 F9，清单见 task-5-fix1.md。— 这两个缺陷都会让会话页卡在"运行中"而无法恢复。— **判断错的代价**：没有。
- **Task 6**：进入插话模式时草稿超过 4000 字（计划本身的问题）：插话按钮和 Enter 都禁用，并提示"插话最多 4000 字（当前 N 字）"，不静默截断用户的输入。服务端本来就会用 400 拒绝，这里只是把失败提前告诉用户。— **判断错的代价**：没有。
- **Task 7**：每轮开头的 AgentByline 保持无衬线的 caption。— spec 规定衬线只用于"内容性的大标题"，署名只是一行小字说明；AgentChip 弹出卡片里的 Agent 名称已经用了衬线。— **判断错的代价**：没有，要改只动一个 class。
- **Task 8**：修 Important #1：Esc 只在 `!e.defaultPrevented && !e.isComposing` 时关闭分栏（计划本身的问题）。同时顺带修 5 条 Minor：新窗口外层页加 `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'">`，阻止资产自我导航外带数据；AssetFrame 注释改为如实描述（内联预览里 iframe 自我导航仍可发出请求，这是已有行为）；保存后刷新失败时 console.warn 并 toast "已保存，但列表刷新失败"；预填名称截到 80 字；design-lint 规则 5 改为按 iframe 逐个检查；artifact-sandbox 浏览器测试补上 assetWindowHtml 的断言（外层 0 个脚本、srcdoc 原样还原、内层 origin 为 null、opener 为 null、frame-src 阻止自我导航）。— 这是安全边界，加固的成本很低。— **判断错的代价**：没有。
- **Task 9**：修 Important #1（网络错误但运行已建好时 composer 残留原文 → 抽纯函数 `resyncOutcome(detail,input,status)`，三种结果 clear/keep/restore），顺带修 6 条 Minor（重连失败 toast、网络错误中文文案、查看者不显示"等你确认"提示条、`detectArtifact` useMemo、`useApprovalInView` 依赖收窄、rAF 取消），另加控制端两条（`.prose-chat` 列表符号、`composer.ts`→`composerMode.ts`）。清单见 task-9-fix1.md。— 补充说明 C 的本意就是"运行已建好时不重复发送"，残留原文 + 插话模式等于换了个入口重复发送。— **判断错的代价**：没有。
- **Task 11**：全部会话页每行 ⋯ 常驻可见（侧栏是悬停才显示），controller 只去掉无用的 group 类（单独提交）。— 整页列表空间充足，常驻按钮更易发现；侧栏空间窄才需要悬停显示。— **判断错的代价**：视觉上多一列图标，改成悬停显示只需两个 class。
- **Task 12**：走查第 5 步"展开后出现 landing-page-diagnosis"是空断言（折叠摘要里就有这个词，计划本身的问题）→ 改为断言"收起步骤"可见且展开前 `aria-expanded="false"`。— 空断言等于没测展开。— **判断错的代价**：没有。

### C. 其他记录在案的执行事实

- Task 8 与 Task 9 并行开发期间，工作区里曾短暂出现 Task 8 修复还未提交的改动；Task 8 的修复已提交（`a6490c5`），与 Task 9 的提交（`8f00cc7`）没有交叉。
- Task 10 的实现者和 M2 计划起草者都被 API 额度中断过；未提交的工作区改动和已写部分都保住了，通过 SendMessage 恢复后从断点继续。
- Task 12 的实现者在走查脚本里加了两处等待（点新对话后等首页标题；允许执行后等 composer 回到"发送"），避免时序竞态导致走查偶发失败。

---

## 已知后端问题（不属于本次 UI 范围）

来自 `docs/superpowers/specs/2026-09-28-ui-redesign-baseline.md` §8：

1. 删除 Agent 时，服务端检查引用只看 `providerId`、`skillIds`、`toolIds`、`mcpIds`，**不看 `subAgentIds`**。被别的 Agent 当作子 Agent 的 Agent 可以直接删掉，之后父 Agent 再保存会返回 404。
2. 删除资源时不会删除 `resource_versions` 里的记录：这张表没有外键级联，也没有清理逻辑。
3. `GET /resources/:id/versions` 不检查角色。

来自账本 Task 8：

4. **资产保存体积上限**：`POST/PUT /resources` 的请求体上限是 150KB（`server/api.ts` 的 `json(req, 150000)`），而资产最大可以到 1MB，所以手动保存超过约 150KB 的资产会返回 413。

---

## 遗留给 M2

### Task 13 本次逐屏对照发现的问题

无。逐屏比对（首页、会话运行中+审批、资产分栏、强调色五处用法）全部符合 mockup 和 spec，没有触发"最多修 5 个"的修复配额。

### 各 Task 顺延的 minor（deferred），按账本原样列出

- **Task 2**：`completeWithAgentModel`（真正调用模型的默认路径）没有测试覆盖，评审已人工对照 `testProvider` 核实；`sanitizeTitle` 只会去掉一次"标题："前缀。
- **Task 4**：提示没有位置锚点（只在运行中出现）；每个 `text_delta` 都会重建全部轮次（性能）；没有匹配步骤的 `toolResult` 被静默丢弃；只有图片的用户消息，文本为空；孙 Agent 转发来的事件被丢弃。运行中同一条消息里第 2 个及之后调用的耗时，在结果落库前约 180ms 内仍会累加；两次调用同一个子 Agent 时，子 Agent 内的审批标在最后一个 `call_agent` 上（应当标在第一个未完成的上）；同名工具的回退匹配优先于子 Agent 匹配，可能标错步骤（三者都不影响审批卡本身）。
- **Task 5**：审批超时后卡片会一直留到运行结束（Task 9 的会话页在决策返回 409 时移除卡片）。`streamLost` 没有带 epoch（理论上的竞态）；代理层干净地关闭空闲连接时走的是 F2 分支，不会自动重试；F6 依赖服务端与客户端的时钟差不超过 5 秒。
- **Task 6**：发送中时输入框没有禁用（Enter 已被吞掉，行为无害）；查看者模式不渲染任何按钮。
- **Task 7**：审批卡标题和参数 key 没有 `break-words`；"收起步骤"按钮没有 `aria-expanded`（注：Task 12 走查已改为断言"收起步骤"可见 + 展开前 `aria-expanded="false"`，但组件本身是否始终正确设置该属性未做穷举测试）。
- **Task 8**：~~内联预览里 iframe 的自我导航外带（已有问题，本站没有 CSP 头，无法在 iframe 外部阻止）~~ **已在终审修复轮推翻并修复**：前提不成立，`index.html` 加了 CSP meta（见附录 A）；新窗口 60 秒后刷新会失效；焦点在 iframe 内部时按 Esc 不会关闭分栏。
- **Task 9**：`ConversationPage.tsx` 389 行（F1 抽纯函数后不再拆 hook）；`SessionActionItems` 的 `exclude` 无单测；chunk >500kB 警告（已有问题）；F5 的 `artifacts` useMemo 依赖"`artifactId` 只由 `messages` 决定"的隐性约定（已用 eslint-disable 注释写明）。
- **Task 10**：HomePage/AgentPicker 无组件级测试（brief 只要求纯函数）；`?agent=` 指向尚未出现在 bootstrap 里的 Agent 时不会补选；所选 Agent 被删后 chosen state 保留旧值（渲染时已兜底）。
- **Task 12**：`audit:legacy` 的"查看者-会话页"改为空会话，丢了"查看者看已完成带工具卡的会话"的渲染覆盖，需要 M2/M3 补上；`style.css` 里的死代码（`.message*`/`.composer-box`/`.composer-send*`/`.empty`）留到 M3 删 `style.css` 时一并处理。

### M0 遗留、M1 未处理的项（供 M2 确认是否已解决或继续顺延）

- M0 报告"遗留给 M1"第 9 条提到的外壳交互细节（当前选中项悬停变浅、搜索框/新建工作空间输入框关闭不清空、禁用原因 tooltip 无键盘可达、`aria-label` 覆盖可见用户名、Spinner label 重复、`WorkspaceMenu` 用了 `rounded-[6px]`、后台轮询失败静默吞掉）——这些都在外壳（Task 7 M0）范围，M1 没有改动外壳交互本身，仍然存在，留给 M2/M3。
- M0 报告"遗留给 M1"第 10 条外壳与 mockup 04 的小差异（工作空间菜单缺一行说明文字、个人菜单名字/邮箱布局）——同样未在 M1 处理，留给 M2/M3。

---

## 给 M2 作者的注意事项

- **`composer.ts` 已改名为 `composerMode.ts`**：原因是同目录下 `Composer.tsx` 和 `composer.ts` 只靠大小写区分，在 macOS/Windows 上有解析风险（Task 9 修复第 1 轮 F9）。M2 如果要新增组件文件，注意避免与已有文件仅大小写不同。
- **`useRunStream.send` 的返回值是 `{ ok, status?, message? }`**：调用方需要按 `ok` 分支处理，`status` 用于区分 409（会话正在运行）等特定错误码，`message` 是给用户看的中文提示。不要假设它是 `void` 或抛异常。
- **`resyncOutcome(detail, input, status)` 的用法**：这是从 `ConversationPage` 抽出的纯函数，只有三种结果：两个条件返回 `clear`（这段输入已经落库；网络错误但服务端已有在途运行），一个条件返回 `keep`（409 且服务端有别的在途运行），其余默认返回 `restore`。它根据"网络错误但运行已建好"等场景决定 composer 草稿是清空、保留还是恢复。M2 如果调整发送失败的处理流程，应该复用这个函数而不是在组件里重新写分支逻辑，否则容易重新引入 Task 9 修过的"残留原文导致重复发送"问题。
- **`SessionActionItems` 的 `exclude` 参数**：用于在不同上下文里排除掉不适用的操作项。目前唯一的用法是会话页头的 `⋯` 菜单传 `exclude={["rename"]}`，因为会话页改名已经改成在标题上就地进行；侧栏行菜单和全部会话页行菜单不传。M2 如果要在新的地方复用会话操作菜单，通过 `exclude` 控制显示项，不要复制一份新逻辑。注意：这个参数目前没有单测覆盖（Task 9 minor deferred）。
- **会话页组件的复用方式**（为 M2 右栏的调试对话准备）：消息、步骤时间线、审批卡、提示、资产卡片都是 Task 7 拆出的独立组件（`src/features/conversation/` 下），`ConversationPage.tsx` 是把它们和 `useRunStream`/`buildTurns` 组装起来的容器。M2 如果要做右栏调试对话，建议直接复用 Task 7 的展示组件 + Task 5 的 `useRunStream`，而不是复用整个 `ConversationPage`（目前 406 行，还没有拆分成更小的 hook，账本记录的是 Task 9 完成时的 389 行，见下方"遗留给 M2"）。**这一条已过时**：终审修复轮已经抽出 `useConversation` 和 `<Transcript variant>`，`ConversationPage` 降到 134 行，M2 应改用附录 A 的接口。
- **走查脚本的结构**：`scripts/ui-walkthrough.mjs` 和 `scripts/ui-audit-legacy.mjs` 都是"启动生产构建 → 用 `playwright-core` + 系统 Chrome 走一遍页面 → 逐屏截图"的模式，用 `step(name, fn)` 包一层，失败时截图文件名加 `-失败` 后缀并把错误记进 `errors` 数组，脚本本身不会因为单步失败而崩溃，最后统一汇总。`apiCall(method, path, body)` 用 `page.evaluate` 在页面里发 `fetch`，会带上会话 cookie 和工作空间头，绕开 UI 直接调后端 API 造数据（比如 Task 8 用它建资产、Task 13 用它验证 walkthrough 里的工具资源）。M2 新增页面时应该复用这个模式而不是新写一套。

---

## 遗留给 M2/M3（补充说明 E 指定的三项，账本原话）

- `audit:legacy` 里查看者场景的覆盖面变窄了：Task 12 把"查看者-会话页"改成了空会话，丢失了"查看者看已完成、带工具卡会话"的渲染覆盖，需要在 M2 或 M3 补回来。
- `style.css` 里的死代码：`.message*`、`.composer-box`、`.composer-send*`、`.empty` 等选择器目前没有任何 DOM 使用，Task 12 按"宁可少删"的原则保留，留给 M3 整体删除 `style.css` 时一并清理。
- `vite build` 的 chunk 超过 500kB 警告：M1 结束时是 727.01 kB（gzip 220.94 kB），比 M0 结束时的 692kB 又增大了，属已知问题，还没有做代码分割。

---

## 没有验证到的

- 真实模型运行下的会话（多轮长对话、审批超时、断线重连的真实网络抖动）。走查和审计脚本都跑在演示模型（`isDemoAgent`）上，多轮场景的正确性依赖 Task 4/9 的单元测试和 controller 在实现阶段做的人工视觉复核，Task 13 没有重新单独验证。
- 深色模式和移动端适配：不在范围内（global constraints 明确排除）。
- 键盘专项操作：审批卡"以后自动允许"复选框、步骤展开折叠、资产分栏关闭等交互，只验证了鼠标/脚本路径，没有专门测试纯键盘操作。
- 真正触发 SSE 断线重试（4 次、间隔 800ms）的网络层行为：这条约束由 Task 5 的单元测试覆盖（模拟层面），Task 13 没有用真实网络抖动复现。

---

## 附录 A：M1 整分支终审与修复

### A.1 终审结论

整分支评审（3c5f4f0..2044877，opus，分五轮：纯函数与 hook、视图与页面、后端、安全边界、脚本/测试/样式）的结论是 **With fixes**：0 Critical、6 Important、11 Minor。报告准确性抽查：提交范围、测试数、裁定抄录都对得上，四处小偏差已在修复轮更正（`10dc370`）。

**Important（全部已修）：**
1. **I1**：审批卡按名字里第一个「 · 」猜子 Agent 来源，工具名或 MCP 服务名含「 · 」时会误标。→ 改用 `approval.agentId` 与会话 `agentId` 比较，找不到 Agent 时才退回按名字拆。
2. **I2**：会话加载遇到 404 以外的错误时一直停在骨架屏。→ 原地错误卡片 +「重试」（spec §14.2）。
3. **I3**：Markdown 外链图片自动加载，被提示词注入时是零点击的数据外发通道。→ 外链图片改成"外部图片 · …"链接，只内联 `data:`/`blob:`；`index.html` 的 CSP 加 `img-src 'self' data: blob:`。
4. **I4**：资产内联预览可以用自我导航外发数据。Task 8 推迟这一条时的理由（"没有 CSP 头所以挡不住"）不成立：`frame-src` 由嵌入它的文档检查，meta 形式即生效。→ `index.html` 加 `frame-src 'none'`，artifact-sandbox 浏览器测试读取真实 meta 验证。
5. **I5**：历史运行的失败、超时原因只在内存里，重新打开会话就没了，也没有「重试」。→ `buildTurns` 新增 `lastRun` 输入，failed 补错误项并可重试，cancelled/interrupted 补提示。
6. **I6**：SSE 读取循环和会话页编排没有测试，而 M2 要复用。→ 抽出 `runEvents.ts` 的 `readRunEvents`、`flows.ts` 的纯函数，用假 fetch 测试。

**Minor（全部已修）：** 外链在新标签页打开；自动命名在运行先结束时补一次刷新；"以后自动允许"之后刷新 bootstrap；就地改名不再闪回旧名；资产被删除后不再一直显示"正在载入"；审批卡稳定 key；删除 `ui/collapsible.tsx` 与多余导出；权限判断、取文本、会话徽标去重（`src/app/SessionBadges.tsx`）；分栏 Esc 监听稳定；Composer 去掉 `maxLength`，超长时禁用并提示，不再静默截断；报告四处偏差。

### A.2 修复轮与复审

- 修复提交：`6838b3e`（安全）、`7040f93`（会话编排抽取 + I1/I2/I5/M2–M6/M9）、`4e3d47c`（Composer）、`4ba3f32`（清理）、`10dc370`（报告）。测试 448 → 505。
- 限定范围复审（opus）：17 条全部 ADDRESSED；抽取被确认为纯搬迁，没有非预期的行为变化；`readRunEvents` 与原循环等价，epoch 过滤仍在；安全覆盖没有找到绕过（`HTTP:`、`//evil`、其他 scheme）。实现者自述的两处偏差被判为可以接受：
  - `readRunEvents` 的断线结果带原因（`{ outcome: "lost", reason: "retries" | "closed" }`），用来保住两种断线原来不同的提示文案；
  - 用户主动停止时服务端写的 error 是"用户停止了运行"，刷新后也会补出这条提示，与实时显示一致。
- 复审发现的遗留，由控制端直接修复（`42ff701`，测试 505 → 508）：
  - **N1**：运行在 accept 之前就失败（LaneBusy、接受失败）时，这一轮的输入没有落库，刷新后「重试」会重发上一轮的问题。→ `retryInputFor` 只在最后一条用户消息不早于这次运行时才用它；
  - 服务重启后标为 `interrupted` 的运行，刷新后同样补提示；
  - 协议相对的 `//host` 链接按外链处理，在新标签页打开。
- 复审中发现 `final-fix-report` 里"src 已经没有别的 `role !== "viewer"`"一句不实：旧的 `Dashboard.tsx`、`Resources.tsx` 里还有。这两个文件分别由 M2、M3 删除。

### A.3 终审相关的裁定

- **Ruling**：6 条 Important 与 11 条 Minor 全部修复，并把评审给 M2 的复用建议并入本轮：抽出 `readRunEvents`、`useConversation`、`Transcript`（variant page | panel）、独立的 `useApprovalInView`，给 Composer 加 `sendLabel`。— M2 右栏要复用会话编排；I2/I5/I6 本来就改这些代码，先抽后修比 M2 里边复用边改风险小。— **判断错的代价**：本轮改动面大，M2 计划的 Task 8 需要按新结构重写（已重写）。
- **Ruling**：推翻 Task 8 的推迟项"内联预览自我导航外发无法阻止"，`index.html` 加 `frame-src 'none'; img-src 'self' data: blob:`。— 安全边界，前提错误，修复成本低。— **判断错的代价**：将来如果应用需要外链图片或 iframe，需要放宽这条 meta。
- **Ruling**：终审 "Declined to judge" 的 12 条全部同意不做：全部会话页只按会话名搜索；资产卡片不显示版本号；`interrupted_effects` 显示为提示条；强制推理模型在 `maxTokens: 32` 下可能不命名；决策接口 `resumed:false` 无提示；资产 iframe 里 WebRTC/DNS 预解析一类 CSP 管不到的通道；`withCsp` 导致的怪异模式渲染；`api.ts` 把非 JSON 错误当网络错误；"N 轮"按模型轮次累计；48px 与 50px 页头高度差；`Segmented` 不支持方向键；别处发起的运行要到 409 才感知。— 理由都是 spec 明文规定、属于计划层取舍，或者超出本次范围。— **判断错的代价**：各条影响都小，需要时单独立项。
- **Ruling**：复审遗留 N1 与两条 Minor 由控制端直接修复，不再派第二轮修复。— 都是一行级别的改动，附测试。— **判断错的代价**：没有。

### A.4 给 M2 的接口（以此为准，替代上文"给 M2 作者的注意事项"里关于会话页复用的描述）

- `useConversation({ sessionId, data, refresh })`，241 行。返回：
  - 状态：`status`（`"loading" | "ready" | "notFound" | "error"`）、`loadError`、`detail`、`session`、`title`、`agent`、`canEdit`、`live`；
  - 渲染数据：`transcript`（原样展开给 `<Transcript>`）、`composer`（原样展开给 `<Composer>`，`onUnarchive`、`sendLabel` 由调用方补）；
  - 动作：`retryLoad()`、`send(input)`（失败时自动重新同步）、`setDraft`、`rename(name)`、`reconnect()`。
- `<Transcript variant="page" | "panel" activeArtifact? onOpenArtifact {...transcript} />`：panel 随父容器宽度；滚动容器由调用方提供，`useStickToBottom`、`useApprovalInView` 挂在那一层。
- `Composer` 的 `sendLabel?` 用于"保存并发送"。
- 窄栏放不下 56% 的资产分栏，打开资产用 `openAssetWindow` 或自做浮层。
- 自动允许成功后 `useConversation` 会调用 `refresh()`；编辑器要靠三方合并把新的 `autoApprove` 合进草稿，否则整份 PUT 会覆盖白名单（服务端只在 auto-approve 接口里合并）。

### A.5 已知后端问题（补充）

在"已知后端问题"一节的基础上补充一条（不在本次范围，未修）：

- 审批等待中服务端被强杀（SIGKILL）后重启，同一会话的下一次运行一直处于 running，只有一个 `run_started` 事件，前端一直显示"正在思考…"。只用 API 也能复现。相关代码在 `server/studio/wiring.ts` 的 `acceptPromptWithLaneBusyRecovery` 一带。

### A.6 测试数量

M1 开始时 351 → Task 12 之后 448 → 终审修复轮 505 → 复审遗留修复 508，全部通过，0 跳过。
