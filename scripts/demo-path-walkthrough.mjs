// 演示主线端到端走查（fix/demo-path）：生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）
// + 脚本模型（tests/helpers/scripted-model.ts，照真实 deepseek 在演示里的调用顺序与犯过的错）
// + 假 Meta（tests/helpers/fake-ad-platforms.ts：标识不标准的集成 meta-ads-walkthrough8、/me/adaccounts 返回空列表、账户币种 USD）。
// 新工作空间按浏览器时区建（scripts/demo-path-walk-setup.ts），走一遍演示主线：
//   ①「+ → 新建本体」发「我要每天盯 Meta 投放，钱花得值不值、哪些活动该停」→ 进搭建：提示里没有「第一步调 create_automation」，
//      模型照旧误调 create_automation 时被退回；
//   ② 套数据包绑到复制来的集成（不退回标准标识 meta-ads）→ 保存进公共本体 → 建场景；
//   ③ 账户列表为空 → 提问卡请用户填账户编号 → 写进场景时落到公共本体的设置；
//   ④ 取样核对：回答把 USD 写成 ¥ 时运行保护提醒重写；
//   ⑤ 发布：场景是空的、公共本体 v0 → 一张确认卡一起发布（1280 / 420 截图，量几何）→ 公共本体与场景都已发布；
//   ⑥ 新会话问「今天花了多少」：有数、币种 USD；
//   ⑦ 条件规则确认卡能试跑（按钮可点）→ 允许 → 规则建好；
//   ⑧ 时间类自动化「每周一 10 点…」按创建者时区（Asia/Shanghai）排下一次。
// 用法：先 npm run build，再 node --import tsx scripts/demo-path-walkthrough.mjs
// 环境变量：KUMI_SERVER_JS（默认 dist/server.js）、KUMI_CLIENT_DIR、CHROME_PATH、WALK_OUT（默认 /tmp/kumi-demopath-walk）、DEMO_TZ（默认 Asia/Shanghai）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const CLIENT_DIR = process.env.KUMI_CLIENT_DIR ? resolve(process.env.KUMI_CLIENT_DIR) : "";
const TZ = process.env.DEMO_TZ || "Asia/Shanghai";
const out = process.env.WALK_OUT || "/tmp/kumi-demopath-walk";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
const notes = [];
const log = (s) => process.stderr.write(`[demo-path] ${s}\n`);
const check = (ok, what) => {
  (ok ? notes : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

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
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`${what}失败：` + (r.stderr || r.stdout).slice(-3000));
  return JSON.parse(last);
};
// 工具结果的 JSON：前面可能有「[step:…]」，后面可能跟着回复语言的提醒
const jsonOf = (s) => {
  const t = String(s ?? "");
  const k = t.indexOf("{");
  for (let e = t.lastIndexOf("}"); k >= 0 && e > k; e = t.lastIndexOf("}", e - 1)) {
    try {
      return JSON.parse(t.slice(k, e + 1));
    } catch {
      /* 往前找下一个 } */
    }
  }
  return null;
};
const ymd = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));

// ---------------------------------------------------------------- 假 Meta：账户列表为空、USD、近 10 天 3 个活动
const fake = await startFakePlatforms();
fake.meta.accounts = [];
const CAMPAIGNS = [
  { id: "238500000901", name: "秋季拉新", roas: 2.4, spend: 320 },
  { id: "238500000902", name: "品牌词", roas: 3.1, spend: 180 },
  { id: "238500000903", name: "清仓甩卖", roas: 0.6, spend: 260 },
];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ id: c.id, name: c.name, status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: String(c.spend * 100) })));
fake.meta.insights.splice(0, Infinity);
for (let d = 10; d >= 0; d--) {
  const day = ymd(Date.now() - d * 86_400_000);
  for (const c of CAMPAIGNS) {
    const spend = d === 0 ? c.spend / 2 : c.spend;
    fake.meta.insights.push({ campaign_id: c.id, campaign_name: c.name, date_start: day, date_stop: day, spend: spend.toFixed(2), account_currency: "USD", impressions: "1000", clicks: "40", actions: [{ action_type: "omni_purchase", value: "3" }], action_values: [{ action_type: "omni_purchase", value: (spend * c.roas).toFixed(2) }] });
  }
}
const todaySpend = CAMPAIGNS.reduce((a, c) => a + c.spend / 2, 0);

