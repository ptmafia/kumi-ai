/**
 * 落地页编辑器的状态（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §6.4、§8）：
 *   - 草稿：useModuleDraft<string>（服务端草稿是唯一真相；编辑器每改一步读 getHtml() 交给草稿，防抖 800ms PUT /draft { baseRev }；409 进冲突）；
 *     服务端把外链图片下载进媒体库时带回改写后的源：只改那几个地址（mediaRewriteOps），不整份重载、不丢撤销栈；
 *   - 撤销栈：编辑器自己的历史（含 AI 应用的那一步），⌘Z 撤完照常自动保存；
 *   - AI：发送前先存掉没存的改动再 aiStartTurn（controller.beforeSend）；运行真实结束（完成 / 停止 / 出错，controller.aiLockNext）才 aiEndTurn；module_edited 接得上就 aiApplyBlock 同一组 op，
 *     被拒或跳号整份重载；
 *   - 只读（查看者、冲突待重载）：用编辑器的 AI 锁定挡住一切编辑（选中、看都照常）；
 *   - A/B 测试的版本 B（variant，计划 2026-11-22-ptengine-native Task 20）：同一个编辑器换成读写版本 B（GET / PUT /ab-tests/:id/variant）。
 *     切换前宿主先 flush；切换时整份载入（撤销栈清空）、期间锁住。版本 B 只存区块：一步编辑动到了外壳（字体、主题颜色……两版共用）当场撤回并说明；
 *     服务端回 409 abtest_shell_changed（原版的共用部分刚被改过）时记下 sharedRejected，横幅说明并给重新载入。
 *   - 弹窗画布（onsite，计划 2026-11-22-ptengine-native Task 27）：同一个编辑器读写站内触达的创意（GET / PUT /onsite-messages/:id/creative）。
 *     草稿值是 { source, envelope, backdrop } 的 JSON（onsiteDraft.ts）；帧与外壳换成弹窗画布（onsite/onsiteHost.ts），信封改动经 commitEnvelope 进撤销栈。
 *     A/B「两版创意」的版本 B（Task 32；variant 给了时）：同一份创意文档里的版本 B 源（还没有时是原版的复制），保存带 variant: "b"；信封、底图两版共用。
 *     关闭按钮删掉、放进弹窗组件集以外的东西：当场撤回并说明（服务端同样拒收）。库组件只认 Kumi 表单。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { LandingPageCheck, LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { canEdit as canEditRole } from "@/app/permissions";
import { useModuleDraft } from "@/features/modules/useModuleDraft";
import type { ModuleEditedEvent } from "@/features/modules/moduleEvents";
import { t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { getAbVariant, saveAbVariant } from "@/features/abtests/api";
import { shellOf, touchedBlocks } from "@/features/abtests/dom";
import { checkLandingPage, getLandingPage, landingComponentsCatalog, saveLandingDraft } from "../api";
import { aiLockNext, beforeSend as planBeforeSend, editedAction, type AiLock, type AiLockEvent } from "./controller";
import { createStore, mediaRewriteOps, openEditor, type EditorSession } from "./editorHost";
import { FORM_COMPONENT_ID, kumiFormCanvasEntry } from "./kumiFormComponent";
import { createLibraryRequests } from "./libraryRequests";
import { getOnsiteCreative, checkOnsiteCreative, saveOnsiteCreative } from "@/features/onsite/api";
import { hasCloseButton, onsiteStructureProblem, POSITION_OF_PLACEMENT, resolveFrame, type OnsiteCheck, type OnsiteCreativeView, type OnsiteFrame } from "../../../../shared/onsite/creative.ts";
import { onsiteEnvelopeHost, type OnsiteHost } from "./onsite/onsiteHost";
import { decodeOnsiteDraft, encodeOnsiteDraft, sameEnvelope } from "./onsite/onsiteDraft";

/** 编辑器错误码 → 给人看的提示（只提示用户动作被拒的几类；其余记日志） */
function errorToast(code: string): string | null {
  switch (code) {
    case "IMAGE_URL_INVALID":
      return t("这个图片地址用不了");
    case "INSERT_TARGET_INVALID":
    case "INSERT_FRAGMENT_INVALID":
    case "DRAW_NO_SECTION":
      return t("这里放不下这个元素，先选中一个区块或容器");
    case "MOVE_REJECTED":
      return t("不能移到那里");
    case "PANEL_VALUE_INVALID":
    case "PANEL_VALUE_MISMATCH":
    case "ATTR_VALUE_INVALID":
    case "RTE_VALUE_INVALID":
    case "FLUID_RANGE_INVALID":
      return t("这个值用不了");
    case "RTE_LINK_INVALID":
      return t("链接地址用不了");
    case "ANCHOR_ID_INVALID":
      return t("锚点只能用字母、数字、- 和 _，并以字母开头");
    case "ANCHOR_ID_DUPLICATE":
      return t("页面上已经有这个锚点了");
    case "COMPONENT_SETTING_INVALID":
      return t("组件设置不对");
    case "FONT_IN_USE":
      return t("还有元素在用这个字体");
    case "FONT_INPUT_INVALID":
      return t("字体设置不对");
    case "PREVIEW_FRAME_LIMIT":
      return t("最多 3 个预览画布");
    case "PREVIEW_FRAME_WIDTH_INVALID":
      return t("画布宽度不对");
    default:
      return null;
  }
}

