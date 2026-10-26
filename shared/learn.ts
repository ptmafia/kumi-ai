/**
 * 学一下（docs/superpowers/specs/2026-10-26-l-design.md）：前后端共用的类型与纯函数。
 *
 * 一次学一下 = 一批（batch）：模型读完原文、对照现有记录后调 save_learnings，列出和现在不一样的几条（最多 8 条）；
 * 确认卡（预览组件 learn，数据 LearnCardData）给人勾选；确认后每条写进它该去的地方（LEARN_TARGET），
 * 结果卡（LearnBatchView）现取每条的状态，能逐条撤回。成员的团队条目先作为他的个人记忆生效，同时交给所有者（决策台 learned 来源）。
 * 所有给人看的字都是源文案（msg 标出，三语字典在 shared/i18n/locales/{en,ja}/learn.ts）+ 参数，用户内容只放参数里。
 */
import { msg, type Params } from "./i18n/index.ts";
import { fold } from "./text/fold.ts";

export const LEARN_TOOL = "save_learnings";
/** 六类：策略、决定、主推（背景信息）、要注意（团队记忆）、口径（本体变更卡）、只关于你（个人记忆） */
export const LEARN_KINDS = ["strategy", "decision", "featured", "note", "definition", "preference"] as const;
export type LearnKind = (typeof LEARN_KINDS)[number];
export const isLearnKind = (x: unknown): x is LearnKind => typeof x === "string" && (LEARN_KINDS as readonly string[]).includes(x);
/** 一张卡最多几条（多的请模型按类合并） */
export const LEARN_MAX_ITEMS = 8;
/** 背景信息三类对应的内置模板（server/ontology/context/templates.ts） */
export const LEARN_CONTEXT_TEMPLATE: Partial<Record<LearnKind, string>> = { strategy: "strategy", decision: "decision_log", featured: "monthly_featured" };
export const isContextKind = (k: LearnKind) => !!LEARN_CONTEXT_TEMPLATE[k];

/** 一段要翻译的文案（与 shared/decisions.ts 的 DecisionText 同形） */
export type LearnText = { m: string; p?: Params };

/** 模型给的一条（save_learnings 的 items[i]） */
export type LearnItemInput = {
  kind: LearnKind;
  /** 是什么：一句话（原则 / 决定 / 主推 / 要注意的事 / 口径名 / 偏好） */
  title: string;
  /** 学完是什么（写进去的内容） */
  after: string;
  /** 现在是什么（模型对照后写的；替换已有记录时以服务端读出的那条为准） */
  before?: string;
  /** 以后怎么用：一句结果 */
  usage: string;
  /** 原文里的原话（照抄） */
  quote: string;
  /** 要替换的已有背景信息条目 id（查背景信息拿到的） */
  replaces?: string;
  /** 生效期 / 决定日期（YYYY-MM-DD） */
  start?: string;
  end?: string;
  /** 主推：商品名（每个一行） */
  products?: string[];
  /** 口径：指标叫法 */
  term?: string;
};

/**
 * 这一条去哪：team = 直接写进团队的地方；personal = 记给你（个人记忆）；
 * owner = 团队的，交给所有者确认（成员；所有者点头前先作为他自己的记忆生效，口径类不先生效）
 */
export type LearnRoute = "team" | "personal" | "owner";

/** 确认卡上的一条 */
export type LearnCardItem = {
  index: number;
  kind: LearnKind;
  title: string;
  after: string;
  usage: string;
  quote: string;
  /** 原话在原文第几段（服务端按位置算；找不到段时为 null） */
  paragraph: number | null;
  /** 现在：替换的那条记录（服务端读出）或模型写的；没有为 null */
  before: string | null;
  /** 替换的那条是哪天记的（毫秒） */
  beforeAt?: number;
  /** 和已有记录冲突（会替换它） */
  conflict?: boolean;
  /** 冲突但不改写：新的带期限、旧的一直有效——这段时间临时取代，过了回到原来的 */
  override?: boolean;
  route: LearnRoute;
  /** owner 路线下个人记忆关着：不先对他生效，只交给所有者 */
  personalOff?: boolean;
  /** 公共本体里还没有这一类：确认时按内置模板一起建上 */
  newType?: boolean;
  /** 记不进去的原因（默认不勾、不能勾） */
  disabled?: LearnText;
  /** 生效期（策略、主推）或决定日期 */
  start?: string;
  end?: string;
};

