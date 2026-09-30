# UI 重构 M0：基础层 验收报告

- **计划**：[`2026-09-28-ui-redesign-m0-foundation.md`](2026-09-28-ui-redesign-m0-foundation.md)
- **设计**：[`../specs/2026-09-28-ui-redesign-design.md`](../specs/2026-09-28-ui-redesign-design.md)（§19 分期）
- **分支**：`feat/ui-redesign`，范围 `76729a2`（计划提交）..本报告提交
- **验收日期**：2026-09-29

## 结论

M0 的交付物已经齐全。`npm run check && npm test && npm run build && npm run walkthrough` 全部通过，走查过程中没有出现页面错误。

走查脚本没有覆盖旧页面上的弹窗和菜单，所以另外写了一个补充走查脚本。为了对照，还把 M0 之前的版本（`76729a2`）也构建出来，两边做同样的操作、截同样的图。对照下来发现 **4 处回归**，都已修复并提交。还有若干项需要设计决定、或者本来就会在后续期重做，列在文末的"遗留"一节。

---

## 完成内容

| Task | 内容 | 提交 |
|---|---|---|
| 1 | 新的设计 tokens（`src/styles/tokens.css`，是唯一允许出现色值的文件）和基础样式（`base.css`）。旧的 shadcn 别名改指向新配色，旧 `style.css` 删掉 `:root` 和 `@theme inline` | `d5353a0` |
| 2 | 自己维护的表单与展示组件（button、badge、input、select、switch、card、table 等），兼容旧的 variant 词汇 | `31f0ea9` `5a3db4b` `849787c` |
| 3 | 浮层与导航组件（dialog、alert-dialog、sheet、dropdown-menu、popover、tooltip、tabs、sonner），以及旧会话页的兼容组件（message、bubble、message-scroller） | `37388e3` `26e2eb0` |
| 4 | 跨页面业务组件（StatusPill、PageHeader、EmptyState、ConfirmDialog、Drawer、SearchInput、CopyButton、JsonView、AgentAvatar）。`common.tsx` 内部改用这些新组件，对外签名不变 | `60cd316` |
| 5 | hash 路由的纯函数，以及旧链接到新路由的映射 | `fc7f2eb` |
| 6 | 外壳状态层：会话分组与状态、搜索、只接受最新请求的闸门、`useRoute`、`useBootstrap` | `e3d15ae` `d1a472d` |
| 7 | 新外壳：单侧栏、会话分组与状态、工作空间菜单、个人菜单、全局搜索。旧页面挂进新路由 | `b549c89` `91952ae`（7a） `08fded2` |
| 8 | 移除 `@ptengine/design-components` 和 `next-themes`，加入 `playwright-core@1.56.0` 和走查脚本，重写设计门禁 | `c80fbc8` `1ab4790` |
| 9 | 验收：补充走查、修复 4 处回归、写本报告 | `8a2cd14` `b6e1122` `ed2976e` + 本报告 |

对照 Task 9 Step 2 的四条检查：

1. **页面正常显示，没有未加样式的原生控件，没有白屏**：通过。唯一看得到的原生控件是 Skills 上传弹窗里的文件选择框，M0 之前就是这样。
2. **旧页面主按钮是墨色，状态标签是新的暖色调**：通过。
3. **弹窗和下拉菜单有阴影，并且在最上层**：通过。弹窗里再打开的 Select 也在最上层，toast 显示在弹窗遮罩之上。
4. **旧会话页的用户消息和 Agent 消息都正常显示，工具调用折叠卡片可以点开**：通过（先修了下文的回归 R2）。

---

## 验证

### 命令与结果（修复之后的最终一轮）

| 命令 | 结果 |
|---|---|
| `npm run check` | 通过 |
| `npm test` | 328 个测试，328 个通过，0 个失败，0 个跳过 |
| `npm run build` | 通过。有一条 chunk 大于 500kB 的警告，M0 之前就有 |
| `npm run walkthrough` | 14 张截图，没有页面错误 |

### 补充走查覆盖的内容

补充走查的脚本是临时写的，放在 `/tmp/m0-audit/*.mjs`，不入库。每次运行都用生产构建（`node dist/server.js --production`），端口 3312 或 3313，数据目录是新建的临时目录，跑完即删。

