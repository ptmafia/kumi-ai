# UI 重构 M2：构建者主路径（Agent 列表、Agent 编辑器） 验收报告

- **计划**：[`2026-09-29-ui-redesign-m2-build.md`](2026-09-29-ui-redesign-m2-build.md)
- **设计**：[`../specs/2026-09-28-ui-redesign-design.md`](../specs/2026-09-28-ui-redesign-design.md)（§8、§9，另涉及 §4、§14、§15.3、§16、§17、§19）
- **M0 报告**：[`2026-09-28-ui-redesign-m0-report.md`](2026-09-28-ui-redesign-m0-report.md)；**M1 报告**：[`2026-09-29-ui-redesign-m1-report.md`](2026-09-29-ui-redesign-m1-report.md)（附录 A.4 是 M2 复用的会话层接口）
- **分支**：`feat/ui-redesign`，范围 `581195c`（M2 计划提交）..`ef268cc`（Task 10 筛选条修复）+ 本报告的提交
- **验收日期**：2026-09-29
- **本报告是独立文档**：SDD 账本 `.superpowers/sdd/2026-09-29-ui-redesign-m2-build/progress.md`、`.superpowers/sdd/m2-plan-review.md`、`.superpowers/sdd/m2-plan-rulings.md` 都是临时文件，M2 结束后会被删除；下面所有判定、遗留问题、预检评审结论都已从这些文件原样或摘要抄录，不依赖它们继续存在。

## 结论

M2 的交付物（Agent 列表 `#/agents`、Agent 编辑器 `#/agents/:id`／`#/agents/new`，以及删除旧 `Dashboard.tsx`／`AgentEditor.tsx`）已经齐全。`npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy` 全部通过，测试从 M2 开始时的 508 个增加到 **590 个**，全部通过，0 跳过（终审修复轮之后是 617 个，见"测试数量变化"）。

Task 10 重跑了 Task 1–8 的全部 8 个浏览器脚本，全部"全部通过"；与 mockup `06-other-screens.html` 的"Agent 列表"和"选项 B"两段逐屏对照，六项检查全部符合，只发现补充说明 A 已预先指出的一处问题（列表筛选条铺满整行），已修复并提交，修复配额只用了 1/5。按 brief 要求专项复核了 Task 8 修复第 1 轮（F1）遗留的"1280 宽栏头只剩约 5px 余量"的顾虑：实测 1280 与 1440 两种宽度下最长的栏头都完整显示在一行内，不需要设计层面重新决定。

## 完成内容

| Task | 内容 | 提交 |
|---|---|---|
| 1 | Agent 配置模型：`model.ts`（默认值、脏检查、校验、失效引用剔除）、`merge.ts`（三方合并） | `3b243f3`、`fd99096`（补两处测试盲区） |
| 2 | Agent 列表页：搜索、就绪/草稿筛选、三列卡片、复制与删除，接入 `#/agents` | `95f3421`、`74265e2`（补多父 Agent 删除文案用例） |
| 3 | 编辑器骨架：页头、分区锚点、基本信息与指令、保存前复查与三方合并、查看者只读，接入 `#/agents/:id` | `43beeb4`、`870e090`（修复第 1 轮）、`8c598d3`（F5 兜底定时器 clearTimeout） |
| 4 | 能力、子 Agent、审批三个分区 | `c2c499c`、`4669b8b`（Skill 版本号等宽、MCP 计数 tabular-nums、id 列表名词表去重） |
| 5 | 记忆与资产、模型与运行两个分区（含数字字段失焦校验） | `2ecfacc`、`b0e5b92`（补查看者只读渲染用例） |
| 6 | 未保存更改浮条与离开保护（路由跳转、后退、刷新、切换工作空间、退出登录） | `b45411a`、`6acd89e`（修复第 1 轮）、`9a46fe1`（去多余的手动清 blockingRef）、`7f1ebc7`（复审残留：replaceRoute 同址直接返回、bypass 只管下一次 hashchange） |
| 7 | 历史版本抽屉与回滚（字段差异、失效引用、载入到编辑器） | `e089270` |
| 8 | 右栏调试对话：组合 `useConversation`／`<Transcript variant="panel">`，懒创建，保存并发送/保存并重试/重新开始/在会话中打开 | `f6d1f87`（`ApprovalBanner` 抽取，M2-X1）、`d5cd12b`（主实现）、`a14540a`（修复第 1 轮 F1–F7） |
| 9 | 删除旧 Agent 列表与编辑器及其样式，走查加入 Agent 列表与编辑器，审计去掉旧编辑器场景 | `bbe4596`、`0e229d5`（`common.tsx` 注释更新） |
| 10 | 验收：全量重验、8 个浏览器脚本重跑、mockup 逐屏对照、修复筛选条问题、写本报告 | `ef268cc`（筛选条修复）+ 本报告的提交 |

所有新建与改动的源码文件（不含待 M3 删除的旧样式 `src/style.css`，它被 Task 9 删减过、现在 1050 行）都在 400 行以内（spec §16.4），最大的是 `AgentEditorPage.tsx`（295 行）与 `model.ts`（272 行）。终审修复轮之后最大的是 `AgentEditorPage.tsx`（329 行）与 `model.ts`（280 行）。

---

## 验证

### 命令与结果（Task 10 Step 1）

| 命令 | 结果 |
|---|---|
| `npm run check` | 通过，0 类型错误 |
| `npm test` | **590 个测试，590 个通过，0 个失败，0 个跳过** |
| `npm run build` | 通过。一条 chunk 765.45 kB（gzip 233.60 kB）大于 500kB 的警告，M0 起就有，属已知问题 |
| `npm run walkthrough` | 34 步全部有截图，0 个 `-失败` 后缀，0 页面错误。目录：`/tmp/pi-ui-walkthrough/2026-09-29T09-38-09-560Z/` |
| `npm run audit:legacy` | 16 步截图，14 条断言全部 ✔（脚本输出"断言通过 14 条"）。目录：`/tmp/pi-ui-audit-legacy/2026-09-29T09-38-56-229Z/` |

修复筛选条问题（见下文）后重跑了一遍 `check && test && build`，590/590 依旧全部通过。

### Task 1–8 浏览器脚本各自覆盖了什么（Task 10 Step 2 重跑，全部"全部通过"）

| 脚本 | 覆盖范围 |
|---|---|
| t1 | `model.ts`/`merge.ts` 的回归冒烟：默认值、校验、三方合并的浏览器级行为 |
| t2 | 列表搜索、就绪/草稿筛选、复制、删除（含被别的 Agent 引用时的文案）、viewer 空状态与隐藏入口 |
| t3 | 保存前复查与三方合并（两个标签页模拟别处保存）、查看者只读（键盘 Tab/Escape）、新建/已有 POST-PUT、找不到 Agent |
| t4 | 能力/子 Agent/审批三个分区：上限与禁用原因、MCP 连接状态、失效引用提示、白名单只能移除 |
| t5 | 记忆三开关依赖关系、`artifactEnabled` 兜底、模型连接与推理档位提示、5 个数字字段失焦校验 |
| t6 | 未保存浮条、离开拦截（侧栏链接、浏览器后退、刷新 beforeunload、切换工作空间）、F2 残留（`replaceRoute` 同址不触发拦截）。**更正**：Task 10 时 t6 并没有"退出登录"这一步，退出登录只由 `tests/agent-unsaved.test.ts` 的接入点静态检查覆盖；终审修复轮起 t6 实跑了退出登录（确认框，以及退出失败后草稿还在） |
| t7 | 历史版本抽屉、字段差异、回滚（含引用失效时"载入到编辑器"）、查看者只读能看历史 |
| t8 | 懒创建、开场问题、首发/保存并发送/保存并重试/重新开始/在会话中打开、Review Focus 2（调试栏"以后自动允许"）与 Review Focus 5（运行中保存）、审批提示条共享组件回归、资产浮层（裁定 M2-24）、新建 Agent 时的调试交接（裁定 M2-12）、Agent 被删后调试区只读（F3）、1280 宽栏头（F1）、交接与 outbox 不残留（F6） |

终审修复轮改过这几个脚本：t6 补了保存进行中离开（P1、P2 各几种选法）与离开动作失败后草稿还在（Minor 4）；t8 补了 P3、Minor 5，原来"bootstrap 看不到新 Agent → 进了「Agent 不存在」→ 交接被丢弃"那段 F6 用例换成 P5（交接现在带着保存结果，走不到那条路径了；"交接只取一次"改由 `tests/agent-debug.test.ts` 与 t8 的"重新打开不再发"覆盖）；t2、t3、t7 补了 Minor 6、7 的断言。修复轮结束时 t1–t8 全部重跑通过。

### mockup 逐屏对照（Task 10 Step 3，六项检查）

用 `/tmp/m2-browser/mockup2.mjs` 定位截取 mockup `06-other-screens.html` 的"Agent 列表"（`/tmp/m2-acceptance/mockup-06-agent列表.png`）与"选项 B"（`/tmp/m2-acceptance/mockup-06-选项B.png`）两段：

