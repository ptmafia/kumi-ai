/**
 * 对话式上手在会话页里的状态（server/onboarding/service.ts）：只在自己的「开始使用 Kumi」会话里生效。
 * - 读 GET /onboarding；点选走 POST /onboarding/act，返回的 send / connect / prefill 由这里接着做（发一句普通消息、打开填凭据的抽屉、放进输入框并选文件）；
 * - Kumi 的下一步由服务端写进会话：rev 变了就重读会话。等一次运行结束（建规则、试一个、上传表格）或等平台接好时，短轮询到 rev 变化为止。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { t } from "@/lib/i18n";
import { markIntegrationWaiting, openIntegration } from "@/features/conversation/IntegrationCard";
import { startOAuth } from "@/features/connections/integrations/api";
import { oneClickHosted, openAuthWindow } from "@/features/connections/integrations/hosted";
import type { OnboardingAct, OnboardingActResult, OnboardingState, OnboardingView } from "../../../shared/onboarding";
import { planOf } from "../../../shared/hatch";
import { sidebarId } from "../../../shared/ui-config";
import { uiChangedLocally } from "@/features/ui-config/live";

export type OnboardingApi = {
  state: OnboardingState;
  /** 现在能点的那一条（会话里最后一条、步骤等于当前步骤） */
  activeId: string | null;
  /** 正在提交的那个选择（按钮上转圈、其余变灰） */
  busy: string | null;
  /** 刚点过：新出来的那一条把焦点放到第一个按钮上 */
  focusNext: boolean;
  consumeFocus: () => void;
  /** 返回这次有没有成功（失败时已经提示过） */
  act: (body: OnboardingAct, key: string) => Promise<boolean>;
  /** 角色这一步在输入框里说的那句话（正在交给孵化时显示成气泡）；没有 null */
  describing: string | null;
  /** 把一句话交给孵化（h 流第三节）：先从输入框拿走，失败时放回 */
  describe: (text: string) => Promise<boolean>;
  resume: () => Promise<void>;
  /** 能不能发消息（查看者、已归档、运行中不能） */
  canSend: boolean;
};

const Ctx = createContext<OnboardingApi | null>(null);
export const useOnboarding = () => useContext(Ctx);

