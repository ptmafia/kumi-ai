import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AUDIT_ACTION_LABEL, auditActionLabel, auditActor, auditTarget, mayHaveMore, nextAuditLimit, withMoreCleared, withMoreError } from "../src/features/settings/audit/audit.ts";
import { DataPage } from "../src/features/settings/DataPage.tsx";
import { PI_CORE_VERSION } from "../src/lib/buildInfo.ts";

const lookups = {
  members: [{ id: "usr_1", name: "走查员" }],
  keys: [{ id: "key_1", name: "CI" }],
  resources: [{ id: "tool_1", kind: "tool", name: "示例营销指标" }, { id: "mcp_1", kind: "mcp", name: "ads-mcp" }] as any[],
};
const entry = (action: string, target: string, detail: any = {}, userId = "usr_1") => ({ id: "aud_1", workspaceId: "w", userId, action, target, detail, createdAt: 1 });

test("AUDIT_ACTION_LABEL：基线 §6 的 11 个 action 逐一核对中文（修复 F3：从抽样改成整表 deepEqual）；未知的原样显示", () => {
  assert.deepEqual(AUDIT_ACTION_LABEL, {
    "resource.create": "创建资源",
    "resource.update": "更新资源",
    "resource.delete": "删除资源",
    "resource.rollback": "回滚资源",
    "member.add": "添加成员",
    "member.remove": "移除成员",
    "settings.update": "修改脚本执行设置",
    "apikey.create": "创建 API Key",
    "apikey.revoke": "吊销 API Key",
    "mcp.authorize.start": "发起 MCP 授权",
    "mcp.authorize.complete": "完成 MCP 授权",
  });
  assert.equal(auditActionLabel("future.thing"), "future.thing");
});

test("auditActor：成员 id → 名字；api-key:<id> → API Key · 名称；映射不到显示 ID（等宽）", () => {
  assert.deepEqual(auditActor("usr_1", lookups), { text: "走查员", mono: false });
  assert.deepEqual(auditActor("api-key:key_1", lookups), { text: "API Key · CI", mono: false });
  assert.deepEqual(auditActor("usr_gone", lookups), { text: "usr_gone", mono: true });
});

test("auditTarget：资源写成「类型「名称」」，回滚带版本号；成员带角色；查不到时退回 target", () => {
  assert.deepEqual(auditTarget(entry("resource.update", "tool_1", { kind: "tool", name: "示例营销指标" }), lookups), { text: "工具「示例营销指标」", mono: false });
  assert.deepEqual(auditTarget(entry("resource.rollback", "tool_1", { version: 3 }), lookups), { text: "工具「示例营销指标」 → v3", mono: false });
  assert.deepEqual(auditTarget(entry("resource.delete", "gone", {}), lookups), { text: "gone", mono: true });
  assert.deepEqual(auditTarget(entry("member.add", "usr_1", { role: "viewer" }), lookups), { text: "走查员（查看者）", mono: false });
  assert.deepEqual(auditTarget(entry("apikey.revoke", "key_1"), lookups), { text: "CI", mono: false });
  assert.deepEqual(auditTarget(entry("mcp.authorize.start", "mcp_1"), lookups), { text: "MCP 服务「ads-mcp」", mono: false });
  assert.deepEqual(auditTarget(entry("settings.update", "ws_1", { sandboxUrl: "" }), lookups), { text: "脚本执行设置", mono: false });
});

test("「加载更多」按 limit 递增到 500（裁定 M3-4：before 游标用的是前端拿不到的 rowid）", () => {
  assert.equal(nextAuditLimit(100), 200);
  assert.equal(nextAuditLimit(450), 500);
  assert.equal(nextAuditLimit(500), null);
  assert.equal(mayHaveMore(100, 100), true);
  assert.equal(mayHaveMore(37, 100), false);
  assert.equal(mayHaveMore(500, 500), false);
});

test("修复 F1：withMoreError 只在 ready 态生效，保留原有 entries/limit，挂上局部错误；withMoreCleared 清掉它", () => {
  const ready = { status: "ready" as const, entries: [entry("resource.create", "t1")], limit: 100, moreError: null };
  const failed = withMoreError(ready, "网络错误");
  assert.deepEqual(failed, { ...ready, moreError: "网络错误" });
  assert.deepEqual(withMoreCleared(failed), ready);
  // 不是 ready 态时原样返回：loading/error 态不会凭空长出 entries
  const loading = { status: "loading" as const };
  assert.deepEqual(withMoreError(loading, "x"), loading);
  const errorState = { status: "error" as const, message: "首次加载失败" };
  assert.deepEqual(withMoreCleared(errorState), errorState);
});

test("DataPage：运行时版本来自构建注入；node 里没有注入时显示「未知」，不再写死 0.85.1", () => {
  assert.equal(PI_CORE_VERSION, "未知");
  const html = renderToStaticMarkup(
    h(DataPage, { data: { workspace: { id: "w", name: "Martech 工作空间", role: "viewer" }, settings: { sandboxUrl: "", hasSandboxKey: false, allowPrivateIntegrations: false } } as any }),
  );
  assert.match(html, /Pi Core 未知/);
  assert.match(html, />查看者</);
  assert.match(html, />未开启</);
});
