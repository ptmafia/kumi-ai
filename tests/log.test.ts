/** 结构化日志：JSON 一行一条（ts/level/msg/字段/错误栈），按级别过滤，密钥脱敏。 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createLogger, guardStdio, safeWrite, streamBroken, refreshLogRedaction } from "../server/log.ts";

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

test("稳定性审查 M23：平台模型 Key 的脱敏列表只在首次 / 刷新时读环境变量，不是每写一行都枚举一遍", () => {
  process.env.KUMI_MODEL_KEY_M23TEST = "plat-key-m23-abcdef";
  refreshLogRedaction();
  const real = process.env;
  let enumerations = 0;
  process.env = new Proxy(real, {
    ownKeys(t) {
      enumerations++;
      return Reflect.ownKeys(t);
    },
  });
  try {
    const { lines, log } = capture({ format: "json", level: "info" });
    for (let i = 0; i < 50; i++) log.info("调用 plat-key-m23-abcdef 失败");
    assert.ok(lines.every((l) => !l.includes("plat-key-m23-abcdef") && l.includes("[redacted]")), "照样脱敏");
    assert.ok(enumerations <= 1, `写 50 行枚举了 ${enumerations} 次环境变量`);
  } finally {
    process.env = real;
  }
  // 环境变了（测试里改 env）：刷新后按新的列表脱敏
  process.env.KUMI_MODEL_KEY_M23TEST2 = "plat-key-m23-second";
  refreshLogRedaction();
  const { lines, log } = capture({ format: "json", level: "info" });
  log.info("x plat-key-m23-second y");
  assert.doesNotMatch(lines[0], /plat-key-m23-second/);
  delete process.env.KUMI_MODEL_KEY_M23TEST;
  delete process.env.KUMI_MODEL_KEY_M23TEST2;
  refreshLogRedaction();
});

test("稳定性审查 I5：输出流报 EPIPE 后不再写，也不抛出", () => {
  const writes: string[] = [];
  const s = Object.assign(new EventEmitter(), { write: (t: string) => (writes.push(t), true), destroyed: false, writableEnded: false }) as unknown as NodeJS.WritableStream;
  guardStdio([s]);
  safeWrite(s, "a\n");
  assert.deepEqual(writes, ["a\n"]);
  // 没有 guardStdio 时这个 error 事件会变成未捕获异常
  s.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  assert.equal(streamBroken(s), true);
  safeWrite(s, "b\n");
  assert.deepEqual(writes, ["a\n"], "断了之后不再写");
  // 同步抛出的写错误也吞掉
  const t = Object.assign(new EventEmitter(), { write: () => { throw Object.assign(new Error("EPIPE"), { code: "EPIPE" }); } }) as unknown as NodeJS.WritableStream;
  guardStdio([t]);
  assert.doesNotThrow(() => safeWrite(t, "c\n"));
  assert.equal(streamBroken(t), true);
});
