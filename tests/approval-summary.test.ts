/**
 * K-07：内置工具的审批卡用人话摘要（src/features/conversation/approvalSummary.ts），原始参数折叠进「查看详情」；
 * 长命令 / 源码默认折叠、等宽、可滚动。不认识的工具不给摘要（审批卡照旧显示参数键值表）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeApproval } from "../src/features/conversation/approvalSummary.ts";
import { ApprovalCard } from "../src/features/conversation/ApprovalCard.tsx";

const noop = async () => {};
const integration = {
  id: "integration_00000000000000000000000000abcdef",
  kind: "integration",
  name: "Google Sheets",
  data: {
    slug: "google-sheets",
    actions: [
      { name: "append_row", title: "追加行", effect: "write", input: { type: "object", properties: { sheet: { type: "string", description: "工作表名" }, values: { type: "array" } } } },
    ],
  },
} as any;

test("bash：主行写人话，不把命令写进标题；命令只在「查看详情」的参数里（UX 审查 #24）", () => {
  const s = summarizeApproval("bash", { command: "npm run build" })!;
  assert.equal(s.title, "在执行环境里执行一条命令");
  assert.deepEqual(s.code, []);
  assert.doesNotMatch(s.title, /npm/);
});

test("bash：多行命令写行数，命令同样不进摘要框（在「查看详情」里）", () => {
  const cmd = "cd /home/user/projects/app\nnpm install\nnpm run build";
  const s = summarizeApproval("bash", { command: cmd })!;
  assert.equal(s.title, "在执行环境里执行一段命令（3 行）");
  assert.deepEqual(s.code, []);
});

test("write：写入文件 路径（N 行），内容默认折叠", () => {
  const content = Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n");
  const s = summarizeApproval("write", { path: "src/main.ts", content })!;
  assert.equal(s.title, "写入文件 src/main.ts（120 行）");
  assert.equal(s.code[0].collapsed, true);
  assert.equal(s.code[0].lines, 120);
});

test("edit：编辑文件 路径（N 处修改），改动以 -/+ 行给出", () => {
  const s = summarizeApproval("edit", { path: "index.html", edits: [{ oldText: "<h1>A</h1>", newText: "<h1>B</h1>" }, { oldText: "x", newText: "y" }] })!;
  assert.equal(s.title, "编辑文件 index.html（2 处修改）");
  assert.match(s.code[0].text, /^- <h1>A<\/h1>\n\+ <h1>B<\/h1>/);
});

test("save_integration：集成名、动作数、认证方式与每个动作读 / 写", () => {
  const s = summarizeApproval("save_integration", {
    name: "Google Sheets",
    slug: "google-sheets",
    baseUrl: "https://sheets.googleapis.com/v4",
    auth: { type: "oauth2", oauth: { authorizeUrl: "https://a", tokenUrl: "https://t", scopes: [], clientId: "x" } },
    credentialScope: "user",
    actions: [
      { name: "read_values", title: "读取单元格", effect: "read", method: "GET", path: "/x" },
      { name: "append_row", title: "追加行", effect: "write", method: "POST", path: "/y" },
      { name: "clear", title: "清空", effect: "write", method: "POST", path: "/z" },
    ],
  })!;
  assert.equal(s.title, "新建集成「Google Sheets」：3 个动作");
  assert.ok(s.facts.some((f) => f.includes("新建的集成是草稿")));
  assert.ok(s.facts.includes("连接到 sheets.googleapis.com"));
  assert.ok(s.facts.includes("每个人用自己的账号授权"));
  assert.ok(s.facts.some((f) => f.includes("读取单元格（只读）") && f.includes("追加行（会修改数据）")));
  const upd = summarizeApproval("save_integration", { id: "integration_1", name: "Google Sheets", actions: [], auth: { type: "none" }, status: "ready" })!;
  assert.equal(upd.title, "更新已有集成「Google Sheets」");
  assert.ok(upd.facts.includes("不需要凭据"));
  // 发布由人在集成详情里点：参数里的 status 不起作用，不再写「标记为可用」
  assert.ok(!upd.facts.some((f) => f.includes("标记为可用")));
});

test("save_integration 更新已有集成：按预览列出新增、删除、改名、修改的动作，被删的动作有人在用时明显提醒", () => {
  const preview = {
    component: "integration_save",
    data: {
      mode: "update",
      name: "Meta 广告",
      current: { id: "integration_1", name: "Meta 广告", status: "ready" },
      added: [{ name: "list_ads", title: "列出广告", method: "GET", path: "/ads", effect: "read" }],
      removed: [{ name: "get_ad_insights", title: "读取广告数据", method: "GET", path: "/insights", effect: "read", users: { agents: ["投放助手"], apps: [], ontologies: ["公共本体"] } }],
      renamed: [{ from: { name: "get_campaigns", title: "读取广告活动", method: "GET", path: "/campaigns", effect: "read" }, to: { name: "list_campaigns", title: "列出广告活动", method: "GET", path: "/campaigns", effect: "read" }, users: { agents: [], apps: ["周报"], ontologies: [] } }],
      changed: [{ name: "get_account", title: "读取账户", method: "GET", path: "/me", effect: "read", fields: ["path", "input"] }],
      unchanged: 2,
    },
    impact: [], editable: [], schema: {}, fields: {}, warnings: [],
  } as any;
  const s = summarizeApproval("save_integration", { id: "integration_1", name: "Meta 广告", slug: "meta-ads", actions: [], auth: { type: "bearer" }, credentialScope: "workspace" }, [], preview)!;
  assert.equal(s.title, "更新已有集成「Meta 广告」");
  assert.ok(s.facts.includes("新增动作：列出广告（只读）"), JSON.stringify(s.facts));
  assert.ok(s.facts.includes("删除动作：读取广告数据（只读）"));
  assert.ok(s.facts.includes("改了动作名：「get_campaigns」→「list_campaigns」"));
  assert.ok(s.facts.includes("修改动作：读取账户（改了地址、参数）"));
  assert.ok(s.facts.includes("其余 2 个动作不变"));
  assert.ok(s.facts.some((f) => f.includes("这个集成已发布")));
  assert.equal(s.warnings?.length, 2);
  assert.match(s.warnings![0], /读取广告数据.*Agent「投放助手」.*本体「公共本体」的数据来源/);
  assert.match(s.warnings![1], /get_campaigns.*list_campaigns.*应用「周报」/);
  // 确认卡：警示框在摘要外面，不收进「查看详情」
  const html = renderToStaticMarkup(h(ApprovalCard, { approval: { actionId: "a1", name: "保存系统集成", tool: "save_integration", args: {}, preview } as any, source: null, label: "保存系统集成", summary: s, timeoutSeconds: 600, canEdit: true, onDecide: noop }));
  assert.match(html, /data-approval-warnings/);
  assert.match(html, /要删除的动作「读取广告数据」还在被使用/);
  // 动作没变：写一句「动作没有变化」
  const same = summarizeApproval("save_integration", { id: "integration_1", name: "Meta 广告", actions: [] }, [], { ...preview, data: { ...preview.data, added: [], removed: [], renamed: [], changed: [], unchanged: 3 } })!;
  assert.ok(same.facts.includes("动作没有变化"));
  assert.equal(same.warnings, undefined);
});

test("publish_app：新应用写名字与「发布后只有你能看到」；给已有应用发布新版本另一句", () => {
  const s = summarizeApproval("publish_app", { path: "/home/user/projects/app/dist", name: "event-signup", description: "活动报名登记表", changes: "第一版" })!;
  assert.equal(s.title, "发布应用「event-signup」");
  assert.ok(s.facts.includes("活动报名登记表"));
  assert.ok(s.facts.includes("这一版：第一版"));
  assert.ok(s.facts.includes("发布后只有你能看到，可以再分享"));
  const again = summarizeApproval("publish_app", { path: "/x", appId: "artifact_1", changes: "改了按钮" })!;
  assert.equal(again.title, "发布应用新版本");
  assert.ok(!again.facts.includes("发布后只有你能看到，可以再分享"));
});

test("run_skill_script / create_skill / test_integration", () => {
  const r = summarizeApproval("run_skill_script", { name: "landing", path: "scripts/check.py", arguments: ["--url", "https://a.example"] })!;
  assert.equal(r.title, "执行技能「landing」的脚本 scripts/check.py");
  assert.ok(r.facts.includes("参数：--url https://a.example"));
  const c = summarizeApproval("create_skill", { source_dir: "/home/user/skills/weekly-report/", replace_existing: true })!;
  assert.equal(c.title, "新建技能「weekly-report」");
  assert.ok(c.facts.includes("覆盖同名技能（保留版本历史）"));
  const ti = summarizeApproval("test_integration", { id: "google-sheets", action: "append_row", input: { sheet: "Sheet1", values: ["a", 1] } }, [integration])!;
  assert.equal(ti.title, "试调用「Google Sheets」的动作「追加行」");
  assert.ok(ti.facts.includes("工作表名：Sheet1"));
  assert.ok(ti.facts.includes('values：["a",1]'));
});

test("系统集成动作：参数用 schema 的 description 当标签", () => {
  const s = summarizeApproval("int_00abcdef_append_row", { sheet: "Sheet1" }, [integration])!;
  assert.equal(s.title, "Google Sheets · 追加行");
  assert.deepEqual(s.facts, ["工作表名：Sheet1"]);
});

test("不认识的工具没有摘要", () => {
  assert.equal(summarizeApproval("tool_abc", { a: 1 }), null);
  assert.equal(summarizeApproval(undefined, { a: 1 }), null);
});

test("ApprovalCard：有摘要时显示人话，原始参数折叠在「查看详情」里，长内容默认折叠、等宽、可滚动；自动允许不变", () => {
  const content = Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n");
  const approval = { actionId: "a1", name: "写入文件", tool: "write", agentId: "ag", args: { path: "src/main.ts", content } };
  const summary = summarizeApproval("write", approval.args)!;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "写入文件", summary, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /写入文件 src\/main\.ts（120 行）/);
  assert.match(html, /查看详情/);
  assert.doesNotMatch(html, /line 119/, "源码默认折叠");
  assert.match(html, /查看内容（120 行）/);
  assert.doesNotMatch(html, />content</, "原始键名默认不展示");
  assert.match(html, /以后自动执行「写入文件」/);
  assert.match(html, /允许执行/);
});

test("ApprovalCard：命令卡主行是人话，命令不在摘要框里，在「查看详情」里（UX 审查 #24）；要怎么改用「不，改成…」交给 Kumi（T 可信与可控，原「附上理由」并进它）", () => {
  const approval = { actionId: "a2", name: "执行命令", tool: "bash", agentId: "ag", args: { command: "npm i\nnpm run build" } };
  const summary = summarizeApproval("bash", approval.args)!;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "执行命令", summary, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /在执行环境里执行一段命令（2 行）/);
  assert.doesNotMatch(html, /npm run build/, "收起时看不到命令");
  assert.match(html, /查看详情/);
  assert.match(html, /不，改成…/);
  assert.doesNotMatch(html, /附上理由/);
  assert.match(html, /data-approval-bar[^>]*flex-col[^>]*@\[36rem\]\/approval:flex-row/, "卡片窄时勾选一行、按钮一行（按卡片宽度）");
  assert.match(html, /@container\/approval/);
});

test("走查 s4b：应用搭建里的构建操作，确认卡默认勾上「这次搭建里不再询问构建命令」、主按钮写「允许构建命令」、不再给「以后自动执行」；提交时带 scope build", async () => {
  const approval = { actionId: "a1", name: "执行命令", tool: "bash", agentId: "k", args: { command: "npm run build" }, buildScope: "app" } as any;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "执行命令", summary: summarizeApproval("bash", approval.args), timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /这次搭建里不再询问构建命令/);
  assert.match(html, /访问外部和发布仍会问/);
  assert.match(html, /data-state="checked"/, "默认勾上");
  assert.match(html, />允许构建命令</);
  assert.doesNotMatch(html, /以后自动执行/);
  const plain = renderToStaticMarkup(h(ApprovalCard, { approval: { ...approval, buildScope: undefined }, source: null, label: "执行命令", summary: null, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.doesNotMatch(plain, /这次搭建里不再询问/);
  const { decideApproval } = await import("../src/features/conversation/flows.ts");
  const posts: [string, any][] = [];
  const deps = { post: async (p: string, b: unknown) => void posts.push([p, b]), dismiss: () => {}, refreshQuietly: () => {}, toastError: () => {} };
  await decideApproval(deps, approval, { approved: true, reason: "", alwaysAllow: false, buildScope: true });
  assert.deepEqual(posts[0], ["/actions/a1/decision", { approved: true, reason: "", scope: "build" }]);
  await decideApproval(deps, { ...approval, buildScope: undefined }, { approved: true, reason: "", alwaysAllow: false, buildScope: true });
  assert.deepEqual(posts[1][1], { approved: true, reason: "" }, "卡片没给这个选项时不带");
});

test("新建场景的确认卡不显示内部标识（复测 P1-3：「标识：meta_review_1014」）", () => {
  const s = summarizeApproval("create_scenario", { name: "[走查] Meta 复盘 1014", slug: "meta_review_1014", description: "复盘 Meta 广告投放效果", uses: ["ad_campaign", "ad_spend_daily"] })!;
  assert.equal(s.title, "新建场景本体「[走查] Meta 复盘 1014」");
  assert.doesNotMatch(JSON.stringify(s), /meta_review_1014|标识/);
  assert.ok(s.facts.includes("引用公共本体的 2 个类型"));
});

test("接入 MCP 的确认卡：同一地址已有连接时写「更新已有 MCP 连接」与原来的名字，不写「新建」（走查 2026-10-15 P2-5）", () => {
  const mcp = { id: "mcp_1", kind: "mcp", name: "DeepWiki", data: { url: "https://mcp.deepwiki.com/mcp", auth: "none" } } as any;
  const same = summarizeApproval("save_mcp", { name: "[走查] DeepWiki 6", url: "https://mcp.deepwiki.com/mcp ", auth: "none" }, [mcp])!;
  assert.equal(same.title, "更新已有 MCP 连接「DeepWiki」（同一地址，不新建、不改名）");
  const fresh = summarizeApproval("save_mcp", { name: "Context7", url: "https://mcp.context7.com/mcp", auth: "none" }, [mcp])!;
  assert.equal(fresh.title, "新建 MCP 连接「Context7」");
  const byId = summarizeApproval("save_mcp", { id: "mcp_1", name: "深度维基", url: "https://mcp.deepwiki.com/mcp", auth: "none" }, [mcp])!;
  assert.equal(byId.title, "更新 MCP 连接「深度维基」");
});

test("恢复自动规则：按钮写「继续运行」的恢复（en Resume / ja 再開），不是回收站的 Restore", async () => {
  const { setLocaleInPlace: setLocale } = await import("../src/lib/i18n.ts");
  try {
    setLocale("en");
    assert.equal(summarizeApproval("pause_rule", { resume: true, title: "Low ROAS" })!.confirm, "Resume");
    setLocale("ja");
    assert.equal(summarizeApproval("pause_rule", { resume: true, title: "Low ROAS" })!.confirm, "再開");
  } finally {
    setLocale("zh");
  }
});
