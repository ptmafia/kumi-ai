/**
 * 发布前的应用预览里，Kumi SDK 能以打开预览的人的身份调 Kumi（docs/APPS.md「预览里的 SDK」）。端到端：
 *   本地执行器（新协议与旧协议各一遍）里放一个最小 Kumi 应用（真实模板的 kumi-sdk.js + kumi-app.json），会话里由模型
 *   bash 起静态服务、preview_app 预览 → 真实 Chrome 里的 Kumi 页面（宿主 = src/features/ui-host/previewHost.ts，打包进页面）
 *   嵌入预览 → 预览里的应用调 user.get、assets.search、ontology.describe / query、tables.insert / query、agents.chat，断言返回。
 * 另测安全边界（HTTP）：只给发起人本人、不能跨工作空间、匿名 401、API Key / 应用令牌不能用、令牌过期与篡改、凭据不能当令牌用；
 * 预览的数据表只归预览者、私有，不碰已发布应用的数据。
 * 需要 playwright-core 与系统 Chrome，缺失时浏览器部分跳过。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
delete process.env.APP_INVOKE_PER_MINUTE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("app-preview-sdk");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { resetSandboxCapabilityCache } = await import("../server/engine/sandbox-env");
const { APP_FRAME_SANDBOX } = await import("../src/components/AppFrame.tsx");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let chromium: any = null;
try {
  // @ts-ignore 可选依赖
  ({ chromium } = await import("playwright-core"));
} catch {
  chromium = null;
}
const noBrowser = chromium && existsSync(CHROME) ? false : "需要 playwright-core 与系统 Chrome";

const rootDir = mkdtempSync(join(tmpdir(), "kumi-preview-sdk-"));
const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  after(() => new Promise<void>((r) => s.close(() => r())));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}/`;
};
const modernBase = await listen(createLocalExecutor({ rootDir, authToken: "tok" }));
const legacyBase = await listen(createLocalExecutor({ rootDir, authToken: "tok", legacyProtocol: true }));
process.env.CF_SANDBOX_URL = modernBase;
process.env.CF_SANDBOX_TOKEN = "tok";

const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
const pids: number[] = [];
after(async () => {
  for (const p of pids) {
    try {
      process.kill(p);
    } catch {
      /* 已退出 */
    }
  }
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

