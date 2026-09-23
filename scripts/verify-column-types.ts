// scripts/verify-column-types.ts
// 验证 spec §4.3 的假设：TypeORM 在 mysql 上对大字段的默认列类型映射。
// 只建表、打印实际 DDL、写读一个 100KB 字符串，然后删表。不碰任何业务数据。
import "reflect-metadata";
import { DataSource, EntitySchema } from "typeorm";

const url = process.argv[2];
if (!url) throw new Error("用法: tsx scripts/verify-column-types.ts <DATABASE_URL>");

const isMysql = url.startsWith("mysql:");

// "longtext" 是 mysql 专有类型，postgres 连建表都过不了（TypeORM 在
// buildMetadatas 阶段就抛 DataTypeNotSupportedError，实测中发现）。
// 这里按 spec §4.3 已定的 bigText 分支表达式取值，而不是在两个方言下
// 都写死 "longtext"——mysql 侧的探测目标（"longtext" 是否完整往返）不受影响，
// postgres 侧本就该用 "text"（pg 的 text 无长度上限，不需要 longtext）。
const bigType = isMysql ? "longtext" : "text";

const probe = new EntitySchema<{ id: string; plain: string; big: string }>({
  name: "column_type_probe",
  columns: {
    id: { type: String, primary: true, length: 255 },
    // 故意用 TypeORM 的可移植写法，看它在 mysql 上落成什么
    plain: { type: "text", nullable: false },
    // spec §4.3 主张必须显式指定
    big: { type: bigType, nullable: false },
  },
});
const ds = new DataSource(
  isMysql
    ? { type: "mysql", url, entities: [probe], synchronize: true, logging: false }
    : { type: "postgres", url, entities: [probe], synchronize: true, logging: false },
);

await ds.initialize();
try {
  const ddl = isMysql
    ? (await ds.query("SHOW CREATE TABLE column_type_probe"))[0]["Create Table"]
    : (
        await ds.query(
          `SELECT column_name, data_type FROM information_schema.columns
           WHERE table_name='column_type_probe' ORDER BY ordinal_position`,
        )
      )
        .map((r: any) => `${r.column_name} ${r.data_type}`)
        .join("\n");
  console.log("=== 实际列类型 ===");
  console.log(ddl);

  // 100KB 往返：mysql 的 TEXT 上限 64KB，若 plain 落成 TEXT 会在这里暴露
  const payload = "x".repeat(100_000);
  const r = ds.getRepository(probe);
  await r.insert({ id: "probe1", plain: payload, big: payload });
  const back = await r.findOneByOrFail({ id: "probe1" });
  console.log("=== 100KB 往返 ===");
  console.log(`plain 写入 ${payload.length} 读回 ${back.plain.length}`, back.plain.length === payload.length ? "完整" : "**被截断**");
  console.log(`big   写入 ${payload.length} 读回 ${back.big.length}`, back.big.length === payload.length ? "完整" : "**被截断**");
} finally {
  await ds.query("DROP TABLE IF EXISTS column_type_probe");
  await ds.destroy();
}
