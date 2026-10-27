/**
 * 「等你处理」的来源注册（契约 docs/superpowers/specs/2026-10-26-decision-contract.md）。
 *
 * 每一类事项一个来源：在 server/decisions/sources/ 下建一个文件，模块顶层调用 registerDecisionSource，再在 sources/index.ts 加一行 import。
 * 决策台（./service.ts）第一次用到时加载 sources/index.ts，所以来源不用别处再引用。
 *
 *   list    按这个人的身份（ctx）列出他现在要定的事——只给他有权限拍板的；一类出错不影响别的（决策台记成 gaps，界面写「这部分暂时取不到」）。
 *   decide  执行拍板（决策台已经确认这件事此刻还在他的清单里、按钮存在、要写的话写了）；返回这一行收起后写什么、怎么撤回。
 *           出错用 fail(状态码, "文案", 参数) 抛出，文案三语有译文；决策台不写回执，界面原样显示。
 *   revert  撤回（拿到的是 decide 时返回的 revert.data）；返回撤回后这一行写什么。没有 revert 的来源只能给 undo: "none" 的按钮。
 *   redo    可选：撤回之后又要再做一次（平台操作的「重新暂停」）；decide 返回 redo.label 才会出这个按钮。
 */
import type { Context } from "../store.ts";
import type { DecisionAction, DecisionItem, DecisionKind, DecisionOutcome, DecisionReceipt, DecisionText } from "../../shared/decisions.ts";

export type DecideRequest = {
  item: DecisionItem;
  action: DecisionAction;
  /** 按钮要写一句话时（action.input）用户写的 */
  input?: string;
  /** 这次拍板的回执编号：后台要过一阵才知道结果的（「补上」→ 后台搭建）存下它，完成后调 noteDecisionResult 补写 */
  receiptId: string;
  now: number;
};
export type RevertRequest = { data: unknown; receipt: DecisionReceipt; now: number };

export type DecisionSource = {
  kind: DecisionKind;
  list(ctx: Context, now: number): Promise<DecisionItem[]>;
  decide(ctx: Context, req: DecideRequest): Promise<DecisionOutcome>;
  /** redo: false = 这次没真的做回去（例如恢复要先评审），之后不给「重新做」 */
  revert?(ctx: Context, req: RevertRequest): Promise<{ done: DecisionText; redo?: false }>;
  /** 可选：撤回之后又要再做一次（p2「又要暂停」）。拿到的是撤回时用的那份 revert.data；返回新的结果与撤回方式（回执回到「已执行」） */
  redo?(ctx: Context, req: RevertRequest): Promise<DecisionOutcome>;
  /** 可选：这个人请别人做、还在等的（成员请所有者开通……）——只给进展，不是要他拍板的事；页面上「你在等的」一行 */
  waiting?(ctx: Context, now: number): Promise<{ text: DecisionText; since: number }[]>;
  /** 可选：上一次 list 里有东西还在后台准备（评审的参考正在生成）时，界面过多少毫秒再取一次；没有返回 undefined */
  refreshIn?(ctx: Context): number | undefined;
};

const sources = new Map<DecisionKind, DecisionSource>();

/** 注册一类来源；同一类注册两次是写错了（两个文件管同一类），直接报错 */
export function registerDecisionSource(src: DecisionSource): void {
  if (sources.has(src.kind)) throw new Error(`decision source "${src.kind}" registered twice`);
  sources.set(src.kind, src);
}

export const decisionSources = (): DecisionSource[] => [...sources.values()];
export const decisionSource = (kind: DecisionKind): DecisionSource | undefined => sources.get(kind);

/** 测试用：换掉 / 去掉一类来源（返回原来的，便于还原） */
export function _setDecisionSourceForTests(kind: DecisionKind, src: DecisionSource | null): DecisionSource | undefined {
  const prev = sources.get(kind);
  if (src) sources.set(kind, src);
  else sources.delete(kind);
  return prev;
}
