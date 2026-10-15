// 演示主线缺陷 8：Meta 的 /me/adaccounts 对系统用户 token 常返回空列表，接数据时卡住。
// 修：搭建模式的提问卡允许用填空题请用户填账户编号（设置键 meta_account_id 等）；取样结果为空时给下一步；数据包的陷阱说明写清。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { decisionFormProblems } = await import("../shared/ontology/decisions.ts");
const { packOf } = await import("../server/ontology/packs/index.ts");
const { translate } = await import("../shared/i18n/index.ts");

test("提问卡：账户编号可以是填空题（必填也行）；别的填空题照旧退回", () => {
  const form = {
    type: "object",
    title: "填一下广告账户",
    "x-kumi-accept-recommended": true,
    properties: { meta_account_id: { type: "string", title: "Meta 广告账户编号", description: "act_ 开头，在 Meta 商务管理平台的广告账户设置里能看到" } },
    required: ["meta_account_id"],
  };
  assert.deepEqual(decisionFormProblems(form as never).filter((p) => p.field === "meta_account_id"), []);
  const other = { ...form, properties: { note: { type: "string", title: "随便写点" } }, required: ["note"] };
  assert.ok(decisionFormProblems(other as never).some((p) => p.field === "note"));
});

test("数据包说明：Meta 账户列表为空时请用户填编号（三语）", () => {
  const p = packOf("meta").pitfalls.find((x) => x.id === "accounts_empty");
  assert.ok(p);
  assert.match(translate("zh", p!.text), /空列表.*act_/);
  assert.notEqual(translate("en", p!.text), p!.text);
  assert.notEqual(translate("ja", p!.text), p!.text);
  const builder = readFileSync(new URL("../server/ontology/builder-tools.ts", import.meta.url), "utf8");
  assert.match(builder, /这次列出的账户是空的/);
});
