import { useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { SwitchRow } from "@/components/FormRow";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";

/** bootstrap 的 settings 原样带上工作空间存的 sharing（server/api.ts workspaceData） */
export const publicLinksEnabled = (settings: Bootstrap["settings"]) => (settings as { sharing?: { publicLinks?: boolean } }).sharing?.publicLinks === true;

/** 公开链接的开关（纯展示，可静态渲染测试） */
export function PublicLinksToggle({ enabled, busy, onChange }: { enabled: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <SwitchRow title={t("允许公开链接")} description={t("任何持有公开链接的人无需登录即可查看页面、文件和消息；关闭后所有公开链接立即失效。")}>
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("允许公开链接")} />
    </SwitchRow>
  );
}

/**
 * 设置 · 分享（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.1）：公开链接默认关闭，由工作空间所有者开启。
 * 空间内链接不受这个开关影响。切换即保存，只有所有者进得来。
 */
export function SharingPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [enabled, setEnabled] = useState(publicLinksEnabled(data.settings));
  const [busy, setBusy] = useState(false);
  const toggle = async (v: boolean) => {
    if (busy) return;
    setBusy(true);
    setEnabled(v);
    try {
      await patch("/settings/sharing", { publicLinks: v });
      await refresh().catch(() => {});
      toast.success(v ? t("已允许公开链接") : t("已关闭公开链接，已有的公开链接全部失效"));
    } catch (e) {
      setEnabled(!v);
      toast.error(t("保存失败：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsHeader title={t("nav::分享")} description={t("成员可以用链接分享资产。空间内链接只对本工作空间的成员有效，始终可用；公开链接需要在这里开启。")} />
      <div className="mx-8 mb-8 flex max-w-xl flex-col gap-4">
        <PublicLinksToggle enabled={enabled} busy={busy} onChange={(v) => void toggle(v)} />
      </div>
    </>
  );
}
