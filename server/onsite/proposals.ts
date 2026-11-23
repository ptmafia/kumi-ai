/**
 * 「今天」的站内触达方案卡（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 31；设计 §9.14、Q10）：本体信号 → 方案卡（人群 + 页面 + 一句文案 + 依据）→「生成草稿」/「不需要」。
 * 不自动建、不自动发：检测只出卡（server/today/detect.ts 全量检测时调 detectOnsiteProposals），人点「生成草稿」才建草稿并让 AI 生成，发布照常要确认卡。
 *
 * - 信号（确定的检测，不让模型找话题）：
 *   stock  「今天」库存检测已经找出的主推商品库存低（还有货、低于阈值；缺货的不提——没东西可卖）；
 *   season 季节主题（背景信息 season_theme 模板）在最近 3 天里开始。
 *   「某人群回访多转化低」「热点」：本体里还没有按人群的访问 / 转化指标、热点没有可对上的页面，先不提（不凑）。
 * - 页面：在档案域名上投放着的 Kumi 落地页（站内触达只能投这样的页），这个人看得到；按页面来源企划的商品 / 名字对上信号（商品名、主题的品类 / 关键词，
 *   不分大小写与全半角，双向包含）。这页上已经有站内触达在做或在投（草稿、发布中、已排期、投放中、更新中）就不再提。
 * - 人群：页面来源企划里已关联人群的画像（有就用它的人群），否则全部访客。形式：弹窗。
 * - 只给编辑者以上（建草稿要编辑权限；查看者、成员看不到这一类）。一次最多 2 张。
 * - 文案不写具体件数（「库存不多了」：库存一直在变，弹窗投出去后数字就不对了）。同一商品的库存卡（主按钮「准备暂停」广告）显示着时不出 stock 方案卡（shared/today.ts pickToday）。
 * - 「生成草稿」：按服务端存的那一条（home_today.items 里这个人的这张卡）建草稿——不收客户端给的人群、页面、文案。先条件写把这张卡从「今天」拿掉
 *   （两次点击 / 两个节点只有一个拿得到，不会建出两条），再建草稿（建失败把卡放回去）、记下 origin（按哪张卡、哪件商品），然后让 AI 生成（失败草稿照样留着，编辑页里能重试）。
 * - 卖完提醒（sold_out）：按 stock 方案卡建的站内触达还在投放（含更新投放中、已排期），这次库存检测说那件商品缺货了 → 出一张「卖完了，停掉它」（这个人能编辑那条才出），
 *   「停掉它」让 Kumi 出停止确认卡，不自动停。
 */
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, Domains, HomeToday, LandingPages, OnsiteMessages, OntoObjects } from "../db/entities.ts";
import type { OnsiteMessageRow } from "../db/entities.ts";
import { audit, fail, type Context } from "../store";
import { log } from "../log";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import { fold } from "../../shared/text/fold.ts";
import { todayView, type TodayData, type TodayItem } from "../../shared/today.ts";
import { jsonOfRow } from "../../shared/onsite/schema.ts";
import type { OntologyRuntime } from "../ontology/runtime.ts";

type Onsite = Extract<TodayData, { kind: "onsite" }>;
/** 一次最多几张方案卡 */
export const ONSITE_PROPOSALS_MAX = 2;
/** 季节主题开始后几天内还提 */
const SEASON_FRESH_DAYS = 3;
const IN_WORK = ["draft", "publishing", "scheduled", "live", "updating"];
/** 访客还看得到（或马上会看到）的状态：卖完提醒看这些 */
const SHOWING = ["scheduled", "live", "updating"];
/** onsite_messages.origin：「今天」方案卡建的 */
export type OnsiteOrigin = { kind: "today_proposal"; signal: "stock" | "season"; key: string; product?: string | null; handle?: string | null; ontologyId: string };

type Page = { id: string; name: string; planId: string | null; subjects: string[]; persona: Onsite["persona"]; segment: Onsite["segment"] };

const norm = (s: string) => fold(s).replace(/\s+/g, "").trim();
const matches = (subjects: string[], words: string[]) => {
  const a = subjects.map(norm).filter((x) => x.length >= 2);
  const b = words.map(norm).filter((x) => x.length >= 2);
  return b.some((w) => a.some((s) => s.includes(w) || w.includes(s)));
};

