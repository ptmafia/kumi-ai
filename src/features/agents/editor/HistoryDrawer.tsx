import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, History, RotateCcw } from "lucide-react";
import { api, post } from "@/api";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToolLabeler } from "@/features/conversation/useToolLabeler";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AgentDraft } from "../model";
import { describeMissing, diffAgent, draftFromVersion, missingReferences, versionSummary, type AgentVersion } from "../versions";

type Pending = { kind: "rollback" | "load"; version: AgentVersion };

/**
 * 历史版本抽屉（spec §9.6）：GET /resources/:id/versions；展开一行看这个版本与当前版本的字段差异。
 * 回滚只给可编辑的用户，需要确认；有未保存的更改时，确认框写明会先放弃。
 * 版本引用了已删除的资源时不给回滚，改为"载入到编辑器"（裁定 M2-4）。查看者能看、不能回滚（版本接口不检查角色，spec §21）。
 */
export function HistoryDrawer({
  open,
  onClose,
  agent,
  resources,
  canEdit,
  dirty,
  onRolledBack,
  onLoad,
}: {
  open: boolean;
  onClose: () => void;
  agent: Resource<AgentConfig>;
  resources: Resource[];
  canEdit: boolean;
  dirty: boolean;
  onRolledBack: (rolled: Resource<AgentConfig>) => void;
  onLoad: (draft: AgentDraft, version: number) => void;
}) {
  const [versions, setVersions] = useState<AgentVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // 关闭动画期间 pending 已经是 null，标题要继续显示刚才那个版本号
  const last = useRef<Pending | null>(null);
  if (pending) last.current = pending;
  const shown = pending ?? last.current;
  const label = useToolLabeler(resources);

  const load = useCallback(async () => {
    setError(null);
    try {
      setVersions(await api<AgentVersion[]>(`/resources/${agent.id}/versions`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [agent.id]);
  // 打开时读取；打开期间 Agent 又保存了（updatedAt 变了）就重读
  useEffect(() => {
    if (open) void load();
  }, [open, load, agent.updatedAt]);

  const loadVersion = (v: AgentVersion) => {
    onLoad(draftFromVersion(v, resources), v.version);
    onClose();
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        eyebrow={t("历史版本")}
        title={agent.name}
        description={t("每次保存时，保存前的配置会存为一个版本；在会话里勾选「以后自动允许」、回滚也各算一次。最多保留 20 个版本。")}
      >
        <p className="mt-0 mb-3 text-caption text-ink-3">{t("当前 · 保存于 {time}", { time: formatTime(agent.updatedAt) })}</p>
        {error ? (
          <div role="alert" className="flex items-center gap-3 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
            <span className="min-w-0 flex-1">{t("读取历史版本失败：{message}", { message: error })}</span>
            <Button variant="secondary" size="sm" onClick={() => void load()}>
              {t("重试")}
            </Button>
          </div>
        ) : !versions ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : versions.length === 0 ? (
          <EmptyState compact icon={History} title={t("还没有历史版本")} description={t("下一次保存时，当前配置会存为第一个版本。")} />
        ) : (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {versions.map((v) => {
              const changes = diffAgent(v, agent, resources, label);
              const missing = missingReferences(v.data, resources);
              const isOpen = expanded === v.version;
              return (
                <li key={v.id} className="rounded-lg border border-border-soft bg-surface">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : v.version)}
                    className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:shadow-focus"
                  >
                    <span className="font-mono text-ui font-semibold text-ink">{`v${v.version}`}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-caption text-ink-3">{t("存档于 {time}", { time: formatTime(v.createdAt) })}</span>
                      <span className="block text-ui text-ink-2">{versionSummary(changes)}</span>
                    </span>
                    <ChevronDown aria-hidden className={cn("mt-0.5 size-4 text-ink-3 transition-transform duration-120", isOpen && "rotate-180")} />
                  </button>
                  {isOpen && (
                    <div className="flex flex-col gap-3 border-t border-divider px-3 py-3">
                      {changes.length > 0 && (
                        <table className="w-full border-collapse text-caption">
                          <thead>
                            <tr className="text-left text-ink-3">
                              <th scope="col" className="w-24 pb-1 font-normal">{t("字段")}</th>
                              <th scope="col" className="pb-1 font-normal">{t("这个版本")}</th>
                              <th scope="col" className="pb-1 font-normal">{t("当前")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {changes.map((c) => (
                              <tr key={c.key} className="align-top">
                                <td className="py-1 pr-2 text-ink-2">{c.label}</td>
                                <td className="py-1 pr-2 break-words text-ink">{c.before}</td>
                                <td className="py-1 break-words text-ink">{c.after}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {missing.length > 0 && (
                        <p className="m-0 text-caption text-warn-fg">{t("这个版本引用的 {items}已被删除，不能直接回滚。可以把其余配置载入编辑器，检查后再保存。", { items: describeMissing(missing) })}</p>
                      )}
                      {canEdit && (
                        <div className="flex gap-2">
                          {missing.length === 0 ? (
                            <Button size="sm" variant="secondary" onClick={() => setPending({ kind: "rollback", version: v })}>
                              <RotateCcw />
                              {t("回滚到此版本")}
                            </Button>
                          ) : (
                            <Button size="sm" variant="secondary" onClick={() => (dirty ? setPending({ kind: "load", version: v }) : loadVersion(v))}>
                              {t("载入到编辑器")}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </Drawer>
      <ConfirmDialog
        open={pending?.kind === "rollback"}
        onClose={() => setPending(null)}
        title={t("回滚到 v{version}？", { version: shown?.version.version ?? "" })}
        description={
          dirty
            ? t("你还有未保存的更改，回滚会先放弃它们。当前配置会先存为一个新版本，然后恢复成这个版本的全部内容，包括名称和免审批白名单。")
            : t("当前配置会先存为一个新版本，然后恢复成这个版本的全部内容，包括名称和免审批白名单。")
        }
        confirmLabel={dirty ? t("放弃更改并回滚") : t("回滚")}
        tone="primary"
        errorPrefix={t("回滚失败：")}
        successMessage={t("已回滚到 v{version}", { version: shown?.version.version ?? "" })}
        onConfirm={async () => {
          const v = pending!.version;
          const rolled = await post<Resource<AgentConfig>>(`/resources/${agent.id}/rollback`, { version: v.version });
          onRolledBack(rolled);
          await load();
        }}
      />
      <ConfirmDialog
        open={pending?.kind === "load"}
        onClose={() => setPending(null)}
        title={t("载入 v{version} 到编辑器？", { version: shown?.version.version ?? "" })}
        description={t("你还有未保存的更改，载入会先放弃它们。载入后检查一下，点「保存」才会生效。")}
        confirmLabel={t("放弃更改并载入")}
        onConfirm={async () => loadVersion(pending!.version)}
      />
    </>
  );
}
