// 先接后答（fix/answer-first-real，真实复测 r11 B）：用户要接某个平台、而工作空间里还没有这个平台可用的集成时，
// 这次运行不交给模型决定要不要反问（真实模型给了「两条路，你想走哪条？」），由服务端按确定规则直接发起接入。
// 要不要走看意图判断（WP13，审计 #18，shared/connect-first.ts connectFirstPlatform）：问数且按专名点名了一个没接好的标准平台（「昨天 Meta 花了多少」），
// 或判成要接这个平台（connect_platform ≥ 0.85）。不再按词认「在问数」——「¿Vamos bien con la meta de ROAS?」的 meta 是目标、不算点名。
// 意图判断拿不准 / 超时 / 关着：不代答，交给主模型（常驻信息里写着没接，server/engine/platform-status.ts），回答下面服务端照样给「连接 X / 上传表格」（offerMissing）。
//   第 1 轮（provider 层代答，durable/generation-params.ts 的 prefill）：start_build（接入数据）——进入接入模式；
//   第 2 轮：有内置模板的平台（Meta、Google Ads、GA4、Shopify，C 成熟连接）直接 save_integration——内置模板原样、只读，不出确认卡（乔布斯评审 P1-4，shared/connect-first.ts isStandardTemplateSave）；
//   第 3 轮：一段固定的说明——停在只有人能做的那一步（卡片上「去连接」填令牌），「上传表格」只作为次要的一句，不反问。
//   之后：人在抽屉里填令牌、发布 → 自动回到对话 → 集成卡片替用户说「接好了，接着答」→ 运行开始前按数据包默认口径生成公共本体 → 答完原问题。
//   第 3 轮的说法按平台写人要做的那一步（Google 授权 + developer token、Shopify 店铺地址 + Client ID，STEP）；Shopify 话里写了店铺就用它。
// Ptengine 走 MCP 授权：第 1 轮同样确定地进入接入（kind = mcp），之后由模型按接入技能接着做。
// 不走的情况：不是 Kumi 的顶层对话、在搭建里、@ 了 Agent、带附件或引用、没有接入权限（成员 / 查看者）、平台已经接好。
// 只在这句话点名了没接好的标准平台时才等意图判断（宽松写法，含小写的 meta：只决定等不等，结论不看它），别的运行不为它多等。
// 关掉：KUMI_CONNECT_FIRST=off。
import { inflateRows } from "../blobs/payload.ts";
import { createHash } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { RunRecord } from "./run-context.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { splitUserContent } from "../../shared/references.ts";
import { CONNECT_OFFER_EVENT, connectFirstPlatform, parseConnectOffer, shopFromText, shopifyShopOf, SHOPIFY_PLACEHOLDER_SHOP, standardIntegration, type ConnectOfferInfo } from "../../shared/connect-first.ts";
import { STANDARD_PLATFORMS } from "../../shared/ontology/standard-actions.ts";
import { looselyNamedStandard, type PlatformName } from "../../shared/platform-names.ts";
import type { IntentNow } from "./decide/submit.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { hostedPlatformOf } from "../integrations/hosted.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import type { PrefillReply } from "./durable/generation-params.ts";
import { onRunFinished } from "./run-hooks.ts";

const warn = (what: string, e: unknown) => console.warn(`[connect-first] ${what}：` + (e instanceof Error ? e.message : String(e)));

export type ConnectPlan = {
  runId: string;
  input: string;
  /** data：问到这个平台的数（收尾说接好后把这句答完）；connect：要接这个平台（收尾说接好后就能问） */
  asked?: "data" | "connect";
  platform: StandardPlatform;
  label: string;
  /** start_build 的种类：Ptengine 走 MCP，其余是系统集成 */
  kind: "integration" | "mcp";
  /** 能确定地建出来的集成（save_integration 的参数）；没有时第 1 轮之后交给模型 */
  integration: Record<string, unknown> | null;
  /**
   * 工作空间里已经有这个平台的集成、只是不能用（草稿 / 没连上 / 授权失效；r13：上一轮留下的草稿没被复用，模型又反问）：
   * 复用它——不再建，进入接入模式（target 是它），用不带参数的读动作试调用一次出「去连接」卡（probe），停在填令牌那一步。
   * 同平台有几个时取最近改过的那个。probe 为空（缺动作、写法不对）时第 1 轮之后交给模型按接入技能补
   */
  reuse?: { id: string; name: string; reauth: boolean; probe: string | null; /** 复用的集成的基础地址（托管 Shopify：店铺已知时收尾直接说「在 Shopify 安装」） */ baseUrl?: string };
  /** 用 Kumi 的平台应用授权（托管，server/integrations/hosted.ts）：收尾说点卡片上的「授权 X」，不再说建 OAuth 客户端 */
  hosted?: boolean;
  /** 发起人是工作空间所有者（整个工作空间共用的授权只有所有者能做；编辑者请所有者授权） */
  owner?: boolean;
  locale: Locale;
  ids: { start: string; save: string };
  /** 退出接入模式要用（拒绝 / 没接上时，乔布斯评审 P0-6） */
  ctx: RunRecord["ctx"];
  sessionId: string;
  /** 这次以「先不接」收尾了：运行结束时退出接入模式，页头、侧栏不再挂「正在接入」「搭建中」 */
  declined?: boolean;
};

