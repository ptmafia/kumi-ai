import type { CardActionState } from "../../../../shared/card-action";
import type { CardType, ChannelWarning, ResolvedCard } from "../../../../shared/cards/types";

/**
 * 每种卡片正文的 props：核对后的卡片、是否降级为文字（有数字没对上出处）、用户在卡片上的状态（选择、打星、批注、采纳 / 忽略）、
 * 只读（查看者、资产详情、已经发出去的卡片动作之后仍可再选）。确认卡上的预览也用这些正文（preview=true：不显示选择类交互）。
 */
export type BodyProps<T extends CardType = CardType> = {
  card: ResolvedCard<T>;
  degraded: boolean;
  /** 没找到出处的数字的路径（data/rows/0/cost 这种写法）：表格只标这几个格子 */
  unverified?: ReadonlySet<string>;
  state: CardActionState;
  setState: (fn: (s: CardActionState) => CardActionState) => void;
  readOnly: boolean;
  /** 字段路径 → 渠道提示（标在对应字段上） */
  warnAt?: (path: string) => ChannelWarning | undefined;
};

export const toggleSelected = (s: CardActionState, id: string, single: boolean): CardActionState => {
  const cur = s.selected ?? [];
  const on = cur.includes(id);
  return { ...s, selected: single ? (on ? [] : [id]) : on ? cur.filter((x) => x !== id) : [...cur, id] };
};
