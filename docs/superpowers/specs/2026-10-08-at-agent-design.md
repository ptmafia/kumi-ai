# 会话里 @ 点名 Agent 设计（composer 第 3 条）

日期：2026-10-08　状态：待用户确认（确认后直接写计划并执行到底；系统未上线，不做向前兼容）

相关：[输入框与指定执行](2026-10-08-composer-design.md)（§3 是本文的题目，§2 定了 `@` 选择器预留「Agent」分组、底栏的「当前 Agent」是接入点）、[会话内交互界面](2026-10-08-interactive-ui-design.md)（`ask_user` / `show_card`、审批与提问的转发）、[评估](2026-10-07-agent-eval-design.md)、[资产模型](2026-10-07-asset-model-design.md)、`docs/ARCHITECTURE.md`「子 Agent 与会话分支」「会话里 @ 资产」。

评审标准：是否最大化用上 pi-agent-core harness 的能力。

---

## 0. 一句话结论

**推荐语义：这一条消息交给被 @ 的 Agent 回答。** 它在**当前会话的主 lane 上**以自己的配置（指令、模型、推理深度、工具、技能、记忆、子 Agent）跑一次**顶层运行**，读得到整段会话，回答直接进主转录、标明是谁答的；下一条没 @ 的消息仍由会话的主 Agent 回答，主 Agent 也看得到刚才那段回答。会话归属、主 Agent 都不变。

这条路几乎全是现成能力：harness 按会话缓存、每次运行按 runId 从运行注册表解析系统提示词 / 工具上下文 / 审批 / 生成参数（`run-context.ts`），每次运行都把 main lane 的模型、推理深度、激活工具对齐到「这次运行的 Agent」（`wiring.ts`）。`runWithHarness(ctx, agentId, sessionId, …)` 本来就把 Agent 与会话分开传——今天只是 API 层固定传了 `session.agentId`。

---

## 1. 语义：三种做法的比较

### 1.1 三个选项

| | (a) 本条交给它回答（推荐） | (b) 换掉会话的主 Agent | (c) 主 Agent 把它当子 Agent 调 |
|---|---|---|---|
| 谁回答 | 被 @ 的 Agent（下称 Y）直接回答这一条 | Y，之后一直是 Y | 主 Agent（下称 X）决定是否、如何调 Y，再自己转述 |
| 看到什么 | 整段会话 + 这一条 | 整段会话 | 只看 X 写给它的任务（子 lane 从根建，不继承历史） |
| 结果在哪 | 主转录，Y 署名 | 主转录 | 挂在 X 的 `call_agent` 步骤下，X 再写一遍 |
| 跑在哪 | main lane，一次顶层运行，配置是 Y 的 | main lane | `sub:<runId>` lane |
| 用量 | 一次 Y 的运行 | — | X 的运行 + Y 的子运行，X 还要再读一遍 Y 的输出（多花一份） |
| 前提 | 发送人能用 Y | 发送人能用 Y | Y 必须绑定为 X 的子 Agent（或另开「临时子 Agent」口子） |
| 和现有规则 | 不改会话归属 | 违反「会话建好后不能换 Agent」（`AgentBadge` 注释）；会话列表、评估、确认方式的编辑权限都按 `sessions.agentId` 算，换了全乱 | 已有：用户直接说「让 Y 帮忙」就是这个 |

### 1.2 别的产品怎么做（按公开文档与界面，细节可能已变）

| 产品 | 做法 | 对我们的启发 |
|---|---|---|
| ChatGPT 的 @GPT | 对话里 @ 一个 GPT，它读得到整段对话、直接回答；输入框上方显示「正在和 X 对话」，之后的消息默认继续发给它，点 × 回到默认 | 「一条一个回答者、带上下文、署名」好用；**发送后保持选中**降低连续追问的成本 |
| Claude Projects | 没有 @ Agent；项目 = 共享指令 + 知识；对话中途可以换模型，历史整段带过去 | 中途换配置、历史照带，是模型层本来就支持的 |
| Slack / Teams 的机器人提及 | 消息里 @ 机器人，机器人以自己的身份在原处回复；Slack 机器人另有权限才能读整串历史，Teams 默认只收到点名的那条；一条消息 @ 多个机器人时各自独立回复，顺序不定 | 多个 @ 同时回答会乱（顺序、互相看不见）；回复要署名 |
| VS Code Copilot Chat 的 participant（@workspace 等） | 一条消息只能有一个 participant，回复标名字与图标；participant 默认只拿到自己参与过的历史 | 一条一个；是否给全部历史是个取舍点（§3.1） |
| Cursor | `@` 只用来加上下文（文件、文档、网页）；换 Agent / 模式在下拉里；子 Agent 由主 Agent 自己调 | 「@ 资产」和「换谁回答」分开，`@` 里两组要区分清楚 |

### 1.3 推荐 (a) 的理由

1. **贴合营销团队的用法**：「上面这版文案，@品牌审核 看一下」「@投放分析 用上面的数据出个结论」——要的是另一个专门的 Agent 直接接手这一步，并且看得到上面的东西。(c) 要求事先绑定、还要经主 Agent 转述；(b) 会把会话的归属与评估全打乱。
2. **最大化用上 harness**：一个会话一个 `AgentHarness`、一条 main lane，换的是「这次运行的配置」：`lane.setModel` / `setThinkingLevel` / `setActiveTools`（每次运行都已在对齐），系统提示词与工具上下文按 runId 解析，审批钩子按 runId 判定，`Models` 目录本来就能注册多个 Agent 的模型（`extraAgents`）。会话树、分支、重新生成、插话队列、compaction、崩溃恢复、多实例、telemetry 都不用另做。Y 自己的子 Agent 照常在 `sub:` lane 上跑。
3. **协作自然发生**：Y 的回答在主转录里，X 下一轮直接能用；会话的沙箱（按 `workspaceId/sessionId`）也是同一个，X 生成的文件 Y 读得到。
4. **和 (c) 不冲突**：用户仍可以让 X 去调已绑定的子 Agent；(a) 是「人点名」，(c) 是「Agent 自己决定」。

