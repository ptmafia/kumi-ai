# Agent 评估模块（基于 deepeval）

用户要求（2026-10-07）：「补充 agent 评估模块，基于 deepeval 开源框架来实现」，一直做到交付。系统未上线，不做兼容。

## 1. 目标
- 团队能为 Agent 准备**评估集**（一组用例：输入、期望输出、参考资料、期望调用的工具），对某个 Agent 一键**批量运行并打分**，看到通过率、每条用例的分数与理由，和上一次比是变好还是变差（回归）。
- 打分用 deepeval 的指标（LLM-as-judge + 规则类），评判模型用工作空间已有的模型连接。
- API Key 能触发评估并读结果，接进 CI。

## 2. 架构
```
浏览器 ──> Node 服务端 ──(1) 跑 Agent：harness 会话（真实运行，工具、沙箱、记忆照常）
                │
                ├──(2) POST /evaluate ──> eval-worker（Python，FastAPI + deepeval==4.2.8）
                │                              │ deepeval 指标需要评判模型时
                └──(3) POST /api/evals/judge <─┘ （带签名、限时的评判令牌；服务端用模型连接补全并返回）
```
- **密钥不出服务端**：worker 不接触任何 API Key。deepeval 的自定义评判模型（`DeepEvalBaseLLM`）把每次 `generate(prompt, schema)` 回调到服务端；服务端用工作空间的模型连接（复用 `streamFor` / `modelFor`，支持全部协议）补全，要求按 schema 返回 JSON；worker 校验成 pydantic 实例，失败带错误重试一次。
- **评判令牌**：HMAC 签名（空间、模型连接、模型、过期时间），无状态，多实例都能验；只能用于评判接口。
- **演示评判**：评判模型选「演示模型」时，服务端按 schema 生成确定的结果，界面明确标注「演示评判，分数不代表真实质量」——没有模型连接时也能把流程走通、用于测试。
- worker 部署：`eval-worker/`（pyproject + uv lock、Dockerfile）。服务端配置 `EVAL_WORKER_URL`、`EVAL_WORKER_TOKEN`（worker 校验）、`EVAL_CALLBACK_URL`（worker 回调服务端的地址，默认本机）。没配时评估页显示「未开通」并说明。

## 3. 数据
- **评估集**是资产（新类型 `evalset`，明细表 `asset_evalsets`：cases JSON），可分享、可删、出现在资产库；默认全员可查看。用例 `{ id, input, expectedOutput?, context?: string[], expectedTools?: string[], tags?: string[] }`，最多 500 条，单条输入 ≤ 8000 字。
- `eval_runs`：id、空间、评估集（及当时的用例快照）、Agent（及当时的配置版本）、指标配置、评判模型、状态（queued / running / completed / failed / cancelled）、进度、汇总（通过率、各指标平均分）、发起人、时间、错误、心跳 / 实例。
- `eval_results`：运行、用例 id、输入、实际输出、调用的工具、会话 id、各指标结果 `[{ key, name, score, threshold, success, reason, error? }]`、是否通过、错误、耗时、tokens。

## 4. 指标（首批）
| key | deepeval | 需要 |
|---|---|---|
| answer_relevancy | AnswerRelevancyMetric | 输入、输出 |
| correctness | GEval（与期望输出比对） | 期望输出 |
| faithfulness | FaithfulnessMetric | 参考资料（用例的 context；没有时用本次工具结果） |
| hallucination | HallucinationMetric | 用例的 context |
| tool_correctness | ToolCorrectnessMetric | 期望工具 |
| task_completion | TaskCompletionMetric | 输入、输出、调用的工具 |
| custom（可多个） | GEval（自定义名称与标准） | — |
每个指标有阈值（默认 0.5）。缺少所需字段的用例跳过该指标（记「不适用」，不算失败）。用例通过 = 所有适用指标都通过且运行没有出错。

## 5. 运行
- 服务端运行器：每个评估运行内 2 条用例并发，全局同时最多 4 个评估运行（`EVAL_MAX_RUNS`）。每条用例：新建会话（标题「[评估] 评估集 · 第 n 条」，跑完归档，不进侧栏）→ `runWithHarness` 发起 → 等结束（超过 Agent 运行时限 + 30 秒算超时）；遇到需要人工确认的工具调用就停止该次运行，记「需要人工确认，评估无法自动继续」（建议给评估用的 Agent 开免确认或调整审批）→ 取最终回答与工具调用 → 交 worker 打分 → 写结果。
- 断点续跑：运行记录心跳；进程重启后，心跳过期的 running 运行由其他实例 / 重启后的实例认领，已完成的用例不重跑。
- 取消：停止排队与进行中的 Agent 运行，已完成的结果保留。
- 权限：发起要编辑者以上、能看到评估集与 Agent；查看结果要能看到评估集。API Key 受 Agent 范围限制。

## 6. 界面
- 侧栏「构建」下新增「评估」：评估集列表、最近运行。
- 评估集详情：用例表（增删改、批量导入 JSON / CSV、导出），「运行评估」。
- 会话里的消息菜单：「加入评估集」（输入 = 用户那条消息，期望输出 = 这条回复，可改）。
- 运行对话框：选 Agent、指标（带说明与所需字段提示）、阈值、评判模型、自定义标准。
- 运行详情：进度、通过率、各指标平均分、与上一次（同 Agent + 同评估集）对比的升降；用例表可展开看实际输出、每个指标的分数与理由、跳到会话。
- Agent 编辑页：显示最近一次评估的通过率，链接到评估。

## 7. API
- `GET /evals/status`；`GET/POST /evals/sets`、`GET/PUT /evals/sets/:id`（用例）、`POST /evals/sets/:id/cases`（追加，含从会话消息添加）；资产通用接口负责改名、分享、删除。
- `POST /evals/runs`、`GET /evals/runs?agentId=&setId=`、`GET /evals/runs/:id`（含结果）、`POST /evals/runs/:id/cancel`、`DELETE /evals/runs/:id`。
- `POST /evals/judge`（只认评判令牌）。

## 8. 验收
- 三库全量测试；worker 的 pytest（假评判模型跑全部指标）；服务端测试用真实 worker 子进程 + 演示评判跑端到端（评估集 → 运行 → 打分 → 汇总 → 对比），以及权限、取消、续跑、评判令牌校验、需要确认的工具调用。
- 浏览器走查：建评估集、导入、运行、详情与对比、从会话加入评估集、日文界面。
