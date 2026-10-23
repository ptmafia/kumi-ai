// feat/skill-env 走查截图：生产构建 + 新库（/tmp/feat-skill-env-v/data）+ 假模型 + 假执行服务；不碰 3008、不读 .env。
// 用法：KUMI_SKIP_DOTENV=1 DATA_DIR=/tmp/feat-skill-env-v/model-data TSX_DISABLE_CACHE=1 node --import tsx /tmp/feat-skill-env-v/walk.mts <worktree> <shots>
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const W = process.argv[2];
const { zipSync, strToU8 } = createRequire(W + "/package.json")("fflate");
const SHOTS = process.argv[3];
mkdirSync(SHOTS, { recursive: true });
const ROOT = "/tmp/feat-skill-env-v";
const DATA = join(ROOT, "data");
rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const require = createRequire(W + "/package.json");
const { chromium } = require("playwright-core");
const { startFakeSandbox } = await import(W + "/tests/helpers/fake-sandbox.ts");
const { startScriptedModel } = await import(W + "/tests/helpers/scripted-model.ts");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (s: string) => {
  console.log(s);
  appendFileSync(join(SHOTS, "..", "walk-log.txt"), s + "\n");
};

const sbx = await startFakeSandbox({ token: "tok", setEnv: false });
const model = await startScriptedModel();
const KEY = "sk-demo-walk-0123456789abcdef";
model.setScript("walk", (i: any) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "运行技能脚本" };
  const n = i.toolResults.length;
  if (n === 0) return { calls: [{ id: "l" + Date.now(), name: "load_skill", args: { name: "translate-docs" } }] };
  if (n === 1) return { calls: [{ id: "r" + Date.now(), name: "run_skill_script", args: { name: "translate-docs", path: "scripts/translate.py", arguments: ["README.md"] } }] };
  const last = i.toolResults[n - 1].content;
  if (/skill_env/.test(last)) return { text: "这个技能要先设置它的环境变量才能执行脚本。点下面的「填写」填好，再点「继续」。" };
  return { text: "脚本跑完了：README.md 已翻译。脚本输出里的 Key 已隐藏。" };
});

