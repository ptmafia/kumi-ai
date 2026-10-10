import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useDialogGuard } from "@/components/useDialogGuard";
import { Copy, Globe, X } from "lucide-react";
import { toast } from "sonner";
import { api, del, post, put } from "@/api";
import { go } from "@/app/useRoute";
import { joinList } from "../connections/model";
import { copyText } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MemberPicker } from "@/components/MemberPicker";
import { formatFullTime, formatTime } from "@/lib/format";
import { NameChip } from "./assetUi";
import type { AssetKind, AssetVisibility } from "../../../shared/types";
import { LINK_EXPIRY_OPTIONS, canOfferPublic, linkUrl, publicLinkNote, type AssetLink, type LinkAudience } from "./library";
import { useConfirm } from "@/components/useConfirm";
import { t } from "@/lib/i18n";

type Grant = { userId: string; permission: "view" | "edit" | "manage" };
/** inherited：在目录里时，从上级目录继承的（目录链给全体成员的最大可见性、目录上的授权与目录所有者） */
type Sharing = { visibility: AssetVisibility; ownerId: string; grants: Grant[]; inherited?: { folder: { id: string; name: string } | null; visibility: AssetVisibility; grants: { userId: string; permission: string }[]; hidden?: boolean } | null };
const INHERITED_AUDIENCE: Record<AssetVisibility, string> = { private: t("工作空间成员不可见，只有下面这些人"), view: t("工作空间成员可查看"), edit: t("工作空间成员可编辑") };
const PERMISSION_SHORT: Record<string, string> = { view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };
type Person = { id: string; name: string; email: string; role: string };

export const VISIBILITY_LABEL: Record<AssetVisibility, string> = { private: t("仅限自己和下面指定的成员"), view: t("工作空间成员都可以查看"), edit: t("工作空间成员都可以编辑") };
const PERMISSION_LABEL: Record<Grant["permission"], string> = { view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };

/**
 * 按类型换词（K-34）：应用是「使用 / 修改」，Agent 是「使用 / 编辑」，其余是「查看 / 编辑」；
 * 「分享目录时，目录里的内容一起分享」只在目录上说。
 */
export function shareWords(kind: AssetKind | undefined): { permission: Record<Grant["permission"], string>; visibility: Record<AssetVisibility, string>; description: string } {
  const base = t("这个资产的所有者和有「可管理」权限的人可以改分享设置（可管理 = 能改分享、转移和删除）。");
  if (kind === "app")
    return {
      permission: { view: t("可以使用"), edit: t("可以修改"), manage: t("可管理") },
      visibility: { private: VISIBILITY_LABEL.private, view: t("工作空间成员都可以使用"), edit: t("工作空间成员都可以修改") },
      description: base,
    };
  if (kind === "agent")
    return {
      permission: { view: t("可以使用"), edit: t("可以编辑"), manage: t("可管理") },
      visibility: { private: VISIBILITY_LABEL.private, view: t("工作空间成员都可以使用"), edit: VISIBILITY_LABEL.edit },
      description: base,
    };
  return { permission: PERMISSION_LABEL, visibility: VISIBILITY_LABEL, description: kind === "folder" ? t("这个目录的所有者和有「可管理」权限的人可以改分享设置（可管理 = 能改分享、转移和删除）。分享目录时，目录里的内容一起分享。") : base };
}

/** 成员这一段有没有改动（K-34：只有它要点「保存成员设置」，链接是即时生效的） */
export function membersDirty(a: Pick<Sharing, "visibility" | "grants">, b: Pick<Sharing, "visibility" | "grants">): boolean {
  if (a.visibility !== b.visibility || a.grants.length !== b.grants.length) return true;
  return a.grants.some((g, i) => g.userId !== b.grants[i].userId || g.permission !== b.grants[i].permission);
}
/** 底部按钮（用户决定 2026-10-09：分成「成员」「链接」两个页签）：成员页签有「保存」，没改时不可点、左边写「关闭」；链接页签的改动立即生效，只有「关闭」 */
export function shareFooter(tab: "members" | "links", dirty: boolean): { secondary: string; save: boolean; saveEnabled: boolean } {
  if (tab === "links") return { secondary: t("关闭"), save: false, saveEnabled: false };
  return { secondary: dirty ? t("取消") : t("关闭"), save: true, saveEnabled: dirty };
}

