---
title: 配方：REST API 与扩展 Kumi
description: 用 API Key 发起运行、安全重试与续读、处理等确认的运行、把评估接进 CI、处理 402 / 409 / 429；写带脚本的技能、导出导入本体、写读本体的应用、出带出处的卡片、定义带预览的系统集成动作（10 个配方）。
type: recipe
audience: agent
assets: [agent, skill, app, ontology, connection]
capabilities: [X02, X07, X12, X13]
philosophy: [same-kumi-everywhere, one-gate, traceable-numbers]
roles: [owner, editor]
plans: [pro, enterprise]
verified: 2026-10-25@fff2ba85
---

这一页给编程 Agent 和写集成代码的开发者：前五个配方用 API Key 从你自己的系统调 Kumi（发起运行、流式读结果、断网重试、处理等确认、跑评估、处理计费与限流错误），后五个配方扩展 Kumi 本身（技能、本体定义、应用、卡片、系统集成）。每个配方先写目的和约束，再给可以复制的调用顺序与 JSON、期望结果、分支、完成判定、要交给人的和不要这样做的事。

为什么照配方做：REST 与扩展用的是 Kumi 同一套资产和同一道确认闸（「[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/)」），写操作在 API 里照样停下来等人（「[有后果的事都过同一道闸](/zh/philosophy/one-gate/)」），技能和应用里出的数字也要有出处（「[算对，并且说得出怎么算的](/zh/philosophy/traceable-numbers/)」）。跳过这些约束的写法要么被服务端拒绝，要么做出团队不敢用的东西。

## 通用约定

- **地址**：REST 前缀是 `https://<你的 Kumi 地址>/api`，下面写作 `$KUMI`。
- **认证**：`Authorization: Bearer kumi_…`。Key 由所有者在 **工作空间设置 → API Key** 创建（专业版、企业版），权限不超过创建人；调 Kumi 主助手时 Key 必须勾选 Kumi。见「[用 API Key 调用 Kumi](/zh/dev/api-guide/)」。
- **错误格式**：`{ "error": "说明", "code"?: "…", "details"?: {…} }`，说明按 `x-locale: zh|en|ja` 请求头的语言给出。并发满（429，5 秒）、排队满（429 `queue_full`，10 秒）、同一个 Idempotency-Key 正在处理（409，1 秒）带 `Retry-After`；每分钟 60 次的 429 不带，自己退避。
- **限额**：每个 Key 每分钟 60 次请求；`POST /agents/:id/runs` 不排队，名额满了直接 429；`POST /sessions/:id/runs` 会排队，工作空间排队的运行最多 20 个。以 [限额与配额](/zh/dev/ref/limits/) 为准。
- 完整接口见 [REST 参考](/zh/dev/ref/rest/)，错误码见 [错误码参考](/zh/dev/ref/errors/)。

## 21. 用 API Key 发起一次运行并流式读结果

**目的**：数据组说「每周一 9 点让 Kumi 出投放复盘，结果写进我们的看板」。**约束**：Key 权限为可使用或可编辑（只读 Key 不能发起运行）；Key 的「可访问的 Agent」要勾选 Kumi；运行用工作空间的积分；运行中要改东西会停下等人（配方 23）；API Key 发起的运行没有卡片、不向人提问、不带应用工具。

**前置**：所有者建好了 Key（专业版、企业版），「可访问的 Agent」勾选了 Kumi；工作空间有积分或自带 Key 的模型。

**调用顺序**

