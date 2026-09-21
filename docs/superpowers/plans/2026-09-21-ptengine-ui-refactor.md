# PT Design System 界面重构实施计划

> **执行方式：** 本会话内自执行。每个 Task 结束跑 `npm run check && npm test && npm run build`；视觉由用户在最后统一验收。

**Goal:** 把 Pi Studio 的全部界面换成 `@ptengine/design-components`，并按其设计规范与行为契约修正现有交互缺陷。

**Architecture:** 库与项目同源（都是 shadcn/ui + Radix + Tailwind），所以不重写结构。`src/components/ui/*` 改为对库的再导出，业务代码的 import 路径保持不变；随后按屏改造交互形态与文案。

**Tech Stack:** React 19 · Vite · Tailwind 4 · @ptengine/design-components 0.9.0

**Spec:** 设计稿 https://claude.ai/artifact/LnzLvyxavxQeJKJsMp6rbh（四块画板：会话 / 设计语言速查 / 连接与资源 / Agent 配置）

## Global Constraints

规范原文来自包内 `llms.txt`，以下为硬约束，每个 Task 都适用：

- **禁止硬编码色值**。灰阶一律 `#101C1F` 配透明度：强调 90% / 正文 70% / 次要 40% / 禁用 30%。
- **禁止给卡片与表单控件加阴影**。阴影只留给浮层（Dialog / Popover / DropdownMenu / Sheet / Tooltip）。
- **禁止替换式 hover**。hover 在原底色上叠中性 8%，press 10%；深色表面改叠白色 8%。
- **禁止用彩色表达选中态**。选中 = 中性 8% + 文字加重。
- **字号只能取自字阶**：12/16 · 13/20 · 14/20 · 16/24 · 18/28 · 20/32 · 24/36 · 28/40 · 32/48。注意 **xs = 13px 不是 12px**。
- **控件三档** 24 / 32 / 40；表单控件固定 32px。圆角：sm 6 / md 8 / 卡片弹窗 10 / 面板 12 / 外壳 16。
- **Button variant 词汇与 shadcn 不同**：官方 `outline` → 本库 `secondary`；官方 `secondary` → 本库 `tertiary`。另有 `brand` / `ghost-destructive` / `secondary-destructive`。
- **颜色不能单独承载含义**：状态必须「图标 + 文字 + 颜色」三重编码。
- **保留命名空间**：`ptx-` 类名前缀与 `--ptx-*` 变量是库私有，业务代码不得占用；唯一可覆盖的是 `--ptx-host-brand` / `--ptx-host-z-*` / `--ptx-host-sidebar-width*`。
- **只读 ≠ 禁用**：`disabled` 表达「有权用但条件不满足」，只读表达「你没这个权限」，两者必须可区分。
- 文案保持中文，不做 i18n。

---

## 文件结构

| 文件 | 职责 | 本次动作 |
|---|---|---|
| `package.json` | 依赖 | 加 `@ptengine/design-components` |
| `src/components/ui/*.tsx` | 基础组件 | 改为再导出库组件，删除本地 shadcn 实现 |
| `src/style.css` | 全局样式 | 删除被库接管的硬编码色值与阴影，只保留布局类 |
| `src/components/common.tsx` | 项目自有的 Field / Pick / Modal / Confirm 等 | 内部改用库组件，对外签名不变 |
| `src/components/Conversations.tsx` | 会话屏 | 输入区单主按钮、消息用 Message/Bubble、工具卡与审批卡重做 |
| `src/components/Resources.tsx` | 资源屏 | 行操作收成主操作 + DropdownMenu、状态三重编码、空态改写 |
| `src/components/Settings.tsx` | 设置屏 | 面板与表单换库组件 |
| `src/components/AgentEditor.tsx` | Agent 配置 | 顶部 Tab 改左侧纵向导航、右侧摘要卡 |
| `src/components/Dashboard.tsx` `Auth.tsx` `App.tsx` | 其余屏 | 换库组件 |
| `tests/design-lint.test.ts` | **新增** 设计规范门禁 | 自动检查 variant 词汇与硬编码色值 |

---

## Task 1：装包并打通

**Files:** `package.json`, `src/main.tsx`, `src/components/ui/button.tsx`

- [ ] **Step 1: 安装依赖**

```bash
npx --yes pnpm@11.25.0 add @ptengine/design-components
```

- [ ] **Step 2: 把 Button 换成库的再导出**

`src/components/ui/button.tsx` 整个文件替换为：

```tsx
export { Button, buttonVariants } from "@ptengine/design-components";
```

- [ ] **Step 3: 类型检查与构建**

Run: `npm run check && npm run build`
Expected: 通过。若报 `variant="outline"` 不存在，属预期，Task 3 处理；先把 Button 的 variant 报错记下不改。

