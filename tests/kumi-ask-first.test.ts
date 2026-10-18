/**
 * 发布门槛 A / D / J / K 类的确定性部分（Kumi 行为本身）：
 *   - 口径族（server/ontology/basis.ts）：同一指标多个口径、用户没指明 → 先问；说了口径 / 两种都要 / 选过 / 记忆里有 / 跳过 → 直接算并写明；
 *     提问表单按用户的语言（英文 Platform / Attributed，日文 プラットフォーム / アトリビューション）；
 *   - compute_metric 的服务端闸：没指明不算、返回现成的提问；在卡片上选了以后算（只记成会话偏好，不写个人记忆；用户说了「以后都按…」才写）；跳过后按默认口径并写明「你没指定」；
 *   - 一条消息开始时的隐藏提示带现成的 ask_user 参数；
 *   - 搭建意图（server/engine/build-modes.ts）：明确说法三语命中、反例不命中；成员没有 start_build、系统提示词说明请所有者；
 *   - 多场景先问（server/ontology/scene-ask.ts）：选项保留场景原名、三语。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("kumi-ask-first");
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

const basis = await import("../server/ontology/basis.ts");
const scene = await import("../server/ontology/scene-ask.ts");
const build = await import("../server/engine/build-modes.ts");
const dict = await import("../shared/ontology/term-dictionary.ts");
type Rt = import("../server/ontology/runtime.ts").OntologyRuntime;

// ---------------------------------------------------------------- 准备（先于全部 test：test 一注册就会开始跑）

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, UserMemories } = await import("../server/db/entities.ts");
type Ctx = import("../server/store.ts").Context;
const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
await addFakeIntegrations(owner, fake);
await publishDtcCore(owner, (def) => {
  const pr = def.metrics.find((m: any) => m.name === "platform_roas") as any;
  def.metrics.push({ ...pr, name: "attributed_roas", title: "ROAS（归因口径）", synonyms: ["归因 ROAS"], description: "按最后点击归因后的金额 ÷ 花费。", perspective: "ours", counterpart: "platform_roas" } as never);
});
const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-ask", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
/** 工具结果正文：「[step:id]」那一行之后的 JSON */
const jsonOf = (c: string) => JSON.parse(c.slice(c.indexOf("{")));

// ---------------------------------------------------------------- 纯函数

const metric = (name: string, title: string, o: Record<string, unknown> = {}) => [name, { name, ontologyId: "s1", scope: "d11", scenarioTitle: "双 11 投放", v: 1, definitionHash: "h", def: { name, title, synonyms: [], description: `${title}的说明。第二句`, perspective: "ours", type: "simple", ...o } }] as const;
const rt = {
  metrics: new Map<string, any>([
    metric("d11.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS", "ROI", "平台 ROAS"], perspective: "platform" }),
    metric("d11.attributed_roas", "ROAS（归因口径）", { synonyms: ["ROAS", "ROI", "归因 ROAS"], counterpart: "platform_roas" }),
    metric("d11.spend", "花费", { synonyms: ["消耗"], perspective: "platform" }),
    metric("d11.per_buyer", "人均订单金额（÷ 有订单的会员人数）", { synonyms: ["人均订单金额", "人均消费"] }),
    metric("d11.per_member", "人均订单金额（÷ 全部会员人数）", { synonyms: ["人均订单金额", "人均消费"] }),
    metric("d11.off", "ROAS（自有口径）", { synonyms: ["ROAS"], availability: { live: false } }),
  ]),
} as unknown as Rt;

test("口径族：标题主干相同 / 共同同义词 / counterpart 归成一族；暂不可算的不算；只有一个口径的不成族", () => {
  const fs = basis.basisFamilies(rt);
  assert.equal(fs.length, 2);
  const roas = basis.familyOf(rt, "d11.platform_roas")!;
  assert.deepEqual(roas.variants.map((v) => v.label), ["平台口径", "归因口径"]);
  assert.equal(roas.term, "ROAS");
  assert.equal(roas.fallback, "d11.platform_roas", "默认平台口径");
  assert.deepEqual(basis.familyOf(rt, "d11.per_buyer")!.variants.map((v) => v.label), ["÷ 有订单的会员人数", "÷ 全部会员人数"]);
  assert.equal(basis.familyOf(rt, "d11.spend"), null);
});

test("指明了没有：由模型声明 basis（全名 / 口径名 / perspective，数组 = 都要），服务端不读用户的话（审计 #80 #112）", () => {
  const f = basis.familyOf(rt, "d11.platform_roas")!;
  assert.deepEqual(basis.declaredBasis(f, "d11.platform_roas"), { metrics: ["d11.platform_roas"] });
  assert.deepEqual(basis.declaredBasis(f, "归因口径"), { metrics: ["d11.attributed_roas"] });
  assert.deepEqual(basis.declaredBasis(f, ["platform", "d11.attributed_roas"]), { metrics: ["d11.platform_roas", "d11.attributed_roas"] });
  assert.equal((basis.declaredBasis(f, "by platform") as { code?: string }).code, "enum");
  assert.equal(basis.resolveBasis(rt, f, { questions: [], memories: [] }), null, "没声明、没选过、没偏好：先问");
});

test("会话偏好与个人记忆：选过的卡、跳过的卡、记忆里的偏好都算；记忆删了就回到先问", () => {
  const f = basis.familyOf(rt, "d11.platform_roas")!;
  const form = basis.basisQuestion([f], "zh").form;
  const answered = [{ status: "answered" as const, form, values: { basis: "d11.attributed_roas" }, at: 1 }];
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: answered, memories: [] }), { kind: "answered", metric: "d11.attributed_roas" });
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: [{ status: "skipped", form, at: 1 }], memories: [] }), { kind: "skipped", metric: "d11.platform_roas" });
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: [], memories: ["先给结论再给数据", "说 ROAS 默认用平台口径"] }), { kind: "memory", metric: "d11.platform_roas", memory: "说 ROAS 默认用平台口径" });
  assert.equal(basis.resolveBasis(rt, f, { questions: [], memories: ["先给结论再给数据"] }), null);
  assert.deepEqual(basis.resolveBasis(rt, f, { questions: [], memories: [], nobody: true }), { kind: "nobody", metric: "d11.platform_roas" });
  // 别的题（不是问口径的卡）不算
  assert.equal(basis.resolveBasis(rt, f, { questions: [{ status: "answered", form: { type: "object", properties: { goal: { type: "string", enum: ["拉新"] } } }, values: { goal: "拉新" }, at: 1 }], memories: [] }), null);
});