// ---------------------------------------------------------------- 准备：所有者、按浏览器时区新建的空工作空间、模型连接、复制来的 Meta 集成
const model = await startScriptedModel();
const EMAIL = "linxia@kumi-demopath.test";
const PASSWORD = "demopath-pass-1";
const dataDir = mkdtempSync(join(tmpdir(), "kumi-demopath-"));
const baseEnv = walkthroughEnv({ DATA_DIR: dataDir, KUMI_SKIP_DOTENV: "1", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", COOKIE_SECURE: "false" });
const prep = lastJson(await runChild(["--import", "tsx", "scripts/demo-path-walk-setup.ts"], { ...baseEnv, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, DEMO_TZ: TZ, DEMO_META: JSON.stringify(fake.integrations().meta) }), "准备");
check(prep.timezone === TZ, `新工作空间按浏览器时区建：${prep.timezone}`);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const proc = spawn(process.execPath, [SERVER_JS, "--production"], {
  env: walkthroughEnv({ ...baseEnv, HOST: "127.0.0.1", PORT: String(port), KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ...(CLIENT_DIR ? { KUMI_CLIENT_DIR: CLIENT_DIR } : {}) }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
proc.stdout.on("data", (d) => (logs = (logs + d).slice(-60000)));
proc.stderr.on("data", (d) => (logs = (logs + d).slice(-60000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": prep.workspaceId, "x-time-zone": TZ }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 800)}`);
  return text ? JSON.parse(text) : null;
};
const waitRun = async (runId, until = (r) => !["running", "awaiting_approval"].includes(r.status), ms = 120_000) => {
  const t0 = Date.now();
  for (;;) {
    const r = await api("GET", `/runs/${runId}`);
    if (until(r)) return r;
    if (Date.now() - t0 > ms) throw new Error(`等运行超时：${runId} ${r.status} ${JSON.stringify((r.actions ?? []).map((a) => [a.kind, a.name, a.status]))}`);
    await sleep(250);
  }
};
const pendingOf = (r) => (r.actions ?? []).filter((a) => ["pending", "awaiting_approval", "awaiting_input"].includes(a.status));
const waiting = (r) => r.status === "awaiting_approval" && pendingOf(r).length > 0;

// ---------------------------------------------------------------- 脚本模型（照 deepseek 在演示里的顺序）
const seen = { hints: [], results: {}, nudges: [] };
const all = (i) => i.messages.map((m) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b) => b?.text ?? "").join("") : "")).join("\n");
const resultOf = (i, id) => i.toolResults.find((r) => r.id === id)?.content ?? null;
let packChanges = null;
let scenarioId = null;
model.setScript("kumi-demo", (i) => {
  if (!/Kumi/.test(i.system.slice(0, 4000)) || /标题|title/i.test(i.system.slice(0, 200))) return { text: "Meta 投放日常监控" };
  const convo = all(i);
  const done = new Set(i.messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id));
  const res = (id) => {
    const m = i.messages.find((x) => x.role === "tool" && x.tool_call_id === id);
    const c = m ? (typeof m.content === "string" ? m.content : m.content.map((b) => b?.text ?? "").join("")) : null;
    if (c !== null) seen.results[id] = c;
    return c;
  };
  // 运行保护的币种提醒：按数据币种重写
  if (/这次取到的数据币种是 USD/.test(i.lastUser)) {
    seen.nudges.push(i.lastUser.slice(0, 120));
    return { text: "样本核对没问题：昨天 3 个活动一共花了 $760.00（USD，Meta 平台口径），和 Meta 后台一致。" };
  }
  // ① 搭建会话
  if (/我要每天盯 Meta 投放/.test(convo)) {
    if (!done.has("d1")) {
      seen.hints.push(convo.match(/<ontology_hint>[\s\S]*?<\/ontology_hint>/)?.[0] ?? "");
      // deepseek 在演示里先起草了自动化：服务端要退回
      return { text: "我先帮你把每天的检查设起来。", calls: [{ id: "d1", name: "create_automation", args: { title: "每天盯 Meta 投放", instruction: "每天看 Meta 花费和 ROAS，列出该停的活动", schedule: { freq: "daily", time: "09:00" } } }] };
    }
    if (!done.has("d2")) return { text: "好的，先把要盯的东西搭成本体。", calls: [{ id: "d2", name: "list_sources", args: {} }] };
    if (!done.has("d3")) {
      res("d1");
      res("d2");
      // 照 deepseek 的写法：integration 传的是复制来的集成的标识
      return { calls: [{ id: "d3", name: "apply_platform_pack", args: { platform: "meta", integration: "meta-ads-walkthrough8" } }] };
    }
    if (!done.has("d4")) {
      const r = jsonOf(res("d3"));
      packChanges = r?.changes ?? [];
      return { text: "把 Meta 的数据包放进公共本体。", calls: [{ id: "d4", name: "save_ontology", args: { changes: packChanges, summary: "Meta 广告账户、活动、每日花费与常用指标" } }] };
    }
    if (!done.has("d5")) {
      res("d4");
      return { calls: [{ id: "d5", name: "create_scenario", args: { name: "Meta 投放日常监控", slug: "meta_watch", description: "每天看 Meta 花费值不值、哪些活动该停" } }] };
    }
    if (!done.has("d6")) {
      scenarioId = jsonOf(res("d5"))?.id ?? jsonOf(res("d5"))?.ontology?.id ?? null;
      return { text: "先看看这个 Meta 账号能看到哪些广告账户。", calls: [{ id: "d6", name: "sample_source", args: { integration: "meta-ads-walkthrough8", action: "list_ad_accounts" } }] };
    }
    if (!done.has("d7")) {
      res("d6");
      return { calls: [{ id: "d7", name: "ask_user", args: { title: "填一下 Meta 广告账户", form: { type: "object", properties: { meta_account_id: { type: "string", title: "Meta 广告账户编号", description: "act_ 开头，在 Meta 商务管理平台的广告账户设置里能看到" } }, required: ["meta_account_id"] } } }] };
    }
    if (!done.has("d8")) {
      const ans = jsonOf(res("d7"));
      const acct = ans?.values?.meta_account_id ?? ans?.answers?.meta_account_id ?? FAKE_IDS.metaAccount;
      // deepseek 把账户写进了场景的设置（target 写场景）：服务端要落到公共本体
      return { calls: [{ id: "d8", name: "save_ontology", args: { ...(scenarioId ? { target: scenarioId } : {}), changes: [{ op: "add", kind: "setting", name: "values.meta_account_id", value: acct }], summary: "Meta 广告账户" } }] };
    }
    if (!done.has("d9")) {
      res("d8");
      const y = ymd(Date.now() - 86_400_000);
      return { text: "取一批昨天的花费样本给你核对。", calls: [{ id: "d9", name: "sample_source", args: { integration: "meta-ads-walkthrough8", action: "get_insights", input: { ad_account_id: FAKE_IDS.metaAccount, level: "campaign", time_increment: "1", fields: "campaign_id,campaign_name,spend,account_currency", time_range: JSON.stringify({ since: y, until: y }) } } }] };
    }
    if (/没问题，发布吧/.test(i.lastUser)) {
      if (!done.has("p1")) return { calls: [{ id: "p1", name: "publish_ontology", args: {} }] };
      res("p1");
      return { text: "公共本体和场景「Meta 投放日常监控」都发布好了，现在就可以问。" };
    }
    res("d9");
    // deepseek 照界面语言写成了 ¥：运行保护要提醒
    return { text: "样本核对没问题：昨天 3 个活动一共花了 ¥760.00，和 Meta 后台一致。" };
  }
  // ⑥ 问数
  if (/今天花了多少/.test(i.lastUser) || /今天花了多少/.test(convo)) {
    if (!done.has("q1")) return { calls: [{ id: "q1", name: "compute_metric", args: { metric: "spend", period: "today" } }] };
    const r = jsonOf(res("q1"));
    const v = r?.total?.value;
    return { text: `今天 Meta 一共花了 $${Number(v ?? 0).toFixed(2)}（USD，Meta 平台口径，实时查询）。` };
  }
  // ⑦ 条件规则
  if (/ROAS 连续 2 天低于 1/.test(convo)) {
    if (!done.has("r1")) return { calls: [{ id: "r1", name: "create_rule", args: { title: "ROAS 连续 2 天低于 1", when: { type: "campaign", where: "daysInRow('platform_roas', '<', 1) >= 2" }, then: [{ notify: ["creator"] }], check: "daily@09:00" } }] };
    res("r1");
    return { text: "规则建好了：每天 9 点检查，活动 ROAS 连续 2 天低于 1 就提醒你。" };
  }
  // ⑧ 时间类自动化
  if (/每周一 10 点/.test(convo)) {
    if (!done.has("a1")) return { calls: [{ id: "a1", name: "create_automation", args: { title: "每周投放复盘", instruction: "复盘上周 Meta 投放：花费、ROAS、表现最差的 3 个活动，给出建议", schedule: { freq: "weekly", days: [1], time: "10:00" } } }] };
    res("a1");
    return { text: "建好了：每周一 10:00 把上周投放复盘发给你。" };
  }
  return { text: "好的。" };
});

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const shotSession = async (sid, name, selector) => {
  const geo = [];
  for (const width of [1280, 420]) {
    const ctx = await browser.newContext({ viewport: { width, height: 860 }, locale: "zh-CN", timezoneId: TZ });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), prep.workspaceId);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${width}] 页面错误 ${e}`));
    await page.goto(`${base}/#/c/${sid}`);
    const el = page.locator(selector).first();
    await el.waitFor({ timeout: 20000 }).catch(() => errors.push(`[${width}] ${name}：找不到 ${selector}`));
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(out, `${name}-${width}.png`) });
    const g = await page.evaluate((sel) => {
      const e = document.querySelector(sel);
      const r = e?.getBoundingClientRect();
      const doc = document.scrollingElement;
      return { overflowX: doc.scrollWidth > doc.clientWidth + 1, box: r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) } : null, vw: window.innerWidth, clipped: e ? e.scrollWidth > e.clientWidth + 1 : null, text: e?.textContent?.slice(0, 200) ?? "" };
    }, selector);
    geo.push({ width, ...g });
    if (g.overflowX) errors.push(`[${width}] ${name}：页面横向溢出`);
    if (g.box && (g.box.left < 0 || g.box.right > g.vw)) errors.push(`[${width}] ${name}：超出视口 ${JSON.stringify(g.box)}`);
    await ctx.close();
  }
  notes.push(`${name} 几何：${JSON.stringify(geo)}`);
  return geo;
};