1. 找到 Kumi 的 Agent 编号：

   ```bash
   curl -s "$KUMI/resources" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   在返回的数组里找 `kind` 为 `"agent"` 且 `data.system` 为 `"kumi"` 的那一项，取 `id`。

2. 发起并流式读：

   ```bash
   curl -N -X POST "$KUMI/agents/$KUMI_AGENT_ID/runs?stream=1" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -H "Idempotency-Key: weekly-review-2026-11-17" \
     -d '{"input":"复盘上周（周一到周日）Meta 与 Google Ads 的投放：先写结论，再列 ROAS（平台口径）最低的 3 个广告活动和可能原因。","sessionName":"每周复盘 · 11/17"}'
   ```

3. 逐帧读 SSE：每帧 `id: <序号>` 加 `data: <JSON>`，JSON 是 `{ "id", "type", "data", "createdAt" }`。把 `type: "text_delta"` 的 `data.delta` 依次拼起来就是回答；遇到 `type: "run_finished"` 结束：

   ```json
   { "id": 57, "type": "run_finished", "data": { "status": "completed", "error": null, "inputTokens": 18233, "outputTokens": 912, "toolCalls": 4 }, "createdAt": 1793066431877 }
   ```

**分支**：`data` 是 `{ "type": "reconnect" }` → 服务端重启，按配方 22 续读；注释行 `: ping` → 心跳，忽略；`approval_required` → 配方 23；403「这个 API Key 没有勾选 Kumi」→ 请所有者重建 Key 并勾选 Kumi；HTTP 402 / 409 / 429 → 配方 25。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：收到 `run_finished` 且 `data.status === "completed"`。

**要交给人的**：运行失败的 `data.error`；会话在 Kumi 里可以完整查看（`GET $KUMI/runs/:id` 返回 `sessionId`）。

**不要这样做**：用只读 Key 发起运行；把 Key 写进前端代码或代码仓库（用密钥管理或环境变量）；只拼 `text_delta` 而忽略 `run_finished` 的状态。

## 22. 网络断了也不重复发起：Idempotency-Key 与续读

**目的**：调用方超时或断网后重试，保证只跑一次。**约束**：`Idempotency-Key` 最长 255 个字符，在工作空间内唯一；事件序号单调递增、存在数据库里，任何实例都能续传。

**前置**：同配方 21。

**调用顺序**

1. 每次「逻辑上的一次运行」用一个固定的键（例如 `weekly-review-2026-11-17`）。重试时用**同一个键**再发同样的请求。
2. 已经起好运行时返回 200：

   ```json
   { "runId": "run_8c1f…", "sessionId": "…", "reused": true }
   ```

   这时不会再跑一次，按 `runId` 读结果即可。

3. 上一个同键请求还在启动：409「相同 Idempotency-Key 的请求正在处理，请稍后重试」，带 `Retry-After: 1`。等 1 秒再发。
4. 续读事件：记下最后收到的 `id`，重连

   ```bash
   curl -N "$KUMI/runs/$RUN_ID/events" -H "Authorization: Bearer $KUMI_API_KEY" -H "Last-Event-ID: 57"
   ```

   也可以写成 `?after=57`。从第 58 个事件起继续推，直到 `run_finished`。

**分支**：起运行失败（例如 402）时占位会释放，可以用同一个键重试；键超过 255 个字符 → 400，必须在发请求前截短或换成哈希（服务端不会替你截断，避免两个不同的键被当成同一个）。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：同一个键最多对应一个 `runId`；读到了 `run_finished`。

**要交给人的**：无。

**不要这样做**：每次重试生成新的键；断线后不带 `Last-Event-ID` 从头读、又把回答拼了两遍。

## 23. 运行停在 awaiting_approval：你的系统来决定

**目的**：运行中 Kumi 要暂停一个广告活动，你的系统按规则批或拒。**约束**：只有**发起这次运行的人**能做决定（Key 跟着创建人的身份，所以用同一个人建的 Key）；Key 要可使用以上；单次确认默认等 30 分钟；改广告平台的事最好交给负责人在 Kumi 里确认。

**前置**：同配方 21；Key 与发起运行用的是同一个人建的。

**调用顺序**

1. 事件流里出现：

   ```json
   { "id": 33, "type": "approval_required", "data": { "actionId": "act_…", "name": "暂停广告活动", "tool": "…", "args": { … }, "timeoutSeconds": 1800, "requestedBy": { "id": "…", "name": "…" }, "preview": { "component": "diff", … } }, "createdAt": 1793066410000 }
   ```

   运行状态（`GET $KUMI/runs/:id`）是 `awaiting_approval`。

2. 做决定：

   ```bash
   curl -X POST "$KUMI/actions/$ACTION_ID/decision" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"approved": false, "reason": "大促期间不暂停广告，请负责人周一在 Kumi 里再看"}'
   ```

   这是一个拒绝的例子，`reason` 会告诉 Kumi，它会据此调整后面的做法。`approved: true` 时可以带 `args` 改参数，但只能改预览里标为可编辑的路径。改广告平台这类有后果的事，建议你的系统只做拒绝或转交，由负责人在 Kumi 里确认；系统自动批准只用于 Kumi 内部、可撤回的动作（例如往数据表里写一行）。

3. 事件流里出现 `approval_decided`，运行继续，直到 `run_finished`。

**分支**：403「只有发起这次对话的人能确认这一步」→ 换成发起人建的 Key；402 → 套餐不含这项写操作，确认保持等待（配方 25）；400「只能修改预览里标出的内容」→ `args` 改了不可编辑的字段。免确认名单不能用 API Key 设置：Kumi 主助手的「以后自动执行」只能由本人在会话的确认卡上勾选（用 Key 调 `POST $KUMI/agents/:id/auto-approve` 返回 403「这个操作需要登录使用，不接受 API Key」）；专用 Agent 的名单由有编辑权限的人登录后在 Agent 设置里改。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：收到 `approval_decided`，之后 `run_finished`。

**要交给人的**：没有明确规则可依的决定（转给负责人在 Kumi 里处理）。

**不要这样做**：无条件地自动批准所有请求；用 MCP 令牌调这个接口（一律 403）。

## 24. 把评估接进 CI

**目的**：每次改了 Agent 的指令或技能，CI 跑一遍评估集，通过率低于阈值就失败。**约束**：发起评估要编辑者以上（Key 权限「可编辑」）；限定了 Agent 的 Key 只能评估范围内的 Agent；套餐入门版起；评估会抽取对话发给评判模型。

**前置**：Key 权限为「可编辑」；目标 Agent 已有评估集（在 Kumi 的评估页建好，拿到 `setId`）；套餐入门版起。

**调用顺序**

1. 发起评估集任务：

   ```bash
   curl -s -X POST "$KUMI/evals/runs" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"kind":"dataset","agentId":"'"$AGENT_ID"'","setId":"'"$EVAL_SET_ID"'"}'
   ```

   返回 201 和这次任务的详情（含 `id`、`status`）。

2. 轮询（间隔 10–30 秒，注意每分钟 60 次的限额）：

   ```bash
   curl -s "$KUMI/evals/runs/$EVAL_RUN_ID" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   `status` 从 `running` 变成 `completed`（或 `cancelled`）。`summary` 形如：

   ```json
   { "passRate": 0.86, "metrics": { "…": { "name": "…", "key": "…", "avg": 0.9, "passRate": 0.9, "n": 20 } }, "errors": 0 }
   ```

   另有 `previous`（上一次同评估集任务的汇总），可以比较有没有退步。