---

## 2. 交互

> **2026-10-09 改版（方案 A，用户确认）**：「@ 一个 Agent」与「换 Agent」分开画。下面 §2.1–§2.3 里「底栏的谁来回答」「发送后保持选中」「首页 @ 选 Agent」已被取代，以文末实现记录「方案 A」为准：会话的 Agent 在页头（「与 X」，无 ⌄，点开小卡片）；点名是输入框文字开头的「↪ Y ×」+ 上方一行；发送后改回主 Agent，↑ 连同点名取回；首页 @ 只列资产，选 Agent 在「开始新会话 · 和 [X ⌄] 聊」。服务端语义（§3–§5）不变。

### 2.1 入口

- **输入框打 `@`**：选择器分两组，上面「Agent」、下面「资产」（composer 设计 §2 预留的分组）。
  - 「Agent」组：发送人能用的 Agent（§3.3），不含当前主 Agent 与构建助手（应用 / 集成构建助手）。没输入查询词时列最近 @ 过的（本机，和资产的「最近使用」同一种存法）+ 团队常用（bootstrap 的 `popularAgentIds`），最多 5 个；有查询词时客户端匹配（`shared/match.ts` 的 `searchItems`，拼音 / 假名 / 打分；Agent 摘要已在 bootstrap 里），最多 5 个。
  - 「资产」组照旧走服务端搜索。
  - 行的样子：Agent 用彩色头像（`AgentAvatar`）+ 名字 + 一行说明（截断）；资产用类型图标。两组之间有组标题，键盘 ↑↓ 跨组连续移动，Enter / Tab 选中，Esc 关。
  - 没有可用的其他 Agent 时，「Agent」组不出现（不显示空组）。
- **底栏的 Agent 位置**（现在只读的 `AgentBadge`）改成按钮：点开只列 Agent 的同一个选择器，标题「谁来回答」。
- **「+」菜单**加一项「请其他 Agent 回答」，打开同一个选择器。
- **首页**：首页还没有会话，`@` 选 Agent 等于在底栏选「用哪个 Agent 开始」（首页本来就能切换），不产生「点名」。

### 2.2 选中后怎么显示（推荐放在底栏，不放标签行）

- 底栏的 Agent 位置换成 Y：头像 + 名字，强调底色，右侧一个 ×（读屏名「改回由「X」回答」），悬停：「这条消息由「Y」回答」。
- 输入框提示语换成「给 Y 发消息，@ 引用资产，/ 使用技能或模板」。
- 标签行（`/` 技能、`@` 资产、附件）不放 Agent：标签行是「这条消息带了什么」，底栏是「谁来回答」，各管一件事，不在两处重复同一个状态。
- 打 `@` 选 Agent 后，文本框里的「@查询词」删掉（与选资产一致）。
- 再选另一个 Agent = 替换。一条消息只有一个回答者（§2.4）。
- **发送后保持选中**（参考 ChatGPT）：连续追问 Y 不用每次再 @；底栏一直显示 Y 与 ×，提示语也一直是「给 Y 发消息」。离开会话或刷新后回到主 Agent。服务端不记这个状态，每条消息自己带「谁回答」。
- `/` 的列表跟着回答者走：选了 Y 后列 Y 的模板与已绑定技能（服务端本来就按传入的 Agent 校验技能与模板）。推理深度按 Y 的模型显示（Y 的模型不支持推理就隐藏）。确认方式见 §3.4。

### 2.3 转录里怎么标明是谁答的

- 用户气泡：消息上方一个小标记「@ Y」（头像 + 名字，和引用标签同一种灰底小标签），看不到 / 已删除的 Agent 显示灰色，名字取运行快照里的。
- 回答：每一轮回答上方的署名（`AgentByline`）现在固定用会话的 Agent，改为**按这次运行的 Agent**（运行行新增 `agentId`，见 §5）。Y 的回答署名 Y；运行中的那一轮从 `run_started` 事件拿。
- Y 运行里的审批卡、提问卡、卡片：来源写 Y（`ApprovalCard` 的 `approvalOrigin` 已经是「不是本会话的 Agent 就显示来源」，审批记录的 `agentId` 是运行的 Agent，Y 的运行自然显示 Y，不用改）。Y 调自己的子 Agent 时，子步骤照旧挂在 Y 的 `call_agent` 步骤下。
- 页头仍显示主 Agent；会话列表、侧边栏「最近」不变。

### 2.4 一条消息最多 @ 一个 Agent（推荐）

1. **会话同时只能有一次运行**（`sessions.activeRun` 会话锁；main lane 一次一个操作）。多个 Agent 只能排队一个个答，后答的看得到先答的，结果依赖顺序，用户很难预期。
2. **署名与评估要求一一对应**：一次运行 = 一个 Agent，评估、费用、审计都按它记。
3. **费用可预期**：长会话里每多一个回答者就多付一遍整段上下文（§4.7）。
4. 真要多个意见，连发两条（各 @ 一个）就行；「让 A、B 依次看」这种编排是主 Agent 用 `call_agent` 的事。

服务端接口就是单个 `agentId` 字段，不存在「多个」的形态。

### 2.5 运行中

- 运行中输入框发的是插话（`steer` / `followUp` / `nextRun`），插话进入**正在运行的那个 Agent**。
- 运行中不能选别的回答者：底栏 Agent 按钮不可点，`@` 选择器里「Agent」组不出现，提示「当前运行结束后再请其他 Agent 回答」。
- 「排到下一轮」（`nextRun`）接力发起的新运行由**主 Agent** 回答（现在用的是刚结束那次运行的 Agent，要改成 `session.agentId`），规则统一为「没 @ 的消息都由主 Agent 回答」。

