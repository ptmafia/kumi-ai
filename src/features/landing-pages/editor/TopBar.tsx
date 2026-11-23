import type { ReactNode, Ref } from "react";
import { Focus, Maximize, ArrowLeft, Rows3, BarChart3, ClipboardCheck, Ellipsis, Eye, History, Monitor, PanelRight, PencilLine, Redo2, Send, Settings2, Smartphone, TriangleAlert, Undo2, X } from "lucide-react";
import type { Device, LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { DraftStatus } from "@/features/modules/draftMachine";
import { saveText } from "@/features/forms/editor/EditorTopBar";
import { InsertMenu, type MediaKind } from "./InsertMenu";
import type { OnsiteInsertItem } from "./onsiteModel";
import { PreviewFramesButton } from "./PreviewFrames";

/**
 * 落地页编辑器顶栏（静态稿 06）：← 落地页、名称、保存状态、阻止发布计数、撤销 / 重做、插入组、PC / 手机（焦点帧）、＋ 画布、
 * 「区块数据」开关（与 PC / 手机同一行，默认关；Task 15）、页面检查、预览、版本、数据、发布…、「⋯」更多（新建 A/B 测试）、AI 面板开关（窄时）。宽度不够时（compact）插入组收成一个菜单，次要按钮只留图标。
 * 这一页有没结束的 A/B 测试时中间多「原版 | 版本 B」切换（variantSwitch）；在版本 B 里（variant）页面检查、阻止发布计数、版本、区块数据都是原版的事，收起，
 * 「发布…」换成「测试设置」（发布测试在设置抽屉里，Task 22 接上）。没有测试时顶栏不变。
 */
export function TopBar(p: {
  name: string;
  handle: LpEditorHandle | null;
  status: DraftStatus;
  saveError: string | null;
  showSave: boolean;
  blocking: number;
  canUndo: boolean;
  canRedo: boolean;
  editable: boolean;
  preview: boolean;
  compact: boolean;
  previewFrames: number[];
  onMedia: (kind: MediaKind) => void;
  onBack: () => void;
  onCheck: () => void;
  onPreview: () => void;
  onVersions: () => void;
  onPublish: () => void;
  onData: () => void;
  canPublish: boolean;
  aiToggle?: { open: boolean; onToggle: () => void };
  /** 区块数据层开关（画布上每个区块旁显示 Ptengine 数据；快捷键 D） */
  dataToggle?: { on: boolean; onToggle: () => void; ref?: Ref<HTMLButtonElement> };
  /** 「原版 | 版本 B」切换（这一页有没结束的 A/B 测试时） */
  variantSwitch?: ReactNode;
  /** 正在看版本 B：顶栏右侧换成「测试设置」 */
  variant?: { settingsOpen: boolean; onSettings: () => void };
  /** 「⋯」菜单里的项（DropdownMenuItem）；没有时不放这个按钮 */
  more?: ReactNode;
}) {
  const inB = !!p.variant;
  const s = saveText(p.status, p.saveError);
  const focus: Device | null = p.handle?.focusFrame() ?? null;
  const icon = p.compact ? "icon-sm" : "sm";
  return (
    <header data-slot="page-bar" aria-label={t("落地页编辑器")} className="flex h-12 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3" data-lp-topbar>
      <Button variant="ghost" size={icon} aria-label={t("返回落地页列表")} onClick={p.onBack}>
        <ArrowLeft />
        {!p.compact && t("落地页")}
      </Button>
      <h1 className="m-0 max-w-[220px] min-w-0 shrink truncate text-ui font-medium text-ink" title={p.name}>
        {p.name}
      </h1>
      {p.showSave && (
        <span
          role="status"
          data-save-status={p.status}
          className={cn("flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro", s.tone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-surface-2 text-ink-3")}
        >
          {s.tone === "busy" && <Spinner className="size-3" />}
          {p.compact && s.tone === "ok" ? t("已保存") : s.text}
        </span>
      )}
      {p.blocking > 0 && !inB && (
        <button
          type="button"
          onClick={p.onCheck}
          data-lp-blocking={p.blocking}
          className="relative hit-area flex shrink-0 items-center gap-1 rounded-full bg-warn-bg px-2 py-0.5 text-micro text-warn-fg outline-none transition-colors duration-fast hover:bg-warn-bg/80 focus-visible:shadow-focus"
        >
          <TriangleAlert aria-hidden className="size-3" />
          {t("{n} 项阻止发布", { n: p.blocking })}
        </button>
      )}
      {!p.preview && (
        <>
          <div className="ml-1 flex shrink-0 items-center">
            <Button variant="ghost" size="icon-sm" aria-label={t("撤销（⌘Z）")} title={t("撤销（⌘Z）")} disabled={!p.canUndo} onClick={() => p.handle?.undo()} data-lp-undo>
              <Undo2 />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t("重做（⇧⌘Z）")} title={t("重做（⇧⌘Z）")} disabled={!p.canRedo} onClick={() => p.handle?.redo()} data-lp-redo>
              <Redo2 />
            </Button>
          </div>
          <InsertMenu handle={p.handle} disabled={!p.editable} compact={p.compact} onMedia={p.onMedia} />
        </>
      )}
      <div className="@container/abswitch flex min-w-0 flex-1 justify-center">{p.variantSwitch}</div>
      {!p.preview && p.handle && (
        <div className="flex shrink-0 items-center gap-1">
          <div role="radiogroup" aria-label={t("在哪一端改")} className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5">
            {(["pc", "mobile"] as const).map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={focus === d}
                title={d === "pc" ? t("改 PC 端（1920）：两端没分开的样式两端一起变") : t("改手机端（375）：两端没分开的样式两端一起变")}
                onClick={() => p.handle?.setFocusFrame(d)}
                data-lp-focus={d}
                className={cn(
                  "relative hit-area flex items-center gap-1 rounded-xs px-2 py-0.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus",
                  focus === d && "bg-surface font-medium text-ink",
                )}
              >
                {d === "pc" ? <Monitor aria-hidden className="size-3.5" /> : <Smartphone aria-hidden className="size-3.5" />}
                {!p.compact && (d === "pc" ? "PC 1920" : t("手机 375"))}
              </button>
            ))}
          </div>
          <PreviewFramesButton handle={p.handle} widths={p.previewFrames} compact={p.compact} />
          {p.dataToggle && !inB && (
            <Button
              ref={p.dataToggle.ref}
              variant={p.dataToggle.on ? "primary" : "ghost"}
              size={icon}
              aria-pressed={p.dataToggle.on}
              aria-keyshortcuts="D"
              aria-label={t("区块数据")}
              title={p.dataToggle.on ? t("关闭区块数据（D）") : t("区块数据：在画布上看每个区块的曝光率、停留和流失（D）")}
              onClick={p.dataToggle.onToggle}
              data-lp-data-toggle={p.dataToggle.on ? "on" : "off"}
            >
              <Rows3 />
              {!p.compact && t("区块数据")}
            </Button>
          )}
        </div>
      )}
      {!p.preview && !inB && (
        <Button variant="secondary" size={icon} aria-label={t("页面检查")} title={t("页面检查")} onClick={p.onCheck} data-lp-check>
          <ClipboardCheck />
          {!p.compact && t("页面检查")}
        </Button>
      )}
      {/* 预览里回去的按钮按权限叫：能改的人「回到编辑」，只能查看的人「退出预览」（回到只读画布，没有编辑暗示） */}
      <Button variant={p.preview ? "primary" : "secondary"} size={icon} aria-label={p.preview ? (p.canPublish ? t("回到编辑") : t("退出预览")) : t("预览")} onClick={p.onPreview} data-lp-preview>
        {p.preview ? p.canPublish ? <PencilLine /> : <X /> : <Eye />}
        {!p.compact && (p.preview ? (p.canPublish ? t("回到编辑") : t("退出预览")) : t("预览"))}
      </Button>
      {!inB && (
        <Button variant="secondary" size={icon} aria-label={t("版本")} title={t("版本")} onClick={p.onVersions} data-lp-versions>
          <History />
          {!p.compact && t("版本")}
        </Button>
      )}
      <Button variant="secondary" size={icon} aria-label={t("数据")} title={t("数据")} onClick={p.onData} data-lp-data>
        <BarChart3 />
        {!p.compact && t("数据")}
      </Button>
      {p.variant ? (
        <Button variant={p.variant.settingsOpen ? "primary" : "secondary"} size="sm" aria-pressed={p.variant.settingsOpen} onClick={p.variant.onSettings} data-abtest-settings-toggle>
          <Settings2 />
          {t("测试设置")}
        </Button>
      ) : (
        <Button variant={p.canPublish ? "primary" : "secondary"} size="sm" onClick={p.onPublish} data-lp-publish>
          <Send />
          {p.canPublish ? t("发布…") : t("发布与分享")}
        </Button>
      )}
      {p.more && !p.preview && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t("更多")} title={t("更多")} data-lp-more>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {p.more}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {p.aiToggle && !p.preview && (
        <Button variant={p.aiToggle.open ? "primary" : "secondary"} size="sm" aria-pressed={p.aiToggle.open} onClick={p.aiToggle.onToggle} data-lp-ai-toggle>
          <PanelRight />
          {t("AI")}
        </Button>
      )}
    </header>
  );
}

