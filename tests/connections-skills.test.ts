import test from "node:test";
import assert from "node:assert/strict";
import { MAX_UPLOAD_BYTES, baseName, bytesToBase64, checkSkillFile, fileKind, filterSkills, skillPills, sortedFiles } from "../src/features/connections/skills/skills.ts";

const res = (id: string, kind: string, name: string, data: any = {}) => ({ id, kind, name, data, workspaceId: "w", hasSecret: false, createdAt: 1, updatedAt: 2 }) as any;

test("checkSkillFile：只收 .md / .zip，4 MB 以内（基线 §4 的前端预检）", () => {
  assert.equal(checkSkillFile({ name: "SKILL.md", size: 10 }), null);
  assert.equal(checkSkillFile({ name: "pack.ZIP", size: MAX_UPLOAD_BYTES }), null);
  assert.equal(checkSkillFile({ name: "pack.zip", size: MAX_UPLOAD_BYTES + 1 }), "上传文件不能超过 4 MB");
  assert.equal(checkSkillFile({ name: "a.txt", size: 1 }), "只能上传 SKILL.md（.md）或 ZIP 技能包（.zip）");
  assert.equal(checkSkillFile({ name: "SKILL.md", size: 0 }), "文件是空的");
});

test("bytesToBase64：按 8192 字节分块，大文件不会爆栈，结果与 Buffer 一致", () => {
  const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
});

test("sortedFiles / fileKind / baseName", () => {
  const files = [
    { path: "scripts/run.py", size: 1, type: "text/plain" },
    { path: "assets/logo.png", size: 1, type: "image/png" },
    { path: "SKILL.md", size: 1, type: "text/plain" },
    { path: "references/data.xlsx", size: 1, type: "application/octet-stream" },
  ];
  assert.deepEqual(sortedFiles(files).map((f) => f.path), ["SKILL.md", "assets/logo.png", "references/data.xlsx", "scripts/run.py"]);
  assert.deepEqual(files.map(fileKind), ["text", "image", "text", "binary"]);
  assert.equal(baseName("references/data.xlsx"), "data.xlsx");
});

test("skillPills：版本号等宽、文件数、含脚本时警示", () => {
  const skill = res("s1", "skill", "landing-page-diagnosis", { version: "1.0", description: "d", files: [{ path: "SKILL.md" }, { path: "scripts/a.py" }] });
  assert.deepEqual(skillPills(skill).map((p) => [p.tone, p.label, !!p.mono]), [
    ["neutral", "v1.0", true],
    ["neutral", "2 个文件", false],
    ["warn", "含脚本", false],
  ]);
  // 按 Agent Skills 规范只有 scripts/ 下的脚本会被执行：平铺在根目录的（mii 官方包）不算含脚本，与 run_skill_script 同口径
  const flat = res("s2", "skill", "mii", { version: "1.0", description: "d", files: [{ path: "SKILL.md" }, { path: "export_meetings.py" }] });
  assert.ok(!skillPills(flat).some((p) => p.label === "含脚本"));
  const docsOnly = res("s3", "skill", "notes", { version: "1.0", description: "d", files: [{ path: "SKILL.md" }, { path: "references/a.md" }] });
  assert.ok(!skillPills(docsOnly).some((p) => p.label === "含脚本"));
  assert.deepEqual(filterSkills([skill], "LANDING").length, 1);
  assert.deepEqual(filterSkills([skill], "没有").length, 0);
});

test("中文界面的页签与字段名叫「技能」，不显示英文 Skills（docs/copy-style.md 术语表）", async () => {
  const { TAB_LABEL } = await import("../src/features/connections/model.ts");
  const { FIELD_LABEL } = await import("../src/features/agents/model.ts");
  assert.equal(TAB_LABEL.skills, "技能");
  assert.equal(FIELD_LABEL.skillIds, "技能");
});
