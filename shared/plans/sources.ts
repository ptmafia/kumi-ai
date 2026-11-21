/**
 * 查证来源（explain-source，概念 §5-6；照 mastra agents/lpx/text-assist/composition.ts）：逐句四类来源 + 按**字符**算的构成比例与确信度。
 * 比例由程序在原文上量，不让 AI 打分：每个 claim 是原文里逐字复制的一段，找到它在原文的位置、把那几个字涂成它的来源类别；
 * 第一个涂到的算数；没有 claim 覆盖的字算「AI 推断」；出处括号与 URL 不计（两个 URL 会压过一整句日文）；找不到位置的 claim 按它自己的字数计入、但不能覆盖已定位的。
 * 确信度：推断过半 → 低；否则按来源里占比最大的定：用户资料 → 高、网络调研 → 中高、上一步 → 中（打平取低的）。纯函数，前后端共用（界面的环形图）。
 */

export const SOURCE_KINDS = ["user-material", "research", "earlier-step", "inference"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export type SourceClaim = { claim: string; kind: SourceKind; source: string; ref?: string; quote?: string; url?: string; note?: string };
export type SourceExplanation = { reason: string; claims: SourceClaim[] };
export type SourceComposition = Record<SourceKind, number>;
export type SourceLevel = "high" | "medium-high" | "medium" | "low";

const COUNTABLE = /[\p{L}\p{N}]/u;
// i18n-ignore：结构 · 出处括号（来源 / 出典 / Source 三种写法，与企划技能要求的格式一致）与裸 URL——没命中就当正文计数（只是比例略偏）
const CITATION = /[（(](?:来源|來源|出典|Source)\s*[：:][^）)]*[）)]|https?:\/\/[^\s、，,）)]+/g;

function blankCitations(text: string): string[] {
  return Array.from(text.replace(CITATION, (m) => " ".repeat(Array.from(m).length)));
}

function indexOfChars(hay: string[], needle: string[], from: number): number | undefined {
  if (!needle.length) return undefined;
  outer: for (let i = from; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return undefined;
}

export function measureComposition(text: string, claims: SourceClaim[]): SourceComposition {
  const chars = Array.from(text);
  const paint: (SourceKind | undefined)[] = chars.map(() => undefined);
  const counted = blankCitations(text);
  const extra: SourceComposition = { "user-material": 0, research: 0, "earlier-step": 0, inference: 0 };
  let from = 0;
  for (const c of claims) {
    let piece = Array.from(c.claim);
    let at = indexOfChars(chars, piece, from) ?? indexOfChars(chars, piece, 0);
    if (at === undefined) {
      const bare = Array.from(c.claim.replace(CITATION, "").trim());
      const found = indexOfChars(chars, bare, from) ?? indexOfChars(chars, bare, 0);
      if (found !== undefined) [piece, at] = [bare, found];
    }
    if (at === undefined) {
      extra[c.kind] += blankCitations(c.claim).filter((x) => COUNTABLE.test(x)).length;
      continue;
    }
    for (let i = at; i < at + piece.length; i++) paint[i] ??= c.kind;
    from = at + piece.length;
  }
  const counts = { ...extra };
  counted.forEach((ch, i) => {
    if (COUNTABLE.test(ch)) counts[paint[i] ?? "inference"] += 1;
  });
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const share = (n: number) => (total ? n / total : 0);
  return { "user-material": share(counts["user-material"]), research: share(counts.research), "earlier-step": share(counts["earlier-step"]), inference: total ? share(counts.inference) : 1 };
}

const SOURCED_BY_LEVEL_ASC: [SourceKind, SourceLevel][] = [
  ["earlier-step", "medium"],
  ["research", "medium-high"],
  ["user-material", "high"],
];

export function levelOf(c: SourceComposition): SourceLevel {
  if (c.inference > 0.5) return "low";
  let best = SOURCED_BY_LEVEL_ASC[0];
  for (const e of SOURCED_BY_LEVEL_ASC.slice(1)) if (c[e[0]] > c[best[0]]) best = e;
  return c[best[0]] > 0 ? best[1] : "low";
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 解释器的回复收成安全的形状：不认识的类别当推断、URL 只收 http(s)、ref 只收素材里真有的（且只在用户资料类）、空 claim 丢掉，最多 8 条 */
export function pickSourceExplanation(raw: string, knownRefs: ReadonlySet<string> = new Set()): SourceExplanation | null {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(raw);
  const body = (fenced ? fenced[1] : raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)).trim();
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const claims = (Array.isArray(parsed.claims) ? parsed.claims : [])
    .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {}))
    .map((c): SourceClaim => {
      const kind = (SOURCE_KINDS as readonly string[]).includes(String(c.kind)) ? (c.kind as SourceKind) : "inference";
      const url = str(c.url);
      const ref = str(c.ref);
      return {
        claim: str(c.claim),
        kind,
        source: str(c.source).slice(0, 300),
        ...(kind === "user-material" && knownRefs.has(ref) ? { ref } : {}),
        ...(str(c.quote) ? { quote: str(c.quote).slice(0, 400) } : {}),
        ...(/^https?:\/\/\S+$/.test(url) ? { url } : {}),
        ...(str(c.note) ? { note: str(c.note).slice(0, 300) } : {}),
      };
    })
    .filter((c) => c.claim)
    .slice(0, 8);
  if (!claims.length) return null;
  return { reason: str(parsed.reason).slice(0, 600), claims };
}
