/**
 * 第六轮真实模型走查（2026-10-09，/tmp/kumi-real-model-walk/r6-*）的修正里，能用脚本模型 / 纯函数测的部分：
 *   2. read_skill_file 对本次运行可用的技能直接读（不用先 load_skill）；app-creator 写明模板的真实位置；
 *   3. 创建应用的会话名：应用名优先，否则 ≤ 24 字的短标题（zh / en / ja）；
 *   4. 提问卡预填用户已经说过的信息：ask_user 的工具说明、kumi-cards、campaign-brief 里有这条指导
 *      （测不了模型会不会照做，只测模型拿到的说明里有）；
 *   5. 运行状态栏：失败后又用同一个工具成功了的步骤算「已自行处理」，不算失败。
 * 3、5 的纯函数测试在 real-model-r6-ui.test.ts；数据表的组合唯一见 app-tables-unique.test.ts。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, stripReminder, type ScriptInput } from "./helpers/scripted-model.ts";

// ---------------------------------------------------------------- 2 / 4：脚本模型看到的说明

await setupTestDb("real-model-r6");
const model = await startScriptedModel();
const app = await startApp();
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
let script: (i: ScriptInput) => any = () => ({ text: "好" });
const seen: ScriptInput[] = [];
model.setScript("r6-model", (i) => {
  if (!i.tools.length) return { text: "会话" };
  seen.push(i);
  return script(i);
});
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "r6-model", contextWindow: 32000, maxRetries: 0 }, "k");
const planner = await created("agent", "活动策划", { prompt: "你负责策划营销活动。", providerId: provider.id, model: "r6-model", memoryEnabled: false });
assert.equal((await app.request(`/agents/${planner.id}/publish`, "POST", {})).status, 200);

async function run(input: string) {
  const s = await app.request("/sessions", "POST", { agentId: planner.id });
  assert.equal(s.status, 201, s.text);
  seen.length = 0;
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { ...(await app.waitRun(r.body.runId)), runId: r.body.runId as string };
}

const PREFILL = /用户已经说过的信息[^\n]*default[^\n]*来自你的消息/;

test("4. 提问卡预填用户说过的信息：模型拿到的 ask_user 说明里有「预填 + 标来自你的消息」", async () => {
  script = () => ({ text: "好的。" });
  const done = await run("策划一个 5 万元的小红书拉新活动");
  assert.equal(done.status, "completed", done.error);
  const def = seen[0].toolDefs.find((d: any) => (d.function?.name ?? d.name) === "ask_user");
  assert.ok(def, "开着交互卡片时有 ask_user");
  assert.match(def.function?.description ?? def.description, PREFILL);
});

test("2 + 4. 不先 load_skill 直接 read_skill_file 读 kumi-cards / campaign-brief：读得到，里面有预填指导", async () => {
  let step = 0;
  script = (i) => {
    step++;
    if (step === 1)
      return {
        calls: [
          { id: "r1", name: "read_skill_file", args: { name: "kumi-cards", path: "SKILL.md" } },
          { id: "r2", name: "read_skill_file", args: { name: "campaign-brief", path: "SKILL.md" } },
        ],
      };
    return { text: "读完了。" + i.toolResults.length };
  };
  const done = await run("帮我策划双十一，预算 5 万元");
  assert.equal(done.status, "completed", done.error);
  const results = seen.at(-1)!.toolResults.map((r) => stripReminder(r.content));
  assert.equal(results.length, 2);
  assert.ok(!results.some((r) => r.includes("请先加载这个技能")), results.join("\n").slice(0, 300));
  assert.match(results[0], /用户已经说过的信息，作为字段默认值预填，并在说明里标「来自你的消息」/);
  assert.match(results[1], /用户已经说过的信息，作为字段默认值预填，并在说明里标「来自你的消息」/);
  assert.match(results[1], /预算 5 万元|5 万元/);
  // 读了就算加载过：事件里有 skill_loaded
  const { eventsOfRun } = await import("./helpers/db.ts");
  const loaded = (await eventsOfRun(done.runId, "skill_loaded")).map((e) => JSON.parse(e.data).name);
  assert.deepEqual(loaded.sort(), ["campaign-brief", "kumi-cards"]);
});

test("2. app-creator 写明模板的真实位置（E2B /home/user/skills、Cloudflare /workspace/skills），不再只写 /home/user/skills", async () => {
  const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
  const skill = BUILTIN_SKILL_FILES["app-creator"]["SKILL.md"];
  assert.match(skill, /\/workspace\/skills/);
  assert.match(skill, /TEMPLATE=\$\(ls -d "\$PWD\/skills\/app-creator\/templates\/vite-ts"/);
  assert.doesNotMatch(skill, /cp -r \/home\/user\/skills\/app-creator/);
  assert.match(skill, /不用先 load_skill/);
  const tables = BUILTIN_SKILL_FILES["app-creator"]["references/tables.md"];
  assert.match(tables, /"unique": \[\["email", "session"\]\]/);
  assert.match(tables, /不要「先查再插」/);
  assert.match(tables, /unique_violation/);
  assert.doesNotMatch(tables, /"duplicate"/);
});
