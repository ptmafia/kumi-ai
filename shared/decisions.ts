/**
 * 「等你处理」（决策台，docs/superpowers/specs/2026-10-26-decision-contract.md）：所有要人拍板的事的共用数据结构与纯函数，前后端共用。
 *
 * 一件事（DecisionItem）= 要定什么（title）+ 卡在哪（blocker）+ Kumi 的推荐与理由（recommendation）+ 拍板按钮（actions）。
 * 文案一律是 DecisionText（源文案 + 参数）：源文案用 msg() 标出、三语字典里有译文；用户内容（会话名、活动名、数）只放参数里。
 * 这样页面、首页一行、对话里的回答用同一份数据，各自按界面语言写出来（translate / t），不让模型编列表。
 *
 * 来源（server/decisions/registry.ts 注册）各管一类：list 按这个人的身份列出他要定的事，decide 执行拍板，revert 撤回。
 */
import { interpolate, msg, translate, type Locale, type Params } from "./i18n/index.ts";

/** 十类事项：前五类「卡着事情」（有人或有钱在等），后五类「有空再看」（没人在等） */
export const DECISION_KINDS = ["approval", "question", "rule_action", "review", "setup_request", "learned", "suggestion", "paused", "uncertified_metric", "ontology_change"] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const isDecisionKind = (x: unknown): x is DecisionKind => typeof x === "string" && (DECISION_KINDS as readonly string[]).includes(x);

/** 紧急度：blocking = 卡着事情（侧栏数字只数这一组）；later = 有空再看 */
export type DecisionUrgency = "blocking" | "later";
/** 每类默认的紧急度（来源可以不写；写了以来源为准——例如学到的说法永远是 later） */
export const DECISION_DEFAULT_URGENCY: Record<DecisionKind, DecisionUrgency> = {
  approval: "blocking",
  question: "blocking",
  rule_action: "blocking",
  review: "blocking",
  setup_request: "blocking",
  learned: "later",
  suggestion: "later",
  paused: "later",
  uncertified_metric: "later",
  ontology_change: "later",
};

/** 一段要翻译的文案：m 是源文案（简体中文，msg() 标出的字面量），p 是参数（用户内容、数字都放这里） */
/** names：名字清单参数（活动名、商品名），按语言加引号（中日「A」「B」，英文 “A”, “B”）后填进同名占位符；lists：一般清单，按语言的分隔符连起来（中日「、」，英文「, 」） */
export type DecisionText = { m: string; p?: Params; names?: Record<string, string[]>; lists?: Record<string, string[]> };
export const dt = (m: string, p?: Params, names?: Record<string, string[]>, lists?: Record<string, string[]>): DecisionText => ({ m, ...(p ? { p } : {}), ...(names ? { names } : {}), ...(lists ? { lists } : {}) });
/** 名字清单按语言写：中日「A」「B」，英文 “A”, “B”；超过 max 个写「等 N 个」 */
export function quotedNames(locale: Locale, names: string[], max = 3): string {
  const shown = names.slice(0, max);
  const more = names.length - shown.length;
  if (locale === "en") return shown.map((x) => `“${x}”`).join(", ") + (more > 0 ? ` and ${more} more` : "");
  return shown.map((x) => `「${x}」`).join("") + (more > 0 ? (locale === "ja" ? `ほか ${more} 件` : `等 ${more} 个`) : "");
}
const withNames = (locale: Locale, x: DecisionText): Params | undefined =>
  x.names || x.lists
    ? { ...x.p, ...Object.fromEntries(Object.entries(x.names ?? {}).map(([k, v]) => [k, quotedNames(locale, v)])), ...Object.fromEntries(Object.entries(x.lists ?? {}).map(([k, v]) => [k, v.join(locale === "en" ? ", " : "、")])) }
    : x.p;
/** 按语言写出来：服务端、对话里、界面里都用它（同一份写法） */
export const decisionText = (locale: Locale, x: DecisionText | undefined): string => (x ? translate(locale, x.m, withNames(locale, x)) : "");
/** 不翻译、只插值（测试与日志用） */
export const decisionTextRaw = (x: DecisionText | undefined): string => (x ? interpolate(x.m.replace(/^[a-z][a-z-]*::/, ""), withNames("zh", x)) : "");

