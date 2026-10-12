// 应用创建与持续迭代的端到端走查（docs/superpowers/specs/2026-10-07-app-creation-design.md）：在临时数据目录上启动生产构建，
// 发布走假 Cloudflare（tests/helpers/fake-cloudflare.ts）。前置条件引导 → 描述起步进会话 → 制作中 → 从资产发布 → 阶段与接着改 →
// 版本历史与回滚（确认）→ 存为团队模板 → 从模板起步 → 日文界面 → 查看者看不到入口。逐步截图。
// 用法：npm run build && node --import tsx scripts/app-creation-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、APP_WALK_OUT（默认 /tmp/kumi-app-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFakeCloudflare } from "../tests/helpers/fake-cloudflare.ts";
import { walkthroughEnv } from "./walkthrough-env.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.APP_WALK_OUT || join("/tmp/kumi-app-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

const CF = { token: "cf-walk-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-walk" };
const fake = await startFakeCloudflare(CF);
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-appwalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({
    HOST: "127.0.0.1",
    PORT: String(port),
    DATA_DIR: dataDir,
    COOKIE_SECURE: "false",
    KUMI_PUBLIC_TUNNEL: "0",
    ALLOW_PRIVATE_INTEGRATIONS: "true",
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
    // 执行服务由平台开通（工作空间改不了）：走查里给一个假地址，表示平台已开通
    CF_SANDBOX_URL: "http://127.0.0.1:9/",
    CF_SANDBOX_TOKEN: "walk",
  }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
let browser;
let n = 0;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const mk = async (label, locale = "zh-CN", storageState) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, ...(storageState ? { storageState } : {}) });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`[${label}] ${e}`));
    // 走查里应用发布在假域名上：应用页探测地址（K-40）会得到 ERR_NAME_NOT_RESOLVED，属于环境原因
    page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|ERR_NAME_NOT_RESOLVED/.test(m.text()) && errors.push(`[${label}] ${m.text()}`));
    return page;
  };
  const owner = await mk("owner");
  const shot = async (page, name) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `${String(++n).padStart(2, "0")}-${name}.png`) });
  };
  const step = async (page, name, fn) => {
    try {
      await fn();
      await shot(page, name);
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(page, name + "-失败");
    }
  };
  const api = (page, method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );

  // ---- 所有者建号
  await owner.goto(base);
  await owner.locator("input").first().fill("所有者");
  await owner.locator('input[type="email"]').fill("owner@example.com");
  await owner.locator('input[type="password"]').fill("app-walk-pass-1");
  await owner.locator('button[type="submit"]').click();
  await owner.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });

  // ---- 前置条件：没开发布 → 逐条说明，所有者有「去设置」（执行服务由平台开通，这里已开通，不在清单里）
  await step(owner, "创建入口-前置条件引导", async () => {
    await owner.goto(base + "/#/apps/mine");
    await owner.getByRole("button", { name: "创建应用" }).first().click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByText("做应用之前还差这些").waitFor({ timeout: 10000 });
    await dlg.getByText("工作空间还没有开启应用发布").waitFor();
    if (await dlg.getByText("执行服务", { exact: false }).count()) throw new Error("平台已开通执行服务，不应列为缺项");
    if ((await dlg.getByRole("button", { name: "去设置" }).count()) !== 1) throw new Error("所有者应有一个「去设置」");
  });
  await step(owner, "去设置-跳到应用发布", async () => {
    await owner.getByRole("dialog").getByRole("button", { name: "去设置" }).first().click();
    await owner.waitForURL(/#\/settings\/publish/, { timeout: 10000 });
  });
  await api(owner, "PATCH", "/settings/publish", { enabled: true });

  // ---- 描述起步：例子填进描述，发起后进会话；制作中出现
  await step(owner, "创建对话框-描述与例子", async () => {
    await owner.goto(base + "/#/apps/mine");
    await owner.getByRole("button", { name: "创建第一个应用" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByRole("radio", { name: "描述" }).waitFor({ timeout: 10000 });
    await dlg.getByRole("button", { name: "审批流" }).click();
    const v = await dlg.locator("textarea").inputValue();
    if (!v.includes("审批应用")) throw new Error("例子没有填进描述");
    await dlg.getByText("会话标题：", { exact: false }).waitFor();
  });
  await step(owner, "开始制作-进入会话", async () => {
    await owner.getByRole("dialog").getByRole("button", { name: "开始制作" }).click();
    await owner.waitForURL(/#\/c\//, { timeout: 15000 });
    await owner.getByText("审批应用", { exact: false }).first().waitFor({ timeout: 15000 });
  });
  await step(owner, "我的-制作中", async () => {
    await owner.goto(base + "/#/apps/mine");
    const list = owner.getByRole("list", { name: "制作中" });
    await list.getByRole("listitem").first().waitFor({ timeout: 10000 });
    await list.getByRole("button", { name: "回到会话" }).first().waitFor();
  });
  const boot = await api(owner, "GET", "/bootstrap");
  if (!boot.body.resources.some((r) => r.kind === "agent" && r.name === "应用构建助手")) errors.push("[构建助手] 没有自动建出「应用构建助手」");

  // ---- 从资产发布：HTML 页面 → 应用
  await api(owner, "POST", "/resources", { kind: "artifact", name: "销售看板", data: { format: "html", content: "<!doctype html><h1>销售看板 v1</h1>", description: "", agentId: "", sessionId: "" } });
  await step(owner, "从资产发布", async () => {
    await owner.getByRole("button", { name: "创建应用" }).first().click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByRole("radio", { name: "从资产发布" }).click();
    await dlg.getByRole("radiogroup", { name: "选择资产" }).getByRole("radio", { name: /销售看板/ }).click();
    await dlg.locator("input").last().fill("sales-board");
    await dlg.getByRole("button", { name: "发布" }).click();
    await dlg.waitFor({ state: "detached", timeout: 15000 });
    await owner.getByRole("list", { name: "已发布" }).getByText("sales-board").waitFor({ timeout: 10000 });
  });
  const apps = (await api(owner, "GET", "/apps")).body;
  const app = apps.find((a) => a.name === "sales-board");
  if (!app?.hasSource) errors.push("[从资产发布] 应该保存了源码");
  await step(owner, "我的-阶段与接着改", async () => {
    const card = owner.getByRole("list", { name: "已发布" }).getByRole("listitem").filter({ hasText: "sales-board" });
    await card.getByText("仅自己可见").waitFor();
    await card.getByRole("button", { name: "接着改" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.getByText("会在新会话里接着改", { exact: false }).waitFor({ timeout: 10000 });
    if (!(await dlg.getByRole("radiogroup", { name: "选择应用" }).getByRole("radio", { name: /sales-board/ }).getAttribute("aria-checked"))?.includes("true"))
      throw new Error("「接着改」对话框没有预选这个应用");
  });
  await owner.keyboard.press("Escape");

  // ---- 应用页：版本历史与回滚（要确认）
  const srcAsset = (await api(owner, "GET", "/assets?kind=page&flat=1")).body.items.find((a) => a.name === "销售看板");
  await api(owner, "PUT", `/resources/${srcAsset.id}`, { kind: "artifact", name: "销售看板", data: { format: "html", content: "<!doctype html><h1>销售看板 v2</h1>", description: "", agentId: "", sessionId: "" } });
  await api(owner, "POST", `/assets/${srcAsset.id}/publish`, { name: "sales-board" });
  await step(owner, "应用页-版本历史", async () => {
    await owner.goto(base + `/#/apps/${encodeURIComponent(app.ref)}`);
    await owner.getByRole("button", { name: "接着改" }).waitFor({ timeout: 15000 });
    await owner.getByRole("button", { name: "应用操作", exact: true }).click();
    await owner.getByRole("menuitem", { name: "版本历史" }).click();
    const list = owner.getByRole("dialog").getByRole("list", { name: "版本" });
    await list.getByText("v2").waitFor({ timeout: 10000 });
    await list.getByText("当前版本").waitFor();
  });
  await step(owner, "回滚-确认", async () => {
    await owner.getByRole("dialog").getByRole("button", { name: "回滚到这一版" }).click();
    await owner.getByRole("alertdialog").getByText("回滚到 v1？").waitFor({ timeout: 5000 });
  });
  await step(owner, "回滚-完成", async () => {
    await owner.getByRole("alertdialog").getByRole("button", { name: "回滚" }).click();
    await owner.getByText("已回滚，现在是 v3").waitFor({ timeout: 15000 });
    const d = (await api(owner, "GET", `/apps/${encodeURIComponent(app.ref)}`)).body;
    if (d.version !== 3) throw new Error("回滚后应是 v3，实际 v" + d.version);
    const script = fake.scripts.get(app.url.match(/https:\/\/([^.]+)\./)[1]);
    const body = script ? Buffer.from(Object.values(script.assets)[0] ?? "").toString() : "";
    if (script && !body.includes("v1")) throw new Error("线上内容没有回到 v1");
  });

  // ---- 存为团队模板 → 资产库里能看到 → 从模板起步
  await step(owner, "存为团队模板", async () => {
    await owner.goto(base + `/#/apps/${encodeURIComponent(app.ref)}`);
    await owner.getByRole("button", { name: "应用操作", exact: true }).click({ timeout: 15000 });
    await owner.getByRole("menuitem", { name: "存为团队模板…" }).click();
    const dlg = owner.getByRole("dialog");
    await dlg.locator("textarea").fill("销售团队的看板起点：换成自己的指标即可");
    await dlg.getByRole("button", { name: "保存" }).click();
    await owner.getByText("已存为团队模板").first().waitFor({ timeout: 10000 });
  });
  const tpl = (await api(owner, "GET", "/assets?kind=template&flat=1")).body.items[0];
  await step(owner, "模板详情-用这个模板做应用", async () => {
    if (!tpl) throw new Error("资产库里没有模板");
    await owner.goto(base + `/#/assets/${tpl.id}`);
    await owner.getByText("销售团队的看板起点", { exact: false }).waitFor({ timeout: 10000 });
    await owner.getByRole("button", { name: "用这个模板做应用" }).click();
    const dlg = owner.getByRole("dialog");
    const radio = dlg.getByRole("radiogroup", { name: "团队模板" }).getByRole("radio").first();
    await radio.waitFor({ timeout: 10000 });
    if ((await radio.getAttribute("aria-checked")) !== "true") throw new Error("模板没有预选");
  });
  await owner.keyboard.press("Escape");

  // ---- 日文界面
  const state = await owner.context().storageState();
  const ja = await mk("ja", "ja-JP", state);
  await step(ja, "日文-创建对话框", async () => {
    await ja.goto(base + "/#/apps/mine");
    // 首次打开会按浏览器语言对齐账号语言并刷新一次：等页面稳定再改
    await ja.waitForLoadState("networkidle");
    await ja.waitForTimeout(1000);
    await api(ja, "PATCH", "/auth/locale", { locale: "ja" });
    await ja.reload();
    await ja.getByRole("button", { name: "アプリを作成" }).first().click({ timeout: 15000 });
    const dlg = ja.getByRole("dialog");
    await dlg.getByRole("radio", { name: "既存のアプリを修正" }).waitFor({ timeout: 10000 });
    await dlg.getByText("どんなアプリを作りますか？").waitFor();
  });
  await step(ja, "日文-我的", async () => {
    await ja.keyboard.press("Escape");
    await ja.getByRole("heading", { name: "作成中" }).waitFor({ timeout: 10000 });
    await api(ja, "PATCH", "/auth/locale", { locale: "zh" });
  });

  // ---- 查看者：没有创建入口
  const invite = await api(owner, "POST", "/members", { email: "viewer@example.com", role: "viewer" });
  const viewer = await mk("viewer");
  await step(viewer, "查看者-没有创建入口", async () => {
    await viewer.goto(base + "/" + new URL(invite.body.inviteUrl).hash);
    await viewer.getByPlaceholder("你的名字").fill("Viewer");
    await viewer.locator('input[type="password"]').fill("app-walk-pass-2");
    await viewer.locator('button[type="submit"]').click();
    await viewer.waitForTimeout(1500);
    await viewer.goto(base + "/#/apps/mine");
    await viewer.getByRole("heading", { name: "探索应用" }).waitFor({ timeout: 10000 });
    if (await viewer.getByRole("button", { name: "创建应用" }).count()) throw new Error("查看者不应看到「创建应用」");
  });
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  await fake.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log("截图：" + out);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("应用创建走查通过");
