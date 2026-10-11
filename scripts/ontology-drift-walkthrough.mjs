// 检查变化与分组规则走查（计划 M2-7）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假广告平台，在真实界面上走一遍并截图：
//   1. 发布一个只接 Meta 的公共本体；概览「检查变化」第一次只记基线（「没有发现变化」）；
//   2. 假平台给广告活动加字段「objective」、出现新状态 archived → 再检查：「这次自动应用了」两条人话，版本 +1；「最近一次自动应用」展开、撤销确认框；
//   3. 假平台把 name 改名成 campaign_name、objective 变成数字 → 再检查：「待处理」两条 +「让助手处理」；总览公共本体卡「待处理 N 项」；
//   4. 分组规则：新建 → 选「双 11」、开头是「双11 Meta」→ 句子 → 预览命中（勾选列表）→ 确认 → 规则以句子列出（未发布）。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、对话框在视口里、按钮看得见；zh 全流程，en / ja 再看概览与分组对话框（英文里不夹汉字）。
// 用法：npm run build && node --import tsx scripts/ontology-drift-walkthrough.mjs（环境变量：CHROME_PATH、DRIFT_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startFakePlatforms, seedDouble11 } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.DRIFT_WALK_OUT || join("/tmp/kumi-drift-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const fake = await startFakePlatforms();
seedDouble11(fake);

