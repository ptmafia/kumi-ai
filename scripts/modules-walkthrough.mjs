// Kumi 自带模块（表单、落地页）的首次使用旅程走查：在临时数据目录上启动生产构建，用本机 Chrome 逐屏截图（1440 宽，关键屏另截 1180 宽）。
// 不接模型：一句话新建与编辑器里的 AI 改由真实模型复测覆盖（docs/MODULES.md「验收」）；这里走「入口 → 模板 / 空白页新建 → 手改 →
// 发布 → 匿名打开 / 提交 → 分析 / 数据 → 本体里的线索要所有者同意 → 组件存进组件库再复用」。
// 用法：npm run build && node --import tsx scripts/modules-walkthrough.mjs（tsx：示例答案用 shared/forms/sampleAnswers.ts，和「测试提交」同一份）
// 环境变量：CHROME_PATH（默认 macOS Chrome）、WALKTHROUGH_OUT（默认 /tmp/kumi-modules-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { bannedCopyOn } from "./walkthrough-copy-guard.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-modules-walkthrough-"));
const out = process.env.WALKTHROUGH_OUT || join("/tmp/kumi-modules-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// 只按这个子进程停（不按端口找进程）
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_URL: base }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 600 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

let browser;
const errors = [];
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/status of 40[49]/.test(m.text()) && errors.push(m.text()));
  let n = 0;
  const shot = async (name, p = page) => {
    await p.waitForTimeout(600);
    const file = join(out, `${String(++n).padStart(2, "0")}-${name}.png`);
    await p.screenshot({ path: file });
    console.log("截图", file);
  };
  /** 关键屏另截一张 1180 宽（两宽度核对遮挡与显示不全） */
  const narrow = async (name) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await shot(name + "-1180");
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const step = async (name, fn, o = {}) => {
    try {
      await fn();
      const banned = await bannedCopyOn(page);
      if (banned.length) throw new Error("界面上出现了不该有的说法：" + banned.join("、"));
      await shot(name);
      if (o.narrow) await narrow(name);
    } catch (e) {
      errors.push(`[${name}] ${e.message}`);
      await shot(name + "-失败");
    }
  };
  const api = (method, path, body, p = page) =>
    p.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body !== undefined ? JSON.stringify(body) : undefined });
        const t = await r.text();
        let b = t;
        try {
          b = JSON.parse(t);
        } catch {}
        return { status: r.status, body: b };
      },
      { method, path, body },
    );
  const main = () => page.locator("main").last();

  // ── 账号 ──
  await page.goto(base);
  await page.locator("input").first().waitFor();
  await page.locator("input").first().fill("走查员");
  await page.locator('input[type="email"]').fill("modules@example.com");
  await page.locator('input[type="password"]').fill("modules-walk-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\/c\//, { timeout: 20000 });

  // ── 入口 ──
  await step("入口-工作空间菜单的 Kumi 自带", async () => {
    await page.goto(base + "/#/");
    await page.getByRole("button", { name: /^工作空间/ }).first().click();
    await page.getByText("Kumi 自带", { exact: true }).waitFor({ timeout: 10000 });
    for (const x of ["落地页", "表单"]) if (!(await page.getByRole("menuitem", { name: new RegExp(`^${x}`) }).count())) throw new Error(`菜单里没有「${x}」`);
  });
  await page.keyboard.press("Escape");
  await step("入口-全部应用的 Kumi 自带", async () => {
    await page.goto(base + "/#/apps");
    await page.getByRole("list", { name: "Kumi 自带" }).waitFor({ timeout: 10000 });
  });
  await step("入口-输入框「+ → 创建」", async () => {
    await page.goto(base + "/#/");
    await page.getByRole("button", { name: /让 Kumi 搭/ }).first().click();
    await page.getByRole("menuitem", { name: "创建" }).click();
    for (const x of ["新建落地页", "新建表单"]) await page.getByRole("menu").getByText(x, { exact: true }).waitFor({ timeout: 5000 });
  });
  await page.keyboard.press("Escape");

  // ── 表单 ──
  await step("表单-空列表", async () => {
    await page.goto(base + "/#/forms");
    await main().getByText("还没有表单").waitFor({ timeout: 10000 });
  }, { narrow: true });
  let formId = "";
  await step("表单-新建页", async () => {
    await page.goto(base + "/#/forms/new");
    await page.getByText("或者从一个模板开始").waitFor({ timeout: 10000 });
  });
  await step("表单-从模板建好进编辑器", async () => {
    await page.locator('[data-form-template="lead_capture"]').click();
    await page.waitForURL(/#\/forms\/form_/, { timeout: 20000 });
    formId = page.url().match(/form_[0-9a-f]+/)[0];
    await page.getByRole("button", { name: /发布/ }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(2500);
  }, { narrow: true });
  await step("表单-手改标题后自动保存", async () => {
    const before = (await api("GET", `/forms/${formId}`)).body.draftRev;
    const title = page.locator("textarea").first();
    await title.click();
    await title.press("End");
    await title.type("（走查）");
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(300);
      if ((await api("GET", `/forms/${formId}`)).body.draftRev > before) return;
    }
    throw new Error("手改后草稿修订号没有变（自动保存没发生）");
  });
  await step("表单-逻辑页", async () => {
    await page.goto(base + `/#/forms/${formId}/logic`);
    await page.waitForTimeout(2000);
  });
  await step("表单-外观页", async () => {
    await page.goto(base + `/#/forms/${formId}/theme`);
    await page.waitForTimeout(2000);
  });
  await step("表单-语言页", async () => {
    await page.goto(base + `/#/forms/${formId}/languages`);
    await page.waitForTimeout(2000);
  });
  let code = "";
  await step("表单-发布", async () => {
    await page.goto(base + `/#/forms/${formId}/publish`);
    await main().getByRole("button", { name: "发布", exact: true }).first().click();
    const dlg = page.getByRole("dialog");
    await dlg.waitFor({ timeout: 5000 });
    await shot("表单-发布确认");
    await dlg.getByRole("button", { name: /^发布/ }).last().click();
    await main().getByText("线上是第 1 版").waitFor({ timeout: 15000 });
    code = (await api("GET", `/forms/${formId}`)).body.code;
    if (!code) throw new Error("发布后没有公开码");
  }, { narrow: true });
  await step("表单-分享（链接、二维码、内嵌）", async () => {
    await page.goto(base + `/#/forms/${formId}/publish/share`);
    await main().getByText("公开链接").first().waitFor({ timeout: 10000 });
  });
  await step("表单-答卷去哪（线索要所有者同意）", async () => {
    await page.goto(base + `/#/forms/${formId}/publish/data`);
    await main().getByText("留资写成「线索」").waitFor({ timeout: 10000 });
    await main().getByText(/要工作空间所有者在本体里同意保存联系方式/).waitFor({ timeout: 10000 });
  }, { narrow: true });

  // 匿名填写（新的浏览器上下文：没有 Kumi 的 Cookie）
  const anon = await browser.newContext({ viewport: { width: 420, height: 860 }, locale: "zh-CN" });
  const ap = await anon.newPage();
  ap.on("pageerror", (e) => errors.push("[填写页] " + String(e)));
  try {
    const r = await ap.goto(`${base}/f/${code}`);
    if (r.status() !== 200) throw new Error(`填写页 ${r.status()}`);
    await ap.waitForTimeout(1500);
    await shot("表单-匿名打开填写页", ap);
    // 用公开提交接口交一份（和填写页同一条路；各题答案按定义造）
    const def = (await api("GET", `/forms/${formId}`)).body.draft;
    const { sampleAnswers } = await import("../shared/forms/sampleAnswers.ts");
    const answers = sampleAnswers(def);
    const status = await ap.evaluate(async ({ code, answers }) => (await fetch(`/api/public/forms/${code}/responses`, { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers, complete: true }) })).status, { code, answers });
    if (status !== 200) errors.push(`[表单-匿名提交] 状态 ${status}`);
  } catch (e) {
    errors.push(`[表单-匿名打开] ${e.message}`);
  }
  await anon.close();
  await step("表单-分析", async () => {
    await page.goto(base + `/#/forms/${formId}/analytics`);
    await page.waitForTimeout(3000);
  }, { narrow: true });

  // 本体：所有者在待处理里同意保存「线索」的联系方式，再发布
  await step("本体-待处理里的线索同意", async () => {
    await page.goto(base + "/#/ontology/core");
    await page.getByRole("button", { name: "同意保存" }).first().waitFor({ timeout: 15000 });
  });
  await step("本体-同意书", async () => {
    await page.getByRole("button", { name: "同意保存" }).first().click();
    await page.getByRole("button", { name: "同意并通过" }).waitFor({ timeout: 5000 });
  });
  await step("本体-同意后发布", async () => {
    await page.getByRole("button", { name: "同意并通过" }).click();
    await page.waitForTimeout(2000);
    await page.getByRole("button", { name: "检查并发布" }).first().click();
    const dlg = page.locator('[role="dialog"], [role="alertdialog"]').last();
    await dlg.getByRole("button", { name: "发布", exact: true }).click();
    await page.waitForTimeout(4000);
    const types = ((await api("GET", "/ontology/core")).body?.data?.published?.types ?? []).map((t) => t.name);
    if (!types.includes("lead")) throw new Error("同意并发布后「线索」类型没发布：" + types.join("、"));
  });

  // ── 落地页 ──
  await step("落地页-空列表", async () => {
    await page.goto(base + "/#/landing-pages");
    await main().getByText("还没有落地页").waitFor({ timeout: 10000 });
  });
  await step("落地页-新建页", async () => {
    await page.goto(base + "/#/landing-pages/new");
    await page.locator("[data-lp-new-blank]").waitFor({ timeout: 10000 });
  }, { narrow: true });
  let pageId = "";
  await step("落地页-空白页进编辑器", async () => {
    await page.locator("[data-lp-new-blank]").click();
    await page.waitForURL(/#\/landing-pages\/landing_page_/, { timeout: 20000 });
    pageId = page.url().match(/landing_page_[0-9a-f]+/)[0];
    await page.waitForTimeout(5000);
  }, { narrow: true });
  await step("落地页-插入常见问题区块并自动保存", async () => {
    const before = (await api("GET", `/landing-pages/${pageId}`)).body.draftRev;
    await page.getByRole("tab", { name: "组件" }).click();
    await page.locator('[data-lp-component-insert]').filter({ hasText: "常见问题" }).first().click();
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(400);
      if ((await api("GET", `/landing-pages/${pageId}`)).body.draftRev > before) return;
    }
    throw new Error("插入后草稿修订号没有变");
  });
  await step("落地页-存进组件库", async () => {
    await page.getByRole("tab", { name: "图层" }).click();
    await page.waitForTimeout(500);
    // 选中第一个区块（图层树第一行）
    await page.locator('[role="tree"] [role="treeitem"]').first().click();
    await page.getByRole("tab", { name: "组件" }).click();
    await page.locator("[data-lp-save-component]").click();
    await page.getByPlaceholder(/组件名/).fill("走查的常见问题");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.getByTitle("插入「走查的常见问题」").waitFor({ timeout: 10000 });
  });
  await step("落地页-发布页", async () => {
    await page.goto(base + `/#/landing-pages/${pageId}/publish`);
    await page.waitForTimeout(3000);
  }, { narrow: true });
  let lpUrl = "";
  await step("落地页-发布", async () => {
    const r = await api("POST", `/landing-pages/${pageId}/publish`, { note: "走查" });
    if (r.status !== 200) throw new Error(`发布 ${r.status}：${JSON.stringify(r.body).slice(0, 300)}`);
    lpUrl = r.body.url;
    await page.reload();
    await page.waitForTimeout(3000);
  });
  const anon2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
  const lp = await anon2.newPage();
  try {
    const r = await lp.goto(lpUrl);
    if (r.status() !== 200) throw new Error(`托管页 ${r.status()}`);
    await lp.waitForTimeout(2000);
    await shot("落地页-匿名打开（手机宽）", lp);
  } catch (e) {
    errors.push(`[落地页-匿名打开] ${e.message}`);
  }
  await anon2.close();
  await step("落地页-复用组件到新页", async () => {
    const r = await api("POST", "/landing-pages", { name: "复用组件的页" });
    await page.goto(base + `/#/landing-pages/${r.body.id}`);
    await page.waitForTimeout(5000);
    await page.getByRole("tab", { name: "组件" }).click();
    await page.getByTitle("插入「走查的常见问题」").click();
    await page.waitForTimeout(3000);
    const comps = (await api("GET", "/lp-components")).body.components;
    const used = (await api("GET", `/lp-components/${comps[0].id}`)).body.usedBy ?? [];
    if (!used.some((u) => u.id === r.body.id)) throw new Error("组件详情的「被哪些落地页使用」里没有新页");
  });
  await step("落地页-数据页", async () => {
    await page.goto(base + `/#/landing-pages/${pageId}/data`);
    await page.waitForTimeout(3000);
  }, { narrow: true });
  await step("落地页-列表（有数据后）", async () => {
    await page.goto(base + "/#/landing-pages");
    await page.waitForTimeout(2000);
  });
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\n截图目录：${out}`);
if (errors.length) {
  console.log("\n问题：");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
}
