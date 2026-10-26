/**
 * 「补上」之后（流 g，设计 §2、§4）：Kumi 用现有的搭建能力在后台建、核对、上线；撤回 = 停下或拿掉。
 *
 *   connection  新开 Kumi 会话发「帮我接入 X 的数据」，这个会话里先接后答确定地走（server/engine/connect-first.ts 认 fillPlatformOf）：
 *               内置只读模板建好、停在「去连接」；人授权、试调用通过自动发布。平台在空间里可用 = 补上了。
 *   action      搭建会话（接入模式，目标是那个集成），按标准写动作补上、预演一次不真改；保存集成那张卡在这个会话里免确认。
 *   dashboard   startAppBuild（应用搭建）；发布前核对页面上的数；发布那张卡在这个会话里免确认。看板发布了 = 补上了。
 *   report      直接建一条自动化（每周一 9:00，发给拍板的人）并立刻先跑一次；第一次运行完成 = 补上了。
 *   skill       搭建会话（技能模式），写技能并按它走一遍；保存技能那张卡在这个会话里免确认。技能存好了 = 补上了。
 *
 * 免确认只放行那一张（fillToolAllowedForRun），别的写操作照常问。补上 / 没建成时补写决策台回执（noteDecisionResult）。
 */
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AutomationRuns, Events, Runs, Sessions, Suggestions, Users, type SuggestionRow } from "../db/entities.ts";
import { fail, resource, type Context } from "../store.ts";
import { log } from "../log.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { dt, type DecisionOutcome, type DecisionText } from "../../shared/decisions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { hasStandardWriteAction, STANDARD_WRITE_ACTIONS, writeScopeGranted, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { suggestionTitle, type SuggestionDetail, type SuggestionKind } from "../../shared/suggestions.ts";
import { detailOf, parseJson } from "./service.ts";
import { onRunFinished } from "../engine/run-hooks.ts";

/** 在搭建会话里免确认的那一张（所有者已经在「补上」拍过板） */
const FILL_TOOL: Partial<Record<SuggestionKind, string>> = { action: "save_integration", dashboard: "publish_app", skill: "create_skill" };
const FILL_TOOLS = new Set(Object.values(FILL_TOOL));

export type FillResult = { integrationId?: string; appId?: string; automationId?: string; skillId?: string; snapshot?: { name: string; data: unknown }; reason?: DecisionText };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

async function localeOf(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}

/** 搭建会话里这次调用是不是「补上」那一张（看板发布、技能保存、集成补写动作）：是就免确认 */
export async function fillToolAllowedForRun(workspaceId: string, runId: string, tool: string): Promise<boolean> {
  if (!FILL_TOOLS.has(tool)) return false;
  const run = await repo(Runs).findOne({ where: { id: runId, workspaceId }, select: { id: true, sessionId: true } });
  if (!run?.sessionId) return false;
  const s = await repo(Suggestions).findOne({ where: { workspaceId, fillSessionId: run.sessionId, status: "building" }, select: { id: true, kind: true } });
  return !!s && FILL_TOOL[s.kind as SuggestionKind] === tool;
}

/** 这个会话是不是在补某个平台的连接（先接后答确定地接它，不等意图判断） */
export async function fillPlatformOf(workspaceId: string, sessionId: string): Promise<StandardPlatform | null> {
  const s = await repo(Suggestions).findOne({ where: { workspaceId, fillSessionId: sessionId, status: "building", kind: "connection" } });
  return s ? ((detailOf(s).platform as StandardPlatform | undefined) ?? null) : null;
}

const titleText = (s: SuggestionRow, locale: Locale) => {
  const t = suggestionTitle(s.kind as SuggestionKind, detailOf(s));
  return translate(locale, t.m, t.p);
};

/** 开一个 Kumi 会话（可选进入搭建模式）并发第一句 */
async function fillSession(ctx: Context, name: string, text: string, locale: Locale, build?: { kind: "integration" | "skill"; target: { id?: string; name: string } }): Promise<{ sid: string; run: () => Promise<unknown> }> {
  const { kumiAgentId } = await import("../engine/kumi.ts");
  const { createSession } = await import("../engine/sessions.ts");
  const { runWithHarness } = await import("../engine/wiring.ts");
  const agentId = await kumiAgentId(ctx, locale);
  const s = await createSession(ctx, agentId, name.slice(0, 120));
  if (build) {
    const { startBuild } = await import("../engine/build-modes.ts");
    await startBuild(ctx, s.id, build.kind, build.target, undefined, { keepName: true });
  }
  return { sid: s.id, run: () => runWithHarness(ctx, agentId, s.id, { kind: "prompt", text, locale }, { queue: true }) };
}

/**
 * 开工（决策台 decide 里调）：先把这条记成「正在补」（会话、回执），再发第一句——先接后答与免确认都按这条认会话。
 * mode = as_report：看板的替代做法（改成每周一发给你）。
 */
export async function startFill(ctx: Context, s: SuggestionRow, mode: "fill" | "as_report", receiptId: string, now = Date.now()): Promise<DecisionOutcome> {
  const kind = (mode === "as_report" ? "report" : s.kind) as SuggestionKind;
  const d = detailOf(s);
  const locale = await localeOf(ctx.userId);
  const building = (patch: Partial<SuggestionRow>) =>
    repo(Suggestions).update({ id: s.id, workspaceId: ctx.workspaceId }, { status: "building", receiptId, decidedBy: ctx.userId, decidedAt: now, doneAt: null, ...patch });
  const revert = { label: dt(msg("撤回")), data: { suggestionId: s.id } };

  if (kind === "report") {
    const { createAutomation, runAutomationNow } = await import("../automations/service.ts");
    const instruction = translate(locale, msg("整理「{term}」：{need}。数都用团队口径算，写明期间和出处；和上一期比，指出变化最大的两三处。"), { term: d.term, need: d.need || d.term });
    const rec = await createAutomation(asUser(ctx), { title: d.term.slice(0, 120), instruction, schedule: { freq: "weekly", days: [1], time: "09:00" }, recipients: [] }, { via: "api" });
    await building({ kind: s.kind, fillSessionId: null, result: JSON.stringify({ automationId: rec.id, mode } satisfies FillResult & { mode: string }) });
    try {
      await runAutomationNow(asUser(ctx), rec.id);
    } catch (e) {
      log.warn("补上：自动化先跑一次没发起", { err: e });
    }
    return { done: dt(msg("已建好「{name}」：每周一 9:00 发给你，先跑一次给你看"), { name: d.term.slice(0, 120) }), revert, link: { name: "automation", id: rec.id } };
  }

  if (kind === "connection") {
    const platform = String(d.platform ?? "");
    const label = platformLabel(platform, d.term);
    const name = translate(locale, msg("补上：接入 {platform}"), { platform: label });
    const text = translate(locale, msg("帮我接入 {platform} 的数据"), { platform: label }).replace(/(?<=[぀-ヿ一-鿿]) (?=[぀-ヿ一-鿿])/g, "");
    const f = await fillSession(ctx, name, text, locale);
    await building({ fillSessionId: f.sid, result: null });
    await f.run();
    return { done: dt(msg("已开始补上：在会话里授权 {platform} 一次，剩下的 Kumi 来"), { platform: label }), revert, link: { name: "chat", sessionId: f.sid } };
  }

  if (kind === "action") {
    if (!d.integrationId) fail(409, "这条建议缺少要补的集成，没法开工");
    const integ = await resource(asUser(ctx), d.integrationId!, "integration");
    const name = translate(locale, msg("补上：{title}"), { title: titleText(s, locale) });
    const text = translate(locale, msg("给「{name}」补上能{action}的写动作：按内置的标准写动作原样补（动作名、路径、参数照抄），保存后预演一次、确认参数对得上，不要真的改平台上的任何东西；授权范围不够时告诉我在平台上要重新授权哪一步。"), {
      name: integ.name,
      action: d.actionTitle || d.term,
    });
    const f = await fillSession(ctx, name, text, locale, { kind: "integration", target: { id: integ.id, name: integ.name } });
    await building({ fillSessionId: f.sid, result: JSON.stringify({ integrationId: integ.id, snapshot: { name: integ.name, data: integ.data } } satisfies FillResult) });
    await f.run();
    return { done: dt(msg("已开始补上：Kumi 在搭建会话里补写动作，预演一次，不真改")), revert, link: { name: "chat", sessionId: f.sid } };
  }

  if (kind === "dashboard") {
    const { startAppBuild } = await import("../engine/apps/creation.ts");
    const description = translate(locale, msg("做一个看板「{term}」：{need}。数都用团队口径（compute_metric）取，写明期间；发布前把页面上的每个数和问答里算出来的逐个核对，对不上先改再发布。"), { term: d.term, need: d.need || d.term });
    const r = await startAppBuild(ctx, { mode: "describe", description, name: d.term.slice(0, 60) }, locale);
    await building({ fillSessionId: r.sessionId, result: null });
    return { done: dt(msg("已开始补上：Kumi 在做看板，发布前会核对每个数")), revert, link: { name: "chat", sessionId: r.sessionId } };
  }

  // skill
  const name = translate(locale, msg("补上：{title}"), { title: titleText(s, locale) });
  const text = translate(locale, msg("把「{term}」这套做法存成技能：{need}。按技能写法起草，用 create_skill 保存；保存后拿最近一次的例子按技能走一遍，确认步骤能照着做。"), { term: d.term, need: d.need || d.term });
  const f = await fillSession(ctx, name, text, locale, { kind: "skill", target: { name: d.term.slice(0, 60) } });
  await building({ fillSessionId: f.sid, result: null });
  await f.run();
  return { done: dt(msg("已开始补上：Kumi 在写技能，存好后按它走一遍")), revert, link: { name: "chat", sessionId: f.sid } };
}

/** 停下正在补的（取消运行、退出搭建）；补上的拿掉。之后这条回到清单（所有者可以再点「先不」） */
export async function stopOrUndoFill(ctx: Context, data: { suggestionId?: string }): Promise<{ done: DecisionText }> {
  const s = await repo(Suggestions).findOne({ where: { id: String(data?.suggestionId ?? ""), workspaceId: ctx.workspaceId } });
  if (!s) fail(404, "这条建议已经不在了");
  const row = s!;
  const r = parseJson<FillResult>(row.result, {});
  const reopen = () => repo(Suggestions).update({ id: row.id, workspaceId: ctx.workspaceId }, { status: "open", receiptId: null, decidedBy: null, decidedAt: null, doneAt: null, fillSessionId: null, result: null });
  if (row.status === "building") {
    if (row.fillSessionId) await stopSession(ctx, row.fillSessionId);
    if (r.automationId) await (await import("../automations/service.ts")).deleteAutomation(asUser(ctx), r.automationId).catch(() => undefined);
    if (row.kind === "action" && r.snapshot && r.integrationId) await restoreIntegration(ctx, r.integrationId, r.snapshot);
    await reopen();
    return { done: dt(msg("已停下：做到一半的留在搭建会话里，不会上线")) };
  }
  if (row.status !== "done") {
    await reopen();
    return { done: dt(msg("已撤回")) };
  }
  // 补上了：拿掉建出来的
  if (row.kind === "connection" && r.integrationId) {
    const it = await resource(asUser(ctx), r.integrationId, "integration").catch(() => null);
    if (it) {
      const { updateResource } = await import("../store.ts");
      await updateResource(asUser(ctx), it.id, it.name, { ...(it.data as Record<string, unknown>), status: "draft" });
    }
  } else if (row.kind === "action" && r.integrationId && r.snapshot) await restoreIntegration(ctx, r.integrationId, r.snapshot);
  else if (r.automationId) await (await import("../automations/service.ts")).deleteAutomation(asUser(ctx), r.automationId).catch(() => undefined);
  else if (row.kind === "dashboard" && r.appId) await (await import("../engine/cloudflare-publish.ts")).unpublishApp(asUser(ctx), r.appId);
  else if (row.kind === "skill" && r.skillId) await (await import("../assets/repo.ts")).purgeAsset(asUser(ctx), r.skillId).catch(() => undefined);
  await reopen();
  const text: Record<SuggestionKind, string> = {
    connection: msg("已撤回：这个集成退回草稿，Kumi 不再用它取数；重新发布就能恢复"),
    action: msg("已撤回：集成回到补之前的那一版，只能读"),
    dashboard: msg("已撤回：看板已下线"),
    report: msg("已撤回：这条定时报告已删掉"),
    skill: msg("已撤回：这个技能已删掉"),
  };
  return { done: dt(r.automationId ? text.report : text[row.kind as SuggestionKind]) };
}

async function restoreIntegration(ctx: Context, integrationId: string, snap: { name: string; data: unknown }) {
  const { updateResource } = await import("../store.ts");
  await updateResource(asUser(ctx), integrationId, snap.name, snap.data).catch((e) => log.warn("补上：集成没能回到原来的版本", { err: e }));
}

async function stopSession(ctx: Context, sessionId: string) {
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, activeRun: true } });
  if (s?.activeRun) await (await import("../engine/wiring.ts")).cancelKumiRun(ctx, s.activeRun).catch(() => undefined);
  await (await import("../engine/build-modes.ts")).endBuild(ctx, sessionId, "ended", undefined, undefined, { byUser: true }).catch(() => undefined);
}

