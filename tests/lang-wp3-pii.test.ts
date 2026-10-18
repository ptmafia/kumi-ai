/**
 * WP3 个人信息列（计划 WP3；审计 #6 #11 #65 #104；发布门槛 I07）。不调真实模型：决策服务换成假的（_setIntentClassifierForTests）。sqlite / pg 都跑。
 *   - 三方并集、只升不降：规则（列名、值的格式）∪ 决策服务 pii_columns ∪ 模型声明；决策服务说「不是」不能把规则认出的列降级；
 *   - 上传导入：韩文 / 德文 / 葡文的列由决策服务认出，导入前要所有者同意；敏感列不导入；
 *   - 决策服务超时 / 出错：规则没认出的列标「未判定」，所有者同意卡照常出并列出这些列；没有决策服务时和原来一样只看规则；shadow 不改行为；
 *   - 只给表头和样本形状、不给原值；按表头 + 形状缓存；
 *   - 读附件：联系方式留后 4 位、证件号全打、名字不打、未判定的列逐格按格式打码、valueCounts 去掉打码列；
 *   - 自动应用：规则认不出的新属性（nombre_cliente）决策服务判像个人信息 / 没答 → 改为评审，不直接发布。
 */
for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_DECIDE")) delete process.env[k];
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";
import type { ClassifierContext, ClassifierResult } from "@earendil-works/pi-ai";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("lang-wp3-pii");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
after(async () => {
  ic._setIntentClassifierForTests(null);
  await app.close();
  await teardownTestDb();
});

