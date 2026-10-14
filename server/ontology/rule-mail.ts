// 自动规则的每日汇总邮件（本体 P1 设计 §4.3「邮件」、计划 N5）：每个工作空间一个定时任务 ontology_mail_digest，
// 每天 18:00（工作空间时区 = 公共本体的时区，没有公共本体用 UTC）把当天发给每个人的 ontology_rule 通知汇总成一封邮件。
// 每人可以关（memberships.ruleMail = 0，账户菜单里的开关）；部署没配邮件服务时不建这个任务（已有的任务下一次运行时自己删掉）。
import { In, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Memberships, Notifications, Users, Workspaces } from "../db/entities.ts";
import { mailConfigured, sendNoticeMail } from "../mail.ts";
import { msg, translate, type Locale, LOCALES } from "../../shared/i18n/index.ts";
import type { RuleNoticeData } from "../../shared/ontology/rules.ts";
import { ensureJob, registerJobKind } from "../engine/scheduler.ts";
import { coreRow, ontologyData } from "./defs.ts";
import { getAsset } from "../assets/repo";
import { nextCheckAt, setDigestEnsurer } from "./rules.ts";

export const DIGEST_JOB = "ontology_mail_digest";
const DIGEST_KEY = "digest";
export const DIGEST_AT = "18:00";
const DAY_MS = 86_400_000;
/** 一封邮件里最多列几条提醒 */
const DIGEST_MAX = 50;
const NAMES_MAX = 5;

export async function workspaceTz(workspaceId: string): Promise<string> {
  const row = await coreRow({ workspaceId });
  if (!row || row.deletedAt) return "UTC";
  try {
    const a = await getAsset({ workspaceId, userId: "system", role: "owner", system: true }, row.id, { kinds: ["ontology"] });
    return ontologyData(a).settings?.timezone || "UTC";
  } catch {
    return "UTC";
  }
}

/** 建规则时调用：配了邮件服务就确保这个工作空间有汇总任务（每天 18:00） */
export async function ensureDigestJob(workspaceId: string, now: number): Promise<void> {
  if (!mailConfigured()) return;
  await ensureJob(workspaceId, DIGEST_JOB, DIGEST_KEY, nextCheckAt(`daily@${DIGEST_AT}`, await workspaceTz(workspaceId), now));
}
setDigestEnsurer(ensureDigestJob);

const localeOf = (l: string | null | undefined): Locale => ((LOCALES as readonly string[]).includes(String(l)) ? (l as Locale) : "zh");

/** 一条提醒的一行：「ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B」 */
export function digestLine(d: RuleNoticeData, locale: Locale): string {
  const sep = locale === "en" ? ", " : "、";
  const names = (d.items ?? []).slice(0, NAMES_MAX).map((x) => x.title).filter(Boolean).join(sep);
  const more = d.count > Math.min(NAMES_MAX, d.items?.length ?? 0);
  const list = more ? translate(locale, msg("{names} 等"), { names }) : names;
  return d.typeTitle ? translate(locale, msg("{title} · {n} 个{type}：{names}"), { title: d.title, n: d.count, type: d.typeTitle, names: list }) : translate(locale, msg("{title}：{names}"), { title: d.title, names: list });
}

/**
 * 发一次汇总：since（墙上时间）之后发给每个人的 ontology_rule 通知，每人一封。返回发出的封数。
 * 只发给 ruleMail = 1 的成员；没有提醒的人不发。
 */
export async function sendDigest(workspaceId: string, since: number): Promise<{ sent: number; users: string[] }> {
  if (!mailConfigured()) return { sent: 0, users: [] };
  const members = await repo(Memberships).find({ where: { workspaceId } });
  const on = members.filter((m) => (m.ruleMail ?? 1) !== 0).map((m) => m.userId);
  if (!on.length) return { sent: 0, users: [] };
  const rows = await repo(Notifications).find({ where: { workspaceId, kind: "ontology_rule", userId: In(on), createdAt: MoreThan(since) }, order: { createdAt: "ASC" } });
  const byUser = new Map<string, RuleNoticeData[]>();
  for (const r of rows) {
    try {
      byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), JSON.parse(r.data) as RuleNoticeData]);
    } catch {
      // 坏数据跳过
    }
  }
  if (!byUser.size) return { sent: 0, users: [] };
  const users = new Map((await repo(Users).find({ where: { id: In([...byUser.keys()]) } })).map((u) => [u.id, u]));
  const ws = await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } });
  const base = String(process.env.KUMI_PUBLIC_URL ?? "").replace(/\/+$/, "");
  const sentTo: string[] = [];
  for (const [userId, list] of byUser) {
    const u = users.get(userId);
    if (!u?.email) continue;
    const locale = localeOf(u.locale);
    const tr = (s: string, p?: Record<string, string | number>) => translate(locale, s, p);
    const lines = list.slice(0, DIGEST_MAX).map((d) => `• ${digestLine(d, locale)}`);
    if (list.length > DIGEST_MAX) lines.push(tr(msg("还有 {n} 条，在 Kumi 的通知里看"), { n: list.length - DIGEST_MAX }));
    const link = `${base}/#/?account=mail`;
    const text = [
      tr(msg("今天 Kumi 的自动规则给你发了 {n} 条提醒（工作空间「{workspace}」）："), { n: list.length, workspace: ws?.name ?? "" }),
      "",
      ...lines,
      "",
      tr(msg("在 Kumi 里关闭邮件：{link}"), { link }),
    ].join("\n");
    const ok = await sendNoticeMail({ to: u.email, subject: tr(msg("Kumi · 今天的自动规则提醒（{n} 条）"), { n: list.length }), text, locale });
    if (ok) sentTo.push(userId);
  }
  return { sent: sentTo.length, users: sentTo };
}

registerJobKind(DIGEST_JOB, {
  timeoutMs: 5 * 60_000,
  async handler(ctx, job, o) {
    if (!mailConfigured()) return { nextRunAt: null };
    const payload = (() => {
      try {
        return JSON.parse(job.payload || "{}") as { lastWall?: number };
      } catch {
        return {};
      }
    })();
    // 通知的 createdAt 是墙上时间：窗口按墙上时间记
    const wall = Date.now();
    await sendDigest(ctx.workspaceId, payload.lastWall ?? wall - DAY_MS);
    return { nextRunAt: nextCheckAt(`daily@${DIGEST_AT}`, await workspaceTz(ctx.workspaceId), o.now), payload: { lastWall: wall } };
  },
});
