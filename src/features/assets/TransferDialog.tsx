import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MemberPicker } from "@/components/MemberPicker";
import type { AssetKind } from "../../../shared/types";
import { NameChip } from "./assetUi";
import { transferCandidates } from "./library";
import { t } from "@/lib/i18n";
import { useDialogGuard } from "@/components/useDialogGuard";

type Person = { id: string; name: string; email: string; role: string };

/**
 * 转移所有权（spec 2026-10-07-asset-governance-design.md §4）：转给本空间的非查看者成员。
 * 所有者自己转时可以保留「可编辑」（默认保留）；工作空间所有者代为转移时不涉及这一项。
 * 目录可以连同里面原所有者拥有的内容一起转。
 */
export function TransferDialog({
  asset,
  actorIsOwner,
  workspaceOwner,
  onClose,
  onDone,
}: {
  asset: { id: string; name: string; kind: AssetKind; ownerId: string };
  /** 操作者是不是这个资产的所有者（是才显示「保留我的编辑权限」） */
  actorIsOwner: boolean;
  /** 操作者是工作空间所有者：成员页只有所有者进得去，「邀请成员」只给所有者，其余人写「请联系所有者」 */
  workspaceOwner: boolean;
  onClose: () => void;
  onDone: () => void | Promise<void>;
}) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState("");
  const [to, setTo] = useState("");
  const [keepAccess, setKeepAccess] = useState(true);
  const [includeContents, setIncludeContents] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Person[]>("/workspace/people")
      .then(setPeople)
      .catch((e) => setError((e as Error).message));
  }, []);
  const candidates = people ? transferCandidates(people, asset.ownerId) : [];

  const submit = async () => {
    if (!to) return;
    setBusy(true);
    try {
      await post(`/assets/${asset.id}/transfer`, {
        toUserId: to,
        // 代为转移（工作空间所有者）时不提这一项：按服务端默认，原所有者保留可编辑
        ...(actorIsOwner ? { keepAccess } : {}),
        ...(asset.kind === "folder" ? { includeContents } : {}),
      });
      const name = candidates.find((p) => p.id === to)?.name ?? "";
      toast.success(t("已转移所有权"), { description: <span className="line-clamp-2 break-all">{t("已把「{asset}」转给 {name}", { asset: asset.name, name })}</span> });
      await onDone();
      onClose();
    } catch (e) {
      toast.error(t("转移失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const guard = useDialogGuard({ busy, dirty: false, onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("转移所有权")}</DialogTitle>
          <DialogDescription>{actorIsOwner ? t("新所有者可以管理、分享和删除它。只能转给角色是所有者或编辑者的成员。") : t("新所有者可以管理、分享和删除它。只能转给角色是所有者或编辑者的成员。原所有者会保留编辑权限。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <NameChip name={asset.name} className="mb-0" />
          {error ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("成员加载失败：{error}", { error })}
            </p>
          ) : !people ? (
            <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
          ) : candidates.length === 0 ? (
            <p className="m-0 flex flex-wrap items-center gap-2 text-ui text-ink-3">
              {t("工作空间里没有可以接收的成员：接收人必须是所有者或编辑者。")}
              {/* 死路给出口（日文评审 #18）：去成员页邀请——成员页只有工作空间所有者进得去，其余人写找谁 */}
              {workspaceOwner ? (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    onClose();
                    go({ name: "settings", tab: "members" });
                  }}
                >
                  {t("邀请成员")}
                </Button>
              ) : (
                <span>{t("请联系工作空间所有者邀请成员或调整角色。")}</span>
              )}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-caption font-medium text-ink-2">{t("新所有者")}</span>
                <MemberPicker label={t("新所有者")} placeholder={t("选择成员…")} value={to} onChange={setTo} people={candidates} />
              </label>
              {actorIsOwner && (
                <label className="flex items-center gap-2 text-ui text-ink-2">
                  <Checkbox checked={keepAccess} onCheckedChange={(v) => setKeepAccess(!!v)} />
                  {t("保留我的编辑权限")}
                </label>
              )}
              {asset.kind === "folder" && (
                <label className="flex items-center gap-2 text-ui text-ink-2">
                  <Checkbox checked={includeContents} onCheckedChange={(v) => setIncludeContents(!!v)} />
                  {actorIsOwner ? t("同时转移目录里我拥有的内容") : t("同时转移目录里原所有者拥有的内容")}
                </label>
              )}
              {asset.kind === "folder" && !includeContents && (
                <p className="m-0 text-caption text-ink-3">{t("不勾选时只转移目录本身，里面的内容仍归原所有者。")}</p>
              )}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={!to || busy} onClick={() => void submit()}>
            {busy ? t("转移中…") : t("转移")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
