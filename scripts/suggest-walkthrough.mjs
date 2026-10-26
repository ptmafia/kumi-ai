// 缺什么自己提走查（设计 docs/superpowers/specs/2026-10-26-g-design.md）：
// 生产构建 + 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1 + 假 Meta / Shopify / Google Ads + 脚本化假模型。
//   S1 成员小林问「上周 Google Ads 和 Meta 哪个 ROAS 高」（小王两天前也问过）：回答下面「已提给 Nathan：这周第 2 次有人碰到…」；
//   S2 所有者说「要是每周一都能自动发我就好了」：回答下面「已放进「等你处理」· 现在补上」；键盘 Tab 到「现在补上」；
//   S3 点「现在补上」：建自动化、先跑一次 → 「已补上 · Nathan · 重新回答」；
//   S4 所有者在「等你处理」补上 Google Ads（接口）：搭建会话停在「去连接」；小林那边「正在补上…（Nathan）」；
//   S5 授权填好、自动发布 → 小林那边「已补上 · 重新回答」，点了把原问题再问一次；
//   S6 没建成（所有者）；S7 设置 → 个性化 → 不再提的建议；
//   中英日、1440 / 390、浅色；减少动态效果；每张截图量几何（不横向滚动、这一行在正文列内、按钮命中区 ≥ 32、文字不被裁）。
// 用法：npm run build && node --import tsx scripts/suggest-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、G_WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/g）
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
const out = process.env.G_WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/g");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fake = await startFakePlatforms();
const model = await startScriptedModel();
const call = (id, name, args) => ({ calls: [{ id, name, args }] });
let reanswered = false;
model.setScript("suggest-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "投放问答" };
  const q = stripReminder(i.lastUser);
  const n = i.toolResults.length;
  if (/每周一都能自动发我/.test(q)) {
    if (n === 0) return call("g_rep", "report_ontology_gap", { kind: "report", term: "各渠道周对比", expected: "每周一看各渠道花费、ROAS 与上周比", wish: true });
    return { text: "上周 Meta 花了 $5,200，ROAS 2.40；Shopify 那边带来 $18,400 销售额，和前一周差不多。" };
  }
  if (/Weekly report|wish/i.test(q)) return { text: "ok" };
  if (/^整理「/.test(q) || /Put together|をまとめて/.test(q)) return { text: "**各渠道周对比 · 10/19–10/25**\n\n- Meta：花费 $5,200，ROAS 2.40（上周 2.31）\n- Google Ads：花费 $1,850，ROAS 1.62\n\n变化最大的是 Meta 的「秋冬新品种草」，ROAS 从 1.9 升到 2.6。" };
  if (/Google Ads 和 Meta 哪个 ROAS 高|Google Ads or Meta|Google Ads と Meta/.test(q)) {
    if (reanswered) return { text: "Meta 高：上周 Meta 2.40，Google Ads 1.62。Google Ads 花了 $1,850，带来 $3,000，主要拖累是「秋冬拉新」这一个活动（ROAS 0.9）。" };
    return { text: "上周 Meta 的 ROAS 是 2.40（花费 $5,200，带来销售额 $12,480）。Google Ads 还没接上，这部分答不了，没法比。" };
  }
  return { text: "好的。" };
});

// ---- 起服务 -------------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-gwalk-"));
const EMAIL = "nathan@kumi-walk.test";
const PASSWORD = "g-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", ONTOLOGY_LIVE_CACHE_TTL_MS: "0", KUMI_MEMORY_CONSOLIDATION: "off" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/suggest-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: model.base, WALK_INTEGRATIONS: JSON.stringify(fake.integrations()), WALK_META_ACCOUNT: FAKE_IDS.metaAccount } });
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

