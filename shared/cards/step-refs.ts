// 卡片里的步骤编号换成真实调用号（feat/card-speed）：模型按工具结果开头的短编号 [step:s3] 写 $ref / sources，
// 核对、保存、审计都按真实调用号——进 show_card 的第一步就把卡片里所有编号换掉（$ref、$calc 参数里的 $ref、整行引用、
// sources[].stepId，含写成「s3#/rows」的出处）。canon 认不出的编号原样留着（之后照常按「找不到出处」处理）。纯函数。
import { isObject, isRef, splitRef } from "./values.ts";

function walk(v: unknown, canon: (id: string) => string, depth = 0): unknown {
  if (depth > 40) return v;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const to = canon(stepId);
    return to && to !== stepId ? { ...v, $ref: `${to}#${pointer}` } : v;
  }
  if (Array.isArray(v)) return v.map((x) => walk(x, canon, depth + 1));
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, canon, depth + 1)]));
  return v;
}

export function canonicalRefs<T extends { data: unknown; sources?: { stepId: string; label?: string }[] }>(spec: T, canon: (id: string) => string): T {
  const source = (id: string) => {
    if (!id.includes("#")) return canon(id) || id;
    const { stepId, pointer } = splitRef(id);
    const to = canon(stepId);
    return to && to !== stepId ? `${to}#${pointer}` : id;
  };
  return {
    ...spec,
    data: walk(spec.data, canon),
    ...(spec.sources ? { sources: spec.sources.map((s) => (typeof s?.stepId === "string" ? { ...s, stepId: source(s.stepId) } : s)) } : {}),
  };
}
