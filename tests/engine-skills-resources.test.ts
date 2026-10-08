import test, { after } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("skills-resources");
after(async () => {
  await teardownTestDb();
});

const { importSkill } = await import("../server/skills");
const { buildSystemPrompt } = await import("../server/runtime");
const { skillResourcesFor, promptTemplatesFor, skillLocation, SKILL_LOAD_HINT } = await import(
  "../server/engine/skills-resources"
);
import type { Context } from "../server/store";
import type { AgentConfig } from "../shared/types";

const workspaceId = "ws_skills_resources";
await seedWorkspace({ workspaceId, userId: "u_sr", name: "Skills Resources" });
const ctx: Context = { workspaceId, userId: "u_sr", role: "owner" };

const skill = await importSkill(
  ctx,
  "campaign-analysis.zip",
  zipSync({
    "campaign-analysis/SKILL.md": strToU8(
      "---\nname: campaign-analysis\ndescription: 分析营销活动表现\n---\n先确认活动目标。\n",
    ),
    "campaign-analysis/references/metrics.md": strToU8("指标口径"),
  }),
);

test("skillResourcesFor：把技能资源变成 harness 的 Skill（name/description/content/filePath）", async () => {
  const [s] = await skillResourcesFor(ctx, [skill as any]);
  assert.equal(s.name, "campaign-analysis");
  assert.equal(s.description, "分析营销活动表现");
  assert.match(s.content, /先确认活动目标/);
  assert.equal(s.filePath, skillLocation("campaign-analysis"));
  assert.equal(s.filePath, "skills/campaign-analysis/SKILL.md");
});

test("promptTemplatesFor：过滤掉空名字/空正文，保留 name/description/content", () => {
  const cfg = {
    promptTemplates: [
      { name: "weekly", description: "周报", content: "给 $1 写周报" },
      { name: "", content: "x" },
      { name: "empty", content: "" },
    ],
  } as unknown as AgentConfig;
  assert.deepEqual(promptTemplatesFor(cfg), [{ name: "weekly", description: "周报", content: "给 $1 写周报" }]);
  assert.deepEqual(promptTemplatesFor({} as AgentConfig), []);
});

test("buildSystemPrompt：技能目录用 harness 原生的 <available_skills> 格式，并告诉模型用 load_skill 读全文", () => {
  const cfg = { prompt: "你是助手", memoryEnabled: false } as unknown as AgentConfig;
  const out = buildSystemPrompt(cfg, [skill as any], []);
  assert.match(out, /<available_skills>/);
  assert.match(out, /<name>campaign-analysis<\/name>/);
  assert.match(out, /<location>skills\/campaign-analysis\/SKILL\.md<\/location>/);
  assert.ok(out.includes(SKILL_LOAD_HINT));
  assert.doesNotMatch(out, /\[\{"name":/, "不再是手写 JSON 目录");
  const none = buildSystemPrompt(cfg, [], []);
  assert.doesNotMatch(none, /available_skills/);
});
