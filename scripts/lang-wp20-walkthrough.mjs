// WP20（文字系统与显示杂项）的截图自查：生产构建 + 临时数据目录（全新库，不碰 3008）+ 随机端口。
//   1. 关系图：韩文 / 泰文 / 越南文的类型名与关系名（「포함」「รวม」）——英文界面里关系短句换成 has many / belongs to one，
//      中文界面里谚文、泰文关系名也换；泰文、越南文标签按字素量宽，不提前截断；
//   2. 回答里的粗体：泰文「**สรุป:**ยอดขาย」、韩文「**요약:**매출」照常加粗，星号不外露（服务端渲染真实组件 + 生产样式）；
//   3. 提问卡表单：「（可选）」只看 required（必填标 *，非必填各一个）。
// 两种宽度（1280×800、420×860）截图并做几何检查：页面不横向滚动、关系短句不压卡片、粗体里没有星号。
// 用法：npm run build && node --import tsx scripts/lang-wp20-walkthrough.mjs（WP20_WALK_OUT 改截图目录，默认 /tmp/kumi-wp20-walk）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { AssistantText } from "../src/features/conversation/Messages.tsx";
import { SchemaForm } from "../src/components/SchemaForm.tsx";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.WP20_WALK_OUT || "/tmp/kumi-wp20-walk";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const VIEWPORTS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];