/** 确认卡（预览组件 learn）的数据 */
export type LearnCardData = {
  /** 原文名（「双 11 复盘会纪要」） */
  source: string;
  /** 另有几条和现在记下的一致，没列出来 */
  same: number;
  /** 没读懂、先不记的几处 */
  unclear: string[];
  items: LearnCardItem[];
  /** 交给谁（成员看到时：所有者的名字） */
  owner?: string;
};

/** 一条的状态 */
export type LearnStatus = "active" | "pending_owner" | "awaiting_check" | "declined" | "reverted" | "failed";

/** 结果卡上的一条 */
export type LearnBatchItem = {
  id: string;
  index: number;
  kind: LearnKind;
  title: string;
  route: LearnRoute;
  status: LearnStatus;
  /** 没记进去 / 没撤回的原因 */
  error?: LearnText;
  /** 所有者点头后：谁定的（显示名） */
  decidedBy?: string;
  /** 能不能由看的人撤回 */
  canRevert: boolean;
  /** 成员的团队条目：有没有先给他自己记一份（口径类、个人记忆关着时没有） */
  personal?: boolean;
  /** 生效日期（YYYY-MM-DD，还没到时结果卡写「几号起生效」） */
  start?: string;
  /** 「去看」：背景信息在本体页、团队记忆在 Kumi 助手、个人记忆在个性化 */
  open?: "context" | "team_memory" | "personal_memory" | "ontology";
  /** 背景信息：写进的那一条（「去看」直接打开它） */
  ref?: { type: string; oid: string };
};

/** 结果卡（GET /api/learnings/batches/:id） */
export type LearnBatchView = {
  batchId: string;
  source: { name: string; assetId?: string };
  items: LearnBatchItem[];
  /** 交给谁（成员的批） */
  owner?: string;
  /** 是不是看的人自己学的（别人看这个会话时只读） */
  mine: boolean;
  at: number;
};

/** save_learnings 工具结果的 details（结果卡按它取批次） */
export type LearnedDetails = { kind: "learned"; v: 1; batchId: string };
export const isLearnedDetails = (d: unknown): d is LearnedDetails => !!d && typeof d === "object" && (d as LearnedDetails).kind === "learned" && typeof (d as LearnedDetails).batchId === "string";

const KIND_LABEL: Record<LearnKind, string> = {
  strategy: msg("learn::新策略"),
  decision: msg("learn::决定"),
  featured: msg("learn::主推"),
  note: msg("learn::要注意"),
  definition: msg("learn::新口径"),
  preference: msg("learn::只关于你"),
};
const TARGET_LABEL: Record<LearnKind, string> = {
  strategy: msg("learn::策略与原则"),
  decision: msg("learn::决策记录"),
  featured: msg("learn::本月主推"),
  note: msg("learn::团队记忆"),
  definition: msg("learn::本体口径"),
  preference: msg("learn::你的记忆"),
};
/** 卡上的类别标签（源文案） */
export const learnKindLabel = (k: LearnKind): string => KIND_LABEL[k];
/** 写进哪里（源文案） */
export const learnTargetLabel = (k: LearnKind): string => TARGET_LABEL[k];

/** 确认卡主按钮：所有者「记下这 N 条」；成员按给自己 / 交给所有者分开写；一条都没勾时 null */
export function learnConfirmLabel(c: { self: number; owner: number; ownerName?: string }): LearnText | null {
  if (c.self <= 0 && c.owner <= 0) return null;
  if (c.owner <= 0) return { m: msg("learn::记下这 {n} 条"), p: { n: c.self } };
  if (c.self <= 0) return { m: msg("learn::交给 {owner} 的 {n} 条"), p: { n: c.owner, owner: c.ownerName ?? "" } };
  return { m: msg("learn::记下：{a} 条给我，{b} 条交给 {owner}"), p: { a: c.self, b: c.owner, owner: c.ownerName ?? "" } };
}

/** 原文分段（按换行；连续空行算一个分隔），去掉空段 */
export function paragraphsOf(text: string): string[] {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** 原话在原文第几段（从 1 数；折叠全角、大小写、空白后比较）；找不到为 null */
export function paragraphOf(text: string, quote: string): number | null {
  const q = fold(quote);
  if (!q) return null;
  const ps = paragraphsOf(text);
  const i = ps.findIndex((p) => fold(p).includes(q));
  return i >= 0 ? i + 1 : null;
}
