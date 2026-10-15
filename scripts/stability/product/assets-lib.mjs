// 资产库 + 附件审查的公用：测试文件生成、文件资产夹具（按服务端正常路径建，见 fixture.ts）
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { WS, PROOT, W } from "./plib.mjs";

export const FILE = `${PROOT}/runs-assets.jsonl`;
export const sha256 = (b) => createHash("sha256").update(b).digest("hex");

export const MIME = { csv: "text/csv", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", png: "image/png", jpg: "image/jpeg", pdf: "application/pdf", md: "text/markdown", txt: "text/plain", json: "application/json", dat: "application/octet-stream" };
export const mimeOf = (name) => MIME[name.split(".").pop().toLowerCase()] ?? "application/octet-stream";

/** CSV：12 行，金额合计已知 */
export function makeCsv(rows = 12) {
  const lines = ["日期,渠道,金额"];
  let sum = 0;
  for (let i = 1; i <= rows; i++) {
    const v = 1000 + i * 137;
    sum += v;
    lines.push(`2026-09-${String(i).padStart(2, "0")},${["微信", "小红书", "抖音"][i % 3]},${v}`);
  }
  return { buf: Buffer.from(lines.join("\n") + "\n"), rows, sum };
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** 最小 XLSX（inlineStr），7 行数据，「销量」列合计已知 */
export function makeXlsx() {
  const data = [["商品", "销量"], ["保温杯", 120], ["帆布包", 85], ["香薰", 64], ["围巾", 43], ["手套", 211], ["雨伞", 99], ["耳机", 158]];
  const sum = data.slice(1).reduce((a, r) => a + r[1], 0);
  const col = (i) => String.fromCharCode(65 + i);
  const rowsXml = data.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join("")}</row>`).join("");
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销量" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`),
  };
  return { buf: Buffer.from(zipSync(files)), rows: data.length - 1, sum };
}

export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// 1x1 灰色 JPEG（标准最小 JFIF）
export const JPG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APn+iiigD//Z",
  "base64",
);
export function makePdf(text = "Kumi stability test") {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 18 Tf 20 70 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** 各类型测试文件：{ fileName, buf } */
export function sampleFiles(tag) {
  return [
    { ext: "csv", fileName: `会员消费-${tag}.csv`, buf: makeCsv().buf },
    { ext: "xlsx", fileName: `销量表-${tag}.xlsx`, buf: makeXlsx().buf },
    { ext: "png", fileName: `截图-${tag}.png`, buf: PNG },
    { ext: "jpg", fileName: `海报-${tag}.jpg`, buf: JPG },
    { ext: "pdf", fileName: `复盘报告-${tag}.pdf`, buf: makePdf("report " + tag) },
    { ext: "md", fileName: `说明-${tag}.md`, buf: Buffer.from(`# 标题 ${tag}\n\n- 第一条\n- 第二条\n`) },
    { ext: "txt", fileName: `备注 ${tag}.txt`, buf: Buffer.from(`纯文本 ${tag}\n第二行\n`) },
    { ext: "json", fileName: `配置-${tag}.json`, buf: Buffer.from(JSON.stringify({ tag, items: [1, 2, 3], 名称: "测试" })) },
    { ext: "dat", fileName: `未知二进制-${tag}.dat`, buf: randomBytes(4096) },
  ];
}

// 文件资产夹具：按服务端正常路径建（scripts/stability/product/fixture.ts：storeAssetBytes → addResource，与 save_asset 相同）。
// 以前是「直接写正文 + POST /resources 登记」，产品稳定性审查 C1 修复后通用接口不再接受客户端给的 sha。
const fixtures = new Map();
function fixtureOf(dataDir) {
  if (fixtures.has(dataDir)) return fixtures.get(dataDir);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, DATA_DIR: dataDir, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off" };
  const child = spawn(process.execPath, ["--import", "tsx", join(W, "scripts/stability/product/fixture.ts")], { cwd: W, env, stdio: ["pipe", "pipe", "inherit"] });
  process.once("exit", () => child.exitCode === null && child.kill("SIGTERM"));
  const waiting = new Map();
  let seq = 0;
  let ready;
  const readyP = new Promise((r) => (ready = r));
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.ready) return ready();
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.ok ? w.resolve(m.result) : w.reject(new Error("夹具：" + m.error));
  });
  const fx = {
    async call(req) {
      await readyP;
      const id = ++seq;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, ...req }) + "\n");
      });
    },
    close() { child.stdin.end(); },
  };
  child.stdin.on("error", () => {});
  child.unref();
  child.stdout.unref?.();
  fixtures.set(dataDir, fx);
  return fx;
}
/** 内容的 sha256（与服务端一致；只用来断言，不再用来登记资产） */
export const shaOf = (buf) => sha256(buf);
/** 以 c 的身份建一个文件资产（c 要有 userId 与 workspace） */
export async function mkFileAsset(c, dataDir, { name, fileName, buf, description }) {
  return fixtureOf(dataDir).call({ op: "file", workspaceId: c.workspace || WS, userId: c.userId, name: name ?? fileName, fileName, mimeType: mimeOf(fileName), base64: Buffer.from(buf).toString("base64"), description });
}
/** 以 c 的身份给文件资产换新版本（与 save_asset 的 replace_asset_id 相同） */
export async function replaceFileAsset(c, dataDir, id, { name, fileName, buf }) {
  return fixtureOf(dataDir).call({ op: "file", workspaceId: c.workspace || WS, userId: c.userId, replaceId: id, name, fileName, mimeType: mimeOf(fileName), base64: Buffer.from(buf).toString("base64") });
}
export function closeFixtures() { for (const f of fixtures.values()) f.close(); fixtures.clear(); }
export async function mkPage(c, name, content, description) {
  return c.ok("/resources", "POST", { kind: "artifact", name, data: { format: "html", content, ...(description ? { description } : {}) } });
}
