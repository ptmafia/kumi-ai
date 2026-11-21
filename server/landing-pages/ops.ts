/**
 * 落地页的 AI 编辑事务（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.3）：一笔 = v4 EditOp 数组（set / insert / delete / move / replace）。
 *
 * - 补 id：insert / replace 片段里缺 data-pt-id 的结构节点，先在克隆文档的目标位置上 normalize 补齐（core 唯一生成 id 的地方，和编辑器同一规则），
 *   根节点仍没有 id 时补一个 pt-xxxxxxxx（replace 的根沿用被替换元素的 id）。补好 id 的 op 原样发给编辑器（aiApplyBlock），两侧字节一致。
 * - 护栏：core 的 apply 自带（片段 / 富文本 / 属性里禁脚本与事件属性、id 命中、结构放置）；这里再拦 javascript: 之类的可执行地址，
 *   整份结果过 rejectExecutableContent 与 validate——只拦这笔改动新带进来的结构性错误（页面原有的问题留给页面检查）。
 * - 原子：任一步失败整笔不生效，返回 { ok: false, code, index }，源一个字节都不变。
 * - op 里只由 core 生成逆操作时才填的字段（textOffset、nodeIndex、restore、exact）不收：AI 不该用它们。
 */
import { containerDepth, fragmentElementRoots, isWrapLayer, layerOf, MAX_CONTAINER_DEPTH, type EditOp, type Issue } from "@ptengine/lp-editor-core";
import { core } from "./core.ts";
import { freshPtId } from "../../shared/landing-pages/source.ts";

export type ApplyOpsResult = { ok: true; source: string; ops: EditOp[]; inverse: EditOp[] } | { ok: false; code: string; index: number; ptId?: string; params?: Record<string, string | number> };

export const MAX_OPS = 200;
const KINDS = new Set(["set", "insert", "delete", "move", "replace"]);
/** 这笔改动新带进来就拒收的结构性错误（其余规则是页面检查的事，草稿里可以暂时有） */
export const FATAL_RULES = new Set(["FORMAT_MISSING", "ID_DUPLICATE", "ID_CONFLICT", "ID_FORMAT", "SCRIPT_FORBIDDEN", "STYLE_FORBIDDEN", "STRUCTURE", "MULTI_ROOT", "COMPONENT_UNKNOWN"]);
// i18n-ignore：结构 · 可执行地址的 URL 协议（与语言无关，先去掉空白与控制字符，同浏览器解析地址的做法）；没命中就按普通地址交给 core 护栏
const EXEC_URL = /^(?:javascript|vbscript|data:text\/html)/i;
const URL_ATTRS = ["href", "src", "action", "formaction", "xlink:href", "data-pt-href", "poster", "data"];

/** 一个地址是不是可执行的（javascript: / vbscript: / data:text/html；地址里夹的空白、制表、换行、控制字符都去掉再判断） */
export const isExecUrl = (v: string) => EXEC_URL.test(v.replace(/[\u0000-\u0020\u007f]+/g, ""));

