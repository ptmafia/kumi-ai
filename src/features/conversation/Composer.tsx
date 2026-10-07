import { formatBytes } from "../../../shared/attachments";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUp, BookOpen, ChevronUp, CornerDownLeft, FileText, Paperclip, Square, X } from "lucide-react";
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
import { COMPOSER_HINT, SEND_KEY_STORAGE, composerLimitHint, parseSendKey, sendHint, shouldSubmitOnKey, type ComposerMode, type SendKey } from "./composerMode";
import { isImeComposing } from "@/lib/ime";
import { readStorage, writeStorage } from "@/lib/storage";
import { matchCommands, selectedCommand, type SlashCommand } from "./slash";
import { SlashMenu } from "./SlashMenu";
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
  /** 附件：任意文件（图片在支持图片的连接上同时作为图片发给模型）；粘贴或点「添加附件」加入，随下一条消息发送 */
  attachments?: ComposerAttachment[];
  onAttach?: (files: File[]) => void;
  onRemoveAttachment?: (id: string) => void;
};
export type ComposerAttachment = { id: string; name: string; mimeType: string; dataUrl: string; size?: number };

const CHIP_PLACEHOLDER = { skill: t("补充要求（可选），回车运行技能"), template: t("填写模板参数（可选），回车发送") } as const;

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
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
  const fileInput = useRef<HTMLInputElement>(null);
  const attachments = p.attachments ?? [];
  const canAttach = !!p.onAttach && (p.mode === "idle" || p.mode === "sending");
  // M10：不设 maxLength（浏览器会静默截断粘贴的内容），超限时禁用发送 / 插话并提示
  const limitHint = composerLimitHint(p.mode, p.value);
  const tooLong = limitHint !== null;
  // 空闲时的默认提示写明当前发送键，点它切换（日文评审 #41）
  const sendKeyHint = !limitHint && p.hint === undefined && p.mode === "idle";
  const hint = limitHint ?? (p.hint === undefined ? (p.mode === "idle" ? sendHint(sendKey) : COMPOSER_HINT[p.mode]) : p.hint);
  return (
    <div
      className={cn(
        "rounded-xl border border-border-strong bg-surface px-4 pt-3 pb-2.5 shadow-composer transition-[border-color] duration-120 focus-within:border-accent-ink",
        readonly && "bg-surface-2 shadow-none",
      )}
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
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          if (!canAttach) return;
          const files = Array.from(e.clipboardData?.files ?? []);
          if (files.length) {
            e.preventDefault();
            p.onAttach!(files);
          }
        }}
        onKeyDown={(e) => {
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
            <li key={a.id} className="relative">
              {a.mimeType.startsWith("image/") ? (
                <img src={a.dataUrl} alt={a.name} className="size-16 rounded-md border border-border-soft object-cover" />
              ) : (
                <div className="flex h-16 w-44 items-center gap-2 rounded-md border border-border-soft bg-surface-2 px-2.5">
                  <FileText className="size-5 shrink-0 text-ink-3" />
                  <div className="min-w-0">
                    <div className="truncate text-caption text-ink">{a.name}</div>
                    {typeof a.size === "number" && <div className="text-micro text-ink-3">{formatBytes(a.size)}</div>}
                  </div>
                </div>
              )}
              {p.onRemoveAttachment && (
                <button
                  type="button"
                  aria-label={t("移除附件 {name}", { name: a.name })}
                  className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-ink text-surface"
                  onClick={() => p.onRemoveAttachment!(a.id)}
                >
                  <X className="size-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex items-center gap-2">
        {p.leading}
        {p.onAttach && (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t("添加附件")} title={t("添加附件：任意文件，图片也可以直接粘贴")} disabled={!canAttach} onClick={() => fileInput.current?.click()}>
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
            <span className={cn("min-w-0 truncate text-caption", tooLong ? "text-err-fg" : "text-ink-3")}>{hint}</span>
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
