/**
 * 「补上」之后（流 g，设计 §2、§4）：Kumi 用现有的搭建能力在后台建、核对、上线；撤回 = 停下或拿掉。
 *
 *   connection  新开 Kumi 会话发「补上建议：帮我接入 X 的数据」，这个会话里先接后答确定地走（server/engine/connect-first.ts 认 fillPlatformOf）：
 *               内置只读模板建好、停在「去连接」；人授权、试调用通过自动发布。平台在空间里可用 = 补上了。
 *   action      搭建会话（接入模式，目标是那个集成），按标准写动作补上、预演一次不真改；保存那一次在这个会话里免确认。
 *   dashboard   startAppBuild（应用搭建）；发布前核对页面上的数；发布新看板那一次在这个会话里免确认。看板发布了 = 补上了。
 *   report      直接建一条自动化（每周一 9:00，发给拍板的人）并立刻先跑一次；第一次运行完成 = 补上了。再试时复用同一条。
 *   skill       搭建会话（技能模式），写技能并按它走一遍；新建技能那一次在这个会话里免确认。技能存好了 = 补上了。
 *
 * 免确认（fillToolAllowedForRun）只放行一次、只认那一张、只认拍板的人自己在这个会话里的顶层运行，参数要对得上（同一个集成、只多了标准写动作；
 * 新看板不改已有应用；新技能不覆盖已有的），别的写操作照常问。补上 / 没建成时补写决策台回执（noteDecisionResult）。
 * 卡住的：搭建停在半路 3 天、报告的第一次运行一小时没发起，记成没建成（回到清单，能再试）。
 */
