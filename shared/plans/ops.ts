/**
 * 企划的对象协议（设计 §5.2、§5.4-1；照 mastra 三个 agent 的 fence 对象与 fold 规则）：AI 一次 module_edit 交一幕里的对象序列，
 * 这里把它叠到基线上，得到这一幕的新内容（= 候选）；再按「单元」比较候选与定稿，列出逐项可采用的条目，人可以全部或逐项采用。
 *
 *   messaging：persona（按名字整份替换，超过 3 个的新画像丢弃）/ overview（按 facet 整卡替换）/ axes / zeitgeist /
 *              copies（action append 追加一批、replace 换掉文案池只留避免的）/ reset（清掉画像、卡片、诉求轴、时代气氛；文案池保留）
 *   outline：  storyline / audience（受众分析整组替换）/ section（同名替换、新名追加）/ replace-section（按 originalName）/ insert-section（index 从 0 起）/
 *              delete-section（index）/ reset（清掉区块与诉求假设；受众分析保留——人改过的是下一轮的基线，AI 要换就再交 audience）；
 *              编辑按顺序生效，后一个的 index 指前面改完之后的结构
 *   wireframe：wf-section（同名替换、新名追加）/ replace-wf-section（必须已有）/ reset；结果按构成的顺序排
 * 任何一个对象不合法（类型不认识、目标找不到、index 越界、名字与构成对不上）整笔不生效：返回 errors，适配器 400。
 * 纯函数，前后端共用（界面的差异审阅用 diffItems / mergeItems 预览）。
 */
import {
  COPIES_MAX,
  MAX_PERSONAS,
  MAX_SECTIONS,
  MAX_AUDIENCE,
  normalizeAudience,
  normalizeCopy,
  normalizeFacet,
  normalizePersona,
  normalizePoint,
  normalizeSection,
  normalizeOutline,
  normalizeMessaging,
  normalizeWireframe,
  COPY_USES,
  type CopyUse,
  type AudienceGroup,
  type Messaging,
  type Outline,
  type OutlineSection,
  type PlanAct,
  type PlanCopy,
  type PlanPoint,
  type Wireframe,
} from "./schema.ts";

export type ApplyResult<T> = { next: T; errors: string[]; touched: string[] };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// ── messaging ─────────────────────────────────────────────────────────

export type CopyInput = { headline: string; subhead?: string; reference?: string; use?: CopyUse };

/** 把一批新文案并进文案池：append 追加（勾选与核心保留，第一批的第一条成为默认核心）；replace 只留避免的，新批第一条成为核心 */
export function addCopies(m: Messaging, items: CopyInput[], mode: "append" | "replace", newId: () => string): { next: Messaging; added: PlanCopy[] } {
  const base = mode === "replace" ? m.copies.filter((c) => c.status === "avoided") : m.copies;
  const seen = new Set(base.map((c) => c.text.trim()));
  const added: PlanCopy[] = [];
  for (const it of items) {
    const c = normalizeCopy({ id: newId(), text: it.headline, subhead: it.subhead, reference: it.reference, use: it.use, status: "candidate" });
    if (!c || seen.has(c.text) || c.text.length > 60) continue;
    seen.add(c.text);
    added.push(c);
  }
  const copies = [...base, ...added].slice(-COPIES_MAX);
  let coreCopyId = mode === "replace" ? undefined : m.coreCopyId;
  // 第一批（或换掉之后）：第一条成为默认核心并采用
  if ((!coreCopyId || !copies.some((c) => c.id === coreCopyId)) && added.length && (mode === "replace" || !m.copies.some((c) => c.status !== "avoided"))) coreCopyId = added[0].id;
  const next: Messaging = { ...m, copies: copies.map((c) => (c.id === coreCopyId ? { ...c, status: "adopted" as const } : c)) };
  if (coreCopyId) next.coreCopyId = coreCopyId;
  else delete next.coreCopyId;
  return { next, added };
}

