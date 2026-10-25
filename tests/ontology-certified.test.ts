/**
 * 认证口径（T 可信与可控，设计 docs/superpowers/specs/2026-10-25-t-design.md §1）：
 * - 发布（publish / rollback）时口径新增或变了的指标记「谁、何时认证」，没变的沿用；默认本体、自动应用不记；
 * - 草稿里写的 certified 不信（发布时重算），不进定义差异；
 * - certificationOf：指标自己的认证 → 公共本体已确认的默认口径（谁确认的）→ 还是默认口径时没有；
 * - certificationView：认证人换成显示名，离开的成员、系统身份不露 id；
 * - compute_metric 的 details（只给界面）带上认证，卡片出处带过去。三库都跑。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { coreDef, mut } from "./helpers/ontology-defs.ts";
import type { MetricDef, OntologyAssetData, OntologyDef } from "../shared/ontology/types.ts";
import { certifyMetrics } from "../shared/ontology/version.ts";
import { diffDefs } from "../shared/ontology/diff.ts";

await setupTestDb("ontology-certified");
after(teardownTestDb);
const { addResource } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { certificationOf, certificationView } = await import("../server/ontology/certification.ts");
const { metricSourceOf } = await import("../server/engine/cards/sources.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");

const metricOf = (d: OntologyDef | null, name: string) => d?.metrics.find((m) => "name" in m && m.name === name) as MetricDef;

// ---------------------------------------------------------------- 发布、运行时、出处

const ws = "ws_onto_cert";
const { ctx: owner } = await seedWorkspace({ workspaceId: ws, userId: "u_cert_owner", name: "Cert" });
await addMember(ws, "u_cert_editor", "editor");
const { Users } = await import("../server/db/entities.ts");
await repo(Users).update({ id: "u_cert_owner" }, { name: "王小明" });
await addResource(owner, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });
const data = async (): Promise<OntologyAssetData> => (await getOntology(owner, "core")).data;
const rtOf = async () => loadRuntime(owner, { ids: [(await getOntology(owner, "core")).id] });

// ---------------------------------------------------------------- 纯函数

test("certifyMetrics：新指标由人发布时记认证；系统发布（默认本体 / 自动应用）不记", () => {
  const next = coreDef();
  const human = certifyMetrics(null, next, { by: "u1", at: 100, human: true });
  assert.deepEqual(metricOf(human, "platform_roas").certified, { by: "u1", at: 100 });
  const sys = certifyMetrics(null, next, { by: "system", at: 100, human: false });
  assert.equal(metricOf(sys, "platform_roas").certified, undefined);
});

test("certifyMetrics：口径没变沿用上一版的认证；口径变了换成这次发布的人；草稿里写的不信", () => {
  const v1 = certifyMetrics(null, coreDef(), { by: "u1", at: 100, human: true });
  // 草稿伪造认证：口径没变 → 沿用 v1 的
  const forged = mut(structuredClone(v1), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).certified = { by: "x", at: 1 }));
  const same = certifyMetrics(v1, forged, { by: "u2", at: 200, human: true });
  assert.deepEqual(metricOf(same, "platform_roas").certified, { by: "u1", at: 100 });
  // 口径变了（时区）→ u2
  const changed = mut(structuredClone(v1), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).timezone = "UTC"));
  const v2 = certifyMetrics(v1, changed, { by: "u2", at: 200, human: true });
  assert.deepEqual(metricOf(v2, "platform_roas").certified, { by: "u2", at: 200 });
  // 自动应用（不是人）改了口径：没有认证
  const auto = certifyMetrics(v1, changed, { by: "system", at: 300, human: false });
  assert.equal(metricOf(auto, "platform_roas").certified, undefined);
  // 上一版也没有认证（默认本体）、口径没变：仍然没有
  const def0 = certifyMetrics(null, coreDef(), { by: "system", at: 1, human: false });
  assert.equal(metricOf(certifyMetrics(def0, coreDef(), { by: "u3", at: 5, human: true }), "platform_roas").certified, undefined);
});

test("只差 certified 的两个定义没有变更（服务端维护的字段不进差异）", () => {
  const a = coreDef();
  const b = mut(structuredClone(a), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).certified = { by: "u1", at: 1 }));
  assert.deepEqual(diffDefs(a, b), []);
});

test("发布：指标记上发布人与时间；草稿里写的被覆盖；草稿与已发布一致", async () => {
  const def = mut(coreDef(), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).certified = { by: "someone_else", at: 1 }));
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: (await data()).draftHash });
  const before = Date.now();
  await publish(owner, "core");
  const d = await data();
  const c = metricOf(d.published, "platform_roas").certified!;
  assert.equal(c.by, "u_cert_owner");
  assert.ok(c.at >= before);
  assert.equal(d.draftHash, d.publishedHash);
});

test("certificationOf / certificationView：显示名；离开的成员；系统身份；默认口径还没确认时没有", async () => {
  const rt = await rtOf();
  const c = certificationOf(rt!, "platform_roas");
  assert.equal(c?.by, "u_cert_owner");
  const v = await certificationView(owner, c!);
  assert.equal(v.by, "王小明", JSON.stringify(v));
  assert.equal(v.id, "u_cert_owner");
  assert.equal(v.left, undefined);
  assert.deepEqual(await certificationView(owner, { by: "system", at: 5 }), { by: null, at: 5 });
  await repo(Memberships).delete({ workspaceId: ws, userId: "u_cert_editor" });
  const gone = await certificationView(owner, { by: "u_cert_editor", at: 6 });
  assert.equal(gone.left, true);
  assert.equal(gone.by, null, "离开的成员不露 id");

  // 默认口径（拼一个运行时）：指标自己没有认证、还是默认 → 没有；确认后 → 确认人；场景指标不按公共本体的确认算
  const fake = (state: "default" | "confirmed", scope = "core") =>
    ({ core: { id: "c" }, metrics: new Map([["m", { def: { name: "m" }, scope }]]), settings: { defaultBasis: { state, platforms: [], at: 1, v: 1, ...(state === "confirmed" ? { confirmedBy: "u9", confirmedAt: 777 } : {}) } } }) as never;
  assert.equal(certificationOf(fake("default"), "m"), null);
  assert.deepEqual(certificationOf(fake("confirmed"), "m"), { by: "u9", at: 777 });
  assert.equal(certificationOf(fake("confirmed", "d11"), "m"), null);
  assert.equal(certificationOf(fake("confirmed"), "nope"), null);
});

test("metricSourceOf：details 里的认证带到卡片出处", () => {
  const value = { metric: { name: "platform_roas" }, provenance: { title: "ROAS", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"] }, period: { from: "2026-10-01", to: "2026-10-07" } };
  const s = metricSourceOf(value, { kind: "metric_trust", v: 1, period: { arg: "last_7_days", applies: true, weekStart: "monday", tzSource: "ontology" }, certified: { by: "王小明", at: 9 } });
  assert.deepEqual(s?.certified, { by: "王小明", at: 9 });
  assert.equal(metricSourceOf(value, undefined)?.certified, undefined);
});

test("definitionHash 不含认证（发布时间不同、哈希不变；模型看到的结果不变）", async () => {
  const { definitionHash } = await import("../shared/ontology/version.ts");
  const a = coreDef();
  const b = certifyMetrics(null, coreDef(), { by: "u1", at: 123, human: true });
  assert.equal(definitionHash(a), definitionHash(b));
});

test("复核 I1：自动应用改了 / 新增的指标记成「没有认证」（by 空串），不退回成默认口径的确认人；默认本体照旧不记；用草稿算时没有认证", () => {
  const v1 = certifyMetrics(null, coreDef(), { by: "system", at: 1, human: false });
  assert.equal(metricOf(v1, "platform_roas").certified, undefined, "默认本体不记，等确认");
  const changed = mut(structuredClone(v1), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).timezone = "UTC"));
  const auto = certifyMetrics(v1, changed, { by: "system", at: 9, human: false, unattended: true });
  assert.deepEqual(metricOf(auto, "platform_roas").certified, { by: "", at: 9 });
  const fake = (def: Record<string, unknown>, draft = false) =>
    ({ draft, core: { id: "c" }, metrics: new Map([["m", { def: { name: "m", ...def }, scope: "core" }]]), settings: { defaultBasis: { state: "confirmed", platforms: [], at: 1, v: 1, confirmedBy: "u9", confirmedAt: 777 } } }) as never;
  assert.equal(certificationOf(fake({ certified: { by: "", at: 9 } }), "m"), null, "自动应用改过的不算认证、也不退回确认人");
  assert.deepEqual(certificationOf(fake({}), "m"), { by: "u9", at: 777 });
  assert.equal(certificationOf(fake({ certified: { by: "u1", at: 5 } }, true), "m"), null, "草稿运行不出认证");
});

test("复核 C1：GET 默认口径现状——还没确认：能认证、会一起认证几个；确认后：谁、何时（id 给界面判断「你」）；没有默认本体：none", async () => {
  const { basisStatus } = await import("../server/ontology/certification.ts");
  const { publishDefault } = await import("../server/ontology/publish.ts");
  const ws2 = "ws_onto_cert_b";
  const { ctx: o2 } = await seedWorkspace({ workspaceId: ws2, userId: "u_cert_b", name: "B" });
  assert.equal((await basisStatus(o2)).state, "none");
  await addResource(o2, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });
  await publishDefault(o2, coreDef(), { platforms: ["meta"], expectV: 0 });
  const s1 = await basisStatus(o2);
  assert.equal(s1.state, "default");
  assert.equal(s1.canConfirm, true);
  assert.ok(s1.defaults > 0);
  assert.equal(s1.me, "u_cert_b");
  const { confirmDefaultBasis } = await import("../server/ontology/default-core.ts");
  await confirmDefaultBasis(o2, "zh").catch(() => {});
  const s2 = await basisStatus(o2);
  assert.equal(s2.state, "confirmed");
  assert.equal(s2.confirmed?.id, "u_cert_b");
  assert.ok((s2.confirmed?.at ?? 0) > 0);
});

test("复评 I1：刚认证的默认口径可以撤回——回到默认口径；之后发布过新版本就不能撤（409）；不能发布的人不能撤（403）", async () => {
  const { basisStatus } = await import("../server/ontology/certification.ts");
  const { publishDefault } = await import("../server/ontology/publish.ts");
  const { confirmDefaultBasis, unconfirmDefaultBasis } = await import("../server/ontology/default-core.ts");
  const ws3 = "ws_onto_cert_c";
  const { ctx: o3 } = await seedWorkspace({ workspaceId: ws3, userId: "u_cert_c", name: "C" });
  const viewer3 = await addMember(ws3, "u_cert_c_view", "viewer");
  await addResource(o3, "integration", "Meta Ads", { slug: "meta-ads", status: "ready", actions: [{ name: "list_campaigns" }, { name: "get_insights" }] });
  await publishDefault(o3, coreDef(), { platforms: ["meta"], expectV: 0 });
  await confirmDefaultBasis(o3, "zh");
  assert.equal((await basisStatus(o3)).state, "confirmed");
  await assert.rejects(unconfirmDefaultBasis(viewer3, "zh"), (e: any) => e.status === 403);
  await unconfirmDefaultBasis(o3, "zh");
  const s = await basisStatus(o3);
  assert.equal(s.state, "default");
  assert.equal(s.confirmed, undefined);
  await confirmDefaultBasis(o3, "zh");
  await saveDraft(o3, "core", { definition: mut(coreDef(), (d) => ((d.metrics.find((m) => "name" in m && m.name === "platform_roas") as MetricDef).description = "改了说明")), expectedDraftHash: (await getOntology(o3, "core")).data.draftHash });
  await publish(o3, "core");
  await assert.rejects(unconfirmDefaultBasis(o3, "zh"), (e: any) => e.status === 409);
});
