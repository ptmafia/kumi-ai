# UI 重构 M2：构建者主路径（Agent 列表、Agent 编辑器）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用新设计重写构建者的主路径：`#/agents` Agent 列表；`#/agents/:id`、`#/agents/new` Agent 编辑器（左栏配置、右栏调试对话、未保存更改与离开保护、前端校验、历史版本与回滚、查看者只读、复制与删除）。完成后删除旧的 `Dashboard.tsx`、`AgentEditor.tsx` 和只属于它们的样式。

**Architecture:**
- **纯函数层**（全部按 TDD）：`src/features/agents/` 下的 `model.ts`（表单模型、补齐默认值、脏检查、校验、去掉已删除的引用）、`merge.ts`（与别处保存的新版本做三方合并）、`listModel.ts`、`capabilities.ts`、`runtime.ts`、`sections.ts`、`versions.ts`、`debug.ts`，以及 `src/app/leaveGuard.ts`。
- **状态层**：`useAgentForm` 管 draft / base / 合并 / 保存前复查最新版本 / 保存；离开拦截接进 `useRoute` 的 hashchange 与 `go()`，切换工作空间、退出登录在调用处包一层。
- **视图层**：列表页；编辑器页（页头、分区锚点、七个分区、未保存浮条、历史抽屉、调试栏）。调试栏直接组合 M1 终审修复轮抽出的会话部件——`useConversation`（编排）、`<Transcript variant="panel">`（内容区）、`Composer`（`sendLabel`）、`ArtifactSplit`——不改 `ConversationPage`，也不另写一套会话逻辑。
- **不改后端**。spec 里需要后端配合才能严格做到的要求，一律用纯前端方案，代价写在"裁定"一节。

**Tech Stack:** React 19 · Tailwind 4 · radix-ui · sonner · lucide-react · node:test + tsx · playwright-core + 系统 Chrome（只用于实跑与走查）

**Spec:** `docs/superpowers/specs/2026-09-28-ui-redesign-design.md`，重点是 §4、§8、§9、§14、§15.3、§16、§17、§19。配套资料：
- 功能基线：`docs/superpowers/specs/2026-09-28-ui-redesign-baseline.md` §0、§2、§3（本计划的"基线对照"一节逐条列出去向）；
- mockup：`docs/superpowers/specs/2026-09-28-ui-redesign-mockups/06-other-screens.html` 的"Agent 列表"与"选项 B"，`04-shell.html`、`05-conversation.html`；
- M0 报告：`docs/superpowers/plans/2026-09-28-ui-redesign-m0-report.md` 附录 A–C；M1 报告：`docs/superpowers/plans/2026-09-29-ui-redesign-m1-report.md`（"给 M2 作者的注意事项"必读）；
- **技术事实**：`.superpowers/sdd/m2-facts.md`（接口的实测响应、错误文案、版本语义、运行快照、测试环境限制、旧页面逐行盘点）。计划里出现的每个接口、字段、组件 props 都以它为准。

**起点**：M1 全部完成，HEAD `10dc370`（M1 验收报告与终审修复轮都已提交；旧会话页已删除，走查与审计脚本已由 M1 Task 12 重写；会话编排已抽成 `useConversation` / `Transcript` / `runEvents`，Composer 已有 `sendLabel`，`index.html` 带 CSP meta `frame-src 'none'; img-src 'self' data: blob:`）。开始 Task 1 之前先读 M1 报告，尤其是附录 A.4（`useConversation`、`Transcript` 的接口）。M1 终审的复审之后又有一次小修（`42ff701`：`flows.ts` 的 `retryInputFor`、`model.ts` 的 interrupted 提示、`Messages.tsx` 的外链判断），接口没有变化；之后可能还会小改 `src/features/conversation/*` 的内部实现：如果届时的实现与本计划引用的 M1 接口（`useConversation`、`Transcript`、`Composer`、`composerMode`、`outbox`、`useToolLabeler`、`useStickToBottom`、`useApprovalInView`、`ArtifactSplit`、`SaveArtifactDialog`、`HomePage` 的 `?agent=` 参数）有出入，以代码为准，并把差异记进 SDD 账本；Task 8 另有一段"与 HEAD 不符时的处理办法"。

## 修订记录

- 2026-09-29：根据执行前的预检评审（`.superpowers/sdd/m2-plan-review.md`）与控制端裁定（`.superpowers/sdd/m2-plan-rulings.md`）修订了 Task 1–10 的代码、测试、浏览器脚本和裁定列表（C1、I1–I4、M1–M13，以及用 `savedDuringRun` 取代配置指纹），详见 M2 报告。
- 2026-09-29：M1 终审修复轮提交后（HEAD `10dc370`），按新的会话部件重写了 Task 8：调试栏直接组合 `useConversation`、`<Transcript variant="panel">`、`Composer`（`sendLabel`）与 `ArtifactSplit`，不再修改 `ConversationPage`；懒创建沿用 outbox；"以后自动允许"靠 `useConversation` 自动允许后的 `refresh()` 回到编辑器、由三方合并并入（新增裁定 M2-24、M2-25）。同时按 HEAD 核对了其他 Task 对 `src/features/conversation/*` 的引用，并把 Task 2、3 的权限判断改用 `@/app/permissions` 的 `canEdit`（与 M1 终审 M8 一致）。

---

## Global Constraints

照抄 M1 仍然适用的条目：

- **色值**：只能出现在 `src/styles/tokens.css`。新代码只能用 token 类，由 design-lint 规则 6 检查：
  - 禁止 Tailwind 自带的调色板、自带字号（如 `text-sm`）、自带阴影、任意值写法（`rounded-[…]`、`text-[Npx]`）；
  - 圆角只能用 `rounded-xs`（4）、`rounded-sm`（8）、`rounded-md`（9）、`rounded-lg`（14）、`rounded-xl`（18）、`rounded-full`；
  - 字号只能用 `text-micro`、`text-caption`、`text-ui`、`text-body`、`text-heading`、`text-title-sm`、`text-title`、`text-display`。
  - 注释和字符串里也不要出现 `#add`、`#fed`、`#cafe` 这类"像十六进制"的写法（规则 1 的正则会误判，m2-facts §8.6）。
- **命名陷阱**：强调色的类名是 `accent-ink`，`bg-accent` / `text-accent` 是旧别名，指向米色；控件边框用 `border-border-strong`，卡片和分隔线用 `border-border-soft` / `border-divider`。
- **强调色只用于五处**：品牌标记、发送按钮（Button 的 `accent` variant）、焦点环、链接（Button 的 `link` variant，例如"管理 ↗"）、当前导航的细条。
  - 主按钮一律是墨色（Button 默认的 `primary`），包括编辑器页头的「保存」；
  - 选中态用 `bg-selected` 加文字加重（分区锚点、筛选条）；
  - 不要用 `StatusPill` 的 `info` 色调：它的文字色与强调色是同一个值。
- **状态三重编码**：用 `StatusPill`（图标 + 文字 + 底色）。
- **阴影只给两处**：composer（`shadow-composer`）和浮层（`shadow-pop`）。未保存浮条算浮层（裁定 M2-16）。
- **字体**：衬线只用于内容性大标题（列表页标题"Agent"、卡片上的 Agent 名称、编辑器页头的 Agent 名称、抽屉和弹窗标题）；分区标题用无衬线；等宽只用于 spec §4.2 列出的工具名、耗时、ID（含版本号 `v{n}`）、URL、JSON，外加 spec §9.2 点名的系统提示词输入框。字数计数、"已选 / 上限"这类数字用无衬线加 `tabular-nums`。
- **字段名只有一个来源**：表单上的标签、冲突确认框、版本差异里的字段名都取自 `FIELD_LABEL`（`src/features/agents/model.ts`）；单位（"秒"）和"可选"写在说明文字里，不写进字段名。
- **资产沙箱**（安全边界，不能改）：调试栏里的资产只能经由 M1 的 `ArtifactSplit` / `AssetFrame` 渲染，`sandbox="allow-scripts"`，永远不加 `allow-same-origin`；`detectArtifact` 只对已落库的消息执行。
- **必须保留的行为**（调试栏复用会话页，这些照旧成立）：输入法组字中按 Enter 不发送；插话最长 4000 字、发送最长 30000 字；SSE 重试最多 4 次、间隔 800ms；审批理由最长 500 字，"以后自动允许"先调 auto-approve 再调 decision；`artifact_created` 触发 `refresh()`，`memory_saved` 弹 toast。
- **不新增运行时依赖**。**文案保持中文**。不做深色模式，不做移动端适配。
- **提交**：一律 `git add <精确路径>` + `git commit -m "<msg>" -- <精确路径…>`，提交信息末尾加 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。不要 `git add -A`、不要 `git stash`。
- **验证**：每个 Task 完成后执行 `npm run check && npm test && npm run build`，全部通过。

M2 特有的：

- **不改后端**：M2 不修改 `server/**`、`shared/**`。
- **老数据兜底**（基线 §0，spec §17 第 1 条）：`artifactEnabled` 用 `!== false` 读取；`autoApprove || []`、`subAgentIds || []`、`reasoningLevel || "off"`、`approvalTimeoutSeconds ?? 300`、`starters ?? []`。全部集中在 `normalizeAgent` 里，其他代码不要各写一份。
- **Agent 编辑器的行为**（spec §17 第 13、14 条）：子 Agent 最多 5 个；免审批白名单只能删、不能加；`memoryWrite` 依赖 `memoryEnabled`；切回演示模型后模型名覆盖仍会保存；删除确认文案写明级联删除会话和专属记忆（"它的专属记忆和全部会话也会被删除。此操作无法撤销。"）；运行中删除返回 409 时提示服务端文案。
- **文案沿用基线**：保存成功"Agent 已保存"；保存失败"保存 Agent 失败：{msg}，请检查填写内容后重试"；名称为空"请输入 Agent 名称"；找不到"Agent 不存在 / 它可能已被移除。"；删除确认标题 `删除 Agent『{名}』？`、`errorPrefix` "删除 Agent 失败："。
- **权限**（spec §14.1）：editor 及以上可以新建、编辑、复制、删除 Agent；viewer 只读。三条规则：没有权限就隐藏写入口并在页顶说明；有权限但条件不满足就 `disabled` 并用**可见文字**说明原因（禁用按钮的 `title` 悬停不出来，m2-facts §8.1）；查看表单用 `readOnlyGuard`，不置灰。
- **node 测试的限制**（m2-facts §8.1）：纯函数模块和要做 `renderToStaticMarkup` 渲染测试的组件，不能直接或间接 import `@/api`（顶层读 `localStorage`，node 下直接报错），也不能用 Radix `Tooltip`（需要 Provider）。只用于类型的导入写 `import type`。
- **按钮定位**：浏览器脚本里按钮名一律加 `exact: true`（Playwright 默认按子串匹配，"保存"会同时匹配"保存并发送""保存并重试"）。同名按钮不靠 `.first()` / `.last()` 区分，而是先限定所在区域再 `getByRole`：
  - 编辑器有两个「保存」：页头的用 harness 的 `headerSave()`（`header[aria-label="编辑器页头"]` 里的按钮），浮条上的用 `barButton("保存")`（`getByRole("status", { name: "未保存的更改" })` 里的按钮）；
  - 能力分区有三个「管理 ↗」：用分组容器限定，例如 `page.locator("#agent-field-skillIds").getByRole("button", { name: "管理", exact: true })`；
  - 列表页有两个「清空搜索」（搜索框里的 ✕ 和空状态里的按钮）：用 `page.locator('[data-slot="empty"]')` 限定；
  - 列表卡片上的「编辑」：用 `page.getByRole("article").filter({ hasText: "<Agent 名>" })` 限定。
- **单文件不超过 400 行**（spec §16.4）。

### 浏览器实跑约定

每个 Task 都有一步"浏览器实跑"。做法统一如下：

1. 在 worktree 根目录执行 `npm run build`（生产构建，`dist/server.js`）。
2. 第一次用之前，把下面的共用脚本存为 `/tmp/m2-browser/harness.mjs`（`/tmp` 下的文件不入库）。它会在临时数据目录上启动服务（端口由各 Task 指定，**不用 3008**）、用系统 Chrome 打开页面、初始化账户（走查员 / walk@example.com / walkthrough-pass-1），跑完关掉浏览器和服务、删掉临时目录；截图放在 `/tmp/m2-<name>/`；任一断言失败或页面报错都以非 0 退出。
3. 各 Task 的脚本存为 `/tmp/m2-browser/tN.mjs`，在 worktree 根目录用 `node /tmp/m2-browser/tN.mjs` 运行。Expected：最后一行是"全部通过"，退出码 0。截图路径写进 Task 报告。

```js
// /tmp/m2-browser/harness.mjs —— M2 各 Task 浏览器实跑共用。必须在 worktree 根目录运行（用到 dist/ 与 node_modules/）。
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(join(process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export async function withApp(name, port, fn) {
  if (!existsSync("dist/server.js")) throw new Error("先在 worktree 根目录运行 npm run build");
  const dataDir = mkdtempSync(join(tmpdir(), `pi-m2-${name}-`));
  const out = `/tmp/m2-${name}`;
  mkdirSync(out, { recursive: true });
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["dist/server.js", "--production"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  server.stdout.on("data", (d) => (logs += d));
  server.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 100 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));
  let browser;
  const errors = [];
  let n = 0;
  try {
    if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    /** 页面脚本报错计入失败；脚本自己故意触发的 400/404/409 不算 */
    const watch = (p) => {
      p.on("pageerror", (e) => errors.push(String(e)));
      p.on("console", (m) => m.type() === "error" && !/status of (400|404|409)/.test(m.text()) && errors.push(m.text()));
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
          return { status: r.status, body: await r.json() };
        },
        { method, path, body },
      );
    const signIn = async (email, password) => {
      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').fill(password);
      await page.locator('button[type="submit"]').click();
      await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    };
    /** 建一个查看者成员，退出当前账户，再用查看者登录 */
    const becomeViewer = async () => {
      const r = await api("POST", "/members", { name: "只读者", email: "viewer@example.com", password: "viewer-pass-123", role: "viewer" });
      if (r.status >= 400) throw new Error("创建查看者失败：" + JSON.stringify(r.body));
      await api("POST", "/auth/logout", {});
      await page.goto(base + "/");
      await page.reload();
      await signIn("viewer@example.com", "viewer-pass-123");
    };
    const seedAgent = async () => (await api("GET", "/bootstrap")).body.resources.find((r) => r.kind === "agent");
    /** 编辑器页头的「保存」（Task 6 起浮条上还有一个同名按钮，不能只按名字找） */
    const headerSave = (p = page) => p.locator('header[aria-label="编辑器页头"]').getByRole("button", { name: "保存", exact: true });
    /** 未保存浮条上的按钮：放弃 / 保存 / 保存并重试 */
    const barButton = (name, p = page) => p.getByRole("status", { name: "未保存的更改" }).getByRole("button", { name, exact: true });
    await page.goto(base + "/");
    await page.locator("input").first().waitFor();
    await page.locator("input").first().fill("走查员");
    await signIn("walk@example.com", "walkthrough-pass-1");
    await fn({ page, context, base, api, shot, check, errors, watch, signIn, becomeViewer, seedAgent, headerSave, barButton });
  } catch (e) {
    errors.push("脚本中断：" + (e?.stack || e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 500));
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

---

## 裁定（计划阶段）

执行中如果推翻其中任何一条，写进 SDD 账本，并在 M2 报告里说明。

- **M2-1**：编辑器没有"保存并运行"，也没有"开始对话"按钮；试运行在右栏调试对话里完成。— spec §9.1 的页头清单里没有这两个按钮，§9.3 用调试栏取代它们；M1-2 里"编辑器的保存并运行改为回首页"这半句以 spec 为准作废，列表卡片的"开始对话"仍按 M1-2 带着 Agent 回首页。— 判断错的代价：想在正式会话里跑的构建者要多点一次（调试完点"在会话中打开"，或回列表点"开始对话"）。
- **M2-2**：并发保护纯前端实现：保存前 `GET /resources/:id` 比对 `updatedAt`，变了就做三方合并（本地没改的字段取最新值；id 列表按集合合并，两边各自的增删都保留），两边都改了同一个普通字段时弹确认"覆盖别处的修改？"；bootstrap 刷新带来新版本时也按同样的规则合并，并提示"已载入别处保存的新版本"（只动了免审批白名单的合并不提示）。发现新版本时，校验与剔除失效引用改用当场拉取的 `GET /resources`，不用本页旧的 bootstrap。— 后端整份覆盖、没有条件写（基线 §3 ⚠），M2 不改后端；调试栏里勾"以后自动允许"就会在编辑器不知情时改掉服务端的 Agent（m2-facts §6）；别处新建并绑定的资源不在本页的旧资源表里，用旧表剔除会把它们静默删掉。— 判断错的代价：复查与写入之间仍有几十毫秒的竞争窗口；每次保存多一个请求，发现新版本时再多一个（含资产正文，可能较大）。
- **M2-3**：保存时自动去掉已删除的 Skill / 工具 / MCP / 子 Agent 引用，并在对应分区用文字提示。判断"已删除"用的资源表与合并用的 Agent 版本来自同一时刻（见 M2-2）。— 服务端删除 Agent 不检查子 Agent 引用，之后父 Agent 保存会 404（基线 §8.1，已实测）。— 判断错的代价：没注意到提示的用户，会发现某个（本来就已失效的）引用在保存后消失了。
- **M2-4**：回滚目标版本引用了已删除的资源时，不发回滚请求，改为写明缺了什么，并提供"载入到编辑器"（去掉失效引用后放进表单，由用户检查后保存）。— 服务端回滚会重新校验引用，必然 404，文案还看不出是哪个引用（m2-facts §2.3）。— 判断错的代价：多一个入口；"载入"之后的保存是一次普通保存。
- **M2-5**：版本行的时间写"存档于 {时间}"。— 服务端版本的 `createdAt` 是这份配置被下一次保存替换的时间，不是它当初保存的时间（m2-facts §2.1）。— 判断错的代价：和"版本 = 保存时刻"的直觉略有出入，抽屉顶部用一句话解释。
- **M2-6**：没有改动时「保存」禁用（新建除外）。— 每次保存都占一个版本名额，最多 20 个（spec §9.6）。— 判断错的代价：没法"原样再存一次"。
- **M2-7**：前端校验把"只有空白的提示词"也当作空，比服务端严。— spec §9.5"提示词为空时不能保存"；服务端的 `min(1)` 不去空白（m2-facts §1.3）。— 判断错的代价：没有实际用途的纯空白提示词存不进去。
- **M2-8**：`isDirty` 把 id 列表（Skills、工具、MCP、子 Agent、白名单）按集合比较，取消再勾选同一项不算改动。— 否则浮条会在用户"什么都没改"时出现。— 判断错的代价：只调整顺序不算改动（顺序只影响演示模型挑第一个技能）。
- **M2-9**：`readOnlyGuard` 放行 Tab / Shift+Tab / Escape。— 旧实现拦截全部按键（AgentEditor.tsx:106-119），键盘用户会被困在控件上。— 判断错的代价：没有。
- **M2-10**：调试运行进行中（包括停在审批上）时允许保存；本次运行继续用发起时的配置跑完（m2-facts §5）。这时浮条只给「保存」，不给「保存并重试」；保存后调试栏头显示"配置已更新，下一条消息起生效"。实现上 DebugPanel 只记一个布尔 `savedDuringRun`：编辑器在调试运行中保存成功时置真，下一次发送或「重新开始」时清零（不做配置指纹）。— spec §9.4 没写运行中的情况；"保存并重试"会另起一个会话，旧运行还在后台跑。— 判断错的代价：用户要等这次运行结束后自己重发；运行中只改了名称、状态这类不影响运行的字段并保存，也会显示这句提示。
- **M2-11**：「保存并重试」= 保存 → 新建一个调试会话 → 重发上一条调试输入；旧调试会话保留。— 在旧会话里重发，模型会看到上一次的回答，测不出新配置的效果。— 判断错的代价：会话列表里多一条调试会话。
- **M2-12**：新建 Agent 时在调试栏发送 = 先 POST 保存 → 用 `location.replace` 换成 `#/agents/<id>`（不留历史）→ 新挂载的编辑器接过这条输入，建调试会话并发送。— 编辑器以 agentId 为 key 重新挂载，原来那个实例会被卸载。— 判断错的代价：右栏会重新挂载一次，一闪。
- **M2-13**：列表卡片上 viewer 看不到"开始对话"，看到"查看配置"。— 新建会话是写操作（spec §14.1 规则 1）。— 判断错的代价：viewer 少一个入口（首页对 viewer 本来就是禁用的）。
- **M2-14**：卡片元信息只列出非零的计数（"演示模型 · 1 技能 · 2 工具 · 记忆"）。— spec §8 写的是"{模型} · N 技能 · N 工具 · N MCP · 记忆"；mockup 06 两种写法都有（第二张卡"演示模型 · 0 技能 · 1 工具"列出了 0，第三张卡"Claude Sonnet · 2 MCP"省略了 0），取省略零的一种，一行放得下。— 判断错的代价：没有 MCP 的 Agent 不显示"0 MCP"。
- **M2-15**：删除确认在这个 Agent 被别的 Agent 当作子 Agent 时，追加一句"它还是「X」的子 Agent，删除后那边保存时会自动去掉这个绑定"。— 基线 §3 的文案原样保留，只是追加；服务端不检查这类引用（spec §21）。— 判断错的代价：没有。
- **M2-16**：未保存浮条用 `shadow-pop`。— 它浮在内容之上，属于 spec §4.3 允许的"浮层"。— 判断错的代价：去掉一个类。
- **M2-17**：浮条上的「放弃」先确认"放弃未保存的更改？"。— 误点会丢掉全部修改。— 判断错的代价：多点一次。
- **M2-18**：调试运行期间「重新开始」禁用，并在按钮旁写明原因。— 否则会留下一个还在后台跑的调试会话（spec §14.1 规则 2）。— 判断错的代价：要先停止。
- **M2-19**：调试运行期间 bootstrap 仍按 spec §5.4 每 5 秒轮询（调试会话不是 App 眼中的"当前会话"，m2-facts §8.3）。— 不为此改 `useBootstrap` 的语义。— 判断错的代价：调试运行期间多一些 bootstrap 请求。
- **M2-20**：列表卡片的"近 7 天 N 次运行"在 bootstrap 的 runs 满 100 条时加 `title`"按最近 100 次运行统计，可能少算"；0 次时写"近 7 天未运行"。— spec §8"文案里不承诺精确"；mockup 06 写的是"尚未运行"，但这个数只看近 7 天、且只来自最近 100 条运行，更早运行过的 Agent 也会是 0，写"尚未运行"不准确。— 判断错的代价：与 mockup 文案不同。
- **M2-21**：「重新开始」= 清空调试区，下次发送时才新建调试会话（与 §9.3 的懒创建一致），旧会话不删除。— spec §9.3 字面是"「重新开始」：新建一个调试会话，不删除旧的"；立刻新建会在用户不再发送时留下空会话。— 判断错的代价：与 spec 字面不同；点了重新开始却不发送，就不会留下空会话。
- **M2-22**：「复制」出来的 Agent 清空免审批白名单。新 Agent 的白名单只能从会话的审批卡上添加（spec §9.2、§17 第 13 条）。— 复制出来的 Agent 往往会改提示词和用途，继承"这些工具不再询问、直接执行"是一个审批上的口子。— 判断错的代价：复制出来的 Agent 第一次调用这些工具时会再问一次。
- **M2-23**：有未保存的更改时，编辑器 ⋯ 菜单里的「复制」显示为"复制已保存的配置"。— 复制走的是服务端已保存的那一份，不含正在编辑的内容。— 判断错的代价：菜单文字变长。
- **M2-24**：调试栏里点资产卡片，`ArtifactSplit` 以浮层盖住调试栏的对话区（栏头仍可见），关掉回到对话；不用会话页的 56% 分栏，也不直接开新窗口（浮层里有「新窗口」按钮）。— 调试栏本身约占 48%，放不下再分一栏；直接开新窗口会把构建者带离编辑器。— 判断错的代价：看资产时看不到对话，要先关掉浮层。
- **M2-25**：不给 `useConversation` 加 `onAutoApproved` 之类的回调。"以后自动允许"成功后 `useConversation` 已经调一次 `refresh()`（`flows.ts` 的 `decideApproval`，M1 终审 M3）；编辑器的 `useAgentForm` 发现 `original.updatedAt` 变了就做三方合并，`autoApprove` 按集合并入，不算冲突，也不提示（Task 1 的两条 `rebaseDraft` 用例、Task 3 的 `worthAnnouncing`）。— 少一条跨层回调，也不用改 M1 的部件。— 判断错的代价：这次 `refresh()` 失败时（它吞掉错误），编辑器要等下一次 bootstrap 刷新才显示新白名单（调试运行期间每 5 秒轮询一次，见 M2-19；运行结束时 `useConversation` 也会刷新）；这期间保存不会冲掉白名单，因为保存前复查会 GET 最新版本再合并一次。

---

## Review Focus

spec 隐含、但单靠各 Task 的主测试覆盖不到，又最可能伤到用户的五种情况：

1. **有未保存更改时切换工作空间、点侧栏链接、按浏览器后退或刷新页面**：必须先问"放弃未保存的更改？"；取消就留在原地、草稿不丢；确认才离开。
   - → Task 6：`tests/agent-unsaved.test.ts` 的 leaveGuard 用例与接入点检查；浏览器实跑覆盖侧栏、后退、刷新（beforeunload）、切换工作空间。
2. **两个标签页同时编辑同一个 Agent（或在右栏调试时勾了"以后自动允许"）**：后保存的一方不能悄悄冲掉先保存的修改；没冲突的字段自动合并，同一字段两边都改了要确认；别处新绑定的资源不能在合并后被当成"已删除"剔掉。
   - → Task 1：`rebaseDraft` 的用例（含白名单被别处追加、本地恢复询问与别处自动允许同时发生）；Task 3：保存前复查，浏览器实跑开两个标签页，并断言别处新绑定的工具保存后仍在；Task 8：浏览器实跑在调试栏勾"以后自动允许"时编辑器里有没保存的描述，断言白名单并入、描述保留、不提示也不弹"覆盖别处的修改？"，保存后两者都在（裁定 M2-25）。
3. **回滚到的版本引用了已被删除的 Skill、工具或子 Agent**：不发一个必然 404、提示看不懂的请求；写明缺了什么，并能把其余配置载入编辑器。
   - → Task 7：`missingReferences` / `draftFromVersion` 用例；浏览器实跑删掉工具后打开历史。
4. **查看者打开编辑器**：控件外观正常、能用 Tab 在控件之间移动，但鼠标和键盘都改不了值；看不到保存、⋯、回滚和调试区。
   - → Task 3：`readOnlyGuard`、`EditorHeader`、`BasicSection` 的渲染用例，浏览器实跑用空格键和 Tab；Task 7：查看者看不到回滚；Task 8：查看者看不到调试区。
5. **调试运行进行中（甚至停在审批上）时保存**：保存成功，运行继续用旧配置跑完；界面标明这一点，不给出会打断运行的"保存并重试"。
   - → Task 8：`unsavedBarState`、`DebugHeader` 用例；浏览器实跑让演示运行停在审批上再保存，并断言这次运行的 `snapshot` 里还是旧描述、栏头提示一直留到下一次运行。

---

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `src/features/agents/model.ts` | `AgentDraft`、`FIELD_LABEL`、`normalizeAgent`、`draftFromResource`、`isDirty`、`validateAgent`、`toSavePayload`、`danglingRefs` | 新建（Task 1） |
| `src/features/agents/merge.ts` | `rebaseDraft`：与别处保存的新版本三方合并（id 列表按集合合并） | 新建（Task 1） |
| `src/features/agents/listModel.ts` | 列表筛选、计数、元信息行、子 Agent 引用、近 7 天运行、复制请求体、删除文案（不叫 `list.ts`：与目录 `list/` 同名容易看错） | 新建（Task 2） |
| `src/features/agents/agentActions.tsx` | 复制与删除（列表和编辑器共用），含删除确认框 | 新建（Task 2） |
| `src/features/agents/list/AgentCard.tsx`, `AgentListPage.tsx` | 列表页 | 新建（Task 2） |
| `src/features/agents/sections.ts` | 分区锚点、字段 DOM id、滚动跟随 | 新建（Task 3） |
| `src/features/agents/editor/readOnly.ts` | `readOnlyGuard` | 新建（Task 3） |
| `src/features/agents/editor/FormField.tsx` | 表单行（标签关联、错误、计数）与分区容器 | 新建（Task 3） |
| `src/features/agents/editor/useAgentForm.ts` | 表单状态、合并、保存前复查、保存 | 新建（Task 3） |
| `src/features/agents/editor/EditorDialogs.tsx` | "覆盖别处的修改？"确认 | 新建（Task 3） |
| `src/features/agents/editor/EditorHeader.tsx`, `SectionNav.tsx`, `BasicSections.tsx`, `AgentEditorPage.tsx` | 编辑器页头、锚点、基本信息与指令、页面 | 新建（Task 3），之后各 Task 修改 `AgentEditorPage.tsx` |
| `src/features/agents/capabilities.ts`, `editor/CapabilitySections.tsx` | 能力、子 Agent、审批分区 | 新建（Task 4） |
| `src/features/agents/runtime.ts`, `editor/RuntimeSections.tsx` | 记忆与资产、模型与运行分区 | 新建（Task 5） |
| `src/app/leaveGuard.ts`, `src/features/agents/editor/UnsavedBar.tsx` | 离开拦截、未保存浮条 | 新建（Task 6） |
| `src/app/useRoute.ts`, `src/app/WorkspaceMenu.tsx`, `src/app/UserMenu.tsx` | 接入离开拦截；新增 `replaceRoute` | 修改（Task 3、6） |
| `src/features/agents/versions.ts`, `editor/HistoryDrawer.tsx` | 版本差异、失效引用、历史抽屉 | 新建（Task 7） |
| `src/features/agents/debug.ts` | 调试会话命名、调试状态、浮条状态、新建时的输入交接 | 新建（Task 8） |
| `src/features/agents/editor/DebugHeader.tsx` | 调试栏头（不依赖 `@/api`，可渲染测试） | 新建（Task 8） |
| `src/features/agents/editor/DebugConversation.tsx` | 一个调试会话的窄栏：组合 `useConversation` + `Transcript variant="panel"` + `Composer` + `ArtifactSplit` 浮层 | 新建（Task 8） |
| `src/features/agents/editor/DebugPanel.tsx` | 调试栏：懒创建会话、空状态、重新开始、保存并重试 | 新建（Task 8） |
| `src/features/conversation/*` | 只使用，不修改（Task 8 不需要给 `useConversation` / `Transcript` 加参数，理由见裁定 M2-25） | — |
| `src/app/RouteView.tsx`, `src/app/App.tsx` | `agents` / `agent` 路由换新页面；去掉 `start` | 修改（Task 2、3、9） |
| `src/components/Dashboard.tsx`, `src/components/AgentEditor.tsx`, `src/style.css` 的相关规则 | 旧页面 | 删除（Task 9） |
| `scripts/ui-walkthrough.mjs`, `scripts/ui-audit-legacy.mjs` | 走查加 Agent 列表与编辑器；审计去掉旧编辑器场景 | 修改（Task 9） |
| `docs/superpowers/plans/2026-09-29-ui-redesign-m2-report.md` | M2 验收报告 | 新建（Task 10） |

测试文件：`tests/agent-model.test.ts`（Task 1）、`tests/agent-list.test.ts`（Task 2）、`tests/agent-editor.test.ts`（Task 3）、`tests/agent-capabilities.test.ts`（Task 4）、`tests/agent-runtime.test.ts`（Task 5）、`tests/agent-unsaved.test.ts`（Task 6）、`tests/agent-versions.test.ts`（Task 7）、`tests/agent-debug.test.ts`（Task 8）。

---

## 基线对照

基线里与 Agent 列表、编辑器相关的每一条，在哪个 Task 落地；不保留的写明依据。

| 基线条目 | 去向 |
|---|---|
| §0 editor 也能删 Agent；viewer 只读；AgentEditor 对 viewer 用 readOnlyGuard | Task 2（列表 ⋯）、Task 3（编辑器 ⋯、readOnlyGuard 迁移并修 Tab） |
| §0 老数据兜底 5 项 | Task 1 `normalizeAgent` |
| §0 写操作后 `refresh()` | Task 2、3、6、7、8 各写操作 |
| §0 `Confirm`：处理中禁用取消、失败保持打开、成功关闭 | 全部改用 `ConfirmDialog`（行为相同，另加成功提示） |
| §0 `time()` 格式"月/日 时:分" | 用 M1 的 `formatTime`（同一格式） |
| §2 搜索按名称 + 描述；无结果时的文案 | Task 2（另加「清空搜索」） |
| §2 卡片：颜色头像、就绪/草稿状态、描述兜底文案 | Task 2（状态文字按 mockup 写"就绪"） |
| §2 "N 个技能 · N 个连接 · 记忆" | Task 2 改为 spec §8 的元信息行（工具与 MCP 分开计数，裁定 M2-14） |
| §2 模型标签取值规则 | Task 2 复用 M1 的 `agentModelLabel`（demo 写"演示模型"，去掉"· 无 API 消耗"后缀，spec §8 与 mockup 06 的写法） |
| §2 "运行"按钮 | Task 2 改为"开始对话"跳 `#/?agent=:id`，不建会话（spec §8、M1-2）；原来的"启动会话失败"提示随之不再需要 |
| §2 ⚠ 无 Agent 时 viewer 一片空白 | Task 2 空状态（spec §8）；有 Agent 时页顶也给查看者一条说明（spec §14.1 规则 1） |
| §2 4 张统计卡、快速开始卡、最近会话面板、虚线创建卡 | **不保留**：spec §8"去掉的内容" |
| §3 路由 `#agent/<id\|new>`、按 key 重新挂载 | Task 3（RouteView 以 agentId 为 key；旧链接由 M0 的 `fromLegacy` 映射） |
| §3 找不到 Agent 时的空状态 | Task 3 |
| §3 ⚠ 没有 dirty 标记与离开确认 | Task 6 |
| §3 ⚠ 数字框清空变 0、`min/max` 不生效 | Task 1（数字存文本、校验）+ Task 5（失焦校验） |
| §3 前端只查名称；服务端要求 prompt ≥1、引用必须存在 | Task 1 `validateAgent`（与 agentSchema 一致）+ `toSavePayload` 去掉失效引用 |
| §3 新建 POST、已有 PUT，请求体 `{kind, name, data}` | Task 3 |
| §3 更新时服务端自动存版本 | Task 7 历史抽屉 |
| §3 ⚠ 整份覆盖、没有并发控制 | Task 1 `rebaseDraft` + Task 3 保存前复查（裁定 M2-2） |
| §3 成功提示、新建后跳到新 id、失败提示文案 | Task 3（跳转改为替换历史，裁定 M2-12） |
| §3 "保存并运行" | **不保留**：spec §9.1 / §9.3 用调试栏取代（裁定 M2-1） |
| §3 删除确认文案、409 提示、级联删除 | Task 2 `agentActions`（Task 3 的 ⋯ 复用） |
| §3 字段表：名称 1–80、状态、描述 ≤600、系统提示词 1–40000、标识颜色 | Task 3 |
| §3 Skills：最多 30、`v{version}`、描述、"{N} 个文件 · 按需加载"、管理入口 | Task 4 |
| §3 工具：最多 30、列出已停用的工具、类型标签、"调用前确认" | Task 4 |
| §3 MCP：最多 10、"已启用 N 个远程工具"、管理入口 | Task 4（改为 spec §9.2 的"N/M 个工具已选"并加连接状态） |
| §3 子 Agent：排除自己、最多 5、满了禁用、提示文案 | Task 4 |
| §3 审批白名单：存工具名、只能恢复询问 | Task 4（显示可读名称 + 原始名）；Task 2 复制时清空白名单（裁定 M2-22） |
| §3 记忆三开关、`memoryWrite` 依赖、`artifactEnabled !== false` | Task 5 |
| §3 模型连接、模型名覆盖（仅非 demo 显示、切回 demo 仍保存） | Task 1（payload 保留）+ Task 5 |
| §3 5 个数字字段的范围、步长、默认值 | Task 1 + Task 5 |
| §3 推理档位 ⚠ 不支持时没有提示 | Task 5 提示"此模型连接不支持推理，档位不会生效" |
| §3 右栏概览卡（本地计数、近 7 天运行）、"让提示词聚焦职责"提示卡 | **不保留**：布局 B 的右栏是调试对话（spec §9、mockup 06 A 方案说明"删掉右侧概览卡，因为它和表单内容重复"）；计数移到分区锚点，近 7 天运行移到列表卡片，提示卡的文字并入"指令"分区说明 |
| §3 viewer 说明"你是查看者……需要编辑请联系工作空间所有者。" | Task 3 页顶横条 |
| §3 ⚠ 版本历史和回滚没有入口 | Task 7 |
| §8 删除 Agent 不检查子 Agent 引用；版本接口不检查角色 | 后端不修（spec §21）；前端：Task 1 去掉失效引用、Task 2 删除确认追加说明、Task 7 查看者可看历史 |

---

### Task 1：Agent 配置模型（表单模型、脏检查、校验、失效引用、三方合并）

**Files:**
- Create: `src/features/agents/model.ts`, `src/features/agents/merge.ts`
- Test: `tests/agent-model.test.ts`

