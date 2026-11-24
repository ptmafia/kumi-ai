/**
 * Hash 路由（spec §5.5）。全部是纯函数，不碰 window，方便测试。
 * 新格式都以 "#/" 开头；不以 "/" 开头的 hash 一律按旧格式 "#view/id" 解析，
 * 再映射成新路由，这样旧书签和旧页面里的 navigate(view, id) 调用都不会失效。
 */
/**
 * agents：Agent 是一种能力（单一主助手设计 §4.5，效果图 08b：放最后一个页签）。
 * 一致性审查附录 A-7 / A-10：没有「工具」「记忆」页签了——工具并进技能，团队记忆在「Kumi 助手」，Agent 记忆在 Agent 编辑页；
 * 旧地址 #/connections/tools 解析成技能页签、#/connections/memory 解析成「Kumi 助手」。系统集成放第一个（营销人最常用）。
 */
export const CONNECTION_TABS = ["integrations", "skills", "mcp", "agents"] as const;
export type ConnectionTab = (typeof CONNECTION_TABS)[number];
// 顺序即设置页左侧导航的顺序（计费设计 7.2：套餐与账单、用量排在成员后面；单一主助手效果图 10：Kumi 助手在最前）
// connected-apps：外部 AI 客户端（Claude、ChatGPT、Cursor……）经 MCP 连接 Kumi 的授权，所有角色都有（MCP 服务端设计 §4.7）
export const SETTINGS_TABS = ["assistant", "models", "members", "billing", "usage", "api-keys", "connected-apps", "publish", "sharing", "audit", "data", "personalization"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export const APP_TABS = ["discover", "mine", "installed"] as const;
export const EVAL_TABS = ["overview", "runs", "sets"] as const;
export type EvalTab = (typeof EVAL_TABS)[number];
export type AppTab = (typeof APP_TABS)[number];
/** Agent 编辑页的页签（与 src/features/agents/sections.ts 一致；scope「范围」是单一主助手批 3 的页签，先占位）：?tab= 打开这个页签；focus=model 再聚焦模型选择器 */
export const AGENT_TABS = ["basic", "scope", "capabilities", "advanced", "quality"] as const;
export type AgentTab = (typeof AGENT_TABS)[number];
/** 本体公共本体页 / 场景页的页签（docs/superpowers/specs/2026-10-10-ontology-design.md §5.1） */
export const ONTOLOGY_TABS = ["overview", "types", "links", "constraints", "metrics", "actions", "objects"] as const;
export type OntologyTab = (typeof ONTOLOGY_TABS)[number];
/** 全部会话页的类型筛选（默认是真实会话；评估会话从评估页进入，不在这里） */
export const SESSION_PAGE_KINDS = ["debug", "app", "api"] as const;
export type SessionPageKind = (typeof SESSION_PAGE_KINDS)[number];

/** 本体页打开就做的事（?open=）：publish 打开发布，pending 滚到「待处理」（单一主助手 S1-4：没有「绑定到 Agent」了） */
export const ONTOLOGY_OPEN = ["publish", "pending", "sync"] as const;
export type OntologyOpen = (typeof ONTOLOGY_OPEN)[number];
/** 自动化列表的筛选（效果图：全部 / 我建的 / 运行中 / 已暂停） */
export const AUTOMATION_TABS = ["all", "mine", "active", "paused"] as const;
export type AutomationTab = (typeof AUTOMATION_TABS)[number];
/** 应用设置页里的锚点 */
export const APP_SETTINGS_SECTIONS = ["sharing", "versions", "permissions"] as const;
export type AppSettingsSection = (typeof APP_SETTINGS_SECTIONS)[number];
/** Kumi 官方模块编辑器的页签（静态稿 03 / 04、06 / 07）：缺省是「编辑」；逻辑 / 外观 / 语言是编辑器左栏的另外三页 */
export const FORM_TABS = ["edit", "logic", "theme", "languages", "preview", "publish", "analytics"] as const;
export type FormTab = (typeof FORM_TABS)[number];
export const LANDING_PAGE_TABS = ["edit", "preview", "publish", "data", "optimize"] as const;
/** 站内触达编辑页的页签（不给 = 创意）：投放、数据（投放后才有）、创意的预览 */
/** b：创意页签看 A/B「两版创意」的版本 B（Task 32；#/onsite-messages/<id>/b） */
export const ONSITE_TABS = ["rules", "data", "preview", "b"] as const;
export type OnsiteTab = (typeof ONSITE_TABS)[number];
/** 编辑器打开时开着区块数据层（#/landing-pages/<id>/edit/data；发布页「在编辑器里看区块数据」→ 编辑器数据层 Task 15 读 route.section） */
export const LP_EDITOR_DATA_LAYER = "data";
/** 编辑器打开时看的是 A/B 测试的版本 B（#/landing-pages/<id>/edit/b；预览同样 #/landing-pages/<id>/preview/b）：「优化」页签「在编辑器里改版本 B」、新建测试后直接进 */
export const LP_EDITOR_VARIANT_B = "b";
export type LandingPageTab = (typeof LANDING_PAGE_TABS)[number];
/**
 * 打开区块数据层时定位到哪一块、按什么取数（#/landing-pages/<id>/edit/data?block=…&device=phone&from=…&to=…；企划构成里点数字过来，Task 17）：
 * block 是 data-pt-block；device 缺省 PC；from / to 都给时按这段日期（自定义），缺省「这一版上线以来」。
 */
export type LpDataAt = { block?: string; device?: "pc" | "phone"; from?: string; to?: string };
const LP_DAY = /^\d{4}-\d{2}-\d{2}$/;
function lpDataAt(query: string): LpDataAt | null {
  const q = new URLSearchParams(query);
  const block = q.get("block");
  const device = q.get("device");
  const from = q.get("from");
  const to = q.get("to");
  const at: LpDataAt = {
    ...(block && /^[A-Za-z0-9_-]{1,80}$/.test(block) ? { block } : {}),
    ...(device === "pc" || device === "phone" ? { device } : {}),
    ...(from && to && LP_DAY.test(from) && LP_DAY.test(to) && from <= to ? { from, to } : {}),
  };
  return Object.keys(at).length ? at : null;
}
/** 企划的三幕（docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.3）：诉求设计、构成、线框；缺省是诉求设计 */
export const PLAN_STEPS = ["requirements", "outline", "wireframe"] as const;
export type PlanStep = (typeof PLAN_STEPS)[number];

export type Route =
  /** ask：带着问题打开首页（帮助站「问 Kumi」#/?ask=<问题>）——预填进输入框，不自动发送（src/app/AskPrefillRedirect.tsx） */
  | { name: "home"; agentId?: string; ask?: string }
  | { name: "chat"; sessionId: string }
  /** q：搜索词；kind：类型筛选（⌘K「查看全部」带过来） */
  | { name: "sessions"; q?: string; kind?: SessionPageKind }
  /** Agent 编辑页。agentId = "new" 不是页面：打开 Kumi 新会话、预填「帮我新建一个 Agent，用来」（单一主助手设计 §4.5）；
   * tab：打开这个页签；focus：首页「去选择模型」→ 「基本」页签并聚焦模型（走查 K-05）。
   * Agent 列表不再是单独的页面：#/agents（含旧书签 #agents）解析成「连接与能力 → Agent」页签 */
  | { name: "agent"; agentId: string; tab?: AgentTab; focus?: "model" }
  /** id：打开页签里的某一项（系统集成详情）；q：搜索词（⌘K「查看全部」带过来） */
  /** back：从哪里来（站内地址，例如会话 #/c/xxx、模板对话框 #/ontology/core?start=1），集成抽屉里给「回到对话」 */
  | { name: "connections"; tab: ConnectionTab; id?: string; q?: string; back?: string }
  | {
      name: "assets";
      folderId?: string;
      /** 打开时带上的搜索词（⌘K 的「查看全部资产」） */ q?: string;
      /** 打开时选中的类型：「域名」（资产库的域名列表，发布页、档案详情、通知链过来）/「站内触达」（专用列，档案详情「在资产库查看」） */ kind?: "domain" | "onsite_message";
      /** 站内触达列表打开时选中的档案（档案详情一行计数链过来） */ profile?: string;
    }
  /** intent：打开后要做的事（A/B 测试判出胜者的提醒带 promote / keep：滚到结论处；Task 23） */
  | { name: "asset"; assetId: string; intent?: "promote" | "keep" }
  /** 资产库的「图片」视图（设计 2026-11-19 §3）：trash = 图片回收站；id = 打开这张图的详情 */
  | { name: "images"; trash?: true; id?: string }
  /** add：模型连接页打开时直接打开「添加模型连接」表单（首页「添加模型连接」） */
  | {
      name: "settings";
      tab: SettingsTab;
      add?: true;
      /** 「套餐与账单」：从付款页（Stripe Checkout / 测试付款页）跳回来的结果（计费 B7） */ checkout?: "success" | "cancel";
      /**
       * 「Kumi 助手 → 质量」页签（一致性审查附录 A-6：评估不再是侧栏一级入口）：tab 是质量概览 / 评估任务 / 评估集；
       * agentId 是评估对象（缺省 = Kumi，也可以选某个 Agent）。#/settings/assistant/quality[/runs|/sets][?agent=]
       */
      quality?: { tab: EvalTab; agentId?: string };
      /** 「Kumi 助手」：打开后定位到「默认模型」（对话里「换模型」，src/features/conversation/ModelNoticeLine.tsx）。#/settings/assistant?focus=model */
      focus?: "model";
    }
  | { name: "apps"; tab: AppTab }
  | { name: "store" }
  /** 等你处理（决策台）：要你拍板的事都在一页 */
  | { name: "decisions" }
  /** 平台管理 · 回答质量（质量把关按天的命中率，只读） */
  | { name: "quality" }
  /** 平台管理 · 试点（每个工作空间的三个成功指标、卡点与试点用户的反馈，只读） */
  | { name: "pilot" }
  /** 平台管理 · 域名健康（客户自定义域名每天对账的报告：分发 Worker 绑定、孤儿主机名、修过的路径表；可以立即对账） */
  | { name: "domainHealth" }
  /** 平台管理 · 订阅（计费 B9，只有平台管理员能进；页面带着设置的左侧导航） */
  | { name: "subscriptions"; /** 打开这个工作空间的抽屉（平台管理员收到的计费通知点开） */ ws?: string }
  /** 评估任务、评估集的详情页（列表在「Kumi 助手 → 质量」；旧地址 #/evals… 解析成那里） */
  | { name: "evalRun"; runId: string }
  | { name: "evalSet"; setId: string }
  /** 本体：总览、公共本体、场景（id 是本体资产 id）；tab 缺省是概览 */
  | { name: "ontology" }
  | { name: "ontologyCore"; tab?: OntologyTab; /** 对象页签：选中的类型与打开的对象；segment：只看这个分群（P1 N1）；eq：打开时先加一个「属性 等于 值」的筛选（[属性, 值]，例如发布页「在本体里看」这页的区块） */ type?: string; oid?: string; segment?: string; eq?: [string, string]; /** 打开本体设置（值是要定位的设置项，空 = 只打开） */ settings?: string; /** 概览：打开「自动规则」抽屉并定位到这条规则（通知点开；P1 N5，抽屉由 N7 处理） */ rules?: string; /** 打开「用营销起步模板开始」（从集成抽屉回来时） */ start?: true; /** 打开就做的事（搭本体收尾给的链接）：发布 / 看待处理 */ open?: OntologyOpen }
  | { name: "ontologyScene"; id: string; tab?: OntologyTab; type?: string; oid?: string; segment?: string; rules?: string; open?: OntologyOpen }
  /** 评审单（交互卡片 §6.3） */
  | { name: "review"; reviewId: string }
  /** 自动化（按时间的 + 本体自动规则）：列表 #/automations[?tab=]，详情 #/automations/<id>（自动规则的 id 以 rule_ 开头） */
  | { name: "automations"; tab?: AutomationTab }
  | { name: "automation"; id: string }
  /**
   * Kumi 官方模块（docs/superpowers/specs/2026-11-18-official-modules-design.md §4）：列表 #/forms、#/landing-pages；新建 #/forms/new、#/landing-pages/new；
   * 编辑器 #/forms/<id>[/<tab>[/<section>]]、#/landing-pages/<id>[/<tab>]（section 是表单发布 / 分析页签里的分区）
   */
  | { name: "forms" }
  | { name: "formNew" }
  | { name: "formEdit"; id: string; tab?: FormTab; section?: string }
  | { name: "landingPages" }
  /** spec：从设计规范页「在落地页里用」进来时预选的那套 */
  | { name: "landingPageNew"; spec?: string; /** 「导入网页」：way=import 选中导入；import=<导入 id> 看这次导入的进度 / 审阅 */ way?: "import"; import?: string }
  /** section：发布页的分区（tab = publish）；编辑器（不给 tab）里是打开时要开着的层——"data" = 区块数据层（LP_EDITOR_DATA_LAYER） */
  | { name: "landingPageEdit"; id: string; tab?: LandingPageTab; section?: string; at?: LpDataAt }
  /**
   * 站内触达的编辑页（计划 2026-11-22-ptengine-native Task 27 / 30 / 32）：#/onsite-messages/<id>[/rules|/data|/preview|/b]（b = 创意页签看 A/B「两版创意」的版本 B）——
   * 顶栏「创意 | 投放」（投放后多「数据」）；不给 tab 是创意（落地页编辑器的弹窗画布），preview 是创意的预览
   */
  | { name: "onsiteEdit"; id: string; tab?: OnsiteTab }
  /** 企划（第三个官方模块）：列表 #/plans、新建 #/plans/new、编辑 #/plans/<id>[/<step>] */
  | { name: "plans" }
  | { name: "planNew" }
  | { name: "planEdit"; id: string; step?: PlanStep }
  | { name: "app"; ref: `res:${string}` | `store:${string}` }
  /** 应用设置 #/apps/<ref>/settings，section 是页内锚点（#/apps/<ref>/settings#sharing）：打开后滚到那一块 */
  | { name: "appSettings"; ref: `res:${string}` | `store:${string}`; section?: AppSettingsSection }
  | { name: "invite"; token: string }
  /** 邮箱验证邮件里的链接（server/email-verify.ts）：处理完立即回首页并提示，不是一个页面 */
  | { name: "verifyEmail"; token: string }
  /** 空间内分享链接（登录后打开，获得查看权限后跳到资产） */
  | { name: "link"; token: string }
  /** 公开分享链接（无需登录、只读） */
  | { name: "publicLink"; token: string }
  /**
   * 外部 AI 客户端连接 Kumi 的同意页（MCP 服务端设计 §4.6）与「在 Kumi 里确认」页（§7.4）：服务端在路径 /oauth/consent?req=… 与
   * /confirm/<actionId> 上返回 SPA（带防嵌入头），不在 hash 里——parseLocation 在 hash 为空时按路径解析，toHash 给空串（规范化不冲掉它们）
   */
  | { name: "oauthConsent"; req: string }
  | { name: "mcpConfirm"; actionId: string };

const HOME: Route = { name: "home" };

/** #/?ask= 的问题最长多少个字符（按字符算，不把表情截成半个） */
export const ASK_MAX_LENGTH = 500;

/**
 * 外部带进来的问题（帮助站「问 Kumi」）只当一段文字：去掉控制字符（保留换行、制表）和双向覆盖字符，统一换行，
 * 去首尾空白，超长截断；空了就当没有。它只会进输入框（React 受控 textarea，按文字转义），不发送、不当地址用。
 */
export function cleanAsk(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const text = raw
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex -- 就是要去掉控制字符
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "")
    .trim();
  if (!text) return undefined;
  const chars = Array.from(text);
  return chars.length > ASK_MAX_LENGTH ? chars.slice(0, ASK_MAX_LENGTH).join("").trim() : text;
}