const plans = new Map<string, ConnectPlan>();
export const connectPlanOf = (runId: string): ConnectPlan | undefined => plans.get(runId);
const callId = (runId: string, k: string) => `call_kc${createHash("sha256").update(runId).digest("hex").slice(0, 16)}${k}`;

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  if (content.length !== 1 || content[0]?.type !== "text") return null;
  return String(content[0].text ?? "");
};

/** 这次运行要不要先接后答：返回计划（并登记），不走返回 null。只读、不写库；出错一律不走 */
export async function planConnectFirst(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<ConnectPlan | null> {
  try {
    const plan = await decide(rec, content, tools);
    if (plan) plans.set(rec.runId, plan);
    return plan;
  } catch (e) {
    warn("判断先接后答失败，照常交给模型", e);
    return null;
  }
}

async function decide(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<ConnectPlan | null> {
  if ((process.env.KUMI_CONNECT_FIRST ?? "").trim().toLowerCase() === "off") return null;
  const tc = rec.tc;
  if (rec.parentRunId || tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || rec.mention?.role === "mentioned") return null;
  if (!tools.has("start_build")) return null;
  const { activeBuild, buildKindsFor } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return null;
  const text = textOf(content);
  if (text === null || !text.trim() || splitUserContent(text).refs.length) return null;
  // 点名了没接好的标准平台才等意图判断（宽松写法只决定等不等）；要不要代答、接哪个只看意图判断
  const named = looselyNamedStandard(text);
  if (!named.length) return null;
  const { platformStatus } = await import("./platform-status.ts");
  const missing = new Set((await platformStatus(tc)).missing.map((p) => p.standard).filter(Boolean));
  if (!named.some((p) => missing.has(p))) return null;
  // 点的是上一轮回答下面的「连接 X」（发来的就是那一轮 connect_offer 里服务端写好的那句，逐字一样）：确定是要接 X，不等意图判断
  // （真实复测 r14：新空间没有意图判断可用，点了按钮只是又发一句话，模型再现写一遍集成）
  const offered = await offeredPlatform(rec, text);
  // 「等你处理」里点了「补上」开的会话（缺什么自己提，流 g）：确定是要接这个平台，不等意图判断
  const filling = offered ? null : await (await import("../suggestions/fill.ts")).fillPlatformOf(rec.ctx.workspaceId, rec.sessionId).catch(() => null);
  const { submitIntent } = await import("./decide/submit.ts");
  const want = offered ? { platform: offered, asked: "connect" as const } : filling && named.includes(filling) ? { platform: filling, asked: "connect" as const } : connectFirstPlatform(await submitIntent(tc), text);
  if (!want || !missing.has(want.platform)) return null;
  const platform = want.platform;
  const kind = platform === "ptengine" ? "mcp" : "integration";
  if (!buildKindsFor(rec.ctx.role).includes(kind)) return null;
  // 这个平台在空间里没有可用的集成：没有集成，或者只有草稿 / 没连上 / 授权失效的（r13）
  const { platformSources } = await import("../ontology/packs/sources.ts");
  const [src] = await platformSources(rec.ctx, { platforms: [platform] });
  if (!src) return null;
  const usable = !!src.integration && src.integration.ready && src.integration.connected && !src.integration.missing.length && !src.integration.mismatched.length;
  if (usable) return null;
  let reuse: ConnectPlan["reuse"];
  let reuseHosted = false;
  if (src.integration) {
    const found = await reusableIntegration(rec.ctx, platform);
    if (!found) return null;
    const { pick, integ } = found;
    let reauth = false;
    let probe: string | null = null;
    if (kind === "integration" && !pick.missing.length && !pick.mismatched.length) {
      const { probeAction } = await import("../integrations/copy.ts");
      probe = probeAction(integ.data)?.name ?? null;
      const { connectionOf } = await import("../integrations/credentials.ts");
      const conn = await connectionOf(rec.ctx, integ as never).catch(() => null);
      reauth = !!conn?.needsReauth;
      reuseHosted = !!conn?.hosted;
    }
    reuse = { id: pick.id, name: pick.name, reauth, probe, ...(typeof (integ.data as { baseUrl?: unknown })?.baseUrl === "string" ? { baseUrl: (integ.data as { baseUrl: string }).baseUrl } : {}) };
  } else if (!src.problems.some((p) => p.code === "integration_missing")) return null;
  const { basisLang } = await import("../ontology/basis.ts");
  const lang = await basisLang(tc);
  const locale: Locale = lang === "en" ? "en" : lang === "ja" ? "ja" : "zh";
  // Shopify：话里写了 xxx.myshopify.com（或后台网址）就直接用这家店，没写时用占位店铺、人在「去连接」第一步填
  const shop = platform === "shopify" ? shopFromText(text) : null;
  const def = kind === "integration" ? standardIntegration(platform, shop ? { shop } : {}) : null;
  return {
    runId: rec.runId,
    input: text,
    asked: want.asked,
    platform,
    label: platformLabel(platform, platform),
    kind,
    integration: reuse ? null : (def as Record<string, unknown> | null),
    ...(reuse ? { reuse } : {}),
    hosted: reuse ? reuseHosted : !!(def && hostedPlatformOf(def as never)),
    owner: rec.ctx.role === "owner",
    locale,
    ids: { start: callId(rec.runId, "s"), save: callId(rec.runId, "i") },
    ctx: rec.ctx,
    sessionId: rec.sessionId,
  };
}

/** 空间里这个平台可复用的集成：能直接连的（动作齐、写法对）优先；同样的取最近改过的 */
async function reusableIntegration(ctx: RunRecord["ctx"], platform: StandardPlatform) {
  const { platformCandidates } = await import("../ontology/packs/sources.ts");
  const { byPlatform, integrations } = await platformCandidates(ctx);
  const at = (id: string) => Number((integrations.get(id) as { updatedAt?: unknown } | undefined)?.updatedAt ?? 0);
  const pick = [...(byPlatform[platform] ?? [])].sort((a, b) => Number(a.missing.length + a.mismatched.length > 0) - Number(b.missing.length + b.mismatched.length > 0) || at(b.id) - at(a.id))[0];
  const integ = pick ? integrations.get(pick.id) : undefined;
  return pick && integ ? { pick, integ } : null;
}

export type ConnectOfferOutcome =
  | { integration: { id: string; name: string; status: "draft" | "ready"; connected: boolean }; connectUrl: string }
  | { fallback: "ask"; prompt: string };

/**
 * 回答下面的「连接 X」（真实复测 r15 第 9 项：按钮替用户发一句话、再等模型 42 秒，才给出「去连接」）：不发消息，服务端直接做先接后答里确定的那两步——
 * 复用这个平台在空间里的集成（草稿 / 没连上的，同 decide 的挑法），没有就按内置只读模板建（standardIntegration，与 save_integration 免确认卡同一条件：
 * 模板原样、只读，唯一的卡点是填凭据，乔布斯评审 P1-4）；进入接入模式（目标是它：填好凭据、试调用通过自动发布，server/integrations/auto-publish.ts），
 * 把集成记到那一轮的「连接 X」上（connect_offer 事件，界面接着在那里挂集成卡片、接好后替用户说「接好了，接着答」）。界面拿到集成就直接打开填凭据的抽屉。
 * 只认这个会话最近一轮服务端给过、发起人能接入的「连接 X」；没有内置模板的平台（Ptengine 走 MCP 授权、TikTok 这类没有数据包的）
 * 返回 fallback：界面照旧替用户说那句话，由模型按接入技能接着做
 */
export async function connectFromOffer(ctx: RunRecord["ctx"], sessionId: string, platform: string): Promise<ConnectOfferOutcome> {
  const { fail } = await import("../store.ts");
  const { buildKindsFor } = await import("./build-modes.ts");
  if (!buildKindsFor(ctx.role).includes("integration")) fail(403, "接入数据要编辑者或所有者来做");
  const { repo } = await import("../db/data-source.ts");
  const { Events, Runs } = await import("../db/entities.ts");
  // 最近一轮顶层运行（子运行的 parentRunId 有值；老数据里顶层的是 NULL 或空串）
  const last = (await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId }, order: { createdAt: "DESC" }, take: 20, select: { id: true, parentRunId: true } })).find((r) => !r.parentRunId);
  const ev = last ? await inflateRows(ctx.workspaceId, await repo(Events).find({ where: { workspaceId: ctx.workspaceId, runId: last.id, type: CONNECT_OFFER_EVENT }, order: { id: "DESC" }, take: 1, select: { id: true, data: true } }), "data") : [];
  let info: ConnectOfferInfo | null = null;
  try {
    info = ev[0] ? parseConnectOffer(JSON.parse(String(ev[0].data))) : null;
  } catch {
    info = null;
  }
  const offer = info?.offers.find((o) => o.key === platform && o.canConnect);
  if (!info || !offer || !last) fail(409, "这一轮没有「连接 {platform}」", { platform });
  const std = platform in STANDARD_PLATFORMS && !STANDARD_PLATFORMS[platform as StandardPlatform].transport ? (platform as StandardPlatform) : null;
  const started = std ? await startStandardConnect(ctx, sessionId, std) : null;
  if (!started) return { fallback: "ask", prompt: offer!.prompt };
  // 那一轮的「连接 X」记上这个集成（重新打开会话也认得：卡片接着跟踪它）
  const next: ConnectOfferInfo = { ...info!, offers: info!.offers.map((o) => (o.key === platform ? { ...o, integration: { id: started.integration.id, name: started.integration.name } } : o)) };
  await repo(Events).insert({ workspaceId: ctx.workspaceId, runId: last!.id, type: CONNECT_OFFER_EVENT, data: JSON.stringify(next), createdAt: Date.now() });
  return started;
}