**Interfaces:**
- Consumes：`AgentConfig`、`Resource`、`defaultAgent`（`shared/types.ts`）。
- Produces（后面所有 Task 都依赖这些名字）：
  - `NUMBER_FIELDS`（`maxTurns`/`maxTokens`/`timeoutSeconds`/`approvalTimeoutSeconds`/`temperature` → `{ min, max, step, integer }`）、`type NumberField`、`NUMBER_KEYS: NumberField[]`；
  - `LIMITS = { name: 80, description: 600, prompt: 40000, model: 200, starter: 120, starters: 4, skillIds: 30, toolIds: 30, mcpIds: 10, subAgentIds: 5 }`；
  - `type AgentDraft = { name: string } & Omit<AgentConfig, NumberField> & Record<NumberField, string>`、`type DraftKey = keyof AgentDraft`、`type IdListKey = "skillIds" | "toolIds" | "mcpIds" | "subAgentIds"`、`ID_LISTS`、`SET_KEYS`（按集合比较与合并的 5 个 id 列表字段）、`DRAFT_KEYS`（22 个字段，页面顺序）；
  - `FIELD_LABEL: Record<DraftKey, string>`——**字段名的唯一来源**，Task 3–5 的表单标签、Task 3 的冲突确认框、Task 7 的版本差异都从这里取；
  - `normalizeAgent(data?): AgentConfig`、`draftFromConfig(name, data?): AgentDraft`、`draftFromResource(r): AgentDraft`、`newAgentDraft(): AgentDraft`；
  - `parseNumberField(field, raw): number | null`（整数字段接受"12.0"这种写法，值是 12）、`numberError(field): string`；
  - `canonicalValue(key, value)`、`sameValue(key, a, b): boolean`、`changedKeys(a, b): DraftKey[]`、`isDirty(original, draft): boolean`；
  - `type AgentErrors = Partial<Record<string, string>>`、`validateAgent(draft, { resources? }): AgentErrors`、`firstErrorField(errors): string | null`、`visibleErrors(errors, touched, submitted): AgentErrors`；
  - `draftToPayload(draft): { name: string; data: AgentConfig }`、`toSavePayload(draft, resources)`、`danglingRefs(data, resources): { key: IdListKey; id: string }[]`、`stripDangling(data, resources)`；
  - `merge.ts`：`rebaseDraft(base, draft, latest): { draft: AgentDraft; conflicts: DraftKey[]; adopted: DraftKey[] }`（`adopted` = 合并后与本地 draft 不同、取了别处新值的字段）、`conflictLabels(keys): string`（形如`「描述」「系统提示词」`）。
- 错误文案（Task 3–5 的浏览器断言按这些写）：名称空"请输入 Agent 名称"；名称超长"名称最多 80 个字"；提示词空"请填写系统提示词"；开场问题超长"每条最多 120 个字"；数字"请填写 1–40 之间的整数"（temperature 是"请填写 0–2 之间的数值"）；模型连接被删"所选的模型连接已被删除，请重新选择"。

- [ ] **Step 0：记下 M2 的测试基线**

Run: `npm test 2>&1 | tail -8`
Expected：全部通过、0 跳过。把 tests / pass / skipped 三个数写进 SDD 账本的 "M2 baseline"，Task 10 的报告要用。

- [ ] **Step 1：写失败测试 `tests/agent-model.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  DRAFT_KEYS,
  FIELD_LABEL,
  danglingRefs,
  draftFromConfig,
  draftFromResource,
  draftToPayload,
  firstErrorField,
  isDirty,
  newAgentDraft,
  normalizeAgent,
  toSavePayload,
  validateAgent,
  visibleErrors,
} from "../src/features/agents/model.ts";
import { conflictLabels, rebaseDraft } from "../src/features/agents/merge.ts";

const res = (data: any, name = "落地页诊断助手") => ({ id: "agent_1", kind: "agent", name, data, updatedAt: 1 }) as any;
const valid = () => draftFromConfig("落地页诊断助手", { prompt: "你是助手" });
const resources = [
  { id: "skill_1", kind: "skill" },
  { id: "tool_1", kind: "tool" },
  { id: "mcp_1", kind: "mcp" },
  { id: "agent_2", kind: "agent" },
  { id: "prov_1", kind: "provider" },
] as any[];

test("normalizeAgent：缺省字段补成与服务端 agentSchema 相同的默认值", () => {
  assert.deepEqual(normalizeAgent({ prompt: "p" } as any), {
    description: "",
    prompt: "p",
    color: "blue",
    providerId: "demo",
    model: "",
    skillIds: [],
    toolIds: [],
    mcpIds: [],
    memoryEnabled: true,
    memoryWrite: false,
    artifactEnabled: true,
    maxTurns: 12,
    maxTokens: 4096,
    timeoutSeconds: 180,
    approvalTimeoutSeconds: 300,
    autoApprove: [],
    subAgentIds: [],
    reasoningLevel: "off",
    temperature: 0.3,
    starters: [],
    status: "draft",
  });
});

test("normalizeAgent：artifactEnabled 用 !== false 读取——显式 false 保留，缺省视为开启（基线 §0）", () => {
  assert.equal(normalizeAgent({ artifactEnabled: false } as any).artifactEnabled, false);
  assert.equal(normalizeAgent({} as any).artifactEnabled, true);
  assert.equal(normalizeAgent({ memoryEnabled: false } as any).memoryEnabled, false);
  assert.equal(normalizeAgent(undefined).prompt, "");
});

test("normalizeAgent：丢掉未知键，非法的枚举值与非数字回落到默认值", () => {
  const n = normalizeAgent({ prompt: "p", bogus: 1, color: "red", reasoningLevel: "ultra", status: "x", maxTurns: "12", autoApprove: null } as any);
  assert.equal("bogus" in n, false);
  assert.equal(n.color, "blue");
  assert.equal(n.reasoningLevel, "off");
  assert.equal(n.status, "draft");
  assert.equal(n.maxTurns, 12);
  assert.deepEqual(n.autoApprove, []);
});

test("draftFromResource：数字字段转成文本；字段集合与 DRAFT_KEYS 完全一致", () => {
  const d = draftFromResource(res({ prompt: "p", maxTurns: 8, temperature: 0.5 }));
  assert.equal(d.name, "落地页诊断助手");
  assert.equal(d.maxTurns, "8");
  assert.equal(d.temperature, "0.5");
  assert.deepEqual(Object.keys(d).sort(), [...DRAFT_KEYS].sort());
  assert.equal(newAgentDraft().name, "");
  assert.match(newAgentDraft().prompt, /营销分析助手/);
});

test("isDirty：老数据缺 artifactEnabled / starters / autoApprove / subAgentIds 等键，与写明默认值的同一份配置比较不算改动", () => {
  const missing = draftFromResource(res({ prompt: "p", color: "violet" }));
  const explicit = draftFromResource(
    res({ prompt: "p", color: "violet", artifactEnabled: true, starters: [], autoApprove: [], subAgentIds: [], reasoningLevel: "off", approvalTimeoutSeconds: 300 }),
  );
  assert.equal(isDirty(missing, explicit), false);
  assert.equal(isDirty(missing, { ...missing, description: "新描述" }), true);
});

test("FIELD_LABEL：字段名的唯一来源，与表单上的标签一致（单位和「可选」不写进字段名）", () => {
  assert.equal(FIELD_LABEL.prompt, "系统提示词");
  assert.equal(FIELD_LABEL.timeoutSeconds, "运行时限");
  assert.equal(FIELD_LABEL.approvalTimeoutSeconds, "单次审批等待上限");
  assert.equal(FIELD_LABEL.memoryWrite, "允许保存记忆");
  assert.equal(FIELD_LABEL.model, "模型名称覆盖");
});

test("isDirty：名称首尾空白、空的开场问题、数字写法差异（12 与 12.0）都不算改动", () => {
  const base = valid();
  assert.equal(isDirty(base, { ...base, name: "  落地页诊断助手 " }), false);
  assert.equal(isDirty(base, { ...base, starters: ["", "  "] }), false);
  assert.equal(isDirty(base, { ...base, maxTurns: "12.0" }), false);
});

test("isDirty：id 列表按集合比较——取消再勾选同一项不算改动，增删算改动（裁定 M2-8）", () => {
  const base = draftFromConfig("A", { prompt: "p", toolIds: ["tool_a", "tool_b"] });
  assert.equal(isDirty(base, { ...base, toolIds: ["tool_b", "tool_a"] }), false);
  assert.equal(isDirty(base, { ...base, toolIds: ["tool_a"] }), true);
});

test("isDirty：数字框清空或填成非数字算改动", () => {
  const base = valid();
  assert.equal(isDirty(base, { ...base, maxTurns: "" }), true);
  assert.equal(isDirty(base, { ...base, maxTurns: "abc" }), true);
});

test("draftToPayload：名称去首尾空白、丢掉空的开场问题并去空白、数字转回 number；切回演示模型后模型名覆盖照样保存", () => {
  const d = { ...valid(), name: " A ", starters: [" 诊断漏斗 ", ""], maxTurns: " 20 ", temperature: "0.7", providerId: "demo", model: "gpt-5-mini" };
  const p = draftToPayload(d);
  assert.equal(p.name, "A");
  assert.deepEqual(p.data.starters, ["诊断漏斗"]);
  assert.equal(p.data.maxTurns, 20);
  assert.equal(p.data.temperature, 0.7);
  assert.equal(p.data.model, "gpt-5-mini");
  assert.equal("name" in p.data, false);
});

test("validateAgent：名称和提示词必填（只有空白也不行），长度上限与服务端一致", () => {
  assert.deepEqual(validateAgent(valid()), {});
  const e = validateAgent({ ...valid(), name: "   ", prompt: " \n " });
  assert.equal(e.name, "请输入 Agent 名称");
  assert.equal(e.prompt, "请填写系统提示词");
  assert.equal(validateAgent({ ...valid(), name: "名".repeat(81) }).name, "名称最多 80 个字");
  assert.equal(validateAgent({ ...valid(), name: " " + "名".repeat(80) + " " }).name, undefined);
  assert.equal(validateAgent({ ...valid(), description: "字".repeat(601) }).description, "描述最多 600 个字");
  assert.equal(validateAgent({ ...valid(), prompt: "字".repeat(40001) }).prompt, "系统提示词最多 40000 个字");
  assert.equal(validateAgent({ ...valid(), model: "m".repeat(201) }).model, "模型名称最多 200 个字");
});

test("validateAgent：数字字段的空值、非数字、小数（整数字段）、超出范围都报错并写明范围", () => {
  for (const v of ["", "abc", "12.5", "0", "41", "-1"])
    assert.equal(validateAgent({ ...valid(), maxTurns: v }).maxTurns, "请填写 1–40 之间的整数", `maxTurns=${JSON.stringify(v)}`);
  assert.equal(validateAgent({ ...valid(), maxTurns: " 40 " }).maxTurns, undefined);
  // Chrome 的数字框允许"12.0"：整数字段接受整数值的小数写法，与 isDirty 的判断一致，保存时写成 12
  assert.equal(validateAgent({ ...valid(), maxTurns: "12.0" }).maxTurns, undefined);
  assert.equal(draftToPayload({ ...valid(), maxTurns: "12.0" }).data.maxTurns, 12);
  assert.equal(validateAgent({ ...valid(), maxTokens: "255" }).maxTokens, "请填写 256–32000 之间的整数");
  assert.equal(validateAgent({ ...valid(), timeoutSeconds: "901" }).timeoutSeconds, "请填写 15–900 之间的整数");
  assert.equal(validateAgent({ ...valid(), approvalTimeoutSeconds: "29" }).approvalTimeoutSeconds, "请填写 30–3600 之间的整数");
  assert.equal(validateAgent({ ...valid(), temperature: "2.1" }).temperature, "请填写 0–2 之间的数值");
  assert.equal(validateAgent({ ...valid(), temperature: "0" }).temperature, undefined);
  assert.equal(validateAgent({ ...valid(), temperature: ".5" }).temperature, undefined);
});

test("validateAgent：开场问题每条最多 120 字、最多 4 条（空行不计）", () => {
  const e = validateAgent({ ...valid(), starters: ["好", "字".repeat(121)] });
  assert.equal(e["starters.1"], "每条最多 120 个字");
  assert.equal(validateAgent({ ...valid(), starters: ["1", "2", "3", "4", "5"] }).starters, "开场问题最多 4 条");
  assert.equal(validateAgent({ ...valid(), starters: ["1", "2", "3", "4", ""] }).starters, undefined);
});

test("validateAgent：id 列表超过上限报错；传入 resources 时检查所选模型连接是否还在", () => {
  const many = Array.from({ length: 6 }, (_, i) => `agent_${i}`);
  assert.equal(validateAgent({ ...valid(), subAgentIds: many }).subAgentIds, "最多选 5 个子 Agent");
  assert.equal(validateAgent({ ...valid(), skillIds: Array(31).fill("s") }).skillIds, "最多选 30 个 Skill");
  assert.equal(validateAgent({ ...valid(), providerId: "prov_gone" }).providerId, undefined);
  assert.equal(validateAgent({ ...valid(), providerId: "prov_gone" }, { resources }).providerId, "所选的模型连接已被删除，请重新选择");
  assert.equal(validateAgent({ ...valid(), providerId: "prov_1" }, { resources }).providerId, undefined);
});

test("firstErrorField：按页面顺序返回第一个出错的字段（开场问题取出错的那一行）", () => {
  assert.equal(firstErrorField({ prompt: "x", name: "y" }), "name");
  assert.equal(firstErrorField({ temperature: "x", prompt: "y" }), "prompt");
  assert.equal(firstErrorField({ "starters.2": "x", "starters.0": "y", prompt: "z" }), "starters.0");
  assert.equal(firstErrorField({ maxTokens: "x", maxTurns: "y" }), "maxTurns");
  assert.equal(firstErrorField({}), null);
});

test("visibleErrors：提交前只显示失焦过的字段，提交后全部显示", () => {
  const errors = { name: "a", maxTurns: "b" };
  assert.deepEqual(visibleErrors(errors, new Set(), false), {});
  assert.deepEqual(visibleErrors(errors, new Set(["maxTurns"]), false), { maxTurns: "b" });
  assert.deepEqual(visibleErrors(errors, new Set(), true), errors);
});

test("danglingRefs / toSavePayload：已删除的引用在保存时去掉（基线 §8.1：子 Agent 被删后父 Agent 原样保存会 404）", () => {
  const d = draftFromConfig("A", {
    prompt: "p",
    skillIds: ["skill_1", "skill_gone"],
    toolIds: ["tool_1"],
    mcpIds: ["mcp_gone"],
    subAgentIds: ["agent_2", "agent_gone"],
  });
  assert.deepEqual(danglingRefs(d, resources), [
    { key: "skillIds", id: "skill_gone" },
    { key: "mcpIds", id: "mcp_gone" },
    { key: "subAgentIds", id: "agent_gone" },
  ]);
  const p = toSavePayload(d, resources);
  assert.deepEqual(p.data.skillIds, ["skill_1"]);
  assert.deepEqual(p.data.mcpIds, []);
  assert.deepEqual(p.data.subAgentIds, ["agent_2"]);
  // kind 不对也算失效：把一个工具 id 填进 skillIds
  assert.deepEqual(danglingRefs(draftFromConfig("A", { prompt: "p", skillIds: ["tool_1"] }), resources), [{ key: "skillIds", id: "tool_1" }]);
});

test("rebaseDraft：本地没改的字段取最新值，本地改了而别处没改的保留本地值；adopted 列出取了新值的字段", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, description: "本地改的描述" }, { ...base, prompt: "别处改的提示词" });
  assert.equal(r.draft.description, "本地改的描述");
  assert.equal(r.draft.prompt, "别处改的提示词");
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.adopted, ["prompt"]);
  assert.deepEqual(rebaseDraft(base, base, base).adopted, []);
});

test("rebaseDraft：两边都改了同一个字段且结果不同，记为冲突并保留本地值", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, description: "A 的描述" }, { ...base, description: "B 的描述" });
  assert.equal(r.draft.description, "A 的描述");
  assert.deepEqual(r.conflicts, ["description"]);
  assert.equal(conflictLabels(r.conflicts), "「描述」");
});

test("rebaseDraft：两边改成了同样的值，不算冲突", () => {
  const base = valid();
  assert.deepEqual(rebaseDraft(base, { ...base, maxTurns: "20" }, { ...base, maxTurns: "20.0" }).conflicts, []);
});

test("rebaseDraft：调试栏勾了「以后自动允许」让服务端多了一条白名单，本地没动白名单——合并进来，不算冲突", () => {
  const base = valid();
  const r = rebaseDraft(base, { ...base, prompt: "本地改的提示词" }, { ...base, autoApprove: ["tool_abc"] });
  assert.deepEqual(r.draft.autoApprove, ["tool_abc"]);
  assert.equal(r.draft.prompt, "本地改的提示词");
  assert.deepEqual(r.conflicts, []);
  assert.deepEqual(r.adopted, ["autoApprove"]);
});

test("rebaseDraft：id 列表按集合做三方合并——本地点了「恢复询问」、同时调试栏勾了「以后自动允许」，两边的改动都保留、不算冲突", () => {
  const base = draftFromConfig("A", { prompt: "p", autoApprove: ["tool_a", "tool_c"] });
  const draft = { ...base, autoApprove: ["tool_c"] }; // 本地：tool_a 恢复询问
  const latest = { ...base, autoApprove: ["tool_a", "tool_c", "tool_b"] }; // 别处：tool_b 以后自动允许
  const r = rebaseDraft(base, draft, latest);
  assert.deepEqual([...r.draft.autoApprove].sort(), ["tool_b", "tool_c"]);
  assert.deepEqual(r.conflicts, []);
  // 别处删掉的、本地没动的，也照别处删掉
  const r2 = rebaseDraft(base, { ...base, autoApprove: ["tool_a", "tool_c", "tool_d"] }, { ...base, autoApprove: ["tool_a"] });
  assert.deepEqual([...r2.draft.autoApprove].sort(), ["tool_a", "tool_d"]);
  assert.deepEqual(r2.conflicts, []);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-model.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/model.ts'`。

- [ ] **Step 3：实现 `src/features/agents/model.ts`**

```ts
/**
 * Agent 配置的表单模型（spec §9.4、§9.5），全部是纯函数。
 * - AgentDraft：编辑器里的表单状态。数字字段存原始文本：空值是校验错误，不再悄悄变成 0（基线 §3 ⚠）。
 * - normalizeAgent：补齐默认值与老数据兜底（基线 §0）。默认值与服务端 agentSchema（server/store.ts:327）一致，未知键丢弃。
 * - isDirty：两边都是 draftFromConfig（内部先 normalizeAgent）产出的 draft，逐字段按规范形式比较：
 *   名称去首尾空白、空的开场问题不算、数字按数值比较、id 列表按集合比较（裁定 M2-8）。
 * - validateAgent：规则与 agentSchema 一致；只有空白的提示词也算空（裁定 M2-7）。
 * - toSavePayload：保存用的请求体，去掉已被删除的引用（裁定 M2-3）。
 */
import { defaultAgent, type AgentConfig, type Resource } from "../../../shared/types";

export const NUMBER_FIELDS = {
  maxTurns: { min: 1, max: 40, step: 1, integer: true },
  maxTokens: { min: 256, max: 32000, step: 256, integer: true },
  timeoutSeconds: { min: 15, max: 900, step: 1, integer: true },
  approvalTimeoutSeconds: { min: 30, max: 3600, step: 1, integer: true },
  temperature: { min: 0, max: 2, step: 0.1, integer: false },
} as const;
export type NumberField = keyof typeof NUMBER_FIELDS;
export const NUMBER_KEYS = Object.keys(NUMBER_FIELDS) as NumberField[];

export const LIMITS = {
  name: 80,
  description: 600,
  prompt: 40000,
  model: 200,
  starter: 120,
  starters: 4,
  skillIds: 30,
  toolIds: 30,
  mcpIds: 10,
  subAgentIds: 5,
} as const;

export type AgentDraft = { name: string } & Omit<AgentConfig, NumberField> & Record<NumberField, string>;
export type DraftKey = keyof AgentDraft;
export type IdListKey = "skillIds" | "toolIds" | "mcpIds" | "subAgentIds";
export const ID_LISTS: readonly { key: IdListKey; kind: "skill" | "tool" | "mcp" | "agent" }[] = [
  { key: "skillIds", kind: "skill" },
  { key: "toolIds", kind: "tool" },
  { key: "mcpIds", kind: "mcp" },
  { key: "subAgentIds", kind: "agent" },
];

/** 全部表单字段，顺序即页面上的顺序（版本差异、合并冲突都按它列出）。 */
export const DRAFT_KEYS = [
  "name",
  "description",
  "color",
  "starters",
  "prompt",
  "skillIds",
  "toolIds",
  "mcpIds",
  "subAgentIds",
  "autoApprove",
  "memoryEnabled",
  "memoryWrite",
  "artifactEnabled",
  "providerId",
  "model",
  "maxTurns",
  "maxTokens",
  "timeoutSeconds",
  "approvalTimeoutSeconds",
  "reasoningLevel",
  "temperature",
  "status",
] as const satisfies readonly DraftKey[];

/** 按集合比较与合并的字段：取消再勾选同一项不算改动（裁定 M2-8），合并时两边各自的增删都保留（裁定 M2-2）。 */
export const SET_KEYS: ReadonlySet<DraftKey> = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "subAgentIds", "autoApprove"]);

/**
 * 字段名的唯一来源：表单标签、冲突确认框、版本差异都从这里取。
 * 单位（秒）和"可选"写在说明文字里，不写进字段名。
 */
export const FIELD_LABEL: Record<DraftKey, string> = {
  name: "名称",
  description: "描述",
  color: "标识颜色",
  starters: "开场问题",
  prompt: "系统提示词",
  skillIds: "Skills",
  toolIds: "工具",
  mcpIds: "MCP",
  subAgentIds: "子 Agent",
  autoApprove: "免审批白名单",
  memoryEnabled: "使用长期记忆",
  memoryWrite: "允许保存记忆",
  artifactEnabled: "允许产出资产",
  providerId: "模型连接",
  model: "模型名称覆盖",
  maxTurns: "最大轮数",
  maxTokens: "单轮最大输出 tokens",
  timeoutSeconds: "运行时限",
  approvalTimeoutSeconds: "单次审批等待上限",
  reasoningLevel: "推理档位",
  temperature: "Temperature",
  status: "状态",
};

const COLORS = ["blue", "violet", "teal"];
const REASONING: AgentConfig["reasoningLevel"][] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

export function normalizeAgent(data?: Partial<AgentConfig> | null): AgentConfig {
  const d = (data ?? {}) as Partial<AgentConfig>;
  return {
    description: text(d.description),
    prompt: text(d.prompt),
    color: COLORS.includes(d.color as string) ? (d.color as string) : "blue",
    providerId: text(d.providerId) || "demo",
    model: text(d.model),
    skillIds: strings(d.skillIds),
    toolIds: strings(d.toolIds),
    mcpIds: strings(d.mcpIds),
    memoryEnabled: d.memoryEnabled !== false,
    memoryWrite: d.memoryWrite === true,
    // 基线 §0：这个字段上线前存的 Agent 没有它，视为开启
    artifactEnabled: d.artifactEnabled !== false,
    maxTurns: num(d.maxTurns, 12),
    maxTokens: num(d.maxTokens, 4096),
    timeoutSeconds: num(d.timeoutSeconds, 180),
    approvalTimeoutSeconds: num(d.approvalTimeoutSeconds, 300),
    autoApprove: strings(d.autoApprove),
    subAgentIds: strings(d.subAgentIds),
    reasoningLevel: REASONING.includes(d.reasoningLevel as AgentConfig["reasoningLevel"])
      ? (d.reasoningLevel as AgentConfig["reasoningLevel"])
      : "off",
    temperature: num(d.temperature, 0.3),
    starters: strings(d.starters),
    status: d.status === "ready" ? "ready" : "draft",
  };
}

export function draftFromConfig(name: string, data?: Partial<AgentConfig> | null): AgentDraft {
  const c = normalizeAgent(data);
  return {
    ...c,
    name,
    maxTurns: String(c.maxTurns),
    maxTokens: String(c.maxTokens),
    timeoutSeconds: String(c.timeoutSeconds),
    approvalTimeoutSeconds: String(c.approvalTimeoutSeconds),
    temperature: String(c.temperature),
  };
}
export const draftFromResource = (r: Pick<Resource<AgentConfig>, "name" | "data">): AgentDraft => draftFromConfig(r.name, r.data);
export const newAgentDraft = (): AgentDraft => draftFromConfig("", defaultAgent);

const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * 按字段规则解析数字框的文本；格式不对、整数字段不是整数、超出范围都返回 null。
 * 整数字段接受"12.0"这种整数值的小数写法（Chrome 的数字框允许这样输入），与 isDirty 的数值比较一致；保存时写成 12。
 */
export function parseNumberField(field: NumberField, raw: string): number | null {
  const spec = NUMBER_FIELDS[field];
  const t = raw.trim();
  if (!DECIMAL.test(t)) return null;
  const n = Number(t);
  if (spec.integer && !Number.isInteger(n)) return null;
  return n >= spec.min && n <= spec.max ? n : null;
}
export function numberError(field: NumberField): string {
  const s = NUMBER_FIELDS[field];
  return `请填写 ${s.min}–${s.max} 之间的${s.integer ? "整数" : "数值"}`;
}

const isNumberKey = (k: DraftKey): k is NumberField => k in NUMBER_FIELDS;

/** 字段值的规范形式：比较是否改动、合并、版本差异都用它。 */
export function canonicalValue(key: DraftKey, value: unknown): unknown {
  if (key === "name") return (value as string).trim();
  if (key === "starters") return (value as string[]).map((s) => s.trim()).filter(Boolean);
  if (SET_KEYS.has(key)) return [...(value as string[])].sort();
  if (isNumberKey(key)) {
    const t = (value as string).trim();
    return DECIMAL.test(t) ? Number(t) : `raw:${t}`;
  }
  return value;
}
export const sameValue = (key: DraftKey, a: unknown, b: unknown): boolean =>
  JSON.stringify(canonicalValue(key, a)) === JSON.stringify(canonicalValue(key, b));
export const changedKeys = (a: AgentDraft, b: AgentDraft): DraftKey[] => DRAFT_KEYS.filter((k) => !sameValue(k, a[k], b[k]));
export const isDirty = (original: AgentDraft, draft: AgentDraft): boolean => changedKeys(original, draft).length > 0;

export type AgentErrors = Partial<Record<string, string>>;

// 以拉丁字母开头的名词前面带一个空格："最多选 30 个 Skill"、"最多选 5 个子 Agent"
const LIST_NOUN: Record<IdListKey, string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent" };

export function validateAgent(d: AgentDraft, opts: { resources?: Resource[] } = {}): AgentErrors {
  const e: AgentErrors = {};
  const name = d.name.trim();
  if (!name) e.name = "请输入 Agent 名称";
  else if (name.length > LIMITS.name) e.name = `名称最多 ${LIMITS.name} 个字`;
  if (d.description.length > LIMITS.description) e.description = `描述最多 ${LIMITS.description} 个字`;
  if (d.starters.filter((s) => s.trim()).length > LIMITS.starters) e.starters = `开场问题最多 ${LIMITS.starters} 条`;
  d.starters.forEach((s, i) => {
    if (s.trim().length > LIMITS.starter) e[`starters.${i}`] = `每条最多 ${LIMITS.starter} 个字`;
  });
  if (!d.prompt.trim()) e.prompt = "请填写系统提示词";
  else if (d.prompt.length > LIMITS.prompt) e.prompt = `系统提示词最多 ${LIMITS.prompt} 个字`;
  for (const { key } of ID_LISTS) if (d[key].length > LIMITS[key]) e[key] = `最多选 ${LIMITS[key]} 个${LIST_NOUN[key]}`;
  if (opts.resources && d.providerId !== "demo" && !opts.resources.some((r) => r.kind === "provider" && r.id === d.providerId))
    e.providerId = "所选的模型连接已被删除，请重新选择";
  if (d.model.length > LIMITS.model) e.model = `模型名称最多 ${LIMITS.model} 个字`;
  for (const k of NUMBER_KEYS) if (parseNumberField(k, d[k]) === null) e[k] = numberError(k);
  return e;
}

const ERROR_ORDER = ["name", "description", "starters", "prompt", "skillIds", "toolIds", "mcpIds", "subAgentIds", "providerId", "model", ...NUMBER_KEYS];

/** 点「保存」时要滚动到的字段：按页面上的顺序取第一个出错的。 */
export function firstErrorField(errors: AgentErrors): string | null {
  for (const f of ERROR_ORDER) {
    if (f === "starters") {
      const rows = Object.keys(errors)
        .filter((k) => k.startsWith("starters."))
        .map((k) => Number(k.slice("starters.".length)))
        .sort((a, b) => a - b);
      if (rows.length) return `starters.${rows[0]}`;
    }
    if (errors[f]) return f;
  }
  return null;
}

/** 失焦过的字段才显示错误；点过「保存」之后全部显示（spec §9.5）。 */
export function visibleErrors(errors: AgentErrors, touched: ReadonlySet<string>, submitted: boolean): AgentErrors {
  if (submitted) return errors;
  return Object.fromEntries(Object.entries(errors).filter(([k]) => touched.has(k)));
}

export function draftToPayload(d: AgentDraft): { name: string; data: AgentConfig } {
  const { name, maxTurns, maxTokens, timeoutSeconds, approvalTimeoutSeconds, temperature, ...rest } = d;
  return {
    name: name.trim(),
    data: {
      ...rest,
      starters: d.starters.map((s) => s.trim()).filter(Boolean),
      maxTurns: Number(maxTurns.trim()),
      maxTokens: Number(maxTokens.trim()),
      timeoutSeconds: Number(timeoutSeconds.trim()),
      approvalTimeoutSeconds: Number(approvalTimeoutSeconds.trim()),
      temperature: Number(temperature.trim()),
    },
  };
}

const refKey = (kind: string, id: string) => `${kind}:${id}`;

/** 配置里引用了、但传入的资源表里已经没有（或 kind 不对）的资源。资源表必须与这份配置来自同一时刻（裁定 M2-2、M2-3）。 */
export function danglingRefs(d: Pick<AgentConfig, IdListKey>, resources: Resource[]): { key: IdListKey; id: string }[] {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  return ID_LISTS.flatMap(({ key, kind }) => d[key].filter((id) => !have.has(refKey(kind, id))).map((id) => ({ key, id })));
}
export function stripDangling<T extends Pick<AgentConfig, IdListKey>>(d: T, resources: Resource[]): T {
  const have = new Set(resources.map((r) => refKey(r.kind, r.id)));
  const next = { ...d };
  for (const { key, kind } of ID_LISTS) (next as Pick<AgentConfig, IdListKey>)[key] = d[key].filter((id) => have.has(refKey(kind, id)));
  return next;
}
export function toSavePayload(d: AgentDraft, resources: Resource[]): { name: string; data: AgentConfig } {
  const p = draftToPayload(d);
  return { name: p.name, data: stripDangling(p.data, resources) };
}
```

- [ ] **Step 4：实现 `src/features/agents/merge.ts`**

```ts
/**
 * 与别处保存的新版本做三方合并（裁定 M2-2）。base 是本地表单打开（或上次合并）时的服务端版本，
 * draft 是本地正在编辑的内容，latest 是服务端现在的版本。
 * - 普通字段逐个判断：本地没改（draft = base）取 latest；本地改了、别处没改，或两边改成一样，保留本地；
 *   两边都改了且结果不同，保留本地并记为冲突，由调用方决定要不要问用户。
 * - id 列表（SET_KEYS）按集合合并：(latest ∪ (draft − base)) − (base − draft)，两边各自的增删都保留。
 *   冲突只可能是"同一个 id 一边加、一边删"；而相对同一个 base，一个 id 不可能在一边是新增、在另一边是删除，
 *   所以集合字段不会产生冲突。典型场景：本地点了「恢复询问」，同时调试栏勾了"以后自动允许"。
 * - adopted：合并后与本地 draft 不同、取了别处新值的字段。调用方据此提示"已载入别处保存的新版本"。
 */
import { DRAFT_KEYS, FIELD_LABEL, SET_KEYS, sameValue, type AgentDraft, type DraftKey } from "./model";

function mergeSet(base: string[], draft: string[], latest: string[]): string[] {
  const inBase = new Set(base);
  const inDraft = new Set(draft);
  const inLatest = new Set(latest);
  const removedHere = base.filter((id) => !inDraft.has(id));
  const addedHere = draft.filter((id) => !inBase.has(id) && !inLatest.has(id));
  return [...latest.filter((id) => !removedHere.includes(id)), ...addedHere];
}

export function rebaseDraft(
  base: AgentDraft,
  draft: AgentDraft,
  latest: AgentDraft,
): { draft: AgentDraft; conflicts: DraftKey[]; adopted: DraftKey[] } {
  const next: AgentDraft = { ...draft };
  const set = next as Record<DraftKey, unknown>;
  const conflicts: DraftKey[] = [];
  for (const k of DRAFT_KEYS) {
    if (SET_KEYS.has(k)) set[k] = mergeSet(base[k] as string[], draft[k] as string[], latest[k] as string[]);
    else if (sameValue(k, draft[k], base[k])) set[k] = latest[k];
    else if (!sameValue(k, latest[k], base[k]) && !sameValue(k, latest[k], draft[k])) conflicts.push(k);
  }
  const adopted = DRAFT_KEYS.filter((k) => !sameValue(k, next[k], draft[k]));
  return { draft: next, conflicts, adopted };
}

export const conflictLabels = (keys: DraftKey[]): string => keys.map((k) => `「${FIELD_LABEL[k]}」`).join("");
```

- [ ] **Step 5：运行，确认通过，然后全量验证**

Run: `node --import tsx --test tests/agent-model.test.ts`
Expected：22 个用例全部 PASS。

Run: `npm run check && npm test && npm run build`
Expected：全部通过，`npm test` 比基线多 22 个。

- [ ] **Step 6：浏览器实跑（回归冒烟）**

这个 Task 只加纯函数，页面还没接上；实跑只确认构建产物照常工作。存为 `/tmp/m2-browser/t1.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t1", 3342, async ({ page, base, shot, check, seedAgent }) => {
  const agent = await seedAgent();
  await page.goto(base + "/#/agents");
  await page.getByText("落地页诊断助手").first().waitFor();
  await shot("旧列表页");
  await page.goto(base + `/#/agents/${agent.id}`);
  await page.getByText("系统提示词").first().waitFor();
  await shot("旧编辑器");
  check(page.url().endsWith(`#/agents/${agent.id}`), "编辑器地址正确");
});
```

Run: `npm run build && node /tmp/m2-browser/t1.mjs`
Expected：两张截图，最后一行"全部通过"。

- [ ] **Step 7：提交**

```bash
FILES="src/features/agents/model.ts src/features/agents/merge.ts tests/agent-model.test.ts"
git add $FILES
git commit -m "feat(agents): Agent 配置的表单模型——补齐默认值、脏检查、校验、失效引用与三方合并

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 2：Agent 列表页 `#/agents`（含复制、删除）

**Files:**
- Create: `src/features/agents/listModel.ts`, `src/features/agents/agentActions.tsx`, `src/features/agents/list/AgentCard.tsx`, `src/features/agents/list/AgentListPage.tsx`
- Modify: `src/app/RouteView.tsx`（`agents` 路由改用新页面）
- Test: `tests/agent-list.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `LIMITS`、`normalizeAgent`、`stripDangling`；M1 的 `agentModelLabel`、`agentCapabilities`（`src/app/agentInfo.ts`）、`Segmented`、`SearchInput`、`PageHeader`、`EmptyState`、`StatusPill`、`AgentAvatar`、`ConfirmDialog`、`go`。
- Produces：
  - `listModel.ts`（不叫 `list.ts`，免得与同目录的 `list/` 文件夹同名）：`type AgentResource = Resource<AgentConfig>`、`type StatusFilter = "all" | "ready" | "draft"`、`filterAgents(agents, { query, status })`、`statusCounts(agents): Record<StatusFilter, number>`、`subAgentParents(agentId, agents): AgentResource[]`、`agentMetaLine(agent, resources): string`、`recentRunCount(agentId, sessions, runs, now): number`、`recentRunsText(n): string`、`copyName(name): string`、`copyPayload(agent, resources): { kind: "agent"; name: string; data: AgentConfig }`（状态改为草稿、去掉失效引用、清空免审批白名单）、`deleteBlockedReason(agentId, sessions): string | null`、`DELETE_AGENT_TEXT`、`deleteAgentDescription(parentNames): string`；
  - `agentActions.tsx`：`useAgentActions({ data, refresh, onDeleted? }): { copy(agent): Promise<AgentResource | null>; askDelete(agent): void; dialogs: ReactNode }`——Task 3 的编辑器 ⋯ 菜单复用；
  - `AgentCard.tsx`：`AgentStatusPill({ status })`（Task 3 的页头复用）、`AgentCard(props)`；
  - `AgentListPage({ data, refresh })`。

- [ ] **Step 1：写失败测试 `tests/agent-list.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  agentMetaLine,
  copyName,
  copyPayload,
  deleteAgentDescription,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  statusCounts,
  subAgentParents,
} from "../src/features/agents/listModel.ts";
import { AgentCard } from "../src/features/agents/list/AgentCard.tsx";

const agent = (id: string, name: string, data: any = {}) => ({ id, kind: "agent", name, data: { prompt: "p", ...data } }) as any;
const a1 = agent("agent_1", "落地页诊断助手", { status: "ready", description: "分析转化漏斗", skillIds: ["skill_1"], toolIds: ["tool_1", "tool_2"] });
const a2 = agent("agent_2", "周报生成器", { description: "每周汇总 Landing 数据", memoryEnabled: false });
const a3 = agent("agent_3", "投放执行员", { status: "ready", providerId: "prov_1", mcpIds: ["mcp_1", "mcp_2"], memoryEnabled: false });
const parent = agent("agent_4", "总控", { subAgentIds: ["agent_3"], memoryEnabled: false });
const provider = { id: "prov_1", kind: "provider", name: "团队默认模型", data: { model: "gpt-5" } } as any;
const agents = [a1, a2, a3, parent];
const DAY = 86400000;

