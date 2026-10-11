// 本体 P1 一体化走查（计划 N9 / §M；补齐只有服务端测试的四段）：生产构建 + 假广告平台（tests/helpers/fake-ad-platforms.ts）+ 脚本化的假模型，
// 中英日三种语言各走一遍（同一个工作空间，每种语言用自己的分群、广告活动和叫法），每一步在 1280×800 / 1280×640 / 420 宽截图并做几何检查：
//   A. 对话里建分群：说一句话 → 本体变更确认卡上「现在有 N 个：…」→「修改」改阈值 →「按修改保存并生效」→ 自动发布；
//      类型抽屉「分群」一节写「现在 N 个」，对象页签「分群」下拉筛出同样那几个；
//   B. 写广告平台：Agent 还没打开「暂停广告活动」→ 一张「给「投放分析」打开「暂停广告活动」」的确认 → 动作确认卡（状态 active → paused、
//      经集成「Meta Ads」）→ 允许 → 假 Meta 收到一次写请求、广告活动已暂停；审计里有「执行本体动作」「调用系统集成」；
//   C. 主管评审：「把日预算调到 1500」超过评审线 → 不出本人确认卡，会话里是「交给主管评审」的只读卡 → 王主管在评审单里通过 →
//      服务端用发起人身份执行（假 Meta 的日预算变了）→ 结论写回发起人的会话；
//   D. 越用越懂：两个人三次问到本体里对不上的叫法（「光棍节大促」；「双十一大促」现在已经能直接对上「双 11」）、三次问到没有的指标 →「检查变化」（每日任务的同一步）→
//      「自动应用了」一行「现在说「光棍节大促」也能找到营销活动「双 11」」、「待处理」一行缺的指标 + 概览「待处理」的计数 →
//      对象抽屉「同义词：光棍节大促」→ 再问时直接找到（解析为完整命中）→ 抽屉里删掉别名（撤销）。
// 判断模型（评估设置里的评判模型）就是这个假模型：按提示词里的叫法给出别名 / 补指标的提议。
// 用法：npm run build && node --import tsx scripts/ontology-p1-walkthrough.mjs（环境变量：CHROME_PATH、P1_WALK_OUT、P1_WALK_LANGS=zh,en,ja）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry as convoGeometry } from "./walkthrough-geometry.mjs";
import { startFakePlatforms, seedDouble11, metaCampaignId, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { adActions } from "../server/ontology/packs/ads.ts";
import { txOf } from "../server/ontology/packs/build.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";
import { objectId } from "../shared/ontology/ids.ts";
import { translate } from "../shared/i18n/index.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.P1_WALK_OUT || join("/tmp/kumi-p1-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });
const LANGS = (process.env.P1_WALK_LANGS || "zh,en,ja").split(",");
const PARTS = new Set((process.env.P1_WALK_PARTS || "A,B,C,D").split(","));

const BOSS_EMAIL = "boss@example.com";
const BOSS_PASSWORD = "boss-walk-pass-1";

// ---- 假平台：「双 11」夹具；Meta 活动带账户与日预算（m1 800、m2 700、m3 650，其余 500；单位是分）----
const fake = await startFakePlatforms();
seedDouble11(fake);
const BUDGET_CENTS = { m1: "80000", m2: "70000", m3: "65000" };
for (const c of fake.meta.campaigns) Object.assign(c, { account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: BUDGET_CENTS[`m${c.id.slice(-1)}`] ?? "50000" });
for (const [i, c] of fake.google.campaigns.entries()) Object.assign(c, { customer: { id: FAKE_IDS.googleCustomer }, campaignBudget: { id: `77${i + 1}`, amountMicros: "300000000" } });
/** 假 Meta 上日预算高于 yuan 元的广告活动名（分群「现在命中谁」的期望值；前一种语言的评审会改掉一个活动的日预算） */
const metaOver = (yuan) => fake.meta.campaigns.filter((c) => Number(c.daily_budget) > yuan * 100).map((c) => c.name);
const metaCampaign = (m) => fake.meta.campaigns.find((c) => c.id === metaCampaignId(m));

