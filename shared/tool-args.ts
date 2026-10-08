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

