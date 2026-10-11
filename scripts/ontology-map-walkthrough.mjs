// 业务地图改版的截图自查（调研 docs/research/2026-10-11-ontology-map-viz.md）：生产构建 + 四份本体，各放在一个工作空间里：
//   scratch：走查 9 那种从零搭建的本体（7 个类型、3 条关系、21 个指标，数据都由团队维护）；
//   template：营销模板（dtc-core：8 个类型、4 种来源、跨类型指标 ROAS）；
//   medium：45 个类型的合成本体；large：100 个类型、150 条关系、300 个指标的合成本体。
// 三种视口（1280×800、1280×640、420）× 三语（zh / en / ja），每份本体截默认状态；zh 另截选中类型（侧栏）、搜索命中、
// 大图的连通块概览 → 进一块 → 两跳聚焦 → 显示全部、展开跨类型指标、小地图。
// 几何断言：页面不横向溢出；卡片之间、关系短句与卡片不重叠；从零搭建的 4 块在 1280 宽时铺成一行；侧栏不压住选中的卡片；
// 只有一种来源时不画色条、不画图例；en 里除用户内容外没有汉字；卡片文字不小于 12px。最后量大图的渲染与交互耗时。
// 用法：npm run build && node --import tsx scripts/ontology-map-walkthrough.mjs（MAP_WALK_OUT 改截图目录，默认 /tmp/kumi-map-v2）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { largeDef, mediumDef, scratchDef } from "../tests/fixtures/ontology/map-fixtures.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.MAP_WALK_OUT || "/tmp/kumi-map-v2";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const FIXTURES = [
  { key: "scratch", name: "Scratch", def: scratchDef() },
  { key: "template", name: "Template", def: JSON.parse(readFileSync("tests/fixtures/ontology/dtc-core.json", "utf8")) },
  { key: "medium", name: "Medium 45", def: mediumDef() },
  { key: "large", name: "Large 100", def: largeDef() },
];
const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "420", width: 420, height: 860 },
];

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-mapwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "map-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: "http://127.0.0.1:9/v1" } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const notes = [];
let shots = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  // 截图只看地图：别的代理在同一个工作区重新构建时会弹「Kumi 已更新」，这里把提示层藏起来，免得盖住画布
  await ctx.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: "[data-sonner-toaster]{display:none!important}" }))));
  const page = await ctx.newPage();
  let LANG = "zh";
  let current = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${current}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console ${current}] ${m.text().split("\n")[0]}`));
  const api = (method, path, body, ws) =>
    page.evaluate(
      async ({ method, path, body, ws }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": ws || localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body, ws },
    );
  const ok = async (method, path, body, ws) => {
    const r = await api(method, path, body, ws);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body;
  };
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  const step = async (name, fn) => {
    current = `${LANG} ${name}`;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败").catch(() => {});
    }
  };

  /** 几何：页面不横向溢出；卡片互不重叠；短句底框不压卡片；侧栏不压选中的卡片；卡片文字 ≥ 12px；en 里没有汉字 */
  const geom = async (label) => {
    const r = await page.evaluate((lang) => {
      const out = [];
      const vw = window.innerWidth;
      if (document.scrollingElement.scrollWidth > vw + 1) out.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
      const g = document.querySelector("[data-ontology-graph]");
      if (g) {
        const gr = g.getBoundingClientRect();
        if (gr.right > vw + 1 || gr.left < -1) out.push("地图横向出界");
        const cards = [...g.querySelectorAll("[data-ontology-node] > rect:first-of-type")].map((x) => ({ id: x.parentElement.getAttribute("data-ontology-node"), r: x.getBoundingClientRect() }));
        const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
        for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) if (hit(cards[i].r, cards[j].r)) out.push(`卡片重叠 ${cards[i].id} / ${cards[j].id}`);
        for (const l of g.querySelectorAll("[data-ontology-edge] rect")) {
          const lr = l.getBoundingClientRect();
          for (const c of cards) if (hit(lr, c.r)) out.push(`关系短句压住卡片 ${l.parentElement.getAttribute("data-ontology-edge")} / ${c.id}`);
        }
        const side = document.querySelector("[data-ontology-map-sidebar]");
        if (side) {
          const sel = g.querySelector("[data-ontology-node-selected] > rect");
          if (sel && hit(sel.getBoundingClientRect(), side.getBoundingClientRect())) out.push("侧栏压住了选中的卡片");
          const sr = side.getBoundingClientRect();
          if (sr.right > gr.right + 1 || sr.bottom > gr.bottom + 1) out.push("侧栏出了画布");
        }
        for (const t of g.querySelectorAll("[data-ontology-node] text")) {
          const fs = parseFloat(getComputedStyle(t).fontSize);
          if (fs < 12) out.push(`卡片文字小于 12px：${fs}px「${t.textContent.slice(0, 10)}」`);
        }
      }
      if (lang === "en") {
        // 用户自己的内容：所有者的名字（头像里的「所」）
        const strip = (s) => s.split("所有者").join("").split("所").join("");
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest("[data-user-content], script, style, [data-sonner-toaster]") || !el.getClientRects().length) continue;
          if (/[一-鿿]/.test(strip(n.textContent))) out.push(`英文里有汉字：${n.textContent.trim().slice(0, 30)}`);
        }
        for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]"))
          for (const a of ["placeholder", "aria-label", "title"]) {
            const v = el.getAttribute(a);
            if (v && /[一-鿿]/.test(strip(v)) && !el.closest("[data-user-content]") && el.getClientRects().length) out.push(`英文里有汉字 ${a}=${v.slice(0, 30)}`);
          }
      }
      return [...new Set(out)].slice(0, 8);
    }, LANG);
    for (const x of r) errors.push(`[${LANG} ${label}] ${x}`);
  };
  const toMap = async () => {
    // 窄屏默认是表：切到业务地图
    const radio = page.getByRole("radio").first();
    if ((await radio.getAttribute("aria-checked").catch(() => "true")) !== "true") await radio.click();
    await page.waitForTimeout(250);
  };
  const viewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(350);
      if (v.width < 768) await toMap();
      if (prepare) await prepare(v);
      await geom(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(200);
  };
  const scrollToMap = () => page.evaluate(() => document.querySelector("[data-ontology-graph], [data-ontology-map-overview]")?.scrollIntoView({ block: "center" }));

  // ---- 登录、四个工作空间各导入一份本体（草稿就够：关系页签画的是草稿）
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  const ws = {};
  for (const f of FIXTURES) {
    const w = await ok("POST", "/workspaces", { name: f.name });
    ws[f.key] = w.id ?? w.workspace?.id;
    await ok("POST", "/ontology/core/import", { definition: f.def }, ws[f.key]);
  }
  const open = async (key) => {
    await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), ws[key]);
    await page.goto(base + "/#/ontology/core?tab=links");
    await page.reload();
    await page.locator("[data-ontology-graph], [data-ontology-map-overview], [data-ontology-link]").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
  };

  for (const lang of ["zh", "en", "ja"]) {
    LANG = lang;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    for (const f of FIXTURES) {
      await step(`${f.key} 默认`, async () => {
        await open(f.key);
        await viewports(`${f.key}-默认`, async () => scrollToMap());
      });
    }
  }
  LANG = "zh";
  await page.evaluate(async () => {
    await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: "zh" }) });
    localStorage.setItem("kumi-locale", "zh");
  });

  // ---- 从零搭建：不是竖条；单一来源不上色、不画图例；选中合作 → 侧栏；搜索指标
  await step("scratch 断言与交互", async () => {
    await open("scratch");
    const r = await page.evaluate(() => {
      const top = (id) => document.querySelector(`[data-ontology-node="${id}"] > rect`)?.getBoundingClientRect();
      const g = document.querySelector("[data-ontology-graph]").getBoundingClientRect();
      const ids = ["kol", "collab", "lead", "opportunity", "store", "store_event", "community"];
      return {
        tops: ["kol", "lead", "store"].map((id) => Math.round(top(id)?.top ?? -1)),
        inside: ids.every((id) => {
          const b = top(id);
          return b && b.left >= g.left - 1 && b.right <= g.right + 1 && b.top >= g.top - 1 && b.bottom <= g.bottom + 1;
        }),
        bars: document.querySelectorAll("[data-ontology-node-bar]").length,
        legend: document.querySelectorAll("[data-ontology-map-sources]").length,
        note: document.querySelector("[data-ontology-map-source-note]")?.textContent ?? "",
        metrics: document.querySelector('[data-ontology-node="collab"]')?.getAttribute("data-ontology-node-metrics"),
        capsules: document.querySelectorAll('[data-ontology-node-kind="metric"]').length,
        orphans: !!document.querySelector('[data-ontology-map-orphans] [data-ontology-map-ask]'),
        h: Math.round(g.height),
      };
    });
    if (new Set(r.tops).size !== 1) errors.push(`[scratch] 达人、线索、门店应在同一行：${r.tops}`);
    if (!r.inside) errors.push("[scratch] 1280×800 打开时 7 个类型应全部看得见");
    if (r.bars || r.legend) errors.push("[scratch] 只有一种来源时不该画色条或图例");
    if (!/数据都由团队维护/.test(r.note)) errors.push(`[scratch] 单一来源的说明不对：${r.note}`);
    if (r.metrics !== "5") errors.push(`[scratch] 合作卡片应写 5 个指标：${r.metrics}`);
    if (r.capsules) errors.push(`[scratch] 不该有指标胶囊：${r.capsules}`);
    if (!r.orphans) errors.push("[scratch] 「还没有关系」区里没有「+ 让助手补关系」");
    notes.push(`从零搭建：画布高 ${r.h}px，三块顶边 ${r.tops.join("/")}`);
    await page.locator('[data-ontology-node="collab"]').click();
    await page.locator('[data-ontology-map-sidebar="collab"]').waitFor();
    const side = await page.locator("[data-ontology-map-sidebar]").innerText();
    if (!/合作费用合计/.test(side) || !/每个合作属于一个达人/.test(side)) errors.push(`[scratch] 侧栏没写指标或关系句子：${side.slice(0, 120)}`);
    await geom("scratch 选中合作");
    await shot("scratch-选中合作-侧栏-1280x800");
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.waitForTimeout(300);
    await geom("scratch 选中合作 1280x640");
    await shot("scratch-选中合作-侧栏-1280x640");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("[data-ontology-map-sidebar] [aria-label='关闭']").click();
    // 搜索指标「活动成本」→ 选中门店活动，侧栏滚到它
    await page.locator("[data-ontology-map-search] input").fill("活动成本");
    await page.locator("[data-ontology-map-search-hit]").first().waitFor();
    await shot("scratch-搜索-1280x800");
    await page.keyboard.press("Enter");
    await page.locator('[data-ontology-map-sidebar="store_event"]').waitFor();
    await page.waitForTimeout(300);
    if (!(await page.locator('[data-ontology-map-sidebar-metric].bg-accent-soft').count())) errors.push("[scratch] 搜索命中的指标在侧栏里没高亮");
    await geom("scratch 搜索命中");
    await shot("scratch-搜索命中-1280x800");
    // 「+ 让助手补关系」：打开构建助手，输入框预填
    await page.keyboard.press("Escape");
    await page.locator("[data-ontology-map-ask]").click();
    await page.waitForURL(/#\/(?!ontology)/, { timeout: 10000 });
    await page.waitForTimeout(800);
    const draft = await page.evaluate(() => document.querySelector("textarea")?.value ?? "");
    if (!/社群还没有关系/.test(draft)) errors.push(`[scratch] 「让助手补关系」没预填：${draft.slice(0, 80)}`);
    await shot("scratch-让助手补关系-预填");
  });

  // ---- 营销模板：四种来源有色条与图例、ROAS 胶囊在订单与每日花费下面、关系线从「一」指向「多」
  await step("template 断言", async () => {
    await open("template");
    const r = await page.evaluate(() => {
      const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
      return {
        bars: document.querySelectorAll("[data-ontology-node-bar]").length,
        sources: [...document.querySelectorAll("[data-ontology-map-source]")].map((x) => x.getAttribute("data-ontology-map-source")),
        roas: box('[data-ontology-node="metric:roas"] > rect'),
        order: box('[data-ontology-node="order"] > rect'),
        spend: box('[data-ontology-node="ad_spend_daily"] > rect'),
        campaign: box('[data-ontology-node="campaign"] > rect'),
        uses: document.querySelectorAll("[data-ontology-map-uses]").length,
        edge: document.querySelector('[data-ontology-edge="spend_campaign"] tspan')?.textContent ?? "",
        orphans: [...document.querySelectorAll('[data-ontology-node]')].filter((n) => n.closest("svg") && ["ad_account", "shop", "session_daily"].includes(n.getAttribute("data-ontology-node"))).length,
      };
    });
    if (r.bars !== 8) errors.push(`[template] 8 张卡片都该有来源色条：${r.bars}`);
    if (r.sources.join(",") !== "ads,store,analytics" && r.sources.join(",") !== "team,ads,store,analytics") errors.push(`[template] 图例不对：${r.sources}`);
    if (!(r.roas && r.order && r.spend && r.roas.top > r.order.bottom && r.roas.top > r.spend.bottom)) errors.push("[template] ROAS 胶囊应在订单与每日广告花费下面");
    if (r.uses !== 2) errors.push(`[template] ROAS 的两条细虚线默认就画：${r.uses}`);
    if (!(r.campaign && r.spend && r.campaign.bottom < r.spend.top)) errors.push("[template] 广告活动（一）应在每日广告花费（多）上面");
    if (r.edge !== "有多个") errors.push(`[template] 多对一的线上短句应顺着箭头读「有多个」：${r.edge}`);
    await page.locator('[data-ontology-node="metric:roas"]').click();
    await page.locator('[data-ontology-map-sidebar="metric:roas"]').waitFor();
    await geom("template 选中 ROAS");
    await shot("template-选中ROAS-1280x800");
    await page.locator('[data-ontology-node="ad_spend_daily"]').click();
    await page.locator('[data-ontology-map-sidebar="ad_spend_daily"]').waitFor();
    await page.locator('[data-ontology-map-sidebar-metric="platform_roas"]').hover();
    await page.waitForTimeout(150);
    await shot("template-侧栏指向指标-1280x800");
    await page.locator("[data-ontology-map-sidebar-details]").click();
    await page.locator('[data-ontology-type-drawer="ad_spend_daily"]').waitFor({ timeout: 5000 });
    await shot("template-查看详情-抽屉");
    await page.keyboard.press("Escape");
  });

  // ---- 中型 / 大型：连通块概览 → 进一块 → 两跳聚焦 → 显示全部；跨类型指标芯片；小地图；搜索跳块
  for (const key of ["medium", "large"]) {
    await step(`${key} 大图`, async () => {
      await open(key);
      const cards = await page.locator("[data-ontology-map-overview-block]").count();
      if (!cards) throw new Error("没有连通块概览");
      notes.push(`${key}：概览 ${cards} 块`);
      for (const v of VIEWPORTS.slice(0, 2)) {
        await page.setViewportSize({ width: v.width, height: v.height });
        await page.waitForTimeout(300);
        await scrollToMap();
        await geom(`${key} 概览 ${v.name}`);
        await shot(`${key}-概览-${v.name}`);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator("[data-ontology-map-overview-block]").first().click();
      await page.locator("[data-ontology-graph]").waitFor();
      await page.waitForTimeout(300);
      await scrollToMap();
      await geom(`${key} 第一块`);
      await shot(`${key}-第一块-1280x800`);
      const mini = await page.locator("[data-ontology-map-minimap]").count();
      notes.push(`${key}：第一块 ${await page.locator("[data-ontology-graph] [data-ontology-node]").count()} 个节点，小地图 ${mini ? "有" : "没有"}`);
      // 两跳聚焦：选中块名那个类型
      const first = page.locator('[data-ontology-graph] [data-ontology-node-kind="type"]').first();
      const all = await page.locator("[data-ontology-graph] [data-ontology-node]").count();
      await first.click();
      await page.waitForTimeout(250);
      const near = await page.locator("[data-ontology-graph] [data-ontology-node]").count();
      if (!(near <= all)) errors.push(`[${key}] 聚焦后节点没变少：${near}/${all}`);
      if (!(await page.locator("[data-ontology-map-showall]").count())) errors.push(`[${key}] 聚焦时没有「显示全部」`);
      await geom(`${key} 聚焦`);
      await shot(`${key}-两跳聚焦-1280x800`);
      await page.locator("[data-ontology-map-showall]").click();
      await page.waitForTimeout(200);
      await shot(`${key}-显示全部-1280x800`);
      // 搜索跳到别的块
      await page.locator("[data-ontology-map-search] input").fill(key === "large" ? "评价" : "退货");
      await page.locator("[data-ontology-map-search-hit]").first().waitFor({ timeout: 3000 }).catch(() => {});
      if (await page.locator("[data-ontology-map-search-hit]").count()) {
        await page.keyboard.press("Enter");
        await page.waitForTimeout(400);
        await geom(`${key} 搜索跳块`);
        await shot(`${key}-搜索跳块-1280x800`);
      }
      if (await page.locator("[data-ontology-map-cross-chip]").count()) {
        await page.locator("[data-ontology-map-breadcrumb-all]").click().catch(() => {});
        await page.locator("[data-ontology-map-cross-chip]").click();
        await page.waitForTimeout(300);
        await shot(`${key}-展开跨类型指标-概览`);
      }
    });
  }

  // ---- 性能：大型本体
  await step("large 性能", async () => {
    await open("large");
    const t0 = Date.now();
    await page.goto(base + "/#/ontology/core");
    await page.locator('[data-ontology-tab="links"]').waitFor();
    await page.evaluate(() => (window.__t0 = performance.now()));
    await page.locator('[data-ontology-tab="links"]').click();
    await page.locator("[data-ontology-map-overview]").waitFor();
    const nav = await page.evaluate(() => performance.now() - window.__t0);
    const timing = await page.evaluate(async () => {
      const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const measure = async (fn, until) => {
        const t = performance.now();
        fn();
        for (let i = 0; i < 200 && !until(); i++) await raf();
        await raf();
        return Math.round(performance.now() - t);
      };
      const out = {};
      out.enterBlock = await measure(
        () => document.querySelector("[data-ontology-map-overview-block]").click(),
        () => document.querySelector("[data-ontology-graph] [data-ontology-node]"),
      );
      out.nodes = document.querySelectorAll("[data-ontology-graph] [data-ontology-node]").length;
      const node = document.querySelector('[data-ontology-graph] [data-ontology-node-kind="type"]');
      out.select = await measure(
        () => node.dispatchEvent(new MouseEvent("click", { bubbles: true })),
        () => document.querySelector("[data-ontology-map-sidebar]"),
      );
      const ids = [...document.querySelectorAll("[data-ontology-graph] [data-ontology-node]")].slice(0, 20);
      const t = performance.now();
      for (const el of ids) {
        el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
        el.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false, pointerType: "mouse" }));
        await raf();
      }
      out.hover20 = Math.round((performance.now() - t) / 20);
      out.showAll = await measure(
        () => document.querySelector("[data-ontology-map-showall]")?.click(),
        () => document.querySelector("[data-ontology-map-showall][aria-pressed='true']"),
      );
      return out;
    });
    notes.push(`性能（100 个类型 / 300 个指标 / 150 条关系）：打开关系页签到概览 ${Math.round(nav)}ms；进最大的一块 ${timing.enterBlock}ms（${timing.nodes} 个节点）；点选类型到侧栏 ${timing.select}ms；指向一张卡片平均 ${timing.hover20}ms/帧；显示全部 ${timing.showAll}ms；整页 ${Date.now() - t0}ms`);
    // 展开全部跨类型指标后进最大的一块
    await page.locator("[data-ontology-map-breadcrumb-all]").click();
    const cross = await page.evaluate(async () => {
      const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const t = performance.now();
      document.querySelector("[data-ontology-map-cross-chip]").click();
      await raf();
      document.querySelector("[data-ontology-map-overview-block]").click();
      for (let i = 0; i < 200 && !document.querySelector("[data-ontology-graph] [data-ontology-node]"); i++) await raf();
      await raf();
      return { ms: Math.round(performance.now() - t), nodes: document.querySelectorAll("[data-ontology-graph] [data-ontology-node]").length };
    });
    notes.push(`展开跨类型指标后进最大的一块：${cross.ms}ms（${cross.nodes} 个节点）`);
    await shot("large-展开跨类型指标-第一块-1280x800");
  });
} finally {
  await browser?.close();
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(`截图 ${shots} 张：${out}`);
for (const n of notes) console.log("  · " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  - " + e);
  process.exit(1);
}
console.log("全部通过");
process.exit(0);
