# UI 重构 M3：其余页面与全局收尾（连接与能力、资产库、工作空间设置、登录与启动）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用新设计重写剩下的全部页面——`#/connections/:tab`（工具、MCP、Skills、记忆）、`#/assets` 与 `#/assets/:id`、`#/settings/:tab`（六个子页）、登录 / 初始化 / 启动 / 断连——然后删掉所有旧页面与兼容层（`Resources.tsx`、`Settings.tsx`、`Auth.tsx`、`ArtifactPanel.tsx`、`common.tsx`、`src/style.css`、`.legacy-page` / `LegacyPage` / `legacyNavigate`、Button 与 Badge 的旧 variant、tokens 里的旧别名），启用 design-lint 规则 3、4，规则 6 扫描整个 `src`，规则 1 不再豁免 `style.css`；走查补上连接页抽屉、设置页逐个子页和退出登录；最后写 M3 报告，汇总 M0–M3。

**Architecture:**
- **纯函数层**（全部 TDD）：`src/features/connections/model.ts`（Tab 计数、搜索、`primaryConnectionAction`、状态标签、OAuth 授权状态、版本差异）、`form.ts`（连接表单的草稿、联动、JSON 校验、请求体）、`skills/skills.ts`、`memory/memory.ts`、`src/features/assets/model.ts`、`src/features/settings/nav.ts`、`providers/providerForm.ts`、`members/members.ts`、`apiKeys/apiKeys.ts`、`audit/audit.ts`、`src/app/usage.ts`（谁在用这个资源）、`src/lib/url.ts`。
- **共享部件**（Task 1）：`Field` / `Pick` 的新位置 `src/components/Field.tsx`、抽屉表单行 `FormRow` / `SwitchRow`、页顶权限说明 `PermissionNote`、筛选胶囊 `FilterChips`、未保存确认 `useDiscardGuard`（接 M2 的 `leaveGuard`）、`readOnlyGuard` 挪到 `src/components/readOnly.ts`、`ConfirmDialog` 加 `blockedReason`；Task 2 再加资源列表行 `ResourceRow`。
- **视图层**：每个页面一个目录，列表 + 右侧抽屉（Skill 上传与 API Key 明文是居中弹窗），全部复用 M0 的 `Drawer`、`EmptyState`、`PageHeader`、`SearchInput`、`StatusPill`、`ConfirmDialog`、`AssetFrame`。
- **不改后端**。后端做不到的 spec 要求一律用纯前端方案，代价写在"裁定"一节。

**Tech Stack:** React 19 · Tailwind 4 · radix-ui · sonner · lucide-react · node:test + tsx · playwright-core + 系统 Chrome（只用于实跑与走查）

**Spec:** `docs/superpowers/specs/2026-09-28-ui-redesign-design.md`，重点是 §4、§10–§14、§16、§17、§18.2（规则 3、4）、§18.3、§19 的 M3 一行。配套资料：
- 功能基线：`docs/superpowers/specs/2026-09-28-ui-redesign-baseline.md` §0、§4–§7（"基线对照"一节逐条列出去向）；
- mockup：`docs/superpowers/specs/2026-09-28-ui-redesign-mockups/06-other-screens.html` 的"连接与能力""资产库""工作空间设置""登录 / 初始化"四段，外壳对照 `04-shell.html`；
- M0 报告 `docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md`（"遗留"两节）、M1 报告 `…-m1-report.md`（"已知后端问题"、附录 A.5）、M2 计划与报告（`…-m2-build.md`、`…-m2-report.md`，尤其是"给 M3 作者的注意事项"）；
- **技术事实**：`.superpowers/sdd/m3-facts.md`（接口的实测响应、错误文案、OAuth 与审计游标的实测、请求体上限、浏览器行为、对 M2 的依赖）。计划里出现的每个接口、字段、组件 props 都以它为准；m2-facts 的版本语义同样适用。

**起点：M2 完成后的 HEAD**（M2 Task 1–10 与 M2 报告都已提交）。开始 Task 1 之前：
1. 读 M2 报告的"给 M3 作者的注意事项"，对照 m3-facts §15 的依赖表逐条确认：`src/app/leaveGuard.ts`（单槽，裁定 M3-24）、`useRoute.ts` 的 `createHashGuard` / `replaceRoute`（带 bypass；`7f1ebc7` 起目标等于当前地址时直接返回）、`src/features/agents/editor/readOnly.ts`、`RuntimeSections.tsx` 对 `@/components/common` 的 `Pick` 引用、`src/features/agents/capabilities.ts` 的 `mcpState` / `mcpToolsText`（Task 3 改成共享模块）、`tests/agent-unsaved.test.ts` 对 `UserMenu` / `WorkspaceMenu` 的断言、走查脚本里 M2 的块与查看者成员。
2. Task 1 的第一步是 `git diff bbe4596..HEAD --stat`：预检评审在 `bbe4596`（M2 Task 1–9）上把本计划完整套过一遍，修订后又在 `a14540a` 上重跑；这之后 M2 的验收修复改到的文件，逐个核对本计划写到的锚点还在不在（Task 1 Step 1 列了要看的文件）。
3. 验证情况：预检评审在 `bbe4596` 的真实代码上套用了 Task 1–13（锚点全部恰好命中 1 次），`tsc`、678 个测试、`build`、走查 51 步、t2–t12 全部通过。按评审修订之后，在 `a14540a`（M2 Task 1–9 与 Task 8 修复轮）的真实代码上逐个 Task 重做了一遍：每个 Task 结束时的中间状态都跑过 `tsc --noEmit` 与全部 node 测试（Task 13 之后 685 个），Task 2、3、8、9 的中间状态跑过各自的浏览器脚本，最终状态跑过 `npm run build`、走查（52 张截图、没有页面错误）与 t2–t12 全部脚本。

## 修订记录

- 2026-09-29：根据执行前的预检评审（`.superpowers/sdd/m3-plan-review.md`）与控制端裁定（`.superpowers/sdd/m3-plan-rulings.md`）修订：
  - C1：新建 MCP 点「保存并测试」、测试失败时，抽屉就地换成"编辑已保存的这一条"（`ConnectionsTab` 的抽屉 key 改用打开计数，`onShow` 不重新挂载），t3 补"只剩 1 个同名 MCP"的用例；OAuth 还没授权时底栏不给「保存并测试」（裁定 M3-25）。
  - I1：已存密钥是否沿用按服务端规则算（`form.ts` 的 `savedSecretAfterSave`），`ConnectionFields` 新增 `authSwitchNote`，补 3 条用例。
  - I2：MCP 的授权状态、连接状态和工具计数抽到 `src/app/mcpStatus.ts`（Task 3），连接页与 M2 的 `capabilities.ts` 共用，同步改 `tests/agent-capabilities.test.ts`。
  - I3：`RouteView.tsx`、`ConnectionsPage.tsx`、`SettingsPage.tsx` 在后续 Task 里只写要改的几行（带锚点）；`assets/model.ts` 在 Task 6 直接写最终版本（`formatDay` 和列表用的函数、测试一起提前）；`connections/model.ts`、`ConnectionDrawer.tsx`、`ConnectionsTab.tsx` 仍在 Task 3 整份替换，替换前加 `git log` / `git diff` 检查一步。
  - I4：M3-2、M3-4、M3-7、M3-8 维持，M3-13 改为遵守 spec 的 480px（「文件」页改成下拉选文件）；五条都写明"与 spec 的差异"，Task 14 的报告单列一节。
  - 过度设计 2：设置页过渡期改为"还没做的子页显示一行说明"，旧 `Settings.tsx` 提前到 Task 8 删除（裁定 M3-19 改写），t9 从 `#/settings/models` 出发；过度设计 3：资产描述的字节数用 `useMemo` 缓存。
  - Minor：M1（`AssetHeader` 空断言）、M2（t5 的时序竞态）、M3（Task 12 Step 6 的 grep）、M4（抽屉按钮的约束写法）、M5（退出登录时清掉提示）、M13（只读勾选框先数个数）本轮改掉；M6–M12、M14–M16 列进 Task 14 的清单。
  - 起点改为"M2 完成后的 HEAD"，Task 1 第一步核对 `bbe4596..HEAD`。

---

## Global Constraints

照抄 M2 仍然适用的条目：

- **色值**：只能出现在 `src/styles/tokens.css`。只能用 token 类，由 design-lint 规则 6 检查（M3 起扫描整个 `src`）：
  - 禁止 Tailwind 自带的调色板、自带字号（如 `text-sm`）、自带阴影、任意值写法（`rounded-[…]`、`text-[Npx]`、`shadow-[…]`）；
  - 圆角只能用 `rounded-xs`（4）、`rounded-sm`（8）、`rounded-md`（9）、`rounded-lg`（14）、`rounded-xl`（18）、`rounded-full`；
  - 字号只能用 `text-micro`、`text-caption`、`text-ui`、`text-body`、`text-heading`、`text-title-sm`、`text-title`、`text-display`；
  - 注释和字符串里也不要出现 `#add`、`#fed`、`#cafe` 这类"像十六进制"的写法（规则 1 的正则会误判）。
- **命名陷阱**：强调色的类名是 `accent-ink`（`bg-accent` / `text-accent` 是旧别名，Task 12 删除后规则 6 会拦）；控件边框 `border-border-strong`，卡片和分隔线 `border-border-soft` / `border-divider`。
- **强调色只用于五处**：品牌标记、发送按钮（Button 的 `accent` variant）、焦点环、链接（Button 的 `link` variant 或带下划线的 `text-accent-ink`，例如"打开授权页 ↗"）、当前导航的细条。主按钮一律墨色（`primary`）；选中态用 `bg-selected` 加文字加重（设置页左侧导航、筛选胶囊）；不要用 `StatusPill` 的 `info` 色调。
- **状态三重编码**：用 `StatusPill`（图标 + 文字 + 底色）。"已停用""已过期""已吊销"用中性色，红色只留给故障（基线 §0）。
- **阴影只给两处**：composer 与浮层（`shadow-pop`：弹出菜单、提示消息）。卡片、列表、表单控件不加阴影。
- **字体**：衬线只用于内容性大标题（页头"连接与能力""资产库"、设置子页标题、资产名称、抽屉与弹窗标题、登录卡片的品牌与标题、空状态标题）；等宽只用于 spec §4.2 列出的工具名、ID、版本号（`v{n}`）、URL、JSON、模型 ID、API Key 明文，以及审计里映射不到名字的 ID。计数、"N / 60 已选"用无衬线加 `tabular-nums`。
- **资产沙箱**（安全边界，不能改）：资产只能经 `AssetFrame` 渲染，`sandbox="allow-scripts"`，永远不加 `allow-same-origin`；缩略图也一样（design-lint 规则 5）。主应用 `index.html` 的 CSP meta（`frame-src 'none'; img-src 'self' data: blob:`）不能放宽。
- **不新增运行时依赖**。**文案保持中文**。不做深色模式，不做移动端适配（只做桌面，1440 宽验收）。
- **提交**：一律 `git add <精确路径…>` + `git commit -m "<msg>" -- <精确路径…>`，删除的文件也写在 `--` 后面；提交信息末尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。不要 `git add -A`、不要 `git stash`。
- **验证**：每个 Task 完成后执行 `npm run check && npm test && npm run build && npm run walkthrough`，全部通过；再跑本 Task 的浏览器脚本。
- **node 测试的限制**（m3-facts §9.4）：纯函数模块和要做 `renderToStaticMarkup` 测试的组件不能直接或间接 import `@/api`（非要测时先给 `globalThis.localStorage` 一个空实现再 `await import`）；Radix 的 Portal（抽屉、弹窗、下拉内容）不出现在静态渲染结果里，只能在浏览器里测。只用于类型的导入写 `import type`。
- **按钮定位**：浏览器脚本里按钮名一律加 `exact: true`；同名按钮先限定区域再 `getByRole`（列表用 `getByRole("list", { name })`，抽屉用 `getByRole("dialog")`，确认框用 `getByRole("alertdialog")`，空状态用 `[data-slot="empty"]`）。确认弹层关掉用 `data-slot` 定位（m3-facts §9.3）。
- **单文件不超过 400 行**（spec §16.4）。**不改后端**：M3 不修改 `server/**`、`shared/**`。

M3 特有的：

- **权限三条规则**（spec §14.1）逐页落实：
  - 工具、MCP、模型连接、成员、API Key、脚本执行、操作审计只有所有者能写；Skills、记忆、资产编辑者及以上能写；查看者只读。
  - 没有权限：隐藏写入口，并在页顶用 `PermissionNote` 写清谁可以做。文案固定为：工具 / MCP"只有工作空间所有者可以修改连接。你可以查看配置、可用工具和历史版本。"；Skills"你是查看者：可以查看和下载技能；上传和删除需要编辑者或所有者权限。"；记忆"你是查看者：可以查看记忆；添加、修改、启停和删除需要编辑者或所有者权限。"；资产详情"你是查看者：可以查看和下载资产；修改描述和删除需要编辑者或所有者权限。"；设置页"你是{角色}：可以查看模型连接和数据与存储；成员、API Key、脚本执行和操作审计只有工作空间所有者可以管理。"
  - 有权限但条件不满足（还被 Agent 使用、满 60 个工具、同时只能测一个模型、资产太大、来源会话已删除）：控件 `disabled`，原因用**可见文字**写出来（不用 `title`）。
  - 查看表单：抽屉以只读方式打开，输入框用原生 `readOnly`，开关 / 勾选框 / 下拉用 `readOnlyGuard`，都不置灰；底部只有「关闭」。
- **抽屉**（spec §10.3）：从右侧滑出，宽 480px（包括 Skill，裁定 M3-13），带遮罩；底部右边「取消」「保存」，左边放 MCP 的「连接测试 / 保存并测试」或模型的「保存并测试 / 测试」；有未保存的更改时关闭、后退、刷新先确认（裁定 M3-9）。**带 Tabs 的抽屉**（工具 / MCP、Skill）底部按钮直接调保存函数，不用 `type="submit" form=…`——切到别的标签页时表单已经卸载（m3-facts §9.1）；**不分页的抽屉**（记忆、模型连接、成员、API Key）可以用 `form=` 关联表单。
- **删除确认**统一用 `ConfirmDialog`：标题 `删除{类型}『{名称}』？`（与 M2 的 `删除 Agent『{名}』？` 一致；吊销、移除同理），正文写后果，`successMessage` 给成功提示，`errorPrefix` 写"删除…失败："；被 Agent 使用时用 `blockedReason` 写明是谁在用（`inUseReason`），确认按钮禁用；bootstrap 过期没拦住时服务端 409 照常报错、弹窗不关。
- **空状态**用 `EmptyState`（衬线标题 + 一句说明 + 至多一个动作）；有搜索词时动作是「清空搜索」。**加载**用 `Skeleton`，按钮用行内 `Spinner`。**页面级加载失败**原地显示 + 重试（`LoadError`），**操作级失败**用 toast。
- **文案沿用基线**：Skill 上传成功"技能已导入，可以绑定给 Agent"；记忆删除"删除后将不再注入新的运行。已经存在的历史会话不会被重写。"；资产删除"删除这份资产。删除后无法恢复。"（spec §11.2）；连接测试成功"已发现 N 个工具"；授权"已打开授权页面，完成后回到这里点「连接测试」"/"该连接已经完成授权"；模型测试成功"连接成功："+ 回复前 70 字；登录失败"登录失败：{原因}，请确认邮箱与密码后重试。"、初始化失败"创建账户失败：{原因}，请检查填写内容后重试。"。
- **删除旧代码前先 grep**：每次删除旧文件、旧类名、旧 variant、旧别名之前，先用本计划给出的 grep 命令确认没有别的引用；有引用就先改引用，不要跳过。
- **旧 hash 链接**（spec §17 第 17 条）：`routes.ts` 的 `fromLegacy` 与 `parseHash` 里的旧链接映射保留，不属于"旧兼容层"；只删 `useRoute.ts` 的 `legacyNavigate`。

### 浏览器实跑约定

每个 Task 都有一步"浏览器实跑"。做法统一如下：

1. 在 worktree 根目录执行 `npm run build`（生产构建，`dist/server.js`）。
2. 第一次用之前（Task 2），把下面两个共用脚本存为 `/tmp/m3-browser/harness.mjs` 和 `/tmp/m3-browser/mock-mcp.mjs`（`/tmp` 下的文件不入库）。harness 在临时数据目录上启动服务（端口由各 Task 指定，**不用 3008、3341**）、用系统 Chrome（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，可用 `CHROME_PATH` 覆盖）打开页面、初始化账户（走查员 / walk@example.com / walkthrough-pass-1），跑完关掉浏览器和服务、删掉临时目录；截图放在 `/tmp/m3-<name>/`；任一断言失败或页面报错都以非 0 退出。`mock: true` 时在"应用端口 + 1000"上另起假的 MCP / OAuth / 模型服务，并只放行 127.0.0.1 这一个私网主机。
3. 各 Task 的脚本存为 `/tmp/m3-browser/tN.mjs`，在 worktree 根目录用 `node /tmp/m3-browser/tN.mjs` 运行。Expected：最后一行是"全部通过"，退出码 0。截图路径写进 Task 报告。

```js
// /tmp/m3-browser/harness.mjs —— M3 各 Task 浏览器实跑共用。必须在 worktree 根目录运行（用到 dist/ 与 node_modules/）。
// 与 M2 的 harness 相同的部分：临时数据目录、生产构建、系统 Chrome、初始化账户、截图、断言、失败时非 0 退出。
// M3 新增：可选的假 MCP / OAuth / 模型服务（mock-mcp.mjs，端口 = 应用端口 + 1000），以及按角色切换账户的 becomeRole。
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(join(process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function startProcess(args, env, ready) {
  const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 100 && !logs.includes(ready); i++) await wait(100);
  if (!logs.includes(ready)) throw new Error(`进程没有启动（${args.join(" ")}）：\n${logs}`);
  return child;
}

export async function withApp(name, port, fn, { mock = false, setup = true } = {}) {
  if (!existsSync("dist/server.js")) throw new Error("先在 worktree 根目录运行 npm run build");
  const dataDir = mkdtempSync(join(tmpdir(), `pi-m3-${name}-`));
  const out = `/tmp/m3-${name}`;
  mkdirSync(out, { recursive: true });
  const base = `http://127.0.0.1:${port}`;
  const mockPort = port + 1000;
  const remote = `http://127.0.0.1:${mockPort}`;
  const errors = [];
  let server, mockServer, browser;
  let n = 0;
  // 脚本里没接住的异常会跳过 finally：进程退出时兜底杀掉子进程，免得下次运行端口被占
  process.on("exit", () => {
    server?.kill("SIGTERM");
    mockServer?.kill("SIGTERM");
  });
  try {
    if (mock) mockServer = await startProcess(["/tmp/m3-browser/mock-mcp.mjs", String(mockPort)], {}, "mock ready");
    server = await startProcess(
      ["dist/server.js", "--production"],
      {
        HOST: "127.0.0.1",
        PORT: String(port),
        DATA_DIR: dataDir,
        COOKIE_SECURE: "false",
        // 假服务在 127.0.0.1 上：只放行这一个私网主机（server/network.ts 的 validateUrl）
        ...(mock ? { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", OPENROUTER_BASE_URL: `${remote}/v1` } : {}),
      },
      base,
    );
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    /**
     * 页面脚本报错计入失败。两类是脚本故意触发的，打开对应开关后不算：
     * allow.http——接口返回 4xx / 5xx，或脚本用 page.route 故意掐断的请求（net::ERR_FAILED）；
     * allow.csp——资产里的外部资源被 CSP 拦下（Chrome 会打一条 console error）。
     */
    const allow = { http: false, csp: false };
    const watch = (p) => {
      p.on("pageerror", (e) => errors.push(String(e)));
      p.on("console", (m) => {
        if (m.type() !== "error") return;
        if (allow.http && /status of (400|401|403|404|409|413|429|500)|net::ERR_FAILED/.test(m.text())) return;
        if (allow.csp && /violates the following Content Security Policy directive/.test(m.text())) return;
        errors.push(m.text());
      });
    };
    watch(page);
    const shot = async (label, p = page) => {
      await p.waitForTimeout(400);
      const file = join(out, `${String(++n).padStart(2, "0")}-${label}.png`);
      await p.screenshot({ path: file });
      console.log("截图", file);
    };
    const check = (ok, msg) => {
      console.log((ok ? "  ✔ " : "  ✖ ") + msg);
      if (!ok) errors.push("断言失败：" + msg);
    };
    /** 以当前登录身份调接口，返回 { status, body } */
    const api = (method, path, body, p = page) =>
      p.evaluate(
        async ({ method, path, body }) => {
          const r = await fetch("/api" + path, {
            method,
            credentials: "same-origin",
            headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("pi-workspace") || "" },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          const text = await r.text();
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = text;
          }
          return { status: r.status, body: json };
        },
        { method, path, body },
      );
    const signIn = async (email, password) => {
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').fill(password);
      await page.locator('button[type="submit"]').click();
      await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    };
    const owner = { email: "walk@example.com", password: "walkthrough-pass-1" };
    const members = {};
    /** 以 owner 身份建一个成员（editor / viewer），退出，再用它登录。之后可以 becomeRole("owner") 回来。 */
    const becomeRole = async (role) => {
      if (role !== "owner" && !members[role]) {
        const email = `${role}@example.com`;
        const r = await api("POST", "/members", { name: role === "editor" ? "编辑者" : "只读者", email, password: `${role}-pass-123`, role });
        if (r.status >= 400) throw new Error(`创建${role}失败：` + JSON.stringify(r.body));
        members[role] = { email, password: `${role}-pass-123` };
      }
      await api("POST", "/auth/logout", {});
      await page.goto(base + "/");
      await page.reload();
      const who = role === "owner" ? owner : members[role];
      await signIn(who.email, who.password);
    };
    const bootstrap = async () => (await api("GET", "/bootstrap")).body;
    /** 换 hash 后强制重载：用 API 造的数据要重新拉 bootstrap 才看得到 */
    const open = async (hash) => {
      await page.goto(base + "/" + hash);
      await page.reload();
      await page.waitForLoadState("networkidle");
    };
    const drawer = () => page.getByRole("dialog");
    const confirm = () => page.getByRole("alertdialog");
    /**
     * 等弹层真正从 DOM 里消失。不能用 getByRole(...).waitFor({ state: "detached" })：上面叠着确认框时，
     * Radix 会给下面的抽屉加 aria-hidden，getByRole 看不见它，"detached" 会立刻成立（m3-facts §9.3 实测）。
     */
    const gone = (what) =>
      page.locator(what === "drawer" ? '[data-slot="sheet-content"]' : what === "confirm" ? '[data-slot="alert-dialog-content"]' : '[data-slot="dialog-content"]').waitFor({ state: "detached" });
    const note = (text) => page.getByRole("note").filter({ hasText: text });
    await page.goto(base + "/");
    await page.locator("input").first().waitFor();
    // setup: false 时停在初始化页，由脚本自己走（登录页的 Task 用）
    if (setup) {
      await page.locator("input").first().fill("走查员");
      await signIn(owner.email, owner.password);
    }
    await fn({ page, context, base, remote, api, shot, check, errors, watch, allow, signIn, becomeRole, bootstrap, open, drawer, confirm, gone, note });
  } catch (e) {
    errors.push("脚本中断：" + (e?.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    server?.kill("SIGTERM");
    mockServer?.kill("SIGTERM");
    await wait(500);
    rmSync(dataDir, { recursive: true, force: true });
  }
  console.log(`\n截图目录：${out}`);
  if (errors.length) {
    console.log("\n失败：");
    for (const e of errors) console.log(" - " + e);
    process.exitCode = 1;
  } else console.log("全部通过");
}
```

```js
// /tmp/m3-browser/mock-mcp.mjs —— M3 浏览器实跑用的假外部服务（只在 /tmp，不入库）。用法：node mock-mcp.mjs <端口>
// - /mcp：无认证的 MCP 服务（JSON-RPC over Streamable HTTP，直接回 application/json），提供 3 个工具；
// - /oauth-mcp：同上，但没有 "Bearer fixture-access-token" 时回 401，触发 MCP SDK 的 OAuth 流程；
// - /.well-known/oauth-authorization-server、/oauth/register、/oauth/authorize、/oauth/token：最小的 OAuth 授权服务器；
//   GET /control/hold?on=1 之后，/oauth/authorize 停在一个假授权页不跳转（模拟用户打开授权页后关掉）；
// - /v1/models：OpenRouter 模型目录；/v1/chat/completions：OpenAI 兼容的模型，平时回 "OK"，
//   用户消息里有 "[artifact:<KB>]" 时先调一次 create_artifact，产出一份约 <KB> KB 的 HTML 资产。
// 与 tests/integration.test.ts 的 fixture 同一套写法。
import { createServer } from "node:http";

const port = Number(process.argv[2] || 4450);
const remote = `http://127.0.0.1:${port}`;
const TOOLS = [
  { name: "lookup_campaign", description: "查询广告活动", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
  { name: "list_channels", description: "列出渠道", inputSchema: { type: "object", properties: {} } },
  { name: "pause_campaign", description: "暂停广告活动", inputSchema: { type: "object", properties: { id: { type: "string" } } } },
];
let holdAuthorize = false;

function chatCompletion(b, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = (delta, finish = null) =>
    res.write("data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: b.model, choices: [{ index: 0, delta, finish_reason: finish }] }) + "\n\n");
  const messages = b.messages || [];
  const last = messages.map((m) => m.role).lastIndexOf("user");
  const raw = messages[last]?.content ?? "";
  const user = typeof raw === "string" ? raw : raw.map((x) => x.text || "").join("");
  const answered = messages.slice(last + 1).some((m) => m.role === "tool");
  const want = /\[artifact:(\d+)\]/.exec(user);
  chunk({ role: "assistant" });
  if (want && !answered) {
    const html = `<!doctype html><html><head><title>大资产</title></head><body><h1>大资产</h1><p>${"数".repeat(Math.round((Number(want[1]) * 1024) / 3))}</p></body></html>`;
    chunk({ tool_calls: [{ index: 0, id: "call_artifact", type: "function", function: { name: "create_artifact", arguments: JSON.stringify({ title: "大资产", content: html }) } }] });
    chunk({}, "tool_calls");
  } else {
    chunk({ content: "OK" });
    chunk({}, "stop");
  }
  res.write("data: " + JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: b.model, choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }) + "\n\n");
  res.end("data: [DONE]\n\n");
}

const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString();
  let b = {};
  try {
    b = JSON.parse(text || "{}");
  } catch {
    b = Object.fromEntries(new URLSearchParams(text)); // OAuth 的 token / 注册请求是表单编码
  }
  const url = new URL(req.url, remote);
  const json = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/control/hold") {
    holdAuthorize = url.searchParams.get("on") === "1";
    return res.end("ok");
  }
  if (url.pathname === "/mcp" || url.pathname === "/oauth-mcp") {
    if (url.pathname === "/oauth-mcp" && req.headers.authorization !== "Bearer fixture-access-token") {
      res.writeHead(401, { "WWW-Authenticate": "Bearer", "Content-Type": "application/json" });
      return res.end('{"error":"unauthorized"}');
    }
    if (b.id == null) {
      res.writeHead(202);
      return res.end();
    }
    const results = {
      initialize: { protocolVersion: b.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1.0" } },
      "tools/list": { tools: TOOLS },
      "tools/call": { content: [{ type: "text", text: "MOCK_RESULT" }] },
    };
    return json(200, { jsonrpc: "2.0", id: b.id, result: results[b.method] || {} });
  }
  if (url.pathname === "/.well-known/oauth-authorization-server")
    return json(200, {
      issuer: remote,
      authorization_endpoint: remote + "/oauth/authorize",
      token_endpoint: remote + "/oauth/token",
      registration_endpoint: remote + "/oauth/register",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  if (url.pathname === "/oauth/register") return json(201, { client_id: "mock-client", client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: b.redirect_uris || [] });
  if (url.pathname === "/oauth/authorize") {
    if (holdAuthorize) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!doctype html><title>假授权页</title><h1>假授权页（不会自动跳转）</h1>");
    }
    const back = new URL(url.searchParams.get("redirect_uri"));
    back.searchParams.set("code", "mock-code");
    back.searchParams.set("state", url.searchParams.get("state") || "");
    res.writeHead(302, { Location: back.toString() });
    return res.end();
  }
  if (url.pathname === "/oauth/token") return json(200, { access_token: "fixture-access-token", token_type: "Bearer", expires_in: 3600, refresh_token: "fixture-refresh" });
  if (url.pathname === "/v1/models")
    return json(200, { data: [{ id: "anthropic/claude-sonnet-4.5", name: "Anthropic: Claude Sonnet 4.5", context_length: 200000 }, { id: "openai/gpt-5", context_length: 400000 }] });
  if (url.pathname === "/v1/chat/completions") return chatCompletion(b, res);
  res.writeHead(404);
  res.end();
});
server.listen(port, "127.0.0.1", () => console.log("mock ready " + remote));
```

---

## 裁定（计划阶段）

执行中如果推翻其中任何一条，写进 SDD 账本，并在 M3 报告里说明。格式：裁定 — 原因 — 判断错的代价。

**与 spec 原文不一致的五条**（M3-2、M3-4、M3-7、M3-8、M3-13）已由控制端按"spec 优先；只有 spec 做不到、或者代价明显更大时才偏离"裁定（`.superpowers/sdd/m3-plan-rulings.md`），执行中不再请用户确认；每条都写明"与 spec 的差异"，Task 14 的报告把它们单列一节，供用户最终验收时查看。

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

---

## Review Focus

spec 隐含、但单靠各 Task 的主测试覆盖不到，又最可能伤到用户的五种情况：

1. **OAuth 授权页打开后被用户关掉（或被浏览器拦下）**：列表不能显示"已授权"；要能重新发起授权，并有一个能点的授权页链接；之后做连接测试失败时，说明里要提到"重新授权"。
   - → Task 3：`tests/connections-mcp.test.ts` 的 `mcpAuthState` / `mcpConnState` / `oauthHint` / 主操作用例；浏览器实跑让假授权服务器停在授权页不跳转（`/control/hold?on=1`），断言"OAuth 待确认"、链接、失败说明，再放行后完成授权、连接测试，断言"OAuth 已授权"。
   - 同一类"第一次测试就失败"：新建 MCP 点「保存并测试」失败后，抽屉要变成这一条（再保存走 PUT，不会建出第二条）；新建 OAuth 连接不给「保存并测试」（预检 C1、裁定 M3-25）。→ Task 3：t3 断言失败后标题是连接名、底栏是「连接测试」，改好地址再测后服务端只有 1 个同名 MCP；新建 OAuth 时没有「保存并测试」。
2. **删除仍被 Agent 使用的工具 / MCP / Skill / 模型连接，或 bootstrap 过期没发现有人在用**：确认框写明是哪几个 Agent 在用、确认按钮禁用；过期时服务端的 409 照常报错、弹窗不关、资源还在。
   - → Task 1：`inUseReason` / `agentsUsing` 用例（不看 subAgentIds，与服务端一致）；Task 2：浏览器实跑删种子工具（被种子 Agent 使用）与"先用 API 绑定再删"两种；Task 8：浏览器实跑删被使用的模型连接。
3. **API Key 明文弹窗被 Esc、遮罩、✕、浏览器后退、刷新意外关掉**：每一种都先确认"关闭后无法再次查看这个 Key"；取消后明文还在；「我已保存」直接关。非安全上下文里复制要自动选中并提示。
   - → Task 9：浏览器实跑逐一触发五种关闭方式（刷新用 `beforeunload` 对话框类型断言），并用 `addInitScript` 去掉 `navigator.clipboard`；Task 1 的 `useDiscardGuard` 由它覆盖。
4. **编辑者、查看者打开工具 / MCP / 模型连接的抽屉**：看得到配置但改不了——输入框只读、开关按空格和点击都不变、没有「保存」、看不到密钥输入框；页顶有说明；设置页直接访问所有者专属子页被换成"模型连接"。
   - → Task 2：`ConnectionFields`（只读）渲染用例，浏览器实跑用编辑者和查看者各走一遍；Task 8：`ProviderFields`（只读）用例、`resolveSettingsTab` 用例，浏览器实跑编辑者访问 `#/settings/members`、查看者访问 `#/settings/audit`。
5. **超过约 146KB 的资产、来源 Agent 或来源会话已被删除的资产**：详情页照常预览、看代码、下载、切版本；改描述要么提前写明做不了，要么能成功（不能 404 / 413）；「来自会话」要么可点、要么禁用并写明。
   - → Task 6：`assetUpdateBlocked`（恰好 150000 字节可以、多 1 字节不行）、`assetUpdateBody`、`sourceSessionState` 用例；浏览器实跑用假模型经 `create_artifact` 产出 300KB 资产，再造一份孤儿资产改描述。

---

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `src/components/Field.tsx` | `Field`（label 自动关联）、`Pick`（下拉）的新位置 | 新建（Task 1） |
| `src/components/FormRow.tsx` | 抽屉表单行 `FormRow`（label、错误、说明、计数）与开关行 `SwitchRow` | 新建（Task 1） |
| `src/components/PermissionNote.tsx` | 页顶权限说明（`role="note"`） | 新建（Task 1） |
| `src/components/FilterChips.tsx` | 可换行的筛选胶囊（记忆、资产） | 新建（Task 1） |
| `src/components/useDiscardGuard.tsx` | 有未保存内容时关闭 / 后退 / 刷新先确认 | 新建（Task 1） |
| `src/components/readOnly.ts` | `readOnlyGuard`（从 M2 的 `features/agents/editor/readOnly.ts` 挪来） | 移动（Task 1） |
| `src/components/ConfirmDialog.tsx` | 加 `blockedReason` | 修改（Task 1） |
| `src/app/usage.ts` | `agentsUsing`、`usageText`、`inUseReason` | 新建（Task 1） |
| `src/app/mcpStatus.ts` | MCP 的授权状态、连接状态、工具计数（连接页与 Agent 编辑器共用） | 新建（Task 3） |
| `src/features/agents/capabilities.ts`、`tests/agent-capabilities.test.ts`（M2） | `mcpState` / `mcpToolsText` 改为转出 `mcpStatus` 的实现 | 修改（Task 3） |
| `src/lib/url.ts` | `safeExternalUrl` | 新建（Task 1） |
| `src/components/ResourceRow.tsx` | 资源列表行、`Pill` 类型 | 新建（Task 2） |
| `src/features/connections/model.ts` | Tab 计数、搜索、主操作与菜单、状态标签、描述、OAuth 状态、版本差异字段 | 新建（Task 2），修改（Task 3） |
| `src/features/connections/form.ts` | 连接表单：草稿、联动、JSON 校验、校验、请求体 | 新建（Task 2） |
| `src/features/connections/ConnectionFields.tsx` | 工具 / MCP 的表单字段（可渲染测试） | 新建（Task 2） |
| `src/features/connections/HistoryPanel.tsx` | 抽屉「历史」页：版本列表、与当前相比、回滚 | 新建（Task 2） |
| `src/features/connections/ConnectionDrawer.tsx` | 工具 / MCP 抽屉 | 新建（Task 2），修改（Task 3） |
| `src/features/connections/ConnectionsTab.tsx` | 工具 / MCP 两个 Tab 的列表 | 新建（Task 2），修改（Task 3） |
| `src/features/connections/ConnectionsPage.tsx` | 页头与四个 Tab | 新建（Task 2），修改（Task 3–5，只改几行） |
| `src/features/connections/McpToolsPanel.tsx` | MCP 抽屉「工具」页 | 新建（Task 3） |
| `src/features/connections/useConnectionActions.ts` | 连接测试与授权 | 新建（Task 3） |
| `src/features/connections/skills/*` | `skills.ts`、`SkillsTab`、`SkillDrawer`、`SkillUploadDialog` | 新建（Task 4） |
| `src/features/connections/memory/*` | `memory.ts`、`MemoryCard`、`MemoryDrawer`、`MemoryTab` | 新建（Task 5） |
| `src/features/assets/model.ts` | 来源、请求体上限与字节数、版本号、筛选、缩略图比例 | 新建（Task 6，最终版本） |
| `src/features/assets/AssetHeader.tsx`, `AssetDetailPage.tsx` | 资产详情页 | 新建（Task 6） |
| `src/features/assets/AssetThumb.tsx`, `AssetsPage.tsx` | 资产库 | 新建（Task 7） |
| `src/lib/format.ts` | 加 `formatDay` | 修改（Task 6） |
| `src/features/settings/nav.ts`, `SettingsHeader.tsx`, `SettingsPage.tsx` | 设置页骨架 | 新建（Task 8），修改（Task 9、10，只改几行） |
| `src/features/settings/providers/*` | `providerForm.ts`、`ProviderFields`、`ProviderDrawer`、`ProvidersPage` | 新建（Task 8） |
| `src/features/settings/members/*`, `apiKeys/*` | 成员、API Key（含明文弹窗） | 新建（Task 9） |
| `src/features/settings/SandboxPage.tsx`, `audit/*`, `DataPage.tsx`, `src/lib/buildInfo.ts` | 脚本执行、操作审计、数据与存储、构建期版本 | 新建（Task 10） |
| `vite.config.ts` | `define: { __PI_CORE_VERSION__ }` | 修改（Task 10） |
| `src/features/auth/AuthPage.tsx` | 登录 / 初始化 | 新建（Task 11） |
| `src/app/App.tsx`, `StatusScreens.tsx`, `UserMenu.tsx`, `WorkspaceMenu.tsx`, `SearchDialog.tsx`, `sessionActions.tsx` | 登录接新页、启动与断连、外壳遗留 | 修改（Task 11） |
| `src/app/RouteView.tsx` | 逐个路由换新页；最后去掉 `LegacyPage` | 修改（Task 2–8、11，每次只改几行） |
| `src/components/ui/sonner.tsx` | 提示抬高（裁定 M3-17） | 修改（Task 2） |
| `src/styles/*`、`src/components/ui/button.tsx`、`badge.tsx`、`src/components/JsonView.tsx`、`src/app/useRoute.ts` | 删旧别名、旧 variant、迁移 base 规则、`legacyNavigate` | 修改（Task 12） |
| `src/components/Resources.tsx`, `ArtifactPanel.tsx` / `Settings.tsx` / `Auth.tsx` / `common.tsx`, `src/style.css` | 旧页面与兼容层 | 删除（Task 7 / 8 / 11 / 12） |
| `scripts/ui-audit-legacy.mjs`、`package.json` 的 `audit:legacy` | 旧页面审计 | 删除（Task 2） |
| `THIRD_PARTY_NOTICES.txt` | 删掉 next-themes 的许可证段 | 修改（Task 12） |
| `tests/design-lint.test.ts`, `ui-primitives.test.ts`, `shared-components.test.ts` | 规则 1–7；旧 variant 的断言换成新词汇 | 修改（Task 12） |
| `scripts/ui-walkthrough.mjs` | 连接抽屉、资产、设置子页、退出登录、查看者 | 修改（Task 13） |
| `docs/superpowers/plans/2026-09-29-ui-redesign-m3-report.md` | M3 报告与 M0–M3 汇总 | 新建（Task 14） |

测试文件：`tests/m3-shared.test.ts`（Task 1）、`connections-tools.test.ts`（Task 2）、`connections-mcp.test.ts`（Task 3）、`connections-skills.test.ts`（Task 4）、`connections-memory.test.ts`（Task 5）、`assets.test.ts`（Task 6，含列表用的纯函数）、`settings.test.ts`（Task 8）、`settings-people.test.ts`（Task 9）、`settings-audit-data.test.ts`（Task 10）、`auth-page.test.ts`（Task 11）；`field-label.test.ts` 在 Task 1 改 import（断言不变，spec §17 第 16 条）；M2 的 `agent-capabilities.test.ts` 在 Task 3 改两处计数写法、加一条"待确认"。

---

## 基线对照

基线 §0、§4–§7 里与本期页面相关的每一条，在哪个 Task 落地；不保留的写明依据。

| 基线条目 | 去向 |
|---|---|
| §0 三层权限：工具 / MCP / 模型 / 设置写操作 / 成员 / API Key / 审计只有 owner；Skills、记忆、删资产 editor 及以上 | Task 2–10 各页（Global Constraints 的三条规则） |
| §0 "不可用"的三种表现；⚠ Settings 对非 owner 一律置灰且无说明 | 统一为 spec §14.1 三条规则（Task 2–10）；置灰按钮**不保留** |
| §0 "已停用"中性色加 `CircleSlash`，红色只给故障 | Task 2 `connectionPills`；Task 9 "已过期""已吊销"同样中性（裁定 M3-15） |
| §0 写操作成功后 `refresh()` | 各 Task 的写操作 |
| §0 `Field` 自动关联 label；`Pick` 的空值、aria-label、多余 props | Task 1 挪到 `src/components/Field.tsx`，行为原样（裁定 M3-23） |
| §0 `Confirm`：处理中禁用、失败保持打开、成功关闭；⚠ 删除成功无提示 | `ConfirmDialog`（M0）+ 各处 `successMessage`；Task 1 加 `blockedReason` |
| §0 `Modal` 默认描述"配置完成后保存到当前工作空间。" | **不保留**：新建 / 编辑改用抽屉（spec §10.3），每个抽屉写自己的说明 |
| §0 `time()` "月/日 时:分" | 用 M1 的 `formatTime`；资产卡片只到日期（Task 6 的 `formatDay`，Task 7 使用，spec §11.1） |
| §4 四个 Tab、未过滤总数、切 Tab 即切路由 | Task 2 `ConnectionsPage` + `tabCounts` |
| §4 ⚠ 工具页和 MCP 页没有搜索框 | Task 2、3 加搜索（spec §10.1）；Skills、记忆也有（Task 4、5） |
| §4 Skills 页头"示例 SKILL.md"（所有角色）、"上传技能"（editor+） | Task 4 |
| §4 Skill 行：`v{version}`、"N 个文件"、"N 个 Agent 使用"、"含脚本"警示；查看 / 下载所有角色，删除 editor+ | Task 4 `skillPills`、`SkillsTab` |
| §4 上传只收 .md / .zip，前端 ≤4MB，8192 字节一块转 base64，成功提示 | Task 4 `checkSkillFile`、`bytesToBase64`、`SkillUploadDialog`（spec §17 第 10 条） |
| §4 服务端限制（80 个文件、单个 1MB、总计 8MB、SKILL.md 120KB 等）、同名 409 | Task 4 上传弹窗里提前写出限制（spec §10.3）；409 显示服务端文案 |
| §4 预览：左文件列表默认 SKILL.md；`/content` 出错显示在内容区；图片占位；⚠ 单文件下载没用上 | Task 4 `SkillDrawer`：480px 抽屉里文件列表改成下拉、默认 SKILL.md（裁定 M3-13）；补单文件下载；二进制文件不读内容（裁定 M3-14） |
| §4 删除被引用时 409"请先在 A、B 中解除绑定" | Task 4 `blockedReason` + 服务端兜底 |
| §4 工具 / MCP 行的标签表 | Task 2（工具）、Task 3（MCP；OAuth 分三态，裁定 M3-2；与编辑器共用 `mcpStatus`） |
| §4 连接失败红字：本次原因 / "上次连接测试未通过（{lastChecked}）…" | Task 3 `connectionDescription` |
| §4 主操作选择顺序；"更多"菜单 = 其余候选 + 历史 + （owner）分隔线 + 删除 | Task 2、3 `primaryConnectionAction` / `menuConnectionActions`（spec §17 第 8 条）；非 owner 的主操作是"查看"/"查看工具" |
| §4 连接测试只有 owner；新发现的工具默认不勾选；成功后打开工具选择并提示"已发现 N 个工具"；失败记 error | Task 3（成功后切到抽屉的「工具」页） |
| §4 授权：`{authorized:true}` 提示"已完成授权"；否则 noopener 打开并提示；不轮询 | Task 3（文案"该连接已经完成授权"；另给授权页链接，裁定 M3-3） |
| §4 历史：最多 20 个版本、回滚、回滚也生成版本、回滚不恢复密钥、任何更新都占名额 | Task 2 `HistoryPanel`（写明"回滚不会恢复密钥"） |
| §4 选择工具：勾选后 PUT，`enabledTools` ≤60 | Task 3 `McpToolsPanel`（满 60 禁用并写原因） |
| §4 连接表单字段、默认值、builtin 联动（切 builtin 选 current_time 并重置 schema，切回不恢复） | Task 2 `form.ts`（spec §17 第 9 条） |
| §4 密钥区：oauth 只显示说明、none 整块隐藏、其他"Bearer Token（可选）" + 留空保持 + "移除已保存的密钥" | Task 2 `ConnectionFields`（OAuth 说明按授权状态写，Task 3） |
| §4 额外请求头、参数 Schema（仅工具）、调用前确认（默认开）、启用（仅工具） | Task 2 |
| §4 服务端：敏感请求头 400、MCP 保存沿用 tools、改 URL 重置状态、OAuth secret 归属、`validateUrl` | 不改后端；前端预检敏感请求头与 JSON，服务端报错原样提示（Task 2、3）；OAuth 与其他方式互切时，表单按服务端的归属规则写"旧凭证会被清除"，不再说"留空保持不变"（Task 2 `savedSecretAfterSave`，预检 I1，spec §17 第 9 条） |
| §4 ⚠ JSON 无效时提示原始 JS 报错 | Task 2 `parseHeaders` / `parseSchema` 给可读的错误，并标 `aria-invalid`（spec §10.4） |
| §4 ⚠ 从 bearer 切到 none 仍提交之前填的 secret | Task 2 `withAuth` 清掉、`toConnectionPayload` 不发（裁定 M3-11） |
| §4 记忆 editor+ 增删改；卡片网格；开关立即 PUT、成功不提示 | Task 5 |
| §4 记忆正文全文 | Task 5 改为超过 6 行折叠、可展开（spec §10.6） |
| §4 记忆标签：范围、来源；更新时间；表单：标题 ≤80、内容 1–10000、选 agent 时再选 Agent | Task 5 |
| §4 ⚠ 保存时 source 被强制写成 manual | Task 5 保留原值（裁定 M3-12） |
| §4 记忆删除提示文案 | Task 5（原样） |
| §5 资产库页头没有按钮 | Task 7 页头加搜索框（spec §11.1） |
| §5 列表：名称、描述、"HTML"、"{KB}"、"来自 {Agent}" | Task 7 改为缩略图网格 + "{Agent} · {日期}"；"HTML""{KB}"标签**不保留**（spec §11.1 的卡片只有名称和元信息行）；描述在详情页 |
| §5 "查看"打开 ArtifactPanel（没有保存按钮） | Task 6 详情页 `#/assets/:id` |
| §5 删除只有 editor+ | Task 6 详情页 ⋯ |
| §5 ⚠ 没有版本历史、来源会话跳转、下载 | Task 6（版本选择器、「来自会话 ↗」、下载、新窗口） |
| §5 ⚠ 删除确认写"历史版本一并移除"（与实际不符） | Task 6 改为"删除这份资产。删除后无法恢复。"（spec §11.2） |
| §5 两种来源：`create_artifact`（≤1MB）、会话里手动保存 | 不变；大资产改描述的限制见裁定 M3-5 |
| §6 权限只有 owner / 非 owner 两档；成员卡片对非 owner 不渲染；⚠ 非 owner 在 API Key 区一直看到"还没有 API Key"；⚠ 请求期间没有加载状态 | Task 8 六个子页、非 owner 只看两个并重定向；Task 9 成员与 API Key 的加载、失败、空状态 |
| §6 模型列表：名称；"{model} · {baseUrl}"；协议标签；密钥状态 | Task 8 `providerPills`（另加能力、上下文、"N 个 Agent 使用"，spec §12.2） |
| §6 测试：测已保存的配置；同一时间只测一个；成功"连接成功：" + 前 70 字 | Task 8（抽屉里「保存并测试」，裁定 M3-18） |
| §6 删除有 Agent 引用时 409 | Task 8 `blockedReason` + 服务端兜底 |
| §6 表单用原生 form 校验 | 改为前端校验 `validateProvider`（规则与 `providerSchema` 一致，错误写在字段下），行为等价 |
| §6 只有新建时切换协议覆盖 Base URL；OpenRouter 目录失败时静默；精确匹配时填上下文窗口 | Task 8 `withProtocol` / `withModel`（spec §17 第 11 条） |
| §6 API Key：没有已存密钥时必填、留空保持；⚠ 没办法清空已存的密钥 | Task 8 照旧（spec §12.2 "与基线 §6 完全一致"，⚠ 维持） |
| §6 上下文窗口、单价、缓存、重试、能力 | Task 8 `ProviderFields` |
| §6 脚本执行：URL + Token，Token 留空保持；`PATCH /settings`；⚠ 没办法清空 Token | Task 10 `SandboxPage`（spec §12.5"行为不变"，⚠ 维持） |
| §6 API Key 列表：名称、范围、最近使用、权限、状态；⚠ 不显示过期与创建时间，过期仍"启用中" | Task 9 `keyDescription` / `keyPills`（spec §12.3） |
| §6 吊销是软删除，吊销后仍留在列表 | Task 9 |
| §6 创建：用途 ≤80、editor / viewer、Agent ≤50、有效天数 0–3650（0 不发送） | Task 9 `validateApiKey` / `toApiKeyPayload`（spec §17 第 12 条） |
| §6 明文只显示一次，`pi_` + base64url，复制；⚠ 非安全上下文点复制没反应；⚠ 关闭没有二次确认 | Task 9 `KeyRevealDialog`（自动选中并提示；五种关闭都确认，裁定 M3-10） |
| §6 审计：`limit=100`；只显示 code / target / 时间；⚠ 没有操作人、没有分页；action 代码 11 个 | Task 10 `AuditPage`（操作人、中文、对象名；「加载更多」，裁定 M3-4） |
| §6 工作空间与数据：当前空间、角色、"Pi Core 0.85.1"（⚠ 写死）、存储位置、私网集成；备份与本地服务两段说明 | Task 10 `DataPage`（版本改为构建时注入，spec §12.5） |
| §6 成员：头像、姓名、邮箱、角色；移除非 owner；添加（姓名 1–60、邮箱、密码 ≥10、角色）；409；不能移除自己 | Task 9 `MembersPage` |
| §6 ⚠ 不能修改已有成员的角色 | **不做**（spec §12.5 明确） |
| §7 `setupRequired` 决定初始化 / 登录；⚠ `allowSignup` 界面上没用到 | Task 11；`allowSignup` 维持不用（spec §13 没要求） |
| §7 初始化姓名 1–60、邮箱、密码 10–128；登录邮箱 + 密码；429 / 401 | Task 11 `AuthPage`（显示服务端文案） |
| §7 错误显示在表单内、两种文案 | Task 11 `authErrorText` |
| §7 成功后先 `setWorkspace("")` 再 `init()` | Task 11 `App.tsx`（spec §17 第 15 条） |
| §7 左侧深色营销区 | **不保留**：spec §13 改为居中单卡片 |
| §7 启动中；`/auth/status` 失败"暂时无法连接本地服务" + "重新连接" | Task 11 改为"正在打开 Pi Studio…"与"无法连接本地服务" + 「重试」（spec §13） |
| §7 bootstrap 401 回登录页、403 清掉 workspaceId 重试一次 | 不变（M0 的 `bootstrapLoader`），Task 11 浏览器实跑复核 |
| §8 删除资源不删版本记录；版本接口不检查角色 | 后端不修（spec §21）；资产删除确认不再说"历史版本一并移除"；查看者能看连接的历史但没有回滚按钮 |

M0 报告"遗留"里本期处理的：第 9 条的搜索框与新建工作空间名称关闭后清空、禁用原因键盘看不到、BootScreen 读两遍（Task 11），后台轮询失败不提示（维持，裁定 M3-22）；第 10 条外壳与 mockup 04 的两处差异（Task 11）；"添加MCP 服务"少一个空格（Task 2 的按钮文案）；JsonView"点击展开"没有下划线（Task 12）；`common.tsx` 残留的 `Plus` import（Task 12 连文件删除）。不处理的：`DropdownMenuCheckboxItem` 多余地解构 `checked`（无害）、`toHash` 没有 `default`（TS 已有编译期保护）、vite 的 chunk 大小警告（与本期无关）。

---

### Task 1：共享部件——Field / Pick 新位置、抽屉表单行、权限说明、筛选胶囊、未保存确认、`readOnlyGuard` 迁移、确认框的"不能删"原因

**Files:**
- Create: `src/components/Field.tsx`, `src/components/FormRow.tsx`, `src/components/PermissionNote.tsx`, `src/components/FilterChips.tsx`, `src/components/useDiscardGuard.tsx`, `src/app/usage.ts`, `src/lib/url.ts`
- Move: `src/features/agents/editor/readOnly.ts` → `src/components/readOnly.ts`（依赖 M2 Task 3）
- Modify: `src/components/ConfirmDialog.tsx`；`src/features/agents/editor/BasicSections.tsx`、`CapabilitySections.tsx`、`RuntimeSections.tsx`（只改 import，依赖 M2 Task 3–5）；`src/features/conversation/SaveArtifactDialog.tsx`（只改 import）；`tests/agent-editor.test.ts`、`tests/field-label.test.ts`（只改 import）
- Test: `tests/m3-shared.test.ts`

**Interfaces:**
- Consumes：M2 Task 6 的 `setLeaveGuard(g: { isBlocking(): boolean; ask(leave: () => void): void }): () => void`（`src/app/leaveGuard.ts`）；M0 的 `ConfirmDialog`、`FieldDescription` / `FieldError` / `Label`、`Select*`。
- Produces（后续所有 Task 使用）：
  - `Field({ label: string; help?: string; htmlFor?: string; children })`、`Pick({ value, onChange, options: {value,label}[], label, disabled?, ...SelectTrigger 的其余 props })`，从 `@/components/Field` 导入。
  - `FormRow({ id, label, help?, error?: string | null, counter?, className?, children: (a11y: RowA11y) => ReactNode })`，`RowA11y = { id; "aria-invalid"?: true; "aria-describedby"?: string }`；`SwitchRow({ title, description?, children })`。
  - `PermissionNote({ children, className? })`：`<p role="note">`。
  - `FilterChips<T extends string>({ value: T; onChange(v: T); options: { value: T; label: string; count?: number }[]; "aria-label": string })`：`role="radiogroup"`。
  - `useDiscardGuard({ active, onDiscard, title?, description?, confirmLabel? }): { requestClose(): void; dialog: ReactNode }`。
  - `readOnlyGuard(active: boolean)`，从 `@/components/readOnly` 导入（行为不变）。
  - `ConfirmDialog` 新增可选 `blockedReason?: string | null`：有值时在正文下写出原因，确认按钮禁用。
  - `agentsUsing(target: Pick<Resource, "id" | "kind">, resources: Resource[]): Resource[]`、`usageText(count: number): string`、`inUseReason(agents: Pick<Resource, "name">[]): string | null`（`src/app/usage.ts`）。
  - `safeExternalUrl(value: unknown): string | null`（`src/lib/url.ts`）。

- [ ] **Step 1：核对 M2 之后的改动**

预检评审在 `bbe4596`（M2 Task 1–9）上套用过本计划，修订后又在 `a14540a` 上重跑过；之后 M2 的验收修复可能改到本计划写了锚点或整份替换的文件。

Run: `git diff --stat bbe4596..HEAD`

对输出里出现的下列文件，逐个 `git diff bbe4596..HEAD -- <文件>` 看具体改动：`src/app/RouteView.tsx`、`src/app/App.tsx`、`src/app/UserMenu.tsx`、`src/app/WorkspaceMenu.tsx`、`src/app/useRoute.ts`、`src/app/leaveGuard.ts`、`src/features/agents/capabilities.ts`、`tests/agent-capabilities.test.ts`、`src/features/agents/editor/BasicSections.tsx`、`CapabilitySections.tsx`、`RuntimeSections.tsx`、`src/features/conversation/SaveArtifactDialog.tsx`、`tests/agent-editor.test.ts`、`tests/agent-unsaved.test.ts`、`tests/field-label.test.ts`、`scripts/ui-walkthrough.mjs`、`src/styles/*`、`src/components/ui/*`、`src/components/ConfirmDialog.tsx`、`src/components/JsonView.tsx`、`src/app/StatusScreens.tsx`、`src/app/SearchDialog.tsx`、`src/app/sessionActions.tsx`、`tests/design-lint.test.ts`、`tests/ui-primitives.test.ts`、`tests/shared-components.test.ts`、`vite.config.ts`、`package.json`。

- 锚点所在的行被改了：按改后的内容调整对应 Task 里的"把 … 改为 …"；
- 本计划要整份替换的文件被改了：把改动并进计划给的新版本；
- `src/style.css`、`src/components/common.tsx` 与旧页面的改动不用管（Task 7–12 会删掉它们）。

结果（没有改动也写一句）记进 SDD 账本。

- [ ] **Step 2：写失败测试 `tests/m3-shared.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FormRow, SwitchRow } from "../src/components/FormRow.tsx";
import { PermissionNote } from "../src/components/PermissionNote.tsx";
import { FilterChips } from "../src/components/FilterChips.tsx";
import { readOnlyGuard } from "../src/components/readOnly.ts";
import { agentsUsing, inUseReason, usageText } from "../src/app/usage.ts";
import { safeExternalUrl } from "../src/lib/url.ts";

const res = (id: string, kind: string, data: any = {}, name = id) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 1 }) as any;

test("FormRow：label 关联控件；有错误时 aria-invalid，describedby 指向错误并替代说明", () => {
  const ok = renderToStaticMarkup(h(FormRow, { id: "tool-name", label: "名称", help: "说明", children: (a: any) => h("input", a) }));
  assert.match(ok, /<label[^>]*for="tool-name"/);
  assert.match(ok, /<input[^>]*id="tool-name"[^>]*aria-describedby="tool-name-help"/);
  assert.doesNotMatch(ok, /aria-invalid/);
  const bad = renderToStaticMarkup(h(FormRow, { id: "tool-name", label: "名称", help: "说明", error: "请输入名称", counter: "3 / 80", children: (a: any) => h("input", a) }));
  assert.match(bad, /aria-invalid="true"/);
  assert.match(bad, /aria-describedby="tool-name-error"/);
  assert.match(bad, /<p role="alert"[^>]*id="tool-name-error"[^>]*>请输入名称<\/p>/);
  assert.doesNotMatch(bad, />说明</);
  assert.match(bad, /tabular-nums[^"]*">3 \/ 80</);
});

test("SwitchRow：标题与说明在左，控件在右", () => {
  const html = renderToStaticMarkup(h(SwitchRow, { title: "调用前确认", description: "确认后执行", children: h("button", { role: "switch" }) }));
  assert.match(html, />调用前确认<\/p><p[^>]*>确认后执行<\/p><\/div><button role="switch"/);
});

test("PermissionNote：role=note，带图标，文字原样", () => {
  const html = renderToStaticMarkup(h(PermissionNote, null, "只有工作空间所有者可以修改连接"));
  assert.match(html, /^<p role="note"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg><span>只有工作空间所有者可以修改连接<\/span><\/p>$/);
});

test("FilterChips：选中项 aria-checked 且是纸色，不用强调色；计数用等宽数字", () => {
  const html = renderToStaticMarkup(
    h(FilterChips, { value: "all", onChange() {}, "aria-label": "按来源筛选", options: [{ value: "all", label: "全部", count: 6 }, { value: "a1", label: "落地页诊断助手", count: 4 }] }),
  );
  assert.match(html, /role="radiogroup" aria-label="按来源筛选"/);
  assert.match(html, /aria-checked="true"[^>]*class="[^"]*\bbg-selected\b[^"]*">全部<span class="tabular-nums text-ink-3">6<\/span>/);
  assert.match(html, /aria-checked="false"[^>]*>落地页诊断助手<span[^>]*>4<\/span>/);
  assert.doesNotMatch(html, /accent-ink/);
});

test("readOnlyGuard 从 src/components/readOnly.ts 导出，行为不变", () => {
  assert.deepEqual(readOnlyGuard(false), {});
  assert.equal((readOnlyGuard(true) as any)["aria-disabled"], true);
});

test("agentsUsing：按 skillIds / toolIds / mcpIds / providerId 找引用；子 Agent 引用不算（与服务端删除检查一致）", () => {
  const all = [
    res("a1", "agent", { skillIds: ["s1"], toolIds: ["t1"], mcpIds: [], providerId: "p1", subAgentIds: ["a2"] }, "甲"),
    res("a2", "agent", { skillIds: [], toolIds: ["t1"], mcpIds: ["m1"], providerId: "demo" }, "乙"),
    res("a3", "agent", {}, "老数据"),
    res("t1", "tool"),
  ];
  assert.deepEqual(agentsUsing({ id: "t1", kind: "tool" }, all).map((a) => a.name), ["甲", "乙"]);
  assert.deepEqual(agentsUsing({ id: "m1", kind: "mcp" }, all).map((a) => a.name), ["乙"]);
  assert.deepEqual(agentsUsing({ id: "s1", kind: "skill" }, all).map((a) => a.name), ["甲"]);
  assert.deepEqual(agentsUsing({ id: "p1", kind: "provider" }, all).map((a) => a.name), ["甲"]);
  assert.deepEqual(agentsUsing({ id: "a2", kind: "agent" }, all), []);
  assert.deepEqual(agentsUsing({ id: "x", kind: "memory" }, all), []);
});

test("usageText 与 inUseReason", () => {
  assert.equal(usageText(0), "未使用");
  assert.equal(usageText(2), "2 个 Agent 使用");
  assert.equal(inUseReason([]), null);
  assert.equal(inUseReason([{ name: "甲" }, { name: "乙" }]), "「甲」「乙」还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。");
});

test("safeExternalUrl：只放行 http(s)", () => {
  assert.equal(safeExternalUrl("https://auth.example.com/authorize?x=1"), "https://auth.example.com/authorize?x=1");
  assert.equal(safeExternalUrl("http://127.0.0.1:3470/oauth/authorize"), "http://127.0.0.1:3470/oauth/authorize");
  assert.equal(safeExternalUrl("javascript:alert(1)"), null);
  assert.equal(safeExternalUrl("/relative"), null);
  assert.equal(safeExternalUrl(null), null);
});

test("约定：Agent 编辑器目录里不用 useDiscardGuard（leaveGuard 只有一个注册位置，编辑器在挂载时常驻注册，裁定 M3-24）", () => {
  const dir = new URL("../src/features/agents/", import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 0, "找不到 src/features/agents 下的文件");
  const bad = files.filter((f) => readFileSync(new URL(f, dir), "utf8").includes("useDiscardGuard"));
  assert.deepEqual(bad, []);
});
```

同时把 `tests/field-label.test.ts` 第 5 行的

```ts
import { Field, Pick } from "../src/components/common.tsx";
```

改为

```ts
import { Field, Pick } from "../src/components/Field.tsx";
```

（只改这一行，断言不动，spec §17 第 16 条。）

- [ ] **Step 3：运行，确认失败**

Run: `node --import tsx --test tests/m3-shared.test.ts tests/field-label.test.ts`
Expected：FAIL，`Cannot find module '…/src/components/FormRow.tsx'` 与 `…/src/components/Field.tsx`。

- [ ] **Step 4：新建 `src/components/Field.tsx`**

与旧 `common.tsx` 的 `Field` / `Pick` 行为相同，只是不再带旧的 `className="field"`（裁定 M3-23）：

```tsx
import { Children, cloneElement, isValidElement, useId, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";
import { Field as UiField, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * 表单行（从旧 common.tsx 原样迁来，spec §17 第 16 条）：只有一个子控件时，自动把 label 的 for 关联到它——
 * 子控件已有 id 就沿用，没有就注入一个；子节点是容器（一组按钮、一列勾选框）时不注入，免得 for 指向 <div>。
 * tests/field-label.test.ts 守着这条行为。
 */
export function Field({ label, help, htmlFor, children }: { label: string; help?: string; htmlFor?: string; children: ReactNode }) {
  const autoId = useId();
  let control = children;
  let target = htmlFor;
  if (!target && Children.count(children) === 1 && isValidElement(children)) {
    const { type } = children;
    const props = children.props as { id?: string };
    if (typeof type !== "string" || /^(input|textarea|select)$/.test(type)) {
      target = props.id ?? autoId;
      if (!props.id) control = cloneElement(children as ReactElement<{ id?: string }>, { id: autoId });
    }
  }
  return (
    <UiField>
      <FieldLabel htmlFor={target}>{label}</FieldLabel>
      {control}
      {help && <FieldDescription>{help}</FieldDescription>}
    </UiField>
  );
}

/**
 * 下拉选择（从旧 common.tsx 原样迁来）：空值映射成 "__none"；label 同时是 aria-label 和占位文字；
 * 多余的 props（id、aria-*、readOnlyGuard 的捕获处理函数）落在 role="combobox" 的触发器上。
 */
export function Pick({
  value,
  onChange,
  options,
  label,
  disabled = false,
  ...triggerProps
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  label: string;
  disabled?: boolean;
} & Omit<ComponentPropsWithoutRef<typeof SelectTrigger>, "value" | "children" | "className" | "disabled" | "onChange">) {
  return (
    <Select value={value || "__none"} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className="w-full" aria-label={label} {...triggerProps}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent position="popper">
        {options.map((o) => (
          <SelectItem value={o.value || "__none"} key={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
```

- [ ] **Step 5：新建 `src/components/FormRow.tsx`、`PermissionNote.tsx`、`FilterChips.tsx`**

```tsx
import type { ReactNode } from "react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type RowA11y = { id: string; "aria-invalid"?: true; "aria-describedby"?: string };

/**
 * 抽屉表单的一行（连接、记忆、模型连接、成员、API Key 共用）：label 用 for 关联控件；
 * 有错误时错误文字替代说明文字，控件带 aria-invalid，aria-describedby 指向错误；counter 放在右下角。
 * 与 M2 编辑器的 FormField 同一套写法，区别只是 id 由调用方给（不绑 Agent 字段名）。
 */
export function FormRow({
  id,
  label,
  help,
  error,
  counter,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  error?: string | null;
  counter?: ReactNode;
  className?: string;
  children: (a11y: RowA11y) => ReactNode;
}) {
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  const a11y: RowA11y = { id, ...(error ? { "aria-invalid": true as const } : {}), ...(note ? { "aria-describedby": note } : {}) };
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children(a11y)}
      {(error || help || counter) && (
        <div className="flex items-start gap-3">
          {error ? (
            <FieldError id={`${id}-error`} className="flex-1">
              {error}
            </FieldError>
          ) : help ? (
            <FieldDescription id={`${id}-help`} className="flex-1">
              {help}
            </FieldDescription>
          ) : (
            <span className="flex-1" />
          )}
          {counter && <span className="shrink-0 text-micro tabular-nums text-ink-4">{counter}</span>}
        </div>
      )}
    </div>
  );
}

/** 开关行：标题 + 一句说明，右侧放 Switch（调用前确认、启用工具）。 */
export function SwitchRow({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 border-t border-divider pt-3">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        {description && <p className="m-0 text-caption text-ink-3">{description}</p>}
      </div>
      {children}
    </div>
  );
}
```

```tsx
import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * 页顶的权限说明（spec §14.1 规则 1）：隐藏了写操作入口的页面，用它写清"谁可以做"。
 * 浏览器脚本用 getByRole("note") 加 hasText 定位。
 */
export function PermissionNote({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p role="note" className={cn("m-0 flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2", className)}>
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
      <span>{children}</span>
    </p>
  );
}
```

```tsx
import { cn } from "@/lib/utils";

/**
 * 一行可换行的筛选胶囊（记忆按范围、资产按来源 Agent，spec §10.6、§11.1）。选项数量不定，所以不用 Segmented。
 * 选中态用纸色加文字加重（spec §4.1），不用强调色。
 */
export function FilterChips<T extends string>({
  value,
  onChange,
  options,
  "aria-label": ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; count?: number }[];
  "aria-label": string;
}) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap items-center gap-1.5">
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-caption outline-none transition-colors duration-120 focus-visible:shadow-focus",
              on ? "border-selected bg-selected font-medium text-ink" : "border-border-strong bg-surface text-ink-2 hover:bg-hover",
            )}
          >
            {o.label}
            {o.count !== undefined && <span className="tabular-nums text-ink-3">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
```

- [ ] **Step 6：把 `readOnlyGuard` 挪到 `src/components/readOnly.ts`**

M2 报告"给 M3 作者的注意事项"建议的做法。先移动：

```bash
git mv src/features/agents/editor/readOnly.ts src/components/readOnly.ts
```

把文件开头注释的第一行

```ts
 * 只读 ≠ 禁用（spec §9.7、§14.1 规则 3；沿用旧 AgentEditor.tsx:106-119 的做法）：
```

改为

```ts
 * 只读 ≠ 禁用（spec §9.7、§14.1 规则 3；沿用旧 AgentEditor.tsx:106-119 的做法；M3 Task 1 从 features/agents/editor 迁来，编辑器和各个抽屉共用）：
```

移动后的完整内容应当是（与 M2 的实现逐字相同，只有这一行注释不同）：

```ts
/**
 * 只读 ≠ 禁用（spec §9.7、§14.1 规则 3；沿用旧 AgentEditor.tsx:106-119 的做法；M3 Task 1 从 features/agents/editor 迁来，编辑器和各个抽屉共用）：
 * 查看者看到的 Switch / Checkbox / Select / 颜色按钮保持正常外观、可以聚焦，但在捕获阶段拦下
 * 会改变值的指针和键盘事件。Input / Textarea 用原生 readOnly，不需要它。
 * 与旧版不同：放行 Tab 和 Escape——旧版拦截全部按键，键盘用户会被困在控件上（裁定 M2-9）。
 */
type GuardEvent = { key?: string; preventDefault(): void; stopPropagation(): void };
const PASS_KEYS = new Set(["Tab", "Escape"]);

export function readOnlyGuard(active: boolean) {
  if (!active) return {};
  const stop = (e: GuardEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  return {
    "aria-disabled": true as const,
    onPointerDownCapture: stop,
    onClickCapture: stop,
    onKeyDownCapture: (e: GuardEvent) => {
      if (!PASS_KEYS.has(e.key ?? "")) stop(e);
    },
  };
}
```

然后找出所有引用：

Run: `grep -rnE 'from "\./readOnly"|editor/readOnly' src tests`
Expected（M2 计划写到的）：`src/features/agents/editor/BasicSections.tsx`、`CapabilitySections.tsx`、`RuntimeSections.tsx` 各一行 `import { readOnlyGuard } from "./readOnly";`，`tests/agent-editor.test.ts` 一行 `import { readOnlyGuard } from "../src/features/agents/editor/readOnly.ts";`。M2 执行中如果别的文件也引用了它，同样处理。

逐个修改：
- 三个 `.tsx` 里的 `import { readOnlyGuard } from "./readOnly";` 改为 `import { readOnlyGuard } from "@/components/readOnly";`；
- `tests/agent-editor.test.ts` 里的 `"../src/features/agents/editor/readOnly.ts"` 改为 `"../src/components/readOnly.ts"`。

Run: `grep -rnE 'from "\./readOnly"|editor/readOnly' src tests`
Expected：没有输出。

- [ ] **Step 7：新建 `src/app/usage.ts` 与 `src/lib/url.ts`**

```ts
import type { Resource } from "../../shared/types";

/**
 * 哪些 Agent 用到了这个资源（spec §10.2、§12.2 的"N 个 Agent 使用"）。规则与服务端删除时的引用检查一致
 * （server/api.ts 的 DELETE /resources/:id：providerId、skillIds、toolIds、mcpIds），不看 subAgentIds（基线 §8 第 1 条）。
 * 数据来自 bootstrap，可能过期；删除时服务端还会再查一次。
 */
export function agentsUsing(target: Pick<Resource, "id" | "kind">, resources: Resource[]): Resource[] {
  const key = target.kind === "skill" ? "skillIds" : target.kind === "tool" ? "toolIds" : target.kind === "mcp" ? "mcpIds" : null;
  return resources.filter((r) => {
    if (r.kind !== "agent") return false;
    if (target.kind === "provider") return r.data?.providerId === target.id;
    return key ? ((r.data?.[key] as string[] | undefined) ?? []).includes(target.id) : false;
  });
}

export const usageText = (count: number): string => (count > 0 ? `${count} 个 Agent 使用` : "未使用");

/** 删除确认框里的禁用原因；没被使用时返回 null。 */
export function inUseReason(agents: Pick<Resource, "name">[]): string | null {
  if (!agents.length) return null;
  return `${agents.map((a) => `「${a.name}」`).join("")}还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。`;
}
```

```ts
/** 只放行 http(s) 地址（授权页链接这类来自服务端、要渲染成 <a href> 的地址）；其余一律返回 null。 */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}
```

- [ ] **Step 8：`src/components/ConfirmDialog.tsx` 加 `blockedReason`**

整份替换为（与 HEAD 相比只多了 `blockedReason` 的注释、参数、提示段落和按钮禁用条件）：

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
 * - blockedReason：条件不满足（例如还被 Agent 使用）时写明原因，确认按钮禁用（spec §14.1 规则 2）。
 *   服务端仍会再查一次：bootstrap 过期、没拦住时，失败提示照常出现、弹窗不关。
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
  blockedReason,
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
  blockedReason?: string | null;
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
        {blockedReason && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{blockedReason}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !!blockedReason}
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

- [ ] **Step 9：新建 `src/components/useDiscardGuard.tsx`**

```tsx
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setLeaveGuard } from "@/app/leaveGuard";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * 有还没保存（或不能再找回）的内容时，关掉之前先确认（裁定 M3-9、M3-10）。拦三类离开：
 * - 调用方自己的关闭：✕、Esc、点遮罩、「取消」都走 requestClose；
 * - 路由跳转，包括浏览器后退：active 时注册 M2 的 leaveGuard（useRoute 的 hashchange 与 go() 都经过它）；
 * - 刷新或关闭标签页：active 时挂 beforeunload。
 * 确认后先把 active 视为 false，再调 onDiscard，最后执行被拦下的那次离开（与 M2 leaveGuard 的约定一致）。
 * leaveGuard 只有一个注册位置，后注册的覆盖先注册的（裁定 M3-24）：这里只在 active 期间注册、关掉就注销；
 * 不要在自己常驻注册了守卫的页面（Agent 编辑器）里用它，否则抽屉关掉后编辑器的守卫不会回来。
 */
export function useDiscardGuard({
  active,
  onDiscard,
  title = "放弃未保存的更改？",
  description = "关闭后，这次填写的内容不会保存。",
  confirmLabel = "放弃更改",
}: {
  active: boolean;
  onDiscard: () => void;
  title?: string;
  description?: ReactNode;
  confirmLabel?: string;
}): { requestClose: () => void; dialog: ReactNode } {
  const activeRef = useRef(active);
  activeRef.current = active;
  const [pending, setPending] = useState<null | { leave: () => void }>(null);

  useEffect(() => {
    if (!active) return;
    const off = setLeaveGuard({ isBlocking: () => activeRef.current, ask: (leave) => setPending({ leave }) });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      off();
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [active]);

  const requestClose = () => {
    if (activeRef.current) setPending({ leave: () => {} });
    else onDiscard();
  };

  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => setPending(null)}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      onConfirm={async () => {
        const leave = pending?.leave ?? (() => {});
        activeRef.current = false;
        onDiscard();
        leave();
      }}
    />
  );
  return { requestClose, dialog };
}
```

- [ ] **Step 10：M1、M2 的两处 `Field` / `Pick` 改从新位置导入**

1. `src/features/conversation/SaveArtifactDialog.tsx`：`import { Field, Pick } from "@/components/common";` 改为 `import { Field, Pick } from "@/components/Field";`。
2. `src/features/agents/editor/RuntimeSections.tsx`：`import { Pick } from "@/components/common";` 改为 `import { Pick } from "@/components/Field";`。

Run: `grep -rn 'components/common' src/features src/app`
Expected：没有输出（剩下的引用都在 `src/components/` 下的旧页面里，Task 7、10、11、12 随旧页面删除）。

- [ ] **Step 11：运行测试，确认通过**

Run: `node --import tsx --test tests/m3-shared.test.ts tests/field-label.test.ts tests/agent-editor.test.ts`
Expected：PASS，0 fail。

Run: `npm run check && npm test && npm run build`
Expected：全部通过。

- [ ] **Step 12：浏览器实跑**

本 Task 没有新页面，用走查验证挪动没有影响 M1、M2 的页面：编辑器的只读（"查看者-编辑器只读"）、资产保存弹窗里的 `Field` / `Pick`。

Run: `npm run walkthrough`
Expected：退出码 0，"页面错误"一节不出现；截图目录里没有"-失败"的截图。

- [ ] **Step 13：提交**

```bash
FILES="src/components/Field.tsx src/components/FormRow.tsx src/components/PermissionNote.tsx src/components/FilterChips.tsx src/components/useDiscardGuard.tsx src/components/readOnly.ts src/components/ConfirmDialog.tsx src/app/usage.ts src/lib/url.ts src/features/agents/editor/BasicSections.tsx src/features/agents/editor/CapabilitySections.tsx src/features/agents/editor/RuntimeSections.tsx src/features/conversation/SaveArtifactDialog.tsx tests/agent-editor.test.ts tests/field-label.test.ts tests/m3-shared.test.ts"
git add $FILES
git commit -m "feat(ui): M3 共享部件——Field/Pick 新位置、抽屉表单行、页顶权限说明、筛选胶囊、未保存确认，确认框可写明不能删的原因；readOnlyGuard 挪到 components

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES src/features/agents/editor/readOnly.ts
```

（旧路径 `src/features/agents/editor/readOnly.ts` 已由 Step 6 的 `git mv` 暂存为删除，只写在 `--` 后面。Step 6 发现别的引用文件时，把它们也加进 `FILES`。）

---

### Task 2：连接与能力页骨架与「工具」Tab（列表、搜索、抽屉、JSON 校验、历史与回滚、删除），接入 `#/connections/tools`

**Files:**
- Create: `src/components/ResourceRow.tsx`, `src/features/connections/model.ts`, `src/features/connections/form.ts`, `src/features/connections/ConnectionFields.tsx`, `src/features/connections/HistoryPanel.tsx`, `src/features/connections/ConnectionDrawer.tsx`, `src/features/connections/ConnectionsTab.tsx`, `src/features/connections/ConnectionsPage.tsx`
- Modify: `src/app/RouteView.tsx`（`tools` Tab 换新页面，只改两处）、`src/components/ui/sonner.tsx`（裁定 M3-17）、`package.json`（去掉 `audit:legacy`）、`tests/ui-primitives.test.ts`（一行注释）
- Delete: `scripts/ui-audit-legacy.mjs`（裁定 M3-1）
- Test: `tests/connections-tools.test.ts`

本 Task 的 `model.ts`、`ConnectionDrawer.tsx`、`ConnectionsTab.tsx` 是"只有工具"的版本：MCP 的授权状态按基线两态判断、抽屉没有「工具」页和连接测试。它们依赖 Task 3 才有的 `src/app/mcpStatus.ts`、`McpToolsPanel`、`useConnectionActions`，没法在这里就写最终版本，Task 3 整份替换（替换前有一步 `git log` / `git diff` 检查，免得冲掉本 Task 修复轮的改动，预检 I3）。`ConnectionsPage.tsx` 以后只改几行。MCP 的字段组件（`ConnectionFields` 的 MCP 分支）和表单逻辑（`form.ts` 的 MCP 部分，包括已存密钥的归属 `savedSecretAfterSave`）在本 Task 一次写完并测试，Task 3 不再改；抽屉的 key 用打开计数（`openDrawer`），Task 3 的 `onShow` 靠它就地换成新建的这一条。

**Interfaces:**
- Consumes：Task 1 的 `FormRow`、`SwitchRow`、`Pick`、`PermissionNote`、`readOnlyGuard`、`useDiscardGuard`、`ConfirmDialog` 的 `blockedReason`、`agentsUsing` / `usageText` / `inUseReason`；M0 的 `Drawer`、`EmptyState`、`PageHeader`、`SearchInput`、`StatusPill`（`Tone`）、`Tabs*`；`CONNECTION_TABS` / `ConnectionTab`（`src/app/routes.ts:6-7`）；`isOwner` / `Role`（`src/app/permissions.ts`）；`formatTime`（`src/lib/format.ts`）。
- Produces：
  - `ResourceRow({ icon, name, description: { text; tone: "muted" | "err"; mono }, pills: Pill[], hint?, usage?, primary: { label; onClick; busy?; disabled?; strong? } | null, menu: RowMenuItem[], menuLabel })`；`Pill = { tone: Tone; icon: PillIcon | null; label: string; mono?: boolean }`、`PillIcon = "check" | "clock" | "x" | "slash" | "alert" | "shield"`、`RowMenuItem = { key; label; onSelect; destructive?; disabled? }`；`Pills({ pills })`。Task 4、8、9 复用。
  - `model.ts`：`ConnKind = "tool" | "mcp"`；`TAB_LABEL`；`tabCounts(resources): Record<ConnectionTab, number>`；`filterConnections(list, query)`；`McpAuthState = "none" | "pending" | "unconfirmed" | "authorized"`（本 Task 只有类型，Task 3 加 `mcpAuthState`）；`ConnectionAction = "authorize" | "discover" | "tools" | "edit" | "view" | "history" | "delete"`；`primaryConnectionAction(r, role)`、`menuConnectionActions(r, role)`、`actionLabel(action, r, role)`、`connectionPills(r): Pill[]`、`connectionDescription(r, lastError?)`、`changedFieldLabels(kind, before, after): string[]`。
  - `form.ts`：`ConnectionDraft`（上面列出的字段）、`ConnField`、`ConnErrors`、`METHODS`、`MAX_ENABLED_TOOLS = 60`、`DEFAULT_TOOL_SCHEMA`、`BUILTIN_SCHEMAS`、`BUILTIN_LABEL`、`draftFromResource(kind, r | null)`、`withType`、`withBuiltin`、`withAuth`、`withClearSecret`、`toggleTool(d, name)`、`parseHeaders(text)`、`parseSchema(text)`、`validateConnection(kind, d): ConnErrors`、`isDraftDirty(a, b)`、`toConnectionPayload(kind, d, original | null)`、`savedSecretAfterSave(kind, saved: Pick<Resource, "data" | "hasSecret"> | null, auth: AuthMode): { keepsSecret: boolean; note: string | null }`（OAuth 与其他方式互切时服务端会清掉旧凭证，m3-facts §3.2，预检 I1）。
  - `ConnectionFields({ kind, draft, errors, onChange, readOnly, hasSecret, authState: McpAuthState, authSwitchNote?: string | null })`：`hasSecret` 传"保存后仍会沿用的已存密钥"（`savedSecretAfterSave(...).keepsSecret`），不是 `resource.hasSecret`。
  - `HistoryPanel({ kind, resource, canRollback, blockedReason, onRolledBack })`；`ResourceVersion = { id; version; name; data; createdAt; createdBy }`（Task 6 的资产详情页也用这个类型）。
  - `ConnectionDrawer({ kind, resource, tab, onTab, readOnly, refresh, onClose })`，`DrawerTab = "config" | "history"`（Task 3 加 `"tools"` 与 `onShow`、`discover`）。
  - `ConnectionsTab({ kind, data, refresh })`（抽屉状态 `{ key, id, tab }`，`openDrawer(id, tab)` 每次打开加一）、`ConnectionsPage({ tab, data, refresh })`。

- [ ] **Step 1：写失败测试 `tests/connections-tools.test.ts`**

工具的全部纯函数、MCP 表单的纯函数（不依赖授权状态的部分）、`ConnectionFields` 的渲染、`ResourceRow` 的渲染：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  actionLabel,
  changedFieldLabels,
  connectionDescription,
  connectionPills,
  filterConnections,
  menuConnectionActions,
  primaryConnectionAction,
  tabCounts,
} from "../src/features/connections/model.ts";
import {
  DEFAULT_TOOL_SCHEMA,
  draftFromResource,
  isDraftDirty,
  parseHeaders,
  parseSchema,
  savedSecretAfterSave,
  toConnectionPayload,
  toggleTool,
  validateConnection,
  withAuth,
  withBuiltin,
  withClearSecret,
  withType,
} from "../src/features/connections/form.ts";
import { ConnectionFields } from "../src/features/connections/ConnectionFields.tsx";
import { ResourceRow } from "../src/components/ResourceRow.tsx";

const TOOLS = [{ name: "lookup_campaign", description: "查询广告活动" }, { name: "list_channels", description: "" }];
const mcp = (data: any = {}, extra: any = {}) =>
  ({
    id: "mcp_1",
    kind: "mcp",
    name: "ads-mcp",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { url: "https://ads.example.com/mcp", auth: "bearer", transport: "streamable-http", description: "", headers: {}, tools: [], enabledTools: [], approval: true, status: "unverified", ...data },
    ...extra,
  }) as any;
const tool = (data: any = {}, extra: any = {}) =>
  ({
    id: "tool_1",
    kind: "tool",
    name: "查询广告指标",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { description: "按渠道查询", type: "http", url: "https://93.184.215.14/x", method: "POST", schema: DEFAULT_TOOL_SCHEMA, headers: {}, approval: true, enabled: true, ...data },
    ...extra,
  }) as any;

test("primaryConnectionAction（工具）：所有者是「编辑」，编辑者和查看者是「查看」（spec §10.2、§10.5）", () => {
  assert.equal(primaryConnectionAction(tool(), "owner"), "edit");
  assert.equal(primaryConnectionAction(tool(), "editor"), "view");
  assert.equal(primaryConnectionAction(tool(), "viewer"), "view");
  assert.equal(actionLabel("view", tool(), "editor"), "查看");
});

test("menuConnectionActions（工具）：所有者是「历史」「删除」；其他人只有「历史」", () => {
  assert.deepEqual(menuConnectionActions(tool(), "owner"), ["history", "delete"]);
  assert.deepEqual(menuConnectionActions(tool(), "editor"), ["history"]);
});

test("connectionPills（工具）：类型、启用状态、调用前确认；已停用是中性色，不用红色（基线 §0）", () => {
  assert.deepEqual(
    connectionPills(tool()).map((p) => [p.tone, p.label]),
    [
      ["neutral", "POST API"],
      ["ok", "已启用"],
      ["warn", "调用前确认"],
    ],
  );
  const off = connectionPills(tool({ type: "builtin", enabled: false, approval: false }));
  assert.deepEqual(off.map((p) => [p.tone, p.icon, p.label]), [
    ["neutral", null, "内置工具"],
    ["neutral", "slash", "已停用"],
  ]);
});

test("connectionDescription（工具）：没写描述时是「暂无描述」", () => {
  assert.deepEqual(connectionDescription(tool({ description: "" })), { text: "暂无描述", tone: "muted", mono: false });
});

test("filterConnections：按名称、描述、URL 搜索，不分大小写；tabCounts 是未过滤的总数", () => {
  const list = [tool(), tool({ description: "别的" }, { id: "tool_2", name: "指标计算器" })];
  assert.deepEqual(filterConnections(list, "93.184").map((r) => r.id), ["tool_1", "tool_2"]);
  assert.deepEqual(filterConnections(list, "计算").map((r) => r.id), ["tool_2"]);
  assert.deepEqual(filterConnections(list, "  ").length, 2);
  assert.deepEqual(tabCounts([...list, { kind: "mcp" } as any, { kind: "skill" } as any]), { tools: 2, mcp: 1, skills: 1, memory: 0 });
});

test("changedFieldLabels：只列有变化的字段名；没有变化时为空", () => {
  const now = tool();
  assert.deepEqual(changedFieldLabels("tool", { name: now.name, data: now.data }, now), []);
  assert.deepEqual(changedFieldLabels("tool", { name: "旧名字", data: { ...now.data, description: "旧描述", approval: false } }, now), ["名称", "描述", "调用前确认"]);
});

test("draftFromResource：新建工具用旧 toolDefaults；JSON 字段存成缩进后的原文", () => {
  const d = draftFromResource("tool", null);
  assert.equal(d.type, "http");
  assert.equal(d.method, "POST");
  assert.equal(d.approval, true);
  assert.equal(d.enabled, true);
  assert.deepEqual(JSON.parse(d.schemaText), DEFAULT_TOOL_SCHEMA);
  assert.equal(d.headersText, "{}");
});

test("withType / withBuiltin：切到内置时选中「当前时间」并重置 schema；切回 HTTP 时 schema 不恢复（基线 §4）", () => {
  const http = draftFromResource("tool", null);
  const builtin = withType(http, "builtin");
  assert.equal(builtin.builtin, "current_time");
  assert.deepEqual(JSON.parse(builtin.schemaText), { type: "object", properties: {}, additionalProperties: false });
  assert.deepEqual(JSON.parse(withType(builtin, "http").schemaText), { type: "object", properties: {}, additionalProperties: false });
  assert.deepEqual(JSON.parse(withBuiltin(builtin, "calculator").schemaText).required, ["operation", "a", "b"]);
});

test("parseHeaders：给出能看懂的错误，而不是原始的 JS 报错（spec §10.4）", () => {
  assert.deepEqual(parseHeaders(""), { value: {} });
  assert.deepEqual(parseHeaders('{"X-Team": "growth"}'), { value: { "X-Team": "growth" } });
  assert.deepEqual(parseHeaders("{bad"), { error: "不是有效的 JSON：检查引号、逗号和括号是否成对" });
  assert.deepEqual(parseHeaders("[]"), { error: '请求头要写成 JSON 对象，例如 {"X-Team": "growth"}' });
  assert.deepEqual(parseHeaders('{"X Team": "a"}'), { error: "请求头名「X Team」只能包含字母、数字和连字符" });
  assert.deepEqual(parseHeaders('{"Cookie": "a"}'), { error: "「Cookie」由系统设置，不能自定义" });
  assert.deepEqual(parseHeaders('{"X-Api-Key": "a"}'), { error: "「X-Api-Key」像是认证信息，请填到上面的密钥栏，不要放进请求头" });
  assert.deepEqual(parseHeaders('{"X-Count": 3}'), { error: "请求头「X-Count」的值要用引号写成字符串" });
});

test("parseSchema：根类型必须是 object", () => {
  assert.deepEqual(parseSchema('{"type":"object","properties":{}}'), { value: { type: "object", properties: {} } });
  assert.deepEqual(parseSchema('{"type":"string"}'), { error: '参数定义的根类型必须是 object（"type": "object"）' });
  assert.deepEqual(parseSchema(""), { error: "请填写参数定义" });
});

test("validateConnection：工具要名称、描述、URL；内置工具不要 URL", () => {
  const empty = draftFromResource("tool", null);
  assert.deepEqual(Object.keys(validateConnection("tool", empty)).sort(), ["description", "name", "url"]);
  const builtin = { ...withType(empty, "builtin"), name: "时间", description: "当前时间" };
  assert.deepEqual(validateConnection("tool", builtin), {});
  assert.equal(validateConnection("tool", { ...builtin, type: "http", url: "ftp://x" }).url, "URL 要以 http:// 或 https:// 开头");
  assert.equal(validateConnection("tool", { ...builtin, name: "x".repeat(81) }).name, "名称最多 80 个字");
});

test("toConnectionPayload（工具）：留空不改密钥；勾选移除时发空串；填了新值就替换", () => {
  const r = tool({}, { hasSecret: true });
  const d = draftFromResource("tool", r);
  assert.equal("secret" in toConnectionPayload("tool", d, r), false);
  assert.equal(toConnectionPayload("tool", withClearSecret(d, true), r).secret, "");
  assert.equal(toConnectionPayload("tool", { ...d, secret: " tok-2 " }, r).secret, "tok-2");
  const body = toConnectionPayload("tool", d, r);
  assert.deepEqual(body.data, { ...r.data });
  assert.equal(body.name, "查询广告指标");
});

test("toConnectionPayload（内置工具）：带 builtin，url 为空", () => {
  const d = { ...withBuiltin(withType(draftFromResource("tool", null), "builtin"), "metrics_demo"), name: "指标", description: "演示" };
  const body = toConnectionPayload("tool", d, null);
  assert.equal((body.data as any).type, "builtin");
  assert.equal((body.data as any).builtin, "metrics_demo");
  assert.equal(body.data.url, "");
});

test("isDraftDirty：打开后没改动就不算改动", () => {
  const d = draftFromResource("tool", tool());
  assert.equal(isDraftDirty(d, draftFromResource("tool", tool())), false);
  assert.equal(isDraftDirty({ ...d, name: "新名字" }, d), true);
});

test("primaryConnectionAction（MCP）：待授权 → 授权；连接失败 → 重新测试；有工具 → 选择工具；其余 → 连接测试（基线顺序）", () => {
  const pending = mcp({ auth: "oauth", status: "error", tools: TOOLS });
  assert.equal(primaryConnectionAction(pending, "owner"), "authorize");
  assert.equal(actionLabel("authorize", pending, "owner"), "授权");
  const failed = mcp({ status: "error", tools: TOOLS });
  assert.equal(primaryConnectionAction(failed, "owner"), "discover");
  assert.equal(actionLabel("discover", failed, "owner"), "重新测试");
  assert.equal(primaryConnectionAction(mcp({ status: "connected", tools: TOOLS }), "owner"), "tools");
  assert.equal(primaryConnectionAction(mcp(), "owner"), "discover");
  assert.equal(actionLabel("discover", mcp(), "owner"), "连接测试");
  assert.equal(primaryConnectionAction(mcp(), "viewer"), "view");
});

test("menuConnectionActions（MCP）：排除主操作；非所有者只有查看工具与历史", () => {
  assert.deepEqual(menuConnectionActions(mcp({ status: "connected", tools: TOOLS }), "owner"), ["discover", "edit", "history", "delete"]);
  assert.deepEqual(menuConnectionActions(mcp({ status: "connected", tools: TOOLS }), "editor"), ["tools", "history"]);
  assert.equal(actionLabel("tools", mcp(), "editor"), "查看工具");
  assert.deepEqual(menuConnectionActions(mcp(), "viewer"), ["history"]);
});

test("connectionDescription（MCP）：没写描述显示 URL（等宽）；连接失败换成错误说明，本次测试的原因优先", () => {
  assert.deepEqual(connectionDescription(mcp()), { text: "https://ads.example.com/mcp", tone: "muted", mono: true });
  const failed = mcp({ status: "error", lastChecked: new Date(2026, 8, 27, 14, 2).getTime() });
  assert.equal(connectionDescription(failed).text, "上次连接测试未通过（9/27 14:02）。检查服务地址与认证信息后点「重新测试」。");
  assert.equal(connectionDescription(failed, "connect ECONNREFUSED 127.0.0.1:1").text, "连接测试失败：connect ECONNREFUSED 127.0.0.1:1。检查服务地址与认证信息后点「重新测试」。");
  assert.equal(connectionDescription(failed).tone, "err");
});

test("changedFieldLabels（MCP）：连接测试带来的 tools / status 变化也算；已选工具按集合比较", () => {
  const now = mcp({ status: "connected", tools: TOOLS, enabledTools: ["a", "b"] });
  assert.deepEqual(changedFieldLabels("mcp", { name: now.name, data: { ...now.data, enabledTools: ["b", "a"] } }, now), []);
  assert.deepEqual(changedFieldLabels("mcp", { name: now.name, data: { ...now.data, status: "unverified", tools: [] } }, now), ["发现的工具", "连接状态"]);
});

test("toConnectionPayload（MCP）：OAuth 与无认证都不发密钥；Bearer 照常；带上已选工具与 lastChecked，不带 tools", () => {
  const r = mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"], lastChecked: 42 }, { hasSecret: true });
  const d = { ...draftFromResource("mcp", r), secret: "tok" };
  assert.equal(toConnectionPayload("mcp", d, r).secret, "tok");
  assert.equal("secret" in toConnectionPayload("mcp", { ...d, auth: "oauth" }, r), false);
  // 从 Bearer 切到无认证：这次填的密钥被清掉，也不提交（spec §10.4）；已保存的密钥保留（裁定 M3-11）
  const none = withAuth(d, "none");
  assert.equal(none.secret, "");
  assert.equal("secret" in toConnectionPayload("mcp", { ...none, secret: "漏网" }, r), false);
  const body = toConnectionPayload("mcp", d, r);
  assert.deepEqual((body.data as any).enabledTools, ["lookup_campaign"]);
  assert.equal((body.data as any).lastChecked, 42);
  assert.equal("tools" in body.data, false);
  assert.equal(validateConnection("mcp", { ...d, description: "" }).description, undefined, "MCP 的描述可以不填");
});

test("toggleTool：勾上与取消", () => {
  const d = draftFromResource("mcp", mcp());
  assert.deepEqual(toggleTool(d, "a").enabledTools, ["a"]);
  assert.deepEqual(toggleTool(toggleTool(d, "a"), "a").enabledTools, []);
});

test("ConnectionFields（MCP）：OAuth 下不显示密钥输入框，按授权状态给说明；无认证时整块隐藏", () => {
  const base = { kind: "mcp", errors: {}, onChange() {}, readOnly: false, hasSecret: true };
  const oauth = renderToStaticMarkup(h(ConnectionFields, { ...base, draft: { ...draftFromResource("mcp", mcp()), auth: "oauth" }, authState: "unconfirmed" } as any));
  assert.doesNotMatch(oauth, /Bearer Token（可选）/);
  assert.match(oauth, /已经发起过授权，但还没有用它连上过服务/);
  const none = renderToStaticMarkup(h(ConnectionFields, { ...base, draft: { ...draftFromResource("mcp", mcp()), auth: "none" }, authState: "none" } as any));
  assert.doesNotMatch(none, /Bearer Token/);
  assert.match(none, /不发送任何认证信息。/);
  assert.match(none, /服务 URL/);
});

test("savedSecretAfterSave：OAuth 与其他方式之间切换时，已存凭证保存后会被服务端清掉（server/api.ts:527-535）", () => {
  const oauthSaved = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.deepEqual(savedSecretAfterSave("mcp", oauthSaved, "oauth"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", oauthSaved, "bearer"), { keepsSecret: false, note: "从 OAuth 切换过来：原来的授权凭证会在保存时清除，请填写新的 Token。" });
  assert.equal(savedSecretAfterSave("mcp", oauthSaved, "none").keepsSecret, false);
  const bearerSaved = mcp({ auth: "bearer" }, { hasSecret: true });
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "bearer"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "oauth"), { keepsSecret: false, note: "切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。" });
  assert.deepEqual(savedSecretAfterSave("mcp", mcp({ auth: "bearer" }), "oauth"), { keepsSecret: false, note: null }, "没有已存密钥时不提醒");
  // 裁定 M3-11：Bearer → 无认证，已存密钥服务端不清
  assert.deepEqual(savedSecretAfterSave("mcp", bearerSaved, "none"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("tool", tool({}, { hasSecret: true }), "bearer"), { keepsSecret: true, note: null });
  assert.deepEqual(savedSecretAfterSave("mcp", null, "oauth"), { keepsSecret: false, note: null });
});

test("ConnectionFields（MCP，OAuth → Bearer）：不说「留空保持不变」、没有「移除已保存的密钥」，写明旧凭证会被清除", () => {
  const saved = mcp({ auth: "oauth" }, { hasSecret: true });
  const draft = withAuth(draftFromResource("mcp", saved), "bearer");
  const carry = savedSecretAfterSave("mcp", saved, draft.auth);
  const html = renderToStaticMarkup(
    h(ConnectionFields, { kind: "mcp", draft, errors: {}, onChange() {}, readOnly: false, hasSecret: carry.keepsSecret, authState: "none", authSwitchNote: carry.note } as any),
  );
  assert.match(html, /Bearer Token（可选）/);
  assert.doesNotMatch(html, /留空保持不变/);
  assert.doesNotMatch(html, /移除已保存的密钥/);
  assert.match(html, /从 OAuth 切换过来：原来的授权凭证会在保存时清除，请填写新的 Token。/);
});

test("ConnectionFields（MCP，Bearer → OAuth）：提醒已保存的 Bearer Token 会被清除；只读时不显示提醒", () => {
  const saved = mcp({ auth: "bearer" }, { hasSecret: true });
  const draft = withAuth(draftFromResource("mcp", saved), "oauth");
  const carry = savedSecretAfterSave("mcp", saved, draft.auth);
  const props = { kind: "mcp", draft, errors: {}, onChange() {}, hasSecret: carry.keepsSecret, authState: "pending", authSwitchNote: carry.note } as any;
  assert.match(renderToStaticMarkup(h(ConnectionFields, { ...props, readOnly: false })), /切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。/);
  assert.doesNotMatch(renderToStaticMarkup(h(ConnectionFields, { ...props, readOnly: true })), /会在保存时清除/);
});

const fields = (over: any = {}) =>
  renderToStaticMarkup(
    h(ConnectionFields, { kind: "tool", draft: draftFromResource("tool", tool()), errors: {}, onChange() {}, readOnly: false, hasSecret: true, authState: "none", ...over }),
  );

test("ConnectionFields（工具，可编辑）：已有密钥时留空保持不变，并有「移除已保存的密钥」", () => {
  const html = fields();
  assert.match(html, /<label[^>]*for="tool-name"/);
  assert.match(html, /Bearer Token（可选）/);
  assert.match(html, /已保存密钥，留空保持不变。/);
  assert.match(html, /移除已保存的密钥/);
  assert.match(html, /参数定义（JSON Schema）/);
  assert.match(html, /aria-label="启用工具"/);
});

test("ConnectionFields：JSON 错误标在控件上（aria-invalid + 错误文字）", () => {
  const html = fields({ errors: { headersText: "不是有效的 JSON：检查引号、逗号和括号是否成对" } });
  assert.match(html, /<textarea[^>]*id="tool-headers"[^>]*aria-invalid="true"[^>]*aria-describedby="tool-headers-error"/);
  assert.match(html, /id="tool-headers-error"[^>]*>不是有效的 JSON/);
});

test("ConnectionFields（只读）：输入框 readOnly 不禁用；开关带 aria-disabled 不带 disabled；不显示密钥输入框", () => {
  const html = fields({ readOnly: true });
  assert.match(html, /<input[^>]*id="tool-name"[^>]*readOnly=""/);
  assert.doesNotMatch(html, /Bearer Token（可选）/);
  assert.match(html, /密钥已加密保存。/);
  const sw = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
  assert.equal(sw.length, 2);
  for (const s of sw) {
    assert.match(s, /aria-disabled="true"/);
    assert.doesNotMatch(s, /\sdisabled=""/);
  }
});

test("ConnectionFields（内置工具）：不显示 URL、请求方法和密钥", () => {
  const html = fields({ draft: withType(draftFromResource("tool", tool()), "builtin") });
  assert.match(html, /内置能力/);
  assert.doesNotMatch(html, /API URL/);
  assert.doesNotMatch(html, /请求方法/);
  assert.doesNotMatch(html, /Bearer Token/);
});

test("ResourceRow：名称、错误色描述、标签、用量、主操作、⋯；菜单为空时没有 ⋯", () => {
  const html = renderToStaticMarkup(
    h(ResourceRow, {
      icon: h("svg"),
      name: "crm-bridge",
      description: { text: "上次连接测试未通过。", tone: "err", mono: false },
      pills: [{ tone: "err", icon: "x", label: "连接失败" }],
      usage: "未使用",
      primary: { label: "重新测试", onClick() {} },
      menu: [{ key: "history", label: "历史", onSelect() {} }],
      menuLabel: "更多操作 · crm-bridge",
    }),
  );
  assert.match(html, />crm-bridge<\/p><p class="[^"]*text-err-fg[^"]*">上次连接测试未通过。<\/p>/);
  assert.match(html, /bg-err-bg[^"]*"><svg[^>]*lucide-x/);
  assert.match(html, />未使用<\/span>/);
  assert.match(html, />重新测试<\/button>/);
  assert.match(html, /aria-label="更多操作 · crm-bridge"/);
  const bare = renderToStaticMarkup(h(ResourceRow, { icon: null, name: "k", description: { text: "", tone: "muted", mono: false }, pills: [], primary: null, menu: [], menuLabel: "x" }));
  assert.doesNotMatch(bare, /aria-label="x"/);
  assert.doesNotMatch(bare, /w-24/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/connections-tools.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/connections/model.ts'`。

- [ ] **Step 3：新建 `src/components/ResourceRow.tsx`**

```tsx
import type { ReactNode } from "react";
import { AlertTriangle, Check, CircleSlash, Clock, MoreHorizontal, ShieldCheck, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { StatusPill, type Tone } from "./StatusPill";

export type PillIcon = "check" | "clock" | "x" | "slash" | "alert" | "shield";
/** 一个状态标签的内容；三重编码（图标 + 文字 + 底色）由 StatusPill 负责。纯函数模块只 import type 这个类型。 */
export type Pill = { tone: Tone; icon: PillIcon | null; label: string; mono?: boolean };
export type RowMenuItem = { key: string; label: string; onSelect: () => void; destructive?: boolean; disabled?: boolean };

const ICON: Record<PillIcon, LucideIcon> = { check: Check, clock: Clock, x: X, slash: CircleSlash, alert: AlertTriangle, shield: ShieldCheck };

export function Pills({ pills }: { pills: Pill[] }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {pills.map((p) => (
        <StatusPill key={p.label} tone={p.tone} icon={p.icon ? ICON[p.icon] : null} className={p.mono ? "font-mono" : undefined}>
          {p.label}
        </StatusPill>
      ))}
    </div>
  );
}

/**
 * 资源列表的统一行（spec §10.2；连接与能力、模型连接、API Key 共用）：图标、名称、描述（单行）、状态标签、
 * "N 个 Agent 使用"、主操作、⋯。只负责显示；主操作和菜单项由调用方算好传进来，菜单为空时不显示 ⋯。
 */
export function ResourceRow({
  icon,
  name,
  description,
  pills,
  hint,
  usage,
  primary,
  menu,
  menuLabel,
}: {
  icon: ReactNode;
  name: string;
  description: { text: string; tone: "muted" | "err"; mono: boolean };
  pills: Pill[];
  hint?: ReactNode;
  usage?: string;
  primary: { label: string; onClick: () => void; busy?: boolean; disabled?: boolean; strong?: boolean } | null;
  menu: RowMenuItem[];
  menuLabel: string;
}) {
  const plain = menu.filter((m) => !m.destructive);
  const danger = menu.filter((m) => m.destructive);
  return (
    <li className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
      <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-surface-2 text-neutral-fg [&>svg]:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-semibold text-ink">{name}</p>
        <p className={cn("m-0 truncate text-caption", description.tone === "err" ? "text-err-fg" : "text-ink-3", description.mono && "font-mono")}>{description.text}</p>
        <Pills pills={pills} />
        {hint && <div className="mt-1.5 text-caption text-ink-3">{hint}</div>}
      </div>
      {usage !== undefined && <span className="w-24 shrink-0 text-right text-caption text-ink-3">{usage}</span>}
      {primary && (
        <Button size="sm" variant={primary.strong ? "primary" : "secondary"} disabled={primary.busy || primary.disabled} onClick={primary.onClick}>
          {primary.busy && <Spinner label="处理中" className="size-3.5" />}
          {primary.label}
        </Button>
      )}
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={menuLabel}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            {plain.map((m) => (
              <DropdownMenuItem key={m.key} disabled={m.disabled} onSelect={m.onSelect}>
                {m.label}
              </DropdownMenuItem>
            ))}
            {danger.length > 0 && <DropdownMenuSeparator />}
            {danger.map((m) => (
              <DropdownMenuItem key={m.key} variant="destructive" disabled={m.disabled} onSelect={m.onSelect}>
                {m.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
```

- [ ] **Step 4：新建 `src/features/connections/model.ts`（只有工具的版本）**

```ts
import type { Resource } from "../../../shared/types";
import type { ConnectionTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import type { Pill } from "@/components/ResourceRow";
import { formatTime } from "@/lib/format";

export type ConnKind = "tool" | "mcp";
export const TAB_LABEL: Record<ConnectionTab, string> = { tools: "工具", mcp: "MCP", skills: "Skills", memory: "记忆" };

/** Tab 上显示的是未过滤的总数（基线 §4）。 */
export function tabCounts(resources: Resource[]): Record<ConnectionTab, number> {
  const n = (kind: string) => resources.filter((r) => r.kind === kind).length;
  return { tools: n("tool"), mcp: n("mcp"), skills: n("skill"), memory: n("memory") };
}

/** 工具页和 MCP 页的搜索（spec §10.1 新增）：名称、描述、URL，不分大小写。 */
export function filterConnections(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((r) => `${r.name} ${r.data?.description ?? ""} ${r.data?.url ?? ""}`.toLowerCase().includes(q));
}

/**
 * MCP 连接的 OAuth 状态。ConnectionFields 按它显示说明文字；判断函数 mcpAuthState 在 Task 3 加上（裁定 M3-2），
 * 这一期表单里只会用到 "none"（工具没有认证方式）。
 */
export type McpAuthState = "none" | "pending" | "unconfirmed" | "authorized";

/** OAuth 连接还没授权（基线 §4 的判断：auth 为 oauth 且没有保存凭证）。 */
const oauthPending = (r: Pick<Resource, "data" | "hasSecret">) => r.data?.auth === "oauth" && !r.hasSecret;

export type ConnectionAction = "authorize" | "discover" | "tools" | "edit" | "view" | "history" | "delete";

/**
 * 列表行的主操作（spec §10.2，顺序与旧 Resources.tsx:660-670 一致）：待授权 → 授权；连接失败 → 重新测试；
 * 已发现工具 → 选择工具；其余 MCP → 连接测试、工具 → 编辑。非所有者只能看：主操作是「查看」（spec §10.5）。
 */
export function primaryConnectionAction(r: Resource, role: Role): ConnectionAction {
  if (!isOwner(role)) return "view";
  if (r.kind !== "mcp") return "edit";
  if (oauthPending(r)) return "authorize";
  if (r.data?.status === "error") return "discover";
  if ((r.data?.tools?.length ?? 0) > 0) return "tools";
  return "discover";
}

/** ⋯ 菜单：其余候选操作（不含主操作），加上「历史」；所有者最后是「删除」。非所有者只有只读项。 */
export function menuConnectionActions(r: Resource, role: Role): ConnectionAction[] {
  const primary = primaryConnectionAction(r, role);
  const hasTools = r.kind === "mcp" && (r.data?.tools?.length ?? 0) > 0;
  if (!isOwner(role)) return [...(hasTools ? (["tools"] as const) : []), "history"];
  const candidates: ConnectionAction[] =
    r.kind === "mcp" ? [...(r.data?.auth === "oauth" ? (["authorize"] as const) : []), "discover", ...(hasTools ? (["tools"] as const) : []), "edit"] : ["edit"];
  return [...candidates.filter((a) => a !== primary), "history", "delete"];
}

export function actionLabel(action: ConnectionAction, r: Resource, role: Role): string {
  switch (action) {
    case "authorize":
      return oauthPending(r) ? "授权" : "重新授权";
    case "discover":
      return r.data?.status === "error" ? "重新测试" : "连接测试";
    case "tools":
      return isOwner(role) ? "选择工具" : "查看工具";
    case "edit":
      return "编辑";
    case "view":
      return "查看";
    case "history":
      return "历史";
    case "delete":
      return "删除";
  }
}


/** 状态标签（基线 §4 的规则，顺序按 mockup 06）：三重编码由 StatusPill 负责，这里只决定内容。 */
export function connectionPills(r: Resource): Pill[] {
  const d = r.data ?? {};
  const approval: Pill[] = d.approval ? [{ tone: "warn", icon: "alert", label: "调用前确认" }] : [];
  if (r.kind !== "mcp")
    return [
      { tone: "neutral", icon: null, label: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API` },
      d.enabled === false ? { tone: "neutral", icon: "slash", label: "已停用" } : { tone: "ok", icon: "check", label: "已启用" },
      ...approval,
    ];
  const status: Pill =
    d.status === "connected"
      ? { tone: "ok", icon: "check", label: "已连接" }
      : d.status === "error"
        ? { tone: "err", icon: "x", label: "连接失败" }
        : { tone: "neutral", icon: "clock", label: "未验证" };
  const oauth: Pill[] =
    d.auth !== "oauth" ? [] : r.hasSecret ? [{ tone: "ok", icon: "shield", label: "OAuth 已授权" }] : [{ tone: "warn", icon: "clock", label: "OAuth 待授权" }];
  return [
    status,
    ...oauth,
    { tone: "neutral", icon: null, label: `${d.enabledTools?.length ?? 0} / ${d.tools?.length ?? 0} 个工具已选` },
    ...approval,
    { tone: "neutral", icon: null, label: d.transport === "sse" ? "SSE" : "Streamable HTTP" },
  ];
}

/** 行里的描述位置：连接失败时换成错误说明（错误色，spec §10.2）；MCP 没写描述时显示 URL（等宽）。 */
export function connectionDescription(r: Resource, lastError?: string): { text: string; tone: "muted" | "err"; mono: boolean } {
  const d = r.data ?? {};
  if (r.kind === "mcp" && d.status === "error") {
    const head = lastError
      ? `连接测试失败：${lastError}。`
      : `上次连接测试未通过${d.lastChecked ? `（${formatTime(d.lastChecked)}）` : ""}。`;
    return { text: head + "检查服务地址与认证信息后点「重新测试」。", tone: "err", mono: false };
  }
  if (d.description) return { text: d.description, tone: "muted", mono: false };
  return r.kind === "mcp" ? { text: d.url ?? "", tone: "muted", mono: true } : { text: "暂无描述", tone: "muted", mono: false };
}

/** 历史版本与当前配置相比，哪些字段不一样（只列字段名，spec §10.3「历史」页）。 */
const FIELD_LABELS: Record<ConnKind, [string, string][]> = {
  tool: [
    ["name", "名称"],
    ["description", "描述"],
    ["type", "工具类型"],
    ["builtin", "内置能力"],
    ["url", "URL"],
    ["method", "请求方法"],
    ["schema", "参数定义"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabled", "启用"],
  ],
  mcp: [
    ["name", "名称"],
    ["description", "描述"],
    ["url", "服务 URL"],
    ["transport", "连接方式"],
    ["auth", "认证方式"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabledTools", "已选工具"],
    ["tools", "发现的工具"],
    ["status", "连接状态"],
  ],
};
const canonical = (key: string, v: unknown) =>
  JSON.stringify(key === "enabledTools" && Array.isArray(v) ? [...v].sort() : v === undefined ? null : v);

export function changedFieldLabels(kind: ConnKind, before: { name: string; data: any }, after: { name: string; data: any }): string[] {
  return FIELD_LABELS[kind]
    .filter(([key]) =>
      key === "name" ? before.name !== after.name : canonical(key, before.data?.[key]) !== canonical(key, after.data?.[key]),
    )
    .map(([, label]) => label);
}
```

- [ ] **Step 5：新建 `src/features/connections/form.ts`**

```ts
import type { Resource } from "../../../shared/types";
import type { ConnKind } from "./model";

/**
 * 工具与 MCP 的连接表单（spec §10.4：字段、默认值、切换联动与基线 §4 一致，另修两处——JSON 实时校验、切到无认证不提交已填的密钥）。
 * JSON 字段在表单里存原文，保存时才解析；数字、布尔照原样。
 */
export type BuiltinId = "current_time" | "calculator" | "metrics_demo";
export type AuthMode = "bearer" | "oauth" | "none";
export type ConnectionDraft = {
  name: string;
  description: string;
  url: string;
  headersText: string;
  approval: boolean;
  secret: string;
  clearSecret: boolean;
  // 只有工具用
  type: "http" | "builtin";
  builtin: BuiltinId;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  schemaText: string;
  enabled: boolean;
  // 只有 MCP 用
  transport: "streamable-http" | "sse";
  auth: AuthMode;
  enabledTools: string[];
};
export type ConnField = "name" | "description" | "url" | "headersText" | "schemaText";
export type ConnErrors = Partial<Record<ConnField, string>>;

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export const MAX_ENABLED_TOOLS = 60;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);

/** 新建工具时的参数定义（旧 Resources.tsx 的 toolDefaults）。 */
export const DEFAULT_TOOL_SCHEMA = { type: "object", properties: { query: { type: "string", description: "查询内容" } }, required: ["query"] };
/** 切到内置工具时重置成的 schema（旧 ConnectionForm 的写法：切回 HTTP 时不恢复）。 */
const BUILTIN_RESET_SCHEMA = { type: "object", properties: {}, additionalProperties: false };
/** 选中某个内置能力时预设的 schema。 */
export const BUILTIN_SCHEMAS: Record<BuiltinId, object> = {
  current_time: { type: "object", properties: {} },
  calculator: {
    type: "object",
    properties: {
      operation: { type: "string", enum: ["add", "subtract", "multiply", "divide", "rate", "change"] },
      a: { type: "number" },
      b: { type: "number" },
    },
    required: ["operation", "a", "b"],
  },
  metrics_demo: { type: "object", properties: { period: { type: "string" } } },
};
export const BUILTIN_LABEL: Record<BuiltinId, string> = {
  current_time: "当前时间",
  calculator: "指标计算器",
  metrics_demo: "示例营销指标（固定演示数据）",
};

export function draftFromResource(kind: ConnKind, r: Resource | null): ConnectionDraft {
  const d = r?.data ?? {};
  return {
    name: r?.name ?? "",
    description: d.description ?? "",
    url: d.url ?? "",
    headersText: pretty(d.headers ?? {}),
    approval: d.approval ?? true,
    secret: "",
    clearSecret: false,
    type: d.type === "builtin" ? "builtin" : "http",
    builtin: (d.builtin as BuiltinId) ?? "current_time",
    method: d.method ?? "POST",
    schemaText: pretty(d.schema ?? (kind === "tool" ? DEFAULT_TOOL_SCHEMA : {})),
    enabled: d.enabled ?? true,
    transport: d.transport === "sse" ? "sse" : "streamable-http",
    auth: d.auth === "oauth" || d.auth === "none" ? d.auth : "bearer",
    enabledTools: [...(d.enabledTools ?? [])],
  };
}

/** 切换工具类型：切到内置时选中「当前时间」并重置 schema；切回 HTTP 时 schema 不恢复（基线 §4）。 */
export function withType(d: ConnectionDraft, type: ConnectionDraft["type"]): ConnectionDraft {
  if (type === d.type) return d;
  return type === "builtin" ? { ...d, type, builtin: "current_time", schemaText: pretty(BUILTIN_RESET_SCHEMA) } : { ...d, type };
}
export function withBuiltin(d: ConnectionDraft, builtin: BuiltinId): ConnectionDraft {
  return { ...d, builtin, schemaText: pretty(BUILTIN_SCHEMAS[builtin]) };
}
/** 切换认证方式：离开 Bearer 时清掉这次填的密钥和"移除"勾选（spec §10.4 顺手修的第二处）。 */
export function withAuth(d: ConnectionDraft, auth: AuthMode): ConnectionDraft {
  return auth === "bearer" ? { ...d, auth } : { ...d, auth, secret: "", clearSecret: false };
}
/**
 * 已保存的密钥在这次保存之后还在不在（服务端的归属规则，server/api.ts:527-535，m3-facts §3.2）：
 * OAuth 的 secret 列里放的是授权凭证，不是 Bearer Token——从 OAuth 切走、或者切到 OAuth，保存时服务端都会清掉它。
 * 表单据此决定"留空保持不变""移除已保存的密钥"要不要出现，并在认证方式下面提醒一句。
 */
export function savedSecretAfterSave(
  kind: ConnKind,
  saved: Pick<Resource, "data" | "hasSecret"> | null,
  auth: AuthMode,
): { keepsSecret: boolean; note: string | null } {
  const had = !!saved?.hasSecret;
  if (kind !== "mcp" || !saved) return { keepsSecret: had, note: null };
  const was = saved.data?.auth;
  if (was === "oauth" && auth !== "oauth")
    return {
      keepsSecret: false,
      note: auth === "bearer" ? "从 OAuth 切换过来：原来的授权凭证会在保存时清除，请填写新的 Token。" : "从 OAuth 切换过来：原来的授权凭证会在保存时清除。",
    };
  if (was !== "oauth" && auth === "oauth") return { keepsSecret: false, note: had ? "切到 OAuth 后，已保存的 Bearer Token 会在保存时清除。" : null };
  return { keepsSecret: had, note: null };
}
/** 勾选"移除已保存的密钥"时清掉这次填的新值：两者不能同时生效。 */
export function withClearSecret(d: ConnectionDraft, clearSecret: boolean): ConnectionDraft {
  return { ...d, clearSecret, secret: clearSecret ? "" : d.secret };
}
export function toggleTool(d: ConnectionDraft, name: string): ConnectionDraft {
  return { ...d, enabledTools: d.enabledTools.includes(name) ? d.enabledTools.filter((n) => n !== name) : [...d.enabledTools, name] };
}

const SENSITIVE = /authorization|token|secret|api.?key|password/i;
const RESERVED = ["host", "cookie", "connection", "content-length", "transfer-encoding"];
const NOT_JSON = "不是有效的 JSON：检查引号、逗号和括号是否成对";
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 额外请求头：空白视为 {}；规则与服务端 safeHeaders、敏感字段拦截一致，提前在表单里说清楚。 */
export function parseHeaders(text: string): { value: Record<string, string> } | { error: string } {
  if (!text.trim()) return { value: {} };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: NOT_JSON };
  }
  if (!isPlainObject(v)) return { error: '请求头要写成 JSON 对象，例如 {"X-Team": "growth"}' };
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-zA-Z0-9-]+$/.test(k)) return { error: `请求头名「${k}」只能包含字母、数字和连字符` };
    if (RESERVED.includes(k.toLowerCase())) return { error: `「${k}」由系统设置，不能自定义` };
    if (SENSITIVE.test(k)) return { error: `「${k}」像是认证信息，请填到上面的密钥栏，不要放进请求头` };
    if (typeof val !== "string") return { error: `请求头「${k}」的值要用引号写成字符串` };
    if (/[\r\n]/.test(val)) return { error: `请求头「${k}」的值不能换行` };
  }
  return { value: v as Record<string, string> };
}

/** 参数定义：必须是 JSON 对象，根类型为 object（服务端 validateResource 的规则）。 */
export function parseSchema(text: string): { value: Record<string, unknown> } | { error: string } {
  if (!text.trim()) return { error: "请填写参数定义" };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { error: NOT_JSON };
  }
  if (!isPlainObject(v)) return { error: "参数定义要写成 JSON 对象" };
  if (v.type !== "object") return { error: '参数定义的根类型必须是 object（"type": "object"）' };
  return { value: v };
}

const needsUrl = (kind: ConnKind, d: ConnectionDraft) => kind === "mcp" || d.type === "http";

export function validateConnection(kind: ConnKind, d: ConnectionDraft): ConnErrors {
  const e: ConnErrors = {};
  if (!d.name.trim()) e.name = "请输入名称";
  else if (d.name.trim().length > 80) e.name = "名称最多 80 个字";
  if (kind === "tool" && !d.description.trim()) e.description = "请描述用途：Agent 靠它判断什么时候调用这个工具";
  else if (d.description.length > 1000) e.description = "描述最多 1000 个字";
  if (needsUrl(kind, d)) {
    const url = d.url.trim();
    if (!url) e.url = "请输入 URL";
    else if (!/^https?:\/\//i.test(url)) e.url = "URL 要以 http:// 或 https:// 开头";
    else if (url.length > 2048) e.url = "URL 最多 2048 个字符";
  }
  if (needsUrl(kind, d)) {
    const h = parseHeaders(d.headersText);
    if ("error" in h) e.headersText = h.error;
  }
  if (kind === "tool") {
    const s = parseSchema(d.schemaText);
    if ("error" in s) e.schemaText = s.error;
  }
  return e;
}

/** 表单有没有改动：新建时和默认值比，编辑时和打开时比。 */
export const isDraftDirty = (a: ConnectionDraft, b: ConnectionDraft) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * 保存请求体。只在 validateConnection 没有错误时调用。
 * 密钥（spec §17 第 9 条）：留空表示保持不变；勾了"移除已保存的密钥"发空串；OAuth 的凭证归授权流程所有，不发；
 * 无认证时这次填的密钥不发（withAuth 已经清掉，这里再兜一次），已保存的密钥原样保留（裁定 M3-11）。
 */
export function toConnectionPayload(kind: ConnKind, d: ConnectionDraft, original: Resource | null) {
  const headers = needsUrl(kind, d) ? (parseHeaders(d.headersText) as { value: Record<string, string> }).value : {};
  const data =
    kind === "tool"
      ? {
          description: d.description.trim(),
          type: d.type,
          ...(d.type === "builtin" ? { builtin: d.builtin } : {}),
          url: d.type === "builtin" ? "" : d.url.trim(),
          method: d.method,
          schema: (parseSchema(d.schemaText) as { value: Record<string, unknown> }).value,
          headers,
          approval: d.approval,
          enabled: d.enabled,
        }
      : {
          url: d.url.trim(),
          auth: d.auth,
          transport: d.transport,
          description: d.description.trim(),
          headers,
          approval: d.approval,
          enabledTools: d.enabledTools,
          ...(original?.data?.lastChecked ? { lastChecked: original.data.lastChecked } : {}),
        };
  const secretAllowed = kind === "tool" || d.auth === "bearer";
  const secret = !secretAllowed ? undefined : d.clearSecret ? "" : d.secret.trim() ? d.secret.trim() : undefined;
  return { kind, name: d.name.trim(), data, ...(secret !== undefined ? { secret } : {}) };
}
```

- [ ] **Step 6：新建 `src/features/connections/ConnectionFields.tsx`**

```tsx
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Pick } from "@/components/Field";
import { FormRow, SwitchRow } from "@/components/FormRow";
import { readOnlyGuard } from "@/components/readOnly";
import {
  BUILTIN_LABEL,
  METHODS,
  withAuth,
  withBuiltin,
  withClearSecret,
  withType,
  type AuthMode,
  type BuiltinId,
  type ConnErrors,
  type ConnectionDraft,
} from "./form";
import type { ConnKind, McpAuthState } from "./model";

const AUTH_HELP: Record<AuthMode, string> = {
  bearer: "把令牌填在下方密钥栏，每次请求作为 Bearer 发送。",
  oauth: "保存后在列表里点「授权」完成 OAuth，凭证会加密存储并自动续期。",
  none: "不发送任何认证信息。",
};
const OAUTH_NOTE: Record<Exclude<McpAuthState, "none">, string> = {
  pending: "保存后回到列表点「授权」，在浏览器里完成一次授权即可，不需要手填令牌；授权完成后再做连接测试。",
  unconfirmed: "已经发起过授权，但还没有用它连上过服务。保存后在列表里点「连接测试」确认；授权没有完成的话，点「重新授权」。",
  authorized: "已完成 OAuth 授权，凭证由服务端加密保管并自动续期。需要换账号时，在列表里重新点「授权」。",
};
const code = "font-mono text-caption";

/**
 * 工具 / MCP 表单的字段（spec §10.4，字段与文案沿用旧 ConnectionForm）。只负责显示和改 draft，不发请求。
 * 查看者：输入框 readOnly、开关和下拉用 readOnlyGuard，外观不变（spec §14.1 规则 3）。
 */
export function ConnectionFields({
  kind,
  draft: d,
  errors,
  onChange,
  readOnly,
  hasSecret,
  authState,
  authSwitchNote = null,
}: {
  kind: ConnKind;
  draft: ConnectionDraft;
  errors: ConnErrors;
  onChange: (next: ConnectionDraft) => void;
  readOnly: boolean;
  /** 保存后仍会沿用的已存密钥（由 form.ts 的 savedSecretAfterSave 按服务端规则算出，不是简单的 resource.hasSecret） */
  hasSecret: boolean;
  authState: McpAuthState;
  /** 切换认证方式会让服务端清掉已存凭证时的提醒 */
  authSwitchNote?: string | null;
}) {
  const set = <K extends keyof ConnectionDraft>(key: K, value: ConnectionDraft[K]) => onChange({ ...d, [key]: value });
  const guard = readOnlyGuard(readOnly);
  const showUrlBlock = kind === "mcp" || d.type === "http";
  const secretBlock = kind === "tool" ? d.type === "http" : d.auth === "bearer";
  const id = (f: string) => `${kind}-${f}`;
  return (
    <div className="flex flex-col gap-4">
      <FormRow id={id("name")} label="名称" error={errors.name} counter={`${d.name.length} / 80`}>
        {(a) => (
          <Input {...a} value={d.name} readOnly={readOnly} onChange={(e) => set("name", e.target.value)} placeholder={kind === "tool" ? "例如：查询广告指标" : "例如：营销数据 MCP"} />
        )}
      </FormRow>
      <FormRow id={id("description")} label="描述" help={kind === "mcp" ? "可以不填。" : undefined} error={errors.description}>
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={d.description}
            readOnly={readOnly}
            onChange={(e) => set("description", e.target.value)}
            placeholder="描述用途，以及 Agent 应在什么情况下使用它"
          />
        )}
      </FormRow>

      {kind === "mcp" ? (
        <div className="grid grid-cols-2 gap-3">
          <FormRow id={id("transport")} label="连接方式">
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label="连接方式"
                value={d.transport}
                onChange={(v) => set("transport", v as ConnectionDraft["transport"])}
                options={[
                  { value: "streamable-http", label: "Streamable HTTP（推荐）" },
                  { value: "sse", label: "SSE（兼容旧版服务）" },
                ]}
              />
            )}
          </FormRow>
          <FormRow id={id("auth")} label="认证方式">
            {(a) => (
              <Pick
                {...a}
                {...guard}
                label="认证方式"
                value={d.auth}
                onChange={(v) => onChange(withAuth(d, v as AuthMode))}
                options={[
                  { value: "bearer", label: "Bearer Token" },
                  { value: "oauth", label: "OAuth 2.1（自动续期）" },
                  { value: "none", label: "无认证" },
                ]}
              />
            )}
          </FormRow>
          <p className="col-span-2 m-0 -mt-2 text-caption text-ink-3">{AUTH_HELP[d.auth]}</p>
          {authSwitchNote && !readOnly && <p className="col-span-2 m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{authSwitchNote}</p>}
        </div>
      ) : (
        <FormRow id={id("type")} label="工具类型">
          {(a) => (
            <Pick
              {...a}
              {...guard}
              label="工具类型"
              value={d.type}
              onChange={(v) => onChange(withType(d, v as ConnectionDraft["type"]))}
              options={[
                { value: "http", label: "HTTP API 工具" },
                { value: "builtin", label: "内置工具" },
              ]}
            />
          )}
        </FormRow>
      )}

      {kind === "tool" && d.type === "builtin" && (
        <FormRow id={id("builtin")} label="内置能力">
          {(a) => (
            <Pick
              {...a}
              {...guard}
              label="内置能力"
              value={d.builtin}
              onChange={(v) => onChange(withBuiltin(d, v as BuiltinId))}
              options={(Object.keys(BUILTIN_LABEL) as BuiltinId[]).map((v) => ({ value: v, label: BUILTIN_LABEL[v] }))}
            />
          )}
        </FormRow>
      )}

      {showUrlBlock && (
        <>
          <FormRow
            id={id("url")}
            label={kind === "mcp" ? "服务 URL" : "API URL"}
            help={kind === "mcp" ? "填写完整 MCP 端点地址，例如 https://example.com/mcp" : "GET 会把参数转为查询字符串，其余方法发送 JSON 正文。"}
            error={errors.url}
          >
            {(a) => <Input {...a} type="url" className="font-mono" value={d.url} readOnly={readOnly} onChange={(e) => set("url", e.target.value)} placeholder="https://api.example.com/..." />}
          </FormRow>
          {kind === "tool" && (
            <FormRow id={id("method")} label="请求方法">
              {(a) => (
                <Pick {...a} {...guard} label="请求方法" value={d.method} onChange={(v) => set("method", v as ConnectionDraft["method"])} options={METHODS.map((m) => ({ value: m, label: m }))} />
              )}
            </FormRow>
          )}
          {kind === "mcp" && d.auth === "oauth" && authState !== "none" && (
            <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">{OAUTH_NOTE[authState]}</p>
          )}
          {secretBlock && !readOnly && (
            <FormRow
              id={id("secret")}
              label="Bearer Token（可选）"
              help={hasSecret ? "已保存密钥，留空保持不变。" : "密钥在服务端加密保存，不会进入模型上下文。"}
            >
              {(a) => (
                <Input
                  {...a}
                  type="password"
                  autoComplete="new-password"
                  value={d.secret}
                  disabled={d.clearSecret}
                  onChange={(e) => set("secret", e.target.value)}
                  placeholder={hasSecret ? "已保存 · 输入新值以替换" : "输入认证 Token"}
                />
              )}
            </FormRow>
          )}
          {secretBlock && !readOnly && hasSecret && (
            <label className="-mt-2 flex items-center gap-2 text-ui text-ink-2">
              <Checkbox checked={d.clearSecret} onCheckedChange={(v) => onChange(withClearSecret(d, !!v))} />
              移除已保存的密钥
            </label>
          )}
          {secretBlock && readOnly && <p className="m-0 text-caption text-ink-3">{hasSecret ? "密钥已加密保存。" : "没有保存密钥。"}</p>}
          <FormRow id={id("headers")} label="额外请求头（JSON）" help="这里只填写非敏感请求头。认证密钥使用上方独立字段。" error={errors.headersText}>
            {(a) => <Textarea {...a} rows={3} spellCheck={false} className={code} value={d.headersText} readOnly={readOnly} onChange={(e) => set("headersText", e.target.value)} />}
          </FormRow>
        </>
      )}

      {kind === "tool" && (
        <FormRow id={id("schema")} label="参数定义（JSON Schema）" help="根类型必须为 object。模型会根据此定义生成工具参数。" error={errors.schemaText}>
          {(a) => <Textarea {...a} rows={8} spellCheck={false} className={code} value={d.schemaText} readOnly={readOnly} onChange={(e) => set("schemaText", e.target.value)} />}
        </FormRow>
      )}

      <SwitchRow title="调用前确认" description="在会话中展示工具名称与实际参数，确认后执行。">
        <Switch {...guard} aria-label="调用前确认" checked={d.approval} onCheckedChange={(v) => set("approval", v)} />
      </SwitchRow>
      {kind === "tool" && (
        <SwitchRow title="启用工具" description="停用后，已绑定的 Agent 也不能继续调用。">
          <Switch {...guard} aria-label="启用工具" checked={d.enabled} onCheckedChange={(v) => set("enabled", v)} />
        </SwitchRow>
      )}
    </div>
  );
}
```

- [ ] **Step 7：运行测试，确认通过**

Run: `node --import tsx --test tests/connections-tools.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 8：新建 `src/features/connections/HistoryPanel.tsx`**

```tsx
import { useCallback, useEffect, useState } from "react";
import { api, post } from "@/api";
import type { Resource } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTime } from "@/lib/format";
import { changedFieldLabels, type ConnKind } from "./model";

export type ResourceVersion = { id: string; version: number; name: string; data: any; createdAt: number; createdBy: string };

/**
 * 抽屉的「历史」页（spec §10.3，行为与旧"修改历史"弹窗一致）：GET /resources/:id/versions，最多 20 个；
 * 一个版本是那次保存之前的配置，时间是它被替换掉的时间，所以写"存档于"（m2-facts §2.1）。
 * 回滚只给所有者（服务端 requireOwner），回滚本身也生成一个新版本，不恢复密钥（基线 §4）。
 */
export function HistoryPanel({
  kind,
  resource,
  canRollback,
  blockedReason,
  onRolledBack,
}: {
  kind: ConnKind;
  resource: Resource;
  canRollback: boolean;
  blockedReason: string | null;
  onRolledBack: (updated: Resource) => Promise<void>;
}) {
  const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; versions: ResourceVersion[] }>({ status: "loading" });
  const [target, setTarget] = useState<ResourceVersion | null>(null);
  const [shown, setShown] = useState<ResourceVersion | null>(null);

  const load = useCallback(() => {
    setState({ status: "loading" });
    api<ResourceVersion[]>(`/resources/${resource.id}/versions`)
      .then((versions) => setState({ status: "ready", versions }))
      .catch((e) => setState({ status: "error", message: (e as Error).message }));
  }, [resource.id]);
  useEffect(load, [load, resource.updatedAt]);

  const note =
    kind === "mcp"
      ? "最多保留 20 个版本；每次保存、连接测试、保存工具选择都会占用一个。回滚不会恢复密钥。"
      : "最多保留 20 个版本；每次保存都会占用一个。回滚不会恢复密钥。";

  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-caption text-ink-3">{note}</p>
      {canRollback && blockedReason && <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{blockedReason}</p>}
      {state.status === "loading" && (
        <div className="flex flex-col gap-2" aria-label="正在加载历史版本">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      )}
      {state.status === "error" && (
        <div role="alert" className="flex items-center gap-2 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
          <span className="min-w-0 flex-1">历史版本加载失败：{state.message}</span>
          <Button size="sm" variant="secondary" onClick={load}>
            重试
          </Button>
        </div>
      )}
      {state.status === "ready" && state.versions.length === 0 && (
        <EmptyState compact title="还没有历史版本" description="这个资源自创建后还没有被修改过。保存一次改动后，这里会出现可以回滚的历史版本。" />
      )}
      {state.status === "ready" && state.versions.length > 0 && (
        <ul className="m-0 list-none overflow-hidden rounded-lg border border-border-soft p-0">
          {state.versions.map((v) => {
            const changed = changedFieldLabels(kind, v, resource);
            return (
              <li key={v.id} className="flex items-center gap-3 border-b border-divider px-3 py-2.5 last:border-0">
                <div className="min-w-0 flex-1">
                  <p className="m-0 text-ui text-ink">
                    <span className="font-mono">v{v.version}</span>
                    <span className="text-ink-3"> · 存档于 {formatTime(v.createdAt)}</span>
                  </p>
                  <p className="m-0 truncate text-caption text-ink-3">{changed.length ? `与当前相比：${changed.join("、")}` : "与当前配置相同"}</p>
                </div>
                {canRollback && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!!blockedReason}
                    onClick={() => {
                      setShown(v);
                      setTarget(v);
                    }}
                  >
                    回滚到这个版本
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!target}
        onClose={() => setTarget(null)}
        tone="primary"
        title={`回滚到 v${shown?.version ?? ""}？`}
        description={`当前配置会先存成一个新版本，再换成 v${shown?.version ?? ""} 的内容。密钥不会回滚。`}
        confirmLabel="回滚"
        errorPrefix="回滚失败："
        successMessage={`已回滚到 v${shown?.version ?? ""}`}
        onConfirm={async () => {
          const updated = await post<Resource>(`/resources/${resource.id}/rollback`, { version: target!.version });
          await onRolledBack(updated);
        }}
      />
    </div>
  );
}
```

- [ ] **Step 9：新建 `src/features/connections/ConnectionDrawer.tsx`（只有工具的版本）**

```tsx
import { useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionFields } from "./ConnectionFields";
import { HistoryPanel } from "./HistoryPanel";
import { draftFromResource, isDraftDirty, savedSecretAfterSave, toConnectionPayload, validateConnection, type ConnField } from "./form";
import type { ConnKind } from "./model";

export type DrawerTab = "config" | "history";
const FIELD_ORDER: ConnField[] = ["name", "description", "url", "headersText", "schemaText"];
const FIELD_DOM: Record<ConnField, string> = { name: "name", description: "description", url: "url", headersText: "headers", schemaText: "schema" };
const LIVE: ConnField[] = ["headersText", "schemaText"];

/**
 * 工具的抽屉（spec §10.3）：新建、编辑、查看都在这里。标签页：配置、历史（Task 3 给 MCP 加「工具」页和连接测试）。
 * - 非所有者以只读方式打开（spec §10.5），底部只有「关闭」；
 * - JSON 字段实时校验，其余字段点「保存」后才标红（spec §10.4）；
 * - 有未保存的更改时，关闭、后退、刷新都先确认（裁定 M3-9）。
 */
export function ConnectionDrawer({
  kind,
  resource,
  tab,
  onTab,
  readOnly,
  refresh,
  onClose,
}: {
  kind: ConnKind;
  resource: Resource | null;
  tab: DrawerTab;
  onTab: (tab: DrawerTab) => void;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [base, setBase] = useState(() => draftFromResource(kind, resource));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = !readOnly && isDraftDirty(draft, base);
  const busy = saving;
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateConnection(kind, draft);
  const errors = Object.fromEntries(FIELD_ORDER.filter((f) => all[f] && (tried || LIVE.includes(f))).map((f) => [f, all[f]]));
  const formId = `${kind}-form`;
  // 已存密钥会不会被沿用按服务端规则算（OAuth 与其他方式之间切换时会被清掉）
  const carry = savedSecretAfterSave(kind, resource, draft.auth);

  const save = async (): Promise<Resource | null> => {
    setTried(true);
    const first = FIELD_ORDER.find((f) => all[f]);
    if (first) {
      onTab("config");
      requestAnimationFrame(() => document.getElementById(`${kind}-${FIELD_DOM[first]}`)?.focus());
      return null;
    }
    setSaving(true);
    try {
      const body = toConnectionPayload(kind, draft, resource);
      const saved = resource ? await put<Resource>(`/resources/${resource.id}`, body) : await post<Resource>("/resources", body);
      await refresh().catch(() => {});
      toast.success("连接已保存");
      return saved;
    } catch (e) {
      toast.error(`保存连接失败：${(e as Error).message}`);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const onSave = async () => {
    if (await save()) onClose();
  };

  const title = resource?.name ?? (kind === "tool" ? "添加工具" : "添加 MCP 服务");
  const footer = (
    <div className="flex w-full items-center gap-2">
      <span className="ml-auto" />
      {readOnly ? (
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      ) : (
        <>
          {resource && !dirty && <span className="text-caption text-ink-4">没有需要保存的更改</span>}
          <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
            取消
          </Button>
          {/* 不用 type="submit" form=…：「工具」「历史」页上配置表单已经卸载（Radix Tabs 只渲染当前页），按钮会失效 */}
          <Button disabled={busy || (!!resource && !dirty)} onClick={() => void onSave()}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存
          </Button>
        </>
      )}
    </div>
  );

  return (
    <>
      <Drawer
        open
        onClose={readOnly ? onClose : guard.requestClose}
        busy={busy}
        eyebrow={kind === "tool" ? "工具" : "MCP 服务"}
        title={title}
        description={readOnly ? "只有工作空间所有者可以修改连接。" : undefined}
        footer={footer}
      >
        <Tabs value={tab} onValueChange={(v) => onTab(v as DrawerTab)}>
          <TabsList aria-label="抽屉内容" className="-mx-5 mb-4 px-3">
            <TabsTrigger value="config">配置</TabsTrigger>
            {resource && <TabsTrigger value="history">历史</TabsTrigger>}
          </TabsList>
          <TabsContent value="config">
            <form
              id={formId}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void onSave();
              }}
            >
              <ConnectionFields
                kind={kind}
                draft={draft}
                errors={errors}
                onChange={setDraft}
                readOnly={readOnly}
                hasSecret={carry.keepsSecret}
                authState="none"
                authSwitchNote={carry.note}
              />
            </form>
          </TabsContent>
          {resource && (
            <TabsContent value="history">
              <HistoryPanel
                kind={kind}
                resource={resource}
                canRollback={!readOnly}
                blockedReason={dirty ? "有未保存的更改：先保存或放弃，再回滚。" : null}
                onRolledBack={async (updated) => {
                  await refresh().catch(() => {});
                  const next = draftFromResource(kind, updated);
                  setBase(next);
                  setDraft(next);
                }}
              />
            </TabsContent>
          )}
        </Tabs>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

- [ ] **Step 10：新建 `src/features/connections/ConnectionsTab.tsx`、`ConnectionsPage.tsx`（只有工具的版本）**

```tsx
import { useEffect, useRef, useState } from "react";
import { Plug, Plus, Wrench } from "lucide-react";
import { del } from "@/api";
import type { Bootstrap, Resource } from "../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ConnectionDrawer, type DrawerTab } from "./ConnectionDrawer";
import { ResourceRow } from "@/components/ResourceRow";
import {
  actionLabel,
  connectionDescription,
  connectionPills,
  filterConnections,
  menuConnectionActions,
  primaryConnectionAction,
  type ConnKind,
  type ConnectionAction,
} from "./model";

/** "添加工具" / "添加 MCP 服务"：中文与英文之间留空格（旧页面的"添加MCP 服务"少一个，M0 报告遗留）。 */
const noun = (prefix: string, kind: ConnKind) => (kind === "mcp" ? `${prefix} MCP 服务` : `${prefix}工具`);

/**
 * 连接与能力页的「工具」Tab（spec §10.1–§10.5）。只有所有者能改；其他人看到页顶说明和只读抽屉。
 * 写成按 kind 参数化，Task 3 接上 MCP 的连接测试与授权后同一个组件也用于「MCP」Tab。
 */
export function ConnectionsTab({ kind, data, refresh }: { kind: ConnKind; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const owner = isOwner(role);
  const [query, setQuery] = useState("");
  // key 用打开次数（Task 3 的 onShow 靠它就地换成新建的这一条，不重新挂载）
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null; tab: DrawerTab } | null>(null);
  const openDrawer = (id: string | null, tab: DrawerTab) => setDrawer({ key: ++opened.current, id, tab });
  const [deleting, setDeleting] = useState<Resource | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题和正文要继续显示刚才那一项
  const shown = useRef<Resource | null>(null);
  const all = data.resources.filter((r) => r.kind === kind);
  const list = filterConnections(all, query);
  const drawerResource = drawer?.id ? (data.resources.find((r) => r.id === drawer.id) ?? null) : null;

  // 抽屉开着时这一项被删掉了（别的标签页、别的成员）：关掉抽屉
  useEffect(() => {
    if (drawer?.id && !drawerResource) setDrawer(null);
  }, [drawer?.id, drawerResource]);

  const run = (a: ConnectionAction, r: Resource) => {
    if (a === "history") openDrawer(r.id, "history");
    else if (a === "delete") {
      shown.current = r;
      setDeleting(r);
    } else openDrawer(r.id, "config");
  };

  const target = deleting ?? shown.current;
  const add = owner ? (
    <Button onClick={() => openDrawer(null, "config")}>
      <Plus />
      {noun("添加", kind)}
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={noun("搜索", kind)} className="w-60" />
        <span className="ml-auto" />
        {add}
      </div>
      {!owner && <PermissionNote className="mx-8 mb-3">只有工作空间所有者可以修改连接。你可以查看配置、可用工具和历史版本。</PermissionNote>}
      {kind === "mcp" && (
        <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">支持远程 Streamable HTTP 与 SSE。连接后先选择允许使用的工具，再将服务绑定到 Agent。本地 stdio 服务需要先提供 HTTP 桥接。</p>
      )}
      {all.length === 0 ? (
        <EmptyState
          icon={kind === "tool" ? Wrench : Plug}
          title={kind === "tool" ? "还没有集成工具" : "还没有 MCP 连接"}
          description={
            (kind === "tool"
              ? "添加一个带参数定义的 HTTP 工具，即可让 Agent 调用你的业务接口。"
              : "填写服务地址、连接方式和认证密钥，保存后连接测试即可发现可用工具。") + (owner ? "" : "请联系工作空间所有者添加。")
          }
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={noun(`没有匹配"${query.trim()}"的`, kind)}
          description="换个关键词，或者清空搜索查看全部。"
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              清空搜索
            </Button>
          }
        />
      ) : (
        <ul aria-label={kind === "mcp" ? "MCP 服务" : "工具"} className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((r) => {
            const primary = primaryConnectionAction(r, role);
            return (
              <ResourceRow
                key={r.id}
                icon={kind === "tool" ? <Wrench /> : <Plug />}
                name={r.name}
                description={connectionDescription(r)}
                pills={connectionPills(r)}
                usage={usageText(agentsUsing(r, data.resources).length)}
                primary={{ label: actionLabel(primary, r, role), onClick: () => run(primary, r), strong: primary === "authorize" }}
                menu={menuConnectionActions(r, role).map((a) => ({ key: a, label: actionLabel(a, r, role), onSelect: () => run(a, r), destructive: a === "delete" }))}
                menuLabel={`更多操作 · ${r.name}`}
              />
            );
          })}
        </ul>
      )}
      {drawer && (
        <ConnectionDrawer
          key={drawer.key}
          kind={kind}
          resource={drawerResource}
          tab={drawer.tab}
          onTab={(tab) => setDrawer((d) => (d ? { ...d, tab } : d))}
          readOnly={!owner}
          refresh={refresh}
          onClose={() => setDrawer(null)}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`${noun("删除", kind)}『${target?.name ?? ""}』？`}
        description="连接配置和已保存的密钥会一起删除，无法撤销。"
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix="删除连接失败："
        successMessage="连接已删除"
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/resources/${id}`);
          if (drawer?.id === id) setDrawer(null);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
```

```tsx
import type { Bootstrap } from "../../../shared/types";
import { CONNECTION_TABS, type ConnectionTab } from "@/app/routes";
import { go } from "@/app/useRoute";
import { PageHeader } from "@/components/PageHeader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionsTab } from "./ConnectionsTab";
import { TAB_LABEL, tabCounts } from "./model";

/** 连接与能力 #/connections/:tab（spec §10.1）：衬线页头、四个带总数的 Tab；切换 Tab 就是切换路由。 */
export function ConnectionsPage({ tab, data, refresh }: { tab: ConnectionTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const counts = tabCounts(data.resources);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title="连接与能力" description="Agent 能调用的外部能力。绑定到 Agent 后才会生效。" className="pb-2" />
      <Tabs value={tab} onValueChange={(v) => go({ name: "connections", tab: v as ConnectionTab })}>
        <TabsList aria-label="连接类型" className="px-6">
          {CONNECTION_TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {TAB_LABEL[t]}
              <span className="text-micro tabular-nums text-ink-4">{counts[t]}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        {/* 这一期只接上了「工具」；其余三个 Tab 由 RouteView 暂时交给旧页面，Task 3–5 逐个换掉 */}
        <TabsContent value={tab}>{tab === "tools" && <ConnectionsTab kind="tool" data={data} refresh={refresh} />}</TabsContent>
      </Tabs>
    </div>
  );
}
```

- [ ] **Step 11：`src/app/RouteView.tsx` 的「工具」Tab 换新页面**

以 M2 完成后的 RouteView 为起点（`agents` / `agent` 两个路由已是 M2 的新页面，没有 `start`）。只改两处，锚点都恰好出现一次：

1. 把

```tsx
import { ConversationPage } from "@/features/conversation/ConversationPage";
```

   改为

```tsx
import { ConnectionsPage } from "@/features/connections/ConnectionsPage";
import { ConversationPage } from "@/features/conversation/ConversationPage";
```

2. 把

```tsx
      return legacy(<Connections key={route.tab + ws} {...common} kind={route.tab === "tools" ? "tool" : "mcp"} />);
```

   改为

```tsx
      if (route.tab === "mcp") return legacy(<Connections key={route.tab + ws} {...common} kind="mcp" />);
      return <ConnectionsPage key={ws} tab={route.tab} data={data} refresh={refresh} />;
```

- [ ] **Step 12：提示抬高到抽屉底栏之上（裁定 M3-17）**

`src/components/ui/sonner.tsx` 里，把

```tsx
      position="bottom-right"
      visibleToasts={3}
```

改为

```tsx
      position="bottom-right"
      // 抬高到抽屉底栏（约 57px）之上，免得提示盖住抽屉右下角的「取消」「保存」（裁定 M3-17）
      offset={{ bottom: 72, right: 24 }}
      visibleToasts={3}
```

- [ ] **Step 13：删除 `scripts/ui-audit-legacy.mjs`（裁定 M3-1）**

Run: `grep -rn "audit:legacy\|ui-audit-legacy" --exclude-dir=node_modules --exclude-dir=docs --exclude-dir=.superpowers .`
Expected：只有 `package.json` 的 `"audit:legacy"` 一行、`tests/ui-primitives.test.ts` 的一行注释，以及脚本自己。

```bash
git rm -q scripts/ui-audit-legacy.mjs
```

`package.json` 的 `scripts` 里，把

```json
    "walkthrough": "node scripts/ui-walkthrough.mjs",
    "audit:legacy": "node scripts/ui-audit-legacy.mjs"
```

改为

```json
    "walkthrough": "node scripts/ui-walkthrough.mjs"
```

`tests/ui-primitives.test.ts` 里，把

```ts
// 改由 scripts/ui-audit-legacy.mjs 在真实浏览器里断言 aria-label 为「关闭」。
```

改为

```ts
// 改由 scripts/ui-walkthrough.mjs 在真实浏览器里断言 aria-label 为「关闭」（M3 删掉了 ui-audit-legacy.mjs）。
```

Run: `grep -rn "audit:legacy\|ui-audit-legacy" --exclude-dir=node_modules --exclude-dir=docs --exclude-dir=.superpowers . | grep -v "M3 删掉了"`
Expected：没有输出。

- [ ] **Step 14：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过；走查的"连接-工具"截图是新页面。

- [ ] **Step 15：浏览器实跑**

第一次使用：按"浏览器实跑约定"把 `harness.mjs`、`mock-mcp.mjs` 存到 `/tmp/m3-browser/`。然后存 `/tmp/m3-browser/t2.mjs`（端口 3452）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp("t2", 3452, async ({ page, api, shot, check, allow, becomeRole, bootstrap, open, drawer, confirm, gone, note }) => {
  await open("#/connections/tools");
  await page.getByRole("heading", { name: "连接与能力", exact: true }).waitFor();
  const tab = page.getByRole("tab", { name: /^工具/ });
  check((await tab.getAttribute("aria-selected")) === "true", "「工具」Tab 选中");
  check(/2$/.test((await tab.innerText()).trim()), "Tab 上是未过滤的总数 2");
  const rows = page.getByRole("list", { name: "工具", exact: true }).getByRole("listitem");
  check((await rows.count()) === 2, "列出种子里的两个工具");
  await shot("工具列表");

  // 搜索（spec §10.1 新增）
  await page.getByPlaceholder("搜索工具").fill("计算");
  check((await rows.count()) === 1 && (await rows.first().innerText()).includes("指标计算器"), "搜索只剩「指标计算器」");
  await page.getByPlaceholder("搜索工具").fill("不存在");
  await page.locator('[data-slot="empty"]').getByRole("button", { name: "清空搜索", exact: true }).click();
  check((await rows.count()) === 2, "清空搜索后回到两个");

  // 新建：JSON 实时校验、必填校验、保存
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  await drawer().getByRole("heading", { name: "添加工具" }).waitFor();
  const headers = drawer().getByLabel("额外请求头（JSON）");
  await headers.fill("{bad");
  await drawer().getByText("不是有效的 JSON：检查引号、逗号和括号是否成对").waitFor();
  check((await headers.getAttribute("aria-invalid")) === "true", "请求头 JSON 写错时 aria-invalid");
  await headers.fill('{"X-Api-Key": "1"}');
  await drawer().getByText("「X-Api-Key」像是认证信息，请填到上面的密钥栏，不要放进请求头").waitFor();
  await headers.fill('{"X-Team": "growth"}');
  await shot("新建工具-校验");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await drawer().getByText("请输入名称").waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "tool-name");
  check(true, "保存时聚焦到第一个出错的字段（名称）");
  await drawer().getByLabel("名称", { exact: true }).fill("走查 HTTP 工具");
  await drawer().getByLabel("描述", { exact: true }).fill("按渠道查询投放数据");
  await drawer().getByLabel("API URL").fill("https://93.184.215.14/query");
  await drawer().getByLabel("Bearer Token（可选）").fill("tok-1");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("连接已保存").first().waitFor();
  await gone("drawer");
  const created = (await bootstrap()).resources.find((r) => r.name === "走查 HTTP 工具");
  check(created?.hasSecret === true && created.data.headers["X-Team"] === "growth" && created.data.method === "POST", "保存的工具带密钥、请求头与默认方法");

  // 编辑：改了再关要确认；浏览器后退同样被拦（裁定 M3-9）
  const row = rows.filter({ hasText: "走查 HTTP 工具" });
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await drawer().getByLabel("描述", { exact: true }).fill("改过的描述");
  await page.keyboard.press("Escape");
  await confirm().getByText("放弃未保存的更改？").waitFor();
  await shot("关闭前确认");
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  check((await drawer().getByLabel("描述", { exact: true }).inputValue()) === "改过的描述", "取消后抽屉还在，改动还在");
  await page.evaluate(() => history.back());
  await confirm().getByText("放弃未保存的更改？").waitFor();
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  check(page.url().endsWith("#/connections/tools"), "后退被拦下，地址没变");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("连接已保存").first().waitFor();
  await gone("drawer");

  // 历史与回滚：v1 是改之前的配置；回滚不恢复密钥
  await row.getByRole("button", { name: "更多操作 · 走查 HTTP 工具" }).click();
  await page.getByRole("menuitem", { name: "历史", exact: true }).click();
  await drawer().getByText("与当前相比：描述").waitFor();
  await drawer().getByText("回滚不会恢复密钥").waitFor();
  await shot("历史");
  await drawer().getByRole("button", { name: "回滚到这个版本", exact: true }).click();
  await confirm().getByRole("button", { name: "回滚", exact: true }).click();
  await page.getByText("已回滚到 v1").waitFor();
  await gone("confirm");
  const rolled = (await bootstrap()).resources.find((r) => r.id === created.id);
  check(rolled.data.description === "按渠道查询投放数据" && rolled.hasSecret === true, "回滚后描述回到 v1，密钥还在");
  await page.keyboard.press("Escape");
  await gone("drawer");

  // 删除被 Agent 使用的工具：确认框写明是谁在用，确认按钮禁用（Review Focus 2）
  await rows.filter({ hasText: "示例营销指标" }).getByRole("button", { name: "更多操作 · 示例营销指标" }).click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await confirm().getByText("「落地页诊断助手」还在使用它").waitFor();
  check(await confirm().getByRole("button", { name: "确认删除", exact: true }).isDisabled(), "被使用时「确认删除」禁用");
  await shot("删除被使用的工具");
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");

  // bootstrap 过期：页面以为没人用，服务端 409——失败提示出现、确认框不关
  const agent = (await bootstrap()).resources.find((r) => r.kind === "agent");
  await api("PUT", `/resources/${agent.id}`, { kind: "agent", name: agent.name, data: { ...agent.data, toolIds: [...agent.data.toolIds, created.id] } });
  allow.http = true;
  await row.getByRole("button", { name: "更多操作 · 走查 HTTP 工具" }).click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await confirm().getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("删除连接失败：请先在 落地页诊断助手 中解除绑定").waitFor();
  check(await confirm().isVisible(), "409 后确认框保持打开");
  allow.http = false;
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  await api("PUT", `/resources/${agent.id}`, { kind: "agent", name: agent.name, data: agent.data });
  await open("#/connections/tools");
  await rows.filter({ hasText: "走查 HTTP 工具" }).getByRole("button", { name: "更多操作 · 走查 HTTP 工具" }).click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await confirm().getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("连接已删除").waitFor();
  await gone("confirm");
  check((await rows.count()) === 2, "删除成功，回到两个工具");

  // 编辑者与查看者：页顶说明、没有写入口、抽屉只读（spec §10.5，Review Focus 4）
  for (const role of ["editor", "viewer"]) {
    await becomeRole(role);
    await open("#/connections/tools");
    await note("只有工作空间所有者可以修改连接").waitFor();
    check((await page.getByRole("button", { name: "添加工具", exact: true }).count()) === 0, `${role} 看不到「添加工具」`);
    await rows.filter({ hasText: "示例营销指标" }).getByRole("button", { name: "查看", exact: true }).click();
    const name = drawer().getByLabel("名称", { exact: true });
    check((await name.getAttribute("readonly")) !== null && !(await name.isDisabled()), `${role} 打开的抽屉只读、不置灰`);
    check((await drawer().getByRole("button", { name: "保存", exact: true }).count()) === 0, `${role} 的抽屉没有「保存」`);
    const sw = drawer().getByRole("switch", { name: "调用前确认" });
    await sw.scrollIntoViewIfNeeded();
    await sw.dispatchEvent("click");
    await sw.focus();
    await page.keyboard.press(" ");
    check((await sw.getAttribute("aria-checked")) === "false", `${role} 点开关、按空格都不会改值（种子工具 approval=false）`);
    await shot(`${role}-只读抽屉`);
    await drawer().getByRole("button", { name: "关闭", exact: true }).last().click();
    await gone("drawer");
    await becomeRole("owner");
  }
});
```

Run: `node /tmp/m3-browser/t2.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t2/01-工具列表.png` … `07-viewer-只读抽屉.png`。

- [ ] **Step 16：提交**

```bash
FILES="src/components/ResourceRow.tsx src/features/connections/model.ts src/features/connections/form.ts src/features/connections/ConnectionFields.tsx src/features/connections/HistoryPanel.tsx src/features/connections/ConnectionDrawer.tsx src/features/connections/ConnectionsTab.tsx src/features/connections/ConnectionsPage.tsx src/app/RouteView.tsx src/components/ui/sonner.tsx package.json tests/ui-primitives.test.ts tests/connections-tools.test.ts"
git add $FILES
git commit -m "feat(connections): 新连接与能力页骨架与工具 Tab——搜索、右侧抽屉、JSON 实时校验、历史与回滚、被使用时不能删；提示抬高到抽屉底栏之上；删除旧页面审计脚本

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES scripts/ui-audit-legacy.mjs
```

---

### Task 3：「MCP」Tab——连接测试、授权（三态）、抽屉的「工具」页，MCP 状态抽成共享模块，接入 `#/connections/mcp`

**Files:**
- Create: `src/app/mcpStatus.ts`, `src/features/connections/McpToolsPanel.tsx`, `src/features/connections/useConnectionActions.ts`
- Modify（整份替换为最终版本，替换前先做 Step 4 的检查）：`src/features/connections/model.ts`、`ConnectionDrawer.tsx`、`ConnectionsTab.tsx`
- Modify（只改几行）：`src/features/connections/ConnectionsPage.tsx`、`src/app/RouteView.tsx`；M2 的 `src/features/agents/capabilities.ts` 与 `tests/agent-capabilities.test.ts`（改用共享模块，预检 I2）
- Test: `tests/connections-mcp.test.ts`

MCP 的授权状态、连接状态和"N / M 个工具已选"只有一份实现，放在不依赖 `@/api` 的 `src/app/mcpStatus.ts`：连接页（本 Task）和 M2 的 Agent 编辑器"能力"分区都用它（spec §2 成功标准 5）。授权页被关掉的 OAuth 连接，编辑器里从"未验证"变成"待确认"（裁定 M3-2）；工具计数从 M2 的"1/2 个工具已选"统一成"1 / 2 个工具已选"。

**Interfaces:**
- Consumes：Task 2 的全部导出（包括 `savedSecretAfterSave`、`ConnectionFields` 的 `authSwitchNote`、`ConnectionsTab` 的 `openDrawer`）；Task 1 的 `safeExternalUrl`、`readOnlyGuard`；`post`（`src/api.ts:25`）；M2 的 `capabilities.ts`（`mcpState`、`mcpToolsText`、`McpState` 由 `CapabilitySections.tsx:13` 使用）。
- Produces：
  - `src/app/mcpStatus.ts`：`McpAuthState = "none" | "pending" | "unconfirmed" | "authorized"`、`mcpAuthState(r: Pick<Resource, "data" | "hasSecret">): McpAuthState`（`none` 非 OAuth；`pending` 没发起过；`unconfirmed` 有 secret 但还没连上过；`authorized` 连接测试成功过）；`McpConnState = { tone: Tone; label: string; unavailable: boolean }`、`mcpConnState(r)`（待授权 > 连接失败 > 待确认 > 已连接 > 未验证）；`mcpToolsText(r: Pick<Resource, "data">): string`（"N / M 个工具已选"）。
  - `connections/model.ts`：从 `mcpStatus` 转出 `type McpAuthState`（Task 2 的 `ConnectionFields` 从 `./model` 取这个类型，不用改）；新增 `oauthHint(r, startedThisSession: boolean): string | null`；`primaryConnectionAction` / `menuConnectionActions` / `actionLabel` / `connectionPills` / `connectionDescription` 改按三态判断，工具计数用 `mcpToolsText`。
  - `capabilities.ts`：`mcpState`、`mcpToolsText`、`McpState` 改为从 `@/app/mcpStatus` 转出（`mcpConnState as mcpState`、`McpConnState as McpState`），名字不变，`CapabilitySections.tsx` 不用改。
  - `McpToolsPanel({ tools: McpTool[]; enabled: string[]; onToggle(name); readOnly })`，`McpTool = { name: string; description?: string }`。
  - `useConnectionActions(refresh): { busy: Record<id, "discover" | "authorize">; lastError: Record<id, string>; authStarted: Record<id, string>; discover(r): Promise<{ updated } | { error }>; authorize(r): Promise<void> }`。
  - `ConnectionDrawer` 新增 `onShow(id, tab)`（新建的连接一保存成功就调用，父组件只换 id、不重新挂载，预检 C1）、`discover?(r)`；`DrawerTab = "config" | "tools" | "history"`。

- [ ] **Step 1：写失败测试 `tests/connections-mcp.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mcpAuthState, mcpConnState, mcpToolsText } from "../src/app/mcpStatus.ts";
import { actionLabel, connectionDescription, connectionPills, menuConnectionActions, oauthHint, primaryConnectionAction } from "../src/features/connections/model.ts";
import { MAX_ENABLED_TOOLS } from "../src/features/connections/form.ts";
import { McpToolsPanel } from "../src/features/connections/McpToolsPanel.tsx";

const TOOLS = [{ name: "lookup_campaign", description: "查询广告活动" }, { name: "list_channels", description: "" }];
const mcp = (data: any = {}, extra: any = {}) =>
  ({
    id: "mcp_1",
    kind: "mcp",
    name: "ads-mcp",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: 1,
    data: { url: "https://ads.example.com/mcp", auth: "bearer", transport: "streamable-http", description: "", headers: {}, tools: [], enabledTools: [], approval: true, status: "unverified", ...data },
    ...extra,
  }) as any;

test("mcpAuthState：没发起过 → pending；发起过但没连上过 → unconfirmed；连接测试成功过 → authorized（裁定 M3-2）", () => {
  assert.equal(mcpAuthState(mcp()), "none");
  assert.equal(mcpAuthState(mcp({ auth: "oauth" })), "pending");
  // 服务端在「授权」一开始就把 client 信息写进 secret：hasSecret 为真，但授权页可能已经被关掉（m3-facts §3.2）
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "unverified" }, { hasSecret: true })), "unconfirmed");
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "error" }, { hasSecret: true })), "unconfirmed");
  assert.equal(mcpAuthState(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true })), "authorized");
});

test("mcpConnState（编辑器与连接页共用，裁定 M3-2）：待授权 > 连接失败 > 待确认 > 已连接 > 未验证", () => {
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "error" })), { tone: "warn", label: "待授权", unavailable: true });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "error" }, { hasSecret: true })), { tone: "err", label: "连接失败", unavailable: true });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "unverified" }, { hasSecret: true })), { tone: "warn", label: "待确认", unavailable: false });
  assert.deepEqual(mcpConnState(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true })), { tone: "ok", label: "已连接", unavailable: false });
  assert.deepEqual(mcpConnState(mcp({ status: "unverified" })), { tone: "neutral", label: "未验证", unavailable: false });
});

test("mcpToolsText：「N / M 个工具已选」，连接页的标签也用它", () => {
  assert.equal(mcpToolsText(mcp({ tools: TOOLS, enabledTools: ["lookup_campaign"] })), "1 / 2 个工具已选");
  assert.equal(mcpToolsText(mcp({ tools: undefined, enabledTools: undefined })), "0 / 0 个工具已选");
  assert.ok(connectionPills(mcp({ tools: TOOLS, enabledTools: ["lookup_campaign"] })).some((p) => p.label === "1 / 2 个工具已选"));
});

test("发起过授权、还没确认：主操作是连接测试（拿这次授权去连一次），菜单里是「重新授权」", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(primaryConnectionAction(unconfirmed, "owner"), "discover");
  assert.deepEqual(menuConnectionActions(unconfirmed, "owner"), ["authorize", "edit", "history", "delete"]);
  assert.equal(actionLabel("authorize", unconfirmed, "owner"), "重新授权");
});

test("connectionPills（MCP）：状态、OAuth 三态、已选工具数、调用前确认、连接方式", () => {
  assert.deepEqual(
    connectionPills(mcp({ status: "connected", tools: TOOLS, enabledTools: ["lookup_campaign"] })).map((p) => p.label),
    ["已连接", "1 / 2 个工具已选", "调用前确认", "Streamable HTTP"],
  );
  const oauth = connectionPills(mcp({ auth: "oauth", status: "error", transport: "sse", approval: false }, { hasSecret: true }));
  assert.deepEqual(oauth.map((p) => [p.tone, p.label]), [
    ["err", "连接失败"],
    ["warn", "OAuth 待确认"],
    ["neutral", "0 / 0 个工具已选"],
    ["neutral", "SSE"],
  ]);
  assert.equal(connectionPills(mcp({ auth: "oauth" }))[1].label, "OAuth 待授权");
  assert.equal(connectionPills(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }))[1].label, "OAuth 已授权");
});

test("connectionDescription（OAuth 连接失败）：提示可以重新授权", () => {
  assert.match(connectionDescription(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), "Unauthorized").text, /^连接测试失败：Unauthorized。检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。$/);
});

test("oauthHint：刚点过授权时提示回来点连接测试；授权待确认时提示可以重新授权；已授权或非 OAuth 没有提示", () => {
  const unconfirmed = mcp({ auth: "oauth" }, { hasSecret: true });
  assert.equal(oauthHint(unconfirmed, true), "授权页已在新标签页打开。完成授权后回到这里点「连接测试」。");
  assert.match(oauthHint(unconfirmed, false)!, /在 ⋯ 里点「重新授权」/);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "error" }, { hasSecret: true }), false), null);
  assert.equal(oauthHint(mcp({ auth: "oauth", status: "connected" }, { hasSecret: true }), true), null);
  assert.equal(oauthHint(mcp(), true), null);
});

test("McpToolsPanel：新发现的工具不勾选；满 60 个后没勾的禁用并写明原因", () => {
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools: TOOLS, enabled: [], onToggle() {}, readOnly: false }));
  assert.match(html, /0 \/ 2<\/span> 已选/);
  assert.equal((html.match(/aria-checked="false"/g) ?? []).length, 2);
  const many = Array.from({ length: MAX_ENABLED_TOOLS + 1 }, (_, i) => ({ name: `t${i}` }));
  const full = renderToStaticMarkup(h(McpToolsPanel, { tools: many, enabled: many.slice(0, MAX_ENABLED_TOOLS).map((t) => t.name), onToggle() {}, readOnly: false }));
  assert.match(full, /已选满 60 个，先取消几个再选/);
  assert.match(full, /aria-checked="false"[^>]*disabled=""[^>]*aria-label="t60"/);
  const empty = renderToStaticMarkup(h(McpToolsPanel, { tools: [], enabled: [], onToggle() {}, readOnly: false }));
  assert.match(empty, /还没有发现工具/);
});

test("McpToolsPanel（只读）：勾选框带 aria-disabled，不置灰", () => {
  const html = renderToStaticMarkup(h(McpToolsPanel, { tools: TOOLS, enabled: ["lookup_campaign"], onToggle() {}, readOnly: true }));
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 2, "两个工具各一个勾选框");
  for (const box of boxes) {
    assert.match(box, /aria-disabled="true"/);
    assert.doesNotMatch(box, /\sdisabled=""/);
  }
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/connections-mcp.test.ts`
Expected：FAIL，`Cannot find module '…/src/app/mcpStatus.ts'`。

- [ ] **Step 3：新建 `src/app/mcpStatus.ts`**

```ts
import type { Resource } from "../../shared/types";
import type { Tone } from "@/components/StatusPill";

/**
 * MCP 服务的状态，连接页（src/features/connections）和 Agent 编辑器的"能力"分区（src/features/agents/capabilities.ts）
 * 共用这一份判断（spec §2 成功标准 5：同一件事只有一种写法）。不依赖 @/api，node 测试可以直接 import。
 */

/**
 * OAuth 连接的授权状态（裁定 M3-2）。服务端在「授权」一开始就把动态注册的 client 信息和 PKCE verifier 写进 secret 列
 * （server/oauth.ts 的 saveClientInformation / saveCodeVerifier，m3-facts §3.2 实测），所以 hasSecret 为真不等于授权完成：
 * - pending：还没发起过授权；
 * - unconfirmed：发起过，但还没用这份凭证连上过服务（授权页可能被关掉了）；
 * - authorized：连接测试成功过。
 */
export type McpAuthState = "none" | "pending" | "unconfirmed" | "authorized";
export function mcpAuthState(r: Pick<Resource, "data" | "hasSecret">): McpAuthState {
  if (r.data?.auth !== "oauth") return "none";
  if (!r.hasSecret) return "pending";
  return r.data?.status === "connected" ? "authorized" : "unconfirmed";
}

/**
 * 一个词概括的连接状态（编辑器里给每个 MCP 服务一个标签）：待授权 > 连接失败 > 待确认 > 已连接 > 未验证。
 * 待授权和连接失败时 Agent 运行时调不到它（unavailable）；待确认可能已经授权完成，只是还没测过，不算不可用。
 */
export type McpConnState = { tone: Tone; label: string; unavailable: boolean };
export function mcpConnState(r: Pick<Resource, "data" | "hasSecret">): McpConnState {
  const auth = mcpAuthState(r);
  if (auth === "pending") return { tone: "warn", label: "待授权", unavailable: true };
  if (r.data?.status === "error") return { tone: "err", label: "连接失败", unavailable: true };
  if (auth === "unconfirmed") return { tone: "warn", label: "待确认", unavailable: false };
  if (r.data?.status === "connected") return { tone: "ok", label: "已连接", unavailable: false };
  return { tone: "neutral", label: "未验证", unavailable: false };
}

/** "N / M 个工具已选"：已勾选的 / 连接测试发现的（显示时配 tabular-nums）。 */
export function mcpToolsText(r: Pick<Resource, "data">): string {
  const d = (r.data ?? {}) as { tools?: unknown[]; enabledTools?: unknown[] };
  return `${d.enabledTools?.length ?? 0} / ${d.tools?.length ?? 0} 个工具已选`;
}
```

- [ ] **Step 4：整份替换前的检查（预检 I3）**

`model.ts`、`ConnectionDrawer.tsx`、`ConnectionsTab.tsx` 是 Task 2 写的中间版本，本 Task 要整份换掉。先看 Task 2 提交之后有没有修复提交改过它们：

Run: `git log --oneline -- src/features/connections/model.ts src/features/connections/ConnectionDrawer.tsx src/features/connections/ConnectionsTab.tsx`

- 只有 Task 2 的那一个提交：直接按 Step 5、Step 9 替换。
- 还有修复提交：先 `git diff <Task 2 的提交>..HEAD -- <文件>`，把修复的内容并进下面给的新版本（新版本里对应的那几行照修复改），再替换；并把"合并了哪些修复"记进 SDD 账本。

- [ ] **Step 5：`src/features/connections/model.ts` 整份替换为最终版本**

```ts
import type { Resource } from "../../../shared/types";
import type { ConnectionTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import { mcpAuthState, mcpToolsText } from "@/app/mcpStatus";
import type { Pill } from "@/components/ResourceRow";
import { formatTime } from "@/lib/format";

export type { McpAuthState } from "@/app/mcpStatus";

export type ConnKind = "tool" | "mcp";
export const TAB_LABEL: Record<ConnectionTab, string> = { tools: "工具", mcp: "MCP", skills: "Skills", memory: "记忆" };

/** Tab 上显示的是未过滤的总数（基线 §4）。 */
export function tabCounts(resources: Resource[]): Record<ConnectionTab, number> {
  const n = (kind: string) => resources.filter((r) => r.kind === kind).length;
  return { tools: n("tool"), mcp: n("mcp"), skills: n("skill"), memory: n("memory") };
}

/** 工具页和 MCP 页的搜索（spec §10.1 新增）：名称、描述、URL，不分大小写。 */
export function filterConnections(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((r) => `${r.name} ${r.data?.description ?? ""} ${r.data?.url ?? ""}`.toLowerCase().includes(q));
}

export type ConnectionAction = "authorize" | "discover" | "tools" | "edit" | "view" | "history" | "delete";

/**
 * 列表行的主操作（spec §10.2，顺序与旧 Resources.tsx:660-670 一致）：待授权 → 授权；连接失败 → 重新测试；
 * 已发现工具 → 选择工具；其余 MCP → 连接测试、工具 → 编辑。非所有者只能看：主操作是「查看」（spec §10.5）。
 */
export function primaryConnectionAction(r: Resource, role: Role): ConnectionAction {
  if (!isOwner(role)) return "view";
  if (r.kind !== "mcp") return "edit";
  if (mcpAuthState(r) === "pending") return "authorize";
  if (r.data?.status === "error") return "discover";
  if ((r.data?.tools?.length ?? 0) > 0) return "tools";
  return "discover";
}

/** ⋯ 菜单：其余候选操作（不含主操作），加上「历史」；所有者最后是「删除」。非所有者只有只读项。 */
export function menuConnectionActions(r: Resource, role: Role): ConnectionAction[] {
  const primary = primaryConnectionAction(r, role);
  const hasTools = r.kind === "mcp" && (r.data?.tools?.length ?? 0) > 0;
  if (!isOwner(role)) return [...(hasTools ? (["tools"] as const) : []), "history"];
  const candidates: ConnectionAction[] =
    r.kind === "mcp" ? [...(r.data?.auth === "oauth" ? (["authorize"] as const) : []), "discover", ...(hasTools ? (["tools"] as const) : []), "edit"] : ["edit"];
  return [...candidates.filter((a) => a !== primary), "history", "delete"];
}

export function actionLabel(action: ConnectionAction, r: Resource, role: Role): string {
  switch (action) {
    case "authorize":
      return mcpAuthState(r) === "pending" ? "授权" : "重新授权";
    case "discover":
      return r.data?.status === "error" ? "重新测试" : "连接测试";
    case "tools":
      return isOwner(role) ? "选择工具" : "查看工具";
    case "edit":
      return "编辑";
    case "view":
      return "查看";
    case "history":
      return "历史";
    case "delete":
      return "删除";
  }
}

/**
 * 状态标签（基线 §4 的规则，顺序按 mockup 06）：三重编码由 StatusPill 负责，这里只决定内容。
 * OAuth 的授权状态与工具计数来自 @/app/mcpStatus，和 Agent 编辑器的"能力"分区同一份（spec §2 成功标准 5）。
 */
export function connectionPills(r: Resource): Pill[] {
  const d = r.data ?? {};
  const approval: Pill[] = d.approval ? [{ tone: "warn", icon: "alert", label: "调用前确认" }] : [];
  if (r.kind !== "mcp")
    return [
      { tone: "neutral", icon: null, label: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API` },
      d.enabled === false ? { tone: "neutral", icon: "slash", label: "已停用" } : { tone: "ok", icon: "check", label: "已启用" },
      ...approval,
    ];
  const status: Pill =
    d.status === "connected"
      ? { tone: "ok", icon: "check", label: "已连接" }
      : d.status === "error"
        ? { tone: "err", icon: "x", label: "连接失败" }
        : { tone: "neutral", icon: "clock", label: "未验证" };
  const auth = mcpAuthState(r);
  const oauth: Pill[] =
    auth === "pending"
      ? [{ tone: "warn", icon: "clock", label: "OAuth 待授权" }]
      : auth === "unconfirmed"
        ? [{ tone: "warn", icon: "clock", label: "OAuth 待确认" }]
        : auth === "authorized"
          ? [{ tone: "ok", icon: "shield", label: "OAuth 已授权" }]
          : [];
  return [
    status,
    ...oauth,
    { tone: "neutral", icon: null, label: mcpToolsText(r) },
    ...approval,
    { tone: "neutral", icon: null, label: d.transport === "sse" ? "SSE" : "Streamable HTTP" },
  ];
}

/** 行里的描述位置：连接失败时换成错误说明（错误色，spec §10.2）；MCP 没写描述时显示 URL（等宽）。 */
export function connectionDescription(r: Resource, lastError?: string): { text: string; tone: "muted" | "err"; mono: boolean } {
  const d = r.data ?? {};
  if (r.kind === "mcp" && d.status === "error") {
    const head = lastError
      ? `连接测试失败：${lastError}。`
      : `上次连接测试未通过${d.lastChecked ? `（${formatTime(d.lastChecked)}）` : ""}。`;
    const tail = d.auth === "oauth" ? "检查服务地址后点「重新测试」；授权没有完成的话，在 ⋯ 里点「重新授权」。" : "检查服务地址与认证信息后点「重新测试」。";
    return { text: head + tail, tone: "err", mono: false };
  }
  if (d.description) return { text: d.description, tone: "muted", mono: false };
  return r.kind === "mcp" ? { text: d.url ?? "", tone: "muted", mono: true } : { text: "暂无描述", tone: "muted", mono: false };
}

/** OAuth 行的补充说明：刚点过「授权」，或者授权还没被一次成功的连接测试确认过。 */
export function oauthHint(r: Resource, startedThisSession: boolean): string | null {
  const auth = mcpAuthState(r);
  if (auth === "none" || auth === "authorized") return null;
  if (startedThisSession) return "授权页已在新标签页打开。完成授权后回到这里点「连接测试」。";
  if (auth === "unconfirmed" && r.data?.status !== "error") return "已经发起过授权，但还没有用它连上过服务：点「连接测试」确认；授权没有完成的话，在 ⋯ 里点「重新授权」。";
  return null;
}

/** 历史版本与当前配置相比，哪些字段不一样（只列字段名，spec §10.3「历史」页）。 */
const FIELD_LABELS: Record<ConnKind, [string, string][]> = {
  tool: [
    ["name", "名称"],
    ["description", "描述"],
    ["type", "工具类型"],
    ["builtin", "内置能力"],
    ["url", "URL"],
    ["method", "请求方法"],
    ["schema", "参数定义"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabled", "启用"],
  ],
  mcp: [
    ["name", "名称"],
    ["description", "描述"],
    ["url", "服务 URL"],
    ["transport", "连接方式"],
    ["auth", "认证方式"],
    ["headers", "额外请求头"],
    ["approval", "调用前确认"],
    ["enabledTools", "已选工具"],
    ["tools", "发现的工具"],
    ["status", "连接状态"],
  ],
};
const canonical = (key: string, v: unknown) =>
  JSON.stringify(key === "enabledTools" && Array.isArray(v) ? [...v].sort() : v === undefined ? null : v);

export function changedFieldLabels(kind: ConnKind, before: { name: string; data: any }, after: { name: string; data: any }): string[] {
  return FIELD_LABELS[kind]
    .filter(([key]) =>
      key === "name" ? before.name !== after.name : canonical(key, before.data?.[key]) !== canonical(key, after.data?.[key]),
    )
    .map(([, label]) => label);
}
```

- [ ] **Step 6：新建 `src/features/connections/McpToolsPanel.tsx`**

```tsx
import { EmptyState } from "@/components/EmptyState";
import { readOnlyGuard } from "@/components/readOnly";
import { Checkbox } from "@/components/ui/checkbox";
import { MAX_ENABLED_TOOLS } from "./form";

export type McpTool = { name: string; description?: string };

/**
 * MCP 抽屉的「工具」页（spec §10.3，原"选择工具"弹窗）：只有勾选的工具会暴露给绑定这个服务的 Agent。
 * 新发现的工具默认不勾选——服务端连接测试只保留原来勾过、且仍然存在的（server/api.ts 的 discover，m3-facts §3.1）。
 * enabledTools 最多 60 个（mcpSchema），满了之后没勾的项禁用，并写明原因（spec §14.1 规则 2）。
 */
export function McpToolsPanel({
  tools,
  enabled,
  onToggle,
  readOnly,
}: {
  tools: McpTool[];
  enabled: string[];
  onToggle: (name: string) => void;
  readOnly: boolean;
}) {
  if (!tools.length)
    return <EmptyState compact title="还没有发现工具" description={readOnly ? "所有者做过连接测试后，这里会列出服务提供的工具。" : "保存后点「连接测试」，发现服务提供的工具。"} />;
  const full = enabled.length >= MAX_ENABLED_TOOLS;
  const guard = readOnlyGuard(readOnly);
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-caption text-ink-3">
        <span className="tabular-nums">
          {enabled.length} / {tools.length}
        </span>{" "}
        已选 · 只有勾选的工具会暴露给绑定这个服务的 Agent
        {full && !readOnly && <span className="text-warn-fg"> · 已选满 {MAX_ENABLED_TOOLS} 个，先取消几个再选</span>}
      </p>
      <ul className="m-0 list-none overflow-hidden rounded-lg border border-border-soft p-0">
        {tools.map((t) => {
          const on = enabled.includes(t.name);
          return (
            <li key={t.name} className="flex items-start gap-2.5 border-b border-divider px-3 py-2.5 last:border-0">
              <Checkbox
                {...guard}
                className="mt-0.5"
                aria-label={t.name}
                checked={on}
                disabled={!readOnly && full && !on}
                onCheckedChange={() => onToggle(t.name)}
              />
              <div className="min-w-0 flex-1">
                <p className="m-0 font-mono text-caption text-ink">{t.name}</p>
                <p className="m-0 text-caption text-ink-3">{t.description || "无描述"}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
```

- [ ] **Step 7：运行测试，确认通过**

Run: `node --import tsx --test tests/connections-mcp.test.ts tests/connections-tools.test.ts`
Expected：PASS，0 fail（Task 2 的 MCP 用例在三态下结果不变：没发起过授权时仍是「授权」）。

- [ ] **Step 8：M2 的"能力"分区改用共享模块（预检 I2）**

`src/features/agents/capabilities.ts`（依赖 M2 Task 4）：

1. 删掉：

```ts
import type { Tone } from "@/components/StatusPill";
```

2. 把

```ts
export type McpState = { tone: Tone; label: string; unavailable: boolean };

/** MCP 的连接状态（spec §9.2）。判断规则沿用旧页面（Resources.tsx:597-599）：OAuth 且没有密钥 = 待授权。 */
export function mcpState(m: Resource): McpState {
  const d = (m.data ?? {}) as { auth?: string; status?: string };
  if (d.auth === "oauth" && !m.hasSecret) return { tone: "warn", label: "待授权", unavailable: true };
  if (d.status === "error") return { tone: "err", label: "连接失败", unavailable: true };
  if (d.status === "connected") return { tone: "ok", label: "已连接", unavailable: false };
  return { tone: "neutral", label: "未验证", unavailable: false };
}
```

   改为

```ts
/**
 * MCP 的连接状态与工具计数（spec §9.2）：和连接页共用 @/app/mcpStatus 的同一份判断（M3 Task 3，预检 I2）。
 * 授权页被关掉、还没确认的 OAuth 连接显示"待确认"，不再显示"未验证"（裁定 M3-2）。
 */
export { mcpConnState as mcpState, mcpToolsText, type McpConnState as McpState } from "@/app/mcpStatus";
```

3. 删掉：

```ts

export function mcpToolsText(m: Resource): string {
  const d = (m.data ?? {}) as { tools?: unknown[]; enabledTools?: unknown[] };
  return `${d.enabledTools?.length ?? 0}/${d.tools?.length ?? 0} 个工具已选`;
}
```

`tests/agent-capabilities.test.ts`：

1. 把

```ts
test("mcpState：待授权 > 连接失败 > 已连接 > 未验证；待授权和连接失败都算当前不可用", () => {
```

   改为

```ts
test("mcpState：待授权 > 连接失败 > 待确认 > 已连接 > 未验证；待授权和连接失败都算当前不可用（与连接页共用 @/app/mcpStatus）", () => {
```

2. 把

```ts
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" }, true)), { tone: "err", label: "连接失败", unavailable: true });
```

   改为

```ts
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" }, true)), { tone: "err", label: "连接失败", unavailable: true });
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "unverified" }, true)), { tone: "warn", label: "待确认", unavailable: false });
```

3. 把

```ts
"1/2 个工具已选"
```

   改为

```ts
"1 / 2 个工具已选"
```

4. 把

```ts
"0/0 个工具已选"
```

   改为

```ts
"0 / 0 个工具已选"
```

Run: `node --import tsx --test tests/agent-capabilities.test.ts tests/connections-mcp.test.ts && npm run check`
Expected：PASS；`CapabilitySections.tsx` 的 `import { …, mcpState, mcpToolsText, … } from "../capabilities"` 照常编译。

- [ ] **Step 9：新建 `useConnectionActions.ts`；`ConnectionDrawer.tsx`、`ConnectionsTab.tsx` 整份替换为最终版本**

抽屉加「工具」页和底部左侧的「连接测试 / 保存并测试」：
- 新建的连接一保存成功就用 `adopt` 把表单基准换成保存好的这一份，并 `onShow(id, "config")` 让父组件把抽屉换成这一条（不重新挂载，测试结果和表单都保留）；测试失败时抽屉已经是"编辑这一条"，再保存走 PUT、关掉也不会再提示内容会丢（预检 C1）。测试成功后切到「工具」页。
- OAuth 还没发起过授权（新建的，或者这次才切到 OAuth）时不给连接测试，说明里写明先去列表点「授权」（裁定 M3-25）。
- 已存密钥会不会被沿用用 `savedSecretAfterSave` 算（预检 I1）。

列表行接上连接测试、授权和授权提示；抽屉的 key 仍是 Task 2 的打开计数，`onShow` 只改 id / tab。

```ts
import { useState } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { Resource } from "../../../shared/types";
import { safeExternalUrl } from "@/lib/url";

type Busy = "discover" | "authorize";
const without = <T>(m: Record<string, T>, id: string) => {
  if (!(id in m)) return m;
  const { [id]: _dropped, ...rest } = m;
  return rest;
};

/**
 * MCP 行上的两个服务端动作（spec §17 第 8 条，行为沿用旧 Resources.tsx）：
 * - 连接测试 POST /mcp/:id/discover：成功提示"已发现 N 个工具"，由调用方切到「工具」页；失败的原因只有这次会话知道
 *   （服务端只记 status=error，不存原因），记在 lastError 里给行显示；
 * - 授权 POST /mcp/:id/authorize：已授权就提示；否则用 noopener 打开授权页，并记下地址——noopener 的 window.open 永远返回 null，
 *   看不出弹窗有没有被浏览器拦下，所以行里再给一个可点的链接（裁定 M3-3）。前端不轮询授权结果。
 */
export function useConnectionActions(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState<Record<string, Busy>>({});
  const [lastError, setLastError] = useState<Record<string, string>>({});
  const [authStarted, setAuthStarted] = useState<Record<string, string>>({});

  const discover = async (r: Resource): Promise<{ updated: Resource } | { error: string }> => {
    setBusy((m) => ({ ...m, [r.id]: "discover" }));
    try {
      const updated = await post<Resource>(`/mcp/${r.id}/discover`);
      setLastError((m) => without(m, r.id));
      setAuthStarted((m) => without(m, r.id));
      await refresh().catch(() => {});
      toast.success(`已发现 ${updated.data?.tools?.length ?? 0} 个工具`);
      return { updated };
    } catch (e) {
      const message = (e as Error).message;
      setLastError((m) => ({ ...m, [r.id]: message }));
      toast.error(`连接测试失败：${message}`);
      await refresh().catch(() => {});
      return { error: message };
    } finally {
      setBusy((m) => without(m, r.id));
    }
  };

  const authorize = async (r: Resource) => {
    setBusy((m) => ({ ...m, [r.id]: "authorize" }));
    try {
      const result = await post<{ authorized: boolean; authorizationUrl: string | null }>(`/mcp/${r.id}/authorize`);
      if (result.authorized) {
        setAuthStarted((m) => without(m, r.id));
        toast.success("该连接已经完成授权");
        return;
      }
      const url = safeExternalUrl(result.authorizationUrl);
      if (!url) {
        toast.error("授权服务器返回的跳转地址无效");
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
      setAuthStarted((m) => ({ ...m, [r.id]: url }));
      toast("已打开授权页面，完成后回到这里点「连接测试」");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy((m) => without(m, r.id));
      // 发起授权时服务端已经把 client 信息写进 secret（hasSecret 变真），刷新后行上显示"OAuth 待确认"
      await refresh().catch(() => {});
    }
  };

  return { busy, lastError, authStarted, discover, authorize };
}
```

```tsx
import { useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionFields } from "./ConnectionFields";
import { HistoryPanel } from "./HistoryPanel";
import { McpToolsPanel, type McpTool } from "./McpToolsPanel";
import { mcpAuthState, type McpAuthState } from "@/app/mcpStatus";
import { draftFromResource, isDraftDirty, savedSecretAfterSave, toConnectionPayload, toggleTool, validateConnection, type ConnField } from "./form";
import type { ConnKind } from "./model";

export type DrawerTab = "config" | "tools" | "history";
const FIELD_ORDER: ConnField[] = ["name", "description", "url", "headersText", "schemaText"];
const FIELD_DOM: Record<ConnField, string> = { name: "name", description: "description", url: "url", headersText: "headers", schemaText: "schema" };
const LIVE: ConnField[] = ["headersText", "schemaText"];

/**
 * 工具 / MCP 的抽屉（spec §10.3）：新建、编辑、查看都在这里。标签页：配置、工具（MCP）、历史。
 * - 非所有者以只读方式打开（spec §10.5），底部只有「关闭」；
 * - JSON 字段实时校验，其余字段点「保存」后才标红（spec §10.4）；
 * - 有未保存的更改时，关闭、后退、刷新都先确认（裁定 M3-9）；
 * - MCP 底部左侧是「连接测试」，有未保存的更改时是「保存并测试」；测试成功后切到「工具」页（spec §17 第 8 条）。
 *   新建的连接一保存成功就地换成"编辑这一条"（onShow），测试失败也不会停在"新建"：再点保存走 PUT，关掉也不再提示内容会丢；
 * - OAuth 还没授权过时不给连接测试（必然 Unauthorized），说明里写明先去列表点「授权」（spec §14.1 规则 2）；
 * - 已存密钥会不会被沿用按服务端规则算（savedSecretAfterSave）：OAuth 与其他方式之间切换，保存时服务端会清掉旧凭证。
 */
export function ConnectionDrawer({
  kind,
  resource,
  tab,
  onTab,
  readOnly,
  refresh,
  onClose,
  onShow,
  discover,
}: {
  kind: ConnKind;
  resource: Resource | null;
  tab: DrawerTab;
  onTab: (tab: DrawerTab) => void;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
  /** 新建后第一次保存成功时，让父组件把抽屉换成这个资源（不重新挂载，抽屉里的状态保留） */
  onShow: (id: string, tab: DrawerTab) => void;
  /** MCP 的连接测试（父组件负责提示、记录失败原因和刷新） */
  discover?: (r: Resource) => Promise<{ updated: Resource } | { error: string }>;
}) {
  const [base, setBase] = useState(() => draftFromResource(kind, resource));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const dirty = !readOnly && isDraftDirty(draft, base);
  const busy = saving || testing;
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateConnection(kind, draft);
  const errors = Object.fromEntries(FIELD_ORDER.filter((f) => all[f] && (tried || LIVE.includes(f))).map((f) => [f, all[f]]));
  const formId = `${kind}-form`;
  const carry = savedSecretAfterSave(kind, resource, draft.auth);
  // 授权状态看"保存之后"：已存的是 OAuth、表单里仍是 OAuth 才沿用它的状态；新建或者这次才切到 OAuth，都还没授权
  const authState: McpAuthState =
    kind !== "mcp" || draft.auth !== "oauth" ? "none" : resource?.data?.auth === "oauth" ? mcpAuthState(resource) : "pending";
  const canTest = kind === "mcp" && !readOnly && !!discover && authState !== "pending";

  /** 把表单的基准换成刚保存好的这一份：之后没有改动就不算脏，关闭也不再确认 */
  const adopt = (saved: Resource) => {
    const next = draftFromResource(kind, saved);
    setBase(next);
    setDraft(next);
    setTried(false);
  };

  const save = async (): Promise<Resource | null> => {
    setTried(true);
    const first = FIELD_ORDER.find((f) => all[f]);
    if (first) {
      onTab("config");
      requestAnimationFrame(() => document.getElementById(`${kind}-${FIELD_DOM[first]}`)?.focus());
      return null;
    }
    setSaving(true);
    try {
      const body = toConnectionPayload(kind, draft, resource);
      const saved = resource ? await put<Resource>(`/resources/${resource.id}`, body) : await post<Resource>("/resources", body);
      await refresh().catch(() => {});
      toast.success("连接已保存");
      return saved;
    } catch (e) {
      toast.error(`保存连接失败：${(e as Error).message}`);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const onSave = async () => {
    if (await save()) onClose();
  };

  const onTest = async () => {
    if (!discover) return;
    let target = resource;
    if (!resource || dirty) {
      const saved = await save();
      if (!saved) return;
      target = saved;
      adopt(saved);
      if (!resource) onShow(saved.id, "config");
    }
    setTesting(true);
    setTestError(null);
    try {
      const result = await discover(target!);
      if ("error" in result) setTestError(`连接测试失败：${result.error}`);
      else onTab("tools");
    } finally {
      setTesting(false);
    }
  };

  const title = resource?.name ?? (kind === "tool" ? "添加工具" : "添加 MCP 服务");
  const tools: McpTool[] = resource?.data?.tools ?? [];
  const footer = (
    <div className="flex w-full items-center gap-2">
      {canTest && (
        <Button variant="ghost" disabled={busy} onClick={() => void onTest()}>
          {testing && <Spinner label="连接中" className="size-3.5" />}
          {!resource || dirty ? "保存并测试" : "连接测试"}
        </Button>
      )}
      <span className="ml-auto" />
      {readOnly ? (
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      ) : (
        <>
          {resource && !dirty && <span className="text-caption text-ink-4">没有需要保存的更改</span>}
          <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
            取消
          </Button>
          {/* 不用 type="submit" form=…：「工具」「历史」页上配置表单已经卸载（Radix Tabs 只渲染当前页），按钮会失效 */}
          <Button disabled={busy || (!!resource && !dirty)} onClick={() => void onSave()}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存
          </Button>
        </>
      )}
    </div>
  );

  return (
    <>
      <Drawer
        open
        onClose={readOnly ? onClose : guard.requestClose}
        busy={busy}
        eyebrow={kind === "tool" ? "工具" : "MCP 服务"}
        title={title}
        description={readOnly ? "只有工作空间所有者可以修改连接。" : undefined}
        footer={footer}
      >
        <Tabs value={tab} onValueChange={(v) => onTab(v as DrawerTab)}>
          <TabsList aria-label="抽屉内容" className="-mx-5 mb-4 px-3">
            <TabsTrigger value="config">配置</TabsTrigger>
            {kind === "mcp" && resource && <TabsTrigger value="tools">工具</TabsTrigger>}
            {resource && <TabsTrigger value="history">历史</TabsTrigger>}
          </TabsList>
          <TabsContent value="config">
            {testError && (
              <p role="alert" className="mt-0 mb-4 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                {testError}
              </p>
            )}
            <form
              id={formId}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void onSave();
              }}
            >
              <ConnectionFields
                kind={kind}
                draft={draft}
                errors={errors}
                onChange={setDraft}
                readOnly={readOnly}
                hasSecret={carry.keepsSecret}
                authState={authState}
                authSwitchNote={carry.note}
              />
            </form>
          </TabsContent>
          {kind === "mcp" && resource && (
            <TabsContent value="tools">
              <McpToolsPanel tools={tools} enabled={draft.enabledTools} readOnly={readOnly} onToggle={(name) => setDraft((d) => toggleTool(d, name))} />
            </TabsContent>
          )}
          {resource && (
            <TabsContent value="history">
              <HistoryPanel
                kind={kind}
                resource={resource}
                canRollback={!readOnly}
                blockedReason={dirty ? "有未保存的更改：先保存或放弃，再回滚。" : null}
                onRolledBack={async (updated) => {
                  await refresh().catch(() => {});
                  const next = draftFromResource(kind, updated);
                  setBase(next);
                  setDraft(next);
                }}
              />
            </TabsContent>
          )}
        </Tabs>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

```tsx
import { useEffect, useRef, useState } from "react";
import { Plug, Plus, Wrench } from "lucide-react";
import { del } from "@/api";
import type { Bootstrap, Resource } from "../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ConnectionDrawer, type DrawerTab } from "./ConnectionDrawer";
import { ResourceRow } from "@/components/ResourceRow";
import {
  actionLabel,
  connectionDescription,
  connectionPills,
  filterConnections,
  menuConnectionActions,
  oauthHint,
  primaryConnectionAction,
  type ConnKind,
  type ConnectionAction,
} from "./model";
import { useConnectionActions } from "./useConnectionActions";

/** "添加工具" / "添加 MCP 服务"：中文与英文之间留空格（旧页面的"添加MCP 服务"少一个，M0 报告遗留）。 */
const noun = (prefix: string, kind: ConnKind) => (kind === "mcp" ? `${prefix} MCP 服务` : `${prefix}工具`);

/** 连接与能力页的「工具」「MCP」两个 Tab（spec §10.1–§10.5）。只有所有者能改；其他人看到页顶说明和只读抽屉。 */
export function ConnectionsTab({ kind, data, refresh }: { kind: ConnKind; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const owner = isOwner(role);
  const [query, setQuery] = useState("");
  // key 用打开次数：新建的连接保存后抽屉换成这一条（onShow 只改 id），不重新挂载，抽屉里的测试结果和表单都保留（C1）
  const opened = useRef(0);
  const [drawer, setDrawer] = useState<{ key: number; id: string | null; tab: DrawerTab } | null>(null);
  const openDrawer = (id: string | null, tab: DrawerTab) => setDrawer({ key: ++opened.current, id, tab });
  const [deleting, setDeleting] = useState<Resource | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题和正文要继续显示刚才那一项
  const shown = useRef<Resource | null>(null);
  const actions = useConnectionActions(refresh);
  const all = data.resources.filter((r) => r.kind === kind);
  const list = filterConnections(all, query);
  const drawerResource = drawer?.id ? (data.resources.find((r) => r.id === drawer.id) ?? null) : null;

  // 抽屉开着时这一项被删掉了（别的标签页、别的成员）：关掉抽屉
  useEffect(() => {
    if (drawer?.id && !drawerResource) setDrawer(null);
  }, [drawer?.id, drawerResource]);

  const run = (a: ConnectionAction, r: Resource) => {
    if (a === "authorize") void actions.authorize(r);
    else if (a === "discover")
      void actions.discover(r).then((res) => {
        if ("updated" in res) openDrawer(r.id, "tools");
      });
    else if (a === "tools") openDrawer(r.id, "tools");
    else if (a === "history") openDrawer(r.id, "history");
    else if (a === "delete") {
      shown.current = r;
      setDeleting(r);
    } else openDrawer(r.id, "config");
  };

  const target = deleting ?? shown.current;
  const add = owner ? (
    <Button onClick={() => openDrawer(null, "config")}>
      <Plus />
      {noun("添加", kind)}
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder={noun("搜索", kind)} className="w-60" />
        <span className="ml-auto" />
        {add}
      </div>
      {!owner && <PermissionNote className="mx-8 mb-3">只有工作空间所有者可以修改连接。你可以查看配置、可用工具和历史版本。</PermissionNote>}
      {kind === "mcp" && (
        <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">支持远程 Streamable HTTP 与 SSE。连接后先选择允许使用的工具，再将服务绑定到 Agent。本地 stdio 服务需要先提供 HTTP 桥接。</p>
      )}
      {all.length === 0 ? (
        <EmptyState
          icon={kind === "tool" ? Wrench : Plug}
          title={kind === "tool" ? "还没有集成工具" : "还没有 MCP 连接"}
          description={
            (kind === "tool"
              ? "添加一个带参数定义的 HTTP 工具，即可让 Agent 调用你的业务接口。"
              : "填写服务地址、连接方式和认证密钥，保存后连接测试即可发现可用工具。") + (owner ? "" : "请联系工作空间所有者添加。")
          }
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={noun(`没有匹配"${query.trim()}"的`, kind)}
          description="换个关键词，或者清空搜索查看全部。"
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              清空搜索
            </Button>
          }
        />
      ) : (
        <ul aria-label={kind === "mcp" ? "MCP 服务" : "工具"} className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((r) => {
            const primary = primaryConnectionAction(r, role);
            const busy = actions.busy[r.id];
            const hint = oauthHint(r, !!actions.authStarted[r.id]);
            const link = actions.authStarted[r.id];
            return (
              <ResourceRow
                key={r.id}
                icon={kind === "tool" ? <Wrench /> : <Plug />}
                name={r.name}
                description={connectionDescription(r, actions.lastError[r.id])}
                pills={connectionPills(r)}
                hint={
                  hint && (
                    <>
                      {hint}
                      {link && (
                        <>
                          {" 没有看到授权页？"}
                          <a href={link} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-4">
                            打开授权页 ↗
                          </a>
                        </>
                      )}
                    </>
                  )
                }
                usage={usageText(agentsUsing(r, data.resources).length)}
                primary={{
                  label: actionLabel(primary, r, role),
                  onClick: () => run(primary, r),
                  busy: (primary === "discover" || primary === "authorize") && busy === primary,
                  strong: primary === "authorize",
                }}
                menu={menuConnectionActions(r, role).map((a) => ({
                  key: a,
                  label: actionLabel(a, r, role),
                  onSelect: () => run(a, r),
                  destructive: a === "delete",
                  disabled: !!busy && (a === "discover" || a === "authorize"),
                }))}
                menuLabel={`更多操作 · ${r.name}`}
              />
            );
          })}
        </ul>
      )}
      {drawer && (
        <ConnectionDrawer
          key={drawer.key}
          kind={kind}
          resource={drawerResource}
          tab={drawer.tab}
          onTab={(tab) => setDrawer((d) => (d ? { ...d, tab } : d))}
          readOnly={!owner}
          refresh={refresh}
          onClose={() => setDrawer(null)}
          onShow={(id, tab) => setDrawer((d) => (d ? { ...d, id, tab } : d))}
          discover={kind === "mcp" ? actions.discover : undefined}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`${noun("删除", kind)}『${target?.name ?? ""}』？`}
        description="连接配置和已保存的密钥会一起删除，无法撤销。"
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix="删除连接失败："
        successMessage="连接已删除"
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/resources/${id}`);
          if (drawer?.id === id) setDrawer(null);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
```

- [ ] **Step 10：`ConnectionsPage.tsx` 渲染工具与 MCP**

1. 把

```tsx
        {/* 这一期只接上了「工具」；其余三个 Tab 由 RouteView 暂时交给旧页面，Task 3–5 逐个换掉 */}
        <TabsContent value={tab}>{tab === "tools" && <ConnectionsTab kind="tool" data={data} refresh={refresh} />}</TabsContent>
```

   改为

```tsx
        {/* Skills、记忆仍由 RouteView 交给旧页面，Task 4、5 换掉 */}
        <TabsContent value={tab}>
          {(tab === "tools" || tab === "mcp") && <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />}
        </TabsContent>
```

- [ ] **Step 11：`src/app/RouteView.tsx` 的 MCP 换新页面**

1. 把

```tsx
import { Artifacts, Connections, Memories, Skills } from "@/components/Resources";
```

   改为

```tsx
import { Artifacts, Memories, Skills } from "@/components/Resources";
```

2. 删掉：

```tsx
      if (route.tab === "mcp") return legacy(<Connections key={route.tab + ws} {...common} kind="mcp" />);
```

- [ ] **Step 12：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过（走查里 M2 的编辑器步骤照常，"能力"分区的 MCP 计数变成"N / M 个工具已选"）。

- [ ] **Step 13：浏览器实跑**

存 `/tmp/m3-browser/t3.mjs`（端口 3453，带假服务 4453）。比预检前多了两段：新建时「保存并测试」失败后抽屉变成这一条、改好地址再测只剩 1 个同名 MCP（预检 C1）；新建 OAuth 连接不给「保存并测试」（裁定 M3-25）。

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp(
  "t3",
  3453,
  async ({ page, context, remote, shot, check, allow, becomeRole, bootstrap, open, drawer, confirm, gone, note }) => {
    await open("#/connections/mcp");
    await page.getByRole("heading", { name: "还没有 MCP 连接" }).waitFor();
    const rows = page.getByRole("list", { name: "MCP 服务", exact: true }).getByRole("listitem");

    // 新建 → 保存并测试 → 自动切到「工具」页；新发现的工具默认不勾选（spec §17 第 8 条）
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).first().click();
    await drawer().getByLabel("名称", { exact: true }).fill("假 MCP");
    await drawer().getByLabel("服务 URL").fill(`${remote}/mcp`);
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "无认证" }).click();
    await drawer().getByText("不发送任何认证信息。").waitFor();
    check((await drawer().getByLabel("Bearer Token（可选）").count()) === 0, "无认证时不显示密钥栏");
    await drawer().getByRole("button", { name: "保存并测试", exact: true }).click();
    await page.getByText("已发现 3 个工具").waitFor();
    await drawer().getByRole("tab", { name: "工具" }).waitFor();
    check((await drawer().getByRole("tab", { name: "工具" }).getAttribute("aria-selected")) === "true", "测试成功后切到「工具」页");
    const boxes = drawer().getByRole("checkbox");
    check((await boxes.count()) === 3, "列出发现的 3 个工具");
    check((await drawer().locator('[role="checkbox"][aria-checked="true"]').count()) === 0, "新发现的工具默认都不勾选");
    await shot("工具页");
    await drawer().getByRole("checkbox", { name: "lookup_campaign" }).click();
    await drawer().getByRole("checkbox", { name: "list_channels" }).click();
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("连接已保存").first().waitFor();
    await gone("drawer");
    const plain = rows.filter({ hasText: "假 MCP" });
    await plain.getByText("2 / 3 个工具已选").waitFor();
    await plain.getByText("已连接").waitFor();
    check((await plain.getByRole("button", { name: "选择工具", exact: true }).count()) === 1, "有工具之后主操作是「选择工具」");

    // 连接失败：本次测试的原因显示在描述位置（错误色），主操作变成「重新测试」
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).click();
    await drawer().getByLabel("名称", { exact: true }).fill("不可达 MCP");
    await drawer().getByLabel("服务 URL").fill("http://127.0.0.1:1/mcp");
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await gone("drawer");
    const bad = rows.filter({ hasText: "不可达 MCP" });
    allow.http = true;
    await bad.getByRole("button", { name: "连接测试", exact: true }).click();
    await bad.getByText(/^连接测试失败：connect ECONNREFUSED 127\.0\.0\.1:1。/).waitFor();
    allow.http = false;
    check((await bad.getByRole("button", { name: "重新测试", exact: true }).count()) === 1, "连接失败后主操作是「重新测试」");
    check(/text-err-fg/.test(await bad.getByText(/^连接测试失败/).getAttribute("class")), "失败说明用错误色");
    await shot("连接失败");

    // 新建时「保存并测试」失败（预检 C1）：抽屉就地变成这一条、底栏变成「连接测试」；改好地址再测，服务端只有一条
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).click();
    await drawer().getByLabel("名称", { exact: true }).fill("写错地址的 MCP");
    await drawer().getByLabel("服务 URL").fill("http://127.0.0.1:1/mcp");
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "无认证" }).click();
    allow.http = true;
    await drawer().getByRole("button", { name: "保存并测试", exact: true }).click();
    await drawer().getByRole("alert").filter({ hasText: /^连接测试失败：connect ECONNREFUSED/ }).waitFor();
    allow.http = false;
    await drawer().getByRole("heading", { name: "写错地址的 MCP" }).waitFor();
    check((await drawer().getByRole("button", { name: "连接测试", exact: true }).count()) === 1, "测试失败后抽屉变成这一条：底栏是「连接测试」");
    await shot("新建后测试失败");
    await drawer().getByLabel("服务 URL").fill(`${remote}/mcp`);
    await drawer().getByRole("button", { name: "保存并测试", exact: true }).click();
    await drawer().getByRole("tab", { name: "工具", selected: true }).waitFor();
    await page.keyboard.press("Escape");
    await gone("drawer");
    const same = (await bootstrap()).resources.filter((r) => r.kind === "mcp" && r.name === "写错地址的 MCP");
    check(same.length === 1 && same[0].data.url === `${remote}/mcp`, `服务端只有 1 个同名 MCP，地址是改过的（实测 ${same.length} 个）`);

    // 新建 OAuth 连接：还没授权时底栏不给「保存并测试」（必然 Unauthorized），说明里写明先授权
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).click();
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "OAuth 2.1（自动续期）" }).click();
    await drawer().getByText("授权完成后再做连接测试").waitFor();
    check((await drawer().getByRole("button", { name: "保存并测试", exact: true }).count()) === 0, "OAuth 还没授权时没有「保存并测试」");
    await page.keyboard.press("Escape");
    await confirm().getByRole("button", { name: "放弃更改", exact: true }).click();
    await gone("drawer");

    // OAuth：授权页打开后被关掉（Review Focus 1）——不能显示"已授权"，要能重新发起，并给一个能点的授权页链接
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).click();
    await drawer().getByLabel("名称", { exact: true }).fill("OAuth MCP");
    await drawer().getByLabel("服务 URL").fill(`${remote}/oauth-mcp`);
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "OAuth 2.1（自动续期）" }).click();
    await drawer().getByText("保存后回到列表点「授权」").waitFor();
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await gone("drawer");
    const oauth = rows.filter({ hasText: "OAuth MCP" });
    await oauth.getByText("OAuth 待授权").waitFor();
    await fetch(`${remote}/control/hold?on=1`);
    const popupWait = context.waitForEvent("page");
    await oauth.getByRole("button", { name: "授权", exact: true }).click();
    const popup = await popupWait;
    await popup.getByText("假授权页（不会自动跳转）").waitFor();
    await popup.close();
    await oauth.getByText("OAuth 待确认").waitFor();
    check((await oauth.getByText("OAuth 已授权").count()) === 0, "授权页被关掉后不显示「已授权」");
    await oauth.getByText("授权页已在新标签页打开").waitFor();
    const link = oauth.getByRole("link", { name: "打开授权页 ↗" });
    check((await link.getAttribute("target")) === "_blank" && (await link.getAttribute("rel")) === "noopener noreferrer", "授权页链接新标签页打开，noopener");
    check(((await link.getAttribute("href")) ?? "").startsWith(`${remote}/oauth/authorize`), "链接指向授权服务器");
    await shot("授权页被关掉");
    allow.http = true;
    await oauth.getByRole("button", { name: "连接测试", exact: true }).click();
    await oauth.getByText(/授权没有完成的话，在 ⋯ 里点「重新授权」。$/).waitFor();
    allow.http = false;

    // 重新授权并完成：假授权页直接跳回回调；回来后连接测试成功，行上变成"已授权"
    await fetch(`${remote}/control/hold?on=0`);
    await oauth.getByRole("button", { name: "更多操作 · OAuth MCP" }).click();
    const popup2Wait = context.waitForEvent("page");
    await page.getByRole("menuitem", { name: "重新授权", exact: true }).click();
    const popup2 = await popup2Wait;
    await popup2.getByText("授权完成").waitFor();
    await popup2.close();
    await oauth.getByRole("button", { name: "重新测试", exact: true }).click();
    await page.getByText("已发现 3 个工具").first().waitFor();
    await drawer().getByRole("tab", { name: "工具" }).waitFor();
    await page.keyboard.press("Escape");
    await gone("drawer");
    await oauth.getByText("OAuth 已授权").waitFor();
    check((await oauth.getByText("授权页已在新标签页打开").count()) === 0, "授权确认后不再显示授权页提示");
    await shot("授权完成");

    // 保存后 Bearer → 无认证：这次填的密钥不提交（spec §10.4）
    await plain.getByRole("button", { name: "更多操作 · 假 MCP" }).click();
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "Bearer Token" }).click();
    await drawer().getByLabel("Bearer Token（可选）").fill("should-not-be-sent");
    await drawer().getByRole("combobox", { name: "认证方式" }).click();
    await page.getByRole("option", { name: "无认证" }).click();
    await drawer().getByText("没有需要保存的更改").waitFor();
    check(await drawer().getByRole("button", { name: "保存", exact: true }).isDisabled(), "切回原来的认证方式后算没有改动：刚填的密钥已经清掉");
    await drawer().getByLabel("描述", { exact: true }).fill("改了描述");
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await gone("drawer");
    const saved = (await bootstrap()).resources.find((r) => r.name === "假 MCP");
    check(saved.hasSecret === false && saved.data.auth === "none" && saved.data.description === "改了描述", "保存后没有把刚才填过的密钥存进去");

    // 查看者：MCP 页只读，工具页的勾选框只读
    await becomeRole("viewer");
    await open("#/connections/mcp");
    await note("只有工作空间所有者可以修改连接").waitFor();
    check((await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).count()) === 0, "查看者看不到「添加 MCP 服务」");
    await plain.getByRole("button", { name: "更多操作 · 假 MCP" }).click();
    await page.getByRole("menuitem", { name: "查看工具", exact: true }).click();
    const box = drawer().getByRole("checkbox", { name: "lookup_campaign" });
    check((await box.getAttribute("aria-disabled")) === "true" && (await box.getAttribute("aria-checked")) === "true", "查看者看到的勾选框只读");
    await box.dispatchEvent("click");
    check((await box.getAttribute("aria-checked")) === "true", "查看者点勾选框不会改值");
    await shot("查看者-工具页");
  },
  { mock: true },
);
```

Run: `node /tmp/m3-browser/t3.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t3/`。

- [ ] **Step 14：提交**

```bash
FILES="src/app/mcpStatus.ts src/features/connections/model.ts src/features/connections/McpToolsPanel.tsx src/features/connections/useConnectionActions.ts src/features/connections/ConnectionDrawer.tsx src/features/connections/ConnectionsTab.tsx src/features/connections/ConnectionsPage.tsx src/app/RouteView.tsx src/features/agents/capabilities.ts tests/agent-capabilities.test.ts tests/connections-mcp.test.ts"
git add $FILES
git commit -m "feat(connections): MCP Tab——连接测试与保存并测试（新建后就地换成这一条）、抽屉工具页（新发现默认不勾选、满 60 禁用）、OAuth 待授权/待确认/已授权三态与授权页链接；MCP 状态与工具计数抽成 mcpStatus，Agent 编辑器同用

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 4：「Skills」Tab——列表、搜索、上传弹窗（拖放、上传前提示限制）、480px 抽屉（下拉选文件、单文件下载、信息），接入 `#/connections/skills`

**Files:**
- Create: `src/features/connections/skills/skills.ts`, `SkillsTab.tsx`, `SkillDrawer.tsx`, `SkillUploadDialog.tsx`
- Modify（只改几行）：`src/features/connections/ConnectionsPage.tsx`、`src/app/RouteView.tsx`
- Test: `tests/connections-skills.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `PermissionNote`、`ConfirmDialog`（`blockedReason`）、`agentsUsing` / `usageText` / `inUseReason`；Task 2 的 `ResourceRow`、`Pill`；`api` / `del` / `download` / `post`（`src/api.ts`，`download(path, filename)` 在 `:32`）；`canEdit`；`SkillConfig`（`shared/types.ts:54-68`）；M0 的 `Drawer`（默认宽 480）、`Tabs*`、`Skeleton`、`Dialog*`；Task 1 的 `Pick`；`formatKB`、`formatTime`。
- Produces：
  - `skills.ts`：`MAX_UPLOAD_BYTES = 4 MB`、`UPLOAD_LIMITS: string[]`、`checkSkillFile({ name, size }): string | null`、`bytesToBase64(bytes: Uint8Array): string`（8192 字节一块）、`SkillFile`、`sortedFiles(files)`（SKILL.md 在最前）、`fileKind({ type }): "text" | "image" | "binary"`（裁定 M3-14）、`baseName(path)`、`hasScripts(files)`、`skillPills(skill): Pill[]`、`filterSkills(list, query)`。
  - `SkillsTab({ data, refresh })`、`SkillDrawer({ skill, usedBy: string[], onClose })`（480px；「文件」页上方是 `Pick`"选择文件"，裁定 M3-13）、`SkillUploadDialog({ open, onClose, onUploaded })`。

- [ ] **Step 1：写失败测试 `tests/connections-skills.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_UPLOAD_BYTES, baseName, bytesToBase64, checkSkillFile, fileKind, filterSkills, skillPills, sortedFiles } from "../src/features/connections/skills/skills.ts";

const res = (id: string, kind: string, name: string, data: any = {}) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 2 }) as any;

test("checkSkillFile：只收 .md / .zip，4 MB 以内（基线 §4 的前端预检）", () => {
  assert.equal(checkSkillFile({ name: "SKILL.md", size: 10 }), null);
  assert.equal(checkSkillFile({ name: "pack.ZIP", size: MAX_UPLOAD_BYTES }), null);
  assert.equal(checkSkillFile({ name: "pack.zip", size: MAX_UPLOAD_BYTES + 1 }), "上传文件不能超过 4 MB");
  assert.equal(checkSkillFile({ name: "a.txt", size: 1 }), "只能上传 SKILL.md（.md）或 ZIP 技能包（.zip）");
  assert.equal(checkSkillFile({ name: "SKILL.md", size: 0 }), "文件是空的");
});

test("bytesToBase64：按 8192 字节分块，大文件不会爆栈，结果与 Buffer 一致", () => {
  const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
});

test("sortedFiles / fileKind / baseName", () => {
  const files = [
    { path: "scripts/run.py", size: 1, type: "text/plain" },
    { path: "assets/logo.png", size: 1, type: "image/png" },
    { path: "SKILL.md", size: 1, type: "text/plain" },
    { path: "references/data.xlsx", size: 1, type: "application/octet-stream" },
  ];
  assert.deepEqual(sortedFiles(files).map((f) => f.path), ["SKILL.md", "assets/logo.png", "references/data.xlsx", "scripts/run.py"]);
  assert.deepEqual(files.map(fileKind), ["text", "image", "text", "binary"]);
  assert.equal(baseName("references/data.xlsx"), "data.xlsx");
});

test("skillPills：版本号等宽、文件数、含脚本时警示", () => {
  const skill = res("s1", "skill", "landing-page-diagnosis", { version: "1.0", description: "d", files: [{ path: "SKILL.md" }, { path: "scripts/a.py" }] });
  assert.deepEqual(skillPills(skill).map((p) => [p.tone, p.label, !!p.mono]), [
    ["neutral", "v1.0", true],
    ["neutral", "2 个文件", false],
    ["warn", "含脚本", false],
  ]);
  assert.deepEqual(filterSkills([skill], "LANDING").length, 1);
  assert.deepEqual(filterSkills([skill], "没有").length, 0);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/connections-skills.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/connections/skills/skills.ts'`。

- [ ] **Step 3：新建 `src/features/connections/skills/skills.ts`**

```ts
import type { Resource, SkillConfig } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";

/** 上传前就告诉用户的服务端限制（server/skills.ts，spec §10.3「服务端的限制条件在上传前就提示给用户」）。 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const UPLOAD_LIMITS = [
  "SKILL.md 或 ZIP，上传文件最大 4 MB",
  "解压后单个文件不超过 1 MB，整个技能包不超过 8 MB，最多 80 个文件",
  "必须恰好有一个 SKILL.md（不超过 120 KB、UTF-8 编码），以 YAML frontmatter 开头",
  "ZIP 里的目录名要与 frontmatter 的 name 一致；name 为 1–64 位小写字母、数字和连字符，description 为 1–1024 字",
  "同名技能不能覆盖：先在使用它的 Agent 里解除绑定，删除旧技能，再重新上传",
];

/** 前端预检（基线 §4）：只收 .md / .zip，不超过 4 MB。通过时返回 null。 */
export function checkSkillFile(file: { name: string; size: number }): string | null {
  if (!/\.(md|zip)$/i.test(file.name)) return "只能上传 SKILL.md（.md）或 ZIP 技能包（.zip）";
  if (file.size > MAX_UPLOAD_BYTES) return "上传文件不能超过 4 MB";
  if (file.size === 0) return "文件是空的";
  return null;
}

/** 按 8192 字节一块转 base64（与旧 Resources.tsx 相同，避免 String.fromCharCode(...大数组) 爆栈）。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export type SkillFile = SkillConfig["files"][number];

/** 文件列表：SKILL.md 排第一，其余按路径排序（目录内的文件跟着目录走）。 */
export function sortedFiles(files: SkillFile[]): SkillFile[] {
  return [...files].sort((a, b) => (a.path === "SKILL.md" ? -1 : b.path === "SKILL.md" ? 1 : a.path.localeCompare(b.path)));
}

/**
 * 预览方式：文本读内容；图片显示"图片资源，请下载查看"（spec §10.3）；其他二进制文件不去读——服务端会把字节按 UTF-8
 * 解出来，得到一堆乱码（server/api.ts 的 /skills/:id/content，裁定 M3-14）。
 */
export function fileKind(file: Pick<SkillFile, "type">): "text" | "image" | "binary" {
  if (file.type.startsWith("image/")) return "image";
  return file.type === "text/plain" ? "text" : "binary";
}

export const baseName = (path: string) => path.split("/").pop() || path;
export const hasScripts = (files: SkillFile[]) => files.some((f) => f.path.startsWith("scripts/"));

export function skillPills(skill: Resource<SkillConfig>): Pill[] {
  return [
    { tone: "neutral", icon: null, label: `v${skill.data.version}`, mono: true },
    { tone: "neutral", icon: null, label: `${skill.data.files.length} 个文件` },
    ...(hasScripts(skill.data.files) ? [{ tone: "warn" as const, icon: "alert" as const, label: "含脚本" }] : []),
  ];
}

export function filterSkills(list: Resource[], query: string): Resource[] {
  const q = query.trim().toLowerCase();
  return q ? list.filter((r) => `${r.name} ${r.data?.description ?? ""}`.toLowerCase().includes(q)) : list;
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/connections-skills.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 5：新建上传弹窗、抽屉与 Tab**

```tsx
import { useState, type DragEvent } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatKB } from "@/lib/format";
import { cn } from "@/lib/utils";
import { UPLOAD_LIMITS, bytesToBase64, checkSkillFile } from "./skills";

/**
 * 上传技能（spec §10.3：一次性动作，用居中弹窗，支持拖放）。前端先查扩展名与 4 MB；按块转 base64 后 POST /skills。
 * 服务端的其余限制在选择文件前就列出来；同名技能服务端返回 409，提示原样显示（spec §17 第 10 条）。
 */
export function SkillUploadDialog({ open, onClose, onUploaded }: { open: boolean; onClose: () => void; onUploaded: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = (f: File | null | undefined) => {
    setFile(f ?? null);
    setProblem(f ? checkSkillFile(f) : null);
  };
  const reset = () => {
    setFile(null);
    setProblem(null);
    setOver(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    pick(e.dataTransfer.files?.[0]);
  };
  const submit = async () => {
    if (!file || problem) return;
    setBusy(true);
    try {
      const base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      await post("/skills", { filename: file.name, base64 });
      await onUploaded();
      toast.success("技能已导入，可以绑定给 Agent");
      reset();
      onClose();
    } catch (e) {
      toast.error(`导入技能失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v || busy) return;
        reset();
        onClose();
      }}
    >
      <DialogContent className="w-[min(560px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>上传 Agent Skill</DialogTitle>
          <DialogDescription>每次上传一个技能，支持 .md 或 .zip 文件。</DialogDescription>
        </DialogHeader>
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center transition-colors duration-120",
            over ? "border-ink bg-selected" : "border-border-strong bg-surface-2 hover:bg-hover",
          )}
        >
          <Upload className="size-6 text-ink-3" aria-hidden />
          <span className="text-ui font-medium text-ink">{file ? file.name : "把文件拖到这里，或点击选择"}</span>
          <span className="text-caption text-ink-3">{file ? formatKB(file.size) : "SKILL.md 或 ZIP · 最大 4 MB"}</span>
          <input type="file" accept=".md,.zip" aria-label="上传技能文件" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        {problem && (
          <p role="alert" className="m-0 text-ui text-err-fg">
            {problem}
          </p>
        )}
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-3">
          {UPLOAD_LIMITS.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <p className="m-0 text-caption text-ink-3">技能不能自行授予工具权限，脚本不会直接在宿主机执行。</p>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              reset();
              onClose();
            }}
          >
            取消
          </Button>
          <Button disabled={busy || !file || !!problem} onClick={() => void submit()}>
            {busy && <Spinner label="导入中" className="size-3.5" />}
            导入技能
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

```tsx
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { api, download } from "@/api";
import type { Resource, SkillConfig } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatTime } from "@/lib/format";
import { baseName, fileKind, sortedFiles } from "./skills";

type Content = { status: "loading" } | { status: "ready"; text: string } | { status: "error"; message: string };

const downloadFile = (skill: Resource, path: string) =>
  download(`/skills/${skill.id}/file?path=${encodeURIComponent(path)}`, baseName(path)).catch((e) => toast.error(`下载失败：${(e as Error).message}`));

/**
 * Skill 抽屉（spec §10.3，宽 480px）：「文件」页上方用下拉选文件，下面是内容，正文占满宽度（裁定 M3-13：480px 放不下
 * 文件列表和正文并排）；每个文件都能单独下载（GET /skills/:id/file?path=，补上的入口）。「信息」页是元信息。所有角色都能看。
 */
export function SkillDrawer({ skill, usedBy, onClose }: { skill: Resource<SkillConfig>; usedBy: string[]; onClose: () => void }) {
  const files = sortedFiles(skill.data.files);
  const [tab, setTab] = useState<"files" | "info">("files");
  const [path, setPath] = useState(files[0]?.path ?? "SKILL.md");
  const [content, setContent] = useState<Content>({ status: "loading" });
  const file = files.find((f) => f.path === path);
  const kind = file ? fileKind(file) : "text";

  useEffect(() => {
    if (kind !== "text") return;
    let live = true;
    setContent({ status: "loading" });
    api<{ content: string }>(`/skills/${skill.id}/content?path=${encodeURIComponent(path)}`)
      .then((r) => live && setContent({ status: "ready", text: r.content }))
      // 读取出错时直接显示在内容区，不弹 toast（基线 §4）
      .catch((e) => live && setContent({ status: "error", message: (e as Error).message }));
    return () => {
      live = false;
    };
  }, [skill.id, path, kind]);

  return (
    <Drawer open onClose={onClose} eyebrow="Skill" title={skill.name} description={skill.data.description} footer={<Button variant="secondary" className="ml-auto" onClick={onClose}>关闭</Button>}>
      <Tabs value={tab} onValueChange={(v) => setTab(v as "files" | "info")}>
        <TabsList aria-label="抽屉内容" className="-mx-5 mb-4 px-3">
          <TabsTrigger value="files">文件</TabsTrigger>
          <TabsTrigger value="info">信息</TabsTrigger>
        </TabsList>
        <TabsContent value="files">
          <div className="flex min-h-80 flex-col gap-2">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Pick label="选择文件" value={path} onChange={setPath} options={files.map((f) => ({ value: f.path, label: f.path }))} />
              </div>
              <Button size="sm" variant="ghost" onClick={() => void downloadFile(skill, path)}>
                <Download />
                下载
              </Button>
            </div>
            <p className="m-0 text-caption text-ink-3">共 {files.length} 个文件</p>
            {kind === "image" ? (
              <p className="m-0 rounded-md bg-surface-2 px-3 py-6 text-center text-ui text-ink-3">图片资源，请下载查看</p>
            ) : kind === "binary" ? (
              <p className="m-0 rounded-md bg-surface-2 px-3 py-6 text-center text-ui text-ink-3">二进制文件，请下载查看</p>
            ) : content.status === "loading" ? (
              <Skeleton className="h-60" aria-label="正在读取文件" />
            ) : content.status === "error" ? (
              <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                读取失败：{content.message}
              </p>
            ) : (
              <pre className="m-0 max-h-[60vh] overflow-auto rounded-md bg-surface-2 p-3 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{content.text}</pre>
            )}
          </div>
        </TabsContent>
        <TabsContent value="info">
          <dl className="m-0 grid grid-cols-[96px_1fr] gap-x-3 gap-y-2 text-ui">
            <dt className="text-ink-3">版本</dt>
            <dd className="m-0 font-mono">v{skill.data.version}</dd>
            <dt className="text-ink-3">兼容性</dt>
            <dd className="m-0">{skill.data.frontmatter?.compatibility || "无额外环境声明"}</dd>
            <dt className="text-ink-3">文件</dt>
            <dd className="m-0">{skill.data.files.length} 个</dd>
            <dt className="text-ink-3">使用它的 Agent</dt>
            <dd className="m-0">{usedBy.length ? usedBy.join("、") : "未使用"}</dd>
            <dt className="text-ink-3">导入时间</dt>
            <dd className="m-0">{formatTime(skill.createdAt)}</dd>
            <dt className="text-ink-3">摘要</dt>
            <dd className="m-0 font-mono text-caption break-all text-ink-3">{skill.data.digest}</dd>
          </dl>
        </TabsContent>
      </Tabs>
    </Drawer>
  );
}
```

```tsx
import { useEffect, useRef, useState } from "react";
import { BookOpen, Download, Upload } from "lucide-react";
import { toast } from "sonner";
import { del, download } from "@/api";
import type { Bootstrap, Resource, SkillConfig } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { ResourceRow } from "@/components/ResourceRow";
import { SkillDrawer } from "./SkillDrawer";
import { SkillUploadDialog } from "./SkillUploadDialog";
import { filterSkills, skillPills } from "./skills";

const downloadZip = (s: Resource) => download(`/skills/${s.id}/download`, `${s.name}.zip`).catch((e) => toast.error(`下载失败：${(e as Error).message}`));

/** 「Skills」Tab（spec §10.1、基线 §4）：编辑者及以上可以上传、删除；所有角色都能查看、下载、拿示例。 */
export function SkillsTab({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [viewing, setViewing] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const shown = useRef<Resource | null>(null);
  const all = data.resources.filter((r) => r.kind === "skill") as Resource<SkillConfig>[];
  const list = filterSkills(all, query) as Resource<SkillConfig>[];
  const viewed = viewing ? all.find((s) => s.id === viewing) : undefined;
  useEffect(() => {
    if (viewing && !viewed) setViewing(null);
  }, [viewing, viewed]);
  const target = deleting ?? shown.current;
  const upload = canEdit ? (
    <Button onClick={() => setUploading(true)}>
      <Upload />
      上传技能
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder="搜索技能" className="w-60" />
        <span className="ml-auto" />
        <Button variant="secondary" onClick={() => download("/skills/example", "SKILL.md").catch((e) => toast.error(`下载失败：${(e as Error).message}`))}>
          <Download />
          示例 SKILL.md
        </Button>
        {upload}
      </div>
      {!canEdit && <PermissionNote className="mx-8 mb-3">你是查看者：可以查看和下载技能；上传和删除需要编辑者或所有者权限。</PermissionNote>}
      <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">支持标准 SKILL.md 和 ZIP 技能包，保留 references/、assets/ 与 scripts/。先加载目录，再按需读取正文和资源。</p>
      {all.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="添加你的第一个 Skill"
          description={canEdit ? "将团队的分析方法、业务知识或操作规范整理为 SKILL.md，然后上传并绑定给 Agent。" : "这个工作空间还没有技能，请联系编辑者或所有者上传。"}
          action={upload ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={`没有匹配"${query.trim()}"的技能`}
          description={`换个关键词，或者清空搜索查看全部 ${all.length} 个技能。`}
          action={
            <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
              清空搜索
            </Button>
          }
        />
      ) : (
        <ul aria-label="技能" className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {list.map((s) => (
            <ResourceRow
              key={s.id}
              icon={<BookOpen />}
              name={s.name}
              description={{ text: s.data.description, tone: "muted", mono: false }}
              pills={skillPills(s)}
              usage={usageText(agentsUsing(s, data.resources).length)}
              primary={{ label: "查看", onClick: () => setViewing(s.id) }}
              menu={[
                { key: "download", label: "下载 ZIP", onSelect: () => void downloadZip(s) },
                ...(canEdit
                  ? [
                      {
                        key: "delete",
                        label: "删除",
                        destructive: true,
                        onSelect: () => {
                          shown.current = s;
                          setDeleting(s);
                        },
                      },
                    ]
                  : []),
              ]}
              menuLabel={`更多操作 · ${s.name}`}
            />
          ))}
        </ul>
      )}
      {viewed && <SkillDrawer skill={viewed} usedBy={agentsUsing(viewed, data.resources).map((a) => a.name)} onClose={() => setViewing(null)} />}
      <SkillUploadDialog open={uploading} onClose={() => setUploading(false)} onUploaded={() => refresh().catch(() => {})} />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除技能『${target?.name ?? ""}』？`}
        description="技能包文件会从本地移除，无法撤销。"
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix="删除技能失败："
        successMessage="技能已删除"
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
```

- [ ] **Step 6：`ConnectionsPage.tsx` 加上 Skills**

1. 在

```tsx
import { ConnectionsTab } from "./ConnectionsTab";
```

   之后加一行：

```tsx
import { SkillsTab } from "./skills/SkillsTab";
```

2. 把

```tsx
        {/* Skills、记忆仍由 RouteView 交给旧页面，Task 4、5 换掉 */}
        <TabsContent value={tab}>
          {(tab === "tools" || tab === "mcp") && <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />}
        </TabsContent>
```

   改为

```tsx
        {/* 记忆仍由 RouteView 交给旧页面，Task 5 换掉 */}
        <TabsContent value={tab}>
          {tab === "tools" || tab === "mcp" ? (
            <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />
          ) : (
            tab === "skills" && <SkillsTab data={data} refresh={refresh} />
          )}
        </TabsContent>
```

- [ ] **Step 7：`src/app/RouteView.tsx` 的 Skills 换新页面**

1. 把

```tsx
import { Artifacts, Memories, Skills } from "@/components/Resources";
```

   改为

```tsx
import { Artifacts, Memories } from "@/components/Resources";
```

2. 删掉：

```tsx
      if (route.tab === "skills") return legacy(<Skills {...common} />);
```

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过。

- [ ] **Step 9：浏览器实跑**

存 `/tmp/m3-browser/t4.mjs`（端口 3454）。脚本先用 `fflate`（已是依赖）在 `/tmp/m3-browser/` 下生成四个上传用的文件：`probe-kit.zip`（含图片、二进制文件和脚本）、与种子同名的 `SKILL.md`（测 409）、扩展名不对的 `notes.txt`、比 4MB 多 1 字节的 `big.zip`（测前端预检）：

```js
import { createRequire } from "node:module";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { withApp } from "/tmp/m3-browser/harness.mjs";

const require = createRequire(join(process.cwd(), "package.json"));
const { zipSync, strToU8 } = require("fflate");
const skillMd = (name) => `---\nname: ${name}\ndescription: 走查用的技能包\nmetadata:\n  version: "2.1"\n---\n# 走查\n正文`;
// 一个含图片、二进制文件和脚本的技能包
writeFileSync(
  "/tmp/m3-browser/probe-kit.zip",
  zipSync({
    "probe-kit/SKILL.md": strToU8(skillMd("probe-kit")),
    "probe-kit/assets/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    "probe-kit/references/data.xlsx": new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe]),
    "probe-kit/scripts/run.py": strToU8("print('hi')\n"),
  }),
);
writeFileSync("/tmp/m3-browser/SKILL.md", skillMd("landing-page-diagnosis"));
writeFileSync("/tmp/m3-browser/notes.txt", "not a skill");
writeFileSync("/tmp/m3-browser/big.zip", Buffer.alloc(4 * 1024 * 1024 + 1));

await withApp("t4", 3454, async ({ page, shot, check, allow, becomeRole, open, drawer, confirm, gone, note }) => {
  await open("#/connections/skills");
  const rows = page.getByRole("list", { name: "技能", exact: true }).getByRole("listitem");
  const seed = rows.filter({ hasText: "landing-page-diagnosis" });
  await seed.getByText("v1.0").waitFor();
  check(/font-mono/.test(await seed.getByText("v1.0").getAttribute("class")), "版本号用等宽字体");
  await seed.getByText("1 个 Agent 使用").waitFor();
  await shot("技能列表");

  // 示例 SKILL.md：所有角色都能下载
  const example = page.waitForEvent("download");
  await page.getByRole("button", { name: "示例 SKILL.md", exact: true }).click();
  check((await example).suggestedFilename() === "SKILL.md", "示例文件名是 SKILL.md");

  // 查看：上方下拉选文件、下面是内容；单个文件可以下载（spec §10.3 补上的入口）
  await seed.getByRole("button", { name: "查看", exact: true }).click();
  await drawer().getByText("落地页诊断").first().waitFor();
  const width = await page.locator('[data-slot="sheet-content"]').evaluate((el) => el.offsetWidth);
  check(width === 480, `Skill 抽屉宽 480（spec §10.3，裁定 M3-13，实测 ${width}）`);
  const one = page.waitForEvent("download");
  await drawer().getByRole("button", { name: "下载", exact: true }).click();
  check((await one).suggestedFilename() === "SKILL.md", "单文件下载用文件自己的名字");
  await drawer().getByRole("tab", { name: "信息" }).click();
  await drawer().getByText("落地页诊断助手").waitFor();
  await shot("技能抽屉");
  await page.keyboard.press("Escape");
  await gone("drawer");

  // 上传：前端预检（扩展名、4 MB）在发请求之前就提示
  await page.getByRole("button", { name: "上传技能", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("解压后单个文件不超过 1 MB").waitFor();
  await dialog.getByLabel("上传技能文件").setInputFiles("/tmp/m3-browser/notes.txt");
  await dialog.getByText("只能上传 SKILL.md（.md）或 ZIP 技能包（.zip）").waitFor();
  check(await dialog.getByRole("button", { name: "导入技能", exact: true }).isDisabled(), "格式不对时「导入技能」禁用");
  await dialog.getByLabel("上传技能文件").setInputFiles("/tmp/m3-browser/big.zip");
  await dialog.getByText("上传文件不能超过 4 MB").waitFor();
  // 拖放区域
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["---\nname: dropped\ndescription: d\n---\nbody"], "SKILL.md"));
    document.querySelector('label:has(input[aria-label="上传技能文件"])').dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await dialog.getByText("SKILL.md", { exact: true }).waitFor();
  check(!(await dialog.getByRole("button", { name: "导入技能", exact: true }).isDisabled()), "拖进来的文件通过预检");
  // 同名技能：服务端 409，提示原样显示，弹窗不关
  await dialog.getByLabel("上传技能文件").setInputFiles("/tmp/m3-browser/SKILL.md");
  allow.http = true;
  await dialog.getByRole("button", { name: "导入技能", exact: true }).click();
  await page.getByText("导入技能失败：已有同名技能。请先移除旧版本，或使用新的技能名称").waitFor();
  allow.http = false;
  check(await dialog.isVisible(), "409 后上传弹窗保持打开");
  await dialog.getByLabel("上传技能文件").setInputFiles("/tmp/m3-browser/probe-kit.zip");
  await dialog.getByRole("button", { name: "导入技能", exact: true }).click();
  await page.getByText("技能已导入，可以绑定给 Agent").waitFor();
  await gone("dialog");
  const kit = rows.filter({ hasText: "probe-kit" });
  await kit.getByText("含脚本").waitFor();
  await kit.getByText("v2.1").waitFor();

  // 图片与二进制文件不读内容，给下载
  await kit.getByRole("button", { name: "查看", exact: true }).click();
  await drawer().getByRole("combobox", { name: "选择文件" }).click();
  await page.getByRole("option", { name: "assets/logo.png", exact: true }).click();
  await drawer().getByText("图片资源，请下载查看").waitFor();
  await drawer().getByRole("combobox", { name: "选择文件" }).click();
  await page.getByRole("option", { name: "references/data.xlsx", exact: true }).click();
  await drawer().getByText("二进制文件，请下载查看").waitFor();
  const bin = page.waitForEvent("download");
  await drawer().getByRole("button", { name: "下载", exact: true }).click();
  check((await bin).suggestedFilename() === "data.xlsx", "二进制文件下载名是 data.xlsx");
  await drawer().getByRole("combobox", { name: "选择文件" }).click();
  await page.getByRole("option", { name: "scripts/run.py", exact: true }).click();
  await drawer().getByText("print('hi')").waitFor();
  await shot("技能包文件");
  await page.keyboard.press("Escape");
  await gone("drawer");

  // 删除：被使用的不能删；没被使用的删掉后有提示
  await seed.getByRole("button", { name: "更多操作 · landing-page-diagnosis" }).click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await confirm().getByText("「落地页诊断助手」还在使用它").waitFor();
  check(await confirm().getByRole("button", { name: "确认删除", exact: true }).isDisabled(), "被使用的技能不能删");
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  await kit.getByRole("button", { name: "更多操作 · probe-kit" }).click();
  await page.getByRole("menuitem", { name: "删除", exact: true }).click();
  await confirm().getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("技能已删除").waitFor();

  // 查看者：能看、能下载，不能上传和删除
  await becomeRole("viewer");
  await open("#/connections/skills");
  await note("你是查看者：可以查看和下载技能").waitFor();
  check((await page.getByRole("button", { name: "上传技能", exact: true }).count()) === 0, "查看者看不到「上传技能」");
  await seed.getByRole("button", { name: "更多操作 · landing-page-diagnosis" }).click();
  check((await page.getByRole("menuitem").allInnerTexts()).join() === "下载 ZIP", "查看者的菜单只有「下载 ZIP」");
  await shot("查看者");
});
```

Run: `node /tmp/m3-browser/t4.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t4/`。

- [ ] **Step 10：提交**

```bash
FILES="src/features/connections/skills/skills.ts src/features/connections/skills/SkillsTab.tsx src/features/connections/skills/SkillDrawer.tsx src/features/connections/skills/SkillUploadDialog.tsx src/features/connections/ConnectionsPage.tsx src/app/RouteView.tsx tests/connections-skills.test.ts"
git add $FILES
git commit -m "feat(connections): Skills Tab——搜索、拖放上传与上传前的限制说明、480px 抽屉的文件下拉与单文件下载、二进制文件不再显示乱码、被使用时不能删

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 5：「记忆」Tab——卡片网格、范围筛选、6 行折叠、立即生效的开关、抽屉表单（保留 source），接入 `#/connections/memory`

**Files:**
- Create: `src/features/connections/memory/memory.ts`, `MemoryCard.tsx`, `MemoryDrawer.tsx`, `MemoryTab.tsx`
- Modify（只改几行）：`src/features/connections/ConnectionsPage.tsx`（改完就是最终版本）、`src/app/RouteView.tsx`
- Test: `tests/connections-memory.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `FilterChips`、`FormRow`、`Pick`、`PermissionNote`、`useDiscardGuard`、`ConfirmDialog`；`put` / `post` / `del`；`canEdit`；M0 的 `Drawer`、`Switch`、`StatusPill`、`SearchInput`、`EmptyState`。
- Produces：
  - `memory.ts`：`MemoryScopeFilter = "all" | "workspace" | \`agent:${string}\``、`memoryFilterOptions(memories, agents)`（全部、工作空间共享、有记忆的各个 Agent）、`filterMemories(memories, filter, query)`、`memoryScopeLabel(m, resources)`、`memorySourceLabel(m)`、`MemoryDraft = { name; content; scope: "workspace" | "agent"; agentId }`、`memoryDraftFrom(r | null, agents)`、`validateMemory(d, agents)`、`toMemoryPayload(d, original | null)`（编辑时保留 `enabled`、`source`，裁定 M3-12）。
  - `MemoryCard({ name, content, enabled, scopeLabel, sourceLabel, updatedAt, canEdit, toggling, onToggle, onEdit, onDelete })`、`MemoryDrawer({ memory, agents, refresh, onClose })`、`MemoryTab({ data, refresh })`。

- [ ] **Step 1：写失败测试 `tests/connections-memory.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  filterMemories,
  memoryDraftFrom,
  memoryFilterOptions,
  memoryScopeLabel,
  memorySourceLabel,
  toMemoryPayload,
  validateMemory,
} from "../src/features/connections/memory/memory.ts";
import { MemoryCard } from "../src/features/connections/memory/MemoryCard.tsx";

const res = (id: string, kind: string, name: string, data: any = {}) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 2 }) as any;

const agents = [res("a1", "agent", "落地页诊断助手"), res("a2", "agent", "周报生成器")];
const memories = [
  res("m1", "memory", "品牌背景", { content: "我们是 B2B", scope: "workspace", agentId: "", enabled: true, source: "manual" }),
  res("m2", "memory", "指标口径", { content: "转化率 = 下单 / 访问", scope: "agent", agentId: "a1", enabled: false, source: "agent" }),
];

test("memoryFilterOptions：全部、工作空间共享、有记忆的各个 Agent（spec §10.6）", () => {
  assert.deepEqual(memoryFilterOptions(memories, agents), [
    { value: "all", label: "全部", count: 2 },
    { value: "workspace", label: "工作空间共享", count: 1 },
    { value: "agent:a1", label: "落地页诊断助手", count: 1 },
  ]);
});

test("filterMemories：按范围和关键词（标题 + 正文）", () => {
  assert.deepEqual(filterMemories(memories, "workspace", "").map((m) => m.id), ["m1"]);
  assert.deepEqual(filterMemories(memories, "agent:a1", "").map((m) => m.id), ["m2"]);
  assert.deepEqual(filterMemories(memories, "all", "下单").map((m) => m.id), ["m2"]);
});

test("memoryScopeLabel / memorySourceLabel", () => {
  assert.equal(memoryScopeLabel(memories[0], agents), "工作空间共享");
  assert.equal(memoryScopeLabel(memories[1], agents), "落地页诊断助手");
  assert.equal(memoryScopeLabel(res("m3", "memory", "x", { scope: "agent", agentId: "gone" }), agents), "Agent 专属");
  assert.equal(memorySourceLabel(memories[1]), "Agent 保存");
});

test("validateMemory：标题 ≤80、内容 1–10000、选 Agent 时 Agent 必须存在", () => {
  const d = memoryDraftFrom(null, agents);
  assert.equal(d.agentId, "a1");
  assert.deepEqual(Object.keys(validateMemory(d, agents)).sort(), ["content", "name"]);
  assert.deepEqual(validateMemory({ ...d, name: "x", content: "y", scope: "agent", agentId: "gone" }, agents), { agentId: "请选择一个 Agent" });
  assert.equal(validateMemory({ ...d, name: "x", content: "y", scope: "agent" }, []).agentId, "还没有 Agent，只能保存为工作空间共享");
  assert.equal(validateMemory({ ...d, name: "x", content: "y".repeat(10001) }, agents).content, "内容最多 10000 个字");
});

test("toMemoryPayload：编辑时保留 enabled 与 source（裁定 M3-12）；工作空间共享不带 agentId", () => {
  const body = toMemoryPayload({ ...memoryDraftFrom(memories[1], agents), content: "改过的口径" }, memories[1]);
  assert.deepEqual(body, { kind: "memory", name: "指标口径", data: { content: "改过的口径", scope: "agent", agentId: "a1", enabled: false, source: "agent" } });
  const fresh = toMemoryPayload({ name: " 新记忆 ", content: "c", scope: "workspace", agentId: "a1" }, null);
  assert.deepEqual(fresh.data, { content: "c", scope: "workspace", agentId: "", enabled: true, source: "manual" });
  assert.equal(fresh.name, "新记忆");
});

const card = (over: any = {}) =>
  renderToStaticMarkup(
    h(MemoryCard, {
      name: "品牌背景",
      content: "我们是 B2B",
      enabled: true,
      scopeLabel: "工作空间共享",
      sourceLabel: "手动添加",
      updatedAt: 1,
      canEdit: true,
      toggling: false,
      onToggle() {},
      onEdit() {},
      onDelete() {},
      ...over,
    }),
  );

test("MemoryCard（可编辑）：开关、编辑、删除；正文先按 6 行截断", () => {
  const html = card();
  assert.match(html, /role="switch"[^>]*aria-checked="true"/);
  assert.match(html, /aria-label="启用 品牌背景"/);
  assert.match(html, /aria-label="编辑 品牌背景"/);
  assert.match(html, /aria-label="删除 品牌背景"/);
  assert.match(html, /line-clamp-6/);
});

test("MemoryCard（查看者）：没有开关和编辑删除，显示启用状态", () => {
  const html = card({ canEdit: false, enabled: false });
  assert.doesNotMatch(html, /role="switch"/);
  assert.doesNotMatch(html, /编辑 品牌背景|删除 品牌背景/);
  assert.match(html, />已停用</);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/connections-memory.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/connections/memory/memory.ts'`。

- [ ] **Step 3：新建 `src/features/connections/memory/memory.ts` 与 `MemoryCard.tsx`**

```ts
import type { Resource } from "../../../../shared/types";

/** 记忆页（spec §10.6、基线 §4）的纯函数：筛选、标签、表单。 */
export type MemoryScopeFilter = "all" | "workspace" | `agent:${string}`;

export function memoryFilterOptions(memories: Resource[], agents: Resource[]): { value: MemoryScopeFilter; label: string; count: number }[] {
  const byAgent = agents
    .map((a) => ({ value: `agent:${a.id}` as const, label: a.name, count: memories.filter((m) => m.data?.scope === "agent" && m.data?.agentId === a.id).length }))
    .filter((o) => o.count > 0);
  return [
    { value: "all", label: "全部", count: memories.length },
    { value: "workspace", label: "工作空间共享", count: memories.filter((m) => m.data?.scope !== "agent").length },
    ...byAgent,
  ];
}

export function filterMemories(memories: Resource[], filter: MemoryScopeFilter, query: string): Resource[] {
  const q = query.trim().toLowerCase();
  return memories.filter((m) => {
    if (filter === "workspace" && m.data?.scope === "agent") return false;
    if (filter.startsWith("agent:") && !(m.data?.scope === "agent" && m.data?.agentId === filter.slice(6))) return false;
    return !q || `${m.name} ${m.data?.content ?? ""}`.toLowerCase().includes(q);
  });
}

export function memoryScopeLabel(m: Resource, resources: Resource[]): string {
  if (m.data?.scope !== "agent") return "工作空间共享";
  return resources.find((a) => a.kind === "agent" && a.id === m.data?.agentId)?.name ?? "Agent 专属";
}
export const memorySourceLabel = (m: Resource) => (m.data?.source === "agent" ? "Agent 保存" : "手动添加");

export type MemoryDraft = { name: string; content: string; scope: "workspace" | "agent"; agentId: string };
export type MemoryErrors = Partial<Record<keyof MemoryDraft, string>>;

export function memoryDraftFrom(r: Resource | null, agents: Resource[]): MemoryDraft {
  return {
    name: r?.name ?? "",
    content: r?.data?.content ?? "",
    scope: r?.data?.scope === "agent" ? "agent" : "workspace",
    agentId: r?.data?.agentId || agents[0]?.id || "",
  };
}

export function validateMemory(d: MemoryDraft, agents: Resource[]): MemoryErrors {
  const e: MemoryErrors = {};
  if (!d.name.trim()) e.name = "请输入标题";
  else if (d.name.trim().length > 80) e.name = "标题最多 80 个字";
  if (!d.content.trim()) e.content = "请填写内容";
  else if (d.content.length > 10000) e.content = "内容最多 10000 个字";
  if (d.scope === "agent" && !agents.some((a) => a.id === d.agentId)) e.agentId = agents.length ? "请选择一个 Agent" : "还没有 Agent，只能保存为工作空间共享";
  return e;
}

/**
 * 保存请求体。编辑时保留原来的 enabled 和 source：旧表单把 source 一律写成 manual（基线 §4 ⚠），
 * Agent 保存的记忆被人改一次就变成"手动添加"，这里不再这样做（裁定 M3-12）。
 */
export function toMemoryPayload(d: MemoryDraft, original: Resource | null) {
  return {
    kind: "memory" as const,
    name: d.name.trim(),
    data: {
      content: d.content,
      scope: d.scope,
      agentId: d.scope === "agent" ? d.agentId : "",
      enabled: original?.data?.enabled ?? true,
      source: original?.data?.source ?? "manual",
    },
  };
}
```

```tsx
import { useLayoutEffect, useRef, useState } from "react";
import { Brain, Pencil, Trash2 } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * 记忆卡片（spec §10.6）：卡片头的启用开关立即生效；正文超过 6 行时折叠，可以展开。
 * 是否超过 6 行用渲染后的实际高度判断（先按 6 行截断，scrollHeight 比 clientHeight 高就说明被截掉了）。
 * 查看者看不到开关和编辑、删除，改为显示"已启用 / 已停用"（spec §14.1 规则 1）。
 */
export function MemoryCard({
  name,
  content,
  enabled,
  scopeLabel,
  sourceLabel,
  updatedAt,
  canEdit,
  toggling,
  onToggle,
  onEdit,
  onDelete,
}: {
  name: string;
  content: string;
  enabled: boolean;
  scopeLabel: string;
  sourceLabel: string;
  updatedAt: number;
  canEdit: boolean;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const body = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [content, expanded]);
  return (
    <article role="listitem" aria-label={name} className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
      <header className="flex items-center gap-2">
        <Brain className="size-4 shrink-0 text-ink-3" aria-hidden />
        <h3 className="m-0 min-w-0 flex-1 truncate text-ui font-semibold text-ink">{name}</h3>
        {canEdit ? (
          <Switch aria-label={`启用 ${name}`} checked={enabled} disabled={toggling} onCheckedChange={onToggle} />
        ) : (
          <StatusPill tone={enabled ? "ok" : "neutral"} icon={null}>
            {enabled ? "已启用" : "已停用"}
          </StatusPill>
        )}
      </header>
      <p ref={body} className={cn("m-0 text-ui break-words whitespace-pre-wrap text-ink-2", !expanded && "line-clamp-6")}>
        {content}
      </p>
      {(overflows || expanded) && (
        <Button variant="link" size="sm" className="self-start" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "收起" : "展开全文"}
        </Button>
      )}
      <div className="flex flex-wrap gap-1.5">
        <StatusPill tone="neutral" icon={null}>
          {scopeLabel}
        </StatusPill>
        <StatusPill tone="neutral" icon={null}>
          {sourceLabel}
        </StatusPill>
      </div>
      <footer className="flex items-center gap-1 border-t border-divider pt-2">
        <span className="flex-1 text-caption text-ink-3">{formatTime(updatedAt)}</span>
        {canEdit && (
          <>
            <Button size="icon-sm" variant="ghost" aria-label={`编辑 ${name}`} onClick={onEdit}>
              <Pencil />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={`删除 ${name}`} onClick={onDelete}>
              <Trash2 />
            </Button>
          </>
        )}
      </footer>
    </article>
  );
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/connections-memory.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 5：新建 `MemoryDrawer.tsx` 与 `MemoryTab.tsx`**

```tsx
import { useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { memoryDraftFrom, toMemoryPayload, validateMemory } from "./memory";

/** 新建 / 编辑记忆（spec §10.3：记忆的抽屉是一张表单，不分页）。字段与限制同基线 §4：标题 ≤80，内容 1–10000，选 Agent 时要再选一个 Agent。 */
export function MemoryDrawer({ memory, agents, refresh, onClose }: { memory: Resource | null; agents: Resource[]; refresh: () => Promise<void>; onClose: () => void }) {
  const [base] = useState(() => memoryDraftFrom(memory, agents));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateMemory(draft, agents);
  const errors = tried ? all : {};
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const save = async () => {
    setTried(true);
    const first = (["name", "content", "agentId"] as const).find((k) => all[k]);
    if (first) {
      document.getElementById(`memory-${first}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const body = toMemoryPayload(draft, memory);
      if (memory) await put(`/resources/${memory.id}`, body);
      else await post("/resources", body);
      await refresh().catch(() => {});
      toast.success("记忆已保存");
      onClose();
    } catch (e) {
      toast.error(`保存记忆失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={saving}
        eyebrow="记忆"
        title={memory ? memory.name : "添加记忆"}
        footer={
          <div className="flex w-full items-center justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              取消
            </Button>
            <Button type="submit" form="memory-form" disabled={saving || (!!memory && !dirty)}>
              {saving && <Spinner label="保存中" className="size-3.5" />}
              保存
            </Button>
          </div>
        }
      >
        <form
          id="memory-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <FormRow id="memory-name" label="标题" error={errors.name} counter={`${draft.name.length} / 80`}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => set("name", e.target.value)} placeholder="例如：品牌与目标受众" />}
          </FormRow>
          <FormRow id="memory-content" label="内容" help="记录确定的业务事实，避免保存密码、Token 或其他凭证。" error={errors.content} counter={`${draft.content.length} / 10000`}>
            {(a) => <Textarea {...a} rows={8} value={draft.content} onChange={(e) => set("content", e.target.value)} />}
          </FormRow>
          <FormRow id="memory-scope" label="适用范围">
            {(a) => (
              <Pick
                {...a}
                label="适用范围"
                value={draft.scope}
                onChange={(v) => set("scope", v as "workspace" | "agent")}
                options={[
                  { value: "workspace", label: "工作空间共享" },
                  { value: "agent", label: "指定 Agent" },
                ]}
              />
            )}
          </FormRow>
          {draft.scope === "agent" && (
            <FormRow id="memory-agentId" label="选择 Agent" error={errors.agentId}>
              {(a) => <Pick {...a} label="选择 Agent" value={draft.agentId} onChange={(v) => set("agentId", v)} options={agents.map((g) => ({ value: g.id, label: g.name }))} />}
            </FormRow>
          )}
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

```tsx
import { useEffect, useRef, useState } from "react";
import { Brain, Plus } from "lucide-react";
import { toast } from "sonner";
import { del, put } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PermissionNote } from "@/components/PermissionNote";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { MemoryCard } from "./MemoryCard";
import { MemoryDrawer } from "./MemoryDrawer";
import { filterMemories, memoryFilterOptions, memoryScopeLabel, memorySourceLabel, type MemoryScopeFilter } from "./memory";

/** 「记忆」Tab（spec §10.6、基线 §4）：卡片网格 + 范围筛选；编辑者及以上可以增删改和启停。 */
export function MemoryTab({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<MemoryScopeFilter>("all");
  const [editing, setEditing] = useState<{ id: string | null } | null>(null);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const [toggling, setToggling] = useState<Record<string, boolean>>({});
  const shown = useRef<Resource | null>(null);
  const memories = data.resources.filter((r) => r.kind === "memory");
  const agents = data.resources.filter((r) => r.kind === "agent");
  const options = memoryFilterOptions(memories, agents);
  // 选中的 Agent 已经没有记忆了（刚删掉最后一条）：回到"全部"
  useEffect(() => {
    if (!options.some((o) => o.value === scope)) setScope("all");
  }, [options, scope]);
  const list = filterMemories(memories, scope, query);
  const editingMemory = editing?.id ? (memories.find((m) => m.id === editing.id) ?? null) : null;
  const target = deleting ?? shown.current;

  const toggle = async (m: Resource, enabled: boolean) => {
    setToggling((t) => ({ ...t, [m.id]: true }));
    try {
      // 立即生效，成功时不提示（基线 §4）
      await put(`/resources/${m.id}`, { kind: "memory", name: m.name, data: { ...m.data, enabled } });
      await refresh().catch(() => {});
    } catch (e) {
      toast.error(`切换失败：${(e as Error).message}`);
    } finally {
      setToggling(({ [m.id]: _done, ...rest }) => rest);
    }
  };

  const add = canEdit ? (
    <Button onClick={() => setEditing({ id: null })}>
      <Plus />
      添加记忆
    </Button>
  ) : null;

  return (
    <>
      <div className="flex items-center gap-2 px-8 pt-4 pb-3">
        <SearchInput value={query} onChange={setQuery} placeholder="搜索记忆" className="w-60" />
        <span className="ml-auto" />
        {add}
      </div>
      {!canEdit && <PermissionNote className="mx-8 mb-3">你是查看者：可以查看记忆；添加、修改、启停和删除需要编辑者或所有者权限。</PermissionNote>}
      <p className="mx-8 mt-0 mb-3 text-caption text-ink-3">工作空间记忆可被当前工作空间的 Agent 使用；专属记忆仅对指定 Agent 生效。</p>
      {memories.length > 0 && (
        <div className="mx-8 mb-3">
          <FilterChips aria-label="按适用范围筛选" value={scope} onChange={setScope} options={options} />
        </div>
      )}
      {memories.length === 0 ? (
        <EmptyState
          icon={Brain}
          title="还没有长期记忆"
          description="添加品牌背景、指标口径、目标受众或输出偏好。会话历史会单独保存，不会自动变成长期记忆。"
          action={add ?? undefined}
        />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={query.trim() ? `没有匹配"${query.trim()}"的记忆` : "这个范围里还没有记忆"}
          description={query.trim() ? `换个关键词，或者清空搜索查看全部 ${memories.length} 条记忆。` : undefined}
          action={
            query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                清空搜索
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div aria-label="记忆" role="list" className="mx-8 mb-6 grid grid-cols-3 gap-3">
          {list.map((m) => (
            <MemoryCard
              key={m.id}
              name={m.name}
              content={m.data?.content ?? ""}
              enabled={m.data?.enabled !== false}
              scopeLabel={memoryScopeLabel(m, data.resources)}
              sourceLabel={memorySourceLabel(m)}
              updatedAt={m.updatedAt}
              canEdit={canEdit}
              toggling={!!toggling[m.id]}
              onToggle={(v) => void toggle(m, v)}
              onEdit={() => setEditing({ id: m.id })}
              onDelete={() => {
                shown.current = m;
                setDeleting(m);
              }}
            />
          ))}
        </div>
      )}
      {editing && <MemoryDrawer key={editing.id ?? "new"} memory={editingMemory} agents={agents} refresh={refresh} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除记忆『${target?.name ?? ""}』？`}
        description="删除后将不再注入新的运行。已经存在的历史会话不会被重写。"
        errorPrefix="删除记忆失败："
        successMessage="记忆已删除"
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
```

- [ ] **Step 6：`ConnectionsPage.tsx` 接上记忆**

1. 在

```tsx
import { ConnectionsTab } from "./ConnectionsTab";
```

   之后加一行：

```tsx
import { MemoryTab } from "./memory/MemoryTab";
```

2. 把

```tsx
        {/* 记忆仍由 RouteView 交给旧页面，Task 5 换掉 */}
        <TabsContent value={tab}>
          {tab === "tools" || tab === "mcp" ? (
            <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />
          ) : (
            tab === "skills" && <SkillsTab data={data} refresh={refresh} />
          )}
        </TabsContent>
```

   改为

```tsx
        <TabsContent value={tab}>
          {tab === "tools" || tab === "mcp" ? (
            <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />
          ) : tab === "skills" ? (
            <SkillsTab data={data} refresh={refresh} />
          ) : (
            <MemoryTab data={data} refresh={refresh} />
          )}
        </TabsContent>
```

改完的完整内容应当是：

```tsx
import type { Bootstrap } from "../../../shared/types";
import { CONNECTION_TABS, type ConnectionTab } from "@/app/routes";
import { go } from "@/app/useRoute";
import { PageHeader } from "@/components/PageHeader";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionsTab } from "./ConnectionsTab";
import { MemoryTab } from "./memory/MemoryTab";
import { SkillsTab } from "./skills/SkillsTab";
import { TAB_LABEL, tabCounts } from "./model";

/** 连接与能力 #/connections/:tab（spec §10.1）：衬线页头、四个带总数的 Tab；切换 Tab 就是切换路由。 */
export function ConnectionsPage({ tab, data, refresh }: { tab: ConnectionTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const counts = tabCounts(data.resources);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader title="连接与能力" description="Agent 能调用的外部能力。绑定到 Agent 后才会生效。" className="pb-2" />
      <Tabs value={tab} onValueChange={(v) => go({ name: "connections", tab: v as ConnectionTab })}>
        <TabsList aria-label="连接类型" className="px-6">
          {CONNECTION_TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {TAB_LABEL[t]}
              <span className="text-micro tabular-nums text-ink-4">{counts[t]}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={tab}>
          {tab === "tools" || tab === "mcp" ? (
            <ConnectionsTab key={tab} kind={tab === "tools" ? "tool" : "mcp"} data={data} refresh={refresh} />
          ) : tab === "skills" ? (
            <SkillsTab data={data} refresh={refresh} />
          ) : (
            <MemoryTab data={data} refresh={refresh} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
```

- [ ] **Step 7：`src/app/RouteView.tsx` 的记忆换新页面**

1. 把

```tsx
import { Artifacts, Memories } from "@/components/Resources";
```

   改为

```tsx
import { Artifacts } from "@/components/Resources";
```

2. 删掉：

```tsx
      if (route.tab === "memory") return legacy(<Memories {...common} />);
```

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过。

- [ ] **Step 9：浏览器实跑**

存 `/tmp/m3-browser/t5.mjs`（端口 3455）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp("t5", 3455, async ({ page, api, shot, check, becomeRole, bootstrap, open, drawer, confirm, gone, note }) => {
  await open("#/connections/memory");
  await page.getByRole("heading", { name: "还没有长期记忆" }).waitFor();

  // 新建：必填校验、保存
  await page.getByRole("button", { name: "添加记忆", exact: true }).first().click();
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await drawer().getByText("请输入标题").waitFor();
  await drawer().getByText("请填写内容").waitFor();
  await drawer().getByLabel("标题", { exact: true }).fill("品牌背景");
  await drawer().getByLabel("内容", { exact: true }).fill("我们是 B2B 营销团队。");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("记忆已保存").waitFor();
  await gone("drawer");
  const cards = page.getByRole("list", { name: "记忆" }).getByRole("listitem");
  const brand = cards.filter({ hasText: "品牌背景" });
  await brand.getByText("工作空间共享").waitFor();
  await brand.getByText("手动添加").waitFor();

  // Agent 保存的专属记忆，正文 10 行：筛选、折叠
  const agent = (await bootstrap()).resources.find((r) => r.kind === "agent");
  const long = Array.from({ length: 10 }, (_, i) => `第 ${i + 1} 条口径：转化率 = 下单 / 访问`).join("\n");
  await api("POST", "/resources", { kind: "memory", name: "指标口径", data: { content: long, scope: "agent", agentId: agent.id, enabled: true, source: "agent" } });
  await open("#/connections/memory");
  const chips = page.getByRole("radiogroup", { name: "按适用范围筛选" });
  check((await chips.getByRole("radio").allInnerTexts()).map((t) => t.replace(/\s+/g, "")).join("|") === "全部2|工作空间共享1|落地页诊断助手1", "筛选：全部、工作空间共享、各个 Agent（带数量）");
  await chips.getByRole("radio", { name: /落地页诊断助手/ }).click();
  check((await cards.count()) === 1, "按 Agent 筛选后只剩专属记忆");
  const metric = cards.filter({ hasText: "指标口径" });
  await metric.getByRole("button", { name: "展开全文", exact: true }).click();
  await metric.getByText("第 10 条口径").waitFor();
  await metric.getByRole("button", { name: "收起", exact: true }).waitFor();
  await shot("专属记忆展开");
  await chips.getByRole("radio", { name: /全部/ }).click();
  check((await brand.getByRole("button", { name: "展开全文" }).count()) === 0, "短正文没有「展开全文」");

  // 开关立即生效，成功时不提示
  await brand.getByRole("switch", { name: "启用 品牌背景" }).click();
  // PUT 完成、refresh 之后开关才变成未选中并解除禁用；等到这一刻再读服务端
  await brand.locator('[role="switch"][aria-checked="false"]:not([disabled])').waitFor();
  const off = (await bootstrap()).resources.find((r) => r.name === "品牌背景");
  check(off.data.enabled === false, "关掉开关后服务端 enabled=false");

  // 编辑 Agent 保存的记忆：来源仍是「Agent 保存」（裁定 M3-12）
  await metric.getByRole("button", { name: "编辑 指标口径" }).click();
  await drawer().getByLabel("内容", { exact: true }).fill("转化率 = 下单 / 访问（去重）");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("记忆已保存").first().waitFor();
  await gone("drawer");
  await metric.getByText("Agent 保存").waitFor();
  const edited = (await bootstrap()).resources.find((r) => r.name === "指标口径");
  check(edited.data.source === "agent" && edited.data.agentId === agent.id, "编辑后 source 和 agentId 都保留");

  // 删除有成功提示
  await brand.getByRole("button", { name: "删除 品牌背景" }).click();
  await confirm().getByText("删除后将不再注入新的运行").waitFor();
  await confirm().getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("记忆已删除").waitFor();

  // 查看者：没有开关与编辑删除，看到启用状态
  await becomeRole("viewer");
  await open("#/connections/memory");
  await note("你是查看者：可以查看记忆").waitFor();
  check((await page.getByRole("switch").count()) === 0, "查看者看不到开关");
  await metric.getByText("已启用").waitFor();
  check((await page.getByRole("button", { name: "添加记忆" }).count()) === 0, "查看者看不到「添加记忆」");
  await shot("查看者");
});
```

Run: `node /tmp/m3-browser/t5.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t5/`。

- [ ] **Step 10：提交**

```bash
FILES="src/features/connections/memory/memory.ts src/features/connections/memory/MemoryCard.tsx src/features/connections/memory/MemoryDrawer.tsx src/features/connections/memory/MemoryTab.tsx src/features/connections/ConnectionsPage.tsx src/app/RouteView.tsx tests/connections-memory.test.ts"
git add $FILES
git commit -m "feat(connections): 记忆 Tab——范围筛选、搜索、正文超过 6 行折叠、立即生效的开关、抽屉表单，编辑时不再把来源改成手动添加

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 6：资产详情页 `#/assets/:id`——页头（返回、名称、可编辑描述、来自会话、版本选择、下载、新窗口、⋯ 删除）、全宽预览与代码视图；资产的全部纯函数

**Files:**
- Create: `src/features/assets/model.ts`（最终版本，列表页用的函数也在这里写好，预检 I3）、`src/features/assets/AssetHeader.tsx`、`src/features/assets/AssetDetailPage.tsx`
- Modify: `src/lib/format.ts`（加 `formatDay`）；`src/app/RouteView.tsx`（`asset` 路由换新页面，`assets` 仍是旧资产库，只改两处）
- Test: `tests/assets.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `Pick`、`PermissionNote`、`ConfirmDialog`；Task 2 的 `ResourceVersion` 类型（`@/features/connections/HistoryPanel`）；M0 / M1 的 `AssetFrame`、`downloadAsset(title, content)`、`openAssetWindow(title, content)`（`src/components/AssetFrame.tsx:15-47`）、`Segmented`、`EmptyState`；`api` / `put` / `del`；`canEdit`；`go`；`ArtifactConfig`、`Session`（`shared/types.ts`）。
- Produces（Task 7 使用列表那一半）：
  - `model.ts`：`Asset = Resource<ArtifactConfig>`、`UPDATE_BODY_LIMIT = 150000`、`THUMB_WIDTH = 1280`、`THUMB_HEIGHT = 800`、`assetAgentName(a, resources)`、`assetCardMeta(a, resources)`（"{Agent} · {日期}"，裁定 M3-8）、`AssetSource = "all" | "none" | \`agent:${string}\``、`assetSourceOptions(assets, resources)`、`filterAssets(assets, source, query, resources)`、`sourceSessionState(sessionId, sessions): "none" | "ok" | "deleted" | "unknown"`（裁定 M3-7）、`assetUpdateBody(a, description, resources)`（来源 Agent 已删除时 `agentId: ""`，裁定 M3-6）、`assetUpdateBaseBytes(a, resources)`（描述为空时的请求体字节数）、`updateBytesWith(baseBytes, description)`、`updateBlockedReason(bytes): string | null`（`> 150000` 才拦，裁定 M3-5）、`assetUpdateBlocked(a, description, resources)`（前三个的组合）、`currentVersion(versions)`、`thumbScale(width)`。
  - `formatDay(ms): string`（"9/28"）。
  - `AssetHeader({ name, meta, description, canEdit, blockedFor, savingDescription, onSaveDescription, session, onOpenSession, versionValue, versionOptions, versionsLoading, onVersion, onBack, onDownload, onOpenWindow, onDelete })`，`VersionOption = { value; label }`。
  - `AssetDetailPage({ assetId, data, refresh })`：请求体的其余部分用 `useMemo` 只算一次，按键时只加描述的字节数（预检"过度设计"第 3 条）。

- [ ] **Step 1：写失败测试 `tests/assets.test.ts`**

`AssetHeader`"资产太大时「编辑描述」禁用"一条用不跨按钮的正则，并让同一次渲染里没有别的禁用按钮（预检 M1：原来的写法把 `disabled` 删掉也照样通过）：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  UPDATE_BODY_LIMIT,
  assetAgentName,
  assetUpdateBaseBytes,
  assetCardMeta,
  assetSourceOptions,
  assetUpdateBlocked,
  assetUpdateBody,
  currentVersion,
  filterAssets,
  sourceSessionState,
  thumbScale,
  updateBytesWith,
} from "../src/features/assets/model.ts";
import { AssetHeader } from "../src/features/assets/AssetHeader.tsx";
import { formatDay } from "../src/lib/format.ts";

const agent = (id: string, name: string) => ({ id, kind: "agent", name, data: {}, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 1 }) as any;
const asset = (id: string, data: any = {}, extra: any = {}) =>
  ({
    id,
    kind: "artifact",
    name: "落地页诊断报告",
    workspaceId: "w",
    hasSecret: false,
    createdAt: 1,
    updatedAt: new Date(2026, 8, 28, 19, 26).getTime(),
    data: { format: "html", content: "<!doctype html><html><body>hi</body></html>", description: "", agentId: "a1", sessionId: "s1", ...data },
    ...extra,
  }) as any;
const resources = [agent("a1", "落地页诊断助手"), agent("a2", "周报生成器")];

test("formatDay：只到日期", () => {
  assert.equal(formatDay(new Date(2026, 8, 28, 19, 26).getTime()), "9/28");
});

test("assetAgentName / assetCardMeta：来源 Agent 与日期；来源没有或已删除时写明（裁定 M3-8：列表不显示版本号）", () => {
  assert.equal(assetCardMeta(asset("x"), resources), "落地页诊断助手 · 9/28");
  assert.equal(assetAgentName(asset("x", { agentId: "gone" }), resources), "来源 Agent 已删除");
  assert.equal(assetAgentName(asset("x", { agentId: "" }), resources), "没有来源 Agent");
});

test("assetSourceOptions / filterAssets：全部、按来源 Agent、没有来源的归一组（spec §11.1）", () => {
  const list = [asset("x1"), asset("x2", { agentId: "a1" }), asset("x3", { agentId: "gone" }, { name: "孤儿" })];
  assert.deepEqual(assetSourceOptions(list, resources), [
    { value: "all", label: "全部", count: 3 },
    { value: "agent:a1", label: "落地页诊断助手", count: 2 },
    { value: "none", label: "没有来源 Agent", count: 1 },
  ]);
  assert.deepEqual(filterAssets(list, "none", "", resources).map((a) => a.id), ["x3"]);
  assert.deepEqual(filterAssets(list, "agent:a1", "", resources).map((a) => a.id), ["x1", "x2"]);
  assert.deepEqual(filterAssets(list, "all", "孤儿", resources).map((a) => a.id), ["x3"]);
});

test("sourceSessionState：在最近 300 个会话里 → 可打开；不在且不满 300 → 已删除；满 300 → 不确定，按可打开处理（裁定 M3-7）", () => {
  const few = [{ id: "s1" }, { id: "s2" }];
  assert.equal(sourceSessionState("", few), "none");
  assert.equal(sourceSessionState("s1", few), "ok");
  assert.equal(sourceSessionState("s9", few), "deleted");
  const full = Array.from({ length: 300 }, (_, i) => ({ id: `s${i}` }));
  assert.equal(sourceSessionState("old", full), "unknown");
});

test("assetUpdateBody：来源 Agent 已删除时 agentId 置空，否则服务端必然 404（裁定 M3-6）", () => {
  assert.equal(assetUpdateBody(asset("x"), " 新描述 ", resources).data.agentId, "a1");
  assert.equal(assetUpdateBody(asset("x"), " 新描述 ", resources).data.description, "新描述");
  assert.equal(assetUpdateBody(asset("x", { agentId: "gone" }), "d", resources).data.agentId, "");
  assert.equal(assetUpdateBody(asset("x"), "d", resources).name, "落地页诊断报告");
});

test("assetUpdateBlocked：请求体按 UTF-8 字节算，恰好 150000 可以改，多 1 字节就给出可见的原因（裁定 M3-5）", () => {
  const base = asset("x", { content: "" });
  const overhead = new TextEncoder().encode(JSON.stringify(assetUpdateBody(base, "", resources))).length;
  const exact = asset("x", { content: "a".repeat(UPDATE_BODY_LIMIT - overhead) });
  assert.equal(assetUpdateBlocked(exact, "", resources), null);
  const over = asset("x", { content: "a".repeat(UPDATE_BODY_LIMIT - overhead + 1) });
  assert.match(assetUpdateBlocked(over, "", resources)!, /^这份资产约 147 KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。$/);
  // 中文一个字 3 字节：5 万字的正文就超了
  assert.notEqual(assetUpdateBlocked(asset("x", { content: "中".repeat(50000) }), "", resources), null);
});

test("updateBytesWith：基准字节数加上描述的转义字节数，与整份序列化的结果一致（含引号、反斜杠、换行、中文）", () => {
  const a = asset("x", { content: "<p>正文</p>", description: "旧的" });
  const base = assetUpdateBaseBytes(a, resources);
  for (const d of ["", "新描述", ' 带"引号"与\\反斜杠\n换行 ', "emoji 🙂"]) {
    const full = new TextEncoder().encode(JSON.stringify(assetUpdateBody(a, d, resources))).length;
    assert.equal(updateBytesWith(base, d), full, JSON.stringify(d));
  }
});

test("currentVersion：没有旧版本是 v1；否则是最大版本号 + 1", () => {
  assert.equal(currentVersion([]), 1);
  assert.equal(currentVersion([{ version: 3 }, { version: 2 }]), 4);
});

test("thumbScale：按 1280 宽等比缩小", () => {
  assert.equal(thumbScale(320), 0.25);
  assert.equal(thumbScale(0), 0);
});

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(AssetHeader, {
      name: "落地页诊断报告",
      meta: "落地页诊断助手 · v2 · 更新于 9/28 19:26",
      description: "",
      canEdit: true,
      blockedFor: () => null,
      savingDescription: false,
      onSaveDescription: async () => true,
      session: "ok",
      onOpenSession() {},
      versionValue: "current",
      versionOptions: [{ value: "current", label: "当前 · v2" }],
      versionsLoading: false,
      onVersion() {},
      onBack() {},
      onDownload() {},
      onOpenWindow() {},
      onDelete() {},
      ...over,
    }),
  );

test("AssetHeader（可编辑）：衬线名称、来自会话、版本选择、下载、新窗口、⋯；描述可以编辑", () => {
  const html = header();
  assert.match(html, /<h1 class="[^"]*font-serif[^"]*">落地页诊断报告<\/h1>/);
  assert.match(html, />来自会话 ↗<\/button>/);
  assert.match(html, /aria-label="查看版本"/);
  assert.match(html, />下载<\/button>/);
  assert.match(html, />新窗口<\/button>/);
  assert.match(html, /aria-label="资产操作"/);
  assert.match(html, />编辑描述<\/button>/);
  assert.match(html, /没有描述/);
});

test("AssetHeader：资产太大时「编辑描述」禁用，原因用可见文字写出来；来源会话已删除时按钮禁用并写明", () => {
  const big = header({ blockedFor: () => "这份资产约 300 KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。", session: "ok" });
  // 不跨按钮匹配：只认包着"编辑描述"的那一个 <button>
  assert.match(big, /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*编辑描述<\/button><span[^>]*>这份资产约 300 KB/);
  assert.doesNotMatch(header(), /<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*编辑描述<\/button>/, "能改时不禁用");
  const gone = header({ session: "deleted" });
  assert.match(gone, /<button[^>]*disabled=""[^>]*>来自会话 ↗<\/button><span[^>]*>会话已删除<\/span>/);
});

test("AssetHeader（查看者）：没有编辑描述和 ⋯；没有来源会话时不显示「来自会话」", () => {
  const html = header({ canEdit: false, session: "none", description: "演示用" });
  assert.doesNotMatch(html, /编辑描述/);
  assert.doesNotMatch(html, /资产操作/);
  assert.doesNotMatch(html, /来自会话/);
  assert.match(html, />演示用</);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/assets.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/assets/model.ts'`。

- [ ] **Step 3：`src/lib/format.ts` 加 `formatDay`，新建 `src/features/assets/model.ts`**

在 `src/lib/format.ts` 末尾加：

```ts

/** 只到日期："9/28"（资产卡片上的日期，spec §11.1）。 */
export const formatDay = (ms: number) => new Date(ms).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
```

```ts
import type { ArtifactConfig, Resource, Session } from "../../../shared/types";
import { formatDay } from "@/lib/format";

export type Asset = Resource<ArtifactConfig>;
/** POST / PUT /resources 的请求体上限（server/api.ts 的 json(req, 150000)，按字节数、> 才拒绝，m3-facts §5.1 实测）。 */
export const UPDATE_BODY_LIMIT = 150000;
/** 缩略图按这个尺寸渲染，再按卡片宽度等比缩小（spec §11.1）。 */
export const THUMB_WIDTH = 1280;
export const THUMB_HEIGHT = 800;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;
const agentOf = (a: Asset, resources: Resource[]) => resources.find((r) => r.kind === "agent" && r.id === a.data?.agentId);

/** 来源 Agent 的显示名：没有来源或来源已删除时写明。 */
export function assetAgentName(a: Asset, resources: Resource[]): string {
  if (!a.data?.agentId) return "没有来源 Agent";
  return agentOf(a, resources)?.name ?? "来源 Agent 已删除";
}

/**
 * 卡片第二行："{Agent} · {日期}"。spec §11.1 写的是"{Agent} · v{N} · {日期}"，但版本号只能靠
 * GET /resources/:id/versions 拿，而它会把每个旧版本的完整 HTML 一起返回；列表页不为每张卡片发这个请求（裁定 M3-8）。
 */
export const assetCardMeta = (a: Asset, resources: Resource[]) => `${assetAgentName(a, resources)} · ${formatDay(a.updatedAt)}`;

export type AssetSource = "all" | "none" | `agent:${string}`;

/** 筛选条：全部、每个来源 Agent（有资产的才列）、没有来源或来源已删除的归一组（spec §11.1）。 */
export function assetSourceOptions(assets: Asset[], resources: Resource[]): { value: AssetSource; label: string; count: number }[] {
  const agents = resources.filter((r) => r.kind === "agent");
  const byAgent = agents
    .map((g) => ({ value: `agent:${g.id}` as const, label: g.name, count: assets.filter((a) => a.data?.agentId === g.id).length }))
    .filter((o) => o.count > 0);
  const orphan = assets.filter((a) => !agentOf(a, resources)).length;
  return [{ value: "all", label: "全部", count: assets.length }, ...byAgent, ...(orphan ? [{ value: "none" as const, label: "没有来源 Agent", count: orphan }] : [])];
}

export function filterAssets(assets: Asset[], source: AssetSource, query: string, resources: Resource[]): Asset[] {
  const q = query.trim().toLowerCase();
  return assets.filter((a) => {
    if (source === "none" && agentOf(a, resources)) return false;
    if (source.startsWith("agent:") && a.data?.agentId !== source.slice(6)) return false;
    return !q || `${a.name} ${a.data?.description ?? ""}`.toLowerCase().includes(q);
  });
}

/**
 * 「来自会话 ↗」的状态（spec §11.2：会话已删除时禁用）。bootstrap 只带最近 300 个会话（含已归档）：
 * 不在其中、而且总数不满 300，才能断定已删除；满 300 时可能只是太旧，按可以打开处理（裁定 M3-7）。
 */
export function sourceSessionState(sessionId: string | undefined, sessions: Pick<Session, "id">[]): "none" | "ok" | "deleted" | "unknown" {
  if (!sessionId) return "none";
  if (sessions.some((s) => s.id === sessionId)) return "ok";
  return sessions.length < 300 ? "deleted" : "unknown";
}

/**
 * 修改描述的请求体（PUT 会生成一个新版本）。来源 Agent 已删除时把 agentId 置空：服务端校验 agentId 必须存在，
 * 原样发回去必然 404（m3-facts §5.2 实测，裁定 M3-6）。
 */
export function assetUpdateBody(a: Asset, description: string, resources: Resource[]) {
  const agentId = a.data?.agentId && agentOf(a, resources) ? a.data.agentId : "";
  return { kind: "artifact" as const, name: a.name, data: { ...a.data, description: description.trim(), agentId } };
}

/**
 * 描述为空时的更新请求体字节数。正文最大 1MB，不能每次按键都整份序列化：页面用 useMemo 算一次这个数，
 * 再用 updateBytesWith 加上描述的部分（预检评审"过度设计"第 3 条）。
 */
export const assetUpdateBaseBytes = (a: Asset, resources: Resource[]) => utf8Bytes(JSON.stringify(assetUpdateBody(a, "", resources)));
/** 换成这段描述后的字节数：描述在请求体里只出现一次，多出来的就是它 JSON 转义后的字节数（去掉两边的引号）。 */
export const updateBytesWith = (baseBytes: number, description: string) => baseBytes + utf8Bytes(JSON.stringify(description.trim())) - 2;

/** 请求体超过服务端上限时，描述不能在这里改：返回可见的原因（裁定 M3-5）；能改时返回 null。 */
export function updateBlockedReason(bytes: number): string | null {
  if (bytes <= UPDATE_BODY_LIMIT) return null;
  return `这份资产约 ${Math.ceil(bytes / 1024)} KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。`;
}
export const assetUpdateBlocked = (a: Asset, description: string, resources: Resource[]): string | null =>
  updateBlockedReason(updateBytesWith(assetUpdateBaseBytes(a, resources), description));

/** 当前版本号：版本表里存的是被替换掉的旧版本（m2-facts §2.1），当前 = 最大版本号 + 1；没有旧版本时是 v1。 */
export const currentVersion = (versions: { version: number }[]) => (versions.length ? Math.max(...versions.map((v) => v.version)) + 1 : 1);

export const thumbScale = (width: number) => (width > 0 ? width / THUMB_WIDTH : 0);
```

- [ ] **Step 4：新建 `src/features/assets/AssetHeader.tsx`**

```tsx
import { useState } from "react";
import { ArrowLeft, Download, ExternalLink, MoreHorizontal, Pencil } from "lucide-react";
import { Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

export type VersionOption = { value: string; label: string };

/**
 * 资产详情页头（spec §11.2）：返回、名称、描述（可以就地编辑）、来自会话、版本选择、下载、新窗口、⋯ 删除。
 * 只负责显示；请求由 AssetDetailPage 发。
 */
export function AssetHeader({
  name,
  meta,
  description,
  canEdit,
  blockedFor,
  savingDescription,
  onSaveDescription,
  session,
  onOpenSession,
  versionValue,
  versionOptions,
  versionsLoading,
  onVersion,
  onBack,
  onDownload,
  onOpenWindow,
  onDelete,
}: {
  name: string;
  meta: string;
  description: string;
  canEdit: boolean;
  /** 用这段描述更新时，请求体会不会超过服务端上限；超过时返回可见的原因（裁定 M3-5） */
  blockedFor: (description: string) => string | null;
  savingDescription: boolean;
  onSaveDescription: (description: string) => Promise<boolean>;
  session: "none" | "ok" | "deleted" | "unknown";
  onOpenSession: () => void;
  versionValue: string;
  versionOptions: VersionOption[];
  versionsLoading: boolean;
  onVersion: (value: string) => void;
  onBack: () => void;
  onDownload: () => void;
  onOpenWindow: () => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const editBlockedReason = blockedFor(description);
  const saveBlockedReason = editing === null ? null : blockedFor(editing);
  const save = async () => {
    if (editing !== null && !blockedFor(editing) && (await onSaveDescription(editing))) setEditing(null);
  };
  return (
    <header aria-label="资产页头" className="flex flex-col gap-2 border-b border-divider px-6 pt-4 pb-3">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label="返回资产库" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <h1 className="m-0 min-w-0 truncate font-serif text-title-sm font-semibold text-ink">{name}</h1>
        <span className="shrink-0 text-caption text-ink-3">{meta}</span>
        <span className="ml-auto" />
        {session !== "none" && (
          <span className="flex items-center gap-1.5">
            <Button variant="link" size="sm" disabled={session === "deleted"} onClick={onOpenSession}>
              来自会话 ↗
            </Button>
            {session === "deleted" && <span className="text-caption text-ink-4">会话已删除</span>}
          </span>
        )}
        <div className="w-52">
          <Pick label="查看版本" value={versionValue} onChange={onVersion} options={versionOptions} disabled={versionsLoading} />
        </div>
        <Button variant="ghost" size="sm" onClick={onDownload}>
          <Download />
          下载
        </Button>
        <Button variant="ghost" size="sm" onClick={onOpenWindow}>
          <ExternalLink />
          新窗口
        </Button>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="资产操作">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {editing === null ? (
        <div className="flex items-center gap-2 pl-9">
          <p className="m-0 min-w-0 text-ui text-ink-2">{description || <span className="text-ink-4">没有描述</span>}</p>
          {canEdit && (
            <Button variant="ghost" size="sm" disabled={!!editBlockedReason} onClick={() => setEditing(description)}>
              <Pencil />
              编辑描述
            </Button>
          )}
          {canEdit && editBlockedReason && <span className="text-caption text-ink-3">{editBlockedReason}</span>}
        </div>
      ) : (
        <form
          className="flex items-center gap-2 pl-9"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Input
            autoFocus
            aria-label="资产描述"
            className="max-w-xl"
            value={editing}
            maxLength={500}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(null);
              }
            }}
            placeholder="一句话说明它是什么"
          />
          <span className="text-micro tabular-nums text-ink-4">{editing.length} / 500</span>
          <Button type="submit" size="sm" disabled={savingDescription || !!saveBlockedReason}>
            {savingDescription && <Spinner label="保存中" className="size-3.5" />}
            保存
          </Button>
          <Button type="button" size="sm" variant="secondary" disabled={savingDescription} onClick={() => setEditing(null)}>
            取消
          </Button>
          {saveBlockedReason && <span className="text-caption text-ink-3">{saveBlockedReason}</span>}
        </form>
      )}
    </header>
  );
}
```

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/assets.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 6：新建 `src/features/assets/AssetDetailPage.tsx`**

资产不存在（已删除、链接错了）时显示空状态，**不去拉版本**——已删除资产的 versions 接口返回 404，会在 console 里多一条错误（m3-facts §5.3）。

```tsx
import { useCallback, useEffect, useMemo, useState } from "react";
import { FileCode } from "lucide-react";
import { toast } from "sonner";
import { api, del, put } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { AssetFrame, downloadAsset, openAssetWindow } from "@/components/AssetFrame";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { PermissionNote } from "@/components/PermissionNote";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import type { ResourceVersion } from "@/features/connections/HistoryPanel";
import { formatTime } from "@/lib/format";
import { AssetHeader, type VersionOption } from "./AssetHeader";
import { assetAgentName, assetUpdateBaseBytes, assetUpdateBody, currentVersion, sourceSessionState, updateBlockedReason, updateBytesWith, type Asset } from "./model";

type Versions = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; list: ResourceVersion[] };

/**
 * 资产详情 #/assets/:id（spec §11.2）：全宽预览、可切到代码；版本来自 GET /resources/:id/versions，切换后看旧版本的内容。
 * 资产只能经 AssetFrame 渲染（sandbox="allow-scripts"，spec §17 第 2 条）。
 */
export function AssetDetailPage({ assetId, data, refresh }: { assetId: string; data: Bootstrap; refresh: () => Promise<void> }) {
  const asset = data.resources.find((r) => r.kind === "artifact" && r.id === assetId) as Asset | undefined;
  const canEdit = canEditRole(data.workspace.role);
  const [view, setView] = useState<"preview" | "code">("preview");
  const [picked, setPicked] = useState("current");
  const [versions, setVersions] = useState<Versions>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadVersions = useCallback(() => {
    setVersions({ status: "loading" });
    api<ResourceVersion[]>(`/resources/${assetId}/versions`)
      .then((list) => setVersions({ status: "ready", list }))
      .catch((e) => setVersions({ status: "error", message: (e as Error).message }));
  }, [assetId]);
  // 资产不存在（或刚被删掉）时不请求版本：服务端会回 404
  const exists = !!asset;
  useEffect(() => {
    if (exists) loadVersions();
  }, [exists, loadVersions, asset?.updatedAt]);
  // 正文不变，只有描述在变：请求体的其余部分只算一次（正文最大 1MB）
  const baseBytes = useMemo(() => (asset ? assetUpdateBaseBytes(asset, data.resources) : 0), [asset, data.resources]);

  if (!asset)
    return (
      <EmptyState
        icon={FileCode}
        title="资产不存在"
        description="它可能已被删除。"
        action={
          <Button variant="secondary" onClick={() => go({ name: "assets" })}>
            返回资产库
          </Button>
        }
      />
    );

  const list = versions.status === "ready" ? versions.list : [];
  const current = currentVersion(list);
  const old = picked === "current" ? null : (list.find((v) => String(v.version) === picked) ?? null);
  const shownName = old?.name ?? asset.name;
  const content: string = old?.data?.content ?? asset.data.content;
  const options: VersionOption[] =
    versions.status === "ready"
      ? [{ value: "current", label: `当前 · v${current}` }, ...list.map((v) => ({ value: String(v.version), label: `v${v.version} · 存档于 ${formatTime(v.createdAt)}` }))]
      : [{ value: "current", label: versions.status === "loading" ? "正在加载版本…" : "当前版本" }];
  const session = sourceSessionState(asset.data.sessionId, data.sessions);

  const saveDescription = async (description: string) => {
    setSaving(true);
    try {
      await put(`/resources/${asset.id}`, assetUpdateBody(asset, description, data.resources));
      await refresh().catch(() => {});
      toast.success("描述已保存，存成了一个新版本");
      return true;
    } catch (e) {
      toast.error(`保存描述失败：${(e as Error).message}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AssetHeader
        name={shownName}
        meta={`${assetAgentName(asset, data.resources)}${versions.status === "ready" ? ` · v${current}` : ""} · 更新于 ${formatTime(asset.updatedAt)}`}
        description={asset.data.description}
        canEdit={canEdit}
        blockedFor={(d) => updateBlockedReason(updateBytesWith(baseBytes, d))}
        savingDescription={saving}
        onSaveDescription={saveDescription}
        session={session}
        onOpenSession={() => go({ name: "chat", sessionId: asset.data.sessionId })}
        versionValue={picked}
        versionOptions={options}
        versionsLoading={versions.status === "loading"}
        onVersion={setPicked}
        onBack={() => go({ name: "assets" })}
        onDownload={() => downloadAsset(shownName, content)}
        onOpenWindow={() => openAssetWindow(shownName, content)}
        onDelete={() => setDeleting(true)}
      />
      {!canEdit && <PermissionNote className="mx-6 mt-3">你是查看者：可以查看和下载资产；修改描述和删除需要编辑者或所有者权限。</PermissionNote>}
      <div className="flex items-center gap-3 px-6 py-2">
        <Segmented
          aria-label="查看方式"
          value={view}
          onChange={setView}
          options={[
            { value: "preview", label: "预览" },
            { value: "code", label: "代码" },
          ]}
        />
        {old && (
          <p role="status" className="m-0 flex items-center gap-2 text-caption text-ink-2">
            正在查看 v{old.version}（存档于 {formatTime(old.createdAt)}）的内容，旧版本只能查看。
            <Button variant="link" size="sm" onClick={() => setPicked("current")}>
              回到当前版本
            </Button>
          </p>
        )}
        {versions.status === "error" && (
          <p role="alert" className="m-0 flex items-center gap-2 text-caption text-err-fg">
            版本历史加载失败：{versions.message}
            <Button variant="link" size="sm" onClick={loadVersions}>
              重试
            </Button>
          </p>
        )}
      </div>
      <div className="mx-6 mb-6 min-h-0 flex-1 overflow-hidden rounded-lg border border-border-soft bg-surface">
        {view === "preview" ? (
          <AssetFrame title={shownName} content={content} />
        ) : (
          <pre className="m-0 size-full overflow-auto bg-surface-2 p-4 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{content}</pre>
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`删除资产『${asset.name}』？`}
        description="删除这份资产。删除后无法恢复。"
        errorPrefix="删除资产失败："
        successMessage="资产已删除"
        onConfirm={async () => {
          await del(`/resources/${asset.id}`);
          go({ name: "assets" });
          await refresh().catch(() => {});
        }}
      />
    </div>
  );
}
```

- [ ] **Step 7：`src/app/RouteView.tsx` 的 `asset` 路由换新页面**

1. 在

```tsx
import { AgentListPage } from "@/features/agents/list/AgentListPage";
```

   之后加一行：

```tsx
import { AssetDetailPage } from "@/features/assets/AssetDetailPage";
```

2. 把

```tsx
    case "assets":
    case "asset":
      return legacy(<Artifacts {...common} />);
```

   改为

```tsx
    case "assets":
      return legacy(<Artifacts {...common} />);
    case "asset":
      return <AssetDetailPage key={route.assetId} assetId={route.assetId} data={data} refresh={refresh} />;
```

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过。

- [ ] **Step 9：浏览器实跑**

存 `/tmp/m3-browser/t6.mjs`（端口 3456，带假模型服务 4456）。大资产要经 Agent 的 `create_artifact` 工具产出（HTTP 建不了超过 150KB 的资产）：脚本先建一个指向假服务的模型连接、把种子 Agent 换成它，再发一条带 `[artifact:300]` 的消息，假模型就会调一次 `create_artifact` 写出约 300KB 的 HTML。

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

const html = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

await withApp(
  "t6",
  3456,
  async ({ page, remote, api, shot, check, becomeRole, bootstrap, open, confirm, note }) => {
    // 造数据：一份经 create_artifact 工具产出的 300 KB 资产（HTTP 创建不了这么大，请求体上限 150000 字节）
    const boot = await bootstrap();
    const agent = boot.resources.find((r) => r.kind === "agent");
    const provider = (await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: `${remote}/v1`, model: "m" }, secret: "k" })).body;
    await api("PUT", `/resources/${agent.id}`, { kind: "agent", name: agent.name, data: { ...agent.data, providerId: provider.id } });
    const session = (await api("POST", "/sessions", { agentId: agent.id })).body;
    const run = (await api("POST", `/sessions/${session.id}/runs`, { input: "做一个大页面 [artifact:300]" })).body;
    for (let i = 0; i < 100 && (await api("GET", `/runs/${run.runId}`)).body.status === "running"; i++) await page.waitForTimeout(200);
    const big = (await bootstrap()).resources.find((r) => r.kind === "artifact" && r.name === "大资产");
    check(!!big && big.data.content.length > 100000 && big.data.sessionId === session.id, "工具产出了 300 KB 的资产");

    // 小资产：先建再用 PUT 换正文，得到一个旧版本
    const small = (await api("POST", "/resources", { kind: "artifact", name: "小资产", data: { format: "html", content: html("<h1>旧版本</h1>"), description: "", agentId: agent.id, sessionId: session.id } })).body;
    await api("PUT", `/resources/${small.id}`, { kind: "artifact", name: "小资产", data: { ...small.data, content: html("<h1>新版本</h1>") } });
    // 孤儿资产：来源 Agent 和来源会话都已删除
    const temp = (await api("POST", "/resources", { kind: "agent", name: "临时 Agent", data: { prompt: "p" } })).body;
    const orphan = (await api("POST", "/resources", { kind: "artifact", name: "孤儿资产", data: { format: "html", content: html("<p>o</p>"), description: "", agentId: temp.id, sessionId: "session_gone" } })).body;
    await api("DELETE", `/resources/${temp.id}`);
    // 接近上限：现在还能改，描述再长一点就超
    const pad = 150000 - new TextEncoder().encode(JSON.stringify({ kind: "artifact", name: "临界资产", data: { format: "html", content: html(""), description: "", agentId: agent.id, sessionId: "" } })).length - 20;
    const edge = (await api("POST", "/resources", { kind: "artifact", name: "临界资产", data: { format: "html", content: html("a".repeat(pad)), description: "", agentId: agent.id, sessionId: "" } })).body;
    check(!!edge.id, "临界资产创建成功（请求体离上限 20 字节）");

    // 大资产（Review Focus 5）：描述不能改并写明原因；预览、代码、下载、版本、来自会话都能用
    await open(`#/assets/${big.id}`);
    const header = page.locator('header[aria-label="资产页头"]');
    await header.getByRole("heading", { name: "大资产" }).waitFor();
    check(await header.getByRole("button", { name: "编辑描述" }).isDisabled(), "大资产的「编辑描述」禁用");
    await header.getByText(/^这份资产约 3\d\d KB，超过服务端单次更新的上限（约 146 KB），描述暂时不能在这里修改。$/).waitFor();
    const frame = page.locator('iframe[sandbox="allow-scripts"]');
    check((await frame.getAttribute("sandbox")) === "allow-scripts", "预览 iframe 只给 allow-scripts");
    await page.frameLocator('iframe[sandbox="allow-scripts"]').getByRole("heading", { name: "大资产" }).waitFor();
    const box = await frame.boundingBox();
    check(box && box.height > 500, `全宽预览撑满剩余高度（实测 ${Math.round(box?.height ?? 0)}px）`);
    await header.getByRole("combobox", { name: "查看版本" }).getByText("当前 · v1").waitFor();
    await page.getByRole("radio", { name: "代码" }).click();
    await page.getByText("<!doctype html><html><head><title>大资产</title>", { exact: false }).waitFor();
    const dl = page.waitForEvent("download");
    await header.getByRole("button", { name: "下载", exact: true }).click();
    check((await dl).suggestedFilename() === "大资产.html", "下载文件名是 大资产.html");
    await shot("大资产");
    await header.getByRole("button", { name: "来自会话 ↗" }).click();
    await page.waitForURL((u) => u.hash === `#/c/${session.id}`);

    // 小资产：改描述生成新版本；切到旧版本看旧内容
    await open(`#/assets/${small.id}`);
    await header.getByRole("combobox", { name: "查看版本" }).getByText("当前 · v2").waitFor();
    await header.getByRole("button", { name: "编辑描述" }).click();
    await header.getByLabel("资产描述").fill("演示用的小页面");
    await header.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("描述已保存，存成了一个新版本").waitFor();
    await header.getByText("演示用的小页面").waitFor();
    await header.getByRole("combobox", { name: "查看版本" }).getByText("当前 · v3").waitFor();
    await header.getByRole("combobox", { name: "查看版本" }).click();
    await page.getByRole("option", { name: /^v1 · 存档于/ }).click();
    await page.getByRole("status").filter({ hasText: "正在查看 v1" }).waitFor();
    await page.frameLocator('iframe[sandbox="allow-scripts"]').getByRole("heading", { name: "旧版本" }).waitFor();
    await shot("旧版本");
    await page.getByRole("button", { name: "回到当前版本" }).click();
    await page.frameLocator('iframe[sandbox="allow-scripts"]').getByRole("heading", { name: "新版本" }).waitFor();

    // 孤儿资产：来源会话按钮禁用并写明；改描述时去掉已删除的 agentId，不会 404（裁定 M3-6、M3-7）
    await open(`#/assets/${orphan.id}`);
    check(await header.getByRole("button", { name: "来自会话 ↗" }).isDisabled(), "来源会话已删除时按钮禁用");
    await header.getByText("会话已删除").waitFor();
    await header.getByText("来源 Agent 已删除", { exact: false }).waitFor();
    await header.getByRole("button", { name: "编辑描述" }).click();
    await header.getByLabel("资产描述").fill("来源都没了");
    await header.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("描述已保存，存成了一个新版本").waitFor();
    const fixed = (await bootstrap()).resources.find((r) => r.id === orphan.id);
    check(fixed.data.description === "来源都没了" && fixed.data.agentId === "", "孤儿资产的描述保存成功，agentId 被清空");

    // 临界资产：描述写长了，「保存」禁用并写明原因，不发一个必然 413 的请求
    await open(`#/assets/${edge.id}`);
    await header.getByRole("button", { name: "编辑描述" }).click();
    await header.getByLabel("资产描述").fill("这段描述会让请求体超过服务端上限");
    check(await header.getByRole("button", { name: "保存", exact: true }).isDisabled(), "超过上限时「保存」禁用");
    await header.getByText(/超过服务端单次更新的上限/).waitFor();
    await shot("临界资产");
    await page.keyboard.press("Escape");

    // 删除：文案准确，成功有提示，回到资产库
    await open(`#/assets/${small.id}`);
    await header.getByRole("button", { name: "资产操作" }).click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    await confirm().getByText("删除这份资产。删除后无法恢复。").waitFor();
    check((await confirm().getByText("历史版本一并移除").count()) === 0, "删除确认不再写「历史版本一并移除」");
    await confirm().getByRole("button", { name: "确认删除", exact: true }).click();
    await page.getByText("资产已删除").waitFor();
    await page.waitForURL((u) => u.hash === "#/assets");

    // 不存在的资产
    await open("#/assets/artifact_nope");
    await page.getByRole("heading", { name: "资产不存在" }).waitFor();

    // 查看者：能看、能下载，不能改描述和删除
    await becomeRole("viewer");
    await open(`#/assets/${big.id}`);
    await note("你是查看者：可以查看和下载资产").waitFor();
    check((await header.getByRole("button", { name: "编辑描述" }).count()) === 0 && (await header.getByRole("button", { name: "资产操作" }).count()) === 0, "查看者没有编辑描述和 ⋯");
    await shot("查看者");
  },
  { mock: true },
);
```

Run: `node /tmp/m3-browser/t6.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t6/`。

- [ ] **Step 10：提交**

```bash
FILES="src/features/assets/model.ts src/features/assets/AssetHeader.tsx src/features/assets/AssetDetailPage.tsx src/lib/format.ts src/app/RouteView.tsx tests/assets.test.ts"
git add $FILES
git commit -m "feat(assets): 资产详情页——可编辑描述（大资产提前写明不能改、来源 Agent 已删除时不再 404）、来自会话、版本选择、下载与新窗口、准确的删除文案；资产的全部纯函数

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 7：资产库 `#/assets`——搜索、按来源 Agent 筛选、4 列缩略图网格（进入视口才挂载）；删除旧资源页

**Files:**
- Create: `src/features/assets/AssetThumb.tsx`, `src/features/assets/AssetsPage.tsx`
- Modify: `src/app/RouteView.tsx`（只改几行）
- Delete: `src/components/Resources.tsx`, `src/components/ArtifactPanel.tsx`
- Test：列表用的纯函数（`assetCardMeta`、`assetSourceOptions`、`filterAssets`、`thumbScale`、`formatDay`）已在 Task 6 的 `tests/assets.test.ts` 里；本 Task 新写的两个组件依赖 `IntersectionObserver` / `ResizeObserver`，node 里没有（m3-facts §9.5），由 t7 在浏览器里覆盖。

**Interfaces:**
- Consumes：Task 1 的 `FilterChips`；Task 6 的 `model.ts`（列表那一半）与 `formatDay`；`AssetFrame`；`toHash`（`src/app/routes.ts:37`）；M0 的 `PageHeader`、`SearchInput`、`EmptyState`。
- Produces：`AssetThumb({ title, content })`（`IntersectionObserver`，前后留 200px，离开视口卸载；外层 `inert`）、`AssetsPage({ data })`。

- [ ] **Step 1：新建 `AssetThumb.tsx` 与 `AssetsPage.tsx`**

```tsx
import { useEffect, useRef, useState } from "react";
import { AssetFrame } from "@/components/AssetFrame";
import { THUMB_HEIGHT, THUMB_WIDTH, thumbScale } from "./model";

/**
 * 资产缩略图（spec §11.1、§20）：进入视口（前后留 200px）时才挂载沙箱 iframe，离开后卸载，控制内存。
 * iframe 按 1280×800 渲染再等比缩小；外层 inert：缩略图不能获得焦点、不响应点击，点击交给外面的卡片链接。
 * 渲染只经过 AssetFrame（sandbox="allow-scripts"、CSP 插在最前面，design-lint 规则 5）。
 */
export function AssetThumb({ title, content }: { title: string; content: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: "200px" });
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    io.observe(el);
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);
  return (
    <div ref={box} inert data-thumb={visible ? "mounted" : "idle"} className="relative aspect-[16/10] overflow-hidden border-b border-divider bg-surface-2">
      {visible && width > 0 && (
        <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ width: THUMB_WIDTH, height: THUMB_HEIGHT, transform: `scale(${thumbScale(width)})` }}>
          <AssetFrame title={`缩略图：${title}`} content={content} />
        </div>
      )}
    </div>
  );
}
```

```tsx
import { useEffect, useState } from "react";
import { FileCode } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { toHash } from "@/app/routes";
import { EmptyState } from "@/components/EmptyState";
import { FilterChips } from "@/components/FilterChips";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { AssetThumb } from "./AssetThumb";
import { assetCardMeta, assetSourceOptions, filterAssets, type Asset, type AssetSource } from "./model";

/** 资产库 #/assets（spec §11.1）：搜索、按来源 Agent 筛选、4 列缩略图网格。这一页没有写操作。 */
export function AssetsPage({ data }: { data: Bootstrap }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<AssetSource>("all");
  const assets = data.resources.filter((r) => r.kind === "artifact") as Asset[];
  const options = assetSourceOptions(assets, data.resources);
  useEffect(() => {
    if (!options.some((o) => o.value === source)) setSource("all");
  }, [options, source]);
  const list = filterAssets(assets, source, query, data.resources);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="资产库"
        description="Agent 在会话里产出的 HTML 页面。"
        actions={assets.length > 0 ? <SearchInput value={query} onChange={setQuery} placeholder="搜索资产" className="w-56" /> : undefined}
      >
        {assets.length > 0 && <FilterChips aria-label="按来源筛选" value={source} onChange={setSource} options={options} />}
      </PageHeader>
      {assets.length === 0 ? (
        <EmptyState icon={FileCode} title="还没有资产" description="在会话里让 Agent 产出 HTML 页面，打开后点「保存到资产库」，就会留存在这里。" />
      ) : list.length === 0 ? (
        <EmptyState
          compact
          title={query.trim() ? `没有匹配"${query.trim()}"的资产` : "这个来源下还没有资产"}
          description={query.trim() ? "换个关键词，或者清空搜索查看全部。" : undefined}
          action={
            query.trim() ? (
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                清空搜索
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul aria-label="资产" className="mx-8 mt-1 mb-8 grid list-none grid-cols-4 gap-3.5 p-0">
          {list.map((a) => (
            <li key={a.id}>
              <a
                href={toHash({ name: "asset", assetId: a.id })}
                className="flex flex-col overflow-hidden rounded-lg border border-border-soft bg-surface text-ink no-underline outline-none transition-colors duration-120 hover:border-border-strong focus-visible:shadow-focus"
              >
                <AssetThumb title={a.name} content={a.data.content} />
                <span className="flex flex-col px-3 py-2.5">
                  <span className="truncate text-ui font-semibold">{a.name}</span>
                  <span className="truncate text-caption text-ink-3">{assetCardMeta(a, data.resources)}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
```

- [ ] **Step 2：`src/app/RouteView.tsx` 的资产库换新页面**

去掉旧资源页的 import、`legacyNavigate` 的 import 和只剩旧页面在用的 `common`：

1. 删掉：

```tsx
import { Artifacts } from "@/components/Resources";
```

2. 在

```tsx
import { AssetDetailPage } from "@/features/assets/AssetDetailPage";
```

   之后加一行：

```tsx
import { AssetsPage } from "@/features/assets/AssetsPage";
```

3. 删掉：

```tsx
import { legacyNavigate } from "./useRoute";
```

4. 删掉：

```tsx
  const common = { data, refresh, navigate: legacyNavigate };
```

5. 把

```tsx
      return legacy(<Artifacts {...common} />);
```

   改为

```tsx
      return <AssetsPage data={data} />;
```

6. 把

```tsx
 * M0：新路由 → 旧页面组件。M1–M3 会逐个替换成新页面。
 * 旧页面的 navigate(view, id) 通过 legacyNavigate 适配到新路由。
```

   改为

```tsx
 * 路由 → 页面。M3 逐个换成新页面，只剩工作空间设置还是旧页面（Task 8 换掉）。
```

- [ ] **Step 3：删除旧资源页**

Run: `grep -rnE 'components/Resources|from "\./Resources"|ArtifactPanel' src tests scripts`
Expected（RouteView 已在 Step 2 改好）：只剩 `src/components/Resources.tsx` 自己的两行（`import ArtifactPanel from "./ArtifactPanel";` 与 `<ArtifactPanel`）、`src/components/ArtifactPanel.tsx` 自己的 `export default function ArtifactPanel(`、`src/components/AssetFrame.tsx` 的一行注释（"与旧 ArtifactPanel 一致"，出处说明）、`tests/design-lint.test.ts` 的 `IFRAME_ALLOWED`（Task 12 重写）。有别的引用就先改掉。

```bash
git rm -q src/components/Resources.tsx src/components/ArtifactPanel.tsx
```

Run: `npm run check`
Expected：通过。

- [ ] **Step 4：全量验证**

Run: `npm test && npm run build && npm run walkthrough`
Expected：全部通过。

- [ ] **Step 5：浏览器实跑**

存 `/tmp/m3-browser/t7.mjs`（端口 3457）。32 份资产按更新时间倒序，下面几行一开始在视口外；最新一份带一张外链图片（CSP 应当挡住，所以打开 `allow.csp`）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

const html = (i, extra = "") => `<!doctype html><html><head><title>页 ${i}</title></head><body><h1>缩略图 ${i}</h1>${extra}<script>document.body.dataset.ran = "yes"</script></body></html>`;

await withApp("t7", 3457, async ({ page, api, shot, check, allow, bootstrap, open }) => {
  await open("#/assets");
  await page.getByRole("heading", { name: "还没有资产" }).waitFor();
  const boot = await bootstrap();
  const agent = boot.resources.find((r) => r.kind === "agent");
  // 32 份资产：4 列 × 8 行，按更新时间倒序排（最后建的「资产 32」在最前），下面几行一开始在视口外；
  // 「资产 32」带一张外链图片（CSP 应该挡住）
  allow.csp = true;
  for (let i = 1; i <= 32; i++)
    await api("POST", "/resources", {
      kind: "artifact",
      name: `资产 ${String(i).padStart(2, "0")}`,
      data: { format: "html", content: html(i, i === 32 ? '<img id="ext" src="https://93.184.215.14/x.png">' : ""), description: i === 3 ? "带描述的资产" : "", agentId: i <= 28 ? agent.id : "", sessionId: "" },
    });
  await open("#/assets");
  await page.getByRole("heading", { name: "资产库", exact: true }).waitFor();
  const cards = page.getByRole("list", { name: "资产" }).getByRole("link");
  check((await cards.count()) === 32, "32 张卡片");
  const cols = await page.getByRole("list", { name: "资产" }).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length);
  check(cols === 4, `4 列网格（实测 ${cols}）`);
  const first = cards.filter({ hasText: "资产 32" });
  await first.locator('[data-thumb="mounted"] iframe[sandbox="allow-scripts"]').waitFor();
  await first.getByText("没有来源 Agent · ").waitFor();
  await cards.filter({ hasText: "资产 28" }).getByText(`${agent.name} · `).waitFor();
  const thumb = page.frameLocator('[data-thumb="mounted"] iframe[title="缩略图：资产 32"]');
  await thumb.getByRole("heading", { name: "缩略图 32" }).waitFor();
  check((await thumb.locator("body").getAttribute("data-ran")) === "yes", "缩略图里的内联脚本照常运行");
  check(await thumb.locator("#ext").evaluate((img) => img.complete && img.naturalWidth === 0), "外链图片被 CSP 挡住");
  const mountedAtTop = await page.locator('[data-thumb="mounted"]').count();
  check(mountedAtTop < 32, `一开始只挂载视口附近的缩略图（${mountedAtTop} / 32）`);
  await shot("资产库");

  // 滚到底：下面的挂载，最上面的卸载（spec §20）
  await cards.filter({ hasText: "资产 01" }).scrollIntoViewIfNeeded();
  await cards.filter({ hasText: "资产 01" }).locator('[data-thumb="mounted"]').waitFor();
  await first.locator('[data-thumb="idle"]').waitFor();
  check(true, "滚走之后第一张缩略图卸载");

  // 缩略图不抢焦点（外层 inert）：从筛选条最后一项按 Tab，直接到第一张卡片的链接，再按一次到第二张
  const chips = page.getByRole("radiogroup", { name: "按来源筛选" });
  await chips.getByRole("radio").last().focus();
  await page.keyboard.press("Tab");
  const focused = await page.evaluate(() => document.activeElement?.tagName + ":" + (document.activeElement?.textContent ?? "").slice(0, 5));
  await page.keyboard.press("Tab");
  const next = await page.evaluate(() => document.activeElement?.tagName + ":" + (document.activeElement?.textContent ?? "").slice(0, 5));
  check(focused === "A:资产 32" && next === "A:资产 31", `Tab 在卡片链接之间移动，不进缩略图 iframe（${focused} → ${next}）`);

  // 筛选与搜索
  check((await chips.getByRole("radio").allInnerTexts()).map((t) => t.replace(/\s+/g, "")).join("|") === `全部32|${agent.name}28|没有来源Agent4`, "筛选：全部、来源 Agent、没有来源（带数量）");
  await chips.getByRole("radio", { name: /没有来源 Agent/ }).click();
  check((await cards.count()) === 4, "按「没有来源 Agent」筛选后 4 张");
  await chips.getByRole("radio", { name: /全部/ }).click();
  await page.getByPlaceholder("搜索资产").fill("带描述");
  check((await cards.count()) === 1, "按描述搜索到 1 张");
  await page.getByPlaceholder("搜索资产").fill("没有这个");
  await page.locator('[data-slot="empty"]').getByRole("button", { name: "清空搜索", exact: true }).click();
  check((await cards.count()) === 32, "清空搜索后回到 32 张");

  // 点卡片进入详情
  await cards.filter({ hasText: "资产 03" }).click();
  await page.waitForURL((u) => u.hash.startsWith("#/assets/artifact_"));
  await page.locator('header[aria-label="资产页头"]').getByRole("heading", { name: "资产 03" }).waitFor();
});
```

Run: `node /tmp/m3-browser/t7.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t7/`。

- [ ] **Step 6：提交**

```bash
FILES="src/features/assets/AssetThumb.tsx src/features/assets/AssetsPage.tsx src/app/RouteView.tsx"
git add $FILES
git commit -m "feat(assets): 资产库——搜索、按来源 Agent 筛选、进入视口才挂载的沙箱缩略图；删除旧资源页与 ArtifactPanel

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES src/components/Resources.tsx src/components/ArtifactPanel.tsx
```

---

### Task 8：工作空间设置骨架（左侧导航、权限说明、非所有者重定向）与「模型连接」子页，接入 `#/settings/:tab`；删除旧设置页

**Files:**
- Create: `src/features/settings/nav.ts`, `SettingsHeader.tsx`, `SettingsPage.tsx`（还没做的子页显示一行说明），`src/features/settings/providers/providerForm.ts`, `ProviderFields.tsx`, `ProviderDrawer.tsx`, `ProvidersPage.tsx`
- Modify: `src/app/RouteView.tsx`（整个 `settings` 路由交给 `SettingsPage`，只改几行）
- Delete: `src/components/Settings.tsx`
- Test: `tests/settings.test.ts`

过渡期（裁定 M3-19）：`SettingsPage` 从本 Task 起接管整个 `#/settings/:tab`——左侧导航、权限说明、非所有者访问所有者专属子页时就地换成"模型连接"，都由它负责（`resolveSettingsTab` 的单测 + t8 里编辑者访问 `#/settings/members`、查看者访问 `#/settings/audit` 的断言）。"模型连接"是新子页，其余五个子页暂时只显示一行"这个子页在后续 Task 接入。"；旧的 `Settings.tsx` 在本 Task 删除。Task 9 接上成员与 API Key，Task 10 接上剩下三个。

**Interfaces:**
- Consumes：Task 1 的 `FormRow`、`Pick`、`readOnlyGuard`、`useDiscardGuard`、`PermissionNote`、`ConfirmDialog`（`blockedReason`）、`agentsUsing` / `usageText` / `inUseReason`；Task 2 的 `ResourceRow`、`Pill`；M2 的 `replaceRoute`；`SETTINGS_TABS` / `SettingsTab`（`src/app/routes.ts:8-9`）；`isOwner`、`ROLE_LABEL`；`api` / `post` / `put` / `del`；`OpenRouterModel`（`shared/types.ts:150`）；M0 的 `Drawer`、`StatusPill`、`EmptyState`。
- Produces：
  - `nav.ts`：`SETTINGS_LABEL: Record<SettingsTab, string>`、`visibleSettingsTabs(role)`（非所有者只有 `models`、`data`）、`resolveSettingsTab(tab, role)`。
  - `SettingsHeader({ title, description, action? })`、`LoadError({ what, message, onRetry })`（Task 9、10 复用）。
  - `SettingsPage({ tab, data, refresh })`。
  - `providerForm.ts`：`Protocol`、`PROTOCOL_LABEL`、`PROTOCOL_OPTIONS`、`BASE_URL`、`ProviderDraft`、`ProviderField`、`ProviderErrors`、`PROVIDER_FIELD_DOM`、`providerDraftFrom(r | null)`、`withProtocol(d, protocol, isNew)`（只有新建时覆盖 Base URL）、`withModel(d, model, catalogue)`（OpenRouter 精确匹配时填上下文窗口）、`validateProvider(d, { hasSecret })`、`toProviderPayload(d)`、`contextLabel(n)`、`providerPills(r): Pill[]`、`testSuccessText(message)`、`testFailureText(message)`。
  - `ProviderFields({ draft, errors, onChange, isNew, hasSecret, readOnly, catalogue })`、`ProviderDrawer({ provider, readOnly, refresh, onClose, onSaved(id) })`、`ProvidersPage({ data, refresh })`。

- [ ] **Step 1：写失败测试 `tests/settings.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SETTINGS_LABEL, resolveSettingsTab, visibleSettingsTabs } from "../src/features/settings/nav.ts";
import {
  BASE_URL,
  contextLabel,
  providerDraftFrom,
  providerPills,
  testFailureText,
  testSuccessText,
  toProviderPayload,
  validateProvider,
  withModel,
  withProtocol,
} from "../src/features/settings/providers/providerForm.ts";
import { ProviderFields } from "../src/features/settings/providers/ProviderFields.tsx";

const provider = (data: any = {}, extra: any = {}) =>
  ({ id: "provider_1", kind: "provider", name: "团队默认模型", workspaceId: "w", hasSecret: true, createdAt: 1, updatedAt: 1, data: { protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: true, supportsImages: false, maxRetries: 2, ...data }, ...extra }) as any;

test("visibleSettingsTabs / resolveSettingsTab：非所有者只看得到模型连接和数据与存储，访问其他子页回到模型连接（spec §12.1）", () => {
  assert.deepEqual(visibleSettingsTabs("owner"), ["models", "members", "api-keys", "sandbox", "audit", "data"]);
  assert.deepEqual(visibleSettingsTabs("editor"), ["models", "data"]);
  assert.deepEqual(visibleSettingsTabs("viewer"), ["models", "data"]);
  assert.equal(resolveSettingsTab("members", "viewer"), "models");
  assert.equal(resolveSettingsTab("audit", "editor"), "models");
  assert.equal(resolveSettingsTab("data", "viewer"), "data");
  assert.equal(resolveSettingsTab("audit", "owner"), "audit");
  assert.equal(SETTINGS_LABEL["api-keys"], "API Key");
});

test("providerPills：协议、密钥状态、推理 / 图片能力、上下文（spec §12.2 新增后两项）", () => {
  assert.deepEqual(providerPills(provider()).map((p) => [p.tone, p.label]), [
    ["neutral", "OpenAI 兼容"],
    ["ok", "密钥已加密保存"],
    ["neutral", "推理"],
    ["neutral", "128k 上下文"],
  ]);
  assert.deepEqual(providerPills(provider({ protocol: "openrouter", supportsReasoning: false, supportsImages: true, contextWindow: 200000 }, { hasSecret: false })).map((p) => p.label), [
    "OpenRouter",
    "尚未设置密钥",
    "图片",
    "200k 上下文",
  ]);
  assert.equal(contextLabel(1048576), "1049k 上下文");
});

test("withProtocol：只有新建时切换协议会覆盖 Base URL（基线 §6）", () => {
  const d = providerDraftFrom(null);
  assert.equal(d.baseUrl, BASE_URL.openai);
  assert.equal(withProtocol(d, "anthropic", true).baseUrl, "https://api.anthropic.com");
  assert.equal(withProtocol(d, "openrouter", true).baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(withProtocol(providerDraftFrom(provider()), "anthropic", false).baseUrl, "https://api.openai.com/v1");
});

test("withModel：OpenRouter 下精确匹配目录里的 id 时自动填上下文窗口；其他协议或没匹配到不动", () => {
  const catalogue = [{ id: "anthropic/claude-sonnet-4.5", name: "Claude", contextWindow: 200000 }];
  const or = { ...providerDraftFrom(null), protocol: "openrouter" as const };
  assert.equal(withModel(or, "anthropic/claude-sonnet-4.5", catalogue).contextWindow, "200000");
  assert.equal(withModel(or, "anthropic/claude", catalogue).contextWindow, "128000");
  assert.equal(withModel(providerDraftFrom(null), "anthropic/claude-sonnet-4.5", catalogue).contextWindow, "128000");
});

test("validateProvider：与 providerSchema 一致；没有已存密钥时 API Key 必填；清空的数字是错误而不是 0", () => {
  const fresh = providerDraftFrom(null);
  assert.deepEqual(Object.keys(validateProvider(fresh, { hasSecret: false })).sort(), ["model", "name", "secret"]);
  const ok = { ...fresh, name: "默认", model: "gpt-5", secret: "sk" };
  assert.deepEqual(validateProvider(ok, { hasSecret: false }), {});
  assert.deepEqual(validateProvider({ ...ok, secret: "" }, { hasSecret: true }), {});
  assert.equal(validateProvider({ ...ok, contextWindow: "" }, { hasSecret: true }).contextWindow, "请输入 4096 到 2000000 之间的整数");
  assert.equal(validateProvider({ ...ok, contextWindow: "4095" }, { hasSecret: true }).contextWindow, "请输入 4096 到 2000000 之间的整数");
  assert.equal(validateProvider({ ...ok, maxRetries: "6" }, { hasSecret: true }).maxRetries, "请输入 0 到 5 之间的整数");
  assert.equal(validateProvider({ ...ok, inputCost: "0.25" }, { hasSecret: true }).inputCost, undefined);
  assert.equal(validateProvider({ ...ok, baseUrl: "api.openai.com" }, { hasSecret: true }).baseUrl, "Base URL 要以 http:// 或 https:// 开头");
});

test("toProviderPayload：数字转回数字；API Key 留空不发送", () => {
  const body = toProviderPayload({ ...providerDraftFrom(provider()), inputCost: "0.25" });
  assert.equal(body.data.contextWindow, 128000);
  assert.equal(body.data.inputCost, 0.25);
  assert.equal("secret" in body, false);
  assert.equal(toProviderPayload({ ...providerDraftFrom(provider()), secret: " sk-new " }).secret, "sk-new");
});

test("测试结果文案：成功取回复前 70 个字（基线 §6）", () => {
  assert.equal(testSuccessText("O".repeat(100)), "连接成功：" + "O".repeat(70));
  assert.equal(testFailureText("请先保存模型 API Key"), "连接测试失败：请先保存模型 API Key，请检查 Base URL、API Key 与网络连通性");
});

const fields = (over: any = {}) =>
  renderToStaticMarkup(h(ProviderFields, { draft: providerDraftFrom(provider()), errors: {}, onChange() {}, isNew: false, hasSecret: true, readOnly: false, catalogue: [], ...over }));

test("ProviderFields（所有者）：已有密钥时 API Key 可留空；OpenRouter 下有模型目录 datalist", () => {
  assert.match(fields(), /已保存，留空保持原密钥。/);
  const or = fields({ draft: { ...providerDraftFrom(provider()), protocol: "openrouter" }, catalogue: [{ id: "openai/gpt-5", name: "GPT-5", contextWindow: 400000 }] });
  assert.match(or, /<datalist id="openrouter-models"><option value="openai\/gpt-5">GPT-5<\/option><\/datalist>/);
  assert.match(or, /list="openrouter-models"/);
});

test("ProviderFields（只读）：输入框 readOnly，不显示 API Key 输入框，下拉和勾选框带 aria-disabled", () => {
  const html = fields({ readOnly: true });
  assert.match(html, /<input[^>]*id="provider-name"[^>]*readOnly=""/);
  assert.doesNotMatch(html, /id="provider-secret"/);
  assert.match(html, /API Key 已加密保存。/);
  assert.match(html, /role="combobox"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*role="combobox"/);
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 2, "推理、图片两个能力勾选框");
  for (const box of boxes) assert.match(box, /aria-disabled="true"/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/settings.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/settings/nav.ts'`。

- [ ] **Step 3：新建 `nav.ts` 与 `providers/providerForm.ts`**

```ts
import { SETTINGS_TABS, type SettingsTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";

/** 工作空间设置的六个子页（spec §12.1）。 */
export const SETTINGS_LABEL: Record<SettingsTab, string> = {
  models: "模型连接",
  members: "成员",
  "api-keys": "API Key",
  sandbox: "脚本执行",
  audit: "操作审计",
  data: "数据与存储",
};

/** 非所有者只看得到"模型连接"和"数据与存储"。 */
export function visibleSettingsTabs(role: Role): SettingsTab[] {
  return isOwner(role) ? [...SETTINGS_TABS] : ["models", "data"];
}

/** 非所有者直接访问其他子页时，重定向到"模型连接"（spec §12.1）。 */
export function resolveSettingsTab(tab: SettingsTab, role: Role): SettingsTab {
  return visibleSettingsTabs(role).includes(tab) ? tab : "models";
}
```

```ts
import type { OpenRouterModel, Resource } from "../../../../shared/types";
import type { Pill } from "@/components/ResourceRow";

/** 模型连接（spec §12.2、基线 §6）：列表标签与抽屉表单。数字字段在表单里存文本，保存时才转成数字，清空不会变成 0。 */
export type Protocol = "openai" | "anthropic" | "openrouter";
export const PROTOCOL_LABEL: Record<Protocol, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic", openrouter: "OpenRouter" };
export const PROTOCOL_OPTIONS: { value: Protocol; label: string }[] = [
  { value: "openai", label: "OpenAI / OpenAI 兼容接口" },
  { value: "anthropic", label: "Anthropic Messages" },
  { value: "openrouter", label: "OpenRouter" },
];
export const BASE_URL: Record<Protocol, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
};

export type ProviderDraft = {
  name: string;
  protocol: Protocol;
  baseUrl: string;
  model: string;
  secret: string;
  contextWindow: string;
  inputCost: string;
  outputCost: string;
  cacheRetention: "short" | "long" | "none";
  maxRetries: string;
  supportsReasoning: boolean;
  supportsImages: boolean;
};
export type ProviderField = keyof ProviderDraft;
export type ProviderErrors = Partial<Record<ProviderField, string>>;
/** 会出错的字段按页面顺序排列，值是控件的 DOM id：点「保存」时聚焦第一个出错的字段。 */
export const PROVIDER_FIELD_DOM: [ProviderField, string][] = [
  ["name", "provider-name"],
  ["baseUrl", "provider-baseurl"],
  ["model", "provider-model"],
  ["secret", "provider-secret"],
  ["contextWindow", "provider-context"],
  ["inputCost", "provider-input-cost"],
  ["outputCost", "provider-output-cost"],
  ["maxRetries", "provider-max-retries"],
];

const protocolOf = (v: unknown): Protocol => (v === "anthropic" || v === "openrouter" ? v : "openai");

export function providerDraftFrom(r: Resource | null): ProviderDraft {
  const d = r?.data ?? {};
  return {
    name: r?.name ?? "",
    protocol: protocolOf(d.protocol),
    baseUrl: d.baseUrl ?? BASE_URL.openai,
    model: d.model ?? "",
    secret: "",
    contextWindow: String(d.contextWindow ?? 128000),
    inputCost: String(d.inputCost ?? 0),
    outputCost: String(d.outputCost ?? 0),
    cacheRetention: d.cacheRetention === "long" || d.cacheRetention === "none" ? d.cacheRetention : "short",
    maxRetries: String(d.maxRetries ?? 2),
    supportsReasoning: !!d.supportsReasoning,
    supportsImages: !!d.supportsImages,
  };
}

/** 只有新建时，切换协议会覆盖 Base URL（基线 §6）。 */
export function withProtocol(d: ProviderDraft, protocol: Protocol, isNew: boolean): ProviderDraft {
  return isNew ? { ...d, protocol, baseUrl: BASE_URL[protocol] } : { ...d, protocol };
}

/** 模型 ID 精确匹配 OpenRouter 目录里的某一项时，自动填上下文窗口（基线 §6）。 */
export function withModel(d: ProviderDraft, model: string, catalogue: OpenRouterModel[]): ProviderDraft {
  const hit = d.protocol === "openrouter" ? catalogue.find((m) => m.id === model) : undefined;
  return hit?.contextWindow ? { ...d, model, contextWindow: String(hit.contextWindow) } : { ...d, model };
}

const INT = /^\d+$/;
const DECIMAL = /^\d+(\.\d+)?$/;
function num(text: string, { min, max, integer }: { min: number; max: number; integer: boolean }): number | null {
  const t = text.trim();
  if (!(integer ? INT : DECIMAL).test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}
const RANGE = {
  contextWindow: { min: 4096, max: 2000000, integer: true },
  inputCost: { min: 0, max: 10000, integer: false },
  outputCost: { min: 0, max: 10000, integer: false },
  maxRetries: { min: 0, max: 5, integer: true },
} as const;
const RANGE_TEXT: Record<keyof typeof RANGE, string> = {
  contextWindow: "请输入 4096 到 2000000 之间的整数",
  inputCost: "请输入 0 到 10000 之间的数字",
  outputCost: "请输入 0 到 10000 之间的数字",
  maxRetries: "请输入 0 到 5 之间的整数",
};

/** 与服务端 providerSchema 一致的校验；没有已存密钥时 API Key 必填（基线 §6）。 */
export function validateProvider(d: ProviderDraft, { hasSecret }: { hasSecret: boolean }): ProviderErrors {
  const e: ProviderErrors = {};
  if (!d.name.trim()) e.name = "请输入连接名称";
  else if (d.name.trim().length > 80) e.name = "名称最多 80 个字";
  if (!d.baseUrl.trim()) e.baseUrl = "请输入 Base URL";
  else if (!/^https?:\/\//i.test(d.baseUrl.trim())) e.baseUrl = "Base URL 要以 http:// 或 https:// 开头";
  if (!d.model.trim()) e.model = "请输入模型 ID";
  else if (d.model.trim().length > 200) e.model = "模型 ID 最多 200 个字符";
  if (!hasSecret && !d.secret.trim()) e.secret = "请填写 API Key；无密钥的本地兼容服务可以填 local";
  for (const k of Object.keys(RANGE) as (keyof typeof RANGE)[]) if (num(d[k], RANGE[k]) === null) e[k] = RANGE_TEXT[k];
  return e;
}

export function toProviderPayload(d: ProviderDraft) {
  return {
    kind: "provider" as const,
    name: d.name.trim(),
    data: {
      protocol: d.protocol,
      baseUrl: d.baseUrl.trim(),
      model: d.model.trim(),
      contextWindow: Number(d.contextWindow),
      inputCost: Number(d.inputCost),
      outputCost: Number(d.outputCost),
      cacheRetention: d.cacheRetention,
      supportsReasoning: d.supportsReasoning,
      supportsImages: d.supportsImages,
      maxRetries: Number(d.maxRetries),
    },
    // 留空表示保持原密钥（基线 §6）
    ...(d.secret.trim() ? { secret: d.secret.trim() } : {}),
  };
}

/** "128k 上下文"（spec §12.2 新增）。 */
export const contextLabel = (n: number) => `${Math.round(n / 1000)}k 上下文`;

export function providerPills(r: Resource): Pill[] {
  const d = r.data ?? {};
  return [
    { tone: "neutral", icon: null, label: PROTOCOL_LABEL[protocolOf(d.protocol)] },
    r.hasSecret ? { tone: "ok", icon: "shield", label: "密钥已加密保存" } : { tone: "warn", icon: "alert", label: "尚未设置密钥" },
    ...(d.supportsReasoning ? [{ tone: "neutral" as const, icon: null, label: "推理" }] : []),
    ...(d.supportsImages ? [{ tone: "neutral" as const, icon: null, label: "图片" }] : []),
    { tone: "neutral", icon: null, label: contextLabel(d.contextWindow ?? 128000) },
  ];
}

/** 测试成功："连接成功：" + 回复的前 70 个字（基线 §6）。 */
export const testSuccessText = (message: string) => `连接成功：${message.slice(0, 70)}`;
export const testFailureText = (message: string) => `连接测试失败：${message}，请检查 Base URL、API Key 与网络连通性`;
```

- [ ] **Step 4：新建 `providers/ProviderFields.tsx`**

```tsx
import type { OpenRouterModel } from "../../../../shared/types";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { readOnlyGuard } from "@/components/readOnly";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { PROTOCOL_OPTIONS, withModel, withProtocol, type Protocol, type ProviderDraft, type ProviderErrors } from "./providerForm";

/** 模型连接表单的字段（字段、帮助文字、联动与基线 §6 一致）。只负责显示和改 draft。 */
export function ProviderFields({
  draft: d,
  errors,
  onChange,
  isNew,
  hasSecret,
  readOnly,
  catalogue,
}: {
  draft: ProviderDraft;
  errors: ProviderErrors;
  onChange: (d: ProviderDraft) => void;
  isNew: boolean;
  hasSecret: boolean;
  readOnly: boolean;
  catalogue: OpenRouterModel[];
}) {
  const set = <K extends keyof ProviderDraft>(k: K, v: ProviderDraft[K]) => onChange({ ...d, [k]: v });
  const guard = readOnlyGuard(readOnly);
  const numberInput = (k: "contextWindow" | "inputCost" | "outputCost" | "maxRetries", a: object, step?: string) => (
    <Input {...a} type="number" inputMode="decimal" step={step} className="tabular-nums" value={d[k]} readOnly={readOnly} onChange={(e) => set(k, e.target.value)} />
  );
  return (
    <div className="flex flex-col gap-4">
      <FormRow id="provider-name" label="连接名称" error={errors.name}>
        {(a) => <Input {...a} value={d.name} readOnly={readOnly} onChange={(e) => set("name", e.target.value)} placeholder="例如：团队默认模型" />}
      </FormRow>
      <FormRow id="provider-protocol" label="接口协议" help={isNew ? "切换协议时会换成该协议的默认 Base URL。" : undefined}>
        {(a) => <Pick {...a} {...guard} label="接口协议" value={d.protocol} onChange={(v) => onChange(withProtocol(d, v as Protocol, isNew))} options={PROTOCOL_OPTIONS} />}
      </FormRow>
      <FormRow id="provider-baseurl" label="Base URL" help="OpenAI 兼容接口通常以 /v1 结尾。" error={errors.baseUrl}>
        {(a) => <Input {...a} type="url" className="font-mono" value={d.baseUrl} readOnly={readOnly} onChange={(e) => set("baseUrl", e.target.value)} />}
      </FormRow>
      <FormRow
        id="provider-model"
        label="模型 ID"
        help={
          d.protocol === "openrouter"
            ? catalogue.length
              ? "可从 OpenRouter 模型列表中选择，也可以直接输入任意模型 ID。"
              : "直接输入 OpenRouter 模型 ID，例如 anthropic/claude-sonnet-4.5。"
            : "填写模型服务提供的准确名称。"
        }
        error={errors.model}
      >
        {(a) => (
          <>
            <Input
              {...a}
              className="font-mono"
              value={d.model}
              readOnly={readOnly}
              list={d.protocol === "openrouter" && !readOnly ? "openrouter-models" : undefined}
              onChange={(e) => onChange(withModel(d, e.target.value, catalogue))}
              placeholder={d.protocol === "openrouter" ? "anthropic/claude-sonnet-4.5" : "模型服务中的 model ID"}
            />
            {d.protocol === "openrouter" && !readOnly && (
              <datalist id="openrouter-models">
                {catalogue.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </datalist>
            )}
          </>
        )}
      </FormRow>
      {readOnly ? (
        <p className="m-0 text-caption text-ink-3">{hasSecret ? "API Key 已加密保存。" : "还没有保存 API Key。"}</p>
      ) : (
        <FormRow
          id="provider-secret"
          label="API Key"
          help={hasSecret ? "已保存，留空保持原密钥。" : d.protocol === "openrouter" ? "在 openrouter.ai/keys 创建 Key 后填入。" : "无密钥的本地兼容服务可以填写 local。"}
          error={errors.secret}
        >
          {(a) => (
            <Input {...a} type="password" autoComplete="new-password" value={d.secret} onChange={(e) => set("secret", e.target.value)} placeholder={hasSecret ? "密钥已保存" : "输入 API Key"} />
          )}
        </FormRow>
      )}
      <FormRow id="provider-context" label="上下文窗口 Tokens" help="用于限制传给模型的历史上下文，请按实际模型填写。4096–2000000。" error={errors.contextWindow}>
        {(a) => numberInput("contextWindow", a)}
      </FormRow>
      <div className="grid grid-cols-2 gap-3">
        <FormRow id="provider-input-cost" label="输入单价" help="每百万 token 的价格，用于成本统计。不清楚可留 0。" error={errors.inputCost}>
          {(a) => numberInput("inputCost", a, "0.01")}
        </FormRow>
        <FormRow id="provider-output-cost" label="输出单价" help="每百万 token 的价格。" error={errors.outputCost}>
          {(a) => numberInput("outputCost", a, "0.01")}
        </FormRow>
      </div>
      <FormRow id="provider-cache" label="提示词缓存" help="系统提示词、技能和记忆每轮重复发送，开启缓存能显著降低成本。服务不支持时会被忽略。">
        {(a) => (
          <Pick
            {...a}
            {...guard}
            label="提示词缓存"
            value={d.cacheRetention}
            onChange={(v) => set("cacheRetention", v as ProviderDraft["cacheRetention"])}
            options={[
              { value: "short", label: "短期缓存（推荐）" },
              { value: "long", label: "长期缓存" },
              { value: "none", label: "不缓存" },
            ]}
          />
        )}
      </FormRow>
      <FormRow id="provider-max-retries" label="失败重试次数" help="遇到限流或服务端错误时自动重试，0 表示立即失败。0–5。" error={errors.maxRetries}>
        {(a) => numberInput("maxRetries", a)}
      </FormRow>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1.5 p-0 text-ui font-medium text-ink">模型能力</legend>
        <label className="flex items-center gap-2 text-ui text-ink-2">
          <Checkbox {...guard} checked={d.supportsReasoning} onCheckedChange={(v) => set("supportsReasoning", !!v)} />
          支持推理/思考（Agent 才能设置推理档位）
        </label>
        <label className="flex items-center gap-2 text-ui text-ink-2">
          <Checkbox {...guard} checked={d.supportsImages} onCheckedChange={(v) => set("supportsImages", !!v)} />
          支持图片输入
        </label>
      </fieldset>
    </div>
  );
}
```

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/settings.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 6：新建 `SettingsHeader.tsx`、`providers/ProviderDrawer.tsx`、`providers/ProvidersPage.tsx`**

```tsx
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** 设置子页的页头：衬线标题（18px 档，mockup 06 的"模型连接"）、一句说明、右侧一个主操作。 */
export function SettingsHeader({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-end gap-3 px-8 pt-6 pb-4">
      <div className="min-w-0 flex-1">
        <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{title}</h1>
        <p className="mt-1 mb-0 text-ui text-ink-3">{description}</p>
      </div>
      {action}
    </div>
  );
}

/** 页面级的加载失败：原地显示 + 重试（spec §14.2）。 */
export function LoadError({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mx-8 mb-4 flex items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
      <span className="min-w-0 flex-1">
        {what}加载失败：{message}
      </span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
```

```tsx
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import type { OpenRouterModel, Resource } from "../../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ProviderFields } from "./ProviderFields";
import { PROVIDER_FIELD_DOM, providerDraftFrom, testFailureText, testSuccessText, toProviderPayload, validateProvider } from "./providerForm";

type TestResult = { ok: true; text: string } | { ok: false; text: string };

/**
 * 模型连接抽屉（spec §12.2）。「保存并测试」：后端只能测已保存的配置，所以先保存再测；结果留在抽屉里，同时 toast（裁定 M3-18）。
 * 新建后第一次保存成功，抽屉就地换成这个连接（onSaved 回传 id），不关也不重新挂载，测试结果不丢。
 */
export function ProviderDrawer({
  provider,
  readOnly,
  refresh,
  onClose,
  onSaved,
}: {
  provider: Resource | null;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [base, setBase] = useState(() => providerDraftFrom(provider));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const [catalogue, setCatalogue] = useState<OpenRouterModel[]>([]);
  const dirty = !readOnly && JSON.stringify(draft) !== JSON.stringify(base);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateProvider(draft, { hasSecret: !!provider?.hasSecret });
  const errors = tried ? all : {};

  // OpenRouter 模型目录：只有所有者能拉（服务端 requireOwner），失败时静默（基线 §6）
  useEffect(() => {
    if (readOnly || draft.protocol !== "openrouter" || catalogue.length) return;
    let live = true;
    api<{ models: OpenRouterModel[] }>("/providers/openrouter/models")
      .then((r) => live && setCatalogue(r.models ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [readOnly, draft.protocol, catalogue.length]);

  const save = async (): Promise<Resource | null> => {
    setTried(true);
    const first = PROVIDER_FIELD_DOM.find(([f]) => all[f]);
    if (first) {
      document.getElementById(first[1])?.focus();
      return null;
    }
    setBusy("save");
    try {
      const body = toProviderPayload(draft);
      const saved = provider ? await put<Resource>(`/resources/${provider.id}`, body) : await post<Resource>("/resources", body);
      await refresh().catch(() => {});
      toast.success("模型连接已保存");
      const next = providerDraftFrom(saved);
      setBase(next);
      setDraft(next);
      setTried(false);
      onSaved(saved.id);
      return saved;
    } catch (e) {
      toast.error(`保存模型连接失败：${(e as Error).message}`);
      return null;
    } finally {
      setBusy(null);
    }
  };

  const saveAndTest = async () => {
    const target = !provider || dirty ? await save() : provider;
    if (!target) return;
    setBusy("test");
    setResult(null);
    try {
      const r = await post<{ message: string }>(`/providers/${target.id}/test`);
      setResult({ ok: true, text: testSuccessText(r.message) });
      toast.success(testSuccessText(r.message));
    } catch (e) {
      const text = testFailureText((e as Error).message);
      setResult({ ok: false, text });
      toast.error(text);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Drawer
        open
        onClose={readOnly ? onClose : guard.requestClose}
        busy={!!busy}
        eyebrow="模型连接"
        title={provider?.name ?? "添加模型连接"}
        description={readOnly ? "只有工作空间所有者可以修改模型连接。" : "保存后，在 Agent 的「模型与运行」里选择它；不会自动切换已有 Agent。"}
        footer={
          readOnly ? (
            <Button variant="secondary" className="ml-auto" onClick={onClose}>
              关闭
            </Button>
          ) : (
            <div className="flex w-full items-center gap-2">
              <Button variant="ghost" disabled={!!busy} onClick={() => void saveAndTest()}>
                {busy === "test" && <Spinner label="测试中" className="size-3.5" />}
                {!provider || dirty ? "保存并测试" : "测试"}
              </Button>
              <span className="ml-auto" />
              <Button variant="secondary" disabled={!!busy} onClick={guard.requestClose}>
                取消
              </Button>
              <Button type="submit" form="provider-form" disabled={!!busy || (!!provider && !dirty)}>
                {busy === "save" && <Spinner label="保存中" className="size-3.5" />}
                保存
              </Button>
            </div>
          )
        }
      >
        {result && (
          <div role="status" className="mb-4">
            {result.ok ? (
              <StatusPill tone="ok">{result.text}</StatusPill>
            ) : (
              <p className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">{result.text}</p>
            )}
          </div>
        )}
        <form
          id="provider-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save().then((saved) => saved && onClose());
          }}
        >
          <ProviderFields draft={draft} errors={errors} onChange={setDraft} isNew={!provider} hasSecret={!!provider?.hasSecret} readOnly={readOnly} catalogue={catalogue} />
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

```tsx
import { useEffect, useRef, useState } from "react";
import { Plus, Server } from "lucide-react";
import { toast } from "sonner";
import { del, post } from "@/api";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, usageText } from "@/app/usage";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ResourceRow } from "@/components/ResourceRow";
import { Button } from "@/components/ui/button";
import { SettingsHeader } from "../SettingsHeader";
import { ProviderDrawer } from "./ProviderDrawer";
import { providerPills, testFailureText, testSuccessText } from "./providerForm";

/**
 * 设置 · 模型连接（spec §12.2）：所有人能看，只有所有者能写。「测试」测的是已保存的配置（POST /providers/:id/test），
 * 同一时间只测一个（基线 §6），正在测试时页头下写明是哪一个。
 */
export function ProvidersPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const owner = isOwner(data.workspace.role);
  const providers = data.resources.filter((r) => r.kind === "provider");
  // key 只在打开抽屉时变：新建后第一次保存会把 id 换成新连接，抽屉不重新挂载（测试结果不丢）
  const [drawer, setDrawer] = useState<{ key: number; id: string | null } | null>(null);
  const opened = useRef(0);
  const open = (id: string | null) => setDrawer({ key: ++opened.current, id });
  const [testing, setTesting] = useState<Resource | null>(null);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const shown = useRef<Resource | null>(null);
  const current = drawer?.id ? (providers.find((p) => p.id === drawer.id) ?? null) : null;
  useEffect(() => {
    if (drawer?.id && !current) setDrawer(null);
  }, [drawer?.id, current]);
  const target = deleting ?? shown.current;

  const test = async (p: Resource) => {
    setTesting(p);
    try {
      const r = await post<{ message: string }>(`/providers/${p.id}/test`);
      toast.success(testSuccessText(r.message));
    } catch (e) {
      toast.error(testFailureText((e as Error).message));
    } finally {
      setTesting(null);
    }
  };

  const add = owner ? (
    <Button onClick={() => open(null)}>
      <Plus />
      添加模型
    </Button>
  ) : null;

  return (
    <>
      <SettingsHeader title="模型连接" description="保存后，在 Agent 的「模型与运行」里选择它。支持 OpenAI、Anthropic 和 OpenAI 兼容接口。" action={add} />
      {testing && (
        <p role="status" className="mx-8 mt-0 mb-3 text-caption text-ink-3">
          正在测试「{testing.name}」，一次只能测试一个连接。
        </p>
      )}
      {providers.length === 0 ? (
        <EmptyState
          icon={Server}
          title="添加模型，开始真实运行"
          description={`未配置模型时，可以用明确标注的演示模式体验技能加载和会话流程。${owner ? "" : "请联系工作空间所有者添加。"}`}
          action={add ?? undefined}
        />
      ) : (
        <ul aria-label="模型连接" className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {providers.map((p) => (
            <ResourceRow
              key={p.id}
              icon={<Server />}
              name={p.name}
              description={{ text: `${p.data?.model ?? ""} · ${p.data?.baseUrl ?? ""}`, tone: "muted", mono: true }}
              pills={providerPills(p)}
              usage={usageText(agentsUsing(p, data.resources).length)}
              primary={
                owner
                  ? { label: testing?.id === p.id ? "测试中…" : "测试", busy: testing?.id === p.id, disabled: !!testing && testing.id !== p.id, onClick: () => void test(p) }
                  : { label: "查看", onClick: () => open(p.id) }
              }
              menu={
                owner
                  ? [
                      { key: "edit", label: "编辑", onSelect: () => open(p.id) },
                      {
                        key: "delete",
                        label: "删除",
                        destructive: true,
                        onSelect: () => {
                          shown.current = p;
                          setDeleting(p);
                        },
                      },
                    ]
                  : []
              }
              menuLabel={`更多操作 · ${p.name}`}
            />
          ))}
        </ul>
      )}
      {drawer && (
        <ProviderDrawer
          key={drawer.key}
          provider={current}
          readOnly={!owner}
          refresh={refresh}
          onClose={() => setDrawer(null)}
          onSaved={(id) => setDrawer((d) => (d ? { ...d, id } : d))}
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除模型连接『${target?.name ?? ""}』？`}
        description="删除后无法恢复。仍有 Agent 在用这个连接时不能删除，需要先在它们的「模型与运行」里换成其他连接。"
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix="删除模型连接失败："
        successMessage="模型连接已删除"
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
```

- [ ] **Step 7：新建 `SettingsPage.tsx`**

Task 9、10 只改这里的 import 与右侧内容那一段（`{shown === "models" ? (` 开始的三元表达式）：

```tsx
import { useEffect } from "react";
import type { Bootstrap } from "../../../shared/types";
import type { SettingsTab } from "@/app/routes";
import { isOwner, ROLE_LABEL } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { PermissionNote } from "@/components/PermissionNote";
import { cn } from "@/lib/utils";
import { ProvidersPage } from "./providers/ProvidersPage";
import { SETTINGS_LABEL, resolveSettingsTab, visibleSettingsTabs } from "./nav";

/**
 * 工作空间设置 #/settings/:tab（spec §12.1）：左侧二级导航，顶部是工作空间名称。
 * 非所有者只看得到"模型连接"和"数据与存储"，页顶有一条说明；直接访问其他子页时就地换成"模型连接"（不留历史）。
 */
export function SettingsPage({ tab, data, refresh }: { tab: SettingsTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const tabs = visibleSettingsTabs(role);
  const shown = resolveSettingsTab(tab, role);
  useEffect(() => {
    if (shown !== tab) replaceRoute({ name: "settings", tab: shown });
  }, [shown, tab]);

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="设置分区" className="flex w-48 shrink-0 flex-col gap-px border-r border-divider px-3 py-6">
        <p className="m-0 truncate px-2.5 pb-1.5 text-micro text-ink-3">{data.workspace.name}</p>
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            aria-current={t === shown ? "page" : undefined}
            onClick={() => go({ name: "settings", tab: t })}
            className={cn(
              "flex h-8 w-full items-center rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus",
              t === shown && "bg-selected font-medium text-ink hover:bg-selected",
            )}
          >
            {SETTINGS_LABEL[t]}
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {!isOwner(role) && (
          <PermissionNote className="mx-8 mt-6">
            你是{ROLE_LABEL[role]}：可以查看模型连接和数据与存储；成员、API Key、脚本执行和操作审计只有工作空间所有者可以管理。
          </PermissionNote>
        )}
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : (
          // 过渡（裁定 M3-19）：其余子页在 Task 9、10 接入
          <p className="mx-8 mt-6 mb-0 text-ui text-ink-3">这个子页在后续 Task 接入。</p>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 8：`src/app/RouteView.tsx` 的设置页换新页面，删除旧设置页**

去掉旧 `Settings` 的 import 和只剩它在用的 `legacy()`，加 `SettingsPage`；`LegacyPage` 暂时留给 `App.tsx` 的登录页（Task 11 删）：

1. 删掉：

```tsx
import Settings from "@/components/Settings";
```

2. 在

```tsx
import { SessionsPage } from "@/features/sessions/SessionsPage";
```

   之后加一行：

```tsx
import { SettingsPage } from "@/features/settings/SettingsPage";
```

3. 把

```tsx
      return legacy(<Settings key={ws} data={data} refresh={refresh} />);
```

   改为

```tsx
      return <SettingsPage key={ws} tab={route.tab} data={data} refresh={refresh} />;
```

4. 删掉：

```tsx
const legacy = (page: ReactNode) => <LegacyPage>{page}</LegacyPage>;
```

5. 把

```tsx
 * M1–M3 某个页面换成新实现后，去掉它外面的 legacy(…)。登录页（App.tsx）同样包了一层。
```

   改为

```tsx
 * 旧页面都已换掉，只剩登录页（App.tsx）还包着它，Task 11 删。
```

6. 把

```tsx
 * 路由 → 页面。M3 逐个换成新页面，只剩工作空间设置还是旧页面（Task 8 换掉）。
```

   改为

```tsx
 * 路由 → 页面。M3 之后全部是新页面；LegacyPage 只剩登录页在用（Task 11 删）。
```

Run: `grep -rnE 'components/Settings|from "\./Settings"' src tests scripts`
Expected：没有输出（`SettingsPage` 的 import 是 `@/features/settings/...`，不会命中）。

```bash
git rm -q src/components/Settings.tsx
```

- [ ] **Step 9：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过；走查的"设置-模型"截图是新页面。

- [ ] **Step 10：浏览器实跑**

存 `/tmp/m3-browser/t8.mjs`（端口 3458，带假模型服务与 OpenRouter 目录 4458）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp(
  "t8",
  3458,
  async ({ page, remote, api, shot, check, becomeRole, bootstrap, open, drawer, confirm, gone, note }) => {
    await open("#/settings/models");
    const nav = page.getByRole("navigation", { name: "设置分区" });
    check((await nav.getByRole("button").allInnerTexts()).join("|") === "模型连接|成员|API Key|脚本执行|操作审计|数据与存储", "所有者看到六个子页");
    check((await nav.getByRole("button", { name: "模型连接" }).getAttribute("aria-current")) === "page", "当前子页高亮");
    await nav.getByText("Martech 工作空间").waitFor();
    await page.getByRole("heading", { name: "添加模型，开始真实运行" }).waitFor();
    await shot("模型连接-空");

    // 新建：只有新建时切换协议会覆盖 Base URL；OpenRouter 目录精确匹配时自动填上下文窗口（spec §17 第 11 条）
    await page.getByRole("button", { name: "添加模型", exact: true }).first().click();
    const baseUrl = drawer().getByLabel("Base URL");
    check((await baseUrl.inputValue()) === "https://api.openai.com/v1", "默认 OpenAI 的 Base URL");
    await drawer().getByRole("combobox", { name: "接口协议" }).click();
    await page.getByRole("option", { name: "Anthropic Messages" }).click();
    check((await baseUrl.inputValue()) === "https://api.anthropic.com", "新建时切到 Anthropic 覆盖 Base URL");
    await drawer().getByRole("combobox", { name: "接口协议" }).click();
    await page.getByRole("option", { name: "OpenRouter" }).click();
    check((await baseUrl.inputValue()) === "https://openrouter.ai/api/v1", "切到 OpenRouter 覆盖 Base URL");
    await drawer().getByText("可从 OpenRouter 模型列表中选择").waitFor();
    await drawer().getByLabel("模型 ID").fill("anthropic/claude-sonnet-4.5");
    check((await drawer().getByLabel("上下文窗口 Tokens").inputValue()) === "200000", "精确匹配目录后自动填上下文窗口");
    await drawer().getByLabel("连接名称").fill("假 OpenRouter");
    await baseUrl.fill(`${remote}/v1`);
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await drawer().getByText("请填写 API Key；无密钥的本地兼容服务可以填 local").waitFor();
    await drawer().getByLabel("API Key").fill("k");
    // 保存并测试：后端只测已保存的配置，所以先保存；结果留在抽屉里（裁定 M3-18）
    await drawer().getByRole("button", { name: "保存并测试", exact: true }).click();
    await drawer().getByRole("status").getByText("连接成功：OK").waitFor();
    await drawer().getByRole("heading", { name: "假 OpenRouter" }).waitFor();
    check((await drawer().getByRole("button", { name: "测试", exact: true }).count()) === 1, "保存后抽屉就地变成这个连接，按钮变成「测试」");
    await shot("保存并测试");
    await page.keyboard.press("Escape");
    await gone("drawer");

    const rows = page.getByRole("list", { name: "模型连接", exact: true }).getByRole("listitem");
    const row = rows.filter({ hasText: "假 OpenRouter" });
    await row.getByText(`anthropic/claude-sonnet-4.5 · ${remote}/v1`).waitFor();
    check(/font-mono/.test(await row.getByText(`anthropic/claude-sonnet-4.5 · ${remote}/v1`).getAttribute("class")), "模型与 Base URL 用等宽字体");
    for (const label of ["OpenRouter", "密钥已加密保存", "200k 上下文"]) await row.getByText(label, { exact: true }).waitFor();
    await row.getByText("未使用").waitFor();
    await row.getByRole("button", { name: "测试", exact: true }).click();
    await page.getByText("连接成功：OK").last().waitFor();

    // 数字字段清空是错误，不会变成 0
    await row.getByRole("button", { name: "更多操作 · 假 OpenRouter" }).click();
    await page.getByRole("menuitem", { name: "编辑", exact: true }).click();
    await drawer().getByLabel("上下文窗口 Tokens").fill("");
    await drawer().getByRole("button", { name: "保存", exact: true }).click();
    await drawer().getByText("请输入 4096 到 2000000 之间的整数").waitFor();
    check((await drawer().getByLabel("上下文窗口 Tokens").getAttribute("aria-invalid")) === "true", "上下文窗口标红");
    await page.keyboard.press("Escape");
    await confirm().getByRole("button", { name: "放弃更改", exact: true }).click();
    await gone("drawer");

    // 被 Agent 用着的模型连接不能删（Review Focus 2）
    const agent = (await bootstrap()).resources.find((r) => r.kind === "agent");
    const provider = (await bootstrap()).resources.find((r) => r.kind === "provider");
    await api("PUT", `/resources/${agent.id}`, { kind: "agent", name: agent.name, data: { ...agent.data, providerId: provider.id } });
    await open("#/settings/models");
    await row.getByText("1 个 Agent 使用").waitFor();
    await row.getByRole("button", { name: "更多操作 · 假 OpenRouter" }).click();
    await page.getByRole("menuitem", { name: "删除", exact: true }).click();
    await confirm().getByText("「落地页诊断助手」还在使用它").waitFor();
    check(await confirm().getByRole("button", { name: "确认删除", exact: true }).isDisabled(), "被使用的模型连接不能删");
    await confirm().getByRole("button", { name: "取消", exact: true }).click();

    // 编辑者、查看者：只看得到两个子页；直接访问其他子页被换成模型连接；抽屉只读（spec §12.1，Review Focus 4）
    for (const [role, label, hash] of [
      ["editor", "编辑者", "#/settings/members"],
      ["viewer", "查看者", "#/settings/audit"],
    ]) {
      await becomeRole(role);
      await open(hash);
      await page.waitForURL((u) => u.hash === "#/settings/models");
      check((await nav.getByRole("button").allInnerTexts()).join("|") === "模型连接|数据与存储", `${label}只看到模型连接和数据与存储`);
      await note(`你是${label}：可以查看模型连接和数据与存储`).waitFor();
      check((await page.getByRole("button", { name: "添加模型" }).count()) === 0 && (await row.getByRole("button", { name: "测试" }).count()) === 0, `${label}看不到添加和测试`);
      await row.getByRole("button", { name: "查看", exact: true }).click();
      check((await drawer().getByLabel("连接名称").getAttribute("readonly")) !== null, `${label}的抽屉只读`);
      check((await drawer().getByLabel("API Key").count()) === 0, `${label}看不到 API Key 输入框`);
      await shot(`${role}-设置`);
      await page.keyboard.press("Escape");
      await gone("drawer");
      await becomeRole("owner");
    }
  },
  { mock: true },
);
```

Run: `node /tmp/m3-browser/t8.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t8/`。

- [ ] **Step 11：提交**

```bash
FILES="src/features/settings/nav.ts src/features/settings/SettingsHeader.tsx src/features/settings/SettingsPage.tsx src/features/settings/providers/providerForm.ts src/features/settings/providers/ProviderFields.tsx src/features/settings/providers/ProviderDrawer.tsx src/features/settings/providers/ProvidersPage.tsx src/app/RouteView.tsx tests/settings.test.ts"
git add $FILES
git commit -m "feat(settings): 工作空间设置骨架与模型连接子页——六个子页的左侧导航、非所有者只看两个并就地重定向、能力与上下文标签、抽屉里的保存并测试；其余子页在后续 Task 接入；删除旧设置页

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES src/components/Settings.tsx
```

---

### Task 9：「成员」与「API Key」子页——加载 / 失败 / 空状态、添加成员抽屉、创建 Key 抽屉、明文只显示一次的弹窗

**Files:**
- Create: `src/features/settings/members/members.ts`, `MembersPage.tsx`, `src/features/settings/apiKeys/apiKeys.ts`, `KeyRevealDialog.tsx`, `ApiKeysPage.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`（成员、API Key 换新子页，只改两段）
- Test: `tests/settings-people.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `FormRow`、`Pick`、`useDiscardGuard`、`ConfirmDialog`；Task 2 的 `ResourceRow`、`Pill`；Task 8 的 `SettingsHeader`、`LoadError`；`copyText(text): Promise<boolean>`（`src/components/CopyButton.tsx:7`）；`api` / `post` / `del`；M0 的 `Drawer`、`Dialog*`、`Checkbox`、`Skeleton`、`StatusPill`、`EmptyState`。
- Produces：
  - `members.ts`：`Member = { id; name; email; role }`、`MemberDraft`、`MemberErrors`、`EMPTY_MEMBER`、`validateMember(d)`（与 `accountSchema` 一致）、`canRemoveMember(m, selfId)`（不是所有者、不是自己）。
  - `apiKeys.ts`：`ApiKeyRecord`（m3-facts §7 的字段）、`keyStatus(k, now): "revoked" | "expired" | "active"`、`keyPills(k, now): Pill[]`（裁定 M3-15）、`keyDescription(k)`（范围、最近使用、创建时间、过期时间）、`ApiKeyDraft`、`EMPTY_KEY`、`MAX_KEY_AGENTS = 50`、`validateApiKey(d)`、`toApiKeyPayload(d)`（有效天数 0 不发送 `expiresInDays`）。
  - `KeyRevealDialog({ secret, onClose })`（五种意外关闭都先确认，裁定 M3-10）、`MembersPage({ data })`、`ApiKeysPage({ data })`。

- [ ] **Step 1：写失败测试 `tests/settings-people.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { canRemoveMember, validateMember, EMPTY_MEMBER } from "../src/features/settings/members/members.ts";
import { keyDescription, keyPills, keyStatus, toApiKeyPayload, validateApiKey, EMPTY_KEY } from "../src/features/settings/apiKeys/apiKeys.ts";

const NOW = new Date(2026, 8, 29, 12, 0).getTime();
const key = (over: any = {}) => ({ id: "key_1", name: "CI", role: "editor", agentIds: [], createdAt: new Date(2026, 8, 28, 19, 26).getTime(), lastUsedAt: null, expiresAt: null, revokedAt: null, ...over });

test("validateMember：与 accountSchema 一致（姓名 1–60、邮箱、密码 ≥10）", () => {
  assert.deepEqual(Object.keys(validateMember(EMPTY_MEMBER)).sort(), ["email", "name", "password"]);
  assert.deepEqual(validateMember({ name: "小王", email: "w@example.com", password: "0123456789", role: "viewer" }), {});
  assert.equal(validateMember({ name: "小王", email: "w@example", password: "0123456789", role: "viewer" }).email, "请输入有效的邮箱");
  assert.equal(validateMember({ name: "小王", email: "w@example.com", password: "012345678", role: "viewer" }).password, "初始密码至少 10 个字符");
});

test("canRemoveMember：所有者和自己都不能移除", () => {
  assert.equal(canRemoveMember({ id: "u1", name: "a", email: "", role: "owner" }, "u2"), false);
  assert.equal(canRemoveMember({ id: "u2", name: "a", email: "", role: "editor" }, "u2"), false);
  assert.equal(canRemoveMember({ id: "u3", name: "a", email: "", role: "viewer" }, "u2"), true);
});

test("keyStatus / keyPills：过期的 Key 标「已过期」（中性），不再显示「启用中」；吊销也用中性色（裁定 M3-15）", () => {
  assert.equal(keyStatus(key(), NOW), "active");
  assert.equal(keyStatus(key({ expiresAt: NOW - 1 }), NOW), "expired");
  assert.equal(keyStatus(key({ expiresAt: NOW - 1, revokedAt: NOW - 5 }), NOW), "revoked");
  assert.deepEqual(keyPills(key({ role: "viewer", expiresAt: NOW - 1 }) as any, NOW).map((p) => [p.tone, p.label]), [
    ["neutral", "只读"],
    ["neutral", "已过期"],
  ]);
  assert.deepEqual(keyPills(key() as any, NOW)[1], { tone: "ok", icon: "check", label: "启用中" });
  assert.deepEqual(keyPills(key({ revokedAt: NOW }) as any, NOW)[1], { tone: "neutral", icon: "slash", label: "已吊销" });
});

test("keyDescription：访问范围、最近使用、创建时间、过期时间（spec §12.3 新增后两项）", () => {
  assert.equal(keyDescription(key() as any), "可访问全部 Agent · 尚未使用 · 创建于 9/28 19:26 · 长期有效");
  assert.equal(
    keyDescription(key({ agentIds: ["a1"], lastUsedAt: new Date(2026, 8, 29, 9, 5).getTime(), expiresAt: new Date(2026, 9, 28, 19, 26).getTime() }) as any),
    "限定 1 个 Agent · 最近使用 9/29 09:05 · 创建于 9/28 19:26 · 10/28 19:26 过期",
  );
});

test("validateApiKey / toApiKeyPayload：有效天数 0 表示长期有效，这时不发送 expiresInDays（spec §17 第 12 条）", () => {
  assert.equal(validateApiKey(EMPTY_KEY).name, "请写清用途，方便日后吊销");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "3651" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.equal(validateApiKey({ ...EMPTY_KEY, name: "CI", days: "1.5" }).days, "请输入 0 到 3650 之间的整数，0 表示长期有效");
  assert.deepEqual(toApiKeyPayload({ name: " CI ", role: "viewer", agentIds: ["a1"], days: "0" }), { name: "CI", role: "viewer", agentIds: ["a1"] });
  assert.deepEqual(toApiKeyPayload({ name: "CI", role: "editor", agentIds: [], days: "30" }), { name: "CI", role: "editor", agentIds: [], expiresInDays: 30 });
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/settings-people.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/settings/members/members.ts'`。

- [ ] **Step 3：新建 `members/members.ts` 与 `apiKeys/apiKeys.ts`**

```ts
/** 成员（spec §12.5、基线 §6）：列表与"添加成员"表单的纯函数。不做修改已有成员的角色（spec §12.5）。 */
export type Member = { id: string; name: string; email: string; role: "owner" | "editor" | "viewer" };
export type MemberDraft = { name: string; email: string; password: string; role: "editor" | "viewer" };
export type MemberErrors = Partial<Record<keyof MemberDraft, string>>;
export const EMPTY_MEMBER: MemberDraft = { name: "", email: "", password: "", role: "editor" };

/** 与服务端 accountSchema 一致：姓名 1–60、邮箱、密码 10–128（邮箱已存在时仍然必填，但不会改原密码）。 */
export function validateMember(d: MemberDraft): MemberErrors {
  const e: MemberErrors = {};
  if (!d.name.trim()) e.name = "请输入姓名";
  else if (d.name.trim().length > 60) e.name = "姓名最多 60 个字";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim())) e.email = "请输入有效的邮箱";
  if (d.password.length < 10) e.password = "初始密码至少 10 个字符";
  else if (d.password.length > 128) e.password = "初始密码最多 128 个字符";
  return e;
}

/** 可以移除的成员：不是所有者，也不是自己（服务端不允许移除自己，删所有者会被静默跳过，m3-facts §6.1）。 */
export const canRemoveMember = (m: Member, selfId: string) => m.role !== "owner" && m.id !== selfId;
```

```ts
import type { Pill } from "@/components/ResourceRow";
import { formatTime } from "@/lib/format";

/** API Key（spec §12.3、基线 §6）。记录的字段见 server/store.ts 的 ApiKeyRecord。 */
export type ApiKeyRecord = {
  id: string;
  name: string;
  role: "editor" | "viewer";
  agentIds: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
};

/** 状态：吊销优先；过了 expiresAt 就是已过期（服务端 contextForApiKey 用同一个判断拒绝它）。 */
export function keyStatus(k: Pick<ApiKeyRecord, "revokedAt" | "expiresAt">, now: number): "revoked" | "expired" | "active" {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt < now) return "expired";
  return "active";
}

/**
 * 标签：权限；状态——启用中（成功色）、已过期（中性，spec §12.3）、已吊销（中性：这是主动操作，
 * 不是故障，红色只留给故障，基线 §0；裁定 M3-15）。
 */
export function keyPills(k: ApiKeyRecord, now: number): Pill[] {
  const status = keyStatus(k, now);
  return [
    { tone: "neutral", icon: null, label: k.role === "editor" ? "可编辑" : "只读" },
    status === "active"
      ? { tone: "ok", icon: "check", label: "启用中" }
      : status === "expired"
        ? { tone: "neutral", icon: "clock", label: "已过期" }
        : { tone: "neutral", icon: "slash", label: "已吊销" },
  ];
}

/** 描述行：访问范围 · 最近使用 · 创建时间 · 过期时间（后两项是 spec §12.3 新增的）。 */
export function keyDescription(k: ApiKeyRecord): string {
  return [
    k.agentIds.length ? `限定 ${k.agentIds.length} 个 Agent` : "可访问全部 Agent",
    k.lastUsedAt ? `最近使用 ${formatTime(k.lastUsedAt)}` : "尚未使用",
    `创建于 ${formatTime(k.createdAt)}`,
    k.expiresAt ? `${formatTime(k.expiresAt)} 过期` : "长期有效",
  ].join(" · ");
}

export type ApiKeyDraft = { name: string; role: "editor" | "viewer"; agentIds: string[]; days: string };
export const EMPTY_KEY: ApiKeyDraft = { name: "", role: "editor", agentIds: [], days: "0" };
export const MAX_KEY_AGENTS = 50;

export function validateApiKey(d: ApiKeyDraft): Partial<Record<"name" | "days", string>> {
  const e: Partial<Record<"name" | "days", string>> = {};
  if (!d.name.trim()) e.name = "请写清用途，方便日后吊销";
  else if (d.name.trim().length > 80) e.name = "用途名称最多 80 个字";
  if (!/^\d+$/.test(d.days.trim()) || Number(d.days) > 3650) e.days = "请输入 0 到 3650 之间的整数，0 表示长期有效";
  return e;
}

/** 有效天数为 0 时不发送这个字段（服务端要求 ≥1，基线 §6、spec §17 第 12 条）。 */
export function toApiKeyPayload(d: ApiKeyDraft) {
  const days = Number(d.days);
  return { name: d.name.trim(), role: d.role, agentIds: d.agentIds, ...(days > 0 ? { expiresInDays: days } : {}) };
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/settings-people.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 5：新建 `MembersPage.tsx`、`KeyRevealDialog.tsx`、`ApiKeysPage.tsx`**

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { ROLE_LABEL } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { EMPTY_MEMBER, canRemoveMember, validateMember, type Member } from "./members";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; members: Member[] };

/** 设置 · 成员（spec §12.5）：列表、添加、移除，补上加载状态和空状态。只有所有者进得来。 */
export function MembersPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const shown = useRef<Member | null>(null);
  const reload = useCallback(() => {
    setLoad((l) => (l.status === "ready" ? l : { status: "loading" }));
    return api<Member[]>("/members")
      .then((members) => setLoad({ status: "ready", members }))
      .catch((e) => setLoad({ status: "error", message: (e as Error).message }));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const target = removing ?? shown.current;
  const add = (
    <Button onClick={() => setAdding(true)}>
      <Plus />
      添加成员
    </Button>
  );

  return (
    <>
      <SettingsHeader title="成员" description="已有账户会直接加入；新账户使用你设置的初始密码。不会发送邮件。" action={add} />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label="正在加载成员">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {load.status === "error" && <LoadError what="成员列表" message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && (
        <>
          <ul aria-label="成员" className="mx-8 mt-0 mb-4 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
            {load.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-ui font-medium text-ink-2">
                  {m.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 truncate text-ui font-semibold text-ink">
                    {m.name}
                    {m.id === data.user.id && <span className="font-normal text-ink-3">（你）</span>}
                  </p>
                  <p className="m-0 truncate text-caption text-ink-3">{m.email}</p>
                </div>
                <StatusPill tone="neutral" icon={null}>
                  {ROLE_LABEL[m.role]}
                </StatusPill>
                {canRemoveMember(m, data.user.id) ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`移除 ${m.name}`}
                    onClick={() => {
                      shown.current = m;
                      setRemoving(m);
                    }}
                  >
                    <Trash2 />
                  </Button>
                ) : (
                  <span className="size-7" />
                )}
              </li>
            ))}
          </ul>
          {load.members.length <= 1 && (
            <EmptyState compact icon={Users} title="还没有其他成员" description="添加成员后，他们可以用自己的账号登录这个工作空间。" action={add} />
          )}
        </>
      )}
      {adding && <MemberDrawer onClose={() => setAdding(false)} onAdded={reload} />}
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`移除成员『${target?.name ?? ""}』？`}
        description="移除后该账户立刻失去当前工作空间的访问权；需要恢复时可以用同一邮箱重新添加。"
        confirmLabel="确认移除"
        errorPrefix="移除成员失败："
        successMessage="已移除成员"
        onConfirm={async () => {
          await del(`/members/${removing!.id}`);
          await reload();
        }}
      />
    </>
  );
}

function MemberDrawer({ onClose, onAdded }: { onClose: () => void; onAdded: () => Promise<void> }) {
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(EMPTY_MEMBER);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateMember(draft);
  const errors = tried ? all : {};
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const submit = async () => {
    setTried(true);
    const first = (["name", "email", "password"] as const).find((k) => all[k]);
    if (first) {
      document.getElementById(`member-${first}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      await post("/members", { ...draft, name: draft.name.trim(), email: draft.email.trim() });
      await onAdded();
      toast.success("成员已添加");
      onClose();
    } catch (e) {
      toast.error(`添加成员失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={saving}
        eyebrow="成员"
        title="添加工作空间成员"
        description="已有账户会直接加入；新账户使用你设置的初始密码。不会发送邮件。"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              取消
            </Button>
            <Button type="submit" form="member-form" disabled={saving}>
              {saving && <Spinner label="添加中" className="size-3.5" />}
              添加成员
            </Button>
          </div>
        }
      >
        <form
          id="member-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FormRow id="member-name" label="姓名" error={errors.name}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => set("name", e.target.value)} />}
          </FormRow>
          <FormRow id="member-email" label="邮箱" error={errors.email}>
            {(a) => <Input {...a} type="email" value={draft.email} onChange={(e) => set("email", e.target.value)} />}
          </FormRow>
          <FormRow id="member-password" label="初始密码" help="至少 10 个字符。如果邮箱已存在，不会修改其原密码。" error={errors.password}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={draft.password} onChange={(e) => set("password", e.target.value)} />}
          </FormRow>
          <FormRow id="member-role" label="角色">
            {(a) => (
              <Pick
                {...a}
                label="角色"
                value={draft.role}
                onChange={(v) => set("role", v as "editor" | "viewer")}
                options={[
                  { value: "editor", label: "编辑者：构建 Agent、运行会话、管理技能与记忆" },
                  { value: "viewer", label: "查看者：只能查看当前工作空间内容" },
                ]}
              />
            )}
          </FormRow>
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

```tsx
import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { copyText } from "@/components/CopyButton";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * 新建 API Key 后的明文弹窗（spec §12.3）：明文只显示这一次。
 * - 按 ✕、Esc、点遮罩，以及浏览器后退、刷新，都先确认"关闭后无法再次查看这个 Key"（后两者是裁定 M3-10）；「我已保存」直接关；
 * - 没有 navigator.clipboard（非安全上下文）或浏览器拒绝时，自动选中文本并提示按 Cmd/Ctrl+C。
 */
export function KeyRevealDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [manual, setManual] = useState(false);
  const guard = useDiscardGuard({
    active: true,
    onDiscard: onClose,
    title: "关闭后无法再次查看这个 Key",
    description: "这是唯一一次显示明文。确认已经把它存进密钥管理器了，再关闭。",
    confirmLabel: "仍要关闭",
  });
  const copy = async () => {
    if (await copyText(secret)) {
      toast.success("已复制到剪贴板");
      return;
    }
    box.current?.focus();
    box.current?.select();
    setManual(true);
  };
  return (
    <>
      <Dialog open onOpenChange={(v) => !v && guard.requestClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存好这个 API Key</DialogTitle>
            <DialogDescription>这是唯一一次显示明文。关闭后无法再次查看，请立刻存进你的密钥管理器。</DialogDescription>
          </DialogHeader>
          <textarea
            ref={box}
            readOnly
            rows={2}
            aria-label="API Key 明文"
            value={secret}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full resize-none rounded-md border border-border-strong bg-surface-2 px-2.5 py-2 font-mono text-caption break-all text-ink outline-none focus-visible:shadow-focus"
          />
          {manual && (
            <p role="status" className="m-0 text-caption text-warn-fg">
              浏览器没有开放剪贴板：已经选中 Key，请按 Cmd/Ctrl+C 复制。
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => void copy()}>
              <Copy />
              复制
            </Button>
            <Button onClick={onClose}>我已保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}
```

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { ResourceRow } from "@/components/ResourceRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { EMPTY_KEY, MAX_KEY_AGENTS, keyDescription, keyPills, keyStatus, toApiKeyPayload, validateApiKey, type ApiKeyRecord } from "./apiKeys";
import { KeyRevealDialog } from "./KeyRevealDialog";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; keys: ApiKeyRecord[] };

/** 设置 · API Key（spec §12.3）：列表（创建时间、过期时间、过期标"已过期"）、创建、吊销。只有所有者进得来。 */
export function ApiKeysPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyRecord | null>(null);
  const shown = useRef<ApiKeyRecord | null>(null);
  const reload = useCallback(
    () =>
      api<ApiKeyRecord[]>("/api-keys")
        .then((keys) => setLoad({ status: "ready", keys }))
        .catch((e) => setLoad({ status: "error", message: (e as Error).message })),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);
  const now = Date.now();
  const target = revoking ?? shown.current;
  const create = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      创建 API Key
    </Button>
  );

  return (
    <>
      <SettingsHeader title="API Key" description="供外部系统调用 Agent。明文只在创建时显示一次，之后只存哈希。" action={create} />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label="正在加载 API Key">
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}
      {load.status === "error" && <LoadError what="API Key 列表" message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && load.keys.length === 0 && (
        <EmptyState icon={KeyRound} title="还没有 API Key" description="创建后可用 Bearer 认证从外部驱动 Agent 运行。" action={create} />
      )}
      {load.status === "ready" && load.keys.length > 0 && (
        <ul aria-label="API Key" className="mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {load.keys.map((k) => (
            <ResourceRow
              key={k.id}
              icon={<KeyRound />}
              name={k.name}
              description={{ text: keyDescription(k), tone: "muted", mono: false }}
              pills={keyPills(k, now)}
              primary={
                keyStatus(k, now) === "revoked"
                  ? null
                  : {
                      label: "吊销",
                      onClick: () => {
                        shown.current = k;
                        setRevoking(k);
                      },
                    }
              }
              menu={[]}
              menuLabel={`更多操作 · ${k.name}`}
            />
          ))}
        </ul>
      )}
      {creating && (
        <ApiKeyDrawer
          agents={data.resources.filter((r) => r.kind === "agent").map((a) => ({ id: a.id, name: a.name }))}
          onClose={() => setCreating(false)}
          onCreated={async (key) => {
            setCreating(false);
            setSecret(key);
            await reload();
          }}
        />
      )}
      {secret && <KeyRevealDialog secret={secret} onClose={() => setSecret(null)} />}
      <ConfirmDialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title={`吊销 API Key『${target?.name ?? ""}』？`}
        description="吊销立刻生效且无法恢复，使用这个 Key 的外部集成会马上开始收到 401。之后需要继续使用时，只能创建一个新的 Key 并更新调用方的配置。"
        confirmLabel="确认吊销"
        errorPrefix="吊销 API Key 失败："
        successMessage="API Key 已吊销"
        onConfirm={async () => {
          await del(`/api-keys/${revoking!.id}`);
          await reload();
        }}
      />
    </>
  );
}

function ApiKeyDrawer({ agents, onClose, onCreated }: { agents: { id: string; name: string }[]; onClose: () => void; onCreated: (key: string) => Promise<void> }) {
  const [draft, setDraft] = useState(EMPTY_KEY);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(EMPTY_KEY);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateApiKey(draft);
  const errors = tried ? all : {};
  const full = draft.agentIds.length >= MAX_KEY_AGENTS;
  const submit = async () => {
    setTried(true);
    if (all.name || all.days) {
      document.getElementById(all.name ? "apikey-name" : "apikey-days")?.focus();
      return;
    }
    setSaving(true);
    try {
      const r = await post<{ key: string }>("/api-keys", toApiKeyPayload(draft));
      await onCreated(r.key);
    } catch (e) {
      toast.error(`创建 API Key 失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Drawer
        open
        onClose={guard.requestClose}
        busy={saving}
        eyebrow="API Key"
        title="创建 API Key"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              取消
            </Button>
            <Button type="submit" form="apikey-form" disabled={saving}>
              {saving && <Spinner label="创建中" className="size-3.5" />}
              创建
            </Button>
          </div>
        }
      >
        <form
          id="apikey-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <FormRow id="apikey-name" label="用途名称" help="写清楚谁在用，方便日后吊销。" error={errors.name} counter={`${draft.name.length} / 80`}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="例如：CI 流水线" />}
          </FormRow>
          <FormRow id="apikey-role" label="权限" help="只读 Key 无法发起运行。">
            {(a) => (
              <Pick
                {...a}
                label="权限"
                value={draft.role}
                onChange={(v) => setDraft({ ...draft, role: v as "editor" | "viewer" })}
                options={[
                  { value: "editor", label: "可编辑（可发起运行）" },
                  { value: "viewer", label: "只读" },
                ]}
              />
            )}
          </FormRow>
          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1.5 p-0 text-ui font-medium text-ink">可访问的 Agent</legend>
            <p className="m-0 text-caption text-ink-3">
              不勾选表示可访问全部 Agent。建议按最小权限勾选，最多 {MAX_KEY_AGENTS} 个。
              {full && <span className="text-warn-fg"> 已选满 {MAX_KEY_AGENTS} 个。</span>}
            </p>
            {agents.length === 0 && <p className="m-0 text-caption text-ink-3">还没有 Agent。</p>}
            {agents.map((a) => {
              const on = draft.agentIds.includes(a.id);
              return (
                <label key={a.id} className="flex items-center gap-2 text-ui text-ink-2">
                  <Checkbox
                    checked={on}
                    disabled={full && !on}
                    onCheckedChange={(v) => setDraft({ ...draft, agentIds: v ? [...draft.agentIds, a.id] : draft.agentIds.filter((x) => x !== a.id) })}
                  />
                  {a.name}
                </label>
              );
            })}
          </fieldset>
          <FormRow id="apikey-days" label="有效天数" help="填 0 表示长期有效，最多 3650 天。" error={errors.days}>
            {(a) => <Input {...a} type="number" min={0} max={3650} className="tabular-nums" value={draft.days} onChange={(e) => setDraft({ ...draft, days: e.target.value })} />}
          </FormRow>
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
```

- [ ] **Step 6：`SettingsPage.tsx` 接上成员与 API Key**

1. 把

```tsx
import { cn } from "@/lib/utils";
import { ProvidersPage } from "./providers/ProvidersPage";
```

   改为

```tsx
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
```

2. 把

```tsx
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : (
          // 过渡（裁定 M3-19）：其余子页在 Task 9、10 接入
          <p className="mx-8 mt-6 mb-0 text-ui text-ink-3">这个子页在后续 Task 接入。</p>
        )}
```

   改为

```tsx
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : (
          // 过渡（裁定 M3-19）：脚本执行、操作审计、数据与存储在 Task 10 接入
          <p className="mx-8 mt-6 mb-0 text-ui text-ink-3">这个子页在后续 Task 接入。</p>
        )}
```

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过。

- [ ] **Step 8：浏览器实跑**

存 `/tmp/m3-browser/t9.mjs`（端口 3459；第一步从 `#/settings/models` 出发，再点进「成员」）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp("t9", 3459, async ({ page, context, shot, check, allow, bootstrap, open, drawer, confirm, gone }) => {
  // ---- 成员：加载状态、失败重试、空状态（spec §12.5 补上的）。先停在「模型连接」，扣住 /api/members 再点进「成员」
  await open("#/settings/models");
  let release;
  const held = new Promise((r) => (release = r));
  await page.route("**/api/members", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "成员", exact: true }).click();
  await page.getByLabel("正在加载成员").waitFor();
  await shot("成员-加载中");
  release();
  await page.unroute("**/api/members");
  const members = page.getByRole("list", { name: "成员", exact: true }).getByRole("listitem");
  await members.filter({ hasText: "走查员（你）" }).getByText("所有者").waitFor();
  check((await members.filter({ hasText: "走查员" }).getByRole("button").count()) === 0, "所有者自己那一行没有移除按钮");
  await page.getByRole("heading", { name: "还没有其他成员" }).waitFor();

  allow.http = true;
  await page.route("**/api/members", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"数据库忙"}' }));
  await open("#/settings/members");
  await page.getByRole("alert").getByText("成员列表加载失败：数据库忙").waitFor();
  await page.unroute("**/api/members");
  await page.getByRole("alert").getByRole("button", { name: "重试", exact: true }).click();
  await members.first().waitFor();
  allow.http = false;

  // 添加成员：校验、成功、重复（409）
  await page.getByRole("button", { name: "添加成员", exact: true }).first().click();
  await drawer().getByRole("button", { name: "添加成员", exact: true }).click();
  await drawer().getByText("初始密码至少 10 个字符").waitFor();
  await drawer().getByLabel("姓名").fill("只读者");
  await drawer().getByLabel("邮箱").fill("viewer@example.com");
  await drawer().getByLabel("初始密码").fill("viewer-pass-123");
  await drawer().getByRole("combobox", { name: "角色" }).click();
  await page.getByRole("option", { name: /^查看者/ }).click();
  await drawer().getByRole("button", { name: "添加成员", exact: true }).click();
  await page.getByText("成员已添加").waitFor();
  await gone("drawer");
  await members.filter({ hasText: "只读者" }).getByText("查看者").waitFor();
  allow.http = true;
  await page.getByRole("button", { name: "添加成员", exact: true }).first().click();
  await drawer().getByLabel("姓名").fill("只读者");
  await drawer().getByLabel("邮箱").fill("viewer@example.com");
  await drawer().getByLabel("初始密码").fill("viewer-pass-123");
  await drawer().getByRole("button", { name: "添加成员", exact: true }).click();
  await page.getByText("添加成员失败：此用户已经是成员").waitFor();
  allow.http = false;
  await page.keyboard.press("Escape");
  await confirm().getByRole("button", { name: "放弃更改", exact: true }).click();
  await gone("drawer");
  await members.filter({ hasText: "只读者" }).getByRole("button", { name: "移除 只读者" }).click();
  await confirm().getByRole("button", { name: "确认移除", exact: true }).click();
  await page.getByText("已移除成员").waitFor();
  await members.filter({ hasText: "只读者" }).waitFor({ state: "detached" });

  // ---- API Key：有效天数 0 不发送；明文只显示一次，意外关闭都要先确认（Review Focus 3）
  await open("#/settings/api-keys");
  await page.getByRole("heading", { name: "还没有 API Key" }).waitFor();
  const agent = (await bootstrap()).resources.find((r) => r.kind === "agent");
  let body = null;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/api/api-keys")) body = JSON.parse(r.postData() || "{}");
  });
  await page.getByRole("button", { name: "创建 API Key", exact: true }).first().click();
  await drawer().getByLabel("有效天数").fill("1.5");
  await drawer().getByRole("button", { name: "创建", exact: true }).click();
  await drawer().getByText("请写清用途，方便日后吊销").waitFor();
  await drawer().getByText("请输入 0 到 3650 之间的整数，0 表示长期有效").waitFor();
  await drawer().getByLabel("用途名称").fill("CI 流水线");
  await drawer().getByLabel("有效天数").fill("0");
  await drawer().getByRole("checkbox").first().click();
  await drawer().getByRole("button", { name: "创建", exact: true }).click();
  const reveal = page.getByRole("dialog").filter({ hasText: "保存好这个 API Key" });
  await reveal.waitFor();
  check(body && !("expiresInDays" in body) && body.agentIds[0] === agent.id, "有效天数为 0 时请求里没有 expiresInDays");
  const secret = await reveal.getByLabel("API Key 明文").inputValue();
  check(/^pi_[A-Za-z0-9_-]{20,}$/.test(secret), "明文是 pi_ 开头的 base64url");
  const warn = () => confirm().getByText("关闭后无法再次查看这个 Key");
  await page.keyboard.press("Escape");
  await warn().waitFor();
  await shot("关闭前确认");
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  await page.mouse.click(20, 450); // 点遮罩
  await warn().waitFor();
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  await reveal.getByRole("button", { name: "关闭" }).click(); // 右上角 ✕
  await warn().waitFor();
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  await page.evaluate(() => history.back());
  await warn().waitFor();
  await confirm().getByRole("button", { name: "取消", exact: true }).click();
  await gone("confirm");
  check(page.url().endsWith("#/settings/api-keys"), "浏览器后退被拦下");
  await reveal.getByLabel("API Key 明文").click(); // Chrome 只对有过用户操作的页面弹 beforeunload
  const kind = new Promise((resolve) =>
    page.once("dialog", async (d) => {
      resolve(d.type());
      await d.dismiss();
    }),
  );
  await page.evaluate(() => location.reload()).catch(() => {});
  check((await kind) === "beforeunload", "刷新页面时浏览器先确认");
  await page.waitForTimeout(300);
  check((await reveal.getByLabel("API Key 明文").inputValue()) === secret, "取消刷新后明文还在");
  await reveal.getByRole("button", { name: "我已保存", exact: true }).click();
  await reveal.waitFor({ state: "detached" });
  check((await confirm().count()) === 0, "「我已保存」直接关闭，不再确认");
  const keys = page.getByRole("list", { name: "API Key", exact: true }).getByRole("listitem");
  const ci = keys.filter({ hasText: "CI 流水线" });
  await ci.getByText(/^限定 1 个 Agent · 尚未使用 · 创建于 \d+\/\d+ \d\d:\d\d · 长期有效$/).waitFor();
  await ci.getByText("启用中").waitFor();
  await ci.getByText("可编辑").waitFor();

  // 非安全上下文（没有 navigator.clipboard）：复制时自动选中并提示
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "clipboard", { get: () => undefined, configurable: true }));
  await open("#/settings/api-keys");
  await page.getByRole("button", { name: "创建 API Key", exact: true }).click();
  await drawer().getByLabel("用途名称").fill("临时 Key");
  await drawer().getByLabel("有效天数").fill("1");
  await drawer().getByRole("button", { name: "创建", exact: true }).click();
  await reveal.waitFor();
  check(body?.expiresInDays === 1, "有效天数非 0 时发送 expiresInDays");
  await reveal.getByRole("button", { name: "复制", exact: true }).click();
  await reveal.getByText("浏览器没有开放剪贴板：已经选中 Key，请按 Cmd/Ctrl+C 复制。").waitFor();
  const selected = await reveal.getByLabel("API Key 明文").evaluate((el) => el.selectionStart === 0 && el.selectionEnd === el.value.length && document.activeElement === el);
  check(selected, "明文被整段选中并获得焦点");
  await shot("非安全上下文复制");
  await reveal.getByRole("button", { name: "我已保存", exact: true }).click();
  await keys.filter({ hasText: "临时 Key" }).getByText(/ 过期$/).waitFor();

  // 吊销：中性色"已吊销"，吊销后没有按钮
  await ci.getByRole("button", { name: "吊销", exact: true }).click();
  await confirm().getByRole("button", { name: "确认吊销", exact: true }).click();
  await page.getByText("API Key 已吊销").waitFor();
  await ci.getByText("已吊销").waitFor();
  check((await ci.getByRole("button", { name: "吊销" }).count()) === 0, "吊销后没有「吊销」按钮");
  check(/bg-neutral-bg/.test(await ci.getByText("已吊销").getAttribute("class")), "「已吊销」是中性色（裁定 M3-15）");
});
```

Run: `node /tmp/m3-browser/t9.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t9/`。

- [ ] **Step 9：提交**

```bash
FILES="src/features/settings/members/members.ts src/features/settings/members/MembersPage.tsx src/features/settings/apiKeys/apiKeys.ts src/features/settings/apiKeys/KeyRevealDialog.tsx src/features/settings/apiKeys/ApiKeysPage.tsx src/features/settings/SettingsPage.tsx tests/settings-people.test.ts"
git add $FILES
git commit -m "feat(settings): 成员与 API Key 子页——加载/失败/空状态、抽屉表单、过期与吊销用中性标签、创建与过期时间、明文弹窗的五种意外关闭都先确认、非安全上下文自动选中

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 10：「脚本执行」「操作审计」「数据与存储」子页，构建时注入 Pi Core 版本

**Files:**
- Create: `src/features/settings/SandboxPage.tsx`, `src/features/settings/audit/audit.ts`, `src/features/settings/audit/AuditPage.tsx`, `src/features/settings/DataPage.tsx`, `src/lib/buildInfo.ts`
- Modify: `src/features/settings/SettingsPage.tsx`（只改两段，改完就是最终版本）、`vite.config.ts`
- Test: `tests/settings-audit-data.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `FormRow`；Task 8 的 `SettingsHeader`、`LoadError`；`patch`（`src/api.ts:29`）、`api`；M0 的 `Table*`、`Skeleton`、`EmptyState`；`formatTime`；`ROLE_LABEL`。
- Produces：
  - `audit.ts`：`AuditEntry`、`AUDIT_ACTION_LABEL`（11 个 action）、`auditActionLabel(code)`、`AuditLookups = { members; keys; resources }`、`auditActor(userId, l): { text; mono }`、`auditTarget(e, l): { text; mono }`、`AUDIT_PAGE = 100`、`AUDIT_MAX = 500`、`nextAuditLimit(limit): number | null`、`mayHaveMore(fetched, limit)`（裁定 M3-4）。
  - `PI_CORE_VERSION: string`（`src/lib/buildInfo.ts`；node 里是"未知"）。
  - `SandboxPage({ data, refresh })`、`AuditPage({ data })`、`DataPage({ data })`。

- [ ] **Step 1：写失败测试 `tests/settings-audit-data.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUDIT_ACTION_LABEL, auditActionLabel, auditActor, auditTarget, mayHaveMore, nextAuditLimit } from "../src/features/settings/audit/audit.ts";
import { DataPage } from "../src/features/settings/DataPage.tsx";
import { PI_CORE_VERSION } from "../src/lib/buildInfo.ts";

const lookups = {
  members: [{ id: "usr_1", name: "走查员" }],
  keys: [{ id: "key_1", name: "CI" }],
  resources: [{ id: "tool_1", kind: "tool", name: "示例营销指标" }, { id: "mcp_1", kind: "mcp", name: "ads-mcp" }] as any[],
};
const entry = (action: string, target: string, detail: any = {}, userId = "usr_1") => ({ id: "aud_1", workspaceId: "w", userId, action, target, detail, createdAt: 1 });

test("AUDIT_ACTION_LABEL：基线 §6 的 11 个 action 都有中文；未知的原样显示", () => {
  assert.equal(Object.keys(AUDIT_ACTION_LABEL).length, 11);
  assert.equal(auditActionLabel("resource.update"), "更新资源");
  assert.equal(auditActionLabel("mcp.authorize.complete"), "完成 MCP 授权");
  assert.equal(auditActionLabel("future.thing"), "future.thing");
});

test("auditActor：成员 id → 名字；api-key:<id> → API Key · 名称；映射不到显示 ID（等宽）", () => {
  assert.deepEqual(auditActor("usr_1", lookups), { text: "走查员", mono: false });
  assert.deepEqual(auditActor("api-key:key_1", lookups), { text: "API Key · CI", mono: false });
  assert.deepEqual(auditActor("usr_gone", lookups), { text: "usr_gone", mono: true });
});

test("auditTarget：资源写成「类型「名称」」，回滚带版本号；成员带角色；查不到时退回 target", () => {
  assert.deepEqual(auditTarget(entry("resource.update", "tool_1", { kind: "tool", name: "示例营销指标" }), lookups), { text: "工具「示例营销指标」", mono: false });
  assert.deepEqual(auditTarget(entry("resource.rollback", "tool_1", { version: 3 }), lookups), { text: "工具「示例营销指标」 → v3", mono: false });
  assert.deepEqual(auditTarget(entry("resource.delete", "gone", {}), lookups), { text: "gone", mono: true });
  assert.deepEqual(auditTarget(entry("member.add", "usr_1", { role: "viewer" }), lookups), { text: "走查员（查看者）", mono: false });
  assert.deepEqual(auditTarget(entry("apikey.revoke", "key_1"), lookups), { text: "CI", mono: false });
  assert.deepEqual(auditTarget(entry("mcp.authorize.start", "mcp_1"), lookups), { text: "MCP 服务「ads-mcp」", mono: false });
  assert.deepEqual(auditTarget(entry("settings.update", "ws_1", { sandboxUrl: "" }), lookups), { text: "脚本执行设置", mono: false });
});

test("「加载更多」按 limit 递增到 500（裁定 M3-4：before 游标用的是前端拿不到的 rowid）", () => {
  assert.equal(nextAuditLimit(100), 200);
  assert.equal(nextAuditLimit(450), 500);
  assert.equal(nextAuditLimit(500), null);
  assert.equal(mayHaveMore(100, 100), true);
  assert.equal(mayHaveMore(37, 100), false);
  assert.equal(mayHaveMore(500, 500), false);
});

test("DataPage：运行时版本来自构建注入；node 里没有注入时显示「未知」，不再写死 0.85.1", () => {
  assert.equal(PI_CORE_VERSION, "未知");
  const html = renderToStaticMarkup(
    h(DataPage, { data: { workspace: { id: "w", name: "Martech 工作空间", role: "viewer" }, settings: { sandboxUrl: "", hasSandboxKey: false, allowPrivateIntegrations: false } } as any }),
  );
  assert.match(html, /Pi Core 未知/);
  assert.match(html, />查看者</);
  assert.match(html, />未开启</);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/settings-audit-data.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/settings/audit/audit.ts'`。

- [ ] **Step 3：新建 `audit/audit.ts`、`src/lib/buildInfo.ts`、`DataPage.tsx`**

```ts
import type { Resource } from "../../../../shared/types";
import { ROLE_LABEL, type Role } from "@/app/permissions";

/** 操作审计（spec §12.4）。条目字段见 server/store.ts 的 auditEntries（SELECT *）。 */
export type AuditEntry = { id: string; workspaceId: string; userId: string; action: string; target: string; detail: Record<string, any>; createdAt: number };

/** action 代码 → 中文（基线 §6 列出的全部 11 个，与 server/api.ts 里的 audit(...) 调用一一对应）。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  "resource.create": "创建资源",
  "resource.update": "更新资源",
  "resource.delete": "删除资源",
  "resource.rollback": "回滚资源",
  "member.add": "添加成员",
  "member.remove": "移除成员",
  "settings.update": "修改脚本执行设置",
  "apikey.create": "创建 API Key",
  "apikey.revoke": "吊销 API Key",
  "mcp.authorize.start": "发起 MCP 授权",
  "mcp.authorize.complete": "完成 MCP 授权",
};
export const auditActionLabel = (code: string) => AUDIT_ACTION_LABEL[code] ?? code;

const KIND_LABEL: Record<string, string> = { agent: "Agent", tool: "工具", mcp: "MCP 服务", skill: "技能", memory: "记忆", provider: "模型连接", artifact: "资产" };

export type AuditLookups = { members: { id: string; name: string }[]; keys: { id: string; name: string }[]; resources: Resource[] };

/**
 * 操作人：用成员列表把 userId 映射成名字（API Key 发起的操作记的是创建这个 Key 的成员，m3-facts §4.2）；
 * 服务端拿不到 userId 时记成 "api-key:<keyId>"（server/store.ts 的 audit），映射成 "API Key · {名称}"；
 * 映射不到的原样显示 ID（spec §12.4），这时用等宽字体。
 */
export function auditActor(userId: string, l: AuditLookups): { text: string; mono: boolean } {
  const member = l.members.find((m) => m.id === userId);
  if (member) return { text: member.name, mono: false };
  if (userId.startsWith("api-key:")) {
    const id = userId.slice("api-key:".length);
    const key = l.keys.find((k) => k.id === id);
    return key ? { text: `API Key · ${key.name}`, mono: false } : { text: userId, mono: true };
  }
  return { text: userId, mono: true };
}

/** 操作对象：尽量写成人能看懂的名字，查不到时退回 target 原文（等宽）。 */
export function auditTarget(e: AuditEntry, l: AuditLookups): { text: string; mono: boolean } {
  const d = e.detail ?? {};
  if (e.action.startsWith("resource.")) {
    const r = l.resources.find((x) => x.id === e.target);
    const name = d.name ?? r?.name;
    const kind = KIND_LABEL[d.kind ?? r?.kind ?? ""];
    if (!name) return { text: e.target, mono: true };
    const head = `${kind ? `${kind}` : ""}「${name}」`;
    return { text: e.action === "resource.rollback" && d.version ? `${head} → v${d.version}` : head, mono: false };
  }
  if (e.action.startsWith("member.")) {
    const m = l.members.find((x) => x.id === e.target);
    const role = d.role ? `（${ROLE_LABEL[d.role as Role] ?? d.role}）` : "";
    return m ? { text: `${m.name}${role}`, mono: false } : { text: `${e.target}${role}`, mono: true };
  }
  if (e.action.startsWith("apikey.")) {
    const k = l.keys.find((x) => x.id === e.target);
    return k ? { text: k.name, mono: false } : d.name ? { text: d.name, mono: false } : { text: e.target, mono: true };
  }
  if (e.action.startsWith("mcp.authorize.")) {
    const r = l.resources.find((x) => x.id === e.target);
    return r ? { text: `MCP 服务「${r.name}」`, mono: false } : { text: e.target, mono: true };
  }
  if (e.action === "settings.update") return { text: "脚本执行设置", mono: false };
  return { text: e.target, mono: true };
}

/**
 * 「加载更多」（裁定 M3-4）：服务端的 before 游标比较的是 SQLite rowid，而条目里只有文本 id（"aud_…"），
 * 前端拿不到 rowid；所以改为把 limit 每次加 100 重新请求，服务端单次最多 500 条（m3-facts §4.1 实测）。
 */
export const AUDIT_PAGE = 100;
export const AUDIT_MAX = 500;
export const nextAuditLimit = (limit: number): number | null => (limit >= AUDIT_MAX ? null : Math.min(limit + AUDIT_PAGE, AUDIT_MAX));
/** 这次拿满了 limit 条，而且还没到 500：可能还有更早的。 */
export const mayHaveMore = (fetched: number, limit: number) => fetched >= limit && limit < AUDIT_MAX;
```

```ts
/**
 * 构建时注入的依赖版本（vite.config.ts 的 define 读 package.json）。spec §12.5：数据与存储页不再写死"Pi Core 0.85.1"。
 * node 测试和开发服务器以外的环境里没有这个常量，typeof 判断不会抛错，显示"未知"。
 */
declare const __PI_CORE_VERSION__: string | undefined;
export const PI_CORE_VERSION: string = typeof __PI_CORE_VERSION__ === "string" ? __PI_CORE_VERSION__ : "未知";
```

```tsx
import type { Bootstrap } from "../../../shared/types";
import { ROLE_LABEL } from "@/app/permissions";
import { PI_CORE_VERSION } from "@/lib/buildInfo";
import { SettingsHeader } from "./SettingsHeader";

/** 设置 · 数据与存储（spec §12.5：内容不变，所有人能看）。运行时版本从构建时注入的依赖版本读取。 */
export function DataPage({ data }: { data: Bootstrap }) {
  const rows: [string, string][] = [
    ["当前工作空间", data.workspace.name],
    ["你的角色", ROLE_LABEL[data.workspace.role]],
    ["Agent 运行时", `Pi Core ${PI_CORE_VERSION}`],
    ["配置与会话", "本地 SQLite"],
    ["Skills 文件", "本地工作空间目录"],
    ["私有网络集成", data.settings.allowPrivateIntegrations ? "按 .env 主机清单允许" : "未开启"],
  ];
  return (
    <>
      <SettingsHeader title="数据与存储" description="这些信息只读，改动需要在服务端的配置里完成。" />
      <dl className="mx-8 mt-0 mb-4 grid max-w-xl grid-cols-[140px_1fr] overflow-hidden rounded-lg border border-border-soft bg-surface text-ui">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="border-b border-divider px-4 py-2.5 text-ink-3">{k}</dt>
            <dd className="m-0 border-b border-divider px-4 py-2.5 font-medium text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mx-8 mb-8 flex max-w-xl flex-col gap-2 text-caption text-ink-3">
        <p className="m-0">备份时停止服务，完整复制 data 目录，包含数据库、技能文件和加密密钥。密钥文件丢失后无法解密已保存的凭证。</p>
        <p className="m-0">连接本地 MCP 或 Ollama 等服务时，在 .env 中设置 ALLOW_PRIVATE_INTEGRATIONS 与 PRIVATE_INTEGRATION_HOSTS 后重启。</p>
      </div>
    </>
  );
}
```

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/settings-audit-data.test.ts`
Expected：PASS，0 fail（node 里没有注入常量，`PI_CORE_VERSION` 是"未知"）。

- [ ] **Step 5：`vite.config.ts` 注入版本**

先 `git diff 581195c -- vite.config.ts` 确认没有改动。然后在文件第一行加 `import { readFileSync } from "node:fs";`；在 `export default defineConfig(` 之前加：

```ts

// 数据与存储页显示的运行时版本（spec §12.5）：从 package.json 的依赖版本读，构建时注入 src/lib/buildInfo.ts
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
```

在 `defineConfig({` 里 `resolve: …` 那一行后面加：

```ts
  define: { __PI_CORE_VERSION__: JSON.stringify(pkg.dependencies["@earendil-works/pi-agent-core"]) },
```

改完的完整内容：

```ts
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// 数据与存储页显示的运行时版本（spec §12.5）：从 package.json 的依赖版本读，构建时注入 src/lib/buildInfo.ts
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { __PI_CORE_VERSION__: JSON.stringify(pkg.dependencies["@earendil-works/pi-agent-core"]) },
  build: { outDir: "dist/client" },
  server: { host: "127.0.0.1", allowedHosts: ["terminal.local"] },
});
```

- [ ] **Step 6：新建 `SandboxPage.tsx` 与 `audit/AuditPage.tsx`**

```tsx
import { useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { SettingsHeader } from "./SettingsHeader";

/** 设置 · 脚本执行（spec §12.5：行为不变）：URL + Token，PATCH /settings；Token 留空表示保持不变。只有所有者进得来。 */
export function SandboxPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [url, setUrl] = useState(data.settings.sandboxUrl || "");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
      setError("URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务");
      document.getElementById("sandbox-url")?.focus();
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await patch("/settings", { sandboxUrl: url.trim(), ...(key ? { sandboxKey: key } : {}) });
      setKey("");
      await refresh().catch(() => {});
      toast.success("执行服务已保存");
    } catch (e) {
      toast.error(`执行服务保存失败：${(e as Error).message}，请检查 URL 格式后重试`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SettingsHeader title="脚本执行" description="Agent Skills 中的脚本通过独立服务执行。留空时仍可使用技能正文和引用文件。" />
      <form
        noValidate
        className="mx-8 mb-8 flex max-w-xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <FormRow id="sandbox-url" label="执行服务 URL" error={error}>
          {(a) => <Input {...a} type="url" className="font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://sandbox.example.com/execute" />}
        </FormRow>
        <FormRow id="sandbox-key" label="认证 Token" help={data.settings.hasSandboxKey ? "密钥已保存，留空保持不变。" : "执行协议与隔离要求见项目 README。"}>
          {(a) => <Input {...a} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />}
        </FormRow>
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">每次脚本调用都需要在会话中确认。工作台自身不执行上传的 Shell、Python 或 JavaScript。</p>
        <div>
          <Button type="submit" disabled={saving}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存执行设置
          </Button>
        </div>
      </form>
    </>
  );
}
```

```tsx
import { useCallback, useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { api } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { AUDIT_MAX, AUDIT_PAGE, auditActionLabel, auditActor, auditTarget, mayHaveMore, nextAuditLimit, type AuditEntry, type AuditLookups } from "./audit";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; entries: AuditEntry[]; limit: number };

/** 设置 · 操作审计（spec §12.4）：操作人映射成名字、action 翻译成中文、「加载更多」。只有所有者进得来。 */
export function AuditPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [more, setMore] = useState(false);
  const [lookups, setLookups] = useState<AuditLookups>({ members: [], keys: [], resources: data.resources });

  const fetchEntries = useCallback(async (limit: number) => {
    const r = await api<{ entries: AuditEntry[] }>(`/audit?limit=${limit}`);
    setLoad({ status: "ready", entries: r.entries, limit });
  }, []);
  const first = useCallback(() => {
    setLoad({ status: "loading" });
    fetchEntries(AUDIT_PAGE).catch((e) => setLoad({ status: "error", message: (e as Error).message }));
    // 名字映射用的两份列表：失败时不挡审计本身，退回显示 ID
    void Promise.all([api<{ id: string; name: string }[]>("/members").catch(() => []), api<{ id: string; name: string }[]>("/api-keys").catch(() => [])]).then(([members, keys]) =>
      setLookups((l) => ({ ...l, members, keys })),
    );
  }, [fetchEntries]);
  useEffect(first, [first]);
  useEffect(() => setLookups((l) => ({ ...l, resources: data.resources })), [data.resources]);

  const loadMore = async (limit: number) => {
    const next = nextAuditLimit(limit);
    if (!next) return;
    setMore(true);
    try {
      await fetchEntries(next);
    } catch (e) {
      setLoad({ status: "error", message: (e as Error).message });
    } finally {
      setMore(false);
    }
  };

  return (
    <>
      <SettingsHeader title="操作审计" description="记录资源增删改、成员变更、API Key 与执行服务配置的每一次操作。" />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label="正在加载审计日志">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {load.status === "error" && <LoadError what="审计日志" message={load.message} onRetry={first} />}
      {load.status === "ready" && load.entries.length === 0 && <EmptyState icon={ScrollText} title="暂无审计记录" description="有人改动资源、成员、API Key 或执行设置后，这里会出现记录。" />}
      {load.status === "ready" && load.entries.length > 0 && (
        <div className="mx-8 mb-6 overflow-hidden rounded-lg border border-border-soft bg-surface">
          <Table aria-label="审计日志">
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>操作人</TableHead>
                <TableHead>操作</TableHead>
                <TableHead>对象</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {load.entries.map((e) => {
                const actor = auditActor(e.userId, lookups);
                const target = auditTarget(e, lookups);
                return (
                  <TableRow key={e.id}>
                    <TableCell className="whitespace-nowrap text-ink-3 tabular-nums">{formatTime(e.createdAt)}</TableCell>
                    <TableCell className={cn(actor.mono && "font-mono text-caption")}>{actor.text}</TableCell>
                    <TableCell>{auditActionLabel(e.action)}</TableCell>
                    <TableCell className={cn("break-all", target.mono && "font-mono text-caption")}>{target.text}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="flex items-center gap-3 border-t border-divider px-3 py-2">
            <span className="text-caption text-ink-3">显示最近 {load.entries.length} 条</span>
            <span className="ml-auto" />
            {mayHaveMore(load.entries.length, load.limit) ? (
              <Button size="sm" variant="secondary" disabled={more} onClick={() => void loadMore(load.limit)}>
                {more && <Spinner label="加载中" className="size-3.5" />}
                加载更多
              </Button>
            ) : load.limit >= AUDIT_MAX && load.entries.length >= AUDIT_MAX ? (
              <span className="text-caption text-ink-3">最多只能显示最近 {AUDIT_MAX} 条（服务端单次上限）</span>
            ) : (
              <span className="text-caption text-ink-3">已经是全部记录</span>
            )}
          </div>
        </div>
      )}
    </>
  );
}
```

- [ ] **Step 7：`SettingsPage.tsx` 接上剩下三个子页**

1. 把

```tsx
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
```

   改为

```tsx
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { AuditPage } from "./audit/AuditPage";
import { DataPage } from "./DataPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
import { SandboxPage } from "./SandboxPage";
```

2. 把

```tsx
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : (
          // 过渡（裁定 M3-19）：脚本执行、操作审计、数据与存储在 Task 10 接入
          <p className="mx-8 mt-6 mb-0 text-ui text-ink-3">这个子页在后续 Task 接入。</p>
        )}
```

   改为

```tsx
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : shown === "sandbox" ? (
          <SandboxPage data={data} refresh={refresh} />
        ) : shown === "audit" ? (
          <AuditPage data={data} />
        ) : (
          <DataPage data={data} />
        )}
```

改完的完整内容应当是：

```tsx
import { useEffect } from "react";
import type { Bootstrap } from "../../../shared/types";
import type { SettingsTab } from "@/app/routes";
import { isOwner, ROLE_LABEL } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { PermissionNote } from "@/components/PermissionNote";
import { cn } from "@/lib/utils";
import { ApiKeysPage } from "./apiKeys/ApiKeysPage";
import { AuditPage } from "./audit/AuditPage";
import { DataPage } from "./DataPage";
import { MembersPage } from "./members/MembersPage";
import { ProvidersPage } from "./providers/ProvidersPage";
import { SandboxPage } from "./SandboxPage";
import { SETTINGS_LABEL, resolveSettingsTab, visibleSettingsTabs } from "./nav";

/**
 * 工作空间设置 #/settings/:tab（spec §12.1）：左侧二级导航，顶部是工作空间名称。
 * 非所有者只看得到"模型连接"和"数据与存储"，页顶有一条说明；直接访问其他子页时就地换成"模型连接"（不留历史）。
 */
export function SettingsPage({ tab, data, refresh }: { tab: SettingsTab; data: Bootstrap; refresh: () => Promise<void> }) {
  const role = data.workspace.role;
  const tabs = visibleSettingsTabs(role);
  const shown = resolveSettingsTab(tab, role);
  useEffect(() => {
    if (shown !== tab) replaceRoute({ name: "settings", tab: shown });
  }, [shown, tab]);

  return (
    <div className="flex min-h-0 flex-1">
      <nav aria-label="设置分区" className="flex w-48 shrink-0 flex-col gap-px border-r border-divider px-3 py-6">
        <p className="m-0 truncate px-2.5 pb-1.5 text-micro text-ink-3">{data.workspace.name}</p>
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            aria-current={t === shown ? "page" : undefined}
            onClick={() => go({ name: "settings", tab: t })}
            className={cn(
              "flex h-8 w-full items-center rounded-md px-2.5 text-left text-ui text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-focus",
              t === shown && "bg-selected font-medium text-ink hover:bg-selected",
            )}
          >
            {SETTINGS_LABEL[t]}
          </button>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {!isOwner(role) && (
          <PermissionNote className="mx-8 mt-6">
            你是{ROLE_LABEL[role]}：可以查看模型连接和数据与存储；成员、API Key、脚本执行和操作审计只有工作空间所有者可以管理。
          </PermissionNote>
        )}
        {shown === "models" ? (
          <ProvidersPage data={data} refresh={refresh} />
        ) : shown === "members" ? (
          <MembersPage data={data} />
        ) : shown === "api-keys" ? (
          <ApiKeysPage data={data} />
        ) : shown === "sandbox" ? (
          <SandboxPage data={data} refresh={refresh} />
        ) : shown === "audit" ? (
          <AuditPage data={data} />
        ) : (
          <DataPage data={data} />
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过。再确认版本已经注入前端产物（`build.outDir` 是 `dist/client`）：

Run: `grep -c '0\.85\.1' dist/client/assets/*.js`
Expected：主包里计数 ≥ 1（版本号以 `package.json` 的 `@earendil-works/pi-agent-core` 为准；node 测试里没有这个常量，显示"未知"是预期）。

- [ ] **Step 9：浏览器实跑**

存 `/tmp/m3-browser/t10.mjs`（端口 3460）：

```js
import { readFileSync } from "node:fs";
import { withApp } from "/tmp/m3-browser/harness.mjs";

const PI_CORE = JSON.parse(readFileSync("package.json", "utf8")).dependencies["@earendil-works/pi-agent-core"];

await withApp("t10", 3460, async ({ page, api, shot, check, allow, becomeRole, bootstrap, open }) => {
  // ---- 脚本执行：行为不变（spec §12.5）
  await open("#/settings/sandbox");
  await page.getByRole("heading", { name: "脚本执行", exact: true }).waitFor();
  const url = page.getByLabel("执行服务 URL");
  await url.fill("sandbox.example.com");
  await page.getByRole("button", { name: "保存执行设置", exact: true }).click();
  await page.getByText("URL 要以 http:// 或 https:// 开头；留空表示不使用执行服务").waitFor();
  allow.http = true;
  await url.fill("https://10.0.0.1/execute");
  await page.getByRole("button", { name: "保存执行设置", exact: true }).click();
  const toast = page.locator('[data-sonner-toast][data-type="error"]').first();
  await toast.getByText(/^执行服务保存失败：该地址属于本地或私有网络/).waitFor();
  await page.waitForTimeout(400);
  const bg = await toast.evaluate((el) => getComputedStyle(el).backgroundColor);
  check(!/^rgba?\(255, 255, 255(, 1)?\)$/.test(bg) && bg !== "rgba(0, 0, 0, 0)", `失败 toast 背景不是白色（M0 R4 回归，实测 ${bg}）`);
  allow.http = false;
  await url.fill("https://93.184.215.14/execute");
  await page.getByLabel("认证 Token").fill("sandbox-token");
  await page.getByRole("button", { name: "保存执行设置", exact: true }).click();
  await page.getByText("执行服务已保存").waitFor();
  await page.getByText("密钥已保存，留空保持不变。").waitFor();
  check((await page.getByLabel("认证 Token").inputValue()) === "", "保存后 Token 输入框清空");
  const settings = (await bootstrap()).settings;
  check(settings.sandboxUrl === "https://93.184.215.14/execute" && settings.hasSandboxKey, "执行服务 URL 与 Token 已保存");
  await shot("脚本执行");

  // ---- 操作审计：操作人映射成名字、action 翻成中文、「加载更多」（spec §12.4）
  // 一个已经被移除的成员做过的操作：映射不到名字，显示 ID
  await becomeRole("editor");
  await api("POST", "/resources", { kind: "memory", name: "编辑者写的记忆", data: { content: "c", scope: "workspace" } });
  const editorId = (await bootstrap()).user.id;
  await becomeRole("owner");
  await api("DELETE", `/members/${editorId}`);
  // 再造 110 条记录，超过一页的 100 条
  for (let i = 0; i < 110; i++) await api("POST", "/resources", { kind: "memory", name: `批量记忆 ${i}`, data: { content: "c", scope: "workspace" } });
  await open("#/settings/audit");
  const table = page.getByRole("table", { name: "审计日志" });
  const rows = table.getByRole("row");
  check((await rows.count()) === 101, `第一页 100 条（加表头 101 行，实测 ${await rows.count()}）`);
  await table.getByRole("row").filter({ hasText: "批量记忆 109" }).getByText("走查员").waitFor();
  await table.getByRole("row").filter({ hasText: "批量记忆 109" }).getByText("创建资源").waitFor();
  await table.getByRole("row").filter({ hasText: "批量记忆 109" }).getByText("记忆「批量记忆 109」").waitFor();
  await page.getByText("显示最近 100 条").waitFor();
  await page.getByRole("button", { name: "加载更多", exact: true }).click();
  await table.getByRole("row").filter({ hasText: "修改脚本执行设置" }).first().waitFor();
  const editorRow = table.getByRole("row").filter({ hasText: "编辑者写的记忆" });
  await editorRow.getByText(editorId).waitFor();
  check(/font-mono/.test(await editorRow.getByText(editorId).getAttribute("class")), "映射不到的操作人用等宽显示 ID");
  await page.getByText("已经是全部记录").waitFor();
  await shot("操作审计");

  // ---- 数据与存储：运行时版本来自构建注入（spec §12.5）
  await open("#/settings/data");
  await page.getByText(`Pi Core ${PI_CORE}`).waitFor();
  await page.getByText("未开启").waitFor();
  await becomeRole("viewer");
  await open("#/settings/data");
  await page.getByRole("definition").filter({ hasText: "查看者" }).waitFor();
  await page.getByText(`Pi Core ${PI_CORE}`).waitFor();
  await shot("查看者-数据与存储");
});
```

Run: `node /tmp/m3-browser/t10.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t10/`。

- [ ] **Step 10：提交**

```bash
FILES="src/features/settings/SandboxPage.tsx src/features/settings/audit/audit.ts src/features/settings/audit/AuditPage.tsx src/features/settings/DataPage.tsx src/lib/buildInfo.ts src/features/settings/SettingsPage.tsx vite.config.ts tests/settings-audit-data.test.ts"
git add $FILES
git commit -m "feat(settings): 脚本执行、操作审计（操作人、中文 action、加载更多）、数据与存储（构建时注入 Pi Core 版本）

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 11：登录与启动（居中单卡片、表单内错误、启动中、断连），外壳遗留（个人菜单、工作空间菜单、搜索框、会话菜单的禁用原因）；删除旧登录页

**Files:**
- Create: `src/features/auth/AuthPage.tsx`
- Modify: `src/app/App.tsx`、`src/app/StatusScreens.tsx`、`src/app/RouteView.tsx`（去掉 `LegacyPage`，只改几行）、`src/app/UserMenu.tsx`（另加退出时清掉提示，预检 M5）、`src/app/WorkspaceMenu.tsx`、`src/app/SearchDialog.tsx`、`src/app/sessionActions.tsx`
- Delete: `src/components/Auth.tsx`
- Test: `tests/auth-page.test.ts`

`UserMenu.tsx`、`WorkspaceMenu.tsx` 在 M2 Task 6 及其修复轮里改过（`requestLeave`、`replaceRoute`），这里只按锚点改几处，**不能动**这两个文件里的 `requestLeave(…)`（`tests/agent-unsaved.test.ts` 断言 `UserMenu` 含 `requestLeave(() => void signOut())`、`WorkspaceMenu` 恰好两处 `requestLeave(`）。其余几个文件 M2 不改，整份替换前用 `git diff 581195c -- <文件>` 确认没有改动（`App.tsx` 只应有 M2 Task 9 去掉 `start` 的改动）。

**Interfaces:**
- Consumes：Task 1 的 `Field`；`post`、`setWorkspace`（`src/api.ts:2`、`:25`）；`BrandMark`（`src/app/Brand.tsx:3`）；`isOwner`；M0 的 `Alert`、`Input`、`Button`、`Spinner`。
- Produces：`AuthPage({ setup: boolean; onDone(): void })`、`authErrorText(setup, reason)`；`BootScreen()` 带 `role="status"`、`OfflineScreen({ error, onRetry })`；`RouteView({ route, data, refresh })` 的最终形态（没有 `LegacyPage`）。

- [ ] **Step 1：写失败测试 `tests/auth-page.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// src/api.ts 在模块顶层读 localStorage；Node 里没有，先给一个空实现再加载登录页（与 tests/app-shell.test.ts 同一写法）
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { AuthPage, authErrorText } = await import("../src/features/auth/AuthPage.tsx");
const { BootScreen } = await import("../src/app/StatusScreens.tsx");

test("登录页：居中单卡片，衬线品牌与标题，没有深色营销区（spec §13）", () => {
  const html = renderToStaticMarkup(h(AuthPage, { setup: false, onDone() {} }));
  assert.match(html, /<main class="[^"]*bg-canvas/);
  assert.match(html, /font-serif[^"]*">Pi Studio</);
  assert.match(html, /<h1[^>]*font-serif[^>]*>欢迎回来<\/h1>/);
  assert.match(html, /type="email"/);
  assert.match(html, /type="password"[^>]*minLength="1"/);
  assert.doesNotMatch(html, /怎么称呼你/);
  assert.match(html, /<button[^>]*type="submit"[^>]*>登录<\/button>/);
  assert.doesNotMatch(html, /BUILD\. CONNECT\. RUN\.|bg-primary/);
});

test("初始化：多一个「怎么称呼你」，密码至少 10 个字符", () => {
  const html = renderToStaticMarkup(h(AuthPage, { setup: true, onDone() {} }));
  assert.match(html, />创建你的账户<\/h1>/);
  assert.match(html, /怎么称呼你/);
  assert.match(html, /maxLength="60"/);
  assert.match(html, /minLength="10"/);
  assert.match(html, /至少 10 个字符/);
  assert.match(html, />创建账户并进入<\/button>/);
});

test("authErrorText：表单内错误文案与基线 §7 一致", () => {
  assert.equal(authErrorText(false, "邮箱或密码不正确"), "登录失败：邮箱或密码不正确，请确认邮箱与密码后重试。");
  assert.equal(authErrorText(true, "初始账户已经创建"), "创建账户失败：初始账户已经创建，请检查填写内容后重试。");
});

test("启动页：品牌标记 +「正在打开 Pi Studio…」，读屏只念一遍（M0 遗留：Spinner 的 label 与可见文字重复）", () => {
  const html = renderToStaticMarkup(h(BootScreen));
  assert.match(html, /role="status"[^>]*>.*正在打开 Pi Studio…/);
  assert.doesNotMatch(html, /aria-label="正在打开"/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/auth-page.test.ts`
Expected：FAIL，`Cannot find module '…/src/features/auth/AuthPage.tsx'`。

- [ ] **Step 3：新建 `src/features/auth/AuthPage.tsx`，`src/app/StatusScreens.tsx` 整份替换**

```tsx
import { useState } from "react";
import { post } from "@/api";
import { BrandMark } from "@/app/Brand";
import { Field } from "@/components/Field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

/** 登录 / 初始化失败时表单内的提示（基线 §7 的原文）：服务端给的原因加一句下一步。 */
export const authErrorText = (setup: boolean, reason: string) =>
  setup ? `创建账户失败：${reason}，请检查填写内容后重试。` : `登录失败：${reason}，请确认邮箱与密码后重试。`;

/**
 * 登录与初始化（spec §13）：画布底色上的居中单卡片，去掉左侧深色营销区。
 * 字段与服务端限制同基线 §7：初始化要姓名 1–60、邮箱、密码 10–128；登录要邮箱和密码。错误显示在表单内，不用 toast。
 * 成功后由调用方先 setWorkspace("") 再 init()（App.tsx）。
 */
export function AuthPage({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-6">
      <div className="flex w-[360px] flex-col">
        <div className="mb-5 flex items-center justify-center gap-2">
          <BrandMark className="size-7 text-ui" />
          <span className="font-serif text-heading font-semibold text-ink">Pi Studio</span>
        </div>
        <h1 className="m-0 text-center font-serif text-title font-semibold text-ink">{setup ? "创建你的账户" : "欢迎回来"}</h1>
        <p className="mt-1 mb-5 text-center text-ui text-ink-3">{setup ? "这个账户将成为第一个工作空间的所有者。" : "登录后继续构建和运行你的 Agent。"}</p>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await post(`/auth/${setup ? "setup" : "login"}`, { name, email, password });
              onDone();
            } catch (err) {
              setError(authErrorText(setup, (err as Error).message));
            } finally {
              setBusy(false);
            }
          }}
        >
          {setup && (
            <Field label="怎么称呼你">
              <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="你的名字" />
            </Field>
          )}
          <Field label="邮箱">
            <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="you@company.com" />
          </Field>
          <Field label="密码" help={setup ? "至少 10 个字符，仅用于登录本地工作台。" : undefined}>
            <Input
              type="password"
              autoComplete={setup ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={setup ? 10 : 1}
              maxLength={128}
              placeholder={setup ? "设置登录密码" : "输入密码"}
            />
          </Field>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" size="lg" className="mt-1 w-full" disabled={busy}>
            {busy && <Spinner label={setup ? "正在创建" : "正在登录"} className="size-3.5" />}
            {setup ? "创建账户并进入" : "登录"}
          </Button>
        </form>
        <p className="mt-4 mb-0 text-center text-caption text-ink-4">本地运行 · 数据保存在这台机器上</p>
      </div>
    </main>
  );
}
```

```tsx
import { Loader2, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandMark } from "./Brand";

/** 启动中（spec §13）：品牌标记 +"正在打开 Pi Studio…"。转圈图标只做装饰，读屏只念一遍可见文字。 */
export function BootScreen() {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-canvas text-ink-3">
      <BrandMark className="size-9 text-heading" />
      <div role="status" className="flex items-center gap-2 text-ui">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        正在打开 Pi Studio…
      </div>
    </div>
  );
}

/** 连接失败（spec §13）：居中卡片"无法连接本地服务"和「重试」。 */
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

- [ ] **Step 4：运行测试，确认通过**

Run: `node --import tsx --test tests/auth-page.test.ts`
Expected：PASS，0 fail。

- [ ] **Step 5：`src/app/App.tsx` 接新登录页；`RouteView.tsx` 去掉 `LegacyPage`**

`App.tsx` 整份替换为（与 M2 Task 9 之后相比：`Auth` 换成 `AuthPage`、不再包 `LegacyPage`）：

```tsx
import { setWorkspace } from "@/api";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthPage } from "@/features/auth/AuthPage";
import { RouteView } from "./RouteView";
import { Shell } from "./Shell";
import { BootScreen, OfflineScreen } from "./StatusScreens";
import { useBootstrap } from "./useBootstrap";
import { useRoute } from "./useRoute";

export default function App() {
  const route = useRoute();
  const { state, init, refresh } = useBootstrap(route.name === "chat" ? route.sessionId : null);

  if (state.status === "loading") return <BootScreen />;
  if (state.status === "offline") return <OfflineScreen error={state.error} onRetry={() => void init()} />;
  if (state.status === "auth")
    return (
      <>
        <AuthPage
          setup={state.setupRequired}
          onDone={() => {
            // 登录成功后先清掉本地记住的工作空间（基线 §7、spec §17 第 15 条）
            setWorkspace("");
            void init();
          }}
        />
        <Toaster />
      </>
    );

  return (
    <TooltipProvider>
      <Shell data={state.data} route={route} refresh={refresh} onSignedOut={() => void init()}>
        <RouteView route={route} data={state.data} refresh={refresh} />
      </Shell>
      <Toaster />
    </TooltipProvider>
  );
}
```

`RouteView.tsx` 去掉 `LegacyPage` 与 `ReactNode` 的 import，注释改写：

1. 删掉：

```tsx
import type { ReactNode } from "react";
```

2. 删掉：

```tsx
/**
 * 旧页面包一层 .legacy-page（style.css）：旧页面的正文基准是 14/20，新页面用 base.css 的 13/20。
 * display: contents 让这层 div 不参与布局，旧页面仍是 <main> 的直接 flex 子项。
 * 旧页面都已换掉，只剩登录页（App.tsx）还包着它，Task 11 删。
 */
export function LegacyPage({ children }: { children: ReactNode }) {
  return <div className="legacy-page contents">{children}</div>;
}
```

3. 把

```tsx
 * 路由 → 页面。M3 之后全部是新页面；LegacyPage 只剩登录页在用（Task 11 删）。
```

   改为

```tsx
 * 路由 → 页面（spec §5.5）。M3 之后全部是新页面：旧页面的包装层和旧式导航适配都已删除。
```

- [ ] **Step 6：删除旧登录页**

Run: `grep -rnE 'components/Auth"|from "\./Auth"|LegacyPage' src tests scripts`
Expected：没有输出（`src/style.css` 里 `.legacy-page` 的规则和注释不含 `LegacyPage` 这个词，Task 12 连文件删）。

```bash
git rm -q src/components/Auth.tsx
```

- [ ] **Step 7：外壳遗留（M0 报告遗留第 9、10 条，裁定 M3-20）**

1. `src/app/UserMenu.tsx`：名字与邮箱放在同一行（mockup 04）；退出登录成功后先清掉还挂着的提示——sonner 的提示存在模块级 store 里，不清就会带进下一个账号的界面（预检 M5：走查里所有者的报错一直显示到查看者登录之后）。不动 `onSelect={() => requestLeave(() => void signOut())}` 那一行：

1. 把

```tsx
        <DropdownMenuLabel className="flex flex-col">
          <span className="text-ui font-medium text-ink">{user.name}</span>
          <span>{user.email}</span>
```

   改为

```tsx
        {/* 名字与邮箱同一行（mockup 04，M0 报告遗留第 10 条） */}
        <DropdownMenuLabel className="flex items-baseline gap-2">
          <span className="shrink-0 text-ui font-medium text-ink">{user.name}</span>
          <span className="ml-auto min-w-0 truncate text-micro">{user.email}</span>
```

2. 把

```tsx
      await post("/auth/logout");
      onSignedOut();
```

   改为

```tsx
      await post("/auth/logout");
      // 退出时清掉还挂着的提示：sonner 的提示存在模块级 store 里，不清就会带进下一个账号的界面（预检 M5）
      toast.dismiss();
      onSignedOut();
```

2. `src/app/WorkspaceMenu.tsx`："工作空间设置"一项加说明行；新建工作空间的弹窗关掉时清空名称（两处关闭入口）。不动两处 `requestLeave(…)`：

1. 把

```tsx
import { ROLE_LABEL } from "./permissions";
```

   改为

```tsx
import { isOwner, ROLE_LABEL } from "./permissions";
```

2. 把

```tsx
          <DropdownMenuItem onSelect={() => go({ name: "settings", tab: "models" })}>
            <Settings />
            工作空间设置
```

   改为

```tsx
          <DropdownMenuItem className="items-start" onSelect={() => go({ name: "settings", tab: "models" })}>
            <Settings className="mt-0.5" />
            <span className="flex flex-col">
              工作空间设置
              {/* mockup 04 的说明行（M0 报告遗留第 10 条）；非所有者只看得到两个子页 */}
              <span className="text-micro text-ink-3">{isOwner(data.workspace.role) ? "模型 · 成员 · API Key · 脚本执行" : "模型连接 · 数据与存储"}</span>
            </span>
```

3. 把

```tsx
      <Dialog open={creating} onOpenChange={(v) => !v && !busy && setCreating(false)}>
```

   改为

```tsx
      <Dialog
        open={creating}
        onOpenChange={(v) => {
          if (v || busy) return;
          // 关掉时清空名称，下次打开是空的（M0 报告遗留第 9 条）
          setCreating(false);
          setName("");
        }}
      >
```

4. 把

```tsx
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setCreating(false)}>
```

   改为

```tsx
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setName("");
                }}
              >
```

3. `src/app/SearchDialog.tsx` 整份替换为（与 HEAD 相比只改了 `onOpenChange`：关掉时清空查询词）：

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
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v) return;
        setQ("");
        onClose();
      }}
    >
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

4. `src/app/sessionActions.tsx` 整份替换为（与 HEAD 相比：禁用原因从 `Tooltip` 改成菜单里的一行小字，并用 `aria-describedby` 关联；去掉 `Tooltip` 的 import）：

```tsx
import { useRef, useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Download, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { del, download, patch } from "@/api";
import type { Bootstrap, Session } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { Role } from "./permissions";
import { sessionActionDisabledReason, sessionMenuActions, type SessionAction } from "./sessions";
import { go } from "./useRoute";

const ACTION_LABEL: Record<SessionAction, string> = {
  rename: "重命名",
  export: "导出 JSON",
  archive: "归档",
  unarchive: "取消归档",
  delete: "删除…",
};
const ACTION_ICON = { rename: Pencil, export: Download, archive: Archive, unarchive: ArchiveRestore, delete: Trash2 };

/**
 * 会话的重命名 / 导出 / 归档 / 删除（侧栏行菜单与会话页页头的 ⋯ 菜单共用，从 SessionList 原样搬来）。
 * dialogs 是重命名弹窗与删除确认框，调用方把它渲染在任意位置。
 */
export function useSessionActions(opts: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  currentSessionId: string | null;
}): { run: (action: SessionAction, s: Session) => void; dialogs: ReactNode } {
  const { refresh, currentSessionId } = opts;
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [deleting, setDeleting] = useState<Session | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题要继续显示刚才那个会话的名称，不能闪成『』
  const deletingName = useRef("");

  const run = async (action: SessionAction, s: Session) => {
    if (action === "rename") return setRenaming(s);
    if (action === "delete") {
      deletingName.current = s.name;
      return setDeleting(s);
    }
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

  const dialogs = (
    <>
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
        title={`删除会话『${deletingName.current}』？`}
        description="消息、运行记录和工具操作记录都将删除，无法撤销。"
        errorPrefix="删除会话失败："
        successMessage="会话已删除"
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/sessions/${id}`);
          // 删除已经成功：先离开被删的会话，再刷新；刷新失败不能被报成"删除失败"
          if (currentSessionId === id) go({ name: "home" });
          await refresh().catch(() => {});
        }}
      />
    </>
  );

  return { run: (action, s) => void run(action, s), dialogs };
}

/** 一组菜单项（含图标、禁用原因 Tooltip，"删除"前有分隔线），放进 DropdownMenuContent 里用。 */
export function SessionActionItems({
  session,
  role,
  onAction,
  exclude = [],
}: {
  session: Session;
  role: Role;
  onAction: (a: SessionAction) => void;
  exclude?: SessionAction[];
}) {
  const actions = sessionMenuActions(session, role).filter((a) => !exclude.includes(a));
  return (
    <>
      {actions.map((a) => {
        const Icon = ACTION_ICON[a];
        const reason = sessionActionDisabledReason(a, session);
        const reasonId = `session-action-${session.id}-${a}-reason`;
        return (
          <div key={a}>
            {a === "delete" && <DropdownMenuSeparator />}
            <DropdownMenuItem
              disabled={!!reason}
              aria-describedby={reason ? reasonId : undefined}
              variant={a === "delete" ? "destructive" : "default"}
              onSelect={() => onAction(a)}
            >
              <Icon />
              {ACTION_LABEL[a]}
            </DropdownMenuItem>
            {reason && (
              <p id={reasonId} className="m-0 px-2 pb-1.5 pl-8 text-micro text-ink-3">
                {reason}
              </p>
            )}
          </div>
        );
      })}
    </>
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

Run: `grep -c "requestLeave(" src/app/WorkspaceMenu.tsx && grep -n "requestLeave(() => void signOut())" src/app/UserMenu.tsx`
Expected：`2`，以及 `UserMenu.tsx` 的一行（M2 的离开保护没被碰到）。

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过（`tests/agent-unsaved.test.ts`、`tests/app-shell.test.ts` 照旧通过）。

- [ ] **Step 9：浏览器实跑**

存 `/tmp/m3-browser/t11.mjs`（端口 3461；`setup: false`，从初始化页开始）：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

await withApp(
  "t11",
  3461,
  async ({ page, api, shot, check, allow, signIn }) => {
    // 初始化：居中单卡片，衬线品牌与标题，没有深色营销区（spec §13）
    await page.getByRole("heading", { name: "创建你的账户" }).waitFor();
    const card = await page.locator("main > div").first().boundingBox();
    check(card && Math.round(card.width) === 360 && Math.abs(card.x + card.width / 2 - 720) < 2, `卡片 360px 宽、水平居中（实测 ${card?.width} @ ${card?.x}）`);
    check((await page.getByText("BUILD. CONNECT. RUN.").count()) === 0, "没有左侧营销区");
    check((await page.getByLabel("密码").getAttribute("minlength")) === "10", "初始化时密码至少 10 个字符");
    await page.getByText("至少 10 个字符，仅用于登录本地工作台。").waitFor();
    await shot("初始化");
    await page.getByLabel("怎么称呼你").fill("走查员");
    await signIn("walk@example.com", "walkthrough-pass-1");

    // 退出登录（spec §18.3 第 9 步）：回到登录页
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "欢迎回来" }).waitFor();
    await page.getByText("本地运行 · 数据保存在这台机器上").waitFor();
    await shot("登录");

    // 错误显示在表单内，不用 toast（基线 §7）
    allow.http = true;
    await page.locator('input[type="email"]').fill("walk@example.com");
    await page.locator('input[type="password"]').fill("wrong-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByRole("alert").getByText("登录失败：邮箱或密码不正确，请确认邮箱与密码后重试。").waitFor();
    check((await page.locator("[data-sonner-toast]").count()) === 0, "登录失败不弹 toast");
    await shot("登录失败");

    // 登录成功后先清掉本地记住的工作空间（spec §17 第 15 条）
    await page.evaluate(() => localStorage.setItem("pi-workspace", "ws_somebody_else"));
    await page.locator('input[type="password"]').fill("walkthrough-pass-1");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    const ws = await page.evaluate(() => localStorage.getItem("pi-workspace"));
    check(!!ws && ws.startsWith("ws_") && ws !== "ws_somebody_else", `登录后换成自己的工作空间（${ws}）`);

    // bootstrap 403（本地记着别人的工作空间）：清掉后重试一次，照常打开
    await page.evaluate(() => localStorage.setItem("pi-workspace", "ws_somebody_else"));
    await page.reload();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    check((await page.evaluate(() => localStorage.getItem("pi-workspace"))) === ws, "403 后清掉本地工作空间并重试成功");

    // 启动中：品牌标记 +「正在打开 Pi Studio…」
    let release;
    const held = new Promise((r) => (release = r));
    await page.route("**/api/auth/status", async (route) => {
      await held;
      await route.continue().catch(() => {});
    });
    await page.reload();
    await page.getByRole("status").getByText("正在打开 Pi Studio…").waitFor();
    await shot("启动中");
    release();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    await page.unroute("**/api/auth/status");

    // 连接失败：居中卡片「无法连接本地服务」和「重试」
    allow.http = true;
    await page.route("**/api/auth/status", (route) => route.abort());
    await page.reload();
    await page.getByRole("heading", { name: "无法连接本地服务" }).waitFor();
    await shot("连接失败");
    await page.unroute("**/api/auth/status");
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });

    // ---- 外壳遗留（M0 报告遗留第 9、10 条）
    // 个人菜单：名字与邮箱在同一行
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    const nameBox = await page.getByRole("menu").getByText("走查员", { exact: true }).boundingBox();
    const mailBox = await page.getByRole("menu").getByText("walk@example.com").boundingBox();
    check(nameBox && mailBox && Math.abs(nameBox.y + nameBox.height - (mailBox.y + mailBox.height)) < 4 && mailBox.x > nameBox.x, "个人菜单里名字和邮箱同一行");
    await page.keyboard.press("Escape");
    // 工作空间菜单：「工作空间设置」下面一行说明
    await page.getByRole("button", { name: /Martech 工作空间/ }).click();
    await page.getByRole("menuitem", { name: /工作空间设置/ }).getByText("模型 · 成员 · API Key · 脚本执行").waitFor();
    await shot("工作空间菜单");
    // 新建工作空间：取消后再打开，名称是空的
    await page.getByRole("menuitem", { name: "新建工作空间" }).click();
    await page.getByLabel("工作空间名称").fill("临时名称");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("button", { name: /Martech 工作空间/ }).click();
    await page.getByRole("menuitem", { name: "新建工作空间" }).click();
    check((await page.getByLabel("工作空间名称").inputValue()) === "", "新建工作空间的名称关掉后清空");
    await page.keyboard.press("Escape");
    // 搜索弹窗：关掉后查询词清空
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByPlaceholder("搜索会话和 Agent…").fill("落地页");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    check((await page.getByPlaceholder("搜索会话和 Agent…").inputValue()) === "", "搜索框关掉后清空");
    await page.keyboard.press("Escape");
    // 会话菜单：运行中不能删除，原因写成看得见的小字（不再只放在悬停提示里）
    const boot = (await api("GET", "/bootstrap")).body;
    const metrics = boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
    await api("PUT", `/resources/${metrics.id}`, { kind: "tool", name: metrics.name, data: { ...metrics.data, approval: true } });
    const agent = boot.resources.find((r) => r.kind === "agent");
    const session = (await api("POST", "/sessions", { agentId: agent.id, name: "运行中的会话" })).body;
    const run = (await api("POST", `/sessions/${session.id}/runs`, { input: "诊断一下" })).body;
    for (let i = 0; i < 50 && (await api("GET", `/runs/${run.runId}`)).body.status !== "awaiting_approval"; i++) await page.waitForTimeout(200);
    await page.reload();
    await page.getByRole("button", { name: "会话操作 · 运行中的会话" }).click({ force: true });
    await page.getByRole("menu").getByText("会话正在运行，请先停止运行").first().waitFor();
    check(await page.getByRole("menuitem", { name: /删除/ }).isDisabled(), "运行中「删除」禁用");
    await shot("会话菜单-禁用原因");
    await page.keyboard.press("Escape");
    await api("POST", `/runs/${run.runId}/cancel`, {});

    // 服务端限制：每分钟最多 12 次登录尝试，超过后提示也在表单内
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "欢迎回来" }).waitFor();
    await page.locator('input[type="email"]').fill("walk@example.com");
    await page.locator('input[type="password"]').fill("wrong-password");
    for (let i = 0; i < 12; i++) {
      await page.getByRole("button", { name: "登录", exact: true }).click();
      await page.getByRole("button", { name: "登录", exact: true }).isEnabled();
      await page.waitForTimeout(80);
    }
    await page.getByRole("alert").getByText("登录失败：登录尝试过于频繁，请稍后重试，请确认邮箱与密码后重试。").waitFor();
    allow.http = false;
  },
  { setup: false },
);
```

Run: `node /tmp/m3-browser/t11.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t11/`。

- [ ] **Step 10：提交**

```bash
FILES="src/features/auth/AuthPage.tsx src/app/App.tsx src/app/StatusScreens.tsx src/app/RouteView.tsx src/app/UserMenu.tsx src/app/WorkspaceMenu.tsx src/app/SearchDialog.tsx src/app/sessionActions.tsx tests/auth-page.test.ts"
git add $FILES
git commit -m "feat(auth): 居中单卡片的登录与初始化、启动中与断连卡片；外壳遗留——个人菜单名字邮箱同一行、工作空间设置说明行、关掉即清空的搜索与新建名称、会话菜单的禁用原因写成看得见的小字；删除旧登录页

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES src/components/Auth.tsx
```

---

### Task 12：全局收尾——删除 `style.css`、`common.tsx`、`legacyNavigate`、Button / Badge 的旧 variant、tokens 的旧别名；design-lint 规则 1–7；NOTICES

**Files:**
- Modify: `tests/design-lint.test.ts`（重写）、`tests/ui-primitives.test.ts`、`tests/shared-components.test.ts`；`src/styles/index.css`、`src/styles/base.css`、`src/styles/tokens.css`；`src/components/ui/button.tsx`、`src/components/ui/badge.tsx`；`src/components/JsonView.tsx`（一处类名）；`src/app/useRoute.ts`（删 `legacyNavigate`）；`THIRD_PARTY_NOTICES.txt`
- Delete: `src/style.css`, `src/components/common.tsx`

这一步之后，`src` 里不再有任何旧页面、兼容层和旧词汇（spec §16.2、§19 的 M3 一行）。`@ptengine/design-components` 与 `next-themes` 已在 M0 Task 8 从依赖里移除（m3-facts §14），这里补上 NOTICES 里的残留，并让规则 3 连 lockfile 一起守。

**Interfaces:**
- Consumes：Task 1–11 之后的全部代码。
- Produces：Button 的 variant 只剩 `primary`（默认）、`secondary`、`ghost`、`danger`、`danger-soft`、`accent`、`link`；Badge 只剩 `neutral`（默认）、`ok`、`warn`、`err`、`info`、`outline`；`useRoute.ts` 只导出 `useRoute`、`go`、`replaceRoute`（以及 M2 的 `createHashGuard`、`HashGuardDeps`）。

- [ ] **Step 1：写失败测试——重写 `tests/design-lint.test.ts`**

先 `git diff 581195c -- tests/design-lint.test.ts` 确认 M2 没有改过它（有改动就把改动并进下面的新版本）。整份替换为：

```ts
/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（M3 删掉了旧 style.css，不再有豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components，也不能再依赖 next-themes（M0 移除，M3 起连 lockfile 一起守）
 *   4. 带 danger 按钮的文件必须 import ConfirmDialog（启发式，可以逐项豁免）
 *   5. <iframe 只能出现在资产组件里，必须 sandbox="allow-scripts"，不能出现 allow-same-origin
 *   6. 整个 src 只用设计 tokens：不用 Tailwind 自带的调色板、字号、阴影，圆角只用刻度里的几档，也不用 M3 删掉的旧别名
 *   7. 旧页面与兼容层已经删除：没有文件再引用 .legacy-page、LegacyPage、legacyNavigate、components/common、style.css
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = new URL("../", import.meta.url).pathname;
const SRC = join(ROOT, "src");
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
const read = (p: string) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") });
const files = walk(SRC).map(read);
const code = files.filter((f) => /\.tsx?$/.test(f.p));

const COLOR_EXEMPT = new Set(["src/styles/tokens.css"]);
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

test("规则 3：不能再引用 @ptengine/design-components 或 next-themes（源码、测试、脚本、依赖、lockfile）", () => {
  const all = [...files, ...walk(join(ROOT, "tests")).map(read), ...readdirSync(join(ROOT, "scripts")).map((n) => read(join(ROOT, "scripts", n)))];
  const bad = all.filter((f) => f.p !== "tests/design-lint.test.ts" && /@ptengine\/design-components|next-themes/.test(f.s)).map((f) => f.p);
  assert.deepEqual(bad, []);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  for (const dep of ["@ptengine/design-components", "next-themes"]) {
    assert.equal(pkg.dependencies?.[dep], undefined, dep);
    assert.equal(pkg.devDependencies?.[dep], undefined, dep);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8"), /@ptengine\/design-components|next-themes/);
});

/**
 * 规则 4（spec §18.2 第 4 条）：删除类操作必须经过 ConfirmDialog。启发式：文件里有 danger / danger-soft 的按钮，
 * 就必须 import ConfirmDialog。豁免要写明原因。菜单里的"删除"项（DropdownMenuItem variant="destructive"）不在这条规则里：
 * 确认框常常由同一个 hook 在别的文件里渲染（agentActions、sessionActions），按文件检查会误报（裁定 M3-16）。
 */
const DANGER_BUTTON = /\bvariant(?:=\{?\s*|:\s*)["'](?:danger|danger-soft)["']/;
const CONFIRM_EXEMPT: Record<string, string> = {
  "src/components/ui/button.tsx": "danger variant 的定义本身",
};

test("规则 4 的匹配器：认得出 JSX 与 cva 两种写法，不误伤 destructive 菜单项", () => {
  for (const s of ['<Button variant="danger">', "<Button variant='danger-soft'>", '<Button variant={"danger"}>', 'buttonVariants({ variant: "danger" })'])
    assert.ok(DANGER_BUTTON.test(s), s);
  for (const s of ['<DropdownMenuItem variant="destructive">', '<Button variant="dangerous">', 'tone="danger"', '<Button variant="secondary">'])
    assert.ok(!DANGER_BUTTON.test(s), s);
});

test("规则 4：带 danger 按钮的文件必须 import ConfirmDialog", () => {
  const bad = code
    .filter((f) => !(f.p in CONFIRM_EXEMPT) && DANGER_BUTTON.test(f.s) && !/import\s*\{[^}]*\bConfirmDialog\b[^}]*\}\s*from\s*["']@\/components\/ConfirmDialog["']/.test(f.s))
    .map((f) => f.p);
  assert.deepEqual(bad, [], "删除类操作改走 ConfirmDialog；确实不需要确认的，把文件加进 CONFIRM_EXEMPT 并写明原因");
  for (const p of Object.keys(CONFIRM_EXEMPT)) assert.ok(existsSync(join(ROOT, p)), `豁免清单里的文件已经不存在：${p}`);
});

// 资产只能经 AssetFrame 渲染：会话里的分栏、新窗口、资产详情、资产库缩略图都用它（M3 删掉了旧 ArtifactPanel）
const IFRAME_ALLOWED = new Set(["src/components/AssetFrame.tsx"]);

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  const bad: string[] = [];
  for (const f of files) {
    const stripped = f.s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    if (/allow-same-origin/.test(stripped)) bad.push(`${f.p}: 出现 allow-same-origin`);
    if (!/<iframe\b/.test(stripped)) continue;
    if (!IFRAME_ALLOWED.has(f.p)) {
      bad.push(`${f.p}: 不允许在这里使用 iframe`);
      continue;
    }
    // 逐个匹配而不是整份文件"有没有出现过"：文件里有多个 <iframe 时，少写一次
    // sandbox="allow-scripts" 也会被前一种写法放过。
    const iframeCount = (stripped.match(/<iframe\b/g) ?? []).length;
    const sandboxCount = (stripped.match(/sandbox="allow-scripts"/g) ?? []).length;
    if (iframeCount !== sandboxCount) bad.push(`${f.p}: ${iframeCount} 个 <iframe，只有 ${sandboxCount} 个带 sandbox="allow-scripts"`);
  }
  assert.deepEqual(bad, []);
});

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR_UTIL = "bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|placeholder|caret|decoration|shadow|inset-shadow|drop-shadow";
/** M3 从 tokens.css 删掉的 shadcn 旧别名（M0 为旧页面保留的）。border-border-strong、text-accent-ink 这类新 token 不受影响。 */
const ALIAS =
  "background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|subtle-foreground|accent|accent-foreground|destructive|border|input|ring|sidebar(?:-[a-z-]+)?|chart-\\d";
const RULE6: [RegExp, string][] = [
  // neutral-bg / neutral-fg 是我们自己的 token：只拦后面跟数字的调色板写法
  [new RegExp(`^(?:${COLOR_UTIL})-(?:${PALETTE})-\\d{2,3}(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [new RegExp(`^(?:${COLOR_UTIL})-(?:white|black)(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [new RegExp(`^(?:${COLOR_UTIL})-(?:${ALIAS})(?:/\\d+)?$`), "M3 已删除的旧别名，改用 tokens 里的语义色（如 border-border-soft、text-ink-2）"],
  [/^text-(?:xs|sm|base|lg|xl|[2-9]xl)(?:\/.+)?$/, "Tailwind 字号，改用字阶类 text-micro/caption/ui/body/heading/title-sm/title/display"],
  [/^shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^(?:shadow|inset-shadow|drop-shadow)-\[/, "任意值阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^inset-shadow(?:-(?:2xs|xs|sm))?$|^drop-shadow(?:-(?:xs|sm|md|lg|xl|2xl))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
];
// 圆角是白名单：rounded-xs/sm/md/lg/xl/full（以及 none）和它们的方向变体（rounded-l-none、rounded-t-md）；
// 裸 rounded、rounded-2xl 以上和 rounded-[…] 任意值都不行
const RADIUS = /^rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee)(?=-|$))?(?:-(.+))?$/;
const RADIUS_OK = new Set(["xs", "sm", "md", "lg", "xl", "full", "none"]);
/** 去掉变体前缀（hover:、data-[state=open]:、[&_svg:not(...)]: …）和 ! 修饰，得到工具类本身。 */
function utilityOf(token: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === ":" && depth === 0) cut = i + 1;
  }
  return token.slice(cut).replace(/^!|!$/g, "");
}
function rule6Violation(token: string): string | null {
  const u = utilityOf(token);
  for (const [re, why] of RULE6) if (re.test(u)) return why;
  const r = RADIUS.exec(u);
  if (r && !RADIUS_OK.has(r[1] ?? "")) return "圆角不在刻度内，只用 rounded-xs/sm/md/lg/xl/full";
  return null;
}
/** 文件里所有字符串字面量（含 JSX 属性值与模板字符串的各段）：className、cva、cn 和 controlClass 这类常量都在其中。 */
function stringLiterals(path: string, source: string): { text: string; line: number }[] {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const out: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      out.push({ text: node.text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

test("规则 6 的匹配器：拦住 Tailwind 自带的调色板、字号、阴影、刻度外圆角和旧别名，放过我们的 tokens", () => {
  const flagged = (t: string) => rule6Violation(t) !== null;
  const bad = ["bg-blue-500", "text-gray-700/50", "hover:border-red-200", "border-t-slate-100", "ring-white", "bg-black/40", "ring-offset-white"]
    .concat(["text-sm", "md:text-2xl", "text-base/7", "shadow", "shadow-md", "hover:shadow-lg", "shadow-inner", "shadow-[0_1px_2px_black]", "drop-shadow-md", "inset-shadow-sm"])
    .concat(["rounded-2xl", "rounded-[6px]", "rounded-t-[4px]", "rounded", "rounded-t", "rounded-3xl", "!rounded-4xl"])
    .concat(["bg-accent", "text-accent", "border-border", "text-muted-foreground", "bg-primary", "text-destructive", "bg-sidebar-accent", "focus-visible:ring-ring"]);
  for (const t of bad) assert.ok(flagged(t), `应该拦住 ${t}`);
  const ok = ["bg-neutral-bg", "text-neutral-fg", "bg-surface", "text-ink-3", "text-ui", "text-title-sm", "text-accent-ink", "bg-accent-soft"]
    .concat(["shadow-focus", "shadow-focus-err", "shadow-pop", "shadow-composer", "shadow-none", "focus-visible:shadow-focus", "drop-shadow-none"])
    .concat(["rounded-xs", "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full", "rounded-l-none", "rounded-t-md"])
    .concat(["before:rounded-r-full", "rounded-tl-lg", "[&>*:not(:first-child)]:rounded-l-none"])
    .concat(["transition-[border-color,box-shadow]", "[&_svg:not([class*='size-'])]:size-4", "border-border-strong", "border-border-soft", "bg-selected"]);
  for (const t of ok) assert.ok(!flagged(t), `不应拦住 ${t}`);
});

test("规则 6：整个 src 只用设计 tokens（调色板、字号、阴影、圆角、旧别名）", () => {
  assert.ok(code.length >= 120, `扫描范围异常：只找到 ${code.length} 个 .ts/.tsx 文件`);
  const bad: string[] = [];
  for (const f of code)
    for (const { text, line } of stringLiterals(f.p, f.s))
      for (const token of text.split(/\s+/).filter(Boolean)) {
        const why = rule6Violation(token);
        if (why) bad.push(`${f.p}:${line}: ${token}（${why}）`);
      }
  assert.deepEqual(bad, []);
});

test("规则 7：旧页面与兼容层已经删除，没有残留引用（spec §19 M3）", () => {
  for (const p of ["src/style.css", "src/components/common.tsx", "src/components/Resources.tsx", "src/components/Settings.tsx", "src/components/Auth.tsx", "src/components/ArtifactPanel.tsx", "scripts/ui-audit-legacy.mjs"])
    assert.ok(!existsSync(join(ROOT, p)), `应该已经删除：${p}`);
  const bad = files.filter((f) => /legacy-page|LegacyPage|legacyNavigate|components\/common|style\.css/.test(f.s)).map((f) => f.p);
  assert.deepEqual(bad, []);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/design-lint.test.ts`
Expected：FAIL。至少有：规则 7（`src/style.css`、`src/components/common.tsx` 还在；`src/styles/index.css`、`src/app/useRoute.ts` 里还有 `style.css` / `legacyNavigate`）、规则 1（`style.css` 不再豁免）、规则 6（`button.tsx` / `badge.tsx` 的旧 variant、`common.tsx` 里的旧别名类）。

- [ ] **Step 3：删除 `common.tsx`**

Run: `grep -rnE 'components/common|from "\./common"' src tests scripts`
Expected：只剩 `tests/shared-components.test.ts` 的 `import { Empty } from "../src/components/common.tsx";`，以及 `src/style.css` 注释里提到 `src/components/common.tsx` 的一处（Step 4 连文件删除）。旧页面都已删除，M1、M2 的两处在 Task 1 改走了。

`tests/shared-components.test.ts` 整份替换为（与 HEAD 相比只去掉了 `Empty` 的 import 和"common.Empty 保持旧签名"那一条用例）：

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Plug } from "lucide-react";
import { StatusPill } from "../src/components/StatusPill.tsx";
import { EmptyState } from "../src/components/EmptyState.tsx";
import { PageHeader } from "../src/components/PageHeader.tsx";
import { formatJson, JsonView } from "../src/components/JsonView.tsx";
import { AgentAvatar } from "../src/components/AgentAvatar.tsx";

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

test("JsonView 按 UTF-8 字节数折叠：2000 个汉字是 6000 字节，超过 4 KB 就折叠并显示 6 KB", () => {
  const cjk = renderToStaticMarkup(h(JsonView, { value: "中".repeat(2000) }));
  assert.match(cjk, /内容较长（6 KB），点击展开/);
  assert.doesNotMatch(cjk, /<pre/);
  const ascii = renderToStaticMarkup(h(JsonView, { value: "a".repeat(3000) }));
  assert.match(ascii, /<pre/);
});

test("AgentAvatar 未知颜色回落到 blue", () => {
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "pink" })), /bg-agent-blue-bg/);
  assert.match(renderToStaticMarkup(h(AgentAvatar, { color: "teal" })), /bg-agent-teal-bg/);
});
```

```bash
git rm -q src/components/common.tsx
```

- [ ] **Step 4：删除 `src/style.css`，把新页面也依赖的几条 base 规则迁到 `base.css`**

1. 确认没有新代码还在用 `style.css` 里的类。把下面的检查脚本存为 `/tmp/m3-browser/legacy-classes.mjs`，在 worktree 根目录运行：

```js
// /tmp/m3-browser/legacy-classes.mjs —— 删 src/style.css 之前的检查（M3 Task 12）。在 worktree 根目录运行。
// 列出 style.css 里定义的每个类名，在 src 下的 .ts/.tsx 的字符串里逐个找整词出现；
// 只看写类名的行（className=、cn(、cva(、class:），不看将被一起删除的 src/components/common.tsx；
// 输出"还有人用"的类名和位置。和 Tailwind 工具类同名的（如 grow、contents）也会列出来，由人判断。
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync("src/style.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const classes = [...new Set([...css.matchAll(/\.(-?[a-zA-Z_][\w-]*)/g)].map((m) => m[1]))].filter((c) => !/^\d/.test(c));
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /\.tsx?$/.test(e.name) ? [join(d, e.name)] : []));
const files = walk("src")
  .filter((p) => p !== join("src", "components", "common.tsx"))
  .map((p) => ({ p, s: readFileSync(p, "utf8") }));
const CLASS_LINE = /className=|\bcn\(|\bcva\(|class:/;
let hits = 0;
for (const c of classes) {
  const re = new RegExp(`["'\`\\s]${c.replace(/[-]/g, "\\-")}(?=["'\`\\s])`);
  for (const f of files)
    f.s.split("\n").forEach((line, i) => {
      if (CLASS_LINE.test(line) && re.test(line)) {
        hits++;
        console.log(`${c}\t${f.p}:${i + 1}\t${line.trim().slice(0, 100)}`);
      }
    });
}
console.log(`\nstyle.css 定义了 ${classes.length} 个类名，src 里有 ${hits} 处疑似引用`);
```

Run: `node /tmp/m3-browser/legacy-classes.mjs`
Expected：最后一行"src 里有 2 处疑似引用"，两处都是 `data-slot="empty"`（`ui/empty.tsx`）与 `data-slot="field"`（`ui/field.tsx`）——是属性值，不是类名。出现别的类名（M2 的代码也在扫描范围内）时，先把那处改成 token 类，再继续。

2. `src/styles/index.css` 整份替换为（去掉最后两行 `@import "../style.css";` 和它的注释）：

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "./tokens.css";
@import "./base.css";
```

3. `src/styles/base.css` 整份替换为（与 HEAD 相比：第 5 行 `var(--color-border)` 改成 `var(--border-soft)`；`@layer base` 里补上原在 `style.css` base 层的指针、`touch-action`、链接下划线偏移、`svg` 不收缩几条（m3-facts §14）；减少动效时 `scroll-behavior: auto`）：

```css
@layer base {
  *,
  ::before,
  ::after {
    border-color: var(--border-soft);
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
  /* 以下几条原在旧页面样式表的 base 层，新页面也依赖（M3 Task 12 迁来）：
     Tailwind v4 的 preflight 把按钮的指针改回了默认箭头；font: inherit 已由 preflight 负责，不再重复。 */
  button,
  a,
  input,
  textarea {
    touch-action: manipulation;
  }
  button:not(:disabled),
  [role="button"] {
    cursor: pointer;
  }
  button:disabled {
    cursor: not-allowed;
  }
  a {
    text-underline-offset: 3px;
  }
  svg {
    flex-shrink: 0;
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
/* Tailwind preflight 把列表的 list-style 设成了 none，这里恢复序号与圆点 */
.prose-chat ul {
  list-style: disc;
}
.prose-chat ol {
  list-style: decimal;
}
.prose-chat ul ul {
  list-style: circle;
}
.prose-chat li {
  margin: 2px 0;
}
.prose-chat li::marker {
  color: var(--ink-3);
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
    scroll-behavior: auto !important;
  }
}
```

4. 删除：

```bash
git rm -q src/style.css
```

- [ ] **Step 5：删除 tokens 的旧别名**

类名里的旧别名（`bg-accent`、`text-muted-foreground`、`border-border`…）由 Step 1 的规则 6 精确检查（按工具类整词匹配，`border-border-strong`、`text-accent-ink` 这类新 token 不受影响），不用 grep；Step 9 跑它时如果报出 M2 或更早代码里的旧别名，按提示换成新 token（`border-border` → `border-border-soft`，`text-muted-foreground` → `text-ink-2`，`bg-accent` → `bg-selected`，`bg-primary` → `bg-ink`）。CSS 里直接引用旧变量的，用下面的命令查：

Run: `grep -rnE 'var\(--(color-)?(background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|subtle-foreground|accent|accent-foreground|destructive|border|input|ring|sidebar[a-z-]*|chart-[0-9])\)' src --include='*.tsx' --include='*.ts' --include='*.css' | grep -v '^src/styles/tokens.css'`
Expected：没有输出（`base.css` 第 5 行的 `var(--color-border)` 已在 Step 4 改掉）。有输出就先改成新变量（`--border-soft`、`--ink-2` 等）。

`src/styles/tokens.css` 整份替换为（与 HEAD 相比：开头注释的命名对照改写；删掉 `:root` 里"shadcn 兼容别名"与"PT 图表色别名"两段、`@theme inline` 里"旧别名"一段）：

```css
/*
 * 设计 tokens —— 全项目唯一允许出现色值字面量的文件（tests/design-lint.test.ts 规则 1）。
 * 取值来源：docs/superpowers/specs/2026-09-28-ui-redesign-design.md §4。
 * 业务代码只通过 Tailwind 语义类（bg-surface、text-ink-3 …）或 var(--*) 取色。
 *
 * 命名对照：
 * - spec 的强调色 = accent-ink（M3 删掉了旧别名 bg-accent / text-accent / border-border 等，design-lint 规则 6 拦截）；
 * - 控件边框 = border-border-strong；
 * - 卡片/分隔边框 = border-border-soft / border-divider。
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


  --font-sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
  --font-serif: "Songti SC", "Noto Serif SC", "Source Han Serif SC", Georgia, serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;

  /* xs 只给 checkbox 这类小控件 */
  --radius-xs: 4px;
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

- [ ] **Step 6：删除 Button 与 Badge 的旧 variant**

只找 Button / Badge 的旧取值（`DropdownMenuItem`、`Alert` 自己也有 `variant="destructive"`，不能一起算；Button 的 `secondary` 是新词汇、Badge 的 `secondary` 是旧词汇，所以分开列，预检 M3）：

```bash
BTN='default|tertiary|brand|destructive|ghost-destructive|secondary-destructive'
BADGE='default|secondary|muted|success|warning|destructive|information'
grep -rnE "<Button[^>]*variant=\{?\"($BTN)\"|buttonVariants\(\{[^}]*variant: \"($BTN)\"|<Badge[^>]*variant=\{?\"($BADGE)\"|badgeVariants\(\{[^}]*variant: \"($BADGE)\"" src
```

Expected：没有输出（Task 11 之后在 `a14540a` 的真实代码上实测如此）。多行 JSX 里 `variant` 不在 `<Button` 同一行的写法这条 grep 看不到，所以最终以替换之后的 `npm run check` 为准：cva 的 `VariantProps` 会让残留的旧取值变成类型错误。有残留时换成新词汇（`default` → 不写或 `primary`、`destructive` → `danger`、`ghost-destructive` / `secondary-destructive` → `danger-soft`、`tertiary` → `secondary`、`brand` → `accent`；Badge 的 `success` / `warning` / `destructive` / `information` / `secondary` / `muted` → `ok` / `warn` / `err` / `info` / `neutral` / `neutral`）。

`src/components/ui/button.tsx` 与 `src/components/ui/badge.tsx` 整份替换为：

```tsx
import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const INK = "bg-ink text-ink-inverse hover:bg-ink/90";
const DANGER = "bg-err-fg text-ink-inverse hover:bg-err-fg/90";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent font-medium outline-none transition-colors duration-120 focus-visible:shadow-focus disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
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

`tests/ui-primitives.test.ts` 整份替换为（旧词汇的三条用例换成新词汇的断言；其余用例不变；Task 2 改过的那行注释保持改后的样子）：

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
import { Tabs, TabsList, TabsTrigger, TabsContent } from "../src/components/ui/tabs.tsx";

test("Button 默认就是墨色主按钮（primary）；旧词汇在 M3 删除后不再存在", () => {
  assert.equal(buttonVariants(), buttonVariants({ variant: "primary" }));
  assert.match(buttonVariants({ variant: "primary" }), /\bbg-ink\b/);
});

test("Button 的 danger 与 danger-soft 用错误色", () => {
  for (const v of ["danger", "danger-soft"] as const) assert.match(buttonVariants({ variant: v }), /err-fg/, v);
});

test("Button ghost 没有底色；accent 是墨靛（只给发送按钮）", () => {
  assert.doesNotMatch(buttonVariants({ variant: "ghost" }), /\bbg-(ink|surface)\b/);
  assert.match(buttonVariants({ variant: "accent" }), /\bbg-accent-ink\b/);
});

test("Button asChild 把样式交给子元素", () => {
  const html = renderToStaticMarkup(
    h(Button, { asChild: true }, h("a", { href: "#/" }, "去首页")),
  );
  assert.match(html, /^<a[^>]*href="#\/"/);
  assert.match(html, /bg-ink/);
});

test("Badge 只有 tokens 里的五种状态色调和 outline", () => {
  for (const tone of ["neutral", "ok", "warn", "err", "info"] as const) assert.match(badgeVariants({ variant: tone }), new RegExp(`\\bbg-${tone}-bg\\b`), tone);
  assert.equal(badgeVariants(), badgeVariants({ variant: "neutral" }));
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

// DialogContent 关闭按钮的可访问名称：SSR 下 Radix 不渲染 portal，单测断言不到；
// 改由 scripts/ui-walkthrough.mjs 在真实浏览器里断言 aria-label 为「关闭」（M3 删掉了 ui-audit-legacy.mjs）。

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
```

Run: `npm run check`
Expected：通过（没有残留的旧 variant）。

- [ ] **Step 7：`useRoute.ts` 删 `legacyNavigate`；JsonView 的链接加下划线**

1. `src/app/useRoute.ts`（M2 Task 6 修复轮之后的版本，含 `createHashGuard`）：把第 3 行的 `import { fromLegacy, parseHash, toHash, type Route } from "./routes";` 改为 `import { parseHash, toHash, type Route } from "./routes";`，删掉文件末尾的

```ts
/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
```

其余不动（`fromLegacy` 本身留在 `routes.ts`，`parseHash` 用它把旧链接映射到新路由，spec §17 第 17 条）。

Run: `grep -rn "legacyNavigate\|LegacyPage\|legacy-page" src tests scripts`
Expected：只有 `tests/design-lint.test.ts`（文件头注释与规则 7 的正则）。

2. `src/components/JsonView.tsx`："点击展开"是链接样式的按钮，补上下划线（M0 报告遗留）。把

```tsx
          className="w-full px-2.5 py-2 text-left text-caption text-accent-ink hover:bg-hover"
```

改为

```tsx
          className="w-full px-2.5 py-2 text-left text-caption text-accent-ink underline underline-offset-4 hover:bg-hover"
```

- [ ] **Step 8：`THIRD_PARTY_NOTICES.txt` 删掉 next-themes 的许可证段**

这份文件是手工维护的（m3-facts §14），以 70 个 `=` 的行分隔各段。在 worktree 根目录运行：

```bash
python3 - <<'EOF'
p = "THIRD_PARTY_NOTICES.txt"
s = open(p, encoding="utf-8").read()
sep = "=" * 70
blocks = s.split("\n" + sep + "\n")
kept = [b for b in blocks if not b.startswith("next-themes ")]
assert len(kept) == len(blocks) - 1, "应当恰好删掉一段"
open(p, "w", encoding="utf-8").write(("\n" + sep + "\n").join(kept))
EOF
```

Run: `grep -c "next-themes\|@ptengine" THIRD_PARTY_NOTICES.txt; git diff --stat -- THIRD_PARTY_NOTICES.txt`
Expected：`0`；`1 file changed, 27 deletions(-)`。

- [ ] **Step 9：运行测试，确认通过**

Run: `node --import tsx --test tests/design-lint.test.ts tests/ui-primitives.test.ts tests/shared-components.test.ts tests/field-label.test.ts`
Expected：PASS，0 fail。

Run: `npm run check && npm test && npm run build && npm run walkthrough`
Expected：全部通过；`vite build` 没有 "Can't resolve '../style.css'" 之类的报错。

- [ ] **Step 10：浏览器实跑**

存 `/tmp/m3-browser/t12.mjs`（端口 3462）：逐页确认没有 `.legacy-page`、样式表里没有旧类名的规则、正文基准 13px、按钮是手形指针（迁到 base.css 的规则），并复查提示没有盖住抽屉底栏：

```js
import { withApp } from "/tmp/m3-browser/harness.mjs";

// 删掉 style.css 之后的回归（Task 12 的重点风险：旧样式残留，或新页面偷偷依赖旧样式）
await withApp("t12", 3462, async ({ page, shot, check, open, drawer, gone }) => {
  const pages = ["#/", "#/sessions", "#/agents", "#/connections/tools", "#/connections/mcp", "#/connections/skills", "#/connections/memory", "#/assets", "#/settings/models", "#/settings/data"];
  for (const hash of pages) {
    await open(hash);
    const r = await page.evaluate(() => {
      const legacyRules = [];
      for (const sheet of [...document.styleSheets])
        for (const rule of [...sheet.cssRules]) {
          const sel = rule.selectorText ?? "";
          if (/\.(legacy-page|resource-row|page-title|config-row|modal-wide|auth-page|artifact-panel)\b/.test(sel)) legacyRules.push(sel);
        }
      const btn = document.querySelector("main button:not(:disabled)");
      return {
        legacy: document.querySelectorAll(".legacy-page").length,
        legacyRules,
        body: getComputedStyle(document.body).fontSize,
        cursor: btn ? getComputedStyle(btn).cursor : "none",
      };
    });
    check(r.legacy === 0 && r.legacyRules.length === 0, `${hash}：没有 .legacy-page，也没有旧 style.css 的规则（${r.legacyRules.slice(0, 3).join(",")}）`);
    check(r.body === "13px", `${hash}：正文基准 13px（实测 ${r.body}）`);
    check(r.cursor === "pointer" || r.cursor === "none", `${hash}：按钮的鼠标指针是手形（迁到 base.css 的规则，实测 ${r.cursor}）`);
  }
  await shot("连接-工具");

  // 提示抬高到抽屉底栏之上，不盖住「保存」（裁定 M3-17）
  await open("#/connections/tools");
  await page.getByRole("list", { name: "工具", exact: true }).getByRole("listitem").filter({ hasText: "指标计算器" }).getByRole("button", { name: "编辑", exact: true }).click();
  await drawer().getByLabel("描述", { exact: true }).fill("改一下，触发一条提示");
  await drawer().getByRole("button", { name: "保存", exact: true }).click();
  const toast = page.locator("[data-sonner-toast]").first();
  await toast.waitFor();
  await gone("drawer");
  await page.waitForTimeout(800); // 等进场动画（translateY）结束再量
  const box = await toast.boundingBox();
  await page.getByRole("list", { name: "工具", exact: true }).getByRole("listitem").filter({ hasText: "指标计算器" }).getByRole("button", { name: "编辑", exact: true }).click();
  await page.waitForTimeout(400);
  const footer = await page.locator('[data-slot="sheet-footer"]').boundingBox();
  check(box && footer && box.y + box.height <= footer.y, `提示在抽屉底栏上方（提示底边 ${Math.round((box?.y ?? 0) + (box?.height ?? 0))} / 底栏顶边 ${Math.round(footer?.y ?? 0)}）`);
  await shot("提示与抽屉底栏");
});
```

Run: `node /tmp/m3-browser/t12.mjs`
Expected：最后一行"全部通过"。截图：`/tmp/m3-t12/`。

再把 Task 2–11 的脚本全部回归一遍（删掉 `style.css` 与旧别名最容易在这里出问题）。存 `/tmp/m3-browser/all.mjs`：

```js
// 依次运行 t2…t12，打印每个脚本的结果（M3 Task 12 回归与 Task 14 验收用）
import { spawnSync } from "node:child_process";
const only = process.argv.slice(2);
const list = only.length ? only : ["t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11", "t12"];
let failed = 0;
for (const t of list) {
  const r = spawnSync(process.execPath, [`/tmp/m3-browser/${t}.mjs`], { encoding: "utf8" });
  const lines = (r.stdout + r.stderr).trim().split("\n");
  const ok = r.status === 0 && lines.at(-1) === "全部通过";
  if (!ok) failed++;
  console.log(`${t}: ${ok ? "全部通过" : "失败\n" + lines.slice(-12).join("\n")}`);
}
process.exitCode = failed ? 1 : 0;
```

Run: `node /tmp/m3-browser/all.mjs`
Expected：11 行都是"全部通过"，退出码 0。

- [ ] **Step 11：提交**

```bash
FILES="tests/design-lint.test.ts tests/ui-primitives.test.ts tests/shared-components.test.ts src/styles/index.css src/styles/base.css src/styles/tokens.css src/components/ui/button.tsx src/components/ui/badge.tsx src/components/JsonView.tsx src/app/useRoute.ts THIRD_PARTY_NOTICES.txt"
git add $FILES
git commit -m "chore(ui): 全局收尾——删除旧 style.css、common.tsx、legacyNavigate、Button/Badge 旧 variant 与 tokens 旧别名，新页面依赖的 base 规则迁入 base.css；design-lint 启用规则 3、4，规则 6 扫描整个 src，规则 1 不再豁免 style.css，新增规则 7；NOTICES 去掉 next-themes

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES src/style.css src/components/common.tsx
```

---

### Task 13：走查补上连接页抽屉、资产库与详情、设置页逐个子页、退出登录与查看者（spec §18.3 第 7–9 步），固化旧审计脚本的检查

**Files:**
- Modify: `scripts/ui-walkthrough.mjs`

**Interfaces:**
- Consumes：Task 2–11 的页面；M2 Task 9 写进走查的块（"Agent 列表-卡片"…"编辑器-放弃更改"；末尾的"查看者-Agent 列表""查看者-编辑器只读"）和它建好的查看者成员 `viewer@example.com / viewer-pass-123`；走查已有的变量 `page`、`base`、`step`、`errors`、`apiCall`、`sessionId`（"审批"那一步的会话，跑完后带步骤）。
- Produces：`npm run walkthrough` 覆盖 spec §18.3 的全部 9 步；裁定 M3-1 里旧审计脚本的 R1（抽屉关闭按钮叫"关闭"、抽屉里的下拉在最上层）、R3（资产预览撑满）、R4（失败提示不是白底）与两个查看者场景。

执行前先 `git diff 581195c -- scripts/ui-walkthrough.mjs`，应当只有 M2 Task 9 加的两块（M2 验收修复可能还有小改动，Task 1 Step 1 已核对过）；按下面的**步骤名锚点**找位置，不按行号。这些锚点在 `a14540a` 上各恰好出现一次，套用后走查 52 张截图、没有页面错误。

- [ ] **Step 1：console 处理允许一个故意触发的 400**

"设置-失败提示"一步要故意保存一个私网地址，服务端回 400，浏览器会打一条 console error。把

```js
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
```

改为

```js
  // M3：只有"设置-失败提示"一步故意触发 400（原 ui-audit-legacy 的 allowHttp400 做法），这一步里的 400 不算页面错误
  let allowHttp400 = false;
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (allowHttp400 && /status of 400/.test(m.text())) return;
    errors.push(m.text());
  });
```

并在文件开头第三行注释（"环境变量：…"）下面加一行：

```js
// M3 起兼做原 ui-audit-legacy 的几条回归检查：抽屉关闭按钮的名称、抽屉里的下拉在最上层、资产预览的高度、失败提示的底色。
```

- [ ] **Step 2：owner 部分——连接抽屉、资产、设置子页**

插在 M2 那一块的最后一步（"编辑器-放弃更改"）之后、`await step("搜索弹窗", async () => {` 之前。"资产库-缩略图"用到的"走查资产"是前面"资产分栏"那一步建的；"设置-失败提示"之后 `allowHttp400` 立刻复位。

```js
  // ---- M3：连接页抽屉（spec §18.3 第 7 步）。关闭按钮的名字、抽屉里的下拉在最上层，原是 ui-audit-legacy 的 R1 检查（裁定 M3-1）
  const m3drawer = () => page.getByRole("dialog");
  /** 按 Esc 关掉抽屉（先关下拉再关抽屉时按两次，中间等一下），并确认它真的从 DOM 里消失；关不上记为页面错误，不中断走查 */
  const m3close = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
    }
    await page
      .locator('[data-slot="sheet-content"]')
      .waitFor({ state: "detached", timeout: 5000 })
      .catch((e) => errors.push("抽屉没有关上：" + e.message.slice(0, 120)));
  };
  await step("连接-工具抽屉", async () => {
    await page.goto(base + "/#/connections/tools");
    await page.getByRole("list", { name: "工具", exact: true }).getByRole("listitem").filter({ hasText: "示例营销指标" }).getByRole("button", { name: "编辑", exact: true }).click();
    await m3drawer().getByRole("heading", { name: "示例营销指标" }).waitFor();
    const close = await m3drawer().locator(':scope > button[aria-label]').last().getAttribute("aria-label");
    if (close !== "关闭") throw new Error(`抽屉关闭按钮的可访问名称应为「关闭」，实测 ${close}`);
    await m3drawer().getByRole("combobox", { name: "工具类型" }).click();
    await page.getByRole("listbox").waitFor();
  });
  await m3close(2);
  await step("连接-MCP 抽屉", async () => {
    await page.goto(base + "/#/connections/mcp");
    await page.getByRole("button", { name: "添加 MCP 服务", exact: true }).first().click();
    await m3drawer().getByLabel("服务 URL").waitFor();
    await m3drawer().getByRole("combobox", { name: "认证方式" }).waitFor();
  });
  await m3close();
  await step("连接-Skills 抽屉", async () => {
    await page.goto(base + "/#/connections/skills");
    await page.getByRole("list", { name: "技能", exact: true }).getByRole("button", { name: "查看", exact: true }).first().click();
    await m3drawer().getByRole("combobox", { name: "选择文件" }).waitFor();
    await m3drawer().getByText("落地页诊断").first().waitFor();
  });
  await m3close();
  await step("连接-记忆抽屉", async () => {
    await page.goto(base + "/#/connections/memory");
    await page.getByRole("button", { name: "添加记忆", exact: true }).first().click();
    await m3drawer().getByLabel("标题", { exact: true }).waitFor();
  });
  await m3close();
  // ---- M3：资产库缩略图与详情（"资产分栏"那一步建过一份"走查资产"）
  await step("资产库-缩略图", async () => {
    await page.goto(base + "/#/assets");
    await page.getByRole("list", { name: "资产" }).getByRole("link", { name: /走查资产/ }).locator('[data-thumb="mounted"] iframe[sandbox="allow-scripts"]').waitFor();
  });
  await step("资产详情", async () => {
    await page.getByRole("list", { name: "资产" }).getByRole("link", { name: /走查资产/ }).click();
    await page.locator('header[aria-label="资产页头"]').getByRole("heading", { name: "走查资产" }).waitFor();
    // 原 ui-audit-legacy 的 R3：预览要撑满剩余高度，不能只有内容那么高
    const h = (await page.locator('iframe[sandbox="allow-scripts"]').boundingBox())?.height ?? 0;
    if (h < 400) throw new Error(`资产预览只有 ${Math.round(h)}px 高`);
  });
  // ---- M3：设置页逐个子页（spec §18.3 第 8 步）
  await page.goto(base + "/#/settings/models");
  for (const label of ["模型连接", "成员", "API Key", "脚本执行", "操作审计", "数据与存储"])
    await step(`设置-${label}`, async () => {
      await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("heading", { name: label, exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
    });
  // 原 ui-audit-legacy 的 R4：失败提示不能是白底
  await step("设置-失败提示", async () => {
    allowHttp400 = true;
    await page.getByRole("navigation", { name: "设置分区" }).getByRole("button", { name: "脚本执行", exact: true }).click();
    await page.getByLabel("执行服务 URL").fill("https://10.0.0.1/execute");
    await page.getByRole("button", { name: "保存执行设置", exact: true }).click();
    const toast = page.locator('[data-sonner-toast][data-type="error"]').first();
    await toast.waitFor();
    await page.waitForTimeout(400);
    const bg = await toast.evaluate((el) => getComputedStyle(el).backgroundColor);
    if (/^rgba?\(255, 255, 255(, 1)?\)$/.test(bg) || bg === "rgba(0, 0, 0, 0)") throw new Error("失败提示是白底：" + bg);
  });
  allowHttp400 = false;
```

- [ ] **Step 3：退出登录改走界面（spec §18.3 第 9 步）**

M2 的"查看者-Agent 列表"一步开头是用 `fetch("/api/auth/logout")` 退出再 `goto` + `reload`。在 `// ---- M2：查看者（spec §3、§9.7）` 这一行**之前**插入：

```js
  // ---- M3：退出登录（spec §18.3 第 9 步），之后用查看者登录
  await step("退出登录", async () => {
    await page.getByRole("button", { name: /^个人菜单 · / }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByRole("heading", { name: "欢迎回来" }).waitFor();
  });
```

然后在"查看者-Agent 列表"一步里删掉开头这三行（退出已经由上一步从个人菜单完成，页面停在登录页）：

```js
    await page.evaluate(() => fetch("/api/auth/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    await page.goto(base + "/");
    await page.reload();
```

保留紧跟着的 `await page.locator('input[type="email"]').waitFor();` 及之后的登录代码。

- [ ] **Step 4：查看者看连接页、设置页、带步骤的已完成会话**

追加在 `try` 块的最后，也就是 M2 的"查看者-编辑器只读"一步之后（M1 报告遗留：查看者会话页的渲染覆盖；原审计脚本的"查看者-工具页""查看者-会话页"）：

```js
  // ---- M3：查看者看连接页、设置页、带步骤的已完成会话（M1 报告遗留：查看者会话页的渲染覆盖）
  await step("查看者-连接页", async () => {
    await page.goto(base + "/#/connections/tools");
    await page.getByRole("note").filter({ hasText: "只有工作空间所有者可以修改连接" }).waitFor();
    if (await page.getByRole("button", { name: "添加工具", exact: true }).count()) throw new Error("查看者不应看到「添加工具」");
  });
  await step("查看者-设置页", async () => {
    await page.goto(base + "/#/settings/members");
    await page.waitForURL((u) => u.hash === "#/settings/models");
    const items = await page.getByRole("navigation", { name: "设置分区" }).getByRole("button").allInnerTexts();
    if (items.join("|") !== "模型连接|数据与存储") throw new Error("查看者的设置子页不对：" + items.join("|"));
  });
  await step("查看者-会话页", async () => {
    await page.goto(base + `/#/c/${sessionId}`);
    await page.getByRole("button", { name: /完成 \d+ 个步骤/ }).first().waitFor({ timeout: 15000 });
    // 查看者的 composer 是禁用的，提示写在占位文字里（M1 composerMode 的 viewer 分支）
    if (!(await page.getByPlaceholder("你是查看者，无法发送消息").isDisabled())) throw new Error("查看者的输入框应当禁用");
  });
```

- [ ] **Step 5：运行走查**

Run: `npm run build && npm run walkthrough`
Expected：退出码 0，没有"页面错误"一节；新加的 20 个步骤（owner 16 个：连接 4、资产 2、设置子页 6、失败提示 1……以截图目录为准；退出登录 1；查看者 3）都有截图，没有"-失败"截图。截图目录写进 Task 报告。

- [ ] **Step 6：提交**

```bash
FILES="scripts/ui-walkthrough.mjs"
git add $FILES
git commit -m "chore(ui): 走查补上连接页抽屉、资产库与详情、设置页逐个子页、从个人菜单退出登录与查看者三步，并接住原旧页面审计的关闭按钮、下拉层级、预览高度、失败提示底色检查

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 14：M3 验收与报告（含 M0–M3 最终状态汇总）

**Files:**
- Create: `docs/superpowers/plans/2026-09-29-ui-redesign-m3-report.md`
- Modify：只修改验收中发现问题的文件（最多修 5 处，每处单独提交；超出的写进报告的"遗留"）

**Interfaces:**
- Consumes：Task 1–13 的全部产物；M0、M1、M2 的报告（`docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md`、`…-m1-report.md`、`…-m2-report.md`）；SDD 账本（`.superpowers/sdd/…-m3-rest/progress.md`，被 git 忽略、是易失的——报告里要写结论，不能只引用账本）。
- Produces：M3 报告；UI 重构（M0–M3）的最终状态，供用户统一做视觉验收（M0 报告 Ruling 2）。

- [ ] **Step 1：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough && node /tmp/m3-browser/all.mjs`
Expected：全部通过；记下测试总数（`ℹ tests N`）、走查步骤数与截图目录、11 个浏览器脚本的结果。

- [ ] **Step 2：残留与门禁复查**

逐条执行，把输出写进报告：

1. `ls src/style.css src/components/common.tsx src/components/Resources.tsx src/components/Settings.tsx src/components/Auth.tsx src/components/ArtifactPanel.tsx src/components/Dashboard.tsx src/components/AgentEditor.tsx scripts/ui-audit-legacy.mjs 2>&1 | grep -c "No such file"` → `9`。
2. `grep -rn "legacyNavigate\|LegacyPage\|legacy-page\|components/common\|style\.css\|@ptengine\|next-themes" src tests scripts package.json pnpm-lock.yaml THIRD_PARTY_NOTICES.txt` → 只有 `tests/design-lint.test.ts` 自己（注释、规则 3 与规则 7 的正则）。
3. `node --import tsx --test tests/design-lint.test.ts` → 规则 1–7 与两个匹配器用例全部通过。
4. 单文件行数：`find src -name '*.ts*' -exec wc -l {} + | sort -n | tail -5` → 最大的不超过 400 行（spec §16.4）。

- [ ] **Step 3：强调色五处核对**

Run: `grep -rn "accent-ink" src | grep -v "^src/styles/tokens.css"`
Expected：每一处都能归到五类之一（在 scratch 上的实测）：品牌标记 `src/app/Brand.tsx`；当前导航细条 `src/app/Sidebar.tsx`；发送按钮 `src/features/conversation/Composer.tsx` 与 `ui/button.tsx` 的 `accent` variant；链接 `ui/button.tsx` 的 `link` variant、`src/components/ui/empty.tsx` 的链接、`HomePage.tsx` 的"去设置"、`ConnectionsTab.tsx` 的"打开授权页 ↗"、`JsonView.tsx` 的"点击展开"（都带下划线）；焦点环 `src/components/ui/control.ts` 与 `src/styles/base.css` 的 outline。M2 的代码也在结果里，同样逐个归类。归不进去的就是问题，按 Step 5 处理。

- [ ] **Step 4：与 mockup 逐屏对照**

把下面的脚本存为 `/tmp/m3-browser/mockups.mjs`，在 worktree 根目录运行，得到 mockup 04、05、06 的整页截图：

```js
// /tmp/m3-browser/mockups.mjs —— 把 mockup 04 / 05 / 06 各截一张整页图，给 M3 验收对照用。在 worktree 根目录运行。
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(join(process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DIR = "docs/superpowers/specs/2026-09-28-ui-redesign-mockups";
const out = "/tmp/m3-mockups";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  for (const name of ["04-shell", "05-conversation", "06-other-screens"]) {
    await page.goto("file://" + resolve(DIR, `${name}.html`));
    await page.waitForTimeout(500);
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    console.log("截图", file);
  }
} finally {
  await browser.close();
}
```

Run: `node /tmp/m3-browser/mockups.mjs`
Expected：`/tmp/m3-mockups/04-shell.png`、`05-conversation.png`、`06-other-screens.png`。

逐屏对照（左边 mockup 的段落，右边走查或 Task 脚本的截图）：

| mockup | 对照截图 | 看什么 |
|---|---|---|
| 06 "连接与能力" | 走查"连接-工具""连接-MCP""连接-Skills""连接-记忆"与四个抽屉；`/tmp/m3-t2/01-工具列表.png`、`/tmp/m3-t3/`、`/tmp/m3-t4/` | 衬线页头与说明、Tab 上的计数、工具栏（搜索在左、主操作在右）、列表行的结构（图标、名称、单行描述、状态标签、"N 个 Agent 使用"、主操作、⋯）、连接失败的红字描述、抽屉宽度（都是 480，裁定 M3-13）与底栏 |
| 06 "资产库" | 走查"资产库""资产库-缩略图""资产详情"；`/tmp/m3-t7/`、`/tmp/m3-t6/` | 页头搜索、筛选胶囊、4 列缩略图、卡片第二行（裁定 M3-8 的差异不算问题）、详情页头的按钮顺序 |
| 06 "工作空间设置" | 走查"设置-模型连接"…"设置-数据与存储"；`/tmp/m3-t8/`、`/tmp/m3-t9/`、`/tmp/m3-t10/` | 左侧导航的工作空间名与选中态、子页标题（裁定 M3-21 的 2px 差异不算问题）、模型行的等宽"{model} · {baseUrl}"与能力标签 |
| 06 "登录 / 初始化" | `/tmp/m3-t11/` 的"初始化""登录""启动中""连接失败" | 居中单卡片、衬线品牌与标题、底部"本地运行 · 数据保存在这台机器上" |
| 04 外壳 | 走查"工作空间菜单"、`/tmp/m3-t11/` 的"工作空间菜单"与个人菜单 | M0 报告遗留第 10 条的两处差异已消除 |
| 05 会话 | 走查"会话-完成""审批""资产分栏" | M3 没有改会话页，确认删掉 `style.css` 之后没有走样 |

每个差异按"差异 — 是否符合 spec / 裁定 — 处理"记下来。

- [ ] **Step 5：修复（最多 5 处）**

对照和核对中发现的问题，按影响排序，前 5 个就地修复：先写能复现它的断言（node 测试或浏览器脚本里的一条 `check`），再改代码；每处单独提交，提交信息以 `fix(<范围>): M3 验收——…` 开头，末尾照例加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`，`git commit -m … -- <精确路径>`。修完重跑 Step 1。超出 5 个的写进报告"遗留"。

**验收时一并处理或写进报告**：预检评审（`.superpowers/sdd/m3-plan-review.md`）里留到这里的 Minor。逐条看：已经在前面 Task 的修复轮里顺手改掉的，写明提交；这次在配额内修的，照上面的做法；不修的，写进报告"遗留"并写明理由。

| 编号 | 问题 | 建议修法 |
|---|---|---|
| M6 | 会话菜单里"归档"和"删除"都禁用时，同一句原因"会话正在运行，请先停止运行"显示两遍（`sessionActions.tsx` 的 `SessionActionItems`；t11 用 `.first()` 绕过了） | 原因相同的只在最后一个禁用项下面写一次 |
| M7 | 缩略图的 `rootMargin: "200px"` 不生效：root 是视口，而网格在 `overflow-y-auto` 容器里滚动 | `AssetsPage` 把滚动容器的 ref 传给 `AssetThumb` 作为 `root` |
| M8 | `ConfirmDialog` 的 `blockedReason` 段落不在 `AlertDialogDescription` 里，读屏听不到"为什么不能删" | 放进 `AlertDialogDescription`，或给段落 id 并加进 `aria-describedby` |
| M9 | 记忆在别处被删掉时，开着的编辑抽屉悄悄变成"添加记忆"，保存会新建一条 | `MemoryTab` 照抄 `ConnectionsTab` / `SkillsTab` / `ProvidersPage` 的"资源不见了就关抽屉"的 `useEffect` |
| M10 | 抽屉里连接测试成功后，「工具」页用的还是旧的 `draft.enabledTools`，服务端去掉的工具名还在，计数可能是"3 / 2 已选" | 没有未保存改动时，测试成功后用 `result.updated` 重置 `base` / `draft` |
| M11 | OAuth"已授权"说明里的"需要换账号时，在列表里重新点「授权」"做不到（令牌有效时服务端直接回 `authorized: true`） | 去掉这半句，或改成"先把认证方式改成其他方式保存，再改回 OAuth 重新授权" |
| M12 | `AuthPage` 初始化时姓名原样发送，全是空格也能建号（`accountSchema.name` 不 trim，m3-facts §6.1 已更正） | 发送前 `name.trim()`，空了就在表单内报错 |
| M14 | t2、t7 里各有一处 `check(true, …)`（真正的检查在上一行的等待里） | 换成真实判断，例如 `check(await page.evaluate(() => document.activeElement?.id) === "tool-name", …)` |
| M15 | ui-primitives 新用例标题写"旧词汇不再存在"，但没有断言 | 读 `button.tsx` / `badge.tsx` 源码，断言不再出现 `tertiary|brand|ghost-destructive|secondary-destructive` 与 `success|warning|information|muted`；或者把标题改成实际测的内容 |
| M16 | spec §10.3 写 Skill「文件」页是"文件树"，裁定 M3-13 之后是下拉 | 不改；写进报告"与 spec 不一致之处"（下拉里的路径文字保留目录层级） |

- [ ] **Step 6：写 `docs/superpowers/plans/2026-09-29-ui-redesign-m3-report.md`**

格式参照 M0、M1 报告（先读它们的目录结构），中文。必须包含以下各节，每节写结论和证据（命令输出、截图路径），不要只写"已验证"（验证了哪种情况、哪些没验，都写清楚）：

1. **概述**：M3 做了什么（Task 1–13 各一行）、起止提交（`git log --oneline <M2 最后一个提交>..HEAD`）、测试数从 M2 结束时的 N 到现在的 N。
2. **验证**：Step 1–3 的结果；11 个浏览器脚本各自覆盖了什么、截图目录；走查的步骤数。
3. **与 mockup 对照**：Step 4 的表格与每条差异的处理。
4. **spec §17 必须保留的行为**：17 条逐条写"在哪里验证的"（node 测试名、浏览器脚本的断言、走查步骤）；其中本期相关的是第 7、8、9、10、11、12、15、16、17 条。
5. **基线对照**：本计划"基线对照"表里每一条的最终落点；**不保留**的逐条列出并写依据（`Modal` 默认描述、"HTML""{KB}"标签、资产卡片的版本号、登录页营销区、旧离线文案、记忆正文全文展示、非所有者的置灰按钮、模型表单的原生校验）。
6. **裁定**：计划阶段的 M3-1 至 M3-25 原样抄录；执行期新增的 Ruling 从账本抄录，格式"裁定 — 原因 — 判断错的代价"。
7. **与 spec 不一致之处**（单列一节，供用户最终验收时查看）：M3-2（OAuth 三态，spec §10.2 要求与基线两态一致）、M3-4（审计 limit 递增到 500，spec §12.4 要求 `before` 游标分页）、M3-7（会话满 300 个时已删除的来源会话仍可点，spec §11.2 要求禁用）、M3-8（资产卡片不显示 `v{N}`，spec §11.1 与 mockup 06 有）、M3-13（Skill 抽屉 480px、文件改成下拉，spec §10.3 是文件树与正文并排）。每条原样写：做了什么、与 spec 的差异、原因、判断错的代价，配一张对应的截图；再加上执行期新出现的偏离（如果有）。
8. **已知后端问题**（不在本次范围，未修）：基线 §8 的三条；M1 报告的第 4 条（资产保存体积上限）与附录 A.5；本期实测新增的三条——OAuth 在授权一开始就写 secret（`hasSecret` 不能当"已授权"用，m3-facts §3.2）、审计 `before` 游标比较 rowid 而条目里没有 rowid（m3-facts §4.1）、资产 PUT 校验已删除的 `agentId` 返回 404（m3-facts §5.2）。
9. **遗留**：各 Task 顺延的 minor（从账本原样抄录）；Step 5 超出配额的问题和上表里没有修的项；M0 报告里本期决定不处理的三条（`DropdownMenuCheckboxItem`、`toHash` 的 default、chunk 大小警告）与维持现状的后台轮询提示（裁定 M3-22）。
10. **M0–M3 最终状态汇总**：一张表，每期一行——范围（spec §19）、提交范围、测试数（M0 结束 351、M1 结束 508，M2、M3 以各自报告为准）、关键裁定、遗留是否在后续期清零（M0 遗留第 1–11 条、M1 遗留、M2 遗留逐条写去向）；再列出整个 `feat/ui-redesign` 分支删除的旧文件与新增的目录（`src/features/*`、`src/components/*`、`src/styles/*`），以及用户统一验收时建议看的截图清单（每个页面一张）。

- [ ] **Step 7：提交报告**

```bash
FILES="docs/superpowers/plans/2026-09-29-ui-redesign-m3-report.md"
git add $FILES
git commit -m "docs: M3 其余页面与全局收尾验收报告，附 M0–M3 最终状态汇总

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

## 自查记录

按 writing-plans 的四项自查过一遍（预检修订之后重做了一次）：

1. **spec 覆盖**：§10.1（页头、四个 Tab 与总数、每个 Tab 的工具栏与搜索）→ Task 2–5；§10.2（统一列表行、`primaryConnectionAction` 抽成纯函数并测试）→ Task 2、3；§10.3（480px 抽屉与各类型的标签页、底部按钮、Skill 文件与单文件下载、居中上传弹窗与拖放）→ Task 2–5（Skill 的文件树换成下拉，裁定 M3-13）；§10.4（JSON 实时校验与 `aria-invalid`、切到无认证清掉已填 secret）→ Task 2（M3-11）；§10.5 → Task 2、3；§10.6 → Task 5；§11.1 → Task 7（M3-8）；§11.2 → Task 6（M3-5、M3-6、M3-7）；§12.1 → Task 8（M3-19）；§12.2 → Task 8（M3-18）；§12.3 → Task 9（M3-10、M3-15）；§12.4 → Task 10（M3-4）；§12.5 → Task 9、10；§13 → Task 11；§14.1 三条规则 → Global Constraints + 各 Task 的查看者 / 编辑者用例；§14.2 → 各 Task + Task 2 的 M3-17；§2 成功标准 5（同一件事只有一种写法）→ Task 3 的 `mcpStatus`；§16.1 目录结构 → 文件结构表；§16.2 旧 variant、next-themes、PT、style.css → Task 12；§16.4 单文件 ≤400 行 → Global Constraints，Task 14 复查；§17 第 7–12、15–17 条 → 各 Task（第 9 条的 OAuth secret 归属另见 Task 2 的 `savedSecretAfterSave`）；§18.2 规则 3、4 → Task 12（M3-16）；§18.3 第 7–9 步 → Task 13；§19 M3 一行 → Task 1–14。与 spec 原文不一致的五条（M3-2、M3-4、M3-7、M3-8、M3-13）由控制端裁定，Task 14 的报告单列。
2. **占位符扫描**：没有 TBD / TODO / "类似 Task N"；每个写代码的步骤都给出了完整文件或精确的改前 / 改后片段。
3. **锚点与类型一致**：
   - "只改几行"的地方（`RouteView.tsx` 的 Task 2–8、11，`ConnectionsPage.tsx` 的 Task 3–5，`SettingsPage.tsx` 的 Task 9、10，M2 的 `capabilities.ts` / `agent-capabilities.test.ts` / `UserMenu.tsx` / `WorkspaceMenu.tsx` / `useRoute.ts` / 编辑器三个分区，走查脚本）：用一个脚本在 `a14540a` 的真实代码上按 Task 顺序逐条套用，每个锚点在它那个时刻的文件里都恰好命中 1 次；`ConnectionsPage.tsx` 在 Task 5、`SettingsPage.tsx` 在 Task 10 改完后与计划给出的最终版本逐字相同。
   - 共享模块：`src/app/mcpStatus.ts` 导出 `McpAuthState`、`mcpAuthState`、`McpConnState`、`mcpConnState`、`mcpToolsText`；`connections/model.ts` 转出 `type McpAuthState`（Task 2 的 `ConnectionFields` 仍从 `./model` 取）、自己用 `mcpAuthState` 与 `mcpToolsText`；`ConnectionDrawer.tsx` 直接从 `@/app/mcpStatus` 取；M2 的 `capabilities.ts` 以 `mcpConnState as mcpState`、`McpConnState as McpState`、`mcpToolsText` 转出，`CapabilitySections.tsx` 不用改。
   - 其余类型（`ConnKind`、`ConnectionAction`、`Pill` / `PillIcon` / `RowMenuItem`、`DrawerTab`、`ResourceVersion`、`ConnectionDraft`、`RowA11y`、`MemoryScopeFilter`、`AssetSource`、`ProviderDraft`、`ApiKeyRecord`、`AuditEntry`）在定义它们的 Task 与使用它们的后续 Task 里名字、字段一致。每个 Task 结束时的中间状态都跑过 `tsc --noEmit` 与全部 node 测试。
4. **Review Focus**：五条各有落在所属 Task 的测试（node 用例 + 浏览器断言），见 Review Focus 一节；预检 C1 补进了第 1 条。

---
