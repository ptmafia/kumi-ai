import { useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { conflictLabels } from "../merge";
import type { DraftKey } from "../model";
import { createAnswerGate } from "@/lib/answerGate";
import { t } from "@/lib/i18n";

/**
 * "覆盖别处的修改？"（裁定 M2-2）：ask 返回一个 Promise，用户点「仍然保存」为 true，取消或关闭为 false。
 * isPending / cancelPending 给离开拦截用（复审 N1）：保存正停在这个询问上时有人要离开，先按取消结算它，
 * 不叠第二个确认框上去互相等。两个都是同步的，在只注册一次的回调里调用也拿得到最新状态。
 */
export function useOverwriteConfirm() {
  const [keys, setKeys] = useState<DraftKey[] | null>(null);
  const [gate] = useState(createAnswerGate);
  // 关闭动画期间 keys 已经是 null，正文要继续显示刚才的字段
  const lastKeys = useRef<DraftKey[]>([]);
  if (keys) lastKeys.current = keys;
  const ask = (k: DraftKey[]) => {
    setKeys(k);
    return gate.wait();
  };
  const answer = (ok: boolean) => {
    gate.answer(ok);
    setKeys(null);
  };
  const dialog = (
    <ConfirmDialog
      open={!!keys}
      onClose={() => answer(false)}
      title={t("覆盖别处的修改？")}
      description={t("你编辑期间，{fields}在别处（另一个标签页或其他成员）也被修改并保存了。继续保存会用你的内容覆盖这些字段；其余字段已经合并了最新的值。", { fields: conflictLabels(lastKeys.current) })}
      confirmLabel={t("仍然保存")}
      tone="primary"
      onConfirm={async () => answer(true)}
    />
  );
  return {
    ask,
    dialog,
    isPending: gate.isPending,
    /** 按"取消"结算正在等的那次询问（没在等就什么都不做） */
    cancelPending: () => {
      if (gate.isPending()) answer(false);
    },
  };
}
