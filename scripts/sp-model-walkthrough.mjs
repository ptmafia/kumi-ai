// 新工作空间的默认模型与「能力受限」提示的走查（fix/sp-speed-model）。生产构建 + 随机端口 + 全新数据目录 + KUMI_SKIP_DOTENV=1（不碰 3008、不读 .env）。
// 平台「托管」两个上游（只给假 Key，走查里不调用它们）；Kumi 回答用本地脚本化假模型（一条自带 Key 的连接，上游模型名写 deepseek-v4-flash = 目录里的经济档）。
//   A  注册后的第一个工作空间：Kumi 助手的默认模型是推荐的 Claude Sonnet 5.5（接口断言）；设置页选项写「推荐 · 高级 · 一次分析约 60 积分」
//   B  把 Kumi 换成经济档的连接，带一张 CSV 问「哪类内容最有效」：回答下面一行「分析表格对模型要求高……推荐换成 Claude Sonnet 5.5。」+「换模型」
//   C  点「换模型」：打开「Kumi 助手」，滚到「默认模型」、选择框聚焦高亮；展开选项能看到推荐的那一个
// 每步 1440 / 390 × 浅色 / 深色 × 中英日截图，并检查页面不横向滚动、提示行完整可见。
// 用法：npm run build 后 node --import tsx scripts/sp-model-walkthrough.mjs；截图目录 WALK_OUT（默认 ~/Downloads/kumi-research/roadmap-shots/sp）。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";
import { startScriptedModel } from "../tests/helpers/scripted-model.ts";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SERVER_JS = resolve(process.env.KUMI_SERVER_JS || "dist/server.js");
if (!existsSync(SERVER_JS)) throw new Error(`找不到 ${SERVER_JS}：先构建`);
const out = resolve(process.env.WALK_OUT || join(homedir(), "Downloads/kumi-research/roadmap-shots/sp"));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (s) => process.stderr.write(`[sp] ${s}\n`);
const errors = [];
const check = (ok, what) => {
  if (!ok) errors.push(what);
  log(`${ok ? "✔" : "✖"} ${what}`);
};

const model = await startScriptedModel();
model.setScript("kumi-walk", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "内容效果" };
  return { text: "按内容类型汇总：促销的转化最多（2,508），教程的转化率最高（0.251%），幕后各项都垫底。" };
});

const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-sp-walk-"));
const env = walkthroughEnv({
  HOST: "127.0.0.1",
  PORT: String(port),
  DATA_DIR: dataDir,
  COOKIE_SECURE: "false",
  KUMI_PUBLIC_TUNNEL: "0",
  KUMI_PUBLIC_URL: base,
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "127.0.0.1",
  TZ: "Asia/Shanghai",
  // 平台托管的两个上游：只为让目录里有经济档与推荐模型，假 Key，走查里不会调用
  KUMI_MODEL_KEY_OPENAI: "walk-openai-not-a-real-key",
  KUMI_MODEL_KEY_ANTHROPIC: "walk-anthropic-not-a-real-key",
});
const server = spawn(process.execPath, [SERVER_JS, "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-200000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-200000)));
for (let i = 0; i < 300 && !logs.includes(base); i++) await sleep(100);
if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-2000));
log(`服务：${base}，数据目录 ${dataDir}`);

const api = async (cookie, path, method = "GET", body, headers = {}) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...headers }, ...(body !== undefined ? { body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: r.status, body: json, text, headers: r.headers };
};
const setup = await api("", "/auth/setup", "POST", { name: "Nathan", email: "nathan@example.test", password: "walkthrough-pass-1" });
if (setup.status !== 200) throw new Error("注册失败：" + setup.text);
const cookie = setup.headers.get("set-cookie").split(";")[0];
const ws = (await api(cookie, "/bootstrap")).body.workspace.id;
const call = (path, method, body, headers = {}) => api(cookie, path, method, body, { "x-workspace-id": ws, ...headers });

// A：新工作空间的 Kumi 默认用推荐模型
const view = (await call("/settings/assistant")).body;
const kumiConn = (await call("/resources?kind=provider")).body?.find?.((p) => p.data?.protocol === "kumi") ?? (await call("/bootstrap")).body.resources.find((p) => p.kind === "provider" && p.data?.protocol === "kumi");
check(view?.settings?.model === "claude-sonnet-5.5" && view?.settings?.providerId === kumiConn?.id, `A 新工作空间的 Kumi 默认模型是推荐的 Claude Sonnet 5.5（${view?.settings?.providerId} / ${view?.settings?.model}）`);
check(kumiConn?.data?.model === "gpt-5.6-luna", "A 工作空间默认模型不变（目录默认 GPT-5.6 Luna）");

