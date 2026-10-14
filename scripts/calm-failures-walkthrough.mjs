// 中途失败不吓人走查（2026-10-14 用户截图：应用搭建里两次「发布「Ontology Atlas」」标红「失败」、下面两张红底大卡
// 「应用没有发布成功 / 应用代码里用到了 data.」「… / 沙箱里没有目录 …/dist」，可 Kumi 随后自己修好并发布了；「执行命令」连续十几行）。
// 生产构建 + 随机端口 + KUMI_SKIP_DOTENV=1（walkthroughEnv）+ 门槛种子（gate-walk-setup + gate/seed）+ 本机执行服务（sandbox/local-executor）
// + 假发布服务（tests/helpers/fake-cloudflare.ts）+ 脚本模型，复现那种运行：写项目文件、连续几次同样的命令、发布（目录还没生成 → 失败）、
// 构建、再发布（代码用到 data.user、kumi-app.json 没申请 → 失败）、补上权限……
//   ok   ：再构建、第三次发布成功（中途失败、最后做成）；
//   fail ：第三次发布换了个不存在的目录、仍失败，运行结束（最终没做成）。
// 三语各跑两种，截图：进行中 / 完成后 / 展开（1280、420）。断言：
//   - 进行中与 ok 完成后：卡片里没有错误色，中途失败那步写「没成功，已重试 / 正在处理」（data-step-outcome），没有「应用没有发布成功」大卡，
//     底栏不写「N 个失败」；
//   - fail：最终回答后面一条轻量说明（data-publish-unresolved：人话原因 + 让 Kumi 再试一次），不露 / 路径、dist、data.、permissions、沙箱；
//     卡片收起一行写「1 个失败」，只有最终没做成的那行用错误色；
//   - 相邻同一种步骤合成一行（data-work-merged="3"），点开是每一次；「执行命令」按命令写意图（构建应用 / 查看文件列表）；
//   - 键盘：Tab 到合并的那一行、Enter 展开；420 / 1280 不横向滚动、不出窗口、文字不被裁。
// 用法：npm run build && node --import tsx scripts/calm-failures-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、CHROME_PATH、CALM_OUT（默认 /tmp/kumi-calm）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.CALM_OUT || "/tmp/kumi-calm";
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

// ---- 脚本：三语各一套
const P = "projects/ontology-atlas";
const LINES = {
  zh: {
    ok: "做一个本体图谱浏览应用，叫 Ontology Atlas",
    fail: "再做一个本体图谱浏览应用，也叫 Ontology Atlas",
    title: { doing: "正在搭建「Ontology Atlas」", done: "搭建了「Ontology Atlas」" },
    fix: "应用要读写用户数据，补上权限后重新发布。",
    answerOk: "「Ontology Atlas」已经发布了，打开就能浏览本体图谱。",
    answerFail: "这次没能发布成功：页面文件没找到。我可以换个做法再试。",
    merged: "执行命令",
    build: "构建应用",
    retried: "没成功，已重试",
    pending: "没成功，正在处理",
    note: "应用还没发布",
    failedMeta: "1 个失败",
  },
  en: {
    ok: "Build an ontology graph browser app called Ontology Atlas",
    fail: "Build another ontology graph browser app, also called Ontology Atlas",
    title: { doing: "Building “Ontology Atlas”", done: "Built “Ontology Atlas”" },
    fix: "The app reads and writes user data; adding that permission and publishing again.",
    answerOk: "“Ontology Atlas” is published. Open it to browse the ontology graph.",
    answerFail: "It didn't publish this time: the page files weren't found. I can try another way.",
    merged: "Run command",
    build: "Build app",
    retried: "Didn't work, retried",
    pending: "Didn't work, handling it",
    note: "The app isn't published yet",
    failedMeta: "1 failed",
  },
  ja: {
    ok: "Ontology Atlas という本体グラフ閲覧アプリを作って",
    fail: "もう一つ Ontology Atlas という本体グラフ閲覧アプリを作って",
    title: { doing: "「Ontology Atlas」を作成中", done: "「Ontology Atlas」を作成しました" },
    fix: "アプリがユーザーデータを読み書きするので、権限を追加して公開し直します。",
    answerOk: "「Ontology Atlas」を公開しました。開くとオントロジーのグラフを閲覧できます。",
    answerFail: "今回は公開できませんでした：ページのファイルが見つかりません。別の方法で試せます。",
    merged: "コマンドを実行",
    build: "アプリをビルド",
    retried: "うまくいかず、再試行済み",
    pending: "うまくいかず、対処中",
    note: "アプリはまだ公開されていません",
    failedMeta: "1 件失敗",
  },
};
const langOf = (text) => (/[ぁ-ゟ゠-ヿ]/.test(text) ? "ja" : /[一-鿿]/.test(text) ? "zh" : "en");
/** 补权限那句写完后停多久再动手（截「进行中」：第一次发布已重试、第二次还在处理） */
const HOLD_MS = 9000;

