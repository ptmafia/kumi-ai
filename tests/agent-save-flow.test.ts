/**
 * 编辑器「保存」的编排（saveAgentFlow，从 useAgentForm 抽出，终审 I2）：依赖全部注入，这里用假的。
 * 覆盖保存前复查、改拉最新资源表（预检 C1）、三方合并、冲突确认、复查期间的新输入（F2）、accounted、404 后刷新、新建 POST。
 * M3 会改 leaveGuard / Field / Pick 这些共享部件，这份测试是 M2 并发保护承诺（Review Focus 2）的入库安全网。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { landingAfterCreate, leaveAfterSave, leavePrompt, saveAgentFlow, type SaveFlowDeps, type SaveFlowState } from "../src/features/agents/editor/saveFlow.ts";
import { createAnswerGate } from "../src/features/agents/editor/answerGate.ts";
import { draftFromConfig, draftFromResource, type AgentDraft, type DraftKey } from "../src/features/agents/model.ts";

const config = { prompt: "你是助手", description: "原来的描述", toolIds: ["tool_1"] };
const agent = (updatedAt: number, data: any = config, name = "诊断助手") =>
  ({ id: "agent_1", kind: "agent", name, data: { ...config, ...data }, updatedAt }) as any;
const pageResources = [
  { id: "tool_1", kind: "tool" },
  { id: "skill_1", kind: "skill" },
] as any[];
const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/**
 * 假依赖：记录每一次请求与写回。form 是"表单此刻的状态"，update 按 useAgentForm 的做法写回；
 * typing(d) 模拟请求进行中用户又敲了字（F2）。
 */
function harness(
  s: Partial<SaveFlowState> & { draft: AgentDraft },
  o: {
    fresh?: any;
    get?: () => Promise<any>;
    latestResources?: any[];
    overwrite?: boolean;
    ask?: (keys: DraftKey[]) => Promise<boolean>;
    put?: () => Promise<any>;
    post?: () => Promise<any>;
    duringCheck?: (d: AgentDraft) => AgentDraft;
    duringWrite?: (d: AgentDraft) => AgentDraft;
  } = {},
) {
  const log: string[] = [];
  const bodies: any[] = [];
  const accounted: number[] = [];
  const notes: string[] = [];
  const invalid: string[] = [];
  const asked: DraftKey[][] = [];
  const state: SaveFlowState = {
    original: undefined,
    base: s.draft,
    stamp: null,
    conflicts: [],
    resources: pageResources,
    ...s,
  };
  const form = { base: state.base, draft: state.draft, stamp: state.stamp, conflicts: state.conflicts };
  const deps: SaveFlowDeps = {
    get: async (id) => {
      log.push(`GET /resources/${id}`);
      if (o.duringCheck) form.draft = o.duringCheck(form.draft);
      return o.get ? o.get() : o.fresh;
    },
    getResources: async () => {
      log.push("GET /resources");
      return o.latestResources ?? pageResources;
    },
    put: async (id, body) => {
      log.push(`PUT /resources/${id}`);
      bodies.push(body);
      if (o.duringWrite) form.draft = o.duringWrite(form.draft);
      return o.put ? o.put() : agent(300, body.data, body.name);
    },
    post: async (body) => {
      log.push("POST /resources");
      bodies.push(body);
      if (o.duringWrite) form.draft = o.duringWrite(form.draft);
      return o.post ? o.post() : { ...agent(300, body.data, body.name), id: "agent_new" };
    },
    refresh: async () => void log.push("refresh"),
    askOverwrite: async (keys) => {
      asked.push(keys);
      return o.ask ? o.ask(keys) : (o.overwrite ?? false);
    },
    readDraft: () => form.draft,
    update: (p) => Object.assign(form, p),
    account: (t) => void accounted.push(t),
    begin: () => void log.push("begin"),
    onInvalid: (f) => void invalid.push(f),
    notify: (kind, m) => void notes.push(`${kind}:${m}`),
  };
  return { run: () => saveAgentFlow(deps, state), log, bodies, accounted, notes, invalid, asked, form };
}