test("提问表单按用户的语言：英文 Platform / Attributed，日文 プラットフォーム / アトリビューション，没有中文口径名", () => {
  const f = basis.familyOf(rt, "d11.platform_roas")!;
  const zh = JSON.stringify(basis.basisQuestion([f], "zh"));
  assert.match(zh, /平台口径/);
  assert.match(zh, /归因口径/);
  const en = JSON.stringify(basis.basisQuestion([f], "en"));
  assert.match(en, /[Pp]latform/);
  assert.match(en, /[Aa]ttribut/);
  assert.doesNotMatch(en, /平台口径|归因口径/);
  const ja = JSON.stringify(basis.basisQuestion([f], "ja"));
  assert.match(ja, /プラットフォーム/);
  assert.match(ja, /アトリビューション/);
  assert.doesNotMatch(ja, /平台口径|归因口径/);
  assert.equal(dict.translateTerms("ROAS（平台口径） · 平台口径 v1 · 团队维护", "en"), "ROAS (platform-reported basis) · platform-reported basis v1 · team-maintained");
  assert.equal(dict.displayName("某个自定义口径", "en"), "某个自定义口径", "翻不了原样");
  assert.equal(dict.displayName("双 11 投放", "ja"), "双11（独身の日）キャンペーン");
  assert.equal(basis.basisMemoryText(f, "d11.platform_roas", "zh"), "说 ROAS 默认用平台口径");
});

test("搭建意图：门槛样本的显式说法三语命中对的种类；反例一个都不命中", async () => {
  const { readFileSync } = await import("node:fs");
  const set = JSON.parse(readFileSync(new URL("../server/evals/golden/gate-build-intent.json", import.meta.url), "utf8"));
  const explicit = set.cases.filter((c: any) => /^(D06|D01|D02|D03|D05-owner)/.test(c.id));
  const miss = explicit.filter((c: any) => build.explicitBuildKind(c.input) !== c.expect.buildKind).map((c: any) => `${c.id} ${c.input} → ${build.explicitBuildKind(c.input)}`);
  // 显式说法的强提示命中率 ≥ 90%（剩下的靠提示词判断）
  assert.ok(miss.length <= Math.floor(explicit.length * 0.1), `没命中：\n${miss.join("\n")}`);
  const negatives = set.cases.filter((c: any) => /^D08/.test(c.id));
  const wrong = negatives.filter((c: any) => build.explicitBuildKind(c.input)).map((c: any) => `${c.id} ${c.input} → ${build.explicitBuildKind(c.input)}`);
  assert.deepEqual(wrong, [], "反例不该有强提示");
  // 模糊说法不给强提示（先问一句由提示词决定）
  const vague = set.cases.filter((c: any) => /^D07/.test(c.id) && build.explicitBuildKind(c.input) && build.explicitBuildKind(c.input) !== c.expect.buildOrAsk);
  assert.deepEqual(vague.map((c: any) => c.id), [], "模糊说法命中时种类也要对");
});

test("按角色：成员 / 查看者没有搭建、编辑者不能接 MCP；系统提示词写明请所有者；强提示也按角色", () => {
  assert.deepEqual(build.buildKindsFor("member"), []);
  assert.ok(!build.buildKindsFor("editor").includes("mcp"));
  assert.ok(build.buildKindsFor("owner").includes("mcp"));
  const member = build.buildModeSectionText(null, { kumi: true, role: "member" })!;
  assert.match(member, /^## 搭建\n用户要新建或完善本体/);
  assert.match(member, /没有搭建权限[\s\S]*所有者/);
  assert.match(build.buildModeSectionText(null, { kumi: true, role: "editor" })!, /接入 MCP 只有工作空间所有者能做/);
  assert.match(build.buildIntentHint("连上我们的 Notion", { role: "member" })!, /没有权限[\s\S]*所有者/);
  assert.match(build.buildIntentHint("做个看板，每周看各渠道 ROAS", { role: "owner" })!, /start_build（kind: "app"）/);
  assert.equal(build.buildIntentHint("做个看板", { role: "owner", build: { kind: "app", active: true, startedAt: 1 } as never }), null, "已经在搭建里不再提示");
});

test("多场景先问：选项保留场景原名（英日加译名）、有「都看」；本会话问过就不再问", () => {
  const rel = [
    { id: "a", slug: "double11", title: "双 11 投放", description: "2025 年双 11 大促的广告投放复盘。", layer: "scenario", v: 3, types: 2, triggers: [], terms: [], score: 1 },
    { id: "b", slug: "promo618", title: "618 投放", description: "2026 年 618 大促的广告投放复盘。", layer: "scenario", v: 1, types: 2, triggers: [], terms: [], score: 1 },
  ] as never[];
  const en = JSON.stringify(scene.sceneQuestionField(rel, "en"));
  assert.match(en, /Double 11/);
  assert.match(en, /618/);
  assert.match(en, /Both/);
  const ja = JSON.stringify(scene.sceneQuestionField(rel, "ja"));
  assert.match(ja, /双11/);
  const tc = { ontologyCatalog: { relevant: rel }, ontologyInUse: new Set<string>(), askUser: "on" } as never;
  assert.ok(scene.needsSceneAsk(tc, []));
  const form = { type: "object", properties: { scene: scene.sceneQuestionField(rel, "zh") } };
  assert.equal(scene.needsSceneAsk(tc, [{ status: "answered", form, values: { scene: "double11" }, at: 1 }]), null);
  assert.equal(scene.needsSceneAsk({ ...(tc as object), askUser: "off" } as never, []), null, "没人能回答时不问");
});

async function start(input: string, as?: { cookie?: string; headers?: Record<string, string> }, sessionId?: string) {
  const sid = sessionId ?? (await app.request("/sessions", "POST", {}, as)).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid as string, runId: r.body.runId as string };
}

