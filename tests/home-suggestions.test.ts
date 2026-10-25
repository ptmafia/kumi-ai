/**
 * GET /home/suggestions（单一主助手计划 S1-3，设计 §4.1，效果图 01 / 02）：首页「试试」与输入框下的一行，用现有数据就地拼、不调模型。
 *   - 新用户（没有已发布本体）：新建本体 / 上传文件 / 接入数据 / 常见问题；
 *   - 有已发布本体：基准问题（本体 · X）→ 自己最近 7 天的会话（接着做）→ 自己建的自动规则；别人的会话 / 规则、太早的会话不出现；
 *   - scope 与运行时同一份 resolveKumiConfig（按调用者权限）：本体名、系统集成 / 技能 / 工具数。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("home-suggestions");
await import("../server/assets/hooks");
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoRules, Sessions } = await import("../server/db/entities.ts");
const { homeSuggestions } = await import("../server/home-suggestions.ts");
const { resolveKumiConfig } = await import("../server/engine/kumi.ts");
const { resource } = await import("../server/store.ts");
const { addMember } = await import("./helpers/apps.ts");
const bench = await import("../server/ontology/benchmark.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const member = await addMember(ws, "u_hs_member", "editor");
const kumiId: string = (await app.request("/bootstrap")).body.assistant.agentId;

test("新用户：没有已发布的本体——接入数据 / 上传文件 / 常见问题 / 新建本体（概念词放最后）；scope 与 Kumi 运行时的有效配置一致", async () => {
  const r = await app.request("/home/suggestions");
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.hasPublishedOntology, false);
  assert.deepEqual(r.body.suggestions, ["connect", "upload", "about", "ontology"].map((starter) => ({ kind: "starter", starter })));
  const cfg = await resolveKumiConfig(owner, await resource({ ...owner, trusted: true }, kumiId, "agent"));
  assert.deepEqual(r.body.scope, { ontologies: [], integrations: cfg.integrationIds.length, skills: cfg.skillIds.length, tools: cfg.toolIds.length + cfg.mcpIds.length });
});

test("有已发布本体：基准问题（本体 · X）→ 接着最近的会话 → 你建的自动规则；别人的、太早的、没改名的会话不出现", async () => {
  await addFakeIntegrations(owner, fake);
  const coreId = await publishDtcCore(owner);
  const q = (input: string) => ({ input, ontologyRefs: { types: [], metrics: ["spend"] } });
  await bench.saveBenchmarkQuestions(owner, coreId, [q("上周各渠道花了多少钱"), q("这个月 ROAS 怎么样"), q("哪个渠道回报最高")], "zh");
  const now = Date.now();
  const mk = async (who: Ctx, name: string, updatedAt = now) => {
    const s = await app.request("/sessions", "POST", { name });
    assert.equal(s.status, 201, s.text);
    await repo(Sessions).update({ id: s.body.id }, { createdBy: who.userId, updatedAt });
    return s.body.id as string;
  };
  await mk(owner, "新会话");
  await mk(owner, "很久以前的复盘", now - 8 * 24 * 3600_000);
  const mine = await mk(owner, "10 月投放复盘", now - 3600_000);
  await mk(member, "别人的会话");
  const rule = (id: string, createdBy: string, title: string, status = "active") =>
    repo(OntoRules).insert({ id, workspaceId: ws, ontologyId: coreId, createdBy, title, when: "{}", check: "daily@09:00", then: "[]", limits: "{}", status, snoozedUntil: null, expiresAt: null, pausedReason: null, failures: 0, followers: "[]", muted: "[]", snoozes: "{}", nextCheckAt: now + 3600_000, lastCheckAt: null, createdAt: now, updatedAt: now });
  await rule("r_hs_mine", owner.userId!, "单客成本高于 50");
  await rule("r_hs_paused", owner.userId!, "暂停的规则", "paused");
  await rule("r_hs_other", member.userId!, "别人的规则");

  const r = await homeSuggestions(owner);
  assert.equal(r.hasPublishedOntology, true);
  assert.deepEqual(r.suggestions.map((s) => s.kind), ["ontology", "ontology", "session", "rule"]);
  const [a, b, s, ru] = r.suggestions as any[];
  assert.deepEqual([a.text, b.text], ["上周各渠道花了多少钱", "这个月 ROAS 怎么样"]);
  assert.equal(a.ontologyId, coreId);
  assert.deepEqual(s, { kind: "session", sessionId: mine, name: "10 月投放复盘" });
  assert.deepEqual(ru, { kind: "rule", ruleId: "r_hs_mine", title: "单客成本高于 50", ontologyId: coreId });
  assert.deepEqual(r.scope.ontologies.map((o) => o.id), [coreId], "输入框下的一行写出本体名");
  assert.ok(r.scope.integrations >= 1, "接好的系统集成算进可用");

  // 成员：看得到公共本体的题，但没有自己的会话 / 规则里的别人的东西
  const m = await homeSuggestions(member);
  assert.ok(m.suggestions.every((x) => x.kind !== "rule" || (x as any).ruleId === "r_hs_other"));
  const ms = m.suggestions.find((x) => x.kind === "session") as any;
  assert.ok(!ms || ms.name === "别人的会话", "只出现自己的会话");
  assert.ok(m.suggestions.some((x) => x.kind === "ontology"));
});