/** 「在会话里看」「打开评审」等点了去哪（前端换成路由；与首页「今天」的 TodayRoute 同一套名字） */
export type DecisionRoute =
  | { name: "chat"; sessionId: string }
  | { name: "review"; reviewId: string }
  | { name: "automation"; id: string }
  | { name: "rules"; ontologyId: string; ruleId: string }
  | { name: "ontology"; ontologyId: string; tab?: "pending" | "metrics" }
  | { name: "connections"; integrationId?: string }
  | { name: "settings"; tab: "billing" | "publish" | "members" };

/**
 * 拍板之后怎么撤回（拍板事项 3）：
 *   - delay：平台上的操作。界面先等 DECISION_DELAY_MS 再真的调用 decide，这段时间里能撤销；执行后 decide 返回的 revert 就是「恢复原样」（同样先等 5 秒）。
 *   - revert：写进资产的（策略、记忆、口径、评审结论……）。立即生效，decide 返回的 revert 随时能撤回到上一版。
 *   - none：本身就是「不做」的选择（拒绝、不用、先不）。撤回 = 让这件事回到清单里，由决策台自己处理（删掉回执），来源不用写 revert。
 */
export type DecisionUndo = "delay" | "revert" | "none";
export const DECISION_DELAY_MS = 5_000;

export type DecisionAction = {
  /** 来源内唯一、稳定（"approve"、"pause"、"option:2"……）；"defer" 是决策台保留的「先不」 */
  id: string;
  /** 按钮上的字：写成动作本身（「暂停这 2 个」「通过」「补上」），不写「同意」「确定」 */
  label: DecisionText;
  /** 主按钮 = 推荐的做法；一件事最多一个 */
  primary?: boolean;
  undo: DecisionUndo;
  /** 要人写一句话（「不，改成…」「我来说…」「退回并写意见」）：点了先展开输入框，提交时作为 input 交给 decide */
  input?: { placeholder: DecisionText; required?: boolean; /** 提交按钮的字（「发给 Kumi」「退回」）；不给时用按钮本身的字 */ submit?: DecisionText; /** 输入框下一行说明（提交后会怎样） */ hint?: DecisionText };
  /** 「先不」放几天（只对 id = "defer" 有用；默认 1 = 明天再看） */
  deferDays?: number;
  /** 只是去一个地方（「去开通」「看套餐」「在会话里回答」）：界面直接跳转，不调用 decide */
  open?: DecisionRoute;
};

export type DecisionItem = {
  /** 全局唯一且稳定：`<kind>:<来源自己的编号>`（同一件事每次列出来都是同一个 id，撤回、先不都按它记） */
  id: string;
  kind: DecisionKind;
  urgency: DecisionUrgency;
  /** 要定什么（标题） */
  title: DecisionText;
  /** 卡在哪（第二行灰字）：谁在等、等的是什么；「等了多久」「几点过期」由界面按 since / expiresAt 写，不放这里 */
  blocker: DecisionText;
  /** 从什么时候开始等（毫秒）；界面写「等了 2 小时」，同组里等得久的更急 */
  since: number;
  /** 过期时间（确认卡、评审截止）：界面写「今晚 23:00 前没处理就作废」 */
  expiresAt?: number;
  /** 暖色的一句（「还在花钱：昨天 ¥5,300」）：只有真的在花钱 / 在损失时才写；有它的排在最前 */
  hot?: DecisionText;
  /**
   * Kumi 的推荐：text 是推荐什么，reason 是为什么（带数和出处，不写空话），source 是出处行（「Meta × Ptengine · 10/25 与前 7 天比」）。
   * actionId 指向 actions 里的主按钮。有空再看的事必须有推荐和理由，说不出理由的不进清单（normalizeDecisionItem 丢掉）；
   * 卡着的事可以没有推荐（例如 Kumi 发问时没标推荐项：只列选项）。
   */
  recommendation?: { text: DecisionText; reason: DecisionText; source?: DecisionText; actionId: string };
  /**
   * 参考（p2：评审对照团队的「策略与原则」给的一句，server/decisions/review-reference.ts）：只是参考，不指向按钮、不改主按钮，
   * 界面画成「参考」框并写明 Kumi 不替你下结论。text 是那一句，source 是对照的哪条（「对照策略与原则「新客获取优先」」）。
   */
  reference?: { text: DecisionText; source?: DecisionText; /** 对照的是哪条（策略标题，用户内容）：收起时写「参考 · 「X」：…」 */ about?: string };
  actions: DecisionAction[];
  /** 想细看去哪（「在会话里看」「打开评审」） */
  link?: DecisionRoute;
  /** 同组里的急迫程度 0–100（越大越靠前）；来源按自己的规则给，打平时按 since 早的在前 */
  score: number;
  /** 这件事涉及的对象编号（_oid，可选）：首页「今天」里同样这些对象的提醒不再另给「准备暂停」，改成指到这里 */
  refs?: string[];
};

