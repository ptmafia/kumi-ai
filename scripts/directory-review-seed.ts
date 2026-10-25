// 目录审核账号（设计 docs/superpowers/specs/2026-10-25-m-design.md G10）：在任意 Kumi 部署上建一个给 Claude / ChatGPT 目录审核员用的账号
// 和一个演示工作空间。数据全是团队维护的类型（不连任何外部平台）：4 个广告活动、35 天的花费 / 转化 / 转化价值（到昨天为止，数值固定可复现）、
// ROAS / CPA 等口径、两个要人确认的动作（改日预算、暂停 / 恢复）、一条「本月主推」背景信息、一条每周复盘自动化。
// 幂等：同一邮箱已经有这个工作空间时什么都不改（不改密码），返回 created: false。
//
// 用法（在部署的服务器上，与服务同一套数据库环境变量；不需要服务在跑）：
//   REVIEW_EMAIL=reviewer@<你的域名> REVIEW_PASSWORD='<16 位以上随机串>' node --import tsx scripts/directory-review-seed.ts
// 输出一行 JSON：{ userId, workspaceId, created }。账号没有两步验证；邮箱标为已验证（审核员收不到验证邮件）。
import { readFileSync } from "node:fs";
import type { Locale } from "../shared/i18n/index.ts";

export const REVIEW_WORKSPACE_NAME = "Kumi Review – Demo Ads";

type Campaign = { platform: "meta" | "google_ads"; external_id: string; name: string; daily_budget: number; status: "active" | "paused"; /** 平均 ROAS 与每日花费 */ roas: number; spend: number; aov: number };
const CAMPAIGNS: Campaign[] = [
  { platform: "meta", external_id: "m-spring", name: "Spring Launch", daily_budget: 150, status: "active", roas: 3.1, spend: 140, aov: 62 },
  { platform: "meta", external_id: "m-retarget", name: "Retargeting – Site visitors", daily_budget: 80, status: "active", roas: 5.2, spend: 75, aov: 58 },
  { platform: "google_ads", external_id: "g-search", name: "Brand Search", daily_budget: 120, status: "active", roas: 4.0, spend: 110, aov: 66 },
  { platform: "google_ads", external_id: "g-pmax", name: "Performance Max – Trench", daily_budget: 200, status: "active", roas: 1.4, spend: 190, aov: 89 },
];
const DAYS = 35;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function seedReviewWorkspace(o: { email: string; password: string; name?: string; locale?: Locale }): Promise<{ userId: string; workspaceId: string; created: boolean }> {
  const email = o.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("REVIEW_EMAIL 不是邮箱");
  if (o.password.length < 12) throw new Error("REVIEW_PASSWORD 至少 12 位");
  const locale: Locale = o.locale ?? "en";
  const { repo } = await import("../server/db/data-source.ts");
  const { Users, Memberships, Workspaces } = await import("../server/db/entities.ts");
  const { In } = await import("typeorm");
  const { hashPassword, id, now } = await import("../server/store.ts");
  const { createWorkspace } = await import("../server/seed.ts");

  let user = await repo(Users).findOne({ where: { email } });
  if (user) {
    const ms = await repo(Memberships).find({ where: { userId: user.id } });
    const ws = ms.length ? await repo(Workspaces).find({ where: { id: In(ms.map((m) => m.workspaceId)), name: REVIEW_WORKSPACE_NAME } }) : [];
    if (ws[0]) return { userId: user.id, workspaceId: ws[0].id, created: false };
  } else {
    const uid = id("usr");
    await repo(Users).insert({ id: uid, email, name: o.name ?? "Directory Reviewer", password: hashPassword(o.password), createdAt: now(), locale, emailVerifiedAt: now() });
    user = (await repo(Users).findOne({ where: { id: uid } }))!;
  }
  const { id: workspaceId } = await createWorkspace(user.id, REVIEW_WORKSPACE_NAME, locale, false, { timezone: "UTC" });
  const ctx = { workspaceId, userId: user.id, role: "owner" as const };

  // 本体：团队维护的类型，发布成公共本体
  const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const def = JSON.parse(readFileSync(new URL("./directory-review/demo-ontology.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");

  // 数据：4 个活动 × 35 天（到昨天）；每天的波动是固定的（按天序号），重建出来一模一样
  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { insertObject } = await import("../server/ontology/objects.ts");
  const irt = await loadInstanceRuntime(workspaceId);
  const today = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
  for (const [ci, c] of CAMPAIGNS.entries()) {
    await insertObject(ctx, irt, "campaign", { platform: c.platform, external_id: c.external_id, name: c.name, daily_budget: c.daily_budget, status: c.status });
    for (let i = 1; i <= DAYS; i++) {
      const wave = 1 + 0.18 * Math.sin((i + ci * 3) / 2.3);
      const spend = Math.round(c.spend * wave * 100) / 100;
      const value = Math.round(spend * c.roas * (1 + 0.12 * Math.cos((i + ci) / 1.7)) * 100) / 100;
      await insertObject(ctx, irt, "campaign_daily", { platform: c.platform, campaign_id: c.external_id, date: day(today - i * 86_400_000), spend, conversions: Math.max(1, Math.round(value / c.aov)), conversion_value: value });
    }
  }
  const monthStart = day(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  await insertObject(ctx, irt, "monthly_featured", { product: "Trench coat", reason: "New-season launch; stock and margin are healthy.", start_date: monthStart, campaign: "Performance Max – Trench", source: "Demo data" });

  // 一条每周复盘自动化（审核员 kumi_list_automations 能看到）
  const { createAutomation } = await import("../server/automations/service.ts");
  await createAutomation(ctx, { title: "Weekly ad review", instruction: "Review last week's spend and ROAS by campaign and send me the three most important findings, worst first.", schedule: { freq: "weekly", days: [1], time: "09:00" } });
  return { userId: user.id, workspaceId, created: true };
}

// 直接运行：读环境变量、连库、建好后退出
if (import.meta.url === `file://${process.argv[1]}`) {
  const email = process.env.REVIEW_EMAIL ?? "";
  const password = process.env.REVIEW_PASSWORD ?? "";
  const { initDb, closeDb } = await import("../server/db/data-source.ts");
  await initDb();
  await import("../server/assets/hooks");
  await import("../server/ontology/instance-hooks.ts");
  try {
    console.log(JSON.stringify(await seedReviewWorkspace({ email, password, locale: (process.env.REVIEW_LOCALE as Locale) || "en" })));
  } finally {
    await closeDb();
  }
}
