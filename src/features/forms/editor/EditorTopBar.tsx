import { ArrowLeft, BarChart3, Download, Eye, History, PanelRight, PencilLine, Redo2, Send, Undo2 } from "lucide-react";
import { LOCALE_NAMES, type Locale } from "../../../../shared/forms/form.ts";
import type { FormTab } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { DraftStatus } from "@/features/modules/draftMachine";

export type EditorPane = "edit" | "logic" | "theme" | "languages";

/** 顶栏里的保存状态：一句人话（不只是一个点） */
export function saveText(status: DraftStatus, error: string | null): { text: string; tone: "ok" | "busy" | "warn" } {
  if (status === "conflict") return { text: t("别处改过了"), tone: "warn" };
  if (status === "saving") return { text: t("正在保存…"), tone: "busy" };
  if (status === "dirty") return error ? { text: t("没存上，正在重试"), tone: "warn" } : { text: t("有改动，马上保存"), tone: "busy" };
  return { text: t("草稿 · 已自动保存"), tone: "ok" };
}

/**
 * 编辑器顶栏（静态稿 03 / 04）：← 表单、名字、保存状态、编辑 / 逻辑 / 外观 / 语言、撤销重做、语言切换（多语言时）、预览、版本、导出、数据、发布…、AI 面板开关（窄时）。
 * 在发布 / 分析页时：中间换成「发布 | 分析」，右边只留「回到编辑」。
 * 页面宽度不够时（compact）按钮只留图标（悬停与读屏仍有名字）。
 */
export function EditorTopBar(p: {
  name: string;
  tab: FormTab;
  onTab: (tab: FormTab) => void;
  status: DraftStatus;
  saveError: string | null;
  showSave: boolean;
  locales: Locale[];
  locale: Locale;
  onLocale: (l: Locale) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onVersions: () => void;
  onExport: () => void;
  onBack: () => void;
  compact: boolean;
  aiToggle?: { open: boolean; onToggle: () => void };
  /** 能发布（编辑权限）：不能时「发布…」换成次要样式的「发布与分享」（只看链接、状态） */
  canPublish: boolean;
}) {
  const s = saveText(p.status, p.saveError);
  const preview = p.tab === "preview";
  const outside = p.tab === "publish" || p.tab === "analytics";
  const pane = (["edit", "logic", "theme", "languages"] as const).includes(p.tab as EditorPane) ? (p.tab as EditorPane) : "edit";
  return (
    <header data-slot="page-bar" aria-label={t("表单编辑器")} className="flex h-12 shrink-0 items-center gap-2 border-b border-divider bg-surface px-3">
      <Button variant="ghost" size={p.compact ? "icon-sm" : "sm"} aria-label={t("返回表单列表")} onClick={p.onBack}>
        <ArrowLeft />
        {!p.compact && t("表单")}
      </Button>
      <h1 className="m-0 min-w-0 shrink truncate text-ui font-medium text-ink" title={p.name}>
        {p.name}
      </h1>
      {p.showSave && !outside && (
        <span
          role="status"
          data-save-status={p.status}
          className={cn("flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-micro", s.tone === "warn" ? "bg-warn-bg text-warn-fg" : "bg-surface-2 text-ink-3")}
        >
          {s.tone === "busy" && <Spinner className="size-3" />}
          {p.compact && s.tone === "ok" ? t("已保存") : s.text}
        </span>
      )}
      {outside && (
        <div className="ml-2 shrink-0">
          <Segmented
            aria-label={t("发布与分析")}
            value={p.tab as "publish" | "analytics"}
            onChange={(v) => p.onTab(v)}
            options={[
              { value: "publish", label: t("form-tab::发布") },
              { value: "analytics", label: t("form-tab::分析") },
            ]}
          />
        </div>
      )}
      {!preview && !outside && (
        <div className="ml-2 shrink-0">
          <Segmented
            aria-label={t("编辑器页签")}
            value={pane}
            onChange={(v) => p.onTab(v)}
            options={[
              { value: "edit", label: t("form-pane::编辑") },
              { value: "logic", label: t("form-pane::逻辑") },
              { value: "theme", label: t("form-pane::外观") },
              { value: "languages", label: t("form-pane::语言") },
            ]}
          />
        </div>
      )}
      <div className="min-w-0 flex-1" />
      {/* 入口按权限：能改的人「回到编辑」；只能查看的人「查看表单」（进只读编辑器），不出现编辑暗示 */}
      {outside && (
        <Button variant="secondary" size="sm" onClick={() => p.onTab("edit")} title={p.canPublish ? undefined : t("只读打开：能看题目、逻辑和外观，不能改")} data-editor-back-edit={p.canPublish ? "edit" : "view"}>
          {p.canPublish ? <PencilLine /> : <Eye />}
          {p.canPublish ? t("回到编辑") : t("查看表单")}
        </Button>
      )}
      {!preview && !outside && (
        <div className="flex shrink-0 items-center">
          <Button variant="ghost" size="icon-sm" aria-label={t("撤销（⌘Z）")} title={t("撤销（⌘Z）")} disabled={!p.canUndo} onClick={p.onUndo} data-editor-undo>
            <Undo2 />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("重做（⇧⌘Z）")} title={t("重做（⇧⌘Z）")} disabled={!p.canRedo} onClick={p.onRedo}>
            <Redo2 />
          </Button>
        </div>
      )}
      {p.locales.length > 1 && !outside && (
        <div className="shrink-0">
          <Segmented aria-label={t("预览与编辑的语言")} value={p.locale} onChange={p.onLocale} options={p.locales.map((l) => ({ value: l, label: p.compact ? l.slice(0, 2) : LOCALE_NAMES[l] }))} />
        </div>
      )}
      {!outside && (
        <>
      <Button variant={preview ? "primary" : "secondary"} size={p.compact ? "icon-sm" : "sm"} aria-label={preview ? (p.canPublish ? t("回到编辑") : t("退出预览")) : t("预览")} onClick={() => p.onTab(preview ? "edit" : "preview")} data-editor-preview>
        <Eye />
        {!p.compact && (preview ? (p.canPublish ? t("回到编辑") : t("退出预览")) : t("预览"))}
      </Button>
      <Button variant="secondary" size={p.compact ? "icon-sm" : "sm"} aria-label={t("版本")} onClick={p.onVersions}>
        <History />
        {!p.compact && t("版本")}
      </Button>
      <Button variant="secondary" size={p.compact ? "icon-sm" : "sm"} aria-label={t("导出")} onClick={p.onExport} data-form-export>
        <Download />
        {!p.compact && t("导出")}
      </Button>
          <Button variant="secondary" size={p.compact ? "icon-sm" : "sm"} aria-label={t("数据")} onClick={() => p.onTab("analytics")} data-editor-analytics>
            <BarChart3 />
            {!p.compact && t("数据")}
          </Button>
          {/* 主操作在窄时也留文字 */}
          <Button variant={p.canPublish ? "primary" : "secondary"} size="sm" onClick={() => p.onTab("publish")} data-editor-publish>
            <Send />
            {p.canPublish ? t("发布…") : t("发布与分享")}
          </Button>
        </>
      )}
      {p.aiToggle && !preview && !outside && (
        <Button variant={p.aiToggle.open ? "primary" : "secondary"} size="sm" aria-pressed={p.aiToggle.open} onClick={p.aiToggle.onToggle} data-editor-ai-toggle>
          <PanelRight />
          {t("AI")}
        </Button>
      )}
    </header>
  );
}
