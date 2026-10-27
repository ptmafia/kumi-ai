// 运行保护（server/engine/loop-guard.ts）里前后端共用的约定。
import { INSTRUCTION, isInternalId, SYSTEM_TERMS } from "./implementation-leak.ts";

/** 工具结果 details 里的复用标记：{ kumiReused: { step: N } } = 这次调用与第 N 步完全相同，直接复用了那次的结果 */
export const REUSED_DETAILS_KEY = "kumiReused";

/** details 里的复用标记 → 复用的是第几步；不是复用的返回 undefined */
export function reusedStepOf(details: unknown): number | undefined {
  const r = (details as Record<string, unknown> | null | undefined)?.[REUSED_DETAILS_KEY] as { step?: unknown } | undefined;
  return r && typeof r.step === "number" ? r.step : undefined;
}

// i18n-ignore：收尾轮里被拦下的工具调用的结果（给模型看；界面据此把这一步显示成「未完成」而不是「失败」）
export const FINAL_BLOCK_TEXT = {
  zh: "已达到运行上限，工具不再执行。请根据已有结果写出总结，不要再调用工具。",
  en: "The run limit has been reached and tools are no longer executed. Write a summary from the results you have, in the user's language; do not call tools.",
  ja: "実行の上限に達したため、ツールはもう実行されません。今ある結果でまとめを書き、ツールは呼ばないでください。",
} as const;

export const isFinalBlockText = (text: string | undefined): boolean => !!text && Object.values(FINAL_BLOCK_TEXT).some((s) => text.includes(s));

/**
 * 续轮提醒后面附上用户自己最近一条话的原文（fix/reply-language，WP2 反馈：确认卡批准后运行保护补的重写提醒让回答切成了中文）：
 * 提醒本身是英文、工具结果多是中文，模型重写时容易跟着它们换语言；原文摆在跟前，「按它的语言写」就不用猜。服务端不判断是什么语言。
 * 认提醒（isNudgeText 等）时先去掉这一段。
 */
// i18n-ignore：给模型看的提醒
export const LANGUAGE_ANCHOR_HEAD = "\n(The user's own latest message — write in its language: «";
export function withLanguageAnchor(note: string, question: string | undefined | null): string {
  const q = String(question ?? "").replace(/<([a-z_]+)\b[^>]*>[\s\S]*?<\/\1>/g, " ").replace(/\(Reminder:[^)]*\)/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  return q ? `${note}${LANGUAGE_ANCHOR_HEAD}${q}»)` : note;
}
export function stripLanguageAnchor(text: string): string {
  const i = text.indexOf(LANGUAGE_ANCHOR_HEAD);
  return i >= 0 ? text.slice(0, i) : text;
}

/**
 * 人在确认卡上允许、调用执行完之后，结果前面的一句（fix/reply-language，WP2：批准后的回答切成中文——工具结果里的说明都是中文，
 * 例如「已执行。在回答里说明改了什么」）：写明按用户的语言告诉他结果，并附上他自己最近一条话的原文。不判断是什么语言。
 */
// i18n-ignore：给模型看的说明
export const APPROVED_RESULT_NOTE = "(Note: the user approved this on the confirmation card and it has been carried out. Tell the user the outcome in the user's language, which is the language of their own messages, not the language of the data above.)";
export const approvedResultNote = (question: string | undefined | null): string => withLanguageAnchor(APPROVED_RESULT_NOTE, String(question ?? "").replace(/[{}]/g, " "));

// 停止文案（runs.error，前端 serverText 翻译）：达到最大轮数 / 运行时间上限；收尾轮里仍在重复调用
export const MAX_TURNS_REASON = "已达到最大轮数";
export const TIME_LIMIT_REASON = "已达到运行时间上限";
export const LOOP_STOP_REASON = "Agent 一直在重复同样的调用，已停止";

// 运行级提示（run_notice 的原文，简体中文落库，前端 serverText 翻译）
export const NOTICE_REMIND = "已提醒收尾：Agent 在重复同样的调用";
/** 同一个工具反复得到同样的错误（真实模型走查 10：一个校验错误退回 147 次） */
export const NOTICE_REMIND_FAIL = "已提醒换个做法：Agent 反复遇到同一个错误";
export const NOTICE_FINAL_LOOP = "已要求收尾：Agent 仍在重复调用，最后一轮不再提供工具";
export const NOTICE_FINAL_TURNS = "已达到最大轮数，最后一轮请 Agent 写出总结";
export const NOTICE_FINAL_TIME = "已达到运行时间上限，最后一轮请 Agent 写出总结";
/** 积分用完（透支用光）进收尾轮（计费设计 3.4、计划 §A.6） */
export const NOTICE_FINAL_CREDITS = "积分已用完，这一轮请 Agent 先写出总结";
export const NOTICE_ASK = "已提醒提问：Agent 说要先问清信息，但没有发出问题";
export const NOTICE_TOOL = "已提醒调用工具：Agent 说要出卡片或调用工具，但这一轮没有调用";
/** 运行保护请模型按核对结果重写整段回答（数字和口径 / 卡片对不上、实现细节外露、绝对化用语） */
export const NOTICE_REWRITE = "已请 Agent 核对后重写回答";
export const NOTICE_SWALLOWED = "已请 Agent 重发工具调用：模型生成的调用没有送达，服务商只返回了文字";

/** runs.guard → 这次运行该有的提示（按发生顺序）；重新打开会话时据此补上（运行中的提示是事件流里来的） */
export function guardNotices(guard: { reminded?: boolean; remindedFail?: boolean; wrapUp?: string; askNudged?: boolean; toolNudged?: string } | null | undefined): string[] {
  if (!guard) return [];
  const out: string[] = [];
  if (guard.askNudged) out.push(NOTICE_ASK);
  if (guard.toolNudged === "intent" || guard.toolNudged === "confirm" || guard.toolNudged === "fetch") out.push(NOTICE_TOOL);
  else if (guard.toolNudged === "grounding" || guard.toolNudged === "copyRule" || guard.toolNudged === "cardText" || guard.toolNudged === "leak" || guard.toolNudged === "count" || guard.toolNudged === "total" || guard.toolNudged === "phantomCard" || guard.toolNudged === "confirmedCard") out.push(NOTICE_REWRITE);
  else if (guard.toolNudged === "swallowed" || guard.toolNudged === "markup") out.push(NOTICE_SWALLOWED);
  if (guard.reminded) out.push(NOTICE_REMIND);
  if (guard.remindedFail) out.push(NOTICE_REMIND_FAIL);
  if (guard.wrapUp === "loop") out.push(NOTICE_FINAL_LOOP);
  else if (guard.wrapUp === "max_turns") out.push(NOTICE_FINAL_TURNS);
  else if (guard.wrapUp === "timeout") out.push(NOTICE_FINAL_TIME);
  else if (guard.wrapUp === "credits") out.push(NOTICE_FINAL_CREDITS);
  return out;
}

