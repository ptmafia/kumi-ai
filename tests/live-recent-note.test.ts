// 实时数据算「昨天 / 今天」时说明「平台数据可能还在更新」（走查 2026-10-15 P3-5：「昨天」的花费几分钟内有几分钱漂移，回答没有说明）。
// 平台（Meta 等）当天和前一天的数据还会回填，同一个问题隔几分钟再问数字会略有变化。只加一句，不啰嗦；不改取数逻辑。
import test from "node:test";
import assert from "node:assert/strict";
import { KUMI_PROMPT } from "../server/engine/kumi.ts";
import { liveAnswerNote } from "../server/ontology/tools.ts";

const at = Date.UTC(2026, 9, 15, 3, 0); // 10/15 11:00（Asia/Shanghai）
const tz = "Asia/Shanghai";

test("Kumi 系统提示词：实时数据算今天 / 昨天时加一句「平台数据可能还在更新」", () => {
  assert.match(KUMI_PROMPT, /今天或昨天[^。\n]*平台数据可能还在更新/);
});

test("liveAnswerNote：期间含今天或昨天时提醒加一句「平台数据可能还在更新」", () => {
  for (const period of [{ from: "2026-10-14", to: "2026-10-14" }, { from: "2026-10-15", to: "2026-10-15" }, { from: "2026-10-08", to: "2026-10-14" }]) {
    const note = liveAnswerNote(at, period, tz);
    assert.match(note, /截至 10\/15 11:00 实时查询/);
    assert.match(note, /平台数据可能还在更新/, JSON.stringify(period));
  }
});

test("liveAnswerNote：更早的期间不加这句（只写取数时间）", () => {
  const note = liveAnswerNote(at, { from: "2026-10-05", to: "2026-10-11" }, tz);
  assert.match(note, /截至 10\/15 11:00 实时查询/);
  assert.doesNotMatch(note, /还在更新/);
});

test("liveAnswerNote：按用户时区判断「昨天」（UTC 已是 10/15、上海已是 10/16 时，10/14 不算昨天）", () => {
  const late = Date.UTC(2026, 9, 15, 17, 0); // 上海 10/16 01:00
  assert.doesNotMatch(liveAnswerNote(late, { from: "2026-10-14", to: "2026-10-14" }, tz), /还在更新/);
  assert.match(liveAnswerNote(late, { from: "2026-10-15", to: "2026-10-15" }, tz), /还在更新/);
});