---

## 3. 上下文与权限

### 3.1 Y 看得到什么（推荐：整段会话）

- **主分支上的全部历史**（超过阈值时是 compaction 摘要 + 近期原文）+ 这一条消息（含这一条的 `@` 资产引用块与附件块）。
- **会话的引用范围**：`read_reference` / `search_references` 按会话编译，Y 照常能读范围内的资产，每次调用按发送人的权限复查（与现在一致）。
- **会话的附件与沙箱**：Y 开了沙箱工具时用的是同一个会话沙箱，附件、X 写的文件都在。
- 不推荐「只看这一条」：那要么走 `call_agent` 的子 lane（结果不进主转录，X 下一轮看不到），要么另开会话，都失去了「接着上面做」的价值。以后真有需要，可以加一个「不带历史」的选项，用 `createAt: null` 的独立 lane 实现（§8 不做）。

**模型怎么知道历史里哪段是谁写的**：`@` 的用户消息开头加一个点名块（与引用块、附件块同一种写法，前端剥掉后显示成 §2.3 的小标记）：

```
<mention agent="品牌审核" id="ag_…">这一条由「品牌审核」回答。</mention>
```

再在系统提示词里加一节（只在需要时出现，`buildSystemPrompt` 加参数）：

- Y 被点名时：「你是被用户点名来回答这一条的，这个会话的主 Agent 是「X」。历史里的回复多数是 X 写的；带点名块的用户消息之后的回复，是被点名的那个 Agent 写的。只回答点名你的这一条，用你自己的工具与技能。」
- X 的会话里出现过点名时：「这个会话里用户点名过别的 Agent；带点名块的用户消息之后的回复不是你写的，可以引用，但不要当成你自己的承诺。」

不选 harness 的 `transform_context` 钩子去改写历史里的助手消息（给每条加「[Y]」前缀）：改写带推理签名的助手消息有被模型服务拒绝的风险，而且每次请求都要重算；点名块写一次、随会话持久化，分支 / 重新生成 / 导出都自然带着。

### 3.2 用谁的权限跑

与普通运行完全一样：**发送人的身份**（`ctx` = 发送人；配置类资产用运行内部的免检读取 `trusted`）。

- 系统集成按 `credentialScope`：`user` 用发送人自己的凭据，`workspace` 用工作空间凭据。
- 引用、附件按发送人的权限校验与复查。
- 记忆：Agent 级记忆按用户隔离，读写的是**发送人在 Y 上的记忆**；工作空间级记忆按 Y 的绑定。
- 发送前还要满足：对会话有编辑权限（`ownSession(…, "edit")`，现在发消息的同一条）、角色成员以上（`requireRun`）。

**关于「拿别的 Agent 的历史来跑」**：外部调用（`POST /agents/:id/runs`）现在明确拒绝「会话不属于这个 Agent」（安全审查 C2），理由是限定了 Agent 的 API Key 不应借别的 Agent 的会话读到历史。会话页的 @ 不同：发送人本来就看得到整段会话，是他自己决定把这段上下文交给 Y（Y 的工具可能把内容发到外部系统，这与他把历史复制进一个 Y 的新会话没有区别）。所以 C2 对外部调用保持不变，会话页放开，并写审计（§3.7）。

### 3.3 能 @ 哪些 Agent（草稿 / 已发布）

服务端按发送人逐条校验，选择器按同一规则过滤：

1. 发送人看得到 Y（资产权限）。
2. Y 已发布；草稿只有对 Y 有编辑权限的人能 @（与「草稿 Agent 只有能编辑它的人能开会话」同一条规则，`api.ts` 建会话处）。成员只能 @ 已发布的。
3. 不是构建助手（`workspaces.settings` 的 `appBuilder` / `integrationBuilder`）。
4. 会话类型是 `conversation`。调试会话（Agent 编辑页的调试栏，专测一个 Agent）、评估、应用、外部调用的会话都不能 @。
5. 不能 @ 会话的主 Agent 自己（选择器里不列；接口收到时按没 @ 处理）。
6. Y 的模型连接要能用（现有的发送前检查：没设 API Key → 400）。

Y 之后被改回草稿、删除、取消分享：已经写进会话的回答不变；对那条消息「重新生成」时重新校验，失败给出「改由「X」回答」的操作（§4.6）。

### 3.4 确认方式（推荐：会话设了用会话的，没设用 Y 自己的）

- 会话设置了确认方式（`sessions.approvalMode`）时以它为准——它本来就作用于「这个会话里的所有运行」，Y 的运行与其委派链一致（`approval-mode.ts`、`soloModeFor` 现在就按会话行判定）。
- 会话没设置（跟随 Agent）时，跟随**这次运行的 Agent，也就是 Y** 的 Solo / 沙箱确认开关。这是 `soloModeFor` 对顶层运行的现有行为（顶层运行的委派链顶层就是它自己），不用改判定逻辑。
- 理由：Y 的编辑者给 Y 设的确认方式就是 Y 的设计（比如一个只出报表的 Agent 开了 Solo）；要统一管住整段会话，用会话级设置。
- 界面：会话没设置、而 Y 的实际确认方式与 X 不同时，底栏确认方式按钮显示 Y 的实际值，悬停写「这条按「Y」的设置：全自动」。改确认方式仍要求能编辑**主 Agent**（现有规则不变）。
- 备选（不推荐）：取 X 与 Y 中更严格的。更安全，但让 Y 的行为在不同会话里不一致，评估也难解释。

`ask_user` 的可用性按这次运行判定（交互界面设计 §3.1）：Y 的运行是会话里的顶层运行，有人在场，除非实际确认方式是全自动 Solo。

