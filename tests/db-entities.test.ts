import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { buildEntities, Users } from "../server/db/entities.ts";

test("两种方言产出同样的表集合与列集合", () => {
  const shape = (d: any) =>
    buildEntities(d)
      .map((e: any) => `${e.options.name}:${Object.keys(e.options.columns).sort().join(",")}`)
      .sort();
  const sqlite = shape("better-sqlite3");
  assert.deepEqual(shape("postgres"), sqlite);
});

test("共 131 张表", () => {
  // A-2 新增 interrupted_effects（15 → 16）；Phase 7 新增 spans（16 → 17）；Phase 10 新增 run_commands（17 → 18）、
  // session_meta / session_commits（18 → 20）；应用即扩展的 app_installs / app_data（20 → 22）；应用商店 store_listings（22 → 23）；应用令牌 app_tokens（23 → 24）；
  // 会话沙箱 session_sandboxes、发布锁 publish_locks（24 → 26）；成员邀请 invites（26 → 27）；系统键值 system_meta（27 → 28）；
  // 资产模型（2026-10-07）：去掉 resources / resource_versions / app_data（28 → 25），加 assets、asset_grants、asset_versions、
  // 6 张配置明细、页面 / 文件 / 应用 / 消息 / 数据表明细与 table_rows（25 → 40）
  // 资产治理（2026-10-07）：目录闭包表 asset_paths、分享链接 asset_links、站内通知 notifications（40 → 43）
  // 应用创建（2026-10-07）：团队模板 asset_templates、制作中 app_builds（43 → 45）
  // Agent 评估（2026-10-07）：评估集 asset_evalsets、评估任务 eval_runs、逐条结果 eval_results、自动评估策略 eval_policies（45 → 49）
  // 系统集成（2026-10-07）：集成明细 asset_integrations、每个人的凭据 integration_credentials（49 → 51）
  // 会话里 @ 资产（2026-10-08）：会话的引用范围 session_references（51 → 52）
  // 评审单（2026-10-08）：asset_reviews、review_reviewers、review_responses（52 → 55）
  // MCP Apps 宿主（2026-10-09）：界面告诉 Agent 的状态 session_ui_context、外部 MCP 界面的 HTML mcp_ui_resources（55 → 57）
  // 运行状态（2026-10-09）：每人每个会话的已读点 session_reads（57 → 58）
  // 本体（2026-10-10）：asset_ontologies、onto_versions、onto_objects、onto_links、onto_extensions、onto_object_versions、onto_violations，
  // 与 P1 预留的 onto_identities、onto_sync_states、onto_sync_runs、onto_quarantine、onto_consents、onto_suppressions（58 → 71）
  // 本体 P1（2026-10-11）：scheduled_jobs、onto_owners、onto_rules、onto_rule_states、onto_rule_runs、onto_gaps、onto_aliases（71 → 78）
  // 计费（2026-10-11）：billing_subscriptions、credit_balances、credit_grants、credit_ledger、usage_events、model_prices、billing_invoices、trial_claims，
  // 与同日追加的价目表 billing_catalog（78 → 87）
  // 邮箱验证链接 email_verifications（迁移 1758000051000，87 → 88）
  // 执行服务只留平台托管：删掉只给内置 E2B 用的 session_sandboxes（迁移 1758000052000，88 → 87）
  // 个人记忆 user_memories、session_digests（迁移 1758000056000，87 → 89）
  // pi-durable 会话所有权租约 session_owners（迁移 1758000058000，89 → 90）
  // 按时间的自动化 automations、automation_runs（迁移 1758000060000，90 → 92）
  // 文件正文持有人 blob_holders（迁移 1758000064000，产品稳定性审查 C1，92 → 93）
  // Kumi 作为 MCP 服务端：oauth_clients、oauth_requests、oauth_codes、oauth_grants、oauth_tokens、mcp_confirmations（迁移 1758000070000，93 → 99）
  // 首页「今天」的检测结果与偏好 home_today（迁移 1758000071500，99 → 100）
  // 系统集成最近一次成功取数 integration_usage（迁移 1758000073200，乔布斯评审 P2-9，100 → 101）
  // MCP 服务最近一次连不上 mcp_health（迁移 1758000073600，101 → 102）
  // 质量把关按天的计数 quality_daily（迁移 1758000075200，WP15，102 → 103）
  // 技能的环境变量 skill_env_values、skill_env_consents（迁移 1758000076000，feat/skill-env，103 → 105）
  // 界面配置资产 asset_ui_configs（迁移 1758000076600，feat/ui-config-asset，105 → 106）
  // 对话式上手 onboarding（迁移 1758000077300，feat/onboarding，106 → 107）
  // 「等你处理」拍板回执 decision_receipts（迁移 1758000079000，决策台契约，107 → 108）
  // 学一下 learn_items（迁移 1758000079200，feat/l-learn-this，108 → 109）
  // 缺什么自己提 suggestions、suggestion_hits（迁移 1758000079400，流 g，109 → 111）
  // Kumi 官方模块 forms、form_versions、form_responses、form_reports、landing_pages、landing_page_versions、landing_page_stats、module_media、module_revisions
  // （迁移 1758000080000，feat/official-modules，111 → 120）
  // 表单推送到 Shopify 的推送记录 form_shopify_sync（迁移 1758000080200，同步 survey-form 1.21.2，120 → 121）
  // 落地页组件是资产：组件明细 lp_components、落地页引用 landing_page_components（迁移 1758000080300，设计 §16，121 → 123）
  // 企划与设计规范：plans、plan_versions、asset_design_specs（迁移 1758000080500，企划与资产补齐，123 → 126）
  // 企划内容进对象存储、待采用候选 plan_candidates 取代 plan_versions（迁移 1758000081500，数量不变）
  // module_revisions 加 restoredFrom（迁移 1758000081600，撤回 / 重做链，数量不变）
  // plans 加 handoffs（迁移 1758000081700，做过的页面单独一列，数量不变）
  // asset_files 加 font、landing_page_versions 加 fonts（迁移 1758000081800，字体资产与发布的字体清单，数量不变）
  // 多节点就绪：跨节点共享的限流窗口 rate_windows（迁移 1758000081000，126 → 127）、会话附件 session_uploads（迁移 1758000081100，127 → 128）
  // Ptengine 档案 ptengine_profiles（迁移 1758000081900，设计 §14、§15，128 → 129）
  // 客户自定义域名 domains、domain_claims（迁移 1758000082000，设计 2026-11-22-domains §3.2，129 → 131）
  // domains 加 ptengineRegAt / ptengineRemindedAt（迁移 1758000082100，Ptengine 登记提醒，数量不变）
  // ptengine_profiles 加 v5Status / v5CheckedAt（迁移 1758000082200，新版分析开通情况，数量不变）
  // 落地页的 Ptengine 区块配置 landing_page_block_configs、landing_page_versions 加 blocksSha（迁移 1758000082500，计划 Task 12，131 → 132）
  // landing_page_versions 加 blockMetricsSha（迁移 1758000082700，计划 Task 13，改版前冻结的区块数据，数量不变）
  // landing_page_block_configs 加 keptBy / keptAt（迁移 1758000082800，计划 Task 14，冲突时「保留」记在服务端，数量不变）
  // module_revisions 加 origin（迁移 1758000083100，计划 Task 16，修订来自哪条区块数据建议，数量不变）
  // A/B 测试 ab_tests（迁移 1758000083500，计划 Task 19，资产类型 ab_test 的明细，132 → 133）
  // ab_tests 加 conclusion / variantBlocksSha（迁移 1758000083900，计划 Task 23，测试结论与版本 B 的区块配置快照，数量不变）
  // 站内触达 onsite_messages（迁移 1758000085100，计划 Task 26，资产类型 onsite_message 的明细，133 → 134）
  // onsite_messages 加 publishedSpec / drift / syncedAt（迁移 1758000085500，计划 Task 29，发布与「在 Ptengine 里被改过」比对，数量不变）
  // onsite_messages 加 abStartedAt / abWonAt（迁移 1758000086200，计划 Task 32，站内触达的可选 A/B，数量不变）
  assert.equal(buildEntities("better-sqlite3").length, 134);
});