const existing = (draft: (b: AgentDraft) => AgentDraft, stamp = 100) => {
  const original = agent(stamp);
  const base = draftFromResource(original);
  return { original, base, draft: draft(base), stamp };
};

test("saveAgentFlow 1：别处没有新版本——GET 复查一次，不拉资源表，直接 PUT；表单以保存结果为准", async () => {
  const s = existing((b) => ({ ...b, description: "本地改的描述" }));
  const h = harness(s, { fresh: s.original });
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.deepEqual(h.log, ["begin", "GET /resources/agent_1", "PUT /resources/agent_1", "refresh"]);
  assert.equal(h.bodies[0].kind, "agent");
  assert.equal(h.bodies[0].data.description, "本地改的描述");
  assert.equal(h.form.draft.description, "本地改的描述");
  assert.deepEqual(h.form.draft, h.form.base, "保存后表单是干净的");
  assert.deepEqual(h.form.conflicts, []);
  assert.equal(h.form.stamp, 300);
  assert.deepEqual(h.notes, [], "成功提示由调用方决定（新建时可能要带「打开」）");
});

test("saveAgentFlow 2：别处改了别的字段——改拉最新资源表，自动合并两边的修改，提示已载入新版本，不问覆盖", async () => {
  const s = existing((b) => ({ ...b, name: "本地改的名称" }));
  const h = harness(s, { fresh: agent(200, { prompt: "别处改的提示词" }) });
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.deepEqual(h.log, ["begin", "GET /resources/agent_1", "GET /resources", "refresh", "PUT /resources/agent_1", "refresh"]);
  assert.equal(h.bodies[0].name, "本地改的名称");
  assert.equal(h.bodies[0].data.prompt, "别处改的提示词");
  assert.deepEqual(h.asked, []);
  assert.deepEqual(h.notes, ["info:已载入别处保存的新版本"]);
});

test("saveAgentFlow 2b：别处只改了免审批白名单（调试栏勾「以后自动允许」）——并入、不提示（裁定 M2-25）", async () => {
  const s = existing((b) => ({ ...b, description: "本地改的描述" }));
  const h = harness(s, { fresh: agent(200, { autoApprove: ["tool_x"] }) });
  await h.run();
  assert.deepEqual(h.bodies[0].data.autoApprove, ["tool_x"]);
  assert.equal(h.bodies[0].data.description, "本地改的描述");
  assert.deepEqual(h.notes, []);
});

test("saveAgentFlow 2c：时间戳没变但内容变了（同一毫秒两次保存、时钟回拨）也按新版本处理（F6）", async () => {
  const s = existing((b) => ({ ...b, name: "本地改的名称" }));
  const h = harness(s, { fresh: agent(100, { prompt: "别处改的提示词" }) });
  await h.run();
  assert.ok(h.log.includes("GET /resources"));
  assert.equal(h.bodies[0].data.prompt, "别处改的提示词");
});

test("saveAgentFlow 3：两边改了同一个字段、用户取消覆盖——不发 PUT，冲突记下来，本地的内容不丢", async () => {
  const s = existing((b) => ({ ...b, description: "我的描述" }));
  const h = harness(s, { fresh: agent(200, { description: "别人的描述" }), overwrite: false });
  const r = await h.run();
  assert.deepEqual(r, { ok: false, reason: "cancelled" });
  assert.deepEqual(h.asked, [["description"]]);
  assert.ok(!h.log.some((l) => l.startsWith("PUT")), "不保存");
  assert.deepEqual(h.form.conflicts, ["description"]);
  assert.equal(h.form.draft.description, "我的描述", "草稿不丢");
  assert.equal(h.form.base.description, "别人的描述", "base 已前移到服务端版本，下次保存不会重复合并");
  assert.equal(h.form.stamp, 200);
});

