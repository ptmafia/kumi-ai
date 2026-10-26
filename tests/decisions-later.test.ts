/**
 * 「等你处理」· 有空再看的两类（server/decisions/sources/uncertified-metric.ts、ontology-change.ts）：
 * 公共口径还没认证 → 能发布的人看得到、理由写几个指标在用通行算法；认证 → 已确认；撤回 → 回到默认口径；查看者 / 成员看不到；
 * 本体没有待处理时不出现。sqlite / pg 都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { coreDef } from "./helpers/ontology-defs.ts";
import { decisionText } from "../shared/decisions.ts";

await setupTestDb("decisions-later");
after(teardownTestDb);
const { addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { publishDefault } = await import("../server/ontology/publish.ts");
const { basisStatus } = await import("../server/ontology/certification.ts");
const S = await import("../server/decisions/service.ts");
const zh = (x: unknown) => decisionText("zh", x as never);

const ws = "ws_dec_later";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_dl_owner", name: "Later" });
const member = await addMember(ws, "u_dl_member", "member");
await addResource(owner, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });
await publishDefault(owner, coreDef(), { platforms: ["meta"], expectV: 0 });

test("公共口径还没认证：能发布的人看得到，理由带数；认证 → 已确认；撤回 → 回到默认；成员看不到", async () => {
  const d = await S.listDecisions(owner);
  const it = d.items.find((x) => x.kind === "uncertified_metric")!;
  assert.ok(it, JSON.stringify(d));
  assert.equal(it.urgency, "later");
  assert.match(zh(it.recommendation!.reason), /\d+ 个指标在用通行算法，还没人认过/);
  assert.ok(!(await S.listDecisions(member)).items.some((x) => x.kind === "uncertified_metric"));
  assert.ok(!d.items.some((x) => x.kind === "ontology_change"), "刚发布、没有待处理");
  const r = await S.decide(owner, it.id, "certify");
  assert.equal((await basisStatus(owner)).state, "confirmed");
  assert.ok(!(await S.listDecisions(owner)).items.some((x) => x.kind === "uncertified_metric"));
  await S.revertDecision(owner, r.id);
  assert.equal((await basisStatus(owner)).state, "default");
});

test("today_brief 带的「等你处理」：按会话语言写好；不急的只给件数；什么都没有时不带", async () => {
  const { decisionsBrief } = await import("../server/engine/today-answer.ts");
  const b = await decisionsBrief(owner, "en");
  assert.deepEqual(b, { blocking: [], later: 1 });
  assert.equal(await decisionsBrief(member, "en"), null);
});

test("有没有卡着的事（today_brief 让位的顺序按它）：只有不急的不算", async () => {
  const { hasBlockingDecisions } = await import("../server/decisions/service.ts");
  assert.equal(await hasBlockingDecisions(owner), false);
  assert.equal(await hasBlockingDecisions({ ...owner, apiKeyId: "k" }), false);
});
