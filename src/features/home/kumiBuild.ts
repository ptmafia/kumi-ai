/**
 * 从别的页面打开 Kumi（单一主助手批 2 S2-5，设计 §3.3 / §4.6）的纯函数：回首页、首页输入框预填一句话；
 * 入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 让 Kumi 完善）另外记下「搭建意图」——
 * 首页输入框上方显示一行说明（带 × 取消），第一条消息发出时 POST /sessions 带 build，会话一建好就在搭建模式里。
 * 不先建会话：没发消息就离开，不留空会话。有副作用的打开函数在 ./openKumi.ts。
 */
import type { Route } from "@/app/routes";
import { draftKey } from "@/features/conversation/drafts";
import { t } from "@/lib/i18n";
import { SESSION_BUILD_KINDS } from "../../../shared/assistant.ts";
import type { SessionBuild, SessionBuildKind } from "../../../shared/types";

export type BuildTarget = NonNullable<SessionBuild["target"]>;
/** 要搭什么（入口按钮给的） */
export type BuildRequest = { kind: SessionBuildKind; target?: BuildTarget };
/** 首页记下的搭建意图：at = 记下的时间（过期不用）；prefill = 入口按钮放进输入框的那句（取消标签时没改过就一起清掉） */
export type BuildIntent = BuildRequest & { at: number; prefill?: string };

/** 搭建意图放多久：超过就当没有（草稿还在，只是不再自动进搭建模式） */
export const BUILD_INTENT_TTL_MS = 24 * 60 * 60 * 1000;
export const buildIntentKey = (ws: string) => `kumi-build-intent:${ws}`;
/** 首页已经开着时，通知它重新读草稿与搭建意图 */
export const KUMI_LANDING_EVENT = "kumi:home-landing";

/**
 * 每种搭建在入口上的文案（设计 §4.6）。新增搭建类型（例如 mcp、skill）时在这里加一项；没加的类型用 GENERIC，照样能进搭建。
 *   prefill：入口按钮没给预填时的默认预填；action：输入框上方那行的动作；existing：在已有的东西上接着做时的动作；hint：说明。
 */
type KindCopy = { prefill: (target?: BuildTarget) => string; action: (target?: BuildTarget) => string; existing: (name: string) => string; hint: () => string };
const GENERIC: KindCopy = {
  prefill: () => "",
  action: () => t("搭建"),
  existing: (name) => t("完善「{name}」", { name }),
  hint: () => t("告诉 Kumi 你要做什么，它会一步步问你"),
};
const COPY: Partial<Record<SessionBuildKind, KindCopy>> = {
  ontology: {
    prefill: (tg) => (tg?.layer === "scenario" ? t("帮我新建一个场景本体，用来分析") : t("帮我新建一个本体")),
    action: (tg) => (tg?.layer === "scenario" ? (tg.name ? t("新建场景本体「{name}」", { name: tg.name }) : t("新建场景本体")) : t("新建本体")),
    existing: (name) => t("完善本体「{name}」", { name }),
    hint: () => t("告诉 Kumi 你要分析什么，它会一步步问你"),
  },
  app: {
    prefill: () => t("帮我新建一个应用"),
    action: () => t("entry::新建应用"),
    existing: (name) => t("修改应用「{name}」", { name }),
    hint: () => t("告诉 Kumi 你要做什么，它会一步步问你"),
  },
  integration: {
    prefill: () => t("帮我接入数据："),
    action: () => t("接入数据"),
    existing: (name) => t("完善集成「{name}」", { name }),
    hint: () => t("告诉 Kumi 你要接哪个平台，它会一步步问你"),
  },
  mcp: {
    prefill: () => t("帮我接入 MCP 服务："),
    action: () => t("接入 MCP"),
    existing: (name) => t("完善 MCP 连接「{name}」", { name }),
    hint: () => t("告诉 Kumi 你要接哪个 MCP 服务，它会一步步问你"),
  },
  skill: {
    prefill: () => t("帮我把这套做法写成技能："),
    action: () => t("创建技能"),
    existing: (name) => t("完善技能「{name}」", { name }),
    hint: () => t("告诉 Kumi 这套做法用在哪、怎么做，它会一步步问你"),
  },
};
const copyOf = (kind: SessionBuildKind) => COPY[kind] ?? GENERIC;

/** 入口按钮的默认预填 */
export const buildPrefill = (kind: SessionBuildKind, target?: BuildTarget): string => copyOf(kind).prefill(target);

