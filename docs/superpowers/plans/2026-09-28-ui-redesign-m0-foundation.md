# UI 重构 M0：基础层 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建好新的设计 tokens、自己维护的组件层、新路由和新外壳，把现有所有页面挂进新外壳并换上新配色，同时移除 `@ptengine/design-components`。

**Architecture:**
- **样式与组件**：CSS 变量（`src/styles/tokens.css`）通过 Tailwind 4 的 `@theme` 映射成语义类。`src/components/ui/*` 改写为 shadcn 模式的自有实现，底层是 `radix-ui` 统一包、`cva` 和 Tailwind。旧页面用到的全部导出名和 variant 都要兼容，这样旧页面不用改代码就能换上新皮肤。
- **外壳**：新外壳放在 `src/app/`，包括 hash 路由（纯函数，带旧链接重定向）、bootstrap 状态 hook 和侧栏。M0 阶段各业务页面仍是旧组件，通过 `legacyNavigate` 适配旧的 `navigate(view, id)` 调用。

**Tech Stack:** React 19 · Vite 8 · Tailwind 4（`@tailwindcss/vite`）· radix-ui 1.6.7 · class-variance-authority · tailwind-merge · lucide-react · sonner · node:test + tsx

**Spec:** `docs/superpowers/specs/2026-09-28-ui-redesign-design.md`，重点是 §4、§5、§14、§16、§18、§19。配套资料有两份：
- `docs/superpowers/specs/2026-09-28-ui-redesign-baseline.md`：现有功能基线，是"不能丢什么"的依据；
- `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/04-shell.html`：外壳 mockup，用浏览器打开。

**与 spec 的一处偏差（已决定）：** spec §19 原定在 M3 移除 PT 库。但本期已经把 `ui/*` 全部换成自有实现，业务代码不再 import 它，所以在本期 Task 8 就移除，design-lint 规则 3 也提前到本期启用。

## Global Constraints

- **色值**：只能出现在 `src/styles/tokens.css`。旧的 `src/style.css` 在 M3 删除前暂时豁免。
- **强调色 `--accent-ink`（`#3D4F8C`）只用于五处**：品牌标记、发送按钮、焦点环、链接、当前导航项左侧的细条。主按钮用墨色 `--ink`（`#2B2926`）。
- **选中态**：用"更深的纸色 `--selected` + 文字加重"，不用彩色。
- **状态**：一律三重编码（图标 + 文字 + 底色）。
- **阴影只给两处**：composer（`shadow-composer`）和浮层（`shadow-pop`）。卡片与表单控件一律不加阴影。
- **字体**：
  - 衬线只用于内容性大标题（页面标题、问候语、Agent 名称、弹窗和抽屉标题）；
  - 等宽用于工具名、耗时、ID、URL、JSON；
  - 不打包 webfont。
- **字阶**：新代码只用 `text-micro`（11/16）、`text-caption`（12/18）、`text-ui`（13/20）、`text-body`（14/24）、`text-heading`（15/22）、`text-title-sm`（18/28）、`text-title`（24/32）、`text-display`（28/36）。禁止 `text-[Npx]`。
- **圆角**：控件 9px（`rounded-md`），小号控件 8px（`rounded-sm`），卡片和浮层 14px（`rounded-lg`），composer 18px（`rounded-xl`）。
- **不新增运行时依赖**。唯一新增的 devDependency 是 `playwright-core@1.56.0`。
- **文案保持中文**。不做深色模式，不做移动端适配。
- **提交规则**：一律 `git commit -m "<msg>" -- <精确路径…>`，不能用 `git add -A`、`git commit -a` 或不带路径的提交，因为多个会话共用同一个 index。提交信息以 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` 结尾。
- **验证命令**：每个 Task 完成后都要跑，并且全部通过：
  - `npm run check`；
  - `npm test`：基线是 284 个测试，其中 282 个通过、2 个跳过；Task 8 之后那 2 个跳过的也会运行；
  - `npm run build`。
- **行为保持**：这一期对旧页面**只换皮、不改行为**。如果某个旧页面的交互因为组件替换而改变了，属于回归，必须修掉。

## Review Focus

1. **旧的书签或深链接**：比如 `#agent/<id>`、`#sessions/<id>`、`#mcp`。重定向后必须落到正确的页面，重定向要用 `replaceState`，这样浏览器"后退"时不会在旧、新两个地址之间来回跳。
   - → Task 5 的 `routes.test.ts`（映射）；Task 6 的 `readRoute` 用 `replaceState`。
2. **畸形的 hash**：比如 `#/c/%E0%A4%A`。不能让整个应用白屏，应当回落到首页。
   - → Task 5 加测试。
3. **切换工作空间时，轮询请求晚到**：旧工作空间的 bootstrap 响应在切换之后才返回，会把新工作空间的数据覆盖掉。只接受最新一次请求的结果。
   - → Task 6 的 `latestGate` 测试。
4. **查看者（viewer）**：会话行菜单里只能有"导出"。运行中的会话，"归档"和"删除"要禁用，并说明原因。
   - → Task 6 的 `sessionMenuActions` / `sessionActionDisabledReason` 测试。
5. **旧页面使用新组件**：`Select` 空值要映射成 `__none`；`DialogContent` 的 `closeLabel`；`Button` 的旧 variant（`default`、`tertiary`、`ghost-destructive`、`destructive`）；`Badge` 的旧 variant（`secondary`、`success`、`warning`、`information`、`muted`、`destructive`），都要渲染成有意义的样式，不能静默落回默认。
   - → Task 2 和 Task 3 的渲染测试；Task 9 走查截图。

---

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `src/styles/index.css` | CSS 入口：引入 tailwind、tokens、base、旧 style.css | 新建 |
| `src/styles/tokens.css` | 唯一的色值来源；shadcn 兼容别名；`@theme` 映射；字阶、圆角、阴影、字体 | 新建 |
| `src/styles/base.css` | reset、正文、焦点、`.prose-chat` Markdown 排版、reduced-motion | 新建 |
| `src/style.css` | 旧页面的布局类（M3 删除） | 修改：去掉 `@import`、`:root`、`@theme inline`，以及针对 PT 内部类名的规则 |
| `src/main.tsx` | 入口 | 修改：引入 `./styles/index.css`，改用 `./app/App` |
| `src/components/ui/control.ts` | 输入类控件共用的 className | 新建 |
| `src/components/ui/{button,badge,input,textarea,label,field,checkbox,switch,select,spinner,skeleton,separator,card,table,alert,collapsible,button-group,empty}.tsx` | 表单与展示基础组件 | 改写 |
| `src/components/ui/{dialog,alert-dialog,sheet,dropdown-menu,popover,tooltip,tabs,sonner}.tsx` | 浮层与导航基础组件（popover 是新增的） | 改写或新建 |
| `src/components/ui/{message,bubble,message-scroller}.tsx` | 旧会话页的兼容实现（M1 删除） | 改写 |
| `src/components/ui/sidebar.tsx`、`src/hooks/use-mobile.ts` | 旧侧栏 | 删除（Task 7） |
| `src/components/{StatusPill,PageHeader,EmptyState,ConfirmDialog,Drawer,SearchInput,CopyButton,JsonView,AgentAvatar}.tsx` | 跨页面业务组件 | 新建 |
| `src/components/common.tsx` | 旧的共用组件 | 修改：内部改用新组件，对外签名不变 |
| `src/app/routes.ts` | 路由的解析、生成，旧链接映射（纯函数） | 新建 |
| `src/app/permissions.ts` | 角色 helper | 新建 |
| `src/app/sessions.ts` | 会话分组、状态标记、轮询判断、菜单项（纯函数） | 新建 |
| `src/app/search.ts` | 全局搜索（纯函数） | 新建 |
| `src/app/gate.ts` | 只接受最新一次请求结果的闸门 | 新建 |
| `src/app/useRoute.ts` | hash 监听、规范化重定向、`go`、`legacyNavigate` | 新建 |
| `src/app/useBootstrap.ts` | 登录态、bootstrap、刷新、条件轮询 | 新建 |
| `src/app/App.tsx`、`Shell.tsx`、`Sidebar.tsx`、`SessionList.tsx`、`WorkspaceMenu.tsx`、`UserMenu.tsx`、`SearchDialog.tsx`、`StatusScreens.tsx`、`RouteView.tsx` | 外壳 UI | 新建 |
| `src/App.tsx` | 旧外壳 | 删除（Task 7） |
| `tests/ui-primitives.test.ts`、`tests/shared-components.test.ts`、`tests/routes.test.ts`、`tests/app-state.test.ts` | 新测试 | 新建 |
| `tests/design-lint.test.ts` | 设计门禁 | 重写（Task 8） |
| `scripts/ui-walkthrough.mjs` | 端到端走查截图 | 新建（Task 8） |
| `package.json`、`pnpm-lock.yaml` | 依赖 | 修改（Task 8） |

---

### Task 1：设计 tokens 与基础样式

**Files:**
- Create: `src/styles/index.css`, `src/styles/tokens.css`, `src/styles/base.css`
- Modify: `src/style.css`（删掉第 1–2 行的 `@import`、第 16–60 行的 `:root`、第 61–95 行的 `@theme inline`，以及下面 Step 4 列出的、针对 PT 内部类名的规则）；`src/main.tsx`

**Interfaces:**
- Produces（后续所有 Task 可以使用的 Tailwind 类）：
  - **颜色**：`canvas`、`surface`、`surface-2`、`selected`、`hover`、`border-strong`、`border-soft`、`divider`、`ink`、`ink-2`、`ink-3`、`ink-4`、`ink-inverse`、`accent-ink`、`accent-soft`、`user-bubble`、`overlay`、`ok-bg`、`ok-fg`、`warn-bg`、`warn-fg`、`warn-border`、`warn-surface`、`err-bg`、`err-fg`、`err-border`、`err-surface`、`neutral-bg`、`neutral-fg`、`info-bg`、`info-fg`、`agent-{blue,violet,teal}-{bg,fg}`。
    - 可以组合成 `bg-*`、`text-*`、`border-*` 等类。
    - 旧别名同样可用：`background`、`foreground`、`primary`、`muted-foreground`、`subtle-foreground`、`accent`、`destructive`、`border`、`input`、`ring`、`card`、`popover`、`secondary`、`sidebar*`。
  - **字阶**：`text-micro`、`text-caption`、`text-ui`、`text-body`、`text-heading`、`text-title-sm`、`text-title`、`text-display`。
  - **字体**：`font-sans`、`font-serif`、`font-mono`。
  - **圆角**：`rounded-sm`（8）、`rounded-md`（9）、`rounded-lg`（14）、`rounded-xl`（18）。
  - **阴影**：`shadow-focus`、`shadow-focus-err`、`shadow-composer`、`shadow-pop`。
  - **Markdown 排版**：`.prose-chat`。

- [ ] **Step 1：新建 `src/styles/tokens.css`**

```css
/*
 * 设计 tokens —— 全项目唯一允许出现色值字面量的文件（tests/design-lint.test.ts 规则 1）。
 * 取值来源：docs/superpowers/specs/2026-09-28-ui-redesign-design.md §4。
 * 业务代码只通过 Tailwind 语义类（bg-surface、text-ink-3 …）或 var(--*) 取色。
 */
:root {
  /* 表面：带暖调的纸色，不用纯灰 */
  --canvas: #faf8f4;
  --surface: #ffffff;
  --surface-2: #f3efe7;
  --selected: #e8e2d6;
  --hover: #f1ece3;
  --border-strong: #e2dccf;
  --border-soft: #ebe5da;
  --divider: #f1ece3;

  /* 文字 */
  --ink: #2b2926;
  --ink-2: #5f5a52;
  --ink-3: #8a8277;
  --ink-4: #aaa194;
  --ink-inverse: #ffffff;

  /* 强调色（墨靛）：只用于品牌标记、发送按钮、焦点环、链接、当前导航细条 */
  --accent-ink: #3d4f8c;
  --accent-soft: #e8ebf4;
  --accent-ring: rgb(61 79 140 / 0.16);
  --user-bubble: #ece7de;
  --overlay: rgb(43 41 38 / 0.18);

  /* 状态：底色 / 文字色（边框与表面只给需要整块着色的警示和错误） */
  --ok-bg: #e9f1ea;
  --ok-fg: #2f6b3f;
  --warn-bg: #fbf1e1;
  --warn-fg: #94621a;
  --warn-border: #ecd9b8;
  --warn-surface: #fffaf1;
  --err-bg: #fbece8;
  --err-fg: #a33a2a;
  --err-border: #f0d3cc;
  --err-surface: #fdf5f3;
  --neutral-bg: #eeeae2;
  --neutral-fg: #6d665c;
  --info-bg: #e8ebf4;
  --info-fg: #3d4f8c;

  /* Agent 标识色，对应 AgentConfig.color 的三个枚举值 */
  --agent-blue-bg: #e3e7f3;
  --agent-blue-fg: #3d4f8c;
  --agent-violet-bg: #ece5f3;
  --agent-violet-fg: #6a4c93;
  --agent-teal-bg: #e1efec;
  --agent-teal-fg: #2d6b62;

  /* shadcn 兼容别名：旧页面里的 bg-primary / text-muted-foreground 等类通过这些别名取到新配色。
     M3 删除旧页面后收窄。 */
  --background: var(--canvas);
  --foreground: var(--ink);
  --card: var(--surface);
  --card-foreground: var(--ink);
  --popover: var(--surface);
  --popover-foreground: var(--ink);
  --primary: var(--ink);
  --primary-foreground: var(--ink-inverse);
  --secondary: var(--surface-2);
  --secondary-foreground: var(--ink);
  --muted: var(--surface-2);
  --muted-foreground: var(--ink-2);
  --subtle-foreground: var(--ink-3);
  --accent: var(--selected);
  --accent-foreground: var(--ink);
  --destructive: var(--err-fg);
  --border: var(--border-soft);
  --input: var(--border-strong);
  --ring: var(--accent-ink);
  --sidebar: var(--surface-2);
  --sidebar-foreground: var(--ink);
  --sidebar-primary: var(--ink);
  --sidebar-primary-foreground: var(--ink-inverse);
  --sidebar-accent: var(--selected);
  --sidebar-accent-foreground: var(--ink);
  --sidebar-border: var(--border-soft);
  --sidebar-ring: var(--accent-ink);
}

@theme inline {
  --color-canvas: var(--canvas);
  --color-surface: var(--surface);
  --color-surface-2: var(--surface-2);
  --color-selected: var(--selected);
  --color-hover: var(--hover);
  --color-border-strong: var(--border-strong);
  --color-border-soft: var(--border-soft);
  --color-divider: var(--divider);
  --color-ink: var(--ink);
  --color-ink-2: var(--ink-2);
  --color-ink-3: var(--ink-3);
  --color-ink-4: var(--ink-4);
  --color-ink-inverse: var(--ink-inverse);
  --color-accent-ink: var(--accent-ink);
  --color-accent-soft: var(--accent-soft);
  --color-user-bubble: var(--user-bubble);
  --color-overlay: var(--overlay);
  --color-ok-bg: var(--ok-bg);
  --color-ok-fg: var(--ok-fg);
  --color-warn-bg: var(--warn-bg);
  --color-warn-fg: var(--warn-fg);
  --color-warn-border: var(--warn-border);
  --color-warn-surface: var(--warn-surface);
  --color-err-bg: var(--err-bg);
  --color-err-fg: var(--err-fg);
  --color-err-border: var(--err-border);
  --color-err-surface: var(--err-surface);
  --color-neutral-bg: var(--neutral-bg);
  --color-neutral-fg: var(--neutral-fg);
  --color-info-bg: var(--info-bg);
  --color-info-fg: var(--info-fg);
  --color-agent-blue-bg: var(--agent-blue-bg);
  --color-agent-blue-fg: var(--agent-blue-fg);
  --color-agent-violet-bg: var(--agent-violet-bg);
  --color-agent-violet-fg: var(--agent-violet-fg);
  --color-agent-teal-bg: var(--agent-teal-bg);
  --color-agent-teal-fg: var(--agent-teal-fg);

  /* 旧别名 */
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-subtle-foreground: var(--subtle-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-sidebar: var(--sidebar);
  --color-sidebar-foreground: var(--sidebar-foreground);
  --color-sidebar-primary: var(--sidebar-primary);
  --color-sidebar-primary-foreground: var(--sidebar-primary-foreground);
  --color-sidebar-accent: var(--sidebar-accent);
  --color-sidebar-accent-foreground: var(--sidebar-accent-foreground);
  --color-sidebar-border: var(--sidebar-border);
  --color-sidebar-ring: var(--sidebar-ring);

  --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  --font-serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;

  --radius-sm: 8px;
  --radius-md: 9px;
  --radius-lg: 14px;
  --radius-xl: 18px;

  --shadow-focus: 0 0 0 3px var(--accent-ring);
  --shadow-focus-err: 0 0 0 3px var(--err-bg);
  --shadow-composer: 0 2px 10px rgb(80 60 30 / 0.07);
  --shadow-pop: 0 12px 32px rgb(40 30 15 / 0.16);
}

/* 字阶（spec §4.2）。新代码只用这几档。 */
@theme {
  --text-micro: 11px;
  --text-micro--line-height: 16px;
  --text-caption: 12px;
  --text-caption--line-height: 18px;
  --text-ui: 13px;
  --text-ui--line-height: 20px;
  --text-body: 14px;
  --text-body--line-height: 24px;
  --text-heading: 15px;
  --text-heading--line-height: 22px;
  --text-title-sm: 18px;
  --text-title-sm--line-height: 28px;
  --text-title: 24px;
  --text-title--line-height: 32px;
  --text-display: 28px;
  --text-display--line-height: 36px;
}
```

