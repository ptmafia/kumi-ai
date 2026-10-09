/**
 * 「能做应用」开关的一次性迁移（1758000037000-AppCreatorSwitch）：三方言。规则写在迁移文件头：
 * sandboxTools = true、还没有 appCreator 键、且所在工作空间开了应用发布（settings.publish.enabled）→ appCreator = true；
 * 其余不动；坏 JSON 跳过；可重复执行。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRow, seedWorkspace, updateRows } from "./helpers/db.ts";

await setupTestDb("app-creator-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { AppCreatorSwitch1758000037000 } = await import("../server/db/migrations/1758000037000-AppCreatorSwitch.ts");

await seedWorkspace({ workspaceId: "ws_pub", member: false });
await seedWorkspace({ workspaceId: "ws_nopub", member: false });
await updateRows("workspaces", { id: "ws_pub" }, { settings: JSON.stringify({ publish: { enabled: true } }) });
await updateRows("workspaces", { id: "ws_nopub" }, { settings: JSON.stringify({ publish: { enabled: false } }) });

let n = 0;
async function agent(workspaceId: string, config: string): Promise<string> {
  const rid = `agent_m${++n}`;
  const loc = `agentd_m${n}`;
  await insertRow("asset_agents", { id: loc, config });
  await insertRow("assets", {
    id: rid, workspaceId, kind: "agent", locatorId: loc, parentId: null, name: `A${n}`, description: "", ownerId: "system",
    visibility: "view", summary: "{}", size: 0, hasSecret: false, version: 0, createdBy: "system", updatedBy: "system", createdAt: 1, updatedAt: 1, deletedAt: null,
  });
  return loc;
}
const sandboxPub = await agent("ws_pub", JSON.stringify({ prompt: "p", sandboxTools: true }));
const plainPub = await agent("ws_pub", JSON.stringify({ prompt: "p", sandboxTools: false }));
const explicitOff = await agent("ws_pub", JSON.stringify({ prompt: "p", sandboxTools: true, appCreator: false }));
const sandboxNoPub = await agent("ws_nopub", JSON.stringify({ prompt: "p", sandboxTools: true }));
const bad = await agent("ws_pub", "{not json");

const run = async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new AppCreatorSwitch1758000037000().up(q);
  } finally {
    await q.release();
  }
};
const cfg = async (id: string) => JSON.parse((await findRow("asset_agents", { id })).config);

test("开了沙箱、空间开了应用发布的 Agent 补上能做应用；没沙箱、空间没开发布、已经存过这个键的不动；坏 JSON 跳过；可重复执行", async () => {
  await run();
  await run();
  assert.equal((await cfg(sandboxPub)).appCreator, true);
  assert.equal((await cfg(sandboxPub)).prompt, "p");
  assert.equal("appCreator" in (await cfg(plainPub)), false);
  assert.equal((await cfg(explicitOff)).appCreator, false);
  assert.equal("appCreator" in (await cfg(sandboxNoPub)), false);
  assert.equal((await findRow("asset_agents", { id: bad })).config, "{not json");
});