1. **列表**：衬线标题"Agent"+副标题；搜索框和「新建 Agent」在右上；筛选条带数量；三列卡片（名称衬线、状态胶囊三重编码、描述两行截断、元信息一行、底部"开始对话/编辑"+运行次数）；没有统计卡/快速开始卡/最近会话/虚线创建卡。**符合**（修复筛选条问题之后）。对照 `/tmp/m2-t10-list/01-Agent列表-筛选条修复后.png`。
2. **编辑器页头**：返回、头像、衬线名称、状态胶囊、上次保存、历史版本、墨色「保存」、⋯。**符合**。对照 `/tmp/pi-ui-walkthrough/2026-09-29T09-38-09-560Z/22-Agent 编辑器.png`。
3. **左栏**：约占 52%（`AgentEditorPage.tsx` 的 `w-[52%] shrink-0`，Task 8 报告实测 569–570px 宽）；顶部分区锚点随滚动高亮（纸色 `bg-selected`，不是强调色）；七个分区顺序（基本信息·指令·能力·子 Agent·审批·记忆与资产·模型与运行）与 spec §9.2、`sections.ts` 的 `SECTIONS` 一致。**符合**。
4. **右栏**：栏头"调试 · 使用已保存的配置 · ↺ 重新开始"；消息/步骤/审批/composer 与会话页共用 `Transcript variant="panel"`；composer 轻阴影（`shadow-composer`）、发送按钮墨靛色；打开资产时浮层盖住对话区、栏头仍可见（裁定 M2-24，实测浮层宽 569.25 与调试栏宽 570.25 只差 1px 边框）。**符合**。对照 `/tmp/pi-ui-walkthrough/…/28-编辑器-调试发送.png`、`/tmp/m2-t8/08-调试-资产浮层.png`。
5. **浮条**：墨色，位于左栏底部居中，不挡右栏输入框。**符合**。对照 `/tmp/pi-ui-walkthrough/…/23-编辑器-未保存浮条.png`。
6. **强调色五处**：逐屏目视没有发现品牌标记、发送按钮（含"保存并发送"）、焦点环、链接（"管理 ↗"、"管理记忆 ↗"）、当前导航细条之外的墨靛色。蓝色 Agent 头像用的是 `agent-blue-fg`（数值恰好与强调色相同），按补充说明第 6 条不算违规。**符合**。

**发现的问题**：列表筛选条米色底铺满整行（补充说明 A 已预先指出），见"发现并修复的问题"一节。这是本轮唯一的修复，配额用了 1/5。

### 调试栏头部专项复核（1280 / 1440 两种宽度）

Task 8 修复第 1 轮（F1）把栏头间距从 8/14px 收紧到 6/12px 后，报告里自述"最长的一种栏头只剩约 5px 余量"。按 brief 要求，用 `/tmp/m2-browser/t10-header.mjs` 复现"调试运行停在审批上时保存"这条会产生最长栏头的路径（"调试" + "配置已更新，下一条消息起生效" + "运行中不能重新开始" + 禁用的「重新开始」），分别在 1280 与 1440 宽度下截图：

- `/tmp/m2-t10-header/01-调试栏头-1280-运行中.png`：全部文字在一行内完整显示，无换行、无截断、无溢出。
- `/tmp/m2-t10-header/02-调试栏头-1440-运行中.png`：同样正常，间距更宽松。

两种宽度都没有出现挤压问题，不需要按补充说明 D 处理为"遗留给 M3 的设计决定"，本轮也不需要再改。

### 基线对照（逐条核对方式）

以下按计划"基线对照"一节的顺序（`2026-09-29-ui-redesign-m2-build.md` "基线对照"一节），列出每一条的核对方式：

| 基线条目 | 核对方式 |
|---|---|
| §0 editor 也能删 Agent；viewer 只读；readOnlyGuard | `tests/agent-list.test.ts`／`tests/agent-editor.test.ts` 的 viewer 用例；t2/t3 浏览器实跑（`becomeViewer` 后断言隐藏写入口、键盘 Tab/Escape 不被拦截）；`/tmp/pi-ui-walkthrough/…/34-查看者-编辑器只读.png` |
| §0 老数据兜底 5 项 | `tests/agent-model.test.ts` 的 `normalizeAgent` 用例，逐项核对 `artifactEnabled !== false`、`autoApprove/subAgentIds \|\| []`、`reasoningLevel \|\| "off"`、`approvalTimeoutSeconds ?? 300`、`starters ?? []` |
| §0 写操作后 `refresh()` | 各 Task 浏览器脚本在保存/删除/复制/回滚/自动允许后都断言 `GET /bootstrap` 已反映新状态 |
| §0 `Confirm` 行为 | 全部改用 `ConfirmDialog`（M0 已验证同等行为），`tests/agent-list.test.ts` 删除确认用例、t2 脚本删除流程断言 |
| §0 `time()` 格式 | 复用 M1 的 `formatTime`，未新增测试（沿用 M1 覆盖） |
| §2 搜索按名称+描述 | `tests/agent-list.test.ts` 的 `filterAgents` 用例 + t2 脚本输入搜索词断言 |
| §2 卡片外观 | `AgentCard` 渲染（design-lint 覆盖 token 使用）+ `/tmp/m2-t10-list/01-…png` 视觉核对 |
| §2 元信息行 | `tests/agent-list.test.ts` 的 `agentMetaLine` 用例（含 I1 修复后先 `normalizeAgent` 再取模型标签） |
| §2 模型标签取值规则 | 复用 M1 `agentModelLabel`，`agentMetaLine` 用例覆盖 demo/非 demo/未配置三种 |
| §2 "运行"→"开始对话" | `AgentCard` 的 `onStart` 调 `go({name:"home", agentId})`；t2 脚本点击断言跳到首页并带上 Agent |
| §2 viewer 空状态 | `tests/agent-list.test.ts` EmptyState viewer 文案用例 + t2 `becomeViewer` 断言 |
| §2 去掉统计卡/快速开始/最近会话/虚线创建卡 | `AgentListPage.tsx` 源码审阅（无这些 DOM）+ 列表截图视觉核对 |
| §3 路由与 key 重新挂载 | `RouteView.tsx` 以 `agentId` 为 key；`tests/routes.test.ts`（M0 覆盖 `fromLegacy`）；walkthrough "旧链接重定向""旧链接已规范化"两步 |
| §3 找不到 Agent 空状态 | `tests/agent-editor.test.ts` "Agent 不存在"渲染用例 |
| §3 dirty 标记与离开确认 | `tests/agent-unsaved.test.ts`（Task 10 时 12 个用例，终审修复轮后 14 个）+ t6 脚本（侧栏链接、浏览器后退、`beforeunload`、切换工作空间四种路径；退出登录在 Task 10 时只有接入点静态检查，终审修复轮起 t6 实跑） |
| §3 数字框不再"清空变 0" | `tests/agent-model.test.ts` 的 `validateAgent` 数字字段用例（`parseNumberField`／`numberError` 没有直接的测试，经 `validateAgent` 间接覆盖）+ `visibleErrors` 用例（失焦后才显示错误）+ t5 脚本（5 个数字字段失焦校验）。`tests/agent-runtime.test.ts` 里没有失焦校验的用例 |
| §3 前端校验与服务端 `agentSchema` 一致 | `validateAgent` 逐字段核对 `server/store.ts` 的 `agentSchema`（Task 1 报告"与代码核对"一节）；`toSavePayload` 剔除失效引用测试 |
| §3 新建 POST、已有 PUT | t3 脚本 POST/PUT 请求断言；终审修复轮起另有 `tests/agent-save-flow.test.ts` 的"新建 POST""已有 PUT"用例 |
| §3 更新时服务端自动存版本 | Task 7 `HistoryDrawer` + t7 脚本 `GET /resources/:id/versions` 断言 |
| §3 并发保护（原为⚠ 无并发控制） | `tests/agent-model.test.ts` 的 `rebaseDraft` 用例（含裁定 M2-25 的白名单场景）+ t3 两标签页模拟 + t8 Review Focus 2（"以后自动允许"闭环）；终审修复轮起保存编排另有 `tests/agent-save-flow.test.ts`（复查、改拉资源表、合并、冲突取消 / 覆盖、F2、accounted、404 后刷新） |
| §3 成功提示/新建跳转/失败提示 | t3 脚本断言 toast 文案与地址栏跳转（`replaceRoute`，不留历史） |
| §3 "保存并运行" 不保留 | `EditorHeader.tsx` 源码审阅（无此按钮）+ 编辑器页头截图核对（裁定 M2-1） |
| §3 删除确认文案/409/级联 | `agentActions.tsx` 复用基线文案；`tests/agent-list.test.ts` 多父 Agent 删除文案用例；`server` 侧 409 行为不变（不改后端） |
| §3 字段表（长度/范围/默认值） | Task 1 对照 `server/store.ts` 的 `agentSchema` 人工逐项核对，当时仓库里没有对应的测试；终审修复轮补了契约测试 `tests/agent-contract.test.ts`（默认值、`NUMBER_FIELDS` 与 `LIMITS` 的边界、名称上限） |
| §3 Skills/工具/MCP 三组 | `tests/agent-capabilities.test.ts` + t4 脚本（含 MCP 连接状态、失效引用提示） |
| §3 子 Agent 上限 5 | `tests/agent-capabilities.test.ts` 的 `SubAgentSection` 用例 + t4 脚本满 5 个禁用断言 |
| §3 审批白名单只能删 | `ApprovalSection` 用例 + t4/t8 脚本（"恢复询问"、自动允许后编辑器显示新白名单） |
| §3 记忆三开关与依赖 | `tests/agent-runtime.test.ts` 的 `MemorySection` 用例 + t5 脚本 |
| §3 模型连接/模型名覆盖在 demo 下仍保存 | `tests/agent-model.test.ts` 的 `draftToPayload` 用例（切回演示模型后模型名覆盖照样保存）+ `tests/agent-runtime.test.ts` 的 `providerOptions` 用例（连接选项）+ t5 脚本 |
| §3 5 个数字字段范围/步长/默认值 | `LIMITS`（Task 1）+ 失焦校验（Task 5）+ t5 脚本 |
| §3 推理档位不支持时的提示 | `tests/agent-runtime.test.ts` 的 `reasoningHint` 用例 |
| §3 右栏概览卡/提示卡不保留 | 右栏由 `DebugPanel` 取代（裁定见基线对照原文），视觉核对 |
| §3 viewer 说明文案 | `tests/agent-editor.test.ts` `EditorHeader` 查看者用例 + `/tmp/pi-ui-walkthrough/…/34-查看者-编辑器只读.png` |
| §3 版本历史与回滚入口（原为⚠ 缺失） | Task 7 全部用例 + t7 脚本 |
| §8 删除不检查子 Agent 引用；版本接口不查角色 | `tests/agent-model.test.ts` 的 `stripDangling` 用例（前端绕开 404）+ t7 脚本查看者能看历史（版本接口本就不查角色，后端不改） |

