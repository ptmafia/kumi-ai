/**
 * 界面配置资产（设计 docs/superpowers/specs/2026-10-24-ui-config-asset-design.md）：侧栏放什么、首页「今天」先看什么，
 * 是一份可以改、有版本、能回退、能分享的资产。前后端共用、纯函数。
 *
 *   - 内容：`sidebar.promoted`（从「工作空间」菜单提到侧栏的入口 / 应用，有序，最多 6 个）与 `today.sections`（首页「今天」显示的板块，有序）；
 *   - 两层：团队默认（每个工作空间一份完整配置，所有者改；没有时用产品默认 = 侧栏方案 D、现有首页）+ 个人补丁（加 / 移 / 去，只存相对团队默认的改动）。
 *     生效 = 团队默认 ⊕ 个人补丁；团队默认更新后补丁照样叠加，补丁引用的项在默认里已不存在时忽略那一条（ignored，界面提示一次）；
 *   - 白名单 schema：未知键、未知的项一律拒绝。「新会话」「等你处理」、会话列表、「工作空间」入口、账号行、确认卡、权限、安全提示
 *     不在可改的项里——任何参数都改不掉它们（LOCKED_PARTS 只用来把拒绝原因说清楚）。
 */
import { z } from "zod";
import { TODAY_KINDS, type TodayKind } from "./today.ts";

// landingPages / forms / plans：Kumi 自带模块的列表页（src/app/sidebarNav.ts moduleNav；模块在工作空间设置里关掉时提到侧栏的也不显示）
export const UI_NAV_KEYS = ["ontology", "assets", "automations", "connections", "landingPages", "forms", "plans"] as const;
export type UiNavKey = (typeof UI_NAV_KEYS)[number];
export const UI_PROMOTED_MAX = 6;
/** 应用引用（shared/types.ts AppRef：本空间的应用 `res:<资产 id>`、商店应用 `store:<id>`） */
// i18n-ignore：结构（应用引用的固定前缀，与语言无关；没命中 = 不是合法的应用引用，按白名单拒绝）
const APP_REF = /^(res|store):[A-Za-z0-9_-]{1,100}$/;

export type UiSidebarItem = { kind: "nav"; key: UiNavKey } | { kind: "app"; ref: string };
/**
 * home（可选，h 流 2.5）：首页「今天」下面放的看板（应用标识 `app:<ref>`，有序，最多 UI_HOME_PINS_MAX 个）。
 * 没有这个键 = 首页不放看板（以前的配置照常合法）。会话里的「修改界面」工具不改这一区（模型可见内容不变），只在 ⋯ 菜单与资产页改。
 */
export type UiConfig = { sidebar: { promoted: UiSidebarItem[] }; today: { sections: TodayKind[] }; home?: { pins: string[] } };
export type UiArea = "sidebar" | "today" | "home";
/** 首页最多放几个看板 */
export const UI_HOME_PINS_MAX = 2;
export const HOME_PINS_FULL_MESSAGE = "首页最多放 2 个看板，先拿掉一个";

/** 产品默认：侧栏方案 D（什么都不提到侧栏）、首页「今天」全部板块（按重要性排，与没有配置时一样） */
export const productDefaultUiConfig = (): UiConfig => ({ sidebar: { promoted: [] }, today: { sections: [...TODAY_KINDS] } });

/** 首页「今天」里不能去掉的板块（2026-10-24 裁定）：等你处理的事、连接需要重新授权——确认与授权是人必须看到的卡点；能调顺序，不能隐藏 */
export const REQUIRED_TODAY_SECTIONS = ["pending", "connection"] as const satisfies readonly TodayKind[];
export const isRequiredSection = (id: string) => (REQUIRED_TODAY_SECTIONS as readonly string[]).includes(id);
export const REQUIRED_SECTION_MESSAGE = "首页「今天」的「等你处理的事」「连接需要重新授权」是人必须看到的卡点，只能调顺序、不能去掉";

/** 不可改的部件（产品保证）：只用来把拒绝原因说清楚——它们本来就不在白名单里 */
export const LOCKED_PARTS = ["new_session", "pending", "sessions", "workspace", "account", "confirm_card", "permissions", "safety"] as const;

