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

## 表单（SchemaForm）

按一份 schema 生成的表单（模板参数、Agent 提问、确认卡里改参数）一律用 `src/components/SchemaForm.tsx`，schema 子集与校验在 `shared/schema-form.ts`（服务端同用）。它是受控组件，只渲染字段：值、错误、按钮都在调用方。

- 字段：标签在上（开关的标签在右）；必填标 `*`，可选写「（可选）」；说明在控件下一行，有错误时错误文字替代说明（`aria-describedby` 关联、控件 `aria-invalid`）。`compact` 时说明进悬停提示。
- 选项：`x-kumi-widget: "choice"` 按钮组（≤ 6 项）；默认 ≤ 8 项单选列表，更多用 Combobox；多选 ≤ 8 项复选框，更多用 ChoiceList。
- 提交：单行输入里 Enter、多行文本里 ⌘/Ctrl+Enter 提交；提交失败把焦点放到第一个出错的字段（`focusFirstError`）。按钮位置照上文「按钮位置」：取消在左、主按钮在最右。

## 输入框

- 从上到下：运行状态条（运行中才有）→ 标签行（`/` 技能或模板、`@` 资产、附件，同一种标签样式）→ 文本框 → 底栏。
- 底栏从左到右：「+」菜单 → 当前 Agent → 推理深度 → 确认方式 →（发送键提示）→ 发送 / 停止。窄的时候推理深度与确认方式只留图标，发送键提示隐藏（容器查询，不看窗口宽度）。
- 弹出的东西（`@` / `/` 选择、模板参数表单）同一时间只有一个，贴着输入框，按 `pickerPlacement` 放上方或下方并限高，内部滚动；点外面或 Esc 关闭，焦点回到文本框。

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
