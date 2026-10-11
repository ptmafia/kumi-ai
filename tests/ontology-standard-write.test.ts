// 标准写动作（P1 §A.4，N3）：约定、金额换算、集成里有没有、授权范围。纯函数。
import test from "node:test";
import assert from "node:assert/strict";
import { STANDARD_ACTIONS, STANDARD_WRITE_ACTIONS, checkStandardActions, hasStandardWriteAction, standardWriteAction, toPlatformAmount, writeScopeGranted } from "../shared/ontology/standard-actions.ts";

test("四个标准写动作：都是写操作、不幂等，按 <platform>.<name> 找得到", () => {
  assert.deepEqual(
    STANDARD_WRITE_ACTIONS.map((a) => `${a.platform}.${a.name}`),
    ["meta.update_campaign_status", "meta.update_campaign_budget", "google_ads.mutate_campaign_status", "google_ads.mutate_campaign_budget"],
  );
  for (const a of STANDARD_WRITE_ACTIONS) {
    assert.equal(a.write, true);
    assert.equal(a.idempotentHint, false);
    assert.equal(a.method, "POST");
    assert.equal(standardWriteAction(`${a.platform}.${a.name}`), a);
  }
  assert.equal(standardWriteAction("meta.list_campaigns"), undefined, "读动作不是写动作");
  assert.equal(standardWriteAction("nope"), undefined);
  assert.equal(standardWriteAction("meta.update_campaign_status")!.path, "/{campaign_id}");
  assert.equal(standardWriteAction("google_ads.mutate_campaign_budget")!.path, "/customers/{customer_id}/campaignBudgets:mutate");
});

test("写动作不进标准读动作：读动作的缺少 / 不符合检查不受影响", () => {
  assert.ok(!STANDARD_ACTIONS.some((a) => STANDARD_WRITE_ACTIONS.some((w) => w.platform === a.platform && w.name === a.name)));
  const reads = STANDARD_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, method: a.method, path: a.path, effect: "read", input: a.input }));
  assert.deepEqual(checkStandardActions("meta", reads), { missing: [], mismatched: [] });
});

test("金额换算：Meta 最小单位按币种（日元不乘），Google Ads micros 是字符串、按分取整", () => {
  assert.equal(toPlatformAmount(80, "minor", "CNY"), 8000);
  assert.equal(toPlatformAmount(80.5, "minor", "USD"), 8050);
  assert.equal(toPlatformAmount(5000, "minor", "JPY"), 5000);
  assert.equal(toPlatformAmount("12.34", "minor", undefined), 1234);
  assert.equal(toPlatformAmount(150, "micros"), "150000000");
  assert.equal(toPlatformAmount(0.015, "micros"), "20000");
  assert.equal(toPlatformAmount("abc", "micros"), "abc");
});

test("集成里有没有按约定建的写动作：标成读操作、路径不对、少参数都算没有", () => {
  const spec = standardWriteAction("meta.update_campaign_status")!;
  const ok = { name: spec.name, method: "POST", path: spec.path, effect: "write", input: spec.input };
  assert.equal(hasStandardWriteAction(spec, [ok]), true);
  assert.equal(hasStandardWriteAction(spec, []), false);
  assert.equal(hasStandardWriteAction(spec, [{ ...ok, effect: "read" }]), false);
  assert.equal(hasStandardWriteAction(spec, [{ ...ok, path: "/x" }]), false);
  assert.equal(hasStandardWriteAction(spec, [{ ...ok, input: { type: "object", properties: { campaign_id: {} } } }]), false);
});

test("授权范围：OAuth 集成要有写权限；令牌类认证看不出来，按有算", () => {
  const spec = standardWriteAction("meta.update_campaign_budget")!;
  assert.equal(writeScopeGranted(spec, { type: "bearer" }), true);
  assert.equal(writeScopeGranted(spec, { type: "oauth2", oauth: { scopes: ["ads_read"] } }), false);
  assert.equal(writeScopeGranted(spec, { type: "oauth2", oauth: { scopes: ["ads_read", "ads_management"] } }), true);
});
