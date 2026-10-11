import { randomUUID } from "node:crypto";
import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 计费（设计 docs/superpowers/specs/2026-10-11-billing-design.md 第 10 节；计划 docs/superpowers/plans/2026-10-11-billing.md §A.4）：9 张表，runs 加 3 列，users 加 1 列。
 *   billing_subscriptions  每个工作空间一行订阅：套餐、版本、价格快照、权益覆盖、状态、周期、席位、渠道、付款方式摘要、开票信息、试用 / 取消 / 逾期时间、计划中的变更
 *   credit_balances        每个工作空间一行余额（毫积分），version 乐观锁
 *   credit_grants          每次发放一批积分（套餐包含、加购、试用、手工发放），带剩余与到期
 *   credit_ledger          余额的每一次变化（只追加）
 *   usage_events           每次模型请求 / 每段沙箱分钟（只追加）；成本是微美元、credits 是毫积分
 *   model_prices           计费用的模型目录价（全局表，带生效时间）
 *   billing_invoices       Kumi 侧的每一笔应收（Stripe 镜像 + 线下付款通知书）；编号全局唯一
 *   trial_claims           试用一次的判定键（email:… / domain:… / card:…）
 *   billing_catalog        价目表（2026-10-11 追加）：平台管理员建的套餐 / 积分包版本，覆盖代码默认（shared/billing/catalog.ts）；全局表
 *   users                  + emailVerifiedAt（可空）：平台管理员按邮箱（PLATFORM_ADMIN_EMAILS）识别时只认已验证的
 *   runs                   + cacheReadTokens、cacheWriteTokens（INT）、credits（BIGINT，毫积分），默认 0
 * 金额与积分一律整数（BIGINT）。interval、key、number、by 是保留字或易冲突，列名一律加引号。
 * 除注明的全局索引外（订阅的 status / subscriptionRef、账单的 number / status / channelRef、model_prices），索引都以 workspaceId 开头。
 * up 同时给每个已有工作空间补一行「内部」套餐的订阅（不计费、不设限，行为与计费前一致，设计 9.8）与一行余额；已有的不重复补。
 * 三方言写法同 1758000039000-Ontology：建表前查存在，索引重复（mysql 1061）忽略，可重复执行。
 * mysql 最长的键 trial_claims.key VARCHAR(255) × 4 字节 ≈ 1 KB，在 3,072 字节上限内。
 */
export const BILLING_TABLES = [
  "billing_subscriptions", "credit_balances", "credit_grants", "credit_ledger", "usage_events", "model_prices", "billing_invoices", "trial_claims", "billing_catalog",
] as const;
const RUN_COLUMNS = ["cacheReadTokens", "cacheWriteTokens", "credits"] as const;

export class Billing1758000050000 implements MigrationInterface {
  name = "Billing1758000050000";

  public async up(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    const Q = (name: string) => `${QUOTE}${name}${QUOTE}`;
    const VC = (n: number) => (d === "mysql" ? `VARCHAR(${n})` : "TEXT");
    const BIG = d === "mysql" ? "LONGTEXT" : "TEXT";
    const I64 = d === "postgres" || d === "mysql" ? "BIGINT" : "INTEGER";
    const MS = I64;
    const c = (name: string, rest: string) => `${Q(name)} ${rest}`;
    const exists = async (t: string) =>
      d === "better-sqlite3" ? (await q.query(`SELECT name FROM sqlite_master WHERE type='table' AND name='${t}'`)).length > 0 : await q.hasTable(t);
    const hasColumn = async (t: string, col: string) =>
      d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === col) : await q.hasColumn(t, col);
    const create = async (t: string, cols: string[]) => {
      if (!(await exists(t))) await q.query(`CREATE TABLE ${Q(t)}(${cols.join(", ")})`);
    };
    const index = async (name: string, t: string, cols: string[], unique = false) => {
      const on = `${Q(t)}(${cols.map(Q).join(", ")})`;
      const u = unique ? "UNIQUE " : "";
      try {
        await q.query(d === "mysql" ? `CREATE ${u}INDEX ${name} ON ${on}` : `CREATE ${u}INDEX IF NOT EXISTS ${name} ON ${on}`);
      } catch (e: any) {
        if (!/1061|Duplicate key name/i.test(String(e?.message))) throw e;
      }
    };
    const ID = c("id", `${VC(64)} NOT NULL PRIMARY KEY`);
    const WS = c("workspaceId", `${VC(64)} NOT NULL`);

