// 「新建 Agent」搭建走查（2026-10-14 用户反馈：明确说「创建 Agent」，却被引去做了应用）：生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1 +
// 门槛种子数据（scripts/gate-walk-setup.ts + scripts/gate/seed.ts）+ 脚本化假模型。在真实浏览器里走一遍：
//   1. 首页「+」里有「新建 Agent」（所有者 6 项）；
//   2. 首页直接说「我想建一个 Agent，专门分析 ptengine 的客户行为」（不选标签，按意图）→ Kumi start_build(agent) → 页头「正在新建 Agent」→
//      list_agent_options → save_agent 的确认卡（名字、说明、模型、能力按类、确认方式、谁能用、发布；指令折叠）；
//   3. 点「保存并发布」→ 结果卡「已新建 Agent：…」+ 怎么 @ 它 +「打开 Agent」；页头「Agent 已发布」；工作卡片过程话没有 Markdown 星号；
//   4. 在 Kumi 里 @ 它提问 → 由它回答（署它的名）；
//   5. 「打开 Agent」进「连接与能力 → Agent」里它的编辑页。
// 1280 / 420 截图放 /tmp/kumi-buildagent/（WALK_OUT 可改）；检查没有横向滚动、确认卡与结果卡的按钮在视口里。
// 用法：npm run build && node --import tsx scripts/agent-build-walkthrough.mjs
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
const SERVER_JS = resolve("dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error("先运行 npm run build");
const out = process.env.WALK_OUT || "/tmp/kumi-buildagent";
mkdirSync(out, { recursive: true });
const T0 = Date.now();
const log = (s) => process.stderr.write(`[agent-build-walk ${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`);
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

const NAME = "ptengine 客户行为分析";
const ASK = "我想建一个 Agent，专门分析 ptengine 的客户行为";
const QUESTION = "上周新访客的跳出率为什么升高了？";
const INSTRUCTIONS = [
  "你是 ptengine 客户行为分析助手，给增长团队用。",
  "- 先看访问、跳出、转化三个指标，按渠道和落地页拆开。",
  "- 先给结论，带指标名和口径；数字只来自工具结果。",
  "- 用户没说时间段时，默认看上周，并在回答里写明。",
  "- 数据不全时如实说缺什么，不估算。",
].join("\n");

// ---- 脚本化假模型（门槛准备建的模型连接叫 kumi-walk）
const model = await startScriptedModel();
const parse = (c) => {
  try {
    return JSON.parse(String(c).replace(/^\[step:[^\]]*\]\n/, ""));
  } catch {
    return {};
  }
};
model.setScript("kumi-walk", (i) => {
  // 被 @ 的 Agent：它的指令在系统提示词里
  if (i.system.includes("ptengine 客户行为分析助手")) return { text: "上周新访客的跳出率从 41% 升到 48%（平台口径），主要来自 Meta 引流到「双 11 预热」落地页的流量：这部分访客首屏加载慢、跳出率 63%。建议先看这个落地页的首屏。" };
  if (!/你是 Kumi/.test(i.system)) return { text: "新建 Agent" };
  if (!i.lastUser.includes("专门分析 ptengine")) return { text: "好的。" };
  const n = i.toolResults.length;
  if (n === 0)
    return {
      text: "好，帮你建一个专门分析 ptengine 客户行为的 Agent。",
      calls: [
        { id: "t1", name: "set_task_title", args: { doing: `正在新建「**${NAME}**」`, done: `建好了「${NAME}」` } },
        { id: "s1", name: "start_build", args: { kind: "agent", name: NAME } },
      ],
    };
  if (n === 2) return { text: "**先看看**有哪些能力可以给它用。", calls: [{ id: "o1", name: "list_agent_options", args: {} }] };
  if (n === 3) {
    const opts = parse(i.toolResults[2].content);
    const ontologyIds = (opts.ontologies ?? []).slice(0, 1).map((o) => o.id);
    return {
      text: `起草好了：「${NAME}」，用公共本体的口径分析访问、跳出和转化。`,
      calls: [
        {
          id: "a1",
          name: "save_agent",
          args: {
            name: NAME,
            description: "分析 ptengine 的访问、跳出与转化，给增长团队用",
            instructions: INSTRUCTIONS,
            ontologyIds,
            approval: "sandbox",
            visibility: "workspace",
            starters: [QUESTION, "哪个落地页的转化最差？"],
          },
        },
      ],
    };
  }
  const saved = parse(i.toolResults.at(-1)?.content);
  if (saved.saved) return { text: `建好了，已发布。以后在任何对话里输入 @${NAME} 就由它回答，例如「@${NAME} ${QUESTION}」；Kumi 遇到这类问题也会交给它。要改它，在这里说一声就行。` };
  return { text: "没有保存。" };
});

