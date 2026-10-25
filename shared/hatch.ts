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
import { UI_PROMOTED_MAX, sidebarId, type UiConfig, type UiNavKey } from "./ui-config.ts";
import type { TodayKind } from "./today.ts";
import type { OnboardingStep, WorkRole } from "./onboarding.ts";
import type { StandardPlatform } from "./ontology/standard-actions.ts";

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
/** 亮了几格（示例也算亮，进度「孵化中 · n / 4」用） */
export const litCount = (c: HatchCells) => HATCH_CELLS.filter((k) => c[k] !== "waiting").length;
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
  /** 还没接时「接上 X 后亮起」的 X */
  platform: StandardPlatform;
  cells: HatchCells;
  lit: number;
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
export type BirthRecord = { name: string; start: number; ms: number; items: BirthItem[]; next: BirthNext[] };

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
