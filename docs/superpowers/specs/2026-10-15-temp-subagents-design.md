# 临时子 Agent：Kumi 按任务拆成几件同时做（2026-10-15）

## 为什么

Kumi 原来只能把子任务交给**已发布的 Agent**（`call_agent`）。没有对口的 Agent 时只能自己一件件做：「分别分析 Meta、Google、Shopify 上周表现再出总复盘」要串行跑完三段取数与分析；搭场景本体时几个数据来源的取样、核对也是一个接一个。用户希望 Kumi 按任务的复杂度临时派出几个助手**同时**做，尤其让建本体更快。

## 做了什么

新工具 `run_subtasks`（只给 Kumi 自己回答的顶层运行）：Kumi 一次给出 2–N 件相互独立的子任务，系统为每件建一个临时子 conversation 并行去做，全部回来（或超时 / 部分失败）后把每件的结构化结果交回 Kumi 汇总。子任务不在资产库出现、用完即结束。

| 参数 | 说明 |
|---|---|
| `tasks[].title` | 给人看的短标题（工作卡片上的一行；同名的依次加「 2」「 3」） |
| `tasks[].goal` | 写全的目标（时间范围写成具体日期、口径、用哪个本体或来源）；子任务看不到这次对话，它是子 conversation 的第一条用户消息 |
| `tasks[].tools` | 它要的工具名，只能从 Kumi 这次运行**当时可用**的工具里选 |
| `tasks[].output` | 要它交回的结构（可选） |

结果给模型：`{ summary: "2/3", parallel, degraded?, subtasks: [{ title, status, result | reason }], next }`；给界面（`details`）：每件的状态、子运行号、起止与用时、给了哪些工具 / 哪些没给、没做成的原因、用量，以及并行数、预算、降级说明（`shared/subtasks.ts` 的 `SubtaskDetails`）。

## 机制（复用 call_agent 的 durable 做法）

实现：工具与计划校验 `server/engine/subtasks.ts`，调度 `server/engine/durable/subtasks-run.ts`，复用 `server/engine/durable/subagent.ts` 的 `ensureRunRow / attachChildRun / settledResult / finishChildRun`。

- **任务拥有**：`run_subtasks` 这次工具调用的任务在同一个 Harness 里**一次提交**建好 N 个它拥有的子 conversation。新建时复制父 conversation 的模型与推理深度，工具换成这件声明的那几个。
- **重跑安全**（`durableReplay: "safe"`）：崩溃 / `kill -9` 后父运行续跑，`run_subtasks` 重跑：按所有权索引找回同一批子 conversation（同一次提交建的，按编号排序即序号），子运行号在任务 memo（`kumi:subtask-run:<序号>`，首写者胜），提交带 `requestId = subtask:<任务>:<序号>`。做完的那件直接拿回结果、不再请求模型；没做完的接着等；子运行行只在仍是 running / interrupted 时落终态，所以不重复开始、不重复计量。
- **取消自下而上**：父运行停止时 pi-durable 先中止任务拥有的子 conversation，再结束 `run_subtasks`；排队还没开始的不再开始。
- **一件失败不影响其他**：每件各自收尾，结果如实写状态与原因（`completed / failed / cancelled / skipped`）。
- **计量**：每件一个子运行行（`lane = conv:<号>`、`parentToolCallId` = 这次调用、`snapshot.name` = 子任务标题、`agentId` = Kumi），用量各记各的；父运行详情的 `subagents` 合计照常算进来（`shared/run-usage.ts`）。积分计量挂在父运行的计量上（同一个发起人、同一个来源）。
- **事件**：`subagent_started / subagent_finished` 多带 `subtask: { callId, index, title, total, parallel, durationMs? }`；子任务的工具开始 / 结束、确认卡转发到顶层运行时名字前缀子任务标题（与 call_agent 一致），转发的 `approval_required` 另带 `subtask: <标题>`。

## 能力与安全

