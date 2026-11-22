import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { listDomains, listProfiles, type DomainListItem } from "./api";
import { ChangeProfileDialog, DeleteDomainDialog } from "./DomainActions";
import { Dot, HelpLink } from "./DomainStatus";
import { displayHost, statusCopy, type ProfileOption } from "./model";

type Ref = { id: string; name: string };
/** 档案进回收站被拦（409 profile_has_domains）：档案与它下面要先处理的域名 */
export type ProfileDomainsBlock = { profile: Ref; domains: Ref[] };

/** 从「移到回收站」的错误里取出要先处理的域名；不是 profile_has_domains 时 null（调用方照常提示错误） */
export function profileDomainsBlock(e: unknown, profile: Ref): ProfileDomainsBlock | null {
  const err = e as ApiError;
  if (err?.code !== "profile_has_domains") return null;
  const raw = Array.isArray(err.details?.domains) ? (err.details.domains as unknown[]) : [];
  const domains = raw.filter((d): d is Ref => !!d && typeof (d as Ref).id === "string" && typeof (d as Ref).name === "string");
  return { profile, domains };
}

/**
 * 「先处理档案下的域名」（设计 2026-11-22-domains §3.8，整改 A19）：Ptengine 档案下还有域名时不能进回收站。
 * 列出这些域名，逐个「更改档案…」「删除…」（复用域名列表的两个对话框，含已发布页面的确认 / 全部下线），
 * 列表清空后「移到回收站」继续删档案。看不到的域名只列名字、请所有者处理。
 */