// ---------------------------------------------------------------- 项的标识（列表运算统一用字符串）

/** 侧栏项 → 标识：`nav:automations`、`app:res:artifact_…` */
export const sidebarId = (x: UiSidebarItem): string => (x.kind === "nav" ? `nav:${x.key}` : `app:${x.ref}`);
export function sidebarItemOf(id: string): UiSidebarItem | null {
  if (id.startsWith("nav:")) {
    const key = id.slice(4);
    return (UI_NAV_KEYS as readonly string[]).includes(key) ? { kind: "nav", key: key as UiNavKey } : null;
  }
  if (id.startsWith("app:")) {
    const ref = id.slice(4);
    return APP_REF.test(ref) ? { kind: "app", ref } : null;
  }
  return null;
}
export const isTodaySection = (x: string): x is TodayKind => (TODAY_KINDS as readonly string[]).includes(x);
/** 这个标识在这一区是不是可改的项 */
export const validItemId = (area: UiArea, id: string): boolean => (area === "sidebar" ? sidebarItemOf(id) !== null : area === "home" ? sidebarItemOf(id)?.kind === "app" : isTodaySection(id));

const listOf = (c: UiConfig, area: UiArea): string[] => (area === "sidebar" ? c.sidebar.promoted.map(sidebarId) : area === "home" ? [...(c.home?.pins ?? [])] : [...c.today.sections]);
const withList = (c: UiConfig, area: UiArea, ids: string[]): UiConfig => {
  if (area === "sidebar") return { ...c, sidebar: { promoted: ids.map((i) => sidebarItemOf(i)!).filter(Boolean) } };
  if (area === "today") return { ...c, today: { sections: ids.filter(isTodaySection) } };
  const pins = ids.filter((i) => validItemId("home", i));
  if (pins.length) return { ...c, home: { pins } };
  const { home: _drop, ...rest } = c;
  return rest;
};

// ---------------------------------------------------------------- 白名单 schema

const navItem = z.object({ kind: z.literal("nav"), key: z.enum(UI_NAV_KEYS) }).strict();
const appItem = z.object({ kind: z.literal("app"), ref: z.string().regex(APP_REF) }).strict();
const unique = <T>(key: (x: T) => string) => (xs: T[]) => new Set(xs.map(key)).size === xs.length;
export const uiConfigSchema = z
  .object({
    sidebar: z
      .object({ promoted: z.array(z.discriminatedUnion("kind", [navItem, appItem])).max(UI_PROMOTED_MAX).refine(unique(sidebarId), "侧栏里同一项只能出现一次") })
      .strict(),
    today: z
      .object({
        sections: z
          .array(z.enum(TODAY_KINDS))
          .refine(unique(String), "首页同一个板块只能出现一次")
          .refine((xs) => REQUIRED_TODAY_SECTIONS.every((k) => xs.includes(k)), REQUIRED_SECTION_MESSAGE),
      })
      .strict(),
    home: z
      .object({ pins: z.array(z.string().regex(/^app:/).refine((x) => sidebarItemOf(x)?.kind === "app", "首页只能放应用")).max(UI_HOME_PINS_MAX, HOME_PINS_FULL_MESSAGE).refine(unique(String), "首页同一个看板只能放一次") })
      .strict()
      .optional(),
  })
  .strict();

const opItem = z.string().min(1).max(120);
export const uiPatchOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), area: z.enum(["sidebar", "today", "home"]), item: opItem, after: opItem.nullable() }).strict(),
  z.object({ op: z.literal("move"), area: z.enum(["sidebar", "today", "home"]), item: opItem, after: opItem.nullable() }).strict(),
  z.object({ op: z.literal("remove"), area: z.enum(["sidebar", "today", "home"]), item: opItem }).strict(),
]);
export type UiPatchOp = z.infer<typeof uiPatchOpSchema>;
export const uiPatchSchema = z.object({ ops: z.array(uiPatchOpSchema).max(40) }).strict();
export type UiPatch = z.infer<typeof uiPatchSchema>;

export class UiConfigError extends Error {}

