// 发布门槛表 M 类的交互走查（server/evals/gate.ts 的 M01、M03、M05、M06、M07、M08、M11；
// 设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5，计划 G4「M 类的新走查」）。
// 生产构建 + 脚本模型（不调真实模型）+ 本地执行器；随机端口、临时数据目录，不碰 3008、不读 .env。
//   M01 五态：主要页面用 page.route 对页面自己的数据接口注入 空 / 慢（加载态）/ 部分 / 错误（5xx）/ 403，查文案与下一步、无白屏、无 undefined / null / NaN
//   M03 超长文本：80 字会话名、40 字本体名 / 类型名、长数字；被截断的要带全文提示（title / aria-label / tooltip），表格数字不换行，无横向溢出（中英日）
//   M05 键盘：只用 Tab / Enter / Esc 完成确认卡（允许 / 拒绝）、提问卡（选项 + 提交）、设置保存；焦点环可见；对话框关闭后焦点回触发处
//   M06 读屏名称：各页所有 button / [role=button] 都有可读名称（中英日；英文界面里不能是没翻译的中文）
//   M07 即时反馈：发送、允许、保存点击后 ≤100ms 进入进行中状态；复制成功有 toast；复制图片
//   M08 可撤回：移到回收站、吊销 / 撤销 / 移除、自动运行都有「撤销」toast（≥5 秒）或确认框
//   M11 没权限的不显示、不置灰：成员、查看者看到的 disabled 能力入口（所有者同处不 disabled、也没有说明的）
// 输出：每个检查一行 `GATE <行号> PASS|FAIL <说明>`；有 FAIL 时退出码 1。
// 用法：先构建到任意目录（不必是 dist/），再
//   KUMI_SERVER_JS=<server.js> [KUMI_CLIENT_DIR=<client 目录>] node --import tsx scripts/interaction-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、KUMI_CLIENT_DIR（默认 server.js 同目录的 client/）、CHROME_PATH、
//   WALK_OUT（截图目录，默认 /tmp/kumi-gate-t2/shots）、GATE_ROWS（只跑这些行，例如 M01,M05）、WALK_CONCURRENCY（M01 / M06 并行的页数，默认 4）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = process.env.KUMI_SERVER_JS || "dist/server.js";
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = process.env.WALK_OUT || "/tmp/kumi-gate-t2/shots";
mkdirSync(out, { recursive: true });
const ALL_ROWS = ["M01", "M03", "M05", "M06", "M07", "M08", "M11"];
const ROWS = new Set(
  (process.env.GATE_ROWS || ALL_ROWS.join(","))
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean),
);
const CONCURRENCY = Math.max(1, Number(process.env.WALK_CONCURRENCY) || 4);
const WIDTHS = [1280, 420];
const LOCALES = [
  ["zh", "zh-CN"],
  ["en", "en-US"],
  ["ja", "ja-JP"],
];
const started = Date.now();

// ---- 输出 ------------------------------------------------------------------------------------------------
let failCount = 0;
/** 一行的结论：problems 为空 → 一行 PASS；否则每条一行 FAIL（同一行太多时合并尾巴） */
const report = (row, problems, passText) => {
  if (!problems.length) return void console.log(`GATE ${row} PASS ${passText}`);
  failCount += problems.length;
  const uniq = [...new Set(problems)];
  for (const p of uniq.slice(0, 40))
    console.log(`GATE ${row} FAIL ${p.replace(/\s+/g, " ")}`);
  if (uniq.length > 40)
    console.log(
      `GATE ${row} FAIL 另有 ${uniq.length - 40} 条同类问题（截图与明细在 ${out}）`,
    );
};

