/**
 * A/B 测试的改动清单（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21；检查点 CP-10）：版本 B 相对对照组（线上版本）的块级改动，
 * 写进 Ptengine 体验记录的 INLINE 版本（5.0 assemble_experience.inlineVariants[].changes / 4.0 terminals[].inline）。
 *
 * 线格式 = 公开 npm 包 @ptengine/inline-core 0.3.2 的 change-format/toWireFormat（frontend-base/node_modules/.pnpm/@ptengine+inline-core@0.3.2/
 * node_modules/@ptengine/inline-core/dist/change-format/index.js:1-160、types-BziM_HcI.d.ts）。那个包的 license 是 "UNLICENSED"（没有授权条款），
 * Ptengine 5.0 前端还锁在 0.3.1：不引入，这里按同一写法自己生成，tests/abtests-diff.test.ts 用那个包实际产出的夹具逐字段对照。
 * 只用 Ptengine 后端白名单里的四类（backend engagev5/assemble-tool.service.ts:362-379 INLINE_SAFE_TYPES = 53/54/55/56；其余类型后端静默丢弃）：
 *   53 elementStyle：删块 → display:none（important）；
 *   54 elementContent：改块 → replace（整块 outerHTML，不带 isTextChange = 换元素本身）；新块 → before / after 插到邻居旁；
 *   56 elementMove：挪块 → before / after 邻居（move 自己的模式表：top 0 / bottom 1 / before 2 / after 3，与 content 的 before 3 / after 4 不同）。
 *   （55 属性改动 Kumi 不产出：块级整体替换已经包含属性。）
 * 选择器一律 [data-pt-id="…"]（Kumi 成品保留 data-pt-id，SDK 只按 selector querySelector，ptengine-sdk/src/modules/experience/inline/*）；identifier 写同一个值
 * （SDK 不读 identifier，只给 Ptengine 编辑器回显用）。包装值：字符串 { type: 1, string }、布尔 { type: 8, boolean }（SDK 只认 type 8）。
 * __enableObserver 不写（交给 SDK 按类型的默认：content / move 不观察）。
 * 大小上限（CP-10，Ptengine 答复后调）：单块 html 64KB、整份清单 512KB——后端只有 4MB 请求体上限、列是 mediumtext，没有更细的校验；
 * 清单内联进每档案一份的 SDK（PT-FENCE 合成），太大会拖慢客户站所有页面，所以 Kumi 自己设上限、超了阻止发布。
 */
import { msg, translate, type Locale } from "../i18n/index.ts";

/** 单块 html（UTF-8 字节）上限 */
export const AB_BLOCK_MAX_BYTES = 64 * 1024;
/** 整份改动清单（JSON，UTF-8 字节）上限 */
export const AB_CHANGES_MAX_BYTES = 512 * 1024;
/** 只用这四类（Ptengine 后端白名单） */
export const AB_WIRE_TYPES = [53, 54, 55, 56] as const;

/** data-pt-id 的写法（选择器里直接拼，只收这些字符） */
// i18n-ignore：结构 · data-pt-id 的字符集（与语言无关）；没命中的块不能拼成选择器，阻止发布
export const PT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Kumi 产出的选择器 */
// i18n-ignore：结构 · 选择器 [data-pt-id="…"] 的固定写法；没命中就不是 Kumi 产出的改动，服务端内部写拒绝
export const AB_SELECTOR_RE = /^\[data-pt-id="[A-Za-z0-9_-]{1,64}"\]$/;
export const ptSelector = (id: string): string => `[data-pt-id="${id}"]`;

/** 明文改动（inline-core InlineChange 的子集） */
export type AbPlainChange =
  | { type: "elementStyle"; selector: string; property: string; value: string; important?: boolean }
  | { type: "elementContent"; selector: string; html: string; mode: "replace" | "before" | "after" }
  | { type: "elementMove"; selector: string; targetSelector: string; mode: "before" | "after" };

type WStr = { type: 1; string: string };
type WBool = { type: 8; boolean: boolean };
/** 线格式的一条（数值形态） */
export type AbWireChange =
  | { type: 53; elementStyle: { identifier: WStr; selector: WStr; continueUndo: WBool; property: WStr; value: WStr; important?: WBool } }
  | { type: 54; elementContent: { identifier: WStr; selector: WStr; continueUndo: WBool; html: WStr; mode: number } }
  | { type: 56; elementMove: { identifier: WStr; selector: WStr; continueUndo: WBool; path: WStr; targetIdentifier: WStr; targetSelector: WStr; mode: number } };

const str = (s: string): WStr => ({ type: 1, string: s });
const bool = (b: boolean): WBool => ({ type: 8, boolean: b });
/** inline-core CONTENT_MODE_TO_WIRE / MOVE_MODE_TO_WIRE（两张表刻意分开：同一个词数值不同） */
const CONTENT_MODE = { replace: 0, insert: 1, append: 2, before: 3, after: 4 } as const;
const MOVE_MODE = { top: 0, bottom: 1, before: 2, after: 3 } as const;

