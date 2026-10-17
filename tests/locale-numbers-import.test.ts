// 上传导入的各地写法（审计 2026-10-17 第 2 项，P0）：经 HTTP 接口走一遍，sqlite / pg 都跑。
// - 德语 CSV（分号、「1.234,56」）：按「,」作小数落库，合计行「Gesamt」跳过；
// - 只有「1.500」这种两种读法都通的列：挡住导入、要用户选小数点（numberFormats）；选了按选的落库，差 1000 倍的不会写进库；
// - 韩文 CP949 的 CSV：列名、门店名不乱码。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import { encodeLegacy } from "./helpers/legacy-encode.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("locale-numbers-import");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };

const sale = {
  name: "offline_sale", title: "线下销售", kind: "entity", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "store",
  properties: [
    { name: "store", title: "门店", type: "text", required: true },
    { name: "amount", title: "金额", type: "currency", currency: "EUR" },
  ],
};
const def = { types: [sale], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] } as unknown as OntologyDef;
const cur = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(owner, "core");

const upload = async (name: string, body: Uint8Array | string) => {
  const r = await fetch(app.base + `/api/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base },
    body: typeof body === "string" ? body : Buffer.from(body),
  });
  const json = await r.json();
  assert.equal(r.status, 201, JSON.stringify(json));
  return { kind: "upload" as const, id: json.id as string };
};
const preview = (body: unknown) => app.request("/ontology/imports/preview", "POST", body);
const doImport = (body: Record<string, unknown>) => app.request("/ontology/imports", "POST", { wait: true, ...body });
const amounts = async () => ((await app.request(`/ontology/objects/offline_sale?limit=200`)).body.rows as any[]).map((r) => [r.store ?? r.value?.store, r.amount ?? r.value?.amount]);
const mapping = { Filiale: "store", Betrag: "amount" };

test("德语 CSV：「1.234,56」按「,」作小数落库（不再差 1000 倍），合计行「Gesamt」跳过", async () => {
  const file = await upload("umsatz.csv", "Filiale;Betrag\nBerlin;1.234,56\nMünchen;2.000,00\nHamburg;765,44\nGesamt;4.000,00\n");
  const p = await preview({ file, type: "offline_sale", mapping });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.problems.filter((x: any) => x.blocking), []);
  assert.deepEqual(p.body.preview.map((r: any) => [r.action, r.value.amount ?? null]), [["create", 1234.56], ["create", 2000], ["create", 765.44], ["skip", null]]);
  const r = await doImport({ file, type: "offline_sale", mapping });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.run.counts, { create: 3, update: 0, unchanged: 0, skip: 1, error: 0 });
});

test("只有「1.500」这种值的列：挡住导入、要用户选小数点；选「,」按 1500 落库，选「.」按 1.5 预览", async () => {
  const file = await upload("preise.csv", "Filiale,Betrag\nKöln,1.500\nBonn,2.250\nTrier,3.000\n");
  const p = await preview({ file, type: "offline_sale", mapping });
  assert.equal(p.status, 200, p.text);
  const block = p.body.problems.find((x: any) => x.code === "number_format");
  assert.ok(block, JSON.stringify(p.body.problems));
  assert.equal(block.blocking, true);
  assert.equal(block.column, "Betrag");
  assert.deepEqual([block.note.params.example, block.note.params.asDot, block.note.params.asComma], ["1.500", "1.500", "1500"]);
  assert.deepEqual(p.body.preview, [], "拿不准时不给转换后的值");
  // 不选就导入：拒绝
  const refused = await doImport({ file, type: "offline_sale", mapping });
  assert.equal(refused.status, 400, refused.text);
  // 选「.」：1.5
  const dot = await preview({ file, type: "offline_sale", mapping, numberFormats: { Betrag: "." } });
  assert.deepEqual(dot.body.preview.map((r: any) => r.value.amount), [1.5, 2.25, 3]);
  // 选「,」：1500；importArgs 带上选择，导入后库里是 1500
  const comma = await preview({ file, type: "offline_sale", mapping, numberFormats: { Betrag: "," } });
  assert.deepEqual(comma.body.preview.map((r: any) => r.value.amount), [1500, 2250, 3000]);
  assert.deepEqual(comma.body.importArgs.numberFormats, { Betrag: "," });
  const before = (await amounts()).length;
  const r = await doImport({ file, type: "offline_sale", mapping, numberFormats: { Betrag: "," } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.run.counts.create, 3);
  assert.equal(r.body.run.numberFormats.Betrag, ",");
  const after = await amounts();
  assert.equal(after.length, before + 3);
  assert.ok(after.some(([s, a]) => s === "Köln" && a === 1500), JSON.stringify(after));
});

test("韩文 CP949 的 CSV：列名、门店名不乱码", async () => {
  const file = await upload("매출.csv", encodeLegacy("매장,금액\n강남점,1500\n해운대점,980\n", "euc-kr"));
  const p = await preview({ file, type: "offline_sale", mapping: { 매장: "store", 금액: "amount" } });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.file.columns, ["매장", "금액"]);
  assert.deepEqual(p.body.preview.map((r: any) => [r.value.store, r.value.amount]), [["강남점", 1500], ["해운대점", 980]]);
});
