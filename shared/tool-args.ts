// 工具参数的格式偏差（spec 2026-10-08-interactive-ui-design.md §2.1 prepareArguments、§16.1 第 2 条）：
// 模型常把对象 / 数组参数写成 JSON 字符串。合法的解析回来；不合法的直接说清是哪个参数、在第几个字符附近、该怎么传，
// 不再交给 schema 报「must be object」。show_card、ask_user 与所有参数里有对象 / 数组的工具（内置、自定义、集成、应用、MCP）共用。

// i18n-ignore：给模型看的固定句子（中文，与其他工具错误一致）
const KIND_WORD = { object: "对象", array: "数组" } as const;

/** 字符串不是合法 JSON 时的错误：「data 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」 */
export function jsonStringError(field: string, s: string, kind: "object" | "array" = "object", cause?: unknown): Error {
  const m = /position (\d+)/.exec(cause instanceof Error ? cause.message : "");
  const at = m ? Number(m[1]) + 1 : s.trim().length;
  // 参数名是英文（data、form）时与后文隔一个空格；整份参数叫「参数」时不隔
  const name = /^[\x20-\x7e]+$/.test(field) ? `${field} ` : field;
  return new Error(`${name}是字符串且不是合法 JSON（第 ${at} 个字符附近），请直接传${KIND_WORD[kind]}`);
}

/** 把字符串解析成 JSON；不合法时抛 jsonStringError */
export function parseJsonString(field: string, s: string, kind: "object" | "array" = "object"): unknown {
  try {
    return JSON.parse(s.trim());
  } catch (e) {
    throw jsonStringError(field, s, kind, e);
  }
}

type Schema = { type?: unknown; anyOf?: Schema[]; oneOf?: Schema[]; properties?: Record<string, Schema> };

/** 这个参数只能是对象或数组（不接受字符串）：是就返回哪一种 */
function containerKind(s: Schema | undefined): "object" | "array" | null {
  if (!s || typeof s !== "object") return null;
  const types = Array.isArray(s.type) ? s.type : s.type !== undefined ? [s.type] : [];
  if (types.length) {
    if (types.includes("string")) return null;
    if (types.every((t) => t === "object")) return "object";
    if (types.every((t) => t === "array")) return "array";
    return null;
  }
  const union = s.anyOf ?? s.oneOf;
  if (Array.isArray(union) && union.length) {
    const kinds = new Set(union.map(containerKind));
    return kinds.size === 1 ? [...kinds][0] : null;
  }
  return null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 通用的 prepareArguments：整份参数是字符串时解析；schema 里只接受对象 / 数组的顶层参数被写成字符串时解析，
 * 不合法就抛出写清位置的错误（harness 把它当作这次调用的错误结果交给模型）。别的形状原样返回，交给 schema 校验。
 */
export function prepareJsonArgs(schema: unknown, raw: unknown): unknown {
  let v = raw;
  if (typeof v === "string") v = parseJsonString("参数", v);
  if (!isPlainObject(v)) return v;
  const props = (schema as Schema | undefined)?.properties;
  if (!props) return v;
  let out: Record<string, unknown> | null = null;
  for (const [key, sub] of Object.entries(props)) {
    const cur = v[key];
    if (typeof cur !== "string") continue;
    const kind = containerKind(sub);
    if (!kind) continue;
    (out ??= { ...v })[key] = parseJsonString(key, cur, kind);
  }
  return out ?? v;
}

// ---------------------------------------------------------------- 保守修复（ask_user 的 form，2026-10-11 真实使用）
// deepseek 把 form 写成 JSON 字符串时常见的几种笔误（用户库里 3 天 8 次）：结尾少一两个 }、多写一个 } 提前关上了最外层、
// 在 properties 里给字段多包了一个 {（`}, {"budget": {…}`）、尾随逗号、被转义了两次（`{\"type\": …}`）、套了 ```json 代码块。
// 这里只做这几种不改含义的修补；修好的结果由调用方再过一遍结构校验（表单 schema），过了才用。

export type JsonRepair = { value: unknown; text: string; fixes: string[] };

/** 一遍扫描修补括号与逗号（不碰字符串里的内容）；dropKeyBrace：对象里该写字段名的位置多出来的 { 去掉 */
function patchBrackets(s: string, dropKeyBrace: boolean): { text: string; fixes: string[] } | null {
  const out: string[] = [];
  const stack: string[] = [];
  const fixes = new Set<string>();
  let inStr = false;
  let esc = false;
  let expectKey = false;
  const restHasValue = (i: number) => /[^\s}\]]/.test(s.slice(i + 1));
  const dropTrailingComma = () => {
    let j = out.length - 1;
    while (j >= 0 && /\s/.test(out[j])) j--;
    if (j >= 0 && out[j] === ",") {
      out.splice(j, 1);
      fixes.add("去掉了尾随逗号");
    }
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out.push(c);
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      if (stack.at(-1) === "{") expectKey = false;
      out.push(c);
    } else if (c === "{" || c === "[") {
      if (dropKeyBrace && stack.at(-1) === "{" && expectKey) {
        fixes.add("去掉了字段名前面多写的 {");
        continue;
      }
      stack.push(c);
      expectKey = c === "{";
      out.push(c);
    } else if (c === "}" || c === "]") {
      dropTrailingComma();
      const open = c === "}" ? "{" : "[";
      if (!stack.length) {
        fixes.add(`去掉了多余的 ${c}`);
        continue;
      }
      if (stack.at(-1) !== open) return null;
      // 最外层被提前关上、后面还有内容：这个括号是多写的
      if (stack.length === 1 && restHasValue(i)) {
        fixes.add(`去掉了多余的 ${c}`);
        continue;
      }
      stack.pop();
      expectKey = false;
      out.push(c);
    } else if (c === ",") {
      if (stack.at(-1) === "{") expectKey = true;
      out.push(c);
    } else out.push(c);
  }
  // 字符串没写完（截断了）：不猜内容
  if (inStr) return null;
  dropTrailingComma();
  if (stack.length) {
    const closers = stack.reverse().map((x) => (x === "{" ? "}" : "]"));
    out.push(closers.join(""));
    fixes.add(`末尾补上了缺的 ${closers.join(" ")}`);
  }
  return { text: out.join(""), fixes: [...fixes] };
}

