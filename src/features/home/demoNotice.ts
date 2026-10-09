import { canEdit, type Role } from "@/app/permissions";
import { toHash } from "@/app/routes";
import { t } from "@/lib/i18n";

/**
 * 首页底部的演示模式提示：说清楚为什么还是演示、谁能做什么。
 *   - 工作空间还没有模型连接：所有者去「工作空间设置 → 模型连接」添加；其他人只能请所有者添加（设置页里加不了，不给链接）；
 *   - 已经有模型连接、只是这个 Agent 还在用演示模型：能编辑的人去 Agent 里选模型；成员（K-23，不能改配置）、查看者不给链接。
 * 链接直接落到要做的事上（走查 K-05）：「去添加模型」打开添加表单，「去选择模型」定位到 Agent 编辑页的「模型与运行」。
 * 之前一律写「未连接真实模型 · 去添加模型」：已经加了模型的所有者被带去设置页却无事可做，编辑者、查看者点了也加不了。
 */
export function demoNotice(o: { role: Role; hasProvider: boolean; agentId: string }): { text: string; link?: { label: string; href: string }; primary?: boolean } {
  if (!o.hasProvider)
    return o.role === "owner"
      ? // 所有者、还没有模型连接：这是开始真实使用的第一步，做成显眼的按钮（走查 K-49），不再是页面最底部的一行小字
        { text: t("现在是演示模式：回答来自固定流程，没有调用真实模型。添加模型后就能处理真实任务。"), link: { label: t("添加模型"), href: toHash({ name: "settings", tab: "models", add: true }) }, primary: true }
      : { text: t("演示模式 · 未连接真实模型，请联系工作空间所有者添加。") };
  return canEdit(o.role)
    ? { text: t("演示模式 · 这个 Agent 还没选模型。"), link: { label: t("去选择模型"), href: toHash({ name: "agent", agentId: o.agentId, tab: "basic", focus: "model" }) } }
    : { text: t("演示模式 · 这个 Agent 还没选模型。") };
}