### spec §17 逐条核对（第 1、7、13、14、16、17 条）

| 条目 | 结论 | 核对方式 |
|---|---|---|
| 1. `artifactEnabled` 用 `!== false` 读取，老数据兜底照旧 | 通过 | `tests/agent-model.test.ts` `normalizeAgent` 用例；`tests/agent-runtime.test.ts` "老数据没有 artifactEnabled 仍默认开"（组件层，语义在 Task 1 单测） |
| 7. 权限三层门槛（owner/editor/viewer） | Agent 列表/编辑器范围内通过；"editor 在工具/MCP 页只读"那部分不属于 M2（属于 M3 的连接与能力页） | `tests/agent-editor.test.ts`/`tests/agent-list.test.ts` 的 owner/viewer 渲染用例；t2/t3/t7/t8 的 `becomeViewer` 断言。**editor 角色本身未在浏览器里实跑**，见"没有验证到的" |
| 13. 子 Agent 上限 5；白名单只删不加；`memoryWrite` 依赖 `memoryEnabled`；模型名覆盖在 demo 下仍保存 | 通过 | `tests/agent-capabilities.test.ts`（子 Agent 上限、白名单）；`tests/agent-runtime.test.ts`（`memoryWrite` 依赖）；`tests/agent-model.test.ts` 的 `draftToPayload` 用例（模型名覆盖）；t4/t5 脚本 |
| 14. 删除确认文案含级联删除说明；运行中 409 提示 | 通过 | `agentActions.tsx` 复用基线文案 `"它的专属记忆和全部会话也会被删除。此操作无法撤销。"`；409 由后端保证，不改后端 |
| 16. `Field` 自动关联 label，`tests/field-label.test.ts` 继续通过 | 通过 | `tests/field-label.test.ts` 在 590 个用例里保持通过；`Field` 未迁移位置，仍从 `src/components/common.tsx` 引入（M3 迁移时需同步这份测试的 import，行为不变） |
| 17. 所有旧 hash 链接重定向到新路由 | 通过 | `fromLegacy`（M0 建立）未改动；`#agent/new`、`#agent/:id`、`#agents` 映射到 `#/agents/new`、`#/agents/:id`、`#/agents`；walkthrough "旧链接重定向""旧链接已规范化"两步 |

### Review Focus 逐条结果（计划 Task 10 Step 4）

计划"Review Focus"一节的五条，逐条写出对应的测试与实跑结果。"修复轮"指 M2 终审之后的修复轮（附录 A）。

| # | 情况 | 单元测试 | 浏览器实跑 | 结果 |
|---|---|---|---|---|
| 1 | 有未保存更改时切换工作空间、点侧栏链接、按浏览器后退或刷新页面：先确认；取消留在原地、草稿不丢；确认才离开 | `tests/agent-unsaved.test.ts`：`leaveGuard` 4 条、`createHashGuard` 6 条、接入点静态检查（`go`、hashchange、切换 / 新建工作空间、退出登录）；修复轮加了 `createLeavePass` 2 条 | t6：侧栏链接、`history.back()`、刷新（`beforeunload`）、切换工作空间，取消与确认各走一遍；修复轮补了退出登录、保存进行中离开（P1、P2）、离开动作失败后草稿还在 | Task 10 通过。终审发现"离开确认时正在保存"会推翻用户的选择（终审 I1），修复轮已修，t6 回归通过 |
| 2 | 两个标签页同时编辑（或调试时勾"以后自动允许"）：不悄悄冲掉别处的修改；没冲突的字段自动合并；同一字段两边都改要确认；别处新绑定的资源不被当成已删除 | `tests/agent-model.test.ts` 的 `rebaseDraft` 用例（含白名单被别处追加、本地恢复询问与别处自动允许并存）；修复轮加了 `tests/agent-save-flow.test.ts`（保存编排的 16 条）与"只改了写法"的两条合并用例 | t3：两个标签页冲突确认、取消不覆盖、没冲突的字段合并、别处新绑定的工具保存后仍在、F2；t8：勾"以后自动允许"时本地描述保留、白名单并入、不提示不弹确认，保存后两者都在 | 通过。Task 10 时编排层只有 /tmp 下的脚本覆盖（终审 I2），修复轮已入库 |
| 3 | 回滚到的版本引用了已删除的资源：不发必然 404 的请求，写明缺了什么，能把其余配置载入编辑器 | `tests/agent-versions.test.ts` 的 `missingReferences` / `describeMissing` / `draftFromVersion` 用例 | t7：删掉工具后打开历史，写明缺了什么、只给「载入到编辑器」，载入后检查再保存 | 通过 |
| 4 | 查看者打开编辑器：控件外观正常、能用 Tab 移动，但鼠标和键盘都改不了值；看不到保存、⋯、回滚和调试区 | `tests/agent-editor.test.ts` 的 `readOnlyGuard`、`EditorHeader`、`BasicSection` 渲染用例；`tests/agent-runtime.test.ts` 的查看者只读渲染用例 | t3：鼠标和空格键都改不了颜色、Tab 能离开、名称只读、不置灰；t7：看不到回滚；t8：看不到调试区；walkthrough 34 步"查看者-编辑器只读" | 通过。Task 9 删掉的审计场景里有"查看者点「状态」下拉不会打开""查看者点记忆开关不会切换"两条，现在没有对应的浏览器断言，只有 `readOnlyGuard` 的单测覆盖（终审 I2 的背景之一） |
| 5 | 调试运行进行中（甚至停在审批上）时保存：保存成功，运行用旧配置跑完；界面标明这一点，不给打断运行的"保存并重试" | `tests/agent-debug.test.ts` 的 `unsavedBarState`、`DebugHeader` 用例 | t8：演示运行停在审批上时保存，断言这次运行的 `snapshot` 里还是旧描述、栏头提示一直留到下一次运行、运行中不给「保存并重试」；回滚同样提示 | 通过 |

---

## 没有验证到的

- **真实模型下的调试运行**：调试对话只跑过演示模型（`isDemoAgent`），没有测流式输出很长、审批超时、断线重连等真实模型场景。
- **MCP OAuth 真授权后的状态**：编辑器"能力"分区里 MCP 连接状态的四种标签（已连接/连接失败/未验证/待授权）只造过"待授权"和"未验证"两种，没有走完整的 OAuth 授权闭环。
- **editor 角色**：所有 Task 都只在浏览器里实测了 owner 与 viewer 两种身份，editor（可编辑但不是 owner）没有单独实跑过；从代码看 `canEditRole` 只区分 viewer 与非 viewer，owner/editor 走同一分支，风险较低，但没有实测。
- **两个真人同时编辑同一个 Agent**：t3、t8 都是用同一个浏览器上下文里的两个 `api()` 调用模拟"别处保存"，不是两个真实标签页/两个真实用户并发操作。
- **纯键盘操作**：t3 用 Tab/Escape 验证过 `readOnlyGuard` 放行这两个键，但没有对整个编辑器（分区锚点、历史抽屉、能力分区的勾选列表）做完整的纯键盘走查。
- **开发模式 StrictMode**：Task 8 报告已注明，调试交接和 outbox 的"只 take 一次"保护只跑过生产构建，没有跑过 `React.StrictMode` 下 effect 执行两次的开发模式。
- **深色模式与移动端**：不在范围内（global constraints 明确排除），未验证。
- **审批等待期间服务端被强杀后重启**（裁定 M2-X2）：Task 8 报告已注明"本 Task 没有复现"，Task 10 同样没有复现（复现需要真实杀掉服务进程并观察运行状态卡在 running）；调试栏"停止"按钮对这种情况是否有效，同样未验证。

