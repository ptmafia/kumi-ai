// 操作审计的读取视图（docs/superpowers/reviews/2026-10-07-ja-design-review.md 第 5 条）：
//   - 给条目补上人能看懂的名字：操作人（成员 / API Key）、操作对象（资产、成员、邀请、API Key、商店上架），按批查，一页最多几条查询；
//   - CSV 导出：与列表同样的筛选，UTF-8 带 BOM（Excel 直接打开不乱码），最多 50,000 行。
import { hydrateDetailRow } from "./assets/repo";
import { In } from "typeorm";
import { repo } from "./db/data-source.ts";
import { ApiKeys, AssetOntologies, Assets, Invites, OntoObjects, OntoRules, StoreListings, Users } from "./db/entities.ts";
import { auditEntries, type Context } from "./store";
import { permissionsOf } from "./assets/acl";
import { auditActionSource, type AuditFilter } from "../shared/audit.ts";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { parseStoredDef } from "../shared/ontology/upgrade.ts";
import { maskedTitle } from "../shared/ontology/pii.ts";
import type { PropertyDef } from "../shared/ontology/types.ts";

type Entry = Awaited<ReturnType<typeof auditEntries>>["entries"][number];
/**
 * targetAvailable：对象还在（没进回收站、没被删）、看得到——界面据此决定能不能点开。
 * targetId：点开时用的资产 id（运行记录的对象是它所在的会话），没有就用 target。
 * 自动规则（targetKind ontology_rule）、本体对象（ontology_object）不是资产：名字按所在本体的查看权限给（界面扫描 I5：以前直接显示 rule_… 与对象编号）；
 * 对象另给类型标题（targetType）与所在本体（targetOntology），界面据此打开对象。
 */
export type DescribedEntry = Entry & {
  actorName: string | null;
  targetName: string | null;
  targetKind: string | null;
  targetAvailable: boolean;
  targetHidden?: boolean;
  targetPrivate?: boolean;
  targetId?: string;
  targetType?: { name: string; title: string };
  targetOntology?: { id: string; layer: "core" | "scenario" };
};

const API_KEY_ACTOR = "api-key:";
const assetIdOf = (e: Entry): string | null => {
  if (e.action.startsWith("asset.") || e.action.startsWith("resource.") || e.action.startsWith("mcp.authorize.")) return e.target || null;
  // 评估集、评估报告是资产；修改自动评估的对象是 Agent（也是资产）
  if (e.action.startsWith("eval.set.") || e.action === "eval.report.save" || e.action === "eval.policy") return e.target || null;
  if (e.action.startsWith("app.") && e.target.startsWith("res:")) return e.target.slice(4);
  // 系统集成的授权、凭据、调用：对象是集成（资产）；开始做应用：对象是构建会话（资产）。补名字，不露出内部 ID（K-19）
  if (e.action.startsWith("integration.") || e.action === "app.build.start") return e.target || null;
  // 本体（公共本体、场景）的发布、回滚、设置、场景的增改删：对象是本体资产（对象、关系的写入对象是对象，不在这里）
  if (e.action.startsWith("ontology.") && e.target.startsWith("ontology_")) return e.target;
  // 评审单、自动化本身是资产（界面扫描 I5）
  if ((e.action.startsWith("review.") && e.target.startsWith("review_")) || (e.action.startsWith("automation.") && e.target.startsWith("automation_"))) return e.target;
  // 运行记录（run.guard…）：对象是它所在的会话
  if (e.action.startsWith("run.") && typeof (e.detail as Record<string, unknown> | null)?.sessionId === "string") return (e.detail as { sessionId: string }).sessionId;
  // 其余对象长得像资产 id 的（Agent、会话、Kumi 助手设置、搭建、点名 Agent…）：一律按资产补名字、按权限给（界面扫描 I5：不露出 agent_… / session_…）
  if (ASSET_ID.test(e.target)) return e.target;
  return null;
};
/** 资产 id 的样子：类型前缀 + 32 位十六进制（会话 session_、Agent agent_、页面 / 文件 artifact_…）；确认卡 act_、运行 run_、成员 usr_ 等不是资产 */
const ASSET_ID = /^(?!act_|run_|rrun_|usr_|inv_|lnk_|rule_|evrun_|key_)[a-z]+_[0-9a-f]{32}$/;
/** 自动规则的条目（对象是 rule_…） */
const isRuleEntry = (e: Entry) => e.action.startsWith("ontology.rule.") && e.target.startsWith("rule_");
/** 本体对象的写入（对象是对象编号，detail 里记了所在本体与类型） */
const isObjectEntry = (e: Entry) => e.action.startsWith("ontology.object.") && typeof (e.detail as Record<string, unknown> | null)?.ontologyId === "string";

