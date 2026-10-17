/**
 * WP3 画像与长类型里的列 pii（纯函数，不连库）：三方并集、只升不降；未判定只在规则也没认出时出现；样本形状不带原值。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { profileTable } from "../shared/ontology/build/profile.ts";
import { growType } from "../shared/ontology/build/grow-type.ts";
import { piiColumnsOf } from "../shared/ontology/import.ts";
import { columnShapes, maxPii, readMaskOf, valueShape } from "../shared/pii-columns.ts";

const tbl = (cols: Record<string, string[]>) => {
  const columns = Object.keys(cols);
  const n = Math.max(...Object.values(cols).map((v) => v.length));
  return { columns, rows: Array.from({ length: n }, (_, i) => Object.fromEntries(columns.map((c) => [c, cols[c][i] ?? null]))) };
};

test("maxPii：只升；未判定比「不是」高、比任何一档个人信息低", () => {
  assert.equal(maxPii("contact", "none"), "contact");
  assert.equal(maxPii("none", "identity"), "identity");
  assert.equal(maxPii("unverified", "contact"), "contact");
  assert.equal(maxPii("identity", "unverified"), "identity");
  assert.equal(maxPii(null, "unverified"), "unverified");
  assert.equal(maxPii("sensitive", "contact"), "sensitive");
});

test("画像：决策服务的结论只升不降——规则认出的「地址」（personal）不被 contact 降级，「不是」也降不了", () => {
  const p = profileTable(tbl({ 地址: ["北京市朝阳区 1", "上海市 2"], 手机: ["13800001111", "13900002222"], Kunde: ["Anna", "Ben"] }), { pii: { 地址: "contact", 手机: "none", Kunde: "identity" } });
  const col = (n: string) => p.columns.find((c) => c.column === n)!;
  assert.equal(col("地址").pii?.level, "personal");
  assert.equal(col("地址").pii?.by, "name");
  assert.equal(col("手机").pii?.level, "contact");
  assert.equal(col("Kunde").pii?.level, "personal");
  assert.equal(col("Kunde").pii?.by, "judged");
  assert.equal(col("Kunde").propertyType, "text", "认成个人信息的列不当编号");
});

test("画像：未判定只在规则也没认出时出现；有说明", () => {
  const p = profileTable(tbl({ Telefon: ["030 1234567", "0221 7654321"], Notiz: ["a", "b"] }), { pii: { Telefon: "unverified", Notiz: "unverified" } });
  assert.equal(p.columns[0].pii?.level, "contact", "值是电话：规则认出，不算未判定");
  assert.equal(p.columns[0].piiUnverified, undefined);
  assert.equal(p.columns[1].piiUnverified, true);
  assert.ok(p.columns[1].notes.some((n) => /没能确认/.test(n.message)));
});

test("画像：值是证件号（CPF、주민등록번호）时列名认不出也标个人信息", () => {
  const p = profileTable(tbl({ Doc: ["529.982.247-25", "111.444.777-35", "390.533.447-05"], 번호: ["900101-1234567", "920202-2345678", "850315-1234560"] }));
  assert.equal(p.columns[0].pii?.level, "personal");
  assert.equal(p.columns[1].pii?.level, "personal");
});

test("导入：未判定的列要所有者同意（列出来），已标个人信息的属性照旧", () => {
  const t = tbl({ Kunde: ["Anna", "Ben"], Tel: ["x", "y"] });
  const profile = profileTable(t, { pii: { Kunde: "unverified", Tel: "unverified" } });
  const cols = piiColumnsOf({ Kunde: "who", Tel: "tel" }, { properties: [{ name: "who", title: "Kunde", type: "text" }, { name: "tel", title: "Tel", type: "text", pii: "contact" }] as never }, profile);
  assert.deepEqual(cols.map((c) => [c.column, c.level]), [["Kunde", "unverified"], ["Tel", "contact"]]);
});

test("长类型：columns[].pii 的声明只升不降（和决策服务、规则取更严的）；敏感的不放进来", () => {
  const table = tbl({ id: ["1", "2", "3"], Kunde: ["Anna", "Ben", "Cara"], Email: ["a@x.de", "b@x.de", "c@x.de"], Glaube: ["x", "y", "z"], Ort: ["Berlin", "Köln", "Bonn"] });
  const g = growType({ table, name: "kunde", title: "Kunde", sourceLabel: "k.csv", locale: "zh", origin: "native", columns: [{ column: "Kunde", pii: "identity" }, { column: "Email", pii: "none" }], pii: { Glaube: "sensitive", Ort: "none" } });
  const prop = (c: string) => g.properties.find((p) => p.column === c);
  assert.equal(prop("Kunde")?.pii, "personal");
  assert.equal(prop("Email")?.pii, "contact", "声明 none 降不了规则认出的邮箱");
  assert.equal(prop("Glaube"), undefined);
  assert.ok(g.skipped.some((s) => s.column === "Glaube"));
  assert.equal(prop("Ort")?.pii, undefined);
});

test("样本形状：不带原值，名字和证件号分得开", () => {
  assert.equal(valueShape("010-1234-5678"), "###-####-####");
  assert.equal(valueShape("Anna Schmidt"), "Aa Aa");
  assert.equal(valueShape("김민준"), "한한한");
  assert.equal(valueShape("lee@example.com"), "a@a.a");
  assert.deepEqual(columnShapes(["Anna", "Ben", "Cara", null, ""]), ["Aa"]);
  assert.equal(readMaskOf("identity", ["######-#######"]), "full");
  assert.equal(readMaskOf("identity", ["한한한"]), null, "名字不打（与「姓名不打」一致）");
  assert.equal(readMaskOf("contact", ["Aa"]), "contact");
  assert.equal(readMaskOf("unverified", []), "format");
  assert.equal(readMaskOf("none", []), null);
});
