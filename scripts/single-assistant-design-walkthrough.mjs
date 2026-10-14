// 单一主助手批 2 的交互设计走查（「+ → 让 Kumi 搭」、搭建页头、会话列表「搭建 · X」、「Kumi 助手 → 权限与执行」、各页面入口按钮、预览卡）。
// 生产构建 + 脚本模型 + 本地执行器；随机端口、临时数据目录，不碰 3008、不读 .env。1280 / 420 截图并断言关键几何，
// 键盘与焦点（「+」菜单关掉后焦点回输入框、标签的 × 能用键盘移除、移除后焦点回输入框）、可撤回（取消标签连同没改过的预填一起清掉、
// 结束搭建后提示里能「接着搭」）、即时反馈（发送中、失败提示写原因）、无权限（成员看不到「让 Kumi 搭」）、中英日三语长度。
// 用法：先构建（可以输出到别的目录），再
//   KUMI_SERVER_JS=<server.js> node --import tsx scripts/single-assistant-design-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、CHROME_PATH、DESIGN_WALK_OUT（默认 /tmp/kumi-single-assistant-design）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = process.env.KUMI_SERVER_JS || "dist/server.js";
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.DESIGN_WALK_OUT || "/tmp/kumi-single-assistant-design";
mkdirSync(out, { recursive: true });

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};