- [ ] **Step 4: 确认样式自引生效**

库 0.9.0 装包即生效，不需要 import CSS、不需要配 Tailwind。在 `src/main.tsx` 确认**没有**手动引入库样式的语句；`src/style.css` 的引入保持不变。

- [ ] **Step 5: 提交**

```bash
git add package.json pnpm-lock.yaml src/components/ui/button.tsx
git commit -m "feat(ui): 接入 @ptengine/design-components"
```

## Task 2：ui 层整体再导出

**Files:** `src/components/ui/*.tsx`（18 个文件）

**Interfaces:**
- Produces: 业务代码的 `import { X } from "@/components/ui/x"` 全部指向库组件，import 路径不变。

- [ ] **Step 1: 逐个替换为再导出**

18 个文件按下表改写，每个文件只留一行 export。库未导出的名字不要再导出。

| 文件 | 内容 |
|---|---|
| `badge.tsx` | `export { Badge, badgeVariants } from "@ptengine/design-components";` |
| `checkbox.tsx` | `export { Checkbox } from "@ptengine/design-components";` |
| `dialog.tsx` | `export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@ptengine/design-components";` |
| `alert-dialog.tsx` | `export { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@ptengine/design-components";` |
| `empty.tsx` | `export { Empty } from "@ptengine/design-components";` |
| `input.tsx` | `export { Input } from "@ptengine/design-components";` |
| `select.tsx` | `export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@ptengine/design-components";` |
| `separator.tsx` | `export { Separator } from "@ptengine/design-components";` |
| `sheet.tsx` | `export { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@ptengine/design-components";` |
| `sidebar.tsx` | `export * from "@ptengine/design-components";` 仅当项目实际用到 Sidebar；否则删除文件与其 import |
| `skeleton.tsx` | `export { Skeleton } from "@ptengine/design-components";` |
| `sonner.tsx` | `export { Toaster } from "@ptengine/design-components";` |
| `switch.tsx` | `export { Switch } from "@ptengine/design-components";` |
| `table.tsx` | `export { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@ptengine/design-components";` |
| `tabs.tsx` | `export { Tabs, TabsContent, TabsList, TabsTrigger } from "@ptengine/design-components";` |
| `textarea.tsx` | `export { Textarea } from "@ptengine/design-components";` |
| `tooltip.tsx` | `export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@ptengine/design-components";` |

- [ ] **Step 2: 类型检查，逐个修正找不到的导出名**

Run: `npm run check`
对每个 `has no exported member 'X'`：打开 `node_modules/@ptengine/design-components/dist/index.d.ts` 搜索该名字，用库的实际名替换；库确实没有的（例如某个 shadcn 私有子组件），把业务代码改成用库提供的等价结构。

- [ ] **Step 3: 全量验证**

Run: `npm run check && npm test && npm run build`
Expected: `npm test` 43+ 项全绿（后端不受影响），check 与 build 通过。

- [ ] **Step 4: 提交**

```bash
git add src/components/ui
git commit -m "refactor(ui): 基础组件改为再导出设计系统"
```

## Task 3：variant 词汇迁移与规范门禁

**Files:** `tests/design-lint.test.ts`（新建）, `src/components/*.tsx`

**Interfaces:**
- Produces: `tests/design-lint.test.ts` 作为长期门禁，后续任何人写回 `variant="outline"` 或硬编码色值都会红。

- [ ] **Step 1: 先写门禁测试（此时应失败）**

新建 `tests/design-lint.test.ts`：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../src/", import.meta.url).pathname;
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}
const files = walk(SRC).map((p) => ({ p, s: readFileSync(p, "utf8") }));

test("不得使用本库没有的 shadcn 官方 variant 词汇", () => {
  // 本库把官方 outline 叫 secondary、官方 secondary 叫 tertiary。
  // 写 variant="outline" 不会报错，只会静默落回 default 样式。
  // 注意 secondary 在本库是合法词汇（= 官方 outline），不在禁止之列。
  const bad = files.filter((f) => f.s.includes('variant="outline"'));
  assert.deepEqual(
    bad.map((f) => f.p.replace(SRC, "")),
    [],
    "官方 outline 在本库叫 secondary",
  );
});

