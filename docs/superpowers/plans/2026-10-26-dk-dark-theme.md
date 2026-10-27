# DK 暗色主题 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 全站三种外观（跟随系统 / 浅色 / 深色），存在账号上；暗色达到 WCAG AA；写死颜色有门禁；嵌入应用经 hostContext 拿到主题。

**Architecture:** 暗色取值继续放 `src/styles/tokens-dark.css`（`:root[data-theme="dark"]`），由 index.css 引入；`<html data-theme>` 由 index.html 首帧脚本与 `src/lib/theme.ts` 写入；账号存 `users.theme`。应用模板由生成脚本额外读 tokens-dark.css 生成暗色块，SDK 按 `<html data-kumi-theme="follow">` 跟随。

**Tech Stack:** React 19 + Tailwind v4 + Radix；Node http + TypeORM（sqlite / pg）；node:test；playwright-core 走查。

**Spec:** `docs/superpowers/specs/2026-10-26-dk-design.md`

## Global Constraints

- 外观取值：`"system" | "light" | "dark"`，默认 `system`；本机键 `kumi-theme`；cookie 名 `kumi-theme`。
- 色值字面量只允许在 `src/styles/tokens.css`、`src/styles/tokens-dark.css`、`server/page-tokens.ts`（及第六节列明的豁免）。
- 文案（zh / en / ja）：外观 / Appearance / 外観；跟随系统 / System / システムに合わせる；浅色 / Light / ライト；深色 / Dark / ダーク；外观没有换成：{error} / Couldn't change the appearance: {error} / 外観を変更できませんでした：{error}
- 不改 SKILL.md、系统提示、工具描述；不碰计费与 p2 业务逻辑；不装依赖；不碰 3008。
- 提交：`git commit -m "..." -- <精确路径>`，末行 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。

## Review Focus

- 本机存储被禁用（readStorage 抛错 / 返回 null）：首帧脚本与 theme.ts 不能抛错，按系统解析。→ Task 2 测试 `storage 不可用时按系统`。
- 账号存的值不合法（库里被写了别的字符串）：当作 null，不应用。→ Task 1 `normalizeThemePref` 测试。
- 选「跟随系统」后系统切换：立即跟随；选浅/深后系统切换：不变。→ Task 2 测试。
- 保存失败：退回原外观并提示。→ Task 3 测试（源码断言 + 逻辑函数测试）。
- 浅色应用（不跟随）嵌在深色 Kumi 里：iframe 不透明、不出现深底深字。→ Task 7 走查断言 iframe 内 body 背景色计算值。

---

### Task 1: 账号上的外观（shared + 迁移 + 接口）

**Files:**
- Create: `shared/theme.ts`、`server/db/migrations/1758000079700-UserTheme.ts`
- Modify: `server/db/entities.ts`（UserRow.theme + 列）、`server/db/data-source.ts`（注册迁移）、`server/auth.ts`（getUser 选出 theme）、`server/api.ts`（`PATCH /auth/theme`）、`shared/types.ts`（Bootstrap.user.theme）
- Test: `tests/user-theme.test.ts`

**Interfaces:**
- Produces: `THEME_PREFS`, `type ThemePref = "system" | "light" | "dark"`, `normalizeThemePref(v: unknown): ThemePref | null`；`PATCH /api/auth/theme {theme}` → `{ ok: true, theme }`；`/auth/status`、`/bootstrap` 的 `user.theme: ThemePref | null`。

- [ ] 测试：`normalizeThemePref("dark") === "dark"`、`("Dark") === null`、`(null) === null`；未登录 PATCH 401；`{theme:"sepia"}` 400；所有者 PATCH dark 后 `/auth/status` 与 `/bootstrap` 的 user.theme 为 "dark"，库里 users.theme = "dark"；新账号为 null。
- [ ] 跑测试确认失败 → 实现 → 通过 → 提交。

### Task 2: 前端主题核心（lib/theme + 首帧脚本 + 样式接线）

**Files:**
- Create: `src/lib/theme.ts`
- Modify: `index.html`（head 内联脚本 + theme-color）、`src/styles/index.css`（引入 tokens-dark.css）、`src/styles/base.css`（color-scheme 按主题）、`src/boot.tsx` 或拿 bootstrap 的地方（调用 `adoptAccountTheme`）
- Test: `tests/theme-client.test.ts`

**Interfaces:**
- Produces（`src/lib/theme.ts`）：`themePref(): ThemePref`、`resolvedTheme(): "light" | "dark"`、`setThemePref(p: ThemePref, o?: { persist?: boolean }): void`（应用 + 本机记住 + cookie）、`adoptAccountTheme(p: string | null | undefined): void`、`onThemeChange(cb: (t: "light"|"dark") => void): () => void`、`useResolvedTheme(): "light" | "dark"`、`useThemePref(): ThemePref`、`THEME_KEY = "kumi-theme"`、`THEME_BOOT_SCRIPT`（与 index.html 内联脚本同一份文本，测试核对）。

- [ ] 测试（node 下用假 document / matchMedia / localStorage 注入，`_setThemeEnvForTests`）：system + 系统深 → data-theme=dark；系统切浅 → light，监听器收到；pref=dark 时系统变化不改；`setThemePref("light")` 写 localStorage、cookie `kumi-theme=light`；`adoptAccountTheme("dark")` 应用、`adoptAccountTheme(null)` 不变、`adoptAccountTheme("x")` 不变；storage 抛错时不抛、按系统；`index.html` 含 `THEME_BOOT_SCRIPT` 原文；`index.css` 引入 tokens-dark.css；base.css 不再写死 `color-scheme: light`。
- [ ] 失败 → 实现 → 通过 → 提交。

