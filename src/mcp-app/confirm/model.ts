// MCP Apps 确认卡的数据与规则（纯函数，可测）：宿主给的写工具结果 → 卡片要的东西；什么时候能在卡片里直接决定。
// 防自批（MCP 服务端设计 §7.2）：一次性确认凭据只从结果的 _meta["kumi/confirm"] 取，只放在内存变量里——
// 不写进 React 的展示数据、DOM、localStorage，也不出现在发给模型的上下文里。
import type { PreviewView } from "../../../shared/cards/types";
import type { PendingApproval } from "@/features/conversation/types";
import { t } from "@/lib/i18n";

/** 宿主自报的名字 → 给人看的名字（理由写「会一并告诉 X」；设计复核 I9） */
export function hostDisplayName(name: string | undefined | null): string {
  const n = String(name ?? "").trim().toLowerCase();
  if (n === "chatgpt" || n === "openai-mcp") return "ChatGPT";
  if (n.startsWith("claude")) return "Claude";
  return name && name.trim() ? name.trim() : t("对话里的 AI");
}

export type Risk = "low" | "medium" | "high";
export type CardStatus = "awaiting_confirmation" | "approved" | "rejected" | "expired" | "executed" | "failed";

/** 写工具结果（或 ask_kumi 的 needs_confirmation）里给卡片的部分；不含凭据 */
export type ToolResultInfo = {
  actionId: string;
  status: string | null;
  risk: Risk | null;
  confirmUrl: string | null;
  title: string | null;
  summary: string | null;
};

/** kumi_confirm_view 的结果（server/mcp-server/tools/run.ts confirmView；不含凭据） */
export type ConfirmCardView = {
  actionId: string;
  status: CardStatus;
  name: string;
  risk: Risk;
  args: unknown;
  preview: unknown;
  expiresAt: number | null;
  outcome: { status: string; message: string; data?: unknown } | null;
  confirmUrl: string;
  inline: boolean;
};

export type CardState =
  | { kind: "waiting" }
  | { kind: "loading"; info: ToolResultInfo }
  | { kind: "ready"; info: ToolResultInfo; view: ConfirmCardView }
  /** 读不到确认的数据（不是授权的人、找不到）：只给「在 Kumi 里确认」 */
  | { kind: "unavailable"; info: ToolResultInfo | null; message: string }
  /** 卡片上的决定被服务端拒了（凭据用过 / 过期 / 不是本人）：去 Kumi 里确认 */
  | { kind: "noPermission"; info: ToolResultInfo; view: ConfirmCardView; message: string };

type ToolResultLike = { content?: unknown; structuredContent?: unknown; _meta?: unknown; isError?: boolean };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const risk = (v: unknown): Risk | null => (v === "low" || v === "medium" || v === "high" ? v : null);

export const CONFIRM_META_KEY = "kumi/confirm";

/** 取出给卡片看的部分（不含凭据） */
export function toolResultInfo(r: ToolResultLike): ToolResultInfo | null {
  const sc = obj(r.structuredContent) ?? {};
  const meta = obj(obj(r._meta)?.[CONFIRM_META_KEY]);
  const actionId = str(meta?.actionId) ?? str(sc.actionId) ?? str(obj(sc.pending)?.actionId);
  if (!actionId) return null;
  const preview = obj(obj(sc.data)?.preview);
  return {
    actionId,
    status: str(sc.status),
    risk: risk(sc.risk) ?? risk(preview?.risk),
    confirmUrl: str(sc.confirmUrl) ?? str(sc.sessionUrl),
    title: str(preview?.title),
    summary: str(preview?.summary),
  };
}

/** 一次性确认凭据：只从 _meta 取（content、structuredContent 里有也不认——那是模型看得到的地方） */
export function confirmTokenOf(r: ToolResultLike): string | null {
  const meta = obj(obj(r._meta)?.[CONFIRM_META_KEY]);
  const token = str(meta?.confirmToken);
  return token && token.length <= 200 ? token : null;
}