- **Agent 编辑器**（`#/agents/<id>`）：7 个分区逐一截图；"状态"和"模型连接"两个 Select 展开；删除确认框；保存后的 toast。
- **工具**：打开"添加工具"弹窗，弹窗里的 Select 展开，并滚到弹窗底部；"更多"菜单；编辑内置工具。
- **MCP**：通过 API 先建一个连接，然后截"更多"菜单、删除确认框、修改历史弹窗、"添加 MCP 服务"弹窗。
- **Skills**：上传弹窗、查看弹窗、删除确认框。
- **记忆**："添加记忆"弹窗，以及弹窗里的 Select。
- **资产库**：通过 API 先建一个资产，然后截列表和预览覆盖层。
- **设置页**：顶部、中部、底部三屏；审计日志、创建 API Key、添加成员三个弹窗（含 Select）；服务端返回错误时的 toast。
- **新建 Agent 页**。
- **会话页**：
  - 演示运行中的 composer；
  - 审批卡片；
  - 运行中输入补充内容后弹出的"其他发送方式"菜单；
  - 批准后的完整回复；
  - 工具卡的间距，以及展开后的样子；
  - 重命名弹窗、删除确认框、新建会话弹窗（含 Select）。
- **外壳**：收起侧栏后的窄栏、会话行菜单、个人菜单、退出后的登录页。
- **查看者（viewer）身份**：
  - 编辑器里点"状态"下拉，不会打开；
  - 点记忆开关，不会切换；
  - 工具页、会话页都是只读的；
  - 会话行菜单里只有"导出 JSON"。
- **与 mockup 对照**：外壳 mockup `04-shell.html` 用同一套 Chrome 截图（`/tmp/m0-audit/mockup-04-shell.png`），和新外壳逐项对照了侧栏结构、会话分组、会话行菜单、工作空间菜单、个人菜单。差异列在"遗留"一节。

**M0 前的对照版本是怎么构建的**：用 `git archive 76729a2` 导出到 `/tmp/pre-m0`，直接复用 worktree 的 `node_modules`（pnpm 的虚拟仓库里还留着 PT 包）。有一处需要说明：通过符号链接构建时，Vite 没有带上 PT 包在 JS 里 import 的样式表。所以我在对照副本的 `main.tsx` 第一行显式加了 `import "@ptengine/design-components/style.css"`。这样加载顺序和原版一致，都是先 PT 样式、后 `style.css`。这个改动只存在于 `/tmp` 下的对照副本里，仓库没有动。

### 没有验证到的

- 真实模型运行。只跑了演示模型，没有测流式输出很长、以及出错重试的情况。
- 会话消息流里的 artifact 卡片。演示流程不会产出 HTML，只在资产库页验证了预览面板。
- MCP 的 OAuth 授权流程，以及连接测试成功的分支。示例地址不可达，所以只截了"未验证"状态。
- editor 角色。只验证了 owner 和 viewer 两种身份。
- 有两个工作空间时的切换，以及新建工作空间的完整流程。
- 真正上传 ZIP 或 SKILL.md、创建 API Key 后显示明文的弹窗、删除成员。
- 只用键盘操作菜单和弹窗。截图里看到的焦点环都是脚本按 Esc 之后触发的，没有专门测过键盘操作。
- 深色模式和移动端，这两项不在范围内。

---

## 发现并修复的回归

截图路径说明：`old*` 是 M0 之前的对照构建，`new*` 是本分支。

