/**
 * bootstrap 瘦身（规模化审查 S-81）：配置资源只带列表与选择要用的摘要——Agent 不带系统提示词、技能不带正文与摘要哈希、
 * 系统集成的动作不带参数定义与说明；摘要带 data._summary 标记。全文按需 GET /resources/:id。
 * 拿摘要去保存（PUT）一律拒绝，不能把提示词、动作参数静默抹掉。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { strToU8, zipSync } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("bootstrap-summary");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});
const { sha, addResource, resource } = await import("../server/store");
const { importSkill } = await import("../server/skills");
const { defaultAgent } = await import("../shared/types");
const ws = "ws_boot_summary";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_bs_owner", name: "BS" });
await insertRow("auth_sessions", { token: sha("tok_bs"), userId: "u_bs_owner", expiresAt: Date.now() + 3600_000 });
const call = async (path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: { cookie: "kumi_session=tok_bs", "x-workspace-id": ws, origin: base, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json().catch(() => null)) as any };
};

const PROMPT = "你是周报助手。".repeat(200);
const agent = await addResource(owner, "agent", "周报助手", { ...defaultAgent, providerId: "demo", prompt: PROMPT, description: "写周报" });
const integ = await addResource(owner, "integration", "Acme CRM", {
  slug: "acme-crm",
  description: "联系人",
  baseUrl: "https://api.example.com",
  auth: { type: "none" },
  credentialScope: "workspace",
  headers: {},
  actions: [{ name: "get_contact", title: "读取联系人", description: "按 id 读取一个联系人", method: "GET", path: "/contacts/{id}", input: { type: "object", properties: { id: { type: "string", description: "联系人 id" } }, required: ["id"] }, effect: "read" }],
  status: "draft",
});
const skill = await importSkill(owner, "weekly.zip", zipSync({ "weekly/SKILL.md": strToU8("---\nname: weekly\ndescription: 写周报\n---\n" + "正文。".repeat(500)), "weekly/scripts/run.py": strToU8("print(1)") }));

test("bootstrap 与 GET /resources：Agent 不带提示词，技能不带正文，集成动作不带参数定义；列表要用的字段都在", async () => {
  for (const list of [(await call("/bootstrap")).body.resources, (await call("/resources")).body]) {
    const a = list.find((r: any) => r.id === agent.id);
    assert.equal(a.data.prompt, undefined);
    assert.equal(a.data._summary, true);
    assert.equal(a.data.description, "写周报");
    assert.equal(a.data.providerId, "demo");
    assert.ok(Array.isArray(a.data.skillIds) && Array.isArray(a.data.starters));
    const s = list.find((r: any) => r.id === skill.id);
    assert.equal(s.data.body, undefined);
    assert.equal(s.data.digest, undefined);
    assert.equal(s.data._summary, true);
    assert.equal(s.data.description, "写周报");
    assert.equal(s.data.files.length, 2, "文件清单留着：数量、是否含脚本");
    const i = list.find((r: any) => r.id === integ.id);
    assert.equal(i.data._summary, true);
    assert.deepEqual(i.data.actions, [{ name: "get_contact", title: "读取联系人", method: "GET", path: "/contacts/{id}", effect: "read" }]);
    assert.equal(i.data.slug, "acme-crm");
  }
});

test("GET /resources/:id 是全文（编辑页、抽屉按需取）", async () => {
  const a = (await call(`/resources/${agent.id}`)).body;
  assert.equal(a.data.prompt, PROMPT);
  assert.equal(a.data._summary, undefined);
  const i = (await call(`/resources/${integ.id}`)).body;
  assert.equal(i.data.actions[0].input.properties.id.description, "联系人 id");
  const s = (await call(`/resources/${skill.id}`)).body;
  assert.ok(s.data.body.length > 100);
});

test("拿摘要去保存：409，原来的提示词、动作参数不动", async () => {
  const boot = (await call("/bootstrap")).body.resources;
  for (const id of [agent.id, integ.id]) {
    const r = boot.find((x: any) => x.id === id);
    const put = await call(`/resources/${id}`, "PUT", { kind: r.kind, name: r.name, data: r.data });
    assert.equal(put.status, 409, JSON.stringify(put.body));
  }
  assert.equal((await resource(owner, agent.id)).data.prompt, PROMPT);
  assert.equal((await resource(owner, integ.id)).data.actions[0].input.required[0], "id");
});

test("体积：摘要比全文小（提示词、动作参数占大头）", async () => {
  const full = JSON.stringify((await call(`/resources/${agent.id}`)).body).length;
  const summary = JSON.stringify((await call("/bootstrap")).body.resources.find((r: any) => r.id === agent.id)).length;
  assert.ok(summary < full - PROMPT.length / 2, `${summary} vs ${full}`);
});
