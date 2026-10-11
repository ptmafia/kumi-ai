import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLeaveGuards, createLeavePass, setLeaveGuard, type Leave } from "../src/app/leaveGuard.ts";
import { ConfirmDialogBody } from "../src/components/ConfirmDialog.tsx";
import { leaveBlocked, requestCloseAction, resolveConfirm } from "../src/components/discardGuardState.ts";
import { adoptsLatest, drawerSubject, remoteChange, remoteChangeText, remoteSaveReason, saveRequest } from "../src/components/remoteChangeState.ts";
import { FilterChips } from "../src/components/FilterChips.tsx";
import { FormRow, SwitchRow } from "../src/components/FormRow.tsx";
import { PermissionNote } from "../src/components/PermissionNote.tsx";
import { readOnlyGuard } from "../src/components/readOnly.ts";
import { AlertDialog } from "../src/components/ui/alert-dialog.tsx";
import { EmptyState } from "../src/components/EmptyState.tsx";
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
  const withInt = [...all, res("a4", "agent", { integrationIds: ["i1"] }, "丙")];
  assert.deepEqual(agentsUsing({ id: "i1", kind: "integration" }, withInt).map((a) => a.name), ["丙"]);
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

// 修复第 1 轮 F1：blockedReason 要并入对话框描述，读屏才能听到（不是脱节的独立 <p>）。
// ConfirmDialog 本体没法用 renderToStaticMarkup 测：它套的 AlertDialogContent 经 radix-ui 的
// Portal 渲染，Portal 只在客户端 useLayoutEffect 标记挂载后才有内容，Fizz 服务端渲染没有 document，
// 恒定输出空字符串（本仓库没有任何测试渲染 AlertDialog / Dialog、也没有 jsdom，就是这个原因）。
// ConfirmDialogBody 是拆出来的、不经过 Portal 的正文部分，直接渲染它测的是真实 DOM。
test("ConfirmDialog：blockedReason 并入 AlertDialogDescription（F1）——和描述同一个容器，读屏能听到；原因单独成段", () => {
  const html = renderToStaticMarkup(
    h(
      AlertDialog,
      { open: true },
      h(ConfirmDialogBody, {
        title: "删除工具",
        description: "删除后不可恢复。",
        blockedReason: "「甲」「乙」还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。",
        cancelLabel: "留下",
        confirmLabel: "删除",
        tone: "danger",
        busy: false,
        onConfirmClick() {},
      }),
    ),
  );
  // description 与 blockedReason 落在同一个 data-slot="alert-dialog-description" 容器里——
  // Radix 的 aria-describedby 自动指向这个容器的 id，两段文字都在读屏的描述范围内
  const desc = html.match(/<div[^>]*data-slot="alert-dialog-description"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(desc, "找不到 description 容器");
  assert.match(desc[1], /<p[^>]*>删除后不可恢复。<\/p>/, "描述在前");
  assert.match(desc[1], /<p[^>]*>「甲」「乙」还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。<\/p>/, "原因单独成段，不是拼在描述文字里");
  // cancelLabel 继续生效（M2 终审加的 prop）
  assert.match(html, />留下<\/button>/);
  // 有 blockedReason 时确认按钮禁用
  assert.match(html, /disabled=""[^>]*>删除</);
});

test("ConfirmDialog：没有 blockedReason 时，描述容器只有描述本身，确认按钮不禁用", () => {
  const html = renderToStaticMarkup(
    h(
      AlertDialog,
      { open: true },
      h(ConfirmDialogBody, {
        title: "删除工具",
        description: "删除后不可恢复。",
        cancelLabel: "取消",
        confirmLabel: "删除",
        tone: "danger",
        busy: false,
        onConfirmClick() {},
      }),
    ),
  );
  const desc = html.match(/<div[^>]*data-slot="alert-dialog-description"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(desc);
  assert.match(desc[1], /删除后不可恢复。/);
  assert.doesNotMatch(desc[1], /还在使用它/);
  assert.doesNotMatch(html, /\sdisabled=""[^>]*>删除</);
});

// 修复第 1 轮 F2：requestCloseAction / resolveConfirm 是从 useDiscardGuard 抽出来的纯函数，
// 下面两条测的是真实导入的产品代码，不是测试里自己写的替身。
test("requestCloseAction：active 时要弹确认框，不 active 时直接丢弃（F2）", () => {
  assert.deepEqual(requestCloseAction(true), { kind: "close" });
  assert.equal(requestCloseAction(false), "discard-now");
});

test("resolveConfirm：route 用 pass.leave 放行、不调用 onDiscard；close 调用 onDiscard、不碰 pass（F2）", () => {
  let leaveCalls = 0;
  let hops = 0;
  let discardCalls = 0;
  const pass = { leave: (leave: Leave) => { leaveCalls++; leave(); } };

  resolveConfirm({ kind: "route", leave: () => hops++ }, { pass, onDiscard: () => discardCalls++ });
  assert.equal(leaveCalls, 1, "route 用 pass.leave 放行");
  assert.equal(hops, 1, "leave() 被真正执行了一次（比如改地址）");
  assert.equal(discardCalls, 0, "route 不调用 onDiscard：页面卸载后草稿自然就没了");

  leaveCalls = 0;
  discardCalls = 0;
  resolveConfirm({ kind: "close" }, { pass, onDiscard: () => discardCalls++ });
  assert.equal(discardCalls, 1, "close 调用 onDiscard 一次，这就是关闭动作本身");
  assert.equal(leaveCalls, 0, "close 不碰 pass/leaveGuard");
});

// useDiscardGuard 注册给 leaveGuard 的 isBlocking 就是 leaveBlocked（终审 I2：原来这里手写了一份替身，钩子改坏了也测不出）。
// 真正的 React 交互（后退、✕ 的确认框）由浏览器走查的"连接-抽屉离开确认"一步覆盖，本仓库的 node:test 没有 hook 渲染器。
test("leaveBlocked（useDiscardGuard 的 isBlocking）：先用掉一次性放行，放行只对紧接着一次检查有效；没有未保存的内容时不拦", () => {
  const g = createLeaveGuards();
  const pass = createLeavePass();
  let active = true;
  let asked = null as Leave | null;
  g.set({ isBlocking: () => leaveBlocked(pass, active), ask: (leave) => (asked = leave) });
  let hops = 0;
  g.request(() => {
    hops++;
    assert.equal(g.isBlocked(), false, "确认后紧接着的那次检查（比如真正的 hashchange）放行");
  });
  assert.equal(hops, 0, "有未保存内容时先拦下这次路由跳转");
  assert.ok(asked, "拦下时记下了这次 leave，供确认后使用");
  pass.leave(asked!);
  assert.equal(hops, 1, "leave() 被真正执行了一次（比如改地址）");
  assert.equal(g.isBlocked(), true, "放行只用一次：下一次离开照样要确认");
  active = false;
  assert.equal(g.isBlocked(), false, "没有未保存的内容（或已 release）时不拦");
  // 不拦的那次检查也要把放行用掉，否则它会留给下一次真正该拦的离开（写成 active && !pass.consume() 就会漏掉这一步）
  pass.leave(() => {});
  assert.equal(leaveBlocked(pass, false), false);
  assert.equal(leaveBlocked(pass, true), true, "放行已经在上一次检查里用掉了");
});

test("约定：Agent 编辑器目录里不用 useDiscardGuard（leaveGuard 只有一个注册位置，编辑器在挂载时常驻注册，裁定 M3-24）", () => {
  const dir = new URL("../src/features/agents/", import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 0, "找不到 src/features/agents 下的文件");
  const bad = files.filter((f) => readFileSync(new URL(f, dir), "utf8").includes("useDiscardGuard"));
  assert.deepEqual(bad, []);
});

test("页顶权限说明只有一种写法：写着「你是查看者」的页面一律用 PermissionNote，不再手写 role=\"note\"（spec §2 成功标准 5，M3 验收）", () => {
  const dir = new URL("../src/features/", import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx"));
  const viewerNotes = files.filter((f) => /你是查看者：|你是\{/.test(readFileSync(new URL(f, dir), "utf8")));
  assert.ok(viewerNotes.length >= 5, `找到的权限说明太少：${viewerNotes.join(", ")}`);
  const handRolled = viewerNotes.filter((f) => /role="note"/.test(readFileSync(new URL(f, dir), "utf8")));
  assert.deepEqual(handRolled, []);
});

test("remoteChange：抽屉打开后这条资源在别处被删除 / 被修改（终审 I1、M1）；新建还没保存过的不算", () => {
  const v1 = { updatedAt: 100 };
  const seen = new Set([100]);
  assert.equal(remoteChange(null, null, new Set()), null, "新建：从来没见过这条资源，resource 为 null 不是被删除");
  assert.equal(remoteChange(v1, v1, seen), null, "还是打开时那一版");
  assert.equal(remoteChange(v1, null, seen), "deleted", "见过它，最新的 bootstrap 里没有了");
  assert.equal(remoteChange(v1, { updatedAt: 200 }, seen), "modified", "updatedAt 不是这个抽屉处理过的");
  assert.equal(remoteChange(v1, { updatedAt: 200 }, new Set([100, 200])), null, "自己保存出来的版本（先记进 seen）不算别处的修改");
  assert.equal(remoteChange(v1, { updatedAt: 100 }, new Set([100, 200])), null, "自己保存后、刷新落地前：最新的还是旧版本，也不算");
});

test("adoptsLatest：没有未保存的改动时直接换成别处的新版本；有改动才提示并在保存前确认", () => {
  assert.equal(adoptsLatest("modified", false), true);
  assert.equal(adoptsLatest("modified", true), false);
  assert.equal(adoptsLatest("deleted", false), false, "被删除了不换：表单内容要留着");
  assert.equal(adoptsLatest(null, false), false);
});

test("drawerSubject / saveRequest：新建保存后刷新失败，最新的 bootstrap 里还没有这一条，再保存也要 PUT 到刚建出来的那条（复审 N1）", () => {
  const created = { id: "mcp_new", updatedAt: 5 };
  // 刷新失败：父组件按 id 找不到，latest 是 null；抽屉自己记着 POST 返回的那一条
  assert.deepEqual(saveRequest(drawerSubject(null, created)), { method: "PUT", path: "/resources/mcp_new" }, "不能再 POST 出第二条同名资源");
  assert.deepEqual(saveRequest(drawerSubject(null, null)), { method: "POST", path: "/resources" }, "真正的新建");
  // 刷新成功后以最新的那一份为准
  const latest = { id: "mcp_new", updatedAt: 9 };
  assert.equal(drawerSubject(latest, created), latest);
  assert.deepEqual(saveRequest(drawerSubject(latest, null)), { method: "PUT", path: "/resources/mcp_new" });
});

test("remoteSaveReason / remoteChangeText：禁用原因和横幅文字，三类抽屉同一套（终审 I1、M1，写法照记忆抽屉）", () => {
  assert.equal(remoteSaveReason("连接", { change: "deleted", hasResource: false, dirty: true }), "这条连接已被删除，无法保存");
  assert.equal(remoteSaveReason("连接", { change: null, hasResource: true, dirty: false }), "没有需要保存的更改");
  assert.equal(remoteSaveReason("连接", { change: "modified", hasResource: true, dirty: true }), null, "别处改过也能保存（保存前确认覆盖）");
  assert.equal(remoteSaveReason("连接", { change: null, hasResource: false, dirty: false }), null, "新建：交给字段校验");
  assert.equal(remoteChangeText("模型连接", "deleted"), "这条模型连接已在别处被删除。表单里的内容还在，但已经无法保存。");
  assert.equal(remoteChangeText("连接", "modified"), "这条连接在你打开之后被修改过。保存会覆盖别处的修改，保存前会再确认一次。");
  assert.equal(remoteChangeText("连接", null), null);
});

// 终审遗留 2：设置各子页和资产库的内容区是 flex 列，EmptyState 默认的 flex-1 会把空状态撑到整页垂直居中；
// 连接页的 Tab 内容不是 flex 容器，空状态靠上。列表类页面在调用处传 flex-none，与连接页一致（ui/empty.tsx 的 flex-1 不动：
// 会话页、首页等依赖它居中）
test("EmptyState 传 className=\"flex-none\" 时盖掉默认的 flex-1（tailwind-merge 去重），不再撑满剩余高度", () => {
  const html = renderToStaticMarkup(h(EmptyState, { title: "还没有 API Key", className: "flex-none" }));
  const cls = /<div data-slot="empty" class="([^"]*)"/.exec(html)?.[1] ?? "";
  assert.match(cls, /\bflex-none\b/);
  assert.doesNotMatch(cls, /\bflex-1\b/);
});

test("列表类页面（设置各子页、资产库）的空状态一律靠上：每处 <EmptyState 都带 className=\"flex-none\"（终审遗留 2）", () => {
  const files = [
    "settings/providers/ProvidersPage.tsx",
    "settings/apiKeys/ApiKeysPage.tsx",
    "settings/audit/AuditPage.tsx",
    "settings/members/MembersPage.tsx",
    "assets/AssetsPage.tsx",
  ];
  for (const f of files) {
    const src = readFileSync(new URL(`../src/features/${f}`, import.meta.url), "utf8");
    const uses = src.match(/<EmptyState\b[^>]*?(?:\/>|>)/gs) ?? [];
    assert.ok(uses.length > 0, `${f} 里找不到 EmptyState`);
    for (const u of uses) assert.match(u, /className="flex-none"/, `${f}：${u.slice(0, 60)}`);
  }
});

// 终审建议 4：M3-24 的约定（同一时间只有一个注册位置）的长期保险——覆盖一个还没注销的守卫时提醒一句。
// 只在开发构建里打（import.meta.env.DEV）；node 测试里 import.meta.env 是 undefined，不能因此报错
test("leaveGuard.set 覆盖一个还没注销的守卫时调用 onOverride；先注销再注册、注册同一个都不算", () => {
  const warned: string[] = [];
  const g = createLeaveGuards((m) => warned.push(m));
  const a = { isBlocking: () => true, ask() {} };
  const b = { isBlocking: () => true, ask() {} };
  const offA = g.set(a);
  assert.equal(warned.length, 0);
  const offB = g.set(b);
  assert.equal(warned.length, 1, "a 还没注销就注册 b：提醒一次");
  assert.match(warned[0], /M3-24/);
  offA();
  offB();
  g.set(a);
  assert.equal(warned.length, 1, "b 注销之后再注册 a：不提醒");
  g.set(a);
  assert.equal(warned.length, 1, "同一个守卫再注册一次（effect 重跑）：不提醒");
});

test("leaveGuard 的单例在 node 里（import.meta.env 为 undefined）可以安全使用，不打提醒", () => {
  const original = console.warn;
  const calls: unknown[] = [];
  console.warn = (...args: unknown[]) => void calls.push(args);
  try {
    const off1 = setLeaveGuard({ isBlocking: () => false, ask() {} });
    const off2 = setLeaveGuard({ isBlocking: () => false, ask() {} });
    off2();
    off1();
  } finally {
    console.warn = original;
  }
  assert.deepEqual(calls, []);
});

test("ConfirmDialog：描述是列表等块级内容时不套在 <p> 里（走查 8：同意书的 <ul> 在 <p> 里，React 报 <p> cannot contain a nested <ul>）", () => {
  const html = renderToStaticMarkup(
    h(
      AlertDialog,
      { open: true },
      h(ConfirmDialogBody, {
        title: "同意保存？",
        description: h("ul", null, h("li", null, "含个人信息的列：邮箱")),
        cancelLabel: "取消",
        confirmLabel: "同意",
        tone: "primary",
        busy: false,
        onConfirmClick() {},
      }),
    ),
  );
  assert.doesNotMatch(html, /<p[^>]*>\s*<ul/, html);
  assert.match(html, /<ul><li>含个人信息的列：邮箱<\/li><\/ul>/);
});
