// E-repro（语言无关设计 §6.3）：审计例句的回归用例，放在 tests/fixtures/lang-repro/<负责的 WP>.json。
// 每条例句标了负责的 WP 与状态：todo（那个 WP 还没做完）/ must_pass（已经修好，CI 必须通过）。各 WP 完成时把自己那部分改成 must_pass，
// 并在下面的 CHECKERS 里登记判法（kind）。这里只跑 must_pass；todo 只做格式检查，不影响构建。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gateTraceOf, replyLanguage, REPLY_LANGS, type ReplyLang } from "../shared/eval-gate.ts";
import { WP5_CHECKERS } from "./lang-wp5-checkers.ts";

const DIR = new URL("./fixtures/lang-repro/", import.meta.url).pathname;
const LANGS = new Set(["zh", "en", "ja", "ko", "es", "de", "fr", "pt-BR", "th", "vi", "id", "zh-en", "ja-en", "ko-en", "es-en", "multi"]);
const KINDS = new Set(["user_message", "column_header", "model_answer", "card_label", "card_row", "option_text", "memory_text", "tool_args", "number", "date", "other"]);

type Item = { id: string; row: number; class: "A" | "B" | "C"; lang: string; input: string; inputKind: string; expect: string; now: string; status: "todo" | "must_pass"; check?: { kind: string; [k: string]: unknown } };
const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
const all = files.flatMap((f) => {
  const d = JSON.parse(readFileSync(join(DIR, f), "utf8")) as { wp: string; items: Item[] };
  return d.items.map((it) => ({ ...it, wp: d.wp, file: f }));
});

/** 各 WP 的判法：返回问题（空数组 = 通过） */
const msg = (role: "user" | "assistant", text: string) => ({ role, runId: "r", data: { role, content: [{ type: "text", text }] } });
const CHECKERS: Record<string, (c: Record<string, unknown>) => string[]> = {
  // WP2 · #54：评测的回答语言按文字系统判；拉丁字母语言之间交给离线评委
  reply_script: (c) => {
    const lang = c.lang as ReplyLang;
    if (!(REPLY_LANGS as readonly string[]).includes(lang)) return [`不认识的语言 ${lang}`];
    const t = gateTraceOf([msg("user", String(c.user)), msg("assistant", String(c.reply))] as never);
    const s = replyLanguage(t, lang)!;
    return s.pass === c.pass ? [] : [`期望 ${c.pass ? "通过" : "不通过"}，实际 ${s.pass ? "通过" : "不通过"}（${s.reason}）`];
  },
  // WP5 · #2 #3 #27 #31 #35 #92 #105 #109：卡片结构字段（period / _date / _role / field / limit / compare / 退订按结构）
  ...WP5_CHECKERS,
};

test("E-repro 例句格式：字段齐全、id 唯一、状态合法、must_pass 都有判法", () => {
  assert.ok(all.length >= 300, `例句太少：${all.length}`);
  const ids = new Set<string>();
  const bad: string[] = [];
  for (const it of all) {
    if (ids.has(it.id)) bad.push(`${it.id} 重复`);
    ids.add(it.id);
    if (!Number.isInteger(it.row) || it.row < 1 || it.row > 156) bad.push(`${it.id} 行号 ${it.row}`);
    if (!["A", "B", "C"].includes(it.class)) bad.push(`${it.id} 类别 ${it.class}`);
    if (!LANGS.has(it.lang)) bad.push(`${it.id} 语言 ${it.lang}`);
    if (!KINDS.has(it.inputKind)) bad.push(`${it.id} 输入种类 ${it.inputKind}`);
    if (!it.input || !it.expect || !it.now) bad.push(`${it.id} 缺 input / expect / now`);
    if (!["todo", "must_pass"].includes(it.status)) bad.push(`${it.id} 状态 ${it.status}`);
    if (it.status === "must_pass" && !(it.check && CHECKERS[it.check.kind])) bad.push(`${it.id} 是 must_pass 但没有登记判法`);
    if (!/^(WP\d+|进行中 .+|不改)$/.test(it.wp)) bad.push(`${it.file} 的 wp 写法 ${it.wp}`);
  }
  assert.deepEqual(bad, []);
});

test("E-repro 例句挂在设计 §4 指定的负责方名下", () => {
  const design = readFileSync(new URL("../docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md", import.meta.url), "utf8");
  const sec = design.slice(design.indexOf("## 4. 156 处逐条归类"), design.indexOf("## 5. 迁移顺序"));
  const owner = new Map<number, string>();
  for (const line of sec.split("\n")) {
    const m = /^\|\s*(\d+)\s*\|.*\|\s*([^|]+?)\s*\|\s*$/.exec(line);
    if (m) owner.set(Number(m[1]), m[2]);
  }
  const bad = all.filter((it) => { const o = owner.get(it.row); return !o || !o.includes(it.wp.replace(/^进行中 /, "")); }).map((it) => `${it.id}：文件 ${it.wp}，设计 ${owner.get(it.row)}`);
  assert.deepEqual(bad, []);
});

for (const it of all.filter((x) => x.status === "must_pass"))
  test(`E-repro ${it.wp} #${it.row} ${it.id}（${it.lang}）：${it.expect}`, () => {
    assert.deepEqual(CHECKERS[it.check!.kind](it.check!), []);
  });
