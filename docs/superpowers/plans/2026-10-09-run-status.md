# 运行中与等待的状态 —— 实施计划

原型与分析：`~/Downloads/kumi-mockups/loading/`（A.html 为视觉与交互准绳）。用户已确认全部决定（2026-10-09）：
方案 A + B 的光扫；「完成」未读点（持久化）；推理结束留「思考了 N 秒」；运行状态条并进输入框底栏。分支 `feat/run-status`。

## 规则（落进 docs/ui-patterns.md「运行中与等待」）

- 发送瞬间画出署名（真正回答的 Agent：@ 点名的、会话主 Agent），头像缓慢呼吸；署名后一行状态：正在思考… / 正在准备运行环境… /
  正在深入思考… / 正在调用 X… / X 正在工作… / 等待你确认 / 等待你回答。这一行用光扫（B），且是全屏唯一在动的位置。
- 计时：当前这一步 ≥3 秒出现「· N 秒」；≥15 秒下面一行「这一步比较慢。可以先去做别的，运行会在后台继续，完成后侧栏会标出来。」；
  ≥60 秒换成「已经等了 1 分多钟。可以继续等，也可以停止后换个问法。」。
- 文字按块淡入（base），没有竖线光标；输出停顿 >1 秒时末尾出现一个呼吸点。
- 操作行从流式开始就占好高度（不可见），完成时淡入；步骤组完成后折叠用 grid-rows 过渡（panel），不跳。
- 等你处理、失败、已停止：一切循环动画停止；署名后写「没能完成 · 用时 N 秒」「已停止 · 用时 N 秒」。
- 读屏：一个 aria-live=polite 区域，只播阶段变化，两条之间 ≥2 秒、排队只留最新一条；短于 1 秒的工具不播；不播 token 与计时。
- prefers-reduced-motion：呼吸停在实心、光扫变静态文字、淡入与折叠直接切换。
- 输入框底栏（原「Enter 发送」位置）：运行中 · 总时长 · N 个失败 · N 项等你处理（静态，点了跳过去）；输入框上方的状态条去掉。
- 侧栏与全部会话：运行中是静态点（不转圈）；运行结束时你不在这个会话 → 墨靛未读点；打开会话清掉；等你处理的仍是时钟标记。
- 浏览器标签标题：「（N 项等你处理 · M 个新结果）Kumi · …」，只有一种时只写那一种；等你处理的会话不算进新结果。
- 历史加载骨架画成消息形（右气泡、左署名 + 段落）；卡片生成中先占卡片位（标题 + 按类型的固定高度骨架）。

## S 服务端

| # | 内容 | 文件 |
|---|---|---|
| 1 | 迁移 `RunStatus`：表 `session_reads`（userId, sessionId 主键；workspaceId；readAt）、`sessions.lastFinishedAt`、`runs.reasoningMs`；三方言、可重复执行 | `server/db/*` |
| 2 | 运行收尾释放会话时写 `sessions.lastFinishedAt`（含服务中断回收）；开始运行时把发起人的已读点推到现在 | `wiring.ts`、`recovery.ts` |
| 3 | `POST /sessions/:id/read`：readAt = max(now, lastFinishedAt)；列表行 `unread`；bootstrap 与 `/sessions/active` 带 `unreadSessions` | `session-list.ts`、`api.ts` |
| 4 | 推理事件：`thinking_start` → `reasoning_started`，`thinking_end` → `reasoning_finished { ms, totalMs }`；累计写 `runs.reasoningMs`；`runs[]` 带 `reasoningMs` | `events.ts`、`wiring.ts`、`session-read.ts` |
| 5 | 删除会话时清掉已读记录 | 回收站清理处 |
| 6 | 测试：三库迁移、已读 / 未读（两个用户、开始运行、打开、标记）、推理事件与时长 | `tests/run-status.test.ts` |

## F 前端

| # | 内容 |
|---|---|
| 1 | runState：`runStartedAt`、`reasoning`（进行中 since / 累计 ms）；纯函数 `runActivity()` 推出当前阶段与文案、`phaseKey` |
| 2 | `LiveByline`：署名 + 呼吸头像 + 光扫状态行 + 计时 + 15/60 秒说明；结束态（没能完成 / 已停止 · 用时）；挂在最后一轮，发送瞬间出现 |
| 3 | `AssistantText`：rehype 分块淡入、停顿呼吸点、操作行预留；`ReasoningLine`「思考了 N 秒」 |
| 4 | `StepGroup` 平滑折叠；`StatusDot` 运行中静态点 |
| 5 | Composer `status` 槽：`RunStatusBar` 取代 `RunStatusLine`（会话页与调试面板） |
| 6 | `useRunAnnouncer`：读屏播报限流 |
| 7 | 侧栏 / 全部会话：静态运行点、未读点；会话页标记已读（打开、运行结束、页面重新可见）；BroadcastChannel 跨标签同步；标题规则 |
| 8 | 消息形骨架；卡片占位 |
| 9 | i18n 三语；design-lint 绿；单测 |
| 10 | `scripts/run-status-walkthrough.mjs`：脚本化模型控时（首 token 延迟、慢工具、长推理、等确认、失败、停止、@ Agent、子 Agent），帧序列量跳动、单一动画、未读点两标签一致、三种尺寸三语几何、录屏 |

## 交付

合 main → tsc 0、i18n 报告空、三库 0 失败、build、全部走查通过；更新 ui-patterns、API、DATABASE、README。

## 实现记录与验证（2026-10-09，合入 main 04b70b5 之后）

- 与计划的出入：推理计时在 `thinking_end` / `text_start` / `toolcall_start` / `done` / `error` 里先到的那个停（pi-ai 的 `thinking_end` 要到整条流结束才发，单看它会把回答时间算进思考）；迁移改为 `1758000033000-RunStatus`（排在 UiHost 之后）；等你处理的会话显示时钟、不叠加未读点；运行中的发送键、步骤行、侧栏、卡片占位、应用界面占位都不再转圈；跨标签页除了已读，还转告运行开始 / 结束（停在首页的标签页原本不知道有运行、不会轮询）。
- 顺手修的：发送瞬间的乐观一轮没带点名（署名会先写主 Agent）、`sending` 沿用上一次运行的回答者。
- tsc 0；i18n 报告全空；`npm test` 2517 通过 0 失败；pg / mysql（kumi_ld）各 315 个文件全过（mysql 的 engine-wiring 在并行负载下 4 个超时，单独重跑 88/88）；`npm run build` 通过。
- 走查：`run-status-walkthrough` 11 项全过——首字前后署名 y 不变、回复上边缘不变，操作行 32px 预留 → 32px，CLS 0.002；步骤组 50→28px 折叠 7 帧、相邻帧最大 6.8px；每个阶段只有一处循环动画，等你 / 失败 / 停止 / 减少动态效果时为 0；15 秒、60 秒说明；未读点两个标签页与另一台设备一致；三尺寸 × 三语几何。其余 11 个走查全过（cards 的标题断言按新的合并规则更新）。
