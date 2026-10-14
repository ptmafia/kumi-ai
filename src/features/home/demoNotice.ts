import type { Role } from "@/app/permissions";
import { toHash } from "@/app/routes";
import { t } from "@/lib/i18n";

/**
 * 首页底部的演示模式提示：说清楚为什么还是演示、谁能做什么。
 *   - 工作空间还没有模型连接：所有者去「工作空间设置 → 模型连接」添加；其他人只能请所有者添加（设置页里加不了，不给链接）；
 *   - 已经有模型连接、只是 Kumi 还在用演示模型：能编辑的人去「工作空间设置 → Kumi 助手」选默认模型（一致性审查附录 A-1：
 *     Kumi 只在「Kumi 助手」里配置，不再链到 Agent 编辑页）；成员、查看者没有这个分区，不给链接。
 * 文案统一写「添加模型连接」（附录 A-29），与模型连接页同一个叫法。
 */
export function demoNotice(o: { role: Role; hasProvider: boolean }): { text: string; link?: { label: string; href: string }; primary?: boolean } {
  if (!o.hasProvider)
    return o.role === "owner"
      ? // 所有者、还没有模型连接：这是开始真实使用的第一步，做成显眼的按钮（走查 K-49），不再是页面最底部的一行小字
        // 首页把它做成「先让 Kumi 认识你的业务」上方的第 0 步卡（UX 审查 #30）
        { text: t("现在是演示模式：回答来自固定流程，没有调用真实模型。添加模型连接后就能处理真实任务。"), link: { label: t("添加模型连接"), href: toHash({ name: "settings", tab: "models", add: true }) }, primary: true }
      : { text: t("演示模式 · 未连接真实模型，请联系工作空间所有者添加。") };
  // 「Kumi 助手」只有所有者能改（UX 审查 #19）：编辑者看得到但改不了，不给链接
  return o.role === "owner"
    ? { text: t("演示模式 · Kumi 还没选模型。"), link: { label: t("去选择模型"), href: toHash({ name: "settings", tab: "assistant" }) } }
    : { text: t("演示模式 · Kumi 还没选模型。") };
}
