// 英文：common 模块的译文（键 = 简体中文源文案；同一句在不同位置意思不同时用「语境::原文」区分）。
const dict: Record<string, string> = {
  "请求超时，请检查网络后重试": "The request timed out. Check your network and try again.",
  "网络连接失败，请检查网络后重试": "Couldn't connect to the network. Check your connection and try again.",
  "服务暂时不可用，请稍后重试": "The service is temporarily unavailable. Try again later.",
  "请求太频繁，请稍后再试": "Too many requests. Try again in a moment.",
  "服务返回了无法识别的内容，请稍后重试": "The service returned an unexpected response. Try again later.",
  "请求失败（HTTP {status}）": "Request failed (HTTP {status})",
  "Studio 已更新，刷新后使用新版本": "Studio has been updated. Refresh to use the new version.",
  "刷新": "Refresh",
  "未命名页面": "Untitled page",
  "未知": "Unknown",
};
export default dict;
