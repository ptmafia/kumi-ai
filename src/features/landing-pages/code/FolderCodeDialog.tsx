import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Code2, Loader2, Plus, Tag } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import type { AffectedPages, FolderCodeView } from "../../../../shared/landing-pages/api.ts";
import { folderCode, redeployFolderCode, saveFolderCode } from "./api";
import { applyLine, displayName, moveItem, newSnippet, snippetIssue, type CodeSnippet } from "./model";
import { RedeployNotice } from "./RedeployNotice";
import { SnippetForm } from "./SnippetForm";
import { SnippetList } from "./SnippetList";
import { PtengineTagRow } from "./PtengineTagRow";
import { useCodeList } from "./useCodeList";

type ApiErr = Error & { code?: string; details?: Record<string, unknown> };
const silent = () => Object.assign(new Error("cancelled"), { silent: true });

/** 能加哪几类（顶部「添加」菜单与空状态共用一份） */
export const snippetTypeOptions = () => [
  { type: "gtm" as const, icon: Tag, label: t("添加 GTM 容器"), desc: t("填一个容器 ID，代码由系统生成") },
  { type: "custom" as const, icon: Code2, label: t("添加自定义代码"), desc: t("粘贴一段代码，可选注入位置") },
];

/** 受影响的别人的页面（确认框与删除确认里列出；看不到的只给个数） */
export function AffectedList({ affected }: { affected: AffectedPages }) {
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="m-0 flex max-h-40 list-none flex-col gap-0.5 overflow-y-auto p-0 text-caption text-ink-2" data-code-affected>
        {affected.others.map((p) => (
          <li key={p.id} className="truncate">
            {p.ownerName ? t("「{name}」（{owner}）", { name: p.name, owner: p.ownerName }) : t("「{name}」", { name: p.name })}
          </li>
        ))}
      </ul>
      {affected.othersMore > 0 && <p className="m-0 text-caption text-ink-3">{t("还有 {n} 个", { n: affected.othersMore })}</p>}
      {affected.othersHidden > 0 && <p className="m-0 text-caption text-ink-3">{t("另有 {n} 个你看不到的页面", { n: affected.othersHidden })}</p>}
    </div>
  );
}

/**
 * 文件夹的「代码标签设置」（设计 §7「代码继承」、§10-4；照 Ptengine folder-scripts）。菜单项与标题同名。
 * - 每个动作各自立即保存（添加 / 编辑、启停、删除、拖动顺序），没有「最后统一保存」；乐观更新、失败只撤回那一个动作、写串行（useCodeList）。
 * - 编辑一条在同一个对话框里切到表单（不叠第二层）：Esc / 取消回到列表（新加的丢掉，已有的不改），保存先校验再落库，成功才回列表。
 * - 会影响别人已发布的页面：服务端 409 folder_code_confirm → 列出页面请用户确认，确认后这次打开期间不再问。别处改过：换成最新的再来。
 * - 改了即时生效：托管页当场就是新代码；发布在外的页面后台重新部署，进度与结果（全部 / 部分 / 截断给「继续」/ 失败给「重试」）在顶部，可以关掉、稍后回来看。
 */
