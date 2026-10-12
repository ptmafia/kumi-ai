import test from "node:test";
import assert from "node:assert/strict";
import { resolveDbConfig } from "../server/db/config.ts";

test("不配置 DATABASE_URL 时默认 sqlite，落在 DATA_DIR 下", () => {
  const c = resolveDbConfig({ DATA_DIR: "/tmp/kumi-x" } as any);
  assert.equal(c.type, "better-sqlite3");
  assert.equal((c as any).database, "/tmp/kumi-x/kumi.sqlite");
});

test("DATA_DIR 也不配置时回落到 ./data", () => {
  const c = resolveDbConfig({} as any);
  assert.equal(c.type, "better-sqlite3");
  assert.ok((c as any).database.endsWith("/data/kumi.sqlite"));
});

test("file: scheme 显式指定 sqlite 路径", () => {
  const c = resolveDbConfig({ DATABASE_URL: "file:./data/custom.sqlite" } as any);
  assert.equal(c.type, "better-sqlite3");
  assert.ok((c as any).database.endsWith("/data/custom.sqlite"));
});

test("postgres 与 postgresql 两种 scheme 都识别", () => {
  for (const u of [
    "postgres://u:p@localhost:5432/kumi",
    "postgresql://u:p@localhost:5432/kumi",
  ]) {
    const c = resolveDbConfig({ DATABASE_URL: u } as any);
    assert.equal(c.type, "postgres");
    assert.equal((c as any).url, u);
  }
});

test("配置成 MySQL 时启动报错：只支持 sqlite 与 postgres", () => {
  for (const u of ["mysql://root:x@127.0.0.1:3306/kumi", "mariadb://root:x@127.0.0.1:3306/kumi"])
    assert.throws(() => resolveDbConfig({ DATABASE_URL: u } as any), /只支持 sqlite 与 postgres/);
});

test("不认识的 scheme 抛错，且绝不回退 sqlite", () => {
  assert.throws(
    () => resolveDbConfig({ DATABASE_URL: "mongodb://localhost/kumi" } as any),
    /DATABASE_URL/,
  );
});

test("空字符串视为未配置", () => {
  const c = resolveDbConfig({ DATABASE_URL: "" } as any);
  assert.equal(c.type, "better-sqlite3");
});
