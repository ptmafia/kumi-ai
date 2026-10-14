// 10/14 晚复测（docs/product-review/2026-10-14-acceptance.md 末尾）P0 与 P1-2 / 3 / 4 / 5 的修复走查：生产构建 + 随机端口 + 临时数据目录 +
// KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 门槛种子（scripts/gate-walk-setup.ts + scripts/gate/seed.ts：DTC 公共本体、假 Meta 等）+
// 应用种子（scripts/app-chrome-walk-setup.ts：用户自己的「Ontology Atlas」等）+ 本机执行服务 + 脚本模型（照复测里真实模型的调用顺序）。
// 1280 / 420 截图放 WALK_OUT（默认 /tmp/kumi-retestp0）。
//   P0：应用会话（搭建目标只有名字、从没建成）里说「图谱是空白的，修一下」：模型按名字去开「Ontology Atlas」被退回 → 出提问卡「是要改「Ontology Atlas」吗？」
//       → 选了以后才打开；选之前沙箱里没有它的项目。
//   P1-2：新建本体（场景还没建）时卡片说到已有场景、没给「新开」被退回 → 出「接着哪一套」带「新开一个场景」→ 用户在输入框里直接说新开 → 卡片收掉、模型按它继续。
//   P1-3：新建场景确认卡不显示「标识」；口径卡选项标题没有 omni_purchase / purchase / fb_pixel_purchase（挪进说明）。
//   P1-4：「最近 7 天每天的花费和 ROAS」图表：ROAS 在右轴、不贴 0。
//   P1-5：「上周 ROAS 最差的 3 个活动」：模型传 last_7_days，服务端按上一个自然周算；卡片副标题去掉没做的「对比上周」；表格活动名列宽。
// 用法：先构建，再 node --import tsx scripts/retest-p0-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、KUMI_CLIENT_DIR、CHROME_PATH、WALK_OUT
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { startGateFakePlatforms } from "./gate/fake-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR ? resolve(process.env.KUMI_CLIENT_DIR) : "";
const out = process.env.WALK_OUT || "/tmp/kumi-retestp0";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[retest-p0] ${s}\n`);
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
const jsonOf = (s) => {
  try {
    const k = String(s).indexOf("{");
    return k < 0 ? null : JSON.parse(String(s).slice(k));
  } catch {
    return null;
  }
};
const check = (cond, msg) => (cond ? notes.push("OK " + msg) : errors.push(msg));

// ---- 环境
const model = await startScriptedModel();
const platforms = await startGateFakePlatforms();
const CF = { token: "cf-retest-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-retest" };
const fakeCf = await startFakeCloudflare(CF);
const sbxRoot = mkdtempSync(join(tmpdir(), "kumi-retestp0-sbx-"));
const executor = createLocalExecutor({ rootDir: sbxRoot, authToken: "walk" });
await new Promise((r) => executor.listen(0, "127.0.0.1", r));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-retestp0-"));
const EMAIL = "linxia@kumi-gate.test";
const PASSWORD = "retestp0-pass-1";
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  CF_API_BASE: fakeCf.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
  CF_DISPATCH_SECRET: "retest-secret",
  CF_SANDBOX_URL: `http://127.0.0.1:${executor.address().port}/`,
  CF_SANDBOX_TOKEN: "walk",
  ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}),
});
const prep = lastJson(await runChild(["--import", "tsx", "scripts/gate-walk-setup.ts"], { ...env, GATE_WALK_MODE: "main", WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base }), "准备（gate-walk-setup）");
const seed = lastJson(await runChild(["--import", "tsx", "scripts/gate/seed.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_FAKE_URL: platforms.url }), "种门槛数据（gate/seed）");
lastJson(await runChild(["--import", "tsx", "scripts/app-chrome-walk-setup.ts"], { ...env, GATE_WORKSPACE: prep.workspaceId, GATE_OWNER: prep.userId, GATE_MEMBER: seed.users.member.id }), "发布应用（app-chrome-walk-setup）");
log(`数据就绪：${dataDir}`);

const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-60000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-60000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const waitIdle = async (sid, ms = 30000) => {
  for (let k = 0; k < ms / 200; k++) {
    const s = await api("GET", `/sessions/${sid}`);
    if (!s.activeRun) return s;
    await sleep(200);
  }
  throw new Error("运行没结束：" + sid);
};
const actionsOf = async (sid) => {
  const s = await api("GET", `/sessions/${sid}`);
  const runIds = [...new Set((s.messages ?? []).map((m) => m.runId).filter(Boolean)), ...(s.activeRun ? [s.activeRun] : [])];
  const all = [];
  for (const id of runIds) all.push(...((await api("GET", `/runs/${id}`)).actions ?? []));
  return all;
};

// ---- 已有的场景（P1-2 的卡片要提到它）
const onto = await api("GET", "/ontology");
const oldScenario = onto.scenarios?.[0]?.name ?? "双 11 投放";
notes.push(`已有场景：${onto.scenarios?.map((s) => s.name).join("、")}`);

// ---- 脚本模型（照复测里真实模型的调用顺序）
const seen = {};
const last = (i) => String(i.toolResults.at(-1)?.content ?? "");
const metricForm = JSON.parse(readFileSync(new URL("../tests/fixtures/ontology/retest-1014-metric-question.json", import.meta.url), "utf8"));
model.setScript("kumi-walk", (i) => {
  if (/标题|title/i.test(i.system.slice(0, 200)) && !i.tools.length) return { text: "会话" };
  const n = i.toolResults.length;
  const u = i.lastUser;
  // P0：应用会话
  if (u.includes("图谱是空白的")) {
    if (n === 0) return { text: "我重新进入这个应用接着修。", calls: [{ id: "p0a", name: "start_build", args: { kind: "app", name: "Meta 花费与 ROAS 日报看板" } }] };
    if (n === 1) return { text: "", calls: [{ id: "p0b", name: "open_app_project", args: { app: "Meta 花费与 ROAS 日报看板" } }] };
    if (n === 2) {
      seen.p0Own = last(i);
      return { text: "", calls: [{ id: "p0c", name: "open_app_project", args: { app: "Ontology Atlas" } }] };
    }
    if (n === 3) {
      seen.p0Atlas = last(i);
      return {
        text: "",
        calls: [
          {
            id: "p0d",
            name: "ask_user",
            args: {
              title: "是要改「Ontology Atlas」吗？",
              description: "这个对话里的应用还没做出来过。带图谱的是你的另一个应用「Ontology Atlas」。",
              form: { type: "object", properties: { target: { type: "string", title: "要改哪个", oneOf: [{ const: "atlas", title: "改「Ontology Atlas」" }, { const: "here", title: "不是，在这个对话里接着做" }] } }, required: ["target"] },
            },
          },
        ],
      };
    }
    if (n === 4) {
      seen.p0Answer = last(i);
      if (!/"atlas"/.test(seen.p0Answer)) return { text: "好的，不动「Ontology Atlas」，在这个对话里接着做。" };
      return { text: "", calls: [{ id: "p0e", name: "open_app_project", args: { app: "Ontology Atlas" } }] };
    }
    seen.p0Open ||= String(i.toolResults.find((r) => r.id === "p0e")?.content ?? "");
    return { text: "好的，改「Ontology Atlas」：先恢复它的源码，看图谱为什么是空白的。" };
  }
  // P1-2 / P1-3：新建本体
  if (u.includes("复盘 Meta")) {
    if (n === 0) return { text: "我先进入本体搭建。", calls: [{ id: "b1", name: "start_build", args: { kind: "ontology", name: "Meta 复盘 1014" } }] };
    if (n === 1)
      return {
        text: "",
        calls: [
          {
            id: "b2",
            name: "ask_user",
            args: {
              title: "这次想补哪些？",
              description: `场景「${oldScenario}」已发布 v1。下面选这次要补的（可多选）。`,
              form: {
                type: "object",
                "x-kumi-step": 1,
                "x-kumi-accept-recommended": true,
                properties: { extras: { type: "array", title: "这次想补哪些", items: { oneOf: [{ const: "rule", title: "一条自动提醒：ROAS 连续低于 1.5 就提醒我", "x-kumi-recommended": true }, { const: "questions", title: "再补几道基准问题" }] }, default: ["rule"] } },
              },
            },
          },
        ],
      };
    if (n === 2) {
      seen.b2 = last(i);
      return {
        text: "",
        calls: [
          {
            id: "b3",
            name: "ask_user",
            args: {
              title: "接着哪一套？",
              description: `工作空间里已经有场景「${oldScenario}」。`,
              form: {
                type: "object",
                "x-kumi-step": 1,
                "x-kumi-accept-recommended": true,
                properties: {
                  which: {
                    type: "string",
                    title: "这次在哪一套上做",
                    "x-kumi-kind": "scope",
                    "x-kumi-reason": "这次复盘的是 Meta 投放，和已有场景的范围不同，分开更清楚",
                    default: "new",
                    oneOf: [
                      { const: "old", title: `接着完善场景「${oldScenario}」`, description: "在已发布的场景上补规则和基准问题" },
                      { const: "new", title: "新开一个场景「Meta 复盘 1014」", description: "只放这次 Meta 复盘要用的口径、分群和基准问题", "x-kumi-recommended": true },
                    ],
                  },
                },
                required: ["which"],
              },
            },
          },
        ],
      };
    }
    // 用户点了卡片（不是这次走查的路径）：照样往下
    return { text: "好的。" };
  }
  // 用户没点卡片、在输入框里说了（插话）：之后的请求里最后一条用户消息是这句，提问的工具结果在它前面
  if (u.includes("新开一个，名称用")) {
    if (n === 0) {
      seen.b3 = JSON.stringify(i.messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).slice(-2));
      return {
        text: "好的，新开一个场景。",
        calls: [{ id: "b4", name: "create_scenario", args: { name: "Meta 复盘 1014", slug: "meta_review_1014", description: "复盘 Meta 广告投放效果：按广告活动看花费、ROAS。", uses: [] } }],
      };
    }
    if (n === 1) {
      seen.b4 = last(i);
      const form = structuredClone(metricForm.form);
      // 选项里的数字要出自本会话的试算（服务端核对）；走查只看选项的写法，按处理方式题出
      for (const f of Object.values(form.properties)) f["x-kumi-kind"] = "handling";
      return { text: "", calls: [{ id: "b5", name: "ask_user", args: { title: metricForm.title, description: metricForm.description, form } }] };
    }
    seen.b5 = last(i);
    return { text: "口径先这样，之后再细调。" };
  }
  // P1-4：最近 7 天每天
  if (u.includes("最近 7 天每天")) {
    if (n === 0) return { text: "", calls: [{ id: "q2a", name: "compute_metric", args: { metric: "花费", period: "last_7_days", grain: "day" } }] };
    if (n === 1) return { text: "", calls: [{ id: "q2b", name: "compute_metric", args: { metric: "ROAS（平台口径）", period: "last_7_days", grain: "day" } }] };
    if (n === 2) {
      const sp = jsonOf(i.toolResults[0].content);
      const ro = jsonOf(i.toolResults[1].content);
      seen.q2 = { spend: sp?.rows?.length, roas: ro?.rows?.length };
      const rows = (sp?.rows ?? []).map((r, k) => ({ date: String(r.group?.date ?? "").slice(5), spend: { $ref: `q2a#/rows/${k}/value` }, roas: { $ref: `q2b#/rows/${k}/value` } }));
      return {
        text: "",
        calls: [
          {
            id: "q2c",
            name: "show_card",
            args: { type: "chart", title: "Meta 每天花费与 ROAS", subtitle: "最近 7 天 · 平台口径", data: { kind: "line", x: { key: "date", label: "日期", type: "category" }, series: [{ key: "spend", label: "花费", unit: "currency:CNY" }, { key: "roas", label: "ROAS（平台口径）" }], rows }, sources: [{ stepId: "q2a" }, { stepId: "q2b" }] },
          },
        ],
      };
    }
    seen.q2card = last(i);
    return { text: "最近 7 天每天的花费和 ROAS 见上图（花费左轴、ROAS 右轴）。" };
  }
  // P1-5：上周最差 3 个
  if (u.includes("上周 ROAS 最差")) {
    if (n === 0) return { text: "", calls: [{ id: "q3a", name: "compute_metric", args: { metric: "ROAS（平台口径）", period: "last_7_days", groupBy: ["campaign"], order: "asc", limit: 3 } }] };
    if (n === 1) {
      seen.q3 = jsonOf(last(i));
      return {
        text: "",
        calls: [
          {
            id: "q3b",
            name: "show_card",
            args: {
              type: "table",
              title: "上周 ROAS 最低的 3 个广告活动",
              subtitle: `${seen.q3?.period?.from ?? ""}–${seen.q3?.period?.to ?? ""} · ROAS（平台口径）· 对比上周`,
              data: {
                columns: [
                  { key: "rank", label: "名次", type: "number" },
                  { key: "campaign", label: "广告活动", type: "text", priority: 1 },
                  { key: "roas", label: "ROAS（平台口径）", type: "number", priority: 1 },
                  { key: "spend", label: "花费", type: "currency", priority: 1 },
                ],
                rows: [0, 1, 2].map((k) => ({ rank: { $ref: `q3a#/rows/${k}/rank` }, campaign: { $ref: `q3a#/rows/${k}/group/campaign/title` }, roas: { $ref: `q3a#/rows/${k}/value` }, spend: { $ref: `q3a#/rows/${k}/denominator` } })),
              },
              sources: [{ stepId: "q3a" }],
            },
          },
        ],
      };
    }
    seen.q3card = last(i);
    const ties = seen.q3?.ranking?.ties;
    return { text: `上周（${seen.q3?.period?.from}–${seen.q3?.period?.to}）ROAS 最低的 3 个活动见上表。${ties ? `ROAS 为 ${ties.value} 的活动一共有 ${ties.total} 个，这里列花费最多的 ${ties.shown} 个。` : ""}` };
  }
  return { text: "好的。" };
});

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), prep.workspaceId);
const page = await ctx.newPage();
page.on("pageerror", (e) => errors.push(`页面错误 ${e}`));
/** 两种宽度各截一张（同一个页面改视口宽度），并量横向溢出 */
const shots = async (name, locator) => {
  for (const width of [1280, 420]) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(400);
    if (locator) await page.locator(locator).last().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(200);
    const file = join(out, `${name}-${width}.png`);
    await page.screenshot({ path: file });
    notes.push(file);
    const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth > document.scrollingElement.clientWidth + 1);
    if (overflow) errors.push(`${name} @${width} 页面横向溢出`);
  }
  await page.setViewportSize({ width: 1280, height: 860 });
};
const send = async (sid, text) => {
  await page.goto(base + `/#/c/${sid}`);
  await page.locator("[data-composer]").waitFor();
  await page.locator("[data-composer]").fill(text);
  await page.keyboard.press("Enter");
};

