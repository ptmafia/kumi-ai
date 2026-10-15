// 稳定性审查（本体 / 评估 / 资产库界面）修复后的走查：开发服务（vite 中间件）+ 随机端口 + 临时数据目录 + KUMI_SKIP_DOTENV=1（walkthroughEnv），
// 中英日三语、1280×800 与 420×860 各截图并量几何：
//   I12  45 个类型的场景概览：摘要只列前 8 个 +「还有 N 类」，「去问问题」在首屏；「显示全部」键盘可达、可收起；
//   M22  版本历史「查看」v1：这个版本里有什么 + 从 v1 到当前 v2 改了什么（按类型 / 关系 / 指标 / 验证规则分组）；返回列表焦点回到「查看」；
//   M20  资产库打开不存在的目录：「找不到这个目录」+「返回资产库」；
//   M21  评估集「添加用例」加一条已有的题：提示是第几条、抽屉不关；
//   M16  首页焦点在输入框时 ⌘K 打开搜索。
// 用法：node --import tsx scripts/stability-eo-walkthrough.mjs（环境变量：CHROME_PATH、EO_WALK_OUT，默认 /tmp/kumi-eo-walkthrough）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { mediumDef } from "../tests/fixtures/ontology/map-fixtures.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const out = process.env.EO_WALK_OUT || "/tmp/kumi-eo-walkthrough";
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-eowalk-"));
const EMAIL = "owner@example.com";
const PASSWORD = "eo-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const prep = await new Promise((resolve) => {
  const c = spawn(process.execPath, ["--import", "tsx", "scripts/ontology-walk-setup.ts"], { env: { ...env, WALK_EMAIL: EMAIL, WALK_PASSWORD: PASSWORD, WALK_MODEL_BASE: "http://127.0.0.1:9/v1" } });
  let o = "";
  c.stdout.on("data", (d) => (o += d));
  c.stderr.on("data", (d) => (o += d));
  c.on("close", (status) => resolve({ status, o }));
});
if (prep.status !== 0) throw new Error("准备失败：" + prep.o.slice(-2000));

const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 600 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
console.log("服务", base, "pid", server.pid, "数据目录", dataDir);

/** 45 个类型（全部团队维护）的场景定义；v2 = 删 3 个指标、改 1 个类型名、加 1 条验证规则 */
function scaleDef(slug) {
  const d = mediumDef();
  const p = (n) => `${slug}.${n}`;
  d.types = d.types.map((t) => {
    const x = { ...t, name: p(t.name), origin: "native", storage: "stored" };
    delete x.sources;
    return x;
  });
  d.links = d.links.map((l) => ({ ...l, from: p(l.from), to: p(l.to) }));
  d.measures = d.measures.map((m) => ({ ...m, on: p(m.on) }));
  d.constraints = d.types.filter((_, i) => i % 3 === 0).map((t, i) => ({ name: `c${i + 1}`, title: `${t.title}金额不能为负`, on: t.name, check: "amount >= 0", severity: i % 2 ? "error" : "warn", message: `${t.title}的金额不能是负数` }));
  return d;
}