/**
 * 在会话里确定地接一个有内置只读模板的平台（「连接 X」与对话式上手的「一键授权」共用）：复用这个平台在空间里的集成（草稿 / 没连上的），
 * 没有就按内置只读模板建；进入接入模式（目标是它：填好凭据、试调用通过自动发布，server/integrations/auto-publish.ts）。
 * 没有内置模板的平台返回 null（调用方让 Kumi 按接入技能在对话里接）。要能接入数据（编辑者以上），调用方先查
 */
export async function startStandardConnect(ctx: RunRecord["ctx"], sessionId: string, std: StandardPlatform): Promise<Extract<ConnectOfferOutcome, { connectUrl: string }> | null> {
  const { buildKindsFor, startBuild, syncRunBuild } = await import("./build-modes.ts");
  const { fail } = await import("../store.ts");
  if (!buildKindsFor(ctx.role).includes("integration")) fail(403, "接入数据要编辑者或所有者来做");
  const { repo } = await import("../db/data-source.ts");
  const { Sessions } = await import("../db/entities.ts");
  let integ = (await reusableIntegration(ctx, std))?.integ as { id: string; name: string; data: unknown } | undefined;
  if (!integ) {
    const def = standardIntegration(std);
    if (!def) return null;
    const { addResource, validateResource } = await import("../store.ts");
    const { name, ...rest } = def;
    // 标识被占着（回收站里还留着删掉的那个也算，r15 走查）：依次换 meta-ads-2、-3…（平台按动作认，标识不影响复用与自动发布）
    for (let n = 1; !integ; n++) {
      const data = await validateResource(ctx, "integration", { ...rest, slug: n === 1 ? rest.slug : `${rest.slug}-${n}`, status: "draft" });
      try {
        integ = (await addResource(ctx, "integration", name, data)) as never;
      } catch (e) {
        if (n >= 9 || (e as { status?: number }).status !== 409) throw e;
      }
    }
  }
  const it = integ!;
  const build = await startBuild(ctx, sessionId, "integration", { id: it.id, name: it.name }, undefined, { keepName: true });
  const s = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, activeRun: true } });
  if (s?.activeRun) await syncRunBuild(s.activeRun, build);
  const { connectionOf } = await import("../integrations/credentials.ts");
  const conn = await connectionOf(ctx, it as never).catch(() => null);
  const { integrationConnectUrl } = await import("./tools.ts");
  const status = (it.data as { status?: string } | null)?.status === "ready" ? "ready" : "draft";
  return { integration: { id: it.id, name: it.name, status, connected: !!conn?.connected }, connectUrl: integrationConnectUrl(it.id) };
}