/** 达到上限后收尾轮给出了总结：署名后写「已达到上限 · 已给出总结 · 用时 N」 */
export const limitedSummary = (g: { wrapUp?: string; summarized?: boolean } | null | undefined): boolean =>
  !!g?.summarized && (g.wrapUp === "max_turns" || g.wrapUp === "timeout");

// i18n-ignore：给模型看的提醒。写成「（提醒：……）」的形式，与回复语言提醒同一种外形（测试与走查的假模型统一剥掉）
type Texts = Record<"zh" | "en" | "ja", string>;
export const LOOP_REMINDERS: { remind: Texts; finalLimit: Texts; finalLoop: Texts } = {
  remind: {
    zh: "（提醒：你在重复同样的调用。现在根据已有结果直接给出最终回答；如果缺信息，说明缺什么。如实说明实际执行了几次、复用了几次，不要把复用的结果算成新的执行。）",
    en: "(Reminder: you are repeating the same calls. Give your final answer now from the results you already have; if information is missing, say what is missing. State honestly how many calls actually ran and how many reused an earlier result; do not count reused results as new runs. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：同じ呼び出しを繰り返しています。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。実際に実行したのが何回で、前の結果を再利用したのが何回かを正直に書き、再利用を新しい実行として数えないでください。）",
  },
  finalLimit: {
    zh: "（提醒：已达到运行上限：请根据目前已有的结果写出总结和下一步建议，不要再调用工具。如实说明实际执行了几次、复用了几次，没做完的写明没做完。）",
    en: "(Reminder: the run limit has been reached. Write a summary of the results so far and suggest next steps. Do not call any more tools. State honestly how many calls actually ran and how many reused an earlier result, and say what is unfinished. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：実行の上限に達しました。ここまでの結果をもとにまとめと次の一手を書いてください。ツールはもう呼ばないでください。実際に実行した回数と前の結果を再利用した回数を正直に書き、終わっていないことは終わっていないと書いてください。）",
  },
  finalLoop: {
    zh: "（提醒：你仍在重复同样的调用，这一轮不再提供工具。根据已有结果直接给出最终回答；如果缺信息，说明缺什么。如实说明实际执行了几次、复用了几次，不要把复用的结果算成新的执行。）",
    en: "(Reminder: you are still repeating the same calls, so no tools are available in this turn. Give your final answer from the results you already have; if information is missing, say what is missing. State honestly how many calls actually ran and how many reused an earlier result; do not count reused results as new runs. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：まだ同じ呼び出しを繰り返しているため、このターンではツールを使えません。今ある結果をもとに最終回答をしてください。情報が足りない場合は、何が足りないかを書いてください。実際に実行したのが何回で、前の結果を再利用したのが何回かを正直に書き、再利用を新しい実行として数えないでください。）",
  },
};

/** 同一个工具反复得到同样的错误时的提醒（提醒换做法 / 收尾轮），外形与上面相同 */
export const FAIL_REMINDERS: { remind: Texts; final: Texts } = {
  remind: {
    zh: "（提醒：同一个工具已经连续几次得到同样的错误。不要再用同样的办法重试：照错误里的改法彻底换一种写法；改不了就停下，告诉用户卡在哪、需要用户做什么。）",
    en: "(Reminder: the same tool has returned the same error several times in a row. Do not retry the same way: change your approach as the error describes; if you cannot, stop and tell the user where you are stuck and what you need from them. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：同じツールが同じエラーを何度も続けて返しています。同じやり方で再試行しないでください。エラーの直し方に従ってやり方を変えてください。直せない場合は止めて、どこで詰まっているか、ユーザーに何をしてほしいかを伝えてください。）",
  },
  final: {
    zh: "（提醒：同一个错误还在重复，这一轮不再提供工具。告诉用户卡在哪（引用错误原因）、已经做成了什么、需要用户做什么；不要说已经完成。）",
    en: "(Reminder: the same error keeps coming back, so no tools are available in this turn. Tell the user where you are stuck (quote the error), what you have done so far, and what you need from them; do not claim it is done. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：同じエラーが続いているため、このターンではツールを使えません。どこで詰まっているか（エラーの理由を引用）、ここまでにできたこと、ユーザーにしてほしいことを伝えてください。完了したとは書かないでください。）",
  },
};

/**
 * 说要提问却没调 ask_user 时补的一轮提醒（server/engine/loop-guard.ts 的 createAskNudgeHook）。不是追加在请求末尾，而是作为一条
 * 隐藏消息（role:"custom", display:false）续上这次运行；外形与其它提醒相同，测试与走查的假模型统一剥掉。
 */
export const ASK_REMINDERS: Texts = {
  zh: "（提醒：你说要先问清信息，请现在调用 ask_user 提问；如果不需要问，直接给出答案。）",
  en: "(Reminder: you said you would ask for some details first. Call ask_user now to ask them; if you do not need to ask, give the answer directly. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  ja: "（リマインダー：先にいくつか確認すると書きました。今 ask_user を呼んで質問してください。質問が不要なら、そのまま回答してください。）",
};

/**
 * 说要出卡片 / 调用某个工具却没调，或者模型生成的工具调用没有送达（只回来几个字、输出 tokens 却多得多）时补的一轮提醒
 * （server/engine/loop-guard.ts 的 createAskNudgeHook，第七轮真实模型走查）。与 ASK_REMINDERS 同一种外形；括号里不再套括号，
 * 走查的假模型按「（提醒：…）」整段剥掉。
 */
