import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { SwitchRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { locale, t } from "@/lib/i18n";
import { TODAY_KIND_HELP, TODAY_KIND_LABEL, type TodayKind, type TodayPrefsView } from "../../../shared/today.ts";
import { takeTodaySettingsFocus } from "./todayModel";

/** 一类现在多久出现一次（降频后才写） */
export function cadenceText(cadence: 1 | 3 | 7): string | null {
  return cadence === 1 ? null : t("today::最近几次都没点开，已改为每 {n} 天最多提醒一次", { n: cadence });
}

/**
 * 「个性化」里的「首页「今天」」：每一类一个开关（关 = 不再提醒这类；首页 × 里点的也在这里恢复），
 * 降了频的写一句并给「恢复每天」。从首页「今天」的设置按钮点进来时滚到这里并聚焦标题。
 */
export function TodaySettings() {
  const [prefs, setPrefs] = useState<TodayPrefsView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<TodayKind | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const load = () =>
    api<TodayPrefsView>("/home/today/prefs")
      .then((p) => (setPrefs(p), setError("")))
      .catch((e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!prefs || !takeTodaySettingsFocus()) return;
    heading.current?.scrollIntoView({ block: "start" });
    heading.current?.focus();
  }, [prefs]);
  const send = async (kind: TodayKind, action: "mute" | "unmute" | "reset") => {
    setBusy(kind);
    try {
      setPrefs(await post<TodayPrefsView>("/home/today/feedback", { action, kind }));
      if (action === "reset") toast.success(t("today::已恢复每天提醒"));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby="today-settings" data-today-settings className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="today-settings" ref={heading} tabIndex={-1} className="m-0 scroll-mt-4 text-ui font-semibold text-ink outline-none">
          {t("today::首页「今天」")}
        </h2>
        <p className="m-0 text-caption text-ink-3">{t("today::Kumi 每天早上和每个整点在后台看一遍，最多挑 3 件值得你看的放在首页输入框下面。只用确定的检测，没有就不显示。")}</p>
      </div>
      {error && (
        <p role="alert" className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
          {t("today::设置没能加载：{error}", { error })}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => void load()}>
            {t("重试")}
          </Button>
        </p>
      )}
      {!prefs && !error && (
        <div className="flex items-center gap-2 text-ui text-ink-3">
          <Spinner className="size-3.5" />
          {t("加载中…")}
        </div>
      )}
      {prefs?.kinds.map((k) => {
        const slow = cadenceText(k.cadence);
        const title = t(TODAY_KIND_LABEL[k.kind]);
        return (
          <SwitchRow
            key={k.kind}
            title={title}
            description={
              <>
                {t(TODAY_KIND_HELP[k.kind])}
                {slow && !k.muted && (
                  <>
                    {locale() === "en" ? " " : ""}
                    {slow}
                    {" · "}
                    <Button variant="link" size="sm" className="h-auto p-0 text-caption" disabled={busy === k.kind} onClick={() => void send(k.kind, "reset")}>
                      {t("today::恢复每天")}
                    </Button>
                  </>
                )}
              </>
            }
          >
            <Switch checked={!k.muted} disabled={busy === k.kind} onCheckedChange={(v) => void send(k.kind, v ? "unmute" : "mute")} aria-label={title} data-today-kind={k.kind} />
          </SwitchRow>
        );
      })}
    </section>
  );
}
