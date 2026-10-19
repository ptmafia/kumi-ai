// fix/save-ontology-robust（WP11 稳定性对照 docs/product-review/stability-lang-wp11 里 ML-upbuild 的两个与语言无关的问题，基线也有）：
// 1. 确认卡预览在模型交的 changes 缺字段时崩溃（Cannot read properties of undefined (reading 'retired' / 'reuse' / 'name')、s2?.trim is not a function）；
// 2. 「这些条目还没有业务说明」的退回循环——ML-upbuild 的退回里六成是同一句：从表格长出的类型，服务端按 propose_type_from_data 补了别的字段，
//    唯独没补类型的说明；另有约一成变更把 value 拆成 value_title / valueTitle / "value.title"、包进 valueObj / valueItem，说明其实写了，服务端没认。
// 夹具 tests/fixtures/save-ontology-robust/real-shapes.json 是稳定性副本库里 deepseek 真实提交的 save_ontology 参数（原样，出处写在 source）。
// WP11 那几轮的副本库已删，ML-upbuild@de 的形状按退回原文重建：「已自动补上：…title（按 propose_type_from_data 给的补上）」说明 value 里没有这些字段，
// 与夹具 type_no_value（同样的 { op, kind, name, reason }、同样崩在 'retired'）一致。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { baseDef } from "./helpers/ontology-changes.ts";

await setupTestDb("ontology-save-robust");
after(teardownTestDb);
const { saveDraft, getOntology, ontologyData, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { planChangeSet, saveChangeSet } = await import("../server/ontology/change-set.ts");
const { prepareChangeSetArgs } = await import("../server/ontology/change-tools.ts");
const { writeBuildMeta } = await import("../server/ontology/builder-tools.ts");
const { ctx: owner } = await seedWorkspace({ workspaceId: "ws_save_robust", userId: "u_save_robust", name: "R" });
const core0 = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: baseDef(), expectedDraftHash: core0.data.draftHash });
await publish(owner, "core");

type Fixture = { source: string; error: string; args: { changes: Record<string, unknown>[]; summary?: string; target?: string } };
const REAL: Record<string, Fixture> = JSON.parse(readFileSync(new URL("./fixtures/save-ontology-robust/real-shapes.json", import.meta.url), "utf8"));
const changesOf = (k: string) => structuredClone(REAL[k].args.changes);
const prepared = (changes: unknown[]) => (prepareChangeSetArgs({ changes }) as { changes: Record<string, any>[] }).changes;
const valueKeys = (c: Record<string, unknown>) => Object.keys(c).filter((k) => k !== "value" && k.toLowerCase().startsWith("value"));

// ── 1. 预览永不抛错 ──

/** 真实形状再加几种坏写法：value 缺、null、数字、数组、说明是对象、属性里有 null、标题是数字 */
function variants(): { label: string; changes: unknown[] }[] {
  const out: { label: string; changes: unknown[] }[] = Object.keys(REAL).map((k) => ({ label: k, changes: changesOf(k) }));
  const t = { op: "add", kind: "type", name: "promo_code", value: { title: "优惠码", description: "发出去的优惠码", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "优惠码", type: "text", description: "码" }] } };
  const bad: [string, (c: any) => void][] = [
    ["value 缺", (c) => delete c.value],
    ["value null", (c) => (c.value = null)],
    ["value 数字", (c) => (c.value = 3)],
    ["value 数组", (c) => (c.value = [1, 2])],
    ["value 坏 JSON 字符串", (c) => (c.value = "{ title: 优惠码")],
    ["说明是对象", (c) => (c.value.description = { de: "Ein Gutschein" })],
    ["说明是数字", (c) => (c.value.description = 5)],
    ["属性里有 null", (c) => (c.value.properties = [null, ...c.value.properties])],
    ["属性是对象", (c) => (c.value.properties = { code: { title: "优惠码" } })],
    ["标题是数字", (c) => (c.value.title = 42)],
    ["主键是字符串", (c) => (c.value.primaryKey = "code")],
  ];
  for (const [label, f] of bad) {
    const c = structuredClone(t);
    f(c);
    out.push({ label: `类型 · ${label}`, changes: [c] });
  }
  for (const kind of ["metric", "measure", "link", "constraint", "segment", "guidance", "property", "extension", "owner", "source", "action"]) {
    out.push({ label: `${kind} 没有 value`, changes: [{ op: "add", kind, name: `x_${kind}`, type: "initiative" }] });
    out.push({ label: `${kind} value null`, changes: [{ op: "update", kind, name: "budget_total", type: "initiative", value: null }] });
    out.push({ label: `${kind} 说明是对象`, changes: [{ op: "add", kind, name: `y_${kind}`, type: "initiative", value: { title: "T", description: { x: 1 } } }] });
  }
  out.push({ label: "指标 update 只写了数字标题", changes: [{ op: "update", kind: "metric", name: "budget_total", value: { title: 7 } }] });
  out.push({ label: "changes 里有 null / 数字 / 字符串", changes: [null, 3, "x", { op: "add" }] });
  return out;
}