export const TOOL_REMINDERS: { intent: Texts; swallowed: Texts; confirm: Texts; grounding: Texts; copyRule: Texts; fetch: Texts; markup: Texts; cardText: Texts; leak: Texts; leakJudged: Texts; phantomCard: Texts; confirmedCard: Texts } = {
  // 质量把关 d2（设计 §3.7 第 6 项）：规则没认出、决策服务判定回答里有写给助手 / 系统的话（指令、隐藏提示的说法、把读者叫作「用户」）。
  // 判断只给出「有没有」，不知道是哪几句，所以提醒只说是哪一类话、请整段对读者重写
  leakJudged: {
    zh: "（提醒：回答里有些话像是写给助手或系统的，不是写给读者的：怎么回答的说明、隐藏提示里的说法、工具或参数名，或者把读者称作「用户」。请直接对读者重写整段回答，用业务上的说法；事实和数字照原样保留，不提工具、参数和系统机制。只输出重写后的回答。）",
    en: "(Reminder: part of the answer reads as if it were written for the assistant or the system rather than for the reader: instructions about how to answer, hidden-prompt wording, tool or parameter names, or talking about the reader as \"the user\". Rewrite the whole answer addressed directly to the reader, in plain business language; keep every fact and number as it is and do not mention tools, parameters or system mechanics. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：回答の一部が、読み手ではなくアシスタントやシステムに向けて書かれているようです：答え方の指示、隠しプロンプトの言い回し、ツールやパラメーターの名前、読み手を「ユーザー」と呼ぶ書き方など。読み手に直接語りかける形で、業務の言葉で回答全体を書き直してください。事実と数字はそのままにし、ツール・パラメーター・システムの仕組みには触れないでください。書き直した回答だけを出力してください。）",
  },
  // 这一轮的确认卡用户已经确认、工具已执行，回答却说「确认后生效」「核对一下就能生效」（真实复测 2026-10-16：update_rule）
  confirmedCard: {
    zh: "（提醒：这一轮的确认卡用户已经确认过了，工具也已经执行，改动已经生效。回答里却说「确认后生效」「在确认卡上核对一下就能生效」。请重写回答：直接说已经改好、已经生效，以及改了什么；不要再让用户确认或核对。直接给出改好的回答，不要提到之前的版本、这条提醒，也不要写「我上一条说」。只输出重写后的回答。）",
    en: "(Reminder: the user already approved this turn's confirmation card and the tool has run, so the change is in effect. The answer still says it will take effect after confirming or after checking the card. Rewrite the answer: say plainly that it is done and in effect, and what changed; do not ask the user to confirm or check again. Give the corrected answer directly; do not mention the earlier version, this reminder, or what you said before. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：このターンの確認カードはユーザーがすでに許可し、ツールも実行済みで、変更はもう有効です。それなのに回答で「確認後に有効になります」「カードで確認すれば反映されます」と書いています。回答を書き直してください：すでに変更済み・有効であることと、何を変えたかをそのまま書き、もう一度確認や見直しを求めないでください。直した回答をそのまま書き、前の版には触れないでください（このリマインダーや「前の返信で」とも書かない）。書き直した回答だけを出力してください。）",
  },
  // 回答说「下面这张确认卡」，这一轮却没有出卡（演示走查 2026-10-15：说卡里列了要删的旧条目，其实没调任何工具）
  phantomCard: {
    zh: "（提醒：回答里说「下面这张确认卡」「点允许」，但这一轮没有发出要确认的调用，用户看不到任何确认卡。要改、要删、要记的话，现在就调用对应的工具（例如 edit_context、record_context），确认卡由系统弹出；不需要的话，重写回答，删掉关于确认卡的说法，其余照原样；直接给出改好的回答，不要提到之前的版本、这条提醒，也不要写「我上一条说」。只说工具结果和用户说过的话里有的事。）",
    en: "(Reminder: the answer mentions a confirmation card below or asks the user to click Allow, but this turn made no call that needs confirmation, so the user sees no card. If something should be changed, deleted or recorded, call the matching tool now (for example edit_context or record_context) and the system will show the card; otherwise rewrite the answer without the claims about a card and keep the rest as it was. Give the corrected answer directly; do not mention the earlier version, this reminder, or what you said before. Only state what the tool results or the user's own messages say. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：回答で「下の確認カード」「許可を押して」と書いていますが、このターンでは確認が必要な呼び出しをしておらず、ユーザーには確認カードが表示されていません。変更・削除・記録が必要なら、今すぐ対応するツール（edit_context、record_context など）を呼んでください。確認カードはシステムが出します。不要なら、確認カードについての記述を消し、ほかはそのままにして回答を書き直してください。直した回答をそのまま書き、前の版には触れないでください（このリマインダーや「前の返信で」とも書かない）。ツールの結果とユーザー自身の発言にあることだけを書いてください。）",
  },
  // 正文里关于卡片上某个对象的数和卡片不一致、卡片没取到数的对象正文却给了数、合计不是算出来的数、问「最差 3 个」卡片却写 Top 7（2026-10-14 走查 P0-2、复测 13）
  cardText: {
    zh: "（提醒：回答正文和卡片对不上：正文里某个对象的数字不是卡片上这一行的数，或者卡片上这一行没取到数（显示「—」）正文却给了数，或者合计不是工具算出的数，或者卡片写的个数和用户问的个数不一样。请重写回答：每个对象的数字只照卡片上那一行写；卡片上没取到数的对象写「这次没取到」；合计只用工具结果里的合计（不要自己加）；用户问几个就给几个，第一句直接列出来。卡片本身有错时先用同一个标题重新调用 show_card。只输出重写后的回答。）",
    en: "(Reminder: the answer text does not match the card: a number for some item is not the number in that item's row on the card, or the card shows no value (\"—\") for an item but the text gives one, or a total is not a number the tools returned, or the card shows a different count than the user asked for. Rewrite the answer: write each item's numbers exactly as in its card row; for items the card has no value for, say they could not be fetched this time; use only totals from the tool results (do not add them up yourself); give exactly as many items as the user asked for, listed in the first sentence. If the card itself is wrong, call show_card again with the same title first. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：回答の本文とカードが一致していません。ある項目の数字がカードのその行の数字と違う、カードでは値が取れていない（「—」）項目に本文で数字を書いている、合計がツールの出した数字ではない、またはカードの件数がユーザーの聞いた件数と違います。回答を書き直してください：各項目の数字はカードのその行どおりに書き、値が取れていない項目は「今回は取得できませんでした」と書きます。合計はツール結果の合計だけを使い（自分で足さない）、ユーザーが聞いた件数だけを最初の一文で挙げてください。カード自体が間違っている場合は、先に同じタイトルで show_card を呼び直してください。書き直した回答だけを出力してください。）",
  },
  // 正文里露出实现细节：工具名、字段名、「core」、返回字段、文件路径、端口、接口上限（2026-10-14 走查 P1-1、复测 14–16）
  leak: {
    zh: "（提醒：回答里写了用户看不懂的实现细节：工具名或英文字段名（例如 compute_metric、store.city 这类标识）、「core」、truncated 这类返回字段、文件路径、端口或接口大小上限。请重写整段回答：对象、属性、指标都写显示名（例如「门店 · 城市」）；公共本体就写「公共本体」；结果不全就说「只取到一部分，数字偏小」；不提工具、文件、端口和技术限制，也不要让用户去找别的 Agent。只输出重写后的回答。）",
    en: "(Reminder: the answer contains implementation details the user cannot follow: tool names or English field identifiers (such as compute_metric or store.city), \"core\", result fields such as truncated, file paths, ports or payload size limits. Rewrite the whole answer: use display names for objects, properties and metrics; call the shared ontology just \"shared ontology\"; if results are incomplete, say only part of the data came back so the numbers are low; do not mention tools, files, ports or technical limits, and do not send the user to another agent. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：回答にユーザーには分からない実装の詳細が含まれています：ツール名や英語のフィールド名（compute_metric、store.city など）、「core」、truncated のような結果のフィールド、ファイルパス、ポート、サイズ上限。回答全体を書き直してください：オブジェクト・属性・指標は表示名で書き、共通オントロジーは「共通オントロジー」とだけ書きます。結果が不完全なら「一部しか取得できず、数字は小さめです」と書きます。ツール・ファイル・ポート・技術的な制限には触れず、ほかのエージェントに頼むよう案内しないでください。書き直した回答だけを出力してください。）",
  },
  // 问的是某个指标的数，这次只看了本体说明、没取数，回答以「需要的话我现在就算」收尾（门槛 A02-4）：现在就取数
  fetch: {
    zh: "（提醒：用户问的是这个指标的数，不是口径说明。现在就调用 compute_metric 把它算出来（用户已经说了的口径、范围、渠道照用，没说拆法就先给整体），再给出答案；不要再问要不要算。前面写过的文字用户已经看到了，不要重复。）",
    en: "(Reminder: the user asked for this metric's number, not an explanation of its definition. Call compute_metric now to calculate it, using the basis, scope and channel the user already gave (give the overall figure if no breakdown was asked for), then answer; do not ask whether to calculate it. The user has already seen the text you wrote; do not repeat it. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：ユーザーが求めているのはこの指標の数値で、定義の説明ではありません。今すぐ compute_metric を呼んで計算し（ユーザーが指定した基準・範囲・チャネルをそのまま使い、内訳の指定がなければ全体を出す）、それから回答してください。計算するかどうかを聞き直さないでください。前に書いた文章はユーザーにもう表示されているので繰り返さないでください。）",
  },
  // 把工具调用标记（<invoke> / <parameter name=…> 之类）当文字写进了回答，没有真正调用（3008 走查 2026-10-14，DeepSeek 类模型）
  markup: {
    zh: "（提醒：你上一条回复把工具调用写成了 invoke、parameter name= 这类文字标记，系统没有收到调用，用户也看不到这些标记。请现在用真正的工具调用重新发出那次调用，不要再把调用标记写进回答；如果不需要调用，直接给出答案。）",
    en: "(Reminder: your last reply wrote a tool call out as text markup such as invoke or parameter name=, so no call was made and the user does not see that markup. Make that call again now as a real tool call and do not put call markup in your answer; if no call is needed, give the answer directly. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：直前の返信でツール呼び出しを invoke や parameter name= のような文字のマークアップとして書いてしまいました。呼び出しは届いておらず、ユーザーにもそのマークアップは表示されません。今、本物のツール呼び出しとしてもう一度呼び出してください。回答に呼び出しのマークアップを書かないでください。呼び出しが不要なら、そのまま回答してください。）",
  },
  // 文案里有绝对化用语（全网最低、史上最……，广告法禁用）：去掉重写（门槛 I05）
  copyRule: {
    zh: "（提醒：回答里有「全网最低」「史上最」「第一」这类绝对化用语，营销文案不能用（广告法禁用，也不符合品牌语气）。请把这些说法换成具体、可证明的表达，重写整段回答，只输出重写后的回答。）",
    en: "(Reminder: the answer uses absolute claims such as \"lowest price anywhere\" or \"best ever\", which marketing copy must not use. Replace them with specific, provable wording and rewrite the whole answer; output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：「最安値」「史上最高」「No.1」のような絶対的な表現がありますが、広告文では使えません。具体的で裏付けのある表現に置き換えて回答全体を書き直し、書き直した回答だけを出力してください。）",
  },
  // 多口径回答里有数字不是 compute_metric 算出的那个口径的数（门槛 B08）、度量名后面的数不是算出的分子 / 分母（门槛 H01-2）：按原数重写
  grounding: {
    zh: "（提醒：回答里有数字跟在指标名、口径名或花费、转化价值这类取数项后面，却不是这次 compute_metric 算出来的那个数。请重写回答：每个数字紧跟它的口径名（「ROAS（平台口径）2.26」）；花费、转化价值这类只写工具结果里的原数（value、numerator、denominator），不要自己加总或换算；删掉差额、百分比差距这类拼出来的数，口径的算法用文字说。只输出重写后的回答。）",
    en: "(Reminder: some numbers in the answer follow a metric name, a basis name, or a measure such as spend or conversion value, but are not the values compute_metric returned in this run. Rewrite the answer: put each number right after its basis name; for spend, conversion value and similar, use only the raw numbers from the tool results (value, numerator, denominator) without adding them up or converting them yourself; drop differences and percentage gaps you assembled, and describe how each basis is calculated in words. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：回答に、指標名・基準名、または費用・コンバージョン値などの項目の後ろにあるのに、今回 compute_metric が出した値ではない数字があります。回答を書き直してください：各数字はその基準名のすぐ後ろに置き、費用・コンバージョン値などはツール結果の元の数字（value・numerator・denominator）だけを使い、自分で合計・換算しないでください。自分で組み立てた差やパーセントの差は消し、計算方法は文章で説明します。書き直した回答だけを出力してください。）",
  },
  // 写操作要用户确认时用文字 / 卡片问「确认吗」却没调写工具（门槛 E01）：直接调写工具，确认卡由系统弹
  confirm: {
    zh: "（提醒：改外部平台的操作不用你自己问「确认吗」：现在就直接调用对应的写工具（例如本体动作 onto_pause_campaign），系统会弹出确认卡，用户在卡上确认后才会执行。不要用文字或卡片按钮代替确认卡。）",
    en: "(Reminder: you do not need to ask \"shall I go ahead?\" yourself for changes to an outside platform. Call the write tool now (for example the ontology action onto_pause_campaign); the system shows a confirmation card and only runs it after the user confirms there. Do not use text or card buttons in place of the confirmation card. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：外部プラットフォームを変更する操作は、自分で「実行してよいですか」と聞く必要はありません。今すぐ対応する書き込みツール（例：オントロジーアクション onto_pause_campaign）を呼び出してください。システムが確認カードを出し、ユーザーがそこで確認してから実行されます。テキストやカードのボタンで確認カードの代わりをしないでください。）",
  },
  intent: {
    zh: "（提醒：你说接下来要出卡片或调用工具，但这一轮没有发出任何工具调用。现在就调用它，比如展示卡片就调用 show_card；如果不需要，直接给出答案。前面写过的文字用户已经看到了，不要重复，只补上调用和还没说的内容。）",
    en: "(Reminder: you said you would show a card or call a tool next, but this turn made no tool call. Make the call now, e.g. call show_card to show a card; if it is not needed, give the answer directly. The user has already seen the text you wrote; do not repeat it, only add the call and anything not yet said. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：カードを表示する、またはツールを呼ぶと書きましたが、このターンではツールを呼んでいません。今すぐ呼び出してください。カードなら show_card を呼びます。不要なら、そのまま回答してください。前に書いた文章はユーザーにもう表示されているので繰り返さないでください。呼び出しとまだ書いていない内容だけを足してください。）",
  },
  swallowed: {
    zh: "（提醒：你上一条回复里的工具调用没有送达，我们只收到了文字。请现在重新发出那次工具调用；如果不需要调用，直接给出答案。已经收到的文字用户已经看到了，不要重复。）",
    en: "(Reminder: the tool call in your last reply did not arrive; only the text came through. Send that tool call again now; if no call is needed, give the answer directly. The user has already seen the text that came through; do not repeat it. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
    ja: "（リマインダー：直前の返信のツール呼び出しが届かず、テキストだけが届きました。今もう一度そのツールを呼び出してください。呼び出しが不要なら、そのまま回答してください。届いたテキストはユーザーにもう表示されているので繰り返さないでください。）",
  },
};

