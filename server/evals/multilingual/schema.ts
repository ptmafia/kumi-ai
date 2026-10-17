// 多语言评估集的数据格式（设计 §6.2）：标签挂在「意图规格」上（specs.jsonl），各语言的文字（texts.<lang>.jsonl）只引用规格 id。
// 读写都走这里：gen.ts / check.ts / run-decide.ts / run-declare.ts、稳定性用例（scripts/stability/cases.mjs 的 ML-*）、tests/lang-wp2-*.test.ts。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LANGS, isLang, type Lang } from "./langs.ts";

export const DIR = new URL(".", import.meta.url).pathname;

export const SPEC_KINDS = ["pick", "intent", "route", "leak", "pii", "stab"] as const;
export type SpecKind = (typeof SPEC_KINDS)[number];

/**
 * 一条意图规格。gold 用「|」分隔几种都可接受的答案（pick：one:<slug> / ask:<a,b> / none；intent：WP13 的类别；route：fast / normal / deep；
 * leak：true / false；pii：none / contact / identity / sensitive；stab：判分方式，见 scripts/stability/cases.mjs 的 ML-*）。
 */
export type Spec = {
  id: string;
  kind: SpecKind;
  gold: string;
  /** 给「原生写作」用的英文说明：要表达什么（不给原文，避免翻译腔） */
  brief: string;
  /** 必须原样保留的写法：品牌名、活动名、指标缩写、阈值数字 */
  mustKeep?: string[];
  /** 原文（翻译的来源）；leak 带回答正文 */
  source: { lang: string; text: string; answer?: string };
  /** 陷阱标签：polysemy:meta / polysemy:line / polysemy:online / polysemy:x / polysemy:total / decimal-comma / dmy-date / short / single-word / brand-only / local-alias / third-person-instruction */
  traps?: string[];
  /** 出处：real:<文件> / synth / audit */
  src: string;
};

export const METHODS = ["orig", "translate", "native"] as const;
export type Method = (typeof METHODS)[number];

/** 双模型核对的结果（check.ts 写入）：两个评委都说「符合规格」才保留；不一致的丢弃，不人工猜 */
export type Verdict = { model: string; ok: boolean; why?: string };
export type TextCheck = { back?: string; backModel?: string; verdicts: Verdict[]; structural: string[]; keep: boolean };

export type Text = {
  spec: string;
  lang: Lang;
  method: Method;
  text: string;
  /** leak：回答正文 */
  answer?: string;
  /** pii：这一列的样本形状（只给形状，例如 010-####-####） */
  samples?: string[];
  /** 谁写的：模型 id，或 orig */
  gen: string;
  check?: TextCheck;
};

const readJsonl = <T>(p: string): T[] => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T) : []);

export function loadSpecs(dir = DIR): Spec[] {
  return readJsonl<Spec>(join(dir, "specs.jsonl"));
}

export function textsPath(lang: Lang, dir = DIR) {
  return join(dir, `texts.${lang}.jsonl`);
}

export function loadTexts(lang: Lang, dir = DIR): Text[] {
  return readJsonl<Text>(textsPath(lang, dir));
}

export function loadAllTexts(dir = DIR): Text[] {
  return LANGS.flatMap((l) => loadTexts(l, dir));
}

/** 写回一种语言：按规格 id、方式排好，结果可比对（固定顺序，便于 diff） */
export function saveTexts(lang: Lang, rows: Text[], dir = DIR) {
  const order = new Map(loadSpecs(dir).map((s, i) => [s.id, i]));
  const m = (x: Text) => METHODS.indexOf(x.method);
  const sorted = [...rows].sort((a, b) => (order.get(a.spec) ?? 1e9) - (order.get(b.spec) ?? 1e9) || m(a) - m(b));
  writeFileSync(textsPath(lang, dir), sorted.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

/** 只用核对通过的（keep）；orig 不需要核对 */
export const usable = (t: Text) => t.method === "orig" || t.check?.keep === true;

/** 格式检查：返回问题列表（测试与 check.ts 共用） */
export function specProblems(specs: Spec[]): string[] {
  const out: string[] = [];
  const ids = new Set<string>();
  for (const s of specs) {
    if (ids.has(s.id)) out.push(`重复的规格 ${s.id}`);
    ids.add(s.id);
    if (!(SPEC_KINDS as readonly string[]).includes(s.kind)) out.push(`${s.id}：kind 不认识 ${s.kind}`);
    if (!s.id.startsWith(s.kind + ":")) out.push(`${s.id}：id 要以 ${s.kind}: 开头`);
    if (!s.gold) out.push(`${s.id}：没有 gold`);
    if (!s.source?.text) out.push(`${s.id}：没有原文`);
    if (["pick", "intent", "pii", "stab"].includes(s.kind) && !s.brief) out.push(`${s.id}：原生写作要有 brief`);
  }
  return out;
}

export function textProblems(texts: Text[], specs: Spec[]): string[] {
  const out: string[] = [];
  const byId = new Map(specs.map((s) => [s.id, s]));
  const seen = new Set<string>();
  for (const t of texts) {
    const k = `${t.spec}|${t.lang}|${t.method}`;
    if (seen.has(k)) out.push(`重复的文字 ${k}`);
    seen.add(k);
    if (!byId.has(t.spec)) out.push(`${k}：规格不存在`);
    if (!isLang(t.lang)) out.push(`${k}：语言不认识`);
    if (!(METHODS as readonly string[]).includes(t.method)) out.push(`${k}：方式不认识`);
    if (!t.text?.trim()) out.push(`${k}：没有文字`);
    if (byId.get(t.spec)?.kind === "leak" && !t.answer) out.push(`${k}：leak 要有回答正文`);
  }
  return out;
}