const loginAs = async (email) => {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: PASSWORD }) });
  if (!r.ok) throw new Error("登录失败 " + email + " " + (await r.text()));
  const [name, value] = r.headers.get("set-cookie").split(";")[0].split("=");
  const api = async (method, path, body) => {
    const x = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie: `${name}=${value}`, "x-workspace-id": setup.workspaceId }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await x.text();
    if (x.status >= 400) throw new Error(`${method} ${path} ${x.status} ${text.slice(0, 600)}`);
    return text ? JSON.parse(text) : null;
  };
  return { cookie: { name, value }, api };
};
const owner = await loginAs(EMAIL);
const lin = await loginAs(setup.members[0].email);
const waitRun = async (who, runId, ms = 90000) => {
  for (let k = 0; k < ms / 250; k++) {
    const s = (await who.api("GET", `/runs/${runId}`)).status;
    if (!["queued", "running", "awaiting_approval"].includes(s)) return s;
    await sleep(250);
  }
  throw new Error("运行没结束：" + runId);
};
const say = async (who, sid, input) => {
  const r = await who.api("POST", `/sessions/${sid}/runs`, { input });
  await waitRun(who, r.runId);
  await sleep(300);
  return r.runId;
};
const newSession = async (who) => (await who.api("POST", "/sessions", {})).id;

