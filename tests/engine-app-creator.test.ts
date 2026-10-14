/** 内置技能 app-creator（spec 2026-10-06 §5）：何时提供给 Agent、模板是否完整可用。 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace, updateRows } from "./helpers/db.ts";

await setupTestDb("app-creator");
const { startAppsPlatform } = await import("./helpers/apps.ts");
const platform = await startAppsPlatform();
after(async () => {
  await platform.close();
  await teardownTestDb();
});
const { BUILTIN_SKILLS, APP_CREATOR_NAME, SKILL_CREATOR_NAME, builtinSkillsFor, builtinSkillAllowed } = await import("../server/engine/builtin-skills");
const { parseSkill, saveSkillFiles, RESERVED_SKILL_NAMES } = await import("../server/skills");
const { parseManifest } = await import("../server/engine/apps/manifest");
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_app_creator";
const { ctx } = await seedWorkspace({ workspaceId, userId: "u_ac", name: "App Creator" });
// 交互卡片的内置技能另有用例（下面「交互卡片开着时…」），这里关掉它们，只看 app-creator / skill-creator
const cfg = (o: Partial<AgentConfig>) => ({ skillIds: [], skillCreator: false, sandboxTools: false, interactiveUi: false, ...o }) as AgentConfig;
/** 工作空间设置（应用发布开关）+ 平台开没开通执行服务（sandbox:false = 没开通；执行服务在服务端 env） */
const setWorkspace = ({ sandbox = true, ...settings }: { sandbox?: boolean; publish?: { enabled: boolean } }) => {
  if (sandbox) Object.assign(process.env, { CF_SANDBOX_URL: "https://sandbox.example.com/", CF_SANDBOX_TOKEN: "t" });
  else delete process.env.CF_SANDBOX_URL;
  return updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify(settings) });
};

test("SKILL.md 合规；模板齐全：SDK、类型、manifest（能通过发布校验）、相对路径构建", () => {
  const files = BUILTIN_SKILLS[APP_CREATOR_NAME];
  assert.ok(files, "app-creator 已内嵌");
  const skill = parseSkill(files["SKILL.md"]);
  assert.equal(skill.frontmatter.name, "app-creator");
  for (const f of ["package.json", "index.html", "vite.config.ts", "tsconfig.json", "kumi-app.json", "public/icon.svg", "src/main.ts", "src/kumi-sdk.js", "src/kumi-sdk.d.ts"])
    assert.ok(files[`templates/vite-ts/${f}`] !== undefined, f);
  assert.doesNotThrow(() => parseManifest(JSON.parse(files["templates/vite-ts/kumi-app.json"])));
  assert.match(files["templates/vite-ts/vite.config.ts"], /base: "\.\/"/);
  assert.match(files["templates/vite-ts/vite.config.ts"], /server: \{ allowedHosts: true \}/, "沙箱预览走公网域名，dev 不能拦主机名");
  assert.match(files["templates/vite-ts/vite.config.ts"], /preview: \{ allowedHosts: true \}/, "vite preview 同样不能拦主机名");
});

test("内置技能名都是保留名：用户 / Agent 不能新建或覆盖 app-creator", async () => {
  for (const name of Object.keys(BUILTIN_SKILLS)) assert.ok(RESERVED_SKILL_NAMES.has(name), name);
  await assert.rejects(saveSkillFiles(ctx, { "SKILL.md": Buffer.from(BUILTIN_SKILLS[APP_CREATOR_NAME]["SKILL.md"]) }), /内置技能名/);
});

test("只有「能做应用（含沙箱）+ 执行环境 + 平台与空间都开了应用发布」时才提供 app-creator；只开沙箱不再带；skill-creator 照旧按开关", async () => {
  await setWorkspace({ publish: { enabled: true } });
  const names = async (c: AgentConfig) => (await builtinSkillsFor(ctx, c)).map((s) => s.name).sort();
  assert.deepEqual(await names(cfg({ sandboxTools: true, appCreator: true })), [APP_CREATOR_NAME]);
  assert.deepEqual(await names(cfg({ sandboxTools: true, appCreator: true, skillCreator: true })), [APP_CREATOR_NAME, SKILL_CREATOR_NAME]);
  assert.deepEqual(await names(cfg({ sandboxTools: true })), [], "只开沙箱（能运行代码）不带 app-creator");
  assert.deepEqual(await names(cfg({ sandboxTools: false, appCreator: true })), [], "没有沙箱的能做应用不算（保存时也会夹成关）");
  await setWorkspace({ publish: { enabled: false } });
  assert.deepEqual(await names(cfg({ sandboxTools: true, appCreator: true })), []);
});

