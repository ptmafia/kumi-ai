import { formatBytes, isPreviewImage } from "../../../shared/attachments";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, AtSign, BookOpen, ChevronUp, CircleAlert, CornerDownLeft, FileText, Paperclip, RotateCw, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { COMPOSER_HINT, SEND_KEY_STORAGE, composerLimitHint, parseSendKey, pasteIntent, pickerPlacement, sendHint, shouldSubmitOnKey, type ComposerMode, type SendKey } from "./composerMode";
import { isImeComposing } from "@/lib/ime";
import { readStorage, writeStorage } from "@/lib/storage";
import { matchCommands, selectedCommand, type SlashCommand } from "./slash";
import { SlashMenu } from "./SlashMenu";
import { AttachmentIcon } from "./AttachmentIcon";
import { ReferenceIcon } from "./ReferenceIcon";
import { ReferencePicker, type PickerHandle } from "./ReferencePicker";
import { mentionAt, removeMention, type ReferenceRef } from "./references";
import { t } from "@/lib/i18n";

type Props = {
  value: string;
  onChange: (v: string) => void;
  mode: ComposerMode;
  placeholder: string;
  onSend: () => void;
  onSteer: (mode: "steer" | "followUp" | "nextRun") => void;
  onStop: () => void;
  onUnarchive?: () => void;
  readonlyText?: string;
  /** 左下角的附加内容（首页放 Agent 选择器） */
  leading?: ReactNode;
  /** undefined：按模式显示默认提示；null：不显示 */
  hint?: string | null;
  autoFocus?: boolean;
  /** 空闲 / 发送中时主按钮改成带文字的按钮（M2 编辑器里的「保存并发送」）；不传时是默认的箭头图标按钮 */
  sendLabel?: string;
  /** 斜杠命令（模板与技能）。草稿以 / 开头时显示菜单；有则 Enter 优先按命令处理（onSend 里判断） */
  commands?: SlashCommand[];
  /** 正在编辑重发某条历史消息（spec Phase 5）：输入框上方显示提示与取消 */
  editing?: { text: string; onCancel: () => void } | null;
  /**
   * 附件：任意文件（图片在支持图片的连接上同时作为图片发给模型）；选择、粘贴或拖入就开始上传，
   * 全部上传成功后才能发送，随下一条消息发出
   */
  attachments?: ComposerAttachment[];
  onAttach?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (id: string) => void;
  /**
   * 引用（会话里 @ 资产）：输入 @ 或点「引用资产」打开资产选择，选中的显示成输入框上方的标签，发送时随消息带上资产 id。
   * 没有 onAddReference 时不提供引用
   */
  references?: ReferenceRef[];
  onAddReference?: (r: ReferenceRef) => void;
  onRemoveReference?: (id: string) => void;
  /** 发送失败后查到已经看不到的引用（删除 / 取消分享）：标签标红 */
  unavailableReferences?: ReadonlySet<string>;
};
/** 输入框里的一个附件。previewUrl：图片的本地预览（blob:）；uploadId：上传成功后服务端给的 id */
export type ComposerAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  status: "uploading" | "done" | "error";
  /** 0–1；拿不到进度时没有 */
  progress?: number;
  error?: string;
  previewUrl?: string;
  uploadId?: string;
};

/** 附件还没全部传好时，发送按钮不可用，提示行说明原因 */
export function attachmentsBlocker(attachments: ComposerAttachment[] | undefined): string | null {
  if (attachments?.some((a) => a.status === "uploading")) return t("附件上传中，传完才能发送");
  if (attachments?.some((a) => a.status === "error")) return t("有附件上传失败，请重试或移除");
  return null;
}

