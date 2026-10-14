/**
 * 工具结果交给模型时的 JSON 写法（server/engine/tools.ts textResult）。
 *
 * 原来是 JSON.stringify(value, null, 2)：一行数据（{ group: { campaign: { id, title } }, value, numerator, denominator }）
 * 拆成 10 行左右，标题和值隔着好几行；十几行数据就是一两百行，模型容易读漏某一行、把值对错行（门槛 E07：结果里有的「老客召回 I 0.95」
 * 被说成没数据；I07：会员名单 20 行、每行 7 行，金卡数错）。
 *
 * 现在：外层照样缩进（字段名好找）；对象数组（rows、items 这类「一行一条」的）每个元素写成一行，一条数据的所有字段在同一行。
 * 单个元素太长（> ROW_MAX 字符）的数组照旧缩进展开。解析回来与原值完全相同。
 */
const ROW_MAX = 600;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function render(v: unknown, indent: string): string | undefined {
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  // toJSON（Date 等）照 JSON.stringify 的规矩
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return render((v as { toJSON: () => unknown }).toJSON(), indent);
  const inner = indent + "  ";
  if (Array.isArray(v)) {
    if (!v.length) return "[]";
    const flat = v.map((x) => JSON.stringify(x === undefined || typeof x === "function" || typeof x === "symbol" ? null : x));
    // 一条一行：元素是对象（或数组）且每个都不太长；全是短的标量时整个数组写一行
    if (v.some((x) => x && typeof x === "object") && flat.every((s) => s.length <= ROW_MAX)) return `[\n${flat.map((s) => inner + s).join(",\n")}\n${indent}]`;
    if (v.every((x) => !x || typeof x !== "object") && flat.join(",").length <= ROW_MAX) return `[${flat.join(", ")}]`;
    return `[\n${v.map((x) => inner + (render(x, inner) ?? "null")).join(",\n")}\n${indent}]`;
  }
  if (!isPlainObject(v)) return JSON.stringify(v);
  const parts: string[] = [];
  for (const [k, x] of Object.entries(v)) {
    const s = render(x, inner);
    if (s !== undefined) parts.push(`${inner}${JSON.stringify(k)}: ${s}`);
  }
  return parts.length ? `{\n${parts.join(",\n")}\n${indent}}` : "{}";
}

/** 工具结果的文字：字符串原样；其余按上面的写法（JSON.parse 回来与原值相同） */
export function toolJson(value: unknown): string {
  if (typeof value === "string") return value;
  return render(value, "") as string;
}