| # | 问题 | 原因 | 修法 | 修复前 | 修复后 | M0 之前的样子 | 提交 |
|---|---|---|---|---|---|---|---|
| R1 | 宽弹窗全部缩成 520px。受影响的有：添加/编辑工具、添加/编辑 MCP、技能查看、修改历史、MCP 可用工具 | 新的 `DialogContent` 用固定 `width` 定宽，而旧的 `.modal-wide` 只放宽了 `max-width`，所以不起作用 | `src/style.css` 的 `.modal-wide` 同时设置 `width: min(720px, calc(100vw - 32px))` | `/tmp/m0-audit/new/12-tools-添加工具弹窗.png`、`new/22-skills-查看弹窗.png` | `/tmp/m0-audit/new2/01-R1-添加工具弹窗.png`、`new2/02-R1-技能查看弹窗.png`、`new2/03-R1-MCP历史弹窗.png` | `/tmp/m0-audit/old/12-…`、`old/22-…` | `8a2cd14` |
| R2 | 旧会话页里相邻的两张工具卡互相压住 8px；消息之间的间距也从 32px 缩成了 16px | 兼容版的 `MessageScrollerContent` 用了 `gap-4`（16px）。而 `style.css` 让相邻工具卡收到 8px 的 `-24px` 负外边距，是按原 PT 的 32px 间距算的 | 兼容组件的间距改为 `gap-8`（32px），和原 PT 一致 | `/tmp/pi-ui-walkthrough/2026-09-28T16-09-03-832Z/12-演示会话.png`、`/tmp/m0-audit/new/32-chat-完成.png`、`new/33-chat-工具展开.png` | `/tmp/m0-audit/new2/16-R2-工具卡间距.png`、`new2/17-R2-工具卡展开.png`、`/tmp/pi-ui-walkthrough/2026-09-28T16-45-34-523Z/12-演示会话.png` | `/tmp/m0-audit/old/32-…`、`old2/16-R2-工具卡间距.png` | `b6e1122` |
| R3 | 资产库页的预览覆盖层只有页面内容那么高（约 280px），下面露出一截纸色 | 覆盖层是 `absolute` 定位，包含块是 `.page`，而 `.page` 只有内容那么高。M0 之前也是 282px，只是旧版背景是白色，看不出来 | `.page:has(> .artifact-panel) { flex: 1 0 auto; }`：打开预览时让 `.page` 撑满主区 | `/tmp/m0-audit/new2/05-资产库-查看.png` | `/tmp/m0-audit/fix-R3-资产预览-after.png` | `/tmp/m0-audit/old2/05-资产库-查看.png` | `8a2cd14` |
| R4 | 失败 toast 和成功 toast 一样，都是白底黑字 | 旧外壳的 `<Toaster richColors>` 开着状态色，新的 `Toaster` 没开 | `src/components/ui/sonner.tsx` 打开 `richColors`，并把 sonner 的 success、error、warning、info 变量分别接到 ok、err、warn、info tokens | `/tmp/m0-audit/new2/09-settings-错误toast.png`、`/tmp/m0-audit/new/11-editor-保存后toast.png` | `/tmp/m0-audit/new3/02-toast-失败.png`、`new3/01-toast-成功.png` | `/tmp/m0-audit/old2/09-settings-错误toast.png` | `ed2976e` |

每处修完都重新跑了 `npm run check && npm test && npm run build && npm run walkthrough`，全部通过。

这几处修复没有补单元测试：它们都是 CSS 数值或组件属性，写成测试只会是"检查类名有没有变"的测试，价值不大。验证靠的是修复前后的截图，以及用 `getBoundingClientRect` 实测的尺寸：R3 修复后，覆盖层高度从 280px 变成 900px。

---

## 检查过、不算回归的差异

- **toast 位置**：从右上角改到右下角。这是 spec §14.2 规定的，属于有意的改动。
- **用户消息气泡左对齐**：旧代码的注释写明了这是设计稿的要求，M0 之前也是左对齐。
- **旧版登录页左上角的 "AGENT WORKSPACE" 几乎看不见**（深色底上的深色字），新版看得清。这一处是改进。
- **工具、MCP"更多"菜单里的"删除"变成红色**：旧版是黑色。它用的是 `ghost-destructive` 按钮，新组件按语义渲染成了红色。
- **资产库、审批卡片、Notice 的底色从白色变成暖纸色**，卡片内边距略有变化。这些属于"换皮"。
- **Switch 关闭时对比度偏低**（轨道是 `--border-strong`，白色滑块不带阴影，这是 Task 2 的裁定）。M0 之前同样偏淡，不算回归，但 M2 重做编辑器时值得再看一眼。

---

## 与计划的偏差

以下来自 SDD 账本里的裁定，加上 Task 9 本身的改动：

