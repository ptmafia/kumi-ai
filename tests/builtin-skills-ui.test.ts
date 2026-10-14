/**
 * 走查 K-21：内置技能（skill-creator、app-creator、integration-creator）在界面上用本地化的显示名与说明，标识只在详情里出现；
 * 构建类内置技能由 Agent 的开关提供：普通技能的勾选里不列它们的资源（已经勾上的仍列出来，好取消）；编辑页另有「内置技能」一组
 * （开关的视图，tests/builtin-skills-shared.test.ts）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../shared/i18n/index.ts";
import { BUILTIN_SKILL_TEXT, assetDisplayName, bindableSkills, isBuiltinSkill, skillDescription, skillDisplayName } from "../src/features/connections/skills/builtin.ts";
import { commandsFor } from "../src/features/conversation/slash.ts";

const skill = (id: string, name: string, builtin = false, description = "中文说明，含 save_integration 等工具名") =>
  ({ id, kind: "skill", name, data: { description, frontmatter: builtin ? { name, metadata: { builtin: "true" } } : { name }, files: [], version: "1.0" } }) as any;
const builtins = [skill("s1", "skill-creator", true), skill("s2", "app-creator", true), skill("s3", "integration-creator", true)];
const mine = skill("s4", "landing-page-diagnosis", false, "落地页诊断");
// 用户自己上传、恰好同名的技能不是内置技能
const impostor = skill("s5", "app-creator", false, "我自己的");

test("isBuiltinSkill：名字是内置的、frontmatter 标了 builtin 才算", () => {
  assert.deepEqual(builtins.map(isBuiltinSkill), [true, true, true]);
  assert.equal(isBuiltinSkill(mine), false);
  assert.equal(isBuiltinSkill(impostor), false);
});

test("内置技能的显示名、说明走 i18n（中英日都有，说明里不出现工具名）；普通技能原样", () => {
  // UX 审查 #12：名字与「+」菜单同一组动词；说明写「X 时 Kumi 自动用」，不写已删掉的 Agent 开关，不中英混写
  assert.equal(skillDisplayName(builtins[2]), "接入数据");
  assert.equal(skillDisplayName(builtins[0]), "新建技能");
  assert.match(skillDescription(builtins[2]), /接入数据时 Kumi 自动用。$/);
  for (const { name, description } of Object.values(BUILTIN_SKILL_TEXT)) {
    assert.doesNotMatch(translate("zh", description), /开启「|自动带上/);
    assert.doesNotMatch(translate("zh", name) + translate("zh", description), /(^|[^A-Za-z.])[a-z]{3,}\b/, "不中英混写（中文里夹着 brief 这样的小写英文词；品牌名、文件名除外）");
  }
  // 普通技能显示 SKILL.md 的标题；没有标题时把标识变得可读（一致性审查附录 A-9：不露 landing-page-diagnosis）
  assert.equal(skillDisplayName(mine), "Landing page diagnosis");
  assert.equal(skillDisplayName({ ...mine, data: { ...mine.data, title: "落地页诊断" } }), "落地页诊断");
  assert.equal(skillDescription(mine), "落地页诊断");
  assert.doesNotMatch(skillDescription(builtins[2]), /save_integration|中文说明/);
  for (const name of Object.keys(BUILTIN_SKILL_TEXT)) {
    const { name: label, description } = BUILTIN_SKILL_TEXT[name];
    for (const lang of ["en", "ja"] as const) {
      assert.notEqual(translate(lang, label), label, `${name} 的显示名缺 ${lang}`);
      assert.notEqual(translate(lang, description), description, `${name} 的说明缺 ${lang}`);
      assert.doesNotMatch(translate(lang, description), /save_integration|publish_app|create_skill/);
      if (lang === "en") assert.doesNotMatch(translate(lang, description), /[一-鿿]/);
    }
  }
});

test("bindableSkills：Agent 的技能勾选里没有内置技能，已经勾上的仍列出", () => {
  const all = [...builtins, mine];
  assert.deepEqual(bindableSkills(all, []).map((s) => s.id), ["s4"]);
  assert.deepEqual(bindableSkills(all, ["s3"]).map((s) => s.id), ["s3", "s4"]);
});

test("斜杠菜单：内置技能的说明按界面语言显示（命令名仍是标识）", () => {
  const agent = { id: "a", kind: "agent", name: "a", data: { skillIds: [], promptTemplates: [], integrationCreator: true } } as any;
  const cmds = commandsFor(agent, builtins, { sandbox: false, publish: false });
  const c = cmds.find((x) => x.name === "integration-creator")!;
  assert.equal(c.description, skillDescription(builtins[2]));
});

test("资产库列表：内置技能显示本地化名字，其余原样", () => {
  assert.equal(assetDisplayName({ kind: "skill", name: "app-creator", summary: { builtin: true } }), "新建应用");
  assert.equal(assetDisplayName({ kind: "skill", name: "app-creator", summary: { builtin: false } }), "App creator");
  assert.equal(assetDisplayName({ kind: "skill", name: "landing-page-diagnosis", summary: { builtin: false, title: "落地页诊断" } }), "落地页诊断");
  assert.equal(assetDisplayName({ kind: "page", name: "周报", summary: {} }), "周报");
});
