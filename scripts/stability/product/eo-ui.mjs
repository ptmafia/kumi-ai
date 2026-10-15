// 产品稳定性审查 · 本体地图界面（组 evals-ontology）：45 类型 vs 4 类型场景，1280×800 与 420×860，
// 首屏可交互时间、滚动掉帧、横向溢出 / 截断、节点重叠。截图在 /tmp/stab-product/eo-shots。
// 用法：cd /tmp/kumi-stabp/scripts/stability/product && node --import tsx eo-ui.mjs
import { makeCopy, Server, roles, runCase, log, sleep, expect, seed, ownerPw, WS, record, PROOT } from "./plib.mjs";
import { scaleDef, smallDef } from "./eo-defs.mjs";
import { chromium } from "playwright-core";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const FILE = `${PROOT}/runs-evals-ontology.jsonl`;
const M = "ontology-ui";
const SHOTS = `${PROOT}/eo-shots`;
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const dir = makeCopy("eo-ui");
const srv = new Server(dir);
log("起服务", await srv.start(), srv.base, "pid", srv.pid);
const { owner: O } = await roles(srv.base);
const ids = {};
for (const [key, slug, def] of [["scale", "scale45", scaleDef("scale45", { native: true })], ["small", "small4", smallDef("small4")]]) {
  const sc = await O.ok("/ontology/scenarios", "POST", { name: key === "scale" ? "45 类型规模场景" : "4 类型小场景", slug, description: "稳定性审查造的场景本体。" });
  const imp = await O.ok(`/ontology/${sc.id}/import`, "POST", { definition: def, expectedDraftHash: sc.data.draftHash });
  await O.ok(`/ontology/${sc.id}/publish`, "POST", { expectedDraftHash: imp.data.draftHash });
  ids[key] = sc.id;
}
log("场景", JSON.stringify(ids));

const S = seed();
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
await page.goto(srv.base);
await page.locator('input[type="email"]').fill(S.users.owner.email);
await page.locator('input[type="password"]').fill(ownerPw());
await page.locator('button[type="submit"]').click();
await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), WS);

/** 几何：横向溢出、卡片重叠、短句压卡片、侧栏压选中卡片、卡片文字 < 12px、被截断的文字（省略号且没有 title） */
const geom = () =>
  page.evaluate(() => {
    const out = [];
    const vw = window.innerWidth;
    if (document.scrollingElement.scrollWidth > vw + 1) out.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
    const g = document.querySelector("[data-ontology-graph]");
    let nodes = 0;
    if (g) {
      const cards = [...g.querySelectorAll("[data-ontology-node] > rect:first-of-type")].map((x) => ({ id: x.parentElement.getAttribute("data-ontology-node"), r: x.getBoundingClientRect() }));
      nodes = cards.length;
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) if (hit(cards[i].r, cards[j].r)) out.push(`卡片重叠 ${cards[i].id}/${cards[j].id}`);
      for (const l of g.querySelectorAll("[data-ontology-edge] rect")) for (const c of cards) if (hit(l.getBoundingClientRect(), c.r)) out.push(`关系短句压住卡片 ${c.id}`);
      const side = document.querySelector("[data-ontology-map-sidebar]");
      const sel = g.querySelector("[data-ontology-node-selected] > rect");
      if (side && sel && hit(sel.getBoundingClientRect(), side.getBoundingClientRect())) out.push("侧栏压住选中的卡片");
      for (const t of g.querySelectorAll("[data-ontology-node] text")) { const fs = parseFloat(getComputedStyle(t).fontSize) * (g.getBoundingClientRect().width / (g.viewBox?.baseVal?.width || g.getBoundingClientRect().width)); if (fs < 11.5) { out.push(`卡片文字实际只有 ${fs.toFixed(1)}px「${t.textContent.slice(0, 8)}」`); break; } }
    }
    // 截断：可见元素有 text-overflow:ellipsis 且确实被截、没有 title / aria-label 可看全
    let cut = 0; const cutSamples = [];
    for (const el of document.querySelectorAll("main *")) {
      const cs = getComputedStyle(el);
      if (cs.textOverflow !== "ellipsis" || !el.getClientRects().length) continue;
      if (el.scrollWidth > el.clientWidth + 1 && !el.closest("[title]") && !el.getAttribute("aria-label")) { cut++; if (cutSamples.length < 4) cutSamples.push(el.textContent.trim().slice(0, 20)); }
    }
    if (cut) out.push(`${cut} 处文字被截断且没有提示可看全：${cutSamples.join(" / ")}`);
    // 内容出视口右边
    let offRight = 0;
    for (const el of document.querySelectorAll("main button, main a, main h1, main h2, main [role=tab]")) { const r = el.getBoundingClientRect(); if (r.width && r.right > vw + 1 && !el.closest("[data-ontology-graph], [style*='overflow']")) offRight++; }
    if (offRight) out.push(`${offRight} 个按钮 / 标题超出视口右边`);
    return { issues: [...new Set(out)].slice(0, 10), nodes, overview: !!document.querySelector("[data-ontology-map-overview]"), blocks: document.querySelectorAll("[data-ontology-map-overview-block]").length };
  });