test("filterAgents：按状态筛选；按名称或描述搜索，不区分大小写、忽略首尾空白", () => {
  assert.deepEqual(filterAgents(agents, { query: "", status: "ready" }).map((a) => a.id), ["agent_1", "agent_3"]);
  assert.deepEqual(filterAgents(agents, { query: "", status: "draft" }).map((a) => a.id), ["agent_2", "agent_4"]);
  assert.deepEqual(filterAgents(agents, { query: " landing ", status: "all" }).map((a) => a.id), ["agent_2"]);
  assert.deepEqual(filterAgents(agents, { query: "转化", status: "all" }).map((a) => a.id), ["agent_1"]);
});

test("statusCounts：全部 / 就绪 / 草稿（没有 status 的老数据算草稿）", () => {
  assert.deepEqual(statusCounts([...agents, agent("agent_5", "老数据", { status: undefined })]), { all: 5, ready: 2, draft: 3 });
});

test("agentMetaLine：模型取值与基线 §2 一致，只列非零计数，开启记忆时写「记忆」，被引用时追加子 Agent 说明", () => {
  // 夹具里 a1、a2 故意没有 providerId（老数据）：先经 normalizeAgent 补成 demo，才是"演示模型"而不是"模型未配置"
  const all = [...agents, provider];
  assert.equal(agentMetaLine(a1, all), "演示模型 · 1 技能 · 2 工具 · 记忆");
  assert.equal(agentMetaLine(a2, all), "演示模型");
  assert.equal(agentMetaLine(a3, all), "gpt-5 · 2 MCP · 被 1 个 Agent 作为子 Agent");
  assert.deepEqual(subAgentParents("agent_3", agents).map((a) => a.name), ["总控"]);
});

test("recentRunCount：只算这个 Agent 的会话在近 7 天内的运行", () => {
  const now = 1000 * DAY;
  const sessions = [
    { id: "s1", agentId: "agent_1" },
    { id: "s2", agentId: "agent_2" },
  ] as any;
  const runs = [
    { sessionId: "s1", createdAt: now - 1000 },
    { sessionId: "s1", createdAt: now - 7 * DAY + 1 },
    { sessionId: "s1", createdAt: now - 7 * DAY - 1 },
    { sessionId: "s2", createdAt: now - 1000 },
  ] as any;
  assert.equal(recentRunCount("agent_1", sessions, runs, now), 2);
  assert.equal(recentRunsText(2), "近 7 天 2 次运行");
  assert.equal(recentRunsText(0), "近 7 天未运行");
});

test("copyPayload：名称加「 副本」且不超过 80 字，状态改为草稿，去掉已删除的引用，清空免审批白名单（裁定 M2-22）", () => {
  assert.equal(copyName("周报生成器"), "周报生成器 副本");
  assert.equal(copyName("名".repeat(80)).length, 80);
  const p = copyPayload(
    agent("agent_1", "A", { status: "ready", skillIds: ["skill_1", "skill_gone"], autoApprove: ["tool_x"] }),
    [{ id: "skill_1", kind: "skill" }] as any,
  );
  assert.equal(p.kind, "agent");
  assert.equal(p.name, "A 副本");
  assert.equal(p.data.status, "draft");
  assert.deepEqual(p.data.skillIds, ["skill_1"]);
  assert.deepEqual(p.data.autoApprove, []);
});

test("删除：有会话正在运行时禁用并说明原因；被当作子 Agent 时追加一句（裁定 M2-15）", () => {
  const sessions = [
    { id: "s1", agentId: "agent_1", activeRun: "run_1" },
    { id: "s2", agentId: "agent_2", activeRun: null },
  ] as any;
  assert.equal(deleteBlockedReason("agent_1", sessions), "这个 Agent 有会话正在运行，请先停止运行");
  assert.equal(deleteBlockedReason("agent_2", sessions), null);
  assert.equal(deleteAgentDescription([]), "它的专属记忆和全部会话也会被删除。此操作无法撤销。");
  assert.equal(
    deleteAgentDescription(["总控"]),
    "它的专属记忆和全部会话也会被删除。此操作无法撤销。它还是「总控」的子 Agent，删除后那边保存时会自动去掉这个绑定。",
  );
});

const card = (canEdit: boolean, a = a1) =>
  renderToStaticMarkup(
    h(AgentCard, {
      agent: a,
      meta: "演示模型 · 1 技能",
      runsText: "近 7 天未运行",
      canEdit,
      deleteBlockedReason: null,
      onStart() {},
      onOpen() {},
      onCopy() {},
      onDelete() {},
    }),
  );

test("AgentCard：可编辑的用户看到开始对话、编辑和 ⋯ 菜单；名称衬线，状态三重编码", () => {
  const html = card(true);
  assert.match(html, /开始对话/);
  assert.match(html, />编辑</);
  assert.match(html, /aria-label="Agent 操作 · 落地页诊断助手"/);
  assert.match(html, /font-serif/);
  assert.match(html, /就绪/);
  // 状态胶囊本身带图标（⋯ 按钮和头像也有 svg，所以要锁定在胶囊里）
  assert.match(html, /bg-ok-bg[^"]*"><svg[^>]*lucide-circle-check/);
});

test("AgentCard：查看者只看到「查看配置」，没有开始对话和 ⋯（spec §8、裁定 M2-13）", () => {
  const html = card(false);
  assert.match(html, /查看配置/);
  assert.doesNotMatch(html, /开始对话/);
  assert.doesNotMatch(html, /Agent 操作/);
});

test("AgentCard：没有描述时显示基线 §2 的兜底文案，草稿用中性色", () => {
  const html = card(true, agent("agent_9", "无描述"));
  assert.match(html, /为这个 Agent 配置职责、技能与工具。/);
  assert.match(html, /草稿/);
  assert.match(html, /bg-neutral-bg/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-list.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/listModel.ts'`。

- [ ] **Step 3：实现 `src/features/agents/listModel.ts`**

```ts
/** Agent 列表（spec §8）的纯函数：筛选、计数、元信息行、子 Agent 引用、近 7 天运行、复制与删除的文案。 */
import type { AgentConfig, Resource, Run, Session } from "../../../shared/types";
import { agentCapabilities, agentModelLabel } from "@/app/agentInfo";
import { LIMITS, normalizeAgent, stripDangling } from "./model";

export type AgentResource = Resource<AgentConfig>;
export type StatusFilter = "all" | "ready" | "draft";

const statusOf = (a: AgentResource): "ready" | "draft" => (a.data?.status === "ready" ? "ready" : "draft");

export function filterAgents(agents: AgentResource[], opts: { query: string; status: StatusFilter }): AgentResource[] {
  const q = opts.query.trim().toLowerCase();
  return agents
    .filter((a) => opts.status === "all" || statusOf(a) === opts.status)
    .filter((a) => !q || `${a.name} ${a.data?.description ?? ""}`.toLowerCase().includes(q));
}

export function statusCounts(agents: AgentResource[]): Record<StatusFilter, number> {
  const ready = agents.filter((a) => statusOf(a) === "ready").length;
  return { all: agents.length, ready, draft: agents.length - ready };
}

/** 把这个 Agent 当作子 Agent 的其他 Agent（服务端删除时不检查这类引用，spec §21）。 */
export function subAgentParents(agentId: string, agents: AgentResource[]): AgentResource[] {
  return agents.filter((a) => a.id !== agentId && (a.data?.subAgentIds ?? []).includes(agentId));
}

/** 卡片元信息行（spec §8）："{模型} · N 技能 · N 工具 · N MCP · 记忆 · 被 N 个 Agent 作为子 Agent"，只列非零计数（裁定 M2-14）。 */
export function agentMetaLine(agent: AgentResource, resources: Resource[]): string {
  // 老数据兜底集中在 normalizeAgent：先补齐（例如缺 providerId 时补成 demo），再交给 M1 的 agentModelLabel（它的语义有 M1 的测试锁住，不改它）
  const a = { ...agent, data: normalizeAgent(agent.data) };
  const c = agentCapabilities(a);
  const parts = [agentModelLabel(a, resources)];
  if (c.skills) parts.push(`${c.skills} 技能`);
  if (c.tools) parts.push(`${c.tools} 工具`);
  if (c.mcps) parts.push(`${c.mcps} MCP`);
  if (a.data.memoryEnabled) parts.push("记忆");
  const used = subAgentParents(agent.id, resources.filter((r) => r.kind === "agent") as AgentResource[]).length;
  if (used) parts.push(`被 ${used} 个 Agent 作为子 Agent`);
  return parts.join(" · ");
}

const WEEK = 7 * 86400000;
/** 近 7 天的运行次数。bootstrap 只带最近 100 条运行，会少算（spec §8，裁定 M2-20）。 */
export function recentRunCount(agentId: string, sessions: Session[], runs: Run[], now: number): number {
  const ids = new Set(sessions.filter((s) => s.agentId === agentId).map((s) => s.id));
  return runs.filter((r) => ids.has(r.sessionId) && r.createdAt >= now - WEEK).length;
}
export const recentRunsText = (n: number): string => (n ? `近 7 天 ${n} 次运行` : "近 7 天未运行");

const COPY_SUFFIX = " 副本";
export const copyName = (name: string): string => name.slice(0, LIMITS.name - COPY_SUFFIX.length) + COPY_SUFFIX;

/**
 * 复制（spec §8）：前端 POST /resources 新建一份草稿。已删除的引用顺手去掉，否则服务端会 404（裁定 M2-3）；
 * 免审批白名单清空——新 Agent 的白名单只能从会话的审批卡上添加（spec §9.2、§17 第 13 条，裁定 M2-22）。
 */
export function copyPayload(agent: AgentResource, resources: Resource[]): { kind: "agent"; name: string; data: AgentConfig } {
  return {
    kind: "agent",
    name: copyName(agent.name),
    data: stripDangling({ ...normalizeAgent(agent.data), status: "draft" as const, autoApprove: [] }, resources),
  };
}

/** 服务端对有运行中会话的 Agent 删除返回 409（m2-facts §3）：提前禁用并说明原因。 */
export function deleteBlockedReason(agentId: string, sessions: Session[]): string | null {
  return sessions.some((s) => s.agentId === agentId && s.activeRun) ? "这个 Agent 有会话正在运行，请先停止运行" : null;
}

export const DELETE_AGENT_TEXT = "它的专属记忆和全部会话也会被删除。此操作无法撤销。";
export function deleteAgentDescription(parentNames: string[]): string {
  if (!parentNames.length) return DELETE_AGENT_TEXT;
  return `${DELETE_AGENT_TEXT}它还是「${parentNames.join("」「")}」的子 Agent，删除后那边保存时会自动去掉这个绑定。`;
}
```

- [ ] **Step 4：实现 `src/features/agents/list/AgentCard.tsx`**

```tsx
import { Copy, MoreHorizontal, PenLine, Trash2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { AgentResource } from "../listModel";

/** 就绪 / 草稿（三重编码）。编辑器页头也用它。 */
export function AgentStatusPill({ status }: { status?: string }) {
  return status === "ready" ? (
    <StatusPill tone="ok">就绪</StatusPill>
  ) : (
    <StatusPill tone="neutral" icon={PenLine}>
      草稿
    </StatusPill>
  );
}

/** Agent 卡片（spec §8、mockup 06）：头像、衬线名称、状态、两行描述、元信息、开始对话 / 编辑、近 7 天运行。 */
export function AgentCard({
  agent,
  meta,
  runsText,
  runsTitle,
  canEdit,
  deleteBlockedReason,
  onStart,
  onOpen,
  onCopy,
  onDelete,
}: {
  agent: AgentResource;
  meta: string;
  runsText: string;
  runsTitle?: string;
  canEdit: boolean;
  deleteBlockedReason: string | null;
  onStart: () => void;
  onOpen: () => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3.5">
      <div className="flex items-center gap-2.5">
        <AgentAvatar color={agent.data?.color} size="md" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <h3 className="m-0 w-full truncate font-serif text-heading font-semibold text-ink">{agent.name}</h3>
          <AgentStatusPill status={agent.data?.status} />
        </div>
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Agent 操作 · ${agent.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={onCopy}>
                <Copy />
                复制
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={!!deleteBlockedReason} onSelect={onDelete}>
                <Trash2 />
                <span className="flex flex-col">
                  <span>删除…</span>
                  {deleteBlockedReason && <span className="text-caption text-ink-3">{deleteBlockedReason}</span>}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <p className="m-0 line-clamp-2 min-h-9 text-caption text-ink-2">{agent.data?.description || "为这个 Agent 配置职责、技能与工具。"}</p>
      <p className="m-0 truncate text-micro text-ink-3" title={meta}>
        {meta}
      </p>
      <div className="mt-0.5 flex items-center gap-1.5 border-t border-divider pt-2.5">
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={onStart}>
            开始对话
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onOpen}>
          {canEdit ? "编辑" : "查看配置"}
        </Button>
        <span className="ml-auto text-micro text-ink-3" title={runsTitle}>
          {runsText}
        </span>
      </div>
    </article>
  );
}
```

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-list.test.ts`
Expected：9 个用例全部 PASS。

- [ ] **Step 6：实现 `src/features/agents/agentActions.tsx`**

```tsx
import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { del, post } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { go } from "@/app/useRoute";
import { copyPayload, deleteAgentDescription, subAgentParents, type AgentResource } from "./listModel";

/**
 * 复制与删除 Agent（列表卡片的 ⋯ 与编辑器页头的 ⋯ 共用）。dialogs 是删除确认框，调用方渲染在任意位置。
 * 写操作成功后刷新失败不能被报成"复制 / 删除失败"：刷新吞掉错误（与 M1 sessionActions 相同）。
 */
export function useAgentActions({
  data,
  refresh,
  onDeleted,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  onDeleted?: (id: string) => void;
}): { copy: (agent: AgentResource) => Promise<AgentResource | null>; askDelete: (agent: AgentResource) => void; dialogs: ReactNode } {
  const [deleting, setDeleting] = useState<AgentResource | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题和正文要继续显示刚才那个 Agent，不能闪成空的
  const shown = useRef<AgentResource | null>(null);
  const agents = data.resources.filter((r) => r.kind === "agent") as AgentResource[];

  const copy = async (agent: AgentResource) => {
    try {
      const created = await post<AgentResource>("/resources", copyPayload(agent, data.resources));
      await refresh().catch(() => {});
      toast.success(`已复制为「${created.name}」`, {
        action: { label: "打开", onClick: () => go({ name: "agent", agentId: created.id }) },
      });
      return created;
    } catch (e) {
      toast.error(`复制 Agent 失败：${(e as Error).message}`);
      return null;
    }
  };

  const target = deleting ?? shown.current;
  const parents = target ? subAgentParents(target.id, agents).map((a) => a.name) : [];
  const dialogs = (
    <ConfirmDialog
      open={!!deleting}
      onClose={() => setDeleting(null)}
      title={`删除 Agent『${target?.name ?? ""}』？`}
      description={deleteAgentDescription(parents)}
      errorPrefix="删除 Agent 失败："
      successMessage="Agent 已删除"
      onConfirm={async () => {
        const id = deleting!.id;
        await del(`/resources/${id}`);
        // 删除已经成功：先让调用方离开（编辑器回列表），再刷新
        onDeleted?.(id);
        await refresh().catch(() => {});
      }}
    />
  );

  return {
    copy,
    askDelete: (agent) => {
      shown.current = agent;
      setDeleting(agent);
    },
    dialogs,
  };
}
```

- [ ] **Step 7：实现 `src/features/agents/list/AgentListPage.tsx`**

```tsx
import { useMemo, useState } from "react";
import { Bot, Plus } from "lucide-react";
import type { Bootstrap } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/PageHeader";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { useAgentActions } from "../agentActions";
import {
  agentMetaLine,
  deleteBlockedReason,
  filterAgents,
  recentRunCount,
  recentRunsText,
  statusCounts,
  type AgentResource,
  type StatusFilter,
} from "../listModel";
import { AgentCard } from "./AgentCard";

/** Agent 列表（spec §8）：搜索、就绪 / 草稿筛选、三列卡片。去掉了统计卡、快速开始卡、最近会话、虚线创建卡。 */
export function AgentListPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  // 权限判断统一走 permissions（M1 终审 M8 之后 src 里不再直接比较 role）
  const canEdit = canEditRole(data.workspace.role);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const agents = useMemo(() => data.resources.filter((r) => r.kind === "agent") as AgentResource[], [data.resources]);
  const counts = statusCounts(agents);
  const list = filterAgents(agents, { query, status });
  const actions = useAgentActions({ data, refresh });
  const now = Date.now();
  const runsTitle = data.runs.length >= 100 ? "按最近 100 次运行统计，可能少算" : undefined;
  const create = canEdit ? (
    <Button onClick={() => go({ name: "agent", agentId: "new" })}>
      <Plus />
      新建 Agent
    </Button>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <PageHeader
        title="Agent"
        description="把业务经验、工具与知识组合成能执行任务的 Agent。"
        actions={
          agents.length > 0 ? (
            <>
              <SearchInput value={query} onChange={setQuery} placeholder="搜索 Agent" className="w-56" />
              {create}
            </>
          ) : undefined
        }
      >
        {/* spec §14.1 规则 1：隐藏了写入口，就在页顶写清谁可以做（没有 Agent 时空状态里另有说明） */}
        {!canEdit && agents.length > 0 && (
          <p role="note" className="m-0 text-caption text-ink-3">
            你是查看者：可以查看 Agent 的配置；新建、编辑、复制、删除和开始对话需要编辑者或所有者权限。
          </p>
        )}
        {agents.length > 0 && (
          <Segmented
            aria-label="按状态筛选"
            value={status}
            onChange={setStatus}
            options={[
              { value: "all", label: `全部 ${counts.all}` },
              { value: "ready", label: `就绪 ${counts.ready}` },
              { value: "draft", label: `草稿 ${counts.draft}` },
            ]}
          />
        )}
      </PageHeader>
      {agents.length === 0 ? (
        <EmptyState
          icon={Bot}
          title="还没有 Agent"
          description={canEdit ? "把业务经验、工具与知识组合成能执行任务的 Agent。先新建一个。" : "这个工作空间还没有 Agent，请联系所有者"}
          action={create ?? undefined}
        />
      ) : list.length === 0 ? (
        query.trim() ? (
          <EmptyState
            compact
            title="没有找到匹配的 Agent"
            description="试试其他名称或描述。"
            action={
              <Button variant="secondary" size="sm" onClick={() => setQuery("")}>
                清空搜索
              </Button>
            }
          />
        ) : (
          <EmptyState compact title={status === "ready" ? "没有就绪状态的 Agent" : "没有草稿状态的 Agent"} />
        )
      ) : (
        <div className="grid grid-cols-3 gap-3.5 px-8 pb-8">
          {list.map((a) => (
            <AgentCard
              key={a.id}
              agent={a}
              meta={agentMetaLine(a, data.resources)}
              runsText={recentRunsText(recentRunCount(a.id, data.sessions, data.runs, now))}
              runsTitle={runsTitle}
              canEdit={canEdit}
              deleteBlockedReason={deleteBlockedReason(a.id, data.sessions)}
              onStart={() => go({ name: "home", agentId: a.id })}
              onOpen={() => go({ name: "agent", agentId: a.id })}
              onCopy={() => void actions.copy(a)}
              onDelete={() => actions.askDelete(a)}
            />
          ))}
        </div>
      )}
      {actions.dialogs}
    </div>
  );
}
```

- [ ] **Step 8：修改 `src/app/RouteView.tsx`，`agents` 路由改用新页面**

把 `case "agents":` 分支整段换成：

```tsx
    case "agents":
      return <AgentListPage data={data} refresh={refresh} />;
```

文件顶部加 `import { AgentListPage } from "@/features/agents/list/AgentListPage";`，删掉 `import Dashboard from "@/components/Dashboard";`（旧文件本身留到 Task 9 删除）。

- [ ] **Step 9：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 1 多 9 个测试。

- [ ] **Step 10：浏览器实跑**

存为 `/tmp/m2-browser/t2.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t2", 3343, async ({ page, base, api, shot, check, becomeViewer, seedAgent }) => {
  const seed = await seedAgent();
  await page.goto(base + "/#/agents");
  await page.getByRole("heading", { name: "Agent", exact: true }).waitFor();
  await page.getByText("演示模型 · 1 技能 · 2 工具 · 记忆").waitFor();
  check(await page.getByText("近 7 天未运行").isVisible(), "没运行过的 Agent 显示「近 7 天未运行」");
  check((await page.getByText("从一个任务开始").count()) === 0 && (await page.getByText("累计会话").count()) === 0, "统计卡与快速开始卡已去掉");
  await shot("列表");

  await page.getByRole("radio", { name: "草稿 0" }).click();
  await page.getByText("没有草稿状态的 Agent").waitFor();
  await shot("筛选草稿为空");
  await page.getByRole("radio", { name: "全部 1" }).click();

  await page.getByPlaceholder("搜索 Agent").fill("不存在的名字");
  await page.getByText("没有找到匹配的 Agent").waitFor();
  // 搜索框里的 ✕ 也叫「清空搜索」：限定在空状态里点它的动作按钮
  await page.locator('[data-slot="empty"]').getByRole("button", { name: "清空搜索", exact: true }).click();
  await page.getByRole("heading", { name: "落地页诊断助手", exact: true }).waitFor();

  await page.getByRole("button", { name: "Agent 操作 · 落地页诊断助手" }).click();
  await page.getByRole("menuitem", { name: "复制" }).click();
  await page.getByText("已复制为「落地页诊断助手 副本」").waitFor();
  await page.getByRole("heading", { name: "落地页诊断助手 副本" }).waitFor();
  check(await page.getByRole("radio", { name: "草稿 1" }).isVisible(), "副本是草稿状态");
  await shot("复制后");

  await page.getByRole("button", { name: "Agent 操作 · 落地页诊断助手 副本" }).click();
  await page.getByRole("menuitem", { name: /删除/ }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByText("它的专属记忆和全部会话也会被删除。此操作无法撤销。").waitFor();
  check(await dialog.getByText("删除 Agent『落地页诊断助手 副本』？").isVisible(), "删除确认写清对象");
  await shot("删除确认");
  await dialog.getByRole("button", { name: "确认删除", exact: true }).click();
  await page.getByText("Agent 已删除").waitFor();
  check((await page.getByRole("heading", { name: "落地页诊断助手 副本" }).count()) === 0, "副本已从列表消失");

  await page.getByRole("button", { name: "开始对话", exact: true }).click();
  await page.waitForURL((u) => u.hash === `#/?agent=${seed.id}`);
  const sessions = (await api("GET", "/bootstrap")).body.sessions;
  check(sessions.length === 0, `开始对话不预先创建会话（实测 ${sessions.length} 个）`);
  await shot("开始对话-首页");

  await becomeViewer();
  await page.goto(base + "/#/agents");
  await page.getByRole("button", { name: "查看配置", exact: true }).waitFor();
  check((await page.getByRole("button", { name: "新建 Agent" }).count()) === 0, "查看者看不到「新建 Agent」");
  check((await page.getByRole("button", { name: "开始对话" }).count()) === 0, "查看者看不到「开始对话」");
  check((await page.getByRole("button", { name: /^Agent 操作/ }).count()) === 0, "查看者看不到 ⋯ 菜单");
  check(
    await page.getByText("你是查看者：可以查看 Agent 的配置；新建、编辑、复制、删除和开始对话需要编辑者或所有者权限。").isVisible(),
    "页顶写明查看者能做什么、谁可以改（spec §14.1 规则 1）",
  );
  await shot("查看者列表");
});
```

Run: `npm run build && node /tmp/m2-browser/t2.mjs`
Expected：最后一行"全部通过"。把 `/tmp/m2-t2/01-列表.png` 与 mockup 06 第一节并排看一眼：三列卡片、衬线名称、状态胶囊、元信息一行、底部两枚按钮 + 右侧运行次数。

- [ ] **Step 11：提交**

```bash
FILES="src/features/agents/listModel.ts src/features/agents/agentActions.tsx src/features/agents/list/AgentCard.tsx src/features/agents/list/AgentListPage.tsx src/app/RouteView.tsx tests/agent-list.test.ts"
git add $FILES
git commit -m "feat(agents): 新 Agent 列表页——搜索、就绪/草稿筛选、卡片元信息、复制与删除，接入 #/agents

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 3：编辑器骨架——页头、分区锚点、基本信息与指令、保存（含保存前复查）、查看者只读，接入 `#/agents/:id`

**Files:**
- Create: `src/features/agents/sections.ts`, `src/features/agents/editor/readOnly.ts`, `src/features/agents/editor/FormField.tsx`, `src/features/agents/editor/useAgentForm.ts`, `src/features/agents/editor/EditorDialogs.tsx`, `src/features/agents/editor/EditorHeader.tsx`, `src/features/agents/editor/SectionNav.tsx`, `src/features/agents/editor/BasicSections.tsx`, `src/features/agents/editor/AgentEditorPage.tsx`
- Modify: `src/app/useRoute.ts`（新增 `replaceRoute`）、`src/app/RouteView.tsx`（`agent` 路由改用新页面）
- Test: `tests/agent-editor.test.ts`

**Interfaces:**
- Consumes：Task 1 的全部 model / merge 函数；Task 2 的 `useAgentActions`、`AgentStatusPill`、`deleteBlockedReason`。
- Produces：
  - `sections.ts`：`SECTIONS`（7 个分区的 `{ id, label }`，顺序 basic · prompt · capabilities · subagents · approvals · memory · runtime）、`type SectionId`、`sectionLabel(id)`、`sectionDomId(id)`（`agent-section-<id>`）、`fieldDomId(field)`（`agent-field-<field>`，点号换成连字符）、`activeSection(tops, scrollTop, atBottom, offset = 24): SectionId | null`；
  - `readOnly.ts`：`readOnlyGuard(active)`；
  - `FormField.tsx`：`FormField({ field, label, help?, error?, counter?, className?, children: (a11y) => ReactNode })`、`type ControlA11y`、`Section({ id, title, description?, children })`；
  - `useAgentForm.ts`：`useAgentForm({ original, isNew, resources, refresh, askOverwrite, onInvalid })` 返回 `{ draft, dirty, canSave, errors, shown, saving, set, touch, save, discard, replaceDraft, resetTo }`；`type AgentForm`；`type SectionProps = { form: AgentForm; readOnly: boolean; data: Bootstrap; agentId: string }`——Task 4、5 的分区组件都接收它；
  - `EditorDialogs.tsx`：`useOverwriteConfirm(): { ask(keys): Promise<boolean>; dialog: ReactNode }`；
  - `EditorHeader(props)`：`<header aria-label="编辑器页头">`（浏览器脚本靠它定位页头的「保存」）；`onHistory` 可选，Task 7 才传；`copyLabel` 必填（有未保存的更改时是"复制已保存的配置"，裁定 M2-23）；
  - `useRoute.ts`：`replaceRoute(route)`——不留历史、不经过离开拦截；
  - `AgentEditorPage({ data, agentId, refresh })`。

说明：这个 Task 结束时新编辑器只有"基本信息""指令"两个分区，Task 4、5 补齐其余分区。表单状态里其余字段照原样保留，保存时一并提交，不会丢数据。

- [ ] **Step 1：写失败测试 `tests/agent-editor.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeSection, fieldDomId, sectionDomId, sectionLabel } from "../src/features/agents/sections.ts";
import { readOnlyGuard } from "../src/features/agents/editor/readOnly.ts";
import { FormField } from "../src/features/agents/editor/FormField.tsx";
import { EditorHeader } from "../src/features/agents/editor/EditorHeader.tsx";
import { BasicSection } from "../src/features/agents/editor/BasicSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

test("sections：分区与字段的 DOM id、分区标签", () => {
  assert.equal(sectionDomId("capabilities"), "agent-section-capabilities");
  assert.equal(fieldDomId("starters.2"), "agent-field-starters-2");
  assert.equal(sectionLabel("memory"), "记忆与资产");
});

test("activeSection：取最后一个顶部已滚到视口上沿（含 24px 余量）的分区；滚到底时取最后一个", () => {
  const tops = [
    { id: "basic" as const, top: 0 },
    { id: "prompt" as const, top: 400 },
    { id: "capabilities" as const, top: 900 },
  ];
  assert.equal(activeSection(tops, 0, false), "basic");
  assert.equal(activeSection(tops, 380, false), "prompt");
  assert.equal(activeSection(tops, 600, false), "prompt");
  assert.equal(activeSection(tops, 600, true), "capabilities");
  assert.equal(activeSection([], 0, false), null);
});

const ev = (key?: string) => ({
  key,
  prevented: false,
  stopped: false,
  preventDefault() {
    this.prevented = true;
  },
  stopPropagation() {
    this.stopped = true;
  },
});

test("readOnlyGuard：关闭时不加任何属性", () => {
  assert.deepEqual(readOnlyGuard(false), {});
});

test("readOnlyGuard：拦下点击、指针和会改值的按键，放行 Tab 与 Escape（裁定 M2-9）", () => {
  const g = readOnlyGuard(true) as any;
  assert.equal(g["aria-disabled"], true);
  const click = ev();
  g.onClickCapture(click);
  assert.ok(click.prevented && click.stopped);
  const down = ev();
  g.onPointerDownCapture(down);
  assert.ok(down.prevented && down.stopped);
  for (const k of [" ", "Enter", "ArrowDown", "ArrowUp"]) {
    const e = ev(k);
    g.onKeyDownCapture(e);
    assert.ok(e.prevented && e.stopped, `应拦下 ${JSON.stringify(k)}`);
  }
  for (const k of ["Tab", "Escape"]) {
    const e = ev(k);
    g.onKeyDownCapture(e);
    assert.ok(!e.prevented && !e.stopped, `应放行 ${k}`);
  }
});

test("FormField：标签关联控件；有错误时 aria-invalid，aria-describedby 指向错误文字", () => {
  const ok = renderToStaticMarkup(h(FormField, { field: "name", label: "名称", help: "说明", children: (a: any) => h("input", a) }));
  assert.match(ok, /<label[^>]*for="agent-field-name"/);
  assert.match(ok, /<input[^>]*id="agent-field-name"/);
  assert.match(ok, /aria-describedby="agent-field-name-help"/);
  assert.doesNotMatch(ok, /aria-invalid/);
  const bad = renderToStaticMarkup(
    h(FormField, { field: "name", label: "名称", help: "说明", error: "请输入 Agent 名称", children: (a: any) => h("input", a) }),
  );
  assert.match(bad, /aria-invalid="true"/);
  assert.match(bad, /aria-describedby="agent-field-name-error"/);
  assert.match(bad, /id="agent-field-name-error"[^>]*>请输入 Agent 名称/);
  assert.doesNotMatch(bad, /说明/);
});

const header = (over: any = {}) =>
  renderToStaticMarkup(
    h(EditorHeader, {
      name: "落地页诊断助手",
      color: "blue",
      status: "ready",
      isNew: false,
      canEdit: true,
      savedAt: Date.UTC(2026, 8, 28, 11, 26),
      saving: false,
      saveDisabledReason: null,
      onBack() {},
      onToggleStatus() {},
      onSave() {},
      onHistory() {},
      onCopy() {},
      copyLabel: "复制",
      onDelete() {},
      deleteBlockedReason: null,
      ...over,
    }),
  );

test("EditorHeader：可编辑的用户有保存、⋯、历史版本，状态可以点击切换，名称用衬线；页头带 aria-label 供脚本定位", () => {
  const html = header();
  assert.match(html, /<header[^>]*aria-label="编辑器页头"/);
  assert.match(html, />保存<\/button>/);
  assert.match(html, /aria-label="Agent 操作"/);
  assert.match(html, /历史版本/);
  assert.match(html, /aria-label="状态：就绪，点击切换为草稿"/);
  assert.match(html, /上次保存 /);
  assert.match(html, /font-serif/);
});

test("EditorHeader：查看者看不到保存和 ⋯，状态不是按钮，历史版本仍可看（spec §9.7）", () => {
  const html = header({ canEdit: false });
  assert.doesNotMatch(html, />保存<\/button>/);
  assert.doesNotMatch(html, /Agent 操作/);
  assert.doesNotMatch(html, /点击切换/);
  assert.match(html, /历史版本/);
});

test("EditorHeader：新建时显示「尚未保存」，没有历史版本和 ⋯；没有改动时保存禁用，原因放在外层 span 的 title 上（禁用按钮本身收不到悬停）", () => {
  const html = header({ isNew: true, savedAt: null, onHistory: undefined, onCopy: undefined, onDelete: undefined });
  assert.match(html, /尚未保存/);
  assert.doesNotMatch(html, /历史版本/);
  assert.doesNotMatch(html, /Agent 操作/);
  const clean = header({ saveDisabledReason: "没有需要保存的更改" });
  assert.match(clean, /<span[^>]*title="没有需要保存的更改"[^>]*><button[^>]*disabled=""/);
  assert.doesNotMatch(header(), /<span[^>]*title="[^"]*"[^>]*><button[^>]*>保存/);
});

const fakeForm = () =>
  ({
    draft: draftFromConfig("落地页诊断助手", { prompt: "p", starters: ["诊断本周落地页的转化漏斗"] }),
    shown: {},
    set() {},
    touch() {},
  }) as any;

test("BasicSection（查看者）：输入框只读而不是禁用，颜色按钮带 aria-disabled 而没有 disabled，没有增删开场问题的入口", () => {
  const html = renderToStaticMarkup(h(BasicSection, { form: fakeForm(), readOnly: true, data: {} as any, agentId: "agent_1" }));
  // React 19 的 renderToStaticMarkup 输出的是驼峰的 readOnly=""，并把 value 放在最后（实测）
  assert.match(html, /<input[^>]*readOnly=""[^>]*value="落地页诊断助手"/);
  assert.doesNotMatch(html, /添加开场问题/);
  assert.doesNotMatch(html, /删除开场问题/);
  const radios = html.match(/<button[^>]*role="radio"[^>]*>/g) ?? [];
  assert.equal(radios.length, 3);
  for (const r of radios) {
    assert.match(r, /aria-disabled="true"/);
    assert.doesNotMatch(r, /\sdisabled=""/);
  }
});

test("BasicSection（可编辑）：可以删除开场问题；满 4 条后「添加」禁用并写明原因", () => {
  const form = fakeForm();
  form.draft.starters = ["1", "2", "3", "4"];
  const html = renderToStaticMarkup(h(BasicSection, { form, readOnly: false, data: {} as any, agentId: "agent_1" }));
  assert.match(html, /删除开场问题 1/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>.*?添加开场问题/);
  assert.match(html, /最多 4 条/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-editor.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/sections.ts'`。

- [ ] **Step 3：实现 `src/features/agents/sections.ts` 与 `src/features/agents/editor/readOnly.ts`**

```ts
// src/features/agents/sections.ts
/** 编辑器左栏的分区（spec §9.2）：顶部锚点点击滚动到分区，滚动时锚点跟随高亮。 */
export const SECTIONS = [
  { id: "basic", label: "基本信息" },
  { id: "prompt", label: "指令" },
  { id: "capabilities", label: "能力" },
  { id: "subagents", label: "子 Agent" },
  { id: "approvals", label: "审批" },
  { id: "memory", label: "记忆与资产" },
  { id: "runtime", label: "模型与运行" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

export const sectionLabel = (id: SectionId): string => SECTIONS.find((s) => s.id === id)!.label;
export const sectionDomId = (id: SectionId): string => `agent-section-${id}`;
/** 字段在页面上的 DOM id：点「保存」时滚动并聚焦到第一个出错的字段。starters.2 → agent-field-starters-2 */
export const fieldDomId = (field: string): string => `agent-field-${field.replace(/\./g, "-")}`;

/** 当前高亮的锚点：顶部已滚过视口上沿（留 offset 余量）的最后一个分区；滚到底时取最后一个。 */
export function activeSection(tops: { id: SectionId; top: number }[], scrollTop: number, atBottom: boolean, offset = 24): SectionId | null {
  if (!tops.length) return null;
  if (atBottom) return tops[tops.length - 1].id;
  let current = tops[0].id;
  for (const t of tops) if (t.top <= scrollTop + offset) current = t.id;
  return current;
}
```

```ts
// src/features/agents/editor/readOnly.ts
/**
 * 只读 ≠ 禁用（spec §9.7、§14.1 规则 3；沿用旧 AgentEditor.tsx:106-119 的做法）：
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

- [ ] **Step 4：实现 `src/features/agents/editor/FormField.tsx`**

```tsx
import type { ReactNode } from "react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fieldDomId, sectionDomId, type SectionId } from "../sections";

export type ControlA11y = { id: string; "aria-invalid"?: true; "aria-describedby"?: string };

/**
 * 表单行：标签用 for 关联控件（spec §17 第 16 条的要求同样适用于新编辑器）；
 * 有错误时错误替代说明文字出现在控件下方，并通过 aria-describedby 关联；counter 显示在右下角。
 */
export function FormField({
  field,
  label,
  help,
  error,
  counter,
  className,
  children,
}: {
  field: string;
  label: ReactNode;
  help?: ReactNode;
  error?: string;
  counter?: ReactNode;
  className?: string;
  children: (a11y: ControlA11y) => ReactNode;
}) {
  const id = fieldDomId(field);
  const note = error ? `${id}-error` : help ? `${id}-help` : undefined;
  const a11y: ControlA11y = { id, ...(error ? { "aria-invalid": true as const } : {}), ...(note ? { "aria-describedby": note } : {}) };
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

/** 左栏的一个分区：无衬线分区标题 + 一句说明。scroll-mt 让锚点跳转时标题不贴着顶边。 */
export function Section({ id, title, description, children }: { id: SectionId; title: string; description?: ReactNode; children: ReactNode }) {
  const dom = sectionDomId(id);
  return (
    <section id={dom} aria-labelledby={`${dom}-title`} className="scroll-mt-3 border-b border-divider py-6 last:border-0">
      <h2 id={`${dom}-title`} className="m-0 text-heading font-semibold text-ink">
        {title}
      </h2>
      {description && <p className="mt-1 mb-0 text-caption text-ink-3">{description}</p>}
      <div className="mt-4 flex flex-col gap-4">{children}</div>
    </section>
  );
}
```

- [ ] **Step 5：实现 `src/features/agents/editor/EditorHeader.tsx` 与 `SectionNav.tsx`**

```tsx
// src/features/agents/editor/EditorHeader.tsx
import { ArrowLeft, Copy, History, MoreHorizontal, Trash2 } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { formatTime } from "@/lib/format";
import { AgentStatusPill } from "../list/AgentCard";

/**
 * 编辑器页头（spec §9.1）：返回、头像、衬线名称、可点击切换的状态、上次保存、历史版本、保存（墨色）、⋯（复制、删除）。
 * 查看者：没有保存和 ⋯，状态只读（spec §9.7）。不用 Tooltip：要在 node 里做渲染测试。
 * 「保存」禁用时，原因写在外层 span 的 title 上：按钮带 disabled:pointer-events-none，悬停不到它自己的 title（spec §14.1 规则 2）。
 */
export function EditorHeader(p: {
  name: string;
  color: string;
  status: "draft" | "ready";
  isNew: boolean;
  canEdit: boolean;
  savedAt: number | null;
  saving: boolean;
  saveDisabledReason: string | null;
  onBack: () => void;
  onToggleStatus: () => void;
  onSave: () => void;
  onHistory?: () => void;
  onCopy?: () => void;
  /** 有未保存的更改时是"复制已保存的配置"（裁定 M2-23） */
  copyLabel: string;
  onDelete?: () => void;
  deleteBlockedReason?: string | null;
}) {
  const current = p.status === "ready" ? "就绪" : "草稿";
  const next = p.status === "ready" ? "草稿" : "就绪";
  return (
    <header aria-label="编辑器页头" className="flex h-14 shrink-0 items-center gap-2.5 border-b border-divider px-5">
      <Button variant="ghost" size="icon-sm" aria-label="返回 Agent 列表" onClick={p.onBack}>
        <ArrowLeft />
      </Button>
      <AgentAvatar color={p.color} size="sm" />
      <h1 className="m-0 min-w-0 truncate font-serif text-title-sm font-semibold text-ink">{p.name}</h1>
      {p.canEdit ? (
        <button
          type="button"
          onClick={p.onToggleStatus}
          aria-label={`状态：${current}，点击切换为${next}`}
          title={`点击切换为${next}，保存后生效`}
          className="shrink-0 rounded-full outline-none focus-visible:shadow-focus"
        >
          <AgentStatusPill status={p.status} />
        </button>
      ) : (
        <AgentStatusPill status={p.status} />
      )}
      <span className="shrink-0 text-caption text-ink-3">{p.savedAt ? `上次保存 ${formatTime(p.savedAt)}` : "尚未保存"}</span>
      <span className="ml-auto" />
      {p.onHistory && (
        <Button variant="ghost" size="sm" onClick={p.onHistory}>
          <History />
          历史版本
        </Button>
      )}
      {p.canEdit && (
        <span title={p.saveDisabledReason ?? undefined} className="inline-flex">
          <Button size="sm" onClick={p.onSave} disabled={p.saving || !!p.saveDisabledReason}>
            {p.saving && <Spinner label="保存中" />}
            保存
          </Button>
        </span>
      )}
      {p.canEdit && (p.onCopy || p.onDelete) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Agent 操作">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {p.onCopy && (
              <DropdownMenuItem onSelect={p.onCopy}>
                <Copy />
                {p.copyLabel}
              </DropdownMenuItem>
            )}
            {p.onDelete && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={!!p.deleteBlockedReason} onSelect={p.onDelete}>
                  <Trash2 />
                  <span className="flex flex-col">
                    <span>删除…</span>
                    {p.deleteBlockedReason && <span className="text-caption text-ink-3">{p.deleteBlockedReason}</span>}
                  </span>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </header>
  );
}
```

```tsx
// src/features/agents/editor/SectionNav.tsx
import { cn } from "@/lib/utils";
import type { SectionId } from "../sections";

/** 左栏顶部的分区锚点（spec §9.2）。当前分区用纸色加文字加重，不用强调色。 */
export function SectionNav({
  items,
  active,
  onJump,
}: {
  items: { id: SectionId; label: string; count?: number }[];
  active: SectionId;
  onJump: (id: SectionId) => void;
}) {
  return (
    <nav aria-label="配置分区" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-divider px-5 py-2">
      {items.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-current={active === s.id ? "true" : undefined}
          onClick={() => onJump(s.id)}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1 rounded-sm px-2.5 text-caption text-ink-3 outline-none transition-colors duration-120 hover:bg-hover hover:text-ink focus-visible:shadow-focus",
            active === s.id && "bg-selected font-medium text-ink hover:bg-selected",
          )}
        >
          {s.label}
          {s.count ? <span className="text-micro text-ink-4">{s.count}</span> : null}
        </button>
      ))}
    </nav>
  );
}
```

- [ ] **Step 6：实现 `src/features/agents/editor/BasicSections.tsx`**

```tsx
import { Plus, X } from "lucide-react";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, LIMITS } from "../model";
import { fieldDomId } from "../sections";
import { FormField, Section } from "./FormField";
import { readOnlyGuard } from "./readOnly";
import type { SectionProps } from "./useAgentForm";