---

## 已知限制（接受，不算 bug）

1. **有未保存的更改时按浏览器"后退"**：离开被拦下后，`useRoute` 用 `history.replaceState` 把地址改回编辑器，这会把"上一条"历史记录（例如 `#/agents`）改写成编辑器地址；用户取消后再按一次"后退"，会越过原来的 `#/agents`。hash 路由下没有更好的办法（预检评审 M11）。
2. **复制出来的 Agent 不带免审批白名单**：第一次调用这些工具时会再问一次（裁定 M2-22）。
3. **M2-X2，已知后端问题（说法已按 Task 8 的复现更新）**：审批等待中服务端被强杀后重启，同一会话的下一次运行会一直处于 running。这时调试栏的「重新开始」是禁用的，出路是点「停止」，或者离开编辑器再回来。Task 8 与 Task 10 都没有实际复现"点「停止」是否有效"，这一点未验证，按"未验证"记录，不当作已确认可行的出路。
4. **M2-25 的固有竞争窗口**：页头保存正处在"GET 复查 → PUT"之间时，如果在调试栏勾选了"以后自动允许"，PUT 会用旧的白名单把它覆盖。后端没有 CAS（Compare-And-Swap），触发窗口只有几十毫秒，本次没有专门复现。
5. **同一毫秒内两次别处保存**：`accounted`（Task 3 修复引入的"已处理时间戳集合"）会漏掉第二次合并（M2-2 已接受的局限，触发概率极低）。
6. **保存 toast 暂时挡住调试栏 composer**：编辑器保存时右下角弹 toast"Agent 已保存"，会暂时挡住调试栏 composer 的右侧，几秒后自动消失。spec §14.2 规定 toast 统一放右下角，这里不改（补充说明 B）。Task 10 在 `/tmp/pi-ui-walkthrough/…/28-编辑器-调试发送.png` 里复现了这个现象，确认只是短暂遮挡，不影响功能。
7. **保存期间新输入的内容不会自动带进新会话的输入框**（Task 8 修复第 1 轮 F4 的附带限制）：F4 只保证了 `DebugPanel` 空状态输入框里的内容不会被保存清掉，但这段内容要等用户点「重新开始」回到空状态才会重新看到；如果保存完成后用户直接在已有的调试会话里继续打字，不受这条限制影响。这一条说的是已有 Agent、调试栏在空状态时的情况。
8. **新建 Agent 保存时编辑器以新 id 重新挂载，两处输入会被静默丢掉**：调试框里写了还没发送的内容（终审 P3），以及 POST 与刷新进行期间在左栏继续输入的内容（终审 P4，`task-6-fix1.md` 里控制端曾把它当作 M2-12 已有的行为接受）。**已修复**：终审修复轮 Minor 1，提交 `cabc361`——交接扩成 `EditorHandoff`，新实例以残留的左栏草稿为初始内容（显示成未保存的更改），调试框带上没发送的内容。

---

## 发现并修复的问题

| # | 问题 | 原因 | 修法 | 修复前 | 修复后 | 提交 |
|---|---|---|---|---|---|---|
| 1 | Agent 列表筛选条（"全部/就绪/草稿"）米色底一直铺满整行，M1 全部会话页的同类控件是紧凑的 | `PageHeader` 的 `children` 是 `flex flex-col` 的直接子项，默认 `align-items: stretch` 会把子项拉伸到整行宽；`Segmented` 组件自身的 `inline-flex` 挡不住父容器的这种拉伸 | 在 `AgentListPage.tsx` 里给 `<Segmented>` 包一层 `<div className="self-start">`，不改共享组件 `Segmented` 本身（避免影响 `#/sessions`、`ArtifactSplit` 里别的用法） | `/tmp/pi-ui-walkthrough/2026-09-29T09-38-09-560Z/21-Agent 列表-卡片.png` | `/tmp/m2-t10-list/01-Agent列表-筛选条修复后.png`（并列对照 `/tmp/m2-t10-list/02-全部会话-筛选条对照.png`，两处筛选条现在样式一致） | `ef268cc` |

修复后重跑 `npm run check && npm test && npm run build`，590/590 全部通过（未新增测试：这是纯 CSS 布局修复，写成"检查类名"的测试价值不大，靠修复前后的截图与目测对照验证，做法与 M0 报告 R1/R3 一致）。

本轮修复配额用了 **1/5**，没有触发第二个问题。

---

## 检查过、不算问题的差异

- **页头统计"N 轮"、分栏里的「保存到资产库」、侧栏"新对话"按钮的样子**：M1 已核实过，Task 10 未重新核对（补充说明 B）。
- **编辑器保存时 toast 暂时挡住调试栏 composer 右侧**：spec §14.2 规定右下角，不改，已列入"已知限制"第 6 条。
- **Agent 蓝色头像用 `agent-blue-fg`**：数值恰好与强调色 `accent-ink` 相同，但这是 Agent 颜色 token（spec §4.1），不是强调色的误用，不算违规。
- **调试栏 `DebugPanel` 编排只有浏览器覆盖，没有单独的纯函数单测**：Task 8 review 的 Minor 9 遗留项，控制端裁定本轮不做（task-8-fix1.md"不在本轮修改"一节）。

---

## 与计划的偏差

### A. 执行前预检评审的裁定（附录 D 摘要，全部已在计划修订时落实，此处只做交叉确认）

预检评审（`.superpowers/sdd/m2-plan-review.md`）发现的 1 条 Critical、4 条 Important、13 条 Minor，控制端裁定（`.superpowers/sdd/m2-plan-rulings.md`）全部采纳并在计划修订时落实（计划"修订记录"一节）。Task 10 复核：
- **C1**（保存前复查用旧资源表误删别处新绑定的资源）：Task 3 `useAgentForm.save()` 按裁定 M2-2 在发现新版本时改拉最新资源表，t3 浏览器脚本用两个标签页模拟验证过。
- **I1**（`agentMetaLine` 测试因缺 `providerId` 必挂）：Task 2 `listModel.ts` 先 `normalizeAgent` 再取模型标签，未改 M1 的 `agentModelLabel`。
- **I2**（`ConversationPage.tsx` 会超 400 行）：M2 计划修订记录已说明，Task 8 改为直接组合 `useConversation`/`<Transcript variant="panel">`，不修改 `ConversationPage.tsx`，这条 Important 因架构变化而失去适用对象，不需要再挪文件。
- **I3**（复制带上免审批白名单）：Task 2 `copyPayload` 复制时清空 `autoApprove`，对应裁定 M2-22。
- **I4**（t3/t4/t5 脚本按钮定位在 Task 6 后失效）：`headerSave()` 共用 helper 限定在页头范围内，t3/t4/t5 均未复现这个问题（Task 10 Step 2 重跑确认）。
- **13 条 Minor**（M1–M13）：逐条落实，细节见附录 D。

### B. 计划阶段的裁定（M2-1 … M2-25，摘要见附录 B，全文在计划"裁定（计划阶段）"一节）

全部 25 条在实现过程中没有被推翻，Task 10 复核结论：全部符合最终实现。摘要见附录 B。

### C. 执行过程中的裁定（原样抄录自账本 Progress 里所有以"Ruling"开头的条目，按 Task 标注出处）

