// On-site messaging (asset kind onsite_message; plan 2026-11-22-ptengine-native Task 26–33, server/onsite). UI says "On-site messaging"; forms are "Popup" / "Sticky bar".
const dict: Record<string, string> = {
  "kind::站内触达": "On-site messaging",
  // 新建草稿的默认名（server/onsite/service.ts）
  "「{name}」的站内触达": "On-site message for “{name}”",
  站内触达草稿: "On-site message draft",
  // 服务端错误（server/onsite/*）
  "网址不对：请填写以 https:// 开头的页面地址": "That URL isn't valid. Enter a page address starting with https://",
  "一句话起点要写一句「想对谁、在什么时候、说什么」": "Starting from a sentence needs one line: who to talk to, when, and what to say",
  一句话起点不带人群或画像: "Starting from a sentence doesn't take a segment or persona",
  从本体人群出发要选一个人群: "Starting from an ontology segment needs a segment",
  "找不到这个人群：可能已被删除，刷新后再选": "Can't find this segment. It may have been deleted; refresh and choose again",
  从企划画像出发要选一个画像: "Starting from a plan persona needs a persona",
  "企划里没有画像「{name}」：可能已被改名或删除，刷新后再选": "The plan has no persona “{name}”. It may have been renamed or deleted; refresh and choose again",
  "这个页面所在的域名属于一个你看不到的 Ptengine 档案：请向档案的所有者要查看权限": "This page's domain belongs to a Ptengine profile you can't see. Ask the profile's owner for view access",
  "这个网址属于一个你看不到的 Ptengine 档案（它的域名或采集范围包含这个网址）：请向档案的所有者要查看权限": "This URL belongs to a Ptengine profile you can't see (its domain or tracking scope covers this URL). Ask the profile's owner for view access",
  "这个页面属于档案「{name}」，站内触达只能投在它所属的档案上": "This page belongs to the profile “{name}”. An on-site message can only run on the profile it belongs to",
  "选的档案不在可选范围里：请从列出的档案里选": "That profile isn't one of the options. Choose one of the listed profiles",
  "工作空间里还没有能用的 Ptengine 档案：先导入一个档案，再做站内触达": "There's no Ptengine profile you can use in this workspace yet. Import a profile first, then create the on-site message",
  "看不出这条要投在哪个档案上：请选一个档案": "Couldn't tell which profile this should run on. Choose a profile",
  "这条站内触达还在投放（或正在发布 / 更新）：先停止，再删除": "This on-site message is still running (or being published or updated). Stop it first, then delete it",
  "Ptengine 档案「{name}」下还有 {n} 条站内触达在投放：先停止它们，再移到回收站": "{n} on-site messages are still running on the Ptengine profile “{name}”. Stop them first, then move it to the trash",
  "要给 pageId 或 url 其中一个": "Give either pageId or url",
};
export default dict;
