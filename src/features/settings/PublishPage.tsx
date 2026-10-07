import { useState } from "react";
import { toast } from "sonner";
import { patch } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";
import { PublishToggle } from "./PublishFields";

/** 设置 · 应用发布（平台内置的 Cloudflare Workers for Platforms）。只有一个开关，切换即保存。只有所有者进得来。 */
export function PublishPage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const p = data.settings.publish;
  const [enabled, setEnabled] = useState(!!p?.enabled);
  const [busy, setBusy] = useState(false);
  const toggle = async (v: boolean) => {
    if (busy) return;
    setBusy(true);
    setEnabled(v);
    try {
      await patch("/settings/publish", { enabled: v });
      await refresh().catch(() => {});
      toast.success(v ? t("应用发布已开启") : t("应用发布已关闭；已发布的应用仍在线，可在资产库里下线"));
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
        description={t("把 Agent 做好的 Web 应用发布到 Cloudflare，得到可以直接用 iframe 嵌入你自己产品的地址。")}
      />
      <div className="mx-4 md:mx-8 mb-8 flex max-w-xl flex-col gap-4">
        <PublishToggle available={!!p?.available} enabled={enabled} busy={busy} onChange={(v) => void toggle(v)} urlTemplate={p?.urlTemplate ?? ""} />
      </div>
    </>
  );
}