/** 不可改部件的说明（拒绝时给人和模型看的那句话） */
export const LOCKED_MESSAGE = "「新会话」「等你处理」、会话列表、「工作空间」入口、账号行、确认卡、权限与安全提示是产品保证的部分，不能改";

const problem = (e: z.ZodError) => e.issues.map((i) => `${i.path.join(".") || "(根)"}：${i.message}`).join("；");

/** 校验完整配置（团队默认）；不合法抛 UiConfigError */
export function parseUiConfig(v: unknown): UiConfig {
  const r = uiConfigSchema.safeParse(v);
  if (!r.success) throw new UiConfigError(`界面配置不合法：${problem(r.error)}。${LOCKED_MESSAGE}`);
  return r.data as UiConfig;
}

/** 校验个人补丁；不合法抛 UiConfigError（每条的项必须是那一区可改的项） */
export function parseUiPatch(v: unknown): UiPatch {
  const r = uiPatchSchema.safeParse(v);
  if (!r.success) throw new UiConfigError(`界面补丁不合法：${problem(r.error)}`);
  for (const op of r.data.ops) {
    if (!validItemId(op.area, op.item)) throw new UiConfigError(`「${op.item}」不是可以改的项。${LOCKED_MESSAGE}`);
    if (op.op === "remove" && op.area === "today" && isRequiredSection(op.item)) throw new UiConfigError(REQUIRED_SECTION_MESSAGE);
    if (op.op !== "remove" && op.after !== null && !validItemId(op.area, op.after)) throw new UiConfigError(`「${op.after}」不是可以改的项`);
  }
  return r.data;
}

// ---------------------------------------------------------------- 合并：团队默认 ⊕ 个人补丁

const place = (list: string[], item: string, after: string | null): string[] => {
  const rest = list.filter((x) => x !== item);
  if (after === null) return [item, ...rest];
  const i = rest.indexOf(after);
  return i < 0 ? [...rest, item] : [...rest.slice(0, i + 1), item, ...rest.slice(i + 1)];
};

/**
 * 把补丁叠到基础配置上。ignored：引用的项在基础里已经没有了、本意没能实现的那几条（移动不存在的项；去掉不存在的项结果一样，不算）；
 * 加一个已经在的项不算失效（照样按补丁的位置放）。侧栏超过上限时截掉后面的（同样记进 ignored）。
 */
export function applyUiPatch(base: UiConfig, patch: UiPatch): { config: UiConfig; ignored: UiPatchOp[] } {
  let out = base;
  const ignored: UiPatchOp[] = [];
  for (const op of patch.ops) {
    const list = listOf(out, op.area);
    if (op.op === "remove") {
      // 要去掉的项默认里已经没了：结果和本意一样，不算失效
      if (list.includes(op.item)) out = withList(out, op.area, list.filter((x) => x !== op.item));
    } else if (op.op === "move" && !list.includes(op.item)) ignored.push(op);
    else out = withList(out, op.area, place(list, op.item, op.after));
  }
  const promoted = listOf(out, "sidebar");
  if (promoted.length > UI_PROMOTED_MAX) {
    for (const item of promoted.slice(UI_PROMOTED_MAX)) ignored.push({ op: "add", area: "sidebar", item, after: null });
    out = withList(out, "sidebar", promoted.slice(0, UI_PROMOTED_MAX));
  }
  const pins = listOf(out, "home");
  if (pins.length > UI_HOME_PINS_MAX) {
    for (const item of pins.slice(UI_HOME_PINS_MAX)) ignored.push({ op: "add", area: "home", item, after: null });
    out = withList(out, "home", pins.slice(0, UI_HOME_PINS_MAX));
  }
  return { config: out, ignored };
}

/** 最长公共子序列（保持相对顺序不动的那些项） */
function lcs(a: string[], b: string[]): Set<string> {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const keep = new Set<string>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) (keep.add(a[i]), i++, j++);
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return keep;
}

/**
 * 从基础到目标的最小补丁（去掉 → 加 / 移，位置用「排在谁后面」表示，团队默认改了顺序也能叠上去）：
 * applyUiPatch(base, diffUiPatch(base, target)).config 等于 target。
 */
