/** 应用 manifest（kumi-app.json，spec 2026-10-06 §2.4）的校验。 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseManifest, defaultManifest, agentSlotOf, scopeLabel, KNOWN_SCOPES } from "../server/engine/apps/manifest";

const ok = {
  manifestVersion: 2,
  name: "周报助手",
  description: "一句话简介",
  icon: "icon.svg",
  entry: "/",
  agents: { writer: { description: "负责写周报的 Agent" } },
  permissions: ["agents.chat:writer", "data.user", "data.shared", "assets.read", "assets.write", "user.read"],
  tools: [],
  network: [],
  backend: null,
  tables: [],
};

test("合法 manifest 原样通过；权限去重；缺省字段补齐", () => {
  assert.deepEqual(parseManifest(ok), ok);
  const m = parseManifest({ manifestVersion: 2, name: "小工具", permissions: ["data.user", "data.user"] });
  assert.deepEqual(m.permissions, ["data.user"]);
  assert.equal(m.entry, "/");
  assert.equal(m.description, "");
  assert.deepEqual(m.agents, {});
  assert.deepEqual(m.tools, []);
  assert.equal(m.backend, null);
});

test("非法 manifest 给出能看懂的原因", () => {
  const bad = (patch: Record<string, unknown>, re: RegExp) =>
    assert.throws(() => parseManifest({ ...ok, ...patch }), (e: any) => e.status === 400 && re.test(e.message), JSON.stringify(patch));
  bad({ extra: 1 }, /extra/);
  bad({ permissions: ["files.delete"] }, /未知权限.*files\.delete/);
  bad({ permissions: ["agents.chat:reader"] }, /插槽.*reader.*没有在 agents 里声明/);
  bad({ agents: { "Bad Slot": { description: "x" } } }, /插槽名/);
  bad({ backend: { main: "worker.js" } }, /暂不支持应用后端/);
  bad({ entry: "index.html" }, /entry/);
  bad({ entry: "/\\\\evil.example" }, /entry/);
  bad({ entry: "/../a-1-other/" }, /entry/);
  bad({ manifestVersion: 1 }, /manifestVersion 只能是 2/);
  bad({ name: "" }, /name/);
  bad({ tools: [{ name: "x" }] }, /tools/);
  bad({ tools: [{ name: "Bad-Name", description: "x", parameters: { type: "object" }, effect: "read" }] }, /工具名/);
  bad({ tools: [{ name: "dup", description: "x", parameters: { type: "object" }, effect: "read" }, { name: "dup", description: "y", parameters: { type: "object" }, effect: "read" }] }, /重复/);
  bad({ tools: [{ name: "t", description: "x", parameters: { type: "string" }, effect: "read" }] }, /parameters/);
  bad({ tools: [{ name: "t", description: "x", parameters: { type: "object" }, effect: "delete" }] }, /effect/);
  bad({ network: ["https://api.example.com/x"] }, /network/);
  bad({ tools: [{ name: "big", description: "x", parameters: { type: "object", description: "y".repeat(9000) }, effect: "read" }] }, /parameters.*8 KB/);
  assert.throws(() => parseManifest("not json object"), (e: any) => e.status === 400);
});

test("defaultManifest 是没有任何权限的纯展示应用", () => {
  const m = defaultManifest("落地页", "活动页");
  assert.equal(m.name, "落地页");
  assert.equal(m.description, "活动页");
  assert.deepEqual(m.permissions, []);
  assert.deepEqual(m.agents, {});
});

test("agentSlotOf / scopeLabel / KNOWN_SCOPES", () => {
  assert.equal(agentSlotOf("agents.chat:writer"), "writer");
  assert.equal(agentSlotOf("data.user"), undefined);
  assert.ok(KNOWN_SCOPES.includes("assets.write"));
  assert.match(scopeLabel("agents.chat:writer", ok as any), /负责写周报的 Agent/);
  assert.match(scopeLabel("data.shared", ok as any), /共享/);
});

test("tools 与 network：合法声明通过；主机名小写去重", () => {
  const m = parseManifest({
    ...ok,
    tools: [
      { name: "create_report", description: "生成周报", parameters: { type: "object", properties: { week: { type: "string" } }, required: ["week"] }, effect: "write" },
      { name: "list_reports", description: "列出周报", parameters: { type: "object", properties: {} }, effect: "read", approval: true },
    ],
    network: ["API.example.com", "api.example.com", "hooks.slack.com"],
  });
  assert.equal(m.tools.length, 2);
  assert.deepEqual(m.network, ["api.example.com", "hooks.slack.com"]);
});

// ---- manifest v2（交互卡片 §5.3）：工具界面、可见范围、写工具的预览
const writeTool = {
  name: "set_budget",
  description: "改预算",
  parameters: { type: "object", properties: { channel: { type: "string" }, amount: { type: "number" } }, required: ["channel", "amount"] },
  effect: "write",
};
const readTool = { name: "get_budget", description: "查预算", parameters: { type: "object", properties: { channel: { type: "string" } } }, effect: "read" };

test("v2：tools[].ui（entry、prefersBorder、height）与 visibility 合法时原样保留；不合法时说清原因", () => {
  const m = parseManifest({
    manifestVersion: 2,
    name: "预算",
    tools: [{ ...readTool, ui: { entry: "/ui/budget.html", prefersBorder: true, height: 420 }, visibility: ["model", "app"] }, { ...writeTool, visibility: ["app"] }],
  });
  assert.deepEqual(m.tools[0].ui, { entry: "/ui/budget.html", prefersBorder: true, height: 420 });
  assert.deepEqual(m.tools[1].visibility, ["app"]);
  const bad = (tool: Record<string, unknown>, re: RegExp) =>
    assert.throws(() => parseManifest({ manifestVersion: 2, name: "x", tools: [tool] }), (e: any) => e.status === 400 && re.test(e.message), JSON.stringify(tool));
  bad({ ...readTool, ui: { entry: "ui/a.html" } }, /ui\.entry 要以 \/ 开头/);
  bad({ ...readTool, ui: { entry: "/ui/../../a.html" } }, /ui\.entry 不能包含 \.\./);
  bad({ ...readTool, ui: { entry: "/a.html", height: 2000 } }, /height/);
  bad({ ...readTool, visibility: [] }, /visibility 至少要有一个/);
  bad({ ...readTool, visibility: ["user"] }, /visibility 只能是 model 或 app/);
});

test("v2：写工具的 preview 与集成同一格式；lookups 只能调本应用的读工具，引用的参数要存在；读工具不能带 preview", () => {
  const preview = {
    component: "diff",
    fields: { rows: "/amount" },
    lookups: [{ id: "now", action: "get_budget", input: { channel: "/channel" } }],
    impact: [{ label: "新预算", value: "/amount", format: "currency" }],
    editable: ["/amount"],
  };
  const m = parseManifest({ manifestVersion: 2, name: "预算", tools: [readTool, { ...writeTool, preview }] });
  assert.deepEqual(m.tools[1].preview, preview);
  const bad = (tools: unknown[], re: RegExp) => assert.throws(() => parseManifest({ manifestVersion: 2, name: "x", tools }), (e: any) => e.status === 400 && re.test(e.message));
  bad([readTool, { ...writeTool, preview: { ...preview, lookups: [{ id: "now", action: "set_budget" }] } }], /只能调用同一应用的读工具/);
  bad([readTool, { ...writeTool, preview: { ...preview, lookups: [{ id: "now", action: "nope" }] } }], /不存在的工具「nope」/);
  bad([readTool, { ...writeTool, preview: { ...preview, editable: ["/missing"] } }], /可修改字段「\/missing」不在参数里/);
  bad([{ ...readTool, preview: { component: "diff", fields: {} } }], /是读工具，不需要预览/);
});

test("v2：工具指纹把 ui、visibility、preview 算进去", async () => {
  const { toolsDigestOf } = await import("../server/engine/apps/installs");
  const base = parseManifest({ manifestVersion: 2, name: "x", tools: [readTool, writeTool] });
  const d = toolsDigestOf(base);
  const withUi = parseManifest({ manifestVersion: 2, name: "x", tools: [{ ...readTool, ui: { entry: "/ui/a.html" } }, writeTool] });
  const appOnly = parseManifest({ manifestVersion: 2, name: "x", tools: [readTool, { ...writeTool, visibility: ["app"] }] });
  const withPreview = parseManifest({ manifestVersion: 2, name: "x", tools: [readTool, { ...writeTool, preview: { component: "diff", fields: {} } }] });
  assert.notEqual(toolsDigestOf(withUi), d);
  assert.notEqual(toolsDigestOf(appOnly), d);
  assert.notEqual(toolsDigestOf(withPreview), d);
  assert.equal(toolsDigestOf(parseManifest({ manifestVersion: 2, name: "x", tools: [readTool, writeTool] })), d);
});

test("本体（P1 N8）：ontology.use / actions 换成权限 ontology.read:<标识>、ontology.action:<动作>；授权页三语标签", async () => {
  const { ontologyScopeOf } = await import("../server/engine/apps/manifest");
  const m = parseManifest({ manifestVersion: 2, name: "看板", permissions: ["user.read"], ontology: { use: ["core", "promo", "core"], actions: ["pause_campaign", "promo.tag"], segments: ["high_potential"] } });
  assert.deepEqual(m.ontology, { use: ["core", "promo"], actions: ["pause_campaign", "promo.tag"], segments: ["high_potential"] });
  assert.deepEqual(m.permissions, ["user.read", "ontology.read:core", "ontology.read:promo", "ontology.action:pause_campaign", "ontology.action:promo.tag"]);
  assert.deepEqual(ontologyScopeOf("ontology.read:promo"), { kind: "read", name: "promo" });
  assert.deepEqual(ontologyScopeOf("ontology.action:promo.tag"), { kind: "action", name: "promo.tag" });
  assert.equal(ontologyScopeOf("data.user"), undefined);
  // 已经写进 permissions 的（与声明一致）不重复；没声明的本体权限拒绝
  assert.deepEqual(parseManifest({ manifestVersion: 2, name: "x", permissions: ["ontology.read:core"], ontology: { use: ["core"] } }).permissions, ["ontology.read:core"]);
  const bad = (raw: Record<string, unknown>, re: RegExp) => assert.throws(() => parseManifest({ manifestVersion: 2, name: "x", ...raw }), (e: any) => e.status === 400 && re.test(e.message), JSON.stringify(raw));
  bad({ permissions: ["ontology.read:promo"] }, /ontology\.read:promo.*ontology\.use/);
  bad({ ontology: { use: [] } }, /ontology\.use/);
  bad({ ontology: { use: ["Bad Slug"] } }, /本体标识/);
  bad({ ontology: { use: ["core"], actions: ["Pause!"] } }, /动作名/);
  bad({ ontology: { use: ["core"], extra: 1 } }, /extra/);
  // 标签：有名字用名字，没有时用标识；三语
  const names = { ontologies: { promo: "大促复盘" }, actions: { pause_campaign: "暂停广告活动" } };
  assert.equal(scopeLabel("ontology.read:promo", m, "zh", names), "读取本体「大促复盘」（指标、对象）");
  assert.equal(scopeLabel("ontology.action:pause_campaign", m, "zh", names), "执行本体动作「暂停广告活动」（每次会先请你确认）");
  // 公共本体（core）给人看「公共本体」，不露标识（稳定性走查 P3-3：权限被拒写成「读取本体「core」」）；授权页查到的本体名也不替换这个叫法
  assert.equal(scopeLabel("ontology.read:core", m), "读取公共本体（指标、对象）");
  assert.equal(scopeLabel("ontology.read:core", m, "zh", { ontologies: { core: "core" } }), "读取公共本体（指标、对象）");
  assert.equal(scopeLabel("ontology.read:core", m, "en"), "Read the shared ontology (metrics, objects)");
  assert.equal(scopeLabel("ontology.read:core", m, "ja"), "共通オントロジーを読み取る（指標、オブジェクト）");
  assert.equal(scopeLabel("ontology.read:promo", m, "en", names), 'Read the ontology "大促复盘" (metrics, objects)');
  assert.equal(scopeLabel("ontology.action:pause_campaign", m, "en", names), 'Run the ontology action "暂停广告活动" (asks you to confirm every time)');
  assert.equal(scopeLabel("ontology.read:promo", m, "ja", names), "オントロジー「大促复盘」を読み取る（指標、オブジェクト）");
  assert.equal(scopeLabel("ontology.action:pause_campaign", m, "ja", names), "オントロジーのアクション「暂停广告活动」を実行する（毎回確認します）");
});

test("undeclaredScopesInCode（走查周报助手：v5 的 kumi-app.json 漏了 data.user，代码照样调 kumi.data.user）：按构建产物找出用到却没申请的权限；注释与 SDK 自身不算", async () => {
  const { undeclaredScopesInCode } = await import("../server/engine/apps/manifest");
  const enc = (s: string) => new TextEncoder().encode(s);
  const files = {
    "/index.html": enc("<script type=module src=/assets/index-1.js></script>"),
    // 压缩后的应用代码：属性名不会被改名
    "/assets/index-1.js": enc('const e=createKumi();async function d(){return e.data.user.get("draft")}e.data.shared.set("k",1);e.assets.save({name:"x",html:""});'),
    // SDK 自己的注释里写着示例，不能算
    "/assets/kumi-sdk.js": enc('// await kumi.data.user.set("draft", {})\nexport const x=1;'),
    "/assets/other.js": enc('/* kumi.assets.list() */ const y = 2;'),
  };
  assert.deepEqual(undeclaredScopesInCode(files, ["data.shared"]), ["assets.write", "data.user"]);
  assert.deepEqual(undeclaredScopesInCode(files, ["data.user", "data.shared", "assets.write"]), []);
  assert.deepEqual(undeclaredScopesInCode({ "/a.js": enc("k.assets.search(q);k.assets.read(id)") }, []), ["assets.read"]);
});

