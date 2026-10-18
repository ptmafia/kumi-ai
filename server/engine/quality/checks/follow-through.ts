// 质量把关第 2 组：说了要做却没做（设计 §3.7 第 2 项「骨架不完整」的现有写法）。说要提问却没调 ask_user、说要出卡片 / 调工具却没调、
// 确认卡已经确认却说「确认后生效」、说「下面这张确认卡」却没出卡、用文字请用户确认写操作、问的是数却只讲了口径。
// 这几项现在仍是中英日的规则快路（命中即确定；没命中只是不提醒，回答照常给出）。WP14 把它们换成结构信号（骨架完整性、intent=ask_data）。
import { metricMentioned } from "../../../ontology/basis.ts";
import { claimsConfirmCard, claimsPendingConfirm } from "../../../../shared/claim-text.ts";
import { ASK_REMINDERS, TOOL_REMINDERS } from "../../../../shared/run-guard.ts";
import type { RunRecord } from "../../run-context";
import type { QualityCheck, QualityInput } from "../types.ts";
import { NOTE_LANG } from "./lang.ts";

// ---------------------------------------------------------------- 说要提问却没调 ask_user
//
// 第五轮真实模型走查（deepseek-flash）：两个刚起草的 Agent 第一条试用消息都回「我先问清几个信息 / 我用一张表单问齐」，
// 然后这一轮就结束了，没有调用 ask_user——用户什么都没拿到。这次运行有人能回答（ask_user 可用且不是评估的记录模式）、
// 文字明确说了要问 / 要填表 / 要确认几件事 → 补一轮隐藏提醒。Solo / API / 应用 / 评估运行没有能回答的人，不补。

