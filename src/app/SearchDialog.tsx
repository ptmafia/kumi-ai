import { useMemo, useState } from "react";
import { Blocks, FileText, MessageSquare, Settings } from "lucide-react";
import type { Bootstrap } from "../../shared/types";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { AgentAvatar } from "@/components/AgentAvatar";
import { SearchInput } from "@/components/SearchInput";
import { searchEverything } from "./search";
import { go } from "./useRoute";
import type { Route } from "./routes";
import { t } from "@/lib/i18n";
import { sessionDisplayName } from "./sessions";

export function SearchDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: Bootstrap }) {
  const [q, setQ] = useState("");
  const role = data.workspace.role;
  const result = useMemo(() => searchEverything(data, q, { role }), [data, q, role]);
  const pick = (r: Route) => {
    onClose();
    setQ("");
    go(r);
  };
  // 回车打开第一条：页面与设置项排在最前（走查 K-06：搜「模型」回车就到「设置 → 模型连接」）
  const first: Route | null = result.pages[0]
    ? result.pages[0].route
    : result.sessions[0]
    ? { name: "chat", sessionId: result.sessions[0].id }
    : result.agents[0]
      ? { name: "home", agentId: result.agents[0].id }
      : null;
  const row =
    "flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-ui text-ink outline-none hover:bg-hover focus-visible:bg-hover";
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v) return;
        setQ("");
        onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="top-[18vh] w-[min(560px,calc(100vw-32px))] translate-y-0 gap-2 p-2">
        <DialogTitle className="sr-only">{t("搜索")}</DialogTitle>
        <DialogDescription className="sr-only">{t("搜索会话、Agent、页面与设置")}</DialogDescription>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (first) pick(first);
          }}
        >
          <SearchInput value={q} onChange={setQ} placeholder={t("搜索会话、Agent、页面与设置…")} autoFocus />
        </form>
        <div className="max-h-[50vh] overflow-y-auto px-1 pb-1">
          {result.pages.length > 0 && <p className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">{t("页面与设置")}</p>}
          {result.pages.map((p) => {
            const Icon = p.kind === "setting" ? Settings : p.kind === "integration" ? Blocks : FileText;
            return (
              <button key={p.key} type="button" className={row} onClick={() => pick(p.route)}>
                <Icon className="size-4 text-ink-3" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                {p.kind === "integration" && <span className="text-micro text-ink-3">{t("系统集成")}</span>}
              </button>
            );
          })}
          {result.sessions.length > 0 && <p className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">{q.trim() ? t("会话") : t("最近会话")}</p>}
          {result.sessions.map((s) => (
            <button key={s.id} type="button" className={row} onClick={() => pick({ name: "chat", sessionId: s.id })}>
              <MessageSquare className="size-4 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{sessionDisplayName(s)}</span>
              {!!s.archived && <span className="text-micro text-ink-3">{t("已归档")}</span>}
            </button>
          ))}
          {result.agents.length > 0 && <p className="m-0 px-2 pt-2 pb-1 text-micro text-ink-3">{t("Agent · 开始新会话")}</p>}
          {result.agents.map((a) => (
            <button key={a.id} type="button" className={row} onClick={() => pick({ name: "home", agentId: a.id })}>
              <AgentAvatar color={(a.data as any)?.color} size="xs" />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
            </button>
          ))}
          {!result.sessions.length && !result.agents.length && !result.pages.length && (
            <p className="m-0 px-2 py-6 text-center text-ui text-ink-3">{t("没有匹配「{q}」的结果", { q: q.trim() })}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