### 3.5 工具、技能、记忆、子 Agent：全用 Y 的

- 工具：Y 绑定的工具、MCP、系统集成、内置工具（技能加载、记忆、沙箱、`call_agent` 等）按 Y 的配置编译；main lane 的激活工具对齐到 Y 的（现有每次运行对齐的逻辑）。
- 技能：Y 绑定的 + 按 Y 的开关提供的内置技能；`/` 临时使用的技能照常只对这一条生效。
- 交互卡片：按 Y 的 `interactiveUi` 开关。
- 子 Agent：Y 的 `subAgentIds`，委派链从 Y 开始算深度。
- 引用工具：按会话编译（§3.1），与 Agent 无关。
- 模型、推理深度、温度、maxTokens、轮数上限、运行时间上限、确认等待时间：全是 Y 的。

### 3.6 用量与费用

- 这次运行的 token 与费用（`runs.cost`）记在 Y 名下：运行行新增 `agentId`，按 Agent 的统计（bootstrap 的 `agentRuns7d`、评估的「运行记录」挑选、质量页）一律按 `runs.agentId` 算，不再经 `sessions.agentId` 推。
- 会话自己的用量仍是会话里所有运行之和。
- 按人的用量、租户计费不在本版范围（`ARCHITECTURE.md` 已写明），不新增。

### 3.7 审计与追踪

- 每次 @ 写一条操作审计 `agent.mention`：发送人、Y、会话、运行、主 Agent（与 `skill.adhoc` 同一种写法）。理由：这是会话内容流向另一个 Agent（及其工具）的唯一入口。
- `kumi.run` 根 span 的 `agentId` / `agentName` 已经是这次运行的 Agent；加 `mainAgentId` 与 `mentioned: true` 两个属性。
- `run_started` 事件加 `agentId`、`mentioned`（已有 `agentName`）。

---

## 4. 与现有能力的关系

### 4.1 harness 实例与模型目录

会话级 harness 的 `Models` 目录只注册了「主 Agent + 可达子 Agent」的模型，`configHash` 也只覆盖这些。Y 的运行要：

1. 把**这个会话里回答过的 Agent**（会话里顶层运行的 `agentId` 去重）与这次的 Y 都加进 `extraAgents` 和 `configHash`。这样第一次 @Y 时重建一次，之后 X、Y 交替不再反复重建。
2. compaction 阈值取这些 Agent 的模型上下文窗口里最小的（保守：小窗口的 Y 不会被大窗口的 X 留下的长上下文撑爆）。
3. 其余（`setModel` / `setThinkingLevel` / `setActiveTools`、`setTools`、`setResources`）沿用每次运行的对齐逻辑，不加代码。

**实施第一步先做验证（spike）**，以脚本化的假模型服务为主，有条件时用真实连接复核：
- 跨服务商切换（OpenAI 兼容 ↔ Anthropic 协议）后历史里的推理块、工具调用 id 是否被 pi-ai 正确转换；
- 历史里有 Y 没有的工具调用时，各协议是否接受（有的服务要求「历史带工具块时请求里必须声明工具」）；不接受就在 `before_payload` 里按 harness 的消息转换补齐，或给出明确错误；
- compaction 在切换后按新阈值触发。

### 4.2 交互卡片与提问（`ask_user` / `show_card`）

按 Y 的开关与这次运行的可用性；问题卡、确认卡来源写 Y；回答与审批要求对会话有编辑权限（交互界面设计 §16 第 2 条），与谁是回答者无关。交互界面设计尚未实现，实现时 `uiAvailability` 读的是这次运行的 Agent，本设计不需要额外处理。

### 4.3 审批

钩子按 runId 反查运行注册表，拿到的就是 Y 的配置与审批名单（`autoApprove`）；等人超过 1 分钟的站内通知发给发起人（不变）。侧栏「等你处理 N」（原「待确认 N」）、运行状态条的计数不变。

### 4.4 运行状态条

不变（统计的是这次运行的步骤、失败、待处理项）。运行中的署名已经在转录里显示 Y，状态条不再重复写名字。

### 4.5 评估

- 自动评估：运行结束钩子已经传 `agent.id`（= Y），Y 开了自动评估就按 Y 的抽样评，X 的不会算进它。
- 「运行记录」评估：挑某个 Agent 的运行改为按 `runs.agentId`；X 的评估不含 Y 的回答，Y 的评估包含它在别的会话里被 @ 的回答。权限规则不变（对 Y 有管理权限的人评它的全部运行，看不到的会话只显示分数）。
- 评估输入（`server/evals/records.ts`）：用户输入剥掉点名块；多轮上下文的处理与现在多轮会话里的普通运行一样。
- 评估集用例不涉及 @。

### 4.6 分支、重新生成、编辑重发

- 「谁该回答这条」以**用户消息里的点名块**为准，「谁实际回答了」以 `runs.agentId` 为准。
- 重新生成：从那条用户消息重发，回答者沿用点名块里的 Agent（没有就是 X）；Y 不可用时 409 + `code: "agent_unavailable"`，界面给「改由「X」回答」（重发时去掉点名块）。
- 编辑重发：编辑框里底栏显示原来的回答者，可以换或 × 掉；`POST /sessions/:id/resend` 增加 `agentId`（`null` = 主 Agent，不传 = 沿用）。
- 兄弟分支切换、标签、会话树读取：都在 main lane 上，不变。

### 4.7 费用提示（不做界面，写进文档）

长会话里 @ 一个 Agent 要按 Y 的模型价格付一遍整段上下文，而且切换系统提示词与模型会让两边的提示缓存都失效。`docs/` 里写明；第一期不在界面上提示。

### 4.8 其他