import { inflateRows } from "../blobs/payload.ts";
import { In, MoreThan } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AutomationRuns, DecisionReceipts, Events, Runs, Sessions, Suggestions, Users, type SuggestionRow } from "../db/entities.ts";
import { fail, resource, type Context } from "../store.ts";
import { log } from "../log.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { dt, type DecisionOutcome, type DecisionText } from "../../shared/decisions.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { hasStandardWriteAction, STANDARD_WRITE_ACTIONS, writeScopeGranted, type StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { suggestionTitle, type FillOrigin, type SuggestionDetail, type SuggestionKind } from "../../shared/suggestions.ts";
import { detailOf, parseJson } from "./service.ts";
import { onRunFinished } from "../engine/run-hooks.ts";

/** 在搭建会话里免确认的那一张（所有者已经在「补上」拍过板） */
const FILL_TOOL: Partial<Record<SuggestionKind, string>> = { action: "save_integration", dashboard: "publish_app", skill: "create_skill" };
const FILL_TOOLS = new Set(Object.values(FILL_TOOL));
const HOUR = 3600_000;
/** 搭建停在半路多久算没建成 */
export const FILL_STALE_MS = 3 * 24 * HOUR;

export type FillResult = {
  integrationId?: string;
  appId?: string;
  automationId?: string;
  skillId?: string;
  /** 动作类：补之前集成里有的动作名（撤回只拿掉新加的标准写动作，不覆盖别人后来的改动） */
  beforeActions?: string[];
  /** 连接类：补之前这个平台的集成各自是什么状态（撤回时还原；补上时新建的退回草稿） */
  prevStatus?: Record<string, string>;
  /** 免确认用过了（只放行一次） */
  autoApprovedAt?: number;
  reason?: DecisionText;
  mode?: string;
};

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

async function localeOf(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}

const actionNames = (data: unknown): string[] => ((data as { actions?: { name?: unknown }[] } | null)?.actions ?? []).map((a) => String(a?.name ?? ""));
const writeNames = (platform?: string) => new Set(STANDARD_WRITE_ACTIONS.filter((w) => !platform || w.platform === platform).map((w) => w.name));

/** 参数对得上这次补上（同一个集成、只多了标准写动作；新看板；新技能） */
function argsFit(kind: SuggestionKind, args: Record<string, unknown>, r: FillResult, d: SuggestionDetail): boolean {
  if (kind === "dashboard") return !args.appId;
  if (kind === "skill") return args.replace_existing !== true;
  if (kind !== "action" || !r.integrationId || args.id !== r.integrationId) return false;
  const allowed = new Set([...(r.beforeActions ?? []), ...writeNames(d.platform)]);
  return actionNames(args).every((n) => allowed.has(n));
}

/**
 * 搭建会话里这次调用是不是「补上」那一张：拍板的人自己的顶层运行、参数对得上、这次补上还没用过——是就免确认（只一次）。
 */
export async function fillToolAllowedForRun(workspaceId: string, runId: string, tool: string, args?: unknown): Promise<boolean> {
  if (!FILL_TOOLS.has(tool)) return false;
  const run = await repo(Runs).findOne({ where: { id: runId, workspaceId }, select: { id: true, sessionId: true, parentRunId: true } });
  if (!run?.sessionId || run.parentRunId) return false;
  const s = await repo(Suggestions).findOne({ where: { workspaceId, fillSessionId: run.sessionId, status: "building" } });
  if (!s || FILL_TOOL[s.kind as SuggestionKind] !== tool || !s.decidedBy) return false;
  const r = parseJson<FillResult>(s.result, {});
  if (r.autoApprovedAt) return false;
  const { runInitiator } = await import("../engine/approval.ts");
  if ((await runInitiator(workspaceId, runId)) !== s.decidedBy) return false;
  if (!argsFit(s.kind as SuggestionKind, (args ?? {}) as Record<string, unknown>, r, detailOf(s))) return false;
  // 只放行一次：按这一版的 result 占住
  const claimed = await repo(Suggestions).update({ id: s.id, workspaceId, status: "building", result: s.result as never }, { result: JSON.stringify({ ...r, autoApprovedAt: Date.now() }) });
  return !!claimed.affected;
}

/** 这个会话是不是在补某个平台的连接（先接后答确定地接它，不等意图判断） */
export async function fillPlatformOf(workspaceId: string, sessionId: string): Promise<StandardPlatform | null> {
  const s = await repo(Suggestions).findOne({ where: { workspaceId, fillSessionId: sessionId, status: "building", kind: "connection" } });
  return s ? ((detailOf(s).platform as StandardPlatform | undefined) ?? null) : null;
}

/**
 * 这个会话是不是「补上」开的（会话页顶部的横幅「来自「等你处理」的建议补上：…」）：种类、标题、谁同意的、什么时候。不是返回 null。
 * 看得到这个会话的人都看得到（会话本身的权限已经在读会话时查过）。
 */
export async function fillOriginOf(ctx: Context, sessionId: string): Promise<FillOrigin | null> {
  const s = await repo(Suggestions).findOne({ where: { workspaceId: ctx.workspaceId, fillSessionId: sessionId } });
  if (!s || !s.decidedBy) return null;
  const by = await repo(Users).findOne({ where: { id: s.decidedBy }, select: { id: true, name: true } });
  return { kind: s.kind as SuggestionKind, title: suggestionTitle(s.kind as SuggestionKind, detailOf(s)), by: by?.name ?? "", at: Number(s.decidedAt ?? s.since) };
}

/**
 * 给模型的上下文（原来写在第一句里的「（来自「等你处理」的建议补上）」）：连接类补上开的会话、还在补、只有这一轮时，
 * 隐藏提示里加一句来源（会话里不显示、留在记录里，之后的轮次从记录里看到，不再重复加）。不是返回 null。
 */
export async function fillHintFor(workspaceId: string, sessionId: string): Promise<string | null> {
  const s = await repo(Suggestions).findOne({ where: { workspaceId, fillSessionId: sessionId, status: "building", kind: "connection" } });
  if (!s) return null;
  if ((await repo(Runs).count({ where: { workspaceId, sessionId } })) > 1) return null;
  const who = s.decidedBy ? ((await repo(Users).findOne({ where: { id: s.decidedBy }, select: { id: true, name: true } }))?.name ?? "") : "";
  const d = detailOf(s);
  const platform = platformLabel(String(d.platform ?? ""), d.term);
  // i18n-ignore：给模型看的提示
  return `这个会话是${who ? ` ${who} ` : "所有者"}在「等你处理」里同意了「建议补上：接入 ${platform} 的数据」后开的，下面这句由系统代发：不用再问要不要接，直接接；接好后告诉大家以后问到 ${platform} 就能直接答。`;
}

const titleText = (s: SuggestionRow, locale: Locale) => {
  const t = suggestionTitle(s.kind as SuggestionKind, detailOf(s));
  return translate(locale, t.m, t.p);
};

/** 开一个 Kumi 会话（可选进入搭建模式）；第一句由调用方发 */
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

/** 这个平台现在各个集成的状态（连接类撤回时还原） */
async function platformIntegrations(ctx: Context, platform: string): Promise<Record<string, string>> {
  const { platformCandidates } = await import("../ontology/packs/sources.ts");
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const out: Record<string, string> = {};
  for (const c of (byPlatform as Record<string, { id: string }[]>)[platform] ?? []) out[c.id] = String(((integrations.get(c.id) as { data?: { status?: unknown } } | undefined)?.data?.status as string) ?? "draft");
  return out;
}

/**
 * 开工（决策台 decide 里调）：先原子地占住这条（open / failed → building，两处同时点只有一个成功），再建会话、发第一句——先接后答与免确认都按这条认会话。
 * 中途出错退回原来的状态再抛出（决策台不写回执）。mode = as_report：看板的替代做法（改成每周一发给你）。
 */
export async function startFill(ctx: Context, s: SuggestionRow, mode: "fill" | "as_report", receiptId: string, now = Date.now()): Promise<DecisionOutcome> {
  const kind = (mode === "as_report" ? "report" : s.kind) as SuggestionKind;
  const d = detailOf(s);
  const prevResult = parseJson<FillResult>(s.result, {});
  const claimed = await repo(Suggestions).update({ id: s.id, workspaceId: ctx.workspaceId, status: In(["open", "failed"]) }, { status: "building", receiptId, decidedBy: ctx.userId, decidedAt: now, doneAt: null });
  if (!claimed.affected) fail(409, "这件事正在处理，稍等一下");
  const set = (patch: Partial<SuggestionRow>) => repo(Suggestions).update({ id: s.id, workspaceId: ctx.workspaceId }, patch);
  const revert = { label: dt(msg("撤回")), data: { suggestionId: s.id } };
  try {
    const locale = await localeOf(ctx.userId);
    if (kind === "report") {
      const A = await import("../automations/service.ts");
      // 再试：复用上次建的那一条（重新打开），不再多建一条
      let automationId = prevResult.automationId;
      if (automationId) {
        const ok = await A.setAutomationStatus(asUser(ctx), automationId, "active").then(() => true, () => false);
        if (!ok) automationId = undefined;
      }
      if (!automationId) {
        const instruction = translate(locale, msg("整理「{term}」：{need}。数都用团队口径算，写明期间和出处；和上一期比，指出变化最大的两三处。"), { term: d.term, need: d.need || d.term });
        automationId = (await A.createAutomation(asUser(ctx), { title: d.term.slice(0, 120), instruction, schedule: { freq: "weekly", days: [1], time: "09:00" }, recipients: [] }, { via: "api" })).id;
      }
      await set({ fillSessionId: null, result: JSON.stringify({ automationId, mode } satisfies FillResult) });
      try {
        await A.runAutomationNow(asUser(ctx), automationId);
      } catch (e) {
        log.warn("补上：自动化先跑一次没发起", { err: e });
      }
      return { done: dt(msg("已建好「{name}」：每周一 9:00 发给你，先跑一次给你看"), { name: d.term.slice(0, 120) }), revert, link: { name: "automation", id: automationId } };
    }

    if (kind === "connection") {
      const platform = String(d.platform ?? "");
      const label = platformLabel(platform, d.term);
      const name = translate(locale, msg("补上：接入 {platform}"), { platform: label });
      // 第一句只写要做的事；来源（「等你处理」的建议补上）由会话页顶部的横幅写（fillOriginOf），模型从这一轮的隐藏提示里知道（fillHintFor）
      const text = translate(locale, msg("帮我接入 {platform} 的数据，接好后大家问到 {platform} 就能直接答"), { platform: label }).replace(/(?<=[぀-ヿ一-鿿]) (?=[぀-ヿ一-鿿])/g, "");
      const prevStatus = await platformIntegrations(ctx, platform).catch(() => ({}));
      const f = await fillSession(ctx, name, text, locale);
      await set({ fillSessionId: f.sid, result: JSON.stringify({ prevStatus } satisfies FillResult) });
      await f.run();
      // 有内置模板的平台（Meta、Google Ads、GA4、Shopify）：会话里先接后答确定地建好集成、停在「去连接」——等它定下目标（最多几秒），
      // 回执直接指到那个连接，界面当场打开它填凭据 / 授权（d 流）；定不下来照旧指到会话
      const { standardIntegration } = await import("../../shared/connect-first.ts");
      if (standardIntegration(platform as StandardPlatform)) {
        const { parseSessionBuild } = await import("../../shared/assistant.ts");
        for (let i = 0; i < 25; i++) {
          const row = await repo(Sessions).findOne({ where: { id: f.sid, workspaceId: ctx.workspaceId }, select: { id: true, build: true } });
          const target = row?.build ? parseSessionBuild(row.build)?.target?.id : undefined;
          if (target) return { done: dt(msg("已开始补上：在打开的连接里完成 {platform} 的授权，剩下的 Kumi 来"), { platform: label }), revert, link: { name: "connections", integrationId: target } };
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      return { done: dt(msg("已开始补上：在会话里完成 {platform} 的授权，剩下的 Kumi 来"), { platform: label }), revert, link: { name: "chat", sessionId: f.sid } };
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
      await set({ fillSessionId: f.sid, result: JSON.stringify({ integrationId: integ.id, beforeActions: actionNames(integ.data) } satisfies FillResult) });
      await f.run();
      return { done: dt(msg("已开始补上：Kumi 在搭建会话里补写动作，预演一次，不真改")), revert, link: { name: "chat", sessionId: f.sid } };
    }

    if (kind === "dashboard") {
      const { startAppBuild } = await import("../engine/apps/creation.ts");
      const description = translate(locale, msg("做一个看板「{term}」：{need}。数都用团队口径（compute_metric）取，写明期间；发布前把页面上的每个数和问答里算出来的逐个核对，对不上先改再发布。"), { term: d.term, need: d.need || d.term });
      // 先记下会话再发布（免确认要认会话）：startAppBuild 建会话后马上发第一句，这里拿到的会话号紧接着写进去，发布在几分钟之后
      const r = await startAppBuild(ctx, { mode: "describe", description, name: d.term.slice(0, 60) }, locale);
      await set({ fillSessionId: r.sessionId, result: null });
      return { done: dt(msg("已开始补上：Kumi 在做看板，发布前会核对每个数")), revert, link: { name: "chat", sessionId: r.sessionId } };
    }

    // skill
    const name = translate(locale, msg("补上：{title}"), { title: titleText(s, locale) });
    const text = translate(locale, msg("把「{term}」这套做法写成技能：{need}。按技能写法起草，用 create_skill 保存；保存后拿最近一次的例子按技能走一遍，确认步骤能照着做。"), { term: d.term, need: d.need || d.term });
    const f = await fillSession(ctx, name, text, locale, { kind: "skill", target: { name: d.term.slice(0, 60) } });
    await set({ fillSessionId: f.sid, result: null });
    await f.run();
    return { done: dt(msg("已开始补上：Kumi 在写技能，存好后按它走一遍")), revert, link: { name: "chat", sessionId: f.sid } };
  } catch (e) {
    // 没开成工（不能发起运行、套餐 / 积分不够……）：退回原来的状态，不留一条永远「正在补」的
    await repo(Suggestions)
      .update({ id: s.id, workspaceId: ctx.workspaceId, status: "building", receiptId }, { status: s.status, receiptId: s.receiptId, decidedBy: s.decidedBy, decidedAt: s.decidedAt, fillSessionId: s.fillSessionId, result: s.result })
      .catch(() => undefined);
    throw e;
  }
}

/**
 * 撤回一次「补上」：正在补的停下（取消运行、退出搭建；已经发布的看板下线、已经建的报告删掉、已经补的写动作拿掉）；补上了的拿掉建出来的；
 * 没建成的收拾（报告删掉）。之后这条回到清单。回执对不上（之后又点过一次补上）时不动，说明已经被取代。
 */
export async function stopOrUndoFill(ctx: Context, data: { suggestionId?: string; receiptId?: string }): Promise<{ done: DecisionText }> {
  let row = await repo(Suggestions).findOne({ where: { id: String(data?.suggestionId ?? ""), workspaceId: ctx.workspaceId } });
  if (!row) fail(404, "这条建议已经不在了");
  if (data.receiptId && row!.receiptId && row!.receiptId !== data.receiptId) fail(409, "这次补上已经被后来的操作取代了，不用再撤回");
  // 正在补的先核对一次：其实已经补上了的按「拿掉」处理
  if (row!.status === "building") {
    await checkOne(row!, Date.now()).catch(() => undefined);
    row = (await repo(Suggestions).findOne({ where: { id: row!.id, workspaceId: ctx.workspaceId } }))!;
  }
  const s = row!;
  const r = parseJson<FillResult>(s.result, {});
  const reopen = () => repo(Suggestions).update({ id: s.id, workspaceId: ctx.workspaceId, status: s.status }, { status: "open", receiptId: null, decidedBy: null, decidedAt: null, doneAt: null, fillSessionId: null, result: null });
  const A = () => import("../automations/service.ts");
  if (s.status === "building") {
    if (s.fillSessionId) await stopSession(ctx, s.fillSessionId);
    if (r.automationId) await (await A()).deleteAutomation(asUser(ctx), r.automationId).catch(() => undefined);
    if (s.kind === "action" && r.integrationId) await removeAddedWrites(ctx, r.integrationId, r.beforeActions ?? [], detailOf(s).platform);
    if (s.kind === "dashboard" && s.fillSessionId) {
      const appId = await buildTargetOf(s.workspaceId, s.fillSessionId);
      if (appId) await (await import("../engine/cloudflare-publish.ts")).unpublishApp(asUser(ctx), appId).catch((e) => log.warn("补上：停下时看板没能下线", { err: e }));
    }
    await reopen();
    return { done: dt(msg("已停下：做到一半的留在搭建会话里，不会上线")) };
  }
  if (s.status !== "done") {
    if (r.automationId) await (await A()).deleteAutomation(asUser(ctx), r.automationId).catch(() => undefined);
    await reopen();
    return { done: dt(msg("已撤回")) };
  }
  // 补上了：拿掉建出来的
  if (r.automationId) await (await A()).deleteAutomation(asUser(ctx), r.automationId).catch(() => undefined);
  else if (s.kind === "connection" && r.integrationId) {
    const it = await resource(asUser(ctx), r.integrationId, "integration").catch(() => null);
    const before = r.prevStatus?.[r.integrationId] ?? "draft";
    if (it && (it.data as { status?: string }).status !== before) {
      const { updateResource } = await import("../store.ts");
      await updateResource(asUser(ctx), it.id, it.name, { ...(it.data as Record<string, unknown>), status: before });
    }
  } else if (s.kind === "action" && r.integrationId) await removeAddedWrites(ctx, r.integrationId, r.beforeActions ?? [], detailOf(s).platform);
  else if (s.kind === "dashboard" && r.appId) await (await import("../engine/cloudflare-publish.ts")).unpublishApp(asUser(ctx), r.appId);
  else if (s.kind === "skill" && r.skillId) await (await import("../assets/repo.ts")).purgeAsset(asUser(ctx), r.skillId).catch(() => undefined);
  await reopen();
  const text: Record<SuggestionKind, string> = {
    connection: msg("已撤回：这个集成回到补上之前的状态，Kumi 不再用它取数"),
    action: msg("已撤回：补上的写动作拿掉了，集成回到只能读"),
    dashboard: msg("已撤回：看板已下线"),
    report: msg("已撤回：这条定时报告已删掉"),
    skill: msg("已撤回：这个技能已删掉"),
  };
  return { done: dt(r.automationId ? text.report : text[s.kind as SuggestionKind]) };
}

/** 动作类撤回：只拿掉这次新加的标准写动作（别的改动不动） */
async function removeAddedWrites(ctx: Context, integrationId: string, before: string[], platform?: string) {
  const it = await resource(asUser(ctx), integrationId, "integration").catch(() => null);
  if (!it) return;
  const keep = new Set(before);
  const writes = writeNames(platform);
  const data = it.data as { actions?: { name?: string }[] };
  const actions = (data.actions ?? []).filter((a) => keep.has(String(a?.name)) || !writes.has(String(a?.name)));
  if (actions.length === (data.actions ?? []).length) return;
  const { updateResource } = await import("../store.ts");
  await updateResource(asUser(ctx), it.id, it.name, { ...data, actions }).catch((e) => log.warn("补上：写动作没能拿掉", { err: e }));
}

async function buildTargetOf(workspaceId: string, sessionId: string): Promise<string | undefined> {
  const sess = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, build: true } });
  return parseJson<{ target?: { id?: string } }>(sess?.build ?? null, {}).target?.id;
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
      return dt(msg("已补上 {platform} 数据：现在问到它能直接答，当初问过的人在原来的对话里会看到"), { platform: platformLabel(d.platform, d.term) });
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

/** 补上了的东西还在不在（补上之后又碰到时用：连接断了、看板删了，就从头算） */
export async function stillFilled(s: SuggestionRow): Promise<boolean> {
  const actor = await actorOf(s);
  const r = parseJson<FillResult>(s.result, {});
  const d = detailOf(s);
  try {
    if (r.automationId) return !!(await (await import("../automations/service.ts")).automationOrFail(asUser(actor), r.automationId).then(() => true, () => false));
    if (s.kind === "connection" && d.platform) return !!(await platformUsable(actor, d.platform));
    if (s.kind === "action" && r.integrationId) return writesReady(actor, r.integrationId, d.platform);
    const id = r.appId ?? r.skillId;
    return id ? !!(await resource({ ...actor, system: true }, id).catch(() => null)) : true;
  } catch {
    return true;
  }
}

/** 补上了没有：按种类核对；补上 → done（回执写「✓ 已补上」）；搭建出错 / 停在半路 → failed（回到清单） */
async function checkOne(s: SuggestionRow, now: number): Promise<void> {
  const actor = await actorOf(s);
  const r = parseJson<FillResult>(s.result, {});
  const d = detailOf(s);
  let done: FillResult | null = null;
  let failed: DecisionText | null = null;
  if (r.automationId) {
    // 第一次运行：以自动化自己的记录为准（运行完成后它还会判定成没成）
    const ar = (await repo(AutomationRuns).find({ where: { automationId: r.automationId }, order: { createdAt: "DESC" }, take: 1 }))[0];
    if (ar?.status === "done") done = r;
    else if (ar?.status === "failed" || ar?.status === "skipped") failed = dt(msg("没建成：第一次运行没成功"));
    else if (!ar && s.status === "building" && now - Number(s.decidedAt ?? now) > HOUR) failed = dt(msg("没建成：第一次运行没发起（可能是积分或每日次数不够）"));
  } else if (s.kind === "connection" && d.platform) {
    const id = await platformUsable(actor, d.platform).catch(() => null);
    if (id) done = { ...r, integrationId: id };
  } else if (s.kind === "action" && (r.integrationId || d.integrationId)) {
    const id = (r.integrationId || d.integrationId)!;
    if (await writesReady(actor, id, d.platform)) done = { ...r, integrationId: id };
  } else if (s.kind === "dashboard" && s.fillSessionId) {
    const appId = await buildTargetOf(s.workspaceId, s.fillSessionId);
    if (appId && (await resource(asUser(actor), appId).catch(() => null))) done = { ...r, appId };
  } else if (s.kind === "skill" && s.fillSessionId) {
    const runIds = (await repo(Runs).find({ where: { workspaceId: s.workspaceId, sessionId: s.fillSessionId }, select: { id: true } })).map((x) => x.id);
    const ev = runIds.length ? await inflateRows(s.workspaceId, await repo(Events).find({ where: { workspaceId: s.workspaceId, runId: In(runIds), type: "skill_created" }, order: { id: "DESC" }, take: 1 }), "data") : [];
    const skillId = ev[0] ? parseJson<{ skillId?: string }>(ev[0].data, {}).skillId : undefined;
    if (skillId) done = { ...r, skillId };
  }
  if (!done && !failed && s.status === "building") {
    const sess = s.fillSessionId ? await repo(Sessions).findOne({ where: { id: s.fillSessionId, workspaceId: s.workspaceId }, select: { id: true, activeRun: true } }) : null;
    const last = s.fillSessionId ? (await repo(Runs).find({ where: { workspaceId: s.workspaceId, sessionId: s.fillSessionId }, order: { createdAt: "DESC" }, take: 5, select: { id: true, status: true, parentRunId: true } })).find((x) => !x.parentRunId) : undefined;
    if (last?.status === "failed" && s.kind !== "connection") failed = dt(msg("没建成：搭建会话里那一轮出错了"));
    else if (!sess?.activeRun && !r.automationId && now - Number(s.decidedAt ?? now) > FILL_STALE_MS) failed = dt(msg("没建成：补到一半停了 3 天，在搭建会话里接着说一句，或者再试一次"));
  }
  const { noteDecisionResult } = await import("../decisions/service.ts");
  if (done) {
    const claimed = await repo(Suggestions).update({ id: s.id, workspaceId: s.workspaceId, status: s.status }, { status: "done", doneAt: now, result: JSON.stringify({ ...r, ...done }) });
    if (claimed.affected && s.receiptId) await noteDecisionResult(s.workspaceId, s.receiptId, "done", doneText(r.automationId ? "report" : (s.kind as SuggestionKind), d), now);
  } else if (failed && s.status === "building") {
    const claimed = await repo(Suggestions).update({ id: s.id, workspaceId: s.workspaceId, status: "building" }, { status: "failed", result: JSON.stringify({ ...r, reason: failed }) });
    if (!claimed.affected) return;
    if (s.receiptId) await noteDecisionResult(s.workspaceId, s.receiptId, "failed", failed, now);
    // 没建成的报告先停下（不每周空跑、不花积分）；再试时复用它
    if (r.automationId) await (await import("../automations/service.ts")).setAutomationStatus(asUser(actor), r.automationId, "paused").catch(() => undefined);
  }
}

/** 回执还没写上结果的（拍板与补上几乎同时完成，结果先于回执写入时会落空）：补写一次 */
async function renoteResults(workspaceId: string, now: number): Promise<void> {
  const rows = await repo(Suggestions).find({ where: { workspaceId, status: In(["done", "failed"]), decidedAt: MoreThan(now - 2 * 24 * HOUR) } });
  const { noteDecisionResult } = await import("../decisions/service.ts");
  for (const s of rows) {
    if (!s.receiptId) continue;
    const rc = await repo(DecisionReceipts).findOne({ where: { id: s.receiptId, workspaceId }, select: { id: true, result: true, revertedAt: true } });
    if (!rc || rc.result || rc.revertedAt != null) continue;
    const r = parseJson<FillResult>(s.result, {});
    if (s.status === "done") await noteDecisionResult(workspaceId, s.receiptId, "done", doneText(r.automationId ? "report" : (s.kind as SuggestionKind), detailOf(s)), now);
    else if (r.reason) await noteDecisionResult(workspaceId, s.receiptId, "failed", r.reason, now);
  }
}

/**
 * 核对正在补的（o.rows 给了只核对这几条；不给是工作空间里全部正在补的）和 o.open 给的、可能已被别的路补上的连接 / 动作建议。每条出错只记日志。
 * 触发：搭建会话 / 自动化会话里每一轮结束（只核对那个会话的）、决策台列清单、读会话时（只核对这个会话碰到的）。
 */
export async function reconcileSuggestions(workspaceId: string, now = Date.now(), o: { open?: SuggestionRow[]; rows?: SuggestionRow[] } = {}): Promise<void> {
  const building = o.rows ? o.rows.filter((x) => x.status === "building") : await repo(Suggestions).find({ where: { workspaceId, status: "building" } });
  const rows = [...building, ...(o.open ?? []).filter((x) => x.kind === "connection" || x.kind === "action")];
  for (const s of rows) {
    try {
      await checkOne(s, now);
    } catch (e) {
      log.warn("核对建议补上失败", { id: s.id, err: e });
    }
  }
  if (!o.rows) await renoteResults(workspaceId, now).catch((e) => log.warn("补写建议补上的结果失败", { err: e }));
}

// 搭建会话 / 补上建的自动化跑完一轮：只核对相关的那几条（不是每次运行都把工作空间扫一遍）
onRunFinished(async (e) => {
  try {
    const building = await repo(Suggestions).find({ where: { workspaceId: e.workspaceId, status: "building" } });
    if (!building.length) return;
    let auto: string | null | undefined;
    const mine: SuggestionRow[] = [];
    for (const s of building) {
      if (s.fillSessionId === e.sessionId) mine.push(s);
      else if (parseJson<FillResult>(s.result, {}).automationId) {
        auto ??= (await repo(AutomationRuns).findOne({ where: { workspaceId: e.workspaceId, sessionId: e.sessionId }, select: { id: true, automationId: true } }))?.automationId ?? null;
        if (auto && parseJson<FillResult>(s.result, {}).automationId === auto) mine.push(s);
      }
    }
    if (mine.length) await reconcileSuggestions(e.workspaceId, Date.now(), { rows: mine });
  } catch (err) {
    log.warn("核对建议补上失败", { err });
  }
});

export type { SuggestionDetail };
