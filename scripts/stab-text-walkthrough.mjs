// 给人看的文字走查（稳定性反馈 2026-10-14 第一节，批 B）：生产构建 + 随机端口 + 门槛种子 + 脚本模型，制造那些外露形态，看界面上还剩没剩。
//   会话一「外露形态」：任务标题带 **粗体**；过程话带 **粗体**、`代码`、[step:…]；卡片第一次列名写 store.city、文字格写内部 id（工具层退回）、
//     第二次写业务说法；最终回答里夹 DeepSeek 原生调用记号、<think>、[step:…]、只剩尾巴的残缺标记，另有用户要的代码块（要原样保留）。
//   会话二「模型服务出错」：模型服务回 400 原文（「DeepSeek is not a valid model ID」）→ 一句人话 +「详情」折叠原文（键盘可展开）。
// 断言：界面可见文字里没有残缺标记 / 思考标签 / [step:] / 内部 id / store.city / ** 原文；代码块原样；420 / 1280 不横向滚动、不出窗口、文字不被裁。
// 截图：/tmp/kumi-stabb/（STAB_OUT 可改）。用法：npm run build && node --import tsx scripts/stab-text-walkthrough.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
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
const out = process.env.STAB_OUT || "/tmp/kumi-stabb";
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

const ASK = "看看上周各渠道的花费，顺便给我一段 JS 示例";
const CODE = "const a_b = 1; // 用户要的代码，原样保留";
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (/标题|title|タイトル/i.test(i.system.slice(0, 300)) && !i.tools.length) return { text: "上周渠道花费" };
  if (!i.lastUser.includes("各渠道的花费")) return { text: "好的。" };
  const n = i.toolResults.length;
  if (n === 0)
    return {
      text: "我先看一下 **本体** 里的 `渠道` 定义 [step:call_00_K3dX9pQ]，",
      calls: [
        { id: "tt", name: "set_task_title", args: { doing: "正在查 **上周** 的渠道花费", done: "查好了 **上周** 的渠道花费" } },
        { id: "d1", name: "describe_ontology", args: {} },
      ],
      delayMs: 200,
    };
  const table = (label, note) => ({ type: "table", title: "**上周** 渠道花费", data: { columns: [{ key: "ch", label: "渠道", type: "text" }, { key: "x", label, type: "text" }], rows: [{ ch: "Meta", x: note }, { ch: "Google", x: "稳定" }] } });
  if (n === 2) return { calls: [{ id: "c1", name: "show_card", args: table("store.city", "artifact_8c347125ae6341bd9d1c64f173bb78bf") }], delayMs: 200 };
  if (n === 3) return { calls: [{ id: "c2", name: "show_card", args: table("说明", "花费略降") }], delayMs: 200 };
  return {
    text:
      "<think>用户要渠道花费，我先调 compute_metric。</think>结论：上周 **Meta** 花费略降 [step:c2]，Google 稳定。\n\n```js\n" +
      CODE +
      "\n```\n\n<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>compute_metric<｜tool▁sep｜>{\"metric\":\"spend\"}<｜tool▁call▁end｜><｜tool▁calls▁end｜>\n\napp\" string=\"true\">artifact_8c347125ae6341bd9d1c64f173bb78bf",
    delayMs: 200,
    chunks: [],
  };
});
// 模型服务代理：用户说「触发模型错误」时回 400 原文，其余转给脚本模型（流式照转）
const proxy = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (body.toString().includes("触发模型错误")) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: "DeepSeek is not a valid model ID", code: 400 }));
    }
    const target = new URL(model.base);
    const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host } }, (r) => {
      res.writeHead(r.statusCode ?? 200, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => res.destroy(e));
    up.end(body);
  });
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const proxyBase = `http://127.0.0.1:${proxy.address().port}${new URL(model.base).pathname.replace(/\/$/, "")}`;