test("预览永不抛错：真实形状与各种缺字段 / 类型不对的写法，planChangeSet 都返回结果（能存或带改法的退回），不抛异常", async () => {
  for (const v of variants()) {
    let plan;
    try {
      plan = await planChangeSet(owner, prepareChangeSetArgs({ changes: v.changes }) as never);
    } catch (e) {
      assert.fail(`「${v.label}」抛了异常：${e instanceof Error ? e.stack : String(e)}`);
    }
    if (!plan.ok) assert.equal(typeof plan.refusal, "string", v.label);
  }
});

test("缺 value 的条目（夹具 metric_no_value：指标只交了 op / kind / name，以前崩在 'reuse'）：确定性退回，写清字段路径和正确写法（英文）", async () => {
  // 原样的那一批：两个度量带 value，两个指标（repeat_rate 只多了一个 value_extra: false）没有 value
  const plan = await planChangeSet(owner, prepareChangeSetArgs({ changes: changesOf("metric_no_value") }) as never);
  assert.equal(plan.ok, false);
  const text = (plan as { refusal: string }).refusal;
  assert.match(text, /changes\[2\]\.value \(metric "repeat_rate"\): got nothing/);
  assert.match(text, /changes\[3\]\.value \(metric "avg_order_value_member"\)/);
  assert.match(text, /"value": \{ "title": …/);
  assert.match(text, /fields: .*title.*description/);
});

test("说明写成对象、标题写成数字：退回写到字段（changes[0].value.description must be a string），不抛 trim is not a function", async () => {
  const plan = await planChangeSet(owner, { changes: [{ op: "add", kind: "type", name: "promo_code", value: { title: "优惠码", description: { de: "Ein Gutschein" }, kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: 12, type: "text", description: "码" }] } }] });
  assert.equal(plan.ok, false);
  const text = (plan as { refusal: string }).refusal;
  assert.match(text, /changes\[0\]\.value\.description/);
  assert.match(text, /string/);
});

// ── 2. 拆开 / 包起来的 value 拼回对象 ──

test("真实形状：value 拆成 value_x / valueX / \"value.x\"、包进 valueObj / valueItem 的，拼回 value；没有内容的占位键（valueString1…）去掉", () => {
  const u = prepared(changesOf("type_value_underscore"))[0];
  assert.equal(u.value.title, "Socio");
  assert.match(u.value.description, /^Un socio/);
  assert.deepEqual(valueKeys(u), []);

  const item = prepared(changesOf("link_value_item"));
  assert.equal(item[0].value.from, "xhs_seeding.xhs_collab");
  assert.equal(item[0].value.basis, "foreign_key");
  assert.deepEqual(valueKeys(item[0]), []);

  const camel = prepared(changesOf("metric_value_camel"));
  assert.deepEqual(camel[0].value.primaryKey, ["member_no"]);
  const metric = camel.find((c) => c.kind === "metric")!;
  assert.ok(metric.value.numerator && metric.value.denominator && metric.value.description, JSON.stringify(metric));
  assert.deepEqual(valueKeys(metric), []);

  const dotted = prepared(changesOf("measure_value_dotted"));
  assert.match(dotted[0].value.description, /^Un socio/);
  const measure = dotted.find((c) => c.kind === "measure")!;
  assert.ok(measure.value.agg && measure.value.on, JSON.stringify(measure));

  const obj = prepared(changesOf("type_value_obj")).find((c) => c.kind === "type")!;
  assert.equal(obj.value.title, "会员");

  const garbage = prepared(changesOf("type_value_string_garbage"))[0];
  assert.deepEqual(valueKeys(garbage), [], "valueString / value1…：null 的占位键去掉");
  assert.ok(!Object.keys(garbage.value ?? {}).some((k) => /^(string|\d)/i.test(k)), JSON.stringify(garbage.value));

  // value 写成 JSON 字符串
  const s = prepared([{ op: "add", kind: "measure", name: "m1", value: JSON.stringify({ on: "initiative", agg: "count", title: "活动数" }) }])[0];
  assert.equal(s.value.agg, "count");
});