// ---- 工作空间：模型、一个能被应用调用的 Agent（demo 模型）、一份资产、发布的公共本体与一个对象 ----
const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const ownerId: string = boot.user.id;
const owner = { workspaceId: ws, userId: ownerId, role: "owner" as const };
assert.equal((await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-preview", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).status, 201);
const { addAgent } = await import("./helpers/apps.ts");
const writer = await addAgent(owner, "周报写手");
const { addResource } = await import("../server/store.ts");
await addResource(owner, "artifact", "10 月周报", { format: "html", content: "<h1>10 月周报</h1><p>本周完成了预览联调。</p>", description: "", agentId: "", sessionId: "" });
await addFakeIntegrations(owner, fake);
const coreId = await publishDtcCore(owner);
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
await insertObject(owner, await loadRuntime(owner, { ids: [coreId] }), "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000 });

const SDK = readFileSync(new URL("../server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-sdk.js", import.meta.url), "utf8");
const MANIFEST = {
  manifestVersion: 2,
  name: "预览联调",
  agents: { writer: { description: "写周报" } },
  permissions: ["user.read", "assets.read", "data.user", "agents.chat:writer"],
  ontology: { use: ["core"] },
  tables: [{ name: "signups", title: "报名", scope: "user", columns: [{ name: "email", type: "text", required: true }, { name: "name", type: "text" }] }],
};
/** 预览里的应用：握手后依次调各项能力，结果挂在 window.result，状态写在页面上 */
const INDEX = `<!doctype html><meta charset="utf-8"><title>预览联调</title>
<body style="font:14px system-ui;margin:16px"><h1 style="font-size:18px">预览联调</h1><p id="status">连接中…</p><pre id="out" style="white-space:pre-wrap;font-size:12px"></pre>
<script type="module">
import { kumi } from "./kumi-sdk.js";
const out = {};
const status = document.getElementById("status");
try {
  out.info = await kumi.ready();
  out.view = kumi.host.view;
  out.user = await kumi.user.get();
  out.search = await kumi.assets.search("周报");
  out.describe = await kumi.ontology.describe();
  out.query = await kumi.ontology.query("marketing_initiative", {});
  out.inserted = await kumi.tables.signups.insert({ email: "wang@example.com", name: "小王" });
  out.rows = await kumi.tables.signups.query({});
  let streamed = "";
  out.chat = await kumi.agents.chat("writer", "写一句周报", { onDelta: (t) => (streamed += t) });
  out.streamed = streamed;
  status.textContent = "已连接 Kumi · 本体对象 " + out.query.rows.length + " 个 · " + kumi.ontology.sourceLabel(out.query);
} catch (e) {
  out.error = String(e && e.message || e);
  status.textContent = "无法连接 Kumi：" + out.error;
}
document.getElementById("out").textContent = JSON.stringify({ user: out.user, search: out.search && out.search.results && out.search.results.map((r) => r.name), rows: out.rows && out.rows.rows, chat: out.chat && out.chat.status }, null, 1);
window.result = out;
</script>`;

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createNetServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });

/** 在执行器里放项目、由模型起服务并 preview_app；返回预览地址与 details 里的预览凭据 */
async function previewInSandbox(executor: string, o: { explicitProject: boolean }) {
  process.env.CF_SANDBOX_URL = executor;
  resetSandboxCapabilityCache();
  // Kumi 会话的确认方式不能比「权限与执行」更宽松（安全复审 A）：先由所有者放开到这一档
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "sandbox" } })).status, 200);
  const s = await app.request("/sessions", "POST", { approvalMode: "sandbox" });
  assert.equal(s.status, 201, s.text);
  const sessionId: string = s.body.id;
  const proj = join(rootDir, ws, sessionId, "projects", "board");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "kumi-app.json"), JSON.stringify(MANIFEST));
  writeFileSync(join(proj, "index.html"), INDEX);
  writeFileSync(join(proj, "kumi-sdk.js"), SDK);
  const port = await freePort();
  const steps = [
    { name: "bash", args: { command: `cd projects/board && (nohup python3 -m http.server ${port} --bind 0.0.0.0 > ../pv.log 2>&1 < /dev/null & echo $! > ../pv.pid)` } },
    { name: "preview_app", args: { port, title: "预览联调", wait_seconds: 15, agents: { writer }, ...(o.explicitProject ? { project: "projects/board" } : {}) } },
  ];
  const results: string[] = [];
  model.setScript("kumi-preview", (i) => {
    if (!/起预览/.test(i.lastUser)) return { text: "标题" };
    const n = i.toolResults.length;
    results.splice(0, results.length, ...i.toolResults.map((r) => r.content));
    if (n < steps.length) return { calls: [{ id: `c${n}`, ...steps[n] }] };
    return { text: "预览好了" };
  });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "起预览" });
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId);
  const pidFile = join(rootDir, ws, sessionId, "projects", "pv.pid");
  if (existsSync(pidFile)) pids.push(Number(readFileSync(pidFile, "utf8").trim()));
  assert.equal(run.status, "completed", JSON.stringify(run) + results.join("\n"));
  const preview = JSON.parse(results[1].replace(/^\[step:[^\]]*\]\n/, ""));
  assert.equal(preview.url, `http://127.0.0.1:${port}/`);
  assert.equal(preview.kumiApp?.name, "预览联调", "结果里告诉模型这是 Kumi 应用的预览");
  assert.doesNotMatch(results[1], /kpv1\./, "预览凭据不进模型看到的结果");
  const { eventsOfRun } = await import("./helpers/db.ts");
  const finished = (await eventsOfRun(r.body.runId, "tool_finished")).map((e: any) => JSON.parse(e.data)).find((d: any) => d.name === "preview_app" || d.name === "预览应用");
  const handle: string = finished?.result?.details?.appPreview?.handle;
  assert.match(String(handle), /^kpv1\./, "details 里带预览凭据：" + JSON.stringify(finished));
  return { sessionId, url: preview.url as string, handle };
}

let hostJs = "";
async function hostBundle() {
  hostJs ||= (await build({ entryPoints: [new URL("../src/features/ui-host/previewHost.ts", import.meta.url).pathname], bundle: true, write: false, platform: "browser", format: "iife", globalName: "PreviewHost" })).outputFiles[0].text;
  return hostJs;
}

