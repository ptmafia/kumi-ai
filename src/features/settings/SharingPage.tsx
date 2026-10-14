import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { SwitchRow } from "@/components/FormRow";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { LoadError, SettingsHeader } from "./SettingsHeader";

/** bootstrap 的 settings 原样带上工作空间存的 sharing（server/api.ts workspaceData） */
export const publicLinksEnabled = (settings: Bootstrap["settings"]) => (settings as { sharing?: { publicLinks?: boolean } }).sharing?.publicLinks === true;

/** 公开链接的开关（纯展示，可静态渲染测试） */
export function PublicLinksToggle({ enabled, busy, onChange }: { enabled: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <SwitchRow title={t("允许公开链接")} description={t("打开后，对资产有「可管理」权限的人可以创建公开链接，拿到链接的任何人不用登录就能只读查看。关闭后所有公开链接暂时打不开，重新打开后未过期的会恢复。")}>
      <Switch checked={enabled} disabled={busy} onCheckedChange={onChange} aria-label={t("允许公开链接")} />
    </SwitchRow>
  );
}

/** 开关确认框的说法（纯函数，可测）：开启说明谁能看到；关闭说明多少条现有公开链接会立即失效（重新开启后恢复） */
export function publicLinksConfirm(next: boolean, activeLinks: number | null): { title: string; description: string; confirmLabel: string; tone: "danger" | "primary" } {
  if (next)
    return {
      title: t("允许公开链接？"),
      description: t("开启后，对资产有「可管理」权限的人可以为它创建公开链接（只有页面、文件这类能单独查看的内容能公开）。知道链接的任何人无需登录即可查看，请只分享可以公开的内容。"),
      confirmLabel: t("允许公开链接"),
      tone: "primary",
    };
  return {
    title: t("关闭公开链接？"),
    description:
      activeLinks === null
        ? t("现有的公开链接会立即失效，访问者将看到「链接无效」。重新开启后，未过期的链接会恢复。")
        : activeLinks === 0
          ? t("目前没有有效的公开链接。关闭后成员不能再创建公开链接。")
          : activeLinks === 1
            ? t("现有的 1 个公开链接会立即失效，访问者将看到「链接无效」。重新开启后，未过期的链接会恢复。")
            : t("现有的 {n} 个公开链接会立即失效，访问者将看到「链接无效」。重新开启后，未过期的链接会恢复。", { n: activeLinks }),
    confirmLabel: t("关闭公开链接"),
    tone: "danger",
  };
}

/**
 * 设置 · 分享（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.1）：公开链接默认关闭，由工作空间所有者开启。
 * 空间内链接不受这个开关影响。开、关都先确认（日文评审第 15 条）：关的时候说明有多少条公开链接会立即失效；两种都记审计。只有所有者进得来。
 */
export function SharingPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [enabled, setEnabled] = useState(publicLinksEnabled(data.settings));
  const [activeLinks, setActiveLinks] = useState<number | null>(null);
  const [pending, setPending] = useState<boolean | null>(null);
  // 读不到当前状态：就地说明 + 重试（门槛 M01）
  const [loadError, setLoadError] = useState("");
  const loadCount = () =>
    api<{ publicLinks: boolean; activePublicLinks: number }>("/settings/sharing")
      .then((r) => {
        setLoadError("");
        setEnabled(r.publicLinks);
        setActiveLinks(r.activePublicLinks);
      })
      .catch((e) => {
        setActiveLinks(null);
        setLoadError((e as Error).message);
      });
  useEffect(() => {
    void loadCount();
  }, []);
  const confirm = pending === null ? null : publicLinksConfirm(pending, activeLinks);
  const apply = async (v: boolean) => {
    await patch("/settings/sharing", { publicLinks: v });
    setEnabled(v);
    await refresh().catch(() => {});
    void loadCount();
  };
  return (
    <>
      <SettingsHeader title={t("nav::分享")} description={t("成员可以用链接分享资产。工作空间链接只对这个工作空间的成员有效，始终可用；公开链接需要在这里开启。")} />
      {loadError && <LoadError what={t("nav::分享")} message={loadError} onRetry={() => void loadCount()} />}
      <div className="mx-4 md:mx-8 mb-8 flex max-w-xl flex-col gap-4">
        <PublicLinksToggle
          enabled={enabled}
          busy={pending !== null}
          onChange={(v) =>
            // 关闭且确定没有有效的公开链接：不影响任何人，直接关；其余情况（开启、有链接、数量未知）先确认
            !v && activeLinks === 0
              ? void apply(false).then(
                  () => toast.success(t("已关闭公开链接")),
                  (e) => toast.error(t("保存失败：{error}", { error: (e as Error).message })),
                )
              : setPending(v)
          }
        />
        {enabled && activeLinks !== null && (
          <p className="m-0 text-caption text-ink-3">{activeLinks === 1 ? t("当前有 1 个有效的公开链接。") : t("当前有 {n} 个有效的公开链接。", { n: activeLinks })}</p>
        )}
      </div>
      {confirm && (
        <ConfirmDialog
          open
          onClose={() => setPending(null)}
          title={confirm.title}
          description={confirm.description}
          confirmLabel={confirm.confirmLabel}
          tone={confirm.tone}
          errorPrefix={t("保存失败：")}
          successMessage={pending ? t("已允许公开链接") : t("已关闭公开链接；重新开启后，未过期的链接会恢复")}
          onConfirm={() => apply(pending!)}
        />
      )}
    </>
  );
}
