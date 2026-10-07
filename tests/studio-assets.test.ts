/**
 * 沙箱产出进资产库（2026-10-06 用户需求：沙箱里写代码，项目与 pdf / html 等产出在资产库查看、下载）。
 * save_asset 把沙箱里的文件或目录保存为资产：.html → 可预览的 HTML 资产；其余文件 → file 资产；目录 → zip。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow, updateRows } from "./helpers/db.ts";

await setupTestDb("assets");
after(async () => {
  await teardownTestDb();
});
const { addResource, resource, now, encrypt, updateResource } = await import("../server/store");
const { readAssetFile, ASSET_FILE_MAX_BYTES, mimeOfFile } = await import("../server/studio/assets");
const { compileTools } = await import("../server/studio/tools");
const { _setE2bBackendForTests, _resetE2bPoolsForTests, prepareSandbox } = await import("../server/studio/sandbox");
const { fakeE2bBackend } = await import("./helpers/fake-e2b");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";
import type { StudioToolContext } from "../server/studio/tools";
import type { AgentHarnessToolInvocation } from "@earendil-works/pi-agent-core";

const workspaceId = "ws_assets";
await seedWorkspace({ workspaceId, userId: "u_as", name: "Assets" });
const ctx: Context = { workspaceId, userId: "u_as", role: "owner" };
const cc = BACKGROUND_CONTEXT;
const agent = await addResource(ctx, "agent", "写代码的 Agent", {
  description: "", prompt: "p", color: "blue", providerId: "demo", model: "", skillIds: [], toolIds: [], mcpIds: [], integrationIds: [],
  memoryEnabled: false, memoryWrite: false, artifactEnabled: true, sandboxTools: true, maxTurns: 12, maxTokens: 4096,
  timeoutSeconds: 180, approvalTimeoutSeconds: 300, autoApprove: [], subAgentIds: [], reasoningLevel: "off",
  temperature: 0.3, starters: [], promptTemplates: [], status: "ready",
} as AgentConfig);
const sessionId = "session_assets";
await insertRow("sessions", { id: sessionId, workspaceId, agentId: agent.id, name: "s", createdAt: now(), updatedAt: now() });
await insertRow("runs", { id: "run_as", workspaceId, sessionId, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
await updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify({ sandboxMode: "e2b" }), secret: encrypt("k") });
const invocation: AgentHarnessToolInvocation = { invocationId: "inv", operationId: "run_as", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const tcBase = (): StudioToolContext => ({ ctx, agentId: agent.id, runId: "run_as", sessionId, skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), idempotent: new Map(), depth: 0, chain: [agent.id], mcpServers: [], mcpConnections: [] });
const textOf = (r: any) => (r.content as any[]).map((c) => c.text ?? "").join("");

async function withSandbox(fn: (tc: StudioToolContext, env: any) => Promise<void>) {
  const backend = fakeE2bBackend();
  _setE2bBackendForTests(() => backend);
  try {
    const tc = tcBase();
    const setup = await prepareSandbox(ctx, sessionId, []);
    assert.ok("env" in setup);
    tc.env = setup.env;
    await fn(tc, setup.env);
  } finally {
    _setE2bBackendForTests(undefined);
    await _resetE2bPoolsForTests();
  }
}
const saveAsset = async (tc: StudioToolContext, params: any) => {
  const t = (await compileTools(tc)).find((x) => x.name === "save_asset");
  assert.ok(t, "开了沙箱工具与资产时应编译出 save_asset");
  return JSON.parse(textOf(await t!.execute("c", params, () => {}, tc, invocation, cc)));
};

test("mimeOfFile：常见扩展名映射正确，未知的是 application/octet-stream", () => {
  assert.equal(mimeOfFile("报告.pdf"), "application/pdf");
  assert.equal(mimeOfFile("a.PNG"), "image/png");
  assert.equal(mimeOfFile("main.py"), "text/x-python");
  assert.equal(mimeOfFile("README.md"), "text/markdown");
  assert.equal(mimeOfFile("x.docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(mimeOfFile("blob"), "application/octet-stream");
});

test("save_asset：单个 pdf 文件 → file 资产（mime / 大小 / 来源），原文件可按资产读回", async () => {
  await withSandbox(async (tc, env) => {
    await env.writeFile("/home/user/out/report.pdf", new Uint8Array(Buffer.from("%PDF-1.4 hello")), cc);
    const out = await saveAsset(tc, { path: "/home/user/out/report.pdf", description: "周报" });
    assert.equal(out.created, true);
    const a = await resource(ctx, out.id, "artifact");
    assert.equal(a.name, "report.pdf");
    assert.equal(a.data.format, "file");
    assert.equal(a.data.mimeType, "application/pdf");
    assert.equal(a.data.size, Buffer.byteLength("%PDF-1.4 hello"));
    assert.equal(a.data.description, "周报");
    assert.equal(a.data.sessionId, sessionId);
    assert.equal(a.data.agentId, agent.id);
    const f = await readAssetFile(ctx, out.id);
    assert.equal(f.bytes.toString(), "%PDF-1.4 hello");
    assert.equal(f.fileName, "report.pdf");
  });
});

test("save_asset：.html 文件 → 可在资产库直接预览的 HTML 资产", async () => {
  await withSandbox(async (tc, env) => {
    await env.writeFile("site/index.html", "<!doctype html><h1>看板</h1>", cc);
    const out = await saveAsset(tc, { path: "site/index.html", name: "销售看板" });
    const a = await resource(ctx, out.id, "artifact");
    assert.equal(a.name, "销售看板");
    assert.equal(a.data.format, "html");
    assert.match(a.data.content, /看板/);
  });
});

test("save_asset：目录 → zip 项目包（跳过 node_modules / .git / __pycache__），附文件清单", async () => {
  await withSandbox(async (tc, env) => {
    await env.writeFile("projects/todo-app/package.json", '{"name":"todo"}', cc);
    await env.writeFile("projects/todo-app/src/index.ts", "console.log(1)", cc);
    await env.writeFile("projects/todo-app/node_modules/x/index.js", "junk", cc);
    await env.writeFile("projects/todo-app/.git/HEAD", "junk", cc);
    await env.writeFile("projects/todo-app/src/__pycache__/a.pyc", "junk", cc);
    await env.writeFile("projects/todo-app/.gitignore", "node_modules\n", cc);
    const out = await saveAsset(tc, { path: "/home/user/projects/todo-app" });
    const a = await resource(ctx, out.id, "artifact");
    assert.equal(a.name, "todo-app.zip");
    assert.equal(a.data.format, "file");
    assert.equal(a.data.mimeType, "application/zip");
    assert.deepEqual(a.data.entries.map((e: any) => e.path).sort(), [".gitignore", "package.json", "src/index.ts"]);
    const files = unzipSync(new Uint8Array((await readAssetFile(ctx, out.id)).bytes));
    assert.deepEqual(Object.keys(files).sort(), ["todo-app/.gitignore", "todo-app/package.json", "todo-app/src/index.ts"]);
    assert.equal(strFromU8(files["todo-app/src/index.ts"]), "console.log(1)");
  });
});

test("save_asset：路径不存在、没有沙箱都给出明确错误", async () => {
  await withSandbox(async (tc) => {
    const t = (await compileTools(tc)).find((x) => x.name === "save_asset")!;
    await assert.rejects(t.execute("c", { path: "/home/user/nope.pdf" }, () => {}, tc, invocation, cc), /不存在/);
    const noEnv = { ...tc, env: undefined };
    const r = await t.execute("c", { path: "x" }, () => {}, noEnv, invocation, cc);
    assert.equal((r as any).isError, true);
    assert.match(textOf(r), /沙箱/);
  });
  assert.ok(ASSET_FILE_MAX_BYTES >= 50 * 1024 * 1024);
});

test("readAssetFile：更新后旧版本的文件仍可按 sha 读回；不属于该资产的 sha 拒绝", async () => {
  await withSandbox(async (tc, env) => {
    await env.writeFile("/home/user/v.txt", "第一版", cc);
    const out = await saveAsset(tc, { path: "/home/user/v.txt" });
    const v1 = await resource(ctx, out.id, "artifact");
    await env.writeFile("/home/user/v.txt", "第二版", cc);
    const again = await saveAsset(tc, { path: "/home/user/v.txt", replace_asset_id: out.id });
    assert.equal(again.id, out.id);
    assert.equal((await readAssetFile(ctx, out.id)).bytes.toString(), "第二版");
    assert.equal((await readAssetFile(ctx, out.id, v1.data.sha)).bytes.toString(), "第一版");
    await assert.rejects(readAssetFile(ctx, out.id, "f".repeat(64)), /不存在/);
  });
});

test("资产 schema：file 资产可以改描述（PUT 走 artifactSchema 的 file 分支）", async () => {
  await withSandbox(async (tc, env) => {
    await env.writeFile("/home/user/d.csv", "a,b\n", cc);
    const out = await saveAsset(tc, { path: "/home/user/d.csv" });
    const a = await resource(ctx, out.id, "artifact");
    const { artifactSchema } = await import("../server/store");
    assert.equal(artifactSchema.safeParse({ ...a.data, description: "改过" }).success, true);
    await updateResource(ctx, a.id, a.name, { ...a.data, description: "改过" });
  });
});

test("系统提示词：开了沙箱工具的 Agent 带上沙箱编码约定（工作目录、长命令、保存到资产库）", async () => {
  const { buildSystemPrompt } = await import("../server/runtime");
  const p = buildSystemPrompt(agent.data as AgentConfig, [], []);
  assert.match(p, /## 沙箱/);
  assert.match(p, /\/home\/user\/projects/);
  assert.match(p, /save_asset/);
  const off = buildSystemPrompt({ ...(agent.data as AgentConfig), sandboxTools: false }, [], []);
  assert.doesNotMatch(off, /## 沙箱/);
});
