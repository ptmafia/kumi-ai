// 场景里提到公共本体时的显示名（真实模型走查 11 G6）：默认名不重复拼；引用的公共类型、公共类型的负责人用公共类型的标题
import test from "node:test";
import assert from "node:assert/strict";
import { isDefaultCoreName, withCoreTitles } from "../shared/ontology/core-titles.ts";

test("默认名（任一语言）不再拼在词后面；改过名的照拼", () => {
  assert.equal(isDefaultCoreName("公共本体"), true);
  assert.equal(isDefaultCoreName("Shared ontology"), true);
  assert.equal(isDefaultCoreName(""), true);
  assert.equal(isDefaultCoreName("门店运营本体"), false);
});

test("引用的公共类型、公共类型的负责人：标题换成公共类型的标题", () => {
  const core = { types: [{ name: "store", title: "门店" }] } as never;
  const items = [
    { kind: "uses", name: "store", title: "store" },
    { kind: "owner", name: "store", type: "store", title: "store" },
    { kind: "extension", name: "region", type: "store", title: "区域", owner: "store" },
    { kind: "metric", name: "cpv", title: "单客成本" },
  ] as never[];
  const out = withCoreTitles(items, core) as any[];
  assert.deepEqual(out.map((i) => [i.title, i.owner ?? null]), [["门店", null], ["门店", null], ["区域", "门店"], ["单客成本", null]]);
  assert.equal(withCoreTitles(items, null), items);
});

test("走查 12 N13：公共本体是默认名时按界面语言显示（页头、总览、资产列表），改过的名字原样", async () => {
  const { coreDisplayName, assetDisplayName } = await import("../shared/ontology/core-titles.ts");
  assert.equal(coreDisplayName("公共本体", "en"), "Shared ontology");
  assert.equal(coreDisplayName("公共本体", "ja"), "共通オントロジー");
  assert.equal(coreDisplayName("Shared ontology", "zh"), "公共本体");
  assert.equal(coreDisplayName("零售业务本体", "en"), "零售业务本体");
  assert.equal(assetDisplayName({ kind: "ontology", name: "公共本体" }, "en"), "Shared ontology");
  assert.equal(assetDisplayName({ kind: "page", name: "公共本体" }, "en"), "公共本体", "别的资产不动");
  assert.equal(assetDisplayName({ kind: "ontology", name: "走查 12 · 门店活动" }, "en"), "走查 12 · 门店活动");
});