const errors = [];
const check = (cond, msg) => cond || errors.push(msg);
const VIEWPORTS = [
  { name: "1280", width: 1280, height: 800 },
  { name: "420", width: 420, height: 860 },
];
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  // 开发服务的 vite 中间件没有热更新连接：「WebSocket closed without opened」不算页面错误
  page.on("pageerror", (e) => !/WebSocket closed without opened/.test(String(e)) && errors.push(`[页面错误] ${e}`));
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (method, path, body) => {
    const r = await api(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  // 场景：发布 v1，再改一版发布 v2
  const sc = await ok("POST", "/ontology/scenarios", { name: "45 类型规模场景", slug: "scale45", description: "稳定性走查造的场景本体。" });
  const def1 = scaleDef("scale45");
  let d = await ok("POST", `/ontology/${sc.id}/import`, { definition: def1, expectedDraftHash: sc.data.draftHash });
  d = await ok("POST", `/ontology/${sc.id}/publish`, { expectedDraftHash: d.data.draftHash });
  const def2 = structuredClone(def1);
  def2.metrics = def2.metrics.slice(3);
  def2.types[1].title = "改过名字的类型";
  def2.constraints.push({ name: "c_new", title: "新加的验证规则", on: def2.types[2].name, check: "amount >= 0", severity: "warn", message: "金额不能是负数" });
  d = await ok("POST", `/ontology/${sc.id}/import`, { definition: def2, expectedDraftHash: d.data.draftHash });
  d = await ok("POST", `/ontology/${sc.id}/publish`, { expectedDraftHash: d.data.draftHash });
  // 评估集：两条题
  const set = await ok("POST", "/evals/sets", { name: "重复题走查", cases: [{ input: "上周花了多少钱？" }, { input: "ROAS 是多少？" }] });

  const geom = (sels) =>
    page.evaluate((sels) => {
      const bad = [];
      const se = document.scrollingElement;
      if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
      for (const sel of sels)
        for (const el of [...document.querySelectorAll(sel)].filter((e) => e.getBoundingClientRect().width > 0)) {
          const r = el.getBoundingClientRect();
          if (r.left < -1 || r.right > innerWidth + 1) bad.push(`${sel} 出了窗口（${Math.round(r.left)}–${Math.round(r.right)} / ${innerWidth}）`);
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "auto" && !el.title) bad.push(`${sel} 文字被裁（${el.scrollWidth}>${el.clientWidth}）`);
        }
      return bad;
    }, sels);

  for (const lang of ["zh", "en", "ja"]) {
    await api("PATCH", "/auth/locale", { locale: lang });
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const tag = `${lang}-${vp.name}`;
      const shot = (name) => page.screenshot({ path: join(out, `${tag}-${name}.png`) });

      // I12 概览
      await page.goto(`${base}/#/ontology/${sc.id}`);
      await page.reload();
      await page.waitForSelector("[data-ontology-summary-text]", { timeout: 30000 });
      await page.waitForTimeout(500);
      const sum = await page.evaluate(() => {
        const text = document.querySelector("[data-ontology-summary-text]").textContent;
        const ask = [...document.querySelectorAll("[data-ontology-summary] button")].find((b) => /去问问题|Ask a question|質問する/.test(b.textContent)) ?? document.querySelector("[data-ontology-question]");
        const r = ask?.getBoundingClientRect();
        return { len: text.length, askBottom: r ? r.bottom : null, vh: innerHeight };
      });
      check(sum.len < 420, `${tag} 概览摘要还是很长：${sum.len} 字`);
      check(sum.askBottom !== null && sum.askBottom <= sum.vh, `${tag}「去问问题」不在首屏（bottom ${sum.askBottom} / ${sum.vh}）`);
      errors.push(...(await geom(["[data-ontology-summary]", "[data-ontology-summary-more]"])).map((x) => `${tag} 概览：${x}`));
      await shot("01-概览");
      const more = page.locator("[data-ontology-summary-more]");
      check((await more.count()) === 1, `${tag} 没有「显示全部」`);
      await more.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(200);
      check((await more.getAttribute("aria-expanded")) === "true", `${tag}「显示全部」回车没有展开`);
      const longLen = await page.evaluate(() => document.querySelector("[data-ontology-summary-text]").textContent.length);
      check(longLen > sum.len, `${tag} 展开后没有变长`);
      check(await more.evaluate((el) => el === document.activeElement), `${tag} 展开后焦点丢了`);
      await shot("02-概览-显示全部");
      await page.keyboard.press("Enter");

      // M22 版本历史 → 查看 v1
      await page.getByRole("button", { name: /版本历史|Version history|バージョン履歴/ }).first().click();
      await page.waitForSelector('[data-ontology-version-view="1"]', { timeout: 15000 });
      await shot("03-版本历史");
      await page.locator('[data-ontology-version-view="1"]').click();
      await page.waitForSelector("[data-ontology-version-compare] [data-ontology-diff]", { timeout: 15000 });
      const view = await page.evaluate(() => ({
        counts: document.querySelector("[data-ontology-version-counts]")?.textContent ?? "",
        groups: [...document.querySelectorAll("[data-ontology-version-compare] [data-ontology-diff] section h3")].map((h) => h.textContent),
        focus: document.activeElement?.textContent ?? "",
      }));
      check(/45/.test(view.counts), `${tag} 旧版本内容没写类型数：${view.counts}`);
      check(view.groups.length >= 3, `${tag} 对比分组不全：${view.groups.join(" / ")}`);
      check(/返回版本列表|Back to versions|バージョン一覧に戻る/.test(view.focus), `${tag} 打开查看后焦点不在「返回版本列表」：${view.focus}`);
      errors.push(...(await geom(['[role="dialog"]', "[data-ontology-version-detail]", "[data-ontology-diff] li"])).map((x) => `${tag} 查看 v1：${x}`));
      await shot("04-查看v1-对比");
      await page.keyboard.press("Enter"); // 返回版本列表
      await page.waitForTimeout(200);
      check(await page.evaluate(() => document.activeElement?.getAttribute("data-ontology-version-view") === "1"), `${tag} 返回列表后焦点没回到「查看」`);
      await page.keyboard.press("Escape");

      // M20 不存在的目录
      await page.goto(`${base}/#/assets?folder=folder_doesnotexist0000`);
      await page.waitForTimeout(1200);
      const miss = await page.evaluate(() => document.body.innerText);
      check(/找不到这个目录|Folder not found|フォルダが見つかりません/.test(miss), `${tag} 不存在的目录没有提示`);
      check(/返回资产库|Back to Library|ライブラリに戻る/.test(miss), `${tag} 不存在的目录没有「返回资产库」`);
      errors.push(...(await geom(["main"])).map((x) => `${tag} 不存在的目录：${x}`));
      await shot("05-不存在的目录");

      // M21 评估集加重复题
      await page.goto(`${base}/#/evals/sets/${set.id}`);
      await page.getByRole("button", { name: /添加用例|Add case|テストケースを追加/ }).first().click();
      await page.locator('[role="dialog"] textarea').first().fill("上周花了多少钱");
      await page.locator('[role="dialog"] button').filter({ hasText: /^(保存|Save|保存する)$/ }).click();
      await page.waitForTimeout(800);
      const toast = await page.evaluate(() => [...document.querySelectorAll("[data-sonner-toast]")].map((x) => x.textContent).join(" | "));
      check(/第\s*1\s*条|case 1|1\s*件目/u.test(toast), `${tag} 重复题没有提示是第几条：${toast}`);
      check((await page.locator('[role="dialog"]').count()) > 0, `${tag} 重复题提示后抽屉被关掉了`);
      await shot("06-评估集重复题");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      if (await page.locator('[role="alertdialog"]').count()) await page.locator('[role="alertdialog"] button').last().click();

      // M16 首页输入框聚焦时 ⌘K
      await page.goto(`${base}/#/`);
      await page.waitForTimeout(1200);
      const ta = page.locator("textarea").first();
      await ta.focus();
      await page.keyboard.press("Meta+k");
      await page.waitForTimeout(500);
      const searching = await page.evaluate(() => !!document.querySelector('[role="dialog"] input'));
      check(searching, `${tag} 输入框聚焦时 ⌘K 没打开搜索`);
      await shot("07-输入框里按⌘K");
      await page.keyboard.press("Escape");
    }
  }
} finally {
  await browser?.close();
  server.kill();
}
console.log(`截图：${out}`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("全部通过");
