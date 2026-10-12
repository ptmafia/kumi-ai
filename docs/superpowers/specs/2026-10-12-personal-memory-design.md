# 个人记忆：「关于你」与参考聊天记录（2026-10-12）

用户原话：「我和 GPT 沟通得越多，它就越了解我做的事儿，而且是润物细无声的那种……背后肯定有一个人或 agent 在默默梳理，我也同样想要。」

做法参照常见 AI 助手的记忆：**保存的记忆**（关于你的长期了解）加上**参考聊天记录**（以往对话的摘要）。用户不用做任何事：聊完一段时间后，后台默默整理；之后不管用哪个 Agent 开新对话，AI 都自然知道。

与已有记忆的关系（[资产治理设计 §9.4](2026-10-07-asset-governance-design.md)）：记忆资产（`kind: "memory"`）有工作空间级与 Agent 级两种，是**团队配置**——由搭建者写、Agent 用 `remember` 写，挂在 Agent 上。个人记忆是**这个人的**：只有本人看得到，对他用的所有 Agent 都生效，由后台整理而不是 Agent 主动调用。两者都注入系统提示词，各在一节。

## 1. 用户看到什么

- 工作空间设置新增「个性化」（所有角色都有，账号菜单里也有入口），叫法参照常见 AI 助手的「个性化 → 记忆」：
  - 「参考已保存的记忆」开关：整理并使用「关于你」；
  - 「参考聊天记录」开关：新对话开始时参考以往对话的摘要；
  - 「关于你」列表：类别、内容、来自哪段对话（能点开；对话删了写「来自已删除的对话」；自己改过写「你修改过」）、更新时间；可以改（内容与类别）、删；
  - 「导出」（JSON）、「清空全部记忆」（二次确认）。
- 「数据与存储」：所有者能整体关闭「个人记忆」；其他人看到状态。数据处理说明多一条。
- 会话里：后台整理改了关于你的记忆后，你下次打开这段对话时，输入框上方安静地提示一次「已更新记忆（n 条）· 管理记忆」（看到就算看过）。不进铃铛：铃铛有未读数，会打扰。
- 对话里说「记住……」「忘掉……」：Agent 用 `remember` / `forget_memory` 直接改你的个人记忆。

## 2. 取舍

| 问题 | 选择 | 理由 |
|---|---|---|
| 存哪里 | **单独建表** `user_memories`，不给记忆资产加 `scope: user` | 资产是团队的东西：资产库列表、工作空间所有者的管理权、分享、版本、回收站、审计都围着它转。个人记忆要「管理员也看不到内容」，放进资产就要在每一处 ACL、列表、导出里开例外；单独一张表，所有读写都按 `(workspaceId, userId = 本人)` 过滤，天然隔离，字段（类别、来源会话、确认时间、置信度）也不用塞进资产的 JSON |
| 对话摘要存哪里 | 新表 `session_digests`（一段对话一行），不放会话表 | 摘要与整理进度（`upTo`、`version`、提示计数）是个人记忆的数据，跟会话的生命周期一起删；不给 `sessions` 加列，免得和会话列表、未读等查询纠缠 |
| 开关存哪里 | `memberships` 加两列 `memoryOn` / `chatRefOn`（默认 1）；工作空间整体开关放 `workspaces.settings.personalMemory.enabled`（默认开） | 与「自动规则每日汇总邮件」同一做法：每人每个工作空间一份 |
| 什么时候整理 | 会话最后一条消息过去 **30 分钟**、且有没整理过的新消息 | 用户已确认；太早会把一段话拆成几次整理，太晚「下一次对话」用不上 |
| 往期对话怎么检索 | **关键词匹配摘要**（中文切字对、英文按词），封装在 `ChatHistoryRetriever` 接口后面 | 用户已确认先这样；以后换语义检索只换实现 |
| 用哪个模型整理 | 工作空间有 Kumi 模型连接 → 本区域的**经济档**；否则**工作空间默认模型**；都没有（只有演示模型）→ 不整理 | 整理是后台的、量大的小任务，不该用会话 Agent 的旗舰模型 |
| 个人记忆的工具 | 跟着 Agent 的「记忆」能力（新建 Agent 默认开）：开着就有 `remember`（默认写个人记忆，不需要「保存记忆」）、`forget_memory`（删个人记忆）、`search_memory`（一并检索）；「关于你」那一节不论 Agent 设置都注入 | 搭建者关掉记忆的 Agent 不多出工具（不改它的工具面与费用）；了解用户这件事本身对所有 Agent 生效 |
| 在哪些会话里生效 | 只在**本人发起的真实会话**（`kind = conversation`）里：API Key、应用、评估、试用、自动规则的会话都不带；**别人分享给我、我在里面继续的会话也不带** | 会话的主人能看到正文，记忆写进回复就露出去了；评估要结果稳定 |
| 「已更新记忆」放哪里 | 会话里一行（下次打开时），不放铃铛 | 不打扰 |

