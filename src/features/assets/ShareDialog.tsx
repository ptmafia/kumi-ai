import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { api, put } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AssetVisibility } from "../../../shared/types";

type Grant = { userId: string; permission: "view" | "edit" | "manage" };
type Sharing = { visibility: AssetVisibility; ownerId: string; grants: Grant[] };
type Person = { id: string; name: string; email: string; role: string };

export const VISIBILITY_LABEL: Record<AssetVisibility, string> = { private: "仅限自己和被邀请的人", view: "空间成员都可以查看", edit: "空间成员都可以编辑" };
const PERMISSION_LABEL: Record<Grant["permission"], string> = { view: "可查看", edit: "可编辑", manage: "可管理" };

/**
 * 通用分享对话框（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.3）：任何资产都一样——
 * 对全体成员的可见性 + 给具体成员的授权。目录的分享对其中所有内容生效。保存后整体替换授权。
 */
export function ShareDialog({ assetId, name, onClose, onSaved }: { assetId: string; name: string; onClose: () => void; onSaved?: (s: Sharing) => void }) {
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState("");

  useEffect(() => {
    Promise.all([api<Sharing>(`/assets/${assetId}/sharing`), api<Person[]>("/workspace/people")])
      .then(([s, p]) => {
        setSharing(s);
        setPeople(p);
      })
      .catch((e) => setError((e as Error).message));
  }, [assetId]);

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name || id;
  const candidates = sharing ? people.filter((p) => p.id !== sharing.ownerId && !sharing.grants.some((g) => g.userId === p.id)) : [];
  const setGrants = (grants: Grant[]) => setSharing((s) => (s ? { ...s, grants } : s));

  const save = async () => {
    if (!sharing) return;
    setSaving(true);
    try {
      const out = await put<Sharing>(`/assets/${assetId}/sharing`, { visibility: sharing.visibility, grants: sharing.grants });
      toast.success("分享设置已保存");
      onSaved?.(out);
      onClose();
    } catch (e) {
      toast.error(`保存失败：${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>分享「{name}」</DialogTitle>
          <DialogDescription>所有者和被授予「可管理」的人可以修改分享设置。分享目录时，目录里的内容一起分享。</DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="m-0 text-ui text-err-fg">
            {error}
          </p>
        ) : !sharing ? (
          <p className="m-0 text-ui text-ink-3">正在加载…</p>
        ) : (
          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">空间成员</span>
              <Select value={sharing.visibility} onValueChange={(v) => setSharing({ ...sharing, visibility: v as AssetVisibility })}>
                <SelectTrigger aria-label="空间成员的权限">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(VISIBILITY_LABEL) as AssetVisibility[]).map((v) => (
                    <SelectItem key={v} value={v}>
                      {VISIBILITY_LABEL[v]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <div className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">指定成员</span>
              <ul aria-label="已授权的成员" className="m-0 flex list-none flex-col gap-1.5 p-0">
                <li className="flex items-center justify-between gap-2 text-ui">
                  <span className="truncate">{nameOf(sharing.ownerId)}</span>
                  <span className="text-caption text-ink-3">所有者</span>
                </li>
                {sharing.grants.map((g) => (
                  <li key={g.userId} className="flex items-center justify-between gap-2 text-ui">
                    <span className="truncate">{nameOf(g.userId)}</span>
                    <span className="flex items-center gap-1">
                      <Select value={g.permission} onValueChange={(v) => setGrants(sharing.grants.map((x) => (x.userId === g.userId ? { ...x, permission: v as Grant["permission"] } : x)))}>
                        <SelectTrigger size="sm" className="w-24" aria-label={`${nameOf(g.userId)} 的权限`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.keys(PERMISSION_LABEL) as Grant["permission"][]).map((p) => (
                            <SelectItem key={p} value={p}>
                              {PERMISSION_LABEL[p]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button variant="ghost" size="icon" aria-label={`移除 ${nameOf(g.userId)}`} onClick={() => setGrants(sharing.grants.filter((x) => x.userId !== g.userId))}>
                        <X />
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
              {candidates.length === 0 && sharing.grants.length === 0 && <p className="m-0 text-caption text-ink-3">空间里还没有其他成员；在「设置 · 成员」里邀请后就可以分享给他们。</p>}
              {candidates.length > 0 && (
                <Select
                  value={adding}
                  onValueChange={(v) => {
                    setGrants([...sharing.grants, { userId: v, permission: "view" }]);
                    setAdding("");
                  }}
                >
                  <SelectTrigger aria-label="添加成员">
                    <SelectValue placeholder="添加成员…" />
                  </SelectTrigger>
                  <SelectContent>
                    {candidates.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} · {p.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button disabled={!sharing || saving} onClick={() => void save()}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
