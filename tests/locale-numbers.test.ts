// 各地数字写法、合计行、编码（审计 2026-10-17 第 2 项，P0）：小数点是「,」的地区（西、德、法、葡、印尼、越南…）
// 「1.234」被读成 1.234、「1.234,56」读不出；合计行「합계 / Gesamt / Total general」被当数据；CP949、Windows-1252 的 CSV 解成乱码。
// 规则保留，但与语言无关：按数据本身推断（整列样本、表里别的列），拿不准的不自动转换、标待确认。
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectTotalRows, evidenceOf, inferDecimal, isTotalLabel, parseDecimal, readingsOf, resolveTableDecimals, writtenReadings } from "../shared/locale-numbers.ts";
import { parseNumberLike } from "../shared/ontology/build/values.ts";
import { profileTable } from "../shared/ontology/build/profile.ts";
import { coerceCell, convertRow } from "../shared/ontology/import.ts";
import { columnStatsOf, numericCell, readTable } from "../server/engine/tabular.ts";
import { detectEncoding, readFullTable } from "../server/ontology/build/read-table.ts";
import { encodeLegacy } from "./helpers/legacy-encode.ts";

const csv = (text: string | Uint8Array, name = "t.csv") => readTable({ name, mimeType: "text/csv", bytes: typeof text === "string" ? Buffer.from(text) : text }) as any;

test("一个数的读法：只有一种读法的是证据，两种读法数值不同的是歧义（不看语言）", () => {
  assert.equal(evidenceOf("12,5"), "comma");
  assert.equal(evidenceOf("1.234,56"), "comma");
  assert.equal(evidenceOf("1.234.567"), "comma");
  assert.equal(evidenceOf("1 234,56"), "comma");
  assert.equal(evidenceOf("0,125"), "comma");
  assert.equal(evidenceOf("12.5"), "dot");
  assert.equal(evidenceOf("1,234.56"), "dot");
  assert.equal(evidenceOf("1,234,567"), "dot");
  assert.equal(evidenceOf("0.125"), "dot", "以 0 开头不可能是千分位");
  assert.equal(evidenceOf("1'234.50"), "dot", "瑞士写法");
  assert.equal(evidenceOf("1.234"), "ambiguous");
  assert.equal(evidenceOf("1,234"), "ambiguous");
  assert.equal(evidenceOf("1234"), "neutral");
  assert.equal(evidenceOf("1 234"), "neutral");
  assert.equal(evidenceOf("12,34,567"), null);
  assert.deepEqual(readingsOf("1.234").map((r) => r.value), [1.234, 1234]);
  assert.equal(parseDecimal("1.234", ",")!.value, 1234);
  assert.equal(parseDecimal("1.234", ".")!.value, 1.234);
  assert.equal(parseDecimal("1.234")!.ambiguous, true, "单独一个「1.234」拿不准");
  assert.equal(parseDecimal("1,234")!.value, 1234, "「1,234」按千分位（先验）");
  assert.equal(parseDecimal("1,234")!.ambiguous, undefined);
  assert.equal(parseDecimal("12.5", ","), null, "按「,」作小数的列里「12.5」不是数");
});

test("整列推断：出现「1.234,56 / 12,5」按「,」读；出现「12.25 / 0.5」按「.」读；只有「1.234」拿不准；「1,234」按千分位", () => {
  assert.equal(inferDecimal(["1.234", "12,5", "300"]).decimal, ",", "德语列：「1.234」是一千二百三十四");
  assert.equal(inferDecimal(["1.234", "12.25", "0.5"]).decimal, ".", "英文列：「1.234」就是 1.234");
  const amb = inferDecimal(["1.500", "2.250", "3.000"]);
  assert.equal(amb.decimal, null);
  assert.equal(amb.ambiguous, true);
  assert.equal(amb.example, "1.500");
  const prior = inferDecimal(["1,234", "2,500", "13"]);
  assert.deepEqual([prior.decimal, prior.ambiguous, prior.by], [".", false, "prior"]);
  assert.equal(inferDecimal(["R$ 1.234,56", "R$ 99,90"]).decimal, ",", "带币种的也按整列推断");
  assert.equal(inferDecimal(["12,5 %", "3,1 %"]).decimal, ",");
  assert.equal(inferDecimal(["Rp 150.000", "Rp 1.250.000"]).decimal, ",", "印尼盾：「1.250.000」只能是千分位");
  // 两种证据混着（九成以下）：拿不准
  const mixed = inferDecimal(["1,5", "2.5", "3,5", "4.5"]);
  assert.deepEqual([mixed.decimal, mixed.ambiguous], [null, true]);
  assert.equal(inferDecimal(["abc", "2026-10-01", "13812345678"]).decimal, null, "日期、电话、文字不算");
});