function cleanTarget(raw: unknown): BuildTarget | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const id = str(r.id);
  const name = str(r.name);
  const layer = r.layer === "core" || r.layer === "scenario" ? r.layer : undefined;
  const out: BuildTarget = { ...(id ? { id } : {}), ...(name ? { name } : {}), ...(layer ? { layer } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/**
 * 落点：回首页（不点名 Agent，会话属于 Kumi）；文字放进首页草稿（没给文字且是搭建时用默认预填）。
 * intent：搭建时是要记下的意图；只是提问（build = null）时为 null，表示清掉之前没用掉的搭建意图。
 */
export function kumiLanding(ws: string, text: string, build: BuildRequest | null, now = Date.now()): { route: Route; draft: { key: string; text: string } | null; intent: BuildIntent | null } {
  const target = build ? cleanTarget(build.target) : undefined;
  const v = text.trim() || (build ? buildPrefill(build.kind, target) : "");
  return {
    route: { name: "home" },
    draft: v ? { key: draftKey(ws, "home"), text: v } : null,
    intent: build ? { kind: build.kind, ...(target ? { target } : {}), at: now, ...(v ? { prefill: v } : {}) } : null,
  };
}

/** 读存储里的搭建意图：认得的类型、没过期才用 */
export function parseBuildIntent(raw: string | null, now = Date.now()): BuildIntent | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (!SESSION_BUILD_KINDS.includes(r.kind as SessionBuildKind) || typeof r.at !== "number" || now - r.at > BUILD_INTENT_TTL_MS) return null;
  const target = cleanTarget(r.target);
  const prefill = typeof r.prefill === "string" && r.prefill.trim() ? r.prefill : undefined;
  return { kind: r.kind as SessionBuildKind, ...(target ? { target } : {}), at: r.at, ...(prefill ? { prefill } : {}) };
}

/** 取消搭建标签后输入框里留什么：还是入口放进来的那句（没改过）就清掉，改过就原样留下 */
export const draftAfterCancel = (draft: string, intent: Pick<BuildIntent, "prefill"> | null): string => (intent?.prefill && draft.trim() === intent.prefill.trim() ? "" : draft);

/** POST /sessions 的 build 部分（服务端只认 kind + target） */
export function sessionBuildBody(intent: BuildIntent | null): { build?: BuildRequest } {
  if (!intent) return {};
  return { build: { kind: intent.kind, ...(intent.target ? { target: intent.target } : {}) } };
}

/** 首页输入框上方那一行：「新建本体 · 告诉 Kumi 你要分析什么，它会一步步问你」 */
export function buildIntentNote(intent: BuildRequest & { at?: number }): string {
  const c = copyOf(intent.kind);
  const tg = intent.target;
  // 有 id：在已有的东西上接着做（让 Kumi 完善）；只有名字：新建时已经起好的名字
  const existing = tg?.id ? tg.name || tg.id : null;
  const action = existing ? c.existing(existing) : c.action(tg);
  const hint = existing ? t("告诉 Kumi 你要改什么，它会一步步问你") : c.hint();
  return `${action} · ${hint}`;
}

/** 选了搭建时输入框的占位：这种搭建该怎么开口（在已有的东西上接着做时写「告诉 Kumi 你要改什么」） */
export const buildIntentHint = (intent: BuildRequest): string => (intent.target?.id ? t("告诉 Kumi 你要改什么，它会一步步问你") : copyOf(intent.kind).hint());

// ---------------------------------------------------------------- 输入框「+」菜单（2026-10-13 二：能力放进输入框，显式选或按意图）
//
// 「让 Kumi 搭」：选了在输入框上方出现标签，发送时显式进入这种搭建（首页建会话时带 build，会话页先进入搭建再发）；不选时 Kumi 按意图进。
// 只放有权限的（不置灰）：搭建要编辑者以上；接入 MCP 只给所有者（与连接页同一条规则）。顺序按营销人最常用的排。
// 例子问题不放这里：首页「试试」按已有本体、最近会话、自建规则生成（server/home-suggestions.ts）。

type Role = "owner" | "editor" | "member" | "viewer";
const BUILD_LABEL: Record<SessionBuildKind, () => string> = {
  ontology: () => t("搭本体"),
  integration: () => t("接数据"),
  app: () => t("做应用"),
  skill: () => t("存成技能"),
  mcp: () => t("接入 MCP"),
};
const BUILD_ORDER: readonly SessionBuildKind[] = ["ontology", "integration", "app", "skill", "mcp"];

/** 这个角色在「+」里能选的搭建（没权限的不放） */
export function buildOptionsFor(role: Role): { id: SessionBuildKind; label: string }[] {
  if (role !== "owner" && role !== "editor") return [];
  return BUILD_ORDER.filter((k) => k !== "mcp" || role === "owner").map((k) => ({ id: k, label: BUILD_LABEL[k]() }));
}

/** 「+」标签与入口按钮共用的搭建名（标签上显示的） */
export const buildLabel = (kind: SessionBuildKind): string => BUILD_LABEL[kind]();

/**
 * 输入框上方的搭建标签：名字与「+」里的同名（入口按钮「新建本体」带来的也是「搭本体」，图标一样，一看就知道是同一件事），
 * 入口带来了对象时跟在后面（「接数据 · Shopify」「搭本体 · 场景本体」）；悬停写清这次要做什么（「完善集成「Shopify」 · 告诉 Kumi 你要改什么…」）。
 */
export function buildChip(intent: BuildRequest): { label: string; title: string } {
  const tg = intent.target;
  const what = tg?.name || (tg?.layer === "scenario" ? t("build-chip::场景本体") : "");
  return { label: what ? `${buildLabel(intent.kind)} · ${what}` : buildLabel(intent.kind), title: buildIntentNote(intent) };
}