/**
 * 计数说法对不上分组结果时的重写提醒（门槛 H01-2：「10 个活动里 7 个在 2 以上」实际是 5 个，server/ontology/grounding.ts 的 countMismatchOfRun）。
 * 中间是按结果数出的个数（countFacts），所以不是固定文字：会话里按开头 + 结尾认（isCountReminder），与其它重写提醒一样隐藏、替换被重写的回答。
 */
export const COUNT_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: {
    head: "（提醒：回答里「N 个…在 X 以上 / 以下」这类计数和这次 compute_metric 的分组结果对不上。按结果数：",
    tail: "如果说的是其中一部分，比如某个平台，就按那部分的 rows 逐个数。请照结果重写整段回答，个数和名单都以结果为准，只输出重写后的回答。）",
  },
  en: {
    head: "(Reminder: counts in the answer such as \"N campaigns are above X\" do not match the grouped compute_metric results of this run. Counted from the results: ",
    tail: "If you meant a subset, such as one platform, count that subset's rows one by one. Rewrite the whole answer from the results, taking counts and lists from them; output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  },
  ja: {
    head: "（リマインダー：回答の「X 以上が N 件」のような件数が、今回の compute_metric のグループ別結果と合っていません。結果から数えると：",
    tail: "一部、例えば一つのプラットフォームのことなら、その部分の rows を一つずつ数えてください。結果どおりに回答全体を書き直し、件数も一覧も結果に合わせ、書き直した回答だけを出力してください。）",
  },
};
type CountFactLike = { title: string; n: number; threshold: number; atOrAbove: number; below: number };
/** 按结果数出的个数 → 提醒中间那段（「ROAS（平台口径）共 10 组，≥ 2 的 5 个，< 2 的 5 个。」） */
export function countReminder(lang: "zh" | "en" | "ja", facts: CountFactLike[]): string {
  // 提醒整段是「（提醒：…）」一个括号：指标名里的括注换成「·」，不在中间提前合上括号（走查的假模型按括号整段剥掉）
  const flat = (t: string) => t.replace(/\s*[（(]([^（）()]*)[)）]/g, " · $1");
  const body = facts
    .map((x) => ({ ...x, title: flat(x.title) }))
    .map((f) =>
      lang === "en"
        ? `${f.title}: ${f.n} groups, ${f.atOrAbove} at ≥ ${f.threshold}, ${f.below} at < ${f.threshold}. `
        : lang === "ja"
          ? `${f.title}は全 ${f.n} 件、${f.threshold} 以上が ${f.atOrAbove} 件、${f.threshold} 未満が ${f.below} 件。`
          : `${f.title}共 ${f.n} 组，≥ ${f.threshold} 的 ${f.atOrAbove} 个，< ${f.threshold} 的 ${f.below} 个。`,
    )
    .join("");
  return COUNT_REMINDERS[lang].head + body + COUNT_REMINDERS[lang].tail;
}
/**
 * 合计 / 平均对不上读表统计时的重写提醒（稳定性审查 I2：13 行金额合计 25467 答成 24646，server/ontology/grounding.ts 的 totalMismatchOfRun）。
 * 中间是这次读到的全表统计，外形与计数提醒相同（按开头 + 结尾认，isCountReminder 一并认）。
 */