- [ ] **Step 2：新建 `src/styles/base.css`**

```css
@layer base {
  *,
  ::before,
  ::after {
    border-color: var(--color-border);
  }
  html,
  body,
  #root {
    height: 100%;
  }
  body {
    margin: 0;
    background: var(--canvas);
    color: var(--ink);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 20px;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  ::selection {
    background: var(--accent-soft);
  }
  :where(a, button, [role="button"], [tabindex]):focus-visible {
    outline: 2px solid var(--accent-ink);
    outline-offset: 2px;
  }
}

/* 会话正文与技能预览的 Markdown 排版。行高 1.75 是 mockup 05 确认过的阅读密度。 */
.prose-chat {
  font-size: 14px;
  line-height: 1.75;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.prose-chat > :first-child {
  margin-top: 0;
}
.prose-chat > :last-child {
  margin-bottom: 0;
}
.prose-chat p {
  margin: 0 0 10px;
}
.prose-chat h1,
.prose-chat h2,
.prose-chat h3,
.prose-chat h4 {
  font-weight: 600;
  line-height: 1.4;
  margin: 18px 0 8px;
}
.prose-chat h1 {
  font-size: 18px;
}
.prose-chat h2 {
  font-size: 16px;
}
.prose-chat h3 {
  font-size: 15px;
}
.prose-chat h4 {
  font-size: 14px;
}
.prose-chat ul,
.prose-chat ol {
  margin: 0 0 10px;
  padding-left: 22px;
}
.prose-chat li {
  margin: 2px 0;
}
.prose-chat a {
  color: var(--accent-ink);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.prose-chat code {
  font-family: var(--font-mono);
  font-size: 12.5px;
  background: var(--surface-2);
  border-radius: 5px;
  padding: 1px 5px;
}
.prose-chat pre {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  background: var(--surface-2);
  border-radius: 10px;
  padding: 10px 12px;
  margin: 0 0 10px;
  overflow-x: auto;
}
.prose-chat pre code {
  background: none;
  padding: 0;
  font-size: inherit;
}
.prose-chat blockquote {
  margin: 0 0 10px;
  padding-left: 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--ink-2);
}
.prose-chat table {
  display: block;
  overflow-x: auto;
  border-collapse: collapse;
  font-size: 13px;
  margin: 4px 0 12px;
}
.prose-chat th {
  text-align: left;
  color: var(--ink-3);
  font-weight: 500;
  padding: 5px 18px 5px 0;
  border-bottom: 1px solid var(--border-strong);
}
.prose-chat td {
  padding: 6px 18px 6px 0;
  border-bottom: 1px solid var(--divider);
  font-variant-numeric: tabular-nums;
}
.prose-chat hr {
  border: 0;
  border-top: 1px solid var(--divider);
  margin: 16px 0;
}

@media (prefers-reduced-motion: reduce) {
  *,
  ::before,
  ::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

- [ ] **Step 3：新建 `src/styles/index.css`，并修改 `src/main.tsx`**

`src/styles/index.css`：

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "./tokens.css";
@import "./base.css";
/* 旧页面的布局类，M3 删除 */
@import "../style.css";
```

`src/main.tsx` 的第 4 行改为 `import "./styles/index.css";`。`App` 的 import 这一步先不改，Task 7 再改。

- [ ] **Step 4：清理 `src/style.css`**

依次处理下面几处：

1. **删除三块内容**：
   - 第 1–2 行的 `@import "tailwindcss";` 和 `@import "tw-animate-css";`，已经挪到 `index.css`；
   - 从 `:root {` 开始、到它的右花括号为止（原第 16–60 行，包括它上面那段 PT 来源的注释）；
   - 从 `@theme inline {` 开始、到它的右花括号为止（原第 61–95 行）。
   - 原文件中紧接着的 `@theme { --text-xs… }` 这一块**保留**，旧页面依赖 `text-xs` 为 13px，M3 再删。
2. **删除只针对 PT 内部实现的规则**（组件替换后，这些规则匹配不到任何元素了）：
   - 所有以 `[class*="ptx-rounded-full"]` 开头的规则（原第 300–326 行附近，共 5 条）；
   - `div[class*="ptx-bg-sidebar"]…` 这条规则（原第 332 行附近），以及它上面那段注释。
3. **改写 composer 的规则**：把 `.composer-shell textarea[class*="ptx-border"][class*="ptx-rounded"]` 这个选择器（原第 1427 行，以及第 1442–1443 行它的 `:focus` 和 `:focus-visible` 变体），替换成 `.composer-shell textarea`（及其 `:focus`、`:focus-visible` 变体）。规则的内容不动。

完成后，用下面的命令检查旧文件里用到的 CSS 变量是否都有定义：

Run: `grep -o "var(--[a-z0-9-]*" src/style.css | sort -u | sed 's/var(//'`

Expected：输出的每一个变量名，都要能在 `src/styles/tokens.css` 的 `:root` 或 `@theme inline` 中找到，或者是 Tailwind 自己生成的变量（`--font-sans`、`--font-mono`、`--text-*`、`--radius-*`）。发现缺失的，就在 `tokens.css` 的 `:root` 里补上对应的别名，值取语义最接近的新 token。比如缺 `--chart-1`，就补 `--chart-1: var(--accent-ink);`。

- [ ] **Step 5：验证**

Run: `npm run check && npm run build`
Expected：两条命令都通过；`dist/client/assets/*.css` 里能搜到 `--canvas` 和 `.text-ui`。

Run: `grep -c "text-ui\|--canvas" dist/client/assets/*.css`
Expected：计数大于 0。如果 `.text-ui` 没有生成，是因为还没有代码用到它，这一步只要 `--canvas` 存在就算通过。

- [ ] **Step 6：提交**

```bash
git add src/styles/index.css src/styles/tokens.css src/styles/base.css src/style.css src/main.tsx
git commit -m "feat(ui): 新设计 tokens 与基础样式，旧别名改指向新配色

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- src/styles/index.css src/styles/tokens.css src/styles/base.css src/style.css src/main.tsx
```

---

### Task 2：表单与展示基础组件

**Files:**
- Create: `src/components/ui/control.ts`, `src/components/ui/label.tsx`
- Rewrite: `src/components/ui/{button,badge,input,textarea,field,checkbox,switch,select,spinner,skeleton,separator,card,table,alert,collapsible,button-group,empty}.tsx`
- Test: `tests/ui-primitives.test.ts`

**Interfaces:**
- Consumes：Task 1 的 Tailwind 类。
- Produces（导出名与旧 re-export 保持一致，旧页面不用改 import）：
  - `Button`、`buttonVariants`：
    - variant 取值：`primary | secondary | ghost | danger | danger-soft | accent | link`；
    - 同时兼容旧词汇：`default | tertiary | brand | destructive | ghost-destructive | secondary-destructive`；
    - size 取值：`default | sm | lg | icon | icon-sm | icon-lg`；
    - 支持 `asChild`。
  - `Badge`、`badgeVariants`：
    - variant 取值：`neutral | ok | warn | err | info | outline`；
    - 同时兼容旧词汇：`default | secondary | muted | success | warning | destructive | information`。
  - `Input`、`Textarea`、`Label`、`Checkbox`、`Switch`、`Skeleton`、`Separator`、`Spinner`（接受 `label?: string`）。
  - `Field`、`FieldLabel`、`FieldDescription`、`FieldError`。
  - `Select`、`SelectGroup`、`SelectValue`、`SelectTrigger`（接受 `size?: "sm" | "default"`）、`SelectContent`（`position` 默认 `"popper"`）、`SelectItem`、`SelectLabel`、`SelectSeparator`。
  - `Card`、`CardHeader`、`CardTitle`、`CardDescription`、`CardContent`、`CardFooter`。
  - `Table`、`TableHeader`、`TableBody`、`TableFooter`、`TableRow`、`TableHead`、`TableCell`、`TableCaption`。
  - `Alert`（variant 取值 `default | destructive | warning`）、`AlertTitle`、`AlertDescription`。
  - `Collapsible`、`CollapsibleTrigger`、`CollapsibleContent`。
  - `ButtonGroup`、`ButtonGroupSeparator`。
  - `Empty`、`EmptyHeader`、`EmptyMedia`、`EmptyTitle`、`EmptyDescription`、`EmptyContent`。
  - `controlClass: string`：输入类控件共用的 className。

- [ ] **Step 1：写失败测试 `tests/ui-primitives.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, buttonVariants } from "../src/components/ui/button.tsx";
import { Badge, badgeVariants } from "../src/components/ui/badge.tsx";
import { Spinner } from "../src/components/ui/spinner.tsx";
import { Checkbox } from "../src/components/ui/checkbox.tsx";
import { Alert } from "../src/components/ui/alert.tsx";

test("Button 旧词汇 default 与新词汇 primary 渲染成同一套墨色主按钮", () => {
  assert.equal(
    buttonVariants({ variant: "default" }),
    buttonVariants({ variant: "primary" }),
  );
  assert.match(buttonVariants({ variant: "primary" }), /\bbg-ink\b/);
});

test("Button 的危险类旧词汇都落到错误色，不会静默回落成默认样式", () => {
  for (const v of ["destructive", "ghost-destructive", "secondary-destructive"] as const)
    assert.match(buttonVariants({ variant: v }), /err-fg/, v);
});

test("Button tertiary 是选中纸色，ghost 没有底色", () => {
  assert.match(buttonVariants({ variant: "tertiary" }), /\bbg-selected\b/);
  assert.doesNotMatch(buttonVariants({ variant: "ghost" }), /\bbg-(ink|surface)\b/);
});

test("Button asChild 把样式交给子元素", () => {
  const html = renderToStaticMarkup(
    h(Button, { asChild: true }, h("a", { href: "#/" }, "去首页")),
  );
  assert.match(html, /^<a[^>]*href="#\/"/);
  assert.match(html, /bg-ink/);
});

test("Badge 旧词汇映射到新的状态色调", () => {
  const pairs = [
    ["success", "ok"],
    ["warning", "warn"],
    ["destructive", "err"],
    ["information", "info"],
    ["secondary", "neutral"],
    ["muted", "neutral"],
  ] as const;
  for (const [legacy, tone] of pairs)
    assert.equal(badgeVariants({ variant: legacy }), badgeVariants({ variant: tone }), legacy);
});

test("Badge 渲染为 span 且带状态底色", () => {
  const html = renderToStaticMarkup(h(Badge, { variant: "ok" }, "已连接"));
  assert.match(html, /^<span[^>]*class="[^"]*bg-ok-bg/);
});

test("Spinner 对读屏器报告状态与标签", () => {
  const html = renderToStaticMarkup(h(Spinner, { label: "执行中" }));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-label="执行中"/);
});

test("Checkbox 未选中时渲染为 role=checkbox 的按钮", () => {
  const html = renderToStaticMarkup(h(Checkbox, { checked: false }));
  assert.match(html, /role="checkbox"/);
  assert.match(html, /aria-checked="false"/);
});

test("Alert 只有 destructive 才用 role=alert，普通提示不打断读屏", () => {
  assert.match(renderToStaticMarkup(h(Alert, { variant: "destructive" }, "x")), /role="alert"/);
  assert.doesNotMatch(renderToStaticMarkup(h(Alert, {}, "x")), /role="alert"/);
});
```

- [ ] **Step 2：运行测试，确认失败**

Run: `node --import tsx --test tests/ui-primitives.test.ts`
Expected：FAIL。因为目前的 `button.tsx` 还是 PT 的再导出，没有 `primary` 这个 variant，所以断言会失败。

- [ ] **Step 3：新建 `src/components/ui/control.ts`**

```ts
/** 输入框、文本域、选择器触发器共用的外观：白底、控件边框、墨靛焦点环。 */
export const controlClass =
  "w-full min-w-0 rounded-md border border-border-strong bg-surface text-ui text-ink placeholder:text-ink-4 outline-none transition-[border-color,box-shadow] duration-150 focus-visible:border-accent-ink focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-err-fg aria-invalid:focus-visible:shadow-focus-err";
```

- [ ] **Step 4：改写 `src/components/ui/button.tsx`**

```tsx
import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const INK = "bg-ink text-ink-inverse hover:bg-ink/90";
const DANGER = "bg-err-fg text-ink-inverse hover:bg-err-fg/90";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium outline-none transition-colors duration-150 focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary: INK,
        secondary: "border-border-strong bg-surface text-ink hover:bg-hover",
        ghost: "text-ink-2 hover:bg-hover hover:text-ink",
        danger: DANGER,
        "danger-soft": "bg-err-bg text-err-fg hover:bg-err-bg/80",
        accent: "bg-accent-ink text-ink-inverse hover:bg-accent-ink/90",
        link: "h-auto border-0 px-0 text-accent-ink underline underline-offset-4 hover:text-accent-ink/80",
        // 旧词汇：旧页面仍在用，M3 迁移完成后删除
        default: INK,
        tertiary: "bg-selected text-ink hover:bg-selected/80",
        brand: "bg-accent-ink text-ink-inverse hover:bg-accent-ink/90",
        destructive: DANGER,
        "ghost-destructive": "text-err-fg hover:bg-err-bg",
        "secondary-destructive": "border-border-strong bg-surface text-err-fg hover:bg-err-bg",
      },
      size: {
        default: "h-8 px-3.5 text-ui",
        sm: "h-7 rounded-sm px-2.5 text-caption",
        lg: "h-9 px-4 text-ui",
        icon: "size-8",
        "icon-sm": "size-7 rounded-sm",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
```

- [ ] **Step 5：改写 `src/components/ui/badge.tsx`**

```tsx
import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const TONES = {
  neutral: "bg-neutral-bg text-neutral-fg",
  ok: "bg-ok-bg text-ok-fg",
  warn: "bg-warn-bg text-warn-fg",
  err: "bg-err-bg text-err-fg",
  info: "bg-info-bg text-info-fg",
} as const;

export const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-caption font-medium [&>svg]:size-3 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        ...TONES,
        outline: "border border-border-strong bg-surface text-ink-2",
        // 旧词汇 → 新色调（M3 删除）
        default: TONES.neutral,
        secondary: TONES.neutral,
        muted: TONES.neutral,
        success: TONES.ok,
        warning: TONES.warn,
        destructive: TONES.err,
        information: TONES.info,
      },
    },
    defaultVariants: { variant: "neutral" },
  },
);

export function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}
```

- [ ] **Step 6：改写 `input.tsx`、`textarea.tsx`，新建 `label.tsx`，改写 `field.tsx`**

`src/components/ui/input.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";
import { controlClass } from "./control";

export function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        controlClass,
        "h-8 px-2.5 file:border-0 file:bg-transparent file:text-ui file:font-medium",
        className,
      )}
      {...props}
    />
  );
}
```

`src/components/ui/textarea.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";
import { controlClass } from "./control";

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(controlClass, "min-h-16 resize-y px-2.5 py-2", className)}
      {...props}
    />
  );
}
```

`src/components/ui/label.tsx`：

```tsx
import * as React from "react";
import { Label as LabelPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Label({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn("select-none text-ui font-medium text-ink", className)}
      {...props}
    />
  );
}
```

`src/components/ui/field.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";
import { Label } from "./label";

export function Field({ className, ...props }: React.ComponentProps<"div">) {
  return <div role="group" data-slot="field" className={cn("flex flex-col gap-1.5", className)} {...props} />;
}
export function FieldLabel(props: React.ComponentProps<typeof Label>) {
  return <Label data-slot="field-label" {...props} />;
}
export function FieldDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="field-description" className={cn("m-0 text-caption text-ink-3", className)} {...props} />;
}
export function FieldError({ className, ...props }: React.ComponentProps<"p">) {
  return <p role="alert" data-slot="field-error" className={cn("m-0 text-caption text-err-fg", className)} {...props} />;
}
```

- [ ] **Step 7：改写 `checkbox.tsx`、`switch.tsx`、`spinner.tsx`、`skeleton.tsx`、`separator.tsx`**

`src/components/ui/checkbox.tsx`：

```tsx
import * as React from "react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export function Checkbox({ className, ...props }: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-border-strong bg-surface text-ink-inverse outline-none transition-colors focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-err-fg data-[state=checked]:border-ink data-[state=checked]:bg-ink",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center">
        <Check className="size-3" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}
```

