// 叙事收窄（docs/superpowers/specs/2026-10-25-h-design.md 第一节）：首页、上手、空状态用同一句话讲清「问数 + 每天主动发现 + 确认后执行」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NARRATIVE, NARRATIVE_FIRST } from "../shared/narrative.ts";
import { translate } from "../shared/i18n/index.ts";
import { COPY } from "../server/onboarding/copy.ts";

test("同一句话：三语都有，讲的是问数、每天告诉你哪里变了、确认后才动手", () => {
  assert.match(NARRATIVE, /问一句就有答案/);
  assert.match(NARRATIVE, /每天主动告诉你/);
  assert.match(NARRATIVE, /确认后它才动手/);
  for (const l of ["en", "ja"] as const) {
    const s = translate(l, NARRATIVE);
    assert.notEqual(s, NARRATIVE, l);
  }
  assert.match(translate("en", NARRATIVE), /only after you confirm/);
});

test("首页副标题与上手第一句用的就是这句；概念词不出现在第一屏", () => {
  const home = readFileSync(new URL("../src/features/home/HomePage.tsx", import.meta.url), "utf8");
  assert.match(home, /t\(NARRATIVE\)/);
  assert.doesNotMatch(home, /有什么想弄清的，直接问 Kumi/);
  // 上手里 Kumi 自己说，用第一人称的同一句（复核：第三人称读起来像念口号）
  const hello = translate("zh", COPY.ownerHello, { name: "小林", narrative: NARRATIVE_FIRST });
  assert.ok(hello.includes("我每天主动告诉你"), hello);
  const src = readFileSync(new URL("../server/onboarding/service.ts", import.meta.url), "utf8");
  assert.match(src, /narrative: tr\(NARRATIVE_FIRST\)/);
  assert.doesNotMatch(hello, /资产|本体/);
});
