// 10/16 内部演示前走查发现的几处界面问题（生产构建 + 按 Kumi 工具回话的假模型，Playwright 截图并量 420 / 1280 两种宽度）：
//   D1 同一个会话里先「接入 Shopify」再「搭建本体」，记到第 3/5 步；本体变更确认卡里数据包设置写业务名、改口径的放进「口径」组并写「影响」；
//   D2 样本卡（表格卡片）「状态」列的「在售」不折行；回答里的 Markdown 表格长商品名换行、表格不出正文列（放不下时横向滚动）；
//   D3 「发布吧」→ 确认发布：发起的窗口页头「本体已发布 · 5/5」；另一个开着同一会话的窗口（没发消息、收不到运行事件）
//      在侧栏刷新后页头也跟着变，不再停在「第 3/5 步」；侧栏标签「已发布」。
// 用法：npm run build && node --import tsx scripts/demo-polish-walkthrough.mjs（环境变量：CHROME_PATH、DEMO_POLISH_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";

const { baseDef } = await import("../tests/helpers/ontology-changes.ts");
const { mergeFragment } = await import("../shared/ontology/merge.ts");
const { emptyDef } = await import("../shared/ontology/types.ts");

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.DEMO_POLISH_OUT || join("/tmp/kumi-demo-polish", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const bare = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !["id", "group"].includes(k)));
const LONG = [
  "VIVAIA Regina Pro 尖头平底鞋（经典黑 · 防水再生材料 · 软底舒适 · 日本限定配色）",
  "VIVAIA Margot 2.0 方头玛丽珍鞋（燕麦色 · 可机洗针织鞋面 · 加宽楦头）",
  "VIVAIA Aria 5° 尖头单鞋（樱花粉 · 轻量防滑大底 · 通勤百搭款）",
];
const MD_TABLE =
  "库存最紧的三款：\n\n| 排名 | 商品 | 状态 | 可售数量 | 价格 | 近 7 天销量 |\n|---|---|---|---|---|---|\n" +
  LONG.map((n, i) => `| ${i + 1} | ${n} | ${i === 2 ? "草稿" : "在售"} | ${[4, 2, 0][i]} | ¥${[139, 129, 119][i]} | ${[86, 64, 0][i]} |`).join("\n") +
  "\n\n要不要先把第一款的广告预算调低？";
const SAMPLE_CARD = {
  type: "table",
  title: "Shopify 商品样本（3 条）",
  data: {
    columns: [
      { key: "title", label: "商品", type: "text" },
      { key: "handle", label: "商品链接名", type: "text" },
      { key: "product_type", label: "商品类型", type: "text" },
      { key: "status", label: "状态", type: "text" },
      { key: "price", label: "价格", type: "currency", unit: "CNY" },
      { key: "qty", label: "可售数量", type: "number" },
    ],
    rows: LONG.map((n, i) => ({
      title: n,
      handle: ["regina-pro-pointed-toe-flats-classic-black", "margot-2-square-toe-mary-janes-oat", "aria-5-pointed-toe-flats-sakura-pink"][i],
      product_type: "女鞋 / 平底鞋",
      status: i === 2 ? "草稿" : "在售",
      price: [139, 129, 119][i],
      qty: [128, 4, 0][i],
    })),
  },
};

