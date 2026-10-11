/**
 * 系统集成的「草稿 / 已发布」（用户反馈）：详情头部状态徽标 + 草稿时「发布」主按钮、已发布时「改回草稿」；
 * 发布确认列出缺项（不能发布）与提醒（可以发布），写清影响；改回草稿写清有几个 Agent / 应用绑定着它。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntegrationStatusBar, publishDialogText, unpublishImpact } from "../src/features/connections/integrations/IntegrationPublish.tsx";
import { IntegrationCard } from "../src/features/conversation/IntegrationCard.tsx";

const r = (status: string) => ({ id: "integration_1", kind: "integration", name: "Google Sheets", permission: "manage", data: { status, actions: [] } }) as any;

test("草稿：徽标「草稿」+ 主按钮「发布」；已发布：徽标「已发布」+「改回草稿」；不能编辑时只有徽标", () => {
  const draft = renderToStaticMarkup(h(IntegrationStatusBar, { resource: r("draft"), canEdit: true, onPublish() {}, onUnpublish() {} }));
  assert.match(draft, /草稿/);
  assert.match(draft, />发布</);
  assert.doesNotMatch(draft, /改回草稿/);
  const ready = renderToStaticMarkup(h(IntegrationStatusBar, { resource: r("ready"), canEdit: true, onPublish() {}, onUnpublish() {} }));
  assert.match(ready, /已发布/);
  assert.match(ready, /改回草稿/);
  const ro = renderToStaticMarkup(h(IntegrationStatusBar, { resource: r("draft"), canEdit: false, onPublish() {}, onUnpublish() {} }));
  assert.doesNotMatch(ro, /<button/);
});

test("发布确认：有缺项时列出来、不能发布；只有提醒时可以发布并写清影响", () => {
  const blocked = publishDialogText({ problems: ["至少要有一个动作"], warnings: [], usage: { agents: 0, apps: 0 } });
  assert.equal(blocked.canPublish, false);
  assert.deepEqual(blocked.items, ["至少要有一个动作"]);
  const ok = publishDialogText({ problems: [], warnings: ["还没有成功的试调用，建议先在「试调用」里试一次"], usage: { agents: 0, apps: 0 } });
  assert.equal(ok.canPublish, true);
  assert.equal(ok.description, "发布后，绑定它的 Agent 和应用可以调用这些动作。");
  assert.deepEqual(ok.items, ["还没有成功的试调用，建议先在「试调用」里试一次"]);
});

test("改回草稿的影响：按绑定数量写", () => {
  assert.equal(unpublishImpact({ agents: 2, apps: 1 }), "有 2 个 Agent、1 个应用绑定了它，改回草稿后它们调用会失败。");
  assert.equal(unpublishImpact({ agents: 1, apps: 0 }), "有 1 个 Agent 绑定了它，改回草稿后它调用会失败。");
  assert.equal(unpublishImpact({ agents: 0, apps: 0 }), "目前没有 Agent 或应用绑定它，改回草稿不影响任何人。");
});

test("会话里的集成卡片：草稿显示「草稿」并有「发布…」入口（能编辑的人），已发布显示「已发布」", () => {
  const draft = renderToStaticMarkup(h(IntegrationCard, { integration: { id: "integration_1", name: "Google Sheets", status: "draft", connected: true }, canBind: true }));
  assert.match(draft, /草稿/);
  assert.match(draft, /发布…/);
  const ready = renderToStaticMarkup(h(IntegrationCard, { integration: { id: "integration_1", name: "Google Sheets", status: "ready", connected: true }, canBind: true }));
  assert.match(ready, /已发布/);
  assert.doesNotMatch(ready, /发布…/);
});

test("会话里的集成卡片：还没连接时不给「发布…」，主按钮是「去连接」（走查 8）", () => {
  const html = renderToStaticMarkup(h(IntegrationCard, { integration: { id: "integration_1", name: "走查 8 · Meta", status: "draft", connected: false }, canBind: true }));
  assert.match(html, /去连接/);
  assert.doesNotMatch(html, /发布…/);
});