const PKG = JSON.stringify({ name: "ontology-atlas", private: true, scripts: { build: "mkdir -p dist && cp index.html dist/" } }, null, 2);
const manifest = (permissions) => JSON.stringify({ manifestVersion: 2, name: "ontology-atlas", description: "本体图谱浏览", entry: "/", agents: {}, permissions, tools: [], network: [], backend: null }, null, 2);
const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Ontology Atlas</title></head><body><h1>Ontology Atlas</h1>
<script type="module">import { kumi } from "./kumi-sdk.js"; await kumi.ready(); const saved = await kumi.data.user.get("layout"); document.title = saved ? "Ontology Atlas" : document.title;</script></body></html>`;

const model = await startScriptedModel();
const seen = [];
model.setScript("kumi-walk", (i) => {
  if (/标题|title|タイトル/i.test(i.system.slice(0, 300)) && !i.tools.length) return { text: "Ontology Atlas" };
  // 插话走查：一步停得久一点，期间插一句话
  if (i.lastUser.includes("慢慢查一下数据")) return i.toolResults.length ? { text: "查完了，数据都在。" } : { text: "我先查一下。", calls: [{ id: "slow1", name: "describe_ontology", args: {} }], delayMs: 300, callsDelayMs: 8000 };
  if (i.lastUser.includes("顺便看下")) return { text: "好的，一并看了。" };
  if (!/Ontology Atlas/.test(i.lastUser)) return { text: "好的。" };
  const L = LINES[langOf(i.lastUser)];
  const fail = i.lastUser.includes(L.fail);
  const n = i.toolResults.length;
  const id = (k) => `${fail ? "f" : "o"}${k}_${langOf(i.lastUser)}`;
  const bash = (k, command) => ({ id: id(k), name: "bash", args: { command } });
  const publish = (k, dir) => ({ id: id(k), name: "publish_app", args: { path: dir, name: fail ? "ontology-atlas-2" : `ontology-atlas-${langOf(i.lastUser)}`, title: "Ontology Atlas", changes: "首个版本" } });
  seen.push({ lang: langOf(i.lastUser), fail, n, last: i.toolResults.at(-1)?.content?.slice(0, 300) });
  switch (n) {
    case 0:
      return { calls: [{ id: id("tt"), name: "set_task_title", args: L.title }, { id: id("sb"), name: "start_build", args: { kind: "app" } }], delayMs: 300 };
    case 2:
      return {
        calls: [
          { id: id("w1"), name: "write", args: { path: `${P}/package.json`, content: PKG } },
          { id: id("w2"), name: "write", args: { path: `${P}/kumi-app.json`, content: manifest([]) } },
          { id: id("w3"), name: "write", args: { path: `${P}/index.html`, content: HTML } },
        ],
        delayMs: 300,
      };
    case 5:
    case 6:
    case 7:
      // 同一种命令连着几次（截图里十几行一样的「执行命令」）：卡片上合成一行「执行命令 ×3」
      return { calls: [bash(`n${n}`, `cd ${P} && node -e "console.log('nodes', ${n * 7})"`)], delayMs: 300 };
    case 8:
      return { calls: [bash("ls", `ls ${P}`)], delayMs: 300 };
    case 9:
      // 还没构建就发布：目录不在
      return { calls: [publish("p1", `${P}/dist`)], delayMs: 300 };
    case 10:
      return { calls: [bash("b1", `cd ${P} && npm run build`)], delayMs: 300 };
    case 11:
      // 代码用到 kumi.data.user，kumi-app.json 没申请
      return { calls: [publish("p2", `${P}/dist`)], delayMs: 300 };
    case 12:
      return { text: L.fix, calls: [{ id: id("w4"), name: "write", args: { path: `${P}/kumi-app.json`, content: manifest(["data.user"]) } }], delayMs: 300, callsDelayMs: HOLD_MS };
    case 13:
      return fail ? { calls: [publish("p3", `${P}/out`)], delayMs: 300 } : { calls: [bash("b2", `cd ${P} && npm run build`)], delayMs: 300 };
    case 14:
      return fail ? { text: L.answerFail, delayMs: 300 } : { calls: [publish("p3", `${P}/dist`)], delayMs: 300 };
    default:
      return { text: fail ? L.answerFail : L.answerOk, delayMs: 300 };
  }
});

const fake = await startGateFakePlatforms();
const CF = { token: "cf-calm-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-calm" };
const cf = await startFakeCloudflare(CF);
const sandboxRoot = mkdtempSync(join(tmpdir(), "kumi-calm-sbx-"));
const executor = createLocalExecutor({ rootDir: sandboxRoot, authToken: "calm-walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorUrl = `http://127.0.0.1:${executor.address().port}/`;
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
        if (!hasText || c.clientWidth <= 1) continue;
        const titled = c.getAttribute("title") || c.closest("[title]");
        if (c.scrollWidth > c.clientWidth + 1 && !(cs.textOverflow === "ellipsis" && titled) && !(cs.overflowX === "auto" || cs.overflowX === "scroll")) bad.push(`${sel} 里的文字被裁：「${c.textContent.trim().slice(0, 24)}」${c.scrollWidth}>${c.clientWidth}`);
      }
    }
  }
  return bad;
};
const GEOM = ["[data-work-card]", "[data-publish-unresolved]", "[data-message-actions='true']", "[data-run-status]"];
/** 卡片里用了错误色的元素（文字或背景）的文字 */
const redIn = (sel) =>
  [...document.querySelectorAll(`${sel} *`)].filter((e) => /\b(text|bg|border)-err-/.test(e.getAttribute("class") ?? "") && e.getBoundingClientRect().height > 0).map((e) => e.textContent.trim().slice(0, 30));

