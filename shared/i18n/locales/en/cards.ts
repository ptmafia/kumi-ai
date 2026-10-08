// 英文：交互卡片模块的译文（卡片、确认卡的预览、卡片动作；键 = 简体中文源文案）。
const dict: Record<string, string> = {
  "交互卡片": "Interactive cards",
  "点了「{label}」": 'Clicked "{label}"',
  "选了{items}": "selected {items}",
  "「{name}」": '"{name}"',
  "{item} {n} 星": "{item} {n} stars",
  "采纳 {accepted} 条、忽略 {ignored} 条": "accepted {accepted}, ignored {ignored}",
  "{item}批注：{comment}": "note on {item}: {comment}",
  "；": "; ",
  "这个按钮不在卡片上": "This button isn't on the card",
  "卡片里没有「{id}」": 'The card has no "{id}"',
  "这张卡片只能选一项": "You can choose only one item on this card",
  "请先在卡片上选择": "Select something on the card first",
  "打分只能是 1–5 星": "Ratings must be 1–5 stars",
  "每条批注最多 {n} 字": "Each note can be up to {n} characters",
  "找不到这张卡片，刷新页面后再试": "Couldn't find this card. Refresh the page and try again",
  "卡片动作只能单独发送，或带一句补充说明": "Card actions can only be sent on their own or with a short note",
  "需要 input 或 cardAction": "input or cardAction is required",
};
export default dict;
