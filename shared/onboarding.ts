/**
 * 对话式上手（docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md）：前后端共用的类型、步骤状态机与固定话术。
 *
 * 第一次进入工作空间（还没有自己发起过会话）时，服务端建一个普通会话「开始使用 Kumi」，Kumi 的每一步是会话里的一条说明
 * （kumi.onboarding，server/onboarding/service.ts 写入）。步骤由这里的状态机推进，话术是固定模板，不交给模型自由发挥。
 *
 * 两条线（按身份自动选）：
 *   - owner（新建工作空间的所有者）：role 认识你 → hatch 长出你的 Kumi（孵化，shared/hatch.ts）→ connect 接上数据 → answer 第一个答案
 *     → today 「今天」提醒 →（诞生记录）→ invite 叫上同事
 *   - member（被邀请的编辑者 / 成员）：role 欢迎并问负责什么 → tune 你的界面（角色与团队默认不同时的个人微调）→ rules 团队口径 → try 试一个 → needs 需要你的时候
 *   - viewer（查看者）：role → rules → needs（不出现要写操作或要发起会话的步骤）
 */
import { msg } from "./i18n/index.ts";
import type { StandardPlatform } from "./ontology/standard-actions.ts";
import type { UiConfig } from "./ui-config.ts";
import type { BirthRecord, HatchPlan, HatchVia } from "./hatch.ts";

export const ONBOARDING_NOTE_TYPE = "kumi.onboarding";

export const ONBOARDING_TRACKS = ["owner", "member", "viewer"] as const;
export type OnboardingTrack = (typeof ONBOARDING_TRACKS)[number];