export type AiRequest = { id: number; text: string; send: boolean; skill?: string };
/** 编辑的是 A/B 测试的版本 B：testId 是测试资产；editable = 测试还是草稿（发布后版本 B 只读） */
export type LpVariant = { testId: string; editable: boolean } | null;

const emptyStore = createStore(0);
/** 发出去后运行一直没起来时的兜底解锁（正常情况下锁跟着运行的真实开始 / 结束走） */
const SAFETY_MS = 120_000;

export function useLpEditor(id: string, role: Parameters<typeof canEditRole>[0], variant: LpVariant = null, onsite = false) {
  const [record, setRecord] = useState<LandingPageRecord | null>(null);
  /** 弹窗画布：这条站内触达的创意视图（名字、形式、权限、依据、目标） */
  const [onsiteView, setOnsiteView] = useState<OnsiteCreativeView | null>(null);
  /** AI 改了位置（投放规则）：宿主页给提示与撤回 */
  const placementSeen = useRef(0);
  const placementNotice = useRef<(after: string, before: string | null) => void>(() => {});
  const setPlacementNotice = useCallback((fn: (after: string, before: string | null) => void) => void (placementNotice.current = fn), []);
  /** 点了弹窗空白处：宿主打开「弹窗设置」 */
  const blankClick = useRef<() => void>(() => {});
  const setBlankClick = useCallback((fn: () => void) => void (blankClick.current = fn), []);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [session, setSession] = useState<EditorSession | null>(null);
  const [rejection, setRejection] = useState<{ rule: string; message: string } | null>(null);
  const sessionRef = useRef<EditorSession | null>(null);
  sessionRef.current = session;
  /** 编辑器里此刻的源（最近一次读到的 getHtml）；草稿里的值和它不同 = 外面换了（重载、版本恢复），要载入编辑器 */
  const editorHtml = useRef<string | null>(null);
  /** 正在应用 AI 的一笔 / 服务端的地址改写：这期间的文档变化不当成手动改动 */
  const applying = useRef(false);
  const rewritten = useRef<string | null>(null);
  /**
   * 正在「看改动」（区块数据建议，block-data/suggestionHost.tsx）：预览在画布上面另一层只读编辑器里，用户的编辑器不动；
   * 这期间界面上会改页面的控件不可用（locked）。previewGuard：AI 改好一笔 / 发消息 / AI 开始改之前先退出对照。
   */
  const [previewing, setPreviewing] = useState(false);
  const previewGuard = useRef<(() => void) | null>(null);
  const setPreviewGuard = useCallback((fn: (() => void) | null) => void (previewGuard.current = fn), []);
  /** 退出「看改动」（切换版本前）：没在看时什么都不做 */
  const endPreview = useCallback(() => previewGuard.current?.(), []);

  // 版本 B：载入按现在要看的（variantRef），保存按草稿载入时对的那一份（loadedFor）——切换途中还没存的改动不会存错地方
  const variantRef = useRef(variant);
  variantRef.current = variant;
  const loadedFor = useRef<string | null>(null);
  /** 画布上实际载入的是哪一份（测试资产 id；原版为 null）：「现在在哪一版」按它判断，不按地址 */
  const [loadedTestId, setLoadedTestId] = useState<string | null>(null);
  const [sharedRejected, setSharedRejected] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      if (onsite) {
        const c = await getOnsiteCreative(id);
        setOnsiteView(c);
        setLoadError(null);
        // 版本 B（Task 32）：同一个修订号，源换成版本 B 的（还没有时从原版复制，第一次保存就建出来）
        const b = !!variantRef.current;
        loadedFor.current = b ? "b" : null;
        setLoadedTestId(b ? "b" : null);
        return { rev: c.rev, value: encodeOnsiteDraft({ source: b ? (c.variant?.source ?? c.source) : c.source, envelope: c.envelope, backdrop: c.backdrop }) };
      }
      const v = variantRef.current;
      if (v) {
        const [r, b] = await Promise.all([getLandingPage(id), getAbVariant(v.testId)]);
        setRecord(r);
        setLoadError(null);
        loadedFor.current = v.testId;
        setLoadedTestId(v.testId);
        return { rev: b.rev, value: b.source };
      }
      const r = await getLandingPage(id);
      setRecord(r);
      setLoadError(null);
      loadedFor.current = null;
      setLoadedTestId(null);
      return { rev: r.draftRev, value: r.draft };
    } catch (e) {
      const err = e as { status?: number; message?: string };
      setLoadError({ status: err.status, message: err.message ?? "" });
      throw e;
    }
  }, [id, onsite]);
  const save = useCallback(
    async (baseRev: number, source: string) => {
      if (onsite) {
        const d = decodeOnsiteDraft(source);
        const r = await saveOnsiteCreative(id, { baseRev, source: d.source, envelope: d.envelope, backdrop: d.backdrop, ...(loadedFor.current ? { variant: "b" as const } : {}) });
        if (r.source && r.source !== d.source) rewritten.current = r.source;
        return { rev: r.rev };
      }
      const testId = loadedFor.current;
      if (testId) {
        try {
          const r = await saveAbVariant(testId, baseRev, source);
          if (r.source && r.source !== source) rewritten.current = r.source;
          return { rev: r.rev };
        } catch (e) {
          const err = e as ApiError;
          if (err.code === "abtest_shell_changed") setSharedRejected(String(err.details?.what ?? "shell"));
          throw e;
        }
      }
      const r = await saveLandingDraft(id, baseRev, source);
      if (r.source && r.source !== source) rewritten.current = r.source;
      return { rev: r.rev };
    },
    [id, onsite],
  );
  const draft = useModuleDraft<string>(load, save);

  const permission = onsite ? onsiteView?.permission : record?.permission;
  const canEdit = canEditRole(role) && (permission === "edit" || permission === "manage") && (!variant || variant.editable);
  /** 正在换版本（原版 ↔ 版本 B）：载入新的那一份之前锁住，不让改动落到半路 */
  const [switching, setSwitching] = useState(false);
  /** 换版本后要整份载入一次（两份源一样时也要：撤销栈不能跨版本） */
  const [switchSeq, setSwitchSeq] = useState(0);
  const forceLoad = useRef(false);
  /** 编辑器里这份源的外壳（版本 B 只改区块：一步编辑动了外壳就当场撤回） */
  const baseShell = useRef<string | null>(null);
  // AI 锁定：发送 → 等运行开始（pending）→ 运行中（running）→ 运行真实结束才解开（controller.aiLockNext）
  const [lock, setLock] = useState<AiLock>({ pending: false, running: false });
  const aiRunning = lock.running || lock.pending;
  const readOnly = !canEdit || draft.status === "conflict";
  /** 查看者：编辑器不加锁（照样能选中、看图层和检视面板），画布上直接动了的改动当场撤回，不保存 */
  const viewer = !canEdit;
  const viewerRef = useRef(viewer);
  viewerRef.current = viewer;
  /** 对页面有编辑权限（版本 B 只读是因为测试发布了，不是因为只能查看） */
  const canEditRef = useRef(false);
  canEditRef.current = canEditRole(role) && (permission === "edit" || permission === "manage");
  const reverting = useRef(false);
  /** 测试进行中原版里锁定的块（id → 名字；Task 23）：一步编辑动了它们就当场撤回并说明（服务端写草稿时同样拒绝，abtest_block_locked） */
  const lockedRef = useRef<Map<string, { name: string; base: string | null }> | null>(null);
  const setLockedBlocks = useCallback((m: Map<string, { name: string; base: string | null }> | null) => void (lockedRef.current = m && m.size ? m : null), []);

  // ── 挂编辑器 ──
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const value = draft.value;
  const opened = useRef(false);
  // 库组件目录的请求：会话就位前编辑器就会问，先记着、就位后补上（libraryRequests.ts）
  const libraryAsked = useRef(createLibraryRequests());
  const [missingComponents, setMissingComponents] = useState<string[]>([]);

  const provideLibrary = useCallback(
    async (ids: string[]) => {
      const todo = libraryAsked.current.want(ids, !!sessionRef.current);
      if (!todo.length) return;
      // 弹窗画布只认 Kumi 表单（组件库里的组件能带脚本，弹窗里不放）
      if (onsite) {
        const missing = todo.filter((x) => x !== FORM_COMPONENT_ID);
        sessionRef.current?.handle.provideLibraryComponents({ entries: todo.includes(FORM_COMPONENT_ID) ? { [FORM_COMPONENT_ID]: kumiFormCanvasEntry() } : {}, missing });
        if (missing.length) setMissingComponents((m) => [...new Set([...m, ...missing])]);
        return;
      }
      try {
        const answer = await landingComponentsCatalog(id, todo);
        const entries = { ...answer.entries };
        // Kumi 表单：画布里画这份表单的静态预览（kumiFormComponent.ts），不是空容器
        if (entries[FORM_COMPONENT_ID]) entries[FORM_COMPONENT_ID] = kumiFormCanvasEntry();
        sessionRef.current?.handle.provideLibraryComponents({ entries, missing: answer.missing });
        if (answer.missing.length) setMissingComponents((m) => [...new Set([...m, ...answer.missing])]);
      } catch {
        libraryAsked.current.forget(todo);
        sessionRef.current?.handle.provideLibraryComponents({ entries: {}, missing: todo });
      }
    },
    [id, onsite],
  );

  /** 撤回刚才那一步（查看者、版本 B 动了外壳、弹窗画布删了关闭按钮……）：撤回期间的文档变化不当成改动 */
  const revertStep = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    reverting.current = true;
    try {
      s.handle.undo();
    } finally {
      reverting.current = false;
    }
  }, []);
  /** 弹窗画布：草稿值里除了源与信封的那一份（底图） */
  const backdropRef = useRef<OnsiteCreativeView["backdrop"]>(null);
  /** 弹窗画布的宿主（就地重画位置）与现在的位置（投放规则 rules.placement；不在编辑器的信封历史里） */
  const hostRef = useRef<OnsiteHost | null>(null);
  const positionRef = useRef<number | null>(null);
  /** AI 改了弹窗设置（{ frame }）：这一轮结束、编辑器解锁后再 commitEnvelope（进撤销栈），期间草稿值按它算 */
  const pendingEnvelope = useRef<OnsiteFrame | null>(null);
  /** 现在的信封：AI 待应用的那份优先；位置按投放规则 */
  const envNow = useCallback((h: { envelope(): unknown }): OnsiteFrame => {
    const env = resolveFrame(pendingEnvelope.current ?? h.envelope());
    return positionRef.current === null ? env : resolveFrame({ ...env, position: positionRef.current });
  }, []);

  /** 文档变了：读源交给草稿（AI 应用 / 地址改写期间不算手动改动） */
  const onDocChange = useCallback(() => {
    const s = sessionRef.current;
    if (!s || applying.current || reverting.current) return;
    if (viewerRef.current) {
      reverting.current = true;
      try {
        s.handle.undo();
      } finally {
        reverting.current = false;
      }
      toast(onsite ? t("你只能查看这条站内触达，改动没有保留") : loadedFor.current && canEditRef.current ? t("A/B 测试正在发布或已经发布，版本 B 现在不能改，改动没有保留") : t("你只能查看这个落地页，改动没有保留"), { id: "lp-viewer-revert" });
      return;
    }
    const html = s.handle.getHtml();
    if (onsite) {
      // 弹窗画布：关闭按钮必须在、只放弹窗组件集（服务端同一条规则，这里当场撤回并说明，不等保存被拒）
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (!hasCloseButton(doc.body)) {
        revertStep();
        toast(t("关闭按钮必须保留"), { position: "bottom-center", id: "onsite-close-required", description: t("访客要能随时关掉弹窗：可以改它的样式和位置，不能删。"), duration: 6000 });
        return;
      }
      if (onsiteStructureProblem(doc)) {
        revertStep();
        toast(t("这个放不进弹窗"), { position: "bottom-center", id: "onsite-component", description: t("弹窗里只能放标题、正文、图片、按钮、优惠码、Kumi 表单和关闭按钮。"), duration: 6000 });
        return;
      }
      const value = encodeOnsiteDraft({ source: html, envelope: envNow(s.handle), backdrop: backdropRef.current });
      if (value === editorHtml.current) return;
      editorHtml.current = value;
      draft.setValue(value);
      return;
    }
    if (html === editorHtml.current) return;
    // 版本 B：这一步动了两版共用的外壳（字体、主题颜色、<head>）——当场撤回，就地说明在原版里改
    if (loadedFor.current && baseShell.current !== null && shellOf(html) !== baseShell.current) {
      reverting.current = true;
      try {
        s.handle.undo();
      } finally {
        reverting.current = false;
      }
      toast(t("这一步改的是两版共用的部分（字体、主题颜色这类），版本 B 里不能改"), {
        id: "lp-variant-shared",
        description: t("切到原版改，两版一起生效；版本 B 只改块的内容、增删块、移动块。"),
        duration: 8000,
      });
      return;
    }
    // 原版：测试进行中的块两版都锁定——这一步动了它们，当场撤回，就地说明
    const locked = lockedRef.current;
    if (!loadedFor.current && locked && editorHtml.current !== null) {
      // 改回对照组的样子（测试开始前草稿里改过、现在还原）不算动
      const hit = touchedBlocks(editorHtml.current, html, new Set(locked.keys()), new Map([...locked].map(([id, x]) => [id, x.base])));
      if (hit.length) {
        reverting.current = true;
        try {
          s.handle.undo();
        } finally {
          reverting.current = false;
        }
        toast(t("「{name}」正在 A/B 测试中，两个版本都不能改", { name: hit.map((id) => locked.get(id)?.name || id).join(t("、")) }), {
          id: "lp-abtest-locked",
          description: t("停止或推全之后再改；没在测试中的块照常改，发布后两个版本一起变。"),
          duration: 8000,
        });
        return;
      }
    }
    editorHtml.current = html;
    draft.setValue(html);
  }, [draft]);
  const docChange = useRef(onDocChange);
  docChange.current = onDocChange;

  /** 弹窗画布换信封（外面换了：AI 改了弹窗设置、撤回、重新载入）要整个重开编辑器（信封只能经 commitEnvelope 进历史） */
  const [remount, setRemount] = useState(0);
  useEffect(() => {
    if (!container || value === null || opened.current) return;
    opened.current = true;
    let alive = true;
    let made: EditorSession | null = null;
    const od = onsite ? decodeOnsiteDraft(value) : null;
    if (od) {
      backdropRef.current = od.backdrop;
      positionRef.current = od.envelope.position;
      pendingEnvelope.current = null;
    }
    const host = od ? onsiteEnvelopeHost(od.envelope, () => blankClick.current()) : null;
    hostRef.current = host;
    void openEditor(container, od ? od.source : value, {
      onDocChange: () => docChange.current(),
      onLibraryNeeded: (ids) => void provideLibrary(ids),
      onError: (e) => {
        const msg = errorToast(e.code);
        if (msg) toast.error(msg);
        else console.warn(`[lp-editor] ${e.code}: ${e.message}`);
      },
    }, host).then((r) => {
      if (!alive) {
        if ("session" in r) r.session.destroy();
        return;
      }
      if ("rejection" in r) return setRejection(r.rejection);
      made = r.session;
      editorHtml.current = od ? encodeOnsiteDraft({ source: r.session.handle.getHtml(), envelope: envNow(r.session.handle), backdrop: od.backdrop }) : r.session.handle.getHtml();
      baseShell.current = shellOf(editorHtml.current);
      sessionRef.current = r.session;
      setSession(r.session);
      // 打开过程中编辑器问过的库组件（那时会话还没就位）：现在补上
      const waiting = libraryAsked.current.takeWaiting();
      if (waiting.length) void provideLibrary(waiting);
      // 开发环境里留一个把手给走查脚本（生产构建里没有）
      if (import.meta.env.DEV) (window as unknown as { __lpHandle?: unknown }).__lpHandle = r.session.handle;
    });
    return () => {
      alive = false;
      made?.destroy();
      sessionRef.current = null;
      opened.current = false;
      libraryAsked.current.reset();
      setSession(null);
    };
    // 只在容器就位、第一次拿到草稿时挂一次；之后草稿变化走下面的同步（弹窗画布换了信封时 remount 重开）
  }, [container, value === null, remount]); // eslint-disable-line react-hooks/exhaustive-deps

  // 草稿被外面换了（重载、版本恢复、冲突后重新载入）：整份载入编辑器（撤销栈清空）
  useEffect(() => {
    const s = session;
    if (!s || value === null || (value === editorHtml.current && !forceLoad.current)) return;
    forceLoad.current = false;
    if (onsite) {
      const d = decodeOnsiteDraft(value);
      backdropRef.current = d.backdrop;
      // 位置跟着投放规则：宿主就地重画，不进历史
      positionRef.current = d.envelope.position;
      hostRef.current?.setPosition(d.envelope.position);
      // 只换了底图：编辑器不动
      if (d.source === s.handle.getHtml() && sameEnvelope(d.envelope, envNow(s.handle))) return void (editorHtml.current = value);
      // 信封变了（不是位置、也不是 AI 改的那一笔——那一笔在 onEdited 里接）：整个重开（撤销栈清空，同落地页整份载入）
      if (!sameEnvelope(d.envelope, envNow(s.handle))) {
        editorHtml.current = null;
        opened.current = false;
        s.destroy();
        sessionRef.current = null;
        setSession(null);
        setRemount((n) => n + 1);
        return;
      }
      editorHtml.current = value;
      libraryAsked.current.reset();
      setMissingComponents([]);
      s.handle.load(d.source);
      return;
    }
    editorHtml.current = value;
    libraryAsked.current.reset();
    setMissingComponents([]);
    s.handle.load(value);
    baseShell.current = shellOf(s.handle.getHtml());
  }, [session, value, switchSeq]);

  // 换版本（原版 ↔ 版本 B）：按新的那一份重新载入草稿（宿主切换前已 flush），整份载入编辑器
  const variantKey = variant?.testId ?? null;
  const firstVariant = useRef(variantKey);
  // 载入失败：画布上还是上一份，保持锁住（不让改动落到半路），横幅给「重试」
  const [switchFailed, setSwitchFailed] = useState(false);
  const [switchTry, setSwitchTry] = useState(0);
  useEffect(() => {
    if (firstVariant.current === variantKey && !switchTry) return;
    firstVariant.current = variantKey;
    let alive = true;
    setSwitching(true);
    setSwitchFailed(false);
    setSharedRejected(null);
    void draft.reload().then(
      () => {
        if (!alive) return;
        forceLoad.current = true;
        setSwitchSeq((n) => n + 1);
        setSwitching(false);
      },
      () => alive && setSwitchFailed(true),
    );
    return () => void (alive = false);
  }, [variantKey, switchTry]); // eslint-disable-line react-hooks/exhaustive-deps
  const retrySwitch = useCallback(() => setSwitchTry((n) => n + 1), []);

  // 保存后服务端改写了外链图片地址：只改那几个地址
  useEffect(() => {
    const s = session;
    const src = rewritten.current;
    if (!s || !src || draft.status !== "saved") return;
    rewritten.current = null;
    const ops = mediaRewriteOps(s.handle.getHtml(), src);
    if (ops === null) {
      editorHtml.current = onsite ? encodeOnsiteDraft({ source: src, envelope: envNow(s.handle), backdrop: backdropRef.current }) : src;
      s.handle.load(src);
      return;
    }
    if (!ops.length) return;
    s.handle.applyOps(ops);
    // 这一步是服务端已经存下的样子：让它作为新的草稿值（随后的自动保存内容与服务端一致）
  }, [session, draft.status, draft.rev]);

  // ── 只读 / AI 锁定 ──
  // locked：界面上会改页面的控件不可用（查看者、冲突待重载、AI 在改）；editorLock：编辑器本身锁住（AI 在改、冲突待重载），查看者不锁，照样能选中、看
  const locked = readOnly || aiRunning || previewing || switching;
  const editorLock = aiRunning || draft.status === "conflict" || switching;
  useEffect(() => {
    const h = session?.handle;
    if (!h) return;
    if (editorLock && !h.aiLocked()) h.aiStartTurn();
    if (!editorLock && h.aiLocked()) h.aiEndTurn();
  }, [session, editorLock]);

  /** AI 改的弹窗设置：解锁后进编辑器的信封历史（一步，⌘Z 能撤回）；草稿值早已按它算好，这一步不再触发保存 */
  function applyPendingEnvelope() {
    const h = sessionRef.current?.handle;
    const env = pendingEnvelope.current;
    if (!h || !env || h.aiLocked()) return;
    applying.current = true;
    try {
      h.commitEnvelope(env);
    } finally {
      applying.current = false;
      pendingEnvelope.current = null;
    }
  }
  useEffect(() => {
    if (!editorLock && pendingEnvelope.current) applyPendingEnvelope();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const lockEvent = useCallback((e: AiLockEvent) => setLock((s) => aiLockNext(s, e)), []);
  // 兜底：发出去之后运行一直没起来（网络断了、会话没取到 outbox）——2 分钟后解开，不打断真在跑的运行
  useEffect(() => {
    if (!lock.pending) return;
    const timer = setTimeout(() => lockEvent("safetyTimeout"), SAFETY_MS);
    return () => clearTimeout(timer);
  }, [lock.pending, lockEvent]);

  /** AI 面板发消息前：先存掉没存的改动，再进 AI 锁定（按下发送那一刻起锁住，直到这一轮真的结束） */
  const beforeSend = useCallback(async () => {
    previewGuard.current?.();
    await planBeforeSend({
      status: () => draft.status,
      flush: draft.flush,
      startTurn: () => {
        const h = sessionRef.current?.handle;
        if (h && !h.aiLocked()) h.aiStartTurn();
        lockEvent("send");
      },
    });
  }, [draft, lockEvent]);

  /** 面板报这一轮在不在进行（发送中或运行中）：开始 → 锁住；结束（完成 / 停止 / 出错）→ 解开 */
  const setAiRunning = useCallback(
    (v: boolean) => {
      if (v) previewGuard.current?.();
      lockEvent(v ? "busy" : "idle");
      if (v) {
        const h = sessionRef.current?.handle;
        if (h && !h.aiLocked()) h.aiStartTurn();
      }
    },
    [lockEvent],
  );
  const sendFailed = useCallback(() => lockEvent("sendFailed"), [lockEvent]);
  const panelDetached = useCallback(() => lockEvent("detached"), [lockEvent]);

  const reload = useCallback(async () => {
    setSharedRejected(null);
    await draft.reload();
  }, [draft]);

  /** AI 改好了一笔：接得上就在编辑器里应用同一组 op（进撤销栈，⌘Z 能撤）；被拒或跳号整份重载 */
  const onEdited = useCallback(
    (e: ModuleEditedEvent) => {
      // 正在看改动：先退出对照，再应用这一笔（不叠在旧的预览上）
      previewGuard.current?.();
      const s = sessionRef.current;
      // 弹窗画布的两版创意共用一个修订号（Task 32）：AI 改的是另一版时，画布上这一版整份重载（接上新修订号，不把那一版的 op 套到这一版上）
      if (onsite && ((e as { variant?: string }).variant === "b") !== !!loadedFor.current && e.rev > draft.rev) return void reload().catch(() => {});
      // 弹窗画布：AI 改了弹窗设置（{ frame }，事件带新信封）——接得上就先接修订号与草稿值，信封等这一轮结束、解锁后 commitEnvelope（进撤销栈），不重开编辑器
      const frameEnv = onsite ? (e as { envelope?: unknown }).envelope : undefined;
      // AI 改了位置（写进投放规则，序号是规则的 updatedAt，不占创意修订号）：位置不在信封历史里，宿主马上就地重画，宿主页给提示（带撤回）
      const ev = e as { placement?: string; placementBefore?: string; placementAt?: number };
      if (onsite && ev.placement && typeof ev.placementAt === "number" && ev.placementAt > placementSeen.current) {
        placementSeen.current = ev.placementAt;
        const pos = POSITION_OF_PLACEMENT[ev.placement];
        if (pos !== undefined) {
          positionRef.current = pos;
          hostRef.current?.setPosition(pos);
          placementNotice.current(ev.placement, ev.placementBefore ?? null);
        }
      }
      if (onsite && ev.placement && !frameEnv) return;
      if (frameEnv && s) {
        if (e.rev <= draft.rev) return;
        if (e.baseRev !== draft.rev || draft.status !== "saved") return void reload().catch(() => {});
        pendingEnvelope.current = resolveFrame(frameEnv);
        const v = encodeOnsiteDraft({ source: s.handle.getHtml(), envelope: envNow(s.handle), backdrop: backdropRef.current });
        editorHtml.current = v;
        draft.adopt(e.rev, v);
        if (!s.handle.aiLocked()) applyPendingEnvelope();
        return;
      }
      const action = editedAction({ localRev: draft.rev, status: draft.status, event: e });
      if (action === "ignore") return;
      if (action === "conflict") return draft.adopt(e.rev, draft.value ?? "");
      if (action === "adopt") return draft.adopt(e.rev, draft.value ?? "");
      if (action === "reload" || !s) return void reload().catch(() => {});
      const h = s.handle;
      applying.current = true;
      let applied = false;
      try {
        const base = h.aiRequestContext()?.baseVersion ?? h.history().version;
        applied = h.aiApplyBlock({ baseVersion: base, ops: e.ops as never }).applied;
      } finally {
        applying.current = false;
      }
      if (!applied) return void reload().catch(() => {});
      const html = onsite ? encodeOnsiteDraft({ source: h.getHtml(), envelope: envNow(h), backdrop: backdropRef.current }) : h.getHtml();
      editorHtml.current = html;
      draft.adopt(e.rev, html);
    },
    [draft, reload], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /**
   * 服务端撤回了刚采用的那一笔（POST …/revisions/undo，新修订号 rev）：画布上那一步之后没再改过（版本号还是 after）就本地撤掉那一步、
   * 草稿接上新修订号，撤销栈照旧；否则整份重载。
   */
  const revertApplied = useCallback(
    (rev: number, after: number) => {
      const h = sessionRef.current?.handle;
      if (!h || h.history().version !== after || draft.status !== "saved") return void reload().catch(() => {});
      applying.current = true;
      try {
        h.undo();
      } finally {
        applying.current = false;
      }
      const html = onsite ? encodeOnsiteDraft({ source: h.getHtml(), envelope: envNow(h), backdrop: backdropRef.current }) : h.getHtml();
      editorHtml.current = html;
      draft.adopt(rev, html);
    },
    [draft, reload],
  );

  /** 代码栏「应用」：整份换上新源（先过打开校验，不合格换回原来的并返回原因） */
  const applySource = useCallback(
    (src: string): string | null => {
      const s = sessionRef.current;
      if (!s) return t("编辑器还没打开");
      const h = s.handle;
      const prev = h.getHtml();
      const before = h.errors().length;
      h.load(src);
      const missing = h.errors().slice(before).some((e) => e.code === "FORMAT_MISSING");
      const issues = missing ? [] : h.validate().issues;
      const bad = missing ? t("缺少 v4 格式标记（lpx-format）") : issues.some((i) => i.rule === "INLINE_STYLE") ? t("不能写内联样式（style 属性），请改用 class") : issues.some((i) => i.rule === "SCRIPT_FORBIDDEN") ? t("不能写脚本或事件属性") : null;
      if (bad) {
        h.load(prev);
        return bad;
      }
      const html = h.getHtml();
      editorHtml.current = html;
      libraryAsked.current.reset();
      draft.setValue(html);
      return null;
    },
    [draft],
  );

  // ── 页面检查（服务端：阻止发布项，草稿存好后刷新） ──
  const [check, setCheck] = useState<LandingPageCheck | null>(null);
  /** 弹窗画布的发布前检查（服务端编译信封后算：大小、图片、脚本、关闭按钮、对比度、手机遮罩、表单） */
  const [onsiteCheck, setOnsiteCheck] = useState<OnsiteCheck | null>(null);
  const refreshCheck = useCallback(async () => {
    try {
      if (onsite) return void setOnsiteCheck(await checkOnsiteCreative(id, variantRef.current ? "b" : undefined));
      setCheck(await checkLandingPage(id));
    } catch {
      /* 检查失败不挡编辑：下次保存后再取 */
    }
  }, [id, onsite]);
  useEffect(() => {
    // 页面检查是原版草稿的（服务端只查原版）：落地页的版本 B 里不取；弹窗画布的版本 B 查版本 B
    if (draft.status !== "saved" || draft.loading || (variantRef.current && !onsite)) return;
    const timer = setTimeout(() => void refreshCheck(), 400);
    return () => clearTimeout(timer);
  }, [draft.rev, draft.status, draft.loading, refreshCheck]);

  // ── AI 面板的请求（「AI 改文案」预填、「AI 命名埋点」直接发） ──
  const [aiRequest, setAiRequest] = useState<AiRequest | null>(null);
  const reqSeq = useRef(0);
  /** skill：用这个技能直接发（数据层的芯片、「让 AI 改这块」用 landing-page-analysis） */
  const askAi = useCallback((text: string, send = false, skill?: string) => {
    reqSeq.current += 1;
    setAiRequest({ id: reqSeq.current, text, send, ...(skill ? { skill } : {}) });
  }, []);

  /** 弹窗画布：位置改了（投放规则 rules.placement 写好之后）——就地重画外壳，不进撤销栈、不重开 */
  const setPosition = useCallback((position: number) => {
    positionRef.current = position;
    hostRef.current?.setPosition(position);
    const s = sessionRef.current;
    if (s) editorHtml.current = encodeOnsiteDraft({ source: s.handle.getHtml(), envelope: envNow(s.handle), backdrop: backdropRef.current });
  }, [envNow]);

  /** 弹窗画布：换底图（客户站的截图；null 去掉）——进草稿、随下一次自动保存存下，不进编辑器的撤销栈 */
  const setBackdrop = useCallback(
    (image: string | null) => {
      const s = sessionRef.current;
      if (!onsite || !s) return;
      backdropRef.current = { image };
      const value = encodeOnsiteDraft({ source: s.handle.getHtml(), envelope: envNow(s.handle), backdrop: backdropRef.current });
      editorHtml.current = value;
      draft.setValue(value);
    },
    [onsite, draft],
  );

  const tick = useSyncExternalStore(session?.tick.subscribe ?? emptyStore.subscribe, session?.tick.get ?? emptyStore.get);

  return useMemo(
    () => ({
      id,
      record,
      setRecord,
      loadError,
      draft,
      session,
      handle: session?.handle ?? null,
      tick,
      rejection,
      setContainer,
      canEdit,
      readOnly,
      aiRunning,
      locked,
      viewer,
      beforeSend,
      setAiRunning,
      sendFailed,
      panelDetached,
      onEdited,
      reload,
      check,
      refreshCheck,
      missingComponents,
      provideLibrary,
      aiRequest,
      askAi,
      applySource,
      previewing,
      setPreviewing,
      setPreviewGuard,
      revertApplied,
      variant,
      switching,
      switchFailed,
      retrySwitch,
      endPreview,
      loadedTestId,
      sharedRejected,
      setLockedBlocks,
      onsite,
      onsiteView,
      setOnsiteView,
      onsiteCheck,
      setBlankClick,
      setBackdrop,
      setPosition,
      setPlacementNotice,
    }),
    [onsite, onsiteView, onsiteCheck, setBlankClick, setBackdrop, setPosition, setPlacementNotice, id, record, loadError, draft, session, tick, rejection, canEdit, readOnly, aiRunning, locked, viewer, beforeSend, setAiRunning, sendFailed, panelDetached, onEdited, reload, check, refreshCheck, missingComponents, provideLibrary, aiRequest, askAi, applySource, previewing, setPreviewing, setPreviewGuard, revertApplied, variant, switching, switchFailed, retrySwitch, endPreview, loadedTestId, sharedRejected, setLockedBlocks],
  );
}

export type LpEditor = ReturnType<typeof useLpEditor>;