// ---- 本体：谚文、泰文、越南文
const type = (name, title) => ({ name, title, kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name", properties: [{ name: "code", title: "ID", type: "identifier" }, { name: "name", title: "Name", type: "text" }] });
const link = (name, from, to, title, inverseTitle, cardinality = "many_to_one") => ({ name, from, to, title, inverseTitle, cardinality, basis: "manual" });
const DEF = {
  types: [type("campaign", "광고 캠페인"), type("ad", "광고 소재"), type("channel", "ช่องทางการขายออนไลน์"), type("order", "คำสั่งซื้อที่แล้ว"), type("store", "Cửa hàng Hà Nội"), type("region", "Khu vực miền Bắc")],
  links: [link("campaign_ads", "campaign", "ad", "포함", "속함", "one_to_many"), link("order_channel", "order", "channel", "รวม", "มี"), link("store_region", "store", "region", "thuộc về", "có")],
  constraints: [],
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-wp20walk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "wp20-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: "http://127.0.0.1:9/v1" } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
if (prep.status !== 0) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let shots = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  await ctx.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "[data-sonner-toaster]{display:none!important}" }))));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const shot = (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}.png`), fullPage: true });
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const noHScroll = async (label) => {
    const w = await page.evaluate(() => [document.scrollingElement.scrollWidth, window.innerWidth]);
    if (w[0] > w[1] + 1) errors.push(`[${label}] 页面横向滚动 ${w[0]}/${w[1]}`);
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  const imp = await api("POST", "/ontology/core/import", { definition: DEF });
  if (imp.status >= 300) throw new Error("导入本体失败：" + JSON.stringify(imp.body).slice(0, 400));

  // ---- 1. 关系图
  for (const lang of ["en", "zh"]) {
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.goto(base + "/#/ontology/core?tab=links");
      await page.reload();
      await page.locator("[data-ontology-graph], [data-ontology-link]").first().waitFor({ timeout: 15000 });
      if (v.width < 768) {
        const radio = page.getByRole("radio").first();
        if ((await radio.getAttribute("aria-checked").catch(() => "true")) !== "true") await radio.click();
      }
      await page.waitForTimeout(500);
      await page.evaluate(() => document.querySelector("[data-ontology-graph]")?.scrollIntoView({ block: "center" }));
      const r = await page.evaluate(() => {
        const g = document.querySelector("[data-ontology-graph]");
        if (!g) return { missing: true };
        const edges = [...g.querySelectorAll("[data-ontology-edge] text")].map((t) => t.textContent);
        const cards = [...g.querySelectorAll("[data-ontology-node] > rect:first-of-type")].map((x) => x.getBoundingClientRect());
        const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        const overlap = [];
        for (const l of g.querySelectorAll("[data-ontology-edge] rect")) for (const c of cards) if (hit(l.getBoundingClientRect(), c)) overlap.push(l.parentElement.getAttribute("data-ontology-edge"));
        // 卡片标题：省略号（被截断）的个数
        const titles = [...g.querySelectorAll("[data-ontology-node] text")].map((t) => t.textContent).filter(Boolean);
        return { edges, overlap, titles };
      });
      const label = `关系图 ${lang} ${v.name}`;
      if (r.missing) errors.push(`[${label}] 没有画出关系图`);
      else {
        if (r.overlap.length) errors.push(`[${label}] 关系短句压住卡片：${r.overlap.join("、")}`);
        if (lang === "en" && r.edges.some((e) => /[\p{Script=Hangul}\p{Script=Thai}]/u.test(e))) errors.push(`[${label}] 英文关系短句里拼进了谚文 / 泰文：${r.edges.join(" | ")}`);
        if (lang === "zh" && r.edges.some((e) => /[\p{Script=Hangul}\p{Script=Thai}]/u.test(e))) errors.push(`[${label}] 中文关系短句里拼进了谚文 / 泰文：${r.edges.join(" | ")}`);
        console.error(`${label}：关系短句 ${r.edges.join(" | ")}；卡片文字 ${r.titles.slice(0, 8).join(" | ")}`);
      }
      await noHScroll(label);
      await page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-map-${lang}-${v.name}.png`) });
    }
  }

  // ---- 2 / 3. 回答粗体与表单：服务端渲染真实组件，套生产样式
  const css = readdirSync("dist/client/assets").filter((f) => f.endsWith(".css")).map((f) => `<link rel="stylesheet" href="${base}/assets/${f}">`).join("");
  const answer = renderToStaticMarkup(h(AssistantText, { markdown: "**สรุป:**ยอดขายเดือนที่แล้ว 1,250,000 บาท เพิ่มขึ้น 12%\n\n- **ช่องทาง:**Meta และ Google\n- **요약:**매출이 전월 대비 12% 증가\n- **规则内容：**每天 9 点检查", actions: false }));
  const form = renderToStaticMarkup(
    h(SchemaForm, {
      schema: { type: "object", required: ["target"], properties: { target: { type: "string", title: "목표 고객" }, brand: { type: "string", title: "Marca" }, words: { type: "string", title: "คำต้องห้าม" } } },
      value: {},
      onChange: () => {},
      idPrefix: "w",
    }),
  );
  for (const v of VIEWPORTS) {
    await page.setViewportSize({ width: v.width, height: v.height });
    await page.setContent(`<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${css}</head><body class="bg-canvas text-ink"><main style="max-width:720px;margin:24px auto;padding:0 16px"><section data-answer>${answer}</section><hr style="margin:24px 0"><section data-form>${form}</section></main></body></html>`, { waitUntil: "networkidle" });
    const r = await page.evaluate(() => ({
      stars: (document.querySelector("[data-answer]")?.textContent ?? "").includes("**"),
      strong: [...document.querySelectorAll("[data-answer] strong")].map((s) => s.textContent),
      optional: (document.querySelector("[data-form]")?.textContent ?? "").split("（可选）").length - 1,
      required: document.querySelectorAll('[data-form] [aria-required="true"]').length,
    }));
    const label = `回答与表单 ${v.name}`;
    if (r.stars) errors.push(`[${label}] 回答里露出了星号`);
    if (r.strong.length !== 4) errors.push(`[${label}] 粗体 ${r.strong.length} 处（应为 4）：${r.strong.join(" | ")}`);
    if (r.optional !== 2) errors.push(`[${label}] 「（可选）」${r.optional} 个（应为 2：只有非必填的两个字段）`);
    console.error(`${label}：粗体 ${r.strong.join(" | ")}；可选 ${r.optional}；必填 ${r.required}`);
    await noHScroll(label);
    await shot(`answer-form-${v.name}`);
  }
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  rmSync(dataDir, { recursive: true, force: true });
}
console.error(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.error("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.error("没有问题");