test("saveAgentFlow 3b：之前记下的冲突，用户已经改成和服务端一样——不再算冲突，不问", async () => {
  // 上一次保存时取消了覆盖：base 已前移到服务端版本（描述是"别人的描述"），冲突留着；之后用户把描述改回和服务端一样
  const original = agent(200, { description: "别人的描述" });
  const base = draftFromResource(original);
  const s = { original, base, draft: { ...base, name: "顺手改的名称" }, stamp: 200, conflicts: ["description"] as DraftKey[] };
  const h = harness(s, { fresh: original });
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.deepEqual(h.asked, []);
});

test("saveAgentFlow 4：两边改了同一个字段、用户选择覆盖——用本地的内容保存，冲突清掉", async () => {
  const s = existing((b) => ({ ...b, description: "我的描述" }));
  const h = harness(s, { fresh: agent(200, { description: "别人的描述", prompt: "别处改的提示词" }), overwrite: true });
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.equal(h.bodies[0].data.description, "我的描述");
  assert.equal(h.bodies[0].data.prompt, "别处改的提示词", "没冲突的字段照样合并");
  assert.deepEqual(h.form.conflicts, []);
  assert.deepEqual(h.notes, [], "有冲突时不再另外提示已载入新版本（确认框里已经说明）");
});

test("saveAgentFlow 5：复查期间用户又敲了字（F2）——新输入不被合并结果吞掉；保存进行中又改的内容保存后仍是未保存的更改", async () => {
  const s = existing((b) => ({ ...b, name: "本地改的名称" }));
  const h = harness(s, {
    fresh: agent(200, { prompt: "别处改的提示词" }),
    duringCheck: (d) => ({ ...d, description: "复查期间敲的描述" }),
    duringWrite: (d) => ({ ...d, starters: ["保存期间加的开场问题"] }),
  });
  await h.run();
  assert.equal(h.bodies[0].data.description, "原来的描述", "这次保存的是点「保存」那一刻的内容");
  assert.equal(h.form.draft.description, "复查期间敲的描述", "复查期间的输入还在");
  assert.equal(h.form.draft.prompt, "别处改的提示词", "合并照样生效");
  assert.deepEqual(h.form.draft.starters, ["保存期间加的开场问题"], "PUT 进行中的输入还在");
  assert.notDeepEqual(h.form.draft, h.form.base, "它们相对保存结果仍是未保存的更改");
});

test("saveAgentFlow 6：请求失败——提示原因；404 时刷新资源表（多半是引用的资源刚被删），其他错误不刷新", async () => {
  const s = existing((b) => ({ ...b, description: "改了" }));
  const h404 = harness(s, { fresh: s.original, put: () => Promise.reject(httpError(404, "资源不存在")) });
  assert.deepEqual(await h404.run(), { ok: false, reason: "failed" });
  assert.deepEqual(h404.notes, ["error:保存 Agent 失败：资源不存在，请检查填写内容后重试"]);
  assert.equal(h404.log.at(-1), "refresh");
  assert.equal(h404.form.draft.description, "改了", "草稿不丢");
  const h500 = harness(s, { fresh: s.original, put: () => Promise.reject(httpError(500, "服务器错误")) });
  await h500.run();
  assert.ok(!h500.log.includes("refresh"));
  const hGet = harness(s, { get: () => Promise.reject(new Error("网络断开")) });
  assert.deepEqual(await hGet.run(), { ok: false, reason: "failed" });
  assert.deepEqual(hGet.notes, ["error:保存 Agent 失败：网络断开，请检查填写内容后重试"]);
  assert.ok(!hGet.log.some((l) => l.startsWith("PUT")), "复查失败不能继续保存");
});

test("saveAgentFlow 7：复查拿到的版本与保存结果的 updatedAt 都记进 accounted（bootstrap 带来同一个值时不再合并）", async () => {
  const s = existing((b) => ({ ...b, description: "改了" }));
  const h = harness(s, { fresh: agent(200, { prompt: "别处改的提示词" }) });
  await h.run();
  assert.deepEqual(h.accounted, [200, 300]);
});