/** 一棵树里有没有带可执行地址的元素（编辑器保存与 AI 改动共用） */
export function execUrlInTree(root: ParentNode): boolean {
  for (const el of Array.from(root.querySelectorAll("*")))
    for (const a of URL_ATTRS) {
      const v = el.getAttribute(a);
      if (v && isExecUrl(v)) return true;
    }
  return false;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => typeof v === "string";

/** 形状检查并去掉只给逆操作用的字段；不合格返回 null */
function cleanOp(raw: unknown): EditOp | null {
  if (!isObj(raw) || !str(raw.op) || !KINDS.has(raw.op as string)) return null;
  switch (raw.op) {
    case "set": {
      if (!str(raw.id)) return null;
      if (raw.attrs !== undefined && !isObj(raw.attrs)) return null;
      if (raw.classes !== undefined && !isObj(raw.classes)) return null;
      if (raw.text !== undefined && !str(raw.text)) return null;
      const op: EditOp = { op: "set", id: raw.id as string };
      if (raw.attrs) op.attrs = raw.attrs as Record<string, string | null>;
      if (raw.classes) {
        const c = raw.classes as Obj;
        const list = (v: unknown) => (Array.isArray(v) ? v.filter(str).map(String) : undefined);
        op.classes = { ...(list(c.add) ? { add: list(c.add) } : {}), ...(list(c.remove) ? { remove: list(c.remove) } : {}) };
      }
      if (raw.text !== undefined) op.text = raw.text as string;
      return op;
    }
    case "insert":
      if (!str(raw.parentId) || !Number.isInteger(raw.index) || !str(raw.html)) return null;
      return { op: "insert", parentId: raw.parentId as string, index: raw.index as number, html: raw.html as string };
    case "delete":
      return str(raw.id) ? { op: "delete", id: raw.id as string } : null;
    case "move":
      if (!str(raw.id) || !str(raw.parentId) || !Number.isInteger(raw.index)) return null;
      return { op: "move", id: raw.id as string, parentId: raw.parentId as string, index: raw.index as number };
    case "replace":
      return str(raw.id) && str(raw.html) ? { op: "replace", id: raw.id as string, html: raw.html as string } : null;
  }
  return null;
}

// i18n-ignore：给模型看的一笔改动的形状说明（INVALID_OPS / INVALID_OP 时随错误一起返回，让模型照着改对）
export const OPS_SHAPE =
  "change 是 op 数组（JSON 数组本身，不要包成字符串），1–200 步，按顺序生效：" +
  "set { op:\"set\", id, attrs?: { 属性: 值|null }, classes?: { add?: string[], remove?: string[] }, text? }；" +
  "insert { op:\"insert\", parentId, index: 整数, html: 只有一个根元素的片段 }（区块插进 body 的 parentId 是 \"root\"）；" +
  "delete { op:\"delete\", id }；move { op:\"move\", id, parentId, index: 整数 }；replace { op:\"replace\", id, html }。id / parentId 是 module_read 结构摘要里的 data-pt-id。";
// i18n-ignore：同上，一条示例
export const OPS_EXAMPLE = '[{"op":"insert","parentId":"root","index":1,"html":"<section data-pt-name=\\"痛点\\"><div class=\\"mx-auto max-w-5xl px-6\\"><h2 data-pt-type=\\"text\\">…</h2></div></section>"},{"op":"set","id":"e12","text":"新标题"}]';

/** 一步 op 哪里不对（给模型看：缺哪个字段、类型不对）；合格返回 null */
export function opProblem(raw: unknown): string | null {
  // i18n-ignore：给模型看的说明
  if (typeof raw === "string") return "这一步是字符串，要的是对象（不要把 op 写成 JSON 字符串）";
  if (!isObj(raw)) return "这一步不是对象";
  if (!str(raw.op) || !KINDS.has(raw.op as string)) return `op 要是 set / insert / delete / move / replace 之一（现在是 ${JSON.stringify(raw.op ?? null).slice(0, 40)}）`;
  const need = (k: string, kind: "string" | "integer") => (kind === "string" ? !str(raw[k]) : !Number.isInteger(raw[k])) ? `${raw.op} 缺 ${k}（要${kind === "string" ? "字符串" : "整数"}）` : null;
  switch (raw.op) {
    case "set":
      return need("id", "string") ?? (raw.attrs !== undefined && !isObj(raw.attrs) ? "set 的 attrs 要是对象" : raw.classes !== undefined && !isObj(raw.classes) ? "set 的 classes 要是 { add?, remove? }" : raw.text !== undefined && !str(raw.text) ? "set 的 text 要是字符串" : null);
    case "insert":
      return need("parentId", "string") ?? need("index", "integer") ?? need("html", "string");
    case "delete":
      return need("id", "string");
    case "move":
      return need("id", "string") ?? need("parentId", "string") ?? need("index", "integer");
    case "replace":
      return need("id", "string") ?? need("html", "string");
  }
  return null;
}

/** 片段 / 属性里有没有可执行地址 */
function execUrlIn(doc: Document, op: EditOp): boolean {
  if (op.op === "set" && op.attrs) for (const [k, v] of Object.entries(op.attrs)) if (URL_ATTRS.includes(k.toLowerCase()) && typeof v === "string" && isExecUrl(v)) return true;
  const html = op.op === "insert" || op.op === "replace" ? op.html : op.op === "set" ? op.text : undefined;
  return !!html && execUrlInTree(core.parseFragment(doc, html));
}

const idsOf = (doc: Document) => new Set(Array.from(doc.querySelectorAll("[data-pt-id]")).map((e) => e.getAttribute("data-pt-id")!));

/** insert / replace：在克隆文档的目标位置上补 id，返回补好 id 的片段（定位不到时原样返回，交给 apply 报错） */
function fillIds(work: Document, op: EditOp & { op: "insert" | "replace" }): string {
  const clone = work.cloneNode(true) as Document;
  const frag = core.parseFragment(clone, op.html);
  const roots = fragmentElementRoots(frag);
  if (roots.length !== 1) return op.html;
  const root = roots[0]!;
  if (op.op === "insert") {
    const parent = core.guards.findById(clone, op.parentId);
    if (!parent) return op.html;
    parent.appendChild(root);
  } else {
    const target = core.guards.findById(clone, op.id);
    if (!target) return op.html;
    if (!root.getAttribute("data-pt-id")) root.setAttribute("data-pt-id", op.id);
    target.replaceWith(root);
  }
  core.normalize(clone);
  if (!root.getAttribute("data-pt-id")) root.setAttribute("data-pt-id", freshPtId(idsOf(clone)));
  return core.serialize(root);
}

const issueKey = (i: Pick<Issue, "rule" | "ptId" | "params">) => `${i.rule}\n${i.ptId ?? ""}\n${JSON.stringify(i.params ?? {})}`;

/** 结构性错误（FATAL_RULES）：AI 改动前后各算一次，只拦新出现的 */
export function fatalIssues(doc: Document): Issue[] {
  // 库组件（组件资产）找不到不在这里拦：草稿可以先放壳，页面检查与发布时按调用者可见性报 COMPONENT_MISSING
  return core.validate(doc, { knownComponentsOnly: true }).issues.filter((i) => i.severity === "error" && FATAL_RULES.has(i.rule) && !(i.rule === "COMPONENT_UNKNOWN" && i.params?.component === "lib"));
}

const isContainer = (el: Element) => layerOf(el) === "container" && !isWrapLayer(el);
type BeforeState = WeakMap<Element, { deep: boolean; hadContainerChild: boolean }>;

/** 改动前每个元素的状态（同一份文档上按元素身份记，不靠可能缺失的 data-pt-id） */
function snapshotDepth(doc: Document): BeforeState {
  const m: BeforeState = new WeakMap();
  for (const el of Array.from(doc.body?.querySelectorAll("*") ?? [])) m.set(el, { deep: containerDepth(el) > MAX_CONTAINER_DEPTH, hadContainerChild: Array.from(el.children).some(isContainer) });
  return m;
}

/**
 * 这笔改动新带进来、嵌得超过两层的容器（core 的 canContain 只在逐个放置时查深度，insert / replace 的片段内部要在这里补查，免得页面之后在编辑器里改不动）。
 * 只看容器（叶子的深度不算）；与 canContain 一致：父元素改动前就已经太深、或已经有容器子元素时，新的同级容器放行（存量页面、Figma 还原出来的深页面照样能加东西）。
 * 只约束 AI 编辑通道（module_edit）；编辑器经 REST 保存草稿时靠编辑器自己的放置规则。
 */
function newTooDeep(doc: Document, before: BeforeState): Element | undefined {
  for (const el of Array.from(doc.body?.querySelectorAll("*") ?? [])) {
    if (before.has(el) || !isContainer(el) || containerDepth(el) <= MAX_CONTAINER_DEPTH) continue;
    const parent = el.parentElement;
    const p = parent ? before.get(parent) : undefined;
    if (p && (p.deep || p.hadContainerChild)) continue;
    return el;
  }
  return undefined;
}

/** 被这组 op 直接点名的元素是第几步（定位校验失败的那一步）；找不到时最后一步 */
function opIndexFor(ops: EditOp[], ptId: string | undefined): number {
  if (ptId) {
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i]!;
      if (("id" in o && o.id === ptId) || ("parentId" in o && o.parentId === ptId)) return i;
      if ((o.op === "insert" || o.op === "replace") && o.html.includes(`"${ptId}"`)) return i;
    }
  }
  return ops.length - 1;
}

