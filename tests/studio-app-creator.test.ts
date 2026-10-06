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
const { parseSkill } = await import("../server/skills");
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