test("同一张表别的列：拿不准的列参考有证据的列；有证据的列写法不一致时不参考", () => {
  const r = resolveTableDecimals({ a: inferDecimal(["1.500", "2.250"]), b: inferDecimal(["12,5", "3,1"]), c: inferDecimal(["1,234", "2,000"]) });
  assert.deepEqual([r.a.decimal, r.a.by, r.c.decimal, r.c.by], [",", "table", ",", "table"]);
  const conflict = resolveTableDecimals({ a: inferDecimal(["1.500", "2.250"]), b: inferDecimal(["12,5"]), c: inferDecimal(["0.5"]) });
  assert.equal(conflict.a.ambiguous, true);
});

test("构建用的 parseNumberLike：各地写法、各地币种；给了整列的小数点就按它读", () => {
  assert.deepEqual(parseNumberLike("1.234,56 €"), { value: 1234.56, kind: "currency", currency: "EUR" });
  assert.deepEqual(parseNumberLike("R$ 1.234,56"), { value: 1234.56, kind: "currency", currency: "BRL" });
  assert.deepEqual(parseNumberLike("Rp 150.000", { decimal: "," }), { value: 150000, kind: "currency", currency: "IDR" });
  assert.deepEqual(parseNumberLike("150.000 ₫", { decimal: "," }), { value: 150000, kind: "currency", currency: "VND" });
  assert.deepEqual(parseNumberLike("12,5 %"), { value: 0.125, kind: "percent" });
  assert.deepEqual(parseNumberLike("1 234,56"), { value: 1234.56, kind: "thousands" });
  assert.deepEqual(parseNumberLike("1 234,56"), { value: 1234.56, kind: "thousands" }, "法语的窄不换行空格");
  assert.deepEqual(parseNumberLike("CHF 1'234.50"), { value: 1234.5, kind: "currency", currency: "CHF" });
  assert.deepEqual(parseNumberLike("-1.234,5"), { value: -1234.5, kind: "thousands" });
  assert.equal(parseNumberLike("1.234", { decimal: "," })!.value, 1234);
  assert.equal(parseNumberLike("1.234", { decimal: "." })!.value, 1.234);
  assert.equal(parseNumberLike("1.234")!.value, 1.234, "没给小数点：单独一个「1.234」照旧按「.」读（表格要按整列推断后传进来）");
  assert.equal(parseNumberLike("12.5", { decimal: "," }), null);
});

test("读表：德语 CSV（分号分隔）按「,」作小数读，合计行不进统计、写明；英文列「1.234」照旧是 1.234", () => {
  const de = csv("Kanal;Umsatz;CTR\nSuche;1.234,56;12,5\nSocial;2.000,00;3,1\nE-Mail;500;7\nGesamt;3.734,56;\n");
  assert.deepEqual(de.rows[0], { Kanal: "Suche", Umsatz: 1234.56, CTR: 12.5 });
  assert.deepEqual(de.rows[1], { Kanal: "Social", Umsatz: 2000, CTR: 3.1 });
  assert.equal(de.columnStats.Umsatz.sum, 3734.56, "合计行没算进去（不翻倍）");
  assert.equal(de.columnStats.Umsatz.count, 3);
  assert.deepEqual(de.totalRowsInFile, [4]);
  assert.match(de.statsNote, /第 4 个数据行是表里自带的合计行/);
  assert.equal(de.valueCounts?.Kanal?.Gesamt, undefined, "合计行不算一个分类");
  const en = csv("item,weight\nA,1.234\nB,0.5\nC,2.75\n");
  assert.deepEqual(en.rows.map((r: any) => r.weight), [1.234, 0.5, 2.75]);
  assert.equal(en.columnStats.weight.sum, 4.484);
  // 印尼盾：整列都是三位一组
  const id = csv("produk;harga\nA;Rp 150.000\nB;Rp 1.250.000\n");
  assert.equal(id.columnStats.harga.sum, 1400000);
});

