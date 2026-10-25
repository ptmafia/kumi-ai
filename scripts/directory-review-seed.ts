// 目录审核账号（设计 docs/superpowers/specs/2026-10-25-m-design.md G10）：在任意 Kumi 部署上建一个给 Claude / ChatGPT 目录审核员用的账号
// 和一个演示工作空间。数据全是团队维护的类型（不连任何外部平台）：4 个广告活动、35 天的花费 / 转化 / 转化价值（到昨天为止，数值固定可复现）、
// ROAS / CPA 等口径、两个要人确认的动作（改日预算、暂停 / 恢复）、一条「本月主推」背景信息、一条每周复盘自动化（60 天后结束）。
// - 不过期：套餐直接是不限期的「内部」，不走 14 天试用、不占这个邮箱 / 企业域名的试用名额（审核可能拖过两周）。
// - 只建新账号：邮箱已经有账号（不是这个脚本建的）时拒绝，不往别人的账号里加空间；平台管理员的邮箱拒绝（会把审核员变成平台管理员）。
// - 幂等、可补数：建完最后写完成标记（workspaces.settings.reviewSeed）；重跑时看到标记就只补数据——投放数据补到昨天、本月主推覆盖今天
//   （审核期间可以每天跑一次）；看到没写完的空间就报错，请先删掉它。不改密码。
//
// 用法（在能连上生产库的环境里，带开发依赖的代码目录，与服务同一套数据库环境变量；不需要服务在跑）：
//   REVIEW_EMAIL=reviewer@<你的域名> REVIEW_PASSWORD_FILE=<只有你能读的文件> node --import tsx scripts/directory-review-seed.ts
// （REVIEW_PASSWORD 也认，但会留在 shell 历史里。）输出一行 JSON：{ userId, workspaceId, created }。账号没有两步验证；邮箱标为已验证。
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { Locale } from "../shared/i18n/index.ts";

export const REVIEW_WORKSPACE_NAME = "Kumi Review – Demo Ads";
const SEED_VERSION = 1;
const AUTOMATION_DAYS = 60;

type Campaign = { platform: "meta" | "google_ads"; external_id: string; name: string; daily_budget: number; status: "active" | "paused"; /** 平均 ROAS 与每日花费 */ roas: number; spend: number; aov: number };
const CAMPAIGNS: Campaign[] = [
  { platform: "meta", external_id: "m-spring", name: "Spring Launch", daily_budget: 150, status: "active", roas: 3.1, spend: 140, aov: 62 },
  { platform: "meta", external_id: "m-retarget", name: "Retargeting – Site visitors", daily_budget: 80, status: "active", roas: 5.2, spend: 75, aov: 58 },
  { platform: "google_ads", external_id: "g-search", name: "Brand Search", daily_budget: 120, status: "active", roas: 4.0, spend: 110, aov: 66 },
  { platform: "google_ads", external_id: "g-pmax", name: "Performance Max – Trench", daily_budget: 200, status: "active", roas: 1.4, spend: 190, aov: 89 },
];
const DAYS = 35;
const DAY_MS = 86_400_000;

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const todayUtc = () => {
  const n = new Date();
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
};
/** 某个活动某一天的数（按日期序号算，任何时候重算都一样） */
function dailyRow(c: Campaign, ci: number, dateMs: number) {
  const i = Math.floor(dateMs / DAY_MS);
  const wave = 1 + 0.18 * Math.sin((i + ci * 3) / 2.3);
  const spend = Math.round(c.spend * wave * 100) / 100;
  const value = Math.round(spend * c.roas * (1 + 0.12 * Math.cos((i + ci) / 1.7)) * 100) / 100;
  return { platform: c.platform, campaign_id: c.external_id, date: day(dateMs), spend, conversions: Math.max(1, Math.round(value / c.aov)), conversion_value: value };
}

type Seeded = { userId: string; workspaceId: string; created: boolean };
type Ctx = { workspaceId: string; userId: string; role: "owner" };