test("业务代码不得硬编码十六进制色值", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (f.p.endsWith("/components/ui/")) continue;
    for (const [i, line] of f.s.split("\n").entries()) {
      if (/#[0-9a-fA-F]{3,8}\b/.test(line))
        bad.push(`${f.p.replace(SRC, "")}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], "改用设计系统的语义类名");
});

test("业务代码不得占用库的私有命名空间", () => {
  const bad = files.filter(
    (f) => /--ptx-(?!host-)/.test(f.s) || /className="[^"]*\bptx-/.test(f.s),
  );
  assert.deepEqual(
    bad.map((f) => f.p.replace(SRC, "")),
    [],
    "--ptx-* 与 ptx- 前缀是库私有，只有 --ptx-host-* 可写",
  );
});
```

- [ ] **Step 2: 运行，确认失败**

Run: `npm test 2>&1 | grep -A3 "variant 词汇"`
Expected: FAIL，列出 24 处 `variant="outline"`。

- [ ] **Step 3: 批量替换 variant**

```bash
cd /Users/nathan/Downloads/pi-agent-studio-local
grep -rl 'variant="outline"' src/ | xargs sed -i '' 's/variant="outline"/variant="secondary"/g'
```

`variant="ghost"` 两边同名，不动。`variant="line"`（Tabs）保留，Task 8 处理。

- [ ] **Step 4: 清理业务代码里的硬编码色值**

侦察结果：业务代码只有 `src/components/Dashboard.tsx` 一处硬编码色值。把它改成继承自库组件的默认色（去掉该 style 声明，或换成库的 `Badge` / `Progress` 等自带配色的组件）。

**不接入库的 tailwind preset**：项目是 Tailwind 4 + `@tailwindcss/vite`（CSS-first 配置），库的 preset 是 v3 格式；且只有 1 处色值要处理，没有使用库语义类名的实际需求。

- [ ] **Step 5: 全绿**

Run: `npm run check && npm test && npm run build`

- [ ] **Step 6: 提交**

```bash
git add -A
git commit -m "refactor(ui): variant 词汇迁移，加设计规范门禁"
```

## Task 4：全局样式大幅删除

**Files:** `src/style.css`（当前 1803 行 / 202 处硬编码色值 / 6 处 box-shadow）

- [ ] **Step 1: 删除被库接管的部分**

这些样式绝大多数是当初手抄 shadcn 时带进来的组件观感，现在由库接管，应整体删除而非翻译成语义类名。

删除：全部颜色变量定义与色值声明、按钮/输入框/卡片/标签/弹窗的观感样式、所有 `box-shadow`、所有字号与圆角的自定义声明。
保留：纯布局类的 flex/grid/间距/尺寸声明（`.page` `.panel-body` `.resource-list` `.composer` `.message` 等的结构部分）。
例外：`.composer-menu` 由 Task 5 删除，此处不动 —— Task 5 之前它仍在使用。

- [ ] **Step 2: 确认没有阴影残留在卡片与控件上**

Run: `grep -n "box-shadow" src/style.css`
Expected: 只在浮层相关类上出现；卡片、按钮、输入框上一处都没有。

- [ ] **Step 3: 全绿并提交**

```bash
npm run check && npm run build
git add src/style.css && git commit -m "refactor(ui): 全局样式交给设计系统"
```

## Task 5：会话屏

**Files:** `src/components/Conversations.tsx`

对齐设计稿 Main 画板。

- [ ] **Step 1: 输入区换成单主按钮 + DropdownMenu**

当前已是「主按钮 + 自制箭头菜单」。把自制菜单换成库的 `DropdownMenu`，主按钮逻辑（空闲=发送 / 运行中有输入=插话 / 运行中无输入=停止）保持不变，删掉 `src/style.css` 里的 `.composer-menu` 自制样式。

- [ ] **Step 2: 消息流换成 Message 组件族**

用库的 `Message`（Group/Avatar/Content/Header/Footer）替换手写的头像 + 名字 + 时间结构；用 `MessageScroller` 替换手写的粘底滚动与 `bottom` ref。用户消息用 `Bubble`，Agent 回复保持无气泡的正文排版。

- [ ] **Step 3: 工具调用卡与审批卡**

工具卡用 `Collapsible`；审批卡保留现有的参数 JSON、理由输入、免审批勾选，容器换成 `Card`，按钮换库 Button（允许=`default`，拒绝=`secondary`）。审批卡头部的警告色必须配图标（三重编码）。

- [ ] **Step 4: 运行中状态**

用库的 `Spinner`（带 `label` prop 传中文）替换手写的 `Loader2 + spin`。禁止全屏遮罩 spinner。

- [ ] **Step 5: 验证提交**

```bash
npm run check && npm test && npm run build
git add src/components/Conversations.tsx src/style.css
git commit -m "refactor(ui): 会话屏改用设计系统"
```

## Task 6：资源屏

**Files:** `src/components/Resources.tsx`

对齐设计稿 Resources 画板。

- [ ] **Step 1: 行操作收敛**

每行只保留一个主操作按钮，其余（连接测试、选择工具、历史、编辑、删除）收进库的 `DropdownMenu`。主操作按当前状态决定：OAuth 待授权 → 「授权」(`default`)；连接失败 → 「重新测试」(`secondary`)；正常 → 「选择工具」(`secondary`)。删除项用 `ghost-destructive`。

- [ ] **Step 2: 状态三重编码**

每个状态 Badge 内联一个 lucide 图标：已授权 `Check`、待授权 `Clock`、连接失败 `X`、调用前确认 `AlertTriangle`。文字保留，颜色只作第三重。

- [ ] **Step 3: 错误文案**

连接失败的行下方补一行具体原因与下一步，例如「服务返回 401：Token 已过期。在连接设置里更新 Token 后重新测试。」禁止只写「操作失败」。

- [ ] **Step 4: 空态**

用库的 `Empty`，文案必须同时回答「为什么空」与「下一步做什么」，并区分三种：还没创建 / 筛选无结果 / 加载中。不放装饰插画。

- [ ] **Step 5: 验证提交**

```bash
npm run check && npm test && npm run build
git add src/components/Resources.tsx
git commit -m "refactor(ui): 资源屏行操作收敛与状态三重编码"
```

## Task 7：设置屏

**Files:** `src/components/Settings.tsx`

- [ ] **Step 1: 面板换 Card，表单换 Field**

`.panel` 换成库 `Card`；每个表单项用库 `Field` 包 `Label` + 控件 + 说明文字，替换项目自有的 `Field`（`common.tsx` 的保留给尚未迁移处）。

- [ ] **Step 2: API Key 明文一次性展示**

明文弹窗换库 `Dialog`，复制按钮成功后用 `toast` 反馈（2–3 秒自动消失，不用弹框打断）。

- [ ] **Step 3: 破坏性操作分两档**

吊销 API Key、删除 provider = 不可逆 → 保留 `AlertDialog` 二次确认，确认钮用 `destructive`，文案写明对象名称。归档类可逆操作改为直接执行 + 带撤销的 toast。

- [ ] **Step 4: 验证提交**

```bash
npm run check && npm test && npm run build
git add src/components/Settings.tsx
git commit -m "refactor(ui): 设置屏改用设计系统"
```

## Task 8：Agent 配置屏

**Files:** `src/components/AgentEditor.tsx`

对齐设计稿 AgentEditor 画板。

- [ ] **Step 1: 顶部 Tab 改左侧纵向导航**

七个分区（提示词 / Skills / 工具与 MCP / 子 Agent / 审批 / 记忆 / 运行设置）从 `Tabs` 改为左侧 196px 导航列表，选中态为中性 8% + 文字加重。`variant="line"` 随之移除。

- [ ] **Step 2: 右侧摘要卡**

新增 300px 右栏，展示配置摘要（Skills / 工具与 MCP / 免审批工具 / 子 Agent 数量、近 7 天运行次数与成本）。

- [ ] **Step 3: 权限三态**

viewer 角色当前是把按钮 `disabled`。改为：在右栏顶部显示一条说明「你是查看者 —— 可以查看全部配置，但不能修改。需要编辑请联系工作空间所有者。」表单控件用 `readOnly` 而非 `disabled`。

- [ ] **Step 4: 验证提交**

```bash
npm run check && npm test && npm run build
git add src/components/AgentEditor.tsx
git commit -m "refactor(ui): Agent 配置屏改左侧导航与权限三态"
```

## Task 9：其余屏与收尾

**Files:** `src/components/Dashboard.tsx`, `src/components/Auth.tsx`, `src/components/common.tsx`, `src/App.tsx`

- [ ] **Step 1: common.tsx 内部换库组件**

`Field` / `Pick` / `Modal` / `Confirm` / `Submit` / `Notice` / `PageTitle` 的对外签名不变，内部实现改用库的 `Field` / `Select` / `Dialog` / `AlertDialog` / `Button` / `Alert`。

- [ ] **Step 2: Dashboard 与 Auth**

统计卡换 `Card`；登录表单换 `Field` + `Input` + `Button`；错误提示换 `Alert`，文案写明原因与下一步。

- [ ] **Step 3: App.tsx 外壳**

左侧主导航选中态改中性 8%；`Toaster` 换库的。

- [ ] **Step 4: 全量验证**

```bash
npm run check && npm test && npm run build && npm run smoke
```

- [ ] **Step 5: 文档与提交**

更新 `README.md` 技术栈一节，注明界面基于 `@ptengine/design-components`。

```bash
git add -A
git commit -m "refactor(ui): 其余界面改用设计系统"
```

---

## 验收

- `npm run check` `npm test`（含新增的 design-lint 三项）`npm run build` `npm run smoke` 全通过
- 门禁保证：无 shadcn 官方 variant 词汇、无硬编码色值、未占用库私有命名空间
- 视觉与四块设计稿一致，由用户在浏览器统一验收