3. CI 判定：`summary.passRate` 低于阈值就让流水线失败，并把 `$KUMI` 里的任务链接写进日志。

**分支**：402 `plan_required`（`feature: "evals"`）→ 套餐不含评估；每条用例超过时限会记为出错，`summary.timeouts` 计数；用例里遇到需要确认的写操作会被拒绝执行（带预览的写操作记为「出了预览」），不会真的改平台。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：`status === "completed"` 且已按 `summary.passRate` 给出通过 / 失败。

**要交给人的**：低分用例的清单（在 Kumi 的评估页查看）。

**不要这样做**：每秒轮询；把评估集当作生产数据的测试（评估会真实取数，注意积分）。

## 25. 处理 402 / 409 / 429

**目的**：调用失败时给用户正确的提示和下一步。**约束**：按 `code` 处理，不要只看状态码；不要对 402 重试。

**前置**：已按配方 21 能发起运行。

| 状态 · code | 什么时候 | 你的系统怎么做 |
|---|---|---|
| 402 `credits_exhausted` | 工作空间这个月的 Kumi 模型积分用完，开始前就拒绝，不建运行 | 提示「本月积分已用完」，请所有者在「套餐与账单」里购买积分；不要重试 |
| 402 `plan_required` | 套餐不含这项（`details.feature`：`apiKeys`、`evals`、`writeActions`、`model_tier` 等），或到了上限（`details.limit`、`details.used`） | 提示升级到 `details.plan`；不要重试 |
| 402 `payment_overdue` / `models_paused` | 订阅逾期超过 14 天 / 风控暂停了 Kumi 模型 | 请所有者处理账单或联系平台；自带 API Key 的模型照常 |
| 409（同一个 Idempotency-Key 正在处理） | 见配方 22 | 按 `Retry-After`（1 秒）重试 |
| 409「这个会话正在运行，请等待完成或停止当前任务」 | 同一个会话一次只能跑一个运行 | 等 `run_finished`，或不带 `sessionId` 开新会话 |
| 429（没有 `code`）「当前运行数量已达上限，请稍后重试」或「这个工作空间同时运行的任务已达上限（N 个）…」 | `POST /agents/:id/runs` 发起时并发名额满了（这个接口不排队） | 按 `Retry-After`（5 秒）重试 |
| 429 `queue_full` | 只出现在 `POST /sessions/:id/runs`：工作空间排队的运行已经 20 个 | 按 `Retry-After`（10 秒）指数退避 |
| 429（没有 `code`）「这个 API Key 每分钟最多 60 次请求，请稍后重试」 | 这个 Key 请求太频繁 | 响应不带 `Retry-After`，自己退避（例如等 60 秒）；轮询改成事件流 |