/**
 * 这句话是不是这个会话上一轮回答下面「连接 X」按钮替用户发的那句（connect_offer 里的 prompt，逐字相同、发起人能接入）：是的话返回平台。
 * 只比对服务端自己写的那句话，不认用户的说法。读不到按不是
 */
async function offeredPlatform(rec: RunRecord, text: string): Promise<StandardPlatform | null> {
  try {
    const { repo } = await import("../db/data-source.ts");
    const { Events, Runs } = await import("../db/entities.ts");
    const { Not } = await import("typeorm");
    const [prev] = await repo(Runs).find({ where: { workspaceId: rec.ctx.workspaceId, sessionId: rec.sessionId, id: Not(rec.runId) }, order: { createdAt: "DESC" }, take: 1, select: { id: true } });
    if (!prev) return null;
    const ev = await inflateRows(rec.ctx.workspaceId, await repo(Events).find({ where: { workspaceId: rec.ctx.workspaceId, runId: prev.id, type: CONNECT_OFFER_EVENT }, order: { id: "DESC" }, take: 1, select: { id: true, data: true } }), "data");
    const info = ev[0] ? parseConnectOffer(JSON.parse(String(ev[0].data))) : null;
    const hit = info?.offers.find((o) => o.canConnect && o.prompt === text.trim());
    const key = hit?.key as StandardPlatform | undefined;
    return key && key in STANDARD_PLATFORMS ? key : null;
  } catch (e) {
    warn("读上一轮的「连接」按钮失败，按没点处理", e);
    return null;
  }
}

