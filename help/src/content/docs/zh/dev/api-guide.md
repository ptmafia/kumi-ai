---
title: 用 API Key 调用 Kumi：运行、事件流、确认、幂等
description: 让你自己的系统在没人看着的时候请 Kumi 或某个 Agent 干活：建 Key、发起运行、流式读结果、处理停在「等你确认」的运行、断网安全重试、处理 402 / 409 / 429。
type: how-to
audience: both
assets: [agent, conversation]
capabilities: [A03, T09, X07]
philosophy: [same-kumi-everywhere, one-gate, your-permissions]
roles: [owner, editor, member]
plans: [pro, enterprise]
verified: 2026-10-25@t-trust
---

做完这篇，你的系统能用一个 API Key 请 Kumi 干活：例如每周一 9 点，数据组的定时任务调用一次 `POST /api/agents/<Kumi 的编号>/runs`，内容是「复盘上周 Meta 与 Google Ads 的投放，先写结论，再列 ROAS 最低的 3 个活动」，边跑边把文字流式写进内部看板；运行中如果要暂停某个活动，它会停在「等你确认」，由你的系统转给负责人批。和在 Kumi 里发消息相比，结果一样，口径一样，只是发起人换成了你的系统。

为什么用 API Key 而不是 MCP：MCP 是给「有人在对话里」的外部 AI 客户端；API Key 给没人看着的流程——定时任务、CI、内部系统的按钮。它沿用同一套资产（本体口径、技能、Agent 的指令）和同一道确认闸：Key 的权限不超过创建人，写操作照样要确认，所有调用都记审计。这正是「[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/)」在系统集成侧的样子。

:::note[开始前]
- **谁能建 Key**：工作空间所有者。建好后由你的系统保管。
- **套餐**：专业版、企业版。其他套餐新建 Key 时返回 402 `plan_required`（`feature: "apiKeys"`）。
- **你需要**：要调用的 Agent 的编号。调 Kumi 主助手时，Key 的「可访问的 Agent」里**必须勾选 Kumi**：不勾选时其他 Agent 都能访问，唯独 Kumi 不行（返回 403「这个 API Key 没有勾选 Kumi」）。
- **限额**：每个 Key 每分钟 60 次请求；`POST /agents/:id/runs` 不排队，`POST /sessions/:id/runs` 排队，工作空间排队的运行最多 20 个（部署方可调整，以 [限额与配额](/zh/dev/ref/limits/) 为准）。
:::

## 最快的方式：先让 Kumi 帮你写调用代码

建好 Key 之后，可以在 Kumi 里直接说：

> 给我一段 Python，用 API Key 调 Kumi 的 /agents/:id/runs，流式打印回答，断线后用 Last-Event-ID 接着读。

> 我们的 CI 每晚要跑一次「投放分析 Agent」的评估集，帮我写 GitHub Actions 的步骤，通过率低于 0.8 就失败。

> 运行停在 awaiting_approval 时，怎么用 API 让 Kumi 按我的意见重新准备这一步？给我 curl。

Kumi 会按本页和 [REST 参考](/zh/dev/ref/rest/) 写出可直接改用的代码。Key 本身不要贴进对话：代码里用环境变量读。

## Kumi 做什么，你的系统做什么

| 环节 | Kumi 做 | 你的系统做 |
|---|---|---|
| 认证 | 核对 Key、按创建人当前角色与 Key 的权限取较小的那个、限流 | 在 `Authorization` 头里带 Key，妥善保管 |
| 发起运行 | 建会话（或接着已有会话）、运行、扣积分；`POST /agents/:id/runs` 不排队，名额满了返回 429 | 发请求，带 `Idempotency-Key`；收到 429 按 `Retry-After` 重试 |
| 结果 | 按事件流推送：开始、文字增量、工具调用、等确认、结束 | 读流或轮询 `/runs/:id` |
| 写操作 | 停在 `awaiting_approval`，等人决定 | 转给负责人，或用同一个人的 Key 调确认接口 |
| 出错 | 返回 `{ error, code?, details? }`；并发满、排队满、幂等冲突带 `Retry-After` | 按状态码与 `code` 处理，不要盲目重试 |

## 一步一步接上

1. **建 Key**。所有者打开账号菜单 → **工作空间设置 → API Key**，点 **创建 API Key**，填写下面几项后点 **创建**。

   <!-- shot: api-keys | 「创建 API Key」对话框：用途名称、权限（可编辑 / 可使用 / 只读）、可访问的 Agent（勾选 Kumi）、有效期（90 天（推荐）） -->

2. **复制 Key**。Key 只在创建时显示一次（形如 `kumi_…`），点 **复制** 存进你的密钥管理里。忘了就吊销再建一把。