/**
 * 按批补名字。查不到（已彻底删除、已移出）时用条目自己记下的名字（detail.name / email），再查不到就是 null，界面显示 ID。
 * 资产名按查看者的权限：看不到的资产条目里记下的 detail 不返回；工作空间所有者看得到名称但打不开（targetPrivate，K-19），
 * 其他人连名称也不给（targetHidden）；已彻底删除的资产只有操作者本人与所有者能看到当时记下的名字。
 */
/** 对象是成员（用户 id）的动作 */
const MEMBER_TARGET = new Set(["member.remove", "member.join", "member.role", "member.owner.transfer", "user.email.verified", "user.email.change"]);

export async function describeAuditEntries(ctx: Context, entries: Entry[]): Promise<DescribedEntry[]> {
  const workspaceId = ctx.workspaceId;
  const userIds = new Set<string>();
  const keyIds = new Set<string>();
  const assetIds = new Set<string>();
  const inviteIds = new Set<string>();
  const listingIds = new Set<string>();
  const ruleIds = new Set<string>();
  const objectIds = new Set<string>();
  for (const e of entries) {
    if (e.userId.startsWith(API_KEY_ACTOR)) keyIds.add(e.userId.slice(API_KEY_ACTOR.length));
    else if (e.userId) userIds.add(e.userId);
    const a = assetIdOf(e);
    if (a) assetIds.add(a);
    else if (MEMBER_TARGET.has(e.action)) userIds.add(e.target);
    else if (e.action.startsWith("member.invite")) inviteIds.add(e.target);
    else if (e.action.startsWith("apikey.")) keyIds.add(e.target);
    else if (e.action.startsWith("store.")) listingIds.add(e.target);
    else if (e.action.startsWith("app.") && e.target.startsWith("store:")) listingIds.add(e.target.slice(6));
    else if (isRuleEntry(e)) ruleIds.add(e.target);
    else if (isObjectEntry(e)) objectIds.add(e.target);
  }
  const ids = (s: Set<string>) => [...s].filter(Boolean);
  const [users, keys, assets, invites, listings] = await Promise.all([
    userIds.size ? repo(Users).find({ where: { id: In(ids(userIds)) }, select: { id: true, name: true } }) : [],
    keyIds.size ? repo(ApiKeys).find({ where: { id: In(ids(keyIds)), workspaceId }, select: { id: true, name: true } }) : [],
    assetIds.size ? repo(Assets).find({ where: { id: In(ids(assetIds)), workspaceId }, select: { id: true, name: true, kind: true, deletedAt: true, ownerId: true, visibility: true, summary: true } }) : [],
    inviteIds.size ? repo(Invites).find({ where: { id: In(ids(inviteIds)), workspaceId }, select: { id: true, email: true } }) : [],
    listingIds.size ? repo(StoreListings).find({ where: { id: In(ids(listingIds)) }, select: { id: true, name: true } }) : [],
  ]);
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const keyName = new Map(keys.map((k) => [k.id, k.name]));
  const asset = new Map(assets.map((a) => [a.id, a]));
  const seeable = await permissionsOf(ctx, assets);
  const inviteEmail = new Map(invites.map((i) => [i.id, i.email]));
  const listingName = new Map(listings.map((l) => [l.id, l.name]));
  const onto = await describeOntologyTargets(ctx, entries, ids(ruleIds), ids(objectIds));
  return entries.map((e) => {
    const d = (e.detail ?? {}) as Record<string, unknown>;
    const actorName = e.userId.startsWith(API_KEY_ACTOR) ? (keyName.get(e.userId.slice(API_KEY_ACTOR.length)) ?? null) : (userName.get(e.userId) ?? null);
    let targetName: string | null = null;
    let targetKind: string | null = null;
    let targetAvailable = false;
    if (isRuleEntry(e) || isObjectEntry(e)) {
      const o = onto.get(e.id);
      const kind = isRuleEntry(e) ? "ontology_rule" : "ontology_object";
      // 看不到所在本体：与资产同一条规矩——工作空间所有者看得到名字（追溯要用）、打不开；其他人不给名字
      if (!o || !o.visible) {
        if (ctx.role === "owner") return { ...e, detail: {}, actorName, targetName: o?.name ?? (typeof d.title === "string" ? d.title : null), targetKind: kind, targetAvailable: false, targetPrivate: true, ...(o?.type ? { targetType: o.type } : {}) };
        return { ...e, detail: {}, actorName, targetName: null, targetKind: kind, targetAvailable: false, targetHidden: true };
      }
      return { ...e, actorName, targetName: o.name, targetKind: kind, targetAvailable: o.available, ...(o.type ? { targetType: o.type } : {}), ...(o.ontology ? { targetOntology: o.ontology } : {}) };
    }
    const a = assetIdOf(e);
    if (a) {
      const row = asset.get(a);
      const visible = row ? (seeable.get(row.id) ?? "none") !== "none" : e.userId === ctx.userId;
      if (!visible) {
        // 工作空间所有者：看得到名称（元数据，追溯需要），看不到内容——不给打开、不返回记下的细节（K-19）；其他人连名称也不给
        if (ctx.role === "owner") return { ...e, detail: {}, actorName, targetName: row?.name ?? (typeof d.name === "string" ? d.name : null), targetKind: row?.kind ?? (typeof d.kind === "string" ? d.kind : null), targetAvailable: false, targetPrivate: true };
        return { ...e, detail: {}, actorName, targetName: null, targetKind: row?.kind ?? null, targetAvailable: false, targetHidden: true };
      }
      targetAvailable = !!row && row.deletedAt == null;
      targetName = row?.name ?? (typeof d.name === "string" ? d.name : typeof d.title === "string" ? d.title : null);
      targetKind = row?.kind ?? (typeof d.kind === "string" ? d.kind : null);
      if (a !== e.target) return { ...e, actorName, targetName, targetKind, targetAvailable, targetId: a };
    } else if (MEMBER_TARGET.has(e.action)) targetName = userName.get(e.target) ?? null;
    else if (e.action.startsWith("member.invite")) targetName = inviteEmail.get(e.target) ?? (typeof d.email === "string" ? d.email : null);
    else if (e.action.startsWith("apikey.")) targetName = keyName.get(e.target) ?? (typeof d.name === "string" ? d.name : null);
    else if (e.action.startsWith("store.")) targetName = listingName.get(e.target) ?? null;
    else if (e.action.startsWith("app.") && e.target.startsWith("store:")) targetName = listingName.get(e.target.slice(6)) ?? null;
    return { ...e, actorName, targetName, targetKind, targetAvailable };
  });
}