- 外部调用、应用的 `agents.chat`：不支持 @（§8）。
- 会话分享给别人继续：对方按自己的权限能 @ 的 Agent。
- 多实例：Y 的运行就是一次普通顶层运行，运行归属、心跳、命令轮询、审批轮询都不变。

---

## 5. 数据模型、接口、事件

### 5.1 数据库（三库，一个迁移 `RunAgent`）

写法沿用 `1758000028700-SessionApprovalMode.ts`（三方言分支、先查存在、可重复执行），编号按实施时 main 上最新的顺延。

| 表 | 变更 |
|---|---|
| `runs` | 加 `agentId`（mysql `VARCHAR(64)`，sqlite / pg `TEXT`）；加索引 `idx_runs_agent (workspaceId, agentId, createdAt)`。回填：顶层运行取 `sessions.agentId`（一条 `UPDATE … SET agentId = (SELECT …)`），子运行逐行从 `snapshot` 的 `id` 取（JS 分批）；取不到的写 `''`。回填后实体里 `nullable: false`，所有插入（顶层、`call_agent`、评估、应用）必须写 |

不新增表：会话的「主 Agent」仍是 `sessions.agentId`；「这次是被点名的」= `runs.agentId ≠ sessions.agentId`，不另存列。`AgentConfig` 不加字段。`docs/DATABASE.md` 迁移列表补一条。

### 5.2 接口

| 方法 | 路径 | 变更 |
|---|---|---|
| POST | `/sessions/:id/runs` | 增加 `agentId?`：这条由哪个 Agent 回答。等于主 Agent 时按没传处理；不满足 §3.3 → 404 / 403 / 409，带 `code: "agent_unavailable"`（看不到、已删除）、`"agent_draft"`、`"mention_not_allowed"`（会话类型不允许或运行中） |
| POST | `/sessions/:id/resend` | 增加 `agentId?: string \| null`（§4.6） |
| GET | `/sessions/:id` | `runs[]` 每项加 `agentId`、`agentName`（快照里的名字，Agent 删了也能显示）；用户消息照旧返回原文，前端剥点名块 |
| GET | `/runs/:id` | 加 `agentId` |
| GET | `/bootstrap` | 不变（Agent 摘要已带状态与权限，选择器在客户端过滤） |
| POST | `/agents/:id/runs` | 不变，C2 规则保留 |

### 5.3 事件

- `run_started` 加 `agentId`、`mentioned`。
- 其余不变（审批、提问事件里已有来源 Agent 的字段，按运行的 Agent 填）。

### 5.4 共享代码

- `shared/mention.ts`：点名块的生成、解析、剥离（前端显示、评估输入、重发都用），与 `shared/references.ts` 同一种写法；剥离顺序：先附件块、再引用块、再点名块。
- `buildSystemPrompt` 加一个可选参数（§3.1 的两节）。

---

## 6. 前端改动

- `ComposerPicker` / `ReferencePicker`：`@` 列表加「Agent」组（客户端匹配），组标题，跨组键盘。
- `AgentBadge` → 「谁来回答」按钮 + 选中态（强调底色、×、悬停说明）；名字任何宽度都显示（截断、名字长时至少 3 个字宽，全名在悬停与读屏里——第三轮真实模型走查发现 420px 宽时只剩头像看不出是谁）。
- `Composer`：回答者状态、提示语、`/` 列表与推理深度按回答者取配置（`GET /resources/:id` 按需取 Y 的完整配置）、运行中禁用。
- outbox、重试：带上 `agentId`。
- `Transcript` / `Messages`：用户气泡的「@ Y」标记；署名按运行（`ApprovalCard` 来源已按 Agent 判断，只补测试）。
- 编辑重发：编辑框显示并允许改回答者。
- 错误：`agent_unavailable` / `agent_draft` / `mention_not_allowed` 的人话提示（§7）。

---

## 7. 文案与 i18n

中文源文案（英、日照 `docs/copy-style.md` 写，进 `shared/i18n/locales/{en,ja}/`，`tests/i18n.test.ts` 检查）：

| 位置 | 中文 | English | 日本語 |
|---|---|---|---|
| 选择器分组 | Agent | Agents | エージェント |
| 选择器标题（从底栏打开） | 谁来回答 | Who answers | 回答するエージェント |
| 「+」菜单 | 请其他 Agent 回答 | Ask another agent | ほかのエージェントに聞く |
| 底栏悬停 | 这条消息由「{name}」回答 | {name} will answer this message | このメッセージには {name} が回答します |
| × 读屏名 | 改回由「{name}」回答 | Switch back to {name} | {name} に戻す |
| 提示语 | 给 {name} 发消息，@ 引用资产，/ 使用技能或模板 | Message {name}, @ to reference assets, / for skills or templates | {name} にメッセージ。@ でアセットを参照、/ でスキルやテンプレートを使用 |
| 运行中 | 当前运行结束后再请其他 Agent 回答 | Wait for the current run to finish to ask another agent | 実行が終わってから、ほかのエージェントに聞いてください |
| 确认方式悬停 | 这条按「{name}」的设置：{mode} | This message uses {name}'s setting: {mode} | このメッセージは {name} の設定に従います：{mode} |
| 错误 | 你没有使用「{name}」的权限，或它已被删除 | You don't have access to {name}, or it was deleted | {name} を使う権限がないか、削除されています |
| 错误 | 「{name}」还是草稿，发布后才能请它回答 | {name} is a draft. Publish it to ask it here | {name} は下書きです。公開すると、ここで聞けます |
| 错误 | 这个会话里不能请其他 Agent 回答 | You can't ask another agent in this conversation | この会話では、ほかのエージェントに聞けません |
| 重新生成失败时的操作 | 改由「{name}」回答 | Ask {name} instead | {name} に回答させる |
| 署名悬停 | 由你点名回答 | Asked by you | あなたが指名 |