### Task 3: 账号菜单「外观」+ Sonner 跟随

**Files:**
- Modify: `src/app/AccountMenu.tsx`、`src/components/ui/sonner.tsx`、`shared/i18n` 的 en / ja 字典
- Test: `tests/theme-menu.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `useThemePref`、`setThemePref`；Task 1 的接口。
- Produces: `chooseTheme(next, { prev, save, apply, notify })`（放在 `src/lib/theme.ts`，可测）：先 apply(next)，save 失败 → apply(prev) + notify(t("外观没有换成：{error}"))。

- [ ] 测试：`chooseTheme` 成功只 apply 一次且 save 收到 next；失败时 apply 回 prev 并 notify 一次；AccountMenu 源码含 `data-account-theme`、三项 `menuitemradio`、文案「外观」「跟随系统」「浅色」「深色」，位置在「语言」之前；sonner 传 `theme={useResolvedTheme()}`；en/ja 字典有五条译文。
- [ ] 失败 → 实现 → 通过 → 提交。

### Task 4: 暗色取值补全 + 阴影变量化 + 对比度测试 + lint 规则 18

**Files:**
- Modify: `src/styles/tokens.css`（阴影改引用 `--shadow-*-value` 变量）、`src/styles/tokens-dark.css`（补全 agent / data / brand / logo / 阴影）、`tests/design-lint.test.ts`（规则 18 的 1、2、4 条）
- Create: `tests/theme-contrast.test.ts`

- [ ] 测试：theme-contrast 按设计第四节的对，暗色全部达标，浅色只允许两对已知例外；lint 18.1 @theme 无色值；18.2 dark 覆盖完整且无多余名；18.4 src 无颜色关键字。先跑确认失败（dark 缺 data/agent，@theme 有 rgb）。
- [ ] 补值（数据色取 dataviz 暗色列，已验证）、阴影：`--pop-shadow`、`--composer-shadow`。
- [ ] `node scripts/build-mcp-app.mjs` 重新生成确认卡；`npm run gen:skills`；跑 engine-skill-creator / oauth / mcp-app 相关测试 → 提交。

### Task 5: 服务端页面跟随主题 + lint 18.3

**Files:**
- Create: `server/page-tokens.ts`（`PAGE_TOKENS`、`PAGE_TOKENS_DARK`、`pageThemeCss()`、`pageThemeAttr(req)`）
- Modify: `server/oauth-page.ts`、`server/oauth-server/authorize.ts`、`tests/oauth-page.test.ts`（核对两套）、`tests/design-lint.test.ts`（18.3）

- [ ] 测试：`PAGE_TOKENS_DARK` 与 tokens-dark.css 一致；cookie `kumi-theme=dark` 时回调页 `<html ... data-theme="dark">`，无 cookie 时无 data-theme 且 CSS 含 `prefers-color-scheme: dark`；server 下除豁免外无色值。
- [ ] 失败 → 实现 → 通过 → 提交。

### Task 6: 嵌入应用拿到主题

**Files:**
- Modify: `src/features/ui-host/AppView.tsx`、`src/features/ui-host/PreviewAppView.tsx`、`scripts/gen-builtin-skills.mjs`（`renderTheme(tokens, components, dark)`）、模板 `src/kumi-sdk.js`、`index.html`、`ui/tool-view.html`；重新生成 builtin-skills.generated.ts
- Test: `tests/engine-skill-creator.test.ts`（或新 `tests/app-theme-follow.test.ts`）

- [ ] 测试：renderTheme 输出含 `:root[data-theme="dark"]` 块且值来自 tokens-dark.css；SDK：`<html data-kumi-theme="follow">` 下握手 theme=dark → `data-theme="dark"`，host-context-changed light → `light`；没有该属性时不写；AppView / PreviewAppView 源码不再有 `theme: "light"` 字面量，用 `resolvedTheme()` 并在 `onThemeChange` 里 `setContext`。
- [ ] 失败 → 实现 → 通过 → 提交。

### Task 7: 走查与修暗色问题

**Files:**
- Create: `scripts/dk-walkthrough.mjs`（基于 d-walkthrough 的种子：首页今天、决策台、会话确认卡 / 对比卡 / 提问；另加图表卡、表格与代码块、来源胶囊、孵化环、设置、连接、本体、资产、应用、空状态、提示条、焦点环、登录页；1440 / 390；zh / en / ja；暗色为主，抽浅色对照；减少动态效果）
- 截图：`~/Downloads/kumi-research/roadmap-shots/dk/`

- [ ] 构建到独立目录，跑走查；断言：data-theme=dark、无页面错误、外观菜单键盘可达、切换后 iframe 收到主题；逐张看图，发现问题回到对应组件修（只改颜色类）。

### Task 8: 文档、复核、验证、验收页

- [ ] 文档：`docs/design-system.md` §10、`docs/ARCHITECTURE.md`、README、`docs/LAUNCH-CHECKLIST.md`、帮助站三语账号相关页。
- [ ] 两位 opus 复核（代码 / 设计打分），修 Critical + Important，每条先红后绿。
- [ ] `npm run check`、`npm test`、pg（`kumi_dk`）相关测试、帮助站 build。
- [ ] 验收页 `~/Downloads/kumi-research/roadmap-acceptance/dk.html`。
