import { useCallback, useEffect, useRef, useState } from "react";
import { FolderOpen, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { emitModuleEdited, broadcastModuleEdited, onModuleEdited } from "@/features/modules/moduleEvents";
import type { PageCodeView } from "../../../../shared/landing-pages/api.ts";
import { pageCode, savePageCode } from "./api";
import { snippetTypeOptions } from "./FolderCodeDialog";
import { applyLine, displayName, identityOf, moveItem, newSnippet, snippetIssue, typeLabel, type CodeSnippet, type RedeployState } from "./model";
import { SnippetForm } from "./SnippetForm";
import { SnippetList } from "./SnippetList";
import { useCodeList } from "./useCodeList";
import { PtengineTagRow } from "./PtengineTagRow";
import { useDomainList } from "@/features/domains/DomainList";

/**
 * 编辑器左栏「代码」里的代码标签（设计 §7）：上面只读列出从文件夹继承来的（来自哪个文件夹）+ 逐条「本页启用」开关（关掉 = 本页停用，
 * 列表里照样留着、能再打开）；下面是这一页自己的代码标签（与文件夹同一种模型）。编辑一条在对话框里改（左栏太窄）。
 * 改了即时生效：已发布的页面当场更新（不用重新发布）；还没发布的页面发布时带上。每个动作立即保存、写串行、失败只撤回那一个。
 * 保存让修订号 +1（与 SEO 设置同一种「草稿以外的设置改动」）：发给打开着的编辑器接上修订号，草稿保存不会因此冲突。
 */
export function PageCodeSection({ pageId, locked, domainId }: { pageId: string; locked: boolean; /** 页面记着的客户域名（Ptengine 追踪代码那一行） */ domainId?: string | null }) {
  const [view, setView] = useState<PageCodeView | null>(null);
  const [state, setState] = useState<"loading" | "error" | "ready">("loading");
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState<{ draft: CodeSnippet; isNew: boolean } | null>(null);
  const [errorNonce, setErrorNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  /** 「本页停用」的乐观值：id → 是否停用（服务端回来的值是基线） */
  const [offLocal, setOffLocal] = useState<Record<string, boolean>>({});
  const disableChain = useRef<Promise<unknown>>(Promise.resolve());
  const lastApply = useRef<RedeployState | null>(null);
  /** 读到的那份代码的指纹：每次保存带上（别处改过就 409 code_stale，换成最新的再来） */
  const hashRef = useRef("");

  /** 存好了：编辑器接上新的修订号（草稿没变）；本标签页与别的标签页都发 */
  const announceRev = (rev: number) => {
    const e = { assetId: pageId, module: "landing_page" as const, rev, baseRev: rev - 1, label: "", settingsOnly: true, code: true, fromCodePanel: true };
    emitModuleEdited(e);
    broadcastModuleEdited(e);
  };
  const report = (lead: string, apply: RedeployState | null, published: boolean) => {
    if (!published) return toast.success(t("{lead}，页面发布后生效", { lead }));
    const line = applyLine(lead, apply);
    if (apply?.status === "failed") toast.warning(line, apply.error ? { description: apply.error } : undefined);
    else toast.success(line);
  };

  const list = useCodeList({
    persist: async (next) => {
      let r: Awaited<ReturnType<typeof savePageCode>>;
      try {
        r = await savePageCode(pageId, { snippets: next, baseHash: hashRef.current });
      } catch (e) {
        if ((e as { code?: string }).code === "code_stale") {
          toast.warning(t("这一页的代码在别处改过了，已换成最新的，请再操作一次"));
          void load();
          throw Object.assign(new Error("stale"), { silent: true });
        }
        throw e;
      }
      hashRef.current = r.hash;
      lastApply.current = r.apply;
      setView(r);
      announceRev(r.rev);
      return r.snippets;
    },
    onError: (e) => toast.error(t("没有保存：{error}", { error: (e as Error).message || t("保存失败") })),
  });

  const load = useCallback(async () => {
    try {
      const v = await pageCode(pageId);
      hashRef.current = v.hash;
      setView(v);
      setOffLocal({});
      list.reset(v.snippets);
      setState("ready");
    } catch (e) {
      setLoadError((e as Error).message);
      setState("error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);
  useEffect(() => {
    setState("loading");
    void load();
  }, [load]);
  // AI 改了代码（module_edit { code }）、或别的标签页改了：重新读（自己发的不算）
  useEffect(() => onModuleEdited(pageId, (e) => void ((e as { code?: boolean; fromCodePanel?: boolean }).code && !(e as { fromCodePanel?: boolean }).fromCodePanel && load())), [pageId, load]);

  const canEdit = !!view?.canEdit && !locked;
  const published = !!view?.published;
  const entries = list.entries;

  const after = (ok: boolean, lead: string) => ok && report(lead, lastApply.current, published);
  const toggle = (id: string, enabled: boolean) => {
    const s = entries.find((e) => e.id === id);
    if (!s) return;
    const name = displayName(s);
    void list.commit((l) => l.map((e) => (e.id === id ? { ...e, enabled } : e))).then((ok) => after(ok, enabled ? t("已启用「{name}」", { name }) : t("已停用「{name}」", { name })));
  };
  const move = (from: number, to: number) => {
    const id = entries[from]?.id;
    if (!id)
      return;
    void list
      .commit((l) => {
        const f = l.findIndex((e) => e.id === id);
        return f < 0 ? l : moveItem(l, f, Math.min(to, l.length - 1));
      })
      .then((ok) => after(ok, t("顺序已保存")));
  };
  const saveEditing = async () => {
    if (!editing) return;
    const d = editing.draft;
    if (snippetIssue(d)) return setErrorNonce((n) => n + 1);
    setSaving(true);
    const ok = await list.commit((l) => (l.some((e) => e.id === d.id) ? l.map((e) => (e.id === d.id ? d : e)) : [...l, d]), false);
    setSaving(false);
    if (!ok) return;
    setEditing(null);
    after(true, editing.isNew ? t("已添加「{name}」", { name: displayName(d) }) : t("已保存「{name}」", { name: displayName(d) }));
  };

  /** 本页停用 / 启用继承来的一条：乐观、串行，每次以服务端最新的名单为底（不拿旧数组覆盖别处刚切过的） */
  const setInherited = (id: string, name: string, enabled: boolean) => {
    setOffLocal((m) => ({ ...m, [id]: !enabled }));
    const run = async () => {
      const cur = await pageCode(pageId);
      const off = new Set(cur.disabledInherited);
      if (enabled) off.delete(id);
      else off.add(id);
      const r = await savePageCode(pageId, { disabledInherited: [...off], baseHash: cur.hash });
      hashRef.current = r.hash;
      setView(r);
      announceRev(r.rev);
      setOffLocal((m) => {
        const n = { ...m };
        delete n[id];
        return n;
      });
      report(enabled ? t("已在本页启用「{name}」", { name }) : t("已在本页停用「{name}」", { name }), r.apply, r.published);
    };
    const op = disableChain.current.then(run, run);
    disableChain.current = op.catch(() => undefined);
    void op.catch((e) => {
      setOffLocal((m) => ({ ...m, [id]: enabled }));
      toast.error(t("没有保存：{error}", { error: (e as Error).message || t("保存失败") }));
    });
  };

  if (state === "loading")
    return (
      <p className="m-0 flex items-center gap-2 px-3 py-3 text-caption text-ink-3">
        <Loader2 aria-hidden className="size-3.5 animate-spin" />
        {t("正在加载…")}
      </p>
    );
  if (state === "error" || !view)
    return (
      <div className="flex flex-col items-start gap-2 px-3 py-3">
        <p role="alert" className="m-0 text-caption text-err-fg">
          {t("加载失败：{error}", { error: loadError })}
        </p>
        <Button variant="secondary" size="sm" onClick={() => (setState("loading"), void load())}>
          {t("重试")}
        </Button>
      </div>
    );

  const deletingEntry = deleting ? entries.find((e) => e.id === deleting) : null;
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-page-code>
      <p className="m-0 text-micro text-ink-3">{published ? t("跟踪代码、像素、聊天插件等放在这里。页面已发布：改了立即对线上生效，不用重新发布。") : t("跟踪代码、像素、聊天插件等放在这里，页面发布后带上。编辑器和预览里不执行。")}</p>

      {/* 页面在 Kumi 托管地址（/s/）上：页面跑在沙箱（不透明源）里，代码标签读写不了 Cookie；发到客户域名后不显示 */}
      {view.address.kumi && <KumiHostCookieNote url={view.address.url} />}

      {/* 页面发在绑了档案的客户域名上：发布时自动带上档案的追踪代码（只读一行，不用在这里加） */}
      <PtengineTagRow domainId={domainId} codes={[...entries, ...view.inherited].map((x) => (x as { code?: string }).code ?? "")} />

      <section className="flex flex-col gap-1.5" aria-labelledby="lp-code-inherited">
        <h3 id="lp-code-inherited" className="m-0 text-caption font-medium text-ink-2">
          {t("继承自文件夹")}
        </h3>
        {view.inherited.length === 0 ? (
          <p className="m-0 text-micro text-ink-3">{t("这一页没有从文件夹继承代码。在资产库里给文件夹设「代码标签设置」，里面的页面都会带上。")}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col rounded-md border border-border-soft p-0" data-lp-inherited>
            {view.inherited.map((s) => {
              const off = offLocal[s.id] ?? s.disabledOnPage;
              const name = displayName(s);
              return (
                <li key={s.id} className="flex items-start gap-2 border-b border-divider px-2.5 py-2 last:border-b-0" data-lp-inherited-row={s.id} data-state={!s.enabled ? "folder-off" : off ? "page-off" : "on"}>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {/* 第一行：名字（整行给名字，不和徽标抢宽度）；两种停用分开说：本页停用的划线，文件夹里停用的不划线、只淡显 */}
                    <span className={cn("min-w-0 truncate text-caption text-ink", !s.enabled && "text-ink-3", s.enabled && off && "text-ink-3 line-through")} title={s.hidden ? undefined : s.type === "gtm" ? s.containerId : s.code}>
                      {s.hidden ? t("上级文件夹里的代码") : name}
                    </span>
                    {(!s.enabled || off) && (
                      <Badge variant={!s.enabled ? "outline" : "neutral"} className="text-micro" data-lp-inherited-badge={!s.enabled ? "folder-off" : "page-off"}>
                        {!s.enabled ? t("文件夹里已停用") : t("本页停用")}
                      </Badge>
                    )}
                    <span className="flex min-w-0 items-center gap-1 text-micro text-ink-3">
                      <FolderOpen aria-hidden className="size-3 shrink-0" />
                      <span className="truncate">{s.folderName ? t("来自「{name}」", { name: s.folderName }) : t("来自上级文件夹")}</span>
                    </span>
                    {s.hidden ? <span className="text-micro text-ink-3">{t("你没有这个文件夹的查看权限，看不到名字和代码")}</span> : <span className="truncate text-micro text-ink-3">{`${typeLabel(s)} · ${identityOf(s)}`}</span>}
                  </div>
                  {/* 开 = 本页用它；关 = 本页停用（停用了也留在列表里，随时能再打开）。文件夹里停用的：开关禁用，悬停 / 聚焦说明原因 */}
                  {s.enabled ? (
                    <Switch checked={!off} disabled={!canEdit} onCheckedChange={(v) => setInherited(s.id, name, v)} aria-label={t("在本页启用「{name}」", { name })} data-lp-inherited-toggle />
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span tabIndex={0} className="relative hit-area inline-flex rounded-full outline-none focus-visible:shadow-focus" aria-label={t("在文件夹的代码标签设置里停用了")}>
                          <Switch checked={false} disabled aria-hidden tabIndex={-1} data-lp-inherited-toggle />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>{t("在文件夹的代码标签设置里停用了")}</TooltipContent>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-1.5" aria-labelledby="lp-code-own">
        <div className="flex items-center justify-between gap-2">
          <h3 id="lp-code-own" className="m-0 text-caption font-medium text-ink-2">
            {t("本页代码")}
          </h3>
          {canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" data-lp-code-add>
                  <Plus />
                  {t("添加")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-[260px]">
                {snippetTypeOptions().map((o) => (
                  <DropdownMenuItem key={o.type} className="items-start gap-2" onSelect={() => (setEditing({ draft: newSnippet(o.type), isNew: true }), setErrorNonce(0))} data-code-add={o.type}>
                    <o.icon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-ui">{o.label}</span>
                      <span className="text-micro text-ink-3">{o.desc}</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {entries.length === 0 ? (
          <p className="m-0 text-micro text-ink-3">{t("这一页还没有自己的代码标签。")}</p>
        ) : (
          <SnippetList
            entries={entries}
            canEdit={canEdit}
            compact
            onOpen={(id) => {
              const s = entries.find((e) => e.id === id);
              if (s) (setEditing({ draft: { ...s }, isNew: false }), setErrorNonce(0));
            }}
            onToggle={toggle}
            onDelete={setDeleting}
            onMove={move}
          />
        )}
      </section>

      <Dialog open={!!editing} onOpenChange={(v) => !v && !saving && setEditing(null)}>
        <DialogContent size="lg" closeLabel={t("关闭")} onInteractOutside={(e) => e.preventDefault()} data-lp-code-dialog>
          <DialogHeader>
            <DialogTitle>{editing?.draft.type === "gtm" ? t("GTM 容器") : t("自定义代码")}</DialogTitle>
          </DialogHeader>
          <DialogBody>{editing && <SnippetForm value={editing.draft} readOnly={!canEdit || saving || !!editing.draft.managed} issue={snippetIssue(editing.draft)} errorNonce={errorNonce} onChange={(patch) => setEditing((x) => (x ? { ...x, draft: { ...x.draft, ...patch } } : x))} />}</DialogBody>
          <DialogFooter>
            <Button variant="secondary" disabled={saving} onClick={() => setEditing(null)} data-code-cancel>
              {canEdit && !editing?.draft.managed ? t("取消") : t("关闭")}
            </Button>
            {canEdit && !editing?.draft.managed && (
              <Button disabled={saving} onClick={() => void saveEditing()} data-code-save>
                {saving && <Loader2 className="animate-spin" />}
                {published ? t("保存并更新") : t("保存")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!deletingEntry}
        onClose={() => setDeleting(null)}
        title={t("删除「{name}」？", { name: deletingEntry ? displayName(deletingEntry) : "" })}
        description={published ? t("删除后立即生效：已发布的页面马上更新，不用重新发布。") : t("删除这条代码标签。")}
        confirmLabel={published ? t("删除并更新") : t("删除")}
        onConfirm={async () => {
          const s = deletingEntry!;
          const ok = await list.commit((l) => l.filter((e) => e.id !== s.id), false);
          after(ok, t("已删除「{name}」", { name: displayName(s) }));
        }}
      />
    </div>
  );
}

/** Kumi 托管地址上的一行说明：代码标签读写不了 Cookie（沙箱）；这个 Kumi 能发到客户域名时告诉人发过去就行 */
function KumiHostCookieNote({ url }: { url: string }) {
  const domains = useDomainList(false);
  return (
    <p className="m-0 rounded-md border border-warn-border bg-warn-surface px-2.5 py-2 text-micro text-warn-fg" title={url} data-lp-code-cookie-note>
      {domains.enabled ? t("这个地址上代码标签读写不了 Cookie，依赖 Cookie 的代码（访客识别、再营销等）不生效；发布到你的域名后可以。") : t("这个地址上代码标签读写不了 Cookie，依赖 Cookie 的代码（访客识别、再营销等）不生效。")}
    </p>
  );
}
