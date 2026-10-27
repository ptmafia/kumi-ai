// 按名字找对象：整句没对上时按词找相近的（fix/sp-speed-model）。原话来自 3008 的 onto_gaps 与 resolve_entity 调用记录：
// 没解析出的 26 次里 10 次是换了语言的商品名（「Regina Pro 短靴」，商品标题是日文「[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ」），
// 6 次是模型把排名里的同名后缀改写后再查（「【zt】【销量-图文】【lexi】【sneakers】【商详】 第 8 个」）。
// 修前这两类都是 none（模型照说「没找到」）；修后给出相近的候选、coverage 一律 partial（要用户确认，不直接算）。
// 一个词对不上的（「Meta」「community group」）仍是 none。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-resolve-words");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { resolveEntity } = await import("../server/ontology/resolve.ts");
const { resolveNote } = await import("../server/ontology/tools.ts");
const { insertObject } = await import("../server/ontology/objects.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_resolve_words", userId: "u_resolve_words", name: "Words" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });
// 3008 真实的活动名：同名的几个、名字相近的几个
fake.meta.campaigns.splice(
  0,
  Infinity,
  { id: "120247000000010009", name: "【zt】【销量-图文】【lexi】【sneakers】【商详】", status: "ACTIVE" },
  { id: "120247000000020009", name: "【zt】【销量-图文】【lexi】【sneakers】【商详】", status: "PAUSED" },
  { id: "120247000000030009", name: "【zt】【销量-图文】【silvie】【loafers】【商详】", status: "ACTIVE" },
  { id: "120247000000040009", name: "【xn】【大组】", status: "ACTIVE" },
  { id: "120247000000050009", name: "【xn】【大组】【排除东京】", status: "ACTIVE" },
);
// 团队维护的类型里存日文名的商品（真实店的商品名是日文）
const regina = (await insertObject(ctx, rt, "marketing_initiative", { code: "regina-black", name: "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ" })).object;
await insertObject(ctx, rt, "marketing_initiative", { code: "samantha", name: "[Samantha Walker] 日本限定 スクエアトゥ 超撥水 軽量厚底 ローファー" });

test("换了语言的商品名「Regina Pro 短靴」「Regina Pro 黑色方头防水短靴」：按共有的词给出日文名的那件，partial，要用户确认", async () => {
  for (const text of ["Regina Pro 短靴", "Regina Pro 黑色方头防水短靴"]) {
    const r = await resolveEntity(ctx, rt, { text, context: "主推商品现在库存怎么样？" });
    assert.equal(r.coverage, "partial", text);
    assert.equal(r.confident, false, text);
    assert.equal(r.candidates[0]?._oid, regina._oid, text);
    assert.ok(!r.candidates.some((c) => c.title.startsWith("[Samantha")), "只共有「スクエアトゥ」这类二字组的不算");
    assert.ok(r.words?.includes("regina") && r.words.includes("pro"), JSON.stringify(r.words));
    assert.match(resolveNote(r), /部分字词.*ask_user/);
  }
});

test("带了同名后缀的活动名「…【商详】 第 8 个」：同名的两个排在最前，partial；名字相近的另一个活动排在后面", async () => {
  const r = await resolveEntity(ctx, rt, { text: "【zt】【销量-图文】【lexi】【sneakers】【商详】 第 8 个", type: "campaign" });
  assert.equal(r.coverage, "partial");
  assert.deepEqual(
    r.candidates.slice(0, 2).map((c) => c.title),
    ["【zt】【销量-图文】【lexi】【sneakers】【商详】", "【zt】【销量-图文】【lexi】【sneakers】【商详】"],
  );
  assert.ok(r.candidates[0].detail, "同名的带区分字段（编号、状态），提问卡照写");
  const b = await resolveEntity(ctx, rt, { text: "【xn】【大组】 第 1 个", type: "campaign" });
  assert.equal(b.coverage, "partial");
  assert.equal(b.candidates[0].title, "【xn】【大组】", "标题的词全对上的排在只对上一部分的前面");
});

test("整句对得上时照旧（精确命中 full，不走按词找）；一个词对不上的仍是 none", async () => {
  const exact = await resolveEntity(ctx, rt, { text: "【xn】【大组】【排除东京】", type: "campaign" });
  assert.equal(exact.coverage, "full");
  assert.equal(exact.words, undefined);
  for (const text of ["community group"]) {
    const r = await resolveEntity(ctx, rt, { text });
    assert.equal(r.coverage, "none", text);
  }
});

test("说明：对上最多的是同一个名字的几件（同一款的几个颜色）时，按这几件一起算、第一句写明认成了谁；名字各不相同时问用户", () => {
  const c = (oid: string, title: string, score: number, type = "product") => ({ _oid: oid, type, typeTitle: "商品", title, score, matchedBy: "name" as const, mode: "live" as const, exact: false });
  const T = "[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ";
  const same = resolveNote({ coverage: "partial", words: ["regina", "pro"], candidates: [c("o1", T, 0.3), c("o2", T, 0.3), c("o3", T, 0.3), c("v1", T + " - 23.0cm", 0.2, "product_variant")] });
  assert.match(same, /对上最多的是「\[Regina Pro\]/);
  assert.match(same, /同名的 3 件/);
  assert.match(same, /o1、o2、o3/);
  assert.doesNotMatch(same, /v1/);
  const diff = resolveNote({ coverage: "partial", words: ["regina", "pro"], candidates: [c("o1", T, 0.3), c("o2", "[Regina Pro] ローファー", 0.3)] });
  assert.match(diff, /ask_user 问用户指的是哪个/);
});
