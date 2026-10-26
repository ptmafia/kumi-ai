# D 等你处理（决策台）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把八类现有的「要人拍板的事」收进一份清单，在「等你处理」页、首页「今天」顶部一行、对话里的 today_brief 三处给出同一份，能拍板、5 秒撤销、恢复原样、撤回。

**Architecture:** 阶段一已有契约（`shared/decisions.ts`、`server/decisions/{registry,service}.ts`、`/api/decisions*`）。本计划每类写一个来源文件注册进去；前端一个仓（store）供页面、侧栏、标签页标题、首页一行、对话卡片共用；today_brief 结果带清单。

**Tech Stack:** Node + TypeORM（sqlite / pg）、React 19、node:test、i18n 字典（zh 源文案 + en / ja）。

**Spec:** `docs/superpowers/specs/2026-10-26-d-design.md`；契约 `docs/superpowers/specs/2026-10-26-decision-contract.md`。

## Global Constraints

- 推荐与理由按固定写法从检测结果取数，不调模型；只有提问的推荐理由来自模型声明的 `x-kumi-reason`。
- 不新增任何通知、弹窗、邮件；铃铛规则不动。
- 侧栏数字只数 `urgency: "blocking"`；`DECISION_DELAY_MS = 5000`。
- 所有用户可见文案走 `msg()` / `t()`，en / ja 字典同步；不露供应商名；不写「一键」。
- 每个来源 `list` 只读库、按 ctx 身份过滤。
- 提交用 `git commit -m … -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 别人的会话 / 别人的规则动作出现在我的清单里（越权）→ 成员只看到自己是发起人的确认与提问：在 Task 1、2 测试里断言成员看不到所有者的。
- 已过期的规则动作还被列出、或拍了报 500 → 过期的不列；拍板时过期给 409 文案：Task 2 测试。
- 5 秒倒计时期间又点了别的件、或离开页面 → 只执行点过且未撤销的；离开页面未到 5 秒的不执行：Task 6 前端模型测试。
- 提问表单不是一题单选（多题 / 必填文本）时在行内乱答 → 只给「在会话里回答」：Task 1 测试。
- 一类来源出错时侧栏数字闪成 0 → 显示「N+」，沿用上次：Task 6 测试（store 合并逻辑）。

---

### Task 1: 会话里的确认与提问（approval、question）

**Files:**
- Create: `server/decisions/sources/approval.ts`、`server/decisions/sources/question.ts`、`server/decisions/sources/common.ts`（共用：我在等的会话与运行、等了多久、原话）
- Modify: `server/decisions/sources/index.ts`（两行 import）、`shared/i18n/locales/{en,ja}/decisions.ts`
- Test: `tests/decisions-sources.test.ts`

**Interfaces:**
- Produces: `myWaitingActions(ctx, now, kind: "approval" | "question"): Promise<{ row: ActionRow; sessionId: string; sessionName: string }[]>`（common.ts；非 detached、运行 awaiting_approval、发起人是我、会话 7 天内）、`lastUserWords(ctx, sessionId, runId): Promise<string | null>`（截 60 字）。
- approval item：id `approval:<actionId>`，score 80，actions `approve`(delay) / `revise`(input required, none) / `reject`(none)，link chat。decide → `decideApproval(ctx, id, approved, reason, undefined, { revise })`。
- question item：id `question:<actionId>`，score 75；单选题且其余题都有默认值时 actions = 每个选项 `option:<const>`（≤4，none）；否则 actions = `[{ id: "open", … }]`（见 Task 4 的 `open`）。decide → `answerQuestion(ctx, id, { values })`，values = 各题 default + 这一题选中的 const。推荐 = 标了 `x-kumi-recommended` 的选项，理由 = 题的 `x-kumi-reason` ?? 推荐项 description；都没有不写推荐。

- [ ] Step 1: 测试：所有者开一个会停在确认卡的运行（scripted-model 的确认工具）→ 所有者清单有 `approval:*`，成员没有；`approve` 后运行继续、清单里没了；`revise` 不写一句 400；提问（ask_user 一题单选带推荐与 x-kumi-reason）→ 推荐与理由写对；选项按钮回答后运行继续；两题带必填文本 → 只有 `open`。
- [ ] Step 2: 跑 → 失败（来源未注册）。
- [ ] Step 3: 实现两个来源与 common.ts。
- [ ] Step 4: 跑 → 通过。
- [ ] Step 5: Commit。

### Task 2: 规则准备好的动作（rule_action）与恢复原样

**Files:**
- Create: `server/decisions/sources/rule-action.ts`
- Modify: `server/ontology/rule-respond.ts`（导出 `metaOf`、新增 `restorePrepared(ctx, actionId): Promise<{ restored: number }>`：按运行记录里执行前的值直接执行反向动作）
- Test: `tests/decisions-rule-action.test.ts`（照 `tests/ontology-rule-respond*.test.ts` 的假平台夹具）

**Interfaces:**
- item：按 `(ruleId, runId, action)` 合并 detached、未过期、在我的会话里的行；id `rule_action:<runId>:<action>`；score 90；`expiresAt` = 最早过期；`hot` = 规则这次算的数里花费（`values` 里键含 `spend` 的求和）> 0 时「还在花钱：昨天 {amount}」；actions `approve`(delay，label「{动作}这 {n} 个」) / `reject`(none) / `deferAction()`。套餐不含写回时 actions 换成 `[{ id: "plan", label: 看套餐, open: { name: "billing" } }]`，推荐框写原因。
- decide approve → 每行 `decideApproval(ctx, rowId, true)`，结果 done「已{动作} {n} 个」，revert `{ label: 恢复原样, data: { actionIds } }`；部分失败写「{ok} 个已{动作}，{fail} 个没成：{reason}」。
- revert → `restorePrepared` 逐个。

- [ ] Step 1: 测试：规则准备 2 个暂停 → 清单一件、标题和推荐列名字、hot 有金额；approve → 假平台两条暂停；revert → 假平台两条恢复；过期的不列；成员看不到。
- [ ] Step 2–4: 失败 → 实现 → 通过。
- [ ] Step 5: Commit。

### Task 3: 评审、成员开通、停了的自动化、口径认证、本体变化

**Files:**
- Create: `server/decisions/sources/{review,setup-request,paused,uncertified-metric,ontology-change}.ts`
- Test: `tests/decisions-sources.test.ts`（续）

**Interfaces:**
- review：id `review:<reviewId>`，score 65，无推荐；`approve`(revert) / `reject`(input required, revert)；decide → `submitReviewResponses(ctx, id, [{ itemId: "", verdict, comment }])`；revert → 评审还开着时删我的意见（新增 `withdrawReviewResponses(ctx, id)` in `server/engine/reviews.ts`），关了 409「评审已经结束，不能撤回」。
- setup_request：只给所有者；未读 `setup_request` 通知；同意导入 → `grantConsent`（revert `revokeConsent`）；系统集成 / 应用 → `open` 动作 + `dismiss`(none，标已读)。
- paused：`detectPending` 的 paused 部分；推荐恢复；`resume`(revert = 再停) / `{ id: "defer", label: 不要了, deferDays: 3650 }`。
- uncertified_metric：`basisStatus(ctx)` 为 `default` 且 `canConfirm`；理由用 `OntoGaps` 里 core 本体最近 7 天 `asked` 的 count 合计；`certify`(revert `unconfirmDefaultBasis`)、`deferAction()`。
- ontology_change：每个能决定变更的本体 `changeList` 的 pending > 0；`open`（去本体页待处理并交给 Kumi）、`deferAction()`。

- [ ] Steps：每类一组「看得到 / 看不到 / 拍板 / 撤回」断言 → 失败 → 实现 → 通过 → Commit。

### Task 4: 契约小补充：导航按钮 `open`

**Files:** Modify `shared/decisions.ts`（`DecisionAction.open?: DecisionRoute`；normalize 允许）、`server/decisions/service.ts`（decide 拒绝 open 动作 400）、契约文档一行；Test `tests/decisions-contract.test.ts`。
- [ ] 测试：带 open 的动作合格；decide 它 400 → 实现 → 通过 → Commit（先于 Task 1 做）。

### Task 5: today_brief 带清单（模型可见）+ ask_user 推荐理由一句

**Files:** Modify `server/engine/today-answer.ts`、`server/today/brief.ts`（`decisions?: { blocking: { title, blocker, recommendation? }[]; later: number }`）、`server/engine/cards/ask-user.ts`（DESCRIPTION 推荐项那句）；Test `tests/today-chat.test.ts`（续）、`tests/kumi-ontology-scope.test.ts`（预算不破）。
- [ ] 测试：today_brief 结果里有 decisions，文案按会话语言；没有时没有这个键 → 实现 → 通过 → Commit。

### Task 6: 前端仓、页面、侧栏、标签页标题

**Files:** Create `src/features/decisions/{store.ts,model.ts,DecisionsPage.tsx,DecisionRow.tsx,UndoBar.tsx}`；Modify `src/app/routes.ts`（`{ name: "decisions" }`、`#/decisions`）、`RouteView.tsx`、`Sidebar.tsx`、`SidebarRail.tsx`、`Shell.tsx`、`src/features/home/HomePage.tsx`、`src/features/home/Today.tsx`（不再画 pending 条目）、`src/features/conversation/*`（today_brief 结果下画 `DecisionList compact`）；locales。
- `model.ts`：`waitedText(since, now)`、`groupView(desk)`、`pendingDelay` 状态机 `{ start(itemId, actionId), cancel(), due(now) }`；`badgeView(prev, next)` 取得中沿用上次。
- [ ] 测试（`tests/decisions-ui.test.ts`，纯函数 + 源码断言风格同 `tests/today-ui.test.ts`）→ 实现 → 通过 → Commit。

### Task 7: 走查、复核、文档、验证、验收页

- 走查脚本 `scripts/decisions-walk-setup.ts` + `scripts/decisions-walkthrough.mjs`（临时库、换端口、假平台），截图到 `~/Downloads/kumi-research/roadmap-shots/d/`：1440 / 390、中英日、键盘、减少动态效果；各状态。
- 两位 opus 复核；修 Critical / Important，每条先红后绿。
- 文档：README、docs/ARCHITECTURE.md、帮助站三语相关页。
- 验证：`npm run check`、`npm test`、pg 相关、帮助站 build、`node scripts/build-mcp-app.mjs`、真实模型小对照。
- 验收页 `~/Downloads/kumi-research/roadmap-acceptance/d.html`。