export function FolderCodeDialog({ folder, onClose }: { folder: { id: string; name: string } | null; /** changed：这次打开期间存过（资产库据此刷新文件夹那一行的「N 个代码标签」） */ onClose: (changed: boolean) => void }) {
  const [view, setView] = useState<FolderCodeView | null>(null);
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState<{ draft: CodeSnippet; isNew: boolean } | null>(null);
  const [errorNonce, setErrorNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ affected: AffectedPages; resolve: (ok: boolean) => void } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const shaRef = useRef("");
  const confirmedRef = useRef(false);
  const folderRef = useRef(folder);
  folderRef.current = folder;
  /** 最近一次保存回来的结果（提示「线上怎么样了」读它：state 要等下一次渲染才是新的） */
  const savedRef = useRef<FolderCodeView | null>(null);
  const changedRef = useRef(false);

  const ask = useCallback((affected: AffectedPages) => new Promise<boolean>((resolve) => setAsking({ affected, resolve })), []);
  const list = useCodeList({
    persist: async (next) => {
      const f = folderRef.current;
      if (!f) throw silent();
      for (;;) {
        try {
          const r = await saveFolderCode(f.id, { snippets: next, baseSha: shaRef.current, ...(confirmedRef.current ? { confirmed: true } : {}) });
          if (folderRef.current?.id !== f.id) throw silent();
          shaRef.current = r.sha;
          savedRef.current = r;
          if (r.changed) changedRef.current = true;
          setView(r);
          return r.snippets;
        } catch (e) {
          const err = e as ApiErr;
          if (err.code === "folder_code_confirm" && err.details?.affected) {
            if (!(await ask(err.details.affected as AffectedPages))) throw silent();
            confirmedRef.current = true;
            continue;
          }
          if (err.code === "folder_code_stale" && err.details) {
            shaRef.current = String(err.details.sha ?? "");
            list.setPersisted((err.details.snippets as CodeSnippet[]) ?? []);
            toast.warning(t("这个文件夹的代码在别处改过了，已换成最新的，请再操作一次"));
            throw silent();
          }
          throw e;
        }
      }
    },
    onError: (e) => toast.error(t("没有保存：{error}", { error: (e as Error).message || t("保存失败") })),
  });

  const load = useCallback(async () => {
    const f = folderRef.current;
    if (!f) return;
    setState("loading");
    try {
      const v = await folderCode(f.id);
      if (folderRef.current?.id !== f.id) return;
      shaRef.current = v.sha;
      setView(v);
      list.reset(v.snippets);
      setState("ready");
    } catch (e) {
      setLoadError((e as Error).message);
      setState("error");
    }
    // list.reset 稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // 换了文件夹：模式与临时态一起洗掉（组件不卸载，没清掉的会原样跨到下一个文件夹）
    setEditing(null);
    setErrorNonce(0);
    setDeleting(null);
    confirmedRef.current = false;
    changedRef.current = false;
    setView(null);
    if (folder) void load();
  }, [folder?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  // 后台重新部署在跑：每 2 秒看一次进度（只更新进度，不动列表）；跑完在这里报一句
  const pending = view?.redeploy?.status === "queued" || view?.redeploy?.status === "running";
  const folderId = folder?.id ?? null;
  useEffect(() => {
    if (!folderId || !pending) return;
    const seq = view?.redeploy?.seq;
    const timer = setInterval(() => {
      void folderCode(folderId)
        .then((v) => {
          if (folderRef.current?.id !== folderId) return;
          setView((cur) => (cur ? { ...cur, redeploy: v.redeploy, affected: v.affected } : v));
          const r = v.redeploy;
          if (r && r.seq === seq && r.status !== "queued" && r.status !== "running") {
            const line = applyLine(null, r);
            if (r.status === "done") toast.success(line);
            else toast.warning(line);
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [folderId, pending, view?.redeploy?.seq]);

  const canEdit = !!view?.canEdit;
  const entries = list.entries;

  const after = async (ok: boolean, lead: string) => {
    if (!ok) return;
    // 结果用这一次保存回来的状态（托管页当场生效；发布在外的排上了后台重新部署）
    const r = savedRef.current?.redeploy ?? null;
    const line = applyLine(lead, r);
    if (r?.status === "failed") toast.warning(line);
    else toast.success(line);
  };

  const toggle = (id: string, enabled: boolean) => {
    const s = entries.find((e) => e.id === id);
    if (!s) return;
    const name = displayName(s);
    void list.commit((l) => l.map((e) => (e.id === id ? { ...e, enabled } : e))).then((ok) => after(ok, enabled ? t("已启用「{name}」", { name }) : t("已停用「{name}」", { name })));
  };
  const move = (from: number, to: number) => {
    const id = entries[from]?.id;
    if (!id) return;
    void list
      .commit((l) => {
        const f = l.findIndex((e) => e.id === id);
        return f < 0 ? l : moveItem(l, f, Math.min(to, l.length - 1));
      })
      .then((ok) => after(ok, t("顺序已保存")));
  };
  const open = (id: string) => {
    const s = entries.find((e) => e.id === id);
    if (s) (setEditing({ draft: { ...s }, isNew: false }), setErrorNonce(0));
  };
  const add = (type: "gtm" | "custom") => (setEditing({ draft: newSnippet(type), isNew: true }), setErrorNonce(0));
  const saveEditing = async () => {
    if (!editing) return;
    const d = editing.draft;
    if (snippetIssue(d)) {
      setErrorNonce((n) => n + 1);
      return;
    }
    setSaving(true);
    const name = displayName(d);
    const ok = await list.commit((l) => (editing.isNew ? [...l, d] : l.some((e) => e.id === d.id) ? l.map((e) => (e.id === d.id ? d : e)) : [...l, d]), false);
    setSaving(false);
    if (!ok) return;
    setEditing(null);
    await after(true, editing.isNew ? t("已添加「{name}」", { name }) : t("已保存「{name}」", { name }));
  };

  const others = view ? view.affected.others.length + view.affected.othersMore + view.affected.othersHidden : 0;
  const deletingEntry = deleting ? entries.find((e) => e.id === deleting) : null;
  const title = editing ? (editing.draft.type === "gtm" ? t("GTM 容器") : t("自定义代码")) : folder ? t("代码标签设置 — {folder}", { folder: folder.name }) : t("代码标签设置");

  return (
    <>
      <Dialog open={!!folder} onOpenChange={(v) => !v && onClose(changedRef.current)}>
        <DialogContent
          size="lg"
          closeLabel={t("关闭")}
          // 编辑表单里装着正在打的代码：点外面不关（误触代价大）；Esc 回到列表而不是关掉整个对话框
          onInteractOutside={(e) => editing && e.preventDefault()}
          onEscapeKeyDown={(e) => {
            if (editing && !saving) {
              e.preventDefault();
              setEditing(null);
            }
          }}
          data-folder-code
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-1.5">
              {editing && (
                <Button variant="ghost" size="icon-sm" className="-ml-1.5" onClick={() => !saving && setEditing(null)} aria-label={t("返回列表")} data-code-back>
                  <ArrowLeft />
                </Button>
              )}
              <span className="min-w-0 truncate">{title}</span>
            </DialogTitle>
            {!editing && <DialogDescription>{t("放在文件夹上的代码会注入这个文件夹（含子文件夹）里的所有落地页；改了以后已发布的页面立即生效，不用重新发布。单页可以在编辑器的「代码」里停用继承来的某条。")}</DialogDescription>}
          </DialogHeader>
          <DialogBody>
            {state === "loading" ? (
              <p className="m-0 flex items-center gap-2 py-6 text-ui text-ink-3">
                <Loader2 aria-hidden className="size-4 animate-spin" />
                {t("正在加载…")}
              </p>
            ) : state === "error" ? (
              <div className="flex flex-col items-start gap-2 py-4">
                <p role="alert" className="m-0 text-ui text-err-fg">
                  {t("加载失败：{error}", { error: loadError })}
                </p>
                <Button variant="secondary" size="sm" onClick={() => void load()}>
                  {t("重试")}
                </Button>
              </div>
            ) : editing ? (
              <SnippetForm value={editing.draft} readOnly={!canEdit || saving || !!editing.draft.managed} issue={snippetIssue(editing.draft)} errorNonce={errorNonce} onChange={(patch) => setEditing((x) => (x ? { ...x, draft: { ...x.draft, ...patch } } : x))} />
            ) : (
              <div className="flex flex-col gap-3">
                {view && (
                  <RedeployNotice
                    state={view.redeploy}
                    busy={retrying}
                    canEdit={canEdit}
                    onRetry={async (mode) => {
                      setRetrying(true);
                      try {
                        const r = await redeployFolderCode(view.folder.id, mode);
                        setView((v) => (v ? { ...v, redeploy: r } : v));
                      } catch (e) {
                        toast.error((e as Error).message);
                      } finally {
                        setRetrying(false);
                      }
                    }}
                  />
                )}
                {view && view.affected.total > 0 && (
                  <p className="m-0 text-caption text-ink-3" data-code-affected-line>
                    {others ? t("这个文件夹里有 {n} 个已发布的页面会立即用上改动，其中 {m} 个是别人的。", { n: view.affected.total, m: others }) : t("这个文件夹里有 {n} 个已发布的页面会立即用上改动。", { n: view.affected.total })}
                  </p>
                )}
                {!canEdit && <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("你可以查看，但不能修改：需要对这个文件夹有编辑权限，并且是工作空间的编辑者或所有者。")}</p>}
                {entries.length === 0 ? (
                  canEdit ? (
                    <div className="grid gap-2 sm:grid-cols-2" data-code-empty>
                      {snippetTypeOptions().map((o) => (
                        <button
                          key={o.type}
                          type="button"
                          onClick={() => add(o.type)}
                          className="flex items-start gap-2.5 rounded-lg border border-border-soft bg-surface p-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
                          data-code-add={o.type}
                        >
                          <o.icon aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-2" />
                          <span className="flex flex-col gap-0.5">
                            <span className="text-ui font-medium text-ink">{o.label}</span>
                            <span className="text-caption text-ink-3">{o.desc}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="m-0 py-4 text-ui text-ink-3">{t("这个文件夹上还没有代码标签。")}</p>
                  )
                ) : (
                  <div className="flex flex-col gap-2">
                    {canEdit && (
                      <div className="flex items-center justify-between gap-2">
                        <p className="m-0 text-caption text-ink-3">{t("顺序就是执行顺序：同一位置里靠前的先执行。拖动把手调整。")}</p>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="secondary" size="sm" data-code-add-menu>
                              <Plus />
                              {t("添加代码标签")}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-[280px]">
                            {snippetTypeOptions().map((o) => (
                              <DropdownMenuItem key={o.type} className="items-start gap-2" onSelect={() => add(o.type)} data-code-add={o.type}>
                                <o.icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                                <span className="flex flex-col gap-0.5">
                                  <span className="text-ui">{o.label}</span>
                                  <span className="text-micro text-ink-3">{o.desc}</span>
                                </span>
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    )}
                    {/* 只读：发到绑了 Ptengine 档案的域名时自动带上追踪代码（不用在文件夹里加） */}
                    <PtengineTagRow folder codes={[]} />
                    <SnippetList entries={entries} canEdit={canEdit} onOpen={open} onToggle={toggle} onDelete={setDeleting} onMove={move} />
                  </div>
                )}
              </div>
            )}
          </DialogBody>
          {editing && (
            <DialogFooter>
              <Button variant="secondary" disabled={saving} onClick={() => setEditing(null)} data-code-cancel>
                {canEdit && !editing.draft.managed ? t("取消") : t("返回")}
              </Button>
              {canEdit && !editing.draft.managed && (
                <Button disabled={saving} onClick={() => void saveEditing()} data-code-save>
                  {saving && <Loader2 className="animate-spin" />}
                  {view && view.affected.total > 0 ? t("保存并更新") : t("保存")}
                </Button>
              )}
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deletingEntry}
        onClose={() => setDeleting(null)}
        title={t("删除「{name}」？", { name: deletingEntry ? displayName(deletingEntry) : "" })}
        description={
          <div className="flex flex-col gap-2">
            <p className="m-0">{t("删除后立即生效：这条代码不再注入这个文件夹（含子文件夹）里的页面，已发布的页面马上更新，不用重新发布。")}</p>
            {view && others > 0 && !confirmedRef.current && (
              <>
                <p className="m-0">{t("会改动这些别人已发布的页面：")}</p>
                <AffectedList affected={view.affected} />
              </>
            )}
          </div>
        }
        confirmLabel={view && view.affected.total > 0 ? t("删除并更新") : t("删除")}
        onConfirm={async () => {
          const s = deletingEntry!;
          // 删除确认里已经列出了受影响的别人的页面：这一下算确认过
          if (others > 0) confirmedRef.current = true;
          const ok = await list.commit((l) => l.filter((e) => e.id !== s.id), false);
          await after(ok, t("已删除「{name}」", { name: displayName(s) }));
        }}
      />
      <ConfirmDialog
        open={!!asking}
        onClose={() => {
          asking?.resolve(false);
          setAsking(null);
        }}
        tone="primary"
        title={t("会改动别人已发布的页面")}
        description={
          asking ? (
            <div className="flex flex-col gap-2">
              <p className="m-0">{t("这个文件夹里有别人已发布的页面，保存后它们会立即用上改动（不用重新发布）：")}</p>
              <AffectedList affected={asking.affected} />
            </div>
          ) : (
            ""
          )
        }
        confirmLabel={t("仍然保存")}
        onConfirm={async () => {
          asking?.resolve(true);
          setAsking(null);
        }}
      />
    </>
  );
}