/** 创建公开链接前的确认：写清谁能看到、怎么撤销 */
export function publicLinkConfirm(name: string, expiry?: string): { title: string; description: string; confirmLabel: string } {
  const base = t("知道这个链接的任何人，无需登录、不需要是工作空间成员，都能只读查看「{name}」。不想再公开时，在「链接」页签点「撤销」，链接立即失效。", { name });
  return {
    title: t("创建公开链接？"),
    description: expiry ? [base, t("有效期：{expiry}。", { expiry })].join(" ") : base,
    confirmLabel: t("创建公开链接"),
  };
}

/** 每种链接的显示文案（整句，不拼接：英文 / 日文的语序与大小写不同） */
const AUDIENCE: Record<LinkAudience, { label: string; url: string; copy: string; revoke: string }> = {
  workspace: { label: t("工作空间链接"), url: t("工作空间链接地址"), copy: t("复制工作空间链接"), revoke: t("撤销工作空间链接") },
  public: { label: t("公开链接"), url: t("公开链接地址"), copy: t("复制公开链接"), revoke: t("撤销公开链接") },
};

/**
 * 通用分享对话框（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.3）：任何资产都一样——
 * 对全体成员的可见性 + 给具体成员的授权。目录的分享对其中所有内容生效。保存后整体替换授权。
 */
