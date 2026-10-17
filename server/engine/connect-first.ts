// 先接后答（fix/answer-first-real，真实复测 r11 B）：用户问到的数要某个平台的数据、而工作空间里还没有这个平台的集成时，
// 这次运行不交给模型决定要不要反问（真实模型给了「两条路，你想走哪条？」），由服务端按确定规则直接发起接入：
//   第 1 轮（provider 层代答，durable/generation-params.ts 的 prefill）：start_build（接入数据）——进入接入模式；
//   第 2 轮：能确定地建出来的平台（Meta：标准只读动作 + 系统用户令牌）直接 save_integration——内置模板原样、只读，不出确认卡（乔布斯评审 P1-4，shared/connect-first.ts isStandardTemplateSave）；
//   第 3 轮：一段固定的说明——停在只有人能做的那一步（卡片上「去连接」填令牌），「上传表格」只作为次要的一句，不反问。
//   之后：人在抽屉里填令牌、发布 → 自动回到对话 → 集成卡片替用户说「接好了，接着答」→ 运行开始前按数据包默认口径生成公共本体 → 答完原问题。
// 其余平台（Shopify 要店铺域名、Google Ads 要开发者令牌、GA4 要媒体资源、Ptengine 走 MCP 授权）：第 1 轮同样确定地进入接入，之后由模型按接入技能接着做。
// 不走的情况：不是 Kumi 的顶层对话、在搭建里、@ 了 Agent、带附件或引用、没有接入权限（成员 / 查看者）、平台已经有集成（没连上的由集成卡片 / 首页处理）。
// 关掉：KUMI_CONNECT_FIRST=off。
import { createHash } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { RunRecord } from "./run-context.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { splitUserContent } from "../../shared/references.ts";
import { asksForData, CONNECT_OFFER_EVENT, mentionedPlatforms, recognizePlatformNeed, standardIntegration, type ConnectOfferInfo } from "../../shared/connect-first.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import type { PrefillReply } from "./durable/generation-params.ts";
import { onRunFinished } from "./run-hooks.ts";

const warn = (what: string, e: unknown) => console.warn(`[connect-first] ${what}：` + (e instanceof Error ? e.message : String(e)));

export type ConnectPlan = {
  runId: string;
  input: string;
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
  reuse?: { id: string; name: string; reauth: boolean; probe: string | null };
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
    // 没走先接后答（例如还点名了别的平台）：问到的平台里有没接上的，回答下面给「连接 X」「上传表格」两个按钮（乔布斯评审 P1-3）
    else await offerConnect(rec, content).catch((e) => warn("算缺平台的按钮失败", e));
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
  const platform = recognizePlatformNeed(text);
  if (!platform) return null;
  const kind = platform === "ptengine" ? "mcp" : "integration";
  if (!buildKindsFor(rec.ctx.role).includes(kind)) return null;
  // 这个平台在空间里没有可用的集成：没有集成，或者只有草稿 / 没连上 / 授权失效的（r13）
  const { platformSources, platformCandidates } = await import("../ontology/packs/sources.ts");
  const [src] = await platformSources(rec.ctx, { platforms: [platform] });
  if (!src) return null;
  const usable = !!src.integration && src.integration.ready && src.integration.connected && !src.integration.missing.length && !src.integration.mismatched.length;
  if (usable) return null;
  let reuse: ConnectPlan["reuse"];
  if (src.integration) {
    const { byPlatform, integrations } = await platformCandidates(rec.ctx);
    const cands = byPlatform[platform];
    // 能直接连的（动作齐、写法对）优先；同样的取最近改过的
    const at = (id: string) => Number((integrations.get(id) as { updatedAt?: unknown } | undefined)?.updatedAt ?? 0);
    const pick = [...cands].sort((a, b) => Number(a.missing.length + a.mismatched.length > 0) - Number(b.missing.length + b.mismatched.length > 0) || at(b.id) - at(a.id))[0];
    if (!pick) return null;
    const integ = integrations.get(pick.id)!;
    let reauth = false;
    let probe: string | null = null;
    if (kind === "integration" && !pick.missing.length && !pick.mismatched.length) {
      const { probeAction } = await import("../integrations/copy.ts");
      probe = probeAction(integ.data)?.name ?? null;
      const { connectionOf } = await import("../integrations/credentials.ts");
      reauth = !!(await connectionOf(rec.ctx, integ as never).catch(() => null))?.needsReauth;
    }
    reuse = { id: pick.id, name: pick.name, reauth, probe };
  } else if (!src.problems.some((p) => p.code === "integration_missing")) return null;
  const { basisLang } = await import("../ontology/basis.ts");
  const lang = await basisLang({ ...tc, userText: text });
  const locale: Locale = lang === "en" ? "en" : lang === "ja" ? "ja" : "zh";
  const def = kind === "integration" ? standardIntegration(platform) : null;
  return {
    runId: rec.runId,
    input: text,
    platform,
    label: platformLabel(platform, platform),
    kind,
    integration: reuse ? null : (def as Record<string, unknown> | null),
    ...(reuse ? { reuse } : {}),
    locale,
    ids: { start: callId(rec.runId, "s"), save: callId(rec.runId, "i") },
    ctx: rec.ctx,
    sessionId: rec.sessionId,
  };
}