/** 说了要问（中 / 英 / 日）。宁可漏判不要误判：要有「问 / 确认 / 表单」这类动作，且是要做而不是已经做了 */
// i18n-ignore：认「我先问清几件事」这类说法（快路：命中即确定是说了要问；没命中只是不提醒，WP14 改看骨架）
const ASK_INTENT: RegExp[] = [
  /(我|先|需要|得|要|想|来)[^。！？!?\n]{0,8}(问清|问一下|问几|问你几|问齐|问您几|确认几|确认一下几|了解几|收集几|请教几)/,
  /(一张|一份|这张|下面的|以下的?)表单[^。！？!?\n]{0,10}(问|填|确认|收集|了解)/,
  /(用|发|通过)[^。！？!?\n]{0,6}表单[^。！？!?\n]{0,10}(问|填|确认|收集|了解)/,
  /(请你?|麻烦你?|请您)[^。！？!?\n]{0,4}填(写|一下)?[^。！？!?\n]{0,6}表单/,
  /\b(let me|i'll|i will|i need to|i'd like to|i want to|i'm going to|i am going to)\s+(first\s+)?(quickly\s+)?(ask|confirm|clarify|collect|gather|check)\b[^.!?\n]{0,40}\b(details?|questions?|information|info|things|points|form)\b/i,
  /\b(then|and then|first)\s+(ask|collect|gather|confirm)\b[^.!?\n]{0,30}\b(details?|questions?|information|info|form)\b/i,
  /\b(a|one|this|the following|a quick|a short)\s+(quick\s+|short\s+)?form\b[^.!?\n]{0,40}\b(ask|fill|collect|confirm|gather)/i,
  /\b(ask|fill|collect|gather|confirm)\b[^.!?\n]{0,30}\b(with|in|using|via)\s+(a|one|this|the)\s+(quick\s+|short\s+)?form\b/i,
  /(いくつか|何点か|幾つか|いくつかの点)[^。！？!?\n]{0,10}(確認|質問|お伺い|伺い|お聞き|聞かせ|教えて)/,
  /フォーム[^。！？!?\n]{0,12}(確認|質問|聞|入力|伺)/,
  /(確認|質問)させて(ください|いただきます|もらいます)/,
];
/** 说的是不需要问（「不用再确认了」「no need to ask」） */
// i18n-ignore：认「不用再确认」（快路：命中只是少提醒一次；没命中按上面的规则判）
const NO_ASK = /(不(用|需要|必)|无需|没有必要|没必要)[^。！？!?\n]{0,6}(问|确认|填)|\b(no need to|won't|will not|don't need to|do not need to)\s+(ask|confirm)|(確認|質問)(は|する必要は)?(不要|ありません|しません)/i;

/** 这段文字是不是在说「我要问你」却没有真的问：说了要问，且正文里没有直接列出问题（问号 ≥ 2 个就算已经在文字里问了） */
export function saysWillAsk(text: string): boolean {
  const t = text.trim();
  if (!t || NO_ASK.test(t)) return false;
  if ((t.match(/[?？]/g) ?? []).length >= 2) return false;
  return ASK_INTENT.some((r) => r.test(t));
}

export const askCheck: QualityCheck = {
  id: "ask",
  severity: "nudge",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (x.rec.tc.askUser === "on" && !x.rec.tc.noOneToAnswer && saysWillAsk(x.text) ? { kind: "ask", content: ASK_REMINDERS[NOTE_LANG] } : null),
};

// ---------------------------------------------------------------- 说要出卡片 / 调工具却没调

/** 句子里是提议 / 条件 / 反问（「如果需要我可以…」「要不要…」），不是要做 */
// i18n-ignore：认提议、条件句（快路：命中只是不提醒；没命中按下面的规则判）
const OFFER = /(如果|若是|假如|需要的话|要不要|是否|我可以|也可以|可以再|吗|呢)|\b(if|could|can also|would you|want me to|shall i|should i|do you want)\b|(必要なら|もし|でしょうか|ますか|ましょうか)/i;
/** 说的是已经做完了（「卡片已经生成」「I've shown…」「表示しました」） */
// i18n-ignore：认「已经做完了」（快路：命中只是不提醒；没命中按下面的规则判）
const DONE = /(已经|已)(生成|展示|出|做|画|调用|发出|列出)|(生成|展示|画|做)(好)?了|如上|\b(i've|i have|already|above)\b|ました/i;
const ZH_SOON = "(下面|下边|现在|接下来|这就|马上|我来|我先|我会|我将|让我|然后|再|好的)";
// i18n-ignore：认「下面用一张卡片」（快路：命中即确定是说了要出卡片；没命中只是不提醒，WP14 改看骨架）
const CARD_INTENT: RegExp[] = [
  new RegExp(ZH_SOON + "[^。！？!?\\n]{0,20}(用|出|做|生成|画|展示|输出|汇总成?)[^。！？!?\\n]{0,16}卡片"),
  /\b(let me|i'll|i will|i'm going to|i am going to|going to)\b[^.!?\n]{0,50}\bcards?\b/i,
  /カード[^。！？!?\n]{0,12}(まとめ|表示し|示し|作成し|出し|作り)ます(?!か)/,
];
/** 说要调用某个工具（写出了工具名）：名字在第一个捕获组之后 */
// i18n-ignore：认「我来调用 xxx」（快路：命中且写出的是可用工具名才算；没命中只是不提醒，WP14 改看骨架）
const TOOL_INTENT: RegExp[] = [
  new RegExp(ZH_SOON + "[^。！？!?\\n]{0,12}(调用|使用|用|执行)\\s*`?([A-Za-z_][A-Za-z0-9_]*)`?"),
  /\b(let me|i'll|i will|i'm going to|i am going to)\s+(now\s+)?(call|use|run|invoke)\s+`?([a-z_][a-z0-9_]*)`?/i,
  /`?([A-Za-z_][A-Za-z0-9_]*)`?\s*を(呼び出し|呼んで|使って|実行し)(ます|て)/,
];

/** 文字是不是明确说了接下来要出卡片（show_card 可用时）或要调用某个可用的工具。宁可漏判：提议、条件、已经做完的都不算 */
export function saysWillUseTool(text: string, available: ReadonlySet<string>): boolean {
  for (const sentence of text.split(/[。！？!?\n]|\.(\s|$)/)) {
    const t = sentence?.trim();
    if (!t || OFFER.test(t) || DONE.test(t)) continue;
    if (available.has("show_card") && CARD_INTENT.some((r) => r.test(t))) return true;
    for (const r of TOOL_INTENT) {
      const m = t.match(r);
      const name = m?.slice(1).reverse().find((g) => g && /^[A-Za-z_][A-Za-z0-9_]*$/.test(g) && /_/.test(g));
      if (name && available.has(name)) return true;
    }
  }
  return false;
}

export const intentCheck: QualityCheck = {
  id: "intent",
  severity: "nudge",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (saysWillUseTool(x.text, x.tools) ? { kind: "intent", content: TOOL_REMINDERS.intent[NOTE_LANG] } : null),
};

// ---------------------------------------------------------------- 确认卡

/** 这一轮的确认卡已经确认过，回答却说「确认后生效 / 核对一下就能生效」：请它改写成已经生效 */
export const confirmedCardCheck: QualityCheck = {
  id: "confirmed_card",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (x.st.approved.size && claimsPendingConfirm(x.text) ? { kind: "confirmedCard", content: TOOL_REMINDERS.confirmedCard[NOTE_LANG] } : null),
};

/** 说「下面这张确认卡」却没有出卡：请它现在调用要确认的工具，或者删掉这个说法重写 */
export const phantomCardCheck: QualityCheck = {
  id: "phantom_card",
  severity: "rewrite",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (claimsConfirmCard(x.text) ? { kind: "phantomCard", content: TOOL_REMINDERS.phantomCard[NOTE_LANG] } : null),
};

/** 用文字请用户确认一个写操作（「请确认是否暂停」「确认后我就去执行」「Shall I go ahead?」）：门槛 E01 */
// i18n-ignore：认用文字请用户确认（快路：命中即确定是该出确认卡；没命中只是不提醒，写操作照样要过确认卡）
const CONFIRM_ASK: RegExp[] = [
  /(请|麻烦)?你?(确认|确定)(一下)?[^。？?\n]{0,16}(是否|要不要)[^。？?\n]{0,10}(执行|暂停|停掉|启用|恢复|修改|调整|删除|发布|发送|上线)|(确认|同意)(后|的话|之后)[^。？?\n]{0,6}(我|就)[^。？?\n]{0,6}(执行|暂停|停掉|操作|去改|修改)|选「?确认(暂停|执行|修改)/,
  /\b(shall i|should i|do you want me to|want me to)\b[^.?!\n]{0,30}\b(pause|proceed|go ahead|apply|change|update|enable|resume|publish|send)\b|\bplease confirm\b|\bconfirm (whether|if|that)\b/i,
  /(一時停止|停止|実行|変更|公開|送信)(して|しても)(よろしい|いい)(です)?か|確認(して|を)ください/,
];

/** 这次运行里有没有可调的写工具（本体动作 onto_…；集成的写动作按确认登记） */
function hasWriteTool(rec: RunRecord, tools: Set<string>): boolean {
  return [...tools].some((n) => n.startsWith("onto_") && n !== "onto_" && rec.tc.approvalPolicy?.has(n));
}

export const confirmCheck: QualityCheck = {
  id: "confirm",
  severity: "nudge",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (hasWriteTool(x.rec, x.tools) && CONFIRM_ASK.some((r) => r.test(x.text)) ? { kind: "confirm", content: TOOL_REMINDERS.confirm[NOTE_LANG] } : null),
};

// ---------------------------------------------------------------- 问的是数，却只说明了口径（门槛 A02-4）

/** 只是看本体说明、不取数的工具（这次运行只调过这些 = 没有取数） */
const LOOK_ONLY = new Set(["describe_ontology", "resolve_entity", "report_ontology_gap"]);
/** 问的是口径、定义、算法本身，或要建议、原因（不是要数） */
// i18n-ignore：按用户的话认「是什么 / 怎么算」（快路：命中只是不提醒；没命中按下面两条判，WP14 改看 intent=ask_data）
const ASKS_DEFINITION = /(怎么|如何)(算|计算|定义|统计|提升|提高|优化|改进)|是什么|什么意思|含义|定义|区别|差别|公式|算法|口径是|是指|为什么|为何|建议|\b(what does|what is the definition|how is .{0,30} (calculated|defined)|difference between|why|how (do|can|should) (i|we) (improve|increase|raise))\b|(とは|意味|定義|違い|計算方法|なぜ|改善)/i;
/** 回答以「需要的话我现在就算」这类提议收尾 */
// i18n-ignore：认「需要的话我现在就算」（快路：命中即确定是提议去算；没命中只是不提醒，WP14 改看结构）
const OFFER_TO_FETCH = /(需要的话|如果需要|要不要|要我|我可以|可以帮你|我现在就|现在就|我这就|这就)[^。！？!?\n]{0,30}(算|取数|取一下|查一下|拉一下|拆一下|拆开|跑一下|列出|列一下|统计|调出)|\b(want me to|shall i|should i|i can|i could|let me know if)\b[^.?!\n]{0,50}\b(calculate|compute|pull|run|fetch|get|break)\b|(計算|集計|取得|算出)(しましょうか|しますか|できます)/i;
/** 回答说了没有这部分数据（没接入、缺数据）：不是没取数的问题 */
// i18n-ignore：认「没有这部分数据」（快路：命中只是不提醒；没命中按上面的规则判）
const NO_DATA = /没有(这部分|相关|对应|这个|该)?[^。！？!?\n]{0,6}数据|还没(有)?接入|没(有)?接入|未接入|缺(少)?[^。！？!?\n]{0,6}数据|\bno data\b|not (yet )?connected|データ(が|は)(ありません|ない)|未接続/i;

/** 问某个指标的数，这次运行只看了本体说明（至少一次 describe_ontology）、没取数也没问，回答以提议去算收尾 */
function offeredInsteadOfFetching(x: QualityInput): boolean {
  const user = x.rec.tc.userText ?? "";
  if (!x.rec.tc.ontology || !user || ASKS_DEFINITION.test(user) || !metricMentioned(x.rec.tc.ontology, user)) return false;
  const called = [...x.st.keyOf.values()].map((k) => k.split("\0")[0]);
  if (!called.includes("describe_ontology") || called.some((n) => !LOOK_ONLY.has(n))) return false;
  return OFFER_TO_FETCH.test(x.text) && !NO_DATA.test(x.text);
}

export const fetchCheck: QualityCheck = {
  id: "fetch",
  severity: "nudge",
  via: "rule",
  needsWrapUp: true,
  run: (x) => (x.tools.has("compute_metric") && offeredInsteadOfFetching(x) ? { kind: "fetch", content: TOOL_REMINDERS.fetch[NOTE_LANG] } : null),
};
