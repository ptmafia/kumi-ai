// 操作审计的读取视图（docs/superpowers/reviews/2026-10-07-ja-design-review.md 第 5 条）：
//   - 给条目补上人能看懂的名字：操作人（成员 / API Key）、操作对象（资产、成员、邀请、API Key、商店上架），按批查，一页最多几条查询；
//   - CSV 导出：与列表同样的筛选，UTF-8 带 BOM（Excel 直接打开不乱码），最多 50,000 行。
import { In } from "typeorm";
import { repo } from "./db/data-source.ts";
import { ApiKeys, Assets, Invites, StoreListings, Users } from "./db/entities.ts";
import { auditEntries, type Context } from "./store";
import { permissionsOf } from "./assets/acl";
import { auditActionSource, type AuditFilter } from "../shared/audit.ts";
import { translate, type Locale } from "../shared/i18n/index.ts";

type Entry = Awaited<ReturnType<typeof auditEntries>>["entries"][number];
/** targetAvailable：对象是资产且还在（没进回收站、没被删）——界面据此决定能不能点开 */
export type DescribedEntry = Entry & { actorName: string | null; targetName: string | null; targetKind: string | null; targetAvailable: boolean; targetHidden?: boolean; targetPrivate?: boolean };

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
  return null;
};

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
  return entries.map((e) => {
    const d = (e.detail ?? {}) as Record<string, unknown>;
    const actorName = e.userId.startsWith(API_KEY_ACTOR) ? (keyName.get(e.userId.slice(API_KEY_ACTOR.length)) ?? null) : (userName.get(e.userId) ?? null);
    let targetName: string | null = null;
    let targetKind: string | null = null;
    let targetAvailable = false;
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
      targetName = row?.name ?? (typeof d.name === "string" ? d.name : null);
      targetKind = row?.kind ?? (typeof d.kind === "string" ? d.kind : null);
    } else if (MEMBER_TARGET.has(e.action)) targetName = userName.get(e.target) ?? null;
    else if (e.action.startsWith("member.invite")) targetName = inviteEmail.get(e.target) ?? (typeof d.email === "string" ? d.email : null);
    else if (e.action.startsWith("apikey.")) targetName = keyName.get(e.target) ?? (typeof d.name === "string" ? d.name : null);
    else if (e.action.startsWith("store.")) targetName = listingName.get(e.target) ?? null;
    else if (e.action.startsWith("app.") && e.target.startsWith("store:")) targetName = listingName.get(e.target.slice(6)) ?? null;
    return { ...e, actorName, targetName, targetKind, targetAvailable };
  });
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
