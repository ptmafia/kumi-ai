/**
 * 走查 10/14（明天演示「+ → 新建本体 → 接数据 → 提问」）：
 *   P0-3 新建场景本体时默认改了公共本体——start_build 带 layer: scenario 后，update_build_progress 不传 ontology 落到公共本体，
 *        把进度写进公共本体草稿，还把会话目标改成公共本体。现在：场景还没建时进度记在会话上（页头步数照常），不写公共本体、
 *        不改会话目标的 layer；get_ontology 不带 id 时提示先建场景；create_scenario 后会话目标换成场景、进度并进场景草稿。
 *   第 16 条 已发布的场景在新会话里读到时说「已发布 v1，可以在它基础上继续完善」，不说「已建到第 8 步」；结果里给人读的名字（公共本体）。
 *   第 5 条 场景里 save_ontology 提交分组规则：直接退回并给改法（分群），不报「找不到关系」。
 *   第 8 条 运行被停止 / 失败后搭建记成暂停（侧栏「可继续」），下一次运行开始清掉；都发 build_mode 事件。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import {
  setupTestDb,
  teardownTestDb,
  stopInflightRuns,
  eventsOfRun,
} from "./helpers/db.ts";
import {
  startApp,
  startScriptedModel,
  type ScriptInput,
} from "./helpers/scripted-model.ts";
import { coreDef } from "./helpers/ontology-defs.ts";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {} };
const { buildBadge, buildListTag, buildListHint } = await import(
  "../src/features/conversation/buildBadge.ts"
);

test("暂停的搭建：页头「本体搭建已暂停 · 第 2/5 步」（中性色、能结束、悬停说明），侧栏「可继续」", () => {
  const b = { kind: "ontology", active: true, paused: true, step: 2, total: 5 };
  assert.deepEqual(buildBadge(b), {
    text: "本体搭建已暂停 · 第 2/5 步",
    action: "本体搭建已暂停 · 第 2/5 步",
    tone: "neutral",
    canEnd: true,
    endLabel: "结束搭建",
    hint: "搭建已暂停，发消息接着搭",
  });
  assert.equal(
    buildBadge({ kind: "app", active: true, paused: true })!.text,
    "搭建已暂停",
  );
  assert.equal(
    buildBadge({
      kind: "integration",
      active: true,
      paused: true,
      target: { name: "Shopify" },
    })!.endLabel,
    "结束接入",
  );
  assert.equal(buildListTag(b), "可继续");
  assert.equal(buildListHint(b), "搭建已暂停，发消息接着搭");
  assert.equal(buildListTag({ kind: "ontology", active: true }), "搭建中");
  assert.equal(buildListHint({ kind: "ontology", active: true }), null);
  // 已结束的不算暂停（旧标记里残留 paused 也不显示）
  assert.equal(
    buildListTag({
      kind: "ontology",
      active: false,
      paused: true,
      outcome: "ended",
    }),
    "搭建",
  );
  assert.equal(
    buildBadge({
      kind: "ontology",
      active: false,
      paused: true,
      outcome: "ended",
    }),
    null,
  );
});

await setupTestDb("ontology-build-scenario-pending");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, createScenario } = await import(
  "../server/ontology/defs.ts"
);
const { publish } = await import("../server/ontology/publish.ts");
const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
const { mergeSessionBuild } = await import(
  "../shared/ontology/build/progress.ts"
);

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({
  workspaceId: ws,
  role: "owner",
});
const owner = {
  workspaceId: ws,
  userId: ownerRow!.userId,
  role: "owner" as const,
};

const provider = await app.request("/resources", "POST", {
  kind: "provider",
  name: "测试模型",
  data: {
    protocol: "openai",
    baseUrl: model.base,
    model: "scn-pending",
    contextWindow: 64000,
    maxRetries: 0,
  },
  secret: "k",
});
assert.equal(provider.status, 201, provider.text);
assert.equal(
  (
    await app.request("/settings/assistant", "PUT", {
      providerId: provider.body.id,
    })
  ).status,
  200,
);

// 公共本体：团队维护的类型（已发布，公共本体里已经有东西）
const core = await getOntology(owner, "core");
{
  const d = coreDef();
  await saveDraft(owner, "core", {
    definition: {
      ...d,
      types: d.types.filter((t) => t.origin === "native"),
      links: [],
      measures: [],
      metrics: [],
      groupingRules: [],
    } as never,
    expectedDraftHash: core.data.draftHash,
  });
  await publish(owner, "core");
}

type Step = (r: Record<string, any>, i: ScriptInput) => any;
let steps: Step[] = [];
const seen: Record<string, any> = {};
const raw: Record<string, string> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(
      content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""),
    );
  } catch {
    return { raw: content };
  }
};
model.setScript("scn-pending", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  const r: Record<string, any> = {};
  for (const x of i.toolResults) {
    r[x.id] = jsonOf(x.content);
    raw[x.id] = x.content;
  }
  Object.assign(seen, r);
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(r, i);
});
const call = (id: string, name: string, args: unknown) => ({
  calls: [{ id, name, args }],
});
const send = async (sessionId: string, input: string) => {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
};
const pausedOrDone = (x: any) =>
  x.status === "awaiting_approval" || !["running"].includes(x.status);
async function drive(runId: string) {
  for (let k = 0; k < 30; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return run;
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval") continue;
      assert.equal(
        (
          await app.request(`/actions/${a.id}/decision`, "POST", {
            approved: true,
          })
        ).status,
        200,
      );
    }
  }
  throw new Error("运行没结束");
}
const buildOf = async (sid: string) =>
  (await app.request(`/sessions/${sid}`)).body.session.build;
const coreBuild = async () =>
  ((await getOntology(owner, "core")).data.draft as any).build;
const buildEvents = async (runId: string) =>
  (await eventsOfRun(runId))
    .filter((e: any) => e.type === "build_mode")
    .map((e: any) => JSON.parse(e.data).build);

let scenarioId = "";

test("新建场景本体、场景还没建：进度记在会话上，不写公共本体、不改会话目标；get_ontology 提示先建场景；create_scenario 后进度并进场景", async () => {
  const sid = (
    await app.request("/sessions", "POST", { build: { kind: "ontology" } })
  ).body.id as string;
  steps = [
    () =>
      call("s_start", "start_build", {
        kind: "ontology",
        name: "Meta 投放复盘",
        layer: "scenario",
      }),
    () =>
      call("s_prog", "update_build_progress", {
        step: 1,
        path: "template",
        decisions: [
          { id: "scope", title: "这次复盘看什么", recommended: "只看 Meta" },
        ],
      }),
    () => call("s_get", "get_ontology", {}),
    () =>
      call("s_prog2", "update_build_progress", {
        step: 3,
        decisions: [
          { id: "scope", title: "这次复盘看什么", choice: "只看 Meta" },
        ],
      }),
    () =>
      call("s_scn", "create_scenario", {
        name: "Meta 投放复盘",
        slug: "meta_review",
        description: "复盘 Meta 广告投放效果",
      }),
    () => call("s_get2", "get_ontology", {}),
    () => ({ text: "场景建好了。" }),
  ];
  const runId = await send(sid, "我想复盘 Meta 广告投放效果");
  const run = await drive(runId);
  assert.equal(run.status, "completed", run.error);

  // update_build_progress：进度在会话上，页头步数照常（第 3 步 → ② 看数据在哪）
  assert.equal(seen.s_prog.progress.phase, 1, raw.s_prog);
  assert.match(
    seen.s_prog.next,
    /新建场景本体「Meta 投放复盘」.*create_scenario/,
  );
  const before = await coreBuild();
  assert.equal(
    before?.sessions?.[sid],
    undefined,
    "公共本体草稿里没有这个会话的进度",
  );
  // get_ontology 不带 id：读到公共本体，提示先建场景；名字给人读的「公共本体」
  assert.equal(seen.s_get.layer, "core");
  assert.equal(seen.s_get.title, "公共本体");
  assert.equal(seen.s_get.buildingScenario?.name, "Meta 投放复盘");
  assert.match(seen.s_get.buildingScenario?.note ?? "", /create_scenario/);
  assert.match(
    seen.s_get.next,
    /这个对话在新建场景本体「Meta 投放复盘」.*create_scenario.*uses/,
  );
  assert.match(seen.s_get.next, /不写 core/);

  // 页头事件：目标一直是场景，没有变成公共本体
  const ev = await buildEvents(runId);
  assert.ok(ev.length >= 3, JSON.stringify(ev));
  assert.ok(
    ev.every((b: any) => b.target?.layer === "scenario"),
    JSON.stringify(ev.map((b: any) => b.target)),
  );
  assert.ok(
    ev.some((b: any) => b.step === 2 && !b.target?.id),
    "记进度时页头步数跟着变（第 3 步 → 第 2 大步）",
  );

  // create_scenario 之后：会话目标是这个场景（带 id），会话上的进度并进场景草稿
  scenarioId = seen.s_scn.id;
  assert.ok(scenarioId, raw.s_scn);
  const b = await buildOf(sid);
  assert.equal(b.target.id, scenarioId);
  assert.equal(b.target.layer, "scenario");
  assert.equal(b.target.name, "Meta 投放复盘");
  assert.equal(b.pendingProgress, undefined, "并进场景后会话上不再留进度");
  assert.equal(b.step, 2);
  const sdraft = (await getOntology(owner, scenarioId)).data.draft as any;
  assert.equal(sdraft.build.sessions[sid].step, 3);
  assert.deepEqual(
    sdraft.build.sessions[sid].decisions.map((d: any) => [d.id, d.choice]),
    [["scope", "只看 Meta"]],
  );
  assert.equal(
    (await coreBuild())?.sessions?.[sid],
    undefined,
    "公共本体草稿始终没有这个会话的进度",
  );
  // 之后不带 id 的 get_ontology 指向这个会话的场景
  assert.match(seen.s_get2.next, /这个会话在搭场景「Meta 投放复盘」/);
  assert.equal(seen.s_get2.buildingScenario, undefined);
});

test("场景里 save_ontology 提交分组规则：退回并给改法（分群），不报「找不到关系」", async () => {
  const sid = (
    await app.request("/sessions", "POST", {
      build: {
        kind: "ontology",
        target: { id: scenarioId, layer: "scenario" },
      },
    })
  ).body.id as string;
  steps = [
    () =>
      call("g_save", "save_ontology", {
        target: scenarioId,
        changes: [
          {
            kind: "groupingRule",
            op: "add",
            name: "by_goal",
            value: {
              title: "按投放目的归类",
              link: "spend_campaign",
              target: { type: "marketing_initiative", key: "x" },
              match: { property: "name", where: "contains(name, '销量-合创')" },
            },
          },
        ],
      }),
    () => ({ text: "好" }),
  ];
  const run = await drive(await send(sid, "按活动名里的投放目的给活动分类"));
  assert.equal(run.status, "completed", run.error);
  assert.match(raw.g_save, /场景里不能存分组规则「按投放目的归类」/);
  assert.match(raw.g_save, /分群/);
  assert.match(raw.g_save, /不要换成改公共本体的写法绕过/);
  assert.doesNotMatch(raw.g_save, /找不到关系/);
});

test("已发布的场景在新会话里：进度行写「已发布 v1，可以在它基础上继续完善」，不说建到第几步", async () => {
  const other = await createScenario(owner, {
    name: "双 11 复盘",
    slug: "d11",
    description: "双 11 投放复盘",
    uses: [],
  });
  await writeBuildMeta(owner, other.id, (d: any) => ({
    build: mergeSessionBuild(
      d.build,
      { step: 8, decisions: [{ id: "q", title: "基准问题", choice: "保留" }] },
      { at: Date.now(), sessionId: "session_old" },
    ).build,
  }));
  await publish(owner, other.id);
  const sid = (
    await app.request("/sessions", "POST", { build: { kind: "ontology" } })
  ).body.id as string;
  steps = [
    () => call("p_get", "get_ontology", { id: other.id }),
    () => ({ text: "好" }),
  ];
  const run = await drive(await send(sid, "我想复盘双 11"));
  assert.equal(run.status, "completed", run.error);
  assert.equal(seen.p_get.build.published, true, raw.p_get);
  assert.equal(seen.p_get.build.line, "已发布 v1，可以在它基础上继续完善");
  assert.equal(
    seen.p_get.build.progress,
    undefined,
    "不给页头「第 8 步」的进度",
  );
  assert.doesNotMatch(seen.p_get.next, /第 8 步/);
  assert.match(seen.p_get.next, /已发布 v1/);
});

test("运行被停止：搭建记成暂停（发 build_mode）；下一次运行开始清掉暂停", async () => {
  const sid = (
    await app.request("/sessions", "POST", { build: { kind: "ontology" } })
  ).body.id as string;
  steps = [() => ({ text: "慢慢想", delayMs: 4000 })];
  const runId = await send(sid, "我想复盘 Meta 广告投放效果");
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(
    (await app.request(`/runs/${runId}/cancel`, "POST")).status,
    200,
  );
  const done = await app.waitRun(runId);
  assert.equal(done.status, "cancelled");
  const b = await buildOf(sid);
  assert.equal(b.active, true, "不结束搭建");
  assert.equal(b.paused, true);
  assert.equal(buildListTag(b), "可继续");
  const ev = await buildEvents(runId);
  assert.equal(
    ev.at(-1)?.paused,
    true,
    "停止时发 build_mode（页头、侧栏跟着变）",
  );

  steps = [() => ({ text: "接着搭。" })];
  const next = await send(sid, "继续");
  assert.equal((await app.waitRun(next)).status, "completed");
  const b2 = await buildOf(sid);
  assert.equal(b2.active, true);
  assert.equal(b2.paused, undefined, "下一次运行开始清掉暂停");
  assert.equal(
    (await buildEvents(next))[0]?.paused,
    undefined,
    "运行开始时发 build_mode（页头回到「正在搭建」）",
  );
});

test("运行失败：搭建同样记成暂停；不在搭建里的会话不动", async () => {
  const bad = await app.request("/resources", "POST", {
    kind: "provider",
    name: "坏模型",
    data: {
      protocol: "openai",
      baseUrl: "http://127.0.0.1:9/v1",
      model: "x",
      contextWindow: 64000,
      maxRetries: 0,
    },
    secret: "k",
  });
  assert.equal(bad.status, 201, bad.text);
  assert.equal(
    (
      await app.request("/settings/assistant", "PUT", {
        providerId: bad.body.id,
      })
    ).status,
    200,
  );
  try {
    const sid = (
      await app.request("/sessions", "POST", { build: { kind: "ontology" } })
    ).body.id as string;
    const done = await app.waitRun(await send(sid, "搭本体"));
    assert.equal(done.status, "failed", JSON.stringify(done));
    assert.equal((await buildOf(sid)).paused, true);
    const plain = (await app.request("/sessions", "POST", {})).body
      .id as string;
    assert.equal(
      (await app.waitRun(await send(plain, "上周花了多少"))).status,
      "failed",
    );
    assert.equal((await buildOf(plain)) ?? null, null);
  } finally {
    assert.equal(
      (
        await app.request("/settings/assistant", "PUT", {
          providerId: provider.body.id,
        })
      ).status,
      200,
    );
  }
});
