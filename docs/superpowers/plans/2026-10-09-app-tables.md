# 应用的结构化数据表：实施计划

设计：`docs/superpowers/specs/2026-10-09-app-tables-design.md`。分支 `feat/app-tables`。

| # | 任务 | 文件 | 完成标准 |
|---|---|---|---|
| T1 | 迁移与实体：`asset_tables.name/schema/schemaHash`、唯一索引、`table_rows` 系统列与槽位 | `server/db/migrations/1758000036000-AppTables.ts`、`server/db/entities.ts`、`server/db/data-source.ts`（注册） | 三库迁移可重复执行；`db-entities` 通过 |
| T2 | 表结构：类型、manifest `tables` 校验、值校验与规范化、槽位分配、变更计划与转换 | `shared/table-schema.ts`（前后端共用）、`server/engine/apps/manifest.ts` | 单元测试（schema、转换、计划） |
| T3 | 存储引擎：建表（安装 / 首用）、读写、查询 / 计数 / 聚合（三库 SQL）、游标、配额、并发、首访迁移、发布时检查 | `server/engine/tables/`（`store.ts`、`query.ts`、`migrate.ts`） | 三库语义一致的测试 |
| T4 | 能力 `tables.*`、权限对应、错误码与 `details`、安装时建表、发布 / 上架 / 回滚检查、删除应用时清理 | `capabilities.ts`、`installs.ts`、`cloudflare-publish.ts`、`store.ts`、`routes.ts`、`server/store.ts`、`server/api.ts` | 权限、隔离、审计测试 |
| T5 | SDK：前端 `kumi-sdk.js` / `.d.ts`、工具包装器、宿主转发 `details` | 模板 SDK、`tool-wrapper.ts`、`src/features/ui-host/host.ts` | SDK 端到端测试 |
| T6 | 资产库：结构 / 查询 / 行写入 / CSV 接口；表格视图、筛选、排序、编辑、导出 | `server/assets/api.ts`、`src/features/assets/TableGrid.tsx` 等 | 接口测试 + 走查 |
| T7 | Agent：引用 table、`query_table`、`read_reference` 读表、`table_insert/update`（开关、确认）、Agent 设置开关 | `server/engine/references.ts`、`tools.ts`、`shared/references.ts`、Agent 编辑器 | 卡片 `$ref` 核对通过的测试 |
| T8 | app-creator：SKILL.md、`references/tables.md`、模板示例；`npm run gen:skills` | `server/engine/builtin-skills/app-creator/` | `engine-app-creator` 通过 |
| T9 | 文档：APPS、API、DATABASE、ARCHITECTURE、README、CARDS、LAUNCH-CHECKLIST；i18n 中英日 | `docs/`、`shared/i18n/` | `i18n-report` 为空 |
| T10 | 走查 `scripts/app-tables-walkthrough.mjs` + 全部走查、三库全量、构建 | — | 全部通过 |
