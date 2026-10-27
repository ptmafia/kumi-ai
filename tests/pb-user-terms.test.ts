/**
 * 用户可见文字里不出现内部术语（本体实测 2026-10-27 P0-5：对话里出现了「本体搭建模式」「场景本体」「数据表资产」「query_table」）：
 *   - 回答的外露核对（质量把关 leak）认出这几种系统用语，补一轮请模型按业务说法重写（用户自己打过的词不算）；
 *   - 来源之一：提议改本体被退回时，给模型的说明叫它「请用户让 Kumi 进入本体搭建」——改成 Kumi 自己进搭建、不跟用户提「搭建模式」；
 *   - 扫描会话里给用户的固定文案（会话、卡片、首页、上手、通知）：不出现工具名与这些系统用语。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { implementationLeaks } from "../shared/implementation-leak.ts";
import { KNOWN_TOOLS } from "../shared/tool-markup.ts";
import { leakReminder, LEAK_REMINDERS } from "../shared/run-guard.ts";

test("回答里的系统用语算外露：本体搭建模式、搭建模式、数据表资产、集成搭建、工具名（反引号里的也算）；用户自己说过的不算；界面上的叫法「场景本体」不算", () => {
  assert.deepEqual(implementationLeaks("「线索」场景本体已经发布，现在就可以问。", { answer: true }), []);
  const cases: [string, string][] = [
    ["抱歉，我不能直接修改团队本体。我目前不在本体搭建模式，只能提出更改建议。", "本体搭建模式"],
    ["建议您将这份文件保存为工作空间的数据表资产。", "数据表资产"],
    ["由于目前系统集成工具 `query_table` 暂不支持直接对附件聚合查询", "query_table"],
    ["我需要先结束当前的「CRM线索上传」集成搭建。", "集成搭建"],
  ];
  for (const [text, word] of cases) assert.ok(implementationLeaks(text, { answer: true }).includes(word), `${word}：${JSON.stringify(implementationLeaks(text, { answer: true }))}`);
  assert.deepEqual(implementationLeaks("本体搭建模式怎么进？你直接告诉我", { answer: true, question: "本体搭建模式怎么进？" }), [], "用户自己说的不算");
  // 补一轮的提醒：点名这几个词、请按业务说法重写
  const r = leakReminder("zh", ["本体搭建模式"]);
  assert.ok(r.startsWith(LEAK_REMINDERS.zh.head), r);
  assert.match(r, /本体搭建模式/);
});

test("提议改本体被退回时，给模型的说明不再让用户「进入本体搭建」", async () => {
  const { agentRefusal } = await import("../server/ontology/change-tools.ts");
  const kumi = agentRefusal("这批变更还不能保存", { canBuild: true });
  assert.match(kumi, /start_build/, "Kumi 自己进搭建");
  assert.doesNotMatch(kumi, /请他让 Kumi 进入本体搭建/);
  const other = agentRefusal("这批变更还不能保存", { canBuild: false });
  assert.doesNotMatch(other, /让 Kumi 进入本体搭建|本体页「让 Kumi 完善」/, "不叫用户去进搭建");
  assert.match(other, /不要跟用户提「搭建模式」/);
});

/** 会话、卡片、首页、上手、通知里写给用户的固定文案（t / msg 包着的源文案） */
function userCopy(): { file: string; text: string }[] {
  const roots = ["src/features/conversation", "src/features/cards", "src/features/home", "src/features/onboarding", "src/features/hatch", "server/onboarding", "src/app/notifications.ts", "shared/today.ts"];
  const out: { file: string; text: string }[] = [];
  const walk = (p: string): string[] => (statSync(p).isDirectory() ? readdirSync(p).flatMap((f) => walk(join(p, f))) : [p]);
  for (const r of roots)
    for (const f of walk(r)) {
      if (!/\.(ts|tsx)$/.test(f) || f.includes("generated")) continue;
      for (const m of readFileSync(f, "utf8").matchAll(/\b(?:t|msg)\("((?:[^"\\]|\\.)*)"/g)) out.push({ file: f, text: m[1] });
    }
  return out;
}

test("给用户的固定文案里没有工具名和系统用语（搭建模式、数据表资产、集成搭建）", () => {
  const copy = userCopy();
  assert.ok(copy.length > 500, `扫到的文案太少：${copy.length}`);
  const bad: string[] = [];
  for (const { file, text } of copy) {
    for (const tool of KNOWN_TOOLS) if (new RegExp(`(?<![A-Za-z_])${tool}(?![A-Za-z_])`).test(text)) bad.push(`${file}：${tool}：${text.slice(0, 60)}`);
    for (const w of ["搭建模式", "数据表资产", "集成搭建"]) if (text.includes(w)) bad.push(`${file}：${w}：${text.slice(0, 60)}`);
  }
  assert.deepEqual(bad, []);
});
