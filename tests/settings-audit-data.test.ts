import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  AUDIT_ACTION_LABEL,
  AUDIT_PAGE,
  appendAuditPage,
  auditActionLabel,
  auditActor,
  auditExportUrl,
  auditRange,
  auditTarget,
  auditTime,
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

test("AUDIT_ACTION_LABEL：server/ 里每一处 audit(ctx, \"…\") 的动作代码都有可读标签（日文评审第 5 条）；带细节的说得更具体；旧代码也有人话、认不出的写「其他操作」", () => {
  const codes = new Set<string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(".ts"))
        for (const m of readFileSync(p, "utf8").matchAll(/audit\(\s*\w+,\s*(?:purge \? )?"([a-z.]+)"(?:\s*:\s*"([a-z.]+)")?/g)) {
          codes.add(m[1]);
          if (m[2]) codes.add(m[2]);
        }
    }
  };
  walk(new URL("../server", import.meta.url).pathname);
  codes.add("resource.create").add("resource.update"); // server/api.ts 里按方法二选一
  assert.ok(codes.size >= 30, `只找到 ${codes.size} 个动作代码`);
  for (const c of codes) assert.ok(AUDIT_ACTION_LABEL[c], `动作 ${c} 没有标签`);
  assert.equal(AUDIT_ACTION_LABEL["asset.message.save"], "把消息存到资产库");
  assert.equal(auditActionLabel("asset.link.create", { audience: "public" }), "创建公开链接");
  assert.equal(auditActionLabel("settings.sharing", { publicLinks: false }), "关闭公开链接");
  // 稳定性反馈 M26：旧版本写下的动作代码（settings.update 执行环境设置、app.share 应用分享）也写人话；认不出的不露代码，写「其他操作」（代码在悬停提示里）
  assert.equal(auditActionLabel("settings.update"), "修改执行环境设置");
  assert.equal(auditActionLabel("app.share"), "修改应用的分享设置");
  assert.equal(auditActionLabel("future.thing"), "其他操作");
});

test("auditTime：完整时间精确到秒；auditRange：结束日包含当天；auditUrl / auditExportUrl 带上筛选", () => {
  assert.equal(auditTime(new Date(2026, 9, 7, 16, 25, 3).getTime()), "2026/10/07 16:25:03");
  const r = auditRange("2026-10-01", "2026-10-07");
  assert.equal(r.from, new Date(2026, 9, 1).getTime());
  assert.equal(r.to, new Date(2026, 9, 8).getTime());
  assert.deepEqual(auditRange("", "bad"), {});
  assert.equal(auditUrl(null, { actor: "usr_1", action: "asset.share" }), "/audit?limit=100&actor=usr_1&action=asset.share");
  assert.equal(auditExportUrl({ from: 5 }, "Asia/Tokyo"), "/audit/export.csv?from=5&tz=Asia%2FTokyo");
});

test("服务端补的名字优先：已移出的成员、已删除的资产也显示名字", () => {
  assert.deepEqual(auditActor("usr_gone", lookups, "离职的人"), { text: "离职的人", mono: false });
  assert.deepEqual(auditTarget({ ...entry("asset.share", "pg_1"), targetName: "周报", targetKind: "page" }, lookups), { text: "页面「周报」", mono: false });
  assert.deepEqual(auditTarget({ ...entry("member.remove", "usr_gone"), targetName: "离职的人" }, lookups), { text: "离职的人", mono: false });
  assert.deepEqual(auditTarget(entry("member.invite", "inv_1", { email: "a@x.com", role: "viewer" }), lookups), { text: "a@x.com（查看者）", mono: false });
  assert.deepEqual(auditTarget(entry("settings.sharing", "ws_1", { publicLinks: true }), lookups), { text: "分享设置", mono: false });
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

test("DataPage：运行时版本只给平台管理员看，标签不出现内部组件名；版本来自构建注入，node 里没有注入时显示「未知」", () => {
  assert.equal(PI_CORE_VERSION, "未知");
  const html = renderToStaticMarkup(
    h(DataPage, { data: { workspace: { id: "w", name: "Martech 工作空间", role: "viewer" }, settings: { sandboxReady: false, allowPrivateIntegrations: false, storage: { database: "postgres", retentionDays: 30 } }, isPlatformAdmin: false } as any }),
  );
  // 普通成员（含工作空间所有者）不显示运行时版本这一行
  // 「运行时版本」这一行（数据处理说明里「Kumi 运行时，…」是普通句子，不算）
  assert.doesNotMatch(html, /Pi Core|运行时版本/);
  const owner = renderToStaticMarkup(
    h(DataPage, { data: { workspace: { id: "w", name: "W", role: "owner" }, settings: {}, isPlatformAdmin: false } as any }),
  );
  assert.doesNotMatch(owner, /Pi Core|运行时版本/);
  assert.match(html, />查看者</);
  // 数据库类型只给平台管理员看（走查 K-48）
  assert.doesNotMatch(html, /PostgreSQL/);
  // 普通成员看到数据处理说明（保留天数来自服务端），看不到自建部署的说明（.env、data 目录）
  assert.match(html, /数据处理说明/);
  assert.match(html, /运行结束 30 天后删除/);
  assert.doesNotMatch(html, /\.env|ALLOW_PRIVATE_INTEGRATIONS|DEPLOY\.md/);
  const admin = renderToStaticMarkup(
    h(DataPage, { data: { workspace: { id: "w", name: "W", role: "owner" }, settings: { allowPrivateIntegrations: false }, isPlatformAdmin: true } as any }),
  );
  assert.match(admin, />运行时版本<\/dt><dd[^>]*>未知</);
  assert.doesNotMatch(admin, /Pi Core/);
  assert.match(admin, />未开启</);
  assert.match(admin, /ALLOW_PRIVATE_INTEGRATIONS/);
  assert.match(admin, />SQLite</, "旧服务端没有 storage 时按 SQLite 说");
});

test("auditTarget：评估任务不露出 evrun_ ID；评判模型设置写成「评判模型」；评估集用服务端补的名字", () => {
  assert.deepEqual(auditTarget(entry("eval.run.start", "evrun_abc", { kind: "records", agentId: "a1", total: 2 }), lookups), { text: "评估任务", mono: false });
  assert.deepEqual(auditTarget(entry("eval.run.delete", "evrun_abc"), lookups), { text: "评估任务", mono: false });
  assert.deepEqual(auditTarget(entry("eval.settings", "ws_1", { providerId: "p1" }), lookups), { text: "评判模型", mono: false });
  assert.deepEqual(auditTarget({ ...entry("eval.set.create", "es_1", { cases: 0 }), targetName: "客服回归", targetKind: "evalset" }, lookups), { text: "评估集「客服回归」", mono: false });
});

test("auditTarget：资源操作优先用服务端从资产表补的类型（页面），与资产操作的叫法一致", () => {
  assert.deepEqual(auditTarget({ ...entry("resource.create", "art_1", { kind: "artifact", name: "季度报告" }), targetName: "季度报告", targetKind: "page" }, lookups), { text: "页面「季度报告」", mono: false });
});
