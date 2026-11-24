/**
 * 站内触达的列表与各处入口要的数（计划 2026-11-22-ptengine-native Task 30；设计 §9.4、§9.15；静态稿 p5-01 / p5-02 / p5-07）。契约见 shared/onsite/api.ts「资产库列表…」一节。
 *
 * - listOnsite：资产库「站内触达」专用列、落地页「优化」页签与发布页状态条小标签（pageId）、本体人群抽屉（segment）、档案详情一行计数（profileId）共用。
 *   看得到的全部（listAssets 按每条自己的可见范围），按更新时间倒序。站内触达受 Ptengine 档案的可投放数量限制，一个工作空间是几十到几百条，不分页。
 * - onsiteProfiles：看得到的档案 + 连接状态 + 套餐能不能建站内触达（读套餐走 10 分钟的缓存，读不到算 unknown，不拦）——列表横幅、新建对话框选档案用。
 * - 「近 7 天」三项不在列表里：界面单独取（列表先出来），来自本体「触达日成绩」与 Kumi 答卷（Task 31 report.ts onsiteStats）。
 * - personaOptions：新建对话框「从企划画像」：最近更新的 20 份企划里的画像（可按企划名 / 画像名搜），带 JTBD 一句与是否已关联人群。
 * - duplicateOnsite：复制为新草稿（同人群、规则、投放页面、创意；名字加「副本」）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { LandingPages, OnsiteMessages, OntoObjects, Users, type OnsiteMessageRow } from "../db/entities.ts";
import { audit, fail, transaction, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { ONSITE_KIND, audienceForDisplay, jsonOfRow, type OnsiteForm, type OnsiteStatus } from "../../shared/onsite/schema.ts";
import { parseRules } from "../../shared/onsite/rules.ts";
import type { OnsiteListItem, OnsiteListResult, OnsitePersonaOption, OnsitePersonaOptions, OnsiteProfilesResult, OnsiteProfileState, OnsiteView } from "../../shared/onsite/api.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

export type OnsiteListFilter = { profileId?: string; status?: string; pageId?: string; segment?: string };

/** 状态筛选：busy = 正在对外写（发布中 / 更新投放中） */
const STATUS_GROUPS: Record<string, OnsiteStatus[]> = { draft: ["draft"], scheduled: ["scheduled"], live: ["live"], stopped: ["stopped"], busy: ["publishing", "updating"] };

/** 人群用到的本体人群对象（本体人群，或画像关联的） */
function segmentOidOf(raw: string): string | null {
  const a = audienceForDisplay(raw);
  if (a.source === "segment") return a.segment.oid;
  if (a.source === "persona") return a.segment?.oid ?? null;
  return null;
}