const copyInputs = (raw: unknown): CopyInput[] =>
  (Array.isArray(raw) ? raw : [])
    .map((x) => obj(x))
    .map((x) => ({ headline: String(x.headline ?? x.text ?? ""), subhead: typeof x.subhead === "string" ? x.subhead : undefined, reference: typeof x.reference === "string" ? x.reference : undefined, use: (COPY_USES as readonly string[]).includes(String(x.use)) ? (x.use as CopyUse) : undefined }))
    .filter((x) => x.headline.trim());

export function applyMessagingObjects(base: Messaging, objects: unknown[], newId: () => string): ApplyResult<Messaging> {
  let m = clone(base);
  const errors: string[] = [];
  const touched: string[] = [];
  objects.forEach((raw, i) => {
    const o = obj(raw);
    const at = `objects[${i}]`;
    switch (o.type) {
      case "reset":
        m = { ...m, personas: [], overview: [], axes: [], zeitgeist: [] };
        touched.push("reset");
        return;
      case "persona": {
        const p = normalizePersona(o);
        if (!p) return void errors.push(`${at}: a persona needs "name" and "analysis".`);
        const idx = m.personas.findIndex((x) => x.name === p.name);
        if (idx >= 0) m.personas[idx] = p;
        else if (m.personas.length >= MAX_PERSONAS) return void errors.push(`${at}: at most ${MAX_PERSONAS} personas — re-emit an existing one by its name, or reset first.`);
        else m.personas.push(p);
        touched.push(`persona:${p.name}`);
        return;
      }
      case "overview": {
        const f = normalizeFacet(o);
        if (!f) return void errors.push(`${at}: an overview card needs a "facet" (product / competitor / channel / data / goal / benefit).`);
        const idx = m.overview.findIndex((x) => x.facet === f.facet);
        if (idx >= 0) m.overview[idx] = f;
        else m.overview.push(f);
        touched.push(`card:${f.facet}`);
        return;
      }
      case "axes": {
        const items = (Array.isArray(o.items) ? o.items : Array.isArray(o.analysis) ? o.analysis : []).map(normalizePoint).filter((p: PlanPoint) => p.bullet);
        if (!items.length) return void errors.push(`${at}: "axes" needs "items" (3–5 appeal axes).`);
        m.axes = items.slice(0, 8);
        touched.push("axes");
        return;
      }
      case "zeitgeist": {
        const pts = (Array.isArray(o.points) ? o.points : []).map(normalizePoint).filter((p: PlanPoint) => p.details);
        if (!pts.length) return void errors.push(`${at}: "zeitgeist" needs "points" with details.`);
        m.zeitgeist = pts.slice(0, 10);
        touched.push("zeitgeist");
        return;
      }
      case "copies": {
        const items = copyInputs(o.items);
        if (!items.length) return void errors.push(`${at}: "copies" needs "items" [{ headline, subhead, reference, use }].`);
        m = addCopies(m, items, o.action === "replace" ? "replace" : "append", newId).next;
        touched.push("copies");
        return;
      }
      default:
        errors.push(`${at}: unknown type ${JSON.stringify(o.type)} — messaging objects are persona / overview / axes / zeitgeist / copies / reset.`);
    }
  });
  return { next: normalizeMessaging(m), errors, touched };
}

// ── outline ───────────────────────────────────────────────────────────