    await create("billing_subscriptions", [
      ID,
      WS,
      c("plan", `${VC(32)} NOT NULL`),
      c("planVersion", `${VC(16)} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("interval", `${VC(8)} NOT NULL`),
      c("currency", `${VC(3)} NOT NULL`),
      c("region", `${VC(8)} NOT NULL`),
      c("seats", "INTEGER NOT NULL DEFAULT 0"),
      c("price", `${BIG} NULL`),
      c("overrides", `${BIG} NULL`),
      c("periodStart", `${MS} NOT NULL`),
      c("periodEnd", `${MS} NULL`),
      c("trialEndsAt", `${MS} NULL`),
      c("cancelAt", `${MS} NULL`),
      c("scheduled", `${BIG} NULL`),
      c("previous", `${BIG} NULL`),
      c("channel", `${VC(16)} NOT NULL`),
      c("customerRef", `${VC(64)} NULL`),
      c("subscriptionRef", `${VC(64)} NULL`),
      c("paymentMethod", `${BIG} NULL`),
      c("billingDetails", `${BIG} NULL`),
      c("pastDueSince", `${MS} NULL`),
      c("freeMailTrial", "INTEGER NOT NULL DEFAULT 0"),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("uq_billing_subscriptions_ws", "billing_subscriptions", ["workspaceId"], true);
    await index("idx_billing_subscriptions_status", "billing_subscriptions", ["status", "periodEnd"]);
    await index("idx_billing_subscriptions_ref", "billing_subscriptions", ["subscriptionRef"]);

    await create("credit_balances", [
      c("workspaceId", `${VC(64)} NOT NULL PRIMARY KEY`),
      c("periodStart", `${MS} NOT NULL`),
      c("periodEnd", `${MS} NOT NULL`),
      c("monthly", `${I64} NOT NULL DEFAULT 0`),
      c("included", `${I64} NOT NULL DEFAULT 0`),
      c("purchased", `${I64} NOT NULL DEFAULT 0`),
      c("overdraftLimit", `${I64} NOT NULL DEFAULT 0`),
      c("usedThisPeriod", `${I64} NOT NULL DEFAULT 0`),
      c("notified", `${BIG} NOT NULL`),
      c("pausedAt", `${MS} NULL`),
      c("pausedReason", `${VC(16)} NULL`),
      c("version", "INTEGER NOT NULL DEFAULT 0"),
      c("updatedAt", `${MS} NOT NULL`),
    ]);

    await create("credit_grants", [
      ID,
      WS,
      c("kind", `${VC(16)} NOT NULL`),
      c("amount", `${I64} NOT NULL`),
      c("remaining", `${I64} NOT NULL`),
      c("expiresAt", `${MS} NULL`),
      c("invoiceId", `${VC(64)} NULL`),
      c("reason", `${VC(200)} NULL`),
      c("by", `${VC(64)} NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await index("idx_credit_grants_kind", "credit_grants", ["workspaceId", "kind", "expiresAt"]);

    await create("credit_ledger", [
      ID,
      WS,
      c("at", `${MS} NOT NULL`),
      c("delta", `${I64} NOT NULL`),
      c("bucket", `${VC(16)} NOT NULL`),
      c("reason", `${VC(24)} NOT NULL`),
      c("grantId", `${VC(64)} NULL`),
      c("usageEventId", `${VC(64)} NULL`),
      c("by", `${VC(64)} NULL`),
      c("note", `${VC(200)} NULL`),
      c("balanceAfter", `${I64} NOT NULL`),
    ]);
    await index("idx_credit_ledger_at", "credit_ledger", ["workspaceId", "at"]);

    await create("usage_events", [
      ID,
      WS,
      c("at", `${MS} NOT NULL`),
      c("userId", `${VC(64)} NOT NULL`),
      c("source", `${VC(16)} NOT NULL`),
      c("sourceRef", `${VC(64)} NULL`),
      c("runId", `${VC(64)} NULL`),
      c("agentId", `${VC(64)} NULL`),
      c("kind", `${VC(16)} NOT NULL`),
      c("providerId", `${VC(64)} NULL`),
      c("model", `${VC(120)} NULL`),
      c("managed", "INTEGER NOT NULL DEFAULT 0"),
      c("inputTokens", "INTEGER NOT NULL DEFAULT 0"),
      c("cacheReadTokens", "INTEGER NOT NULL DEFAULT 0"),
      c("cacheWriteTokens", "INTEGER NOT NULL DEFAULT 0"),
      c("outputTokens", "INTEGER NOT NULL DEFAULT 0"),
      c("minutes", "INTEGER NOT NULL DEFAULT 0"),
      c("costMicros", `${I64} NOT NULL DEFAULT 0`),
      c("credits", `${I64} NOT NULL DEFAULT 0`),
    ]);
    await index("idx_usage_events_at", "usage_events", ["workspaceId", "at"]);
    await index("idx_usage_events_user", "usage_events", ["workspaceId", "userId", "at"]);
    await index("idx_usage_events_source", "usage_events", ["workspaceId", "source", "at"]);
    await index("idx_usage_events_run", "usage_events", ["workspaceId", "runId"]);

    await create("model_prices", [
      ID,
      c("model", `${VC(120)} NOT NULL`),
      c("tier", `${VC(16)} NOT NULL`),
      c("input", `${I64} NOT NULL`),
      c("cacheRead", `${I64} NOT NULL`),
      c("cacheWrite", `${I64} NOT NULL`),
      c("output", `${I64} NOT NULL`),
      c("effectiveFrom", `${MS} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
    ]);
    await index("uq_model_prices_effective", "model_prices", ["model", "effectiveFrom"], true);

    await create("billing_invoices", [
      ID,
      WS,
      c("number", `${VC(32)} NOT NULL`),
      c("kind", `${VC(16)} NOT NULL`),
      c("channel", `${VC(16)} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("currency", `${VC(3)} NOT NULL`),
      c("subtotal", `${I64} NOT NULL`),
      c("tax", `${I64} NOT NULL DEFAULT 0`),
      c("total", `${I64} NOT NULL`),
      c("lines", `${BIG} NOT NULL`),
      c("applies", `${BIG} NOT NULL`),
      c("reference", `${VC(32)} NULL`),
      c("dueAt", `${MS} NULL`),
      c("paidAt", `${MS} NULL`),
      c("channelRef", `${VC(120)} NULL`),
      c("hostedUrl", "TEXT NULL"),
      c("taxInvoice", `${BIG} NULL`),
      c("note", `${VC(200)} NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
    ]);
    await index("uq_billing_invoices_number", "billing_invoices", ["number"], true);
    await index("idx_billing_invoices_created", "billing_invoices", ["workspaceId", "createdAt"]);
    await index("idx_billing_invoices_due", "billing_invoices", ["status", "dueAt"]);
    await index("idx_billing_invoices_channel_ref", "billing_invoices", ["channelRef"]);

    await create("trial_claims", [
      c("key", `${VC(255)} NOT NULL PRIMARY KEY`),
      WS,
      c("userId", `${VC(64)} NOT NULL`),
      c("at", `${MS} NOT NULL`),
    ]);

    await create("billing_catalog", [
      ID,
      c("kind", `${VC(8)} NOT NULL`),
      c("key", `${VC(40)} NOT NULL`),
      c("version", `${VC(32)} NOT NULL`),
      c("status", `${VC(16)} NOT NULL`),
      c("data", `${BIG} NOT NULL`),
      c("note", `${VC(200)} NULL`),
      c("createdBy", `${VC(64)} NOT NULL`),
      c("createdAt", `${MS} NOT NULL`),
      c("updatedAt", `${MS} NOT NULL`),
      c("activatedAt", `${MS} NULL`),
    ]);
    await index("uq_billing_catalog_version", "billing_catalog", ["kind", "key", "version"], true);
    await index("idx_billing_catalog_status", "billing_catalog", ["kind", "status"]);

    if (!(await hasColumn("users", "emailVerifiedAt"))) await q.query(`ALTER TABLE ${Q("users")} ADD ${Q("emailVerifiedAt")} ${MS} NULL`);

    // runs：缓存 tokens 与这次运行扣的毫积分
    for (const [col, type] of [["cacheReadTokens", "INTEGER"], ["cacheWriteTokens", "INTEGER"], ["credits", I64]] as const)
      if (!(await hasColumn("runs", col))) await q.query(`ALTER TABLE ${Q("runs")} ADD ${Q(col)} ${type} NOT NULL DEFAULT 0`);

    // 已有工作空间：一行 internal 订阅 + 一行余额（一个月周期、全 0）。逐行插，已有的跳过（可重复执行）
    const ph = (i: number) => (d === "postgres" ? `$${i}` : "?");
    const insert = (t: string, cols: string[]) => `INSERT INTO ${Q(t)}(${cols.map(Q).join(", ")}) VALUES (${cols.map((_, i) => ph(i + 1)).join(", ")})`;
    const at = Date.now();
    const end = new Date(at);
    end.setUTCMonth(end.getUTCMonth() + 1);
    const periodEnd = end.getTime();
    const cn = process.env.KUMI_REGION === "cn";
    const missingSub = (await q.query(
      `SELECT w.${Q("id")} AS id FROM ${Q("workspaces")} w WHERE NOT EXISTS (SELECT 1 FROM ${Q("billing_subscriptions")} s WHERE s.${Q("workspaceId")} = w.${Q("id")})`,
    )) as { id: string }[];
    const subCols = ["id", "workspaceId", "plan", "planVersion", "status", "interval", "currency", "region", "seats", "periodStart", "channel", "freeMailTrial", "createdAt", "updatedAt"];
    for (const w of missingSub)
      await q.query(insert("billing_subscriptions", subCols), [`bsub_${randomUUID().replaceAll("-", "")}`, w.id, "internal", "2026-10", "active", "none", cn ? "CNY" : "USD", cn ? "cn" : "global", 0, at, "none", 0, at, at]);
    const missingBal = (await q.query(
      `SELECT w.${Q("id")} AS id FROM ${Q("workspaces")} w WHERE NOT EXISTS (SELECT 1 FROM ${Q("credit_balances")} b WHERE b.${Q("workspaceId")} = w.${Q("id")})`,
    )) as { id: string }[];
    const balCols = ["workspaceId", "periodStart", "periodEnd", "monthly", "included", "purchased", "overdraftLimit", "usedThisPeriod", "notified", "version", "updatedAt"];
    for (const w of missingBal) await q.query(insert("credit_balances", balCols), [w.id, at, periodEnd, 0, 0, 0, 0, 0, "{}", 0, at]);
  }

  public async down(q: QueryRunner): Promise<void> {
    const d = q.connection.options.type;
    const QUOTE = d === "mysql" ? "`" : '"';
    for (const t of [...BILLING_TABLES].reverse()) await q.query(`DROP TABLE IF EXISTS ${QUOTE}${t}${QUOTE}`);
    for (const [t, col] of [...RUN_COLUMNS.map((x) => ["runs", x] as const), ["users", "emailVerifiedAt"] as const]) {
      const has =
        d === "better-sqlite3" ? ((await q.query(`PRAGMA table_info("${t}")`)) as { name: string }[]).some((x) => x.name === col) : await q.hasColumn(t, col);
      if (has) await q.query(`ALTER TABLE ${QUOTE}${t}${QUOTE} DROP COLUMN ${QUOTE}${col}${QUOTE}`);
    }
  }
}