/** 在档案域名上投放着、这个人看得到、这页上没有在做的站内触达的 Kumi 落地页（带来源企划的商品、画像与已关联的人群） */
async function livePages(ctx: Context): Promise<Page[]> {
  const ws = ctx.workspaceId;
  const rows = await repo(LandingPages).find({ where: { workspaceId: ws, publishedVersion: Not(IsNull()), domainId: Not(IsNull()) }, select: { id: true, domainId: true, settings: true }, take: 60 });
  if (!rows.length) return [];
  const domains = new Map((await repo(Domains).find({ where: { workspaceId: ws, id: In(rows.map((r) => r.domainId!)) }, select: { id: true, profileAssetId: true } })).map((d) => [d.id, d.profileAssetId]));
  const onProfile = rows.filter((r) => !!domains.get(r.domainId!));
  const assets = await repo(Assets).find({ where: { id: In(onProfile.map((r) => r.id)), workspaceId: ws, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const visible = new Map(assets.filter((a) => atLeast(perms.get(a.id) ?? "none", "view")).map((a) => [a.id, a.name]));
  // 这页上已经有在做 / 在投的站内触达：不再提
  const busy = new Set<string>();
  for (const o of await repo(OnsiteMessages).find({ where: { workspaceId: ws, status: In(IN_WORK) }, select: { id: true, pageRefs: true } })) for (const p of jsonOfRow<string[]>(o.pageRefs, [])) busy.add(p);
  const { settingsOf } = await import("../landing-pages/seo.ts");
  const out: Page[] = [];
  for (const r of onProfile) {
    const name = visible.get(r.id);
    if (!name || busy.has(r.id)) continue;
    const planId = settingsOf(r).plan?.planAssetId ?? null;
    const page: Page = { id: r.id, name, planId, subjects: [name], persona: null, segment: null };
    if (planId) {
      try {
        const { loadPlan } = await import("../plans/service.ts");
        const plan = await loadPlan({ ...ctx, trusted: false }, planId, "view");
        page.subjects.push(plan.asset.name, ...plan.draft.intake.refs.filter((x) => x.slot === "product" && x.title.trim()).map((x) => x.title.trim()));
        const link = (plan.draft.personaAudiences ?? [])[0];
        if (link) {
          const o = await repo(OntoObjects).findOne({ where: { id: link.segment.oid, workspaceId: ws }, select: { id: true, value: true, deletedAt: true } });
          const segName = o && !o.deletedAt ? String(jsonOfRow<Record<string, unknown>>(o.value, {}).name ?? "") : "";
          page.persona = { planId, name: link.persona };
          if (segName) page.segment = { ontologyId: link.segment.ontologyId, oid: link.segment.oid, name: segName };
        }
      } catch {
        /* 企划看不到 / 不在了：只按页面名对 */
      }
    }
    out.push(page);
  }
  return out;
}

/**
 * 检测（「今天」全量检测里调；out 里已经有这次的库存检测结果）。只给编辑者以上；出错只影响这一类。
 */
export async function detectOnsiteProposals(ctx: Context, rt: OntologyRuntime, today: string, o: { now: number }, out: TodayData[]): Promise<void> {
  if (ctx.role === "viewer" || ctx.role === "member" || ctx.apiKeyId) return;
  const signals: { kind: "stock" | "season"; words: string[]; data: Partial<Onsite> }[] = [];
  for (const d of out) {
    if (d.kind !== "stock" || d.level !== "low" || d.available === 0) continue;
    signals.push({ kind: "stock", words: [d.product, d.handle], data: { product: d.product, handle: d.handle, available: d.available, record: d.record, ontologyId: d.ontologyId } });
  }
  await detectSoldOut(ctx, o, out).catch((e) => log.warn("[onsite] 卖完提醒检测失败", { err: e instanceof Error ? e.message : String(e) }));
  // 季节主题刚开始（背景信息模板 season_theme；用户照模板建的同名类型也算）
  const { rowsOf } = await import("../ontology/context/retrieve.ts");
  const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  for (const t of rt.types.values()) {
    const c = t.context;
    if (!c || (c.template !== "season_theme" && t.name !== "season_theme") || !c.time) continue;
    for (const r of (await rowsOf(ctx, rt, t).catch(() => ({ rows: [] as Record<string, unknown>[] }))).rows) {
      const from = String(r[c.time.from] ?? "").slice(0, 10);
      const to = c.time.to ? String(r[c.time.to] ?? "").slice(0, 10) : "";
      if (!from || from > today || from < addDays(today, -(SEASON_FRESH_DAYS - 1)) || (to && to < today)) continue;
      const theme = String(r.theme ?? r[t.titleProperty ?? "theme"] ?? "").trim();
      if (!theme) continue;
      const categories = String(r.categories ?? "").trim();
      const words = [...categories.split(/[、,，/／;；\s]+/), ...String(r.keywords ?? "").split(/[、,，/／;；\s]+/)].filter(Boolean);
      signals.push({ kind: "season", words, data: { theme, season: r.season ? String(r.season) : null, categories: categories || null, from, record: t.title || t.name, ontologyId: t.ontologyId } });
    }
  }
  if (!signals.length) return;
  const pages = await livePages(ctx);
  const used = new Set<string>();
  let n = 0;
  for (const s of signals) {
    if (n >= ONSITE_PROPOSALS_MAX) break;
    const page = pages.find((p) => !used.has(p.id) && matches(p.subjects, s.words));
    if (!page) continue;
    used.add(page.id);
    n++;
    out.push({ kind: "onsite", signal: s.kind, ontologyId: s.data.ontologyId ?? "", page: { id: page.id, name: page.name }, persona: page.persona, segment: page.segment, form: "popup", record: s.data.record ?? "", at: o.now, ...s.data } as Onsite);
  }
}

/**
 * 卖完提醒：按 stock 方案卡建的站内触达还在投，这次库存检测说那件商品缺货（level out / 可售 0）→ 出一张 sold_out（这个人能编辑那条才出）。
 */
async function detectSoldOut(ctx: Context, o: { now: number }, out: TodayData[]): Promise<void> {
  const soldOut = new Map<string, Extract<TodayData, { kind: "stock" }>>();
  for (const d of out) if (d.kind === "stock" && (d.level === "out" || d.available === 0)) soldOut.set(d.handle, d);
  if (!soldOut.size) return;
  const ws = ctx.workspaceId;
  const rows = (await repo(OnsiteMessages).find({ where: { workspaceId: ws, status: In(SHOWING), origin: Not(IsNull()) }, select: { id: true, origin: true, pageRefs: true, form: true } })).flatMap((r) => {
    const og = jsonOfRow<OnsiteOrigin | null>(r.origin, null);
    const s = og?.kind === "today_proposal" && og.signal === "stock" && og.handle ? soldOut.get(og.handle) : undefined;
    return s ? [{ r, s }] : [];
  });
  if (!rows.length) return;
  const pageIds = rows.flatMap((x) => jsonOfRow<string[]>(x.r.pageRefs, []).slice(0, 1));
  const assets = await repo(Assets).find({ where: { id: In([...rows.map((x) => x.r.id), ...pageIds]), workspaceId: ws, deletedAt: IsNull() }, select: { id: true, kind: true, ownerId: true, visibility: true, summary: true, name: true } });
  const { permissionsOf, atLeast } = await import("../assets/acl.ts");
  const perms = await permissionsOf({ ...ctx, trusted: false }, assets as never);
  const names = new Map(assets.map((a) => [a.id, a.name]));
  for (const { r, s } of rows) {
    if (!atLeast(perms.get(r.id) ?? "none", "edit")) continue;
    const pid = jsonOfRow<string[]>(r.pageRefs, [])[0] ?? "";
    out.push({ kind: "onsite", signal: "sold_out", ontologyId: s.ontologyId, page: { id: pid, name: names.get(pid) ?? pid }, persona: null, segment: null, form: (r as Pick<OnsiteMessageRow, "form">).form === "sticky_bar" ? "sticky_bar" : "popup", product: s.product, handle: s.handle, available: s.available, onsite: { id: r.id, name: names.get(r.id) ?? r.id }, record: s.record, at: o.now });
  }
}

/** 从「今天」里条件拿掉这张卡（items 还是读到的那一份；并发时重读再来，最多 3 次）；卡不在了返回 null */
async function takeCard(ctx: Context, key: string): Promise<TodayItem | null> {
  for (let i = 0; i < 3; i++) {
    const row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
    const items = jsonOfRow<TodayItem[]>(row?.items, []);
    const item = items.find((x) => x.key === key && x.kind === "onsite" && (x.data as Onsite).signal !== "sold_out");
    if (!row || !item) return null;
    const r = await repo(HomeToday)
      .createQueryBuilder()
      .update()
      .set({ items: JSON.stringify(items.filter((x) => x.key !== key)) })
      .where(`"workspaceId" = :ws AND "userId" = :u AND items = :old`, { ws: ctx.workspaceId, u: ctx.userId, old: row.items })
      .execute();
    if (r.affected) return item;
  }
  return null;
}

/** 建草稿失败：把卡放回去（还没被重算掉、还不在时；尽力而为） */
async function putBack(ctx: Context, item: TodayItem): Promise<void> {
  const row = await repo(HomeToday).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  const items = jsonOfRow<TodayItem[]>(row?.items, []);
  if (!row || items.some((x) => x.key === item.key)) return;
  await repo(HomeToday)
    .createQueryBuilder()
    .update()
    .set({ items: JSON.stringify([...items, item]) })
    .where(`"workspaceId" = :ws AND "userId" = :u AND items = :old`, { ws: ctx.workspaceId, u: ctx.userId, old: row.items })
    .execute();
}

/**
 * 「生成草稿」（POST /onsite-messages/proposals/draft { key }）：编辑者以上。先条件写把这张卡从「今天」拿掉（拿到了才建：两次点击只建一条），
 * 按卡建草稿（起点：画像 / 一句话，投到那个页面；失败把卡放回去）、记下 origin，再让 AI 生成（失败草稿照样留着：编辑页里能重试）。
 * 卡不在了（过期、被重算掉、已经建过）404 onsite_proposal_gone。拿掉不算「忽略」，不影响这一类的出现频率。
 */
export async function draftFromProposal(ctx: Context, key: string, ui: Locale): Promise<{ id: string; generated: boolean }> {
  if (ctx.role === "viewer" || ctx.role === "member" || ctx.apiKeyId) fail(404, "这张方案卡已经不在「今天」里了：刷新首页看看", undefined, { code: "onsite_proposal_gone" });
  const item = await takeCard(ctx, key);
  if (!item) fail(404, "这张方案卡已经不在「今天」里了：刷新首页看看", undefined, { code: "onsite_proposal_gone" });
  const d = item!.data as Onsite;
  const v = todayView(item!, { tr: (s, p) => translate(ui, s, p), locale: ui, now: Date.now() });
  const brief = `${v.title}。${v.detail}`.slice(0, 1000);
  const { createOnsiteDraft } = await import("./service.ts");
  let view: Awaited<ReturnType<typeof createOnsiteDraft>>;
  try {
    view = await createOnsiteDraft(ctx, { start: d.persona ? "persona" : "sentence", ...(d.persona ? { ref: d.persona } : {}), brief, target: { pageId: d.page.id }, form: d.form }, ui);
  } catch (e) {
    await putBack(ctx, item!).catch(() => undefined);
    throw e;
  }
  const origin: OnsiteOrigin = { kind: "today_proposal", signal: d.signal === "season" ? "season" : "stock", key, product: d.product ?? null, handle: d.handle ?? null, ontologyId: d.ontologyId };
  await repo(OnsiteMessages).update({ id: view.id, workspaceId: ctx.workspaceId }, { origin: JSON.stringify(origin) });
  await audit(ctx, "onsite_message.from_proposal", view.id, { key, signal: d.signal, page: d.page.id }).catch(() => undefined);
  let generated = false;
  try {
    const { generateOnsiteDraft } = await import("./generate.ts");
    await generateOnsiteDraft(ctx, view.id, { baseRev: view.creativeRev, brief }, ui);
    generated = true;
  } catch (e) {
    log.warn("[onsite] 方案卡的草稿没生成成文案（草稿已建，可在编辑页重试）", { id: view.id, err: e instanceof Error ? e.message : String(e) });
  }
  return { id: view.id, generated };
}