/**
 * 自动规则与本体对象的名字（按批）：规则用标题，对象用所属类型的标题属性（已发布定义里的 titleProperty，查不到用对象的键）。
 * 权限跟着所在本体：看不到那个本体的人看不到名字。已删除的规则 / 对象用条目里记下的标题，不给打开。
 */
async function describeOntologyTargets(
  ctx: Context,
  entries: Entry[],
  ruleIds: string[],
  objectIds: string[],
): Promise<Map<string, { visible: boolean; available: boolean; name: string | null; type?: { name: string; title: string }; ontology?: { id: string; layer: "core" | "scenario" } }>> {
  const out = new Map<string, { visible: boolean; available: boolean; name: string | null; type?: { name: string; title: string }; ontology?: { id: string; layer: "core" | "scenario" } }>();
  if (!ruleIds.length && !objectIds.length) return out;
  const ws = ctx.workspaceId;
  const [rules, objects] = await Promise.all([
    ruleIds.length ? repo(OntoRules).find({ where: { id: In(ruleIds), workspaceId: ws }, select: { id: true, title: true, ontologyId: true } }) : [],
    objectIds.length ? repo(OntoObjects).find({ where: { id: In(objectIds), workspaceId: ws }, select: { id: true, ontologyId: true, type: true, key: true, value: true, deletedAt: true } }) : [],
  ]);
  const ruleOf = new Map(rules.map((r) => [r.id, r]));
  const objectOf = new Map(objects.map((o) => [o.id, o]));
  const ontologyIdOf = (e: Entry): string | null => {
    const d = (e.detail ?? {}) as Record<string, unknown>;
    if (isRuleEntry(e)) return ruleOf.get(e.target)?.ontologyId ?? (typeof d.ontologyId === "string" ? d.ontologyId : null);
    return objectOf.get(e.target)?.ontologyId ?? (typeof d.ontologyId === "string" ? d.ontologyId : null);
  };
  const ontologyIds = [...new Set(entries.map((e) => (isRuleEntry(e) || isObjectEntry(e) ? ontologyIdOf(e) : null)).filter((x): x is string => !!x))];
  const ontologies = ontologyIds.length ? await repo(Assets).find({ where: { id: In(ontologyIds), workspaceId: ws }, select: { id: true, name: true, kind: true, deletedAt: true, ownerId: true, visibility: true, summary: true, locatorId: true } }) : [];
  const perms = await permissionsOf(ctx, ontologies);
  const ontologyOf = new Map(ontologies.map((a) => [a.id, a]));
  // 对象的标题属性：所在本体已发布的定义（没发布过用草稿）里类型的 titleProperty 与标题
  const typeInfo = new Map<string, { titleProperty: string; title: string; properties: PropertyDef[]; primaryKey?: string[] }>();
  if (objects.length) {
    const locators = ontologies.filter((a) => objects.some((o) => o.ontologyId === a.id) && a.locatorId).map((a) => a.locatorId!);
    // 定义在对象存储里（draftSha / publishedSha），按 sha 取回
    const defs = locators.length
      ? await Promise.all((await repo(AssetOntologies).find({ where: { id: In(locators) }, select: { id: true, draftSha: true, publishedSha: true, settings: true } })).map((d) => hydrateDetailRow("ontology", ctx.workspaceId, d)))
      : [];
    for (const a of ontologies) {
      const row = defs.find((d) => d.id === a.locatorId);
      if (!row) continue;
      try {
        for (const ty of parseStoredDef(row.published ?? row.draft, row.settings).types) typeInfo.set(`${a.id}:${ty.name}`, { titleProperty: ty.titleProperty, title: ty.title || ty.name, properties: ty.properties, primaryKey: ty.primaryKey });
      } catch {
        /* 定义坏了：只用对象的键 */
      }
    }
  }
  const layerOf = (a: { summary?: unknown }): "core" | "scenario" => {
    let sum = a.summary;
    if (typeof sum === "string") {
      try {
        sum = JSON.parse(sum);
      } catch {
        sum = null;
      }
    }
    return (sum as { layer?: string } | null)?.layer === "core" ? "core" : "scenario";
  };
  for (const e of entries) {
    if (!isRuleEntry(e) && !isObjectEntry(e)) continue;
    const d = (e.detail ?? {}) as Record<string, unknown>;
    const oid = ontologyIdOf(e);
    const ont = oid ? ontologyOf.get(oid) : undefined;
    // 本体已彻底删除（查不到行）时没有权限可比：只有操作者本人算看得到（与资产一致），所有者在上面按「非公开」给名字
    const visible = ont ? (perms.get(ont.id) ?? "none") !== "none" : e.userId === ctx.userId;
    const ontology = ont ? { id: ont.id, layer: layerOf(ont) } : undefined;
    if (isRuleEntry(e)) {
      const r = ruleOf.get(e.target);
      out.set(e.id, { visible, available: !!r && !!ont && ont.deletedAt == null, name: r?.title ?? (typeof d.title === "string" ? d.title : null), ...(ontology ? { ontology } : {}) });
      continue;
    }
    const o = objectOf.get(e.target);
    const typeName = o?.type ?? (typeof d.type === "string" ? d.type : "");
    const info = oid ? typeInfo.get(`${oid}:${typeName}`) : undefined;
    let value: Record<string, unknown> = {};
    try {
      value = o?.value ? (JSON.parse(o.value) as Record<string, unknown>) : {};
    } catch {
      /* 值坏了：用键 */
    }
    // 标题属性 / 主键是个人信息时打码（与 target.ts recordOf 同一规则，安全审计 P-1 复核：审计页以前直接显示原值）
    const title = info && o ? maskedTitle(info, value, o.key) : (o?.key ?? (typeof d.title === "string" ? d.title : null));
    out.set(e.id, {
      visible,
      available: !!o && o.deletedAt == null && !!ont && ont.deletedAt == null,
      name: title,
      ...(typeName ? { type: { name: typeName, title: info?.title ?? typeName } } : {}),
      ...(ontology ? { ontology } : {}),
    });
  }
  return out;
}

