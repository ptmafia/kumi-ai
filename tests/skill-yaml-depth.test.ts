// 安全审计 2026-10-16 §4.10：yaml 2.8.2 遇到嵌套很深的集合会栈溢出（GHSA-48c2-rrv3-qjmp），技能包的 frontmatter 由用户上传。
// 升到 2.8.3+ 以后：嵌套过深按 YAML 格式错误拒绝（400），不再抛 RangeError 打到调用栈外面。
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSkill } from "../server/skills.ts";

test("技能 frontmatter 嵌套很深：按 YAML 格式不正确拒绝（400），不栈溢出", () => {
  for (const deep of ["[".repeat(200_000), "{a: ".repeat(100_000), "- ".repeat(100_000) + "x"]) {
    const text = `---\nname: deep-skill\ndescription: d\nmetadata: ${deep}\n---\n正文`;
    assert.throws(
      () => parseSkill(text),
      (e: any) => !(e instanceof RangeError) && e.status === 400,
    );
  }
  // 正常的照常解析
  assert.equal(parseSkill("---\nname: ok-skill\ndescription: 正常\nmetadata:\n  a: b\n---\n正文").name, "ok-skill");
});
