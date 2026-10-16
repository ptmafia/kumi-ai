// 安全审计 2026-10-16 F-1 / F-2 / F-3：XLSX 压缩炸弹、<row> 等正则的平方级回溯、各处不限量的 unzipSync。
//   - 复现方法同审计（/tmp/kumi-audit-me/zipbomb.ts、/tmp/kumi-audit-net/xlsx.mts）：几百 KB 的包解压出上百 MB；只有开头没有结尾的标签；
//   - 修好以后：先读中央目录核对条目数与解压后大小，超了报「文件太大或格式异常」；目录里的大小造假时按实际解压字节计数、超了就停；
//     XML 用线性扫描；解析有整体时限；服务端所有解压都走 server/engine/safe-zip.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { parseXlsx, readTable, parseTableFile, TABLE_MAX_FILE_BYTES } from "../server/engine/tabular.ts";
import { safeUnzip, safeUnzipFiles, ZipLimitError } from "../server/engine/safe-zip.ts";

const WB = `<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>`;
const RELS = `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
const xlsx = (sheet: Uint8Array | string, extra: Record<string, Uint8Array> = {}) =>
  zipSync({ "xl/workbook.xml": strToU8(WB), "xl/_rels/workbook.xml.rels": strToU8(RELS), "xl/worksheets/sheet1.xml": typeof sheet === "string" ? strToU8(sheet) : sheet, ...extra }, { level: 9 });

const MB = 1024 * 1024;
const rssMB = () => process.memoryUsage().rss / MB;

test("XLSX 压缩炸弹：几百 KB 的包声明解压后上百 MB，读目录时就拒绝，不解压", () => {
  const big = new Uint8Array(160 * MB).fill(32);
  const zip = xlsx(big);
  assert.ok(zip.length < TABLE_MAX_FILE_BYTES && zip.length < 1 * MB, `压缩后只有 ${zip.length} 字节`);
  const before = rssMB();
  const t = Date.now();
  assert.throws(() => parseXlsx(zip), /文件太大或格式异常/);
  assert.ok(Date.now() - t < 2000, `用了 ${Date.now() - t} ms`);
  assert.ok(rssMB() - before < 80, `RSS 增加了 ${Math.round(rssMB() - before)} MB`);
  // 经 readTable（read_attachment / read_reference / 本体导入的入口）同样拒绝
  assert.throws(() => readTable({ name: "炸弹.xlsx", mimeType: "application/octet-stream", bytes: zip }), /文件太大或格式异常/);
});

test("本体建模读整张表：超限给业务语言的「太大或格式异常」（file_too_large）；不是 ZIP 的照旧「读不出来」", async () => {
  const { readFullTable } = await import("../server/ontology/build/read-table.ts");
  const zip = xlsx(new Uint8Array(160 * MB).fill(32));
  assert.throws(() => readFullTable({ name: "炸弹.xlsx", mimeType: "", bytes: zip } as never), (e: any) => e.status === 400 && e.code === "file_too_large" && /太大或格式异常/.test(e.message));
  assert.throws(() => readFullTable({ name: "坏.xlsx", mimeType: "", bytes: new Uint8Array([1, 2, 3]) } as never), (e: any) => e.code === "unreadable");
});

/** 把 ZIP 里某个条目在本地头与中央目录里写的「解压后大小」改小（伪造目录） */
function lieAboutSize(zip: Uint8Array, name: string, fake: number): Uint8Array {
  const out = zip.slice();
  const dv = new DataView(out.buffer);
  const nameBytes = strToU8(name);
  const at = (i: number, len: number) => Buffer.from(out.subarray(i, i + len)).equals(Buffer.from(nameBytes));
  for (let i = 0; i < out.length - 46; i++) {
    const sig = dv.getUint32(i, true);
    if (sig === 0x04034b50 && dv.getUint16(i + 26, true) === nameBytes.length && at(i + 30, nameBytes.length)) dv.setUint32(i + 22, fake, true);
    if (sig === 0x02014b50 && dv.getUint16(i + 28, true) === nameBytes.length && at(i + 46, nameBytes.length)) dv.setUint32(i + 24, fake, true);
  }
  return out;
}

test("目录里的大小造假：按实际解压出来的字节计数，超了立即停（不占内存、不空转）", () => {
  const zip = lieAboutSize(xlsx(new Uint8Array(300 * MB).fill(32)), "xl/worksheets/sheet1.xml", 1000);
  assert.equal(unzipSync(zip, { filter: (f) => f.name.endsWith("sheet1.xml") })["xl/worksheets/sheet1.xml"].length, 1000, "目录确实被改成了 1000 字节");
  const before = rssMB();
  const t = Date.now();
  assert.throws(() => parseXlsx(zip), (e: Error) => e instanceof ZipLimitError && /文件太大或格式异常/.test(e.message));
  assert.ok(Date.now() - t < 500, `用了 ${Date.now() - t} ms`);
  assert.ok(rssMB() - before < 50, `RSS 增加了 ${Math.round(rssMB() - before)} MB`);
});

test("条目数超限、单个条目超限、合计超限都拒绝；正常的包与 fflate 解出来逐字一致", () => {
  const many: Record<string, Uint8Array> = {};
  for (let i = 0; i < 30; i++) many[`f${i}.txt`] = strToU8(`x${i}`);
  assert.throws(() => safeUnzip(zipSync(many), { maxEntries: 20 }), (e: ZipLimitError) => e.reason === "entries");
  const two = zipSync({ "a.txt": new Uint8Array(3000).fill(65), "b.txt": new Uint8Array(3000).fill(66) });
  assert.throws(() => safeUnzip(two, { maxEntryBytes: 2000 }), (e: ZipLimitError) => e.reason === "entry");
  assert.throws(() => safeUnzip(two, { maxTotalBytes: 5000 }), (e: ZipLimitError) => e.reason === "total");
  // 过滤掉的条目不计大小（只计条目数）
  assert.deepEqual(Object.keys(safeUnzip(two, { maxTotalBytes: 5000, filter: (f) => f.name === "a.txt" })), ["a.txt"]);
  // 不是 ZIP
  assert.throws(() => safeUnzip(strToU8("not a zip at all")), (e: ZipLimitError) => e.reason === "format");

  const normal = zipSync({
    "dir/": new Uint8Array(0),
    "dir/empty.txt": new Uint8Array(0),
    "dir/hello.txt": strToU8("hello ".repeat(20000)),
    "bin.dat": new Uint8Array(70000).map((_, i) => (i * 7919) & 255),
    "stored.txt": [strToU8("不压缩的条目"), { level: 0 }],
  } as never);
  const want = unzipSync(normal);
  const got = safeUnzip(normal);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort());
  for (const k of Object.keys(want)) assert.ok(Buffer.from(got[k]).equals(Buffer.from(want[k])), k);
  assert.deepEqual(Object.keys(safeUnzipFiles(normal)).sort(), ["/bin.dat", "/dir/empty.txt", "/dir/hello.txt", "/stored.txt"]);
});

test("<row> / <c> / <si> / <t> / <Relationship> 只有开头没有结尾：耗时线性（审计实测 40k 个 <row> 要 1.7 秒）", () => {
  for (const sheet of ["<row>".repeat(80_000), `<sheetData><row r="1">${'<c r="A1">'.repeat(80_000)}</row></sheetData>`, `<row><c t="inlineStr"><is>${"<t>".repeat(80_000)}</is></c></row>`, `<row><c><v>${"<v>".repeat(80_000)}</c></row>`]) {
    const zip = xlsx(sheet);
    const t = Date.now();
    try {
      parseXlsx(zip);
    } catch {
      /* 结构不对报错也可以，只看耗时 */
    }
    assert.ok(Date.now() - t < 500, `${sheet.slice(0, 30)}… 用了 ${Date.now() - t} ms`);
  }
  const sst = xlsx("<sheetData/>", { "xl/sharedStrings.xml": strToU8(`<sst>${"<si><t>".repeat(80_000)}</sst>`) });
  let t = Date.now();
  parseXlsx(sst);
  assert.ok(Date.now() - t < 500, `sharedStrings 用了 ${Date.now() - t} ms`);
  const rels = zipSync({ "xl/workbook.xml": strToU8(WB), "xl/_rels/workbook.xml.rels": strToU8("<Relationship Id=".repeat(80_000)) });
  t = Date.now();
  assert.deepEqual(parseXlsx(rels).rows, []);
  assert.ok(Date.now() - t < 500, `rels 用了 ${Date.now() - t} ms`);
});

test("正常 XLSX 的解析结果不变：共享字符串、富文本、行内字符串、布尔、实体、自闭合格子、跳列、多工作表", () => {
  const wb = `<workbook><sheets><sheet name="销售 &amp; 库存" r:id="rId1"/><sheet name="第二页" r:id="rId2"/></sheets></workbook>`;
  const rels = `<Relationships><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>`;
  const sst = `<sst count="3"><si><t>商品</t></si><si><r><t xml:space="preserve">数量 </t></r><r><rPr/><t>（件）</t></r></si><si><t>A&amp;B &lt;新&gt;</t></si></sst>`;
  const s1 =
    `<worksheet><sheetData>` +
    `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>在售</t></is></c><c r="D1" t="str"><v>备注</v></c></row>` +
    `<row r="2" spans="1:4"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" t="str"><v>x &#x4E2D; &#20013;</v></c></row>` +
    `<row r="3"><c r="A3" s="1"/><c r="C3" t="b"><v>0</v></c><c r="D3"><v>1.50</v></c></row>` +
    `<row r="4"><c r="A4" t="inlineStr"><is><t>  </t></is></c></row>` +
    `<row r="5"><c r="B5"><v>3e2</v></c></row>` +
    `</sheetData></worksheet>`;
  const s2 = `<worksheet><sheetData><row><c><v>1</v></c><c t="e"><v>#N/A</v></c></row><row><c><v>2</v></c></row></sheetData></worksheet>`;
  const zip = zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8(wb),
    "xl/_rels/workbook.xml.rels": strToU8(rels),
    "xl/sharedStrings.xml": strToU8(sst),
    "xl/worksheets/sheet1.xml": strToU8(s1),
    "xl/worksheets/sheet2.xml": strToU8(s2),
  });
  assert.deepEqual(parseXlsx(zip), {
    columns: ["商品", "数量 （件）", "在售", "备注"],
    rows: [
      { 商品: "A&B <新>", "数量 （件）": 12, 在售: true, 备注: "x 中 中" },
      { 商品: null, "数量 （件）": null, 在售: false, 备注: 1.5 },
      { 商品: null, "数量 （件）": 300, 在售: null, 备注: null },
    ],
    sheet: "销售 & 库存",
    sheets: ["销售 & 库存", "第二页"],
  });
  assert.deepEqual(parseXlsx(zip, "第二页"), { columns: ["1", "#N/A"], rows: [{ "1": 2, "#N/A": null }], sheet: "第二页", sheets: ["销售 & 库存", "第二页"] });
  assert.throws(() => parseXlsx(zip, "没有"), /没有名为「没有」的工作表/);
});

