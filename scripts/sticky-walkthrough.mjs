// 吸顶页头走查（docs/ui-patterns.md「页头与表头吸顶」）：在临时数据目录上启动生产构建，灌够数据，
// 每个有页头的页面 × 三种视口（1280×800 / 1280×640 / 420×800）从顶滚到底，检查几何：
//   1. 滚到底时工具条（PageHeader / StickyPageBar 的 page-toolbar，或编辑 / 详情页的固定页头 page-bar）和里面的按钮、输入框都在视口里；
//   2. 页面能滚（原本就比视口长）时，滚到底大标题完全滚走、小标题淡入——「能滚就能滚到吸顶」，不会停在半截；
//   3. 第一行不被盖住：第一行 scrollIntoView 之后在工具条与吸顶表头下面；
//   4. 没有横向滚动；
//   5. 滚动时不跳：工具条高度从头到尾不变，工具条下面第一块内容的位移等于滚动距离（吸顶前后都是）。
// 头号例子：只有 8 个 Agent 的 Agent 列表（用户 2026-10-09 报的「Agent 列表没有吸顶」），修之前 1280×800 只能滚 7px、大标题滚不走。
// 另查：集成 / 技能详情抽屉、通知面板的头部在内容滚到底时仍在。
// 用法：npm run build && node scripts/sticky-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、WALKTHROUGH_OUT（默认 /tmp/kumi-sticky-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
if (!existsSync(CHROME)) throw new Error(`找不到浏览器：${CHROME}（用 CHROME_PATH 指定）`);

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-sticky-"));
const out = process.env.WALKTHROUGH_OUT || join("/tmp/kumi-sticky-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const VIEWPORTS = [
  [1280, 800],
  [1280, 640],
  [420, 800],
];