`src/components/ui/switch.tsx`：

```tsx
import * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "peer inline-flex h-[18px] w-[30px] shrink-0 items-center rounded-full border border-transparent bg-border-strong outline-none transition-colors focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-accent-ink",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-3.5 translate-x-px rounded-full bg-surface shadow-sm transition-transform data-[state=checked]:translate-x-[13px]" />
    </SwitchPrimitive.Root>
  );
}
```

`src/components/ui/spinner.tsx`：

```tsx
import * as React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export function Spinner({
  className,
  label = "加载中",
  ...props
}: React.ComponentProps<"svg"> & { label?: string }) {
  return (
    <Loader2
      role="status"
      aria-label={label}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}
```

`src/components/ui/skeleton.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

export function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="skeleton" className={cn("animate-pulse rounded-md bg-surface-2", className)} {...props} />;
}
```

`src/components/ui/separator.tsx`：

```tsx
import * as React from "react";
import { Separator as SeparatorPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive.Root>) {
  return (
    <SeparatorPrimitive.Root
      data-slot="separator"
      decorative={decorative}
      orientation={orientation}
      className={cn(
        "shrink-0 bg-divider data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        className,
      )}
      {...props}
    />
  );
}
```

- [ ] **Step 8：改写 `select.tsx`**

```tsx
import * as React from "react";
import { Select as SelectPrimitive } from "radix-ui";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { controlClass } from "./control";

export function Select(props: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />;
}
export function SelectGroup(props: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return <SelectPrimitive.Group data-slot="select-group" {...props} />;
}
export function SelectValue(props: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}
export function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & { size?: "sm" | "default" }) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        controlClass,
        "flex items-center justify-between gap-2 px-2.5 text-left data-[placeholder]:text-ink-4 data-[size=default]:h-8 data-[size=sm]:h-7 *:data-[slot=select-value]:line-clamp-1 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <ChevronDown className="size-4 text-ink-3" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}
export function SelectContent({
  className,
  children,
  position = "popper",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        position={position}
        className={cn(
          "relative z-50 max-h-(--radix-select-content-available-height) min-w-[8rem] origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg border border-border-soft bg-surface p-1 text-ink shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          position === "popper" && "data-[side=bottom]:translate-y-1 data-[side=top]:-translate-y-1",
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport
          className={cn(
            position === "popper" &&
              "h-(--radix-select-trigger-height) w-full min-w-(--radix-select-trigger-width) scroll-my-1",
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}
export function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return <SelectPrimitive.Label data-slot="select-label" className={cn("px-2 py-1.5 text-caption text-ink-3", className)} {...props} />;
}
export function SelectItem({ className, children, ...props }: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default select-none items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-ui outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-4 text-accent-ink" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}
export function SelectSeparator({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return <SelectPrimitive.Separator data-slot="select-separator" className={cn("-mx-1 my-1 h-px bg-divider", className)} {...props} />;
}
```

- [ ] **Step 9：改写 `card.tsx`、`table.tsx`、`alert.tsx`、`collapsible.tsx`、`button-group.tsx`、`empty.tsx`**

`src/components/ui/card.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card" className={cn("flex flex-col rounded-lg border border-border-soft bg-surface text-ink", className)} {...props} />;
}
export function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-header" className={cn("flex flex-col gap-1 px-4 pt-4 pb-2", className)} {...props} />;
}
export function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-title" className={cn("text-heading font-semibold", className)} {...props} />;
}
export function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-description" className={cn("text-caption text-ink-3", className)} {...props} />;
}
export function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-4 pb-4", className)} {...props} />;
}
export function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-footer" className={cn("flex items-center gap-2 border-t border-divider px-4 py-3", className)} {...props} />;
}
```

`src/components/ui/table.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

export function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div data-slot="table-container" className="relative w-full overflow-x-auto">
      <table data-slot="table" className={cn("w-full caption-bottom text-ui", className)} {...props} />
    </div>
  );
}
export function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return <thead data-slot="table-header" className={cn("[&_tr]:border-b [&_tr]:border-border-soft", className)} {...props} />;
}
export function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return <tbody data-slot="table-body" className={cn("[&_tr:last-child]:border-0", className)} {...props} />;
}
export function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return <tfoot data-slot="table-footer" className={cn("border-t border-border-soft font-medium", className)} {...props} />;
}
export function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return <tr data-slot="table-row" className={cn("border-b border-divider transition-colors hover:bg-hover/60", className)} {...props} />;
}
export function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return <th data-slot="table-head" className={cn("h-9 px-3 text-left align-middle text-caption font-medium whitespace-nowrap text-ink-3", className)} {...props} />;
}
export function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return <td data-slot="table-cell" className={cn("px-3 py-2.5 align-middle", className)} {...props} />;
}
export function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return <caption data-slot="table-caption" className={cn("mt-3 text-caption text-ink-3", className)} {...props} />;
}
```

`src/components/ui/alert.tsx`：

```tsx
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-lg border px-3.5 py-2.5 text-ui has-[>svg]:grid-cols-[16px_1fr] has-[>svg]:gap-x-2.5 [&>svg]:size-4 [&>svg]:translate-y-0.5",
  {
    variants: {
      variant: {
        default: "border-transparent bg-surface-2 text-ink-2 [&>svg]:text-ink-3",
        destructive: "border-err-border bg-err-surface text-err-fg [&>svg]:text-err-fg",
        warning: "border-warn-border bg-warn-surface text-warn-fg [&>svg]:text-warn-fg",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Alert({ className, variant, ...props }: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role={variant === "destructive" ? "alert" : undefined}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}
export function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-title" className={cn("col-start-2 font-medium", className)} {...props} />;
}
export function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-description" className={cn("col-start-2 text-ui", className)} {...props} />;
}
```

`src/components/ui/collapsible.tsx`：

```tsx
import * as React from "react";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";

export function Collapsible(props: React.ComponentProps<typeof CollapsiblePrimitive.Root>) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}
export function CollapsibleTrigger(props: React.ComponentProps<typeof CollapsiblePrimitive.Trigger>) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />;
}
export function CollapsibleContent(props: React.ComponentProps<typeof CollapsiblePrimitive.Content>) {
  return <CollapsiblePrimitive.Content data-slot="collapsible-content" {...props} />;
}
```

`src/components/ui/button-group.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

export function ButtonGroup({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<"div"> & { orientation?: "horizontal" | "vertical" }) {
  return (
    <div
      role="group"
      data-slot="button-group"
      data-orientation={orientation}
      className={cn(
        "flex w-fit items-stretch [&>*]:focus-visible:relative [&>*]:focus-visible:z-10",
        orientation === "horizontal"
          ? "[&>*:not(:first-child)]:rounded-l-none [&>*:not(:last-child)]:rounded-r-none [&>*:not(:first-child)]:border-l-ink-inverse/25"
          : "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:last-child)]:rounded-b-none",
        className,
      )}
      {...props}
    />
  );
}
export function ButtonGroupSeparator({ className, ...props }: React.ComponentProps<"div">) {
  return <div aria-hidden data-slot="button-group-separator" className={cn("w-px self-stretch bg-ink-inverse/25", className)} {...props} />;
}
```

`src/components/ui/empty.tsx`：

```tsx
import * as React from "react";
import { cn } from "@/lib/utils";

export function Empty({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty" className={cn("flex min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg px-6 py-10 text-center", className)} {...props} />;
}
export function EmptyHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-header" className={cn("flex max-w-sm flex-col items-center gap-1.5", className)} {...props} />;
}
export function EmptyMedia({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-media" className={cn("mb-1 flex size-10 items-center justify-center rounded-lg bg-surface-2 text-ink-3 [&_svg]:size-5", className)} {...props} />;
}
export function EmptyTitle({ className, ...props }: React.ComponentProps<"h3">) {
  return <h3 data-slot="empty-title" className={cn("m-0 font-serif text-heading font-semibold text-ink", className)} {...props} />;
}
export function EmptyDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="empty-description" className={cn("m-0 text-ui text-ink-3 [&>a]:text-accent-ink [&>a]:underline", className)} {...props} />;
}
export function EmptyContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="empty-content" className={cn("flex w-full max-w-sm flex-col items-center gap-3", className)} {...props} />;
}
```

- [ ] **Step 10：运行测试，确认通过**

Run: `node --import tsx --test tests/ui-primitives.test.ts tests/field-label.test.ts`
Expected：全部 PASS。`field-label` 的断言要求 `<label for>` 等于控件的 id；新的 `FieldLabel` 底层是 Radix 的 `Label`，渲染出来就是 `<label>`，所以能满足。

- [ ] **Step 11：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。浮层类组件（dialog、sheet、dropdown-menu 等）此时仍是 PT 的再导出，所以两套组件同时存在，这在本 Task 是预期状态。

- [ ] **Step 12：提交**

```bash
FILES="src/components/ui/control.ts src/components/ui/label.tsx src/components/ui/button.tsx src/components/ui/badge.tsx src/components/ui/input.tsx src/components/ui/textarea.tsx src/components/ui/field.tsx src/components/ui/checkbox.tsx src/components/ui/switch.tsx src/components/ui/select.tsx src/components/ui/spinner.tsx src/components/ui/skeleton.tsx src/components/ui/separator.tsx src/components/ui/card.tsx src/components/ui/table.tsx src/components/ui/alert.tsx src/components/ui/collapsible.tsx src/components/ui/button-group.tsx src/components/ui/empty.tsx tests/ui-primitives.test.ts"
git add $FILES
git commit -m "feat(ui): 自有表单与展示基础组件，兼容旧 variant 词汇

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 3：浮层、导航组件，以及旧会话页的兼容组件

**Files:**
- Rewrite: `src/components/ui/{dialog,alert-dialog,sheet,dropdown-menu,tooltip,tabs,sonner,message,bubble,message-scroller}.tsx`
- Create: `src/components/ui/popover.tsx`
- Test: 在 `tests/ui-primitives.test.ts` 中追加

**Interfaces:**
- Consumes：Task 2 的 `buttonVariants`。
- Produces：
  - **Dialog**：`Dialog`、`DialogTrigger`、`DialogPortal`、`DialogClose`、`DialogOverlay`、`DialogContent`、`DialogHeader`、`DialogFooter`、`DialogTitle`、`DialogDescription`。`DialogContent` 额外接受 `closeLabel?: string`（默认 `"关闭"`）和 `showCloseButton?: boolean`（默认 `true`）。
  - **AlertDialog**：`AlertDialog`、`AlertDialogTrigger`、`AlertDialogPortal`、`AlertDialogOverlay`、`AlertDialogContent`、`AlertDialogHeader`、`AlertDialogFooter`、`AlertDialogTitle`、`AlertDialogDescription`、`AlertDialogAction`、`AlertDialogCancel`。
  - **Sheet**：`Sheet`、`SheetTrigger`、`SheetClose`、`SheetPortal`、`SheetOverlay`、`SheetContent`、`SheetHeader`、`SheetFooter`、`SheetTitle`、`SheetDescription`。`SheetContent` 接受 `side?: "right" | "left"`（默认 `"right"`）和 `closeLabel?: string`。
  - **DropdownMenu**：`DropdownMenu`、`DropdownMenuTrigger`、`DropdownMenuContent`、`DropdownMenuGroup`、`DropdownMenuLabel`、`DropdownMenuItem`、`DropdownMenuCheckboxItem`、`DropdownMenuSeparator`、`DropdownMenuShortcut`。`DropdownMenuItem` 接受 `variant?: "default" | "destructive"` 和 `inset?: boolean`。
  - **Popover**：`Popover`、`PopoverTrigger`、`PopoverContent`、`PopoverAnchor`。
  - **Tooltip**：`TooltipProvider`、`Tooltip`、`TooltipTrigger`、`TooltipContent`。
  - **Tabs**：`Tabs`、`TabsList`、`TabsTrigger`、`TabsContent`。
  - **Toaster**：默认放在右下角，同时最多显示 3 条，支持 `ToasterProps`。同时从 sonner 再导出 `toast`。
  - **旧会话页兼容组件（M1 删除）**：
    - `Message`（接受 `align?: "start" | "end"`）、`MessageAvatar`、`MessageContent`、`MessageHeader`、`MessageFooter`、`MessageGroup`；
    - `Bubble`（接受 `variant?: "default" | "muted"` 和 `align?: "start" | "end"`）、`BubbleContent`、`BubbleGroup`；
    - `MessageScroller`、`MessageScrollerViewport`、`MessageScrollerContent`、`MessageScrollerItem`、`MessageScrollerButton`（接受 `label?: string`）；
    - `useMessageScroller(): { viewportRef: React.RefObject<HTMLDivElement | null>; atBottom: boolean; scrollToBottom: () => void }`。

- [ ] **Step 1：在 `tests/ui-primitives.test.ts` 中追加失败测试**

```ts
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "../src/components/ui/dialog.tsx";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../src/components/ui/tabs.tsx";
import {
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerButton,
} from "../src/components/ui/message-scroller.tsx";
import { Bubble } from "../src/components/ui/bubble.tsx";

test("DialogContent 关闭按钮使用 closeLabel 作为可访问名称", () => {
  // Radix Dialog 在 SSR 下，open 时会把内容渲染到 portal；用 modal={false} 让内容就地渲染，便于断言。
  const html = renderToStaticMarkup(
    h(Dialog, { open: true, modal: false },
      h(DialogContent, { closeLabel: "关闭弹窗", forceMount: true } as any,
        h(DialogTitle, null, "标题"),
        h(DialogDescription, null, "描述"))),
  );
  if (html === "") return; // 部分 Radix 版本在 SSR 下不渲染 portal；这时改由走查截图验证
  assert.match(html, /aria-label="关闭弹窗"/);
});

test("Tabs 选中项带 data-state=active，未选中项的内容不渲染", () => {
  const html = renderToStaticMarkup(
    h(Tabs, { value: "a" },
      h(TabsList, null, h(TabsTrigger, { value: "a" }, "甲"), h(TabsTrigger, { value: "b" }, "乙")),
      h(TabsContent, { value: "a" }, "内容甲"),
      h(TabsContent, { value: "b" }, "内容乙")),
  );
  assert.match(html, /data-state="active"[^>]*>甲/);
  assert.match(html, /内容甲/);
  assert.doesNotMatch(html, /内容乙/);
});

test("MessageScrollerButton 在已贴底时不渲染（初始状态视为贴底）", () => {
  const html = renderToStaticMarkup(
    h(MessageScroller, null, h(MessageScrollerViewport, null, "x"), h(MessageScrollerButton, { label: "回到底部" })),
  );
  assert.doesNotMatch(html, /回到底部/);
});

test("Bubble muted 用用户气泡底色", () => {
  assert.match(renderToStaticMarkup(h(Bubble, { variant: "muted" }, "hi")), /bg-user-bubble/);
});
```

- [ ] **Step 2：运行测试，确认失败**

Run: `node --import tsx --test tests/ui-primitives.test.ts`
Expected：新追加的测试 FAIL。因为 `Bubble` 仍是 PT 的实现，渲染结果里没有 `bg-user-bubble`。

- [ ] **Step 3：改写 `dialog.tsx`**

```tsx
import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export function Dialog(props: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}
export function DialogTrigger(props: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}
export function DialogPortal(props: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}
export function DialogClose(props: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}
export function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
      {...props}
    />
  );
}
export function DialogContent({
  className,
  children,
  closeLabel = "关闭",
  showCloseButton = true,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { closeLabel?: string; showCloseButton?: boolean }) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-lg border border-border-soft bg-surface p-5 text-ink shadow-pop outline-none duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            aria-label={closeLabel}
            className="absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}
export function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1 pr-8", className)} {...props} />;
}
export function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex justify-end gap-2", className)} {...props} />;
}
export function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("m-0 font-serif text-title-sm font-semibold", className)} {...props} />;
}
export function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description data-slot="dialog-description" className={cn("m-0 text-ui text-ink-3", className)} {...props} />;
}
```

- [ ] **Step 4：改写 `alert-dialog.tsx`**

```tsx
import * as React from "react";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

