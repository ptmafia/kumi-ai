/**
 * 站内触达的创意（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27；设计 2026-11-22-ptengine-native-design.md §9.6）：前后端共用的纯函数。
 *
 * 创意 = 落地页编辑器（@ptengine/lp-editor）的「弹窗画布」文档：一份 v4 片段型源（core.wrap 过的三层树，根 div 认领成 body）+ 信封（弹窗设置）。
 * 写法照 Ptengine 5.0 弹窗编辑器（experience 仓库 src/popup-editor/popup/{popupSettings,popupHost,popupExport,popupDoc}.ts，2026-11-19 origin/develop）：
 * - 信封字段与取值、收口规则（resolvePopupSettings）、位置编号（九宫格 0–8 + 吸顶 9 + 吸底 10）、遮罩填充、盒子样式与它逐字一致——
 *   画布外壳、成品外壳、AI 补丁都从同一份值读；Kumi 只多两项手机端的取值（mobilePosition / mobileMask），Ptengine 的收口会忽略它们。
 * - 存法同 popupDoc：`{ kind: "popup-editor", v: 1, source, envelope }`。PTENGINE_ONSITE_V5 打开时这串原样写进 PopupLayout.widgetLayout，
 *   Ptengine 5.0 的弹窗编辑器能直接打开 Kumi 做的创意；Kumi 另存依据（basis，AI 生成时的「为什么这样投」与引用的本体对象）与画布底图（backdrop），不进信封。
 *
 * Kumi v1 的形式（设计 §9.3）：弹窗 = 居中（4）/ 右下角（8）；悬浮条 = 顶部（9）/ 底部（10），悬浮在页面上、不推开页面内容。
 * 手机端：弹窗默认底部小弹窗（7）、不带遮罩——全屏遮罩在手机上被发布前检查拦下（搜索引擎对移动端侵入式插页降权）。
 */
import type { OnsiteForm } from "./schema.ts";

export const ONSITE_DOC_KIND = "popup-editor";
const ONSITE_DOC_VERSION = 1;

/** 信封（CP-21：发布到 Ptengine 的 PopupLayout 只取 html / css / commonStyle + widgetSettings；5.0 时附 widgetLayout） */
export type OnsiteFrame = {
  /** 九宫格 0–8（行优先）+ 吸顶 9 + 吸底 10；Kumi 只用 4 / 8 / 9 / 10 */
  position: number;
  maskVisible: boolean;
  maskCloseOnClick: boolean;
  /** 遮罩不透明度百分比 0–100 */
  maskOpacity: number;
  maskColor: string;
  shadow: boolean;
  pcWidth: number;
  /** 手机端宽度；null = min(PC 宽, 视口宽 − 2 × 边距) */
  mobileWidth: number | null;
  /** 盒子背景：整条 CSS background 值 */
  bg: string;
  radius: number;
  padding: number;
  /** Kumi：手机端弹窗的位置（4 居中 / 7 底部）；悬浮条两端同一位置 */
  mobilePosition: number;
  /** Kumi：手机端弹窗要不要遮罩（默认不要；要了发布前检查拦下） */
  mobileMask: boolean;
};

export const POSITION_CENTER = 4;
export const POSITION_BOTTOM_CENTER = 7;
export const POSITION_BOTTOM_RIGHT = 8;
export const POSITION_STICKY_TOP = 9;
export const POSITION_STICKY_BOTTOM = 10;
/** 弹窗能用的位置（PC）、手机端弹窗能用的位置、悬浮条能用的位置 */
export const POPUP_POSITIONS = [POSITION_CENTER, POSITION_BOTTOM_RIGHT] as const;
export const MOBILE_POPUP_POSITIONS = [POSITION_CENTER, POSITION_BOTTOM_CENTER] as const;
export const STICKY_POSITIONS = [POSITION_STICKY_TOP, POSITION_STICKY_BOTTOM] as const;
/** 非居中位置离视口边的距离，也是手机端默认宽度的安全边距（同 Ptengine POPUP_GUTTER） */
export const POPUP_GUTTER = 16;

/** 信封大小上限（CP-21 / PQ-25：Ptengine 没给答复前的常量；整份 PopupLayout 的 JSON 字节数） */
export const ONSITE_ENVELOPE_MAX_BYTES = 128 * 1024;

export const DEFAULT_FRAME: OnsiteFrame = {
  position: POSITION_CENTER,
  maskVisible: true,
  maskCloseOnClick: true,
  maskOpacity: 50,
  maskColor: "#0f172a",
  shadow: true,
  pcWidth: 440,
  mobileWidth: null,
  bg: "#ffffff",
  radius: 16,
  padding: 24,
  mobilePosition: POSITION_BOTTOM_CENTER,
  mobileMask: false,
};

/** 悬浮条的默认：顶部、无遮罩、贴边无圆角，内边距窄一些 */
export const DEFAULT_STICKY_FRAME: OnsiteFrame = { ...DEFAULT_FRAME, position: POSITION_STICKY_TOP, maskVisible: false, shadow: false, padding: 12, radius: 0, mobilePosition: POSITION_STICKY_TOP };

