/**
 * 断句、分词、字素计数（设计 1.3；审计 #40 #74 #106 #132 #139 共用）：一律走 Intl.Segmenter（ICU 规则，与语言无关——
 * 英文句点、泰文不用空格的词、中日句号、emoji 与组合字都按 Unicode 的规则切）。locale 只是提示，不传也能用。
 * 运行环境没有 Intl.Segmenter（很旧的浏览器）时退回简单规则：不抛错，结果粗一些。
 */

type Granularity = "grapheme" | "word" | "sentence";
type Seg = { segment: string; isWordLike?: boolean };
type SegmenterCtor = new (locale?: string, o?: { granularity: Granularity }) => { segment(s: string): Iterable<Seg> };

const cache = new Map<string, InstanceType<SegmenterCtor>>();

function segmenter(granularity: Granularity, locale?: string): InstanceType<SegmenterCtor> | null {
  const Ctor = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (!Ctor) return null;
  const key = `${granularity}|${locale ?? ""}`;
  let s = cache.get(key);
  if (!s) {
    try {
      s = new Ctor(locale, { granularity });
    } catch {
      // 认不出的 locale：用默认
      s = new Ctor(undefined, { granularity });
    }
    cache.set(key, s);
  }
  return s;
}

// 退路用的规则（只在没有 Segmenter 时用）
const FALLBACK_SENTENCE_END = /(?<=[.!?。！？．｡])(?:\s+|(?<=[。！？｡]))/u;
const FALLBACK_WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}]+)*/gu;
const FALLBACK_JOINER = /\p{M}|‍|️|[\u{1F3FB}-\u{1F3FF}]/u;

/** 断句：去掉首尾空白、丢掉空句；换行也断开 */
export function sentences(text: string, locale?: string): string[] {
  const out: string[] = [];
  for (const block of String(text ?? "").split(/\n+/)) {
    if (!block.trim()) continue;
    const seg = segmenter("sentence", locale);
    const parts = seg ? Array.from(seg.segment(block), (x) => x.segment) : block.split(FALLBACK_SENTENCE_END);
    for (const p of parts) {
      const t = p.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

/** 分词：只留词（字母、数字），去掉标点与空白；泰文、中文、日文按词典切 */
export function words(text: string, locale?: string): string[] {
  const s = String(text ?? "");
  if (!s) return [];
  const seg = segmenter("word", locale);
  if (!seg) return s.match(FALLBACK_WORD) ?? [];
  const out: string[] = [];
  for (const x of seg.segment(s)) if (x.isWordLike) out.push(x.segment);
  return out;
}

/** 按字素切开（截断、逐字量宽度用：不会把泰文的元音 / 声调、emoji 的肤色、旗帜切成两半） */
export function graphemes(s: string): string[] {
  const str = String(s ?? "");
  if (!str) return [];
  const seg = segmenter("grapheme");
  if (seg) return Array.from(seg.segment(str), (x) => x.segment);
  const out: string[] = [];
  for (const ch of str.normalize("NFC")) {
    if (out.length && FALLBACK_JOINER.test(ch)) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/** 字素数：用户看到的「字」的个数（👍🏽、🇯🇵、가、é 的分解形式都算 1） */
export function graphemeLength(s: string): number {
  const str = String(s ?? "");
  if (!str) return 0;
  const seg = segmenter("grapheme");
  if (seg) {
    let n = 0;
    for (const _ of seg.segment(str)) n++;
    return n;
  }
  let n = 0;
  for (const ch of str.normalize("NFC")) if (!FALLBACK_JOINER.test(ch)) n++;
  return n;
}
