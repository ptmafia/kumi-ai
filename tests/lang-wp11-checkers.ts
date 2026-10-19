// WP11（上传列画像声明）的 E-repro 判法：tests/fixtures/lang-repro/wp11.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法用审计例句的原文当列名 / 单元格，走服务端同一套：画像（profileTable）、长出类型（growType）、声明核对（column-decl.ts）、
// 导入逐格（coerceCell / optionMatcher）、xlsx 读表（parseTableFile），返回问题（空数组 = 通过）。
import { strToU8, zipSync } from "fflate";
import { growType, propertyNameOf } from "../shared/ontology/build/grow-type.ts";
import { profileTable } from "../shared/ontology/build/profile.ts";
import { columnDeclErrors, columnRuleErrors } from "../shared/ontology/build/column-decl.ts";
import { optionMatcher, suggestColumnMapping } from "../shared/ontology/build/column-map.ts";
import { periodRenameText } from "../shared/ontology/build/choice-check.ts";
import { coerceCell } from "../shared/ontology/import.ts";
import { parseTableFile } from "../server/engine/tabular.ts";
import type { Cell } from "../shared/ontology/build/values.ts";
import type { ObjectTypeDef } from "../shared/ontology/types.ts";

type C = Record<string, any>;
const table = (columns: string[], rows: Cell[][]) => ({ columns, rows: rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? null]))) });
const grow = (t: ReturnType<typeof table>, columns?: any[], extra: Record<string, unknown> = {}) => growType({ table: t, name: "thing", title: "Thing", sourceLabel: "f.csv", locale: "en", ...(columns ? { columns } : {}), ...extra });
const propOf = (g: ReturnType<typeof growType>, column: string) => g.properties.find((p) => p.column === column);