test("saveAgentFlow 8：发现新版本时按最新资源表剔除失效引用（预检 C1）——别处新绑定的工具保留，已删除的 Skill 去掉", async () => {
  const s = existing((b) => ({ ...b, skillIds: ["skill_1"] }));
  const latestResources = [{ id: "tool_1", kind: "tool" }, { id: "tool_new", kind: "tool" }] as any[]; // skill_1 已在别处删掉
  const h = harness(s, { fresh: agent(200, { toolIds: ["tool_1", "tool_new"] }), latestResources });
  await h.run();
  assert.deepEqual(h.bodies[0].data.toolIds, ["tool_1", "tool_new"], "页面的旧资源表里没有 tool_new，也不能把它当成已删除");
  assert.deepEqual(h.bodies[0].data.skillIds, []);
});

test("saveAgentFlow 8b：最新资源表里所选模型连接已被删除——不保存，滚到模型连接", async () => {
  const s = existing((b) => ({ ...b, providerId: "prov_1" }));
  const h = harness({ ...s, resources: [...pageResources, { id: "prov_1", kind: "provider" }] as any[] }, { fresh: agent(200, { prompt: "新提示词" }) });
  const r = await h.run();
  assert.deepEqual(r, { ok: false, reason: "invalid" });
  assert.deepEqual(h.invalid, ["providerId"]);
  assert.ok(!h.log.some((l) => l.startsWith("PUT")));
});

test("saveAgentFlow 9：新建——不复查，按页面资源表校验和剔除，POST；表单以保存结果为准", async () => {
  const draft = { ...draftFromConfig("新助手", { prompt: "你是助手", skillIds: ["skill_1", "skill_gone"] }), name: " 新助手 " };
  const h = harness({ draft, base: draftFromConfig("", {}) });
  const r = await h.run();
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.saved.id, "agent_new");
  assert.deepEqual(h.log, ["begin", "POST /resources", "refresh"]);
  assert.equal(h.bodies[0].name, "新助手");
  assert.deepEqual(h.bodies[0].data.skillIds, ["skill_1"]);
  assert.deepEqual(h.accounted, [300]);
  assert.equal(h.form.draft.name, "新助手");
  assert.deepEqual(h.form.draft, h.form.base);
});

test("saveAgentFlow：点保存时校验就没过——滚到第一个出错的字段，不发任何请求，也不进入保存中", async () => {
  const draft = draftFromConfig("", { prompt: "你是助手" });
  const h = harness({ draft });
  assert.deepEqual(await h.run(), { ok: false, reason: "invalid" });
  assert.deepEqual(h.invalid, ["name"]);
  assert.deepEqual(h.log, []);
});

test("leaveAfterSave（终审 I1）：保存进行中确认离开、选了「保存完成后离开」——保存成功才离开；失败就留下；保存期间又改了内容就改问要不要放弃", () => {
  const saved = { ok: true, saved: agent(300) } as const;
  assert.equal(leaveAfterSave(saved, false), "leave");
  assert.equal(leaveAfterSave(saved, true), "confirmDiscard");
  assert.equal(leaveAfterSave({ ok: false, reason: "failed" }, true), "stay");
  assert.equal(leaveAfterSave({ ok: false, reason: "cancelled" }, true), "stay");
  assert.equal(leaveAfterSave({ ok: false, reason: "invalid" }, false), "stay");
});

test("landingAfterCreate（终审 I1）：新建保存成功后，还在 #/agents/new 才换到新地址并交接；离开确认框开着就等用户选；已经离开就只提示", () => {
  assert.equal(landingAfterCreate({ mounted: true, onNewPage: true, leavePending: false }), "open");
  assert.equal(landingAfterCreate({ mounted: true, onNewPage: true, leavePending: true }), "wait");
  assert.equal(landingAfterCreate({ mounted: true, onNewPage: false, leavePending: false }), "announce");
  assert.equal(landingAfterCreate({ mounted: false, onNewPage: true, leavePending: false }), "announce");
});

