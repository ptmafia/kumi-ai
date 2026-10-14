/**
 * 「能做应用」的工作空间条件（执行环境、应用发布）在界面上的说明：编辑页「高级 · 权限」与「能力 · 内置技能」、新建页「调整」共用。
 * 原因用大白话写（「平台还没有开通执行服务」「工作空间还没开通应用发布」）。执行服务由平台统一开通、工作空间改不了，
 * 所以只有「应用发布」给所有者「去设置」；执行服务没开通时只写原因（联系平台管理员）。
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
 * 「代码执行」在平台没有开通执行服务时不生效：开关照常能开（之后开通就生效），开着时写明现在不生效、去找平台管理员
 * （设置清晰度走查 A-03：之前只写「没配置执行环境时不生效」，看不出现在生不生效）。工作空间所有者也改不了，所以不给按钮。
 */
export function SandboxGapNote({ data, kumi = false }: { data: Pick<Bootstrap, "settings" | "workspace">; /** 「Kumi 助手」里：运行代码是内置能力、没有开关，不写「现在打开也不生效」（一致性审查附录 A-17） */ kumi?: boolean }) {
  if (builtinEnvOf(data.settings).sandbox) return null;
  return (
    <span data-sandbox-gap className="inline-flex flex-wrap items-center gap-x-1 text-warn-fg">
      {kumi ? t("平台还没有开通执行服务，Kumi 暂时不能运行代码、处理文件。请联系平台管理员。") : t("平台还没有开通执行服务，现在打开也不生效。请联系平台管理员。")}
    </span>
  );
}

/** 原因 + 所有者的「去设置」（只有应用发布有；行内，放在开关说明下面） */
export function AppGapNote({ data }: { data: Pick<Bootstrap, "settings" | "workspace"> }) {
  const gap = appGapOf(data);
  if (!gap) return null;
  return (
    <span data-app-gap={gap.settings} className="inline-flex flex-wrap items-center gap-x-1 text-warn-fg">
      {/* 执行服务没开通：工作空间这边改不了，写明去找平台管理员 */}
      {gap.settings === "publish" ? t(gap.text) : t("{reason}。请联系平台管理员。", { reason: t(gap.text) })}
      {gap.settings === "publish" && isOwner(data.workspace?.role) && (
        <Button variant="link" size="sm" onClick={() => go({ name: "settings", tab: "publish" })}>
          {t("去设置")}
          <ArrowUpRight />
        </Button>
      )}
    </span>
  );
}