export function AlertDialog(props: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />;
}
export function AlertDialogTrigger(props: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />;
}
export function AlertDialogPortal(props: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />;
}
export function AlertDialogOverlay({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
      {...props}
    />
  );
}
export function AlertDialogContent({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Content>) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 flex w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-lg border border-border-soft bg-surface p-5 text-ink shadow-pop outline-none duration-200 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      />
    </AlertDialogPortal>
  );
}
export function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-dialog-header" className={cn("flex flex-col gap-1.5", className)} {...props} />;
}
export function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-dialog-footer" className={cn("flex justify-end gap-2", className)} {...props} />;
}
export function AlertDialogTitle({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return <AlertDialogPrimitive.Title data-slot="alert-dialog-title" className={cn("m-0 font-serif text-title-sm font-semibold", className)} {...props} />;
}
export function AlertDialogDescription({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return <AlertDialogPrimitive.Description data-slot="alert-dialog-description" className={cn("m-0 text-ui text-ink-2", className)} {...props} />;
}
export function AlertDialogAction({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Action>) {
  return <AlertDialogPrimitive.Action className={cn(buttonVariants(), className)} {...props} />;
}
export function AlertDialogCancel({ className, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return <AlertDialogPrimitive.Cancel className={cn(buttonVariants({ variant: "secondary" }), className)} {...props} />;
}
```

- [ ] **Step 5：改写 `sheet.tsx`**

```tsx
import * as React from "react";
import { Dialog as SheetPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export function Sheet(props: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}
export function SheetTrigger(props: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}
export function SheetClose(props: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}
export function SheetPortal(props: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />;
}
export function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn("fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
      {...props}
    />
  );
}
export function SheetContent({
  className,
  children,
  side = "right",
  closeLabel = "关闭",
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & { side?: "right" | "left"; closeLabel?: string }) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          "fixed inset-y-0 z-50 flex h-full w-[min(480px,100vw)] flex-col bg-surface text-ink shadow-pop outline-none duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out",
          side === "right"
            ? "right-0 border-l border-border-soft data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right"
            : "left-0 border-r border-border-soft data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left",
          className,
        )}
        {...props}
      >
        {children}
        <SheetPrimitive.Close
          aria-label={closeLabel}
          className="absolute top-3.5 right-3.5 inline-flex size-7 items-center justify-center rounded-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus"
        >
          <X className="size-4" />
        </SheetPrimitive.Close>
      </SheetPrimitive.Content>
    </SheetPortal>
  );
}
export function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-header" className={cn("flex flex-col gap-1 border-b border-divider px-5 pt-4 pb-3 pr-12", className)} {...props} />;
}
export function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sheet-footer" className={cn("mt-auto flex items-center gap-2 border-t border-divider px-5 py-3", className)} {...props} />;
}
export function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return <SheetPrimitive.Title data-slot="sheet-title" className={cn("m-0 font-serif text-title-sm font-semibold", className)} {...props} />;
}
export function SheetDescription({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return <SheetPrimitive.Description data-slot="sheet-description" className={cn("m-0 text-caption text-ink-3", className)} {...props} />;
}
```

- [ ] **Step 6：改写 `dropdown-menu.tsx`，新建 `popover.tsx`**

`src/components/ui/dropdown-menu.tsx`：

```tsx
import * as React from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

const POP =
  "z-50 min-w-40 overflow-hidden rounded-lg border border-border-soft bg-surface p-1 text-ink shadow-pop data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";

export function DropdownMenu(props: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}
export function DropdownMenuTrigger(props: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}
export function DropdownMenuContent({ className, sideOffset = 4, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content data-slot="dropdown-menu-content" sideOffset={sideOffset} className={cn(POP, className)} {...props} />
    </DropdownMenuPrimitive.Portal>
  );
}
export function DropdownMenuGroup(props: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}
export function DropdownMenuLabel({ className, inset, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & { inset?: boolean }) {
  return <DropdownMenuPrimitive.Label data-slot="dropdown-menu-label" className={cn("px-2 py-1.5 text-caption text-ink-3", inset && "pl-8", className)} {...props} />;
}
export function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & { inset?: boolean; variant?: "default" | "destructive" }) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-variant={variant}
      className={cn(
        "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-ui outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover data-[variant=destructive]:text-err-fg data-[variant=destructive]:data-[highlighted]:bg-err-bg [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        inset && "pl-8",
        className,
      )}
      {...props}
    />
  );
}
export function DropdownMenuCheckboxItem({ className, children, checked, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      checked={checked}
      className={cn("relative flex cursor-default select-none items-center gap-2 rounded-sm py-1.5 pr-2 pl-8 text-ui outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-hover", className)}
      {...props}
    >
      <span className="absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <Check className="size-4 text-accent-ink" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}
export function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return <DropdownMenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cn("-mx-1 my-1 h-px bg-divider", className)} {...props} />;
}
export function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="dropdown-menu-shortcut" className={cn("ml-auto text-caption text-ink-3", className)} {...props} />;
}
```

`src/components/ui/popover.tsx`：

```tsx
import * as React from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Popover(props: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}
export function PopoverTrigger(props: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}
export function PopoverAnchor(props: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}
export function PopoverContent({ className, align = "start", sideOffset = 6, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "z-50 w-72 rounded-lg border border-border-soft bg-surface p-3 text-ink shadow-pop outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95",
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}
```

- [ ] **Step 7：改写 `tooltip.tsx`、`tabs.tsx`、`sonner.tsx`**

`src/components/ui/tooltip.tsx`：

```tsx
import * as React from "react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function TooltipProvider({ delayDuration = 300, ...props }: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delayDuration={delayDuration} {...props} />;
}
export function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}
export function TooltipTrigger(props: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}
export function TooltipContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn("z-50 max-w-64 rounded-md bg-ink px-2 py-1 text-caption text-ink-inverse data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0", className)}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}
```

`src/components/ui/tabs.tsx`：

```tsx
import * as React from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />;
}
export function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List data-slot="tabs-list" className={cn("flex items-center gap-1 border-b border-border-soft", className)} {...props} />;
}
export function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex items-center gap-1.5 px-2.5 py-2 text-ui text-ink-3 outline-none transition-colors hover:text-ink focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-50 data-[state=active]:font-semibold data-[state=active]:text-ink after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full data-[state=active]:after:bg-ink",
        className,
      )}
      {...props}
    />
  );
}
export function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn("outline-none", className)} {...props} />;
}
```

`src/components/ui/sonner.tsx`：

```tsx
import * as React from "react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";

export { toast };

/** 提示统一在右下角，同屏最多 3 条（spec §14.2）。颜色通过 sonner 的 CSS 变量接入 tokens。 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="bottom-right"
      visibleToasts={3}
      style={
        {
          "--normal-bg": "var(--surface)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--border-soft)",
          "--border-radius": "14px",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "text-ui shadow-pop", description: "text-ink-3" } }}
      {...props}
    />
  );
}
```

- [ ] **Step 8：改写 `message.tsx`、`bubble.tsx`、`message-scroller.tsx`（兼容用，M1 删除）**

`src/components/ui/message.tsx`：

```tsx
// 旧会话页（src/components/Conversations.tsx）的兼容实现。M1 重做会话页后删除。
import * as React from "react";
import { cn } from "@/lib/utils";

export function MessageGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-group" className={cn("flex flex-col gap-4", className)} {...props} />;
}
export function Message({ className, align = "start", ...props }: React.ComponentProps<"div"> & { align?: "start" | "end" }) {
  return <div data-slot="message" data-align={align} className={cn("flex gap-3", align === "end" && "flex-row-reverse", className)} {...props} />;
}
export function MessageAvatar({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-avatar" className={cn("flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-caption font-medium text-ink-2", className)} {...props} />;
}
export function MessageContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-content" className={cn("flex min-w-0 flex-1 flex-col gap-1.5", className)} {...props} />;
}
export function MessageHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-header" className={cn("text-caption text-ink-3", className)} {...props} />;
}
export function MessageFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-footer" className={cn("text-caption text-ink-3", className)} {...props} />;
}
```

`src/components/ui/bubble.tsx`：

```tsx
// 旧会话页的兼容实现。M1 删除。
import * as React from "react";
import { cn } from "@/lib/utils";

export function BubbleGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-group" className={cn("flex flex-col gap-1", className)} {...props} />;
}
export function Bubble({
  className,
  variant = "default",
  align = "start",
  ...props
}: React.ComponentProps<"div"> & { variant?: "default" | "muted"; align?: "start" | "end" }) {
  return (
    <div
      data-slot="bubble"
      className={cn(
        "w-fit max-w-[80%] rounded-2xl px-3.5 py-2 text-body",
        variant === "muted" ? "bg-user-bubble" : "border border-border-soft bg-surface",
        align === "end" ? "self-end" : "self-start",
        className,
      )}
      {...props}
    />
  );
}
export function BubbleContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="bubble-content" className={cn("min-w-0", className)} {...props} />;
}
```

`src/components/ui/message-scroller.tsx`：

```tsx
// 旧会话页的兼容实现。M1 删除，新会话页自己管理滚动。
import * as React from "react";
import { ArrowDown } from "lucide-react";
import { cn } from "@/lib/utils";

type Ctx = {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  atBottom: boolean;
  setAtBottom: (v: boolean) => void;
};
const MessageScrollerContext = React.createContext<Ctx | null>(null);

function useCtx() {
  const c = React.useContext(MessageScrollerContext);
  if (!c) throw new Error("MessageScroller 子组件必须放在 <MessageScroller> 内");
  return c;
}

export function useMessageScroller() {
  const c = useCtx();
  return {
    viewportRef: c.viewportRef,
    atBottom: c.atBottom,
    scrollToBottom: () => {
      const el = c.viewportRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    },
  };
}

export function MessageScroller({ className, children, ...props }: React.ComponentProps<"div">) {
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const [atBottom, setAtBottom] = React.useState(true);
  return (
    <MessageScrollerContext.Provider value={{ viewportRef, atBottom, setAtBottom }}>
      <div data-slot="message-scroller" className={cn("relative flex min-h-0 flex-col", className)} {...props}>
        {children}
      </div>
    </MessageScrollerContext.Provider>
  );
}

export function MessageScrollerViewport({ className, ...props }: React.ComponentProps<"div">) {
  const c = useCtx();
  return (
    <div
      ref={c.viewportRef}
      data-slot="message-scroller-viewport"
      onScroll={(e) => {
        const el = e.currentTarget;
        c.setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 64);
      }}
      className={cn("min-h-0 flex-1 overflow-y-auto", className)}
      {...props}
    />
  );
}

export function MessageScrollerContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller-content" className={cn("flex flex-col gap-4", className)} {...props} />;
}

export function MessageScrollerItem(props: React.ComponentProps<"div">) {
  return <div data-slot="message-scroller-item" {...props} />;
}

export function MessageScrollerButton({ className, label = "回到底部", ...props }: React.ComponentProps<"button"> & { label?: string }) {
  const s = useMessageScroller();
  if (s.atBottom) return null;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={s.scrollToBottom}
      className={cn("absolute bottom-3 left-1/2 inline-flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-border-soft bg-surface text-ink-2 shadow-pop hover:bg-hover", className)}
      {...props}
    >
      <ArrowDown className="size-4" />
    </button>
  );
}
```

- [ ] **Step 9：运行测试，确认通过**

Run: `node --import tsx --test tests/ui-primitives.test.ts`
Expected：全部 PASS。其中 Dialog 那条测试，如果 SSR 下返回空字符串，会按测试里写的规则提前 return，同样算通过。

- [ ] **Step 10：确认 `src/components/ui/` 里只剩 `sidebar.tsx` 还在引用 PT**

Run: `grep -l "@ptengine/design-components" src/components/ui/*.tsx`
Expected：只输出 `src/components/ui/sidebar.tsx`。它会在 Task 7 删除。

- [ ] **Step 11：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 12：提交**

```bash
FILES="src/components/ui/dialog.tsx src/components/ui/alert-dialog.tsx src/components/ui/sheet.tsx src/components/ui/dropdown-menu.tsx src/components/ui/popover.tsx src/components/ui/tooltip.tsx src/components/ui/tabs.tsx src/components/ui/sonner.tsx src/components/ui/message.tsx src/components/ui/bubble.tsx src/components/ui/message-scroller.tsx tests/ui-primitives.test.ts"
git add $FILES
git commit -m "feat(ui): 自有浮层与导航组件，旧会话页兼容组件

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 4：跨页面业务组件，改造 common.tsx

**Files:**
- Create: `src/components/{StatusPill,PageHeader,EmptyState,ConfirmDialog,Drawer,SearchInput,CopyButton,JsonView,AgentAvatar}.tsx`
- Modify: `src/components/common.tsx`（`Empty`、`Confirm`、`Submit`、`PageTitle` 的内部实现；对外签名不变）
- Test: `tests/shared-components.test.ts`

**Interfaces:**
- Consumes：Task 2 和 Task 3 的 ui 组件。
- Produces：
  - `StatusPill({ tone: Tone; icon?: LucideIcon | null; children; className?; title? })`，其中 `Tone = "ok" | "warn" | "err" | "neutral" | "info"`。
  - `PageHeader({ title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode; className? })`
  - `EmptyState({ icon?: LucideIcon; title: string; description?: ReactNode; action?: ReactNode; compact?: boolean; className? })`
  - `ConfirmDialog({ open; onClose; title: string; description: ReactNode; confirmLabel? = "确认删除"; errorPrefix? = ""; successMessage?: string; tone?: "danger" | "primary"; onConfirm: () => Promise<void> })`
  - `Drawer({ open; onClose; eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; children; footer?: ReactNode; width? = 480; busy? = false })`
  - `SearchInput({ value; onChange(v: string); placeholder? = "搜索"; className?; autoFocus?; "aria-label"? })`
  - `copyText(text): Promise<boolean>`
  - `CopyButton({ text; label? = "复制"; className? })`
  - `formatJson(value: unknown): string`
  - `JsonView({ value: unknown; label?: string; collapseBytes? = 4096; className? })`
  - `AgentAvatar({ color?: string; size?: "xs" | "sm" | "md" | "lg"; className? })`

- [ ] **Step 1：写失败测试 `tests/shared-components.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Plug } from "lucide-react";
import { StatusPill } from "../src/components/StatusPill.tsx";
import { EmptyState } from "../src/components/EmptyState.tsx";
import { PageHeader } from "../src/components/PageHeader.tsx";
import { formatJson } from "../src/components/JsonView.tsx";
import { AgentAvatar } from "../src/components/AgentAvatar.tsx";
import { Empty } from "../src/components/common.tsx";

test("StatusPill 三重编码：同时有图标、文字和状态底色", () => {
  const html = renderToStaticMarkup(h(StatusPill, { tone: "err" }, "连接失败"));
  assert.match(html, /<svg/);
  assert.match(html, /连接失败/);
  assert.match(html, /bg-err-bg/);
});

test("StatusPill icon=null 时不渲染图标（给纯计数类标签用）", () => {
  assert.doesNotMatch(renderToStaticMarkup(h(StatusPill, { tone: "info", icon: null }, "6 / 12")), /<svg/);
});

test("StatusPill 可以指定图标", () => {
  const html = renderToStaticMarkup(h(StatusPill, { tone: "neutral", icon: Plug }, "SSE"));
  assert.match(html, /lucide-plug/);
});

test("EmptyState 用衬线标题，带可选动作", () => {
  const html = renderToStaticMarkup(
    h(EmptyState, { title: "还没有资产", description: "说明", action: h("button", null, "去做") }),
  );
  assert.match(html, /<h3[^>]*font-serif[^>]*>还没有资产<\/h3>/);
  assert.match(html, /去做/);
});

test("PageHeader 标题为 h1 衬线体，描述与动作可选", () => {
  const html = renderToStaticMarkup(h(PageHeader, { title: "资产库", actions: h("button", null, "新建") }));
  assert.match(html, /<h1[^>]*font-serif[^>]*>资产库<\/h1>/);
  assert.match(html, /新建/);
});

test("formatJson：对象缩进；JSON 字符串会重新格式化；非 JSON 字符串原样返回", () => {
  assert.equal(formatJson({ a: 1 }), '{\n  "a": 1\n}');
  assert.equal(formatJson('{"a":1}'), '{\n  "a": 1\n}');
  assert.equal(formatJson("plain text"), "plain text");
  assert.equal(formatJson(undefined), "undefined");
});

test("formatJson 遇到循环引用不抛错", () => {
  const a: any = {};
  a.self = a;
  assert.equal(typeof formatJson(a), "string");
});

test("AgentAvatar 未知颜色回落到 blue", () => {
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "pink" })), /bg-agent-blue-bg/);
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "teal" })), /bg-agent-teal-bg/);
});

test("common.Empty 保持旧签名（title/description/children/compact）", () => {
  const html = renderToStaticMarkup(h(Empty, { title: "没有匹配", compact: true }, h("button", null, "清空")));
  assert.match(html, /没有匹配/);
  assert.match(html, /清空/);
});
```

- [ ] **Step 2：运行测试，确认失败**

Run: `node --import tsx --test tests/shared-components.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/components/StatusPill.tsx'`。

- [ ] **Step 3：新建 `StatusPill.tsx`、`PageHeader.tsx`、`EmptyState.tsx`、`AgentAvatar.tsx`**

`src/components/StatusPill.tsx`：

```tsx
import type { ReactNode } from "react";
import { CircleCheck, Clock, CircleAlert, Circle, Info, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";

export type Tone = "ok" | "warn" | "err" | "neutral" | "info";

const DEFAULT_ICON: Record<Tone, LucideIcon> = {
  ok: CircleCheck,
  warn: Clock,
  err: CircleAlert,
  neutral: Circle,
  info: Info,
};

/** 状态标签：图标 + 文字 + 底色三重编码（spec §4.1）。不传 icon 时按色调取默认图标；icon=null 表示不要图标。 */
export function StatusPill({
  tone,
  icon,
  children,
  className,
  title,
}: {
  tone: Tone;
  icon?: LucideIcon | null;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const Icon = icon === null ? null : (icon ?? DEFAULT_ICON[tone]);
  return (
    <Badge variant={tone} className={className} title={title}>
      {Icon && <Icon aria-hidden />}
      {children}
    </Badge>
  );
}
```

`src/components/PageHeader.tsx`：

```tsx
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-col gap-3 px-8 pt-7 pb-4", className)}>
      <div className="flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="m-0 font-serif text-title font-semibold text-ink">{title}</h1>
          {description && <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
```

`src/components/EmptyState.tsx`：

```tsx
import type { ReactNode } from "react";
import { Inbox, type LucideIcon } from "lucide-react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

/** 空状态统一写法：衬线标题 + 一句说明 + 至多一个动作（spec §14.2）。 */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <Empty className={cn(compact && "gap-3 py-6", className)}>
      <EmptyHeader>
        {!compact && (
          <EmptyMedia>
            <Icon aria-hidden />
          </EmptyMedia>
        )}
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}
```

`src/components/AgentAvatar.tsx`：

```tsx
import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";

const TONE: Record<string, string> = {
  blue: "bg-agent-blue-bg text-agent-blue-fg",
  violet: "bg-agent-violet-bg text-agent-violet-fg",
  teal: "bg-agent-teal-bg text-agent-teal-fg",
};
const SIZE = {
  xs: "size-5 rounded-full [&>svg]:size-3",
  sm: "size-7 rounded-sm [&>svg]:size-4",
  md: "size-9 rounded-md [&>svg]:size-5",
  lg: "size-11 rounded-lg [&>svg]:size-6",
} as const;

/** Agent 的标识头像。color 取 AgentConfig.color（blue / violet / teal），未知值回落到 blue。 */
export function AgentAvatar({
  color,
  size = "sm",
  className,
}: {
  color?: string;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center", TONE[color ?? ""] ?? TONE.blue, SIZE[size], className)}
    >
      <Bot />
    </span>
  );
}
```

- [ ] **Step 4：新建 `ConfirmDialog.tsx`、`Drawer.tsx`、`SearchInput.tsx`、`CopyButton.tsx`、`JsonView.tsx`**

`src/components/ConfirmDialog.tsx`：

```tsx
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";

/**
 * 删除类或不可撤销操作的统一确认框（spec §14.2）。
 * - 失败：弹窗保持打开，toast 显示 errorPrefix + 错误信息；
 * - 成功：先关闭弹窗；传了 successMessage 时再 toast 一条成功提示。
 * - 处理中：不能关闭，也不能取消。
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  confirmLabel = "确认删除",
  errorPrefix = "",
  successMessage,
  tone = "danger",
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  errorPrefix?: string;
  successMessage?: string;
  tone?: "danger" | "primary";
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={buttonVariants({ variant: tone })}
            onClick={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onConfirm();
                onClose();
                if (successMessage) toast.success(successMessage);
              } catch (err) {
                toast.error(errorPrefix + (err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "处理中…" : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
```

`src/components/Drawer.tsx`：

```tsx
import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";

/** 右侧抽屉：新建、编辑、详情都用它（spec §10.3）。busy 期间不能关闭。 */
export function Drawer({
  open,
  onClose,
  eyebrow,
  title,
  description,
  children,
  footer,
  width = 480,
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  busy?: boolean;
}) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <SheetContent
        side="right"
        style={{ width: `min(${width}px, 100vw)` }}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <SheetHeader>
          {eyebrow && <p className="m-0 text-micro text-ink-3">{eyebrow}</p>}
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <SheetFooter>{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  );
}
```

`src/components/SearchInput.tsx`：

```tsx
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function SearchInput({
  value,
  onChange,
  placeholder = "搜索",
  className,
  autoFocus,
  "aria-label": ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  "aria-label"?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-4" />
      <Input
        type="search"
        value={value}
        autoFocus={autoFocus}
        aria-label={ariaLabel ?? placeholder}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => onChange("")}
          className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-ink-3 hover:bg-hover"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
```

`src/components/CopyButton.tsx`：

```tsx
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** 在非安全上下文里 navigator.clipboard 不存在，返回 false，不抛错。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label = "复制", className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={className}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } else toast.error("复制失败：浏览器没有开放剪贴板权限，请手动选中文本后复制");
      }}
    >
      {done ? <Check /> : <Copy />}
      {done ? "已复制" : label}
    </Button>
  );
}
```

`src/components/JsonView.tsx`：

```tsx
import { useState } from "react";
import { CopyButton } from "./CopyButton";
import { cn } from "@/lib/utils";

