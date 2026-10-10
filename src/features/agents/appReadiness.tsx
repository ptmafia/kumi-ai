/**
 * 「能做应用」的工作空间条件（执行环境、应用发布）在界面上的说明：编辑页「高级 · 权限」与「能力 · 内置技能」、新建页「调整」共用。
 * 原因用大白话写（「工作空间还没配置执行环境」「工作空间还没开通应用发布」），只有所有者看到「去设置」。
 */
import { ArrowUpRight } from "lucide-react";
import type { Bootstrap } from "../../../shared/types";
import { appWorkspaceGap, builtinEnvOf } from "../../../shared/builtin-skills.ts";
import { isOwner } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/** 工作空间还差什么才能做应用；都齐了是 null */
export const appGapOf = (data: Pick<Bootstrap, "settings">) => appWorkspaceGap(builtinEnvOf(data.settings));

/**
 * 「能运行代码、处理文件（沙箱）」在工作空间没有执行服务时不生效：开关照常能开（之后配好就生效），开着时写明现在不生效 +
 * 所有者的「去设置」（设置清晰度走查 A-03：之前只写「没配置执行环境时不生效」，看不出现在生不生效）
 */
export function SandboxGapNote({ data }: { data: Pick<Bootstrap, "settings" | "workspace"> }) {
  if (builtinEnvOf(data.settings).sandbox) return null;
  return (
    <span data-sandbox-gap className="inline-flex flex-wrap items-center gap-x-1 text-warn-fg">
      {t("工作空间还没配置执行环境，现在打开也不生效")}
      {isOwner(data.workspace?.role) && (
        <Button variant="link" size="sm" onClick={() => go({ name: "settings", tab: "sandbox" })}>
          {t("去设置")}
          <ArrowUpRight />
        </Button>
      )}
    </span>
  );
}

/** 原因 + 所有者的「去设置」（行内，放在开关说明下面） */
export function AppGapNote({ data }: { data: Pick<Bootstrap, "settings" | "workspace"> }) {
  const gap = appGapOf(data);
  if (!gap) return null;
  return (
    <span data-app-gap={gap.settings} className="inline-flex flex-wrap items-center gap-x-1 text-warn-fg">
      {t(gap.text)}
      {isOwner(data.workspace?.role) && (
        <Button variant="link" size="sm" onClick={() => go({ name: "settings", tab: gap.settings })}>
          {t("去设置")}
          <ArrowUpRight />
        </Button>
      )}
    </span>
  );
}
