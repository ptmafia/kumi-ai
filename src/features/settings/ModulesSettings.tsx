import { useState } from "react";
import { toast } from "sonner";
import { put } from "@/api";
import { readOnlyGuard } from "@/components/readOnly";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { OFFICIAL_MODULES, type ModuleId } from "../../../shared/modules/registry.ts";
import { MODULE_ICON, MODULE_LABEL, type ModuleState } from "@/features/modules/entries";
import { setModules, useModules } from "@/features/modules/useModules";

/**
 * 工作空间设置 → Kumi 助手 →「Kumi 自带模块」（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §4「隐藏」）：
 * 每个模块一个开关，默认都开。关掉后工作空间菜单、全部应用、输入框「+」、⌘K 里都不出现，Kumi 也不再用它；已有的表单 / 落地页留在资产库里。
 * 所有者能改（拨了就保存，提示里可以撤回，与时区同一做法）；其他人只读。
 */
export function ModulesSettings({ workspaceId, canEdit }: { workspaceId: string; canEdit: boolean }) {
  const modules = useModules(workspaceId);
  const [saving, setSaving] = useState<ModuleId | null>(null);
  const change = async (id: ModuleId, enabled: boolean, undo = true) => {
    setSaving(id);
    try {
      const r = await put<{ modules: ModuleState[] }>(`/modules/${id}`, { enabled });
      setModules(workspaceId, r.modules);
      const name = MODULE_LABEL[id]();
      if (undo)
        toast.success(enabled ? t("已开启「{name}」", { name }) : t("已关闭「{name}」：入口不再出现，已有的仍在资产库里", { name }), {
          action: { label: t("撤回"), onClick: () => void change(id, !enabled, false) },
        });
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(null);
    }
  };
  if (!modules)
    return (
      <p className="m-0 flex items-center gap-2 text-ui text-ink-3">
        <Spinner className="size-3.5" />
        {t("加载中…")}
      </p>
    );
  const byId = new Map(modules.map((m) => [m.id, m]));
  return (
    <div className="flex flex-col gap-1.5" data-modules-settings>
      <ul aria-label={t("Kumi 自带模块")} className="m-0 list-none divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
        {OFFICIAL_MODULES.map((m) => {
          const state = byId.get(m.id);
          const Icon = MODULE_ICON[m.id];
          const name = MODULE_LABEL[m.id]();
          return (
            <li key={m.id} data-module-setting={m.id} className="flex min-h-12 items-center gap-3 px-3 py-2.5 sm:px-4">
              <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-ink">
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="m-0 truncate text-ui font-medium text-ink">{name}</p>
                <p className="m-0 text-caption text-ink-3">{t(m.description)}</p>
              </div>
              {saving === m.id && <Spinner className="size-3.5" />}
              <Switch
                checked={state?.enabled ?? true}
                onCheckedChange={(v) => void change(m.id, v)}
                aria-label={t("开启「{name}」", { name })}
                disabled={saving !== null && saving !== m.id}
                {...readOnlyGuard(!canEdit)}
              />
            </li>
          );
        })}
      </ul>
      {!canEdit && <p className="m-0 text-caption text-ink-3">{t("只有所有者能开关模块")}</p>}
    </div>
  );
}