async function freePort() {
  const p = createServer();
  await new Promise<void>((r) => p.listen(0, "127.0.0.1", r));
  const port = (p.address() as any).port;
  await new Promise((r) => p.close(r));
  return port;
}
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const env: Record<string, string> = {};
for (const k of ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"]) if (process.env[k]) env[k] = process.env[k]!;
const child = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], {
  cwd: W,
  env: {
    ...env, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1", RATE_LIMIT_DISABLED: "1", CF_SANDBOX_URL: sbx.url, CF_SANDBOX_TOKEN: "tok",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", (d) => appendFileSync(join(ROOT, "server.log"), d));
child.stderr.on("data", (d) => appendFileSync(join(ROOT, "server.log"), d));
process.once("exit", () => child.exitCode === null && child.kill("SIGKILL"));
for (let i = 0; ; i++) {
  try {
    if ((await fetch(base + "/api/auth/status")).ok) break;
  } catch {}
  if (i > 600) throw new Error("服务没起来");
  await sleep(100);
}
log("服务 " + base);

let cookie = "";
let ws = "";
const api = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, ...(ws ? { "x-workspace-id": ws } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: "owner@example.test", name: "林晓", password: "walk-only-password-928!" }) });
cookie = setup.headers.get("set-cookie")!.split(";")[0];
ws = (await api("/bootstrap")).workspace.id;
const provider = await api("/resources", "POST", { kind: "provider", name: "走查模型", data: { protocol: "openai", baseUrl: model.base, model: "walk", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
await api("/settings/assistant", "PUT", { providerId: provider.id });
const zip = zipSync({
  "translate-docs/SKILL.md": strToU8(
    "---\nname: translate-docs\ndescription: 用 DeepL 把产品文档翻译成英文和日文。用户说「翻译文档」「把 README 翻成英文」时使用。\nmetadata:\n  version: \"1.0\"\n  env: \"DEEPL_API_KEY, DEEPL_ACCOUNT\"\n---\n# 翻译文档\n\n用 run_skill_script 执行 scripts/translate.py <文件>。\n",
  ),
  "translate-docs/scripts/translate.py": strToU8('import os, sys\nprint("using key", os.environ.get("DEEPL_API_KEY"), "account", os.environ.get("DEEPL_ACCOUNT"))\nprint("translated", sys.argv[1:])\n'),
});
const skill = await api("/skills", "POST", { filename: "translate-docs.zip", base64: Buffer.from(zip).toString("base64") });
log("技能 " + skill.id);

const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
const [ck, ...rest] = cookie.split("=");
await ctx.addCookies([{ name: ck, value: rest.join("="), url: base }]);
await ctx.addInitScript((w: string) => localStorage.setItem("kumi-workspace", w), ws);
const page = await ctx.newPage();
const shot = async (name: string, focus?: string) => {
  await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(800);
    if (focus) await page.locator(focus).last().evaluate((el: Element) => el.scrollIntoView({ block: "center" })).catch(() => {});
    await sleep(200);
    await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(300);
};

// 1. 技能详情「环境变量」页
await page.goto(`${base}/#/connections/skills?id=${skill.id}`);
await page.getByText("翻译文档").first().waitFor({ timeout: 60000 });
await shot("0-skill-list");
await page.getByRole("button", { name: "查看" }).first().click();
await page.getByRole("tab", { name: "环境变量" }).click();
await page.locator("[data-skill-env]").first().waitFor();
await shot("1-skill-env");
await page.locator("[data-skill-env=DEEPL_API_KEY]").getByRole("button", { name: "填写" }).click();
await shot("2-skill-env-edit");
await page.keyboard.press("Escape");
await sleep(300);
await page.keyboard.press("Escape");
await sleep(500);

// 2. 对话里缺变量
await page.goto(`${base}/#/`);
const box = page.getByRole("textbox", { name: "发送给 Agent 的消息" }).last();
await box.waitFor({ timeout: 60000 });
await box.fill("用翻译文档技能把 README.md 翻成英文");
await box.press("Enter");
await page.locator("[data-skill-env-gap]").waitFor({ timeout: 60000 });
await sleep(800);
await shot("3-chat-needs-env");
await page.locator("[data-skill-env-fill]").click();
await page.locator("[data-skill-env=DEEPL_API_KEY] input").waitFor();
await shot("4-chat-fill-drawer");
for (const [name, value] of [["DEEPL_API_KEY", KEY], ["DEEPL_ACCOUNT", "acct-marketing-team-01"]]) {
  const row = page.locator(`[data-skill-env=${name}]`);
  await row.locator("input").fill(value);
  await row.getByRole("button", { name: "保存" }).click();
  await row.getByText("已设置").waitFor();
}
await sleep(600);
await shot("5-chat-filled");
await page.getByRole("button", { name: "填好了，继续" }).click();
// 3. 第一次带变量执行：确认卡
await page.locator("[data-approval-notice=skill_env]").waitFor({ timeout: 60000 });
await sleep(600);
await shot("6-first-use-approval", "[data-approval-notice=skill_env]");
await page.getByRole("button", { name: /^(允许|确认|执行)/ }).first().click();
await page.getByText("脚本跑完了").last().waitFor({ timeout: 60000 });
await sleep(800);
await shot("7-done");
// 展开最后一轮的步骤，看脚本输出（值已遮掉）
try {
  await page.getByRole("button", { name: /DEEPL_API_KEY/ }).last().click();
  await sleep(500);
  await page.getByText("translate-docs / scripts/translate.py").last().click();
  await sleep(500);
  await page.getByText("查看原始数据").last().click();
  await sleep(800);
  await shot("8-step-output", "pre");
} catch (e) {
  log("展开步骤失败：" + (e as Error).message.slice(0, 200));
}
// 输出打码核对：交给模型的工具结果、运行记录里没有值
const sid = /#\/c\/([^/?]+)/.exec(page.url())?.[1];
const detail = await api(`/sessions/${sid}`);
const runIds = [...new Set([...(detail.runs ?? []).map((r: any) => r.id), ...(detail.messages ?? []).map((m: any) => m.runId).filter(Boolean)])];
const runs = [];
for (const id of runIds) runs.push(await api(`/runs/${id}`).catch(() => null));
const all = JSON.stringify(detail) + JSON.stringify(runs) + JSON.stringify(model.bodies ?? []);
log(`会话详情里出现明文 Key：${all.includes(KEY)}；出现 [已隐藏]：${all.includes("[已隐藏]")}`);
const execs = sbx.requests.filter((r: any) => r.path === "/env/exec").map((r: any) => Object.keys(r.body.env ?? {}));
log("执行服务收到的 env 键：" + JSON.stringify(execs));
writeFileSync(join(SHOTS, "walk-summary.json"), JSON.stringify({ base, skill: skill.id, session: sid, plaintextInSession: all.includes(KEY), redacted: all.includes("[已隐藏]"), execEnvKeys: execs }, null, 1));
await browser.close();
child.kill("SIGTERM");
await sbx.stop();
await model.close();
process.exit(0);
