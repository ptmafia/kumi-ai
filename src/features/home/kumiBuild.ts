/**
 * 从别的页面打开 Kumi（单一主助手批 2 S2-5，设计 §3.3 / §4.6）的纯函数：回首页、首页输入框预填一句话；
 * 入口按钮（新建本体 / 新建场景本体 / 新建应用 / 接入数据 / 让 Kumi 完善）另外记下「搭建意图」——
 * 首页输入框上方显示一行说明（带 × 取消），第一条消息发出时 POST /sessions 带 build，会话一建好就在搭建模式里。
 * 不先建会话：没发消息就离开，不留空会话。有副作用的打开函数在 ./openKumi.ts。
 */
import type { Route } from "@/app/routes";
import { draftKey } from "@/features/conversation/drafts";
import { t } from "@/lib/i18n";
import type { SessionBuild, SessionBuildKind } from "../../../shared/types";
import { OFFICIAL_MODULES } from "../../../shared/modules/registry.ts";

export type BuildTarget = NonNullable<SessionBuild["target"]>;
/** 要搭什么（入口按钮给的） */
export type BuildRequest = { kind: SessionBuildKind; target?: BuildTarget };
/** 首页记下的搭建意图：at = 记下的时间；prefill = 入口按钮放进输入框的那句（取消标签时没改过就一起清掉） */
export type BuildIntent = BuildRequest & { at: number; prefill?: string };

/**
 * 入口按钮交给首页的搭建意图：只在内存里，交给下一次打开的首页一次，取走就清掉——不跨页面持久化
 * （走查 walk-final3：意图在本地存了 24 小时，点了入口没发送就离开，之后无关的提问也进了搭建模式）。
 */
const handoff = new Map<string, BuildIntent>();
/** 记下（null = 清掉没用掉的） */
export function postBuildIntent(ws: string, intent: BuildIntent | null): void {
  if (intent) handoff.set(ws, intent);
  else handoff.delete(ws);
}
/** 取走（只生效一次） */
export function takeBuildIntent(ws: string): BuildIntent | null {
  const v = handoff.get(ws) ?? null;
  handoff.delete(ws);
  return v;
}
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
  agent: {
    prefill: () => t("帮我新建一个 Agent，用来"),
    action: () => t("新建 Agent"),
    existing: (name) => t("修改 Agent「{name}」", { name }),
    hint: () => t("告诉 Kumi 这个 Agent 做什么、给谁用，它会一步步问你"),
  },
  skill: {
    prefill: () => t("帮我把这套做法写成技能："),
    action: () => t("新建技能"),
    existing: (name) => t("完善技能「{name}」", { name }),
    hint: () => t("告诉 Kumi 这套做法用在哪、怎么做，它会一步步问你"),
  },
  form: {
    prefill: () => t("帮我做一份表单，用来"),
    action: () => t("新建表单"),
    existing: (name) => t("修改表单「{name}」", { name }),
    hint: () => t("告诉 Kumi 这份表单收集什么、给谁填，它会先出题目给你确认"),
  },
  landing_page: {
    prefill: () => t("帮我做一个落地页，用来"),
    action: () => t("新建落地页"),
    existing: (name) => t("修改落地页「{name}」", { name }),
    hint: () => t("告诉 Kumi 这个落地页推什么、给谁看，它会先出版块给你确认"),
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
  ontology: () => t("新建本体"),
  integration: () => t("接入数据"),
  app: () => t("entry::新建应用"),
  skill: () => t("新建技能"),
  mcp: () => t("接入 MCP"),
  // 新建 Agent（2026-10-14 用户反馈：说了「创建 Agent」却被引去做了应用）：叫法与 ChatGPT「创建 GPT」、Copilot Studio「Create agent」、
  // 本产品其余各项（新建本体 / 新建应用 / 新建技能）一致；谁能选与「连接与能力 → Agent」的「让 Kumi 新建」一致（编辑者以上）
  agent: () => t("新建 Agent"),
  // Kumi 自带模块（表单 / 落地页）：模块开着时才在「+」里（buildOptionsFor 的 modules）
  form: () => t("新建表单"),
  landing_page: () => t("新建落地页"),
  plan: () => t("新建企划"),
};
/** Kumi 自带模块的搭建（按注册表顺序，shared/modules/registry.ts），排在应用前面 */
const MODULE_BUILD_ORDER: readonly SessionBuildKind[] = OFFICIAL_MODULES.map((m) => m.buildKind);
const BUILD_ORDER: readonly SessionBuildKind[] = ["ontology", "integration", ...MODULE_BUILD_ORDER, "app", "skill", "agent", "mcp"];
const MODULE_BUILDS: ReadonlySet<SessionBuildKind> = new Set(MODULE_BUILD_ORDER);

/**
 * 这个角色在「+」里能选的搭建（没权限的不放）。modules：工作空间里开着的 Kumi 自带模块（src/features/modules/entries.ts enabledModuleIds）——
 * 落地页 / 表单只在开着时出现（静态稿 01：「+ → 新建」组里落地页、表单在应用前面）
 */
export function buildOptionsFor(role: Role, modules: readonly SessionBuildKind[] = []): { id: SessionBuildKind; label: string }[] {
  if (role !== "owner" && role !== "editor") return [];
  return BUILD_ORDER.filter((k) => (k !== "mcp" || role === "owner") && (!MODULE_BUILDS.has(k) || modules.includes(k))).map((k) => ({ id: k, label: BUILD_LABEL[k]() }));
}

/** 「+」标签与入口按钮共用的搭建名（标签上显示的） */
export const buildLabel = (kind: SessionBuildKind): string => BUILD_LABEL[kind]();

/**
 * 输入框上方的搭建标签：名字与「+」里、页面按钮上的同名（一致性审查附录 A-4：页面按钮「新建本体」带来的标签也是「新建本体」，
 * 场景本体是「新建场景本体」，图标一样，一看就知道是同一件事）；入口带来了对象时跟在后面（「接入数据 · Shopify」）；
 * 悬停写清这次要做什么（「完善集成「Shopify」 · 告诉 Kumi 你要改什么…」）。
 */
export function buildChip(intent: BuildRequest): { label: string; title: string } {
  const tg = intent.target;
  const head = intent.kind === "ontology" && tg?.layer === "scenario" && !tg.id ? t("新建场景本体") : buildLabel(intent.kind);
  return { label: tg?.name ? `${head} · ${tg.name}` : head, title: buildIntentNote(intent) };
}