export async function listOnsite(ctx: Context, f: OnsiteListFilter, ui: Locale): Promise<OnsiteListResult> {
  const { listAssets } = await import("../assets/repo.ts");
  const assets = await listAssets(asUser(ctx), { kinds: [ONSITE_KIND] });
  if (!assets.length) return { items: [] };
  const byId = new Map(assets.map((a) => [a.id, a]));
  let rows = await repo(OnsiteMessages).find({ where: { workspaceId: ctx.workspaceId, id: In([...byId.keys()]) } });
  const statuses = f.status ? STATUS_GROUPS[f.status] : null;
  if (f.status && !statuses) fail(400, "状态筛选不对", undefined, { code: "onsite_bad_filter" });
  rows = rows.filter(
    (r) =>
      (!f.profileId || r.profileAssetId === f.profileId) &&
      (!statuses || statuses.includes(r.status as OnsiteStatus)) &&
      (!f.pageId || jsonOfRow<string[]>(r.pageRefs, []).includes(f.pageId)) &&
      (!f.segment || segmentOidOf(r.audience) === f.segment),
  );
  if (!rows.length) return { items: [] };

  // 一次取齐：页面（名字只给看得到的人）、人群对象名、档案名、建的人
  const pageIds = [...new Set(rows.flatMap((r) => jsonOfRow<string[]>(r.pageRefs, [])))];
  const visiblePages = pageIds.length ? new Map((await listAssets(asUser(ctx), { ids: pageIds, kinds: ["landing_page"] })).map((a) => [a.id, a.name])) : new Map<string, string>();
  const pageRows = pageIds.length ? await repo(LandingPages).find({ where: { workspaceId: ctx.workspaceId, id: In(pageIds) }, select: { id: true, publishedVersion: true, publishedUrl: true, domainId: true } }) : [];
  const urlOf = new Map(pageRows.map((p) => [p.id, p.publishedVersion && p.domainId && p.publishedUrl ? p.publishedUrl : null]));
  const segOids = [...new Set(rows.map((r) => segmentOidOf(r.audience)).filter((x): x is string => !!x))];
  const segRows = segOids.length ? await repo(OntoObjects).find({ where: { workspaceId: ctx.workspaceId, id: In(segOids) }, select: { id: true, value: true, deletedAt: true } }) : [];
  const segName = new Map(segRows.filter((o) => !o.deletedAt).map((o) => [o.id, String(jsonOfRow<Record<string, unknown>>(o.value, {}).name ?? "") || null]));
  const profIds = [...new Set(rows.map((r) => r.profileAssetId))];
  const visibleProfiles = new Map((await listAssets(asUser(ctx), { ids: profIds, kinds: ["ptengine_profile"] })).map((a) => [a.id, a.name]));
  const userIds = [...new Set(rows.map((r) => r.createdBy).filter(Boolean))];
  const users = userIds.length ? new Map((await repo(Users).find({ where: { id: In(userIds) }, select: { id: true, name: true } })).map((u) => [u.id, u.name])) : new Map<string, string>();
  const { progressOf } = await import("./publish.ts");

  const items: OnsiteListItem[] = rows.map((r) => {
    const a = byId.get(r.id)!;
    const oid = segmentOidOf(r.audience);
    const p = progressOf(r, ui);
    const e = jsonOfRow<{ code?: string; message?: string; params?: Record<string, string | number> } | null>(r.error, null);
    return {
      id: r.id,
      name: a.name,
      form: r.form as OnsiteForm,
      status: r.status as OnsiteStatus,
      permission: a.permission === "none" ? "view" : (a.permission as OnsiteListItem["permission"]),
      rules: parseRules(r.rules),
      audience: audienceForDisplay(r.audience),
      segmentName: oid ? (segName.get(oid) ?? null) : null,
      pages: jsonOfRow<string[]>(r.pageRefs, []).map((id) => ({ id, name: visiblePages.get(id) ?? null, url: visiblePages.has(id) ? (urlOf.get(id) ?? null) : null })),
      siteUrl: r.siteUrl,
      profile: { id: r.profileAssetId, name: visibleProfiles.get(r.profileAssetId) ?? null },
      createdBy: { id: r.createdBy, name: users.get(r.createdBy) ?? null },
      updatedAt: Math.max(Number(r.updatedAt), Number(a.updatedAt)),
      publishedAt: r.publishedAt == null ? null : Number(r.publishedAt),
      stoppedAt: r.stoppedAt == null ? null : Number(r.stoppedAt),
      progress: p ? { action: p.action, running: p.running, failed: !!p.failed } : null,
      drift: !!r.drift,
      error: e && typeof e.code === "string" ? { code: e.code, message: e.message ? translate(ui, msg(e.message), e.params) : e.code } : null,
    };
  });
  items.sort((x, y) => y.updatedAt - x.updatedAt || x.id.localeCompare(y.id));
  return { items };
}