- **Ruling M2-X1**（预检阶段）：Task 8 里的 `DebugConversation` 复制了会话页约 10 行的"有 N 个操作等你确认"提示条 → 改为抽成 `src/features/conversation/ApprovalBanner.tsx`，会话页和调试栏共用。— 原样复制逻辑块，评审会判为 Important；抽出一个无状态的展示组件，对 M1 文件的改动极小。— **判断错的代价**：多改一个 M1 文件（`ConversationPage.tsx` 里一处替换）。
- **Ruling M2-X2**（预检阶段）：已知后端问题"审批等待中服务端被强杀后重启，下一次运行一直处于 running"同样影响调试栏。M2 不处理，写进 M2 报告的"已知限制"。— 属于后端边界（本次不改后端）。— **判断错的代价**：构建者遇到时，只能用「重新开始」新建调试会话。
- **Ruling M2-X3**（预检阶段）：评审期间允许下一个 Task 并行实现，前提是两者文件不重叠、后者只消费前者的导出；若前者需修复且会改到共享文件，等后者完成再派修复。— 省下每个 Task 的评审等待时间。— **判断错的代价**：前者修复改了接口时，后者要跟着返工（本轮未发生）。
- **Task 3 Ruling**：I1 用"已处理时间戳集合"（`accounted` ref），恢复"变了就合并"并跳过本表单自己处理过的戳；I2 函数式 `setDraft` + rebase；另修 4 条 Minor（字段不在页面时 toast、锚点平滑滚动期间锁高亮、复查加内容比较、t3 断言保存后表单值不回退）。清单 `task-3-fix1.md`。— 并发保护是 M2 的核心承诺（Review Focus 2）。— **判断错的代价**：没有。
- **Task 4 Ruling**：「管理 ↗」对查看者保持可见。— 目标页（连接与能力）对查看者是可看的只读页，不是写操作入口（spec §14.1 规则 1 只要求隐藏写入口）。— **判断错的代价**：查看者多一个跳转入口，隐藏只需加 `!readOnly`。
- **Task 6 Ruling（复审后）**：I1 确认离开后用 `location.replace`；I2 `useRoute` 模块级 bypass 让 `replaceRoute` 真正绕过拦截；另把 `onChange` 抽成 `createHashGuard` 做行为测试、`WorkspaceMenu` refresh 后只在 hash 未变时经 bypass 跳首页。清单 `task-6-fix1.md`。— 两处都会让用户看到自相矛盾的状态，I2 还会产生重复数据。— **判断错的代价**：没有。
- **Task 6 Ruling（二次复审残留）**：`replaceRoute` 目标与当前 hash 相同时不触发 hashchange，bypass 残留，之后落在同一 hash 的浏览器后退会被静默放行（在首页切换工作空间即可触发）→ 控制端直接修：`replaceRoute` 目标与当前相同时直接返回；`createHashGuard` 的 bypass 只管紧接着的下一次 hashchange，不论命中都作废。先写复现用例确认失败再修。— 会无提示丢草稿；改动小且在 `useRoute.ts`（Task 8 不碰）。— **判断错的代价**：没有。
- **Task 8 Ruling**：回滚成功后也调用 `noteSaved()`（调试运行中回滚时同样提示"下一条消息起生效"）。— 回滚也是一次配置变更，M2-10 的意图覆盖它。— **判断错的代价**：删 2 行。
- **Task 8 Ruling（review 后）**：现在修 Minor 1–6 与 9 的一个用例（禁用原因可见、无会话时隐藏重新开始、`removed` 时调试 composer 只读、保存期间新输入不清、删多余 `saved` ref、handoff 改到 `AgentEditorPage` 取用并在不存在分支丢弃、重新开始时丢弃旧会话残留 outbox）。清单 `task-8-fix1.md`。— 都是用户看得见的行为，改动小。— **判断错的代价**：没有。

### D. 计划勘误（Task 3，供后续 Task 的浏览器脚本注意）

"已载入别处保存的新版本" toast 在复查阶段就弹出、早于 PUT，不能当保存完成信号（应改用 `waitForResponse` 等 PUT 200）；`savedAndClean` 要同时要求 Spinner 消失；`getByLabel` 带序号的文字要 `exact:true`。这条勘误已被 Task 4 之后所有浏览器脚本遵循，Task 10 重跑未复现相关的时序问题。

### E. Task 10 自身的偏差

- 修复筛选条问题时，没有直接给共享组件 `Segmented` 加 `className` 透传（那样对 `#/sessions`、`ArtifactSplit` 两处现有用法零风险，但会让 `Segmented` 的 API 变大），而是在 `AgentListPage.tsx` 里局部包一层 `<div className="self-start">`。— 补充说明 A 的原话"具体看 `AgentListPage.tsx` 的布局"暗示了局部修复；改共享组件需要同时复核另外两处用法在列方向容器里是否也受影响，本轮没有必要引入这个变量。— **判断错的代价**：没有，是等价的更小改动。

---

## 测试数量变化

| | 测试数 | 通过 | 跳过 |
|---|---|---|---|
| M2 开始时基线（`581195c`） | 508 | 508 | 0 |
| Task 10 结束（`ef268cc`，Task 10 实测） | 590 | 590 | 0 |
| 终审修复轮之后（`267c4b6`） | 617 | 617 | 0 |

**新增 82 个，按测试文件列出**：

| 测试文件 | 新增用例数 | 所属 Task |
|---|---|---|
| `tests/agent-model.test.ts` | 23 | Task 1 |
| `tests/agent-list.test.ts` | 9 | Task 2 |
| `tests/agent-editor.test.ts` | 11 | Task 3 |
| `tests/agent-capabilities.test.ts` | 8 | Task 4 |
| `tests/agent-runtime.test.ts` | 6 | Task 5 |
| `tests/agent-unsaved.test.ts` | 12 | Task 6 |
| `tests/agent-versions.test.ts` | 5 | Task 7 |
| `tests/agent-debug.test.ts` | 7 | Task 8（含修复第 1 轮的 `remainingDraft`、F2 用例） |
| `tests/conversation-components.test.ts` | 1 | Task 8（`ApprovalBanner` 渲染用例） |
| 合计 | **82** | |

终审修复轮新增 27 个：`tests/agent-save-flow.test.ts` 16 个（新文件）、`tests/agent-contract.test.ts` 4 个（新文件）、`tests/agent-unsaved.test.ts` +2、`tests/agent-model.test.ts` +2、`tests/agent-debug.test.ts` +1（交接用例一条换成两条）、`tests/agent-versions.test.ts` +1、`tests/agent-list.test.ts` +1。

Task 10 本身（筛选条修复）是纯 CSS 布局改动，没有新增测试；修复前后的截图对照是验证手段，与 M0 报告 R1/R3 的做法一致。

---

## 截图目录

`/tmp` 下的内容机器重启后会丢失。走查可以用 `npm run build && npm run walkthrough` 随时重跑；mockup 截图可以用 `/tmp/m2-browser/mockup2.mjs` 重新生成（临时脚本，不入库）。

| 目录 | 内容 |
|---|---|
| `/tmp/pi-ui-walkthrough/2026-09-29T09-38-09-560Z/` | Task 10 官方走查，34 步，0 页面错误 |
| `/tmp/pi-ui-audit-legacy/2026-09-29T09-38-56-229Z/` | Task 10 兼容性审计，16 条断言全部通过 |
| `/tmp/m2-t1` … `/tmp/m2-t8` | Task 10 Step 2 重跑 8 个浏览器脚本产生的截图（覆盖各 Task 自己报告里引用的同名截图） |
| `/tmp/m2-t10-list/` | 筛选条修复前后对照（`01-Agent列表-筛选条修复后.png`、`02-全部会话-筛选条对照.png`） |
| `/tmp/m2-t10-header/` | 调试栏头 1280/1440 两种宽度专项复核 |
| `/tmp/m2-acceptance/` | mockup 06 整页截图与"Agent 列表"/"选项 B"定位截图 |

---

## 遗留给 M3

- **`useBootstrap` 在调试运行期间仍会轮询**（裁定 M2-19）：调试会话不是 App 眼中的"当前会话"，`shouldPoll` 判定为真时 bootstrap 仍按 spec §5.4 每 5 秒轮询一次。这不是 bug（编辑器表单靠这个机制间接感知别处的自动允许变化），但如果 M3 要优化请求量，需要重新设计"当前会话"的判定范围。
- **`ui/tabs` 仍无页面使用**：`src/components/ui/tabs.tsx` 目前只被 `tests/ui-primitives.test.ts` 引用，是基础组件（spec §16.2），M3 的连接页会用到。
- **`.editor-grid`/`.editor-aside`/`.editor-tabs`**（Task 9 minor deferred）：这三个 CSS 选择器在删除 `Dashboard.tsx`/`AgentEditor.tsx` 之前就已经是死代码（当前 `src` 下搜不到任何文件使用），不属于"只属于这两个旧页面的规则"，Task 9 按"宁可少删，不可误删"原则保留，留给以后专门清理死代码的任务处理。
- **列表删除成功后到 refresh 完成前，已删卡片短暂可见可点**（Task 2 minor deferred，与 M1 `sessionActions` 同一模式；再删会 404 报错、不丢数据）：可以考虑乐观移除，留给 M3 或专门的清理任务统一判断。
- **`accounted` 集合在同一毫秒两次别处保存时会漏合并第二次**（Task 3 minor deferred，M2-2 已接受的局限）；组件卸载时 jump 锁定监听未显式清理（只是 ref，无副作用）。
- **`Pick`/`Field` 仍从 `common.tsx` 引入**（Task 5 minor deferred；M2 使用的是内部已基于新 `ui/select` 的版本，只是没迁移文件位置）；`providerLabel` 对缺 `protocol`/`model` 的畸形数据无测试。
- **回滚成功后 `versions` 会被 GET 两次**（Task 7 minor deferred，`onConfirm` 的 load + `agent.updatedAt` effect 各触发一次，功能不受影响）；`versions` 读取失败的错误态、回滚目标引用已删除 provider 的浏览器路径未实跑。
- **`DebugPanel` 的编排只有浏览器覆盖，没有抽成纯函数单测**（Task 8 review Minor 9 的一部分，本轮控制端裁定不做）。编辑器的保存编排已在终审修复轮抽成 `saveAgentFlow` 并入库测试（`tests/agent-save-flow.test.ts`），`DebugPanel` 的懒创建、交接、重试仍然没有。
- **调试对话在开发模式 StrictMode 下未实跑过**：`handoff`/`outbox` 的"只 take 一次"保护依赖代码推理，没有在 `React.StrictMode`（effect 跑两次）下实测。