test("读表：小数点拿不准的列不转换、不算统计，写明要问用户；表里别的列是欧式写法时照它读", () => {
  const amb = csv("Produkt,Preis\nA,1.500\nB,2.250\nC,3.000\n");
  assert.deepEqual(amb.rows.map((r: any) => r.Preis), ["1.500", "2.250", "3.000"], "原样留着，不猜");
  assert.equal(amb.columnStats?.Preis, undefined);
  assert.match(amb.numberFormatNote, /「Preis」（例如「1\.500」）的数字写法分不清/);
  assert.match(amb.numberFormatNote, /ask_user/);
  const hinted = csv("Preis;Rabatt\n1.500;12,5\n2.250;3,1\n");
  assert.deepEqual(hinted.rows.map((r: any) => r.Preis), [1500, 2250], "同一张表的「Rabatt」是欧式写法");
  assert.equal(hinted.numberFormatNote, undefined);
});

test("合计行按结构认：末行 = 其余行之和、维度列为空；关键词是各语言的「合计」；只有一列数、碰巧相等的不算", () => {
  const num = (_c: string, v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : null);
  const rows = (cols: string[], data: unknown[][]) => data.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? null])));
  // 关键词（任何语言）
  for (const w of ["합계", "Gesamt", "Total general", "Totale", "Tổng cộng", "Jumlah", "รวม", "Итого", "Total:"]) assert.ok(isTotalLabel(w), w);
  assert.ok(!isTotalLabel("Gesamtumsatz Nord"), "只是以合计词开头的不算整格合计");
  const ko = ["채널", "매출"];
  assert.deepEqual(detectTotalRows(ko, rows(ko, [["검색", 100], ["소셜", 200], ["이메일", 50], ["합계", 350]]), num), [3]);
  // 不写合计词：两列数都等于其余行之和
  const cols = ["Kanal", "Region", "Umsatz", "Kosten"];
  assert.deepEqual(detectTotalRows(cols, rows(cols, [["A", "Nord", 100, 10], ["B", "Süd", 200, 20], ["C", "Ost", 300, 30], ["Alle Kanäle", null, 600, 60]]), num), [3]);
  // 只有一列数：维度列为空才算
  const one = ["Kanal", "Region", "Umsatz"];
  assert.deepEqual(detectTotalRows(one, rows(one, [["A", "Nord", 100], ["B", "Süd", 200], ["C", "Ost", 300], ["Σ", null, 600]]), num), [3]);
  // 碰巧相等（3 = 1 + 2）、文字列有值：不算
  const plain = ["x", "v"];
  assert.deepEqual(detectTotalRows(plain, rows(plain, [["A", 1], ["B", 2], ["C", 3]]), num), []);
  assert.deepEqual(detectTotalRows(plain, rows(plain, [["A", 10], ["B", 20], ["C", 5], ["D", 35]]), num), []);
  // 合计在第一行（有的报表把合计放最上面）
  assert.deepEqual(detectTotalRows(cols, rows(cols, [["", "", 600, 60], ["A", "Nord", 100, 10], ["B", "Süd", 200, 20], ["C", "Ost", 300, 30]]), num), [0]);
});

test("画像：韩文 / 德文合计行不进统计；欧式写法的列记 numberFormat；拿不准的列标 ambiguous 并写明", () => {
  const p = profileTable({ columns: ["채널", "매출"], rows: [{ 채널: "검색", 매출: "1,000" }, { 채널: "소셜", 매출: "2,000" }, { 채널: "이메일", 매출: "500" }, { 채널: "합계", 매출: "3,500" }] });
  assert.deepEqual(p.totalRows, [4]);
  assert.equal(p.columns[1].numeric!.sum, 3500);
  assert.equal(p.totals!["매출"], 3500);
  const de = profileTable({ columns: ["Filiale", "Betrag"], rows: [{ Filiale: "Berlin", Betrag: "1.234,56" }, { Filiale: "München", Betrag: "2.000,00" }, { Filiale: "Hamburg", Betrag: "765,44" }, { Filiale: "Gesamt", Betrag: "4.000,00" }] });
  assert.deepEqual(de.totalRows, [4]);
  assert.equal(de.columns[1].numeric!.sum, 4000);
  assert.equal(de.columns[1].numberFormat!.decimal, ",");
  const amb = profileTable({ columns: ["store", "price"], rows: [{ store: "A", price: "1.500" }, { store: "B", price: "2.250" }] });
  assert.equal(amb.columns[1].numberFormat!.ambiguous, true);
  assert.ok(amb.columns[1].notes.some((n) => /数字写法分不清/.test(n.message)));
});

