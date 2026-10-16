// 懂你走查（feat/ux-sensible-defaults，静态稿 kumi-mockups/ux-north-star.html §5）：生产构建 + 随机端口 + 临时数据目录 + 假 Shopify / Meta + 脚本化假模型，
// 演示空间 v9 公共本体（准备沿用 scripts/trust-explain-setup.ts）。Meta 上 6 个有转化的活动、5 个花了钱没有转化的活动：
//   问「上周 ROAS 最差的 3 个活动」→ 没转化的不比；「我替你做了这些选择」多一条「比哪些广告活动」（可改）；回答下面有「看 5 个没有转化价值的广告活动」；
//   点「改」→ 选「包括没有转化价值的」→ 发出一句普通消息、再算一次（这次全都比）。
// 1280×800 与 420×860 下截图并量几何（页面 / 正文列不横向滚动、选择块与下一步在正文列内、按钮命中区 ≥ 32、文字不被裁），英文、日文各截一张 1280。
// 用法：npm run build && node --import tsx scripts/ux-defaults-walkthrough.mjs（环境变量：CHROME_PATH、UX_DEF_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.UX_DEF_WALK_OUT || join("/tmp/kumi-ux-defaults-walk", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REGINA = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";

// ---- 假平台：Meta 上 6 个有转化、5 个没转化的活动（最近 20 天）；Shopify 一件主推商品（准备脚本要） -------------------------
const fake = await startFakePlatforms();
fake.shopify.products.splice(0, Infinity, { id: "gid://shopify/Product/9101", legacyResourceId: "9101", title: REGINA, handle: "boots-reginapro-black", status: "ACTIVE", productType: "ブーツ", vendor: "K", createdAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", totalInventory: 10 });
fake.shopify.variants.splice(0, Infinity);
const ymd = (d) => d.toISOString().slice(0, 10);
const GOOD = ["秋冬靴 · 再营销", "乐福鞋 · 兴趣", "flora · 广泛", "品牌词搜索", "直播引流", "老客召回"];
const ZERO = ["【xn】【大组】", "【xn】【大组】排除东京", "【YJ】flora boots", "测试 · 新素材", "测试 · 宽泛人群"];
const all = [...GOOD.map((n, i) => ({ id: `2385000001${i}`, name: n, roas: 0.4 + i * 0.5 })), ...ZERO.map((n, i) => ({ id: `2385000002${i}`, name: n, roas: 0 }))];
fake.meta.campaigns.splice(0, Infinity, ...all.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let back = 20; back >= 0; back--) {
  const date = ymd(new Date(Date.now() + 8 * 3600_000 - back * 86_400_000));
  all.forEach((c, i) => {
    const spend = 30 + ((back * 37 + i * 131) % 60);
    fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: date, spend: String(spend), account_currency: "USD", action_values: c.roas ? [{ action_type: "omni_purchase", value: String(Math.round(spend * c.roas * 100) / 100) }] : [] });
  });
}

// ---- 脚本化模型 ------------------------------------------------------------------------------------------------
const model = await startScriptedModel();
const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{"), String(s).lastIndexOf("}") + 1));
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
model.setScript("trust-walk", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "最差的活动" };
  const q = i.lastUser;
  const n = i.toolResults.length;
  const includeAll = /包括没有/.test(q);
  if (n === 0) return call("c_rank", "compute_metric", { metric: "platform_roas", period: "last_week", groupBy: ["campaign"], order: "asc", limit: 3, ...(includeAll ? { sample: "all" } : {}) });
  if (n === 1)
    return call("c_card", "show_card", {
      type: "table",
      title: includeAll ? "上周 ROAS 最差的 3 个活动（含没有转化的）" : "上周 ROAS 最差的 3 个活动",
      data: { columns: [{ key: "c", label: "广告活动", type: "text" }, { key: "roas", label: "ROAS（平台口径）", type: "number" }], rows: { $ref: "c_rank#/rows", map: { c: "/group/campaign/title", roas: "/value" } } },
      sources: [{ stepId: "c_rank" }],
    });
  const r = jsonOf(i.toolResults[0].content);
  const s = r.sample;
  return { text: s ? `上周 ROAS 最差的 3 个活动见上表（只比了有转化的 ${s.kept} 个；另有 ${s.zeroNumerator} 个活动花了钱、没有转化，没放进比较）。` : "这次把没有转化的也算进来了，最差的 3 个都是 ROAS 为 0 的活动。" };
});