// 字段名一律取自 FIELD_LABEL（冲突确认框、版本差异用的也是它）
const COLOR_OPTIONS = [
  { value: "blue", label: "蓝色" },
  { value: "violet", label: "紫色" },
  { value: "teal", label: "青色" },
];

/** 基本信息（spec §9.2）：名称、描述、标识颜色、开场问题。 */
export function BasicSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  return (
    <Section id="basic" title="基本信息">
      <FormField field="name" label={FIELD_LABEL.name} error={form.shown.name}>
        {(a) => (
          <Input
            {...a}
            value={d.name}
            maxLength={LIMITS.name}
            readOnly={readOnly}
            placeholder="例如：增长分析助手"
            onChange={(e) => form.set("name", e.target.value)}
            onBlur={() => form.touch("name")}
          />
        )}
      </FormField>
      <FormField field="description" label={FIELD_LABEL.description} help="用一句话说明它能完成什么任务。显示在 Agent 列表和首页。" error={form.shown.description}>
        {(a) => (
          <Textarea
            {...a}
            rows={2}
            value={d.description}
            maxLength={LIMITS.description}
            readOnly={readOnly}
            placeholder="分析业务数据，给出可执行的增长建议"
            onChange={(e) => form.set("description", e.target.value)}
            onBlur={() => form.touch("description")}
          />
        )}
      </FormField>
      <div className="flex flex-col gap-1.5">
        <span id="agent-color-label" className="text-ui font-medium text-ink">
          {FIELD_LABEL.color}
        </span>
        <div role="radiogroup" aria-labelledby="agent-color-label" className="flex gap-2">
          {COLOR_OPTIONS.map((c) => {
            const on = d.color === c.value;
            return (
              <button
                key={c.value}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={c.label}
                onClick={() => form.set("color", c.value)}
                {...guard}
                className={cn(
                  "rounded-md p-0.5 outline-none transition-shadow duration-120 focus-visible:shadow-focus",
                  on ? "ring-2 ring-ink" : "ring-1 ring-border-strong",
                )}
              >
                <AgentAvatar color={c.value} size="md" />
              </button>
            );
          })}
        </div>
      </div>
      <StartersEditor form={form} readOnly={readOnly} />
    </Section>
  );
}

