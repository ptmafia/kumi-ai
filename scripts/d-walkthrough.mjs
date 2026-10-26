// d 流「等你处理（决策台）」走查（docs/superpowers/specs/2026-10-26-d-design.md）：生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1
// （不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta（带写回）。每一步先断言真实行为再截图（1440×900 与 390×844，浅色）：
//   H  首页「今天」顶上一行：件数、最急的一件（还在花钱）、另有几件不急；侧栏「等你处理 N」只数卡着的
//   P  「等你处理」页：卡着在上、急的在前、三层（标题 / 卡在哪 · 等了多久 / 推荐与理由）；有空再看更轻
//   K  键盘：主按钮聚焦 → Enter → 5 秒倒计时（行内 + 底部提示条）→ ⌘Z 撤销 → 再来一次等 5 秒执行（假 Meta 上真的暂停）→ 焦点到下一件
//   U  恢复原样（同样 5 秒）→ 假 Meta 上恢复；提问按推荐回答；确认卡「不，改成…」写一句交回对话
//   C  对话里问「现在有什么需要我决定？」→ 回答下面是同一份清单卡，在卡上拍板侧栏同步
//   S  状态：加载（减少动态效果不闪）、整页出错、某一类取不到（至少 N 件、侧栏 N+）、查看者、空
//   L  英文、日文：首页一行与页面
// 用法：npm run build 后 node --import tsx scripts/d-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/d）。
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv, stripReminder } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "../tests/helpers/fake-ad-platforms.ts";
import { objectId } from "../shared/ontology/ids.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/d"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[d] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta：三个活动（前两个跳出率飙升、还在花钱）
const fake = await startFakePlatforms();
const CAMPS = [
  { id: "23850000000101", name: "2611_retarget" },
  { id: "23850000000102", name: "秋冬新品种草" },
  { id: "23850000000103", name: "品牌词" },
];
// 「秋冬新品种草」日预算 ¥1,200（会话里让投放助手降到 ¥800，确认卡上是「日预算 1200 → 800」）
fake.meta.campaigns.splice(0, Infinity, ...CAMPS.map((c) => ({ ...c, status: "ACTIVE", account_id: FAKE_IDS.metaAccount.slice(4), daily_budget: c.id.endsWith("102") ? "120000" : "50000" })));
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

