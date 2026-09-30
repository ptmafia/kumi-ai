import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AUDIT_ACTION_LABEL,
  AUDIT_PAGE,
  appendAuditPage,
  auditActionLabel,
  auditActor,
  auditTarget,
  auditUrl,
  firstAuditPage,
  nextCursor,
  withMoreCleared,
  withMoreError,
  type AuditLoad,
} from "../src/features/settings/audit/audit.ts";
import { DataPage } from "../src/features/settings/DataPage.tsx";
import { PI_CORE_VERSION } from "../src/lib/buildInfo.ts";

const lookups = {
  members: [{ id: "usr_1", name: "走查员" }],
  keys: [{ id: "key_1", name: "CI" }],
  resources: [{ id: "tool_1", kind: "tool", name: "示例营销指标" }, { id: "mcp_1", kind: "mcp", name: "ads-mcp" }] as any[],
};
const entry = (action: string, target: string, detail: any = {}, userId = "usr_1") => ({ id: "aud_1", seq: 1, workspaceId: "w", userId, action, target, detail, createdAt: 1 });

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

/** 服务端按 seq 倒序返回：第一页 seq 从 top 往下数 n 条 */
const page = (top: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...entry("resource.create", `t${top - i}`), id: `aud_${top - i}`, seq: top - i }));

test("「加载更多」用 seq 做 before 游标（spec §12.4）：第一页不带游标，之后带上已加载的最早一条的 seq", () => {
  assert.equal(AUDIT_PAGE, 100);
  assert.equal(auditUrl(null), "/audit?limit=100");
  assert.equal(auditUrl(412), "/audit?limit=100&before=412");
  assert.equal(nextCursor(page(250, 100)), 151);
  assert.equal(nextCursor([]), null);
  // 条目里没有可用的 seq 时不翻页：不带游标再请求一次只会拿回第一页，造成重复
  assert.equal(nextCursor([{ ...entry("resource.create", "t1"), seq: undefined as any }]), null);
});

/** 断言是 ready 态并返回收窄后的值 */
function ready(load: AuditLoad) {
  assert.equal(load.status, "ready");
  return load as Extract<AuditLoad, { status: "ready" }>;
}

test("第一页：拿满 100 条才可能还有更早的；不满就是全部", () => {
  assert.deepEqual(firstAuditPage(page(250, 100)), { status: "ready", entries: page(250, 100), hasMore: true, moreError: null });
  assert.equal(ready(firstAuditPage(page(37, 37))).hasMore, false);
  assert.equal(ready(firstAuditPage([])).hasMore, false);
});

test("appendAuditPage：更早的一页接在后面，按 id 去重，清掉局部错误；没有 500 条上限", () => {
  let load: AuditLoad = firstAuditPage(page(600, 100));
  for (let top = 500; top > 0; top -= 100) load = appendAuditPage(load, page(top, 100));
  const all = ready(load);
  assert.equal(all.entries.length, 600);
  assert.deepEqual(all.entries.map((e) => e.seq).slice(0, 3), [600, 599, 598]);
  assert.equal(all.entries.at(-1)!.seq, 1);
  // 最后一页刚好满 100 条：还说不准有没有更早的，再点一次会拿回空页
  assert.equal(all.hasMore, true);
  const end = ready(appendAuditPage(all, []));
  assert.equal(end.hasMore, false);
  assert.equal(end.entries.length, 600);

  // 不满一页：到底了；和已有记录重复的条目（seq 52、51，以及重复出现的 51）不再追加
  const withError: AuditLoad = { ...ready(firstAuditPage(page(150, 100))), moreError: "网络错误" };
  const merged = ready(appendAuditPage(withError, page(52, 52).concat(page(51, 1))));
  assert.equal(merged.entries.length, 150);
  assert.equal(new Set(merged.entries.map((e) => e.id)).size, 150);
  assert.equal(merged.hasMore, false);
  assert.equal(merged.moreError, null);

  // 不是 ready 态时原样返回
  const loading = { status: "loading" as const };
  assert.deepEqual(appendAuditPage(loading, page(10, 10)), loading);
});

test("修复 F1：withMoreError 只在 ready 态生效，保留原有 entries/hasMore，挂上局部错误；withMoreCleared 清掉它", () => {
  const ready = { status: "ready" as const, entries: [entry("resource.create", "t1")], hasMore: true, moreError: null };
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