test("undeclaredScopesInCode 只看实际会加载的入口（稳定性走查 P2-1：模板把没用到的 ui/tool-view.html 一起构建，它用了 kumi.data.user，首次发布被误报缺权限）", async () => {
  const { undeclaredScopesInCode } = await import("../server/engine/apps/manifest");
  const enc = (s: string) => new TextEncoder().encode(s);
  // Vite 多页面构建的产物：应用页与工具界面各一个入口 chunk，共用一个 chunk
  const files = {
    "/index.html": enc('<script type="module" crossorigin src="./assets/main-Ab12.js"></script><link rel="modulepreload" href="./assets/shared-Cd34.js">'),
    "/assets/main-Ab12.js": enc('import{k as e}from"./shared-Cd34.js";e.agents.chat("assistant","hi");'),
    "/assets/shared-Cd34.js": enc("export const k=createKumi();"),
    "/ui/tool-view.html": enc('<!-- 工具界面示例 --><script type="module" crossorigin src="../assets/tool-view-Ef56.js"></script>'),
    "/assets/tool-view-Ef56.js": enc('import{k as e}from"./shared-Cd34.js";await e.data.user.get("tool-view:selected");'),
  };
  const noTools = { entry: "/", tools: [] };
  // 没有工具声明这个界面、应用页也不引用它：不会被加载，不算
  assert.deepEqual(undeclaredScopesInCode(files, [], noTools), []);
  // 工具的 ui.entry 声明了它：会在会话里加载，要申请
  const withUi = { entry: "/", tools: [{ ui: { entry: "/ui/tool-view.html" } }] };
  assert.deepEqual(undeclaredScopesInCode(files, [], withUi), ["data.user"]);
  // 应用页链接过去（或代码里跳转）也算会加载
  const linked = { ...files, "/assets/main-Ab12.js": enc('import{k as e}from"./shared-Cd34.js";location.href="./ui/tool-view.html";') };
  assert.deepEqual(undeclaredScopesInCode(linked, [], noTools), ["data.user"]);
  // 共用 chunk 里用到的照样算（应用页会加载它）
  const sharedUse = { ...files, "/assets/shared-Cd34.js": enc('export const k=createKumi();k.assets.save({name:"x"});') };
  assert.deepEqual(undeclaredScopesInCode(sharedUse, [], noTools), ["assets.write"]);
  // 没人引用的 JS（例如运行时按名字加载的）保守地照样检查
  const orphanJs = { ...files, "/sw.js": enc('self.k.data.shared.get("x")') };
  assert.deepEqual(undeclaredScopesInCode(orphanJs, [], noTools), ["data.shared"]);
  // 应用入口不是根目录：/app/ → /app/index.html
  const sub = { "/app/index.html": enc('<script src="./a-1.js"></script>'), "/app/a-1.js": enc("k.data.user.set('a',1)") };
  assert.deepEqual(undeclaredScopesInCode(sub, [], { entry: "/app/", tools: [] }), ["data.user"]);
});