test("拆开的 value 拼回之后，整批能存：夹具 type_value_underscore 的类型（说明写在 value_description 里）不再报缺说明", async () => {
  const c = changesOf("type_value_underscore")[0];
  const plan = await planChangeSet(owner, prepareChangeSetArgs({ changes: [{ ...c, name: "socio_list" }] }) as never);
  const text = plan.ok ? "" : plan.refusal;
  assert.doesNotMatch(text, /还没有业务说明|no business description/);
});

// ── 3. 从表格长出的类型：说明按 propose_type_from_data 的补上 ──

const PROPOSED = (name: string) => ({
  name,
  title: "Bestellung",
  description: "Bestellung：团队维护的数据，来自上传的「bestellungen.csv」（6 行）。每一条是一件发生过的事，按「Bestelldatum」算时间。",
  kind: "event",
  origin: "native",
  storage: "stored",
  primaryKey: ["order_number"],
  titleProperty: "order_number",
  timeProperty: "order_date",
  properties: [
    { name: "order_number", title: "Bestellnummer", type: "identifier", description: "Die Nummer der Bestellung; jede Bestellung kommt genau einmal vor." },
    { name: "order_date", title: "Bestelldatum", type: "date", description: "Der Tag, an dem die Bestellung aufgegeben wurde; danach werden Zeiträume geschnitten." },
    { name: "store_name", title: "Filiale", type: "text", description: "Die Filiale, in der die Bestellung angefallen ist (Berlin, Köln, Hamburg); danach wird der Umsatz verglichen." },
    { name: "revenue", title: "Umsatz", type: "currency", currency: "EUR", description: "Der Umsatz dieser Bestellung in Euro." },
  ],
});

const sc = await createScenario(owner, { name: "Filialbestellungen", slug: "filialbestellungen", uses: [] });
const FULL = "filialbestellungen.bestellung";
await writeBuildMeta(owner, sc.id, (d) => ({ build: { ...((d.build as object) ?? {}), scratch: { proposed: { [FULL]: PROPOSED(FULL) } } } }));

test("ML-upbuild@de 形状（夹具 type_no_value 同形：只交 { op, kind, name, reason }，以前崩在 'retired' 或退回「类型还没有业务说明」）：按提议补全，说明也补上，能存", async () => {
  const args = { target: sc.id, changes: [{ group: "structure", op: "add", kind: "type", name: FULL, reason: "Bestellungen aus der Datei" }] };
  const plan = await planChangeSet(owner, prepareChangeSetArgs(args) as never);
  assert.equal(plan.ok, true, (plan as { refusal?: string }).refusal);
  await saveChangeSet(owner, prepareChangeSetArgs(args) as never, { by: owner.userId, via: "assistant" });
  const t = ontologyData(await getOntology(owner, sc.id)).draft.types.find((x) => x.name === FULL)!;
  assert.equal(t.description, PROPOSED(FULL).description);
  assert.equal(t.properties.find((p) => p.name === "revenue")!.description, "Der Umsatz dieser Bestellung in Euro.");
});

test("模型改写了类型、丢了类型说明和属性说明：按提议里的说明补上（模型写了的不覆盖）", async () => {
  const p = PROPOSED(FULL);
  const value = { title: "Bestellung (Filiale)", properties: p.properties.map(({ description: _d, ...x }, k) => (k === 0 ? { ...x, description: "Meine Nummer" } : x)) };
  const plan = await planChangeSet(owner, { target: sc.id, changes: [{ op: "add", kind: "type", name: FULL, value }] });
  assert.equal(plan.ok, true, (plan as { refusal?: string }).refusal);
  const t = (plan as any).target.after.types.find((x: any) => x.name === FULL);
  assert.equal(t.title, "Bestellung (Filiale)");
  assert.equal(t.description, p.description);
  assert.equal(t.properties[0].description, "Meine Nummer");
  assert.equal(t.properties[3].description, "Der Umsatz dieser Bestellung in Euro.");
});