1. **PT 库在 M0 的 Task 8 就移除了，没有等到 M3**（Ruling 1）。`ui/*` 已经全部换成自有实现，没有代码再 import 它。design-lint 规则 3 也随之提前启用。
2. **每期结束时的视觉验收改为我自检**（Ruling 2，原本 spec §18.4 规定由用户验收）。自检的方式是跑走查截图、和 mockup 对照；用户在所有期完成后统一验收。本报告就是这次自检的结果。
3. **会话正文行高取 1.75**（Ruling 3），这是 mockup 05 的值。spec §7.2 写的是 14/28，两处数值矛盾，采用了用户看过的 mockup。
4. **两处门禁命中改代码，不放宽门禁**（Ruling 4）：AgentEditor 里的 `text-[12px]` 改为 `text-caption`；`common.tsx` 注释里的 `rgb(...)` 改写成文字描述。
5. **Switch 滑块去掉 `shadow-sm`**（Task 2）。原因是"表单控件不加阴影"。
6. **选中态的指示色改用墨色**（Task 3）：勾选图标、Switch 开启态、当前工作空间色块、会话运行转圈，都不再用强调色。代价是 Switch 开启时是黑色，和 mockup 里的靛蓝有出入。
7. **ConfirmDialog 在处理中不能关闭**（Task 4）。旧的 Confirm 可以按 Esc 关掉，但那时删除请求仍在后台进行，用户会误以为已经取消，所以保留新行为。
8. **useBootstrap 的 401/403 分支沿用原来的请求令牌**，不再重新 `begin()`（Task 6），避免把更新的响应判成过期。
9. **新增 Task 7a**：`cn()` 改用 `extendTailwindMerge`，把自定义字阶登记进去。之前 `text-ui` 被当成颜色类，导致所有主按钮都是黑底黑字。
10. **`.chat-layout` 高度改为 `100svh`**（Task 7）。旧顶栏已经不存在，不再减去 72px。
11. **收起侧栏后显示 48px 窄栏**（Task 7），不再用浮在主区上的按钮，免得盖住旧页面的控件。
12. **走查脚本在 Chrome 启动失败时也会清理**（Task 8）：启动浏览器挪进 `try`，`finally` 里对 browser 判空。
13. **暂缓**（Task 8）：design-lint 的 HEX 正则会把 `#123456` 这种纯数字编号误判成颜色，保持现状。
14. **Task 9 的 4 处修复**（见上表），其中两处超出了计划原文：
    - R4 给 `Toaster` 打开了 `richColors`。计划原文的 Toaster 没有这一项。
    - R3 新增了一条 `.page:has(> .artifact-panel)` 规则。

---

## 测试数量变化

| | 测试数 | 通过 | 跳过 |
|---|---|---|---|
| 基线（`76729a2`） | 284 | 282 | 2 |
| 现在 | 328 | 328 | 0 |

- **新增 44 个**：
  - `ui-primitives` 13 个；
  - `shared-components` 9 个；
  - `routes` 6 个；
  - `app-state` 11 个；
  - `cn-merge` 5 个（Task 7a）。
- `design-lint` 重写后仍是 4 个。
- **基线里跳过的 2 个现在也会运行**：它们在 `artifact-sandbox.test.ts` 里，需要 `playwright-core` 和系统 Chrome；Task 8 加入 `playwright-core` 之后就不再跳过。

---

## 截图目录

`/tmp` 下的内容机器重启后会丢失。走查可以用 `npm run build && npm run walkthrough` 随时重跑。

| 目录 | 内容 |
|---|---|
| `/tmp/pi-ui-walkthrough/2026-09-28T16-09-03-832Z` | 官方走查，修复之前（14 张） |
| `/tmp/pi-ui-walkthrough/2026-09-28T16-45-34-523Z` | 官方走查，修复之后（14 张） |
| `/tmp/m0-audit/old`、`/tmp/m0-audit/new` | 第一轮补充走查（M0 之前 37 张，本分支修复前 40 张）：编辑器、弹窗、菜单、会话、设置、退出登录 |
| `/tmp/m0-audit/old2`、`/tmp/m0-audit/new2` | 第二轮（各 19 张）：R1/R2 修复后复查，以及资产库、设置三屏、审批、运行中菜单、重命名、删除确认 |
| `/tmp/m0-audit/new3` | R4 修复后的成功、失败 toast |
| `/tmp/m0-audit/old4`、`/tmp/m0-audit/new4` | 查看者（viewer）身份 |
| `/tmp/m0-audit/fix-R3-资产预览-after.png` | R3 修复后的资产预览 |
| `/tmp/m0-audit/mockup-04-shell.png` | 外壳 mockup 截图 |

第一轮里两边的 `31-chat-运行中-发送菜单-FAIL.png` 是脚本本身的问题：输入框为空时没有"其他发送方式"按钮。第二轮的 `14-chat-运行中输入-发送菜单.png` 已经补上。

---

## 遗留给 M1

M1 负责首页、会话页、全部会话页（spec §19）。

