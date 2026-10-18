/**
 * 自动化的意图（设计 docs/superpowers/specs/2026-10-15-automations-design.md §对话里新建）：按用户的话认出两种（三语，快路：没命中只是少一句提示；
 * 别的语言由意图判断的 automation:schedule / condition 认，server/engine/intent-hints.ts intentKindsOf，WP13），
 * 服务端据此在这条消息前加一句提示（server/engine/intent-hints.ts），让 Kumi 起草并出确认卡，不只回答。
 *   - schedule：「每天 / 每周一 / 每月 1 号…帮我做 X」「每周一 10 点把上周复盘发给我」→ create_automation；
 *   - condition：「…低于 1 就提醒我」「预算花到 90% 时告诉我」→ 本体的 create_rule（「每天 9 点盯…」只是检查时间）；
 *   - 问「自动化是什么 / 怎么用」这类问题：不进（null）。
 * 只认「时间词 + 要做的事」或「条件 + 提醒」，单独出现「每天」「提醒」不算。
 */
import { checkQuote } from "./declared/quote.ts";
import { declaredRefusalText } from "./declared/validate.ts";
import type { DeclaredErrorCode } from "./declared/types.ts";

export type AutomationIntent = "schedule" | "condition";

// i18n-ignore：按用户的话认意图（三语）
const QUESTION = /(是什么|是啥|什么是|怎么用|怎么设置|如何设置|如何使用|有什么用|能做什么|在哪里?看|在哪儿)|\b(what is|what are|what's|how do(es)? (i|you|it)|how to|where (do|can) i|can you explain|tell me about)\b|(とは|って何|とは何|どうやって|どこで|使い方|何ができ)/i;
// 时间：每天 / 每周一 / 每月 1 号 / 工作日 / 每天早上 9 点…
// 「每天的花费」「每周的复盘」是定语（问数），不算时间
const WHEN_ZH = /(每天|每日|每晚|每早|每周[一二三四五六日天]?|每星期[一二三四五六日天]?|每个?月(\s*\d{1,2}\s*[号日])?|每逢|每个?工作日|每两周)(?!的)/;
const WHEN_EN = /\b(every\s+(day|morning|evening|night|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|month|other week)|each\s+(day|morning|week|month|monday|friday)|on\s+(mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|weekdays)|(daily|weekly|monthly)\s+(at|on|by)\b)/i;
const WHEN_JA = /(毎日|毎朝|毎晩|毎週[月火水木金土日]?曜?日?|毎月|平日の?毎?朝?|隔週)/;
// 要做的事（发、整理、复盘、报告、提醒…）
const DO_ZH = /(帮我|给我|替我|发我|发给|发到|把|整理|汇总|出一?份|做一?份|生成|写一?份|拉一?下|拉数|复盘|报告|日报|周报|月报|简报|盯|看一?下|检查|提醒|通知|告诉)/;
const DO_EN = /\b(send|email|mail|give|prepare|pull|compile|summari[sz]e|summary|recap|review|report|digest|brief|check|watch|monitor|remind|notify|alert|tell)\b/i;
const DO_JA = /(送って|送る|まとめ|レポート|報告|教えて|知らせ|通知|作って|出して|チェック|確認して|見張|振り返り|日報|週報|月報)/;
// 条件 + 提醒：「低于 1 就提醒我」「ROAS 连续 2 天低于 1 时通知我」「预算花到 90% 告诉我」
const COND_ZH = /((低于|高于|超过|跌破|少于|多于|大于|小于|不到|达到|花到|到了|突破|掉到|涨到|降到|变成|出现|有新的?)[^。？?！!]{0,24}?(就|则|时|的时候|的话|了)?\s*(提醒|通知|告诉|叫|喊)(我|一下|大家|负责人|团队)?)|((时|的时候|的话|就)\s*(提醒|通知|告诉)(我|一下|大家|负责人|团队))/;
const COND_EN = /\b(alerts?|notif(?:y|ies)|reminds?|tells?|pings?|let)\s+(me|us|the team|the owner)\b[^.?!]{0,12}\b(when|if|whenever|once|know (when|if))\b|\b(when|if|whenever|once)\b[^.?!]{0,60}\b(drops?|falls?|goes|exceeds?|is (below|above|under|over)|gets?|hits?|reaches?|below|above|under|over)\b[^.?!]{0,40}\b(alert|notify|remind|tell|ping|let me know)\b/i;
const COND_JA = /(下回ったら|上回ったら|超えたら|切ったら|になったら|達したら|を下回る|を超える)[^。？]{0,20}(知らせ|通知|教え|連絡)/;

const ZH_SCHEDULE = new RegExp(`${WHEN_ZH.source}[^。？?！!]{0,40}?${DO_ZH.source}`);
const JA_SCHEDULE = new RegExp(`${WHEN_JA.source}[^。？?！!]{0,40}?${DO_JA.source}`);

/** 这句话是不是要建自动化、哪一种（问问题、只说了时间或只说了提醒都返回 null） */
export function automationIntent(text: string): AutomationIntent | null {
  const t = String(text ?? "").slice(0, 800);
  if (!t.trim() || QUESTION.test(t)) return null;
  if (COND_ZH.test(t) || COND_EN.test(t) || COND_JA.test(t)) return "condition";
  // 时间在前、要做的事在后（「看一下每天的花费」不是）；英文的时间可以在句尾（「send me a recap every Monday」）
  if (ZH_SCHEDULE.test(t) || JA_SCHEDULE.test(t) || (WHEN_EN.test(t) && DO_EN.test(t))) return "schedule";
  return null;
}

/** 给模型的一句提示（服务端加在这条消息前；hasRuleTools = 这次运行有 create_rule） */
export function automationIntentHint(kind: AutomationIntent, o: { hasRuleTools: boolean }): string {
  // i18n-ignore：给模型看的提示
  if (kind === "schedule")
    return "这一条是要按时间反复做一件事（每天 / 每周 / 每月）：第一步就调用 create_automation 起草——时间（工作空间时区，没说具体时刻用 09:00）、每次做什么（写成到点能直接执行的完整要求）、结果发给谁（不说 = 只发给用户自己）、会不会改投放；确认卡出来后让用户确认。不要只回答、不要只给步骤、不要让用户自己去设置；条件满足才提醒的才用 create_rule。";
  // i18n-ignore：同上
  return o.hasRuleTools
    ? "这一条是「条件满足就提醒」：第一步就调用 create_rule 建自动规则（用户说的检查时间写进 check，例如每天 9 点 = daily@09:00），确认卡出来后让用户确认；不要用 create_automation，也不要只回答。"
    : "这一条是「条件满足就提醒」，但工作空间还没有能用的本体（自动规则挂在本体下）：直说要先搭本体或接入数据（start_build），不要用 create_automation 代替。";
}

/**
 * 搭建时话里又像自动化：用户是不是明确要定时发 / 条件提醒，交给模型按用户的原话判断（不再按「发给 / 提醒 / send」这类词认，WP12 #17）；
 * 要了就搭完再建，建时 userQuote 照抄用户的原话，服务端核对（automationRefusedInBuild）。
 */
function buildThenAutomation(kind: AutomationIntent): string {
  const tool = kind === "condition" ? "create_rule" : "create_automation";
  // i18n-ignore：给模型看的提示
  return `用户明确要把结果定时发给谁、或条件满足时提醒时，搭完再按用户说的用 ${tool} 建${kind === "condition" ? "一条自动规则" : "一个自动化"}（出确认卡，userQuote 照抄用户提这个要求的原话），不要用它代替搭建；没明确要的，「每天 / 每周…」说的是搭出来的东西要看什么，不是要你现在定时做：不要调用 create_automation，也不要建规则（create_rule），搭完在回答结尾提一句「需要的话可以让它每天自动检查」就够。`;
}

/**
 * 这条消息给哪一句提示（自动化 vs 搭建）。明确说了「创建 / 新建 / 做一个 Agent / 智能体 / 助手」（explicitBuild = "agent"）时以新建 Agent 为准：
 * 搭建的强提示照常给，自动化只补一句「Agent 建好后要定时运行再建自动化」（按时间时）或不给（按条件时）；没提 Agent 时照旧走自动化。
 * 返回 automation = 要给的自动化提示（null = 不给），build = 要不要再给搭建的提示。
 */
export function automationHintPlan(text: string, o: { kind?: AutomationIntent | null; explicitBuild: string | null; activeBuild?: string | null; hasRuleTools: boolean }): { automation: string | null; build: boolean } {
  // kind：调用方按快路（automationIntent，中英日）或意图判断（automation:schedule / condition，WP13 审计 #44）算好的；不给时按快路
  const kind = o.kind === undefined ? automationIntent(text) : o.kind;
  // 用户已经用「+」选了搭建（会话 build 激活，演示主线缺陷 1）：以它为准——话里没有「新建 / 搭」也是在描述要搭的东西，
  // 「每天盯…」说的是它要看什么；用户明确要定时发 / 提醒时搭完再建，否则只在结尾建议
  if (o.activeBuild) {
    if (!kind) return { automation: null, build: true };
    // i18n-ignore：给模型看的提示
    return { automation: `（补充）用户已经在搭建里（用「+」选的），这句话是在描述要搭的东西：按搭建流程接着做。${buildThenAutomation(kind)}`, build: true };
  }
  if (o.explicitBuild === "agent")
    // i18n-ignore：给模型看的提示
    return { automation: kind === "schedule" ? "（补充）用户要的是新建 Agent，先按上面进入新建 Agent 的搭建；这个 Agent 建好后，如果要它每天 / 每周按时运行，再用 create_automation 建一个自动化，不要用自动化代替新建 Agent。" : null, build: true };
  // 搭本体 / 场景、做应用这类搭建：「每天盯…」「每周复盘…」说的是搭出来的东西要看什么，不是要现在建自动化（stab-a 复测：模型顺手起草了每天 9:00 的自动化）。
  // 用户明确要定时发给谁 / 条件提醒时先搭、搭完按用户说的建（由模型按原话判断）；没明确要时不建，结尾提一句就够
  if (o.explicitBuild && kind) {
    // i18n-ignore：给模型看的提示
    return { automation: `（补充）用户要的是搭建，先按上面进入搭建。${buildThenAutomation(kind)}`, build: true };
  }
  if (!kind) return { automation: null, build: true };
  return { automation: automationIntentHint(kind, { hasRuleTools: o.hasRuleTools }), build: false };
}

/**
 * 搭建里（会话 build 激活）调 create_automation / create_rule 的服务端闸（演示主线缺陷 1：「+ → 新建本体」后说「我要每天盯 Meta 投放…」，
 * 模型起草了自动化而不进搭建）。不按关键词认用户有没有要（WP12 #17：「Envíame cada lunes el informe」曾被拒）：
 * 模型在 userQuote 里照抄用户要求建它的原话，服务端确定性核对片段确实出现在这个对话的用户消息里（shared/declared/quote.ts，与语言无关）；
 * 翻错 / 理解错时确认卡上看得到，用户不确认就不建。不在搭建里、或原话核对通过时返回 null。
 */
export function automationRefusedInBuild(userQuote: unknown, userTexts: string[], activeBuild: string | null | undefined): { code: DeclaredErrorCode; message: string } | null {
  if (!activeBuild) return null;
  const err = checkQuote("userQuote", userQuote, userTexts);
  if (!err) return null;
  // i18n-ignore：给模型看的拒绝原因
  const why = "用户正在搭建里（用「+」选的），只有用户明确要求定时发送 / 条件提醒时才在搭建里建自动化或规则。";
  // i18n-ignore：同上
  const fix = "用户确实要了：把用户提这个要求的原话照抄进 userQuote（用户的语言，不翻译、不改写）再调；用户没要：先按搭建流程接着做（问清要回答的问题、搭骨架、接数据、发布），搭完在回答结尾提一句「需要的话可以让它每天自动检查」，用户说要了再建。";
  return { code: err.code, message: `${why}${fix}\n${declaredRefusalText([err])}` };
}