export function diffUiPatch(base: UiConfig, target: UiConfig): UiPatch {
  const ops: UiPatchOp[] = [];
  for (const area of UI_AREAS) {
    const from = listOf(base, area);
    const to = listOf(target, area);
    for (const item of from) if (!to.includes(item)) ops.push({ op: "remove", area, item });
    const common = from.filter((x) => to.includes(x));
    const keep = lcs(common, to.filter((x) => from.includes(x)));
    to.forEach((item, i) => {
      if (keep.has(item)) return;
      ops.push({ op: from.includes(item) ? "move" : "add", area, item, after: i === 0 ? null : to[i - 1] });
    });
  }
  return { ops };
}

// ---------------------------------------------------------------- 改动与对比

/** 三区（运算顺序） */
export const UI_AREAS: readonly UiArea[] = ["sidebar", "today", "home"];
const AREA_NAME: Record<UiArea, string> = { sidebar: "侧栏", today: "首页「今天」", home: "首页的看板" };

/** 工具 / 表单给的一处改动：position 是改完后在那一区里的第几个（从 1 起）；加的时候不给 = 放到最后 */
export type UiChange = { op: "add" | "remove" | "move"; area: UiArea; item: string; position?: number };

/** 在当前生效配置上做几处改动，得到目标配置；项不合法、不存在、超上限时抛 UiConfigError（说明给模型看） */
export function applyUiChanges(current: UiConfig, changes: UiChange[]): UiConfig {
  let out = current;
  for (const c of changes) {
    if (!validItemId(c.area, c.item)) throw new UiConfigError(`「${c.item}」不是${AREA_NAME[c.area]}里可以改的项。${c.area === "home" ? "首页只能放应用。" : LOCKED_MESSAGE}`);
    const list = listOf(out, c.area);
    const has = list.includes(c.item);
    if (c.op === "remove") {
      if (c.area === "today" && isRequiredSection(c.item)) throw new UiConfigError(REQUIRED_SECTION_MESSAGE);
      if (!has) throw new UiConfigError(`「${c.item}」现在不在${AREA_NAME[c.area]}里`);
      out = withList(out, c.area, list.filter((x) => x !== c.item));
      continue;
    }
    if (c.op === "move" && !has) throw new UiConfigError(`「${c.item}」现在不在${AREA_NAME[c.area]}里，要先加上`);
    const rest = list.filter((x) => x !== c.item);
    const at = c.position === undefined ? rest.length : Math.min(Math.max(1, Math.trunc(c.position)), rest.length + 1) - 1;
    out = withList(out, c.area, [...rest.slice(0, at), c.item, ...rest.slice(at)]);
  }
  if (out.sidebar.promoted.length > UI_PROMOTED_MAX) throw new UiConfigError(`侧栏最多放 ${UI_PROMOTED_MAX} 个入口或应用`);
  if (listOf(out, "home").length > UI_HOME_PINS_MAX) throw new UiConfigError(HOME_PINS_FULL_MESSAGE);
  return parseUiConfig(out);
}

/** 对比卡的一行：same 不变、added 新增（绿）、moved 移动（蓝）、removed 去掉（红，只在「改前」那边出现） */
export type UiDiffMark = "same" | "added" | "moved" | "removed";
export type UiDiffRow = { id: string; mark: UiDiffMark };
export type UiAreaDiff = { before: UiDiffRow[]; after: UiDiffRow[]; changed: boolean };

/** 一区的前后对比：不在 LCS 里、两边都有的算移动 */
export function diffArea(before: string[], after: string[]): UiAreaDiff {
  const keep = lcs(
    before.filter((x) => after.includes(x)),
    after.filter((x) => before.includes(x)),
  );
  const mark = (x: string, mine: string[], other: string[]): UiDiffMark => (!other.includes(x) ? (mine === before ? "removed" : "added") : keep.has(x) ? "same" : "moved");
  const b = before.map((id) => ({ id, mark: mark(id, before, after) }));
  const a = after.map((id) => ({ id, mark: mark(id, after, before) }));
  return { before: b, after: a, changed: b.some((x) => x.mark !== "same") || a.some((x) => x.mark !== "same") };
}