/** 页面里跑的几何检查：滚动容器从顶滚到底，返回违规描述与测量值 */
async function measure() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const bad = [];
  const vw = innerWidth;
  const vh = innerHeight;
  const bar = document.querySelector('[data-slot="page-toolbar"]') || document.querySelector('[data-slot="page-bar"]');
  if (!bar) return { bad: ["没有页头（page-toolbar / page-bar）"], m: {} };
  const scrollParent = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowY;
      if (o === "auto" || o === "scroll") return p;
    }
    return null;
  };
  const fixed = bar.dataset.slot === "page-bar";
  // 固定页头在滚动容器外面：滚的是页头后面那块内容里最大的滚动区
  let sc = fixed ? null : scrollParent(bar);
  if (fixed) {
    const cands = [...document.querySelectorAll("main *")].filter((e) => {
      const o = getComputedStyle(e).overflowY;
      return (o === "auto" || o === "scroll") && e.clientHeight > 100 && !e.closest('[role="dialog"]');
    });
    cands.sort((a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight));
    sc = cands[0] || null;
  }
  const room = sc ? Number(sc.dataset.collapseRoom || 0) : 0;
  const natural = sc ? sc.scrollHeight - sc.clientHeight - room : 0;
  const mini = document.querySelector('[data-slot="page-mini-title"]');
  const title = document.querySelector('[data-slot="page-title"]');
  const barH0 = bar.offsetHeight;
  // 工具条下面第一块内容（吸顶表头、StickyBar 之外）：滚动时它的位移要等于滚动距离
  const isSticky = (e) => getComputedStyle(e).position === "sticky";
  let ref = fixed ? sc?.firstElementChild : bar.nextElementSibling;
  while (ref && (isSticky(ref) || ref.offsetHeight === 0)) ref = ref.nextElementSibling;
  const m = { natural: Math.round(natural), room, barH: barH0, fixed, scrollable: sc ? sc.scrollHeight - sc.clientHeight : 0 };
  // 第一行不被盖住：第一行 scrollIntoView（尊重 scroll-padding-top）后在所有吸顶元素下面
  if (sc) {
    const row = [...sc.querySelectorAll("tbody tr, ul > li, [role=listitem], [role=row]:not(:first-child), article, .grid > *")].find(
      (e) => !bar.contains(e) && e.offsetHeight > 0 && !isSticky(e) && !e.closest("[role=dialog]"),
    );
    if (row) {
      sc.scrollTop = sc.scrollHeight;
      await frame();
      row.scrollIntoView({ block: "start" });
      await frame();
      const rowTop = row.getBoundingClientRect().top;
      const covers = [bar, ...[...sc.querySelectorAll("*")].filter((e) => isSticky(e) && e.offsetHeight > 0 && !e.contains(row))]
        .map((e) => e.getBoundingClientRect())
        .filter((q) => q.bottom > 0 && q.top < rowTop + 1);
      const lowest = Math.max(0, ...covers.map((q) => q.bottom));
      if (rowTop < lowest - 1) bad.push(`第一行被吸顶区盖住（行 top ${Math.round(rowTop)}，吸顶区 bottom ${Math.round(lowest)}）`);
      m.firstRow = Math.round(rowTop - lowest);
    }
  }
  if (sc) {
    sc.scrollTop = 0;
    await frame();
    const steps = [];
    const max = sc.scrollHeight - sc.clientHeight;
    for (let y = 0; y <= max; y += Math.max(20, Math.ceil(max / 12))) steps.push(y);
    steps.push(max);
    let prev = null;
    for (const y of steps) {
      sc.scrollTop = y;
      await frame();
      const top = sc.scrollTop;
      if (bar.offsetHeight !== barH0) bad.push(`滚到 ${top}px 时工具条高度从 ${barH0} 变成 ${bar.offsetHeight}`);
      const rt = ref?.getBoundingClientRect().top;
      if (prev && ref && Math.abs(rt - prev.rt - -(top - prev.top)) > 1)
        bad.push(`滚动 ${prev.top}→${top}px 时内容位移 ${Math.round(prev.rt - rt)}px，不等于滚动距离（跳动）`);
      prev = { top, rt };
    }
    sc.scrollTop = sc.scrollHeight;
    await sleep(350); // 小标题淡入（duration-fast 120ms）
  }
  const r = bar.getBoundingClientRect();
  if (r.top < 0 || r.bottom > vh) bad.push(`滚到底时工具条不在视口里（top ${Math.round(r.top)}，bottom ${Math.round(r.bottom)}）`);
  for (const c of bar.querySelectorAll("button, input, [role=tab], [role=radio]")) {
    if (!c.offsetParent || c.closest(".overflow-x-auto, [class*='overflow-x-auto']")) continue; // 窄屏横向滑动的筛选行里的项可以在屏外
    const q = c.getBoundingClientRect();
    if (q.top < 0 || q.bottom > vh) bad.push(`滚到底时「${(c.getAttribute("aria-label") || c.textContent || c.placeholder || "").trim().slice(0, 12)}」不在视口里`);
  }
  if (!fixed && mini && natural >= 1 && sc && getComputedStyle(bar).position === "sticky") {
    const op = getComputedStyle(mini).opacity;
    if (op !== "1") bad.push(`页面能滚（原本长出 ${Math.round(natural)}px）但滚到底小标题没有淡入（opacity ${op}）——大标题没滚走`);
    if (title && title.getBoundingClientRect().bottom > sc.getBoundingClientRect().top) bad.push("滚到底大标题还露着");
  }
  m.mini = mini ? getComputedStyle(mini).opacity : null;
  m.barTop = Math.round(r.top);
  // 吸顶工具条滚到底时贴着滚动容器的上沿（0 = 吸住了）
  if (sc && !fixed) m.stuckGap = Math.round(r.top - sc.getBoundingClientRect().top);
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) bad.push(`页面横向滚动（${de.scrollWidth} > ${de.clientWidth}）`);
  if (sc && sc.scrollWidth > sc.clientWidth + 1) bad.push(`滚动容器横向滚动（${sc.scrollWidth} > ${sc.clientWidth}）`);
  if (vw < 0) bad.push("");
  return { bad, m };
}

