import { Combobox, type ComboOption } from "@/components/Combobox";
import { ROLE_LABEL, type Role } from "@/app/permissions";
import { locale } from "@/lib/i18n";
import { compareNames } from "@/lib/search";

export type PersonLike = { id: string; name: string; email: string; role?: string };

/** 成员的选项：按名字排序；第二行邮箱；行尾角色；邮箱也能搜（名字支持拼音） */
export function memberOptions(people: PersonLike[]): ComboOption[] {
  const lang = locale();
  return [...people]
    .sort((a, b) => compareNames(a.name || a.email, b.name || b.email, lang))
    .map((p) => ({
      value: p.id,
      label: p.name || p.email,
      description: p.email,
      keywords: [p.email],
      leading: (
        <span aria-hidden className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-selected text-caption font-medium text-ink-2">
          {(p.name || p.email).slice(0, 1)}
        </span>
      ),
      aside: p.role ? <span className="shrink-0 text-caption text-ink-3">{ROLE_LABEL[p.role as Role] ?? p.role}</span> : undefined,
    }));
}

/** 选一个成员（分享时添加成员、转交所有权、移除成员时转交资产）：共用的单选搜索下拉 */
export function MemberPicker({
  people,
  value,
  onChange,
  label,
  placeholder,
  ...rest
}: {
  people: PersonLike[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  placeholder?: string;
  id?: string;
}) {
  return <Combobox {...rest} options={memberOptions(people)} value={value} onChange={onChange} label={label} placeholder={placeholder} searchPlaceholder={label} />;
}