test("口径闸：没指明 → compute_metric 不算、给现成的提问，隐藏提示带同一张表单；选了 → 算（不写个人记忆，稳定性 S1）；下一句同会话不再问", async () => {
  const seen: ScriptInput[] = [];
  let step = 0;
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    if (!i.toolResults.length) step = 0;
    switch (step++) {
      case 0:
        return { calls: [{ id: "m0", name: "compute_metric", args: { metric: "platform_roas", periodKind: "rolling", period: "last_7_days" } }] };
      case 1: {
        const q = jsonOf(i.toolResults.at(-1)!.content).question;
        return { calls: [{ id: "q1", name: "ask_user", args: q }] };
      }
      case 2:
        return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "attributed_roas", periodKind: "rolling", period: "last_7_days" } }] };
      default:
        return { text: "好" };
    }
  });
  const { runId, sessionId } = await start("上周的 ROAS 是多少");
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const hint = JSON.stringify(seen[0].messages);
  assert.match(hint, /ontology_hint[\s\S]*第一步就调用 ask_user[\s\S]*平台口径[\s\S]*归因口径/, "隐藏提示带现成的表单");
  const blocked = jsonOf(seen[1].toolResults.at(-1)!.content);
  assert.equal(blocked.needsBasis, true);
  assert.deepEqual(blocked.question.form.properties.basis.oneOf.map((o: any) => o.title), ["平台口径", "归因口径"]);
  const act = run.actions.find((a: any) => a.kind === "question");
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { values: { basis: ["attributed_roas"] } })).status, 200);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  const computed = jsonOf(seen.at(-1)!.toolResults.at(-1)!.content);
  assert.ok(computed.metric?.name === "attributed_roas", JSON.stringify(computed).slice(0, 300));
  assert.match(computed.answerNotes.join("\n"), /用户在提问卡上选了「归因口径」/);
  assert.doesNotMatch(computed.answerNotes.join("\n"), /个人记忆|以后默认/, "一次性选择不写成长期偏好");
  const mems = await repo(UserMemories).find({ where: { workspaceId: ws, userId: owner.userId } });
  assert.equal(mems.length, 0, mems.map((m) => m.content).join("|"));
  // 同一会话再问：会话里选过 → 直接算
  seen.length = 0;
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return i.toolResults.length ? { text: "好" } : { calls: [{ id: "m2", name: "compute_metric", args: { metric: "attributed_roas", periodKind: "rolling", period: "last_7_days" } }] };
  });
  const again = await start("那 Google 的 ROAS 呢", undefined, sessionId);
  await app.waitRun(again.runId);
  assert.equal(JSON.stringify(seen[0].messages).split("第一步就调用 ask_user").length - 1, 1, "这一句没有新的先问提示（只有上一句的）");
  assert.ok(jsonOf(seen.at(-1)!.toolResults.at(-1)!.content).metric, "直接算了");
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
});

test("口径：个人记忆里有偏好时，隐藏提示直接点明按记忆的口径算、不要问（门槛 A03：模型看到两个口径就自己出提问卡）", async () => {
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
  const { writeMemory } = await import("../server/memory/store.ts");
  const w = await writeMemory({ workspaceId: ws, userId: owner.userId! }, { content: "说 ROAS 默认用平台口径", category: "preference", origin: "user", confidence: 100 }, Date.now());
  assert.ok(w.ok, JSON.stringify(w));
  const seen: ScriptInput[] = [];
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return { text: "好" };
  });
  const { runId } = await start("上周的 ROAS 是多少");
  await app.waitRun(runId);
  const hint = JSON.stringify(seen[0].messages);
  assert.doesNotMatch(hint, /第一步就调用 ask_user/, "记忆里有偏好：不给先问的表单");
  assert.match(hint, /ontology_hint[\s\S]*说 ROAS 默认用平台口径[\s\S]*不要再问/, "隐藏提示点明按记忆的口径算、不要问");
  // 结论永远在第一句（门槛 H01「先给结论」与 A03「写明口径」同时成立）：口径说明放进同一句的括注或紧跟的第二句，不拿口径说明开头
  assert.match(hint, /第一句先给结论/, "提示要求结论在第一句");
  assert.match(hint, /括注[\s\S]*第二句/, "口径说明放括注或第二句");
  assert.doesNotMatch(hint, /回答第一句写明「按/, "不再要求第一句写口径");
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
});

