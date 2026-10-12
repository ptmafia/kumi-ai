// 弱化 Agent 创建（单一主助手设计 §1、§4.5、§10.1-2；计划 S1-6）：界面上没有「新建 Agent」入口，也不引导用户去建 Agent。
// 唯一的入口是「连接与能力 → Agent」页签右上的「让 Kumi 新建」（打开 Kumi 会话预填，没有表单）；Agent 编辑页只编辑已有的 Agent。
// 静态扫描界面源码（src/**/*.ts(x)）：新建 Agent 的按钮文案、引导去建 Agent 的说明、指向 #/agents/new 的链接。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
};

/** 新建 Agent 的入口：按钮文案、引导说明、新建页的链接（注释里提到地址不算） */
const CTA = [/t\("新建 Agent"\)/, /t\("先新建一个 Agent/, /t\("先创建一个 Agent/, /t\("去 Agent 页新建/, /agentId: "new"/, /href="#\/agents\/new"/];

/**
 * 还没改完的地方：并行任务会删掉，删掉后从这里去掉（批 1 回归 S1-7 时清空）。
 * 首页的 Agent 选择器与「先创建一个 Agent」空状态 → S1-3（首页：问 Kumi）；集成的「绑定到 Agent」对话框 → S1-4（去掉绑定）。
 */
const PENDING: Record<string, string> = {
  "src/features/home/AgentPicker.tsx": "S1-3",
  "src/features/home/HomePage.tsx": "S1-3",
  "src/features/connections/integrations/BindAgentsDialog.tsx": "S1-4",
};

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("界面上没有「新建 Agent」入口：只有「连接与能力 → Agent」的「让 Kumi 新建」", () => {
  const hits = new Map<string, string[]>();
  for (const file of walk(join(ROOT, "src"))) {
    const rel = relative(ROOT, file);
    const src = stripComments(readFileSync(file, "utf8"));
    const found = CTA.filter((re) => re.test(src)).map(String);
    if (found.length) hits.set(rel, found);
  }
  const unexpected = [...hits].filter(([f]) => !PENDING[f]).map(([f, re]) => `${f}：${re.join("、")}`);
  assert.deepEqual(unexpected, [], "新加的 Agent 新建入口");
  const tab = readFileSync(join(ROOT, "src/features/connections/agents/AgentsTab.tsx"), "utf8");
  assert.match(tab, /t\("让 Kumi 新建"\)/);
});

test("没有表单式新建页：AgentCreatePage 已删除，#/agents/new 交给「让 Kumi 新建」的落点", () => {
  assert.throws(() => statSync(join(ROOT, "src/features/agents/create/AgentCreatePage.tsx")));
  assert.throws(() => statSync(join(ROOT, "src/features/agents/list/AgentListPage.tsx")));
  const view = readFileSync(join(ROOT, "src/app/RouteView.tsx"), "utf8");
  assert.match(view, /route\.agentId === "new"\) return <AskKumiCreateRedirect/);
});