const ic = await import("../server/engine/intent-classifier.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { autoApply } = await import("../server/ontology/auto-apply.ts");
const { diffDefs } = await import("../shared/ontology/diff.ts");
const { piiOfColumns, readMasks, _clearPiiCacheForTests } = await import("../server/ontology/pii-columns.ts");
const { maskPersonalValues } = await import("../shared/pii-text.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow.userId, role: "owner" as const };

// ---------------------------------------------------------------- 假决策服务：按表头答（state.columns 里每行「c<i>: 表头 | 形状…」）

type Level = "none" | "contact" | "identity" | "sensitive";
let verdicts: Record<string, Level> = {};
let delayMs = 0;
let fail: "error" | null = null;
let seen: ClassifierContext[] = [];
function fakeClassify(m: { id: string }, context: ClassifierContext, options?: { signal?: AbortSignal }): Promise<ClassifierResult> {
  seen.push(context);
  return new Promise((resolve) => {
    const done = () => {
      const lines = String((context.state as { columns?: string }).columns ?? "").split("\n");
      const answers: ClassifierResult["answers"] = {};
      if (!fail)
        for (const line of lines) {
          const mm = /^c(\d+): (.*?) \|/.exec(line + " |");
          if (!mm) continue;
          const v = verdicts[mm[2]];
          if (!v) continue;
          const probabilities = { none: 0.04, contact: 0.03, identity: 0.03, sensitive: 0.02, [v]: 0.88 };
          answers[`c${mm[1]}`] = { type: "choice", choice: v, probabilities, confidence: 0.88 };
        }
      resolve({ api: "typesafe-system-one", provider: "openrouter", model: m.id, answers, stopReason: fail ? "error" : "stop", ...(fail ? { errorMessage: "upstream 500" } : {}), timestamp: Date.now() } as unknown as ClassifierResult);
    };
    const t = setTimeout(done, delayMs);
    options?.signal?.addEventListener("abort", () => clearTimeout(t), { once: true });
  });
}
const useFake = () => ic._setIntentClassifierForTests(() => ({ classify: fakeClassify as never, model: ic.intentModel(), via: "test", managed: false, providerId: null }));
beforeEach(() => {
  useFake();
  _clearPiiCacheForTests();
  verdicts = {};
  delayMs = 0;
  fail = null;
  seen = [];
  delete process.env.KUMI_DECIDE_PII_COLUMNS;
});

// ---------------------------------------------------------------- 本体：一个团队维护的「会员」类型（属性都没标个人信息）

const member = {
  name: "member", title: "会员", kind: "entity", origin: "native", storage: "stored", primaryKey: ["_auto"], titleProperty: "store",
  properties: [
    { name: "store", title: "门店", type: "text", required: true },
    { name: "who", title: "姓名", type: "text" },
    { name: "tel", title: "联络", type: "text" },
    { name: "addr", title: "住处", type: "text" },
    { name: "note", title: "备注", type: "text" },
    { name: "spend", title: "消费", type: "number" },
  ],
};
const def = { types: [member], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] } as unknown as OntologyDef;
const cur = await getOntology(owner, "core");
await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
await publish(owner, "core");

const upload = async (name: string, body: string) => {
  const r = await fetch(app.base + `/api/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": "text/csv", origin: app.base }, body });
  const json = await r.json();
  assert.equal(r.status, 201, JSON.stringify(json));
  return { kind: "upload" as const, id: json.id as string };
};
const preview = (body: unknown) => app.request("/ontology/imports/preview", "POST", body);
const piiCols = (p: { body: any }) => Object.fromEntries((p.body.pii.columns as { column: string; level: string }[]).map((c) => [c.column, c.level]));

// 韩文表：이름（名字）、전화번호（电话，值是本地写法）、주소（地址）、건강（健康，敏感）、매장（门店）、메모（备注）
const KO = "매장,이름,전화번호,주소,건강,메모,금액\n강남점,김민준,010-1234-5678,서울시 강남구 1,당뇨,VIP,12000\n해운대점,이서연,010-2222-3333,부산시 해운대구 2,없음,신규,8000\n홍대점,박지훈,010-4444-5555,서울시 마포구 3,고혈압,,5000\n";
const KO_MAP = { 매장: "store", 이름: "who", 전화번호: "tel", 주소: "addr", 건강: "note", 메모: null, 금액: "spend" };
const KO_VERDICT: Record<string, Level> = { 매장: "none", 이름: "identity", 전화번호: "contact", 주소: "contact", 건강: "sensitive", 메모: "none", 금액: "none" };

test("上传导入（#11）：韩文的名字 / 电话 / 地址列由决策服务认出、要所有者同意；健康列是敏感信息，不导入", async () => {
  verdicts = KO_VERDICT;
  const file = await upload("회원.csv", KO);
  const p = await preview({ file, type: "member", mapping: KO_MAP });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(piiCols(p), { 이름: "looks", 전화번호: "looks", 주소: "looks" });
  assert.equal(p.body.pii.needsConsent, true);
  assert.equal(p.body.mapping["건강"], null, "敏感列不管映射成什么都不导入");
  const col = (n: string) => p.body.columns.find((c: any) => c.column === n);
  assert.equal(col("이름").pii.level, "personal");
  assert.equal(col("전화번호").pii.level, "contact");
  assert.equal(col("건강").pii.level, "sensitive");
  assert.equal(col("메모").pii, undefined);
  // 只给表头和形状，不给原值
  const sent = JSON.stringify(seen.map((c) => c.state));
  for (const raw of ["김민준", "010-1234-5678", "서울시", "당뇨"]) assert.ok(!sent.includes(raw), `原值「${raw}」进了决策服务的请求`);
  assert.match(sent, /###-####-####/);
  assert.match(sent, /한한한/);
});

test("按表头 + 形状缓存：同一张表再预览一次不再问决策服务", async () => {
  verdicts = KO_VERDICT;
  const file = await upload("회원2.csv", KO);
  await preview({ file, type: "member", mapping: KO_MAP });
  const n = seen.length;
  assert.ok(n >= 1);
  const again = await preview({ file, type: "member", mapping: KO_MAP });
  assert.equal(seen.length, n, "第二次命中缓存");
  assert.deepEqual(piiCols(again), { 이름: "looks", 전화번호: "looks", 주소: "looks" });
});

test("只升不降：决策服务说「不是」，规则认出的列（手机、邮箱、值像电话）照样是个人信息", async () => {
  verdicts = { 门店: "none", 手机: "none", Email: "none", 联系: "none", 消费: "none" };
  const file = await upload("zh.csv", "门店,手机,Email,联系,消费\n一店,13800001111,a@example.com,0151 2345678,100\n二店,13900002222,b@example.com,0151 3456789,200\n三店,13700003333,c@example.com,0160 9876543,300\n");
  const p = await preview({ file, type: "member", mapping: { 门店: "store", 手机: "tel", Email: "who", 联系: "addr", 消费: "spend" } });
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(piiCols(p), { 手机: "looks", Email: "looks", 联系: "looks" }, "「联系」列名没命中规则，但值是德国本地写法的电话（#65）");
});

test("决策服务超时：规则没认出的列标「未判定」，所有者同意卡照常出并列出这些列；规则认出的照旧", async () => {
  delayMs = 4000;
  const file = await upload("timeout.csv", "Filiale,Kunde,Telefon,Adresse,Handy\nBerlin,Anna Schmidt,030 1234567,Hauptstr. 1,13800001111\nKöln,Ben Müller,0221 7654321,Ringstr. 2,13900002222\n");
  const t0 = performance.now();
  const p = await preview({ file, type: "member", mapping: { Filiale: "store", Kunde: "who", Telefon: "tel", Adresse: "addr", Handy: "note" } });
  assert.equal(p.status, 200, p.text);
  assert.ok(performance.now() - t0 < 3500, "按决策服务的预算（1.5 秒）收尾，不一直等");
  const cols = piiCols(p);
  assert.equal(cols.Kunde, "unverified");
  assert.equal(cols.Adresse, "unverified");
  assert.equal(cols.Telefon, "looks", "值是德国本地写法的电话：按格式认出（#65）");
  assert.equal(cols.Handy, "looks", "值是大陆手机号：规则认出");
  assert.equal(cols.Filiale, "unverified", "门店名也没人确认过：按安全一侧列出");
  assert.equal(p.body.pii.needsConsent, true);
  const text = JSON.stringify(p.body.pii.text);
  assert.match(text, /这次没能确认是不是个人信息的列/);
  assert.match(text, /Adresse/);
  assert.equal(p.body.columns.find((c: any) => c.column === "Kunde").piiUnverified, true);
});

test("决策服务出错：同样标「未判定」", async () => {
  fail = "error";
  const file = await upload("err.csv", "Loja,Endereço\nCentro,Rua A 1\nSul,Rua B 2\n");
  const p = await preview({ file, type: "member", mapping: { Loja: "store", Endereço: "addr" } });
  assert.deepEqual(piiCols(p), { Loja: "unverified", Endereço: "unverified" });
});

test("没有决策服务（部署里没配）：和原来一样只看规则，不标未判定；shadow 照常问但不改行为", async () => {
  ic._setIntentClassifierForTests(() => null);
  const file = await upload("none.csv", "Loja,Endereço,Celular\nCentro,Rua A 1,(11) 98765-4321\nSul,Rua B 2,(21) 99876-5432\n");
  const p = await preview({ file, type: "member", mapping: { Loja: "store", Endereço: "addr", Celular: "tel" } });
  assert.deepEqual(piiCols(p), { Celular: "looks" }, "值是巴西本地写法的电话（#65），按格式认出");
  useFake();
  verdicts = { Loja: "none", Endereço: "contact", Celular: "contact" };
  process.env.KUMI_DECIDE_PII_COLUMNS = "shadow";
  const s = await preview({ file, type: "member", mapping: { Loja: "store", Endereço: "addr", Celular: "tel" } });
  assert.ok(seen.length >= 1, "shadow 照常问");
  assert.deepEqual(piiCols(s), { Celular: "looks" }, "shadow 不按结论改行为");
  process.env.KUMI_DECIDE_PII_COLUMNS = "off";
  seen = [];
  _clearPiiCacheForTests();
  const off = await preview({ file, type: "member", mapping: { Loja: "store", Endereço: "addr", Celular: "tel" } });
  assert.equal(seen.length, 0, "off 不问");
  assert.deepEqual(piiCols(off), { Celular: "looks" });
});

test("模型声明（propose_type_from_data 的 columns[].pii）：只升不降；声明过的列决策服务没答也不标未判定", async () => {
  delayMs = 4000;
  const r = await piiOfColumns({ ctx: owner }, [{ header: "Kunde", values: ["Anna", "Ben"] }, { header: "Region", values: ["Nord", "Süd"] }, { header: "Notiz", values: ["x"] }], { declared: { Kunde: "identity", Region: "none" } });
  assert.deepEqual(r.levels, { Kunde: "identity", Region: "none", Notiz: "unverified" });
  delayMs = 0;
  _clearPiiCacheForTests();
  verdicts = { Kunde: "none", Region: "contact", Notiz: "none" };
  const r2 = await piiOfColumns({ ctx: owner }, [{ header: "Kunde", values: ["Anna"] }, { header: "Region", values: ["Nord"] }, { header: "Notiz", values: ["x"] }], { declared: { Kunde: "identity", Region: "none" } });
  assert.deepEqual(r2.levels, { Kunde: "identity", Region: "contact", Notiz: "none" }, "声明 identity 不被决策服务的 none 降级；声明 none 被决策服务升成 contact");
});

test("一张表超过 40 列：分几次同时问，每列都有结论", async () => {
  const cols = Array.from({ length: 45 }, (_, i) => ({ header: `col_${i}`, values: [`v${i}`] }));
  verdicts = Object.fromEntries(cols.map((c, i) => [c.header, i === 44 ? "contact" : "none"]));
  const r = await piiOfColumns({ ctx: owner }, cols);
  assert.equal(seen.length, 2);
  assert.equal(r.levels.col_44, "contact");
  assert.equal(Object.values(r.levels).filter((l) => l === "unverified").length, 0);
});

// ---------------------------------------------------------------- 读附件的打码（#6）

const table = (columns: string[], rows: unknown[][]) => ({ id: "up_x", name: "x.csv", columns, rows: rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))), totalRows: rows.length, truncated: false });

test("读附件（#6）：联系方式留后 4 位、证件号全打、地址打码、名字不打；规则列照旧；valueCounts 去掉打码列", async () => {
  verdicts = { 이름: "identity", 휴대폰: "contact", 주민등록번호: "identity", 주소: "contact", 등급: "none", CPF: "identity", NIK: "identity" };
  const out = {
    ...table(["이름", "휴대폰", "주민등록번호", "주소", "등급", "CPF", "NIK", "phone"], [
      ["김민준", "010-1234-5678", "900101-1234567", "서울시 강남구", "VIP", "529.982.247-25", "3174015505900001", "13800001111"],
      ["이서연", "010-2222-3333", "920202-2345678", "부산시 해운대구", "신규", "111.444.777-35", "3174014404920002", "13900002222"],
    ]),
    valueCounts: { 등급: { VIP: 1, 신규: 1 }, 주소: { "서울시 강남구": 1, "부산시 해운대구": 1 } },
  };
  const masks = await readMasks({ ctx: owner }, out);
  const m = maskPersonalValues(out, { masks }) as typeof out;
  const r0 = m.rows[0] as Record<string, string>;
  assert.equal(r0["이름"], "김민준", "名字不打（与「姓名不打」一致）");
  assert.equal(r0["휴대폰"], "***5678");
  assert.equal(r0["주민등록번호"], "***");
  assert.equal(r0["주소"], "서***");
  assert.equal(r0["등급"], "VIP");
  assert.equal(r0.CPF, "***");
  assert.equal(r0.NIK, "***");
  assert.equal(r0.phone, "***1111", "列名规则照旧");
  assert.deepEqual(Object.keys(m.valueCounts), ["등급"]);
  assert.ok(!JSON.stringify(m).includes("010-1234-5678") && !JSON.stringify(m).includes("900101-1234567") && !JSON.stringify(m).includes("서울시"));
});

test("读附件：决策服务没答的列逐格按格式打码（电话 / 证件号 / 邮箱整格打），其余文字照常", async () => {
  delayMs = 4000;
  const out = table(["Contato", "Doc", "Obs", "Valor"], [["(11) 98765-4321", "529.982.247-25", "cliente antigo", 1200], ["(21) 99876-5432", "52998224725", "novo", 800]]);
  const masks = await readMasks({ ctx: owner }, out);
  assert.deepEqual(masks, { Contato: "format", Doc: "format", Obs: "format", Valor: "format" });
  const m = maskPersonalValues(out, { masks }) as typeof out;
  const r0 = m.rows[0] as Record<string, unknown>;
  const r1 = m.rows[1] as Record<string, unknown>;
  assert.equal(r0.Contato, "***4321");
  assert.equal(r0.Doc, "***");
  assert.equal(r1.Doc, "***", "不带分隔的 CPF 整格按校验位认");
  assert.equal(r0.Obs, "cliente antigo");
  assert.equal(r0.Valor, 1200, "数字照常");
});

// ---------------------------------------------------------------- 自动应用（#104）

const propAdd = async (name: string, title: string) => {
  const pub = structuredClone((await getOntology(owner, "core")).data.published) as OntologyDef;
  const to = structuredClone(pub);
  to.types.find((t) => t.name === "member")!.properties.push({ name, title, type: "text" } as never);
  return diffDefs(pub, to);
};

test("自动应用（#104）：规则认不出的新属性 nombre_cliente，决策服务判像个人信息 → 改为评审、不直接发布", async () => {
  verdicts = { nombre_cliente: "identity" };
  const r = await autoApply(owner, "core", await propAdd("nombre_cliente", "nombre_cliente"));
  assert.equal(r.status, "pending");
  assert.equal(r.changes[0].class, "review");
});

test("自动应用：决策服务没答也改为评审；判「不是」照常自动应用", async () => {
  delayMs = 4000;
  const r = await autoApply(owner, "core", await propAdd("ten_khach", "Tên khách"));
  assert.equal(r.status, "pending", "没答 → 评审（按安全一侧）");
  delayMs = 0;
  _clearPiiCacheForTests();
  verdicts = { "canal_venta": "none" };
  const ok = await autoApply(owner, "core", await propAdd("canal_venta", "canal_venta"));
  assert.equal(ok.status, "applied");
});

// ---------------------------------------------------------------- 内联进用户消息的表格附件（#6：小 CSV 直接内联，和 read_attachment 同一套打码）

const { saveUpload, attachmentsBlock } = await import("../server/engine/uploads.ts");
const inline = async (name: string, csv: string) => {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const u = await saveUpload(owner as never, sid, { name, mimeType: "text/csv", bytes: Buffer.from(csv) });
  return attachmentsBlock(owner as never, sid, [u], {});
};

test("内联的 CSV 附件：决策服务认出的电话 / 地址 / 证件号列打码后再内联；名字、金额照原样；统计不含打码列", async () => {
  verdicts = { 이름: "identity", 전화번호: "contact", 주소: "contact", 주민등록번호: "identity", 금액: "none" };
  const block = await inline("고객.csv", '이름,전화번호,주소,주민등록번호,금액\n김민준,010-1234-5678,서울시 강남구,900101-1234567,12000\n이서연,010-2222-3333,"부산시, 해운대구",920202-2345678,8000\n');
  for (const raw of ["010-1234-5678", "서울시 강남구", "900101-1234567", "부산시"]) assert.ok(!block.includes(raw), `原值「${raw}」内联进了用户消息`);
  assert.match(block, /김민준,\*\*\*5678,서\*\*\*,\*\*\*,12000/);
  assert.match(block, /금액：合计 20000/);
});

test("内联的 CSV 附件：没有个人信息列时照原文内联（不改写）", async () => {
  verdicts = { 매장: "none", 금액: "none" };
  const csv = "매장,금액\n강남점,1500\n해운대점,980\n";
  const block = await inline("매출.csv", csv);
  assert.ok(block.includes(csv.trim()), block);
});

test("内联的 CSV 附件：决策服务没答时逐格按格式打码（本地写法的电话也打）", async () => {
  delayMs = 4000;
  const block = await inline("contatos.csv", "Loja,Contato\nCentro,(11) 98765-4321\nSul,(21) 99876-5432\n");
  assert.ok(!block.includes("98765-4321"), block);
  assert.match(block, /Centro,\*\*\*4321/);
});