const rootDir = mkdtempSync(join(tmpdir(), "kumi-design-walk-sbx-"));
const executor = createLocalExecutor({ rootDir, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorBase = `http://127.0.0.1:${executor.address().port}/`;
const model = await startScriptedModel();

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [SERVER_JS, "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-design-walk-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", CF_SANDBOX_URL: executorBase, CF_SANDBOX_TOKEN: "walk", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 200 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const pids = [];
const shots = [];
let browser;
const LONG_NAME = "双 11 大促 · 全渠道投放复盘与达人合作效果分析（含小红书、抖音、B 站与天猫旗舰店）";
const LONG_TARGET = "Shopify 海外旗舰店（日本站 · 含 2024 年起全部历史订单）";

/** 页面不横向滚动；给定元素都整个在窗口里、文字没被裁（带 title 的 truncate 可以省略） */
const geom = (sels) =>
  // eslint-disable-next-line no-undef
  ((sels) => {
    const bad = [];
    const se = document.scrollingElement;
    if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
    for (const sel of sels) {
      const els = [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0);
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
        for (const c of [el, ...el.querySelectorAll("*")]) {
          const cs = getComputedStyle(c);
          if (cs.display === "inline" || c.closest(".sr-only") || c.closest("svg")) continue;
          const hasText = [...c.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!hasText || !c.clientWidth) continue;
          const titled = c.getAttribute("title") || c.closest("[title]");
          if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled)) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」${c.scrollWidth}>${c.clientWidth}`);
        }
      }
    }
    return bad;
  })(sels);

try {
  // ---- 准备：所有者、模型连接、成员
  const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: "owner@example.com", name: "王小明", password: "design-walk-pass-1" }) });
  if (setup.status !== 200) throw new Error("setup 失败：" + (await setup.text()) + logs.slice(-2000));
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  let ws = "";
  const apiAs = (ck) => async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: ck, ...(ws ? { "x-workspace-id": ws } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const api = apiAs(cookie);
  ws = (await api("GET", "/bootstrap")).workspace.id;
  await api("POST", "/resources", { kind: "provider", name: "演示模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-walk", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
  model.setScript("kumi-walk", (i) => (/^\s*$/.test(i.lastUser) ? { text: "好的" } : /标题|title/i.test(i.system.slice(0, 200)) ? { text: "会话" } : { text: "好的，我们一步步来。先说说你要分析什么？" }));
  const inv = await api("POST", "/members", { email: "member@example.com", role: "member" });
  const token = String(inv.inviteUrl).split("#/invite/")[1];
  const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "周敏", password: "member-walk-pass-1" }) });
  if (acc.status >= 400) throw new Error("接受邀请失败：" + (await acc.text()));
  const memberCookie = acc.headers.get("set-cookie").split(";")[0];

  // 搭建中的会话：本体（长会话名）、接入（长目标名）、已发布的应用
  const s1 = await api("POST", "/sessions", { build: { kind: "ontology" } });
  await api("PATCH", `/sessions/${s1.id}`, { name: LONG_NAME });
  const s2 = await api("POST", "/sessions", { build: { kind: "integration", target: { name: LONG_TARGET } } });
  await api("PATCH", `/sessions/${s2.id}`, { name: "Shopify 接入" });
  const s3 = await api("POST", "/sessions", {});
  await api("PATCH", `/sessions/${s3.id}`, { name: "10 月投放复盘" });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (width, { locale = "zh-CN", ck = cookie, height = 860 } = {}) => {
    const ctx = await browser.newContext({ viewport: { width, height }, locale });
    await ctx.addCookies([{ name: ck.split("=")[0], value: ck.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), ws);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width} ${locale}] ${e}`));
    return { ctx, page };
  };
  const shot = async (page, name) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(out, name + ".png") });
    shots.push(name);
  };
  const check = async (page, tag, sels) => {
    for (const b of await page.evaluate(geom, sels)) errors.push(`[${tag}] ${b}`);
  };
  const focusIs = async (page, tag, sel, what) => {
    const ok = await page.evaluate((s) => !!document.activeElement?.matches(s), sel);
    if (!ok) errors.push(`[${tag}] ${what}：焦点在 ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`);
  };
  const plus = (page) => page.locator("[data-composer-bar] button").first();
  /** 窄屏上提示占满宽度、压在输入框底栏上（全局提示位置的已知问题，见交回）：点下一步前先等它收起 */
  const noToasts = (page) => page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});

  for (const width of [1280, 420]) {
    const tag = `zh ${width}`;
    const { ctx, page } = await open(width);
    // ---- 1. 首页「+」菜单：「让 Kumi 搭」一组
    await page.goto(base + "/#/");
    await page.locator("[data-composer]").waitFor();
    await shot(page, `01-首页-新用户-${width}`);
    await check(page, tag, ["[data-composer-root]"]);
    await plus(page).click();
    const items = await page.locator("[data-build-option]").allTextContents();
    if (items.join("|") !== "新建本体|接入数据|新建应用|新建技能|接入 MCP") errors.push(`[${tag}] 「让 Kumi 搭」的项不对：${items.join("|")}`);
    await shot(page, `02-首页-加号菜单-让Kumi搭-${width}`);
    await check(page, tag, ["[role=menu]"]);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(450);
    await focusIs(page, tag, "[data-composer]", "Esc 关「+」菜单后焦点应回输入框");
    // 键盘选「接数据」：焦点回输入框、出现标签、占位换成这种搭建的说法
    await plus(page).focus();
    await page.keyboard.press("Enter");
    await page.locator('[data-build-option="integration"]').focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(450);
    await focusIs(page, tag, "[data-composer]", "选了「接数据」后焦点应回输入框");
    const chip = page.locator('[data-composer-chip="build"]');
    if ((await chip.count()) !== 1) errors.push(`[${tag}] 选了「接数据」没有出现标签`);
    const ph = await page.locator("[data-composer]").getAttribute("placeholder");
    if (!/接哪个平台/.test(ph ?? "")) errors.push(`[${tag}] 选了「接数据」占位没换：${ph}`);
    await shot(page, `03-首页-选了接数据-标签-${width}`);
    await check(page, tag, ["[data-composer-chips]"]);
    // 再点一次同一项 = 取消（菜单里是勾选态）
    await plus(page).click();
    const checked = await page.locator('[data-build-option="integration"]').getAttribute("aria-checked");
    if (checked !== "true") errors.push(`[${tag}] 菜单里选中的「接数据」没有标成已选（aria-checked=${checked}）`);
    await page.keyboard.press("Escape");
    // Shift+Tab 从输入框到标签的 ×，Enter 移除，焦点回输入框
    await page.locator("[data-composer]").focus();
    await page.keyboard.press("Shift+Tab");
    const xName = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    if (xName !== "取消「接入数据」") errors.push(`[${tag}] Shift+Tab 没到标签的 ×：${xName}`);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    if ((await chip.count()) !== 0) errors.push(`[${tag}] 按 Enter 没移除标签`);
    await focusIs(page, tag, "[data-composer]", "移除标签后焦点应回输入框");

    // ---- 2. 入口按钮：本体页「新建本体」→ 首页标签 + 预填；取消标签连同没改过的预填一起清掉
    await page.goto(base + "/#/ontology");
    await page.getByRole("button", { name: "新建本体" }).first().waitFor();
    await shot(page, `04-本体页-空状态-入口-${width}`);
    await check(page, tag, ["main"]);
    await page.getByRole("button", { name: "新建本体" }).first().click();
    await page.locator('[data-composer-chip="build"]').waitFor();
    const chipText = await page.locator('[data-composer-chip="build"]').innerText();
    const draft = await page.locator("[data-composer]").inputValue();
    if (!/本体/.test(chipText)) errors.push(`[${tag}] 「新建本体」带来的标签不对：${chipText}`);
    if (draft !== "帮我新建一个本体") errors.push(`[${tag}] 「新建本体」预填不对：${draft}`);
    await focusIs(page, tag, "[data-composer]", "入口带来时焦点应在输入框");
    await shot(page, `05-入口-新建本体-首页标签与预填-${width}`);
    await page.locator('[data-composer-chip="build"] button').click();
    if ((await page.locator("[data-composer]").inputValue()) !== "") errors.push(`[${tag}] 取消标签后没改过的预填应一起清掉`);
    // 连接与能力：MCP「接入 MCP」、技能「新建技能」、系统集成「接入数据」；应用「新建应用」
    for (const [hash, btn, kind, name] of [
      ["#/connections/mcp", "接入 MCP", "mcp", "06-连接与能力-MCP-入口"],
      ["#/connections/skills", "新建技能", "skill", "07-连接与能力-技能-入口"],
      ["#/connections/integrations", "接入数据", "integration", "08-连接与能力-系统集成-入口"],
      ["#/apps/mine", "新建应用", "app", "09-应用-我的-入口"],
    ]) {
      await page.goto(base + "/" + hash);
      const b = page.getByRole("button", { name: btn, exact: true }).first();
      await b.waitFor({ timeout: 15_000 }).catch(() => errors.push(`[${tag}] ${hash} 找不到「${btn}」`));
      await shot(page, `${name}-${width}`);
      await check(page, tag, ["main"]);
      if (!(await b.count())) continue;
      await b.click();
      // 「新建应用」：工作空间还不能做应用（走查没开通应用发布）时弹出前置条件说明，与「+ → 做应用」同一个对话框
      if (kind === "app") {
        const dlg = page.getByRole("dialog");
        await dlg.waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 「新建应用」没有前置条件说明`));
        await shot(page, `09b-新建应用-前置条件说明-${width}`);
        await page.keyboard.press("Escape");
        await page.goto(base + "/#/");
        await page.locator("[data-composer]").waitFor();
        await plus(page).click();
        await page.locator('[data-build-option="app"]').click();
        await dlg.waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 「+ → 做应用」没有同一个前置条件说明`));
        if (await page.locator('[data-composer-chip="build"]').count()) errors.push(`[${tag}] 不能做应用时不该选上「做应用」标签`);
        await shot(page, `09c-加号-做应用-前置条件说明-${width}`);
        await page.keyboard.press("Escape");
        continue;
      }
      const c = page.locator(`[data-composer-chip="build"][data-build-capability="${kind}"]`);
      await c.waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 「${btn}」回首页没有预选「${kind}」标签`));
      if (kind === "mcp") await shot(page, `10-入口-接入MCP-首页标签与预填-${width}`);
      await page.locator('[data-composer-chip="build"] button').click().catch(() => {});
    }

    // ---- 3. 发送中与失败：首页建会话慢 / 失败
    await page.goto(base + "/#/");
    await page.locator("[data-composer]").waitFor();
    await plus(page).click();
    await page.locator('[data-build-option="ontology"]').click();
    await page.locator("[data-composer]").fill("帮我搭一个分析投放的本体");
    await page.route("**/api/sessions", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await new Promise((r) => setTimeout(r, 1200));
      await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "平台还没有开通执行服务，Agent 暂时不能开发应用，请联系平台管理员", code: "app_not_ready" }) });
    });
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await shot(page, `11-首页-发送中-${width}`);
    await page.waitForTimeout(1300);
    await shot(page, `12-首页-建会话失败-提示-${width}`);
    if ((await page.locator('[data-composer-chip="build"]').count()) !== 1) errors.push(`[${tag}] 建会话失败后标签不能丢`);
    await page.unroute("**/api/sessions");

    // ---- 4. 搭建页头：本体（长会话名）、接入（长目标名）
    await page.goto(base + `/#/c/${s1.id}`);
    await page.locator("[data-build-header]").waitFor();
    await shot(page, `13-会话-正在搭建本体-长会话名-${width}`);
    await check(page, tag, ["[data-build-header]", "header"]);
    {
      const tb = await page.locator('button[title$="点击改名"]').first().boundingBox().catch(() => null);
      if (tb && tb.width < 48) errors.push(`[${tag}] 会话名被挤成 ${Math.round(tb.width)}px`);
    }
    await page.goto(base + `/#/c/${s2.id}`);
    await page.locator("[data-build-header]").waitFor();
    await shot(page, `14-会话-正在接入-长目标名-${width}`);
    await check(page, tag, ["[data-build-header]"]);
    {
      // 长目标名不能把「结束搭建」挤出窗口
      const eb = await page.locator("[data-build-end]").boundingBox();
      if (!eb || eb.x < 0 || eb.x + eb.width > width + 0.5 || eb.width < 40) errors.push(`[${tag}] 「结束搭建」被挤掉：${JSON.stringify(eb)}`);
    }
    // 会话页「+」：已经在接入里时不再列「接数据」
    await plus(page).click();
    const convItems = await page.locator("[data-build-option]").allTextContents();
    if (convItems.includes("接入数据")) errors.push(`[${tag}] 已经在接入里，「+」不该再列「接数据」：${convItems.join("|")}`);
    await shot(page, `15-会话-加号菜单-${width}`);
    await page.keyboard.press("Escape");
    // 结束搭建：失败提示写原因；成功后页头回到只有会话名，提示里能「接着搭」
    await page.route(`**/api/sessions/${s2.id}/build/end`, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "数据库暂时不可用" }) }));
    await page.locator("[data-build-end]").click();
    await page.getByText(/没能结束搭建/).first().waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 结束搭建失败没有写清原因的提示`));
    await shot(page, `16-会话-结束搭建失败-${width}`);
    await page.unroute(`**/api/sessions/${s2.id}/build/end`);
    await page.locator("[data-build-end]").click();
    await page.locator("[data-build-header]").waitFor({ state: "detached" });
    const undo = page.getByRole("button", { name: "接着搭" });
    await undo.waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 结束搭建后提示里没有「接着搭」`));
    await shot(page, `17-会话-已结束搭建-可接着搭-${width}`);
    if (await undo.count()) {
      await undo.click();
      await page.locator("[data-build-header]").waitFor({ timeout: 5000 }).catch(() => errors.push(`[${tag}] 「接着搭」后没回到搭建`));
      const txt = await page.locator("[data-build-header]").innerText().catch(() => "");
      if (!txt.includes(LONG_TARGET)) errors.push(`[${tag}] 「接着搭」后目标名丢了：${txt}`);
    }
    // 会话页选「搭本体」发送：先进入搭建再发（每个宽度一个新的日常会话）
    const daily = width === 1280 ? s3 : await api("POST", "/sessions", {});
    await page.goto(base + `/#/c/${daily.id}`);
    await noToasts(page);
    await page.locator("[data-composer]").waitFor();
    await plus(page).click();
    await page.locator('[data-build-option="ontology"]').click();
    await page.locator("[data-composer]").fill("帮我搭一个分析投放的本体");
    await shot(page, `18-会话-选了搭本体-${width}`);
    if (width === 1280) {
      await page.keyboard.press("Enter");
      await page.locator("[data-build-header]").waitFor({ timeout: 10_000 }).catch(() => errors.push(`[${tag}] 会话页选「搭本体」发出后页头没进搭建`));
      await page.waitForTimeout(800);
      await shot(page, `19-会话-发出后进入搭建-${width}`);
    }

    // ---- 5. 会话列表的搭建标签（UX 审查 #10：行文字是会话名，旁边小标签「搭建中 / 搭建」，悬停看「搭建 · X」）
    await page.goto(base + "/#/sessions");
    await page.locator("main [data-session-build]").first().waitFor({ timeout: 10_000 }).catch(() => errors.push(`[${tag}] 会话页没有搭建标签`));
    if (!/搭建 ·/.test((await page.locator("main [data-session-build]").first().getAttribute("title").catch(() => "")) ?? "")) errors.push(`[${tag}] 搭建标签悬停没有「搭建 · X」`);
    await shot(page, `20-全部会话-搭建标签-${width}`);
    await check(page, tag, ["main"]);

    // ---- 6. Kumi 助手 → 权限与执行
    await page.goto(base + "/#/settings/assistant");
    await page.locator("[data-assistant-permissions]").waitFor();
    await page.locator("[data-assistant-permissions]").scrollIntoViewIfNeeded();
    await shot(page, `21-设置-Kumi助手-权限与执行-${width}`);
    await check(page, tag, ["[data-assistant-permissions]"]);
    await ctx.close();
  }

  // ---- 7. 成员：「+」里没有「让 Kumi 搭」，各页没有搭建入口
  {
    const { ctx, page } = await open(1280, { ck: memberCookie });
    await page.goto(base + "/#/");
    await page.locator("[data-composer]").waitFor();
    if (await plus(page).count()) {
      await plus(page).click();
      if (await page.locator("[data-build-option]").count()) errors.push("[成员] 「+」里不该有「让 Kumi 搭」");
      await shot(page, "22-成员-首页加号菜单-1280");
      await page.keyboard.press("Escape");
    }
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(1200);
    await shot(page, "23-成员-本体页-1280");
    if (await page.getByRole("button", { name: "新建本体" }).count()) errors.push("[成员] 本体页不该有「新建本体」");
    await ctx.close();
  }

  // ---- 8. 英文 / 日文：最长的文案（首页标签 + 菜单、页头、权限与执行）
  for (const [locale, l] of [
    ["en-US", "en"],
    ["ja-JP", "ja"],
  ]) {
    // 账号的界面语言优先于浏览器语言：先把所有者的语言换过去
    await api("PATCH", "/auth/locale", { locale: l });
    for (const width of [420, 1280]) {
      const tag = `${l} ${width}`;
      const { ctx, page } = await open(width, { locale });
      await page.goto(base + "/#/");
      await page.locator("[data-composer]").waitFor();
      await plus(page).click();
      await shot(page, `30-${l}-首页-加号菜单-${width}`);
      await check(page, tag, ["[role=menu]"]);
      await page.locator('[data-build-option="skill"]').click();
      await shot(page, `31-${l}-首页-选了存成技能-${width}`);
      await check(page, tag, ["[data-composer-chips]"]);
      await page.goto(base + `/#/c/${s1.id}`);
      await page.locator("[data-build-header]").waitFor();
      await shot(page, `32-${l}-会话-搭建页头-${width}`);
      await check(page, tag, ["[data-build-header]"]);
      if (width === 420) {
        await page.goto(base + "/#/settings/assistant");
        await page.locator("[data-assistant-permissions]").waitFor();
        await page.locator("[data-assistant-permissions]").scrollIntoViewIfNeeded();
        await shot(page, `33-${l}-设置-权限与执行-${width}`);
        await check(page, tag, ["[data-assistant-permissions]"]);
      }
      // 用户内容（人名、连接名、会话名）除外
      const body = (await page.locator("body").innerText()).replace(/王小明的工作空间|王小明|^王$|演示模型|双 11[^\n]*|10 月投放复盘|Shopify 接入|新会话|周敏|做个周报看板|Shopify 海外旗舰店[^\n]*|示例营销指标|指标计算器|落地页诊断/gm, "");
      if (l === "en" && /[一-鿿]/.test(body)) errors.push(`[${tag}] 英文界面里有汉字：${(body.match(/[^\n]*[一-鿿][^\n]*/) ?? [""])[0].slice(0, 60)}`);
      await ctx.close();
    }
  }

  await api("PATCH", "/auth/locale", { locale: "zh" });
  // ---- 9. 预览卡与预览分栏（420 盖住会话区）
  {
    // Kumi 会话的确认方式不能比「权限与执行」更宽松：先放开到「重要操作时询问」
    await api("PUT", "/settings/assistant", { permissions: { approval: "sandbox" } });
    const session = await api("POST", "/sessions", { approvalMode: "sandbox" });
    const proj = join(rootDir, ws, session.id, "projects", "weekly");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "kumi-app.json"), JSON.stringify({ manifestVersion: 2, name: "周报看板", permissions: ["user.read"] }));
    writeFileSync(join(proj, "index.html"), `<!doctype html><meta charset="utf-8"><title>周报看板</title><h1>周报看板</h1><p>预览内容</p>`);
    const previewPort = await freePort();
    const steps = [
      { name: "bash", args: { command: `cd projects/weekly && (nohup python3 -m http.server ${previewPort} --bind 0.0.0.0 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)` } },
      { name: "preview_app", args: { port: previewPort, title: "周报看板 · 双 11 投放复盘（全渠道）", wait_seconds: 15, project: "projects/weekly" } },
    ];
    model.setScript("kumi-walk", (i) => {
      if (!/做个周报看板/.test(i.lastUser)) return { text: "周报看板" };
      const n = i.toolResults.length;
      if (n < steps.length) return { calls: [{ id: `c${n}`, ...steps[n] }] };
      return { text: "预览好了，点「打开预览」看看。" };
    });
    const run = await api("POST", `/sessions/${session.id}/runs`, { input: "做个周报看板" });
    for (let i = 0; i < 300; i++) {
      const r = await api("GET", `/runs/${run.runId}`);
      if (r.status === "awaiting_approval") {
        // Kumi 默认写操作先问：走查直接允许（确认卡本身由卡片走查覆盖）
        for (const ap of r.approvals ?? r.pendingApprovals ?? []) await api("POST", `/runs/${run.runId}/approvals/${ap.id}`, { decision: "approve" }).catch(() => {});
      }
      if (!["running", "awaiting_approval"].includes(r.status)) {
        if (r.status !== "completed") errors.push("预览运行没有完成：" + JSON.stringify(r).slice(0, 400));
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    const pidFile = join(rootDir, ws, session.id, "projects", "pv.pid");
    if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8").trim()));
    for (const width of [1280, 420]) {
      const tag = `预览 ${width}`;
      const { ctx, page } = await open(width);
      await page.goto(base + `/#/c/${session.id}`);
      const openBtn = page.getByRole("button", { name: "打开预览" }).first();
      await openBtn.waitFor({ timeout: 30_000 }).catch(async (e) => {
        await page.screenshot({ path: join(out, `debug-预览-${width}.png`) });
        throw e;
      });
      await openBtn.scrollIntoViewIfNeeded();
      await page.locator("[data-preview-card]").first().screenshot({ path: join(out, `40-预览卡-${width}.png`) });
      shots.push(`40-预览卡-${width}`);
      await check(page, tag, ["[data-preview-card]"]);
      await openBtn.click();
      await page.waitForTimeout(800);
      await shot(page, `41-预览分栏-${width}`);
      {
        const se = await page.evaluate(() => document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth);
        if (se > 1) errors.push(`[${tag}] 打开预览后页面横向滚动 ${se}`);
      }
      // 关掉分栏：Esc 或关闭按钮，焦点回「打开预览」
      const close = page.getByRole("button", { name: /关闭/ }).first();
      if (await close.count()) {
        await close.click();
        await page.waitForTimeout(400);
        await focusIs(page, tag, "[data-preview-card] button", "关掉预览后焦点应回「打开预览」");
      }
      await ctx.close();
    }
  }
} catch (e) {
  errors.push("脚本异常：" + (e?.stack || e));
} finally {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await browser?.close();
  server.kill();
  executor.close();
  await model.close();
}
writeFileSync(join(out, "shots.txt"), shots.join("\n"));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
