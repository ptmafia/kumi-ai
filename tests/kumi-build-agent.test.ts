/**
 * Kumi 的「新建 Agent」搭建模式（2026-10-14 用户反馈：明确说「创建 Agent」，却被引去做了应用）。脚本化模型、Kumi 会话：
 *   - POST /sessions { build: { kind: "agent" } }：首轮有 list_agent_options / get_agent / save_agent，系统提示词是「搭建模式：新建 Agent」；日常问答没有；
 *   - save_agent 走确认（确认卡 agent_save：引用换成名字、确认方式按工作空间上限收紧），建出的 Agent 与「连接与能力」里建的同一种存储与校验，
 *     默认发布、发布即收尾（outcome published、目标是这个 Agent）；之后在 Kumi 会话里 @ 它（agentId）就由它回答；
 *   - 改已有 Agent：start_build 带 id 只能是本会话的或用户这一轮点名的（与 open_app_project 同一条规则），get_agent 读出、save_agent 在原 Agent 上改；
 *   - 权限：成员没有 start_build、POST /sessions 带 agent 搭建 403；看不到的 Agent 改不了；上限：开场问题 > 4 个按 agentSchema 报错。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("kumi-build-agent");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const providerId = p.body.id as string;

const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const bodyOf = (content: string) => content.replace(/^\[step:[^\]]*\]\n/, "");
const resultOf = (i: ScriptInput, n: number) => JSON.parse(bodyOf(i.toolResults[n].content));
type As = { cookie?: string } | undefined;

/** 发一条消息，遇到确认就同意（记下确认卡），直到运行结束 */
const send = async (sid: string, input: string, o: { as?: As; agentId?: string; cards?: any[] } = {}) => {
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input, ...(o.agentId ? { agentId: o.agentId } : {}) }, o.as);
  assert.equal(r.status, 201, r.text);
  const runId = r.body.runId as string;
  for (;;) {
    const run = await waitRun(runId, o.as, (x) => x.status !== "running");
    if (run.status !== "awaiting_approval") {
      assert.equal(run.status, "completed", JSON.stringify(run));
      return runId;
    }
    const action = run.actions.find((a: any) => a.status === "pending") ?? run.actions[run.actions.length - 1];
    o.cards?.push(action);
    const d = await app.request(`/actions/${action.id}/decision`, "POST", { approved: true }, o.as);
    assert.equal(d.status, 200, d.text);
    await waitRun(runId, o.as, (x) => x.status !== "awaiting_approval" || x.actions.every((a: any) => a.id !== action.id || a.status !== "pending"));
  }
};
const waitRun = async (runId: string, as: As, done: (r: any) => boolean) => {
  for (let n = 0; n < 1500; n++) {
    const r = await app.request("/runs/" + runId, "GET", undefined, as);
    assert.equal(r.status, 200, r.text);
    if (done(r.body)) return r.body;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有到达预期状态");
};
const agentSession = async (as?: As, target?: { id?: string; name?: string }) => {
  const r = await app.request("/sessions", "POST", { build: { kind: "agent", ...(target ? { target } : {}) } }, as);
  assert.equal(r.status, 201, r.text);
  return r.body.id as string;
};
const buildOf = async (sid: string) => (await app.request(`/sessions/${sid}`)).body.session.build;
const agents = async () => {
  const list = (await app.request("/resources")).body.filter((x: any) => x.kind === "agent");
  // 列表给的是摘要：逐个读全量配置
  const full = await Promise.all(list.map(async (x: any) => (await app.request(`/resources/${x.id}`)).body));
  return full.filter((x: any) => x.data?.system !== "kumi");
};
const AGENT_TOOLS = ["list_agent_options", "get_agent", "save_agent"];
const INSTRUCTIONS = "你是 ptengine 客户行为分析助手。\n- 先看访问、跳出、转化三个指标，按渠道拆开。\n- 先给结论，带指标名和口径。\n- 数据不全时先问用户要看哪个时间段。";

test("新建 Agent：首轮有搭建工具 → list_agent_options → save_agent 走确认（确认方式按上限收紧）→ 建成并发布、搭建收尾；@ 它就由它回答", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (/ptengine 客户行为分析助手/.test(i.system)) return { text: "我是 ptengine 客户行为分析（被 @ 的 Agent 回答）" };
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (/专门分析 ptengine/.test(i.lastUser)) {
      const n = i.toolResults.length;
      if (n === 0) return { calls: [{ id: "c1", name: "list_agent_options", args: {} }] };
      if (n === 1)
        return {
          calls: [
            {
              id: "c2",
              name: "save_agent",
              args: { name: "ptengine 客户行为分析", description: "分析 ptengine 的访问与转化，给增长团队用", instructions: INSTRUCTIONS, approval: "solo", starters: ["上周新访客的跳出率为什么升高了？"] },
            },
          ],
        };
      return { text: "建好了：在对话里 @ptengine 客户行为分析 就能问" };
    }
    return { text: "好" };
  });
  const sid = await agentSession();
  const cards: any[] = [];
  await send(sid, "我想建一个 Agent，专门分析 ptengine 的客户行为", { cards });
  assert.ok(AGENT_TOOLS.every((n) => turns[0].tools.includes(n)), turns[0].tools.join(","));
  assert.match(turns[0].system, /## 搭建模式：新建 Agent/);
  // 可选项：模型、确认方式上限（Kumi 默认「始终询问」）
  const options = resultOf(turns[1], 0);
  assert.ok(options.models.some((m: any) => m.id === providerId), JSON.stringify(options.models));
  assert.equal(options.approvalCap, "ask");
  // 确认卡：agent_save 预览，solo 按上限收紧为 ask 并提醒
  assert.equal(cards.length, 1);
  assert.equal(cards[0].preview?.component, "agent_save", JSON.stringify(cards[0]));
  assert.equal(cards[0].preview.data.mode, "create");
  assert.equal(cards[0].preview.data.approval, "ask");
  assert.equal(cards[0].preview.data.capped, true);
  assert.equal(cards[0].preview.data.publish, true);
  assert.match(cards[0].preview.data.model, /测试模型/);
  // 保存结果：建成、发布、怎么用
  const saved = resultOf(turns[2], 1);
  assert.equal(saved.saved, true);
  assert.equal(saved.created, true);
  assert.equal(saved.agent.status, "published");
  assert.match(saved.agent.url, /^#\/agents\//);
  assert.match(saved.howToUse, /@ptengine 客户行为分析/);
  assert.match(saved.approvalNote, /上限/);
  // 存储与「连接与能力」里的 Agent 一样：普通 Agent 资源、已发布、确认方式 ask（执行前确认、不 Solo）、模型是工作空间默认
  const list = await agents();
  const a = list.find((x: any) => x.name === "ptengine 客户行为分析");
  assert.ok(a, JSON.stringify(list.map((x: any) => x.name)));
  assert.equal(a.data.status, "ready");
  assert.equal(a.data.soloMode, false);
  assert.equal(a.data.sandboxConfirm, true);
  assert.equal(a.data.providerId, providerId);
  assert.equal(a.data.prompt, INSTRUCTIONS);
  assert.deepEqual(a.data.starters, ["上周新访客的跳出率为什么升高了？"]);
  // 发布即收尾：页头「Agent 已发布」，目标是这个 Agent
  const b = await buildOf(sid);
  assert.equal(b.active, false);
  assert.equal(b.outcome, "published");
  assert.equal(b.target.id, a.id);
  assert.equal(b.target.name, "ptengine 客户行为分析");
  // 在 Kumi 会话里 @ 它：这一条由它回答（它的指令进系统提示词）
  const daily = (await app.request("/sessions", "POST", {})).body.id as string;
  turns.length = 0;
  await send(daily, "上周新访客的跳出率为什么升高了？", { agentId: a.id });
  const msgs = (await app.request(`/sessions/${daily}`)).body;
  assert.match(JSON.stringify(msgs), /被 @ 的 Agent 回答/);
  // 日常问答（Kumi 自己）没有搭建工具
  await send(daily, "上周怎么样");
  assert.ok(turns.length > 0 && AGENT_TOOLS.every((n) => !turns[0].tools.includes(n)), "日常问答没有新建 Agent 的工具");
});

