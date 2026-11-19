// 把 Kumi 的 sqlite 库整库拷进一个空的 PostgreSQL 库（本地从 sqlite 切到 pg 时用，见 docs/DATABASE.md「从 sqlite 迁到本地 pg」）。
//   node --import tsx scripts/sqlite-to-pg.mjs --from data/kumi.sqlite --to postgres://user:pass@host:5432/db [--batch 1000]
// 步骤：目标库有数据就拒绝 → 用 Kumi 自己的迁移建表（server/db/data-source.ts 的 initDb）→ 两边都有的表逐表拷贝
// （每表一个事务，按 pg 列类型转换，加载期间关掉外键触发器）→ 自增序列对齐到 max+1 → 逐表核对行数，有不一致就以非零退出。
// 源库只读打开；正在被服务使用的库请先 `sqlite3 data/kumi.sqlite ".backup /tmp/kumi-copy.sqlite"` 再拷备份。
import Database from "better-sqlite3";
import pg from "pg";
import { existsSync } from "node:fs";

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const from = arg("--from"), to = arg("--to"), batch = Number(arg("--batch") || 1000);
if (!from || !to || !/^postgres(ql)?:\/\//.test(to) || !(batch > 0)) {
  console.error("用法：node --import tsx scripts/sqlite-to-pg.mjs --from <sqlite 文件> --to <postgres://…> [--batch 1000]");
  process.exit(2);
}
if (!existsSync(from)) { console.error(`找不到 sqlite 文件：${from}`); process.exit(2); }

const BOOKKEEPING = new Set(["migrations", "typeorm_metadata", "sqlite_sequence"]);
const q = (id) => `"${String(id).replace(/"/g, '""')}"`;
const t0 = Date.now();

const src = new Database(from, { readonly: true, fileMustExist: true });
src.defaultSafeIntegers(true); // 整数按 BigInt 读，大于 2^53 的值不丢精度
const pgc = new pg.Client({ connectionString: to });
await pgc.connect();

const pgTables = async () => (await pgc.query(
  "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'",
)).rows.map((r) => r.table_name).filter((t) => !BOOKKEEPING.has(t));
const nonEmpty = async (tables) => {
  const out = [];
  for (const t of tables) if ((await pgc.query(`SELECT EXISTS (SELECT 1 FROM ${q(t)}) AS e`)).rows[0].e) out.push(t);
  return out;
};

// 1. 目标库必须是空的（只允许有迁移记录）
const dirty = await nonEmpty(await pgTables());
if (dirty.length) {
  console.error(`目标库不是空的，拒绝写入。这些表已有数据：${dirty.join(", ")}\n请换一个新建的空库。`);
  process.exit(1);
}

// 2. 用 Kumi 自己的迁移建表
process.env.DATABASE_URL = to;
process.env.MIGRATE_ON_START = "true";
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
await closeDb();
console.log(`迁移完成（${((Date.now() - t0) / 1000).toFixed(1)}s）`);

// 迁移本身可能写入的种子行：源库有同名表时以源库为准，拷贝前清掉
const seeded = new Set(await nonEmpty(await pgTables()));

// 3. 逐表拷贝
const srcTables = src.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
  .map((r) => r.name).filter((t) => !BOOKKEEPING.has(t));
const targetTables = new Set(await pgTables());
const colTypes = new Map(); // table -> Map(col -> data_type)
for (const r of (await pgc.query(
  "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = current_schema()",
)).rows) {
  if (!colTypes.has(r.table_name)) colTypes.set(r.table_name, new Map());
  colTypes.get(r.table_name).set(r.column_name, r.data_type);
}

const problems = [];
const INT_TYPES = new Set(["smallint", "integer", "bigint"]);
const FLOAT_TYPES = new Set(["double precision", "real"]);
function convert(v, type, where) {
  if (v === null || v === undefined) return null;
  if (type === "boolean") {
    if (typeof v === "bigint" || typeof v === "number") return Number(v) !== 0;
    if (typeof v === "string") return v === "1" || v.toLowerCase() === "true";
    return Boolean(v);
  }
  if (INT_TYPES.has(type)) {
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "number") {
      if (!Number.isInteger(v)) throw new Error(`${where}：整数列里有小数 ${v}`);
      return String(v);
    }
    if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return v.trim();
    throw new Error(`${where}：整数列里有非整数值 ${JSON.stringify(v).slice(0, 80)}`);
  }
  if (FLOAT_TYPES.has(type) || type === "numeric") {
    if (typeof v === "bigint") return type === "numeric" ? v.toString() : Number(v);
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
    throw new Error(`${where}：数值列里有非数值 ${JSON.stringify(v).slice(0, 80)}`);
  }
  if (type === "bytea") return Buffer.isBuffer(v) ? v : Buffer.from(String(v), "utf8");
  if (type.startsWith("timestamp") || type === "date") {
    return typeof v === "bigint" || typeof v === "number" ? new Date(Number(v)) : v;
  }
  // text / character varying / json / jsonb 等：原样文本
  const s = Buffer.isBuffer(v) ? v.toString("utf8") : typeof v === "bigint" ? v.toString() : typeof v === "number" ? String(v) : v;
  if (typeof s === "string" && s.includes("\u0000")) throw new Error(`${where}：文本里有 NUL 字符，pg 的 text 不能存`);
  return s;
}

