// T 可信与可控走查（设计 docs/superpowers/specs/2026-10-25-t-design.md）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Shopify / Meta + 脚本化假模型；公共本体按「默认口径」发布。
//   S1 「最近 7 天每天的 ROAS 怎么样？」：来源行标「默认口径」；「怎么算的」最上面一行「认证」+「确认为团队口径」，底下「答对了，存为基准问题」；
//   S2 「不对，ROAS 要按我们自己的订单金额 ÷ 花费来算」：要新口径 → 回答下面「要把这个口径加进团队本体吗？」（交给 Kumi 加进本体 / 不用）；
//      「不对，说上周要从周日开始算」：不是指标、记忆能生效 →「下次也按这个算？」（存成我的记忆 主 / 存成团队口径 / 不用）；
//   S3 「花费超过 2000 的广告活动提醒我」：自动规则确认卡三个选择（拒绝 / 不，改成… / 允许执行）；键盘打开「不，改成…」、Esc 收起焦点回来；
//       写「改成超过 3000 才提醒」⌘↵ → 步骤行「你要求修改」，Kumi 重新准备一张新卡；
//   S4 交互：确认默认口径 → 来源行变「已认证」、认证一行写「你」；存为基准问题 → 已存 · 撤回；存成我的记忆 → 已存 · 撤回；存成团队口径 → 替用户说一句；
//   中英日、1440 / 390、浅色；减少动态效果；每张截图量几何（不横向滚动、不出正文列、按钮命中区 ≥ 32、文字不被裁）。
// 用法：npm run build && node --import tsx scripts/trust-control-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、T_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/t）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv, stripReminder } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.T_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/t");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 假平台：Meta 最近 40 天、5 个活动 ----------------------------------------------------------------
const fake = await startFakePlatforms();
const ymd = (d) => d.toISOString().slice(0, 10);
const CAMPAIGNS = ["秋冬新品种草", "品牌词搜索", "直播引流", "老客召回", "相似人群拓展"];
fake.meta.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((name, i) => ({ id: `2385000000${i + 1}`, name, status: "ACTIVE" })));
fake.meta.insights.splice(0, Infinity);
for (let back = 40; back >= 0; back--) {
  const date = ymd(new Date(Date.now() + 8 * 3600_000 - back * 86_400_000));
  CAMPAIGNS.forEach((name, i) => {
    const spend = 300 + ((back * 37 + i * 131) % 200);
    const roas = 1.8 + ((back * 13 + i * 7) % 11) / 10;
    fake.meta.insights.push({ campaign_id: `2385000000${i + 1}`, campaign_name: name, date_start: date, spend: String(spend), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: String(Math.round(spend * roas * 100) / 100) }] });
  });
}

