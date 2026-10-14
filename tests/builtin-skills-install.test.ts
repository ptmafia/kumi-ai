// 内置技能的安装检查（N03 热启动开销，2026-10-14 定位）：每次运行开始时 builtinSkillsFor 要对每个内置技能确认「工作空间里装着最新版」。
// 原来每个技能各列一次工作空间的全部技能资源、各算一次内置文件的摘要；交互卡片默认开（5 个技能），一次运行就是 5 次列表查询，
// 运行接线、子 Agent、系统提示词、工具编译四处还各调一次。现在一次调用只列一次、摘要按技能名缓存（内置文件是构建时内嵌的，不会变）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";

await setupTestDb("builtin-skills-install");
after(teardownTestDb);
const B = await import("../server/engine/builtin-skills.ts");
const { resources } = await import("../server/store.ts");

test("ensureBuiltinSkill 用调用方给的技能清单判断是否已是最新版，不再自己列一遍", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_builtin_known", userId: "u_builtin_known" });
  const known = [{ id: "skill_known", name: "kumi-cards", data: { digest: B.builtinDigest("kumi-cards"), frontmatter: { metadata: { builtin: "true" } } } }] as never[];
  const got = await B.ensureBuiltinSkill(ctx, "kumi-cards", known);
  assert.equal(got?.id, "skill_known", "清单里已是最新版：直接用它");
  assert.equal((await resources(ctx, "skill")).length, 0, "没有另装一份");
  assert.equal(B.builtinDigest("kumi-cards"), B.builtinDigest("kumi-cards"));
  assert.equal(B.builtinDigest("no-such-skill"), undefined);
});

test("builtinSkillsFor：装好后再调拿到同一批资源（一次调用只列一次技能清单）", async () => {
  const { ctx } = await seedWorkspace({ workspaceId: "ws_builtin_once", userId: "u_builtin_once" });
  const owner = { ...ctx, role: "owner" as const };
  const first = await B.builtinSkillsFor(owner, { interactiveUi: true } as never);
  assert.equal(first.length, 5);
  const again = await B.builtinSkillsFor(owner, { interactiveUi: true } as never);
  assert.deepEqual(again.map((s) => s.id).sort(), first.map((s) => s.id).sort(), "已是最新版：不重装");
});
