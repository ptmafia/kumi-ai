/**
 * 缺业务说明的退回与补写（fix/save-ontology-robust，docs/product-review/stability-save-ontology）。
 *
 * 以前的退回只列「对象类型「X」（name）」和一段通用改法，不说是第几条变更、写在哪个字段，模型常把同样的 changes 再交一遍，
 * 「这些条目还没有业务说明」循环到轮数用完（WP11 ML-upbuild 失败的主因）。现在：
 * - 第一次退回：每条写到字段路径（changes[i].value.description / changes[i].value.properties[k].description），
 *   附一句按定义写的草稿（类型从哪来、指标的公式句、关系的一句话……），再给一份可以直接追加的 kind: "description" 变更（结构化）；
 * - 同一个会话里同样的条目第二次还缺：服务端把这句草稿写进说明（确认卡标「自动写的说明」，用户可以在卡上改），不再退回。
 * 不按自然语言匹配：条目、路径、草稿都按结构算。给模型的话用英文。
 */
import { inLocale, missingDescriptions as describeItems, P, say } from "../../shared/ontology/readable.ts";
import { msg, type Locale } from "../../shared/i18n/index.ts";
import type { Undescribed } from "../../shared/ontology/build/progress.ts";
import type { ChangeOp, OntologyDef } from "../../shared/ontology/types.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
type Part = { c: ChangeOp; i: number }[];

export const undescribedKey = (u: Pick<Undescribed, "kind" | "name">) => `${u.kind}\n${u.name}`;

/** 属性的名字「类型名.属性名」拆开（类型名可以带场景前缀，按最后一个点拆） */
const splitProp = (name: string) => {
  const k = name.lastIndexOf(".");
  return { type: name.slice(0, k), prop: name.slice(k + 1) };
};

/** 每个缺说明的条目按定义写的一句草稿（按运行语言）：类型、关系、指标、验证规则用发布检查「去补说明」的同一句；属性写「每个 X 记下的「Y」」 */
export function describeHints(def: OntologyDef, core: OntologyDef | null, locale: Locale = "zh"): Map<string, string> {
  return inLocale(locale, () => {
    const out = new Map<string, string>();
    const KIND = { types: "type", links: "link", metrics: "metric", constraints: "constraint" } as const;
    try {
      for (const d of describeItems(def, core)) if (d.hint?.trim()) out.set(undescribedKey({ kind: KIND[d.kind], name: d.name }), d.hint.trim());
    } catch {
      // 定义不完整时句子写不出来：只是少一句草稿
    }
    const typeOf = (n: string) => def.types.find((t) => t?.name === n) ?? core?.types.find((t) => t?.name === n);
    for (const t of def.types ?? []) {
      if (!isObj(t) || !Array.isArray(t.properties)) continue;
      for (const p of t.properties) if (isObj(p) && typeof p.name === "string") out.set(undescribedKey({ kind: "property", name: `${t.name}.${p.name}` }), say(P(msg("每个{type}记下的「{prop}」"), { type: t.title || t.name, prop: p.title || p.name })));
    }
    for (const [ty, ext] of Object.entries(def.extends ?? {}))
      for (const p of ext?.properties ?? []) if (isObj(p) && typeof p.name === "string") out.set(undescribedKey({ kind: "property", name: `${ty}.${p.name}` }), say(P(msg("每个{type}记下的「{prop}」"), { type: typeOf(ty)?.title || ty, prop: p.title || p.name })));
    return out;
  });
}

/** 缺说明的条目在这批里是哪一条、写在哪：返回提交的序号与字段路径；不在这批里（只能单改说明）时 arg 为 undefined */
function target(u: Undescribed, part: Part): { x?: { c: ChangeOp; i: number }; path?: string; prop?: number } {
  if (u.kind === "property") {
    const { type, prop } = splitProp(u.name);
    for (const x of part) {
      const v = x.c.value;
      if (x.c.op === "remove" || !isObj(v)) continue;
      if (x.c.kind === "type" && x.c.name === type && Array.isArray(v.properties)) {
        const k = (v.properties as unknown[]).findIndex((p) => isObj(p) && p.name === prop);
        if (k >= 0) return { x, path: `changes[${x.i}].value.properties[${k}].description`, prop: k };
      }
      if ((x.c.kind === "property" || x.c.kind === "extension") && x.c.type === type && x.c.name === prop) return { x, path: `changes[${x.i}].value.description` };
    }
    return {};
  }
  const x = part.find((y) => y.c.op !== "remove" && y.c.kind === u.kind && y.c.name === u.name && isObj(y.c.value));
  return x ? { x, path: `changes[${x.i}].value.description` } : {};
}