/** 这句话本身就是在要接入（「连接 X」替你说的那句是 msg 源文案「帮我接入 {platform} 的数据」的译文） */
// i18n-ignore：按用户的话认「要接入」（快路：没命中只是回答下面多一行「X 的数据还没接入」和按钮，不影响回答；别的语言由意图判断的 connect_platform 认）
const ASKS_TO_CONNECT = /接入|连接|接通|接进来|connect|接続/i;

/** 意图判断判成这些类时不是在要数：不给「X 的数据还没接入」那一行与按钮 */
export const notAskingData = (intent: IntentNow | null): boolean =>
  !!intent && (["ask_definition", "chat", "copywriting", "wish"].includes(intent.value) || intent.value.startsWith("build:") || intent.value.startsWith("connect_platform:"));

/**
 * 问到、但空间里没接好的平台（隐藏提示按专名认出、再和常驻的接入状态对过，server/engine/intent-hints.ts）：回答下面服务端固定写一行
 * 「X 的数据还没接入」、给「连接 X / 上传表格」（运行事件 connect_offer，会话详情 runs[].connectOffer；乔布斯评审 P1-3、跟进 Q6-missing）。
 * 要不要给看意图判断（任何语言一样，WP13）：判成问定义、闲聊、写文案、搭建、愿望、要接平台时不给；拿不准时照给（只是多一行和按钮，回答照常）。
 * 不靠检查模型写没写；在搭建里、子运行里、先接后答的运行里、本身就在说「接入 X」时不给。成员 / 查看者只有「上传表格」
 */
export async function offerMissing(rec: RunRecord, platforms: PlatformName[], text: string, intent: IntentNow | null): Promise<void> {
  const tc = rec.tc;
  if (!platforms.length || !text || ASKS_TO_CONNECT.test(text) || notAskingData(intent) || rec.parentRunId || tc.ontologyEval || rec.mention?.role === "mentioned" || plans.has(rec.runId)) return;
  const { activeBuild, buildKindsFor } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return;
  const prev = rec.connectOffer?.offers ?? [];
  const add = platforms.filter((p) => !prev.some((o) => o.key === p.key));
  if (!add.length) return;
  const { basisLang } = await import("../ontology/basis.ts");
  const lang = await basisLang(tc);
  const locale: Locale = lang === "en" ? "en" : lang === "ja" ? "ja" : "zh";
  const canConnect = buildKindsFor(rec.ctx.role).includes("integration");
  const info: ConnectOfferInfo = {
    v: 1,
    offers: [...prev, ...add.map((p) => ({ key: p.key, label: p.label, prompt: cjkTight(translate(locale, msg("帮我接入 {platform} 的数据"), { platform: p.label })), canConnect }))].slice(0, 3),
  };
  rec.connectOffer = info;
  const { emit } = await import("../runtime.ts");
  emit(rec.ctx, rec.runId, CONNECT_OFFER_EVENT, info);
  // 缺什么自己提（流 g）：有内置模板的平台记一笔「建议补上」（同一轮模型再用 report_ontology_gap 记同一个平台只算一次）
  const { recordFromRun } = await import("../suggestions/record.ts");
  for (const p of add) if (p.standard) await recordFromRun({ ...tc, ctx: rec.ctx, sessionId: rec.sessionId, runId: rec.runId }, { kind: "connection", term: p.label, platform: p.standard });
}

/** 中日文平台名两边不留空格（「帮我接入 抖音 的数据」→「帮我接入抖音的数据」；TikTok 这类拉丁字母名照留） */
export const cjkTight = (t: string) => t.replace(/(?<=[\u3040-\u30ff\u4e00-\u9fff]) (?=[\u3040-\u30ff\u4e00-\u9fff])/g, "");

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const msgText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
const callsOf = (m: Msg): { id?: string; name?: string }[] => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as { type?: string; id?: string; name?: string }[]).filter((b) => b?.type === "toolCall") : []);