- **能力子集**：子任务的工具 = 声明的 ∩ Kumi 当时可用的（`api.agent().tools`，含按需加载后激活的）− `SUBTASK_DENIED`。不给的写进 `details.subtasks[].denied`；一件都拿不到工具时整批不派，原因交给模型。
- **不给子任务的**（`shared/subtasks.ts`）：编排（`run_subtasks`——深度 1、`call_agent`、`start_build / end_build`、`set_task_title`、按需加载工具）、和用户打交道（`ask_user`、`show_card`、`start_review`）、交付（保存 / 发布本体与应用、建场景、记构建进度、保存基准题、导入、保存集成 / Agent / MCP、建技能、建自动化与自动规则、写记忆、产出资产、写数据表、开应用项目），以及沙箱里改文件（`write / edit`：几件共用一个执行环境）；另外 `publish_ / save_ / start_ / end_` 前缀一律不给。保存、发布、确认、提问由 Kumi 主运行在汇总后做——子任务交回草稿与分析结果。
- **权限**：子任务的工具上下文以 Kumi 这次运行的为底（同一个发起人、同一套有效配置），工具执行时照常按发起人复核权限；不会超过发起人能做的。
- **确认方式**：子运行行挂在父会话下，确认方式按会话读（Kumi 会话不超过「权限与执行」的上限），不会比 Kumi 会话更宽；子任务的「Agent」行就是 Kumi，免确认名单按发起人现读。写操作（本体动作、集成写动作、MCP 写工具）照常出确认卡，确认卡写「来自子任务 · <标题>」；几张同时出现时按到达先后排在一起，各自确认。拒绝的那件如实交回。
- **子任务的指令**（`subtaskPrompt`）：只做这一件、看不到对话；不能提问、出卡片、保存或发布，缺信息按合理假设做并写明；数字只来自工具结果、带指标名与口径；互不依赖的取数在同一次回复里一起调、只做目标里写的、够回答就停（真实模型上子任务曾自己往下深挖到 42 次调用，比 Kumi 自己做还慢）；写操作直接调工具由系统出确认卡，被拒绝不重试；最后一次回复按要求的结构写。团队说明照带。系统提示词里有「没有人能回答问题」一节，没有搭建模式一节。

## 上限与降级

| 项 | 默认 | 在哪改 |
|---|---|---|
| 同时做几件 | 4（1 = 不并行：不给工具） | 「Kumi 助手 → 权限与执行 → 运行上限 → 并行子任务」 |
| 一次最多几件 | 6 | `KUMI_SUBTASK_MAX_TASKS` |
| 每件最多几轮 | 16（到了先收尾给总结） | `KUMI_SUBTASK_MAX_TURNS` |
| 每件最长 | 300 秒，不算等人确认（到了先收尾，收尾轮之后 60 秒还没停就停） | `KUMI_SUBTASK_TIMEOUT_SECONDS` |
| 一次调用合计 tokens | 1,200,000（输入 + 输出 + 缓存写入，不算缓存命中） | `KUMI_SUBTASK_TOKEN_BUDGET` |

- 实例空闲名额不够（子运行与顶层运行共用 `MAX_CONCURRENT_RUNS`）：按能拿到的名额做，名额只有 1 个时就是按顺序做（`degraded: "serial"`）；一个名额都没有时一件都不开始（`busy`），结果告诉 Kumi 自己按顺序做。
- 预算：定时（1.5 秒）与每开始一件之前合计各件子 conversation 的用量；到了上限，在跑的停下（`cancelled`，原因写用量到了上限）、没开始的不再开始（`skipped`），`degraded: "budget"`。
- 降级在工作卡片「同时做 N 件事」展开后的第一行说明。

## 什么时候用

- **工具说明**：只在几件互不依赖、每件都要多次调用工具时用（多平台分别取样 / 分析、多个业务模块分别起草对象与指标、发布前几组基准问题分别试算）；简单问题（一次 compute_metric 按维度分组就能答的、只有一件、后一件要用前一件结果）不用。
- **意图提示**（`shared/subtasks.ts` 的 `subtaskIntent`，三语）：有「分别 / 各自 / each / respectively / separately / それぞれ / 別々に」这类分配说法、每件是要多步做的活（分析、复盘、诊断、取样、核对、起草、试算…）、列出两项以上（平台名或「、，和 and と や」分开的短项）或说了「三个渠道 / three platforms / 3つの媒体」时，这条消息前给 Kumi 一句提示：先看每件要做多少——每件只是一两次取数（按平台分组、或同一轮里一起调几个 compute_metric）就自己在一轮里并行取数、不拆；每件都要多轮往下做才用 run_subtasks（见下文「实测」）。只问几个数（「分别是多少 / how much … each / それぞれいくら」）不给。只在这次运行有 `run_subtasks` 时给。
- **技能**：本体构建（ontology-builder）的「能并行的步骤」一节——多来源取样与核对、多模块起草、发布前分组试算；接入数据（integration-creator）读操作多或一次接几个平台时分组试调。保存、建场景、记进度、提问、发布都由主运行在汇总后做。
- KUMI_PROMPT 不加这条：并行数设成 1 时没有这个工具，写进产品指令会让模型去调一个不存在的工具。