/** 每个工作空间读一次就够（首页起步、会话页共用） */
const cache = new Map<string, Promise<OnboardingView>>();
export const loadOnboarding = (ws: string, fresh = false): Promise<OnboardingView> => {
  if (fresh || !cache.has(ws)) cache.set(ws, api<OnboardingView>("/onboarding").catch(() => ({ sessionId: null, state: null })));
  return cache.get(ws)!;
};
export const seedOnboarding = (ws: string, v: OnboardingView) => cache.set(ws, Promise.resolve(v));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useOnboardingSession(o: {
  workspaceId: string;
  sessionId: string;
  reload: () => void;
  /** 重读外壳（侧栏的会话名、搭建标记跟上） */
  refreshApp: () => void;
  send: (text: string) => void;
  setDraft: (text: string) => void;
  running: boolean;
  canSend: boolean;
  activeIdOf: (state: OnboardingState | null) => string | null;
}): { api: OnboardingApi | null; state: OnboardingState | null } {
  const [view, setView] = useState<OnboardingView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [focusNext, setFocusNext] = useState(false);
  const [describing, setDescribing] = useState<string | null>(null);
  const latest = useRef(o);
  latest.current = o;
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    let alive = true;
    void loadOnboarding(o.workspaceId).then((v) => alive && setView(v));
    return () => {
      alive = false;
    };
  }, [o.workspaceId, o.sessionId]);
  const mine = !!view?.state && view.sessionId === o.sessionId;
  const rev = view?.state?.rev ?? -1;
  const revRef = useRef(rev);
  revRef.current = rev;

  /** 重新读状态；rev 变了就重读会话（新写进来的那一步） */
  const refresh = useCallback(async (): Promise<boolean> => {
    const v = await loadOnboarding(latest.current.workspaceId, true);
    const changed = (v.state?.rev ?? -1) !== revRef.current;
    setView(v);
    if (changed) {
      latest.current.reload();
      latest.current.refreshApp();
    }
    return changed;
  }, []);
  /** 等服务端往下走（运行结束钩子、平台接好）：短轮询，变了就停 */
  const pollUntilChanged = useCallback(
    async (ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        await sleep(700);
        if (await refresh()) return;
      }
    },
    [refresh],
  );

  // 一次运行结束、上手在等它（建规则、试一个、上传表格）：等服务端写下一步
  const wasRunning = useRef(o.running);
  useEffect(() => {
    if (mine && wasRunning.current && !o.running && view?.state?.await) void pollUntilChanged(12_000);
    wasRunning.current = o.running;
  }, [o.running, mine, view?.state?.await, pollUntilChanged]);
  // 在接平台：回到页面（从填凭据的抽屉、授权页回来）时查一次，页面开着时每 4 秒查一次
  const connecting = mine && view?.state?.current === "connect" && view.state.await?.kind === "connect";
  useEffect(() => {
    if (!connecting) return;
    const check = () => void refresh();
    const id = setInterval(() => document.visibilityState === "visible" && check(), 4000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", check);
    };
  }, [connecting, refresh]);

  const act = useCallback(
    async (body: OnboardingAct, key: string) => {
      if (busy) return false;
      // 接平台（点平台方块、孵化确认卡「就用这个，接上 X」）且这个平台用 Kumi 的应用授权、自己是所有者：点击的那一刻先开窗口，
      // 建好集成后直接跳到平台的同意页（人只做「点允许」）；用不上就关掉
      const platform = body.step === "connect" && body.choice === "platform" ? body.platform : body.step === "hatch" && body.choice === "accept" && body.then === "platform" ? (viewRef.current?.state?.hatch?.plan?.platform ?? null) : null;
      const win = platform && oneClickHosted(platform) ? openAuthWindow() : null;
      setBusy(key);
      try {
        const r = await post<OnboardingActResult>("/onboarding/act", body);
        if (!r.connect) win?.close();
        const changed = r.state.rev !== revRef.current;
        setView((v) => (v ? { ...v, state: r.state } : v));
        seedOnboarding(latest.current.workspaceId, { sessionId: latest.current.sessionId, state: r.state });
        // 改一改：焦点去输入框，不去下一条的按钮
        setFocusNext(!r.draft);
        // 孵化确认了 / 成员改了自己的界面：真实侧栏与首页当场换上，新提上来的入口短暂高亮
        if (body.step === "hatch" && r.state.hatch?.confirmedAt) uiChangedLocally(planOf(r.state).config.sidebar.promoted.map(sidebarId));
        else if (body.step === "tune" && body.choice === "accept") uiChangedLocally();
        if (r.draft) {
          // 改一改：把一句话放进输入框，光标放到末尾，让人接着说怎么改
          latest.current.setDraft(r.draft);
          requestAnimationFrame(() => {
            const el = document.querySelector<HTMLTextAreaElement>("[data-composer-root] textarea");
            el?.focus();
            el?.setSelectionRange(el.value.length, el.value.length);
          });
        }
        if (r.send) latest.current.send(r.send);
        else if (r.connect) {
          // 回来时卡片认得出是刚接好的（同「连接 X」）
          markIntegrationWaiting(r.connect.integrationId);
          const authorizing = win ? !!(await startOAuth(r.connect.integrationId, "workspace", win).catch(() => null)) : false;
          if (!authorizing) openIntegration(r.connect.integrationId);
        }
        else if (r.prefill) {
          latest.current.setDraft(r.prefill);
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-composer-root] input[type="file"]')?.click());
        } else if (changed) {
          latest.current.reload();
          latest.current.refreshApp();
        }
        return true;
      } catch (e) {
        win?.close();
        toast.error(t("没能继续：{message}", { message: (e as Error).message }));
        return false;
      } finally {
        setBusy(null);
      }
    },
    [busy],
  );
  const describe = useCallback(
    async (text: string) => {
      if (busy) return false;
      setDescribing(text);
      latest.current.setDraft("");
      const ok = await act({ step: "role", choice: "describe", text }, "describe");
      setDescribing(null);
      // 失败时放回输入框；等的这段时间里又打了别的就不覆盖
      const cur = typeof document !== "undefined" ? (document.querySelector<HTMLTextAreaElement>("[data-composer-root] textarea")?.value ?? "") : "";
      if (!ok && !cur.trim()) latest.current.setDraft(text);
      return ok;
    },
    [act, busy],
  );
  const resume = useCallback(async () => {
    try {
      const r = await post<{ state: OnboardingState | null }>("/onboarding/resume", {});
      if (r.state) setView((v) => (v ? { ...v, state: r.state! } : v));
      setFocusNext(true);
      latest.current.reload();
    } catch (e) {
      toast.error(t("没能继续：{message}", { message: (e as Error).message }));
    }
  }, []);

  const state = mine ? view!.state : null;
  const activeId = o.activeIdOf(state);
  const value = useMemo<OnboardingApi | null>(
    () => (state ? { state, activeId, busy, focusNext, consumeFocus: () => setFocusNext(false), act, resume, canSend: o.canSend && !o.running, describing, describe } : null),
    [state, activeId, busy, focusNext, act, resume, o.canSend, o.running, describing, describe],
  );
  return { api: value, state };
}

export function OnboardingProvider({ value, children }: { value: OnboardingApi | null; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
