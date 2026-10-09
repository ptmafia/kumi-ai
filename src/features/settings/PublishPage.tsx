import { useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";
import { PublishToggle } from "./PublishFields";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";

/** 设置 · 应用发布（平台内置的 Cloudflare Workers for Platforms）。只有一个开关，切换即保存。只有所有者进得来。 */
export function PublishPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const p = data.settings.publish;
  const [enabled, setEnabled] = useState(!!p?.enabled);
  const [busy, setBusy] = useState(false);
  const [confirmEl, ask] = useConfirm();
  // Agent 做应用还要执行服务（在执行环境里构建）：没配好时写明，并给去设置的入口（这页只有所有者进得来）
  const s = data.settings;
  const sandboxReady = s.sandboxMode === "cloudflare" ? !!s.cloudflare?.sandbox : s.sandboxMode === "e2b" ? s.hasSandboxKey : !!s.sandboxUrl;
  const toggle = async (v: boolean) => {
    if (busy) return;
    setBusy(true);
    setEnabled(v);
    try {
      await patch("/settings/publish", { enabled: v });
      await refresh().catch(() => {});
      toast.success(v ? t("应用发布已开启") : t("应用发布已关闭"));
    } catch (e) {
      setEnabled(!v);
      toast.error(t("保存失败：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <SettingsHeader
        title={t("应用发布")}
        description={t("把 Agent 做好的应用发布上线，得到一个可以分享、也能嵌入到你们网站里的地址。")}
      />
      <div className="mx-4 md:mx-8 mb-8 flex max-w-xl flex-col gap-4">
        {confirmEl}
        <PublishToggle
          available={!!p?.available}
          enabled={enabled}
          busy={busy}
          // 关闭会影响别人能不能再发布：先说清楚（已发布的应用不受影响）
          onChange={(v) =>
            v
              ? void toggle(true)
              : ask({
                  title: t("关闭应用发布？"),
                  description: t("关闭后，Agent 和成员都不能再发布新应用或更新已发布的应用。已经发布的应用仍然在线，需要时在资产库里逐个下线。"),
                  confirmLabel: t("关闭应用发布"),
                  onConfirm: () => toggle(false),
                })
          }
          urlTemplate={p?.urlTemplate ?? ""}
        />
        {p?.available && enabled && !sandboxReady && (
          <p className="m-0 flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2">
            {t("Agent 做应用还需要执行服务，现在还没有配置。")}
            <Button variant="link" size="sm" onClick={() => go({ name: "settings", tab: "sandbox" })}>
              {t("去设置")}
            </Button>
          </p>
        )}
      </div>
    </>
  );
}
