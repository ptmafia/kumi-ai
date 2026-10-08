// 英文：评审单模块的译文（发起评审、评审页、评审结论、通知；键 = 简体中文源文案）。
const dict: Record<string, string> = {
  "同一项提交了重复的意见": "The same item was submitted more than once",
  "评审项「{id}」不在这张评审单里": 'Item "{id}" isn\'t in this review',
  "结论只能是通过、退回或弃权": "The verdict must be approve, reject, or abstain",
  "这张评审单不打星": "This review doesn't use star ratings",
  "每条意见最多 {n} 字": "Each comment can be up to {n} characters",
  "请给出整体意见": "Give an overall verdict",
  "评审「{title}」已到截止时间：{n}/{total} 人提交": 'Review "{title}" reached its due time: {n}/{total} responded',
  "评审「{title}」已结束：{n}/{total} 人提交": 'Review "{title}" closed: {n}/{total} responded',
};
export default dict;