test("saveAgentFlow（复审遗留）：已有 Agent 点保存时的首轮校验不查模型连接——页面资源表可能比表单里的连接旧，拿到最新资源表后再查", async () => {
  // 表单里的 prov_new 是上一次复查合并进来的，页面的旧资源表里还没有它；最新资源表里有
  const s = existing((b) => ({ ...b, providerId: "prov_new" }));
  const latestResources = [...pageResources, { id: "prov_new", kind: "provider" }] as any[];
  const h = harness(s, { fresh: agent(200, { prompt: "别处改的提示词" }), latestResources });
  const r = await h.run();
  assert.equal(r.ok, true, "不能被页面的旧资源表误挡");
  assert.deepEqual(h.invalid, []);
  assert.equal(h.bodies[0].data.providerId, "prov_new");
});

test("saveAgentFlow（复审遗留）：依赖以非 Error 的值 reject 时也按保存失败处理，不会让编排本身抛出", async () => {
  const s = existing((b) => ({ ...b, description: "改了" }));
  const h = harness(s, { fresh: s.original, put: () => Promise.reject(undefined) });
  assert.deepEqual(await h.run(), { ok: false, reason: "failed" });
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0], /^error:保存 Agent 失败：/);
});

test("leavePrompt（复审 N1）：保存正停在「覆盖别处的修改？」时离开——先把覆盖确认按取消结算，改问普通的放弃确认；否则保存中问\"正在保存更改\"", () => {
  const saving = Promise.resolve({ ok: false, reason: "cancelled" } as const);
  assert.deepEqual(leavePrompt({ overwritePending: true, saving }), { cancelOverwrite: true, saving: null });
  assert.deepEqual(leavePrompt({ overwritePending: false, saving }), { cancelOverwrite: false, saving });
  assert.deepEqual(leavePrompt({ overwritePending: false, saving: null }), { cancelOverwrite: false, saving: null });
});

test("createAnswerGate（复审 N1）：一次等一个回答；answer 结算它，isPending 同步可读；没在等时 answer 什么都不做", async () => {
  const g = createAnswerGate();
  assert.equal(g.isPending(), false);
  g.answer(true); // 没在等：不报错
  const first = g.wait();
  assert.equal(g.isPending(), true);
  g.answer(false);
  assert.equal(g.isPending(), false);
  assert.equal(await first, false);
  // 上一个还没答又来一个：上一个按"取消"结算，不会永远挂着
  const a = g.wait();
  const b = g.wait();
  assert.equal(await a, false);
  g.answer(true);
  assert.equal(await b, true);
});

test("复审 N1：保存停在覆盖确认上时离开，按取消结算后保存随即结束——不再互相等待；不保存、冲突记下、草稿不丢", async () => {
  const gate = createAnswerGate();
  const s = existing((b) => ({ ...b, description: "我的描述" }));
  const h = harness(s, { fresh: agent(200, { description: "别人的描述" }), ask: () => gate.wait() });
  const saving = h.run();
  while (!gate.isPending()) await new Promise((r) => setTimeout(r, 0)); // 停在覆盖确认上
  const prompt = leavePrompt({ overwritePending: gate.isPending(), saving });
  assert.equal(prompt.cancelOverwrite, true);
  assert.equal(prompt.saving, null, "改问普通的放弃确认，不等这次保存");
  gate.answer(false);
  assert.deepEqual(await saving, { ok: false, reason: "cancelled" });
  assert.ok(!h.log.some((l) => l.startsWith("PUT")), "没有覆盖别处的修改");
  assert.deepEqual(h.form.conflicts, ["description"]);
  assert.equal(h.form.draft.description, "我的描述");
});
