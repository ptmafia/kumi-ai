import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, del } from "@/api";
import { ROLE_LABEL } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { canConfirmRemoval, handoverAssetLines, removeSuccessText, successorOptions, type Handover, type Member } from "./members";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; handover: Handover };

/**
 * 移出成员（spec §5）：先拉交接情况——名下资产、会被吊销的 API Key、正在运行的会话；
 * 名下有资产时必须选一位接收人（编辑者或所有者），确认后资产一次性转给他。失败 toast，弹窗不关。
 * member 在关闭动画期间仍是刚才那一项（调用方保留），open 控制显示。
 */
export function RemoveMemberDialog({
  open,
  member,
  members,
  onClose,
  onRemoved,
}: {
  open: boolean;
  member: Member | null;
  members: Member[];
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [transferTo, setTransferTo] = useState("");
  const id = open ? member?.id : undefined;
  useEffect(() => {
    if (!id) return;
    let alive = true;
    setLoad({ status: "loading" });
    setTransferTo("");
    api<Handover>(`/members/${encodeURIComponent(id)}/handover`)
      .then((handover) => alive && setLoad({ status: "ready", handover }))
      .catch((e) => alive && setLoad({ status: "error", message: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [id]);

  const candidates = member ? successorOptions(members, member.id) : [];
  const handover = load.status === "ready" ? load.handover : null;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      title={t("移除成员「{name}」？", { name: member?.name ?? "" })}
      description={
        <HandoverDetails load={load} name={member?.name ?? ""} candidates={candidates} transferTo={transferTo} onPick={setTransferTo} />
      }
      confirmLabel={t("确认移除")}
      errorPrefix={t("移除成员失败：")}
      confirmDisabled={!canConfirmRemoval(handover, transferTo)}
      onConfirm={async () => {
        const q = handover && handover.transferable > 0 && transferTo ? `?transferTo=${encodeURIComponent(transferTo)}` : "";
        const r = (await del(`/members/${encodeURIComponent(member!.id)}${q}`)) as { transferred?: number; revokedKeys?: number; archivedConversations?: number };
        const recipient = members.find((m) => m.id === transferTo)?.name ?? "";
        await onRemoved();
        toast.success(removeSuccessText({ transferred: Number(r?.transferred) || 0, revokedKeys: Number(r?.revokedKeys) || 0, archivedConversations: Number(r?.archivedConversations) || 0 }, recipient));
      }}
    />
  );
}

/**
 * 对话框正文（纯展示，可静态渲染测试）。ConfirmDialog 把描述放在 <p> 里：这里只用 span（块级样式靠 class）。
 */
export function HandoverDetails({
  load,
  name,
  candidates,
  transferTo,
  onPick,
}: {
  load: Load;
  name: string;
  candidates: Member[];
  transferTo: string;
  onPick: (id: string) => void;
}) {
  const base = t("移除后，对方立即失去这个工作空间的访问权限；要恢复可以重新邀请同一个邮箱。");
  if (load.status === "loading")
    return (
      <span className="flex flex-col gap-2">
        <span className="block">{base}</span>
        <span className="block text-ink-3">{t("正在统计这位成员名下的资产…")}</span>
      </span>
    );
  if (load.status === "error")
    return (
      <span className="flex flex-col gap-2">
        <span className="block">{base}</span>
        <span role="alert" className="block rounded-md bg-err-surface px-3 py-2 text-err-fg">
          {t("统计失败：{message}。关闭后重试。", { message: load.message })}
        </span>
      </span>
    );
  const h = load.handover;
  const lines = handoverAssetLines(h);
  return (
    <span className="flex flex-col gap-3">
      <span className="block">{base}</span>
      {h.transferable > 0 && (
        <span className="flex flex-col gap-2">
          <span className="block">{t("{name} 名下有 {n} 个资产（含回收站），会全部转给接收人，对方不再保留访问权限：", { name, n: h.transferable })}</span>
          <span className="block text-caption text-ink-3">{lines.join(" · ")}</span>
          {candidates.length > 0 ? (
            <Pick
              label={t("选择接收人")}
              value={transferTo}
              onChange={(v) => onPick(v === "__none" ? "" : v)}
              // 空值（"__none"）作为「还没选」的一项显示在框里
              options={[{ value: "", label: t("选择接收人…") }, ...candidates.map((m) => ({ value: m.id, label: `${m.name} · ${ROLE_LABEL[m.role]}` }))]}
            />
          ) : (
            <span className="block rounded-md bg-warn-bg px-3 py-2 text-warn-fg">{t("没有可以接收资产的成员（查看者不能接收）。请先邀请一位编辑者。")}</span>
          )}
        </span>
      )}
      {(h.conversations ?? 0) > 0 && (
        <span className="block">
          {h.conversations === 1 ? t("对方的 1 个会话会归档，不转给接收人；归档后任何人都看不到。") : t("对方的 {n} 个会话会归档，不转给接收人；归档后任何人都看不到。", { n: h.conversations ?? 0 })}
        </span>
      )}
      {h.personalMemories > 0 && <span className="block text-caption text-ink-3">{t("对方在各 Agent 上的个人记忆会被删除，不会转交。")}</span>}
      {h.apiKeys > 0 && (
        <span className="block">
          {h.apiKeys === 1 ? t("对方创建的 1 个 API Key 会被吊销，用它的外部系统会立即无法调用。") : t("对方创建的 {n} 个 API Key 会被吊销，用它们的外部系统会立即无法调用。", { n: h.apiKeys })}
        </span>
      )}
      {h.running > 0 && (
        <span className="block rounded-md bg-warn-bg px-3 py-2 text-warn-fg">
          {h.running === 1 ? t("对方有 1 个会话正在运行，建议等运行结束后再移除。") : t("对方有 {n} 个会话正在运行，建议等运行结束后再移除。", { n: h.running })}
        </span>
      )}
    </span>
  );
}