1. **旧会话页自带的会话栏和新侧栏的会话列表同时出现**，是过渡期现象。M1 重做会话页时消除。见 `/tmp/pi-ui-walkthrough/2026-09-28T16-45-34-523Z/12-演示会话.png`。
2. **旧页面的标题仍用旧布局**：`.page-title`、`PageTitle`、编辑器顶栏都没有换成新的 `PageHeader`。M1 做首页和会话页，M2、M3 做其余页面。见 `/tmp/m0-audit/new/01-editor-提示词.png`、`/tmp/pi-ui-walkthrough/2026-09-28T16-45-34-523Z/04-连接-工具.png`。
3. **M0 的首页仍是旧会话页**，所以搜索结果里点 Agent 跳到的 `#/?agent=` 会被忽略（Task 7 延后项）。
4. **在侧栏重命名或归档当前会话后，旧会话页显示的仍是旧状态**（Task 7 延后项）。M1 重写会话页后消失。
5. **删除会话成功、但随后刷新失败时，会误报"删除失败"，并且不跳转**（Task 7 延后项）。
6. **"回到底部"按钮只在滚动时更新**：兼容版 `MessageScroller` 只在 scroll 事件里判断是否贴底；原 PT 版本还会在内容尺寸变化时重新判断。所以停在底部时展开一张工具卡，按钮不会出现，要滚动一下才出现。见 `/tmp/m0-audit/new/33-chat-工具展开.png`，对照 `old/33-chat-工具展开.png`。兼容组件在 M1 删除，没有在 M0 修。
7. **旧 composer 的发送按钮是墨色**：spec 规定发送按钮用强调色（五处之一），M1 重做 composer 时一并处理。
8. **兼容组件的遗留小问题**：`bubble.tsx` 用了 `rounded-2xl`，不在四档圆角内（Task 3 延后项），M1 删除兼容组件时一并消失。另外 `style.css:1290`、`:1305` 两处 composer 注释描述的属性选择器写法已经删除（Task 1 延后项），M1 删除旧会话页样式时一起清理。
9. **外壳的交互细节**（Task 7 延后项，外壳在 M1 继续使用，建议 M1 处理）：
   - 当前选中的会话行和导航项在悬停时反而变浅（`hover:bg-selected/60` 覆盖了 `bg-selected`）；
   - 搜索框的查询词、新建工作空间的名称，关闭后没有清空；
   - 禁用原因的 tooltip 只能靠鼠标悬停看到，键盘用户看不到；
   - 用户菜单按钮的 `aria-label="个人菜单"` 覆盖了可见的用户名（违反 WCAG 2.5.3）；
   - BootScreen 的 Spinner label 和旁边的可见文字重复，读屏会念两遍；
   - `WorkspaceMenu` 用了 `rounded-[6px]`，不在圆角刻度内；
   - 后台轮询失败被 `.catch(()=>{})` 静默吞掉，界面没有任何提示（Task 6 延后项）。
10. **外壳与 mockup 04 的小差异**：
    - 工作空间菜单里"工作空间设置"下面少了 mockup 上那行"模型 · 成员 · API Key · 脚本执行"；
    - 个人菜单把名字和邮箱上下排列，mockup 是同一行左右排列；
    - 当前工作空间的勾和 Switch 用墨色，这是 Task 3 的裁定，不算差异。
    - 见 `/tmp/pi-ui-walkthrough/2026-09-28T16-45-34-523Z/14-工作空间菜单.png`、`/tmp/m0-audit/new/39-个人菜单.png`，对照 `/tmp/m0-audit/mockup-04-shell.png`。
11. **测试欠账**（Task 2、4、7 延后项）：
    - 新外壳组件没有组件测试，目前靠走查兜底；
    - `ui-primitives` 没有覆盖 Select、Card、Table、Field、Switch、Skeleton；
    - ConfirmDialog 的 busy 分支、Drawer、SearchInput、CopyButton 没有测试。
    - M1 新写会话页时，建议顺手补上外壳的组件测试。

## 留给 M2、M3 或顺手处理

