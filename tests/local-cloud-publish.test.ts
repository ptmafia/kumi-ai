/**
 * 本地云的应用发布（npm run dev:local-cloud，docs/APPS.md「本地开发」）：Kumi 的发布代码 → 模拟的 Cloudflare API（落盘）→
 * workerd 里的真实分发 Worker / outbound Worker / 上传的包装器与 tools.js / 静态资源。端到端走一次：
 * 发布 → 浏览器式访问（子域名、SPA、出网被拦）→ Agent 调应用工具，工具用应用令牌回调本机 Kumi 存取数据；白名单外的主机被 outbound 拦住。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ToolInvocation } from "../server/engine/agent-types.ts";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { startFakeCloudflare } from "../sandbox/local-cloud/cf-api.mjs";
import { startLocalEdge } from "../sandbox/local-cloud/edge.mjs";

const SECRET = "local-cloud-dispatch-secret";
const CF = {
  token: "local-cf-token",
  accountId: "local",
  namespace: "kumi-apps-local",
};
await setupTestDb("local-cloud-publish");
const dir = mkdtempSync(join(tmpdir(), "kumi-local-cloud-"));
let edge: Awaited<ReturnType<typeof startLocalEdge>> | undefined;
const cf = await startFakeCloudflare({
  ...CF,
  dir,
  onChange: (s) => edge?.scriptChanged(s),
});
edge = await startLocalEdge({
  scripts: cf.scripts,
  scriptsDir: dir,
  secret: SECRET,
  readKv: (key) => cf.kvGet(key),
});
Object.assign(process.env, {
  CF_DISPATCH_SECRET: SECRET,
  CF_API_BASE: cf.base,
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: edge.template,
});
const { handleApi } = await import("../server/api");
const kumi = http.createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => kumi.listen(0, "127.0.0.1", r));
process.env.KUMI_PUBLIC_URL = `http://127.0.0.1:${(kumi.address() as any).port}`;
after(async () => {
  kumi.close();
  await edge!.close();
  await cf.close();
  await teardownTestDb();
  for (const k of ["CF_DISPATCH_SECRET", "CF_API_BASE", "CF_ACCOUNT_ID", "CF_API_TOKEN", "CF_PUBLISH_NAMESPACE", "CF_PUBLISH_URL_TEMPLATE", "KUMI_PUBLIC_URL"])
    delete process.env[k];
  rmSync(dir, { recursive: true, force: true });
});

const { now } = await import("../server/store");
const { addAgent } = await import("./helpers/apps.ts");
const apps = await import("../server/engine/apps/installs");
const { invokeCapability } = await import("../server/engine/apps/capabilities");
const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
const { platformPublishConfig } = await import("../server/engine/cloudflare-platform");
const { parseManifest } = await import("../server/engine/apps/manifest");
const { compileTools } = await import("../server/engine/tools");
const { BACKGROUND_CONTEXT: cc } = await import("../server/engine/agent-types.ts");
import type { ToolContext } from "../server/engine/tools";

const workspaceId = "ws_local_cloud";
const { ctx } = await seedWorkspace({
  workspaceId,
  userId: "u_local_cloud",
  name: "Local cloud",
});
const agentId = await addAgent(ctx, "本地云 Agent");

// 页面里的脚本与工具都试着出网：浏览器访问（白名单为空）与工具调用（白名单 = network + Kumi 主机）都只能访问被允许的主机
const TOOLS_JS = `export default {
  async save(args, { kumi }) { await kumi.data.user.set(args.key, args.value); return { saved: true }; },
  async lookup(args, { kumi }) { return { note: await kumi.data.user.get(args.key) }; },
  async probe() { const r = await fetch("https://blocked.example.org/"); return { status: r.status, body: (await r.text()).slice(0, 80) }; },
};`;
const manifest = parseManifest({
  manifestVersion: 2,
  name: "本地笔记",
  permissions: ["data.user"],
  tools: [
    {
      name: "save",
      description: "保存",
      parameters: {
        type: "object",
        properties: { key: { type: "string" }, value: { type: "string" } },
      },
      effect: "write",
    },
    {
      name: "lookup",
      description: "查",
      parameters: { type: "object", properties: { key: { type: "string" } } },
      effect: "read",
    },
    {
      name: "probe",
      description: "试出网",
      parameters: { type: "object", properties: {} },
      effect: "read",
    },
  ],
  network: ["api.example.com"],
});

// 准备都在顶层做完再定义测试（测试开始跑后顶层还在 await 会被 after 抢先收尾）
const cfg = platformPublishConfig();
const app = await publishFilesAsApp(
  ctx,
  cfg!,
  "notes",
  {
    "/index.html": Buffer.from("<h1>本地笔记</h1>"),
    "/.kumi/tools.js": Buffer.from(TOOLS_JS),
  },
  { manifest, spa: true } as any,
);
// 客户自定义域名：两个落地页脚本 + 路径表 KV（根 / 与 /spring），由 workerd 里的分发 Worker 按最长前缀分发
const { publishStaticSite } = await import("../server/engine/cloudflare-publish");
const { putRoutes } = await import("../server/domains/kv.ts");
const page = (title: string) => ({ "/index.html": Buffer.from(`<link rel="stylesheet" href="css/a.css"><h1>${title}</h1><img src="img/a.svg">`), "/css/a.css": Buffer.from(`h1{content:"${title}"}`), "/img/a.svg": Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><title>${title}</title></svg>`) });
await publishStaticSite(cfg!, "lpp-00000000000000000000000000000001", page("根页面"), {});
await publishStaticSite(cfg!, "lpp-00000000000000000000000000000002", page("春季页面"), {});
const kvCfg = { zoneId: "local-saas", kvNamespaceId: cf.kvNamespace, dispatchWorker: "kumi-dispatch", publish: { accountId: CF.accountId, apiToken: CF.token } };
// 春季页同时用作这个域名的 404 页；go.brand.localhost 整个跳到 lp.brand.localhost
await putRoutes("lp.brand.localhost", { routes: { "/": { script: "lpp-00000000000000000000000000000001", lastmod: "2026-11-20T08:00:00Z" }, "/spring": { script: "lpp-00000000000000000000000000000002" }, "/hidden": { script: "lpp-00000000000000000000000000000001", noindex: true } }, notFound: "lpp-00000000000000000000000000000002" }, { v: 1, h: "t" }, kvCfg);
await putRoutes("go.brand.localhost", { routes: {}, redirect: "lp.brand.localhost" }, { v: 1, h: "t" }, kvCfg);
// 落地页的应用发布地址 lp-<slug> 经 alias:<slug> 找到按页面 id 稳定的脚本（第 1 期整改 A1）；春季页发在客户域名上：script: 键让应用发布地址 301 过去
const { putKey } = await import("../server/domains/kv.ts");
await putKey("alias:rootpage01", { script: "lpp-00000000000000000000000000000001" }, { h: "t" }, kvCfg);
await putKey("alias:springpage1", { script: "lpp-00000000000000000000000000000002" }, { h: "t" }, kvCfg);
await putKey("script:lpp-00000000000000000000000000000002", { to: "http://lp.brand.localhost/spring/" }, { h: "t" }, kvCfg);
const ref = apps.refOf(app.id);
await apps.autoInstallForCreator(ctx, ref, {});
await apps.updateInstall(ctx, ref, { toolAgents: [agentId] });
await insertRow("sessions", {
  id: "s_lc",
  workspaceId,
  agentId,
  name: "s",
  createdAt: now(),
  updatedAt: now(),
});
await insertRow("runs", {
  id: "run_lc",
  workspaceId,
  sessionId: "s_lc",
  status: "running",
  mode: "live",
  snapshot: "{}",
  createdAt: now(),
});

test("本地云的地址模板被接受（http://{name}.apps.localhost:<端口>/，子域名形式）", () => {
  assert.ok(cfg, "platformPublishConfig 接受 *.localhost 的 http 模板");
  assert.match(cfg!.urlTemplate, /^http:\/\/\{name\}\.apps\.localhost:\d+\/$/);
});

test("发布 → 打开发布地址：workerd 里的分发 Worker 按子域名分给应用，静态资源与 SPA 回退由资产服务提供", async () => {
  const url = (app.data as any).url as string;
  assert.match(url, /^http:\/\/a-[0-9a-f]{8}-[a-z0-9-]+\.apps\.localhost:\d+\/$/);
  const home = await fetch(url);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /本地笔记/);
  const deep = await fetch(new URL("some/route", url), {
    headers: { "sec-fetch-mode": "navigate", accept: "text/html" },
  });
  assert.equal(deep.status, 200, "SPA 深链接回退到 index.html");
  // /.kumi/ 下的工具源码不作为静态资源对外暴露；直接打 /__kumi/ 没有签名被分发 Worker 拒绝
  assert.doesNotMatch(await (await fetch(new URL(".kumi/tools.js", url))).text(), /kumi\.data\.user/);
  assert.equal(
    (
      await fetch(new URL("__kumi/tools/save", url), {
        method: "POST",
        body: "{}",
      })
    ).status,
    403,
  );
  assert.equal((await fetch(`http://a-00000000-nope.apps.localhost:${edge!.port}/`)).status, 404, "不存在的应用 404");
});

const tcFor = (): ToolContext => ({
  ctx,
  agentId,
  runId: "run_lc",
  sessionId: "s_lc",
  skills: [],
  activated: new Map(),
  labels: new Map(),
  approvalPolicy: new Map(),
  idempotent: new Map(),
  depth: 0,
  chain: [agentId],
  mcpServers: [],
  mcpConnections: [],
});
const inv: ToolInvocation = {
  invocationId: "i",
  operationId: "run_lc",
  turnId: "t",
  getMemo: async () => undefined,
  setMemo: async () => {},
};
const call = async (name: string, args: unknown) => {
  const tc = tcFor();
  const t = (await compileTools(tc)).find((x) => x.name.endsWith(`__${name}`))!;
  const r = await t.execute("c", args, () => {}, tc, inv, cc);
  return {
    isError: (r as any).isError === true,
    value: JSON.parse((r.content as any[])[0].text),
  };
};

test("应用工具：Kumi 签名 → 分发 Worker 验签 → tools.js 用应用令牌回调本机 Kumi（不需要隧道）存取数据", async () => {
  assert.deepEqual((await call("save", { key: "k1", value: "第一条" })).value, {
    saved: true,
  });
  assert.deepEqual((await call("lookup", { key: "k1" })).value, {
    note: "第一条",
  });
  assert.equal(await invokeCapability(ctx, ref, "data.get", { scope: "user", key: "k1" }, () => {}), "第一条", "数据确实存进了 Kumi");
});

test("出网白名单在 workerd 里真实生效：工具访问白名单外的主机被 outbound Worker 拦成 403", async () => {
  const r = await call("probe", {});
  assert.equal(r.isError, false);
  assert.equal(r.value.status, 403);
  assert.match(r.value.body, /blocked\.example\.org/);
});

test("客户自定义域名（workerd）：*.localhost 按路径表最长前缀分给 lpp-* 脚本，子资源去掉前缀；无尾斜杠 301；robots / sitemap 生成；没有的路径回域名自己的 404 页；整域跳转；/__kumi/ 与未知主机中性 404", async () => {
  const base = `http://lp.brand.localhost:${edge!.port}`;
  const root = await fetch(`${base}/`);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /根页面/);
  assert.match(await (await fetch(`${base}/css/a.css`)).text(), /根页面/);
  const spring = await fetch(`${base}/spring/`);
  assert.equal(spring.status, 200);
  assert.match(await spring.text(), /春季页面/);
  assert.match(await (await fetch(`${base}/spring/img/a.svg`)).text(), /春季页面/);
  assert.match(await (await fetch(`${base}/spring/css/a.css`)).text(), /春季页面/);
  const redirect = await fetch(`${base}/spring?x=1`, { redirect: "manual" });
  assert.equal(redirect.status, 301);
  assert.equal(redirect.headers.get("location"), `${base}/spring/?x=1`);
  // robots.txt / sitemap.xml：页面没有自带，按路径表生成（跳过 noindex 与 404 页）
  const robots = await fetch(`${base}/robots.txt`);
  assert.equal(robots.status, 200);
  assert.equal(await robots.text(), `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`);
  const map = await (await fetch(`${base}/sitemap.xml`)).text();
  assert.match(map, new RegExp(`<url><loc>${base}/</loc><lastmod>2026-11-20T08:00:00Z</lastmod></url>`));
  assert.doesNotMatch(map, /spring|hidden/);
  // 没有的路径：以 404 返回春季页，插 <base href="/spring/">，它的图片按 /spring/ 加载
  const lost = await fetch(`${base}/no/such/page`);
  assert.equal(lost.status, 404);
  const lostHtml = await lost.text();
  assert.match(lostHtml, /^<base href="\/spring\/"><link rel="stylesheet" href="css\/a.css"><h1>春季页面<\/h1>/);
  assert.match(await (await fetch(new URL("img/a.svg", new URL("/spring/", base)))).text(), /春季页面/);
  // 整个域名跳到 lp.brand.localhost（保留端口、路径与查询串）
  const go = await fetch(`http://go.brand.localhost:${edge!.port}/spring/x?y=1`, { redirect: "manual" });
  assert.equal(go.status, 301);
  assert.equal(go.headers.get("location"), `${base}/spring/x?y=1`);
  for (const url of [`${base}/__kumi/tools/save`, `http://other.brand.localhost:${edge!.port}/robots.txt`, `http://other.brand.localhost:${edge!.port}/`]) {
    const r = await fetch(url, { method: url.includes("__kumi") ? "POST" : "GET", ...(url.includes("__kumi") ? { body: "{}" } : {}) });
    assert.equal(r.status, 404, url);
    assert.equal(r.headers.get("x-robots-tag"), "noindex");
    assert.doesNotMatch(await r.text(), /kumi/i);
  }
  // 应用发布地址：lp-<slug> 经 alias 出页（每个脚本单独的 Miniflare 实例，各出各的内容）；发在客户域名上的 301 过去，保留子路径与查询串；脚本名不能直接访问
  assert.match(await (await fetch(`http://lp-rootpage01.apps.localhost:${edge!.port}/`)).text(), /根页面/);
  const moved = await fetch(`http://lp-springpage1.apps.localhost:${edge!.port}/img/a.svg?v=1`, { redirect: "manual" });
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get("location"), "http://lp.brand.localhost/spring/img/a.svg?v=1");
  assert.equal((await fetch(`http://lpp-00000000000000000000000000000001.apps.localhost:${edge!.port}/`)).status, 404);
  assert.equal((await fetch(`http://lp-nosuchpage1.apps.localhost:${edge!.port}/`)).status, 404);
  assert.equal((await fetch(`http://a-00000000-nope.apps.localhost:${edge!.port}/`)).status, 404);
});

test("下线：脚本换成墓碑后所有路径 410", async () => {
  const { unpublishScript } = await import("../server/engine/cloudflare-publish");
  const url = (app.data as any).url as string;
  await unpublishScript(cfg!, (app.data as any).scriptName);
  assert.equal((await fetch(url)).status, 410);
});
