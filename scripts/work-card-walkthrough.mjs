// 工作卡片走查（docs/ui-patterns.md「工作卡片」，轻量版效果图 /tmp/kumi-appchrome-mock/worklight.html）：
// 生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1（walkthroughEnv）+ 门槛种子（gate-walk-setup + gate/seed）+ 脚本模型，
// 复现截图那种一次运行里多段过程话的情形（先说一句再动手、并行调用、不说话连调几步、最后写回答；过程话里带 sigma / WebGL / SVG / 沙箱 / /tmp / 项目目录；
// 中文那一套模型不调 set_task_title，看服务端的兜底标题），中英日三语、1280 / 420 各截三个状态：
//   进行中（卡片展开、当前一步加深、输入框下「<标题> · 第 N 步 · 用时」）/ 完成后（收成一行，回答下操作只一次）/ 完成后·展开过程（每步一行，再展开一行看步骤详情）。
// 断言：过程话不在正文、操作行只一次、复制的是最终回答；键盘（Tab 到标题行，Enter 展开 / 收起，焦点不丢）；
// 减少动态效果（折叠没有过渡）；420 / 1280 下卡片、标题、操作行、底栏状态不出窗口、不横向滚动、文字不被裁（带悬停全文的省略号除外）。
// 用法：先构建，再
//   KUMI_SERVER_JS=<server.js> [KUMI_CLIENT_DIR=<dist/client>] node --import tsx scripts/work-card-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、CHROME_PATH、WORK_CARD_OUT（默认 /tmp/kumi-workcard）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR ? resolve(process.env.KUMI_CLIENT_DIR) : "";
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WORK_CARD_OUT || "/tmp/kumi-workcard";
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

// ---- 脚本：三语各一套过程话（与效果图同一件事）
const LINES = {
  zh: {
    ask: "图谱还是空白的，修一下",
    title: { doing: "正在修「图谱浏览器」", done: "修好了「图谱浏览器」" },
    steps: ["我先看看图谱为什么是空白的。", "找到原因了：sigma 在这个环境里 WebGL 画不出来，改用 SVG 兜底。", "沙箱被回收了，我把 /tmp 里的项目目录恢复一下。", "换成更稳的画法，画不出来时自动退回普通图形。"],
    // 模型不给任务标题：服务端按用户请求兜底
    noTitle: true,
    auto: "图谱还是空白的，修一下",
    answer: "图谱现在能正常显示了，已发布为 **v5**。\n\n原因是原来的图形组件在部分电脑上画不出来；我换成了更稳的画法，节点和关系都保留，布局也更松一些，30 个指标不再挤在一起。\n\n打开应用看看效果；如果节点位置想固定成你摆好的样子，告诉我就行。",
  },
  en: {
    ask: "The graph is still blank, please fix it",
    title: { doing: "Fixing “Graph Explorer”", done: "Fixed “Graph Explorer”" },
    steps: ["Let me check why the graph is blank.", "Found it: sigma can't draw with WebGL here, falling back to SVG.", "The sandbox was recycled; restoring the project directory from /tmp.", "Switching to a sturdier drawing approach that falls back to plain shapes."],
    answer: "The graph shows up now, published as **v5**.\n\nThe old drawing component couldn't render on some computers; I switched to a sturdier approach. Nodes and links are kept, and the layout is roomier so the 30 metrics no longer overlap.\n\nOpen the app to take a look; if you want the nodes pinned where you placed them, just tell me.",
  },
  ja: {
    ask: "グラフがまだ空白です。直してください",
    title: { doing: "「グラフブラウザ」を修正中", done: "「グラフブラウザ」を修正しました" },
    steps: ["グラフが空白になる原因を確認します。", "原因が分かりました：sigma がこの環境では WebGL で描けないので SVG に切り替えます。", "サンドボックスが回収されたので /tmp からプロジェクトを復元します。", "描き方を変え、描けないときは普通の図形に戻します。"],
    answer: "グラフが表示されるようになり、**v5** として公開しました。\n\n元の描画コンポーネントが一部のパソコンで描けなかったため、より安定した描き方に変えました。ノードと関係はそのままで、30 個の指標が重ならないようレイアウトにゆとりを持たせています。\n\nアプリを開いて確認してください。ノードの位置を固定したい場合はお知らせください。",
  },
};
const langOf = (text) => (/[ぁ-ゟ゠-ヿ]/.test(text) ? "ja" : /[一-鿿]/.test(text) ? "zh" : "en");
/** 进行中那一步写完过程话后停多久再动手（截「进行中」） */
const HOLD_MS = 9000;