- **旧页面对 viewer 仍是一排置灰的按钮**（基线里标 ⚠ 的现状），spec §14.1 要求统一。各页面随 M2、M3 重做时处理。见 `/tmp/m0-audit/new4/04-viewer-工具页.png`。
- **弹窗标题"添加MCP 服务"少一个空格**：这是旧代码字符串拼接的结果，M0 之前就有。M3 重做连接页时处理。
- **JsonView 里"点击展开"的强调色文字没有下划线**，和 link variant 的写法不一致（Task 4 延后项）。
- **`common.tsx` 里残留一个没用到的 `Plus` import**（Task 4 延后项）。
- **`DropdownMenuCheckboxItem` 先解构 `checked` 又原样传回，多余**（Task 3 延后项）。
- **`toHash` 没有 `default` / `assertNever`**（Task 5 延后项）。返回类型已声明为 `string`，TS 会在缺分支时报错，大概率不需要处理。
- **vite 打包时 chunk 大于 500kB 的警告**：M0 之前就有，移除 PT 后从 1064kB 降到 692kB。
- **design-lint 的 HEX 正则会误判纯数字编号**（Task 8 暂缓）：遇到时改写注释措辞即可。

## 附录 A：最终评审与修复（Task 9 之后）

- **全分支评审**（ac8ecfb..fcb8326）结论：修复后可以进入 M1。没有 Critical。有 4 条 Important：refresh 语义、旧 CSS 裸元素规则压过工具类、设计门禁不全、审计脚本未入库。
- **修复波次**（fcb8326..d88bd92，共 5 个提交）：
  - F1：新增 `src/app/bootstrapLoader.ts`。前台刷新会一直等到最新数据应用后才返回；后台刷新遇到在途请求时直接跳过；`init()` 会让所有在途请求失效；标签页隐藏时暂停轮询。
  - F2：旧 CSS 的裸元素规则挪进 `@layer base`。旧页面的 14px 字号改由 `.legacy-page` 提供；弹窗是 portal 渲染的，所以自己带上 `.legacy-page`。
  - F3：design-lint 新增规则 6，新代码禁止使用 Tailwind 自带的调色板、字号、阴影和不在刻度内的圆角；新增 `--radius-xs`；动效时长统一为 120 / 180ms；tokens.css 顶部加了命名对照。
  - F4：`npm run audit:legacy` 覆盖旧页面的弹窗、菜单、toast、工具卡片、viewer 角色，共 17 条断言。
  - F5：页面级错误边界（路由变化时重置）、选中项悬停保持选中色、"全部会话 ›"常驻、删除确认标题不再闪烁、UserMenu 的可访问名称、JsonView 按字节数折叠。
- **测试**：351 个，全部通过，0 跳过。另外 `walkthrough` 和 `audit:legacy` 也全部通过。

### 给 M1 作者的注意事项

- 强调色的类名是 `accent-ink`。`bg-accent` / `text-accent` 是旧别名，指向米色的 `--selected`。控件边框用 `border-border-strong`，卡片和分隔线用 `border-border-soft` / `border-divider`。
- 新页面放在 `src/features/**`，会自动纳入 design-lint 规则 6 的扫描范围。
- 错误边界用 resetKey 重置，不用 key。原因是 home、sessions、chat 三个路由共用同一个 `Conversations` 实例，用 key 会导致重新挂载、丢失状态。
- 用户气泡的圆角 spec 写的是 16/16/4/16，但 16px 不在圆角刻度内。M1 需要决定：新增一个 token，或者改用 `rounded-lg`（14px）。

## 附录 B：执行过程中的全部判定（Rulings，来自 SDD 账本）

