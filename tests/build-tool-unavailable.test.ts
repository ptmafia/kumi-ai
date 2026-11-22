/**
 * 搭建工具「用不了」（3008 走查 2026-10-14 15:43，会话 session_38056007…，本体 ontology_13317d52…）：
 *   根因（只读备份核对）：运行 run_15213205… 进行中，15:43:02 有人对这个会话调了 POST /sessions/:id/build/end（审计 build.end，outcome=ended，
 *   同一秒验收脚本 endbuild.mjs 落盘）。syncRunBuild 把这次运行的工具集从 62 个换成 42 个（save_ontology / save_benchmark_questions 等撤掉），
 *   系统提示词的 build-mode 一节换回「## 搭建」说明；模型接着调 save_ontology、save_benchmark_questions，pi-durable 回
 *   `<harness>\n[error] Tool save_benchmark_questions is not available\n</harness>`——模型看不懂为什么，界面步骤行露出「失败：<harness>」。
 *   运行快照里 ontologyCreator / integrationCreator 都是 true、发起人是所有者：不是 withBuildFlags 的角色判断、也不是恢复时重算的问题。
 * 这里验证：
 *   - 运行中结束搭建：之后调搭建工具，模型看到的结果是人话（搭建已结束、别再调、告诉用户做到哪一步），不是 <harness> / Tool … is not available；
 *   - 没进搭建就调搭建工具：结果指明先 start_build（kind 对应的那种搭建），进入后同一次运行就能调；
 *   - 每种搭建（本体 / 接入数据 / 接入 MCP / 技能）多出来的工具都登记在 shared/build-tools.ts，提示能说对是哪种搭建。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("build-tool-unavailable");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");
const BM = await import("../server/engine/build-modes.ts");
const { BUILD_TOOL_KINDS } = await import("../shared/build-tools.ts");

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-unavail", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 1500; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const start = async (sessionId: string, input: string) => {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
};
const send = async (sessionId: string, input: string) => {
  const runId = await start(sessionId, input);
  const row = await waitRunRow(runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  return runId;
};
const until = async (cond: () => boolean, what: string) => {
  for (let n = 0; n < 500; n++) {
    if (cond()) return;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("等不到：" + what);
};
const RAW = /<harness>|is not available|\[error\]/;

test("运行中有人结束了搭建：之后调搭建工具，模型看到的是人话（搭建已结束、不要再调），不是 <harness> 原文", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const done = i.toolResults.map((r) => r.id);
    if (!done.includes("p1")) return { calls: [{ id: "p1", name: "update_build_progress", args: { step: 1, name: "Meta 投放复盘" } }] };
    // 第二轮回复慢一点：这期间页头点了「结束搭建」
    if (!done.includes("q1")) return { calls: [{ id: "q1", name: "save_benchmark_questions", args: { questions: [{ text: "上周 Meta 花了多少" }] } }], delayMs: 600 };
    return { text: "好的，先停在这里。" };
  });
  const r = await app.request("/sessions", "POST", { build: { kind: "ontology", target: { name: "Meta 投放复盘", layer: "scenario" } } });
  assert.equal(r.status, 201, r.text);
  const sid = r.body.id as string;
  const runId = await start(sid, "我想复盘 Meta 广告投放效果");
  await until(() => turns.length >= 2, "第二轮请求");
  assert.ok(turns[1].tools.includes("save_benchmark_questions"), "结束前这一轮还有搭建工具");
  const end = await app.request(`/sessions/${sid}/build/end`, "POST", {});
  assert.equal(end.status, 200, end.text);
  const row = await waitRunRow(runId);
  assert.equal(row.status, "completed", JSON.stringify(row));
  const third = turns[2];
  assert.ok(third, "结束后还有一轮");
  assert.ok(!third.tools.includes("save_benchmark_questions"), "结束后撤掉了搭建工具");
  const res = third.toolResults.find((x) => x.id === "q1")!.content;
  assert.doesNotMatch(res, RAW, res);
  assert.match(res, /save_benchmark_questions/);
  assert.match(res, /搭建已经结束|已经结束了本体搭建|结束搭建/, res);
  assert.match(res, /不要再调/, res);
  assert.match(res, /不要自己重新进入/, "用户就在这次运行中途点了结束：不自己重新进入");
  assert.doesNotMatch(third.system, /重新进入并接着改/, "系统提示词这次也不提示重新进入");
  // 会话里的工具结果原文不改（durable 记录照旧），只是给模型的请求换成人话
  const msgs = (await app.request(`/sessions/${sid}`)).body.messages as any[];
  assert.ok(msgs.some((m) => m.role === "toolResult" && m.data?.toolCallId === "q1" && m.data?.isError), "这一步照旧记成失败");
});

test("没进搭建就调搭建工具：结果指明先 start_build（对应的那种搭建），进入后同一次运行就能调", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const done = i.toolResults.map((r) => r.id);
    if (!done.includes("q1")) return { calls: [{ id: "q1", name: "save_benchmark_questions", args: { questions: [{ text: "上周花了多少" }] } }] };
    if (!done.includes("s1")) return { calls: [{ id: "s1", name: "start_build", args: { kind: "ontology", name: "DTC 投放" } }] };
    return { text: "已进入本体搭建。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "帮我存几道基准问题");
  const res = turns[1].toolResults.find((x) => x.id === "q1")!.content;
  assert.doesNotMatch(res, RAW, res);
  assert.match(res, /start_build/, res);
  assert.match(res, /"ontology"/, res);
  assert.ok(turns[2].tools.includes("save_benchmark_questions"), "start_build 之后同一次运行就有：" + turns[2].tools.join(","));
});

test("不是搭建工具（这次运行里本来就没有的）：同样给人话，不露出 <harness>", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (!i.toolResults.length) return { calls: [{ id: "x1", name: "made_up_tool", args: {} }] };
    return { text: "好" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "随便试试");
  const res = turns[1].toolResults.find((x) => x.id === "x1")!.content;
  assert.doesNotMatch(res, RAW, res);
  assert.match(res, /made_up_tool/);
  assert.match(res, /不要编造/);
});

test("每种搭建多出来的工具都登记了属于哪种搭建（本体 / 接入数据 / 接入 MCP / 技能；应用要执行服务，publish_app / open_app_project 按代码登记）", async () => {
  const seen: Record<string, string[]> = {};
  let current = "daily";
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen[current] ??= i.tools;
    return { text: "好" };
  });
  const daily = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(daily, "你好");
  for (const kind of ["ontology", "integration", "mcp", "skill"] as const) {
    current = kind;
    const sid = (await app.request("/sessions", "POST", {})).body.id as string;
    await BM.writeSessionBuild(app.workspace, sid, BM.newBuild(kind, null));
    await send(sid, "开始");
  }
  const base = new Set(seen.daily);
  for (const kind of ["ontology", "integration", "mcp", "skill"]) {
    // load_integration 是按需加载的目录工具（有集成时日常也有；搭建里还收着「写入本体」一组），不是哪种搭建专有的工具
    const extra = seen[kind].filter((n) => !base.has(n) && n !== "load_integration");
    assert.ok(extra.length, `${kind} 搭建应该多出工具`);
    for (const n of extra) assert.ok(BUILD_TOOL_KINDS[n]?.includes(kind as never), `${kind} 搭建的 ${n} 没登记在 shared/build-tools.ts`);
  }
  // 登记的工具在日常问答里都没有（登记错了会让提示说「要先进入搭建」）
  for (const n of Object.keys(BUILD_TOOL_KINDS)) assert.ok(!base.has(n), `${n} 在日常问答里也有，不该登记成搭建工具`);
});

test("接入数据：运行中结束搭建后调 save_integration，提示说的是接入数据的搭建", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const done = i.toolResults.map((r) => r.id);
    if (!done.includes("g1")) return { calls: [{ id: "g1", name: "save_integration", args: { name: "Shopify" } }], delayMs: 600 };
    return { text: "好" };
  });
  const r = await app.request("/sessions", "POST", { build: { kind: "integration", target: { name: "Shopify" } } });
  assert.equal(r.status, 201, r.text);
  const runId = await start(r.body.id, "接 Shopify");
  await until(() => turns.length >= 1, "第一轮请求");
  assert.equal((await app.request(`/sessions/${r.body.id}/build/end`, "POST", {})).status, 200);
  await waitRunRow(runId);
  const res = turns[1].toolResults.find((x) => x.id === "g1")!.content;
  assert.doesNotMatch(res, RAW, res);
  assert.match(res, /接入数据/, res);
});

test("Kumi 自带模块的工具（module_*）：没进搭建时列出开着的模块搭建、按用户要做的东西选，不替模型挑第一个；关掉的模块不列", async () => {
  const { unavailableToolText } = await import("../server/engine/tool-unavailable.ts");
  const all = unavailableToolText("module_create", null);
  assert.match(all, /start_build/);
  for (const k of ["landing_page = 落地页", "form = 表单", "plan = 企划"]) assert.ok(all.includes(k), all);
  assert.match(all, /按用户要做的东西选/);
  // 企划关着：不列 plan
  const noPlan = unavailableToolText("module_edit", null, undefined, { plan: false });
  assert.ok(!noPlan.includes("plan"), noPlan);
  assert.ok(noPlan.includes("form = 表单") && noPlan.includes("landing_page = 落地页"), noPlan);
  // 只开表单：就是表单搭建
  const onlyForm = unavailableToolText("module_read", null, undefined, { plan: false, landing_page: false });
  assert.match(onlyForm, /start_build（kind: "form"）/, onlyForm);
  // 模块全关：不引去任何搭建
  assert.match(unavailableToolText("module_read", null, undefined, { plan: false, landing_page: false, form: false }), /不要编造/);
  // 别的跨搭建工具照旧指向它本来属于的那种
  assert.match(unavailableToolText("save_integration", null), /start_build（kind: "integration"）/);

  // 运行里：日常问答调 module_create，结果里列着各模块，模型按用户要做的（表单）进 form
  const turns: ScriptInput[] = [];
  model.setScript("kumi-unavail", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const done = i.toolResults.map((r) => r.id);
    if (!done.includes("m1")) return { calls: [{ id: "m1", name: "module_create", args: { module: "form", name: "满意度问卷" } }] };
    if (!done.includes("s1")) return { calls: [{ id: "s1", name: "start_build", args: { kind: "form", name: "满意度问卷" } }] };
    return { text: "已进入表单搭建。" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "做个满意度问卷");
  const res = turns[1].toolResults.find((x) => x.id === "m1")!.content;
  assert.doesNotMatch(res, RAW, res);
  assert.ok(res.includes("form = 表单") && res.includes("landing_page = 落地页"), res);
  assert.ok(turns[2].tools.includes("module_create"), "进入表单搭建后同一次运行就有：" + turns[2].tools.join(","));
});