export const diffUiConfig = (before: UiConfig, after: UiConfig): Record<UiArea, UiAreaDiff> => ({
  sidebar: diffArea(listOf(before, "sidebar"), listOf(after, "sidebar")),
  today: diffArea(listOf(before, "today"), listOf(after, "today")),
  home: diffArea(listOf(before, "home"), listOf(after, "home")),
});

export const sameUiConfig = (a: UiConfig, b: UiConfig) => UI_AREAS.every((area) => JSON.stringify(listOf(a, area)) === JSON.stringify(listOf(b, area)));

/** 首页「今天」是不是按产品默认（全部板块、按重要性排）：是的话首页照旧按重要性排，不按板块顺序 */
export const todayIsDefault = (c: UiConfig) => JSON.stringify(c.today.sections) === JSON.stringify(TODAY_KINDS);

/** 「广告落地页」（site）加进来之前就有的板块：之前存下的配置没记 known 时按它算 */
export const LEGACY_TODAY_SECTIONS: readonly TodayKind[] = ["connection", "stock", "rule", "pending", "goal", "anomaly"];

/**
 * 产品后来新加的「今天」板块补进已经存下的配置（团队默认）：只补存下时还不存在的（known 里没有的），
 * 用户当时就有、自己去掉的不补回。补在产品默认里它前面最近的、配置里还在的那一项后面；前面都不在就放最前。纯函数
 */
export function withNewTodaySections(c: UiConfig, known: readonly string[] | undefined): UiConfig {
  const k = known ?? LEGACY_TODAY_SECTIONS;
  const fresh = TODAY_KINDS.filter((x) => !k.includes(x) && !c.today.sections.includes(x));
  if (!fresh.length) return c;
  const sections = [...c.today.sections];
  for (const x of fresh) {
    const before = TODAY_KINDS.slice(0, TODAY_KINDS.indexOf(x)).reverse().find((y) => sections.includes(y));
    sections.splice(before ? sections.indexOf(before) + 1 : 0, 0, x);
  }
  return { ...c, today: { ...c.today, sections } };
}

/** 首页「今天」按板块顺序排（稳定排序：同一板块里保持重要性顺序）；产品默认时照旧按重要性 */
export function todayBySections<T extends { kind: TodayKind }>(items: T[], c: UiConfig): T[] {
  if (todayIsDefault(c)) return items;
  const at = (k: TodayKind) => c.today.sections.indexOf(k);
  return items.filter((x) => at(x.kind) >= 0).sort((a, b) => at(a.kind) - at(b.kind));
}

/** 失效项的签名（「提示一次」：同一组失效只提示一次） */
export const ignoredSignature = (ignored: { op: string; area: UiArea; item: string }[]): string =>
  ignored
    .map((o) => `${o.op}:${o.area}:${o.item}`)
    .sort()
    .join("|");

// ---------------------------------------------------------------- 版本说明与给界面的状态

/** 一版是怎么来的：change 在会话里说的 / edit 在资产页表单里改的 / undo 撤回 / revert 回退到某一版 / reset 恢复团队默认 / use 用了同事分享的界面 / hatch 上手时按角色孵化（shared/hatch.ts） */
export type UiNoteAction = "change" | "edit" | "undo" | "revert" | "reset" | "use" | "hatch";
/** 每一版的改动说明（存在版本数据里；界面按语言写成一句话，见 src/features/ui-config/model.ts noteText） */
export type UiChangeNote = {
  action: UiNoteAction;
  /** 相对上一版生效界面的改动 */
  changes: { area: UiArea; id: string; mark: Exclude<UiDiffMark, "same"> }[];
  /** 应用项的名字（应用后来删了也能写出来） */
  labels?: Record<string, string>;
  /** revert：回退到第几版 */
  version?: number;
  /** hatch：按哪个角色孵化 */
  role?: import("./onboarding.ts").WorkRole;
  /** use：用了谁的界面 */
  from?: string;
  /** 在会话里改的：哪个会话 */
  sessionId?: string;
};

