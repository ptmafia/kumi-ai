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
const { encrypt } = await import("../server/store");
const { BUILTIN_SKILLS, APP_CREATOR_NAME, SKILL_CREATOR_NAME, builtinSkillsFor, builtinSkillAllowed } = await import("../server/studio/builtin-skills");
const { parseSkill, saveSkillFiles, RESERVED_SKILL_NAMES } = await import("../server/skills");
const { parseManifest } = await import("../server/studio/apps/manifest");
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_app_creator";
const { ctx } = await seedWorkspace({ workspaceId, userId: "u_ac", name: "App Creator" });
const cfg = (o: Partial<AgentConfig>) => ({ skillIds: [], skillCreator: false, sandboxTools: false, ...o }) as AgentConfig;
const setWorkspace = (settings: object) => updateRows("workspaces", { id: workspaceId }, { settings: JSON.stringify(settings), secret: encrypt("e2b-key") });

test("SKILL.md 合规；模板齐全：SDK、类型、manifest（能通过发布校验）、相对路径构建", () => {
  const files = BUILTIN_SKILLS[APP_CREATOR_NAME];
  assert.ok(files, "app-creator 已内嵌");
  const skill = parseSkill(files["SKILL.md"]);
  assert.equal(skill.frontmatter.name, "app-creator");
  for (const f of ["package.json", "index.html", "vite.config.ts", "tsconfig.json", "studio-app.json", "public/icon.svg", "src/main.ts", "src/studio-sdk.js", "src/studio-sdk.d.ts"])
    assert.ok(files[`templates/vite-ts/${f}`] !== undefined, f);
  assert.doesNotThrow(() => parseManifest(JSON.parse(files["templates/vite-ts/studio-app.json"])));
  assert.match(files["templates/vite-ts/vite.config.ts"], /base: "\.\/"/);
  assert.match(files["templates/vite-ts/vite.config.ts"], /server: \{ allowedHosts: true \}/, "沙箱预览走公网域名，dev 不能拦主机名");
  assert.match(files["templates/vite-ts/vite.config.ts"], /preview: \{ allowedHosts: true \}/, "vite preview 同样不能拦主机名");
});

test("内置技能名都是保留名：用户 / Agent 不能新建或覆盖 app-creator", async () => {
  for (const name of Object.keys(BUILTIN_SKILLS)) assert.ok(RESERVED_SKILL_NAMES.has(name), name);
  await assert.rejects(saveSkillFiles(ctx, { "SKILL.md": Buffer.from(BUILTIN_SKILLS[APP_CREATOR_NAME]["SKILL.md"]) }), /内置技能名/);
});

test("只有「沙箱工具 + 平台与空间都开了应用发布」时才提供 app-creator；skill-creator 照旧按开关", async () => {
  await setWorkspace({ sandboxMode: "e2b", publish: { enabled: true } });
  const names = async (c: AgentConfig) => (await builtinSkillsFor(ctx, c)).map((s) => s.name).sort();
  assert.deepEqual(await names(cfg({ sandboxTools: true })), [APP_CREATOR_NAME]);
  assert.deepEqual(await names(cfg({ sandboxTools: true, skillCreator: true })), [APP_CREATOR_NAME, SKILL_CREATOR_NAME]);
  assert.deepEqual(await names(cfg({ sandboxTools: false })), []);
  await setWorkspace({ sandboxMode: "e2b", publish: { enabled: false } });
  assert.deepEqual(await names(cfg({ sandboxTools: true })), []);
});

test("builtinSkillAllowed：app-creator 在可用时允许 load_skill，不可用时拒绝", async () => {
  await setWorkspace({ sandboxMode: "e2b", publish: { enabled: true } });
  const [skill] = await builtinSkillsFor(ctx, cfg({ sandboxTools: true }));
  assert.equal(await builtinSkillAllowed(ctx, cfg({ sandboxTools: true }), skill), true);
  assert.equal(await builtinSkillAllowed(ctx, cfg({ sandboxTools: false }), skill), false);
});

test("斜杠命令：builtinSkillCommands 列出这个 Agent 可用的内置技能（名字 + 描述），不可用时为空", async () => {
  const { builtinSkillCommands } = await import("../server/studio/builtin-skills");
  await setWorkspace({ sandboxMode: "e2b", publish: { enabled: true } });
  const cmds = await builtinSkillCommands(ctx, cfg({ sandboxTools: true, skillCreator: true }));
  assert.deepEqual(cmds.map((c) => c.name).sort(), [APP_CREATOR_NAME, SKILL_CREATOR_NAME]);
  assert.ok(cmds.every((c) => c.description.length > 0));
  assert.deepEqual(await builtinSkillCommands(ctx, cfg({})), []);
});

test("斜杠命令运行内置技能：没绑定在 skillIds 里的 app-creator 也能以 { skill } 请求运行；不可用时 404", async () => {
  const { addAgent } = await import("./helpers/apps.ts");
  const { updateResource } = await import("../server/store");
  const { createSession } = await import("../server/studio/sessions");
  const { runWithHarness } = await import("../server/studio/wiring");
  await setWorkspace({ sandboxMode: "e2b", publish: { enabled: true } });
  const agentId = await addAgent(ctx, "做应用");
  const { resource } = await import("../server/store");
  const agent = await resource(ctx, agentId, "agent");
  await updateResource({ ...ctx, role: "owner" }, agentId, agent.name, { ...(agent.data as object), sandboxTools: true });
  const s = await createSession(ctx, agentId, "做应用");
  const r = await runWithHarness(ctx, agentId, s.id, { kind: "skill", name: APP_CREATOR_NAME });
  assert.ok(r.runId);
  const { whenRunSettles } = await import("../server/studio/wiring");
  await whenRunSettles(r.runId);
  await assert.rejects(runWithHarness(ctx, agentId, s.id, { kind: "skill", name: SKILL_CREATOR_NAME }), (e: any) => e.status === 404);
});

test("应用主题与 Studio 完全一致：模板带 studio-theme.css，变量逐个等于 Studio 的 tokens.css；模板入口引入它、不另起配色", async () => {
  const { readFileSync } = await import("node:fs");
  const files = BUILTIN_SKILLS[APP_CREATOR_NAME];
  const theme = files["templates/vite-ts/src/studio-theme.css"];
  assert.ok(theme, "模板里有 studio-theme.css");
  const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  const decls = [...tokens.matchAll(/^\s*(--(?!color-)[\w-]+):\s*([^;]+);/gm)];
  assert.ok(decls.length > 40, "tokens.css 解析出了变量");
  for (const [, name, value] of decls) assert.ok(theme.includes(`${name}: ${value.trim()};`), `${name} 与 Studio 一致`);
  assert.match(theme, /\.btn-secondary/);
  assert.match(theme, /\.card\b/);
  assert.match(files["templates/vite-ts/src/main.ts"], /import "\.\/studio-theme\.css";/);
  const style = files["templates/vite-ts/src/style.css"] ?? "";
  assert.doesNotMatch(style, /#[0-9a-f]{3,8}\b|rgb\(|Canvas/i, "模板自己的样式不另起配色");
  assert.match(files["SKILL.md"], /studio-theme\.css/);
});
