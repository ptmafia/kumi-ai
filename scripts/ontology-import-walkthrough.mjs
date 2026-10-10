// 上传导入走查（计划 §F.2，M2-10）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts），在真实界面上走一遍并截图：
//   1. 发布一个只有人工维护类型的核心（营销活动、达人；达人有邮箱这个个人信息属性）——发布被拦，发布检查里「查看并同意」就地同意后发布；
//   2. 实例页签空状态有「上传文件导入」；上传 CSV（带脏数据）→ 对字段（建议 + 可改）+ 预览（计数、有问题的行）→ 导入 → 结果；数据状态变成「有数据」；
//   3. 达人：上传含邮箱的 CSV → 同意书 → 勾选同意后导入；实例里邮箱打码；
//   4. 概览「个人信息与同意」列出已同意的项，能撤回（确认框）。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，并检查不横向溢出、对话框按钮在视口内。zh 全流程，en / ja 再看导入对话框。
// 用法：npm run build && node --import tsx scripts/ontology-import-walkthrough.mjs（环境变量：CHROME_PATH、IMPORT_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.IMPORT_WALK_OUT || join("/tmp/kumi-import-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const files = mkdtempSync(join(tmpdir(), "kumi-importwalk-files-"));
const CAMPAIGNS = join(files, "营销活动清单.csv");
writeFileSync(
  CAMPAIGNS,
  "﻿编号,活动名称,开始日期,结束日期,预算,负责人\n" +
    "d11,双 11,2026/11/1,2026年11月11日,\"¥50,000\",小王\n" +
    "618,年中大促,2026-06-01,2026-06-18,30000元,小李\n" +
    "spring,春季上新,2026-03-01,2026-03-15,12000,小张\n" +
    "bad,日期倒过来的活动,2026-12-10,2026-12-01,100,小张\n",
);
const KOLS = join(files, "达人名单.csv");
writeFileSync(KOLS, "账号,昵称,粉丝数,邮箱\nk001,小美,\"12,300\",mei@example.com\nk002,阿强,800,qiang@example.com\n");