test("导入转换：按列的小数点读（「1.234」= 1234 落库，不再差 1000 倍）", () => {
  const P = { type: "currency" as const };
  assert.equal(coerceCell(P, "1.234", "UTC", ","), 1234);
  assert.equal(coerceCell(P, "1.234", "UTC", "."), 1.234);
  assert.equal(coerceCell(P, "1.234,56 €", "UTC", ","), 1234.56);
  assert.equal(coerceCell({ type: "percentage" }, "12,5 %", "UTC", ","), 0.125);
  const props = new Map([["amount", { name: "amount", title: "金额", type: "currency" } as never]]);
  assert.deepEqual(convertRow({ Betrag: "2.500" }, { Betrag: "amount" }, props, "UTC", { Betrag: "," }), { amount: 2500 });
});

test("单元格转精确十进制数：给了列的小数点按它读；各地币种", () => {
  const n = (v: string, d?: "." | ",") => {
    const x = numericCell(v, d);
    return x ? Number(x.digits) / 10 ** x.scale : null;
  };
  assert.equal(n("1.234,56", ","), 1234.56);
  assert.equal(n("1.234", ","), 1234);
  assert.equal(n("1.234", "."), 1.234);
  assert.equal(n("R$ 1.234,56"), 1234.56);
  assert.equal(n("€ -3,5", ","), -3.5);
  assert.equal(n("150.000 ₫", ","), 150000);
  assert.equal(n("12,5 %", ","), null, "百分比不算进合计");
  const t = { columns: ["a"], rows: [{ a: "1.234,5" }, { a: "0,5" }], decimals: { a: "," as const } };
  assert.equal(columnStatsOf(t)!.a.sum, 1235);
});

test("回答核对的数：各地写法的全部读法（「12,5 %」是 12.5，「1.234」是 1.234 或 1234）", () => {
  assert.deepEqual(writtenReadings("12,5").map((r) => r.value), [12.5]);
  assert.deepEqual(writtenReadings("1.234,56").map((r) => r.value), [1234.56]);
  assert.deepEqual(writtenReadings("1.234").map((r) => r.value), [1.234, 1234]);
  assert.deepEqual(writtenReadings("1,234").map((r) => r.value), [1234, 1.234]);
  assert.deepEqual(writtenReadings("-3,5").map((r) => r.value), [-3.5]);
});

test("编码：韩文 CP949、西欧 Windows-1252、日文 Shift_JIS、中文 GBK、没有 BOM 的 UTF-16 都认得出，不解成乱码", () => {
  const ko = encodeLegacy("채널,매출,비고\n검색 광고,1500,신규 고객\n소셜 미디어,2000,재구매 회원\n", "euc-kr");
  assert.equal(detectEncoding(ko), "euc-kr");
  assert.deepEqual(csv(ko).columns, ["채널", "매출", "비고"]);
  const es = encodeLegacy("Canal;Señal;Categoría;Müller\nCampaña de verano;1.234,56;Promoción;Größe\n", "windows-1252");
  assert.equal(detectEncoding(es), "windows-1252");
  const t = csv(es);
  assert.deepEqual(t.columns, ["Canal", "Señal", "Categoría", "Müller"]);
  assert.equal(t.rows[0]["Señal"], 1234.56);
  const ja = encodeLegacy("チャネル,売上,メモ\n検索広告,1500,新規のお客様\n", "shift_jis");
  assert.equal(detectEncoding(ja), "shift_jis");
  assert.deepEqual(csv(ja).columns, ["チャネル", "売上", "メモ"]);
  const zh = encodeLegacy("渠道,销售额,备注\n搜索广告,1500,新客户\n社交媒体,2000,老会员复购\n", "gbk");
  assert.equal(detectEncoding(zh), "gb18030");
  assert.deepEqual(csv(zh).columns, ["渠道", "销售额", "备注"]);
  const th = encodeLegacy("ชื่อสินค้า,ราคา,จำนวน\nเสื้อยืด,250,10\nกางเกงขายาว,590,3\n", "windows-874");
  assert.equal(detectEncoding(th), "windows-874");
  assert.deepEqual(csv(th).columns, ["ชื่อสินค้า", "ราคา", "จำนวน"]);
  const u16 = Buffer.from("a,b\n1,2\n", "utf16le");
  assert.equal(detectEncoding(new Uint8Array(u16)), "utf-16le");
  // 整张读（本体构建 / 周报）同样认得出，并记下编码
  const full = readFullTable({ name: "k.csv", mimeType: "text/csv", bytes: ko });
  assert.equal(full.encoding, "euc-kr");
  assert.equal(full.columns[0], "채널");
});

