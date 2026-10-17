// 问到还没接入的平台（门槛 C02）：缺什么、怎么补要写在最后给用户的回答里（乔布斯评审跟进：稳定性对照 Q6-missing，
// 「抖音的数据还没有接进来」只写在取数之前的过程话里，最后的回答只剩「要不要现在把抖音接进来？」）。
// 平台叫法（三语）与「回答里说清了没有」的判断，服务端隐藏提示（server/engine/intent-hints.ts）与运行保护（server/engine/loop-guard.ts）共用。纯函数。

/** 常见广告 / 电商平台的叫法（三语）：用户提到、工作空间里却没有它的系统集成时算「没接」 */
// i18n-ignore：平台名
export const MISSING_PLATFORMS: [string, RegExp][] = [
  ["抖音", /抖音|douyin|tiktok|ティックトック/i],
  ["小红书", /小红书|xiaohongshu|rednote/i],
  ["快手", /快手|kuaishou/i],
  ["LINE 広告", /line ?広告|line ?广告|line ads/i],
  ["微博", /微博|weibo/i],
  ["B 站", /b ?站|bilibili/i],
  ["Pinterest", /pinterest/i],
  ["Snapchat", /snapchat/i],
  ["LinkedIn", /linkedin/i],
  ["Amazon Ads", /amazon ads|亚马逊广告/i],
];

/** 说了「没有数据 / 没接」 */
// i18n-ignore：按回答文字认
const MISSING_SAID = /没有(这部分|相关|对应|这个|该|它的)?[^。！？!?\n]{0,8}数据|没(有)?(接入|接进来|接上|连上|连接)|还没(有)?(接入|接进来|接上|连上|连接)|未(接入|连接)|查不到|算不了|拿不到|缺(少)?[^。！？!?\n]{0,8}数据|\bno data\b|not (yet )?connected|isn'?t connected|データ(が|は)(ありません|ない)|未接続|(連携|接続)されていません/i;
/** 说了怎么补：接入 / 上传 / 连接 */
// i18n-ignore：按回答文字认
const REMEDY_SAID = /接入|接进来|接上|连接|上传|导入|\b(connect|upload|import)\b|接続|連携|アップロード|取り込/i;

/** 最后的回答有没有说清这几个平台缺数据、怎么补：每个平台的名字都要出现，并且说了「没有数据 / 没接」和怎么补 */
export function missingStated(answer: string, names: string[]): boolean {
  const t = String(answer ?? "");
  if (!names.length) return true;
  const named = names.every((n) => {
    const re = MISSING_PLATFORMS.find(([k]) => k === n)?.[1];
    return re ? re.test(t) : t.includes(n);
  });
  return named && MISSING_SAID.test(t) && REMEDY_SAID.test(t);
}

/** 重写提醒（外形与计数提醒相同：开头 + 结尾，会话里认得出、藏得起来；shared/run-guard.ts 的 isCountReminder 一并认） */
export const MISSING_REMINDERS: Record<"zh" | "en" | "ja", { head: string; tail: string }> = {
  zh: { head: "（提醒：用户问到的", tail: "还没有接入，最后的回答里却没说清。取数之前说过的话用户看不到（会收进进度里）：请重写整段回答，在里面直接说这部分没有数据、缺的是哪个平台的数据，并给出怎么补——在这个对话里接入数据，或上传它的数据表；能用现有数据回答的部分照常保留。只输出重写后的回答。）" },
  en: { head: "(Reminder: the user asked about ", tail: ", which isn't connected yet, but the final answer doesn't say so. What you wrote before fetching data is folded into the progress, so the user won't see it: rewrite the whole answer, say plainly that this part has no data and which platform's data is missing, and how to add it — connect it in this conversation or upload its data; keep the parts you could answer. Output only the rewritten answer.)" },
  ja: { head: "（リマインダー：ユーザーが尋ねた", tail: "はまだ接続されていませんが、最後の回答で説明されていません。データ取得の前に書いた文は進捗にまとめられ、ユーザーには見えません。回答全体を書き直し、この部分のデータがないこと・どのプラットフォームのデータが足りないか・補い方（この会話で接続する、またはデータをアップロードする）をはっきり書いてください。答えられた部分はそのまま残します。書き直した回答だけを出力してください。）" },
};

export function missingReminder(lang: "zh" | "en" | "ja", names: string[]): string {
  const list = lang === "en" ? names.join(", ") : names.map((n) => `「${n}」`).join("、");
  return MISSING_REMINDERS[lang].head + list + MISSING_REMINDERS[lang].tail;
}
