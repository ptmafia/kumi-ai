// 负责人走查（本体 P1 N2）：生产构建 + 本体走查的准备脚本（ontology-walk-setup.ts）+ 假模型，在真实界面上走一遍并截图：
//   1. 发布一个小公共本体：营销活动（负责人看「负责人」这一项）+ 素材（跟着所属营销活动；名称以 JP_ 开头的归 Yuki）；邀请成员 Yuki；
//   2. 对象页签：营销活动筛选栏有「只看我负责的」，点了只剩自己负责的；素材表格补「负责人」一列；没有负责人的类型没有这个开关；
//   3. 对象抽屉：「负责人」一行（名字 · 跟着所属营销活动 / 按负责人规则），点「更改」选成员；
//   4. 会话：Agent 说「日本市场的素材都归 Yuki 管」→ 本体变更确认卡写「名称以「JP_」开头的 1 个素材 → 负责人 Yuki」与「保存并生效」；
//   5. Yuki（成员）登录：没人负责的素材能「认领」，别人负责的没有按钮；
//   6. en / ja：抽屉与确认卡，英文里除用户内容外没有汉字。
// 每一步在 1280×800 / 1280×640 / 420 宽截图，检查不横向溢出、对话框在视口里、按钮看得见。
// 用法：npm run build && node --import tsx scripts/ontology-owners-walkthrough.mjs（环境变量：CHROME_PATH、OWNERS_WALK_OUT）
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
const out = process.env.OWNERS_WALK_OUT || join("/tmp/kumi-owners-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const YUKI_EMAIL = "yuki@example.com";
const core = {
  types: [
    {
      name: "initiative", title: "营销活动", description: "团队策划的一次营销活动，例如双 11", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "活动编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "活动名称" },
        { name: "owner", title: "负责人", type: "user", description: "这次活动由谁负责，默认是建它的人" },
      ],
      owner: { property: "owner" },
    },
    {
      name: "asset", title: "素材", description: "投放用的图片和视频", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "素材编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "素材名称" },
      ],
      owner: { from: "link.asset_initiative.owner" },
    },
    {
      name: "supplier", title: "供应商", description: "做素材的外部团队", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
      properties: [
        { name: "code", title: "编号", type: "identifier", description: "供应商编号" },
        { name: "name", title: "名称", type: "text", required: true, description: "供应商名称" },
      ],
    },
  ],
  links: [{ name: "asset_initiative", from: "asset", to: "initiative", title: "属于", inverseTitle: "包含", cardinality: "many_to_one", basis: "manual", description: "素材归到营销活动下面" }],
  constraints: [],
  guidance: [],
  measures: [],
  metrics: [],
  actions: [],
};