服务端写进点名块与系统提示词的句子是给模型看的，中文写（模型按用户语言回复），不进字典。

---

## 8. 不做

- 换掉会话的主 Agent；会话中途「转交」。
- 一条消息 @ 多个 Agent；多个 Agent 自动轮流讨论；Y 再去 @ 别的 Agent（Y 要协作就用自己的子 Agent）。
- 主 Agent 自动决定该谁回答（路由）——那是 `call_agent`。
- 「只看这一条、不带历史」的点名。
- 运行中换回答者、插话里 @。
- 调试、评估、应用、外部调用会话里的 @；外部调用接口的 `agentId`。
- Agent 上的「允许被 @」开关（构建助手按规则排除，其余能看到、能用的都能 @）。
- 会话页头的「参与的 Agent」列表、会话内按 Agent 的用量拆分、费用提示。
- 逐条换模型（模型属于 Agent 配置，composer 设计已定）。

---

## 9. 文档

- `README.md`：功能列表加「会话里请其他 Agent 回答」。
- `docs/ARCHITECTURE.md`：新增一节「会话里 @ Agent」（main lane 上的顶层运行、配置按运行解析、模型目录与 compaction、点名块、确认方式、`runs.agentId` 的统计口径）；「一次运行」第 1 步写明 Agent 可以不是会话的主 Agent；「子 Agent 与会话分支」补一句与点名的区别；费用说明（§4.7）。
- `docs/API.md`：`/sessions/:id/runs` 与 `/resend` 的 `agentId`、错误码、`runs[].agentId`、`run_started` 字段、C2 规则仍只针对外部调用。
- `docs/DATABASE.md`：迁移 `RunAgent`。
- `docs/ui-patterns.md`「输入框」：底栏第二项是「谁来回答」，选中态与 ×；`@` 选择器的两组。
- `docs/copy-style.md` 术语表：「请其他 Agent 回答 / Ask another agent / ほかのエージェントに聞く」。
- `docs/superpowers/specs/2026-10-08-composer-design.md` §3 链到本文，并在「实现记录」后补实现记录。

---

## 10. 测试

### 10.1 单元（`node --test`）

- `shared/mention.ts`：生成、解析、剥离；和引用块、附件块同时存在时的剥离顺序；伪造的点名块（用户自己打的）不被当真——服务端只认自己写的（发送时先剥掉用户文本里的同名标签）。
- 选择器：Agent 组过滤（草稿、构建助手、主 Agent、看不到的）、拼音 / 假名匹配、跨组键盘。
- 确认方式：会话设置 / 未设置 × X、Y 各种开关的实际值。
- 统计口径：`agentRunCounts`、`pickRecords` 按 `runs.agentId`。

### 10.2 集成（`tests/*.test.ts`，演示模型 / 脚本化假模型服务，记录每次请求体）

- @Y：请求体里系统提示词是 Y 的（含「被点名」一节）、工具是 Y 的、模型与推理深度是 Y 的；历史里有前面 X 的问答；回答进主分支，`runs.agentId = Y`。
- 下一条不 @：回到 X 的系统提示词、工具、模型，且看得到 Y 的回答与点名块、系统提示词有「点名过别的 Agent」一节。
- harness：第一次 @Y 重建一次，之后 X / Y 交替不重建；compaction 取最小窗口；Y 的模型连接与 X 不同（两个假服务商、两种协议）时切换正常（§4.1 的验证项）。
- 权限：成员 @ 草稿 → 403 `agent_draft`；@ 看不到的 → 404；调试会话 → 409；运行中带 `agentId` → 409；对会话只有查看权限 → 403；外部调用 C2 仍拒绝。
- 确认方式：会话设了 `ask`，Y 开 Solo → 照常确认；会话没设、Y 开 Solo → 自动放行并记 `decidedBy=solo`；Y 的审批卡来源是 Y。
- 记忆：Y 读写的是发送人在 Y 上的记忆。
- 评估：自动评估按 Y；X 的「运行记录」评估不含 Y 的运行；评估输入剥掉点名块。
- 重新生成沿用 Y；Y 删除后重新生成 409，带 `agentId: null` 重发由 X 回答；编辑重发换成 Z。
- `nextRun` 接力由 X 回答。
- 审计有 `agent.mention`；span 有 `mentioned`。
- 多实例：A 实例跑 X 的运行、B 实例跑 @Y 的运行（共用 pg，沿用现有跨实例测试写法），harness 淘汰与重建正确。
- 迁移：sqlite / pg / mysql 各跑一遍，回填正确、可重复执行（沿用现有迁移测试）。

### 10.3 浏览器（playwright-core，真实 Chrome）

扩展 `scripts/composer-walkthrough.mjs`（或新建 `scripts/at-agent-walkthrough.mjs`，沿用它的假模型与 `walkthrough-env.mjs`），只用键盘走：会话里打 `@` → 选 Y → 发送 → 转录里 Y 署名、用户气泡「@ Y」→ 不清选择再问一句（保持选中）→ × 回到 X 再问 → 对 Y 的回答重新生成 → 编辑重发换回答者 → 运行中 `@` 不出 Agent 组。

**几何检查**：1280×800、1280×640、窄屏 390×844；中英日三种语言；右侧分栏关 / 开：
1. 页面与会话正文列没有横向滚动（`scrollWidth <= clientWidth`）。
2. `@` 选择器（两组都有、只有一组）完整落在视口内、不被输入框或页面裁掉，内部滚动；组标题不被挤掉。
3. 底栏选中态：长 Agent 名截断且有完整悬停说明；× 可见、可点（命中区不小于 24px）；窄输入框下只剩头像时不与推理深度、确认方式、发送键重叠（逐个比较包围盒）。
4. 用户气泡的「@ Y」标记与署名不溢出气泡 / 正文列。
5. 每种状态截图存档。

