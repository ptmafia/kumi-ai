// WP11 上传列画像声明（语言无关设计 3.1、计划 WP11）：列的角色、周期、币种、空值与是否写法由模型声明，服务端按值核对；
// 不声明时按值的特征 / 结构认（编号、起止日期、xlsx 日期格式、整列的日期写法），不按中英日列名猜。
// 审计例句在 tests/fixtures/lang-repro/wp11.json（tests/lang-wp11-checkers.ts）；这里测机制本身的边界。
import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { codeRoleOf, isMachineId, profileTable } from "../shared/ontology/build/profile.ts";
import { columnDeclErrors, columnRuleErrors, declaredForProfile, rulesOfDecls, totalRowErrors } from "../shared/ontology/build/column-decl.ts";
import { growType, rangeColumns } from "../shared/ontology/build/grow-type.ts";
import { nameContains, suggestColumnMapping } from "../shared/ontology/build/column-map.ts";
import { periodRenameText, scratchPeriodsOf } from "../shared/ontology/build/choice-check.ts";
import { monthFirstOfRegion, parseDateLike } from "../shared/ontology/build/values.ts";
import { convertRow } from "../shared/ontology/import.ts";
import { dateFormatKind, parseTableFile } from "../server/engine/tabular.ts";
import { COLUMN_ROLES, PERIOD_GRAINS, TYPE_KINDS } from "../shared/declared/types.ts";
import type { Cell } from "../shared/ontology/build/values.ts";

const table = (columns: string[], rows: Cell[][]) => ({ columns, rows: rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? null]))) });
const codes = (errs: { code: string; field: string }[]) => errs.map((e) => `${e.field}:${e.code}`);

test("声明字段的枚举：角色多了 dimension；周期、类型的性质是封闭集合", () => {
  assert.deepEqual([...COLUMN_ROLES], ["identifier", "title", "event_time", "measure", "dimension"]);
  assert.deepEqual([...PERIOD_GRAINS], ["day", "week", "month"]);
  assert.deepEqual([...TYPE_KINDS], ["entity", "event"]);
});

test("列声明的核对：列不在表里、枚举外的取值、不合规的属性名、编号有重复 / 空、时间读不成日期、币种不合法或不是数、占位没出现过", () => {
  const t = table(["주문번호", "날짜", "매장", "금액"], [["A1", "2024-03-01", "강남점", 1000], ["A1", "2024-03-02", "-", 2000], [null, "어제", "홍대점", 1500]]);
  const errs = columnDeclErrors(t, [
    { column: "주문번호 " },
    { column: "주문번호", role: "identifier" },
    { column: "날짜", role: "event_time" },
    { column: "매장", role: "boss" as never, name: "Store Name" },
    { column: "매장", currency: "KRW" },
    { column: "금액", currency: "won" },
    { column: "금액", blankTokens: ["없음"] },
    { column: "금액", periodGrain: "year" as never },
  ]);
  assert.deepEqual(codes(errs), [
    "columns[0].column:ref_unresolved",
    "columns[1].role:mismatch",
    "columns[2].role:mismatch",
    "columns[3].name:enum",
    "columns[3].role:enum",
    "columns[4].currency:mismatch",
    "columns[5].currency:enum",
    "columns[6].blankTokens:mismatch",
    "columns[7].periodGrain:enum",
  ]);
  // 修正说明是英文、写明怎么改；不回显个人信息之外的原值也可以定位
  assert.match(errs[1].hint, /repeated value\(s\) and 1 empty cell/);
  assert.match(errs[2].hint, /Only 2 of 3 values/);
  // 都对的时候没有错误；跳过的列不核对
  assert.deepEqual(columnDeclErrors(t, [{ column: "날짜", skip: true, role: "identifier" }, { column: "금액", role: "measure", currency: "KRW" }, { column: "매장", blankTokens: ["-"], role: "dimension" }]), []);
});

