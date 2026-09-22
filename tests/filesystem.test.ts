import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-fs-"));
const { createLocalFileSystem } = await import("../server/studio/filesystem");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");

const root = mkdtempSync(join(tmpdir(), "pi-fs-root-"));
const fs = createLocalFileSystem(root);

test("写入后能读回同样的文本", async () => {
  const w = await fs.writeFile("a/b.txt", "你好", BACKGROUND_CONTEXT);
  assert.equal(w.ok, true, "写入应成功并自动建父目录");
  const r = await fs.readTextFile("a/b.txt", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, "你好");
});

test("appendFile 追加而不是覆盖（JSONL 存储依赖这个语义）", async () => {
  await fs.writeFile("log.jsonl", '{"a":1}\n', BACKGROUND_CONTEXT);
  await fs.appendFile("log.jsonl", '{"a":2}\n', BACKGROUND_CONTEXT);
  const r = await fs.readTextFile("log.jsonl", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, '{"a":1}\n{"a":2}\n');
});

test("路径穿越被拒绝", async () => {
  for (const bad of ["../escape.txt", "a/../../escape.txt", "/etc/passwd"]) {
    const r = await fs.writeFile(bad, "x", BACKGROUND_CONTEXT);
    assert.equal(r.ok, false, `${bad} 必须被拒绝`);
  }
});

test("readTextLines 支持 maxLines，用于大文件只读头部", async () => {
  await fs.writeFile("many.txt", "1\n2\n3\n4\n5\n", BACKGROUND_CONTEXT);
  const r = await fs.readTextLines(
    "many.txt",
    { maxLines: 2 },
    BACKGROUND_CONTEXT,
  );
  assert.ok(r.ok, "读取应成功");
  assert.deepEqual(r.value, ["1", "2"]);
});

test("renameFile 原子替换目标（fork 快照依赖这个语义）", async () => {
  await fs.writeFile("src.txt", "new", BACKGROUND_CONTEXT);
  await fs.writeFile("dst.txt", "old", BACKGROUND_CONTEXT);
  await fs.renameFile("src.txt", "dst.txt", BACKGROUND_CONTEXT);
  const r = await fs.readTextFile("dst.txt", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, "new");
});

// ---- 额外边界测试 ----

test("读取不存在的文件返回 err 而不是抛异常", async () => {
  const r = await fs.readTextFile("does/not/exist.txt", BACKGROUND_CONTEXT);
  assert.equal(r.ok, false, "不存在的文件应返回失败结果");
  if (!r.ok) {
    assert.equal(r.error.code, "not_found");
  }
});

test("写入空内容应成功，读回得到空字符串", async () => {
  const w = await fs.writeFile("empty.txt", "", BACKGROUND_CONTEXT);
  assert.equal(w.ok, true);
  const r = await fs.readTextFile("empty.txt", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, "");
});

test("路径含中文与空格时能正常写入读回", async () => {
  const w = await fs.writeFile(
    "文件夹 名/带 空格.txt",
    "内容 content",
    BACKGROUND_CONTEXT,
  );
  assert.equal(w.ok, true);
  const r = await fs.readTextFile("文件夹 名/带 空格.txt", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, "内容 content");
});

test("writeFile 覆盖而不是追加（与 appendFile 的语义形成对照）", async () => {
  await fs.writeFile("overwrite.txt", "第一次", BACKGROUND_CONTEXT);
  await fs.writeFile("overwrite.txt", "第二次", BACKGROUND_CONTEXT);
  const r = await fs.readTextFile("overwrite.txt", BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.equal(r.value, "第二次");
});

test("readTextLines 不传 maxLines 时返回全部行", async () => {
  const r = await fs.readTextLines("many.txt", undefined, BACKGROUND_CONTEXT);
  assert.ok(r.ok, "读取应成功");
  assert.deepEqual(r.value, ["1", "2", "3", "4", "5"]);
});

test("符号链接穿越根目录被拒绝（即便文本路径本身不含 ..）", async () => {
  const outside = mkdtempSync(join(tmpdir(), "pi-fs-outside-"));
  const outsideRoot = mkdtempSync(join(outside, "target-"));
  mkdirSync(join(root, "linkholder"), { recursive: true });
  symlinkSync(outsideRoot, join(root, "linkholder", "escape"));

  const w = await fs.writeFile(
    "linkholder/escape/pwned.txt",
    "x",
    BACKGROUND_CONTEXT,
  );
  assert.equal(w.ok, false, "经符号链接指向根目录之外的写入必须被拒绝");
});
