/**
 * 界面改了之后的当场反馈（src/features/ui-config/model.ts 是纯逻辑）：刷新全局数据、新项短暂高亮、底部「撤回」。
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import { REFRESH_EVENT } from "@/app/AccountDialog";
import { t } from "@/lib/i18n";
import type { UiConfigUpdatedEvent, UiState } from "../../../shared/ui-config.ts";
import { go } from "@/app/useRoute";
import { noticeText } from "./model";

/** 首页「今天」的界面一改就让它重取（Today.tsx 听这个事件） */
export const UI_CONFIG_EVENT = "kumi:ui-config";

// ---------- 新项短暂高亮（界面更新后 2.4 秒） ----------

const HIGHLIGHT_MS = 2400;
let fresh = new Set<string>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
export function markNew(ids: string[]) {
  if (!ids.length) return;
  fresh = new Set([...fresh, ...ids]);
  notify();
  setTimeout(() => {
    fresh = new Set([...fresh].filter((x) => !ids.includes(x)));
    notify();
  }, HIGHLIGHT_MS);
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
/** 这一项刚加上 / 刚挪过（侧栏、首页标题用来短暂高亮） */
export const useIsNew = (id: string) => useSyncExternalStore(subscribe, () => fresh.has(id), () => false);

// ---------- 界面更新：当场换、高亮、「撤回」 ----------

const refreshAll = () => {
  window.dispatchEvent(new Event(REFRESH_EVENT));
  window.dispatchEvent(new Event(UI_CONFIG_EVENT));
};

/** 撤回某一次界面修改（底部提示的「撤回」）：中间又改过时服务端拒绝，照原因提示 */
export async function undoUiChange(ev: Pick<UiConfigUpdatedEvent, "scope" | "version">) {
  try {
    await post("/ui-config/undo", { scope: ev.scope, version: ev.version });
    refreshAll();
    toast.success(t("ui::已撤回界面修改"));
  } catch (e) {
    toast.error(t("ui::没能撤回：{error}", { error: (e as Error).message }));
  }
}

/** 会话里确认了界面修改（运行事件 ui_config_updated）：刷新全局数据、新项短暂高亮、底部「撤回」 */
export function uiConfigApplied(ev: UiConfigUpdatedEvent, refresh?: () => void) {
  if (refresh) refresh();
  else window.dispatchEvent(new Event(REFRESH_EVENT));
  window.dispatchEvent(new Event(UI_CONFIG_EVENT));
  markNew(ev.added);
  if (ev.action === "undo") return void toast.success(t("ui::已撤回界面修改"));
  toast.success(ev.scope === "team" ? t("ui::团队默认界面已更新") : ev.action === "reset" ? t("ui::已恢复团队默认界面") : t("ui::界面已更新"), {
    action: { label: t("ui::撤回"), onClick: () => void undoUiChange(ev) },
  });
}

/**
 * 应用「放到首页 / 从首页拿掉」（⋯ 菜单、首页看板卡片，h 流 2.5）：只改我的界面，当场刷新，底部「撤回」（再点一次反过来）。
 * 满了（首页最多 2 个）、应用打不开时照服务端的原因提示。
 */
export async function setAppOnHome(ref: string, on: boolean, name: string, undo = true): Promise<boolean> {
  try {
    await post("/ui-config/home-pin", { ref, pinned: on });
    refreshAll();
    if (on) markNew([`app:${ref}`]);
    if (undo) toast.success(on ? t("ui::已把「{name}」放到首页", { name }) : t("ui::已从首页拿掉「{name}」", { name }), { action: { label: t("ui::撤回"), onClick: () => void setAppOnHome(ref, !on, name, false) } });
    return true;
  } catch (e) {
    toast.error(t("ui::没能改首页：{error}", { error: (e as Error).message }));
    return false;
  }
}

/** 资产页 / 表单改了界面之后：刷新全局数据，新加的高亮 */
export function uiChangedLocally(added: string[] = []) {
  refreshAll();
  markNew(added);
}


/**
 * 个人改动里有引用失效的（团队默认删掉了、应用打不开了）：打开时提示一次（同一组失效只提示一次，服务端记下签名），
 * 「看看」去自己的「界面」资产。
 */
export function useUiNotice(ui: UiState | undefined) {
  const shown = useRef("");
  const n = ui?.notice;
  const assetId = ui?.personal.assetId ?? null;
  useEffect(() => {
    if (!n || shown.current === n.signature) return;
    shown.current = n.signature;
    toast.info(noticeText(n.items), { duration: 10_000, ...(assetId ? { action: { label: t("ui::看看"), onClick: () => go({ name: "asset", assetId }) } } : {}) });
    void post("/ui-config/notice", { signature: n.signature }).catch(() => {});
  }, [n, assetId]);
}