/** 拍板后的结果（来源 decide / revert 的返回值） */
export type DecisionOutcome = {
  /** 这一行收起后写什么（「已暂停「2611_retarget」「秋冬新品种草」」） */
  done: DecisionText;
  /**
   * 怎么撤回：label 是按钮（「恢复投放」「撤回」），data 原样交回来源的 revert（来源自己定内容：反向操作的参数、上一版的版本号……）。
   * 动作是 undo: "delay" 时，撤回同样先等 5 秒（界面处理）。没有 revert = 不能撤回（只有 undo: "none" 的动作可以这样）。
   */
  revert?: { label: DecisionText; data: unknown };
  /**
   * 恢复原样之后又要再做一次（p2：「又要暂停」）：按钮上的字（「重新暂停广告活动」）。只给平台操作（undo: delay）、来源实现了 redo 的；
   * 撤回成功后回执写 redoLabel，点了调用来源的 redo（拿到的是 revert.data），回执回到「已执行」。
   */
  redo?: { label: DecisionText };
  /** 拍完去哪看结果（可选） */
  link?: DecisionRoute;
};

/** 回执：今天处理过的每一件（页面「今天处理过 N 件」、撤回按它找） */
export type DecisionReceipt = {
  id: string;
  itemId: string;
  kind: DecisionKind;
  actionId: string;
  title: DecisionText;
  done: DecisionText;
  /** 拍板的人 */
  by: string;
  at: number;
  /** 能撤回时的按钮字；撤回过的没有 */
  revertLabel?: DecisionText;
  /** 撤回要不要先等 5 秒（拍板的动作是 delay） */
  revertDelay?: boolean;
  revertedAt?: number;
  /** 撤回成功之后能再做一次时的按钮字（「重新暂停广告活动」）；同样先等 5 秒（redoDelay） */
  redoLabel?: DecisionText;
  redoDelay?: boolean;
  /** 来源后来补写的结果（例如「补上」之后后台建好了 / 没建成）：state 决定打勾还是写原因 */
  result?: { state: "done" | "failed"; text: DecisionText; at: number };
  /** 先不：到这个时间之前这件事不出现在清单里 */
  until?: number;
  link?: DecisionRoute;
};

/** 某一类这次取不到（「评审这部分暂时取不到 · 重试」；组标题写「至少 N 件」，侧栏数字后加「+」） */
export type DecisionGap = { kind: DecisionKind };

/** GET /api/decisions 的结果：页面、首页一行、对话里的回答都用它 */
export type DecisionDesk = {
  items: DecisionItem[];
  gaps: DecisionGap[];
  /** 今天处理过的（最新的在前） */
  handled: DecisionReceipt[];
  /** Kumi 在替你盯什么（空状态也让人放心）；没有可写的就不给 */
  watching?: { rules: number; automations: number; connections: number };
  /** 你请别人做、还在等的（成员请所有者开通……）：只给进展 */
  waiting?: { text: DecisionText; since: number }[];
  /** 有东西还在后台准备（评审的参考正在生成）：界面过这么多毫秒再取一次；没有就不给 */
  refreshIn?: number;
  at: number;
};

// ---------------------------------------------------------------- 校验与排序

const isText = (x: unknown): x is DecisionText => !!x && typeof x === "object" && typeof (x as DecisionText).m === "string" && !!(x as DecisionText).m.trim();

/**
 * 来源给的一件事是否合格：缺字段、推荐指向不存在的按钮、有空再看却说不出理由的，返回 null（不进清单）。
 * 只留一个主按钮：有推荐时主按钮就是推荐的那个。
 */