export function applyOutlineObjects(base: Outline, objects: unknown[]): ApplyResult<Outline> {
  const o2 = clone(base);
  let sections = o2.sections;
  let storyline = o2.storyline;
  let audience = o2.audience;
  const errors: string[] = [];
  const touched: string[] = [];
  const unique = (s: OutlineSection, except?: number) => !sections.some((x, i) => i !== except && x.name === s.name);
  objects.forEach((raw, i) => {
    const o = obj(raw);
    const at = `objects[${i}]`;
    switch (o.type) {
      case "reset":
        sections = [];
        storyline = "";
        touched.push("reset");
        return;
      case "storyline": {
        const s = typeof o.summary === "string" ? o.summary.trim() : "";
        if (!s) return void errors.push(`${at}: "storyline" needs "summary".`);
        storyline = s.slice(0, 3000);
        touched.push("storyline");
        return;
      }
      case "audience": {
        const items = (Array.isArray(o.items) ? o.items : []).map(normalizeAudience).filter((a: AudienceGroup | null): a is AudienceGroup => !!a);
        if (!items.length) return void errors.push(`${at}: "audience" needs "items" [{ name, analysis: [{ bullet, details }] }] (1–${MAX_AUDIENCE} groups).`);
        audience = items.slice(0, MAX_AUDIENCE);
        touched.push("audience");
        return;
      }
      case "section": {
        const s = normalizeSection(o);
        if (!s) return void errors.push(`${at}: a section needs "name".`);
        const idx = sections.findIndex((x) => x.name === s.name);
        if (idx >= 0) sections[idx] = s;
        else if (sections.length >= MAX_SECTIONS) return void errors.push(`${at}: at most ${MAX_SECTIONS} sections.`);
        else sections.push(s);
        touched.push(`section:${s.name}`);
        return;
      }
      case "replace-section": {
        const from = typeof o.originalName === "string" ? o.originalName : "";
        const idx = sections.findIndex((x) => x.name === from);
        if (idx < 0) return void errors.push(`${at}: no section named ${JSON.stringify(from)} — "originalName" must copy an existing name verbatim.`);
        const s = normalizeSection(o);
        if (!s) return void errors.push(`${at}: the replacement needs "name".`);
        if (!unique(s, idx)) return void errors.push(`${at}: section name ${JSON.stringify(s.name)} is already used.`);
        sections[idx] = s;
        touched.push(`section:${s.name}`);
        return;
      }
      case "insert-section": {
        const index = Number(o.index);
        if (!Number.isInteger(index) || index < 0 || index > sections.length) return void errors.push(`${at}: "index" must be 0…${sections.length}.`);
        const s = normalizeSection(o);
        if (!s) return void errors.push(`${at}: the new section needs "name".`);
        if (!unique(s)) return void errors.push(`${at}: section name ${JSON.stringify(s.name)} is already used.`);
        if (sections.length >= MAX_SECTIONS) return void errors.push(`${at}: at most ${MAX_SECTIONS} sections.`);
        sections.splice(index, 0, s);
        touched.push(`section:${s.name}`);
        return;
      }
      case "delete-section": {
        const index = Number(o.index);
        if (!Number.isInteger(index) || index < 0 || index >= sections.length) return void errors.push(`${at}: "index" must be 0…${sections.length - 1}.`);
        touched.push(`section:${sections[index].name}`);
        sections.splice(index, 1);
        return;
      }
      default:
        errors.push(`${at}: unknown type ${JSON.stringify(o.type)} — outline objects are storyline / audience / section / replace-section / insert-section / delete-section / reset.`);
    }
  });
  return { next: normalizeOutline({ ...o2, storyline, audience, sections }), errors, touched };
}

// ── wireframe ─────────────────────────────────────────────────────────

/** 结构上的叠加（HTML 本身由服务端用 lp-editor-core 校验）：名字必须是构成里的某一块 */
export function applyWireframeObjects(base: Wireframe, objects: unknown[], outlineNames: string[]): ApplyResult<Wireframe> {
  let sections = clone(base.sections);
  const errors: string[] = [];
  const touched: string[] = [];
  objects.forEach((raw, i) => {
    const o = obj(raw);
    const at = `objects[${i}]`;
    if (o.type === "reset") {
      sections = [];
      touched.push("reset");
      return;
    }
    if (o.type !== "wf-section" && o.type !== "replace-wf-section") return void errors.push(`${at}: unknown type ${JSON.stringify(o.type)} — wireframe objects are wf-section / replace-wf-section / reset.`);
    const name = typeof o.name === "string" ? o.name : "";
    const html = typeof o.html === "string" ? o.html : "";
    if (!outlineNames.includes(name)) return void errors.push(`${at}: ${JSON.stringify(name)} is not a section of the outline — "name" must equal an outline section name verbatim (the wireframe cannot add, remove or reorder sections; that is done in the outline).`);
    if (!html.trim()) return void errors.push(`${at}: "html" is empty.`);
    const idx = sections.findIndex((s) => s.name === name);
    if (o.type === "replace-wf-section" && idx < 0) return void errors.push(`${at}: there is no wireframe section ${JSON.stringify(name)} yet — use "wf-section".`);
    if (idx >= 0) sections[idx] = { name, html };
    else sections.push({ name, html });
    touched.push(`wf:${name}`);
  });
  sections.sort((a, b) => outlineNames.indexOf(a.name) - outlineNames.indexOf(b.name));
  return { next: normalizeWireframe({ ...base, sections }), errors, touched };
}

