# UI 重构 M3：其余页面与全局收尾（连接与能力、资产库、工作空间设置、登录与启动） 验收报告

- **计划**：[`2026-09-29-ui-redesign-m3-rest.md`](2026-09-29-ui-redesign-m3-rest.md)
- **设计**：[`../specs/2026-09-28-ui-redesign-design.md`](../specs/2026-09-28-ui-redesign-design.md)（§10–§14、§16–§19）
- **基线**：[`../specs/2026-09-28-ui-redesign-baseline.md`](../specs/2026-09-28-ui-redesign-baseline.md)（§0、§4–§8）
- **前几期报告**：[M0](2026-09-28-ui-redesign-m0-report.md)、[M1](2026-09-29-ui-redesign-m1-report.md)、[M2](2026-09-29-ui-redesign-m2-report.md)
- **分支**：`feat/ui-redesign`。M3 计划提交是 `99d2047`（在 M2 终审修复轮期间提交）；执行范围是 `9921c4f`（M2 报告附录 A）..本报告的提交
- **验收日期**：2026-09-30
- **本报告是独立文档**：SDD 账本 `.superpowers/sdd/2026-09-29-ui-redesign-m3-rest/progress.md`、预检评审 `.superpowers/sdd/m3-plan-review.md`、控制端裁定 `.superpowers/sdd/m3-plan-rulings.md`、技术事实 `.superpowers/sdd/m3-facts.md` 都被 git 忽略，是易失文件。下面的裁定、遗留和预检结论都已原样或逐条抄进本报告，不依赖这些文件继续存在。
- **这是 UI 重构的最后一期**。第 11 节汇总 M0–M3 的最终状态，并给出用户统一验收用的截图目录 `/tmp/ui-redesign-final/`。
- **`/tmp` 产物的归档**（2026-09-30，工作区移除前）：M0–M3 四份报告引用的 `/tmp/<名字>/…` 都复制到了本机仓库的 `.superpowers/sdd/2026-09-28-ui-redesign/tmp/<名字>/…`，目录名不变；被 git 忽略的 SDD 草稿（事实文件、预检评审与裁定）放在同目录的 `sdd/`。归档只在本机，说明见那里的 `README.md`。

## 结论

M3 的交付物已经齐全：连接与能力四个 Tab、资产库与资产详情、工作空间设置六个子页、登录 / 初始化 / 启动 / 断连都换成了新页面；旧页面和兼容层（`Resources.tsx`、`Settings.tsx`、`Auth.tsx`、`ArtifactPanel.tsx`、`common.tsx`、`src/style.css`、`legacyNavigate`、`.legacy-page`、Button / Badge 的旧 variant、tokens 的旧别名、`ui-audit-legacy.mjs`）全部删除；design-lint 规则 1–7 全部生效。

Task 14 做了四件事：
- **全量验证**：`npm run check && npm test && npm run build && npm run walkthrough && node /tmp/m3-browser/all.mjs` 全部通过。测试从 M2 结束时的 623 个增加到 **748 个**，全部通过，0 跳过。走查 53 步，0 页面错误。11 个浏览器脚本共 202 条断言，全部通过。
- **mockup 逐屏对照**：发现 5 处需要修的问题，修复配额 5/5 全部用完。其中 2 处是预检留下的 M6、M12，3 处是对照时新发现的。每处都先写出能复现问题的断言，确认它在修复前失败，再改代码，每处单独提交。
- **遗留**：超出配额和决定不修的问题，写在第 10 节。
- **最终验收截图**：整理了 39 张，放在 `/tmp/ui-redesign-final/`，清单见 11.5。

"验证"一词在本报告里都写明了验证的是哪种情况、哪些没有验证。完整的"没有验证到的"见 2.6。

**终审修复轮之后**（M3 整分支终审 I1、I2、M1–M8 与两条遗留，过程与结果见附录 A）：测试 **760 个**（含复审 N1 的修复 `bd90340`），走查 **55 步**，最终验收截图 **40 张**。本报告正文里受这一轮影响的数字和结论已经就地更新，并注明"终审修复轮"；其余数字仍是 Task 14 验收时的实测。

---

## 1. 概述

### 1.1 完成内容

| Task | 内容 | 提交 |
|---|---|---|
| 1 | 共享部件：`Field` / `Pick` 迁到 `src/components/Field.tsx`；新增 `FormRow` / `SwitchRow`、`PermissionNote`、`FilterChips`、`useDiscardGuard`（接 M2 的 `leaveGuard` 与 `createLeavePass`）、`usage.ts`、`url.ts`；`readOnlyGuard` 迁到 `src/components/readOnly.ts`；`ConfirmDialog` 新增 `blockedReason` | `c2d7ea5`、`80e0920`（修复第 1 轮）、`24fc7de`（控制端：对话框面板 className 抽成常量） |
| 2 | 连接与能力页骨架与「工具」Tab：搜索、480px 抽屉、JSON 实时校验、历史与回滚、被使用时不能删；提示抬到抽屉底栏之上（裁定 M3-17）；删除 `ui-audit-legacy.mjs`（裁定 M3-1） | `b1e4532`、`44622df`（修复第 1 轮） |
| 3 | 「MCP」Tab：连接测试与保存并测试（新建时就地换成保存下来的这一条）、抽屉的「工具」页、OAuth 三态（裁定 M3-2）与授权页链接；MCP 状态抽成 `src/app/mcpStatus.ts`，M2 编辑器也改用它 | `67e383a`、`b7fcf13`（修复第 1 轮） |
| 4 | 「Skills」Tab：拖放上传、上传前写出限制、480px 抽屉里用下拉选文件（裁定 M3-13）、单文件下载、二进制文件不读内容（裁定 M3-14） | `d08ca4a` |
| 5 | 「记忆」Tab：范围筛选、超过 6 行折叠、立即生效的开关、抽屉表单、编辑时保留 `source`（裁定 M3-12） | `f666504`、`29619d2`（控制端：称谓统一）、`551d640`（修复第 1 轮） |
| 6 | 资产详情页 `#/assets/:id` 与资产的全部纯函数：大资产不能改描述时提前写明（M3-5）、来源 Agent 已删除时置空（M3-6）、来自会话（M3-7）、版本选择、下载、新窗口 | `f7a2bff`、`b0c4e7f`（控制端：版本号等宽） |
| 7 | 资产库 `#/assets`：搜索、按来源筛选、4 列沙箱缩略图（进入视口才挂载）；删除 `Resources.tsx`、`ArtifactPanel.tsx` | `880e6d5`、`5bca1a5`（控制端：缩略图以滚动容器为 root，预检 M7） |
| 8 | 工作空间设置骨架（左侧导航、权限说明、非所有者就地重定向）与「模型连接」子页；删除旧 `Settings.tsx`（裁定 M3-19） | `438b84a` |
| 9 | 「成员」「API Key」子页：加载 / 失败 / 空状态、抽屉表单、明文弹窗的五种意外关闭都先确认（M3-10）、过期与吊销用中性色（M3-15） | `83951f2`、`df3d540`（控制端：复制成功后收起手动复制说明） |
| 10 | 「脚本执行」「操作审计」（操作人、中文 action、加载更多，M3-4）、「数据与存储」（构建时注入 Pi Core 版本） | `ad16806`、`2cc737d`（修复第 1 轮） |
| 11 | 居中单卡片的登录与初始化、启动中、断连卡片；外壳遗留（个人菜单名字与邮箱同一行、工作空间设置说明行、关掉即清空的搜索框与新建名称、会话菜单禁用原因写成小字）；删除 `Auth.tsx` | `e137d7d`、`6e355d7`（控制端：邮箱 maxLength=200） |
| 12 | 全局收尾：删除 `style.css`、`common.tsx`、`legacyNavigate`、旧 variant、旧别名，新页面依赖的 base 规则迁入 `base.css`；design-lint 规则 1–7；NOTICES 去掉 next-themes；M2 编辑器页头「保存」的禁用原因改成可见小字 | `3c8ed63`、`24be0b2`、`743446b`（修复第 1 轮） |
| 13 | 走查补上 spec §18.3 第 7–9 步（连接页抽屉、设置页逐个子页、退出登录），以及查看者三步；接住原审计脚本的四项检查 | `1e614f7` |
| 14 | 验收：全量验证、残留与门禁复查、强调色核对、mockup 对照、5 处修复、本报告 | `445ce49`、`1aff9b6`、`a568d83`、`db655bf`、`699684a` + 本报告 |

所有源码文件都在 400 行以内（spec §16.4），见 2.2 第 4 条。

### 1.2 起止提交

`git log --oneline 9921c4f..HEAD` 共 31 个提交（不含本报告），从 `c2d7ea5`（Task 1）到 `699684a`（Task 14 第 5 处修复）。M3 计划本身是 `99d2047`，它排在 M2 终审修复轮之间，所以不在这个范围里。

### 1.3 测试数量

| 时点 | 测试数（全部通过、0 跳过） |
|---|---|
| M2 结束（`9921c4f`） | 623 |
| Task 1 / Task 1 修复 + Task 2 / Task 2 修复 | 637 / 666 / 670 |
| Task 3 / Task 4 / Task 5（含 Task 3 修复） | 679 / 683 / 700 |
| Task 6 / Task 7 / Task 8 / Task 9 | 712 / 714 / 724 / 729 |
| Task 11 / Task 10 / Task 12 / Task 12 修复（Task 13 不加测试） | 733 / 738 / 741 / 743 |
| Task 14 五处修复之后 | **748** |
| 终审修复轮之后 | 759 |
| 复审 N1 修复之后（最终，`bd90340`） | **760** |

新增 125 个：
- 新增 10 个测试文件，共 118 个：`connections-tools`（33）、`connections-mcp`（17）、`m3-shared`（15）、`assets`（12）、`connections-memory`（11）、`settings`（10）、`settings-audit-data`（6）、`auth-page`（5）、`settings-people`（5）、`connections-skills`（4）。
- 其余 7 个来自已有文件：`design-lint` 从 6 个增加到 11 个；`ui-primitives`、`app-state`、`bootstrap-loader` 各加 1 个（都是 Task 14）；`shared-components` 少 1 个（旧 `common.tsx` 的用例随文件删除）。
- `field-label`、`agent-capabilities`、`agent-editor` 改了 import 或断言，用例数不变。
- 终审修复轮又加了 11 个：`m3-shared` 15 → 22（别处删除 / 修改的三个纯函数、两条空状态、两条 leaveGuard 覆盖提醒；"useDiscardGuard 接线"那条改成 import 真实的 `leaveBlocked`，数目不变）、`assets` 12 → 15（资产描述先取最新、没有改动时写明原因、筛选项的稳定 key）、`connections-memory` 11 → 12（记忆开关只改 enabled）。
- 复审 N1 的修复又加了 1 个：`m3-shared` 22 → 23（`drawerSubject` / `saveRequest`：新建后刷新失败时，下一次保存走 PUT 而不是再 POST 一条）。

---

## 2. 验证

### 2.1 Step 1：全量验证（五处修复之后的最终一轮）

| 命令 | 结果 |
|---|---|
| `npm run check` | 通过，无输出 |
| `npm test` | `ℹ tests 748`、`ℹ pass 748`、`ℹ fail 0`、`ℹ skipped 0` |
| `npm run build` | 通过。有一条 chunk 821.66 kB（gzip 251.13 kB）大于 500 kB 的警告，M0 起就有（见第 10 节） |
| `npm run walkthrough` | 53 步都有截图，0 个 `-失败` 截图，0 页面错误。目录：`/tmp/pi-ui-walkthrough/2026-09-29T23-57-42-195Z/` |
| `node /tmp/m3-browser/all.mjs` | t2–t12 共 11 个脚本全部"全部通过"（逐个脚本的断言数见 2.4） |

5 处修复里，每一处提交前都单独跑过 `npm run check && npm test`，并重新构建、跑了对应的浏览器脚本（见第 4 节）。上面这一轮是 5 处全部提交之后的完整重跑。

终审修复轮全部提交之后（HEAD = `2f40f9d`）又完整重跑了一轮：`npm run check` 通过；`npm test` 759 / 759，0 跳过；`npm run build` 通过，chunk 825.66 kB（gzip 252.63 kB）；`npm run walkthrough` 55 步，0 页面错误（`/tmp/m3-final-fix/walk-final/`）；`node /tmp/m3-browser/all.mjs` t2–t12 全部通过；`/tmp/m2-browser` 的 t3、t6、t8 全部通过；这一轮新写的 `/tmp/m3-final-fix/p1-fix.mjs`（30 条）、`p2-fix.mjs`（6 条）全部通过。

复审 N1 修复之后（HEAD = `bd90340`），控制端最后又完整重跑了一轮：`npm run check` 通过；`npm test` 760 / 760，0 跳过；`npm run build` 通过；`npm run walkthrough` exit 0，55 步，0 页面错误（`/tmp/pi-ui-walkthrough/2026-09-30T02-25-54-610Z/`）；`node /tmp/m3-browser/all.mjs` t2–t12 全部通过；`/tmp/m2-browser` 的 t3、t6、t8 全部通过（t6 这次正常退出，exit 0，复审时卡在收尾的情况没有再出现）。

### 2.2 Step 2：残留与门禁复查（HEAD = `699684a`）

1. **旧文件已删除**：
   ```
   ls src/style.css … scripts/ui-audit-legacy.mjs 2>&1 | grep -c "No such file"
   9
   ```
   与预期一致。

2. **旧名字的残留 grep**：
   ```
   grep -rn "legacyNavigate\|LegacyPage\|legacy-page\|components/common\|style\.css\|@ptengine\|next-themes" src tests scripts package.json pnpm-lock.yaml THIRD_PARTY_NOTICES.txt
   ```
   命中 11 行：
   - `tests/design-lint.test.ts` 10 行，都是规则说明注释、规则 3 与规则 7 的正则和文件清单，与预期一致；
   - `scripts/ui-walkthrough.mjs:283` 1 行，**比预期多**。这是 Task 13 写的一句注释：
     ```
     // ---- M3：新页面字阶（spec §4.2）。原 ui-audit-legacy 的"旧页面基准字号"比较 body 13px 与
     // 已删除的 .legacy-page 14px；旧页面全部下线后，改为核对新字阶的基准值（body 用 --text-ui）没有退回
     ```
     它说明的是这一步的来历，不引用任何代码。design-lint 规则 7 只扫 `src`，所以没有拦它。本期没有改，写进第 10 节遗留。

3. **design-lint**：`node --import tsx --test tests/design-lint.test.ts` 共 11 个用例全部通过：规则 1–7 各 1 个，规则 3 的文件枚举 1 个，规则 4、5、6 的匹配器各 1 个。brief 预期是"规则 1–7 与两个匹配器"共 9 个；多出来的 2 个是 Task 12 修复第 1 轮补的（规则 4 的匹配器、规则 3 的子目录枚举）。

4. **单文件行数**：
   ```
   find src -name '*.ts*' -exec wc -l {} + | sort -n | tail -5
        280 src/features/agents/model.ts
        282 src/features/connections/ConnectionDrawer.tsx
        328 src/features/agents/editor/AgentEditorPage.tsx
        351 src/features/conversation/model.ts
      14760 total
   ```
   最大的是 351 行，不超过 400。`scripts/ui-walkthrough.mjs` 有 452 行，按 Task 13 的裁定不拆分（spec §16.4 针对 `src`）。
   终审修复轮之后：最大的仍是 351 行（`ConnectionDrawer.tsx` 282 → 302 行，合计 15036 行）；走查脚本 502 行。

### 2.3 Step 3：强调色五处核对

`grep -rn "accent-ink" src | grep -v "^src/styles/tokens.css"` 共 12 行，逐行归类：

| 命中 | 用途 | 归类 |
|---|---|---|
| `src/app/Brand.tsx:7` | 品牌标记的圆底 | 品牌标记 |
| `src/app/Sidebar.tsx:23` | 当前导航项左侧 3px 细条（`before:bg-accent-ink`） | 当前导航细条 |
| `src/components/ui/button.tsx:19` | `accent` variant。只用在 `Composer.tsx:100/105/111/116/129/135`：发送、发送中、插话、其他发送方式，是同一个位置上的几种状态 | 发送按钮 |
| `src/components/ui/button.tsx:20` | `link` variant，带下划线。用在 8 处：M1 的「取消归档后继续」；M2 的「管理 ↗」「管理记忆 ↗」「管理模型连接 ↗」；M3 的记忆卡片「展开全文 / 收起」、资产页头「来自会话 ↗」、资产详情「回到当前版本」「重试」 | 链接 |
| `src/features/home/HomePage.tsx:117` | 「去添加模型」，带下划线 | 链接 |
| `src/features/connections/ConnectionsTab.tsx:171` | 「打开授权页 ↗」，带下划线 | 链接 |
| `src/components/JsonView.tsx:54` | 「点击展开」，带下划线 | 链接 |
| `src/components/ui/empty.tsx:17` | 空状态说明里的 `<a>`，带下划线 | 链接 |
| `src/styles/base.css:110` | `.prose-chat a`，带下划线 | 链接 |
| `src/components/ui/control.ts:3` | 控件 `focus-visible` 时的边框 | 焦点环 |
| `src/styles/base.css:47` | 全局 `:focus-visible` 的 outline | 焦点环 |
| `src/features/conversation/Composer.tsx:64` | composer 外框 `focus-within` 时的边框 | 焦点环 |

- 全部 12 行都能归进五类，没有需要修的。
- 最后一行需要说明：brief 把 `Composer.tsx` 归为"发送按钮"。实测这一行其实是输入框获得焦点时的边框，所以按焦点环归类。发送按钮本身走的是 `button.tsx` 的 `accent` variant。
- 另外核对过 tokens 里间接用到强调色的地方：`--shadow-focus` 用的是 `--accent-ring`（焦点环）；`base.css:23` 的 `::selection` 用 `--accent-soft`，这是 M0 终审维持的裁定。
- 逐屏目视（第 3 节用到的所有截图），也没有看到这五处之外的墨靛色。