/** 滚动掉帧：rAF 记录帧间隔，滚动 12 次（每次 400px，页面主体与画布各一半） */
async function scrollJank() {
  await page.evaluate(() => { window.__f = []; let last = performance.now(); const loop = (t) => { window.__f.push(t - last); last = t; if (window.__f.length < 2000 && !window.__stop) requestAnimationFrame(loop); }; window.__stop = false; requestAnimationFrame(loop); });
  const vp = page.viewportSize();
  for (let k = 0; k < 12; k++) { await page.mouse.move(vp.width / 2, vp.height * (k < 6 ? 0.3 : 0.7)); await page.mouse.wheel(0, k % 2 ? -400 : 400); await sleep(120); }
  const f = await page.evaluate(() => { window.__stop = true; return window.__f.slice(2); });
  const long = f.filter((x) => x > 50).length;
  const max = Math.max(...f);
  return { frames: f.length, long, max: Math.round(max), p95: Math.round([...f].sort((a, b) => a - b)[Math.floor(f.length * 0.95)] ?? 0) };
}

const VIEWS = [{ name: "1280", width: 1280, height: 800 }, { name: "420", width: 420, height: 860 }];
let shot = 0;
for (const key of ["scale", "small"]) {
  for (const v of VIEWS) {
    await runCase(M, `U1 ${key === "scale" ? "45" : "4"} 类型 · ${v.name} 宽：概览与关系图首屏可交互、滚动、遮挡 / 截断 / 重叠`, 3, async (i) => {
      await page.setViewportSize({ width: v.width, height: v.height });
      const bad = [];
      const notes = [];
      // 概览页签（首次打开）
      const t0 = Date.now();
      await page.goto(`${srv.base}/#/ontology/${ids[key]}`);
      await page.reload();
      await page.locator("[data-ontology-summary], [role=tab]").first().waitFor({ timeout: 20000 });
      const overviewMs = Date.now() - t0;
      const g0 = await geom();
      bad.push(...g0.issues.map((x) => "概览：" + x));
      if (i === 1) await page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, "0")}-${key}-${v.name}-概览.png`), fullPage: true });
      // 关系页签（地图）：从地址打开，计到地图出现、再点一下能看到详情
      const t1 = Date.now();
      await page.goto(`${srv.base}/#/ontology/${ids[key]}?tab=links`);
      await page.reload();
      const first = page.locator("[data-ontology-graph], [data-ontology-map-overview], [data-ontology-link]").first();
      await first.waitFor({ timeout: 20000 });
      const visibleMs = Date.now() - t1;
      // 窄屏默认是表：切到关系图
      if (v.width < 768) {
        const radio = page.getByRole("radio").first();
        if ((await radio.getAttribute("aria-checked").catch(() => "true")) !== "true") { await radio.click(); notes.push("窄屏默认是表，切到关系图"); }
        await page.locator("[data-ontology-graph], [data-ontology-map-overview]").first().waitFor({ timeout: 10000 });
      }
      let g1 = await geom();
      if (g1.overview) {
        notes.push(`大图先给连通块概览（${g1.blocks} 块）`);
        if (i === 1) await page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, "0")}-${key}-${v.name}-地图概览.png`) });
        await page.locator("[data-ontology-map-overview-block]").first().click();
        await page.locator("[data-ontology-graph]").first().waitFor({ timeout: 10000 });
      }
      // 第一次交互：点第一个节点，到侧栏出现
      const t2 = Date.now();
      const tReady = t2 - t1;
      const node = page.locator("[data-ontology-graph] [data-ontology-node]").first();
      await node.scrollIntoViewIfNeeded().catch(() => {});
      await node.click({ timeout: 10000 });
      // 宽屏：右侧侧栏；窄屏（< 640）：直接打开类型 / 指标抽屉（BusinessMap.tsx:136 sideMode）
      await page.locator("[data-ontology-map-sidebar], [role=dialog]").first().waitFor({ timeout: 10000 }).catch(() => bad.push("点节点后没有出现侧栏或详情抽屉"));
      const opened = (await page.locator("[data-ontology-map-sidebar]").count()) ? "侧栏" : "抽屉";
      notes.push("点节点打开" + opened);
      const interactMs = Date.now() - t2;
      const tti = Date.now() - t1;
      g1 = await geom();
      bad.push(...g1.issues.map((x) => "地图：" + x));
      if (i === 1) await page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, "0")}-${key}-${v.name}-地图选中.png`) });
      if (opened === "抽屉") { await page.keyboard.press("Escape"); await sleep(300); }
      // 「显示全部」（大图）：节点全画出来时是否重叠
      const showAll = page.locator("[data-ontology-map-showall]").first();
      if (await showAll.count()) {
        await showAll.click().catch(() => {});
        await sleep(400);
        const g2 = await geom();
        bad.push(...g2.issues.map((x) => "显示全部：" + x));
        notes.push(`显示全部 ${g2.nodes} 个节点`);
        if (i === 1) await page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, "0")}-${key}-${v.name}-显示全部.png`) });
      }
      const j = await scrollJank();
      if (j.long > 3 || j.max > 200) bad.push(`滚动掉帧：${j.long} 帧 > 50ms，最长 ${j.max}ms`);
      if (tti > 5000) bad.push(`地图首屏到可交互 ${tti}ms（> 5s）`);
      return { ok: !bad.length, detail: (bad.join("；") || "") + ` | 概览 ${overviewMs}ms；地图出现 ${visibleMs}ms，点节点到侧栏 ${interactMs}ms，合计 ${tti}ms（其中到点之前 ${tReady}ms）；节点 ${g1.nodes}；滚动 ${j.frames} 帧 p95 ${j.p95}ms 最长 ${j.max}ms；${notes.join("；")}` };
    }, FILE);
  }
}
if (errors.length) record({ module: M, case: "页面错误", iter: 0, ok: false, ms: 0, detail: errors.slice(0, 5).join("；") }, FILE);
await browser.close();
await srv.stop();
log("UI 完成，页面错误", errors.length);