// ---- 公共本体：DTC 夹具 + 广告活动的账户、日预算 + 数据包的三个集成动作；调日预算超过 1000 先请王主管评审 ----
const core = JSON.parse(readFileSync("tests/fixtures/ontology/dtc-core.json", "utf8"));
{
  const campaign = core.types.find((x) => x.name === "campaign");
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" }, { name: "budget_id", title: "预算编号", type: "identifier" });
  const [meta, google] = campaign.sources;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  google.input.query = "SELECT customer.id, campaign.id, campaign.name, campaign.status, campaign_budget.id, campaign_budget.amount_micros FROM campaign";
  Object.assign(google.map, { account_id: "/customer/id", daily_budget: { path: "/campaignBudget/amountMicros", scale: 1e-6 }, budget_id: "/campaignBudget/id" });
  const tx = txOf("zh");
  const m = adActions(tx, "meta");
  const g = adActions(tx, "google_ads");
  const REVIEW = { when: "params.daily_budget > 1000", note: "调整后的日预算超过 1,000 时先请主管评审", reviewers: [BOSS_EMAIL] };
  core.actions = m.map((a, i) => ({ ...a, integration: [...a.integration, ...g[i].integration], ...(a.name === "adjust_campaign_budget" ? { review: REVIEW } : {}) }));
}

// ---- 每种语言用自己的一套名字 ----
const PER = {
  zh: { seg: "hot_zh", segTitle: "高潜活动", pause: "m4", budget: "m7", term: "光棍节大促", metricTerm: "毛利率" },
  en: { seg: "hot_en", segTitle: "High-potential campaigns", pause: "m5", budget: "m8", term: "Singles Day push", metricTerm: "gross margin" },
  ja: { seg: "hot_ja", segTitle: "有望キャンペーン", pause: "m6", budget: "m9", term: "独身の日セール", metricTerm: "粗利率" },
};
let WS = "";
const campaignOid = (m) => objectId(WS, "campaign", `meta|${metaCampaignId(m)}`);