/** 应用一笔 AI 改动：补 id → 逐条在工作副本上试 → 在原文档上一次应用（拿逆操作）→ 校验。失败整笔不生效 */
export function applyOps(source: string, raw: unknown): ApplyOpsResult {
  // i18n-ignore：给模型看的说明
  if (!Array.isArray(raw) || !raw.length) return { ok: false, code: "INVALID_OPS", index: 0, params: { problem: typeof raw === "string" ? "change 是字符串：要的是 op 数组本身" : Array.isArray(raw) ? "op 数组是空的" : "change 不是 op 数组" } };
  if (raw.length > MAX_OPS) return { ok: false, code: "TOO_MANY_OPS", index: MAX_OPS };
  const work = core.parse(source);
  const filled: EditOp[] = [];
  for (let i = 0; i < raw.length; i++) {
    let op = cleanOp(raw[i]);
    if (!op) return { ok: false, code: "INVALID_OP", index: i, params: { problem: opProblem(raw[i]) ?? "这一步的形状不对" } };
    if (execUrlIn(work, op)) return { ok: false, code: "SCRIPT_FORBIDDEN", index: i, params: { attr: "href" } };
    if (op.op === "insert" || op.op === "replace") op = { ...op, html: fillIds(work, op) };
    const r = core.apply(work, [op]);
    if (!r.ok) return { ok: false, code: r.error.code, index: i, ...(r.error.ptId ? { ptId: r.error.ptId } : {}), ...(r.error.params ? { params: { ...r.error.params } } : {}) };
    filled.push(op);
  }
  const before = core.parse(source);
  const known = new Set(fatalIssues(before).map(issueKey));
  const hadExec = !!core.guards.rejectExecutableContent(before);
  const doc = core.parse(source);
  const depthBefore = snapshotDepth(doc);
  const r = core.apply(doc, filled);
  if (!r.ok) return { ok: false, code: r.error.code, index: r.failedIndex, ...(r.error.ptId ? { ptId: r.error.ptId } : {}) };
  const exec = core.guards.rejectExecutableContent(doc);
  if (exec && !hadExec) return { ok: false, code: exec.code, index: opIndexFor(filled, exec.ptId), ...(exec.ptId ? { ptId: exec.ptId } : {}), ...(exec.params ? { params: { ...exec.params } } : {}) };
  const deep = newTooDeep(doc, depthBefore);
  if (deep) {
    const ptId = deep.getAttribute("data-pt-id") ?? undefined;
    const top = ptId ? filled.findIndex((o) => (o.op === "insert" || o.op === "replace") && o.html.includes(`"${ptId}"`)) : -1;
    return { ok: false, code: "STRUCTURE", index: top >= 0 ? top : opIndexFor(filled, ptId), ...(ptId ? { ptId } : {}), params: { reason: "container-too-deep" } };
  }
  const fresh = fatalIssues(doc).find((i) => !known.has(issueKey(i)));
  if (fresh) return { ok: false, code: fresh.rule, index: opIndexFor(filled, fresh.ptId), ...(fresh.ptId ? { ptId: fresh.ptId } : {}), ...(fresh.params ? { params: { ...fresh.params } } : {}) };
  return { ok: true, source: core.serialize(doc), ops: filled, inverse: r.inverse };
}

/** 一笔改动的计数（给人看的摘要由调用方按语言拼） */
export function opCounts(ops: EditOp[]): Record<EditOp["op"], number> {
  const out = { set: 0, insert: 0, delete: 0, move: 0, replace: 0 };
  for (const o of ops) out[o.op]++;
  return out;
}
