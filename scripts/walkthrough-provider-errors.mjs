// 走查：模型连接「测试」失败的人话与「查看详情」（稳定性反馈 I7），删除默认模型 / Kumi 在用的连接时确认框的影响说明（M15）。
// 用法：npm run build && node scripts/walkthrough-provider-errors.mjs
// 在临时数据目录上启动生产构建 + 一个假的 OpenAI 兼容模型服务（sk-good 正常回答，sk-401 回密钥错的 JSON，sk-502 回网关的 HTML 页）。
// 截图（1280 / 420，中英日）：抽屉里测试失败的提示（收起 / 展开详情）、删除确认框；逐屏量几何：无横向滚动、抽屉与确认框不超出视口。
// 环境变量：CHROME_PATH、WALKTHROUGH_OUT（默认 /tmp/kumi-provider-errors）
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createServer as createHttp } from "node:http";
import { chromium } from "playwright-core";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.WALKTHROUGH_OUT || "/tmp/kumi-provider-errors";
mkdirSync(out, { recursive: true });

const freePort = async () => {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
};
const HTML502 = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>openresty/1.21 upstream gw-03.internal:8443</center></body></html>";
const model = createHttp(async (req, res) => {
  for await (const _ of req);
  const key = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
  if (key === "sk-401") {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided: sk-401. You can find your API key at https://platform.example.com/account/api-keys.", type: "invalid_request_error", code: "invalid_api_key" } }));
  }
  if (key === "sk-502") {
    res.writeHead(502, { "content-type": "text/html" });
    return res.end(HTML502);
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const chunk = (delta, finish = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.write(chunk({ role: "assistant", content: "OK" }));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const MODEL_URL = `http://127.0.0.1:${model.address().port}/v1`;

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-provider-errors-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const problems = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  if (!logs.includes(base)) throw new Error("服务启动失败：\n" + logs);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push("页面错误：" + e));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body !== undefined ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  await page.goto(base);
  await page.locator("input").first().fill("Nathan");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 });
  await page.waitForTimeout(1500);
  const data = { protocol: "openai", baseUrl: MODEL_URL, model: "gpt-4o-mini", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 };
  const main = await api("POST", "/resources", { kind: "provider", name: "团队 GPT", data, secret: "sk-good" });
  await api("POST", "/resources", { kind: "provider", name: "备用模型", data, secret: "sk-good" });
  await api("POST", "/resources", { kind: "provider", name: "密钥错的连接", data, secret: "sk-401" });
  await api("POST", "/resources", { kind: "provider", name: "网关坏了的连接", data, secret: "sk-502" });
  if (main.status !== 201) throw new Error("建模型连接失败：" + JSON.stringify(main));
  await api("PATCH", "/settings/default-model", { providerId: main.body.id });

  const measure = async (label, selectors) => {
    const r = await page.evaluate((sels) => {
      const vw = document.documentElement.clientWidth;
      const res = { hscroll: document.documentElement.scrollWidth > vw + 1, out: [] };
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        const b = el.getBoundingClientRect();
        if (b.left < -1 || b.right > vw + 1) res.out.push(`${s} 超出视口（${Math.round(b.left)}–${Math.round(b.right)} / ${vw}）`);
        for (const c of el.querySelectorAll("p, summary, span")) if (c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflowX === "hidden") res.out.push(`${s} 里有被裁的文字：${c.textContent?.slice(0, 30)}`);
      }
      return res;
    }, selectors);
    if (r.hscroll) problems.push(`[${label}] 出现横向滚动`);
    for (const o of r.out) problems.push(`[${label}] ${o}`);
  };
  const shot = async (name, selectors = []) => {
    await page.waitForTimeout(400);
    await measure(name, selectors);
    await page.screenshot({ path: join(out, name + ".png") });
    console.log("截图", name);
  };
  const go = async (hash, lang) => {
    await page.evaluate((lang) => {
      localStorage.setItem("kumi-locale", lang);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, lang);
    await page.goto(base + "/" + hash);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);
  };
  const LEAK = /Incorrect API key|<html|openresty|invalid_request_error|\{"/;
  const EDIT = /^(编辑|Edit|編集)$/;
  const DELETE = /^(删除|Delete|削除)$/;

  // 1. 抽屉里测试失败：两种上游错误 × 三语 × 两个宽度；420 宽展开详情
  for (const [name, lang, width] of [["密钥错的连接", "zh", 1280], ["密钥错的连接", "zh", 420], ["网关坏了的连接", "zh", 420], ["网关坏了的连接", "en", 1280], ["密钥错的连接", "ja", 420]]) {
    await page.setViewportSize({ width, height: 860 });
    await go("#/settings/models", lang);
    await page.locator(`button[aria-label$="${name}"]`).first().click();
    await page.getByRole("menuitem").filter({ hasText: EDIT }).click();
    const drawer = page.getByRole("dialog");
    await drawer.waitFor();
    await drawer.getByRole("button", { name: /^(测试|Test|テスト)$/ }).click();
    const status = drawer.getByRole("status").first();
    await status.waitFor({ timeout: 30000 });
    await page.waitForFunction(() => !/测试中|Testing|テスト中/.test(document.body.innerText), null, { timeout: 30000 }).catch(() => {});
    const text = (await status.innerText()).replace(/\s+/g, " ");
    if (LEAK.test(text)) problems.push(`[${name} ${lang} ${width}] 收起时露出上游原文：${text}`);
    if (text.length > 200) problems.push(`[${name} ${lang} ${width}] 提示太长（${text.length} 字）`);
    await shot(`test-fail-${name === "密钥错的连接" ? "401" : "502"}-${lang}-${width}`, ['[role="dialog"]', "[data-provider-test-detail]"]);
    const detail = drawer.locator("[data-provider-test-detail]");
    if (!(await detail.count())) problems.push(`[${name} ${lang} ${width}] 没有「查看详情」`);
    else {
      await detail.locator("summary").focus();
      await page.keyboard.press("Enter");
      const raw = await detail.innerText();
      if (/<[a-z/]/i.test(raw)) problems.push(`[${name} ${lang} ${width}] 详情里还有 HTML 标签`);
      if (/sk-401/.test(raw)) problems.push(`[${name} ${lang} ${width}] 详情里的密钥没脱敏`);
      await shot(`test-fail-${name === "密钥错的连接" ? "401" : "502"}-${lang}-${width}-detail`, ['[role="dialog"]', "[data-provider-test-detail]"]);
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  // 2. 删除默认模型（Kumi 也跟着默认走）：确认框写明改用哪条；三语 × 两个宽度
  for (const [lang, width] of [["zh", 1280], ["zh", 420], ["en", 420], ["ja", 1280]]) {
    await page.setViewportSize({ width, height: 860 });
    await go("#/settings/models", lang);
    await page.locator('button[aria-label$="团队 GPT"]').first().click();
    await page.getByRole("menuitem").filter({ hasText: DELETE }).click();
    const dlg = page.getByRole("alertdialog");
    await dlg.waitFor();
    const impact = dlg.locator("[data-provider-delete-impact]");
    if (!(await impact.count())) problems.push(`[删除默认 ${lang} ${width}] 确认框没写影响`);
    else if (!/备用模型/.test(await impact.innerText())) problems.push(`[删除默认 ${lang} ${width}] 没写删后改用「备用模型」：${await impact.innerText()}`);
    await shot(`delete-default-${lang}-${width}`, ['[role="alertdialog"]']);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
} catch (e) {
  problems.push(String(e?.stack ?? e));
  try {
    await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(out, "zz-failure.png") });
  } catch {}
} finally {
  await browser.close();
  server.kill();
  model.close();
}
if (problems.length) {
  console.log("问题：\n" + problems.join("\n"));
  process.exitCode = 1;
} else console.log("走查通过：" + out);