/** 拍板的人（没人拍过板时是工作空间所有者）的身份：核对用 */
async function actorOf(s: SuggestionRow): Promise<Context> {
  const { workspaceOwner } = await import("../assets/repo.ts");
  return { workspaceId: s.workspaceId, userId: s.decidedBy ?? (await workspaceOwner(s.workspaceId)), role: "owner" };
}

/** 补上了之后回执那一行（决策台按 state 打勾） */
export function doneText(kind: SuggestionKind, d: SuggestionDetail): DecisionText {
  switch (kind) {
    case "connection":
      return dt(msg("已补上 {platform} 数据：现在问到它能直接答"), { platform: platformLabel(d.platform, d.term) });
    case "action":
      return d.integrationName && d.actionTitle ? dt(msg("已补上：Kumi 现在能在「{name}」上{action}（每次仍要你确认）"), { name: d.integrationName, action: d.actionTitle }) : dt(msg("已补上：Kumi 现在能做「{term}」（每次仍要你确认）"), { term: d.term });
    case "dashboard":
      return dt(msg("已补上：看板「{term}」上线了"), { term: d.term });
    case "report":
      return dt(msg("已补上：「{term}」每周一 9:00 发给你，第一份已经发了"), { term: d.term });
    case "skill":
      return dt(msg("已补上：技能「{term}」存好了"), { term: d.term });
  }
}

