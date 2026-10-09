/**
 * 交互界面评估的迁移（1758000031000）：eval_results.uiStats 可空小文本；旧行为空；重复执行不报错。三方言。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("eval-ui-stats-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { EvalUiStats1758000031000 } = await import("../server/db/migrations/1758000031000-EvalUiStats.ts");
const row = { evalRunId: "evrun_1", workspaceId: "ws_m", agentId: "a", input: "", actualOutput: "", expectedOutput: "", data: "{}", scores: "[]", status: "done", attempts: 0, createdAt: Date.now() };

test("eval_results.uiStats：不写时为空，能存实际界面的 JSON", async () => {
  await insertRow("eval_results", { ...row, id: "evr_old" });
  assert.equal((await findRow("eval_results", { id: "evr_old" })).uiStats ?? null, null);
  const ui = { signals: ["card:kpi", "ask_user"], cards: 2, verified: 1, degraded: 1 };
  await insertRow("eval_results", { ...row, id: "evr_new", uiStats: JSON.stringify(ui) });
  assert.deepEqual(JSON.parse((await findRow("eval_results", { id: "evr_new" })).uiStats), ui);
});

test("迁移幂等：再执行一次 up 不报错，数据不动", async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new EvalUiStats1758000031000().up(q);
  } finally {
    await q.release();
  }
  assert.equal(JSON.parse((await findRow("eval_results", { id: "evr_new" })).uiStats).cards, 2);
});
