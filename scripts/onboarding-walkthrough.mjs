// 对话式上手走查（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md；静态稿 2026-10-24-对话式上手-方案.html）：
// 生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）+ 脚本化假模型 + 假 Meta（tests/helpers/fake-ad-platforms.ts）。
// 每一步先断言真实行为再截图（1440×900 与 390×844；浅色 + 暗色取值预览——应用本体还没有暗色主题，注入 src/styles/tokens-dark.css 只看新组件在暗色下的样子）：
//   A1 注册后第一次进来：直接是「开始使用 Kumi」，Kumi 问负责什么（键盘：Tab 到「广告投放」回车，焦点落到下一条的第一个按钮）
//   A2 接上数据：三个平台方块 + 上传表格；点 Meta → 填凭据的抽屉（等同在抽屉里填好令牌：经接口填，假 Meta）→ 回到对话
//   A3 第一个答案（上周花费 / ROAS / 最拖后腿）与「今天」提醒；中途打字问别的 → 照常回答，输入框上方「接着做」
//   A4 好，每天早上 09:00 → 建规则确认卡（服务端代答，不经模型）→ 确认 → 叫上同事 → 邀请抽屉 → 生成链接 → 收尾
//   B  被邀请的成员：欢迎（谁接好了什么）→ 电商运营 → 团队口径 + 试一个 → 点一个问题得到答案 → 需要你的时候
//   V  查看者：只有欢迎、团队口径、需要你的时候
//   L  英文、日文：第一步与接数据那一步
// 用法：npm run build 后 node --import tsx scripts/onboarding-walkthrough.mjs；截图目录 WALK_OUT（默认 docs/product-review/onboarding/shots）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";
import { startFakePlatforms } from "../tests/helpers/fake-ad-platforms.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || "docs/product-review/onboarding/shots");
mkdirSync(out, { recursive: true });
const DARK_CSS = readFileSync(new URL("../src/styles/tokens-dark.css", import.meta.url), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[onboarding] ${s}\n`);
const errors = [];
const passed = [];
const check = (ok, what) => {
  (ok ? passed : errors).push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

// ---------------------------------------------------------------- 假 Meta：两个活动、近 15 天每天都有花费（USD）；「秋季清仓 F」ROAS 最低
const fake = await startFakePlatforms();
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
fake.meta.campaigns.splice(0, Infinity, { id: "c1", name: "春季上新", status: "ACTIVE" }, { id: "c2", name: "秋季清仓 F", status: "ACTIVE" }, { id: "c3", name: "品牌词", status: "ACTIVE" });
for (let d = -21; d <= -1; d++) {
  const w = d >= -7 ? 1.12 : 1;
  fake.meta.insights.push(
    { campaign_id: "c1", campaign_name: "春季上新", date_start: day(d), date_stop: day(d), spend: (4200 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (4200 * w * 3.1).toFixed(2) }] },
    { campaign_id: "c2", campaign_name: "秋季清仓 F", date_start: day(d), date_stop: day(d), spend: (3100 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (3100 * w * (d >= -7 ? 1.2 : 2.4)).toFixed(2) }] },
    { campaign_id: "c3", campaign_name: "品牌词", date_start: day(d), date_stop: day(d), spend: (2300 * w).toFixed(2), account_currency: "USD", action_values: [{ action_type: "omni_purchase", value: (2300 * w * 3.4).toFixed(2) }] },
  );
}
const META = fake.integrations().meta;

// ---------------------------------------------------------------- 假模型：中途的提问与「试一个」照常回答（一段话）；标题
const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "会话" };
  if (/能做什么|What can|何ができる/.test(i.lastUser)) return { text: "我能帮你问数、盯指标、做复盘和报告。比如问「上周哪个活动最赚钱」，我按你接好的数据算给你看。" };
  if (/ROAS|花费|费用/.test(i.lastUser) && i.tools.includes("compute_metric") && !i.toolResults.length) return { calls: [{ id: "c_m1", name: "compute_metric", args: { metric: "platform_roas", period: "last_week", groupBy: ["campaign"] } }] };
  if (i.toolResults.length) return { text: "上周 ROAS 最低的是「秋季清仓 F」，大约 1.2，比前一周的 2.4 掉了一半；另外两个活动都在 3 以上。" };
  return { text: "好的。" };
});

// ---------------------------------------------------------------- Kumi：生产构建、随机端口、全新数据目录
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-onboarding-walk-"));
const env = walkthroughEnv({ KUMI_ANSWER_FIRST: "on", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", TZ: "Asia/Shanghai" });
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

// ---- 接口客户端（等同注册与首次设置；之后全程走界面）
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
const PASSWORD = "walkthrough-pass-1";
const setup = await api("", "/auth/setup", "POST", { name: "Nathan", email: "nathan@example.test", password: PASSWORD });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const ownerCookie = setup.headers.get("set-cookie").split(";")[0];
const ws = (await api(ownerCookie, "/bootstrap")).body.workspace.id;
const as = (cookie, w = ws) => (path, method, body, headers = {}) => api(cookie, path, method, body, { "x-workspace-id": w, ...headers });
const owner = as(ownerCookie);
const prov = await owner("/resources", "POST", { kind: "provider", name: "模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-walk", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const open = async (cookie, o = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: o.locale ?? "zh-CN", timezoneId: "Asia/Shanghai" });
    await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
    await ctx.addInitScript(([w, l]) => {
      localStorage.setItem("kumi-workspace", w);
      // 亲手选的语言（登录后写回账号，不被账号上的中文盖掉、不整页刷新）
      if (l) {
        localStorage.setItem("kumi-locale", l);
        localStorage.setItem("kumi-locale-explicit", "1");
      }
    }, [o.ws ?? ws, o.uiLocale ?? ""]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    return { ctx, page };
  };
  const setDark = (page, dark) =>
    page.evaluate(
      ([dark, css]) => {
        document.getElementById("walk-dark")?.remove();
        delete document.documentElement.dataset.theme;
        if (dark) {
          const s = document.createElement("style");
          s.id = "walk-dark";
          s.textContent = css;
          document.head.appendChild(s);
          document.documentElement.dataset.theme = "dark";
        }
      },
      [dark, DARK_CSS],
    );
  /** 两宽 × 浅 / 暗；每一张先量：页面不横向滚动、上手的按钮不被裁掉 */
  const shot = async (page, name, o = {}) => {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(250);
      const geo = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const over = doc.scrollWidth > doc.clientWidth + 1;
        const clipped = [...document.querySelectorAll("[data-onboarding-controls] button, [data-onboarding-resume] button")].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
        }).length;
        return { over, clipped };
      });
      check(!geo.over, `${name} @${w}：页面不横向滚动`);
      check(geo.clipped === 0, `${name} @${w}：上手的按钮没有被裁掉`);
      for (const theme of o.themes ?? ["light", "dark"]) {
        await setDark(page, theme === "dark");
        if (o.scroll) await page.locator(o.scroll).last().scrollIntoViewIfNeeded().catch(() => {});
        await page.screenshot({ path: join(out, `${name}-${w}-${theme}.png`) });
      }
      await setDark(page, false);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  };
  const view = async (call) => (await call("/onboarding")).body;
  const until = async (fn, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await fn()) return true;
      await sleep(250);
    }
    check(false, "没等到：" + what);
    return false;
  };

  // =========================== A 所有者 ===========================
  const A = await open(ownerCookie);
  const p = A.page;
  const t0 = Date.now();
  await p.goto(base + "/#/");
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  const role = p.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await role.waitFor({ timeout: 15000 });
  check(/你好 Nathan，我是 Kumi/.test(await role.innerText()), "A1 第一次进来就是「开始使用 Kumi」：Kumi 先打招呼、问负责什么");
  check((await p.locator("h1, [data-conversation-title]").allInnerTexts()).some((x) => x.includes("开始使用 Kumi")) || (await p.title()).includes("开始使用 Kumi"), "A1 会话名「开始使用 Kumi」");
  check((await p.locator("aside, nav").getByText("开始使用 Kumi").count()) > 0, "A1 侧栏里有这段会话");
  await shot(p, "A1-认识你");
  // 键盘：Tab 到「广告投放」回车；新出来的那一条把焦点放到它的第一个按钮
  const ads = role.getByRole("button", { name: "广告投放" });
  await ads.focus();
  await p.keyboard.press("Enter");
  const connect = p.locator('[data-onboarding-step="connect"][data-onboarding-active]');
  await connect.waitFor({ timeout: 15000 });
  await sleep(300);
  const focused = await p.evaluate(() => document.activeElement?.textContent ?? "");
  check(/Meta/.test(focused), `A2 回车选了以后焦点到下一条的第一个按钮（${focused.trim().slice(0, 20)}）`);
  check((await connect.locator("[data-onboarding-reply]").innerText()) === "广告投放", "A2 选的那个显示成用户说的一句");
  await shot(p, "A2-接上数据", { scroll: '[data-onboarding-step="connect"]' });
  const mem = (await owner("/me/memory")).body.items.find((m) => m.structure?.role === "ads");
  check(!!mem && mem.category === "role", "A2「负责什么」存进了个人记忆（类别角色、结构 role = ads）");

  // 点 Meta：建好只读集成、打开填凭据的抽屉
  await connect.getByRole("button", { name: /Meta/ }).click();
  await p.waitForURL(/#\/connections/, { timeout: 15000 });
  await sleep(600);
  await shot(p, "A2-填凭据抽屉", { themes: ["light"] });
  const st = (await view(owner)).state;
  const integId = st.await?.integrationId;
  check(!!integId, "A2 点 Meta：服务端按内置只读模板建好集成、进入接入");
  // 等同在抽屉里填好令牌（假 Meta 的地址与令牌经接口填）
  const full = (await owner(`/resources/${integId}`)).body;
  await owner(`/resources/${integId}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, baseUrl: META.data.baseUrl } });
  const cred = await owner(`/integrations/${integId}/credentials`, "PUT", { scope: "workspace", credentials: JSON.parse(META.secret) });
  check(cred.body?.autoPublished === true, "A2 填好令牌、试调用通过就自动发布");
  await p.goBack();
  await p.waitForURL(/#\/c\//, { timeout: 15000 });
  const today = p.locator('[data-onboarding-step="today"][data-onboarding-active]');
  await today.waitFor({ timeout: 30000 });
  const t1 = Date.now();
  const answer = p.locator('[data-onboarding-step="answer"]');
  const at = await answer.innerText();
  check(/Meta 已连接 · 只读/.test(at), "A3 接好的平台写在答案上方");
  check(/花费/.test(at) && /ROAS/.test(at) && /秋季清仓 F/.test(at), "A3 第一个答案：上周花费、ROAS、最拖后腿的活动");
  check(/来源：/.test(at), "A3 写明出处");
  check(/等你处理/.test(await today.innerText()), "A3 「今天」与「等你处理」讲清楚");
  log(`  注册 → 第一个真实答案：${((t1 - t0) / 1000).toFixed(1)} 秒（走查里含构建好的服务与假平台）`);
  await shot(p, "A3-第一个答案", { scroll: '[data-onboarding-step="answer"]' });
  await shot(p, "A3-今天提醒", { scroll: '[data-onboarding-step="today"]' });

  // 中途打字：照常回答，步骤留着，输入框上方「接着做」
  const box = p.locator("[data-composer-root] textarea");
  await box.fill("Kumi 能做什么？");
  await box.press("Enter");
  await p.getByText("我能帮你问数", { exact: false }).waitFor({ timeout: 20000 });
  const resume = p.locator("[data-onboarding-resume]");
  await resume.waitFor({ timeout: 10000 });
  check(/以后不用你来问/.test(await resume.innerText()), "A3 中途问了别的：照常回答，输入框上方一行「接着做」");
  await shot(p, "A3-中途提问后接着做");
  await resume.getByRole("button", { name: "接着做" }).click();
  await until(async () => (await p.locator('[data-onboarding-step="today"]').count()) === 2 && (await resume.count()) === 0, "「接着做」把这一步再问一次");
  check((await p.locator('[data-onboarding-step="today"][data-onboarding-active]').count()) === 1, "A3「接着做」：这一步在会话最后再问一次，只有它能点");

  // 好，每天早上 09:00 → 建规则确认卡 → 确认
  await p.locator('[data-onboarding-step="today"][data-onboarding-active]').getByRole("button", { name: /好，每天早上 09:00/ }).click();
  const approval = p.locator("[data-approval]").last();
  await approval.waitFor({ timeout: 30000 });
  check(/ROAS/.test(await approval.innerText()), "A4 建规则走现有的确认卡（条件按角色定好）");
  await shot(p, "A4-规则确认卡", { scroll: "[data-approval]" });
  const buttons = approval.locator("[data-approval-bar] button");
  let clicked = false;
  for (let i = 0; i < (await buttons.count()); i++) {
    const tx = await buttons.nth(i).innerText();
    if (!/拒绝|取消|修改/.test(tx) && /建|允许|执行|确认|开始运行/.test(tx)) {
      await buttons.nth(i).click();
      clicked = true;
      break;
    }
  }
  check(clicked, "A4 点确认");
  const invite = p.locator('[data-onboarding-step="invite"][data-onboarding-active]');
  await invite.waitFor({ timeout: 30000 });
  check((await p.getByText("建好了：每天 09:00 检查", { exact: false }).count()) > 0, "A4 确认后固定的一句收尾（不经模型）");
  check(((await owner("/automations")).body?.items ?? (await owner("/automations")).body ?? []).length !== 0, "A4 规则出现在「自动化」里");
  await shot(p, "A5-叫上同事", { scroll: '[data-onboarding-step="invite"]' });
  await invite.getByRole("button", { name: "邀请同事" }).click();
  const drawer = p.getByRole("dialog");
  await drawer.waitFor({ timeout: 10000 });
  await drawer.locator('input[type="email"]').fill("teammate@example.test");
  await shot(p, "A5-邀请抽屉", { themes: ["light"] });
  await drawer.getByRole("button", { name: "生成邀请链接" }).click();
  await drawer.getByRole("button", { name: "完成" }).click();
  const closing = p.locator('[data-onboarding-step="closing"]');
  await closing.waitFor({ timeout: 15000 });
  check(/邀请链接生成好了/.test(await closing.innerText()), "A5 生成链接后收一句，上手走完");
  await shot(p, "A5-走完", { scroll: '[data-onboarding-step="closing"]' });
  // 再打开首页：不再跳
  await p.goto(base + "/#/");
  await p.reload();
  await sleep(1500);
  check(!/#\/c\//.test(p.url()), "A 走完后再打开首页：不再跳到上手");
  await A.ctx.close();

  // =========================== B 被邀请的成员 ===========================
  const joinAs = async (role, label) => {
    const inv = await owner("/members", "POST", { email: `${role}-${Date.now()}@example.test`, role });
    if (inv.status !== 200) throw new Error("邀请失败：" + inv.text);
    const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
    const r = await api("", `/invites/${token}/accept`, "POST", { name: label, password: PASSWORD });
    if (r.status !== 200) throw new Error("接受邀请失败：" + r.text);
    return r.headers.get("set-cookie").split(";")[0];
  };
  const memberCookie = await joinAs("member", "小林");
  const B = await open(memberCookie);
  const q = B.page;
  await q.goto(base + "/#/");
  await q.waitForURL(/#\/c\//, { timeout: 15000 });
  const welcome = q.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await welcome.waitFor({ timeout: 15000 });
  check(/Nathan 已经接好了 Meta/.test(await welcome.innerText()), "B1 欢迎：写明谁接好了哪些数据");
  check((await welcome.getByRole("button", { name: "管团队、看全局" }).count()) === 0, "B1 被邀请的人不列「管团队」");
  await shot(q, "B1-欢迎");
  await welcome.getByRole("button", { name: "广告投放" }).click();
  const tryNote = q.locator('[data-onboarding-step="try"][data-onboarding-active]');
  await tryNote.waitFor({ timeout: 15000 });
  const rules = await q.locator('[data-onboarding-step="rules"]').innerText();
  check(/平台口径/.test(rules) && /看完整口径/.test(rules), "B2 团队口径（最多 3 条）+「看完整口径」");
  check((await tryNote.locator("[data-onboarding-controls] button").count()) === 4, "B3 试一个：三个问题 +「以后再说」");
  await shot(q, "B2-规矩与试一个", { scroll: '[data-onboarding-step="try"]' });
  await tryNote.getByRole("button", { name: /ROAS 最低/ }).click();
  const needs = q.locator('[data-onboarding-step="needs"]');
  await needs.waitFor({ timeout: 30000 });
  check(/等你处理/.test(await needs.innerText()), "B4 点一个问题得到答案后：需要你的时候（等你处理、今天）");
  await shot(q, "B4-需要你的时候", { scroll: '[data-onboarding-step="needs"]' });
  await B.ctx.close();

  // =========================== V 查看者 ===========================
  const viewerCookie = await joinAs("viewer", "Aki");
  const V = await open(viewerCookie);
  const v = V.page;
  await v.goto(base + "/#/");
  await v.waitForURL(/#\/c\//, { timeout: 15000 });
  const vrole = v.locator('[data-onboarding-step="role"][data-onboarding-active]');
  await vrole.waitFor({ timeout: 15000 });
  check(/你是查看者/.test(await vrole.innerText()), "V1 查看者：欢迎里说清能看什么、不能提问");
  await vrole.getByRole("button", { name: "直接开始" }).click();
  await v.locator('[data-onboarding-step="needs"]').waitFor({ timeout: 15000 });
  const steps = await v.locator("[data-onboarding-step]").evaluateAll((els) => els.map((e) => e.getAttribute("data-onboarding-step")));
  check(JSON.stringify(steps) === JSON.stringify(["role", "rules", "needs"]), `V 查看者只走欢迎、团队口径、需要你的时候（${steps.join(",")}）`);
  await shot(v, "V-查看者", { scroll: '[data-onboarding-step="needs"]' });
  await V.ctx.close();

  // =========================== L 英文、日文 ===========================
  for (const [lang, locale] of [["en", "en-US"], ["ja", "ja-JP"]]) {
    const w = await owner("/workspaces", "POST", { name: `Walk ${lang}` }, { "x-locale": lang });
    const wid = w.body.id ?? w.body.workspace?.id;
    const L = await open(ownerCookie, { ws: wid, uiLocale: lang, locale });
    const lp = L.page;
    await lp.goto(base + "/#/");
    await lp.waitForURL(/#\/c\//, { timeout: 15000 });
    const r1 = lp.locator('[data-onboarding-step="role"][data-onboarding-active]');
    await r1.waitFor({ timeout: 15000 });
    const text = await r1.innerText();
    check(lang === "en" ? /I'm Kumi/.test(text) : /Kumi です/.test(text), `L ${lang}：上手按界面语言写`);
    check(!/[一-鿿]{3,}/.test(lang === "en" ? text : ""), `L ${lang}：没有残留中文`);
    await shot(lp, `L-${lang}-认识你`, { themes: ["light"] });
    await r1.locator("[data-onboarding-controls] button").first().click();
    await lp.locator('[data-onboarding-step="connect"][data-onboarding-active]').waitFor({ timeout: 15000 });
    await shot(lp, `L-${lang}-接上数据`, { themes: ["light"], scroll: '[data-onboarding-step="connect"]' });
    await L.ctx.close();
  }
} catch (e) {
  errors.push("[中断] " + (e instanceof Error ? e.stack : String(e)));
} finally {
  await browser?.close().catch(() => {});
  server.kill();
  await fake.close();
  await model.close();
}
writeFileSync(join(out, "..", "walk-result.json"), JSON.stringify({ passed, errors }, null, 2));
log(`通过 ${passed.length} 项，失败 ${errors.length} 项`);
for (const e of errors) log("✖ " + e);
process.exit(errors.length ? 1 : 0);