// ---- 脚本化模型 -------------------------------------------------------------------------------------
const model = await startScriptedModel();
const jsonOf = (s) => JSON.parse(String(s).slice(String(s).indexOf("{")));
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
const RULE = (n) => ({ title: `花费偏高的广告活动（> ${n}）`, titleFromUser: false, when: { type: "campaign", where: `metric('spend') > ${n}` }, then: [{ notify: ["creator"] }] });
model.setScript("trust-control", (i) => {
  if (!i.tools.includes("compute_metric")) return { text: "投放可信" };
  const q = stripReminder(i.lastUser);
  const n = i.toolResults.length;
  if (/^把刚才的纠正存成团队口径|^把这个口径加进团队本体/.test(q)) return { text: "好的。我先把「ROAS 按订单金额 ÷ 广告花费算」整理成本体变更，你在变更卡上确认后，会先用基准问题回归，再请你确认发布，发布后全队都按这个算。" };
  if (/不对，说上周/.test(q)) {
    if (n === 0) return call("c_gap2", "report_ontology_gap", { kind: "correction", term: "上周", expected: "从周日开始算的自然周" });
    return { text: "明白了：你说的「上周」是从周日开始的自然周。" };
  }
  if (/不对，ROAS/.test(q)) {
    if (n === 0) return call("c_gap", "report_ontology_gap", { kind: "correction", term: "ROAS", expected: "按 Shopify 订单金额 ÷ 广告花费算" });
    return { text: "明白了：你们说的 ROAS 是 Shopify 订单金额 ÷ 广告花费，不是平台自报的转化价值。本体里现在只有平台口径的 ROAS，要按你说的算，需要先把这个口径加进本体。" };
  }
  if (/花费超过/.test(q)) {
    const last = n ? String(i.toolResults[n - 1].content) : "";
    if (n === 0) return call("c_rule", "create_rule", RULE(2000));
    if (/并要求改成：「([^」]*)」/.test(last)) {
      const said = /并要求改成：「([^」]*)」/.exec(last)[1];
      const m = /(\d{3,})/.exec(said);
      return call("c_rule2", "create_rule", RULE(m ? Number(m[1]) : 3000));
    }
    return { text: "规则已建好：每天 9:00 检查，花费超过阈值的广告活动会提醒你。" };
  }
  if (n === 0) return call("c_roas", "compute_metric", { metric: "platform_roas", period: "last_7_days", groupBy: ["date"], grain: "day" });
  if (n === 1)
    return call("c_card", "show_card", {
      type: "chart",
      title: "ROAS（平台口径）· 最近 7 天",
      data: { kind: "bar", x: { key: "date", label: "日期", type: "time" }, series: [{ key: "roas", label: "ROAS（平台口径）" }], rows: { $ref: "c_roas#/rows", map: { date: "/group/date", roas: "/value" } } },
      sources: [{ stepId: "c_roas" }],
    });
  const r = jsonOf(i.toolResults[0].content);
  return { text: `最近 7 天整体 ROAS（平台口径）**${Number(r.total.value).toFixed(2)}**，每天在 2 上下。` };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-twalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "t-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", KUMI_MEMORY_CONSOLIDATION: "off" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/trust-control-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount } });
  let stdout = "";
  let stderr = "";
  c.stdout.on("data", (d) => (stdout += d));
  c.stderr.on("data", (d) => (stderr += d));
  c.on("close", (status) => resolve({ status, stdout, stderr }));
});
const last = (prep.stdout || "").trim().split("\n").at(-1) ?? "";
if (prep.status !== 0 || !last.startsWith("{")) throw new Error("准备失败：" + (prep.stderr || prep.stdout).slice(-3000));
const setup = JSON.parse(last);
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-80000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-80000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
const [cookieName, cookieValue] = login.headers.get("set-cookie").split(";")[0].split("=");
const api = async (method, path, body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${cookieName}=${cookieValue}`, "x-workspace-id": setup.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (r.status >= 400) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
};
const runStatus = async (runId) => (await api("GET", `/runs/${runId}`)).status;
const waitRun = async (runId, until = (s) => !["queued", "running", "awaiting_approval"].includes(s), ms = 90000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = await runStatus(runId);
    if (until(s)) return s;
    await sleep(250);
  }
  throw new Error("运行没到预期状态：" + runId);
};
const say = async (sid, input, until) => {
  const r = await api("POST", `/sessions/${sid}/runs`, { input });
  await waitRun(r.runId, until);
  await sleep(300);
  return r.runId;
};
const newSession = async () => (await api("POST", "/sessions", { agentId: setup.agentId })).id;

const errors = [];
const notes = [];
const shots = [];
let browser;
try {
  // 会话：A（ROAS + 纠正）、A2（同样的纠正，演示「存成团队口径」）、R（自动规则确认卡）
  const sidA = await newSession();
  await say(sidA, "最近 7 天每天的 ROAS 怎么样？");
  await say(sidA, "不对，ROAS 要按我们自己的订单金额 ÷ 花费来算");
  const sidA2 = await newSession();
  await say(sidA2, "不对，ROAS 要按我们自己的订单金额 ÷ 花费来算");
  const sidM = await newSession();
  await say(sidM, "不对，说上周要从周日开始算");
  const sidR = await newSession();
  const ruleRun = await say(sidR, "花费超过 2000 的广告活动提醒我", (s) => s === "awaiting_approval" || !["queued", "running"].includes(s));
  if ((await runStatus(ruleRun)) !== "awaiting_approval") throw new Error("规则确认卡没出来：" + (await runStatus(ruleRun)) + logs.slice(-1500));

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2, colorScheme: "light" });
  await ctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
  const page = await ctx.newPage();
  let where = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${where}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (401|404)/.test(m.text()) && errors.push(`[console ${where}] ${m.text().split("\n")[0]}`));
  await page.goto(base);
  await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
  const setLang = async (l) => {
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
    await api("PATCH", "/auth/locale", { locale: l });
    await page.reload();
  };
  const open = async (sid, w, h = 900) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/c/${sid}`);
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await sleep(600);
  };
  const shot = async (name, el) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    if (el) {
      // 元素比窗口高时先把窗口拉高（不然底部被输入框盖住、拼接出空白）
      const vp = page.viewportSize();
      const box = await el.boundingBox();
      if (box && box.height > vp.height - 260) await page.setViewportSize({ width: vp.width, height: Math.ceil(box.height + 400) });
      await el.scrollIntoViewIfNeeded();
      await sleep(200);
      await el.screenshot({ path: file });
      if (box && box.height > vp.height - 260) await page.setViewportSize(vp);
    }
    else await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  /** 几何：通用 + 这次的（标记、认证一行、纠正条、确认卡在正文列内，按钮命中区 ≥ 32，文字不被裁） */
  const geom = async (label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const out = [];
      const col = document.querySelector("[data-transcript]").getBoundingClientRect();
      const inCol = (el, what) => {
        const r = el.getBoundingClientRect();
        if (r.width && (r.left < col.left - 1 || r.right > col.right + 1)) out.push(`${what}出了正文列（${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(col.left)}–${Math.round(col.right)}）`);
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${what}横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
      };
      for (const el of document.querySelectorAll("[data-trust-mark]")) inCol(el, "认证标记");
      for (const el of document.querySelectorAll("[data-card-certification]")) inCol(el, "认证一行");
      for (const el of document.querySelectorAll("[data-card-verify]")) inCol(el, "存为基准问题");
      for (const el of document.querySelectorAll("[data-correction-offer]")) inCol(el, "纠正条");
      for (const el of document.querySelectorAll("[data-approval]")) inCol(el, "确认卡");
      for (const b of document.querySelectorAll("[data-correction-offer] button, [data-card-explain] button, [data-approval] button")) {
        const r = b.getBoundingClientRect();
        // 勾选框靠整行 label 点（命中区是那一行），不按按钮量
        if (!r.width || b.getAttribute("role") === "checkbox") continue;
        const before = getComputedStyle(b, "::before");
        const hw = Math.max(r.width, parseFloat(before.width) || 0);
        const hh = Math.max(r.height, parseFloat(before.height) || 0);
        if (hw < 31.5 || hh < 31.5) out.push(`「${b.textContent.trim().slice(0, 10)}」命中区 ${Math.round(hw)}×${Math.round(hh)}`);
        if (r.right > innerWidth + 1) out.push(`「${b.textContent.trim().slice(0, 10)}」出了窗口`);
        if (b.scrollWidth > b.clientWidth + 1) out.push(`「${b.textContent.trim().slice(0, 10)}」文字被裁`);
      }
      return out;
    });
    for (const x of [...bad, ...mine]) errors.push(`[${label}] ${x}`);
  };
  const step = async (name, fn) => {
    where = name;
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name.replace(/[ /]/g, "_")}.png`) }).catch(() => {});
    }
  };
  const card = () => page.locator("[data-card]").first();
  const expand = async () => {
    const t = card().locator("[data-card-explain-toggle]");
    if ((await t.getAttribute("aria-expanded")) !== "true") await t.click();
    await card().locator("[data-card-explain]").waitFor({ timeout: 10000 });
    await sleep(300);
  };

  // ---------------- 先把三种语言、两种宽度的「处理之前」都拍下来（处理后状态会变） ----------------
  const L = {
    zh: { mark: "默认口径", cert: "认证", confirm: "认证为团队口径", verify: "答对了，存为基准问题", offer: "下次也按这个算？", team: "存成团队口径", mem: "存成我的记忆", define: "要把这个口径加进团队本体吗？", add: "交给投放助手加进本体", revise: "不，改成…", deny: "拒绝", allow: /允许|确认|建/ },
    en: { mark: "Default definition", cert: "Certification", confirm: "Certify as team definition", verify: "Answer is right — save as a benchmark", offer: "Use this next time too?", team: "Save as team definition", mem: "Save to my memory", define: "Add this definition to the team ontology?", add: "Have 投放助手 add it", revise: "No, change it to…", deny: "Deny", allow: /./ },
    ja: { mark: "既定の定義", cert: "認定", confirm: "チームの定義として認定", verify: "この回答は正しい：ベンチマーク質問に追加", offer: "次回もこの計算にしますか？", team: "チームの定義にする", mem: "自分のメモリに保存", define: "この定義をチームのオントロジーに追加しますか？", add: "投放助手に追加してもらう", revise: "いいえ、こう変えて…", deny: "拒否", allow: /./ },
  };
  for (const lang of ["zh", "en", "ja"]) {
    await setLang(lang);
    const w = L[lang];
    for (const width of [1440, 390]) {
      await step(`S1 默认口径 ${lang} ${width}`, async () => {
        await open(sidA, width);
        const mark = card().locator("[data-trust-mark]");
        if ((await mark.getAttribute("data-trust-mark")) !== "default") throw new Error("来源行没标默认口径");
        if (!(await mark.innerText()).includes(w.mark)) throw new Error("标记文字不对：" + (await mark.innerText()));
        const src = await card().locator("[data-card-sources]").innerText();
        if ((src.match(new RegExp(w.mark, "g")) ?? []).length !== 1) throw new Error("「默认口径」在来源行里出现不止一次：" + src);
        await expand();
        const dts = await card().locator("[data-card-explain] dt").allInnerTexts();
        if (dts[0] !== w.cert) throw new Error("「怎么算的」第一行不是认证：" + dts.join("|"));
        await card().getByRole("button", { name: w.confirm }).waitFor({ timeout: 10000 });
        await card().getByRole("button", { name: w.verify }).waitFor({ timeout: 10000 });
        await card().scrollIntoViewIfNeeded();
        await geom(`S1 ${lang} ${width}`);
        await shot(`S1-默认口径与怎么算的-${lang}-${width}`, card());
      });
      await step(`S2 纠正条 ${lang} ${width}`, async () => {
        await open(sidA, width);
        const bar = page.locator("[data-correction-offer]");
        await bar.waitFor({ timeout: 10000 });
        const text = await bar.innerText();
        // 要新口径：只能加进本体，不给存成记忆（记忆改不了算法）
        for (const k of [w.define, w.add]) if (!text.includes(k)) throw new Error(`纠正条缺「${k}」：${text}`);
        if (text.includes(w.mem)) throw new Error("要新口径时不该给「存成我的记忆」");
        await bar.scrollIntoViewIfNeeded();
        await geom(`S2 ${lang} ${width}`);
        await shot(`S2-要新口径加进本体-${lang}-${width}`);
        await open(sidM, width);
        const bar2 = page.locator("[data-correction-offer]");
        await bar2.waitFor({ timeout: 10000 });
        const t2 = await bar2.innerText();
        for (const k of [w.offer, w.mem, w.team]) if (!t2.includes(k)) throw new Error(`纠正条缺「${k}」：${t2}`);
        await bar2.scrollIntoViewIfNeeded();
        await geom(`S2b ${lang} ${width}`);
        await shot(`S2-下次也按这个算-${lang}-${width}`);
      });
      await step(`S3 确认卡 ${lang} ${width}`, async () => {
        await open(sidR, width);
        const ap = page.locator("[data-approval]").last();
        await ap.waitFor({ timeout: 15000 });
        const names = (await ap.locator("[data-approval-bar] button").allInnerTexts()).map((s) => s.trim());
        const i = names.indexOf(w.deny);
        if (i < 0 || names[i + 1] !== w.revise) throw new Error("按钮顺序不对：" + names.join(" | "));
        if (/附上理由|Add a reason|理由を添える/.test(await ap.innerText())) throw new Error("还有「附上理由」");
        await ap.scrollIntoViewIfNeeded();
        await geom(`S3 ${lang} ${width}`);
        await shot(`S3-确认卡三个选择-${lang}-${width}`, ap);
        // 打开「不，改成…」：别的选择收起
        await ap.getByRole("button", { name: w.revise }).click();
        const box = ap.locator("[data-approval-revise-box]");
        await box.waitFor({ timeout: 5000 });
        if (await ap.locator("[data-approval-bar]").count()) throw new Error("打开「不，改成…」后按钮行还在");
        await geom(`S3 改成 ${lang} ${width}`);
        await shot(`S3-不改成输入框-${lang}-${width}`, ap);
        await box.getByRole("button").first().click();
      });
    }
  }
  await setLang("zh");

  // ---------------- 键盘与减少动态效果 ----------------
  await step("S3 键盘", async () => {
    await open(sidR, 1440);
    const ap = page.locator("[data-approval]").last();
    const btn = ap.locator("[data-approval-revise]");
    await btn.focus();
    await page.keyboard.press("Enter");
    await sleep(200);
    if ((await page.evaluate(() => document.activeElement?.tagName)) !== "TEXTAREA") throw new Error("按 Enter 打开后焦点不在输入框");
    await page.keyboard.press("Escape");
    await sleep(200);
    if (!(await page.evaluate(() => document.activeElement?.hasAttribute("data-approval-revise")))) throw new Error("Esc 收起后焦点没回到「不，改成…」");
    // 再打开、写一句、⌘↵ 提交 → Kumi 重新准备一张
    await page.keyboard.press("Enter");
    await page.keyboard.type("改成超过 3000 才提醒");
    await shot("S3-键盘写好修改意见-1440", ap);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
    await page.getByText("你要求修改").first().waitFor({ timeout: 20000 });
    await page.locator("[data-approval]").last().waitFor({ timeout: 20000 });
    await sleep(800);
    const t = await page.locator("[data-approval]").last().innerText();
    if (!/3000|3,000/.test(t)) throw new Error("新卡没按 3000：" + t.slice(0, 300));
    await geom("S3 重新准备 1440");
    await shot("S3-Kumi按意见重新准备-1440");
    await page.setViewportSize({ width: 390, height: 900 });
    await sleep(500);
    await geom("S3 重新准备 390");
    await shot("S3-Kumi按意见重新准备-390");
  });

  await step("减少动态效果", async () => {
    const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2, reducedMotion: "reduce" });
    await rctx.addCookies([{ name: cookieName, value: cookieValue, url: base }]);
    const p2 = await rctx.newPage();
    await p2.goto(base);
    await p2.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
    await p2.goto(`${base}/#/c/${sidA}`);
    await p2.reload();
    await p2.locator("[data-transcript]").waitFor({ timeout: 20000 });
    const bar = p2.locator("[data-correction-offer]");
    await bar.waitFor({ timeout: 20000 }).catch(async (e) => {
      await p2.screenshot({ path: join(out, "fail-减少动态效果-p2.png") });
      throw e;
    });
    const op = await bar.evaluate((el) => getComputedStyle(el.parentElement).opacity);
    const anim = await bar.evaluate((el) => getComputedStyle(el.parentElement).animationName);
    if (op !== "1" || (anim && anim !== "none")) throw new Error(`减少动态效果时纠正条还有动画：opacity ${op} animation ${anim}`);
    await bar.scrollIntoViewIfNeeded();
    await p2.screenshot({ path: join(out, `${String(shots.length + 1).padStart(2, "0")}-减少动态效果-纠正条-1440.png`) });
    shots.push("减少动态效果");
    await rctx.close();
  });

  // ---------------- 交互：确认默认口径、存为基准问题、存成我的记忆、存成团队口径 ----------------
  await step("S4 确认默认口径", async () => {
    await open(sidA, 1440);
    await expand();
    await card().getByRole("button", { name: "认证为团队口径" }).click();
    await card().locator('[data-card-certification="certified"]').waitFor({ timeout: 10000 });
    const row = await card().locator("[data-card-certification]").innerText();
    if (!/已认证/.test(row) || !/你/.test(row)) throw new Error("确认后认证一行不对：" + row);
    await card().scrollIntoViewIfNeeded();
    await geom("S4 确认后 1440");
    await shot("S4-确认后已认证-1440", card());
    // 撤回：回到默认口径，按钮又出来；再认证一次
    await card().locator("[data-card-certify-undo]").click();
    await card().locator('[data-card-certification="default"]').waitFor({ timeout: 10000 });
    await card().getByRole("button", { name: "认证为团队口径" }).waitFor({ timeout: 5000 });
    await shot("S4-撤回认证回到默认口径-1440", card());
    await card().getByRole("button", { name: "认证为团队口径" }).click();
    await card().locator('[data-card-certification="certified"]').waitFor({ timeout: 10000 });
    // 重开页面：确认前算的卡片不再标「默认口径」（按公共本体现在的状态），「怎么算的」里也不再要人确认
    await open(sidA, 1440);
    await sleep(800);
    // 确认前算的旧卡片：按确认人显示「已认证」（是自己写「你」）
    await card().locator('[data-trust-mark="certified"]').waitFor({ timeout: 10000 });
    await expand();
    const row2 = await card().locator("[data-card-certification]").innerText();
    if (!/已认证/.test(row2) || !/你/.test(row2)) throw new Error("确认后重开页面，旧卡片的认证一行不对：" + row2);
    await shot("S4-确认后重开旧卡片也是已认证-1440", card());
    // 新问一次：来源行标「已认证」
    const sid = await newSession();
    await say(sid, "最近 7 天每天的 ROAS 怎么样？");
    for (const width of [1440, 390]) {
      await open(sid, width);
      const mark = card().locator("[data-trust-mark]");
      if ((await mark.getAttribute("data-trust-mark")) !== "certified") throw new Error("确认后新算的卡片没标已认证");
      const title = await mark.getAttribute("title");
      if (!/你 · .* 认证为团队口径/.test(title ?? "")) throw new Error("已认证的悬停说明不对（自己认证的写「你」）：" + title);
      await expand();
      await card().scrollIntoViewIfNeeded();
      await geom(`S4 已认证 ${width}`);
      await shot(`S4-已认证的新卡片-${width}`, card());
    }
  });

  await step("S4 存为基准问题", async () => {
    await open(sidA, 1440);
    await expand();
    await card().getByRole("button", { name: "答对了，存为基准问题" }).click();
    const saved = card().locator('[data-card-verify="saved"]');
    await saved.waitFor({ timeout: 10000 });
    await geom("S4 基准 1440");
    await shot("S4-已存为基准问题-1440", card());
    const core = await api("GET", "/ontology/core");
    const set = await api("GET", `/evals/sets/${core.data.settings.benchmarkSetId}`);
    const c = set.data.cases.find((x) => x.input === "最近 7 天每天的 ROAS 怎么样？");
    if (!c?.verified || c.origin !== "history") throw new Error("基准题没记成团队确认过的真实问题：" + JSON.stringify(c));
    notes.push(`基准题：「${c.input}」origin=${c.origin} verified.by=${c.verified.by} 指标=${c.ontologyRefs?.metrics}`);
    await page.goto(`${base}/#/evals/sets/${core.data.settings.benchmarkSetId}`);
    await page.locator("[data-verified-case]").first().waitFor({ timeout: 15000 });
    await shot("S4-基准问题列表里团队确认过-1440");
    await open(sidA, 1440);
    await expand();
  });

  await step("S4 存成我的记忆", async () => {
    for (const width of [1440, 390]) {
      await open(sidM, width);
      const bar = page.locator("[data-correction-offer]");
      if (width === 1440) {
        await bar.getByRole("button", { name: "存成我的记忆" }).click();
        await page.locator('[data-correction-offer="saved"]').waitFor({ timeout: 10000 });
        const mem = await api("GET", "/me/memory");
        if (!mem.items.some((m) => /上周/.test(m.content))) throw new Error("记忆里没有这条：" + JSON.stringify(mem.items.map((m) => m.content)));
        const saved = page.locator('[data-correction-offer="saved"]');
        await saved.scrollIntoViewIfNeeded();
        await geom("S4 记忆 1440");
        await shot("S4-已存进我的记忆-1440");
        await page.setViewportSize({ width: 390, height: 900 });
        await sleep(400);
        await saved.scrollIntoViewIfNeeded();
        await sleep(300);
        await geom("S4 记忆 390");
        await shot("S4-已存进我的记忆-390");
      } else if (await page.locator('[data-correction-offer="idle"]').count()) throw new Error("存过之后刷新又问了一遍");
    }
  });

  await step("S3 直接改与焦点", async () => {
    for (const width of [1440, 390]) {
      await open(sidR, width);
      const ap = page.locator("[data-approval]").last();
      await ap.getByRole("button", { name: "直接改" }).click();
      await sleep(300);
      if (await ap.locator("[data-approval-revise]").count()) throw new Error("直接改的时候还出「不，改成…」");
      await geom(`S3 直接改 ${width}`);
      await shot(`S3-直接改展开-${width}`, ap);
      await ap.getByRole("button", { name: "收起修改" }).click();
      await ap.locator("[data-approval-revise]").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await sleep(200);
      await shot(`S3-键盘焦点在不改成-${width}`, ap);
    }
  });

  await step("S4 存成团队口径", async () => {
    await open(sidA2, 1440);
    const bar = page.locator("[data-correction-offer]");
    // 这里要的是新口径（define）：按钮是「交给 Kumi 加进本体」
    await bar.getByRole("button", { name: "交给投放助手加进本体" }).click();
    await page.getByText("把这个口径加进团队本体：「ROAS」——按 Shopify 订单金额 ÷ 广告花费算").first().waitFor({ timeout: 15000 });
    await sleep(2500);
    if (await page.locator("[data-correction-offer]").count()) throw new Error("交给 Kumi 之后纠正条还在");
    await geom("S4 团队 1440");
    await shot("S4-交给Kumi存成团队口径-1440");
  });
} finally {
  await browser?.close();
  server.kill();
  await model.close();
  await fake.close();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "result.json"), JSON.stringify({ errors, notes, shots }, null, 2));
console.log(`截图 ${shots.length} 张：${out}`);
for (const n of notes) console.log("· " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：`);
  for (const e of errors) console.log("  ✗ " + e);
  process.exit(1);
}
console.log("没有问题");