/** 连接类：这个平台在空间里可用了没有（集成就绪、连上、动作齐） */
export async function platformUsable(ctx: Context, platform: string): Promise<string | null> {
  const { platformSources } = await import("../ontology/packs/sources.ts");
  const [src] = await platformSources(ctx, { platforms: [platform as StandardPlatform] });
  const it = src?.integration;
  return it && it.ready && it.connected && !it.missing.length && !it.mismatched.length ? (it.id ?? null) : null;
}

/** 动作类：集成里有了标准写动作、授权范围也够 */
async function writesReady(ctx: Context, integrationId: string, platform?: string): Promise<boolean> {
  const it = await resource(asUser(ctx), integrationId, "integration").catch(() => null);
  if (!it) return false;
  const data = it.data as { actions?: unknown[]; auth?: unknown };
  return STANDARD_WRITE_ACTIONS.filter((w) => !platform || w.platform === platform).some((w) => hasStandardWriteAction(w, (data.actions ?? []) as never) && writeScopeGranted(w, data.auth as never));
}

/** 补上了没有：按种类核对；补上 → done（回执写「✓ 已补上」）；搭建出错 → failed */
async function checkOne(s: SuggestionRow, now: number): Promise<void> {
  const actor = await actorOf(s);
  const r = parseJson<FillResult>(s.result, {});
  const d = detailOf(s);
  let done: FillResult | null = null;
  let failed: DecisionText | null = null;
  if (s.kind === "connection" && d.platform && !r.automationId) {
    const id = await platformUsable(actor, d.platform).catch(() => null);
    if (id) done = { integrationId: id };
  } else if (s.kind === "action" && (r.integrationId || d.integrationId) && !r.automationId) {
    const id = (r.integrationId || d.integrationId)!;
    if (await writesReady(actor, id, d.platform)) done = { ...r, integrationId: id };
  } else if (r.automationId) {
    // 第一次运行：自动化记录（done / failed）或它那一轮运行本身（运行结束钩子的先后不定，两边都看）
    const ar = (await repo(AutomationRuns).find({ where: { automationId: r.automationId }, order: { createdAt: "DESC" }, take: 1 }))[0];
    const run = ar?.runId ? await repo(Runs).findOne({ where: { id: ar.runId }, select: { id: true, status: true } }) : null;
    if (ar?.status === "done" || run?.status === "completed") done = r;
    else if (ar?.status === "failed" || run?.status === "failed") failed = dt(msg("没建成：第一次运行出错了，在自动化里看原因"));
  } else if (s.kind === "dashboard" && s.fillSessionId) {
    const sess = await repo(Sessions).findOne({ where: { id: s.fillSessionId, workspaceId: s.workspaceId }, select: { id: true, build: true } });
    const target = parseJson<{ target?: { id?: string } }>(sess?.build ?? null, {}).target;
    if (target?.id) {
      const app = await resource(asUser(actor), target.id).catch(() => null);
      if (app) done = { appId: target.id };
    }
  } else if (s.kind === "skill" && s.fillSessionId) {
    const runIds = (await repo(Runs).find({ where: { workspaceId: s.workspaceId, sessionId: s.fillSessionId }, select: { id: true } })).map((x) => x.id);
    const ev = runIds.length ? await repo(Events).find({ where: { workspaceId: s.workspaceId, runId: In(runIds), type: "skill_created" }, order: { id: "DESC" }, take: 1 }) : [];
    const skillId = ev[0] ? parseJson<{ skillId?: string }>(ev[0].data, {}).skillId : undefined;
    if (skillId) done = { skillId };
  }
  if (!done && !failed && s.status === "building" && s.fillSessionId && s.kind !== "connection") {
    const last = (await repo(Runs).find({ where: { workspaceId: s.workspaceId, sessionId: s.fillSessionId }, order: { createdAt: "DESC" }, take: 5, select: { id: true, status: true, parentRunId: true } })).find((x) => !x.parentRunId);
    if (last?.status === "failed") failed = dt(msg("没建成：搭建会话里那一轮出错了，在会话里看原因"));
  }
  const { noteDecisionResult } = await import("../decisions/service.ts");
  if (done) {
    const claimed = await repo(Suggestions).update({ id: s.id, workspaceId: s.workspaceId, status: s.status }, { status: "done", doneAt: now, result: JSON.stringify({ ...r, ...done }) });
    if (claimed.affected && s.receiptId) await noteDecisionResult(s.workspaceId, s.receiptId, "done", doneText(r.automationId ? "report" : (s.kind as SuggestionKind), d), now);
  } else if (failed && s.status === "building") {
    const claimed = await repo(Suggestions).update({ id: s.id, workspaceId: s.workspaceId, status: "building" }, { status: "failed", result: JSON.stringify({ ...r, reason: failed }) });
    if (claimed.affected && s.receiptId) await noteDecisionResult(s.workspaceId, s.receiptId, "failed", failed, now);
  }
}

/**
 * 核对正在补的（和 o.open 给的、可能已被别的路补上的连接 / 动作建议）。每条出错只记日志。
 * 触发：搭建会话 / 自动化会话里每一轮结束、决策台列清单时。
 */
export async function reconcileSuggestions(workspaceId: string, now = Date.now(), o: { open?: SuggestionRow[] } = {}): Promise<void> {
  const rows = [...(await repo(Suggestions).find({ where: { workspaceId, status: "building" } })), ...(o.open ?? []).filter((x) => x.kind === "connection" || x.kind === "action")];
  for (const s of rows) {
    try {
      await checkOne(s, now);
    } catch (e) {
      log.warn("核对建议补上失败", { id: s.id, err: e });
    }
  }
}

onRunFinished(async (e) => {
  try {
    if (!(await repo(Suggestions).count({ where: { workspaceId: e.workspaceId, status: "building" } }))) return;
    await reconcileSuggestions(e.workspaceId);
  } catch (err) {
    log.warn("核对建议补上失败", { err });
  }
});

export type { SuggestionDetail };