### 2.4 11 个浏览器脚本各自覆盖了什么

- 这些脚本放在 `/tmp/m3-browser/`，不入库。共用 `harness.mjs`：生产构建、临时数据目录、系统 Chrome、1440×900；需要时启动假 MCP / OAuth / 模型服务 `mock-mcp.mjs`。
- 断言数是 Task 14 最终一轮的实测，每个脚本的完整输出存在 `/tmp/m3-t14-logs/<脚本名>.log`。截图在 `/tmp/m3-<脚本名>/`，Task 14 重跑前清掉了旧截图，目录里只有这一轮的。
- Task 14 对脚本做了这些改动：
  - t2、t7 各有一处 `check(true, …)`（预检 M14），换成了真实判断；
  - t5、t11 加了第 4 节修复用的断言。

| 脚本 | 断言 / 截图 | 覆盖 |
|---|---|---|
| t2 | 32 / 8 | 工具 Tab 的计数、搜索与清空；抽屉 ✕ 的可访问名称；JSON 错误时 `aria-invalid`；聚焦到第一个出错字段；退场动画；保存带密钥和请求头；切到内置工具时 schema 重置；连按两次 Enter 只发 1 次 POST；没有改动时按 Enter 不发 PUT；取消 / 后退时的离开确认；回滚原因的 `aria-describedby`；回滚后密钥还在；被使用时不能删；409 后弹窗不关；编辑者、查看者的只读抽屉（不置灰、没有「保存」、按 Enter 不发请求、点开关和按空格都不改值） |
| t3 | 32 / 8 | MCP 连接测试与发现工具（新发现的默认不勾选）；主操作的切换；连接失败用红字；⋯ 里测试进行中时行上的按钮禁用；测试返回时抽屉里有未保存内容就不替换，改给「查看工具」提示；新建后测试失败时抽屉变成这一条，服务端只有 1 条；OAuth 待授权时没有「保存并测试」；授权页被关掉后显示"待确认"，链接带 noopener；授权完成；切认证方式时清掉刚填的密钥；后退到工具 Tab 时抽屉不残留；查看者的中性说法与只读勾选框 |
| t4 | 12 / 4 | Skill 版本号用等宽；示例 SKILL.md；抽屉宽 480；单文件下载的文件名；上传的格式预检与拖放；409 后弹窗不关；二进制文件的下载名；重新打开时回到 SKILL.md；被使用时不能删；查看者看不到上传入口，菜单只有下载 |
| t5 | 17 / 3 | 记忆的范围筛选与计数；6 行折叠与展开；「收起」与正文左对齐（Task 14 新增）；开关失败后不乱、服务端没被改；请求进行中开关禁用；关掉开关后服务端 `enabled=false`；禁用原因写成可见文字；编辑后保留 `source` 和 `agentId`；记忆在别处被删后保存禁用（M9）；查看者看不到开关和添加入口 |
| t6 | 11 / 4 | 经 `create_artifact` 产出 300 KB 资产；临界大小的资产（请求体离上限 20 字节）；大资产的「编辑描述」禁用；预览 iframe 只给 `allow-scripts`；预览撑满剩余高度（实测 735px）；下载文件名；来源会话已删除时按钮禁用；孤儿资产改描述成功且 `agentId` 被清空；删除文案；查看者没有编辑和 ⋯ |
| t7 | 11 / 1 | 32 张卡片、4 列；缩略图里的内联脚本照常运行、外链图片被 CSP 挡住；一开始只挂载视口附近的 16 / 32 张；滚走之后卸载（Task 14 换成真实判断）；Tab 键只在卡片链接之间移动，不进 iframe；按来源筛选与搜索 |
| t8 | 18 / 4 | 所有者看到六个子页，当前子页高亮；新建时切协议会覆盖 Base URL；OpenRouter 精确匹配目录时自动填上下文窗口；保存后抽屉就地变成这条，按钮变成「测试」；模型与 URL 用等宽；上下文窗口的校验；被使用的连接不能删；编辑者、查看者只看到两个子页、看不到添加和测试、抽屉只读、看不到 API Key 输入框 |
| t9 | 11 / 3 | 所有者自己那一行没有移除按钮；有效天数为 0 时不发 `expiresInDays`；明文格式；后退和刷新都先确认，取消后明文还在；「我已保存」直接关；非安全上下文里自动选中文本；吊销后显示中性的"已吊销"。Esc、点遮罩、✕ 三种关闭方式是用"等确认框出现"来验证的（等不到脚本就中断），不在 11 条 ✔ 里 |
| t10 | 10 / 4 | 脚本执行：保存门槛、校验错误随输入清除、失败提示不是白底、保存后 Token 输入框清空；审计：第一页 100 条；加载更多失败后已加载的记录还在；映射不到的操作人用等宽显示 ID |
| t11 | 17 / 8 | 卡片 360px 宽且居中；没有营销区；密码最少 10 位；姓名只有空格时不发请求、焦点回到姓名框、去掉首尾空格后再发（Task 14 新增）；登录失败不弹 toast；登录后换成自己的工作空间；403 后清掉并重试；连接失败页不显示英文报错（Task 14 新增）；个人菜单同一行；新建工作空间的名称和搜索框关掉后清空；会话菜单的禁用原因只显示一次、两项都指向这一行（Task 14 新增） |
| t12 | 31 / 2 | 10 个页面都没有 `.legacy-page` 和旧 `style.css` 的规则；正文基准 13px；按钮是手形指针；提示在抽屉底栏上方（提示底边 828，底栏顶边 843） |

脚本里有几项没有真正验证到：
- t12 在 `#/assets` 上的"手形指针"一项实测值是 `none`。走查数据里资产库是空的，页面上没有可用按钮，脚本在这种情况下按通过算。这一项在其余 9 个页面上是真实验证的。
- t7 的"缩略图卸载"、t2 的"聚焦"两项，原来是 `check(true)`，现在是真实判断。

### 2.5 走查（`npm run walkthrough`）

Task 14 验收时 53 步（M2 结束时是 34 步，本期新增 19 步，Task 13），截图目录：`/tmp/pi-ui-walkthrough/2026-09-29T23-57-42-195Z/`。终审修复轮加了 2 步（第 36、45 步，终审 I2），现在 **55 步**，最终一轮截图目录：`/tmp/m3-final-fix/walk-final/`。下表是现在的步骤编号：

| 步骤 | 内容 |
|---|---|
| 1–11 | 初始化账户、首页、开场问题、会话完成、步骤折叠与展开、审批、审批中刷新、允许执行、资产分栏、全部会话（M1） |
| 12–30 | Agent 列表、连接四个 Tab、资产库、设置-模型、旧链接重定向与规范化、Agent 卡片、编辑器（未保存浮条、离开确认、保存、历史版本、调试发送、校验、放弃更改）（M0–M2） |
| 31 | 新页面字阶：`body` 是 13px（原审计的"旧页面基准字号"一项改写而来） |
| 32–35 | 连接四类抽屉：关闭按钮的名称是「关闭」、抽屉里的下拉在最上层（原审计 R1） |
| 36 | 抽屉离开确认（终审修复轮）：工具抽屉改了描述，浏览器后退与 ✕ 都先问"放弃未保存的更改？"；取消后地址不变、改动还在；放弃后再打开是已保存的描述 |
| 37–38 | 资产库缩略图、资产详情（预览撑满，原审计 R3） |
| 39–44 | 设置六个子页逐个打开 |
| 45 | API Key 明文（终审修复轮）：创建 → Esc 出现关闭确认 → 取消后明文还在 →「我已保存」直接关，列表多一条，页面上不再有明文 |
| 46 | 失败提示的底色（原审计 R4）；之后把没保存成功的执行服务 URL 清回空值（脚本执行页现在有未保存保护） |
| 47–48 | 搜索弹窗、工作空间菜单 |
| 49 | 从个人菜单退出登录（spec §18.3 第 9 步） |
| 50–55 | 查看者：Agent 列表（Task 14 加了"权限说明与其他页同一写法"的检查）、编辑器只读、控件点不动（`force` 点击，测的是 `readOnlyGuard` 的拦截）、连接页、设置页（直接访问 `#/settings/members` 被换成模型连接）、已完成的会话页 |

### 2.6 没有验证到的

- **真实外部服务**：模型连接只接过假 OpenRouter 服务（`mock-mcp.mjs` 的 `/v1`），MCP 只接过假服务。没有接真实的 OpenAI / Anthropic / OpenRouter 或第三方 MCP。OAuth 授权页被浏览器拦下的情况没有实测：headless 下 `window.open` 总能打开，t3 只核对了备用链接的 href、target、rel。
- **编辑者角色**：Task 14 验收时浏览器实测过的只有 t2（工具抽屉只读）和 t8（设置页只看两个子页）两处。MCP、Skills、记忆、资产在编辑者身份下的路径，已由终审探针 `/tmp/final-review-probes/p3.mjs` 补跑 12 条，全部通过（编辑者能写 Skills、记忆、资产描述，看不到工具 / MCP 的写入口，也没有查看者说明）。
- **连点防重入**：各抽屉连点「保存」「保存并测试」「连接测试」的防重入，只有 t2 实测了"连按两次 Enter 只发 1 次 POST"。其余靠 `canSubmit*` 纯函数的单测，加上 `submitting` / `testRunning` 两个 ref 的代码推理。
- **API Key 的 50 个 Agent 上限**：选满 50 个时的禁用和提示没有渲染实测，走查环境的 Agent 数量不够。
- **会话满 300 个**：`sourceSessionState` 只有单测（裁定 M3-7），没有造 300 个会话去实测。
- **只做了桌面**：只在 1440×900、Chrome headless 下验证。没有做深色模式、移动端、非 headless 的 Chrome，也没有做读屏软件或 axe 扫描；读屏相关只核对了 DOM 上的 ARIA 属性。
- **开发模式**：没有跑 `React.StrictMode` 的开发模式，所有浏览器实跑都是生产构建。
- **两个真实用户并发操作**：M9 场景（记忆在别处被删），以及终审修复轮的"别处删除 / 别处修改"（`/tmp/m3-final-fix/p1-fix.mjs`），都是用 API 调用加 `focus` 事件模拟的。其中查看者抽屉被删的一条用第二个浏览器上下文里的所有者去删，其余是同一个浏览器上下文，不是两个真实的会话。
- **像素级比对**：Task 12 只比对了走查的 34 张加补充的 11 张。MCP 授权流程、资产详情、成员与 API Key 抽屉等没有做像素比对，靠 t2–t11 的功能断言和本报告的目视对照。
- **审批等待中服务端被强杀**（第 9 节第 5 条）：本期同样没有复现。

### 2.7 计划的 Review Focus 五条，各在哪里验证

| # | 情况 | 单元测试 | 浏览器 |
|---|---|---|---|
| 1 | OAuth 授权页被关掉；新建 MCP 第一次测试就失败 | `connections-mcp` 的 `mcpAuthState`、`mcpConnState`、`oauthHint`、主操作用例；`drawerAuthState`（F8） | t3："授权页被关掉后不显示「已授权」"、链接 noopener、"测试失败后抽屉变成这一条"、"服务端只有 1 个同名 MCP"、"OAuth 还没授权时没有「保存并测试」" |
| 2 | 删除仍被使用的资源；bootstrap 过期，没发现有人在用 | `m3-shared` 的 `agentsUsing`、`inUseReason`；`ConfirmDialogBody` 渲染用例 | t2："被使用时「确认删除」禁用""409 后确认框保持打开"；t4、t8：被使用时不能删 |
| 3 | API Key 明文弹窗被意外关掉 | `validateApiKey` / `toApiKeyPayload` | t9：后退、刷新、Esc、遮罩、✕ 五种方式都先确认，「我已保存」直接关，非安全上下文自动选中 |
| 4 | 编辑者 / 查看者打开抽屉 | `ConnectionFields`（只读）、`ProviderFields`（只读）、`McpToolsPanel`（只读）、`resolveSettingsTab` | t2 编辑者与查看者；t3、t8 查看者与编辑者；走查 48–53 |
| 5 | 超过约 146KB 的资产；来源已删除的资产 | `assetUpdateBlocked`（恰好 150000 字节可以改，多 1 字节不行）、`assetUpdateBody`、`sourceSessionState` | t6：300 KB 资产、临界资产、孤儿资产改描述成功 |

---

## 3. 与 mockup 对照（Step 4）

- mockup 截图由 `/tmp/m3-browser/mockups.mjs` 生成：`/tmp/m3-mockups/04-shell.png`、`05-conversation.png`、`06-other-screens.png`，与 brief 的脚本逐字一致。
- mockup 06 的四段另外用 `/tmp/m3-browser/mockup-sections.mjs` 分段截取：`/tmp/m3-mockups/06-连接与能力.png`、`06-资产库.png`、`06-工作空间设置.png`、`06-登录.png`。
- 实现一侧的截图：`W` = `/tmp/pi-ui-walkthrough/2026-09-29T23-57-42-195Z`，`F` = `/tmp/ui-redesign-final`，另有 `/tmp/m3-t*`。

### 3.1 逐屏检查项

| mockup | 对照截图 | 检查项 | 结论 |
|---|---|---|---|
| 06 连接与能力 | `F/09-连接-工具.png`、`F/10-连接-MCP.png`、`F/11-连接-Skills.png`、`F/12-连接-记忆.png`、`F/13`–`F/16` 四个抽屉、`/tmp/m3-t3/02-连接失败.png` | 衬线页头与说明（文字与 mockup 相同）；Tab 上的计数；工具栏（搜索在左、主操作在右）；行结构（图标、名称、单行描述、状态标签、"N 个 Agent 使用 / 未使用"、主操作、⋯）；连接失败的红字；抽屉宽 480（1440−960，t4 实测 Skill 抽屉也是 480）与底栏（左边连接测试 / 保存并测试，右边取消、保存） | 符合 |
| 06 资产库 | `F/17-资产库.png`、`F/18-资产详情.png`、`/tmp/m3-t7/01-资产库.png`、`/tmp/m3-t6/01-大资产.png` | 页头右侧搜索；筛选胶囊带数量；4 列网格（t7 实测）；卡片第二行"{Agent} · {日期}"（裁定 M3-8，不算问题）；详情页头的顺序：返回、名称、meta、来自会话 ↗、版本选择、下载、新窗口、⋯，与 spec §11.2 一致；描述在第二行就地编辑 | 符合 |
| 06 工作空间设置 | `F/19`–`F/26`、`/tmp/m3-t8/03-editor-设置.png` | 左侧导航顶部是工作空间名，选中项是纸色加粗；子页标题 18px（裁定 M3-21 的 2px 差异不算问题）；模型行用等宽"{model} · {baseUrl}"；协议、密钥状态、推理 / 图片、上下文标签；"未使用 / N 个 Agent 使用"；「测试」与 ⋯ | 符合 |
| 06 登录 / 初始化 | `F/27-登录.png`、`F/28-初始化.png`、`F/29-启动中.png`、`F/30-连接失败.png` | 居中单卡片（t11 实测 360px 宽、水平居中）；衬线品牌与标题；底部"本地运行 · 数据保存在这台机器上" | 符合，已修 1 处（见下） |
| 04 外壳 | `F/31-外壳-工作空间菜单.png`、`/tmp/m3-t11/07-工作空间菜单.png`、`F/33-外壳-会话菜单禁用原因.png` | M0 报告遗留第 10 条的两处：「工作空间设置」下面有说明行"模型 · 成员 · API Key · 脚本执行"；个人菜单名字和邮箱在同一行（t11 实测） | 两处已消除；会话菜单另修 1 处 |
| 05 会话 | `W/04-会话-完成.png`、`W/07-审批.png`、`W/10-资产分栏.png`、`/tmp/m3-t14link/04-已归档会话-composer.png` | 删掉 `style.css` 之后没有走样：与 M1 验收截图目视一致；Task 12 删除前后 45 张截图像素对比无回归；t12 在 `#/`、`#/sessions` 上确认没有旧规则、正文 13px | 符合，已修 1 处共享组件问题 |
| 06 Agent 列表 / 选项 B（M2，顺带复核） | `F/06-Agent 列表.png`、`F/07-编辑器-配置与调试.png`、`F/34-查看者-Agent 列表.png`、`F/35-查看者-编辑器只读.png` | 查看者说明与其他页面的写法是否一致 | 已修 1 处 |

### 3.2 每条差异的处理

格式：差异 — 是否符合 spec / 裁定 — 处理。

1. **会话菜单里「归档」「删除」都因运行中禁用时，同一句原因显示两遍**（预检 M6）— spec §14.1 规则 2 要求写明原因，但重复是缺陷 — **已修 `445ce49`**。
2. **初始化时姓名全是空格也能建号**（预检 M12；服务端 `accountSchema.name` 不 trim）— 违反基线 §7 的"姓名 1–60" — **已修 `1aff9b6`**。
3. **"无法连接本地服务"卡片下面原样显示浏览器的英文报错 `Failed to fetch`**（修复前的截图已被最终一轮覆盖；修复前的状态由 t11 在修复前构建上的两条 ✖ 记录，见第 4 节）— 违反 Global Constraints"文案保持中文"；spec §13 只要求"无法连接本地服务"和「重试」 — **已修 `a568d83`**。
4. **Button 的 `link` variant 配 `size="sm"` 时，尺寸类盖掉了 `h-auto px-0`**：链接文字被推开 10px，记忆卡片的「收起」比正文缩进 10px（t5 修复前实测：文字 311，正文 301）。8 处链接都配了 `size="sm"`，所以都受影响 — 共享组件 bug，`link` variant 自己的定义没有生效 — **已修 `db655bf`**。
5. **Agent 列表的查看者说明是一行灰字**，连接、资产、设置各页都是 `PermissionNote`（纸色底加图标）；编辑器那条是手写的同款 — spec §2 成功标准 5 要求"同一件事只有一种写法" — **已修 `699684a`**。
6. **mockup 里"N / M 个工具已选""推理"是蓝色（info）标签**，实现用中性色 — 符合 Global Constraints（不用 `StatusPill` 的 info 色调，强调色只用于五处）— 不改。
7. **mockup 的抽屉没有页签**，实现有「配置 / 工具 / 历史」— 符合 spec §10.3 的抽屉页签表 — 不改。
8. **MCP 行上没写描述时显示等宽的 URL**，mockup 用无衬线 — 符合 spec §4.2（URL 用等宽）— 不改。
9. **mockup 的资产缩略图是示意图**（色条加灰块）；实现渲染真实页面，内容少的页面缩略图大部分是白的（`/tmp/m3-t7/01-资产库.png`）— 符合 spec §11.1"渲染真实页面" — 不改。
10. **登录卡片**：
    - mockup 用占位文字当标签；实现有可见的"邮箱""密码"标签 — 符合 spec §17 第 16 条（`Field` 关联 label）— 不改。
    - mockup 的"Pi Studio"是 17px；实现是 `text-heading`（15px）— 17px 不在字阶里 — 不改。