/**
 * 缺平台时的按钮：这句话在问数、点名的平台里有在空间里没有可用集成的（有数据包的按 platformSources 判断，其余看有没有名字 / 标识对得上的集成），
 * 就发运行事件 connect_offer（会话详情 runs[].connectOffer），界面在回答下面放「连接 X」「上传表格」。不改模型看到的内容
 */
async function offerConnect(rec: RunRecord, content: unknown): Promise<void> {
  const tc = rec.tc;
  if (rec.parentRunId || tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || rec.mention?.role === "mentioned") return;
  const { activeBuild, buildKindsFor } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return;
  const text = textOf(content);
  // 本身就是在要接入（点了「连接 X」替你说的那句、或自己说「接入 X」）：不再给按钮
  if (!text || ASKS_TO_CONNECT.test(text)) return;
  const named = mentionedPlatforms(text);
  if (!named.length) return;
  const { platformSources } = await import("../ontology/packs/sources.ts");
  const { resources } = await import("../store");
  const integs = (await resources(rec.ctx, "integration")) as { name: string; data?: { slug?: string } }[];
  const missing: { key: string; label: string }[] = [];
  for (const n of named) {
    if (n.standard) {
      const [src] = await platformSources(rec.ctx, { platforms: [n.standard] });
      const ok = !!src?.integration && src.integration.ready && src.integration.connected && !src.integration.missing.length && !src.integration.mismatched.length;
      if (!ok) missing.push(n);
    } else if (!integs.some((r) => `${r.name} ${r.data?.slug ?? ""}`.toLowerCase().includes(n.key) || r.name.includes(n.label))) missing.push(n);
  }
  if (!missing.length) return;
  const { basisLang } = await import("../ontology/basis.ts");
  const lang = await basisLang({ ...tc, userText: text });
  const locale: Locale = lang === "en" ? "en" : lang === "ja" ? "ja" : "zh";
  const canConnect = buildKindsFor(rec.ctx.role).includes("integration");
  const info: ConnectOfferInfo = { v: 1, offers: missing.slice(0, 3).map((m) => ({ key: m.key, label: m.label, prompt: cjkTight(translate(locale, msg("帮我接入 {platform} 的数据"), { platform: m.label })), canConnect })) };
  rec.connectOffer = info;
  const { emit } = await import("../runtime.ts");
  emit(rec.ctx, rec.runId, CONNECT_OFFER_EVENT, info);
}

/** 这句话本身就是在要接入（「连接 X」替你说的那句是 msg 源文案「帮我接入 {platform} 的数据」的译文） */
// i18n-ignore：按用户的话认「要接入」（快路：没命中只是回答下面多一行「X 的数据还没接入」和按钮，不影响回答）
const ASKS_TO_CONNECT = /接入|连接|接通|接进来|connect|接続/i;

