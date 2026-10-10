# Agent 评估模块（基于 deepeval，运行记录闭环）

用户要求（2026-10-07）：
- 「补充 agent 评估模块，基于 deepeval 开源框架来实现」，一直做到交付；系统未上线，不做兼容。
- 「评估服务不要用 python，用 typescript，我不想做成异构应用」。
- 「引入 deepeval 的目的，是因为我可以构建 agent，agent 记录可以成为 deepeval 的输入，这样的评估可以直接闭环」。

## 1. 目标：闭环
```
Agent 真实运行（会话记录）──> deepeval 打分（手动挑选 / 自动抽样）──> 质量趋势、低分记录
        ^                                                              │
        │                                                     一键加入评估集（回归用例）
        └── 改 Agent（提示词、工具、模型）<── 评估集重跑 + 与上一次对比 <──┘
```
- **运行记录就是评估输入**：一次运行的用户输入、最终回答、调用的工具（名字与参数）、工具返回的内容（作为检索上下文）直接组成 deepeval 的 `LLMTestCase`，不需要重跑。
- **自动评估**：Agent 上设评估策略（开关、抽样比例、指标），运行结束后按比例自动打分，持续积累。
- **回归**：评估集（用例 = 输入 + 期望输出 / 期望工具 / 参考资料）对 Agent 批量重跑并打分，和上一次比较。低分记录一键变成评估集用例。

## 2. 架构：TypeScript、进程内
- 用 deepeval 官方的 TypeScript SDK（npm `deepeval`，与 Python 版同一仓库 confident-ai/deepeval，Apache-2.0）。固定 **0.9.21**（pnpm 的最低发布时长策略不允许更新的 0.9.22；不绕过）。
- 指标在 Node 服务端进程内运行，没有单独的评估服务。
- **评判模型**：实现 deepeval 的 `DeepEvalBaseLLM`，`generate(prompt, schema)` 直接用工作空间的模型连接补全（复用 `streamFor` / `modelFor`，支持全部协议），按 schema（deepeval 自带的 zod 4 → JSON Schema）要求返回 JSON，校验失败带错误重试一次。没有模型连接时用「演示评判」（按 schema 生成确定结果，界面标注「演示评判，分数不代表真实质量」）。
- **deepeval 的副作用全部关掉**：加载前设置 `DEEPEVAL_TELEMETRY_OPT_OUT`、`DEEPEVAL_DISABLE_DOTENV`（不读 .env）、缓存目录放进数据目录；`@sentry/node` 用仓库内的空实现（deepeval 加载时引用它却没声明依赖），保证不向外发送任何数据。
- **发包缺陷**：0.9.21 的 `dist/telemetry.js` 与同名目录冲突导致 `measure()` 报错，用 pnpm `patchedDependencies` 打最小补丁（`patches/deepeval@0.9.21.patch`），升级时重新确认。

## 3. 数据
- **评估集**是资产（新类型 `evalset`，明细表 `asset_evalsets`：cases JSON），可分享、可删、出现在资产库；默认全员可查看。用例 `{ id, input, expectedOutput?, context?: string[], expectedTools?: string[], tags?: string[], sourceRunId? }`，最多 500 条。
- `eval_runs`（一次评估任务）：kind = `records`（评估已有运行记录）/ `dataset`（评估集重跑）/ `auto`（自动评估，每个 Agent 每天一条，按天聚合）；Agent、评估集、指标配置、评判模型、状态、进度、汇总、发起人、时间、错误。
- `eval_results`（每条被评估的运行一行）：所属任务、Agent、被评估的运行 id 与会话 id、用例 id、输入、实际输出、期望输出、调用的工具、各指标结果 `[{ id, key, name, score, threshold, success, reason, skipped?, error? }]`、是否通过、状态（pending / running / done / error / cancelled）、心跳、时间。
- **队列就是 eval_results**：待处理的行由运行器认领（条件更新 pending → running + 心跳），处理完写结果；心跳过期的 running 行重新认领——多实例安全、重启续跑。

