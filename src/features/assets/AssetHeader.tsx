import { useRef, type ReactNode } from "react";
import { ArrowLeft, Download, ExternalLink, MoreHorizontal, Pencil, Share2 } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { isImeComposing } from "@/lib/ime";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** label：完整标签（宽屏触发器、title）；short：窄处触发器与下拉项里的「v3」；hint：下拉项右侧（「当前」/ 存档时间） */
export type VersionOption = { value: string; label: string; short?: string; hint?: string };

/**
 * 资产详情页头（spec §11.2）：返回、名称、描述（可以就地编辑）、来自会话、版本选择、下载、新窗口、⋯ 删除。
 * 只负责显示；请求由 AssetDetailPage 发。正在编辑的描述（editing）也由 AssetDetailPage 持有（终审 M2）：没保存就离开要先确认，
 * 删除资产后跳走前要放行，这两件事都在页面上做。Esc 和「取消」走 onCancelEdit，有改动时同样先确认。
 */
export function AssetHeader({
  name,
  source = null,
  meta,
  exposure,
  description,
  canEdit,
  blockedFor,
  editing,
  onEdit,
  onCancelEdit,
  savingDescription,
  onSaveDescription,
  session,
  onOpenSession,
  versionValue,
  versionOptions,
  versionsLoading,
  onVersion,
  onBack,
  onDownload,
  onOpenWindow,
  onDelete,
  onShare,
  onTransfer,
  onRename,
  deleteLabel = t("删除"),
}: {
  name: string;
  /** 来源段（assetSourceLabel）：null = 没有来源，不显示（UX 审查 #3） */
  source?: string | null;
  /** 版本与更新时间 */
  meta: string;
  /** 公开范围（ExposureLabel）：接在 meta 后面 */
  exposure?: ReactNode;
  description: string;
  canEdit: boolean;
  /** 用这段描述更新时，请求体会不会超过服务端上限；超过时返回可见的原因（裁定 M3-5） */
  blockedFor: (description: string) => string | null;
  /** 正在编辑的描述；null 表示没在编辑 */
  editing: string | null;
  /** 开始编辑、输入、保存成功后结束编辑（null） */
  onEdit: (value: string | null) => void;
  /** Esc、「取消」：有改动时由页面先确认 */
  onCancelEdit: () => void;
  savingDescription: boolean;
  onSaveDescription: (description: string) => Promise<boolean>;
  session: "none" | "ok" | "deleted" | "unknown";
  onOpenSession: () => void;
  versionValue: string;
  /** 不给时不显示版本选择（已发布应用：版本是应用自己的发布版本，在应用页的「版本历史」里看和回滚） */
  versionOptions?: VersionOption[];
  versionsLoading: boolean;
  onVersion: (value: string) => void;
  onBack: () => void;
  onDownload: () => void;
  onOpenWindow: () => void;
  onDelete: () => void;
  /** 有管理权限时给：打开分享对话框 */
  onShare?: () => void;
  /** 资产的所有者或工作空间所有者：转移所有权 */
  onTransfer?: () => void;
  /** 能编辑、看的是当前版本时给：重命名 */
  onRename?: () => void;
  deleteLabel?: string;
}) {
  const editBlockedReason = blockedFor(description);
  const saveBlockedReason = editing === null ? null : blockedFor(editing);
  // 能不能提交（参照 memory.ts 的 canSubmitMemory：只读、没有改动、正在忙、被禁止修改，都不该被 Enter 隐式提交或点「保存」触发）
  const canSubmit = canEdit && editing !== null && !savingDescription && !saveBlockedReason && editing !== description;
  // 挡住重入：按 Enter、点「保存」都可能在保存进行中再触发一次（同一个教训见 MemoryDrawer.tsx）
  const submitting = useRef(false);
  const save = async () => {
    if (!canSubmit || submitting.current || editing === null) return;
    submitting.current = true;
    try {
      if (await onSaveDescription(editing)) onEdit(null);
    } finally {
      submitting.current = false;
    }
  };
  return (
    <header aria-label={t("资产页头")} data-slot="page-bar" className="flex flex-col gap-2 border-b border-divider px-3 pt-4 pb-3 sm:px-6">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回资产库")} onClick={onBack}>
          <ArrowLeft />
        </Button>
        {/* lg 以下：名称独占一行，来源与元信息换到下面（640 宽横排会把名称挤成一个字，UX 审查 #2）；名称留最小宽度 */}
        <div className="flex min-w-[7rem] flex-1 flex-col lg:flex-row lg:items-center lg:gap-2">
          <h1 className="m-0 min-w-[6rem] truncate font-serif text-title-sm font-semibold text-ink lg:max-w-[50%]" title={name}>{name}</h1>
          {/* 两组：来源与会话一组、版本时间与公开范围一组；放不下时整组换行，不在行首留「·」 */}
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption text-ink-3">
            {(source || session !== "none") && (
              <span className="flex shrink-0 items-center gap-x-1">
                {source && <span>{source}</span>}
                {/* 「Kumi · 来自会话 ↗」挨着写：来源和那次会话是同一件事 */}
                {session !== "none" && (
                  <>
                    {source && <span aria-hidden>·</span>}
                    <Button variant="link" size="sm" className="h-auto p-0 text-caption" disabled={session === "deleted"} onClick={onOpenSession}>
                      {t("来自会话 ↗")}
                    </Button>
                    {session === "deleted" && <span className="text-caption text-ink-3">{t("会话已删除")}</span>}
                  </>
                )}
              </span>
            )}
            <span className="flex min-w-0 items-center gap-x-1">
              <span className="min-w-0 truncate" title={meta}>
                {meta}
              </span>
              {exposure && <span className="flex shrink-0 items-center gap-1">· {exposure}</span>}
            </span>
          </span>
        </div>
        {versionOptions && (
          <div className="w-20 shrink-0 lg:w-52">
            <VersionPick value={versionValue} onChange={onVersion} options={versionOptions} disabled={versionsLoading} />
          </div>
        )}
        {onShare && (
          <Button variant="ghost" size="sm" onClick={onShare} aria-label={t("分享")}>
            <Share2 />
            <span className="hidden sm:inline">{t("分享")}</span>
          </Button>
        )}
        {/* 下载、新窗口只放图标：英文 / 日文的按钮字更长，会把名称挤没 */}
        <Button variant="ghost" size="icon-sm" className="hidden sm:inline-flex" aria-label={t("下载")} title={t("下载")} onClick={onDownload}>
          <Download />
        </Button>
        <Button variant="ghost" size="icon-sm" className="hidden sm:inline-flex" aria-label={t("新窗口")} title={t("新窗口")} onClick={onOpenWindow}>
          <ExternalLink />
        </Button>
        {/* 宽屏只在能重命名、转移或删除时有 ⋯；窄屏的 ⋯ 还装着下载、新窗口 */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className={cn(!(canEdit || onTransfer || onRename) && "sm:hidden")} aria-label={t("资产操作")}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[200px]">
            <DropdownMenuItem className="sm:hidden" onSelect={onDownload}>
              <Download />
              {t("下载")}
            </DropdownMenuItem>
            <DropdownMenuItem className="sm:hidden" onSelect={onOpenWindow}>
              <ExternalLink />
              {t("新窗口")}
            </DropdownMenuItem>
            {(canEdit || onTransfer || onRename) && <DropdownMenuSeparator className="sm:hidden" />}
            {onRename && <DropdownMenuItem onSelect={onRename}>{t("重命名")}</DropdownMenuItem>}
            {onTransfer && <DropdownMenuItem onSelect={onTransfer}>{t("转移所有权…")}</DropdownMenuItem>}
            {canEdit && (
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                {deleteLabel}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {editing === null ? (
        <div className="flex flex-wrap items-center gap-2 pl-9">
          <p className="m-0 min-w-0 text-ui text-ink-2">{description || <span className="text-ink-3">{t("没有描述")}</span>}</p>
          {canEdit && (
            <Button variant="ghost" size="sm" disabled={!!editBlockedReason} onClick={() => onEdit(description)}>
              <Pencil />
              {t("编辑描述")}
            </Button>
          )}
          {canEdit && editBlockedReason && <span className="text-caption text-ink-3">{editBlockedReason}</span>}
        </div>
      ) : (
        <form
          className="flex items-center gap-2 pl-9"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            void save();
          }}
        >
          <Input
            autoFocus
            aria-label={t("资产描述")}
            className="max-w-xl"
            value={editing}
            maxLength={500}
            onChange={(e) => onEdit(e.target.value)}
            onKeyDown={(e) => {
              // 输入法变换中：Esc 是取消变换、Enter 是确定候选，都不能当成取消编辑 / 提交（日文评审 #2）
              if (isImeComposing(e)) {
                if (e.key === "Enter") e.preventDefault();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                onCancelEdit();
              }
            }}
            placeholder={t("一句话说明它是什么")}
          />
          <span className="text-micro tabular-nums text-ink-3">{editing.length} / 500</span>
          <Button type="button" size="sm" variant="secondary" disabled={savingDescription} onClick={onCancelEdit}>
            {t("取消")}
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit}>
            {savingDescription && <Spinner aria-hidden className="size-3.5" />}
            {savingDescription ? t("保存中…") : t("保存")}
          </Button>
          {/* 「保存」禁用的原因写成可见文字：太大改不了优先；没有改动时与各抽屉底栏同一句（终审 M3） */}
          {saveBlockedReason ? (
            <span className="text-caption text-ink-3">{saveBlockedReason}</span>
          ) : (
            editing === description && <span className="text-caption text-ink-3">{t("没有需要保存的更改")}</span>
          )}
        </form>
      )}
    </header>
  );
}

/** 版本选择：触发器在 lg 以下只显示「v3」，完整标签放 title；下拉项写「v3」+ 右侧「当前」/ 存档时间（UX 审查 #1） */
function VersionPick({ value, onChange, options, disabled }: { value: string; onChange: (v: string) => void; options: VersionOption[]; disabled: boolean }) {
  const picked = options.find((o) => o.value === value) ?? options[0];
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger className="w-full" aria-label={t("查看版本")} title={picked?.label}>
        <SelectValue>
          {picked && (
            <>
              <span className="lg:hidden">{picked.short ?? picked.label}</span>
              <span className="hidden lg:inline">{picked.label}</span>
            </>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="end" className="max-w-[calc(100vw-1rem)]">
        {options.map((o) => (
          <SelectItem value={o.value} key={o.value} hint={o.hint}>
            {o.short ?? o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