/** 单改说明的那条变更（kind: description 只挂类型、属性、指标；关系、验证规则用 update 只写 description） */
function descriptionChange(u: Undescribed, sentence: string): Obj {
  if (u.kind === "type") return { op: "add", kind: "description", name: `type/${u.name}`, value: sentence };
  if (u.kind === "property") {
    const { type, prop } = splitProp(u.name);
    return { op: "add", kind: "description", name: `property/${type}/${prop}`, value: sentence };
  }
  if (u.kind === "metric") return { op: "add", kind: "description", name: `metric/${u.name}`, value: sentence };
  return { op: "update", kind: u.kind, name: u.name, value: { description: sentence } };
}

const PLACEHOLDER = "<one plain sentence>";

/** 缺说明的退回（英文给模型）：每条写到字段路径、附一句草稿；最后给一份可以直接追加的变更 */
export function missingDescriptionsRefusal(list: Undescribed[], part: Part, hints: Map<string, string>, repeat: boolean, max = 30): string {
  const lines = list.slice(0, max).map((u) => {
    const t = target(u, part);
    const hint = hints.get(undescribedKey(u));
    const where = t.path ?? `(not in this batch) append ${JSON.stringify(descriptionChange(u, PLACEHOLDER))}`;
    return `- ${where} — ${u.kind} "${u.name}" (${u.title})${hint ? `. Draft you can adapt: ${JSON.stringify(hint)}` : ""}`;
  });
  const more = list.length > max ? `\n- … and ${list.length - max} more` : "";
  const ready = list.slice(0, max).map((u) => descriptionChange(u, hints.get(undescribedKey(u)) ?? PLACEHOLDER));
  return [
    `${repeat ? "Same entries as the last refusal are still missing a business description" : "These entries have no business description yet"}, so nothing was saved (the ontology is read by people too — marketers see these sentences):`,
    ...lines,
  ].join("\n") +
    more +
    "\nWrite one plain sentence a marketer understands for each — type: what it is and where the data comes from; property: what the value means; link: how the two sides match; metric: how it is calculated; validation rule: what is not allowed. No field names or modeling terms; write it in the user's language." +
    `\nFix: put the sentence at the path above, or append these changes to the same batch (replace the drafts if you can say it better): ${JSON.stringify(ready)}`;
}

/** 把草稿写进这批的变更（直接改 part）：返回写了的提交序号 */
export function fillDescriptions(list: Undescribed[], part: Part, hints: Map<string, string>): Set<number> {
  const done = new Set<number>();
  for (const u of list) {
    const sentence = hints.get(undescribedKey(u));
    if (!sentence) continue;
    const t = target(u, part);
    if (!t.x) continue;
    const v = { ...(t.x.c.value as Obj) };
    if (t.prop !== undefined) v.properties = (v.properties as unknown[]).map((p, k) => (k === t.prop && isObj(p) ? { ...p, description: sentence } : p));
    else v.description = sentence;
    t.x.c = { ...t.x.c, value: v };
    done.add(t.x.i);
  }
  return done;
}

/** 这个会话里因为缺说明退回过的条目（同一条第二次还缺时服务端补写）。按会话记一小时，保存成功后清掉 */
const asked = new Map<string, { at: number; keys: Set<string> }>();

export function askedBefore(sessionId: string | undefined, list: Undescribed[]): Undescribed[] {
  if (!sessionId) return [];
  const e = asked.get(sessionId);
  if (!e || Date.now() - e.at > 3_600_000) return [];
  return list.filter((u) => e.keys.has(undescribedKey(u)));
}

export function noteAsked(sessionId: string | undefined, list: Undescribed[]): void {
  if (!sessionId || !list.length) return;
  const now = Date.now();
  for (const [k, v] of asked) if (now - v.at > 3_600_000) asked.delete(k);
  const e = asked.get(sessionId) ?? { at: now, keys: new Set<string>() };
  e.at = now;
  for (const u of list) e.keys.add(undescribedKey(u));
  asked.set(sessionId, e);
}

export function clearAsked(sessionId: string | undefined): void {
  if (sessionId) asked.delete(sessionId);
}