let browser;
const errors = [];
const report = [];
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, {
          method,
          credentials: "same-origin",
          headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const must = async (label, p) => {
    const r = await p;
    if (r.status >= 300) throw new Error(`${label}失败：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body;
  };
  let n = 0;
  const shot = async (name) => {
    const file = join(out, `${String(++n).padStart(3, "0")}-${name}.png`);
    await page.screenshot({ path: file });
    return file;
  };

  // ---- 账号
  await page.goto(base);
  await page.locator("input").first().fill("吸顶走查");
  await page.locator('input[type="email"]').fill("sticky@example.com");
  await page.locator('input[type="password"]').fill("sticky-walk-pass-1");
  await page.locator('button[type="submit"]').click();
  // 新账号第一次进来会跳进「开始使用 Kumi」（对话式上手），首页的问候语等不到：等登录生效（bootstrap 能读），再把上手的每一步跳过（这条走查只量页头）
  await page.locator('input[type="password"]').waitFor({ state: "detached", timeout: 15000 });
  for (let i = 0; i < 150 && (await api("GET", "/bootstrap").catch(() => ({ status: 0 }))).status !== 200; i++) await page.waitForTimeout(100);
  await page.waitForTimeout(1500);
  await api("POST", "/onboarding/start", {});
  for (const step of ["role", "hatch", "connect", "answer", "today", "invite"]) await api("POST", "/onboarding/act", { step, choice: "skip" });
  const ob = await must("读取上手状态", api("GET", "/onboarding"));
  if (ob.state && ob.state.current !== null) throw new Error(`上手没跳完：停在 ${ob.state.current}`);

  const boot = await must("读取 bootstrap", api("GET", "/bootstrap"));
  // 单一主助手 S1-1：新工作空间没有示例 Agent，bootstrap 里只有 Kumi（不在 Agent 列表里）。灌的 Agent 用一份普通配置，计数不算 Kumi
  const kumiId = boot.assistant?.agentId;
  const demoData = { prompt: "你是营销分析助手。先弄清用户要什么，再选技能和工具。" };
  const agentCount = () => api("GET", "/bootstrap").then((r) => r.body.resources.filter((x) => x.kind === "agent" && x.id !== kumiId).length);
  const addAgents = async (total) => {
    for (let i = await agentCount(); i < total; i++)
      await must("建 Agent", api("POST", "/resources", { kind: "agent", name: `走查 Agent ${String(i + 1).padStart(2, "0")}`, data: { ...demoData, status: "draft", description: "走查用：分析转化漏斗与流量质量，给出有依据、可验证的优化建议。" } }));
  };

  /** 一个页面在三种视口下的检查 */
  const check = async (name, hash, { prepare, viewports = VIEWPORTS } = {}) => {
    for (const [w, h] of viewports) {
      await page.setViewportSize({ width: w, height: h });
      // 只改 hash 是同文档跳转，不重取 bootstrap：每次整页重新加载，灌的数据才看得到
      await page.goto(base + "/" + hash);
      await page.reload();
      await page.waitForTimeout(1200);
      if (prepare) await prepare();
      await page.locator('[data-slot="page-toolbar"], [data-slot="page-bar"]').first().waitFor({ timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(400);
      const { bad, m } = await page.evaluate(measure);
      const file = await shot(`${name}-${w}x${h}-底`);
      report.push({ name, vp: `${w}x${h}`, ...m, bad, file });
      for (const b of bad) errors.push(`[${name} ${w}×${h}] ${b}`);
      console.log(`${bad.length ? "✗" : "✓"} ${name} ${w}×${h} 原本长出 ${m.natural ?? "-"}px 补 ${m.room ?? 0}px 小标题 ${m.mini ?? "-"} ${bad.join("；")}`);
    }
  };

  // ---- 头号例子：只有 8 个 Agent 的 Agent 列表
  await addAgents(8);
  // 后面建会话、看编辑页用的 Agent：灌进去的第一个（Kumi 的编辑页不能进）
  const demoAgent = (await must("读取 bootstrap", api("GET", "/bootstrap"))).resources.find((r) => r.kind === "agent" && r.id !== kumiId);
  // Agent 列表是「连接与能力 → Agent」页签（单一主助手 S1-6）
  await check("Agent列表-8个", "#/connections/agents");
  // 精确复现用户实例的几何：把视口调到「原本只长出 7px」，滚到底大标题必须完全滚走
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base + "/#/connections/agents");
  await page.reload();
  await page.waitForTimeout(1200);
  const contentH = await page.evaluate(() => {
    // 与 measure 同一个滚动容器：页头往上找第一个能滚的祖先（「连接与能力 → Agent」页签里页头不再直接挂在滚动容器下）
    let sc = document.querySelector('[data-slot="page-toolbar"]').parentElement;
    while (sc && !["auto", "scroll"].includes(getComputedStyle(sc).overflowY)) sc = sc.parentElement;
    return sc.scrollHeight - Number(sc.dataset.collapseRoom || 0) - sc.clientHeight + innerHeight;
  });
  await check("Agent列表-8个-只长出7px", "#/connections/agents", { viewports: [[1280, contentH - 7]] });
  const headline = report.at(-1);
  if (headline.natural !== 7) errors.push(`头号例子没复现：原本长出 ${headline.natural}px（应为 7px）`);

  // ---- 灌数据
  await addAgents(30);
  const tool = boot.resources.find((r) => r.kind === "tool");
  if (tool) {
    const td = (await must("读取示例工具", api("GET", `/resources/${tool.id}`))).data;
    for (let i = 0; i < 24; i++) await must("建工具", api("POST", "/resources", { kind: "tool", name: `走查工具 ${i + 1}`, data: td }));
  }
  const cases = Array.from({ length: 40 }, (_, i) => ({ input: `走查用例 ${i + 1}：上周哪个渠道的转化率最高？`, expectedOutput: "按渠道列出转化率并指出最高的一个。" }));
  const firstSet = await must("建评估集", api("POST", "/evals/sets", { name: "走查评估集 1", cases }));
  for (let i = 1; i < 24; i++) await must("建评估集", api("POST", "/evals/sets", { name: `走查评估集 ${i + 1}` }));
  const folders = [];
  for (let i = 0; i < 50; i++) folders.push(await must("建目录", api("POST", "/assets/folders", { name: `走查目录 ${String(i + 1).padStart(2, "0")}` })));
  for (let i = 0; i < 40; i++) await must("建子目录", api("POST", "/assets/folders", { name: `子目录 ${i + 1}`, parentId: folders[0].id }));
  for (let i = 0; i < 12; i++) await must("删到回收站", api("DELETE", `/assets/${folders[49 - i].id}`));
  for (let i = 0; i < 30; i++) await must("建会话", api("POST", "/sessions", { agentId: demoAgent.id, name: `走查会话 ${i + 1}` }));
  for (let i = 0; i < 18; i++) await must("建 API Key", api("POST", "/api-keys", { name: `走查 Key ${i + 1}` }));
  for (let i = 0; i < 18; i++) await must("邀请成员", api("POST", "/members", { email: `m${i}@example.com`, role: "member" }));
  const setId = firstSet.id;

  // ---- 每个页面
  await check("Agent列表-30个", "#/connections/agents");
  for (const tab of ["tools", "mcp", "skills", "memory", "integrations"]) await check(`连接与能力-${tab}`, `#/connections/${tab}`);
  await check("资产库-根", "#/assets");
  await check("资产库-目录内", `#/assets?folder=${folders[0].id}`);
  await check("资产库-回收站", "#/assets", { prepare: () => page.getByRole("radio", { name: "回收站" }).or(page.getByRole("button", { name: "回收站", exact: true })).first().click() });
  await check("评估-概览", "#/evals");
  await check("评估-任务", "#/evals/runs");
  await check("评估-评估集", "#/evals/sets");
  if (setId) await check("评估集详情", `#/evals/sets/${setId}`);
  else errors.push("没拿到评估集 id");
  await check("探索应用", "#/apps");
  await check("探索应用-我的", "#/apps/mine");
  await check("全部会话", "#/sessions");
  for (const tab of ["models", "members", "api-keys", "publish", "sharing", "audit", "data"]) await check(`设置-${tab}`, `#/settings/${tab}`);
  // Kumi 助手（设置 / 质量两个页签）：页签在吸顶工具条里，滚到底时页签栏贴着滚动容器的上沿（以前 Tabs 只包住页头，工具条跟着滚走）
  await check("设置-Kumi助手", "#/settings/assistant");
  await check("设置-Kumi助手-质量", "#/settings/assistant/quality/sets");
  for (const r of report.filter((x) => x.name.startsWith("设置-Kumi助手") && x.scrollable > 0))
    if (r.stuckGap !== 0) errors.push(`[${r.name} ${r.vp}] 滚到底页签栏没有吸在顶上（离滚动容器上沿 ${r.stuckGap}px）`);
  // #/agents/new 不再是页面（打开 Kumi 会话并预填），不量
  await check("Agent编辑页", `#/agents/${demoAgent.id}`);

  // ---- 抽屉与通知面板：内容滚到底，头部（标题与关闭）仍在视口里
  const drawerHead = async (name, viewports = VIEWPORTS) => {
    for (const [w, h] of viewports) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(300);
      const bad = await page.evaluate(() => {
        const d = [...document.querySelectorAll('[role="dialog"]')].at(-1);
        if (!d) return ["没打开"];
        const sc = [...d.querySelectorAll("*")].find((e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight);
        if (sc) sc.scrollTop = sc.scrollHeight;
        const head = d.querySelector("h2, [data-slot$=title]");
        const close = [...d.querySelectorAll("button")].find((b) => /关闭/.test(b.getAttribute("aria-label") || b.textContent));
        const out = [];
        for (const [label, el] of [["标题", head], ["关闭", close]]) {
          if (!el) continue;
          const q = el.getBoundingClientRect();
          if (q.top < 0 || q.bottom > innerHeight) out.push(`${label}滚出视口`);
        }
        if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) out.push("横向滚动");
        return out;
      });
      await shot(`${name}-${w}x${h}`);
      for (const b of bad) errors.push(`[${name} ${w}×${h}] ${b}`);
      console.log(`${bad.length ? "✗" : "✓"} ${name} ${w}×${h} ${bad.join("；")}`);
    }
  };
  const openDrawer = async (name, hash, click) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base + "/" + hash);
    await page.reload();
    await page.waitForTimeout(1200);
    if (click) await click();
    await page.locator('[role="dialog"]').first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(400);
    await drawerHead(name);
    await page.keyboard.press("Escape");
  };
  await openDrawer("工具详情抽屉", "#/connections/skills", async () => {
    const row = page.getByText("走查工具 1", { exact: true }).first();
    await row.scrollIntoViewIfNeeded();
    // 列表行用「编辑」打开详情抽屉；灌的工具复制自示例工具，示例是内置工具时那一行只有「查看」（UX 审查 #14）
    await row.locator("xpath=ancestor::*[.//button[normalize-space()='编辑' or normalize-space()='查看']][1]").getByRole("button", { name: /^(编辑|查看)$/ }).click();
  });
  const skill = boot.resources.find((r) => r.kind === "skill");
  if (skill) await openDrawer("技能详情抽屉", "#/connections/skills", () => page.getByRole("button", { name: "查看", exact: true }).first().click());
  else errors.push("没有示例技能，技能详情抽屉没查");
  const obj = { type: "object", properties: {} };
  const intg = await must(
    "建系统集成",
    api("POST", "/resources", {
      kind: "integration",
      name: "走查营销平台",
      data: {
        slug: "sticky-walk",
        description: "走查用",
        baseUrl: "https://example.com",
        auth: { type: "none" },
        credentialScope: "workspace",
        headers: {},
        status: "ready",
        actions: Array.from({ length: 30 }, (_, i) => ({ name: `get_report_${i}`, title: `读取报表 ${i + 1}`, description: "近 7 天各渠道数据", method: "GET", path: `/report/${i}`, input: obj, effect: "read" })),
      },
    }),
  );
  await openDrawer("集成详情抽屉", `#/connections/integrations?id=${intg.id}`);
  // 通知面板：窄屏的铃铛在顶部栏、宽屏的在侧栏，改窗口大小时锚点换了、面板会关上——每种视口重新打开
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp[0], height: vp[1] });
    await page.goto(base + "/#/");
    await page.reload();
    await page.waitForTimeout(1200);
    await page.locator('button[aria-label^="通知"]:visible').first().click();
    await page.locator('[role="dialog"]').first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(300);
    await drawerHead("通知面板", [vp]);
    await page.keyboard.press("Escape");
  }
} catch (e) {
  errors.push(String(e.stack || e));
} finally {
  await browser?.close();
  server.kill();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
console.log(`\n截图与报告：${out}`);
if (errors.length) {
  console.error(`\n${errors.length} 处问题：\n` + errors.map((e) => " - " + e).join("\n"));
  process.exit(1);
}
console.log(`吸顶走查通过：${report.length} 个页面 × 视口`);