/** 明文 → 线格式（键顺序与 inline-core toWireFormat 一致：identifier、selector、continueUndo、各类字段） */
export function toWire(c: AbPlainChange): AbWireChange {
  const common = { identifier: str(c.selector), selector: str(c.selector), continueUndo: bool(false) };
  if (c.type === "elementStyle") return { type: 53, elementStyle: { ...common, property: str(c.property), value: str(c.value), ...(c.important != null ? { important: bool(c.important) } : {}) } };
  if (c.type === "elementContent") return { type: 54, elementContent: { ...common, html: str(c.html), mode: CONTENT_MODE[c.mode] } };
  return { type: 56, elementMove: { ...common, path: str(""), targetIdentifier: str(c.targetSelector), targetSelector: str(c.targetSelector), mode: MOVE_MODE[c.mode] } };
}

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;
export const changesBytes = (changes: unknown[]): number => utf8Bytes(JSON.stringify(changes));

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isWStr = (v: unknown): v is WStr => isObj(v) && v.type === 1 && typeof v.string === "string" && Object.keys(v).length === 2;
const isWBool = (v: unknown): v is WBool => isObj(v) && v.type === 8 && typeof v.boolean === "boolean" && Object.keys(v).length === 2;
const sel = (v: unknown) => isWStr(v) && AB_SELECTOR_RE.test(v.string);

/**
 * 一份改动清单是不是 Kumi 产出的那种（服务端内部写的正文检查用）：只有 53 / 54 / 56、字段齐全且只有这些、选择器都是 [data-pt-id="…"]、
 * 单块与整份不超上限。有问题返回说明，没问题 null。
 */
export function wireChangesProblem(changes: unknown, o: { allowEmpty?: boolean } = {}): string | null {
  if (!Array.isArray(changes) || (!o.allowEmpty && !changes.length) || changes.length > 400) return "changes";
  for (const c of changes) {
    if (!isObj(c)) return "change";
    if (c.type === 53) {
      const d = c.elementStyle;
      if (Object.keys(c).length !== 2 || !isObj(d) || !sel(d.selector) || !sel(d.identifier) || !isWBool(d.continueUndo) || !isWStr(d.property) || !isWStr(d.value)) return "style";
      if (Object.keys(d).some((k) => !["identifier", "selector", "continueUndo", "property", "value", "important"].includes(k)) || (d.important !== undefined && !isWBool(d.important))) return "style";
    } else if (c.type === 54) {
      const d = c.elementContent;
      if (Object.keys(c).length !== 2 || !isObj(d) || !sel(d.selector) || !sel(d.identifier) || !isWBool(d.continueUndo) || !isWStr(d.html) || ![0, 3, 4].includes(d.mode as number)) return "content";
      if (Object.keys(d).some((k) => !["identifier", "selector", "continueUndo", "html", "mode"].includes(k))) return "content";
      if (utf8Bytes(d.html.string) > AB_BLOCK_MAX_BYTES) return "block_size";
    } else if (c.type === 56) {
      const d = c.elementMove;
      if (Object.keys(c).length !== 2 || !isObj(d) || !sel(d.selector) || !sel(d.identifier) || !isWBool(d.continueUndo) || !isWStr(d.path) || !sel(d.targetSelector) || !sel(d.targetIdentifier) || ![2, 3].includes(d.mode as number)) return "move";
      if (Object.keys(d).some((k) => !["identifier", "selector", "continueUndo", "path", "targetIdentifier", "targetSelector", "mode"].includes(k))) return "move";
    } else return "type";
  }
  if (changesBytes(changes) > AB_CHANGES_MAX_BYTES) return "total_size";
  return null;
}

// ── 人话摘要 ─────────────────────────────────────────

/** 一块的改动（摘要与确认卡用）：before / after 是改了的那段文字（最多 40 字，没有文字改动时不给）；anchor 是挪到 / 插到谁旁边 */
export type AbDiffEntry = {
  id: string;
  name: string;
  change: "modified" | "added" | "removed" | "moved";
  moved: boolean;
  before?: string;
  after?: string;
  anchor?: { name: string; where: "before" | "after" };
  /** 这一块写进清单的 html 字节数（改 / 新增） */
  bytes?: number;
};

/** 不能发布的原因（大小上限、块定位不到） */
export type AbDiffProblem =
  | { kind: "block_too_large"; id: string; name: string; bytes: number; limit: number }
  | { kind: "changes_too_large"; bytes: number; limit: number }
  | { kind: "block_unaddressable"; id: string; name: string }
  | { kind: "no_anchor"; id: string; name: string }
  /** 改 / 新增的块里有 <script>：SDK 插 html 时脚本不会执行（浏览器对 innerHTML 插进来的脚本不执行），版本 B 的效果会和编辑器里不一样 */
  | { kind: "block_has_script"; id: string; name: string }
  | { kind: "no_changes" };

const LINES = {
  modified: msg("「{name}」{before} → {after}"),
  modifiedPlain: msg("「{name}」有改动"),
  added: msg("新增「{name}」（在「{anchor}」{where}）"),
  removed: msg("去掉「{name}」"),
  moved: msg("「{name}」挪到「{anchor}」{where}"),
  before: msg("abtest-where::前面"),
  after: msg("abtest-where::后面"),
};

/** 每个改了的块一行人话（按界面语言），例：「首屏」焕新肌肤 → 敏感肌也安心 */
export function summaryLines(entries: AbDiffEntry[], ui: Locale): string[] {
  const where = (w: "before" | "after" | undefined) => translate(ui, w === "before" ? LINES.before : LINES.after);
  return entries.map((e) => {
    if (e.change === "modified") return e.before !== undefined && e.after !== undefined ? translate(ui, LINES.modified, { name: e.name, before: e.before || "—", after: e.after || "—" }) : translate(ui, LINES.modifiedPlain, { name: e.name });
    if (e.change === "added") return translate(ui, LINES.added, { name: e.name, anchor: e.anchor?.name ?? "", where: where(e.anchor?.where) });
    if (e.change === "removed") return translate(ui, LINES.removed, { name: e.name });
    return translate(ui, LINES.moved, { name: e.name, anchor: e.anchor?.name ?? "", where: where(e.anchor?.where) });
  });
}