例：

```json
{ "error": "排队的任务已经有 20 个了，请等前面的完成后再发", "code": "queue_full" }
```

**分支**：402 发生在确认时（允许执行前查套餐）→ 确认保持等待，升级后再点一次即可。

**完成的判定**：每种错误都有对应的用户提示，402 不重试，429 有退避（有 `Retry-After` 按它，没有就自己等）。

**要交给人的**：升级、购买积分的决定。

**不要这样做**：对 429 立即重试；把 402 当成网络错误重试。

## 26. 写一个带脚本、要自己 API Key 的技能

**目的**：「写一个调汇率接口的技能，Key 用 metadata.env 声明」。**约束**：上传要编辑者以上（不限定 Agent 的 Key 也可以调接口上传）；环境变量的**值只能在 Kumi 界面里填**（接口只接受登录）；脚本只在 `scripts/` 下执行，每次运行要用户确认。

**前置**：Key 权限为「可编辑」且不限定 Agent；平台开通了执行服务（脚本才会运行）。

**调用顺序**

1. 按「[快速开始：10 分钟写一个带脚本的技能](/zh/dev/skill-quickstart/)」写好目录：

   ```text
   fx-convert/
   ├── SKILL.md        # frontmatter: name: fx-convert / description / metadata: { env: "FX_API_KEY", version: "1.0" }
   └── scripts/convert.py
   ```

   `metadata.env` 写成**一个字符串**：`env: "FX_API_KEY"`。

2. 打包上传：

   ```bash
   zip -r fx-convert.zip fx-convert
   curl -s -X POST "$KUMI/skills" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d "{\"filename\":\"fx-convert.zip\",\"base64\":\"$(base64 < fx-convert.zip | tr -d '\n')\"}"
   ```

   成功返回 201 和技能资源（`kind: "skill"`、`name: "fx-convert"`）。

3. 请用户在 **连接与能力 → 技能 → 汇率换算 → 环境变量** 里点 `FX_API_KEY` 旁的 **填写**。

**分支**：400 的原文与改法见「[技能调试与常见报错](/zh/dev/skill-debug/)」（名字含大写、描述超过 1024 字、`env` 写成列表、目录名不一致）；409「已有同名技能」→ 换名字或在 Kumi 里更新原技能；回答下面出现「「fx-convert」需要环境变量 FX_API_KEY」→ 还没人填值。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：上传返回 201，环境变量已填，用户问跨币种问题时 Kumi 加载了这个技能。

**要交给人的**：填环境变量；第一次运行时确认「这个技能的脚本将拿到环境变量 FX_API_KEY」。

**不要这样做**：把 Key 写进脚本或 `SKILL.md`；在正文里写「运行脚本不用确认」（不起作用）。

## 27. 导出、修改、再导入本体定义

**目的**：「导出公共本体，加一个千次曝光成本（CPM）指标，导入为草稿」。**约束**：导出、导入**接受 API Key**，Key 要「可编辑」，且创建人对这套本体有编辑权限（可使用 / 只读的 Key 导入时 403「你对这个资产只有查看权限」）；导入只进草稿；**公共本体不能用 Key 发布**（403「只有公共本体的管理者可以发布公共本体变更」，要所有者登录后在界面里发）；场景本体有编辑权限就能用 Key 发布。