const errors = [];
const shots = [];
let browser;
try {
  // 会话：小林问 Google Ads（第 2 个人）；Nathan 想每周一收到
  const sidLin = await newSession(lin);
  await say(lin, sidLin, "上周 Google Ads 和 Meta 哪个 ROAS 高？");
  const sidOwn = await newSession(owner);
  await say(owner, sidOwn, "上周各渠道的花费对比一下，要是每周一都能自动发我就好了");
  // 没建成的样子（所有者的另一个会话：技能补到一半出错）
  const sidFail = await newSession(owner);
  const failRun = await say(owner, sidFail, "好的");
  {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dataDir, "kumi.sqlite"));
    const now = Date.now();
    db.prepare(`INSERT INTO suggestions (id, workspaceId, kind, key, term, detail, wishedBy, status, until, since, fillSessionId, receiptId, decidedBy, decidedAt, doneAt, result, firstSeenAt, lastSeenAt) VALUES (?, ?, 'skill', '周报整理', '周报整理', '{}', ?, 'failed', NULL, ?, ?, NULL, ?, ?, NULL, ?, ?, ?)`).run(
      "sg_walk_fail", setup.workspaceId, setup.userId, now, sidFail, setup.userId, now, JSON.stringify({ reason: { m: "没建成：搭建会话里那一轮出错了，在会话里看原因" } }), now, now,
    );
    db.prepare(`INSERT INTO suggestion_hits (id, workspaceId, suggestionId, sessionId, runId, userId, at) VALUES ('sgh_walk_fail', ?, 'sg_walk_fail', ?, ?, ?, ?)`).run(setup.workspaceId, sidFail, failRun, setup.userId, now);
    // 不再提的一条（个性化里恢复）
    db.prepare(`INSERT INTO suggestions (id, workspaceId, kind, key, term, detail, wishedBy, status, until, since, fillSessionId, receiptId, decidedBy, decidedAt, doneAt, result, firstSeenAt, lastSeenAt) VALUES ('sg_walk_muted', ?, 'dashboard', '素材点击率', '素材点击率', '{}', NULL, 'muted', NULL, ?, NULL, NULL, ?, ?, NULL, NULL, ?, ?)`).run(setup.workspaceId, now, setup.userId, now - 86_400_000, now, now);
    db.close();
  }

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mkPage = async (who, reduced = false) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", deviceScaleFactor: 2, colorScheme: "light", ...(reduced ? { reducedMotion: "reduce" } : {}) });
    await ctx.addCookies([{ name: who.cookie.name, value: who.cookie.value, url: base }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    page.on("console", (m) => m.type() === "error" && !/status of (401|404)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
    await page.goto(base);
    await page.evaluate((ws) => localStorage.setItem("kumi-workspace", ws), setup.workspaceId);
    return page;
  };
  const P = { owner: await mkPage(owner), lin: await mkPage(lin) };
  const setLang = async (l) => {
    for (const [k, who] of [["owner", owner], ["lin", lin]]) {
      await P[k].evaluate((l) => localStorage.setItem("kumi-locale", l), l);
      await who.api("PATCH", "/auth/locale", { locale: l });
    }
  };
  const open = async (page, sid, w, h = 900) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${base}/#/c/${sid}`);
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 20000 });
    await sleep(700);
  };
  const shot = async (page, name, el) => {
    const file = join(out, `${String(shots.length + 1).padStart(2, "0")}-${name}.png`);
    if (el) {
      await el.scrollIntoViewIfNeeded();
      await sleep(200);
      const box = await el.boundingBox();
      const vp = page.viewportSize();
      const clip = { x: 0, y: Math.max(0, box.y - 260), width: vp.width, height: Math.min(vp.height - Math.max(0, box.y - 260), box.height + 360) };
      await page.screenshot({ path: file, clip });
    } else await page.screenshot({ path: file, fullPage: false });
    shots.push(file);
  };
  const geom = async (page, label) => {
    const bad = await page.evaluate(geometry);
    const mine = await page.evaluate(() => {
      const out = [];
      const col = document.querySelector("[data-transcript]")?.getBoundingClientRect();
      for (const el of document.querySelectorAll("[data-suggestion-line]")) {
        const r = el.getBoundingClientRect();
        if (col && r.width && (r.left < col.left - 1 || r.right > col.right + 1)) out.push(`这一行出了正文列（${Math.round(r.left)}–${Math.round(r.right)} / ${Math.round(col.left)}–${Math.round(col.right)}）`);
        if (el.scrollWidth > el.clientWidth + 1) out.push(`这一行横向溢出 ${el.scrollWidth}>${el.clientWidth}`);
      }
      for (const b of document.querySelectorAll("[data-suggestion-line] button, [data-muted-suggestion] button")) {
        const r = b.getBoundingClientRect();
        if (!r.width) continue;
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
  const step = async (name, page, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${String(e.message ?? e).split("\n")[0]}`);
      await page.screenshot({ path: join(out, `fail-${name.replace(/[ /]/g, "_")}.png`) }).catch(() => {});
    }
  };
  const line = (page, state) => page.locator(`[data-suggestion-line="${state}"]`).last();
  const T = {
    zh: { proposedLin: "已提给 Nathan（这周第 2 次有人问到）", proposedOwn: "已放进「等你处理」", fill: "现在补上", building: "正在补上", done: "已补上", re: "再答一次", muted: "不再提的建议", failed: "没建成", offer: "你要做的" },
    en: { proposedLin: "Asked Nathan (request #2 this week)", proposedOwn: "added to Waiting for you", fill: "Set it up now", building: "setting up", done: "is ready", re: "Answer again", muted: "Suggestions you turned off", failed: "Couldn't set", offer: "What you do" },
    ja: { proposedLin: "Nathan さんに依頼しました", proposedOwn: "「対応待ち」に入れました", fill: "今すぐ設定", building: "準備しています", done: "準備ができました", re: "もう一度回答", muted: "提案しないことにした項目", failed: "設定できませんでした", offer: "やること" },
  };


  // ---------------- 「已提」：三语 × 两宽（成员、所有者），没建成（所有者） ----------------
  for (const lang of ["zh", "en", "ja"]) {
    await setLang(lang);
    for (const width of [1440, 390]) {
      await step(`S1 成员已提 ${lang} ${width}`, P.lin, async () => {
        await open(P.lin, sidLin, width);
        const l = line(P.lin, "proposed");
        await l.waitFor({ timeout: 15000 });
        const txt = await l.innerText();
        if (!txt.includes(T[lang].proposedLin)) throw new Error("成员那一行不对：" + txt);
        if (await l.locator("button").count()) throw new Error("成员不该有按钮");
        await geom(P.lin, `S1 ${lang} ${width}`);
        await shot(P.lin, `成员-已提给所有者-${lang}-${width}`, l);
      });
      await step(`S2 所有者已提 ${lang} ${width}`, P.owner, async () => {
        await open(P.owner, sidOwn, width);
        const l = line(P.owner, "proposed");
        await l.waitFor({ timeout: 15000 });
        const txt = await l.innerText();
        if (!txt.includes(T[lang].proposedOwn) || !txt.includes(T[lang].fill)) throw new Error("所有者那一行不对：" + txt);
        await geom(P.owner, `S2 ${lang} ${width}`);
        await shot(P.owner, `所有者-已放进等你处理-${lang}-${width}`, l);
        await l.locator("[data-suggestion-fill]").click();
        const panel = l.locator("[data-suggestion-offer]");
        await panel.waitFor({ timeout: 5000 });
        if (!(await panel.innerText()).includes(T[lang].offer)) throw new Error("展开的三行不对：" + (await panel.innerText()));
        await geom(P.owner, `S2 展开 ${lang} ${width}`);
        await shot(P.owner, `所有者-现在补上展开三行-${lang}-${width}`, l);
        await l.locator("[data-suggestion-collapse]").click();
      });
      await step(`S6 没建成 ${lang} ${width}`, P.owner, async () => {
        await open(P.owner, sidFail, width);
        const l = line(P.owner, "failed");
        await l.waitFor({ timeout: 15000 });
        if (!(await l.innerText()).includes(T[lang].failed)) throw new Error("没建成那一行不对：" + (await l.innerText()));
        await geom(P.owner, `S6 ${lang} ${width}`);
        await shot(P.owner, `所有者-没建成-${lang}-${width}`, l);
      });
      await step(`S7 不再提的建议 ${lang} ${width}`, P.owner, async () => {
        await P.owner.setViewportSize({ width, height: 900 });
        await P.owner.goto(`${base}/#/settings/personalization`);
        await P.owner.reload();
        const sec = P.owner.locator("section[aria-labelledby='muted-suggestions']");
        await sec.waitFor({ timeout: 15000 });
        if (!(await sec.innerText()).includes(T[lang].muted)) throw new Error("个性化里没有不再提的建议");
        const over = await P.owner.evaluate(() => document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth);
        if (over > 1) errors.push(`[S7 ${lang} ${width}] 页面横向滚动 ${over}`);
        await shot(P.owner, `个性化-不再提的建议-${lang}-${width}`, sec);
      });
    }
  }
  await setLang("zh");

  // ---------------- 键盘：Tab 到「现在补上」，Enter 拍板；减少动态效果下同一行 ----------------
  await step("S2 键盘与减少动态效果", P.owner, async () => {
    const reduced = P.owner;
    await reduced.emulateMedia({ reducedMotion: "reduce" });
    await open(reduced, sidOwn, 1440);
    const btn = line(reduced, "proposed").locator("[data-suggestion-fill]");
    await btn.focus();
    await reduced.keyboard.press("Tab");
    await reduced.keyboard.press("Shift+Tab");
    const ring = await btn.evaluate((b) => getComputedStyle(b).outlineStyle);
    if (!ring || ring === "none") throw new Error("「现在补上」聚焦时没有焦点环");
    await shot(reduced, "所有者-键盘聚焦现在补上-减少动态效果", line(reduced, "proposed"));
    await reduced.keyboard.press("Enter");
    const confirm = line(reduced, "proposed").locator("[data-suggestion-confirm]");
    await confirm.waitFor({ timeout: 5000 });
    await confirm.focus();
    await shot(reduced, "所有者-键盘展开后聚焦补上", line(reduced, "proposed"));
    const anim = await reduced.evaluate(() => [...document.querySelectorAll("[data-suggestion-lines]")].map((x) => getComputedStyle(x).animationName));
    if (anim.some((a) => a && a !== "none")) throw new Error("减少动态效果时仍有动画：" + anim.join(","));
    await reduced.keyboard.press("Enter");
    await reduced.locator("[data-sonner-toast]").first().waitFor({ timeout: 15000 });
    await shot(reduced, "所有者-补上之后的提示");
    await reduced.emulateMedia({ reducedMotion: "no-preference" });
  });

  // ---------------- 补上：自动化先跑一次 → 已补上 · 重新回答 ----------------
  await step("S3 定时报告已补上", P.owner, async () => {
    for (let k = 0; k < 120; k++) {
      await owner.api("GET", "/decisions");
      const d = await owner.api("GET", `/sessions/${sidOwn}`);
      if (d.runs.some((r) => (r.suggestions ?? []).some((s) => s.state === "done"))) break;
      await sleep(500);
    }
    for (const width of [1440, 390]) {
      await open(P.owner, sidOwn, width);
      const l = line(P.owner, "done");
      await l.waitFor({ timeout: 15000 });
      const txt = await l.innerText();
      if (!txt.includes("已补上") || !txt.includes("看自动化")) throw new Error("已补上那一行不对：" + txt);
      await geom(P.owner, `S3 ${width}`);
      await shot(P.owner, `所有者-定时报告已补上-${width}`, l);
    }
  });

  // ---------------- 补上 Google Ads：搭建会话停在「去连接」；小林那边「正在补上」 ----------------
  let fillSid = "";
  await step("S4 补上 Google Ads", P.owner, async () => {
    const desk = await owner.api("GET", "/decisions");
    const item = desk.items.find((x) => x.kind === "suggestion" && /Google Ads/.test(JSON.stringify(x.title)));
    if (!item) throw new Error("「等你处理」里没有补上 Google Ads：" + JSON.stringify(desk.items.map((x) => x.title)));
    writeFileSync(join(out, "decision-item-google-ads.json"), JSON.stringify(item, null, 2));
    const r = await owner.api("POST", "/decisions/decide", { itemId: item.id, actionId: "fill" });
    writeFileSync(join(out, "decision-receipt-google-ads.json"), JSON.stringify(r, null, 2));
    fillSid = r.link.sessionId;
    for (let k = 0; k < 80; k++) {
      const s = await owner.api("GET", `/sessions/${fillSid}`);
      if (!s.session.activeRun && s.runs.length) break;
      await sleep(250);
    }
    await open(P.owner, fillSid, 1440);
    await sleep(800);
    await shot(P.owner, "所有者-补上GoogleAds-搭建会话停在去连接");
    await open(P.lin, sidLin, 1440);
    const l = line(P.lin, "building");
    await l.waitFor({ timeout: 15000 });
    if (!(await l.innerText()).includes("（Nathan 同意的）")) throw new Error("小林那边没写谁同意的：" + (await l.innerText()));
    if (await l.locator("[data-suggestion-open]").count()) throw new Error("成员不该看到搭建会话入口");
    await geom(P.lin, "S4");
    await shot(P.lin, "成员-正在补上", l);
  });

  // ---------------- 授权填好、自动发布 → 小林那边已补上 · 重新回答 ----------------
  await step("S5 已补上 · 重新回答", P.lin, async () => {
    const g = fake.integrations().google_ads;
    const cur = await owner.api("GET", `/resources/${setup.googleAdsId}`);
    await owner.api("PUT", `/resources/${setup.googleAdsId}`, { kind: "integration", name: cur.name, data: { ...g.data, status: "draft" } });
    const cred = await owner.api("PUT", `/integrations/${setup.googleAdsId}/credentials`, { scope: "workspace", credentials: JSON.parse(g.secret) });
    if (!cred.autoPublished) throw new Error("没有自动发布：" + JSON.stringify(cred).slice(0, 300));
    for (const lang of ["zh", "en", "ja"]) {
      await setLang(lang);
      for (const width of [1440, 390]) {
        await open(P.lin, sidLin, width);
        const l = line(P.lin, "done");
        await l.waitFor({ timeout: 15000 });
        const txt = await l.innerText();
        if (!txt.includes(T[lang].done) || !txt.includes(T[lang].re)) throw new Error("已补上那一行不对：" + txt);
        await geom(P.lin, `S5 ${lang} ${width}`);
        await shot(P.lin, `成员-已补上-重新回答-${lang}-${width}`, l);
      }
    }
    await setLang("zh");
    await open(P.lin, sidLin, 1440);
    reanswered = true;
    await line(P.lin, "done").locator("[data-suggestion-reanswer]").click();
    for (let k = 0; k < 120; k++) {
      const d = await lin.api("GET", `/sessions/${sidLin}`);
      if (d.runs.length >= 2 && !d.session.activeRun) break;
      await sleep(250);
    }
    await open(P.lin, sidLin, 1440);
    await sleep(800);
    await shot(P.lin, "成员-重新回答之后");
  });

  // 「等你处理」那一条的数据（d 流的页面按契约渲染）：存下来给验收页
  const finalDesk = await owner.api("GET", "/decisions");
  writeFileSync(join(out, "decision-desk-after.json"), JSON.stringify(finalDesk, null, 2));
} finally {
  await browser?.close().catch(() => {});
  server.kill("SIGTERM");
  await model.close?.();
  await fake.close?.();
  rmSync(dataDir, { recursive: true, force: true });
}
writeFileSync(join(out, "notes.txt"), [`截图 ${shots.length} 张`, ...errors].join("\n"));
console.log(`截图 ${shots.length} 张 → ${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
process.exit(0);