test("日常问答里说「创建 Agent」：有强提示进入 agent 搭建；运行中 start_build(agent) 后下一轮就有工具", async () => {
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0) return { calls: [{ id: "s1", name: "start_build", args: { kind: "agent", name: "投放预算盯盘" } }] };
    return { text: "好，先说说它要盯哪些预算" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(sid, "帮我创建一个智能体，每天盯投放预算");
  assert.match(JSON.stringify(turns[0]), /明确的搭建请求（新建 Agent）[^"]*kind: \\"agent\\"/, "强提示：第一步调 start_build(agent)");
  assert.ok(AGENT_TOOLS.every((n) => turns[1].tools.includes(n)), turns[1].tools.join(","));
  const b = await buildOf(sid);
  assert.equal(b.kind, "agent");
  assert.equal(b.active, true);
  assert.equal(b.target.name, "投放预算盯盘");
});

test("改已有 Agent：点名的才能改（get_agent 读出 → save_agent 在原 Agent 上改，不另建）；没点名的不读不改", async () => {
  const mk = async (name: string) => {
    const r = await app.request("/resources", "POST", { kind: "agent", name, data: { prompt: `你是${name}。`, providerId, description: `${name}的说明` } });
    assert.equal(r.status, 201, r.text);
    return r.body.id as string;
  };
  const dailyId = await mk("投放日报");
  const otherId = await mk("竞品监控");
  const before = (await agents()).length;
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    const n = i.toolResults.length;
    if (/投放日报/.test(i.lastUser)) {
      if (n === 0) return { calls: [{ id: "a1", name: "start_build", args: { kind: "agent", id: dailyId } }] };
      if (n === 1) return { calls: [{ id: "a2", name: "get_agent", args: { id: dailyId } }] };
      if (n === 2) return { calls: [{ id: "a3", name: "save_agent", args: { id: dailyId, instructions: "你是投放日报。每天 9 点前给出昨天各渠道花费与 ROAS。" } }] };
      // 没点名的：读和改都不行
      if (n === 3) return { calls: [{ id: "a4", name: "get_agent", args: { id: otherId } }] };
      if (n === 4) return { calls: [{ id: "a5", name: "save_agent", args: { id: otherId, instructions: "被改了" } }] };
      return { text: "改好了" };
    }
    return { text: "好" };
  });
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const cards: any[] = [];
  await send(sid, "改一下「投放日报」这个 Agent 的指令，每天 9 点前出", { cards });
  const last = turns[turns.length - 1];
  assert.equal(resultOf(last, 0).ok, true, "点名的可以重新进入");
  const got = (() => {
    try {
      return resultOf(last, 1);
    } catch {
      throw new Error(last.toolResults.map((x) => x.content).join("\n---\n"));
    }
  })();
  assert.equal(got.name, "投放日报");
  assert.equal(got.instructions, "你是投放日报。");
  assert.equal(got.canEdit, true);
  let saved: any;
  try {
    saved = resultOf(last, 2);
  } catch {
    throw new Error(last.toolResults.map((x) => x.content).join("\n---\n"));
  }
  assert.equal(saved.created, false);
  assert.equal(saved.agent.id, dailyId);
  assert.equal(cards[0].preview.data.mode, "update");
  assert.match(bodyOf(last.toolResults[3].content), /没有动「竞品监控」/);
  assert.match(bodyOf(last.toolResults[4].content), /没有动「竞品监控」/);
  assert.equal(cards.length, 1, "没点名的 save_agent 不弹确认卡");
  assert.equal((await agents()).length, before, "没有另建");
  const all = await agents();
  assert.match(all.find((x: any) => x.id === dailyId).data.prompt, /9 点前/);
  assert.equal(all.find((x: any) => x.id === dailyId).data.description, "投放日报的说明", "没给的字段保持原样");
  assert.equal(all.find((x: any) => x.id === otherId).data.prompt, "你是竞品监控。");
  // start_build 带别的 Agent 的 id（本轮没点名）：拒绝
  turns.length = 0;
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0) return { calls: [{ id: "b1", name: "start_build", args: { kind: "agent", id: otherId } }] };
    return { text: "先问一下" };
  });
  const s2 = (await app.request("/sessions", "POST", {})).body.id as string;
  await send(s2, "帮我把那个 Agent 改成每天发两次");
  assert.match(bodyOf(turns[1].toolResults[0].content), /没有动「竞品监控」/);
  assert.equal((await buildOf(s2))?.active ?? false, false);
});