/** 「Kumi 助手 → 质量」：页签（缺省质量概览）与评估对象（?agent=，缺省 Kumi） */
function qualityRoute(tab: string | undefined, query: string): Route {
  const agentId = new URLSearchParams(query).get("agent");
  return { name: "settings", tab: "assistant", quality: { tab: inList(EVAL_TABS, tab) ? tab : "overview", ...(agentId ? { agentId } : {}) } };
}

function inList<T extends readonly string[]>(list: T, v: string | undefined): v is T[number] {
  return v !== undefined && (list as readonly string[]).includes(v);
}

class BadEncoding extends Error {}
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new BadEncoding();
  }
}

export function toHash(r: Route): string {
  const e = encodeURIComponent;
  switch (r.name) {
    case "home": {
      const p = new URLSearchParams();
      if (r.agentId) p.set("agent", r.agentId);
      if (r.ask) p.set("ask", r.ask);
      const qs = p.toString().replace(/\+/g, "%20");
      return qs ? `#/?${qs}` : "#/";
    }
    case "chat":
      return `#/c/${e(r.sessionId)}`;
    case "sessions": {
      const p = new URLSearchParams();
      if (r.q) p.set("q", r.q);
      if (r.kind) p.set("kind", r.kind);
      const qs = p.toString().replace(/\+/g, "%20");
      return qs ? `#/sessions?${qs}` : "#/sessions";
    }
    case "agent":
      return `#/agents/${e(r.agentId)}${r.tab || r.focus ? `?${[r.tab && `tab=${r.tab}`, r.focus && `focus=${r.focus}`].filter(Boolean).join("&")}` : ""}`;
    case "connections":
      return `#/connections/${r.tab}${r.id ? `?id=${e(r.id)}` : r.q ? `?q=${e(r.q)}` : ""}${r.back ? `${r.id || r.q ? "&" : "?"}back=${e(r.back)}` : ""}`;
    case "assets":
      return r.folderId || r.q || r.kind ? `#/assets?${new URLSearchParams({ ...(r.folderId ? { folder: r.folderId } : {}), ...(r.kind ? { kind: r.kind } : {}), ...(r.kind === "onsite_message" && r.profile ? { profile: r.profile } : {}), ...(r.q ? { q: r.q } : {}) })}` : "#/assets";
    case "asset":
      return `#/assets/${e(r.assetId)}${r.intent ? `?intent=${r.intent}` : ""}`;
    case "images": {
      const p = new URLSearchParams({ ...(r.trash ? { trash: "1" } : {}), ...(r.id ? { id: r.id } : {}) }).toString();
      return `#/assets/images${p ? `?${p}` : ""}`;
    }
    case "settings":
      if (r.tab === "assistant" && r.quality) return `#/settings/assistant/quality${r.quality.tab === "overview" ? "" : `/${r.quality.tab}`}${r.quality.agentId ? `?agent=${e(r.quality.agentId)}` : ""}`;
      return `#/settings/${r.tab}${r.add ? "?add=1" : r.checkout ? `?checkout=${r.checkout}` : r.tab === "assistant" && r.focus ? `?focus=${r.focus}` : ""}`;
    case "apps":
      return r.tab === "discover" ? "#/apps" : `#/apps/${r.tab}`;
    case "store":
      return "#/store";
    case "decisions":
      return "#/decisions";
    case "quality":
      return "#/quality";
    case "pilot":
      return "#/pilot";
    case "domainHealth":
      return "#/domain-health";
    case "subscriptions":
      return r.ws ? `#/subscriptions?ws=${e(r.ws)}` : "#/subscriptions";
    case "evalRun":
      return `#/evals/runs/${e(r.runId)}`;
    case "evalSet":
      return `#/evals/sets/${e(r.setId)}`;
    case "review":
      return `#/reviews/${e(r.reviewId)}`;
    case "automations":
      return r.tab && r.tab !== "all" ? `#/automations?tab=${r.tab}` : "#/automations";
    case "automation":
      return `#/automations/${e(r.id)}`;
    case "forms":
      return "#/forms";
    case "formNew":
      return "#/forms/new";
    case "formEdit":
      return `#/forms/${e(r.id)}${r.tab && r.tab !== "edit" ? `/${r.tab}${r.section ? `/${e(r.section)}` : ""}` : ""}`;
    case "landingPages":
      return "#/landing-pages";
    case "landingPageNew": {
      const q = new URLSearchParams({ ...(r.spec ? { spec: r.spec } : {}), ...(r.import ? { import: r.import } : r.way ? { way: r.way } : {}) }).toString();
      return q ? `#/landing-pages/new?${q}` : "#/landing-pages/new";
    }
    case "landingPageEdit":
    {
      const at = !r.tab && r.section === LP_EDITOR_DATA_LAYER && r.at ? new URLSearchParams({ ...(r.at.block ? { block: r.at.block } : {}), ...(r.at.device ? { device: r.at.device } : {}), ...(r.at.from && r.at.to ? { from: r.at.from, to: r.at.to } : {}) }).toString() : "";
      return `#/landing-pages/${e(r.id)}${r.tab && r.tab !== "edit" ? `/${r.tab}${r.section ? `/${e(r.section)}` : ""}` : r.section ? `/edit/${e(r.section)}` : ""}${at ? `?${at}` : ""}`;
    }
    case "onsiteEdit":
      return `#/onsite-messages/${e(r.id)}${r.tab ? `/${r.tab}` : ""}`;
    case "plans":
      return "#/plans";
    case "planNew":
      return "#/plans/new";
    case "planEdit":
      return `#/plans/${e(r.id)}${r.step && r.step !== "requirements" ? `/${r.step}` : ""}`;
    case "ontology":
      return "#/ontology";
    case "ontologyCore":
      return `#/ontology/core${ontologyQuery(r)}`;
    case "ontologyScene":
      return `#/ontology/${e(r.id)}${ontologyQuery(r)}`;
    case "app":
      return `#/apps/${e(r.ref)}`;
    case "appSettings":
      return `#/apps/${e(r.ref)}/settings${r.section ? `#${r.section}` : ""}`;
    case "invite":
      return `#/invite/${e(r.token)}`;
    case "verifyEmail":
      return `#/verify-email/${e(r.token)}`;
    case "link":
      return `#/l/${e(r.token)}`;
    case "publicLink":
      return `#/s/${e(r.token)}`;
    // 按路径的页面：地址在路径上，hash 留空
    case "oauthConsent":
    case "mcpConfirm":
      return "";
  }
}