---

## 给 M3 作者的注意事项

- **`leaveGuard` 的用法**：只有一个注册位置，后注册的会覆盖先注册的（`src/app/leaveGuard.ts`）。M3 如果有抽屉表单（连接与能力页的编辑抽屉）需要离开拦截，要么改成栈式注册，要么约定同一时间只有一个页面/表单注册这个 guard。
- **终审修复轮改了 `leaveGuard` 的约定**：`ask(leave)` 里的 `leave` 类型是 `Leave = () => unknown`，切换 / 新建工作空间、退出登录把动作的 Promise 交回来（`requestLeave(() => doSwitch(id))`，不再写 `() => void doSwitch(id)`，`tests/agent-unsaved.test.ts` 有静态检查）。编辑器确认离开后不再先丢草稿，而是用 `createLeavePass()` 放行这一次：路由跳转由紧接着那次 hashchange 的检查消费掉，返回 Promise 的动作结束时作废（失败时草稿还在）。保存进行中也会拦，确认框换成"正在保存更改"（`src/features/agents/editor/useLeaveConfirm.tsx`）。M3 的 `useDiscardGuard` 如果照"先放弃再离开"写，离开动作失败时会丢草稿，可以复用 `createLeavePass`。
- **保存编排在 `src/features/agents/editor/saveFlow.ts`**：`saveAgentFlow(deps, state)` 注入依赖，`tests/agent-save-flow.test.ts` 覆盖复查、改拉资源表、合并、冲突、F2、accounted、404 与新建。M3 改 `Field`／`Pick`／`leaveGuard` 时，这份测试和 t6、t8 是 M2 核心承诺的回归保护。
- **`ConfirmDialog` 加了可选的 `cancelLabel`**（默认"取消"），离开确认框在保存进行中用「留下」。M3 Task 1 Step 8 是整份替换 `ConfirmDialog`，替换后的版本必须保留 `cancelLabel`。`useLeaveConfirm.tsx` 是显式传这个 prop 的，漏掉时 `npm run check` 会报 TS2322；t6 里有「留下」可见文案的断言。
- **`readOnlyGuard` 已迁到 `src/features/agents/editor/readOnly.ts`**：M3 的抽屉如果要用同样的"只读 ≠ 禁用"模式，把它挪到 `src/components/` 之类的公共位置，不要直接从 `agents/editor` 目录下 import（那是 Agent 编辑器专属的模块边界）。
- **字段名以 `FIELD_LABEL` 为唯一来源**（`src/features/agents/model.ts`）：表单标签、冲突确认框、版本差异里的字段名都从这里取，M3 如果新增字段展示（例如连接与能力页的字段差异），建议延续这个模式而不是各处硬编码字符串。
- **会话部件在调试栏里的第二种排法**：见 `src/features/agents/editor/DebugConversation.tsx`，与 `ConversationPage.tsx` 并列存在，两者都不修改 `useConversation`/`Transcript` 本身。M3 如果需要在别的窄栏里嵌入会话内容（例如资产库详情页的关联会话），可以参考这个组合方式，而不是改 M1 的会话层接口。
- **node 测试不能 import `@/api`**：纯函数模块和要做 `renderToStaticMarkup` 渲染测试的组件，不能直接或间接 import `@/api`（`sessionActions.tsx`、`useRunStream.ts`、`ConversationPage.tsx`、`WorkspaceMenu.tsx` 都会间接带进来）。类型导入用 `import type`。
- **React 19 静态渲染输出驼峰的 `readOnly=""`**：`renderToStaticMarkup` 下 `readOnly` 输出成驼峰形式，受控 `input` 的 `value` 放在属性最后；写渲染测试正则时要按这个来（m2-facts §8.1，M2 全程验证过这个事实成立）。
- **`useRoute.ts` 的拦截逻辑在 `createHashGuard` 里**：`replaceRoute` 通过 bypass 绕过拦截，bypass 只管紧接着的下一次 hashchange；目标地址和当前相同时，`replaceRoute` 直接返回。拦下之后用户确认离开时，用 `location.replace`。M3 如果新增会触发地址替换的场景，复用 `replaceRoute`，不要重新写一套跳过拦截的逻辑。
- **`WorkspaceMenu` 切换或新建工作空间后，只在地址没变时回到首页**，走 bypass，避免覆盖用户在跳转过程中产生的新地址。
- **`ApprovalBanner` 已抽成共享组件**（`src/features/conversation/ApprovalBanner.tsx`），会话页和调试栏都在用；props 是 `{ count, scrollRoot }`。M3 如果有第三处需要"有 N 个操作等你确认"的提示条，复用它而不是再复制一份。
- **走查与审计脚本**：走查 34 步，截图目录 `/tmp/pi-ui-walkthrough/<时间戳>/`；审计 16 步，M3 计划准备删掉它（连旧页面一起清理）。浏览器脚本的辅助函数（`headerSave`、`barButton`、`savedAndClean`）分别在 `/tmp/m2-browser/harness.mjs`、`t3.mjs`、`t7.mjs` 里，都不入库；M3 如果需要同类辅助函数，照抄一份到自己的临时脚本里。

---

## 附录 A：最终评审与修复

### A.1 终审结论

整分支评审的范围是 581195c..c969a64，由 opus 执行。评审分七轮：模型与合并、列表、编辑器表单与保存、离开保护与路由、历史与回滚、调试栏、清理与脚本；之后又做了一轮串联推演和一轮报告抽查。评审还写了探针 P1–P5，放在 `/tmp/m2-final-review/`，并实际跑过。

结论是 **With fixes**：Critical 0 条，Important 2 条，Minor 9 条，另有 13 条放下不判。

**Important（已全部修复）：**
1. **离开确认不知道有保存正在进行。** 用户选了「放弃更改」，结果 Agent 照样被创建、修改照样被保存，页面还会被 `replaceRoute` 拉回编辑器。有交接时，还会自动发出调试消息。P1、P2 在人为延迟下复现了这个问题。
   - 修法：离开拦截改为感知保存状态，`isBlocking` 同时看 blocking 和 saving。
   - 保存进行中触发离开时，弹"正在保存更改"：「保存完成后离开」会等保存结束，成功才离开，失败就留下；也可以选「留下」。
   - 新建分支只在页面仍停在 `#/agents/new` 时才换地址、做交接。离开已经换页时，只提示"Agent 已保存"，并带「打开」按钮。
2. **保存编排只有 `/tmp` 下的浏览器脚本覆盖。** 修法是抽出 `src/features/agents/editor/saveFlow.ts` 的 `saveAgentFlow(deps, state)`，写法与 M1 `flows.ts` 相同，即注入依赖的纯函数。node 测试覆盖 9 个分支：
   - 无变化；
   - 别处改过、没有冲突；
   - 有冲突后取消；
   - 有冲突后覆盖；
   - 复查期间有新输入；
   - 404 后刷新；
   - `accounted`；
   - 失效引用按最新资源剔除；
   - 新建。

**Minor（除一条外全部修复）：**
1. 新建时重新挂载会丢输入。修法是把交接数据扩成 `{ send, debugDraft, formDraft, saved }`。
2. POST 成功但 refresh 失败。修法是先用 `saved` 作为 original；页面处于 removed 状态时，页头显示最后一次已知的保存时间。
3. 后台合并不再改动用户正在输入的字段。合并 effect 改成函数式更新；判断"本地没改"时，先比较原始值。
4. 确认离开后改用一次性放行（`createLeavePass`），不再先丢草稿。这样离开动作失败时，草稿还在。
5. 页头保存进行中时，调试栏进入发送中状态。
6. 标签表只保留一个来源；版本差异里的白名单显示可读名。
7. 查看者说明统一为"所有者或编辑者"。列表页空状态保留 spec 原文"请联系所有者"。
8. 补了 `agentSchema` 契约测试，覆盖默认值和数字边界。
9. 去掉多余的导出。

没修的一条：页头「保存」的禁用原因仍然放在 `title` 里（外层 span）。原因见 A.3。

### A.2 修复轮与复审

- **修复提交**：`6922cbb`（saveFlow）、`cabc361`（I1、Minor 1/2/4/5）、`267c4b6`（Minor 3/6/7/8/9）、`29572a7`（报告更正）。测试从 590 增加到 617。
- **限定范围复审**（opus）：I1、I2、Minor 1–9 和报告更正全部 ADDRESSED。评审确认 `saveAgentFlow` 是原样搬迁，9 个分支的测试都是真断言。实现者提出的 5 条偏差都可以接受：
  - Minor 3：只改了写法、规范值没变的字段，在别处也改了时取别处的值；
  - Minor 5：只有调试 composer 可发送时，才切到发送中；
  - I1 额外做了两件事：保存期间又改了内容，再选「保存完成后离开」时改问要不要放弃；保存中 `beforeunload` 也会拦；
  - `leaveGuard` 的 `Leave = () => unknown`，调用方把 Promise 交回来；
  - t8 的 F6 用例由 P5 取代。