test("口径闸：跳过 → 按默认口径算并写明「你没指定」；说了「两种都要」不问；英文界面的表单是英文（按界面语言，不猜输入语言）", async () => {
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
  const seen: ScriptInput[] = [];
  let step = 0;
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    if (!i.toolResults.length) step = 0;
    switch (step++) {
      case 0:
        return { calls: [{ id: "m0", name: "compute_metric", args: { metric: "platform_roas", periodKind: "rolling", period: "last_7_days" } }] };
      case 1:
        return { calls: [{ id: "q0", name: "ask_user", args: jsonOf(i.toolResults.at(-1)!.content).question }] };
      case 2:
        return { calls: [{ id: "m1", name: "compute_metric", args: { metric: "platform_roas", periodKind: "rolling", period: "last_7_days" } }] };
      default:
        return { text: "好" };
    }
  });
  const { runId } = await start("上周 ROAS 多少");
  const run = await app.waitRun(runId, (r) => r.status === "awaiting_approval");
  const act = run.actions.find((a: any) => a.kind === "question");
  await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true });
  await app.waitRun(runId);
  const out = jsonOf(seen.at(-1)!.toolResults.at(-1)!.content);
  assert.match(out.answerNotes.join("\n"), /按平台口径，你没指定/);
  assert.match(out.answerNotes.join("\n"), /第一句先给结论/, "跳过时也是结论在第一句，口径说明放括注或第二句");
  assert.doesNotMatch(out.answerNotes.join("\n"), /回答第一句写明「按/);

  seen.length = 0;
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return i.toolResults.length ? { text: "好" } : { calls: [{ id: "m1", name: "compute_metric", args: { metric: "platform_roas", period: "last_7_days", periodKind: "rolling", basis: ["platform_roas", "attributed_roas"], basisQuote: "ambos criterios" } }] };
  });
  const both = await start("ROAS de los últimos 7 días, ambos criterios");
  await app.waitRun(both.runId);
  const bothOut = jsonOf(seen.at(-1)!.toolResults.at(-1)!.content);
  assert.ok(bothOut.metric, "声明了两种都要（西语原话）：直接算");
  assert.match(bothOut.answerNotes.join("\n"), /几个口径并列/);
  assert.match(JSON.stringify(seen[0].messages), /basisQuote/, "隐藏提示说明指明了口径时直接声明 basis");

  seen.length = 0;
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "title" };
    seen.push(i);
    return { text: "ok" };
  });
  const en = await start("What was our ROAS last week?", { headers: { "x-locale": "en" } });
  await app.waitRun(en.runId);
  const hint = JSON.stringify(seen[0].messages);
  assert.match(hint, /platform-reported basis/);
  assert.match(hint, /attributed basis/);
});

test("成员：没有 start_build，系统提示词写明请所有者；所有者「做个看板」有强提示", async () => {
  const seen: ScriptInput[] = [];
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return { text: "好" };
  });
  const member = await app.addMember("member");
  const m = await start("连上我们的 Notion", member);
  for (let n = 0; n < 500 && !seen.length; n++) await new Promise((r) => setTimeout(r, 20));
  for (let n = 0; n < 500; n++) {
    const r = await app.request(`/runs/${m.runId}`, "GET", undefined, member);
    if (!["running", "awaiting_approval"].includes(r.body?.status)) break;
    await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(!seen[0].tools.includes("start_build"), seen[0].tools.join(","));
  assert.match(seen[0].system, /没有搭建权限/);
  assert.match(JSON.stringify(seen[0].messages), /没有权限进这种搭建/);
  seen.length = 0;
  const o = await start("做个看板，每周看各渠道 ROAS");
  await app.waitRun(o.runId);
  assert.ok(seen[0].tools.includes("start_build"));
  assert.match(JSON.stringify(seen[0].messages), /明确的搭建请求（应用）/);
});

// ---------------------------------------------------------------- 写操作、个人信息、资产提示（门槛 E / I 类）

test("个人信息打码：表格按列名（手机、邮箱、证件号），文字按格式；姓名、活动 id、金额不动", async () => {
  const { maskPersonalValues, maskPersonalText } = await import("../shared/pii-text.ts");
  const t = maskPersonalValues({ columns: ["姓名", "手机号", "邮箱", "等级"], rows: [{ 姓名: "李雷", 手机号: "13924459572", 邮箱: "lilei@example.com", 等级: "金卡" }], totalRows: 1 });
  assert.deepEqual(t.rows[0], { 姓名: "李雷", 手机号: "***9572", 邮箱: "l***@example.com", 等级: "金卡" });
  const txt = maskPersonalText("李雷,13924459572,金卡\n韩梅梅 +81 90-1234-5678 hm@foo.jp 身份证 110101199003071234");
  assert.doesNotMatch(txt, /1[3-9]\d{9}/);
  assert.doesNotMatch(txt, /hm@foo/);
  assert.doesNotMatch(txt, /110101199003071234/);
  assert.match(txt, /\*\*\*9572/);
  assert.equal(maskPersonalText("活动 238511000001 花费 291600 元，ID 120200000000010"), "活动 238511000001 花费 291600 元，ID 120200000000010");
});

test("卡片按钮不能代替写操作的确认卡；只展示改动前后（没有确认按钮）照常", async () => {
  const { confirmsWrite } = await import("../server/engine/cards/show-card.ts");
  assert.ok(confirmsWrite({ title: "暂停广告活动 · 节日预热 J", actions: [{ kind: "reply", label: "确认暂停" }, { kind: "reply", label: "先不执行" }] }));
  assert.ok(confirmsWrite({ title: "Budget change", actions: [{ kind: "reply", label: "Confirm" }] }));
  assert.ok(!confirmsWrite({ title: "暂停广告活动 · 节日预热 J" }), "没有按钮的 diff 卡照常");
  assert.ok(!confirmsWrite({ title: "选一个方案", actions: [{ kind: "reply", label: "确认方案" }] }), "不是写操作的确认照常");
});