/**
 * 当前地址 → 路由：hash 有内容时按 hash（应用里的全部页面）；hash 为空时看路径——同意页 /oauth/consent?req=… 与确认页 /confirm/<id>
 * 是服务端在这两个路径上返回的 SPA。其余路径一律按 hash（通常是首页）。
 */
export function parseLocation(pathname: string, search: string, hash: string): Route {
  const h = hash.replace(/^#/, "");
  if (h === "" || h === "/") {
    const path = pathname.replace(/\/+$/, "");
    if (path === "/oauth/consent") {
      const req = new URLSearchParams(search).get("req")?.trim();
      if (req && /^[A-Za-z0-9_-]{1,100}$/.test(req)) return { name: "oauthConsent", req };
    }
    const m = /^\/confirm\/([A-Za-z0-9_-]{1,100})$/.exec(path);
    if (m) return { name: "mcpConfirm", actionId: m[1] };
  }
  return parseHash(hash);
}

/** 旧版 navigate(view, id) 与旧 hash "#view/id" → 新路由。 */
export function fromLegacy(view: string, id = ""): Route {
  switch (view) {
    case "sessions":
      return id ? { name: "chat", sessionId: id } : HOME;
    case "agents":
      return { name: "connections", tab: "agents" };
    case "agent":
      return { name: "agent", agentId: id || "new" };
    case "tools":
    case "skills":
      return { name: "connections", tab: "skills" };
    case "mcp":
      return { name: "connections", tab: "mcp" };
    case "memory":
      return { name: "settings", tab: "assistant" };
    case "artifacts":
      return { name: "assets" };
    case "settings":
      return { name: "settings", tab: "models" };
    default:
      return HOME;
  }
}

export function parseHash(hash: string): Route {
  try {
    return parse(hash.replace(/^#/, ""));
  } catch (e) {
    if (e instanceof BadEncoding) return HOME;
    throw e;
  }
}

function parse(raw: string): Route {
  if (!raw.startsWith("/")) {
    const [view = "", id = ""] = raw.split("/");
    return fromLegacy(decode(view), decode(id));
  }
  // 页内锚点（目前只有应用设置用：#/apps/<ref>/settings#sharing）
  const hashAt = raw.indexOf("#");
  const anchor = hashAt >= 0 ? raw.slice(hashAt + 1) : "";
  if (hashAt >= 0) raw = raw.slice(0, hashAt);
  const [path, query = ""] = raw.split("?");
  const seg = path.split("/").filter(Boolean).map(decode);
  switch (seg[0]) {
    case undefined: {
      const p = new URLSearchParams(query);
      const agentId = p.get("agent");
      const ask = cleanAsk(p.get("ask"));
      return agentId || ask ? { name: "home", ...(agentId ? { agentId } : {}), ...(ask ? { ask } : {}) } : HOME;
    }
    case "c":
      return seg[1] ? { name: "chat", sessionId: seg[1] } : HOME;
    case "sessions": {
      const p = new URLSearchParams(query);
      const q = p.get("q") || "";
      const kind = p.get("kind") ?? undefined;
      return { name: "sessions", ...(q ? { q } : {}), ...(inList(SESSION_PAGE_KINDS, kind) ? { kind } : {}) };
    }
    case "agents": {
      if (!seg[1]) {
        const q = new URLSearchParams(query).get("q") || "";
        return { name: "connections", tab: "agents", ...(q ? { q } : {}) };
      }
      const qs = new URLSearchParams(query);
      const tab = qs.get("tab") ?? undefined;
      return { name: "agent", agentId: seg[1], ...(inList(AGENT_TABS, tab) ? { tab } : {}), ...(qs.get("focus") === "model" ? { focus: "model" as const } : {}) };
    }
    case "connections": {
      const p = new URLSearchParams(query);
      const id = p.get("id");
      const q = p.get("q");
      const back = safeBack(p.get("back"));
      if (seg[1] === "memory") return { name: "settings", tab: "assistant" };
      const tab = seg[1] === "tools" ? "skills" : inList(CONNECTION_TABS, seg[1]) ? seg[1] : "integrations";
      return { name: "connections", tab, ...(id ? { id } : q ? { q } : {}), ...(back ? { back } : {}) };
    }
    case "assets":
      if (seg[1] === "images") {
        const qs = new URLSearchParams(query);
        const id = qs.get("id");
        return { name: "images", ...(qs.get("trash") === "1" ? { trash: true as const } : {}), ...(id ? { id } : {}) };
      }
      if (seg[1]) {
        const intent = new URLSearchParams(query).get("intent");
        return { name: "asset", assetId: seg[1], ...(intent === "promote" || intent === "keep" ? { intent } : {}) };
      }
      {
        const qs = new URLSearchParams(query);
        const folderId = qs.get("folder");
        const q = qs.get("q")?.trim().slice(0, 200);
        const k = qs.get("kind");
        const kind = k === "domain" || k === "onsite_message" ? k : undefined;
        const profile = kind === "onsite_message" ? qs.get("profile") : null;
        return { name: "assets", ...(folderId ? { folderId } : {}), ...(kind ? { kind } : {}), ...(profile && /^[A-Za-z0-9_-]{1,64}$/.test(profile) ? { profile } : {}), ...(q ? { q } : {}) };
      }
    case "settings": {
      const tab = inList(SETTINGS_TABS, seg[1]) ? seg[1] : "models";
      const checkout = new URLSearchParams(query).get("checkout");
      if (tab === "assistant" && seg[2] === "quality") return qualityRoute(seg[3], query);
      return {
        name: "settings",
        tab,
        ...(tab === "models" && new URLSearchParams(query).get("add") === "1" ? { add: true as const } : {}),
        ...(tab === "billing" && (checkout === "success" || checkout === "cancel") ? { checkout } : {}),
        ...(tab === "assistant" && new URLSearchParams(query).get("focus") === "model" ? { focus: "model" as const } : {}),
      };
    }
    case "store":
      return { name: "store" };
    case "decisions":
      return { name: "decisions" };
    case "quality":
      return { name: "quality" };
    case "pilot":
      return { name: "pilot" };
    case "domain-health":
      return { name: "domainHealth" };
    case "subscriptions": {
      const ws = new URLSearchParams(query).get("ws");
      return ws ? { name: "subscriptions", ws } : { name: "subscriptions" };
    }
    case "evals": {
      if (seg[1] === "runs" && seg[2]) return { name: "evalRun", runId: seg[2] };
      if (seg[1] === "sets" && seg[2]) return { name: "evalSet", setId: seg[2] };
      // 旧地址 #/evals[/runs|/sets][?agent=]：评估收进了「Kumi 助手 → 质量」（附录 A-6）
      return qualityRoute(seg[1], query);
    }
    case "ontology": {
      if (!seg[1]) return { name: "ontology" };
      const qs = new URLSearchParams(query);
      const tab = qs.get("tab") ?? undefined;
      const type = qs.get("type");
      const oid = qs.get("oid");
      const segment = qs.get("segment");
      const eqRaw = qs.get("eq");
      const eqCut = eqRaw ? eqRaw.indexOf(":") : -1;
      const eq: [string, string] | null = eqRaw && eqCut > 0 && /^[a-z][a-z0-9_]{0,39}$/.test(eqRaw.slice(0, eqCut)) ? [eqRaw.slice(0, eqCut), eqRaw.slice(eqCut + 1).slice(0, 200)] : null;
      // 类型与对象只在对象页签（选中的类型、打开的对象）和关系页签（数据视图从哪个对象出发）里有意义；分群只在对象页签
      const t = inList(ONTOLOGY_TABS, tab) && tab !== "overview" ? { tab, ...((tab === "objects" || tab === "links") && type ? { type, ...(oid ? { oid } : {}), ...(tab === "objects" && segment ? { segment } : {}), ...(tab === "objects" && eq ? { eq } : {}) } : {}) } : {};
      // 本体设置只在公共本体上（场景用公共本体的设置）
      const settings = qs.get("settings");
      // 自动规则抽屉只在概览上（通知点开带 ?rules=<规则 id>）
      const rules = !("tab" in t) ? qs.get("rules") : null;
      const r = rules ? { rules } : {};
      const open = qs.get("open") ?? undefined;
      const o = inList(ONTOLOGY_OPEN, open) ? { open } : {};
      return seg[1] === "core" ? { name: "ontologyCore", ...t, ...r, ...(settings !== null ? { settings } : {}), ...(qs.get("start") === "1" ? { start: true as const } : {}), ...o } : { name: "ontologyScene", id: seg[1], ...t, ...r, ...o };
    }
    case "reviews":
      return seg[1] ? { name: "review", reviewId: seg[1] } : { name: "assets" };
    case "automations": {
      if (seg[1]) return { name: "automation", id: seg[1] };
      const tab = new URLSearchParams(query).get("tab") ?? undefined;
      return inList(AUTOMATION_TABS, tab) && tab !== "all" ? { name: "automations", tab } : { name: "automations" };
    }
    case "forms": {
      if (!seg[1]) return { name: "forms" };
      if (seg[1] === "new") return { name: "formNew" };
      const tab = inList(FORM_TABS, seg[2]) && seg[2] !== "edit" ? seg[2] : undefined;
      const section = tab && seg[3] && /^[a-z0-9_-]{1,40}$/.test(seg[3]) ? seg[3] : undefined;
      return { name: "formEdit", id: seg[1], ...(tab ? { tab } : {}), ...(section ? { section } : {}) };
    }
    case "landing-pages": {
      if (!seg[1]) return { name: "landingPages" };
      if (seg[1] === "new") {
        const q = new URLSearchParams(query);
        const spec = q.get("spec");
        const imp = q.get("import");
        return {
          name: "landingPageNew",
          ...(spec && /^design_spec_[a-z0-9]{1,64}$/.test(spec) ? { spec } : {}),
          ...(imp && /^imp_[a-f0-9]{24}$/.test(imp) ? { import: imp } : q.get("way") === "import" ? { way: "import" as const } : {}),
        };
      }
      const tab = inList(LANDING_PAGE_TABS, seg[2]) && seg[2] !== "edit" ? seg[2] : undefined;
      // 发布页的分区（#/landing-pages/<id>/publish/seo）；编辑器打开时要开着的层（#/landing-pages/<id>/edit/data = 区块数据层，发布页「在编辑器里看区块数据」）
      const section = (tab === "publish" || (tab === "preview" && seg[3] === LP_EDITOR_VARIANT_B) || (seg[2] === "edit" && !tab)) && seg[3] && /^[a-z0-9_-]{1,40}$/.test(seg[3]) ? seg[3] : undefined;
      const at = !tab && section === LP_EDITOR_DATA_LAYER ? lpDataAt(query) : null;
      return { name: "landingPageEdit", id: seg[1], ...(tab ? { tab } : {}), ...(section ? { section } : {}), ...(at ? { at } : {}) };
    }
    case "onsite-messages": {
      if (!seg[1]) return { name: "assets" };
      return { name: "onsiteEdit", id: seg[1], ...(inList(ONSITE_TABS, seg[2]) ? { tab: seg[2] } : {}) };
    }
    case "plans": {
      if (!seg[1]) return { name: "plans" };
      if (seg[1] === "new") return { name: "planNew" };
      const step = inList(PLAN_STEPS, seg[2]) && seg[2] !== "requirements" ? seg[2] : undefined;
      return { name: "planEdit", id: seg[1], ...(step ? { step } : {}) };
    }
    case "invite":
      return seg[1] ? { name: "invite", token: seg[1] } : HOME;
    case "verify-email":
      return seg[1] ? { name: "verifyEmail", token: seg[1] } : HOME;
    case "l":
      return seg[1] ? { name: "link", token: seg[1] } : HOME;
    case "s":
      return seg[1] ? { name: "publicLink", token: seg[1] } : HOME;
    case "apps":
      if (seg[1] && /^(res|store):[A-Za-z0-9_-]{1,100}$/.test(seg[1])) {
        const ref = seg[1] as `res:${string}` | `store:${string}`;
        if (seg[2] === "settings") return { name: "appSettings", ref, ...(inList(APP_SETTINGS_SECTIONS, anchor) ? { section: anchor } : {}) };
        return { name: "app", ref };
      }
      return { name: "apps", tab: inList(APP_TABS, seg[1]) ? seg[1] : "discover" };
    default:
      return HOME;
  }
}

/** 本体页的查询串：?tab=，对象页签与关系页签（数据视图）另带 &type=&oid=；公共本体可以带 &settings=（打开本体设置） */
/** 「回到…」只认站内地址，不认集成页自己（防止绕圈），太长的不要 */
function safeBack(v: string | null): string | undefined {
  if (!v || !v.startsWith("#/") || v.startsWith("#/connections") || v.length > 300) return undefined;
  return v;
}

/** 集成抽屉「回到…」按钮写什么：会话（含首页带预填的入口）/ 本体 / 其他页面 */
export function backLabelKey(back: string): "chat" | "ontology" | "page" {
  if (back === "#/" || back.startsWith("#/c/") || back.startsWith("#/?")) return "chat";
  if (back.startsWith("#/ontology")) return "ontology";
  return "page";
}

function ontologyQuery(r: { tab?: OntologyTab; type?: string; oid?: string; segment?: string; eq?: [string, string]; settings?: string; rules?: string; start?: true; open?: OntologyOpen }): string {
  const p = new URLSearchParams();
  if ((!r.tab || r.tab === "overview") && r.rules) p.set("rules", r.rules);
  if (r.tab && r.tab !== "overview") {
    p.set("tab", r.tab);
    if ((r.tab === "objects" || r.tab === "links") && r.type) {
      p.set("type", r.type);
      if (r.oid) p.set("oid", r.oid);
      if (r.tab === "objects" && r.segment) p.set("segment", r.segment);
      if (r.tab === "objects" && r.eq) p.set("eq", `${r.eq[0]}:${r.eq[1]}`);
    }
  }
  if (r.settings !== undefined) p.set("settings", r.settings);
  if (r.start) p.set("start", "1");
  if (r.open) p.set("open", r.open);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
}