## 3. 表结构（迁移 `1758000056000-PersonalMemory`）

```
user_memories                                  -- 「关于你」
  id               VARCHAR(64) PK               -- um_ + 32 位十六进制
  workspaceId      VARCHAR(64)
  userId           → users(id) ON DELETE CASCADE
  content          TEXT                         -- 一句话，≤ 300 字
  category         VARCHAR(16)                  -- role / project / preference / routine / other
  sourceSessionId  VARCHAR(64) NULL             -- 来自哪段对话；对话删了保留这一列，界面显示「已删除的对话」
  origin           VARCHAR(16)                  -- auto（后台整理）/ agent（对话里说「记住」）/ user（自己在设置里改的）
  confidence       INTEGER DEFAULT 70           -- 0–100
  createdAt / confirmedAt / updatedAt  BIGINT   -- confirmedAt：最后一次被对话确认（同一件事再被说起会刷新）
  INDEX idx_user_memories_owner (workspaceId, userId, confirmedAt)

session_digests                                -- 对话摘要与整理进度，一段对话一行
  sessionId        VARCHAR(64) PK
  workspaceId, userId(→ users CASCADE), agentId
  summary          TEXT                         -- ≤ 400 字；「参考聊天记录」关着时不写
  keywords         TEXT                         -- 空格分隔，检索用
  upTo             BIGINT DEFAULT 0             -- 整理到哪条消息（消息时间）
  version          INTEGER DEFAULT 0            -- 条件更新的版本号
  noticeCount      INTEGER DEFAULT 0            -- 「已更新记忆」改了几条，看过清零
  noticeAt         BIGINT NULL
  updatedAt        BIGINT
  INDEX idx_session_digests_owner (workspaceId, userId, updatedAt)

memberships + memoryOn INTEGER DEFAULT 1, chatRefOn INTEGER DEFAULT 1
```

每人每个工作空间最多 200 条，超出时删置信度最低、最久没确认的那条。

## 4. 后台整理（`server/memory/consolidate.ts`）

**触发**：顶层运行结束（`onRunFinished`）且会话是本人的真实会话、开关至少开一个 → `ensureJob(工作空间, "memory", 会话 id, sessions.lastFinishedAt + 30 分钟)`。一段会话一个任务（`scheduled_jobs` 唯一键）。

**处理**（调度器认领后）：

1. 会话还在、是 `conversation`、发起人还在工作空间、工作空间与本人的开关至少开一个；否则结束（删任务）。
2. 正在运行 → 30 分钟后再来；距最后一条消息不到 30 分钟（期间又聊了）→ 改到「最后一条 + 30 分钟」。
3. 没有整理进度就建一行（`version = 0`，`INSERT … ON CONFLICT DO NOTHING`），读出 `version`、`upTo`。
4. 读主分支上 `upTo` 之后的消息，**只读用户与助手的文字**：工具结果（包括本体里标了个人信息的数据）、隐藏的系统说明一律不读。没有新的用户消息就结束。
5. 选模型、查积分：积分用完 / 套餐不含这一档（402）→ 跳过，不报错、不记错误（新消息留着，下次运行结束后再排）。
6. 一次模型调用：输入是已有记忆（`m1`、`m2`… 短引用，不暴露 id）、这段对话之前的摘要、新消息（最近的 12,000 字，每条最多 1,500 字）；输出 JSON：

   ```json
   {"summary":"…","keywords":["…"],"memories":[
     {"action":"add","category":"preference","content":"用户……","confidence":0.8},
     {"action":"update","ref":"m1","content":"用户……"},
     {"action":"retire","ref":"m2"}]}
   ```
7. **一个事务里**：`UPDATE session_digests SET version = version + 1, upTo = …, summary = …, keywords = … WHERE sessionId = ? AND version = 读到的值`——影响 0 行说明别的实例已经处理过这一段，什么都不写（记忆一条不动）；成功就逐条应用记忆变更（最多 8 条），过规则（§4.1），`add` 与已有条目去重（同类里相似度 ≥ 0.6 当作同一件事：**新的说法覆盖旧的，来源换成这次的对话**），`update` 改写那一条（冲突时以新的为准），`retire` 删除；改了几条就记在 `noticeCount`。
8. 处理完发现期间又有运行结束（`lastFinishedAt` 变了）→ 按新的最后一条再排；否则删任务。

