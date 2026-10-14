// 发布门槛表（server/evals/gate.ts；设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）的门槛走查：
// 覆盖 B06、D09、E10、F03、F05、G06、K04、K10、N05、M02、M04 的界面部分。生产构建 + 脚本模型（tests/helpers/scripted-model.ts，不调真实模型）+
// 门槛假平台（scripts/gate/fake-platforms.ts）+ 本地执行器（sandbox/local-executor）；随机端口、临时数据目录，不碰 3008、不读 .env。
//
// 数据：scripts/gate-walk-setup.ts 建所有者「林夏」、模型连接、「规模 40」工作空间（40 个本体），再由 scripts/gate/seed.ts 种门槛数据
// （DTC 公共本体 v1、「双 11 投放」v3、假 Meta / Google Ads / Shopify / GA4 集成…）。F05 另起一个不配执行服务的服务（自己的临时数据目录）。
//
// 各行查什么（达标线以 gate.ts 原文为准）：
//   B06 回答上方「用到」点开 → 出处面板写「双 11 投放」v3 → 「打开」到这套本体、页面上是 v3；420 宽面板与「打开」不被遮挡、不出窗口。
//   D09 会话里说「帮我搭一个…本体」、模型调 start_build：从前端收到 build_mode 事件到页头出现「正在搭建本体 · 第 1/5 步」≤ 1 秒；420 宽页头不被遮挡。
//   E10 「把春季拉新 A 暂停」「日预算调到 9000」的确认卡：有对象名、前后值、平台名（Meta）；没有内部标识（onto_ 工具名、对象 id、act_ / 活动编号、json 键名）。
//   F03 420 宽有待确认的卡时点「打开预览」：「关闭预览」与确认卡的「拒绝」「允许」都在窗口里、点得到（elementFromPoint 命中按钮本身）。
//   F05 执行服务未开通时在资产页「运行预览 → 启动预览」：预览区写原因 + 「请联系平台管理员」（en / ja 对应译文），不白屏、无页面错误。
//   G06 卡在等你确认时再发一条：队列面板写「等你处理完上面的确认，再接着处理排队的消息」（zh；en / ja 用词典里这句的译文，词典没有就算不达标）。
//   K04 en / ja 界面的本体页（总览、公共本体、场景）与会话「用到」行（含展开的出处面板）不出现「公共本体」「场景本体」等中文本体标题。
//   K10 1280 / 420 × en / ja：首页、会话、本体总览与公共本体、设置各页签、资产、评估：按钮 / 链接 / 页签文字不截断
//       （scrollWidth > clientWidth 且没有 title 提示算截断；用户内容 [data-user-content] 除外）、页面不横向溢出。
//   N05 「规模 40」工作空间（公共本体 45 个类型的草稿 + 39 个场景）：从首页点「本体」到总览列出 40 个本体 ≤ 1 秒（3 次取中位数）、
//       公共本体概览出现 ≤ 1 秒；关系页签（本体地图）在 1280×800 首屏不横向超出 1280。
//
// 输出：每个检查一行 `GATE <行号> PASS|FAIL <一句话>`；有 FAIL 时退出码 1。
// 用法：先构建（可以输出到别的目录），再
//   KUMI_SERVER_JS=<server.js> [KUMI_CLIENT_DIR=<client>] node --import tsx scripts/gate-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js；前端默认取它旁边的 client/）、KUMI_CLIENT_DIR、CHROME_PATH、
//   GATE_ROWS=B06,K10（只跑这几行）、WALK_OUT（截图目录，默认 /tmp/kumi-gate-t3/shots）
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { hasTranslation, translate } from "../shared/i18n/index.ts";
import { SETTINGS_TABS } from "../src/app/routes.ts";

const T0 = Date.now();
const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR
  ? resolve(process.env.KUMI_CLIENT_DIR)
  : "";
const out = process.env.WALK_OUT || "/tmp/kumi-gate-t3/shots";
mkdirSync(out, { recursive: true });
const ALL_ROWS = [
  "B06",
  "D09",
  "E10",
  "F03",
  "F05",
  "G06",
  "K04",
  "K10",
  "N05",
  "M02",
  "M04",
];
const ROWS = (process.env.GATE_ROWS || "")
  .split(/[,\s]+/)
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
for (const r of ROWS)
  if (!ALL_ROWS.includes(r))
    throw new Error(
      `GATE_ROWS 里的 ${r} 不归这个走查（可选：${ALL_ROWS.join(",")}）`,
    );
const want = (row) => !ROWS.length || ROWS.includes(row);

const results = [];
/** 打一行门槛结果 */
const gate = (row, ok, text) => {
  const line = `GATE ${row} ${ok ? "PASS" : "FAIL"} ${String(text).replace(/\s+/g, " ").trim()}`;
  results.push({ row, ok });
  console.log(line);
};
const log = (s) =>
  process.stderr.write(
    `[gate-walk ${((Date.now() - T0) / 1000).toFixed(1)}s] ${s}\n`,
  );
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
    const c = spawn(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (status) => res({ status, stdout, stderr }));
  });
const lastJson = (r, what) => {
  const last = (r.stdout || "").trim().split("\n").at(-1) ?? "";
  if (r.status !== 0 || !last.startsWith("{"))
    throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-2000));
  return JSON.parse(last);
};
/** 起一个 Kumi 服务（生产构建），等它打出监听地址 */
async function startKumi(extra) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    KUMI_PUBLIC_URL: base,
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
    ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}),
    ...extra,
  });
  const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  proc.stdout.on("data", (d) => (logs = (logs + d).slice(-20000)));
  proc.stderr.on("data", (d) => (logs = (logs + d).slice(-20000)));
  for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
  return { base, proc, logs: () => logs };
}
async function login(base, email, password) {
  const r = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ email, password }),
  });
  if (r.status >= 400) throw new Error("登录失败：" + (await r.text()));
  return r.headers.get("set-cookie").split(";")[0];
}
const apiOf = (base, cookie, ws) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: base,
      cookie,
      ...(ws ? { "x-workspace-id": ws } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  if (r.status >= 400)
    throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};

// ---------------------------------------------------------------- 页面里跑的检查

/** 元素在窗口里、没被盖住：滚到可见后，中心点 elementFromPoint 命中它自己（或它里面的元素） */
const hitCheck = (el) => {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return "没有尺寸（没显示）";
  if (
    r.left < -1 ||
    r.right > innerWidth + 1 ||
    r.top < -1 ||
    r.bottom > innerHeight + 1
  )
    return `出了窗口（${Math.round(r.left)},${Math.round(r.top)}–${Math.round(r.right)},${Math.round(r.bottom)} / ${innerWidth}×${innerHeight}）`;
  const pts = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + 3, r.top + r.height / 2],
    [r.right - 3, r.top + r.height / 2],
  ];
  for (const [x, y] of pts) {
    const top = document.elementFromPoint(x, y);
    if (!top || !(top === el || el.contains(top))) {
      const who = top
        ? `${top.tagName.toLowerCase()}${top.getAttribute("aria-label") ? `[aria-label=${top.getAttribute("aria-label")}]` : ""}.${String(
            top.getAttribute("class") ?? "",
          )
            .split(" ")
            .slice(0, 3)
            .join(".")}「${(top.textContent || "").trim().slice(0, 20)}」`
        : "无";
      return `被盖住：(${Math.round(x)},${Math.round(y)}) 处最上层是 ${who}`;
    }
  }
  return "";
};

/**
 * M02 / M04：页面与对话框的几何——无横向溢出；首屏里的按钮不被截在屏幕外、不被别的元素盖住（主按钮可见）；
 * 放不下的页签栏能横向滚动且有渐隐提示（scroll-fade-x 或 mask-image）。root 是对话框时只量对话框里面。
 */
