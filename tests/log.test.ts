/** 结构化日志：JSON 一行一条（ts/level/msg/字段/错误栈），按级别过滤，密钥脱敏。 */
import test from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../server/log.ts";

function capture(opts: Parameters<typeof createLogger>[0]) {
  const lines: string[] = [];
  return { lines, log: createLogger({ ...opts, write: (l) => lines.push(l) }) };
}

test("json 格式：一行一个 JSON，带 ts / level / msg / 字段；error 带 stack", () => {
  const { lines, log } = capture({ format: "json", level: "info" });
  log.info("服务已启动", { port: 3008 });
  log.error("请求失败", { reqId: "r1", err: new Error("boom") });
  const a = JSON.parse(lines[0]);
  assert.equal(a.level, "info");
  assert.equal(a.msg, "服务已启动");
  assert.equal(a.port, 3008);
  assert.ok(a.ts);
  const b = JSON.parse(lines[1]);
  assert.equal(b.err.message, "boom");
  assert.match(b.err.stack, /Error: boom/);
});

test("按级别过滤", () => {
  const { lines, log } = capture({ format: "json", level: "warn" });
  log.debug("d");
  log.info("i");
  log.warn("w");
  assert.equal(lines.length, 1);
});

test("密钥脱敏：消息、字段、错误里的 sk- / Bearer token 都遮住", () => {
  const { lines, log } = capture({ format: "json", level: "info" });
  log.warn("调用失败 Authorization: Bearer abcdefghijklmnop", { body: "key=sk-1234567890abcdef", err: new Error("401 sk-zzzzzzzzzzzz") });
  assert.doesNotMatch(lines[0], /abcdefghijklmnop|sk-1234567890abcdef|sk-zzzzzzzzzzzz/);
  assert.match(lines[0], /\[redacted\]/);
});

test("pretty 格式：人读的一行", () => {
  const { lines, log } = capture({ format: "pretty", level: "info" });
  log.info("你好", { a: 1 });
  assert.match(lines[0], /INFO.*你好.*a=1/);
});