/*
 * 颜色 / 背景的格式校验与 Ptengine popupSettings.ts（mastra lpx-popup.ts 同一份）逐字一致：两边规则一分叉，AI 补丁就会一侧收下、另一侧静默丢掉。
 * 挡的是打穿 style="…"（值原样内联）与外部代码。
 */
// i18n-ignore：结构 · CSS 颜色写法（与语言无关）；没命中回落默认值
const CSS_COLOR = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?)\([\d.,%/\s]+\)|[a-z]{3,20})$/i;
// i18n-ignore：结构 · CSS background 允许的字符（与语言无关）
const CSS_BACKGROUND_ALLOWED = /^[a-z0-9#%.,:/()\-_+*\s]+$/i;
// i18n-ignore：结构 · CSS background 里不许的写法（与语言无关）
const CSS_BACKGROUND_FORBIDDEN = /javascript:|expression\s*\(|\/\*|url\s*\((?!https?:\/\/)/i;
export const isCssColor = (value: string) => CSS_COLOR.test(value.trim());
export function isCssBackground(value: string): boolean {
  const v = value.trim();
  if (!v || v.length > 500) return false;
  return CSS_BACKGROUND_ALLOWED.test(v) && !CSS_BACKGROUND_FORBIDDEN.test(v);
}

const finite = (v: unknown, fallback: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export const isStickyPosition = (position: number) => position === POSITION_STICKY_TOP || position === POSITION_STICKY_BOTTOM;
/** 位置决定形式：悬浮条两档，其余是弹窗 */
export const formOfFrame = (f: Pick<OnsiteFrame, "position">): OnsiteForm => (isStickyPosition(f.position) ? "sticky_bar" : "popup");

/**
 * 入参 > 默认（按形式），没有第三份来源——撤销一定回滚得回来。信封来自编辑器、AI 补丁或库里，未经校验就合进设置；
 * 每个字段按类型 / 范围收口，不合法的回落默认值（这些值会原样拼进成品 HTML 的 style 属性）。
 * 位置收口到 Kumi v1 的四档：给了 form 时位置必须是这种形式的（不是就用这种形式的默认位置）。
 */
export function resolveFrame(envelope: unknown, form?: OnsiteForm): OnsiteFrame {
  const from = envelope && typeof envelope === "object" ? (envelope as Record<string, unknown>) : {};
  const raw = Math.round(Number(from.position));
  const sticky = form ? form === "sticky_bar" : Number.isFinite(raw) && isStickyPosition(raw);
  const d = sticky ? DEFAULT_STICKY_FRAME : DEFAULT_FRAME;
  const allowed: readonly number[] = sticky ? STICKY_POSITIONS : POPUP_POSITIONS;
  const position = allowed.includes(raw) ? raw : d.position;
  const mobileRaw = Math.round(Number(from.mobilePosition));
  return {
    position,
    maskVisible: sticky ? false : bool(from.maskVisible, d.maskVisible),
    maskCloseOnClick: bool(from.maskCloseOnClick, d.maskCloseOnClick),
    maskOpacity: finite(from.maskOpacity, d.maskOpacity, 0, 100),
    maskColor: typeof from.maskColor === "string" && isCssColor(from.maskColor) ? from.maskColor : d.maskColor,
    shadow: bool(from.shadow, d.shadow),
    pcWidth: finite(from.pcWidth, d.pcWidth, 1, 10000),
    mobileWidth: from.mobileWidth === null || from.mobileWidth === undefined ? null : finite(from.mobileWidth, 0, 1, 10000) || null,
    bg: typeof from.bg === "string" && isCssBackground(from.bg) ? from.bg : d.bg,
    radius: finite(from.radius, d.radius, 0, 1000),
    padding: finite(from.padding, d.padding, 0, 1000),
    mobilePosition: sticky ? position : (MOBILE_POPUP_POSITIONS as readonly number[]).includes(mobileRaw) ? mobileRaw : d.mobilePosition,
    mobileMask: sticky ? false : bool(from.mobileMask, d.mobileMask),
  };
}

/**
 * 位置不在信封里存：它是投放规则的一项（shared/onsite/rules.ts rules.placement，Task 28 的冲突检查按它判同一位置两条悬浮条）。
 * 读创意、编译信封时按规则把位置填进信封（withPlacement），写创意时信封里的位置不算数。
 */
export const POSITION_OF_PLACEMENT: Record<string, number> = { center: POSITION_CENTER, bottom_right: POSITION_BOTTOM_RIGHT, top: POSITION_STICKY_TOP, bottom: POSITION_STICKY_BOTTOM };
export const PLACEMENT_OF_POSITION: Record<number, "center" | "bottom_right" | "top" | "bottom"> = { [POSITION_CENTER]: "center", [POSITION_BOTTOM_RIGHT]: "bottom_right", [POSITION_STICKY_TOP]: "top", [POSITION_STICKY_BOTTOM]: "bottom" };
/** 信封按这一条的形式与规则里的位置收口（规则读不出来时用这种形式的默认位置） */
export function withPlacement(envelope: unknown, form: OnsiteForm, placement: string | null | undefined): OnsiteFrame {
  const pos = placement ? POSITION_OF_PLACEMENT[placement] : undefined;
  const base = envelope && typeof envelope === "object" ? (envelope as Record<string, unknown>) : {};
  return resolveFrame({ ...base, position: pos ?? (form === "sticky_bar" ? POSITION_STICKY_TOP : POSITION_CENTER) }, form);
}

/** 某一端实际用的设置：手机端换成手机的位置与遮罩（悬浮条两端一样） */
export function frameFor(f: OnsiteFrame, device: "pc" | "mobile"): OnsiteFrame {
  if (device === "pc" || isStickyPosition(f.position)) return f;
  return { ...f, position: f.mobilePosition, maskVisible: f.mobileMask };
}

/** 遮罩实际是否显示：悬浮条强制关闭遮罩 */
export const maskShown = (s: Pick<OnsiteFrame, "maskVisible" | "position">) => s.maskVisible && !isStickyPosition(s.position);
/** 盒子实际圆角：悬浮条贴满视口边，圆角归 0 */
export const boxRadius = (s: Pick<OnsiteFrame, "radius" | "position">) => (isStickyPosition(s.position) ? 0 : s.radius);
export const boxShadow = (s: Pick<OnsiteFrame, "shadow">) => (s.shadow ? "0 24px 60px rgba(15, 23, 42, 0.32)" : "none");
/** 遮罩填充 = 颜色 × 不透明度（十六进制折成 rgba，其余交给 color-mix） */
export function maskFill(s: Pick<OnsiteFrame, "maskColor" | "maskOpacity">): string {
  const alpha = s.maskOpacity / 100;
  const c = s.maskColor.trim();
  const hex = c.slice(1);
  if (c.startsWith("#") && (hex.length === 3 || hex.length === 6)) {
    const full = hex.length === 3 ? hex.replace(/./g, (x) => x + x) : hex;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return `color-mix(in srgb, ${s.maskColor} ${s.maskOpacity}%, transparent)`;
}

/** 位置 → Ptengine widgetSettings.position（SDK 只用于互斥锁 / 进场动画 / 吸顶注入；同 Ptengine ENGAGE_POSITIONS） */
export const ENGAGE_POSITIONS = [
  "pos-left-top",
  "pos-center-top",
  "pos-right-top",
  "pos-left-center",
  "pos-center",
  "pos-right-center",
  "pos-left-bottom",
  "pos-center-bottom",
  "pos-right-bottom",
  "pos-sticky-top",
  "pos-sticky-bottom",
] as const;

/** 画布帧：PC 1440 / 手机 375（真实常见视口），帧高给遮罩一个「整屏」可铺 */
export const ONSITE_FRAME_SPECS = [
  { device: "pc" as const, width: 1440 },
  { device: "mobile" as const, width: 375 },
];
export const ONSITE_FRAME_HEIGHT = { pc: 860, mobile: 740 } as const;

/** 画布里弹窗盒子的宽度（同 Ptengine popupWidthOf） */
export function popupWidthOf(s: OnsiteFrame, device: "pc" | "mobile", frameWidth: number): number {
  if (device === "pc") return s.pcWidth;
  return s.mobileWidth ?? Math.min(s.pcWidth, frameWidth - 2 * POPUP_GUTTER);
}

// ── 文档 ─────────────────────────────────────────────────────────────

/** AI 生成草稿时的依据：一句话 + 引用的真实对象（本体对象 id / 企划画像）+ 投放规则建议（Task 28 / 30 采用进 rules） */
export type OnsiteEvidence = { kind: "object"; id: string; label: string } | { kind: "persona"; planId: string; name: string; label: string };
export type OnsiteBasis = { line: string; evidence: OnsiteEvidence[]; rules: OnsiteRuleSuggestion | null; at: number };
/**
 * 投放规则建议：与 Task 28 的规则写法（shared/onsite/rules.ts OnsiteRules 的 start / frequency / device）同形的子集，
 * 投放页签「采用建议」时原样合进规则（Task 30）；这里只是建议，不影响投放。
 */
export type OnsiteRuleSuggestion = {
  start: { kind: "delay"; seconds: number } | { kind: "scroll"; percent: number } | { kind: "exit_intent"; mobileSeconds: number } | { kind: "idle"; seconds: number };
  frequency: "per_visit" | "per_visitor" | "every_view";
  device: "all" | "pc" | "mobile";
};
/** 画布底图（只在编辑器里用）：客户站上传的一张截图（图片资产地址） */
export type OnsiteBackdrop = { image: string | null };

export type OnsiteCreativeDoc = { source: string; envelope: OnsiteFrame; basis: OnsiteBasis | null; backdrop: OnsiteBackdrop | null };

/**
 * 创意接口（server/onsite/creative-api.ts）：读 = 对这条 view；写 = 编辑者以上 + 对这条 edit。
 *   GET  /api/onsite-messages/:id/creative            → OnsiteCreativeView（还没写过 rev 0，给按形式与设计规范生成的空白创意）
 *   PUT  /api/onsite-messages/:id/creative  { baseRev, source, envelope, backdrop? } → { rev, source? }（外链图片被存进来时带回改写后的源；
 *        409 stale_rev；400 onsite_close_required / onsite_component_not_allowed / onsite_invalid_creative）
 *   GET  /api/onsite-messages/:id/creative/check      → OnsiteCheck（发布前检查）
 *   GET  /api/onsite-messages/:id/creative/envelope   → { engageType, popupType, layouts: { pc, mobile } | null, bytes, check }（两端 PopupLayout）
 *   GET  /api/onsite-messages/:id/backdrop            → 画布底图：{ kind: "page", pageId, name, html } | { kind: "site", url, image }
 *   POST /api/onsite-messages/:id/generate  { baseRev, brief? } → { rev, basis }（AI 生成草稿，一笔可撤回修订；502 onsite_ai_invalid / onsite_ai_failed，409 onsite_ai_no_model）
 *   GET  /o/:id/img/<sha>.<ext>                        访客读弹窗里的图片（匿名）
 */
export type OnsiteCreativeView = {
  id: string;
  name: string;
  rev: number;
  form: OnsiteForm;
  status: string;
  permission: string;
  source: string;
  envelope: OnsiteFrame;
  basis: OnsiteBasis | null;
  backdrop: OnsiteBackdrop | null;
  target: { kind: "page"; pageId: string } | { kind: "url"; url: string };
};
export type OnsiteBackdropView = { kind: "page"; pageId: string; name: string | null; html: string | null } | { kind: "site"; url: string; image: string | null };

/** 存进对象存储的那一份（也是 module_revisions 的快照）：前两项与 Ptengine popupDoc 同形，后两项 Kumi 自己的 */
export function encodeCreative(doc: OnsiteCreativeDoc): string {
  return JSON.stringify({ kind: ONSITE_DOC_KIND, v: ONSITE_DOC_VERSION, source: doc.source, envelope: doc.envelope, basis: doc.basis, backdrop: doc.backdrop });
}

/** 解不出来（不是这一种、版本不认识、没有源）返回 null */
export function decodeCreative(raw: unknown, form?: OnsiteForm): OnsiteCreativeDoc | null {
  if (typeof raw !== "string" || !raw.startsWith("{")) return null;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p?.kind !== ONSITE_DOC_KIND || p.v !== ONSITE_DOC_VERSION || typeof p.source !== "string" || !p.source) return null;
    return { source: p.source, envelope: resolveFrame(p.envelope, form), basis: basisOf(p.basis), backdrop: backdropOf(p.backdrop) };
  } catch {
    return null;
  }
}

/** Ptengine 5.0 的 widgetLayout（只含源文档与信封，Ptengine 弹窗编辑器 decodePopupDoc 认这一份） */
export const widgetLayoutOf = (doc: Pick<OnsiteCreativeDoc, "source" | "envelope">) => JSON.stringify({ kind: ONSITE_DOC_KIND, v: ONSITE_DOC_VERSION, source: doc.source, envelope: doc.envelope });

function basisOf(v: unknown): OnsiteBasis | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  if (typeof b.line !== "string") return null;
  const evidence = Array.isArray(b.evidence)
    ? b.evidence.flatMap((e): OnsiteEvidence[] => {
        const x = e as Record<string, unknown>;
        if (x?.kind === "object" && typeof x.id === "string" && typeof x.label === "string") return [{ kind: "object", id: x.id, label: x.label }];
        if (x?.kind === "persona" && typeof x.planId === "string" && typeof x.name === "string" && typeof x.label === "string") return [{ kind: "persona", planId: x.planId, name: x.name, label: x.label }];
        return [];
      })
    : [];
  return { line: b.line.slice(0, 400), evidence: evidence.slice(0, 8), rules: ruleSuggestionOf(b.rules), at: Number(b.at) || 0 };
}

export function ruleSuggestionOf(v: unknown): OnsiteRuleSuggestion | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const s = (r.start ?? {}) as Record<string, unknown>;
  const int = (x: unknown, min: number, max: number) => (typeof x === "number" && Number.isInteger(x) && x >= min && x <= max ? x : null);
  const start: OnsiteRuleSuggestion["start"] | null =
    s.kind === "delay" && int(s.seconds, 0, 3600) !== null
      ? { kind: "delay", seconds: s.seconds as number }
      : s.kind === "scroll" && int(s.percent, 10, 100) !== null && (s.percent as number) % 10 === 0
        ? { kind: "scroll", percent: s.percent as number }
        : s.kind === "idle" && int(s.seconds, 1, 3600) !== null
          ? { kind: "idle", seconds: s.seconds as number }
          : s.kind === "exit_intent" && int(s.mobileSeconds, 1, 3600) !== null
            ? { kind: "exit_intent", mobileSeconds: s.mobileSeconds as number }
            : null;
  const frequency = r.frequency === "per_visit" || r.frequency === "per_visitor" || r.frequency === "every_view" ? r.frequency : null;
  const device = r.device === "pc" || r.device === "mobile" ? r.device : "all";
  return start && frequency ? { start, frequency, device } : null;
}

function backdropOf(v: unknown): OnsiteBackdrop | null {
  if (!v || typeof v !== "object") return null;
  const img = (v as { image?: unknown }).image;
  // 只收图片资产地址（/api/files/<资产>/<sha>.<ext>，可带主机前缀）
  // i18n-ignore：结构 · 图片资产地址（与语言无关）；没命中就不要底图
  return { image: typeof img === "string" && /^(?:https?:\/\/[^\s"'<>]*)?\/api\/files\/[A-Za-z0-9_-]{1,80}\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/.test(img) ? img : null };
}

// ── 关闭按钮与组件集 ─────────────────────────────────────────────────

/** 「关闭弹窗」动作（同 Ptengine popup:close）：按钮 / 链接的 data-pt-href 写它 */
export const CLOSE_HREF = "popup:close";
export const CLOSE_SELECTOR = `[data-pt-href="${CLOSE_HREF}"], [href="${CLOSE_HREF}"]`;
/** 画布里的「关闭按钮」（右上角 ×）的 data-pt-id：它必须在、动作必须是关闭（可改样式与位置，不能删、不能改成别的动作） */
export const CLOSE_BUTTON_ID = "pt-close";

export const hasCloseAction = (root: ParentNode) => !!root.querySelector(CLOSE_SELECTOR);
/** 关闭按钮还在：右上角那一个（data-pt-id pt-close）而且动作还是关闭。「先不用」这类次按钮也是关闭动作，但不能代替它 */
export function hasCloseButton(root: ParentNode): boolean {
  const el = root.querySelector(`[data-pt-id="${CLOSE_BUTTON_ID}"]`);
  return !!el && el.matches(CLOSE_SELECTOR);
}

/** Kumi 表单（内置库组件 kumi-form，与落地页同一个） */
export const ONSITE_FORM_COMPONENT = "kumi-form";

/**
 * 弹窗组件集（设计 §9.6）：标题、正文、图片、按钮（链接 / 关闭 / 跳到页面某块 / 打开表单页）、优惠码、Kumi 表单、关闭按钮，以及排版用的容器。
 * 不收：视频 / 动图以外的媒体、图形、内置组件（选项卡、轮播、常见问题、页内表单、倒计时）、Kumi 表单以外的库组件（组件库里的组件能带脚本）、iframe、多个区块。
 * 返回第一处不合规的地方（没有返回 null）。在 jsdom（服务端）与浏览器（编辑器）里都能跑。
 */
export function onsiteStructureProblem(doc: Document): { rule: "ONSITE_COMPONENT" | "ONSITE_SECTIONS"; ptId: string | null; what: string } | null {
  const body = doc.body;
  if (!body) return null;
  if (body.querySelectorAll(":scope > section").length > 1) return { rule: "ONSITE_SECTIONS", ptId: null, what: "section" };
  for (const el of Array.from(body.querySelectorAll("[data-pt-component]"))) {
    const kind = el.getAttribute("data-pt-component");
    const id = el.getAttribute("data-pt-component-id");
    if (kind !== "lib" || id !== ONSITE_FORM_COMPONENT) return { rule: "ONSITE_COMPONENT", ptId: el.getAttribute("data-pt-id"), what: kind === "lib" ? `lib:${id ?? ""}` : (kind ?? "") };
  }
  for (const el of Array.from(body.querySelectorAll("video, iframe, object, embed, svg, audio, canvas, form, input, textarea, select"))) {
    // 库组件壳里面的东西归组件自己（画布里是包建的子帧），不算
    if (el.closest('[data-pt-component="lib"]')) continue;
    return { rule: "ONSITE_COMPONENT", ptId: el.closest("[data-pt-id]")?.getAttribute("data-pt-id") ?? null, what: el.tagName.toLowerCase() };
  }
  for (const el of Array.from(body.querySelectorAll('[data-pt-type="shape"]'))) return { rule: "ONSITE_COMPONENT", ptId: el.getAttribute("data-pt-id"), what: "shape" };
  return null;
}

/** 优惠码块的标记（容器上）：码本身是一段可整体选中的文字（点一下全选，访客自己复制；不放脚本） */
export const COUPON_ATTR = "data-onsite-coupon";

/** 表单在弹窗里的地址（发布成 iframe；CP-22）：带 channel=popup 与这条站内触达的 id（填写页把 onsite 记进答卷的来源信息） */
export function onsiteFormSrc(base: string, code: string, onsiteId: string): string {
  return `${base.replace(/\/+$/, "")}/f/${encodeURIComponent(code)}?channel=popup&onsite=${encodeURIComponent(onsiteId)}`;
}
/** 表单页（「按钮 → 打开表单页」的退路，CP-22 未验证前一起提供）：与 iframe 同一个地址，只是不内嵌 */
export const onsiteFormPageHref = (base: string, code: string, onsiteId: string) => onsiteFormSrc(base, code, onsiteId).replace("channel=popup", "channel=link");

// ── 空白创意 ─────────────────────────────────────────────────────────

/** 空白创意的文案（源文案，调用方按界面语言翻译后传进来） */
export type BlankCopy = { headline: string; body: string; cta: string; dismiss: string; close: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 主题：深色字、强调色按钮；有设计规范时规范的颜色合进来（primary / accent / brand-N） */
export const BLANK_THEME = "@theme { --color-ink: #111827; --color-muted: #4b5563; --color-surface: #ffffff; --color-primary: #111827; --color-accent: #2563eb; }";

/** 关闭按钮（右上角 ×，真实元素，动作是 popup:close；删不掉——编辑器当场撤回、服务端拒收） */
const closeButton = (label: string, sticky: boolean) =>
  `<a data-pt-type="button" data-pt-id="${CLOSE_BUTTON_ID}" data-pt-name="${esc(label)}" data-pt-href="${CLOSE_HREF}" aria-label="${esc(label)}" class="absolute ${sticky ? "top-1/2 right-3 -translate-y-1/2" : "top-0 right-0"} flex h-8 w-8 items-center justify-center rounded-full text-xl leading-none text-muted">×</a>`;

/** 弹窗：标题 + 正文 + 主按钮 + 「先不用」 */
export function blankPopupFragment(c: BlankCopy): string {
  return (
    `<style type="text/tailwindcss" data-pt-id="theme">${BLANK_THEME}</style>` +
    `<div data-pt-id="root" class="relative text-ink">` +
    closeButton(c.close, false) +
    `<div data-pt-type="container" data-pt-id="pt-content" class="flex flex-col gap-3 pt-2 text-center">` +
    `<h2 data-pt-type="text" data-pt-id="pt-headline" class="text-2xl font-bold leading-snug">${esc(c.headline)}</h2>` +
    `<p data-pt-type="text" data-pt-id="pt-body" class="text-base leading-relaxed text-muted">${esc(c.body)}</p>` +
    `<a data-pt-type="button" data-pt-id="pt-cta" href="#" class="mt-2 flex items-center justify-center rounded-lg bg-accent px-5 py-3 text-base font-semibold text-surface">${esc(c.cta)}</a>` +
    `<a data-pt-type="button" data-pt-id="pt-dismiss" data-pt-href="${CLOSE_HREF}" class="flex items-center justify-center py-1 text-sm text-muted">${esc(c.dismiss)}</a>` +
    `</div></div>`
  );
}

/** 悬浮条：一句话 + 按钮 + 右侧 × */
export function blankStickyFragment(c: BlankCopy): string {
  return (
    `<style type="text/tailwindcss" data-pt-id="theme">${BLANK_THEME}</style>` +
    `<div data-pt-id="root" class="relative text-ink">` +
    closeButton(c.close, true) +
    `<div data-pt-type="container" data-pt-id="pt-content" class="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 px-10">` +
    `<p data-pt-type="text" data-pt-id="pt-headline" class="text-base font-semibold">${esc(c.headline)}</p>` +
    `<a data-pt-type="button" data-pt-id="pt-cta" href="#" class="flex items-center justify-center rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-surface">${esc(c.cta)}</a>` +
    `</div></div>`
  );
}

/** 优惠码块（插入用的片段；码可整体选中） */
export function couponFragment(label: string, code: string): string {
  return (
    `<div data-pt-type="container" ${COUPON_ATTR}="" class="flex flex-col items-center gap-1 rounded-lg border-2 border-dashed border-accent px-4 py-3">` +
    `<p data-pt-type="text" class="text-sm text-muted">${esc(label)}</p>` +
    `<p data-pt-type="text" class="select-all font-mono text-xl font-bold tracking-widest text-ink">${esc(code)}</p>` +
    `</div>`
  );
}

// ── 发布前检查（结果的形状；服务端 server/onsite/envelope.ts 算） ─────────────────

/**
 * 一条检查：block 阻止发布 / warn 提醒。规则：
 *   ONSITE_CLOSE_MISSING 没有关闭动作；ONSITE_COMPONENT 用了弹窗组件集以外的东西；ONSITE_SECTIONS 多个区块；ONSITE_SCRIPT 有脚本；
 *   ONSITE_IMAGE_NOT_PUBLIC 图片不在 Kumi 公开地址（外链、没存进来）；ONSITE_TOO_LARGE 信封超过上限（params bytes / max）；
 *   ONSITE_MOBILE_MASK 手机端用了全屏遮罩；ONSITE_CONTRAST 文字与背景对比度不够（params ratio / min / text，ptId）；
 *   ONSITE_FORM_IFRAME 弹窗里内嵌 Kumi 表单还在确认（CP-22，提醒，可改成按钮）；FORM_NOT_PUBLISHED / COMPILE_FAILED 同落地页。
 */
export type OnsiteCheckItem = { rule: string; severity: "block" | "warn"; ptId?: string; params?: Record<string, string | number> };
export type OnsiteCheck = { rev: number; items: OnsiteCheckItem[]; bytes: number; max: number };

// ── 文字对比度（WCAG 2.x）─────────────────────────────────────────────

/** #rgb / #rrggbb / #rrggbbaa → [r, g, b, a]（0–255, 0–1）；认不出 null */
export function parseHex(v: string): [number, number, number, number] | null {
  const s = v.trim().replace(/^#/, "");
  // i18n-ignore：结构 · 十六进制颜色（与语言无关）
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return null;
  const full = s.length <= 4 ? s.replace(/./g, (x) => x + x) : s;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), full.length === 8 ? n(6) / 255 : 1];
}
const channel = (c: number) => {
  const x = c / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
export const relativeLuminance = ([r, g, b]: readonly number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
export function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
/** 前景（带透明度）叠在背景上 */
export const blend = (fg: readonly number[], bg: readonly number[], alpha: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(fg[i]! * alpha + bg[i]! * (1 - alpha))) as [number, number, number];
const toHex = (c: readonly number[]) => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

/** 把文字色往深（或浅）调到对比度够为止（「一键加深」）：保持色相，混黑或混白，步进 5% */
export function fixedTextColor(fg: string, bg: string, min: number): string | null {
  const f = parseHex(fg);
  const b = parseHex(bg);
  if (!f || !b) return null;
  const towardBlack = relativeLuminance(b) > 0.4;
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const target = towardBlack ? [0, 0, 0] : [255, 255, 255];
    const c = blend(target, f, t);
    if (contrastRatio(c, b) >= min) return toHex(c);
  }
  return toHex(towardBlack ? [0, 0, 0] : [255, 255, 255]);
}

/** 主题块里的颜色 token（--color-x: #hex 或 var(--color-y)），解析出最终的 hex */
export function themeColors(theme: string): Map<string, string> {
  const raw = new Map<string, string>();
  // i18n-ignore：结构 · 主题块里的颜色 token 声明（与语言无关）
  for (const m of theme.matchAll(/--color-([a-z0-9-]+)\s*:\s*([^;]+);/gi)) raw.set(m[1]!.toLowerCase(), m[2]!.trim());
  const out = new Map<string, string>();
  const resolve = (name: string, depth = 0): string | null => {
    const v = raw.get(name);
    if (!v || depth > 6) return null;
    // i18n-ignore：结构 · var(--color-x) 引用（与语言无关）
    const ref = /^var\(\s*--color-([a-z0-9-]+)\s*\)$/i.exec(v);
    if (ref) return resolve(ref[1]!.toLowerCase(), depth + 1);
    return parseHex(v) ? v : null;
  };
  for (const k of raw.keys()) {
    const v = resolve(k);
    if (v) out.set(k, v);
  }
  return out;
}

/** 一个元素上某类颜色 class（text- / bg-）的取值：主题 token（可带 /透明度）或任意值 [#hex]；不是颜色（text-xl 这类）或认不出 null */
export function colorClassOf(el: Element, prefix: "text" | "bg", colors: Map<string, string>): { hex: string; alpha: number; cls: string } | null {
  const classes = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  // 后写的赢（同一端的基线 class；带 md: / max-md: 的分端值按 PC 读 md:，没有就基线）
  let hit: { hex: string; alpha: number; cls: string } | null = null;
  for (const cls of classes) {
    const bare = cls.replace(/^md:/, "");
    if (bare.startsWith("max-md:") || bare.includes(":")) continue;
    if (!bare.startsWith(`${prefix}-`)) continue;
    const body = bare.slice(prefix.length + 1);
    const [name, alphaRaw] = body.split("/");
    const alpha = alphaRaw ? Math.min(1, Math.max(0, Number(alphaRaw) / 100)) : 1;
    // i18n-ignore：结构 · 任意值颜色 [#hex]（与语言无关）
    const arb = /^\[(#[0-9a-f]{3,8})\]$/i.exec(name ?? "");
    const hex = arb ? arb[1]! : name === "white" ? "#ffffff" : name === "black" ? "#000000" : colors.get((name ?? "").toLowerCase()) ?? null;
    if (hex && parseHex(hex) && Number.isFinite(alpha)) hit = { hex, alpha, cls };
  }
  return hit;
}

/** 大字（WCAG：≥ 24px，或 ≥ 18.66px 且粗体）只要 3:1 */
// i18n-ignore：结构 · Tailwind 字号 / 字重 class（与语言无关；没命中就按正文 4.5:1 算）
const LARGE_TEXT = /^(?:md:)?text-(?:2xl|3xl|4xl|5xl|6xl|7xl|8xl|9xl)$/;
// i18n-ignore：结构 · 字重 class（没命中就按不是粗体算）
const BOLD = /^(?:md:)?font-(?:bold|extrabold|black|semibold)$/;
// i18n-ignore：结构 · 字号 class（没命中就按不是大字算）
const LARGE_BOLD = /^(?:md:)?text-xl$/;

export type ContrastProblem = { ptId: string; ratio: number; min: number; text: string; fg: string; bg: string; cls: string | null };

/**
 * 文字对比度（静态，按 class 与主题算，不渲染）：每个有字的叶子（文字 / 按钮），文字色 = 自己或最近祖先的 text- 颜色（没有用主题 ink，再没有黑），
 * 背景 = 自己或最近祖先的 bg- 颜色（半透明的叠在更外层上），到根还没有就用弹窗盒子的背景（信封 bg 是纯色时，否则白）。
 * 低于 4.5:1（大字 3:1）的报出来。认不出的颜色（渐变、图片背景）跳过，不报错也不误报。
 */
export function contrastProblems(doc: Document, boxBg: string): ContrastProblem[] {
  const theme = doc.querySelector('style[data-pt-id="theme"]')?.textContent ?? "";
  const colors = themeColors(theme);
  const fallbackBg = parseHex(boxBg) ? boxBg : "#ffffff";
  const out: ContrastProblem[] = [];
  const leaves = Array.from(doc.body.querySelectorAll('[data-pt-type="text"], [data-pt-type="button"]')).filter((el) => !el.closest('[data-pt-component="lib"]'));
  for (const el of leaves) {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || text === "×") continue;
    let fg: { hex: string; alpha: number; cls: string } | null = null;
    for (let n: Element | null = el; n && !fg; n = n.parentElement) fg = colorClassOf(n, "text", colors);
    const fgHex = fg?.hex ?? colors.get("ink") ?? "#000000";
    // 背景：由近到远收集半透明层，直到遇到不透明的
    const layers: { hex: string; alpha: number }[] = [];
    let opaque: string | null = null;
    for (let n: Element | null = el; n; n = n.parentElement) {
      const bg = colorClassOf(n, "bg", colors);
      if (!bg) continue;
      const a = (parseHex(bg.hex)?.[3] ?? 1) * bg.alpha;
      if (a >= 0.999) {
        opaque = bg.hex;
        break;
      }
      layers.push({ hex: bg.hex, alpha: a });
    }
    let base = parseHex(opaque ?? fallbackBg)!.slice(0, 3);
    for (const l of layers.reverse()) base = blend(parseHex(l.hex)!, base, l.alpha);
    const fgRgb = parseHex(fgHex)!;
    const shown = blend(fgRgb, base, (fg?.alpha ?? 1) * fgRgb[3]);
    const ratio = Math.round(contrastRatio(shown, base) * 10) / 10;
    const classes = (el.getAttribute("class") ?? "").split(/\s+/);
    const large = classes.some((c) => LARGE_TEXT.test(c)) || (classes.some((c) => LARGE_BOLD.test(c)) && classes.some((c) => BOLD.test(c)));
    const min = large ? 3 : 4.5;
    if (ratio < min) out.push({ ptId: el.getAttribute("data-pt-id") ?? "", ratio, min, text: text.slice(0, 40), fg: toHex(shown), bg: toHex(base), cls: el === null ? null : (colorClassOf(el, "text", colors)?.cls ?? null) });
  }
  return out;
}

// ── 编辑器里用的几段 HTML（放在 shared：是弹窗 / 底图的内容，不是 Kumi 界面）──────────

/** 「改成按钮」：Kumi 表单换成打开表单页的按钮（新窗口） */
export function formButtonFragment(ptId: string, href: string, label: string): string {
  return `<a data-pt-type="button" data-pt-id="${esc(ptId)}" href="${esc(href)}" target="_blank" class="flex items-center justify-center rounded-lg bg-accent px-5 py-3 text-base font-semibold text-surface">${esc(label)}</a>`;
}

/** 客户站没有截图时的底图骨架（只当示意：页头写网址，几块灰色内容） */
export function backdropSkeletonHtml(url: string, device: "pc" | "mobile"): string {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    /* 用原样 */
  }
  const w = device === "pc" ? "1100px" : "100%";
  const block = (h: number) => `<div style="height:${h}px;border-radius:12px;background:#eceff3;margin:0 0 20px"></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f7f8fa;font-family:system-ui,sans-serif"><header style="height:56px;display:flex;align-items:center;padding:0 24px;background:#fff;border-bottom:1px solid #e5e7eb;color:#6b7280;font-size:14px">${esc(host)}</header><main style="max-width:${w};margin:32px auto;padding:0 20px">${block(device === "pc" ? 360 : 220)}${block(120)}${block(120)}${block(200)}</main></body></html>`;
}

/** 预览：没有页面成品时的底（截图或空白） */
export const previewBaseHtml = (shot: string | null) => `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f7f8fa">${shot ? `<img src="${esc(shot)}" alt="" style="display:block;width:100%">` : ""}</body></html>`;
