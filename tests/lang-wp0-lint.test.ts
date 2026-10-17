// WP0 lint（设计 1.2「代码约束」）：按自然语言匹配的正则（含非 ASCII 字母、英文词的「或」、两个英文词连写），
// 必须有 i18n-ignore 注释写明「快路 / 结构」和「没命中」的后果。已有的按文件计数记在基线里，只许减少不许增加。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "scripts/lint-i18n-ignore.mjs");

function run(args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd: ROOT });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function fixture(files: Record<string, string>, baseline?: Record<string, number>) {
  const dir = mkdtempSync(join(tmpdir(), "kumi-lint-i18n-"));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  const base = join(dir, "baseline.json");
  writeFileSync(base, JSON.stringify(baseline ?? {}));
  return { dir, base, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("没写明快路 / 结构与后果的自然语言正则 → 报错并列出位置；写明了 → 通过", () => {
  const f = fixture({
    "shared/bad.ts": [
      "// i18n-ignore：按用户的话认意图",
      "export const WEEK = /上周|last week/;",
      "export const PAUSE = /\\b(?:pause|stop)\\b/i;",
      'export const R = new RegExp("本月|this month");',
    ].join("\n"),
    "shared/good.ts": [
      "// i18n-ignore：按用户的话认「上周」（快路：没命中只会变慢，模型照常按声明取数）",
      "export const WEEK = /上周|last week/;",
      "export const PAUSE = /\\b(?:pause|stop)\\b/i; // i18n-ignore：快路，没命中只少一个提示",
      "// i18n-ignore：词表（结构：固定协议字串，没命中就当没有这个标记）",
      "export const LIST = [",
      "  /已生效|applied/,",
      "  /待确认|pending/,",
      "];",
    ].join("\n"),
    "server/structure.ts": [
      "export const ISO = /^\\d{4}-\\d{2}-\\d{2}$/;",
      "export const KEY = /\\bsk-[A-Za-z0-9]{20,}/;",
      "export const CJK = /[\\u3040-\\u30ff一-龥]/;",
      "export const ID = /^#?[A-Za-z0-9_\\-:/.]{2,80}$/;",
    ].join("\n"),
  });
  try {
    const r = run(["--root", f.dir, "--baseline", f.base]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /shared\/bad\.ts:2/);
    assert.match(r.out, /shared\/bad\.ts:3/);
    assert.match(r.out, /shared\/bad\.ts:4/);
    assert.doesNotMatch(r.out, /good\.ts/);
    assert.doesNotMatch(r.out, /structure\.ts/);
  } finally {
    f.done();
  }
});

test("基线：已有的按文件计数放行；多了一处就报错；少了提示可以收紧（不报错）；--update 重写基线", () => {
  const body = ["export const A = /上周|last week/;", "export const B = /本月|this month/;"].join("\n");
  const f = fixture({ "shared/old.ts": body }, { "shared/old.ts": 2 });
  try {
    assert.equal(run(["--root", f.dir, "--baseline", f.base]).code, 0);
    writeFileSync(join(f.dir, "shared/old.ts"), body + "\nexport const C = /今天|today/;");
    const more = run(["--root", f.dir, "--baseline", f.base]);
    assert.equal(more.code, 1, more.out);
    assert.match(more.out, /shared\/old\.ts/);
    writeFileSync(join(f.dir, "shared/old.ts"), "export const A = /上周|last week/;");
    const less = run(["--root", f.dir, "--baseline", f.base]);
    assert.equal(less.code, 0, less.out);
    assert.match(less.out, /--update/);
    assert.equal(run(["--root", f.dir, "--baseline", f.base, "--update"]).code, 0);
    assert.deepEqual(JSON.parse(readFileSync(f.base, "utf8")), { "shared/old.ts": 1 });
  } finally {
    f.done();
  }
});

test("仓库本身通过（npm run lint）", () => {
  const r = run([]);
  assert.equal(r.code, 0, r.out);
});