11. **品牌标记里的 π 比 mockup 小一圈**（侧栏与登录页都是）：mockup 的 logo 用 Georgia；实现的 `font-serif` 按 spec §4.2 首选 Songti SC，π 字形较小 — 符合 spec §4.2 的字体栈 — 不改。想要接近 mockup，可以只给 `BrandMark` 换成 Georgia 优先。
12. **记忆卡片网格里，同一行卡片被拉成等高**，但底部"时间 + 编辑 / 删除"不贴底：正文短的卡片底栏更高，一行里的几张卡片底栏不对齐（`F/12-连接-记忆.png` 第一张卡片）— spec 没写 — **遗留**（配额已满），改法是卡片内容区 `flex-1` 或底栏 `mt-auto`。
13. **空状态的垂直位置不统一**：设置各子页的空状态在整页垂直居中（`W/40-设置-API Key.png`、`F/37-查看者-设置页.png`），连接页靠上（`W/14-连接-MCP.png`）— spec 没写 — **遗留**。
14. **页顶权限说明的位置不统一**：
    - 设置页在子页标题上方；
    - 连接页在工具栏和说明文字下方（`F/36-查看者-连接页.png`）；
    - 资产详情在页头下方；
    - Agent 列表在页头说明下方。

    — spec §14.1 只写了"页顶" — **遗留**。样式已经统一（第 5 条），位置随各页结构。
15. **工作空间菜单比 mockup 多了"工作空间"分组标签和角色文字**— M0 外壳的设计 — 不改。
16. **截图里的 toast**：`F/08-编辑器-历史版本.png`、`W/28` 有"Agent 已保存"的提示，是走查时刚保存造成的 — spec §14.2 规定提示在右下角 — 不改。

---

## 4. 发现并修复的问题（Step 5，配额 5/5）

先写复现断言，确认它在**修复前**失败，再改代码。每处单独提交，提交后跑 `npm run check && npm test`，并重新构建、跑对应的浏览器脚本。

| # | 问题 | 复现断言（修复前的结果） | 修法 | 修复后 | 提交 |
|---|---|---|---|---|---|
| 1 | 会话菜单里同一句禁用原因显示两遍（M6） | node：`tests/app-state.test.ts` 的"sessionMenuReasons：同一句禁用原因只在最后一个用到它的项下面写一次…"（修复前函数不存在，失败）。t11："同一句禁用原因只显示一次"，修复前的构建上 ✖ | `src/app/sessions.ts` 新增纯函数 `sessionMenuReasons(actions, s)`，算出每项的原因和小字写在哪一项下面（`noteUnder`）；`SessionActionItems` 只在 `noteUnder === a` 时渲染小字，前面的项用 `aria-describedby` 指向同一行 | t11 两条 ✔；`/tmp/m3-t11/08-会话菜单-禁用原因.png`：原因只在「删除」下面出现一次 | `445ce49` |
| 2 | 初始化时姓名全是空格也能建号（M12） | node：`tests/auth-page.test.ts` 的"authRequest：…只有空格就在表单内报错、不发请求…"（失败）。t11："姓名只有空格时不发初始化请求"，修复前的构建上等不到表单内错误 | `AuthPage.tsx` 新增 `authRequest(setup, form)`：邮箱和姓名去掉首尾空格，密码原样；姓名为空时返回错误"请填写怎么称呼你，不能只有空格。"，焦点回到姓名框，不发请求；登录不再发空的 `name` | t11 三条 ✔：0 次请求、焦点回到姓名框、发送的是 `"name":"走查员"`；`/tmp/m3-t11/02-初始化-姓名只有空格.png` | `1aff9b6` |
| 3 | 连接失败页原样显示 `Failed to fetch` | node：`tests/bootstrap-loader.test.ts` 的"init() 网络失败：…浏览器给的英文报错换成中文说明"与"服务端返回错误（带 HTTP status）：照写服务端给的原因"（失败）。t11 两条，修复前的构建上 ✖ | `bootstrapLoader.ts` 的 `init()` 进入 offline 时：没有 HTTP status（fetch 本身失败，或返回的不是 JSON）写 `OFFLINE_NETWORK_REASON`"请确认本地服务正在运行，然后重试。"；带 status 时照写服务端的原因。与 M1 `flows.ts` 的 `NETWORK_LOAD_FAILED` 同一处理 | t11 两条 ✔；`/tmp/m3-t11/06-连接失败.png` | `a568d83` |
| 4 | `link` 按钮被尺寸类盖掉 `h-auto px-0`，文字缩进 10px | node：`tests/ui-primitives.test.ts` 的"Button 的 link variant 配任何尺寸都是纯文字链接…"（sm / default / lg 渲染出的 class 带 `h-7 px-2.5`，失败）。t5："「收起」与正文左对齐"，修复前 ✖（按钮文字 311，正文 301） | `button.tsx` 加 `compoundVariants: [{ variant: "link", className: "h-auto px-0" }]`。compound 的类排在尺寸类之后，经 tailwind-merge 后生效 | t5 ✔（301 / 301）；探针 `/tmp/m3-browser/t14-link-probe.mjs` 截了 M2 编辑器三处和 M1「取消归档后继续」（`/tmp/m3-t14link/01`–`04`），目视正常，「取消归档后继续」高 18px | `db655bf` |
| 5 | Agent 列表的查看者说明与其他页写法不同 | node：`tests/m3-shared.test.ts` 的"页顶权限说明只有一种写法…"（查出 `AgentListPage.tsx`、`AgentEditorPage.tsx` 两处手写 `role="note"`，失败）。走查"查看者-Agent 列表"新增样式核对，修复前的构建上报 `{"bg":"rgba(0, 0, 0, 0)","icon":false}` | 两处改用 `PermissionNote`（编辑器那条的图标从 Eye 换成统一的 Info）；走查加 3 行检查 | 走查 53 步 0 错误；`F/34-查看者-Agent 列表.png`、`F/35-查看者-编辑器只读.png` | `699684a` |

- 修复 4 改的是共享组件，影响 M1、M2、M3 的 8 处链接。探针实际看过 4 处；其余 4 处（资产页头的「来自会话 ↗」、「回到当前版本」「重试」、记忆的「展开全文」）只在 t5、t6 的截图里目视过，没有逐一量位置。
- 修复 5 只改了样式和结构，文案没有动。

---

## 5. spec §17 必须保留的行为：各在哪里验证

本期相关的是第 7、8、9、10、11、12、15、16、17 条。其余各条由 M1、M2 建立，它们的测试在本期 748 个里照常通过。

| # | 行为 | 在哪里验证 |
|---|---|---|
| 1 | `artifactEnabled` 用 `!== false`；老数据兜底 | M2：`tests/agent-model.test.ts` 的 `normalizeAgent`、`tests/agent-runtime.test.ts`。本期未改 |
| 2 | 资产沙箱只用 `allow-scripts`；CSP；`detectArtifact` 门槛 | design-lint 规则 5：Task 12 修复后用 TS 语法树去注释，匹配器用例覆盖了 URL 里的 `//`、注释和字符串；`tests/artifact-sandbox.test.ts`（真实 Chrome）、`tests/asset-frame.test.ts`；t6"预览 iframe 只给 allow-scripts"；t7"缩略图里的内联脚本照常运行""外链图片被 CSP 挡住" |
| 3 | SSE 续传与重试；`artifact_created` 触发 refresh | M1：`tests/run-events.test.ts`、`tests/run-state.test.ts` |
| 4 | 输入法组字中按 Enter 不发送 | M1：`tests/composer.test.ts` |
| 5 | 插话与排队及长度上限 | M1：`tests/composer.test.ts` |
| 6 | 审批：理由、以后自动允许、`retry_after_interrupt`、`interrupted_effects` | M1：`tests/conversation-components.test.ts`、`tests/conversation-model.test.ts`；走查 7–9 |
| 7 | 三层权限，尤其是编辑者在工具 / MCP 页只读 | node：`connections-tools` 的"primaryConnectionAction（工具）：所有者是「编辑」，编辑者和查看者是「查看」""menuConnectionActions（工具）"、`ConnectionFields（只读）`；`connections-mcp` 的"menuConnectionActions（MCP）：…非所有者只有查看工具与历史"、`McpToolsPanel（只读）`；`settings` 的 `resolveSettingsTab`、`ProviderFields（只读）`。浏览器：t2 编辑者与查看者各 5 条；t8 编辑者与查看者各 4 条；t3–t6、t10 的查看者；走查 48–53。**没有覆盖**：MCP 页的编辑者身份（只实跑了查看者） |
| 8 | MCP 主操作顺序；新发现的工具不勾选；测试成功后打开工具选择；OAuth 用 `window.open(…, "noopener,noreferrer")` | node：`connections-mcp` 的"primaryConnectionAction（MCP）：待授权 → 授权；连接失败 → 重新测试；有工具 → 选择工具；其余 → 连接测试（基线顺序）"、"McpToolsPanel：新发现的工具不勾选；满 60 个后…"。t3："新发现的工具默认都不勾选""测试成功后切到「工具」页""有工具之后主操作是「选择工具」""连接失败后主操作是「重新测试」"。`window.open` 的参数只做了源码核对（`useConnectionActions.ts:86`），t3 核对的是备用链接的 `rel="noopener"` |
| 9 | builtin 重置 schema；"留空保持不变"；OAuth 的 secret 归属；敏感请求头拦截 | node：`connections-tools` 的"withType / withBuiltin：切到内置时选中「当前时间」并重置 schema；切回 HTTP 时 schema 不恢复"、"toConnectionPayload（工具）：留空不改密钥…"、"savedSecretAfterSave"、"ConnectionFields（MCP，OAuth → Bearer）""（MCP，Bearer → OAuth）"。t2："切到内置工具后 schema 被重置""保存的工具带密钥、请求头与默认方法""回滚后描述回到 v1，密钥还在"。t3："切回原来的认证方式后算没有改动：刚填的密钥已经清掉"。敏感请求头由服务端拦截，后端没改，前端只提示服务端的报错 |
| 10 | Skill 上传：4MB 预检、分块 base64、同名 409 | node：`connections-skills` 的"checkSkillFile：只收 .md / .zip，4 MB 以内"、"bytesToBase64：按 8192 字节分块…结果与 Buffer 一致"。t4："格式不对时「导入技能」禁用""拖进来的文件通过预检""409 后上传弹窗保持打开" |
| 11 | 新建时切协议覆盖 Base URL；OpenRouter 目录与自动填上下文窗口；测试测的是已保存的配置 | node：`settings` 的 `withProtocol`、`withModel`、"测试结果文案：成功取回复前 70 个字"。t8："新建时切到 Anthropic 覆盖 Base URL""切到 OpenRouter 覆盖 Base URL""精确匹配目录后自动填上下文窗口""保存后抽屉就地变成这个连接，按钮变成「测试」"（裁定 M3-18） |
| 12 | API Key 明文只显示一次；有效天数 0 不发送 | node：`settings-people` 的"validateApiKey / toApiKeyPayload：有效天数 0 表示长期有效，这时不发送 expiresInDays"。t9："有效天数为 0 时请求里没有 expiresInDays""有效天数非 0 时发送 expiresInDays""明文是 pi_ 开头的 base64url"；五种关闭方式 |
| 13 | 子 Agent 上限 5；白名单只删；`memoryWrite` 依赖；demo 下模型名覆盖 | M2：`tests/agent-capabilities.test.ts`、`tests/agent-runtime.test.ts`、`tests/agent-model.test.ts` |
| 14 | 删除 Agent 的级联文案；运行中 409 | M2：`tests/agent-list.test.ts` |
| 15 | 登录错误在表单内；成功后先 `setWorkspace("")`；401 回登录页；403 清掉 workspaceId 重试一次 | node：`auth-page` 的"authErrorText：表单内错误文案与基线 §7 一致"、`authRequest`；`bootstrap-loader` 的 401 与 403 用例（M0 起）。t11："登录失败不弹 toast""登录后换成自己的工作空间""403 后清掉本地工作空间并重试成功"。401 回登录页只有单测，浏览器里走的是退出登录这条路 |
| 16 | `Field` 自动关联 label | `tests/field-label.test.ts` 5 条。Task 1 把 import 改到 `src/components/Field.tsx`，断言不变 |
| 17 | 旧 hash 链接重定向 | `tests/routes.test.ts` 的"旧链接全部映射到新路由（spec §5.5）""fromLegacy 覆盖旧页面里 navigate(view, id) 的全部调用形式"；走查 19"旧链接重定向"、20"旧链接已规范化"。Task 12 只删了 `useRoute.ts` 的 `legacyNavigate`，`fromLegacy` 保留 |

---

## 6. 基线对照：每一条的最终落点

按计划"基线对照"表的顺序，写出最终落在哪里、怎么核对的。