/** 开场问题（spec §9.2、§15.1）：可以添加或删除，最多 4 条，每条不超过 120 字。空行保存时丢掉。 */
function StartersEditor({ form, readOnly }: Pick<SectionProps, "form" | "readOnly">) {
  const list = form.draft.starters;
  const full = list.length >= LIMITS.starters;
  const update = (i: number, v: string) => form.set("starters", list.map((s, j) => (j === i ? v : s)));
  return (
    <div id={fieldDomId("starters")} tabIndex={-1} className="flex flex-col gap-2 outline-none">
      <span className="text-ui font-medium text-ink">{FIELD_LABEL.starters}</span>
      {list.map((s, i) => {
        const field = `starters.${i}`;
        const err = form.shown[field];
        return (
          <div key={i} className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Input
                id={fieldDomId(field)}
                value={s}
                maxLength={LIMITS.starter}
                readOnly={readOnly}
                aria-label={`开场问题 ${i + 1}`}
                aria-invalid={err ? true : undefined}
                aria-describedby={err ? `${fieldDomId(field)}-error` : undefined}
                placeholder="例如：诊断本周落地页的转化漏斗"
                onChange={(e) => update(i, e.target.value)}
                onBlur={() => form.touch(field)}
              />
              {err && <FieldError id={`${fieldDomId(field)}-error`}>{err}</FieldError>}
            </div>
            {!readOnly && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="mt-0.5"
                aria-label={`删除开场问题 ${i + 1}`}
                onClick={() => form.set("starters", list.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {list.length === 0 && <p className="m-0 text-caption text-ink-3">{readOnly ? "没有配置开场问题。" : "还没有开场问题。"}</p>}
      {form.shown.starters && <FieldError>{form.shown.starters}</FieldError>}
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" disabled={full} onClick={() => form.set("starters", [...list, ""])}>
            <Plus />
            添加开场问题
          </Button>
          {full && <span className="text-caption text-ink-3">最多 4 条</span>}
        </div>
      )}
      <FieldDescription>显示在首页输入框下方，点一下就填进输入框，不会直接发送。每条不超过 120 字。</FieldDescription>
    </div>
  );
}

/** 指令（spec §9.2）：系统提示词，等宽大输入框，右下角字数，上限 40000。 */
export function PromptSection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  return (
    <Section id="prompt" title="指令" description="说明职责、工作步骤、输出要求和边界。详细方法放进 Skill，外部操作交给工具；技能正文在运行时按需加载。">
      <FormField field="prompt" label={FIELD_LABEL.prompt} error={form.shown.prompt} counter={`${d.prompt.length} / ${LIMITS.prompt}`}>
        {(a) => (
          <Textarea
            {...a}
            rows={16}
            value={d.prompt}
            maxLength={LIMITS.prompt}
            readOnly={readOnly}
            className="min-h-80 font-mono text-caption"
            onChange={(e) => form.set("prompt", e.target.value)}
            onBlur={() => form.touch("prompt")}
          />
        )}
      </FormField>
    </Section>
  );
}
```

- [ ] **Step 7：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-editor.test.ts`
Expected：10 个用例全部 PASS。

- [ ] **Step 8：实现 `src/features/agents/editor/useAgentForm.ts`**

```ts
/**
 * 编辑器的表单状态（spec §9.4、§9.5，裁定 M2-2）。
 * - base：表单打开或上次合并 / 保存时的服务端版本；draft：正在编辑的内容；dirty = isDirty(base, draft)。
 * - 别处保存了新版本（另一个标签页、调试栏里勾"以后自动允许"、回滚……）：bootstrap 刷新后 original.updatedAt 变了，
 *   就用 rebaseDraft 合并进来；两边都改了的字段记下来，保存时再问。合并改到了本地没改过的字段时提示一句
 *   "已载入别处保存的新版本"（只动了免审批白名单的不提示）。
 * - 保存前先 GET 一次最新版本复查 updatedAt（bootstrap 可能还没刷新）。发现新版本时，同时拉最新的资源表：
 *   新版本可能引用了别处刚建的资源，校验和剔除失效引用都要用同一时刻的资源表（裁定 M2-2、M2-3）。
 *   仍有冲突就问"覆盖别处的修改？"。
 * - 这个文件会 import @/api，不能在 node 测试里加载；纯逻辑都在 ../model 与 ../merge 里测。
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { conflictLabels, rebaseDraft } from "../merge";
import {
  draftFromResource,
  firstErrorField,
  isDirty,
  newAgentDraft,
  sameValue,
  toSavePayload,
  validateAgent,
  visibleErrors,
  type AgentDraft,
  type DraftKey,
} from "../model";

/** 合并取了别处的新值、且不只是免审批白名单（调试栏里勾"以后自动允许"会频繁触发，不打扰）时才提示 */
const worthAnnouncing = (adopted: DraftKey[]) => adopted.some((k) => k !== "autoApprove");

export function useAgentForm({
  original,
  isNew,
  resources,
  refresh,
  askOverwrite,
  onInvalid,
}: {
  original: Resource<AgentConfig> | undefined;
  isNew: boolean;
  resources: Resource[];
  refresh: () => Promise<void>;
  /** 保存前发现别处也改了同一批字段：返回 true 继续保存（覆盖），false 取消 */
  askOverwrite: (keys: DraftKey[]) => Promise<boolean>;
  /** 校验没过：页面滚动并聚焦到这个字段 */
  onInvalid: (field: string) => void;
}) {
  const [base, setBase] = useState<AgentDraft>(() => (original ? draftFromResource(original) : newAgentDraft()));
  const [draft, setDraft] = useState<AgentDraft>(base);
  const [stamp, setStamp] = useState<number | null>(original?.updatedAt ?? null);
  const [conflicts, setConflicts] = useState<DraftKey[]>([]);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);

  const latestStamp = original?.updatedAt ?? null;
  useEffect(() => {
    if (!original || latestStamp === stamp) return;
    const latest = draftFromResource(original);
    const r = rebaseDraft(base, draft, latest);
    setBase(latest);
    setDraft(r.draft);
    setStamp(latestStamp);
    if (r.conflicts.length) {
      setConflicts((c) => [...new Set([...c, ...r.conflicts])]);
      toast.warning(`这个 Agent 在别处保存了新版本。你改过的${conflictLabels(r.conflicts)}保留了你的内容，其余字段已更新为最新。`);
    } else if (worthAnnouncing(r.adopted)) toast.info("已载入别处保存的新版本");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在服务端版本变化时合并一次
  }, [latestStamp]);

  const dirty = isDirty(base, draft);
  const errors = validateAgent(draft, { resources });
  const shown = visibleErrors(errors, touched, submitted);

  const set = <K extends DraftKey>(key: K, value: AgentDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set([...t, field])));

  /** 保存成功返回服务端的新资源；校验没过、用户取消覆盖、请求失败都返回 null（失败时已经 toast）。 */
  const save = async (): Promise<Resource<AgentConfig> | null> => {
    if (saving || (!isNew && !original)) return null;
    setSubmitted(true);
    // 已有 Agent 先不查模型连接是否还在：本页的资源表可能比表单里的 providerId 旧（上一次复查合并进来的新连接），
    // 那一项等拿到最新资源表后再查，免得把保存误挡住
    const first = firstErrorField(validateAgent(draft, original ? {} : { resources }));
    if (first) {
      onInvalid(first);
      return null;
    }
    setSaving(true);
    try {
      let toSave = draft;
      let saveResources = resources;
      if (original) {
        const fresh = await api<Resource<AgentConfig>>(`/resources/${original.id}`);
        let serverBase = base;
        let pending = conflicts;
        if (fresh.updatedAt !== stamp) {
          // 别处保存过：新版本可能引用了本页 bootstrap 里还没有的资源（别处新建并绑定的），
          // 剔除失效引用要用同一时刻的资源表（GET /resources 与 bootstrap 的 resources 同源，server/api.ts:476-477）
          saveResources = await api<Resource[]>("/resources");
          serverBase = draftFromResource(fresh);
          const r = rebaseDraft(base, draft, serverBase);
          toSave = r.draft;
          pending = [...pending, ...r.conflicts];
          setBase(serverBase);
          setDraft(r.draft);
          setStamp(fresh.updatedAt);
          if (!r.conflicts.length && worthAnnouncing(r.adopted)) toast.info("已载入别处保存的新版本");
          // 页面上的资源表也跟上，否则表单会按旧表把新连接标成"已删除"
          void refresh().catch(() => {});
        }
        const invalid = firstErrorField(validateAgent(toSave, { resources: saveResources }));
        if (invalid) {
          onInvalid(invalid);
          return null;
        }
        // 用户已经把冲突字段改成和服务端一样的，就不再算冲突
        const unresolved = [...new Set(pending)].filter((k) => !sameValue(k, toSave[k], serverBase[k]));
        if (unresolved.length && !(await askOverwrite(unresolved))) {
          setConflicts(unresolved);
          return null;
        }
      }
      const body = { kind: "agent", ...toSavePayload(toSave, saveResources) };
      const saved = original
        ? await put<Resource<AgentConfig>>(`/resources/${original.id}`, body)
        : await post<Resource<AgentConfig>>("/resources", body);
      const next = draftFromResource(saved);
      setBase(next);
      // 请求进行中用户又改了：保留新改的内容（它相对新的 base 仍是未保存的更改）
      setDraft((d) => (isDirty(toSave, d) ? d : next));
      setStamp(saved.updatedAt);
      setConflicts([]);
      setSubmitted(false);
      setTouched(new Set());
      toast.success("Agent 已保存");
      await refresh().catch(() => {});
      return saved;
    } catch (e) {
      toast.error(`保存 Agent 失败：${(e as Error).message}，请检查填写内容后重试`);
      // 404 多半是引用的资源刚在别处被删了：刷新资源表，下一次保存就能把它当作失效引用去掉
      if ((e as { status?: number }).status === 404) void refresh().catch(() => {});
      return null;
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setDraft(base);
    setConflicts([]);
    setSubmitted(false);
    setTouched(new Set());
  };
  /** 用一份新的表单内容替换（历史版本"载入到编辑器"），不改 base，所以会出现未保存更改。 */
  const replaceDraft = (d: AgentDraft) => {
    setDraft(d);
    setSubmitted(false);
  };
  /** 以服务端返回的资源为准重置（回滚之后）。 */
  const resetTo = (r: Resource<AgentConfig>) => {
    const n = draftFromResource(r);
    setBase(n);
    setDraft(n);
    setStamp(r.updatedAt);
    setConflicts([]);
    setSubmitted(false);
    setTouched(new Set());
  };

  return { draft, dirty, canSave: isNew || dirty, errors, shown, saving, set, touch, save, discard, replaceDraft, resetTo };
}

export type AgentForm = ReturnType<typeof useAgentForm>;
export type SectionProps = { form: AgentForm; readOnly: boolean; data: Bootstrap; agentId: string };
```

- [ ] **Step 9：实现 `src/features/agents/editor/EditorDialogs.tsx`**

```tsx
import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { conflictLabels } from "../merge";
import type { DraftKey } from "../model";

/** "覆盖别处的修改？"（裁定 M2-2）：ask 返回一个 Promise，用户点「仍然保存」为 true，取消或关闭为 false。 */
export function useOverwriteConfirm() {
  const [pending, setPending] = useState<{ keys: DraftKey[]; resolve: (ok: boolean) => void } | null>(null);
  // 关闭动画期间 pending 已经是 null，正文要继续显示刚才的字段
  const lastKeys = useRef<DraftKey[]>([]);
  if (pending) lastKeys.current = pending.keys;
  const ask = (keys: DraftKey[]) => new Promise<boolean>((resolve) => setPending({ keys, resolve }));
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => {
        pending?.resolve(false);
        setPending(null);
      }}
      title="覆盖别处的修改？"
      description={`你编辑期间，${conflictLabels(lastKeys.current)}在别处（另一个标签页或其他成员）也被修改并保存了。继续保存会用你的内容覆盖这些字段；其余字段已经合并了最新的值。`}
      confirmLabel="仍然保存"
      tone="primary"
      onConfirm={async () => {
        pending?.resolve(true);
      }}
    />
  );
  return { ask, dialog };
}
```

`ConfirmDialog` 成功后会调 `onClose`：这时 Promise 已经以 `true` 兑现，再 `resolve(false)` 不起作用。

- [ ] **Step 10：在 `src/app/useRoute.ts` 里新增 `replaceRoute`**

在 `go` 函数之后加入：

```ts
/**
 * 就地换成另一个路由，不留历史记录（新建 Agent 保存后，#/agents/new 换成 #/agents/<id>）。
 * 只改 hash 的 location.replace 会触发 hashchange（m2-facts §8.2 实测）。不经过离开拦截（Task 6）。
 */
export function replaceRoute(route: Route) {
  location.replace(toHash(route));
}
```

- [ ] **Step 11：实现 `src/features/agents/editor/AgentEditorPage.tsx`**

```tsx
import { Fragment, useRef, useState, type ReactNode } from "react";
import { Bot, Eye, TriangleAlert } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { canEdit as canEditRole } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { useAgentActions } from "../agentActions";
import { deleteBlockedReason } from "../listModel";
import { activeSection, fieldDomId, sectionDomId, sectionLabel, type SectionId } from "../sections";
import { BasicSection, PromptSection } from "./BasicSections";
import { useOverwriteConfirm } from "./EditorDialogs";
import { EditorHeader } from "./EditorHeader";
import { SectionNav } from "./SectionNav";
import { useAgentForm, type SectionProps } from "./useAgentForm";

const motion = (): ScrollBehavior => (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");

/** 点「保存」时校验没过：滚动到第一个出错的字段并聚焦（spec §9.5）。 */
function focusField(field: string) {
  const el = document.getElementById(fieldDomId(field));
  if (!el) return;
  el.scrollIntoView({ block: "center", behavior: motion() });
  el.focus({ preventScroll: true });
}

/** Agent 编辑器（spec §9）：左边配置。右栏调试对话在 Task 8 接入。 */
export function AgentEditorPage({ data, agentId, refresh }: { data: Bootstrap; agentId: string; refresh: () => Promise<void> }) {
  const isNew = agentId === "new";
  const canEdit = canEditRole(data.workspace.role);
  const original = data.resources.find((r) => r.id === agentId && r.kind === "agent") as Resource<AgentConfig> | undefined;
  // 打开时还在、之后从 bootstrap 里消失：在别处被删了。保留表单内容，但不能再保存
  const everLoaded = useRef(!!original);
  if (original) everLoaded.current = true;
  const removed = !isNew && !original && everLoaded.current;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<SectionId>("basic");
  const overwrite = useOverwriteConfirm();
  const form = useAgentForm({ original, isNew, resources: data.resources, refresh, askOverwrite: overwrite.ask, onInvalid: focusField });
  const actions = useAgentActions({ data, refresh, onDeleted: () => go({ name: "agents" }) });

  const saveAgent = async (): Promise<Resource<AgentConfig> | null> => {
    const saved = await form.save();
    if (saved && isNew) {
      replaceRoute({ name: "agent", agentId: saved.id });
      return null;
    }
    return saved;
  };

  const props: SectionProps = { form, readOnly: !canEdit, data, agentId };
  const d = form.draft;
  const sections: { id: SectionId; count?: number; node: ReactNode }[] = [
    { id: "basic", node: <BasicSection {...props} /> },
    { id: "prompt", node: <PromptSection {...props} /> },
  ];

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const tops = sections.map((s) => ({ id: s.id, top: document.getElementById(sectionDomId(s.id))?.offsetTop ?? 0 }));
    const next = activeSection(tops, el.scrollTop, el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
    if (next) setActive(next);
  };
  const jump = (id: SectionId) => {
    document.getElementById(sectionDomId(id))?.scrollIntoView({ behavior: motion(), block: "start" });
    setActive(id);
  };

  if (isNew && !canEdit)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title="查看者无法新建 Agent"
          description="需要新建请联系工作空间的所有者或编辑者。"
          action={
            <Button variant="secondary" onClick={() => go({ name: "agents" })}>
              返回 Agent 列表
            </Button>
          }
        />
      </div>
    );
  if (!isNew && !original && !everLoaded.current)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title="Agent 不存在"
          description="它可能已被移除。"
          action={<Button onClick={() => go({ name: "agents" })}>返回 Agent 列表</Button>}
        />
      </div>
    );

  const title = d.name.trim() || (isNew ? "新建 Agent" : "未命名 Agent");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={title}
        color={d.color}
        status={d.status}
        isNew={isNew}
        canEdit={canEdit}
        savedAt={original?.updatedAt ?? null}
        saving={form.saving}
        saveDisabledReason={removed ? "这个 Agent 已被删除，无法保存" : form.canSave ? null : "没有需要保存的更改"}
        onBack={() => go({ name: "agents" })}
        onToggleStatus={() => form.set("status", d.status === "ready" ? "draft" : "ready")}
        onSave={() => void saveAgent()}
        onCopy={original ? () => void actions.copy(original) : undefined}
        copyLabel={form.dirty ? "复制已保存的配置" : "复制"}
        onDelete={original ? () => actions.askDelete(original) : undefined}
        deleteBlockedReason={original ? deleteBlockedReason(original.id, data.sessions) : null}
      />
      {!canEdit && (
        <p role="note" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
          <Eye aria-hidden className="size-4 shrink-0 text-ink-3" />
          你是查看者：可以查看全部配置，但不能修改。需要编辑请联系工作空间所有者。
        </p>
      )}
      {removed && (
        <p role="alert" className="mx-5 mt-3 mb-0 flex items-center gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          这个 Agent 已在别处被删除。表单里的内容还在，但已经无法保存。
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <section aria-label="Agent 配置" className="relative flex min-w-0 flex-1 flex-col">
          <SectionNav items={sections.map((s) => ({ id: s.id, label: sectionLabel(s.id), count: s.count }))} active={active} onJump={jump} />
          <div ref={scrollRef} onScroll={onScroll} className="relative min-h-0 flex-1 overflow-y-auto px-6 pb-24">
            <div className="mx-auto w-full max-w-[680px]">
              {sections.map((s) => (
                <Fragment key={s.id}>{s.node}</Fragment>
              ))}
            </div>
          </div>
        </section>
      </div>
      {overwrite.dialog}
      {actions.dialogs}
    </div>
  );
}
```

- [ ] **Step 12：修改 `src/app/RouteView.tsx`，`agent` 路由改用新页面**

把 `case "agent":` 分支整段换成：

```tsx
    case "agent":
      return <AgentEditorPage key={route.agentId} data={data} agentId={route.agentId} refresh={refresh} />;
```

文件顶部加 `import { AgentEditorPage } from "@/features/agents/editor/AgentEditorPage";`，删掉 `import AgentEditor from "@/components/AgentEditor";`。`start` prop 这时已经没有页面在用，留到 Task 9 一起删。

- [ ] **Step 13：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 2 多 10 个测试；`AgentEditorPage.tsx` 少于 400 行。

- [ ] **Step 14：浏览器实跑**

存为 `/tmp/m2-browser/t3.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t3", 3344, async ({ page, context, base, api, shot, check, watch, becomeViewer, seedAgent, headerSave }) => {
  const seed = await seedAgent();
  const open = async (p, id) => {
    await p.goto(base + `/#/agents/${id}`);
    await p.getByRole("heading", { name: "基本信息" }).waitFor();
  };
  // 限定在页头：Task 6 之后浮条上还有一个「保存」，Task 10 重跑这个脚本时不能靠名字区分
  const saveBtn = (p = page) => headerSave(p);
  /** 页头「保存」回到禁用 = 刚才那次保存已经完成、表单干净了 */
  const savedAndClean = (p = page) =>
    p.waitForFunction(() => [...document.querySelectorAll('header[aria-label="编辑器页头"] button')].some((b) => b.textContent?.trim() === "保存" && b.disabled));
  await open(page, seed.id);
  check(await page.getByRole("heading", { level: 1, name: "落地页诊断助手" }).isVisible(), "页头显示 Agent 名称");
  check(await page.getByText(/^上次保存 /).isVisible(), "页头显示上次保存时间");
  check(await saveBtn().isDisabled(), "没有改动时「保存」禁用（裁定 M2-6）");
  check(await page.getByText(/ \/ 40000$/).isVisible(), "提示词右下角显示字数");
  await shot("编辑器");

  // 校验：清空名称点保存 → 聚焦到名称、显示错误
  await page.getByLabel("名称", { exact: true }).fill("");
  await saveBtn().click();
  await page.getByText("请输入 Agent 名称").waitFor();
  check((await page.evaluate(() => document.activeElement?.id)) === "agent-field-name", "焦点落在第一个出错的字段");
  await shot("校验-名称为空");

  // 改名、开场问题、状态，保存后刷新仍在
  await page.getByLabel("名称", { exact: true }).fill("落地页诊断助手 Pro");
  check(await page.getByRole("heading", { level: 1, name: "落地页诊断助手 Pro" }).isVisible(), "页头名称随输入更新");
  await page.getByRole("button", { name: "添加开场问题", exact: true }).click();
  await page.getByLabel("开场问题 3").fill("按渠道拆解转化率");
  await page.getByRole("button", { name: "添加开场问题", exact: true }).click();
  check(await page.getByRole("button", { name: "添加开场问题", exact: true }).isDisabled(), "满 4 条后「添加开场问题」禁用");
  await page.getByRole("button", { name: "删除开场问题 4" }).click();
  await page.getByRole("button", { name: /^状态：就绪/ }).click();
  await saveBtn().click();
  await page.getByText("Agent 已保存").waitFor();
  const saved = (await api("GET", `/resources/${seed.id}`)).body;
  check(
    saved.name === "落地页诊断助手 Pro" && saved.data.starters.length === 3 && saved.data.status === "draft",
    `保存内容正确（${JSON.stringify({ name: saved.name, starters: saved.data.starters, status: saved.data.status })}）`,
  );
  await page.reload();
  await page.getByRole("heading", { level: 1, name: "落地页诊断助手 Pro" }).waitFor();
  await shot("保存后刷新");

  // 两个标签页同时编辑（Review Focus 2）
  const other = await context.newPage();
  watch(other);
  await open(other, seed.id);
  await other.getByLabel("描述", { exact: true }).fill("B 标签页写的描述");
  await saveBtn(other).click();
  await other.getByText("Agent 已保存").waitFor();
  await page.getByLabel("描述", { exact: true }).fill("A 标签页写的描述");
  await saveBtn().click();
  const dlg = page.getByRole("alertdialog");
  await dlg.getByText("覆盖别处的修改？").waitFor();
  check(await dlg.getByText(/「描述」/).isVisible(), "冲突确认写明是哪个字段");
  await shot("冲突确认");
  await dlg.getByRole("button", { name: "取消", exact: true }).click();
  check((await api("GET", `/resources/${seed.id}`)).body.data.description === "B 标签页写的描述", "取消后没有覆盖 B 的描述");
  await other.getByText("Agent 已保存").waitFor({ state: "detached", timeout: 10000 });
  await other.getByLabel("系统提示词").fill("B 改的提示词");
  await saveBtn(other).click();
  await other.getByText("Agent 已保存").waitFor();
  await page.getByLabel("描述", { exact: true }).fill("B 标签页写的描述");
  await page.getByLabel("名称", { exact: true }).fill("A 改的名字");
  await saveBtn().click();
  await page.getByText("Agent 已保存").waitFor();
  const merged = (await api("GET", `/resources/${seed.id}`)).body;
  check(merged.name === "A 改的名字" && merged.data.prompt === "B 改的提示词", `没冲突的字段自动合并（名称=${merged.name}，提示词=${merged.data.prompt.slice(0, 8)}）`);
  await other.close();

  // 别处新建并绑定的工具：本页的 bootstrap 里还没有它，保存时不能被当成"已删除"剔掉（C1，裁定 M2-2/M2-3）
  await savedAndClean();
  const newTool = (
    await api("POST", "/resources", {
      kind: "tool",
      name: "别处新建的工具",
      data: { description: "d", type: "builtin", builtin: "current_time", schema: { type: "object", properties: {} } },
    })
  ).body;
  const cur = (await api("GET", `/resources/${seed.id}`)).body;
  await api("PUT", `/resources/${seed.id}`, { kind: "agent", name: cur.name, data: { ...cur.data, toolIds: [...cur.data.toolIds, newTool.id] } });
  await page.getByLabel("描述", { exact: true }).fill("只改描述");
  await saveBtn().click();
  await page.getByText("已载入别处保存的新版本").waitFor();
  await savedAndClean();
  const kept = (await api("GET", `/resources/${seed.id}`)).body;
  check(kept.data.toolIds.includes(newTool.id) && kept.data.description === "只改描述", "别处新绑定的工具在保存后仍在，本地的描述也存上了");

  // 有未保存的更改时，⋯ 里的复制写明复制的是已保存的配置（裁定 M2-23）
  await page.getByLabel("描述", { exact: true }).fill("还没保存的描述");
  await page.getByRole("button", { name: "Agent 操作", exact: true }).click();
  check(await page.getByRole("menuitem", { name: "复制已保存的配置" }).isVisible(), "⋯ 菜单写明「复制已保存的配置」");
  await page.keyboard.press("Escape");
  // 改回已保存的值，表单恢复干净（Task 6 之后重跑时，下面的跳转才不会被离开确认拦下）
  await page.getByLabel("描述", { exact: true }).fill("只改描述");

  // 新建：保存后地址换成新 id，不留 #/agents/new 这条历史（裁定 M2-12）
  await page.goto(base + "/#/agents");
  await page.goto(base + "/#/agents/new");
  await page.getByRole("heading", { level: 1, name: "新建 Agent" }).waitFor();
  check(await page.getByText("尚未保存").isVisible(), "新建时显示「尚未保存」");
  await page.getByLabel("名称", { exact: true }).fill("走查新建");
  await saveBtn().click();
  await page.waitForURL(/#\/agents\/agent_/);
  await page.getByText(/^上次保存 /).waitFor();
  await page.goBack();
  await page.waitForURL(/#\/agents$/);
  await page.goForward();
  await page.getByRole("heading", { level: 1, name: "走查新建" }).waitFor();

  // ⋯ 删除 → 回到列表并提示
  await page.getByRole("button", { name: "Agent 操作", exact: true }).click();
  await page.getByRole("menuitem", { name: /删除/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "确认删除", exact: true }).click();
  await page.waitForURL(/#\/agents$/);
  await page.getByText("Agent 已删除").waitFor();

  // 找不到
  await page.goto(base + "/#/agents/agent_nope");
  await page.getByText("Agent 不存在").waitFor();
  await shot("不存在");

  // 查看者（Review Focus 4）
  await becomeViewer();
  await open(page, seed.id);
  await page.getByText(/你是查看者/).waitFor();
  check((await saveBtn().count()) === 0, "查看者看不到「保存」");
  check((await page.getByRole("button", { name: "Agent 操作" }).count()) === 0, "查看者看不到 ⋯");
  const blue = page.getByRole("radio", { name: "蓝色" });
  const teal = page.getByRole("radio", { name: "青色" });
  await teal.focus();
  await page.keyboard.press("Space");
  await teal.click({ force: true });
  check((await teal.getAttribute("aria-checked")) === "false" && (await blue.getAttribute("aria-checked")) === "true", "查看者用鼠标和空格键都改不了颜色");
  await teal.focus();
  await page.keyboard.press("Tab");
  check(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") !== "青色"), "Tab 能离开受保护的控件（裁定 M2-9）");
  check((await page.getByLabel("名称", { exact: true }).getAttribute("readonly")) !== null, "名称输入框只读");
  const opacity = await teal.evaluate((el) => getComputedStyle(el).opacity);
  check(opacity === "1", `受保护的控件不置灰（opacity=${opacity}）`);
  await shot("查看者");
});
```

Run: `npm run build && node /tmp/m2-browser/t3.mjs`
Expected：最后一行"全部通过"。

- [ ] **Step 15：提交**

```bash
FILES="src/features/agents/sections.ts src/features/agents/editor/readOnly.ts src/features/agents/editor/FormField.tsx src/features/agents/editor/useAgentForm.ts src/features/agents/editor/EditorDialogs.tsx src/features/agents/editor/EditorHeader.tsx src/features/agents/editor/SectionNav.tsx src/features/agents/editor/BasicSections.tsx src/features/agents/editor/AgentEditorPage.tsx src/app/useRoute.ts src/app/RouteView.tsx tests/agent-editor.test.ts"
git add $FILES
git commit -m "feat(agents): 新 Agent 编辑器骨架——页头、分区锚点、基本信息与指令、保存前复查与冲突确认、查看者只读，接入 #/agents/:id

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 4：能力、子 Agent、审批三个分区

**Files:**
- Create: `src/features/agents/capabilities.ts`, `src/features/agents/editor/CapabilitySections.tsx`
- Modify: `src/features/agents/editor/AgentEditorPage.tsx`（加入三个分区）
- Test: `tests/agent-capabilities.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `LIMITS`、`danglingRefs`、`IdListKey`；Task 3 的 `Section`、`readOnlyGuard`、`fieldDomId`、`SectionProps`、`AgentForm`；M1 的 `useToolLabeler`（`src/features/conversation/useToolLabeler.ts`）。
- Produces：
  - `capabilities.ts`：`toggleId(list, id)`、`limitReason(key, selected, id): string | null`、`danglingText(key, n)`、`type McpState = { tone; label; unavailable }`、`mcpState(mcp)`、`MCP_UNAVAILABLE_HINT`、`mcpToolsText(mcp)`、`toolTags(tool): { typeLabel; disabled; approval }`；
  - `CapabilitySections.tsx`：`CapabilitySection`、`SubAgentSection`、`ApprovalSection`（都接收 `SectionProps`）。

- [ ] **Step 1：写失败测试 `tests/agent-capabilities.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { danglingText, limitReason, mcpState, mcpToolsText, toggleId, toolTags } from "../src/features/agents/capabilities.ts";
import { ApprovalSection, CapabilitySection } from "../src/features/agents/editor/CapabilitySections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

const mcp = (data: any, hasSecret = false) => ({ id: "mcp_1", kind: "mcp", name: "ads-mcp", data, hasSecret }) as any;

test("toggleId：没选就加到末尾，选了就去掉", () => {
  assert.deepEqual(toggleId(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleId(["a", "b"], "a"), ["b"]);
});

test("limitReason：达到上限后，没勾选的项给出原因，已勾选的项不受影响（spec §9.2）", () => {
  const full = Array.from({ length: 5 }, (_, i) => `agent_${i}`);
  assert.equal(limitReason("subAgentIds", full, "agent_9"), "最多选 5 个子 Agent");
  assert.equal(limitReason("subAgentIds", full, "agent_0"), null);
  assert.equal(limitReason("mcpIds", ["m"], "x"), null);
  assert.equal(limitReason("skillIds", Array(30).fill("s"), "x"), "最多选 30 个 Skill");
  assert.equal(limitReason("mcpIds", Array(10).fill("m"), "x"), "最多选 10 个 MCP 服务");
});

test("mcpState：待授权 > 连接失败 > 已连接 > 未验证；待授权和连接失败都算当前不可用", () => {
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" })), { tone: "warn", label: "待授权", unavailable: true });
  assert.deepEqual(mcpState(mcp({ auth: "oauth", status: "error" }, true)), { tone: "err", label: "连接失败", unavailable: true });
  assert.deepEqual(mcpState(mcp({ auth: "bearer", status: "connected" })), { tone: "ok", label: "已连接", unavailable: false });
  assert.deepEqual(mcpState(mcp({ auth: "bearer", status: "unverified" })), { tone: "neutral", label: "未验证", unavailable: false });
  assert.equal(mcpToolsText(mcp({ tools: [{ name: "a" }, { name: "b" }], enabledTools: ["a"] })), "1/2 个工具已选");
  assert.equal(mcpToolsText(mcp({})), "0/0 个工具已选");
});

test("toolTags：类型标签、已停用、调用前确认", () => {
  assert.deepEqual(toolTags({ data: { type: "builtin", approval: true, enabled: false } } as any), { typeLabel: "内置工具", disabled: true, approval: true });
  assert.deepEqual(toolTags({ data: { type: "http", method: "GET", approval: false } } as any), { typeLabel: "GET API", disabled: false, approval: false });
});

test("danglingText：写明有几个已删除的引用、保存时会移除", () => {
  assert.equal(danglingText("subAgentIds", 1), "配置里还有 1 个已删除的子 Agent，保存时会自动移除。");
  assert.equal(danglingText("skillIds", 2), "配置里还有 2 个已删除的 Skill，保存时会自动移除。");
});

const data = {
  resources: [
    { id: "skill_1", kind: "skill", name: "landing-page-diagnosis", data: { version: "1.0", description: "诊断落地页", files: [{ path: "SKILL.md" }] } },
    { id: "tool_1", kind: "tool", name: "示例营销指标", data: { type: "builtin", approval: true, enabled: false, description: "演示指标" } },
    { id: "mcp_1", kind: "mcp", name: "ads-mcp", data: { auth: "bearer", status: "error", tools: [], enabledTools: [] }, hasSecret: true },
  ],
  sessions: [],
  runs: [],
} as any;
const form = (over: any = {}) =>
  ({
    draft: draftFromConfig("A", { prompt: "p", skillIds: ["skill_1"], toolIds: ["tool_1"], mcpIds: ["mcp_1"], ...over }),
    shown: {},
    set() {},
    touch() {},
  }) as any;

test("CapabilitySection：Skill 显示版本和文件数；停用的工具标「已停用」但仍可勾选；勾了不可用的 MCP 给出提示", () => {
  const html = renderToStaticMarkup(h(CapabilitySection, { form: form(), readOnly: false, data, agentId: "a" }));
  assert.match(html, /v1\.0/);
  assert.match(html, /1 个文件 · 按需加载/);
  assert.match(html, /已停用/);
  assert.match(html, /调用前确认/);
  assert.match(html, /连接失败/);
  assert.match(html, /这个服务当前不可用，Agent 运行时会调不到它/);
  const toolBox = html.match(/<button[^>]*aria-label="示例营销指标"[^>]*>/)?.[0] ?? "";
  assert.ok(toolBox, "找得到工具的勾选框");
  assert.doesNotMatch(toolBox, /\sdisabled=""/);
});

test("CapabilitySection（查看者）：勾选框只读不禁用", () => {
  const html = renderToStaticMarkup(h(CapabilitySection, { form: form(), readOnly: true, data, agentId: "a" }));
  const boxes = html.match(/<button[^>]*role="checkbox"[^>]*>/g) ?? [];
  assert.equal(boxes.length, 3);
  for (const b of boxes) {
    assert.match(b, /aria-disabled="true"/);
    assert.doesNotMatch(b, /\sdisabled=""/);
  }
});

test("ApprovalSection：白名单显示可读名称和原始名，说明只能在审批卡上添加；查看者没有「恢复询问」", () => {
  const f = form({ autoApprove: ["tool_tool_1"] });
  const editor = renderToStaticMarkup(h(ApprovalSection, { form: f, readOnly: false, data, agentId: "a" }));
  assert.match(editor, /示例营销指标/);
  assert.match(editor, /tool_tool_1/);
  assert.match(editor, /恢复询问/);
  assert.match(editor, /白名单只能在会话的审批卡上勾选「以后自动允许」来添加/);
  const viewer = renderToStaticMarkup(h(ApprovalSection, { form: f, readOnly: true, data, agentId: "a" }));
  assert.doesNotMatch(viewer, /恢复询问/);
});
```

（`tool_tool_1` 是资源 id `tool_1` 的工具在运行时的内部名：`"tool_" + id.slice(-12)`，见 m1-facts §3.2。）

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-capabilities.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/capabilities.ts'`。

- [ ] **Step 3：实现 `src/features/agents/capabilities.ts`**

```ts
/** 编辑器"能力""子 Agent"分区的纯函数（spec §9.2）。 */
import type { Resource } from "../../../shared/types";
import type { Tone } from "@/components/StatusPill";
import { LIMITS, type IdListKey } from "./model";

// 以拉丁字母开头的名词前面带一个空格："最多选 30 个 Skill"、"已删除的 Skill"
const NOUN: Record<IdListKey, string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent" };

export const toggleId = (list: string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

/** 达到上限后，没勾选的项禁用并说明原因（spec §9.2、§14.1 规则 2）。 */
export function limitReason(key: IdListKey, selected: string[], id: string): string | null {
  const max = LIMITS[key];
  return !selected.includes(id) && selected.length >= max ? `最多选 ${max} 个${NOUN[key]}` : null;
}

/** 配置里引用了已删除的资源：保存时会自动去掉（裁定 M2-3）。 */
export const danglingText = (key: IdListKey, n: number): string => `配置里还有 ${n} 个已删除的${NOUN[key]}，保存时会自动移除。`;

export type McpState = { tone: Tone; label: string; unavailable: boolean };

/** MCP 的连接状态（spec §9.2）。判断规则沿用旧页面（Resources.tsx:597-599）：OAuth 且没有密钥 = 待授权。 */
export function mcpState(m: Resource): McpState {
  const d = (m.data ?? {}) as { auth?: string; status?: string };
  if (d.auth === "oauth" && !m.hasSecret) return { tone: "warn", label: "待授权", unavailable: true };
  if (d.status === "error") return { tone: "err", label: "连接失败", unavailable: true };
  if (d.status === "connected") return { tone: "ok", label: "已连接", unavailable: false };
  return { tone: "neutral", label: "未验证", unavailable: false };
}
export const MCP_UNAVAILABLE_HINT = "这个服务当前不可用，Agent 运行时会调不到它";

export function mcpToolsText(m: Resource): string {
  const d = (m.data ?? {}) as { tools?: unknown[]; enabledTools?: unknown[] };
  return `${d.enabledTools?.length ?? 0}/${d.tools?.length ?? 0} 个工具已选`;
}

/** 工具行的标签：类型、已停用（仍可勾选，基线 §3）、调用前确认。 */
export function toolTags(t: Pick<Resource, "data">): { typeLabel: string; disabled: boolean; approval: boolean } {
  const d = (t.data ?? {}) as { type?: string; method?: string; enabled?: boolean; approval?: boolean };
  return { typeLabel: d.type === "builtin" ? "内置工具" : `${d.method ?? "POST"} API`, disabled: d.enabled === false, approval: !!d.approval };
}
```

- [ ] **Step 4：实现 `src/features/agents/editor/CapabilitySections.tsx`**

```tsx
import type { ReactNode } from "react";
import { ArrowUpRight, CircleSlash, ShieldCheck, Undo2 } from "lucide-react";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { AgentAvatar } from "@/components/AgentAvatar";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import type { Route } from "@/app/routes";
import { go } from "@/app/useRoute";
import { useToolLabeler } from "@/features/conversation/useToolLabeler";
import { cn } from "@/lib/utils";
import { MCP_UNAVAILABLE_HINT, danglingText, limitReason, mcpState, mcpToolsText, toggleId, toolTags } from "../capabilities";
import { FIELD_LABEL, LIMITS, danglingRefs, type IdListKey } from "../model";
import { fieldDomId } from "../sections";
import { Section } from "./FormField";
import { readOnlyGuard } from "./readOnly";
import type { AgentForm, SectionProps } from "./useAgentForm";

type Item = { id: string; title: string; tags?: ReactNode; description?: ReactNode; hint?: (checked: boolean) => ReactNode };

/** 一组勾选列表：标题、已选数 / 上限、达到上限的说明、「管理 ↗」、失效引用的提示、勾选行。 */
function ChoiceGroup({
  field,
  title,
  manage,
  form,
  readOnly,
  dangling,
  empty,
  items,
}: {
  field: IdListKey;
  title: string;
  manage?: Route;
  form: AgentForm;
  readOnly: boolean;
  dangling: number;
  empty: string;
  items: Item[];
}) {
  const selected = form.draft[field];
  const max = LIMITS[field];
  const guard = readOnlyGuard(readOnly);
  const error = form.shown[field];
  return (
    <div id={fieldDomId(field)} tabIndex={-1} className="flex flex-col gap-1.5 outline-none">
      <div className="flex items-center gap-2">
        <h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>
        <span className="text-micro tabular-nums text-ink-3">{`${selected.length}/${max}`}</span>
        {!readOnly && selected.length >= max && <span className="text-caption text-ink-3">已达上限，取消勾选其他项后才能再选</span>}
        {manage && (
          <Button variant="link" size="sm" className="ml-auto" onClick={() => go(manage)}>
            管理
            <ArrowUpRight />
          </Button>
        )}
      </div>
      {error && <FieldError>{error}</FieldError>}
      {dangling > 0 && <p className="m-0 text-caption text-warn-fg">{danglingText(field, dangling)}</p>}
      {items.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{empty}</p>
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface px-3">
          {items.map((it) => {
            const checked = selected.includes(it.id);
            // 查看者不置灰（只读 ≠ 禁用），所以上限规则只对可编辑的用户生效
            const reason = readOnly ? null : limitReason(field, selected, it.id);
            return (
              <label
                key={it.id}
                title={reason ?? undefined}
                className={cn("flex items-start gap-3 border-b border-divider py-2.5 last:border-0", reason ? "cursor-not-allowed" : "cursor-pointer")}
              >
                <Checkbox
                  className="mt-0.5"
                  checked={checked}
                  disabled={!!reason}
                  aria-label={it.title}
                  onCheckedChange={() => form.set(field, toggleId(selected, it.id))}
                  {...guard}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-ui font-medium text-ink">
                    {it.title}
                    {it.tags}
                  </span>
                  {it.description && <span className="mt-0.5 block text-caption text-ink-3">{it.description}</span>}
                  {it.hint?.(checked)}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

const countOf = (list: { key: IdListKey }[], key: IdListKey) => list.filter((x) => x.key === key).length;

/** 能力（spec §9.2）：Skills、工具、MCP 三组，上限 30 / 30 / 10。 */
export function CapabilitySection({ form, readOnly, data }: SectionProps) {
  const dangling = danglingRefs(form.draft, data.resources);
  const of = (kind: string) => data.resources.filter((r) => r.kind === kind);
  return (
    <Section
      id="capabilities"
      title="能力"
      description="只开放任务需要的能力。技能先只给名称和描述，匹配任务后再加载全文，不会自动扩大工具权限；工具和 MCP 可以设成每次调用前确认。"
    >
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="skillIds"
        title={FIELD_LABEL.skillIds}
        manage={{ name: "connections", tab: "skills" }}
        dangling={countOf(dangling, "skillIds")}
        empty="技能库为空。先上传 SKILL.md 或完整 ZIP 技能包，再绑定给 Agent。"
        items={of("skill").map((s) => ({
          id: s.id,
          title: s.name,
          tags: (
            <StatusPill tone="neutral" icon={null}>
              {`v${s.data?.version ?? "1.0"}`}
            </StatusPill>
          ),
          description: (
            <>
              {s.data?.description}
              <span className="block text-ink-4">{`${s.data?.files?.length ?? 0} 个文件 · 按需加载`}</span>
            </>
          ),
        }))}
      />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="toolIds"
        title={FIELD_LABEL.toolIds}
        manage={{ name: "connections", tab: "tools" }}
        dangling={countOf(dangling, "toolIds")}
        empty="还没有工具。"
        items={of("tool").map((t) => {
          const tag = toolTags(t);
          return {
            id: t.id,
            title: t.name,
            tags: (
              <>
                <StatusPill tone="neutral" icon={null}>
                  {tag.typeLabel}
                </StatusPill>
                {tag.disabled && (
                  <StatusPill tone="neutral" icon={CircleSlash}>
                    已停用
                  </StatusPill>
                )}
                {tag.approval && (
                  <StatusPill tone="warn" icon={ShieldCheck}>
                    调用前确认
                  </StatusPill>
                )}
              </>
            ),
            description: t.data?.description,
          };
        })}
      />
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="mcpIds"
        title={FIELD_LABEL.mcpIds}
        manage={{ name: "connections", tab: "mcp" }}
        dangling={countOf(dangling, "mcpIds")}
        empty="尚未添加 MCP 服务。支持 Streamable HTTP 与 SSE 连接。"
        items={of("mcp").map((m) => {
          const st = mcpState(m);
          return {
            id: m.id,
            title: m.name,
            tags: (
              <>
                <StatusPill tone={st.tone}>{st.label}</StatusPill>
                <span className="text-caption font-normal text-ink-3">{mcpToolsText(m)}</span>
              </>
            ),
            // 没有描述时显示服务地址：URL 用等宽（spec §4.2）
            description: m.data?.description || <span className="font-mono">{m.data?.url}</span>,
            hint: (checked) => (checked && st.unavailable ? <span className="mt-1 block text-caption text-warn-fg">{MCP_UNAVAILABLE_HINT}</span> : null),
          };
        })}
      />
    </Section>
  );
}

/** 子 Agent（spec §9.2）：除自己以外的所有 Agent，最多 5 个。 */
export function SubAgentSection({ form, readOnly, data, agentId }: SectionProps) {
  const others = data.resources.filter((r) => r.kind === "agent" && r.id !== agentId) as Resource<AgentConfig>[];
  return (
    <Section id="subagents" title="子 Agent" description="子 Agent 会作为 call_agent 工具交给本 Agent 调用。调用链最多 3 层，自动防环，子运行 token 计入本次。">
      <ChoiceGroup
        form={form}
        readOnly={readOnly}
        field="subAgentIds"
        title={FIELD_LABEL.subAgentIds}
        dangling={countOf(danglingRefs(form.draft, data.resources), "subAgentIds")}
        empty="还没有其他 Agent 可以作为子 Agent。先创建一个专职 Agent 再回来绑定。"
        items={others.map((a) => ({
          id: a.id,
          title: a.name,
          tags: <AgentAvatar color={a.data?.color} size="xs" />,
          description: a.data?.description || "没有填写描述",
        }))}
      />
    </Section>
  );
}

/** 审批（spec §9.2）：免审批白名单只能移除，不能在这里添加（基线 §3）。 */
export function ApprovalSection({ form, readOnly, data }: SectionProps) {
  const label = useToolLabeler(data.resources);
  const list = form.draft.autoApprove;
  return (
    <Section
      id="approvals"
      title="审批"
      description="白名单里的工具不再逐次询问，直接执行。白名单只能在会话的审批卡上勾选「以后自动允许」来添加，这里只能移除。"
    >
      <h3 className="m-0 text-ui font-semibold text-ink">{FIELD_LABEL.autoApprove}</h3>
      {list.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">当前没有免审批工具，所有标记了「调用前确认」的工具都会逐次询问。</p>
      ) : (
        <div className="rounded-lg border border-border-soft bg-surface px-3">
          {list.map((name) => (
            <div key={name} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium text-ink">{label(name, {}).name}</span>
                <span className="block truncate font-mono text-micro text-ink-3">{name}</span>
              </span>
              {!readOnly && (
                <Button variant="secondary" size="sm" onClick={() => form.set("autoApprove", list.filter((x) => x !== name))}>
                  <Undo2 />
                  恢复询问
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
```

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-capabilities.test.ts`
Expected：8 个用例全部 PASS。

- [ ] **Step 6：把三个分区接进 `src/features/agents/editor/AgentEditorPage.tsx`**

1. 在 `import { BasicSection, PromptSection } from "./BasicSections";` 之后加：

```tsx
import { ApprovalSection, CapabilitySection, SubAgentSection } from "./CapabilitySections";
```

2. 把 `sections` 数组换成：

```tsx
  const sections: { id: SectionId; count?: number; node: ReactNode }[] = [
    { id: "basic", node: <BasicSection {...props} /> },
    { id: "prompt", node: <PromptSection {...props} /> },
    { id: "capabilities", count: d.skillIds.length + d.toolIds.length + d.mcpIds.length, node: <CapabilitySection {...props} /> },
    { id: "subagents", count: d.subAgentIds.length, node: <SubAgentSection {...props} /> },
    { id: "approvals", count: d.autoApprove.length, node: <ApprovalSection {...props} /> },
  ];
```

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 3 多 8 个测试。

- [ ] **Step 8：浏览器实跑**

存为 `/tmp/m2-browser/t4.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t4", 3345, async ({ page, base, api, shot, check, becomeViewer, seedAgent, headerSave }) => {
  const seed = await seedAgent();
  const boot = (await api("GET", "/bootstrap")).body;
  const metrics = boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
  // 停用一个已绑定的工具；建一个待授权的 MCP（OAuth、还没有密钥）
  await api("PUT", `/resources/${metrics.id}`, { kind: "tool", name: metrics.name, data: { ...metrics.data, enabled: false } });
  const mcp = await api("POST", "/resources", {
    kind: "mcp",
    name: "营销数据 MCP",
    data: { url: "https://93.184.215.14/mcp", transport: "streamable-http", auth: "oauth", description: "示例 MCP", headers: {}, tools: [], enabledTools: [], approval: true },
  });
  check(mcp.status === 201, `建好了一个待授权的 MCP（${mcp.status}）`);
  const extra = [];
  for (let i = 1; i <= 6; i++) extra.push((await api("POST", "/resources", { kind: "agent", name: `专职 ${i}`, data: { prompt: "p" } })).body);

  await page.goto(base + `/#/agents/${seed.id}`);
  await page.reload();
  await page.getByRole("heading", { name: "能力", exact: true }).waitFor();
  check(await page.getByText("v1.0").first().isVisible(), "Skill 显示版本");
  check(await page.getByText("已停用").isVisible(), "停用的工具标「已停用」");
  check(!(await page.getByRole("checkbox", { name: "示例营销指标" }).isDisabled()), "停用的工具仍然可以勾选");
  check(await page.getByText("待授权").isVisible(), "MCP 显示连接状态");
  await page.getByRole("checkbox", { name: "营销数据 MCP" }).click();
  await page.getByText("这个服务当前不可用，Agent 运行时会调不到它").waitFor();
  await shot("能力");

  for (let i = 1; i <= 5; i++) await page.getByRole("checkbox", { name: `专职 ${i}` }).click();
  check(await page.getByRole("checkbox", { name: "专职 6" }).isDisabled(), "子 Agent 满 5 个后，未勾选的项禁用");
  check(await page.getByText("已达上限，取消勾选其他项后才能再选").isVisible(), "写明达到上限的原因");
  await page.getByRole("checkbox", { name: "专职 5" }).click();
  await page.getByRole("checkbox", { name: "专职 6" }).click();
  await headerSave().click();
  await page.getByText("Agent 已保存").waitFor();
  await shot("子 Agent 已选 5 个");

  // 子 Agent 被删掉之后，父 Agent 照样能保存（基线 §8.1，裁定 M2-3）
  check((await api("DELETE", `/resources/${extra[5].id}`)).status === 200, "服务端允许删掉被引用的子 Agent");
  await page.reload();
  await page.getByText("配置里还有 1 个已删除的子 Agent，保存时会自动移除。").waitFor();
  await page.getByLabel("描述", { exact: true }).fill("子 Agent 被删之后再保存");
  await headerSave().click();
  await page.getByText("Agent 已保存").waitFor();
  const after = (await api("GET", `/resources/${seed.id}`)).body;
  check(after.data.subAgentIds.length === 4 && !after.data.subAgentIds.includes(extra[5].id), `保存时去掉了失效的子 Agent（剩 ${after.data.subAgentIds.length} 个）`);

  // 白名单：只能恢复询问
  const internal = "tool_" + metrics.id.slice(-12);
  await api("POST", `/agents/${seed.id}/auto-approve`, { tool: internal, enabled: true });
  await page.reload();
  await page.getByRole("heading", { name: "审批", exact: true }).waitFor();
  check(await page.getByText(internal).isVisible(), "白名单里同时显示原始工具名");
  await page.getByRole("button", { name: "恢复询问", exact: true }).click();
  await headerSave().click();
  await page.getByText("Agent 已保存").waitFor();
  check((await api("GET", `/resources/${seed.id}`)).body.data.autoApprove.length === 0, "恢复询问并保存后白名单为空");

  // 「管理 ↗」跳到连接页（此时没有未保存的更改）。能力分区有三个「管理」，用 Skills 分组限定
  await page.locator("#agent-field-skillIds").getByRole("button", { name: "管理", exact: true }).click();
  await page.waitForURL(/#\/connections\/skills$/);

  await becomeViewer();
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.getByRole("heading", { name: "能力", exact: true }).waitFor();
  const box = page.getByRole("checkbox", { name: "landing-page-diagnosis" });
  const before = await box.getAttribute("data-state");
  await box.click({ force: true });
  check((await box.getAttribute("data-state")) === before, "查看者点勾选框不会切换");
  check((await page.getByRole("button", { name: "恢复询问" }).count()) === 0, "查看者看不到「恢复询问」");
  await shot("查看者-能力");
});
```

Run: `npm run build && node /tmp/m2-browser/t4.mjs`
Expected：最后一行"全部通过"。把 `/tmp/m2-t4/01-能力.png` 与 mockup 06 选项 B 的左栏对照：分组标题、勾选行、MCP 的状态胶囊与"N/M 个工具已选"、"调用前确认"。

- [ ] **Step 9：提交**

```bash
FILES="src/features/agents/capabilities.ts src/features/agents/editor/CapabilitySections.tsx src/features/agents/editor/AgentEditorPage.tsx tests/agent-capabilities.test.ts"
git add $FILES
git commit -m "feat(agents): 编辑器的能力、子 Agent、审批分区——上限与原因、MCP 连接状态、失效引用提示、白名单只能移除

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 5：记忆与资产、模型与运行两个分区（含数字字段失焦校验）

**Files:**
- Create: `src/features/agents/runtime.ts`, `src/features/agents/editor/RuntimeSections.tsx`
- Modify: `src/features/agents/editor/AgentEditorPage.tsx`（加入两个分区）
- Test: `tests/agent-runtime.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `NUMBER_FIELDS`、`NumberField`、`FIELD_LABEL`（字段名一律从它取）；Task 3 的 `FormField`、`Section`、`readOnlyGuard`、`SectionProps`、`AgentForm`；`Pick`（`src/components/common.tsx`，多余的 props 落在 SelectTrigger 上）。
- Produces：
  - `runtime.ts`：`PROTOCOL_LABEL`、`DEMO_OPTION`、`providerLabel(provider)`、`providerOptions(resources, currentId)`、`reasoningHint(providerId, resources): string | null`、`REASONING_OPTIONS`、`NUMBER_HELP: Record<NumberField, { unit?; text? }>`（单位与说明；字段名不在这里）、`rangeHelp(field)`；
  - `RuntimeSections.tsx`：`MemorySection`、`RuntimeSection`。

- [ ] **Step 1：写失败测试 `tests/agent-runtime.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { REASONING_OPTIONS, providerOptions, rangeHelp, reasoningHint } from "../src/features/agents/runtime.ts";
import { MemorySection } from "../src/features/agents/editor/RuntimeSections.tsx";
import { draftFromConfig } from "../src/features/agents/model.ts";

const p = (id: string, data: any) => ({ id, kind: "provider", name: "团队默认模型", data }) as any;

test("providerOptions：演示模型排第一；选项写出模型、协议与是否支持推理；已删除的连接留一个占位选项", () => {
  const res = [p("prov_1", { model: "gpt-5", protocol: "openai", supportsReasoning: true }), p("prov_2", { model: "claude", protocol: "anthropic" })];
  const opts = providerOptions(res, "demo");
  assert.deepEqual(opts.map((o) => o.value), ["demo", "prov_1", "prov_2"]);
  assert.equal(opts[0].label, "演示模型 · 固定流程，无真实模型调用");
  assert.equal(opts[1].label, "团队默认模型 · gpt-5 · OpenAI 兼容 · 支持推理");
  assert.equal(opts[2].label, "团队默认模型 · claude · Anthropic · 不支持推理");
  assert.deepEqual(providerOptions(res, "prov_gone").at(-1), { value: "prov_gone", label: "已删除的模型连接" });
});

test("reasoningHint：所选连接不支持推理时提示档位不会生效；支持时不提示（spec §9.2）", () => {
  const res = [p("prov_1", { supportsReasoning: true }), p("prov_2", { supportsReasoning: false })];
  assert.equal(reasoningHint("prov_1", res), null);
  assert.equal(reasoningHint("prov_2", res), "此模型连接不支持推理，档位不会生效");
  assert.equal(reasoningHint("demo", res), "演示模型不使用推理，档位不会生效");
  assert.equal(reasoningHint("prov_gone", res), null);
});

test("rangeHelp：范围与单位写进说明，后面接基线的说明文字（字段名取自 FIELD_LABEL，不带单位）", () => {
  assert.equal(rangeHelp("maxTurns"), "范围 1–40。一轮包含一次模型响应及其工具调用。");
  assert.equal(rangeHelp("maxTokens"), "范围 256–32000。");
  assert.equal(rangeHelp("timeoutSeconds"), "范围 15–900 秒。包含等待工具确认的时间。");
  assert.equal(REASONING_OPTIONS.length, 7);
});

const form = (data: any) => ({ draft: draftFromConfig("A", { prompt: "p", ...data }), shown: {}, set() {}, touch() {} }) as any;

test("MemorySection：长期记忆关闭时「允许保存记忆」禁用并说明原因；查看者不禁用（只读 ≠ 禁用）", () => {
  const editor = renderToStaticMarkup(h(MemorySection, { form: form({ memoryEnabled: false, memoryWrite: true }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(editor, /<button[^>]*disabled=""[^>]*aria-label="允许保存记忆"/);
  assert.match(editor, /先开启「使用长期记忆」/);
  const viewer = renderToStaticMarkup(h(MemorySection, { form: form({ memoryEnabled: false, memoryWrite: true }), readOnly: true, data: {} as any, agentId: "a" }));
  const sw = viewer.match(/<button[^>]*aria-label="允许保存记忆"[^>]*>/)?.[0] ?? "";
  assert.ok(sw, "找得到开关");
  assert.doesNotMatch(sw, /\sdisabled=""/);
  assert.match(sw, /aria-disabled="true"/);
});

test("MemorySection：「允许产出资产」开关反映 draft.artifactEnabled（老数据按 !== false 读取的兜底在 Task 1 测）", () => {
  const on = renderToStaticMarkup(h(MemorySection, { form: form({ artifactEnabled: true }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(on, /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-label="允许产出资产"/);
  const off = renderToStaticMarkup(h(MemorySection, { form: form({ artifactEnabled: false }), readOnly: false, data: {} as any, agentId: "a" }));
  assert.match(off, /<button[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="允许产出资产"/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-runtime.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/runtime.ts'`。

- [ ] **Step 3：实现 `src/features/agents/runtime.ts`**

```ts
/** "模型与运行"分区的纯函数（spec §9.2）：模型连接选项、推理档位提示、数字字段的单位与说明（字段名取自 FIELD_LABEL）。 */
import type { AgentConfig, Resource } from "../../../shared/types";
import { NUMBER_FIELDS, type NumberField } from "./model";

/** 协议显示名，与设置页一致（基线 §6） */
export const PROTOCOL_LABEL: Record<string, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic", openrouter: "OpenRouter" };
export const DEMO_OPTION = { value: "demo", label: "演示模型 · 固定流程，无真实模型调用" };

type ProviderData = { model?: string; protocol?: string; supportsReasoning?: boolean };

/** 选项里显示协议，以及是否支持推理（spec §9.2）。 */
export function providerLabel(p: Resource): string {
  const d = (p.data ?? {}) as ProviderData;
  const protocol = d.protocol ? (PROTOCOL_LABEL[d.protocol] ?? d.protocol) : "";
  return [p.name, d.model, protocol, d.supportsReasoning ? "支持推理" : "不支持推理"].filter(Boolean).join(" · ");
}

/** 演示模型排第一；所选连接已被删除时留一个占位选项，否则下拉框显示成空白（校验会提示重新选择）。 */
export function providerOptions(resources: Resource[], currentId: string): { value: string; label: string }[] {
  const opts = [DEMO_OPTION, ...resources.filter((r) => r.kind === "provider").map((p) => ({ value: p.id, label: providerLabel(p) }))];
  if (currentId !== "demo" && !opts.some((o) => o.value === currentId)) opts.push({ value: currentId, label: "已删除的模型连接" });
  return opts;
}

/** 推理档位只在连接标了 supportsReasoning 时生效（基线 §3 ⚠）：不生效时提示，控件仍然可以设置。 */
export function reasoningHint(providerId: string, resources: Resource[]): string | null {
  if (providerId === "demo") return "演示模型不使用推理，档位不会生效";
  const p = resources.find((r) => r.kind === "provider" && r.id === providerId);
  if (!p) return null;
  return (p.data as ProviderData)?.supportsReasoning ? null : "此模型连接不支持推理，档位不会生效";
}

export const REASONING_OPTIONS: { value: AgentConfig["reasoningLevel"]; label: string }[] = [
  { value: "off", label: "关闭" },
  { value: "minimal", label: "最少" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "很高" },
  { value: "max", label: "最大" },
];

/** 数字字段的单位与说明（文案沿用旧编辑器，AgentEditor.tsx:690-790）。字段名不在这里，取自 FIELD_LABEL。 */
export const NUMBER_HELP: Record<NumberField, { unit?: string; text?: string }> = {
  maxTurns: { text: "一轮包含一次模型响应及其工具调用。" },
  maxTokens: {},
  timeoutSeconds: { unit: "秒", text: "包含等待工具确认的时间。" },
  approvalTimeoutSeconds: { unit: "秒", text: "超过后只终止这一个待批动作，运行继续。" },
  temperature: { text: "模型支持时生效，较低值更稳定。" },
};

export function rangeHelp(field: NumberField): string {
  const s = NUMBER_FIELDS[field];
  const h = NUMBER_HELP[field];
  return `范围 ${s.min}–${s.max}${h.unit ? ` ${h.unit}` : ""}。${h.text ?? ""}`;
}
```

- [ ] **Step 4：实现 `src/features/agents/editor/RuntimeSections.tsx`**

```tsx
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import type { AgentConfig } from "../../../../shared/types";
import { Pick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { go } from "@/app/useRoute";
import { FIELD_LABEL, NUMBER_FIELDS, type NumberField } from "../model";
import { REASONING_OPTIONS, providerOptions, rangeHelp, reasoningHint } from "../runtime";
import { FormField, Section } from "./FormField";
import { readOnlyGuard } from "./readOnly";
import type { AgentForm, SectionProps } from "./useAgentForm";

function SwitchRow({ title, description, note, children }: { title: string; description: string; note?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-divider py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="m-0 text-ui font-medium text-ink">{title}</p>
        <p className="m-0 text-caption text-ink-3">{description}</p>
        {note && <p className="mt-0.5 mb-0 text-caption text-ink-4">{note}</p>}
      </div>
      {children}
    </div>
  );
}

/** 记忆与资产（spec §9.2）：memoryWrite 依赖 memoryEnabled；artifactEnabled 已由 normalizeAgent 按 !== false 读取。 */
export function MemorySection({ form, readOnly }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  // 有权限但条件不满足才禁用（spec §14.1 规则 2）；查看者一律只读不置灰
  const writeBlocked = !readOnly && !d.memoryEnabled;
  return (
    <Section id="memory" title="记忆与资产">
      <div className="rounded-lg border border-border-soft bg-surface px-3">
        <SwitchRow title={FIELD_LABEL.memoryEnabled} description="加载工作空间记忆与当前 Agent 专属记忆。会话历史会独立保存。">
          <Switch checked={d.memoryEnabled} onCheckedChange={(v) => form.set("memoryEnabled", v)} aria-label={FIELD_LABEL.memoryEnabled} {...guard} />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.memoryWrite}
          description="允许 Agent 把用户明确要求记住的事实写入专属记忆，你可以随时查看和删除。"
          note={writeBlocked ? `先开启「${FIELD_LABEL.memoryEnabled}」` : undefined}
        >
          <Switch
            checked={d.memoryWrite}
            disabled={writeBlocked}
            onCheckedChange={(v) => form.set("memoryWrite", v)}
            aria-label={FIELD_LABEL.memoryWrite}
            {...guard}
          />
        </SwitchRow>
        <SwitchRow
          title={FIELD_LABEL.artifactEnabled}
          description="允许 Agent 把它生成的 HTML 页面（图表、报表、看板等）直接存进资产库，你可以在那里预览、下载和长期保管。"
        >
          <Switch checked={d.artifactEnabled} onCheckedChange={(v) => form.set("artifactEnabled", v)} aria-label={FIELD_LABEL.artifactEnabled} {...guard} />
        </SwitchRow>
      </div>
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
        关闭长期记忆不会删除已有记忆。需要移除内容时，请前往记忆管理。
        <Button variant="link" size="sm" onClick={() => go({ name: "connections", tab: "memory" })}>
          管理记忆
          <ArrowUpRight />
        </Button>
      </p>
    </Section>
  );
}

/** 数字字段：失焦时校验，超出范围在字段下方标红并写明范围；空值就是错误，不再变成 0（spec §9.5）。 */
function NumberInput({ form, field, readOnly }: { form: AgentForm; field: NumberField; readOnly: boolean }) {
  const spec = NUMBER_FIELDS[field];
  return (
    <FormField field={field} label={FIELD_LABEL[field]} help={rangeHelp(field)} error={form.shown[field]}>
      {(a) => (
        <Input
          {...a}
          type="number"
          inputMode={spec.integer ? "numeric" : "decimal"}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          value={form.draft[field]}
          readOnly={readOnly}
          onChange={(e) => form.set(field, e.target.value)}
          onBlur={() => form.touch(field)}
        />
      )}
    </FormField>
  );
}

/** 模型与运行（spec §9.2）：模型连接（显示协议与推理支持）、模型名覆盖（仅非演示时显示，切回演示仍保存）、数字字段、推理档位。 */
export function RuntimeSection({ form, readOnly, data }: SectionProps) {
  const d = form.draft;
  const guard = readOnlyGuard(readOnly);
  const hint = reasoningHint(d.providerId, data.resources);
  return (
    <Section id="runtime" title="模型与运行">
      <FormField field="providerId" label={FIELD_LABEL.providerId} error={form.shown.providerId}>
        {(a) => (
          <Pick
            label={FIELD_LABEL.providerId}
            value={d.providerId}
            onChange={(v) => form.set("providerId", v)}
            options={providerOptions(data.resources, d.providerId)}
            {...a}
            {...guard}
          />
        )}
      </FormField>
      {d.providerId === "demo" ? (
        <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">
          演示模式只用于验证技能加载、工具调用和会话流程。要处理真实任务，请选择已配置的模型连接。
        </p>
      ) : (
        <FormField field="model" label={FIELD_LABEL.model} help="可选。留空时使用模型连接中的默认名称。" error={form.shown.model}>
          {(a) => (
            <Input
              {...a}
              value={d.model}
              maxLength={200}
              readOnly={readOnly}
              placeholder="使用连接的默认模型"
              onChange={(e) => form.set("model", e.target.value)}
              onBlur={() => form.touch("model")}
            />
          )}
        </FormField>
      )}
      <div className="grid grid-cols-2 gap-4">
        <NumberInput form={form} field="maxTurns" readOnly={readOnly} />
        <NumberInput form={form} field="maxTokens" readOnly={readOnly} />
        <NumberInput form={form} field="timeoutSeconds" readOnly={readOnly} />
        <NumberInput form={form} field="approvalTimeoutSeconds" readOnly={readOnly} />
        <FormField field="reasoningLevel" label={FIELD_LABEL.reasoningLevel} help={hint ?? "档位越高思考越久、成本越高。"}>
          {(a) => (
            <Pick
              label={FIELD_LABEL.reasoningLevel}
              value={d.reasoningLevel}
              onChange={(v) => form.set("reasoningLevel", v as AgentConfig["reasoningLevel"])}
              options={REASONING_OPTIONS}
              {...a}
              {...guard}
            />
          )}
        </FormField>
        <NumberInput form={form} field="temperature" readOnly={readOnly} />
      </div>
      <Button variant="link" size="sm" className="self-start" onClick={() => go({ name: "settings", tab: "models" })}>
        管理模型连接
        <ArrowUpRight />
      </Button>
    </Section>
  );
}
```

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-runtime.test.ts`
Expected：5 个用例全部 PASS。

- [ ] **Step 6：把两个分区接进 `AgentEditorPage.tsx`**

1. 在 `import { ApprovalSection, CapabilitySection, SubAgentSection } from "./CapabilitySections";` 之后加：

```tsx
import { MemorySection, RuntimeSection } from "./RuntimeSections";
```

2. 在 `sections` 数组的 `approvals` 一项之后加两项：

```tsx
    { id: "memory", node: <MemorySection {...props} /> },
    { id: "runtime", node: <RuntimeSection {...props} /> },
```

至此七个分区齐全，顺序与 `SECTIONS` 一致。

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 4 多 5 个测试。

- [ ] **Step 8：浏览器实跑**

存为 `/tmp/m2-browser/t5.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t5", 3346, async ({ page, base, api, shot, check, seedAgent, headerSave }) => {
  const seed = await seedAgent();
  // IP 字面量的 Base URL：服务端校验地址时不需要解析域名
  const prov = await api("POST", "/resources", {
    kind: "provider",
    name: "团队默认模型",
    data: { protocol: "openai", baseUrl: "https://93.184.215.14/v1", model: "gpt-5", contextWindow: 128000, supportsReasoning: false },
  });
  check(prov.status === 201, `建好了一个不支持推理的模型连接（${prov.status}）`);
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.reload();
  await page.getByRole("heading", { name: "基本信息" }).waitFor();

  await page.getByRole("button", { name: "模型与运行", exact: true }).click();
  await page.getByRole("heading", { name: "模型与运行", exact: true }).waitFor();
  await page.waitForTimeout(600);
  check((await page.getByRole("button", { name: "模型与运行", exact: true }).getAttribute("aria-current")) === "true", "点锚点后该锚点高亮");
  await page.getByRole("combobox", { name: "模型连接" }).click();
  await page.getByRole("option", { name: "团队默认模型 · gpt-5 · OpenAI 兼容 · 不支持推理" }).click();
  await page.getByText("此模型连接不支持推理，档位不会生效").waitFor();
  await page.getByLabel("模型名称覆盖", { exact: true }).fill("gpt-5-mini");
  await page.getByRole("combobox", { name: "模型连接" }).click();
  await page.getByRole("option", { name: /^演示模型/ }).click();
  check((await page.getByLabel("模型名称覆盖", { exact: true }).count()) === 0, "切回演示模型后隐藏模型名覆盖");
  await shot("模型与运行");

  // 数字字段：清空后失焦报错，不再变成 0
  const turns = page.getByLabel("最大轮数");
  await turns.fill("");
  await turns.blur();
  await page.getByText("请填写 1–40 之间的整数").waitFor();
  check((await turns.getAttribute("aria-invalid")) === "true", "出错的字段标 aria-invalid");
  await turns.fill("41");
  await turns.blur();
  check(await page.getByText("请填写 1–40 之间的整数").isVisible(), "超出范围也报错");
  await page.getByLabel("Temperature").fill("2.5");
  await page.getByLabel("Temperature").blur();
  await page.getByText("请填写 0–2 之间的数值").waitFor();
  await headerSave().click();
  check((await page.evaluate(() => document.activeElement?.id)) === "agent-field-maxTurns", "点保存时聚焦到第一个出错的数字字段");
  await shot("数字校验");
  await turns.fill("20");
  await page.getByLabel("Temperature").fill("0.5");

  // 记忆依赖
  await page.getByRole("switch", { name: "使用长期记忆" }).click();
  check(await page.getByRole("switch", { name: "允许保存记忆" }).isDisabled(), "关闭长期记忆后「允许保存记忆」禁用");
  check(await page.getByText("先开启「使用长期记忆」").isVisible(), "写明禁用原因");
  await headerSave().click();
  await page.getByText("Agent 已保存").waitFor();
  const saved = (await api("GET", `/resources/${seed.id}`)).body.data;
  check(saved.providerId === "demo" && saved.model === "gpt-5-mini", "切回演示模型后，模型名覆盖照样保存（基线 §3）");
  check(saved.maxTurns === 20 && saved.temperature === 0.5 && saved.memoryEnabled === false, "数字与记忆开关保存正确");
  await shot("保存后");
});
```

Run: `npm run build && node /tmp/m2-browser/t5.mjs`
Expected：最后一行"全部通过"。

- [ ] **Step 9：提交**

```bash
FILES="src/features/agents/runtime.ts src/features/agents/editor/RuntimeSections.tsx src/features/agents/editor/AgentEditorPage.tsx tests/agent-runtime.test.ts"
git add $FILES
git commit -m "feat(agents): 编辑器的记忆与资产、模型与运行分区——推理支持提示、数字字段失焦校验、模型名覆盖在演示模式下仍保存

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 6：未保存更改浮条与离开保护（路由跳转、后退、刷新、切换工作空间、退出登录）

**Files:**
- Create: `src/app/leaveGuard.ts`, `src/features/agents/editor/UnsavedBar.tsx`
- Modify: `src/app/useRoute.ts`（hashchange 与 `go()` 接入拦截）、`src/app/WorkspaceMenu.tsx`、`src/app/UserMenu.tsx`、`src/features/agents/editor/AgentEditorPage.tsx`
- Test: `tests/agent-unsaved.test.ts`

**Interfaces:**
- Produces：
  - `leaveGuard.ts`：`type LeaveGuard = { isBlocking(): boolean; ask(leave: () => void): void }`、`createLeaveGuards()`（测试用的独立实例）、单例导出 `setLeaveGuard(g): () => void`、`isLeaveBlocked(): boolean`、`requestLeave(leave): boolean`；
  - `UnsavedBar({ note, primaryLabel, saving, onDiscard, onSave })`；
  - `AgentEditorPage` 内部新增 `blocking`、`blockingRef`、`bar`（Task 8 把 `bar` 换成 `unsavedBarState(...)` 的结果）。
- 语义：页面在 `ask` 里弹确认框；用户确认后，页面**先放弃更改**（把 `blockingRef.current` 置为 false、`form.discard()`），再调用 `leave()`。`go()` 与 hashchange 都经过 `requestLeave`；`replaceRoute` 不经过（它只在刚保存成功时用）。

- [ ] **Step 1：写失败测试 `tests/agent-unsaved.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLeaveGuards } from "../src/app/leaveGuard.ts";
import { UnsavedBar } from "../src/features/agents/editor/UnsavedBar.tsx";

test("leaveGuard：没有注册拦截时直接离开", () => {
  const g = createLeaveGuards();
  let left = 0;
  assert.equal(g.isBlocked(), false);
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
});

test("leaveGuard：有未保存更改时拦下并交给页面确认；页面放弃更改后调用 leave 才真正离开", () => {
  const g = createLeaveGuards();
  let dirty = true;
  // 用类型断言初始化：写成 `let asked: … = null` 的话，TS 会把后面的 asked 收窄成 null，asked!() 报错
  let asked = null as (() => void) | null;
  let left = 0;
  g.set({ isBlocking: () => dirty, ask: (leave) => (asked = leave) });
  assert.equal(g.isBlocked(), true);
  assert.equal(g.request(() => left++), false);
  assert.equal(left, 0, "确认之前不能离开");
  dirty = false;
  asked!();
  assert.equal(left, 1);
  assert.equal(g.isBlocked(), false);
});

test("leaveGuard：isBlocking 为 false（没有改动或已经放弃）时放行", () => {
  const g = createLeaveGuards();
  let asked = 0;
  g.set({ isBlocking: () => false, ask: () => asked++ });
  let left = 0;
  assert.equal(g.request(() => left++), true);
  assert.equal(left, 1);
  assert.equal(asked, 0);
});

test("leaveGuard：取消注册只移除自己，不会清掉后注册的页面", () => {
  const g = createLeaveGuards();
  const off1 = g.set({ isBlocking: () => true, ask: () => {} });
  const off2 = g.set({ isBlocking: () => true, ask: () => {} });
  off1();
  assert.equal(g.isBlocked(), true);
  off2();
  assert.equal(g.isBlocked(), false);
});

test("接入点（Review Focus 1）：go、hashchange、切换 / 新建工作空间、退出登录都经过离开拦截", () => {
  const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const route = read("src/app/useRoute.ts");
  assert.match(route, /requestLeave\(\(\) => \{\s*location\.hash = hash;/, "go() 要经过 requestLeave");
  assert.match(route, /if \(isLeaveBlocked\(\)\) \{/, "hashchange 要检查 isLeaveBlocked");
  assert.equal((read("src/app/WorkspaceMenu.tsx").match(/requestLeave\(/g) ?? []).length, 2, "切换和新建工作空间两处");
  assert.match(read("src/app/UserMenu.tsx"), /requestLeave\(\(\) => void signOut\(\)\)/);
});

test("UnsavedBar：墨色浮条；写明调试仍在用旧配置；主按钮文字可以是「保存并重试」", () => {
  const html = renderToStaticMarkup(h(UnsavedBar, { note: "调试仍在用旧配置", primaryLabel: "保存并重试", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(html, /有未保存的更改 · 调试仍在用旧配置/);
  assert.match(html, />放弃<\/button>/);
  assert.match(html, />保存并重试<\/button>/);
  // 浮条本身是墨色：排除掉幽灵按钮的 hover:bg-ink-inverse/10
  assert.match(html, /class="[^"]*\sbg-ink\s/);
  assert.match(html, /shadow-pop/);
  // 浏览器脚本用 getByRole("status", { name: "未保存的更改" }) 定位浮条上的按钮
  assert.match(html, /role="status"[^>]*aria-label="未保存的更改"/);
  const plain = renderToStaticMarkup(h(UnsavedBar, { note: null, primaryLabel: "保存", saving: false, onDiscard() {}, onSave() {} }));
  assert.match(plain, />有未保存的更改</);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-unsaved.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/app/leaveGuard.ts'`。

- [ ] **Step 3：实现 `src/app/leaveGuard.ts`**

```ts
/**
 * 离开页面前的拦截（spec §9.4）。同一时间只有一个页面注册（Agent 编辑器）。
 * - 路由跳转：go() 与 hashchange（链接、浏览器前进后退、手动改地址）都经过 requestLeave（useRoute.ts）；
 * - 切换 / 新建工作空间、退出登录：调用方用 requestLeave 包住真正的动作；
 * - 关闭或刷新标签页：页面自己挂 beforeunload，这里不管。
 * 页面在 ask 里弹确认框；用户确认后，页面先放弃更改（让 isBlocking() 变成 false），再调用 leave()。
 */
export type LeaveGuard = { isBlocking: () => boolean; ask: (leave: () => void) => void };

export function createLeaveGuards() {
  let current: LeaveGuard | null = null;
  return {
    set(g: LeaveGuard): () => void {
      current = g;
      return () => {
        if (current === g) current = null;
      };
    },
    isBlocked: (): boolean => !!current && current.isBlocking(),
    /** 没被拦就立刻 leave() 并返回 true；被拦下返回 false，由页面确认后再调用 leave()。 */
    request(leave: () => void): boolean {
      if (current && current.isBlocking()) {
        current.ask(leave);
        return false;
      }
      leave();
      return true;
    },
  };
}

const guards = createLeaveGuards();
export const setLeaveGuard = guards.set;
export const isLeaveBlocked = guards.isBlocked;
export const requestLeave = guards.request;
```

- [ ] **Step 4：`src/app/useRoute.ts` 整个替换为**

```ts
import { useEffect, useState } from "react";
import { isLeaveBlocked, requestLeave } from "./leaveGuard";
import { fromLegacy, parseHash, toHash, type Route } from "./routes";

/** 读取当前路由；如果地址不是规范形式（旧链接、多余的斜杠等），用 replaceState 就地改写，不留下历史记录。 */
function readRoute(): Route {
  const route = parseHash(location.hash);
  const canonical = toHash(route);
  if (location.hash !== canonical) history.replaceState(null, "", canonical);
  return route;
}

/**
 * 当前路由。所有跳转最后都表现为 hashchange（go()、链接、浏览器前进后退、手动改地址），这里是离开拦截的总入口：
 * 页面有未保存的更改时，先把地址栏改回当前页（replaceState 不会再触发 hashchange，m2-facts §8.2 实测），
 * 再交给页面确认；页面放弃更改后再真正跳过去（spec §9.4）。
 */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    let shown = location.hash;
    const onChange = () => {
      if (location.hash === shown) return;
      if (isLeaveBlocked()) {
        const target = location.hash;
        history.replaceState(null, "", shown);
        requestLeave(() => {
          location.hash = target;
        });
        return;
      }
      setRoute(readRoute());
      shown = location.hash;
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function go(route: Route) {
  const hash = toHash(route);
  if (location.hash === hash) return;
  requestLeave(() => {
    location.hash = hash;
  });
}

/**
 * 就地换成另一个路由，不留历史记录（新建 Agent 保存后，#/agents/new 换成 #/agents/<id>）。
 * 只改 hash 的 location.replace 会触发 hashchange（m2-facts §8.2 实测）。不经过离开拦截：只在刚保存成功后调用。
 */
export function replaceRoute(route: Route) {
  location.replace(toHash(route));
}

/** 给旧页面的 navigate(view, id) 用的适配器（M1–M3 页面迁移完成后删除）。 */
export function legacyNavigate(view: string, id = "") {
  go(fromLegacy(view, id));
}
```

- [ ] **Step 5：`src/app/WorkspaceMenu.tsx` 的切换与新建接入拦截**

1. 顶部加 `import { requestLeave } from "./leaveGuard";`。
2. 把

```ts
  const switchTo = async (id: string) => {
    if (id === data.workspace.id) return;
    const prev = workspaceId;
```

换成

```ts
  /** 编辑器有未保存的更改时，先确认再切换（spec §9.4） */
  const switchTo = (id: string) => {
    if (id === data.workspace.id) return;
    requestLeave(() => void doSwitch(id));
  };
  const doSwitch = async (id: string) => {
    const prev = workspaceId;
```

（函数体其余部分不变。）

3. 在 `doSwitch` 之后加：

```ts
  const createWorkspace = async () => {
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
  };
```

4. 把 `<form>` 的 `onSubmit={async (e) => { … }}` 整段换成：

```tsx
            onSubmit={(e) => {
              e.preventDefault();
              requestLeave(() => void createWorkspace());
            }}
```

- [ ] **Step 6：`src/app/UserMenu.tsx` 的退出登录接入拦截**

1. 顶部加 `import { requestLeave } from "./leaveGuard";`。
2. 在 `return (` 之前加：

```ts
  const signOut = async () => {
    try {
      await post("/auth/logout");
      onSignedOut();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
```

3. 把"退出登录"那一项的 `onSelect={async () => { … }}` 整段换成 `onSelect={() => requestLeave(() => void signOut())}`。

- [ ] **Step 7：实现 `src/features/agents/editor/UnsavedBar.tsx`**

```tsx
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * 未保存更改浮条（spec §9.4、mockup 06 选项 B）：左栏底部居中的墨色浮条，属于浮层，用 shadow-pop（裁定 M2-16）。
 * 放在左栏里，不挡右栏调试对话的输入框。
 */
export function UnsavedBar({
  note,
  primaryLabel,
  saving,
  onDiscard,
  onSave,
}: {
  note: string | null;
  primaryLabel: string;
  saving: boolean;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return (
    <div
      role="status"
      aria-label="未保存的更改"
      aria-live="polite"
      className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-lg bg-ink py-1.5 pr-1.5 pl-4 text-ui text-ink-inverse shadow-pop"
    >
      <span className="whitespace-nowrap">{`有未保存的更改${note ? ` · ${note}` : ""}`}</span>
      <Button size="sm" variant="ghost" className="text-ink-inverse hover:bg-ink-inverse/10 hover:text-ink-inverse" disabled={saving} onClick={onDiscard}>
        放弃
      </Button>
      <Button size="sm" variant="secondary" disabled={saving} onClick={onSave}>
        {saving && <Spinner label="保存中" />}
        {primaryLabel}
      </Button>
    </div>
  );
}
```

- [ ] **Step 8：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-unsaved.test.ts`
Expected：6 个用例全部 PASS。

- [ ] **Step 9：在 `AgentEditorPage.tsx` 里接上浮条、离开拦截和 beforeunload**

1. 第一行改为 `import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";`，并加三行 import：

```tsx
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { setLeaveGuard } from "@/app/leaveGuard";
import { UnsavedBar } from "./UnsavedBar";
```

2. 把从 `const actions = useAgentActions(` 到 `saveAgent` 函数结束的这一段整体换成（这些 hook 都在提前 return 之前，顺序不能挪到后面）：

```tsx
  // 离开拦截（spec §9.4）：路由跳转、切换工作空间、退出登录走 leaveGuard；关闭或刷新标签页走 beforeunload
  const blocking = canEdit && form.dirty && !removed;
  const blockingRef = useRef(blocking);
  blockingRef.current = blocking;
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const [discarding, setDiscarding] = useState(false);
  useEffect(() => setLeaveGuard({ isBlocking: () => blockingRef.current, ask: (leave) => setPendingLeave(() => leave) }), []);
  useEffect(() => {
    if (!blocking) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [blocking]);
  const actions = useAgentActions({
    data,
    refresh,
    onDeleted: () => {
      blockingRef.current = false;
      go({ name: "agents" });
    },
  });

  const saveAgent = async (): Promise<Resource<AgentConfig> | null> => {
    const saved = await form.save();
    if (saved && isNew) {
      // await refresh() 返回时 React 还没重新渲染，blockingRef 仍是旧值（m2-facts §8.3）：刚保存成功，手动放行
      blockingRef.current = false;
      replaceRoute({ name: "agent", agentId: saved.id });
      return null;
    }
    return saved;
  };
  const bar = { visible: blocking, note: null as string | null, primary: "保存" as "保存" | "保存并重试" };
  const onBarSave = () => void saveAgent();
```

3. 在左栏 `<section aria-label="Agent 配置" …>` 里、滚动容器 `</div>` 之后、`</section>` 之前加：

```tsx
          {bar.visible && (
            <UnsavedBar note={bar.note} primaryLabel={bar.primary} saving={form.saving} onDiscard={() => setDiscarding(true)} onSave={onBarSave} />
          )}
```

4. 在 `{actions.dialogs}` 之后加两个确认框：

```tsx
      <ConfirmDialog
        open={!!pendingLeave}
        onClose={() => setPendingLeave(null)}
        title="放弃未保存的更改？"
        description={`对「${title}」的修改还没有保存，离开后会丢失。`}
        confirmLabel="放弃更改"
        onConfirm={async () => {
          const leave = pendingLeave;
          blockingRef.current = false;
          form.discard();
          leave?.();
        }}
      />
      <ConfirmDialog
        open={discarding}
        onClose={() => setDiscarding(false)}
        title="放弃未保存的更改？"
        description="表单会恢复成上次保存的内容。"
        confirmLabel="放弃更改"
        onConfirm={async () => form.discard()}
      />
```

- [ ] **Step 10：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 5 多 6 个测试。

- [ ] **Step 11：浏览器实跑**

存为 `/tmp/m2-browser/t6.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t6", 3347, async ({ page, base, api, shot, check, seedAgent, headerSave, barButton }) => {
  const seed = await seedAgent();
  const ws2 = await api("POST", "/workspaces", { name: "第二空间" });
  check(ws2.status < 300, "建好了第二个工作空间");
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.reload();
  await page.getByRole("heading", { name: "基本信息" }).waitFor();
  const editorUrl = page.url();
  const desc = page.getByLabel("描述", { exact: true });
  const dlg = page.getByRole("alertdialog");
  await desc.click();
  await desc.fill("还没保存的描述");
  await page.getByText("有未保存的更改").waitFor();
  await shot("未保存浮条");

  // 侧栏链接
  await page.getByRole("button", { name: "资产库", exact: true }).click();
  await dlg.getByText("放弃未保存的更改？").waitFor();
  await shot("离开确认");
  await dlg.getByRole("button", { name: "取消", exact: true }).click();
  check(page.url() === editorUrl && (await desc.inputValue()) === "还没保存的描述", "取消后留在编辑器，草稿还在");

  // 浏览器后退
  await page.evaluate(() => history.back());
  await dlg.getByText("放弃未保存的更改？").waitFor();
  await dlg.getByRole("button", { name: "取消", exact: true }).click();
  check(page.url() === editorUrl && (await desc.inputValue()) === "还没保存的描述", "后退也被拦下，草稿还在");

  // 分区里的「管理 ↗」（能力分区有三个，用 Skills 分组限定）
  await page.locator("#agent-field-skillIds").getByRole("button", { name: "管理", exact: true }).click();
  await dlg.getByText("放弃未保存的更改？").waitFor();
  await dlg.getByRole("button", { name: "取消", exact: true }).click();

  // 刷新 / 关闭标签页：beforeunload
  const kind = new Promise((resolve) =>
    page.once("dialog", async (d) => {
      resolve(d.type());
      await d.dismiss();
    }),
  );
  await page.evaluate(() => location.reload()).catch(() => {});
  check((await kind) === "beforeunload", "刷新页面时浏览器弹出离开确认");
  await page.waitForTimeout(300);
  check((await desc.inputValue()) === "还没保存的描述", "取消刷新后草稿还在");

  // 切换工作空间（Review Focus 1）
  await page.getByRole("button", { name: /Martech 工作空间/ }).click();
  await page.getByRole("menuitem", { name: /第二空间/ }).click();
  await dlg.getByText("放弃未保存的更改？").waitFor();
  await shot("切换工作空间确认");
  await dlg.getByRole("button", { name: "取消", exact: true }).click();
  check(page.url() === editorUrl, "取消后仍在原工作空间的编辑器里");
  await page.getByRole("button", { name: /Martech 工作空间/ }).click();
  await page.getByRole("menuitem", { name: /第二空间/ }).click();
  await dlg.getByRole("button", { name: "放弃更改", exact: true }).click();
  await page.waitForURL((u) => u.hash === "#/");
  check((await page.evaluate(() => localStorage.getItem("pi-workspace"))) === ws2.body.id, "确认后切到了第二空间");

  // 回到原空间：浮条上的「放弃」，以及保存之后可以直接离开
  await page.getByRole("button", { name: /第二空间/ }).click();
  await page.getByRole("menuitem", { name: /Martech 工作空间/ }).click();
  await page.waitForURL((u) => u.hash === "#/");
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.getByRole("heading", { name: "基本信息" }).waitFor();
  await desc.fill("会被放弃的描述");
  await barButton("放弃").click();
  await dlg.getByRole("button", { name: "放弃更改", exact: true }).click();
  await page.getByText("有未保存的更改").waitFor({ state: "detached" });
  check((await desc.inputValue()) !== "会被放弃的描述", "放弃后表单恢复成保存过的内容");
  await desc.fill("保存后可以直接离开");
  // 这次点浮条上的「保存」（页头那个在 t3–t5 里点过）
  await barButton("保存").click();
  await page.getByText("Agent 已保存").waitFor();
  await page.getByRole("button", { name: "资产库", exact: true }).click();
  await page.waitForURL(/#\/assets$/);
  check((await dlg.count()) === 0, "保存之后离开不再弹确认");
});
```

Run: `npm run build && node /tmp/m2-browser/t6.mjs`
Expected：最后一行"全部通过"。如果 beforeunload 那条没弹出，先确认页面在刷新前有过真实点击（Chrome 只对有过用户操作的页面弹这个确认），不要删掉这条断言。

- [ ] **Step 12：提交**

```bash
FILES="src/app/leaveGuard.ts src/app/useRoute.ts src/app/WorkspaceMenu.tsx src/app/UserMenu.tsx src/features/agents/editor/UnsavedBar.tsx src/features/agents/editor/AgentEditorPage.tsx tests/agent-unsaved.test.ts"
git add $FILES
git commit -m "feat(agents): 未保存更改浮条与离开保护——路由跳转、后退、刷新、切换工作空间、退出登录前先确认

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 7：历史版本抽屉与回滚（含失效引用、载入到编辑器）

**Files:**
- Create: `src/features/agents/versions.ts`, `src/features/agents/editor/HistoryDrawer.tsx`
- Modify: `src/features/agents/editor/AgentEditorPage.tsx`（页头"历史版本"按钮与抽屉）
- Test: `tests/agent-versions.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `DRAFT_KEYS`、`FIELD_LABEL`、`ID_LISTS`、`danglingRefs`、`draftFromConfig`、`normalizeAgent`、`sameValue`、`stripDangling`；Task 3 的 `form.resetTo`、`form.replaceDraft`、`EditorHeader` 的 `onHistory`；Task 6 的 `blocking`。
- Produces：
  - `versions.ts`：`type AgentVersion = { id; version; name; data; createdAt; createdBy }`（字段与 `GET /resources/:id/versions` 的实测响应一致，m2-facts §2.1）、`type FieldChange = { key; label; before; after }`、`diffAgent(from, to, resources): FieldChange[]`、`versionSummary(changes)`、`type MissingRef`、`missingReferences(data, resources): MissingRef[]`、`describeMissing(missing)`、`draftFromVersion(version, resources): AgentDraft`；
  - `HistoryDrawer({ open, onClose, agent, resources, canEdit, dirty, onRolledBack, onLoad })`。

- [ ] **Step 1：写失败测试 `tests/agent-versions.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { describeMissing, diffAgent, draftFromVersion, missingReferences, versionSummary } from "../src/features/agents/versions.ts";

const resources = [
  { id: "skill_1", kind: "skill", name: "landing-page-diagnosis" },
  { id: "tool_1", kind: "tool", name: "示例营销指标" },
  { id: "prov_1", kind: "provider", name: "团队默认模型" },
] as any[];

test("diffAgent：只列出变化的字段，按页面顺序；值换成人能看懂的写法（布尔、枚举、引用的资源名）", () => {
  const changes = diffAgent(
    { name: "旧名字", data: { prompt: "p", memoryEnabled: false, status: "draft", toolIds: ["tool_1"], providerId: "demo" } },
    { name: "新名字", data: { prompt: "p", memoryEnabled: true, status: "ready", toolIds: [], providerId: "prov_1" } },
    resources,
  );
  assert.deepEqual(
    changes.map((c) => [c.label, c.before, c.after]),
    [
      ["名称", "旧名字", "新名字"],
      ["工具", "示例营销指标", "（无）"],
      ["使用长期记忆", "关闭", "开启"],
      ["模型连接", "演示模型", "团队默认模型"],
      ["状态", "草稿", "就绪"],
    ],
  );
});

test("diffAgent：老版本缺字段时按默认值补齐再比较；长提示词截断并写出总字数；已删除的资源写明", () => {
  const changes = diffAgent(
    { name: "A", data: { prompt: "字".repeat(100), skillIds: ["skill_gone"] } },
    { name: "A", data: { prompt: "短", skillIds: [], artifactEnabled: true, starters: [] } },
    resources,
  );
  assert.deepEqual(changes.map((c) => c.key), ["prompt", "skillIds"]);
  assert.equal(changes[0].before, "字".repeat(80) + "…（共 100 字）");
  assert.equal(changes[1].before, "已删除的 Skill");
});

test("versionSummary：没有差异、不超过 3 项、超过 3 项", () => {
  const c = (label: string) => ({ key: "name", label, before: "", after: "" }) as any;
  assert.equal(versionSummary([]), "与当前配置相同");
  assert.equal(versionSummary([c("名称"), c("指令")]), "与当前相比：名称、指令不同");
  assert.equal(versionSummary([c("名称"), c("指令"), c("工具"), c("状态")]), "与当前相比：名称、指令、工具等 4 项不同");
});

test("missingReferences / describeMissing：列出版本里已经不存在的 Skill、工具、MCP、子 Agent 和模型连接（Review Focus 3）", () => {
  const m = missingReferences(
    { prompt: "p", skillIds: ["skill_1", "skill_gone"], toolIds: ["tool_gone", "tool_gone2"], subAgentIds: ["agent_gone"], providerId: "prov_gone" },
    resources,
  );
  assert.deepEqual(m, [
    { key: "skillIds", id: "skill_gone" },
    { key: "toolIds", id: "tool_gone" },
    { key: "toolIds", id: "tool_gone2" },
    { key: "subAgentIds", id: "agent_gone" },
    { key: "providerId", id: "prov_gone" },
  ]);
  assert.equal(describeMissing(m), "1 个 Skill、2 个工具、1 个子 Agent、1 个模型连接");
  assert.deepEqual(missingReferences({ prompt: "p", providerId: "prov_1", toolIds: ["tool_1"] }, resources), []);
});

test("draftFromVersion：去掉失效的列表引用；已删除的模型连接保留，交给校验提示重新选择，不悄悄换成演示模型", () => {
  const d = draftFromVersion({ name: "旧名字", data: { prompt: "p", skillIds: ["skill_1", "skill_gone"], providerId: "prov_gone", maxTurns: 8 } }, resources);
  assert.equal(d.name, "旧名字");
  assert.deepEqual(d.skillIds, ["skill_1"]);
  assert.equal(d.providerId, "prov_gone");
  assert.equal(d.maxTurns, "8");
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-versions.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/versions.ts'`。

- [ ] **Step 3：实现 `src/features/agents/versions.ts`**

```ts
/**
 * 历史版本（spec §9.6）的纯函数。版本 = 那次保存之前的配置快照；createdAt 是存档时间（m2-facts §2.1，裁定 M2-5）。
 * 回滚时服务端会重新校验引用，版本里引用了已删除的资源就必然 404（m2-facts §2.3）：前端提前算出来（裁定 M2-4）。
 */
import type { AgentConfig, Resource } from "../../../shared/types";
import {
  DRAFT_KEYS,
  FIELD_LABEL,
  danglingRefs,
  draftFromConfig,
  normalizeAgent,
  sameValue,
  stripDangling,
  type AgentDraft,
  type DraftKey,
  type IdListKey,
} from "./model";

export type AgentVersion = { id: string; version: number; name: string; data: Partial<AgentConfig>; createdAt: number; createdBy: string };
export type FieldChange = { key: DraftKey; label: string; before: string; after: string };
export type MissingRef = { key: IdListKey | "providerId"; id: string };

// 以拉丁字母开头的名词前面带一个空格："1 个 Skill"、"已删除的 Skill"
const NOUN: Record<MissingRef["key"], string> = { skillIds: " Skill", toolIds: "工具", mcpIds: " MCP 服务", subAgentIds: "子 Agent", providerId: "模型连接" };
const COLOR_LABEL: Record<string, string> = { blue: "蓝色", violet: "紫色", teal: "青色" };
const REASONING_LABEL: Record<string, string> = { off: "关闭", minimal: "最少", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最大" };
const BOOLEAN_KEYS = new Set<DraftKey>(["memoryEnabled", "memoryWrite", "artifactEnabled"]);
const LIST_KEYS = new Set<DraftKey>(["skillIds", "toolIds", "mcpIds", "subAgentIds"]);

function display(key: DraftKey, d: AgentDraft, resources: Resource[]): string {
  const v = d[key];
  if (BOOLEAN_KEYS.has(key)) return v ? "开启" : "关闭";
  if (LIST_KEYS.has(key)) {
    const ids = v as string[];
    return ids.length ? ids.map((id) => resources.find((r) => r.id === id)?.name ?? `已删除的${NOUN[key as IdListKey]}`).join("、") : "（无）";
  }
  switch (key) {
    case "color":
      return COLOR_LABEL[v as string] ?? String(v);
    case "status":
      return v === "ready" ? "就绪" : "草稿";
    case "reasoningLevel":
      return REASONING_LABEL[v as string] ?? String(v);
    case "providerId":
      return v === "demo" ? "演示模型" : (resources.find((r) => r.id === v)?.name ?? "已删除的模型连接");
    case "autoApprove":
      return (v as string[]).join("、") || "（无）";
    case "starters": {
      const s = (v as string[]).map((x) => x.trim()).filter(Boolean);
      return s.length ? s.join(" / ") : "（无）";
    }
    case "prompt": {
      const t = v as string;
      return t.length > 80 ? `${t.slice(0, 80)}…（共 ${t.length} 字）` : t || "（空）";
    }
    default:
      return String(v).trim() || "（空）";
  }
}

/** 从 from 变到 to 改了哪些字段。抽屉里 from 是这个版本，to 是当前已保存的配置。 */
export function diffAgent(
  from: { name: string; data: Partial<AgentConfig> },
  to: { name: string; data: Partial<AgentConfig> },
  resources: Resource[],
): FieldChange[] {
  const a = draftFromConfig(from.name, from.data);
  const b = draftFromConfig(to.name, to.data);
  return DRAFT_KEYS.filter((k) => !sameValue(k, a[k], b[k])).map((k) => ({
    key: k,
    label: FIELD_LABEL[k],
    before: display(k, a, resources),
    after: display(k, b, resources),
  }));
}

export function versionSummary(changes: FieldChange[]): string {
  if (!changes.length) return "与当前配置相同";
  const head = changes.slice(0, 3).map((c) => c.label).join("、");
  return changes.length > 3 ? `与当前相比：${head}等 ${changes.length} 项不同` : `与当前相比：${head}不同`;
}

export function missingReferences(data: Partial<AgentConfig>, resources: Resource[]): MissingRef[] {
  const d = normalizeAgent(data);
  const out: MissingRef[] = danglingRefs(d, resources);
  if (d.providerId !== "demo" && !resources.some((r) => r.kind === "provider" && r.id === d.providerId)) out.push({ key: "providerId", id: d.providerId });
  return out;
}

export function describeMissing(missing: MissingRef[]): string {
  const counts = new Map<string, number>();
  for (const m of missing) counts.set(NOUN[m.key], (counts.get(NOUN[m.key]) ?? 0) + 1);
  return [...counts].map(([noun, n]) => `${n} 个${noun}`).join("、");
}

/** "载入到编辑器"：去掉失效的列表引用；已删除的模型连接保留，交给 validateAgent 提示用户重新选择。 */
export function draftFromVersion(v: Pick<AgentVersion, "name" | "data">, resources: Resource[]): AgentDraft {
  return draftFromConfig(v.name, stripDangling(normalizeAgent(v.data), resources));
}
```

`versionSummary` 的"等"前面不加空格：`名称、指令、工具等 4 项不同`，与测试一致。

- [ ] **Step 4：实现 `src/features/agents/editor/HistoryDrawer.tsx`**

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, History, RotateCcw } from "lucide-react";
import { api, post } from "@/api";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AgentDraft } from "../model";
import { describeMissing, diffAgent, draftFromVersion, missingReferences, versionSummary, type AgentVersion } from "../versions";

type Pending = { kind: "rollback" | "load"; version: AgentVersion };

/**
 * 历史版本抽屉（spec §9.6）：GET /resources/:id/versions；展开一行看这个版本与当前版本的字段差异。
 * 回滚只给可编辑的用户，需要确认；有未保存的更改时，确认框写明会先放弃。
 * 版本引用了已删除的资源时不给回滚，改为"载入到编辑器"（裁定 M2-4）。查看者能看、不能回滚（版本接口不检查角色，spec §21）。
 */
export function HistoryDrawer({
  open,
  onClose,
  agent,
  resources,
  canEdit,
  dirty,
  onRolledBack,
  onLoad,
}: {
  open: boolean;
  onClose: () => void;
  agent: Resource<AgentConfig>;
  resources: Resource[];
  canEdit: boolean;
  dirty: boolean;
  onRolledBack: (rolled: Resource<AgentConfig>) => void;
  onLoad: (draft: AgentDraft, version: number) => void;
}) {
  const [versions, setVersions] = useState<AgentVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // 关闭动画期间 pending 已经是 null，标题要继续显示刚才那个版本号
  const last = useRef<Pending | null>(null);
  if (pending) last.current = pending;
  const shown = pending ?? last.current;

  const load = useCallback(async () => {
    setError(null);
    try {
      setVersions(await api<AgentVersion[]>(`/resources/${agent.id}/versions`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [agent.id]);
  // 打开时读取；打开期间 Agent 又保存了（updatedAt 变了）就重读
  useEffect(() => {
    if (open) void load();
  }, [open, load, agent.updatedAt]);

  const loadVersion = (v: AgentVersion) => {
    onLoad(draftFromVersion(v, resources), v.version);
    onClose();
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        eyebrow="历史版本"
        title={agent.name}
        description="每次保存时，保存前的配置会存为一个版本；在会话里勾选「以后自动允许」、回滚也各算一次。最多保留 20 个版本。"
      >
        <p className="mt-0 mb-3 text-caption text-ink-3">{`当前 · 保存于 ${formatTime(agent.updatedAt)}`}</p>
        {error ? (
          <div role="alert" className="flex items-center gap-3 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
            <span className="min-w-0 flex-1">{`读取历史版本失败：${error}`}</span>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              重试
            </Button>
          </div>
        ) : !versions ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : versions.length === 0 ? (
          <EmptyState compact icon={History} title="还没有历史版本" description="下一次保存时，当前配置会存为第一个版本。" />
        ) : (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {versions.map((v) => {
              const changes = diffAgent(v, agent, resources);
              const missing = missingReferences(v.data, resources);
              const isOpen = expanded === v.version;
              return (
                <li key={v.id} className="rounded-lg border border-border-soft bg-surface">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : v.version)}
                    className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:shadow-focus"
                  >
                    <span className="font-mono text-ui font-semibold text-ink">{`v${v.version}`}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-caption text-ink-3">{`存档于 ${formatTime(v.createdAt)}`}</span>
                      <span className="block text-ui text-ink-2">{versionSummary(changes)}</span>
                    </span>
                    <ChevronDown aria-hidden className={cn("mt-0.5 size-4 text-ink-3 transition-transform duration-120", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && (
                    <div className="flex flex-col gap-3 border-t border-divider px-3 py-3">
                      {changes.length > 0 && (
                        <table className="w-full border-collapse text-caption">
                          <thead>
                            <tr className="text-left text-ink-3">
                              <th className="w-24 pb-1 font-normal">字段</th>
                              <th className="pb-1 font-normal">这个版本</th>
                              <th className="pb-1 font-normal">当前</th>
                            </tr>
                          </thead>
                          <tbody>
                            {changes.map((c) => (
                              <tr key={c.key} className="align-top">
                                <td className="py-1 pr-2 text-ink-2">{c.label}</td>
                                <td className="py-1 pr-2 break-words text-ink">{c.before}</td>
                                <td className="py-1 break-words text-ink">{c.after}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {missing.length > 0 && (
                        <p className="m-0 text-caption text-warn-fg">{`这个版本引用的 ${describeMissing(missing)}已被删除，不能直接回滚。可以把其余配置载入编辑器，检查后再保存。`}</p>
                      )}
                      {canEdit && (
                        <div className="flex gap-2">
                          {missing.length === 0 ? (
                            <Button size="sm" variant="secondary" onClick={() => setPending({ kind: "rollback", version: v })}>
                              <RotateCcw />
                              回滚到此版本
                            </Button>
                          ) : (
                            <Button size="sm" variant="secondary" onClick={() => (dirty ? setPending({ kind: "load", version: v }) : loadVersion(v))}>
                              载入到编辑器
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Drawer>
      <ConfirmDialog
        open={pending?.kind === "rollback"}
        onClose={() => setPending(null)}
        title={`回滚到 v${shown?.version.version ?? ""}？`}
        description={`${dirty ? "你还有未保存的更改，回滚会先放弃它们。" : ""}当前配置会先存为一个新版本，然后恢复成这个版本的全部内容，包括名称和免审批白名单。`}
        confirmLabel={dirty ? "放弃更改并回滚" : "回滚"}
        tone="primary"
        errorPrefix="回滚失败："
        successMessage={`已回滚到 v${shown?.version.version ?? ""}`}
        onConfirm={async () => {
          const v = pending!.version;
          const rolled = await post<Resource<AgentConfig>>(`/resources/${agent.id}/rollback`, { version: v.version });
          onRolledBack(rolled);
          await load();
        }}
      />
      <ConfirmDialog
        open={pending?.kind === "load"}
        onClose={() => setPending(null)}
        title={`载入 v${shown?.version.version ?? ""} 到编辑器？`}
        description="你还有未保存的更改，载入会先放弃它们。载入后检查一下，点「保存」才会生效。"
        confirmLabel="放弃更改并载入"
        onConfirm={async () => loadVersion(pending!.version)}
      />
    </>
  );
}
```

`describeMissing` 的结果后面直接接"已被删除"，不加空格：`这个版本引用的 1 个工具已被删除`。

- [ ] **Step 5：运行测试，确认通过**

Run: `node --import tsx --test tests/agent-versions.test.ts`
Expected：5 个用例全部 PASS。

- [ ] **Step 6：在 `AgentEditorPage.tsx` 里接上历史抽屉**

1. 加 import：

```tsx
import { toast } from "sonner";
import { HistoryDrawer } from "./HistoryDrawer";
```

2. 在 `const [discarding, setDiscarding] = useState(false);` 之后加 `const [historyOpen, setHistoryOpen] = useState(false);`。
3. 给 `<EditorHeader …>` 加一个 prop：`onHistory={original ? () => setHistoryOpen(true) : undefined}`。
4. 在 `{actions.dialogs}` 之后加：

```tsx
      {original && (
        <HistoryDrawer
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          agent={original}
          resources={data.resources}
          canEdit={canEdit}
          dirty={blocking}
          onRolledBack={(rolled) => {
            // 确认框已经说明会放弃未保存的更改：以回滚结果为准重置表单
            form.resetTo(rolled);
            void refresh().catch(() => {});
          }}
          onLoad={(draft, version) => {
            form.replaceDraft(draft);
            toast.info(`已载入 v${version}，检查后点「保存」才会生效`);
          }}
        />
      )}
```

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build`
Expected：全部通过，比 Task 6 多 5 个测试。

- [ ] **Step 8：浏览器实跑**

存为 `/tmp/m2-browser/t7.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t7", 3348, async ({ page, base, api, shot, check, becomeViewer, seedAgent, headerSave, barButton }) => {
  const seed = await seedAgent();
  const origDesc = seed.data.description;
  const put = (data, name = seed.name) => api("PUT", `/resources/${seed.id}`, { kind: "agent", name, data });
  await put({ ...seed.data, description: "第一次修改" });
  await put({ ...seed.data, description: "第二次修改" });
  const drawer = page.getByRole("dialog");
  const confirm = page.getByRole("alertdialog");
  const openHistory = async () => {
    await page.getByRole("button", { name: "历史版本", exact: true }).click();
    await drawer.getByText(/最多保留 20 个版本/).waitFor();
  };
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.reload();
  await page.getByRole("heading", { name: "基本信息" }).waitFor();
  await openHistory();
  check((await drawer.getByText(/^存档于 /).count()) === 2, "两次保存留下两个版本");
  await drawer.getByRole("button", { name: /^v1\D/ }).click();
  await drawer.getByRole("cell", { name: "描述", exact: true }).waitFor();
  check(await drawer.getByRole("cell", { name: "第二次修改", exact: true }).isVisible(), "差异里列出当前值");
  await shot("历史-展开 v1");
  await drawer.getByRole("button", { name: "回滚到此版本", exact: true }).click();
  await confirm.getByText("回滚到 v1？").waitFor();
  await confirm.getByRole("button", { name: "回滚", exact: true }).click();
  await page.getByText("已回滚到 v1").waitFor();
  check((await page.getByLabel("描述", { exact: true }).inputValue()) === origDesc, "回滚后表单恢复成 v1 的内容");
  await drawer.getByText(/^存档于 /).nth(2).waitFor();
  check((await drawer.getByText(/^存档于 /).count()) === 3, "回滚本身也存了一个版本");
  await page.keyboard.press("Escape");

  // 回滚目标引用了已删除的工具（Review Focus 3）
  const tool = (await api("POST", "/resources", { kind: "tool", name: "临时工具", data: { description: "d", type: "builtin", builtin: "current_time", schema: { type: "object", properties: {} } } })).body;
  const cur = (await api("GET", `/resources/${seed.id}`)).body;
  await put({ ...cur.data, toolIds: [...cur.data.toolIds, tool.id], description: "绑了临时工具" });
  await put({ ...cur.data, description: "解绑临时工具" });
  check((await api("DELETE", `/resources/${tool.id}`)).status === 200, "删掉临时工具");
  const withTool = (await api("GET", `/resources/${seed.id}/versions`)).body.find((v) => v.data.toolIds.includes(tool.id));
  await page.reload();
  await page.getByRole("heading", { name: "基本信息" }).waitFor();
  await openHistory();
  await drawer.getByRole("button", { name: new RegExp(`^v${withTool.version}\\D`) }).click();
  await drawer.getByText("这个版本引用的 1 个工具已被删除，不能直接回滚。可以把其余配置载入编辑器，检查后再保存。").waitFor();
  check((await drawer.getByRole("button", { name: "回滚到此版本" }).count()) === 0, "引用失效的版本不给回滚按钮");
  await shot("历史-引用失效");
  await drawer.getByRole("button", { name: "载入到编辑器", exact: true }).click();
  await page.getByText("有未保存的更改").waitFor();
  check((await page.getByLabel("描述", { exact: true }).inputValue()) === "绑了临时工具", "载入了那个版本的内容");
  await headerSave().click();
  await page.getByText("Agent 已保存").waitFor();
  check(!(await api("GET", `/resources/${seed.id}`)).body.data.toolIds.includes(tool.id), "保存时去掉了已删除的工具");

  // 有未保存的更改时回滚：确认框写明会先放弃
  await page.getByLabel("描述", { exact: true }).fill("未保存的修改");
  await openHistory();
  await drawer.getByRole("button", { name: /^v1\D/ }).click();
  await drawer.getByRole("button", { name: "回滚到此版本", exact: true }).click();
  await confirm.getByText(/你还有未保存的更改，回滚会先放弃它们/).waitFor();
  check(await confirm.getByRole("button", { name: "放弃更改并回滚", exact: true }).isVisible(), "确认按钮写明会放弃更改");
  await shot("有改动时回滚");
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await page.keyboard.press("Escape");
  await barButton("放弃").click();
  await confirm.getByRole("button", { name: "放弃更改", exact: true }).click();
  await page.getByText("有未保存的更改").waitFor({ state: "detached" });

  // 查看者能看历史，不能回滚
  await becomeViewer();
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.getByRole("heading", { name: "基本信息" }).waitFor();
  await openHistory();
  await drawer.getByRole("button", { name: /^v1\D/ }).click();
  await drawer.getByRole("columnheader", { name: "字段", exact: true }).waitFor();
  check((await drawer.getByRole("button", { name: "回滚到此版本" }).count()) === 0, "查看者看不到「回滚到此版本」");
  await shot("查看者-历史");
});
```

Run: `npm run build && node /tmp/m2-browser/t7.mjs`
Expected：最后一行"全部通过"。

- [ ] **Step 9：提交**

```bash
FILES="src/features/agents/versions.ts src/features/agents/editor/HistoryDrawer.tsx src/features/agents/editor/AgentEditorPage.tsx tests/agent-versions.test.ts"
git add $FILES
git commit -m "feat(agents): 编辑器历史版本抽屉——字段差异、回滚确认、引用失效时载入到编辑器，查看者只读

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 8：右栏调试对话（组合 M1 的会话部件），保存并发送、保存并重试、重新开始、在会话中打开

**Files:**
- Create: `src/features/agents/debug.ts`, `src/features/agents/editor/DebugHeader.tsx`, `src/features/agents/editor/DebugConversation.tsx`, `src/features/agents/editor/DebugPanel.tsx`
- Modify: `src/features/agents/editor/AgentEditorPage.tsx`（左 52% / 右调试栏、浮条状态、保存后通知调试栏）
- Test: `tests/agent-debug.test.ts`
- **不修改 `src/features/conversation/*`**：`useConversation`、`Transcript`、`Composer`（`sendLabel` 已由 M1 终审修复轮加上）、`ArtifactSplit` 现有的接口已经够用。"以后自动允许"的结果不需要新回调就能回到编辑器（裁定 M2-25），所以也不给 `useConversation` 加可选参数。

**Interfaces:**
- Consumes（逐个对照 HEAD `10dc370` 的源码核实过）：
  - `useConversation({ sessionId, data, refresh })`（`src/features/conversation/useConversation.ts`）返回 `{ status: "loading" | "ready" | "notFound" | "error", loadError: string | null, retryLoad(), detail, session, title, agent, canEdit, live, transcript, composer, send(input): Promise<void>, setDraft, rename, reconnect }`：
    - `live` 是 `LiveState`（`runState.ts`），用到 `runId`、`running`、`messages`、`lastInput`（发送成功时由 reducer 的 `"sent"` 记下）、`approvals`；
    - `composer` 是 `{ value, onChange, mode, placeholder, readonlyText, onSend, onSteer, onStop }`，原样展开给 `<Composer>`；
    - `send(input)` 就是会话页的发送（失败时重新同步），成功时清空草稿；
    - 挂载时打开会话，再按 `shouldSendOutbox` 取用 outbox 发出第一条（`flows.ts` 的 `openConversation`）；
    - "以后自动允许"：先 `POST /agents/:id/auto-approve`，成功后 `refresh()`，再提交决策（`flows.ts` 的 `decideApproval`）。
  - `Transcript(props: TranscriptData & { variant: "page" | "panel"; activeArtifact?: string | null; onOpenArtifact(a: OpenArtifact) })`（`Transcript.tsx`）；`panel` 是 `w-full gap-5 px-4 py-4`，滚动容器由调用方提供。
  - `Composer` 的 props：`value, onChange, mode, placeholder, onSend, onSteer, onStop, onUnarchive?, readonlyText?, leading?, hint?, autoFocus?, sendLabel?`。传了 `sendLabel` 时，空闲与发送中的主按钮是"箭头 + 文字"的 accent 按钮；超过 30000 字时禁用发送并提示（M1 终审 M10）。
  - `composerMode({ draft, running, sending, archived, canEdit })`（`composerMode.ts`）。
  - `ArtifactSplit({ artifact, onClose, onSave? })`、`type OpenArtifact = { title: string; content: string }`（`ArtifactSplit.tsx`，Esc 关闭）。
  - `SaveArtifactDialog({ open, onClose, artifact, sessionArtifacts, agentId, sessionId, onSaved })`。
  - `useStickToBottom(el) → { atBottom, scrollToBottom }`、`useApprovalInView(root, approvalIds): boolean`。
  - `setOutbox(sessionId, input)`（`outbox.ts`）；`lastUserText(messages)`、`type LiveState`（`runState.ts`）。
  - `DEBUG_PREFIX = "调试 · "`（`src/app/sessions.ts`）；`POST /sessions {agentId, name?: ≤120 字}`，名字不是"新会话"时第一次运行不会改名（`server/api.ts` 第 688–700、799 行）。
  - Task 1 的 `normalizeAgent`；Task 3 的 `replaceRoute`、`useAgentForm`（`save`、`dirty`、`saving`）；Task 6 的 `blocking`、`blockingRef`、`saveAgent`、`bar`、`onBarSave`、`UnsavedBar({ note, primaryLabel, saving, onDiscard, onSave })`。
- Produces：
  - `debug.ts`：`debugSessionName(agentName)`、`type DebugStatus = { hasHistory: boolean; running: boolean; lastInput: string | null }`、`EMPTY_DEBUG`、`debugStatusOf(live: Pick<LiveState, "messages" | "running" | "lastInput">): DebugStatus`、`type BarState`、`unsavedBarState({ dirty, debug }): BarState`、`setDebugHandoff(agentId, input)`、`takeDebugHandoff(agentId)`；
  - `DebugHeader({ savedDuringRun, running, canOpen, canRestart, onOpen, onRestart })`：调试栏头，不依赖 `@/api`；
  - `DebugConversation({ sessionId, data, refresh, needsSave, saveFirst, onStatus, onNewRun })`：一个调试会话的窄栏，由 DebugPanel 以 sessionId 为 key 挂载；
  - `DebugPanel({ data, agentId, agent, dirty, refresh, saveFirst, onStatus, handleRef })`、`type DebugHandle = { retry(saved): Promise<void>; noteSaved(): void }`。`noteSaved` 由编辑器在保存成功后调用：调试运行中保存时，调试栏记下 `savedDuringRun`，栏头显示"配置已更新，下一条消息起生效"；下一次运行开始或「重新开始」时清零（裁定 M2-10）。

**与 HEAD 不符时的处理办法**：上面 Consumes 里 M1 的部分以 `10dc370` 为准。M1 终审的复审可能还会小改 `useConversation` 的内部实现，但接口大概率不变。动手前：
1. 执行 `git diff 10dc370..HEAD -- src/features/conversation/ src/app/sessions.ts src/app/useRoute.ts`。没有改动，或者只改了函数内部、Consumes 里列的名字和类型都没变：照做。
2. 名字或字段变了（例如 `composer` 里的某个键改了名、`Transcript` 的 props 换了名字），但能力还在：在 `DebugConversation` / `DebugPanel` 里按新名字接线，行为不变。在 Task 报告里逐条写明对应关系。
3. 本 Task 依赖的能力没有了：`send(input)` 不再返回、`Transcript` 不再接受 `variant="panel"`、`useConversation` 不再在挂载时取用 outbox、自动允许之后不再 `refresh()`。这时停下来，把 diff 报给控制端。不要自行修改 `src/features/conversation/*`。
4. 无论哪种情况，`src/features/conversation/*` 都不在本 Task 的提交里（Step 8 会检查）。

- [ ] **Step 1：写失败测试 `tests/agent-debug.test.ts`**

```ts
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEBUG_PREFIX } from "../src/app/sessions.ts";
import { EMPTY_DEBUG, debugSessionName, debugStatusOf, setDebugHandoff, takeDebugHandoff, unsavedBarState } from "../src/features/agents/debug.ts";
import { DebugHeader } from "../src/features/agents/editor/DebugHeader.tsx";

const msg = (role: "user" | "assistant", content: string) => ({ id: content, role, content, createdAt: 1 }) as any;

test("debugSessionName：以「调试 · 」开头（侧栏据此显示调试标签，spec §15.3），截断到 120 字", () => {
  assert.equal(debugSessionName("落地页诊断助手"), "调试 · 落地页诊断助手");
  assert.ok(debugSessionName("x").startsWith(DEBUG_PREFIX));
  assert.equal(debugSessionName("名".repeat(200)).length, 120);
});

test("debugStatusOf：没发过消息是空的；有记录后给出最近一次输入——本页发出的优先，没有就取最后一条用户消息", () => {
  assert.deepEqual(debugStatusOf({ messages: [], running: false, lastInput: null }), EMPTY_DEBUG);
  assert.deepEqual(debugStatusOf({ messages: [], running: true, lastInput: "诊断本周落地页" }), { hasHistory: true, running: true, lastInput: "诊断本周落地页" });
  assert.deepEqual(debugStatusOf({ messages: [msg("user", " 第一条 "), msg("assistant", "回复")], running: false, lastInput: null }), {
    hasHistory: true,
    running: false,
    lastInput: "第一条",
  });
  assert.equal(debugStatusOf({ messages: [msg("user", "旧的")], running: false, lastInput: "新的" }).lastInput, "新的");
});

test("unsavedBarState（Review Focus 5）：没改动不显示；调试区有历史时写明仍在用旧配置并给「保存并重试」；调试运行中只给「保存」", () => {
  assert.equal(unsavedBarState({ dirty: false, debug: EMPTY_DEBUG }).visible, false);
  assert.deepEqual(unsavedBarState({ dirty: true, debug: EMPTY_DEBUG }), { visible: true, note: null, primary: "保存" });
  const history = { hasHistory: true, running: false, lastInput: "诊断本周落地页" };
  assert.deepEqual(unsavedBarState({ dirty: true, debug: history }), { visible: true, note: "调试仍在用旧配置", primary: "保存并重试" });
  assert.deepEqual(unsavedBarState({ dirty: true, debug: { ...history, running: true } }), { visible: true, note: "调试仍在用旧配置", primary: "保存" });
});

test("调试交接：新建 Agent 保存后，新挂载的编辑器取一次就删", () => {
  setDebugHandoff("agent_1", "你好");
  assert.equal(takeDebugHandoff("agent_1"), "你好");
  assert.equal(takeDebugHandoff("agent_1"), null);
  assert.equal(takeDebugHandoff("agent_2"), null);
});

test("DebugHeader（Review Focus 5）：默认写明用的是已保存的配置；运行中保存过就提示下一条消息起生效；运行中「重新开始」禁用并写明原因，也不给「在会话中打开」", () => {
  const base = { savedDuringRun: false, running: false, canOpen: true, canRestart: true, onOpen() {}, onRestart() {} };
  const idle = renderToStaticMarkup(h(DebugHeader, base));
  assert.match(idle, /使用已保存的配置/);
  assert.match(idle, /在会话中打开/);
  assert.match(idle, /重新开始/);
  assert.doesNotMatch(idle, /disabled=""/); // 注意：按钮的 class 里本来就有 "disabled:" 前缀，只能匹配属性
  assert.doesNotMatch(idle, /运行中，停止后才能重新开始/);

  const running = renderToStaticMarkup(h(DebugHeader, { ...base, savedDuringRun: true, running: true, canOpen: false, canRestart: false }));
  assert.match(running, /配置已更新，下一条消息起生效/);
  assert.doesNotMatch(running, /使用已保存的配置/);
  assert.doesNotMatch(running, /在会话中打开/);
  assert.match(running, /运行中，停止后才能重新开始/);
  // 这时栏头只剩「重新开始」一个按钮，它是禁用的
  assert.equal((running.match(/<button/g) ?? []).length, 1);
  assert.match(running, /<button[^>]*disabled=""/);
});
```

- [ ] **Step 2：运行，确认失败**

Run: `node --import tsx --test tests/agent-debug.test.ts`
Expected：FAIL，报错 `Cannot find module '../src/features/agents/debug.ts'`。

- [ ] **Step 3：实现 `src/features/agents/debug.ts`**

```ts
/**
 * 编辑器右栏调试对话（spec §9.3、§15.3）的纯函数。
 * - 调试会话靠名称前缀识别（DEBUG_PREFIX = "调试 · "），后端不区分；用户改名后标记就没了（spec §15.3 接受这一点）。
 * - 运行用发起时的配置跑完（m2-facts §5）：调试运行中保存过，就提示"下一条消息起生效"。
 *   这个状态只是 DebugPanel 里的一个布尔 savedDuringRun，不做配置指纹（裁定 M2-10）。
 * - 新建 Agent 时在调试栏发送：保存后编辑器以新 id 重新挂载，这条输入经 handoff 交给新实例（裁定 M2-12）。
 * 这个文件要在 node 测试里加载，不能直接或间接 import @/api。
 */
import { DEBUG_PREFIX } from "@/app/sessions";
import { lastUserText, type LiveState } from "@/features/conversation/runState";

/** 服务端 POST /sessions 的 name 上限是 120 字 */
export const debugSessionName = (agentName: string): string => (DEBUG_PREFIX + agentName).slice(0, 120);

/** 调试区的状态，编辑器据此决定浮条（unsavedBarState）。lastInput：「保存并重试」要重发的那段输入。 */
export type DebugStatus = { hasHistory: boolean; running: boolean; lastInput: string | null };
export const EMPTY_DEBUG: DebugStatus = { hasHistory: false, running: false, lastInput: null };

/**
 * 从一个调试会话的实时状态（useConversation 的 live）得出 DebugStatus。
 * lastInput 先取本页发出的（reducer 在发送成功时记下），没有就取最后一条用户消息。
 */
export function debugStatusOf(live: Pick<LiveState, "messages" | "running" | "lastInput">): DebugStatus {
  const lastInput = live.lastInput ?? lastUserText(live.messages);
  return { hasHistory: live.running || live.messages.length > 0 || lastInput !== null, running: live.running, lastInput };
}

export type BarState = { visible: boolean; note: string | null; primary: "保存" | "保存并重试" };
/** 未保存浮条（spec §9.4）：调试区正在用旧配置时追加说明；「保存并重试」要等调试运行结束（裁定 M2-10、M2-11）。 */
export function unsavedBarState(s: { dirty: boolean; debug: DebugStatus }): BarState {
  if (!s.dirty) return { visible: false, note: null, primary: "保存" };
  const old = s.debug.hasHistory;
  return { visible: true, note: old ? "调试仍在用旧配置" : null, primary: old && !s.debug.running && !!s.debug.lastInput ? "保存并重试" : "保存" };
}

const handoff = new Map<string, string>();
export const setDebugHandoff = (agentId: string, input: string) => void handoff.set(agentId, input);
export function takeDebugHandoff(agentId: string): string | null {
  const v = handoff.get(agentId) ?? null;
  handoff.delete(agentId);
  return v;
}
```

- [ ] **Step 4：实现 `src/features/agents/editor/DebugHeader.tsx`，跑测试**

```tsx
import { ArrowUpRight, FlaskConical, RotateCcw } from "lucide-react";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";

/**
 * 调试栏头（spec §9.3，mockup 06 选项 B）："调试 · 使用已保存的配置 · 在会话中打开 · ↺ 重新开始"。
 * 单独成文件、不依赖 @/api，才能在 node 里做渲染测试（tests/agent-debug.test.ts）。
 * - savedDuringRun：调试运行中保存过配置，这次运行仍用旧配置跑完（裁定 M2-10）；
 * - running：运行中「重新开始」禁用，并在旁边写明原因（裁定 M2-18）；
 * - canOpen：有对话记录、且不在运行中时才给「在会话中打开」。
 */
export function DebugHeader(p: {
  savedDuringRun: boolean;
  running: boolean;
  canOpen: boolean;
  canRestart: boolean;
  onOpen: () => void;
  onRestart: () => void;
}) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border-soft px-3.5">
      <FlaskConical aria-hidden className="size-4 shrink-0 text-ink-3" />
      <h2 className="m-0 text-ui font-semibold text-ink">调试</h2>
      {p.savedDuringRun ? (
        <StatusPill tone="warn" className="whitespace-nowrap">
          配置已更新，下一条消息起生效
        </StatusPill>
      ) : (
        <StatusPill tone="neutral" icon={null} className="whitespace-nowrap">
          使用已保存的配置
        </StatusPill>
      )}
      <span className="ml-auto" />
      {p.canOpen && (
        <Button variant="ghost" size="sm" onClick={p.onOpen}>
          在会话中打开
          <ArrowUpRight />
        </Button>
      )}
      {p.running && <span className="min-w-0 truncate text-caption text-ink-4">运行中，停止后才能重新开始</span>}
      <Button variant="ghost" size="sm" disabled={!p.canRestart} onClick={p.onRestart}>
        <RotateCcw />
        重新开始
      </Button>
    </header>
  );
}
```

Run: `node --import tsx --test tests/agent-debug.test.ts`
Expected：5 个用例全部 PASS。

- [ ] **Step 5：实现 `src/features/agents/editor/DebugConversation.tsx`**

与 `ConversationPage`（134 行）用的是同一套部件，只是排法不同：没有会话页头和 ⋯ 菜单（栏头由 DebugPanel 给出）；`Transcript` 用 `variant="panel"`；资产用浮层盖住对话区，不用 56% 的分栏（裁定 M2-24）；主按钮在有未保存的更改时是"保存并发送"。

```tsx
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, CircleAlert, MessageSquareOff } from "lucide-react";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ArtifactSplit, type OpenArtifact } from "@/features/conversation/ArtifactSplit";
import { Composer } from "@/features/conversation/Composer";
import { SaveArtifactDialog } from "@/features/conversation/SaveArtifactDialog";
import { Transcript } from "@/features/conversation/Transcript";
import { useApprovalInView } from "@/features/conversation/useApprovalInView";
import { useConversation } from "@/features/conversation/useConversation";
import { useStickToBottom } from "@/features/conversation/useStickToBottom";
import { debugStatusOf, type DebugStatus } from "../debug";

/**
 * 一个调试会话的窄栏（spec §9.3）。DebugPanel 以 sessionId 为 key 挂载它：换了会话（「重新开始」后再发送、
 * 「保存并重试」）就整个重新挂载，useConversation 重新打开会话，并按 outbox 发出第一条输入。
 * 会话编排全部在 M1 的 useConversation 里：加载与重试、outbox 首发、发送与重新同步、插话 / 停止、
 * 审批与"以后自动允许"、重新连接、资产识别。这里只做布局，与 ConversationPage 是同一套部件的另一种排法。
 * "保存并发送"：先保存，保存成功才用 c.send 发出；校验没过或保存失败时，输入留在输入框里。
 */
export function DebugConversation({
  sessionId,
  data,
  refresh,
  needsSave,
  saveFirst,
  onStatus,
  onNewRun,
}: {
  sessionId: string;
  data: Bootstrap;
  refresh: () => Promise<void>;
  /** 有未保存的更改：发送前要先保存 */
  needsSave: boolean;
  saveFirst: () => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  /** 这个会话里开始了一次新的运行（发送、重试）：DebugPanel 据此清掉"下一条消息起生效"的提示 */
  onNewRun: () => void;
}) {
  const c = useConversation({ sessionId, data, refresh });
  const [open, setOpen] = useState<OpenArtifact | null>(null);
  const [savingArtifact, setSavingArtifact] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  // 稳定引用：资产浮层的 Esc 监听不随每个流式 token 重新注册（与 ConversationPage 的 M9 相同）
  const closeArtifact = useCallback(() => setOpen(null), []);
  const { atBottom, scrollToBottom } = useStickToBottom(scrollEl);
  const approvalInView = useApprovalInView(scrollEl, c.live.approvals.map((a) => a.actionId).join());

  const { hasHistory, running, lastInput } = debugStatusOf(c.live);
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  // 发送成功（reducer 的 "sent"）会换上新的 runId：新的这次运行用的是最新保存的配置
  const runId = c.live.runId;
  const seenRun = useRef(runId);
  useEffect(() => {
    if (runId && runId !== seenRun.current) onNewRun();
    seenRun.current = runId;
  }, [runId, onNewRun]);

  const sendWithSave = async () => {
    const input = c.composer.value.trim();
    if (!input) return;
    setSavingConfig(true);
    let saved: Resource<AgentConfig> | null = null;
    try {
      saved = await saveFirst();
    } finally {
      setSavingConfig(false);
    }
    if (saved) await c.send(input);
  };

  if (c.status === "notFound")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState compact icon={MessageSquareOff} title="调试会话已被删除" description="点「重新开始」新建一个调试会话。" />
      </div>
    );
  if (c.status === "error")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5">
        <EmptyState
          compact
          icon={CircleAlert}
          title="调试会话加载失败"
          description={c.loadError}
          action={
            <Button variant="secondary" size="sm" onClick={c.retryLoad}>
              重试
            </Button>
          }
        />
      </div>
    );
  if (!c.detail || !c.session)
    return (
      <div className="flex flex-col gap-3 px-4 py-6">
        <Skeleton className="ml-auto h-9 w-3/5" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );

  const { live, canEdit, session } = c;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={setScrollEl} className="relative min-h-0 flex-1 overflow-y-auto">
        <Transcript variant="panel" {...c.transcript} activeArtifact={open?.content} onOpenArtifact={setOpen} />
      </div>
      <div className="relative shrink-0 px-4 pb-3">
        {!atBottom && (
          <Button variant="secondary" size="sm" className="absolute -top-10 left-1/2 -translate-x-1/2" onClick={scrollToBottom}>
            <ArrowDown />
            回到最新
          </Button>
        )}
        {canEdit && live.approvals.length > 0 && !approvalInView && (
          <button
            type="button"
            onClick={() => scrollEl?.querySelector("[data-approval]")?.scrollIntoView({ behavior: "smooth", block: "center" })}
            className="mb-2 flex w-full items-center gap-2 rounded-md bg-warn-bg px-3 py-1.5 text-left text-caption text-warn-fg"
          >
            <AlertTriangle className="size-3.5" />
            有 {live.approvals.length} 个操作等你确认
            <ArrowDown className="ml-auto size-3.5" />
          </button>
        )}
        <Composer
          {...c.composer}
          mode={savingConfig ? "sending" : c.composer.mode}
          placeholder={live.running ? c.composer.placeholder : "发送测试消息…"}
          sendLabel={needsSave ? "保存并发送" : undefined}
          onSend={needsSave ? () => void sendWithSave() : c.composer.onSend}
        />
      </div>
      {open && (
        // 裁定 M2-24：调试栏放不下 56% 的分栏，资产盖住对话区（栏头仍可见），关掉回到对话
        <div className="absolute inset-0 z-10">
          <ArtifactSplit artifact={open} onClose={closeArtifact} onSave={canEdit ? () => setSavingArtifact(true) : undefined} />
        </div>
      )}
      {open && (
        <SaveArtifactDialog
          open={savingArtifact}
          onClose={() => setSavingArtifact(false)}
          artifact={open}
          sessionArtifacts={c.transcript.artifacts.sessionArtifacts}
          agentId={session.agentId}
          sessionId={sessionId}
          onSaved={refresh}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 6：实现 `src/features/agents/editor/DebugPanel.tsx`**

```tsx
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { AgentConfig, Bootstrap, Resource, Session } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { Composer } from "@/features/conversation/Composer";
import { composerMode } from "@/features/conversation/composerMode";
import { setOutbox } from "@/features/conversation/outbox";
import { EMPTY_DEBUG, debugSessionName, takeDebugHandoff, type DebugStatus } from "../debug";
import { normalizeAgent } from "../model";
import { DebugConversation } from "./DebugConversation";
import { DebugHeader } from "./DebugHeader";

export type DebugHandle = {
  /** 浮条「保存并重试」保存成功后调用：新开一个调试会话，重发上一条输入（裁定 M2-11） */
  retry: (saved: Resource<AgentConfig>) => Promise<void>;
  /** 编辑器每次保存成功后调用：调试运行中保存的，栏头提示"下一条消息起生效"（裁定 M2-10） */
  noteSaved: () => void;
};

/**
 * 编辑器右栏的调试对话（spec §9.3）。
 * - 懒创建：进入编辑器时是空的，第一次发送才建调试会话，做法与首页 → 会话页相同（M1 的 HomePage）：
 *   POST /sessions {agentId, name: "调试 · {名}"} → setOutbox(会话 id, 输入) → 挂载以 sessionId 为 key 的
 *   DebugConversation，由 useConversation 打开会话后取出 outbox 发出。之后一直复用这个会话，
 *   直到「重新开始」：清空调试区，下次发送时再新建，旧会话不删（裁定 M2-21）。离开页面再回来又是空的。
 * - 调试用已保存的配置：有未保存的更改（或新建还没保存）时主按钮是"保存并发送"，先保存再发。
 * - savedDuringRun：调试运行中保存过就为真，下一次运行开始或「重新开始」时清零；不做配置指纹（裁定 M2-10）。
 * - "以后自动允许"：useConversation 写白名单后会 refresh()，编辑器的三方合并把新的 autoApprove 并进表单，
 *   不算冲突、不提示（裁定 M2-25），这里不用做任何事。
 */
export function DebugPanel({
  data,
  agentId,
  agent,
  dirty,
  refresh,
  saveFirst,
  onStatus,
  handleRef,
}: {
  data: Bootstrap;
  /** 路由里的 id（新建时是 "new"），用来接新建保存后的交接 */
  agentId: string;
  /** 已保存的 Agent；新建且还没保存时为空 */
  agent: Resource<AgentConfig> | undefined;
  dirty: boolean;
  refresh: () => Promise<void>;
  /** 先保存再调试。debugInput 是新建时要交给新页面的那条输入 */
  saveFirst: (debugInput: string | null) => Promise<Resource<AgentConfig> | null>;
  onStatus: (s: DebugStatus) => void;
  handleRef: RefObject<DebugHandle | null>;
}) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [starting, setStarting] = useState(false);
  const [conv, setConv] = useState<DebugStatus>(EMPTY_DEBUG);
  const [savedDuringRun, setSavedDuringRun] = useState(false);
  // 最近一次确定已保存的配置。保存刚完成时 props 里的 agent 可能还是旧的（要等下一次渲染），所以单独记一份
  const saved = useRef(agent);
  if (agent && (!saved.current || agent.updatedAt >= saved.current.updatedAt)) saved.current = agent;
  const needsSave = dirty || !agent;
  const status = sessionId ? conv : EMPTY_DEBUG;

  /** 建调试会话，把输入放进 outbox，挂载窄栏后由 useConversation 发出（与首页 → 会话页的做法相同）。 */
  const start = async (input: string, preSaved?: Resource<AgentConfig>) => {
    setStarting(true);
    try {
      const a = preSaved ?? (needsSave ? await saveFirst(input) : saved.current);
      if (!a) return; // 校验没过或保存失败（已提示）；新建时则已交给重新挂载的编辑器
      saved.current = a;
      const s = await post<Session>("/sessions", { agentId: a.id, name: debugSessionName(a.name) });
      setOutbox(s.id, input);
      setDraft("");
      setConv(EMPTY_DEBUG);
      setSavedDuringRun(false);
      setSessionId(s.id);
      void refresh().catch(() => {});
    } catch (e) {
      toast.error(`开始调试失败：${(e as Error).message}`);
    } finally {
      setStarting(false);
    }
  };

  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    handleRef.current = {
      retry: async (s) => {
        const input = statusRef.current.lastInput;
        if (input) await start(input, s);
      },
      noteSaved: () => {
        if (statusRef.current.running) setSavedDuringRun(true);
      },
    };
  });
  // 新建时在调试栏发送的那条输入：编辑器以新 id 重新挂载后在这里接着发。
  // 放在 effect 里 take：StrictMode 下 effect 会跑两次，只有第一次拿得到
  useEffect(() => {
    const input = takeDebugHandoff(agentId);
    if (input) void start(input);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在挂载时接一次
  }, []);

  const { hasHistory, running, lastInput } = status;
  useEffect(() => onStatus({ hasHistory, running, lastInput }), [hasHistory, running, lastInput, onStatus]);
  const onNewRun = useCallback(() => setSavedDuringRun(false), []);

  const restart = () => {
    setSessionId(null);
    setConv(EMPTY_DEBUG);
    setSavedDuringRun(false);
  };
  const header = (
    <DebugHeader
      savedDuringRun={savedDuringRun}
      running={running}
      canOpen={!!sessionId && hasHistory && !running}
      canRestart={!!sessionId && !running && !starting}
      onOpen={() => sessionId && go({ name: "chat", sessionId })}
      onRestart={restart}
    />
  );

  if (sessionId)
    return (
      <>
        {header}
        <DebugConversation
          key={sessionId}
          sessionId={sessionId}
          data={data}
          refresh={refresh}
          needsSave={needsSave}
          saveFirst={async () => {
            const s = await saveFirst(null);
            if (s) saved.current = s;
            return s;
          }}
          onStatus={setConv}
          onNewRun={onNewRun}
        />
      </>
    );

  const starters = normalizeAgent(agent?.data).starters;
  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-5">
        <EmptyState
          compact
          title="试运行这个 Agent"
          description="调试使用已保存的配置。第一次发送时会新建一个调试会话，它会出现在会话列表里，带「调试」标记。"
        />
        {starters.length > 0 && (
          <div className="flex max-w-md flex-wrap justify-center gap-2">
            {starters.map((s) => (
              <Button key={s} variant="secondary" size="sm" className="h-auto max-w-full py-1 text-left whitespace-normal" onClick={() => setDraft(s)}>
                {s}
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0 px-4 pb-3">
        <Composer
          value={draft}
          onChange={setDraft}
          mode={composerMode({ draft, running: false, sending: starting, archived: false, canEdit: true })}
          placeholder="发送测试消息…"
          sendLabel={needsSave ? "保存并发送" : undefined}
          onSend={() => void start(draft.trim())}
          onSteer={() => {}}
          onStop={() => {}}
        />
      </div>
    </>
  );
}
```

两个组件都返回片段，由 Step 7 的 `<aside aria-label="调试对话" className="flex min-w-0 flex-1 flex-col …">` 排成一列。

- [ ] **Step 7：在 `AgentEditorPage.tsx` 里接上调试栏**

1. 加 import（`cn` 如果前面的 Task 已经 import 过就跳过）：

```tsx
import { cn } from "@/lib/utils";
import { EMPTY_DEBUG, setDebugHandoff, unsavedBarState, type DebugStatus } from "../debug";
import { DebugPanel, type DebugHandle } from "./DebugPanel";
```

2. 在 `const [historyOpen, setHistoryOpen] = useState(false);` 之后加：

```tsx
  const [debugStatus, setDebugStatus] = useState<DebugStatus>(EMPTY_DEBUG);
  const debugHandle = useRef<DebugHandle | null>(null);
```

3. 把 Task 6 写的 `saveAgent`、`bar`、`onBarSave` 三个定义整体换成：

```tsx
  const saveAgent = async (debugInput?: string | null): Promise<Resource<AgentConfig> | null> => {
    const saved = await form.save();
    if (saved && isNew) {
      // 调试栏里的"保存并发送"：编辑器会以新 id 重新挂载，这条输入交给新实例接着发（裁定 M2-12）
      if (debugInput) setDebugHandoff(saved.id, debugInput);
      // await refresh() 返回时 React 还没重新渲染，blockingRef 仍是旧值（m2-facts §8.3）：刚保存成功，手动放行
      blockingRef.current = false;
      replaceRoute({ name: "agent", agentId: saved.id });
      return null;
    }
    // 调试运行中保存的：调试栏头提示"配置已更新，下一条消息起生效"（裁定 M2-10）
    if (saved) debugHandle.current?.noteSaved();
    return saved;
  };
  const bar = unsavedBarState({ dirty: blocking, debug: debugStatus });
  // 「保存并重试」（裁定 M2-11）：保存成功后新开一个调试会话，重发上一条调试输入
  const onBarSave = async () => {
    const saved = await saveAgent();
    if (saved && bar.primary === "保存并重试") await debugHandle.current?.retry(saved);
  };
```

4. 左栏 `<section aria-label="Agent 配置" className="relative flex min-w-0 flex-1 flex-col">` 的 `className` 改为 `className={cn("relative flex min-w-0 flex-col", canEdit ? "w-[52%] shrink-0" : "flex-1")}`（spec §9.2：左栏约 52%；查看者没有调试区，配置占满），并在这个 `</section>` 之后加：

```tsx
        {canEdit && (
          <aside aria-label="调试对话" className="flex min-w-0 flex-1 flex-col border-l border-border-soft bg-surface-2">
            <DebugPanel
              data={data}
              agentId={agentId}
              agent={original}
              dirty={isNew || form.dirty}
              refresh={refresh}
              saveFirst={saveAgent}
              onStatus={setDebugStatus}
              handleRef={debugHandle}
            />
          </aside>
        )}
```

"以后自动允许"回到编辑器的路径（不需要改代码，这里写明供审阅）：审批卡勾选后，`decideApproval` 先 `POST /agents/:id/auto-approve`，服务端改了 Agent 的 `autoApprove` 与 `updatedAt`；接着 `refresh()` 拉回 bootstrap，`original.updatedAt` 变了，`useAgentForm` 的合并 effect 用 `rebaseDraft(base, draft, latest)` 合并。`autoApprove` 属于 `SET_KEYS`，按集合合并、不会冲突；`worthAnnouncing` 排除了 `autoApprove`，不弹"已载入别处保存的新版本"。对应的单元测试是 Task 1 的两条 `rebaseDraft` 白名单用例，浏览器验证在 Step 9。

- [ ] **Step 8：全量验证**

Run: `npm run check && npm test && npm run build && wc -l src/features/agents/editor/*.tsx && git status --short src/features/conversation/`
Expected：
- 前三条命令全部通过，测试比 Task 7 多 5 个；
- 每个文件不超过 400 行（`DebugConversation.tsx` 约 150 行，`DebugPanel.tsx` 约 190 行）；
- 最后一条没有输出（没有改动 M1 的会话部件）。

- [ ] **Step 9：浏览器实跑**

存为 `/tmp/m2-browser/t8.mjs`：

```js
import { withApp } from "/tmp/m2-browser/harness.mjs";

await withApp("t8", 3349, async ({ page, base, api, shot, check, becomeViewer, seedAgent, headerSave, barButton }) => {
  const seed = await seedAgent();
  const debug = page.getByRole("complementary", { name: "调试对话" });
  const box = debug.getByLabel("发送给 Agent 的消息");
  const sidebar = page.locator("aside", { has: page.getByRole("button", { name: "收起侧栏" }) });
  const unsaved = page.getByRole("status", { name: "未保存的更改" });
  const debugSessions = async () => (await api("GET", "/bootstrap")).body.sessions.filter((s) => s.name.startsWith("调试 · "));
  // 一次调试运行结束的标志：「在会话中打开」只在有记录且不在运行时出现
  const runDone = () => debug.getByRole("button", { name: "在会话中打开", exact: true }).waitFor({ timeout: 20000 });

  // 懒创建 + outbox 首发
  await page.goto(base + `/#/agents/${seed.id}`);
  await debug.getByText("试运行这个 Agent").waitFor();
  check((await api("GET", "/bootstrap")).body.sessions.length === 0, "只打开编辑器不会创建会话（懒创建）");
  check(await debug.getByText("使用已保存的配置").isVisible(), "栏头写明使用已保存的配置");
  check(await debug.getByRole("button", { name: "重新开始", exact: true }).isDisabled(), "还没有调试会话时「重新开始」禁用");
  await debug.getByRole("button", { name: "诊断本周落地页的转化漏斗", exact: true }).click();
  check((await box.inputValue()) === "诊断本周落地页的转化漏斗", "点开场问题只填进输入框，不直接发送");
  await box.press("Enter");
  await debug.getByText("这是演示模式").waitFor({ timeout: 20000 });
  await runDone();
  const s1 = await debugSessions();
  check(s1.length === 1 && s1[0].name === "调试 · 落地页诊断助手", `建了一个调试会话（${s1.map((s) => s.name).join("、")}）`);
  const d1 = (await api("GET", `/sessions/${s1[0].id}`)).body;
  check(d1.messages.filter((m) => m.role === "user").length === 1, "outbox 里的第一条只发了一次");
  check(await sidebar.getByText("调试", { exact: true }).isVisible(), "侧栏里的调试会话带「调试」标签");
  await shot("调试-首次发送");

  // 有未保存的更改：主按钮变成「保存并发送」，浮条写明调试仍在用旧配置
  await page.getByLabel("描述", { exact: true }).fill("调试前改的描述");
  await debug.getByRole("button", { name: "保存并发送", exact: true }).waitFor();
  check(await page.getByText("有未保存的更改 · 调试仍在用旧配置").isVisible(), "浮条写明调试仍在用旧配置");
  check(await barButton("保存并重试").isVisible(), "浮条给出「保存并重试」");
  await shot("调试-旧配置");
  await box.fill("再来一次");
  await debug.getByRole("button", { name: "保存并发送", exact: true }).click();
  await unsaved.waitFor({ state: "detached" });
  await debug.getByText("再来一次").waitFor();
  await runDone();
  check((await api("GET", `/resources/${seed.id}`)).body.data.description === "调试前改的描述", "保存并发送先保存了配置");
  check((await debugSessions()).length === 1, "保存并发送在同一个调试会话里接着发");

  // 保存并重试：新开一个调试会话、重发上一条输入，旧会话保留（裁定 M2-11）
  await page.getByLabel("描述", { exact: true }).fill("重试前改的描述");
  await barButton("保存并重试").click();
  await page.waitForFunction(
    async () => {
      const r = await fetch("/api/bootstrap", { headers: { "x-workspace-id": localStorage.getItem("pi-workspace") || "" } });
      return (await r.json()).sessions.filter((s) => s.name.startsWith("调试 · ")).length === 2;
    },
    null,
    { timeout: 15000 },
  );
  await debug.getByText("再来一次").waitFor();
  await debug.getByText("这是演示模式").waitFor({ timeout: 20000 });
  await runDone();
  check((await debugSessions()).length === 2, "保存并重试新开了一个调试会话，旧的保留");

  // 调试运行进行中时保存（Review Focus 5）
  const metrics = (await api("GET", "/bootstrap")).body.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
  await api("PUT", `/resources/${metrics.id}`, { kind: "tool", name: metrics.name, data: { ...metrics.data, approval: true } });
  await debug.getByRole("button", { name: "重新开始", exact: true }).click();
  await debug.getByText("试运行这个 Agent").waitFor();
  check((await debugSessions()).length === 2, "「重新开始」本身不建会话（裁定 M2-21）");
  await box.fill("需要审批的一次");
  await box.press("Enter");
  await debug.getByText("需要你确认").waitFor({ timeout: 20000 });
  const pendingRunId = (await debugSessions()).find((s) => s.activeRun)?.activeRun;
  check(!!pendingRunId && (await debugSessions()).length === 3, "重新开始后再发送才新建调试会话，停在审批上");
  check(await debug.getByRole("button", { name: "重新开始", exact: true }).isDisabled(), "调试运行中「重新开始」禁用（裁定 M2-18）");
  check(await debug.getByText("运行中，停止后才能重新开始").isVisible(), "写明禁用原因");
  await page.getByLabel("描述", { exact: true }).fill("运行中改的描述");
  check(await page.getByText("有未保存的更改 · 调试仍在用旧配置").isVisible(), "运行中改配置，浮条同样提示");
  check((await page.getByRole("button", { name: "保存并重试", exact: true }).count()) === 0, "调试运行中不给「保存并重试」（裁定 M2-10）");
  await headerSave().click();
  await unsaved.waitFor({ state: "detached" });
  await debug.getByText("配置已更新，下一条消息起生效").waitFor();
  await shot("运行中保存");

  // 勾「以后自动允许」时编辑器里还有没保存的描述（裁定 M2-25）：白名单经 bootstrap 刷新并入，描述保留，不提示、不冲突
  await page.getByLabel("描述", { exact: true }).fill("自动允许时本地改的描述");
  await debug.getByRole("checkbox").click();
  await debug.getByRole("button", { name: "允许执行", exact: true }).click();
  await debug.getByText("这是演示模式").waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "恢复询问", exact: true }).waitFor({ timeout: 10000 });
  check((await page.getByLabel("描述", { exact: true }).inputValue()) === "自动允许时本地改的描述", "本地没保存的描述还在");
  check(await unsaved.isVisible(), "仍是未保存状态");
  check(
    (await page.getByText("已载入别处保存的新版本").count()) === 0 && (await page.getByText(/在别处保存了新版本/).count()) === 0,
    "只并入了白名单：不提示，也不报冲突",
  );
  await runDone();
  // 运行用的是发起时的快照（m2-facts §5）：快照里还是保存前的描述；提示一直留到下一次运行
  const snap = (await api("GET", `/runs/${pendingRunId}`)).body;
  check(snap.snapshot?.data?.description === "重试前改的描述", `这次运行用的仍是保存前的配置（快照里的描述：${snap.snapshot?.data?.description}）`);
  check(await debug.getByText("配置已更新，下一条消息起生效").isVisible(), "运行结束后仍提示新配置从下一条消息起生效");
  await headerSave().click();
  await unsaved.waitFor({ state: "detached" });
  check((await page.getByRole("alertdialog").count()) === 0, "保存时没有弹「覆盖别处的修改？」");
  const afterAuto = (await api("GET", `/resources/${seed.id}`)).body.data;
  check(
    afterAuto.description === "自动允许时本地改的描述" && afterAuto.autoApprove.length === 1,
    `描述与白名单都存上了（白名单：${afterAuto.autoApprove.join("、")}）`,
  );
  await shot("自动允许后保存");

  // 下一条消息：提示清掉；白名单里的工具不再询问。顺便给这个调试会话挂一个资产，验证资产浮层（裁定 M2-24）
  const art = await api("POST", "/resources", {
    kind: "artifact",
    name: "调试资产",
    data: { format: "html", content: "<!doctype html><html><body><h1>调试资产</h1></body></html>", description: "", agentId: seed.id, sessionId: snap.sessionId },
  });
  check(art.status < 400, "给调试会话挂了一个资产");
  await box.fill("再发一条");
  await box.press("Enter");
  await debug.getByText("使用已保存的配置").waitFor();
  await runDone();
  check((await debug.getByText("需要你确认").count()) === 0, "白名单里的工具不再询问，这一轮直接跑完");
  await debug.getByRole("button", { name: "打开", exact: true }).click();
  const overlay = debug.getByRole("complementary", { name: "资产：调试资产" });
  await overlay.waitFor();
  const [ob, db] = [await overlay.boundingBox(), await debug.boundingBox()];
  check(!!ob && !!db && ob.width >= db.width - 2, `资产浮层与调试栏同宽（${ob?.width} / ${db?.width}）`);
  check(await debug.getByRole("button", { name: "重新开始", exact: true }).isVisible(), "资产浮层盖住对话区，栏头仍可见");
  await shot("调试-资产浮层");
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "detached" });

  // 新建 Agent 时在调试栏发送（裁定 M2-12）
  await page.goto(base + "/#/agents/new");
  await page.getByLabel("名称", { exact: true }).fill("调试新建");
  await debug.getByRole("button", { name: "保存并发送", exact: true }).waitFor();
  await box.fill("你好");
  await box.press("Enter");
  await page.waitForURL((u) => /^#\/agents\/(?!new$)/.test(u.hash));
  await debug.getByText("演示模式").waitFor({ timeout: 20000 });
  await runDone();
  await shot("新建-调试");

  // 在会话中打开 → 普通会话页照旧（回归）
  await debug.getByRole("button", { name: "在会话中打开", exact: true }).click();
  await page.waitForURL((u) => u.hash.startsWith("#/c/"));
  await page.getByRole("button", { name: "会话操作" }).waitFor();
  check((await page.getByRole("button", { name: "发送", exact: true }).count()) === 1, "会话页的发送按钮仍是图标按钮（没有 sendLabel）");
  await shot("在会话中打开");

  await becomeViewer();
  await page.goto(base + `/#/agents/${seed.id}`);
  await page.getByText(/你是查看者/).waitFor();
  check((await page.getByRole("complementary", { name: "调试对话" }).count()) === 0, "查看者看不到调试区（spec §9.7）");
  await shot("查看者-无调试区");
});
```

Run: `npm run build && node /tmp/m2-browser/t8.mjs`
Expected：最后一行"全部通过"。本 Task 不改会话部件，会话页的回归由 Task 9 的 `npm run walkthrough` 覆盖。

- [ ] **Step 10：提交**

```bash
FILES="src/features/agents/debug.ts src/features/agents/editor/DebugHeader.tsx src/features/agents/editor/DebugConversation.tsx src/features/agents/editor/DebugPanel.tsx src/features/agents/editor/AgentEditorPage.tsx tests/agent-debug.test.ts"
git add $FILES
git commit -m "feat(agents): 编辑器右栏调试对话——组合 useConversation / Transcript，懒创建调试会话，保存并发送 / 保存并重试 / 重新开始 / 在会话中打开

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

---

### Task 9：删除旧 Agent 列表与编辑器，更新走查与审计脚本

**Files:**
- Delete: `src/components/Dashboard.tsx`, `src/components/AgentEditor.tsx`
- Modify:
  - `src/app/RouteView.tsx`、`src/app/App.tsx`：去掉已经没有页面在用的 `start`；
  - `src/style.css`：删掉只属于这两个旧页面的规则；
  - `src/components/common.tsx`：更新一处指向已删除样式的注释；
  - `scripts/ui-walkthrough.mjs`：加入 Agent 列表与编辑器的走查（spec §18.3 第 6 步）和查看者的两步；
  - `scripts/ui-audit-legacy.mjs`：去掉旧编辑器的场景（owner 三步、查看者两步），字号断言挪到仍是旧页面的工具页。

两个脚本都以 10dc370 的内容为准，步骤里写明了锚点。M1 终审修复轮没有改这两个脚本，内容与 2044877（M1 Task 12 重写后）相同，下面的行号两者通用。

**Interfaces:**
- Consumes：Task 2–8 的全部页面。
- Produces：`RouteView({ route, data, refresh })`（不再有 `start`）。

- [ ] **Step 1：确认没有别的地方引用旧页面，然后删除**

Run: `grep -rn "components/Dashboard\|components/AgentEditor\|from \"./Dashboard\"\|from \"./AgentEditor\"" src tests scripts`
Expected：没有输出（Task 2、3 已经去掉了 RouteView 里的 import）。然后：

```bash
git rm -q src/components/Dashboard.tsx src/components/AgentEditor.tsx
```

- [ ] **Step 2：去掉 `start`**

1. `src/app/RouteView.tsx`：函数参数里删掉 `start`，类型里删掉 `start: (agentId: string) => void;`。
2. `src/app/App.tsx`：删掉 `const start = …` 及其上方的注释，删掉 `<RouteView … start={(id) => void start(id)} />` 上的 `start` prop；`go` 如果不再被使用，从 `import { go, useRoute } from "./useRoute";` 里去掉。

Run: `grep -rn "start=" src/app/App.tsx src/app/RouteView.tsx`
Expected：没有输出。

- [ ] **Step 3：清理 `src/style.css` 里只属于旧 Agent 页面的规则**

1. 从 `git show HEAD:src/components/Dashboard.tsx` 与 `git show HEAD:src/components/AgentEditor.tsx` 里提取用过的全部 className（静态字符串与 `cn()` 调用里的）。候选清单见 m2-facts §10：`editor-title`、`editor-heading`、`stats`、`stat`、`stat-top`、`work-grid`、`section-h3`、`agent-grid`、`agent-card`、`agent-top`、`agent-icon`、`agent-description`、`agent-meta`、`agent-bottom`、`model-label`、`add-agent`、`quickstart`、`quickstart-link`、`step-item`、`step-no`、`recent-body`、`form-row`、`color-choices`、`color-check`、`aside-tip`、`prompt`（`.field textarea.prompt`），以实际提取结果为准。
2. 对每个类名执行 `grep -rnw -- "<类名>" src --include='*.tsx' --include='*.ts'`（不含 `style.css` 本身）。**只有没有其他文件使用**的类，才删除 `style.css` 里仅由这些类构成的规则，包括 1500–1660 行附近媒体查询里对应的几条。
3. 必须保留、仍被 Settings / Resources / Auth / common.tsx 使用的：`.page`、`.page-title`、`.actions`、`.form-section`、`.field`、`.field-help`、`.choice-row`、`.section-bar`、`.config-list`、`.config-row`、`.panel*`、`.recent`、`.search`、`.notice`、`.grow`。
4. 在 Task 报告里列出删掉的选择器、保留的选择器和保留的理由。

- [ ] **Step 4：更新 `src/components/common.tsx` 里过时的注释**

`Field` 上方那段注释里，把 "`className="field"` is kept on the wrapper only for its layout rules (display/flex-direction/gap — no appearance) and so the existing `.field textarea.prompt` descendant selector (AgentEditor's system-prompt textarea) keeps matching." 改为 "`className="field"` is kept on the wrapper only for its layout rules (display/flex-direction/gap — no appearance)."。只改注释，不动代码。

- [ ] **Step 5：更新 `scripts/ui-audit-legacy.mjs`**

以 10dc370 的版本为准（323 行；M1 Task 12 已经删掉了旧会话页的场景和"运行"按钮那一步，查看者用的会话页链接改由 API 建会话得到）。执行前先 `git diff 10dc370 -- scripts/ui-audit-legacy.mjs` 看有没有人改过；有改动时按下面各条的锚点（注释和步骤名）找位置，不按行号。

1. 删掉 `// ---- Agent 编辑器` 这一段（10dc370 的第 151–171 行）：`await go(\`#/agents/${agent.id}\`);`、"Agent 编辑器"、"Agent 编辑器-运行设置-模型下拉"、"Agent 编辑器-删除确认"三个步骤，以及其间的 `await esc();` 和末尾的 `await btn("取消").click();`。`agent` 变量保留：上面建演示资产、下面建 `chatSession` 都还在用。
2. 查看者那一段里，删掉 `signIn("viewer@example.com", …)` 之后的 `await go(\`#/agents/${agent.id}\`);`、"查看者-Agent 编辑器"步骤、紧跟的 `await esc();`、"查看者-记忆开关"步骤（10dc370 的第 289–304 行）。保留"查看者-工具页"和"查看者-会话页"。查看者打开新编辑器的场景由走查的"查看者-编辑器只读"覆盖（Step 6）。
3. 在 `// ---- 连接-工具` 那一段的 `await go("#/connections/tools");` 之后、"工具-添加工具弹窗"之前，加入原来挂在编辑器上的字号断言（工具页仍是旧页面，由 RouteView 包在 `.legacy-page` 里）：

```js
  await step("旧页面基准字号", async () => {
    const size = await page.evaluate(() => ({
      body: getComputedStyle(document.body).fontSize,
      legacy: getComputedStyle(document.querySelector(".legacy-page")).fontSize,
    }));
    check(size.body === "13px" && size.legacy === "14px", `旧页面正文 14px、新代码默认 13px（实测 旧 ${size.legacy} / body ${size.body}）`);
  });
```

4. 文件开头注释的"旧会话页已在 M1 删除，相关场景由 ui-walkthrough 覆盖。"这一行下面，加一行："旧 Agent 列表与编辑器已在 M2 删除，相关场景同样由 ui-walkthrough 覆盖。"

Run: `grep -n "agents/\|Agent 编辑器\|记忆开关" scripts/ui-audit-legacy.mjs`
Expected：没有输出（新加的注释里写的是"Agent 列表与编辑器"，不会命中）。有输出说明旧编辑器的步骤没删干净。

- [ ] **Step 6：更新 `scripts/ui-walkthrough.mjs`**

以 10dc370 的版本为准（223 行）。它的结构：

- `step(name, fn)`：成功截图，失败记错并截"-失败"图；
- `page.on("console")` 把**所有** console error 都算作页面错误，没有审计脚本那样的 400 豁免，所以新加的步骤不能故意触发 4xx（校验失败走前端校验，不发请求）；
- `apiCall(method, path, body)` 在页面里用 fetch 调 API，**直接返回响应 JSON**（没有 status），失败时 JSON 里有 `error`；
- owner 的最后几步依次是："全部会话"；8 个页面的循环（其中已经有一个叫"Agent 列表"的步骤，只等 networkidle）；"旧链接已规范化"（此时停在 `#/agents`）；"搜索弹窗"、Escape、"工作空间菜单"、Escape。没有退出登录的步骤；
- "审批"那一步把工具"示例营销指标"改成了调用前确认，之后没有改回来。

执行前先 `git diff 10dc370 -- scripts/ui-walkthrough.mjs`；有改动时按步骤名找锚点，不按行号。

1. 在"旧链接已规范化"之后、"搜索弹窗"之前插入下面这段。列表这一步叫"Agent 列表-卡片"，避免和循环里的"Agent 列表"重名。两个「保存」、两个「放弃」同名，按 Global Constraints 的定位规则限定在页头和浮条里：

```js
  // ---- M2：Agent 列表与编辑器（spec §18.3 第 6 步）
  const m2boot = await apiCall("GET", "/bootstrap");
  const m2seed = m2boot.resources.find((r) => r.kind === "agent" && r.name === "落地页诊断助手");
  // 查看者成员先以 owner 身份建好，最后两步用它登录
  const m2member = await apiCall("POST", "/members", { name: "只读者", email: "viewer@example.com", password: "viewer-pass-123", role: "viewer" });
  if (m2member.error) errors.push("创建查看者失败：" + m2member.error);
  // "审批"那一步把"示例营销指标"改成了调用前确认；下面的调试发送要一次跑完，这里改回来
  const m2metrics = m2boot.resources.find((r) => r.kind === "tool" && r.name === "示例营销指标");
  if (m2metrics?.data.approval) {
    const r = await apiCall("PUT", `/resources/${m2metrics.id}`, { kind: "tool", name: m2metrics.name, data: { ...m2metrics.data, approval: false } });
    if (r.error) errors.push("把「示例营销指标」改回无需确认失败：" + r.error);
  }
  const m2card = () => page.getByRole("article").filter({ has: page.getByRole("heading", { name: "落地页诊断助手", exact: true }) });
  const m2header = () => page.locator('header[aria-label="编辑器页头"]');
  const m2bar = () => page.getByRole("status", { name: "未保存的更改" });
  await step("Agent 列表-卡片", async () => {
    await page.goto(base + "/#/agents");
    await page.getByRole("heading", { name: "Agent", exact: true }).waitFor();
    await m2card().waitFor();
  });
  await step("Agent 编辑器", async () => {
    await m2card().getByRole("button", { name: "编辑", exact: true }).click();
    await page.waitForURL((u) => u.hash === `#/agents/${m2seed.id}`);
    await page.getByRole("heading", { name: "基本信息" }).waitFor();
  });
  await step("编辑器-未保存浮条", async () => {
    await page.getByLabel("描述", { exact: true }).fill("走查时改过的描述");
    await m2bar().waitFor();
  });
  await step("编辑器-离开确认", async () => {
    await page.getByRole("button", { name: "资产库", exact: true }).click();
    await page.getByRole("alertdialog").getByText("放弃未保存的更改？").waitFor();
  });
  await step("编辑器-取消离开", async () => {
    await page.getByRole("alertdialog").getByRole("button", { name: "取消", exact: true }).click();
    if (!page.url().endsWith(`#/agents/${m2seed.id}`)) throw new Error("取消后不应离开编辑器：" + page.url());
    await m2bar().waitFor();
  });
  await step("编辑器-保存", async () => {
    await m2header().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("Agent 已保存").waitFor();
    await m2bar().waitFor({ state: "detached" });
  });
  await step("编辑器-历史版本", async () => {
    await m2header().getByRole("button", { name: "历史版本", exact: true }).click();
    const drawer = page.getByRole("dialog");
    await drawer.getByRole("button", { name: /^v1\D/ }).click();
    await drawer.getByRole("cell", { name: "描述", exact: true }).waitFor();
  });
  await page.keyboard.press("Escape");
  // 调试栏（Task 8）：表单是干净的，主按钮是图标按钮「发送」；跑完后栏头出现「在会话中打开」
  await step("编辑器-调试发送", async () => {
    const debug = page.getByRole("complementary", { name: "调试对话" });
    const box = debug.getByLabel("发送给 Agent 的消息");
    await box.fill("诊断一下本周的落地页");
    await box.press("Enter");
    await debug.getByText("这是演示模式").waitFor({ timeout: 20000 });
    // 与"允许执行"那一步同理：主按钮回到「发送」才算这一轮跑完
    await debug.getByRole("button", { name: "发送", exact: true }).waitFor({ timeout: 10000 });
    await debug.getByRole("button", { name: "在会话中打开", exact: true }).waitFor();
  });
  await step("编辑器-校验", async () => {
    await page.getByLabel("名称", { exact: true }).fill("");
    await m2header().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("请输入 Agent 名称").waitFor();
  });
  await step("编辑器-放弃更改", async () => {
    await m2bar().getByRole("button", { name: "放弃", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "放弃更改", exact: true }).click();
    await m2bar().waitFor({ state: "detached" });
  });
```

`#/agents/:id` 上 `waitForURL` 用函数比较 hash，不用正则：seed Agent 的 id 形如 `agent_…`，但别处的 Agent id 格式以后可能变。

2. 在 `try` 块的最后（"工作空间菜单"和它后面的 Escape 之后）加入查看者的两步。退出登录再登录的写法与审计脚本的 `signIn` 相同（审计脚本在 10dc370 上这样做不会产生 console error）：

```js
  // ---- M2：查看者（spec §3、§9.7）
  await step("查看者-Agent 列表", async () => {
    await page.evaluate(() => fetch("/api/auth/logout", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    await page.goto(base + "/");
    await page.reload();
    await page.locator('input[type="email"]').waitFor();
    await page.locator('input[type="email"]').fill("viewer@example.com");
    await page.locator('input[type="password"]').fill("viewer-pass-123");
    await page.locator('button[type="submit"]').click();
    await page.getByText("新对话").first().waitFor({ timeout: 15000 });
    await page.goto(base + "/#/agents");
    await page.getByText(/^你是查看者：可以查看 Agent 的配置/).waitFor();
    if (await page.getByRole("button", { name: "新建 Agent" }).count()) throw new Error("查看者不应看到「新建 Agent」");
  });
  await step("查看者-编辑器只读", async () => {
    await page.goto(base + `/#/agents/${m2seed.id}`);
    await page.getByText(/^你是查看者：可以查看全部配置/).waitFor();
    if (await page.getByRole("button", { name: "保存", exact: true }).count()) throw new Error("查看者不应看到「保存」");
    if (await page.getByRole("complementary", { name: "调试对话" }).count()) throw new Error("查看者不应看到调试区");
  });
```

- [ ] **Step 7：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy`
Expected：全部通过；走查没有页面错误，新加的 12 个步骤（owner 10 个、查看者 2 个）都有截图、没有"-失败"截图；审计脚本的断言全部通过，截图里不再有"Agent 编辑器""查看者-Agent 编辑器""查看者-记忆开关"。

- [ ] **Step 8：提交**

```bash
FILES="src/components/Dashboard.tsx src/components/AgentEditor.tsx src/app/RouteView.tsx src/app/App.tsx src/style.css src/components/common.tsx scripts/ui-walkthrough.mjs scripts/ui-audit-legacy.mjs"
git add src/app/RouteView.tsx src/app/App.tsx src/style.css src/components/common.tsx scripts/ui-walkthrough.mjs scripts/ui-audit-legacy.mjs
git commit -m "chore(agents): 删除旧 Agent 列表与编辑器及其样式，走查加入 Agent 列表与编辑器，审计去掉旧编辑器场景

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- $FILES
```

（两个被删除的文件已经由 Step 1 的 `git rm` 暂存，`-- $FILES` 会把删除一并提交。）

---

### Task 10：M2 验收与报告

**Files:**
- Modify：只修改验收中发现问题的文件（每个修复单独提交）。
- Create: `docs/superpowers/plans/2026-09-29-ui-redesign-m2-report.md`

- [ ] **Step 1：全量验证**

Run: `npm run check && npm test && npm run build && npm run walkthrough && npm run audit:legacy`
Expected：全部通过。记下测试总数、走查截图目录。

- [ ] **Step 2：重跑 Task 1–8 的浏览器脚本**

Run: `for n in 1 2 3 4 5 6 7 8; do node /tmp/m2-browser/t$n.mjs || echo "t$n 失败"; done`
Expected：8 个脚本都以"全部通过"结束。脚本在 `/tmp`，机器重启后如果丢了，照各 Task 的 Step 重新存一份。

- [ ] **Step 3：与 mockup 逐屏对照**

用同一套 Playwright 和 Chrome 截 mockup：

```js
// /tmp/m2-browser/mockup.mjs —— 在 worktree 根目录运行
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(join(process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
mkdirSync("/tmp/m2-acceptance", { recursive: true });
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("file://" + join(process.cwd(), "docs/superpowers/specs/2026-09-28-ui-redesign-mockups/06-other-screens.html"));
await page.screenshot({ path: "/tmp/m2-acceptance/mockup-06.png", fullPage: true });
await browser.close();
console.log("/tmp/m2-acceptance/mockup-06.png");
```

Run: `node /tmp/m2-browser/mockup.mjs`

把 mockup 06 的"Agent 列表"和"选项 B"两段，与走查截图（"Agent 列表""Agent 编辑器""编辑器-未保存浮条""编辑器-调试发送"）、`/tmp/m2-t2/01-列表.png`、`/tmp/m2-t8/01-调试-首次发送.png`、`/tmp/m2-t8/` 里的"调试-资产浮层"并排看，逐条检查：

1. **列表**：衬线标题"Agent"与副标题；搜索框与「新建 Agent」在右上；筛选条带数量；三列卡片，名称衬线，状态胶囊三重编码，描述两行截断，元信息一行，底部「开始对话」「编辑」与右侧运行次数；没有统计卡、快速开始卡、最近会话、虚线创建卡。
2. **编辑器页头**：返回、头像、衬线名称、状态胶囊、上次保存、历史版本、墨色「保存」、⋯。
3. **左栏**：约占 52%，顶部分区锚点随滚动高亮（纸色，不是强调色）；七个分区的顺序与 spec §9.2 一致。
4. **右栏**：栏头"调试 · 使用已保存的配置 · ↺ 重新开始"；消息、步骤、审批与会话页是同一套部件（`Transcript variant="panel"`），样子一致；composer 有轻阴影，发送按钮是墨靛色；打开资产时浮层盖住对话区、栏头仍可见（裁定 M2-24）。
5. **浮条**：墨色，位于左栏底部居中，不挡右栏的输入框。
6. **强调色**：只出现在品牌标记、发送按钮（含"保存并发送"）、焦点环、链接（"管理 ↗"、"管理记忆 ↗"）、当前导航细条这五处。在截图上核对，没有别处出现墨靛色。蓝色 Agent 头像用的是 spec §4.1 的 Agent 颜色 token `agent-blue-fg`（数值恰好与强调色相同），不算违规。

发现的问题当场修复，每个修复单独提交（提交信息 `fix(agents): …`，精确路径），然后重跑 Step 1。需要设计层面决定的问题不在这里修，写进报告的"遗留给 M3"。

- [ ] **Step 4：逐条核对基线与 spec §17**

对照本计划"基线对照"一节的每一行，以及 spec §17 的第 1、7、13、14、16、17 条，在报告里写明每一条的核对方式（单元测试名、浏览器脚本里的断言、截图路径），没有核对到的写进"没有验证到的"。Review Focus 的五条逐条写出对应的测试与实跑结果。

- [ ] **Step 5：写 M2 报告**

写 `docs/superpowers/plans/2026-09-29-ui-redesign-m2-report.md`，格式参照 M0 报告（`2026-09-28-ui-redesign-m0-report.md`）。报告要能独立阅读（SDD 账本是临时文件，会被删除），章节依次是：

1. 标题与链接：计划、spec（§8、§9）、分支、提交范围、验收日期；
2. **结论**：一句话说明交付物是否齐全、四条命令与走查是否通过；
3. **完成内容**：按 Task 列表格（内容、提交）；
4. **验证**：命令与结果表；Task 1–8 浏览器脚本各自覆盖了什么；mockup 对照的六条检查结果；基线与 §17 的逐条核对；
5. **没有验证到的**：例如真实模型下的调试运行、MCP OAuth 真授权后的状态、editor 角色（只测了 owner 与 viewer）、两个真人同时编辑（只用两个标签页模拟）、键盘只用 Tab / 空格测过；
6. **已知限制**（接受、不算 bug，验收时不要当成问题报）。至少写入下面两条，执行中新发现的同类问题追加在后面：
   - 有未保存的更改时按浏览器"后退"：离开被拦下后，`useRoute` 用 `history.replaceState` 把地址改回编辑器，这会把"上一条"历史记录（例如 `#/agents`）改写成编辑器地址；用户取消后再按一次"后退"，会越过原来的 `#/agents`。hash 路由下没有更好的办法（预检评审 M11）；
   - 复制出来的 Agent 不带免审批白名单，第一次调用这些工具时会再问一次（裁定 M2-22）；
7. **发现并修复的问题**：问题、原因、修法、修复前后截图、提交；
8. **检查过、不算问题的差异**；
9. **与计划的偏差**：执行中新增或推翻的裁定（从 SDD 账本原样抄入，每条附"判断错的代价"）；
10. **测试数量变化**：M2 基线（Task 1 Step 0 记下的数）→ 现在，按测试文件列出新增数；
11. **截图目录**：走查目录、`/tmp/m2-t1` … `/tmp/m2-t8`、`/tmp/m2-acceptance`；
12. **遗留给 M3**：包括 `useBootstrap` 在调试运行期间仍会轮询（裁定 M2-19）、`ui/tabs` 仍无页面使用（M3 连接页会用）；
13. **给 M3 作者的注意事项**：`leaveGuard` 的用法（抽屉表单要不要注册）、`readOnlyGuard` 已迁到 `src/features/agents/editor/readOnly.ts`（M3 的抽屉如果要用，挪到 `src/components/`）、字段名以 `FIELD_LABEL` 为唯一来源（`src/features/agents/model.ts`）、会话部件在调试栏里的第二种排法见 `DebugConversation.tsx`（与 `ConversationPage` 并列，都不改 `useConversation`）、node 测试不能 import `@/api`、React 19 静态渲染输出驼峰的 `readOnly=""`；
14. **附录 A**：最终评审与修复；**附录 B**：全部裁定（本计划的 M2-1…M2-25 加上执行中的）；**附录 C**：留到后续各期的 minor；**附录 D**：执行前的预检评审（`.superpowers/sdd/m2-plan-review.md`）每一条及控制端的处理（采纳 / 不采纳及理由），从账本原样抄入——账本会被删除。

- [ ] **Step 6：提交**

```bash
git add docs/superpowers/plans/2026-09-29-ui-redesign-m2-report.md
git commit -m "docs: M2 构建者主路径验收报告

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" -- docs/superpowers/plans/2026-09-29-ui-redesign-m2-report.md
```