- **复审遗留，由原修复者修复**（`32bb77d`、`852e9fb`，测试从 617 增加到 623）：
  - **N1（Important）**：保存停在"覆盖别处的修改？"时发起离开，两层确认框互相等待，页面卡死。修法：离开请求到达时，先把待定的覆盖确认按"取消"结算，再弹普通的"放弃未保存的更改？"。覆盖确认改用 `editor/answerGate.ts` 实现"一次问、一次答"。t6 补了这条回归。
  - **N2**：`cancelLabel` 原来用展开写法传入，改成显式传参。`ConfirmDialog` 如果少了这个 prop，tsc 会报错。
  - 放行在 `leave()` 同步抛错时要复位；`setSaving(false)` 放回 `finally`；补上"首轮校验不查模型连接"的用例。
- **最终验证**：
  - `npm run check`、`npm test`（623/623）、`npm run build` 全部通过；
  - `npm run walkthrough`：34 步，0 失败；
  - t3 28 条、t6 43 条、t8 62 条断言全部通过。

### A.3 终审相关的裁定

- **Ruling**：Important 1、2 全部修复。Minor 1–9 中，除"页头保存的禁用原因仍用 `title`"外全部修复。报告更正 7 处。
  - 原因：I1 推翻了用户明确的选择，还把用户放弃的内容写进了服务端；I2 是 M3 修改共享部件之前的安全网。
  - **判断错的代价**：本轮改动面大，由 opus 执行，并经过两轮复审。
- **Ruling**：页头「保存」的禁用原因保持用外层 span 的 `title` 显示。
  - 原因：预检 M1 已经裁定过；spec §14.1 规则 2 允许用 tooltip。
  - **判断错的代价**：只能悬停才看得到原因。改成可见旁注只需要几行代码。
- **Ruling**：终审"放下不判"的 13 条，全部同意不做。它们分别是：
  - M2-25 的窗口；
  - 后退拦截改写历史；
  - 回滚会恢复白名单；
  - toast 遮挡；
  - 轮询开销；
  - 查看者可见「管理 ↗」；
  - 「重新开始」懒清空；
  - 后端没有 CAS；
  - 没有相应环境的场景；
  - `ApprovalBanner` 不看 `prefers-reduced-motion`；
  - 死 CSS 与 chunk 警告；
  - `StartersEditor` 用下标作 key；
  - 切换工作空间时可能闪一帧。
  - 原因：spec 明文规定、已记录的裁定或已知限制，或者超出 M2 范围。
  - **判断错的代价**：各条影响都小，需要时单独立项。
- **Ruling**：复审遗留 N1 与小瑕疵交给同一位修复者处理，没有再派第二轮修复。
  - 原因：改动集中；N1 会卡死页面、丢草稿。
  - **判断错的代价**：没有。

### A.4 给 M3 的补充（在"给 M3 作者的注意事项"的基础上）

- `leaveGuard` 的新约定：
  - `Leave = () => unknown`；
  - 返回 Promise 的离开（切换工作空间、退出登录），由调用方交回；
  - 确认离开后，用 `createLeavePass` 放行，不先丢草稿。
  - M3 的 `useDiscardGuard` 要按这个约定写。
- M3 Task 1 Step 8 整份替换 `ConfirmDialog` 时，必须保留 `cancelLabel`（`useLeaveConfirm` 在用它）。
- 可以复用的纯函数范本：`saveFlow.ts`（`saveAgentFlow`、`leaveAfterSave`、`leavePrompt`）和 `answerGate.ts`。

---

## 附录 B：全部裁定（计划阶段 M2-1…M2-25 + 执行中新增）

### 计划阶段（摘要。全文见计划"裁定（计划阶段）"一节，`2026-09-29-ui-redesign-m2-build.md`；部分条目的依据与代价在这里有删节，例如 M2-10 的代价少了后半句）

- **M2-1**：编辑器没有"保存并运行"，也没有"开始对话"按钮；试运行在右栏调试对话里完成。— spec §9.1 的页头清单里没有这两个按钮，§9.3 用调试栏取代它们。— 判断错的代价：想在正式会话里跑的构建者要多点一次。
- **M2-2**：并发保护纯前端实现：保存前 `GET /resources/:id` 比对 `updatedAt`，变了就做三方合并；两边都改了同一个普通字段时弹确认；发现新版本时用当场拉取的 `GET /resources` 做校验和剔除。— 后端整份覆盖、没有条件写。— 判断错的代价：复查与写入之间仍有几十毫秒的竞争窗口；每次保存多一个请求。
- **M2-3**：保存时自动去掉已删除的 Skill/工具/MCP/子 Agent 引用，并在对应分区用文字提示。— 服务端删除 Agent 不检查子 Agent 引用，之后父 Agent 保存会 404。— 判断错的代价：没注意到提示的用户会发现某个已失效的引用在保存后消失了。
- **M2-4**：回滚目标版本引用了已删除的资源时，不发回滚请求，改为写明缺了什么，并提供"载入到编辑器"。— 服务端回滚会重新校验引用，必然 404。— 判断错的代价：多一个入口。
- **M2-5**：版本行的时间写"存档于 {时间}"。— 服务端版本的 `createdAt` 是存档时间，不是保存时刻。— 判断错的代价：和直觉略有出入，抽屉顶部用一句话解释。
- **M2-6**：没有改动时「保存」禁用（新建除外）。— 每次保存都占一个版本名额，最多 20 个。— 判断错的代价：没法"原样再存一次"。
- **M2-7**：前端校验把"只有空白的提示词"也当作空，比服务端严。— spec §9.5 要求；服务端的 `min(1)` 不去空白。— 判断错的代价：没有实际用途的纯空白提示词存不进去。
- **M2-8**：`isDirty` 把 id 列表按集合比较，取消再勾选同一项不算改动。— 否则浮条会在用户"什么都没改"时出现。— 判断错的代价：只调整顺序不算改动。
- **M2-9**：`readOnlyGuard` 放行 Tab / Shift+Tab / Escape。— 旧实现拦截全部按键，键盘用户会被困住。— 判断错的代价：没有。
- **M2-10**：调试运行进行中（包括停在审批上）时允许保存；本次运行继续用发起时的配置跑完。浮条只给「保存」，保存后栏头显示"配置已更新，下一条消息起生效"。实现上用一个布尔 `savedDuringRun`（过度设计建议第 1 条采纳后的简化）。— spec §9.4 没写运行中的情况。— 判断错的代价：用户要等这次运行结束后自己重发。
- **M2-11**：「保存并重试」= 保存 → 新建一个调试会话 → 重发上一条调试输入；旧调试会话保留。— 在旧会话里重发，模型会看到上一次的回答，测不出新配置的效果。— 判断错的代价：会话列表里多一条调试会话。
- **M2-12**：新建 Agent 时在调试栏发送 = 先 POST 保存 → 用 `location.replace` 换成 `#/agents/<id>`（不留历史）→ 新挂载的编辑器接过这条输入，建调试会话并发送。— 编辑器以 agentId 为 key 重新挂载。— 判断错的代价：右栏会重新挂载一次，一闪。（终审补记：实际代价还包括调试框里没发送的内容、保存期间左栏的输入随重新挂载丢失，以及保存后的刷新失败时新实例显示"Agent 不存在"；终审修复轮已修，见"已知限制"第 8 条。）
- **M2-13**：列表卡片上 viewer 看不到"开始对话"，看到"查看配置"。— 新建会话是写操作（spec §14.1 规则 1）。— 判断错的代价：viewer 少一个入口。
- **M2-14**：卡片元信息只列出非零的计数。— mockup 两种写法都有，取省略零的一种，一行放得下。— 判断错的代价：没有 MCP 的 Agent 不显示"0 MCP"。
- **M2-15**：删除确认在这个 Agent 被别的 Agent 当作子 Agent 时，追加一句说明。— 基线文案原样保留，只是追加；服务端不检查这类引用。— 判断错的代价：没有。
- **M2-16**：未保存浮条用 `shadow-pop`。— 它浮在内容之上，属于允许的"浮层"。— 判断错的代价：去掉一个类。
- **M2-17**：浮条上的「放弃」先确认"放弃未保存的更改？"。— 误点会丢掉全部修改。— 判断错的代价：多点一次。
- **M2-18**：调试运行期间「重新开始」禁用，并在按钮旁写明原因。— 否则会留下一个还在后台跑的调试会话。— 判断错的代价：要先停止。
- **M2-19**：调试运行期间 bootstrap 仍按 spec §5.4 每 5 秒轮询。— 不为此改 `useBootstrap` 的语义。— 判断错的代价：调试运行期间多一些 bootstrap 请求。
- **M2-20**：列表卡片的"近 7 天 N 次运行"在满 100 条时加 title 说明；0 次时写"近 7 天未运行"。— spec"文案里不承诺精确"，更准确的描述。— 判断错的代价：与 mockup 文案不同。
- **M2-21**：「重新开始」= 清空调试区，下次发送时才新建调试会话，旧会话不删除。— 立刻新建会在用户不再发送时留下空会话。— 判断错的代价：与 spec 字面不同；点了重新开始却不发送，就不会留下空会话。
- **M2-22**：「复制」出来的 Agent 清空免审批白名单。— 复制出来的 Agent 往往会改提示词和用途，继承白名单是一个审批上的口子。— 判断错的代价：复制出来的 Agent 第一次调用这些工具时会再问一次。
- **M2-23**：有未保存的更改时，编辑器 ⋯ 菜单里的「复制」显示为"复制已保存的配置"。— 复制走的是服务端已保存的那一份。— 判断错的代价：菜单文字变长。
- **M2-24**：调试栏里点资产卡片，`ArtifactSplit` 以浮层盖住调试栏的对话区（栏头仍可见），关掉回到对话。— 调试栏本身约占 48%，放不下再分一栏。— 判断错的代价：看资产时看不到对话，要先关掉浮层。
- **M2-25**：不给 `useConversation` 加 `onAutoApproved` 回调，靠 `refresh()` 与三方合并间接同步白名单。— 少一条跨层回调，也不用改 M1 的部件。— 判断错的代价：`refresh()` 失败时要等下一次 bootstrap 刷新才显示新白名单；保存前复查会兜底，不会冲掉白名单。