// B：换成经济档的连接（自带 Key，假模型），带表格问
// 上游模型名写目录里的经济档 deepseek-v4-flash（假模型按这个名字回）；提示里写连接名
const prov = await call("/resources", "POST", { kind: "provider", name: "团队网关", data: { protocol: "openai", baseUrl: model.base, model: "deepseek-v4-flash", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
if (prov.status !== 201) throw new Error("建模型连接失败：" + prov.text);
// 回答慢一点（4 秒）：页面在运行中打开，跟着这次运行的事件（提示行是运行中的提示，和 MCP 连不上的提示一样不进历史）
model.setScript("deepseek-v4-flash", (i) => (!/你是 Kumi/.test(i.system) ? { text: "内容效果" } : { text: "按内容类型汇总：促销的转化最多（2,508），教程的转化率最高（0.251%），幕后各项都垫底。", delayMs: 4000 }));
const put = await call("/settings/assistant", "PUT", { providerId: prov.body.id, model: null, baseVersion: view.settings.version });
check(put.status === 200, "B Kumi 换成「团队网关」（经济档）");
const csv = "内容类型,平台,曝光,转化\n促销,小红书,120000,2508\n教程,抖音,63000,1582\n穿搭,小红书,51000,1016\n幕后,抖音,40000,229\n";
/** 新会话、带 CSV 问「哪类内容最有效」；返回会话与运行（不等它跑完） */
const askWithTable = async () => {
  const s = await call("/sessions", "POST", {});
  const up = await api(cookie, `/sessions/${s.body.id}/uploads?name=${encodeURIComponent("内容数据_近两个月.csv")}`, "POST", csv, { "x-workspace-id": ws, "content-type": "text/csv" });
  if (up.status >= 300) throw new Error("上传失败：" + up.text);
  const run = await call(`/sessions/${s.body.id}/runs`, "POST", { input: "这是我们最近两个月发的内容数据。我想知道哪类内容最有效", attachments: [up.body.id] });
  if (run.status >= 300) throw new Error("发消息失败：" + run.text);
  return { sessionId: s.body.id, runId: run.body.runId };
};
{
  const { runId } = await askWithTable();
  for (let i = 0; i < 200; i++) {
    const r = await call(`/runs/${runId}`);
    if (r.body && !["running", "queued", "waiting"].includes(r.body.status)) break;
    await sleep(200);
  }
  await sleep(500);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dataDir, "kumi.sqlite"), { readOnly: true });
  const notices = db.prepare("SELECT data FROM events WHERE runId = ? AND type = 'run_notice'").all(runId).map((r) => JSON.parse(r.data)).filter((d) => d?.model);
  db.close();
  check(notices.length === 1 && notices[0].model.moment === "table" && notices[0].model.current === "团队网关", `B 带表格的这一轮发了一条换模型提示（${JSON.stringify(notices.map((d) => d.model))}）`);
}

let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const TEXT = {
    zh: { line: "分析表格对模型要求高", button: "换模型", rec: "推荐 · 高级" },
    en: { line: "Analyzing a spreadsheet takes a stronger model", button: "Switch model", rec: "Recommended · Premium" },
    ja: { line: "表の分析はモデルの性能が問われます", button: "モデルを切り替える", rec: "おすすめ · " },
  };
  for (const lang of ["zh", "en", "ja"])
    for (const scheme of ["light", "dark"])
      for (const [w, h] of [
        [1440, 900],
        [390, 844],
      ]) {
        const tag = `${lang}-${scheme}-${w}`;
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: lang === "zh" ? "zh-CN" : lang === "ja" ? "ja-JP" : "en-US", colorScheme: scheme, timezoneId: "Asia/Shanghai" });
        await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
        const page = await ctx.newPage();
        page.setDefaultTimeout(15000);
        page.on("pageerror", (e) => errors.push(`[${tag} 页面错误] ${e}`));
        await page.goto(base);
        await page.evaluate(([w0, l]) => {
          localStorage.setItem("kumi-workspace", w0);
          localStorage.setItem("kumi-locale", l);
          localStorage.setItem("kumi-locale-explicit", "1");
        }, [ws, lang]);
        const asked = await askWithTable();
        await page.goto(`${base}/#/c/${asked.sessionId}`);
        const line = page.locator("[data-model-notice]");
        await line.waitFor().catch(async (e) => {
          await page.screenshot({ path: join(out, `debug-${tag}.png`) });
          throw e;
        });
        // 等回答出来（提示行留在这一轮里）
        await page.getByText("促销的转化最多").first().waitFor({ timeout: 20000 });
        await line.scrollIntoViewIfNeeded();
        await sleep(300);
        const txt = await line.innerText();
        check(txt.includes(TEXT[lang].line) && txt.includes("Claude Sonnet 5.5"), `B ${tag} 提示行按语言写原因和推荐`);
        const box = await line.boundingBox();
        check(!!box && box.x >= 0 && box.x + box.width <= w + 1, `B ${tag} 提示行在屏幕内（${box && Math.round(box.x)}–${box && Math.round(box.x + box.width)}）`);
        check((await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)), `B ${tag} 不横向滚动`);
        await page.screenshot({ path: join(out, `B-notice-${tag}.png`) });
        // C：换模型 → Kumi 助手的默认模型
        await line.getByRole("button", { name: TEXT[lang].button }).click();
        await page.waitForURL(/#\/settings\/assistant\?focus=model/);
        const picker = page.locator("#assistant-model-picker");
        await picker.waitFor();
        await sleep(700);
        check(await picker.evaluate((el) => el === document.activeElement && el.classList.contains("ring-2")), `C ${tag} 默认模型的选择框聚焦并高亮`);
        const pbox = await picker.boundingBox();
        check(!!pbox && pbox.y >= 0 && pbox.y + pbox.height <= h, `C ${tag} 选择框在可视区里（y=${pbox && Math.round(pbox.y)}）`);
        await page.screenshot({ path: join(out, `C-settings-${tag}.png`) });
        await picker.click();
        const rec = page.getByText(TEXT[lang].rec, { exact: false }).first();
        await rec.waitFor();
        await sleep(300);
        check(await rec.isVisible(), `C ${tag} 选项里推荐的那个写「${TEXT[lang].rec}」`);
        await page.screenshot({ path: join(out, `C-options-${tag}.png`) });
        await ctx.close();
      }
} finally {
  await browser?.close();
  server.kill("SIGTERM");
  await model.close();
}
log(`截图：${out}`);
if (errors.length) {
  log(`没通过 ${errors.length} 项：\n` + errors.join("\n"));
  process.exit(1);
}
log("全部通过");
process.exit(0);
