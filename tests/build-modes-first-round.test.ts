/**
 * 每种搭建模式的首轮工具数（单一主助手设计 §10：Kumi 首轮 ≤ 40；Task 16 评审 I5）：工作空间有已发布的本体（公共本体带动作 + 一个场景）和两个系统集成时，
 * 九种搭建（本体 / 接入数据 / 应用 / MCP / 技能 / Agent / 表单 / 落地页 / 企划）各发一句话，首轮工具都 ≤ 40；
 * 搭建模式下本体的写入类工具（导入三件、提议变更、自动规则四件、背景信息写入四件、外部信号）记成 load_integration 目录里的「写入本体」一组按需加载
 * （本体搭建本身首轮就有），只读的 describe / query / compute / resolve / find_context 留在首轮；加载后下一步就有写入类工具。
 * 平台配齐了自定义域名（落地页搭建多 domain_add / domain_status）。脚本化模型。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
// 自定义域名配齐（落地页搭建里多两个域名工具）：只编译工具，不调任何接口
Object.assign(process.env, { CF_ACCOUNT_ID: "acc-bm", CF_API_TOKEN: "tok-bm", CF_PUBLISH_NAMESPACE: "ns-bm", CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-bm.dev/", CF_SAAS_ZONE_ID: "zone-bm", CF_SAAS_CNAME_TARGET: "domains.kumi-bm.dev", CF_EDGE_KV_NAMESPACE_ID: "kv-bm" });
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("build-modes-first-round");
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
const { Memberships, Runs } = await import("../server/db/entities.ts");
const { ONTOLOGY_WRITE_TOOLS } = await import("../server/engine/deferred-tools.ts");
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow.userId, role: "owner" as const };
await addFakeIntegrations(owner, fake);
await publishDtcCore(owner, (def) => {
  def.actions = [{ name: "set_budget", title: "改预算", on: "marketing_initiative", kind: "internal", op: "update", parameters: { type: "object", properties: { amount: { type: "number", title: "预算" } }, required: ["amount"] } } as never];
});
await publishPromo(owner);
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "bm-first", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
/** 某种搭建里发一句话，返回首轮工具；load：第一步加载这个技能，返回加载后的工具 */
async function inBuild(kind: string, load?: string): Promise<{ first: string[]; after: string[] }> {
  let first: string[] = [];
  let later: string[] = [];
  let step = 0;
  model.setScript("bm-first", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (!i.toolResults.length) {
      first = i.tools;
      step = 0;
    } else later = i.tools;
    if (load && step++ === 0) return { calls: [{ id: `l_${kind}`, name: "load_integration", args: { name: load } }] };
    return { text: "好的" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind, active: true, startedAt: Date.now(), skillGiven: true }) });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "接着做" });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return { first, after: later };
}

const KINDS = ["ontology", "integration", "app", "mcp", "skill", "agent", "form", "landing_page", "plan"];

test("每种搭建模式（有本体与系统集成的工作空间）首轮工具 ≤ 40（本体搭建同样）；本体写入类工具在本体搭建以外按需（load_integration「写入本体」）", async (t) => {
  for (const kind of KINDS) {
    const { first } = await inBuild(kind);
    t.diagnostic(`${kind}：首轮 ${first.length} 个`);
    // 本体搭建也 ≤ 40：主路径留首轮，其余按构建阶段 / 意图按需（deferred-tools.ts ONTOLOGY_BUILD_*）
    if (!process.env.MEASURE) assert.ok(first.length <= 40, `${kind} 首轮 ${first.length} 个：${first.join(", ")}`);
    if (process.env.MEASURE) { console.log(kind, first.join(",")); continue; }
    if (kind === "ontology") {
      for (const n of ["save_ontology", "get_ontology", "list_sources", "sample_source", "apply_platform_pack", "propose_type_from_data", "preview_metric", "score_links", "read_weekly_report", "update_build_progress", "save_benchmark_questions", "run_ontology_checks", "reconcile_totals", "publish_ontology", "list_import_files", "import_objects", "describe_ontology", "compute_metric"])
        assert.ok(first.includes(n), `本体搭建首轮有构建链的 ${n}`);
      for (const n of ["save_integration", "save_mcp", "create_rule", "record_context", "remember", "update_ui_config"]) assert.ok(!first.includes(n), `本体搭建首轮不该有按需的 ${n}`);
      assert.ok(!first.some((n) => n.startsWith("onto_")), "本体动作按需");
    }
    else {
      const leaked = ONTOLOGY_WRITE_TOOLS.filter((n) => first.includes(n));
      assert.deepEqual(leaked, [], `${kind} 首轮不该有本体写入类工具`);
      for (const n of ["describe_ontology", "compute_metric"]) assert.ok(first.includes(n), `${kind} 首轮留着只读的 ${n}`);
    }
  }
});

/** 本体搭建里走几步：每一步模型调什么（脚本），返回每一轮的工具 */
async function ontologySteps(steps: { name: string; args: Record<string, unknown> }[]): Promise<string[][]> {
  const rounds: string[][] = [];
  model.setScript("bm-first", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    rounds.push(i.tools);
    const s = steps[i.toolResults.length];
    return s ? { calls: [{ id: `o_${i.toolResults.length}`, name: s.name, args: s.args }] } : { text: "好的" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "ontology", active: true, startedAt: Date.now(), skillGiven: true, step: 1, total: 5 }) });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input: "接着做" });
  assert.equal(r.status, 201, r.text);
  const row = await waitRunRow(r.body.runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return rounds;
}

test("本体搭建的按需工具：load_skill integration-creator / mcp-creator 带上接入工具；规则、背景信息、本体动作 load_integration 后才有", async () => {
  const a = await ontologySteps([
    { name: "load_skill", args: { name: "integration-creator" } },
    { name: "load_skill", args: { name: "mcp-creator" } },
    { name: "load_integration", args: { name: "自动规则、自动化与界面" } },
    { name: "load_integration", args: { name: "背景信息" } },
    { name: "load_integration", args: { name: "本体动作" } },
  ]);
  assert.ok(!a[0].includes("save_integration") && a[1].includes("save_integration") && a[1].includes("test_integration"), "integration-creator 带上接入工具");
  assert.ok(!a[1].includes("save_mcp") && a[2].includes("save_mcp") && a[2].includes("enable_mcp_tools"), "mcp-creator 带上 MCP 工具");
  assert.ok(!a[2].includes("create_rule") && a[3].includes("create_rule") && a[3].includes("update_ui_config"), "规则 load_integration 后才有");
  assert.ok(!a[3].includes("record_context") && a[4].includes("record_context"), "背景信息 load_integration 后才有");
  assert.ok(!a[4].includes("onto_set_budget") && a[5].includes("onto_set_budget"), "本体动作 load_integration 后才有");
});

test("本体搭建里直接读 integration-creator 的 SKILL.md（read_skill_file，也算加载过）：接入工具下一步就有", async () => {
  const a = await ontologySteps([{ name: "read_skill_file", args: { name: "integration-creator", path: "SKILL.md" } }]);
  assert.ok(!a[0].includes("save_integration") && a[1].includes("save_integration") && a[1].includes("get_integration"), a[1].join(","));
});

test("落地页搭建里 load_integration「写入本体」后，本体写入类工具下一步就有", async () => {
  const { first, after: later } = await inBuild("landing_page", "写入本体");
  assert.ok(!first.includes("record_context"), first.join(","));
  assert.ok(later.includes("record_context") && later.includes("propose_ontology_changes") && later.includes("create_rule"), later.join(","));
});
