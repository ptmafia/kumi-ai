// 第一次发布就在会话里（走查 walk-final3 修复后的首次旅程）：运行开始时工作空间里还没有已发布的本体，
// publish_ontology 发布后同一次运行里要换上本体工具（问数、导入上传的表格），不能等下一条消息。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("kumi-build-first-publish");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" });
const owner = { workspaceId: app.workspace, userId: ownerRow!.userId, role: "owner" as const };
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
const provider = (await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "first-pub", contextWindow: 64000, maxRetries: 0 }, secret: "k" })).body;
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);

test("还没有已发布的本体：会话里发布后，同一次运行接着就有导入与问数的工具", async () => {
  let before: string[] = [];
  let afterTools: string[] = [];
  model.setScript("first-pub", (i: ScriptInput) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "发布" };
    const n = i.toolResults.length;
    if (n === 0) {
      before = i.tools;
      return { calls: [{ id: "c_pub", name: "publish_ontology", args: {} }] };
    }
    if (n === 1) {
      afterTools = i.tools;
      return { text: "发布好了" };
    }
    return { text: "好" };
  });
  const sid = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "发布吧" });
  const w = await app.waitRun(r.body.runId, (x: any) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal((await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: true })).status, 200);
  assert.equal((await app.waitRun(r.body.runId)).status, "completed");
  assert.ok(!before.includes("compute_metric"), "发布前没有可问的本体");
  for (const name of ["list_import_files", "import_objects", "compute_metric"]) assert.ok(afterTools.includes(name), `发布后同一次运行里有 ${name}：${afterTools.join(",")}`);
});
