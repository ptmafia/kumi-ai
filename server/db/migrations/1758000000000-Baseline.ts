import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 骨架占位：Task 4 需要 data-source.ts 显式 import 一个迁移类才能让
 * `tsc` 通过、结构完整，但真正的建表逻辑属于 Task 5（本类会在那时被
 * 原地补上 up()/down()，文件名与类名不变，因此这里先不建任何表）。
 *
 * 之所以不用 glob（`migrations: ["server/db/migrations/*.ts"]`）：esbuild
 * 打包时 glob 只是字符串，看不到它指向哪些文件，迁移类不会被打进
 * dist/server.js；生产环境 `node dist/server.js` 时该路径相对 cwd 也不
 * 存在。结果是开发环境迁移正常、生产环境一张表都不建，且不报错。改为
 * 显式 import 类并以数组传入，才能让 esbuild 把迁移代码打进 bundle。
 */
export class Baseline1758000000000 implements MigrationInterface {
  name = "Baseline1758000000000";

  async up(_queryRunner: QueryRunner): Promise<void> {
    // Task 5 填充：15 张表的建表 DDL。
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    // Task 5 填充。
  }
}
