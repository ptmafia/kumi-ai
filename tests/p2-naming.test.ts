/**
 * p2 打磨 6：「规则」与「自动规则」叫法统一成产品现行的「自动规则」（英 Automated rule / 日 自動ルール）。
 * 孵化环格子、悬停卡、首页「今天」说明、上手话术与诞生记录用同一个叫法；分组 / 验证 / ID 映射规则是别的东西，不在这里。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const FILES = ["src/features/hatch/model.ts", "src/features/onboarding/HatchCard.tsx", "src/features/onboarding/BirthCard.tsx", "src/features/home/Today.tsx", "server/onboarding/copy.ts"];

test("孵化与上手的界面文案里不再单说「规则」：一律「自动规则」", () => {
  const stale = [/"hatch::规则"/, /"hatch::看规则"/, /"hatch::建第一条规则"/, /"hatch::建好第一条规则后亮起"/, /本体、规则都长出来了/, /(?<!自动)规则提醒和授权/, /、规则提醒、/, /也会通知你。规则在「自动化」里/];
  for (const f of FILES) for (const re of stale) assert.doesNotMatch(read(f), re, `${f} 里还有 ${re}`);
});

test("孵化环的格子名与诞生记录的类别是同一个词", async () => {
  const { msg } = await import("../shared/i18n/index.ts");
  const { CELL_LABEL } = await import("../src/features/hatch/model.ts");
  assert.equal(CELL_LABEL.rule, msg("hatch::自动规则"));
  assert.match(read("src/features/onboarding/BirthCard.tsx"), /rule: msg\("hatch::自动规则"\)/);
});

test("英日译文：Automated rule / 自動ルール", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  assert.equal(translate("en", "hatch::自动规则"), "Automated rule");
  assert.equal(translate("ja", "hatch::自动规则"), "自動ルール");
  assert.equal(translate("en", "hatch::看自动规则"), "View automated rules");
  assert.equal(translate("ja", "hatch::建第一条自动规则"), "最初の自動ルールを作る");
});

test("英文同样叫 automated rule：上手话术与首页说明", async () => {
  const { translate } = await import("../shared/i18n/index.ts");
  const { COPY } = await import("../server/onboarding/copy.ts");
  for (const k of ["hatchGeneric", "hatchMisread", "hatchGrown"] as const) assert.match(translate("en", COPY[k], { role: "Paid ads", platform: "Meta" }), /automated rule alerts/);
  assert.match(translate("en", "today::每天早上先替你看一遍昨天的关键数；指标异常、自动规则提醒、要你拍板的事都放在这里，每条都写清为什么。"), /automated rule alerts/);
});