/**
 * 人在平台那边要做的那一步（按平台；Meta 沿用原来整句的说法）。只说去哪、做什么，细的步骤在「去连接」打开的抽屉里（shared/platform-guides.ts）
 */
const STEP: Partial<Record<StandardPlatform, string>> = {
  google_ads: msg("在上面的卡片上点「去连接」，按里面的步骤在 Google Cloud 建一个 OAuth 客户端、授权，再填 Google Ads 的 developer token（只读就够；这些只在集成页面里填，我看不到）"),
  ga4: msg("在上面的卡片上点「去连接」，按里面的步骤在 Google Cloud 建一个 OAuth 客户端并授权（只读就够；只在集成页面里填，我看不到）"),
  shopify: msg("在上面的卡片上点「去连接」，先填店铺地址，再在 Shopify 开发者后台建一个只读应用、装到店铺，把 Client ID 和 Client Secret 填进来（只在集成页面里填，我看不到）"),
};
/** Shopify 话里已经给了店铺（建好的就是那家店）：不再叫人填店铺地址（代码复核 Minor） */
const SHOPIFY_STEP_KNOWN = msg("在上面的卡片上点「去连接」，在 Shopify 开发者后台建一个只读应用、装到店铺，把 Client ID 和 Client Secret 填进来（只在集成页面里填，我看不到）");
const UPLOAD_HINT = msg("手上有导出的表格的话，也可以先在输入框上传，我按表算。");
/**
 * 用 Kumi 的平台应用授权（托管，ho）时人要做的那一步：所有者点卡片上的按钮、在平台页面点「允许 / 安装」；编辑者请所有者授权。
 * 不提 OAuth 客户端、developer token、Client ID（都由 Kumi 托管）
 */
const HOSTED_STEP: Partial<Record<StandardPlatform, string>> = {
  google_ads: msg("点上面卡片上的「授权 Google Ads」，在 Google 页面选能看到广告账户的账号、点「允许」（只读）"),
  ga4: msg("点上面卡片上的「授权 GA4」，选在 GA4 媒体资源上至少是「查看者」的 Google 账号、点「允许」（只读）"),
  shopify: msg("点上面卡片上的「去连接」，填店铺地址，再点「在 Shopify 安装」、在 Shopify 页面点「安装」（只读）"),
};
const HOSTED_SHOPIFY_KNOWN = msg("点上面卡片上的「在 Shopify 安装」，在 Shopify 页面点「安装」（只读）");
const HOSTED_STEP_EDITOR = msg("在上面的卡片上点「去连接」，请工作空间所有者用 Kumi 的应用授权 {platform}（只读，在平台页面点「允许」就好，不用建任何应用）");

type TextPlan = Pick<ConnectPlan, "label" | "input" | "locale" | "asked" | "hosted" | "owner"> & { platform?: StandardPlatform; integration?: Record<string, unknown> | null };

/** 这个平台人要做的那一步；Shopify 已经有真实店铺时不说「先填店铺地址」 */
function stepOf(plan: TextPlan): string | undefined {
  if (plan.hosted && plan.platform && HOSTED_STEP[plan.platform]) {
    if (!plan.owner) return translate(plan.locale, HOSTED_STEP_EDITOR, { platform: plan.label });
    const shop = plan.platform === "shopify" ? shopifyShopOf(plan.integration?.baseUrl) : null;
    if (shop && shop !== SHOPIFY_PLACEHOLDER_SHOP) return HOSTED_SHOPIFY_KNOWN;
    return HOSTED_STEP[plan.platform];
  }
  if (plan.platform === "shopify") {
    const shop = shopifyShopOf(plan.integration?.baseUrl);
    if (shop && shop !== SHOPIFY_PLACEHOLDER_SHOP) return SHOPIFY_STEP_KNOWN;
  }
  return plan.platform ? STEP[plan.platform] : undefined;
}

