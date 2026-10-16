// 先接后答（fix/answer-first-real，真实复测 r11 B）：用户问到的数要某个平台的数据、而工作空间里还没有这个平台的集成时，
// 这次运行不交给模型决定要不要反问（真实模型给了「两条路，你想走哪条？」），由服务端按确定规则直接发起接入：
//   第 1 轮（provider 层代答，durable/generation-params.ts 的 prefill）：start_build（接入数据）——进入接入模式；
//   第 2 轮：能确定地建出来的平台（Meta：标准只读动作 + 系统用户令牌）直接 save_integration——出集成确认卡，人点「允许」（确认）；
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
import { recognizePlatformNeed, standardIntegration } from "../../shared/connect-first.ts";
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
  locale: Locale;
  ids: { start: string; save: string };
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
  const platform = recognizePlatformNeed(text);
  if (!platform) return null;
  const kind = platform === "ptengine" ? "mcp" : "integration";
  if (!buildKindsFor(rec.ctx.role).includes(kind)) return null;
  // 工作空间里这个平台还没有任何集成（有了、只是没连上 / 没发布的，交给集成卡片与首页的卡点）
  const { platformSources } = await import("../ontology/packs/sources.ts");
  const [src] = await platformSources(rec.ctx, { platforms: [platform] });
  if (!src || src.integration || !src.problems.some((p) => p.code === "integration_missing")) return null;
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
    integration: def as Record<string, unknown> | null,
    locale,
    ids: { start: callId(rec.runId, "s"), save: callId(rec.runId, "i") },
  };
}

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
      if (!after.length) return names.has("start_build") ? [{ id: plan.ids.start, name: "start_build", arguments: { kind: plan.kind, name: plan.label } }] : null;
      const [a, t, a2, t2, ...rest] = after;
      if (!a || !t || callsOf(a).length !== 1 || callsOf(a)[0].id !== plan.ids.start || t.toolCallId !== plan.ids.start) return null;
      if (t.isError || !plan.integration) return null;
      if (!a2) return names.has("save_integration") ? [{ id: plan.ids.save, name: "save_integration", arguments: plan.integration }] : null;
      if (rest.length || !t2 || callsOf(a2).length !== 1 || callsOf(a2)[0].id !== plan.ids.save || t2.toolCallId !== plan.ids.save) return null;
      const result = msgText(t2.content);
      // 确认卡上拒绝了、超时了：不再代答建集成，按确定的说法收尾；工具出别的错时交给模型处理
      const declined = t2.isError && /用户拒绝|审批超时/.test(result);
      if (t2.isError && !declined) return null;
      return { text: connectFinalText(plan, !t2.isError, String(plan.integration.name ?? plan.label)) };
    } catch (e) {
      warn("代答判断出错，照常交给模型", e);
      return null;
    }
  };
}

onRunFinished(async (e) => {
  plans.delete(e.runId);
});
/** 测试用 */
export const _connectPlans = plans;