/**
 * Kumi 页面的源：真实的本机 HTTP 服务（/__preview_host 是宿主页，其余转给 Kumi 的 /api）。不用 Playwright 的 route 伪造——
 * 那样的文档没有地址，Chrome 的本地网络访问检查会把它当公网页面，拦下嵌入本机预览。
 */
async function kumiPageServer(js: string) {
  const http = await import("node:http");
  const page = `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="bar" style="font:13px system-ui;padding:8px 12px;border-bottom:1px solid #ddd">Kumi · 预览</div><div id="slot" style="height:calc(100vh - 36px)"></div><script>${js}</script>`;
  const target = new URL(app.base);
  const server = http.createServer((req, res) => {
    if (req.url === "/__preview_host") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
    const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host, origin: app.base } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** 真实 Chrome：Kumi 页面（与 Kumi 同源，带登录 cookie）用预览宿主嵌入预览，等应用跑完 */
async function runInBrowser(p: { url: string; handle: string }, shots?: string) {
  const js = await hostBundle();
  const host = await kumiPageServer(js);
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const out: Record<number, any> = {};
    for (const width of shots ? [420, 1280] : [1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } });
      const [name, value] = app.cookie.split("=");
      await ctx.addCookies([{ name, value, url: host.base }]);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e: Error) => errors.push(String(e)));
      if (process.env.PREVIEW_DEBUG) {
        page.on("requestfailed", (r: any) => console.log("requestfailed", r.url(), r.failure()?.errorText));
        page.on("console", (m: any) => console.log("console", m.text()));
        console.log("fetch from node:", await fetch(p.url).then((r) => r.status, (e) => String(e)));
      }
      await page.goto(`${host.base}/__preview_host`);
      // 用字符串脚本（tsx 编译出的函数带 __name，不能直接交给浏览器）
      const started = await page.evaluate(`(async () => {
        const frame = document.createElement("iframe");
        const r = await PreviewHost.startPreviewHost({
          handle: ${JSON.stringify(p.handle)},
          deps: { workspaceId: ${JSON.stringify(ws)}, locale: "zh", text: { failed: "调用失败", interrupted: "中断", needConfirm: "要确认", rejected: "拒绝" } },
          win: window,
          frameWindow: () => frame.contentWindow,
          origin: new URL(${JSON.stringify(p.url)}).origin,
          context: () => ({ theme: "light", locale: "zh-CN" }),
        });
        // 与 PreviewAppView 相同：宿主就绪后才挂运行窗口
        frame.setAttribute("sandbox", ${JSON.stringify(APP_FRAME_SANDBOX)});
        frame.style.cssText = "width:100%;height:100%;border:0";
        frame.src = ${JSON.stringify(p.url)};
        document.getElementById("slot").appendChild(frame);
        return { grant: r.grant && { ref: r.grant.ref, scopes: r.grant.scopes, name: r.grant.name }, error: r.error && r.error.message };
      })()`);
      let result: any;
      for (let i = 0; i < 300 && !result; i++) {
        const frame = page.frames().find((f: any) => f.url().startsWith(p.url));
        result = await (frame ?? page.frames()[1])?.evaluate("window.result").catch(() => undefined);
        if (!result) await new Promise((r) => setTimeout(r, 100));
      }
      if (shots) await page.screenshot({ path: join(shots, `preview-${width}.png`) });
      out[width] = { started, result, errors };
      await ctx.close();
    }
    return out;
  } finally {
    await browser.close();
    await host.close();
  }
}

function assertSdkWorked(started: any, result: any) {
  assert.ok(started.grant, "换到预览令牌：" + JSON.stringify(started));
  assert.match(started.grant.ref, /^preview:[0-9a-f]{32}$/);
  assert.ok(result, "预览里的应用跑完了");
  assert.equal(result.error, undefined, "预览里调 Kumi 不报错：" + result.error);
  assert.equal(result.info.appRef, started.grant.ref, "握手里有 ai.kumi/app 扩展");
  assert.equal(result.view, "page");
  assert.equal(result.user.user.id, ownerId, "以打开预览的人的身份");
  assert.equal(result.user.workspace.id, ws);
  assert.ok(result.search.results.some((r: any) => r.name === "10 月周报"), JSON.stringify(result.search));
  assert.ok(result.describe.ontologies?.length || result.describe.types?.length || JSON.stringify(result.describe).includes("marketing_initiative"), JSON.stringify(result.describe).slice(0, 300));
  assert.ok(result.query.rows.some((r: any) => r.name === "双 11 大促"), JSON.stringify(result.query).slice(0, 300));
  assert.ok(typeof result.query.source === "string" && result.query.source.length > 0, "本体结果带出处");
  assert.equal(result.inserted.email, "wang@example.com");
  assert.ok(result.rows.rows.some((r: any) => r.email === "wang@example.com"));
  assert.equal(result.chat.status, "completed", JSON.stringify(result.chat));
  assert.ok(result.streamed.length > 0, "agents.chat 流式片段到了预览里");
}