/**
 * 隐藏提示认出的「问到、但空间里没有集成」的平台（server/engine/intent-hints.ts 的 missingPlatforms）：并进这次运行的「连接 X / 上传表格」，
 * 界面在回答下面写固定的一行「X 的数据还没接入」（不靠检查模型写没写，任何语言都一样；乔布斯评审跟进 Q6-missing）。
 * offerConnect 已经给过同一个平台（按平台名认，「抖音」与「TikTok」算同一个）就不再加；在搭建里、子运行里不给
 */
export async function offerMissingPlatforms(rec: RunRecord, names: string[], text: string): Promise<void> {
  const tc = rec.tc;
  if (!names.length || !text || !asksForData(text) || ASKS_TO_CONNECT.test(text) || rec.parentRunId || tc.ontologyEval || rec.mention?.role === "mentioned") return;
  const { activeBuild, buildKindsFor } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return;
  const { MISSING_PLATFORMS } = await import("../../shared/missing-data.ts");
  const prev = rec.connectOffer?.offers ?? [];
  const same = (name: string, label: string) => label === name || !!MISSING_PLATFORMS.find(([n]) => n === name)?.[1].test(label);
  const add = names.filter((n) => !prev.some((o) => same(n, o.label)));
  if (!add.length) return;
  const { basisLang } = await import("../ontology/basis.ts");
  const lang = await basisLang({ ...tc, userText: text });
  const locale: Locale = lang === "en" ? "en" : lang === "ja" ? "ja" : "zh";
  const canConnect = buildKindsFor(rec.ctx.role).includes("integration");
  const info: ConnectOfferInfo = {
    v: 1,
    offers: [...prev, ...add.map((n) => ({ key: `missing:${n}`, label: n, prompt: cjkTight(translate(locale, msg("帮我接入 {platform} 的数据"), { platform: n })), canConnect }))].slice(0, 3),
  };
  rec.connectOffer = info;
  const { emit } = await import("../runtime.ts");
  emit(rec.ctx, rec.runId, CONNECT_OFFER_EVENT, info);
}

/** 中日文平台名两边不留空格（「帮我接入 抖音 的数据」→「帮我接入抖音的数据」；TikTok 这类拉丁字母名照留） */
export const cjkTight = (t: string) => t.replace(/(?<=[\u3040-\u30ff\u4e00-\u9fff]) (?=[\u3040-\u30ff\u4e00-\u9fff])/g, "");

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const msgText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
const callsOf = (m: Msg): { id?: string; name?: string }[] => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as { type?: string; id?: string; name?: string }[]).filter((b) => b?.type === "toolCall") : []);

/** 收尾那段话（按用户的语言）：停在人要做的那一步；「上传表格」只作为次要的一句 */
export function connectFinalText(plan: Pick<ConnectPlan, "label" | "input" | "locale">, approved: boolean, name: string): string {
  const p = { platform: plan.label, name, question: plan.input.trim().slice(0, 80) };
  return approved
    ? translate(plan.locale, msg("「{name}」建好了，只差你来做一步：在上面的卡片上点「去连接」，填 {platform} 的访问令牌（系统用户令牌、只读权限就够；只在集成页面里填，我看不到）。接好后我会直接把「{question}」答完。\n\n手上只有花费表的话，也可以先在输入框上传表格，我按表算。"), p)
    : translate(plan.locale, msg("好，先不接 {platform}。「{question}」要 {platform} 的数据：之后想接时说一声就行；手上有花费表的话，也可以在输入框上传，我按表算。"), p);
}

/** 复用已有集成时的收尾（按用户的语言）：停在「去连接」填令牌 / 重新授权那一步 */
export function connectReuseText(plan: Pick<ConnectPlan, "label" | "input" | "locale">, reuse: NonNullable<ConnectPlan["reuse"]>): string {
  const p = { platform: plan.label, name: reuse.name, question: plan.input.trim().slice(0, 80) };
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
