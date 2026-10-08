# 界面模式：对话框、按钮位置、状态与动效

这份文档写的是界面上反复出现的交互该怎么摆、怎么动。新写对话框、抽屉、设置表单之前先看这里；
颜色、字号、圆角见 `src/styles/tokens.css`，文案见 `docs/copy-style.md`。
其中能机械检查的部分由 `tests/design-lint.test.ts`、`tests/dialog-layout.test.ts`、`tests/ui-patterns.test.ts` 守住。

## 对话框结构

对话框分三段（`src/components/ui/dialog.tsx`）：

```tsx
<DialogContent>
  <DialogHeader>…标题与说明，不滚动…</DialogHeader>
  <DialogBody>…正文，唯一会滚动的区域…</DialogBody>
  <DialogFooter start={辅助操作}>…次要 → 主要…</DialogFooter>
</DialogContent>
```

- **DialogBody** 是正文，放在头部与底部按钮栏之间，内部是 `flex-col gap-4`。内容放得下时与普通排版一样；放不下时它自己滚动，上下各出现一条分隔线，下方还有内容时底边有淡出，提示可以往下滚。
- **DialogFooter** 是普通的一行，不 sticky、不用负边距：永远在对话框底部，不盖住正文，下面只有对话框自己 20px 的内边距。
- 表单包住正文和按钮栏时，`<form className="contents">` 让正文与按钮栏仍是对话框的直接排版子项（按回车提交照常）。
- 正文里的下拉、选择器、弹出层走 Portal（Radix 的 Popover / Select / DropdownMenu 都是），不会被滚动区裁掉。
- 例外：搜索（⌘K）的结果区自己限高滚动，图片预览只有一张限高的图，这两个不用 DialogBody。`tests/dialog-layout.test.ts` 检查其余每个 `<DialogContent>` 都有 `<DialogBody>`。

## 按钮位置

1. **主要操作在右下角**，顺序是「次要（取消）→ 主要」，主按钮永远在最右。一个对话框只有一个主按钮（`variant` 默认的实心按钮；危险操作用 `danger`）。
2. **辅助操作在左下角**，与主要操作分开：了解更多、让助手接着完善、连接测试、绑定到 Agent、抽屉里的删除。写法是 `DialogFooter` / `SheetFooter` 的 `start`，`Drawer` 的 `footerStart`：

   ```tsx
   <Drawer footerStart={<Button variant="ghost">连接测试</Button>} footer={<><Button variant="secondary">取消</Button><Button>保存</Button></>} />
   ```

   底栏里不自己写 `ml-auto` 占位、`justify-between`、`w-full` 包一层（design-lint 规则 9）。
3. **破坏性操作**：对话框本身就是为了删除 / 移除时（确认框），它是主操作，在右边，用 `danger` 样式；否则删除属于辅助操作，放左边（例如系统集成抽屉的「删除」）。
4. **一个对话框里有几块独立表单**（账号设置的「显示名」与「修改密码」）：每块的按钮**右对齐放在该块末尾**，用 `src/components/FormActions.tsx`；不放在输入框右边，也不放左下角。这时对话框没有唯一的主操作，两块的按钮都用 `secondary`。设置页里的分块表单（执行服务、系统集成抽屉里的基本信息与凭据）同理。
5. 行内编辑（资产标题下的描述）也是「取消 → 保存」，保存在右。

### 确认框

删除、移除这类不可撤销操作统一用 `ConfirmDialog`（或 `useConfirm`）：取消在左，确认在右；确认按钮直接写动作，与标题对应——「删除？」配「删除」，「移除成员？」配「移除」，不写「确认删除」「确认移除」。默认 `tone="danger"`。能撤销的操作（移到回收站、取消固定）不弹确认，用撤销提示。

## 状态

- **进行中**：按钮文字换成进行中的说法，带「…」：保存中…、上传中…、测试中…。按钮里的转圈只做装饰（`<Spinner aria-hidden />`），读屏读按钮文字。
- **不可点**：没有改动、必填为空、正在提交时按钮不可点；不可点的原因如果不显而易见，写成按钮左边的一行小字（`FormActions` 的 `hint`、抽屉底栏的 `saveReason`），不要只放在 `title` 里。
- **按回车提交**：表单里按回车与点主按钮行为一致；主按钮不可点时回车也不提交（`onSubmit` 里同样判断，不只靠按钮的 `disabled`）。

## 页头与表头吸顶

长列表滚下去以后，标题、搜索、主操作、筛选 / 排序、页签与面包屑都还要在（`src/components/PageHeader.tsx`）：