export function normalizeDecisionItem(x: DecisionItem): DecisionItem | null {
  if (!x || typeof x.id !== "string" || !x.id.startsWith(x.kind + ":") || !isDecisionKind(x.kind)) return null;
  if (!isText(x.title) || !isText(x.blocker) || !Array.isArray(x.actions) || !x.actions.length) return null;
  if (x.urgency !== "blocking" && x.urgency !== "later") return null;
  const rec = x.recommendation;
  if (rec && (!isText(rec.text) || !isText(rec.reason) || !x.actions.some((a) => a.id === rec.actionId))) return null;
  if (x.urgency === "later" && !rec) return null;
  const ids = new Set<string>();
  for (const a of x.actions) {
    if (!a || typeof a.id !== "string" || !a.id || ids.has(a.id) || !isText(a.label)) return null;
    if (a.undo !== "delay" && a.undo !== "revert" && a.undo !== "none") return null;
    ids.add(a.id);
  }
  const primary = rec?.actionId ?? x.actions.find((a) => a.primary)?.id;
  // 参考写坏了（空的）只丢参考，这件事照样列出
  const { reference, ...rest } = x;
  const ref = reference && isText(reference.text) ? { text: reference.text, ...(isText(reference.source) ? { source: reference.source } : {}), ...(typeof reference.about === "string" && reference.about.trim() ? { about: reference.about.trim() } : {}) } : undefined;
  return { ...rest, ...(ref ? { reference: ref } : {}), score: Number.isFinite(x.score) ? Math.max(0, Math.min(100, x.score)) : 0, actions: x.actions.map((a) => ({ ...a, primary: a.id === primary ? true : undefined })) };
}

/** 排序：卡着的在前；同组里在花钱的（hot）在前，再按 score 高、等得久、id */
export function rankDecisions(items: DecisionItem[]): DecisionItem[] {
  const g = (x: DecisionItem) => (x.urgency === "blocking" ? 0 : 1);
  return [...items].sort((a, b) => g(a) - g(b) || Number(!!b.hot) - Number(!!a.hot) || b.score - a.score || a.since - b.since || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const blockingDecisions = (d: Pick<DecisionDesk, "items">) => d.items.filter((x) => x.urgency === "blocking");
export const laterDecisions = (d: Pick<DecisionDesk, "items">) => d.items.filter((x) => x.urgency === "later");

/** 侧栏数字：只数卡着事情；有一类取不到时 plus = true（显示「3+」） */
export function decisionBadge(d: Pick<DecisionDesk, "items" | "gaps">): { count: number; plus: boolean } {
  const count = blockingDecisions(d).length;
  const plus = d.gaps.some((x) => DECISION_DEFAULT_URGENCY[x.kind] === "blocking");
  return { count, plus };
}

/** 首页「今天」顶部一行：有卡着的写件数与最急的一件；只剩不急的只写件数；都没有写「现在没有要你拍板的事」 */
export type DecisionSummary = { state: "blocking"; count: number; top: DecisionItem; later: number } | { state: "later"; later: number } | { state: "empty" };
export function decisionSummary(d: Pick<DecisionDesk, "items">): DecisionSummary {
  const b = rankDecisions(blockingDecisions(d));
  const later = laterDecisions(d).length;
  if (b.length) return { state: "blocking", count: b.length, top: b[0], later };
  if (later) return { state: "later", later };
  return { state: "empty" };
}

export const DECISION_KIND_LABEL: Record<DecisionKind, string> = {
  approval: msg("decisions::确认"),
  question: msg("decisions::提问"),
  rule_action: msg("decisions::自动规则准备好的动作"),
  review: msg("decisions::评审"),
  setup_request: msg("decisions::成员请你开通"),
  learned: msg("decisions::学到的团队说法"),
  suggestion: msg("decisions::建议补上"),
  paused: msg("decisions::停了的自动化"),
  uncertified_metric: msg("decisions::口径还没认证"),
  ontology_change: msg("decisions::本体里要人看的变化"),
};

/** 「先不」按钮（决策台自己记：deferDays 天后的 0 点再出现）；来源要「明天再看」就放它 */
export const deferAction = (deferDays = 1): DecisionAction => ({ id: "defer", label: dt(msg("decisions::明天再说")), undo: "none", ...(deferDays !== 1 ? { deferDays } : {}) });