const model = await startScriptedModel();
let firstTools = null;
model.setScript("kumi-walk", (i) => {
  if (/标题|title|タイトル/i.test(i.system.slice(0, 300))) return { text: "图谱浏览器修复" };
  const L = LINES[langOf(i.lastUser)];
  if (!/图谱|graph|グラフ/i.test(i.lastUser)) return { text: "好的。" };
  firstTools ??= i.tools;
  const pick = (k) => {
    const pool = ["describe_ontology", "search_assets", "search_memory", "list_rules", "read_reference"].filter((n) => i.tools.includes(n));
    return pool[k % pool.length] ?? i.tools.find((n) => n !== "set_task_title");
  };
  const args = (name) => (name === "search_assets" || name === "search_memory" ? { query: "图谱" } : {});
  const call = (id, k) => ({ id, name: pick(k), args: args(pick(k)) });
  const n = i.toolResults.length;
  // 每次回复：过程话一句 + 调用；第 0 次带上任务标题（同一次回复）
  if (n === 0) return { text: L.steps[0], calls: [...(L.noTitle ? [] : [{ id: "c_title", name: "set_task_title", args: L.title }]), call("c1", 0)], delayMs: 400 };
  if (n === (L.noTitle ? 1 : 2)) return { text: L.steps[1], calls: [call("c2", 1)], delayMs: 400 };
  if (n === (L.noTitle ? 2 : 3)) return { text: L.steps[2], calls: [call("c3", 0), call("c4", 1)], delayMs: 400 };
  if (n === (L.noTitle ? 4 : 5)) return { text: L.steps[3], calls: [call("c5", 0)], delayMs: 300, callsDelayMs: HOLD_MS };
  if (n === (L.noTitle ? 5 : 6)) return { calls: [call("c6", 1)], delayMs: 300 };
  return { text: L.answer, delayMs: 500 };
});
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