## 4. 指标
| key | deepeval | 需要 |
|---|---|---|
| answer_relevancy | AnswerRelevancyMetric | 输入、输出 |
| task_completion | TaskCompletionMetric | 输入、输出（工具调用一起给评判） |
| correctness | GEval（与期望输出比对） | 期望输出 |
| faithfulness | FaithfulnessMetric | 检索上下文（用例 context，或本次工具返回的内容） |
| hallucination | HallucinationMetric | 用例 context |
| tool_correctness | ToolCorrectnessMetric | 期望工具 |
| custom | GEval（自定义名称与标准，可多个） | 输入、输出 |
阈值默认 0.5（0–1，越高越好）。缺少所需字段的指标记「不适用」，不算失败。一条通过 = 所有适用指标都通过且没有出错。

## 5. 运行器
- 进程内并发 `EVAL_CONCURRENCY`（默认 3）条；每 2 秒认领一次，新任务入队时立即唤醒。
- `records` / `auto`：读出那次运行的记录直接打分。
- `dataset`：先新建会话（「[评估] 评估集 · 第 n 条」，跑完归档）用 `runWithHarness` 让 Agent 回答，等运行结束（超过 Agent 运行时限 + 30 秒算超时）；遇到需要人工确认的工具调用就停止该次运行，记「需要人工确认，评估无法自动继续」。评估会话发起的运行不触发自动评估。
- 自动评估：运行结束（completed）的顶层运行，Agent 开了自动评估、按抽样比例命中时入队；评估会话、演示模型的运行不评。
- 取消：未开始的行标记 cancelled，进行中的 Agent 运行停止。

## 6. 界面
- 侧栏「构建」下新增「评估」（#/evals）：
  - **质量概览**：每个 Agent 最近 7 / 30 天的通过率、各指标平均分、趋势、低分记录；
  - **评估任务**：列表与详情（进度、通过率、各指标平均、与上一次对比、逐条结果：输入、回答、各指标分数与理由、跳到会话、「加入评估集」）；
  - **评估集**：列表与详情（用例增删改、导入 JSON / CSV、导出、「运行评估」）。
- 「评估运行记录」：选 Agent、时间范围、最多多少条（或在会话页对这次运行评估）。
- Agent 编辑页：「质量评估」一节——自动评估开关、抽样比例、指标；最近通过率，链接到质量概览。
- 会话页：每一轮回复菜单里「评估这次回答」「加入评估集」。
- 设置 · 评估：默认评判模型（所有者）。

## 7. API
- `GET /evals/overview?days=`、`GET /evals/agents/:id/quality?days=`
- `POST /evals/runs`（kind=records：agentId + runIds 或时间范围 / limit；kind=dataset：agentId + setId）、`GET /evals/runs?agentId=`、`GET /evals/runs/:id`、`POST /evals/runs/:id/cancel`、`DELETE /evals/runs/:id`
- `POST /evals/results/:id/to-set { setId, expectedOutput? }`（闭环）
- `POST /evals/sets`、`GET /evals/sets/:id`、`PUT /evals/sets/:id`（用例）、`POST /evals/sets/:id/cases`（追加，可从运行记录生成）
- `GET/PUT /evals/settings`（评判模型）
- API Key 能发起与读取（受 Agent 范围限制），接进 CI。

## 8. 权限
- 发起评估、改评估集、改 Agent 的评估策略：编辑者以上，且能看到对应 Agent / 评估集 / 被评估的会话（只评估自己看得到的运行记录）。
- 查看结果：评估任务跟发起人与 Agent 走——能看到 Agent 的成员能看汇总；逐条结果（含对话内容）只给能看到对应会话的人，看不到的只显示分数、不显示内容。
- 设置默认评判模型：所有者。

