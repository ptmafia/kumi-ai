/**
 * 全部会话页（规模化审查 S-10）：服务端分页 + 筛选（类型、归档、Agent、搜索）+「已显示 n / 共 m」。
 * 这里测请求参数与分页合并、底部说明这些纯逻辑；接口本身见 session-list.test.ts。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { sessionListPath, sessionKindLabel } from "../src/features/sessions/filter.ts";
import { mergePage, pageFooter } from "../src/lib/pagedList.ts";

test("sessionListPath：默认只列真实会话、进行中；类型、归档、Agent、搜索词、游标都带上；搜索词去掉首尾空白", () => {
  assert.equal(sessionListPath({ archived: false }), "/sessions?kind=conversation&archived=0&limit=50");
  assert.equal(
    sessionListPath({ kind: "debug", archived: true, agentId: "agent_1", q: "  周报 ", cursor: "c1" }),
    "/sessions?kind=debug&archived=1&limit=50&agentId=agent_1&q=%E5%91%A8%E6%8A%A5&cursor=c1",
  );
  assert.equal(sessionListPath({ archived: false, q: "   " }), "/sessions?kind=conversation&archived=0&limit=50");
});

test("sessionKindLabel：会话 / 调试 / 应用发起 / 外部系统", () => {
  assert.deepEqual(["conversation", "debug", "app", "api"].map((k) => sessionKindLabel(k as any)), ["会话", "调试", "应用发起", "外部系统"]);
});

test("mergePage：追加下一页时去掉已经有的（翻页期间有会话更新、排序变了）", () => {
  const a = [{ id: "1" }, { id: "2" }];
  assert.deepEqual(mergePage(a, [{ id: "2" }, { id: "3" }]).map((x) => x.id), ["1", "2", "3"]);
});

test("pageFooter：还有下一页时写「已显示 n / 共 m 项」，取完了写「共 m 项」；不知道总数时不写", () => {
  assert.equal(pageFooter(50, 1322, true), "已显示 50 / 共 1322 项");
  assert.equal(pageFooter(7, 7, false), "共 7 项");
  assert.equal(pageFooter(7, null, false), null);
  assert.equal(pageFooter(0, 0, false), null, "空列表由空状态说明");
});