/** 页面不横向滚动；给定元素都整个在窗口里、文字没被裁（带悬停全文的省略号可以） */
const geom = (sels) => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  for (const sel of sels) {
    for (const el of [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0)) {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
      for (const c of [el, ...el.querySelectorAll("*")]) {
        const cs = getComputedStyle(c);
        if (cs.display === "inline" || c.closest(".sr-only") || c.closest("svg") || c.closest("[inert]")) continue;
        const hasText = [...c.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
        // 窄处只留图标、文字给读屏的（1px 的 sr-only）不算被裁
        if (!hasText || c.clientWidth <= 1) continue;
        const titled = c.getAttribute("title") || c.closest("[title]");
        if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled) && !(cs.overflowX === "auto" || cs.overflowX === "scroll")) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」${c.scrollWidth}>${c.clientWidth}`);
      }
    }
  }
  return bad;
};
const GEOM = ["[data-work-card]", "[data-message-actions='true']", "[data-run-status]"];

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-workcard-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}) }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  procs.push(proc);
  let logs = "";
  proc.stdout.on("data", (d) => (logs = (logs + d).slice(-20000)));
  proc.stderr.on("data", (d) => (logs = (logs + d).slice(-20000)));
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

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (width, locale, reducedMotion = "no-preference") => {
    // 账号语言与本机一致，否则启动时按账号语言改回去、整页重载（与门槛走查同一做法）
    await api("PATCH", "/auth/locale", { locale: locale.slice(0, 2) });
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale, reducedMotion });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(({ w, l }) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
    }, { w: ws, l: locale.slice(0, 2) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width} ${locale}] ${e}`));
    return { ctx, page };
  };
  const shot = async (page, name) => {
    const file = join(out, `${name}.png`);
    await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const geomCheck = async (page, tag) => {
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${tag}] ${b}`);
  };

  for (const [lang, locale] of [["zh", "zh-CN"], ["en", "en-US"], ["ja", "ja-JP"]]) {
    const L = LINES[lang];
    const { ctx, page } = await open(1280, locale);
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    if (process.env.WORK_CARD_PROBE) {
      await sleep(6000);
      console.log("PROBE url", page.url());
      console.log("PROBE text", (await page.evaluate(() => document.body.innerText)).slice(0, 800));
      await page.screenshot({ path: join(out, "probe.png") });
    }
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill(L.ask);
    await page.keyboard.press("Enter");

    // ---- 进行中：等到最后那句过程话成为当前一行
    const card = page.locator("[data-work-card]").last();
    await page.waitForSelector(`[data-work-current]`, { timeout: 30000 });
    await page.waitForFunction((t) => [...document.querySelectorAll("[data-work-current]")].some((e) => e.textContent.includes(t)), L.steps[3].slice(0, 8), { timeout: 30000 });
    await sleep(1200);
    check((await card.getAttribute("data-work-state")) === "running", `[${lang}] 进行中卡片状态不对：${await card.getAttribute("data-work-state")}`);
    const doing = L.noTitle ? L.auto : L.title.doing;
    const doneTitle = L.noTitle ? L.auto : L.title.done;
    check((await card.locator("[data-work-title]").textContent()).includes(doing), `[${lang}] 进行中标题不是任务标题：${await card.locator("[data-work-title]").textContent()}`);
    // 轻量样式：没有外框、白底、圆角；标题常规字重
    const look = await card.evaluate((e) => {
      const cs = getComputedStyle(e);
      const tt = getComputedStyle(e.querySelector("[data-work-title]"));
      return { border: cs.borderTopWidth + cs.borderLeftWidth, bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, weight: tt.fontWeight, size: tt.fontSize };
    });
    check(look.border === "0px0px" && /rgba\(0, 0, 0, 0\)|transparent/.test(look.bg) && look.radius === "0px", `[${lang}] 卡片还有外框 / 底色 / 圆角：${JSON.stringify(look)}`);
    check(Number(look.weight) <= 400 && look.size === "14px", `[${lang}] 标题应 14px 常规字重：${JSON.stringify(look)}`);
    // 过程话里的库名、渲染技术、沙箱、路径不出现在卡片上（换成步骤的人话标签）
    const LEAK = /sigma|WebGL|SVG|沙箱|サンドボックス|sandbox|\/tmp|项目目录/i;
    check(!LEAK.test(await card.innerText()), `[${lang}] 卡片上露了技术词：${(await card.innerText()).slice(0, 200)}`);
    check((await card.locator("[data-work-toggle]").getAttribute("aria-expanded")) === "true", `[${lang}] 进行中卡片应展开`);
    const status = (await page.locator("[data-run-status]").first().getAttribute("title")) ?? "";
    check(status.includes(doing), `[${lang}] 输入框下的状态行没写任务标题：${status}`);
    check((await page.locator("[data-message-actions='true']").count()) === 0, `[${lang}] 进行中不该有回答的操作行`);
    check((await page.locator("[data-run-activity='tool']").count()) === 0, `[${lang}] 有卡片时署名后不该再写状态行`);
    await shot(page, `${lang}-1280-1-进行中`);
    await geomCheck(page, `${lang} 1280 进行中`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(400);
    await shot(page, `${lang}-420-1-进行中`);
    await geomCheck(page, `${lang} 420 进行中`);
    await page.setViewportSize({ width: 1280, height: 900 });

    // ---- 完成后
    await page.waitForSelector("[data-work-state='done']", { timeout: 60000 });
    await page.waitForSelector("[data-message-actions='true']", { timeout: 20000 });
    await sleep(800);
    check((await card.locator("[data-work-title]").textContent()).includes(doneTitle), `[${lang}] 完成标题不对：${await card.locator("[data-work-title]").textContent()}`);
    check((await card.locator("[data-work-toggle]").getAttribute("aria-expanded")) === "false", `[${lang}] 完成后卡片应收起`);
    const meta = await card.locator("[data-work-meta]").textContent();
    check(/4/.test(meta), `[${lang}] 完成后应写 4 步：${meta}`);
    check((await page.locator("[data-message-actions='true']").count()) === 1, `[${lang}] 操作行应只有一个，实际 ${await page.locator("[data-message-actions='true']").count()}`);
    const prose = await page.locator(".prose-chat").allTextContents();
    check(prose.length === 1 && !prose.some((p) => L.steps.some((x) => p.includes(x.slice(0, 8)))), `[${lang}] 正文里出现了过程话：${JSON.stringify(prose).slice(0, 200)}`);
    // 复制的是最终回答
    await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await page.locator("[data-message-actions='true'] button").first().click();
    const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
    check(clip.includes(L.answer.slice(0, 10)) && !L.steps.some((x) => clip.includes(x.slice(0, 8))), `[${lang}] 复制的不是最终回答：${clip.slice(0, 80)}`);
    await shot(page, `${lang}-1280-2-完成后`);
    await geomCheck(page, `${lang} 1280 完成后`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(400);
    await card.scrollIntoViewIfNeeded();
    await shot(page, `${lang}-420-2-完成后`);
    await geomCheck(page, `${lang} 420 完成后`);
    await page.setViewportSize({ width: 1280, height: 900 });

    // ---- 键盘：标题行能聚焦，Enter 展开，再 Enter 收起，焦点不丢
    const toggle = card.locator("[data-work-toggle]");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await sleep(400);
    check((await toggle.getAttribute("aria-expanded")) === "true", `[${lang}] Enter 没展开`);
    check(await toggle.evaluate((e) => e === document.activeElement), `[${lang}] 展开后焦点丢了`);
    const rows = await card.locator("[data-work-row]").count();
    check(rows === 4, `[${lang}] 展开后应 4 行，实际 ${rows}`);
    check(!LEAK.test(await card.innerText()), `[${lang}] 展开后卡片上露了技术词`);
    // 工具步骤的详情默认收起
    check((await card.locator("[data-step-detail]").count()) === 0, `[${lang}] 步骤详情应默认收起`);
    // Tab 到第一行，Enter 展开它的步骤详情
    await page.keyboard.press("Tab");
    const firstRow = await page.evaluate(() => document.activeElement?.closest("[data-work-row]")?.getAttribute("data-work-row") ?? null);
    check(!!firstRow, `[${lang}] Tab 没到第一行`);
    await page.keyboard.press("Enter");
    await sleep(300);
    check((await card.locator("[data-step-detail]").count()) >= 1, `[${lang}] Enter 没展开第一步的详情`);
    await shot(page, `${lang}-1280-3-展开过程`);
    await geomCheck(page, `${lang} 1280 展开过程`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(400);
    await card.scrollIntoViewIfNeeded();
    await shot(page, `${lang}-420-3-展开过程`);
    await geomCheck(page, `${lang} 420 展开过程`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await sleep(400);
    check((await toggle.getAttribute("aria-expanded")) === "false", `[${lang}] 再按 Enter 没收起`);
    check((await card.locator("[data-collapse]").first().getAttribute("inert")) !== null, `[${lang}] 收起后列表应 inert`);
    await ctx.close();
  }

  // ---- 减少动态效果：折叠区没有过渡
  {
    const { ctx, page } = await open(1280, "zh-CN", "reduce");
    const list = await api("GET", "/sessions");
    const sid = (list.items ?? list.sessions ?? list)[0]?.id;
    await page.goto(`${base}/#/c/${sid}`);
    await page.waitForSelector("[data-work-card]", { timeout: 20000 });
    const dur = await page.locator("[data-work-card] [data-collapse]").first().evaluate((e) => getComputedStyle(e).transitionDuration);
    check(dur.split(",").every((d) => parseFloat(d) < 0.02), `减少动态效果时折叠还有过渡：${dur}`);
    await ctx.close();
  }
  writeFileSync(join(out, "first-tools.json"), JSON.stringify(firstTools));
} finally {
  for (const p of procs) p.kill();
  await browser?.close();
  await model.close();
  await fake.close?.();
}
writeFileSync(join(out, "shots.txt"), shots.join("\n"));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
