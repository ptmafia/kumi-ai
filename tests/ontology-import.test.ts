// 上传文件导入与个人信息同意（计划 §F.2，M2-10）：经 HTTP 接口走一遍。三库都跑。
// - 格式与脏数据：CSV（BOM、分号分隔）、TSV、XLSX（Excel 日期序号）、JSON；千分位、货币、百分号、日期写法、空行、主键重复；
// - 映射：建议、修改（跳过列、换属性）、映射问题拦截（缺主键、两列对一个属性）；
// - 验证规则拦截（结束日期早于开始日期的行算错误，其余照常导入）；按主键更新、没变的不动；自动主键的类型只新增；
// - 行数上限；续传；资产库里的表格；
// - 个人信息：所有者（不勾同意被拦、勾了写同意记录、读出打码、版本记录不留原值）；非所有者（等待同意 + 通知所有者 → 同意后按发起人导入 / 拒绝）；
//   撤回（值从对象里清掉）；类型含个人信息属性：没同意拒绝发布，所有者同意后能发布。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-import");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Audit, OntoConsents, OntoObjects, OntoObjectVersions, Notifications, OntoSyncRuns } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish, publishCheck } = await import("../server/ontology/publish.ts");
const { addResource } = await import("../server/store.ts");
const { storeAssetBytes } = await import("../server/engine/assets.ts");
const { IMPORT_MAX_ROWS } = await import("../shared/ontology/import.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

const initiative = {
  name: "marketing_initiative", title: "营销活动", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
  properties: [
    { name: "code", title: "编号", type: "identifier" },
    { name: "name", title: "名称", type: "text", required: true, index: true },
    { name: "channel", title: "渠道", type: "single_select", options: [{ value: "online", label: "线上" }, { value: "offline", label: "线下" }] },
    { name: "start_date", title: "开始日期", type: "date" },
    { name: "end_date", title: "结束日期", type: "date" },
    { name: "budget", title: "预算", type: "currency", currency: "CNY" },
    { name: "rate", title: "目标转化率", type: "percentage" },
  ],
};
const sale = {
  name: "offline_sale", title: "线下销售", kind: "entity", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "store",
  properties: [
    { name: "store", title: "门店", type: "text", required: true },
    { name: "amount", title: "金额", type: "currency", currency: "CNY" },
  ],
};
const influencer = {
  name: "influencer", title: "达人", kind: "entity", origin: "native", storage: "stored", primaryKey: ["handle"], titleProperty: "nickname",
  properties: [
    { name: "handle", title: "账号", type: "identifier" },
    { name: "nickname", title: "昵称", type: "text", required: true },
    { name: "followers", title: "粉丝数", type: "number" },
    { name: "email", title: "邮箱", type: "email", pii: "contact", index: true },
    { name: "real_name", title: "真实姓名", type: "text", pii: "personal" },
    { name: "note", title: "备注", type: "text" },
    { name: "wechat", title: "微信", type: "text", pii: "contact" },
    { name: "line_id", title: "LINE 账号", type: "text", pii: "contact" },
  ],
};
const baseDef = (): OntologyDef =>
  ({
    types: [initiative, sale],
    links: [],
    constraints: [{ name: "dates_ordered", on: "marketing_initiative", check: "end_date == null || end_date >= start_date", severity: "error", message: "结束日期不能早于开始日期" }],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
  }) as never;

async function saveAndPublish(def: OntologyDef) {
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  return publish(owner, "core");
}
await saveAndPublish(baseDef());
const coreId = (await getOntology(owner, "core")).id;

const upload = async (name: string, type: string, body: Uint8Array | string, as?: { cookie: string }) => {
  const r = await fetch(app.base + `/api/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: as?.cookie ?? app.cookie, "x-workspace-id": ws, "content-type": type, origin: app.base },
    body: typeof body === "string" ? body : Buffer.from(body),
  });
  const json = await r.json();
  assert.equal(r.status, 201, JSON.stringify(json));
  return { kind: "upload" as const, id: json.id as string };
};
const csv = (name: string, text: string, as?: { cookie: string }) => upload(name, "text/csv", text, as);
const preview = (body: unknown, as?: { cookie: string }) => app.request("/ontology/imports/preview", "POST", body, as);
const doImport = (body: Record<string, unknown>, as?: { cookie: string }) => app.request("/ontology/imports", "POST", { wait: true, ...body }, as);
const objects = async (type: string) => (await app.request(`/ontology/objects/${type}?limit=200`)).body.rows as any[];

function xlsx(rows: (string | number | null)[][]) {
  const col = (i: number) => String.fromCharCode(65 + i);
  const cells = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === null ? "" : typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join("")}</row>`)
    .join("");
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="活动" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`),
  });
}

test("CSV（带 BOM、脏数据）：建议的映射、预览转换后的值、逐行校验与验证规则拦截、计数；导入后数据在，审计一条", async () => {
  const file = await csv(
    "营销活动.csv",
    "﻿编号,活动名称,渠道,开始日期,结束日期,预算,目标转化率,负责人\n" +
      "d11,双 11,线上,2026/11/1,2026年11月11日,\"¥50,000\",3.5%,小王\n" +
      "618,年中大促,Offline,2026-06-01,2026-06-18,30000元,2%,小李\n" +
      ",,,,,,,\n" +
      "-, , N/A,,,—,,\n" +
      "bad,倒过来的活动,线上,2026-12-10,2026-12-01,100,1%,小张\n" +
      "nobudget,预算不对,线上,2026-01-01,2026-01-02,很多,1%,小张\n" +
      "d11,双 11 重复,线上,2026-11-01,2026-11-11,1,1%,小王\n",
  );
  const p = await preview({ file, type: "marketing_initiative" });
  assert.equal(p.status, 200, p.text);
  const pv = p.body;
  assert.equal(pv.file.rows, 6, "全空的行读文件时就去掉了；只有「- / N/A / —」的行算空行跳过");
  assert.equal(pv.mapping["编号"], "code");
  assert.equal(pv.mapping["活动名称"], "name", "列名包含属性标题");
  assert.equal(pv.mapping["渠道"], "channel");
  assert.equal(pv.mapping["负责人"], null, "对不上的列不导入");
  assert.deepEqual(pv.preview[0].value, { code: "d11", name: "双 11", channel: "online", start_date: "2026-11-01", end_date: "2026-11-11", budget: 50000, rate: 0.035 });
  assert.equal(pv.preview[1].value.channel, "offline", "选项按值不分大小写");
  assert.equal(pv.preview[2].action, "skip");
  assert.equal(pv.preview[3].action, "error");
  assert.match(pv.preview[3].errors[0].message, /结束日期不能早于开始日期/);
  assert.equal(pv.preview[4].action, "error");
  assert.match(pv.preview[4].errors[0].message, /要是数字/);
  assert.equal(pv.preview[5].action, "error");
  assert.match(pv.preview[5].errors[0].message, /主键重复/);
  assert.equal(pv.preview[5].errors[0].params.first, 2);
  assert.deepEqual(pv.counts, { create: 2, update: 0, unchanged: 0, skip: 1, error: 3 });
  assert.equal(pv.pii.needsConsent, false);

  const r = await doImport(pv.importArgs);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.run.status, "done");
  assert.deepEqual(r.body.run.counts, { create: 2, update: 0, unchanged: 0, skip: 1, error: 3 });
  assert.equal(r.body.run.errors.length, 3);
  assert.equal(r.body.run.errors[0].row, 5);
  const rows = await objects("marketing_initiative");
  assert.deepEqual(rows.map((x) => x.code).sort(), ["618", "d11"]);
  assert.equal((await app.request("/ontology/core")).body.counts.objects, 2, "本体页的对象数跟着变");
  const audits = await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.data_import" } });
  assert.equal(audits.length, 1);
  assert.equal(JSON.parse(audits[0].detail).create, 2);
  assert.equal((await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.object.insert" } })).length, 0, "不逐条审计");
  const v = await repo(OntoObjectVersions).findOne({ where: { workspaceId: ws, objectId: rows[0]._oid } });
  assert.equal(v!.origin, "import");
});

test("按主键更新：改了的更新、没变的不动；修改映射（跳过列、换属性）", async () => {
  const file = await csv("更新.csv", "编号;活动名称;预算\nd11;双 11;60000\n618;年中大促;30000\nnew1;新活动;1\n");
  const p = await preview({ file, type: "marketing_initiative" });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.counts, { create: 1, update: 1, unchanged: 1, skip: 0, error: 0 }, "分号分隔也认得");
  // 改映射：不导入预算
  const m = { ...p.body.mapping, 预算: null };
  const p2 = await preview({ file, type: "marketing_initiative", mapping: m });
  assert.deepEqual(p2.body.counts, { create: 1, update: 0, unchanged: 2, skip: 0, error: 0 });
  const r = await doImport({ file, type: "marketing_initiative", mapping: p.body.mapping });
  assert.deepEqual(r.body.run.counts, { create: 1, update: 1, unchanged: 1, skip: 0, error: 0 });
  const d11 = (await objects("marketing_initiative")).find((x) => x.code === "d11");
  assert.equal(d11.budget, 60000);
  assert.equal(d11.start_date, "2026-11-01", "没映射的属性保留原值");
  // 映射问题：缺主键、两列对一个属性 → 预览写明、导入拒绝
  const bad = await preview({ file, type: "marketing_initiative", mapping: { 活动名称: "name", 预算: "name" } });
  assert.deepEqual(bad.body.problems.filter((i: any) => i.blocking).map((i: any) => i.code).sort(), ["duplicate", "required"]);
  const rej = await doImport({ file, type: "marketing_initiative", mapping: { 活动名称: "name" } });
  assert.equal(rej.status, 400);
  assert.match(rej.body.error, /必填/);
});

test("TSV、XLSX（Excel 日期序号）、JSON；自动主键的类型只新增；不是表格、没有数据、没有这个类型都拒绝", async () => {
  const tsv = await upload("门店.tsv", "text/tab-separated-values", "门店\t金额\n静安店\t1,200\n徐汇店\t800\n");
  const r1 = await doImport({ file: tsv, type: "offline_sale" });
  assert.deepEqual(r1.body.run.counts, { create: 2, update: 0, unchanged: 0, skip: 0, error: 0 });
  const again = await doImport({ file: tsv, type: "offline_sale" });
  assert.equal(again.body.run.counts.create, 2, "自动主键：每次都是新增");
  assert.equal((await objects("offline_sale")).length, 4);

  const book = await upload("活动.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx([["编号", "名称", "开始日期", "结束日期"], ["x1", "春季上新", 46113, 46120]]));
  const px = await preview({ file: book, type: "marketing_initiative" });
  assert.equal(px.status, 200, px.text);
  assert.equal(px.body.file.sheet, "活动");
  assert.equal(px.body.preview[0].value.start_date, "2026-04-01");
  const json = await upload("活动.json", "application/json", JSON.stringify({ data: [{ code: "j1", name: "JSON 活动", budget: "1,000" }] }));
  const pj = await preview({ file: json, type: "marketing_initiative" });
  assert.equal(pj.body.mapping.code, "code");
  assert.equal(pj.body.preview[0].value.budget, 1000);
  const notTable = await upload("说明.txt", "text/plain", "hello");
  assert.equal((await preview({ file: notTable, type: "marketing_initiative" })).status, 400);
  const empty = await csv("空.csv", "编号,名称\n");
  const pe = await preview({ file: empty, type: "marketing_initiative" });
  assert.equal(pe.status, 400);
  assert.match(pe.body.error, /没有数据/);
  assert.equal((await preview({ file: tsv, type: "nope" })).body.code, "unknown_type");
});

test("行数上限：超过就拒绝、提示拆开；资产库里的表格文件也能导入", async () => {
  const many = "编号,名称\n" + Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `m${i},活动${i}`).join("\n");
  const file = await csv("太多.csv", many);
  const p = await preview({ file, type: "marketing_initiative" });
  assert.equal(p.status, 200);
  assert.equal(p.body.tooMany, true);
  const r = await doImport({ file, type: "marketing_initiative" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /一次最多导入 5000 行/);

  const bytes = new TextEncoder().encode("编号,名称\nlib1,资产库里的活动\n");
  const sha = await storeAssetBytes(owner, bytes);
  const a = await addResource(owner, "artifact", "活动清单.csv", { format: "file", content: "", fileName: "活动清单.csv", mimeType: "text/csv", size: bytes.byteLength, sha });
  const ra = await doImport({ file: { kind: "asset", id: a.id }, type: "marketing_initiative" });
  assert.equal(ra.status, 201, ra.text);
  assert.equal(ra.body.run.counts.create, 1);
});

test("续传：失败的导入从记下的进度接着写，前面写过的不重复", async () => {
  const text = "编号,名称\n" + Array.from({ length: 450 }, (_, i) => `r${i},续传${i}`).join("\n");
  const file = await csv("续传.csv", text);
  const r = await doImport({ file, type: "marketing_initiative" });
  assert.equal(r.body.run.counts.create, 450);
  // 模拟中断在第 2 批：把记录改回失败、进度 200，删掉第 200 行以后写入的
  const id = r.body.run.id;
  const row = await repo(OntoSyncRuns).findOneByOrFail({ id });
  const stored = JSON.parse(row.counts);
  stored.counts = { create: 200, update: 0, unchanged: 0, skip: 0, error: 0 };
  await repo(OntoSyncRuns).update({ id }, { status: "failed", cursorAfter: "200", counts: JSON.stringify(stored), error: "数据库连接断了" });
  const { In } = await import("typeorm");
  await repo(OntoObjects).delete({ workspaceId: ws, type: "marketing_initiative", key: In(Array.from({ length: 250 }, (_, i) => `r${i + 200}`)) });
  const g = await app.request(`/ontology/imports/${id}`);
  assert.equal(g.body.status, "failed");
  const resumed = await app.request(`/ontology/imports/${id}/resume`, "POST", { wait: true });
  assert.equal(resumed.status, 200, resumed.text);
  assert.equal(resumed.body.status, "done");
  assert.deepEqual(resumed.body.counts, { create: 450, update: 0, unchanged: 0, skip: 0, error: 0 });
  const { Like } = await import("typeorm");
  assert.equal(await repo(OntoObjects).count({ where: { workspaceId: ws, type: "marketing_initiative", key: Like("r%") } }), 450);
  assert.equal((await app.request(`/ontology/imports/${id}/resume`, "POST", {})).status, 409, "完成的不能再续传");
});

test("类型含个人信息属性：没同意拒绝发布；成员只能请所有者同意；所有者同意后能发布", async () => {
  const def = baseDef();
  def.types.push(influencer as never);
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  const check = await publishCheck(owner, "core");
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.code === "native_pii" && /要工作空间所有者先同意保存/.test(p.message)), JSON.stringify(check.problems));
  const editor = await app.addMember("editor");
  const ask = await app.request("/ontology/consents/request", "POST", { ontology: "core", type: "influencer" }, editor);
  assert.equal(ask.status, 200, ask.text);
  assert.equal(ask.body.sent, 1);
  assert.equal((await app.request("/ontology/consents", "POST", { ontology: "core", type: "influencer" }, editor)).status, 403);
  const g = await app.request("/ontology/consents", "POST", { ontology: "core", type: "influencer" });
  assert.equal(g.status, 201, g.text);
  assert.deepEqual(g.body.scope.properties.sort(), ["email", "line_id", "real_name", "wechat"]);
  assert.ok(g.body.text.some((x: any) => /Agent 只能看到打码后的值/.test(x.key)));
  const ok = await publishCheck(owner, "core");
  assert.equal(ok.ok, true, JSON.stringify(ok.problems));
  assert.ok(ok.plan.changes.every((c) => c.class !== "owner"));
  await publish(owner, "core");
});

test("个人信息：已经同意过的列导入时不再问（类型级同意与导入同意合并，走查 8：同一列同意 3 次）", async () => {
  const file = await csv("达人0.csv", "账号,昵称,邮箱\n001,小白,bai@example.com\n");
  const p = await preview({ file, type: "influencer" });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.pii.needsConsent, false, "类型级同意已经覆盖了邮箱");
  assert.deepEqual(p.body.pii.covered.map((c: any) => c.column), ["邮箱"]);
  const before = await repo(OntoConsents).count({ where: { workspaceId: ws } });
  const r = await doImport(p.body.importArgs);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.run.status, "done");
  assert.equal(await repo(OntoConsents).count({ where: { workspaceId: ws } }), before, "不再写一条同意");
  // 撤回类型级同意（清掉刚导入的邮箱），后面的导入重新走同意
  for (const c of (await app.request("/ontology/consents")).body.consents.filter((x: any) => !x.revokedAt && x.scope.type === "influencer")) assert.equal((await app.request(`/ontology/consents/${c.id}/revoke`, "POST", {})).status, 200);
});

test("个人信息：所有者导入要勾同意；同意记录写明列与行数；读出打码、版本记录不留原值", async () => {
  const file = await csv("达人.csv", "账号,昵称,粉丝数,邮箱,真实姓名,联系电话\n00123,小美,\"12,300\",Mei@Example.com,王小美,138 0013 8000\n456,阿强,800,qiang@example.com,李强,\n");
  const p = await preview({ file, type: "influencer" });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.pii.needsConsent, true);
  assert.equal(p.body.pii.owner, true);
  assert.deepEqual(p.body.pii.columns.map((c: any) => [c.column, c.level]), [["邮箱", "contact"], ["真实姓名", "personal"]]);
  assert.equal(p.body.preview[0].value.email, "m***@example.com", "预览打码");
  assert.equal(p.body.preview[0].value.real_name, "***");
  assert.ok(!JSON.stringify(p.body).includes("王小美"));
  assert.ok(p.body.columns.find((x: any) => x.column === "联系电话").pii, "画像（M2-3）认出像个人信息");
  const no = await doImport(p.body.importArgs);
  assert.equal(no.status, 400);
  assert.equal(no.body.code, "import_consent_required");
  // 联系电话映射到「备注」：值像个人信息 → 一起列进同意书（looks）
  const mapping = { ...p.body.mapping, 联系电话: "note" };
  const p2 = await preview({ file, type: "influencer", mapping });
  assert.deepEqual(p2.body.pii.columns.map((c: any) => c.level), ["contact", "personal", "looks"]);
  assert.ok(p2.body.pii.text.some((x: any) => /Agent 能看到原值/.test(x.key)));
  const before = await repo(OntoConsents).count({ where: { workspaceId: ws } });
  const r = await doImport({ file, type: "influencer", mapping, consent: true });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.run.status, "done");
  assert.equal(r.body.run.counts.create, 2);
  const consents = await repo(OntoConsents).find({ where: { workspaceId: ws }, order: { version: "DESC" } });
  assert.equal(consents.length, before + 1);
  const scope = JSON.parse(consents[0].scope);
  assert.equal(scope.kind, "upload_import");
  assert.equal(scope.rows, 2);
  assert.deepEqual(scope.columns, ["邮箱", "真实姓名", "联系电话"]);
  assert.equal(scope.importId, r.body.run.id);
  const rows = await objects("influencer");
  const mei = rows.find((x) => x.handle === "00123");
  assert.equal(mei.email, "m***@example.com", "读出打码");
  assert.equal(mei.real_name, "***");
  assert.equal(mei.followers, 12300);
  const raw = await repo(OntoObjects).findOneByOrFail({ id: mei._oid });
  assert.equal(JSON.parse(raw.value).email, "mei@example.com", "所有者同意后按原值保存");
  const v = await repo(OntoObjectVersions).findOneByOrFail({ objectId: mei._oid });
  assert.ok(!v.diff.includes("mei@example.com") && !v.diff.includes("王小美"), v.diff);
  // 界面把打码后的值原样交回来：当作没改
  const patch = await app.request(`/ontology/objects/influencer/${mei._oid}`, "PATCH", { value: { email: "m***@example.com", nickname: "小美美" }, expectedVersion: mei._version });
  assert.equal(patch.status, 200, patch.text);
  assert.equal(JSON.parse((await repo(OntoObjects).findOneByOrFail({ id: mei._oid })).value).email, "mei@example.com");
});

test("走查 12 S5：像个人信息、属性没标的列（已经同意过按原样保存）——预览照实写「按原样保存、Agent 能看到原值」，样例不打码，并给出标成个人信息的改法", async () => {
  const file = await csv("达人2.csv", "账号,昵称,联系电话\n00123,小美,138 0013 8000\n");
  const p = await preview({ file, type: "influencer", mapping: { 账号: "handle", 昵称: "nickname", 联系电话: "note" } });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.pii.needsConsent, false, "上一条已经同意过「备注」按原样保存");
  assert.deepEqual(p.body.pii.unmarked.map((c: any) => [c.column, c.property, c.propertyTitle]), [["联系电话", "note", "备注"]]);
  assert.equal(p.body.pii.markChanges[0].kind, "property");
  assert.equal(p.body.pii.markChanges[0].value.pii, "contact", "按画像的判断标成联系方式");
  assert.deepEqual(p.body.columns.find((x: any) => x.column === "联系电话").samples, ["138 0013 8000"], "没标个人信息的属性按原样保存：样例不打码");
  assert.equal(p.body.preview[0].value.note, "138 0013 8000");
  // 映射到标了个人信息的属性：样例照样打码
  const q = await preview({ file, type: "influencer", mapping: { 账号: "handle", 昵称: "nickname", 联系电话: "wechat" } });
  assert.notDeepEqual(q.body.columns.find((x: any) => x.column === "联系电话").samples, ["138 0013 8000"]);
  assert.deepEqual(q.body.pii.unmarked, []);
});

test("个人信息属性的查询限制：只能按完整值筛选，不能模糊匹配、排序、分组、求最大最小（对象接口、导出、聚合同一条规则）", async () => {
  const q = (where: unknown, extra = "") => app.request(`/ontology/objects/influencer?where=${encodeURIComponent(JSON.stringify(where))}${extra}`);
  const eq = await q({ email: "mei@example.com" });
  assert.equal(eq.status, 200, eq.text);
  assert.equal(eq.body.rows.length, 1, "按完整值能找到");
  assert.equal((await q({ email: { in: ["mei@example.com", "x@y.z"] } })).status, 200);
  assert.equal((await q({ email: { empty: false } })).status, 200);
  const like = await q({ email: { contains: "mei" } });
  assert.equal(like.status, 400);
  assert.equal(like.body.code, "pii_filter");
  assert.match(like.body.error, /「邮箱」是个人信息，只能按完整值筛选/);
  assert.equal((await q({ real_name: { gt: "a" } })).body.code, "pii_filter");
  const sorted = await app.request(`/ontology/objects/influencer?sort=email`);
  assert.equal(sorted.body.code, "pii_sort");
  assert.match(sorted.body.error, /不能按它排序/);
  const csv = await app.request(`/ontology/objects/influencer/export.csv?where=${encodeURIComponent(JSON.stringify({ email: { contains: "@" } }))}`);
  assert.equal(csv.status, 400, "导出同样拦");
  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { aggregateObjects, queryObjects } = await import("../server/ontology/objects.ts");
  const rt = await loadInstanceRuntime(ws);
  await assert.rejects(aggregateObjects(owner, rt, "influencer", { groupBy: "email" }), (e: any) => e.code === "pii_group" && /不能按它分组统计/.test(e.message));
  await assert.rejects(aggregateObjects(owner, rt, "influencer", { metrics: [{ op: "max", column: "email" }] }), (e: any) => e.code === "pii_metric");
  assert.ok((await aggregateObjects(owner, rt, "influencer", { metrics: [{ op: "count", column: "email" }] })).groups.length >= 1, "计数可以");
  await assert.rejects(queryObjects(owner, rt, "influencer", { where: { email: { contains: "q" } } }), (e: any) => e.code === "pii_filter", "Agent 的 query_objects 走同一个函数");
});

test("个人信息：成员发起 → 等待同意、通知所有者；所有者同意后按发起人导入；拒绝则作废", async () => {
  const editor = await app.addMember("editor", "editor-b" as "editor");
  // 邮箱已经被上一条的导入同意覆盖：用还没同意过的「微信」
  const file = await csv("达人2.csv", "账号,昵称,微信\n789,小红,hong_wx88\n", editor);
  const p = await preview({ file, type: "influencer" }, editor);
  assert.equal(p.body.pii.owner, false);
  assert.equal(p.body.pii.ownerName, "owner");
  const r = await doImport(p.body.importArgs, editor);
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.waiting, true);
  assert.equal(r.body.run.status, "pending_consent");
  assert.equal((await objects("influencer")).some((x) => x.handle === "789"), false, "同意前不写入");
  const notes = await repo(Notifications).find({ where: { workspaceId: ws, userId: owner.userId, kind: "setup_request" } });
  const note = notes.map((n) => JSON.parse(n.data)).find((d) => d.importId === r.body.run.id);
  assert.equal(note.topic, "ontology_consent");
  assert.equal(note.file, "达人2.csv");
  // 等待同意期间文件转存到不会过期的文件存储（资产文件同一个内容寻址存储）：首页附件删了、过期了也能同意
  const { dataDir } = await import("../server/store.ts");
  const { join } = await import("node:path");
  const { existsSync, utimesSync } = await import("node:fs");
  const stored = JSON.parse((await repo(OntoSyncRuns).findOneByOrFail({ id: r.body.run.id })).counts).file.ref;
  assert.equal(stored.kind, "stored");
  assert.match(stored.sha, /^[a-f0-9]{64}$/);
  const blob = join(dataDir, "artifacts", ws, stored.sha);
  assert.ok(existsSync(blob));
  assert.equal((await fetch(app.base + `/api/uploads/${file.id}`, { method: "DELETE", headers: { cookie: editor.cookie, "x-workspace-id": ws, origin: app.base } })).status, 200, "首页附件删掉");
  const saved = (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.data_import.file_saved" } })).map((a) => JSON.parse(a.detail));
  assert.ok(saved.some((d) => d.importId === r.body.run.id && d.file === "达人2.csv"));
  // 保留期的无主文件回收不动等待中的导入文件（即使超过 7 天）
  const old = new Date(Date.now() - 30 * 86400_000);
  utimesSync(blob, old, old);
  const { runRetention } = await import("../server/engine/retention.ts");
  await runRetention();
  assert.ok(existsSync(blob), "等待同意的文件不被回收");
  // 只有发起人和所有者能看到这次导入（文件不经任何接口外露）
  const other = await app.addMember("editor", "editor-other" as "editor");
  assert.equal((await app.request(`/ontology/imports/${r.body.run.id}`, "GET", undefined, other)).status, 404);
  assert.equal((await app.request(`/ontology/imports/${r.body.run.id}`, "GET", undefined, editor)).status, 200);
  const pending = await app.request("/ontology/imports?status=pending_consent");
  assert.ok(pending.body.imports.some((x: any) => x.id === r.body.run.id && x.requestedByName === "editor-b"));
  assert.equal((await app.request(`/ontology/imports/${r.body.run.id}/approve`, "POST", {}, editor)).status, 403, "发起人不能自己同意");
  const ap = await app.request(`/ontology/imports/${r.body.run.id}/approve`, "POST", { wait: true });
  assert.equal(ap.status, 200, ap.text);
  assert.equal(ap.body.status, "done");
  const hong = (await objects("influencer")).find((x) => x.handle === "789");
  assert.notEqual(hong.wechat, "hong_wx88", "读出打码");
  assert.equal(hong._createdBy, ap.body.requestedBy, "按发起人写入");
  assert.equal((await app.request(`/ontology/imports/${r.body.run.id}/approve`, "POST", {})).status, 409);
  assert.ok(!existsSync(blob), "同意并导入完成后清理转存的文件");
  const removed = (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.data_import.file_removed" } })).map((a) => JSON.parse(a.detail));
  assert.ok(removed.some((d) => d.importId === r.body.run.id && d.reason === "done"));

  const file2 = await csv("达人3.csv", "账号,昵称,LINE 账号\n790,小绿,lv_line\n", editor);
  const r2 = await doImport({ file: file2, type: "influencer" }, editor);
  // 首页附件本身也引用这份字节（会话附件在对象存储里，表 session_uploads）：先删掉附件，拒绝后这份字节才没人引用
  assert.equal((await fetch(app.base + `/api/uploads/${file2.id}`, { method: "DELETE", headers: { cookie: editor.cookie, "x-workspace-id": ws, origin: app.base } })).status, 200);
  const rj = await app.request(`/ontology/imports/${r2.body.run.id}/reject`, "POST", {});
  assert.equal(rj.body.status, "rejected");
  assert.equal((await objects("influencer")).some((x) => x.handle === "790"), false);
  const sha2 = JSON.parse((await repo(OntoSyncRuns).findOneByOrFail({ id: r2.body.run.id })).counts).file.ref.sha;
  assert.ok(!existsSync(join(dataDir, "artifacts", ws, sha2)), "拒绝后清理转存的文件");
  const removed2 = (await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.data_import.file_removed" } })).map((a) => JSON.parse(a.detail));
  assert.ok(removed2.some((d) => d.importId === r2.body.run.id && d.reason === "rejected"));
});

test("撤回同意：这些属性的值从全部对象里清掉；之后发布再被拦，重新导入要再同意", async () => {
  const list = await app.request("/ontology/consents");
  const active = list.body.consents.filter((c: any) => !c.revokedAt && c.scope.type === "influencer");
  assert.ok(active.length >= 2);
  const editor = await app.addMember("editor", "editor-c" as "editor");
  assert.equal((await app.request(`/ontology/consents/${active[0].id}/revoke`, "POST", {}, editor)).status, 403);
  // 撤回一部分：别的同意还覆盖着这些属性 → 不清；全部撤回 → 清掉
  let clearedObjects = 0;
  for (const c of active) {
    const r = await app.request(`/ontology/consents/${c.id}/revoke`, "POST", {});
    assert.equal(r.status, 200, r.text);
    clearedObjects += r.body.cleared?.objects ?? 0;
  }
  assert.ok(clearedObjects >= 3, String(clearedObjects));
  for (const o of await repo(OntoObjects).find({ where: { workspaceId: ws, type: "influencer" } })) {
    const v = JSON.parse(o.value);
    assert.equal(v.email, undefined);
    assert.equal(v.real_name, undefined);
    for (const slot of ["t1", "t2", "t3", "t4", "t5", "t6", "u1", "u2"] as const) assert.ok(!String((o as any)[slot] ?? "").includes("@"), `${slot} 里不留邮箱`);
  }
  const revokes = await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.consent.revoke" } });
  assert.equal(revokes.length, active.length + 1, "每次撤回一条审计（前面撤回过一次类型级同意）");
  const check = await publishCheck(owner, "core");
  assert.equal(check.ok, false, "撤回后，含个人信息属性的类型再发布要重新同意");
  assert.ok(check.problems.some((p) => p.code === "native_pii"));
  const file = await csv("达人4.csv", "账号,昵称,邮箱\n800,小紫,zi@example.com\n");
  const p = await preview({ file, type: "influencer" });
  assert.equal(p.body.pii.needsConsent, true);
  assert.equal((await doImport(p.body.importArgs)).body.code, "import_consent_required");
});

test("成员列（负责人）：表格里写名字或邮箱换成成员 id；对不上的这一格留空、整行照常导入并提醒", async () => {
  const { Users } = await import("../server/db/entities.ts");
  const me = await repo(Users).findOneByOrFail({ id: owner.userId });
  const plan = {
    name: "plan", title: "投放计划", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "name",
    properties: [
      { name: "code", title: "编号", type: "identifier" },
      { name: "name", title: "名称", type: "text", required: true },
      { name: "owner", title: "负责人", type: "user" },
    ],
  };
  const base = baseDef();
  await saveAndPublish({ ...base, types: [...base.types, plan] } as never);
  const file = await csv("计划.csv", `编号,名称,负责人\np1,春季计划,${me.email.toUpperCase()}\np2,夏季计划,小王\np3,秋季计划,\n`);
  const p = await preview({ file, type: "plan" });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.mapping["负责人"], "owner");
  assert.deepEqual(p.body.counts, { create: 3, update: 0, unchanged: 0, skip: 0, error: 0 }, "名字对不上不让整行出错");
  assert.equal(p.body.preview[0].value.owner, me.id, "邮箱（不分大小写）换成成员 id");
  assert.equal(p.body.preview[1].value.owner, undefined);
  assert.match(p.body.preview[1].warnings[0].message, /对不上工作空间成员/);
  assert.deepEqual(p.body.preview[1].warnings[0].params, { column: "负责人", value: "小王" });
  // 写邮箱的格子像个人信息：所有者导入时勾同意（值换成了成员 id，不会存邮箱）
  const r = await doImport({ ...p.body.importArgs, consent: true });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.run.counts, { create: 3, update: 0, unchanged: 0, skip: 0, error: 0 });
  const rows = await objects("plan");
  assert.equal(rows.find((x) => x.code === "p1").owner, me.id);
  assert.equal(rows.find((x) => x.code === "p2").owner ?? null, null);
  // 再导一次：p2 的名字还是对不上 → 不动原值；p1 改成名字写法（同一个人）→ 没变
  const again = await csv("计划2.csv", `编号,名称,负责人\np1,春季计划,${me.name || me.email}\np2,夏季计划 v2,小王\n`);
  const r2 = await doImport({ file: again, type: "plan", consent: true });
  assert.equal(r2.status, 201, r2.text);
  assert.deepEqual(r2.body.run.counts, { create: 0, update: 1, unchanged: 1, skip: 0, error: 0 });
  assert.equal((await objects("plan")).find((x) => x.code === "p1").owner, me.id);
});
