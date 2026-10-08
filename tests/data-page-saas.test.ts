/** 走查 K-48：「数据与存储」对工作空间所有者与成员不写 SQLite、AES-256-GCM、哈希这类实现信息；平台管理员另看运维信息。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataPage } from "../src/features/settings/DataPage.tsx";

const render = (isPlatformAdmin: boolean) =>
  renderToStaticMarkup(h(DataPage, { data: { workspace: { id: "w", name: "W", role: "owner" }, settings: { allowPrivateIntegrations: false, storage: { database: "sqlite", retentionDays: 90 } }, isPlatformAdmin } as any }));

test("所有者看到的是面向客户的数据说明：没有数据库类型、加密算法、哈希", () => {
  const html = render(false);
  assert.doesNotMatch(html, /SQLite|PostgreSQL|MySQL|AES|GCM|哈希|数据目录/);
  assert.match(html, /加密/);
  assert.match(html, /90 天/);
});

test("平台管理员仍能看到数据库类型与加密方式（运维信息）", () => {
  const html = render(true);
  assert.match(html, />SQLite</);
  assert.match(html, /AES-256-GCM/);
});