// ---- 假模型：用户说「[负责人]」时提一条负责人规则 ----
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const results = after.filter((m) => m.role === "tool").length;
  if (!(j.tools ?? []).length) return { text: "负责人" };
  if (user.includes("[负责人]")) {
    if (results === 0)
      return {
        calls: [
          {
            id: "call_owner",
            name: "propose_ontology_changes",
            args: { changes: [{ op: "update", kind: "owner", type: "asset", name: "asset", value: { from: "link.asset_initiative.owner", rules: [{ match: { property: "name", prefix: "JP_" }, user: "Yuki" }] } }], summary: "日本市场的素材归 Yuki 管" },
          },
        ],
      };
    return { text: "好了：名称以 JP_ 开头的素材归 Yuki 负责。" };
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
const dataDir = mkdtempSync(join(tmpdir(), "kumi-ownerswalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "owners-walk-pass-1";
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
  const yukiCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  let page = await ownerCtx.newPage();
  const yukiPage = await yukiCtx.newPage();
  let LANG = "zh";
  for (const p of [page, yukiPage]) {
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
      const cards = [...document.querySelectorAll('[data-ontology-changes], [data-ontology-object-drawer], [data-ontology-objects]')];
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
  const oids = {};
  await step("01 准备：发布公共本体、邀请 Yuki、建对象", async () => {
    await page.goto(base + "/#/ontology");
    await page.waitForTimeout(600);
    const cur = await api(page, "GET", "/ontology/core");
    const r = await api(page, "PUT", "/ontology/core/draft", { definition: core, expectedDraftHash: cur.body.data.draftHash });
    if (r.status >= 300) throw new Error("保存草稿失败 " + JSON.stringify(r.body));
    const p = await api(page, "POST", "/ontology/core/publish", { expectedDraftHash: r.body.data.draftHash });
    if (p.status >= 300) throw new Error("发布失败 " + JSON.stringify(p.body));
    const inv = await api(page, "POST", "/members", { email: YUKI_EMAIL, role: "member" });
    if (inv.status >= 300) throw new Error("邀请失败 " + JSON.stringify(inv.body));
    const token = String(inv.body.inviteUrl).split("/#/invite/")[1];
    const acc = await fetch(base + `/api/invites/${token}/accept`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "Yuki", password: "yuki-walk-pass-1" }) });
    if (acc.status !== 200) throw new Error("接受邀请失败 " + (await acc.text()));
    const people = (await api(page, "GET", "/workspace/people")).body;
    const yuki = people.find((x) => x.email === YUKI_EMAIL).id;
    const mk = async (type, value) => {
      const o = await api(page, "POST", `/ontology/objects/${type}`, { value });
      if (o.status >= 300) throw new Error("建对象失败 " + JSON.stringify(o.body));
      return o.body.object._oid;
    };
    oids.d11 = await mk("initiative", { code: "d11", name: "双 11" });
    oids.x12 = await mk("initiative", { code: "x12", name: "双 12", owner: yuki });
    oids.main = await mk("asset", { code: "a1", name: "双 11 主图" });
    oids.jp = await mk("asset", { code: "a2", name: "JP_banner 日本站横幅" });
    oids.free = await mk("asset", { code: "a3", name: "备用视频" });
    await mk("supplier", { code: "s1", name: "上海影像" });
    const coreId = (await api(page, "GET", "/ontology/core")).body.id;
    const l = await api(page, "POST", "/ontology/links", { link: "asset_initiative", fromId: oids.main, toId: oids.d11 });
    if (l.status >= 300) throw new Error("关联失败 " + JSON.stringify(l.body));
    const a = (await api(page, "GET", `/resources/${analystId}`)).body;
    const pr = (await api(page, "GET", "/bootstrap")).body.resources.find((x) => x.kind === "provider");
    const u = await api(page, "PUT", `/resources/${analystId}`, { kind: "agent", name: a.name, data: { ...a.data, providerId: pr.id, model: "fake-ontology", ontology: { ids: [coreId], actions: [] } } });
    if (u.status >= 300) throw new Error("改 Agent 失败 " + JSON.stringify(u.body));
  });

  await step("02 对象页签：营销活动有「只看我负责的」", async () => {
    await page.goto(base + "/#/ontology/core?tab=objects&type=initiative");
    await page.locator('[data-ontology-objects="initiative"]').waitFor({ timeout: 15000 });
    const chips = page.locator('[data-ontology-objects="initiative"] [role="radiogroup"]');
    if (!(await chips.count())) throw new Error("没有「只看我负责的」");
    await allViewports(page, "02-营销活动-全部");
    await chips.getByText("只看我负责的").click();
    await page.waitForTimeout(800);
    const rows = await page.locator("[data-ontology-object-row]").count();
    if (rows !== 1) errors.push(`[02] 只看我负责的应该剩 1 个，实际 ${rows}`);
    await allViewports(page, "03-营销活动-只看我负责的");
  });

  await step("03 没有负责人的类型没有这个开关；素材表格有负责人一列", async () => {
    await page.goto(base + "/#/ontology/core?tab=objects&type=supplier");
    await page.locator('[data-ontology-objects="supplier"]').waitFor({ timeout: 15000 });
    if (await page.locator('[data-ontology-objects="supplier"] [role="radiogroup"]').count()) errors.push("[03] 供应商没有负责人，却有「只看我负责的」");
    await page.goto(base + "/#/ontology/core?tab=objects&type=asset");
    await page.locator('[data-ontology-objects="asset"] [data-ontology-object-row]').first().waitFor({ timeout: 15000 });
    const head = await page.locator("[data-ontology-object-table] thead").innerText();
    if (!head.includes("负责人")) errors.push("[03] 素材表格没有负责人一列");
    await allViewports(page, "04-素材表格");
  });

  await step("04 对象抽屉：负责人一行、更改", async () => {
    await page.goto(base + `/#/ontology/core?tab=objects&type=asset&oid=${oids.main}`);
    await page.locator("[data-ontology-owner-row]").waitFor({ timeout: 15000 });
    const t = await page.locator("[data-ontology-owner-row]").innerText();
    for (const want of ["负责人", "所有者", "跟着所属营销活动", "更改"]) if (!t.includes(want)) errors.push(`[04] 负责人一行里没有「${want}」：${t}`);
    await allViewports(page, "05-抽屉-负责人", "[data-ontology-owner-change]");
    await page.locator("[data-ontology-owner-change]").click();
    await page.waitForTimeout(400);
    await allViewports(page, "06-抽屉-选成员");
    await page.getByRole("option", { name: /Yuki/ }).click();
    await page.waitForTimeout(800);
    const t2 = await page.locator("[data-ontology-owner-row]").innerText();
    if (!t2.includes("Yuki") || !t2.includes("手动指定")) errors.push(`[04] 改完没显示 Yuki · 手动指定：${t2}`);
    await allViewports(page, "07-抽屉-改成-Yuki");
  });

  await step("05 会话：负责人规则的确认卡", async () => {
    const s = await api(page, "POST", "/sessions", { agentId: analystId });
    sessionId = s.body.id;
    const run = await api(page, "POST", `/sessions/${sessionId}/runs`, { input: "[负责人] 日本市场的素材都归 Yuki 管" });
    if (run.status >= 300) throw new Error("运行失败 " + JSON.stringify(run.body));
    await page.goto(base + `/#/c/${sessionId}`);
    await page.locator("[data-owner-preview]").waitFor({ timeout: 20000 });
    const text = await page.locator("[data-owner-preview]").innerText();
    if (!text.includes("名称以「JP_」开头的 1 个素材 → 负责人 Yuki")) errors.push(`[05] 确认卡句子不对：${text}`);
    await page.waitForTimeout(800);
    await allViewports(page, "08-会话-确认卡", "[data-approval] button");
  });

  await step("06 Yuki（成员）：没人负责的能认领，别人负责的没有按钮", async () => {
    await login(yukiPage, YUKI_EMAIL, "yuki-walk-pass-1");
    await yukiPage.goto(base + `/#/ontology/core?tab=objects&type=asset&oid=${oids.free}`);
    await yukiPage.locator("[data-ontology-owner-row]").waitFor({ timeout: 15000 });
    const t = await yukiPage.locator("[data-ontology-owner-row]").innerText();
    if (!t.includes("认领")) errors.push(`[06] 没人负责的素材没有「认领」：${t}`);
    await allViewports(yukiPage, "09-Yuki-认领", "[data-ontology-owner-change]");
    await yukiPage.goto(base + `/#/ontology/core?tab=objects&type=initiative&oid=${oids.d11}`);
    await yukiPage.locator("[data-ontology-owner-row]").waitFor({ timeout: 15000 });
    if (await yukiPage.locator("[data-ontology-owner-change]").count()) errors.push("[06] Yuki 能改别人负责的营销活动");
    await allViewports(yukiPage, "10-Yuki-别人负责的");
  });

  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 抽屉与确认卡`, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await page.goto(base + `/#/ontology/core?tab=objects&type=asset&oid=${oids.jp}`);
      await page.reload();
      await page.locator("[data-ontology-owner-row]").waitFor({ timeout: 15000 });
      if (lang === "en") {
        const han = await hanOutsideUser(page, "[data-ontology-owner-row], [data-ontology-objects] [role=radiogroup]");
        if (han.length) errors.push(`[en] 负责人一行里有汉字：${han.join(" | ")}`);
      }
      await allViewports(page, "11-抽屉");
      await page.goto(base + `/#/c/${sessionId}`);
      await page.reload();
      await page.locator("[data-owner-preview]").waitFor({ timeout: 20000 });
      // 确认卡上的句子在提出时按那次运行的语言写好（同分群），这里只看排版
      await allViewports(page, "12-确认卡");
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