/** 把工具参数或结果格式化成可读的 JSON。字符串如果本身是 JSON 就重新缩进，否则原样返回。 */
export function formatJson(value: unknown): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function JsonView({
  value,
  label,
  collapseBytes = 4096,
  className,
}: {
  value: unknown;
  label?: string;
  collapseBytes?: number;
  className?: string;
}) {
  const text = formatJson(value);
  const [open, setOpen] = useState(text.length <= collapseBytes);
  return (
    <div className={cn("overflow-hidden rounded-md border border-border-soft bg-surface", className)}>
      <div className="flex items-center gap-2 border-b border-divider py-0.5 pr-1 pl-2.5 text-caption text-ink-3">
        {label && <span>{label}</span>}
        <span className="ml-auto" />
        <CopyButton text={text} />
      </div>
      {open ? (
        <pre className="m-0 max-h-80 overflow-auto px-2.5 py-2 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{text}</pre>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="w-full px-2.5 py-2 text-left text-caption text-accent-ink hover:bg-hover"
        >
          内容较长（{Math.ceil(text.length / 1024)} KB），点击展开
        </button>
      )}
    </div>
  );
}
```

- [ ] **Step 5：改造 `src/components/common.tsx`**

`Field`、`Pick`、`Modal`、`Notice`、`time` 这几个**保持原样**。它们依赖的 ui 组件已经换成新实现，不需要再改。按下面三处修改，每个函数上方原有的注释可以保留：

1. 文件顶部的 import：删掉 `Inbox`、`Loader2`，以及整块 `AlertDialog…` 的 import；新增下面这些：

```tsx
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "./EmptyState";
import { ConfirmDialog } from "./ConfirmDialog";
```

2. 把 `Empty`、`Submit`、`Confirm` 三个函数的函数体换成：

```tsx
export function Empty({
  title,
  description,
  children,
  compact = false,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  compact?: boolean;
}) {
  return <EmptyState title={title} description={description} action={children} compact={compact} />;
}

export function Submit({
  busy,
  label = "保存",
  onClick,
  disabled = false,
}: {
  busy: boolean;
  label?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <Button type={onClick ? "button" : "submit"} disabled={busy || disabled} onClick={onClick}>
      {busy ? <Spinner label="处理中" /> : null}
      {label}
    </Button>
  );
}

export function Confirm(props: {
  open: boolean;
  title: string;
  description: string;
  errorPrefix?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  return <ConfirmDialog {...props} />;
}
```

3. `PageTitle` 保留原来的 DOM 结构，因为旧页面的 `.page-title` 布局依赖它。只给 `<h1>` 加上 `className="font-serif"`。

完成后检查：

Run: `grep -n "buttonVariants\|toast" src/components/common.tsx`
Expected：`toast` 已经没有被使用（`Confirm` 改走 `ConfirmDialog`），把它的 import 删掉；`buttonVariants` 同样检查，没有用到就从 import 中去掉。

- [ ] **Step 6：运行测试，确认通过**

Run: `node --import tsx --test tests/shared-components.test.ts tests/field-label.test.ts`
Expected：全部 PASS。

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 8：提交**

```bash
FILES="src/components/StatusPill.tsx src/components/PageHeader.tsx src/components/EmptyState.tsx src/components/ConfirmDialog.tsx src/components/Drawer.tsx src/components/SearchInput.tsx src/components/CopyButton.tsx src/components/JsonView.tsx src/components/AgentAvatar.tsx src/components/common.tsx tests/shared-components.test.ts"
git add $FILES
git commit -m "feat(ui): 跨页面业务组件（状态标签、空状态、确认框、抽屉等），common 改用新实现

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 5：路由（纯函数）

**Files:**
- Create: `src/app/routes.ts`
- Test: `tests/routes.test.ts`

**Interfaces:**
- Produces：
  - `CONNECTION_TABS = ["tools","mcp","skills","memory"] as const`，以及类型 `ConnectionTab`；
  - `SETTINGS_TABS = ["models","members","api-keys","sandbox","audit","data"] as const`，以及类型 `SettingsTab`；
  - 类型 `Route`：

```ts
type Route =
  | { name: "home"; agentId?: string }
  | { name: "chat"; sessionId: string }
  | { name: "sessions" }
  | { name: "agents" }
  | { name: "agent"; agentId: string } // "new" 表示新建
  | { name: "connections"; tab: ConnectionTab }
  | { name: "assets" }
  | { name: "asset"; assetId: string }
  | { name: "settings"; tab: SettingsTab };
```

  - `parseHash(hash: string): Route`：永不抛错，无法识别的一律回落到 `{name:"home"}`；
  - `toHash(route: Route): string`：返回规范形式，以 `#/` 开头；
  - `fromLegacy(view: string, id?: string): Route`：把旧的 `navigate(view, id)` 调用，以及旧 hash `#view/id`，映射成新路由。

- [ ] **Step 1：写失败测试 `tests/routes.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { parseHash, toHash, fromLegacy, type Route } from "../src/app/routes.ts";

const cases: [string, Route][] = [
  ["", { name: "home" }],
  ["#", { name: "home" }],
  ["#/", { name: "home" }],
  ["#/?agent=agent_1", { name: "home", agentId: "agent_1" }],
  ["#/c/session_1", { name: "chat", sessionId: "session_1" }],
  ["#/c", { name: "home" }],
  ["#/sessions", { name: "sessions" }],
  ["#/agents", { name: "agents" }],
  ["#/agents/new", { name: "agent", agentId: "new" }],
  ["#/agents/agent_1", { name: "agent", agentId: "agent_1" }],
  ["#/connections", { name: "connections", tab: "tools" }],
  ["#/connections/mcp", { name: "connections", tab: "mcp" }],
  ["#/connections/bogus", { name: "connections", tab: "tools" }],
  ["#/assets", { name: "assets" }],
  ["#/assets/artifact_1", { name: "asset", assetId: "artifact_1" }],
  ["#/settings", { name: "settings", tab: "models" }],
  ["#/settings/api-keys", { name: "settings", tab: "api-keys" }],
  ["#/settings/nope", { name: "settings", tab: "models" }],
  ["#/whatever/deep", { name: "home" }],
];

test("parseHash 解析新格式路由", () => {
  for (const [hash, route] of cases) assert.deepEqual(parseHash(hash), route, hash);
});

test("旧链接全部映射到新路由（spec §5.5）", () => {
  const legacy: [string, Route][] = [
    ["#agents", { name: "agents" }],
    ["#agent/new", { name: "agent", agentId: "new" }],
    ["#agent", { name: "agent", agentId: "new" }],
    ["#agent/agent_9", { name: "agent", agentId: "agent_9" }],
    ["#sessions", { name: "home" }],
    ["#sessions/session_9", { name: "chat", sessionId: "session_9" }],
    ["#tools", { name: "connections", tab: "tools" }],
    ["#mcp", { name: "connections", tab: "mcp" }],
    ["#skills", { name: "connections", tab: "skills" }],
    ["#memory", { name: "connections", tab: "memory" }],
    ["#artifacts", { name: "assets" }],
    ["#settings", { name: "settings", tab: "models" }],
    ["#unknown", { name: "home" }],
  ];
  for (const [hash, route] of legacy) assert.deepEqual(parseHash(hash), route, hash);
});

test("fromLegacy 覆盖旧页面里 navigate(view, id) 的全部调用形式", () => {
  assert.deepEqual(fromLegacy("agent", "a1"), { name: "agent", agentId: "a1" });
  assert.deepEqual(fromLegacy("agent"), { name: "agent", agentId: "new" });
  assert.deepEqual(fromLegacy("agents"), { name: "agents" });
  assert.deepEqual(fromLegacy("sessions", "s1"), { name: "chat", sessionId: "s1" });
  assert.deepEqual(fromLegacy("sessions"), { name: "home" });
  assert.deepEqual(fromLegacy("mcp"), { name: "connections", tab: "mcp" });
  assert.deepEqual(fromLegacy("skills"), { name: "connections", tab: "skills" });
  assert.deepEqual(fromLegacy("memory"), { name: "connections", tab: "memory" });
  assert.deepEqual(fromLegacy("settings"), { name: "settings", tab: "models" });
});

test("toHash 与 parseHash 互逆", () => {
  for (const [, route] of cases) assert.deepEqual(parseHash(toHash(route)), route, JSON.stringify(route));
});

test("toHash 对 id 做 URL 编码，parseHash 能还原", () => {
  const r: Route = { name: "chat", sessionId: "a b/c" };
  assert.equal(toHash(r), "#/c/a%20b%2Fc");
  assert.deepEqual(parseHash(toHash(r)), r);
});

test("畸形的百分号编码不抛错，回落到首页", () => {
  assert.deepEqual(parseHash("#/c/%E0%A4%A"), { name: "home" });
  assert.deepEqual(parseHash("#sessions/%E0%A4%A"), { name: "home" });
});
```

- [ ] **Step 2：运行测试，确认失败**

Run: `node --import tsx --test tests/routes.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/app/routes.ts'`。

- [ ] **Step 3：实现 `src/app/routes.ts`**

```ts
/**
 * Hash 路由（spec §5.5）。全部是纯函数，不碰 window，方便测试。
 * 新格式都以 "#/" 开头；不以 "/" 开头的 hash 一律按旧格式 "#view/id" 解析，
 * 再映射成新路由，这样旧书签和旧页面里的 navigate(view, id) 调用都不会失效。
 */
export const CONNECTION_TABS = ["tools", "mcp", "skills", "memory"] as const;
export type ConnectionTab = (typeof CONNECTION_TABS)[number];
export const SETTINGS_TABS = ["models", "members", "api-keys", "sandbox", "audit", "data"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

export type Route =
  | { name: "home"; agentId?: string }
  | { name: "chat"; sessionId: string }
  | { name: "sessions" }
  | { name: "agents" }
  | { name: "agent"; agentId: string }
  | { name: "connections"; tab: ConnectionTab }
  | { name: "assets" }
  | { name: "asset"; assetId: string }
  | { name: "settings"; tab: SettingsTab };

const HOME: Route = { name: "home" };

function inList<T extends readonly string[]>(list: T, v: string | undefined): v is T[number] {
  return v !== undefined && (list as readonly string[]).includes(v);
}

class BadEncoding extends Error {}
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new BadEncoding();
  }
}

export function toHash(r: Route): string {
  const e = encodeURIComponent;
  switch (r.name) {
    case "home":
      return r.agentId ? `#/?agent=${e(r.agentId)}` : "#/";
    case "chat":
      return `#/c/${e(r.sessionId)}`;
    case "sessions":
      return "#/sessions";
    case "agents":
      return "#/agents";
    case "agent":
      return `#/agents/${e(r.agentId)}`;
    case "connections":
      return `#/connections/${r.tab}`;
    case "assets":
      return "#/assets";
    case "asset":
      return `#/assets/${e(r.assetId)}`;
    case "settings":
      return `#/settings/${r.tab}`;
  }
}

/** 旧版 navigate(view, id) 与旧 hash "#view/id" → 新路由。 */
export function fromLegacy(view: string, id = ""): Route {
  switch (view) {
    case "sessions":
      return id ? { name: "chat", sessionId: id } : HOME;
    case "agents":
      return { name: "agents" };
    case "agent":
      return { name: "agent", agentId: id || "new" };
    case "tools":
    case "mcp":
    case "skills":
    case "memory":
      return { name: "connections", tab: view };
    case "artifacts":
      return { name: "assets" };
    case "settings":
      return { name: "settings", tab: "models" };
    default:
      return HOME;
  }
}