test("类型名写成短名（「bestellung」，提议是「filialen2.bestellung」，WP11 退回「类型「bestellung」：缺 title / primaryKey…」）：按提议的全名存", async () => {
  const sc2 = await createScenario(owner, { name: "Filialen 2", slug: "filialen2", uses: [] });
  const full = "filialen2.bestellung";
  await writeBuildMeta(owner, sc2.id, (d) => ({ build: { ...((d.build as object) ?? {}), scratch: { proposed: { [full]: PROPOSED(full) } } } }));
  const args = { target: sc2.id, changes: [{ op: "add", kind: "type", name: "bestellung", reason: "aus der Datei" }] };
  const plan = await planChangeSet(owner, prepareChangeSetArgs(args) as never);
  assert.equal(plan.ok, true, (plan as { refusal?: string }).refusal);
  const t = (plan as any).target.after.types.find((x: any) => x.name === full);
  assert.ok(t, JSON.stringify((plan as any).target.after.types.map((x: any) => x.name)));
  assert.equal(t.description, PROPOSED(full).description);
});

// ── 4. 缺说明：退回精确到条目与字段；同一原因第二次服务端按定义写上（待完善），确认卡上标出 ──

const metricNoDesc = () => ({ op: "add", kind: "metric", name: "budget_avg", value: { title: "平均预算", type: "simple", measure: "budget_sum", dimensions: [], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "currency", currency: "CNY" } });

test("缺说明的退回写到条目与字段：changes[i].value.description，附一句按定义写的建议和单改说明的写法", async () => {
  const plan = await planChangeSet(owner, { changes: [metricNoDesc()] }, { sessionId: "s_desc_1" });
  assert.equal(plan.ok, false);
  const text = (plan as { refusal: string }).refusal;
  assert.match(text, /changes\[0\]\.value\.description/);
  assert.match(text, /平均预算 = 营销活动的预算合计/, "建议的说明按指标定义写（公式句）");
  assert.match(text, /"kind":"description","name":"metric\/budget_avg","value":"平均预算 = 营销活动的预算合计"/);
  assert.doesNotMatch(text, /缺 description/, "同一处不在结构问题里重复");
});

test("同一批缺说明第二次提交：服务端按定义写上说明并标成待完善（确认卡 autoDescribed），能存；换一个会话仍先退回", async () => {
  const first = await planChangeSet(owner, { changes: [metricNoDesc()] }, { sessionId: "s_desc_2" });
  assert.equal(first.ok, false);
  const second = await planChangeSet(owner, { changes: [metricNoDesc()] }, { sessionId: "s_desc_2" });
  assert.equal(second.ok, true, (second as { refusal?: string }).refusal);
  const items = (second as any).data.groups.flatMap((g: any) => g.items);
  const it = items.find((i: any) => i.name === "budget_avg");
  assert.equal(it.autoDescribed, true);
  assert.ok(it.edit?.description, "确认卡上能改这句说明");
  assert.ok((second as any).filled.some((x: string) => /budget_avg/.test(x) && /auto/i.test(x)));
  const m = (second as any).target.after.metrics.find((x: any) => x.name === "budget_avg");
  assert.match(m.description, /平均预算 = 营销活动的预算合计/);
  // 保存（执行时同一会话再算一次，结果一样）
  await saveChangeSet(owner, { changes: [metricNoDesc()] }, { by: owner.userId, via: "assistant", sessionId: "s_desc_2" });
  const saved = ontologyData(await getOntology(owner, "core")).draft.metrics.find((x: any) => x.name === "budget_avg") as any;
  assert.match(saved.description, /平均预算 = 营销活动的预算合计/);
  const other = await planChangeSet(owner, { changes: [{ ...metricNoDesc(), name: "budget_avg2" }] }, { sessionId: "s_desc_3" });
  assert.equal(other.ok, false);
});