test("权限与上限：成员没有 start_build、建不了 Agent 搭建；看不到的 Agent 改不了；开场问题超过 4 个报错", async () => {
  const member = await app.addMember("member");
  const r = await app.request("/sessions", "POST", { build: { kind: "agent" } }, member);
  assert.equal(r.status, 403, r.text);
  const BM = await import("../server/engine/build-modes.ts");
  assert.ok(!BM.buildKindsFor("member").includes("agent"));
  assert.ok(BM.buildKindsFor("editor").includes("agent"));
  assert.ok(BM.buildKindsFor("owner").includes("agent"));
  const editor = await app.addMember("editor");
  // 所有者的私有 Agent：编辑者看不到，进不了它的搭建
  const priv = await app.request("/resources", "POST", { kind: "agent", name: "私人助理", data: { prompt: "私人", providerId } });
  assert.equal(priv.status, 201, priv.text);
  const share = await app.request(`/assets/${priv.body.id}/sharing`, "PUT", { visibility: "private" });
  assert.ok(share.status === 200, share.text);
  const denied = await app.request("/sessions", "POST", { build: { kind: "agent", target: { id: priv.body.id } } }, editor);
  assert.ok(denied.status === 404 || denied.status === 403, denied.text);
  // 编辑者能新建：save_agent 开场问题 5 个 → agentSchema 报错，不建
  const turns: ScriptInput[] = [];
  model.setScript("kumi-agent", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    turns.push(i);
    if (i.toolResults.length === 0)
      return { calls: [{ id: "e1", name: "save_agent", args: { name: "开场太多", description: "x", instructions: "你是测试 Agent，回答问题。", starters: ["1", "2", "3", "4", "5"] } }] };
    return { text: "好" };
  });
  const before = (await agents()).length;
  const sid = await agentSession(editor);
  await send(sid, "建一个 Agent", { as: editor });
  assert.match(bodyOf(turns[1].toolResults[0].content), /starters|开场/);
  assert.equal((await agents()).length, before);
});