/** 最小的 xlsx：第一列的数字格子设了日期格式（numFmtId 14） */
function xlsxWithDates(header: string[], rows: (string | number)[][]): Uint8Array {
  const col = (i: number) => String.fromCharCode(65 + i);
  const cell = (v: string | number, ci: number, ri: number) => (typeof v === "number" ? `<c r="${col(ci)}${ri}"${ci === 0 ? ' s="1"' : ""}><v>${v}</v></c>` : `<c r="${col(ci)}${ri}" t="inlineStr"><is><t>${v}</t></is></c>`);
  const xml = [header, ...rows].map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => cell(v, ci, ri + 1)).join("")}</row>`).join("");
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8(`<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/styles.xml": strToU8(`<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy&quot;년&quot; m&quot;월&quot; d&quot;일&quot;"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${xml}</sheetData></worksheet>`),
  });
}

export const WP11_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #34：编号列按值的特征（不重复、等长的整数）认出来当主键，不算值域和合计；或由模型声明 role:"identifier"（服务端核对唯一） */
  wp11_identifier: (c) => {
    const t = table([c.header, "Product", "Amount"], c.values.map((v: Cell, i: number) => [v, ["A", "B", "A", "C", "B"][i % 5], [1000, 2500, 1200, 800, 3000][i % 5]]));
    const g = grow(t, c.declare ? [{ column: c.header, role: "identifier" }] : undefined);
    const out: string[] = [];
    const p = propOf(g, c.header);
    if (!p) return ["没长出这一列"];
    if (JSON.stringify(g.type.primaryKey) !== JSON.stringify([p.property])) out.push(`主键是 ${g.type.primaryKey.join("+")}，不是「${c.header}」`);
    if (["number", "currency"].includes(p.type)) out.push(`编号列成了 ${p.type}`);
    const prof = g.profile.columns.find((x) => x.column === c.header)!;
    if (prof.numeric) out.push("编号列算了值域 / 合计");
    if (prof.role !== "identifier") out.push(`画像的角色是 ${prof.role}`);
    // 声明成编号、值却有重复：退回
    const dup = table([c.header], [[c.values[0]], [c.values[0]], [c.values[1]]]);
    if (!columnDeclErrors(dup, [{ column: c.header, role: "identifier" }]).some((e) => e.code === "mismatch")) out.push("有重复值的列声明成编号也通过了");
    return out;
  },
  /** #66：列声明 periodGrain → 提示加周期日期（没有日期列）或先问是哪个周期（有日期列） */
  wp11_period: (c) => {
    const rows: Cell[][] = [["A", 12], ["B", 30], ["C", 7], ["D", 19]];
    const t = c.dated ? table(["Name", "Date", c.header], rows.map((r, i) => [r[0], `2026-11-0${i + 1}`, r[1]])) : table(["Name", c.header], rows);
    const g = grow(t, [{ column: c.header, periodGrain: c.grain }]);
    const out: string[] = [];
    if (!g.period) return ["没提示周期"];
    if (g.period.grain !== c.grain) out.push(`周期是 ${g.period.grain}`);
    if (!g.period.columns.includes(c.header)) out.push(`周期列里没有「${c.header}」`);
    if (c.dated && g.period.dated !== "Date") out.push("有日期列却没说跟着哪个日期");
    if (!Object.values(g.periodProps).includes(c.grain)) out.push("没记下声明了周期的属性");
    return out;
  },
  /** #67：声明了 periodGrain 的属性改名丢了周期（新标题、说明里都没有原来的叫法）→ 退回；说明里写明原列名 → 通过 */
  wp11_period_rename: (c) => {
    const proposed = { thing: { name: "thing", properties: [{ name: "new_followers", title: c.title, description: `「${c.title}」列：数字。` }] } };
    const periods = { thing: { new_followers: "week" } };
    const change = (p: Record<string, string>) => [{ kind: "property", op: "update", type: "thing", name: "new_followers", value: { name: "new_followers", ...p } }];
    const out: string[] = [];
    if (!periodRenameText(proposed, change({ title: c.newTitle, description: "" }), periods)) out.push("丢了周期的改名没退回");
    if (periodRenameText(proposed, change({ title: c.newTitle, description: `${c.keep}「${c.title}」` }), periods)) out.push("说明里写明了原列名仍被退回");
    if (periodRenameText(proposed, change({ title: c.newTitle, description: "" }), {})) out.push("没声明周期的属性也被退回（不该按周期词判断）");
    return out;
  },
  /** #84：按整列推断日期写法（年월일、点分、Intl 月份名、佛历） */
  wp11_date: (c) => {
    const p = profileTable(table(["d"], c.values.map((v: string) => [v])), c.region ? { region: c.region } : {});
    const col = p.columns[0];
    const out: string[] = [];
    if (col.kind !== "date") return [`整列认成了 ${col.kind}`];
    if (col.dates?.from !== c.from) out.push(`最早日期 ${col.dates?.from}，期望 ${c.from}`);
    if (c.to && col.dates?.to !== c.to) out.push(`最晚日期 ${col.dates?.to}，期望 ${c.to}`);
    return out;
  },
  /** #85：xlsx 的日期格子按 numFmt 认（列名是什么语言都一样），不当成 45566 这种整数去加总 */
  wp11_xlsx_date: (c) => {
    const bytes = xlsxWithDates([c.header, "Qty"], [[45366, 3], [45367, 5], [45397, 2]]);
    const parsed = parseTableFile({ name: "f.xlsx", mimeType: "", bytes });
    if (parsed.type !== "table") return ["没读成表格"];
    const p = profileTable(parsed.table);
    const col = p.columns[0];
    const out: string[] = [];
    if (col.kind !== "date") out.push(`日期列认成了 ${col.kind}`);
    if (col.numeric) out.push("日期列算了合计");
    if (col.dates?.from !== "2024-03-15" || col.dates?.to !== "2024-04-15") out.push(`日期跨度 ${col.dates?.from} ~ ${col.dates?.to}`);
    const g = grow(parsed.table);
    if (propOf(g, c.header)?.type !== "date") out.push(`属性类型 ${propOf(g, c.header)?.type}`);
    return out;
  },
  /** #86：起止日期按结构认（逐行「开始 ≤ 结束」）不当发生时间；发生时间由 role:"event_time" 声明，服务端核对是日期列 */
  wp11_event_time: (c) => {
    const out: string[] = [];
    if (c.mode === "range") {
      const t = table(["Store", "Campaign", c.header, c.end, "Budget"], [
        ["S1", "Spring", "2026-03-01", "2026-03-15", 1000],
        ["S1", "Summer", "2026-06-01", "2026-06-20", 2000],
        ["S2", "Spring", "2026-03-02", "2026-03-10", 1500],
        ["S2", "Summer", "2026-06-05", "2026-06-30", 900],
      ]);
      const g = grow(t);
      if (g.type.kind !== "entity") out.push(`起止时间的表成了 ${g.type.kind}（发生时间 ${g.type.timeProperty}）`);
    } else {
      // 同一篇标题在不同日子又发了一次：单独的标题区分不了每一条，主键要带上日期
      const t = table(["Title", c.header, "Views"], [["Post A", "2026-03-01", 100], ["Post B", "2026-03-04", 250], ["Post A", "2026-03-09", 80]]);
      const g = grow(t, [{ column: c.header, role: "event_time" }]);
      const p = propOf(g, c.header);
      if (g.type.kind !== "event" || g.type.timeProperty !== p?.property) out.push(`声明了发生时间仍是 ${g.type.kind} / ${g.type.timeProperty}`);
      if (!g.type.primaryKey.includes(p?.property ?? "")) out.push(`主键 ${g.type.primaryKey.join("+")} 没带上日期，下次同名会覆盖`);
    }
    // 声明成发生时间的不是日期列：退回
    const bad = table([c.header], [["a"], ["b"], ["c"]]);
    if (!columnDeclErrors(bad, [{ column: c.header, role: "event_time" }]).some((e) => e.code === "mismatch")) out.push("不是日期的列声明成发生时间也通过了");
    return out;
  },
  /** #118：列声明 currency（ISO），金额列带币种；不合法的代码退回 */
  wp11_currency: (c) => {
    const t = table(["Item", c.header], [["a", 152000], ["b", 98000], ["c", 231000]]);
    const g = grow(t, [{ column: c.header, currency: c.currency }]);
    const p = g.type.properties.find((x) => x.name === propOf(g, c.header)?.property);
    const out: string[] = [];
    if (p?.type !== "currency") out.push(`类型是 ${p?.type}`);
    if (p?.currency !== c.currency) out.push(`币种是 ${p?.currency}`);
    if (!columnDeclErrors(t, [{ column: c.header, currency: "WON" }]).some((e) => e.code === "enum")) out.push("不合法的币种代码也通过了");
    return out;
  },
  /** #119：列名括号里的币种单位（원 / Rp / R$ / đ）转成币种 */
  wp11_unit: (c) => {
    const p = profileTable(table([c.header], [[1200], [3400], [560]]));
    const col = p.columns[0];
    const out: string[] = [];
    if (col.unit !== c.currency) out.push(`单位是 ${col.unit}`);
    if (col.kind !== "currency") out.push(`类型是 ${col.kind}`);
    return out;
  },
  /** #120：列声明 blankTokens（服务端核对出现过），占位文字当空值；没出现过的写法退回 */
  wp11_blank: (c) => {
    const t = table(["Name", "Sales"], [["a", 120], ["b", c.token], ["c", 80], ["d", 95]]);
    const decl = [{ column: "Sales", blankTokens: [c.token] }];
    const out: string[] = [];
    if (columnDeclErrors(t, decl).length) out.push(`出现过的占位被退回：${columnDeclErrors(t, decl)[0].hint}`);
    const col = profileTable(t, { declared: { Sales: { blankTokens: [c.token] } } }).columns[1];
    if (col.kind !== "number" && col.kind !== "currency") out.push(`声明后仍是 ${col.kind}`);
    if (col.nulls !== 1) out.push(`空值 ${col.nulls} 个`);
    if (coerceCell({ type: "number" }, c.token, "UTC", undefined, { blankTokens: [c.token] }) !== null) out.push("导入时占位没当空");
    if (!columnDeclErrors(t, [{ column: "Sales", blankTokens: ["zzz-not-there"] }]).some((e) => e.code === "mismatch")) out.push("没出现过的占位也通过了");
    return out;
  },
  /** #121：只有两种取值的列由模型声明 boolMap，读成布尔；列里有声明以外的值退回 */
  wp11_bool: (c) => {
    const vals = [c.yes, c.no, c.yes, c.yes, c.no];
    const t = table(["Name", "Flag"], vals.map((v, i) => [`n${i}`, v]));
    const boolMap = { true: [c.yes], false: [c.no] };
    const out: string[] = [];
    if (columnDeclErrors(t, [{ column: "Flag", boolMap }]).length) out.push(`合法的 boolMap 被退回：${columnDeclErrors(t, [{ column: "Flag", boolMap }])[0].hint}`);
    const col = profileTable(t, { declared: { Flag: { boolMap } } }).columns[1];
    if (col.kind !== "boolean" || col.propertyType !== "boolean") out.push(`声明后是 ${col.kind} / ${col.propertyType}`);
    if (coerceCell({ type: "boolean" }, c.yes, "UTC", undefined, { boolMap }) !== true || coerceCell({ type: "boolean" }, c.no, "UTC", undefined, { boolMap }) !== false) out.push("导入时没读成 true / false");
    const extra = table(["Flag"], [[c.yes], [c.no], ["maybe"]]);
    if (!columnDeclErrors(extra, [{ column: "Flag", boolMap }]).some((e) => e.code === "mismatch")) out.push("列里有声明以外的值也通过了");
    return out;
  },
  /** #126：模型给渠道值到平台选项的映射，服务端按选项核对 */
  wp11_option_map: (c) => {
    const options = [{ value: "meta" }, { value: "google_ads" }, { value: "tiktok" }];
    const t = table(["Channel"], [[c.value], ["Other"]]);
    const out: string[] = [];
    const match = optionMatcher(options, { [c.value]: c.option });
    if (match(c.value) !== c.option) out.push(`「${c.value}」对到 ${match(c.value)}`);
    if (columnRuleErrors(t, { Channel: { optionMap: { [c.value]: c.option } } }, () => options).length) out.push("合法的映射被退回");
    if (!columnRuleErrors(t, { Channel: { optionMap: { [c.value]: "snapchat" } } }, () => options).some((e) => e.code === "enum")) out.push("映射到不存在的选项也通过了");
    if (coerceCell({ type: "single_select", options }, c.value, "UTC", undefined, { optionMap: { [c.value]: c.option } }) !== c.option) out.push("导入时没按映射整理");
    return out;
  },
  /** #152：模型给属性机器名（按 ONTO_NAME 校验）；带重音的拉丁字母去重音后当名字 */
  wp11_name: (c) => {
    const t = table([c.header, "Qty"], [["x", 1], ["y", 2], ["z", 3]]);
    const out: string[] = [];
    if (c.name) {
      const g = grow(t, [{ column: c.header, name: c.name }]);
      if (propOf(g, c.header)?.property !== c.name) out.push(`属性名是 ${propOf(g, c.header)?.property}`);
      if (!columnDeclErrors(t, [{ column: c.header, name: "Bad Name" }]).some((e) => e.code === "enum")) out.push("不合规的属性名也通过了");
      const plain = grow(t);
      if (!plain.unnamed.includes(c.header)) out.push("没声明名字、用了 field_N 的列没列出来");
    } else if (propertyNameOf(c.header) !== c.expect) out.push(`属性名是 ${propertyNameOf(c.header)}，期望 ${c.expect}`);
    return out;
  },
  /** #156：子串匹配加词边界（Tienda 不含 end、Hotel 不含 tel），不配到 end_date / phone */
  wp11_concept: (c) => {
    const t = table([c.header], [["Madrid Centro"], ["Barcelona Sur"], ["Valencia Puerto"]]);
    const target: Pick<ObjectTypeDef, "name" | "properties" | "primaryKey"> = {
      name: "store",
      primaryKey: ["code"],
      properties: [
        { name: "code", title: "code", type: "text" },
        { name: "end_date", title: "End date", type: "date" },
        { name: "phone", title: "Phone", type: "phone" },
      ] as never,
    };
    const s = suggestColumnMapping(t, target);
    const col = s.columns[0];
    const out: string[] = [];
    if (s.mapping[c.header] === c.notTo) out.push(`配到了 ${c.notTo}`);
    if (col.candidates.some((x) => x.id === c.notTo)) out.push(`候选里有 ${c.notTo}（${col.candidates.find((x) => x.id === c.notTo)!.score}）`);
    if (profileTable(t).columns[0].pii) out.push("被当成个人信息");
    return out;
  },
};