test("boolMap 的核对：两边都要有、不重叠、写法出现过，列里不能有声明以外的值（占位可以另声明成空）", () => {
  const t = table(["Activo"], [["Sí"], ["No"], ["Sí"], ["N/D"]]);
  assert.deepEqual(codes(columnDeclErrors(t, [{ column: "Activo", boolMap: { true: ["Sí"], false: [] } }])), ["columns[0].boolMap:missing"]);
  assert.deepEqual(codes(columnDeclErrors(t, [{ column: "Activo", boolMap: { true: ["Sí"], false: ["sí"] } }])), ["columns[0].boolMap:mismatch"]);
  assert.match(columnDeclErrors(t, [{ column: "Activo", boolMap: { true: ["Sí"], false: ["No"] } }])[0].hint, /"N\/D"/);
  assert.deepEqual(columnDeclErrors(t, [{ column: "Activo", boolMap: { true: ["si"], false: ["no"] }, blankTokens: ["n/d"] }]), [], "比较时不分大小写、重音");
  const p = profileTable(t, { declared: declaredForProfile([{ column: "Activo", boolMap: { true: ["Sí"], false: ["No"] }, blankTokens: ["N/D"] }]) }).columns[0];
  assert.equal(p.kind, "boolean");
  assert.equal(p.nulls, 1);
});

test("编号按值的特征认：等长不重复的整数、前导 0、连续序号；金额（整十整百）、年份、短数字不算", () => {
  assert.equal(codeRoleOf([10001, 10002, 10003]), "identifier");
  assert.equal(codeRoleOf(["0012", "0013", "0012"]), "dimension", "有重复的前导 0 编码是类别");
  assert.equal(codeRoleOf([152000, 98000, 231000]), null, "位数不一样");
  assert.equal(codeRoleOf([1500, 2300, 4100, 1200]), null, "整十整百的是金额");
  assert.equal(codeRoleOf([2021, 2022, 2023]), null, "年份");
  assert.equal(codeRoleOf([3, 1, 2]), null, "三行的 1 / 2 / 3 看不出来");
  assert.equal(codeRoleOf([5, 1, 2, 3, 4, 6]), "identifier", "六行以上的连续序号");
  assert.equal(codeRoleOf([10.5, 11.5, 12.5]), null);
  // 机器写法的字段名（接口、系统导出）：campaign_id、orderId、/data/0/id；自然语言的列名不认
  for (const c of ["campaign_id", "orderId", "/data/0/id", "ID", "Campaign_ID"]) assert.ok(isMachineId(c), c);
  for (const c of ["paid", "주문번호", "Bestellnummer", "order id", "video"]) assert.ok(!isMachineId(c), c);
  const p = profileTable(table(["주문번호", "금액"], [[10001, 1000], [10002, 2500], [10003, 1200]]));
  assert.equal(p.columns[0].kind, "text");
  assert.equal(p.columns[0].role, "identifier");
  assert.equal(p.columns[0].roleBy, "values");
  assert.equal(p.columns[0].numeric, undefined, "编号不算值域和合计");
  assert.equal(p.columns[1].role, "measure");
  // 声明成 measure 的数照样加总（等长不重复的整数也可能是金额）
  const m = profileTable(table(["Importe"], [[1001], [1002], [1003]]), { declared: { Importe: { role: "measure" } } });
  assert.equal(m.columns[0].kind, "number");
  assert.equal(m.columns[0].numeric?.sum, 3006);
});