// ---------------------------------------------------------------- 假模型
const model = await startScriptedModel();
let BUDGET_OID = "";
const DECIDE = /需要我决定|要我决定|decide|決め/i;
const ANSWER = {
  zh: "有 5 件卡着事情，最急的是暂停 2 个落地页接不住的广告活动——还在花钱，昨天合计 ¥5,300。下面每件都写了推荐和理由，点一下就定。",
  en: "Five things are blocked. The most urgent: pause 2 campaigns whose landing pages aren't converting — they're still spending (¥5,300 yesterday). Each one below has a recommendation and the reason.",
  ja: "止まっていることが 5 件あります。いちばん急ぐのは、ランディングページが受け止められていない広告 2 件の停止です（まだ費用が発生中、昨日 ¥5,300）。下にそれぞれおすすめと理由があります。",
};
const lang = (t) => (/[ぁ-ん]/.test(t) ? "ja" : /[a-z]{3,}/i.test(t) && !/[一-鿿]/.test(t) ? "en" : "zh");
const askForm = {
  type: "object",
  properties: {
    batch: {
      type: "string",
      title: "按哪一批",
      "x-kumi-reason": "10/20 记下的本月主推就是双 11 预热款；「活动主推商品」表里还没有双 11 的记录",
      default: "monthly",
      oneOf: [
        { const: "monthly", title: "按本月主推的 6 款", "x-kumi-recommended": true },
        { const: "all", title: "按全部商品" },
      ],
    },
  },
  required: ["batch"],
};
const compareCard = { type: "compare", title: "下周 Meta 预算分配", data: { items: [{ id: "A", title: "方案 A", body: "Meta 55%，多出的 8% 给上周 ROAS 最高的 2 个活动" }, { id: "B", title: "方案 B", body: "Meta 62%" }], select: "single" }, actions: [{ id: "rv", label: "请人评审", kind: "review" }] };
model.setScript("kumi-d-walk", (i) => {
  const u = stripReminder(i.lastUser);
  if (/你是 Kumi/.test(i.system)) {
    if (DECIDE.test(u)) {
      if (!i.toolResults.length) return { calls: [{ id: "c_brief", name: (t) => t.find((n) => n === "today_brief"), args: {} }] };
      // 照工具结果说（和真模型一样只说件数与最急的一件）：卡上画的是同一份
      const raw = String(i.toolResults.at(-1).content).replace(/^\[step:[^\]]*\]\s*/, "");
      const d = JSON.parse(raw.slice(raw.indexOf("{"))).decisions ?? { blocking: [], later: 0 };
      const n = d.blocking.length;
      const top = d.blocking[0];
      const l = lang(u);
      if (!n) return { text: l === "en" ? "Nothing is blocked right now." : l === "ja" ? "いま止まっていることはありません。" : "现在没有卡着的事。" };
      return { text: l === "en" ? `${n} things are blocked. Most urgent: ${top.title} — ${top.blocker}.` : l === "ja" ? `止まっていることが ${n} 件あります。いちばん急ぐのは「${top.title}」です。` : `有 ${n} 件卡着事情，最急的是「${top.title}」——${top.recommend ? `推荐${top.recommend}，${top.reason}` : top.blocker}。` };
    }
    return { text: "好的。" };
  }
  if (/日预算/.test(u)) return i.toolResults.length ? { text: "已按你说的调整。" } : { calls: [{ id: "c_budget", name: (t) => t.find((n) => /adjust_campaign_budget$/.test(n)) ?? t.find((n) => n.startsWith("tool_")), args: { object: BUDGET_OID, params: { daily_budget: 800 } } }] };
  if (/备货/.test(u)) return i.toolResults.length ? { text: "收到，按你选的接着算。" } : { calls: [{ id: "c_ask", name: "ask_user", args: { title: "「双 11 主推」按哪一批商品算？", form: askForm } }] };
  if (/预算分配/.test(u)) return i.toolResults.length ? { text: "两版方案都在上面，可以请人评审。" } : { calls: [{ id: "call_cmp", name: "show_card", args: compareCard }] };
  return { text: "好的。" };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-d-walk-"));
const env = walkthroughEnv({ KUMI_ONTOLOGY_LABELS: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ: "Asia/Shanghai" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
// 准备阶段出错（还没进 try）也要停掉服务，不留后台进程
process.once("exit", () => server.exitCode === null && server.kill("SIGKILL"));
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

const api = async (cookie, path, method = "GET", body, headers = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 不是 JSON */
  }
  return { status: r.status, body: json, text, headers: r.headers };
};
const setup = await api("", "/auth/setup", "POST", { name: "Nathan", email: "nathan@example.test", password: "walkthrough-pass-1" });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];
const boot0 = (await api(cookie, "/bootstrap")).body;
const ws = boot0.workspace.id;
const ownerId = boot0.user.id;
const as = (c) => (path, method, body) => api(c, path, method, body, { "x-workspace-id": ws });
const own = as(cookie);
const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what}失败：${r.text}`);
  return r.body;
};
must(await own("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-d-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" }), "建模型连接");
// 跳过上手：先有一个会话
await own("/sessions", "POST", {});
const invite = async (role, name, mail) => {
  const inv = must(await own("/members", "POST", { email: `${mail}@example.test`, role }), "邀请" + role);
  const token = String(inv.inviteUrl).split("/#/invite/")[1];
  const r = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name, password: "walkthrough-pass-1" }) });
  if (r.status !== 200) throw new Error("接受邀请失败：" + (await r.text()));
  const c = r.headers.get("set-cookie").split(";")[0];
  const b = (await api(c, "/bootstrap", "GET", undefined, { "x-workspace-id": ws })).body;
  return { cookie: c, id: b.user.id };
};
const member = await invite("member", "小林", "xiaolin");
const viewer = await invite("viewer", "小周", "xiaozhou");

// 服务端准备：接假 Meta、发布本体、规则准备暂停 2 个、落地页检测的花费、停掉的自动化、成员请你开通
// 异步起子进程：假 Meta 与假模型在本进程里，不能阻塞
const { stdout: prep } = await promisify(execFile)(process.execPath, ["--import", "tsx", "scripts/d-walk-setup.ts"], { env: { ...env, KUMI_ONTOLOGY_LABELS: "off", D_WORKSPACE: ws, D_OWNER: ownerId, D_MEMBER: member.id, D_FAKE: JSON.stringify(fake.integrations()), D_CAMPAIGNS: JSON.stringify(CAMPS) }, encoding: "utf8" });
log("准备好了：" + prep.trim().split("\n").at(-1));

// 会话里的确认与提问（所有者自己发起）、成员请所有者评审
const tool = must(await own("/resources", "POST", { kind: "tool", name: "调整日预算", data: { description: "调整活动日预算", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true } }), "建工具");
const providerId = boot0.resources?.find?.((r) => r.kind === "provider")?.id ?? (await own("/bootstrap")).body.resources.find((r) => r.kind === "provider").id;
const coreId = JSON.parse(prep.trim().split("\n").at(-1)).coreId;
BUDGET_OID = objectId(ws, "campaign", `meta|${CAMPS[1].id}`);
// 投放助手能用本体里的调预算动作：确认卡上是「调整日预算「秋冬新品种草」：日预算 1200 → 800」
const agent = must(await own("/resources", "POST", { kind: "agent", name: "投放助手", data: { prompt: "你是投放助手", providerId, model: "kumi-d-walk", toolIds: [tool.id], memoryEnabled: false, ontology: { ids: [coreId], actions: ["adjust_campaign_budget", "pause_campaign", "resume_campaign"] } } }), "建 Agent");
await own(`/agents/${agent.id}/publish`, "POST", {});
await own(`/assets/${agent.id}/sharing`, "PUT", { visibility: "edit" });
const startRun = async (c, input, name) => {
  const s = must(await as(c)("/sessions", "POST", { agentId: agent.id, ...(name ? { name } : {}) }), "建会话");
  const r = must(await as(c)(`/sessions/${s.id}/runs`, "POST", { input }), "发消息");
  for (let n = 0; n < 300; n++) {
    const run = (await as(c)(`/runs/${r.runId}`)).body;
    if (run && run.status !== "running") return { sessionId: s.id, runId: r.runId, run };
    await sleep(100);
  }
  throw new Error("运行没停下：" + input);
};
await startRun(cookie, "把「秋冬新品种草」日预算降到 ¥800", "下周 Meta 预算");
const stock = await startRun(cookie, "双 11 备货分析", "双 11 备货分析");
const plan = await startRun(member.cookie, "下周 Meta 预算分配，给两版", "下周 Meta 预算分配");
must(await as(member.cookie)("/reviews", "POST", { sessionId: plan.sessionId, stepId: "call_cmp", reviewers: [{ userId: ownerId }] }), "请所有者评审");

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (o = {}) => {
    const c = o.cookie ?? cookie;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai", ...(o.reducedMotion ? { reducedMotion: "reduce" } : {}) });
    await ctx.addCookies([{ name: c.split("=")[0], value: c.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      localStorage.setItem("kumi-locale", l);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, [ws, o.uiLocale ?? "zh"]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409|500)|ERR_/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const GEO = "[data-decision] button, [data-decisions-home], [data-decisions-inline] button, [data-decision-pending] button, [data-decision-done] button";
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of o.widths ?? [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(350);
      if (o.top) await page.locator(o.top).first().evaluate((el) => el.scrollIntoView({ block: "start" })).catch(() => {});
      if (o.bottom)
        await page.evaluate(() => {
          for (const x of document.querySelectorAll("*")) if (x.scrollHeight > x.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(x).overflowY)) x.scrollTop = x.scrollHeight;
        });
      const geo = await page.evaluate((sel) => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const clipped = [...document.querySelectorAll(sel)].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).length;
        // 文字被截断（按钮、标题）：scrollWidth > clientWidth 且不换行
        const cut = [...document.querySelectorAll("[data-decision] h3, [data-decision] button, [data-decisions-home] span")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).whiteSpace === "nowrap" && getComputedStyle(e).overflow !== "visible").length;
        return { over, clipped, cut };
      }, GEO);
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped === 0, `${name} @${w}：按钮与卡片没有被裁掉`);
      check(geo.cut === 0, `${name} @${w}：文字没有被截断`);
      // 整页：页面在内层滚动容器里，按内容高度把视口拉高再截
      if (o.full) {
        const hh = await page.evaluate(() => Math.ceil(document.querySelector("[data-decisions-page]")?.scrollHeight ?? 0));
        if (hh > h) await page.setViewportSize({ width: w, height: hh + 40 });
        await page.waitForTimeout(200);
      }
      await page.screenshot({ path: join(out, `${name}-${w}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const until = async (fn, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn().catch(() => false)) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };
  const badge = async (p) => (await p.locator("aside").getByRole("button", { name: /项等你处理|waiting for you|対応待ち/ }).first().innerText().catch(() => "")).replace(/\s+/g, " ");

  // =========================== H 首页一行 ===========================
  const { page: p } = await open();
  await p.goto(base + "/#/");
  const line = p.locator('[data-decisions-home="blocking"]');
  await line.waitFor({ timeout: 20000 });
  const lt = await line.innerText();
  check(/5 件事等你决定/.test(lt), `H1 首页一行写件数（${lt.split("\n")[0]}）`);
  check(/最急的：2 个广告活动落地页接不住，还在花钱：昨天 ¥5,300/.test(lt) && (lt.match(/还在花钱/g) ?? []).length === 1, "H1 最急的是在花钱的那件，带上昨天花了多少");
  check(await p.locator('[data-today-action="decisions"]').first().waitFor({ timeout: 5000 }).then(() => true, () => false), "H1 「今天」里同样这 2 个活动的落地页提醒不再另给「准备暂停」，指到等你处理");
  check(/另有 1 件不急/.test(lt), "H1 不急的只写件数");
  check(/5/.test(await badge(p)), `H1 侧栏「等你处理」只数卡着的 5 件（${await badge(p)}）`);
  check((await p.locator('[data-today-item]').count()) === 0 || !(await p.locator('[data-today-item]').allInnerTexts()).some((x) => /准备好的动作在等你确认/.test(x)), "H1 「今天」不再重复列「等你处理的事」");
  check(/（5 项等你处理）/.test(await p.title()), `H1 标签页标题同一个数（${await p.title()}）`);
  await shot(p, "H1-首页一行");

  // =========================== P 页面 ===========================
  await line.click();
  await p.waitForURL(/#\/decisions/);
  const rows = p.locator("[data-decision]");
  await rows.first().waitFor({ timeout: 15000 });
  const first = rows.first();
  check((await first.getAttribute("data-decision-kind")) === "rule_action", "P1 最急的在最上面（还在花钱的规则动作）");
  const ft = await first.innerText();
  check(/Kumi 推荐：暂停广告活动：「2611_retarget」「秋冬新品种草」/.test(ft), "P1 推荐写清要做什么（名字按语言加引号）");
  check(/跳出率（前 7 天 → 昨天）：2611_retarget 51\.9% → 78\.1%、秋冬新品种草 44% → 71%；昨天合计还花了 ¥5,300/.test(ft) && /广告落地页 · \d+\/\d+ 与前 7 天比/.test(ft), "P1 理由带数与出处（每个活动的跳出率、昨天花费、比较期间）");
  const ap0 = await p.locator('[data-decision-kind="approval"]').innerText();
  check(/调整日预算：秋冬新品种草/.test(ap0) && /日预算 1200 → 800（按你说的）/.test(ap0) && /你在会话里说：「把「秋冬新品种草」日预算降到 ¥800」/.test(ap0), "P1 确认：写清对谁、前后多少、你的原话");
  check(/打开评审/.test(await p.locator('[data-decision-kind="review"] [data-primary]').innerText()), "P1 评审不写推荐：主按钮是「打开评审」");
  check(/自动规则「落地页跳出率升高」准备好的 · (刚刚|等了 \d+ 分钟) · 明天 \d\d:\d\d 前没处理就作废/.test(ft), "P1 卡在哪 · 等了多久 · 几点作废");
  const kinds = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-decision-kind")));
  check(["approval", "question", "review", "setup_request"].every((k) => kinds.includes(k)), `P1 会话里的确认、提问、评审、成员请你开通都在（${kinds.join(",")}）`);
  const q = p.locator('[data-decision-kind="question"]');
  check(/Kumi 推荐：按「按本月主推的 6 款」/.test(await q.innerText()) && /10\/20 记下的本月主推就是双 11 预热款/.test(await q.innerText()), "P1 提问的推荐与理由来自 Kumi 发问时的声明");
  check(/查看者|评审/.test(await p.locator('[data-decision-kind="review"]').innerText()), "P1 评审：谁在等");
  const later = p.locator('[data-decisions-group="later"]');
  check(/有空再看 · 1 件/.test(await later.innerText()), "P1 有空再看那组在下面、件数写在组标题");
  check(/「每周一投放复盘」停了/.test(await later.innerText()), "P1 停了的自动化收起时只有标题 + 一句推荐");
  check(/Kumi 在替你盯/.test(await p.locator("[data-decisions-watching]").innerText().catch(() => "")), "P1 最底下写 Kumi 在替你盯什么");
  await shot(p, "P1-等你处理", { full: true });

  // =========================== S5 成员（所有者处理开通请求之前看）
  {
    const { page: mp } = await open({ cookie: member.cookie });
    await mp.goto(base + "/#/decisions");
    await mp.locator("[data-decisions-empty], [data-decision]").first().waitFor({ timeout: 15000 });
    const mt = await mp.locator("main, [data-decisions-page]").first().innerText();
    check(!/暂停广告活动|去开通|口径/.test(mt), "S5 成员：看不到所有者的规则动作、开通请求、团队口径");
    check(/你请Nathan开通「TikTok Ads」· 在等他/.test(mt), "S5 成员：看得到自己请所有者开通、还在等");
    await shot(mp, "S5-成员");
  }

  // =========================== K 键盘：5 秒撤销、⌘Z、执行后焦点 ===========================
  const primary = first.locator("[data-primary]");
  await primary.focus();
  await shot(p, "K1-主按钮聚焦", { widths: [[1440, 900]] });
  await p.keyboard.press("Enter");
  const pend = p.locator("[data-decision-pending]").first();
  await pend.waitFor({ timeout: 3000 });
  check(/\d 秒后暂停广告活动这 2 个/.test(await pend.innerText()), "K2 点了先收成「N 秒后…」（每秒倒数），行内能撤销");
  check(/4/.test(await badge(p)), `K2 侧栏数字当场减 1（${await badge(p)}）`);
  check(await p.locator("[data-sonner-toast]").filter({ hasText: /撤销/ }).first().waitFor({ timeout: 2500 }).then(() => true, () => false), "K2 底部提示条带「撤销」");
  await shot(p, "K2-5秒倒计时", { widths: [[1440, 900], [390, 844]] });
  await p.keyboard.press("Meta+z");
  await until(async () => (await p.locator("[data-decision-pending]").count()) === 0 && (await first.locator("[data-primary]").count()) === 1, "K3 ⌘Z 撤销");
  check(posts().length === 0, "K3 撤销后平台上什么都没做");
  await first.locator("[data-primary]").click();
  await sleep(6000);
  await until(async () => /已暂停广告活动：「2611_retarget」「秋冬新品种草」/.test(await p.locator('[data-decision-done]').first().innerText()), "K4 5 秒后真的执行，这一行变成「✓ 已暂停…」并写出名字");
  check(/恢复广告活动/.test(await p.locator("[data-decision-done] [data-decision-revert]").first().innerText()), "K4 撤回按钮写成反向动作本身（恢复广告活动）");
  check(posts().length === 2 && posts().every((x) => x.body?.status === "PAUSED"), `K4 假 Meta 上暂停了 2 个（${posts().length} 次写）`);
  const focused = await p.evaluate(() => document.activeElement?.hasAttribute("data-primary") ?? false);
  check(focused, "K4 焦点到下一件的主按钮");
  await shot(p, "K4-已执行可恢复原样", { widths: [[1440, 900]] });

  // =========================== U 恢复原样、提问、不，改成… ===========================
  await p.locator("[data-decision-done] [data-decision-revert]").first().click();
  await sleep(6000);
  await until(async () => /已恢复广告活动：「2611_retarget」「秋冬新品种草」/.test(await p.locator("[data-decision-done]").first().innerText()), "U1 恢复原样（同样等 5 秒）");
  check(posts().slice(2).filter((x) => x.body?.status === "ACTIVE").length === 2, `U1 假 Meta 上恢复了 2 个（${posts().slice(2).map((x) => x.body?.status)}）`);
  await shot(p, "U1-已恢复原样", { widths: [[1440, 900]] });
  await q.locator('[data-decision-action="option:0"]').click();
  await until(async () => /已回答「按本月主推的 6 款」/.test(await p.locator("[data-decision-done]").allInnerTexts().then((x) => x.join("\n"))), "U2 提问按推荐回答");
  const stockRun = (await own(`/runs/${stock.runId}`)).body;
  await until(async () => (await own(`/runs/${stock.runId}`)).body.status === "completed", "U2 会话里的分析接着跑完");
  void stockRun;
  const ap = p.locator('[data-decision-kind="approval"]');
  await ap.locator('[data-decision-action="revise"]').click();
  await ap.locator("textarea").fill("改成降到 ¥1,000，周末再看");
  await shot(p, "U3-不改成写一句", { widths: [[1440, 900], [390, 844]], top: '[data-decision-kind="approval"]' });
  await ap.locator('button[type="submit"]').click();
  await until(async () => /已把你的意见交回对话：改成降到 ¥1,000/.test(await p.locator("[data-decision-done]").allInnerTexts().then((x) => x.join("\n"))), "U3 意见交回对话");

  // =========================== C 对话里问一句 ===========================
  const s = must(await own("/sessions", "POST", {}), "建 Kumi 会话");
  await p.goto(base + `/#/c/${s.id}`);
  const box = p.locator("[data-composer-root] textarea");
  await box.waitFor({ timeout: 15000 });
  await box.fill("现在有什么需要我决定？");
  await p.keyboard.press("Enter");
  const inline = p.locator("[data-decisions-inline]");
  if (!(await until(async () => (await inline.count()) > 0, "C1 回答下面出「等你处理」卡", 30000))) {
    await p.screenshot({ path: join(out, "C1-fail.png") });
    log(await p.evaluate(() => document.querySelector("main")?.innerText.slice(-1500) ?? ""));
  }
  const it = await inline.innerText();
  check(/评审|开通/.test(it), "C1 卡上是同一份清单（评审、开通）");
  const said = Number(/有 (\d+) 件卡着事情/.exec(await p.locator("main").innerText())?.[1] ?? -1);
  const shown = await inline.locator("[data-decision]").count();
  check(said === shown, `C1 回答里的件数和卡上一致（${said} / ${shown}）`);
  check(/另有 1 件不急/.test(it) && /全部在「等你处理」/.test(it), "C1 不急的只写件数，最后一行去「等你处理」");
  await shot(p, "C1-对话里问一句", { bottom: true });
  const b0 = await badge(p);
  await inline.locator('[data-decision-kind="setup_request"] [data-decision-action="dismiss"]').click();
  await until(async () => (await badge(p)) !== b0, `C2 在卡上拍板，侧栏同步（${b0} → ${await badge(p)}）`);

  // =========================== S 状态 ===========================
  {
    const { page: sp } = await open({ reducedMotion: true });
    await sp.route("**/api/decisions", async (route) => {
      await sleep(1500);
      await route.continue().catch(() => {});
    });
    await sp.goto(base + "/#/decisions");
    const sk = sp.locator('[aria-busy="true"]').first();
    await sk.waitFor({ timeout: 3000 });
    const anim = await sk.locator("*").first().evaluate((e) => getComputedStyle(e).animationName);
    check(anim === "none", `S1 减少动态效果时骨架不闪（animation = ${anim}）`);
    await sp.screenshot({ path: join(out, "S1-加载-1440.png") });
    await sleep(1600);
    await sp.unroute("**/api/decisions");
    // 整页出错
    await sp.route("**/api/decisions", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "x" }) }));
    await sp.goto(base + "/#/");
    await sp.goto(base + "/#/decisions");
    await sp.reload();
    const err = sp.locator("[data-decisions-error]");
    await err.waitFor({ timeout: 15000 });
    check(/「等你处理」暂时打不开/.test(await err.innerText()) && /重试/.test(await err.innerText()), "S2 整页取不到：写清还能在会话里处理，给重试");
    await shot(sp, "S2-出错");
    await sp.unroute("**/api/decisions");
    // 某一类取不到
    await sp.route("**/api/decisions", async (route) => {
      const r = await route.fetch();
      const j = await r.json();
      j.gaps = [{ kind: "review" }];
      j.items = j.items.filter((x) => x.kind !== "review");
      await route.fulfill({ response: r, json: j });
    });
    await sp.reload();
    await sp.locator("[data-decision-gap]").first().waitFor({ timeout: 15000 });
    check(/卡着事情( · 至少 \d+ 件)?/.test(await sp.locator('[data-decisions-group="blocking"]').innerText()) && !/至少 0 件/.test(await sp.locator('[data-decisions-group="blocking"]').innerText()), "S3 部分：组标题写「至少 N 件」（不写「至少 0 件」）");
    check(/\d\+/.test(await badge(sp)) || !/\d/.test(await badge(sp)), `S3 部分：侧栏数字后加「+」，一件都没取到时不写数（${await badge(sp)}）`);
    await shot(sp, "S3-部分取不到");
  }
  {
    const { page: vp } = await open({ cookie: viewer.cookie });
    await vp.goto(base + "/#/decisions");
    await vp.locator("[data-decisions-empty]").waitFor({ timeout: 15000 });
    check(/你现在是查看者，没有要你拍板的事/.test(await vp.locator("[data-decisions-empty]").innerText()), "S4 查看者：没有要拍板的事，被请去评审时才有");
    await vp.goto(base + "/#/");
    await vp.waitForTimeout(1500);
    check((await vp.locator("aside").getByRole("button", { name: /等你处理/ }).count()) === 0, "S4 查看者：不在这一页时侧栏不出这一项");
    await vp.goto(base + "/#/decisions");
    await shot(vp, "S4-查看者");
  }

  // =========================== L 英文、日文 ===========================
  for (const [ui, loc] of [
    ["en", "en-US"],
    ["ja", "ja-JP"],
  ]) {
    const { page: lp } = await open({ uiLocale: ui, locale: loc });
    await lp.goto(base + "/#/");
    const hl = lp.locator("[data-decisions-home]").first();
    await hl.waitFor({ timeout: 20000 });
    const ht = await hl.innerText();
    check(ui === "en" ? /Decisions waiting on you: \d/.test(ht) : /対応待ち/.test(ht), `L ${ui} 首页一行（${ht.split("\n")[0]}）`);
    await shot(lp, `L-${ui}-首页一行`);
    await hl.click();
    await lp.locator("[data-decision]").first().waitFor({ timeout: 15000 });
    const body = await lp.locator("[data-decisions-page]").innerText();
    if (ui === "en") check(!/[一-鿿]/.test(body.replace(/2611_retarget|秋冬新品种草|品牌词|落地页跳出率升高|每周一投放复盘|投放助手|下周 Meta 预算分配|小林|小周|下周 Meta 预算|双 11 备货分析|「双 11 主推」按哪一批商品算？|按本月主推的 6 款|按全部商品|10\/20 记下的本月主推就是双 11 预热款；「活动主推商品」表里还没有双 11 的记录|暂停广告活动|恢复广告活动|调整日预算|把「秋冬新品种草」日预算降到 ¥800|是手动停的；恢复后按原来的时间接着跑/g, "")), "L en 页面除了用户内容没有中文");
    await shot(lp, `L-${ui}-等你处理`, { full: true });
  }
} finally {
  await browser?.close();
  server.kill();
  await fake.close();
  await model.close();
}
log(`通过 ${passed.length} 项，失败 ${errors.length} 项；截图在 ${out}`);
for (const e of errors) log("  ✖ " + e);
process.exit(errors.length ? 1 : 0);
