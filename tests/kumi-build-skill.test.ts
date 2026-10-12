/**
 * Kumi 的「创建技能」搭建模式（单一主助手批 2 追加项 N2）。脚本化模型、Kumi 会话：
 *   - 搭建里有效配置 skillCreator=true：有 create_skill，日常问答没有；
 *   - create_skill 走确认、建出工作空间技能；Kumi 行不变（系统 Agent 不绑定）；结果不提「绑定」；
 *   - 同一次运行里就能 load_skill 它；下一次运行 Kumi 的技能目录里有它。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("kumi-build-skill");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-n2s", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const BM = await import("../server/engine/build-modes.ts");
const boot = (await app.request("/bootstrap")).body;
const workspaceId = boot.workspace.id as string;
const kumiId = boot.assistant.agentId as string;

/** 处在创建技能搭建里的 Kumi 会话：POST /sessions { build }；接口的 kind 枚举还没加 skill 时退回直接写会话标记（server/api.ts 由主线改） */
async function skillSession(): Promise<string> {
  const r = await app.request("/sessions", "POST", { build: { kind: "skill" } });
  if (r.status === 201) return r.body.id;
  assert.match(r.text, /build\.kind/, r.text);
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  await BM.writeSessionBuild(workspaceId, s.body.id, BM.newBuild("skill"));
  return s.body.id;
}
const send = async (sid: string, input: string, approvals: string[] = []) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  for (;;) {
    const run = await app.waitRun(runId, (x) => x.status !== "running");
    if (run.status !== "awaiting_approval") {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return runId;
    }
    const action = run.actions[0];
    approvals.push(action.tool ?? action.name);
    const d = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true });
    assert.equal(d.status, 200, d.text);
    await app.waitRun(runId, (x) => x.status !== "awaiting_approval" || !x.actions.some((a: any) => a.id === action.id));
  }
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const bodyOf = (content: string) => content.replace(/^\[step:[^\]]*\]\n/, "");
const SKILL_MD = "---\nname: weekly-report\ndescription: 写营销周报时使用：按渠道汇总花费、转化与 ROAS，列出异常。\n---\n\n# 营销周报\n\n1. 按渠道汇总上周花费、转化、ROAS。\n2. 列出环比变化超过 20% 的指标。\n";

test("创建技能：create_skill 走确认、建成工作空间技能，Kumi 行不变；同一次运行能加载；下一次运行技能目录里有它", async () => {
  const kumiBefore = (await app.request(`/resources/${kumiId}`)).body;
  assert.ok(kumiBefore?.data, JSON.stringify(kumiBefore));
  const turns: ScriptInput[] = [];
  model.setScript("kumi-n2s", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (/周报技能/.test(i.lastUser)) {
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "c1", name: "create_skill", args: { files: [{ path: "SKILL.md", content: SKILL_MD }] } }] };
      if (n === 1) return { calls: [{ id: "c2", name: "load_skill", args: { name: "weekly-report" } }] };
      return { text: "技能做好了" };
    }
    return { text: "好" };
  });
  const sid = await skillSession();
  const approvals: string[] = [];
  await send(sid, "帮我做一个周报技能", approvals);
  assert.ok(turns[0].tools.includes("create_skill"), turns[0].tools.join(","));
  assert.match(turns[0].system, /## 搭建模式：创建技能/);
  assert.deepEqual(approvals, ["创建技能"], "create_skill 走确认");
  const created = JSON.parse(bodyOf(turns[1].toolResults[0].content));
  assert.equal(created.name, "weekly-report");
  assert.equal(created.bound, undefined, "Kumi 不绑定");
  assert.doesNotMatch(JSON.stringify(created), /绑定/);
  assert.match(created.note, /保存到工作空间/);
  // 同一次运行里就能加载
  const loaded = bodyOf(turns[2].toolResults[1].content);
  assert.match(loaded, /营销周报/, loaded);
  // 工作空间技能；Kumi 行不变
  const skills = (await app.request("/resources")).body.filter((x: any) => x.kind === "skill" && x.name === "weekly-report");
  assert.equal(skills.length, 1);
  const kumiAfter = (await app.request(`/resources/${kumiId}`)).body;
  assert.deepEqual(kumiAfter.data, kumiBefore.data, "Kumi 行不变");
  assert.equal(kumiAfter.updatedAt, kumiBefore.updatedAt);

  // 下一次运行（日常问答）：技能目录里有它；没有 create_skill
  turns.length = 0;
  const daily = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(daily, "上周怎么样");
  assert.match(turns[0].system, /weekly-report/, "Kumi 的技能目录里有新技能");
  assert.ok(!turns[0].tools.includes("create_skill"), "日常问答没有 create_skill");
});