// ---- 起服务（准备沿用 trust-explain-setup：所有者、假模型、Shopify / Meta 集成、v9 公共本体、主推记录、Agent） -------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-uxdef-"));
const EMAIL = "owner@example.com";
const PASSWORD = "ux-defaults-walk-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", KUMI_FAST_ANSWER: "off" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/trust-explain-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount, WALK_REGINA: REGINA } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-3000));
const setup = JSON.parse(last);
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const [cookieName, cookieValue] = login.headers.get("set-cookie").split(";")[0].split("=");
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${cookieName}=${cookieValue}`, "x-workspace-id": setup.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const waitRuns = async (sid) => {
  for (let k = 0; k < 480; k++) {
    const s = await api("GET", `/sessions/${sid}`);
    if (!s.activeRun) return s;
    await sleep(250);
  }
  throw new Error("运行没结束：" + sid);
};

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  const s = await api("POST", "/sessions", { agentId: setup.agentId });
  await api("POST", `/sessions/${s.id}/runs`, { input: "上周 ROAS 最差的 3 个活动" });
  await sleep(500);
  await waitRuns(s.id);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const open = async (lang, w) => {
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), lang);
    await api("PATCH", "/auth/locale", { locale: lang });
    await page.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
    await page.goto(`${base}/#/c/${s.id}`);
    await page.reload().catch(async () => {
      await sleep(400);
      await page.reload();
    });
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await page.locator("[data-assumptions]").first().waitFor({ timeout: 20000 });
    await sleep(400);
  };
  const shot = async (name) => {
    const f = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: f });
    shots.push(f);
  };
  const geom = async (label) => {
    for (const b of await page.evaluate(geometry)) errors.push(`[${label}] ${b}`);
    const mine = await page.evaluate(() => {
      const bad = [];
      const col = document.querySelector("[data-transcript]").getBoundingClientRect();
      for (const el of document.querySelectorAll("[data-assumptions], [data-next-steps]")) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.left < col.left - 1 || r.right > col.right + 1)) bad.push(`${el.hasAttribute("data-next-steps") ? "下一步" : "选择块"}出了正文列`);
      }
      for (const b of document.querySelectorAll("[data-assumptions] button, [data-next-steps] button")) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
        // 命中区：按钮本身或 hit-area 的 ::before（与 trust-explain 走查同一量法）
        const before = getComputedStyle(b, "::before");
        const hw = Math.max(r.width, parseFloat(before.width) || 0);
        const hh = Math.max(r.height, parseFloat(before.height) || 0);
        if (hw < 31.5 || hh < 31.5) bad.push(`「${b.textContent.trim().slice(0, 12)}」命中区 ${Math.round(hw)}×${Math.round(hh)}`);
        if (r.right > innerWidth + 1) bad.push(`「${b.textContent.trim().slice(0, 12)}」出了窗口`);
      }
      return bad;
    });
    for (const b of mine) errors.push(`[${label}] ${b}`);
  };
  for (const [lang, w] of [["zh", 1280], ["zh", 420], ["en", 1280], ["ja", 1280]]) {
    await open(lang, w);
    const block = page.locator("[data-assumptions]");
    const text = await block.innerText();
    const want = { zh: /比哪些广告活动/, en: /Which .* to compare/, ja: /比べる/ }[lang];
    if (!want.test(text)) errors.push(`[${lang} ${w}] 选择块里没有「比哪些」：${text.slice(0, 200)}`);
    const next = await page.locator("[data-next-steps]").innerText().catch(() => "");
    const wantNext = { zh: /看 5 个没有转化价值[^的]*的广告活动/, en: /See the 5/, ja: /5 件を見る/ }[lang];
    if (!wantNext.test(next)) errors.push(`[${lang} ${w}] 回答下面没有「看 5 个没有转化的」：${next}`);
    await block.scrollIntoViewIfNeeded();
    await geom(`${lang} ${w}`);
    await shot(`${lang}-${w}`);
  }
  // 点「改」→ 选「包括没有转化价值的」→ 发出一句普通消息、再算一次
  await open("zh", 1280);
  const row = page.locator("[data-assumption]", { hasText: "比哪些广告活动" });
  await row.locator("button[aria-expanded]").click();
  await sleep(300);
  await shot("zh-1280-改");
  await page.getByRole("radio", { name: /包括没有转化价值/ }).click().catch(async () => page.getByText(/包括没有转化价值/).first().click());
  await sleep(200);
  await page.getByRole("button", { name: /按这个重算/ }).click();
  await sleep(1500);
  await waitRuns(s.id);
  const after = await api("GET", `/sessions/${s.id}`);
  const users = (after.messages ?? []).filter((m) => m.role === "user").map((m) => (typeof m.data?.content === "string" ? m.data.content : (m.data?.content ?? []).map((b) => b.text ?? "").join("")));
  if (!users.some((u) => /包括没有转化价值[^的]*的广告活动/.test(u))) errors.push("「改」没有发出「包括没有转化价值的」那句：" + users.join(" | "));
  const card2 = (after.messages ?? []).filter((m) => m.role === "toolResult" && m.data?.toolName === "show_card").at(-1);
  notes.push("改后卡片：" + ((card2?.data?.content ?? []).map((b) => b.text ?? "").join("").slice(0, 80)));
  await page.reload();
  await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
  await sleep(500);
  await page.locator("[data-card]").last().scrollIntoViewIfNeeded();
  await shot("zh-1280-改后");
  await geom("zh 1280 改后");
} catch (e) {
  errors.push("[中断] " + (e?.stack ?? e));
} finally {
  await browser?.close();
  server.kill();
  await model.close?.();
  await fake.close?.();
}
writeFileSync(join(out, "report.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(notes.join("\n"));
console.log(errors.length ? `问题 ${errors.length}：\n` + errors.join("\n") : "没有问题");
console.log("截图：" + out);
process.exit(errors.length ? 1 : 0);
