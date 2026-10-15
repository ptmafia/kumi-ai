// 界面全量扫描（/tmp/stab-ui/report.md）第三批修复的走查：生产构建 + 随机端口 + 门槛种子 + 脚本模型，用真浏览器量几何、按键、计时。
//   I1 420 宽保存后的提示不压吸底「保存」、点得到；I2 768 宽 Agent 编辑页页头不溢出（中英日），1280 带文字、420 收进 ⋯；
//   I3 ⌘K 搜得到资产与本体（含「规模 40」工作空间：40 个本体、80+ 类型时只列前几个）；I4 第一个 Tab 是「跳到主内容」、侧栏会话只占一个 Tab 位；
//   I5 动作评审人写名字、审计对象列不露 id；I6 start_review 对不能评审的卡片不弹确认卡；I7 命中区（伪元素）≥ 32px，并抽样真实命中测试；
//   M1 查看者不请求 /ontology/imports；M2 没权限的设置页签说明原因；M3 非所有者看不到模型连接地址；M4 截断的文字都有全文提示；
//   M5 评审单加载失败有「重试」、点了能恢复；M6 ⌘K 不叠在确认框上；M8 动作条件不露 paused；M14 首页发送、「+ → 新建应用」的反应时间。
// 截图：/tmp/kumi-stabc3/walk/（STAB_OUT 可改）。用法：npm run build && node --import tsx scripts/stab-c3-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.STAB_OUT || "/tmp/kumi-stabc3/walk";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const runChild = (args, env) =>
  new Promise((res) => {
    const c = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};

const TABLE_CARD = { type: "table", title: "各渠道投放明细", data: { columns: [{ key: "ch", label: "渠道", type: "text" }, { key: "x", label: "花费", type: "number" }], rows: [{ ch: "Meta", x: 100 }] } };
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (/标题|title|タイトル/i.test(i.system.slice(0, 300)) && !i.tools.length) return { text: "走查会话" };
  const n = i.toolResults.length;
  if (i.lastUser.includes("[评审表格]")) {
    if (n === 0) return { calls: [{ id: "c_tbl", name: "show_card", args: TABLE_CARD }] };
    if (n === 1) return { calls: [{ id: "c_sr", name: "start_review", args: { stepId: "c_tbl", reviewerIds: ["王主管"] } }] };
    return { text: "这张表格不能评审，我换一种做法。" };
  }
  return { text: "好的，收到。" };
});
const fake = await startGateFakePlatforms();
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const errors = [];
const notes = [];
const procs = [];
let browser;
const check = (cond, msg) => {
  if (!cond) errors.push(msg);
};