test("解析有整体时限：超时报错而不是一直占着进程", () => {
  const rows = Array.from({ length: 200_000 }, (_, i) => `${i},名字${i},${i * 3}`).join("\n");
  const file = { name: "大.csv", mimeType: "text/csv", bytes: strToU8(`编号,名字,数量\n${rows}`) };
  assert.throws(() => parseTableFile(file, { timeoutMs: 1 }), /解析超时/);
  // 默认时限下正常读完
  const r = parseTableFile(file);
  assert.equal(r.type === "table" && r.table.rows.length, 200_000);
});

test("服务端所有解压都走 safe-zip（技能包另有流式限量）：不再直接调用 fflate 的 unzipSync / unzip", () => {
  const walk = (d: string, out: string[] = []): string[] => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.tsx?$/.test(n)) out.push(p);
    }
    return out;
  };
  const root = new URL("..", import.meta.url).pathname;
  const offenders = [...walk(join(root, "server")), ...walk(join(root, "shared"))]
    .filter((f) => !f.endsWith("server/engine/safe-zip.ts"))
    .filter((f) => /\bunzipSync\s*\(|\bunzip\s*\(|\bgunzipSync\s*\(|\bdecompressSync\s*\(/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders.map((f) => f.slice(root.length)), []);
});

test("fflate ZIP64 死循环（GHSA-px8p-9vwx-vf98）：目录里压缩后大小写成 0xFFFFFFFF 又没有 ZIP64 扩展字段：报格式异常、不卡死", () => {
  // 在子进程里跑：回退到有漏洞的版本时同步死循环会卡住整个测试进程，子进程可以按时限杀掉
  const root = new URL("..", import.meta.url).pathname;
  const script = `
    import { zipSync, strToU8 } from "fflate";
    import { safeUnzip } from "./server/engine/safe-zip.ts";
    const plain = zipSync({ "a.txt": strToU8("hello") });
    const e = plain.length - 22;
    const pv = new DataView(plain.buffer);
    const cdSize = pv.getUint32(e + 12, true), cdOff = pv.getUint32(e + 16, true);
    // 在 EOCD 前面插入 ZIP64 EOCD 记录与定位器，让解析器按 ZIP64 读中央目录
    const z64 = new Uint8Array(56 + 20);
    const zv = new DataView(z64.buffer);
    zv.setUint32(0, 0x06064b50, true); zv.setBigUint64(4, 44n, true); zv.setUint16(12, 45, true); zv.setUint16(14, 45, true);
    zv.setBigUint64(24, 1n, true); zv.setBigUint64(32, 1n, true); zv.setBigUint64(40, BigInt(cdSize), true); zv.setBigUint64(48, BigInt(cdOff), true);
    zv.setUint32(56, 0x07064b50, true); zv.setBigUint64(64, BigInt(e), true); zv.setUint32(72, 1, true);
    const zip = new Uint8Array(plain.length + z64.length);
    zip.set(plain.subarray(0, e)); zip.set(z64, e); zip.set(plain.subarray(e), e + z64.length);
    const dv = new DataView(zip.buffer);
    // 中央目录里压缩后大小写成 ZIP64 哨兵值，但没有 ZIP64 扩展字段
    dv.setUint32(cdOff + 20, 0xffffffff, true);
    try { safeUnzip(zip); console.log("parsed"); } catch (err) { console.log(err.name + ":" + err.reason); }
  `;
  const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: root, timeout: 10_000, encoding: "utf8" });
  assert.equal(r.signal, null, "子进程超时被杀：解压卡死了");
  // 0.8.3 发现缺 ZIP64 扩展字段就报 invalid zip data（0.8.2 在扩展字段里越界乱找：可能死循环，这个样本是读出错位的数据）
  assert.equal(r.stdout.trim(), "ZipLimitError:format", r.stderr);
});