| 基线条目 | 最终落点与核对 |
|---|---|
| §0 三层权限 | 各页按 Global Constraints 的三条规则实现，核对见第 5 节第 7 条 |
| §0 "不可用"的三种表现；⚠ Settings 对非 owner 一律置灰 | 统一成 spec §14.1 的三条规则。**置灰按钮不保留**：非所有者看不到写入口，页顶写明谁可以做（`F/36`、`F/37`） |
| §0 "已停用"中性色 | `connectionPills`（`connections-tools`"已停用是中性色，不用红色"）；"已过期""已吊销"也是中性（M3-15，t9"「已吊销」是中性色"） |
| §0 写操作后 `refresh()` | 各 Tab、各子页的写操作之后都调用。浏览器脚本在写操作后用 `bootstrap()` 或列表确认 |
| §0 `Field` / `Pick` | `src/components/Field.tsx`，行为原样（M3-23）。`field-label` 5 条通过 |
| §0 `Confirm` 行为；⚠ 删除成功无提示 | 全部改用 `ConfirmDialog`，各处给 `successMessage`，加了 `blockedReason`。原因并入描述，读屏能听到（`80e0920`） |
| §0 `Modal` 默认描述"配置完成后保存到当前工作空间。" | **不保留**。新建和编辑都改用抽屉（spec §10.3），每个抽屉有自己的说明 |
| §0 `time()` 格式 | 沿用 M1 的 `formatTime`；资产卡片只到日期（`formatDay`，`assets`"formatDay：只到日期"） |
| §4 四个 Tab、未过滤的总数、切 Tab 即切路由 | `ConnectionsPage` 加 `tabCounts`（`filterConnections…tabCounts 是未过滤的总数`）；t2"Tab 上是未过滤的总数 2" |
| §4 ⚠ 工具页、MCP 页没有搜索 | 四个 Tab 都有搜索；t2、t4、t5、t7 实测搜索和清空 |
| §4 Skills 页头"示例 SKILL.md"与"上传技能" | `SkillsTab`；t4"示例文件名是 SKILL.md""查看者看不到「上传技能」" |
| §4 Skill 行：版本、文件数、使用数、含脚本 | `skillPills`（`connections-skills`）；t4"版本号用等宽字体" |
| §4 上传 .md / .zip、4MB、8192 分块、成功提示 | 见第 5 节第 10 条 |
| §4 服务端的各项限制、同名 409 | 上传弹窗里提前写出（`UPLOAD_LIMITS`）；409 显示服务端文案（t4） |
| §4 预览：文件列表默认 SKILL.md；出错显示在内容区；⚠ 单文件下载没用上 | 480px 抽屉，文件用下拉选、默认 SKILL.md（M3-13）；补上单文件下载；二进制文件不读内容（M3-14）。t4"单文件下载用文件自己的名字""二进制文件下载名是 data.xlsx""F3：重新打开显示默认文件 SKILL.md" |
| §4 删除被引用时 409 | `blockedReason` 加服务端兜底；t4"被使用的技能不能删" |
| §4 工具 / MCP 行的标签表 | `connectionPills`；MCP 的 OAuth 分三态（M3-2），与编辑器共用 `mcpStatus` |
| §4 连接失败的红字 | `connectionDescription`；t3"失败说明用错误色" |
| §4 主操作选择顺序与"更多"菜单 | `primaryConnectionAction` / `menuConnectionActions`，见第 5 节第 8 条；非所有者的主操作是"查看"或"查看工具" |
| §4 连接测试只有 owner；新工具不勾；成功后打开工具选择；失败记 error | 见第 5 节第 8 条 |
| §4 授权：已授权时提示；否则 noopener 打开；不轮询 | 提示"该连接已经完成授权"；另给授权页链接（M3-3）；t3 |
| §4 历史：20 个版本、回滚、回滚不恢复密钥 | `HistoryPanel` 写明"回滚不会恢复密钥"；t2 回滚 |
| §4 选择工具 ≤60 | `McpToolsPanel` 满 60 时禁用并写原因（单测） |
| §4 连接表单字段与 builtin 联动 | 见第 5 节第 9 条 |
| §4 密钥区（oauth / none / bearer） | `ConnectionFields`（MCP 的 OAuth 与无认证用例）；OAuth 说明按授权状态写 |
| §4 额外请求头、Schema、调用前确认、启用 | `ConnectionFields`；t2 |
| §4 服务端：敏感请求头 400、改 URL 重置状态、OAuth secret 归属、`validateUrl` | 后端不改；前端预检 JSON，服务端报错原样提示；OAuth 与其他方式互切时写明"旧凭证会被清除"（`savedSecretAfterSave`，预检 I1） |
| §4 ⚠ JSON 无效时提示原始 JS 报错 | `parseHeaders` / `parseSchema` 给出能看懂的错误，并标 `aria-invalid`；t2"请求头 JSON 写错时 aria-invalid" |
| §4 ⚠ bearer 切到 none 仍提交 secret | `withAuth` 清掉、`toConnectionPayload` 不发（M3-11）；t3 |
| §4 记忆的增删改、卡片网格、开关立即 PUT | `MemoryTab`；t5 |
| §4 记忆正文全文展示 | **不保留全文**：超过 6 行折叠、可以展开（spec §10.6）。t5 |
| §4 记忆标签与表单 | `MemoryCard` / `MemoryDrawer`（`connections-memory`） |
| §4 ⚠ 保存时 source 被写成 manual | 保留原值（M3-12）；t5"编辑后 source 和 agentId 都保留" |
| §4 记忆删除文案 | 原样 |
| §5 资产库页头没有按钮 | 页头加了搜索框（spec §11.1） |
| §5 列表：名称、描述、"HTML"、"{KB}"、来自 {Agent} | 改为缩略图网格加"{Agent} · {日期}"。**"HTML""{KB}"标签不保留**，因为 spec §11.1 的卡片只有名称和元信息行；描述移到详情页。**资产卡片的版本号也不显示**（M3-8，见第 8 节） |
| §5 "查看"打开 ArtifactPanel | 改为详情页 `#/assets/:id`；`ArtifactPanel.tsx` 已删除 |
| §5 删除只有 editor+ | 详情页的 ⋯；t6 查看者看不到 |
| §5 ⚠ 没有版本历史、来源会话、下载 | 版本选择、「来自会话 ↗」、下载、新窗口；t6 |
| §5 ⚠ 删除确认写"历史版本一并移除" | 改为"删除这份资产。删除后无法恢复。"；t6"删除确认不再写「历史版本一并移除」" |
| §5 两种来源、≤1MB | 不变；大资产改描述的限制见 M3-5 |
| §6 只有 owner / 非 owner 两档；⚠ 非 owner 看到"还没有 API Key"；⚠ 请求期间没有加载状态 | 六个子页；非所有者只看两个并重定向；成员、API Key 有加载、失败、空状态（`/tmp/m3-t9/01-成员-加载中.png`） |
| §6 模型列表 | `providerPills`，并加了能力、上下文、"N 个 Agent 使用"（`F/19`） |
| §6 测试已保存的配置；同时只测一个；"连接成功：" + 前 70 字 | 抽屉里的「保存并测试」（M3-18）；见第 5 节第 11 条 |
| §6 删除有引用时 409 | `blockedReason` 加服务端兜底；t8"被使用的模型连接不能删" |
| §6 表单用原生 form 校验 | **不保留原生校验**：改为 `validateProvider`，规则与 `providerSchema` 一致，错误写在字段下面（`settings`"validateProvider：与 providerSchema 一致…"；t8"上下文窗口标红"） |
| §6 协议切换、OpenRouter 目录 | 见第 5 节第 11 条 |
| §6 API Key 必填 / 留空保持；⚠ 没办法清空已存密钥 | 照旧（spec §12.2"与基线 §6 完全一致"，⚠ 维持） |
| §6 上下文、单价、缓存、重试、能力 | `ProviderFields` |
| §6 脚本执行 URL + Token；⚠ 没办法清空 Token | `SandboxPage`，行为不变，⚠ 维持；t10 |
| §6 API Key 列表；⚠ 不显示过期与创建时间 | `keyDescription` / `keyPills`（`settings-people`"keyDescription：…创建时间、过期时间"） |
| §6 吊销是软删除 | 吊销后留在列表，标"已吊销"（t9） |
| §6 创建 API Key 的字段与限制 | 见第 5 节第 12 条 |
| §6 明文只显示一次；⚠ 非安全上下文复制没反应；⚠ 关闭不确认 | `KeyRevealDialog`；t9 |
| §6 审计：limit=100、只显示 code / target / 时间、11 个 action | `AuditPage`：操作人、中文 action（11 个整表 deepEqual）、对象名、「加载更多」（M3-4） |
| §6 工作空间与数据；⚠ Pi Core 版本写死 | `DataPage`，版本改为构建时注入（`settings-audit-data`"DataPage：运行时版本来自构建注入…"；`F/26` 显示 0.85.1） |
| §6 成员 | `MembersPage`；t9 |
| §6 ⚠ 不能修改成员角色 | **不做**（spec §12.5 明确） |
| §7 `setupRequired`；⚠ `allowSignup` 没用到 | `AuthPage`；`allowSignup` 维持不用（spec §13 没要求） |
| §7 初始化与登录的字段和限制；429 / 401 | `AuthPage`；t11 跑满 12 次后在表单内显示 429 的文案；另加姓名 trim（Task 14 修复 2） |
| §7 表单内的两种错误文案 | `authErrorText` |
| §7 成功后先 `setWorkspace("")` 再 `init()` | 见第 5 节第 15 条 |
| §7 左侧深色营销区 | **不保留**：spec §13 改为居中单卡片（t11"没有左侧营销区"） |
| §7 启动中与断连的旧文案（"暂时无法连接本地服务"与「重新连接」） | **不保留旧文案**：改为"正在打开 Pi Studio…"和"无法连接本地服务"+「重试」（spec §13）；原因行不再是英文报错（Task 14 修复 3） |
| §7 bootstrap 401 / 403 | 不变（M0 的 `bootstrapLoader`）；t11 复核了 403 |
| §8 删除资源不删版本；版本接口不查角色 | 后端不修（第 9 节）；资产删除确认不再说"历史版本一并移除"。查看者能看连接的历史，但没有回滚按钮：由 `HistoryPanel` 的 `canRollback` 控制，只看了代码，浏览器里没有单独断言查看者的历史页 |

M0 报告"遗留"里交给本期的，处理结果见第 11 节 11.2。

---

## 7. 裁定

### 7.1 计划阶段 M3-1 至 M3-25（原样抄录自计划"裁定（计划阶段）"一节）

- **M3-1**：`scripts/ui-audit-legacy.mjs` 在 Task 2 删除（连同 `package.json` 的 `audit:legacy`），不逐个 Task 删它的步骤。它的 R1（抽屉 / 弹窗的关闭按钮可访问名称是"关闭"、抽屉里的下拉在最上层）、R3（资产预览撑满）、R4（失败提示不是白底）和"查看者-工具页""查看者-会话页"两个场景，由各 Task 的浏览器脚本接住（t2、t6、t10），Task 13 固化进走查。— 它审计的旧页面从 Task 2 起一个个被换掉，场景随之失效；脚本文件头本来就写着"M3 删除旧页面时一起删除"。— 判断错的代价：Task 2–9 期间，还没换掉的旧页面（资产库、设置）没有自动审计；它们在被换掉之前不会被修改，只受 Task 1、2 的共享改动影响（`ConfirmDialog` 加的是可选参数，sonner 只改偏移）。
- **M3-2**：MCP 的 OAuth 状态分三种：没点过授权 →"OAuth 待授权"（主操作「授权」）；点过、但还没用这份凭证连上过（`hasSecret` 且 `status !== "connected"`）→"OAuth 待确认"（主操作「连接测试」，⋯ 里有「重新授权」）；连接测试成功过 →"OAuth 已授权"。判断放在共享模块 `src/app/mcpStatus.ts`，Agent 编辑器"能力"分区同样显示"待确认"（Task 3，预检 I2）。— 服务端在授权一开始就把 client 信息和 PKCE verifier 写进 secret（m3-facts §3.2 实测），基线"有 secret 就是已授权"的判断会在授权页被关掉后显示"已授权"，说法不实。— **与 spec 的差异**：spec §10.2 写"状态标签的规则与基线 §4 一致"，基线是两态（待授权 / 已授权）。— 判断错的代价：与基线 §4 的写法不一致；真的授权完成、但还没做连接测试时显示"待确认"，要点一次连接测试才变成"已授权"。
- **M3-3**：授权页照基线用 `window.open(url, "_blank", "noopener,noreferrer")` 打开，同时在这一行下面写"授权页已在新标签页打开……没有看到授权页？打开授权页 ↗"（地址经 `safeExternalUrl` 只放行 http / https）；不轮询授权结果。— 带 noopener 的 `window.open` 永远返回 null，看不出弹窗是否被拦截（m3-facts §3.2）。— 判断错的代价：行里多一行提示，刷新页面后消失。
- **M3-4**：操作审计的「加载更多」改为把 `limit` 每次加 100 重新请求，到 500 为止；到顶后写"最多只能显示最近 500 条（服务端单次上限）"，拿到的比请求的少时写"已经是全部记录"。— 服务端的 `before` 游标比较的是 rowid，而条目里只有文本 id（m3-facts §4.1），要按 spec 分页就得改后端，超出用户定的后端边界（"前端为主、只改两处"）。— **与 spec 的差异**：spec §12.4 写"用 `before` 游标分页，每页 100 条"。— 判断错的代价：500 条以前的记录在界面上看不到；每次加载更多都重新拉前面已经拿到的条目。
- **M3-5**：资产的更新请求体超过 150000 字节时，详情页的「编辑描述」禁用，并写"这份资产约 N KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。"— 服务端 `json(req, 150000)`，而资产正文最大 1MB（m3-facts §5.1；M1 报告已知后端问题第 4 条）。— 判断错的代价：大资产的描述在界面上改不了（改后端才能解决）。
- **M3-6**：修改资产描述时，来源 Agent 已删除就把 `agentId` 置空再 PUT。— 原样发回必然 404（m3-facts §5.2 实测）。— 判断错的代价：这份资产的来源从"来源 Agent 已删除"变成"没有来源 Agent"，两者在筛选里本来就归同一组。
- **M3-7**：「来自会话 ↗」：会话在 bootstrap 的最近 300 个会话里 → 可点；不在、且总数不满 300 → 禁用，旁边写"会话已删除"；满 300 → 可点（可能只是太旧，打开后由会话页显示"会话不存在"）。— `sessionId` 服务端不校验，前端只有这 300 条（m3-facts §1.2、§5.2），要准确判断得为每份资产多查一次会话。— **与 spec 的差异**：spec §11.2 写"会话已删除时显示禁用状态"；会话满 300 个时这一点只部分做到。— 判断错的代价：极少数情况下（会话超过 300 个的工作空间），点进一个已删除的来源会话，多点一次才看到"会话不存在"。
- **M3-8**：资产卡片第二行是"{Agent} · {日期}"，不显示版本号；详情页照常有版本选择器和版本列表。— 版本号只能从 `GET /resources/:id/versions` 拿，它会返回每个旧版本的完整正文（m3-facts §5.3），一屏 32 张卡片就是 32 个这样的请求；给列表加版本号字段要改后端，超出后端边界。— **与 spec 的差异**：spec §11.1 写"{Agent} · v{N} · {日期}"，mockup 06 也画了版本号。— 判断错的代价：与 spec §11.1、mockup 不一致；列表上看不出资产改过几次。
- **M3-9**：所有表单抽屉（工具、MCP、记忆、模型连接、成员、API Key）有未保存的更改时，✕、Esc、点遮罩、「取消」、浏览器后退、刷新都先确认"放弃未保存的更改？"（`useDiscardGuard`，路由那一层接 M2 的 `leaveGuard`）。— spec §10.3 没写，但工具 Schema、MCP 请求头这类内容误关就丢；与 M2 编辑器的离开保护一致。— 判断错的代价：改了又想放弃时多点一次。
- **M3-10**：API Key 明文弹窗除了 spec §12.3 要求的 ✕、Esc、点遮罩，浏览器后退和刷新也先确认"关闭后无法再次查看这个 Key"；「我已保存」直接关。— 后退和刷新同样让明文永久丢失。— 判断错的代价：没有。
- **M3-11**：MCP 的认证方式切到"无认证"时，清掉这次在表单里填的 Bearer Token，并且请求里不带 `secret`；**已经保存在服务端的密钥不去清空**。— spec §10.4 写的是"清掉已填的 secret"；已保存的密钥在"无认证"下不会被使用，切回 Bearer 仍可用（服务端的归属规则就是这样，m3-facts §3.2）。— 判断错的代价：数据库里留着一份不再使用的加密密钥；要彻底清掉，得切回 Bearer 勾"移除已保存的密钥"。
- **M3-12**：编辑记忆时保留原来的 `enabled` 和 `source`。— 旧表单把 `source` 一律写成 manual（基线 §4 ⚠），Agent 保存的记忆被人改一次就变成"手动添加"。— 判断错的代价：人改过的 Agent 记忆仍标"Agent 保存"。
- **M3-13**：Skill 抽屉遵守 spec 的 480px；「文件」页把文件列表收成正文上方的一个下拉选择（`Pick`，标签"选择文件"），正文占满宽度，旁边是「下载」。— 480px 放不下文件列表和正文并排；控制端裁定按 spec 的宽度，改文件的选法。— **与 spec 的差异**：spec §10.3 写的是"左边是文件树，右边是内容"，这里文件树换成了下拉。— 判断错的代价：浏览多个文件时每换一个要多点一次；目录层级只体现在路径文字里（预检 M16，Task 14 写进报告）。
- **M3-14**：Skill 里既不是文本、也不是 png / jpeg 的文件（xlsx、pdf、gif、svg…），不去读内容，内容区写"二进制文件，请下载查看"并给下载按钮。— 服务端 `/skills/:id/content` 会把这类文件的字节按 UTF-8 解成乱码（m3-facts §10）。— 判断错的代价：扩展名不在服务端文本白名单里的纯文本文件（如 `.toml`）也要下载才能看。
- **M3-15**：过期的 API Key 标"已过期"，吊销的标"已吊销"，都用中性色；两者都不再显示"启用中"。— spec §12.3 写明过期用中性；吊销是主动操作，不是故障（基线 §0）。— 判断错的代价：没有。
- **M3-16**：design-lint 规则 4 只查 Button 的 `danger` / `danger-soft` variant（带这种按钮的文件必须 import `ConfirmDialog`，豁免写在 `CONFIRM_EXEMPT` 里并写明原因）；菜单里的删除项（`DropdownMenuItem variant="destructive"`）不在规则里。— 这类菜单的确认框常由同一个 hook 在另一个文件里渲染（`agentActions`、`sessionActions`、各 Tab 自己），按文件检查会大面积误报。— 判断错的代价：有人在菜单里直接删、不经确认时规则拦不住，只能靠评审。
- **M3-17**：sonner 提示抬高到抽屉底栏之上：`offset={{ bottom: 72, right: 24 }}`。— 默认位置正好压住抽屉右下角的「取消」「保存」（m3-facts §9.2 实测）。— 判断错的代价：没有抽屉时，提示离底边远了约 40px。
- **M3-18**：模型连接抽屉底部左侧：新建或有未保存的更改时是「保存并测试」（先保存，新建的就地换成这个连接的编辑态，再测试），已保存且没改动时是「测试」；结果留在抽屉里一行，同时 toast。— 后端只测已保存的配置（基线 §6、spec §12.2）。— 判断错的代价：测试失败时配置已经保存了（与旧版"先保存再点测试"的结果相同）。
- **M3-19**：设置页的过渡期（Task 8、9）：新的 `SettingsPage` 从 Task 8 起接管整个 `#/settings/:tab`（左侧导航、权限说明、非所有者重定向都由它负责，有 `resolveSettingsTab` 的单测和 t8 的浏览器断言）；还没做好的子页只显示一行"这个子页在后续 Task 接入。"，旧 `Settings.tsx` 在 Task 8 删除；Task 10 结束时六个子页全部接上。— M3 是分支内的中间提交，spec §19 只要求每一期结束时完整可用；在右侧嵌一整页旧设置页需要两份过渡代码和 `.legacy-page` 嵌套，不值得（预检"过度设计"第 2 条）。— 判断错的代价：只存在于 Task 8、9 的中间提交：成员、API Key 等子页暂时不能用。
- **M3-20**：会话菜单里禁用项的原因从 tooltip 改为菜单里的一行小字（M0 报告遗留第 9 条"键盘用户看不到"）；工作空间菜单"工作空间设置"下面加 mockup 04 的说明行，非所有者写"模型连接 · 数据与存储"。— spec §14.1 规则 2 允许"tooltip 或旁注"，旁注对键盘和读屏都可见；非所有者只看得到这两个子页（spec §12.1）。— 判断错的代价：菜单高一点；非所有者的说明行与 mockup 文案不同。
- **M3-21**：设置子页标题用衬线 `text-title-sm`（18px）；mockup 06 写的是 20px。— 20px 不在字阶里（Global Constraints）。— 判断错的代价：比 mockup 小 2px。
- **M3-22**：后台轮询失败（M0 报告遗留第 9 条）维持现状：只 `console.warn`，界面不提示。— 轮询每 5 秒一次，失败多是服务重启这类瞬时情况，下一次前台操作会照常报错；每次都 toast 是噪音。— 判断错的代价：服务长时间不可用时侧栏状态停在旧值、没有提示，直到用户操作。
- **M3-23**：`Field` / `Pick` 在 Task 1 复制到 `src/components/Field.tsx`（去掉旧的 `className="field"`），新代码和 M1、M2 的两处引用都改用它；旧 `common.tsx` 里的那一份留给旧页面，Task 12 连文件一起删。— 旧页面依赖 `.field` 类的布局与后代选择器；一次改掉会让 Task 2–11 期间的旧页面走样。— 判断错的代价：Task 1–11 期间有两份几乎一样的 `Field` / `Pick`。
- **M3-24**：`src/app/leaveGuard.ts` 保持 M2 的单槽（后注册的覆盖先注册的，注销只清自己、不恢复先前的），不改成栈；M3 用约定代替：`useDiscardGuard` 只在 `active`（有未保存 / 不能再找回的内容）期间注册、关掉即注销；只用在连接页和设置页这种自己不注册守卫的页面；Agent 编辑器目录里不用它（`tests/m3-shared.test.ts` 有一条静态检查）。— M3 没有需要两个守卫同时生效的场景（唯一先后衔接的是"创建 API Key 抽屉 → 明文弹窗"，React 先跑完全部 effect 清理再跑新 effect，不会互相清掉，m3-facts §9.6）；改成栈要重新定义"下层守卫也在拦时问谁"，还要改 M2 刚评审过的模块与测试。— 判断错的代价：以后如果在编辑器这类常驻注册守卫的页面上打开带 `useDiscardGuard` 的抽屉，抽屉关掉后页面的离开保护会失效到页面重新挂载；届时再改成栈。
- **M3-25**：MCP 抽屉里，认证方式是 OAuth、而且还没发起过授权（新建的，或者这次才从别的方式切到 OAuth）时，底栏左侧不放「保存并测试 / 连接测试」，字段说明里写"保存后回到列表点「授权」……授权完成后再做连接测试"；已经发起过授权（待确认、已授权）时照常给「连接测试」。— 这种情况下连接测试必然 `Unauthorized`（m3-facts §3.1），新建时底栏的主按钮又正是「保存并测试」（预检 C1）；评审建议"没到已授权就不给"，但"待确认"时连接测试正是确认授权的办法（列表行的主操作也是它，裁定 M3-2），所以只在"待授权"时隐藏。— 判断错的代价：待确认的连接做连接测试失败时，用户要按说明去 ⋯ 里重新授权。