try {
  // ================= P0
  await api("PATCH", "/settings/publish", { enabled: true });
  const appSession = await api("POST", "/sessions", { name: "Meta 花费与 ROAS 日报看板", build: { kind: "app", target: { name: "Meta 花费与 ROAS 日报看板" } } });
  await api("POST", `/sessions/${appSession.id}/build/end`, {});
  await send(appSession.id, "图谱是空白的，修一下");
  await page.locator("[data-question]").waitFor({ timeout: 30000 });
  check(/还没有发布过/.test(seen.p0Own ?? "") && /不要去资产库按名字找别的应用/.test(seen.p0Own ?? ""), `P0 打开这个对话没建成的应用：说明没有源码、不要去资产库按名字找（${(seen.p0Own ?? "").slice(0, 80)}）`);
  check(/没有打开「Ontology Atlas」/.test(seen.p0Atlas ?? "") && /ask_user/.test(seen.p0Atlas ?? ""), `P0 按名字打开「Ontology Atlas」被退回、要求先问（${(seen.p0Atlas ?? "").slice(0, 80)}）`);
  const before = existsSync(join(sbxRoot)) ? JSON.stringify(readdirSync(sbxRoot, { recursive: true })).includes("ontology-atlas") : false;
  check(!before, "P0 问之前沙箱里没有恢复「Ontology Atlas」的项目");
  await shots("P0-是要改Ontology-Atlas吗-提问卡", "[data-question]");
  await page.locator("[data-question] [role=radio], [data-question] input[type=radio]").first().click().catch(async () => page.getByText("改「Ontology Atlas」").first().click());
  await page.locator("[data-question] button[type=submit], [data-question] [data-question-submit]").first().click().catch(async () => page.getByRole("button", { name: /提交|确定|发送/ }).first().click());
  let p0s = await waitIdle(appSession.id);
  for (let k = 0; k < 150 && !(p0s.messages ?? []).some((m) => m.role === "assistant" && /改「Ontology Atlas」|不动/.test(String(m.content))); k++) {
    await sleep(200);
    p0s = await waitIdle(appSession.id);
  }
  notes.push("P0 会话消息：" + JSON.stringify((p0s.messages ?? []).map((m) => [m.role, String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).slice(0, 100)])));
  // 选了以后放行：open_app_project 不再被「不是这个对话的应用」退回（本机执行服务不认 /home/user 绝对路径，真正写文件那步在这里会报路径错，与本修复无关）
  check(!!seen.p0Open && !/没有打开「Ontology Atlas」/.test(seen.p0Open), `P0 用户在提问卡上选了以后放行打开「Ontology Atlas」（结果：${(seen.p0Open ?? "").replace(/\s+/g, " ").slice(0, 120)}）`);
  await page.waitForTimeout(500);
  await shots("P0-选了以后才打开", "[data-question-done]");

  // ================= P1-2 / P1-3
  const b = await api("POST", "/sessions", { build: { kind: "ontology" } });
  await send(b.id, "我想复盘 Meta 广告投放效果");
  await page.locator("[data-question]").waitFor({ timeout: 30000 });
  check(/新开一个场景/.test(seen.b2 ?? ""), `P1-2 只问「补哪些」、不给新开的卡被退回（${(seen.b2 ?? "").slice(0, 100)}）`);
  const qText = await page.locator("[data-question]").last().innerText();
  check(/新开一个场景/.test(qText), "P1-2 提问卡里有「新开一个场景」");
  await shots("P1-2-接着哪一套-带新开一个场景", "[data-question]");
  // 不点卡片，直接在输入框里说
  await page.locator("[data-composer]").fill("不要改之前那个场景，新开一个，名称用 Meta 复盘 1014");
  await page.keyboard.press("Enter");
  await page.locator("[data-approval]").waitFor({ timeout: 30000 });
  check(/reason\\?":\\?"replied/.test(seen.b3 ?? "") && /新开一个，名称用 Meta 复盘 1014/.test(seen.b3 ?? ""), `P1-2 输入框里的话直接当回答，不用先点跳过（${(seen.b3 ?? "").slice(0, 120)}）`);
  const replied = await page.locator("[data-question-done]").last().innerText().catch(() => "");
  check(/你在输入框里回复了/.test(replied), `P1-2 卡片写「你在输入框里回复了」（${replied.replace(/\s+/g, " ").slice(0, 80)}）`);
  const approval = await page.locator("[data-approval]").last().innerText();
  check(!/标识|meta_review_1014/.test(approval), `P1-3 新建场景确认卡不显示内部标识（${approval.replace(/\s+/g, " ").slice(0, 120)}）`);
  await shots("P1-2-输入框回复后-P1-3-新建场景确认卡", "[data-approval]");
  await page.locator("[data-approval]").last().getByRole("button", { name: /^(允许|确认|新建|允许执行)/ }).first().click();
  await page.locator("[data-question]").waitFor({ timeout: 30000 });
  const metricQ = await page.locator("[data-question]").last().innerText();
  check(!/（omni_purchase）|（purchase）|（fb_pixel_purchase）/.test(metricQ) && /全渠道购买/.test(metricQ), `P1-3 口径卡选项标题没有字段名（${metricQ.replace(/\s+/g, " ").slice(0, 160)}）`);
  check(/平台字段：omni_purchase/.test(metricQ), "P1-3 字段名挪到了选项说明里");
  await shots("P1-3-口径卡选项人话", "[data-question]");
  const pendingQ = (await actionsOf(b.id)).find((a) => a.kind === "question" && a.status === "awaiting_input");
  if (pendingQ) await api("POST", `/actions/${pendingQ.id}/answer`, { skipped: true });
  await waitIdle(b.id);

  // ================= P1-4
  const q2 = await api("POST", "/sessions", {});
  await send(q2.id, "最近 7 天每天的花费和 ROAS");
  await page.locator('[data-card="chart"]').waitFor({ timeout: 60000 });
  await waitIdle(q2.id, 60000);
  const rightTicks = await page.locator('[data-card="chart"] [data-axis="right"]').count();
  check(rightTicks >= 2, `P1-4 图表有右轴刻度（${rightTicks} 个）；本次取数 ${JSON.stringify(seen.q2)}`);
  const legend = await page.locator('[data-card="chart"]').innerText();
  check(/右轴/.test(legend), "P1-4 图例标出右轴");
  await shots("P1-4-花费左轴-ROAS右轴", '[data-card="chart"]');

  // ================= P1-5
  const q3 = await api("POST", "/sessions", {});
  await send(q3.id, "上周 ROAS 最差的 3 个活动是哪些？");
  await page.locator('[data-card="table"]').waitFor({ timeout: 60000 });
  await waitIdle(q3.id, 60000);
  const p = seen.q3?.period;
  const monday = p ? new Date(p.from + "T00:00:00Z").getUTCDay() === 1 : false;
  check(monday && p && Date.parse(p.to) - Date.parse(p.from) === 6 * 86400000, `P1-5「上周」按上一个自然周（周一至周日）：${JSON.stringify(p)}`);
  check((seen.q3?.answerNotes ?? []).some((x) => /自然周/.test(x)), "P1-5 结果写明按自然周");
  const tableCard = await page.locator('[data-card="table"]').innerText();
  check(!/对比上周/.test(tableCard), `P1-5 副标题去掉了没做的「对比上周」（${tableCard.split("\n").slice(0, 2).join(" | ")}）`);
  notes.push(`P1-5 并列信息：${JSON.stringify(seen.q3?.ranking)}`);
  const widths = await page.evaluate(() => [...document.querySelectorAll('[data-card="table"] colgroup col')].map((c) => c.getAttribute("style")));
  notes.push(`P1-5 表格列宽：${JSON.stringify(widths)}`);
  await shots("P1-5-上周最差3个-自然周-列宽", '[data-card="table"]');
} catch (e) {
  errors.push("走查中断：" + (e?.stack || e));
  await page.screenshot({ path: join(out, "ERROR.png") }).catch(() => {});
} finally {
  await browser.close().catch(() => {});
  server.kill();
  executor.close();
  await model.close?.();
  await platforms.close?.();
  await fakeCf.close?.();
}
for (const n of notes) console.log("NOTE " + n);
for (const e of errors) console.log("FAIL " + e);
console.log(errors.length ? `走查有 ${errors.length} 处问题` : "走查通过");
process.exit(errors.length ? 1 : 0);