export async function seedReviewWorkspace(o: { email: string; password: string; name?: string; locale?: Locale }): Promise<Seeded> {
  const email = o.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("REVIEW_EMAIL 不是邮箱");
  if (o.password.length < 12) throw new Error("审核账号的密码至少 12 位");
  const admins = String(process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (admins.includes(email)) throw new Error("这个邮箱在 PLATFORM_ADMIN_EMAILS 里：审核账号不能是平台管理员，请换一个邮箱");
  const locale: Locale = o.locale ?? "en";
  const { repo } = await import("../server/db/data-source.ts");
  const { Users, Memberships, Workspaces } = await import("../server/db/entities.ts");
  const { In } = await import("typeorm");
  const { hashPassword, id, now } = await import("../server/store.ts");

  const user = await repo(Users).findOne({ where: { email } });
  if (user) {
    const ms = await repo(Memberships).find({ where: { userId: user.id } });
    const ws = ms.length ? await repo(Workspaces).find({ where: { id: In(ms.map((m) => m.workspaceId)), name: REVIEW_WORKSPACE_NAME } }) : [];
    const done = ws.find((w) => !!JSON.parse(w.settings || "{}").reviewSeed);
    if (done) {
      await topUp({ workspaceId: done.id, userId: user.id, role: "owner" });
      return { userId: user.id, workspaceId: done.id, created: false };
    }
    if (ws[0]) throw new Error(`上次没建完：请先在 Kumi 里删除这个账号下的工作空间「${REVIEW_WORKSPACE_NAME}」，再运行一次`);
    throw new Error("这个邮箱已经有账号了，不是这个脚本建的。审核账号请用一个新的邮箱");
  }
  const userId = id("usr");
  await repo(Users).insert({ id: userId, email, name: o.name ?? "Directory Reviewer", password: hashPassword(o.password), createdAt: now(), locale, emailVerifiedAt: now() });
  const workspaceId = await buildWorkspace(userId, locale);
  return { userId, workspaceId, created: true };
}

/** 建工作空间、换成不过期的套餐、发布本体、灌数据、建自动化，最后写完成标记 */
async function buildWorkspace(userId: string, locale: Locale): Promise<string> {
  const { repo } = await import("../server/db/data-source.ts");
  const { Workspaces, BillingSubscriptions, CreditBalances, CreditGrants, TrialClaims } = await import("../server/db/entities.ts");
  const { createWorkspace } = await import("../server/seed.ts");
  const { insertInitialRows } = await import("../server/billing/subscriptions.ts");
  const ws = await createWorkspace(userId, REVIEW_WORKSPACE_NAME, locale, false, { timezone: "UTC" });
  const workspaceId = ws.id;
  const ctx: Ctx = { workspaceId, userId, role: "owner" };

  // 套餐：不限期的「内部」（试用 14 天就到期，审核可能更久）；退掉试用占的名额与试用积分
  const row = await repo(Workspaces).findOne({ where: { id: workspaceId } });
  await repo(TrialClaims).delete({ workspaceId });
  await repo(CreditGrants).delete({ workspaceId });
  await repo(CreditBalances).delete({ workspaceId });
  await repo(BillingSubscriptions).delete({ workspaceId });
  await insertInitialRows({ id: workspaceId, createdAt: Number(row!.createdAt) }, locale, "internal");

  // 本体：团队维护的类型，发布成公共本体
  const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const def = JSON.parse(readFileSync(new URL("./directory-review/demo-ontology.json", import.meta.url), "utf8"));
  delete def._note;
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");

  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { insertObject } = await import("../server/ontology/objects.ts");
  const irt = await loadInstanceRuntime(workspaceId);
  for (const c of CAMPAIGNS) await insertObject(ctx, irt, "campaign", { platform: c.platform, external_id: c.external_id, name: c.name, daily_budget: c.daily_budget, status: c.status });
  await topUp(ctx);

  // 一条每周复盘自动化（kumi_list_automations 能看到）；60 天后结束，审核完不会一直跑
  const { createAutomation } = await import("../server/automations/service.ts");
  await createAutomation(ctx, { title: "Weekly ad review", instruction: "Review last week's spend and ROAS by campaign and send me the three most important findings, worst first.", schedule: { freq: "weekly", days: [1], time: "09:00" }, endsAt: day(todayUtc() + AUTOMATION_DAYS * DAY_MS) });

  // 完成标记最后写：重跑时没有它 = 上次没建完
  const settings = JSON.parse(row!.settings || "{}");
  await repo(Workspaces).update({ id: workspaceId }, { settings: JSON.stringify({ ...settings, reviewSeed: { version: SEED_VERSION, completedAt: Date.now() } }) });
  return workspaceId;
}

/** 补数据：每个活动的每日数据补到昨天（最近 35 天里缺哪天补哪天）；本月主推没有覆盖今天的就记一条本月的 */
async function topUp(ctx: Ctx): Promise<void> {
  const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
  const { insertObject, queryObjects } = await import("../server/ontology/objects.ts");
  const irt = await loadInstanceRuntime(ctx.workspaceId);
  const today = todayUtc();
  const from = day(today - DAYS * DAY_MS);
  const have = new Set<string>();
  for (let cursor: string | undefined, guard = 0; guard < 50; guard++) {
    const r = await queryObjects(ctx as never, irt, "campaign_daily", { where: { date: { gte: from } }, limit: 200, ...(cursor ? { cursor } : {}) });
    for (const x of r.rows as Record<string, unknown>[]) have.add(`${x.campaign_id}|${x.date}`);
    cursor = (r as { nextCursor?: string }).nextCursor;
    if (!cursor) break;
  }
  for (const [ci, c] of CAMPAIGNS.entries())
    for (let i = 1; i <= DAYS; i++) {
      const d = today - i * DAY_MS;
      if (!have.has(`${c.external_id}|${day(d)}`)) await insertObject(ctx as never, irt, "campaign_daily", dailyRow(c, ci, d));
    }
  const t = day(today);
  const featured = (await queryObjects(ctx as never, irt, "monthly_featured", { limit: 50 })).rows as Record<string, unknown>[];
  const covers = featured.some((f) => String(f.start_date ?? "") <= t && (!f.end_date || String(f.end_date) >= t));
  if (!covers) {
    const n = new Date(today);
    await insertObject(ctx as never, irt, "monthly_featured", { product: "Trench coat", reason: "New-season launch; stock and margin are healthy.", start_date: day(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)), end_date: day(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)), campaign: "Performance Max – Trench", source: "Demo data" });
  }
}

// 直接运行：读环境变量、连库、建好后退出（按真实路径比，部署目录是软链接也认）
const self = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? "")).href;
  } catch {
    return false;
  }
})();
if (self) {
  const email = process.env.REVIEW_EMAIL ?? "";
  const password = process.env.REVIEW_PASSWORD_FILE ? readFileSync(process.env.REVIEW_PASSWORD_FILE, "utf8").trim() : (process.env.REVIEW_PASSWORD ?? "");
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