/**
 * 弹窗画布的顶栏（mode: "onsite"，计划 2026-11-22-ptengine-native Task 27；静态稿 p5-03）：← 站内触达、名称、形式、保存状态、撤销 / 重做、
 * 弹窗组件集的插入组、PC 1440 / 手机 375（焦点帧）、「弹窗设置」（位置、遮罩、尺寸、外观）、「检查」（发布前检查，带阻止数）、预览、AI（窄时）。
 * 右侧 publish：站内触达的状态与「发布… / 更新投放… / 停止…」（src/features/onsite/PublishControl.tsx，Task 29）；投放页签、数据页签在 Task 30 / 31。
 */
export function OnsiteTopBar(p: {
  name: string;
  formLabel: string;
  handle: LpEditorHandle | null;
  status: DraftStatus;
  saveError: string | null;
  showSave: boolean;
  canUndo: boolean;
  canRedo: boolean;
  editable: boolean;
  preview: boolean;
  compact: boolean;
  blocking: number;
  onBack: () => void;
  onInsert: (item: OnsiteInsertItem) => void;
  settings: { open: boolean; onToggle: () => void };
  check: { open: boolean; onToggle: () => void };
  /** 画布看法：聚焦弹窗（默认）/ 看整页 */
  view: { mode: "popup" | "page"; onChange: (m: "popup" | "page") => void };
  onPreview: () => void;
  canEdit: boolean;
  aiToggle?: { open: boolean; onToggle: () => void };
  /** 状态与发布区（站内触达的发布 / 更新投放 / 停止，Task 29） */
  publish?: ReactNode;
  /** 编辑页的页签「创意 | 投放 | 数据」（Task 30）；不在「创意」时只留返回、形式、名字、页签与发布区 */
  tabs?: ReactNode;
  creative?: boolean;
  /** A/B「两版创意」的「原版 | 版本 B」（Task 32）：只在创意页签、不在预览时 */
  variant?: ReactNode;
}) {
  const s = saveText(p.status, p.saveError);
  const focus: Device | null = p.handle?.focusFrame() ?? null;
  const icon = p.compact ? "icon-sm" : "sm";
  const tools = p.creative !== false && !p.preview;
  return (
    <header data-slot="page-bar" aria-label={t("站内触达编辑器")} className="flex h-12 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3" data-lp-topbar data-lp-onsite-topbar>
      <Button variant="ghost" size="sm" aria-label={t("返回资产库")} title={t("返回资产库")} onClick={p.onBack}>
        <ArrowLeft />
        {t("kind::站内触达")}
      </Button>
      <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-3" data-onsite-form-label>
        {p.formLabel}
      </span>
      <h1 className="m-0 max-w-[220px] min-w-0 shrink truncate text-ui font-medium text-ink" title={p.name}>
        {p.name}
      </h1>
      {p.showSave && p.creative !== false && (
        <span role="status" data-save-status={p.status} className={cn("flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro", s.tone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-surface-2 text-ink-3")}>
          {s.tone === "busy" && <Spinner className="size-3" />}
          {p.compact && s.tone === "ok" ? t("已保存") : s.text}
        </span>
      )}
      {tools && (
        <>
          <div className="ml-1 flex shrink-0 items-center">
            <Button variant="ghost" size="icon-sm" aria-label={t("撤销（⌘Z）")} title={t("撤销（⌘Z）")} disabled={!p.canUndo} onClick={() => p.handle?.undo()} data-lp-undo>
              <Undo2 />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t("重做（⇧⌘Z）")} title={t("重做（⇧⌘Z）")} disabled={!p.canRedo} onClick={() => p.handle?.redo()} data-lp-redo>
              <Redo2 />
            </Button>
          </div>
          <InsertMenu handle={p.handle} disabled={!p.editable} compact={p.compact} onMedia={() => undefined} onsite={p.onInsert} />
        </>
      )}
      {p.tabs && !p.preview && <div className={cn("shrink-0", p.creative === false && "ml-2")}>{p.tabs}</div>}
      {p.variant && tools && <div className="shrink-0">{p.variant}</div>}
      <div className="min-w-0 flex-1" />
      {tools && p.handle && (
        <div role="radiogroup" aria-label={t("在哪一端改")} className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5">
          {(["pc", "mobile"] as const).map((d) => (
            <button
              key={d}
              type="button"
              role="radio"
              aria-checked={focus === d}
              title={d === "pc" ? t("PC 端（1440）：弹窗按真实尺寸叠在页面上") : t("手机端（375）：默认底部小弹窗，不带遮罩")}
              onClick={() => p.handle?.setFocusFrame(d)}
              data-lp-focus={d}
              className={cn("relative hit-area flex items-center gap-1 rounded-xs px-2 py-0.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus", focus === d && "bg-surface font-medium text-ink")}
            >
              {d === "pc" ? <Monitor aria-hidden className="size-3.5" /> : <Smartphone aria-hidden className="size-3.5" />}
              {!p.compact && (d === "pc" ? "PC 1440" : t("手机 375"))}
            </button>
          ))}
        </div>
      )}
      {tools && p.handle && (
        <div role="radiogroup" aria-label={t("画布看法")} className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5" data-onsite-view={p.view.mode}>
          {(["popup", "page"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={p.view.mode === m}
              title={m === "popup" ? t("聚焦弹窗：按真实大小看弹窗，露出周围的页面") : t("看整页：整个屏幕缩放到放得下")}
              onClick={() => p.view.onChange(m)}
              data-onsite-view-option={m}
              className={cn("relative hit-area flex items-center gap-1 rounded-xs px-2 py-0.5 text-caption text-ink-3 outline-none transition-colors duration-fast hover:text-ink focus-visible:shadow-focus", p.view.mode === m && "bg-surface font-medium text-ink")}
            >
              {m === "popup" ? <Focus aria-hidden className="size-3.5" /> : <Maximize aria-hidden className="size-3.5" />}
              {!p.compact && (m === "popup" ? t("聚焦弹窗") : t("看整页"))}
            </button>
          ))}
        </div>
      )}
      {tools && (
        <Button variant={p.settings.open ? "primary" : "secondary"} size={icon} aria-pressed={p.settings.open} aria-label={t("弹窗设置")} title={t("位置、遮罩、尺寸、外观")} onClick={p.settings.onToggle} data-onsite-settings-toggle>
          <Settings2 />
          {!p.compact && t("弹窗设置")}
        </Button>
      )}
      {tools && (
        <Button variant={p.check.open ? "primary" : "secondary"} size={icon} aria-pressed={p.check.open} aria-label={p.blocking ? t("检查：{n} 项阻止发布", { n: p.blocking }) : t("检查")} title={t("发布前检查")} onClick={p.check.onToggle} data-onsite-check-toggle={p.blocking}>
          {p.blocking ? <TriangleAlert className="text-warn-fg" /> : <ClipboardCheck />}
          {!p.compact && (p.blocking ? t("{n} 项阻止发布", { n: p.blocking }) : t("检查"))}
        </Button>
      )}
      {p.creative !== false && <Button variant={p.preview ? "primary" : "secondary"} size={icon} aria-label={p.preview ? (p.canEdit ? t("回到编辑") : t("退出预览")) : t("预览")} onClick={p.onPreview} data-lp-preview>
        {p.preview ? p.canEdit ? <PencilLine /> : <X /> : <Eye />}
        {!p.compact && (p.preview ? (p.canEdit ? t("回到编辑") : t("退出预览")) : t("预览"))}
      </Button>}
      {p.aiToggle && tools && (
        <Button variant={p.aiToggle.open ? "primary" : "secondary"} size="sm" aria-pressed={p.aiToggle.open} onClick={p.aiToggle.onToggle} data-lp-ai-toggle>
          <PanelRight />
          {t("AI")}
        </Button>
      )}
      {p.publish}
    </header>
  );
}
