// 走查共用：界面上不该再出现的旧说法（单一主助手 Kumi 批 2 起，构建助手已删除）。
// 每步结束后读一遍页面可见文字，出现就记一条问题。extra 追加各脚本自己要禁的词。
export const BANNED_COPY = ["构建助手"];

/** 返回页面可见文字里出现的禁用词（没有就是空数组）；页面还没加载 / 已关闭时返回空数组 */
export async function bannedCopyOn(page, extra = []) {
  const text = await page
    .locator("body")
    .innerText({ timeout: 3000 })
    .catch(() => "");
  return [...BANNED_COPY, ...extra].filter((w) => text.includes(w));
}