try {
  const dataDir = mkdtempSync(join(tmpdir(), "kumi-calm-walk-"));
  const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
  const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...baseEnv, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
  lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...baseEnv, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: fake.url }), "种门槛数据（gate/seed）");
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env: walkthroughEnv({
      HOST: "127.0.0.1",
      PORT: String(port),
      DATA_DIR: dataDir,
      COOKIE_SECURE: "false",
      KUMI_PUBLIC_TUNNEL: "0",
      KUMI_PUBLIC_URL: base,
      ALLOW_PRIVATE_INTEGRATIONS: "true",
      PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
      CF_API_BASE: cf.base,
      CF_ACCOUNT_ID: CF.accountId,
      CF_API_TOKEN: CF.token,
      CF_PUBLISH_NAMESPACE: CF.namespace,
      CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
      CF_DISPATCH_SECRET: "calm-walk-secret",
      CF_SANDBOX_URL: executorUrl,
      CF_SANDBOX_TOKEN: "calm-walk",
    }),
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
  // 不在走查里逐个点「允许」：确认方式设成 Solo（发布、沙箱命令直接执行）
  await api("PUT", "/settings/assistant", { permissions: { approval: "solo" } });
  await api("PATCH", "/settings/publish", { enabled: true });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (width, locale) => {
    await api("PATCH", "/auth/locale", { locale: locale.slice(0, 2) });
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale });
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
  const both = async (page, name, tag, focus) => {
    await shot(page, `${name}-1280`);
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${tag} 1280] ${b}`);
    await page.setViewportSize({ width: 420, height: 860 });
    await sleep(400);
    if (focus) await page.locator(focus).last().scrollIntoViewIfNeeded().catch(() => {});
    await shot(page, `${name}-420`);
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[${tag} 420] ${b}`);
    await page.setViewportSize({ width: 1280, height: 900 });
    await sleep(300);
  };

  const only = (process.env.CALM_LANGS || "zh,en,ja").split(",");
  for (const [lang, locale] of [["zh", "zh-CN"], ["en", "en-US"], ["ja", "ja-JP"]].filter(([l]) => only.includes(l))) {
    const L = LINES[lang];
    for (const kind of ["ok", "fail"].filter((k) => !process.env.CALM_KINDS || process.env.CALM_KINDS.split(",").includes(k))) {
      const tag = `${lang} ${kind}`;
      const { ctx, page } = await open(1280, locale);
      const s = await api("POST", "/sessions", {});
      await page.goto(`${base}/#/c/${s.id}`);
      const box = page.locator("[data-composer]");
      await box.waitFor({ timeout: 30000 });
      await box.fill(L[kind]);
      await page.keyboard.press("Enter");
      const card = page.locator("[data-work-card]").last();

      // ---- 进行中：停在「补上权限」那句（第一次发布已重试、第二次还在处理）
      await page.waitForFunction((t) => [...document.querySelectorAll("[data-work-current]")].some((e) => e.textContent.includes(t)), L.fix.slice(0, 6), { timeout: 60000 }).catch(async (e) => {
        await shot(page, `${lang}-${kind}-debug`);
        throw new Error(`[${tag}] 没等到补权限那一步：${e.message}\n${(await page.evaluate(() => document.body.innerText)).slice(-1500)}\n${logs.slice(-3000)}`);
      });
      await sleep(800);
      check((await card.getAttribute("data-work-state")) === "running", `[${tag}] 进行中卡片状态不对`);
      check((await page.locator("[data-work-card] [data-step-outcome='retried']").count()) >= 1, `[${tag}] 进行中：第一次发布应写「已重试」`);
      check((await page.locator("[data-work-card] [data-step-outcome='pending']").count()) >= 1, `[${tag}] 进行中：第二次发布应写「正在处理」`);
      check((await card.innerText()).includes(L.retried) && (await card.innerText()).includes(L.pending), `[${tag}] 进行中：没写「${L.retried}」「${L.pending}」`);
      const red = await page.evaluate(redIn, "[data-work-card]");
      check(red.length === 0, `[${tag}] 进行中卡片里有错误色：${JSON.stringify(red)}`);
      check((await page.locator("[data-publish-unresolved], [role='alert']").count()) === 0, `[${tag}] 进行中不该有发布失败的说明 / 告警`);
      check(!/应用没有发布成功|wasn't published|公開できませんでした/.test(await page.locator("main").innerText()), `[${tag}] 还有「应用没有发布成功」大卡`);
      const status = (await page.locator("[data-run-status]").first().getAttribute("title")) ?? "";
      check(!/失败|failed|失敗/.test(status), `[${tag}] 底栏写了失败：${status}`);
      check((await card.locator("[data-work-merged='3']").count()) === 1, `[${tag}] 连续三次同样的命令应合成一行`);
      check((await card.innerText()).includes(L.build), `[${tag}] 构建命令应写「${L.build}」`);
      check(!/\/home\/user|data\.user|permissions|\bdist\b/.test(await card.innerText()), `[${tag}] 卡片上露了实现细节`);
      if (kind === "ok") await both(page, `${lang}-1-进行中`, `${tag} 进行中`);

      // ---- 完成后
      await page.waitForSelector(kind === "ok" ? "[data-work-state='done']" : "[data-work-state='unmet']", { timeout: 60000 });
      await page.waitForSelector("[data-message-actions='true']", { timeout: 20000 });
      await sleep(800);
      // 日文排版会把数字与汉字之间的空格换成窄空格：比较前统一成普通空格
      const meta = ((await card.locator("[data-work-meta]").textContent()) ?? "").replace(/\s/g, " ");
      if (kind === "ok") {
        check(!/失败|failed|失敗/.test(meta), `[${tag}] 完成后收起一行写了失败：${meta}`);
        check((await page.locator("[data-publish-unresolved], [role='alert']").count()) === 0, `[${tag}] 完成后不该有发布失败的说明`);
        check((await page.evaluate(redIn, "main")).length === 0, `[${tag}] 完成后页面上有错误色：${JSON.stringify(await page.evaluate(redIn, "main"))}`);
        await both(page, `${lang}-2-完成后`, `${tag} 完成后`);
      } else {
        check((await card.getAttribute("data-work-state")) === "unmet" && (await card.locator("[data-work-mark='unmet']").count()) === 1, `[${tag}] 最终没做成：卡片应是未完成（不是 ✓）`);
        check(/没做完|Not finished|完了できませんでした/.test((await card.locator("[data-work-title]").textContent()) ?? ""), `[${tag}] 最终没做成：标题应写没做完：${await card.locator("[data-work-title]").textContent()}`);
        check(meta.includes(L.failedMeta), `[${tag}] 最终失败：收起一行应写「${L.failedMeta}」：${JSON.stringify([...meta].map((c) => c.codePointAt(0).toString(16)))}`);
        const note = page.locator("[data-publish-unresolved]");
        check((await note.count()) === 1, `[${tag}] 最终失败应有一条说明，实际 ${await note.count()}`);
        const nt = (await note.innerText()) ?? "";
        check(nt.includes(L.note), `[${tag}] 说明没写「${L.note}」：${nt}`);
        check(!/\/|dist|data\.|permissions|沙箱|sandbox|サンドボックス/i.test(nt), `[${tag}] 说明露了实现细节：${nt}`);
        check((await note.locator("button").count()) === 1, `[${tag}] 说明应有「再试一次」`);
        const look = await note.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderTopWidth, color: getComputedStyle(e).color }));
        check(/rgba\(0, 0, 0, 0\)|transparent/.test(look.bg) && look.border === "0px", `[${tag}] 说明不该是有底色 / 外框的卡片：${JSON.stringify(look)}`);
        // 说明在最终回答之后
        const after = await page.evaluate(() => {
          const p = [...document.querySelectorAll(".prose-chat")].at(-1);
          const n = document.querySelector("[data-publish-unresolved]");
          return !!p && !!n && !!(p.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        check(after, `[${tag}] 说明应在最终回答之后`);
        await both(page, `${lang}-4-最终失败`, `${tag} 最终失败`, "[data-publish-unresolved]");
      }

      // ---- 展开：标题行 Enter 展开，Tab 到合并的那一行、Enter 展开每一次
      const toggle = card.locator("[data-work-toggle]");
      await toggle.focus();
      await page.keyboard.press("Enter");
      await sleep(400);
      check((await toggle.getAttribute("aria-expanded")) === "true", `[${tag}] Enter 没展开`);
      const merged = card.locator("[data-work-merged='3'] > button");
      for (let k = 0; k < 12 && !(await merged.evaluate((e) => e === document.activeElement)); k++) await page.keyboard.press("Tab");
      check(await merged.evaluate((e) => e === document.activeElement), `[${tag}] Tab 没到合并的那一行`);
      await page.keyboard.press("Enter");
      await sleep(300);
      check((await card.locator("[data-work-merged='3'] [data-work-step]").count()) === 3, `[${tag}] 合并的一行展开后应有 3 次`);
      check((await card.locator("[data-work-merged='3']").innerText()).includes(L.merged), `[${tag}] 合并的一行没写「${L.merged}」`);
      if (kind === "ok") {
        check((await page.evaluate(redIn, "[data-work-card]")).length === 0, `[${tag}] 展开后卡片里有错误色`);
        check((await card.locator("li[data-step-outcome='retried']").count()) === 2, `[${tag}] 展开后两次发布都应写「已重试」`);
        await both(page, `${lang}-3-展开`, `${tag} 展开`);
      } else {
        const reds = await page.evaluate(redIn, "[data-work-card]");
        check(reds.length >= 1 && reds.every((x) => /没成功|Didn't work|うまくいきませんでした/.test(x)), `[${tag}] 最终失败：只有最终没做成的那步用错误色：${JSON.stringify(reds)}`);
        await both(page, `${lang}-5-最终失败展开`, `${tag} 最终失败展开`);
      }
      await ctx.close();
    }
  }
  // ---- 插话（复测走查：「已插入本轮」提示在 420 宽压在输入框上方、盖住正在进行的内容）：成功不再弹提示，排队列表 / 会话里直接看得到
  {
    const { ctx, page } = await open(420, "zh-CN");
    const s = await api("POST", "/sessions", {});
    await page.goto(`${base}/#/c/${s.id}`);
    const box = page.locator("[data-composer]");
    await box.waitFor({ timeout: 30000 });
    await box.fill("慢慢查一下数据");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.innerText.includes("我先查一下"), null, { timeout: 30000 });
    await sleep(500);
    await box.fill("顺便看下 Meta 的花费");
    await page.keyboard.press("Enter");
    let toastSeen = false;
    for (let k = 0; k < 15; k++) {
      if (await page.locator("[data-sonner-toast]").count()) toastSeen = true;
      await sleep(100);
    }
    check(!toastSeen, "[插话 420] 插话成功后不该再弹提示");
    const visible = await page.evaluate(() => document.body.innerText.includes("顺便看下 Meta 的花费"));
    check(visible, "[插话 420] 插话后排队列表或会话里应看得到这句话");
    await shot(page, "zh-6-插话-420");
    for (const b of await page.evaluate(geom, GEOM)) errors.push(`[插话 420] ${b}`);
    await ctx.close();
  }
  writeFileSync(join(out, "script-calls.json"), JSON.stringify(seen));
} finally {
  for (const p of procs) p.kill();
  await browser?.close();
  await model.close();
  await fake.close?.();
  await cf.close?.();
  executor.close();
}
writeFileSync(join(out, "shots.txt"), shots.join("\n"));
if (errors.length) {
  console.error("走查发现问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log(`走查通过，截图在 ${out}`);