export const ONBOARDING_STEPS = ["role", "hatch", "connect", "answer", "today", "invite", "tune", "rules", "try", "needs"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/** 每条线的步骤（按顺序） */
export const TRACK_STEPS: Record<OnboardingTrack, readonly OnboardingStep[]> = {
  owner: ["role", "hatch", "connect", "answer", "today", "invite"],
  member: ["role", "tune", "rules", "try", "needs"],
  viewer: ["role", "rules", "needs"],
};

/** 角色（「你平时主要负责什么」）：存成个人记忆的结构字段 role，只用来挑推荐问题与「今天」的默认板块 */
export const WORK_ROLES = ["ads", "ecommerce", "content", "lead"] as const;
export type WorkRole = (typeof WORK_ROLES)[number];
export const isWorkRole = (x: unknown): x is WorkRole => typeof x === "string" && (WORK_ROLES as readonly string[]).includes(x);

/** 快捷回复上的叫法（源文案，界面 t(x)） */
export const WORK_ROLE_LABEL: Record<WorkRole, string> = {
  ads: msg("广告投放"),
  ecommerce: msg("电商运营"),
  content: msg("内容 / 社媒"),
  lead: msg("管团队、看全局"),
};
/** 存进「关于你」的那一句（源文案，按用户的界面语言写进记忆） */
export const WORK_ROLE_MEMORY: Record<WorkRole, string> = {
  ads: msg("负责广告投放"),
  ecommerce: msg("负责电商运营"),
  content: msg("负责内容和社媒"),
  lead: msg("管团队、看全局"),
};
/** 被邀请的人那条线不列「管团队」（设计稿 B ①） */
export const rolesFor = (track: OnboardingTrack): WorkRole[] => (track === "owner" ? [...WORK_ROLES] : ["ads", "ecommerce", "content"]);

/** 「今天」按角色优先的板块（shared/today.ts pickToday 的 prefer） */
export const ROLE_TODAY_KINDS: Record<WorkRole, readonly ("connection" | "stock" | "site" | "rule" | "pending" | "goal" | "anomaly")[]> = {
  ads: ["site", "anomaly", "rule"],
  ecommerce: ["stock", "anomaly"],
  content: ["site", "anomaly"],
  lead: ["goal", "pending"],
};

/** 每一步的小标题（界面上 Kumi 那一条上方的一行；源文案，t(x)） */
export const STEP_TITLE: Record<OnboardingStep, string> = {
  role: msg("认识你"),
  hatch: msg("长出你的 Kumi"),
  tune: msg("你的界面"),
  connect: msg("接上数据"),
  answer: msg("第一个答案"),
  today: msg("以后不用你来问"),
  invite: msg("叫上同事"),
  rules: msg("这里的规矩"),
  try: msg("试一个"),
  needs: msg("需要你的时候"),
};

/** 每一步「跳过」那个快捷回复的叫法（源文案，t(x)；也是跳过后显示成用户说的那一句） */
export const SKIP_LABEL: Record<OnboardingStep, string> = {
  role: msg("直接开始"),
  hatch: msg("先不用"),
  tune: msg("不用了"),
  connect: msg("以后再接"),
  answer: msg("先跳过"),
  today: msg("先不用"),
  invite: msg("以后再说"),
  rules: msg("以后再说"),
  try: msg("以后再说"),
  needs: msg("以后再说"),
};

// ---------------------------------------------------------------- 状态

/** 等着一次普通运行结束再往下走：today = 建「今天」规则的那次；try = 点了试一个问题；upload = 选了上传表格；connect = 正在接某个平台 */
export type OnboardingAwait =
  | { kind: "today"; text: string; at: number; check: string }
  | { kind: "try"; text: string; at: number }
  | { kind: "upload"; at: number }
  /** platform：在接的标准平台；source：不在标准平台里、在对话里接的来源名（孵化声明的「小红书」） */
  | { kind: "connect"; at: number; platform?: StandardPlatform; source?: string; integrationId?: string };

export type OnboardingState = {
  track: OnboardingTrack;
  /** 当前停在哪一步（null = 走完了） */
  current: OnboardingStep | null;
  done: OnboardingStep[];
  skipped: OnboardingStep[];
  role: WorkRole | null;
  /** connect 是怎么完成的（platform = 接了平台；upload = 上传了表格；sample = 先看了示例数据） */
  via?: "platform" | "upload" | "sample";
  await?: OnboardingAwait | null;
  /** 经过了、但这个人这里没有出现的步骤（已有团队默认的所有者没有孵化、角色和团队一样的成员没有微调）：编号跳过它 */
  na?: OnboardingStep[];
  /** 孵化（所有者、新工作空间）：开始与各格长出的时间，诞生记录与「已孵化」用 */
  hatch?: HatchState;
  /** 每次推进 +1：界面据此判断要不要重新读会话 */
  rev: number;
};

/** 孵化的时间点（毫秒）：startedAt 进上手的时刻（真正的 0）；confirmedAt 确认界面；其余是各格长出的时刻；birthAt 写了诞生记录 */
export type HatchState = { startedAt: number; /** 孵化方案（角色模板 / 一句话声明 / 通用；shared/hatch.ts HatchPlan）：孵化步骤与确认卡按它画、确认时按它写 */ plan?: HatchPlan; confirmedAt?: number; /** 确认时起的名字（确认过的卡片显示它） */ name?: string; /** 第一个答案算的指标（按界面语言的名字） */ answerMetrics?: string[]; connectedAt?: number; answeredAt?: number; ruleAt?: number; hatchedAt?: number; birthAt?: number; /** 最近写的那份诞生记录是合上的（四格都是真的）：对话以外合上时不再重写（server/onboarding/service.ts closeBirth） */ birthClosed?: true; integrationId?: string };

export function initialState(track: OnboardingTrack): OnboardingState {
  return { track, current: TRACK_STEPS[track][0], done: [], skipped: [], role: null, await: null, rev: 0 };
}

export const isFinished = (s: Pick<OnboardingState, "current">): boolean => s.current === null;

/**
 * 推进一步：把 step 记成 done / skipped，current 移到这条线里下一个还没做过的步骤（没有就 null = 走完）。
 * 只认当前这一步（不是当前步骤的操作原样返回，重复点、两个标签页同时点都不会跳步）。
 * 接数据跳过了（或只看了示例数据）时，「第一个答案」一起跳过——没有自己的数可答。
 */
export function advance(s: OnboardingState, step: OnboardingStep, outcome: "done" | "skipped"): OnboardingState {
  if (s.current !== step) return s;
  const done = outcome === "done" ? [...new Set([...s.done, step])] : s.done.filter((x) => x !== step);
  const skipped = outcome === "skipped" ? [...new Set([...s.skipped, step])] : s.skipped.filter((x) => x !== step);
  const list = TRACK_STEPS[s.track];
  const next = list.slice(list.indexOf(step) + 1).find((x) => !done.includes(x) && !skipped.includes(x)) ?? null;
  return { ...s, done, skipped, current: next, await: null, rev: s.rev + 1 };
}

/** 走完整条线还差哪几步（界面「接着做」那一行用；当前一步在最前） */
export function remaining(s: OnboardingState): OnboardingStep[] {
  if (!s.current) return [];
  const list = TRACK_STEPS[s.track];
  return list.slice(list.indexOf(s.current)).filter((x) => !s.done.includes(x) && !s.skipped.includes(x));
}

/** 哪些步骤会动工作空间（接数据、建规则、邀请）：查看者那条线一个都没有（测试守着） */
export const WRITE_STEPS: readonly OnboardingStep[] = ["connect", "today", "invite"];

/** 起点：所有者走 owner；编辑者、成员走 member；查看者走 viewer */
export const trackOf = (role: "owner" | "editor" | "member" | "viewer"): OnboardingTrack => (role === "owner" ? "owner" : role === "viewer" ? "viewer" : "member");

// ---------------------------------------------------------------- 会话里的一条（kumi.onboarding 的 details）

export type OnboardingKpi = { label: string; value: number | null; format: string; currency?: string; previous: number | null; change: number | null; /** 跌了是好事（花费、跳出） */ goodWhen?: "up" | "down"; text?: string };
export type OnboardingAnswer =
  | { kind: "result"; title: string; kpis: OnboardingKpi[]; sentence: string; source: string; questions: string[]; sample?: boolean }
  | { kind: "choose"; choice: { key: string; title: string; options: { value: string; label: string }[] } }
  | { kind: "blocked"; message: string; integrationId?: string }
  | { kind: "error"; message: string };

export type OnboardingNoteDetails = {
  v: 1;
  step: OnboardingStep | "closing" | "birth";
  /** 用户这一步之前点的那个快捷回复（显示成用户说的一句） */
  reply?: string;
  /** 刚接好的平台（这一条上方居中一行「Meta 广告已连接 · 只读」） */
  connected?: string;
  /** Kumi 说的话（按用户的界面语言写好；段落用空行分开） */
  text: string;
  /** 每步的结构 */
  roles?: WorkRole[];
  platforms?: StandardPlatform[];
  answer?: OnboardingAnswer;
  rules?: string[];
  ontologyId?: string;
  questions?: string[];
  /** today：能建规则时的规则一句话与默认检查时间（HH:mm） */
  rule?: { sentence: string; time: string } | null;
  /** hatch：长出的界面（确认卡）；name 默认是工作空间名；platform / source 是首选数据来源（都没有 = 让人选）；summary 是一句话声明的概括 */
  hatch?: { role: WorkRole | null; name: string; platform: StandardPlatform | null; source?: string; summary?: string; via?: HatchVia; config: UiConfig };
  /** connect：孵化声明里不在内置平台的来源（多一块「在对话里接上 X」） */
  source?: string;
  /** tune：成员的个人微调（现有界面对比卡） */
  tune?: { before: UiConfig; after: UiConfig; labels: Record<string, string> };
  /** birth：诞生记录 */
  birth?: BirthRecord;
};

export const isOnboardingNote = (d: unknown): d is OnboardingNoteDetails =>
  !!d && typeof d === "object" && (d as { v?: unknown }).v === 1 && typeof (d as { step?: unknown }).step === "string" && typeof (d as { text?: unknown }).text === "string";

/** GET /api/onboarding */
export type OnboardingView = { sessionId: string | null; state: OnboardingState | null };

/** POST /api/onboarding/act 的选择 */
export type OnboardingAct =
  | { step: "role"; choice: "pick"; role: WorkRole }
  /** 角色页用一句话说你做什么（1–500 字）：模型声明孵化内容；不是在说自己做什么时 send 原话 */
  | { step: "role"; choice: "describe"; text: string }
  /** 确认卡：名字 + 怎么接着（platform 就用这个、接上首选平台 / choose 换个平台 / sample 先用示例数据 / later 以后再接 / edit 改一改） */
  | { step: "hatch"; choice: "accept"; name: string; then: HatchThen }
  | { step: "tune"; choice: "accept" }
  | { step: OnboardingStep; choice: "skip" }
  | { step: "connect"; choice: "platform"; platform: StandardPlatform }
  | { step: "connect"; choice: "check" }
  | { step: "connect"; choice: "upload" }
  | { step: "connect"; choice: "sample" }
  | { step: "connect"; choice: "resume" }
  /** 在对话里接孵化声明里的来源 */
  | { step: "connect"; choice: "source" }
  | { step: "answer"; choice: "pick"; key: string; value: string; label?: string }
  | { step: "answer"; choice: "retry" }
  | { step: "today"; choice: "accept"; time: string }
  | { step: "try"; choice: "ask"; text: string }
  | { step: "invite"; choice: "done" };

export const HATCH_THEN = ["platform", "choose", "sample", "later", "edit", "upload"] as const;
export type HatchThen = (typeof HATCH_THEN)[number];

/** act 的结果：send = 界面接着把这句话当普通消息发出去（建规则、试一个问题、接没有内置模板的平台）；connect = 打开填凭据的抽屉 */
export type OnboardingActResult = {
  state: OnboardingState;
  send?: string;
  connect?: { integrationId: string; name: string };
  /** upload：界面打开选文件，并把这句话放进输入框 */
  prefill?: string;
  /** 放进输入框并把光标放进去（孵化「改一改」：说一句话改界面） */
  draft?: string;
};

/**
 * 上手时上传表格：文件传上来后服务端按表格结构给一整句（开头就是选「上传表格」时放进输入框的那句）。
 * 输入框还是空的、或者还是那句开头（用户没改过）时换成整句；用户已经改成别的话就不动。
 */
export const adoptUploadPrefill = (draft: string, prefill: string): string => (!draft.trim() || prefill.startsWith(draft.trim()) ? prefill : draft);

/** 检查时间：HH:mm（00:00–23:59，整 5 分钟不强求） */
export const validTime = (t: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

// ---------------------------------------------------------------- 按角色挑的问题（源文案；服务端 / 界面按语言 translate）

/** 每个平台类别常问的三个问题（「试一个」与第一个答案下面的接着问） */
export const PLATFORM_QUESTIONS: Record<"ads" | "shopify" | "ptengine", string[]> = {
  ads: [msg("上周哪个活动 ROAS 最低？"), msg("最近 7 天每天花了多少？"), msg("上周花费比前一周多了多少？")],
  shopify: [msg("上周卖了多少，客单价多少？"), msg("现在有哪些商品快缺货了？"), msg("上周来了多少新客？")],
  ptengine: [msg("上周网站的访问从哪些来源来？"), msg("上周哪个落地页跳出最多？"), msg("最近 7 天每天有多少访问？")],
};
/** 还没接任何数据时的三个问题（不编数） */
export const NO_DATA_QUESTIONS = [msg("Kumi 能帮我做哪些事？"), msg("我手上有一份花费表，怎么让你帮我看？"), msg("接上广告平台要做什么？")];

/** 角色优先看哪类平台 */
const ROLE_PLATFORM_ORDER: Record<WorkRole | "none", ("ads" | "shopify" | "ptengine")[]> = {
  ads: ["ads", "shopify", "ptengine"],
  ecommerce: ["shopify", "ads", "ptengine"],
  content: ["ptengine", "ads", "shopify"],
  lead: ["ads", "shopify", "ptengine"],
  none: ["ads", "shopify", "ptengine"],
};
export const platformGroup = (p: StandardPlatform): "ads" | "shopify" | "ptengine" | null =>
  p === "meta" || p === "google_ads" ? "ads" : p === "shopify" ? "shopify" : p === "ptengine" ? "ptengine" : null;

/**
 * 按角色挑三个问题，只挑接好了的平台能答的；角色对应的平台没接时用接好的别的平台。管团队、看全局：每类各取第一个。
 * 一个平台都没有时给 NO_DATA_QUESTIONS。返回源文案。
 */
export function roleQuestions(role: WorkRole | null, platforms: readonly StandardPlatform[], max = 3): string[] {
  const groups = ROLE_PLATFORM_ORDER[role ?? "none"].filter((g) => platforms.some((p) => platformGroup(p) === g));
  if (!groups.length) return NO_DATA_QUESTIONS.slice(0, max);
  const out: string[] = [];
  if (role === "lead") for (const g of groups) out.push(PLATFORM_QUESTIONS[g][0]);
  for (const g of groups) for (const q of PLATFORM_QUESTIONS[g]) if (!out.includes(q)) out.push(q);
  return out.slice(0, max);
}

/**
 * 第一个答案按角色算哪几个指标（默认本体里的指标名，server/ontology/packs）：按顺序试，指标有就算、没有就跳过；都没有时用接着的一组。
 * needs：这组靠的那个数（ROAS 靠转化价值、单次转化成本靠转化数）上周和前一周都是 0 / 没有时跳过这一组——
 * B2B 的广告账户没有转化价值（成交在 CRM 里），以前第一个答案是「ROAS 0.00」（2026-10-27 本体实测）。
 * worst：按活动看最拖后腿的——low = 这个指标最低的（ROAS），high = 最高的（单次转化成本）；label 是句子里写的短名。
 */
export type AnswerPlan = { metrics: string[]; needs?: string; worst?: { metric: string; bad: "low" | "high"; label: string } };
const ADS_ROAS: AnswerPlan = { metrics: ["spend", "platform_roas"], needs: "platform_conversion_value", worst: { metric: "platform_roas", bad: "low", label: msg("ROAS") } };
const ADS_CPA: AnswerPlan = { metrics: ["spend", "platform_cpa"], needs: "platform_conversions", worst: { metric: "platform_cpa", bad: "high", label: msg("单次转化成本") } };
const ADS_CLICKS: AnswerPlan = { metrics: ["spend", "clicks", "cpc"] };
const ANSWER_PLANS: Record<"ads" | "shopify" | "ptengine", AnswerPlan[]> = {
  ads: [ADS_ROAS, ADS_CPA, ADS_CLICKS],
  shopify: [{ metrics: ["order_total", "orders", "aov"] }],
  ptengine: [{ metrics: ["site_visits", "site_visitors", "site_pageviews"] }],
};
export function answerPlans(role: WorkRole | null): AnswerPlan[] {
  return ROLE_PLATFORM_ORDER[role ?? "none"].flatMap((g) => ANSWER_PLANS[g]);
}

/**
 * 「今天」提醒默认建哪条规则（按角色与接好的平台）：投放 → 昨天 ROAS（平台口径）低于 1.5 的活动；电商 → 有商品库存不到 7 天（低库存款数 > 0）。
 * 两类都没有（只有 Ptengine、上传的表格）时返回 null：这一步只讲清「今天」与「等你处理」，不建规则。
 */
export type TodayRulePlan = { metric: string; period: "yesterday" | "today"; op: "<" | ">"; value: number; of?: string };
export function todayRulePlan(role: WorkRole | null, metrics: ReadonlySet<string>): TodayRulePlan | null {
  const ads: TodayRulePlan | null = metrics.has("platform_roas") ? { metric: "platform_roas", period: "yesterday", op: "<", value: 1.5, of: "campaign" } : null;
  const stock: TodayRulePlan | null = metrics.has("low_stock_variants") ? { metric: "low_stock_variants", period: "today", op: ">", value: 0 } : null;
  return role === "ecommerce" ? (stock ?? ads) : (ads ?? stock);
}