/** 修复前的样子（复现）：Kumi 页面只把预览地址嵌进来、没有宿主——应用握手没人应答，10 秒后报「没有连上 Kumi」 */
async function withoutHost(url: string) {
  const host = await kumiPageServer("");
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto(`${host.base}/__preview_host`);
    await page.evaluate(`(() => { const f = document.createElement("iframe"); f.src = ${JSON.stringify(url)}; document.getElementById("slot").appendChild(f); })()`);
    for (let i = 0; i < 150; i++) {
      const r = await page.frames().find((f: any) => f.url().startsWith(url))?.evaluate("window.result").catch(() => undefined);
      if (r) return r as { error?: string };
      await new Promise((res) => setTimeout(res, 100));
    }
    return undefined;
  } finally {
    await browser.close();
    await host.close();
  }
}

test("新协议执行器：preview_app 按监听端口的进程找到 kumi-app.json；预览里的 SDK 调 user / assets / ontology / tables / agents.chat 全部成功", { skip: noBrowser, timeout: 240_000 }, async () => {
  const p = await previewInSandbox(modernBase, { explicitProject: false });
  const before = await withoutHost(p.url);
  assert.match(String(before?.error), /没有连上 Kumi/, "没有宿主时（修复前的预览窗口）应用连不上 Kumi");
  const shots = "/tmp/kumi-durable/preview-sdk";
  mkdirSync(shots, { recursive: true });
  const out = await runInBrowser(p, shots);
  for (const w of [420, 1280]) {
    assertSdkWorked(out[w].started, out[w].result);
    assert.deepEqual(out[w].errors, []);
  }
});

test("旧协议执行器：preview_app 传 project；预览里的 SDK 同样全部成功", { skip: noBrowser, timeout: 240_000 }, async () => {
  const p = await previewInSandbox(legacyBase, { explicitProject: true });
  const out = await runInBrowser(p);
  assertSdkWorked(out[1280].started, out[1280].result);
});