/** 页面里：可交互元素的命中区（元素与它绝对定位的 ::before / ::after 取大）小于 32px 的；行内文字链接、隐藏的原生控件、被 label 包住的原生单选 / 复选不算 */
function smallHits() {
  const vis = (el) => {
    if (el.closest("[aria-hidden=true],.sr-only,[hidden],template")) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };
  const size = (el) => {
    const r = el.getBoundingClientRect();
    let w = r.width;
    let h = r.height;
    for (const pe of ["::before", "::after"]) {
      const cs = getComputedStyle(el, pe);
      if (!cs.content || cs.content === "none" || cs.content === "normal" || cs.position !== "absolute") continue;
      w = Math.max(w, parseFloat(cs.width) || 0);
      h = Math.max(h, parseFloat(cs.height) || 0);
    }
    return { w, h };
  };
  const out = [];
  const sel = "button, a[href], input:not([type=hidden]), select, [role=button], [role=tab], [role=menuitem], [role=checkbox], [role=switch], [role=radio], [tabindex]:not([tabindex='-1'])";
  for (const el of document.querySelectorAll(sel)) {
    if (!vis(el) || el.closest("iframe")) continue;
    if (el.tagName === "A" && getComputedStyle(el).display === "inline") continue;
    if (el.tagName === "INPUT" && ["checkbox", "radio", "file"].includes(el.type) && (el.closest("label") || Number(getComputedStyle(el).opacity) === 0)) continue;
    if (el.tagName === "INPUT" && !["checkbox", "radio", "file", "button", "submit"].includes(el.type)) continue;
    const s = size(el);
    if (s.w < 31.5 || s.h < 31.5) out.push(`${el.tagName.toLowerCase()}「${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}」${Math.round(s.w)}×${Math.round(s.h)}`);
  }
  return out;
}
/** 真实命中：视觉小于 32px 的可点元素，在中心上下左右 15px 处点下去是不是还落在它身上（落在别的可点元素上的算邻居，不算失败） */
function clippedHits() {
  const bad = [];
  for (const el of document.querySelectorAll("button, [role=button], [role=tab], [role=radio], [role=switch]")) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.width >= 32 && r.height >= 32 || el.closest("[aria-hidden=true],.sr-only,iframe") || el.disabled) continue;
    if (r.top < 20 || r.bottom > innerHeight - 20 || r.left < 20 || r.right > innerWidth - 20) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    for (const [dx, dy] of [[0, -15], [0, 15], [-15, 0], [15, 0]]) {
      if ((dx === 0 && r.height >= 32) || (dy === 0 && r.width >= 32)) continue;
      const top = document.elementFromPoint(cx + dx, cy + dy);
      if (!top || top === el || el.contains(top)) continue;
      if (top.closest("button, a[href], input, [role=button], [role=tab], [role=radio], [role=switch], [role=menuitem], [role=option], textarea, label")) continue;
      bad.push(`${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 20)} @${dx},${dy} → ${top.tagName.toLowerCase()}.${String(top.className).split(" ").slice(0, 2).join(".")}`);
      break;
    }
  }
  return bad;
}
/** 截断了又没有全文提示（title / aria-label / 外层 title）的文字 */
function clippedText() {
  const bad = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("iframe,svg,.sr-only,[aria-hidden=true]") || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "inline" || cs.display === "none") continue;
    const h = el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && cs.overflowX !== "visible";
    const v = el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 && (cs.overflowY === "hidden" || cs.overflowY === "clip") && cs.webkitLineClamp !== "none";
    if (!h && !v) continue;
    if (el.getAttribute("title") || el.closest("[title]") || el.getAttribute("aria-label")) continue;
    bad.push(`「${el.textContent.trim().slice(0, 30)}」`);
  }
  return bad;
}

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-stabc3-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  const seed = lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(proc);
  let logs = "";
  proc.stdout.on("data", (d) => (logs = (logs + d).slice(-40000)));
  proc.stderr.on("data", (d) => (logs = (logs + d).slice(-40000)));
  for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
  const ws = prep.workspaceId;
  const cookieOf = async (email, password) => {
    const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password }) });
    if (r.status >= 400) throw new Error(`登录失败 ${email}：` + (await r.text()));
    return r.headers.get("set-cookie").split(";")[0];
  };
  const cookies = { owner: await cookieOf(EMAIL, PASSWORD) };
  for (const role of ["editor", "member", "viewer"]) cookies[role] = await cookieOf(seed.users[role].email, seed.users[role].password);
  const api = async (role, method, path, body, w = ws) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: cookies[role], "x-workspace-id": w }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  for (const role of Object.keys(cookies)) await api(role, "PATCH", "/auth/locale", { locale: "zh" });
  // Agent 编辑页要一个能编辑的 Agent：名字长一点，页头更容易挤
  const agent = await api("owner", "POST", "/resources", { kind: "agent", name: "走查 · 渠道投放周报与预算调整助手", data: { prompt: "整理渠道投放周报。", status: "draft" } });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (role, width, hash, o = {}) => {
    const ctx = await browser.newContext({ viewport: { width, height: o.height ?? 860 }, locale: { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[o.locale ?? "zh"] });
    await ctx.addCookies([{ name: cookies[role].split("=")[0], value: cookies[role].split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), o.ws ?? ws);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误 ${role} ${width} ${hash}] ${e}`));
    const http = [];
    page.on("response", (r) => r.status() >= 400 && http.push(`${r.status()} ${r.request().method()} ${r.url().replace(base, "")}`));
    await page.goto(`${base}/${hash}`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await sleep(o.settle ?? 600);
    return { page, ctx, http };
  };
  const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });

  // ---- I7 / M4：命中区与截断（所有者、zh、1280 与 420）
  const ROUTES = ["#/", "#/sessions", "#/assets", "#/automations", "#/apps", `#/agents/${agent.id}`, "#/ontology/core", "#/ontology/core?tab=actions", "#/ontology/core?tab=types", "#/ontology/core?tab=links", "#/settings/models", "#/settings/members", "#/settings/assistant", "#/settings/audit", "#/connections/integrations"];
  let clippedHitTotal = 0;
  for (const width of [1280, 420]) {
    for (const hash of ROUTES) {
      const { page, ctx } = await open("owner", width, hash);
      const small = await page.evaluate(smallHits);
      check(small.length === 0, `[I7 ${width} ${hash}] 命中区小于 32px：${small.slice(0, 6).join(" ; ")}`);
      const clip = await page.evaluate(clippedHits);
      clippedHitTotal += clip.length;
      if (clip.length) notes.push(`[I7 真实命中 ${width} ${hash}] 撑出去的命中区被盖住 / 裁掉：${clip.slice(0, 4).join(" ; ")}`);
      const text = await page.evaluate(clippedText);
      check(text.length === 0, `[M4 ${width} ${hash}] 截断没有全文提示：${text.slice(0, 5).join(" ")}`);
      if (hash === "#/" || hash === "#/assets") await shot(page, `i7-${width}-${hash === "#/" ? "home" : "assets"}`);
      await ctx.close();
    }
  }
  notes.push(`[I7] 真实命中测试里被盖住 / 裁掉的点：${clippedHitTotal}`);

  // ---- I1：420 宽「Kumi 助手」保存后的提示不压吸底「保存」
  {
    const { page, ctx } = await open("owner", 420, "#/settings/assistant");
    const ta = page.locator("main textarea").first();
    const orig = await ta.inputValue();
    await ta.fill(orig + " 走查");
    const save = page.locator("[data-assistant-savebar] button", { hasText: /^保存$/ }).first();
    await save.click();
    await page.waitForSelector("[data-sonner-toast]", { timeout: 5000 });
    await ta.fill(orig);
    await sleep(400);
    const g = await page.evaluate(() => {
      const bar = document.querySelector("[data-assistant-savebar]").getBoundingClientRect();
      const toasts = [...document.querySelectorAll("[data-sonner-toast]")].map((t) => t.getBoundingClientRect());
      const b = [...document.querySelectorAll("[data-assistant-savebar] button")].find((x) => x.textContent.trim() === "保存").getBoundingClientRect();
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { overlap: toasts.some((t) => t.bottom > bar.top + 0.5 && t.top < bar.bottom && t.right > bar.left && t.left < bar.right), onToast: !!top?.closest("[data-sonner-toast]"), toasts: toasts.length };
    });
    check(g.toasts > 0, "[I1] 保存后没有提示");
    check(!g.overlap, "[I1] 420 宽保存后的提示压在吸底保存栏上");
    check(!g.onToast, "[I1] 「保存」按钮中心被提示盖住");
    await shot(page, "i1-420-toast-above-savebar");
    await save.click({ timeout: 3000 }).catch((e) => errors.push("[I1] 提示在时点不到「保存」：" + e.message.split("\n")[0]));
    await ctx.close();
  }

  // ---- I2：768 宽 Agent 编辑页页头（中英日），1280 带文字，420 收进 ⋯
  for (const locale of ["zh", "en", "ja"]) {
    await api("owner", "PATCH", "/auth/locale", { locale });
    for (const width of [768, 1024, 1280, 420]) {
      const { page, ctx } = await open("owner", width, `#/agents/${agent.id}`, { locale });
      await page.waitForSelector("header[data-slot=page-bar]");
      const g = await page.evaluate(() => {
        const h = document.querySelector("header[data-slot=page-bar]");
        const main = document.querySelector("main");
        const btns = [...h.querySelectorAll("button")].filter((b) => b.getClientRects().length && getComputedStyle(b).display !== "none");
        return {
          hScroll: h.scrollWidth - h.clientWidth,
          mainScroll: main.scrollWidth - main.clientWidth,
          out: btns.filter((b) => { const r = b.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).map((b) => b.getAttribute("aria-label") || b.textContent.trim()),
          labels: ["开始会话", "历史版本", "分享", "Start", "history", "Share", "履歴", "共有"].filter((s) => [...h.querySelectorAll("span")].some((x) => x.getClientRects().length && x.textContent.includes(s))),
          title: (() => { const t = h.querySelector("h1").getBoundingClientRect(); return Math.round(t.width); })(),
        };
      });
      check(g.hScroll <= 1 && g.mainScroll <= 1, `[I2 ${locale} ${width}] 页头 / 主区横向溢出 ${g.hScroll} / ${g.mainScroll}`);
      check(g.out.length === 0, `[I2 ${locale} ${width}] 页头按钮出了视口：${g.out.join("、")}`);
      check(g.title >= 80, `[I2 ${locale} ${width}] 名称被挤到 ${g.title}px`);
      if (width === 1280) check(g.labels.length >= 2, `[I2 ${locale} 1280] 宽屏应带文字，只看到 ${g.labels.join("、")}`);
      if (width === 768) check(g.labels.length === 0, `[I2 ${locale} 768] 中等宽度只留图标，却看到 ${g.labels.join("、")}`);
      if (width === 420) {
        await page.locator("header[data-slot=page-bar] button[aria-haspopup=menu]").last().click();
        await page.waitForSelector("[role=menu]");
        const items = await page.$$eval("[role=menu] [role=menuitem]", (els) => els.map((e) => e.textContent.trim()));
        check(items.some((x) => /历史版本|history|履歴/i.test(x)), `[I2 ${locale} 420] ⋯ 里没有「历史版本」：${items.join("、")}`);
        await page.keyboard.press("Escape");
      }
      if (width === 1024) {
        await page.locator("header[data-slot=page-bar] button[aria-haspopup=menu]").last().click();
        await page.waitForSelector("[role=menu]");
        const items = await page.$$eval("[role=menu] [role=menuitem]", (els) => els.map((e) => e.textContent.trim()));
        check(!items.some((x) => /历史版本|history|履歴/i.test(x)), `[I2 ${locale} 1024] 页头上已有「历史版本」，⋯ 里不该重复：${items.join("、")}`);
        await page.keyboard.press("Escape");
      }
      await shot(page, `i2-${locale}-${width}-agent-header`);
      await ctx.close();
    }
  }
  await api("owner", "PATCH", "/auth/locale", { locale: "zh" });

  // ---- I3：⌘K 搜资产与本体
  const cmdk = async (page, q) => {
    // 焦点在输入框里时 ⌘K 不抢（那里可能是编辑器自己的快捷键）：先移开
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Meta+k");
    await page.waitForSelector("[role=dialog] [role=combobox]");
    await page.keyboard.type(q);
    await page.waitForFunction(() => !document.querySelector("[role=dialog]")?.innerText.includes("正在搜索"), null, { timeout: 8000 }).catch(() => {});
    await sleep(300);
    return page.$$eval("[role=dialog] [role=option]", (els) => els.map((e) => e.textContent.trim().replace(/\s+/g, " ")));
  };
  {
    const { page, ctx } = await open("owner", 1280, "#/");
    const d11 = await cmdk(page, "双11");
    check(d11.some((x) => x.includes("双11复盘")), `[I3] 「双11」没找到资产「双11复盘」：${d11.join(" | ")}`);
    check(d11.some((x) => x.includes("双 11 投放")), `[I3] 「双11」没找到场景本体「双 11 投放」：${d11.join(" | ")}`);
    const groups = await page.$$eval("[role=dialog] [role=listbox] p", (els) => els.map((e) => e.textContent.trim()));
    check(groups.includes("本体") && groups.includes("资产库"), `[I3] 分组：${groups.join("、")}`);
    await shot(page, "i3-1280-cmdk-d11");
    await page.keyboard.press("Escape");
    const pts = await cmdk(page, "会员积分");
    check(pts[0]?.startsWith("会员积分"), `[I3] 「会员积分」第一项不是本体：${pts.join(" | ")}`);
    await page.keyboard.press("Escape");
    // 选中对象类型：打开「对象」页签并选中
    const typeRow = await cmdk(page, "广告活动");
    const idx = typeRow.findIndex((x) => x.includes("对象类型"));
    check(idx >= 0, `[I3] 「广告活动」没有对象类型结果：${typeRow.join(" | ")}`);
    if (idx >= 0) {
      await page.locator("[role=dialog] [role=option]").nth(idx).click();
      await page.waitForFunction(() => /tab=objects&type=/.test(location.hash), null, { timeout: 5000 }).catch(() => errors.push("[I3] 点对象类型没有打开「对象」页签"));
    }
    await ctx.close();
    // 规模 40：80 多个类型时只列前几个，搜得到场景
    const big = await open("owner", 1280, "#/", { ws: prep.scaleWorkspaceId });
    const many = await cmdk(big.page, "投放记录");
    check(many.filter((x) => x.includes("对象类型")).length <= 6 && many.some((x) => x.includes("投放记录")), `[I3 规模 40] 「投放记录」：${many.length} 项 ${many.slice(0, 8).join(" | ")}`);
    await big.page.keyboard.press("Escape");
    const ch = await cmdk(big.page, "渠道场景07");
    check(ch.some((x) => x.includes("渠道场景 07")), `[I3 规模 40] 「渠道场景07」没找到场景：${ch.slice(0, 6).join(" | ")}`);
    await shot(big.page, "i3-1280-cmdk-scale40");
    await big.page.keyboard.press("Escape");
    await big.ctx.close();
    // 查看者：看不到草稿里的类型，私有资产搜不到
    const v = await open("viewer", 1280, "#/");
    const priv = await cmdk(v.page, "年终述职");
    check(!priv.some((x) => x.includes("林夏 · 年终述职草稿")), `[I3 查看者] 搜到了别人的私有资产：${priv.join(" | ")}`);
    await v.ctx.close();
  }

  // ---- I4：键盘（侧栏「最近」要有几条会话）
  for (const name of ["走查 · 渠道周报", "走查 · 预算复盘", "走查 · 素材评审"]) {
    const s = await api("owner", "POST", "/sessions", {});
    await api("owner", "PATCH", `/sessions/${s.id}`, { name });
    const run = await api("owner", "POST", `/sessions/${s.id}/runs`, { input: "你好" });
    for (let i = 0; i < 50 && (await api("owner", "GET", `/runs/${run.runId}`)).status === "running"; i++) await sleep(100);
  }
  {
    const { page, ctx } = await open("owner", 1280, "#/assets");
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("Tab");
    await sleep(300); // 滑进来的过渡
    const first = await page.evaluate(() => {
      const a = document.activeElement;
      const r = a.getBoundingClientRect();
      return { skip: a.hasAttribute("data-skip-link"), visible: r.width > 20 && r.height > 20 && r.top >= 0, ring: a.matches(":focus-visible") && getComputedStyle(a).boxShadow !== "none", text: a.textContent.trim() };
    });
    check(first.skip && first.visible && first.ring, `[I4] 第一个 Tab 不是看得见的「跳到主内容」：${JSON.stringify(first)}`);
    await shot(page, "i4-1280-skip-link");
    await page.keyboard.press("Enter");
    check(await page.evaluate(() => document.activeElement?.id === "kumi-main"), "[I4] 回车后焦点没进主区");
    await page.keyboard.press("Tab");
    const next = await page.evaluate(() => ({ inMain: !!document.activeElement?.closest("main"), name: (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim().slice(0, 20) }));
    check(next.inMain, `[I4] 跳过后下一个 Tab 不在主区：${next.name}`);
    // 侧栏只占十几个 Tab 位（以前每条会话 2 个）：重新载入，从页面开头数
    await page.reload();
    await page.waitForLoadState("networkidle").catch(() => {});
    await sleep(600);
    let stops = 0;
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      const inMain = await page.evaluate(() => !!document.activeElement?.closest("main"));
      if (inMain) break;
      stops++;
    }
    check(stops <= 20, `[I4] 进主区前要按 ${stops} 次 Tab`);
    notes.push(`[I4] 侧栏 Tab 位：${stops}`);
    // 会话行：↑↓ 移动，Shift+F10 打开菜单、Esc 回到行
    const rows = page.locator("[data-roving-id]");
    if ((await rows.count()) >= 2) {
      await rows.first().focus();
      await page.keyboard.press("ArrowDown");
      check(await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-roving-id]")[1]), "[I4] ↓ 没移到下一条会话");
      await page.keyboard.press("Shift+F10");
      await page.waitForSelector("[role=menu]", { timeout: 3000 }).catch(() => errors.push("[I4] Shift+F10 没打开会话操作"));
      await page.keyboard.press("Escape");
      await sleep(200);
      check(await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-roving-id]")[1]), "[I4] 关菜单后焦点没回到会话行");
      await page.keyboard.press("ArrowRight");
      check(await page.evaluate(() => /会话操作/.test(document.activeElement?.getAttribute("aria-label") ?? "")), "[I4] → 没移到这一行的「会话操作」");
      await page.keyboard.press("ArrowLeft");
      check(await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-roving-id]")[1]), "[I4] ← 没回到会话行");
    } else errors.push("[I4] 侧栏没有两条以上会话");
    await ctx.close();
  }

  // ---- I5 / M8：动作评审人、操作审计
  {
    const { page, ctx } = await open("owner", 1280, "#/ontology/core?tab=actions");
    const text = await page.evaluate(() => document.querySelector("main").innerText);
    check(!/usr_[0-9a-f]{8}/.test(text), "[I5] 动作页签露出 usr_ 内部 id");
    check(/评审人：[^）]*王主管/.test(text), "[I5] 评审人没写成员名「王主管」");
    check(!/\bpaused\b/.test(text), "[M8] 动作条件露出 paused");
    await shot(page, "i5-1280-ontology-actions");
    await ctx.close();
    const audit = await open("owner", 1280, "#/settings/audit");
    const cells = await audit.page.$$eval("tbody tr td:nth-child(4)", (els) => els.map((e) => e.textContent.trim()));
    const leaked = cells.filter((x) => /\b(review|run|automation|rule|session)_[0-9a-f]{8}|^o[a-z0-9]{20}$/.test(x));
    check(leaked.length === 0, `[I5] 审计对象列露出 id：${leaked.slice(0, 5).join("、")}`);
    await shot(audit.page, "i5-1280-audit");
    await audit.ctx.close();
  }

  // ---- I6：start_review 对 table 卡片不弹确认卡
  {
    const s = await api("owner", "POST", "/sessions", {});
    const run = await api("owner", "POST", `/sessions/${s.id}/runs`, { input: "[评审表格] 请王主管评审" });
    let r;
    for (let i = 0; i < 100; i++) {
      r = await api("owner", "GET", `/runs/${run.runId}`);
      if (r.status !== "running") break;
      await sleep(200);
    }
    check(r.status === "completed" && !(r.actions ?? []).length, `[I6] start_review 对不能评审的卡片：${r.status}，确认卡 ${(r.actions ?? []).length}`);
  }

  // ---- M1 / M2 / M3
  {
    const v = await open("viewer", 1280, "#/ontology/core");
    check(!v.http.some((x) => x.includes("/ontology/imports")), `[M1] 查看者请求了 /ontology/imports：${v.http.join("、")}`);
    await v.ctx.close();
    const m = await open("member", 1280, "#/settings/members");
    const note = await m.page.locator("[data-settings-blocked]").textContent().catch(() => "");
    check(/「成员」只有工作空间所有者可以打开/.test(note ?? ""), `[M2] 没说明为什么打不开：${note}`);
    await shot(m.page, "m2-1280-member-settings-blocked");
    await m.ctx.close();
    for (const role of ["viewer", "member", "editor"]) {
      const p = await open(role, 1280, "#/settings/models");
      const t = await p.page.evaluate(() => document.querySelector("main").innerText);
      check(!/https?:\/\//.test(t), `[M3 ${role}] 模型连接页露出接口地址`);
      await p.ctx.close();
    }
    const o = await open("owner", 1280, "#/settings/models");
    notes.push(`[M3] 所有者仍看得到地址：${/https?:\/\//.test(await o.page.evaluate(() => document.querySelector("main").innerText))}`);
    await o.ctx.close();
  }

  // ---- M5：评审单加载失败有「重试」，恢复后能打开
  {
    const { page, ctx } = await open("owner", 1280, "#/");
    let fail = true;
    await page.route("**/api/reviews/**", (route) => (fail ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "服务暂时不可用（走查注入）" }) }) : route.continue()));
    await page.goto(`${base}/#/reviews/review_walk_missing`);
    await page.waitForLoadState("networkidle").catch(() => {});
    const retry = page.getByRole("button", { name: "重试" });
    check(await retry.waitFor({ timeout: 10000 }).then(() => true, () => false), "[M5] 评审单加载失败没有「重试」");
    await shot(page, "m5-1280-review-error-retry");
    fail = false;
    await retry.click().catch(() => {});
    await sleep(800);
    const after = await page.evaluate(() => document.querySelector("main").innerText);
    check(/评审单不存在或你没有权限查看/.test(after), "[M5] 重试后没有按真实结果显示（不存在）");
    await ctx.close();
  }

  // ---- M6：⌘K 不叠在「放弃未保存的更改?」上
  {
    const { page, ctx } = await open("owner", 1280, `#/agents/${agent.id}`);
    await page.locator("#agent-field-description").fill("改一下，留着不保存");
    await page.getByRole("button", { name: "资产库", exact: true }).first().click();
    const confirm = await page.waitForSelector("[role=alertdialog]", { timeout: 4000 }).catch(() => null);
    check(!!confirm, "[M6] 没出现放弃未保存更改的确认框");
    if (confirm) {
      await page.keyboard.press("Meta+k");
      await sleep(400);
      check((await page.locator("[role=dialog] [role=combobox]").count()) === 0, "[M6] ⌘K 叠在了确认框上");
      await shot(page, "m6-1280-cmdk-blocked");
    }
    await ctx.close();
  }

  // ---- M14：首页发送上屏、「+ → 新建应用」的反应
  for (const width of [420, 1280]) {
    const { page, ctx } = await open("owner", width, "#/", { settle: 2500 });
    const box = page.locator("textarea").first();
    await box.fill("你好，第三批计时");
    await page.evaluate(() => {
      window.__t = {};
      document.addEventListener("keydown", () => (window.__t.key ??= performance.now()), { capture: true, once: true });
      new MutationObserver(() => {
        if (!window.__t.echo && [...document.querySelectorAll("main *")].some((e) => e.childElementCount === 0 && e.textContent === "你好，第三批计时" && e.tagName !== "TEXTAREA")) window.__t.echo = performance.now();
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await box.press("Enter");
    await sleep(2000);
    const echo = await page.evaluate(() => Math.round(window.__t.echo - window.__t.key));
    notes.push(`[M14 ${width}] 发送到用户消息上屏：${echo}ms`);
    check(echo > 0 && echo < 150, `[M14 ${width}] 发送后 ${echo}ms 才上屏`);
    await page.goto(`${base}/#/`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await sleep(2500);
    await page.locator('button[aria-label^="添加附件"]').first().click();
    await page.waitForSelector("[role=menu]");
    await sleep(300);
    await page.evaluate(() => {
      window.__p = {};
      document.addEventListener("pointerup", () => (window.__p.up ??= performance.now()), { capture: true, once: true });
      new MutationObserver(() => {
        if (!window.__p.done && (document.querySelector("[data-composer-chip]") || [...document.querySelectorAll("[role=dialog]")].length)) window.__p.done = performance.now();
      }).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator("[role=menu] [data-build-option=app]").click();
    await sleep(1000);
    const plus = await page.evaluate(() => Math.round(window.__p.done - window.__p.up));
    notes.push(`[M14 ${width}] 「+ → 新建应用」到有反应：${plus}ms`);
    check(plus >= 0 && plus < 100, `[M14 ${width}] 「+ → 新建应用」${plus}ms 才有反应`);
    await shot(page, `m14-${width}-plus-app`);
    await ctx.close();
  }
} catch (e) {
  errors.push("[走查中断] " + (e instanceof Error ? e.stack : String(e)));
} finally {
  await browser?.close().catch(() => {});
  for (const p of procs) p.kill("SIGTERM");
  await fake.close?.();
  await model.close();
}
for (const n of notes) console.log(n);
if (errors.length) {
  console.error(`走查发现 ${errors.length} 个问题：`);
  for (const e of errors) console.error(" - " + e);
  process.exit(1);
}
console.log(`走查通过；截图在 ${out}`);
process.exit(0);