const tryParse = (s: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
};

/**
 * 保守地修一段不合法（或被编码了两次）的 JSON 字符串：依次试「原样」「补括号、去尾随逗号、去多余的括号」「再去掉字段名前多写的 {」，
 * 也试拆掉代码块、多出来的一层转义；每个能解析的候选交给 accept 判断（例如表单结构校验），第一个被接受的返回；都不行返回 null。
 */
export function repairJson(raw: string, accept: (v: unknown) => boolean = () => true, depth = 0): JsonRepair | null {
  let s = raw.trim();
  const pre: string[] = [];
  const fence = /^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/.exec(s);
  if (fence) {
    s = fence[1].trim();
    pre.push("去掉了 ``` 代码块标记");
  }
  const bases = [{ text: s, fixes: pre }];
  // 多转义了一层：{\"type\": …}
  if (/^[{[]\s*\\"/.test(s)) {
    const un = tryParse(`"${s}"`);
    if (un.ok && typeof un.value === "string") bases.push({ text: un.value.trim(), fixes: [...pre, '去掉了多出来的一层转义（\\"）'] });
  }
  const seen = new Set<string>();
  for (const base of bases) {
    for (const mode of [null, false, true] as const) {
      const p = mode === null ? { text: base.text, fixes: [] } : patchBrackets(base.text, mode);
      if (!p || seen.has(p.text)) continue;
      seen.add(p.text);
      const r = tryParse(p.text);
      if (!r.ok) continue;
      const fixes = [...base.fixes, ...p.fixes];
      // 整个是一个 JSON 字符串（编码了两次）："{\"type\": …}"
      if (typeof r.value === "string") {
        if (depth < 2 && /^\s*[{[]/.test(r.value)) {
          const inner = repairJson(r.value, accept, depth + 1);
          if (inner) return { ...inner, fixes: [...fixes, "拆开了编码了两次的字符串", ...inner.fixes] };
        }
        continue;
      }
      if (accept(r.value)) return { value: r.value, text: p.text, fixes };
    }
  }
  return null;
}

/** 解析失败的位置（从 1 数）与附近的原文（标出位置），给模型看 */
export function jsonErrorSpot(s: string, cause?: unknown): { at: number; snippet: string } {
  const m = /position (\d+)/.exec(cause instanceof Error ? cause.message : "");
  const t = s.trim();
  const pos = m ? Number(m[1]) : t.length;
  const from = Math.max(0, pos - 50);
  const to = Math.min(t.length, pos + 20);
  return { at: pos + (m ? 1 : 0), snippet: `${from > 0 ? "…" : ""}${t.slice(from, pos)}⟪这里⟫${t.slice(pos, to)}${to < t.length ? "…" : ""}` };
}

