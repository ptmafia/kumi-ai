/**
 * 摘要与全文（规模化审查 S-81）：bootstrap 里的配置资源是摘要（data._summary），编辑页、抽屉要全文时按需取。
 * pickFull：摘要 → 用取回的全文（同一个 id）；换了资源 / 还没取回 → undefined；本来就是全文 → 原样。
 * 刷新后摘要变新了（别人改过）时，在新全文回来之前先沿用上一份全文，页面不闪成「已删除」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { isSummary, pickFull } from "../src/lib/fullResource.ts";

const r = (id: string, updatedAt: number, data: any = {}) => ({ id, kind: "agent", name: id, updatedAt, data }) as any;

test("isSummary：看 data._summary", () => {
  assert.equal(isSummary(r("a", 1, { _summary: true })), true);
  assert.equal(isSummary(r("a", 1, { prompt: "x" })), false);
  assert.equal(isSummary(undefined), false);
});

test("pickFull：本来是全文原样；摘要用同 id 的全文；没取回 / 不是同一个时 undefined", () => {
  const full = r("a", 1, { prompt: "p" });
  assert.equal(pickFull(full, undefined), full);
  assert.equal(pickFull(r("a", 1, { _summary: true }), undefined), undefined);
  assert.equal(pickFull(r("a", 1, { _summary: true }), full), full);
  assert.equal(pickFull(r("b", 1, { _summary: true }), full), undefined);
  assert.equal(pickFull(r("a", 2, { _summary: true }), full), full, "新全文回来之前沿用上一份");
  assert.equal(pickFull(undefined, full), undefined, "资源没了");
});
