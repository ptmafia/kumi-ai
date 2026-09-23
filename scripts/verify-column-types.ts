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

  // 100KB 往返：mysql 的 TEXT 上限 64KB，若 plain 落成 TEXT 会在这里暴露。
  // plain 与 big 分成两条独立 insert（各自一行，另一列填占位短字符串），
  // 不是同一条语句写两列——mysql 严格模式下 plain 超限会让整条语句直接
  // 报错中断，若两列同写一条语句，big 那一半永远不会被观察到。拆开后
  // plain 预期在 mysql 上报错、在 postgres 上成功，这本身就是要验证的
  // 事实之一，因此包 try/catch 但如实打印错误，不吞掉也不美化成功。
  const payload = "x".repeat(100_000);
  const placeholder = "short";
  const r = ds.getRepository(probe);
  console.log("=== 100KB 往返 ===");

  try {
    await r.insert({ id: "probe-plain", plain: payload, big: placeholder });
    const back = await r.findOneByOrFail({ id: "probe-plain" });
    console.log(`plain 写入 ${payload.length} 读回 ${back.plain.length}`, back.plain.length === payload.length ? "完整" : "**被截断**");
  } catch (err) {
    console.log(`plain 写入 ${payload.length} **失败**（mysql TEXT 上限 64KB 触发，非吞错）：${(err as Error).message}`);
  }

  await r.insert({ id: "probe-big", plain: placeholder, big: payload });
  const backBig = await r.findOneByOrFail({ id: "probe-big" });
  console.log(`big   写入 ${payload.length} 读回 ${backBig.big.length}`, backBig.big.length === payload.length ? "完整" : "**被截断**");
} finally {
  await ds.query("DROP TABLE IF EXISTS column_type_probe");
  await ds.destroy();
}
