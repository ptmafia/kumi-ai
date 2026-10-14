// 本体走查（计划 M1-11，设计 2026-10-10-ontology）：生产构建 + 假广告 / 电商平台（tests/helpers/fake-ad-platforms.ts）+ 脚本化的假模型，
// 按「营销团队第一次使用」的旅程在真实界面上一步步走、截图、断言：
//   1. 侧栏「本体」进入：空状态，只有一个主按钮；
//   2. 导入 dtc-core 定义：看到差异（8 个对象类型、9 个指标全部「新增」）；发布检查发现缺集成 → 「接入数据」交给 Kumi（首页搭建意图）带预填；
//   3. 建好 4 个集成（POST /resources，代替 Kumi 接入数据时的 save_integration），发布 v1；试算缺设置 →「去填写」打开本体设置抽屉、定位到缺的那一项，
//      在界面上填好来源参数、时区、币种（计划 M1-12）；
//   4. 关系图（按关系排：「一」在上、「多」在下，块按宽度换行；来源是色条与图例；指标收进卡片，只有跨类型的 ROAS 是胶囊、细虚线默认就画；
//      指向 ROAS 只亮它用到的订单与每日广告花费；点一下在右侧栏列出公式与用到的类型，「查看详情」打开抽屉；进地图前保存设置的提示已自己收掉）；试算「ROAS（平台口径）」11-01 ~ 11-11 按平台；「暂不可算」（ROAS 自有口径）与「缺集成」（删掉 Shopify 后的订单数）的提示；
//   5. 新建营销活动「双 11」（验证规则拦下结束早于开始）、关联 14 个广告活动；另一个营销活动关联到第 51 个时被验证规则拒绝；
//   6. Agent 编辑页「能力 → 本体」绑定公共本体、勾选动作「改预算」，保存并发布；
//   7. 会话里问「双 11 各渠道 ROAS」：resolve_entity（confident）→ compute_metric → show_card；卡片「来源：」写口径、核对通过，点开是只读的指标抽屉；
//   8. 调动作 onto_set_budget：先出确认卡，确认后写入；
//   9. 评估页「指标口径一致的比例」100%。
// 几何：1280×800 / 1280×640 / 420 宽；会话页用 walkthrough-geometry.mjs，其他页面内联检查（不横向溢出、按钮与抽屉在视口内、关系图高度、表头吸顶；
// 有对话框 / 抽屉时提示不压住里面的按钮——导入成功的提示还在时打开发布检查专门查一次）。
// 三语：zh 全流程；en / ja 再走总览、公共本体页、指标抽屉、会话卡片（en 里不能有汉字，[data-user-content] 除外；ja 说明文字按词组断行）。
// 最后断言服务器日志里没有未打码的邮箱。
// 用法：npm run build && node scripts/ontology-walkthrough.mjs（环境变量：CHROME_PATH、ONTOLOGY_WALK_OUT）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { bannedCopyOn } from "./walkthrough-copy-guard.mjs";
import { startFakePlatforms, seedDouble11, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { objectId } from "../shared/ontology/ids.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.ONTOLOGY_WALK_OUT || join("/tmp/kumi-ontology-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 定义：夹具 dtc-core，加一个营销活动的动作「改预算」（会话里第 8 步用） ----
const fixtureDir = mkdtempSync(join(tmpdir(), "kumi-ontowalk-def-"));
const core = JSON.parse(readFileSync("tests/fixtures/ontology/dtc-core.json", "utf8"));
core.actions = [
  {
    name: "set_budget",
    title: "改预算",
    description: "修改营销活动的预算",
    on: "marketing_initiative",
    kind: "internal",
    op: "update",
    parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] },
    effects: [{ set: { budget: "{{params.amount}}" } }],
  },
];
const DEF_FILE = join(fixtureDir, "dtc-core.json");
writeFileSync(DEF_FILE, JSON.stringify(core, null, 2));
const PERIOD = { from: "2026-11-01", to: "2026-11-11" };