// ---- 假模型 ----
const bodies = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const jsonOf = (s) => {
  try {
    return JSON.parse(String(s).replace(/^\[step:[^\]]+\]\s*/, ""));
  } catch {
    return null;
  }
};
/** 评判模型的回答：别名（叫法对上「双 11」）或补指标 */
function judge(j) {
  const prompt = textOf((j.messages ?? []).find((m) => m.role === "user"));
  const term = JSON.parse(/Term: (".*")/.exec(prompt)?.[1] ?? '""');
  const lang = Object.keys(PER).find((l) => PER[l].term === term || PER[l].metricTerm === term);
  if (!lang) return { text: JSON.stringify({ kind: "none", reason: "not about the ontology" }) };
  if (PER[lang].metricTerm === term) return { text: JSON.stringify({ kind: "metric", need: term, reason: "本体里还没有这个指标" }) };
  const catalog = JSON.parse(/(\{"types".*\})\n/.exec(prompt)?.[1] ?? "{}");
  const d11 = (catalog.objects ?? []).find((o) => o.title === "双 11");
  if (!d11) return { text: JSON.stringify({ kind: "none", reason: "no object" }) };
  return { text: JSON.stringify({ kind: "alias", objectId: d11._oid, objectType: d11.type, reason: "说的就是双 11" }) };
}
function decide(j) {
  const msgs = j.messages ?? [];
  const system = textOf(msgs.find((m) => m.role === "system")) || (typeof j.system === "string" ? j.system : "");
  if (system.includes("strict, fair evaluator")) return judge(j);
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool");
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return { text: "本体 P1" };
  const call = (name, args) => ({ calls: [{ id: `call_${name}_${bodies.length}`, name, args }] });
  const lastResult = () => jsonOf(textOf(results.at(-1)));
  const tag = /^\[(分群|暂停|预算|叫法|缺指标):(zh|en|ja)\]/.exec(user);
  if (!tag) return { text: "OK." };
  const [, kind, lang] = tag;
  const P = PER[lang];
  if (kind === "分群") {
    if (results.length === 0)
      return call("propose_ontology_changes", {
        changes: [{ op: "add", kind: "segment", name: P.seg, value: { name: P.seg, title: P.segTitle, on: "campaign", description: P.segTitle, where: "daily_budget > 600" } }],
        summary: P.segTitle,
      });
    return { text: "OK: " + P.segTitle };
  }
  if (kind === "暂停") {
    const lastCall = after.flatMap((m) => m.tool_calls ?? []).at(-1)?.function?.name;
    if (lastCall === "onto_pause_campaign") return { text: "OK: paused." };
    if (tools.includes("onto_pause_campaign")) return call("onto_pause_campaign", { object: campaignOid(P.pause) });
    if (results.length === 0 && tools.includes("enable_ontology_action")) return call("enable_ontology_action", { action: "pause_campaign" });
    return { text: "没能打开动作：" + JSON.stringify(lastResult()).slice(0, 200) };
  }
  if (kind === "预算") {
    if (results.length === 0) return call("onto_adjust_campaign_budget", { object: campaignOid(P.budget), params: { daily_budget: 1500 } });
    return { text: "OK: submitted for review." };
  }
  if (kind === "叫法") {
    if (results.length === 0) return call("resolve_entity", { text: P.term });
    const r = lastResult();
    return { text: r?.coverage === "full" ? `FOUND ${r.candidates?.[0]?.title}` : `NOT FOUND ${P.term}` };
  }
  if (kind === "缺指标") {
    if (results.length === 0) return call("report_ontology_gap", { kind: "missing_concept", term: P.metricTerm });
    return { text: `NO METRIC ${P.metricTerm}` };
  }
  return { text: "OK." };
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
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-p1walk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "p1-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));
const { analystId, workspaceId } = JSON.parse(prep.o.trim().split("\n").at(-1));
WS = workspaceId;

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
let LANG = "zh";
const T = (s, p) => translate(LANG, s, p);
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const bossCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ownerCtx.newPage();
  const bossPage = await bossCtx.newPage();
  for (const p of [page, bossPage]) {
    p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
  }
  const api = (pg, method, path, body) =>
    pg.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "", "x-locale": localStorage.getItem("kumi-locale") || "zh" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (pg, method, path, body) => {
    const r = await api(pg, method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    return r.body;
  };
  const shot = (pg, name) => pg.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  /** 本体页、评审单的几何：页面不横向溢出；对话框在视口里；指定的按钮看得见、没被挡住；指定区域里的元素不超出右边 */
  const pageGeometry = async (pg, label, visible, scope) => {
    const g = await pg.evaluate(
      ({ sel, scope }) => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const overflow = document.documentElement.scrollWidth > vw + 1;
        const dlg = document.querySelector('[role="dialog"]');
        const r = dlg?.getBoundingClientRect();
        const roots = scope ? [...document.querySelectorAll(scope)] : [];
        const wide = roots.flatMap((l) => [...l.querySelectorAll("button, p, li, h2, h3, span, td, th")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, l.getBoundingClientRect().right) + 1 && !e.closest("[class*=overflow-auto], [class*=overflow-x-auto]"))).map((e) => (e.textContent || "").trim().slice(0, 24));
        let btn = null;
        if (sel) {
          const b = document.querySelector(sel);
          if (b) {
            b.scrollIntoView({ block: "nearest" });
            const br = b.getBoundingClientRect();
            const top = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
            btn = { bottom: Math.round(br.bottom), right: Math.round(br.right), covered: !!top && !b.contains(top) && !top.contains(b) };
          } else btn = { missing: true };
        }
        return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, wide: wide.slice(0, 4), btn };
      },
      { sel: visible ?? null, scope: scope ?? null },
    );
    if (g.overflow) errors.push(`[${LANG} ${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${LANG} ${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    if (g.wide.length) errors.push(`[${LANG} ${label}] 有元素超出右边：${g.wide.join(" | ")}`);
    if (g.btn?.missing) errors.push(`[${LANG} ${label}] 找不到 ${visible}`);
    else if (g.btn && (g.btn.bottom > g.vh + 1 || g.btn.right > g.vw + 1 || g.btn.covered)) errors.push(`[${LANG} ${label}] ${visible} 看不见 ${JSON.stringify(g.btn)}`);
  };
  /** 三种视口：会话页用走查共用的会话几何（卡片在正文列里、文字不被裁），其余页用 pageGeometry */
  const allViewports = async (pg, name, o = {}) => {
    for (const v of VIEWPORTS) {
      await pg.setViewportSize({ width: v.width, height: v.height });
      await pg.waitForTimeout(350);
      if (o.before) await o.before();
      if (o.convo) for (const b of await pg.evaluate(convoGeometry)) errors.push(`[${LANG} ${name} ${v.name}] ${b}`);
      await pageGeometry(pg, `${name} ${v.name}`, o.visible, o.scope);
      await shot(pg, `${name}-${v.name}`);
    }
    await pg.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}`);
      await shot(page, name.slice(0, 20) + "-失败").catch(() => {});
    }
  };
  /** 英文界面：这些区域里除用户内容（引号里的名字、定义里的中文标题）外不该有汉字 */
  const hanOutsideUser = (pg, sel) =>
    pg.evaluate((sel) => {
      const bad = [];
      const own = (t) => t.replace(/[“"「][^”"」]*[”"」]/g, "").replace(/广告活动|营销活动|暂停广告活动|调整日预算|新的日预算|日预算|状态|双 ?11( Meta m\d)?|双11 Meta m\d|王主管|所有者|投放分析|调整后的日预算超过 1,000 时先请主管评审|调整超过 20% 时先请你确认|名称|高潜活动|新状态/g, ""); // 「新状态」是集成自己声明的预览标签（集成构建助手按用户语言写的）
      for (const root of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(own(n.textContent)) && !n.parentElement.closest("[data-user-content]")) bad.push(n.textContent.trim());
      }
      return bad.slice(0, 6);
    }, sel);
  const login = async (pg, email, password) => {
    await pg.goto(base);
    await pg.locator('input[type="email"]').fill(email);
    await pg.locator('input[type="password"]').fill(password);
    await pg.locator('button[type="submit"]').click();
    await pg.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
    await pg.waitForTimeout(800);
  };
  const setLocale = async (pg, l) =>
    pg.evaluate(async (l) => {
      await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
      localStorage.setItem("kumi-locale", l);
    }, l);
  /** 发一句话，等这次运行停下来（完成、等确认或出错） */
  const say = async (pg, sessionId, input) => {
    const r = await ok(pg, "POST", `/sessions/${sessionId}/runs`, { input });
    for (let i = 0; i < 120; i++) {
      const s = await api(pg, "GET", `/runs/${r.runId}`);
      const st = s.body?.status ?? s.body?.run?.status;
      if (st && st !== "running" && st !== "queued") return { runId: r.runId, status: st, run: s.body };
      await pg.waitForTimeout(500);
    }
    throw new Error("运行一直没停下来：" + input);
  };
  const newSession = async (pg) => (await ok(pg, "POST", "/sessions", { agentId: analystId })).id;
  const openSession = async (pg, sessionId) => {
    await pg.goto(base + `/#/c/${sessionId}`);
    await pg.reload();
    await pg.locator("[data-transcript]").waitFor({ timeout: 15000 });
  };

  // ---------------------------------------------------------------- 准备
  await login(page, EMAIL, PASSWORD);
  let coreId = "";
  const objs = {};
  await step("00 准备：四个集成（Meta、Google Ads 带写动作）、发布公共本体、营销活动、王主管、Agent 绑定本体", async () => {
    const defs = fake.integrations();
    const PREVIEW = { component: "diff", fields: {}, impact: [{ label: "新状态", value: "/status", format: "text" }] };
    const writes = (p) =>
      STANDARD_WRITE_ACTIONS.filter((a) => a.platform === p).map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write", ...(a.name === "update_campaign_status" ? { preview: PREVIEW } : {}) }));
    for (const p of ["meta", "google_ads", "shopify", "ga4"]) {
      const d = defs[p];
      const data = p === "meta" || p === "google_ads" ? { ...d.data, actions: [...d.data.actions, ...writes(p)] } : d.data;
      await ok(page, "POST", "/resources", { kind: "integration", name: d.name, data, secret: d.secret });
    }
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await ok(page, "GET", "/ontology/core");
    const d = await ok(page, "PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.data.draftHash });
    await ok(page, "POST", "/ontology/core/publish", { expectedDraftHash: d.data.draftHash });
    await ok(page, "PATCH", "/ontology/core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, google_customer_id: FAKE_IDS.googleCustomer, ga4_property_id: FAKE_IDS.ga4Property }, timezone: "Asia/Shanghai", currency: "CNY" } });
    coreId = (await ok(page, "GET", "/ontology/core")).id;
    for (const v of [{ code: "d11", name: "双 11", budget: 20000 }, { code: "x12", name: "双 12", budget: 8000 }]) {
      const o = await ok(page, "POST", "/ontology/objects/marketing_initiative", { value: v });
      objs[v.code] = o.object._oid;
    }
    const inv = await ok(page, "POST", "/members", { email: BOSS_EMAIL, role: "editor" });
    const token = String(inv.inviteUrl).split("/#/invite/")[1];
    const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "王主管", password: BOSS_PASSWORD }) });
    if (acc.status !== 200) throw new Error("接受邀请失败 " + (await acc.text()));
    await login(bossPage, BOSS_EMAIL, BOSS_PASSWORD);
  });
  /** 每种语言开始时：Agent 只绑「调整日预算」（「暂停广告活动」留给对话里打开） */
  const bindAgent = async () => {
    const a = await ok(page, "GET", `/resources/${analystId}`);
    const pr = (await ok(page, "GET", "/bootstrap")).resources.find((x) => x.kind === "provider");
    await ok(page, "PUT", `/resources/${analystId}`, { kind: "agent", name: a.name, data: { ...a.data, providerId: pr.id, model: "fake-ontology", ontology: { ids: [coreId], actions: ["adjust_campaign_budget"] } } });
  };

  for (const lang of LANGS) {
    LANG = lang;
    const P = PER[lang];
    await setLocale(page, lang);
    await setLocale(bossPage, lang);
    await step("准备：Agent 绑定", bindAgent);

    // ------------------------------------------------------------ A. 分群
    if (PARTS.has("A")) await step("A1 对话里建分群：确认卡写现在有几个、可改阈值", async () => {
      const sid = await newSession(page);
      const r = await say(page, sid, `[分群:${lang}] ${P.segTitle}：日预算超过 600 的广告活动`);
      if (r.status !== "awaiting_approval") throw new Error("没有出确认卡：" + r.status);
      await openSession(page, sid);
      const card = page.locator("[data-approval]").last();
      await card.locator(`[data-segment-preview="${P.seg}"]`).waitFor({ timeout: 20000 });
      const hit = await card.locator(`[data-segment-preview="${P.seg}"]`).innerText();
      const want600 = metaOver(600);
      for (const want of want600) if (!hit.includes(want)) errors.push(`[${lang} A1] 「现在命中谁」里没有 ${want}：${hit}`);
      if (!hit.includes(String(want600.length))) errors.push(`[${lang} A1] 「现在命中谁」没写 ${want600.length} 个：${hit}`);
      const confirm = card.getByRole("button", { name: T("保存并生效"), exact: true });
      if (!(await confirm.count())) errors.push(`[${lang} A1] 主按钮不是「${T("保存并生效")}」`);
      if (lang === "en") {
        const han = await hanOutsideUser(page, "[data-approval]");
        if (han.length) errors.push(`[en A1] 确认卡里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "A1-分群确认卡", { convo: true, visible: "[data-approval] [data-approval-allow]" });
      await card.getByRole("button", { name: T("approval::修改"), exact: true }).click();
      const knob = card.locator(`[data-segment-preview="${P.seg}"] input[type=number]`).first();
      await knob.waitFor({ timeout: 5000 });
      await knob.fill("650");
      await page.waitForTimeout(300);
      await allViewports(page, "A2-分群确认卡-改阈值", { convo: true });
      await card.getByRole("button", { name: T("按修改保存并生效"), exact: true }).click();
      await card.waitFor({ state: "detached", timeout: 30000 });
      await page.locator('[data-card="ontology_changes"]').last().waitFor({ timeout: 20000 });
      await allViewports(page, "A3-分群已生效", { convo: true });
      const pub = await ok(page, "GET", "/ontology/core");
      const found = [];
      const walk = (v) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") {
          if (v.name === P.seg && typeof v.where === "string") found.push(v.where);
          Object.values(v).forEach(walk);
        }
      };
      walk(pub);
      if (!found.length) errors.push(`[${lang} A3] 分群没写进本体`);
      else if (!found.every((w) => w.replace(/\s+/g, " ") === "daily_budget > 650")) errors.push(`[${lang} A3] 改过的阈值没生效：${found.join(" | ")}`);
    });

    if (PARTS.has("A")) await step("A4 类型抽屉「分群」一节、对象页签「分群」下拉", async () => {
      await page.goto(base + "/#/ontology/core?tab=types");
      await page.reload();
      // Meta、Google Ads 的写动作都按约定建好了：广告活动不该标「能读，不能改」
      await page.locator('[data-ontology-type="campaign"] [data-ontology-data-status]').first().waitFor({ timeout: 15000 });
      const st = await page.locator('[data-ontology-type="campaign"] [data-ontology-data-status]').first().getAttribute("data-ontology-data-status");
      if (st !== "live") errors.push(`[${lang} A4] 广告活动的数据状态是 ${st}（写动作都建好了，应该是已接通）`);
      await page.locator('[data-ontology-type="campaign"]').first().click();
      const row = page.locator(`[data-ontology-type-drawer="campaign"] [data-ontology-segment="${P.seg}"]`);
      await row.waitFor({ timeout: 15000 });
      await row.locator("[data-ontology-segment-count]").filter({ hasText: /\d/ }).waitFor({ timeout: 20000 });
      const cnt = await row.locator("[data-ontology-segment-count]").innerText();
      const want650 = metaOver(650);
      if (!cnt.match(/\d+/) || Number(cnt.match(/\d+/)[0]) !== want650.length) errors.push(`[${lang} A4] 类型抽屉里分群数量不对（应为 ${want650.length}）：${cnt}`);
      await allViewports(page, "A4-类型抽屉-分群", { scope: "[data-ontology-type-drawer]", visible: `[data-ontology-segment="${P.seg}"] [data-ontology-segment-count]` });
      await page.goto(base + `/#/ontology/core?tab=objects&type=campaign&segment=${P.seg}`);
      await page.reload();
      await page.locator("[data-ontology-segment-filter]").waitFor({ timeout: 15000 });
      await page.locator("[data-ontology-object-row]").first().waitFor({ timeout: 20000 });
      await page.waitForTimeout(800);
      const rows = await page.locator("[data-ontology-object-row]").allInnerTexts();
      const seen = rows.join(" ");
      if (rows.length !== want650.length || want650.some((n) => !seen.includes(n))) errors.push(`[${lang} A4] 分群筛出来的不是 ${want650.join("、")}：${rows.map((x) => x.replace(/\s+/g, " ").slice(0, 40)).join(" | ")}`);
      const filter = await page.locator("[data-ontology-segment-filter]").innerText();
      if (!filter.includes(P.segTitle)) errors.push(`[${lang} A4] 分群下拉没显示「${P.segTitle}」：${filter}`);
      await allViewports(page, "A5-对象页签-分群筛选", { visible: "[data-ontology-segment-filter]" });
    });

    // ------------------------------------------------------------ B. 写广告平台
    if (PARTS.has("B")) await step("B1 打开动作的确认 → 暂停广告活动的确认卡（前后对比）→ 允许 → 平台已暂停、审计有记录", async () => {
      fake.reset();
      const sid = await newSession(page);
      const r = await say(page, sid, `[暂停:${lang}] 把${metaCampaign(P.pause).name}暂停`);
      if (r.status !== "awaiting_approval") throw new Error("没有出「打开动作」的确认：" + r.status);
      await openSession(page, sid);
      const enable = page.locator("[data-approval]").last();
      await enable.waitFor({ timeout: 20000 });
      const et = await enable.innerText();
      if (!et.includes("投放分析") || !et.includes("暂停广告活动")) errors.push(`[${lang} B1] 打开动作的确认卡没写清楚：${et.slice(0, 200)}`);
      await allViewports(page, "B1-打开动作的确认", { convo: true });
      await enable.getByRole("button", { name: T("允许使用"), exact: true }).click();
      await enable.waitFor({ state: "detached", timeout: 20000 });
      const card = page.locator("[data-approval]").last();
      await card.locator('[data-ontology-action-integration="meta"]').waitFor({ timeout: 30000 });
      const row = card.locator("tr").filter({ hasText: "状态" }).first();
      const rt = (await row.innerText()).replace(/\s+/g, " ");
      if (!/active/.test(rt) || !/paused/.test(rt)) errors.push(`[${lang} B1] 确认卡上没有状态的前后对比：${rt}`);
      const ct = await card.innerText();
      if (!ct.includes(metaCampaign(P.pause).name)) errors.push(`[${lang} B1] 确认卡没写是哪个广告活动`);
      if (fake.callsOf("meta").some((c) => c.method === "POST")) errors.push(`[${lang} B1] 确认前就调了写动作`);
      if (lang === "en") {
        const han = await hanOutsideUser(page, "[data-approval]");
        if (han.length) errors.push(`[en B1] 动作确认卡里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "B2-暂停的确认卡", { convo: true });
      await card.getByRole("button", { name: T("允许执行"), exact: true }).click();
      await card.waitFor({ state: "detached", timeout: 30000 });
      for (let i = 0; i < 40 && metaCampaign(P.pause).status !== "PAUSED"; i++) await page.waitForTimeout(250);
      if (metaCampaign(P.pause).status !== "PAUSED") errors.push(`[${lang} B1] 假 Meta 上没暂停：${metaCampaign(P.pause).status}`);
      const writes = fake.callsOf("meta").filter((c) => c.method === "POST");
      if (writes.length !== 1) errors.push(`[${lang} B1] 写请求应该正好 1 次，实际 ${writes.length}`);
      await page.waitForTimeout(1500);
      await allViewports(page, "B3-暂停之后的会话", { convo: true });
      const audit = await ok(page, "GET", "/audit?action=ontology.action&limit=20");
      const a = (audit.entries ?? []).find((e) => e.target === campaignOid(P.pause));
      if (!a || a.detail?.via !== "agent" || a.detail?.integration?.action !== "update_campaign_status" || a.detail?.ok !== true) errors.push(`[${lang} B1] 审计里没有这次暂停：${JSON.stringify(a ?? audit).slice(0, 300)}`);
      const en = await ok(page, "GET", "/audit?action=ontology.agent_action.enable&limit=20");
      if (!(en.entries ?? []).length) errors.push(`[${lang} B1] 审计里没有「允许 Agent 执行本体动作」`);
      await page.goto(base + "/#/settings/audit");
      await page.reload();
      const table = page.getByRole("table", { name: T("审计日志") });
      await table.waitFor({ timeout: 15000 });
      const tt = await table.innerText();
      for (const want of [T("audit::执行本体动作"), T("audit::调用系统集成")]) if (!tt.includes(want)) errors.push(`[${lang} B1] 审计页里没有「${want}」`);
      await allViewports(page, "B4-审计日志");
    });

    // ------------------------------------------------------------ C. 主管评审
    if (PARTS.has("C")) await step("C1 调日预算超过评审线：交给主管评审 → 王主管通过 → 服务端执行 → 结论写回会话", async () => {
      fake.reset();
      const sid = await newSession(page);
      const r = await say(page, sid, `[预算:${lang}] 把${metaCampaign(P.budget).name}的日预算调到 1500`);
      if (r.status === "awaiting_approval") errors.push(`[${lang} C1] 出了本人确认卡（应该直接交给主管评审）`);
      await openSession(page, sid);
      const card = page.locator('[data-card="ontology_action"]').last();
      await card.waitFor({ timeout: 20000 });
      const text = (await card.innerText()).replace(/[,，]/g, "");
      for (const want of ["王主管", "1500"]) if (!text.includes(want)) errors.push(`[${lang} C1] 交给主管评审的卡片里没有「${want}」：${text.slice(0, 300)}`);
      if (fake.callsOf("meta").some((c) => c.method === "POST")) errors.push(`[${lang} C1] 评审前就调了写动作`);
      await page.waitForTimeout(800);
      await allViewports(page, "C1-交给主管评审", { convo: true });
      const reviewId = (await ok(page, "GET", `/sessions/${sid}/reviews`)).reviews[0]?.id;
      if (!reviewId) throw new Error("没有评审单");
      await bossPage.goto(base + `/#/reviews/${reviewId}`);
      await bossPage.reload();
      await bossPage.locator("[data-review-page]").waitFor({ timeout: 15000 });
      await allViewports(bossPage, "C2-王主管的评审单", { visible: 'button[type="submit"]', scope: "[data-review-page]" });
      await bossPage.locator('[data-review-item="overall"]').getByText(T("verdict::通过"), { exact: true }).click();
      await bossPage.locator('button[type="submit"]').click();
      await bossPage.locator("[data-review-outcome]").waitFor({ timeout: 20000 });
      await allViewports(bossPage, "C3-评审单-已通过已执行", { scope: "[data-review-page]" });
      for (let i = 0; i < 40 && metaCampaign(P.budget).daily_budget !== "150000"; i++) await page.waitForTimeout(250);
      if (metaCampaign(P.budget).daily_budget !== "150000") errors.push(`[${lang} C1] 假 Meta 的日预算没改成 1500：${metaCampaign(P.budget).daily_budget}`);
      await openSession(page, sid);
      await page.locator('[data-review-outcome="done"]').last().waitFor({ timeout: 20000 });
      await page.locator('[data-review-outcome="done"]').last().scrollIntoViewIfNeeded();
      if (lang === "en") {
        const han = await hanOutsideUser(page, '[data-card="ontology_action"], [data-review-result]');
        if (han.length) errors.push(`[en C1] 卡片或结论里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "C4-会话-评审结论已执行", { convo: true });
      const audit = await ok(page, "GET", "/audit?action=ontology.action&limit=20");
      if (!(audit.entries ?? []).some((e) => e.target === campaignOid(P.budget) && String(e.detail?.via).startsWith("review:"))) errors.push(`[${lang} C1] 审计里没有评审通过后的执行`);
    });

    // ------------------------------------------------------------ D. 越用越懂
    if (PARTS.has("D")) await step("D1 两个人三次问到对不上的叫法、三次问到没有的指标", async () => {
      for (const [pg, n] of [[page, 2], [bossPage, 1]]) {
        for (let i = 0; i < n; i++) {
          const sid = await newSession(pg);
          const r1 = await say(pg, sid, `[叫法:${lang}] ${P.term} 的花费是多少`);
          if (r1.status !== "completed") errors.push(`[${lang} D1] 问叫法的运行没完成：${r1.status}`);
          const r2 = await say(pg, sid, `[缺指标:${lang}] ${P.metricTerm} 是多少`);
          if (r2.status !== "completed") errors.push(`[${lang} D1] 问指标的运行没完成：${r2.status}`);
          if (pg === page && i === 0) {
            await openSession(page, sid);
            await page.waitForTimeout(800);
            await allViewports(page, "D1-会话-没找到并记下", { convo: true });
          }
        }
      }
      const said = bodies.filter((b) => (b.messages ?? []).some((m) => m.role === "tool" && textOf(m).includes(P.term)));
      if (!said.length) errors.push(`[${lang} D1] 模型没拿到「${P.term}」的解析结果`);
    });

    if (PARTS.has("D")) await step("D2 检查变化：自动加了别名（可撤销）、缺的指标进待处理", async () => {
      await page.goto(base + "/#/ontology/core");
      await page.reload();
      await page.locator("[data-ontology-drift]").waitFor({ timeout: 15000 });
      await page.locator("[data-ontology-drift-check]").click();
      await page.locator("[data-ontology-drift-check]:not([disabled])").waitFor({ timeout: 90000 });
      await page.waitForTimeout(6000); // 提示自己收掉，截图不被挡
      const applied = page.locator('[data-ontology-drift-group="applied"]');
      await applied.waitFor({ timeout: 10000 });
      const at = await applied.innerText();
      if (!at.includes(P.term) || !at.includes("双 11")) errors.push(`[${lang} D2] 「自动应用了」里没有别名这一行：${at.slice(0, 300)}`);
      if (!(await applied.locator("[data-ontology-alias-undo]").count())) errors.push(`[${lang} D2] 自动加的别名没有「撤销」`);
      const pending = await page.locator('[data-ontology-drift-group="pending"]').innerText().catch(() => "");
      if (!pending.includes(P.metricTerm)) errors.push(`[${lang} D2] 「待处理」里没有缺的指标「${P.metricTerm}」：${pending.slice(0, 300)}`);
      if (!/3/.test(pending)) errors.push(`[${lang} D2] 缺指标那一条没写依据（3 次）：${pending.slice(0, 300)}`);
      if (lang === "en") {
        const han = await hanOutsideUser(page, "[data-ontology-drift]");
        if (han.length) errors.push(`[en D2] 检查变化里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "D2-检查变化-别名与待处理", { scope: "[data-ontology-drift]", before: async () => page.locator("[data-ontology-drift]").scrollIntoViewIfNeeded() });
      const changes = page.locator("[data-ontology-changes-pending]");
      if (await changes.count()) {
        const ct = await changes.innerText();
        notes.push(`[${lang}] 概览「待处理」：${ct.replace(/\s+/g, " ").slice(0, 160)}`);
        await allViewports(page, "D3-概览-待处理", { scope: "[data-ontology-changes-pending]", before: async () => changes.scrollIntoViewIfNeeded() });
      } else errors.push(`[${lang} D2] 概览「待处理」里没有检查变化的发现`);
    });

    if (PARTS.has("D")) await step("D4 对象抽屉「同义词」→ 再问直接找到 → 删掉别名", async () => {
      await page.goto(base + `/#/ontology/core?tab=objects&type=marketing_initiative&oid=${objs.d11}`);
      await page.reload();
      const row = page.locator("[data-ontology-object-aliases]");
      await row.waitFor({ timeout: 15000 });
      if (!(await row.innerText()).includes(P.term)) errors.push(`[${lang} D4] 「同义词」里没有「${P.term}」`);
      await allViewports(page, "D4-对象抽屉-同义词", { visible: "[data-ontology-alias-remove]", scope: "[data-ontology-object-drawer]" });
      const sid = await newSession(page);
      const before = bodies.length;
      await say(page, sid, `[叫法:${lang}] ${P.term} 的花费是多少`);
      const resolved = bodies
        .slice(before)
        .flatMap((b) => b.messages ?? [])
        .filter((m) => m.role === "tool")
        .map((m) => jsonOf(textOf(m)))
        .find((r) => r?.coverage);
      if (resolved?.coverage !== "full" || resolved.candidates?.[0]?.matchedBy !== "alias") errors.push(`[${lang} D4] 有了别名再问没直接找到：${JSON.stringify(resolved).slice(0, 200)}`);
      await page.goto(base + `/#/ontology/core?tab=objects&type=marketing_initiative&oid=${objs.d11}`);
      await page.reload();
      await page.locator("[data-ontology-alias-remove]").first().waitFor({ timeout: 15000 });
      await page.locator("[data-ontology-alias-remove]").first().click();
      await page.locator("[data-ontology-object-aliases]").waitFor({ state: "detached", timeout: 10000 }).catch(() => errors.push(`[${lang} D4] 删掉别名后「同义词」还在`));
      await allViewports(page, "D5-对象抽屉-别名已删");
      const left = await ok(page, "GET", `/ontology/aliases?object=${objs.d11}`);
      if ((left.aliases ?? left ?? []).length) errors.push(`[${lang} D4] 删掉后接口里还有别名`);
    });
  }
} finally {
  await browser?.close();
  const exited = server.exitCode !== null ? Promise.resolve() : new Promise((r) => server.once("exit", r));
  server.kill();
  const late = await Promise.race([exited.then(() => false), new Promise((r) => setTimeout(() => r(true), 30_000))]);
  if (late) {
    errors.push("服务收到 SIGTERM 后 30 秒还没退出");
    server.kill("SIGKILL");
  }
  model.close();
  await fake.close();
}
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, errors, notes }, null, 2));
for (const n of notes) console.log(n);
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n` + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
