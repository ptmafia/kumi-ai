/**
 * 首页放上来的看板（h 流 2.5，界面资产的 home.pins；服务端已经把打不开的拿掉、给了名字）：「今天」下面最多 2 张卡片，
 * 每张是真实运行的应用（同应用页的宿主 useAppHost：读数、需确认的操作在卡片上方出「允许 / 拒绝」），高 440（窄屏 360），内部滚动。
 * 卡片头：图标、名字、「打开」、⋯（从首页拿掉）。要先授权 / 不可用 / 出错时写原因与去处，不画空框。
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { AppFrame } from "@/components/AppFrame";
import { t } from "@/lib/i18n";
import type { AppDetail, AppRef } from "../../../shared/types";
import type { UiHomePin } from "../../../shared/ui-config.ts";
import { AppIcon } from "@/features/apps/AppIcon";
import { AppApprovalsBar } from "@/features/apps/AppBarView";
import { needsConsent } from "@/features/apps/model";
import { useAppHost } from "@/features/apps/useAppHost";
import { setAppOnHome } from "@/features/ui-config/live";

export type PinState = "loading" | "ready" | "consent" | "unavailable" | "error";

/** 一张看板卡片现在是什么样（纯函数，测试直接调） */
export function pinState(detail: AppDetail | null, error: string | null, consent: (d: AppDetail) => boolean = needsConsent): PinState {
  if (error) return "error";
  if (!detail) return "loading";
  if (!detail.available) return "unavailable";
  return consent(detail) ? "consent" : "ready";
}

export function HomePins({ pins }: { pins: UiHomePin[] }) {
  if (!pins.length) return null;
  return (
    <section data-home-pins aria-label={t("home::首页的看板")} className="flex flex-col gap-3">
      {pins.map((p) => (
        <HomePin key={p.id} pin={p} />
      ))}
    </section>
  );
}

function HomePin({ pin }: { pin: UiHomePin }) {
  const ref = pin.ref as AppRef;
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setDetail(await api<AppDetail>(`/apps/${encodeURIComponent(ref)}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ref]);
  useEffect(() => void load(), [load]);
  const runner = useAppHost(ref, detail);
  const state = pinState(detail, error);
  const decide = async (actionId: string, approved: boolean) => {
    try {
      await post(`/actions/${encodeURIComponent(actionId)}/decision`, { approved, reason: approved ? "" : t("在应用里拒绝") });
      runner.dropApproval(actionId);
    } catch (e) {
      toast.error(t("操作失败：{error}", { error: (e as Error).message }));
    }
  };
  const open = () => go({ name: "app", ref: ref as `res:${string}` });
  const titleId = `home-pin-${pin.ref.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  return (
    <article data-home-pin={pin.ref} data-state={state} aria-labelledby={titleId} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border-soft bg-surface">
      <header className="flex min-w-0 items-center gap-2 border-b border-border-soft py-1.5 pr-1.5 pl-3">
        <AppIcon name={pin.name} iconUrl={pin.iconUrl} className="size-6 rounded-md text-micro" />
        <h2 id={titleId} className="m-0 min-w-0 flex-1 truncate text-ui font-medium text-ink">
          {pin.name}
        </h2>
        <Button variant="ghost" size="sm" onClick={open}>
          {t("home::打开")}
          <ArrowUpRight />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="text-ink-3" aria-label={t("home::看板操作 · {name}", { name: pin.name })}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void setAppOnHome(ref, false, pin.name)}>{t("从首页拿掉")}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      {state === "ready" && <AppApprovalsBar approvals={runner.approvals} onDecide={(id, ok) => void decide(id, ok)} />}
      {state === "ready" && runner.prompts}
      <div className="h-[360px] min-h-0 sm:h-[440px]">
        {state === "loading" && <Skeleton className="m-3 h-[calc(100%-1.5rem)] rounded-lg" aria-label={t("home::正在打开看板")} />}
        {state === "ready" && <AppFrame key={runner.frameKey} ref={runner.frame} url={runner.entryUrl} title={pin.name} />}
        {state !== "loading" && state !== "ready" && (
          <div role="status" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="m-0 max-w-[26rem] text-ui text-ink-2">
              {state === "consent"
                ? t("home::这个看板要先在应用里完成授权，之后就能在首页直接看。")
                : state === "unavailable"
                  ? t("home::这个看板现在打不开：{reason}", { reason: detail?.unavailableReason ? t(detail.unavailableReason) : t("应用不可用") })
                  : t("home::看板没能加载：{error}", { error: error ?? "" })}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {state === "consent" && (
                <Button size="sm" onClick={open}>
                  {t("home::打开应用完成授权")}
                </Button>
              )}
              {state === "error" && (
                <Button size="sm" variant="secondary" onClick={() => void load()}>
                  {t("重试")}
                </Button>
              )}
              {state !== "consent" && (
                <Button size="sm" variant="ghost" onClick={() => void setAppOnHome(ref, false, pin.name)}>
                  {t("从首页拿掉")}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
