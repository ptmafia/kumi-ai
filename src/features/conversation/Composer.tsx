import { formatBytes, isPreviewImage } from "../../../shared/attachments";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, ArrowUp, AtSign, BookOpen, BookPlus, Bot, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, Compass, GraduationCap, Hammer, ChevronUp, CircleAlert, ClipboardList, CornerDownLeft, FileText, LayoutPanelTop, Network, Paperclip, Pencil, Plug, Plus, RotateCw, ShieldCheck, SlidersHorizontal, Square, X, type LucideIcon } from "lucide-react";
import type { AgentConfig } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { useConfirm } from "@/components/useConfirm";
import { defaultsOf, validateFormValues, type FormError, type FormValues } from "../../../shared/schema-form.ts";
import { TemplateParamsForm } from "./TemplateParamsForm";
import { cn } from "@/lib/utils";
import { COMPOSER_HINT, SEND_KEY_STORAGE, composerLimitHint, modKeyLabel, parseSendKey, pasteIntent, pickerPlacement, sendHint, shouldSubmitOnKey, type ComposerMode, type SendKey } from "./composerMode";
import { isImeComposing } from "@/lib/ime";
import { readStorage, writeStorage } from "@/lib/storage";
import { lockedCommandOf, selectedCommand, slashAt, splitArgs, type SlashCommand } from "./slash";
import { SlashPicker } from "./SlashPicker";
import { AttachmentIcon } from "./AttachmentIcon";
import { ReferenceIcon } from "./ReferenceIcon";
import { ReferencePicker, type AgentGroupSource } from "./ReferencePicker";
import { MentionNote, MentionPicker, MentionToken, type MentionProps } from "./Responder";
import type { PickerHandle } from "./ComposerPicker";
import { mentionAt, removeMention, type ReferenceRef } from "./references";
import { argsFromForm, formFromArgs, quoteArgs, templateSchema } from "./templateParams";
import { REASONING_OPTIONS } from "@/features/agents/runtime";
import { t } from "@/lib/i18n";

import { approvalModesUpTo, capApprovalMode, type ApprovalMode } from "../../../shared/approval-mode";

export type ReasoningLevel = AgentConfig["reasoningLevel"];
export type { ApprovalMode };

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
  /** undefined：按模式显示默认提示；null：不显示 */
  hint?: string | null;
  /**
   * 运行状态（RunStatusBar：运行中 · 总时长 · N 个失败 · N 项等你处理）：给了就放在提示的位置、取代发送键提示与运行中的提示；
   * 超长、附件没传好这类阻止发送的提示仍然优先。docs/ui-patterns.md「运行中与等待」
   */
  status?: ReactNode;
  autoFocus?: boolean;
  /** 底栏发送键左边的附加按钮（会话页的「回到最新」，设计走查 C-02） */
  trailing?: ReactNode;
  /** 空闲 / 发送中时主按钮改成带文字的按钮（M2 编辑器里的「保存并发送」）；不传时是默认的箭头图标按钮 */
  sendLabel?: string;
  /** 斜杠命令（模板与技能）。输入 / 或从「+」菜单选；选中的显示成输入框上方的标签，草稿仍是「/名字 补充」 */
  commands?: SlashCommand[];
  /**
   * 没开启的内置技能（commands 里 group = locked 的）的「去开启」：能改的人才给（改 Agent 开关要有这个 Agent 的编辑权限，
   * 改执行服务 / 应用发布要是工作空间所有者）；不给就只写原因
   */
  enableCommand?: (c: SlashCommand) => (() => void) | undefined;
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
   * 引用（会话里 @ 资产）：输入 @ 或从「+」菜单打开资产选择，选中的显示成输入框上方的标签，发送时随消息带上资产 id。
   * 没有 onAddReference 时不提供引用
   */
  references?: ReferenceRef[];
  onAddReference?: (r: ReferenceRef) => void;
  onRemoveReference?: (id: string) => void;
  /** 发送失败后查到已经看不到的引用（删除 / 取消分享）：标签标红 */
  unavailableReferences?: ReadonlySet<string>;
  /** 思考等级（只在推理模型时传）：value 为 null 表示跟随 Agent 设置；改了只对下一条消息生效 */
  reasoning?: { value: ReasoningLevel | null; agentLevel: ReasoningLevel; onChange: (v: ReasoningLevel | null) => void };
  /**
   * 确认方式（作用于这个会话）：只有能编辑 Agent 的人能改，其余只读显示；note：悬停补充说明（点名的 Agent 用自己的设置时）；
   * sandbox：Agent 有执行环境工具、且工作空间配好了执行服务（否则不列「重要操作时询问」）
   */
  /** cap：最宽松能选到哪一档（Kumi 会话 = 所有者在「权限与执行」里设的确认方式）；更宽松的档位不列出 */
  approval?: { value: ApprovalMode; canChange: boolean; onChange?: (v: ApprovalMode) => void; note?: string; sandbox?: boolean; cap?: ApprovalMode };
  /**
   * 会话里 @ 点名 Agent（docs/superpowers/specs/2026-10-08-at-agent-design.md §2，2026-10-09 方案 A）：点名了就在输入框开头显示
   * 「↪ Y ×」、上方一行「这条由 Y 回答 · × 改回 X」；光标在开头按退格也改回。底栏不显示 Agent。
   */
  mention?: MentionProps;
  /** `@` 选择器最上面的「交给 Agent 回答」组（会话里与首页）；不给就只列资产 */
  agentGroup?: AgentGroupSource;
  /** 输入框为空时按 ↑：取回上一条消息（连同它的点名）；取回了返回 true */
  onRecall?: () => boolean;
  /**
   * 「+」菜单里的「让 Kumi 搭」（Kumi 的搭建模式，2026-10-13 二）：选中后输入框上方是可移除的标签，发送时显式进入这种搭建；
   * 不选时 Kumi 按意图进入。没权限的项由调用方不放进 options（不置灰）。
   */
  build?: {
    options: { id: string; label: string }[];
    value: string | null;
    onChange: (id: string | null) => void;
    /** 标签上显示的（入口按钮带来的对象名，例如「接数据 · Shopify」「搭本体 · 场景本体」）与悬停说明；不给就用选项名 */
    chip?: { label: string; title?: string; /** 入口带来的搭建对象（写进 data- 属性，走查与测试读它；意图不再存本地存储） */ target?: { id?: string; name?: string; layer?: string } };
  };
  /**
   * 「+」菜单的「学一下」（设计 docs/superpowers/specs/2026-10-26-l-design.md §2）：选了输入框上方出现蓝色标签、提示语换成怎么交材料；
   * 发出去的消息前面带上「学一下：」（调用方拼，learnPrefix）——标签只是给不知道能这么说的人看的，意思仍由 Kumi 理解
   */
  learn?: { value: boolean; onChange: (on: boolean) => void };
  /**
   * 宿主声明的上下文标签（落地页编辑器的 AI 面板看 A/B 测试的版本 B 时「版本 B」）：和引用标签同一种样子，不能删——
   * 它说明的是编辑器的状态（换到原版就没了），随消息结构化地带上，不进正文
   */
  context?: ComposerContextChip | null;
};
export type ComposerContextChip = { label: string; title: string; icon?: LucideIcon };
/**
 * 菜单就地换一层（「+ → 创建」「这条消息的设置 → 思考等级」）：换完把焦点放到新一层的第一项（方向键接着能用）。
 * 不用侧弹的子菜单——窄屏（390）上侧弹会出到屏幕外。
 */
