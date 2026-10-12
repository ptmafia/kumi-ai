import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve, sep } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "kumi-fs-"));
const { createLocalFileSystem } = await import("../server/engine/filesystem");
const { BACKGROUND_CONTEXT } = await import("@earendil-works/pi-agent-core");

const root = mkdtempSync(join(tmpdir(), "kumi-fs-root-"));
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

test("openTextLineReader 逐行读、标出最后一行有没有换行（pi 0.99 的 JSONL 存储靠它丢弃写了一半的记录）", async () => {
  await fs.writeFile("torn.jsonl", '{"a":1}\n{"a":2}\n{"a":', BACKGROUND_CONTEXT);
  const opened = await fs.openTextLineReader("torn.jsonl", BACKGROUND_CONTEXT);
  assert.ok(opened.ok, "打开应成功");
  const lines = [];
  for (;;) {
    const r = await opened.value.readLine(BACKGROUND_CONTEXT);
    assert.ok(r.ok);
    if (!r.value) break;
    lines.push(r.value);
  }
  await opened.value.close(BACKGROUND_CONTEXT);
  assert.deepEqual(lines, [
    { text: '{"a":1}', terminated: true },
    { text: '{"a":2}', terminated: true },
    { text: '{"a":', terminated: false },
  ]);
  assert.equal((await fs.openTextLineReader("../escape.txt", BACKGROUND_CONTEXT)).ok, false, "路径穿越同样被拒绝");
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
  const outside = mkdtempSync(join(tmpdir(), "kumi-fs-outside-"));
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

test("createTempDir 的 prefix 含 '..' 时不能越界（且不能在 root 之外真的建出目录）", async () => {
  // 用一个独立的 root，这样才能精确地对"root 之外"的目录做前后快照对比，
  // 不受共享 root 上其它用例的干扰。
  const tempRoot = mkdtempSync(join(tmpdir(), "kumi-fs-tempdir-esc-"));
  const testFs = createLocalFileSystem(tempRoot);
  const absTempRoot = resolve(tempRoot);

  // 漏洞触发时，resolve(absRoot, "..") 会先解析成 absRoot 的父目录，
  // mkdtemp 随后把随机后缀直接拼到这个父目录路径的最后一段上，
  // 也就是在"父目录的父目录"里真的多出一个条目——快照这一层来验证副作用。
  const grandparent = dirname(dirname(absTempRoot));
  const before = new Set(readdirSync(grandparent));

  const r = await testFs.createTempDir("..", BACKGROUND_CONTEXT);
  assert.equal(r.ok, false, "prefix 为 '..' 时必须被拒绝");

  const after = new Set(readdirSync(grandparent));
  assert.deepEqual(
    after,
    before,
    "不允许在 root 之外真的创建出临时目录（哪怕返回值已经报错）",
  );
});

// ---- Fix 2: 绝对路径不应被无条件拒绝，只要解析后仍在 root 内 ----

test("root 内的绝对路径可以正常写入并读回（Core 接口允许调用方传绝对路径）", async () => {
  const absPath = resolve(root, "abs-inside/inside.txt");
  const w = await fs.writeFile(absPath, "绝对路径内容", BACKGROUND_CONTEXT);
  assert.equal(w.ok, true, `root 内的绝对路径写入应成功，实际: ${JSON.stringify(w)}`);
  const r = await fs.readTextFile(absPath, BACKGROUND_CONTEXT);
  assert.ok(r.ok, "root 内的绝对路径读取应成功");
  assert.equal(r.value, "绝对路径内容");
});

test("root 之外的绝对路径仍然被拒绝（不能因为放开绝对路径就丢了 root 边界）", async () => {
  const r = await fs.writeFile("/etc/passwd", "x", BACKGROUND_CONTEXT);
  assert.equal(r.ok, false, "root 之外的绝对路径必须被拒绝");
});

test("前缀混淆的绝对路径（root 的兄弟目录，共享字符串前缀）被拒绝", async () => {
  // 例如 root=/tmp/kumi-fs-root-XYZ 时，/tmp/kumi-fs-root-XYZ-evil/x.txt 是裸
  // startsWith(absRoot) 会误判为"在 root 内"的经典前缀混淆陷阱。
  const confusingPath = `${resolve(root)}-evil/x.txt`;
  const r = await fs.writeFile(confusingPath, "x", BACKGROUND_CONTEXT);
  assert.equal(r.ok, false, "前缀混淆的绝对路径必须被拒绝");
});

test("createTempFile 的 prefix/suffix 含 '..' 时同样不越界（护栏：防止两个方法被顺手改坏）", async () => {
  const r = await fs.createTempFile(
    { prefix: "..", suffix: ".." },
    BACKGROUND_CONTEXT,
  );
  assert.ok(r.ok, "prefix/suffix 含 '..' 时 createTempFile 仍应成功（因为它天然不越界）");
  if (r.ok) {
    const rootWithSep = resolve(root).endsWith(sep)
      ? resolve(root)
      : resolve(root) + sep;
    assert.ok(
      r.value.startsWith(rootWithSep),
      `结果必须仍在 root 之内，实际是: ${r.value}`,
    );
  }
});