// ---------------------------------------------------------------- 回答核对：正确的欧式写法不再被强制重写 / 退回

test("回答核对：「12,5 %」「1.234,56 €」「45,2%」这类正确的写法对得上卡片和工具结果，不重写；写错的照样拦", async () => {
  const { textCardMismatch, kpiTextMismatches, totalMismatch } = await import("../shared/cards/card-text.ts");
  const { ungroundedNumbers } = await import("../shared/cards/text-grounding.ts");
  const card = { title: "x", rows: [{ label: "Campaña A", numbers: [12.5, 1234.56], missing: false }, { label: "Campaña B", numbers: [3.1, 980], missing: false }], columnSums: [15.6, 2214.56], numbers: [12.5, 1234.56, 3.1, 980] };
  assert.equal(textCardMismatch("Campaña A tuvo un CTR de 12,5 % y un gasto de 1.234,56 €.", [card]), null);
  assert.equal(textCardMismatch("Campaign A: CTR 12.5%, spend $1,234.56.", [card]), null, "英文写法照旧");
  assert.ok(textCardMismatch("Campaña A tuvo un CTR de 15,5 %.", [card]), "写错的数照样拦");
  assert.equal(totalMismatch("En total se gastaron 2.214,56 € en las campañas.", [card], []), null);
  const kpi = { title: "k", rows: [], columnSums: [], numbers: [], kpis: [{ label: "Tasa de rebote", value: 0.452, unit: "percent" }] };
  assert.deepEqual(kpiTextMismatches("Tasa de rebote: 45,2%", [kpi]), []);
  assert.equal(kpiTextMismatches("Tasa de rebote: 52,4%", [kpi]).length, 1, "写错的照样拦");
  // 正文的数在工具结果里找不到出处：欧式写法按全部读法找
  assert.deepEqual(ungroundedNumbers("Las ventas fueron de 1.234,56 € y el CTR de 12,5 %.", [1234.56, 0.125]), []);
  assert.deepEqual(ungroundedNumbers("Umsatz: 3.540.440 €.", [3540440]), []);
  assert.deepEqual(ungroundedNumbers("The ratio is 1.234 this week.", [1.234]), [], "英文里的「1.234」就是 1.234");
  assert.deepEqual(ungroundedNumbers("Der Umsatz lag bei 1.234 €.", [1234]), [], "德语里的「1.234」是一千二百三十四");
  assert.equal(ungroundedNumbers("Las ventas fueron de 9.999,99 €.", [1234.56]).length, 1, "没有出处的照样报");
});

test("选项里的数要有出处：「1.187.000 €」「32,5 %」按欧式写法读，不再被反复退回", async () => {
  const { unbackedNumbers, shownNumbers } = await import("../shared/ontology/build/number-provenance.ts");
  assert.deepEqual(unbackedNumbers(["Ingresos totales: 1.187.000 € (32,5 % del objetivo)"], [1187000, 0.325]), []);
  assert.deepEqual(shownNumbers("32,5 %").map((n) => n.value), [32.5]);
  assert.deepEqual(unbackedNumbers(["Ingresos: 2.000.000 €"], [1187000]), ["2.000.000"], "没有出处的照样退回");
});

test("读表合计核对：「total de 25.467,00 €」对得上全表合计，不误重写；度量名后面的欧式写法照样核对", async () => {
  const { totalClaimMismatch } = await import("../shared/table-claims.ts");
  const facts = [{ source: "v.csv", column: "importe", totalRows: 13, stat: { count: 13, sum: 25467, avg: 1959, min: 100, max: 5000 }, categories: [] }];
  assert.equal(totalClaimMismatch("El importe total es 25.467,00 €.", facts), null);
  assert.ok(totalClaimMismatch("El importe total es 24.646,00 €.", facts), "心算错的合计照样拦");
  const { textMetricConsistency } = await import("../shared/ontology/metric-consistency.ts");
  const vocab = [{ name: "value", title: "valor de conversión", perspective: "ours" as const }];
  assert.deepEqual(textMetricConsistency("valor de conversión 660.500,25 €", vocab, [{ name: "value", numbers: [660500.25] }]), { labeled: 1, consistent: 1 });
});