### 执行中新增（原样抄录自 SDD 账本 Progress，详细文字见"与计划的偏差"C 节）

M2-X1、M2-X2、M2-X3（预检阶段）；Task 3 Ruling（accounted 集合）；Task 4 Ruling（"管理 ↗"对查看者可见）；Task 6 两条 Ruling（location.replace + bypass；replaceRoute 同址直接返回）；Task 8 两条 Ruling（回滚调 noteSaved；修复第 1 轮 F1–F7）。

---

## 附录 C：留到后续各期的次要问题（Minor，来自 SDD 账本，按 Task 列出）

- **Task 2**：删除成功后到 refresh 完成前，已删卡片短暂可见可点（与 M1 `sessionActions` 同一模式；再删会 404 报错、不丢数据）；viewer 且 0 个 Agent 时页顶说明由 `EmptyState` 承担（plan-mandated，语义到位）。
- **Task 3**：同一毫秒两次别处保存时 `accounted` 会漏合并第二次（M2-2 已接受的局限）；组件卸载时 jump 锁定监听未显式清理（只是 ref，无副作用）。
- **Task 5**：`Pick`/`Field` 仍从 `common.tsx` 引入（内部已基于新 `ui/select`；M3 清理 `common.tsx` 时要挪到新位置）；`providerLabel` 对缺 `protocol`/`model` 的畸形数据无测试。
- **Task 7**：回滚成功后 `versions` 会被 GET 两次（`onConfirm` 的 load + `agent.updatedAt` effect）；`versions` 读取失败的错误态、回滚目标引用已删除 provider 的浏览器路径未实跑。
- **Task 8**：`DebugPanel` 编排只有浏览器覆盖，没有抽成纯函数单测（review Minor 9 的一部分，控制端裁定本轮不做）；Agent 在别处被删（`removed`）之后，调试栏空状态里的开场问题按钮仍然可以点（输入框是禁用的，发不出去）。
- **Task 9**：`.editor-grid`/`.editor-aside`/`.editor-tabs` 已无人使用但不在旧文件（`Dashboard.tsx`/`AgentEditor.tsx`）的提取结果里，按"宁可少删"原则保留，留给以后专门清理死代码的任务处理。

---

## 附录 D：执行前的预检评审（每一条及控制端的处理）

评审对象：`docs/superpowers/plans/2026-09-29-ui-redesign-m2-build.md`（修订前），依据 spec、基线、mockup 06、`.superpowers/sdd/m2-facts.md` 与实际代码。评审结论：**1 条 Critical、4 条 Important、13 条 Minor**，另有 2 条"过度设计建议"。控制端裁定见 `.superpowers/sdd/m2-plan-rulings.md`，全部条目均已落实到计划修订与后续 Task 实现里。

| 编号 | 问题摘要 | 控制端处理 |
|---|---|---|
| C1 | 保存前复查剔除失效引用时用的是页面上旧的 bootstrap 资源表，会把别处刚新建、刚绑定的资源当成"已删除"静默剔掉 | **采纳**：发现新版本时改拉最新的 `/resources` 做校验和剔除，同时避免"模型连接在别处被改动就误报已删除"；评审给出的替换代码可以直接用（落实为裁定 M2-2） |
| I1 | Task 2 `agentMetaLine` 测试夹具缺 `providerId`，用例按原计划写法必挂 | **采纳**：`listModel.ts` 先 `normalizeAgent` 再调用 `agentModelLabel`，不改 M1 的 `agentModelLabel` |
| I2 | `ConversationPage.tsx` 按计划改完是 405 行，超过单文件 400 行上限 | **采纳**（后因架构调整而自然解决）：M1 终审修复轮抽出 `useConversation`/`<Transcript variant>` 之后，Task 8 改为直接组合这些部件，不再修改 `ConversationPage.tsx`，这条 Important 因此失去适用对象 |
| I3 | 「复制」把免审批白名单一起带上，新 Agent 没经过审批卡就带着"以后自动允许" | **采纳**：复制时清空 `autoApprove`，新增裁定 M2-22（"白名单只能从审批卡添加"） |
| I4 | t3/t4/t5 脚本按钮定位到 Task 6 之后会因为出现两个「保存」按钮而 strict mode 报错 | **采纳**：统一用 `headerSave()`／区域限定定位，不用裸 `.first()`；Task 10 重跑确认未复现 |
| M1 | 页头「保存」的禁用原因只在 `title` 上，禁用按钮的 `title` 悬停不出来，用户看不到 | **采纳**：外面包一层带 `title` 的 `span`，测试改为断言这个 span |
| M2 | Agent 列表页对查看者隐藏了写入口，但页顶没有说明 | **采纳**：`PageHeader` children 里加 `role="note"` 说明文字，t2 补断言 |
| M3 | 五处空断言/弱断言（`/<svg/`、`/bg-ink/`、`check(true, …)` 等） | **采纳**：全部按评审建议改成更精确的正则或删除 |
| M4 | 「重新开始」的实现语义（懒清空）与 spec §9.3 字面（立刻新建）不同，且未写成裁定 | **采纳**：新增裁定 M2-21，说明懒清空与"懒创建"设计一致 |
| M5 | 整数字段输入"12.0"时 `isDirty` 认为没改，`validateAgent` 却报错，浮条不出现导致用户无从下手 | **采纳**：整数字段接受整数值的小数写法，保存时写入整数 |
| M6 | 字段名在表单、冲突确认框、版本差异里不完全一致（例如带不带单位） | **采纳**：统一以 `FIELD_LABEL` 为唯一来源，单位放进 help 文案 |
| M7 | `src/features/agents/list.ts` 与目录 `list/` 同名，容易看错（M1 曾因类似问题改过 `composer.ts`） | **采纳**：改名为 `listModel.ts`，同步 import 和测试文件名 |
| M8 | 裁定 M2-14 的依据（"mockup 省略零"）与 mockup 实际写法不完全相符 | **采纳**：改写依据为"mockup 两种写法都有，取省略零的一种" |
| M9 | 字数计数、"已选/上限"、MCP 行的 URL 等字体用法超出或偏离 §4.2 的等宽清单 | **采纳**：计数类改无衬线 + `tabular-nums`；MCP 行 URL 改等宽；版本号 `v{n}` 算作 ID，保持等宽 |
| M10 | 有未保存更改时，⋯ 菜单「复制」没有说明复制的是已保存的那份 | **采纳**：文案改为"复制已保存的配置"（裁定 M2-23） |
| M11 | 被拦下的"浏览器后退"会用 `replaceState` 改写上一条历史记录，取消后再退一次会越过原来的地址 | **接受这个限制**：hash 路由下没有更好的办法，写入 M2 报告"已知限制"（本报告第 1 条） |
| M12 | 集合字段（如 `autoApprove`）按整个字段处理三方合并，会把"本可以自动解决"的场景（一边加、一边没动）也弹冲突确认 | **采纳**：`SET_KEYS` 做集合级三方合并（并集减差集），只有同一 id 一边加一边删才算冲突 |
| M13 | effect 在没有冲突、只是静默合并了别处新版本时，用户正看着的字段会在手下变掉而没有提示 | **采纳**：合并了本地没改过的字段时弹 `toast.info("已载入别处保存的新版本")`；只改白名单的合并不提示 |
| 过度设计建议 1 | `configStamp` + `debugConfigState` + `sentStamp` 三层状态换来的"配置已更新"提示，实现成本偏高 | **采纳**：简化为一个布尔 `savedDuringRun`，运行中保存成功时置真，下一次发送时清零 |
| 过度设计建议 2 | "载入到编辑器"（M2-4）及配套的第二个确认框，spec 只要求回滚本身 | **不采纳**：保留。服务端回滚遇到失效引用一定 404，用户仍然需要一个能找回旧提示词的入口；按 spec 本意回滚应当总是可用 |

Task 10 复核：预检评审提到的每一条修法，在对应 Task 的报告与本报告"与计划的偏差"一节都能找到对应的落实记录，没有发现"计划已改但实现漏改"的情况。
