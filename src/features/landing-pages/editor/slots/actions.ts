/**
 * 工具条与右键菜单共用的动作清单（参照 frontend-base v4Toolbar / v4CanvasSlots 的口径）：按选中元素的种类（describe()）决定有哪些动作、
 * 哪些置灰（canGroup / canUngroup、区块序号）。宿主侧的动作（AI 改文案、替换图片、保存到组件库）交给页面。
 */
import type { ElementInfo, ElementKind, InspectorTab, LpEditorHandle } from "@ptengine/lp-editor";
import { t } from "@/lib/i18n";

export type HostActions = {
  /** 「AI 改文案」：选中的文字作为引用放进 AI 面板，预填「给这段文字三个更好的版本」 */
  aiCopy: (info: ElementInfo) => void;
  replaceImage: () => void;
  /** 「AI 生图」：选中图片的快捷出图卡片（设计 2026-11-19 §6）；size 是选区外框（取最近的比例） */
  aiImage: (info: ElementInfo, size?: { width: number; height: number }) => void;
  saveComponent: (ptId: string) => void;
};

export function kindLabel(kind: ElementKind | string): string {
  switch (kind) {
    case "text":
      return t("lp-kind::文字");
    case "image":
      return t("lp-kind::图片");
    case "video":
      return t("lp-kind::视频");
    case "shape":
      return t("lp-kind::图形");
    case "button":
      return t("lp-kind::按钮");
    case "link":
      return t("lp-kind::链接");
    case "container":
      return t("lp-kind::容器");
    case "section":
      return t("lp-kind::区块");
    case "component":
      return t("lp-kind::组件");
    default:
      return t("lp-kind::元素");
  }
}

/** 页签适用的元素：动画、动作不给区块（与 v4 宿主同口径），样式、设置都给 */
export function tabSupports(tab: InspectorTab, kind: ElementKind | string): boolean {
  return tab === "animation" || tab === "action" ? kind !== "section" : true;
}

export const TEXTUAL = new Set<string>(["text", "button", "link"]);
/** 只是打开面板看的动作：查看者也能用（面板里会改页面的控件另外置灰） */
export const VIEW_ACTIONS = new Set<string>(["style", "animation", "action", "settings", "select-parent"]);

export type Action = {
  key: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
  shortcut?: string;
};

/** 选中元素的动作（主条上的与「更多」里的分开） */
export function selectionActions(handle: LpEditorHandle, host: HostActions): { primary: Action[]; more: Action[]; infos: ElementInfo[] } {
  const infos = handle.describe();
  const multi = infos.length > 1;
  const info = infos[0];
  if (!info) return { primary: [], more: [], infos };
  const kind = info.kind;
  const open = (tab: InspectorTab) => () => handle.openInspector(tab);
  const primary: Action[] = [];
  const more: Action[] = [];
  if (!multi) {
    if (TEXTUAL.has(kind)) primary.push({ key: "edit", label: t("编辑文字"), run: () => handle.rteEnter(info.ptId) });
    if (TEXTUAL.has(kind)) primary.push({ key: "ai", label: t("AI 改文案"), run: () => host.aiCopy(info) });
    if (kind === "image") primary.push({ key: "replace-image", label: t("替换图片"), run: host.replaceImage });
    if (kind === "image") primary.push({ key: "ai-image", label: t("AI 生图"), run: () => host.aiImage(info) });
    primary.push({ key: "style", label: kind === "section" ? t("背景与布局") : t("样式"), run: open("style") });
    if (tabSupports("animation", kind)) primary.push({ key: "animation", label: t("动画"), run: open("animation") });
    if (tabSupports("action", kind)) primary.push({ key: "action", label: t("点击动作"), run: open("action") });
    primary.push({ key: "settings", label: kind === "component" ? t("组件设置") : t("设置"), run: open("settings") });
    if (kind === "section") {
      more.push({ key: "move-up", label: t("区块上移"), run: () => handle.moveSection("up"), disabled: info.sectionIndex <= 0 });
      more.push({ key: "move-down", label: t("区块下移"), run: () => handle.moveSection("down"), disabled: info.sectionIndex >= info.sectionCount - 1 });
      more.push({ key: "add-section", label: t("在后面加一个区块"), run: () => void handle.addSectionAfter(info.ptId) });
    } else {
      more.push({ key: "select-parent", label: t("选中上一层"), run: () => handle.selectParent() });
      more.push({ key: "front", label: t("移到最上层"), run: () => handle.setZOrder("front") });
      more.push({ key: "back", label: t("移到最下层"), run: () => handle.setZOrder("back") });
    }
    if (kind === "section" || kind === "container") more.push({ key: "save-component", label: t("保存到组件库…"), run: () => host.saveComponent(info.ptId) });
  }
  if (multi || kind === "container") {
    const g = handle.canGroup();
    more.push({ key: "group", label: t("组合"), run: () => void handle.group(), disabled: !g.ok, shortcut: "⌘G" });
  }
  if (!multi && kind === "container") {
    const u = handle.canUngroup();
    more.push({ key: "ungroup", label: t("解组"), run: () => handle.ungroup(), disabled: !u.ok, shortcut: "⇧⌘G" });
  }
  more.push({ key: "duplicate", label: t("创建副本"), run: () => handle.duplicate(), shortcut: "⌘D" });
  more.push({ key: "delete", label: t("删除"), run: () => handle.remove(), danger: true, shortcut: "⌫" });
  return { primary, more, infos };
}
