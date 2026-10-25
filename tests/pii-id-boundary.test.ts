import test from "node:test";
import assert from "node:assert/strict";
import { maskPersonalText } from "../shared/pii-text.ts";

// 资产编号等随机十六进制里碰巧有一段像手机号 / 身份证号的数字，不能被打码（全量测试里偶发：artifact_…f19352192322a5 被打成 ***）
test("编号里夹着像手机号的数字不打码；独立的手机号照常打码", () => {
  const id = "artifact_94515eb105944a5692f19352192322a5";
  assert.equal(maskPersonalText(id), id);
  assert.equal(maskPersonalText("ref:a110105199001011234b"), "ref:a110105199001011234b");
  assert.equal(maskPersonalText("电话13812345678，尽快"), "电话***5678，尽快");
  assert.equal(maskPersonalText("call 13812345678 now"), "call ***5678 now");
});