test("安全边界：只给发起人本人、不能跨工作空间、匿名 401、令牌过期 / 篡改 / 凭据当令牌一律拒绝；预览数据只归预览者", { timeout: 120_000 }, async () => {
  const p = await previewInSandbox(modernBase, { explicitProject: true });
  const g = await app.request("/apps/preview/grant", "POST", { handle: p.handle });
  assert.equal(g.status, 200, g.text);
  assert.match(g.body.ref, /^preview:/);
  assert.deepEqual([...g.body.scopes].sort(), [...MANIFEST.permissions, "ontology.read:core"].sort(), "授权 = manifest 申请的全部权限（与发布后作者自动安装相同）");
  assert.ok(g.body.expiresAt - Date.now() <= 15 * 60_000 + 1000, "短期令牌");
  const call = (body: unknown, as?: { cookie?: string; headers?: Record<string, string> }) => app.request("/apps/preview/invoke", "POST", body, as);
  const ok = await call({ token: g.body.token, capability: "user.get", args: {} });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.value.user.id, ownerId);

  // 别的成员（同一工作空间）：凭据与令牌都不能用
  const member = await app.addMember("editor");
  assert.equal((await app.request("/apps/preview/grant", "POST", { handle: p.handle }, member)).status, 403);
  const stolen = await call({ token: g.body.token, capability: "user.get", args: {} }, member);
  assert.equal(stolen.status, 403, stolen.text);
  // 匿名
  const anon = await fetch(app.base + "/api/apps/preview/invoke", { method: "POST", headers: { "content-type": "application/json", origin: app.base }, body: JSON.stringify({ token: g.body.token, capability: "user.get", args: {} }) });
  assert.equal(anon.status, 401);
  // 应用令牌（工具后端用）不能调预览接口
  const { issueAppToken } = await import("../server/engine/apps/tokens.ts");
  const appTok = await issueAppToken(owner, "res:whatever", ["user.read"], 60_000);
  const viaAppToken = await fetch(app.base + "/api/apps/preview/invoke", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${appTok}` }, body: JSON.stringify({ token: g.body.token, capability: "user.get", args: {} }) });
  assert.equal(viaAppToken.status, 403);
  // 别的工作空间：同一个人建第二个工作空间，带着令牌切过去
  const ws2 = await app.request("/workspaces", "POST", { name: "第二空间" });
  assert.equal(ws2.status, 201, ws2.text);
  const cross = await call({ token: g.body.token, capability: "user.get", args: {} }, { headers: { "x-workspace-id": ws2.body.id } });
  assert.equal(cross.status, 403, cross.text);
  assert.equal((await app.request("/apps/preview/grant", "POST", { handle: p.handle }, { headers: { "x-workspace-id": ws2.body.id } })).status, 403);
  // 篡改、凭据当令牌、过期
  const [prefix, body, sig] = String(g.body.token).split(".");
  const forged = JSON.parse(Buffer.from(body, "base64url").toString());
  forged.exp = Date.now() + 10 * 365 * 86400_000;
  const tampered = await call({ token: `${prefix}.${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`, capability: "user.get", args: {} });
  assert.equal(tampered.status, 401);
  assert.equal((await call({ token: p.handle, capability: "user.get", args: {} })).status, 401, "凭据不能直接当令牌");
  const realNow = Date.now;
  Date.now = () => realNow() + 16 * 60_000;
  try {
    const expired = await call({ token: g.body.token, capability: "user.get", args: {} });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.code, "preview_token_expired");
  } finally {
    Date.now = realNow;
  }
  // 未声明的权限照样拒（与发布后同一条管线）
  const denied = await call({ token: g.body.token, capability: "data.get", args: { scope: "shared", key: "x" } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, "permission_denied");
  // 预览的数据表：只归预览者、私有
  const ins = await call({ token: g.body.token, capability: "tables.insert", args: { table: "signups", row: { email: "a@example.com" } } });
  assert.equal(ins.status, 200, ins.text);
  const { repo } = await import("../server/db/data-source.ts");
  const { AssetTables, Assets } = await import("../server/db/entities.ts");
  const t = await repo(AssetTables).findOneBy({ appRef: g.body.ref, name: "signups" });
  assert.ok(t);
  const a = await repo(Assets).findOneBy({ locatorId: t!.id });
  assert.equal(a?.ownerId, ownerId);
  assert.equal(a?.visibility, "private");
  // 每次调用复核会话编辑权（安全复审 O）：会话进了回收站，令牌还没过期也不能再用
  assert.equal((await app.request(`/sessions/${p.sessionId}`, "DELETE")).status, 200);
  const gone = await call({ token: g.body.token, capability: "user.get", args: {} });
  assert.ok(gone.status === 403 || gone.status === 404, `会话删了之后令牌失效：${gone.status} ${gone.text}`);
});

test("走查 s4c：预览打开期间心跳保活并报告状态——服务在：alive；服务停了：stopped；项目没了（执行环境被回收）：recycled；只给发起人", { timeout: 120_000 }, async () => {
  const p = await previewInSandbox(modernBase, { explicitProject: true });
  const status = (handle: string, as?: { cookie?: string; headers?: Record<string, string> }) => app.request("/apps/preview/status", "POST", { handle }, as);
  const live = await status(p.handle);
  assert.equal(live.status, 200, live.text);
  assert.deepEqual(live.body, { alive: true });
  const member = await app.addMember("editor");
  assert.equal((await status(p.handle, member)).status, 403, "只给发起预览的人");
  // 服务停了（项目还在）
  const pidFile = join(rootDir, ws, p.sessionId, "projects", "pv.pid");
  process.kill(Number(readFileSync(pidFile, "utf8").trim()));
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual((await status(p.handle)).body, { alive: false, reason: "stopped" });
  // 项目也没了：执行环境被回收（容器换了新的，磁盘是空的）
  const { rmSync } = await import("node:fs");
  rmSync(join(rootDir, ws, p.sessionId, "projects", "board"), { recursive: true, force: true });
  assert.deepEqual((await status(p.handle)).body, { alive: false, reason: "recycled" });
  assert.equal((await status("kpv1.bad.sig")).status, 400);
});
