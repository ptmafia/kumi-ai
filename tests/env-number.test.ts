/** 调优用的数字环境变量：非法值告警并回落默认值，不静默变 0（LEGACY_MIGRATION_DELAY_MS、SESSION_REPLAY_CACHE_COMMITS） */
import test from "node:test";
import assert from "node:assert/strict";
import { envNonNegativeInt } from "../server/env-number.ts";

test("没设 / 空串：默认值，不告警", () => {
  const warned: string[] = [];
  assert.equal(envNonNegativeInt("X_MS", 1000, {}, (m) => warned.push(m)), 1000);
  assert.equal(envNonNegativeInt("X_MS", 1000, { X_MS: " " }, (m) => warned.push(m)), 1000);
  assert.deepEqual(warned, []);
});

test("合法的非负整数照用（0 也是合法值）", () => {
  const warned: string[] = [];
  assert.equal(envNonNegativeInt("X_MS", 1000, { X_MS: "0" }, (m) => warned.push(m)), 0);
  assert.equal(envNonNegativeInt("X_MS", 1000, { X_MS: " 2500 " }, (m) => warned.push(m)), 2500);
  assert.deepEqual(warned, []);
});

test("非法值（带单位、负数、小数、非数字）：告警并回落默认值", () => {
  for (const bad of ["15s", "-1", "1.5", "abc", "1e3"]) {
    const warned: string[] = [];
    assert.equal(envNonNegativeInt("X_MS", 1000, { X_MS: bad }, (m) => warned.push(m)), 1000, bad);
    assert.equal(warned.length, 1, bad);
    assert.match(warned[0], /X_MS/);
    assert.match(warned[0], /1000/);
  }
});