3. **找到 Agent 的编号**。用 Key 调 `GET /api/resources`，在返回里找 `kind` 为 `agent` 的项：Kumi 主助手那一项的 `data.system` 是 `"kumi"`，其他是你们建的专用 Agent。

   ```bash
   curl -s "https://kumi.example.com/api/resources" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

4. **发起一次运行并流式读结果**。

   ```bash
   curl -N -X POST "https://kumi.example.com/api/agents/$AGENT_ID/runs?stream=1" \
     -H "Authorization: Bearer $KUMI_API_KEY" \
     -H "Content-Type: application/json" \
     -H "Idempotency-Key: weekly-review-2026-11-17" \
     -d '{"input":"复盘上周（周一到周日）Meta 与 Google Ads 的投放：先写结论，再列 ROAS（平台口径）最低的 3 个广告活动和可能原因。","sessionName":"每周复盘 · 11/17"}'
   ```

   请求体：`input`（必填，最长 20,000 字）、`sessionId`（接着一个已有会话，必须属于这个 Agent）、`sessionName`（新会话的名字，不填叫「外部调用」）、`images`、`files`（`{ name, mimeType, data }`，`data` 是 base64，最多 8 个）。

5. **读事件**。带 `?stream=1` 时，响应就是 SSE 事件流，每个事件一帧：

   ```text
   id: 41
   data: {"id":41,"type":"text_delta","data":{"delta":"上周 ROAS（平台口径）最低的是"},"createdAt":1793066400123}

   id: 57
   data: {"id":57,"type":"run_finished","data":{"status":"completed","error":null,"inputTokens":18233,"outputTokens":912,"toolCalls":4},"createdAt":1793066431877}
   ```

   常用的事件类型：`run_started`、`text_delta`（回答的文字增量）、`tool_started` / `tool_finished`、`approval_required` / `approval_decided`、`run_notice`（给人看的提示，例如积分用完进收尾轮）、`run_finished`。长时间没数据时会收到注释行 `: ping` 保持连接。不带 `stream=1` 时返回 201 `{ "runId": "run_…", "sessionId": "…" }`，之后可以订阅 `GET /api/runs/:id/events` 或轮询 `GET /api/runs/:id`。

6. **断线后接着读**。记下最后收到的事件 `id`，重连 `GET /api/runs/:id/events` 时带 `Last-Event-ID: 57` 请求头（或 `?after=57`），从下一个事件继续，不会漏也不会重复。

## 每个选项是什么意思

| 选项 | 含义 | 默认 | 改了会怎样 | 能不能撤回 |
|---|---|---|---|---|
| **用途名称** | 写清楚谁在用，例如「CI 流水线」，方便日后吊销 | — | 只是名字 | — |
| **权限：可编辑** | 可发起运行，也能修改 Agent 等配置；可以调确认接口、跑评估 | 界面默认是「可使用」；接口不传时是可编辑 | Key 的权限不会超过创建人的角色，创建人被降级时 Key 跟着降级 | 吊销后重建 |
| **权限：可使用** | 可发起运行，不能改配置 | 界面默认 | — | 同上 |
| **权限：只读** | 只能读，**不能发起运行** | — | 发起运行会被拒 | 同上 |
| **可访问的 Agent** | 这把 Key 能用哪些 Agent，最多 50 个 | 不勾选 = 全部 Agent（含以后新建的），**但不含 Kumi** | 限定后，只能看到和操作这些 Agent 的会话、运行、确认、评估，也不能新建其他资源 | 吊销后重建 |
| **有效期** | 30 天 / 90 天（推荐）/ 1 年 / 长期有效 | 90 天 | 到期后这个 Key 自动失效 | 吊销立即生效 |
| **Idempotency-Key 请求头** | 同一个值在工作空间里只会发起一次运行，重复请求返回同一个 `runId` 和 `reused: true` | 不带就不去重 | 最长 255 个字符，超了 400 | — |

## 停在「等你确认」时怎么办

Agent 要做有后果的事（暂停广告、调预算、发邮件、写数据表）时，运行停在 `awaiting_approval`，事件流里出现一条 `approval_required`，带 `actionId`、`name`（展示名）、`tool`、`args`，声明了预览时还有 `preview`（发出去的样子）。单次确认默认等 30 分钟，等待时间不算进运行时限。你有两种做法：

- **由你的系统做决定**：用发起这次运行的那个人的 Key（Key 跟着创建人的身份）调确认接口：

  ```bash
  curl -X POST "https://kumi.example.com/api/actions/$ACTION_ID/decision" \
    -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
    -d '{"approved": false, "reason": "大促期间不暂停，周一再看"}'
  ```

  `approved: true` 时可以带 `args` 改参数后执行，但只能改预览里标为可修改的字段。想让 Kumi 按一句话重新准备（相当于确认卡上的 **不，改成…**），带 `"approved": false, "revise": true` 和写明怎么改的 `reason`（必填，空着返回 400「写一句要怎么改」）：这一步不执行，Kumi 按 `reason` 重新准备，再出一个确认。`revise` 只能和 `approved: false` 一起用。只有发起这次运行的人能做决定，换了别人的 Key 返回 403「只有发起这次对话的人能确认这一步」。外部 AI 客户端经 Kumi 的 MCP 服务带来的确认（它提交的改动、`ask_kumi` 运行里的确认）不能用 Key 决定，允许、拒绝都返回 403：高风险的（改广告平台、批量、会改投放的自动化、带自动执行的规则）是「这是高风险操作，只能在 Kumi 里确认」（`code: high_risk_kumi_only`），只能本人登录后在 Kumi 里确认；其余是「这个操作需要登录使用，不接受 API Key」（`code: interactive_only`），由本人在 Kumi 里或那个客户端的确认卡、表单里确认。

- **让人在 Kumi 里确认**：运行所在的会话在 Kumi 侧栏里能找到，确认卡就在里面。免确认名单不能用 API Key 设置：Kumi 主助手的「以后自动执行」只能由本人在 Kumi 会话的确认卡上勾选，用 Key 调 `POST /api/agents/:id/auto-approve` 返回 403「这个操作需要登录使用，不接受 API Key」；专用 Agent 的免确认名单由有编辑权限的人登录后在 Agent 设置里改，对会改外部平台的动作不建议这样做。

API Key 发起的运行没有界面：不出交互卡片、不向人提问、不带应用工具。

## 做完你会看到什么

- `run_finished` 的 `data.status` 是 `completed`；`GET /api/runs/:id` 返回运行状态、用的积分与工具操作记录（已脱敏）。
- Kumi 里多了一个会话（不带 `sessionId` 时新建，类型是外部调用），团队里有权限的人能打开看完整过程、卡片的出处与「怎么算的」。
- 操作审计里记着 Key 的创建、吊销，以及运行中的写操作与确认。

## 常见情况与边界

- **402 `credits_exhausted`**：工作空间这个月的积分用完了，不建运行。提示用户找所有者在「套餐与账单」里购买积分或等下月；自带 API Key 的模型连接不受影响。正在跑的运行会写完一段总结再结束。
- **402 `plan_required`**：`details.feature` 写着缺哪项权益，例如用 Kumi 模型时套餐不含这个档位（`model_tier`）。不要重试，提示升级。
- **409 同一个 Idempotency-Key 正在处理**：上一个同键请求还在启动，响应带 `Retry-After: 1`，1 秒后再发会拿到同一个 `runId`。启动失败时占位会释放，可以用同一个键重试。
- **409 会话正在运行**：同一个会话一次只能跑一个运行。等 `run_finished`，或不带 `sessionId` 开新会话。
- **429 并发满（没有 `code`）**：`POST /agents/:id/runs` 不排队，实例或工作空间同时运行的名额满了就直接返回 429（「当前运行数量已达上限，请稍后重试」或「这个工作空间同时运行的任务已达上限（N 个），请等当前任务结束后再试」），响应带 `Retry-After: 5`。按它重试。
- **429 `queue_full`**：只出现在 `POST /sessions/:id/runs`（这个接口名额满时会排队）：工作空间排队的运行已经有 20 个，响应带 `Retry-After: 10`。按 `Retry-After` 退避，不要立刻重发。
- **429 每分钟 60 次**：「这个 API Key 每分钟最多 60 次请求，请稍后重试」。响应不带 `Retry-After`，自己退避（例如等 60 秒）。轮询 `/runs/:id` 时请拉长间隔，或改用事件流。
- **401「API Key 无效、已过期或已吊销」**：Key 写错、过期或被吊销；创建人被移出工作空间时 Key 也一并失效。
- **还没有 CORS 与 Webhook 回调**：从浏览器直接调接口不可行；结果请用事件流或轮询拿。不要把来自前端的租户标识直接当作授权。

完整的错误码见 [错误码参考](/zh/dev/ref/errors/)，所有接口的参数见 [REST 参考](/zh/dev/ref/rest/)。

## 出了问题

- 402、429、额度相关：见「[套餐与限额](/zh/troubleshoot/plans-limits/)」。
- 运行停住、确认过期：见「[确认与运行](/zh/troubleshoot/confirm-runs/)」。
- 403、看不到某个 Agent 或会话：见「[权限与访问](/zh/troubleshoot/access/)」。

## 相关文章

- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)
- [REST 参考](/zh/dev/ref/rest/) · [限额与配额](/zh/dev/ref/limits/)
- [在 Kumi 之外用上同一套资产](/zh/dev/overview/)
- [Agent 是什么](/zh/agents/what-are-agents/)

相关理念：[在哪里用都是同一个 Kumi](/zh/philosophy/same-kumi-everywhere/) · [有后果的事都过同一道闸](/zh/philosophy/one-gate/)
