/**
 * 孵化你的 Kumi（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md）：前后端共用的纯函数与类型。
 *
 * 新建工作空间的所有者在上手对话里亲手把自己的 Kumi 从 0 做到 1：选了角色，按下面的模板长出界面（侧栏提上来的入口 +
 * 首页「今天」的板块），确认后写成团队默认 v1（界面配置资产，版本说明来源 hatch）；之后每长出一样真实资产，对应的格子亮起。
 *
 * 格子不存储，按已有数据现算（server/onboarding/hatch.ts 收集事实）：
 *   界面 = 团队默认存在；连接 = 有接好的平台；本体 = 公共本体已发布；规则 = 工作空间里有自动规则。
 *   示例：上手里选了「先用示例数据看看」（via = sample）时，连接与本体用示例点亮并标「示例」；接上真实数据后自动变成真的。
 */
import { REQUIRED_TODAY_SECTIONS, UI_NAV_KEYS, UI_PROMOTED_MAX, sidebarId, type UiConfig, type UiNavKey } from "./ui-config.ts";
import type { TodayKind } from "./today.ts";
import { isWorkRole, type OnboardingStep, type WorkRole } from "./onboarding.ts";
import type { StandardPlatform } from "./ontology/standard-actions.ts";
import { platformLabel } from "./ontology/labels.ts";
import { standardIntegration } from "./connect-first.ts";

const nav = (...keys: UiNavKey[]) => keys.map((key) => ({ kind: "nav" as const, key }));
/**
 * 「今天」只放上手里点得亮的板块（等你处理当场就是真的；指标异常、规则提醒、连接授权随后面的步骤亮起）；主推库存、目标进度点不亮，不放。
 * 广告落地页（site）接好广告平台和 Ptengine 就有，放在指标异常前面（钱正在白花）
 */
const TODAY: TodayKind[] = ["pending", "site", "anomaly", "rule", "connection"];

/** 按角色长出的界面（内置模板，不靠模型现编；过 parseUiConfig 校验） */
export const ROLE_TEMPLATES: Record<WorkRole, UiConfig> = {
  ads: { sidebar: { promoted: nav("automations", "connections") }, today: { sections: [...TODAY] } },
  ecommerce: { sidebar: { promoted: nav("ontology", "automations") }, today: { sections: [...TODAY] } },
  content: { sidebar: { promoted: nav("assets", "automations") }, today: { sections: [...TODAY] } },
  lead: { sidebar: { promoted: nav("ontology", "assets", "automations") }, today: { sections: [...TODAY] } },
};

/** 确认卡主按钮「就用这个，接上 X」的首选平台（按角色猜，猜错点「换个平台」） */
export const ROLE_PLATFORM = { ads: "meta", ecommerce: "shopify", content: "ptengine", lead: "meta" } as const satisfies Record<WorkRole, StandardPlatform>;

// ---------------------------------------------------------------- 孵化方案（h 流第三节：模板对不上时）

/** 「今天」里孵化能用的板块（同 TODAY；声明只能在这几个里排顺序） */
export const HATCH_TODAY: readonly TodayKind[] = TODAY;
/** 一句话孵化时让模型挑的板块（server/onboarding/describe.ts 的提示词里列的四个）；其余的孵化板块按模板位置补 */
export const DECLARE_TODAY: readonly TodayKind[] = ["pending", "anomaly", "rule", "connection"];
/** 通用模板（「直接开始」、声明失败时）：自动化与连接提到侧栏，「今天」四个板块 */
export const GENERIC_TEMPLATE: UiConfig = { sidebar: { promoted: nav("automations", "connections") }, today: { sections: [...TODAY] } };

/** 怎么来的：role 点了角色 / describe 一句话由模型声明 / generic 直接开始 / fallback 一句话没读准、退回通用 */
export type HatchVia = "role" | "describe" | "generic" | "fallback";
/**
 * 孵化方案：长出来的界面、最接近的角色、首选数据来源。platform 是标准平台（Meta、Shopify、Ptengine 能在上手里一键接；
 * Google Ads、GA4 在对话里接）；source 是不在标准平台里的来源名（「小红书」，在对话里接或上传表格）；都没有 = 让人选。
 */
export type HatchPlan = { config: UiConfig; role: WorkRole | null; platform: StandardPlatform | null; source?: string; summary?: string; via: HatchVia };
export const rolePlan = (role: WorkRole): HatchPlan => ({ config: ROLE_TEMPLATES[role], role, platform: ROLE_PLATFORM[role], via: "role" });
export const genericPlan = (via: "generic" | "fallback" = "generic"): HatchPlan => ({ config: GENERIC_TEMPLATE, role: null, platform: null, via });

