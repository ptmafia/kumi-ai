/**
 * 运行限制新默认值（1758000034600-RunLimitDefaults）：三方言。旧默认值（12 轮、180 秒）改成新默认值（200 轮、21600 秒），
 * 两个字段各自判断；用户改过的值不动；坏 JSON 跳过；可重复执行。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, insertRow, findRow } from "./helpers/db.ts";

await setupTestDb("run-limit-defaults-migration");
after(async () => {
  await teardownTestDb();
});
const { getDataSource } = await import("../server/db/data-source.ts");
const { RunLimitDefaults1758000034600 } = await import("../server/db/migrations/1758000034600-RunLimitDefaults.ts");
const { defaultAgent, RUN_LIMITS } = await import("../shared/types.ts");

await insertRow("asset_agents", { id: "ag_old", config: JSON.stringify({ prompt: "p", maxTurns: 12, timeoutSeconds: 180 }) });
await insertRow("asset_agents", { id: "ag_mixed", config: JSON.stringify({ prompt: "p", maxTurns: 40, timeoutSeconds: 180 }) });
await insertRow("asset_agents", { id: "ag_custom", config: JSON.stringify({ prompt: "p", maxTurns: 30, timeoutSeconds: 900 }) });
await insertRow("asset_agents", { id: "ag_bad", config: "{not json" });

const run = async () => {
  const q = getDataSource().createQueryRunner();
  try {
    await new RunLimitDefaults1758000034600().up(q);
  } finally {
    await q.release();
  }
};
const cfg = async (id: string) => JSON.parse((await findRow("asset_agents", { id })).config);

test("新默认值就是上限：200 轮、6 小时", () => {
  assert.equal(defaultAgent.maxTurns, 200);
  assert.equal(defaultAgent.timeoutSeconds, 21_600);
  assert.equal(RUN_LIMITS.timeoutSeconds.max, 21_600);
});

test("旧默认值改成新默认值；用户改过的不动；各字段分别判断；可重复执行", async () => {
  await run();
  await run();
  assert.deepEqual([(await cfg("ag_old")).maxTurns, (await cfg("ag_old")).timeoutSeconds], [200, 21_600]);
  assert.deepEqual([(await cfg("ag_mixed")).maxTurns, (await cfg("ag_mixed")).timeoutSeconds], [40, 21_600]);
  assert.deepEqual([(await cfg("ag_custom")).maxTurns, (await cfg("ag_custom")).timeoutSeconds], [30, 900]);
  assert.equal((await findRow("asset_agents", { id: "ag_bad" })).config, "{not json");
  assert.equal((await cfg("ag_old")).prompt, "p");
});