export function ShareDialog({
  assetId,
  name,
  kind,
  publicLinksEnabled = false,
  isWorkspaceOwner = false,
  onClose,
  onSaved,
}: {
  assetId: string;
  name: string;
  /** 资产类型：决定能不能创建公开链接（页面、文件、存下来的消息） */
  kind?: AssetKind;
  /** 工作空间设置里是否允许公开链接（bootstrap 的 settings.sharing.publicLinks） */
  publicLinksEnabled?: boolean;
  /** 工作空间所有者：公开链接没开启时给「打开设置」 */
  isWorkspaceOwner?: boolean;
  onClose: () => void;
  onSaved?: (s: Sharing) => void;
}) {
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState("");
  const [loaded, setLoaded] = useState<Sharing | null>(null);
  const [tab, setTab] = useState<"members" | "links">("members");
  const words = shareWords(kind);
  // K-39：应用从「不对全员开放」改成对全员开放时，可以顺便通知工作空间成员（默认勾上）
  const [notifyMembers, setNotifyMembers] = useState(true);
  const offerNotify = kind === "app" && loaded?.visibility === "private" && !!sharing && sharing.visibility !== "private";

  useEffect(() => {
    Promise.all([api<Sharing>(`/assets/${assetId}/sharing`), api<Person[]>("/workspace/people")])
      .then(([s, p]) => {
        setSharing(s);
        setLoaded(s);
        setPeople(p);
      })
      .catch((e) => setError((e as Error).message));
  }, [assetId]);

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name || id;
  const candidates = sharing ? people.filter((p) => p.id !== sharing.ownerId && !sharing.grants.some((g) => g.userId === p.id)) : [];
  const setGrants = (grants: Grant[]) => setSharing((s) => (s ? { ...s, grants } : s));

  const dirty = !!sharing && !!loaded && membersDirty(loaded, sharing);
  const save = async () => {
    if (!sharing) return;
    setSaving(true);
    try {
      const out = await put<Sharing>(`/assets/${assetId}/sharing`, { visibility: sharing.visibility, grants: sharing.grants, ...(offerNotify && notifyMembers ? { notifyMembers: true } : {}) });
      toast.success(t("分享设置已保存"));
      onSaved?.(out);
      onClose();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  // 成员授权改了还没保存时，关闭前先确认（设计走查 D-03）；保存中不能关
  const guard = useDialogGuard({ busy: saving, dirty, onClose });
  const footer = shareFooter(tab, dirty);
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent>
        <DialogHeader>
          {/* 标题用固定短句，名字放在下面的芯片里（日文评审 #12） */}
          <DialogTitle>{t("分享设置")}</DialogTitle>
          <DialogDescription>{words.description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <NameChip name={name} className="mb-0" />
          {error ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {error}
            </p>
          ) : !sharing ? (
            <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
          ) : (
            // 两个页签（用户决定 2026-10-09）：成员的设置点「保存」后生效；链接的创建、撤销立即生效。一个页签一种生效方式
            <Tabs value={tab} onValueChange={(v) => setTab(v as "members" | "links")} className="gap-3">
              <TabsList aria-label={t("分享方式")}>
                <TabsTrigger value="members">
                  {t("成员")}
                  {dirty && <span aria-label={t("有未保存的更改")} className="size-1.5 rounded-full bg-warn-fg" />}
                </TabsTrigger>
                <TabsTrigger value="links">{t("链接")}</TabsTrigger>
              </TabsList>
              <TabsContent value="members" forceMount hidden={tab !== "members"} className="flex flex-col gap-3">
              <p className="m-0 text-caption text-ink-3">{t("改完点「保存」后生效。")}</p>
              {sharing.inherited && (
                // 跟随目录（docs/superpowers/specs/2026-10-07-folder-permissions-design.md §4）：目录给的权限对它同样生效，这里只能在其上「多给」
                <div className="flex flex-col gap-1.5 rounded-md border border-border-soft bg-surface-2 px-3 py-2.5">
                  <p className="m-0 flex flex-wrap items-center gap-x-2 text-ui text-ink">
                    {sharing.inherited.folder
                      ? t("跟随目录「{folder}」：{who}", { folder: sharing.inherited.folder.name, who: INHERITED_AUDIENCE[sharing.inherited.visibility] })
                      : t("跟随所在目录（你无权查看这个目录）：{who}", { who: INHERITED_AUDIENCE[sharing.inherited.visibility] })}
                    {sharing.inherited.folder && (
                      <Button
                        variant="link"
                        size="sm"
                        className="h-auto p-0"
                        onClick={() => {
                          onClose();
                          go({ name: "assets", folderId: sharing.inherited!.folder!.id });
                        }}
                      >
                        {t("去目录设置")}
                      </Button>
                    )}
                  </p>
                  {sharing.inherited.grants.length > 0 && (
                    <p className="m-0 text-caption text-ink-3">
                      {joinList(sharing.inherited.grants.slice(0, 8).map((g) => `${nameOf(g.userId)} ${PERMISSION_SHORT[g.permission] ?? g.permission}`))}
                      {sharing.inherited.grants.length > 8 ? t(" 等 {n} 人", { n: sharing.inherited.grants.length }) : ""}
                    </p>
                  )}
                  {sharing.inherited.hidden && <p className="m-0 text-caption text-ink-3">{t("你无权查看的上级目录上授权的人没有列出。")}</p>}
                  <p className="m-0 text-caption text-ink-3">{t("下面的设置只能在目录之上再多开放，不能比目录更窄。")}</p>
                </div>
              )}
              <label className="flex flex-col gap-1.5">
                <span className="text-caption font-medium text-ink-2">{t("工作空间成员")}</span>
                <Select value={sharing.visibility} onValueChange={(v) => setSharing({ ...sharing, visibility: v as AssetVisibility })}>
                  <SelectTrigger aria-label={t("工作空间成员的权限")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(VISIBILITY_LABEL) as AssetVisibility[]).map((v) => (
                      <SelectItem key={v} value={v}>
                        {v === "private" && sharing.inherited ? t("跟随目录（不额外开放）") : words.visibility[v]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
              {offerNotify && (
                <label className="flex items-center gap-2 text-caption text-ink-2">
                  <Checkbox checked={notifyMembers} onCheckedChange={(v) => setNotifyMembers(!!v)} />
                  {t("通知工作空间成员（站内通知）")}
                </label>
              )}
              <div className="flex flex-col gap-1.5">
                <span className="text-caption font-medium text-ink-2">{t("指定成员")}</span>
                <ul aria-label={t("已授权的成员")} className="m-0 flex list-none flex-col gap-1.5 p-0">
                  <li className="flex items-center justify-between gap-2 text-ui">
                    <span className="truncate">{nameOf(sharing.ownerId)}</span>
                    <span className="text-caption text-ink-3">{t("所有者")}</span>
                  </li>
                  {sharing.grants.map((g) => (
                    <li key={g.userId} className="flex items-center justify-between gap-2 text-ui">
                      <span className="truncate">{nameOf(g.userId)}</span>
                      <span className="flex items-center gap-1">
                        <Select value={g.permission} onValueChange={(v) => setGrants(sharing.grants.map((x) => (x.userId === g.userId ? { ...x, permission: v as Grant["permission"] } : x)))}>
                          <SelectTrigger size="sm" className="w-32" aria-label={t("{name} 的权限", { name: nameOf(g.userId) })}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {(Object.keys(words.permission) as Grant["permission"][]).map((p) => (
                              <SelectItem key={p} value={p}>
                                {words.permission[p]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button variant="ghost" size="icon" aria-label={t("移除 {name}", { name: nameOf(g.userId) })} onClick={() => setGrants(sharing.grants.filter((x) => x.userId !== g.userId))}>
                          <X />
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
                {candidates.length === 0 && sharing.grants.length === 0 && <p className="m-0 text-caption text-ink-3">{t("工作空间里还没有其他成员；在「工作空间设置 → 成员」里邀请后就可以分享给对方。")}</p>}
                {candidates.length > 0 && (
                  <MemberPicker
                    label={t("添加成员")}
                    placeholder={t("添加成员…")}
                    value={adding}
                    people={candidates}
                    onChange={(v) => {
                      setGrants([...sharing.grants, { userId: v, permission: "view" }]);
                      setAdding("");
                    }}
                  />
                )}
              </div>
              </TabsContent>
              <TabsContent value="links" forceMount hidden={tab !== "links"}>
              <LinksSection
                name={name}
                assetId={assetId}
                kind={kind}
                publicLinksEnabled={publicLinksEnabled}
                onOpenSettings={
                  isWorkspaceOwner
                    ? () => {
                        onClose();
                        go({ name: "settings", tab: "sharing" });
                      }
                    : undefined
                }
              />
              </TabsContent>
            </Tabs>
          )}
        </DialogBody>
        <DialogFooter>
          {/* 成员页签：「保存」只管成员（没改时不可点、左边写「关闭」）；链接页签的改动立即生效，只有「关闭」 */}
          <Button variant="secondary" onClick={guard.requestClose} disabled={saving}>
            {footer.secondary}
          </Button>
          {footer.save && (
            <Button disabled={!sharing || saving || !footer.saveEnabled} onClick={() => void save()}>
              {saving ? t("保存中…") : t("保存")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 链接分享（spec 2026-10-07-asset-governance-design.md §9.1）：创建、复制、撤销立即生效，不等对话框的「保存」。
 * 空间内链接所有类型都可以；公开链接只给页面、文件、存下来的消息，并且要工作空间开启。
 */
function LinksSection({ name, assetId, kind, publicLinksEnabled, onOpenSettings }: { name: string; assetId: string; kind?: AssetKind; publicLinksEnabled: boolean; onOpenSettings?: () => void }) {
  const [links, setLinks] = useState<AssetLink[] | null>(null);
  const [error, setError] = useState("");
  const [expiry, setExpiry] = useState("never");
  const [busy, setBusy] = useState(false);
  const origin = typeof location === "undefined" ? "" : location.origin;
  const offerPublic = canOfferPublic(kind, publicLinksEnabled);
  const note = publicLinkNote(kind, publicLinksEnabled);
  // Agent、应用写「可以使用」，其余「可查看」（与成员页签的权限名一致）
  const viewWord = shareWords(kind).permission.view;

  const load = () => {
    setError("");
    api<AssetLink[]>(`/assets/${assetId}/links`)
      .then(setLinks)
      .catch((e) => setError((e as Error).message));
  };
  useEffect(load, [assetId]);

  const copy = async (url: string) => {
    if (await copyText(url)) toast.success(t("链接已复制"));
    else toast.error(t("复制失败：浏览器没有开放剪贴板权限，请手动选中文本后复制"));
  };
  const create = async (audience: LinkAudience, fromConfirm = false) => {
    setBusy(true);
    try {
      const days = LINK_EXPIRY_OPTIONS.find((o) => o.value === expiry)?.days ?? null;
      const link = await post<AssetLink>(`/assets/${assetId}/links`, { audience, expiresInDays: days });
      setLinks((list) => [link, ...(list ?? [])]);
      if (await copyText(linkUrl(audience, link.token, origin))) toast.success(t("链接已创建并复制"));
      else toast.success(t("链接已创建"));
    } catch (e) {
      // 从确认框来的：抛给确认框（框不关、提示原因）
      if (fromConfirm) throw e;
      toast.error(t("创建链接失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  // 撤销不可恢复：重新创建的是新地址——确认一次。工作空间链接打开时会给打开的人「可查看」授权（server/assets/links.ts
  // openWorkspaceLink），撤销链接收不回已经给出去的授权，确认框照实写（设置清晰度走查 S-01）
  const [confirmEl, ask] = useConfirm();
  // 公开链接对外公开：先确认（写清谁能看到、怎么撤销），工作空间链接直接创建
  const askPublic = () => ask({ ...publicLinkConfirm(name, LINK_EXPIRY_OPTIONS.find((o) => o.value === expiry)?.label), tone: "primary", errorPrefix: t("创建链接失败："), onConfirm: () => create("public", true) });
  const revoke = (link: AssetLink) =>
    ask({
      title: link.audience === "public" ? t("撤销公开链接？") : t("撤销工作空间链接？"),
      description:
        link.audience === "public"
          ? t("拿到这个链接的人会立刻打不开；撤销后不能恢复，需要时可以再创建一个新链接。")
          : t("还没打开过的人会打不开这个链接；已经打开过的人仍保留「{permission}」，要收回请在「成员」页签里移除对方。撤销后不能恢复，需要时可以再创建一个新链接。", { permission: viewWord }),
      confirmLabel: t("link::撤销"),
      errorPrefix: t("撤销链接失败："),
      successMessage: t("链接已撤销"),
      onConfirm: async () => {
        await del(`/assets/${assetId}/links/${link.id}`);
        setLinks((list) => (list ?? []).filter((l) => l.id !== link.id));
      },
    });

  return (
    <section aria-label={t("链接")} className="flex flex-col gap-2">
      {confirmEl}
      <p className="m-0 text-caption text-ink-3">{t("这里的改动立即生效：创建的链接马上能打开，撤销后马上失效，不需要保存。")}</p>
      <p className="m-0 text-caption text-ink-3">
        {offerPublic
          ? t("工作空间链接：工作空间成员打开后长期获得「{permission}」权限，撤销链接不会收回。公开链接：任何人无需登录即可只读查看。", { permission: viewWord })
          : t("工作空间链接：工作空间成员打开后长期获得「{permission}」权限，撤销链接不会收回。", { permission: viewWord })}
      </p>
      {error ? (
        <p role="alert" className="m-0 flex items-center gap-2 text-caption text-err-fg">
          {t("链接加载失败：{error}", { error })}
          <Button variant="link" size="sm" onClick={load}>
            {t("重试")}
          </Button>
        </p>
      ) : !links ? (
        <p className="m-0 text-caption text-ink-3">{t("正在加载…")}</p>
      ) : (
        links.length > 0 && (
          <ul aria-label={t("有效的链接")} className="m-0 flex list-none flex-col gap-2 p-0">
            {links.map((l) => {
              const url = linkUrl(l.audience, l.token, origin);
              const words = AUDIENCE[l.audience];
              return (
                <li key={l.id} className="flex flex-col gap-1">
                  <span className="flex items-center justify-between gap-2 text-caption text-ink-3">
                    <span className={l.audience === "public" ? "flex items-center gap-1 font-medium text-warn-fg" : "font-medium text-ink-2"}>
                      {l.audience === "public" && <Globe aria-hidden className="size-3.5" />}
                      {words.label}
                    </span>
                    <span className="tabular-nums" title={l.expiresAt ? formatFullTime(l.expiresAt) : undefined}>
                      {l.expiresAt ? t("有效期至 {time}", { time: formatTime(l.expiresAt) }) : t("不过期")}
                    </span>
                  </span>
                  {/* 工作空间关了公开链接时，已有的公开链接暂时打不开（重新开启后未过期的恢复）：不写「任何人都能查看」 */}
                  {l.audience === "public" &&
                    (publicLinksEnabled ? (
                      <span className="text-caption text-warn-fg">{t("知道这个链接的任何人无需登录都能查看。")}</span>
                    ) : (
                      <span className="text-caption text-ink-3">{t("已暂停：工作空间关闭了公开链接，重新开启后恢复。")}</span>
                    ))}
                  <span className="flex items-center gap-1">
                    <Input readOnly value={url} aria-label={words.url} className="min-w-0 flex-1 font-mono text-caption" onFocus={(e) => e.currentTarget.select()} />
                    <Button variant="ghost" size="icon" aria-label={words.copy} title={t("复制")} onClick={() => void copy(url)}>
                      <Copy />
                    </Button>
                    <Button variant="ghost" size="sm" aria-label={words.revoke} onClick={() => revoke(l)}>
                      {t("link::撤销")}
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-ink-2">{t("新链接的有效期")}</span>
        <Select value={expiry} onValueChange={setExpiry}>
          <SelectTrigger size="sm" className="w-32" aria-label={t("链接有效期")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LINK_EXPIRY_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => void create("workspace")}>
          {t("创建工作空间链接")}
        </Button>
        {offerPublic && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={askPublic}>
            {t("创建公开链接")}
          </Button>
        )}
      </div>
      {note && (
        <p className="m-0 flex flex-wrap items-center gap-2 text-caption text-ink-3">
          {note}
          {onOpenSettings && (
            <Button variant="link" size="sm" onClick={onOpenSettings}>
              {t("打开设置")}
            </Button>
          )}
        </p>
      )}
    </section>
  );
}