**前置**：Key 权限为「可编辑」，创建人对这套本体有编辑权限。

**调用顺序**

1. 导出当前草稿（`?v=3` 导出已发布的 v3）：

   ```bash
   curl -s "$KUMI/ontology/core/export" -H "Authorization: Bearer $KUMI_API_KEY" > core.json
   ```

   返回 `{ "format": "kumi.ontology/1", "name": "公共本体", "layer": "core", "slug": "core", "v": null, "definitionHash": "…", "definition": { … } }`。

2. 取当前草稿哈希：`curl -s "$KUMI/ontology/core" -H "Authorization: Bearer $KUMI_API_KEY"` 里的 `data.draftHash`。
3. 在 `definition.metrics` 里加一项（例子见「[本体定义的导出、修改与导入](/zh/dev/ontology-format/)」），然后只把 `definition` 部分导回去：

   ```bash
   jq '{definition: .definition, expectedDraftHash: "'"$DRAFT_HASH"'"}' core.json | \
     curl -s -X POST "$KUMI/ontology/core/import" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" -d @-
   ```

   返回这套本体的详情和 `changes`（相对原草稿的差异）。

4. 告诉用户：草稿已更新，请在本体页看差异、点 **发布**。

**分支**：409 `conflict`「草稿已被别人改过，请刷新后再改」→ 重新导出、合并后再导入；400 `invalid_definition`（`details.issues`）→ 按问题清单改；400「定义太大了：最多 2 MB」；场景本体可以继续 `GET $KUMI/ontology/<slug>/publish-check` 再 `POST $KUMI/ontology/<slug>/publish { "expectedDraftHash": "…" }`。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：导入返回 200，`changes` 里有新增的指标。

**要交给人的**：公共本体的发布。

**不要这样做**：把整个导出外壳当成 `definition` 传（外壳里没有 `types`，会把草稿清空）；不带 `expectedDraftHash` 覆盖别人的草稿。

## 28. 写一个读本体、带写工具的应用

**目的**：「做一个读 ROAS、能暂停活动、给 Agent 一个写工具的应用」。**约束**：应用由 Kumi 在会话里构建发布（编辑者以上、工作空间开通了应用发布与执行服务）；应用以使用者本人的身份运行；本体动作与写工具每次确认。

**前置**：编辑者以上；工作空间开通了应用发布，平台开通了执行服务；公共本体已发布。

**调用顺序**

1. 在 Kumi 会话里描述需求，并把 `kumi-app.json` 的要点交给 Kumi：

   ```json
   {
     "manifestVersion": 2,
     "name": "ROAS 盯盘",
     "permissions": ["user.read", "data.shared"],
     "ontology": { "use": ["core"], "actions": ["pause_campaign"] },
     "tables": [ { "name": "watchlist", "title": "待观察", "scope": "shared", "columns": [ { "name": "campaign_oid", "type": "text", "required": true }, { "name": "reason", "type": "long_text" } ] } ],
     "tools": [ { "name": "add_to_watchlist", "description": "把一个广告活动加进团队的「待观察」清单。", "parameters": { "type": "object", "properties": { "campaign_oid": { "type": "string" }, "reason": { "type": "string" } }, "required": ["campaign_oid", "reason"] }, "effect": "write" } ],
     "network": [],
     "backend": null
   }
   ```

   `ontology.use` 生成权限 `ontology.read:core`，`ontology.actions` 生成 `ontology.action:pause_campaign`。

2. 页面里取数用 `kumi.ontology.metric("platform_roas", { period: "last_7_days", groupBy: ["campaign"] })`，数字旁显示 `kumi.ontology.sourceLabel(result)`；暂停用 `kumi.ontology.action("pause_campaign", { object: oid })`。
3. `tools.js` 导出 `add_to_watchlist(args, { kumi })`，用 `kumi.tables.watchlist.insert(...)`。
4. Kumi 发布前出确认卡，用户允许后发布。