/** 看得到的档案：连接状态、套餐能不能建站内触达（读不到 unknown：不拦，前提检查发布前会再读） */
export async function onsiteProfiles(ctx: Context): Promise<OnsiteProfilesResult> {
  const { visibleProfiles, ptengineAppUrl } = await import("../integrations/ptengine/profiles.ts");
  const { ptxPackageOf, canCreateCampaign } = await import("../integrations/ptengine/package.ts");
  const list = await visibleProfiles(asUser(ctx));
  const owners = new Map((await repo(Users).find({ where: { id: In([...new Set(list.map((p) => p.asset.ownerId))]) }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const items = await Promise.all(
    list.map(async (p): Promise<OnsiteProfileState> => {
      const connected = p.row.status === "connected" && !!p.row.secret;
      const manage = p.asset.permission === "manage" && !ctx.apiKeyId;
      let plan: OnsiteProfileState["plan"] = "unknown";
      if (connected) {
        const read = await ptxPackageOf(ctx, p).catch(() => null);
        if (read?.state === "read") plan = canCreateCampaign(read.pkg) ? "ok" : "excluded";
        else if (read?.state === "legacy_unknown") plan = "ok";
      }
      return { id: p.asset.id, name: p.asset.name, sid: p.row.sid, status: connected ? "ok" : "reconnect", canReconnect: manage, contact: manage ? null : (owners.get(p.asset.ownerId) ?? null), plan, ptengineUrl: ptengineAppUrl(p.row.sid) };
    }),
  );
  const editor = ctx.role === "owner" || ctx.role === "editor";
  return { items, canCreate: editor };
}

const PERSONA_PLANS = 20;

/** 新建对话框「从企划画像」的选项：最近更新的企划里的画像（q 按企划名 / 画像名过滤，先取再读） */
export async function personaOptions(ctx: Context, q: string): Promise<OnsitePersonaOptions> {
  const { listAssets } = await import("../assets/repo.ts");
  const { loadPlan } = await import("../plans/service.ts");
  const plans = (await listAssets(asUser(ctx), { kinds: ["plan"] })).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt));
  const needle = q.trim().toLowerCase();
  const items: OnsitePersonaOption[] = [];
  let read = 0;
  let more = false;
  for (const a of plans) {
    if (read >= PERSONA_PLANS) {
      more = true;
      break;
    }
    const planHit = !needle || a.name.toLowerCase().includes(needle);
    const plan = await loadPlan(ctx, a.id, "view").catch(() => null);
    if (!plan) continue;
    const personas = plan.draft.messaging.personas.filter((p) => planHit || p.name.toLowerCase().includes(needle));
    if (!personas.length) continue;
    read++;
    for (const p of personas) {
      const job = p.analysis.find((x) => x.key === "situation");
      const linked = (plan.draft.personaAudiences ?? []).find((x) => x.persona === p.name);
      items.push({ planId: a.id, planName: a.name, persona: p.name, job: (job?.point || job?.details || "").replace(/\s+/g, " ").trim().slice(0, 140) || null, linked: linked ? { name: linked.name, segment: linked.segment } : null });
    }
  }
  return { items, more };
}

/** 复制为新草稿（POST /onsite-messages/:id/duplicate）：读 = 对原条 view；建 = 编辑者以上。人群、规则、投放页面、检测结论与创意一起带过去 */
export async function duplicateOnsite(ctx: Context, id: string, ui: Locale): Promise<OnsiteView> {
  const S = await import("./service.ts");
  const { asset, row } = await S.loadOnsite(ctx, id, "view");
  const pages = jsonOfRow<string[]>(row.pageRefs, []);
  const start = row.start === "persona" || row.start === "segment" ? "sentence" : (row.start as "sentence");
  const d = await S.prepareOnsiteDraft(
    ctx,
    { start, brief: row.brief || asset.name, target: pages.length ? { pageId: pages[0]! } : { url: row.siteUrl! }, profileId: row.profileAssetId, form: row.form as OnsiteForm, name: translate(ui, msg("{name}（副本）"), { name: asset.name }).slice(0, 200) },
    ui,
  );
  const copy: Omit<OnsiteMessageRow, "id" | "workspaceId"> = { ...d.row, start: row.start, brief: row.brief, audience: row.audience, personaRef: row.personaRef, pageRefs: row.pageRefs, siteUrl: row.siteUrl, siteCheck: row.siteCheck, siteCheckedAt: row.siteCheckedAt, rules: row.rules };
  let newId = "";
  await transaction(async () => {
    newId = await S.insertOnsiteDraft(ctx, { ...d, row: copy });
  });
  if (row.creativeRev > 0) {
    const { loadCreative, writeCreative } = await import("./creative.ts");
    const cur = await loadCreative(ctx, id, "view", ui);
    await writeCreative(ctx, newId, 0, cur.doc, { label: translate(ui, msg("复制自「{name}」"), { name: asset.name }), source: "user" });
  }
  await audit(ctx, "onsite_message.duplicate", newId, { from: id }).catch(() => undefined);
  return S.onsiteView(ctx, newId, ui);
}