// 只接 Meta 的公共本体：DTC 夹具里留下 Meta 的来源与团队维护的类型；广告活动的状态改成单选
const core = JSON.parse(readFileSync("tests/fixtures/ontology/dtc-core.json", "utf8"));
for (const t of core.types) if (t.sources) t.sources = t.sources.filter((s) => s.integration === "meta-ads");
core.types = core.types.filter((t) => t.origin === "native" || t.sources?.length);
const names = new Set(core.types.map((t) => t.name));
core.links = core.links.filter((l) => names.has(l.from) && names.has(l.to));
core.measures = core.measures.filter((m) => names.has(m.on));
const ms = new Set(core.measures.map((m) => m.name));
core.metrics = core.metrics.filter((m) => m.type !== "derived" && [m.measure, m.numerator, m.denominator].filter(Boolean).every((x) => ms.has(x)));
core.constraints = core.constraints.filter((c) => names.has(c.on));
core.guidance = core.guidance.filter((g) => !g.on || names.has(g.on));
core.actions = core.actions.filter((a) => !a.on || names.has(a.on));
const st = core.types.find((t) => t.name === "campaign").properties.find((p) => p.name === "status");
st.type = "single_select";
st.options = [{ value: "active" }, { value: "paused" }];

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-driftwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "drift-walk-pass-1";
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
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`), fullPage: false });
  /** 几何：页面不横向溢出；对话框整个在视口里；看得见的按钮不超出右边 */
  const geometry = async (label, focus) => {
    const g = await page.evaluate((focus) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const dlg = document.querySelector('[role="dialog"]');
      const r = dlg?.getBoundingClientRect();
      const scope = dlg ?? (focus ? document.querySelector(focus) : null);
      const wide = scope ? [...scope.querySelectorAll("button, p, li, h2, h3")].filter((e) => e.getBoundingClientRect().right > vw + 1).length : 0;
      return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, wide };
    }, focus);
    if (g.overflow) errors.push(`[${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    if (g.wide) errors.push(`[${label}] 有 ${g.wide} 个元素超出右边`);
  };
  const allViewports = async (name, focus) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (focus) await page.locator(focus).first().scrollIntoViewIfNeeded().catch(() => {});
      await geometry(`${LANG} ${name} ${v.name}`, focus);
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
  const check = async () => {
    await page.locator("[data-ontology-drift-check]").click();
    await page.locator("[data-ontology-drift-check]:not([disabled])").waitFor({ timeout: 60000 });
    await page.waitForTimeout(6000); // 提示自己收掉，截图不被挡
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  await step("00 准备：Meta 集成、发布公共本体、营销活动「双 11」", async () => {
    const meta = fake.integrations().meta;
    const r = await api("POST", "/resources", { kind: "integration", name: meta.name, data: meta.data, secret: meta.secret });
    if (r.status >= 300) throw new Error("建集成失败 " + JSON.stringify(r.body));
    const cur = await api("GET", "/ontology/core");
    const d = await api("PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (d.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(d.body));
    const p = await api("POST", "/ontology/core/publish", { expectedDraftHash: d.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body).slice(0, 600));
    await api("PATCH", "/ontology/core", { settings: { values: { meta_account_id: "act_1001" }, timezone: "Asia/Shanghai", currency: "CNY" } });
    const o = await api("POST", "/ontology/objects/marketing_initiative", { value: { code: "d11", name: "双 11" } });
    if (o.status >= 300) throw new Error("建营销活动失败 " + JSON.stringify(o.body));
  });

  await step("01 第一次检查：只记基线", async () => {
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-drift]").waitFor({ timeout: 10000 });
    await allViewports("01-检查变化-还没检查过", "[data-ontology-drift]");
    await check();
    await page.locator("[data-ontology-drift-last]").waitFor();
    await allViewports("02-第一次检查后", "[data-ontology-drift]");
  });

  await step("02 新字段与新取值：自动应用", async () => {
    for (const c of fake.meta.campaigns) c.objective = "OUTCOME_SALES";
    fake.meta.campaigns[0].status = "ARCHIVED";
    await check();
    const applied = await page.locator('[data-ontology-drift-group="applied"]').innerText();
    if (!applied.includes("Meta 新增了「营销目标」字段，已自动加进广告活动")) errors.push(`[02] 自动应用的句子不对：${applied}`);
    await allViewports("03-自动应用了", "[data-ontology-drift]");
    await page.locator("[data-ontology-auto-apply-record] summary").click();
    await allViewports("04-最近一次自动应用-展开", "[data-ontology-auto-apply-record]");
    await page.locator("[data-ontology-auto-apply-undo]").click();
    await page.getByRole("alertdialog").or(page.getByRole("dialog")).first().waitFor();
    await allViewports("05-撤销确认框");
    await page.keyboard.press("Escape");
  });

  await step("03 改名与类型变化：待处理", async () => {
    for (const c of fake.meta.campaigns) {
      c.campaign_name = c.name;
      delete c.name;
      c.objective = 7;
    }
    await check();
    const pending = await page.locator('[data-ontology-drift-group="pending"]').innerText();
    if (!/改名成了「campaign_name」/.test(pending)) errors.push(`[03] 没有改名的待处理：${pending}`);
    await allViewports("06-待处理", "[data-ontology-drift-group=pending]");
    await page.goto(base + "/#/ontology");
    await page.locator("[data-ontology-core-pending]").waitFor({ timeout: 10000 });
    await allViewports("07-总览-公共本体卡待处理", "[data-ontology-core-card]");
    // 改回来，分组规则按名称匹配
    for (const c of fake.meta.campaigns) {
      c.name = c.campaign_name;
      delete c.campaign_name;
    }
  });

  await step("04 分组规则：预览命中、确认", async () => {
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-grouping-new]").click();
    await page.locator("[data-ontology-grouping-dialog]").waitFor();
    await page.locator("[data-ontology-grouping-value]").fill("双11 Meta");
    await page.locator("[data-ontology-grouping-sentence]").waitFor();
    await allViewports("08-新建分组规则-句子");
    await page.locator("[data-ontology-grouping-preview-run]").click();
    await page.locator("[data-ontology-grouping-preview]").waitFor({ timeout: 30000 });
    const pv = await page.locator("[data-ontology-grouping-preview]").innerText();
    if (!/会关联 8 个/.test(pv)) errors.push(`[04] 预览不对：${pv.slice(0, 200)}`);
    await allViewports("09-预览命中");
    await page.locator("[data-ontology-grouping-confirm]").click();
    await page.locator("[data-ontology-grouping-dialog]").waitFor({ state: "detached", timeout: 30000 });
    await page.waitForTimeout(6000);
    await page.locator('[data-ontology-grouping-rule="draft"]').waitFor({ timeout: 10000 });
    await allViewports("10-规则写成句子-未发布", "[data-ontology-grouping]");
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 概览与分组对话框`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + "/#/ontology/core");
      await page.reload();
      await page.locator("[data-ontology-drift]").waitFor({ timeout: 10000 });
      await page.waitForTimeout(800);
      if (lang === "en") {
        const han = await page.evaluate(() => {
          const bad = [];
          for (const root of document.querySelectorAll("[data-ontology-drift], [data-ontology-grouping]")) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            // 参数里的用户内容（类型标题、营销活动名、平台字段名）是中文定义里来的，允许
            const own = (t) => t.replace(/[“"「][^”"」]*[”"」]/g, "").replace(/广告活动|营销活动|名称|状态|每日广告花费|双 ?11/g, "");
            for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(own(n.textContent)) && !n.parentElement.closest("[data-user-content]")) bad.push(n.textContent.trim());
          }
          return bad.slice(0, 5);
        });
        if (han.length) errors.push(`[en] 概览里有汉字：${han.join(" | ")}`);
      }
      await allViewports("11-检查变化", "[data-ontology-drift]");
      await allViewports("12-分组规则", "[data-ontology-grouping]");
      await page.locator("[data-ontology-grouping-new]").click();
      await page.locator("[data-ontology-grouping-value]").fill("2611_");
      await page.locator("[data-ontology-grouping-sentence]").waitFor();
      await allViewports("13-新建分组规则");
      await page.keyboard.press("Escape");
    });
  }
} finally {
  await browser?.close();
  server.kill();
  await fake.close();
}
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n` + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
