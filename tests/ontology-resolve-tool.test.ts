// resolve_entity 工具的三档（P1 E4，设计 §12.4）：脚本化模型端到端。
// - 结果带 coverage / ambiguous，note 按三档写（full 直接用、partial 用 ask_user 让用户选、none 照实说）；
// - Agent 传 context（用户原话）时，Meta / Google Ads 两个同名「品牌词」按上下文分出唯一一个 → full，不追问；
// - 平分（上下文分不出）仍是 partial，要追问；
// - none 与消歧失败的 partial 调 recordGap（E1 的缺口记录，这里打桩），full 不调。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11 } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-resolve-tool");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { resolveGaps } = await import("../server/ontology/tools.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
seedDouble11(fake);
fake.meta.campaigns.push({ id: "238500000077", name: "品牌词", status: "ACTIVE" });
fake.google.campaigns.push({ campaign: { id: "900077", name: "品牌词", status: "ENABLED" } });

const recorded: { ontologyId: string; kind: string; term: string; detail?: { candidates?: string[] } }[] = [];
resolveGaps.record = async (_tc, e) => {
  recorded.push(e);
};

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "onto-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "onto-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("onto-model", (i) => script(i));
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));

async function callResolve(calls: { id: string; args: Record<string, unknown> }[]) {
  let results: any[] = [];
  let description = "";
  let system = "";
  script = (i) => {
    if (!i.toolResults.length) {
      system = i.system;
      description = JSON.stringify(i.toolDefs.find((t: any) => (t.function?.name ?? t.name) === "resolve_entity") ?? "");
      return { calls: calls.map((c) => ({ id: c.id, name: "resolve_entity", args: c.args })) };
    }
    results = i.toolResults.map((r) => jsonOf(r.content));
    return { text: "好的" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "看看" });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  return { results, description, system };
}

test("三档：full 直接用；partial（同名、没给上下文）追问并记缺口；none 照实说并记缺口；带上下文分出唯一一个 → full、不记", async () => {
  recorded.length = 0;
  const { results, system, description } = await callResolve([
    { id: "c_none", args: { text: "完全不存在的东西" } },
    { id: "c_tie", args: { text: "品牌词", context: "品牌词上周花了多少" } },
    { id: "c_meta", args: { text: "品牌词", context: "Meta 上的品牌词上周花了多少" } },
  ]);
  const [none, tie, meta] = results;
  assert.equal(none.coverage, "none");
  assert.equal(none.candidates.length, 0);
  assert.match(none.note, /照实/);
  assert.equal(tie.coverage, "partial");
  assert.equal(tie.ambiguous, true);
  assert.equal(tie.confident, false);
  assert.match(tie.note, /ask_user/);
  assert.equal(meta.coverage, "full");
  assert.equal(meta.ambiguous, false);
  assert.equal(meta.confident, true);
  assert.equal(meta.candidates[0]._oid, objectId(ws, "campaign", "meta|238500000077"));
  assert.match(meta.note, /use its _oid directly/);
  // 缺口：none 与消歧失败的 partial 各一条；full 不记
  assert.deepEqual(
    recorded.map((e) => [e.kind, e.term, e.ontologyId]),
    [
      ["resolve_none", "完全不存在的东西", coreId],
      ["resolve_partial", "品牌词", coreId],
    ],
  );
  assert.deepEqual(recorded[1].detail?.candidates, ["品牌词", "品牌词"]);
  // 工具参数有 context；提示词规则：context 传用户原话、coverage 三档怎么用
  assert.match(description, /"context"/);
  assert.match(system, /context/);
  assert.match(system, /coverage/);
});

test("只有包含式命中且多于一个、没给上下文：partial 追问；recordGap 出错不影响工具结果", async () => {
  recorded.length = 0;
  resolveGaps.record = async () => {
    throw new Error("boom");
  };
  const { results } = await callResolve([{ id: "c_p", args: { text: "双 11" } }]);
  resolveGaps.record = async (_tc, e) => {
    recorded.push(e);
  };
  assert.equal(results[0].coverage, "partial");
  assert.equal(results[0].ambiguous, true);
  assert.ok(results[0].candidates.length > 1);
});

test("系统写的占位名（「未命名广告活动（尾号 …）」，各语言）：不按名字找、不记缺口，note 说明用分组里的编号", async () => {
  recorded.length = 0;
  const { results } = await callResolve([
    { id: "c_unnamed", args: { text: "未命名广告活动（尾号 260009）" } },
    { id: "c_unnamed_en", args: { text: "Unnamed Campaign (ID ending in 260009)" } },
    { id: "c_real", args: { text: "未命名的新品活动" } },
  ]);
  const [unnamed, unnamedEn, real] = results;
  for (const r of [unnamed, unnamedEn]) {
    assert.equal(r.coverage, "none");
    assert.equal(r.candidates.length, 0);
    assert.match(r.note, /占位/);
    assert.match(r.note, /_oid/);
  }
  // 只按模板结构认：普通的叫法照旧记缺口
  assert.equal(real.coverage, "none");
  assert.deepEqual(recorded.map((e) => e.term), ["未命名的新品活动"]);
});