// ---- 假模型：按最后一条用户消息与这一轮里调过的工具决定下一步 ----
let n = 0;
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user" && /先接入 Shopify|开始搭本体|看看样本|发布吧/.test(textOf(m))) ?? [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const called = after.flatMap((m) => m.tool_calls ?? []);
  const has = (name) => called.some((c) => c.function?.name === name);
  const call = (name, args, text) => ({ calls: [{ id: `c_${name}_${++n}`, name, args }], ...(text ? { text } : {}) });
  const say = (text) => ({ text });
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return say(/Shopify/.test(user) ? "接入 Shopify" : "会话");
  if (/先接入 Shopify/.test(user)) return has("start_build") ? say("好，先把 Shopify 接进来。") : call("start_build", { kind: "integration" });
  if (/开始搭本体/.test(user)) {
    if (!has("start_build")) return call("start_build", { kind: "ontology" });
    if (!has("update_build_progress")) return call("update_build_progress", { step: 4 });
    if (!has("save_ontology")) {
      const changes = [
        ...mergeFragment(emptyDef(), baseDef()).map(bare),
        { op: "update", kind: "setting", name: "values.meta_conversion_action", value: "omni_purchase" },
        { op: "update", kind: "setting", name: "values.shopify_low_stock_threshold", value: "3" },
      ];
      return call("save_ontology", { summary: "营销活动与预算，以及 Meta 购买口径、低库存阈值", changes });
    }
    return say("写进草稿了。");
  }
  if (/看看样本/.test(user)) return has("show_card") ? say(MD_TABLE) : call("show_card", SAMPLE_CARD);
  if (/发布吧/.test(user)) return has("publish_ontology") ? say("发布好了，现在就可以问。") : call("publish_ontology", {});
  return say("好");
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.text) chunk({ content: step.text });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- 生产构建，随机端口、临时数据目录 ----
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-demo-polish-"));
const EMAIL = "owner@example.com";
const PASSWORD = "demo-polish-pass-1";
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const notes = [];
let browser;
let shots = 0;
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  const setupRes = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: EMAIL, password: PASSWORD }) });
  if (!setupRes.ok) throw new Error("建所有者失败：" + (await setupRes.text()));
  const cookie = setupRes.headers.get("set-cookie").split(";")[0];
  const boot0 = await (await fetch(base + "/api/bootstrap", { headers: { cookie, origin: base } })).json();
  const nodeApi = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": boot0.workspace.id }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const provider = await nodeApi("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-demo-polish" }, secret: "sk-walk" });
  await nodeApi("PUT", "/settings/assistant", { providerId: provider.id }).catch((e) => notes.push("设置 Kumi 模型：" + e.message));

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const shot = async (p, name) => p.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}.png`) });
  const badge = async (p) => (await p.locator("[data-build-badge]").first().innerText({ timeout: 5000 }).catch(() => "")).trim();
  const waitBadge = async (p, re, ms = 30000) => {
    for (let i = 0; i < ms / 200; i++) {
      const t = await badge(p);
      if (re.test(t)) return t;
      await p.waitForTimeout(200);
    }
    return badge(p);
  };
  const send = async (p, text) => {
    const box = p.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    await box.fill(text);
    await p.keyboard.press("Enter");
  };
  const idle = async (p) => {
    await p.waitForTimeout(400);
    for (let i = 0; i < 150; i++) {
      if (!(await p.locator('[data-run-status="running"], [aria-label="停止"]').count())) return;
      await p.waitForTimeout(200);
    }
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message).split("\n")[0]}`);
      await shot(page, `${name.split(" ")[0]}-失败`).catch(() => {});
    }
  };
  /** 两种宽度：正文几何（共用检查）+ 本段自己的量法，各截一张 */
  const widths = async (p, name, measure, prepare) => {
    for (const v of [{ name: "1280", width: 1280, height: 800 }, { name: "420", width: 420, height: 860 }]) {
      await p.setViewportSize({ width: v.width, height: v.height });
      await p.waitForTimeout(400);
      if (prepare) await prepare();
      for (const b of await p.evaluate(geometry)) errors.push(`[会话几何 ${name} ${v.name}] ${b}`);
      if (measure) for (const b of await measure(v)) errors.push(`[${name} ${v.name}] ${b}`);
      await shot(p, `${name}-${v.name}`);
    }
    await p.setViewportSize({ width: 1280, height: 800 });
  };

  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  let sid = "";

  await step("D1 先接入 Shopify，再搭本体到第 3/5 步；变更确认卡的数据包设置", async () => {
    await page.goto(base + "/#/");
    await send(page, "先接入 Shopify");
    await page.waitForURL(/#\/c\//, { timeout: 30000 });
    sid = page.url().split("#/c/")[1].split(/[/?]/)[0];
    await page.getByText("好，先把 Shopify 接进来。").first().waitFor({ timeout: 30000 });
    await idle(page);
    await send(page, "开始搭本体");
    const a = page.locator("[data-approval]").filter({ has: page.locator("[data-ontology-changes]") }).last();
    await a.waitFor({ timeout: 60000 });
    const t = await waitBadge(page, /第 3\/5 步/);
    if (!/第 3\/5 步/.test(t)) errors.push(`[D1] 页头应是第 3/5 步：${t}`);
    // 数据包设置：业务名，改口径的进「口径」组，写「影响」；技术名不在可见文字里（收在技术细节）
    const conv = a.locator('[data-change-item]').filter({ hasText: "Meta 购买转化的统计口径" }).first();
    await conv.waitFor({ timeout: 10000 });
    const group = await conv.evaluate((el) => el.closest("[data-change-group]")?.getAttribute("data-change-group"));
    if (group !== "metric") errors.push(`[D1] 「Meta 购买转化的统计口径」应在「口径」组：${group}`);
    const ct = (await conv.innerText()).replace(/\s+/g, " ");
    notes.push(`口径设置一条：${ct}`);
    if (/meta_conversion_action|omni_purchase/.test(ct)) errors.push(`[D1] 确认卡露出技术名：${ct}`);
    if (!/影响/.test(ct) || !/数字不变/.test(ct)) errors.push(`[D1] 写的就是默认值，应写「影响 … 数字不变」：${ct}`);
    const low = (await a.locator('[data-change-item]').filter({ hasText: "低库存阈值" }).first().innerText()).replace(/\s+/g, " ");
    notes.push(`低库存阈值一条：${low}`);
    if (!/低库存款数/.test(low)) errors.push(`[D1] 低库存阈值应写影响：${low}`);
    await widths(page, "D1-本体变更确认卡-数据包设置", null, async () => conv.scrollIntoViewIfNeeded());
    await a.locator("[data-approval-allow]").click();
    await page.getByText("写进草稿了。").first().waitFor({ timeout: 30000 });
    await idle(page);
  });

  await step("D2 样本卡「状态」列不折行；回答里的 Markdown 表格长商品名换行、不出正文列", async () => {
    await send(page, "看看样本");
    await page.locator('[data-card="table"]').last().waitFor({ timeout: 30000 });
    await page.getByText("库存最紧的三款").first().waitFor({ timeout: 30000 });
    await idle(page);
    const card = page.locator('[data-card="table"]').last();
    await widths(
      page,
      "D2-样本卡",
      async () =>
        card.evaluate((el) => {
          const bad = [];
          for (const td of el.querySelectorAll("td")) {
            const text = (td.textContent || "").trim();
            if (!/^(在售|草稿)$/.test(text)) continue;
            const r = document.createRange();
            r.selectNodeContents(td);
            const lines = new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
            if (lines > 1) bad.push(`「${text}」折成 ${lines} 行（格子宽 ${Math.round(td.getBoundingClientRect().width)}px）`);
            if (td.scrollWidth > td.clientWidth + 1) bad.push(`「${text}」超出格子 ${td.scrollWidth}>${td.clientWidth}`);
          }
          const box = el.getBoundingClientRect();
          const table = el.querySelector("table");
          if (table && table.getBoundingClientRect().right > box.right + 1) bad.push(`表格出了卡片 ${Math.round(table.getBoundingClientRect().right)}>${Math.round(box.right)}`);
          return bad;
        }),
      async () => card.scrollIntoViewIfNeeded(),
    );
    const md = page.locator(".prose-chat table").last();
    await widths(
      page,
      "D2-回答里的表格",
      async (v) =>
        md.evaluate((table, wide) => {
          const bad = [];
          const prose = table.closest(".prose-chat").getBoundingClientRect();
          const tb = table.getBoundingClientRect();
          if (tb.right > prose.right + 1) bad.push(`表格右边出了正文 ${Math.round(tb.right)}>${Math.round(prose.right)}`);
          if (getComputedStyle(table).overflowX !== "auto") bad.push(`表格放不下时不能横向滚动（overflow-x ${getComputedStyle(table).overflowX}）`);
          for (const td of table.querySelectorAll("td[data-long]")) if (getComputedStyle(td).whiteSpace !== "normal") bad.push(`长商品名不换行：${td.textContent.slice(0, 12)}`);
          if (!table.querySelector("td[data-long]")) bad.push("长商品名没有标成可换行");
          if (wide && table.scrollWidth > table.clientWidth + 1) bad.push(`1280 宽时表格还要横向滚动 ${table.scrollWidth}>${table.clientWidth}`);
          return bad;
        }, v.width >= 1280),
      async () => md.scrollIntoViewIfNeeded(),
    );
    notes.push(`回答表格 420 宽：${await page.evaluate(() => { const t = [...document.querySelectorAll(".prose-chat table")].at(-1); return `${t.scrollWidth}/${t.clientWidth}`; })}`);
  });

  await step("D3 发布吧 → 确认发布：两个窗口的页头都退出搭建，侧栏「已发布」", async () => {
    // 另一个窗口开着同一个会话（420 宽，不发消息，收不到这次运行的事件）
    const other = await ctx.newPage();
    await other.setViewportSize({ width: 420, height: 860 });
    await other.goto(`${base}/#/c/${sid}`);
    const t0 = await waitBadge(other, /第 3\/5 步/);
    if (!/第 3\/5 步/.test(t0)) errors.push(`[D3] 另一个窗口一开始应是第 3/5 步：${t0}`);
    await page.bringToFront();
    await send(page, "发布吧");
    const a = page.locator("[data-approval]").filter({ has: page.locator("[data-ontology-publish-preview]") }).last();
    await a.waitFor({ timeout: 60000 });
    await a.locator("[data-approval-allow]").click();
    await page.getByText("发布好了，现在就可以问。").first().waitFor({ timeout: 60000 });
    await idle(page);
    const t1 = await waitBadge(page, /本体已发布/);
    if (t1 !== "本体已发布 · 5/5") errors.push(`[D3] 发起的窗口页头应是「本体已发布 · 5/5」：${t1}`);
    if (await page.locator("[data-build-end]").count()) errors.push("[D3] 发布后还有「结束搭建」");
    // 另一个窗口：回到它（聚焦时侧栏刷新），页头跟着侧栏变
    await other.bringToFront();
    await other.evaluate(() => window.dispatchEvent(new Event("focus")));
    const t2 = await waitBadge(other, /本体已发布/, 15000);
    if (t2 !== "本体已发布 · 5/5") errors.push(`[D3] 另一个窗口的页头停在「${t2}」，应是「本体已发布 · 5/5」`);
    await other.getByText("已发布，现在就可以问").first().waitFor({ timeout: 15000 }).catch(() => errors.push("[D3] 另一个窗口没有接上「已发布，现在就可以问」卡"));
    for (const [p, w] of [[page, 1280], [other, 420]]) {
      const tag = (await p.locator("[data-session-build]").first().innerText({ timeout: 5000 }).catch(() => "")).trim();
      notes.push(`${w} 宽侧栏标签：${tag || "（侧栏收起）"}`);
      if (w === 1280 && tag !== "已发布") errors.push(`[D3] 侧栏标签应是「已发布」：${tag}`);
      await shot(p, `D3-发布后-${w}`);
    }
    for (const b of await other.evaluate(geometry)) errors.push(`[会话几何 D3 另一个窗口 420] ${b}`);
    await other.close();
  });
} catch (e) {
  errors.push(`[脚本] ${e.message}`);
} finally {
  await browser?.close();
  server.kill();
  model.close();
}
console.log(`截图：${out}（${shots} 张）`);
for (const x of notes) console.log("  · " + x);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const x of errors) console.log("  - " + x);
  process.exitCode = 1;
} else console.log("全部通过");