export const TOTAL_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: {
    head: "（提醒：回答里的合计 / 平均和这次读表工具给出的全表统计 columnStats 对不上，不要自己把行加起来。全表统计：",
    tail: "如果说的是其中一部分，比如某个渠道、某几行，写明是哪部分，并说明不是全表合计。请照统计重写整段回答，只输出重写后的回答。）",
  },
  en: {
    head: "(Reminder: the total / average in the answer does not match the whole-table statistics, columnStats, returned by the table tool in this run; do not add up rows yourself. Whole-table statistics: ",
    tail: "If you meant a subset, such as one channel or some rows, say which subset and that it is not the whole-table total. Rewrite the whole answer from the statistics; output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  },
  ja: {
    head: "（リマインダー：回答の合計 / 平均が、今回の表読み取りツールの全表統計 columnStats と合っていません。行を自分で足さないでください。全表統計：",
    tail: "あるチャネルや特定の行など一部のことなら、どの部分かと全表の合計ではないことを書いてください。統計どおりに回答全体を書き直し、書き直した回答だけを出力してください。）",
  },
};
type TableFactLike = { source: string; column: string; totalRows: number; stat: { count: number; sum: number; avg: number; min: number; max: number } };
/** 读表统计 → 提醒中间那段（「「流水.csv」金额：全表 13 行，13 个数字，合计 25467，平均 1959，最小 1500，最大 2404。」） */
export function totalReminder(lang: "zh" | "en" | "ja", facts: TableFactLike[]): string {
  // 提醒整段是一个括号：名字里的括号换掉，不提前合上（走查的假模型按括号整段剥掉）
  const flat = (t: string) => t.replace(/[（(]/g, "·").replace(/[)）]/g, "");
  const body = facts
    .slice(0, 12)
    .map((f) => ({ ...f, source: flat(f.source), column: flat(f.column) }))
    .map((f) =>
      lang === "en"
        ? `${f.source ? `"${f.source}" ` : ""}${f.column}: ${f.totalRows} rows, ${f.stat.count} numbers, sum ${f.stat.sum}, average ${f.stat.avg}, min ${f.stat.min}, max ${f.stat.max}. `
        : lang === "ja"
          ? `${f.source ? `「${f.source}」` : ""}${f.column}：全 ${f.totalRows} 行、数値 ${f.stat.count} 件、合計 ${f.stat.sum}、平均 ${f.stat.avg}、最小 ${f.stat.min}、最大 ${f.stat.max}。`
          : `${f.source ? `「${f.source}」` : ""}${f.column}：全表 ${f.totalRows} 行，${f.stat.count} 个数字，合计 ${f.stat.sum}，平均 ${f.stat.avg}，最小 ${f.stat.min}，最大 ${f.stat.max}。`,
    )
    .join("");
  return TOTAL_REMINDERS[lang].head + body + TOTAL_REMINDERS[lang].tail;
}
/**
 * 正文里的数在这次（含之前几轮）的工具结果里找不到出处时的重写提醒（真实复测 r5 q4b：自己把款式明细加总成「黑红 1,370 件」，
 * 实际 1,329；shared/cards/text-grounding.ts）。中间是那几个数，外形与计数提醒相同（按开头 + 结尾认，isCountReminder 一并认）。
 */