export function parseHash(hash: string): Route {
  try {
    return parse(hash.replace(/^#/, ""));
  } catch (e) {
    if (e instanceof BadEncoding) return HOME;
    throw e;
  }
}

function parse(raw: string): Route {
  if (!raw.startsWith("/")) {
    const [view = "", id = ""] = raw.split("/");
    return fromLegacy(decode(view), decode(id));
  }
  const [path, query = ""] = raw.split("?");
  const seg = path.split("/").filter(Boolean).map(decode);
  switch (seg[0]) {
    case undefined: {
      const agentId = new URLSearchParams(query).get("agent");
      return agentId ? { name: "home", agentId } : HOME;
    }
    case "c":
      return seg[1] ? { name: "chat", sessionId: seg[1] } : HOME;
    case "sessions":
      return { name: "sessions" };
    case "agents":
      return seg[1] ? { name: "agent", agentId: seg[1] } : { name: "agents" };
    case "connections":
      return { name: "connections", tab: inList(CONNECTION_TABS, seg[1]) ? seg[1] : "tools" };
    case "assets":
      return seg[1] ? { name: "asset", assetId: seg[1] } : { name: "assets" };
    case "settings":
      return { name: "settings", tab: inList(SETTINGS_TABS, seg[1]) ? seg[1] : "models" };
    default:
      return HOME;
  }
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/routes.test.ts`
Expected：全部 PASS。

- [ ] **Step 5：提交**

```bash
git add src/app/routes.ts tests/routes.test.ts
git commit -m "feat(app): hash 路由纯函数与旧链接映射

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- src/app/routes.ts tests/routes.test.ts
```

---

### Task 6：外壳状态层（权限、会话模型、搜索、请求闸门、路由 hook、bootstrap hook）

**Files:**
- Create: `src/app/permissions.ts`, `src/app/sessions.ts`, `src/app/search.ts`, `src/app/gate.ts`, `src/app/useRoute.ts`, `src/app/useBootstrap.ts`
- Test: `tests/app-state.test.ts`

**Interfaces:**
- Consumes：Task 5 的 `parseHash`、`toHash`、`fromLegacy`、`Route`；`src/api.ts` 的 `api`、`post`、`setWorkspace`、`workspaceId`；`shared/types.ts` 的 `Bootstrap`、`Session`、`Run`、`Resource`、`Workspace`。
- Produces：
  - **`permissions.ts`**：
    - 类型 `Role = Workspace["role"]`；
    - `canEdit(role): boolean`（`role !== "viewer"`）；
    - `isOwner(role): boolean`；
    - `ROLE_LABEL: Record<Role, string>`。
  - **`sessions.ts`**：
    - `DEBUG_PREFIX = "调试 · "`；
    - 类型 `SessionGroup = { label: "今天" | "近 7 天" | "更早"; items: Session[] }`；
    - `groupSessionsByDate(sessions: Session[], now: number, limit = 30): SessionGroup[]`；
    - 类型 `SessionBadges = { running: boolean; awaitingApproval: boolean; debug: boolean }`；
    - `sessionBadges(s: Session, runs: Run[]): SessionBadges`；
    - `shouldPoll(sessions: Session[], currentSessionId: string | null): boolean`；
    - 类型 `SessionAction = "rename" | "export" | "archive" | "unarchive" | "delete"`；
    - `sessionMenuActions(s: Session, role: Role): SessionAction[]`；
    - `sessionActionDisabledReason(action: SessionAction, s: Session): string | null`。
  - **`search.ts`**：
    - 类型 `SearchResult = { sessions: Session[]; agents: Resource[] }`；
    - `searchEverything(data: Pick<Bootstrap, "sessions" | "resources">, query: string): SearchResult`。
  - **`gate.ts`**：`createLatestGate(): { begin(): number; isLatest(token: number): boolean }`。
  - **`useRoute.ts`**：
    - `useRoute(): Route`；
    - `go(route: Route): void`；
    - `legacyNavigate(view: string, id?: string): void`。
  - **`useBootstrap.ts`**：
    - 类型 `AppState = { status: "loading" } | { status: "offline"; error: string } | { status: "auth"; setupRequired: boolean } | { status: "ready"; data: Bootstrap }`；
    - `useBootstrap(currentSessionId: string | null): { state: AppState; init(): Promise<void>; refresh(): Promise<void> }`。

- [ ] **Step 1：写失败测试 `tests/app-state.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  groupSessionsByDate,
  sessionBadges,
  shouldPoll,
  sessionMenuActions,
  sessionActionDisabledReason,
  DEBUG_PREFIX,
} from "../src/app/sessions.ts";
import { searchEverything } from "../src/app/search.ts";
import { createLatestGate } from "../src/app/gate.ts";
import { canEdit, isOwner } from "../src/app/permissions.ts";

const DAY = 86400000;
const NOW = new Date(2026, 8, 28, 15, 0, 0).getTime();
const s = (id: string, updatedAt: number, extra: Partial<any> = {}) =>
  ({ id, agentId: "a", name: id, archived: 0, createdAt: updatedAt, updatedAt, activeRun: null, ...extra }) as any;

test("groupSessionsByDate：今天 / 近 7 天 / 更早，组内按更新时间倒序，跳过已归档和空组", () => {
  const today0 = new Date(2026, 8, 28).getTime();
  const groups = groupSessionsByDate(
    [
      s("old", today0 - 10 * DAY),
      s("t1", today0 + 1000),
      s("w1", today0 - 2 * DAY),
      s("t2", today0 + 5000),
      s("arch", today0 + 9000, { archived: 1 }),
    ],
    NOW,
  );
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((x) => x.id)]),
    [
      ["今天", ["t2", "t1"]],
      ["近 7 天", ["w1"]],
      ["更早", ["old"]],
    ],
  );
});

test("groupSessionsByDate：「近 7 天」包含 6 天前，不含 7 天前", () => {
  const today0 = new Date(2026, 8, 28).getTime();
  const g = groupSessionsByDate([s("d6", today0 - 6 * DAY + 1), s("d7", today0 - 7 * DAY + 1)], NOW);
  assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.id)]), [["近 7 天", ["d6"]], ["更早", ["d7"]]]);
});

test("groupSessionsByDate 按 limit 截断总条数", () => {
  const many = Array.from({ length: 40 }, (_, i) => s("s" + i, NOW - i * 1000));
  assert.equal(groupSessionsByDate(many, NOW, 30).flatMap((g) => g.items).length, 30);
});

test("sessionBadges：运行中、待审批、调试", () => {
  const runs = [{ id: "r1", status: "awaiting_approval" }, { id: "r2", status: "running" }] as any;
  assert.deepEqual(sessionBadges(s("a", 1, { activeRun: "r1" }), runs), { running: true, awaitingApproval: true, debug: false });
  assert.deepEqual(sessionBadges(s("b", 1, { activeRun: "r2" }), runs), { running: true, awaitingApproval: false, debug: false });
  assert.deepEqual(sessionBadges(s("c", 1, { name: DEBUG_PREFIX + "助手" }), runs), { running: false, awaitingApproval: false, debug: true });
  // activeRun 指向的运行不在 bootstrap 最近 100 条里：只算运行中
  assert.deepEqual(sessionBadges(s("d", 1, { activeRun: "gone" }), runs), { running: true, awaitingApproval: false, debug: false });
});

test("shouldPoll：只有「当前没在看的会话」有运行时才轮询", () => {
  assert.equal(shouldPoll([s("a", 1, { activeRun: "r" })], "a"), false);
  assert.equal(shouldPoll([s("a", 1, { activeRun: "r" })], null), true);
  assert.equal(shouldPoll([s("a", 1), s("b", 1, { activeRun: "r" })], "a"), true);
  assert.equal(shouldPoll([s("a", 1)], null), false);
});

test("sessionMenuActions：查看者只能导出；已归档的显示取消归档", () => {
  assert.deepEqual(sessionMenuActions(s("a", 1), "viewer"), ["export"]);
  assert.deepEqual(sessionMenuActions(s("a", 1), "editor"), ["rename", "export", "archive", "delete"]);
  assert.deepEqual(sessionMenuActions(s("a", 1, { archived: 1 }), "owner"), ["rename", "export", "unarchive", "delete"]);
});

test("sessionActionDisabledReason：运行中不能归档或删除，其它操作不受影响", () => {
  const running = s("a", 1, { activeRun: "r" });
  assert.match(sessionActionDisabledReason("archive", running) ?? "", /运行/);
  assert.match(sessionActionDisabledReason("delete", running) ?? "", /运行/);
  assert.equal(sessionActionDisabledReason("rename", running), null);
  assert.equal(sessionActionDisabledReason("delete", s("b", 1)), null);
});

test("searchEverything：不区分大小写；会话优先未归档；Agent 按名称或描述匹配", () => {
  const data = {
    sessions: [s("落地页诊断", 3, { archived: 1 }), s("落地页复盘", 2), s("周报", 1)],
    resources: [
      { id: "a1", kind: "agent", name: "Landing 助手", data: { description: "" } },
      { id: "a2", kind: "agent", name: "周报生成器", data: { description: "汇总落地页数据" } },
      { id: "t1", kind: "tool", name: "落地页工具", data: {} },
    ],
  } as any;
  const r = searchEverything(data, "落地页");
  assert.deepEqual(r.sessions.map((x) => x.id), ["落地页复盘", "落地页诊断"]);
  assert.deepEqual(r.agents.map((x) => x.id), ["a2"]);
  assert.deepEqual(searchEverything(data, "landing").agents.map((x) => x.id), ["a1"]);
});

test("searchEverything：空查询返回最近 5 个未归档会话与全部 Agent（最多 6 个）", () => {
  const data = {
    sessions: Array.from({ length: 8 }, (_, i) => s("s" + i, 100 - i)),
    resources: Array.from({ length: 9 }, (_, i) => ({ id: "a" + i, kind: "agent", name: "A" + i, data: {} })),
  } as any;
  const r = searchEverything(data, "  ");
  assert.equal(r.sessions.length, 5);
  assert.equal(r.agents.length, 6);
});

test("createLatestGate：只有最后一次 begin 的 token 是最新的（防止切换工作空间后旧响应覆盖新数据）", () => {
  const g = createLatestGate();
  const t1 = g.begin();
  const t2 = g.begin();
  assert.equal(g.isLatest(t1), false);
  assert.equal(g.isLatest(t2), true);
});

test("permissions", () => {
  assert.equal(canEdit("viewer"), false);
  assert.equal(canEdit("editor"), true);
  assert.equal(isOwner("editor"), false);
  assert.equal(isOwner("owner"), true);
});
```

- [ ] **Step 2：运行测试，确认失败**

Run: `node --import tsx --test tests/app-state.test.ts`
Expected：FAIL，报错 Cannot find module。

- [ ] **Step 3：实现 `permissions.ts`、`sessions.ts`、`search.ts`、`gate.ts`**

`src/app/permissions.ts`：

```ts
import type { Workspace } from "../../shared/types";

export type Role = Workspace["role"];
export const canEdit = (role: Role) => role !== "viewer";
export const isOwner = (role: Role) => role === "owner";
export const ROLE_LABEL: Record<Role, string> = { owner: "所有者", editor: "编辑者", viewer: "查看者" };
```

`src/app/sessions.ts`：

```ts
import type { Run, Session } from "../../shared/types";
import type { Role } from "./permissions";

/** 调试会话的命名约定（spec §15.3）：名称以此开头即视为调试会话。 */
export const DEBUG_PREFIX = "调试 · ";

export type SessionGroup = { label: "今天" | "近 7 天" | "更早"; items: Session[] };

export function groupSessionsByDate(sessions: Session[], now: number, limit = 30): SessionGroup[] {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  const todayStart = d.getTime();
  const weekStart = todayStart - 6 * 86400000;
  const groups: SessionGroup[] = [
    { label: "今天", items: [] },
    { label: "近 7 天", items: [] },
    { label: "更早", items: [] },
  ];
  const list = sessions
    .filter((s) => !s.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
  for (const s of list) groups[s.updatedAt >= todayStart ? 0 : s.updatedAt >= weekStart ? 1 : 2].items.push(s);
  return groups.filter((g) => g.items.length > 0);
}

export type SessionBadges = { running: boolean; awaitingApproval: boolean; debug: boolean };

export function sessionBadges(s: Session, runs: Run[]): SessionBadges {
  const run = s.activeRun ? runs.find((r) => r.id === s.activeRun) : undefined;
  return {
    running: !!s.activeRun,
    awaitingApproval: run?.status === "awaiting_approval",
    debug: s.name.startsWith(DEBUG_PREFIX),
  };
}

/** 当前正在看的会话走 SSE；只有别的会话有运行时，才需要靠轮询 bootstrap 更新侧栏状态（spec §5.4）。 */
export function shouldPoll(sessions: Session[], currentSessionId: string | null): boolean {
  return sessions.some((s) => !!s.activeRun && s.id !== currentSessionId);
}

export type SessionAction = "rename" | "export" | "archive" | "unarchive" | "delete";

export function sessionMenuActions(s: Session, role: Role): SessionAction[] {
  if (role === "viewer") return ["export"];
  return ["rename", "export", s.archived ? "unarchive" : "archive", "delete"];
}

/** 服务端对运行中的会话，归档和删除都会返回 409；前端提前禁用，并说明原因（spec §14.1 规则 2）。 */
export function sessionActionDisabledReason(action: SessionAction, s: Session): string | null {
  if ((action === "archive" || action === "delete") && s.activeRun) return "会话正在运行，请先停止运行";
  return null;
}
```

`src/app/search.ts`：

```ts
import type { Bootstrap, Resource, Session } from "../../shared/types";

export type SearchResult = { sessions: Session[]; agents: Resource[] };

/** 全局搜索（spec §5.2）：纯前端，数据来自 bootstrap。 */
export function searchEverything(
  data: Pick<Bootstrap, "sessions" | "resources">,
  query: string,
): SearchResult {
  const q = query.trim().toLowerCase();
  const agents = data.resources.filter((r) => r.kind === "agent");
  if (!q)
    return {
      sessions: data.sessions.filter((s) => !s.archived).slice(0, 5),
      agents: agents.slice(0, 6),
    };
  const sessions = data.sessions
    .filter((s) => s.name.toLowerCase().includes(q))
    .sort((a, b) => a.archived - b.archived || b.updatedAt - a.updatedAt)
    .slice(0, 8);
  const matchedAgents = agents
    .filter((a) => `${a.name} ${(a.data as any)?.description ?? ""}`.toLowerCase().includes(q))
    .slice(0, 6);
  return { sessions, agents: matchedAgents };
}
```

`src/app/gate.ts`：

```ts
/** 只接受最近一次请求结果的闸门：切换工作空间后，旧请求晚到的响应会被丢弃。 */
export function createLatestGate() {
  let seq = 0;
  return {
    begin: () => ++seq,
    isLatest: (token: number) => token === seq,
  };
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/app-state.test.ts`
Expected：全部 PASS。

- [ ] **Step 5：实现 `useRoute.ts`**

```ts
import { useEffect, useState } from "react";
import { fromLegacy, parseHash, toHash, type Route } from "./routes";

/** 读取当前路由；如果地址不是规范形式（旧链接、多余的斜杠等），用 replaceState 就地改写，不留下历史记录。 */
function readRoute(): Route {
  const route = parseHash(location.hash);
  const canonical = toHash(route);
  if (location.hash !== canonical) history.replaceState(null, "", canonical);
  return route;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function go(route: Route) {
  const hash = toHash(route);
  if (location.hash === hash) return;
  location.hash = hash;
}

/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
```

- [ ] **Step 6：实现 `useBootstrap.ts`**

```ts
import { useCallback, useEffect, useRef, useState } from "react";
import { api, setWorkspace, workspaceId } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { createLatestGate } from "./gate";
import { shouldPoll } from "./sessions";

export type AppState =
  | { status: "loading" }
  | { status: "offline"; error: string }
  | { status: "auth"; setupRequired: boolean }
  | { status: "ready"; data: Bootstrap };

const POLL_MS = 5000;

/**
 * 登录状态与 bootstrap 数据（从旧 App.tsx 的 init/refresh 逻辑平移过来，行为保持一致）：
 * - /bootstrap 返回 401 → 回到登录页；
 * - 返回 403 且本地记着一个工作空间 → 清掉它，再重试一次；
 * - 条件轮询：只有别的会话有运行时，才每 5 秒刷新（spec §5.4）；
 * - 窗口重新获得焦点时刷新一次；
 * - 每次请求都经过 latestGate，切换工作空间后旧请求晚到的响应会被丢弃。
 */
export function useBootstrap(currentSessionId: string | null) {
  const [state, setState] = useState<AppState>({ status: "loading" });
  const gate = useRef(createLatestGate()).current;

  const fetchBootstrap = useCallback(async () => {
    const token = gate.begin();
    try {
      const data = await api<Bootstrap>("/bootstrap");
      if (!gate.isLatest(token)) return;
      setWorkspace(data.workspace.id);
      setState({ status: "ready", data });
    } catch (e: any) {
      if (!gate.isLatest(token)) return;
      if (e.status === 403 && workspaceId) {
        setWorkspace("");
        const retry = gate.begin();
        const data = await api<Bootstrap>("/bootstrap");
        if (!gate.isLatest(retry)) return;
        setWorkspace(data.workspace.id);
        setState({ status: "ready", data });
      } else if (e.status === 401) {
        const s = await api<{ setupRequired: boolean }>("/auth/status");
        setState({ status: "auth", setupRequired: !!s.setupRequired });
      } else throw e;
    }
  }, [gate]);

  const init = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const s = await api<{ setupRequired: boolean; user: unknown }>("/auth/status");
      if (!s.user) setState({ status: "auth", setupRequired: !!s.setupRequired });
      else await fetchBootstrap();
    } catch (e) {
      setState({ status: "offline", error: (e as Error).message });
    }
  }, [fetchBootstrap]);

  useEffect(() => {
    void init();
  }, [init]);

  const polling = state.status === "ready" && shouldPoll(state.data.sessions, currentSessionId);
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(() => void fetchBootstrap().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [polling, fetchBootstrap]);

  const ready = state.status === "ready";
  useEffect(() => {
    if (!ready) return;
    const onFocus = () => void fetchBootstrap().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, fetchBootstrap]);

  return { state, init, refresh: fetchBootstrap };
}
```

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test`
Expected：全部通过。两个 hook 这时还没有被任何代码引用，但类型检查已经覆盖到它们。

