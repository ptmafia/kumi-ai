/**
 * Cloudflare Workers for Platforms 发布（2026-10-06 用户需求：发布后直接嵌入自己的应用）。
 * 后端是 tests/helpers/fake-cloudflare.ts（按官方 API 格式校验）；真实账号的验证见交付说明。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows, eventsOfRun } from "./helpers/db.ts";

await setupTestDb("cf-publish");
const { startFakeCloudflare } = await import("./helpers/fake-cloudflare");
const CF = { token: "cf-test-token", accountId: "acct123", namespace: "kumi-test" };
const fake = await startFakeCloudflare(CF);
process.env.CF_API_BASE = fake.base;
// 平台内置：Cloudflare 凭据只在服务端 env，工作空间只有「启用应用发布」开关
const urlTemplate = "https://{name}.apps.example.com/";
Object.assign(process.env, { CF_ACCOUNT_ID: CF.accountId, CF_API_TOKEN: CF.token, CF_PUBLISH_NAMESPACE: CF.namespace, CF_PUBLISH_URL_TEMPLATE: urlTemplate });
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { addResource, resource, now, encrypt } = await import("../server/store");
const { publishStaticSite, deletePublishedScript, unpublishScript, unpublishApp, publishScriptName, assetHashOf, publishSettingsFor, publishAsset } = await import("../server/engine/cloudflare-publish");
const { storeAssetBytes } = await import("../server/engine/assets");
const { compileTools, toolNeedsApproval } = await import("../server/engine/tools");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, prepareSandbox } = await import("../server/engine/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { ToolContext } from "../server/engine/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_cf_publish";
await seedWorkspace({ workspaceId, userId: "u_cf", name: "CF" });
const ctx: Context = { workspaceId, userId: "u_cf", role: "owner" };
const cc = BACKGROUND_CONTEXT;
const cfg = { accountId: CF.accountId, namespace: CF.namespace, apiToken: CF.token, urlTemplate };
async function configurePublish(enabled = true) {
  await updateRows("workspaces", { id: workspaceId }, {
    settings: JSON.stringify({ sandboxMode: "e2b", publish: { enabled } }),
    secret: encrypt("e2b-key"),
  });
}

test("publishSettingsFor：平台 env 配齐且工作空间开启时才可用；凭据来自 env，工作空间里存的旧凭据不再生效", async () => {
  await configurePublish(false);
  assert.equal(await publishSettingsFor(ctx), undefined, "工作空间没开启");
  await configurePublish(true);
  assert.deepEqual(await publishSettingsFor(ctx), cfg);
  const saved = process.env.CF_API_TOKEN;
  delete process.env.CF_API_TOKEN;
  try {
    assert.equal(await publishSettingsFor(ctx), undefined, "平台没配凭据");
    await updateRows("workspaces", { id: workspaceId }, {
      settings: JSON.stringify({ publish: { enabled: true, provider: "cloudflare-wfp", accountId: CF.accountId, namespace: CF.namespace, urlTemplate, tokenEnc: encrypt(CF.token) } }),
    });
    assert.equal(await publishSettingsFor(ctx), undefined, "旧版工作空间自带的凭据不再使用");
  } finally {
    process.env.CF_API_TOKEN = saved;
  }
});

test("assetHashOf：sha256(base64 内容 + 扩展名) 的前 32 位（与 Cloudflare 文档的直传示例一致）", async () => {
  const { createHash } = await import("node:crypto");
  const bytes = strToU8("<h1>x</h1>");
  assert.equal(assetHashOf("/index.html", bytes), createHash("sha256").update(Buffer.from(bytes).toString("base64") + "html").digest("hex").slice(0, 32));
  assert.match(assetHashOf("/a/b", bytes), /^[a-f0-9]{32}$/);
});

test("publishScriptName：按工作空间隔离、只含小写字母数字与连字符、长度受限", () => {
  const a = publishScriptName("ws_alpha", "u1", "我的 Todo App!");
  const b = publishScriptName("ws_beta", "u1", "我的 Todo App!");
  assert.notEqual(a, publishScriptName("ws_alpha", "u2", "我的 Todo App!"), "同空间不同作者的脚本名不同");
  assert.match(a, /^[a-z0-9-]{3,63}$/);
  assert.notEqual(a, b, "不同工作空间同名应用的脚本名不同");
  assert.match(a, /-todo-app-[a-f0-9]{6}$/, "含非 ASCII 字符的名字：可读部分 + 名字哈希");
});

test("publishScriptName：中文等非 ASCII 名字不会撞到同一个脚本名（审查 I3）；纯 ASCII 名字保持可读", () => {
  const names = ["周报助手", "记账", "周报 助手", "!!!", "???"];
  const scripts = names.map((n) => publishScriptName("ws_1", "u1", n));
  assert.equal(new Set(scripts).size, names.length, scripts.join(" "));
  for (const s of scripts) assert.match(s, /^[a-z0-9-]{1,63}$/);
  assert.equal(publishScriptName("ws_1", "u1", "shop"), publishScriptName("ws_1", "u1", "Shop"), "大小写不同的 ASCII 名字仍是同一个应用");
  assert.match(publishScriptName("ws_1", "u1", "My Shop"), /-my-shop$/);
});

test("publishStaticSite：上传会话 → 分桶上传 → 带资产完成令牌部署脚本（SPA 回退）；再次发布只传变化的文件；删除下线", async () => {
  const files = { "/index.html": strToU8("<h1>你好</h1><script src=\"/app.js\"></script>"), "/app.js": strToU8("console.log(1)") };
  const r = await publishStaticSite(cfg, "a-test-site", files, { spa: true });
  assert.equal(r.url, "https://a-test-site.apps.example.com/");
  assert.equal(r.fileCount, 2);
  const s = fake.scripts.get("a-test-site")!;
  assert.equal(s.metadata.main_module, "worker.js");
  assert.ok(s.metadata.compatibility_date);
  assert.deepEqual(s.metadata.bindings, [{ type: "assets", name: "ASSETS" }]);
  assert.equal(s.metadata.assets.config.not_found_handling, "single-page-application");
  assert.match(s.modules["worker.js"], /env\.ASSETS\.fetch/);
  assert.match(fake.fetchApp("a-test-site", "/")!.body, /你好/);
  assert.equal(fake.fetchApp("a-test-site", "/some/route")!.body, fake.fetchApp("a-test-site", "/")!.body, "SPA 路由回退到 index.html");
  const before = fake.calls.filter((c) => c.path.endsWith("/workers/assets/upload")).length;
  await publishStaticSite(cfg, "a-test-site", { ...files, "/app.js": strToU8("console.log(2)") }, { spa: true });
  assert.equal(fake.calls.filter((c) => c.path.endsWith("/workers/assets/upload")).length, before + 1, "只有变化的文件要上传");
  await deletePublishedScript(cfg, "a-test-site");
  assert.equal(fake.scripts.has("a-test-site"), false);
  await deletePublishedScript(cfg, "a-test-site"); // 已不存在：不报错
  await assert.rejects(publishStaticSite({ ...cfg, apiToken: "wrong" }, "a-x", files, {}), /Authentication|401|令牌/);
  await assert.rejects(publishStaticSite(cfg, "a-x", { "/app.js": strToU8("1") }, {}), /index\.html/);
});

test("publishAsset：HTML 资产直接发布；项目 zip 取 dist/build/out/根目录的 index.html 所在目录发布；需要构建的项目给出原因；产出 app 资产，重复发布更新同一条", async () => {
  await configurePublish();
  assert.ok(await publishSettingsFor(ctx));
  const html = await addResource(ctx, "artifact", "销售看板", { format: "html", content: "<h1>看板</h1>", description: "", agentId: "", sessionId: "" });
  const app1 = await publishAsset(ctx, html.id, { name: "sales-board" });
  const a1 = await resource(ctx, app1.id, "artifact");
  assert.equal(a1.data.format, "app");
  assert.equal(a1.data.url, `https://${a1.data.scriptName}.apps.example.com/`);
  assert.equal(a1.data.provider, "cloudflare-wfp");
  assert.equal(a1.data.sourceAssetId, html.id);
  assert.match(fake.fetchApp(a1.data.scriptName, "/")!.body, /看板/);
  const again = await publishAsset(ctx, html.id, { name: "sales-board" });
  assert.equal(again.id, app1.id, "同名重复发布更新同一条应用资产");
  const zip = zipSync({ "todo/package.json": strToU8("{}"), "todo/dist/index.html": strToU8("<h1>待办</h1>"), "todo/dist/assets/a.js": strToU8("1"), "todo/src/main.ts": strToU8("x") });
  const zipSha = await storeAssetBytes(ctx, zip);
  const z = await addResource(ctx, "artifact", "todo.zip", { format: "file", content: "", fileName: "todo.zip", mimeType: "application/zip", size: zip.byteLength, sha: zipSha, description: "", agentId: "", sessionId: "" });
  const app2 = await publishAsset(ctx, z.id, { name: "todo" });
  const s2 = fake.scripts.get((await resource(ctx, app2.id, "artifact")).data.scriptName)!;
  assert.deepEqual(Object.keys(s2.assets).sort(), ["/assets/a.js", "/index.html"], "只发布 dist 里的文件");
  const src = zipSync({ "raw/package.json": strToU8('{"scripts":{"build":"vite build"}}'), "raw/src/main.ts": strToU8("x") });
  const srcSha = await storeAssetBytes(ctx, src);
  const raw = await addResource(ctx, "artifact", "raw.zip", { format: "file", content: "", fileName: "raw.zip", mimeType: "application/zip", size: src.byteLength, sha: srcSha, description: "", agentId: "", sessionId: "" });
  await assert.rejects(publishAsset(ctx, raw.id, { name: "raw" }), /构建/);
});

test("publish_app 工具：需审批；把沙箱里构建好的目录发布出去，产出 app 资产并发 artifact_created", async () => {
  await configurePublish();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const agent = await addResource(ctx, "agent", "发布 Agent", {
      description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
      memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
      timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
      temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    } as AgentConfig);
    await insertRow("sessions", { id: "s_cf", workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    await insertRow("runs", { id: "run_cf", workspaceId, sessionId: "s_cf", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
    const tc: ToolContext = { ctx, agentId: agent.id, runId: "run_cf", sessionId: "s_cf", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, "s_cf", []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    await setup.env.writeFile("/home/user/projects/shop/dist/index.html", "<h1>小店</h1>", cc);
    await setup.env.writeFile("/home/user/projects/shop/dist/logo.svg", "<svg/>", cc);
    const tool = (await compileTools(tc)).find((t) => t.name === "publish_app");
    assert.ok(tool, "配置了发布且有沙箱时应编译出 publish_app");
    assert.equal(await toolNeedsApproval(tc, "publish_app"), true);
    const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_cf", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
    const r = await tool!.execute("c", { path: "/home/user/projects/shop/dist", name: "shop" }, () => {}, tc, inv, cc);
    const out = JSON.parse((r.content as any[])[0].text);
    assert.equal(out.published, true);
    assert.match(out.url, /^https:\/\/[a-z0-9-]+-shop\.apps\.example\.com\/$/);
    assert.match(out.embed, /<iframe src="https:\/\/[a-z0-9-]+-shop\.apps\.example\.com\/"/);
    const app = await resource(ctx, out.id, "artifact");
    assert.equal(app.data.format, "app");
    assert.ok((await eventsOfRun("run_cf")).some((e: any) => e.type === "artifact_created"));
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("下线用墓碑版本覆盖（不删除脚本）：所有路径返回 410；app 资产标记已下线；再次发布恢复（实测：删除脚本后旧内容会从边缘缓存继续返回 5 分钟以上）", async () => {
  await configurePublish();
  const html = await addResource(ctx, "artifact", "临时页", { format: "html", content: "<h1>临时</h1>", description: "", agentId: "", sessionId: "" });
  const app = await publishAsset(ctx, html.id, { name: "tmp-page" });
  const script = (await resource(ctx, app.id, "artifact")).data.scriptName;
  assert.equal(fake.fetchApp(script, "/")!.status, 200);
  await unpublishApp(ctx, app.id);
  const s = fake.scripts.get(script)!;
  assert.ok(s, "脚本仍在（墓碑版本），没有被删除");
  assert.equal(s.metadata.assets, undefined, "墓碑不带静态资源");
  assert.match(s.modules["worker.js"], /410/);
  const after = await resource(ctx, app.id, "artifact");
  assert.ok(after.data.unpublishedAt > 0);
  await publishAsset(ctx, html.id, { name: "tmp-page" });
  assert.equal(fake.scripts.get(script)!.metadata.assets !== undefined, true, "再次发布恢复成静态资源版本");
  assert.equal((await resource(ctx, app.id, "artifact")).data.unpublishedAt, undefined);
  await unpublishScript(cfg, "a-never-published"); // 不存在的脚本也能写墓碑（无副作用）
});

test("工作空间关掉应用发布后：不能再发布，但已发布的应用仍能下线（下线用平台凭据，不依赖开关）", async () => {
  await configurePublish(true);
  const html = await addResource(ctx, "artifact", "开关页", { format: "html", content: "<h1>开关</h1>", description: "", agentId: "", sessionId: "" });
  const app = await publishAsset(ctx, html.id, { name: "toggle-page" });
  await configurePublish(false);
  await assert.rejects(publishAsset(ctx, html.id, { name: "toggle-page" }), /应用发布/);
  await unpublishApp(ctx, app.id);
  assert.equal(fake.fetchApp((await resource(ctx, app.id, "artifact")).data.scriptName, "/")!.status, 410);
});

test("网络层断开会重试（实测本机到 api.cloudflare.com 偶发 fetch failed）；一直连不上才报错；HTTP 错误不重试", async () => {
  const site = { "/index.html": Buffer.from("<h1>重试</h1>") };
  fake.dropNext(2);
  const r = await publishStaticSite(cfg, publishScriptName(workspaceId, "u_cf", "retry-site"), site, { spa: false });
  assert.equal(fake.fetchApp(r.scriptName, "/")!.status, 200);
  fake.dropNext(50);
  await assert.rejects(publishStaticSite(cfg, publishScriptName(workspaceId, "u_cf", "retry-site-2"), site, { spa: false }), /连接 Cloudflare API 失败/);
  fake.dropNext(0);
  const before = fake.calls.length;
  await assert.rejects(publishStaticSite({ ...cfg, apiToken: "wrong" }, publishScriptName(workspaceId, "u_cf", "retry-site-3"), site, { spa: false }), /Cloudflare API 调用失败/);
  assert.equal(fake.calls.length - before, 1, "HTTP 错误只调用一次");
});

test("publish_app 读项目里的 kumi-app.json：manifest 存进应用、作者自动安装并固定、插槽默认绑定当前 Agent；manifest 不合法时不发布", async () => {
  await configurePublish();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const agent = await addResource(ctx, "agent", "做应用的 Agent", {
      description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
      memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
      timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
      temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    } as AgentConfig);
    await insertRow("sessions", { id: "s_mf", workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    await insertRow("runs", { id: "run_mf", workspaceId, sessionId: "s_mf", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
    const tc: ToolContext = { ctx, agentId: agent.id, runId: "run_mf", sessionId: "s_mf", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, "s_mf", []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    const manifest = { manifestVersion: 2, name: "周报助手", description: "写周报", agents: { writer: { description: "写周报的 Agent" } }, permissions: ["agents.chat:writer", "data.user"] };
    await setup.env.writeFile("/home/user/projects/weekly/kumi-app.json", JSON.stringify(manifest), cc);
    await setup.env.writeFile("/home/user/projects/weekly/dist/index.html", "<h1>周报</h1>", cc);
    const tool = (await compileTools(tc)).find((t) => t.name === "publish_app")!;
    const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_mf", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
    const r = await tool.execute("c", { path: "/home/user/projects/weekly/dist", name: "weekly" }, () => {}, tc, inv, cc);
    const out = JSON.parse((r.content as any[])[0].text);
    assert.equal(out.published, true, JSON.stringify(out));
    assert.equal(out.appUrl, `#/apps/res:${out.id}`);
    const app = await resource(ctx, out.id, "artifact");
    assert.equal(app.data.manifest.name, "周报助手");
    assert.deepEqual(app.data.manifest.permissions, ["agents.chat:writer", "data.user"]);
    const { getInstall, refOf, pinnedApps } = await import("../server/engine/apps/installs");
    const st = await getInstall(ctx, refOf(out.id));
    assert.equal(st.installed, true);
    assert.deepEqual(st.agentBindings, { writer: agent.id });
    assert.ok((await pinnedApps(ctx)).some((p) => p.ref === refOf(out.id)));

    // manifest 不合法：工具返回错误，不发布
    const before = fake.scripts.size;
    await setup.env.writeFile("/home/user/projects/bad/kumi-app.json", JSON.stringify({ ...manifest, backend: { main: "w.js" } }), cc);
    await setup.env.writeFile("/home/user/projects/bad/dist/index.html", "<h1>bad</h1>", cc);
    await assert.rejects(tool.execute("c2", { path: "/home/user/projects/bad/dist", name: "bad-app" }, () => {}, tc, inv, cc), /暂不支持应用后端/);
    assert.equal(fake.scripts.size, before);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("资产库「发布为应用」：没有 manifest 的 HTML 成为纯展示应用，作者自动安装", async () => {
  await configurePublish();
  const html = await addResource(ctx, "artifact", "活动页", { format: "html", content: "<h1>活动</h1>", description: "", agentId: "", sessionId: "" });
  const app = await publishAsset(ctx, html.id, { name: "promo-page" });
  assert.deepEqual(app.data.manifest.permissions, []);
  assert.equal(app.data.manifest.name, "promo-page");
  const { getInstall, refOf } = await import("../server/engine/apps/installs");
  assert.equal((await getInstall(ctx, refOf(app.id))).installed, true);
});

test("发布时把构建产物打成 zip 存进资产文件库（bundleSha），readAppBundle 原样还原——商店上架快照用它", async () => {
  await configurePublish();
  const { publishFilesAsApp, readAppBundle } = await import("../server/engine/cloudflare-publish");
  const files = { "/index.html": Buffer.from("<h1>包</h1>"), "/assets/app.js": Buffer.from("console.log(1)") };
  const app = await publishFilesAsApp(ctx, cfg, "bundle-app", files, {});
  assert.match(app.data.bundleSha, /^[a-f0-9]{64}$/);
  const back = await readAppBundle(ctx, app.id);
  assert.deepEqual(Object.keys(back).sort(), ["/assets/app.js", "/index.html"]);
  assert.equal(Buffer.from(back["/index.html"]).toString(), "<h1>包</h1>");
});

test("带工具的应用：/.kumi/tools.js 作为模块与包装器一起上传，不当静态资源；构建产物里保留它（商店快照要用）", async () => {
  await configurePublish();
  const { publishFilesAsApp, readAppBundle } = await import("../server/engine/cloudflare-publish");
  const tools = "export default { async hello() { return 1; } };";
  const app = await publishFilesAsApp(ctx, cfg, "tools-app", { "/index.html": Buffer.from("<h1/>"), "/.kumi/tools.js": Buffer.from(tools) }, {});
  const s = fake.scripts.get(app.data.scriptName)!;
  assert.equal(s.modules["tools.js"], tools);
  assert.match(s.modules["worker.js"], /import tools from "\.\/tools\.js"/);
  assert.deepEqual(Object.keys(s.assets).sort(), ["/index.html"], "工具源码不对外暴露成静态文件");
  assert.equal(app.data.fileCount, 1);
  assert.equal(Buffer.from((await readAppBundle(ctx, app.id))["/.kumi/tools.js"]).toString(), tools);
  const plain = await publishFilesAsApp(ctx, cfg, "plain-app", { "/index.html": Buffer.from("<h1/>") }, {});
  assert.equal(fake.scripts.get(plain.data.scriptName)!.modules["tools.js"], undefined);
});

test("publish_app：manifest 声明了工具就要有 tools.js（kumi-app.json 旁），否则不发布", async () => {
  await configurePublish();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const agent = await addResource(ctx, "agent", "工具 Agent", {
      description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
      memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
      timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
      temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    } as AgentConfig);
    await insertRow("sessions", { id: "s_tl", workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    await insertRow("runs", { id: "run_tl", workspaceId, sessionId: "s_tl", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
    const tc: ToolContext = { ctx, agentId: agent.id, runId: "run_tl", sessionId: "s_tl", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, "s_tl", []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    const manifest = { manifestVersion: 2, name: "带工具", tools: [{ name: "hello", description: "打招呼", parameters: { type: "object", properties: {} }, effect: "read" }] };
    await setup.env.writeFile("/home/user/projects/t1/kumi-app.json", JSON.stringify(manifest), cc);
    await setup.env.writeFile("/home/user/projects/t1/dist/index.html", "<h1/>", cc);
    const tool = (await compileTools(tc)).find((t) => t.name === "publish_app")!;
    const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_tl", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
    await assert.rejects(tool.execute("c", { path: "/home/user/projects/t1/dist", name: "t1" }, () => {}, tc, inv, cc), /tools\.js/);
    await setup.env.writeFile("/home/user/projects/t1/tools.js", "export default { async hello() { return 'hi'; } };", cc);
    const out = JSON.parse(((await tool.execute("c2", { path: "/home/user/projects/t1/dist", name: "t1" }, () => {}, tc, inv, cc)).content as any[])[0].text);
    assert.equal(fake.scripts.get((await resource(ctx, out.id, "artifact")).data.scriptName)!.modules["tools.js"], "export default { async hello() { return 'hi'; } };");
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("审查 I3：沿用旧 manifest 重新发布时，从旧构建产物带上 tools.js（manifest 里还有工具就不能丢实现）", async () => {
  await configurePublish();
  const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
  const { parseManifest } = await import("../server/engine/apps/manifest");
  const tools = "export default { async hi() { return 'hi'; } };";
  const m = parseManifest({ manifestVersion: 2, name: "保工具", tools: [{ name: "hi", description: "打招呼", parameters: { type: "object" }, effect: "read" }] });
  await publishFilesAsApp(ctx, cfg, "keep-tools", { "/index.html": Buffer.from("<h1>v1</h1>"), "/.kumi/tools.js": Buffer.from(tools) }, { manifest: m });
  const again = await publishFilesAsApp(ctx, cfg, "keep-tools", { "/index.html": Buffer.from("<h1>v2</h1>") }, {});
  assert.equal(again.data.manifest.tools.length, 1);
  assert.equal(fake.scripts.get(again.data.scriptName)!.modules["tools.js"], tools);
});

test("审查 I6：发布目录就是项目根目录时，tools.js 与 kumi-app.json 不作为公开静态文件上传", async () => {
  await configurePublish();
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const agent = await addResource(ctx, "agent", "根目录 Agent", {
      description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
      memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, appCreator: true, maxTurns: 12, maxTokens: 4096,
      timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
      temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
    } as AgentConfig);
    await insertRow("sessions", { id: "s_root", workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
    await insertRow("runs", { id: "run_root", workspaceId, sessionId: "s_root", status: "running", mode: "live", snapshot: "{}", createdAt: now() });
    const tc: ToolContext = { ctx, agentId: agent.id, runId: "run_root", sessionId: "s_root", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] };
    const setup = await prepareSandbox(ctx, "s_root", []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    const manifest = { manifestVersion: 2, name: "根目录", tools: [{ name: "hi", description: "打招呼", parameters: { type: "object" }, effect: "read" }] };
    await setup.env.writeFile("/home/user/projects/flat/kumi-app.json", JSON.stringify(manifest), cc);
    await setup.env.writeFile("/home/user/projects/flat/tools.js", "export default { async hi() { return 'SECRET-IN-TOOLS'; } };", cc);
    await setup.env.writeFile("/home/user/projects/flat/index.html", "<h1>flat</h1>", cc);
    const tool = (await compileTools(tc)).find((t) => t.name === "publish_app")!;
    const inv: AgentHarnessToolInvocation = { invocationId: "i", operationId: "run_root", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
    const out = JSON.parse(((await tool.execute("c", { path: "/home/user/projects/flat", name: "flat" }, () => {}, tc, inv, cc)).content as any[])[0].text);
    const s = fake.scripts.get((await resource(ctx, out.id, "artifact")).data.scriptName)!;
    assert.deepEqual(Object.keys(s.assets).sort(), ["/index.html"]);
    assert.match(s.modules["tools.js"], /SECRET-IN-TOOLS/);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
});

test("审查 I1：作者哈希 8 位；同名应用若查到属于别人（哈希碰撞等），在上传之前就拒绝，不覆盖别人的线上应用", async () => {
  await configurePublish();
  assert.match(publishScriptName("ws_1", "u1", "shop"), /^a-[0-9a-f]{8}-[0-9a-f]{8}-shop$/);
  const { publishFilesAsApp } = await import("../server/engine/cloudflare-publish");
  const mine = await publishFilesAsApp(ctx, cfg, "collide", { "/index.html": Buffer.from("<h1>mine</h1>") }, {});
  const { repo } = await import("../server/db/data-source.ts");
  const { Assets } = await import("../server/db/entities.ts");
  // 伪造：这条应用记录的作者是别人，但脚本名与当前用户算出来的相同
  await repo(Assets).update({ id: mine.id }, { ownerId: "someone-else" });
  await assert.rejects(publishFilesAsApp(ctx, cfg, "collide", { "/index.html": Buffer.from("<h1>attacker</h1>") }, {}), (e: any) => e.status === 409);
  assert.equal(fake.fetchApp(mine.data.scriptName, "/")!.body, "<h1>mine</h1>", "线上内容没被覆盖");
});