## 9. 验收
- 三库全量测试；端到端：运行记录 → 打分（演示评判 + 假评判模型覆盖全部指标）→ 汇总 → 质量趋势 → 低分加入评估集 → 评估集重跑 → 对比；自动抽样；队列认领与续跑；取消；需要确认的工具调用；权限（看不到的会话不给内容）。
- 浏览器走查：质量概览、评估任务详情、评估集编辑、从会话评估与加入评估集、Agent 的自动评估设置、日文界面。

## 10. 终审裁决（2026-10-07）
- C1 生产镜像构建：Dockerfile 在安装前拷入 `patches/`、`vendor/`；本地实际构建镜像并在镜像里加载 deepeval（补丁已生效）验证。
- I1 看不到会话时连评判理由一起不给（理由常引用对话内容），出错信息换成通用说明。
- I2 评估集重跑：输入 / 期望输出要能看到评估集；回答与理由要能看到发起人的评估会话（回答可能用到发起人的个人记忆与数据）——团队成员看到的是分数。新建评估集时提示默认全员可查看。
- I3 汇总在事务里锁住任务行再算；状态只会从进行中变为已完成，取消不会被改回。
- I4 接手中断的评估集用例：上次运行已完成才用；还在跑就等；没跑完就在新会话里重跑。服务排空时运行器停止认领。
- I5 运行限流（429）/ 排空（503）：放回队列延后 30 秒，不计入重试次数。（不另外给交互运行预留配额：评估并发默认 3，远小于空间上限——记录）
- I6 运行器同一时刻只跑一个调度周期，每认领一条都检查并发。
- I7 质量统计只读分数列；概览不取低分明细；低分明细按任务批量判断可见范围。
- I8 选运行记录按页往前找直到够数；删除评估任务时连评估会话一起删。
- I9 保存用例保留说明；追加用例在事务里锁工作空间行。
- I10 自动评估的指标与评判模型在入队时定下（改策略立即生效）。
- 其余：评估会话无论结果都归档、重跑用新会话；运行结束钩子只由收尾了运行的实例触发；运行用户不是成员时不自动评估；评判出错记为出错、不进通过率；关闭 deepeval 进度动画；指定评判模型按调用者权限；取消与删除都只给发起人或所有者；会话彻底删除时删掉评估结果里的对话副本；评估结果按 RETENTION_DAYS 清理；前端轮询失败不替换页面、通过线清空不变 0、只读时不能改指标、新建评估集失败重试不重复建。
- 评判调用的时限、截断与重试（2026-10-10，第七轮真实模型走查：gemini-2.5-flash via OpenRouter 评「回答相关性」，4 条里 3 条只留下一句 `aborted`）：根因是评判走 `safeFetch` 的非流式模式，整次请求有写死的 60 秒总时限，思考型模型流式输出超过 60 秒就被掐断（Node 只报 `aborted`，SDK 不重试流到一半的错误）。现在评判与 Agent 生成一样走 `llmFetch`（只限连接与流式空闲，没有总时限）；单次调用另有总时限 `EVAL_JUDGE_TIMEOUT_MS`（默认 180 秒）。指标出错原因写清楚：到时限记「评判超时（N 秒）」、回复达到最大输出长度（4096 tokens）记「评判模型的回复被截断（超过 4096 tokens 上限）」，这两种不重试；连接中断、5xx、429 自己重试 2 次（SDK 不再叠加重试），仍失败记「评判模型调用重试 2 次仍失败：原因」（连接被掐断的原因写「连接中断」）；4xx 原样报上游原文、不重试。结果页的评判理由与分数标签悬停处按界面语言显示这些原因（`src/features/evals/model.ts` 的 `errorReason`）。测试：tests/eval-judge-timeout.test.ts。
- 记录未做：自动评估按天用 UTC 划分；大评估集与其他空间的评估按创建时间排队（单实例并发 3）；`listEvalRuns` 先取 200 条再按 Agent 过滤；评估集详情的评估会话回答对团队不可见（隐私优先）。
