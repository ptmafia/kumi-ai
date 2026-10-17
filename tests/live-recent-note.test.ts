// 实时数据算「昨天 / 今天」时说明「平台数据可能还在更新」（走查 2026-10-15 P3-5：「昨天」的花费几分钟内有几分钱漂移）。
// 乔布斯评审 2026-10-17 P0-3：这句和取数时间一起从正文挪到卡片上（来源行下的提示），模型不再在正文里复述。
import test from "node:test";
import assert from "node:assert/strict";
import { KUMI_PROMPT } from "../server/engine/kumi.ts";
import { liveAnswerNote } from "../server/ontology/tools.ts";
import { recentLive } from "../src/features/cards/sources.ts";

const at = Date.UTC(2026, 9, 15, 3, 0); // 10/15 11:00（Asia/Shanghai）
const tz = "Asia/Shanghai";
const metric = (to: string, fetchedAt = at) => ({ name: "spend", title: "花费", perspective: "platform", version: 1, scope: "core", mode: "live", platforms: ["Meta"], fetchedAt, explain: { period: { from: to, to }, timezone: tz, complete: true } }) as never;

test("Kumi 系统提示词：「平台数据可能还在更新」在卡片上，正文不复述", () => {
  assert.match(KUMI_PROMPT, /「平台数据可能还在更新」都在卡片的来源行/);
});

test("liveAnswerNote：不再让模型写取数时间或「平台数据可能还在更新」", () => {
  for (const period of [{ from: "2026-10-14", to: "2026-10-14" }, { from: "2026-10-05", to: "2026-10-11" }]) {
    const note = liveAnswerNote(at, period, tz);
    assert.doesNotMatch(note, /截至 10\/15 11:00 实时查询/);
    assert.doesNotMatch(note, /加半句/);
  }
});

test("卡片：期间含今天或昨天时提示还在更新；更早的不提示", () => {
  assert.equal(recentLive(metric("2026-10-14")), true);
  assert.equal(recentLive(metric("2026-10-15")), true);
  assert.equal(recentLive(metric("2026-10-11")), false);
});

test("卡片：按指标时区判断「昨天」（UTC 已是 10/15、上海已是 10/16 时，10/14 不算昨天）", () => {
  const late = Date.UTC(2026, 9, 15, 17, 0); // 上海 10/16 01:00
  assert.equal(recentLive(metric("2026-10-14", late)), false);
  assert.equal(recentLive(metric("2026-10-15", late)), true);
});
