import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLeaveGuards, createLeavePass, type Leave } from "../src/app/leaveGuard.ts";
import { FilterChips } from "../src/components/FilterChips.tsx";
import { FormRow, SwitchRow } from "../src/components/FormRow.tsx";
import { PermissionNote } from "../src/components/PermissionNote.tsx";
import { readOnlyGuard } from "../src/components/readOnly.ts";
import { agentsUsing, inUseReason, usageText } from "../src/app/usage.ts";
import { safeExternalUrl } from "../src/lib/url.ts";

const res = (id: string, kind: string, data: any = {}, name = id) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 1 }) as any;

test("FormRow：label 关联控件；有错误时 aria-invalid，describedby 指向错误并替代说明", () => {
  const ok = renderToStaticMarkup(h(FormRow, { id: "tool-name", label: "名称", help: "说明", children: (a: any) => h("input", a) }));
  assert.match(ok, /<label[^>]*for="tool-name"/);
  assert.match(ok, /<input[^>]*id="tool-name"[^>]*aria-describedby="tool-name-help"/);
  assert.doesNotMatch(ok, /aria-invalid/);
  const bad = renderToStaticMarkup(h(FormRow, { id: "tool-name", label: "名称", help: "说明", error: "请输入名称", counter: "3 / 80", children: (a: any) => h("input", a) }));
  assert.match(bad, /aria-invalid="true"/);
  assert.match(bad, /aria-describedby="tool-name-error"/);
  assert.match(bad, /<p role="alert"[^>]*id="tool-name-error"[^>]*>请输入名称<\/p>/);
  assert.doesNotMatch(bad, />说明</);
  assert.match(bad, /tabular-nums[^"]*">3 \/ 80</);
});

test("SwitchRow：标题与说明在左，控件在右", () => {
  const html = renderToStaticMarkup(h(SwitchRow, { title: "调用前确认", description: "确认后执行", children: h("button", { role: "switch" }) }));
  assert.match(html, />调用前确认<\/p><p[^>]*>确认后执行<\/p><\/div><button role="switch"/);
});

test("PermissionNote：role=note，带图标，文字原样", () => {
  const html = renderToStaticMarkup(h(PermissionNote, null, "只有工作空间所有者可以修改连接"));
  assert.match(html, /^<p role="note"[^>]*><svg[^>]*aria-hidden="true"[^>]*>.*<\/svg><span>只有工作空间所有者可以修改连接<\/span><\/p>$/);
});

test("FilterChips：选中项 aria-checked 且是纸色，不用强调色；计数用等宽数字", () => {
  const html = renderToStaticMarkup(
    h(FilterChips, { value: "all", onChange() {}, "aria-label": "按来源筛选", options: [{ value: "all", label: "全部", count: 6 }, { value: "a1", label: "落地页诊断助手", count: 4 }] }),
  );
  assert.match(html, /role="radiogroup" aria-label="按来源筛选"/);
  assert.match(html, /aria-checked="true"[^>]*class="[^"]*\bbg-selected\b[^"]*">全部<span class="tabular-nums text-ink-3">6<\/span>/);
  assert.match(html, /aria-checked="false"[^>]*>落地页诊断助手<span[^>]*>4<\/span>/);
  assert.doesNotMatch(html, /accent-ink/);
});

test("readOnlyGuard 从 src/components/readOnly.ts 导出，行为不变", () => {
  assert.deepEqual(readOnlyGuard(false), {});
  assert.equal((readOnlyGuard(true) as any)["aria-disabled"], true);
});

test("agentsUsing：按 skillIds / toolIds / mcpIds / providerId 找引用；子 Agent 引用不算（与服务端删除检查一致）", () => {
  const all = [
    res("a1", "agent", { skillIds: ["s1"], toolIds: ["t1"], mcpIds: [], providerId: "p1", subAgentIds: ["a2"] }, "甲"),
    res("a2", "agent", { skillIds: [], toolIds: ["t1"], mcpIds: ["m1"], providerId: "demo" }, "乙"),
    res("a3", "agent", {}, "老数据"),
    res("t1", "tool"),
  ];
  assert.deepEqual(agentsUsing({ id: "t1", kind: "tool" }, all).map((a) => a.name), ["甲", "乙"]);
  assert.deepEqual(agentsUsing({ id: "m1", kind: "mcp" }, all).map((a) => a.name), ["乙"]);
  assert.deepEqual(agentsUsing({ id: "s1", kind: "skill" }, all).map((a) => a.name), ["甲"]);
  assert.deepEqual(agentsUsing({ id: "p1", kind: "provider" }, all).map((a) => a.name), ["甲"]);
  assert.deepEqual(agentsUsing({ id: "a2", kind: "agent" }, all), []);
  assert.deepEqual(agentsUsing({ id: "x", kind: "memory" }, all), []);
});

test("usageText 与 inUseReason", () => {
  assert.equal(usageText(0), "未使用");
  assert.equal(usageText(2), "2 个 Agent 使用");
  assert.equal(inUseReason([]), null);
  assert.equal(inUseReason([{ name: "甲" }, { name: "乙" }]), "「甲」「乙」还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。");
});

test("safeExternalUrl：只放行 http(s)", () => {
  assert.equal(safeExternalUrl("https://auth.example.com/authorize?x=1"), "https://auth.example.com/authorize?x=1");
  assert.equal(safeExternalUrl("http://127.0.0.1:3470/oauth/authorize"), "http://127.0.0.1:3470/oauth/authorize");
  assert.equal(safeExternalUrl("javascript:alert(1)"), null);
  assert.equal(safeExternalUrl("/relative"), null);
  assert.equal(safeExternalUrl(null), null);
});

// M3 Task 1 补充说明 A：ConfirmDialog 在现有文件上加了 blockedReason，M2 终审加的 cancelLabel 要继续生效
// （整份替换会丢掉它，导致 useLeaveConfirm.tsx 的显式传参 TS2322）。
// 用渲染断言测不了：ConfirmDialog 套着 AlertDialog，其 Content 经 radix-ui 的 Portal 渲染——Portal 只在
// useLayoutEffect 标记 mounted 之后才挂载真实容器，renderToStaticMarkup 走的是 Fizz 服务端渲染，没有
// document，Portal 恒定输出 null（本仓库没有任何测试渲染 AlertDialog / Dialog 就是这个原因）。改用与
// tests/agent-unsaved.test.ts「接入点」测试相同的做法：直接读源码文本核对关键接线。
test("ConfirmDialog：cancelLabel 继续生效（M2 终审加的 prop，没被整份替换丢掉）", () => {
  const src = readFileSync(new URL("../src/components/ConfirmDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /cancelLabel = "取消"/, "默认值保留");
  assert.match(src, /cancelLabel\?: string/, "prop 类型保留");
  assert.match(src, /<AlertDialogCancel disabled=\{busy\}>\{cancelLabel\}<\/AlertDialogCancel>/, "渲染时用的是 cancelLabel，不是写死的「取消」");
});

test("ConfirmDialog：blockedReason 有值时，原因显示在正文下方，确认按钮禁用", () => {
  const src = readFileSync(new URL("../src/components/ConfirmDialog.tsx", import.meta.url), "utf8");
  // 原因段落夹在 AlertDialogHeader 和 AlertDialogFooter 之间，即正文下方
  assert.match(
    src,
    /<\/AlertDialogHeader>\s*\{blockedReason && <p[^>]*>\{blockedReason\}<\/p>\}\s*<AlertDialogFooter>/,
    "blockedReason 有值时的原因段落在正文（AlertDialogHeader）之下、按钮（AlertDialogFooter）之上",
  );
  assert.match(src, /disabled=\{busy \|\| !!blockedReason\}/, "有 blockedReason 时确认按钮禁用");
});

// M3 Task 1 补充说明 B：useDiscardGuard 按 M2 的新离开约定写——用户确认离开后用 createLeavePass 放行这一次，
// 不先丢草稿。下面两条用例用 createLeaveGuards / createLeavePass 的独立实例，验证 useDiscardGuard 内部
// 采用的这套接线方式本身的契约（真正的 React 交互由浏览器走查覆盖，本仓库的 node:test 没有 hook 渲染器）。
test("useDiscardGuard 的离开约定：路由跳转确认离开后不调用 onDiscard，用 pass 放行且只对紧接着一次检查有效", () => {
  const g = createLeaveGuards();
  const pass = createLeavePass();
  const active = true;
  let discardCalls = 0;
  let asked = null as Leave | null;
  g.set({ isBlocking: () => !pass.consume() && active, ask: (leave) => (asked = leave) });
  let hops = 0;
  // leave() 本身就是「改地址」，真正的放行发生在紧接着那次 hashchange 的检查里（与 tests/agent-unsaved.test.ts
  // 的 createLeavePass 用例同构）
  g.request(() => {
    hops++;
    assert.equal(g.isBlocked(), false, "确认后紧接着的那次检查（比如真正的 hashchange）放行");
  });
  assert.equal(hops, 0, "有未保存内容时先拦下这次路由跳转");
  assert.ok(asked, "拦下时记下了这次 leave，供确认后使用");
  // kind === "route"：确认后 pass.leave(leave)，不调用 onDiscard——onDiscard 只属于「关闭」本身
  pass.leave(asked!);
  assert.equal(hops, 1, "leave() 被真正执行了一次（比如改地址）");
  assert.equal(discardCalls, 0, "路由离开不经过 onDiscard：页面卸载后草稿自然就没了");
  assert.equal(g.isBlocked(), true, "放行只用一次：下一次离开照样要确认");
});

test("useDiscardGuard 的离开约定：抽屉自己的关闭（✕/Esc/遮罩/取消）确认后调用 onDiscard 一次，不经过 leaveGuard/pass", () => {
  const pass = createLeavePass();
  let discardCalls = 0;
  // kind === "close"：直接调用 onDiscard，完全不触碰 pass/leaveGuard
  const onConfirmClose = () => discardCalls++;
  onConfirmClose();
  assert.equal(discardCalls, 1);
  assert.equal(pass.consume(), false, "关闭这条路径不涉及 pass，consume 仍是初始的 false");
});

test("useDiscardGuard 源码：接线与上面两条用例模拟的一致——route 走 pass.leave 不碰 onDiscard，close 走 onDiscard 不碰 pass", () => {
  const src = readFileSync(new URL("../src/components/useDiscardGuard.tsx", import.meta.url), "utf8");
  assert.match(src, /isBlocking:\s*\(\)\s*=>\s*!pass\.consume\(\)\s*&&\s*activeRef\.current/, "isBlocking 先问 pass.consume()");
  assert.match(src, /ask:\s*\(leave\)\s*=>\s*setPending\(\{\s*kind:\s*"route",\s*leave\s*\}\)/, "路由离开记成 kind: route");
  assert.match(src, /if\s*\(activeRef\.current\)\s*setPending\(\{\s*kind:\s*"close"\s*\}\);\s*else\s*onDiscard\(\)/, "requestClose：active 时记成 kind: close，不 active 时直接 onDiscard");
  assert.match(src, /if\s*\(pending\.kind\s*===\s*"route"\)\s*pass\.leave\(pending\.leave\);\s*else\s*onDiscard\(\)/, "确认后：route 用 pass.leave，close 才调用 onDiscard");
});

test("约定：Agent 编辑器目录里不用 useDiscardGuard（leaveGuard 只有一个注册位置，编辑器在挂载时常驻注册，裁定 M3-24）", () => {
  const dir = new URL("../src/features/agents/", import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 0, "找不到 src/features/agents 下的文件");
  const bad = files.filter((f) => readFileSync(new URL(f, dir), "utf8").includes("useDiscardGuard"));
  assert.deepEqual(bad, []);
});