执行中这 25 条没有被推翻。执行期唯一推翻的是 **M2 预检 M1 当时的裁定**（页头保存的禁用原因只用 title），见 7.2 的 Task 12 第一条。

### 7.2 执行期新增的裁定（原样抄录自账本所有以 "Ruling" 开头的条目）

- **Ruling M3-X1**（执行前）：沿用 M2 的并行规则（M2-X3）：评审期间允许下一个 Task 并行实现，前提是两者文件不重叠、后者只消费前者的导出；如果前者需要修复、而且会改到共享文件，等后者完成后再派修复。— 省掉每个 Task 的评审等待时间。— 判断错的代价：前者的修复改了接口时，后者要跟着返工。
- **Task 1**：Ruling: F1 原因并入描述关联（Description 内或 aria-describedby），必要时抽 ConfirmDialogBody 不走 Portal 以便真实渲染测试；F2 删空转测试，把状态机抽成 requestCloseAction / resolveConfirm 纯函数并做真实行为测试；F3 注释。清单 task-1-fix1.md。— 无障碍缺陷 + 假覆盖。— 代价：没有。
- **Task 2**：Ruling: F1 onSubmit 加 readOnly/busy/!dirty 门槛 + save 防重入 + t2 断言；F2 t2 改 waitForResponse；F3 t2 补内置联动与 ✕ 可访问名；F4 切内置清密钥状态、secretAllowed 仅 http，保存内置工具时保留 url/headers（与旧表单一致，切回不丢）；F5 抽屉退场动画；F6 只读隐藏计数。清单 task-2-fix1.md。— 只读语义被破坏、会写服务端。— 代价：没有。
- **Task 3**：Ruling: 普通「连接测试」按 open && !busy 放行（不走 canSubmitConnection），testRunning ref 防双击。— canSubmitConnection 在"无改动"时恒 false，会让按钮永远禁用。— 代价：没有。
- **Task 3**：Ruling: 列表行「连接测试」返回后，只有当前没有带未保存内容的抽屉时才 openDrawer(r.id,"tools")；否则 toast"连接测试完成"并附「查看工具」动作。— 否则用户正在填写的新建草稿会被无确认替换。— 代价：多一次点击。→ 并入 Task 3 修复轮
- **Task 3**：Ruling: I1 与 7 条 Minor 全部修（onDirtyChange + drawerDirty ref、toast「查看工具」、行 busy 改集合）。清单 task-3-fix1.md。— 会丢用户输入；其余都是用户可见的错误指引。— 代价：没有。
- **Task 3**：Ruling: 抽屉开着时「查看工具」提示点不到，接受"先关抽屉再点、提示保留 60 秒"。— 强行 pointer-events:auto 会被 Radix 当成抽屉外点击，弹"放弃未保存的更改？"，更糟；改共享 Drawer 超出本轮范围。— 代价：多一次关闭。
- **Task 5**：Ruling: I1 补可见说明；Minor 两条一起修（Skills 抽屉的退场动画也在本轮补，与连接抽屉一致）。清单 task-5-fix1.md。— 同一期内禁用原因的写法要一致。— 代价：没有。
- **Task 12**：Ruling: M2 编辑器页头「保存」的禁用原因改为可见文字（推翻 M2 预检 M1 当时"用 title 即可"的裁定）。— M3 全局约束要求"可见文字、不用 title"，其余抽屉都已照办，只剩这一处不一致。— 代价：页头多一行小字。
- **Task 10**：Ruling: F1 加载更多失败时保留已有记录，在按钮处显示局部错误和「重试」；另修 3 条 Minor。清单 task-10-fix1.md。— 网络抖动一次就要从头翻页。— 代价：没有。
- **Task 12**：Ruling: I1 用 TS scanner/AST 取非注释文本（至少修正正则），补匹配器测试；5 条 Minor 一并修。清单 task-12-fix1.md。— 资产沙箱唯一的自动门禁不能有绕过。— 代价：没有。
- **Task 13**：Ruling: scripts/ui-walkthrough.mjs 449 行不拆分。— spec §16.4 针对 src 下的页面与组件；走查脚本各步共享变量和执行顺序，拆开更难读。— 代价：单文件较长。（Task 14 修复 5 之后是 452 行）
- **Task 13**：Ruling: "查看者-控件点不动"用 click({ force: true })。— Playwright 的可操作性检查会把 aria-disabled 当作不可点而拒绝；force 仍会派发真实事件，测的正是 readOnlyGuard 在捕获阶段的拦截。— 代价：没有。

### 7.3 控制端直接做的小改动（账本记录，均单独提交）

- `24fc7de`：把重复的对话框面板 className 抽成 `alertDialogContentClassName`（Task 1 之后）。
- `29619d2`：全站查看者说明的称谓统一为"所有者或编辑者"（Skills、记忆两处）。
- `b0c4e7f`："正在查看 v{N}"里的版本号改为等宽（Task 6 之后）。
- `5bca1a5`：修预检 M7。缩略图的 IntersectionObserver 以资产库滚动容器（`data-thumb-root`）为 root，200px 预加载真正生效。探针 `/tmp/m3-browser/t7-margin-probe.mjs` 把下一行停在可见区域下方 100px，实测 mounted 20 > inView 16，等于 inMargin 20。
- `df3d540`：Key 明文复制成功后 `setManual(false)`（Task 9 评审的 Minor）。
- `6e355d7`：邮箱输入框加 `maxLength=200`（Task 11 之后）。

### 7.4 账本里与 M3 结果相关的 note（原样抄录，附去向）

- "Task 2: note for Task 3: Task 3 整份替换 Drawer/Tab/model/form 时要并入本轮修复（报告逐文件列出）；工具与 MCP 两个 Tab 要分开挂载或用不同 key，否则浏览器后退切 Tab 时抽屉与草稿会残留（路由离开不调 onDiscard、靠卸载丢草稿）"
  → Task 3 按补充说明并入了这些修复；t3 的"后退到「工具」并放弃更改后，工具 Tab 上没有打开的抽屉"守着这一条。
- "note for Task 12/14: M2 编辑器页头「保存」的禁用原因仍只用 title（M2 预检 M1 当时接受），与 M3 约束"可见文字"不一致 → 全局收尾时统一改成可见旁注"
  → `24be0b2` 已改。
- "note for Task 13/14: /tmp/m3-browser/harness.mjs 的 gone("confirm") 只等 alert-dialog-content detach，不等 overlay；后续脚本紧接着点坐标会误点旧遮罩"
  → harness 没改（不入库），t9 在那一步后补了 300ms 等待。Task 14 最终一轮 11 个脚本全过，没有复现这个问题。
- "note: Task 10 修复者与 Task 12 同时被额度中断；Task 10 已在中断前提交；Task 12 已 SendMessage 恢复（M3 t2–t11 已全过，剩 M2 脚本与全量）"
  → 恢复后完成，没有丢改动。

---

## 8. 与 spec 不一致之处（供用户最终验收时查看）

每条都写明：做了什么、与 spec 的差异、原因、判断错的代价，并附截图。

1. **M3-2 OAuth 三态**
   - 做了什么：MCP 的 OAuth 标签分三种——"待授权"（没点过授权）、"待确认"（点过、还没用这份凭证连上过）、"已授权"（连接测试成功过）。Agent 编辑器的"能力"分区用同一套判断。
   - 与 spec 的差异：spec §10.2 要求"状态标签的规则与基线 §4 一致"，基线只有两态。
   - 原因：服务端在授权一开始就写入 secret（m3-facts §3.2），两态判断会在授权页被关掉后仍显示"已授权"。
   - 判断错的代价：真授权完成后还要做一次连接测试，才会从"待确认"变成"已授权"。
   - 截图：`/tmp/ui-redesign-final/10-连接-MCP.png`（待授权）、`/tmp/m3-t3/05-授权页被关掉.png`（待确认，带"打开授权页 ↗"）、`/tmp/m3-t3/06-授权完成.png`（已授权）。
2. **M3-4 审计「加载更多」**
   - 做了什么：`limit` 每次加 100 重新请求，到 500 为止，到顶后写明上限。
   - 与 spec 的差异：spec §12.4 要求用 `before` 游标分页。
   - 原因：服务端游标比较的是 rowid，条目里没有 rowid（m3-facts §4.1），改后端超出本次边界。
   - 判断错的代价：500 条以前的记录在界面上看不到；每次都重新拉已经拿到的条目。
   - 截图：`/tmp/m3-t10/03-操作审计.png`（100 条之后的列表）。
   - **合并到 main 之后已消除**：main 的审计条目带 `seq`，「加载更多」改成每页 100 条、带 `before=<已加载的最早一条的 seq>`，追加在已有记录后面，没有 500 条上限，符合 spec §12.4。见附录 C.5。
3. **M3-7 来源会话满 300 个时仍可点**
   - 做了什么：会话在最近 300 个里时可点；不在、且总数不满 300 时禁用并写"会话已删除"；满 300 时可点。
   - 与 spec 的差异：spec §11.2 要求会话已删除时显示禁用；满 300 时只做到一部分。
   - 原因：`sessionId` 服务端不校验，前端只有 bootstrap 里的 300 条。
   - 判断错的代价：极少数情况下点进去才看到"会话不存在"。
   - 截图：禁用状态由 t6"来源会话已删除时按钮禁用"验证；"满 300 仍可点"只有单测 `sourceSessionState`，没有截图（需要造 300 个会话）。
4. **M3-8 资产卡片不显示 `v{N}`**
   - 做了什么：卡片第二行是"{Agent} · {日期}"；详情页有版本选择。
   - 与 spec 的差异：spec §11.1 与 mockup 06 都有版本号。
   - 原因：版本号只能从返回完整旧正文的 versions 接口拿，一屏就是 32 个请求；给列表加字段要改后端。
   - 判断错的代价：列表上看不出资产改过几次。
   - 截图：`/tmp/ui-redesign-final/17-资产库.png`，对照 `/tmp/m3-mockups/06-资产库.png`。
5. **M3-13 Skill 抽屉 480px、文件改成下拉**（包括预检 M16"文件树"）
   - 做了什么：Skill 抽屉宽 480px；「文件」页的文件列表收成正文上方的下拉，下拉里的路径文字保留了目录层级。
   - 与 spec 的差异：spec §10.3 是"左边文件树、右边内容"。
   - 原因：480px 放不下两栏并排；控制端选择遵守 spec 的宽度。
   - 判断错的代价：换文件要多点一次；目录层级只体现在路径文字里。
   - 截图：`/tmp/ui-redesign-final/15-连接-Skills 抽屉.png`。
6. **执行期新出现：M9 记忆在别处被删时的处理方式；终审修复轮推广到工具 / MCP、模型连接抽屉（终审 I1）**
   - 做了什么：编辑抽屉不关，顶部显示"这条{记忆/连接/模型连接}已在别处被删除。表单里的内容还在，但已经无法保存。"，保存（以及「保存并测试」「连接测试」）禁用，并在底栏写明原因；这时关抽屉不再问"放弃未保存的更改？"。只读抽屉（查看者看连接、模型连接）和 Skill 抽屉没有草稿，照旧关掉，但补一条提示"这条连接已在别处被删除""这条模型连接已在别处被删除""这个技能已在别处被删除"。
   - 与预检建议的差异：预检建议照抄连接 / Skills / 模型连接的"资源不见了就关抽屉"。spec 没有写这种情况。
   - 原因：保留用户已经打的字，让用户能复制出来（Task 5 报告与评审）。Task 14 时另外两类抽屉会不声不响地关掉、丢掉草稿（终审 I1 实测），终审修复轮统一成这一种做法。
   - 判断错的代价：用户要自己关抽屉；已经删掉的连接不能在抽屉里"另存为新的"，要复制内容后重新添加。
   - 截图：`/tmp/m3-t5/02-记忆被删除-抽屉不再是新建.png`、`/tmp/ui-redesign-final/40-连接-工具抽屉-别处删除.png`。
7. **执行期新出现：抽屉开着时「查看工具」提示点不到**（Task 3 裁定）
   - 做了什么：列表行的连接测试返回时，如果抽屉里有未保存内容，就不替换抽屉，改给一条带「查看工具」的提示（保留 60 秒）。抽屉开着时这个按钮点不到，要先关抽屉。
   - 与 spec 的差异：spec §17 第 8 条要求连接测试成功后自动打开工具选择，这里多了一步。
   - 原因：强行让提示可点，会被 Radix 当成抽屉外点击而弹出放弃确认；改共享 Drawer 超出范围。
   - 判断错的代价：多一次关闭。
   - 截图：`/tmp/m3-t3/03-测试返回时抽屉有未保存内容.png`。
8. **执行期新出现：审计「加载更多」失败时在按钮旁显示局部错误**（Task 10 裁定）
   - 做了什么：已加载的记录保留，按钮位置显示"加载更多失败：…"和「重试」，不再把整页换成错误态。
   - 与 spec 的差异：spec §14.2 的约定是"页面级失败原地显示，操作级失败用 toast"，这里是介于两者之间的局部错误。
   - 原因：网络抖动一次就要从头翻页。
   - 判断错的代价：没有。
   - 截图：`/tmp/m3-t10/02-操作审计-加载更多失败-记录未清空.png`。
9. **终审修复轮新增：抽屉打开之后资源在别处被修改**（终审 M1）
   - 做了什么：工具 / MCP、模型连接、记忆三类抽屉记下自己处理过的版本（`updatedAt`）。后台刷新带来别处的新版本时：表单没有改动，就直接换成最新版本，并提示"已载入别处保存的新版本"（与 M2 编辑器同一句）；表单有改动，就在顶部提示"这条{…}在你打开之后被修改过。保存会覆盖别处的修改，保存前会再确认一次。"，保存（含「保存并测试」）前弹"覆盖别处的修改？"，选「覆盖」才保存，取消就不保存、草稿留着。记忆开关和资产描述改成先取最新的一份，只改 `enabled` / `description` 再保存。
   - 与 spec 的差异：spec 没有写这种情况。M2 编辑器对同样的情况做了逐字段的三方合并（M2-2），抽屉没有做合并，只做"没改动就换、改了就确认"。
   - 原因：Task 14 时抽屉和记忆开关都按打开时的快照整份保存，会静默冲掉别处的修改；资产描述连同快照里的正文一起保存，会冲掉 Agent 期间写入的新版本（终审 p1 场景 D、E 实测）。
   - 判断错的代价：抽屉里改了一半时遇到别处的修改，只能二选一（覆盖，或者复制内容后关掉重开），不能逐字段合并；每次改资产描述、切记忆开关多一次 GET。
   - 截图：`/tmp/m3-final-fix/02-别处修改-工具抽屉.png`、`/tmp/m3-final-fix/03-别处修改-覆盖确认.png`。
10. **spec §16.1 的 `connections/tools/`、`connections/mcp/` 子目录没有建**（终审"报告准确性抽查"补记）
    - 做了什么：工具和 MCP 共用 `src/features/connections/` 下的 `ConnectionsTab`、`ConnectionDrawer`、`ConnectionFields`、`form.ts`、`model.ts`，按 `kind` 区分。
    - 与 spec 的差异：spec §16.1 的目录表里两类各有一个子目录。
    - 原因：两类的列表、抽屉、表单大部分相同，分开会复制出两份。
    - 判断错的代价：没有用户可见的差异；以后两类分化得多了，再拆目录。

---

## 9. 已知后端问题（不在本次范围，未修）

来自基线 §8 与 spec §21：

1. 删除 Agent 时，服务端检查引用只看 `providerId`、`skillIds`、`toolIds`、`mcpIds`，不看 `subAgentIds`。被当作子 Agent 的 Agent 可以直接删掉，之后父 Agent 再保存会返回 404。M2 在前端剔除失效引用来绕开。
2. 删除资源时不删除 `resource_versions` 里的记录。
3. `GET /resources/:id/versions` 不检查角色。