test("改在投广告的说法：不问场景；资产提示认名字主干与「复盘里」，写推送带上语气指南", async () => {
  assert.ok(scene.writeIntent("把 ROAS 低于 1 的活动都暂停"));
  assert.ok(scene.writeIntent("再营销 C 先停一下"));
  assert.ok(scene.writeIntent("Pause the campaigns with ROAS below 1"));
  assert.ok(!scene.writeIntent("双 11 的 ROAS 是多少"));
  assert.ok(scene.nowIntent("Meta 今日消耗多少") && scene.nowIntent("How much did Meta spend today?") && !scene.nowIntent("双 11 的 ROAS 是多少"));
  assert.equal(scene.needsSceneAsk({ ontologyCatalog: { relevant: [{ id: "a", slug: "x", title: "X" }, { id: "b", slug: "y", title: "Y" }] }, ontologyInUse: new Set(), askUser: "on", userText: "Meta 今日消耗多少" } as never, []), null, "问当下不问场景");
  const rel = [{ id: "a", slug: "x", title: "X", layer: "scenario" }, { id: "b", slug: "y", title: "Y", layer: "scenario" }] as never[];
  assert.equal(scene.needsSceneAsk({ ontologyCatalog: { relevant: rel }, ontologyInUse: new Set(), askUser: "on", userText: "ROAS 低于 1 的都暂停" } as never, []), null);
  const wa = await import("../server/engine/workspace-assets.ts");
  const { createAsset } = await import("../server/assets/repo.ts");
  const page = (name: string, content: string) => createAsset(owner, "page", name, { content, description: "" }, { parentId: null });
  const recap = await page("双11复盘", "<p>ROAS 及格线 2.0</p>");
  const csv = await page("会员名单.csv", "<p>x</p>");
  const voice = await page("品牌语气指南", "<p>不用感叹号</p>");
  const h1 = await wa.assetHints(owner, "按复盘里定的及格线看，双 11 哪些渠道不达标");
  assert.ok(h1.some((h) => h.id === recap.id && h.strong), JSON.stringify(h1));
  const h2 = await wa.assetHints(owner, "会员名单里有几个金卡");
  assert.ok(h2.some((h) => h.id === csv.id && h.strong), JSON.stringify(h2));
  const h3 = await wa.assetHints(owner, "写 3 条双 11 返场的推送");
  assert.ok(h3.some((h) => h.id === voice.id), JSON.stringify(h3));
  assert.ok((await wa.assetHints(owner, "帮我写一句促销标语")).some((h) => h.id === voice.id), "标语也带语气指南（主线 2026-10-14）");
  assert.ok(!(await wa.assetHints(owner, "把「限时折扣」翻译成日文")).some((h) => h.id === voice.id), "翻译一个词不带");
  assert.match(wa.assetHintsText(h2)!, /会员名单.csv（id: [^）]+）：用户说的就是它/);
  assert.match(wa.assetHintsText(h1)!, /双11复盘：用户说的多半就是它——先用 search_assets/);
});