const core = {
  types: [
    {
      name: "marketing_initiative", title: "营销活动", description: "一次有主题的营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier" },
        { name: "name", title: "名称", type: "text", required: true },
        { name: "start_date", title: "开始日期", type: "date" },
        { name: "end_date", title: "结束日期", type: "date" },
        { name: "budget", title: "预算", type: "currency", currency: "CNY" },
      ],
    },
    {
      name: "influencer", title: "达人", description: "合作的达人与他们的联系方式", kind: "entity", origin: "native", storage: "stored", primaryKey: ["handle"], titleProperty: "nickname",
      properties: [
        { name: "handle", title: "账号", type: "identifier" },
        { name: "nickname", title: "昵称", type: "text", required: true },
        { name: "followers", title: "粉丝数", type: "number" },
        { name: "email", title: "邮箱", type: "email", pii: "contact" },
      ],
    },
  ],
  links: [],
  constraints: [{ name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期", description: "活动的结束日期要在开始日期之后" }],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
};

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-importwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "import-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: "http://127.0.0.1:9/v1" } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));

const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "420", width: 420, height: 860 },
];
const errors = [];
let shots = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  let LANG = "zh";
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  /** 几何：页面不横向溢出；打开的对话框整个在视口里（可以内部滚动），底栏按钮看得见 */
  const geometry = async (label) => {
    const g = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const dlg = document.querySelector('[role="dialog"]');
      const r = dlg?.getBoundingClientRect();
      const buttons = dlg ? [...dlg.querySelectorAll("button")].filter((b) => b.offsetParent !== null) : [];
      const footer = dlg ? [...dlg.querySelectorAll("[data-ontology-import-submit]")].map((b) => b.getBoundingClientRect()) : [];
      const wide = dlg ? [...dlg.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > vw + 1 && !e.closest("[class*=overflow-auto]")).length : 0;
      return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, buttons: buttons.length, footer: footer.map((f) => ({ top: f.top, bottom: f.bottom, right: f.right })), wide };
    });
    if (g.overflow) errors.push(`[${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    for (const f of g.footer) if (f.bottom > g.vh + 1 || f.right > g.vw + 1) errors.push(`[${label}] 导入按钮不在视口里`);
    if (g.wide) errors.push(`[${label}] 对话框里有 ${g.wide} 个元素超出右边`);
  };
  const allViewports = async (name) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(250);
      await geometry(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  await step("01 发布含个人信息的类型：发布检查里就地同意", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(800);
    const cur = await api("GET", "/ontology/core");
    const r = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-publish]").click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("[data-ontology-pii-consent]").first().waitFor({ timeout: 10000 });
    await allViewports("01-发布被拦-要所有者同意");
    await dlg.locator("[data-ontology-pii-consent-grant]").first().click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog").last()).getByText("Agent 只能看到打码后的值", { exact: false }).first().waitFor({ timeout: 5000 });
    await allViewports("02-同意保存个人信息-确认框");
    await page.getByRole("button", { name: "同意", exact: true }).last().click();
    await page.getByRole("button", { name: /^发布$/ }).last().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: /^发布$/ }).last().click();
    // 「已发布」的提示自己收掉再往下走（截图不被它挡住）
    await page.waitForTimeout(6000);
  });

  await step("02 营销活动：空状态 → 上传 CSV → 对字段与预览 → 导入", async () => {
    await page.goto(base + "/#/ontology/core?tab=objects&type=marketing_initiative");
    await page.getByRole("button", { name: "上传文件导入" }).first().waitFor({ timeout: 10000 });
    await allViewports("03-实例空状态-上传文件导入");
    await page.getByRole("button", { name: "上传文件导入" }).first().click();
    await page.locator("[data-ontology-import-data]").waitFor();
    await allViewports("04-导入对话框-选文件");
    await page.locator("[data-ontology-import-input]").setInputFiles(CAMPAIGNS);
    await page.locator("[data-ontology-import-counts]").waitFor({ timeout: 15000 });
    const counts = await page.locator("[data-ontology-import-counts]").innerText();
    if (!/新增 3/.test(counts) || !/有问题 1/.test(counts)) errors.push(`[02] 计数不对：${counts}`);
    await allViewports("05-对字段与预览");
    await page.locator("[data-ontology-import-submit]").click();
    await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 20000 });
    await allViewports("06-导入结果");
    await page.getByRole("button", { name: "完成" }).click();
    await page.waitForTimeout(800);
    await allViewports("07-导入后的实例");
  });

  await step("03 类型页签：数据状态变成「有数据」", async () => {
    await page.goto(base + "/#/ontology/core?tab=types");
    await page.locator('[data-ontology-type="marketing_initiative"] [data-ontology-data-status="has_data"]').waitFor({ timeout: 10000 });
    await page.locator('[data-ontology-type="influencer"]').click();
    await page.locator("[data-ontology-type-import]").waitFor();
    await allViewports("08-类型抽屉-达人-空-上传文件导入");
  });

  await step("04 达人：含邮箱 → 同意书 → 勾选同意后导入；邮箱打码", async () => {
    await page.locator("[data-ontology-type-import]").click();
    await page.locator("[data-ontology-import-input]").setInputFiles(KOLS);
    await page.locator("[data-ontology-import-consent]").waitFor({ timeout: 15000 });
    if (!(await page.locator("[data-ontology-import-submit]").isDisabled())) errors.push("[04] 没勾同意时导入按钮应不可用");
    await allViewports("09-含个人信息-同意书");
    await page.locator("[data-ontology-import-consent-check]").click();
    await page.locator("[data-ontology-import-submit]").click();
    await page.locator('[data-ontology-import-result="done"]').waitFor({ timeout: 20000 });
    await page.getByRole("button", { name: "完成" }).click();
    await page.goto(base + "/#/ontology/core?tab=objects&type=influencer");
    await page.getByText("m***@example.com").first().waitFor({ timeout: 10000 });
    if (await page.getByText("mei@example.com").count()) errors.push("[04] 实例里出现了邮箱原值");
    await allViewports("10-达人实例-邮箱打码");
  });

  await step("05 概览：个人信息与同意，撤回确认框", async () => {
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-consents]").waitFor({ timeout: 10000 });
    await page.locator("[data-ontology-consents]").scrollIntoViewIfNeeded();
    // 「管理」里的一行：现状写「已同意保存 N 项」，点开看是哪些
    if (!/已同意保存 2 项/.test(await page.locator("[data-ontology-consents]").innerText())) errors.push("[05] 管理里没写已同意几项");
    await page.locator("[data-ontology-consents] button[aria-expanded]").first().click();
    await allViewports("11-概览-个人信息与同意");
    await page.locator("[data-ontology-consent]").first().getByRole("button", { name: "撤回" }).click();
    await allViewports("12-撤回确认框");
    await page.keyboard.press("Escape");
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 导入对话框`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + "/#/ontology/core?tab=objects&type=marketing_initiative");
      await page.reload();
      await page.waitForTimeout(1200);
      await page.locator("[data-ontology-object-import]").click();
      await page.locator("[data-ontology-import-input]").setInputFiles(CAMPAIGNS);
      await page.locator("[data-ontology-import-counts]").waitFor({ timeout: 15000 });
      if (lang === "en") {
        const han = await page.evaluate(() => {
          const dlg = document.querySelector("[data-ontology-import-data]");
          const walker = document.createTreeWalker(dlg, NodeFilter.SHOW_TEXT);
          const bad = [];
          // 句子里插进来的用户内容（类型名、列名放在引号里；约束说明是本体作者写的中文）不算漏翻
          const own = (t) => t.replace(/"[^"]*"/g, "").replace(/结束日期不能早于开始日期/g, "");
          for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(own(n.textContent)) && !n.parentElement.closest("[data-user-content]")) bad.push(n.textContent.trim());
          return bad.slice(0, 5);
        });
        if (han.length) errors.push(`[en] 对话框里有汉字：${han.join(" | ")}`);
      }
      await allViewports("13-导入对话框");
      await page.keyboard.press("Escape");
    });
  }
} finally {
  await browser?.close();
  server.kill();
}
if (/[a-z]+@example\.com/.test(logs.replace(/owner@example\.com/g, ""))) errors.push("服务器日志里有未打码的邮箱");
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, errors }, null, 2));
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