来自 M1 报告：

4. **资产保存的体积上限**：`POST/PUT /resources` 的请求体上限是 150000 字节，资产最大 1MB。M3 的应对是大资产的描述提前写明改不了（M3-5）。
5. **M1 附录 A.5（已确认仍在清单里）**：审批等待中服务端被强杀（SIGKILL）后重启，同一会话的下一次运行一直处于 running，只有一个 `run_started` 事件。相关代码在 `server/studio/wiring.ts` 的 `acceptPromptWithLaneBusyRecovery` 一带。M2、M3 都没有复现。（合并到 main 之后：main 的崩溃恢复 `server/studio/recovery.ts`（限制 A-1）处理的正是"等审批时进程退出、之后每次 accept 都 LaneBusy"，可能已经覆盖这一条，没有复现验证。见附录 C。）

本期实测新增：

6. **OAuth 在授权一开始就写 secret**：`server/oauth.ts` 的 `saveClientInformation` / `saveCodeVerifier` 经 `writeAuth` 写入 `resources.secret`，所以 `hasSecret` 不能当"已授权"用（m3-facts §3.2）。前端的应对是 M3-2 的三态。
7. **审计的 `before` 游标比较 rowid**，而条目里只有文本 id（`server/store.ts:48`、`:556-567`，m3-facts §4.1）。前端的应对是 M3-4。（合并到 main 之后**已不成立**：main 的 `auditEntries` 按 `seq` 排序和比较，条目里带 `seq`。前端已改成用 `seq` 做 `before` 游标，见附录 C.5。）
8. **资产 PUT 校验已删除的 `agentId`，返回 404**：`server/store.ts:434`，非空的 `agentId` 必须存在（m3-facts §5.2）。前端的应对是 M3-6。

本期另外发现、已在前端绕开的：

9. **`accountSchema.name` 不 trim**（`server/auth.ts:26`），全是空格的姓名能通过校验。前端 `AuthPage` 已 trim（Task 14 修复 2）。成员添加的 `validateMember` 本来就 trim。但直接调接口仍然能建出空白姓名的账户。

---

## 10. 遗留

### 10.1 各 Task 顺延的 minor（原样抄录自账本所有 "minor (deferred)" 条目，附现状）

- **Task 2**：minor (deferred): 关闭动画期间按 Enter 由纯函数单测 + 双击 Enter 浏览器断言共同覆盖，无独立断言；HistoryPanel 的 F7 只有浏览器验证（组件 useEffect 拉数据，SSR 测不到）；内置工具隐藏的 headersText 非法时保存静默退回 {} — 现状：未处理。
- **Task 4**：minor (deferred): 上传中点关闭/重复点击只在源码层确认（mock 响应太快）；报告"逐字一致"漏提 submit 里多加的 busy 防重入（良性） — 现状：未处理。
- **Task 3**：minor (deferred): F6（测试成功同步已选工具）只有单测（假 MCP 固定返回同 3 个工具）；抽屉开着时「查看工具」提示点不到（已接受） — 现状：未处理；后半条写进了第 8 节第 7 条。
- **Task 6**：minor (deferred): 版本下拉选项与页头 meta 里的 v{N} 是字符串 prop，无法单独等宽（Pick 选项只接受字符串） — 现状：未处理。
- **Task 5**：minor (deferred): 退场动画期间底栏短暂显示"没有需要保存的更改"（与 ConnectionDrawer 同构） — 现状：未处理。
- **Task 7**：minor (deferred → Task 14): t7.mjs:41 的 check(true,…)（M14）；AssetThumb 无 IntersectionObserver 降级兜底 — 现状：前半条 Task 14 已改成真实判断（脚本不入库）；后半条未处理。
- **Task 8**：minor (deferred → Task 14): Provider 抽屉「测试 / 保存并测试」进行中只显示 Spinner（aria-label），不像行上那样写"测试中…" — 现状：配额已满，未处理。
- **Task 9**：minor (deferred → Task 14): MAX_KEY_AGENTS=50 上限的禁用与提示无测试（Agent 数量不够）；Members/ApiKeys 的 reload 防闪烁写法不一致 — 现状：配额已满，未处理。
- **Task 10**：minor (deferred): 重试期间按钮文案短暂从「重试」变回「加载更多」（请求前就清 moreError）；Sandbox 保存成功时一帧内"没有需要保存的更改"与转圈同时出现（与 ProviderDrawer 同构） — 现状：未处理。
- **Task 12**：minor (deferred): 两个测试文件不过 prettier --check（旧版本同样不过） — 现状：未处理。`scripts/ui-walkthrough.mjs` 同样不过 `prettier --check`（Task 13 报告）。
- **Task 13**：minor (deferred): 下拉"在最上层"只用 listbox.waitFor()，测不出 z-index 遮挡（与旧审计脚本同力度） — 现状：未处理。

### 10.2 Task 14 超出配额或决定不修的问题

M3 终审对这几条逐一做了判断，终审修复轮的处理写在每条后面。

1. 记忆卡片的底栏不贴底，同一行卡片的底栏不对齐（3.2 第 12 条）。— **终审修复轮已修**：`MemoryCard` 的 footer 加 `mt-auto`（`5f61252`）。
2. 空状态的垂直位置在设置页和连接页之间不统一（3.2 第 13 条）。— **终审修复轮已修**：设置各子页和资产库在调用处给 `EmptyState` 传 `className="flex-none"`，与连接页一样靠上；`ui/empty.tsx` 的 `flex-1` 不动，会话页、首页等依赖它居中（`5f61252`）。
3. 页顶权限说明的位置随页面结构变化，不统一（3.2 第 14 条）。— **不修**（终审同意）：几条说明的作用域不同，样式已经统一。
4. `scripts/ui-walkthrough.mjs:283` 的注释里提到 `.legacy-page`，残留 grep 比预期多一行（2.2 第 2 条）。改法是改写这句注释的措辞，或者让规则 7 把 `scripts/` 也纳入扫描。— **不修**（终审同意）：注释说明的是这一步的来历，规则 7 只扫 `src` 是对的。
5. **三套字段组件没有收敛**：
   - `src/components/Field.tsx` 的 `Field`：label 自动关联，登录页、保存资产弹窗等在用；
   - `src/components/FormRow.tsx` 的 `FormRow`：M3 的各抽屉在用；
   - `src/features/agents/editor/FormField.tsx` 的 `FormField`：M2 编辑器在用。

   `FormRow` 的注释自己写着"与 M2 编辑器的 FormField 同一套写法，区别只是 id 由调用方给"，两者几乎是同一份代码。这正是 M2 报告给 M3 的建议之一，M3 没有做（见 11.3）。— **终审修复轮也不做**：把 `FormField` 收进 `FormRow` 要改 M2 编辑器的全部分区，回归风险大，已经不属于修复的范围。
6. 品牌标记里的 π 比 mockup 小（3.2 第 11 条）：符合 spec 的字体栈，不算问题，如需要可以改 `BrandMark`。
7. **删除类确认框没有显式传 `confirmLabel`**：M3 的 5 处、M1 的 1 处、M2 的 1 处用的是默认值「确认删除」。M2 报告建议"一律显式传"（见 11.3）。现在的文案是对的，只是写法不统一。— **不修**（终审同意）：默认值正是这 7 处的正确文案，非删除类的确认都显式传了；约定可以改写成"非删除类必须显式传"。终审修复轮新加的"覆盖别处的修改？"显式传了「覆盖」。

### 10.3 预检清单里没有修的项

完整处理见附录 B：
- **M9**：做法与预检建议不同（第 8 节第 6 条）。
- **M16**：不改，写进第 8 节第 5 条。
- **M14**：两个脚本不入库，Task 14 已改成真实判断，不占修复配额。

### 10.4 M0 报告里本期决定不处理的

- **`DropdownMenuCheckboxItem` 先解构 `checked` 又原样传回**：无害，不处理。
- **`toHash` 没有 `default` / `assertNever`**：返回类型是 `string`，缺分支时 TS 会报错，已有编译期保护，不处理。
- **vite chunk 大于 500 kB 的警告**：历次大小——M0 结束 692 kB，M1 727 kB，M2 765 kB，现在 **821.66 kB（gzip 251.13 kB）**。一直没有做代码分割。
- **后台轮询失败不提示**：维持现状，只 `console.warn`（裁定 M3-22）。

### 10.5 终审修复轮之后接受的遗留风险（复审同意遗留，过程见附录 A）

1. **MCP 连接测试期间改了表单、测试失败后，会被当成"别处修改"**：服务端在测试失败时写 status=error，这个版本前端没有记为"自己处理过"。后果只是保存前多问一次"覆盖别处的修改？"，不丢数据、不重复。
2. **资产描述"先 GET 再 PUT"不是原子操作**：服务端没有 If-Match 这类条件更新，两次请求之间几毫秒内若有写入，仍会被覆盖。M2 编辑器也是同样的限度。
3. **新建后刷新一直失败、这期间资源又在别处被删除**：抽屉认不出"已删除"（这条资源从没出现在 bootstrap 里），再保存会得到 404 的失败提示。不会建出重复的资源，也不会丢草稿。
4. **Skill 抽屉、HistoryPanel、资产版本的读取失败显示浏览器原文**（如"Failed to fetch"）：修复前就是这样，本期没有改。

---

## 11. M0–M3 最终状态汇总

### 11.1 每期一览

| 期 | 范围（spec §19） | 提交范围 | 测试数 | 关键裁定 | 遗留在后续期的去向 |
|---|---|---|---|---|---|
| M0 基础 | tokens、base.css、自有 `ui/*`、业务组件、`routes.ts` 与旧链接、新外壳（先接旧页面）、design-lint 规则 1、2、5 | `76729a2`..`6a72f8d`（28 个提交） | 351 | Ruling 1（PT 库提前在 M0 移除）；Ruling 2（每期由我自检，用户最后统一验收）；Ruling 3（正文行高 1.75）；选中态用墨色不用强调色 | 见 11.2 |
| M1 核心 | 首页、会话页、全部会话；后端开场问题与自动命名 | `3c5f4f0`..`36d0090`（32 个提交） | 508 | M1-3（首页发送走 outbox）；M1-4（新窗口用无脚本外层页）；M1-9（错误分三类）；终审推翻 Task 8 的推迟项，`index.html` 加 `frame-src 'none'; img-src 'self' data: blob:` | 见 11.2 |
| M2 构建 | Agent 列表、Agent 编辑器（配置、调试、未保存、校验、历史） | `581195c`..`9921c4f`（31 个提交，不含 `99d2047`） | 623 | M2-2（纯前端并发保护与三方合并）；M2-10（运行中允许保存）；M2-12（新建时调试交接）；终审 I1（保存中离开不推翻用户的选择）；`createLeavePass` | 见 11.2、11.3 |
| M3 其余 | 连接与能力、资产库、工作空间设置、登录与启动、全局收尾；移除 style.css、next-themes；design-lint 规则 3、4（另外规则 6 扩到整个 `src`，新增规则 7） | `99d2047` + `9921c4f`..本报告（`9921c4f` 之后 31 个提交 + 本报告，加上 `99d2047` 共 33 个）；终审修复轮另有 8 个提交（含复审 N1，附录 A） | 748；终审修复轮后 760 | M3-2（OAuth 三态）、M3-4（审计 500 条）、M3-8（卡片无版本号）、M3-13（Skill 480px 下拉）、M3-24（leaveGuard 单槽） | 第 10 节 |

整个分支 `main..HEAD` 共 123 个提交，加上本报告是 124 个（merge-base `ac8ecfb`）。终审修复轮之后是 132 个，加上附录 A 的提交是 133 个。

### 11.2 前几期遗留的去向

**M0 报告"遗留给 M1"第 1–11 条：**

| # | 遗留 | 去向 |
|---|---|---|
| 1 | 旧会话页的会话栏与新侧栏同时出现 | M1 Task 12 删除旧会话页（`817bbfd`），已消除 |
| 2 | 旧页面的标题仍用旧布局 | M1、M2、M3 各页全部换成 `PageHeader`；M3 Task 12 删除 `style.css`，已消除 |
| 3 | `#/?agent=` 被忽略 | M1 Task 10 首页接上 |
| 4 | 侧栏重命名后旧会话页显示旧状态 | M1 重写会话页后消失 |
| 5 | 删除会话成功、刷新失败时误报 | `sessionActions.tsx` 里删除成功后先离开，再 `refresh().catch(() => {})`，已处理 |
| 6 | "回到底部"按钮只在滚动时更新 | 兼容版 `MessageScroller` 在 M1 删除，新会话页用 `useStickToBottom`。"内容尺寸变化时是否更新"这一点本期没有复核 |
| 7 | 旧 composer 的发送按钮是墨色 | M1 Composer 用 `accent` variant，已消除 |
| 8 | `bubble.tsx` 的 `rounded-2xl`；`style.css` 的注释 | `bubble.tsx` M1 删除；`style.css` M3 删除，已消除 |
| 9 | 外壳交互细节（7 项） | 分项如下 |
| 10 | 外壳与 mockup 04 的两处差异 | M3 Task 11 消除（t11 实测，第 3 节） |
| 11 | 测试欠账 | 部分补上：`tests/app-shell.test.ts`、`ConfirmDialogBody` 真实渲染（`m3-shared`）、`Field`（`field-label`）。仍然没有直接组件测试的：`ui-primitives` 里的 Select / Card / Table / Switch / Skeleton，以及 Drawer、SearchInput、CopyButton |

第 9 条的 7 项分别是：
- 选中项悬停变浅：M0 终审 F5 已修。
- 搜索框与新建工作空间名称关闭后清空：M3 Task 11 已修（t11 实测）。
- 禁用原因的 tooltip 键盘看不到：M3 Task 11 改成会话菜单里的小字，Task 14 再去掉重复。
- UserMenu 的 `aria-label` 覆盖可见用户名：M0 终审 F5 已修。
- BootScreen 读两遍：M3 Task 11 已修（`auth-page` 的启动页用例）。
- WorkspaceMenu 的 `rounded-[6px]`：`src` 里已经没有 `rounded-[` 写法，design-lint 规则 6 会拦。
- 后台轮询失败静默：维持现状（M3-22）。

M0"留给 M2、M3 或顺手处理"与 M0 终审的 parked 项：
- **viewer 置灰按钮**：统一成三条规则。
- **"添加MCP 服务"少空格**：新按钮是"添加 MCP 服务"。
- **JsonView"点击展开"没有下划线**：已加（第 2.3 节）。
- **`common.tsx` 的 `Plus`**：随文件删除。
- **bootstrapLoader 卡住**：M1 Task 3 加了 20 秒 `STALE_MS`。
- **design-lint 规则 6 的漏判**（带 /opacity 的调色板、ring-offset、inset-shadow、drop-shadow、任意值阴影）：M3 Task 12 补上，匹配器用例覆盖 `text-gray-700/50`、`ring-offset-white`、`drop-shadow-md`、`inset-shadow-sm`。
- **App.start 误报**：M1-2 已修。
- **bootstrap-loader 测试 (b) 没有锁定顺序**：未处理。
- 其余三条见 10.4。

**M1 报告的遗留：**
- **`audit:legacy` 里查看者会话页的覆盖变窄**：审计脚本已在 M3 删除（M3-1）。走查第 53 步"查看者-会话页"打开的是已完成、带步骤的演示会话，等"完成 N 个步骤"出现，并断言输入框禁用。覆盖已经补回。
- **`style.css` 的死代码**（`.message*`、`.composer-box` 等）：M3 Task 12 随文件删除。
- **chunk 警告**：仍在，见 10.4。
- **M1 各 Task 的 minor**：M2、M3 没有专门处理（找不到对应的提交或账本记录），按仍然存在记：
  - `completeWithAgentModel` 没有测试；
  - 历史步骤没有位置锚点；
  - 每个 `text_delta` 都重建全部轮次；
  - 新窗口 60 秒后刷新会失效；
  - 焦点在 iframe 内部时按 Esc 不关分栏；
  - `SessionActionItems` 的 `exclude` 没有单测（Task 14 为 `sessionMenuReasons` 加了单测，`exclude` 本身仍然没有）；
  - HomePage / AgentPicker 没有组件测试。

  `ConversationPage.tsx` 过长这一条，M1 终审已降到 134 行。

**M2 报告"遗留给 M3"：**
- **调试运行期间 bootstrap 仍轮询**（M2-19）：维持现状。
- **`ui/tabs` 没有页面用**：现在连接页的四个 Tab、连接与 Skill 抽屉都在用。
- **`.editor-grid` / `.editor-aside` / `.editor-tabs` 死 CSS**：随 `style.css` 删除。
- **列表删除成功后，已删卡片短暂可见**：未处理。
- **`accounted` 同毫秒漏合并**：已接受的局限。
- **`Pick` / `Field` 从 `common.tsx` 引入**：M3 Task 1 迁到 `src/components/Field.tsx`。
- **`providerLabel` 对畸形数据没有测试**：未处理。
- **回滚后 versions 被 GET 两次**：未处理。
- **`DebugPanel` 编排没有纯函数单测**：未处理。
- **StrictMode 开发模式没有实跑**：未处理，M3 同样没有跑。

### 11.3 M2 报告给 M3 的建议（"给 M3 作者的注意事项"与附录 A.4），逐条去向