/** 上手里能一键接的平台（有数据包；Meta 有内置只读模板，Shopify、Ptengine 由 Kumi 在对话里接） */
export const ONBOARDING_PLATFORMS: StandardPlatform[] = ["meta", "shopify", "ptengine"];

/** 这个人现在的孵化方案：记下的（一句话声明 / 通用）→ 按角色 → 通用 */
export const planOf = (s: { role: WorkRole | null; hatch?: { plan?: HatchPlan } }): HatchPlan => s.hatch?.plan ?? (s.role ? rolePlan(s.role) : genericPlan());
/**
 * 方案的首选来源：label 是显示名（不在标准平台里的来源名，或标准平台名；都没有 null = 让人选）；
 * oneClick 是上手里能一键接的平台（Meta、Shopify、Ptengine）；其余（Google Ads、GA4、小红书……）在对话里接（chat = true）。
 */
export function planSource(plan: Pick<HatchPlan, "platform" | "source">): { label: string | null; oneClick: StandardPlatform | null; chat: boolean } {
  if (plan.source) return { label: plan.source, oneClick: null, chat: true };
  if (!plan.platform) return { label: null, oneClick: null, chat: false };
  const label = platformLabel(plan.platform, plan.platform);
  // 上手的方块，或有代码内置模板的核心平台（Google Ads、GA4，C 成熟连接）：一键接（当场按模板建好、打开填凭据的抽屉）；其余在对话里接
  const oneClick = ONBOARDING_PLATFORMS.includes(plan.platform) || !!standardIntegration(plan.platform);
  return oneClick ? { label, oneClick: plan.platform, chat: false } : { label, oneClick: null, chat: true };
}

/**
 * 来源名是中日文时去掉模板里为英文名留的空格：「接上 小红书 后亮起」→「接上小红书后亮起」；「接上 Meta 后亮起」不动。
 * 只去掉两个中日文字符之间的一个半角空格（中日文里这个位置本来就不该有空格），与语言无关。
 */
// i18n-ignore：结构（按字符类别去空格，不判断语言或意思）
export const tightCjk = (s: string): string => s.replace(/([\u3040-\u30ff\u3400-\u9fff\uff01-\uff60\u3000-\u303f]) (?=[\u3040-\u30ff\u3400-\u9fff\uff01-\uff60\u3000-\u303f])/g, "$1");

/** 声明里的数据来源 */
export const HATCH_SOURCES = ["meta", "shopify", "ptengine", "google_ads", "ga4", "other", "none"] as const;
/** 概括最多几个字（太长就不要，确认卡上写角色名） */
export const HATCH_SUMMARY_MAX = 40;
const SOURCE_NAME_MAX = 30;

