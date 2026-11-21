/**
 * 落地页编辑器宿主的纯函数（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§8；tests/landing-pages-editor.test.ts）：
 *   beforeSend       AI 面板发消息前：本地有没存的改动先存掉（flush），再进 AI 锁定（aiStartTurn）；冲突时不发
 *   editedAction     收到 module_edited：旧的 / 重复的不管；rev 接得上就用 aiApplyBlock 应用同一组 op；只改了 SEO 与分享设置（settingsOnly）且接得上就只接修订号；
 *                    跳号、没有 op 就整份重载
 *   INSERT_ITEMS     顶栏插入组与「+」菜单的项 → lp-editor 的 InsertKind（图形走 startDraw）
 *   slotLabel        样式页签里一个属性的回显：两端一致时一个值；分开时「PC … · 手机 …」
 * React 与编辑器实例的接线在 useLpEditor.ts / editorHost.ts。
 */
import type { InsertKind, PanelPropertyView, ShapeKind } from "@ptengine/lp-editor";
import type { DraftStatus } from "@/features/modules/draftMachine";
import { t } from "@/lib/i18n";

// ── 发送前 ─────────────────────────────────────────────────────────────

export type BeforeSendDeps = {
  status: () => DraftStatus;
  /** useModuleDraft 的 flush：存到没有未保存的改动为止，失败抛出 */
  flush: () => Promise<void>;
  /** 进入 AI 锁定（handle.aiStartTurn） */
  startTurn: () => void;
};

/** 发送前的顺序：冲突 → 抛出（这条不发）；有没存的改动 → 先 flush；最后进 AI 锁定。返回做了哪些步骤（测试与日志用） */
export async function beforeSend(d: BeforeSendDeps): Promise<("flush" | "startTurn")[]> {
  const steps: ("flush" | "startTurn")[] = [];
  if (d.status() === "conflict") throw Object.assign(new Error("conflict"), { status: 409 });
  if (d.status() !== "saved") {
    await d.flush();
    steps.push("flush");
  }
  d.startTurn();
  steps.push("startTurn");
  return steps;
}

// ── AI 锁定 ────────────────────────────────────────────────────────────

/**
 * AI 锁定的两段：pending = 按下发送、运行还没开始；running = 面板报的「这一轮在进行」（发送中或运行中）。
 * 解锁只看运行的真实结束（面板从「在进行」变回「没在跑」：完成、停止、出错、没发出去都是这样）；
 * 面板刚挂上时报的那一次「没在跑」不算结束。safetyTimeout 只是兜底（运行一直没起来），不打断真在跑的运行。
 */
export type AiLock = { pending: boolean; running: boolean };
/** detached：AI 面板的对话视图卸载了（换对话、关编辑器）——之后不会再有它的开始 / 结束，整个锁解开 */
export type AiLockEvent = "send" | "busy" | "idle" | "sendFailed" | "safetyTimeout" | "detached";

export function aiLockNext(s: AiLock, e: AiLockEvent): AiLock {
  switch (e) {
    case "send":
      // 运行中再发（插话）：锁由运行持有，结束就解开
      return s.running ? s : { ...s, pending: true };
    case "busy":
      return { pending: false, running: true };
    case "idle":
      return s.running ? { pending: false, running: false } : s;
    case "sendFailed":
    case "safetyTimeout":
      return { ...s, pending: false };
    case "detached":
      return { pending: false, running: false };
  }
}

// ── AI 改好了一笔 ──────────────────────────────────────────────────────

export type EditedInput = {
  /** 编辑器记下的服务端修订号 */
  localRev: number;
  status: DraftStatus;
  event: { rev: number; baseRev: number; ops?: unknown[]; settingsOnly?: boolean };
};
export type EditedAction = "ignore" | "apply" | "reload" | "conflict" | "adopt";

export function editedAction({ localRev, status, event }: EditedInput): EditedAction {
  // 回放到的旧事件、自己已经有的：不管
  if (event.rev <= localRev) return "ignore";
  // 只改了 SEO 与分享设置（发布页、后台 AI 任务的广播）：草稿没变，不算两边都改了。
  // 本地有没存的改动时不管它（下次保存由服务端认出期间只有设置改动、接着存）；否则接得上就接修订号，接不上整份重载
  if (event.settingsOnly) {
    if (status === "dirty" || status === "saving" || status === "conflict") return "ignore";
    return event.baseRev === localRev ? "adopt" : "reload";
  }
  // 本地还有没存的改动：两边都改了，不合并（横幅给「重新载入」）
  if (status === "dirty" || status === "saving") return "conflict";
  if (status === "conflict") return "ignore";
  // 中间漏了一笔、或者这笔没带 op（例如 module_undo 换回快照）：整份重载，不尝试修补
  if (event.baseRev !== localRev || !Array.isArray(event.ops) || event.ops.length === 0) return "reload";
  return "apply";
}