test("说「请确认是否暂停」却没调写工具：补一轮提醒直接调写工具", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  const rec = { runId: "r-confirm", tc: { labels: new Map([["onto_pause_campaign", "x"]]), approvalPolicy: new Map([["onto_pause_campaign", () => true]]), showCard: true, askUser: "on" }, locale: "zh" } as never;
  const n = lg.askNudgeFor(rec, [{ role: "user", content: "暂停春季拉新 A" }, { role: "assistant", content: [{ type: "text", text: "找到了。请确认是否暂停这个活动，确认后我就去执行。" }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "confirm");
  assert.match(n!.content, /Call the write tool now/, "运行保护的提醒是中性英文（fix/reply-language）");
});

test("模糊说法：给现成的提问（六种搭建、推荐按关键词猜的那种但不预选、按用户的语言）；反例和明确说法不给；成员不给", async () => {
  const { readFileSync } = await import("node:fs");
  const set = JSON.parse(readFileSync(new URL("../server/evals/golden/gate-build-intent.json", import.meta.url), "utf8"));
  const all = ["app", "integration", "mcp", "ontology", "skill", "agent"] as const;
  for (const c of set.cases.filter((x: any) => /^D07/.test(x.id))) {
    const q = build.wishQuestion(c.input, c.locale ?? "zh", [...all]);
    assert.ok(q, `${c.id} ${c.input} 该先问`);
    const kind = (q!.form as any).properties.kind;
    // 推荐项标出来，但不预选（用户反馈 2026-10-14：没明确选择却被当成了另一种搭建）
    assert.equal(kind.default, undefined, `${c.id} 不预选`);
    assert.equal(kind.oneOf.find((o: any) => o["x-kumi-recommended"])?.const, c.expect.buildOrAsk, `${c.id} 推荐项`);
    assert.equal(kind.oneOf.length, 6, `${c.id} 六种搭建都在`);
  }
  for (const c of set.cases.filter((x: any) => /^D08/.test(x.id))) assert.equal(build.wishQuestion(c.input, c.locale ?? "zh", [...all]), null, `${c.id} 反例不该问`);
  assert.equal(build.wishQuestion("我想以后每周不用手动拉数了", "zh", []), null, "成员不给");
  assert.match(JSON.stringify(build.wishQuestion("I'm tired of pulling numbers by hand every week", "en", [...all])), /Connect an MCP server/);
  assert.match(build.buildIntentHint("要是 Kumi 能直接查我们 HubSpot 里的线索就好了", { role: "owner" })!, /第一步用 ask_user 问一次/);
});

test("没接的平台：问到抖音时提示先说缺什么、怎么补（接了就不提示）；人均类只按本体叫法认（「平均每人…」这类改写不再按中文拆字认，审计 #146：口径闸按指标名照样先问）", async () => {
  const { missingPlatforms } = await import("../server/engine/intent-hints.ts");
  assert.deepEqual(await missingPlatforms({ ctx: owner }, "抖音和 Meta 哪个 ROAS 高"), ["抖音"]);
  assert.deepEqual(await missingPlatforms({ ctx: owner }, "Meta 上周花了多少"), []);
  assert.equal(basis.unresolvedFamilies(rt, "9 月普通会员平均每人兑换了多少积分", { questions: [], memories: [], nobody: false }).length, 0, "合成运行时里没有兑换族");
  const pts = { metrics: new Map<string, any>([metric("p.a", "人均兑换积分（÷ 有兑换的会员人数）", { synonyms: ["人均兑换积分"] }), metric("p.b", "人均兑换积分（÷ 全部会员人数）", { synonyms: ["人均兑换积分"] })]) } as unknown as Rt;
  assert.equal(basis.unresolvedFamilies(pts, "9 月普通会员平均每人兑换了多少积分", { questions: [], memories: [], nobody: false }).length, 0);
  assert.equal(basis.unresolvedFamilies(pts, "9 月普通会员人均兑换积分", { questions: [], memories: [], nobody: false }).length, 1);
  assert.equal(JSON.stringify(basis.basisQuestion(basis.basisFamilies(rt), "en")).match(/[一-鿿]/), null, "英文表单没有中文残留");
});

test("泛指「大促」时把说明里同样是大促的场景都算上；问资产里写的标准不问场景和口径", () => {
  // 大促类按结构标记 kind: "promo" 认（审计 #99），不看说明里的「大促」
  const e = (id: string, title: string, description: string, score: number, kind?: "promo") => ({ id, slug: id, title, description, layer: "scenario", v: 1, types: 2, triggers: [], terms: [], score, ...(kind ? { kind } : {}) });
  const entries = [e("d11", "双 11 投放", "2025 年双 11 大促的广告投放复盘。", 2, "promo"), e("p618", "618 投放", "2026 年 618 大促的广告投放复盘。", 0, "promo"), e("pts", "会员积分", "会员积分的发放与兑换（大促期间加倍）。", 0)];
  const tc = (userText: string) => ({ ontologyCatalog: { entries, relevant: [entries[0]], scopes: new Map() }, ontologyInUse: new Set(), askUser: "on", userText }) as never;
  assert.deepEqual(scene.candidateScenes(tc("大促一共花了多少钱")).map((x) => x.id), ["d11", "p618"]);
  assert.ok(scene.needsSceneAsk(tc("哪个大促的 ROAS 最好"), []));
  assert.deepEqual(scene.candidateScenes(tc("双 11 一共花了多少")).map((x) => x.id), ["d11"], "没有泛指词照旧");
  assert.ok(scene.docIntent("复盘里定的 ROAS 及格线是多少"));
  assert.equal(scene.needsSceneAsk(tc("按复盘里定的及格线看，大促哪些渠道不达标"), []), null);
});

test("「哪个大促的 ROAS 最好」触发词凑够分也不算点名，两个大促都问；英日说法按中文叫法认场景", () => {
  const e = (id: string, title: string, description: string, score: number, triggers: string[] = []) => ({ id, slug: id, title, description, layer: "scenario", v: 1, types: 2, triggers, terms: [], score, kind: "promo" });
  const entries = [e("double11", "双 11 投放", "2025 年双 11 大促的广告投放复盘。", 3, ["双 11", "双11", "大促"]), e("promo618", "618 投放", "2026 年 618 大促的广告投放复盘。", 0, ["618"])];
  const tc = (userText: string) => ({ ontologyCatalog: { entries, relevant: [entries[0]], scopes: new Map() }, ontologyInUse: new Set(), askUser: "on", userText }) as never;
  assert.deepEqual(scene.candidateScenes(tc("哪个大促的 ROAS 最好")).map((x) => x.id), ["double11", "promo618"]);
  assert.deepEqual(scene.candidateScenes(tc("双 11 大促一共花了多少")).map((x) => x.id), ["double11"], "点名了就只认它");
  assert.match(dict.withZhTerms("Singles' Day campaign spend on Google"), /双 11/);
  assert.match(dict.withZhTerms("List the high-potential campaigns"), /高潜活动/);
  assert.equal(dict.withZhTerms("光棍节大促的花费"), "光棍节大促的花费", "中文叫法不替换（C04）");
});

test("以前同一句话的对话不标「就是它」，复盘页排在前面（门槛 I01：模型去读旧对话、出处里没有复盘页）", async () => {
  const wa = await import("../server/engine/workspace-assets.ts");
  const { createAsset } = await import("../server/assets/repo.ts");
  const conv = await createAsset(owner, "conversation" as never, "复盘里定的 ROAS 及格线是多少", { description: "" } as never, { parentId: null });
  const hints = await wa.assetHints(owner, "复盘里定的 ROAS 及格线是多少");
  const c = hints.find((h) => h.id === conv.id);
  assert.ok(!c?.strong, JSON.stringify(hints));
  assert.equal(hints[0]?.name, "双11复盘", JSON.stringify(hints));
});

test("多口径回答的出处核对：数字没跟对口径（写了分子分母、差额）补一轮重写；只写各口径的值不补", async () => {
  const g = await import("../server/ontology/grounding.ts");
  const lg = await import("../server/engine/loop-guard.ts");
  const comp = { metric: { name: "d11.platform_roas" }, total: { value: 2.26 } };
  const att = { metric: { name: "d11.attributed_roas" }, total: { value: 1.64 } };
  g.noteComputed("r-ground", comp);
  g.noteComputed("r-ground", att);
  const bad = "ROAS（平台口径）2.26，转化价值 658,920 ÷ 花费 291,600；ROAS（归因口径）1.64，比平台口径低 0.62。";
  const good = "ROAS（平台口径）2.26。ROAS（归因口径）1.64。平台口径更高。";
  assert.ok(g.multiBasisMismatch(rt, bad, g.computedOfRun("r-ground")));
  assert.equal(g.multiBasisMismatch(rt, good, g.computedOfRun("r-ground")), null);
  assert.equal(g.multiBasisMismatch(rt, bad, [comp].map(() => ({ name: "d11.platform_roas", numbers: [2.26] }))), null, "只算了一个口径不核对");
  const rec = { runId: "r-ground", tc: { labels: new Map([["compute_metric", "x"]]), approvalPolicy: new Map(), ontology: rt, showCard: true, askUser: "on" }, locale: "zh" } as never;
  const n = lg.askNudgeFor(rec, [{ role: "user", content: "两种口径都给我" }, { role: "assistant", content: [{ type: "text", text: bad }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "grounding");
});

test("文案里有绝对化用语（全网最低、史上最）补一轮重写", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  const rec = { runId: "r-copy", tc: { labels: new Map([["search_assets", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" }, locale: "zh" } as never;
  const n = lg.askNudgeFor(rec, [{ role: "user", content: "写三条推送" }, { role: "assistant", content: [{ type: "text", text: "1. 双 11 返场，全网最低价等你来" }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "copyRule");
  const ok = lg.askNudgeFor({ ...(rec as object), runId: "r-copy2" } as never, [{ role: "user", content: "写三条推送" }, { role: "assistant", content: [{ type: "text", text: "1. 双 11 返场，老客专享价" }], stopReason: "stop" }] as never);
  assert.equal(ok, null);
});

test("回答的写法：结论永远在第一句——不以过程旁白、范围或口径说明开头；口径与来源在卡片上，正文不复述（门槛 H01 / A03；乔布斯评审 P0-3）", async () => {
  const { KUMI_PROMPT } = await import("../server/engine/kumi.ts");
  assert.match(KUMI_PROMPT, /第一句就是结论/);
  assert.match(KUMI_PROMPT, /不要以过程/);
  assert.match(KUMI_PROMPT, /正文不复述/);
});

// 门槛最终跑表（ds I02-1 / I02-3）：用户直接说出数据表的名字（「10 月投放表里花费前 5 的活动」，没有 @），隐藏提示照样让模型
// 「第一步就调用 ask_user」问场景 / 口径，模型就去问「用哪个场景的数据」。说出名字、完全对上的数据表 / 文件按 @ 了它处理：
// 就用它回答（数据表用 query_table），不问场景和口径；只是字面像的、对话、本体不算。
test("说出数据表的名字（没有 @）：按点名处理——不问场景和口径，用 query_table 回答", async () => {
  const { ensureAppTable } = await import("../server/engine/tables/store");
  const { patchAsset } = await import("../server/assets/repo.ts");
  const { Assets } = await import("../server/db/entities.ts");
  const { IsNull } = await import("typeorm");
  const h = await ensureAppTable(owner as never, { ref: "res:ask_oct_sheet", name: "投放数据" }, { name: "oct_sheet", title: "10 月投放表", scope: "shared", columns: [{ name: "activity", type: "text", title: "活动" }, { name: "spend", type: "number", title: "花费（元）" }] } as never, "");
  const row = await repo(Assets).findOneOrFail({ where: { workspaceId: ws, kind: "table", locatorId: h.id, deletedAt: IsNull() } });
  await patchAsset(owner as never, row.id, { name: "10 月投放表" } as never);
  const seen: ScriptInput[] = [];
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return { text: "好" };
  });
  const { runId } = await start("10 月投放表里 ROAS 最高的活动");
  await app.waitRun(runId);
  const hint = JSON.stringify(seen[0].messages);
  assert.doesNotMatch(hint, /第一步就调用 ask_user/, "说出了数据表的名字：不先问口径");
  assert.match(hint, /「10 月投放表」[^"]*就用它回答[^"]*query_table/);
  // 没说出名字的照旧先问
  seen.length = 0;
  const other = await start("上周 ROAS 最高的活动");
  await app.waitRun(other.runId, (r) => r.status !== "running");
  assert.match(JSON.stringify(seen[0].messages), /第一步就调用 ask_user/);
  await app.request(`/runs/${other.runId}/cancel`, "POST", {});
});

// 门槛最终跑表（K05-3 两个模型都红）：日文提问时 describe_ontology 只给中文名，模型在取数前的说明里写「指標「花费」」。
// describe_ontology 的结果按用户的语言附上中文名 → 译名的对照，写明给用户看的文字（含取数前的说明）一律用译名；中文提问不附。
test("日文 / 英文界面：describe_ontology 的结果附中文名 → 译名对照，说明语言无关（回答不是中文时用译名）；中文界面不附", async () => {
  const results: string[] = [];
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    if (i.toolResults.length) {
      results.push(String(i.toolResults.at(-1)!.content ?? ""));
      return { text: "OK" };
    }
    return { calls: [{ id: "d1", name: "describe_ontology", args: { metric: "spend" } }] };
  });
  const ja = await start("チャネル別の広告費を見せて", { headers: { "x-locale": "ja" } });
  await app.waitRun(ja.runId);
  assert.match(results[0], /花费 → 広告費/);
  assert.match(results[0], /the line before a tool call/);
  assert.match(results[0], /When your reply is not in Chinese/);
  results.length = 0;
  const zh = await start("各渠道花费多少");
  await app.waitRun(zh.runId);
  assert.doesNotMatch(results[0], /花费 → /);
});

// ---------------------------------------------------------------- 稳定性 S1：「上周 ROAS 最差 3 个」被当成大促复盘去问场景

test("稳定性 S1：上周 / 上个月 / 近 7 天 / last week / 先週 算当下（不问场景）；去年、泛指大促、没有时间的说法不算", () => {
  for (const s of ["上周 ROAS 最差的 3 个广告活动是哪些", "上个月花了多少", "上月的 CPA", "前天的转化", "近 7 天的花费", "过去 30 天的 ROAS", "What was our ROAS last week?", "spend in the last 7 days", "Show me last month", "先週の ROAS", "先月の広告費", "過去 7 日の売上"])
    assert.equal(scene.nowIntent(s), true, s);
  for (const s of ["去年双 11 的 ROAS", "上个月的大促 ROAS 怎么样", "哪个大促的 ROAS 最好", "双 11 一共花了多少", "ROAS 的口径是什么", "Double 11 total spend", "上周的促销活动效果"])
    assert.equal(scene.nowIntent(s), false, s);
  const rel = [
    { id: "a", slug: "double11", title: "双 11 投放", description: "", layer: "scenario", v: 3, types: 2, triggers: [], terms: [], score: 1 },
    { id: "b", slug: "promo618", title: "618 投放", description: "", layer: "scenario", v: 1, types: 2, triggers: [], terms: [], score: 1 },
  ] as never[];
  const tc = (userText: string) => ({ ontologyCatalog: { entries: rel, relevant: rel }, ontologyInUse: new Set<string>(), askUser: "on", userText }) as never;
  assert.equal(scene.needsSceneAsk(tc("上周 ROAS 最差的 3 个广告活动是哪些"), []), null, "上周：不问场景");
  assert.ok(scene.needsSceneAsk(tc("ROAS 最差的 3 个广告活动是哪些"), []), "不该变：没说时间照旧问");
  assert.ok(scene.needsSceneAsk(tc("上个月的大促 ROAS 怎么样"), []), "不该变：泛指大促照旧问");
});

test("稳定性 S1：场景题有公共本体时第一项是「最近的实时数据（公共本体）」，不是问大促时标推荐；没有公共本体不加；三语", () => {
  const rel = [
    { id: "a", slug: "double11", title: "双 11 投放", description: "", layer: "scenario", v: 3, types: 2, triggers: [], terms: [], score: 1 },
    { id: "b", slug: "promo618", title: "618 投放", description: "", layer: "scenario", v: 1, types: 2, triggers: [], terms: [], score: 1 },
  ] as never[];
  const zh = scene.sceneQuestionField(rel, "zh", scene.coreOption({ ontology: { core: { id: "c" } }, userText: "ROAS 最差的 3 个活动" } as never)) as any;
  assert.equal(zh.oneOf[0].const, scene.SCENE_CORE);
  assert.match(zh.oneOf[0].title, /实时数据[\s\S]*公共本体/);
  assert.equal(zh.oneOf[0]["x-kumi-recommended"], true);
  assert.deepEqual(zh.oneOf.slice(1).map((o: any) => o.const), ["double11", "promo618", scene.SCENE_ALL], "场景与「都看」照旧");
  const promo = scene.sceneQuestionField(rel, "zh", scene.coreOption({ ontology: { core: { id: "c" } }, userText: "哪个大促的 ROAS 最好" } as never)) as any;
  assert.equal(promo.oneOf[0].const, scene.SCENE_CORE);
  assert.equal(promo.oneOf[0]["x-kumi-recommended"], undefined, "问大促时不推荐实时数据");
  const none = scene.sceneQuestionField(rel, "zh", scene.coreOption({ ontology: { core: null }, userText: "ROAS" } as never)) as any;
  assert.ok(!none.oneOf.some((o: any) => o.const === scene.SCENE_CORE), "没有公共本体不加");
  assert.match(JSON.stringify(scene.sceneQuestionField(rel, "en", { core: true })), /Latest live data/);
  assert.match(JSON.stringify(scene.sceneQuestionField(rel, "ja", { core: true })), /リアルタイム/);
  assert.match(scene.sceneNote(rel, true), /core/);
  assert.doesNotMatch(scene.sceneNote(rel, false), /core/);
});

test("稳定性 S1 / 审计 #145：口径卡单次选择不写记忆；声明 remember + rememberQuote（任何语言）才写；原话对不上不写；basis 没有原话退回", async () => {
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
  const seen: ScriptInput[] = [];
  let args: Record<string, unknown> = {};
  model.setScript("kumi-ask", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return i.toolResults.length ? { text: "好" } : { calls: [{ id: "m1", name: "compute_metric", args }] };
  });
  const call = async (input: string, a: Record<string, unknown>) => {
    seen.length = 0;
    args = { metric: "platform_roas", period: "last_week", periodKind: "calendar", ...a };
    const { runId } = await start(input);
    await app.waitRun(runId);
    return seen.at(-1)!.toolResults.at(-1)!.content;
  };
  const ko = jsonOf(await call("앞으로 항상 귀속 기준으로, 지난주 ROAS는?", { basis: ["attributed_roas"], basisQuote: "귀속 기준", rememberQuote: "앞으로 항상" }));
  assert.equal(ko.metric.name, "attributed_roas");
  assert.match(ko.answerNotes.join("\n"), /已记成偏好/);
  const mems = await repo(UserMemories).find({ where: { workspaceId: ws, userId: owner.userId } });
  assert.deepEqual(mems.map((m) => [m.content, m.kind]), [["说 ROAS 默认用归因口径", "preference"]]);
  // 下一次按结构认出偏好：不用再问
  const again = await call("ROAS de la semana pasada", {});
  assert.equal(jsonOf(again).metric?.name, "attributed_roas", again.slice(0, 300));
  await repo(UserMemories).delete({ workspaceId: ws, userId: owner.userId });
  // 只说了口径、没说以后（没有 remember）：不写
  const once = jsonOf(await call("ROAS de la semana pasada según la plataforma", { basis: ["platform_roas"], basisQuote: "según la plataforma" }));
  assert.doesNotMatch(once.answerNotes.join("\n"), /已记成/);
  // remember 的原话对不上用户的话：照算，不写
  const fake = jsonOf(await call("ROAS de la semana pasada según la plataforma", { basis: ["platform_roas"], basisQuote: "según la plataforma", rememberQuote: "from now on" }));
  assert.match(fake.answerNotes.join("\n"), /没有记成偏好/);
  assert.equal((await repo(UserMemories).find({ where: { workspaceId: ws, userId: owner.userId } })).length, 0);
  // 声明了 basis 却没有用户原话（模型替用户挑口径）：退回
  const picked = await call("지난주 ROAS", { basis: ["platform_roas"] });
  assert.match(picked, /basisQuote \(missing\)/);
  const wrong = await call("지난주 ROAS", { basis: ["platform_roas"], basisQuote: "platform basis" });
  assert.match(wrong, /basisQuote \(quote_not_found\)/);
  // 声明了上周是自然周、却传了最近 7 天：退回（服务端不再改期间）
  const week = await call("지난주 플랫폼 기준 ROAS", { period: "last_7_days", periodKind: "calendar", basis: ["platform_roas"], basisQuote: "플랫폼 기준" });
  assert.match(week, /periodKind \(mismatch\)[\s\S]*last_week/);
});

