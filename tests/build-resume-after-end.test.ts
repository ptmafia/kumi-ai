/**
 * 搭建结束后用户在同一会话里说要改（用户反馈 2026-10-14：应用发布并结束后指出「图谱是空白的」，Kumi 分析出原因却说
 * 「搭建已经结束……你说一声（或在「+」里选「接着改」）我就继续修」，用户只能再说一遍）：
 *   - 之前已经结束的搭建：系统提示词与「工具用不了」的说明都让模型直接 start_build（kind、id）重新进入接着改，不要请用户再说一遍；
 *     应用接着改先 open_app_project 恢复源码；
 *   - 用户就在这次运行中途点了「结束搭建」：不提示重新进入（尊重刚做的决定）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("build-resume-after-end");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const BM = await import("../server/engine/build-modes.ts");
const { unavailableToolText } = await import("../server/engine/tool-unavailable.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");

const appBuild = { kind: "app" as const, active: false, outcome: "published" as const, target: { id: "asset_app_graph", name: "达人关系图谱" }, endedAt: 1000 };

test("应用发布并结束后：系统提示词让模型直接 start_build（kind app + id）接着改、先恢复源码，不要请用户再说一遍", () => {
  const s = BM.buildModeSectionText(appBuild, { kumi: true, role: "owner", runStartedAt: 2000 })!;
  assert.match(s, /start_build（kind: "app", id: "asset_app_graph"）/);
  assert.match(s, /不要请用户再说一遍/);
  assert.match(s, /open_app_project/);
  assert.match(s, /达人关系图谱/);
});

test("「工具用不了」的说明：之前结束的搭建 → 直接重新进入；这次运行中途用户点了结束 → 不要自己重新进入", () => {
  const earlier = unavailableToolText("publish_app", appBuild, 2000);
  assert.match(earlier, /start_build（kind: "app", id: "asset_app_graph"）/);
  assert.match(earlier, /不要请用户再说一遍/);
  assert.doesNotMatch(earlier, /不要自己重新进入/);
  const midRun = unavailableToolText("publish_app", { ...appBuild, outcome: "ended", endedBy: "user", endedAt: 3000 }, 2000);
  assert.match(midRun, /不要自己重新进入/);
  assert.doesNotMatch(midRun, /start_build/);
  // 用户上一轮点的结束（早于这次运行）：这一轮说要改就重新进入
  assert.match(unavailableToolText("publish_app", { ...appBuild, outcome: "ended", endedBy: "user", endedAt: 1500 }, 2000), /start_build/);
  // 系统提示词同一规则
  assert.equal(/start_build（kind: "app"/.test(BM.buildModeSectionText({ ...appBuild, outcome: "ended", endedBy: "user", endedAt: 3000 }, { kumi: true, role: "owner", runStartedAt: 2000 })!), false);
});

test("端到端：搭建已结束的会话里用户说「图谱是空白的，修一下」→ 这一轮就 start_build 重新进入（不用确认、不用再说一遍），技能做法不再整篇附上", async () => {
  const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-resume", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
  assert.equal(p.status, 201, p.text);
  let sawRule = false;
  const results: string[] = [];
  model.setScript("kumi-resume", (i: ScriptInput) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    if (!i.toolResults.length) {
      if (i.lastUser.includes("修一下")) sawRule = /start_build（kind: "integration"/.test(i.system) && /不要请用户再说一遍/.test(i.system);
      return { calls: [{ id: "r" + results.length, name: "start_build", args: { kind: "integration", name: "Shopify" } }] };
    }
    results.push(String(i.toolResults[0].content ?? ""));
    return { text: "好的。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const wait = async (runId: string) => {
    let row: any = null;
    for (let n = 0; n < 1500; n++) {
      row = await repo(Runs).findOneBy({ id: runId });
      if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
      await new Promise((res) => setTimeout(res, 20));
    }
    return row;
  };
  const first = await app.request(`/sessions/${sid}/runs`, "POST", { input: "接一下 Shopify" });
  assert.equal((await wait(first.body.runId)).status, "completed");
  assert.match(results[0], /"instructions"/, "第一次进入带技能做法");
  assert.equal((await app.request(`/sessions/${sid}/build/end`, "POST", {})).status, 200);
  const run = await app.request(`/sessions/${sid}/runs`, "POST", { input: "图谱是空白的，修一下" });
  assert.equal(run.status, 201, run.text);
  const row = await wait(run.body.runId);
  assert.equal(row.status, "completed", "不用确认：" + JSON.stringify(row));
  assert.ok(sawRule, "系统提示词里有「直接重新进入」的规则（上一轮用户点的结束，不算这次运行中途）");
  const s = (await app.request(`/sessions/${sid}`)).body;
  assert.equal((s.build ?? s.session?.build)?.active, true, "重新进入了搭建");
  assert.doesNotMatch(results[1], /"instructions"/, results[1].slice(0, 300));
  assert.match(results[1], /skillNote/);
});