/** 查询串 → 筛选条件；非法值忽略（不报错，等于不筛） */
export function auditFilterFrom(q: URLSearchParams): AuditFilter {
  const num = (k: string) => {
    const v = Number(q.get(k));
    return Number.isFinite(v) && v > 0 ? v : undefined;
  };
  const str = (k: string) => {
    const v = (q.get(k) ?? "").trim();
    return v && v.length <= 200 ? v : undefined;
  };
  return { from: num("from"), to: num("to"), actor: str("actor"), action: str("action") };
}

export const AUDIT_EXPORT_MAX = 50_000;
const CSV_BATCH = 1000;

export const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : String(v);
  // 以 = + - @ 开头的单元格在 Excel 里会被当公式执行（CSV 注入）：前面加单引号
  // 全角的 ＝＋－＠ 在日文 Excel 里同样可能被当公式
  if (/^[=+\-@\t\r＝＋－＠]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** 时间按导出者的时区写成 2026/10/07 16:25:03（tz 不认识时用 UTC） */
export function auditTimeFormatter(tz: string | null): (ms: number) => string {
  let zone = "UTC";
  try {
    if (tz) {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      zone = tz;
    }
  } catch {
    zone = "UTC";
  }
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  return (ms) => {
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return `${p.year}/${p.month}/${p.day} ${p.hour}:${p.minute}:${p.second}`;
  };
}

/**
 * 逐批生成 CSV 文本块（第一块带 BOM 和表头）。最多 AUDIT_EXPORT_MAX 行；超出时最后一行写明已截断。
 * 只有工作空间所有者能调（auditEntries 里 requireOwner）。
 */
export async function* auditCsv(ctx: Context, filter: AuditFilter, lang: Locale, tz: string | null): AsyncGenerator<string> {
  const time = auditTimeFormatter(tz);
  const header = [
    translate(lang, "时间"),
    translate(lang, "操作人"),
    translate(lang, "操作人 ID"),
    translate(lang, "操作"),
    translate(lang, "操作代码"),
    translate(lang, "对象"),
    translate(lang, "对象 ID"),
    translate(lang, "详情"),
  ];
  // 先查第一批再写表头：没有权限时 auditEntries 直接抛 403，调用方还没发响应头
  let before = 0;
  let written = 0;
  let first = true;
  for (;;) {
    const page = await auditEntries(ctx, Math.min(CSV_BATCH, AUDIT_EXPORT_MAX - written), before, filter);
    const rows = await describeAuditEntries(ctx, page.entries);
    let chunk = first ? "﻿" + header.map(csvCell).join(",") + "\r\n" : "";
    first = false;
    for (const e of rows) {
      const source = auditActionSource(e.action, e.detail);
      chunk +=
        [
          time(e.createdAt),
          e.actorName ?? "",
          e.userId,
          source ? translate(lang, source) : e.action,
          e.action,
          e.targetName ?? "",
          e.target,
          JSON.stringify(e.detail ?? {}),
        ]
          .map(csvCell)
          .join(",") + "\r\n";
    }
    written += rows.length;
    yield chunk;
    if (rows.length < CSV_BATCH || written >= AUDIT_EXPORT_MAX) {
      if (written >= AUDIT_EXPORT_MAX && rows.length) {
        const more = await auditEntries(ctx, 1, rows[rows.length - 1].seq, filter);
        if (more.entries.length) yield csvCell(translate(lang, "已达到导出上限 {n} 行，请缩小时间范围后分批导出", { n: AUDIT_EXPORT_MAX })) + "\r\n";
      }
      return;
    }
    before = rows[rows.length - 1].seq;
  }
}
