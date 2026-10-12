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

const withSandbox = (sandboxReady: boolean, role = "viewer") =>
  renderToStaticMarkup(h(DataPage, { data: { workspace: { id: "w", name: "W", role }, settings: { sandboxReady, allowPrivateIntegrations: false }, isPlatformAdmin: false } as any }));

test("执行服务（只读，2026-10-12）：所有角色都在「数据与存储」里看到状态；已开通写「由 Kumi 提供 · 已就绪」，没开通写明找平台管理员；没有输入框、保存按钮和供应商名", () => {
  const ready = withSandbox(true);
  assert.match(ready, /<section id="sandbox"/);
  assert.match(ready, /<h2[^>]*>执行服务<\/h2>/);
  assert.match(ready, /由 Kumi 提供 · 已就绪/);
  assert.match(ready, /同一个会话里的这些操作共用一个环境/);
  assert.match(ready, /代码执行前确认/);
  assert.doesNotMatch(ready, /未开通|平台管理员/);
  const off = withSandbox(false, "owner");
  assert.match(off, /未开通/);
  assert.match(off, /平台还没有开通执行服务，这些能力暂时用不了。请联系平台管理员。/);
  assert.doesNotMatch(off, /已就绪/);
  for (const html of [ready, off]) {
    const section = html.slice(html.indexOf('<section id="sandbox"'), html.indexOf("</section>", html.indexOf('<section id="sandbox"')));
    assert.doesNotMatch(section, /<input|<select|<textarea|<button|保存/);
    assert.doesNotMatch(section, /cloudflare|e2b|沙箱/i);
  }
  // 密钥说明里不再提执行服务（工作空间不保存执行服务的密钥了）
  assert.doesNotMatch(ready, /模型连接、执行服务/);
});