const copied = [];
for (const table of srcTables) {
  if (!targetTables.has(table)) { problems.push(`表 ${table} 在 pg 里不存在（源库 ${src.prepare(`SELECT COUNT(*) AS n FROM ${q(table)}`).get().n} 行）`); continue; }
  const types = colTypes.get(table);
  const srcCols = src.prepare(`PRAGMA table_info(${q(table)})`).all().map((c) => c.name);
  const missing = srcCols.filter((c) => !types.has(c));
  if (missing.length) { problems.push(`表 ${table} 的列在 pg 里不存在：${missing.join(", ")}（不拷这张表，先对齐迁移）`); continue; }
  const cols = srcCols;
  const perStmt = Math.max(1, Math.min(batch, Math.floor(60000 / cols.length)));
  const head = `INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) VALUES `;
  const ts = Date.now();
  let n = 0;
  await pgc.query("BEGIN");
  try {
    // 加载期间不触发外键（表之间的先后顺序无关紧要）；只在本事务内生效
    await pgc.query("SET LOCAL session_replication_role = replica");
    if (seeded.has(table)) await pgc.query(`DELETE FROM ${q(table)}`);
    let rows = [];
    const flush = async () => {
      if (!rows.length) return;
      const params = [];
      const tuples = rows.map((row) => `(${row.map((v) => { params.push(v); return `$${params.length}`; }).join(", ")})`);
      await pgc.query(head + tuples.join(", "), params);
      n += rows.length;
      rows = [];
    };
    const stmt = src.prepare(`SELECT ${cols.map(q).join(", ")} FROM ${q(table)}`).raw(true);
    for (const raw of stmt.iterate()) {
      rows.push(raw.map((v, i) => convert(v, types.get(cols[i]), `${table}.${cols[i]}`)));
      if (rows.length >= perStmt) await flush();
    }
    await flush();
    await pgc.query("COMMIT");
  } catch (e) {
    await pgc.query("ROLLBACK").catch(() => {});
    problems.push(`表 ${table} 拷贝失败：${e.message}`);
    continue;
  }
  copied.push(table);
  if (n >= 10000) console.log(`  ${table}: ${n} 行，${((Date.now() - ts) / 1000).toFixed(1)}s`);
}

// 4. 自增序列对齐到 max + 1
const seqCols = (await pgc.query(
  `SELECT table_name, column_name FROM information_schema.columns
   WHERE table_schema = current_schema() AND (column_default LIKE 'nextval(%' OR is_identity = 'YES')`,
)).rows;
for (const { table_name: t, column_name: c } of seqCols) {
  await pgc.query(
    `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT MAX(${q(c)}) FROM ${q(t)}), 0) + 1, false)`,
    [q(t), c],
  );
}

// 5. 逐表核对行数
const report = [];
let total = 0;
for (const table of srcTables) {
  const s = Number(src.prepare(`SELECT COUNT(*) AS n FROM ${q(table)}`).get().n);
  const p = targetTables.has(table) ? Number((await pgc.query(`SELECT COUNT(*) AS n FROM ${q(table)}`)).rows[0].n) : null;
  total += s;
  report.push({ table, sqlite: s, pg: p, ok: s === p });
}
const onlyPg = [...targetTables].filter((t) => !srcTables.includes(t));
console.table(report.map(({ table, sqlite, pg: p, ok }) => ({ table, sqlite, pg: p ?? "—", ok: ok ? "" : "✗" })));
const bad = report.filter((r) => !r.ok);
console.log(`表 ${report.length} 张，源库共 ${total} 行；不一致 ${bad.length} 张；序列对齐 ${seqCols.length} 个；用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (onlyPg.length) console.log(`只在 pg 里有的表（源库没有，保持迁移后的状态）：${onlyPg.join(", ")}`);
for (const p of problems) console.error(`问题：${p}`);
src.close();
await pgc.end();
process.exit(bad.length || problems.length ? 1 : 0);