// ── 逐项审阅：候选与定稿的差异 ────────────────────────────────────────

export type CandidateItemOp = "add" | "replace" | "remove" | "order";
export type CandidateItem = { id: string; op: CandidateItemOp; unit: string; key: string; label: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function keyedDiff<T>(unit: string, defs: T[], cands: T[], keyOf: (x: T) => string, labelOf: (x: T) => string): CandidateItem[] {
  const out: CandidateItem[] = [];
  const dm = new Map(defs.map((x) => [keyOf(x), x]));
  const cm = new Map(cands.map((x) => [keyOf(x), x]));
  for (const c of cands) {
    const k = keyOf(c);
    const d = dm.get(k);
    if (!d) out.push({ id: `${unit}:${k}`, op: "add", unit, key: k, label: labelOf(c) });
    else if (!same(d, c)) out.push({ id: `${unit}:${k}`, op: "replace", unit, key: k, label: labelOf(c) });
  }
  for (const d of defs) if (!cm.has(keyOf(d))) out.push({ id: `${unit}:${keyOf(d)}`, op: "remove", unit, key: keyOf(d), label: labelOf(d) });
  return out;
}

export function diffItems(act: PlanAct, def: unknown, cand: unknown): CandidateItem[] {
  if (act === "messaging") {
    const d = def as Messaging;
    const c = cand as Messaging;
    const items = [...keyedDiff("persona", d.personas, c.personas, (p) => p.name, (p) => p.name), ...keyedDiff("card", d.overview, c.overview, (f) => f.facet, (f) => f.title || f.facet)];
    if (!same(d.axes, c.axes)) items.push({ id: "axes", op: d.axes.length ? (c.axes.length ? "replace" : "remove") : "add", unit: "axes", key: "axes", label: "axes" });
    if (!same(d.zeitgeist, c.zeitgeist)) items.push({ id: "zeitgeist", op: d.zeitgeist.length ? (c.zeitgeist.length ? "replace" : "remove") : "add", unit: "zeitgeist", key: "zeitgeist", label: "zeitgeist" });
    if (!same(d.copies, c.copies) || d.coreCopyId !== c.coreCopyId) items.push({ id: "copies", op: d.copies.length ? "replace" : "add", unit: "copies", key: "copies", label: "copies" });
    return items;
  }
  if (act === "outline") {
    const d = def as Outline;
    const c = cand as Outline;
    const items: CandidateItem[] = [];
    if (d.storyline !== c.storyline) items.push({ id: "storyline", op: d.storyline ? (c.storyline ? "replace" : "remove") : "add", unit: "storyline", key: "storyline", label: "storyline" });
    if (!same(d.audience, c.audience)) items.push({ id: "audience", op: d.audience.length ? (c.audience.length ? "replace" : "remove") : "add", unit: "audience", key: "audience", label: "audience" });
    items.push(...keyedDiff("section", d.sections, c.sections, (s) => s.name, (s) => s.name));
    // 顺序：两边都有的区块，相对顺序变了
    const both = c.sections.map((s) => s.name).filter((n) => d.sections.some((x) => x.name === n));
    const dOrder = d.sections.map((s) => s.name).filter((n) => both.includes(n));
    if (!same(both, dOrder)) items.push({ id: "order", op: "order", unit: "order", key: "order", label: "order" });
    return items;
  }
  const d = def as Wireframe;
  const c = cand as Wireframe;
  return keyedDiff("wf", d.sections, c.sections, (s) => s.name, (s) => s.name);
}

/**
 * 逐项采用：在**现在的定稿**上只应用选中的条目（全部选中时结果就是候选本身）。
 * outlineNames：线框的排序依据（构成的顺序）。
 */
export function mergeItems(act: PlanAct, def: unknown, cand: unknown, ids: string[], outlineNames: string[] = []): unknown {
  const pick = new Set(ids);
  const all = diffItems(act, def, cand);
  if (all.every((i) => pick.has(i.id))) return clone(cand);
  const chosen = all.filter((i) => pick.has(i.id));
  if (act === "messaging") {
    const d = clone(def as Messaging);
    const c = cand as Messaging;
    for (const it of chosen) {
      if (it.unit === "persona") {
        const cp = c.personas.find((p) => p.name === it.key);
        const idx = d.personas.findIndex((p) => p.name === it.key);
        if (it.op === "remove") d.personas = d.personas.filter((p) => p.name !== it.key);
        else if (cp && idx >= 0) d.personas[idx] = clone(cp);
        else if (cp && d.personas.length < MAX_PERSONAS) d.personas.push(clone(cp));
      } else if (it.unit === "card") {
        const cf = c.overview.find((f) => f.facet === it.key);
        if (it.op === "remove") d.overview = d.overview.filter((f) => f.facet !== it.key);
        else if (cf) d.overview = [...d.overview.filter((f) => f.facet !== it.key), clone(cf)];
      } else if (it.unit === "axes") d.axes = clone(c.axes);
      else if (it.unit === "zeitgeist") d.zeitgeist = clone(c.zeitgeist);
      else if (it.unit === "copies") {
        d.copies = clone(c.copies);
        if (c.coreCopyId) d.coreCopyId = c.coreCopyId;
        else delete d.coreCopyId;
      }
    }
    return normalizeMessaging(d);
  }
  if (act === "outline") {
    const d = clone(def as Outline);
    const c = cand as Outline;
    let secs = d.sections;
    for (const it of chosen) {
      if (it.unit === "storyline") d.storyline = c.storyline;
      else if (it.unit === "audience") d.audience = clone(c.audience);
      else if (it.unit === "section") {
        if (it.op === "remove") secs = secs.filter((s) => s.name !== it.key);
        else if (it.op === "replace") secs = secs.map((s) => (s.name === it.key ? clone(c.sections.find((x) => x.name === it.key)!) : s));
      }
    }
    // 新增的按候选里的位置插：放在候选中它前面、且已在结果里的那一块之后
    for (const it of chosen.filter((x) => x.unit === "section" && x.op === "add")) {
      const ci = c.sections.findIndex((s) => s.name === it.key);
      let at = 0;
      for (let j = ci - 1; j >= 0; j--) {
        const k = secs.findIndex((s) => s.name === c.sections[j].name);
        if (k >= 0) {
          at = k + 1;
          break;
        }
      }
      secs.splice(at, 0, clone(c.sections[ci]));
    }
    if (pick.has("order")) {
      const rank = (n: string) => {
        const i = c.sections.findIndex((s) => s.name === n);
        return i < 0 ? Number.MAX_SAFE_INTEGER : i;
      };
      secs = secs.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.name) - rank(b.s.name) || a.i - b.i).map((x) => x.s);
    }
    return normalizeOutline({ ...d, sections: secs });
  }
  const d = clone(def as Wireframe);
  const c = cand as Wireframe;
  let secs = d.sections;
  for (const it of chosen) {
    if (it.op === "remove") secs = secs.filter((s) => s.name !== it.key);
    else {
      const cs = c.sections.find((s) => s.name === it.key)!;
      secs = secs.some((s) => s.name === it.key) ? secs.map((s) => (s.name === it.key ? clone(cs) : s)) : [...secs, clone(cs)];
    }
  }
  if (outlineNames.length) secs.sort((a, b) => outlineNames.indexOf(a.name) - outlineNames.indexOf(b.name));
  return normalizeWireframe({ ...d, sections: secs });
}
