// 走查共用：界面上不该再出现的旧说法（单一主助手 Kumi 批 2 起，构建助手已删除）。
// 每步结束后读一遍页面可见文字，出现就记一条问题。extra 追加各脚本自己要禁的词。
// 门槛 M10：设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md 附录 A.3 统一叫法表里「不用」那一列（子串词；
// 只在单独成句时才算的「创建技能」「助手」「评估」等由 tests/gate-terms.test.ts 查源文案）。tests/gate-terms.test.ts 检查这里收全了。
export const BANNED_COPY = ["构建助手"];

/**
 * 统一叫法表（附录 A.3）「不用」那一列的子串词（门槛 M10）。一致性整改（计划 C 批）之前产品里还有这些说法：
 * 默认不加进每步检查——否则 ontology / composer / ui 等走查会因为别的事变红，盖住它们自己要测的行；
 * 设 KUMI_COPY_GUARD_TERMS=1 时一起查（C 批之后改成默认）。门槛 M10 的阻塞判定由 tests/gate-terms.test.ts 查源文案。
 */
export const UNIFIED_TERMS_BANNED = [
  "给 Agent 发消息",
  "搭本体",
  "接数据",
  "做应用",
  "存成技能",
  "用 AI 搭建",
  "全自动",
  "Solo",
  "以后自动允许",
  "免确认的工具",
  "规则与指令",
  "模型服务商",
  "主 Agent",
];

/** 返回页面可见文字里出现的禁用词（没有就是空数组）；页面还没加载 / 已关闭时返回空数组 */
export async function bannedCopyOn(page, extra = []) {
  const text = await page
    .locator("body")
    .innerText({ timeout: 3000 })
    .catch(() => "");
  const terms = process.env.KUMI_COPY_GUARD_TERMS === "1" ? UNIFIED_TERMS_BANNED : [];
  return [...BANNED_COPY, ...terms, ...extra].filter((w) => text.includes(w));
}
