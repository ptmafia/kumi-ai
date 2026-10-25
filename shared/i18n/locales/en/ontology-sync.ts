// 英文：按需同步与存储（S，server/ontology/sync.ts、确认卡、本体页「同步到 Kumi 的数据」）的译文（键 = 简体中文源文案）。单独一个文件，减少并行追加的冲突。
const dict: Record<string, string> = {
  "同步要工作空间所有者或编辑者确认": "A workspace owner or editor has to confirm syncing",
  "「{type}」不是来自平台的数据，不用同步": "\"{type}\" isn't data from a platform, so it doesn't need syncing",
  "「{type}」没有在同步": "\"{type}\" isn't being synced",
  "{platform} 的连接失效或还没连接（同步用的是 {name} 的连接）": "The {platform} connection has expired or isn't set up (the sync uses {name}'s connection)",
  "同步用的成员已离开工作空间，或没有权限了": "The member whose connection the sync uses has left the workspace or no longer has access",
  "平台连续 {n} 次没响应，同步已暂停": "The platform didn't respond {n} times in a row, so syncing is paused",
  "本体对象数到了套餐上限（{limit}），同步已暂停；已同步的数据照常能算": "The ontology object limit for your plan ({limit}) has been reached, so syncing is paused; data already synced can still be used",
  "数据同步完成了（{types}），按完整数据接着回答：「{question}」": "The data has finished syncing ({types}). Please continue with the full data: \"{question}\"",
  "平台这次没响应": "The platform didn't respond this time",
};
export default dict;
