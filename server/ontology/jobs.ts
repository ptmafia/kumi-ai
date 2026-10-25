// 本体的定时任务（本体 P1 计划 N5）：加载即登记任务类型（server/engine/scheduler.ts 的 registerJobKind），server/index.ts 在 startScheduler() 之前导入。
// - ontology_rules：自动规则的检查（server/ontology/rules.ts）
// - ontology_daily：每日任务的步骤（registerDailyStep：检查变化；E1 的缺口处理、补基准题）
// - ontology_mail_digest：自动规则的每日汇总邮件（server/ontology/rule-mail.ts）
// 以后的任务类型（E2 的 ontology_compare 等）在自己的模块里登记，并在这里导入一行。
import "./rules.ts";
import "./rule-mail.ts";
// 自动规则的响应（N6）：登记 setRuleResponder、挂起确认的处理、每日的到期提醒
import "./rule-respond.ts";
// - ontology_compare：变更前后对比（P1 E2，server/ontology/compare.ts）
import "./compare.ts";
// 改进建议的每日步骤与自动规则 when.gap 的来源（P1 E1，server/ontology/gap-jobs.ts）
import "./gap-jobs.ts";
// - onto_sync：按需同步的回填与增量更新（S，server/ontology/sync.ts）
import "./sync.ts";