/** 模型回的文字里取出 JSON（围栏、前后的话都去掉）；对象原样返回 */
function jsonOf(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== "string") return null;
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v = JSON.parse(raw.slice(a, b + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
const cleanText = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  // i18n-ignore：结构（去掉首尾的引号，中日英引号都算）
  const t = v.replace(/\s+/g, " ").replace(/^["'「『“]+|["'」』”]+$/g, "").trim();
  return t && [...t].length <= max ? t : undefined;
};

/**
 * 模型声明 → 孵化方案（白名单校验，语言无关）：describes_work 不是布尔 → null（读不了）；false → 不是在说自己做什么。
 * 其余逐项校验，不合法的那一项用最接近角色的模板值（没有角色时用通用模板）：侧栏只认四个入口、最多 3 个；
 * 「今天」只认孵化的四个板块，缺了「等你处理」「连接授权」补在后面；来源 other 要有名字，否则当没提到（用角色的首选平台）。
 */
export function planFromDeclared(raw: unknown): { work: boolean; plan: HatchPlan } | null {
  const d = jsonOf(raw);
  if (!d || typeof d.describes_work !== "boolean") return null;
  if (!d.describes_work) return { work: false, plan: genericPlan() };
  const role = isWorkRole(d.role) ? d.role : null;
  const fallback = role ? ROLE_TEMPLATES[role] : GENERIC_TEMPLATE;
  const sidebar = Array.isArray(d.sidebar)
    ? [...new Set(d.sidebar.filter((x): x is UiNavKey => typeof x === "string" && (UI_NAV_KEYS as readonly string[]).includes(x)))].slice(0, Math.min(3, UI_PROMOTED_MAX))
    : null;
  let today = Array.isArray(d.today) ? [...new Set(d.today.filter((x): x is TodayKind => typeof x === "string" && HATCH_TODAY.includes(x as TodayKind)))] : null;
  if (today) for (const k of REQUIRED_TODAY_SECTIONS) if (!today.includes(k)) today = [...today, k];
  // 模型只从 DECLARE_TODAY 里挑；孵化模板里另外的板块（广告落地页，接好广告平台和 Ptengine 才有）按模板的位置补上
  if (today)
    for (const k of HATCH_TODAY)
      if (!DECLARE_TODAY.includes(k) && !today.includes(k)) {
        const before = HATCH_TODAY.slice(0, HATCH_TODAY.indexOf(k)).reverse().find((y) => today!.includes(y));
        today.splice(before ? today.indexOf(before) + 1 : 0, 0, k);
      }
  const config: UiConfig = { sidebar: sidebar ? { promoted: nav(...sidebar) } : fallback.sidebar, today: today ? { sections: today } : fallback.today };
  const src = typeof d.source === "string" && (HATCH_SOURCES as readonly string[]).includes(d.source) ? (d.source as (typeof HATCH_SOURCES)[number]) : "none";
  const name = src === "other" ? cleanText(d.source_name, SOURCE_NAME_MAX) : undefined;
  const platform: StandardPlatform | null = src === "other" || src === "none" ? (name ? null : role ? ROLE_PLATFORM[role] : null) : src;
  const summary = cleanText(d.summary, HATCH_SUMMARY_MAX);
  return { work: true, plan: { config, role, platform, ...(name ? { source: name } : {}), ...(summary ? { summary } : {}), via: "describe" } };
}

export const HATCH_CELLS = ["ui", "connection", "ontology", "rule"] as const;
export type HatchCell = (typeof HATCH_CELLS)[number];
/** lit 真实资产 / sample 示例数据点亮 / waiting 等接通 */
export type HatchCellState = "lit" | "sample" | "waiting";
export type HatchCells = Record<HatchCell, HatchCellState>;
export type HatchFacts = { ui: boolean; connected: boolean; ontology: boolean; rule: boolean; sample: boolean };

export function hatchCells(f: HatchFacts): HatchCells {
  const soft = (real: boolean): HatchCellState => (real ? "lit" : f.sample ? "sample" : "waiting");
  return { ui: f.ui ? "lit" : "waiting", connection: soft(f.connected), ontology: soft(f.ontology), rule: f.rule ? "lit" : "waiting" };
}
/** 长出了几格：只数真实资产（示例点亮的不算进度，2026-10-26 孵化闭环：「还差真实数据 · 1 / 4」） */
export const litCount = (c: HatchCells) => HATCH_CELLS.filter((k) => c[k] === "lit").length;
/**
 * 先跳过了的格子：上手里跳过了、现在还没长出来的。连接 = 跳过了接数据（示例点亮的不算）；规则 = 跳过了「今天」的规则。
 * 本体跟着连接走，不单独算。steps 是上手状态的 skipped（步骤名）。
 */
export function hatchSkipped(c: HatchCells, steps: readonly string[]): HatchCell[] {
  const out: HatchCell[] = [];
  if (c.connection === "waiting" && steps.includes("connect")) out.push("connection");
  if (c.rule === "waiting" && steps.includes("today")) out.push("rule");
  return out;
}
/** 四格都是真实资产 = 已孵化 */
export const allReal = (c: HatchCells) => HATCH_CELLS.every((k) => c[k] === "lit");

/** 首页「今天」的板块对应哪一格（等你处理当场就是真的，不对应格子） */
export const SECTION_CELL: Partial<Record<TodayKind, HatchCell>> = { connection: "connection", anomaly: "ontology", rule: "rule" };

/** 已孵化（或走完上手却还没全亮）7 天后，侧栏进度与首页格子不再显示 */
export const HATCH_VISIBLE_MS = 7 * 86_400_000;

export type HatchPhase = "empty" | "hatching" | "hatched";
export function hatchPhase(o: { confirmed: boolean; cells: HatchCells; hatchedAt: number | null; finishedAt: number | null; now: number }): HatchPhase | null {
  if (!o.confirmed) return "empty";
  if (allReal(o.cells)) return o.hatchedAt !== null && o.now - o.hatchedAt > HATCH_VISIBLE_MS ? null : "hatched";
  return o.finishedAt !== null && o.now - o.finishedAt > HATCH_VISIBLE_MS ? null : "hatching";
}

/** 被邀请的成员：角色模板里团队默认没有的侧栏入口加在后面（只改个人补丁）；一样时 null（不出对比卡） */
export function memberTune(team: UiConfig, role: WorkRole): UiConfig | null {
  const have = new Set(team.sidebar.promoted.map(sidebarId));
  const add = ROLE_TEMPLATES[role].sidebar.promoted.filter((x) => !have.has(sidebarId(x)));
  const promoted = [...team.sidebar.promoted, ...add].slice(0, UI_PROMOTED_MAX);
  return promoted.length === team.sidebar.promoted.length ? null : { ...team, sidebar: { promoted } };
}

/** 「刚长出来」：上次看到时还在等、现在亮了的格子；第一次看到（prev 没有）不算 */
export function freshDiff(prev: HatchCells | null, cur: HatchCells): HatchCell[] {
  return prev ? HATCH_CELLS.filter((k) => prev[k] === "waiting" && cur[k] !== "waiting") : [];
}

/** bootstrap 的 hatch：侧栏名字与进度、首页空白画布 / 格子用（server/onboarding/hatch.ts hatchView） */
export type HatchView = {
  phase: HatchPhase;
  /** 名字 = 工作空间名 */
  name: string;
  role: WorkRole | null;
  /** 还没接时「接上 X 后亮起」的 X：标准平台；不在标准平台里的来源名在 source；都没有 = 「接上数据后亮起」 */
  platform: StandardPlatform | null;
  source?: string;
  cells: HatchCells;
  /** 长出了几格（只数真实资产） */
  lit: number;
  /** 先跳过了、现在还没长出来的格子（hatchSkipped）：环上画虚线，第二行写「还差 X」 */
  skipped: HatchCell[];
  /** 真正的 0（进上手的时刻）：合环播报「用了 m 分 s 秒」 */
  startedAt: number;
  /** 悬停卡里写的：团队默认的资产与版本（「团队默认 v1 → 看界面」）、第一条规则名 */
  detail: { uiAssetId?: string; uiVersion?: number; rule?: string };
  /** 接好的平台名（「连接需要重新授权」格子里写） */
  platforms: string[];
  hatchedAt: number | null;
  /** 「开始使用 Kumi」那段对话 */
  sessionId: string;
  /** 上手停在哪一步（格子上的「接上」「建一条」回到对话里接着做） */
  current: OnboardingStep | null;
};

// ---------------------------------------------------------------- 诞生记录（上手对话里的小结卡，step = birth）

export type BirthRoute = { name: "asset"; assetId: string } | { name: "connection"; id: string } | { name: "ontologyCore" } | { name: "answer" } | { name: "rule"; ontologyId: string; ruleId: string };
export type BirthItem = { kind: "ui" | "connection" | "ontology" | "answer" | "rule"; at: number; label: string; sample?: boolean; route: BirthRoute };
/** 「还能长出来的」：resume = 回到接数据这一步；send = 在这段对话里替用户说这句话 */
export type BirthNext = { label: string; resume?: true; send?: string };
/** start：真正的 0（进上手的时刻）；ms：从 0 到写下这份记录用了多久 */
/** cells / skipped：写这份记录时四格的样子（标题前的环按它画；四格都是真的 = 合上的环） */
/** later：环在对话以外合上时重写的那份（卡片顶上说明为什么出现） */
export type BirthRecord = { name: string; start: number; ms: number; items: BirthItem[]; next: BirthNext[]; cells: HatchCells; skipped: HatchCell[]; later?: true };

const OTHER_PLATFORMS: Record<WorkRole | "none", StandardPlatform[]> = {
  ads: ["shopify", "ptengine"],
  ecommerce: ["meta", "ptengine"],
  content: ["meta", "shopify"],
  lead: ["shopify", "ptengine"],
  none: ["meta", "shopify", "ptengine"],
};

/**
 * 「还能长出来的」最多 2 条：用了示例 → 接上真实数据（第一条）；没接 → 接上数据；本体有了、规则没有 → 建一条规则；
 * 再按角色补一个还没接的平台。
 */
export function birthNext(o: { cells: HatchCells; sample: boolean; role: WorkRole | null; connected: readonly StandardPlatform[] }): { kind: "real" | "connect" | "rule" | "platform"; platform?: StandardPlatform }[] {
  const out: { kind: "real" | "connect" | "rule" | "platform"; platform?: StandardPlatform }[] = [];
  if (o.cells.connection !== "lit") out.push({ kind: o.sample ? "real" : "connect" });
  if (o.cells.rule !== "lit" && o.cells.ontology === "lit") out.push({ kind: "rule" });
  const p = OTHER_PLATFORMS[o.role ?? "none"].find((x) => !o.connected.includes(x));
  if (o.cells.connection === "lit" && p) out.push({ kind: "platform", platform: p });
  return out.slice(0, 2);
}
