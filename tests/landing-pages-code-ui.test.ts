// 代码标签界面的纯函数（src/features/landing-pages/code/model.ts）：新建、排序、校验提示、名字与标识、「做了什么 + 线上怎么样了」的提示文案。
import test from "node:test";
import assert from "node:assert/strict";

(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const M = await import("../src/features/landing-pages/code/model.ts");
const state = (over: Partial<import("../shared/landing-pages/code.ts").RedeployState>) => ({ status: "done" as const, total: 0, processed: 0, ok: 0, failed: [], hosted: 0, startedAt: 0, finishedAt: 0, seq: 1, ...over });

test("新建、排序（整条抽出再插入，越界原样）", () => {
  const g = M.newSnippet("gtm");
  assert.equal(g.type, "gtm");
  assert.equal(g.containerId, "");
  assert.equal(M.newSnippet("custom").position, "head");
  assert.notEqual(M.newSnippet("custom").id, M.newSnippet("custom").id);
  const l = ["a", "b", "c", "d"];
  assert.deepEqual(M.moveItem(l, 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(M.moveItem(l, 3, 0), ["d", "a", "b", "c"]);
  assert.equal(M.moveItem(l, 1, 1), l);
  assert.equal(M.moveItem(l, 1, 9), l);
});

test("校验提示分两类：内容为空 / 放错了地方；名字与标识", () => {
  const closes = (c: string) => c.includes("<div");
  assert.equal(M.snippetIssue({ id: "g", name: "", enabled: true, type: "gtm", containerId: "GTM-abc" }, closes), "gtm_invalid");
  assert.equal(M.snippetIssue({ id: "g", name: "", enabled: true, type: "gtm", containerId: "GTM-ABC1" }, closes), null);
  assert.equal(M.snippetIssue({ id: "c", name: "", enabled: true, type: "custom", position: "head", code: "  " }, closes), "code_required");
  assert.equal(M.snippetIssue({ id: "c", name: "", enabled: true, type: "custom", position: "head", code: "<div>x</div>" }, closes), "head_unsafe");
  assert.equal(M.snippetIssue({ id: "c", name: "", enabled: true, type: "custom", position: "bodyEnd", code: "<div>x</div>" }, closes), null, "body 里放什么都合法");
  assert.equal(M.displayName({ id: "g", name: " ", enabled: true, type: "gtm", containerId: "GTM-ABC1" }), "GTM-ABC1");
  assert.equal(M.displayName({ id: "c", name: "", enabled: true, type: "custom", code: "x" }), "未命名标签");
  assert.equal(M.identityOf({ id: "c", name: "", enabled: true, type: "custom", position: "bodyStart", code: "x" }), "body 开头");
});

test("提示文案：每种结局都写满真话；纯重推不说「已保存」", () => {
  assert.equal(M.applyLine("已启用「A」", null), "已启用「A」，线上已更新");
  assert.equal(M.applyLine("已启用「A」", state({ status: "none", hosted: 3 })), "已启用「A」，3 个线上页面已更新");
  assert.equal(M.applyLine("已启用「A」", state({ status: "queued", total: 5 })), "已启用「A」，正在更新 5 个发布在外的页面");
  assert.equal(M.applyLine("已删除「A」", state({ status: "done", ok: 4, hosted: 1 })), "已删除「A」，5 个线上页面已更新");
  assert.equal(M.applyLine("顺序已保存", state({ status: "partial", ok: 2, failed: [{ id: "x", name: "页 1" }] })), "顺序已保存；2 个线上页面已更新，1 个失败");
  assert.equal(M.applyLine("顺序已保存", state({ status: "truncated", total: 250, processed: 200, ok: 200 })), "顺序已保存；本次更新了 200 个线上页面，还有 50 个没更新");
  assert.equal(M.applyLine("已添加「A」", state({ status: "failed" })), "已添加「A」，但线上页面的代码更新失败");
  for (const s of [state({ status: "done", ok: 1 }), state({ status: "failed" }), state({ status: "partial", ok: 1, failed: [{ id: "x", name: "y" }] }), null]) assert.doesNotMatch(M.applyLine(null, s), /已保存/);
  assert.equal(M.failedNames(state({ failed: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: String(i), name: `页 ${i}` })) })), "失败的页面：页 1、页 2、页 3、页 4、页 5 等 7 个");
  assert.equal(M.failedNames(state({ failed: [] })), "");
  // 看不到的页面服务端不给名字：只算进个数
  assert.equal(M.failedNames(state({ failed: [{ id: "a", name: "页 A" }, { id: "b", name: "" }] })), "失败的页面：页 A 等 2 个");
  assert.equal(M.failedNames(state({ failed: [{ id: "b", name: "" }] })), "失败的 1 个页面你没有查看权限");
});
