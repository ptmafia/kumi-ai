import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { MODULE_ICON } from "./entries";

/** module_create 的结果里要的那一段（server/modules/tools.ts）：建了哪个模块的哪一份 */
export type CreatedModule = { id: string; module: "form" | "landing_page"; name: string };

/** 工具结果 → 卡片数据（纯函数）；结果不是这个形状时 undefined */
export function parseCreatedModule(resultText: string | undefined, args: Record<string, unknown>): CreatedModule | undefined {
  if (!resultText) return undefined;
  try {
    const v = JSON.parse(resultText.replace(/^\[step:[^\]]*\]\n/, ""));
    if (v?.ok !== true || typeof v.id !== "string" || !v.id || (v.module !== "form" && v.module !== "landing_page")) return undefined;
    return { id: v.id, module: v.module, name: typeof args.name === "string" ? args.name : "" };
  } catch {
    return undefined;
  }
}

/**
 * 会话里 module_create 之后的资产卡（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.1：生成过程中回资产卡，点开进编辑器）。
 * 编辑器里的 AI 面板接着这个会话（同一个搭建会话绑定这份资产）。与「已新建 Agent」卡同一个样子。
 */
export function ModuleCreatedCard({ created }: { created: CreatedModule }) {
  const Icon = MODULE_ICON[created.module];
  const form = created.module === "form";
  const title = created.name ? (form ? t("已新建表单：{name}", { name: created.name }) : t("已新建落地页：{name}", { name: created.name })) : form ? t("已新建表单") : t("已新建落地页");
  return (
    <div data-module-created={created.id} className="flex max-w-xl items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2">
        <Icon className="size-4 text-ink-3" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink" title={title}>
          {title}
        </p>
        <p className="m-0 text-caption text-ink-3">{t("在编辑器里看效果、手动改，右边的 AI 接着这段对话")}</p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0"
        onClick={() => go(form ? { name: "formEdit", id: created.id } : { name: "landingPageEdit", id: created.id })}
      >
        {t("打开编辑器")}
      </Button>
    </div>
  );
}
