import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { conflictLabels } from "../merge";
import type { DraftKey } from "../model";

/** "覆盖别处的修改？"（裁定 M2-2）：ask 返回一个 Promise，用户点「仍然保存」为 true，取消或关闭为 false。 */
export function useOverwriteConfirm() {
  const [pending, setPending] = useState<{ keys: DraftKey[]; resolve: (ok: boolean) => void } | null>(null);
  // 关闭动画期间 pending 已经是 null，正文要继续显示刚才的字段
  const lastKeys = useRef<DraftKey[]>([]);
  if (pending) lastKeys.current = pending.keys;
  const ask = (keys: DraftKey[]) => new Promise<boolean>((resolve) => setPending({ keys, resolve }));
  const dialog = (
    <ConfirmDialog
      open={!!pending}
      onClose={() => {
        pending?.resolve(false);
        setPending(null);
      }}
      title="覆盖别处的修改？"
      description={`你编辑期间，${conflictLabels(lastKeys.current)}在别处（另一个标签页或其他成员）也被修改并保存了。继续保存会用你的内容覆盖这些字段；其余字段已经合并了最新的值。`}
      confirmLabel="仍然保存"
      tone="primary"
      onConfirm={async () => {
        pending?.resolve(true);
      }}
    />
  );
  return { ask, dialog };
}