test("交互卡片开着时（默认）带上五个内置技能，关掉就没有；它们也是保留名", async () => {
  const { INTERACTIVE_SKILL_NAMES } = await import("../server/engine/builtin-skills");
  const names = async (c: AgentConfig) => (await builtinSkillsFor(ctx, c)).map((s) => s.name).sort();
  assert.deepEqual(await names(cfg({ interactiveUi: true })), [...INTERACTIVE_SKILL_NAMES].sort());
  assert.deepEqual(await names(cfg({ interactiveUi: undefined })), [...INTERACTIVE_SKILL_NAMES].sort(), "老数据没有这个键时按开");
  assert.deepEqual(await names(cfg({})), []);
  for (const n of INTERACTIVE_SKILL_NAMES) {
    assert.ok(RESERVED_SKILL_NAMES.has(n), n);
    const skill = parseSkill(BUILTIN_SKILLS[n]["SKILL.md"]);
    assert.equal(skill.frontmatter.name, n);
    assert.equal(skill.frontmatter.metadata?.builtin, "true");
    assert.ok(String(skill.frontmatter.description).length > 20, n + " 要有写清何时使用的 description");
  }
});

test("builtinSkillAllowed：app-creator 在可用时允许 load_skill，不可用时拒绝", async () => {
  await setWorkspace({ publish: { enabled: true } });
  const [skill] = await builtinSkillsFor(ctx, cfg({ sandboxTools: true, appCreator: true }));
  assert.equal(await builtinSkillAllowed(ctx, cfg({ sandboxTools: true, appCreator: true }), skill), true);
  assert.equal(await builtinSkillAllowed(ctx, cfg({ sandboxTools: true }), skill), false);
});

test("服务端 builtinNamesFor 与前端用的 shared/builtin-skills.ts 对同一组夹具给出同样的结果（工作空间条件来自 bootstrap 的 settings）", async () => {
  const { builtinNamesFor } = await import("../server/engine/builtin-skills");
  const shared = await import("../shared/builtin-skills.ts");
  const { workspaceData } = await import("../server/api.ts");
  const settingsCases = [
    { publish: { enabled: true } },
    { publish: { enabled: false } },
    { sandbox: false, publish: { enabled: true } },
  ];
  const flagCases = [
    {},
    { skillCreator: true },
    { integrationCreator: true },
    { interactiveUi: true },
    { interactiveUi: undefined },
    { sandboxTools: true },
    { sandboxTools: true, appCreator: true },
    { sandboxTools: false, appCreator: true },
    { sandboxTools: true, appCreator: true, skillCreator: true, integrationCreator: true, interactiveUi: true },
  ];
  for (const settings of settingsCases) {
    await setWorkspace(settings);
    // 前端拿到的就是 bootstrap 的 settings（server/api.ts workspaceData：sandboxReady、publish.available / enabled）
    const env = shared.builtinEnvOf(await workspaceData(ctx));
    for (const flags of flagCases) {
      const c = cfg(flags as Partial<AgentConfig>);
      assert.deepEqual(shared.builtinNamesFor(c, env), await builtinNamesFor(ctx, c), JSON.stringify({ settings, flags }));
    }
  }
});

test("斜杠命令运行内置技能：没绑定在 skillIds 里的 app-creator 也能以 { skill } 请求运行；不可用时 404", async () => {
  const { addAgent } = await import("./helpers/apps.ts");
  const { updateResource } = await import("../server/store");
  const { createSession } = await import("../server/engine/sessions");
  const { runWithHarness } = await import("../server/engine/wiring");
  await setWorkspace({ publish: { enabled: true } });
  const agentId = await addAgent(ctx, "做应用");
  const { resource } = await import("../server/store");
  const agent = await resource(ctx, agentId, "agent");
  await updateResource({ ...ctx, role: "owner" }, agentId, agent.name, { ...(agent.data as object), sandboxTools: true, appCreator: true });
  const s = await createSession(ctx, agentId, "做应用");
  const r = await runWithHarness(ctx, agentId, s.id, { kind: "skill", name: APP_CREATOR_NAME });
  assert.ok(r.runId);
  const { whenRunSettles } = await import("../server/engine/wiring");
  await whenRunSettles(r.runId);
  await assert.rejects(runWithHarness(ctx, agentId, s.id, { kind: "skill", name: SKILL_CREATOR_NAME }), (e: any) => e.status === 404);
});