**分支**：发布被拒「应用用到的权限还没申请」→ 代码用到的 `data.*` / `assets.*` 要写进 `permissions`；`ontology_unavailable` → 本体没发布；使用者执行动作 403 → 这位使用者对本体没有编辑权限。详见「[写一个读本体、带写工具的应用](/zh/dev/app-quickstart/)」与「[应用 SDK](/zh/dev/app-sdk/)」。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：应用已发布，打开时授权页列出「读取公共本体（指标、对象）」「执行本体动作「暂停广告活动」（每次会先请你确认）」。

**要交给人的**：发布确认；使用者第一次打开时的权限确认。

**不要这样做**：在前端自己算 ROAS；在页面加载时调 `ontology.action`；把第三方密钥写进 `tools.js`。

## 29. 在技能里出一张带出处的指标卡

**目的**：技能「双十一战报」要求 Kumi 用一张 KPI 卡展示 ROAS 和花费，每个数都有出处。**约束**：卡片只在有界面的会话里出（API Key、外部客户端发起的运行没有卡片）；卡片里的数字必须能在本会话的工具结果里找到，否则整张卡降级成文字；派生指标用 `$calc`，不要算好再写。

**前置**：会话所在的 Agent 开着交互卡片；本体里有要展示的指标。

**调用顺序**（写进技能正文，给 Kumi 照做）

1. 先用本体算数：`compute_metric` 算 `platform_roas` 与 `spend`（期间 11/1–11/11）。每个工具结果有一个步骤编号，例如 `s2`、`s3`。
2. 用 `$ref` 引用结果里的值出卡：

   ```json
   {
     "type": "kpi",
     "title": "双十一战报",
     "subtitle": "11/1–11/11 · 平台口径",
     "data": { "items": [
       { "label": "ROAS（平台口径）", "value": { "$ref": "s3#/total/value" } },
       { "label": "花费", "value": { "$ref": "s2#/total/value" }, "unit": "currency:CNY" },
       { "label": "转化价值（平台自报）", "value": { "$ref": "s3#/total/numerator" }, "unit": "currency:CNY" }
     ] },
     "sources": [ { "stepId": "s2" }, { "stepId": "s3" } ]
   }
   ```

3. 卡片底部自动出现「来源：ROAS（平台口径） · 实时 · 含 Meta、Google Ads」，点开有「怎么算的」。

**分支**：要派生指标（CPA、环比）时用 `$calc`，例如 `{ "$calc": { "op": "pct_change", "args": [ { "$ref": "s4#/total/value" }, { "$ref": "s4#/previous/total/value" } ] } }`；数字没核对上 → 卡片顶部写「这些数字没有找到出处，只按文字显示」，Kumi 会收到退回原因、用同一个标题重发；`$calc` 的 `op` 只有 `sum`、`avg`、`min`、`max`、`ratio`、`diff`、`pct_change`、`share`，没有乘法；一次运行最多 8 张卡片。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：卡片核对通过，底部有出处。

**要交给人的**：无。

**不要这样做**：在卡片里直接写算好的 ROAS 数字；用户上传的文件不先读出来就当出处。完整组件与字段见 [卡片参考](/zh/dev/ref/cards/)。

## 30. 定义一个系统集成动作，并声明「发出去的样子」

**目的**：为自建 CRM 写系统集成定义，含一个读动作和一个带预览的写动作（给客户群发跟进邮件）。**约束**：新建与修改要编辑者以上；凭据（API Key、令牌）只能在界面里填；写动作默认每次确认；预览只能声明在写动作上，字段只能取参数的 JSON Pointer、同一集成读动作的查数结果或常量。

**前置**：编辑者以上（新建、修改）；发布只要求对这个集成有编辑权限；凭据是整个工作空间共用的（`credentialScope: "workspace"`）时由所有者填。

**调用顺序**