- ## Rulings
- Ruling 1: PT 库在 M0 的 Task 8 移除，不等到 M3。— 原因：ui/* 已全部换成自有实现，不会再有代码 import 它；design-lint 规则 3 同步提前启用。— 判断错的代价：几乎没有，要回退只需重新加回依赖。
- Ruling 2: 每期结束时"由用户做视觉验收"（spec §18.4）改为由我自检：跑走查截图，与 mockup 对照；用户在所有期完成后统一验收。— 原因：用户明确要求中途不打扰、最后统一验收。— 判断错的代价：视觉偏差要到最终验收才被发现，返工集中在最后。
- Ruling 3: 会话正文行高取 1.75（mockup 05 的值），不取 spec §7.2 写的 14/28。— 原因：两处数值矛盾，mockup 是用户实际看过并确认的。— 判断错的代价：行距略紧，只需改一个 CSS 值。
- Ruling 4: 派发 Task 8 时一并交代：把 AgentEditor.tsx:320 的 `text-[12px]` 改为 `text-caption`；把 common.tsx:52 注释里的 `rgb(16,28,31,.9)` 改写为文字描述。门禁不做放宽。— 原因：这两处都是旧代码残留，改掉不影响行为。— 判断错的代价：旧编辑器里那个计数标签的行高可能差 2px。
- Task 2: Ruling: Switch 滑块去掉 shadow-sm（计划文本里本来就写了它）。— spec 与 Global Constraints 规定"卡片与表单控件一律不加阴影"，spec 是最终依据；白色滑块放在 border-strong 底色的轨道上已经足够醒目。— 判断错的代价：开关的立体感稍弱，只需改一个 class。
- Task 3: Ruling: 勾选指示图标（DropdownMenuCheckboxItem、SelectItem）改用 text-ink，Switch 开启态改用 bg-ink，三处都不再用 accent-ink。Task 7 计划里当前工作空间色块、会话运行转圈也同样改成中性色（计划文本已改）。— spec §4.1 规定强调色只用于五处，选中态用纸色加墨色。— 判断错的代价：开关呈黑色而不是 mockup 里的靛蓝，视觉略有出入；改回只需动两个 class。
- Task 4: Ruling: 评审发现 ConfirmDialog 在处理中不能关闭（旧 Confirm 可以按 Esc 关掉），这是计划有意写的。保留新行为，不改。— 旧行为下，关掉弹窗时删除请求仍在后台进行，用户会误以为已经取消；spec §14.2 的统一确认框本来就是交互层面的重做，不属于 M0"只换皮"约束要保护的对象。— 判断错的代价：用户在请求挂住时得多等一会儿，拿不到"关掉"这个出口；要恢复旧行为只需删掉 `!busy` 这个条件。
- Task 6: Ruling: 修复 401 分支的竞态（这个 bug 是计划文本本身带来的）。403 分支和 401 分支都改为沿用原始 token，在每个 await 之后、每个副作用（setWorkspace、setState）之前都重新检查 isLatest(token)，不再调用 gate.begin()。— 再 begin 一次会让比它更新、仍在进行中的请求被判为过期，丢掉有效数据；沿用原 token 才能保证"只有最新请求生效"。— 判断错的代价：极小，只是闸门判断的时机变了。
- Ruling: 单独开 Task 7a 修复：用 extendTailwindMerge 把 micro/caption/ui/body/heading/title-sm/title/display 注册为 font-size 组，先写失败测试。— 这是组件层的根因，影响所有页面，修复范围只限 src/lib/utils.ts 和一个测试文件。— 判断错的代价：没有，这是必修项。
- Task 7: Ruling: 侧栏收起后，"展开侧栏"浮动按钮会挡住旧页面的控件（这个问题是计划文本本身带来的）。改法：收起时渲染一条 48px 宽的窄栏（bg-surface-2），里面只放"展开侧栏"和"新对话"两个图标按钮，main 不再有任何绝对定位的浮层。— 修复后收起状态不会覆盖页面内容，也符合 spec §5.2"侧栏可以收起"。— 判断错的代价：收起后主区少了 48px 宽度，仍然明显比展开时宽。
- Task 8: Ruling: 走查脚本的清理漏洞（chromium.launch/newPage 写在 try 外，一旦失败，服务进程变成孤儿、临时目录也留着）要修复，把启动浏览器挪进 try，finally 里对 browser 做判空。— 这个脚本每一期都要跑，残留的服务会占着端口和数据目录。— 判断错的代价：没有。
- Task 8: parked — design-lint 规则 1 的 HEX 正则会把 `#123456` 这类纯数字编号误判为颜色 — Ruling: 保持现状。纯数字也可能是合法颜色（#000000、#111），无法简单排除；当前代码库里一处都没有，遇到时改写注释即可。— 判断错的代价：将来某条注释里写了 6 位工单号，需要改写一次措辞。
- Ruling: 把 F1–F4 与 6 条奠基性的 Minor（F5：错误边界、选中项悬停、"全部会话"入口、删除标题闪烁、UserMenu 可访问名称、JsonView 字节数）一次性派给修复者，清单见 final-review-fixes.md。其余 Minor 按评审的分诊结果留到后续各期。— 这些都在 M1 要直接依赖的基础层上，现在修成本最低。— 判断错的代价：修复波次变大，复审面更宽。
- Final review declined-to-judge rulings: 按评审列出的逐条确认，全部维持原判（Ruling 2、3，Switch 墨色，ConfirmDialog 忙碌锁，ghost-destructive 常红，#/ 暂落旧会话页，待审批与调试徽章不带图标，::selection 用 accent-soft）。— 这些都是已记录在案的设计决定。— 判断错的代价：见各自原始 Ruling。
- Final: parked — bootstrapLoader 的 inFlight 可能卡住（在途请求一直不结束时，后台刷新会一直被跳过）— Ruling: 放进 M1 计划处理，给后台刷新加超时或"过期强制重发"。— 判断错的代价：设备休眠唤醒后侧栏状态暂时不更新，需要一次前台操作才恢复。
- Final: parked — design-lint 规则 6 的漏判（带 /opacity 的调色板、ring-offset、inset-shadow、drop-shadow、任意值 shadow 等）— Ruling: 暂不处理，M3 把扫描范围扩大到整个 src 时一并补强。— 判断错的代价：新代码里可能混进少量非 token 的样式类。
- Final: parked — App.start 在 refresh 失败时误报"启动会话失败"— Ruling: M1 首页重写发送流程时一并修掉（先跳转，再刷新并吞掉错误）。— 判断错的代价：M1 之前旧 Agent 列表的"运行"按钮偶尔误报。
- Final: parked — bootstrap-loader 测试 (b) 没有锁定"数据先应用、再唤醒等待者"的顺序 — Ruling: 实现本身是对的，M1 如果改动 loader 再补。— 判断错的代价：将来有人改动 loader 时可能漏掉回归。

## 附录 C：留到后续各期的次要问题（Minor，来自 SDD 账本）

- Task 1: minor (deferred): src/style.css:1290、:1305 两处 composer 注释仍在描述已删除的属性选择器写法
- Task 2: minor (deferred): ui-primitives 测试没有覆盖 Select / Card / Table / Field / Switch / Skeleton 等组件，这些只靠 check、build 和走查间接验证
- Task 3: minor (deferred): bubble.tsx 用了 rounded-2xl，不在四档圆角内（兼容组件，M1 删除）；DropdownMenuCheckboxItem 的 checked 先解构又原样传回，多余
- Task 4: minor (deferred): JsonView 里"点击展开"的 accent 文字没有下划线，和 link variant 的写法不一致；ConfirmDialog 的 busy 分支、Drawer、SearchInput、CopyButton 都没有测试；common.tsx 里残留一个未使用的 Plus import（旧代码遗留）
- Task 5: minor (deferred): toHash 没有 default/assertNever。注：返回类型声明为 string，将来新增 Route 变体时 TS 会报"缺少返回语句"，所以已经有编译期保护，这条大概率不需要处理
- Task 6: minor (deferred): 后台轮询失败被 .catch(()=>{}) 静默吞掉，界面没有任何提示
- Task 7: minor (deferred): 在侧栏重命名或归档当前会话后，旧会话页显示的仍是旧状态（M1 会话页重写后消失）
- Task 7: minor (deferred): 搜索结果里点 Agent 跳到 #/?agent=，但 M0 的首页还是旧会话页，会忽略这个参数（M1 首页会接上）
- Task 7: minor (deferred): 删除会话成功、但随后 refresh 失败时，会误报"删除失败"，并且不跳转
- Task 7: minor (deferred): 禁用原因的 tooltip 只能靠鼠标悬停看到，键盘用户看不到
- Task 7: minor (deferred): WorkspaceMenu 用了 rounded-[6px]，不在圆角刻度内
- Task 7: minor (deferred): 用户菜单按钮的 aria-label="个人菜单" 覆盖了可见的用户名（违反 WCAG 2.5.3）
- Task 7: minor (deferred): BootScreen 的 Spinner label 和旁边的可见文字重复，读屏会念两遍
- Task 7: minor (deferred): 搜索框的查询词、新建工作空间的名称，在关闭后没有清空
- Task 7: minor (deferred): 当前选中的会话行和导航项在悬停时反而变浅（hover:bg-selected/60 覆盖了 bg-selected）
- Task 7: minor (deferred): 新外壳组件没有提交任何组件测试（由 Task 8 的走查兜底）
- Task 7: minor (deferred): vite 打包时的 chunk 大于 500kB 警告（原本就有）
- Task 9: minor (deferred): .modal-wide 里的 max-width 与 width:min(720px,…) 重复，max-width 永远不会生效