- **吸顶页头**：`PageHeader`（列表页）与 `SettingsHeader`（设置各分区）都是 `sticky top-0`，页面底色，压在内容上面。搜索与主操作放 `actions`，筛选 / 排序 / 页签 / 面包屑放 `children`，页顶说明（权限说明、回收站规则）放 `notice`——都在吸顶区里。
- **收紧形态**：页头上方有一个不占位的 24px 哨兵，滚过它（IntersectionObserver，不监听每次滚动）页头就收紧：说明与 `notice` 收起、标题从 24px 降到 18px、内边距变小、下方出现分隔线；滚回顶部恢复完整形态。内容只比视口长一点（≤ 160px）时不收紧，免得收紧后内容变短又被夹回顶部、来回跳。收紧后吸顶区一般在 100px 左右（资产库进了目录、审计日志的筛选带标签时略高）。
- **太高就不吸**：吸顶区超过视口高度的 40%（窄屏上筛选多）时退回普通页头，随内容滚走，不挡住大半屏。
- **筛选行**：用 `FilterRow`。宽屏按需换行；窄屏（< 768px）排成一行、横向滑动，吸顶区不被几行筛选撑高。
- **表头**：贴在页头下面——`sticky top-(--page-header-h)`。页头把自己的实际高度写到父元素的 `--page-header-h` 上（收紧时跟着变）。表头所在的容器不能有 `overflow`（sticky 只相对最近的滚动容器）：审计日志在宽屏把表格容器设成 `overflow-visible`，窄屏表格横向滚动、表头随表格走。
- **页签下的工具条**（连接与能力各页签的搜索与「添加」）：`StickyBar`，同样贴在页头下面。
- **详情页的一行页头**（评估集、评估任务）：`StickyPageBar`，吸顶、不收紧。
- **键盘与定位**：滚动容器的 `scroll-padding-top` 设成页头高度，Tab 到某一行、`scrollIntoView` 时它停在页头下面；有表头的列表在行上再加 `scroll-mt-*`（资产库 `scroll-mt-9`）。`<table>` 的行不认 `scroll-margin`：审计日志里 Tab 到某一行的链接时，那一行可能有一截压在表头下面（已知限制）。
- **屏外行回收**（资产库，`src/lib/useVirtualRows.ts`）不受影响：吸顶元素仍占文档流里的位置，列表的偏移照常按 `getBoundingClientRect` 算；滚动容器保留 `overflow-anchor: none`，滚到底的哨兵照常加载下一页。

用到的页面：Agent 列表、连接与能力（各页签）、资产库（含目录内）、评估（概览 / 任务 / 评估集）、评估集详情、评估任务详情、探索应用、商店管理、全部会话，以及设置的每个分区（模型连接、成员、API Key、执行服务、应用发布、分享、操作审计、数据与存储）。页面的滚动容器要是页头的祖先：这些页面都是「页面根 `div` 自己 `overflow-y-auto`，页头是它的第一个子元素」，设置页的滚动容器是右侧内容区。没有单独的通知页面（通知是侧栏铃铛的弹出面板）。

## 侧栏结构

- 标题栏：Kumi 标志 → 通知铃铛 → 收起按钮。铃铛有未读时右上角红点带数量（1–9 显示数字，更多显示 9+），读屏名字是「通知（N 条未读）」；点开就地弹出通知面板（宽 360px、限高滚动，「全部标为已读」、点一条跳过去并标为已读、空状态），Esc 关闭、焦点回到铃铛。没有单独的通知页面。
- 主菜单：新会话、搜索；有会话在等确认时临时出现「待确认 N」；然后是「团队」「应用」「最近」，底部是设置、工作空间菜单、个人菜单。
- 收起的图标栏：展开按钮下面就是铃铛（同样的红点），再是新会话、搜索与各分组的图标。
- 窄屏：顶部栏有菜单按钮、Kumi、铃铛、新会话；侧栏从左边滑出的抽屉里不再放铃铛。

## 动效

只有三档时长、一条缓动，定义在 `src/styles/tokens.css` 的 `@theme`，Tailwind 类直接用：

| token | 类 | 时长 | 用在 |
| --- | --- | --- | --- |
| `--transition-duration-fast` | `duration-fast` | 120ms | 悬停、按下、颜色与边框变化、小箭头旋转 |
| `--transition-duration-base` | `duration-base` | 180ms | 对话框、抽屉、下拉与弹出层出现 / 消失，淡入淡出 |
| `--transition-duration-panel` | `duration-panel` | 200ms | 侧栏展开 / 收起、会话右侧分栏、调试面板这类改变页面布局的面板 |
| `--ease-standard` | `ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | 所有进出场（先快后慢，ease-out） |

- 不写 `duration-150`、`duration-[250ms]` 这类数字（design-lint 规则 10）。
- 不加弹跳、缩放过大、视差之类的花哨动画；进场是淡入 + 小位移（对话框 95% → 100% 缩放，抽屉与侧栏平移）。
- `prefers-reduced-motion: reduce` 时 `src/styles/base.css` 把所有过渡与动画关掉；页面级的过渡类同时用 `motion-safe:` 前缀，减少动态效果时直接切换。

各处用法：

- **侧栏展开 / 收起**（`src/app/SidebarFrame.tsx`）：外框宽度在 48px 与 252px 之间过渡（panel）；展开的侧栏固定 252px 宽、由外框裁切，像被遮罩露出 / 收起，文字不会被挤窄折行；图标栏与侧栏交叉淡入淡出（退场的先用 fast 淡出，进场的随宽度淡入），过渡期间退场的那一个 `inert`。用键盘切换时焦点交给另一形态的切换按钮。
- **窄屏侧栏抽屉**、**右侧抽屉**：从边上滑入滑出（base）。
- **对话框、确认框**：淡入 + 95% → 100% 缩放（base）；遮罩淡入。
- **下拉、弹出层、提示气泡**：淡入 + 轻微缩放（base）。
- **会话右侧的资产分栏**：从右边滑入 + 淡入（panel）；**Agent 编辑页的调试面板**（窄屏覆盖层）：从下方滑入 + 淡入（base）。两者关闭时直接收起。
- 提示（toast，sonner）用库自带的进出场，不另外改。
