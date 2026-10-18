/**
 * WP3 个人信息格式（shared/pii-formats.ts；审计 #6 #65）：电话按 libphonenumber 认、证件号按校验位 / 日期结构认，不看列名。
 * 金额、日期、编号不能认成电话（误报会让整列被当成电话、要所有者同意）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { isPhoneNumber, nationalIdOf, regionOfTimezone } from "../shared/pii-formats.ts";
import { formatOf } from "../shared/ontology/build/values.ts";
import { maskPersonalText } from "../shared/pii-text.ts";

test("电话：各地本地写法与国际写法都认", () => {
  for (const s of ["010-1234-5678", "(11) 98765-4321", "612 345 678", "0151 2345678", "03-1234-5678", "090 1234 5678", "0812-3456-7890", "+44 20 7946 0958", "+82 10-1234-5678", "13812345678", "(212) 555-0187", "06 12 34 56 78"])
    assert.ok(isPhoneNumber(s), s);
});

test("电话：金额、日期、编号、短数字不认", () => {
  for (const s of ["1 234 567", "100 200 300", "1 500 000", "2024-10-01", "10/01/2024", "1.234.567", "12345678", "123 456", "2 345 678", "1 234 567 890", "12.345.678-9", "ORD-20241001", "3.14", "20241001"])
    assert.ok(!isPhoneNumber(s), s);
});

test("电话：原来按结构认的写法照旧（只升不降）", () => {
  for (const s of ["13800001111", "+86 138 0000 1111", "03-0000-0000", "+1 555 0100 1234"]) assert.ok(isPhoneNumber(s), s);
});

test("formatOf：本地写法的电话打 phone 标签（#65）", () => {
  for (const s of ["612 345 678", "0151 2345678", "(11) 98765-4321", "010-1234-5678"]) assert.equal(formatOf(s), "phone", s);
  assert.equal(formatOf("1 234 567"), null);
});

test("证件号：带校验位 / 日期结构的才算", () => {
  assert.equal(nationalIdOf("11010519491231002X"), "cn_id");
  assert.equal(nationalIdOf("529.982.247-25"), "br_cpf");
  assert.equal(nationalIdOf("52998224725"), "br_cpf");
  assert.equal(nationalIdOf("529.982.247-26"), null, "CPF 校验位不对");
  assert.equal(nationalIdOf("111.111.111-11"), null, "全同数字不是 CPF");
  assert.equal(nationalIdOf("900101-1234567"), "kr_rrn");
  assert.equal(nationalIdOf("901301-1234567"), null, "13 月不是日期");
  assert.equal(nationalIdOf("3174015505900001"), "id_nik");
  assert.equal(nationalIdOf("9999015505900001"), null, "省码不对");
  assert.equal(nationalIdOf("23851234567890123"), null, "广告 id 不是证件号");
  assert.equal(formatOf("529.982.247-25"), "national_id");
  assert.equal(formatOf("900101-1234567"), "national_id");
});

test("整段文字：写法明确的 CPF、주민등록번호打码；不带分隔的长数字不动", () => {
  assert.equal(maskPersonalText("CPF 529.982.247-25 ok"), "CPF *** ok");
  assert.equal(maskPersonalText("주민번호 900101-1234567"), "주민번호 ***");
  assert.equal(maskPersonalText("campaign 23851234567890123"), "campaign 23851234567890123");
  assert.equal(maskPersonalText("NIK 3174015505900001"), "NIK 3174015505900001", "整段文字里不认不带分隔的 NIK（整格判断才认）");
});

test("时区 → 地区", () => {
  assert.equal(regionOfTimezone("Asia/Seoul"), "KR");
  assert.equal(regionOfTimezone("Mars/Base"), undefined);
});