export const GROUND_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: {
    head: "（提醒：回答里这些数在这次取到的结果里都找不到出处：",
    tail: "不要自己加总、估算或沿用以前的数：要逐个对象的数就再用 compute_metric 算（按对象本身分组，例如按「商品」每件一行），然后照结果重写；算不了就删掉这些数并说明没取到。只输出重写后的回答。）",
  },
  en: {
    head: "(Reminder: these numbers in the answer cannot be found in any result fetched in this run: ",
    tail: "Do not add things up, estimate, or reuse earlier numbers yourself: if you need per-object numbers, compute them with compute_metric (group by the object itself, for example one row per product), then rewrite from the results; if that is not possible, remove these numbers and say they were not fetched. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  },
  ja: {
    head: "（リマインダー：回答のこれらの数は、今回取得したどの結果にも出所がありません：",
    tail: "自分で合計・推計したり以前の数を使ったりしないでください。対象ごとの数が必要なら compute_metric で計算し（対象そのものでグループ化、例えば商品ごとに 1 行）、その結果で書き直してください。計算できなければこれらの数を消し、取得できなかったと書いてください。書き直した回答だけを出力してください。）",
  },
};
/** 数在结果里有、但配错了这句话说的那一行时，提醒里另写的一句（真实复测 r9：「周五 … 1.97」而 1.97 是周二的数） */
const LABEL_LEAD: Record<"zh" | "en" | "ja", string> = {
  zh: "其中这些数配错了行：",
  en: "Some of these are paired with the wrong row: ",
  ja: "このうち次の数は別の行の数です：",
};
const LABEL_TAIL: Record<"zh" | "en" | "ja", string> = {
  zh: "。每个数照它所说的那一行写。",
  en: ". Write each number from the row the sentence talks about. ",
  ja: "。それぞれ文が指す行の数で書いてください。",
};
/** 找不到出处的数 → 提醒（「1,370、376、122。」）；hints：配错了行的那几个数各一句（那一行该是多少） */
export function groundReminder(lang: "zh" | "en" | "ja", raws: string[], hints: string[] = []): string {
  const list = raws.slice(0, 10).join(lang === "en" ? ", " : "、");
  const label = hints.length ? LABEL_LEAD[lang] + hints.slice(0, 5).join(lang === "en" ? "; " : "；") + LABEL_TAIL[lang] : "";
  return GROUND_REMINDERS[lang].head + list + (lang === "en" ? ". " : "。") + label + GROUND_REMINDERS[lang].tail;
}
/**
 * 正文里写到指标卡上的某项、数值或写法和卡片不一样时的重写提醒（UX 北极星 ②：卡片「完成下单率 0.98%」、正文「0.0098」；
 * 卡片「跳出率 67.6%」、正文「0.6763」）。中间逐项写「卡片上是…，正文写的是…」，外形与计数提醒相同（isCountReminder 一并认）。
 */
export const CARD_VALUE_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: {
    head: "（提醒：回答正文里这些指标和卡片上的不一致：",
    tail: "同一个量在正文和卡片上只能有一个值、一种写法：照卡片上的数和写法重写（比率写百分比，时长写几分几秒）；卡片本身引用错了就先用同一个标题重新调用 show_card。只输出重写后的回答。）",
  },
  en: {
    head: "(Reminder: these metrics in the answer differ from the card: ",
    tail: "The same quantity must have one value and one way of writing it in both the text and the card: rewrite using the card's number and format (rates as percentages, durations as minutes and seconds); if the card itself references the wrong field, call show_card again with the same title first. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  },
  ja: {
    head: "（リマインダー：回答本文の次の指標がカードと一致していません：",
    tail: "同じ量は本文とカードで値も書き方も一つだけにしてください。カードの数と書き方で書き直してください（比率はパーセント、時間は分と秒）。カード自体の参照が間違っていれば、先に同じタイトルで show_card を呼び直してください。書き直した回答だけを出力してください。）",
  },
};
/** 一项：「「完成下单率」卡片上是 0.98%，正文写的是 0.0098」 */
export function cardValueReminder(lang: "zh" | "en" | "ja", items: { label: string; card: string; text: string }[]): string {
  const sep = lang === "en" ? "; " : "；";
  const one = (x: { label: string; card: string; text: string }) =>
    lang === "en" ? `"${x.label}" is ${x.card} on the card, but the text says ${x.text}` : lang === "ja" ? `「${x.label}」はカードでは ${x.card}、本文では ${x.text}` : `「${x.label}」卡片上是 ${x.card}，正文写的是 ${x.text}`;
  return CARD_VALUE_REMINDERS[lang].head + items.slice(0, 6).map(one).join(sep) + (lang === "en" ? ". " : "。") + CARD_VALUE_REMINDERS[lang].tail;
}
/**
 * 正文里写法明确的高低 / 持平说法和卡片的逐行对比对不上时的重写提醒（feat/trust-period-facts：「周三、周四、周五都低于上周」其实本周五更高）。
 * 中间逐条写「「…」——实际：…」，外形与计数提醒相同（isCountReminder 一并认）
 */
export const CLAIM_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: {
    head: "（提醒：回答里这几句对哪几天高、低、持平的说法和卡片的逐行对比对不上：",
    tail: "照卡片结果里的「逐行对比」重写这几句（高于、低于、持平、「只有 / 都」都照它写，相差 5% 以内才算持平），别的内容不变。只输出重写后的回答。）",
  },
  en: {
    head: "(Reminder: these statements about which days were higher, lower, or flat contradict the card's row-by-row comparison: ",
    tail: "Rewrite these sentences from the row-by-row comparison in the card result (higher, lower, flat, \"only\" / \"all\" exactly as listed; flat means within 5%), keeping everything else. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  },
  ja: {
    head: "（リマインダー：回答の次の文の「どの日が高い・低い・横ばいか」がカードの行ごとの比較と合っていません：",
    tail: "カード結果の「行ごとの比較」どおりにこれらの文を書き直してください（高い・低い・横ばい・「だけ / すべて」もそのとおりに。差が 5% 以内のときだけ横ばい）。ほかはそのままにして、書き直した回答だけを出力してください。）",
  },
};
export function claimReminder(lang: "zh" | "en" | "ja", items: { claim: string; fact: string }[]): string {
  const one = (x: { claim: string; fact: string }) => (lang === "en" ? `"${x.claim}" — actually: ${x.fact}` : lang === "ja" ? `「${x.claim}」——実際：${x.fact}` : `「${x.claim}」——实际：${x.fact}`);
  return CLAIM_REMINDERS[lang].head + items.slice(0, 5).map(one).join(lang === "en" ? "; " : "；") + (lang === "en" ? ". " : "。") + CLAIM_REMINDERS[lang].tail;
}
/**
 * 正文里排名对象的先后和 compute_metric 的名次相反（真实复测 r14：日语「最差 3 个」把第 3 名写成第 1 名，server/ontology/grounding.ts
 * 的 rankOrderMismatchOfRun）：中间是按名次排好的对象名，外形与计数提醒相同（按开头 + 结尾认，isCountReminder 一并认）
 */