/** kumi_confirm_view 的结果 → 视图；工具出错时给出人话原因 */
export function confirmViewOf(r: ToolResultLike): { view: ConfirmCardView } | { error: string } {
  if (r.isError) return { error: textOf(r) };
  const v = obj(r.structuredContent);
  if (!v || !str(v.actionId)) return { error: textOf(r) };
  const status = v.status as CardStatus;
  return {
    view: {
      actionId: String(v.actionId),
      status: ["awaiting_confirmation", "approved", "rejected", "expired", "executed", "failed"].includes(status) ? status : "awaiting_confirmation",
      name: str(v.name) ?? "",
      risk: risk(v.risk) ?? "high",
      args: v.args ?? {},
      preview: v.preview ?? null,
      expiresAt: typeof v.expiresAt === "number" ? v.expiresAt : null,
      outcome: obj(v.outcome) ? (v.outcome as ConfirmCardView["outcome"]) : null,
      confirmUrl: str(v.confirmUrl) ?? "",
      inline: v.inline === true,
    },
  };
}

/** 工具结果里的文字（出错时的人话） */
export function textOf(r: ToolResultLike): string {
  const c = Array.isArray(r.content) ? r.content : [];
  return c
    .map((x) => (obj(x)?.type === "text" ? String(obj(x)!.text ?? "") : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/**
 * 能不能在卡片里直接「允许 / 拒绝」：要同时有一次性凭据、服务端说这个宿主可以（已验证宿主 + 工作空间没关）、不是高风险、还在等确认。
 * 任何一条不满足，卡片上没有「允许」「拒绝」，只有「在 Kumi 里确认」。
 */
export function canDecideInline(view: ConfirmCardView, hasToken: boolean): boolean {
  return hasToken && view.inline && view.risk !== "high" && view.status === "awaiting_confirmation";
}

const isPreview = (v: unknown): v is PreviewView => !!v && typeof v === "object" && typeof (v as { component?: unknown }).component === "string" && Array.isArray((v as { editable?: unknown }).editable);

/** 卡片数据 → 会话里同一张确认卡的数据：每次都要人确认（不给「以后自动执行」） */
export function cardApproval(view: ConfirmCardView): PendingApproval {
  return {
    actionId: view.actionId,
    name: view.name,
    agentId: "",
    args: view.args,
    ...(isPreview(view.preview) ? { preview: view.preview } : {}),
    ...(view.expiresAt ? { expiresAt: view.expiresAt } : {}),
    alwaysAsk: true,
  };
}

/** decide 的结果 → 新状态与结果一句话 */
export function decideOutcome(r: ToolResultLike): { status: CardStatus | null; message: string | null; error: string | null } {
  if (r.isError) return { status: null, message: null, error: textOf(r) };
  const sc = obj(r.structuredContent) ?? {};
  const st = str(sc.status) as CardStatus | null;
  const outcome = obj(obj(sc.data)?.outcome);
  return { status: st, message: str(outcome?.message), error: null };
}

/** 决定后告诉模型的话：状态、结果一句话、用户写的理由（不含凭据） */
export function modelContextText(view: Pick<ConfirmCardView, "name">, status: string, outcome: string | null, reason?: string): string {
  const what =
    status === "executed" || status === "approved"
      ? t("用户在确认卡上允许了「{name}」。", { name: view.name })
      : status === "rejected"
        ? t("用户在确认卡上拒绝了「{name}」，没有执行。", { name: view.name })
        : status === "failed"
          ? t("用户允许了「{name}」，但执行失败了（没有重试）。", { name: view.name })
          : t("「{name}」的确认状态：{status}。", { name: view.name, status });
  return [what, outcome ? t("结果：{text}", { text: outcome }) : "", reason ? t("理由：{reason}", { reason }) : ""].filter(Boolean).join("\n");
}