| 建议 | 去向 |
|---|---|
| `leaveGuard` 单槽：抽屉表单要么改栈式注册，要么约定同一时间只有一个注册 | 保持单槽，用约定代替（裁定 M3-24）；`tests/m3-shared.test.ts` 有静态检查，保证编辑器目录里不用 `useDiscardGuard`。终审修复轮加了一道保险：开发构建下覆盖一个还没注销的守卫时 `console.warn` |
| `useDiscardGuard` 按新约定：`Leave = () => unknown`，确认后用 `createLeavePass` 放行，不先丢草稿 | Task 1 照做；状态机抽成 `discardGuardState.ts` 的 `requestCloseAction` / `resolveConfirm`，并有行为测试（`80e0920`） |
| 整份替换 `ConfirmDialog` 时保留 `cancelLabel` | Task 1 没有整份替换，在原文件上加 `blockedReason`，`cancelLabel` 保留，`npm run check` 通过 |
| 可以复用的纯函数范本（`saveFlow.ts`、`answerGate.ts`） | 各抽屉的提交门槛写成注入依赖的纯函数（`canSubmitConnection`、`canSubmitMemory`、`canSubmitProvider`、`drawerAuthState`、`draftAfterDiscover` 等），都有单测。终审修复轮把 `answerGate.ts` 挪到 `src/lib/`，三类抽屉的"覆盖别处的修改？"与 M2 编辑器共用 |
| `readOnlyGuard` 挪到公共位置 | 已挪到 `src/components/readOnly.ts`（Task 1）；M2 的三个分区和测试改了 import |
| `FormField` 与另外两套字段组件收敛 | **没有收敛**。现在有 `Field`、`FormRow`、`FormField` 三套，`FormRow` 是 `FormField` 的近似复制（10.2 第 5 条） |
| 字段名以 `FIELD_LABEL` 为唯一来源 | M3 的连接历史沿用这个模式：`connections/model.ts` 用一张 `FIELD_LABELS` 表生成"与当前相比"的字段名（`changedFieldLabels`）。表单标签没有从这张表取，是各字段组件里直接写的 |
| node 测试不能 import `@/api` | 遵循：需要渲染的组件先垫 `localStorage` 再动态 import（`auth-page`、`connections-memory`）；其余测纯函数 |
| `replaceRoute` 与 bypass 的用法 | 设置页非所有者重定向用 `replaceRoute`；Task 12 保留了 `useRoute` 的 hash guard 与 bypass，只删 `legacyNavigate` |
| `ApprovalBanner` 复用 | M3 没有第三处用到它 |
| M2 编辑器页头保存的禁用原因用 `title` | M3 Task 12 改成可见小字（`24be0b2`），推翻 M2 预检 M1 的裁定 |
| `ConfirmDialog` 调用时一律显式传 `confirmLabel` | **只做到一部分**：吊销（「确认吊销」）、移除（「确认移除」）、回滚显式传了；删除类的 7 处（M3 的 `ConnectionsTab`、`SkillsTab`、`MemoryTab`、`AssetDetailPage`、`ProvidersPage`，以及 M1 的 `sessionActions`、M2 的 `agentActions`）用的是默认值「确认删除」，没有显式传。文案本身是对的，写进 10.2 第 7 条 |
| 以跳转收尾的异步流程，要先确认用户还停在原页面 | 新建 MCP / 模型连接"保存并测试"后，抽屉就地换成这一条，不跳转。唯一以跳转收尾的是资产删除成功后回资产库（Task 14 时是 `AssetDetailPage.tsx:153`，终审修复轮后是 `:173`）：删除进行中确认框不能关，但这一处**没有**核对用户是否还在详情页。终审修复轮给资产描述加了未保存保护，跳转前用 `release()` 放行，不再多问一次放弃 |

### 11.4 整个分支删除的旧文件与新增的目录

**删除的旧文件**（`git diff --diff-filter=D ac8ecfb..HEAD`）：
- 旧页面：`src/App.tsx`、`src/components/Conversations.tsx`、`Dashboard.tsx`、`AgentEditor.tsx`、`Resources.tsx`、`ArtifactPanel.tsx`、`Settings.tsx`、`Auth.tsx`；
- 兼容层与旧样式：`src/components/common.tsx`、`src/style.css`；
- 旧组件：`src/components/ui/bubble.tsx`、`message.tsx`、`message-scroller.tsx`、`collapsible.tsx`、`sidebar.tsx`、`src/hooks/use-mobile.ts`；
- 孤儿组件：`src/components/ui/card.tsx`、`separator.tsx`。原来只有旧的 `Resources.tsx`、`Settings.tsx` 用到，旧页面删除后 `src`、`tests` 里都没有引用了；Task 14 验收时漏记，终审 M4 指出，终审修复轮删除（`2f40f9d`）；
- `scripts/ui-audit-legacy.mjs`：M0 新增，M3 删除。

**依赖变化**：
- 去掉 `@ptengine/design-components`、`next-themes`（NOTICES 同步删掉对应段落）；
- 新增 devDependency `playwright-core@1.56.0`；
- 新增脚本 `npm run walkthrough`。

**新增的目录**（`src` 下 153 个新文件；终审修复轮后 155 个，多了 `src/components/remoteChangeState.ts`、`useRemoteChange.tsx`）：
- `src/styles/`：`tokens.css`（唯一允许出现色值的文件）、`base.css`。
- `src/components/ui/`：自有基础组件。
- `src/components/`：业务组件——`StatusPill`、`PageHeader`、`EmptyState`、`ConfirmDialog`、`Drawer`、`SearchInput`、`CopyButton`、`JsonView`、`AgentAvatar`、`AssetFrame`、`Field`、`FormRow`、`PermissionNote`、`FilterChips`、`useDiscardGuard`、`readOnly`、`ResourceRow` 等。
- `src/app/`：外壳、路由、`bootstrapLoader`、`leaveGuard`、`mcpStatus`、`usage`、会话菜单等。
- `src/features/`，共 16 个子目录（不算 `agents/` 这一层父目录是 15 个）：
  - `home/`、`conversation/`、`sessions/`；
  - `agents/`（含 `list/`、`editor/`）；
  - `connections/`（含 `skills/`、`memory/`）；
  - `assets/`；
  - `settings/`（含 `providers/`、`members/`、`apiKeys/`、`audit/`）；
  - `auth/`。
- `src/lib/`：`format`、`url`、`buildInfo`，以及终审修复轮从 `features/agents/editor/` 挪来的 `answerGate`。

测试：`tests/` 与 `scripts/` 下新增 41 个文件。

### 11.5 用户统一验收的截图清单

**目录**：`/tmp/ui-redesign-final/`，共 40 张（Task 14 整理了 39 张，终审修复轮新增第 40 张）。文件名是"序号-页面名"，都是 1440×900 的生产构建截图。

**终审修复轮更新了哪些**：`final-shots.mjs` 在修复后的构建上重跑，07、10、12、17、18、19、22 这 7 张整体重拍（12 的卡片底栏现在对齐）；37 换成修复后走查第 54 步（空状态靠上）；新增 40（工具抽屉里的连接在别处被删除，来自 `/tmp/m3-final-fix/p1-fix.mjs` 的第 1 张截图）。其余 31 张没有受这一轮影响，保留 Task 14 的原图，下表"来源"一栏的走查步骤号仍是 Task 14 那一轮（53 步）的编号。

**来源**：
- 大部分从本期最终一轮的走查（`/tmp/pi-ui-walkthrough/2026-09-29T23-57-42-195Z/`）和 t3、t6、t8、t9、t11 复制而来；
- 07、10、12、17、18、19、22 这 7 张由 `/tmp/m3-browser/final-shots.mjs` 另外截取。原因是走查里这几页要么是空状态，要么带着浮层。这个脚本用 API 造了 3 个 MCP、3 条记忆、2 个模型连接、2 个 API Key、5 份资产，并跑了一次调试对话。

`/tmp` 下的内容机器重启后会丢失。重新生成的方法：
```bash
npm run build && npm run walkthrough
node /tmp/m3-browser/all.mjs
node /tmp/m3-browser/final-shots.mjs
node /tmp/m3-final-fix/p1-fix.mjs   # 第 40 张
```
然后按下表从各目录复制。

| 文件 | 页面 | 来源 |
|---|---|---|
| `01-首页.png` | 首页（问候、composer、开场问题、演示提示） | 走查 02 |
| `02-会话.png` | 会话页（完成后的回复与步骤摘要） | 走查 04 |
| `03-会话-审批.png` | 会话页审批卡 | 走查 07 |
| `04-会话-资产分栏.png` | 资产分栏 | 走查 10 |
| `05-全部会话.png` | 全部会话 | 走查 11 |
| `06-Agent 列表.png` | Agent 列表 | 走查 21 |
| `07-编辑器-配置与调试.png` | Agent 编辑器：左栏配置，右栏调试对话 | final-shots |
| `08-编辑器-历史版本.png` | 编辑器的历史版本抽屉（右下角有刚保存的提示） | 走查 27 |
| `09-连接-工具.png` | 连接与能力 · 工具 | 走查 13 |
| `10-连接-MCP.png` | 连接与能力 · MCP（连接失败、OAuth 待授权、已连接 2 / 3） | final-shots |
| `11-连接-Skills.png` | 连接与能力 · Skills | 走查 15 |
| `12-连接-记忆.png` | 连接与能力 · 记忆（卡片网格与范围筛选） | final-shots |
| `13-连接-工具抽屉.png` | 工具抽屉（工具类型下拉展开） | 走查 32 |
| `14-连接-MCP 抽屉.png` | 添加 MCP 服务抽屉 | 走查 33 |
| `15-连接-Skills 抽屉.png` | Skill 抽屉的「文件」页（下拉选文件，M3-13） | 走查 34 |
| `16-连接-记忆抽屉.png` | 添加记忆抽屉 | 走查 35 |
| `17-资产库.png` | 资产库（缩略图网格与筛选） | final-shots |
| `18-资产详情.png` | 资产详情 | final-shots |
| `19-设置-模型连接.png` | 设置 · 模型连接（两条，含能力与上下文标签） | final-shots |
| `20-设置-模型连接抽屉.png` | 模型连接抽屉（保存并测试之后） | t8 02 |
| `21-设置-成员.png` | 设置 · 成员 | 走查 39 |
| `22-设置-API Key.png` | 设置 · API Key（两条） | final-shots |
| `23-设置-API Key 明文关闭确认.png` | 明文弹窗被关闭时的二次确认 | t9 02 |
| `24-设置-脚本执行.png` | 设置 · 脚本执行 | 走查 41 |
| `25-设置-操作审计.png` | 设置 · 操作审计 | 走查 42 |
| `26-设置-数据与存储.png` | 设置 · 数据与存储 | 走查 43 |
| `27-登录.png` | 登录 | t11 03 |
| `28-初始化.png` | 初始化 | t11 01 |
| `29-启动中.png` | 启动中 | t11 05 |
| `30-连接失败.png` | 无法连接本地服务（修复 3 之后） | t11 06 |
| `31-外壳-工作空间菜单.png` | 工作空间菜单 | 走查 46 |
| `32-外壳-搜索.png` | 全局搜索弹窗 | 走查 45 |
| `33-外壳-会话菜单禁用原因.png` | 运行中会话的菜单（修复 1 之后） | t11 08 |
| `34-查看者-Agent 列表.png` | 查看者 · Agent 列表（修复 5 之后） | 走查 48 |
| `35-查看者-编辑器只读.png` | 查看者 · 编辑器 | 走查 49 |
| `36-查看者-连接页.png` | 查看者 · 连接页 | 走查 51 |
| `37-查看者-设置页.png` | 查看者 · 设置页（只看两个子页；空状态靠上） | 终审修复轮的走查 54（`/tmp/m3-final-fix/walk-final/`） |
| `38-查看者-会话页.png` | 查看者 · 会话页 | 走查 53 |
| `39-查看者-资产详情.png` | 查看者 · 资产详情 | t6 04 |
| `40-连接-工具抽屉-别处删除.png` | 工具抽屉里正在编辑的连接在别处被删除：草稿留着，顶部写明，保存禁用并写明原因（终审 I1） | 终审修复轮 p1-fix 01 |

对照 mockup 时用：`/tmp/m3-mockups/04-shell.png`、`05-conversation.png`、`06-other-screens.png`，以及 06 的四段分段截图。

---

## 附录 A：最终评审与修复

SDD 工作区里的终审全文、修复清单、修复报告和复审（`final-review.md`、`final-fix.md`、`final-fix-report.md`、`final-rereview.md`）都被 git 忽略，这一期收尾时随工作区一起删除。下面把结论、裁定和实测数字原样抄过来。

### A.1 M3 整分支终审（范围 `9921c4f..4a15b77`）

- **评审者复跑**（HEAD = `4a15b77`）：`npm run check` 通过；`npm test` 748 / 748；`npm run build` 通过；走查 53 步，0 页面错误；`/tmp/m3-browser` t2–t12 与 `/tmp/m2-browser` t1–t8、t10-header、t10-list 全部通过。
- **新写的探针**（不入库）：`/tmp/final-review-probes/p1.mjs` 测别处删除、别处修改；`p3.mjs` 用编辑者身份跑 Skills、记忆、资产、工具 / MCP、设置，12 条全过（补上 2.6 里"编辑者没有实跑"）。
- **结论**：**With fixes**，0 Critical / 2 Important / 8 Minor。
- **评审肯定的**：5 个表单抽屉写法一致（退场动画、提交门槛、离开保护、可见的禁用原因）；10 处删除确认一致；安全边界（CSP、`AssetFrame` 沙箱、Markdown 外链、design-lint 规则 5 的语法树去注释）完好；Key 明文的五种意外关闭都先确认；M2 离开保护与 M3 抽屉守卫的单槽约定（M3-24）成立；报告数字逐项核对一致。

| 编号 | 问题 | 位置（终审时） |
|---|---|---|
| I1 | 工具 / MCP、模型连接抽屉打开时资源在别处被删除，抽屉静默关闭、草稿丢失、没有任何提示；记忆抽屉正好相反（保留草稿、写明原因） | `ConnectionsTab.tsx:82-85`、`ProvidersPage.tsx:59-62`、`SkillsTab.tsx:62-65` |
| I2 | M3 保护用户数据的关键行为（抽屉离开确认、明文弹窗关闭确认等）只有 `/tmp` 脚本守着；`m3-shared` 的"useDiscardGuard 接线"测试是手写替身 | `tests/m3-shared.test.ts:172-188`、`scripts/ui-walkthrough.mjs:303-332` |
| M1 | 在别处被修改后再保存，按打开时的快照整份 PUT，静默覆盖别处的改动；资产描述会连同快照里的正文一起发回 | 三类抽屉、`MemoryTab.tsx:73`、`AssetDetailPage.tsx:76` |
| M2 | 「脚本执行」页和资产描述的就地编辑没有未保存保护 | `SandboxPage.tsx`、`AssetHeader.tsx` |
| M3 | 资产描述没改动时「保存」禁用但不写原因；Skill 文件读取失败没有「重试」 | `AssetHeader.tsx:57`、`SkillDrawer.tsx:85-88` |
| M4 | 删除旧页面后留下孤儿组件 `ui/card.tsx`、`ui/separator.tsx` | — |
| M5 | 三处注释过期或挂错位置 | `ConfirmDialog.tsx:24-26`、`bootstrapLoader.ts:24-42`、`leaveGuard.ts:2` |
| M6 | `AssetsPage` 的 effect 依赖每次渲染新建的数组 | `AssetsPage.tsx:19-21` |
| M7 | 资产页从连接页的组件文件里取 `ResourceVersion` 类型 | `AssetDetailPage.tsx:14` |
| M8 | 数据与存储页的版本号来自依赖声明，不是实际安装的版本 | `vite.config.ts:8`、`:13` |

另外，评审对 Task 14 的六条遗留逐条给了判断（结果见 10.2），并建议开发构建下 `leaveGuard` 覆盖非空槽位时 `console.warn`（"建议 4"）。

### A.2 控制端裁定（原样抄录自账本）

- **Ruling**：I1 把记忆抽屉的"别处删除仍保留草稿、保存禁用、写明原因"推广到工具 / MCP、模型连接抽屉（Skill 只读抽屉维持关闭但补 toast）；I2 走查加"抽屉离开确认""API Key 明文"两步，m3-shared 的接线测试改为 import 真实函数。— 两处都关乎静默丢数据与防回归。— 代价：本轮改动面较大。
- **Ruling**：M1（别处修改后保存静默覆盖）本轮就修，不留到合并后：三类抽屉记下打开时 updatedAt、变化时提示并在保存前确认覆盖；记忆开关与资产描述改为先 GET 最新再只改对应字段。— 资产描述连同快照 content 一起 PUT 会冲掉 Agent 期间写入的新版本，是真实的数据丢失。— 代价：每次保存多一次 GET。
  - 评审原本建议 M1 可以留到合并之后。控制端改判为本轮修，理由即上面资产描述的数据丢失。
- **Ruling**：M2–M8、遗留 1/2、评审建议 4（leaveGuard 覆盖非空 current 时开发构建 console.warn）一并修；遗留 3/4/5 不修（同意评审）；遗留 6 三套字段组件收敛本轮不做（要改 M2 编辑器全部分区，回归风险大）；放下不判的各条全部同意不做。
- **Ruling**：N1（本轮回归：新建模型连接或 MCP「保存并测试」后刷新失败，再保存会重复 POST，r1.mjs 实测复现）交回原修复者用 created ref 修，不再派第二轮。— 会建出重复资源。— 代价：没有。

### A.3 修复轮（起点 `4a15b77`，8 个提交）

