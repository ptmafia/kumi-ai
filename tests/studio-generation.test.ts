import test from "node:test";
import assert from "node:assert/strict";
const { patchPayload, turnLimitReached } = await import("../server/studio/generation");

const openai = (compat: any = {}) => ({ api: "openai-completions", compat, maxTokens: 4096 }) as any;
const anthropic = (compat: any = {}) => ({ api: "anthropic-messages", compat, maxTokens: 4096 }) as any;

test("openai-completions：写入 temperature 与 max_tokens（默认字段）", () => {
  const out: any = patchPayload({ model: "m", messages: [] }, openai(), { temperature: 0.7, maxTokens: 800 });
  assert.equal(out.temperature, 0.7);
  assert.equal(out.max_tokens, 800);
  assert.equal(out.max_completion_tokens, undefined);
  assert.deepEqual(out.messages, []);
});

test("openai-completions：compat.maxTokensField=max_completion_tokens 时写另一个字段", () => {
  const out: any = patchPayload({ messages: [] }, openai({ maxTokensField: "max_completion_tokens" }), { temperature: 0.2, maxTokens: 500 });
  assert.equal(out.max_completion_tokens, 500);
  assert.equal(out.max_tokens, undefined);
});

test("openai-completions：maxTokens 为 0 时不写上限字段", () => {
  const out: any = patchPayload({}, openai(), { temperature: 0.2, maxTokens: 0 });
  assert.equal(out.max_tokens, undefined);
  assert.equal(out.temperature, 0.2);
});

test("anthropic-messages：只写 temperature，max_tokens 已由 model.maxTokens 决定，不覆盖", () => {
  const out: any = patchPayload({ max_tokens: 4096 }, anthropic(), { temperature: 0.5, maxTokens: 800 });
  assert.equal(out.temperature, 0.5);
  assert.equal(out.max_tokens, 4096);
});

test("anthropic-messages：开了 thinking 或模型声明不支持 temperature 时不写", () => {
  const thinking: any = patchPayload({ thinking: { type: "enabled" } }, anthropic(), { temperature: 0.5, maxTokens: 1 });
  assert.equal(thinking.temperature, undefined);
  const unsupported: any = patchPayload({}, anthropic({ supportsTemperature: false }), { temperature: 0.5, maxTokens: 1 });
  assert.equal(unsupported.temperature, undefined);
});

test("未知协议（demo）：原样返回同一个对象，不报错", () => {
  const p = { anything: 1 };
  assert.equal(patchPayload(p, { api: "studio-demo" } as any, { temperature: 0.3, maxTokens: 1 }), p);
});

test("payload 不是对象时原样返回", () => {
  assert.equal(patchPayload("x", openai(), { temperature: 0.3, maxTokens: 1 }), "x");
  assert.equal(patchPayload(null, openai(), { temperature: 0.3, maxTokens: 1 }), null);
});

test("turnLimitReached：达到 maxTurns 为真，未达到为假，maxTurns 非正数视为不限", () => {
  assert.equal(turnLimitReached(2, 2), true);
  assert.equal(turnLimitReached(1, 2), false);
  assert.equal(turnLimitReached(99, 0), false);
});