/** 收尾那段话（按界面语言）：停在人要做的那一步；「上传表格」只作为次要的一句。问数时说接好后把原问题答完，要接时说接好后就能问 */
export function connectFinalText(plan: TextPlan, approved: boolean, name: string): string {
  const p = { platform: plan.label, name, question: plan.input.trim().slice(0, 80) };
  const step = stepOf(plan);
  if (approved && step) {
    const head = translate(plan.locale, plan.asked === "connect" ? msg("「{name}」建好了，只差你来做一步：{step}。接好后就能直接问 {platform} 的数了。") : msg("「{name}」建好了，只差你来做一步：{step}。接好后我会直接把「{question}」答完。"), { ...p, step: translate(plan.locale, step) });
    return `${head}\n\n${translate(plan.locale, UPLOAD_HINT)}`;
  }
  if (plan.asked === "connect")
    return approved
      ? translate(plan.locale, msg("「{name}」建好了，只差你来做一步：在上面的卡片上点「去连接」，填 {platform} 的访问令牌（系统用户令牌、只读权限就够；只在集成页面里填，我看不到）。接好后就能直接问 {platform} 的数了。\n\n手上只有花费表的话，也可以先在输入框上传表格，我按表算。"), p)
      : translate(plan.locale, msg("好，先不接 {platform}。之后想接时说一声就行；手上有花费表的话，也可以在输入框上传，我按表算。"), p);
  return approved
    ? translate(plan.locale, msg("「{name}」建好了，只差你来做一步：在上面的卡片上点「去连接」，填 {platform} 的访问令牌（系统用户令牌、只读权限就够；只在集成页面里填，我看不到）。接好后我会直接把「{question}」答完。\n\n手上只有花费表的话，也可以先在输入框上传表格，我按表算。"), p)
    : translate(plan.locale, msg("好，先不接 {platform}。「{question}」要 {platform} 的数据：之后想接时说一声就行；手上有花费表的话，也可以在输入框上传，我按表算。"), p);
}

/** 复用已有集成时的收尾（按界面语言）：停在「去连接」填凭据 / 重新授权那一步 */
export function connectReuseText(plan: TextPlan, reuse: NonNullable<ConnectPlan["reuse"]>): string {
  const p = { platform: plan.label, name: reuse.name, question: plan.input.trim().slice(0, 80) };
  // 托管：授权失效时点卡片上的「重新授权」、在平台页面点「允许」就好（不用重填令牌）
  if (plan.hosted && reuse.reauth)
    return plan.asked === "connect"
      ? translate(plan.locale, msg("「{name}」的授权失效了：点上面卡片上的「重新授权」，在平台页面点「允许」就好。接好后就能接着问 {platform} 的数了。"), p)
      : translate(plan.locale, msg("「{name}」的授权失效了：点上面卡片上的「重新授权」，在平台页面点「允许」就好。接好后我会直接把「{question}」答完。"), p);
  const step = plan.hosted ? stepOf({ ...plan, integration: reuse.baseUrl ? { baseUrl: reuse.baseUrl } : null }) : plan.platform ? STEP[plan.platform] : undefined;
  if (!reuse.reauth && step) {
    const head = translate(plan.locale, plan.asked === "connect" ? msg("工作空间里已经有「{name}」，只是还没连上，我接着用它：{step}。填好、试调用通过会自动发布，接好后就能直接问 {platform} 的数了。") : msg("工作空间里已经有「{name}」，只是还没连上，我接着用它：{step}。填好、试调用通过会自动发布，接好后我会直接把「{question}」答完。"), { ...p, step: translate(plan.locale, step) });
    return `${head}\n\n${translate(plan.locale, UPLOAD_HINT)}`;
  }
  if (plan.asked === "connect")
    return reuse.reauth
      ? translate(plan.locale, msg("「{name}」的授权失效了：在上面的卡片上点「去连接」，重新填一份 {platform} 的访问令牌（或重新授权）。接好后就能接着问 {platform} 的数了。"), p)
      : translate(plan.locale, msg("工作空间里已经有「{name}」，只是还没连上，我接着用它：在上面的卡片上点「去连接」，填 {platform} 的访问令牌（系统用户令牌、只读权限就够；只在集成页面里填，我看不到）。填好、试调用通过会自动发布，接好后就能直接问 {platform} 的数了。\n\n手上只有花费表的话，也可以先在输入框上传表格，我按表算。"), p);
  return reuse.reauth
    ? translate(plan.locale, msg("「{name}」的授权失效了：在上面的卡片上点「去连接」，重新填一份 {platform} 的访问令牌（或重新授权）。接好后我会直接把「{question}」答完。"), p)
    : translate(plan.locale, msg("工作空间里已经有「{name}」，只是还没连上，我接着用它：在上面的卡片上点「去连接」，填 {platform} 的访问令牌（系统用户令牌、只读权限就够；只在集成页面里填，我看不到）。填好、试调用通过会自动发布，接好后我会直接把「{question}」答完。\n\n手上只有花费表的话，也可以先在输入框上传表格，我按表算。"), p);
}

/**
 * 这次请求要不要代答：只看请求里的消息，同一状态总给同一个答案（崩溃重放一致）。
 *   - 输入之后还没有助手消息：start_build；
 *   - 紧跟着是 start_build 的结果（成功）、能确定地建集成、这一轮有 save_integration：save_integration（出确认卡）；
 *   - 紧跟着是 save_integration 的结果：收尾的话（允许了 → 去连接；拒绝了 → 先不接）；
 *   - 其余：null，照常发给模型。
 */
