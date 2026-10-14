import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { AlarmClock, ArrowRight, FileText, MessageSquare, Radar, Settings } from "lucide-react";
import { KIND_ICON } from "@/features/assets/assetIcon";
import type { Bootstrap, SessionPage } from "../../shared/types";
import { api } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AgentAvatar } from "@/components/AgentAvatar";
import { SearchInput } from "@/components/SearchInput";
import { isImeComposing } from "@/lib/ime";
import { usePinyin } from "@/lib/search";
import { cn } from "@/lib/utils";
import { iterateItems, moveActive, searchEverything, searchItems, sessionSearchPath, type AutomationHit, type SearchItem } from "./search";
import { AppIcon } from "@/features/apps/AppIcon";
import { requestAppAction, useCurrentApp } from "@/features/apps/appMenu";
import { canEdit } from "./permissions";
import { go } from "./useRoute";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";

const GROUP_LABEL = (g: SearchItem["group"], q: string) =>
  g === "apps" ? t("nav::应用") : g === "pages" ? t("页面与设置") : g === "automations" ? t("kind::自动化") : g === "sessions" ? (q ? t("会话") : t("最近会话")) : t("Agent · 开始新会话");

/**
 * ⌘K（spec §5.2，规模化审查 S-03）：会话走服务端搜索（默认只搜真实会话，名称与最后一次提问，停顿 200ms 再请求），
 * Agent、页面、设置、系统集成在本地匹配。结果是一个 listbox：↑↓ 移动（首尾循环）、回车打开高亮的那一项（默认第一项），
 * 鼠标悬停也会移动高亮；每类被截断时末尾有「查看全部」，带上搜索词跳到对应列表页。
 */
export function SearchDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: Bootstrap }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  /** 服务端的会话搜索结果；null = 还没回来（不显示上一次的旧结果） */
  const [sessions, setSessions] = useState<{ items: SessionPage["items"]; total?: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const role = data.workspace.role;
  const query = q.trim();
  // 拼音库在第一次输入字母时才加载，加载完重算一次
  const pinyin = usePinyin(q);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const local = useMemo(() => searchEverything(data, q, { role }), [data, q, role, pinyin]);
  useEffect(() => {
    setSessions(null);
    setFailed(false);
    if (!open || !query) return;
    let alive = true;
    const timer = setTimeout(() => {
      api<SessionPage>(sessionSearchPath(query)).then(
        (r) => alive && setSessions({ items: r.items, total: r.total }),
        () => {
          if (!alive) return;
          setFailed(true);
          setSessions({ items: [], total: 0 });
        },
      );
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, query]);
  // 自动化：打开时取一次（数量有限，本地匹配名字与「做什么」）；取不到就不列
  const [automations, setAutomations] = useState<AutomationHit[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    api<{ items: AutomationHit[] }>("/automations").then(
      (r) => alive && setAutomations(r.items.map((x) => ({ id: x.id, title: x.title, description: x.description, trigger: x.trigger }))),
      () => alive && setAutomations(null),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  // 「接着改「应用名」」在最前（当前打开的应用排第一）
  const current = useCurrentApp();
  const pinnedApps = data.apps?.pinned;
  const apps = useMemo(() => iterateItems(q, pinnedApps ?? [], current?.info ?? null, canEdit(role)), [q, pinnedApps, current, role, pinyin]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const items = useMemo(() => [...apps, ...searchItems(q, local, sessions, data.recentSessions, automations)], [apps, q, local, sessions, data.recentSessions, automations, pinyin]);
  useEffect(() => setActive(0), [query]);
  const activeIndex = items.length ? Math.min(active, items.length - 1) : -1;
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;
  // 高亮项始终在可视区里
  useEffect(() => {
    if (activeIndex >= 0) document.getElementById(optionId(activeIndex))?.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optionId 只由 listId 决定
  }, [activeIndex, listId]);

  const close = () => {
    setQ("");
    onClose();
  };
  const pick = (it: Pick<SearchItem, "route" | "kind" | "appRef">) => {
    close();
    // 接着改：与侧边栏菜单、应用页 E 同一个入口（不在这个应用页上时先打开它）
    if (it.kind === "iterate" && it.appRef) requestAppAction(it.appRef, "iterate");
    else go(it.route);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive(moveActive(activeIndex, e.key === "ArrowDown" ? 1 : -1, items.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (activeIndex >= 0) pick(items[activeIndex]);
    }
  };
  const searchingSessions = !!query && sessions === null;
  const row = "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-ui text-ink outline-none";
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent showCloseButton={false} className="top-[18vh] w-[min(560px,calc(100vw-32px))] translate-y-0 gap-2 p-2">
        <DialogTitle className="sr-only">{t("搜索")}</DialogTitle>
        <DialogDescription className="sr-only">{t("搜索会话、Agent、页面与设置")}</DialogDescription>
        <SearchInput
          value={q}
          onChange={setQ}
          // 用户找的是会话、本体、资产（UX 审查 #31）；Agent 仍搜得到，但不写在占位里
          placeholder={t("搜索会话、本体、资产与设置…")}
          autoFocus
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          onKeyDown={onKeyDown}
        />
        <div id={listId} role="listbox" aria-label={t("搜索结果")} className="max-h-[50vh] overflow-y-auto px-1 pb-1">
          {items.map((it, i) => {
            const header = i === 0 || items[i - 1].group !== it.group;
            const Icon = it.kind === "setting" ? Settings : it.kind === "integration" ? KIND_ICON.integration : it.kind === "session" ? MessageSquare : it.kind === "more" ? ArrowRight : it.kind === "automation_time" ? AlarmClock : it.kind === "automation_condition" ? Radar : FileText;
            return (
              <div key={it.id} role="presentation">
                {header && (
                  <p role="presentation" className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">
                    {GROUP_LABEL(it.group, query)}
                  </p>
                )}
                <div
                  id={optionId(i)}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={cn(row, i === activeIndex && "bg-hover", it.kind === "more" && "text-ink-2")}
                  onMouseMove={() => i !== activeIndex && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(it)}
                >
                  {it.kind === "agent" ? (
                    <AgentAvatar name={it.label} color={it.color} avatar={it.avatar} size="xs" />
                  ) : it.kind === "iterate" ? (
                    <AppIcon name={it.appName ?? it.label} iconUrl={it.iconUrl} />
                  ) : (
                    <Icon className="size-4 text-ink-3" aria-hidden />
                  )}
                  <span className="min-w-0 flex-1 truncate" title={it.label}>
                    {it.label}
                  </span>
                  {it.kind === "integration" && <span className="text-micro text-ink-3">{t("系统集成")}</span>}
                  {it.archived && <span className="text-micro text-ink-3">{t("已归档")}</span>}
                  {it.hint && (
                    <kbd aria-hidden className="font-sans text-caption text-ink-3">
                      {it.hint}
                    </kbd>
                  )}
                </div>
              </div>
            );
          })}
          {searchingSessions && <p className="m-0 px-2 py-1.5 text-caption text-ink-3">{t("正在搜索会话…")}</p>}
          {failed && <p className="m-0 px-2 py-1.5 text-caption text-err-fg">{t("会话搜索失败，请稍后重试")}</p>}
          {!items.length && !!query && !searchingSessions && !failed && <p className="m-0 px-2 py-6 text-center text-ui text-ink-3">{t("没有匹配「{q}」的结果", { q: query })}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