// ---- 假模型：按用户消息决定调什么 ----
const bodies = [];
/** 假模型写的回答（会话里 Agent 的回复是用户内容，en 检查时不算漏翻） */
const modelTexts = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const jsonOf = (s) => JSON.parse(String(s).replace(/^\[step:[^\]]+\]\s*/, ""));
const PLATFORM = { meta: "Meta", google_ads: "Google Ads" };
const fmt = (v) => String(Math.round(v * 100) / 100);
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const i = msgs.lastIndexOf(lastUser);
  const after = msgs.slice(i + 1);
  const results = after.filter((m) => m.role === "tool");
  const n = results.length;
  const call = (id, name, args) => ({ calls: [{ id, name, args }] });
  const suffix = String(bodies.length);
  const callId = (name) => after.flatMap((m) => m.tool_calls ?? []).find((c) => c.function?.name === name)?.id;
  const resultOf = (name) => {
    const id = callId(name);
    const r = results.find((m) => m.tool_call_id === id);
    return r ? jsonOf(textOf(r)) : null;
  };
  if (!(j.tools ?? []).length) return { text: /ROAS/.test(user) ? "双 11 各渠道 ROAS" : /预算|budget|予算/i.test(user) ? "改双 11 预算" : "会话" };
  if (/ROAS/.test(user)) {
    if (n === 0) return call(`c_r${suffix}`, "resolve_entity", { text: "双 11" });
    if (n === 1) {
      const r = resultOf("resolve_entity");
      if (!r?.confident) return { text: "没能唯一确定「双 11」：" + JSON.stringify(r).slice(0, 200) };
      return call(`c_m${suffix}`, "compute_metric", { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: r.candidates[0]._oid }, period: PERIOD });
    }
    const m = resultOf("compute_metric");
    const mid = callId("compute_metric");
    if (n === 2) {
      if (!m?.rows) return { text: "没算出来：" + JSON.stringify(m).slice(0, 300) };
      return call(`c_c${suffix}`, "show_card", {
        type: "kpi",
        title: "双 11 各渠道 ROAS（平台口径）",
        data: { items: m.rows.map((row, k) => ({ label: `${PLATFORM[row.group.platform] ?? row.group.platform} ROAS（平台口径）`, value: { $ref: `${mid}#/rows/${k}/value` } })) },
      });
    }
    return { text: `选的是营销活动「双 11」。ROAS（平台口径 v1）：${m.rows.map((row) => `${PLATFORM[row.group.platform]} ${fmt(row.value)}`).join("，")}。平台口径是各平台自报的转化价值除以花费，只做参考。` };
  }
  if (/预算|budget|予算/i.test(user)) {
    if (n === 0) return call(`c_r${suffix}`, "resolve_entity", { text: "双 11", type: "marketing_initiative" });
    if (n === 1) {
      const r = resultOf("resolve_entity");
      return call(`c_a${suffix}`, "onto_set_budget", { object: r.candidates[0]._oid, params: { amount: 6000 } });
    }
    return { text: "已把营销活动「双 11」的预算改成 6000。" };
  }
  return { text: "好的。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else {
      modelTexts.push(step.text);
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- 假平台：「双 11」数据；Shopify 订单里放一个邮箱，最后查日志里没有它 ----
const fake = await startFakePlatforms();
seedDouble11(fake);
fake.shopify.orders.push({ id: "gid://shopify/Order/1001", legacyResourceId: "1001", name: "#1001", createdAt: "2026-11-03T10:00:00Z", email: "buyer@example.com", test: false, currencyCode: "CNY", totalPriceSet: { shopMoney: { amount: "199.00" } }, customer: { id: "gid://shopify/Customer/77" } });

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-ontowalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "onto-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });

const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-2000));
const setup = JSON.parse(last);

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
const notes = [];
let shots = 0;
let checks = 0;
let journeySteps = 0;
/** 走到「14 用到：本体与版本」为止时的问题数（门槛 B01 / B06 的逐行结果；没走到就是 -1） */
let errorsAtSources = -1;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", acceptDownloads: true });
  const page = await ctx.newPage();
  let LANG = "zh";
  let current = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${current}] ${e}`));
  /** 缺设置时实时查询整次失败是预期的 502（04b） */
  let expect502 = false;
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && !(expect502 && /status of 502/.test(m.text())) && errors.push(`[console ${current}] ${m.text().split("\n")[0]}`));
  const T = (zh, en, ja) => (LANG === "en" ? en : LANG === "ja" ? ja : zh);
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (method, path, body) => {
    const r = await api(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  const step = async (name, fn) => {
    current = `${LANG} ${name}`;
    try {
      await fn();
      const banned = await bannedCopyOn(page);
      if (banned.length) throw new Error("界面上出现了不该有的说法：" + banned.join("、"));
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${e.message.split("\n")[0]}（${page.url().split("#")[1] ?? ""}）`);
      await shot(name + "-失败").catch(() => {});
      // 调试用：WALK_FAIL_FAST=1 时第一个失败就停（后面的步骤大多依赖前面的）
      if (process.env.WALK_FAIL_FAST) throw e;
    }
  };
  /** 用户可见的旅程步骤（汇报「第一次使用的完整步骤数」） */
  const journey = async (name, fn) => {
    journeySteps++;
    await step(name, fn);
  };

  /** 非会话页的几何：页面与滚动容器不横向溢出；按钮整个在视口里；对话框 / 抽屉在视口里；关系图在视口里且 ≥ 240 高；en 里没有汉字；ja 说明文字按词组断行 */
  const geom = async (label) => {
    checks++;
    const r = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const out = [];
      if (document.scrollingElement.scrollWidth > vw + 1) out.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
      for (const el of document.querySelectorAll(".overflow-y-auto")) {
        const cs = getComputedStyle(el);
        if (cs.overflowX !== "hidden" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && !el.closest("[data-ontology-object-table]")) out.push(`滚动容器横向溢出 ${el.scrollWidth}/${el.clientWidth} ${String(el.className).slice(0, 60)}`);
      }
      const layers = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
      const layer = layers.at(-1);
      const scope = layer ?? document;
      for (const b of scope.querySelectorAll("button, a[href]")) {
        const rect = b.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        if (getComputedStyle(b).visibility === "hidden") continue;
        if (b.closest('[data-slot="tabs-list"], .overflow-x-auto, .overflow-auto, [data-ontology-graph]')) continue;
        if (rect.right > vw + 1 || rect.left < -1) out.push(`按钮出界「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 20)}」 ${Math.round(rect.left)}–${Math.round(rect.right)}`);
        if (layer && (rect.bottom > vh + 1 || rect.top < -1) && !b.closest('[data-slot="dialog-body"]') && !b.closest(".overflow-y-auto")) out.push(`对话框按钮在视口外「${(b.textContent || "").trim().slice(0, 20)}」`);
      }
      for (const l of layers) {
        const rr = l.getBoundingClientRect();
        if (rr.right > vw + 1 || rr.left < -1 || rr.bottom > vh + 1 || rr.top < -1) out.push(`对话框 / 抽屉出界 ${Math.round(rr.left)},${Math.round(rr.top)}–${Math.round(rr.right)},${Math.round(rr.bottom)}`);
      }
      for (const h of document.querySelectorAll("h1, h2")) {
        const rect = h.getBoundingClientRect();
        if (rect.width && h.scrollWidth > h.clientWidth + 1 && !h.title) out.push(`标题被截断「${h.textContent.slice(0, 20)}」`);
      }
      // 提示（toast）不能压住对话框 / 抽屉里的按钮（计划 M1-12 第 2 项）
      const toasts = [...document.querySelectorAll('[data-sonner-toast][data-visible="true"]:not([data-removed="true"])')].map((x) => x.getBoundingClientRect()).filter((x) => x.width && x.height);
      if (toasts.length)
        for (const l of layers) {
          const lr = l.getBoundingClientRect();
          for (const c of l.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="combobox"]')) {
            const r0 = c.getBoundingClientRect();
            const r = { left: Math.max(r0.left, lr.left), right: Math.min(r0.right, lr.right), top: Math.max(r0.top, lr.top), bottom: Math.min(r0.bottom, lr.bottom) };
            if (r.right <= r.left || r.bottom <= r.top) continue;
            // 被上面一层（另一个抽屉、遮罩）盖住、用户看不见的按钮不算（例如本体设置抽屉下面指标抽屉里的「去填写」）
            const top = document.elementsFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2).find((e) => !e.closest("[data-sonner-toaster]"));
            if (top && top !== c && !c.contains(top)) continue;
            if (toasts.some((x) => x.left < r.right && r.left < x.right && x.top < r.bottom && r.top < x.bottom)) out.push(`提示压住了按钮「${(c.textContent || c.getAttribute("aria-label") || "").trim().slice(0, 20)}」`);
          }
        }
      const g = document.querySelector("[data-ontology-graph]");
      if (g && !layer) {
        const gr = g.getBoundingClientRect();
        if (gr.height < 240) out.push(`关系图太矮 ${Math.round(gr.height)}`);
        if (gr.right > vw + 1 || gr.left < -1) out.push(`关系图横向出界`);
      }
      return out;
    });
    for (const x of r) errors.push(`[几何 ${LANG} ${label}] ${x}`);
    await langCheck(label);
  };
  // 用户自己的内容（名字、会话标题、提问、本体作者写的标题）：不算界面漏翻；有些出现在界面句子里（「Looked for "双 11"」），检查前先去掉
  const userText = () => [...modelTexts, ...core.metrics.map((m) => m.description).filter(Boolean), "所有者的工作空间", "模板起步", "双 11 各渠道 ROAS（平台口径）", "把双 11 的预算改成 6000", "双 11 各渠道 ROAS", "改双 11 预算", "ROAS（平台口径）", "投放分析", "所有者", "公共本体", "营销活动", "属于", "双 11", "包含", "投", "所"].sort((a, b) => b.length - a.length);
  const langCheck = async (label) => {
    if (LANG === "en") {
      const han = await page.evaluate((USER_TEXT) => {
        const strip = (s) => USER_TEXT.reduce((acc, u) => acc.split(u).join(""), s);
        const out = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest("[data-user-content], script, style, textarea, code, [data-sonner-toaster]") || !el.getClientRects().length) continue;
          if (/[一-鿿]/.test(strip(n.textContent))) out.push(n.textContent.trim().slice(0, 40));
        }
        for (const el of document.querySelectorAll("[placeholder],[aria-label],[title]"))
          for (const a of ["placeholder", "aria-label", "title"]) {
            const v = el.getAttribute(a);
            if (v && /[一-鿿]/.test(strip(v)) && !el.closest("[data-user-content]") && el.getClientRects().length) out.push(`${a}=${v.slice(0, 30)}`);
          }
        return [...new Set(out)].slice(0, 6);
      }, userText());
      for (const x of han) errors.push(`[英文里有汉字 ${label}] ${x}`);
    }
    if (LANG === "ja") {
      const loose = await page.evaluate(() => {
        const found = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!el || !el.getClientRects().length || !/[ぁ-ヿ]/.test(n.textContent) || el.closest("[data-user-content], [data-sonner-toaster]")) continue;
          const wb = getComputedStyle(el).wordBreak;
          if (wb !== "auto-phrase" && wb !== "break-all") found.push(`${el.tagName.toLowerCase()}「${n.textContent.trim().slice(0, 20)}」word-break=${wb}`);
        }
        return [...new Set(found)].slice(0, 4);
      });
      for (const x of loose) errors.push(`[日文没按词组断行 ${label}] ${x}`);
    }
  };
  const allViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      await geom(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  /** 表头吸顶：对象表格自己滚 300px 后，thead 仍在表格可视区顶部 */
  const stickyHead = async (label) => {
    const r = await page.evaluate(() => {
      const box = document.querySelector("[data-ontology-object-table] .overflow-auto");
      const th = box?.querySelector("thead");
      if (!box || !th) return "no-table";
      if (box.scrollHeight <= box.clientHeight + 10) return "short";
      box.scrollTop = 300;
      const d = Math.abs(th.getBoundingClientRect().top - box.getBoundingClientRect().top);
      box.scrollTop = 0;
      return d <= 2 ? "ok" : `off ${d}`;
    });
    checks++;
    if (r !== "ok") errors.push(`[表头没吸顶 ${label}] ${r}`);
  };
  const convoViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      checks++;
      for (const b of await page.evaluate(geometry)) errors.push(`[会话几何 ${LANG} ${name} ${v.name}] ${b}`);
      await langCheck(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  const waitRun = async (runId, statuses = ["running", "awaiting_approval"]) => {
    for (let i = 0; i < 600; i++) {
      const r = await api("GET", `/runs/${runId}`);
      if (r.status === 200 && !statuses.includes(r.body.status)) return r.body;
      await page.waitForTimeout(100);
    }
    throw new Error("运行没有结束");
  };
  const integrations = fake.integrations();
  const addIntegration = async (p) => ok("POST", "/resources", { kind: "integration", name: integrations[p].name, data: integrations[p].data, secret: integrations[p].secret });

  // ---- 登录
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);

  // =========================== zh：主路径——营销起步模板（M2-8），在一个空工作空间里 ===========================
  const useWorkspace = async (id) => {
    await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), id);
    await page.goto(base + "/#/");
    await page.reload();
    await page.waitForTimeout(800);
  };
  const templateDialog = page.locator("[data-ontology-template-dialog]");
  const platformRow = (p) => templateDialog.locator(`[data-ontology-template-platform="${p}"]`);
  await useWorkspace(setup.templateWorkspaceId);

  await journey("T1 侧栏进入本体：空状态，主按钮「新建本体」（交给 Kumi 搭建）、次要按钮「用营销起步模板开始」", async () => {
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.waitForURL(/#\/ontology$/, { timeout: 10000 });
    await page.getByText("还没有本体").first().waitFor({ timeout: 10000 });
    const names = (await page.locator("main button:visible").allInnerTexts()).map((x) => x.trim());
    if (names.join("|") !== "新建本体|用营销起步模板开始") errors.push(`[T1] 空状态的按钮不对：${names.join(" | ")}`);
    await allViewports("T01-总览-空状态");
  });

  await journey("T2 选 DTC：四个平台都「没有集成」，每行「接入」交给 Kumi（首页搭建意图「接入数据」）带预填", async () => {
    await page.locator("[data-ontology-start]").click();
    await templateDialog.waitFor({ timeout: 10000 });
    await platformRow("meta").waitFor({ timeout: 10000 });
    if ((await templateDialog.locator('[data-ontology-template="dtc"]').getAttribute("aria-checked")) !== "true") errors.push("[T2] 默认没选 DTC");
    for (const p of ["meta", "google_ads", "shopify", "ga4"]) {
      const st = await platformRow(p).getAttribute("data-ontology-template-status");
      if (st !== "missing_integration") errors.push(`[T2] ${p} 应是没有集成，实际 ${st}`);
      if (!(await platformRow(p).locator('[data-ontology-next="build_integration"]').count())) errors.push(`[T2] ${p} 没有「接入」`);
    }
    // 一个平台都没接：主按钮不是灰着的「用这个模板起步」，而是能点的「交给 Kumi 帮我接数据」，焦点落在它上面（走查 8）
    const connectFirst = templateDialog.locator("[data-ontology-template-connect-first]");
    if (!(await connectFirst.isVisible().catch(() => false)) || (await connectFirst.isDisabled())) errors.push("[T2] 一个平台都没接时主按钮应是能点的「交给 Kumi 帮我接数据」");
    if (await templateDialog.locator("[data-ontology-template-start]").count()) errors.push("[T2] 一个平台都没接时不该再显示灰着的「用这个模板起步」");
    await page.waitForTimeout(300);
    if (!(await connectFirst.evaluate((el) => el === document.activeElement).catch(() => false))) errors.push("[T2] 打开对话框时焦点应落在主按钮上");
    const summary = await templateDialog.locator("[data-ontology-template-summary]").innerText();
    if (!/还没有接入平台/.test(summary)) errors.push(`[T2] 没写为什么不能直接起步：${summary}`);
    await allViewports("T02-模板对话框-都没接");
    await platformRow("meta").locator('[data-ontology-next="build_integration"]').click();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    const prefill = await box.inputValue();
    notes.push(`模板对话框 → Kumi 接入数据预填：${prefill.split("\n")[0]}`);
    if (!/meta-ads/.test(prefill) || !/get_insights/.test(prefill) || !/list_ad_accounts/.test(prefill)) errors.push(`[T2] 预填里没有平台和标准读动作：${prefill.slice(0, 160)}`);
    // 单一主助手批 2：入口回到首页（不点名 Agent），输入框上方一行「接入数据 · …」，第一条消息发出时会话进搭建模式
    if (!/#\/$/.test(page.url())) errors.push(`[T2] 「接入」应回首页（不带 ?agent=）：${page.url()}`);
    if (!(await page.locator('[data-composer-chip="build"][data-build-capability="integration"]').isVisible().catch(() => false))) errors.push("[T2] 首页输入框里没有预选「接数据」标签");
    await shot("T03-Kumi接入数据-预填-Meta");
    // 走查用 API 代替 Kumi 接入（T3）：这里点标签的 × 去掉「接数据」，免得它留到后面不相干的提问上
    await page.getByRole("button", { name: "取消「接入数据」" }).click();
  });

  await journey("T3 接通 Meta + Shopify（代替 Kumi 接入保存）后回来：两个已接通、Meta 广告账户从账号里选；起步", async () => {
    await addIntegration("meta");
    await addIntegration("shopify");
    await page.goto(base + "/#/ontology");
    await page.locator("[data-ontology-start]").click();
    await templateDialog.waitFor({ timeout: 10000 });
    await platformRow("meta").waitFor({ timeout: 10000 });
    for (const [p, want] of [["shopify", "ready"], ["google_ads", "missing_integration"], ["ga4", "missing_integration"]]) {
      const st = await platformRow(p).getAttribute("data-ontology-template-status");
      if (st !== want) errors.push(`[T3] ${p} 应是 ${want}，实际 ${st}`);
    }
    if ((await platformRow("meta").getAttribute("data-ontology-template-status")) !== "missing_settings") errors.push("[T3] Meta 还没选广告账户时应写缺设置");
    await platformRow("meta").locator('[data-ontology-setting-pick="meta_account_id"]').click();
    await platformRow("meta").locator('[data-ontology-setting-options="meta_account_id"]').waitFor({ timeout: 15000 });
    await page.waitForTimeout(300);
    const picked = await platformRow("meta").locator('[data-ontology-setting-options="meta_account_id"]').innerText();
    if (!/Fake Meta/.test(picked)) errors.push(`[T3] 只有一个广告账户时应直接选上：${picked}`);
    if ((await platformRow("meta").getAttribute("data-ontology-template-status")) !== "ready") errors.push("[T3] 选好广告账户后 Meta 应是已接通");
    const summary = await templateDialog.locator("[data-ontology-template-summary]").innerText();
    if (!/Meta.*Shopify/.test(summary)) errors.push(`[T3] 没写起步时放进哪些平台：${summary}`);
    await allViewports("T04-模板对话框-部分接通");
    await templateDialog.locator("[data-ontology-template-start]").click();
    await page.waitForURL(/#\/ontology\/core/, { timeout: 20000 });
    await page.locator('[data-ontology-hero-action="publish"]').waitFor({ timeout: 15000 });
    await page.locator("[data-ontology-status]").getByText("草稿").first().waitFor({ timeout: 5000 });
    const core = (await ok("GET", "/ontology/core")).data;
    if (core.settings.values.meta_account_id !== FAKE_IDS.metaAccount || core.settings.values.meta_account_currency !== "CNY") errors.push(`[T3] 设置没预填好：${JSON.stringify(core.settings.values)}`);
    const types = core.draft.types.map((x) => x.name);
    for (const n of ["campaign", "ad_spend_daily", "order", "customer", "marketing_initiative"]) if (!types.includes(n)) errors.push(`[T3] 草稿里没有 ${n}`);
    if (types.includes("session_daily")) errors.push("[T3] 没接 GA4 不该有每日访问");
  });

  await journey("T4 概览：主行动区主按钮「检查并发布」、次要「交给 Kumi 继续」 + 「数据接入」按能多回答的问题排序（接入 GA4 在前）", async () => {
    const access = page.locator("[data-ontology-data-access]");
    await access.waitFor({ timeout: 15000 });
    const first = access.locator("[data-ontology-access]").first();
    if ((await first.getAttribute("data-ontology-access")) !== "platform:ga4") errors.push(`[T4] 第一项应是接入 GA4，实际 ${await first.getAttribute("data-ontology-access")}`);
    const ft = await first.innerText();
    if (!/接入 GA4 后可以回答/.test(ft) || !/落地页/.test(ft)) errors.push(`[T4] GA4 一项没写能多回答哪些问题：${ft.replace(/\s+/g, " ").slice(0, 160)}`);
    if (!(await first.locator('[data-ontology-next="build_integration"]').count())) errors.push("[T4] GA4 一项没有「接入」");
    if (!(await page.locator("[data-ontology-next-publish]").count()) || !(await page.locator("[data-ontology-next-assistant]").count())) errors.push("[T4] 下一步没有「检查并发布」和「交给 Kumi 继续」");
    await allViewports("T05-公共本体-起步后-概览");
  });

  await journey("T5 检查并发布：基准问题过门槛，发布 v1；之后主按钮换成「去接数据」，清单多一项上传营销活动", async () => {
    await page.locator("[data-ontology-next-publish]").click();
    const headline = page.locator("[data-ontology-publish-headline]");
    await headline.waitFor({ timeout: 15000 });
    const dlg = await page.locator('[role="dialog"]').innerText();
    // 只是平台还没接入的题不计入分母（M2-8 裁定）：只接 Meta + Shopify 时已接入的题全部能答，另有几道接入 GA4 后可答。
    // 期望值从基准问题接口推出（模板的题数会变），只断言「全部能答」与「GA4 那几道单独写」
    const a = (await ok("GET", "/ontology/core/benchmark?draft=1")).answerability;
    const ga4 = (a.byPlatform ?? []).find((x) => x.platform === "GA4")?.n ?? 0;
    if (a.answerable !== a.total || !a.total) errors.push(`[T5] 只接 Meta + Shopify 时已接入的题应全部能答：${a.answerable} / ${a.total}`);
    if (!ga4) errors.push("[T5] 应有几道题要接入 GA4 后可答");
    if (!dlg.includes(`基准问题：已接入的平台上 ${a.answerable} / ${a.total} 道能回答（100%）`) || !dlg.includes(`另有 ${ga4} 道接入 GA4 后可答`)) errors.push(`[T5] 发布确认没写基准问题可答率（应 ${a.answerable} / ${a.total}、GA4 ${ga4} 道）：${dlg.replace(/\s+/g, " ").slice(0, 300)}`);
    await allViewports("T06-发布确认");
    await page.locator("[data-ontology-publish-confirm]").click();
    await page.getByText("已发布 v1").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    if (await page.locator("[data-ontology-next-publish]").count()) errors.push("[T5] 发布后主行动区不该还是「检查并发布」");
    // 单一主助手 S1-4：发布后 Kumi 就能用，主按钮「去问问题」；还缺数据时「去接数据」是次要按钮
    if (!(await page.locator('[data-ontology-hero-action="ask"]').count())) errors.push("[T5] 发布后主按钮应是「去问问题」");
    if (!(await page.locator("[data-ontology-next-connect]").count())) errors.push("[T5] 发布后、还缺数据时应有次要按钮「去接数据」");
    await page.locator('[data-ontology-access="upload:marketing_initiative"]').waitFor({ timeout: 15000 });
    await allViewports("T07-公共本体-已发布-数据接入");
  });
  await useWorkspace(setup.workspaceId);

  // =========================== zh：第一次使用的完整旅程 ===========================
  await journey("01 侧栏进入本体：空状态只有一个主按钮", async () => {
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.waitForURL(/#\/ontology$/, { timeout: 10000 });
    await page.getByText("还没有本体").first().waitFor({ timeout: 10000 });
    const start = page.locator("[data-ontology-start]");
    await start.waitFor();
    const mainButtons = await page.locator("main button:visible").count();
    if (mainButtons !== 2) errors.push(`[01] 空状态应是主次两个按钮，实际 ${mainButtons}`);
    await allViewports("01-总览-空状态");
  });

  // 次要路径：模板对话框里的「导入定义」（JSON）
  await journey("02 导入 dtc-core：差异 8 个对象类型、9 个指标全部新增", async () => {
    await page.locator("[data-ontology-start]").click();
    await page.locator("[data-ontology-import]").click();
    await page.locator("[data-ontology-import-file]").setInputFiles(DEF_FILE);
    const diff = page.locator("[data-ontology-diff]");
    await diff.waitFor({ timeout: 10000 });
    const text = await diff.innerText();
    notes.push(`导入差异：${text.split("\n").slice(0, 3).join(" | ")}`);
    if (!/8 个对象类型/.test(text) || !/9 个指标/.test(text)) errors.push(`[02] 差异摘要不对：${text.slice(0, 160)}`);
    await allViewports("02-导入-差异");
    await page.locator("[data-ontology-import-submit]").click();
    await page.waitForURL(/#\/ontology\/core/, { timeout: 10000 });
    await page.locator("[data-ontology-type]").first().waitFor({ timeout: 10000 });
    // 从没发布过：页头状态是「草稿」，每个类型都标「新增」
    await page.locator("[data-ontology-status]").getByText("草稿").first().waitFor({ timeout: 5000 });
    if ((await page.getByText("新增", { exact: true }).count()) < 8) errors.push("[02] 对象类型没有全部标「新增」");
    // 导入成功的提示还在时打开发布检查：提示不能压住对话框右下角的「关闭」等按钮（走查 M1-11 发现的问题）
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "已导入为草稿" });
    await toast.first().waitFor({ timeout: 5000 });
    await page.locator("[data-ontology-publish]").click();
    await page.locator("[data-ontology-issues]").first().waitFor({ timeout: 15000 });
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(500);
      if (!(await toast.count())) {
        errors.push(`[02] 提示在 ${v.name} 检查前就消失了，没查到`);
        break;
      }
      await geom(`03b-发布检查-提示 ${v.name}`);
      await shot(`03b-发布检查-提示-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.keyboard.press("Escape");
    await page.locator("[data-ontology-issues]").first().waitFor({ state: "detached", timeout: 5000 });
    await allViewports("03-公共本体-草稿");
  });

  await journey("03 发布检查：缺集成，给「接入数据」入口（Kumi 搭建）并带预填", async () => {
    await page.locator("[data-ontology-publish]").click();
    await page.locator("[data-ontology-issues]").first().waitFor({ timeout: 15000 });
    const issues = await page.locator("[data-ontology-issues]").first().innerText();
    if (!/meta-ads|Meta/.test(issues)) errors.push(`[03] 问题里没写缺 Meta 集成：${issues.slice(0, 200)}`);
    const line = await page.locator("[data-ontology-missing-integrations]").innerText();
    if (!/还没有接入 4 个系统集成：meta-ads、google-ads、shopify、ga4/.test(line)) errors.push(`[03] 缺集成的一句话不对：${line}`);
    await allViewports("04-发布检查-缺集成");
    await page.locator("[data-ontology-open-integration-assistant]").click();
    await page.waitForURL(/#\/(c\/|\?agent=|$)/, { timeout: 15000 });
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    const prefill = await box.inputValue();
    notes.push(`Kumi 接入数据预填：${prefill.split("\n")[0]}`);
    for (const slug of ["meta-ads", "google-ads", "shopify", "ga4"]) if (!prefill.includes(slug)) errors.push(`[03] 预填里没有 ${slug}：${prefill.slice(0, 120)}`);
    if (!/list_campaigns|get_insights/.test(prefill)) errors.push(`[03] 预填里没有标准读动作名`);
    if (!(await page.locator('[data-composer-chip="build"][data-build-capability="integration"]').isVisible().catch(() => false))) errors.push("[03] 首页输入框里没有预选「接数据」标签");
    await shot("05-Kumi接入数据-预填");
    // 走查用 API 代替 Kumi 接入（04）：点标签的 × 去掉「接数据」，免得它留到 12 的提问上（那条会话会被当成「正在接入数据」）
    await page.getByRole("button", { name: "取消「接入数据」" }).click();
  });

  await journey("04 建好集成（代替 Kumi 接入保存），发布 v1", async () => {
    for (const p of ["meta", "google_ads", "shopify", "ga4"]) await addIntegration(p);
    await page.goto(base + "/#/ontology/core");
    await page.locator("[data-ontology-publish]").click();
    const headline = page.locator("[data-ontology-publish-headline]");
    await headline.waitFor({ timeout: 15000 });
    const h = await headline.innerText();
    notes.push(`发布确认：${h}`);
    if (!/v1/.test(h)) errors.push(`[04] 发布确认没写 v1：${h}`);
    const unavailable = await page.getByRole("region", { name: "暂不可算的指标" }).innerText().catch(() => "");
    if (!/ROAS/.test(unavailable)) errors.push(`[04] 发布确认里没列出暂不可算的 ROAS（自有口径）：${unavailable}`);
    // 缺业务说明：提醒（不阻止发布）+「去补说明」→ 补一条 → 重新检查，类型少一个
    const hint = page.locator("[data-ontology-describe-hint]");
    await hint.waitFor({ timeout: 5000 });
    const before = await hint.innerText();
    if (!/8 个对象类型还没有业务说明/.test(before)) errors.push(`[04] 缺说明的提醒不对：${before.slice(0, 160)}`);
    await allViewports("06-发布确认");
    await page.locator("[data-ontology-describe-open]").click();
    const desc = page.locator("[data-ontology-describe]");
    await desc.waitFor({ timeout: 5000 });
    const ph = await desc.locator('[data-ontology-describe-field="links/initiative_campaigns"]').getAttribute("placeholder");
    if (ph !== "一个营销活动包含多个广告活动") errors.push(`[04] 补说明的参考句不对：${ph}`);
    await desc.locator('[data-ontology-describe-field="types/marketing_initiative"]').fill("一次大促或主题投放，例如双 11；把相关的广告活动归到它下面一起看");
    await allViewports("06b-补业务说明");
    await page.locator("[data-ontology-describe-save]").click();
    await desc.waitFor({ state: "detached", timeout: 10000 });
    await page.locator("[data-ontology-publish-headline]").waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const after = await page.locator("[data-ontology-describe-hint]").innerText();
    if (!/7 个对象类型还没有业务说明/.test(after) || /营销活动/.test(after.split("关系")[0] ?? "")) errors.push(`[04] 补完说明后提醒没更新：${after.slice(0, 160)}`);
    await page.locator("[data-ontology-publish-confirm]").click();
    await page.getByText("已发布 v1").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    // 概览开头的业务摘要与可以问的问题（点一下问 Kumi）
    const summary = await page.locator("[data-ontology-summary-text]").innerText();
    notes.push(`业务摘要：${summary.slice(0, 120)}`);
    for (const want of ["这套本体覆盖 8 类业务对象", "广告数据来自 Meta、Google Ads", "店铺数据来自 Shopify", "营销活动由团队在 Kumi 里维护"]) if (!summary.includes(want)) errors.push(`[04] 业务摘要里没有「${want}」：${summary.slice(0, 200)}`);
    const qs = await page.locator("[data-ontology-question]").allInnerTexts();
    notes.push(`可以问的问题：${qs.join(" | ")}`);
    if (qs.length < 3 || qs.length > 5) errors.push(`[04] 可以问的问题应 3–5 个，实际 ${qs.length}`);
    // 发布后不用绑定（单一主助手 S1-4）：主行动区就是「去问问题」，页面上不再有「绑定到 Agent」
    if (!(await page.locator("[data-ontology-next-ask]").count())) errors.push("[04] 发布后主行动区应有「去问问题」");
    if (await page.getByText("绑定到 Agent", { exact: false }).count()) errors.push("[04] 本体页还出现「绑定到 Agent」");
    await allViewports("07-公共本体-已发布v1");
  });

  await journey("04b 本体设置：试算缺设置 →「去填写」打开设置并定位到缺的那一项，在界面上填好", async () => {
    // 概览「设置」一节写着还有几项没填
    const summary = page.locator("[data-ontology-settings-summary]");
    await summary.waitFor({ timeout: 10000 });
    const st = await summary.innerText();
    if (!/还有 3 项来源参数没填，Meta、Google Ads、GA4 的数据现在查不到/.test(st)) errors.push(`[04b] 概览没写缺设置会怎样：${st.replace(/\s+/g, " ").slice(0, 160)}`);
    await page.locator('[data-ontology-tab="metrics"]').click();
    await page.locator('[data-ontology-metric="platform_roas"]').click();
    await page.locator("[data-ontology-metric-drawer]").waitFor();
    expect502 = true;
    await page.locator("[data-ontology-try-run]").click();
    const fill = page.locator('[data-ontology-next="settings"]');
    await fill.waitFor({ timeout: 30000 });
    await page.waitForTimeout(300);
    expect502 = false;
    if ((await fill.innerText()).trim() !== "去填写") errors.push(`[04b] 按钮不是「去填写」：${await fill.innerText()}`);
    const key = await fill.getAttribute("data-ontology-next-setting");
    await allViewports("07b-指标-缺设置", async () => fill.scrollIntoViewIfNeeded());
    await fill.click();
    await page.waitForURL(/settings=/, { timeout: 5000 });
    const drawer = page.locator("[data-ontology-settings]");
    await drawer.waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    const focused = await page.evaluate(() => document.activeElement?.getAttribute("data-ontology-setting"));
    if (!key || focused !== key) errors.push(`[04b] 没定位到缺的那一项：要 ${key}，焦点在 ${focused}`);
    for (const k of ["meta_account_id", "google_customer_id", "ga4_property_id"]) if (!(await drawer.locator(`[data-ontology-setting="${k}"]`).count())) errors.push(`[04b] 设置表单里没有 ${k}`);
    const help = await page.locator('[role="dialog"]').filter({ has: drawer }).innerText();
    if (!/调用 meta-ads 时填进参数 ad_account_id/.test(help)) errors.push(`[04b] 说明里没写用在哪个集成的哪个参数：${help.slice(0, 200)}`);
    if (!/不用重新发布/.test(help)) errors.push("[04b] 没写清楚保存后不用重新发布");
    await allViewports("07c-本体设置-定位缺项");
    await drawer.locator('[data-ontology-setting="meta_account_id"]').fill(FAKE_IDS.metaAccount);
    await drawer.locator('[data-ontology-setting="google_customer_id"]').fill(FAKE_IDS.googleCustomer);
    await drawer.locator('[data-ontology-setting="ga4_property_id"]').fill(FAKE_IDS.ga4Property);
    for (const [k, v] of [["timezone", "Asia/Shanghai"], ["currency", "CNY"]]) {
      await drawer.locator(`[data-ontology-setting="${k}"]`).click();
      await page.keyboard.type(v);
      await page.waitForTimeout(150);
      await page.getByRole("option", { name: v, exact: true }).click();
    }
    await page.locator("[data-ontology-settings-save]").click();
    await page.getByText("已保存本体设置，立即生效").first().waitFor({ timeout: 10000 });
    await drawer.waitFor({ state: "detached", timeout: 5000 });
    const saved = (await ok("GET", "/ontology/core")).data;
    if (saved.settings.timezone !== "Asia/Shanghai" || saved.settings.currency !== "CNY" || saved.settings.values.meta_account_id !== FAKE_IDS.metaAccount) errors.push(`[04b] 设置没保存对：${JSON.stringify(saved.settings)}`);
    if (saved.v !== 1 || saved.draftHash !== saved.publishedHash) errors.push(`[04b] 改设置不该动草稿或版本：v${saved.v}`);
    // 回到指标抽屉（还开着）重新试算：不再缺设置；提示不压住抽屉里的按钮
    await page.locator("[data-ontology-try-run]").click();
    await page.locator("[data-ontology-try-result]").waitFor({ timeout: 30000 });
    await geom("07d-设置后试算");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await page.locator('[data-ontology-tab="overview"]').click();
    const after = await page.locator("[data-ontology-settings-summary]").innerText();
    if (/没填/.test(after) || !/Asia\/Shanghai/.test(after)) errors.push(`[04b] 填好后概览还写着没填：${after.replace(/\s+/g, " ").slice(0, 160)}`);
    await allViewports("07e-公共本体-设置已填");
  });

  await journey("05 关系图：按关系排、来源色条与图例、指标收进卡片、跨类型指标胶囊、侧栏、数据状态", async () => {
    // M1-14：前面保存设置的提示不该一直留着压住地图——不操作时几秒内自己消失
    const t0 = Date.now();
    await page.locator('[data-sonner-toast]').first().waitFor({ state: "detached", timeout: 8000 }).catch(() => errors.push("[05] 提示 8 秒还没消失"));
    notes.push(`进地图前等提示消失：${Date.now() - t0}ms`);
    await page.locator('[data-ontology-tab="links"]').click();
    await page.locator("[data-ontology-graph]").waitFor();
    await page.waitForTimeout(800);
    // 地图改版（docs/research/2026-10-11-ontology-map-viz.md）：来源只作色条与图例；只有跨类型的自有口径 ROAS 是胶囊，其余指标收进卡片
    const sources = await page.locator("[data-ontology-map-source]").evaluateAll((els) => els.map((e) => e.getAttribute("data-ontology-map-source")));
    if (sources.join(",") !== "team,ads,store,analytics") errors.push(`[05] 来源图例不对：${sources.join(",")}`);
    if ((await page.locator("[data-ontology-node-bar]").count()) !== 8) errors.push("[05] 8 张类型卡片都该有来源色条");
    const capsules = await page.locator('[data-ontology-node-kind="metric"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-ontology-node")));
    if (capsules.join(",") !== "metric:roas") errors.push(`[05] 只有自有口径 ROAS 该是胶囊：${capsules.join(",")}`);
    if ((await page.locator('[data-ontology-node="ad_spend_daily"]').getAttribute("data-ontology-node-metrics")) !== "3") errors.push("[05] 每日广告花费卡片该写 3 个指标");
    if (!(await page.locator('[data-ontology-node="ad_account"]').count()) || !(await page.locator("[data-ontology-map-orphans]").count())) errors.push("[05] 孤立的广告账户应在「还没有关系」区");
    const st = async (id) => page.locator(`[data-ontology-node="${id}"]`).getAttribute("data-ontology-node-status");
    if ((await st("campaign")) !== "live") errors.push(`[05] 广告活动应是已接通，实际 ${await st("campaign")}`);
    if ((await st("marketing_initiative")) !== "empty") errors.push(`[05] 营销活动应是空，实际 ${await st("marketing_initiative")}`);
    const short = async (id) => ((await page.locator(`[data-ontology-edge="${id}"] tspan`).first().textContent()) ?? "").trim();
    if ((await short("initiative_campaigns")) !== "包含多个") errors.push(`[05] 线上短句不对：${await short("initiative_campaigns")}`);
    if ((await short("spend_campaign")) !== "有多个") errors.push(`[05] 多对一的线该从广告活动指向每日花费、写「有多个」：${await short("spend_campaign")}`);
    const above = await page.evaluate(() => {
      const r = (id) => document.querySelector(`[data-ontology-node="${id}"] > rect`)?.getBoundingClientRect();
      return { campaign: r("campaign")?.bottom ?? 0, spend: r("ad_spend_daily")?.top ?? 0, initiative: r("marketing_initiative")?.bottom ?? 0, camTop: r("campaign")?.top ?? 0 };
    });
    if (!(above.initiative < above.camTop && above.campaign < above.spend)) errors.push("[05] 「一」应在上、「多」在下：营销活动 → 广告活动 → 每日广告花费");
    if (!(await page.locator("[data-ontology-map-legend]").count())) errors.push("[05] 没有图例");
    const roasSt = (await page.locator('[data-ontology-node="metric:roas"] [data-ontology-node-status-text]').textContent().catch(() => "")) ?? "";
    if (roasSt !== "暂不可算") errors.push(`[05] ROAS 胶囊没写暂不可算：${roasSt}`);
    // 跨类型指标的细虚线默认就画（只有两条）；指向 ROAS 只亮它用到的订单与每日广告花费，其余变淡；移开就恢复
    const usesNow = () => page.locator("[data-ontology-map-uses]").count();
    if ((await usesNow()) !== 2) errors.push(`[05] ROAS 的两条细虚线默认就画，实际 ${await usesNow()} 条`);
    await page.locator('[data-ontology-node="metric:roas"]').hover();
    await page.waitForTimeout(200);
    const lit = async (id) => page.locator(`[data-ontology-node="${id}"]`).getAttribute("data-ontology-node-lit");
    if ((await lit("order")) !== "on" || (await lit("ad_spend_daily")) !== "on") errors.push("[05] 指向 ROAS 时订单 / 每日广告花费没亮");
    if ((await lit("campaign")) !== "off") errors.push("[05] 指向 ROAS 时无关的节点没变淡");
    await allViewports("08a-关系图-指向指标", async () => {
      await page.locator('[data-ontology-node="metric:roas"]').scrollIntoViewIfNeeded();
      await page.locator('[data-ontology-node="metric:roas"]').hover({ force: true }).catch(() => {});
      await page.waitForTimeout(150);
    });
    await page.mouse.move(2, 2);
    await page.waitForTimeout(200);
    if (await page.locator('[data-ontology-node-lit="off"]').count()) errors.push("[05] 鼠标移开后还有变淡的节点");
    // 点一下（鼠标或触屏）= 选中并在右侧栏展开，不直接打开抽屉；侧栏写公式和用到哪些类型
    const tap = async (sel) => {
      const el = page.locator(sel);
      await el.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, bubbles: true });
      await el.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true, bubbles: true });
      await el.dispatchEvent("click");
    };
    await tap('[data-ontology-node="metric:roas"]');
    await page.locator('[data-ontology-map-sidebar="metric:roas"]').waitFor({ timeout: 5000 });
    if (await page.locator("[data-ontology-metric-drawer]").count()) errors.push("[05] 点一下指标胶囊不该直接打开抽屉");
    const sideText = (await page.locator("[data-ontology-map-sidebar]").innerText().catch(() => "")).replace(/\s+/g, " ");
    if (!/用到：(订单、每日广告花费|每日广告花费、订单)/.test(sideText)) errors.push(`[05] 侧栏没写 ROAS 用到哪些类型：${sideText.slice(0, 160)}`);
    await allViewports("08b-关系图-点选指标", async (v) => {
      await page.locator("[data-ontology-graph]").scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      if (v.width < 1024) return;
      const b = await page.evaluate(() => {
        const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
        const side = r("[data-ontology-map-sidebar]");
        const box = r("[data-ontology-graph]");
        const node = r('[data-ontology-node="metric:roas"] > rect');
        const hit = (a, c) => a && c && a.left < c.right && c.left < a.right && a.top < c.bottom && c.top < a.bottom;
        return { ok: !!side && !!box && side.top >= box.top - 1 && side.bottom <= box.bottom + 1 && side.right <= box.right + 1, covers: hit(side, node) };
      });
      if (!b.ok) errors.push(`[05] ${v.name} 侧栏不在画布里`);
      if (b.covers) errors.push(`[05] ${v.name} 侧栏压住了选中的 ROAS`);
    });
    await page.locator("[data-ontology-map-sidebar]").getByRole("button", { name: "关闭" }).click();
    await page.waitForTimeout(150);
    if (await page.locator("[data-ontology-map-sidebar]").count()) errors.push("[05] 关闭侧栏后还开着");
    // 窄屏：字号有下限（缩放不小于 75%），块换行，不用左右拖
    await page.setViewportSize({ width: 420, height: 860 });
    await page.waitForTimeout(400);
    {
      const radio = page.getByRole("radio").first();
      if ((await radio.getAttribute("aria-checked")) !== "true") await radio.click();
      await page.waitForTimeout(300);
    }
    const scale = await page.evaluate(() => Number((document.querySelector("[data-ontology-graph] svg > g")?.getAttribute("transform") ?? "").match(/scale\(([\d.]+)\)/)?.[1] ?? 0));
    if (scale < 0.74) errors.push(`[05] 窄屏地图缩得太小：${scale}`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await allViewports("08-关系图", async (v) => {
      if (v.width < 768) {
        const radio = page.getByRole("radio").first();
        if ((await radio.getAttribute("aria-checked")) !== "true") await radio.click();
        await page.waitForTimeout(200);
      }
      await page.locator('[aria-label="适配"]').click();
      await page.waitForTimeout(200);
      // 打开时块按画布宽度换行：每张卡片横向都在画布里；1280 宽时整张图一眼看全
      const r = await page.evaluate(() => {
        const box = document.querySelector("[data-ontology-graph]")?.getBoundingClientRect();
        const cards = [...document.querySelectorAll("[data-ontology-graph] [data-ontology-node] > rect:first-of-type")].map((x) => x.getBoundingClientRect());
        const toastOnMap = [...document.querySelectorAll('[data-sonner-toast][data-visible="true"]:not([data-removed="true"])')].some((x) => {
          const t = x.getBoundingClientRect();
          return box && t.width && t.left < box.right && box.left < t.right && t.top < box.bottom && box.top < t.bottom;
        });
        return {
          wide: !!box && cards.every((c) => c.left >= box.left - 1 && c.right <= box.right + 1),
          all: !!box && cards.every((c) => c.left >= box.left - 1 && c.right <= box.right + 1 && c.top >= box.top - 1 && c.bottom <= box.bottom + 1),
          toastOnMap,
          w: Math.round(box?.width ?? 0),
        };
      });
      if (!r.wide) errors.push(`[05] ${v.name} 有卡片横向出了画布（块应按宽度换行，画布宽 ${r.w}）`);
      if (v.width >= 1280 && !r.all) errors.push(`[05] ${v.name} 宽屏打开时整张图应一眼看全`);
      if (r.toastOnMap) errors.push(`[05] ${v.name} 提示压在地图上`);
      if (await page.locator('[data-ontology-map-more="right"], [data-ontology-map-more="left"]').count()) errors.push(`[05] ${v.name} 不该再有「还有 N 组」`);
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await page.locator('[data-ontology-edge="initiative_campaigns"]').click();
    await page.locator("[data-ontology-link-drawer]").waitFor();
    const ld = await page.locator('[role="dialog"]').innerText();
    if (!/一个营销活动包含多个广告活动/.test(ld) || !/每个广告活动属于一个营销活动/.test(ld)) errors.push(`[05] 关系抽屉没写成句子：${ld.slice(0, 160)}`);
    if (/initiative_campaigns/.test(ld)) errors.push("[05] 关系抽屉主视图露出了标识");
    await allViewports("09-关系抽屉");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // 点类型节点：右侧栏列出它的指标与一句话公式；侧栏「查看详情」打开类型抽屉——一句话、数据状态、样例数据；标识只在技术细节里
    await page.locator('[data-ontology-node="ad_spend_daily"]').click();
    await page.locator('[data-ontology-map-sidebar="ad_spend_daily"]').waitFor();
    const sb = await page.locator("[data-ontology-map-sidebar]").innerText();
    if (!/ROAS（平台口径） = 转化价值（平台自报） ÷ 花费/.test(sb) || !/每条每日广告花费属于一个广告活动/.test(sb)) errors.push(`[05] 侧栏没写指标公式或关系句子：${sb.slice(0, 200)}`);
    await page.locator("[data-ontology-map-sidebar-details]").click();
    const td = page.locator('[data-ontology-type-drawer="ad_spend_daily"]');
    await td.waitFor();
    await page.locator("[data-ontology-samples]").waitFor();
    await page.waitForTimeout(1500);
    const tdt = await page.locator('[role="dialog"]').innerText();
    if (!/每日广告花费来自 Meta、Google Ads，每次实时查询/.test(tdt)) errors.push(`[05] 类型抽屉没写一句话：${tdt.slice(0, 120)}`);
    if (!/每条每日广告花费属于一个广告活动/.test(tdt) || !/ROAS（平台口径） = 转化价值（平台自报） ÷ 花费/.test(tdt)) errors.push(`[05] 类型抽屉的相关没写成句子：${tdt.slice(0, 300)}`);
    if (/ad_spend_daily|campaign_id|\/date_start/.test(tdt)) errors.push("[05] 类型抽屉主视图露出了标识或来源字段");
    await allViewports("09b-类型抽屉");
    await page.locator("[data-ontology-tech] button").first().click();
    if (!/ad_spend_daily/.test(await page.locator("[data-ontology-tech]").first().innerText())) errors.push("[05] 技术细节里没有标识");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // 表：每条关系一句话 + 怎么连上的
    await page.getByRole("radio", { name: "表" }).click();
    const table = await page.locator('[aria-label="关系"]').innerText();
    if (!/每条每日广告花费属于一个广告活动/.test(table) || !/按广告活动的平台、活动 ID 自动对应/.test(table)) errors.push(`[05] 关系表没写成句子：${table.slice(0, 200)}`);
    await allViewports("09c-关系表");
    // 验证规则：句子 + 违反会怎样；表达式收在技术细节里
    await page.locator('[data-ontology-tab="constraints"]').click();
    const cons = await page.locator('[aria-label="验证规则"]').innerText();
    for (const want of ["一个营销活动最多包含 50 个广告活动", "营销活动的结束日期如果填了，不能早于开始日期", "违反时：保存时会被拦下"]) if (!cons.includes(want)) errors.push(`[05] 验证规则没写成「${want}」：${cons.slice(0, 200)}`);
    if (/count\(link|end_date >=/.test(cons)) errors.push("[05] 验证规则主视图露出了表达式");
    await allViewports("09d-验证规则");
  });

  await journey("06 试算 ROAS（平台口径）11-01~11-11 按平台", async () => {
    await page.locator('[data-ontology-tab="metrics"]').click();
    await page.locator('[data-ontology-metric="platform_roas"]').click();
    await page.locator("[data-ontology-metric-drawer]").waitFor();
    const formula = await page.locator("[data-ontology-metric-formula]").innerText();
    if (formula.trim() !== "ROAS（平台口径） = 转化价值（平台自报） ÷ 花费") errors.push(`[06] 指标公式句不对：${formula}`);
    await allViewports("10-指标抽屉-口径");
    const dlg = page.locator('[role="dialog"]');
    await dlg.getByRole("combobox", { name: "期间" }).click();
    await page.getByRole("option", { name: "自定义" }).click();
    await dlg.locator('input[type="date"]').nth(0).fill(PERIOD.from);
    await dlg.locator('input[type="date"]').nth(1).fill(PERIOD.to);
    await page.locator("[data-ontology-try-run]").click();
    await page.locator("[data-ontology-try-result]").waitFor({ timeout: 30000 });
    const cap = await page.locator("[data-ontology-try-caption]").innerText();
    notes.push(`试算口径行：${cap}`);
    if (!/含 Meta、Google Ads/.test(cap)) errors.push(`[06] 口径行没写「含 Meta、Google Ads」：${cap}`);
    const rows = await page.locator("[data-ontology-try-result] tbody tr").count();
    if (rows !== 2) errors.push(`[06] 按平台应该 2 行，实际 ${rows}`);
    // 没按营销活动筛：Meta 含不在大促里的「日常拉新」（花费 11000、没有转化）→ 11880 ÷ 14960 = 0.79；Google Ads 2310 ÷ 1155 = 2
    const table = (await page.locator("[data-ontology-try-result]").innerText()).replace(/\s+/g, " ");
    if (!/Google Ads 2\.00/.test(table) || !/Meta 0\.79/.test(table)) errors.push(`[06] 试算结果不是 Meta 0.79 / Google Ads 2.00：${table.slice(0, 200)}`);
    await allViewports("11-指标抽屉-试算结果", async () => page.locator("[data-ontology-try-result]").scrollIntoViewIfNeeded());
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  });

  await journey("07 暂不可算（ROAS 自有口径）→ 改用对照指标", async () => {
    await page.locator('[data-ontology-metric="roas"]').click();
    await page.locator("[data-ontology-metric-drawer]").waitFor();
    await page.getByText("暂不可算：", { exact: false }).first().waitFor();
    await allViewports("12-指标-暂不可算", async () => page.locator("[data-ontology-try]").scrollIntoViewIfNeeded());
    await page.getByRole("button", { name: "改用对照指标" }).click();
    await page.locator('[data-ontology-metric-drawer="platform_roas"]').waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  });

  await journey("08 缺集成（Shopify 被删）→ 订单数试算给集成构建入口", async () => {
    const list = await ok("GET", "/resources?kind=integration");
    const shop = (Array.isArray(list) ? list : (list.resources ?? list.items ?? [])).find((r) => r.name === "Shopify");
    if (!shop) throw new Error("没找到 Shopify 集成：" + JSON.stringify(list).slice(0, 200));
    await ok("DELETE", `/resources/${shop.id}`);
    await page.reload();
    await page.locator('[data-ontology-tab="metrics"]').click();
    await page.locator('[data-ontology-metric="orders"]').click();
    await page.locator("[data-ontology-try-run]").click();
    await page.locator('[data-ontology-next="build_integration"]').waitFor({ timeout: 30000 });
    await allViewports("13-指标-缺集成", async () => page.locator('[data-ontology-next="build_integration"]').scrollIntoViewIfNeeded());
    await page.keyboard.press("Escape");
    await addIntegration("shopify");
  });

  let d11 = "";
  await journey("09 新建营销活动「双 11」：验证规则拦下结束早于开始，改对后保存", async () => {
    await page.goto(base + "/#/ontology/core?tab=objects&type=marketing_initiative");
    await page.locator("[data-ontology-objects]").waitFor();
    await allViewports("14-对象-营销活动-空");
    await page.locator("[data-ontology-object-new]").click();
    const dlg = page.locator('[role="dialog"]');
    await dlg.locator("input").first().waitFor();
    const inputs = dlg.locator("input");
    await inputs.nth(0).fill("d11");
    await inputs.nth(1).fill("双 11");
    await dlg.locator('input[type="date"]').nth(0).fill("2026-11-11");
    await dlg.locator('input[type="date"]').nth(1).fill("2026-11-01");
    await page.locator("[data-ontology-object-save]").click();
    const err = page.locator("[data-ontology-object-error]");
    await err.waitFor({ timeout: 10000 });
    if (!/结束日期不能早于开始日期/.test(await err.innerText())) errors.push(`[09] 验证规则提示不对：${await err.innerText()}`);
    await allViewports("15-对象-验证规则拦下");
    await dlg.locator('input[type="date"]').nth(0).fill("2026-11-01");
    await dlg.locator('input[type="date"]').nth(1).fill("2026-11-11");
    await page.locator("[data-ontology-object-save]").click();
    await page.locator("[data-ontology-object-drawer]").waitFor({ timeout: 10000 });
    await page.waitForTimeout(800);
    await allViewports("16-对象抽屉-双11");
  });

  await journey("10 关联广告活动：搜「双11」全选 14 个", async () => {
    await page.locator('[data-ontology-add-link="initiative_campaigns"]').click();
    await page.locator("[data-ontology-link-picker]").waitFor();
    await page.locator("[data-ontology-link-picker] input").first().fill("双11");
    await page.locator("[data-ontology-pick]").first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "全选当前结果" }).click();
    await allViewports("17-关联选择器-已选");
    await page.locator("[data-ontology-link-save]").click();
    await page.locator("[data-ontology-link-picker]").waitFor({ state: "detached", timeout: 30000 });
    await page.waitForTimeout(1500);
    const txt = await page.locator('[data-ontology-relation="initiative_campaigns"]').first().innerText();
    if (!/14/.test(txt)) errors.push(`[10] 关联后没显示 14 个：${txt.slice(0, 80)}`);
    await allViewports("18-对象抽屉-已关联14个", async () => page.locator("[data-ontology-object-related]").scrollIntoViewIfNeeded());
    // 在图上查看：数据视图从「双 11」出发——14 个广告活动、按它的期间算的关键指标
    await page.locator("[data-ontology-view-on-map]").click();
    await page.waitForURL(/tab=links.*oid=/, { timeout: 5000 });
    notes.push(`在图上查看：${page.url().split("#")[1]}`);
    const group = page.locator('[data-ontology-data-view-group="initiative_campaigns"]');
    await group.waitFor({ timeout: 30000 });
    if (!/包含 14 个广告活动/.test(await group.innerText())) errors.push(`[10] 数据视图没写「包含 14 个广告活动」：${(await group.innerText()).slice(0, 80)}`);
    const tile = page.locator('[data-ontology-data-view-metric="platform_roas"]');
    await tile.waitFor({ timeout: 10000 });
    await page.waitForFunction(() => !document.querySelector('[data-ontology-data-view-metrics] [data-slot="skeleton"], [data-ontology-data-view-metrics] .animate-pulse'), null, { timeout: 30000 }).catch(() => {});
    const tiles = (await page.locator("[data-ontology-data-view-metrics]").innerText()).replace(/\s+/g, " ");
    notes.push(`数据视图关键指标：${tiles}`);
    if (!/2026-11-01 ~ 2026-11-11/.test(await page.locator("[data-ontology-data-view-root]").innerText())) errors.push("[10] 数据视图没按「双 11」的期间算");
    if (!/ROAS（平台口径） \d/.test(tiles) || /这次没算出来/.test(tiles)) errors.push(`[10] 数据视图的关键指标没算出来：${tiles}`);
    await allViewports("18b-数据视图-双11");
    await page.goBack();
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    const rows = await ok("GET", "/ontology/objects/marketing_initiative?limit=10");
    d11 = (rows.rows ?? rows.objects ?? []).find((r) => r.name === "双 11")?._oid ?? "";
    if (!d11) throw new Error("没找到「双 11」：" + JSON.stringify(rows).slice(0, 200));
  });

  await step("10b 验证规则：一个营销活动关联到第 51 个广告活动被拒绝", async () => {
    const d12 = await ok("POST", "/ontology/objects/marketing_initiative", { value: { code: "d12", name: "双 12", start_date: "2026-12-01", end_date: "2026-12-12" } });
    const oid = d12._oid ?? d12.object?._oid;
    const ws = await page.evaluate(() => localStorage.getItem("kumi-workspace"));
    for (let i = 1; i <= 50; i++) await ok("POST", "/ontology/links", { link: "initiative_campaigns", fromId: oid, toId: objectId(ws, "campaign", `meta|x${i}`) });
    const r = await api("POST", "/ontology/links", { link: "initiative_campaigns", fromId: oid, toId: objectId(ws, "campaign", "meta|x51") });
    if (r.status < 400 || !/最多包含 50 个广告活动/.test(JSON.stringify(r.body))) errors.push(`[10b] 第 51 个没被拒绝：${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    else notes.push(`第 51 个被拒绝：${r.status} ${r.body.error ?? r.body.message}`);
  });

  await step("10c 对象：每日花费按日期（表头吸顶）", async () => {
    await page.goto(base + "/#/ontology/core?tab=objects&type=ad_spend_daily");
    await page.locator("[data-ontology-objects]").waitFor();
    await page.getByRole("combobox", { name: "日期范围" }).click();
    await page.getByRole("option", { name: "自定义" }).click();
    await page.locator('[data-ontology-objects] input[type="date"]').nth(0).fill(PERIOD.from);
    await page.locator('[data-ontology-objects] input[type="date"]').nth(1).fill(PERIOD.to);
    await page.locator("[data-ontology-object-row]").first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      await stickyHead(`每日花费 ${v.name}`);
    }
    await allViewports("19-对象-每日花费");
  });

  await journey("11 Agent 编辑页：能力 → 本体，绑定公共本体、勾选「改预算」，保存并发布", async () => {
    await page.goto(base + `/#/agents/${setup.analystId}?tab=capabilities`);
    await page.reload();
    const btn = page.getByRole("button", { name: "选择本体" });
    await btn.waitFor({ timeout: 15000 });
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    const dlg = page.getByRole("dialog");
    await dlg.getByRole("checkbox").first().click();
    if ((await dlg.getByRole("checkbox").first().getAttribute("aria-checked")) !== "true" && !(await dlg.getByRole("checkbox").first().isChecked())) throw new Error("没选上公共本体");
    await allViewports("20-Agent-选择本体");
    await dlg.getByRole("button", { name: "完成" }).click();
    await page.locator("[data-ontology-list]").waitFor();
    const actions = page.locator("[data-ontology-actions]");
    await actions.getByText("改预算").first().waitFor({ timeout: 10000 });
    await actions.getByText("改预算").first().click();
    await actions.scrollIntoViewIfNeeded();
    await allViewports("21-Agent-本体与动作", async () => page.locator("[data-ontology-list]").scrollIntoViewIfNeeded());
    await page.getByLabel("编辑器页头").getByRole("button", { name: "保存", exact: true }).click();
    await page.getByLabel("未保存的更改").waitFor({ state: "detached", timeout: 10000 });
    await page.getByLabel("编辑器页头").getByRole("button", { name: "发布", exact: true }).click();
    const confirm = page.getByRole("alertdialog");
    await confirm.waitFor({ timeout: 5000 });
    await confirm.getByRole("button", { name: "发布", exact: true }).click();
    await page.getByText("已发布「投放分析」").first().waitFor({ timeout: 10000 });
    const agent = await ok("GET", `/resources/${setup.analystId}`);
    const ont = agent.data?.ontology ?? agent.ontology;
    if (!ont?.ids?.length || !ont.actions?.includes("set_budget")) errors.push(`[11] Agent 配置里没有绑定本体或动作：${JSON.stringify(ont)}`);
  });

  let askSid = "";
  let askRun = "";
  await journey("12 会话：问「双 11 各渠道 ROAS（平台口径）」→ 卡片口径出处、核对通过", async () => {
    await page.goto(base + `/#/?agent=${setup.analystId}`);
    await page.reload();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.fill("双 11 各渠道 ROAS（平台口径）");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    askSid = page.url().split("#/c/")[1].split(/[/?]/)[0];
    await page.getByText("选的是营销活动「双 11」", { exact: false }).first().waitFor({ timeout: 60000 });
    const s = await ok("GET", `/sessions/${askSid}`);
    askRun = s.session?.lastRunId ?? s.runs?.at?.(-1)?.id ?? "";
    const card = page.locator("[data-card]").first();
    await card.waitFor({ timeout: 15000 });
    if (await card.getByText("这些数字没有找到出处").count()) errors.push("[12] 卡片降级为文字（数字没核对上）");
    const src = await card.locator("[data-card-source]").first().innerText();
    notes.push(`卡片来源：${src}`);
    if (!/ROAS（平台口径） · 平台口径 v1 · 实时 · 含 Meta、Google Ads/.test(src)) errors.push(`[12] 来源没写口径：${src}`);
    for (const label of ["Meta ROAS（平台口径）", "Google Ads ROAS（平台口径）"]) if (!(await card.getByText(label).count())) errors.push(`[12] 卡片里没有「${label}」`);
    const transcript = await page.locator("[data-transcript]").innerText();
    const found = /查找了「双 11」· 营销活动「双 11」/.test(transcript);
    const computed = /计算了 ROAS/.test(transcript);
    notes.push(`步骤名：${transcript.split("\n").filter((l) => /查找了|计算了/.test(l)).join(" | ")}`);
    if (!found) errors.push("[12] 没有步骤「查找了「双 11」· 营销活动「双 11」」");
    if (!computed) errors.push("[12] 没有步骤「计算了 ROAS…」");
    // 模型拿到了本体摘要和读工具
    const req = bodies.find((b) => (b.tools ?? []).some((t) => t.function.name === "compute_metric"));
    if (!req) errors.push("[12] 模型没拿到 compute_metric");
    else if (!JSON.stringify(req.messages[0]).includes("<ontology")) errors.push("[12] 系统提示词里没有 <ontology> 摘要");
    await card.scrollIntoViewIfNeeded();
    await convoViewports("22-会话-卡片", async () => page.locator("[data-card]").first().scrollIntoViewIfNeeded());
  });

  await journey("13 点卡片「来源：」：只读的指标抽屉（口径、不试算），查看步骤", async () => {
    await page.locator("[data-card] [data-card-source='metric']").first().click();
    const drawer = page.locator('[data-ontology-metric-drawer="platform_roas"]');
    await drawer.waitFor({ timeout: 10000 });
    if (await page.locator("[data-ontology-try]").count()) errors.push("[13] 卡片打开的指标抽屉里不该有试算");
    const f13 = await page.locator("[data-ontology-metric-formula]").innerText().catch(() => "");
    if (!/转化价值（平台自报） ÷ 花费/.test(f13)) errors.push(`[13] 卡片打开的指标抽屉没写公式句：${f13}`);
    await allViewports("23-会话-来源-指标抽屉");
    await page.getByRole("button", { name: "查看步骤" }).click();
    await drawer.waitFor({ state: "detached", timeout: 5000 });
  });

  // 单一主助手 S1-3 / S1-2：首页 ?agent= 是预先 @ 它，会话属于 Kumi（页头是 Kumi，行上没有本体列表）；
  // 用了哪套本体、哪个版本写在回答上方的「用到：」一行
  await journey("14 会话属于 Kumi；回答上方「用到：」写本体与版本", async () => {
    // Kumi 会话的页头只有一个 Kumi 标志（一致性审查附录 A-2），名字在 title 里
    const whoEl = page.locator("[data-session-agent]").first();
    const who = (await whoEl.getAttribute("title")) || (await whoEl.innerText());
    if (!/Kumi/.test(who)) errors.push(`[14] 首页 @ 投放分析发起的会话应属于 Kumi：${who}`);
    const line = page.locator("[data-sources-line]").first();
    await line.waitFor({ timeout: 10000 });
    const t = await line.innerText();
    if (!/公共本体/.test(t)) errors.push(`[14] 「用到：」没写公共本体：${t}`);
    // 版本写在来源面板里（点本体那一项展开）
    await line.locator('[data-source-chip="ontology"]').first().click();
    const item = line.locator('[data-sources-panel] [data-source="ontology"]').first();
    await item.waitFor({ timeout: 5000 });
    const it = await item.innerText();
    notes.push(`用到：${t.replace(/\s+/g, " ")}；来源面板：${it.replace(/\s+/g, " ")}`);
    if (!/公共本体/.test(it) || !/v1/.test(it)) errors.push(`[14] 来源面板没写「公共本体」与 v1：${it}`);
    await shot("24-会话-用到本体");
  });
  // 门槛 B01 / B06 只看到这里为止的问题（14 及它依赖的前面各步）；后面三语术语页等无关失败不连带这两行
  errorsAtSources = errors.length;

  await journey("15 动作：改「双 11」预算 → 确认卡 → 确认后写入", async () => {
    await page.goto(base + `/#/?agent=${setup.analystId}`);
    await page.reload();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 10000 });
    await box.fill("把双 11 的预算改成 6000");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    const approval = page.locator("[data-approval]").first();
    await approval.waitFor({ timeout: 30000 });
    const text = await approval.innerText();
    notes.push(`确认卡：${text.replace(/\s+/g, " ").slice(0, 120)}`);
    if (!/6000|6,000/.test(text)) errors.push(`[15] 确认卡里没有新预算：${text.slice(0, 200)}`);
    const before = await ok("GET", `/ontology/objects/marketing_initiative/${encodeURIComponent(d11)}`);
    if (Number(before.budget ?? before.value?.budget) === 6000) errors.push("[15] 还没确认就写入了");
    await convoViewports("25-会话-动作确认卡", async () => approval.scrollIntoViewIfNeeded());
    await approval.getByRole("button", { name: "允许执行" }).click();
    await page.getByText("已把营销活动「双 11」的预算改成 6000", { exact: false }).first().waitFor({ timeout: 30000 });
    const after = await ok("GET", `/ontology/objects/marketing_initiative/${encodeURIComponent(d11)}`);
    const budget = Number(after.budget ?? after.value?.budget ?? after.object?.budget);
    if (budget !== 6000) errors.push(`[15] 确认后预算没写成 6000：${JSON.stringify(after).slice(0, 200)}`);
    await shot("26-会话-动作已执行");
  });

  await journey("16 评估：指标口径一致的比例 100%", async () => {
    let runId = askRun;
    if (!runId) {
      const s = await ok("GET", `/sessions/${askSid}`);
      runId = (s.messages ?? []).map((m) => m.runId).filter(Boolean).at(-1);
    }
    if (!runId) throw new Error("找不到会话的运行 id");
    const ev = await ok("POST", "/evals/runs", { kind: "records", agentId: setup.analystId, runIds: [runId], metrics: [{ id: "metric_consistency", key: "metric_consistency", threshold: 0.9 }] });
    for (let i = 0; i < 300; i++) {
      if ((await ok("GET", `/evals/runs/${ev.id}`)).status === "completed") break;
      await page.waitForTimeout(200);
    }
    await page.goto(base + `/#/evals?agent=${setup.analystId}`);
    await page.reload();
    const region = page.getByRole("region", { name: "指标口径一致的比例" });
    await region.waitFor({ timeout: 15000 });
    await region.getByText("100%").first().waitFor({ timeout: 5000 });
    await allViewports("27-评估-指标口径一致", async () => region.scrollIntoViewIfNeeded());
  });

  // =========================== en / ja：总览、公共本体页、指标抽屉、会话卡片 ===========================
  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    await page.goto(base + "/#/ontology");
    await page.reload();
    await page.waitForTimeout(1000);
    await step("总览", async () => {
      await page.locator("[data-ontology-core-card]").waitFor({ timeout: 10000 });
      await allViewports("L1-总览");
    });
    await step("公共本体页（概览、关系图）", async () => {
      await page.goto(base + "/#/ontology/core");
      await page.locator("[data-ontology-menu]").waitFor({ timeout: 10000 });
      await allViewports("L2-公共本体-概览");
      // 本体设置抽屉（计划 M1-12）：概览「设置」一节打开
      await page.locator("[data-ontology-settings-open]").click();
      await page.locator("[data-ontology-settings]").waitFor({ timeout: 5000 });
      await allViewports("L2b-本体设置");
      await page.keyboard.press("Escape");
      await page.locator("[data-ontology-settings]").waitFor({ state: "detached", timeout: 5000 });
      await page.locator('[data-ontology-tab="links"]').click();
      await page.locator("[data-ontology-graph]").waitFor();
      await allViewports("L3-公共本体-关系图", async (v) => {
        if (v.width < 768) {
          const radio = page.getByRole("radio").first();
          if (await radio.count()) await radio.click();
          await page.waitForTimeout(200);
        }
        await page.locator(`[aria-label="${T("适配", "Fit to view", "全体を表示")}"]`).click();
        await page.waitForTimeout(150);
        // 连线短句不把中文关系名拼进英文模板；来源图例（组名 · 平台）不截断
        const r = await page.evaluate(() => ({
          edges: [...document.querySelectorAll("[data-ontology-edge] tspan")].map((x) => x.textContent ?? ""),
          sources: [...document.querySelectorAll("[data-ontology-map-source]")].map((x) => x.textContent ?? ""),
        }));
        if (LANG === "en") for (const e of r.edges) if (/[぀-ヿ㐀-鿿]/.test(e)) errors.push(`[en L3 ${v.name}] 连线短句里有中文：${e}`);
        if (r.sources.length !== 4) errors.push(`[${LANG} L3 ${v.name}] 来源图例应有 4 组：${r.sources.join(" | ")}`);
        for (const x of r.sources) if (x.endsWith("…")) errors.push(`[${LANG} L3 ${v.name}] 来源图例被截断：${x}`);
      });
    });
    await step("指标抽屉与试算", async () => {
      await page.locator('[data-ontology-tab="metrics"]').click();
      await page.locator('[data-ontology-metric="platform_roas"]').click();
      await page.locator("[data-ontology-metric-drawer]").waitFor();
      const dlg = page.locator('[role="dialog"]');
      await dlg.getByRole("combobox", { name: T("期间", "Period", "期間") }).click();
      await page.getByRole("option", { name: T("自定义", "Custom", "カスタム") }).click();
      await dlg.locator('input[type="date"]').nth(0).fill(PERIOD.from);
      await dlg.locator('input[type="date"]').nth(1).fill(PERIOD.to);
      await page.locator("[data-ontology-try-run]").click();
      await page.locator("[data-ontology-try-result]").waitFor({ timeout: 30000 });
      await allViewports("L4-指标抽屉-试算", async () => page.locator("[data-ontology-try-result]").scrollIntoViewIfNeeded());
      await page.keyboard.press("Escape");
    });
    await step("会话卡片", async () => {
      await page.goto(base + `/#/c/${askSid}`);
      await page.reload();
      const card = page.locator("[data-card]").first();
      await card.waitFor({ timeout: 15000 });
      const src = await card.locator("[data-card-source]").first().innerText();
      notes.push(`${lang} 卡片来源：${src}`);
      if (lang === "en" && !/Platform-reported v1 · Live · includes Meta, Google Ads/.test(src)) errors.push(`[en 会话卡片] 来源没按英文写口径：${src}`);
      await convoViewports("L5-会话-卡片", async () => page.locator("[data-card]").first().scrollIntoViewIfNeeded());
      await card.locator("[data-card-source='metric']").first().click();
      await page.locator('[data-ontology-metric-drawer="platform_roas"]').waitFor({ timeout: 10000 });
      await allViewports("L6-会话-来源-指标抽屉");
      await page.keyboard.press("Escape");
    });
    await step("模板起步的工作空间：概览「数据接入」与模板对话框", async () => {
      await useWorkspace(setup.templateWorkspaceId);
      await page.goto(base + "/#/ontology/core");
      await page.locator("[data-ontology-data-access]").waitFor({ timeout: 15000 });
      await allViewports("L7-模板-概览-数据接入");
      await page.locator("[data-ontology-menu]").click();
      await page.getByRole("menuitem", { name: T("用营销起步模板开始", "Start with a marketing starter template", "マーケティング スターターテンプレートで始める") }).click();
      await templateDialog.waitFor({ timeout: 10000 });
      await platformRow("ga4").waitFor({ timeout: 10000 });
      await allViewports("L8-模板对话框");
      await page.keyboard.press("Escape");
      await useWorkspace(setup.workspaceId);
    });
  }

  // =========================== 三语术语页（docs/research/2026-10-11-ontology-terminology.md）===========================
  // 本体总览、新建场景本体、类型页签与抽屉、关系表、规则与指令：新词在、旧词不在
  let termScenarioId = "";
  const OLD = { zh: /共享核心|核心类型|复用核心|人工维护|业务地图|也叫|约束|实例/, en: /Shared core|shared core|Link types|Constraints|Guidance|Also called/, ja: /共有コア|コアのタイプ|制約|ガイダンス|別名/ };
  const noOld = async (where) => {
    const text = await page.locator("main").innerText().catch(() => "");
    const dlg = await page.locator('[role="dialog"]').allInnerTexts().catch(() => []);
    // 页签「约束与说明」是已确认的叫法（b64b12a0，copy-style 第 4 节）：只抹掉这个页签名本身，别处单独的「约束 / Constraints / 制約」照样算旧词
    const m = (text + "\n" + dlg.join("\n")).replace(/约束与说明|Constraints & guidance|制約と指示/g, "").match(OLD[LANG]);
    if (m) errors.push(`[${LANG} 术语 ${where}] 还有旧词「${m[0]}」`);
  };
  for (const lang of ["zh", "en", "ja"]) {
    LANG = lang;
    await page.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, lang);
    await step("术语：本体总览与新建场景本体", async () => {
      await page.goto(base + "/#/ontology");
      await page.reload();
      await page.locator("[data-ontology-core-card]").waitFor({ timeout: 10000 });
      await noOld("总览");
      await allViewports("TERM1-本体总览");
      // 「新建场景本体」交给 Kumi（回首页、输入框里预选「搭本体」标签，占位写怎么开口）；填名称的对话框改由「手动新建」打开
      await page.getByRole("button", { name: T("新建场景本体", "New scenario ontology", "シナリオ別オントロジーを作成") }).first().click();
      const chip = page.locator('[data-composer-chip="build"][data-build-capability="ontology"]');
      await chip.waitFor({ timeout: 5000 });
      const label = (await chip.innerText()).trim();
      // 标签与入口按钮同一组动词（b64b12a0）：「新建场景本体」
      if (label !== T("新建场景本体", "New scenario ontology", "シナリオ別オントロジーを作成")) errors.push(`[${LANG} 术语] 搭建标签不对：${label}`);
      const ph = await page.locator("textarea[data-composer]").getAttribute("placeholder");
      if (ph !== T("告诉 Kumi 你要分析什么，它会一步步问你", "Tell Kumi what you want to analyze — it will walk you through it", "分析したいことを伝えてください")) errors.push(`[${LANG} 术语] 选了搭本体时占位不对：${ph}`);
      await allViewports("TERM2-新建场景本体-首页搭建标签");
      await chip.locator("button").click();
      await page.goto(base + "/#/ontology");
      await page.locator("[data-ontology-scenario-manual]").click();
      await page.locator('[role="dialog"]').waitFor({ timeout: 5000 });
      await noOld("手动新建场景本体");
      await allViewports("TERM2-手动新建场景本体");
      await page.keyboard.press("Escape");
    });
    await step("术语：类型、关系、约束与说明", async () => {
      await page.goto(base + "/#/ontology/core");
      await page.locator("[data-ontology-menu]").waitFor({ timeout: 10000 });
      await page.locator('[data-ontology-tab="types"]').click();
      await page.locator("[data-ontology-type]").first().waitFor({ timeout: 10000 });
      await noOld("类型页签");
      await allViewports("TERM3-类型页签");
      await page.locator("[data-ontology-type]").first().click();
      await page.locator("[data-ontology-type-drawer]").waitFor({ timeout: 10000 });
      await noOld("类型抽屉");
      await allViewports("TERM4-类型抽屉");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      await page.locator('[data-ontology-tab="links"]').click();
      await page.getByRole("radio", { name: T("表", "Table", "表") }).click();
      await noOld("关系");
      await allViewports("TERM5-关系");
      const tab = await page.locator('[data-ontology-tab="constraints"]').innerText();
      if (!tab.trim().startsWith(T("约束与说明", "Constraints & guidance", "制約と指示"))) errors.push(`[${LANG} 术语] 页签名不对：${tab}`);
      await page.locator('[data-ontology-tab="constraints"]').click();
      await page.locator('[aria-label="' + T("验证规则", "Validation rules", "入力規則") + '"]').first().waitFor({ timeout: 10000 });
      await noOld("约束与说明");
      await allViewports("TERM6-验证规则");
      await allViewports("TERM7-AI指令", async () => page.getByRole("heading", { name: T("AI 指令", "AI instructions", "AI 指示") }).first().scrollIntoViewIfNeeded().catch(() => {}));
    });
    // 走查 11 X3：只引用公共类型的场景本体，页头计数、指标页签（「公共本体」标记）都算上引用的类型
    await step("术语：场景本体页（引用公共类型）", async () => {
      if (!termScenarioId) {
        const pub = (await ok("GET", "/ontology/core")).data.published;
        const uses = (pub?.types ?? []).map((x) => x.name);
        if (!uses.length) throw new Error("公共本体还没有已发布的类型");
        termScenarioId = (await ok("POST", "/ontology/scenarios", { name: "大促复盘", slug: "term_review", uses })).id;
      }
      await page.goto(base + `/#/ontology/${termScenarioId}`);
      await page.locator("[data-ontology-menu]").waitFor({ timeout: 10000 });
      await noOld("场景本体概览");
      await allViewports("TERM9-场景本体-概览");
      await page.locator('[data-ontology-tab="metrics"]').click();
      await page.waitForTimeout(500);
      const metrics = await page.locator("main").innerText();
      if (!metrics.includes(T("公共本体", "Shared ontology", "共通オントロジー"))) errors.push(`[${LANG} 术语 场景指标] 引用类型上的公共本体指标没有「公共本体」标记`);
      await noOld("场景本体指标");
      await allViewports("TERM10-场景本体-指标");
    });
    await step("术语：发布对话框（?open=publish）", async () => {
      await page.goto(base + "/#/ontology");
      await page.locator("[data-ontology-core-card]").waitFor({ timeout: 10000 });
      await page.goto(base + "/#/ontology/core?open=publish");
      await page.locator("[data-ontology-publish-headline]").waitFor({ timeout: 30000 });
      await noOld("发布对话框");
      // 发布检查的问题句里插着用户写的类型名（中文），英文的汉字检查不适用：只截图
      for (const v of VIEWPORTS) {
        await page.setViewportSize({ width: v.width, height: v.height });
        await page.waitForTimeout(300);
        await shot(`TERM8-发布对话框-${v.name}`);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press("Escape");
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(fixtureDir, { recursive: true, force: true });
}

// 服务器日志里不能有未打码的邮箱（所有者自己的登录邮箱除外）
if (/buyer@example\.com/.test(logs)) errors.push("[日志] 服务器日志里有未打码的邮箱 buyer@example.com");

console.log(`第一次使用旅程 ${journeySteps} 步；截图 ${shots} 张，几何检查 ${checks} 组：${out}`);
// 门槛逐行结果（scripts/release-gate.mjs 按 `GATE <行号>` 判，不受同一脚本里别的行影响）：B01「用到」写本体与版本、B06 点开出处到原处
{
  const upTo = errorsAtSources < 0 ? errors : errors.slice(0, errorsAtSources);
  const why = errorsAtSources < 0 ? "没走到「14 用到：本体与版本」" : upTo.join("；");
  for (const row of ["B01", "B06"]) console.log(`GATE ${row} ${errorsAtSources >= 0 && !upTo.length ? "PASS" : "FAIL"} ${errorsAtSources >= 0 && !upTo.length ? "14 会话属于 Kumi；回答上方「用到：」写本体与版本，来源面板到本体版本" : why.slice(0, 500)}`);
}
for (const n of notes) console.log("  · " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  - " + e);
  process.exit(1);
}
console.log("全部通过");
process.exit(0);
