// 走查：模型连接「复制到其他工作空间」与「这个工作空间还没有接模型」提示（server/provider-copy.ts、NoModelBanner）。
// 用法：npm run build && node scripts/walkthrough-model-copy.mjs
// 在临时数据目录上启动生产构建 + 一个假的 OpenAI 兼容模型服务；工作空间 A 有一条模型连接，新建的工作空间 B 没有模型。
// 截图（1280 / 420，中英日）：B 首页的提示条 →「从其他工作空间复制」对话框 → 复制结果 → 提示消失；
// A 模型连接列表行「⋯ → 复制到其他工作空间」对话框；空工作空间 C 的 Kumi 会话输入框上方的提示条。逐屏量几何：无横向滚动、提示条与对话框不超出视口。
// 环境变量：CHROME_PATH、WALKTHROUGH_OUT（默认 /tmp/kumi-copymodel）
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
const out = process.env.WALKTHROUGH_OUT || "/tmp/kumi-copymodel";
mkdirSync(out, { recursive: true });
const KEY = "sk-walkthrough-model-key-1";

const freePort = async () => {
  const p = createServer();
  await new Promise((r) => p.listen(0, "127.0.0.1", r));
  const port = p.address().port;
  await new Promise((r) => p.close(r));
  return port;
};
// 假模型：只认 KEY，回一句流式「OK」
const model = createHttp(async (req, res) => {
  for await (const _ of req);
  if (req.headers.authorization !== "Bearer " + KEY) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Incorrect API key provided" } }));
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
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: mkdtempSync(join(tmpdir(), "kumi-copymodel-")), COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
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
  const api = (method, path, body, ws) =>
    page.evaluate(
      async ({ method, path, body, ws }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": ws ?? (localStorage.getItem("kumi-workspace") || "") }, body: body !== undefined ? JSON.stringify(body) : undefined });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body, ws },
    );
  await page.goto(base);
  await page.locator("input").first().fill("Nathan");
  await page.locator('input[type="email"]').fill("walk@example.com");
  await page.locator('input[type="password"]').fill("walkthrough-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 });
  await page.waitForTimeout(1500);
  const wsA = await page.evaluate(() => localStorage.getItem("kumi-workspace"));
  const prov = await api("POST", "/resources", { kind: "provider", name: "团队 GPT", data: { protocol: "openai", baseUrl: MODEL_URL, model: "gpt-4o-mini", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 }, secret: KEY });
  if (prov.status !== 201) throw new Error("建模型连接失败：" + JSON.stringify(prov));
  const B = await api("POST", "/workspaces", { name: "演示空间（明天演示）" });
  const C = await api("POST", "/workspaces", { name: "空工作空间" });
  if (B.status !== 201 || C.status !== 201) throw new Error("建工作空间失败");
  const wsB = B.body.id ?? B.body.workspace?.id;
  const wsC = C.body.id ?? C.body.workspace?.id;

  /** 量几何：没有横向滚动；给定元素都在视口里、没被裁 */
  const measure = async (label, selectors) => {
    const r = await page.evaluate((sels) => {
      const vw = document.documentElement.clientWidth;
      const res = { hscroll: document.documentElement.scrollWidth > vw + 1, out: [] };
      for (const s of sels) {
        const el = document.querySelector(s);
        if (!el) continue;
        const b = el.getBoundingClientRect();
        if (b.left < -1 || b.right > vw + 1) res.out.push(`${s} 超出视口（${Math.round(b.left)}–${Math.round(b.right)} / ${vw}）`);
        for (const c of el.querySelectorAll("button, a, span, p")) {
          if (c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflow === "hidden" && !c.className.toString().includes("truncate")) res.out.push(`${s} 里有被裁的文字：${c.textContent?.slice(0, 30)}`);
        }
      }
      return res;
    }, selectors);
    if (r.hscroll) problems.push(`[${label}] 出现横向滚动`);
    for (const o of r.out) problems.push(`[${label}] ${o}`);
  };
  const shot = async (name, selectors = []) => {
    await page.waitForTimeout(500);
    await measure(name, selectors);
    await page.screenshot({ path: join(out, name + ".png") });
    console.log("截图", name);
  };
  const go = async (ws, hash, lang) => {
    await page.evaluate(({ ws, lang }) => {
      localStorage.setItem("kumi-workspace", ws);
      // 账号上的语言会盖掉本机的：标成「亲手选的」，登录后写回账号
      localStorage.setItem("kumi-locale", lang);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, { ws, lang });
    await page.goto(base + "/" + hash);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);
  };

  // 1. B 首页（没接模型）：三语 × 两个宽度
  for (const lang of ["zh", "en", "ja"])
    for (const width of [1280, 420]) {
      await page.setViewportSize({ width, height: 860 });
      await go(wsB, "#/", lang);
      if (!(await page.locator("[data-no-model-banner]").isVisible())) problems.push(`[B 首页 ${lang} ${width}] 没有提示条`);
      if ((await page.locator("[data-no-model-copy]").count()) !== 1) problems.push(`[B 首页 ${lang} ${width}] 没有「从其他工作空间复制」`);
      await shot(`b-home-${lang}-${width}`, ["[data-no-model-banner]"]);
    }
  // 2. 从其他工作空间复制（中文，1280 与 420）
  for (const width of [420, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    await go(wsB, "#/", "zh");
    if (!(await page.locator("[data-no-model-banner]").isVisible())) break;
    await page.locator("[data-no-model-copy]").click();
    await page.locator("[data-provider-copy-dialog]").waitFor();
    await page.locator("[data-provider-copy-confirm]").waitFor({ timeout: 10000 });
    await shot(`b-copy-dialog-zh-${width}`, ["[data-provider-copy-dialog]"]);
    if (width === 420) {
      // 键盘：Esc 关掉，焦点回到页面；不复制
      await page.keyboard.press("Escape");
      await page.locator("[data-provider-copy-dialog]").waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
      continue;
    }
    if (!(await page.locator("[data-provider-copy-submit]").isDisabled())) problems.push("没勾确认时「复制」不该能点");
    await page.locator("[data-provider-copy-confirm] button[role=checkbox]").click();
    await page.locator("[data-provider-copy-submit]").click();
    await page.locator("[data-provider-copy-result]").waitFor({ timeout: 30000 });
    const text = await page.locator("[data-provider-copy-result]").innerText();
    if (!/连接正常/.test(text) || !/默认模型/.test(text)) problems.push("复制结果不对：" + text);
    if (text.includes(KEY)) problems.push("结果里出现了 Key");
    await shot(`b-copy-result-zh-${width}`, ["[data-provider-copy-dialog]"]);
    await page.locator("[data-provider-copy-done]").click();
    await page.waitForTimeout(500);
    if (await page.locator("[data-no-model-banner]").isVisible()) problems.push("复制并设为默认后提示条还在");
    await shot(`b-home-after-copy-zh-${width}`);
  }
  // 3. A 的模型连接页：列表行「⋯ → 复制到其他工作空间」（三语 1280，中文 420）
  for (const [lang, width] of [["zh", 1280], ["zh", 420], ["en", 1280], ["ja", 1280]]) {
    await page.setViewportSize({ width, height: 860 });
    await go(wsA, "#/settings/models", lang);
    await page.locator('button[aria-label$="团队 GPT"]').first().click();
    await page.getByRole("menuitem").filter({ hasText: /复制到其他工作空间|Copy to another workspace|別のワークスペースにコピー/ }).click();
    await page.locator("[data-provider-copy-dialog]").waitFor();
    await page.locator("[data-provider-copy-default]").waitFor({ timeout: 10000 }).catch(() => {});
    await shot(`a-push-dialog-${lang}-${width}`, ["[data-provider-copy-dialog]"]);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
  // 4. C（空）里的 Kumi 会话：输入框上方的提示条
  await page.setViewportSize({ width: 1280, height: 860 });
  await go(wsC, "#/", "zh");
  await page.getByLabel("发送给 Agent 的消息").fill("上周投放效果怎么样？");
  await page.getByLabel("发送给 Agent 的消息").press("Enter");
  await page.waitForURL(/#\/c\//, { timeout: 15000 });
  await page.waitForTimeout(2500);
  for (const [lang, width] of [["zh", 1280], ["zh", 420], ["en", 420], ["ja", 1280]]) {
    await page.setViewportSize({ width, height: 860 });
    await page.evaluate((lang) => {
      localStorage.setItem("kumi-locale", lang);
      localStorage.setItem("kumi-locale-explicit", "1");
    }, lang);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(1500);
    if (!(await page.locator("[data-no-model-banner]").isVisible())) problems.push(`[C 会话 ${lang} ${width}] 没有提示条`);
    await shot(`c-chat-${lang}-${width}`, ["[data-no-model-banner]"]);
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
