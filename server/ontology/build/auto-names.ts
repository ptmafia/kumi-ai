// 本体变更里中文写成了名字（稳定性复测 ds：「订单笔数」「客单价」直接当 name，整批被「名字不合法」退回）：
// 度量、指标、AI 指令、验证规则、分群这几种按名字引用的条目，名字不合法又带中文时换成英文 / 拼音名（和从表格长类型同一套，
// shared/ontology/build/grow-type.ts 的 propertyNameOf），中文留在 title；同一批里对它的引用（度量、分子分母、公式里的 metric('…')、
// 分群条件、AI 指令挂的指标）一起改。类型、属性、关系不在这里改（名字连着数据）。纯函数，不改传入的数组。
import { propertyNameOf } from "../../../shared/ontology/build/grow-type.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const KINDS = new Set(["measure", "metric", "guidance", "constraint", "segment"]);
const HAN = /\p{Script=Han}/u;
const VALID = /^([a-z][a-z0-9_]{1,23}\.)?[a-z][a-z0-9_]{0,39}$/;

/** taken：草稿和公共本体里已经有的名字（新起的名字避开它们，免得撞上公共本体的条目） */
export function autoNames(changes: unknown[], taken: Iterable<string> = []): { changes: unknown[]; renamed: [string, string][] } {
  const used = new Set([...taken, ...changes.filter(isObj).map((c) => String(c.name ?? ""))]);
  const map = new Map<string, string>();
  for (const c of changes) {
    if (!isObj(c) || !KINDS.has(String(c.kind)) || typeof c.name !== "string" || VALID.test(c.name) || !HAN.test(c.name) || map.has(c.name)) continue;
    const bare = c.name.replace(/^(metric|type)\//, "").replace(/[（）()【】「」]/g, " ");
    let n = propertyNameOf(bare);
    if (n.startsWith("field_")) n = `${String(c.kind)}_${n.slice(6)}`;
    let k = 2;
    const base = n;
    while (used.has(n)) n = `${base}_${k++}`.slice(0, 40);
    used.add(n);
    map.set(c.name, n);
  }
  if (!map.size) return { changes, renamed: [] };
  const ref = (v: unknown) => (typeof v === "string" && map.has(v) ? map.get(v) : v);
  const inExpr = (s: unknown) => (typeof s === "string" ? s.replace(/metric\(\s*(['"])(.+?)\1/g, (m, q: string, name: string) => (map.has(name) ? `metric(${q}${map.get(name)}${q}` : m)) : s);
  const out = changes.map((c) => {
    if (!isObj(c)) return c;
    const next: Obj = { ...c };
    if (typeof c.name === "string" && map.has(c.name)) next.name = map.get(c.name);
    if (isObj(c.value)) {
      const v: Obj = { ...c.value };
      if (typeof v.name === "string" && map.has(v.name)) v.name = map.get(v.name);
      // 中文名不合法、标题又没写：原来的中文当标题
      if (typeof c.name === "string" && map.has(c.name) && (typeof v.title !== "string" || !v.title) && c.kind !== "guidance") v.title = c.name;
      for (const f of ["measure", "numerator", "denominator", "counterpart", "variantOf", "overrides", "metric"]) if (f in v) v[f] = ref(v[f]);
      for (const f of ["expr", "where", "check"]) if (f in v) v[f] = inExpr(v[f]);
      next.value = v;
    }
    return next;
  });
  return { changes: out, renamed: [...map.entries()] };
}
