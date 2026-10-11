// 运行保护的只读登记（计划 M1-7、§0 第 15 条）：
// - query_table 登记成 local 只读（以前没登记，loop-guard 把它当写操作，每次成功都清空已缓存的读结果）；
// - 本体读工具：describe_ontology 是 local（同样的调用直接复用）；resolve_entity / query_objects / compute_metric 是 remote
//   （正常阶段照常执行，提醒收尾之后才复用）；四个都免确认。
// 钩子直接调（before_tool / after_tool），运行记录用 registerRun 登记；工具的只读登记来自真实的 compileOntologyTools。
import test from "node:test";
import assert from "node:assert/strict";

const { createLoopGuardBeforeTool, createLoopGuardAfterTool } = await import("../server/engine/loop-guard.ts");
const { registerRun } = await import("../server/engine/run-context.ts");
const { compileOntologyTools, ONTOLOGY_READ_TOOLS } = await import("../server/ontology/tools.ts");
import type { ToolContext } from "../server/engine/tools";

const kit = {
  check: async () => {},
  markReadOnly: (tc: ToolContext, n: string, k: "local" | "remote") => void (tc.readOnly ??= new Map()).set(n, k),
  markIdempotent: (tc: ToolContext, n: string, v: boolean) => void (tc.idempotent ??= new Map()).set(n, v),
  textResult: (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }], details: {} }),
};

function harness(runId: string, readOnly: [string, "local" | "remote"][]) {
  const tc = { ctx: { workspaceId: "w", userId: "u", role: "owner" }, agentId: "a", runId, sessionId: "s", skills: [], activated: new Map(), labels: new Map(), approvalPolicy: new Map(), depth: 0, chain: [], mcpServers: [], readOnly: new Map(readOnly) } as unknown as ToolContext;
  const unregister = registerRun({ runId, ctx: tc.ctx, agent: { id: "a", name: "A", data: { timeoutSeconds: 600 } } as never, tc, sessionId: "s", turns: 0 });
  const before = createLoopGuardBeforeTool(async (rec, name) => (rec.tc.approvalPolicy.get(name)?.() ?? true) as boolean);
  const afterTool = createLoopGuardAfterTool();
  let n = 0;
  /** 调一次工具：返回这次是否复用了之前的结果 */
  const call = async (toolName: string, args: unknown, ok = true) => {
    const toolCallId = `c${++n}`;
    await before({ runId, toolCallId, toolName, args } as never, undefined as never);
    const { runOf } = await import("../server/engine/run-context.ts");
    const st = runOf(runId)!.guard!;
    const reused = st.reuse.has(toolCallId);
    if (!reused) afterTool({ runId, toolCallId, toolName, args, isError: !ok, content: [{ type: "text", text: `${toolName}#${n}` }] } as never, undefined as never);
    return reused;
  };
  return { tc, call, unregister, state: async () => (await import("../server/engine/run-context.ts")).runOf(runId)!.guard! };
}

test("query_table 登记成 local 只读：成功之后不再清空已缓存的读结果", async () => {
  // compileTools 里的真实登记见 tests/app-tables-agent.test.ts（tc.readOnly.get("query_table") === "local"）；这里验证它对缓存的作用
  const h = harness("run_lg_qt", [["read_reference", "local"], ["query_table", "local"]]);
  h.tc.approvalPolicy.set("read_reference", () => false);
  h.tc.approvalPolicy.set("query_table", () => false);
  try {
    assert.equal(await h.call("read_reference", { id: "x" }), false);
    assert.equal(await h.call("query_table", { id: "t" }), false);
    assert.equal(await h.call("read_reference", { id: "x" }), true, "query_table 之后 read_reference 的结果仍可复用");
    assert.equal(await h.call("query_table", { id: "t" }), true, "query_table 自己也按 local 复用");
  } finally {
    h.unregister();
  }
  // 对照：没登记只读的工具（写操作）成功后清空缓存
  const w = harness("run_lg_write", [["read_reference", "local"]]);
  w.tc.approvalPolicy.set("read_reference", () => false);
  try {
    await w.call("read_reference", { id: "x" });
    await w.call("table_insert", { id: "t", row: {} });
    assert.equal(await w.call("read_reference", { id: "x" }), false, "写操作之后重新读");
  } finally {
    w.unregister();
  }
});

test("本体读工具：describe_ontology local（直接复用）；其余三个 remote（提醒收尾后才复用）；全部免确认、幂等", async () => {
  const h = harness("run_lg_onto", []);
  h.tc.ontology = { core: null, scenarios: [], types: new Map(), links: new Map(), measures: new Map(), metrics: new Map(), actions: new Map() } as never;
  const tools = compileOntologyTools(h.tc, kit as never);
  try {
    // 读工具之外还有免确认的 report_ontology_gap（P1 E1，记改进建议，不是读工具）
    assert.deepEqual(tools.map((t) => t.name), [...ONTOLOGY_READ_TOOLS, "report_ontology_gap"]);
    assert.deepEqual(Object.fromEntries(ONTOLOGY_READ_TOOLS.map((n) => [n, h.tc.readOnly!.get(n)])), { describe_ontology: "local", resolve_entity: "remote", query_objects: "remote", compute_metric: "remote" });
    for (const n of ONTOLOGY_READ_TOOLS) {
      assert.equal(await h.tc.approvalPolicy.get(n)!(), false, `${n} 免确认`);
      assert.equal(h.tc.idempotent!.get(n), true, `${n} 幂等`);
      assert.ok(h.tc.labels.get(n), `${n} 有步骤名`);
    }
    assert.equal(await h.call("describe_ontology", { metric: "roas" }), false);
    assert.equal(await h.call("describe_ontology", { metric: "roas" }), true, "local：同样的调用直接复用");
    const args = { metric: "spend", period: "last_7_days" };
    assert.equal(await h.call("compute_metric", args), false);
    assert.equal(await h.call("compute_metric", args), false, "remote：正常阶段照常执行（数据会变）");
    (await h.state()).phase = "reminded";
    assert.equal(await h.call("compute_metric", args), true, "remote：提醒收尾后复用");
    // 本体读工具成功不清空别的读结果
    assert.equal(await h.call("describe_ontology", { metric: "roas" }), true);
  } finally {
    h.unregister();
  }
});

test("没有本体运行时：不产生工具、不登记", () => {
  const h = harness("run_lg_none", []);
  try {
    h.tc.ontology = null;
    assert.deepEqual(compileOntologyTools(h.tc, kit as never), []);
    assert.equal(h.tc.labels.has("compute_metric"), false);
  } finally {
    h.unregister();
  }
});