const platforms = await startGateFakePlatforms();
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";
const dataDir = mkdtempSync(join(tmpdir(), "kumi-buildagent-data-"));
const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false", KUMI_SKIP_DOTENV: "1" });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "门槛准备（gate-walk-setup）");
lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "门槛种子数据（gate/seed）");
log(`数据就绪：${dataDir}`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", KUMI_SKIP_DOTENV: "1" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-20000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-20000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务 ${base}`);

const errors = [];
const passed = [];
let shots = 0;
let browser;
const check = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
try {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (r.status >= 400) throw new Error("登录失败：" + (await r.text()));
  const cookie = r.headers.get("set-cookie").split(";")[0];
  const api = async (method, path, body) => {
    const x = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await x.text();
    return { status: x.status, body: text ? JSON.parse(text) : null };
  };
  await api("PATCH", "/auth/locale", { locale: "zh" });
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "zh-CN" });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
  await ctx.addInitScript((w) => {
    localStorage.setItem("kumi-workspace", w);
    localStorage.setItem("kumi-locale", "zh");
  }, prep.workspaceId);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text()}`));
  const shot = async (name) => (await page.waitForTimeout(350), page.screenshot({ path: join(out, `${String(++shots).padStart(2, "0")}-${name}.png`), fullPage: false }));
  const step = async (name, fn) => {
    try {
      await fn();
      passed.push(name);
      log(`✔ ${name}`);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      log(`✖ ${name}：${e.message.split("\n")[0]}`);
      await shot(`${name}-失败`).catch(() => {});
    }
  };
  /** 两种宽度各截一张；每张检查没有横向滚动、给出的元素都在视口里 */
  const pair = async (name, inView = []) => {
    for (const [w, h] of [
      [1280, 820],
      [420, 860],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(400);
      for (const sel of inView) {
        const loc = page.locator(sel).last();
        if (await loc.count()) await loc.scrollIntoViewIfNeeded().catch(() => {});
      }
      const g = await page.evaluate((sels) => {
        const se = document.scrollingElement;
        const overflowX = se.scrollWidth > se.clientWidth + 1 || [...document.querySelectorAll("main, [data-scroll-area], [data-conversation-scroll]")].some((e) => e.scrollWidth > e.clientWidth + 1);
        const out = sels.map((s) => {
          const els = [...document.querySelectorAll(s)];
          const el = els.at(-1);
          if (!el) return `${s}：不存在`;
          const r = el.getBoundingClientRect();
          return r.left >= -1 && r.right <= innerWidth + 1 ? null : `${s} 超出视口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`;
        });
        return { overflowX, bad: out.filter(Boolean) };
      }, inView);
      if (g.overflowX) errors.push(`[${name} ${w}] 有横向滚动`);
      for (const b of g.bad) errors.push(`[${name} ${w}] ${b}`);
      await shot(`${name}-${w}`);
    }
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForTimeout(250);
  };
  const box = () => page.locator("textarea[data-composer]");
  const plus = () => page.locator('[aria-label^="添加附件、引用资产"]');

  await page.goto(base + "/#/");
  await box().waitFor({ timeout: 30000 });

  await step("首页「+」里有「新建 Agent」", async () => {
    await plus().click();
    await page.locator("[data-build-option]").first().waitFor();
    const ids = await page.locator("[data-build-option]").evaluateAll((els) => els.map((e) => e.getAttribute("data-build-option")));
    check(JSON.stringify(ids) === JSON.stringify(["ontology", "integration", "app", "skill", "agent", "mcp"]), "「+」的搭建项不对：" + JSON.stringify(ids));
    check((await page.locator('[data-build-option="agent"]').innerText()).includes("新建 Agent"), "名字不是「新建 Agent」");
    await pair("加号菜单-新建Agent", ['[data-build-option="agent"]']);
    await page.keyboard.press("Escape");
  });

  let sessionUrl = "";
  await step("按意图进入新建 Agent → 确认卡", async () => {
    await box().fill(ASK);
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/sessions\//, { timeout: 20000 });
    sessionUrl = page.url();
    const card = page.locator("[data-approval]").last();
    await card.waitFor({ timeout: 60000 });
    const header = await page.locator("[data-build-header]").innerText();
    check(header.includes("正在新建 Agent"), "页头不是「正在新建 Agent」：" + header);
    const text = await card.innerText();
    for (const s of [`新建 Agent「${NAME}」`, "分析 ptengine 的访问", "模型：", "本体：", "确认方式：重要操作时询问", "谁能用：团队都能用", `@「${NAME}」`, "保存并发布"]) check(text.includes(s), `确认卡缺「${s}」：` + text.slice(0, 400));
    check(!/skillIds|approvalCap|list_agent_options|save_agent/.test(text), "确认卡露了技术词");
    await pair("确认卡-新建Agent", ["[data-approval] button"]);
  });

  await step("保存并发布 → 结果卡、页头「Agent 已发布」、过程话没有星号", async () => {
    await page.locator("[data-approval]").last().getByRole("button", { name: "保存并发布" }).click();
    const saved = page.locator("[data-agent-saved]");
    await saved.waitFor({ timeout: 60000 });
    await page.getByText("建好了，已发布").first().waitFor({ timeout: 30000 });
    const t = await saved.innerText();
    check(t.includes(`已新建 Agent：${NAME}`), "结果卡标题不对：" + t);
    check(t.includes("输入 @") && t.includes("打开 Agent"), "结果卡没写怎么用 / 没有打开按钮：" + t);
    await page.locator("[data-build-header]").getByText("Agent 已发布").waitFor({ timeout: 10000 });
    const work = await page.locator("[data-work-card]").first().innerText();
    check(!work.includes("**"), "工作卡片露了 Markdown 星号：" + work.slice(0, 300));
    await pair("结果卡-已发布", ["[data-agent-saved] button", "[data-build-header]"]);
    const list = (await api("GET", "/resources")).body.filter((x) => x.kind === "agent" && x.name === NAME);
    check(list.length === 1, "没有建出来或建了多个：" + list.length);
    check(list[0].data?.status === "ready" || list[0].data?._summary, "Agent 没发布");
  });

  await step("在 Kumi 里 @ 它提问 → 由它回答", async () => {
    await box().focus();
    await page.keyboard.type("@ptengine");
    await page.locator("[data-reference-picker]").waitFor({ timeout: 10000 });
    const opt = page.locator('[data-reference-picker] [role="option"]', { hasText: NAME }).first();
    await opt.waitFor({ timeout: 10000 });
    await pair("at选择器-新Agent", ["[data-reference-picker]"]);
    await opt.click();
    await page.locator("[data-mention-token]").waitFor();
    await page.waitForTimeout(300);
    await box().fill(QUESTION);
    await page.keyboard.press("Enter");
    await page.getByText("跳出率从 41% 升到 48%").first().waitFor({ timeout: 60000 });
    const body = await page.locator("main").innerText();
    check(body.includes(NAME), "回答没有署它的名");
    await pair("at提问-由它回答", []);
  });

  await step("「打开 Agent」进它的编辑页", async () => {
    await page.locator("[data-agent-saved] button", { hasText: "打开 Agent" }).first().click();
    await page.waitForURL(/#\/agents\//, { timeout: 10000 });
    await page.getByText(NAME).first().waitFor({ timeout: 15000 });
    await pair("Agent编辑页", []);
  });
} catch (e) {
  errors.push(`[走查中断] ${e.message}`);
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await model.close?.().catch?.(() => {});
  await platforms.close?.().catch?.(() => {});
}
log(`通过 ${passed.length} 项；截图 ${shots} 张 → ${out}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
process.exit(0);