function openView<V>(set: (v: V) => void, v: V, content: { current: HTMLElement | null }) {
  set(v);
  // 进一组单选：焦点落在当前选中的那项（改一下最快）；回到上一层或没有选中项：第一项
  requestAnimationFrame(() => {
    const box = content.current;
    (box?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([data-disabled])') ?? box?.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled]):not([data-menu-back])') ?? box?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
  });
}

/** 「+」里直接列出的搭建：接入数据（营销人最常用）；其余收进「创建」 */
const PRIMARY_BUILDS: ReadonlySet<string> = new Set(["integration"]);

/** 「让 Kumi 搭」每种搭建的图标：与侧栏、首页「试试」、连接与能力里同一个对象的图标一致（本体 / 接入数据 / 应用 / 技能 / MCP） */
const BUILD_ICON: Record<string, LucideIcon> = { ontology: Network, integration: ArrowLeftRight, app: Compass, skill: BookPlus, agent: Bot, mcp: Plug, landing_page: LayoutPanelTop, form: ClipboardList };
const buildIcon = (id: string): LucideIcon => BUILD_ICON[id] ?? Hammer;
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

/** 模板标签后面输入框的提示：有参数的提示可以打开表单 */
const chipPlaceholder = (c: SlashCommand, hasForm: boolean) =>
  c.kind === "skill" ? t("补充要求（可选），回车运行技能") : hasForm ? t("按顺序填写参数，或点标签上的「填写参数」") : t("回车发送模板");

const REASONING_LABEL = Object.fromEntries(REASONING_OPTIONS.map((o) => [o.value, o.label])) as Record<ReasoningLevel, string>;

/**
 * 确认方式的三档，按「会发生什么」命名（docs/ui-patterns.md「设置的命名、依赖与后果」）。Agent 没有执行环境工具时
 * 「重要操作时询问」与「始终询问」完全一样，底栏只列两档、显示成「始终询问」（approvalChoices）。
 */
export const APPROVAL_MODES: { value: ApprovalMode; label: string; description: string }[] = [
  { value: "ask", label: t("始终询问"), description: t("要确认的操作都先问你，代码执行也问") },
  { value: "sandbox", label: t("重要操作时询问"), description: t("在隔离的执行环境里执行代码、改文件直接做；写入外部系统、发出去的操作仍先问你") },
  { value: "solo", label: t("自动运行"), description: t("不停下来问你，所有操作直接执行（包括写入外部系统），每一步都留记录；适合你不在场时跑完整个任务") },
];
/** 窄处的短标签 */
const APPROVAL_SHORT: Record<ApprovalMode, () => string> = { ask: () => t("approval-short::询问"), sandbox: () => t("approval-short::重要时问"), solo: () => t("approval-short::自动运行") };
/**
 * 底栏列出的档位与当前显示的档位：普通 Agent 没有代码执行时只有「始终询问 / 自动运行」，「重要操作时询问」显示成「始终询问」。
 * Kumi 会话（有上限 cap）不改写：档位与「权限与执行」同一套，会话没设时显示所有者设的默认值（与服务端 effectiveApprovalMode 一致）。
 */
export function approvalChoices(value: ApprovalMode, sandbox: boolean, cap?: ApprovalMode): { options: typeof APPROVAL_MODES; shown: ApprovalMode } {
  // 比上限宽松的档位不列出（不置灰）；当前值超过上限时（设置后来收紧了）按上限显示，与服务端一致
  const allowed = approvalModesUpTo(cap);
  const all = APPROVAL_MODES.filter((m) => allowed.includes(m.value));
  const v = capApprovalMode(value, cap);
  if (sandbox || cap) return { options: all, shown: v };
  return { options: all.filter((m) => m.value !== "sandbox"), shown: v === "sandbox" ? "ask" : v };
}
export const APPROVAL_MODE_LABEL = Object.fromEntries(APPROVAL_MODES.map((m) => [m.value, m.label])) as Record<ApprovalMode, string>;