| 提交 | 内容 | 对应 |
|---|---|---|
| `610b1e9` | 三类抽屉处理别处删除、别处修改（新增 `remoteChangeState.ts` 纯函数与共用的 `useRemoteChange.tsx`）；记忆开关先 GET 再只改 enabled；`answerGate` 挪到 `src/lib` | I1、M1 |
| `ce0dce2` | 资产描述先 GET 再只改描述、150KB 按最新正文重算；脚本执行页、资产描述接上 `useDiscardGuard`；`useDiscardGuard` 新增 `release()` | M1、M2 |
| `3eb3c2b` | `leaveBlocked` 抽进 `discardGuardState.ts`，测试 import 真实函数 | I2 |
| `28f1b36` | 走查第 36 步「连接-抽屉离开确认」、第 45 步「设置-API Key 明文」 | I2 |
| `5f61252` | 记忆卡片底栏贴底、列表页空状态靠上、资产描述写明禁用原因、Skill 读取失败可重试、AssetsPage 稳定 key | 遗留 1、2，M3、M6 |
| `2f40f9d` | 删 `ui/card`、`ui/separator`；改三处注释；`ResourceVersion` 挪进 `shared/types.ts`；版本号读实际安装的包；`leaveGuard` 覆盖时开发构建提醒 | M4、M5、M7、M8、建议 4 |
| `8425744` | 本报告按终审"报告准确性抽查"与本轮变化更正（11.4 子目录数、孤儿组件、2.6 编辑者、第 8 节第 6/9/10 条、10.2） | 报告更正 |
| `bd90340` | 复审 N1：`ConnectionDrawer`、`ProviderDrawer` 各加 `created` ref，记下自己 POST 返回的资源；`drawerSubject` / `saveRequest` 纯函数与单测 | N1 |

**修复者与裁定的 4 处偏差**（复审全部接受）：

1. **别处改过、但表单没有改动时，直接换成最新版本，不显示横幅**（只提示"已载入别处保存的新版本"）。裁定原文是"检测到新版本就提示、保存前确认"。照字面做，表单停在旧版本，用户只改名称、确认覆盖后，别处的描述照样被冲掉（p1 场景 D），数据安全的目标没有达到；而且自己触发的写入（MCP 连接测试写 status、tools）也会被误报。做法与 M2 编辑器、`draftAfterDiscover` 一致。表单有改动时仍是横幅加覆盖确认。
2. **只读抽屉（查看者看连接、模型连接）被删除时关闭并 toast**：只读抽屉没有草稿，与裁定里 Skill 抽屉那一条同理。所有者的抽屉不论有没有改动都不关，照记忆抽屉的做法。
3. **资产描述的编辑状态挪到 `AssetDetailPage`，`useDiscardGuard` 新增 `release()`**：删除资产后跳回资产库时，`createLeavePass` 只放行一次，而 `go()` 和随后的 hashchange 要各检查一次。`release()` 一直有效到卸载；唯一调用点在 DELETE 成功之后，跳转必然卸载详情页，不会带到下一份资产（复审 r2 实测）。它与 M2 `useLeaveConfirm` 的 `release` 同名但语义不同，`useDiscardGuard.tsx` 注释里已写明。
4. **Skill 抽屉"重新选同一个文件"靠下拉收起来判断**：Radix Select 选中当前值时不调用 `onValueChange`，所以给 `Pick` 加了 `onOpenChange`，下拉收起时若仍是读取失败就重读一次。副作用是打开下拉又不选也会重读，只在失败状态下发生，无害。

另有两处小偏差：走查两步合计 50 行（清单估计约 40 行）；「设置-失败提示」之后要把没保存成功的 URL 清空，否则脚本执行页的新保护会拦住后面的"退出登录"。

### A.4 复审（范围 `4a15b77..8425744`）

- **复审者复跑**：`npm test` 759 / 759；走查 55 步 exit 0；`/tmp/m3-browser` t2–t12、`/tmp/m2-browser` t3、t8 全部通过；t6 的 43 条断言全过，但进程卡在 harness 收尾的 `browser.close()`，由复审者手动结束。终审探针 p1 的 D、E 两个场景不再有静默覆盖；实现者探针 p1-fix 30 / 30、p2-fix 6 / 6。
- **复审新写的探针**（`/tmp/m3-rereview/`）：`r1.mjs` 测新建后刷新失败会不会重复 POST（见下）；`r2.mjs` 11 / 11（150KB 按最新正文判断、`release()` 没有残留、记忆抽屉没改动时的别处修改 / 删除）。
- **变异测试**：`leaveBlocked` 的 5 种写错的写法（`active && !pass.consume()` 等），每种都让 `m3-shared` 失败 1 条。
- **逐条判断**：I1、I2、M1–M8、遗留 1/2、建议 4、报告更正全部 **ADDRESSED**；4 处偏差全部可以接受。
- **遗留风险**：修复者列的"连接测试期间改表单被当成别处修改""资产描述 GET→PUT 非原子"可以遗留（写进 10.5）；"新建后刷新失败会重复建出一条"必须现在修，即 N1。
- **N1（本轮带来的回归，Important）**：`610b1e9` 之后所有者的抽屉在找不到资源时不再自动关闭。新建模型连接或 MCP 时点「保存并测试」，POST 成功而紧接着的 bootstrap 刷新失败，父组件按 id 找不到这条资源，抽屉仍按"新建"处理，再点保存又 POST 一次。r1 在 `8425744` 上实测：模型连接只要 1 次刷新失败、MCP 要 2 次，服务端各出现 **2 条**同名资源；同一脚本跑 `4a15b77`，父组件关掉抽屉，各 1 条。
- **复审结论**：With fixes（修一条 N1），修完再跑 r1、t3、t8 即可合并。

### A.5 N1 的修复与验证（`bd90340`）

- **改法**：抽屉里用 `created` ref 记下自己 POST 返回的资源，正在编辑的对象取 `drawerSubject(resource, created.current)`（即 `resource ?? created`），走 PUT 还是 POST（`saveRequest`）、`hasResource`、`testSaves`、禁用原因、测试目标、标题、已存密钥、MCP 的「工具」「历史」页都按它算。连接测试成功后同步更新 `created`。`useRemoteChange` 仍只看 `resource`，所以刷新失败不会被误判成"在别处被删除"。
- **复位**：两个抽屉的 `key` 只在打开时递增，关掉再打开是新实例，ref 自然复位；"新建 → 这一条"只改 id、不换 key，`created` 保留。
- **TDD**：先跑 r1 复现两类各 2 条；再写 `drawerSubject` / `saveRequest` 单测，函数不存在时文件加载失败；实现后通过。
- **修复者的验证**：`npm test` 760 / 760；r1 两类都只有 1 条，刷新失败后标题是这一条、「保存」禁用（没有改动）；补充探针 `/tmp/m3-final-fix/n1-probe.mjs` 8 / 8（改了字段再保存走 `PUT /api/resources/<新建的 id>`，模型连接不用重填 API Key；关掉后重新「添加模型」回到 POST；MCP 两次刷新失败后仍有「工具」「历史」页）；t2、t3、t8、p1-fix 全部通过。
- **控制端的最终验证**（HEAD = `bd90340`）：见 2.1 最后一段——`check`、760 个测试、`build`、走查 55 步、`/tmp/m3-browser` 11 个脚本、`/tmp/m2-browser` t3 / t6 / t8 全部通过。r1 复跑确认两类都只建出 1 条。
- **N1 之后仍然存在的边角情况**：见 10.5 第 3 条。控制端裁定不再派第二轮：不重复、不丢草稿，只是一次 404 失败提示。

### A.6 没有验证到的

- 别处删除、别处修改都是用 API 调用加 `focus` 事件模拟的，不是两个真实会话（查看者那一条用了第二个浏览器上下文）。
- "覆盖别处的修改？"确认框开着时连按 Enter，没有单独的浏览器断言，靠 submitting ref 和 answerGate 的代码推理。
- M8 "读不到安装的包时退回依赖声明"只在复审者复制的函数里模拟过；建议 4 的 warn 只看过 `NODE_ENV=development` 的构建产物和单测，没有在运行中的 vite dev 服务器里看到。
- StrictMode 开发模式仍然没有跑。

---

## 附录 B：执行前的预检评审与处理

- **评审对象**：`docs/superpowers/plans/2026-09-29-ui-redesign-m3-rest.md`（修订前）。
- **验证方式**：评审者在 `bbe4596` 的真实代码上套用了 Task 1–13，`tsc`、678 个测试、build、走查 51 步、t2–t12 全部通过；并做了变异测试和针对性实验。
- **结论**：1 条 Critical、4 条 Important、16 条 Minor、3 条"过度设计"建议。
- **控制端裁定**：见 `.superpowers/sdd/m3-plan-rulings.md`，要点已抄进下表。

| 编号 | 问题摘要 | 处理 |
|---|---|---|
| C1 | 新建 MCP 点「保存并测试」而测试失败时，抽屉停在"新建"态，再点一次就建出重复的 MCP | **采纳**：照评审的代码改；抽屉 key 改用打开计数，`onShow` 不重新挂载；OAuth 还没授权时不给「保存并测试」（M3-25）。t3 用例："测试失败后抽屉变成这一条""服务端只有 1 个同名 MCP" |
| I1 | MCP 从 OAuth 切到 Bearer 时，表单说"留空保持不变"，保存后服务端却清掉了密钥 | **采纳**：`savedSecretAfterSave` 与 `authSwitchNote`，补了渲染用例（第 5 节第 9 条） |
| I2 | MCP 状态在 M2 编辑器和 M3 连接页各有一套 | **采纳**：抽成 `src/app/mcpStatus.ts`，两处共用，同步改 `tests/agent-capabilities.test.ts`（Task 3） |
| I3 | 后面的 Task 整份替换前面的文件，会冲掉修复轮的改动 | **采纳**：`RouteView`、`ConnectionsPage`、`SettingsPage` 只写要改的行；其余文件替换前先 `git log` / `git diff` 核对（Task 3 报告逐文件列出了合并的修复） |
| I4 | 5 条裁定与 spec 冲突，没有请用户确认 | **按控制端裁定处理**：用户要求中间不确认，由控制端按"spec 优先"裁定。M3-13 改为遵守 480px；M3-8、M3-4、M3-2、M3-7 维持。本报告第 8 节单列 |
| M1 | `AssetHeader`"编辑描述禁用"的正则是空断言 | **采纳**（计划修订） |
| M2 | t5 开关一步是时序竞态 | **采纳**（计划修订） |
| M3 | Task 12 Step 6 的 grep Expected 不对 | **采纳**（计划修订） |
| M4 | 约束"不用 `type="submit" form=…`"与代码矛盾 | **采纳**：约束改成"带 Tabs 的抽屉直接调保存函数；不分页的抽屉可以用 `form=`" |
| M5 | 上一个账号的 toast 带进下一个账号 | **采纳**：退出登录时 `toast.dismiss()`（Task 11） |
| M6 | 会话菜单里的禁用原因显示两遍 | **Task 14 修复**，`445ce49` |
| M7 | 缩略图的 200px 预加载不生效 | **已修**：控制端 `5bca1a5`，探针验证 mounted 20 > inView 16 |
| M8 | 确认框的"不能删"原因读屏听不到 | **已修**：Task 1 修复 `80e0920`，原因并入 `AlertDialogDescription` |
| M9 | 记忆在别处被删时，抽屉悄悄变成"新建" | **已处理，做法不同**：显示"已在别处被删除"并禁用保存，不关抽屉，以免丢失草稿（Task 5；第 8 节第 6 条） |
| M10 | 抽屉里测试成功后，「工具」页的已选数不对 | **已修**：Task 3 修复 `b7fcf13` 的 F6（`draftAfterDiscover`，只有单测） |
| M11 | "已授权"说明里的换账号说法做不到 | **已修**：Task 3 修复 `b7fcf13` 的 F4，删掉那半句 |
| M12 | 起点检查的例外清单；m3-facts §6.1 说 `accountSchema.name` 会 trim（实际没有），`AuthPage` 原样发送 | 例外清单与事实文件在计划修订时更正；`AuthPage` 的 trim **由 Task 14 修复**，`1aff9b6` |
| M13 | 只读勾选框的两条用例在零个勾选框时恒真 | **采纳**（计划修订）：先断言个数 |
| M14 | t2、t7 各有一处 `check(true, …)` | **Task 14 改成真实判断**（脚本不入库，不占配额） |
| M15 | ui-primitives 新用例标题比断言多 | **已修**：Task 12 修复 `743446b` 的 F6 |
| M16 | Skill「文件」页不是文件树 | **不改**：写进第 8 节第 5 条 |
| 过度设计 1 | 整份替换的写法 | **采纳**：并入 I3 |
| 过度设计 2 | 设置页的过渡期 | **采纳**：M3-19 改写，旧 `Settings.tsx` 在 Task 8 删除，t9 从 `#/settings/models` 出发 |
| 过度设计 3 | `assetUpdateBlocked` 每次按键都序列化整份正文 | **采纳**：`useMemo` 缓存基准字节数（`updateBytesWith`，有单测） |

预检报告里"计划作者声称实测过的后端行为"抽查了 7 条，其中 6 条成立。不成立的一条是 `accountSchema.name` 会 trim，已按 M12 处理。

---

## 附录 C：合并到 main（2026-09-30）

- **用户的选择**：在本地合并回 `main`。
- **合并时 main 的状态**：`main`（`c834d6d`）比分叉点 `ac8ecfb` 多 50 个提交，主要是多数据库 ORM 改造（TypeORM，sqlite / pg / mysql）、展示层脱敏、崩溃恢复（限制 A）。
- **合并方式**：在 `main` 的快照上 `git merge --no-ff feat/ui-redesign`，合并提交是 `fb6ea0c`。第一父提交是原来的 `main`，第二父提交是本分支的 `38ab655`。

### C.1 冲突与处理

| 文件 | 冲突 | 处理 |
|---|---|---|
| `package.json` | 两边增删的依赖相邻 | 保留 main 新增的 `better-sqlite3`、`mysql2`、`pg`；去掉本分支已移除的 `@ptengine/design-components`、`next-themes` |
| `pnpm-lock.yaml` | 同上 | 取 main 的版本，用 `pnpm install --prefer-offline` 按合并后的 `package.json` 重算。相对 main：删掉 PT 库和它的传递依赖、`next-themes`，加上 `playwright-core`。相对本分支：只多了数据库相关依赖 |
| `server/api.ts` | 首次运行的临时名：main 改成 `repo(Sessions).update`，本分支加了异步生成标题 | 两者合并：临时名用 main 的写法，运行发起后照旧 `void maybeGenerateTitle(...)` |
| `src/components/Conversations.tsx` | 本分支已删除，main 改过（A-2 的中断提示、"结果未知的重试"审批卡） | 保持删除。这两处在新会话页已经实现：`runState.ts` 处理 `interrupted_effects`，`ApprovalCard.tsx` 处理 `retry_after_interrupt`（不给"以后自动允许"，按钮是「确认再执行一次」） |

### C.2 语义冲突（能自动合并，但在 main 上跑不起来）

- `server/studio/session-title.ts` 原来用同步的 `db.prepare` 和同步的 `resource` / `resourceSecret`。main 上 store 已经改成 TypeORM 加 async，没有 `db` 导出。
  - 改成 `await resource(...)`、`await resourceSecret(...)`。
  - 比较并交换改成 `repo(Sessions).update({ id, workspaceId, name: provisional }, { name: title })`：只有名字仍是临时名才写。
  - `Sessions.updatedAt` 是普通列，不会被自动改写，所以会话列表不会重新排序。
- `tests/session-title.test.ts` 改用 main 的 `tests/helpers/db.ts` 夹具，不再写 SQL。6 条用例和断言不变。

### C.3 验证（合并提交上，sqlite）

- `npm run check` 通过。
- `npm test` 883 / 883，0 跳过。session-title 的 6 条都在，而且都通过了。
- `npm run build` 通过，仍有大 chunk 警告（见 10.4）。
- `npm run walkthrough` exit 0，55 步，0 页面错误（`/tmp/pi-ui-walkthrough/2026-09-30T03-16-31-283Z/`）。
- `npm run smoke`：静态资源、初始账户、Pi Core 运行、SSE、重启后数据保留，5 项全部通过。
- `/tmp/m3-browser/all.mjs`：t2–t12 全部通过。
- `/tmp/m2-browser`：t3、t6（43 条）、t8 全部通过。

### C.4 没有验证到的

- **pg / mysql 方言**：`npm run test:pg`、`npm run test:mysql` 要本地容器，没有跑。本分支在后端的改动都与方言无关：
  - 会话自动命名只用了 `repo().update`；
  - `starters` 只是 zod schema 里的一个字段，加上种子数据。
- **第 9 节第 5 条**（SIGKILL 后下一次运行卡在 running）是否已被 main 的崩溃恢复覆盖，没有复现验证。

### C.5 合并之后：审计分页改用 seq 游标（消除偏差 M3-4）

- **起因**：main 的 `auditEntries` 按 `seq` 倒序、`before` 按 `seq` 比较，条目里也带 `seq`。M3-4 的前提（游标比较的是前端拿不到的 rowid）不成立了。
- **改法**（`src/features/settings/audit/audit.ts`、`AuditPage.tsx`）：
  - 第一页请求 `/audit?limit=100`；
  - 「加载更多」请求 `/audit?limit=100&before=<已加载的最早一条的 seq>`（`nextCursor`），返回的这一页用 `appendAuditPage` 追加到已有记录后面，按 id 去重兜底；
  - 这一页满 100 条才显示「加载更多」，不满就写"已经是全部记录"；
  - 去掉 `AUDIT_MAX`（500）和它的上限说明；
  - 有条目没带可用的 `seq` 时不翻页，因为不带游标再请求只会拿回第一页；
  - "加载更多失败时保留已加载记录、就地重试"（Task 10 修复 F1）不变，ready 态里的 `limit` 换成了 `hasMore`。
- **验证**：
  - `tests/settings-audit-data.test.ts`：旧的"limit 递增到 500"用例换成 3 条（游标与 URL、第一页、追加去重且翻过 500 条仍有下一页），`npm test` 883 → 885；
  - `/tmp/m3-browser/t10.mjs` 审计一段加了断言：「加载更多」和「重试」都是 `limit=100` 加 `before`，游标是第一页最后一条的 seq，两页拼起来就是全部；
  - 新探针 `/tmp/m3-browser/p-audit-seq.mjs`：造出 520 多条记录，在页面上一直点到"已经是全部记录"，核对行数等于服务端条数、520 条批量记录不重不漏、每次请求都带游标。
