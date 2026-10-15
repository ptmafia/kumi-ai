import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, put } from "@/api";
import { Pick } from "@/components/Field";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

type TimezoneView = { timezone: string; canEdit: boolean };

const zonesOf = (current: string): { value: string; label: string }[] => {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    list = [];
  }
  return [...new Set([current, ...list].filter(Boolean))].sort().map((v) => ({ value: v, label: v }));
};

/**
 * 工作空间设置 → Kumi 助手 → 时区（演示主线缺陷 5）：自动化、自动规则的时间与报表切日期都按它。
 * 新工作空间按创建者浏览器的时区设好；所有者能改（选了就保存，提示里可以撤回），其他人只读。
 */
export function TimezoneSection() {
  const [view, setView] = useState<TimezoneView | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    api<TimezoneView>("/settings/timezone").then(
      (v) => live && setView(v),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, []);
  const options = useMemo(() => zonesOf(view?.timezone ?? ""), [view?.timezone]);
  const change = async (tz: string, undoTo?: string) => {
    if (!view || tz === view.timezone) return;
    const before = view.timezone;
    setSaving(true);
    setView({ ...view, timezone: tz });
    try {
      const next = await put<TimezoneView>("/settings/timezone", { timezone: tz });
      setView(next);
      if (undoTo === undefined) toast.success(t("时区改成了 {tz}", { tz: next.timezone }), { action: { label: t("撤回"), onClick: () => void change(before, before) } });
    } catch (e) {
      setView({ ...view, timezone: before });
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  if (error) return <p className="m-0 text-ui text-ink-3">{t("时区没读出来：{error}", { error })}</p>;
  if (!view)
    return (
      <p className="m-0 flex items-center gap-2 text-ui text-ink-3">
        <Spinner className="size-3.5" />
        {t("加载中…")}
      </p>
    );
  return (
    <div className="flex max-w-sm min-w-0 flex-col gap-1.5" data-workspace-timezone={view.timezone}>
      <Pick label={t("时区")} value={view.timezone} options={options} onChange={(v) => void change(v)} disabled={!view.canEdit || saving} />
      {!view.canEdit && <p className="m-0 text-caption text-ink-3">{t("只有所有者能改时区")}</p>}
    </div>
  );
}