const fake = await startGateFakePlatforms();
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const errors = [];
const shots = [];
const procs = [];
let browser;
const check = (cond, msg) => {
  if (!cond) errors.push(msg);
};
const geom = (sels) => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  for (const sel of sels)
    for (const el of [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0)) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
      for (const c of [el, ...el.querySelectorAll("*")]) {
        const cs = getComputedStyle(c);
        if (cs.display === "inline" || c.closest(".sr-only") || c.closest("svg") || c.closest("pre") || c.closest("[inert]")) continue;
        const hasText = [...c.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
        if (!hasText || c.clientWidth <= 1) continue;
        const titled = c.getAttribute("title") || c.closest("[title]");
        if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled) && !(cs.overflowX === "auto" || cs.overflowX === "scroll")) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」`);
      }
    }
  return bad;
};
const GEOM = ["[data-work-card]", "[role='alert']", ".prose-chat", "[data-run-status]"];
/** 界面可见文字里不该有的（代码块里的不算） */
const LEAKS = /parameter name=|string="(true|false)">|tool▁|<think>|<\/think>|\[step:|artifact_[0-9a-f]{6}|store\.city|\*\*|DeepSeek is not a valid/;
const visibleText = () => {
  const clone = document.querySelector("main").cloneNode(true);
  for (const e of clone.querySelectorAll("pre, code, [hidden], .sr-only")) e.remove();
  return clone.innerText;
};

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-stabb-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: proxyBase }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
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
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (login.status >= 400) throw new Error("登录失败：" + (await login.text()));
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const ws = prep.workspaceId;
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  await api("PUT", "/settings/assistant", { permissions: { approval: "solo" } });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript((w) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", "zh");
  }, ws);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  const shot = async (name) => {
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const both = async (name, focus) => {
    if (focus) await page.locator(focus).last().scrollIntoViewIfNeeded().catch(() => {});
    await shot(`${name}-1280`);
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${name} 1280] ${b}`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(500);
    if (focus) await page.locator(focus).last().scrollIntoViewIfNeeded().catch(() => {});
    await shot(`${name}-420`);
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${name} 420] ${b}`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await sleep(300);
  };

  // ---- 会话一：外露形态
  {
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill(ASK);
    await page.keyboard.press("Enter");
    // 流式进行中：可见文字里不先漏出标记
    for (let k = 0; k < 40; k++) {
      const t = await page.evaluate(visibleText);
      if (LEAKS.test(t.replace(ASK, ""))) {
        errors.push(`[外露 流式中] 可见文字里漏出：${t.match(LEAKS)?.[0]}`);
        break;
      }
      if (await page.locator("[data-work-state='done']").count()) break;
      await sleep(100);
    }
    await page.waitForSelector("[data-work-state='done']", { timeout: 60000 });
    await page.waitForSelector("[data-message-actions='true']", { timeout: 20000 });
    await sleep(800);
    const t = (await page.evaluate(visibleText)).replace(ASK, "");
    check(!LEAKS.test(t), `[外露 完成后] 可见文字里还有：${t.match(LEAKS)?.[0]}`);
    check(t.includes("结论：上周 Meta 花费略降"), "[外露] 最终回答没显示出来");
    check(((await page.locator(".prose-chat pre").last().textContent()) ?? "").includes(CODE), "[误伤] 用户要的代码块没原样保留");
    const title = (await page.locator("[data-work-title]").last().textContent()) ?? "";
    check(title.includes("查好了 上周 的渠道花费") && !title.includes("**"), `[外露] 任务标题：${title}`);
    const cardText = await page.locator("[data-card]").last().innerText().catch(() => "");
    check(!/store\.city|artifact_/.test(cardText) && cardText.includes("花费略降"), `[外露] 卡片：${cardText.slice(0, 200)}`);
    await both("1-外露形态-完成后");
    // 展开工作卡片：过程话是纯文字（没有 ** 与反引号），卡片退回那步写人话
    const toggle = page.locator("[data-work-card] [data-work-toggle]").last();
    await toggle.focus();
    await page.keyboard.press("Enter");
    await sleep(500);
    // 过程话那一行展开：下面是这一行的步骤（看本体、卡片被退回那一步——写人话第一句，不重复那些词）
    const row = page.locator("[data-work-card] [data-work-row] button").first();
    if (await row.count()) {
      await row.focus();
      await page.keyboard.press("Enter");
      await sleep(400);
    }
    const workText = await page.locator("[data-work-card]").last().innerText();
    check(!/\*\*|`|\[step:/.test(workText), `[外露] 工作卡片展开后：${workText.slice(0, 300)}`);
    check(/整理成卡片：上周 渠道花费/.test(workText) && /没成功，已重试/.test(workText), `[外露] 卡片被退回那一步应写「整理成卡片：上周 渠道花费 · 没成功，已重试」：${workText.slice(0, 300)}`);
    check(!/store\.city|artifact_8c34/.test(workText), `[外露] 卡片退回那一步露了原词：${workText.slice(0, 300)}`);
    // 点开被退回的那一步：第一句人话（「卡片里有用户看不懂的说法，已退回改写。」），原词只在「查看原始数据」里
    const refused = page.locator("[data-work-card] [data-work-step] button").filter({ hasText: "整理成卡片" }).first();
    if (await refused.count()) {
      await refused.focus();
      await page.keyboard.press("Enter");
      await sleep(400);
      const detail = await page.locator("[data-work-card]").last().innerText();
      check(/已退回改写/.test(detail) && !/store\.city|artifact_8c34/.test(detail), `[外露] 退回那一步展开后：${detail.slice(0, 400)}`);
    } else errors.push("[外露] 找不到卡片被退回那一步的按钮");
    await both("2-外露形态-展开", "[data-work-card]");
  }

  // ---- 会话二：模型服务出错
  {
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill("触发模型错误：看看花费");
    await page.keyboard.press("Enter");
    await page.waitForSelector("[role='alert']", { timeout: 60000 });
    await sleep(800);
    const alert = page.locator("[role='alert']").last();
    const at = await alert.innerText();
    check(at.includes("模型设置有误") && !/DeepSeek|\{|400:/.test(at), `[运行错误] 提示：${at}`);
    await both("3-模型服务出错", "[role='alert']");
    // 「详情」键盘可达、展开看到原文
    const det = alert.locator("[data-raw-details]");
    check((await det.count()) === 1, "[运行错误] 没有「详情」");
    await det.focus();
    await page.keyboard.press("Enter");
    await sleep(300);
    check((await det.getAttribute("aria-expanded")) === "true", "[运行错误] Enter 没展开详情");
    check(/not a valid model/.test(await alert.innerText()), "[运行错误] 详情里没有原文");
    await both("4-模型服务出错-详情", "[role='alert']");
  }
} finally {
  for (const p of procs) p.kill();
  await browser?.close();
  await model.close();
  proxy.close();
  await fake.close?.();
}
writeFileSync(join(out, "shots.txt"), shots.join("\n"));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
