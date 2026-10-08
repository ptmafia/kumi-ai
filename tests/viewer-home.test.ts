// K-24：查看者的首页是「共享给我的」（最近共享给对方的资产与会话，没有发起会话的输入框）；会话空状态给查看者能做的事。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SharedList, sessionsEmptyText, sharedContent } from "../src/features/home/SharedHome.tsx";

const item = (o: Record<string, unknown> = {}) => ({ id: "a1", kind: "page", name: "营销周报", description: "", ownerId: "u2", ownerName: "佐藤 健", visibility: "view", parentId: null, summary: {}, size: 0, permission: "view", createdAt: 0, updatedAt: Date.now(), deletedAt: null, ...o }) as any;

test("共享给我的：类型、名称、谁共享的；会话也在里面；空的时候说明怎么获得内容", () => {
  const html = renderToStaticMarkup(h(SharedList, { items: [item(), item({ id: "c1", kind: "conversation", name: "投放复盘" })] }));
  assert.match(html, /营销周报/);
  assert.match(html, /佐藤 健/);
  assert.match(html, /投放复盘/);
  assert.match(html, /会话/);
  assert.doesNotMatch(html, /textarea/i, "没有发起会话的输入框");
  const empty = renderToStaticMarkup(h(SharedList, { items: [] }));
  assert.match(empty, /还没有共享给你的内容/);
});

test("会话空状态：查看者写能做的事，其他人写去首页开始会话", () => {
  assert.equal(sessionsEmptyText("viewer"), "你是查看者，可以查看共享给你的会话和资产。");
  assert.equal(sessionsEmptyText("member"), "在首页选一个 Agent，开始第一个会话。");
});

test("共享给我的只列产出与会话，不列全员可见的配置（Agent、技能、工具）", () => {
  assert.deepEqual(sharedContent([item(), item({ id: "ag", kind: "agent" }), item({ id: "sk", kind: "skill" }), item({ id: "c", kind: "conversation" })]).map((x: any) => x.id), ["a1", "c"]);
});