test("日期：分不清日月顺序的整列按工作空间地区读（美国「月/日」，其余「日/月」）；有能确定顺序的值按它", () => {
  assert.equal(monthFirstOfRegion("US"), true);
  assert.equal(monthFirstOfRegion("DE"), false);
  assert.equal(monthFirstOfRegion(undefined), undefined);
  const amb = table(["d"], [["03/04/2024"], ["05/06/2024"]]);
  assert.equal(profileTable(amb, { region: "DE" }).columns[0].dates?.from, "2024-04-03");
  assert.equal(profileTable(amb, { region: "US" }).columns[0].dates?.from, "2024-03-04");
  assert.equal(profileTable(amb).columns[0].dates?.from, "2024-03-04", "不知道地区时和原来一样按「月/日」");
  assert.match(profileTable(amb, { region: "DE" }).columns[0].notes.map((n) => n.message).join("|"), /日\/月\/年/);
  // 同一列里有 25/03/2024 这种只能是「日/月」的值：整列按「日/月」，地区不管
  assert.equal(profileTable(table(["d"], [["03/04/2024"], ["25/03/2024"]]), { region: "US" }).columns[0].dates?.from, "2024-03-25");
  // 月份名、佛历、年월일
  assert.equal(parseDateLike("Friday, March 15, 2024")?.ymd, "2024-03-15");
  assert.equal(parseDateLike("15 de març del 2024")?.ymd, "2024-03-15");
  assert.equal(parseDateLike("15 มีนาคม 2567")?.ymd, "2024-03-15");
  assert.equal(parseDateLike("2024년3월15일")?.ymd, "2024-03-15");
  assert.equal(parseDateLike("Tienda 2024 15"), null, "没有月份名");
  assert.equal(parseDateLike("Mayo 2024"), null, "只有月份和年");
});

