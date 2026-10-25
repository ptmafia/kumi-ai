/**
 * 对话式上手里 Kumi 说的话（固定模板，服务端按用户的界面语言写好，不经模型）。中文源文案走 msg()，英文、日文在
 * shared/i18n/locales/{en,ja}/onboarding.ts。界面上按钮的叫法在 src/features/onboarding（t()）。
 */
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { roleQuestions, WORK_ROLE_LABEL, type TodayRulePlan, type WorkRole } from "../../shared/onboarding.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";

export type Tr = (s: string, p?: Record<string, string | number>) => string;
export const trOf = (locale: Locale): Tr => (s, p) => translate(locale, s, p);

export const roleQuestionsText = (role: WorkRole | null, platforms: readonly StandardPlatform[], locale: Locale): string[] => roleQuestions(role, platforms).map((q) => translate(locale, q));

/** 平台名并列：「Meta 广告和 Shopify」 */
export function platformList(labels: string[], tr: Tr): string {
  if (labels.length <= 1) return labels[0] ?? "";
  const head = labels.slice(0, -1).reduce((a, b) => tr(msg("list::{a}、{b}"), { a, b }));
  return tr(msg("{list}和{last}"), { list: head, last: labels.at(-1)! });
}

export const COPY = {
  /** {narrative}：shared/narrative.ts 的同一句话（按界面语言） */
  ownerHello: msg("你好 {name}，我是 Kumi。{narrative}"),
  ownerAsk: msg("先问一句：你平时主要负责什么？"),
  ownerHatchHint: msg("选好后，我按你的工作长出一个你自己的 Kumi——侧栏放什么、每天早上先看什么，都替你排好。"),
  roleDescribeHint: msg("都不像？在下面输入框用一句话说你做什么，比如「我负责一家护肤品牌的小红书和抖音投放」。"),
  hatchDescribed: msg("好，按你说的（{summary}），你的 Kumi 长出来了：常用的入口提到侧栏，每天早上先看等你拍板的事，再看指标、规则提醒和授权。确认之后它就是你的，{next}就开始一格一格亮起来。"),
  hatchGeneric: msg("好，先按通用的样子长出来：自动化和连接提到侧栏，每天早上先看等你拍板的事，再看指标、规则提醒和授权。确认之后它就是你的，选一个数据来源就开始一格一格亮起来。"),
  hatchMisread: msg("这句我这次没读准，先按通用的样子长出来，确认后随时说一句就能改：自动化和连接提到侧栏，每天早上先看等你拍板的事，再看指标、规则提醒和授权。选一个数据来源就开始一格一格亮起来。"),
  hatchNextConnect: msg("接上 {platform}"),
  hatchNextChoose: msg("选一个数据来源"),
  hatchGrown: msg("好，按{role}的节奏，你的 Kumi 长出来了：常用的入口提到侧栏，每天早上先看等你拍板的事，再看指标、规则提醒和授权。确认之后它就是你的，接上 {platform} 就开始一格一格亮起来。"),
  memberHello: msg("欢迎来到 {workspace}，{name}。{owner} 已经接好了 {platforms}，你直接问就行。"),
  memberHelloTeam: msg("欢迎来到 {workspace}，{name}。团队已经接好了 {platforms}，你直接问就行。"),
  memberHelloNoData: msg("欢迎来到 {workspace}，{name}。团队还没接入数据，你可以先上传一份表格问我。"),
  viewerHello: msg("欢迎来到 {workspace}，{name}。你是查看者：团队分享给你的会话、应用和本体都能看，不能发起提问。"),
  memberHatched: msg("{workspace} 是 {owner} 孵化的，这是团队的界面。"),
  memberHatchedTeam: msg("{workspace} 是团队孵化的，这是团队的界面。"),
  tune: msg("{role}的话，我建议把下面这几个入口也放进你的侧栏。团队的界面不动，只改你自己的："),
  birthClosing: msg("这些都在资产库里，随时能看、能改、能撤回。以后你问的每一句，我都会先看它们：你关心什么、按什么口径算、什么时候该提醒你。"),
  memberAsk: msg("你在团队里主要负责什么？我按这个给你推荐常问的。"),
  viewerAsk: msg("你在团队里主要负责什么？我记下来，之后按这个给你推荐。"),
  connectLead: {
    ads: msg("好，投放的话我最常帮你看花费、ROAS、哪些活动该停。"),
    ecommerce: msg("好，电商运营的话我最常帮你看销售额、客单价、哪些商品快缺货。"),
    content: msg("好，内容和社媒的话我最常帮你看访问从哪来、哪些页面留不住人。"),
    lead: msg("好，看全局的话我把花费、销售和访问放在一起给你看。"),
  } satisfies Record<WorkRole, string>,
  connectLeadNone: msg("好。"),
  connectAsk: msg("你的广告和店铺在哪里？点一下开始接，我只读，不会改你的任何设置。"),
  connectAlready: msg("你已经接好了 {platforms}，我直接用它们。"),
  connectAgain: msg("接着接入数据：你的广告和店铺在哪里？点一下开始接入，我只读，不会改你的任何设置。"),
  answerChoose: msg("接好了。你的账号能看到几个{title}，先选一个，我按它算："),
  answerBlocked: msg("平台接上了，但还算不了：{message}"),
  answerError: msg("{message}"),
  todayRule: msg("要不要我每天早上把要注意的事放在首页「今天」？比如{condition}。需要你拍板的事（暂停、改预算）我会放进「等你处理」，你点一下就行，我不会自己动手。"),
  todayExplain: msg("以后每天早上，首页「今天」会放值得你看的变化；需要你拍板的事会出现在侧栏的「等你处理」，点一下就行。要我盯什么，直接说「……时提醒我」。"),
  todayAsk: msg("每天 {time} 检查一次：{condition}，就提醒我、放进首页「今天」。"),
  todayDone: msg("建好了：每天 {time} 检查，符合的会出现在首页「今天」，也会通知你。规则在「自动化」里，随时能停、能改。"),
  todayDeclined: msg("好，先不设。以后想让我盯什么，直接说「……时提醒我」。"),
  invite: msg("都设好了。要拉同事一起用吗？同事进来就能直接问，不用再接一遍数据。"),
  closingInvited: msg("邀请链接生成好了，发给同事就行。之后有事随时问我。"),
  closing: msg("好，之后有事随时问我。"),
  rules: msg("先说几件团队定好的事，问数时我都按这个来："),
  rulesNone: msg("团队还没写下自己的口径，问数时我先按各平台的默认口径算，回答里会写明。"),
  tryAsk: msg("{role}的同事最常问这几个，点一个试试："),
  tryAskNoRole: msg("大家最常问这几个，点一个试试："),
  needsMember: msg("以后有要你拍板的事（比如改价、暂停广告），会出现在侧栏的「等你处理」，点一下就行。每天早上首页「今天」会放团队关心的变化。就这些，有问题随时问我。"),
  needsViewer: msg("团队分享给你的会话和应用都在首页。有人请你评审时，侧栏顶部的铃铛会通知你。就这些。"),
  /** 模型看到的那一行（kumi.note 的正文按 user 消息进上下文）：说明这是上手引导，不是用户的提问 */
  modelPrefix: msg("（上手引导，系统按步骤写的，不是用户的提问）"),
  modelReply: msg("用户点了「{reply}」。"),
  modelSaid: msg("Kumi 说：{text}"),
} as const;

/** 「今天」规则的条件怎么说（固定句子，按计划选） */
export function ruleCondition(p: TodayRulePlan, tr: Tr): string {
  return p.metric === "platform_roas" ? tr(msg("广告活动的 ROAS（平台口径）跌破 {value}"), { value: p.value }) : tr(msg("有商品库存偏低"));
}

export const roleLabel = (role: WorkRole, tr: Tr) => tr(WORK_ROLE_LABEL[role]);