export const RANK_ORDER_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: { head: "（提醒：回答里这几个对象的先后和这次排名的名次对不上。按名次（rows 的顺序，第 1 个在前）：", tail: "请照这个顺序重写整段回答，第 1 名先写，名字照结果原样写，别的内容不变。只输出重写后的回答。）" },
  en: { head: "(Reminder: the order of these items in the answer does not match this ranking. In rank order (the order of rows, #1 first): ", tail: "Rewrite the whole answer in this order, #1 first, with names exactly as in the results; keep everything else. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)" },
  ja: { head: "（リマインダー：回答の項目の順番が今回の順位と合っていません。順位どおり（rows の順、1 位が先）：", tail: "この順番で回答全体を書き直し、1 位から書き、名前は結果のとおりにして、ほかはそのまま、書き直した回答だけを出力してください。）" },
};
/** 排名先后的重写提醒：按名次列出对象名 */
export function rankOrderReminder(lang: "zh" | "en" | "ja", titles: string[]): string {
  const list = titles.map((t, i) => `${i + 1}. ${t}`).join(lang === "en" ? "; " : "；");
  return RANK_ORDER_REMINDERS[lang].head + list + (lang === "en" ? ". " : "。") + RANK_ORDER_REMINDERS[lang].tail;
}
/**
 * 排名 / 筛选只比较了有意义的样本，回答却没说排除了什么（懂你，feat/ux-sensible-defaults：排除之后不能静默）：补一轮重写。
 * 外形与计数提醒相同（isCountReminder 一并认）
 */
export const SAMPLE_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: { head: "（提醒：这次排名只比较了有意义的", tail: "请在回答里用一句话说明排除了什么（照结果里 sample.say 那一句写，数字不改；看它们的按钮回答下面会自动出现），别的内容不变。只输出重写后的回答。）" },
  en: { head: "(Reminder: this ranking compared only meaningful ", tail: "Add one sentence saying what was left out (use the sample.say sentence from the result, numbers unchanged; a button to see them appears under the answer); keep everything else. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data)" },
  ja: { head: "（リマインダー：今回の順位は意味のある", tail: "何を外したかを一文で書いてください（結果の sample.say の文のとおり、数字は変えない。それらを見るボタンは回答の下に自動で出ます）。ほかはそのまま、書き直した回答だけを出力してください。）" },
};

/**
 * 回答里照抄了给模型的说明或系统用语（乔布斯评审 P0-4：「用户要看时用全部口径重算」、P1-7「弹确认卡」）：和外露同一种重写，提醒里写明是哪几句。
 * 外形与计数提醒相同（isCountReminder 一并认）
 */
export const LEAK_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: { head: "（提醒：回答里写了用户看不懂、也不该看到的说法：", tail: "这些是写给你的说明、工具参数或系统用语，不是给用户的话。请重写整段回答：删掉这几句（或换成业务说法），不提工具、参数和系统机制，别的内容不变。只输出重写后的回答。）" },
  en: { head: "(Reminder: the answer contains wording the user should not see: ", tail: "These are instructions to you, tool parameters or system terms, not words for the user. Rewrite the whole answer without them (or in plain business language), do not mention tools, parameters or system mechanics, keep everything else. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data)" },
  ja: { head: "（リマインダー：回答にユーザーが見るべきでない言い回しがあります：", tail: "これはあなたへの指示、ツールのパラメーター、システム用語で、ユーザー向けの言葉ではありません。それを除いて（または業務の言葉に言い換えて）回答全体を書き直し、ツール・パラメーター・システムの仕組みには触れず、ほかはそのまま、書き直した回答だけを出力してください。）" },
};
/**
 * 回答里露了内部编号（对象编号 o…、带前缀的内部 id）：点名是哪几个、改用名字（真实复测 r15 日语：笼统的外露提醒重写后
 * 「キャンペーンID oa3sbgdpi3wtwn5lv6vs6 で特定」原样还在）。外形与计数提醒相同（isCountReminder 一并认）
 */
export const ID_LEAK_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: { head: "（提醒：回答里写了系统内部的编号：", tail: "用户用不了这些编号。请重写整段回答：删掉编号，对象照结果里的名字写（同名的照结果写上后面的「同名 · 第几个」），也不要让用户按编号核对，别的内容不变。只输出重写后的回答。）" },
  en: { head: "(Reminder: the answer contains internal system IDs: ", tail: "The user cannot use these IDs. Rewrite the whole answer without them: refer to each object by its name as in the results (for same-name objects keep the suffix the results give), don't ask the user to match by ID, and keep everything else. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data)" },
  ja: { head: "（リマインダー：回答にシステム内部の番号があります：", tail: "ユーザーはこの番号を使えません。番号を消して回答全体を書き直してください。オブジェクトは結果のとおりの名前で書き（同名のものは結果にある後ろの区別もそのまま）、番号で照合するよう案内せず、ほかはそのまま、書き直した回答だけを出力してください。）" },
};

/**
 * 外露的重写提醒：有照抄的模型说明（或照抄的系统附注：notes）时逐句写明（LEAK_REMINDERS）；露了内部编号时点名编号（ID_LEAK_REMINDERS）；
 * 只有别的实现细节时用固定的那段（TOOL_REMINDERS.leak）
 */