test("xlsx：按格子的数字格式认日期（内置 14–22、自定义 yyyy\"년\" m\"월\"、带时刻的、1904 日期系统），不看列名", () => {
  assert.equal(dateFormatKind("yyyy/mm/dd"), "date");
  assert.equal(dateFormatKind('[$-ko-KR]yyyy"년" m"월" d"일"'), "date");
  assert.equal(dateFormatKind("yyyy-mm-dd hh:mm"), "datetime");
  assert.equal(dateFormatKind("mm:ss"), "time");
  assert.equal(dateFormatKind('#,##0 "days"'), null);
  assert.equal(dateFormatKind("[Red]0.00"), null);
  assert.equal(dateFormatKind("General"), null);
  const rows = [["Fecha", "Hora", "Monto"], [45366, 45366.5, 45366], [45367, 45367.25, 45367]];
  const xml = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === "number" ? `<c r="${"ABC"[ci]}${ri + 1}"${ci === 0 ? ' s="1"' : ci === 1 ? ' s="2"' : ""}><v>${v}</v></c>` : `<c r="${"ABC"[ci]}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join("")}</row>`).join("");
  const book = (date1904: boolean) =>
    zipSync({
      "xl/workbook.xml": strToU8(`<workbook xmlns:r="r">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
      "xl/styles.xml": strToU8(`<styleSheet><numFmts count="1"><numFmt numFmtId="170" formatCode="yyyy-mm-dd hh:mm"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${xml}</sheetData></worksheet>`),
    });
  const t = parseTableFile({ name: "f.xlsx", mimeType: "", bytes: book(false) });
  assert.equal(t.type, "table");
  if (t.type !== "table") return;
  assert.deepEqual(t.table.rows.map((r) => [r.Fecha, r.Hora, r.Monto]), [["2024-03-15", "2024-03-15 12:00", 45366], ["2024-03-16", "2024-03-16 06:00", 45367]]);
  const p = profileTable(t.table);
  assert.deepEqual(p.columns.map((c) => c.kind), ["date", "datetime", "number"]);
  const t4 = parseTableFile({ name: "f.xlsx", mimeType: "", bytes: book(true) });
  assert.equal(t4.type === "table" && t4.table.rows[0].Fecha, "2028-03-16", "1904 日期系统多 1462 天");
});

test("起止日期按结构认：两列逐行「前 ≤ 后」是一段时间（不当发生时间）；不成对的不算", () => {
  const t = table(["Inicio", "Fin", "Publicado"], [["2026-03-01", "2026-03-15", "2026-03-20"], ["2026-06-01", "2026-06-01", "2026-05-02"], ["2026-03-02", "2026-03-10", "2026-03-01"]]);
  assert.deepEqual([...rangeColumns(t, ["Inicio", "Fin", "Publicado"])].sort(), ["Fin", "Inicio"]);
  // 声明 kind:"entity" 就没有发生时间；声明 kind:"event" 时取不成对的第一个日期列
  const rows = table(["Tienda", "Campaña", "Inicio", "Fin", "Publicado"], [["S1", "A", "2026-03-01", "2026-03-15", "2026-03-20"], ["S1", "B", "2026-06-01", "2026-06-02", "2026-05-02"], ["S2", "A", "2026-03-02", "2026-03-10", "2026-03-01"]]);
  const g = growType({ table: rows, name: "promo", title: "Promo", sourceLabel: "p.csv", locale: "en", allowFewRows: true });
  assert.equal(g.type.timeProperty, "publicado", "组合主键时结构上取不成对的日期列");
  assert.equal(growType({ table: rows, name: "promo", title: "Promo", sourceLabel: "p.csv", locale: "en", kind: "entity" }).type.kind, "entity");
  const declared = growType({ table: rows, name: "promo", title: "Promo", sourceLabel: "p.csv", locale: "en", columns: [{ column: "Inicio", role: "event_time" }] });
  assert.equal(declared.type.timeProperty, "inicio", "声明优先于结构");
});

test("声明的合计行：数字等于其余行之和（或上一个合计之后那几行之和）才算；画像不把它算进统计", () => {
  const t = table(["Tienda", "Ventas"], [["A", 100], ["B", 50], ["Subtotal Norte", 150], ["C", 30], ["Suma", 180]]);
  assert.deepEqual(totalRowErrors(t, [3, 5]), []);
  assert.deepEqual(codes(totalRowErrors(t, [2])), ["totalRows:mismatch"]);
  assert.deepEqual(codes(totalRowErrors(t, [9])), ["totalRows:range"]);
  assert.deepEqual(codes(totalRowErrors(t, ["3"])), ["totalRows:missing"]);
  const p = profileTable(t, { totalRows: [3, 5] });
  assert.deepEqual(p.totalRows, [3, 5]);
  assert.equal(p.columns[1].numeric?.sum, 180);
});

test("导入的 columnRules：写法出现过、optionMap 的目标是映射到的选项属性；逐格整理时按声明当空、读是否、对选项", () => {
  const t = table(["Canal", "Activo", "Gasto"], [["페이스북", "Sí", "1.200"], ["구글", "No", "ninguno"], ["틱톡", "Sí", "300"]]);
  const options = [{ value: "meta" }, { value: "google_ads", label: "Google Ads" }, { value: "tiktok" }];
  const rules = { Canal: { optionMap: { 페이스북: "meta", 구글: "Google Ads", 틱톡: "tiktok" } }, Activo: { boolMap: { true: ["Sí"], false: ["No"] } }, Gasto: { blankTokens: ["ninguno"] } };
  assert.deepEqual(columnRuleErrors(t, rules, (c) => (c === "Canal" ? options : undefined)), []);
  assert.deepEqual(codes(columnRuleErrors(t, { Canal: { optionMap: { 페이스북: "meta" } } }, () => undefined)), ['columnRules["Canal"].optionMap:mismatch'], "不是选项属性");
  assert.deepEqual(codes(columnRuleErrors(t, { Nope: { blankTokens: ["x"] } })), ['columnRules["Nope"]:ref_unresolved']);
  assert.deepEqual(codes(columnRuleErrors(t, { Canal: { optionMap: { 인스타: "meta" } } }, () => options)), ['columnRules["Canal"].optionMap:mismatch'], "原值没出现过");
  const props = new Map<string, any>([
    ["channel", { name: "channel", type: "single_select", options }],
    ["active", { name: "active", type: "boolean" }],
    ["spend", { name: "spend", type: "currency" }],
  ]);
  const rows = t.rows.map((r) => convertRow(r, { Canal: "channel", Activo: "active", Gasto: "spend" }, props, "UTC", { Gasto: "," }, rules));
  assert.deepEqual(rows, [{ channel: "meta", active: true, spend: 1200 }, { channel: "google_ads", active: false }, { channel: "tiktok", active: true, spend: 300 }]);
  // propose_type_from_data 的声明 → 导入规则（发布后导入时带上）
  assert.deepEqual(rulesOfDecls([{ column: "Activo", boolMap: { true: ["Sí"], false: ["No"] }, role: "dimension" }, { column: "Gasto", skip: true, blankTokens: ["ninguno"] }]), { Activo: { boolMap: { true: ["Sí"], false: ["No"] } } });
});

test("列名的「含有」对拉丁字母按整词：Amount Spent 含 amountspent、Tienda 不含 end、Hotel 不含 tel；中日文按子串", () => {
  assert.ok(nameContains("Amount Spent", "amountspent"));
  assert.ok(nameContains("spend_date", "date"));
  assert.ok(nameContains("campaignName", "campaign"));
  assert.ok(!nameContains("Tienda", "end"));
  assert.ok(!nameContains("Hotel", "tel"));
  assert.ok(!nameContains("Calendario", "end"));
  assert.ok(nameContains("广告花费（元）", "花费"));
  assert.ok(nameContains("広告費用", "広告費"));
  // 映射建议里：「Fecha de fin」不再弱配「end」以外的东西；「End」仍配 end_date
  const t = table(["End", "Tienda"], [["2026-03-01", "Madrid"], ["2026-03-04", "Bilbao"]]);
  const s = suggestColumnMapping(t, { name: "x", primaryKey: ["code"], properties: [{ name: "code", title: "code", type: "text" }, { name: "end_date", title: "End date", type: "date" }] as never });
  assert.equal(s.mapping.End, "end_date");
  assert.equal(s.mapping.Tienda, undefined);
});

test("改名丢周期按声明核对：periods 里没有的属性不拦；有的要在新标题或说明里留着原来的叫法", () => {
  const proposed = { t: { name: "t", properties: [{ name: "a", title: "本周发言数", description: "「本周发言数」列：数字。" }, { name: "b", title: "Umsatz diese Woche" }] } };
  const periods = scratchPeriodsOf({ scratch: { periods: { t: { a: "week", b: "week" }, junk: "x" } } });
  assert.deepEqual(periods, { t: { a: "week", b: "week" } });
  const ch = (name: string, value: Record<string, string>) => [{ kind: "property", op: "update", type: "t", name, value: { name, ...value } }];
  assert.ok(periodRenameText(proposed, ch("a", { title: "发言数" }), periods));
  assert.equal(periodRenameText(proposed, ch("a", { title: "发言数", description: "每次上传是上传那一周的数（原列「本周发言数」）" }), periods), null);
  assert.equal(periodRenameText(proposed, ch("a", { title: "本周发言数（社群）" }), periods), null, "新标题里还有原标题");
  assert.ok(periodRenameText(proposed, ch("b", { title: "Umsatz" }), periods));
  assert.equal(periodRenameText(proposed, ch("b", { title: "Umsatz" }), {}), null, "没声明周期不按周期词猜");
});

test("growType：声明的标题、币种、属性名；没有拉丁字母的列名列出来让模型补名字；声明的规则带进 columnRules", () => {
  const t = table(["매장", "광고비", "활성"], [["강남점", 152000, "예"], ["홍대점", 98000, "아니오"], ["부산점", 231000, "예"]]);
  const g = growType({ table: t, name: "store", title: "매장", sourceLabel: "s.csv", locale: "en", columns: [{ column: "매장", role: "title", name: "store_name" }, { column: "광고비", currency: "KRW" }, { column: "활성", boolMap: { true: ["예"], false: ["아니오"] } }] });
  assert.equal(g.type.titleProperty, "store_name");
  const spend = g.type.properties.find((p) => p.title === "광고비")!;
  assert.equal(spend.type, "currency");
  assert.equal(spend.currency, "KRW");
  assert.match(spend.name, /^field_\d+$/);
  assert.deepEqual(g.unnamed, ["광고비", "활성"]);
  assert.equal(g.type.properties.find((p) => p.title === "활성")!.type, "boolean");
  assert.deepEqual(g.columnRules, { 활성: { boolMap: { true: ["예"], false: ["아니오"] } } });
});