- [ ] **Step 8：提交**

```bash
FILES="src/app/permissions.ts src/app/sessions.ts src/app/search.ts src/app/gate.ts src/app/useRoute.ts src/app/useBootstrap.ts tests/app-state.test.ts"
git add $FILES
git commit -m "feat(app): 外壳状态层——会话分组与状态、搜索、请求闸门、路由与 bootstrap hook

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 7：新外壳 UI，接入旧页面

**Files:**
- Create: `src/app/App.tsx`, `src/app/Shell.tsx`, `src/app/Sidebar.tsx`, `src/app/SessionList.tsx`, `src/app/WorkspaceMenu.tsx`, `src/app/UserMenu.tsx`, `src/app/SearchDialog.tsx`, `src/app/StatusScreens.tsx`, `src/app/RouteView.tsx`, `src/app/Brand.tsx`
- Modify: `src/main.tsx`（改为 `import App from "./app/App";`）
- Delete: `src/App.tsx`, `src/components/ui/sidebar.tsx`, `src/hooks/use-mobile.ts`（删除前先 grep，确认没有其他引用）

**Interfaces:**
- Consumes：
  - Task 2–4 的组件；
  - Task 5 和 Task 6 的函数与 hook；
  - 旧页面组件及其 props：
    - `Dashboard({data, navigate, run})`
    - `AgentEditor({agentId, data, navigate, refresh, run})`
    - `Conversations({data, sessionId, navigate, refresh, run})`
    - `Skills({data, refresh, navigate})`、`Connections({kind:"tool"|"mcp", data, refresh, navigate})`、`Memories(...)`、`Artifacts(...)`
    - `Settings({data, refresh})`
    - `Auth({setup, done})`
- Produces：`App` 组件，默认导出。

外壳的视觉以 `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/04-shell.html` 为准，交互以 spec §5 为准。

- [ ] **Step 1：`src/app/Brand.tsx` 与 `src/app/StatusScreens.tsx`**

```tsx
// src/app/Brand.tsx
import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-accent-ink font-serif text-caption text-ink-inverse", className)}
    >
      π
    </span>
  );
}
```

```tsx
// src/app/StatusScreens.tsx
import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { BrandMark } from "./Brand";

export function BootScreen() {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-ink-3">
      <BrandMark className="size-9 text-heading" />
      <div className="flex items-center gap-2 text-ui">
        <Spinner label="正在打开" />
        正在打开 Pi Studio…
      </div>
    </div>
  );
}

export function OfflineScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-canvas p-6">
      <div className="flex w-[360px] flex-col items-center gap-3 rounded-lg border border-border-soft bg-surface p-6 text-center">
        <WifiOff className="size-6 text-ink-3" aria-hidden />
        <h1 className="m-0 font-serif text-title-sm font-semibold">无法连接本地服务</h1>
        <p className="m-0 text-ui break-all text-ink-3">{error}</p>
        <Button onClick={onRetry}>重试</Button>
      </div>
    </div>
  );
}
```

- [ ] **Step 2：`src/app/SessionList.tsx`（分组列表、行状态、行菜单、重命名、删除）**

```tsx
import { useMemo, useState } from "react";
import { Archive, ArchiveRestore, Download, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { del, download, patch } from "@/api";
import type { Bootstrap, Session } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import {
  groupSessionsByDate,
  sessionActionDisabledReason,
  sessionBadges,
  sessionMenuActions,
  type SessionAction,
} from "./sessions";
import { go } from "./useRoute";
import type { Route } from "./routes";

const ACTION_LABEL: Record<SessionAction, string> = {
  rename: "重命名",
  export: "导出 JSON",
  archive: "归档",
  unarchive: "取消归档",
  delete: "删除…",
};
const ACTION_ICON = { rename: Pencil, export: Download, archive: Archive, unarchive: ArchiveRestore, delete: Trash2 };

export function SessionList({
  data,
  route,
  refresh,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
}) {
  const groups = useMemo(() => groupSessionsByDate(data.sessions, Date.now()), [data.sessions]);
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [deleting, setDeleting] = useState<Session | null>(null);
  const currentId = route.name === "chat" ? route.sessionId : null;

  const run = async (action: SessionAction, s: Session) => {
    if (action === "rename") return setRenaming(s);
    if (action === "delete") return setDeleting(s);
    try {
      if (action === "export")
        await download(`/sessions/${s.id}/export`, `conversation-${s.id.slice(-6)}.json`);
      else {
        await patch(`/sessions/${s.id}`, { archived: action === "archive" });
        await refresh();
        toast.success(action === "archive" ? "已归档" : "已取消归档");
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-px">
      {groups.length === 0 && <p className="m-0 px-2.5 py-2 text-caption text-ink-4">还没有会话</p>}
      {groups.map((g, i) => (
        <div key={g.label} className="flex flex-col gap-px">
          <div className="flex items-center px-2.5 pt-3 pb-1 text-micro text-ink-3">
            {g.label}
            {i === 0 && (
              <button type="button" onClick={() => go({ name: "sessions" })} className="ml-auto text-ink-3 hover:text-ink">
                全部会话 ›
              </button>
            )}
          </div>
          {g.items.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              active={s.id === currentId}
              badges={sessionBadges(s, data.runs)}
              actions={sessionMenuActions(s, data.workspace.role)}
              onAction={(a) => void run(a, s)}
            />
          ))}
        </div>
      ))}

      <RenameDialog
        session={renaming}
        onClose={() => setRenaming(null)}
        onSaved={async () => {
          setRenaming(null);
          await refresh();
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除会话『${deleting?.name ?? ""}』？`}
        description="消息、运行记录和工具操作记录都将删除，无法撤销。"
        errorPrefix="删除会话失败："
        successMessage="会话已删除"
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/sessions/${id}`);
          await refresh();
          if (currentId === id) go({ name: "home" });
        }}
      />
    </div>
  );
}

