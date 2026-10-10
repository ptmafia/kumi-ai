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

test("bash：短命令直接写进一句话，不再给代码块", () => {
  const s = summarizeApproval("bash", { command: "npm run build" })!;
  assert.equal(s.title, "在执行环境里执行命令：npm run build");
  assert.deepEqual(s.code, []);
});

test("bash：多行 / 很长的命令写行数，命令放进默认折叠的代码块", () => {
  const cmd = "cd /home/user/projects/app\nnpm install\nnpm run build";
  const s = summarizeApproval("bash", { command: cmd })!;
  assert.equal(s.title, "在执行环境里执行命令（3 行）");
  assert.equal(s.code.length, 1);
  assert.equal(s.code[0].text, cmd);
  assert.equal(s.code[0].collapsed, false, "3 行以内不折叠");
  const long = summarizeApproval("bash", { command: Array.from({ length: 12 }, (_, i) => `echo ${i}`).join("\n") })!;
  assert.equal(long.code[0].collapsed, true);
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
  assert.equal(s.title, "保存系统集成「Google Sheets」：3 个动作");
  assert.ok(s.facts.includes("连接到 sheets.googleapis.com"));
  assert.ok(s.facts.includes("每个人用自己的账号授权"));
  assert.ok(s.facts.some((f) => f.includes("读取单元格（只读）") && f.includes("追加行（会修改数据）")));
  const upd = summarizeApproval("save_integration", { id: "integration_1", name: "Google Sheets", actions: [], auth: { type: "none" }, status: "ready" })!;
  assert.equal(upd.title, "更新系统集成「Google Sheets」：0 个动作");
  assert.ok(upd.facts.includes("不需要凭据"));
  assert.ok(upd.facts.includes("标记为可用，Agent 可以使用"));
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
  assert.equal(c.title, "创建技能「weekly-report」");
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
  assert.match(html, /以后自动允许「写入文件」/);
  assert.match(html, /允许执行/);
});

test("ApprovalCard：短命令代码块直接展开，等宽、可横向滚动", () => {
  const approval = { actionId: "a2", name: "执行命令", tool: "bash", agentId: "ag", args: { command: "npm i\nnpm run build" } };
  const summary = summarizeApproval("bash", approval.args)!;
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "执行命令", summary, timeoutSeconds: 300, canEdit: true, onDecide: noop }));
  assert.match(html, /<pre[^>]*font-mono[^>]*overflow-auto[^>]*>npm i\nnpm run build<\/pre>|<pre[^>]*overflow-auto[^>]*font-mono[^>]*>npm i\nnpm run build<\/pre>/);
});