// ---- 服务、假模型、执行器 ---------------------------------------------------------------------------------
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const rootDir = mkdtempSync(join(tmpdir(), "kumi-interaction-walk-sbx-"));
const executor = createLocalExecutor({ rootDir, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const executorBase = `http://127.0.0.1:${executor.address().port}/`;
const model = await startScriptedModel();
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [SERVER_JS, "--production"], {
  env: walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-interaction-walk-")),
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    CF_SANDBOX_URL: executorBase,
    CF_SANDBOX_TOKEN: "walk",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
    ...(process.env.KUMI_CLIENT_DIR
      ? { KUMI_CLIENT_DIR: process.env.KUMI_CLIENT_DIR }
      : {}),
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++)
  await new Promise((r) => setTimeout(r, 100));

// ---- 走查数据 -------------------------------------------------------------------------------------------
const fit = (s, n) =>
  [...s.repeat(Math.ceil(n / [...s].length) + 1)].slice(0, n).join("");
/** 80 字会话名、40 字本体名 / 类型名、长资产名（中文按字计） */
const LONG_SESSION = fit(
  "2026年双11大促全渠道投放复盘：小红书抖音B站天猫旗舰店京东自营与达人合作的效果拆解、预算再分配与下季度节奏规划",
  80,
);
const LONG_ONTO = fit(
  "跨境电商全渠道营销与会员生命周期运营场景本体（日本站含历史订单）",
  40,
);
const LONG_TYPE = fit(
  "达人合作投放批次与内容共创排期计划（含多平台分发记录）",
  40,
);
const LONG_ASSET = fit(
  "2026 年第三季度全渠道投放复盘与预算再分配建议书（终版 · 已经过财务与品牌两轮审阅）",
  60,
);
const LONG_NUMBERS = [123456789012345, 98765432109876.5, 1234567890123];
/** 用户内容：查「英文界面里有没翻译的中文」时先去掉 */
const USER_TEXT = [
  LONG_SESSION,
  LONG_ONTO,
  LONG_TYPE,
  LONG_ASSET,
  "王小明的工作空间",
  "王小明",
  "周敏",
  "李查看",
  "演示模型",
  "10 月投放复盘",
  "投放周报",
  "营销活动",
  "名称",
  "编号",
  "预算",
  "双 11",
  "新会话",
  "提问会话",
  "确认会话",
];

const QUESTION = {
  title: "这次活动的目标是什么？",
  form: {
    type: "object",
    properties: {
      goal: {
        type: "string",
        title: "目标",
        oneOf: [
          { const: "acquire", title: "拉新" },
          { const: "convert", title: "转化" },
        ],
        "x-kumi-widget": "choice",
      },
    },
    required: ["goal"],
  },
};
const TABLE_CARD = {
  type: "table",
  title: "各渠道投放明细（长数字）",
  data: {
    columns: [
      { key: "name", label: "渠道", type: "text" },
      { key: "spend", label: "花费", type: "number" },
      { key: "imp", label: "曝光", type: "number" },
    ],
    rows: [
      { name: "Meta", spend: LONG_NUMBERS[0], imp: LONG_NUMBERS[2] },
      { name: "Google", spend: LONG_NUMBERS[1], imp: LONG_NUMBERS[0] },
    ],
  },
};
model.setScript("kumi-walk", (i) => {
  const u = i.lastUser;
  if (
    /起标题|write titles|タイトル/.test(i.system.slice(0, 400)) ||
    !i.tools.length
  )
    return { text: "会话" };
  const n = i.toolResults.length;
  if (u.includes("[表格]"))
    return n === 0 && i.tools.includes("show_card")
      ? { calls: [{ id: "c_tab", name: "show_card", args: TABLE_CARD }] }
      : {
          text: `渠道明细见上表，总花费 ${LONG_NUMBERS[0].toLocaleString("en")}。`,
        };
  if (u.includes("[提问]"))
    return n === 0
      ? { calls: [{ id: "c_ask", name: "ask_user", args: QUESTION }] }
      : { text: "收到，按你的选择来。" };
  if (u.includes("[写入]"))
    return n === 0
      ? {
          calls: [
            {
              id: "c_bash",
              name: "bash",
              args: { command: "echo walk > walk.txt" },
            },
          ],
        }
      : { text: "写好了。" };
  if (u.includes("[慢]"))
    return { text: "好的，我们一步步来。", delayMs: 1500 };
  return { text: "好的，我们一步步来。先说说你要分析什么？" };
});

const errorsOut = [];
const pids = [];
let browser;
const H = (ck, ws) => ({
  "content-type": "application/json",
  origin: base,
  cookie: ck,
  ...(ws ? { "x-workspace-id": ws } : {}),
});
let WS = "";
const apiAs = (ck) => async (method, path, body) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: H(ck, WS),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  if (r.status >= 400)
    throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};

try {
  const setup = await fetch(base + "/api/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({
      email: "owner@example.com",
      name: "王小明",
      password: "interaction-walk-1",
    }),
  });
  if (setup.status !== 200)
    throw new Error("setup 失败：" + (await setup.text()) + logs.slice(-2000));
  const ownerCk = setup.headers.get("set-cookie").split(";")[0];
  const api = apiAs(ownerCk);
  WS = (await api("GET", "/bootstrap")).workspace.id;
  await api("POST", "/resources", {
    kind: "provider",
    name: "演示模型",
    data: {
      protocol: "openai",
      baseUrl: model.base,
      model: "kumi-walk",
      contextWindow: 32000,
      maxRetries: 0,
    },
    secret: "k",
  });
  const invite = async (email, role, name) => {
    const inv = await api("POST", "/members", { email, role });
    const token = String(inv.inviteUrl).split("#/invite/")[1];
    const acc = await fetch(base + `/api/invites/${token}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ name, password: "interaction-walk-1" }),
    });
    if (acc.status >= 400)
      throw new Error("接受邀请失败：" + (await acc.text()));
    return acc.headers.get("set-cookie").split(";")[0];
  };
  const memberCk = await invite("member@example.com", "member", "周敏");
  const viewerCk = await invite("viewer@example.com", "viewer", "李查看");
  await api("POST", "/members", {
    email: "pending@example.com",
    role: "member",
  }); // 待接受的邀请（M08 撤销邀请）

  const waitRun = async (
    runId,
    done = (r) => !["running", "awaiting_approval"].includes(r.status),
    apiFn = api,
  ) => {
    for (let i = 0; i < 300; i++) {
      const r = await apiFn("GET", `/runs/${runId}`);
      if (done(r)) return r;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("运行没有到达预期状态：" + runId);
  };
  /** 新会话里发一句，等运行停下（完成或等确认） */
  const runInNew = async (name, input, apiFn = api) => {
    const s = await apiFn("POST", "/sessions", {});
    await apiFn("PATCH", `/sessions/${s.id}`, { name });
    const run = await apiFn("POST", `/sessions/${s.id}/runs`, { input });
    const r = await waitRun(
      run.runId,
      (x) => !["running"].includes(x.status),
      apiFn,
    );
    return { id: s.id, runId: run.runId, run: r };
  };
  // 会话：80 字会话名（带表格卡片与长数字）、普通会话
  const longSess = await runInNew(LONG_SESSION, "[表格] 看一下各渠道花费");
  if (longSess.run.status === "awaiting_approval")
    for (const ap of longSess.run.approvals ?? [])
      await api("POST", `/runs/${longSess.runId}/approvals/${ap.id}`, {
        decision: "approve",
      }).catch(() => {});
  await waitRun(longSess.runId);
  const plainSess = await runInNew("10 月投放复盘", "你好");
  const memberSess = await runInNew("新会话", "你好", apiAs(memberCk));
  // 本体：类型名 40 字、对象带长数字；场景名 40 字
  const cur = await api("GET", "/ontology/core");
  const core = {
    types: [
      {
        name: "initiative",
        title: LONG_TYPE,
        description: "团队策划的一次营销活动",
        kind: "entity",
        origin: "native",
        storage: "stored",
        primaryKey: ["code"],
        titleProperty: "name",
        properties: [
          {
            name: "code",
            title: "编号",
            type: "identifier",
            description: "活动编号",
          },
          {
            name: "name",
            title: "名称",
            type: "text",
            required: true,
            description: "活动名称",
          },
          {
            name: "budget",
            title: "预算",
            type: "currency",
            currency: "CNY",
            description: "批下来的预算",
          },
        ],
      },
    ],
    links: [],
    constraints: [],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
  };
  const d = await api("PUT", "/ontology/core/draft", {
    definition: core,
    expectedDraftHash: cur.data.draftHash,
  });
  await api("POST", "/ontology/core/publish", {
    expectedDraftHash: d.data.draftHash,
  });
  for (const [i, b] of LONG_NUMBERS.entries())
    await api("POST", "/ontology/objects/initiative", {
      value: {
        code: `c${i}`,
        name: i === 0 ? LONG_SESSION.slice(0, 40) : `双 11 · ${i}`,
        budget: b,
      },
    });
  const scene = await api("POST", "/ontology/scenarios", {
    name: LONG_ONTO,
    slug: "walk_long",
  }).catch((e) => (errorsOut.push("建场景失败：" + e.message), null));
  // 资产：长名字的、普通的；工作空间链接（M08 撤销链接）
  const asset = await api("POST", "/resources", {
    kind: "artifact",
    name: LONG_ASSET,
    data: {
      format: "html",
      content: "<h1>复盘</h1>",
      description: "",
      agentId: "",
      sessionId: "",
    },
  });
  const asset2 = await api("POST", "/resources", {
    kind: "artifact",
    name: "投放周报",
    data: {
      format: "html",
      content: "<h1>周报</h1>",
      description: "",
      agentId: "",
      sessionId: "",
    },
  });
  await api("POST", `/assets/${asset2.id}/links`, {
    audience: "workspace",
  }).catch((e) => errorsOut.push("建分享链接失败：" + e.message));
  await api("POST", "/api-keys", { name: "走查用 Key", role: "member" });

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (
    width,
    { ck = ownerCk, locale = "zh-CN", height = 860 } = {},
  ) => {
    const ctx = await browser.newContext({
      viewport: { width, height },
      locale,
    });
    await ctx.addCookies([
      {
        name: ck.split("=")[0],
        value: ck.split("=").slice(1).join("="),
        url: base,
      },
    ]);
    await ctx.addInitScript((w) => {
      try {
        localStorage.setItem("kumi-workspace", w);
      } catch {
        /* 沙箱 iframe（资产预览）没有 localStorage */
      }
    }, WS);
    const page = await ctx.newPage();
    page.on("pageerror", (e) =>
      errorsOut.push(`[页面脚本错误 ${width}] ${String(e).slice(0, 200)}`),
    );
    return { ctx, page };
  };
  const setLocale = async (ck, l) =>
    apiAs(ck)("PATCH", "/auth/locale", { locale: l });
  let shotN = 0;
  const shot = async (page, name) => {
    await page
      .screenshot({
        path: join(
          out,
          `${String(++shotN).padStart(3, "0")}-${name.replace(/[\\/:*?"<>|\s]+/g, "_")}.png`,
        ),
      })
      .catch(() => {});
  };
  /** 等页面安定：main 出现、骨架 / aria-busy 消失、main 里有字（最多 maxMs） */
  const settle = async (page, maxMs = 6000) => {
    await page
      .locator("main")
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < maxMs) {
      const busy = await page
        .evaluate(() => {
          const m = document.querySelector("main");
          if (!m) return true;
          const vis = (e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          return (
            [
              ...m.querySelectorAll(
                '[aria-busy="true"],.animate-pulse,[data-slot="skeleton"]',
              ),
            ].some(vis) || !m.innerText.trim()
          );
        })
        .catch(() => true);
      if (!busy) break;
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(350);
  };
  const go = async (page, hash, maxMs) => {
    await page.goto(base + "/" + hash);
    await settle(page, maxMs);
  };
  /** 跑一组任务，最多 n 个并行 */
  const pool = async (items, n, fn) => {
    const queue = [...items];
    await Promise.all(
      Array.from({ length: Math.min(n, queue.length) }, async () => {
        while (queue.length) await fn(queue.shift());
      }),
    );
  };

  // 主要页面（hash、角色）。chat 用 80 字会话名的那个会话
  const PAGES = [
    { key: "首页", hash: "#/" },
    { key: "会话", hash: `#/c/${longSess.id}`, owner: true },
    { key: "全部会话", hash: "#/sessions" },
    { key: "本体总览", hash: "#/ontology" },
    { key: "公共本体概览", hash: "#/ontology/core" },
    { key: "公共本体类型", hash: "#/ontology/core?tab=types" },
    {
      key: "公共本体对象",
      hash: "#/ontology/core?tab=objects&type=initiative",
    },
    ...(scene ? [{ key: "场景本体", hash: `#/ontology/${scene.id}` }] : []),
    { key: "资产库", hash: "#/assets" },
    { key: "资产详情", hash: `#/assets/${asset2.id}` },
    { key: "连接与能力-工具", hash: "#/connections/tools" },
    { key: "连接与能力-MCP", hash: "#/connections/mcp" },
    { key: "连接与能力-技能", hash: "#/connections/skills" },
    { key: "连接与能力-记忆", hash: "#/connections/memory" },
    { key: "连接与能力-系统集成", hash: "#/connections/integrations" },
    { key: "连接与能力-Agent", hash: "#/connections/agents" },
    { key: "应用-发现", hash: "#/apps" },
    { key: "应用-我的", hash: "#/apps/mine" },
    { key: "应用-已安装", hash: "#/apps/installed" },
    { key: "评估", hash: "#/evals" },
    { key: "设置-Kumi助手", hash: "#/settings/assistant" },
    { key: "设置-模型", hash: "#/settings/models" },
    { key: "设置-成员", hash: "#/settings/members" },
    { key: "设置-套餐与账单", hash: "#/settings/billing" },
    { key: "设置-用量", hash: "#/settings/usage" },
    { key: "设置-API Key", hash: "#/settings/api-keys" },
    { key: "设置-发布", hash: "#/settings/publish" },
    { key: "设置-分享", hash: "#/settings/sharing" },
    { key: "设置-操作审计", hash: "#/settings/audit" },
    { key: "设置-数据", hash: "#/settings/data" },
    { key: "设置-个性化", hash: "#/settings/personalization" },
  ];
  /** 页面上找不到时用的「白屏 / 崩溃」检查与 undefined 检查（在页面里跑） */
  const pageHealth = () => {
    const body = document.body.innerText || "";
    const main = document.querySelector("main");
    const bad = [];
    const m = body.match(
      /[^\n]{0,30}(\bundefined\b|\bnull\b|\bNaN\b|\[object Object\]|Invalid Date)[^\n]{0,20}/,
    );
    if (m) bad.push(`页面上出现「${m[1]}」：「${m[0].trim()}」`);
    if (/页面出错了|Something went wrong|エラーが発生しました/.test(body))
      bad.push("落到了出错页（ErrorBoundary）");
    if (!main || !(main.innerText || "").trim())
      bad.push("main 里没有任何文字（白屏）");
    return bad;
  };

  // ======================================================================================================
  // M01 五态
  // ======================================================================================================
  if (ROWS.has("M01")) {
    const problems = [];
    let checked = 0;
    // 每页的主数据接口（注入 空 / 慢 / 部分 / 错误 / 403 的对象）。没有自己接口、数据来自 /api/bootstrap 的页（连接与能力、模型、发布…）
    // 注入 bootstrap：「空」只清掉这一页那类资源（kinds），其余照旧
    const PRIMARY = {
      首页: /^\/api\/home\/suggestions$/,
      会话: /^\/api\/sessions\/[^/]+$/,
      全部会话: /^\/api\/sessions$/,
      本体总览: /^\/api\/ontology$/,
      公共本体概览: /^\/api\/ontology\/core$/,
      公共本体类型: /^\/api\/ontology\/core$/,
      公共本体对象: /^\/api\/ontology\/objects\/[^/]+$/,
      场景本体: /^\/api\/ontology\/ontology_[^/]+$/,
      资产库: /^\/api\/assets$/,
      资产详情: /^\/api\/(resources|assets)\/[^/]+$/,
      "应用-发现": /^\/api\/apps$/,
      "应用-我的": /^\/api\/apps(\/builds)?$/,
      "应用-已安装": /^\/api\/apps$/,
      评估: /^\/api\/evals\/overview$/,
    };
    const KINDS = {
      "连接与能力-工具": ["tool"],
      "连接与能力-MCP": ["mcp"],
      "连接与能力-技能": ["skill"],
      "连接与能力-记忆": ["memory"],
      "连接与能力-系统集成": ["integration"],
      "连接与能力-Agent": ["agent"],
      "设置-模型": ["provider"],
    };
    const SHELL =
      /^\/api\/(bootstrap|auth\/|notifications|health|version|me\/unread|workspaces$|uploads$)/;
    /** 正常打开一次，记下这一页自己发的 GET 接口（从另一页切 hash 过来后发出的、不是外壳的） */
    const discover = async (pg) => {
      const { ctx, page } = await open(1280);
      await go(
        page,
        pg.key === "设置-数据"
          ? "#/settings/personalization"
          : "#/settings/data",
      );
      const seen = new Set();
      page.on("request", (r) => {
        const u = new URL(r.url());
        if (
          r.method() === "GET" &&
          u.pathname.startsWith("/api/") &&
          !SHELL.test(u.pathname)
        )
          seen.add(u.pathname);
      });
      await page.evaluate((h) => (location.hash = h), pg.hash);
      await settle(page);
      await page.waitForTimeout(800);
      await ctx.close();
      return [...seen];
    };
    const emptyOf = (v, keep1) => {
      if (Array.isArray(v))
        return keep1 ? v.slice(0, 1).map((x) => emptyOf(x, keep1)) : [];
      if (v && typeof v === "object")
        return Object.fromEntries(
          Object.entries(v).map(([k, x]) => [
            k,
            !keep1 && typeof x === "number" && /count|total/i.test(k)
              ? 0
              : emptyOf(x, keep1),
          ]),
        );
      return v;
    };
    const isSystem = (r) =>
      !!(
        r.system ||
        r.builtin ||
        r.data?.system ||
        r.data?.builtin ||
        r.data?.systemAgent
      );
    /** bootstrap 的「空 / 部分」：只动这一页那类资源 */
    const bootstrapOf = (b, kinds, keep1) => {
      let kept = 0;
      return {
        ...b,
        resources: (b.resources ?? []).filter(
          (r) =>
            !kinds.includes(r.kind) || isSystem(r) || (keep1 && kept++ < 1),
        ),
      };
    };
    const ERR_TEXT =
      /失败|出错|不可用|没能|无法|错误|稍后|重试|加载不了|Failed|failed|error|Error|unavailable|try again|失敗|エラー|できません|再試行/;
    const RETRY_BTN =
      /重试|再试|刷新|重新加载|Retry|Reload|Try again|再試行|再読み込み/;
    const PERM_TEXT =
      /权限|无权|没有.*(访问|查看)|没有分享给你|permission|access|権限/;
    const STATES = ["空", "加载", "部分", "错误", "403"];
    const endpoints = new Map();
    await pool(PAGES, CONCURRENCY, async (pg) => {
      const seen = await discover(pg);
      const re = PRIMARY[pg.key];
      const prim = re ? seen.filter((p) => re.test(p)) : seen;
      // 有自己接口的页：主接口；没有的（数据来自 bootstrap）：bootstrap
      endpoints.set(
        pg.key,
        prim.length
          ? { eps: prim, boot: false }
          : { eps: ["/api/bootstrap"], boot: true, kinds: KINDS[pg.key] ?? [] },
      );
      if (re && !prim.length)
        problems.push(
          `${pg.key}：打开时没有请求主数据接口 ${re}（走查的接口表要更新），先按 bootstrap 注入`,
        );
    });
    if (process.env.WALK_DEBUG)
      for (const [k, v] of endpoints)
        console.log(
          `[M01 接口] ${k}: ${v.eps.join(" ")}${v.boot ? `（bootstrap，kinds=${v.kinds.join(",")}）` : ""}`,
        );
    const jobs = [];
    for (const pg of PAGES)
      for (const state of STATES)
        for (const width of WIDTHS) jobs.push({ pg, state, width });
    await pool(jobs, CONCURRENCY, async ({ pg, state, width }) => {
      const { eps, boot, kinds } = endpoints.get(pg.key);
      // 数据来自 bootstrap 又没有可清空的资源类型的页（发布、数据、个性化…）：空 / 部分没有意义
      if (boot && !kinds.length && (state === "空" || state === "部分")) return;
      const tag = `${pg.key}（${pg.hash}）· ${state} · ${width}`;
      const { ctx, page } = await open(width);
      try {
        await page.route(
          (u) => eps.includes(u.pathname),
          async (route) => {
            if (route.request().method() !== "GET") return route.continue();
            if (state === "加载") {
              await new Promise((r) => setTimeout(r, 8000));
              return route.continue().catch(() => {});
            }
            if (state === "错误")
              return route.fulfill({
                status: 500,
                contentType: "text/plain",
                body: "Internal Server Error",
              });
            if (state === "403")
              return route.fulfill({
                status: 403,
                contentType: "application/json",
                body: JSON.stringify({
                  error: "没有权限：需要所有者或编辑者权限",
                }),
              });
            const res = await route.fetch();
            let body = await res.text();
            try {
              const j = JSON.parse(body);
              body = JSON.stringify(
                boot
                  ? bootstrapOf(j, kinds, state === "部分")
                  : emptyOf(j, state === "部分"),
              );
            } catch {
              /* 不是 JSON：原样 */
            }
            return route.fulfill({ response: res, body });
          },
        );
        await page.goto(base + "/" + pg.hash);
        // 页面内容区：有 main 用 main；没有（应用级的加载 / 出错屏）用 #root
        const ROOT = () =>
          document.querySelector("main") ??
          document.getElementById("root") ??
          document.body;
        if (state === "加载") {
          await page.waitForTimeout(1200);
          const r = await page.evaluate((rootSrc) => {
            const m = new Function(`return (${rootSrc})()`)();
            const vis = (e) => {
              const b = e.getBoundingClientRect();
              return b.width > 0 && b.height > 0;
            };
            const indicator = [
              ...m.querySelectorAll(
                '[aria-busy="true"],[role=status],[role=progressbar],.animate-pulse,.animate-spin,[data-slot="skeleton"]',
              ),
            ].some(vis);
            const text = (m.innerText || "").trim();
            return { blank: !indicator && !text, text: text.slice(0, 60) };
          }, ROOT.toString());
          if (r.blank)
            problems.push(
              `${tag}：接口慢时页面是白的（没有骨架 / 加载提示 / 任何文字）。复现：把 ${eps.join("、")} 延迟 8 秒再打开`,
            );
          const body = await page.evaluate(() => document.body.innerText);
          const m = body.match(
            /[^\n]{0,30}(\bundefined\b|\bnull\b|\bNaN\b|\[object Object\])[^\n]{0,20}/,
          );
          if (m)
            problems.push(
              `${tag}：加载中页面上出现「${m[1]}」：「${m[0].trim()}」`,
            );
          if (r.blank) await shot(page, `M01-${pg.key}-${state}-${width}`);
          checked++;
          return;
        }
        await settle(page, 9000);
        await page.waitForTimeout(state === "错误" ? 1500 : 300);
        const info = await page.evaluate(
          ({ ERR, RETRY, PERM, rootSrc }) => {
            const m = new Function(`return (${rootSrc})()`)();
            const vis = (e) => {
              const b = e.getBoundingClientRect();
              const cs = getComputedStyle(e);
              return b.width > 0 && b.height > 0 && cs.visibility !== "hidden";
            };
            const text = (m?.innerText || "").trim();
            const body = document.body.innerText || "";
            const toasts = [...document.querySelectorAll("[data-sonner-toast]")]
              .map((t) => t.innerText)
              .join(" ");
            const actions = [
              ...(m?.querySelectorAll(
                "button,a[href],[role=button],[role=link]",
              ) ?? []),
            ].filter(
              (e) =>
                vis(e) &&
                !e.disabled &&
                e.getAttribute("aria-disabled") !== "true",
            );
            const names = actions.map((e) =>
              (
                e.innerText ||
                e.getAttribute("aria-label") ||
                e.getAttribute("title") ||
                ""
              ).trim(),
            );
            const bad = body.match(
              /[^\n]{0,30}(\bundefined\b|\bnull\b|\bNaN\b|\[object Object\]|Invalid Date)[^\n]{0,20}/,
            );
            return {
              text: text.slice(0, 200),
              blank: !text,
              crashed: /页面出错了|Something went wrong/.test(body),
              bad: bad ? `「${bad[1]}」：「${bad[0].trim()}」` : "",
              errInPage: new RegExp(ERR).test(text),
              retry: names.some((n) => new RegExp(RETRY).test(n)),
              perm: new RegExp(PERM).test(text),
              http: /HTTP \d{3}|\b(403|500)\b/.test(text + " " + toasts),
              actions: actions.length,
            };
          },
          {
            ERR: ERR_TEXT.source,
            RETRY: RETRY_BTN.source,
            PERM: PERM_TEXT.source,
            rootSrc: ROOT.toString(),
          },
        );
        const how = {
          空: `把 ${eps.join("、")} 返回的${boot ? ` ${kinds.join("/")} 资源` : "列表"}清空`,
          部分: `把 ${eps.join("、")} 返回的${boot ? ` ${kinds.join("/")} 资源` : "列表"}只留 1 条`,
          错误: `${eps.join("、")} 返回 500`,
          403: `${eps.join("、")} 返回 403`,
        }[state];
        const before = problems.length;
        if (info.blank)
          problems.push(`${tag}：白屏（内容区没有任何文字）。复现：${how}`);
        if (info.crashed)
          problems.push(`${tag}：落到了出错页（ErrorBoundary）。复现：${how}`);
        if (info.bad)
          problems.push(`${tag}：页面上出现${info.bad}。复现：${how}`);
        if (state === "空" && !info.blank && !info.actions)
          problems.push(
            `${tag}：空状态没有下一步（内容区没有可点的按钮或链接）。复现：${how}`,
          );
        if (state === "错误") {
          if (!info.errInPage)
            problems.push(
              `${tag}：主数据接口 500 时页面里没有出错说明（内容区：「${info.text.slice(0, 50)}」）。复现：${how}`,
            );
          else if (!info.retry)
            problems.push(
              `${tag}：出错说明旁没有「重试」之类的下一步。复现：${how}`,
            );
        }
        if (state === "403") {
          if (!info.perm)
            problems.push(
              `${tag}：主数据接口 403 时页面里没有「没有权限」的说明（内容区：「${info.text.slice(0, 50)}」）。复现：${how}`,
            );
          else if (!info.actions)
            problems.push(`${tag}：无权限说明旁没有下一步。复现：${how}`);
        }
        if ((state === "错误" || state === "403") && info.http)
          problems.push(`${tag}：把 HTTP 状态码露给了用户。复现：${how}`);
        if (problems.length > before)
          await shot(page, `M01-${pg.key}-${state}-${width}`);
        checked++;
      } catch (e) {
        problems.push(
          `${tag}：走查异常 ${String(e.message || e).split("\n")[0]}`,
        );
      } finally {
        await ctx.close();
      }
    });
    report(
      "M01",
      problems,
      `${PAGES.length} 页 × 五态 × 1280/420 共 ${checked} 次检查都有文案与下一步，无白屏、无 undefined`,
    );
  }

  // ======================================================================================================
  // M03 超长文本
  // ======================================================================================================
  if (ROWS.has("M03")) {
    const problems = [];
    const M03_PAGES = [
      { key: "首页（侧栏最近会话）", hash: "#/" },
      { key: "会话页（80 字会话名 + 长数字表格）", hash: `#/c/${longSess.id}` },
      { key: "全部会话", hash: "#/sessions" },
      { key: "本体总览（40 字场景名）", hash: "#/ontology" },
      { key: "公共本体类型（40 字类型名）", hash: "#/ontology/core?tab=types" },
      {
        key: "公共本体对象（长数字）",
        hash: "#/ontology/core?tab=objects&type=initiative",
      },
      ...(scene
        ? [{ key: "场景本体（40 字名）", hash: `#/ontology/${scene.id}` }]
        : []),
      { key: "资产库（长资产名）", hash: "#/assets" },
      { key: "资产详情（长资产名）", hash: `#/assets/${asset.id}` },
    ];
    const longs = [LONG_SESSION, LONG_ONTO, LONG_TYPE, LONG_ASSET];
    const scan = ({ longs, nums }) => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1)
        bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      const main = document.querySelector("main");
      if (
        main &&
        main.scrollWidth > main.clientWidth + 1 &&
        getComputedStyle(main).overflowX !== "hidden"
      )
        bad.push(`main 横向溢出 ${main.scrollWidth}>${main.clientWidth}`);
      const vis = (e) => {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return (
          r.width > 0 &&
          r.height > 0 &&
          cs.visibility !== "hidden" &&
          !e.closest("[aria-hidden=true],.sr-only")
        );
      };
      const desc = (e) =>
        `${e.tagName.toLowerCase()}${e.getAttribute("data-slot") ? `[${e.getAttribute("data-slot")}]` : ""}.${String(
          e.getAttribute("class") ?? "",
        )
          .split(" ")
          .slice(0, 3)
          .join(".")}`;
      /** 有全文提示：自己或祖先的 title / aria-label 里有全文（或前 20 字），或 aria-describedby 指向全文 */
      const hinted = (e, full) => {
        const head = full.slice(0, 20);
        for (let x = e; x && x !== document.body; x = x.parentElement) {
          for (const a of ["title", "aria-label", "data-tooltip"])
            if ((x.getAttribute(a) || "").includes(head)) return true;
          const db = x.getAttribute("aria-describedby");
          if (
            db &&
            db
              .split(" ")
              .some((id) =>
                (document.getElementById(id)?.textContent || "").includes(head),
              )
          )
            return true;
        }
        return false;
      };
      const seen = new Set();
      for (const full of longs) {
        const head = full.slice(0, 8);
        const walker = document.createTreeWalker(
          document.body,
          NodeFilter.SHOW_TEXT,
        );
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent.includes(head)) continue;
          const el = n.parentElement;
          if (
            !el ||
            seen.has(el) ||
            !vis(el) ||
            el.closest(
              "textarea,input,[contenteditable],[data-sonner-toast],[role=dialog]",
            )
          )
            continue;
          seen.add(el);
          const r = el.getBoundingClientRect();
          if (r.right > innerWidth + 1 || r.left < -1)
            bad.push(
              `「${head}…」出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）：${desc(el)}`,
            );
          // 被截断：自己或最近的裁切祖先（overflow 不是 visible）放不下
          let clipped = false;
          for (
            let x = el, k = 0;
            x && x !== document.body && k < 4;
            x = x.parentElement, k++
          ) {
            const cs = getComputedStyle(x);
            const clips =
              cs.overflow !== "visible" ||
              cs.overflowX !== "visible" ||
              cs.textOverflow === "ellipsis" ||
              cs.webkitLineClamp !== "none";
            if (
              clips &&
              (x.scrollWidth > x.clientWidth + 1 ||
                x.scrollHeight > x.clientHeight + 2)
            ) {
              clipped = true;
              break;
            }
          }
          const shown = (el.innerText || "").replace(/\s+/g, "");
          const partial =
            !shown.includes(full.replace(/\s+/g, "")) &&
            full
              .replace(/\s+/g, "")
              .startsWith(shown.replace(/[…\.]+$/, "").slice(0, 8));
          // 没有静态提示的先打标记，回到走查里悬停一下看有没有 tooltip（Radix Tooltip 只在悬停时出现）
          if (
            (clipped || (partial && shown.length < full.length)) &&
            !hinted(el, full)
          ) {
            const k = String(
              document.querySelectorAll("[data-m03-flag]").length,
            );
            el.setAttribute("data-m03-flag", k);
            bad.push({
              flag: k,
              head,
              text: `「${head}…」被截断但没有全文提示（title / tooltip，悬停也没出现）：${desc(el)}`,
            });
          }
        }
      }
      // 表格里的长数字：不换行、不被裁
      for (const cell of document.querySelectorAll(
        "td,th,[role=cell],[role=gridcell]",
      )) {
        if (!vis(cell)) continue;
        const txt = (cell.innerText || "").trim();
        if (
          !/^[¥$€£￥]?[\s\-+]?[\d,.\s]{6,}[%万亿]?$/.test(txt) ||
          !nums.some((n) =>
            txt
              .replace(/[^\d]/g, "")
              .includes(String(Math.trunc(n)).slice(0, 8)),
          )
        )
          continue;
        // 只看数字所在的文字节点本身占几行（图标、其他行内元素的上沿不算）
        const walker2 = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let lines = 1;
        for (let t = walker2.nextNode(); t; t = walker2.nextNode()) {
          if (!/\d{3}/.test(t.textContent)) continue;
          const range = document.createRange();
          range.selectNodeContents(t);
          const tops = [...range.getClientRects()]
            .filter((q) => q.width > 0)
            .map((q) => q.top)
            .sort((a, b) => a - b);
          let n = tops.length ? 1 : 0;
          for (let i = 1; i < tops.length; i++)
            if (tops[i] - tops[i - 1] > 4) n++;
          lines = Math.max(lines, n);
        }
        if (lines > 1) bad.push(`表格数字换行了：「${txt}」（${lines} 行）`);
        if (
          cell.scrollWidth > cell.clientWidth + 1 &&
          !cell.getAttribute("title")
        )
          bad.push(
            `表格数字被裁了：「${txt}」${cell.scrollWidth}>${cell.clientWidth}`,
          );
      }
      return bad;
    };
    let n = 0;
    const jobs = [];
    for (const [l, locale] of LOCALES)
      for (const width of WIDTHS) jobs.push({ l, locale, width });
    for (const [l, locale] of LOCALES) {
      await setLocale(ownerCk, l);
      for (const width of WIDTHS) {
        const { ctx, page } = await open(width, { locale });
        for (const pg of M03_PAGES) {
          try {
            await go(page, pg.hash);
            await page.waitForTimeout(400);
            const found = await page.evaluate(scan, {
              longs,
              nums: LONG_NUMBERS,
            });
            const bad = [];
            for (const b of found) {
              if (typeof b === "string") {
                bad.push(b);
                continue;
              }
              // 悬停 0.9 秒：出现含全文的 tooltip 就算有全文提示
              const el = page.locator(`[data-m03-flag="${b.flag}"]`).first();
              await el.hover({ timeout: 2000 }).catch(() => {});
              await page.waitForTimeout(900);
              const tip = await page.evaluate(
                (head) =>
                  [
                    ...document.querySelectorAll(
                      "[role=tooltip],[data-radix-popper-content-wrapper],[data-slot=tooltip-content]",
                    ),
                  ].some((t) => (t.textContent || "").includes(head)),
                b.head,
              );
              await page.mouse.move(0, 0);
              if (!tip) bad.push(b.text);
            }
            for (const b of bad)
              problems.push(`${pg.key}（${pg.hash}）· ${l} · ${width}：${b}`);
            if (bad.length) await shot(page, `M03-${pg.key}-${l}-${width}`);
            n++;
          } catch (e) {
            problems.push(
              `${pg.key} · ${l} · ${width}：走查异常 ${String(e.message || e).split("\n")[0]}`,
            );
          }
        }
        await ctx.close();
      }
    }
    await setLocale(ownerCk, "zh");
    report(
      "M03",
      problems,
      `${M03_PAGES.length} 页 × 中英日 × 1280/420 共 ${n} 次：长名字截断都带全文提示，表格数字不换行，无横向溢出`,
    );
  }

  // ======================================================================================================
  // M06 读屏名称
  // ======================================================================================================
  if (ROWS.has("M06")) {
    const problems = [];
    let n = 0;
    let buttons = 0;
    const accName = ({ userText }) => {
      const vis = (e) => {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return (
          r.width > 0 &&
          r.height > 0 &&
          cs.visibility !== "hidden" &&
          cs.display !== "none" &&
          !e.closest("[aria-hidden=true],[inert]")
        );
      };
      /** 不含 aria-hidden 子树的文字（含 sr-only） */
      const textOf = (e) => {
        let s = "";
        for (const c of e.childNodes) {
          if (c.nodeType === 3) s += c.textContent;
          else if (
            c.nodeType === 1 &&
            c.getAttribute("aria-hidden") !== "true" &&
            getComputedStyle(c).display !== "none"
          )
            s += c.tagName === "IMG" ? c.getAttribute("alt") || "" : textOf(c);
        }
        return s;
      };
      const name = (e) => {
        const lb = e.getAttribute("aria-labelledby");
        if (lb) {
          const t = lb
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent || "")
            .join(" ")
            .trim();
          if (t) return t;
        }
        const al = (e.getAttribute("aria-label") || "").trim();
        if (al) return al;
        if (e.tagName === "INPUT") return (e.value || "").trim();
        const t = textOf(e).replace(/\s+/g, " ").trim();
        if (t) return t;
        if (e.id) {
          const l = document.querySelector(`label[for="${CSS.escape(e.id)}"]`);
          if (l?.textContent.trim()) return l.textContent.trim();
        }
        if (e.closest("label")?.textContent.trim())
          return e.closest("label").textContent.trim();
        return (e.getAttribute("title") || "").trim();
      };
      const els = [
        ...document.querySelectorAll(
          "button,[role=button],input[type=button],input[type=submit]",
        ),
      ].filter(vis);
      const missing = [];
      const untranslated = [];
      for (const e of els) {
        const nm = name(e);
        const where = `${e.tagName.toLowerCase()}.${String(
          e.getAttribute("class") ?? "",
        )
          .split(" ")
          .filter(Boolean)
          .slice(0, 4)
          .join(
            ".",
          )}${e.closest("aside,nav") ? "（侧栏）" : e.closest("header") ? "（页头）" : ""}`;
        if (!nm)
          missing.push(
            where + ` ${e.outerHTML.replace(/\s+/g, " ").slice(0, 90)}`,
          );
        else if (
          e.getAttribute("aria-label") ||
          e.getAttribute("aria-labelledby") ||
          (!textOf(e).trim() && e.getAttribute("title"))
        ) {
          // 只查代码给的隐藏名称（aria-label / title）：其中的中文片段如果在页面上作为内容出现过（会话名、资产名、卡片列名…）就是用户内容，不算没翻译
          let rest = nm;
          for (const u of userText) rest = rest.split(u).join("");
          const pageText = document.body.innerText;
          rest = rest.replace(
            /[\u3400-\u9fff\uff00-\uffef\u3000-\u303f]+/g,
            (run) => (pageText.includes(run) ? "" : run),
          );
          if (/[\u4e00-\u9fff]/.test(rest))
            untranslated.push(`「${nm.slice(0, 30)}」 ${where}`);
        }
      }
      return { total: els.length, missing, untranslated };
    };
    for (const [l, locale] of LOCALES) {
      await setLocale(ownerCk, l);
      const jobs = [];
      for (const pg of PAGES)
        for (const width of WIDTHS) jobs.push({ pg, width });
      await pool(jobs, CONCURRENCY, async ({ pg, width }) => {
        const { ctx, page } = await open(width, { locale });
        try {
          await go(page, pg.hash);
          const r = await page.evaluate(accName, { userText: USER_TEXT });
          buttons += r.total;
          for (const m of r.missing)
            problems.push(
              `${pg.key}（${pg.hash}）· ${l} · ${width}：按钮没有可读名称：${m}`,
            );
          if (l === "en")
            for (const u of r.untranslated)
              problems.push(
                `${pg.key}（${pg.hash}）· en · ${width}：按钮名称没翻译：${u}`,
              );
          if (r.missing.length) await shot(page, `M06-${pg.key}-${l}-${width}`);
          n++;
        } catch (e) {
          problems.push(
            `${pg.key} · ${l} · ${width}：走查异常 ${String(e.message || e).split("\n")[0]}`,
          );
        } finally {
          await ctx.close();
        }
      });
    }
    await setLocale(ownerCk, "zh");
    report(
      "M06",
      problems,
      `${PAGES.length} 页 × 中英日 × 1280/420 共 ${n} 次、${buttons} 个按钮都有可读名称`,
    );
  }

  // ======================================================================================================
  // M05 键盘
  // ======================================================================================================
  /** 一个等确认的运行（[写入] → bash，Kumi 写操作先问） */
  const pendingApproval = async (name) => {
    const s = await runInNew(name, "[写入] 帮我写个文件");
    if (s.run.status !== "awaiting_approval")
      throw new Error(`「[写入]」没有停在确认上（${s.run.status}）`);
    return s;
  };
  const pendingQuestion = async (name) => {
    const s = await runInNew(name, "[提问] 帮我策划活动");
    if (s.run.status !== "awaiting_approval")
      throw new Error(`「[提问]」没有停在提问上（${s.run.status}）`);
    return s;
  };
  const focusRing = () => {
    const e = document.activeElement;
    if (!e || e === document.body) return { ok: false, what: "body" };
    const cs = getComputedStyle(e);
    const outline =
      cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
    const shadow = cs.boxShadow && cs.boxShadow !== "none";
    return {
      ok: outline || shadow,
      what: `${e.tagName.toLowerCase()}「${(e.innerText || e.getAttribute("aria-label") || "").trim().slice(0, 20)}」`,
    };
  };
  /** 只按 Tab 走到满足 sel 的元素（最多 max 下），沿途记下没有焦点环的元素 */
  const tabTo = async (page, sel, { max = 160, noRing } = {}) => {
    for (let i = 0; i < max; i++) {
      await page.keyboard.press("Tab");
      const hit = await page.evaluate(
        (s) => !!document.activeElement?.matches(s),
        sel,
      );
      const ring = await page.evaluate(focusRing);
      if (!ring.ok && ring.what !== "body" && noRing) noRing.add(ring.what);
      if (hit) return { ok: true, ring };
    }
    return { ok: false };
  };
  if (ROWS.has("M05")) {
    const problems = [];
    const done5 = [];
    const noRing = new Set();
    for (const width of WIDTHS) {
      const tag = `${width}`;
      const { ctx, page } = await open(width);
      try {
        // 1. 确认卡：Tab 到「允许执行」→ Enter；另一张 Tab 到「拒绝」→ Enter
        for (const [label, sel, expect] of [
          ["允许执行", "[data-approval] [data-approval-allow]", "completed"],
          ["拒绝", "[data-approval] button:not([data-approval-allow])", null],
        ]) {
          const s = await pendingApproval(`确认会话 ${width} ${label}`);
          await go(page, `#/c/${s.id}`);
          await page
            .locator("[data-approval]")
            .first()
            .waitFor({ timeout: 15_000 });
          await page.evaluate(() => document.activeElement?.blur());
          const target =
            label === "拒绝" ? "[data-approval] button[data-kbd-deny]" : sel;
          // 「拒绝」按钮没有专门的标记：按文字找，打上临时标记再 Tab
          if (label === "拒绝")
            await page.evaluate(() =>
              [...document.querySelectorAll("[data-approval] button")]
                .find((b) =>
                  /^\s*(拒绝|Deny|Reject|拒否)\s*$/.test(b.innerText),
                )
                ?.setAttribute("data-kbd-deny", ""),
            );
          const r = await tabTo(page, target, { noRing });
          if (!r.ok) {
            problems.push(`确认卡 · ${tag}：只按 Tab 走不到「${label}」`);
            await shot(page, `M05-确认卡-${label}-${width}`);
            continue;
          }
          if (!r.ring.ok)
            problems.push(`确认卡 · ${tag}：Tab 到「${label}」时看不到焦点环`);
          await page.keyboard.press("Enter");
          const done = await waitRun(s.runId).catch(() => null);
          if (!done)
            problems.push(
              `确认卡 · ${tag}：在「${label}」上按 Enter 后运行没有继续`,
            );
          else if (expect && done.status !== expect)
            problems.push(
              `确认卡 · ${tag}：「${label}」后运行状态 ${done.status}`,
            );
          else if (
            !expect &&
            !(done.approvals ?? []).every((a) => a.status !== "approved")
          )
            problems.push(`确认卡 · ${tag}：按「拒绝」却执行了`);
          else done5.push(`确认卡${label}${width}`);
        }
        // 2. 提问卡：Tab 到第一个选项 → Enter 选中 → Tab 到「提交」→ Enter
        {
          const s = await pendingQuestion(`提问会话 ${width}`);
          await go(page, `#/c/${s.id}`);
          await page
            .locator("[data-question]")
            .first()
            .waitFor({ timeout: 15_000 });
          await page.evaluate(() => document.activeElement?.blur());
          const r = await tabTo(page, "[data-question] [role=radio]", {
            noRing,
          });
          if (!r.ok) problems.push(`提问卡 · ${tag}：只按 Tab 走不到选项`);
          else {
            if (!r.ring.ok)
              problems.push(`提问卡 · ${tag}：Tab 到选项时看不到焦点环`);
            await page.keyboard.press("Enter");
            const checked = await page.evaluate(() =>
              document.activeElement?.getAttribute("aria-checked"),
            );
            if (checked !== "true")
              problems.push(
                `提问卡 · ${tag}：在选项上按 Enter 没有选中（aria-checked=${checked}）`,
              );
            await page.evaluate(() =>
              [...document.querySelectorAll("[data-question] button")]
                .find((b) => /^\s*(提交|Submit|送信)\s*$/.test(b.innerText))
                ?.setAttribute("data-kbd-submit", ""),
            );
            const r2 = await tabTo(page, "[data-question] [data-kbd-submit]", {
              max: 30,
              noRing,
            });
            if (!r2.ok)
              problems.push(`提问卡 · ${tag}：选完后 Tab 走不到「提交」`);
            else {
              if (!r2.ring.ok)
                problems.push(`提问卡 · ${tag}：Tab 到「提交」时看不到焦点环`);
              await page.keyboard.press("Enter");
              const done = await waitRun(s.runId).catch(() => null);
              if (done?.status !== "completed")
                problems.push(
                  `提问卡 · ${tag}：在「提交」上按 Enter 后运行没完成（${done?.status ?? "超时"}）`,
                );
              else done5.push(`提问卡${width}`);
            }
          }
          if (problems.some((p) => p.startsWith(`提问卡 · ${tag}`)))
            await shot(page, `M05-提问卡-${width}`);
        }
        // 3. 设置页保存：Kumi 助手 → 团队说明，Tab 进去打字，Tab 到「保存」→ Enter
        {
          await go(page, "#/settings/assistant");
          await page.evaluate(() => document.activeElement?.blur());
          const r = await tabTo(page, "main textarea", { noRing });
          if (!r.ok)
            problems.push(`设置页 · ${tag}：只按 Tab 走不到「团队说明」输入框`);
          else {
            const text = `键盘保存 ${width} ${Date.now()}`;
            await page.keyboard.press("End");
            await page.keyboard.type(" " + text);
            await page.evaluate(() =>
              [...document.querySelectorAll("main button")]
                .find((b) => /^\s*(保存|Save|保存する)\s*$/.test(b.innerText))
                ?.setAttribute("data-kbd-save", ""),
            );
            const r2 = await tabTo(page, "[data-kbd-save]", {
              max: 200,
              noRing,
            });
            if (!r2.ok)
              problems.push(`设置页 · ${tag}：输完后只按 Tab 走不到「保存」`);
            else {
              if (!r2.ring.ok)
                problems.push(`设置页 · ${tag}：Tab 到「保存」时看不到焦点环`);
              await page.keyboard.press("Enter");
              await page.waitForTimeout(1500);
              const saved = JSON.stringify(
                await api("GET", "/settings/assistant"),
              );
              if (!saved.includes(text))
                problems.push(
                  `设置页 · ${tag}：在「保存」上按 Enter 后没有保存`,
                );
              else done5.push(`设置保存${width}`);
            }
          }
          if (problems.some((p) => p.startsWith(`设置页 · ${tag}`)))
            await shot(page, `M05-设置保存-${width}`);
        }
        // 4. 对话框：键盘打开（Enter），Esc 关闭，焦点回到触发处。邀请成员、资产「分享」
        for (const [where, hash, btnRe] of [
          [
            "成员页「邀请成员」",
            "#/settings/members",
            /^\s*(邀请成员|Invite members?|メンバーを招待)\s*$/,
          ],
          [
            "资产详情「分享」",
            `#/assets/${asset2.id}`,
            /^\s*(分享|Share|共有)\s*$/,
          ],
        ]) {
          await go(page, hash);
          await page.evaluate(
            (re) =>
              [...document.querySelectorAll("main button")]
                .find((b) =>
                  new RegExp(re).test(
                    b.innerText || b.getAttribute("aria-label") || "",
                  ),
                )
                ?.setAttribute("data-kbd-trigger", ""),
            btnRe.source,
          );
          if (!(await page.locator("[data-kbd-trigger]").count())) {
            problems.push(`${where} · ${tag}：找不到触发按钮（走查选择器）`);
            continue;
          }
          await page.evaluate(() => document.activeElement?.blur());
          const r = await tabTo(page, "[data-kbd-trigger]", { noRing });
          if (!r.ok) {
            problems.push(`${where} · ${tag}：只按 Tab 走不到触发按钮`);
            continue;
          }
          await page.keyboard.press("Enter");
          const dlg = page.locator("[role=dialog],[role=alertdialog]").first();
          if (
            !(await dlg.waitFor({ timeout: 3000 }).then(
              () => true,
              () => false,
            ))
          ) {
            problems.push(`${where} · ${tag}：按 Enter 没打开对话框`);
            continue;
          }
          const inside = await page.evaluate(
            () =>
              !!document.activeElement?.closest(
                "[role=dialog],[role=alertdialog]",
              ),
          );
          if (!inside)
            problems.push(`${where} · ${tag}：对话框打开后焦点不在对话框里`);
          await page.keyboard.press("Escape");
          await dlg
            .waitFor({ state: "detached", timeout: 3000 })
            .catch(() => problems.push(`${where} · ${tag}：Esc 没关掉对话框`));
          await page.waitForTimeout(300);
          const back = await page.evaluate(
            () => !!document.activeElement?.matches("[data-kbd-trigger]"),
          );
          if (!back) {
            problems.push(
              `${where} · ${tag}：Esc 关掉对话框后焦点没回到触发按钮（在 ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}）`,
            );
            await shot(page, `M05-${where}-焦点-${width}`);
          } else done5.push(`${where}${width}`);
        }
      } catch (e) {
        problems.push(
          `${tag}：走查异常 ${String(e.message || e).split("\n")[0]}`,
        );
        await shot(page, `M05-异常-${width}`);
      } finally {
        await ctx.close();
      }
    }
    for (const w of noRing) problems.push(`Tab 经过时没有可见焦点环：${w}`);
    report(
      "M05",
      problems,
      `只用 Tab / Enter / Esc 完成且焦点环可见、对话框关闭后焦点回触发处：${done5.join("、")}`,
    );
  }

  // ======================================================================================================
  // M07 即时反馈
  // ======================================================================================================
  /** 在页面里点 sel，量多少毫秒后按钮进入进行中状态（disabled / aria-busy / 文案变化 / 转圈 / 被换掉）；-1 = 1 秒内没变 */
  const timeClick = (page, sel) =>
    page.evaluate(
      (sel) =>
        new Promise((resolve) => {
          const b = document.querySelector(sel);
          if (!b) return resolve({ ms: -2 });
          const snap = {
            text: b.innerText,
            label: b.getAttribute("aria-label"),
            disabled: b.disabled,
          };
          const changed = () => {
            if (!b.isConnected) return "按钮被换掉";
            if (b.disabled && !snap.disabled) return "disabled";
            if (b.getAttribute("aria-busy") === "true") return "aria-busy";
            if (b.querySelector(".animate-spin,[role=status]")) return "转圈";
            if (
              b.innerText !== snap.text ||
              b.getAttribute("aria-label") !== snap.label
            )
              return `文案变成「${(b.innerText || b.getAttribute("aria-label") || "").trim().slice(0, 12)}」`;
            return null;
          };
          const t0 = performance.now();
          b.click();
          const tick = () => {
            const how = changed();
            const ms = performance.now() - t0;
            if (how) return resolve({ ms: Math.round(ms), how });
            if (ms > 1000) return resolve({ ms: -1 });
            requestAnimationFrame(tick);
          };
          tick();
        }),
      sel,
    );
  if (ROWS.has("M07")) {
    const problems = [];
    const timings = [];
    const judge = (what, tag, r) => {
      if (r.ms === -2)
        problems.push(`${what} · ${tag}：找不到按钮（走查选择器）`);
      else if (r.ms < 0)
        problems.push(
          `${what} · ${tag}：点击后 1 秒内按钮没有任何进行中状态（disabled / aria-busy / 文案 / 转圈）`,
        );
      else if (r.ms > 100)
        problems.push(
          `${what} · ${tag}：点击后 ${r.ms}ms 才进入进行中状态（${r.how}），超过 100ms`,
        );
      else timings.push(`${what}${tag} ${r.ms}ms`);
    };
    for (const width of WIDTHS) {
      const tag = `${width}`;
      const { ctx, page } = await open(width);
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: base,
      });
      try {
        // 发送：建运行的请求慢 1.5 秒
        const s = await api("POST", "/sessions", {});
        await go(page, `#/c/${s.id}`);
        await page.locator("[data-composer]").fill("[慢] 帮我看看");
        await page.route("**/api/sessions/*/runs", async (route) => {
          if (route.request().method() === "POST")
            await new Promise((r) => setTimeout(r, 1500));
          return route.continue().catch(() => {});
        });
        await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              "[data-composer-root] button,[data-composer-bar] button",
            ),
          ]
            .find((b) =>
              /^(发送|Send|送信)$/.test(b.getAttribute("aria-label") || ""),
            )
            ?.setAttribute("data-t-send", ""),
        );
        judge("发送", tag, await timeClick(page, "[data-t-send]"));
        await page.unroute("**/api/sessions/*/runs");
        // 允许：确认请求慢 1.5 秒
        const a = await pendingApproval(`确认会话 M07 ${width}`);
        await go(page, `#/c/${a.id}`);
        await page
          .locator("[data-approval-allow]")
          .first()
          .waitFor({ timeout: 15_000 });
        await page.route("**/api/runs/*/approvals/**", async (route) => {
          await new Promise((r) => setTimeout(r, 1500));
          return route.continue().catch(() => {});
        });
        judge("允许执行", tag, await timeClick(page, "[data-approval-allow]"));
        await waitRun(a.runId).catch(() => {});
        // 保存：Kumi 助手设置，保存请求慢 1.5 秒
        await go(page, "#/settings/assistant");
        const ta = page.locator("main textarea").first();
        await ta.fill(`即时反馈 ${width} ${Date.now()}`);
        await page.route("**/api/settings/assistant", async (route) => {
          if (route.request().method() !== "GET")
            await new Promise((r) => setTimeout(r, 1500));
          return route.continue().catch(() => {});
        });
        await page.evaluate(() =>
          [...document.querySelectorAll("main button")]
            .find((b) => /^\s*(保存|Save)\s*$/.test(b.innerText))
            ?.setAttribute("data-t-save", ""),
        );
        judge("保存", tag, await timeClick(page, "[data-t-save]"));
        await page.waitForTimeout(1800);
        // 复制：回复下面的「复制」，复制成功要有 toast
        await go(page, `#/c/${plainSess.id}`);
        await page
          .locator('[data-message-actions="true"]')
          .first()
          .waitFor({ timeout: 15_000 });
        const copy = page
          .locator('[data-message-actions="true"] button')
          .filter({ hasText: /复制|Copy|コピー/ })
          .first();
        if (!(await copy.count()))
          problems.push(`复制 · ${tag}：回复下面找不到「复制」`);
        else {
          await copy.click();
          const toast = await page
            .locator("[data-sonner-toast]")
            .filter({ hasText: /复制|Copied|コピー/ })
            .first()
            .waitFor({ timeout: 1500 })
            .then(
              () => true,
              () => false,
            );
          const inline = /已复制|Copied|コピーしました/.test(
            await copy.innerText().catch(() => ""),
          );
          if (!toast)
            problems.push(
              `复制 · ${tag}：会话页回复下面点「复制」后没有 toast${inline ? "（只有按钮里一闪的「已复制」）" : ""}`,
            );
        }
        // 复制图片：卡片上的「复制图片」
        await go(page, `#/c/${longSess.id}`);
        await page
          .locator("[data-card]")
          .first()
          .waitFor({ timeout: 15_000 })
          .catch(() => {});
        const IMG = /复制图片|复制为图片|Copy image|画像をコピー/;
        const copyImg = page
          .getByRole("button", { name: IMG })
          .or(page.getByRole("menuitem", { name: IMG }));
        if (!(await copyImg.count())) {
          // 可能收在卡片的「⋯」菜单里
          const more = page
            .locator("[data-card] button[aria-haspopup=menu]")
            .first();
          if (await more.count()) {
            await more.click();
            await page.waitForTimeout(300);
          }
        }
        if (!(await copyImg.count()))
          problems.push(
            `复制图片 · ${tag}：会话页的表格卡片上（含「⋯」菜单）找不到「复制图片」（门槛要的操作不存在）`,
          );
        else {
          await copyImg.first().click();
          const toast = await page
            .locator("[data-sonner-toast]")
            .first()
            .waitFor({ timeout: 2000 })
            .then(
              () => true,
              () => false,
            );
          if (!toast)
            problems.push(`复制图片 · ${tag}：点「复制图片」后没有 toast`);
        }
      } catch (e) {
        problems.push(
          `${tag}：走查异常 ${String(e.message || e).split("\n")[0]}`,
        );
        await shot(page, `M07-异常-${width}`);
      } finally {
        await ctx.close();
      }
    }
    // 计时部分单独给一行结论：别的子项红了也看得到哪些达标
    if (problems.length && timings.length)
      console.log(
        `GATE M07 PASS 100ms 内进入进行中状态：${timings.join("，")}`,
      );
    report(
      "M07",
      problems,
      `发送、允许、保存都在 100ms 内进入进行中状态（${timings.join("，")}）；复制有 toast`,
    );
  }

  // ======================================================================================================
  // M08 可撤回
  // ======================================================================================================
  if (ROWS.has("M08")) {
    const problems = [];
    const passed = [];
    /** 点下去之后：出现确认框（是就 Esc 关掉、不执行）或带「撤销」的 toast 并且 5 秒后还在 */
    const expectUndoOrConfirm = async (page, what) => {
      const dlg = page
        .locator("[role=alertdialog],[role=dialog]")
        .filter({ hasNot: page.locator("[role=menu]") })
        .first();
      const undo = page
        .locator("[data-sonner-toast]")
        .filter({
          has: page.getByRole("button", { name: /^(撤销|Undo|元に戻す)$/ }),
        })
        .first();
      const t0 = Date.now();
      while (Date.now() - t0 < 2500) {
        if (await dlg.isVisible().catch(() => false)) {
          passed.push(`${what}（确认框）`);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          return "confirm";
        }
        if (await undo.isVisible().catch(() => false)) {
          await page.waitForTimeout(Math.max(0, 5000 - (Date.now() - t0)));
          if (!(await undo.isVisible().catch(() => false)))
            problems.push(`${what}：「撤销」toast 不到 5 秒就消失了`);
          else passed.push(`${what}（撤销 toast ≥5 秒）`);
          return "undo";
        }
        await page.waitForTimeout(100);
      }
      problems.push(`${what}：点了直接生效，既没有确认框也没有「撤销」toast`);
      await shot(page, `M08-${what}`);
      return null;
    };
    const clickMenuItem = async (page, triggerName, itemRe) => {
      await page.getByRole("button", { name: triggerName }).first().click();
      const item = page.getByRole("menuitem", { name: itemRe }).first();
      await item.waitFor({ timeout: 3000 });
      await item.click();
    };
    for (const width of WIDTHS) {
      const tag = `${width}`;
      const { ctx, page } = await open(width);
      page.setDefaultTimeout(8000);
      /** 每一步单独兜住：一步的选择器找不到不影响后面 */
      const step = async (what, fn) => {
        try {
          await fn();
        } catch (e) {
          problems.push(
            `${what} · ${tag}：走查异常 ${String(e.message || e).split("\n")[0]}`,
          );
          await shot(page, `M08-异常-${what}-${width}`);
          await page.keyboard.press("Escape").catch(() => {});
        }
      };
      await step("全部会话 · 会话「移到回收站」", async () => {
        const s = await api("POST", "/sessions", {});
        const sname = `回收站走查 ${width}`;
        await api("PATCH", `/sessions/${s.id}`, { name: sname });
        await go(page, "#/sessions");
        await clickMenuItem(page, `会话操作 · ${sname}`, /移到回收站/);
        const how = await expectUndoOrConfirm(
          page,
          `全部会话 · 会话「移到回收站」· ${tag}`,
        );
        if (how === "undo") {
          await page
            .locator("[data-sonner-toast]")
            .getByRole("button", { name: /^(撤销|Undo)$/ })
            .first()
            .click();
          await page.waitForTimeout(1200);
          const back = await api("GET", `/sessions/${s.id}`).then(
            (x) => !x?.deletedAt,
            () => false,
          );
          if (!back)
            problems.push(
              `全部会话 · 会话「移到回收站」· ${tag}：点「撤销」后会话没恢复`,
            );
        }
      });
      // 以下与宽度无关：只在 1280 跑
      if (width === 1280) {
        await step("资产库 · 资产「移到回收站」", async () => {
          await api("POST", "/resources", {
            kind: "artifact",
            name: "回收站走查资产",
            data: {
              format: "html",
              content: "<p>x</p>",
              description: "",
              agentId: "",
              sessionId: "",
            },
          });
          await go(page, "#/assets");
          await clickMenuItem(page, "回收站走查资产 的操作", /移到回收站/);
          await expectUndoOrConfirm(page, "资产库 · 资产「移到回收站」");
        });
        await step("资产详情 · 分享 ·「撤销工作空间链接」", async () => {
          await go(page, `#/assets/${asset2.id}`);
          await page
            .getByRole("button", { name: /^分享$/ })
            .first()
            .click();
          await page
            .getByRole("tab", { name: /^链接$/ })
            .first()
            .click();
          const revokeLink = page
            .getByRole("button", { name: /撤销工作空间链接/ })
            .first();
          await revokeLink.waitFor({ timeout: 5000 });
          const before = await page
            .locator("[role=dialog],[role=alertdialog]")
            .count();
          await revokeLink.click();
          // 分享对话框本身开着：看是否多出一个确认（alertdialog / 第二个 dialog）或撤销 toast
          const t0 = Date.now();
          let ok = null;
          while (Date.now() - t0 < 2500 && !ok) {
            if (
              (await page.locator("[role=alertdialog]").count()) ||
              (await page.locator("[role=dialog]").count()) > before
            )
              ok = "确认框";
            else if (
              await page
                .locator("[data-sonner-toast]")
                .filter({
                  has: page.getByRole("button", { name: /^(撤销|Undo)$/ }),
                })
                .count()
            )
              ok = "撤销 toast";
            else await page.waitForTimeout(100);
          }
          if (ok) passed.push(`撤销分享链接（${ok}）`);
          else {
            problems.push(
              "资产详情 · 分享 ·「撤销工作空间链接」：点了直接撤销，没有确认框也没有「撤销」toast",
            );
            await shot(page, "M08-撤销分享链接");
          }
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
        });
        await step("设置 · API Key「吊销」", async () => {
          await go(page, "#/settings/api-keys");
          await page
            .getByRole("button", { name: /^吊销$/ })
            .first()
            .click();
          await expectUndoOrConfirm(page, "设置 · API Key「吊销」");
        });
        await step("设置 · 成员「移除成员」", async () => {
          await go(page, "#/settings/members");
          const rm = page.getByRole("button", { name: /^移除 周敏$/ });
          if (await rm.count()) await rm.first().click();
          else await clickMenuItem(page, "周敏 的更多操作", /移除/);
          await expectUndoOrConfirm(page, "设置 · 成员「移除成员」");
        });
        await step("设置 · 成员「撤销邀请」", async () => {
          await go(page, "#/settings/members");
          await page
            .getByRole("button", { name: /^撤销$/ })
            .first()
            .click();
          await expectUndoOrConfirm(page, "设置 · 成员「撤销邀请」");
        });
        await step("设置 · Kumi 助手 · 确认方式换成「自动运行」", async () => {
          await go(page, "#/settings/assistant");
          await page
            .getByRole("combobox", { name: "确认方式" })
            .first()
            .click();
          await page
            .getByRole("option", { name: /自动运行/ })
            .first()
            .click();
          await expectUndoOrConfirm(
            page,
            "设置 · Kumi 助手 · 确认方式换成「自动运行」",
          );
        });
      }
      await ctx.close();
    }
    report(
      "M08",
      problems,
      `会改变他人或外部的操作都有撤回或确认：${passed.join("；")}`,
    );
  }

  // ======================================================================================================
  // M11 没权限的不显示、不置灰
  // ======================================================================================================
  if (ROWS.has("M11")) {
    const problems = [];
    let n = 0;
    const disabledOn = () => {
      const vis = (e) => {
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return (
          r.width > 0 &&
          r.height > 0 &&
          cs.visibility !== "hidden" &&
          !e.closest("[aria-hidden=true],[inert]")
        );
      };
      const name = (e) =>
        (
          e.getAttribute("aria-label") ||
          e.innerText ||
          e.getAttribute("title") ||
          e.getAttribute("placeholder") ||
          e.getAttribute("name") ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 40);
      const NOTE =
        /只有|只读|没有权限|无权|需要.*(权限|所有者|编辑者)|仅|查看者|成员不能|Only|read-only|permission|のみ|権限/;
      const out = [];
      for (const e of document.querySelectorAll(
        "button,[role=button],[role=switch],[role=tab],[role=menuitem],[role=combobox],input,select,textarea,a",
      )) {
        if (!vis(e)) continue;
        const dis =
          e.disabled ||
          e.getAttribute("aria-disabled") === "true" ||
          e.hasAttribute("data-disabled");
        if (!dis) continue;
        if (
          e.closest(
            "[data-composer-root],[data-composer-bar],[data-question],[data-approval]",
          )
        )
          continue; // 输入为空时的发送等：不是权限
        // 说明要看得见：旁边（4 层祖先内）有写明原因的文字，或 aria-describedby 指向一段看得见的说明。只在悬停时出现的 title 不算
        const db = (e.getAttribute("aria-describedby") || "")
          .split(/\s+/)
          .filter(Boolean)
          .map((id) => document.getElementById(id));
        let explained = db.some(
          (x) => x && vis(x) && NOTE.test(x.innerText || ""),
        );
        for (
          let x = e.parentElement, k = 0;
          x && k < 4 && !explained;
          x = x.parentElement, k++
        )
          if (NOTE.test(x.innerText || "")) explained = true;
        out.push({
          name: name(e) || e.outerHTML.slice(0, 60),
          explained,
          hover: e.getAttribute("title") || "",
        });
      }
      return out;
    };
    const ROLE_PAGES = PAGES.filter((p) => !p.owner);
    const greyed = new Map();
    for (const width of WIDTHS) {
      const owner = new Map();
      await pool(ROLE_PAGES, CONCURRENCY, async (pg) => {
        const { ctx, page } = await open(width);
        try {
          await go(page, pg.hash);
          owner.set(
            pg.key,
            new Set((await page.evaluate(disabledOn)).map((x) => x.name)),
          );
        } finally {
          await ctx.close();
        }
      });
      for (const [who, ck] of [
        ["成员", memberCk],
        ["查看者", viewerCk],
      ]) {
        const pages =
          who === "成员"
            ? [
                ...ROLE_PAGES,
                { key: "会话（成员自己的）", hash: `#/c/${memberSess.id}` },
              ]
            : ROLE_PAGES;
        await pool(pages, CONCURRENCY, async (pg) => {
          const { ctx, page } = await open(width, { ck });
          try {
            await go(page, pg.hash);
            const list = await page.evaluate(disabledOn);
            const own = owner.get(pg.key) ?? new Set();
            const bad = list.filter((x) => !x.explained && !own.has(x.name));
            if (process.env.WALK_DEBUG && list.length)
              console.log(
                `[M11 ${who} ${pg.key} ${width}] disabled：${list.map((x) => `${x.name}${x.explained ? "（有说明）" : own.has(x.name) ? "（所有者也 disabled）" : ""}`).join(" | ")}`,
              );
            for (const b of bad) {
              const k = `${who}|${b.name}|${b.hover}`;
              if (!greyed.has(k)) greyed.set(k, { who, b, where: [] });
              greyed.get(k).where.push(`${pg.key}@${width}`);
            }
            if (bad.length) await shot(page, `M11-${who}-${pg.key}-${width}`);
            n++;
          } catch (e) {
            problems.push(
              `${who} · ${pg.key} · ${width}：走查异常 ${String(e.message || e).split("\n")[0]}`,
            );
          } finally {
            await ctx.close();
          }
        });
      }
    }
    // 同一个入口在很多页都一样（侧栏、顶栏）：合成一条，列出页面
    for (const { who, b, where } of greyed.values())
      problems.push(
        `${who}：置灰的能力入口「${b.name}」（所有者可用，${who}看到的是 disabled${b.hover ? `，原因只在悬停提示里：「${b.hover.slice(0, 30)}」` : "，旁边没有看得见的说明（只有悬停 / 读屏能读到）"}）；出现在 ${where.length} 处：${where.slice(0, 6).join("、")}${where.length > 6 ? "…" : ""}。复现：用${who}账号打开这些页面`,
      );
    report(
      "M11",
      problems,
      `成员、查看者走 ${n} 页次（1280 / 420）：没有置灰的能力入口`,
    );
  }
} catch (e) {
  errorsOut.push("脚本异常：" + (e?.stack || e));
} finally {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await browser?.close().catch(() => {});
  server.kill();
  executor.close();
  await model.close();
}
if (errorsOut.length) {
  // 准备数据失败、脚本自己的异常：没跑到的行如实报红，免得被当成通过
  for (const e of errorsOut.filter((x) => !x.startsWith("[页面脚本错误")))
    console.log(
      `GATE ${[...ROWS][0] ?? "M01"} FAIL 走查没跑完：${String(e).split("\n").slice(0, 3).join(" ")}`,
    );
  for (const e of errorsOut
    .filter((x) => x.startsWith("[页面脚本错误"))
    .slice(0, 10))
    console.error(e);
  if (errorsOut.some((x) => !x.startsWith("[页面脚本错误"))) failCount++;
}
writeFileSync(
  join(out, "README.txt"),
  `交互走查截图（只截了有问题的地方）\n${new Date().toISOString()}\n`,
);
console.log(
  `走查用时 ${Math.round((Date.now() - started) / 1000)} 秒；截图在 ${out}`,
);
process.exit(failCount ? 1 : 0);