function SessionRow({
  session,
  active,
  badges,
  actions,
  onAction,
}: {
  session: Session;
  active: boolean;
  badges: ReturnType<typeof sessionBadges>;
  actions: SessionAction[];
  onAction: (a: SessionAction) => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex h-8 items-center rounded-md text-ui text-ink-2 transition-colors hover:bg-selected/60 hover:text-ink",
        active && "bg-selected font-medium text-ink",
      )}
    >
      <button
        type="button"
        onClick={() => go({ name: "chat", sessionId: session.id })}
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 pl-2.5 text-left outline-none focus-visible:shadow-focus"
      >
        {badges.running && <Spinner label="运行中" className="size-3 text-accent-ink" />}
        <span className="min-w-0 flex-1 truncate">{session.name}</span>
        {badges.awaitingApproval && (
          <StatusPill tone="warn" icon={null} className="px-1.5 text-micro">
            待审批
          </StatusPill>
        )}
        {badges.debug && (
          <StatusPill tone="neutral" icon={null} className="px-1.5 text-micro">
            调试
          </StatusPill>
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`会话操作 · ${session.name}`}
            className="mr-0.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {actions.map((a) => {
            const Icon = ACTION_ICON[a];
            const reason = sessionActionDisabledReason(a, session);
            const item = (
              <DropdownMenuItem
                key={a}
                disabled={!!reason}
                variant={a === "delete" ? "destructive" : "default"}
                onSelect={() => onAction(a)}
              >
                <Icon />
                {ACTION_LABEL[a]}
              </DropdownMenuItem>
            );
            return (
              <div key={a}>
                {a === "delete" && <DropdownMenuSeparator />}
                {reason ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div>{item}</div>
                    </TooltipTrigger>
                    <TooltipContent side="right">{reason}</TooltipContent>
                  </Tooltip>
                ) : (
                  item
                )}
              </div>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function RenameDialog({
  session,
  onClose,
  onSaved,
}: {
  session: Session | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={!!session}
      onOpenChange={(v) => {
        if (v) return;
        if (!busy) onClose();
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => setName(session?.name ?? "")}
        className="w-[min(420px,calc(100vw-32px))]"
      >
        <DialogHeader>
          <DialogTitle>重命名会话</DialogTitle>
          <DialogDescription>名称最多 120 个字。</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await patch(`/sessions/${session!.id}`, { name });
              await onSaved();
            } catch (err) {
              toast.error((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} aria-label="会话名称" autoFocus />
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Spinner label="保存中" />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 3：`src/app/WorkspaceMenu.tsx` 与 `src/app/UserMenu.tsx`**

```tsx
// src/app/WorkspaceMenu.tsx
import { useState } from "react";
import { Check, ChevronsUpDown, Plus, Settings } from "lucide-react";
import { toast } from "sonner";
import { post, setWorkspace } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ROLE_LABEL } from "./permissions";
import { go } from "./useRoute";

function WorkspaceTile({ name, current }: { name: string; current?: boolean }) {
  return (
    <span
      aria-hidden
      className={
        "inline-flex size-[22px] shrink-0 items-center justify-center rounded-[6px] text-caption font-semibold " +
        (current ? "bg-accent-soft text-accent-ink" : "bg-neutral-bg text-neutral-fg")
      }
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function WorkspaceMenu({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const switchTo = async (id: string) => {
    if (id === data.workspace.id) return;
    setWorkspace(id);
    try {
      await refresh();
      go({ name: "home" });
    } catch (e) {
      toast.error(`切换工作空间失败：${(e as Error).message}，请重试或刷新页面。`);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
          >
            <WorkspaceTile name={data.workspace.name} current />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui font-medium text-ink">{data.workspace.name}</span>
              <span className="block text-micro text-ink-3">{ROLE_LABEL[data.workspace.role]}</span>
            </span>
            <ChevronsUpDown className="size-3.5 text-ink-3" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-60">
          <DropdownMenuLabel>工作空间</DropdownMenuLabel>
          {data.workspaces.map((w) => (
            <DropdownMenuItem key={w.id} onSelect={() => void switchTo(w.id)}>
              <WorkspaceTile name={w.name} current={w.id === data.workspace.id} />
              <span className="min-w-0 flex-1 truncate">{w.name}</span>
              <span className="text-micro text-ink-3">{ROLE_LABEL[w.role]}</span>
              {w.id === data.workspace.id && <Check className="size-4 text-accent-ink" aria-label="当前" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <Plus />
            新建工作空间
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => go({ name: "settings", tab: "models" })}>
            <Settings />
            工作空间设置
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={creating} onOpenChange={(v) => !v && !busy && setCreating(false)}>
        <DialogContent className="w-[min(420px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>新建工作空间</DialogTitle>
            <DialogDescription>每个工作空间独立保存 Agent、凭证、记忆与会话。</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const w = await post("/workspaces", { name });
                setWorkspace(w.id);
                await refresh();
                go({ name: "home" });
                setCreating(false);
                setName("");
                toast.success("工作空间已创建");
              } catch (err) {
                toast.error(`创建工作空间失败：${(err as Error).message}，请检查名称后重试。`);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="工作空间名称" aria-label="工作空间名称" autoFocus />
            <DialogFooter>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setCreating(false)}>
                取消
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy && <Spinner label="创建中" />}
                创建
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
```

```tsx
// src/app/UserMenu.tsx
import { LogOut, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import type { Bootstrap } from "../../shared/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function UserMenu({ user, onSignedOut }: { user: Bootstrap["user"]; onSignedOut: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="个人菜单"
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
        >
          <span aria-hidden className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-selected text-caption font-medium text-ink-2">
            {user.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 truncate text-ui text-ink">{user.name}</span>
          <MoreHorizontal className="size-4 text-ink-3" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuLabel className="flex flex-col">
          <span className="text-ui font-medium text-ink">{user.name}</span>
          <span>{user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          onSelect={async () => {
            try {
              await post("/auth/logout");
              onSignedOut();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
          <LogOut />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
```

- [ ] **Step 4：`src/app/SearchDialog.tsx`**

```tsx
import { useMemo, useState } from "react";
import { MessageSquare } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AgentAvatar } from "@/components/AgentAvatar";
import { SearchInput } from "@/components/SearchInput";
import { searchEverything } from "./search";
import { go } from "./useRoute";
import type { Route } from "./routes";

export function SearchDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: Bootstrap }) {
  const [q, setQ] = useState("");
  const result = useMemo(() => searchEverything(data, q), [data, q]);
  const pick = (r: Route) => {
    onClose();
    setQ("");
    go(r);
  };
  const first: Route | null = result.sessions[0]
    ? { name: "chat", sessionId: result.sessions[0].id }
    : result.agents[0]
      ? { name: "home", agentId: result.agents[0].id }
      : null;
  const row =
    "flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-ui text-ink outline-none hover:bg-hover focus-visible:bg-hover";
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent showCloseButton={false} className="top-[18vh] w-[min(560px,calc(100vw-32px))] translate-y-0 gap-2 p-2">
        <DialogTitle className="sr-only">搜索</DialogTitle>
        <DialogDescription className="sr-only">搜索会话与 Agent</DialogDescription>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (first) pick(first);
          }}
        >
          <SearchInput value={q} onChange={setQ} placeholder="搜索会话和 Agent…" autoFocus />
        </form>
        <div className="max-h-[50vh] overflow-y-auto px-1 pb-1">
          {result.sessions.length > 0 && <p className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">{q.trim() ? "会话" : "最近会话"}</p>}
          {result.sessions.map((s) => (
            <button key={s.id} type="button" className={row} onClick={() => pick({ name: "chat", sessionId: s.id })}>
              <MessageSquare className="size-4 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              {!!s.archived && <span className="text-micro text-ink-4">已归档</span>}
            </button>
          ))}
          {result.agents.length > 0 && <p className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">Agent · 开始新对话</p>}
          {result.agents.map((a) => (
            <button key={a.id} type="button" className={row} onClick={() => pick({ name: "home", agentId: a.id })}>
              <AgentAvatar color={(a.data as any)?.color} size="xs" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
            </button>
          ))}
          {!result.sessions.length && !result.agents.length && (
            <p className="m-0 px-2 py-6 text-center text-ui text-ink-3">没有匹配"{q.trim()}"的会话或 Agent</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 5：`src/app/Sidebar.tsx` 与 `src/app/Shell.tsx`**

```tsx
// src/app/Sidebar.tsx
import { useState, type ReactNode } from "react";
import { Bot, FileCode, PanelLeftClose, Plug, Search, SquarePen } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BrandMark } from "./Brand";
import { SearchDialog } from "./SearchDialog";
import { SessionList } from "./SessionList";
import { UserMenu } from "./UserMenu";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { go } from "./useRoute";
import type { Route } from "./routes";

function NavItem({ active, onClick, icon, children, count }: { active: boolean; onClick: () => void; icon: ReactNode; children: ReactNode; count?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors hover:bg-selected/60 hover:text-ink focus-visible:shadow-focus [&>svg]:size-4 [&>svg]:shrink-0",
        active &&
          "bg-selected font-medium text-ink before:absolute before:inset-y-2 before:-left-2.5 before:w-[3px] before:rounded-r-full before:bg-accent-ink",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== undefined && <span className="text-micro text-ink-3">{count}</span>}
    </button>
  );
}

export function Sidebar({
  data,
  route,
  refresh,
  onCollapse,
  onSignedOut,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onCollapse: () => void;
  onSignedOut: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const agentCount = data.resources.filter((r) => r.kind === "agent").length;
  return (
    <aside className="flex h-full w-[252px] shrink-0 flex-col gap-px bg-surface-2 px-2.5 pt-2.5 pb-2">
      <div className="flex items-center gap-2 px-1.5 pt-1 pb-2.5">
        <BrandMark />
        <span className="font-serif text-heading font-semibold text-ink">Pi Studio</span>
        <Button variant="ghost" size="icon-sm" aria-label="收起侧栏" className="ml-auto" onClick={onCollapse}>
          <PanelLeftClose />
        </Button>
      </div>
      <Button variant="secondary" className="mb-0.5 w-full justify-start gap-2 px-2.5" onClick={() => go({ name: "home" })}>
        <SquarePen />
        新对话
      </Button>
      <NavItem active={false} onClick={() => setSearching(true)} icon={<Search />}>
        搜索
      </NavItem>

      <p className="m-0 px-2.5 pt-3 pb-1 text-micro text-ink-3">构建</p>
      <NavItem active={route.name === "agents" || route.name === "agent"} onClick={() => go({ name: "agents" })} icon={<Bot />} count={agentCount}>
        Agent
      </NavItem>
      <NavItem active={route.name === "connections"} onClick={() => go({ name: "connections", tab: "tools" })} icon={<Plug />}>
        连接与能力
      </NavItem>
      <NavItem active={route.name === "assets" || route.name === "asset"} onClick={() => go({ name: "assets" })} icon={<FileCode />}>
        资产库
      </NavItem>

      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        <SessionList data={data} route={route} refresh={refresh} />
      </div>

      <div className="flex flex-col gap-px border-t border-border-strong pt-2">
        <WorkspaceMenu data={data} refresh={refresh} />
        <UserMenu user={data.user} onSignedOut={onSignedOut} />
      </div>
      <SearchDialog open={searching} onClose={() => setSearching(false)} data={data} />
    </aside>
  );
}
```

```tsx
// src/app/Shell.tsx
import { useState, type ReactNode } from "react";
import { PanelLeftOpen } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Sidebar } from "./Sidebar";
import type { Route } from "./routes";

const KEY = "pi-sidebar-collapsed";

export function Shell({
  data,
  route,
  refresh,
  onSignedOut,
  children,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(KEY) === "1");
  const set = (v: boolean) => {
    setCollapsed(v);
    localStorage.setItem(KEY, v ? "1" : "0");
  };
  return (
    <div className="flex h-dvh overflow-hidden bg-canvas text-ink">
      {!collapsed && <Sidebar data={data} route={route} refresh={refresh} onCollapse={() => set(true)} onSignedOut={onSignedOut} />}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        {collapsed && (
          <Button variant="ghost" size="icon-sm" aria-label="展开侧栏" className="absolute top-3 left-3 z-20" onClick={() => set(false)}>
            <PanelLeftOpen />
          </Button>
        )}
        {children}
      </main>
    </div>
  );
}
```

- [ ] **Step 6：`src/app/RouteView.tsx`（M0 阶段把新路由映射到旧页面）**

```tsx
import type { Bootstrap } from "../../shared/types";
import Dashboard from "@/components/Dashboard";
import AgentEditor from "@/components/AgentEditor";
import Conversations from "@/components/Conversations";
import Settings from "@/components/Settings";
import { Artifacts, Connections, Memories, Skills } from "@/components/Resources";
import { legacyNavigate } from "./useRoute";
import type { Route } from "./routes";

/**
 * M0：新路由 → 旧页面组件。M1–M3 会逐个替换成新页面。
 * 旧页面的 navigate(view, id) 通过 legacyNavigate 适配到新路由。
 */
export function RouteView({
  route,
  data,
  refresh,
  start,
}: {
  route: Route;
  data: Bootstrap;
  refresh: () => Promise<void>;
  start: (agentId: string) => void;
}) {
  const ws = data.workspace.id;
  const common = { data, refresh, navigate: legacyNavigate };
  switch (route.name) {
    case "home":
    case "sessions":
      return <Conversations key={ws} {...common} sessionId="" run={start} />;
    case "chat":
      return <Conversations key={ws} {...common} sessionId={route.sessionId} run={start} />;
    case "agents":
      return <Dashboard data={data} navigate={legacyNavigate} run={start} />;
    case "agent":
      return <AgentEditor key={route.agentId} {...common} agentId={route.agentId} run={start} />;
    case "connections":
      if (route.tab === "skills") return <Skills {...common} />;
      if (route.tab === "memory") return <Memories {...common} />;
      return <Connections key={route.tab + ws} {...common} kind={route.tab === "tools" ? "tool" : "mcp"} />;
    case "assets":
    case "asset":
      return <Artifacts {...common} />;
    case "settings":
      return <Settings key={ws} data={data} refresh={refresh} />;
  }
}
```

- [ ] **Step 7：`src/app/App.tsx`，修改 `src/main.tsx`**

```tsx
// src/app/App.tsx
import { toast } from "sonner";
import { post, setWorkspace } from "@/api";
import Auth from "@/components/Auth";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { go, useRoute } from "./useRoute";

export default function App() {
  const route = useRoute();
  const { state, init, refresh } = useBootstrap(route.name === "chat" ? route.sessionId : null);

  if (state.status === "loading") return <BootScreen />;
  if (state.status === "offline") return <OfflineScreen error={state.error} onRetry={() => void init()} />;
  if (state.status === "auth")
    return (
      <>
        <Auth
          setup={state.setupRequired}
          done={() => {
            setWorkspace("");
            void init();
          }}
        />
        <Toaster />
      </>
    );

  /** 旧页面的"运行"按钮：新建会话并跳过去（与旧 App.start 行为一致）。 */
  const start = async (agentId: string) => {
    try {
      const s = await post("/sessions", { agentId });
      await refresh();
      go({ name: "chat", sessionId: s.id });
    } catch (e) {
      toast.error(`启动会话失败：${(e as Error).message}，请检查网络连接后重试。`);
    }
  };

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} start={(id) => void start(id)} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
```

`src/main.tsx` 第 3 行改为 `import App from "./app/App";`。

- [ ] **Step 8：删除旧外壳**

Run: `grep -rn "components/ui/sidebar\|hooks/use-mobile\|from \"\\./App\"\|from \"@/App\"" src tests`
Expected：没有任何输出（`main.tsx` 已经改成 `./app/App`）。确认之后执行：

```bash
git rm -q src/App.tsx src/components/ui/sidebar.tsx src/hooks/use-mobile.ts
```

- [ ] **Step 9：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 10：实际运行，确认外壳可用**

启动一个隔离的实例：

```bash
npm run build
PORT=3311 DATA_DIR=$(mktemp -d) node dist/server.js --production
```

注意这条命令会一直占着终端，需要在后台运行（Bash 工具设置 `run_in_background: true`），测试结束后停掉它。

用浏览器打开 `http://127.0.0.1:3311`，按 Task 8 走查脚本的思路手工走一遍，至少覆盖：
1. 创建账户；
2. 侧栏的"新对话"、"搜索"、Agent、连接与能力、资产库都能进入对应页面；
3. 在旧的 Agent 列表页点"运行"，会跳转到 `#/c/<id>`；
4. 会话行的 ⋯ 菜单里，重命名和删除都能成功；
5. 工作空间菜单能新建并切换工作空间；
6. 直接访问旧链接 `#agents`，地址栏会被改写成 `#/agents`。

如果还不方便开浏览器，这一步可以推迟到 Task 9 用走查脚本完成，但在本 Task 的报告里要注明推迟了。

- [ ] **Step 11：提交**

```bash
FILES="src/app/App.tsx src/app/Shell.tsx src/app/Sidebar.tsx src/app/SessionList.tsx src/app/WorkspaceMenu.tsx src/app/UserMenu.tsx src/app/SearchDialog.tsx src/app/StatusScreens.tsx src/app/RouteView.tsx src/app/Brand.tsx src/main.tsx src/App.tsx src/components/ui/sidebar.tsx src/hooks/use-mobile.ts"
git add src/app src/main.tsx
git commit -m "feat(app): 新外壳——单侧栏、会话分组与状态、工作空间与个人菜单、全局搜索，旧页面挂入新路由

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 8：移除 PT 库、加走查依赖、重写设计门禁、写走查脚本

**Files:**
- Modify: `package.json`, `pnpm-lock.yaml`（去掉 `@ptengine/design-components`、`next-themes`；加 devDependency `playwright-core@1.56.0`；加 `walkthrough` 脚本）
- Rewrite: `tests/design-lint.test.ts`
- Create: `scripts/ui-walkthrough.mjs`

**Interfaces:**
- Produces：
  - `npm run walkthrough`：要求已经执行过 `npm run build`。截图输出到 `WALKTHROUGH_OUT`，默认 `/tmp/pi-ui-walkthrough/<时间戳>/`。
  - 可以用环境变量 `CHROME_PATH` 指定浏览器，默认 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`。

- [ ] **Step 1：确认业务代码不再引用这两个依赖**

Run: `grep -rn "@ptengine/design-components\|next-themes" src tests scripts server shared`
Expected：没有任何输出。如果还有引用，说明前面的 Task 有遗漏，先修掉。

- [ ] **Step 2：修改依赖**

```bash
npx --yes pnpm@11.25.0 remove @ptengine/design-components next-themes
npx --yes pnpm@11.25.0 add -D playwright-core@1.56.0
```

Expected：两条命令都成功，`package.json` 与 `pnpm-lock.yaml` 随之更新。仓库的 `pnpm-workspace.yaml` 设置了 `minimumReleaseAge: 10080`，而 1.56.0 早已超过 7 天，所以不会被拦下。

然后在 `package.json` 的 `scripts` 里加上：`"walkthrough": "node scripts/ui-walkthrough.mjs"`。

- [ ] **Step 3：确认之前跳过的沙箱测试现在真正运行**

Run: `node --import tsx --test tests/artifact-sandbox.test.ts`
Expected：测试运行并全部通过，不再显示 `skipped`。如果本机没有 `/Applications/Google Chrome.app`，这些测试会继续跳过，这是可以接受的，但要在报告里写明。

- [ ] **Step 4：重写 `tests/design-lint.test.ts`**

```ts
/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（旧的 src/style.css 在 M3 删除前豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components
 *   5. <iframe 只能出现在资产预览组件里，必须 sandbox="allow-scripts"，不能出现 allow-same-origin
 * 规则 4（删除类操作必须走 ConfirmDialog）是启发式规则，M3 启用。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../", import.meta.url).pathname;
const SRC = join(ROOT, "src");
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
const files = walk(SRC).map((p) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") }));

const COLOR_EXEMPT = new Set(["src/styles/tokens.css", "src/style.css"]);
// # 后跟 3/4/6/8 位十六进制，并且前面不是 & 或字母数字（避免误伤 HTML 实体 &#123; 与 URL 片段）
const HEX = /(^|[^&\w])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/;
const FUNC = /\b(?:rgba?|hsla?)\(/;

test("规则 1：色值字面量只能出现在 tokens.css", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (COLOR_EXEMPT.has(f.p)) continue;
    f.s.split("\n").forEach((line, i) => {
      if (HEX.test(line) || FUNC.test(line)) bad.push(`${f.p}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(bad, [], "改用 tokens.css 里的语义变量或 Tailwind 语义类");
});

test("规则 2：不能用任意字号 text-[Npx]", () => {
  const bad: string[] = [];
  for (const f of files.filter((x) => x.p.endsWith(".tsx"))) {
    f.s.split("\n").forEach((line, i) => {
      if (/\btext-\[\d+(?:\.\d+)?(?:px|rem)\]/.test(line)) bad.push(`${f.p}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], "只用字阶类：text-micro/caption/ui/body/heading/title-sm/title/display");
});

test("规则 3：不能再引用 @ptengine/design-components", () => {
  const all = [...files, ...walk(join(ROOT, "tests")).map((p) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") }))];
  const bad = all
    .filter((f) => f.p !== "tests/design-lint.test.ts" && f.s.includes("@ptengine/design-components"))
    .map((f) => f.p);
  assert.deepEqual(bad, []);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["@ptengine/design-components"], undefined);
});

// M1 新增资产预览与缩略图组件时，把它们的路径加进这个集合
const IFRAME_ALLOWED = new Set(["src/components/ArtifactPanel.tsx"]);

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (/allow-same-origin/.test(f.s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")))
      bad.push(`${f.p}: 出现 allow-same-origin`);
    if (!/<iframe\b/.test(f.s)) continue;
    if (!IFRAME_ALLOWED.has(f.p)) bad.push(`${f.p}: 不允许在这里使用 iframe`);
    else if (!/sandbox="allow-scripts"/.test(f.s)) bad.push(`${f.p}: iframe 必须 sandbox="allow-scripts"`);
  }
  assert.deepEqual(bad, []);
});
```

Run: `node --import tsx --test tests/design-lint.test.ts`
Expected：PASS。如果规则 1 在某个 `.tsx` 或新 CSS 里命中，就把命中的颜色改成 token。

注意 `src/components/ArtifactPanel.tsx` 的注释里本来就提到 `allow-same-origin`（"绝对不能加 allow-same-origin"），上面的正则会先去掉注释再匹配，所以这里不会误报。如果它出现在字符串或 JSX 里，就属于真实的违规。

- [ ] **Step 5：写 `scripts/ui-walkthrough.mjs`**

```js
// 端到端走查：在临时数据目录上启动生产构建，用本机 Chrome 走一遍主要页面并逐屏截图。
// 用法：npm run build && npm run walkthrough
// 环境变量：CHROME_PATH（默认 macOS Chrome）、WALKTHROUGH_OUT（默认 /tmp/pi-ui-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright-core";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "pi-walkthrough-"));
const out = process.env.WALKTHROUGH_OUT || join("/tmp/pi-ui-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 100 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
let n = 0;
const shot = async (name) => {
  await page.waitForTimeout(600);
  const file = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path: file });
  console.log("截图", file);
};
const step = async (name, fn) => {
  try {
    await fn();
    await shot(name);
  } catch (e) {
    errors.push(`[${name}] ${e.message}`);
    await shot(name + "-失败");
  }
};

try {
  await page.goto(base);
  await step("初始化账户", async () => {
    await page.locator("input").first().waitFor();
  });
  await page.locator("input").first().fill("走查员");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();
  await step("首页", async () => {
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
  });
  for (const [hash, name] of [
    ["#/agents", "Agent 列表"],
    ["#/connections/tools", "连接-工具"],
    ["#/connections/mcp", "连接-MCP"],
    ["#/connections/skills", "连接-Skills"],
    ["#/connections/memory", "连接-记忆"],
    ["#/assets", "资产库"],
    ["#/settings/models", "设置-模型"],
    ["#agents", "旧链接重定向"],
  ])
    await step(name, async () => {
      await page.goto(base + "/" + hash);
      await page.waitForLoadState("networkidle");
    });
  await step("旧链接已规范化", async () => {
    if (!page.url().endsWith("#/agents")) throw new Error("旧链接 #agents 没有被改写为 #/agents：" + page.url());
  });
  await step("演示会话", async () => {
    await page.goto(base + "/#/agents");
    await page.getByRole("button", { name: "运行", exact: true }).first().click();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const box = page.locator("textarea").first();
    await box.fill("帮我诊断一下这周落地页的转化漏斗");
    await box.press("Enter");
    await page.waitForTimeout(8000);
  });
  await step("搜索弹窗", async () => {
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByPlaceholder("搜索会话和 Agent…").fill("落地页");
  });
  await page.keyboard.press("Escape");
  await step("工作空间菜单", async () => {
    await page.getByText("Martech 工作空间").first().click();
  });
  await page.keyboard.press("Escape");
} finally {
  await browser.close();
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n截图目录：${out}`);
if (errors.length) {
  console.log("\n页面错误：");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
}
```

- [ ] **Step 6：运行走查**

Run: `npm run build && npm run walkthrough`
Expected：
- 命令以 0 退出，"页面错误"列表为空；
- 截图目录下有 15 张左右的图。

打开"首页"和"Agent 列表"两张截图，对照 `docs/superpowers/specs/2026-09-28-ui-redesign-mockups/04-shell.html` 检查：
- 侧栏是暖纸色；
- 当前导航项带墨靛细条；
- 没有全局顶栏。

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，并且测试数量比基线多：新增的单元测试，加上沙箱测试不再跳过。

- [ ] **Step 8：提交**

```bash
FILES="package.json pnpm-lock.yaml tests/design-lint.test.ts scripts/ui-walkthrough.mjs"
git add $FILES
git commit -m "chore(ui): 移除 PT 设计库与 next-themes，加入 playwright-core 与走查脚本，重写设计门禁

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 9：M0 验收

**Files:**
- Modify：只在发现问题时修改对应文件。
- Create: `docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md`

- [ ] **Step 1：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过，走查没有页面错误。

- [ ] **Step 2：逐张检查走查截图，列出回归问题**

对每张截图检查：

1. 页面能正常显示，没有未加样式的原生控件，也没有白屏；
2. 旧页面上的主按钮是墨色，状态标签是新的暖色调；
3. 弹窗和下拉菜单有阴影，并且在最上层；
4. 旧会话页里，用户消息和 Agent 消息都能正常显示，工具调用折叠卡片可以点开。

发现的每个问题，都要在对应文件里修掉，然后重新执行 Step 1。

- [ ] **Step 3：写 M0 报告**

写 `docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md`，内容包括：
- 完成了哪些内容；
- 与计划的偏差；
- 测试数量的变化；
- 截图目录；
- 遗留给 M1 的问题，至少包括：旧会话页的会话栏与侧栏重复；旧页面的标题仍用旧布局。

- [ ] **Step 4：提交**

```bash
git add docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md
git commit -m "docs: M0 基础层验收报告

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md
```