**幂等与多实例**：调度器的认领本身是条件更新（同一任务同一时刻只有一个实例在跑）；万一两个实例都读到同一个 `version`（心跳过期被回收后原实例还活着），整理结果的提交仍以 `version` 为条件，只有一个能提交。

**失败与退避**：模型报错、超时（单次 60 秒）、结果不是 JSON → 抛出，调度器 1 分钟后重试，连续 3 次失败推迟 1 小时（`server/engine/scheduler.ts`）。任务本身 120 秒超时。

**计量**：`meteredStream`，`usage_events.source = "memory"`（用量页「记忆整理」/ Memory updates / メモリの整理），记在对话主人名下，`sourceRef` = 会话 id。Kumi 模型扣积分；自带 Key 只记 tokens；内部套餐不限。

### 4.1 不记的内容（`shared/personal-memory.ts` 的 `memoryRejectReason`，测试 `tests/personal-memory-rules.test.ts`）

后台整理与 `remember` 都过这一道（也写进了给模型的提示词）：

| 原因 | 规则（举例） |
|---|---|
| 像密钥、Token、密码 | `sk-…`、`ghp_…`、`AKIA…`、`Bearer …`、JWT、「密码是 / token: / api key =」后面跟值、私钥头 |
| 个人信息 | 邮箱、手机号、国际电话、身份证号、银行卡号、「住址 / 家庭地址 / 护照号」 |
| 别人的个人信息 | 「同事 / 老板 / 客户 / 他 / 她 / 小王……的 电话 / 地址 / 生日 / 工资 / 健康……」 |
| 本体里的业务数字（会变，以本体为准） | 数字 + 元 / 万 / 亿 / % / 单 / 件……；货币符号 + 数字；ROAS / CTR / GMV … 后面跟数字；「花费 / 预算 / 转化率 … 是 N」 |
| 一次性的临时请求 | 以「帮我 / 请 / 麻烦」开头；带「这次 / 今天 / 明天 / 刚才」；英文 please / this time / today |

标了个人信息的本体数据只会出现在工具结果里，整理不读工具结果，所以不会进入记忆。

## 5. 新对话自动带上（`server/memory/inject.ts`）

**a) 关于你**：`server/engine/harness.ts` 的系统提示词回调在 `buildSystemPrompt(...)` 之后**独立追加**一节（每次模型请求现读，运行中途 `remember` 写的下一轮就有）：

```
## 关于用户（个人记忆）
以下是从这位用户以往的对话里整理出的了解，可能过时；与用户现在的说法不一致时，以用户现在说的为准。自然地用上，不要逐条复述，也不要说「根据记忆」。用户要你记住什么，用 remember 保存；要你忘掉某条，先用 search_memory 找到它（结果里有 id），再用 forget_memory 删除。
- 角色：用户负责小红书和抖音的投放
- 偏好：用户的周报喜欢用表格
（另有 N 条没有列出，需要时用 search_memory 检索。）
```

上限 1,500 字、30 条（约 600 tokens）。裁剪顺序：角色 → 偏好 → 项目 → 常做的事 → 其他，同类按最近确认；放不下的跳过、写明省略了几条。

**b) 参考聊天记录**：`before_run` 钩子。新会话第一条消息（这个会话只有一个顶层运行）时，用这条消息在本人往期对话的摘要里检索，取最相关的 3 段，作为一条隐藏消息（`role: custom`、`customType: "kumi.chat_history"`、`display: false`）附在用户消息后面——存进会话，重放、换模型、压缩前后模型都看得到，会话里不显示，整理时也不读：

```
（系统附上的往期对话参考，不是用户说的话。……可能过时，以用户现在说的为准；用得上就自然地用，用不上就忽略。）
1. 「小红书抖音投放分工」（2026-10-12）：用户负责小红书和抖音的投放，讨论了投放周报的写法：用表格、先给结论。
```

后续轮次：**话题明显变了**才再取一次——这一句至少 4 个关键词，且与这个会话之前的 6 句用户消息的关键词重合不到 15%（`topicShifted`）。

检索接口：