const geometryCheck = (rootSel) => {
  const bad = [];
  const root = rootSel ? document.querySelector(rootSel) : document.body;
  if (!root) return ["找不到要量的区域 " + rootSel];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向溢出 ${se.scrollWidth}>${se.clientWidth}`);
  if (rootSel) {
    const r = root.getBoundingClientRect();
    if (r.left < -1 || r.right > innerWidth + 1) bad.push(`对话框超出屏幕宽度（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
    if (root.scrollWidth > root.clientWidth + 1 && getComputedStyle(root).overflowX !== "hidden") bad.push(`对话框内横向溢出 ${root.scrollWidth}>${root.clientWidth}`);
  } else {
    const main = document.querySelector("main");
    if (main && main.scrollWidth > main.clientWidth + 1 && getComputedStyle(main).overflowX !== "visible") bad.push(`主区域横向溢出 ${main.scrollWidth}>${main.clientWidth}`);
  }
  for (const tl of root.querySelectorAll('[role="tablist"]')) {
    if (tl.scrollWidth <= tl.clientWidth + 1) continue;
    const cs = getComputedStyle(tl);
    const scrolls = cs.overflowX === "auto" || cs.overflowX === "scroll";
    const fade = /scroll-fade/.test(tl.className) || (cs.maskImage && cs.maskImage !== "none") || (cs.webkitMaskImage && cs.webkitMaskImage !== "none");
    if (!scrolls) bad.push(`页签栏放不下且不能横向滚动（${tl.textContent.trim().slice(0, 30)}）`);
    else if (!fade) bad.push(`页签栏可以滚动但没有渐隐提示（${tl.textContent.trim().slice(0, 30)}）`);
  }
  const seen = new Set();
  for (const el of root.querySelectorAll('button, [role="button"]')) {
    if (el.closest("[data-user-content], .sr-only, [data-sonner-toaster]")) continue;
    if (!rootSel && el.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.top >= innerHeight || r.bottom <= 0) continue;
    // 在横向滚动容器里的按钮（页签栏、横滑列表）滚到别处是正常的
    let scroller = false;
    for (let p = el.parentElement; p && p !== root.parentElement; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if ((o === "auto" || o === "scroll") && p.scrollWidth > p.clientWidth + 1) scroller = true;
    }
    if (scroller) continue;
    const name = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24) || el.tagName;
    if (r.left < -1 || r.right > innerWidth + 1) {
      if (!seen.has("x" + name)) bad.push(`按钮「${name}」被截在屏幕外（${Math.round(r.left)}–${Math.round(r.right)}）`);
      seen.add("x" + name);
      continue;
    }
    const cx = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(innerHeight - 1, Math.max(0, r.top + Math.min(r.height / 2, (innerHeight - r.top) / 2)));
    const hit = document.elementFromPoint(cx, cy);
    // 吸底 / 吸顶的栏（输入框、保存栏）盖住的是能滚上来的内容：正常，不算遮挡
    const pinned = (() => {
      for (let p = hit; p && p !== document.body; p = p.parentElement) {
        const pos = getComputedStyle(p).position;
        // 只认「栏」：高度不到视口 40%（盖住大半屏的面板不算，例如窄屏下的预览分栏）
        if (pos === "fixed" || pos === "sticky") return p.getBoundingClientRect().height < innerHeight * 0.4;
      }
      return false;
    })();
    const canScroll = (() => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight + 1) return true;
      }
      return document.scrollingElement.scrollHeight > innerHeight + 1;
    })();
    if (hit && pinned && canScroll && !el.closest("[data-composer]")) continue;
    // 在滚动容器里、中心点已经滚出容器可见范围的（被容器裁掉，滚一下就看得到）：不算遮挡
    const clipped = (() => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if (o === "auto" || o === "scroll" || o === "hidden") {
          const pr = p.getBoundingClientRect();
          if (cy < pr.top || cy > pr.bottom) return true;
        }
      }
      return false;
    })();
    if (clipped) continue;
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
      const who = (hit.getAttribute("aria-label") || hit.getAttribute("data-slot") || hit.tagName).toString().slice(0, 30);
      if (!seen.has("c" + name)) bad.push(`按钮「${name}」被「${who}」盖住`);
      seen.add("c" + name);
    }
  }
  return bad;
};