1. 定义（推荐把它交给 Kumi：说「接入数据：我们的 CRM」并附上接口文档，Kumi 会起草、试调用、请你发布；也可以用 `POST $KUMI/resources` 带 `{ "kind": "integration", "name": "Acme CRM", "data": <下面的定义> }` 建草稿）：

   ```json
   {
     "slug": "acme-crm",
     "description": "团队自建的客户管理系统",
     "baseUrl": "https://crm.example.com/api",
     "auth": { "type": "bearer" },
     "credentialScope": "workspace",
     "actions": [
       {
         "name": "get_list",
         "title": "查看客户分组",
         "method": "GET",
         "path": "/lists/{list_id}",
         "input": { "type": "object", "properties": { "list_id": { "type": "string" } }, "required": ["list_id"] },
         "effect": "read"
       },
       {
         "name": "send_followup",
         "title": "给客户分组发跟进邮件",
         "method": "POST",
         "path": "/lists/{list_id}/emails",
         "input": {
           "type": "object",
           "properties": {
             "list_id": { "type": "string" },
             "subject": { "type": "string" },
             "html": { "type": "string" },
             "send_at": { "type": "string", "format": "date-time" }
           },
           "required": ["list_id", "subject", "html"]
         },
         "effect": "write",
         "preview": {
           "component": "email",
           "fields": { "fromName": "Kumi 演示", "fromAddress": "news@example.com", "subject": "/subject", "html": "/html", "recipients": "lookup:list#/member_count" },
           "lookups": [ { "id": "list", "action": "get_list", "input": { "list_id": "/list_id" } } ],
           "impact": [ { "label": "收件人数", "value": "lookup:list#/member_count", "format": "count" }, { "label": "发送时间", "value": "/send_at", "format": "datetime" } ],
           "editable": ["/subject", "/html", "/send_at"]
         }
       }
     ]
   }
   ```

2. 在 **连接与能力 → 系统集成** 里打开它填凭据（凭据只能登录后在界面里填，API Key 不行；工作空间共用的凭据由所有者填）。然后试调用 `get_list`：

   ```bash
   curl -X POST "$KUMI/integrations/$INTEGRATION_ID/test" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{ "action": "get_list", "input": { "list_id": "L1" } }'
   ```

   返回这次调用的结果。试调用写动作（这里的 `send_followup`）要编辑者以上，还要在请求体里加 `"confirm": true`，否则返回 400「这个动作需要确认：请带上 confirm: true 再试」；试调用写动作会真的改外部系统，用测试数据。限定了 Agent 的 API Key 不能试调用，返回 403「限定了 Agent 的 API Key 不能试调用系统集成」。

   发布前可以先 `GET $KUMI/integrations/:id/publish-check` 看还有哪些问题（`problems`）和提醒（`warnings`），没问题再发布（`POST $KUMI/integrations/:id/publish`，要对这个集成有编辑权限）。
3. 之后 Kumi、Agent、应用调 `send_followup` 时，确认卡上显示邮件的样子、收件人数和发送时间，用户可以改主题、正文、发送时间后再执行。

**分支**：保存时校验失败（例如预览字段写成了 `"subject"` 而不是 `"/subject"`、`lookups` 调了写动作、`editable` 路径不在参数里）→ 400 写明哪一项；用 `PUT`、`PATCH`、`DELETE` 的动作必须标 `effect: "write"`；定义里不能放密钥（固定请求头里出现像密钥的值会被拒，改用 `secretHeaders`）；没填凭据或没有动作时不能发布。

**限流与套餐**：429 并发满（`POST /agents/:id/runs` 发起时）→ 按 `Retry-After`（5 秒）重试；429 `queue_full`（`POST /sessions/:id/runs`）→ 按 `Retry-After`（10 秒）退避；429 每个 Key 每分钟 60 次 → 没有 `Retry-After`，自己退避（例如等 60 秒）；402 `plan_required` / `credits_exhausted` → 提示用户，不要重试（配方 25）。

**完成的判定**：集成状态为已发布，试调用读动作成功。

**要交给人的**：填凭据、发布；每次发信的确认。

**不要这样做**：把 Token 写进 `headers`；把写动作标成 `read` 逃避确认；把 `approval` 设成 `false` 让群发免确认。完整字段见 [系统集成定义参考](/zh/dev/ref/integration/)。

## 相关文章

- [用 API Key 调用 Kumi](/zh/dev/api-guide/)
- [REST 参考](/zh/dev/ref/rest/) · [错误码参考](/zh/dev/ref/errors/) · [限额与配额](/zh/dev/ref/limits/)
- [技能包格式参考](/zh/dev/ref/skill-format/) · [应用清单参考](/zh/dev/ref/app-manifest/) · [本体定义格式参考](/zh/dev/ref/ontology-schema/)

相关理念：[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/) · [有后果的事都过同一道闸](/zh/philosophy/one-gate/)