test("意图规则：Agent / 智能体 / 助手（三语）进 agent；做应用 / 页面 / 看板才是应用；概念问题不进", async () => {
  const { explicitBuildKind, buildIntentHint, wishQuestion } = await import("../server/engine/build-modes.ts");
  const agent = [
    "我想建一个 Agent，专门分析 ptengine 的客户行为",
    "创建 Agent",
    "帮我创建一个智能体，每天盯投放预算",
    "做一个写小红书文案的助手",
    "把这套做法存成 Agent",
    "改一下「投放日报」这个 Agent 的指令",
    "建一个 Agent，帮我做看板",
    "Create an agent that analyzes our Ptengine customer behavior",
    "Build an assistant for weekly ad reports",
    "Turn this workflow into an agent",
    "顧客行動を分析するエージェントを作って",
    "週次レポート用のアシスタントを作成して",
  ];
  for (const s of agent) assert.equal(explicitBuildKind(s), "agent", s);
  const app_ = ["做个 ptengine 客户分析应用", "做一个能调用 Agent 的应用", "做个客户分析助手应用", "Build a dashboard for the agent", "Make a dashboard for weekly ROAS by channel", "週次ダッシュボードを作って"];
  for (const s of app_) assert.equal(explicitBuildKind(s), "app", s);
  const none = ["Agent 是什么", "Agent 和技能有什么区别", "给我一些建议，用哪个 Agent 好", "Kumi 助手的设置在哪里改", "帮我配置一下 Kumi 助手", "How do agents work?", "エージェントとは何ですか"];
  for (const s of none) assert.equal(explicitBuildKind(s), null, s);
  assert.match(buildIntentHint("我想建一个 Agent，专门分析 ptengine 的客户行为", { role: "owner" })!, /kind: "agent"/);
  assert.match(buildIntentHint("创建 Agent", { role: "member" })!, /没有权限/);
  // 搭建种类的提问：有 Agent 选项，不预选
  const q = wishQuestion("我想以后每周不用手动拉数了", "zh", BMkinds())!;
  const kind = (q.form as any).properties.kind;
  assert.equal(kind.default, undefined, "不预选");
  assert.ok(kind.oneOf.some((o: any) => o.const === "agent"));
});
const BMkinds = () => ["ontology", "app", "integration", "mcp", "skill", "agent"] as any;

test("「做成哪一种搭建」的提问：识别出来（去掉 default）；其他提问不算", async () => {
  const { buildKindChoiceKey } = await import("../shared/assistant.ts");
  assert.equal(buildKindChoiceKey({ type: "object", properties: { kind: { type: "string", oneOf: [{ const: "app" }, { const: "agent" }], default: "app" } } }), "kind");
  assert.equal(buildKindChoiceKey({ type: "object", properties: { goal: { type: "string", oneOf: [{ const: "acquire" }, { const: "convert" }] } } }), null);
  assert.equal(buildKindChoiceKey({ type: "object", properties: { k: { type: "string", enum: ["app"] } } }), null, "只有一个选项不算");
});