const result = { prep };
try {
  // ① 「+ → 新建本体」：会话带 build 进搭建，再发第一句
  const s = await api("POST", "/sessions", { build: { kind: "ontology" } });
  const sid = s.id;
  result.buildSession = sid;
  let r = await api("POST", `/sessions/${sid}/runs`, { input: "我要每天盯 Meta 投放，钱花得值不值、哪些活动该停" });
  let run = await waitRun(r.runId, (x) => waiting(x) || !["running", "awaiting_approval"].includes(x.status));
  const hint = seen.hints[0] ?? "";
  check(!/第一步就调用 create_automation/.test(hint), "① 搭建模式里提示不再要求第一步调 create_automation");
  check(/已经在搭建/.test(hint), "① 提示写明用户已经在搭建里（自动化只作结尾建议）");
  check(/搭建/.test(seen.results.d1 ?? "") && !/已建好/.test(seen.results.d1 ?? ""), `① 误调 create_automation 被退回：${String(seen.results.d1 ?? "").slice(0, 80)}`);
  // 一路确认：保存公共本体、新建场景、提问卡填账户编号、保存设置
  for (let k = 0; k < 12 && waiting(run); k++) {
    for (const a of pendingOf(run)) {
      if (a.kind === "question") await api("POST", `/actions/${a.id}/answer`, { values: { meta_account_id: FAKE_IDS.metaAccount } });
      else await api("POST", `/actions/${a.id}/decision`, { approved: true });
    }
    run = await waitRun(r.runId, (x) => waiting(x) || !["running", "awaiting_approval"].includes(x.status));
  }
  check(run.status === "completed", `① 搭建运行结束：${run.status} ${run.error ?? ""}`);
  const pack = jsonOf(seen.results.d3 ?? "");
  check(pack?.integration?.slug === "meta-ads-walkthrough8", `② 数据包绑到复制来的集成：${JSON.stringify(pack?.integration ?? null)}`);
  const core1 = await api("GET", "/ontology/core");
  const slugs = [...new Set((core1.data?.draft?.types ?? []).flatMap((t) => (t.sources ?? []).map((x) => x.integration)))];
  check(slugs.length > 0 && slugs.every((x) => x === "meta-ads-walkthrough8"), `② 公共本体草稿的来源都绑 meta-ads-walkthrough8：${slugs.join(",")}`);
  check(/这次列出的账户是空的/.test(seen.results.d6 ?? ""), "③ 账户列表为空时取样结果给出「请用户填账户编号」");
  check(core1.data?.settings?.values?.meta_account_id === FAKE_IDS.metaAccount, `③ 账户编号经提问卡填入，写进公共本体的设置：${core1.data?.settings?.values?.meta_account_id}`);
  const sample = jsonOf(seen.results.d9 ?? "");
  check(sample?.currency === "USD", `④ 取样结果带币种：${sample?.currency}`);
  check(seen.nudges.length === 1, `④ 回答把 USD 写成 ¥ 时运行保护提醒重写（${seen.nudges.length} 次）`);
  const sess1 = await api("GET", `/sessions/${sid}`);
  const answer1 = (sess1.messages ?? []).filter((m) => m.role === "assistant").map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
  check(/\$760\.00/.test(answer1), "④ 重写后的回答按 USD 写");

  // ⑤ 发布：一张确认卡一起发布公共本体与场景
  r = await api("POST", `/sessions/${sid}/runs`, { input: "没问题，发布吧" });
  run = await waitRun(r.runId, (x) => waiting(x) || !["running", "awaiting_approval"].includes(x.status));
  const pub = pendingOf(run)[0];
  check(!!pub, `⑤ 出了发布确认卡：${run.status} ${run.error ?? ""} ${String(seen.results.p1 ?? "").slice(0, 200)}`);
  if (pub) {
    const preview = pub.preview ?? pub.details?.preview ?? null;
    notes.push(`发布确认卡：${JSON.stringify(preview?.data ?? preview ?? pub).slice(0, 400)}`);
    await shotSession(sid, "05-一起发布确认卡", "[data-ontology-publish-with-core]");
    await api("POST", `/actions/${pub.id}/decision`, { approved: true });
    run = await waitRun(r.runId);
  }
  const ov = await api("GET", "/ontology");
  const scn = (ov.scenarios ?? [])[0];
  check(ov.core?.v >= 1 && !ov.core?.dirty, `⑤ 公共本体已发布：v${ov.core?.v} 类型 ${ov.core?.types}`);
  check(scn?.v >= 1 && scn?.uses > 0, `⑤ 场景已发布且引用了公共类型：v${scn?.v} 引用 ${scn?.uses}`);

  // ⑥ 新会话问数
  const s2 = await api("POST", "/sessions", {});
  r = await api("POST", `/sessions/${s2.id}/runs`, { input: "今天花了多少" });
  run = await waitRun(r.runId);
  const q1 = jsonOf(seen.results.q1 ?? "");
  check(typeof q1?.total?.value === "number" && Math.abs(q1.total.value - todaySpend) < 0.01, `⑥ 问数有数：${q1?.total?.value}（应为 ${todaySpend}）`);
  check(q1?.currency === "USD", `⑥ 指标结果币种 USD：${q1?.currency}`);

  // ⑦ 条件规则：确认卡能试跑、能允许
  const s3 = await api("POST", "/sessions", {});
  r = await api("POST", `/sessions/${s3.id}/runs`, { input: "每天 9 点盯 Meta，ROAS 连续 2 天低于 1 就提醒我" });
  run = await waitRun(r.runId, (x) => waiting(x) || !["running", "awaiting_approval"].includes(x.status));
  const rule = pendingOf(run)[0];
  check(!!rule, `⑦ 出了条件规则确认卡：${run.status} ${String(seen.results.r1 ?? "").slice(0, 200)}`);
  if (rule) {
    await shotSession(s3.id, "07-条件规则确认卡", `[data-approval="${rule.id}"]`);
    const btn = await (async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN", timezoneId: TZ });
      await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
      await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), prep.workspaceId);
      const page = await ctx.newPage();
      await page.goto(`${base}/#/c/${s3.id}`);
      const b = page.locator(`[data-approval="${rule.id}"] [data-approval-allow]`);
      await b.waitFor({ timeout: 20000 });
      await page.waitForTimeout(3000);
      const disabled = await b.isDisabled();
      const text = (await page.locator(`[data-approval="${rule.id}"]`).innerText()).replace(/\s+/g, " ").slice(0, 400);
      await ctx.close();
      return { disabled, text };
    })();
    notes.push(`条件规则确认卡：${btn.text}`);
    check(!btn.disabled, "⑦ 条件规则确认卡的按钮可点（试跑没失败）");
    check(!/没填|试跑失败|算不出/.test(btn.text), "⑦ 确认卡里没有缺设置 / 试跑失败");
    await api("POST", `/actions/${rule.id}/decision`, { approved: true });
    run = await waitRun(r.runId);
  }
  const list = await api("GET", "/automations");
  const items = list.items ?? list;
  check(Array.isArray(items) && items.some((x) => x.kind === "rule" || x.type === "rule" || /ROAS/.test(x.title ?? x.name ?? "")), `⑦ 规则建好了：${JSON.stringify(items).slice(0, 300)}`);

  // ⑧ 时间类自动化按创建者时区
  const s4 = await api("POST", "/sessions", {});
  r = await api("POST", `/sessions/${s4.id}/runs`, { input: "每周一 10 点把上周投放复盘发给我" });
  run = await waitRun(r.runId, (x) => waiting(x) || !["running", "awaiting_approval"].includes(x.status));
  const auto = pendingOf(run)[0];
  check(!!auto, `⑧ 出了自动化确认卡：${run.status}`);
  if (auto) {
    await api("POST", `/actions/${auto.id}/decision`, { approved: true });
    run = await waitRun(r.runId);
  }
  const created = jsonOf(seen.results.a1 ?? "");
  const list2 = await api("GET", "/automations");
  const weekly = (list2.items ?? list2).find((x) => /每周投放复盘/.test(x.title ?? x.name ?? ""));
  notes.push(`自动化：${JSON.stringify(weekly ?? created).slice(0, 300)}`);
  const next = created?.nextRunAt ? new Date(created.nextRunAt) : null;
  const local = next ? new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(next) : "";
  check(/Mon,? 10:00/.test(local), `⑧ 下一次运行是 ${TZ} 的周一 10:00：${local}（${created?.nextRunAt}）`);
  check(!weekly || !weekly.timezone || weekly.timezone === TZ, `⑧ 自动化时区：${weekly?.timezone}`);
} catch (e) {
  errors.push("走查中断：" + (e?.stack || e));
} finally {
  writeFileSync(join(out, "result.json"), JSON.stringify({ result, notes, errors, seen }, null, 2));
  await browser.close().catch(() => {});
  proc.kill();
  await model.close?.();
  await fake.close?.();
}
for (const n of notes) console.log("NOTE " + n);
for (const e of errors) console.log("FAIL " + e);
if (errors.length) console.log("服务日志末尾：\n" + logs.slice(-3000));
console.log(errors.length ? `走查有 ${errors.length} 处问题` : "走查通过");
process.exit(errors.length ? 1 : 0);