export function ProfileTrashDialog({ block, canWrite, onClose, onTrash }: { block: ProfileDomainsBlock; canWrite: boolean; onClose: () => void; onTrash: () => Promise<void> }) {
  const [refs, setRefs] = useState<Ref[]>(block.domains);
  // 在这个对话框里删掉的（进了回收站，列表里不再有它，但不是「看不到」）
  const [resolved, setResolved] = useState<ReadonlySet<string>>(new Set());
  const [items, setItems] = useState<DomainListItem[] | null>(null);
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ type: "profile" | "delete"; item: DomainListItem } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const profileId = block.profile.id;
  const contentRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [list, ps] = await Promise.all([listDomains(), listProfiles()]);
      setItems(list.items);
      setProfiles(ps);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  // 还在这个档案下、我看得到的；错误里列出但列表里没有的 = 看不到的（只列名字）
  const { visible, hidden } = useMemo(() => {
    if (!items) return { visible: [] as DomainListItem[], hidden: [] as Ref[] };
    const seen = new Set(items.map((d) => d.id));
    return { visible: items.filter((d) => d.profileAssetId === profileId), hidden: refs.filter((r) => !seen.has(r.id) && !resolved.has(r.id)) };
  }, [items, refs, resolved, profileId]);
  const remaining = visible.length + hidden.length;
  // 子对话框关掉、列表刷新后：焦点要是丢了（原来那一行已经处理掉），放到第一个还能操作的行按钮，没有就放到「移到回收站」
  useEffect(() => {
    if (pending) return;
    const box = contentRef.current;
    if (!box || box.contains(document.activeElement)) return;
    const next = box.querySelector<HTMLElement>("[data-profile-trash-change], [data-profile-trash-delete]") ?? box.querySelector<HTMLElement>("[data-profile-trash-confirm]:not(:disabled)");
    next?.focus();
  }, [pending, items]);
  const ready = !!items && remaining === 0;
  // 看得到的都处理完了就可以试：看不到的那些是不是还挡着，由服务端判断（再被拦就按新清单接着处理）
  const canTry = !!items && visible.length === 0;

  const trash = async () => {
    setBusy(true);
    setError(null);
    try {
      await onTrash();
      onClose();
    } catch (e) {
      // 处理期间又有人把域名归到这个档案：用最新的清单接着处理
      const again = profileDomainsBlock(e, block.profile);
      if (again) {
        setRefs(again.domains);
        setResolved(new Set());
        await load();
        setError(t("档案下还有域名，处理完再移到回收站"));
      } else setError(t("删除失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const name = block.profile.name;
  return (
    <>
      {/* 子对话框（更改档案 / 删除）叠在上面、这一层不卸载：关掉后焦点回到点开它的那一行按钮（Radix 的焦点归还）；
          那一行处理完已经不在了时，下面的 effect 把焦点放到下一行或「移到回收站」 */}
      <Dialog open onOpenChange={(o) => !o && !busy && !pending && onClose()}>
        <DialogContent size="md" data-profile-trash-dialog ref={contentRef}>
          <DialogHeader>
            <DialogTitle>{t("先处理档案下的域名")}</DialogTitle>
            <DialogDescription>
              {ready ? t("Ptengine 档案「{name}」下的域名都处理好了。", { name }) : t("Ptengine 档案「{name}」下还有域名：把它们换到别的档案或删除后，才能把档案移到回收站。", { name })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {!items ? (
              loadError ? (
                <div role="alert" className="flex items-center justify-between gap-2 rounded-md bg-err-surface px-3 py-2 text-caption text-err-fg">
                  {t("加载失败：{error}", { error: loadError })}
                  <Button size="sm" variant="secondary" onClick={() => void load()}>
                    {t("重试")}
                  </Button>
                </div>
              ) : (
                <p className="m-0 flex items-center gap-2 text-ui text-ink-3">
                  <Spinner className="size-3.5" />
                  {t("正在加载…")}
                </p>
              )
            ) : ready ? (
              <p role="status" className="m-0 flex items-center gap-2 rounded-md bg-ok-bg px-3 py-2.5 text-ui text-ok-fg" data-profile-trash-ready>
                <CheckCircle2 aria-hidden className="size-4 shrink-0" />
                {t("档案下已经没有域名了，可以移到回收站。")}
              </p>
            ) : (
              <ul aria-label={t("档案下的域名")} className="m-0 flex max-h-80 list-none flex-col overflow-y-auto rounded-md border border-border-soft p-0" data-profile-trash-domains>
                {visible.map((d) => {
                  const shown = displayHost(d.host, d.unicode);
                  const canEdit = canWrite && d.permission !== "view";
                  const copy = statusCopy(d, { canEdit });
                  return (
                    <li key={d.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-divider px-3 py-2.5 last:border-b-0" data-profile-trash-domain={d.host}>
                      <span className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                        <span className="text-ui font-medium [overflow-wrap:anywhere] text-ink" data-user-content title={shown.secondary ?? undefined}>
                          {shown.primary}
                        </span>
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-ink-3">
                          <span className="flex items-center gap-1.5">
                            <Dot tone={copy.tone} />
                            {copy.reason ? `${copy.label} · ${copy.reason}` : copy.label}
                          </span>
                          {d.pages > 0 && <span>{t("{n} 个已发布页面", { n: d.pages })}</span>}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {canEdit && (
                          <Button size="sm" variant="secondary" onClick={() => setPending({ type: "profile", item: d })} data-profile-trash-change>
                            {t("更改档案…")}
                          </Button>
                        )}
                        {canWrite && d.permission === "manage" && (
                          <Button size="sm" variant="ghost" className="text-err-fg hover:text-err-fg" onClick={() => setPending({ type: "delete", item: d })} data-profile-trash-delete>
                            {t("删除…")}
                          </Button>
                        )}
                        {!canEdit && <span className="text-caption text-ink-3">{t("只有查看权限，请域名的所有者处理")}</span>}
                      </span>
                    </li>
                  );
                })}
                {hidden.map((r) => (
                  <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-divider px-3 py-2.5 last:border-b-0" data-profile-trash-hidden>
                    <span className="min-w-0 flex-1 basis-48 text-ui [overflow-wrap:anywhere] text-ink-2" data-user-content>
                      {r.name}
                    </span>
                    <span className="text-caption text-ink-3">{t("你看不到这个域名，请它的所有者处理或分享给你")}</span>
                  </li>
                ))}
              </ul>
            )}
            {error && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter start={<HelpLink anchor="profile-has-domains" />}>
            {items && !ready && <span className="text-caption text-ink-3 tabular-nums">{t("还剩 {n} 个域名", { n: remaining })}</span>}
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              {t("取消")}
            </Button>
            <Button onClick={() => void trash()} disabled={!canTry || busy} data-profile-trash-confirm>
              {busy && <Spinner className="size-3.5" />}
              {t("移到回收站")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {pending?.type === "profile" && (
        <ChangeProfileDialog
          domain={pending.item}
          profiles={(profiles ?? []).filter((p) => p.id !== profileId)}
          onClose={() => setPending(null)}
          onDone={() => void load()}
        />
      )}
      {pending?.type === "delete" && <DeleteFromProfile id={pending.item.id} onClose={() => setPending(null)} onDeleted={(id) => setResolved((r) => new Set(r).add(id))} reload={load} />}
    </>
  );
}

/** 删除档案下的一个域名：删掉后记下（列表里不再有它，不算「看不到」）；撤销恢复时它回到列表、重新出现在待处理里 */
function DeleteFromProfile({ id, onClose, onDeleted, reload }: { id: string; onClose: () => void; onDeleted: (id: string) => void; reload: () => Promise<void> }) {
  return (
    <DeleteDomainDialog
      domainId={id}
      onClose={onClose}
      onDone={async () => {
        onDeleted(id);
        await reload();
      }}
    />
  );
}