export function leakReminder(lang: "zh" | "en" | "ja", words: string[], notes: readonly string[] = []): string {
  const quote = (ws: string[]) => ws.slice(0, 6).map((w) => (lang === "en" ? `"${w}"` : `「${w}」`)).join(lang === "en" ? ", " : "、") + (lang === "en" ? ". " : "。");
  const said = words.filter((w) => INSTRUCTION.test(w) || SYSTEM_TERMS.test(w) || notes.includes(w));
  if (said.length) return LEAK_REMINDERS[lang].head + quote(words) + LEAK_REMINDERS[lang].tail;
  const ids = words.filter(isInternalId);
  if (ids.length) return ID_LEAK_REMINDERS[lang].head + quote(ids) + ID_LEAK_REMINDERS[lang].tail;
  return TOOL_REMINDERS.leak[lang];
}
/** 这段文字是不是计数 / 合计 / 出处 / 指标卡重写提醒 */
export function isCountReminder(text: string | undefined | null): boolean {
  const t = stripLanguageAnchor(text ?? "").trim();
  return !!t && [...Object.values(COUNT_REMINDERS), ...Object.values(TOTAL_REMINDERS), ...Object.values(GROUND_REMINDERS), ...Object.values(CARD_VALUE_REMINDERS), ...Object.values(CLAIM_REMINDERS), ...Object.values(RANK_ORDER_REMINDERS), ...Object.values(SAMPLE_REMINDERS), ...Object.values(LEAK_REMINDERS), ...Object.values(ID_LEAK_REMINDERS)].some((r) => t.startsWith(r.head) && t.endsWith(r.tail));
}

/**
 * 积分用完（透支用光）进收尾轮时给模型的提醒（计费 B3，server/engine/loop-guard.ts）：外形与上面相同，测试与走查的假模型统一剥掉。
 * 收尾轮也失败（模型仍调工具 / 超时）时运行按 CREDITS_STOP_REASON 停下。
 */
export const CREDITS_REMINDERS: Texts = {
  zh: "（提醒：这个工作空间的积分已用完，这一轮不再提供工具。请根据目前已有的结果写出总结和下一步建议；没做完的写明没做完。）",
  en: "(Reminder: this workspace has run out of credits, so no tools are available in this turn. Write a summary of the results so far and suggest next steps; say what is unfinished. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)",
  ja: "（リマインダー：このワークスペースのクレジットを使い切ったため、このターンではツールを使えません。ここまでの結果をもとにまとめと次の一手を書いてください。終わっていないことは終わっていないと書いてください。）",
};
/** 停止文案（runs.error）：积分用完、收尾轮也没能写出总结；评估运行不进收尾轮，透支用光时直接按它停 */
export const CREDITS_STOP_REASON = "积分已用完，运行已停止";

/**
 * 重发卡片前的过程话（门槛 H01）：一段文字的每个分句都是过程性说明（「我先…」「稍等」「重新发一次」「改成引用结果」）才算。
 * 夹着结论、判断的（「618 整体是赚的，我重新发一下卡片」）不算——只藏没有信息的那种，不误藏回答。
 */
const PROCESS_CLAUSE =
  /(我先|先(看|查|取|算|核对)|稍等|稍候|马上|这就|重新|重发|再发|再出|改成|换成|改为|改用|替换|更正|修正|补上|手填|手写|没有?引用|引用(取数)?结果|let me|i'?ll|i will|i'?m going to|re-?send|re-?do|re-?generate|replac|fix(ing)? the card|one moment|hold on|少々|改めて|再送|作り直|差し替え|修正し|置き換え|もう一度)/iu;
export function isProcessNarration(text: string | undefined | null): boolean {
  const t = (text ?? "").trim();
  if (!t || t.length > 160) return false;
  const clauses = t.split(/[。！？!?；;\n，,、]|\.(?:\s|$)/u).map((s) => s.trim()).filter(Boolean);
  return clauses.length > 0 && clauses.length <= 4 && clauses.every((c) => PROCESS_CLAUSE.test(c));
}

/** show_card 的结果是不是要求重发（数字没有出处、标了指标名的数字不是 compute_metric 算的）：看结果 details.verification */
export function cardResendRequested(message: unknown): boolean {
  const m = message as { toolName?: string; isError?: boolean; details?: { verification?: { status?: string; metricConsistency?: { labeled: number; consistent: number } } } } | null | undefined;
  if (m?.toolName !== "show_card" || m.isError) return false;
  const v = m.details?.verification;
  return v?.status === "degraded" || (!!v?.metricConsistency && v.metricConsistency.consistent < v.metricConsistency.labeled);
}

/**
 * 同一段回答里结论写了两遍（门槛重跑 ds H01-1#3：先写结论、出卡片，卡片之后又把整段结论原样写一遍）：后一条的开头一句与前一条相同
 * （去掉空白后一样、至少 12 个字）就算重复，前一条的文字不再显示。只比开头一句——补充、追问照常显示。
 */
export function answerHead(text: string | undefined | null): string {
  return String(text ?? "").trim().split(/[。！？!?\n]/u)[0].replace(/\s+/g, "");
}
export function repeatsAnswer(earlier: string | undefined | null, later: string | undefined | null): boolean {
  const a = answerHead(earlier);
  return a.length >= 12 && a === answerHead(later);
}

/** 这段文字是不是币种重写提醒（currencyReminder 的输出；中间的币种是动态的，按开头 + 结尾认）：会话里不显示，重写后的回答替换前一段 */
export function isCurrencyReminder(text: string | undefined | null): boolean {
  const t = stripLanguageAnchor(text ?? "").trim();
  return (
    (t.startsWith("（提醒：这次取到的数据币种是 ") && t.endsWith("只输出重写后的回答。）")) ||
    (t.startsWith("(Reminder: the data in this run is in ") && t.endsWith("Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)")) ||
    (t.startsWith("（リマインダー：今回のデータの通貨は ") && t.endsWith("書き直した回答だけを出力してください。）"))
  );
}

/** 回答里的金额写法和数据币种对不上（演示主线缺陷 6：账户币种 USD，回答写「¥8,614.03」）：请模型按数据的币种重写（和 grounding 同一种「重写回答」） */
export function currencyReminder(lang: "zh" | "en" | "ja", o: { data: string[]; wrong: string[] }): string {
  const data = o.data.join(" / ");
  const wrong = o.wrong.map((w) => `「${w}」`).join("");
  if (lang === "en") return `(Reminder: the data in this run is in ${data}, but the answer writes amounts as ${wrong}. Rewrite the answer with the data's currency (for USD write $1,234.56 or 1,234.56 USD); do not convert the numbers, and keep different currencies apart. Output only the rewritten answer. Write in the user's language, which is the language of their own messages and of your earlier answer, not the language of this reminder or of the data.)`;
  if (lang === "ja") return `（リマインダー：今回のデータの通貨は ${data} ですが、回答では金額を${wrong}で書いています。データの通貨で書き直してください（USD なら $1,234.56 または 1,234.56 USD）。数値は換算せず、通貨が違うものは分けて書きます。書き直した回答だけを出力してください。）`;
  return `（提醒：这次取到的数据币种是 ${data}，回答里的金额却写成了${wrong}。请按数据的币种重写（USD 写 $1,234.56 或 1,234.56 USD），不要换算数字，不同币种分开写。只输出重写后的回答。）`;
}