再跑 `node scripts/i18n-walkthrough.mjs` 三种语言各一遍。

### 10.4 真实模型走查

两个真实模型连接（不同服务商）各配一个 Agent：X 写一版投放文案，@Y（审稿）挑问题，再不 @ 让 X 按意见改；中间触发一次 Y 的审批。截图、运行追踪存档；记下两边的 token 与费用。

---

## 11. 分阶段

| 阶段 | 交付 | 验收 |
|---|---|---|
| A0 验证 | §4.1 的三个验证项（跨服务商历史、历史里的陌生工具块、compaction） | 结论写进计划；不通过时先给出处理办法再进 A1 |
| A1 服务端 | 迁移 `RunAgent` 与所有插入点；`/runs` 的 `agentId` 与校验；点名块；系统提示词两节；harness 的 `extraAgents` / `configHash` / compaction；确认方式（只需测试，逻辑不改）；`resend`；`nextRun` 归主 Agent；统计与评估改按 `runs.agentId`；审计、span、事件；API / ARCHITECTURE / DATABASE 文档 | §10.1、§10.2 全部通过；三库迁移 |
| A2 前端 | 选择器 Agent 组、底栏「谁来回答」、提示语、`/` 与推理深度跟随、运行中禁用、outbox、转录署名与标记、审批卡来源、编辑重发、错误提示、i18n、ui-patterns / copy-style / README / composer 设计的实现记录 | §10.3 几何检查与走查全部通过；`i18n-walkthrough` |
| A3 走查 | §10.4 | 截图与追踪存档 |

A1、A2 分别合并；A2 依赖 A1 的接口。

---

## 12. 需要你确认的决定（每条附推荐）

> 2026-10-08 用户确认：以下 1–13 条全部按推荐采用。
> 2026-10-09 用户确认方案 A：第 4 条**改为发送后改回主 Agent**（↑ 取回上一条时连同点名），第 5 条改为**输入框文字开头的「↪ Y」标记 + 上方一行**（底栏不再放 Agent）；另定首页 @ 只列资产、页头保留小卡片去掉 ⌄。

| # | 决定 | 推荐 | 备选 |
|---|---|---|---|
| 1 | @Agent 的语义 | **(a) 这一条交给它回答**：main lane 上以它的配置跑一次顶层运行，会话归属不变 | (b) 换主 Agent；(c) 主 Agent 把它当子 Agent 调 |
| 2 | 被 @ 的 Agent 看到什么 | **整段会话** + 这一条 + 会话的引用范围与附件 | 只看这一条 |
| 3 | 一条消息几个 Agent | **最多 1 个** | 多个，依次回答 |
| 4 | 发送后是否保持选中 | ~~保持~~ → **2026-10-09 改为发送后改回主 Agent**；空输入框按 ↑ 取回上一条，连同点名 | 保持选中（原推荐） |
| 5 | 选中后显示在哪 | ~~底栏「谁来回答」~~ → **2026-10-09 改为输入框文字开头「↪ Y ×」+ 上方一行「这条由 Y 回答 · × 改回 X」**，底栏不放 Agent | 底栏「谁来回答」（原推荐）；标签行里一个 Agent 标签 |
| 6 | 确认方式 | **会话设了用会话的，没设用被 @ Agent 自己的** | 取两者更严格 |
| 7 | 用谁的权限、工具、记忆 | **发送人的权限；工具、技能、子 Agent、模型都是被 @ Agent 的；记忆是发送人在它上面的** | — |
| 8 | 草稿规则 | **与开会话相同**：成员只能 @ 已发布的，草稿只有它的编辑者能 @ | — |
| 9 | 哪些会话能 @ | **只有普通会话**；调试、评估、应用、外部调用不行 | 调试会话也允许 |
| 10 | 运行中 | **不能换回答者**；插话进正在跑的 Agent；「排到下一轮」由主 Agent 回答 | 「排到下一轮」沿用刚才的 Agent |
| 11 | 评估与用量归属 | **记在被 @ 的 Agent 名下**（新增 `runs.agentId`，统计都按它） | 记在会话主 Agent 名下 |
| 12 | 审计 | **每次 @ 写一条操作审计** | 只记运行事件 |
| 13 | 外部调用接口 | **第一期不支持**，C2 规则不变 | 允许 API Key 在自己范围内的 Agent 之间 @ |

---

## 实现记录

### A0 验证（2026-10-08，`tests/at-agent.test.ts`，脚本化假模型服务同时提供 OpenAI 兼容与 Anthropic 两种协议，记录每次请求体）

