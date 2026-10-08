/** 解析不了的服务地址（ENOTFOUND）是用户填错了地址：400「无法解析服务地址」，不是 500「服务出错了」（设计走查 2 轮：添加模型「仍然保存」时发现） */
import test from "node:test";
import assert from "node:assert/strict";
const { validateUrl } = await import("../server/network.ts");

test("validateUrl：域名解析不到时 400，并说明是地址的问题", async () => {
  await assert.rejects(validateUrl("https://kumi-design-review.invalid/v1"), (e: any) => {
    assert.equal(e.status, 400);
    assert.match(e.message, /无法解析服务地址/);
    return true;
  });
});
