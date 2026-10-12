import test from "node:test";
import assert from "node:assert/strict";
const { turnLimitReached } = await import("../server/engine/generation");


test("turnLimitReached：达到 maxTurns 为真，未达到为假，maxTurns 非正数视为不限", () => {
  assert.equal(turnLimitReached(2, 2), true);
  assert.equal(turnLimitReached(1, 2), false);
  assert.equal(turnLimitReached(99, 0), false);
});