// ── 插入 ───────────────────────────────────────────────────────────────

export type InsertItem =
  | { key: string; label: string; group: "text" | "basic" | "media" | "component"; kind: InsertKind; needsSrc?: boolean }
  | { key: string; label: string; group: "shape"; shape: ShapeKind };

/** 插入菜单（与 v4 宿主的插入组同一套 kind；图片 / 视频 / 动图要先给地址） */
export function insertItems(): InsertItem[] {
  return [
    { key: "h1", label: t("大标题 H1"), group: "text", kind: "text-h1" },
    { key: "h2", label: t("标题 H2"), group: "text", kind: "text-h2" },
    { key: "h3", label: t("小标题 H3"), group: "text", kind: "text-h3" },
    { key: "h4", label: t("标题 H4"), group: "text", kind: "text-h4" },
    { key: "p", label: t("正文"), group: "text", kind: "text-p" },
    { key: "section", label: t("区块"), group: "basic", kind: "section" },
    { key: "container", label: t("容器"), group: "basic", kind: "container" },
    { key: "button", label: t("按钮"), group: "basic", kind: "button" },
    { key: "link", label: t("链接"), group: "basic", kind: "link" },
    { key: "image", label: t("图片"), group: "media", kind: "image", needsSrc: true },
    { key: "video", label: t("视频"), group: "media", kind: "video", needsSrc: true },
    { key: "gif", label: t("动图"), group: "media", kind: "gif", needsSrc: true },
    { key: "tabs", label: t("选项卡"), group: "component", kind: "component-tabs" },
    { key: "carousel", label: t("轮播"), group: "component", kind: "component-carousel" },
    { key: "faq", label: t("常见问题"), group: "component", kind: "component-faq" },
    { key: "form", label: t("页内表单"), group: "component", kind: "component-form" },
    { key: "countdown", label: t("倒计时"), group: "component", kind: "component-countdown" },
    { key: "rect", label: t("矩形"), group: "shape", shape: "rect" },
    { key: "ellipse", label: t("椭圆"), group: "shape", shape: "ellipse" },
    { key: "line", label: t("线条"), group: "shape", shape: "line" },
    { key: "star", label: t("星形"), group: "shape", shape: "star" },
    { key: "heart", label: t("心形"), group: "shape", shape: "heart" },
  ];
}

/** 菜单项 → InsertKind（图形返回 null：走 startDraw） */
export function insertKindFor(key: string): InsertKind | null {
  const item = insertItems().find((i) => i.key === key);
  return item && item.group !== "shape" ? item.kind : null;
}

// ── 样式页签的回显 ─────────────────────────────────────────────────────

/** 槽里的 class（text-4xl、md:text-6xl、max-md:text-[52px]）→ 给人看的值：去掉断点前缀与属性前缀，任意值去掉方括号 */
export function classValue(cls: string | undefined, prefix: string): string {
  if (!cls) return "";
  let v = cls.replace(/^(md:|max-md:)/, "");
  if (prefix && v.startsWith(prefix)) v = v.slice(prefix.length);
  const m = /^\[(.+)\]$/.exec(v);
  return m ? m[1]!.replace(/_/g, " ") : v;
}

export type SlotLabel = { split: boolean; pc: string; mobile: string; text: string };

/**
 * 一个属性的回显（三槽：base 两端共用；md: PC 覆盖；max-md: 手机独占）：PC 读 md ?? base，手机读 maxMd ?? base。
 * 分开了（split）或两端读出来不一样时写「PC … · 手机 …」，否则一个值；都没设时是空串。
 */
export function slotLabel(view: PanelPropertyView | undefined, prefix: string): SlotLabel {
  const slots = view?.slots ?? {};
  const pc = classValue(slots.md ?? slots.base, prefix);
  const mobile = classValue(slots.maxMd ?? slots.base, prefix);
  const split = !!view?.split || pc !== mobile;
  const text = split ? t("PC {pc} · 手机 {mobile}", { pc: pc || "—", mobile: mobile || "—" }) : pc;
  return { split, pc, mobile, text };
}