test("应用主题与 Kumi 完全一致：模板带 kumi-theme.css，变量逐个等于 Kumi 的 tokens.css；模板入口引入它、不另起配色", async () => {
  const { readFileSync } = await import("node:fs");
  const files = BUILTIN_SKILLS[APP_CREATOR_NAME];
  const theme = files["templates/vite-ts/src/kumi-theme.css"];
  assert.ok(theme, "模板里有 kumi-theme.css");
  const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  // --logo-* 只给 Kumi 自己的标志用（docs/brand.md），不进应用主题
  const decls = [...tokens.matchAll(/^\s*(--(?!color-|logo-)[\w-]+):\s*([^;]+);/gm)];
  assert.ok(decls.length > 40, "tokens.css 解析出了变量");
  for (const [, name, value] of decls) assert.ok(theme.includes(`${name}: ${value.trim()};`), `${name} 与 Kumi 一致`);
  assert.doesNotMatch(theme, /--logo-/);
  assert.match(theme, /\.btn-secondary/);
  assert.match(theme, /\.card\b/);
  assert.match(files["templates/vite-ts/src/main.ts"], /import "\.\/kumi-theme\.css";/);
  const style = files["templates/vite-ts/src/style.css"] ?? "";
  assert.doesNotMatch(style, /#[0-9a-f]{3,8}\b|rgb\(|Canvas/i, "模板自己的样式不另起配色");
  assert.match(files["SKILL.md"], /kumi-theme\.css/);
});

test("服务端保存（含经 API 直接保存）：能做应用要有沙箱——沙箱没开就存成关（shared/agent-sandbox.ts clampApp，与编辑页同一条规则）", async () => {
  const { validateResource } = await import("../server/store");
  const base = { prompt: "p", providerId: "demo" };
  assert.equal((await validateResource(ctx, "agent", { ...base, sandboxTools: false, appCreator: true })).appCreator, false);
  assert.equal((await validateResource(ctx, "agent", { ...base, sandboxTools: true, appCreator: true })).appCreator, true);
  assert.equal((await validateResource(ctx, "agent", base)).appCreator, false, "缺省为关");
});

test("标准页头：模板用 .kumi-page-header（标题旁「应用」标记）；主题里的页头样式只用 Kumi 的 tokens；SKILL.md 要求新应用用它、接着改老应用时换上", () => {
  const files = BUILTIN_SKILLS[APP_CREATOR_NAME];
  const html = files["templates/vite-ts/index.html"];
  assert.match(html, /<header class="kumi-page-header">[\s\S]*<h1 class="kumi-page-header-title">[\s\S]*data-kumi-app-badge[\s\S]*kumi-page-header-desc[\s\S]*kumi-page-header-actions[\s\S]*<\/header>\s*<main class="page/);
  const theme = files["templates/vite-ts/src/kumi-theme.css"];
  const block = (sel: string) => theme.match(new RegExp(`\\n${sel.replace(".", "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(block(".kumi-page-header-title"), /font-family: var\(--font-serif\);[\s\S]*font-size: var\(--text-title\);[\s\S]*font-weight: 600;/, "和内置 PageHeader 同一字号 token");
  assert.match(block(".kumi-page-header-desc"), /font-size: var\(--text-ui\);[\s\S]*color: var\(--ink-3\);/);
  assert.match(block(".kumi-page-header"), /border-bottom: 1px solid var\(--divider\);/);
  assert.match(block(".kumi-page-header"), /position: sticky;/);
  assert.match(block(".kumi-app-badge"), /background: var\(--surface-2\);[\s\S]*color: var\(--ink-3\);/);
  for (const sel of [".kumi-page-header", ".kumi-page-header-title", ".kumi-app-badge", ".kumi-page-header-desc"]) assert.doesNotMatch(block(sel), /#[0-9a-f]{3,6}\b|\d+px\s+[a-z-]*serif/i, `${sel} 不写死颜色字体`);
  const md = files["SKILL.md"];
  assert.match(md, /页头（必须）/);
  assert.match(md, /老应用换成标准页头/);
  assert.match(md, /data-kumi-app-badge/);
  assert.match(files["templates/vite-ts/src/kumi-sdk.d.ts"], /export declare function pageHeader/);
});
