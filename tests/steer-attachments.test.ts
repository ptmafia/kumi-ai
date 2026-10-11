/**
 * 运行中发消息带附件（真实模型走查 11 S7）：Agent 运行中（等确认 / 等回答）用户在输入框加了附件再发送，
 * 附件要随插话一起发出——插话正文带 <attachments> 块、附件不再是待发送（list_import_files 能看到），只有附件没写字也能发。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("steer-attachments");
const model = await startScriptedModel();
const app = await startApp();
const { splitUserContent } = await import("../shared/references.ts");
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "steer-model", contextWindow: 16000, maxRetries: 0 }, "k");
const slowTool = await created("tool", "慢工具", { description: "要确认的工具", type: "builtin", builtin: "current_time", url: "", method: "POST", schema: { type: "object", properties: {} }, headers: {}, approval: true, enabled: true });
const agent = await created("agent", "导入助手", { prompt: "你帮用户导入数据", providerId: provider.id, model: "steer-model", toolIds: [slowTool.id], memoryEnabled: false, status: "draft" });
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("steer-model", (i) => script(i));

async function upload(sessionId: string, name: string, body: string): Promise<string> {
  const up = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": app.workspace, "content-type": "text/csv", origin: app.base },
    body,
  });
  assert.equal(up.status, 201, await up.clone().text());
  return (await up.json()).id;
}
const userTexts = () =>
  model.bodies
    .flatMap((b: any) => b.messages.filter((m: any) => m.role === "user"))
    .map((m: any) => stripReminder(typeof m.content === "string" ? m.content : m.content.map((c: any) => c.text ?? "").join("")));

test("运行中插话带附件：模型收到附件块，附件不再是待发送；只有附件没写字也能发；附件 id 不对 400", async () => {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const sessionId = s.body.id as string;
  script = (i) => (i.toolResults.length ? { text: "收到" } : { calls: [{ id: "call_slow", name: (t: string[]) => t.find((x: string) => x.startsWith("tool_")), args: {} }] });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "我要导入会员表" });
  assert.equal(r.status, 201, r.text);
  await app.waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
  const a = await upload(sessionId, "走查11-会员.csv", "会员号,姓名\nM1,王丽\n");
  const b = await upload(sessionId, "走查11-积分流水.csv", "会员号,积分\nM1,10\n");
  const steer = await app.request(`/runs/${r.body.runId}/steer`, "POST", { input: "两份表格都传上来了", attachments: [a], mode: "steer" });
  assert.equal(steer.status, 200, steer.text);
  // 只有附件、没写字
  const only = await app.request(`/runs/${r.body.runId}/steer`, "POST", { attachments: [b], mode: "steer" });
  assert.equal(only.status, 200, only.text);
  const bad = await app.request(`/runs/${r.body.runId}/steer`, "POST", { input: "再来", attachments: [a], mode: "steer" });
  assert.equal(bad.status, 400, "已经发出去的附件不能再发");
  const uploads = await app.request(`/sessions/${sessionId}/uploads`);
  const list = (uploads.body.uploads ?? uploads.body) as any[];
  if (Array.isArray(list)) for (const u of list) assert.ok(!u.pending, `附件 ${u.name} 应已随插话发出`);
  const run = await app.request("/runs/" + r.body.runId);
  await app.request(`/actions/${run.body.actions[0].id}/decision`, "POST", { approved: true });
  await app.waitRun(r.body.runId);
  const texts = userTexts();
  const withA = texts.find((x) => x.includes("两份表格都传上来了"));
  assert.ok(withA, "模型收到插话");
  const shown = splitUserContent(withA!);
  assert.equal(shown.text.trim(), "两份表格都传上来了");
  assert.deepEqual(shown.files.map((f) => f.name), ["走查11-会员.csv"]);
  assert.ok(texts.some((x) => splitUserContent(x).files.some((f) => f.name === "走查11-积分流水.csv")), "只有附件的插话也发给模型");
});