export function noteOf(before: UiConfig, after: UiConfig, action: UiNoteAction, extra: Omit<UiChangeNote, "action" | "changes"> = {}): UiChangeNote {
  const d = diffUiConfig(before, after);
  const changes: UiChangeNote["changes"] = [];
  for (const area of UI_AREAS) {
    for (const r of d[area].after) if (r.mark !== "same") changes.push({ area, id: r.id, mark: r.mark });
    for (const r of d[area].before) if (r.mark === "removed") changes.push({ area, id: r.id, mark: "removed" });
  }
  return { action, changes, ...extra };
}

/** 侧栏要画的项（服务端已经把应用解析成名字与图标；打不开的应用不在里面） */
export type UiSidebarEntry = { id: string; kind: "nav"; key: UiNavKey } | { id: string; kind: "app"; ref: string; name: string; iconUrl?: string };

/** 首页放上来的看板（服务端已经解析成名字与图标；打不开的应用不在里面） */
export type UiHomePin = { id: string; ref: string; name: string; iconUrl?: string };

/** bootstrap 的 ui：生效的界面与它从哪来 */
export type UiState = {
  effective: UiConfig;
  sidebar: UiSidebarEntry[];
  /** 首页「今天」下面放的看板（h 流 2.5） */
  home: UiHomePin[];
  /** 团队默认：assetId 没有 = 产品默认；version 是当前版本号（产品默认为 0） */
  team: { assetId: string | null; version: number };
  /** 我的界面：assetId 没有 = 还没改过；customized = 补丁里有改动 */
  personal: { assetId: string | null; version: number; customized: boolean };
  /** 能改团队默认（工作空间所有者） */
  canEditTeam: boolean;
  /** 生效界面的指纹：变了说明界面改了（首页「今天」据此重取） */
  stamp: string;
  /** 个人改动里有引用失效的（团队默认删掉了、应用打不开了）：提示一次，确认后服务端记下签名 */
  notice?: { signature: string; items: { area: UiArea; id: string; label?: string }[] };
};

/** 确认卡（update_ui_config，PreviewView.component = "ui_config"）：侧栏与首页「今天」的迷你前后对比 */
export type UiConfigCardData = {
  scope: "me" | "team";
  action: "change" | "undo" | "reset";
  before: UiConfig;
  after: UiConfig;
  /** 应用项的名字 */
  labels: Record<string, string>;
  /** 团队默认现在是第几版（0 = 产品默认） */
  teamVersion: number;
  /** 确认后这份界面是第几版 */
  nextVersion: number;
};

/** 界面更新后推给前端的运行事件（ui_config_updated）：界面当场换、新项短暂高亮、底部「撤回」 */
export type UiConfigUpdatedEvent = { scope: "me" | "team"; version: number; added: string[]; action: "change" | "undo" | "reset" };

/** 资产库「界面」资产页（GET /api/ui-config/assets/:id）：一份界面的内容与版本；每一版的样子都按现在的团队默认叠出来 */
export type UiAssetView = {
  scope: "me" | "team";
  /** 是我自己的个人界面 */
  mine: boolean;
  /** 能改（团队默认：工作空间所有者；个人界面：本人） */
  canEdit: boolean;
  ownerName: string;
  /** 当前是第几版 */
  version: number;
  /** 团队默认现在是第几版（0 = 产品默认） */
  teamVersion: number;
  /** 当前的样子（个人界面 = 现在的团队默认 ⊕ 补丁） */
  config: UiConfig;
  note: UiChangeNote | null;
  /** 应用项的名字 */
  labels: Record<string, string>;
  /** 存档的旧版本（新的在前） */
  versions: { version: number; note: UiChangeNote | null; config: UiConfig; createdAt: number; createdBy: string; byName: string }[];
  /** 当前用户现在的生效界面（「用这份界面」的前后对比） */
  mineNow: UiConfig;
  /** 表单「添加」里能放进侧栏的应用（当前用户装了、打得开的） */
  apps: { ref: string; name: string }[];
  /** 个人界面和现在的团队默认不一样（「恢复默认」才有用） */
  customized: boolean;
  /** 当前版本是什么时候、谁改的 */
  updatedAt: number;
  updatedByName: string;
};

export const uiStamp = (c: UiConfig) => `${listOf(c, "sidebar").join(",")}|${c.today.sections.join(",")}|${listOf(c, "home").join(",")}`;
export const areaIds = listOf;