```ts
interface ChatHistoryRetriever {
  search(q: { workspaceId; userId; text; excludeSessionId; limit }): Promise<{ sessionId; title; at; summary; score }[]>;
}
setChatHistoryRetriever(r)   // 以后换成语义检索
```

现在的实现 `keywordRetriever`：本人最近 300 段有摘要的对话（回收站里的、别人发起的不算），标题 + 摘要 + 关键词里命中的关键词数打分，至少命中 2 个。

**c) 不用调工具**：上面两样都是自动带上的；`search_memory` 仍在（深入检索时用，个人记忆的结果带 `scope: "personal"` 与 id）。

**d) 记住 / 忘掉**：Agent 有记忆能力时，`remember` 默认写个人记忆（`origin = agent`，过规则，被拦下时告诉模型原因）；只和这个 Agent 的工作有关的事实传 `scope: "agent"`（需要 Agent 开了「保存记忆」）。`forget_memory` 的 id 以 `um_` 开头时删除个人记忆，否则照旧停用工作空间 / Agent 记忆。

## 6. 用户控制、隐私与安全

- **只给本人**：所有接口（`/api/me/memory*`）只认登录的本人（API Key 403），所有读写都按 `(workspaceId, userId = 本人)`；工作空间所有者也读不到别人的条目与摘要。
- **导出 / 删除**：「导出」下载自己的条目与摘要（JSON）；「清空全部记忆」删除条目、清空摘要正文，**整理进度保留**——已经整理过的旧对话不会再被整理一遍、把刚清掉的又学回来。
- **删除对话**：会话的清理钩子（`onPurge("conversation")`）一起删摘要与整理任务；它产生的记忆保留，来源显示「已删除的对话」。会话进回收站时摘要不再被检索。
- **移出成员**：他在这个工作空间里的个人记忆与摘要一起删除。删用户时外键级联。
- **审计**：只记开关切换（`settings.personalMemory`、`memory.settings`，带开 / 关）与清空（`memory.clear`，只带条数），不记内容。
- **工作空间关闭**：不注入、不整理、不排任务；个人的开关在界面上显示为关且不能改；已有条目保留，本人仍能查看、修改、删除。

## 7. 成本估计

每次整理一次模型调用：提示词约 800 tokens；已有记忆通常 10–30 条（300–900 tokens）；之前的摘要约 150 tokens；新消息通常 2–4 千字（约 2–4 千 tokens），上限 12,000 字。输出通常 200–400 tokens，上限 1,200。

| | 输入 | 输出 | 经济档（如 DeepSeek Flash $0.3 / $1.2 每百万） | 积分（× 1.3 ÷ $0.005） |
|---|---|---|---|---|
| 典型一次 | ~4k | ~300 | ~$0.0016 | ~0.4 |
| 上限一次 | ~14k | 1.2k | ~$0.0056 | ~1.5 |

频率：每段会话每次「聊完停 30 分钟」整理一次（中途继续聊会推迟，不会多算）。一个人一天 10 段对话约 4 积分。工作空间没有 Kumi 模型、用默认模型（可能是高级档）时成本按那个模型的单价算，计入用量「记忆整理」。注入的「关于你」与往期摘要每次请求约多 600–1,200 tokens 输入（随会话的提示词缓存）。

## 8. 测试与走查

- `tests/personal-memory-rules.test.ts`：不记的内容、相似度、关键词、话题变化、注入裁剪。
- `tests/personal-memory.test.ts`（三库）：运行结束排整理、测试时钟推进前后、整理出的条目与摘要、计量、会话里的提示；新对话的系统提示词与往期参考；话题变化再取；规则拦截与合并；update / retire；两个实例并发只提交一次；积分用完跳过；失败退避；个性化接口（改、删、开关、审计、清空、导出）；只看得到自己的；remember / forget_memory；删除对话；工作空间关闭。
- `tests/personal-memory-ui.test.ts`、`tests/db-migration-personal-memory.test.ts`。
- `scripts/memory-walkthrough.mjs`：生产构建 + 假模型，把会话的最后活动时间往前拨 31 分钟（等价于时钟推进），走查服务的定时任务真实整理；420 / 1280 截图。

## 9. 后续

- **临时对话**（不进记忆、不参考记忆）：这一期不做。
- 语义检索：换 `ChatHistoryRetriever` 的实现（向量或全文索引），接口不变。
- 一段会话里别人（被分享后继续聊的人）说的话：现在只在会话发起人自己的运行结束时排整理，整理读整段对话；以后可以按运行的发起人拆开。
- 「关于你」的手动新增（现在只能对 Agent 说「记住……」）。