/** 输入框上方弹出的东西：@ 资产选择、/ 技能与模板选择、模板参数表单（同一时间只有一个） */
type Popup =
  | { type: "agent" }
  | { type: "ref"; inline: true; at: { start: number; query: string } }
  | { type: "ref"; inline: false }
  | { type: "slash"; inline: true; at: { start: number; query: string } }
  | { type: "slash"; inline: false; kind?: SlashCommand["kind"] }
  | { type: "form"; errors?: Record<string, FormError> };

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 自动聚焦时光标放到末尾：从别处进来带着草稿时接着往后写，而不是停在第一个字前面
  useEffect(() => {
    const el = ref.current;
    if (p.autoFocus && el && document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
    // 只在挂载时处理一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pickerHandle = useRef<PickerHandle>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  // 弹出的东西往上还是往下、最高多少：首页输入框靠近窗口顶部时上方放不下（pickerPlacement）
  const [placement, setPlacement] = useState<{ side: "above" | "below"; maxHeight: number }>({ side: "above", maxHeight: 420 });
  const popupOpen = !!popup;
  useLayoutEffect(() => {
    if (!popupOpen) return;
    const measure = () => {
      const r = root.current?.getBoundingClientRect();
      // 可用空间按页面内容区（<main>）算：窄屏顶上还有一条 48px 的应用顶栏，按窗口算会让往上弹的列表钻到顶栏下面
      const area = root.current?.closest("main")?.getBoundingClientRect();
      const top = area?.top ?? 0;
      if (r) setPlacement(pickerPlacement({ top: r.top - top, bottom: r.bottom - top, viewportHeight: area ? area.bottom - top : window.innerHeight }));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [popupOpen]);
  // 点在输入框外面：关掉弹出的东西（表单里下拉选项的弹层在 portal 里，不算外面）
  useEffect(() => {
    if (!popup) return;
    const onDown = (e: MouseEvent) => {
      // 点的元素已经被重新渲染掉（不在文档里了）不算点在外面
      const target = e.target as Element;
      if (!target.isConnected || root.current?.contains(target)) return;
      if (target.closest?.("[data-radix-popper-content-wrapper]")) return;
      setPopup(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [popup]);
  // 读屏：点名变了播一句——点了 Y「这条由 Y 回答」，改回（× / 退格 / 发送后自动）「已改回由 X 回答」。
  // 在渲染时按上一次的点名推出来（不等 effect），标记出现的同一帧就写进 live 区
  const mentionedId = p.mention?.current?.id ?? null;
  const [announced, setAnnounced] = useState<{ id: string | null; text: string }>(() => ({ id: mentionedId, text: p.mention?.current ? t("这条由「{name}」回答", { name: p.mention.current.name }) : "" }));
  if (announced.id !== mentionedId) {
    const m = p.mention;
    setAnnounced({ id: mentionedId, text: m?.current ? t("这条由「{name}」回答", { name: m.current.name }) : m ? t("已改回由「{name}」回答", { name: m.main.name }) : "" });
  }
  const announce = announced.text;
  const [sendKey, setSendKey] = useState<SendKey>(() => parseSendKey(readStorage(SEND_KEY_STORAGE)));
  const chooseSendKey = (next: SendKey) => {
    setSendKey(next);
    writeStorage(SEND_KEY_STORAGE, next);
  };
  const commands = p.commands ?? [];
  // 选定的命令显示成输入框上方的标签，输入框里只编辑补充文本；草稿本身仍是「/名字 补充」（发送逻辑不变）
  const chosen = p.mode === "readonly" ? null : selectedCommand(p.value, commands);
  const text = chosen ? chosen.rest : p.value;
  const setText = (v: string) => p.onChange(chosen ? `/${chosen.command.name} ${v}` : v);
  const focusText = (caret?: number) =>
    requestAnimationFrame(() => {
      ref.current?.focus();
      if (caret !== undefined) ref.current?.setSelectionRange(caret, caret);
    });
  const clearChosen = () => {
    p.onChange(chosen?.rest ?? "");
    if (popup?.type === "form") setPopup(null);
    focusText();
  };
  const template = chosen?.command.template;
  const formSchema = useMemo(() => (template ? templateSchema(template) : null), [template]);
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
  // 技能与模板只能在空闲时发（运行中的输入是插话）
  const canCommand = commands.length > 0 && p.mode === "idle";
  // 运行中也能加附件（Agent 正等用户上传时，附件随插话发出；走查 11 S7）
  const canAttach = !!p.onAttach && (p.mode === "idle" || p.mode === "sending" || p.mode === "stop" || p.mode === "steer");
  const closePopup = () => {
    setPopup(null);
    focusText();
  };
  /** @ 选择器里选了一个 Agent：去掉输入框里的「@查询词」（与选资产一致），交给调用方（点名，放进输入框开头） */
  const pickAgent = (a: Parameters<AgentGroupSource["onPick"]>[0]) => {
    if (popup?.type === "ref" && popup.inline) {
      const next = removeMention(text, popup.at);
      setText(next.value);
      focusText(next.caret);
    } else focusText();
    setPopup(null);
    p.agentGroup?.onPick(a);
  };
  const agentSource: AgentGroupSource | undefined = p.agentGroup ? { ...p.agentGroup, onPick: pickAgent } : undefined;
  const mention = p.mention;
  const mentioned = mention?.current ?? null;
  const canAskOther = !!mention && mention.options.length > 0 && !mention.locked && !readonly && (p.mode === "idle" || p.mode === "sending");
  /** 改回主 Agent。从按钮（× / 上方一行）来的把焦点还给文本框开头；从文本框里退格来的不动光标（下一帧再挪会把接着打的字挪乱） */
  const clearMention = (fromText = false) => {
    mention?.onChange(null);
    if (!fromText) focusText(0);
  };
  const pickReference = (r: ReferenceRef) => {
    if (popup?.type === "ref" && popup.inline) {
      const next = removeMention(text, popup.at);
      setText(next.value);
      focusText(next.caret);
    } else focusText();
    setPopup(null);
    p.onAddReference?.(r);
  };
  const pickCommand = (c: SlashCommand) => {
    // 去掉输入框里的「/查询词」，命令变成标签（/ 最多一个：新选的替换旧的）
    const rest = popup?.type === "slash" && popup.inline ? removeMention(text, popup.at).value : text;
    p.onChange(`/${c.name} ${rest.replace(/^\s+/, "")}`);
    if (c.template && templateSchema(c.template)) setPopup({ type: "form" });
    else closePopup();
  };
  const submitForm = (values: FormValues) => {
    if (!chosen || !template) return;
    const v = quoteArgs(argsFromForm(template, values));
    p.onChange(`/${chosen.command.name} ${v}`);
    setPopup(null);
    focusText(v.length);
  };
  /** 发送前：带参数的模板缺必填参数时打开表单标出来，不发出去 */
  const send = () => {
    if (template && formSchema) {
      const errors = validateFormValues(formSchema, { ...defaultsOf(formSchema), ...formFromArgs(template, splitArgs(text)) });
      if (Object.keys(errors).length) return setPopup({ type: "form", errors });
    }
    setPopup(null);
    p.onSend();
  };
  // M10：不设 maxLength（浏览器会静默截断粘贴的内容），超限时禁用发送 / 插话并提示
  const limitHint = composerLimitHint(p.mode, p.value);
  const blocker = p.mode === "idle" || p.mode === "steer" ? attachmentsBlocker(attachments) : null;
  // 直接输入「/没开启的内置技能 …」：与在菜单里看到的一样说明原因，不发出去，也不当普通消息发
  const locked = p.mode === "idle" ? lockedCommandOf(p.value, commands) : null;
  const enable = locked ? p.enableCommand?.(locked) : undefined;
  const tooLong = limitHint !== null || blocker !== null || locked !== null;
  // 空闲时不再常驻「Enter 发送 · Shift+Enter 换行」（乔布斯评审）：发送键写在发送按钮的悬停提示里，切换在「这条消息的设置」里
  const hint = limitHint ?? blocker ?? (p.hint === undefined ? COMPOSER_HINT[p.mode] : p.hint);
  const status = !limitHint && !blocker ? p.status : null;
  const hasSkills = commands.some((c) => c.kind === "skill");
  const hasTemplates = commands.some((c) => c.kind === "template");
  const buildOptions = p.build?.options ?? [];
  const buildChosen = p.build?.value ? (buildOptions.find((o) => o.id === p.build!.value) ?? null) : null;
  // 「+」里直接列出的搭建（接入数据，营销人最常用）与收进「创建」的其余几种
  const createOptions = buildOptions.filter((o) => !PRIMARY_BUILDS.has(o.id));
  const createChosen = buildChosen && !PRIMARY_BUILDS.has(buildChosen.id) ? buildChosen : null;
  // 「+」菜单当前这一层：根 / 「创建」（就地换内容，不侧弹）
  const [plusView, setPlusView] = useState<"root" | "create">("root");
  const plusContent = useRef<HTMLDivElement>(null);
  // 已选的再点一次 = 取消（与标签的 × 一样）；读屏按勾选项读出「已选」
  const buildItem = (o: { id: string; label: string }) => {
    const on = p.build!.value === o.id;
    const Icon = buildIcon(o.id);
    return (
      <DropdownMenuItem key={o.id} data-build-option={o.id} role="menuitemcheckbox" aria-checked={on} onSelect={() => p.build!.onChange(on ? null : o.id)}>
        <Icon />
        <span className="flex-1">{o.label}</span>
        {on && <Check className="size-3.5 text-ink-3" aria-hidden />}
      </DropdownMenuItem>
    );
  };
  // 「+」的名字写全里面有什么：有「让 Kumi 搭」时也写上（读屏与悬停）
  const plusLabel = buildOptions.length ? t("添加附件、引用资产、使用技能，或让 Kumi 搭") : t("添加附件、引用资产、使用技能或模板");
  const plusMenu = !!p.onAttach || !!p.onAddReference || commands.length > 0 || canAskOther || buildOptions.length > 0 || !!p.learn;
  const learnOn = !!p.learn?.value;
  const chips = !!chosen || references.length > 0 || attachments.length > 0 || !!buildChosen || learnOn || !!p.context;
  const ContextIcon = p.context?.icon;
  const BuildChipIcon = buildChosen ? buildIcon(buildChosen.id) : Hammer;
  const buildChipLabel = buildChosen ? (p.build?.chip?.label ?? buildChosen.label) : "";
  /** 取消「让 Kumi 搭」：标签的 × 卸载了，焦点回到输入框（不落到 <body>） */
  const clearBuild = () => {
    p.build?.onChange(null);
    focusText();
  };
  const inlinePicker = popup && (popup.type === "ref" || popup.type === "slash") && popup.inline;
  // 会话页刚打开时技能与模板还没到（commands 为空，canCommand 是 false）：这时打的「/week」不会弹出选择，等列表到了也不会再弹
  // （composer 走查 en「会话 模板表单」一步的根因）。列表到了以后，如果光标前正好是「/查询词」，补开一次
  useEffect(() => {
    if (!canCommand || popup || chosen) return;
    const el = ref.current;
    if (!el || document.activeElement !== el) return;
    const s = slashAt(el.value, el.selectionStart ?? el.value.length);
    if (s) setPopup({ type: "slash", inline: true, at: s });
    // 只在「能用命令」变化时补开；打字时的开关仍由 onChange 处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canCommand]);

  return (
    <div data-composer-wrap>
      {mentioned && mention && <MentionNote agent={mentioned} main={mention.main} locked={mention.locked} onClear={() => clearMention()} />}
      {/* 点名变了读屏播一句（标记本身不抢焦点） */}
      {mention && (
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>
      )}
    <div
      ref={root}
      data-composer-root
      className={cn(
        "@container relative rounded-xl border border-border-strong bg-surface px-4 pt-3 pb-2.5 shadow-composer transition-[border-color] duration-fast focus-within:border-accent-ink",
        readonly && "bg-surface-2 shadow-none",
        dragging && "border-accent-ink bg-accent-soft/40",
      )}
      // 拖入文件：与粘贴、点「上传附件」一样加入附件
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
      {popup && (
        <div className={cn("absolute inset-x-0 z-30", placement.side === "above" ? "bottom-full mb-2" : "top-full mt-2")}>
          {popup.type === "agent" && mention && (
            <MentionPicker
              {...mention}
              maxHeight={placement.maxHeight}
              onChange={(id) => {
                setPopup(null);
                focusText();
                mention.onChange(id);
              }}
              onClose={closePopup}
              handle={pickerHandle}
            />
          )}
          {popup.type === "ref" && canReference && (
            <ReferencePicker
              agents={agentSource}
              maxHeight={placement.maxHeight}
              inline={popup.inline}
              query={popup.inline ? popup.at.query : undefined}
              selectedIds={new Set(references.map((r) => r.id))}
              onPick={pickReference}
              onClose={closePopup}
              handle={pickerHandle}
            />
          )}
          {popup.type === "slash" && (
            <SlashPicker
              commands={commands}
              maxHeight={placement.maxHeight}
              inline={popup.inline}
              query={popup.inline ? popup.at.query : undefined}
              kind={popup.inline ? undefined : popup.kind}
              enableCommand={p.enableCommand}
              onPick={pickCommand}
              onClose={closePopup}
              handle={pickerHandle}
            />
          )}
          {popup.type === "form" && chosen && template && formSchema && (
            <TemplateParamsForm
              name={chosen.command.name}
              description={chosen.command.description}
              schema={formSchema}
              initial={formFromArgs(template, splitArgs(text))}
              initialErrors={popup.errors}
              maxHeight={placement.maxHeight}
              onSubmit={submitForm}
              onCancel={closePopup}
            />
          )}
        </div>
      )}
      {chips && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5" data-composer-chips>
          {p.context && (
            <span data-composer-chip="context" title={p.context.title} className={cn(CHIP, "border-accent-ink/30 bg-accent-soft text-accent-ink")}>
              {ContextIcon && <ContextIcon className="size-3.5 shrink-0" aria-hidden />}
              <span className="min-w-0 truncate">{p.context.label}</span>
              <span className="sr-only">{p.context.title}</span>
            </span>
          )}
          {buildChosen && (
            <span
              data-composer-chip="build"
              data-build-capability={buildChosen.id}
              data-build-target-id={p.build?.chip?.target?.id}
              data-build-target-name={p.build?.chip?.target?.name}
              data-build-target-layer={p.build?.chip?.target?.layer}
              title={p.build?.chip?.title ?? t("这条消息发出后，Kumi 进入「{name}」一步步带你做", { name: buildChosen.label })}
              className={cn(CHIP, "border-border-strong bg-surface-2 text-ink")}
            >
              <BuildChipIcon className="size-3.5 shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 truncate">{buildChipLabel}</span>
              {!readonly && (
                <button type="button" aria-label={t("取消「{name}」", { name: buildChosen.label })} title={t("移除")} className={CHIP_X} onClick={clearBuild}>
                  <X className="size-3" />
                </button>
              )}
            </span>
          )}
          {learnOn && (
            <span data-composer-chip="learn" title={t("learn::把讨论、文档或 Notion 页教给 Kumi，以后都按它来")} className={cn(CHIP, "border-transparent bg-info-bg text-info-fg")}>
              <GraduationCap className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{t("learn::学一下")}</span>
              {!readonly && (
                <button type="button" aria-label={t("取消「{name}」", { name: t("learn::学一下") })} title={t("移除")} className={CHIP_X} onClick={() => (p.learn?.onChange(false), focusText())}>
                  <X className="size-3" />
                </button>
              )}
            </span>
          )}
          {chosen && (
            <CommandChip
              command={chosen.command}
              onEdit={chosen.command.kind === "template" && formSchema ? () => setPopup({ type: "form" }) : undefined}
              onRemove={readonly ? undefined : clearChosen}
            />
          )}
          {references.length > 0 && (
            <ul className="contents" aria-label={t("引用的资产")} aria-describedby="composer-reference-note">
              {references.map((r) => (
                <ReferenceChip key={r.id} r={r} unavailable={!!p.unavailableReferences?.has(r.id)} onRemove={p.onRemoveReference} />
              ))}
            </ul>
          )}
          {attachments.length > 0 && (
            <ul className="contents" aria-label={t("待发送的附件")}>
              {attachments.map((a) => (
                <AttachmentChip key={a.id} a={a} onRemove={p.onRemoveAttachment} onRetry={p.onRetryAttachment} />
              ))}
            </ul>
          )}
          {references.length > 0 && (
            <p id="composer-reference-note" className="m-0 w-full text-micro text-ink-3">
              {t("引用的内容会写进这次会话，能看到会话的人也能看到")}
            </p>
          )}
        </div>
      )}
      {/* 点名标记在文字前面；放不下（窄屏、名字长）时文字换到下一行，不把输入框挤成一条缝 */}
      <div className="flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-1">
      {mentioned && mention && <MentionToken agent={mentioned} main={mention.main} locked={mention.locked} onClear={readonly ? undefined : () => clearMention()} />}
      <textarea
        ref={ref}
        data-composer
        rows={1}
        value={text}
        disabled={readonly}
        autoFocus={p.autoFocus}
        onFocus={(e) => {
          // 程序聚焦（自动聚焦、从别处跳回来）时光标停在第一个字前：挪到末尾。点击聚焦随后由鼠标定位，不受影响
          const el = e.currentTarget;
          if (el.value && el.selectionStart === 0 && el.selectionEnd === 0) el.setSelectionRange(el.value.length, el.value.length);
        }}
        aria-label={t("发送给 Agent 的消息")}
        aria-expanded={inlinePicker ? true : undefined}
        placeholder={readonly ? p.readonlyText : chosen ? chipPlaceholder(chosen.command, !!formSchema) : learnOn ? t("learn::贴一段讨论、上传文档，或说是哪份资料") : p.placeholder}
        onChange={(e) => {
          setText(e.target.value);
          const caret = e.target.selectionStart ?? e.target.value.length;
          // 输入 @：打开资产选择；输入 /（还没选命令时）：打开技能与模板选择；符号后面的字是查询词，光标离开就关掉
          const m = canReference ? mentionAt(e.target.value, caret) : null;
          if (m) return setPopup({ type: "ref", inline: true, at: m });
          const s = canCommand && !chosen ? slashAt(e.target.value, caret) : null;
          if (s) return setPopup({ type: "slash", inline: true, at: s });
          if (inlinePicker) setPopup(null);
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
          // 选择列表打开着：↑↓ / Enter / Tab / Esc（以及目录的进出）交给它
          if (inlinePicker && !isImeComposing(e) && pickerHandle.current?.key(e.key)) {
            e.preventDefault();
            return;
          }
          // 光标在开头（没有选中文字）按退格：先改回主 Agent（点名标记就在光标前面）
          if (mentioned && e.key === "Backspace" && !isImeComposing(e) && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
            e.preventDefault();
            clearMention(true);
            return;
          }
          // 输入框为空时按 ↑：取回上一条消息（连同它的点名）
          if (e.key === "ArrowUp" && !text && !chosen && p.onRecall && !isImeComposing(e) && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && p.mode === "idle" && p.onRecall()) {
            e.preventDefault();
            return;
          }
          // 标签后面没有文字时按退格：去掉选定的命令
          if (chosen && e.key === "Backspace" && !text && !isImeComposing(e)) {
            e.preventDefault();
            clearChosen();
            return;
          }
          if (!shouldSubmitOnKey({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, isComposing: isImeComposing(e), keyCode: e.keyCode }, sendKey)) return;
          e.preventDefault();
          if (tooLong) return;
          if (p.mode === "idle" && p.value.trim()) send();
          else if (p.mode === "steer") p.onSteer("steer");
        }}
        className="block max-h-[40vh] min-h-6 min-w-0 flex-1 basis-40 resize-none bg-transparent text-body text-ink outline-none placeholder:text-ink-4 disabled:cursor-not-allowed"
      />
      </div>
      {/* 直接输入「/没开启的内置技能 …」：单独一行写清楚（底栏放不下整句），能改的人有「去开启」 */}
      {locked && !limitHint && !blocker && (
        <div data-composer-locked role="status" className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-1 text-caption text-warn-fg">
          <CircleAlert aria-hidden className="size-3.5 shrink-0" />
          {/* 能改的人：「这个 Agent 还不能做应用 · 去开启」；不能改或要先配工作空间：再写原因 */}
          <span className="min-w-0">{enable && locked.lock!.need === "agent" ? locked.lock!.cannot : t("{cannot}：{reason}", { cannot: locked.lock!.cannot, reason: locked.lock!.reason })}</span>
          {enable && (
            <Button variant="link" size="sm" className="shrink-0" onClick={enable}>
              {locked.lock!.need === "workspace" ? t("去设置") : t("去开启")}
            </Button>
          )}
        </div>
      )}
      {/* 底栏三列：左边的按钮 | 状态或提示（可截断）| 回到最新与发送 / 停止键。输入框窄时运行状态单独占下面一行，
          不再被「回到最新」挤得只剩「2 个失败 · 2 个已自…」、把「N 项待处理」截没（走查 11 G9） */}
      <div data-composer-bar className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 gap-y-1">
        <div className="flex min-w-0 items-center gap-1">
        {plusMenu && (
          <DropdownMenu onOpenChange={(o) => !o && setPlusView("root")}>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={plusLabel} title={plusLabel} disabled={readonly}>
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent ref={plusContent} side="top" align="start" collisionPadding={8} className="min-w-56 max-w-[min(22rem,calc(100vw-1rem))]"
              onKeyDown={(e) => {
                // ← 回到上一层；→ 进「创建」
                if (e.key === "ArrowLeft" && plusView !== "root") {
                  e.preventDefault();
                  openView(setPlusView, "root", plusContent);
                } else if (e.key === "ArrowRight" && plusView === "root" && (e.target as HTMLElement).hasAttribute?.("data-build-group")) {
                  e.preventDefault();
                  openView(setPlusView, "create", plusContent);
                }
              }}
              onCloseAutoFocus={(e) => {
                // 选了「引用资产 / 使用技能」时由选择列表接管焦点；什么都没选（Esc、点外面）时回到输入框，不落到 <body>（设计走查 D-01）
                e.preventDefault();
                // 打开了自带搜索框的选择列表（请其他 Agent 回答 / 引用资产 / 技能）时焦点给它的搜索框：它挂上时菜单还没关完，自己抢的焦点会被关菜单冲掉
                requestAnimationFrame(() => {
                  if (!document.activeElement || document.activeElement === document.body) (root.current?.querySelector<HTMLInputElement>("[role=combobox]") ?? ref.current)?.focus();
                });
              }}
            >
              {plusView === "create" ? (
                // 「创建」就地换成这一组（不用侧弹的子菜单：窄屏上侧弹会出到屏幕外）；第一项回到上一层
                <>
                  <DropdownMenuItem data-menu-back onSelect={(e) => { e.preventDefault(); openView(setPlusView, "root", plusContent); }}>
                    <ChevronLeft />
                    <span className="flex-1">{t("创建")}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-micro font-medium text-ink-3">{t("让 Kumi 搭")}</DropdownMenuLabel>
                  {createOptions.map((o) => buildItem(o))}
                </>
              ) : (
                <>
              {/* 常用的营销能力在前（乔布斯评审「该砍掉的」）：上传、引用资产、接入数据；新建本体 / 应用 / 技能 / Agent、接入 MCP 收进「创建」 */}
              {p.onAttach && (
                <DropdownMenuItem disabled={!canAttach} onSelect={() => fileInput.current?.click()}>
                  <Paperclip />
                  <span className="flex-1">{t("上传附件")}</span>
                  <span className="text-right text-micro text-ink-3">{t("也可以粘贴或拖进来")}</span>
                </DropdownMenuItem>
              )}
              {p.onAddReference && (
                <DropdownMenuItem disabled={!canReference} onSelect={() => setPopup({ type: "ref", inline: false })}>
                  <AtSign />
                  <span className="flex-1">{t("引用资产")}</span>
                  <kbd className="font-sans text-micro text-ink-3">@</kbd>
                </DropdownMenuItem>
              )}
              {/* 学一下：排在上传附件、引用资产后面；说明行写清和「上传附件」的差别（上传只是这次对话用，学一下是以后都按它来） */}
              {p.learn && (
                <DropdownMenuItem data-learn-option role="menuitemcheckbox" aria-checked={learnOn} onSelect={() => p.learn!.onChange(!learnOn)}>
                  <GraduationCap />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span>{t("learn::学一下")}</span>
                    <span className="text-micro whitespace-normal text-ink-3">{t("learn::把讨论、文档或 Notion 页教给 Kumi，以后都按它来")}</span>
                  </span>
                  {learnOn && <Check className="size-3.5 text-ink-3" aria-hidden />}
                </DropdownMenuItem>
              )}
              {buildOptions.filter((o) => PRIMARY_BUILDS.has(o.id)).map((o) => buildItem(o))}
              {hasSkills && (
                <DropdownMenuItem disabled={!canCommand} onSelect={() => setPopup({ type: "slash", inline: false, kind: "skill" })}>
                  <BookOpen />
                  <span className="flex-1">{t("使用技能")}</span>
                  <kbd className="font-sans text-micro text-ink-3">/</kbd>
                </DropdownMenuItem>
              )}
              {hasTemplates && (
                <DropdownMenuItem disabled={!canCommand} onSelect={() => setPopup({ type: "slash", inline: false, kind: "template" })}>
                  <FileText />
                  <span className="flex-1">{t("插入模板")}</span>
                  <kbd className="font-sans text-micro text-ink-3">/</kbd>
                </DropdownMenuItem>
              )}
              {mention && mention.options.length > 0 && (
                <DropdownMenuItem disabled={!canAskOther} title={mention.locked ?? undefined} onSelect={() => setPopup({ type: "agent" })}>
                  <Bot />
                  <span className="flex-1">{t("请其他 Agent 回答")}</span>
                  <kbd className="font-sans text-micro text-ink-3">@</kbd>
                </DropdownMenuItem>
              )}
                  {createOptions.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem data-build-group aria-haspopup="menu" onSelect={(e) => { e.preventDefault(); openView(setPlusView, "create", plusContent); }}>
                        <Hammer />
                        <span className="flex-1">{t("创建")}</span>
                        {createChosen && <span className="max-w-28 truncate text-micro text-ink-3">{createChosen.label}</span>}
                        <ChevronRight className="size-3.5 text-ink-3" aria-hidden />
                      </DropdownMenuItem>
                    </>
                  )}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {p.onAttach && (
          <input
            ref={fileInput}
            data-composer-file
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length) p.onAttach!(files);
              e.target.value = "";
            }}
          />
        )}
        <ComposerSettings reasoning={p.reasoning} approval={p.approval} sendKey={sendKey} onSendKey={chooseSendKey} disabled={readonly} />
        </div>
        {status ? (
          <div data-composer-status className="flex min-w-0 justify-end pl-2 @max-[519px]:col-span-full @max-[519px]:row-start-2 @max-[519px]:justify-start @max-[519px]:pl-0">
            {status}
          </div>
        ) : (
          <div className="flex min-w-0 justify-end pl-2">
        {hint && (
          <span className={cn("min-w-0 shrink truncate text-caption", limitHint || attachments.some((x) => x.status === "error") ? "text-err-fg" : "text-ink-3")} title={hint}>
            {hint}
          </span>
        )}
          </div>
        )}
        {/* 回到最新、发送 / 停止键不收缩：状态再长也不能把它们挤出输入框 */}
        <span className="col-start-3 row-start-1 flex shrink-0 items-center gap-1">
          {p.trailing}
          <PrimaryAction {...p} tooLong={tooLong} onSend={send} sendKeyTitle={t("发送（{keys}）", { keys: sendHint(sendKey) })} />
        </span>
      </div>
    </div>
    </div>
  );
}

/** 底栏按钮的外观：小号、文字在窄处隐藏只留图标 */
const BAR_BUTTON = "h-7 min-w-0 shrink-0 gap-1 rounded-md px-1.5 text-caption font-normal text-ink-2 hover:text-ink";

/**
 * 这条消息的设置（乔布斯评审「该砍掉的」：「思考：关闭」「始终询问」两个芯片、「Enter 发送 · Shift+Enter 换行」不再常驻底栏）：
 * 一个小的设置按钮，点开是思考等级（只对这一条消息生效）、确认方式（作用于这个会话）、发送键三组单选，能力与控制权都在。
 * 默认值时按钮只是一个图标；改过思考等级（这一条）时按钮带上「思考：高」，自动运行时警示色带「自动运行」与一句后果——不点开也看得出不是默认。
 */
export function composerSettingsSummary(o: { reasoning?: Props["reasoning"]; approval?: Props["approval"]; sendKey: SendKey; mac?: boolean }): {
  /** 按钮名（读屏、悬停）：当前的几项设置 */
  label: string;
  /** 不是默认、要常显在按钮上的：改过的思考等级、自动运行 */
  badges: { key: "reasoning" | "solo"; text: string }[];
} {
  const parts: string[] = [];
  const badges: { key: "reasoning" | "solo"; text: string }[] = [];
  if (o.reasoning) {
    const level = o.reasoning.value ?? o.reasoning.agentLevel;
    parts.push(t("思考：{level}", { level: REASONING_LABEL[level] }));
    if (o.reasoning.value !== null && o.reasoning.value !== o.reasoning.agentLevel) badges.push({ key: "reasoning", text: t("思考：{level}", { level: REASONING_LABEL[level] }) });
  }
  if (o.approval) {
    const { shown } = approvalChoices(o.approval.value, o.approval.sandbox ?? true, o.approval.cap);
    parts.push(APPROVAL_MODE_LABEL[shown]);
    if (shown === "solo") badges.push({ key: "solo", text: APPROVAL_MODE_LABEL.solo });
  }
  parts.push(o.sendKey === "enter" ? t("Enter 发送") : t("{mod}+Enter 发送", { mod: modKeyLabel(o.mac) }));
  // 补充说明（悬停、读屏）：改过的思考等级只对这一条生效；没有权限时确认方式只读
  const notes = [
    ...(badges.some((b) => b.key === "reasoning") ? [t("只对这一条消息生效，发送后恢复默认设置")] : []),
    ...(o.approval && !o.approval.canChange ? [t("只有能编辑这个 Agent 的人能改")] : []),
  ];
  const label = t("这条消息的设置：{items}", { items: parts.join(" · ") });
  return { label: notes.length ? t("{label}（{notes}）", { label, notes: notes.join(t("；")) }) : label, badges };
}

function ComposerSettings({
  reasoning,
  approval,
  sendKey,
  onSendKey,
  disabled,
}: {
  reasoning?: Props["reasoning"];
  approval?: Props["approval"];
  sendKey: SendKey;
  onSendKey: (k: SendKey) => void;
  disabled?: boolean;
}) {
  const { label, badges } = composerSettingsSummary({ reasoning, approval, sendKey });
  const [view, setView] = useState<"root" | "reasoning" | "approval" | "send-key">("root");
  const content = useRef<HTMLDivElement>(null);
  const solo = badges.some((b) => b.key === "solo");
  const thinking = badges.find((b) => b.key === "reasoning");
  const soloNoteId = useId();
  // 换成自动运行会让这个会话里的写操作都不再问人：先说清楚再换；收紧（换回始终询问）直接生效
  const [confirmEl, ask] = useConfirm();
  const choices = approval ? approvalChoices(approval.value, approval.sandbox ?? true, approval.cap) : null;
  // 上限挡掉了更宽松的档位：菜单底部说明一行（谁设的、在哪改），不让人以为功能没了
  const capped = !!approval?.cap && approval.cap !== "solo";
  const pickApproval = (v: ApprovalMode) => {
    if (!approval || v === approval.value) return;
    if (v !== "solo") return approval.onChange?.(v);
    ask({
      title: t("切换到自动运行？"),
      description: t("这个会话里会直接执行所有操作，包括写入外部系统、发出消息，不再先问你；每一步都会留记录。随时可以换回来。"),
      confirmLabel: t("切换到自动运行"),
      tone: "primary",
      onConfirm: async () => approval.onChange?.("solo"),
    });
  };
  return (
    <>
      {confirmEl}
      <DropdownMenu onOpenChange={(o) => !o && setView("root")}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            data-composer-settings
            data-reasoning={reasoning ? (thinking ? "override" : "agent") : undefined}
            data-approval-mode={choices?.shown}
            aria-label={label}
            title={label}
            aria-describedby={solo ? soloNoteId : undefined}
            className={cn(
              BAR_BUTTON,
              !badges.length && "w-7 justify-center px-0",
              solo ? "bg-warn-bg text-warn-fg hover:bg-warn-bg hover:text-warn-fg" : thinking && "bg-accent-soft text-accent-ink hover:text-accent-ink",
            )}
          >
            <SlidersHorizontal className="size-3.5" />
            {badges.length > 0 && <span className="truncate">{badges.map((b) => b.text).join(" · ")}</span>}
          </Button>
        </DropdownMenuTrigger>
        {/* 根上三行（思考等级 / 确认方式 / 发送键，右边写当前值），点一行就地换成那一组单选与说明；第一项回到上一层。
            菜单本身矮，靠近窗口顶部时也不会被截掉；不侧弹，窄屏上不出屏 */}
        <DropdownMenuContent
          ref={content}
          side="top"
          align="start"
          collisionPadding={8}
          className={view === "approval" ? "w-[min(20rem,calc(100vw-1rem))]" : "w-64"}
          // ← 回到上一层（与侧弹子菜单的习惯一致）
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft" && view !== "root") {
              e.preventDefault();
              openView(setView, "root", content);
            }
          }}
        >
          {view !== "root" && (
            <>
              <DropdownMenuItem data-menu-back onSelect={(e) => { e.preventDefault(); openView(setView, "root", content); }}>
                <ChevronLeft />
                <span className="flex-1">{t("这条消息的设置")}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {view === "root" && (
            <>
              {reasoning && (
                <DropdownMenuItem data-settings-item="reasoning" aria-haspopup="menu" onSelect={(e) => { e.preventDefault(); openView(setView, "reasoning", content); }}>
                  <Brain />
                  <span className="flex-1">{t("思考等级")}</span>
                  <span className={cn("max-w-28 truncate text-caption", thinking ? "text-accent-ink" : "text-ink-3")}>{REASONING_LABEL[reasoning.value ?? reasoning.agentLevel]}</span>
                  <ChevronRight className="size-3.5 text-ink-3" aria-hidden />
                </DropdownMenuItem>
              )}
              {approval && choices && (
                <DropdownMenuItem data-settings-item="approval" aria-haspopup="menu" onSelect={(e) => { e.preventDefault(); openView(setView, "approval", content); }}>
                  <ShieldCheck />
                  <span className="flex-1">{t("确认方式")}</span>
                  <span className={cn("max-w-28 truncate text-caption", solo ? "text-warn-fg" : "text-ink-3")}>{APPROVAL_MODE_LABEL[choices.shown]}</span>
                  <ChevronRight className="size-3.5 text-ink-3" aria-hidden />
                </DropdownMenuItem>
              )}
              <DropdownMenuItem data-settings-item="send-key" aria-haspopup="menu" onSelect={(e) => { e.preventDefault(); openView(setView, "send-key", content); }}>
                <CornerDownLeft />
                <span className="flex-1">{t("发送键")}</span>
                <span className="max-w-28 truncate text-caption text-ink-3">{sendKey === "enter" ? "Enter" : `${modKeyLabel()}+Enter`}</span>
                <ChevronRight className="size-3.5 text-ink-3" aria-hidden />
              </DropdownMenuItem>
            </>
          )}
          {view === "reasoning" && reasoning && (
            <>
              <DropdownMenuLabel>{t("思考等级 · 只对这一条消息生效")}</DropdownMenuLabel>
              <p className="m-0 px-2 pb-1.5 text-caption text-ink-3">{t("越高想得越久、回答越慢、费用越高。")}</p>
              <DropdownMenuRadioGroup value={reasoning.value ?? "__agent"} onValueChange={(v) => reasoning.onChange(v === "__agent" ? null : (v as ReasoningLevel))}>
                <DropdownMenuRadioItem value="__agent">{t("跟随默认设置（{level}）", { level: REASONING_LABEL[reasoning.agentLevel] })}</DropdownMenuRadioItem>
                {REASONING_OPTIONS.map((o) => (
                  <DropdownMenuRadioItem key={o.value} value={o.value}>
                    {o.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          )}
          {view === "approval" && approval && choices && (
            <>
              <DropdownMenuLabel>{approval.canChange ? t("确认方式 · 作用于这个会话") : t("确认方式 · 作用于这个会话（只有能编辑这个 Agent 的人能改）")}</DropdownMenuLabel>
              {approval.note && <p className="m-0 px-2 pb-1.5 text-caption text-ink-3">{approval.note}</p>}
              <DropdownMenuRadioGroup value={choices.shown} onValueChange={(v) => pickApproval(v as ApprovalMode)}>
                {choices.options.map((m) => (
                  <DropdownMenuRadioItem key={m.value} value={m.value} disabled={!approval.canChange}>
                    <span className="flex flex-col">
                      <span className="font-medium">{m.label}</span>
                      <span className="text-caption text-ink-3">{m.description}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              {capped && (
                <p data-approval-cap className="m-0 px-2 pb-1.5 pt-1 text-caption text-ink-3">
                  {t("更宽松的确认方式由工作空间所有者在「Kumi 助手 → 权限与执行」里开放")}
                </p>
              )}
            </>
          )}
          {view === "send-key" && (
            <>
              <DropdownMenuLabel>{t("发送键 · 这台设备上的所有输入框")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sendKey} onValueChange={(v) => onSendKey(v as SendKey)}>
                <DropdownMenuRadioItem value="enter">{sendHint("enter")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="mod-enter">{sendHint("mod-enter")}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* 自动运行：警示色 + 一句后果，不用点开也知道写操作不会先问人（r7 走查）；窄处只留给读屏 */}
      {solo && (
        <span id={soloNoteId} data-approval-note className="sr-only text-caption text-warn-fg @min-[600px]:not-sr-only @min-[600px]:min-w-0 @min-[600px]:shrink @min-[600px]:truncate">
          {t("写操作不会先问你")}
        </span>
      )}
    </>
  );
}

function PrimaryAction(p: Props & { tooLong: boolean; /** 发送按钮的悬停提示：当前发送键 */ sendKeyTitle?: string }) {
  switch (p.mode) {
    case "idle":
      return p.sendLabel ? (
        <Button variant="primary" disabled={!p.value.trim() || p.tooLong} onClick={p.onSend}>
          <ArrowUp />
          {p.sendLabel}
        </Button>
      ) : (
        <Button variant="primary" size="icon" aria-label={t("发送")} title={p.sendKeyTitle} disabled={!p.value.trim() || p.tooLong} onClick={p.onSend}>
          <ArrowUp />
        </Button>
      );
    case "sending":
      return p.sendLabel ? (
        <Button variant="primary" disabled>
          <Spinner label={t("发送中…")} />
          {p.sendLabel}
        </Button>
      ) : (
        // 发送中不转圈：会话里署名后面的「正在思考…」已经是那一处在动的（docs/ui-patterns.md「运行中与等待」）
        <Button variant="primary" size="icon" aria-label={t("发送中…")} disabled>
          <ArrowUp />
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
          <Button variant="primary" disabled={p.tooLong} onClick={() => p.onSteer("steer")}>
            <CornerDownLeft />
            {t("插话")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="primary" size="icon" aria-label={t("其他发送方式")}>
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

/** 标签的外观（命令、引用、附件共用）：同样的高度、圆角、边框、字号；可移除 */
const CHIP = "inline-flex h-7 max-w-64 min-w-0 items-center gap-1.5 rounded-md border pr-1 pl-2 text-caption";
const CHIP_X = "relative hit-area flex size-5 shrink-0 items-center justify-center rounded-xs text-ink-3 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus";

/** 选定的 / 技能或模板：图标 + /名字；没绑定的技能标「本次临时使用」；带参数的模板可以打开表单 */
function CommandChip({ command, onEdit, onRemove }: { command: SlashCommand; onEdit?: () => void; onRemove?: () => void }) {
  const adHoc = command.group === "other";
  return (
    <span
      data-composer-chip="command"
      data-slash-chip={command.kind}
      title={adHoc ? t("本次临时使用：只用于这一条消息") : command.description || undefined}
      className={cn(CHIP, "border-accent-ink/30 bg-accent-soft text-accent-ink")}
    >
      {command.kind === "skill" ? <BookOpen className="size-3.5 shrink-0" /> : <FileText className="size-3.5 shrink-0" />}
      <span className="min-w-0 truncate font-mono">/{command.name}</span>
      {adHoc && <span className="shrink-0 rounded-xs bg-surface px-1 text-micro text-ink-3">{t("本次临时使用")}</span>}
      {onEdit && (
        <button type="button" aria-label={t("填写参数")} title={t("填写参数")} className={CHIP_X} onClick={onEdit}>
          <Pencil className="size-3" />
        </button>
      )}
      {onRemove && (
        <button
          type="button"
          aria-label={command.kind === "skill" ? t("移除技能 {name}", { name: command.name }) : t("移除模板 {name}", { name: command.name })}
          title={t("移除")}
          className={CHIP_X}
          onClick={onRemove}
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** 输入框上方的一个引用标签：类型图标 + 名字，可移除；看不到了（删除 / 取消分享）时标红 */
function ReferenceChip({ r, unavailable, onRemove }: { r: ReferenceRef; unavailable: boolean; onRemove?: (id: string) => void }) {
  return (
    <li
      data-composer-chip="reference"
      data-reference-unavailable={unavailable ? "true" : undefined}
      title={unavailable ? t("已删除或你没有查看权限") : r.name}
      className={cn(CHIP, unavailable ? "border-err-fg/50 bg-err-bg text-err-fg" : "border-border-soft bg-surface-2 text-ink-2")}
    >
      <ReferenceIcon kind={r.kind} name={r.name} className="size-3.5 shrink-0 text-ink-3" />
      <span className={cn("min-w-0 truncate", unavailable && "line-through")}>{r.name}</span>
      {onRemove && (
        <button type="button" aria-label={t("移除引用 {name}", { name: r.name })} title={t("移除")} className={CHIP_X} onClick={() => onRemove(r.id)}>
          <X className="size-3" />
        </button>
      )}
    </li>
  );
}

/** 输入框上方的一个附件标签：缩略图（图片）或类型图标、名字、大小 / 上传进度 / 失败原因；底边是上传进度条 */
/** 输入框里的一个附件（新建企划页也用它：同一种样子、进度、重试） */
export function AttachmentChip({ a, onRemove, onRetry }: { a: ComposerAttachment; onRemove?: (id: string) => void; onRetry?: (id: string) => void }) {
  // 字节发完、等服务端存好的那一下停在 99%，不显示「上传中 100%」
  const pct = a.progress === undefined ? undefined : Math.min(99, Math.round(a.progress * 100));
  const failed = a.status === "error";
  const status = failed
    ? a.error || t("上传失败")
    : a.status === "uploading"
      ? pct === undefined
        ? t("上传中…")
        : t("上传中 {pct}%", { pct })
      : formatBytes(a.size);
  return (
    <li
      data-composer-chip="attachment"
      data-attachment-status={a.status}
      className={cn(CHIP, "relative overflow-hidden", failed ? "border-err-fg/50 bg-err-bg text-err-fg" : "border-border-soft bg-surface-2 text-ink-2")}
      title={failed && a.error ? a.error : a.name}
    >
      <span className="relative flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-xs">
        {a.previewUrl && isPreviewImage(a.mimeType) ? (
          <img src={a.previewUrl} alt={a.name} className={cn("size-full object-cover", a.status === "uploading" && "opacity-60")} />
        ) : (
          <AttachmentIcon name={a.name} mimeType={a.mimeType} className="size-3.5 text-ink-3" />
        )}
        {a.status === "uploading" && (
          <span className="absolute inset-0 flex items-center justify-center bg-surface/40">
            <Spinner label={t("上传中")} className="size-3" />
          </span>
        )}
        {failed && (
          <span className="absolute inset-0 flex items-center justify-center bg-surface/70">
            <CircleAlert className="size-3 text-err-fg" />
          </span>
        )}
      </span>
      <span className="min-w-0 truncate">{a.name}</span>
      <span className={cn("max-w-28 shrink-0 truncate text-micro", failed ? "text-err-fg" : "text-ink-3")}>{status}</span>
      {failed && onRetry && (
        <button type="button" aria-label={t("重试上传 {name}", { name: a.name })} title={t("重试")} className={CHIP_X} onClick={() => onRetry(a.id)}>
          <RotateCw className="size-3" />
        </button>
      )}
      {onRemove && (
        <button type="button" aria-label={t("移除附件 {name}", { name: a.name })} title={t("移除")} className={CHIP_X} onClick={() => onRemove(a.id)}>
          <X className="size-3" />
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
          {/* 进度用 scaleX 画（门槛 M09：只动 transform / opacity，不过渡宽度） */}
          <div
            className={cn("h-full origin-left bg-accent-ink", pct === undefined ? "w-1/3 animate-pulse" : "w-full transition-transform duration-panel")}
            style={pct !== undefined ? { transform: `scaleX(${Math.max(4, pct) / 100})` } : undefined}
          />
        </div>
      )}
    </li>
  );
}