export function connectPrefill(plan: ConnectPlan): (context: unknown) => PrefillReply | null {
  return (context) => {
    try {
      const messages = (context as { messages?: Msg[] })?.messages;
      if (!Array.isArray(messages)) return null;
      let at = -1;
      const input = plan.input.trim();
      for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.role === "user" && msgText(messages[i].content).trim().startsWith(input)) {
          at = i;
          break;
        }
      if (at < 0) return null;
      const after = messages.slice(at + 1).filter((m) => m?.role === "assistant" || m?.role === "toolResult");
      const names = new Set(getCurrentTools(messages as never).map((t) => t?.name));
      const reuse = plan.reuse;
      if (!after.length)
        return names.has("start_build") ? [{ id: plan.ids.start, name: "start_build", arguments: { kind: plan.kind, name: reuse?.name ?? plan.label, ...(reuse ? { id: reuse.id } : {}) } }] : null;
      const [a, t, a2, t2, ...rest] = after;
      if (!a || !t || callsOf(a).length !== 1 || callsOf(a)[0].id !== plan.ids.start || t.toolCallId !== plan.ids.start) return null;
      if (t.isError) return null;
      if (reuse) {
        // 复用：试调用一次（没连上时结果带 needsConnection，界面出「去连接」卡），然后停在填令牌那一步
        if (!reuse.probe) return null;
        if (!a2) return names.has("test_integration") ? [{ id: plan.ids.save, name: "test_integration", arguments: { id: reuse.id, action: reuse.probe } }] : null;
        if (rest.length || !t2 || callsOf(a2).length !== 1 || callsOf(a2)[0].id !== plan.ids.save || t2.toolCallId !== plan.ids.save || t2.isError) return null;
        // 其实已经连上了（只是草稿等）：交给模型
        if (!/"needsConnection"\s*:\s*true/.test(msgText(t2.content))) return null;
        return { text: connectReuseText(plan, reuse) };
      }
      if (!plan.integration) return null;
      if (!a2) return names.has("save_integration") ? [{ id: plan.ids.save, name: "save_integration", arguments: plan.integration }] : null;
      if (rest.length || !t2 || callsOf(a2).length !== 1 || callsOf(a2)[0].id !== plan.ids.save || t2.toolCallId !== plan.ids.save) return null;
      const result = msgText(t2.content);
      // 确认卡上拒绝了、超时了：不再代答建集成，按确定的说法收尾；工具出别的错时交给模型处理
      const declined = t2.isError && /用户拒绝|审批超时/.test(result);
      if (t2.isError && !declined) return null;
      if (declined) plan.declined = true;
      return { text: connectFinalText(plan, !t2.isError, String(plan.integration.name ?? plan.label)) };
    } catch (e) {
      warn("代答判断出错，照常交给模型", e);
      return null;
    }
  };
}

onRunFinished(async (e) => {
  const plan = plans.get(e.runId);
  plans.delete(e.runId);
  // 拒绝了接入：退出接入模式（不再挂「正在接入 · 结束接入」「搭建中」），乔布斯评审 P0-6
  if (plan?.declined) {
    await import("./build-modes.ts")
      .then((m) => m.endBuild(plan.ctx, plan.sessionId, "ended", e.runId))
      .catch((err) => warn("拒绝接入后退出接入模式失败", err));
    return;
  }
  // 模型自己走的接入也一样：接入模式里还什么都没建（目标没有 id），这一轮人在确认卡上点了「拒绝」——就是不接了，退出接入模式
  if (e.status !== "completed" || e.demo) return;
  try {
    const m = await import("./build-modes.ts");
    const b = await m.readSessionBuild(e.workspaceId, e.sessionId);
    if (!b?.active || (b.kind !== "integration" && b.kind !== "mcp") || b.target?.id) return;
    const { repo } = await import("../db/data-source.ts");
    const { Actions } = await import("../db/entities.ts");
    const rejected = await repo(Actions).count({ where: { workspaceId: e.workspaceId, runId: e.runId, status: "rejected" } });
    if (!rejected) return;
    // 拒绝之后模型在这一轮里又建了（重新提交并允许）：目标就有 id 了，上面已经返回
    await m.endBuild({ workspaceId: e.workspaceId, userId: e.userId, role: "editor" } as never, e.sessionId, "ended", e.runId);
  } catch (err) {
    warn("拒绝接入后退出接入模式失败", err);
  }
});
/** 测试用 */
export const _connectPlans = plans;