## 界面

复用工作卡片（`WorkCard.tsx` / `workLayout.ts`），不另造组件：

- 一行「同时做 3 件事」（步骤名，`labels.ts`），在做时默认展开，下面每件一行：标题、状态（进行中 / 排队中 / 等待你确认 / 没成功 / 未完成）、用时；点开是它要做什么、没做成的原因、用量（「用量：12.3k tokens」或「约 X 积分」），再下面是它自己的步骤（`subtaskSteps.ts`）。
- 运行中按实时事件（`subagent_started / finished` → `LiveState.subtasks`）与转发来的工具步骤；刷新后按工具结果的 `details` 与会话详情的 `subRuns`（多了 `startedAt / finishedAt`）重建。
- 确认卡：「来自子任务 · <标题>」。

## 实测（2026-10-15）

**脚本模型**（`scripts/subtasks-walkthrough.mjs`：生产构建、随机端口、`KUMI_SKIP_DOTENV=1`、门槛种子，每次模型回复前停 1.5 秒模拟真实模型的一次请求）——每件要按顺序走好几步时，并行省下的是「件数 × 每件步数」的串行等待：

| 场景 | 串行（并行子任务设为「不并行」，Kumi 自己一件件做） | 并行（3 件同时） |
|---|---|---|
| 分别分析 Meta、Google、Shopify 上周表现再出总复盘（每件 3 次取数 + 交回） | 15.2 秒 | 9.3 秒（快 39%） |
| 建场景本体时多来源取样（3 个平台各取 2 个读动作） | 13.7 秒 | 10.8 秒（快 21%） |

**真实模型**（`scripts/stability/` 的用例 + 新加的成对用例：同一时间段里「不并行」对照「默认 4」）：

- 第一版意图提示（「分别 + 分析 / 复盘…」就提示用 run_subtasks）下，deepseek 在「分别分析 Meta、Google、Shopify 上周表现再出总复盘」上确实派了 3 件，但**更慢、更贵**：31 秒 / 13 万未命中缓存输入，对照 Kumi 自己做 17 秒 / 5.8 万——deepseek、sonnet 本来就会在同一轮里并行调用十几个 compute_metric，三件各自再查一遍定义、深挖、最后再出卡片，反而多花。改成现在的「先看每件要做多少」后，两个模型在这类问题上都自己在一轮里并行取数、不拆，耗时与对照持平（deepseek 23.7 秒 vs 23.3 秒，sonnet 65 秒 vs 78 秒）。
- 要逐个往下诊断的问题（「分别深入诊断…找出最差的活动、和上一周比哪里变了、原因」）：deepseek 3 次里派了 1 次（51 秒 vs 对照 50 秒，输出 tokens 多一倍多），其余两次自己做；sonnet 2 次都没派（111 秒 vs 对照 120 秒）。
- 建场景本体（新建三类 + 用已接好的 Meta / Google Ads / Shopify 建「全渠道日报」）：两个模型都没有派子任务（公共本体里已经有这几个平台的类型，取样、试算本来就在同一轮里并行调用），耗时与对照差在噪声以内；新建场景本体 P50 deepseek 54.9 秒（基线 70.2 秒）、sonnet 149 秒（基线 119.6 秒，这次 sonnet 的单次请求整体偏慢，对照组同样慢）。
- 能力 1（问数）、2（新建场景本体）、8（意图）没有回退：没过的都是基线就有的（「上周 ROAS 最差 3 个」、O1 小红书没数据、链接里的 id 被判外露）或集成分支自动化的意图优先级（「我想以后每周不用手动拉数了」进了自动化而不是应用搭建），与子任务无关。

结论：机制可靠（并行、上限、预算、确认、取消、找回都按设计工作），但**现在的强模型在一轮里并行调用工具已经把「多平台各取几次数」这类工作压得很短**，拆子任务只在每件都要多轮往下做时才有收益。提示词因此让 Kumi 自己判断，不再见「分别」就拆。

## 测试

`tests/temp-subagents.test.ts`（并行与墙钟、能力子集、深度、计量、上限与降级、预算、确认不可绕过、取消、部分失败、意图提示）、`tests/temp-subagents-kill9.test.ts`（真 `kill -9` 后找回续跑、不重做、用量不重复）、`tests/subtasks-intent.test.ts`（三语正反例、黑名单、计划校验、指令与结果）、`tests/subtasks-ui.test.ts`（实时 / 刷新后的每件一行、等待确认、降级说明、确认卡来源）。sqlite 与 pg 都跑。