test("messages 与 audit 以自增 seq 为主键，id 降为唯一列", () => {
  const byName = Object.fromEntries(
    buildEntities("better-sqlite3").map((e: any) => [e.options.name, e.options.columns]),
  );
  for (const t of ["messages", "audit"]) {
    assert.equal(byName[t].seq.primary, true, `${t}.seq 必须是主键`);
    assert.equal(byName[t].seq.generated, "increment");
    assert.ok(!byName[t].id.primary, `${t}.id 不再是主键`);
    assert.equal(byName[t].id.unique, true);
  }
});

// bigint 列在 TypeORM 里映射到 JS 运行时是 string，不是 number（官方文档明确）。
// 本仓库的 shared/types.ts 全部把时间戳声明为 number，存量数据也是整数，所以每个
// bigint 列必须挂 transformer 把读回的字符串转回数字——否则 `row.createdAt > x`
// 会退化成字典序比较，不报错、结果错。这条测试直接验证 transformer 生效，
// 而不是信任行类型声明。用真实的 sqlite DataSource（synchronize: true）建库读写，
// 因为这里还没有 Task 4 的 DataSource 工厂可用。
test("bigint 列（如 createdAt）读回是 number 而非 string", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kumi-db-entities-bigint-"));
  const ds = new DataSource({
    type: "better-sqlite3",
    database: join(dir, "test.sqlite"),
    entities: buildEntities("better-sqlite3"),
    synchronize: true,
  });
  await ds.initialize();
  try {
    const repo = ds.getRepository(Users);
    await repo.insert({
      id: "u_1",
      email: "a@example.com",
      name: "A",
      password: "x",
      createdAt: 1700000000000,
    });
    const row = await repo.findOneByOrFail({ id: "u_1" });
    assert.equal(typeof row.createdAt, "number", "createdAt 必须读回 number");
    assert.equal(row.createdAt, 1700000000000);
  } finally {
    await ds.destroy();
  }
});