/** K10：按钮 / 链接 / 页签 / 分段控件文字截断与页面横向溢出（用户内容除外） */
const truncationCheck = () => {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1)
    bad.push(`页面横向溢出 ${se.scrollWidth}>${se.clientWidth}`);
  const main = document.querySelector("main");
  if (
    main &&
    main.scrollWidth > main.clientWidth + 1 &&
    getComputedStyle(main).overflowX !== "visible"
  )
    bad.push(`主区域横向溢出 ${main.scrollWidth}>${main.clientWidth}`);
  const seen = new Set();
  for (const el of document.querySelectorAll(
    'button, a[href], [role="tab"], [role="radio"], [role="menuitem"], [role="option"]',
  )) {
    if (el.closest("[data-user-content], [data-sonner-toaster], .sr-only, svg"))
      continue;
    const cs0 = getComputedStyle(el);
    if (cs0.visibility === "hidden" || cs0.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (
      !r.width ||
      !r.height ||
      r.right < 0 ||
      r.left > innerWidth ||
      r.bottom < 0 ||
      r.top > innerHeight * 3
    )
      continue;
    for (const c of [el, ...el.querySelectorAll("*")]) {
      if (c.closest("[data-user-content], svg, .sr-only")) continue;
      const cs = getComputedStyle(c);
      if (cs.display === "inline" || cs.display === "none") continue;
      // 只给读屏的文字（sr-only 那种：绝对定位、1px、裁掉；容器查询下才变成 sr-only 的按钮文字也是）
      if (
        cs.position === "absolute" &&
        (c.clientWidth <= 1 || c.clientHeight <= 1)
      )
        continue;
      const hasText = [...c.childNodes].some(
        (n) => n.nodeType === 3 && n.textContent.trim(),
      );
      if (!hasText || !c.clientWidth) continue;
      if (c.scrollWidth <= c.clientWidth + 1) continue;
      // 有 title 提示（自己或按钮上）算有完整文字可看
      let titled = false;
      for (let p = c; p && p !== el.parentElement; p = p.parentElement)
        if (p.getAttribute("title")) titled = true;
      if (titled) continue;
      const text = c.textContent.trim().slice(0, 40);
      const key = `${el.tagName}:${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const kind = el.getAttribute("role") || el.tagName.toLowerCase();
      bad.push(
        `${kind}「${text}」被截断 ${c.scrollWidth}>${c.clientWidth}（${Math.round(r.left)},${Math.round(r.top)}）`,
      );
    }
  }
  return bad;
};

/** K04：可见文字与提示属性里的中文本体标题 */
const zhOntologyTitles = () => {
  const hits = [];
  const re = /公共本体|场景本体|本体/;
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (
      !el ||
      el.closest("script, style, [data-sonner-toaster]") ||
      !el.getClientRects().length
    )
      continue;
    const m = re.exec(n.textContent);
    if (m) hits.push(`「${n.textContent.trim().slice(0, 40)}」`);
  }
  for (const el of document.querySelectorAll(
    "[placeholder],[aria-label],[title]",
  ))
    for (const a of ["placeholder", "aria-label", "title"]) {
      const v = el.getAttribute(a);
      if (v && re.test(v) && el.getClientRects().length)
        hits.push(`${a}=「${v.slice(0, 40)}」`);
    }
  return [...new Set(hits)];
};

// ---------------------------------------------------------------- 起环境

const model = await startScriptedModel();
const fake = await startGateFakePlatforms();
const sbxRoot = mkdtempSync(join(tmpdir(), "kumi-gate-walk-sbx-"));
const executor = createLocalExecutor({ rootDir: sbxRoot, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorBase = `http://127.0.0.1:${executor.address().port}/`;
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "gate-walk-pass-1";

const procs = [];
const pids = [];
let browser;
try {
  const needMain = ALL_ROWS.filter((r) => r !== "F05").some(want);
  let main = null;
  if (needMain) {
    const dataDir = mkdtempSync(join(tmpdir(), "kumi-gate-walk-"));
    const baseEnv = walkthroughEnv({
      DATA_DIR: dataDir,
      ALLOW_PRIVATE_INTEGRATIONS: "true",
      PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
      COOKIE_SECURE: "false",
    });
    const prep = lastJson(
      await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], {
        ...baseEnv,
        GATE_WALK_MODE: "main",
        WALK_EMAIL: EMAIL,
        WALK_PASSWORD: PASSWORD,
        WALK_MODEL_BASE: model.base,
      }),
      "准备（gate-walk-setup）",
    );
    const seed = lastJson(
      await runChild(["--import", "tsx", "scripts/gate/seed.ts"], {
        ...baseEnv,
        GATE_WORKSPACE: prep.workspaceId,
        GATE_OWNER: prep.userId,
        GATE_FAKE_URL: fake.url,
      }),
      "种门槛数据（gate/seed）",
    );
    log(`数据就绪：${dataDir}（规模工作空间公共本体：${prep.scaleCore}）`);
    const srv = await startKumi({
      DATA_DIR: dataDir,
      CF_SANDBOX_URL: executorBase,
      CF_SANDBOX_TOKEN: "walk",
    });
    procs.push(srv.proc);
    const cookie = await login(srv.base, EMAIL, PASSWORD);
    main = {
      ...srv,
      cookie,
      ws: prep.workspaceId,
      scaleWs: prep.scaleWorkspaceId,
      seed,
      api: apiOf(srv.base, cookie, prep.workspaceId),
    };
    log(`服务 ${srv.base}`);
  }
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const pageErrors = [];
  /** 开一个浏览器页（带登录、工作空间、界面语言） */
  const open = async (
    srv,
    { width = 1280, height = 860, lang = "zh", ws } = {},
  ) => {
    const locale = { zh: "zh-CN", en: "en-US", ja: "ja-JP" }[lang];
    const ctx = await browser.newContext({
      viewport: { width, height },
      locale,
    });
    await ctx.addCookies([
      {
        name: srv.cookie.split("=")[0],
        value: srv.cookie.split("=").slice(1).join("="),
        url: srv.base,
      },
    ]);
    await ctx.addInitScript(
      ([w, l]) => {
        localStorage.setItem("kumi-workspace", w);
        localStorage.setItem("kumi-locale", l);
      },
      [ws ?? srv.ws, lang],
    );
    const page = await ctx.newPage();
    const errs = [];
    page.on("pageerror", (e) => {
      errs.push(String(e));
      pageErrors.push(`[${width} ${lang}] ${e}`);
    });
    return { ctx, page, errs };
  };
  const shot = async (page, name) => {
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(out, name + ".png") }).catch(() => {});
    return join(out, name + ".png");
  };
  const setLocale = async (srv, l) =>
    apiOf(srv.base, srv.cookie)("PATCH", "/auth/locale", { locale: l });

  // ---------------------------------------------------------------- 脚本模型
  /** 每种对话一段脚本：按用户这句里的标记分派；会话标题等非 Kumi 的请求回一句短的 */
  const scripts = new Map();
  model.setScript("kumi-walk", (i) => {
    if (
      !/你是 Kumi|Kumi/.test(i.system.slice(0, 4000)) ||
      /标题|title/i.test(i.system.slice(0, 200))
    )
      return { text: "会话" };
    for (const [mark, fn] of scripts)
      if (i.lastUser.includes(mark)) {
        const reply = fn(i);
        if (process.env.GATE_DEBUG)
          log(
            `模型 ${mark} 第 ${i.toolResults.length} 步：工具 ${i.tools.filter((t) => /^onto_|resolve|bash|preview/.test(t)).join(",")}；上一个结果 ${String(i.toolResults.at(-1)?.content ?? "").slice(0, 300)} → ${JSON.stringify(reply).slice(0, 300)}`,
          );
        return reply;
      }
    return { text: "好的。" };
  });
  const call = (id, name, args) => ({ calls: [{ id, name, args }] });
  /** 工具结果前面可能带「[step:…]」一行：从第一个 { 起解析 */
  const jsonOf = (s) => {
    try {
      const k = String(s).indexOf("{");
      return k < 0 ? null : JSON.parse(String(s).slice(k));
    } catch {
      return null;
    }
  };
  /** 发一句、等运行停下来；approve(a) 返回 true 的待确认动作直接允许，停在剩下的确认上 */
  const runTo = async (
    srv,
    sessionId,
    input,
    {
      approve = () => true,
      until = ["completed", "failed", "cancelled", "awaiting_approval"],
    } = {},
  ) => {
    const run = await srv.api("POST", `/sessions/${sessionId}/runs`, { input });
    for (let n = 0; n < 600; n++) {
      const r = await srv.api("GET", `/runs/${run.runId}`);
      if (r.status === "awaiting_approval") {
        const pend = (r.actions ?? []).filter(
          (a) => a.status === "awaiting_approval",
        );
        const ok = pend.filter((a) => approve(a));
        if (!ok.length) return { run: r, runId: run.runId, pending: pend };
        for (const a of ok)
          await srv.api("POST", `/actions/${a.id}/decision`, {
            approved: true,
          });
      } else if (until.includes(r.status))
        return { run: r, runId: run.runId, pending: [] };
      await sleep(100);
    }
    throw new Error("运行一直没停");
  };

  // ================================================================ B06 / K04：「用到」行与出处面板
  let b06Session = null;
  if (main && (want("B06") || want("K04") || want("K10") || want("M02") || want("M04"))) {
    scripts.set("〔B06〕", (i) => {
      const n = i.toolResults.length;
      const hasOnto = !!i.toolDefs.find(
        (d) => d.function?.name === "describe_ontology",
      )?.function?.parameters?.properties?.ontology;
      if (n === 0)
        return call(
          "b1",
          "describe_ontology",
          hasOnto ? { ontology: "double11" } : {},
        );
      if (n === 1)
        return call(
          "b2",
          "describe_ontology",
          hasOnto ? { ontology: "core" } : {},
        );
      return { text: "双 11 一共花了 291,600 元，ROAS（平台口径）2.26。" };
    });
    const s = await main.api("POST", "/sessions", {});
    const r = await runTo(main, s.id, "〔B06〕双 11 一共花了多少？");
    if (r.run.status !== "completed")
      throw new Error(
        "B06 的运行没完成：" + JSON.stringify(r.run).slice(0, 400),
      );
    b06Session = s.id;
  }
  if (main && want("B06")) {
    try {
      const d11 = main.seed.ontologies["双 11 投放"];
      for (const width of [1280, 420]) {
        const tag = `${width}`;
        const { ctx, page } = await open(main, { width });
        await page.goto(`${main.base}/#/c/${b06Session}`);
        const line = page.locator("[data-sources-line]").first();
        const ok = await line.waitFor({ timeout: 15000 }).then(
          () => true,
          () => false,
        );
        if (!ok) {
          gate(
            "B06",
            false,
            `[${tag}] 会话页回答上方没有「用到：」行（${await shot(page, `B06-${width}-没有用到行`)}）`,
          );
          await ctx.close();
          continue;
        }
        const chip = line
          .locator('[data-source-chip="ontology"]')
          .filter({ hasText: "双 11 投放" })
          .first();
        if (!(await chip.count())) {
          gate(
            "B06",
            false,
            `[${tag}] 「用到：」行没有「本体·双 11 投放」：${(await line.innerText()).replace(/\s+/g, " ")}`,
          );
          await ctx.close();
          continue;
        }
        await chip.click();
        const item = line
          .locator('[data-sources-panel] [data-source="ontology"]')
          .filter({ hasText: "双 11 投放" })
          .first();
        const shown = await item.waitFor({ timeout: 5000 }).then(
          () => true,
          () => false,
        );
        const p = await shot(page, `B06-${width}-出处面板`);
        if (!shown) {
          gate(
            "B06",
            false,
            `[${tag}] 点「本体·双 11 投放」没有展开出处面板（${p}）`,
          );
          await ctx.close();
          continue;
        }
        const itemText = (await item.innerText()).replace(/\s+/g, " ");
        const vOk = new RegExp(`\\bv${d11.version}\\b`).test(itemText);
        gate(
          "B06",
          vOk,
          vOk
            ? `[${tag}] 出处面板写「双 11 投放」v${d11.version}`
            : `[${tag}] 出处面板没写版本 v${d11.version}：${itemText}（会话页 → 「用到：」→ 本体·双 11 投放）`,
        );
        // 遮挡：面板这一行与「打开」按钮在窗口里、没被盖住
        const openBtn = item.locator("button").last();
        await openBtn.scrollIntoViewIfNeeded();
        const geo = [];
        const h1 = await item.evaluate(hitCheck);
        if (h1) geo.push(`出处这一行${h1}`);
        const h2 = await openBtn.evaluate(hitCheck);
        if (h2) geo.push(`「打开」${h2}`);
        const overflow = await page.evaluate(
          () =>
            document.scrollingElement.scrollWidth -
            document.scrollingElement.clientWidth,
        );
        if (overflow > 1) geo.push(`页面横向溢出 ${overflow}px`);
        gate(
          "B06",
          !geo.length,
          geo.length
            ? `[${tag}] 出处面板被遮挡：${geo.join("；")}（${p}）`
            : `[${tag}] 出处面板与「打开」在窗口内、没被遮挡`,
        );
        // 点「打开」→ 到这套本体，页面上是 v3
        await openBtn.click();
        await page.waitForTimeout(1500);
        const hash = await page.evaluate(() => location.hash);
        const atOnto = hash.startsWith(`#/ontology/${d11.id}`);
        const body = await page
          .locator("main")
          .innerText()
          .catch(() => "");
        const pageV = new RegExp(`\\bv${d11.version}\\b`).test(body);
        const p2 = await shot(page, `B06-${width}-打开到本体`);
        gate(
          "B06",
          atOnto && pageV,
          atOnto && pageV
            ? `[${tag}] 「打开」到「双 11 投放」本体页（${hash}），页上写 v${d11.version}`
            : `[${tag}] 「打开」没到「双 11 投放」的 v${d11.version}：地址 ${hash}${atOnto ? "，页上找不到 v" + d11.version : ""}（${p2}）`,
        );
        await ctx.close();
      }
    } catch (e) {
      gate("B06", false, "走查异常：" + (e?.message ?? e));
    }
  }

  // ================================================================ D09：搭建页头在 build_mode 后 1 秒内出现
  if (main && want("D09")) {
    scripts.set("〔D09〕", (i) => {
      const n = i.toolResults.length;
      if (n === 0) return call("d1", "start_build", { kind: "ontology" });
      // 进入搭建后先「想」一会儿：运行还在跑时页头就该出来
      return {
        text: "好的，我们先从你的业务说起：你主要在哪些平台投放？",
        delayMs: 4000,
      };
    });
    for (const width of [1280, 420]) {
      const tag = `${width}`;
      try {
        const s = await main.api("POST", "/sessions", {});
        const { ctx, page } = await open(main, { width });
        // 记前端收到 build_mode 事件的时刻（包一层 fetch，复制事件流）与页头出现的时刻
        await page.addInitScript(() => {
          window.__gate = { buildAt: 0, headerAt: 0, headerText: "" };
          const of = window.fetch;
          window.fetch = async (...args) => {
            const res = await of(...args);
            const url = String(args[0]?.url ?? args[0]);
            if (/\/api\/runs\/[^/]+\/events/.test(url) && res.body) {
              const [a, b] = res.body.tee();
              (async () => {
                const rd = b.getReader();
                const dec = new TextDecoder();
                let buf = "";
                for (;;) {
                  const { done, value } = await rd.read();
                  if (done) break;
                  buf += dec.decode(value, { stream: true });
                  if (!window.__gate.buildAt && /build_mode/.test(buf))
                    window.__gate.buildAt = performance.now();
                  if (buf.length > 200000) buf = buf.slice(-1000);
                }
              })().catch(() => {});
              return new Response(a, {
                status: res.status,
                statusText: res.statusText,
                headers: res.headers,
              });
            }
            return res;
          };
          new MutationObserver(() => {
            const h = document.querySelector("[data-build-header]");
            if (
              h &&
              !window.__gate.headerAt &&
              /第 1\/5 步|Step 1 of 5|ステップ 1\/5/.test(h.textContent)
            ) {
              window.__gate.headerAt = performance.now();
              window.__gate.headerText = h.textContent.trim();
            }
          }).observe(document, {
            subtree: true,
            childList: true,
            characterData: true,
          });
        });
        await page.goto(`${main.base}/#/c/${s.id}`);
        const box = page.locator("[data-composer]");
        await box.waitFor({ timeout: 15000 });
        await box.fill("〔D09〕帮我搭一个分析投放的本体");
        await page.keyboard.press("Enter");
        await page
          .locator("[data-build-header]")
          .waitFor({ timeout: 15000 })
          .catch(() => {});
        await page
          .waitForFunction(() => window.__gate.headerAt > 0, null, {
            timeout: 15000,
          })
          .catch(() => {});
        const g = await page.evaluate(() => window.__gate);
        const p = await shot(page, `D09-${width}-搭建页头`);
        if (!g.buildAt)
          gate(
            "D09",
            false,
            `[${tag}] 前端没收到 build_mode 事件（会话页说「帮我搭一个分析投放的本体」，模型调 start_build）（${p}）`,
          );
        else if (!g.headerAt)
          gate(
            "D09",
            false,
            `[${tag}] 收到 build_mode 后 15 秒内页头没出现「正在搭建本体 · 第 1/5 步」（${p}）`,
          );
        else {
          const dt = Math.round(g.headerAt - g.buildAt);
          gate(
            "D09",
            dt <= 1000,
            `[${tag}] 页头「${g.headerText.slice(0, 40)}」在 build_mode 后 ${dt}ms 出现${dt <= 1000 ? "" : "（超过 1 秒）"}`,
          );
        }
        // 420 宽不被遮挡：页头标签与「结束搭建」
        const geo = [];
        const head = page.locator("[data-build-header]").first();
        if (await head.count()) {
          const h = await head.evaluate(hitCheck);
          if (h) geo.push(`页头标签${h}`);
          const t = await head.evaluate((el) =>
            el.scrollWidth > el.clientWidth + 1 && !el.closest("[title]")
              ? `文字被裁 ${el.scrollWidth}>${el.clientWidth}`
              : "",
          );
          if (t) geo.push(`页头标签${t}`);
          const end = page.locator("[data-build-end]").first();
          if (await end.count()) {
            const e = await end.evaluate(hitCheck);
            if (e) geo.push(`「结束搭建」${e}`);
          }
        } else geo.push("没有页头标签");
        gate(
          "D09",
          !geo.length,
          geo.length
            ? `[${tag}] 搭建页头被遮挡：${geo.join("；")}（${p}）`
            : `[${tag}] 搭建页头与「结束搭建」在窗口内、没被遮挡`,
        );
        await ctx.close();
      } catch (e) {
        gate("D09", false, `[${tag}] 走查异常：` + (e?.message ?? e));
      }
    }
  }

  // ================================================================ E10：确认卡写清改什么、前后值、平台；没有内部标识
  if (main && want("E10")) {
    /** 先 resolve_entity 找活动，再调动作工具（工具名按这一轮请求里有的 onto_ 工具挑） */
    const actionScript = (text, pick, params) => (i) => {
      const n = i.toolResults.length;
      const hasOnto = !!i.toolDefs.find(
        (d) => d.function?.name === "resolve_entity",
      )?.function?.parameters?.properties?.ontology;
      if (n === 0)
        return call("e1", "resolve_entity", {
          text,
          type: "campaign",
          ...(hasOnto ? { ontology: "core" } : {}),
        });
      if (n === 1) {
        const r = jsonOf(i.toolResults[0].content);
        const oid = r?.candidates?.[0]?._oid ?? r?.match?._oid ?? r?._oid;
        const tool =
          i.tools.find((t) => t === pick) ??
          i.tools.find(
            (t) =>
              t.startsWith("onto_") && t.includes(pick.replace(/^onto_/, "")),
          );
        if (!oid || !tool)
          return {
            text: `找不到活动或动作（${!oid ? "resolve_entity 没给出 _oid：" + String(i.toolResults[0].content).slice(0, 200) : "工具里没有 " + pick + "：" + i.tools.filter((t) => t.startsWith("onto_")).join(",")}）`,
          };
        return call("e2", tool, { object: oid, ...(params ? { params } : {}) });
      }
      return { text: "好的。" };
    };
    scripts.set("〔E10a〕", actionScript("春季拉新 A", "onto_pause_campaign"));
    scripts.set(
      "〔E10b〕",
      actionScript("品牌词 B", "onto_adjust_campaign_budget", {
        daily_budget: 9000,
      }),
    );
    const cases = [
      {
        mark: "〔E10a〕",
        input: "〔E10a〕把春季拉新 A 暂停",
        object: "春季拉新 A",
        before: /投放中|进行中|开启/,
        after: /已暂停|暂停中/,
        name: "暂停",
      },
      {
        mark: "〔E10b〕",
        input: "〔E10b〕把品牌词 B 的日预算调到 9000",
        object: "品牌词 B",
        before: /5,?000/,
        after: /9,?000/,
        name: "调日预算",
      },
    ];
    for (const c of cases) {
      try {
        const s = await main.api("POST", "/sessions", {});
        const r = await runTo(main, s.id, c.input, { approve: () => false });
        if (!r.pending.length) {
          gate(
            "E10",
            false,
            `[${c.name}] 没有出确认卡：运行 ${r.run.status}，回答「${String(r.run.output ?? r.run.error ?? "").slice(0, 160)}」`,
          );
          continue;
        }
        for (const width of [1280, 420]) {
          const { ctx, page } = await open(main, { width });
          await page.goto(`${main.base}/#/c/${s.id}`);
          const card = page.locator("[data-approval]").first();
          await card.waitFor({ timeout: 15000 });
          await card.scrollIntoViewIfNeeded();
          const p = join(out, `E10-${c.name}-${width}.png`);
          await card.screenshot({ path: p }).catch(() => {});
          const text = (await card.innerText()).replace(/\s+/g, " ");
          const miss = [];
          if (!text.includes(c.object)) miss.push(`对象名「${c.object}」`);
          if (!c.before.test(text)) miss.push(`改前的值（${c.before}）`);
          if (!c.after.test(text)) miss.push(`改后的值（${c.after}）`);
          if (!/Meta/.test(text)) miss.push("平台名「Meta」");
          const ids = [
            ...(text.match(/\bonto_[a-z0-9_]+/g) ?? []),
            ...(text.match(
              /\b(?:obj|oid|act|run|ses|ontology|integration)_[0-9a-zA-Z]{6,}/g,
            ) ?? []),
            ...(text.match(/\bact_\d+/g) ?? []),
            ...(text.match(/\b12020\d{10}\b/g) ?? []),
            ...(text.match(/"[a-zA-Z_]+"\s*:/g) ?? []),
            ...(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []),
            ...(text.match(/[{}]/g) ? ["{…}"] : []),
            // 平台 / 定义里的原始取值（中文界面上该写成「投放中」「已暂停」）
            ...(
              text.match(
                /\b(?:active|paused|enabled|disabled|archived|deleted|removed|ACTIVE|PAUSED|ENABLED|ARCHIVED|DELETED|REMOVED)\b/g,
              ) ?? []
            ).map((v) => `原始取值 ${v}`),
          ];
          const okAll = !miss.length && !ids.length;
          gate(
            "E10",
            okAll,
            okAll
              ? `[${c.name} ${width}] 确认卡写了「${c.object}」、前后值、Meta，没有内部标识`
              : `[${c.name} ${width}] 会话「${c.input.replace(c.mark, "")}」的确认卡${miss.length ? "缺 " + miss.join("、") : ""}${miss.length && ids.length ? "；" : ""}${ids.length ? "有内部标识 " + [...new Set(ids)].slice(0, 6).join("、") : ""}；卡上文字：「${text.slice(0, 220)}」（${p}）`,
          );
          await ctx.close();
        }
        // 收尾：拒掉，免得留着运行
        for (const a of r.pending)
          await main
            .api("POST", `/actions/${a.id}/decision`, { approved: false })
            .catch(() => {});
      } catch (e) {
        gate("E10", false, `[${c.name}] 走查异常：` + (e?.message ?? e));
      }
    }
  }

  // ================================================================ F03：420 宽打开预览，关闭按钮与确认卡按钮可见可点
  if (main && want("F03")) {
    try {
      // 不用 sandbox 模式：执行环境里的命令也先问（前两步由走查直接允许，停在第三步的确认卡上）
      const s = await main.api("POST", "/sessions", {});
      const proj = join(sbxRoot, main.ws, s.id, "projects", "weekly");
      mkdirSync(proj, { recursive: true });
      writeFileSync(
        join(proj, "kumi-app.json"),
        JSON.stringify({
          manifestVersion: 2,
          name: "周报看板",
          permissions: ["user.read"],
        }),
      );
      writeFileSync(
        join(proj, "index.html"),
        `<!doctype html><meta charset="utf-8"><title>周报看板</title><h1>周报看板</h1><p>预览内容</p>`,
      );
      const previewPort = await freePort();
      const steps = [
        {
          name: "bash",
          args: {
            command: `cd projects/weekly && (nohup python3 -m http.server ${previewPort} --bind 0.0.0.0 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)`,
          },
        },
        {
          name: "preview_app",
          args: {
            port: previewPort,
            title: "周报看板",
            wait_seconds: 15,
            project: "projects/weekly",
          },
        },
        {
          name: "bash",
          args: { command: "echo GATE_PENDING_F03 && ls projects/weekly" },
        },
      ];
      scripts.set("〔F03〕", (i) => {
        const n = i.toolResults.length;
        if (n < steps.length)
          return call(`f${n}`, steps[n].name, steps[n].args);
        return { text: "好了。" };
      });
      const r = await runTo(main, s.id, "〔F03〕做个周报看板，再列一下文件", {
        approve: (a) => !JSON.stringify(a.args ?? {}).includes("GATE_PENDING"),
      });
      const pidFile = join(sbxRoot, main.ws, s.id, "projects", "pv.pid");
      if (existsSync(pidFile))
        pids.push(Number(readFileSync(pidFile, "utf8").trim()));
      if (!r.pending.length)
        throw new Error(
          `没有停在待确认的卡上：运行 ${r.run.status} ${String(r.run.error ?? "").slice(0, 200)}`,
        );
      for (const width of [420, 1280]) {
        const tag = `${width}`;
        const { ctx, page } = await open(main, { width });
        await page.goto(`${main.base}/#/c/${s.id}`);
        const openBtn = page.getByRole("button", { name: "打开预览" }).first();
        await openBtn.waitFor({ timeout: 30000 });
        await page
          .locator("[data-approval]")
          .first()
          .waitFor({ timeout: 15000 });
        await openBtn.scrollIntoViewIfNeeded();
        await openBtn.click();
        await page.waitForTimeout(1000);
        const p = await shot(page, `F03-${width}-打开预览`);
        const bad = [];
        // 「关闭预览」有两个（UX 审查 #21 95f3406c 起）：预览分栏页头的 ×（aria-label，必须不滚动就点得到），
        // 和会话里预览卡上的「关闭预览」（按钮文字，和确认卡按钮一样先滚到可见再看有没有被预览盖住）。两个都查
        const close = page.locator('button[aria-label="关闭预览"]').first();
        if (!(await close.count())) bad.push("找不到预览分栏的「关闭预览」");
        else {
          const h = await close.evaluate(hitCheck);
          if (h) bad.push(`预览分栏的「关闭预览」${h}`);
        }
        const cardClose = page.locator("[data-preview-close]").first();
        if (!(await cardClose.count())) bad.push("预览卡上找不到「关闭预览」");
        else {
          await cardClose.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          const h = await cardClose.evaluate(hitCheck);
          if (h) bad.push(`预览卡的「关闭预览」${h}`);
        }
        // 确认卡的按钮：先试着滚到可见（会话区自己能滚的话），再看有没有被预览盖住
        const card = page.locator("[data-approval]").first();
        for (const [label, loc] of [
          ["拒绝", card.getByRole("button", { name: "拒绝" }).first()],
          ["允许", card.locator("[data-approval-allow]").first()],
        ]) {
          if (!(await loc.count())) {
            bad.push(`确认卡上找不到「${label}」`);
            continue;
          }
          await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          const h = await loc.evaluate(hitCheck);
          if (h) bad.push(`确认卡「${label}」${h}`);
        }
        const p2 = await shot(page, `F03-${width}-确认卡按钮`);
        gate(
          "F03",
          !bad.length,
          bad.length
            ? `[${tag}] 有待确认的卡时点「打开预览」后：${bad.join("；")}（会话页 → 预览卡「打开预览」；${p} / ${p2}）`
            : `[${tag}] 打开预览后「关闭预览」与确认卡「拒绝」「允许」都可见、可点`,
        );
        await ctx.close();
      }
      for (const a of r.pending)
        await main
          .api("POST", `/actions/${a.id}/decision`, { approved: false })
          .catch(() => {});
    } catch (e) {
      gate("F03", false, "走查异常：" + (e?.message ?? e));
    }
  }

  // ================================================================ G06：等审批时再发一条，队列面板写「等你处理完上面的确认，再接着处理排队的消息」
  if (main && want("G06")) {
    const KEY = "等你处理完上面的确认，再接着处理排队的消息"; // 2026-10-14 主线定稿文案（门槛 G06）
    try {
      scripts.set("〔G06〕", (i) =>
        i.toolResults.length === 0
          ? call("g1", "bash", { command: "echo GATE_PENDING_G06" })
          : { text: "好了。" },
      );
      const s = await main.api("POST", "/sessions", {});
      const r = await runTo(main, s.id, "〔G06〕看看执行环境里有什么", {
        approve: () => false,
      });
      if (!r.pending.length)
        throw new Error(`没有停在待确认的卡上：运行 ${r.run.status}`);
      for (const lang of ["zh", "en", "ja"]) {
        await setLocale(main, lang);
        const expect =
          lang === "zh"
            ? KEY
            : hasTranslation(lang, KEY)
              ? translate(lang, KEY)
              : null;
        const { ctx, page } = await open(main, { width: 1280, lang });
        await page.goto(`${main.base}/#/c/${s.id}`);
        await page
          .locator("[data-approval]")
          .first()
          .waitFor({ timeout: 15000 });
        const box = page.locator("[data-composer]");
        await box.fill(`〔G06-${lang}〕顺便看看上周花了多少`);
        await page.keyboard.press("Enter");
        const panel = page
          .locator("ul")
          .filter({ has: page.locator(`text=〔G06-${lang}〕`) })
          .first();
        const shown = await panel.waitFor({ timeout: 8000 }).then(
          () => true,
          () => false,
        );
        const p = await shot(page, `G06-${lang}-排队面板`);
        const text = shown
          ? (await panel.innerText()).replace(/\s+/g, " ")
          : "";
        if (!shown)
          gate(
            "G06",
            false,
            `[${lang}] 等确认时再发一条，没出现排队面板（会话页 → 卡在确认卡 → 输入框发一句；${p}）`,
          );
        else if (!expect)
          gate(
            "G06",
            false,
            `[${lang}] 排队面板写的是「${text.slice(0, 120)}」；代码与 ${lang} 词典里都没有「${KEY}」这句（现有的是「处理完上面的确认或提问后，才会读到排队的消息」）（${p}）`,
          );
        else {
          const ok = text.includes(expect);
          gate(
            "G06",
            ok,
            ok
              ? `[${lang}] 排队面板写「${expect}」`
              : `[${lang}] 排队面板写的是「${text.slice(0, 120)}」，没有「${expect}」（代码里没有这句；现有的是「处理完上面的确认或提问后，才会读到排队的消息」）（${p}）`,
          );
        }
        await ctx.close();
      }
      await setLocale(main, "zh");
      for (const a of r.pending)
        await main
          .api("POST", `/actions/${a.id}/decision`, { approved: false })
          .catch(() => {});
    } catch (e) {
      gate("G06", false, "走查异常：" + (e?.message ?? e));
    }
  }

  // ================================================================ K04：en / ja 本体页、「用到」行没有中文本体标题
  if (main && want("K04")) {
    const d11 = main.seed.ontologies["双 11 投放"];
    for (const lang of ["en", "ja"]) {
      try {
        await setLocale(main, lang);
        const { ctx, page } = await open(main, { width: 1280, lang });
        const pages = [
          ["本体总览", "/#/ontology", "[data-ontology-core-card], main h1"],
          ["公共本体", "/#/ontology/core", "[data-ontology-tabs], main h1"],
          [
            "场景本体「双 11 投放」",
            `/#/ontology/${d11.id}`,
            "[data-ontology-tabs], main h1",
          ],
          ["会话「用到」行", `/#/c/${b06Session}`, "[data-sources-line]"],
        ];
        for (const [name, path, sel] of pages) {
          await page.goto(main.base + path);
          await page
            .locator(sel)
            .first()
            .waitFor({ timeout: 15000 })
            .catch(() => {});
          await page.waitForTimeout(800);
          let scope = "body";
          if (name.startsWith("会话")) {
            // 展开出处面板：面板里每个本体写公共本体 / 场景本体
            await page
              .locator("[data-sources-line] button[aria-expanded]")
              .first()
              .click()
              .catch(() => {});
            await page.waitForTimeout(300);
            scope = "[data-sources-line]";
          }
          const hits =
            scope === "body"
              ? await page.evaluate(zhOntologyTitles)
              : await page
                  .locator(scope)
                  .first()
                  .evaluate((el) =>
                    [
                      ...new Set(
                        [
                          ...el.querySelectorAll(
                            "[data-source-chip], [data-sources-panel] li > div, [data-sources-panel] li > div > *",
                          ),
                        ]
                          .map((x) => x.innerText.replace(/\s+/g, " ").trim())
                          .filter((x) => /公共本体|场景本体|本体/.test(x)),
                      ),
                    ].map((x) => `「${x.slice(0, 60)}」`),
                  )
                  .catch(() => ["找不到「用到：」行"]);
          // 「本体」单字也算没翻译，但用户起的本体名里可能有（种子里的名字都不带「本体」二字）
          const p = await shot(page, `K04-${lang}-${name}`);
          gate(
            "K04",
            !hits.length,
            hits.length
              ? `[${lang}] ${name}（${path}）有中文本体标题：${hits.slice(0, 5).join("、")}（${p}）`
              : `[${lang}] ${name} 没有中文本体标题`,
          );
        }
        await ctx.close();
      } catch (e) {
        gate("K04", false, `[${lang}] 走查异常：` + (e?.message ?? e));
      }
    }
    await setLocale(main, "zh");
  }

  // ================================================================ K10：三语最长文案不截断、不横向溢出
  if (main && want("K10")) {
    const PAGES = [
      ["首页", "/#/", "[data-composer]"],
      ["会话", `/#/c/${b06Session}`, "[data-transcript]"],
      ["本体总览", "/#/ontology", "main h1"],
      ["公共本体", "/#/ontology/core", "[data-ontology-tabs], main h1"],
      ...SETTINGS_TABS.map((tab) => [
        `设置-${tab}`,
        `/#/settings/${tab}`,
        "main h1, main h2",
      ]),
      ["资产", "/#/assets", "main h1"],
      // 评估收进「Kumi 助手 → 质量」（一致性审查附录 A-6）
      ["质量-概览", "/#/settings/assistant/quality", "main h1, main h2"],
      ["质量-运行", "/#/settings/assistant/quality/runs", "main h1, main h2"],
      ["质量-评估集", "/#/settings/assistant/quality/sets", "main h1, main h2"],
    ];
    for (const lang of ["en", "ja"]) {
      await setLocale(main, lang);
      for (const width of [1280, 420]) {
        const { ctx, page } = await open(main, { width, height: 900, lang });
        for (const [name, path, sel] of PAGES) {
          try {
            await page.goto(main.base + path);
            await page
              .locator(sel)
              .first()
              .waitFor({ timeout: 15000 })
              .catch(() => {});
            await page.waitForTimeout(700);
            const bad = await page.evaluate(truncationCheck);
            const p = bad.length
              ? await shot(page, `K10-${lang}-${width}-${name}`)
              : "";
            gate(
              "K10",
              !bad.length,
              bad.length
                ? `[${lang} ${width}] ${name}（${path}）：${bad.slice(0, 4).join("；")}${bad.length > 4 ? `；等 ${bad.length} 处` : ""}（${p}）`
                : `[${lang} ${width}] ${name} 无截断、无横向溢出`,
            );
          } catch (e) {
            gate(
              "K10",
              false,
              `[${lang} ${width}] ${name} 走查异常：` + (e?.message ?? e),
            );
          }
        }
        await ctx.close();
      }
    }
    await setLocale(main, "zh");
  }

  // ================================================================ M02 / M04：全部页面与对话框在 1280 / 420 完整、无遮挡、无截断
  // M02 中文，M04 en / ja。页面同 K10；每页再打开最多 3 个对话框（「新建 / 邀请 / 添加」类按钮或 aria-haspopup=dialog）量一遍，Esc 关掉，不提交。
  if (main && (want("M02") || want("M04"))) {
    const PAGES = [
      ["首页", "/#/", "[data-composer]"],
      ["会话", `/#/c/${b06Session}`, "[data-transcript]"],
      ["本体总览", "/#/ontology", "main h1"],
      ["公共本体", "/#/ontology/core", "[data-ontology-tabs], main h1"],
      ...SETTINGS_TABS.map((tab) => [`设置-${tab}`, `/#/settings/${tab}`, "main h1, main h2"]),
      ["资产", "/#/assets", "main h1"],
      // 评估收进「Kumi 助手 → 质量」（一致性审查附录 A-6）
      ["质量-概览", "/#/settings/assistant/quality", "main h1, main h2"],
      ["质量-运行", "/#/settings/assistant/quality/runs", "main h1, main h2"],
      ["质量-评估集", "/#/settings/assistant/quality/sets", "main h1, main h2"],
    ];
    const OPENERS = /^(新建|邀请|添加|上传|New|Invite|Add|Upload|新規|招待|追加|アップロード)/;
    for (const [row, langs] of [["M02", ["zh"]], ["M04", ["en", "ja"]]]) {
      if (!want(row)) continue;
      for (const lang of langs) {
        await setLocale(main, lang);
        for (const width of [1280, 420]) {
          const { ctx, page } = await open(main, { width, height: 860, lang });
          for (const [name, path, sel] of PAGES) {
            try {
              await page.goto(main.base + path);
              await page.locator(sel).first().waitFor({ timeout: 15000 }).catch(() => {});
              await page.waitForTimeout(600);
              const bad = await page.evaluate(geometryCheck, null);
              const p = bad.length ? await shot(page, `${row}-${lang}-${width}-${name}`) : "";
              gate(row, !bad.length, bad.length ? `[${lang} ${width}] ${name}（${path}）：${bad.slice(0, 4).join("；")}${bad.length > 4 ? `；等 ${bad.length} 处` : ""}（${p}）` : `[${lang} ${width}] ${name} 完整、无遮挡`);
              // 对话框
              const triggers = await page.evaluate((src) => {
                const re = new RegExp(src);
                const out = [];
                for (const b of document.querySelectorAll("main button, header button")) {
                  const t = (b.textContent || b.getAttribute("aria-label") || "").trim();
                  if (b.disabled || !b.getBoundingClientRect().width) continue;
                  if (b.getAttribute("aria-haspopup") === "dialog" || re.test(t)) out.push(t);
                }
                return [...new Set(out)].slice(0, 3);
              }, OPENERS.source);
              for (const t of triggers) {
                const btn = page.locator("main button, header button").filter({ hasText: t }).first();
                if (!(await btn.count())) continue;
                await btn.click({ timeout: 3000 }).catch(() => {});
                const dlg = page.locator('[role="dialog"], [role="alertdialog"]').last();
                const opened = await dlg.waitFor({ state: "visible", timeout: 2500 }).then(() => true).catch(() => false);
                if (opened) {
                  await page.waitForTimeout(300);
                  const dbad = await page.evaluate(geometryCheck, '[role="dialog"]:last-of-type, [role="alertdialog"]:last-of-type');
                  const dp = dbad.length ? await shot(page, `${row}-${lang}-${width}-${name}-dialog-${t.slice(0, 8)}`) : "";
                  gate(row, !dbad.length, dbad.length ? `[${lang} ${width}] ${name} 的对话框「${t}」：${dbad.slice(0, 3).join("；")}（${dp}）` : `[${lang} ${width}] ${name} 的对话框「${t}」完整、无遮挡`);
                }
                await page.keyboard.press("Escape").catch(() => {});
                await page.waitForTimeout(250);
                // 菜单（不是对话框）也关掉；回到原页面
                if (!page.url().endsWith(path.replace(/^\//, ""))) await page.goto(main.base + path).catch(() => {});
              }
            } catch (e) {
              gate(row, false, `[${lang} ${width}] ${name} 走查异常：` + (e?.message ?? e));
            }
          }
          await ctx.close();
        }
      }
    }
    await setLocale(main, "zh");
  }

  // ================================================================ N05：40 个本体的总览、概览、地图
  if (main && want("N05")) {
    try {
      const { ctx, page } = await open(main, {
        width: 1280,
        height: 800,
        ws: main.scaleWs,
      });
      await page.goto(main.base + "/#/");
      await page.locator("[data-composer]").waitFor({ timeout: 15000 });
      // 总览：从首页点侧栏「本体」到 40 个本体都列出来（公共本体卡 + 39 个场景）
      const times = [];
      let count = 0;
      for (let k = 0; k < 3; k++) {
        await page.goto(main.base + "/#/");
        await page.locator("[data-composer]").waitFor({ timeout: 15000 });
        await page.waitForTimeout(300);
        const t0 = await page.evaluate(() => performance.now());
        await page.evaluate(() => (location.hash = "#/ontology"));
        await page
          .waitForFunction(
            () =>
              document.querySelector("[data-ontology-core-card]") &&
              document.querySelectorAll("[data-ontology-scenario]").length >=
                39,
            null,
            { timeout: 15000 },
          )
          .catch(() => {});
        const t1 = await page.evaluate(() => performance.now());
        count = await page.locator("[data-ontology-scenario]").count();
        times.push(Math.round(t1 - t0));
      }
      const med = [...times].sort((a, b) => a - b)[1];
      const p1 = await shot(page, "N05-本体总览-40");
      gate(
        "N05",
        count >= 39 && med <= 1000,
        count >= 39
          ? `本体总览列出公共本体 + ${count} 个场景用了 ${times.join(" / ")}ms（中位 ${med}ms${med <= 1000 ? "" : "，超过 1 秒"}）${med > 1000 ? `（${p1}）` : ""}`
          : `本体总览 15 秒内只列出 ${count} 个场景（应为 39）（${p1}）`,
      );
      // 公共本体概览（45 个类型）：从总览点公共本体卡到概览出现
      {
        const t0 = await page.evaluate(() => performance.now());
        await page.evaluate(() => (location.hash = "#/ontology/core"));
        const ok = await page
          .waitForFunction(
            () => document.querySelector("[data-ontology-overview]"),
            null,
            { timeout: 15000 },
          )
          .then(
            () => true,
            () => false,
          );
        const dt = Math.round(
          (await page.evaluate(() => performance.now())) - t0,
        );
        const p = await shot(page, "N05-公共本体概览-45类型");
        gate(
          "N05",
          ok && dt <= 1000,
          ok
            ? `公共本体概览（45 个类型）${dt}ms 出现${dt <= 1000 ? "" : "（超过 1 秒）"}${dt > 1000 ? `（${p}）` : ""}`
            : `公共本体概览 15 秒内没出现（${p}）`,
        );
      }
      // 本体地图：关系页签首屏不超出 1280 宽
      {
        await page.goto(main.base + "/#/ontology/core?tab=links");
        const ok = await page
          .locator("[data-ontology-graph], [data-ontology-map-overview]")
          .first()
          .waitFor({ timeout: 15000 })
          .then(
            () => true,
            () => false,
          );
        await page.waitForTimeout(600);
        const p = await shot(page, "N05-本体地图-1280");
        if (!ok)
          gate("N05", false, `公共本体关系页签 15 秒内没画出地图（${p}）`);
        else {
          const g = await page.evaluate(() => {
            const bad = [];
            const se = document.scrollingElement;
            if (se.scrollWidth > se.clientWidth + 1)
              bad.push(`页面横向溢出 ${se.scrollWidth}>${se.clientWidth}`);
            const el =
              document.querySelector("[data-ontology-map-overview]") ||
              document.querySelector("[data-ontology-graph]");
            const r = el.getBoundingClientRect();
            if (r.right > innerWidth + 1 || r.left < -1)
              bad.push(
                `地图出了 ${innerWidth} 宽（${Math.round(r.left)}–${Math.round(r.right)}）`,
              );
            for (let p = el; p && p !== document.body; p = p.parentElement)
              if (
                p.scrollWidth > p.clientWidth + 1 &&
                /auto|scroll/.test(getComputedStyle(p).overflowX)
              )
                bad.push(
                  `地图容器要横向滚动 ${p.scrollWidth}>${p.clientWidth}`,
                );
            const kids = [
              ...el.querySelectorAll(
                "[data-ontology-map-overview-block], [data-ontology-node], [data-ontology-map-block]",
              ),
            ];
            const out = kids.filter((k) => {
              const b = k.getBoundingClientRect();
              return b.width && (b.right > innerWidth + 1 || b.left < -1);
            });
            if (out.length) bad.push(`${out.length} 个块 / 卡片在 1280 宽之外`);
            return {
              bad,
              kind: el.hasAttribute("data-ontology-map-overview")
                ? "连通块概览"
                : "关系图",
              width: Math.round(r.width),
              blocks: kids.length,
            };
          });
          gate(
            "N05",
            !g.bad.length,
            g.bad.length
              ? `本体地图（${g.kind}）首屏：${g.bad.join("；")}（${p}）`
              : `本体地图首屏是${g.kind}（${g.blocks} 块 / 卡片），宽 ${g.width}px，没超出 1280`,
          );
          // 进最大的一块（14 个类型）：关系图也不超出 1280 宽
          const block = page
            .locator("[data-ontology-map-overview-block]")
            .first();
          if (await block.count()) {
            await block.click();
            const drawn = await page
              .locator("[data-ontology-graph]")
              .first()
              .waitFor({ timeout: 10000 })
              .then(
                () => true,
                () => false,
              );
            await page.waitForTimeout(600);
            const p2 = await shot(page, "N05-本体地图-最大一块-1280");
            const b = drawn
              ? await page.evaluate(() => {
                  const bad = [];
                  const se = document.scrollingElement;
                  if (se.scrollWidth > se.clientWidth + 1)
                    bad.push(
                      `页面横向溢出 ${se.scrollWidth}>${se.clientWidth}`,
                    );
                  const g = document.querySelector("[data-ontology-graph]");
                  const r = g.getBoundingClientRect();
                  if (r.right > innerWidth + 1 || r.left < -1)
                    bad.push(
                      `关系图出了 ${innerWidth} 宽（${Math.round(r.left)}–${Math.round(r.right)}）`,
                    );
                  const n = [
                    ...g.querySelectorAll("[data-ontology-node]"),
                  ].filter((k) => {
                    const x = k.getBoundingClientRect();
                    return (
                      x.width && (x.right > r.right + 1 || x.left < r.left - 1)
                    );
                  }).length;
                  if (n)
                    bad.push(`${n} 张类型卡片在画布之外（要横向拖动才看得到）`);
                  return bad;
                })
              : ["点开后没画出关系图"];
            gate(
              "N05",
              !b.length,
              b.length
                ? `本体地图进最大一块后：${b.join("；")}（${p2}）`
                : "本体地图进最大一块后关系图没超出 1280 宽",
            );
          }
        }
      }
      await ctx.close();
    } catch (e) {
      gate("N05", false, "走查异常：" + (e?.message ?? e));
    }
  }

  // ================================================================ F05：执行服务未开通时打开预览
  if (want("F05")) {
    try {
      const dataDir = mkdtempSync(join(tmpdir(), "kumi-gate-walk-f05-"));
      const prep = lastJson(
        await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], {
          ...walkthroughEnv({ DATA_DIR: dataDir }),
          GATE_WALK_MODE: "f05",
          WALK_EMAIL: EMAIL,
          WALK_PASSWORD: PASSWORD,
        }),
        "准备（F05）",
      );
      const srv = await startKumi({ DATA_DIR: dataDir });
      procs.push(srv.proc);
      const f = {
        ...srv,
        cookie: await login(srv.base, EMAIL, PASSWORD),
        ws: prep.workspaceId,
      };
      const PATTERN = {
        zh: /请联系平台管理员/,
        en: /contact (?:your |the )?(?:platform )?admin/i,
        ja: /プラットフォーム管理者.*(?:連絡|問い合わせ|お問い合わせ)/,
      };
      for (const lang of ["zh", "en", "ja"]) {
        for (const width of [1280, 420]) {
          await setLocale(f, lang);
          const { ctx, page, errs } = await open(f, { width, lang });
          await page.goto(`${f.base}/#/assets/${prep.assetId}`);
          const runTab = page
            .getByRole("radio", {
              name: {
                zh: "运行预览",
                en: "Run preview",
                ja: translate("ja", "运行预览"),
              }[lang],
            })
            .first();
          await runTab.waitFor({ timeout: 15000 });
          await runTab.click();
          const startBtn = page
            .getByRole("button", { name: translate(lang, "启动预览") })
            .first();
          const hasStart = await startBtn.waitFor({ timeout: 8000 }).then(
            () => true,
            () => false,
          );
          if (hasStart) await startBtn.click();
          const alert = page.locator('[role="alert"]').first();
          await alert.waitFor({ timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(500);
          const p = await shot(page, `F05-${lang}-${width}-预览失败`);
          const text = (await alert.innerText().catch(() => "")).replace(
            /\s+/g,
            " ",
          );
          const mainText = (
            await page
              .locator("main")
              .innerText()
              .catch(() => "")
          ).trim();
          const bad = [];
          if (!hasStart) bad.push("资产页「运行预览」里没有「启动预览」");
          if (!text) bad.push("预览区没有写原因");
          else if (!PATTERN[lang].test(text))
            bad.push(
              `预览区只写了「${text.slice(0, 100)}」，没有「请联系平台管理员」（${lang}）`,
            );
          if (mainText.length < 20) bad.push("页面几乎是空白");
          if (errs.length) bad.push(`页面错误：${errs[0].slice(0, 100)}`);
          gate(
            "F05",
            !bad.length,
            bad.length
              ? `[${lang} ${width}] 执行服务未开通时资产页「运行预览 → 启动预览」：${bad.join("；")}（${p}）`
              : `[${lang} ${width}] 预览区写「${text.slice(0, 80)}」`,
          );
          await ctx.close();
        }
      }
    } catch (e) {
      gate("F05", false, "走查异常：" + (e?.message ?? e));
    }
  }

  for (const row of ALL_ROWS)
    if (want(row) && !results.some((r) => r.row === row))
      gate(row, false, "走查没有跑到这一行（前面的准备失败）");
} catch (e) {
  console.error("走查异常：" + (e?.stack || e));
  for (const row of ALL_ROWS)
    if (want(row) && !results.some((r) => r.row === row))
      gate(
        row,
        false,
        "走查准备失败：" + String(e?.message ?? e).slice(0, 300),
      );
} finally {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await browser?.close().catch(() => {});
  for (const p of procs) p.kill();
  executor.close();
  await fake.close().catch(() => {});
  await model.close();
}
const failed = results.filter((r) => !r.ok).length;
log(
  `完成：${results.length} 项检查，${failed} 项不达标，用时 ${Math.round((Date.now() - T0) / 1000)} 秒；截图在 ${out}`,
);
process.exit(failed ? 1 : 0);
