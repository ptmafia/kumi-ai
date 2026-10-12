// 主管评审走查（本体 P1 N4）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假模型，在真实界面上走一遍并截图：
//   1. 发布一个小公共本体：营销活动 + 动作「调整预算」（预算调到 1 万以上时先请主管评审，评审人是王主管）；邀请王主管；Agent 绑定这个动作；
//   2. 发起人说「把双 11 预算调到 2 万」→ 不出确认卡，会话里是只读的「交给主管评审」卡片 + 评审中状态条；
//   3. 王主管打开评审单：卡片只读、只有「通过 / 退回」→ 通过；
//   4. 发起人的会话：评审结论写回（已执行），对象预算变成 2 万；铃铛通知；
//   5. 动作页签：评审的句子；en / ja：会话里的卡片与评审结论，英文里除用户内容外没有汉字。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、对话框在视口里、按钮看得见。
// 用法：npm run build && node --import tsx scripts/ontology-action-review-walkthrough.mjs（环境变量：CHROME_PATH、REVIEW_WALK_OUT）
import { spawn } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.REVIEW_WALK_OUT || join("/tmp/kumi-action-review-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const BOSS_EMAIL = "boss@example.com";
const core = {
  types: [
    {
      name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "活动编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "活动名称" },
        { name: "budget", title: "预算", type: "currency", currency: "CNY", description: "这次活动批下来的预算" },
      ],
    },
  ],
  links: [],
  constraints: [],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [
    {
      name: "set_budget", title: "调整预算", on: "initiative", kind: "internal", op: "update", description: "改一次营销活动的预算",
      parameters: { type: "object", properties: { amount: { type: "number", title: "新预算" } }, required: ["amount"] },
      effects: [{ set: { budget: "{{params.amount}}" } }],
      review: { when: "params.amount > 10000", note: "预算调到 1 万以上时先请主管评审", reviewers: [BOSS_EMAIL] },
    },
  ],
};