const CHIP_PLACEHOLDER = { skill: t("补充要求（可选），回车运行技能"), template: t("填写模板参数（可选），回车发送") } as const;

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pickerHandle = useRef<PickerHandle>(null);
  /** 资产选择：inline = 输入 @ 唤起（查询词是 @ 后面的字）；否则是点按钮打开（自带搜索框） */
  const [picker, setPicker] = useState<{ inline: true; mention: { start: number; query: string } } | { inline: false } | null>(null);
  // @ 选择器往上还是往下弹：首页输入框靠近窗口顶部时上方放不下（pickerPlacement）
  const [placement, setPlacement] = useState<{ side: "above" | "below"; maxHeight: number }>({ side: "above", maxHeight: 420 });
  const pickerOpen = !!picker;
  useLayoutEffect(() => {
    if (!pickerOpen) return;
    const measure = () => {
      const r = root.current?.getBoundingClientRect();
      if (r) setPlacement(pickerPlacement({ top: r.top, bottom: r.bottom, viewportHeight: window.innerHeight }));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [pickerOpen]);
  // 点在输入框外面：关掉资产选择
  useEffect(() => {
    if (!picker) return;
    const onDown = (e: MouseEvent) => {
      // 点的元素已经被重新渲染掉（不在文档里了）不算点在外面
      const target = e.target as Node;
      if (target.isConnected && !root.current?.contains(target)) setPicker(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [picker]);
  const [sendKey, setSendKey] = useState<SendKey>(() => parseSendKey(readStorage(SEND_KEY_STORAGE)));
  const toggleSendKey = () => {
    const next: SendKey = sendKey === "enter" ? "mod-enter" : "enter";
    setSendKey(next);
    writeStorage(SEND_KEY_STORAGE, next);
    ref.current?.focus();
  };
  const commands = p.commands ?? [];
  const matches = p.mode === "idle" ? matchCommands(p.value, commands) : [];
  const [activeIndex, setActiveIndex] = useState(0);
  useEffect(() => setActiveIndex(0), [p.value]);
  const pick = (c: SlashCommand) => {
    p.onChange(`/${c.name} `);
    ref.current?.focus();
  };
  // 选定的命令显示成输入框前的标签，输入框里只编辑补充文本；草稿本身仍是「/名字 补充」（发送逻辑不变）
  const chosen = p.mode === "readonly" ? null : selectedCommand(p.value, commands);
  const text = chosen ? chosen.rest : p.value;
  const setText = (v: string) => p.onChange(chosen ? `/${chosen.command.name} ${v}` : v);
  const clearChosen = () => {
    p.onChange(chosen?.rest ?? "");
    ref.current?.focus();
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.4)}px`;
  }, [p.value]);

  if (p.mode === "archived")
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-border-strong bg-surface-2 px-4 py-3 text-ui text-ink-3">
        {t("这个会话已归档。")}
        {p.onUnarchive && (
          <Button variant="link" size="sm" onClick={p.onUnarchive}>
            {t("取消归档后继续")}
          </Button>
        )}
      </div>
    );

  const readonly = p.mode === "readonly";
  const attachments = p.attachments ?? [];
  const references = p.references ?? [];
  const canReference = !!p.onAddReference && (p.mode === "idle" || p.mode === "sending");
  const pickReference = (r: ReferenceRef) => {
    if (picker?.inline) {
      const next = removeMention(text, picker.mention);
      setText(next.value);
      requestAnimationFrame(() => {
        ref.current?.focus();
        ref.current?.setSelectionRange(next.caret, next.caret);
      });
    } else requestAnimationFrame(() => ref.current?.focus());
    setPicker(null);
    p.onAddReference?.(r);
  };
  const canAttach = !!p.onAttach && (p.mode === "idle" || p.mode === "sending");
  // M10：不设 maxLength（浏览器会静默截断粘贴的内容），超限时禁用发送 / 插话并提示
  const limitHint = composerLimitHint(p.mode, p.value);
  const blocker = p.mode === "idle" ? attachmentsBlocker(attachments) : null;
  const tooLong = limitHint !== null || blocker !== null;
  // 空闲时的默认提示写明当前发送键，点它切换（日文评审 #41）
  const sendKeyHint = !limitHint && !blocker && p.hint === undefined && p.mode === "idle";
  const hint = limitHint ?? blocker ?? (p.hint === undefined ? (p.mode === "idle" ? sendHint(sendKey) : COMPOSER_HINT[p.mode]) : p.hint);
  return (
    <div
      ref={root}
      className={cn(
        "relative rounded-xl border border-border-strong bg-surface px-4 pt-3 pb-2.5 shadow-composer transition-[border-color] duration-fast focus-within:border-accent-ink",
        readonly && "bg-surface-2 shadow-none",
        dragging && "border-accent-ink bg-accent-soft/40",
      )}
      // 拖入文件：与粘贴、点「添加附件」一样加入附件
      onDragOver={(e) => {
        if (!canAttach || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        setDragging(false);
        if (!canAttach) return;
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (!files.length) return;
        e.preventDefault();
        p.onAttach!(files);
      }}
    >
      {p.editing && (
        <div className="mb-2 flex items-center gap-2 rounded-md bg-surface-2 px-3 py-1.5 text-caption text-ink-2">
          <span className="shrink-0 text-ink-3">{t("编辑重发")}</span>
          <span className="min-w-0 flex-1 truncate">{t("原消息：{text}", { text: p.editing.text })}</span>
          <Button variant="ghost" size="sm" onClick={p.editing.onCancel}>
            {t("取消")}
          </Button>
        </div>
      )}
      {picker && canReference && (
        <div className={cn("absolute inset-x-0 z-30", placement.side === "above" ? "bottom-full mb-2" : "top-full mt-2")}>
          <ReferencePicker
            maxHeight={placement.maxHeight}
            inline={picker.inline}
            query={picker.inline ? picker.mention.query : undefined}
            selectedIds={new Set(references.map((r) => r.id))}
            onPick={pickReference}
            onClose={() => {
              setPicker(null);
              ref.current?.focus();
            }}
            handle={pickerHandle}
          />
        </div>
      )}
      {references.length > 0 && (
        <div className="mb-2">
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={t("引用的资产")} aria-describedby="composer-reference-note">
            {references.map((r) => (
              <ReferenceChip key={r.id} r={r} unavailable={!!p.unavailableReferences?.has(r.id)} onRemove={p.onRemoveReference} />
            ))}
          </ul>
          <p id="composer-reference-note" className="m-0 mt-1 text-micro text-ink-3">
            {t("引用的内容会写进这次会话，能看到会话的人也能看到")}
          </p>
        </div>
      )}
      {matches.length > 0 && <SlashMenu commands={matches} activeIndex={activeIndex} onPick={pick} />}
      <div className={cn(chosen && "flex items-start gap-2")}>
        {chosen && (
          <span
            data-slash-chip={chosen.command.kind}
            title={chosen.command.description || undefined}
            className="mt-px inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-accent-soft pl-2 pr-1 text-caption text-accent-ink"
          >
            {chosen.command.kind === "skill" ? <BookOpen className="size-3.5" /> : <FileText className="size-3.5" />}
            <span className="font-mono">/{chosen.command.name}</span>
            <button
              type="button"
              aria-label={chosen.command.kind === "skill" ? t("移除技能 {name}", { name: chosen.command.name }) : t("移除模板 {name}", { name: chosen.command.name })}
              className="flex size-4 items-center justify-center rounded-xs hover:bg-hover"
              onClick={clearChosen}
            >
              <X className="size-3" />
            </button>
          </span>
        )}
      <textarea
        ref={ref}
        data-composer
        rows={1}
        value={text}
        disabled={readonly}
        autoFocus={p.autoFocus}
        aria-label={t("发送给 Agent 的消息")}
        placeholder={readonly ? p.readonlyText : chosen ? CHIP_PLACEHOLDER[chosen.command.kind] : p.placeholder}
        onChange={(e) => {
          setText(e.target.value);
          if (!canReference) return;
          // 输入 @：打开资产选择，@ 后面的字是查询词；光标离开提及就关掉
          const m = mentionAt(e.target.value, e.target.selectionStart ?? e.target.value.length);
          if (m) setPicker({ inline: true, mention: m });
          else if (picker?.inline) setPicker(null);
        }}
        onPaste={(e) => {
          if (!canAttach) return;
          const files = Array.from(e.clipboardData?.files ?? []);
          // 剪贴板里有文字时粘文字（表格、文档、网页复制会顺带一张截图），只有文件时才当附件
          if (files.length && pasteIntent({ files, text: e.clipboardData.getData("text/plain"), html: e.clipboardData.getData("text/html") }) === "files") {
            e.preventDefault();
            p.onAttach!(files);
          }
        }}
        onKeyDown={(e) => {
          // 资产选择打开着：↑↓ / Enter / Tab / Esc（以及目录的进出）交给它
          if (picker?.inline && !isImeComposing(e) && pickerHandle.current?.key(e.key)) {
            e.preventDefault();
            return;
          }
          // 标签后面没有文字时按退格：去掉选定的命令
          if (chosen && e.key === "Backspace" && !text && !isImeComposing(e)) {
            e.preventDefault();
            clearChosen();
            return;
          }
          // 斜杠菜单打开且还在选命令（没输入参数）时，↑↓ 换项、Tab / Enter 填入名字
          if (matches.length && !/\s/.test(p.value)) {
            if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => (i + 1) % matches.length); return; }
            if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => (i - 1 + matches.length) % matches.length); return; }
            if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !isImeComposing(e))) {
              e.preventDefault();
              pick(matches[activeIndex] ?? matches[0]);
              return;
            }
          }
          if (!shouldSubmitOnKey({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: isImeComposing(e), keyCode: e.keyCode }, sendKey)) return;
          e.preventDefault();
          if (tooLong) return;
          if (p.mode === "idle" && p.value.trim()) p.onSend();
          else if (p.mode === "steer") p.onSteer("steer");
        }}
        className="block max-h-[40vh] min-h-6 w-full min-w-0 flex-1 resize-none bg-transparent text-body text-ink outline-none placeholder:text-ink-4 disabled:cursor-not-allowed"
      />
      </div>
      {attachments.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2" aria-label={t("待发送的附件")}>
          {attachments.map((a) => (
            <AttachmentChip key={a.id} a={a} onRemove={p.onRemoveAttachment} onRetry={p.onRetryAttachment} />
          ))}
        </ul>
      )}
      <div className="mt-2 flex items-center gap-2">
        {p.leading}
        {p.onAttach && (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t("添加附件")} title={t("添加附件：任意文件，也可以粘贴或拖进来")} disabled={!canAttach} onClick={() => fileInput.current?.click()}>
              <Paperclip />
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length) p.onAttach!(files);
                e.target.value = "";
              }}
            />
          </>
        )}
        {p.onAddReference && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("引用资产")}
            aria-expanded={!!picker && !picker.inline}
            title={t("引用资产：页面、文件、消息或目录，也可以在输入框里输入 @")}
            disabled={!canReference}
            onClick={() => setPicker((cur) => (cur && !cur.inline ? null : { inline: false }))}
          >
            <AtSign />
          </Button>
        )}
        {hint &&
          (sendKeyHint ? (
            <button
              type="button"
              onClick={toggleSendKey}
              title={t("点击切换发送键")}
              className="min-w-0 truncate rounded-xs px-1 text-left text-caption text-ink-3 outline-none hover:bg-hover hover:text-ink-2 focus-visible:shadow-focus"
            >
              {hint}
            </button>
          ) : (
            <span className={cn("min-w-0 truncate text-caption", limitHint || attachments.some((x) => x.status === "error") ? "text-err-fg" : "text-ink-3")}>{hint}</span>
          ))}
        <span className="ml-auto" />
        <PrimaryAction {...p} tooLong={tooLong} />
      </div>
    </div>
  );
}

function PrimaryAction(p: Props & { tooLong: boolean }) {
  switch (p.mode) {
    case "idle":
      return p.sendLabel ? (
        <Button variant="accent" disabled={!p.value.trim() || p.tooLong} onClick={p.onSend}>
          <ArrowUp />
          {p.sendLabel}
        </Button>
      ) : (
        <Button variant="accent" size="icon" aria-label={t("发送")} disabled={!p.value.trim() || p.tooLong} onClick={p.onSend}>
          <ArrowUp />
        </Button>
      );
    case "sending":
      return p.sendLabel ? (
        <Button variant="accent" disabled>
          <Spinner label={t("发送中…")} />
          {p.sendLabel}
        </Button>
      ) : (
        <Button variant="accent" size="icon" aria-label={t("发送中…")} disabled>
          <Spinner label={t("发送中…")} />
        </Button>
      );
    case "stop":
      return (
        <Button size="icon" aria-label={t("停止运行")} title={t("立即中断当前任务")} onClick={p.onStop}>
          <Square className="size-3 fill-current" />
        </Button>
      );
    case "steer":
      return (
        <ButtonGroup>
          <Button variant="accent" disabled={p.tooLong} onClick={() => p.onSteer("steer")}>
            <CornerDownLeft />
            {t("插话")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="accent" size="icon" aria-label={t("其他发送方式")}>
                <ChevronUp />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-60">
              <DropdownMenuItem disabled={p.tooLong} onSelect={() => p.onSteer("followUp")}>
                <span className="flex flex-col">
                  <span className="font-medium">{t("排队")}</span>
                  <span className="text-caption text-ink-3">{t("等这次任务收尾后，在同一次运行里继续")}</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={p.tooLong} onSelect={() => p.onSteer("nextRun")}>
                <span className="flex flex-col">
                  <span className="font-medium">{t("下一轮再问")}</span>
                  <span className="text-caption text-ink-3">{t("等这次运行彻底结束后，作为新一轮开始")}</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={p.onStop}>
                <Square />
                {t("停止运行")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ButtonGroup>
      );
    default:
      return null;
  }
}

/** 输入框上方的一个引用标签：类型图标 + 名字，可移除；看不到了（删除 / 取消分享）时标红 */
function ReferenceChip({ r, unavailable, onRemove }: { r: ReferenceRef; unavailable: boolean; onRemove?: (id: string) => void }) {
  return (
    <li
      data-reference-unavailable={unavailable ? "true" : undefined}
      title={unavailable ? t("已删除或你没有查看权限") : r.name}
      className={cn(
        "inline-flex h-7 max-w-64 items-center gap-1.5 rounded-md border pr-1 pl-2 text-caption",
        unavailable ? "border-err-fg/50 bg-err-bg text-err-fg" : "border-border-soft bg-surface-2 text-ink-2",
      )}
    >
      <ReferenceIcon kind={r.kind} className="size-3.5 shrink-0 text-ink-3" />
      <span className={cn("min-w-0 truncate", unavailable && "line-through")}>{r.name}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={t("移除引用 {name}", { name: r.name })}
          title={t("移除")}
          className="flex size-5 shrink-0 items-center justify-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink"
          onClick={() => onRemove(r.id)}
        >
          <X className="size-3" />
        </button>
      )}
    </li>
  );
}

/** 输入框里的一个附件：缩略图（图片）或类型图标、名字，下面一行是大小 / 上传进度 / 失败原因 */
function AttachmentChip({ a, onRemove, onRetry }: { a: ComposerAttachment; onRemove?: (id: string) => void; onRetry?: (id: string) => void }) {
  // 字节发完、等服务端存好的那一下停在 99%，不显示「上传中 100%」
  const pct = a.progress === undefined ? undefined : Math.min(99, Math.round(a.progress * 100));
  const failed = a.status === "error";
  return (
    <li
      data-attachment-status={a.status}
      className={cn(
        "relative flex h-14 w-56 items-center gap-2.5 overflow-hidden rounded-lg border bg-surface-2 py-1.5 pl-1.5 pr-2",
        failed ? "border-err-fg/50" : "border-border-soft",
      )}
      title={failed && a.error ? a.error : a.name}
    >
      <div className="relative flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface">
        {a.previewUrl && isPreviewImage(a.mimeType) ? (
          <img src={a.previewUrl} alt={a.name} className={cn("size-full object-cover", a.status === "uploading" && "opacity-60")} />
        ) : (
          <AttachmentIcon name={a.name} mimeType={a.mimeType} className="size-5 text-ink-3" />
        )}
        {a.status === "uploading" && (
          <span className="absolute inset-0 flex items-center justify-center bg-surface/30">
            <Spinner label={t("上传中")} className="size-4" />
          </span>
        )}
        {failed && (
          <span className="absolute inset-0 flex items-center justify-center bg-surface/70">
            <CircleAlert className="size-4 text-err-fg" />
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-caption text-ink">{a.name}</div>
        <div className={cn("truncate text-micro", failed ? "text-err-fg" : "text-ink-3")}>
          {failed
            ? a.error || t("上传失败")
            : a.status === "uploading"
              ? pct === undefined
                ? t("上传中…")
                : t("上传中 {pct}%", { pct })
              : formatBytes(a.size)}
        </div>
      </div>
      {failed && onRetry && (
        <button
          type="button"
          aria-label={t("重试上传 {name}", { name: a.name })}
          title={t("重试")}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
          onClick={() => onRetry(a.id)}
        >
          <RotateCw className="size-3.5" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={t("移除附件 {name}", { name: a.name })}
          title={t("移除")}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
          onClick={() => onRemove(a.id)}
        >
          <X className="size-3.5" />
        </button>
      )}
      {a.status === "uploading" && (
        <div
          role="progressbar"
          aria-label={t("{name} 上传进度", { name: a.name })}
          aria-valuemin={0}
          aria-valuemax={100}
          {...(pct !== undefined ? { "aria-valuenow": pct } : {})}
          className="absolute inset-x-0 bottom-0 h-0.5 bg-border-soft"
        >
          <div className={cn("h-full bg-accent-ink transition-[width] duration-panel", pct === undefined && "w-1/3 animate-pulse")} style={pct !== undefined ? { width: `${Math.max(4, pct)}%` } : undefined} />
        </div>
      )}
    </li>
  );
}