| # | 验证项 | 结论 | 处理 |
|---|---|---|---|
| 1 | 跨服务商切换（X 用 OpenAI 兼容、带推理块与工具调用；Y 用 Anthropic） | **成立**。pi-ai 的 `transformMessages` 按「同一模型」判断：别的模型写的推理块转成普通文字、`thoughtSignature` 去掉；工具调用 id 规整成 `^[A-Za-z0-9_-]{1,64}$` 并同步改 tool_result 的 id（例：`call\|odd/id` → `call_odd_id`）；X 自己的推理块回到 X 时原样保留。假服务按 Anthropic 的规则校验（id 形状、tool_use / tool_result 成对、thinking 必须带签名），X → Y → X 全部通过 | 不加代码 |
| 2 | 历史里有 Y 没有的工具调用 | **部分不成立**。工具名不在 Y 的工具表里各协议都接受；但 Y **一个工具都没有**时：OpenAI 兼容协议 pi-ai 自己补 `tools: []`，Anthropic 协议不补，真实服务会 400（`Requests which include tool_use or tool_result blocks must define tools`），假服务复现了这条 | `before_payload` 钩子（`server/engine/generation.ts` 的 `withToolHistoryGuard`）：Anthropic 请求没有工具、历史里有工具块时，补一个不可调用的占位工具 `no_tools_available` 并设 `tool_choice: {type:"none"}`。历史原样保留（不改写带签名的助手消息，与 §3.1 不用 transform_context 的理由一致）。对解绑了全部工具的普通 Agent 同样生效 |
| 3 | compaction 在切换后按新阈值触发 | **不成立（原实现）**。harness 的阈值是 `上下文 > 当前 lane 模型的 contextWindow − compaction.reserveTokens`，窗口跟着 `lane.setModel` 走，但 `reserveTokens` / `keepRecentTokens` 是 **harness 级、构造期固化**的（主 Agent 的），且在接受操作时快照。大窗口 X 构造、小窗口 Y 接手时：预留按 X 算，可能大于 Y 的整个窗口（每次都压缩），保留的近期原文按 X 的 25% 算，压缩后仍可能撑爆 Y | 每次运行用 harness 原生的 `setCompactionSettings` 对齐（`server/engine/mention.ts` 的 `compactionForRun` / `contextFloor`）：取参与者里窗口最小的那个，阈值统一为「最小窗口 − 按它自己的窗口与输出上限算的预留」，当前模型窗口更大时把差额加进 `reserveTokens`；`keepRecentTokens` 也按最小窗口算。只有一个参与者时与原来的 `compactionSettingsFor` 完全相同。同一处顺带对齐了另两个 harness 级的构造期配置：`setStreamOptions`（请求头、缓存保留、重试次数跟连接走）与 `setRetryPolicy` |

没有真实模型连接可用（环境里没有服务商密钥），以上结论来自脚本化服务；§10.4 的真实模型走查留给上线前（见 `docs/LAUNCH-CHECKLIST.md`）。

### A1 服务端

- 迁移 `1758000029100-RunAgent`：`runs.agentId`（`NOT NULL DEFAULT ''`，默认值只兜旧数据与测试夹具，所有插入点——顶层运行、`call_agent` 子运行——都写）、索引 `idx_runs_agent`；回填顶层取 `sessions.agentId`、子运行取 `snapshot.id`。
- `runWithHarness(ctx, agentId, sessionId, …)` 本来就把 Agent 与会话分开传：`agentId ≠ sessions.agentId` 即点名，按发送人权限校验（`assertMentionable`），在消息开头写点名块（`shared/mention.ts`；用户自己打的同名标签先清掉），模板带点名时在服务端展开成普通消息，写审计 `agent.mention`。
- 会话级 harness 一律以**主 Agent** 构造；模型目录注册参与者（主 Agent + `runs.agentId` 里回答过的 + 这次的）及它们的可达子 Agent，`configHash` 覆盖整个集合：第一次 @Y 重建一次，之后交替不重建（测试断言同一个实例）。
- 系统提示词：`RunRecord.mention` → `buildSystemPrompt` 的两节，按 runId 解析（与其余配置同一条通道）。
- `nextRun` 接力改为主 Agent；`agentRunCounts`、评估「运行记录」按 `runs.agentId`；评估输入剥点名块。
- 重新生成沿用点名块里的 Agent，它不能用了 → 409 `agent_unavailable`；`resend` 的 `agentId: null` 改回主 Agent。

### 方案 A：@ 一个 Agent 与换 Agent 分开（2026-10-09，计划 `docs/superpowers/plans/2026-10-09-at-agent-a.md`，样稿 `kumi-mockups/at-agent/A.html`）

用户反馈：底栏的「谁来回答」与首页的 Agent 选择、页头的「X ⌄」长得一样，「这一条请 Y 答」读起来像「把会话换成 Y」。按方案 A 拆开，服务端不动（仍是 `POST /sessions/:id/runs` 带 `agentId`）：

- **页头**：`{头像} 与 {名字}`，无边框、无 ⌄，悬停「这个会话的 Agent · 建好后不能更换」，点开仍是小卡片（决定 3）。
- **点名**：输入框文字开头「↪ Y ×」（浅品牌底色 + ↪，无 ⌄，与资产标签的灰底区分），上方一行「这条由 Y 回答 · 推理深度与确认方式按它的设置　× 改回 X」；光标在开头按退格改回；读屏播「这条由「Y」回答」/「已改回由「X」回答」。提示语、`/` 列表、推理深度、确认方式仍跟着 Y。底栏不再有 Agent。
- **发送后改回主 Agent**（决定 1，取代 §12 第 4 条）；空输入框按 ↑ 取回最后一条用户消息，连同它的点名（那个 Agent 不能点名了就只取文字）。编辑重发发出后也改回。
- **@ 选择器**分「请它来回答」「资产」两组，标题「点名或引用」，行尾「↪ 点名」/「引用」；「+」菜单的「请其他 Agent 回答」只列能点名的 Agent（不含主 Agent），选了插入同样的标记。
- **转录**：用户气泡里文字前面同样的「↪ Y」；Y 的署名后一个「点名」小标签。
- **首页**（决定 2）：`@` 只列资产；选 Agent 统一到输入框上方「开始新会话 · 和 [X ⌄] 聊」（唯一保留 ⌄ 的地方）。首页的「+」菜单本来就没有「请其他 Agent 回答」。
- 走查：`scripts/at-agent-walkthrough.mjs` 只用键盘走完上面每一条，截获发给运行接口的请求体确认带 `agentId`，几何在 1280×800 / 1280×640 / 420 / 390 与中英日下检查点名标记、上方一行、页头、首页一行不溢出不重叠、文字不被挤成一条缝。
- 2026-10-09 措辞：点名发送后自动改回，上方一行与标记的悬停从「接下来由 Y 回答」改为「这条由 Y 回答」（英 This message goes to Y，日「このメッセージは Y が回答」），窄屏短句、读屏播报同一句。
