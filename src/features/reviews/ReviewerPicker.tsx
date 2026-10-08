import { X } from "lucide-react";
import { MemberPicker, type PersonLike } from "@/components/MemberPicker";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/lib/i18n";

export type PickedReviewer = { userId: string; required: boolean };

/**
 * 选评审人（发起评审对话框、start_review 确认卡里修改评审人）：已选的一行一个（可标「必须评审」、可移除），
 * 下面用成员选择器加人。任何角色都可以评审（含查看者）；自己不在可选列表里。
 */
export function ReviewerPicker({
  people,
  value,
  onChange,
  exclude,
  showRequired = true,
  id,
}: {
  people: PersonLike[];
  value: PickedReviewer[];
  onChange: (next: PickedReviewer[]) => void;
  /** 不能选的人（发起人自己） */
  exclude?: string;
  /** 显示「必须评审」：发起对话框里有；确认卡里评审人都按必须评审处理，不显示 */
  showRequired?: boolean;
  id?: string;
}) {
  const nameOf = (uid: string) => {
    const p = people.find((x) => x.id === uid);
    return p ? p.name || p.email : uid;
  };
  const options = people.filter((p) => p.id !== exclude && !value.some((v) => v.userId === p.id));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {value.length > 0 && (
        <ul aria-label={t("已选的评审人")} className="m-0 flex list-none flex-col gap-1 p-0">
          {value.map((v) => (
            <li key={v.userId} className="flex min-w-0 items-center gap-2 rounded-md border border-border-soft bg-surface px-2.5 py-1.5">
              <span className="min-w-0 flex-1 truncate text-ui text-ink" title={nameOf(v.userId)}>
                {nameOf(v.userId)}
              </span>
              {showRequired && (
                <label className="flex shrink-0 items-center gap-1.5 text-caption text-ink-2">
                  <Checkbox checked={v.required} onCheckedChange={(c) => onChange(value.map((x) => (x.userId === v.userId ? { ...x, required: !!c } : x)))} />
                  {t("必须评审")}
                </label>
              )}
              <Button variant="ghost" size="icon-sm" aria-label={t("移除「{name}」", { name: nameOf(v.userId) })} onClick={() => onChange(value.filter((x) => x.userId !== v.userId))}>
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <MemberPicker id={id} people={options} value="" onChange={(uid) => uid && onChange([...value, { userId: uid, required: true }])} label={t("添加评审人")} placeholder={t("添加评审人")} />
    </div>
  );
}