// ---- 假模型：用户说「[评审]」时调整预算 ----
let OID = "";
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool").length;
  if (!(j.tools ?? []).length) return { text: "调整预算" };
  if (user.includes("[评审]")) {
    if (results === 0) return { calls: [{ id: "call_budget", name: "onto_set_budget", args: { object: OID, params: { amount: 20000 } } }] };
    return { text: "已提交王主管评审，通过后会自动执行，结果写回这个会话。" };
  }
  return { text: "好的。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    const step = decide(j);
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-reviewwalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "review-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: modelBase } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));
const { analystId } = JSON.parse(prep.o.trim().split("\n").at(-1));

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
let shots = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const bossCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  let page = await ownerCtx.newPage();
  const bossPage = await bossCtx.newPage();
  let LANG = "zh";
  for (const p of [page, bossPage]) {
    p.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
    p.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console] ${m.text().split("\n")[0]}`));
  }
  const api = (pg, method, path, body) =>
    pg.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const shot = async (pg, name) => pg.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  const geometry = async (pg, label, visible) => {
    const g = await pg.evaluate((sel) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const overflow = document.documentElement.scrollWidth > vw + 1;
      const dlg = document.querySelector('[role="dialog"]');
      const r = dlg?.getBoundingClientRect();
      const cards = [...document.querySelectorAll('[data-card="ontology_action"], [data-review-page]')];
      const wide = cards.flatMap((l) => [...l.querySelectorAll("*")].filter((e) => e.getBoundingClientRect().right > Math.min(vw, l.getBoundingClientRect().right) + 1 && !e.closest("[class*=overflow-auto]"))).length;
      let btn = null;
      if (sel) {
        const b = document.querySelector(sel);
        if (b) {
          b.scrollIntoView({ block: "nearest" });
          const br = b.getBoundingClientRect();
          const top = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
          btn = { bottom: br.bottom, right: br.right, covered: !!top && !b.contains(top) && !top.contains(b) };
        } else btn = { missing: true };
      }
      return { vw, vh, overflow, dialog: r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null, wide, btn };
    }, visible ?? null);
    if (g.overflow) errors.push(`[${LANG} ${label}] 页面横向溢出`);
    if (g.dialog && (g.dialog.left < -1 || g.dialog.right > g.vw + 1 || g.dialog.top < -1 || g.dialog.bottom > g.vh + 1)) errors.push(`[${LANG} ${label}] 对话框超出视口 ${JSON.stringify(g.dialog)}`);
    if (g.wide) errors.push(`[${LANG} ${label}] 卡片里有 ${g.wide} 个元素超出右边`);
    if (g.btn?.missing) errors.push(`[${LANG} ${label}] 找不到 ${visible}`);
    else if (g.btn && (g.btn.bottom > g.vh + 1 || g.btn.right > g.vw + 1 || g.btn.covered)) errors.push(`[${LANG} ${label}] ${visible} 看不见 ${JSON.stringify(g.btn)}`);
  };
  const allViewports = async (pg, name, visible) => {
    for (const v of VIEWPORTS) {
      await pg.setViewportSize({ width: v.width, height: v.height });
      await pg.waitForTimeout(300);
      await geometry(pg, `${name} ${v.name}`, visible);
      await shot(pg, `${name}-${v.name}`);
    }
    await pg.setViewportSize({ width: 1280, height: 800 });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}`);
      await shot(page, name + "-失败").catch(() => {});
    }
  };
  const hanOutsideUser = (pg, sel) =>
    pg.evaluate((sel) => {
      const bad = [];
      for (const root of document.querySelectorAll(sel)) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/[一-鿿]/.test(n.textContent.replace(/[“"「][^”"」]*[”"」]/g, "")) && !n.parentElement.closest("[data-user-content], [data-review-outcome], h3, td, th")) bad.push(n.textContent.trim());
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

  await login(page, EMAIL, PASSWORD);
  let sessionId = "";
  let reviewId = "";
  await step("01 准备：发布公共本体、邀请王主管、Agent 绑定动作", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await api(page, "GET", "/ontology/core");
    const r = await api(page, "PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api(page, "POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    const coreId = (await api(page, "GET", "/ontology/core")).body.id;
    const o = await api(page, "POST", "/ontology/objects/initiative", { value: { code: "d11", name: "双 11", budget: 5000 } });
    if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
    OID = o.body.object?._oid ?? o.body._oid;
    const inv = await api(page, "POST", "/members", { email: BOSS_EMAIL, role: "editor" });
    if (inv.status >= 300) throw new Error("邀请失败 " + JSON.stringify(inv.body));
    const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
    const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "王主管", password: "boss-walk-pass-1" }) });
    if (acc.status !== 200) throw new Error("接受邀请失败 " + (await acc.text()));
    const a = (await api(page, "GET", `/resources/${analystId}`)).body;
    const pr = (await api(page, "GET", "/bootstrap")).body.resources.find((x) => x.kind === "provider");
    const u = await api(page, "PUT", `/resources/${analystId}`, { kind: "agent", name: a.name, data: { ...a.data, providerId: pr.id, model: "fake-ontology", ontology: { ids: [coreId], actions: ["set_budget"] } } });
    if (u.status >= 300) throw new Error("改 Agent 失败 " + JSON.stringify(u.body));
    const s = await api(page, "POST", "/sessions", { agentId: analystId });
    sessionId = s.body.id;
    const run = await api(page, "POST", `/sessions/${sessionId}/runs`, { input: "[评审] 把双 11 的预算调到 2 万" });
    if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
  });

  await step("02 会话：交给主管评审的卡片（没有确认卡）", async () => {
    await page.goto(base + `/#/c/${sessionId}`);
    await page.locator('[data-card="ontology_action"]').waitFor({ timeout: 20000 });
    if (await page.locator("[data-approval]").count()) errors.push("[02] 出了本人确认卡");
    const text = await page.locator('[data-card="ontology_action"]').innerText();
    for (const want of ["预算调到 1 万以上时先请主管评审", "王主管", "发起人的账号和授权", "20000"]) if (!text.replace(/[,，]/g, "").includes(want)) errors.push(`[02] 卡片里没有「${want}」`);
    await page.waitForTimeout(1500);
    await allViewports(page, "02-会话-交给主管评审");
    reviewId = (await api(page, "GET", `/sessions/${sessionId}/reviews`)).body.reviews[0]?.id;
    if (!reviewId) throw new Error("没有评审单");
  });

  await step("03 王主管的评审单：只读卡片、只有通过 / 退回", async () => {
    await login(bossPage, BOSS_EMAIL, "boss-walk-pass-1");
    await bossPage.goto(base + `/#/reviews/${reviewId}`);
    await bossPage.locator("[data-review-page]").waitFor({ timeout: 15000 });
    const seg = await bossPage.locator('[data-review-item="overall"] [role="radio"], [data-review-item="overall"] button').allInnerTexts();
    if (seg.some((x) => x.includes("弃权"))) errors.push("[03] 评审人还能弃权");
    await allViewports(bossPage, "03-评审单", 'button[type="submit"]');
    await bossPage.locator('[data-review-item="overall"]').getByText("通过", { exact: true }).click();
    await bossPage.locator('button[type="submit"]').click();
    await bossPage.locator("[data-review-outcome]").waitFor({ timeout: 15000 });
    await allViewports(bossPage, "04-评审单-已通过已执行");
  });

  await step("04 发起人：会话里写回结果、预算已改、铃铛", async () => {
    await page.goto(base + `/#/c/${sessionId}`);
    await page.reload();
    await page.locator('[data-review-outcome="done"]').waitFor({ timeout: 20000 });
    await page.locator('[data-review-outcome="done"]').scrollIntoViewIfNeeded();
    await allViewports(page, "05-会话-评审结论已执行");
    const obj = await api(page, "GET", "/ontology/objects/initiative");
    if (obj.body.rows?.[0]?.budget !== 20000) errors.push(`[04] 预算没改成：${JSON.stringify(obj.body.rows?.[0])}`);
    const n = await api(page, "GET", "/notifications");
    if (!JSON.stringify(n.body).includes('"outcome":"done"')) errors.push("[04] 没有带结果的通知");
  });

  await step("05 动作页签：评审的句子", async () => {
    await page.goto(base + "/#/ontology/core?tab=actions");
    await page.locator('[data-ontology-action-sentence="review"]').waitFor({ timeout: 15000 });
    await allViewports(page, "06-动作页签");
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 会话里的卡片与结论`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + `/#/c/${sessionId}`);
      await page.reload();
      await page.locator('[data-card="ontology_action"]').waitFor({ timeout: 20000 });
      if (lang === "en") {
        const han = await hanOutsideUser(page, '[data-card="ontology_action"], [data-review-result]');
        if (han.length) errors.push(`[en] 卡片或结论里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "07-会话");
    });
  }
} finally {
  await browser?.close();
  // 正常停机（SIGTERM）：会话里有等确认的运行也要在宽限期内退出（排空不等「只在等人」的运行），不强杀
  const t0 = Date.now();
  const exited = server.exitCode !== null ? Promise.resolve() : new Promise((r) => server.once("exit", r));
  server.kill();
  const late = await Promise.race([exited.then(() => false), new Promise((r) => setTimeout(() => r(true), 30_000))]);
  if (late) {
    errors.push("服务收到 SIGTERM 后 30 秒还没退出（停机排空卡住）");
    server.kill("SIGKILL"); // 只在已经判定失败时收尾，免得脚本挂住
  }
  else console.log(`服务已停机（${Date.now() - t0}ms）`);
  model.close();
}
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, errors }, null, 2));
console.log(`截图 ${shots} 张：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.join("\n"));
  process.exit(1);
}
console.log("走查通过");
