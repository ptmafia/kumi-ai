/**
 * 弹窗画布（mode: "onsite"，计划 2026-11-22-ptengine-native Task 27）的纯函数：插入面板的弹窗组件集、检查项的说法、按钮动作。
 * 与 shared/onsite/creative.ts 同一套组件集（服务端按它拒收），这里只是编辑器这一侧的入口。tests/onsite-creative.test.ts 核对。
 */
import type { InsertKind } from "@ptengine/lp-editor";
import { t } from "@/lib/i18n";
import { CLOSE_HREF, couponFragment } from "../../../../shared/onsite/creative.ts";

/** 插入项：kind = 编辑器的最小元素；fragment = 片段（优惠码、Kumi 表单）；needsSrc = 先选图 */
export type OnsiteInsertItem = { key: string; label: string; hint: string } & ({ kind: InsertKind; needsSrc?: boolean } | { fragment: () => string });

/** 弹窗组件集：标题、正文、按钮、图片、优惠码、Kumi 表单、容器（关闭按钮一直在，不插） */
export function onsiteInsertItems(): OnsiteInsertItem[] {
  return [
    { key: "h2", label: t("标题"), hint: t("一句话说清好处"), kind: "text-h2" },
    { key: "h3", label: t("小标题"), hint: t("补充一句"), kind: "text-h3" },
    { key: "p", label: t("正文"), hint: t("说清楚为什么现在值得看"), kind: "text-p" },
    { key: "button", label: t("按钮"), hint: t("链接、关闭、跳到页面某块或打开表单页"), kind: "button" },
    { key: "image", label: t("图片"), hint: t("从图片库选或上传"), kind: "image", needsSrc: true },
    { key: "coupon", label: t("优惠码"), hint: t("访客点一下就能选中整串，方便复制"), fragment: () => couponFragment(t("优惠码"), "WELCOME10") },
    {
      key: "form",
      label: t("Kumi 表单"),
      hint: t("线索直接进 Kumi 表单的回复"),
      fragment: () => `<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-component-settings='{"form":""}'></div>`,
    },
    { key: "container", label: t("容器"), hint: t("把几个元素排成一组"), kind: "container" },
  ];
}

/** 按钮动作（检视面板顶上的小卡）：打开链接 / 关闭弹窗 / 跳到页面某块（#锚点）/ 打开表单页 */
export type ButtonAction = { kind: "link"; href: string } | { kind: "close" } | { kind: "anchor"; anchor: string } | { kind: "form"; href: string };

/** 按钮现在的动作（属性 → 动作）；formPrefix 是表单页地址的前缀（<公开地址>/f/） */
export function buttonActionOf(attrs: { href?: string | null; ptHref?: string | null }, formPrefix: string): ButtonAction {
  if (attrs.ptHref === CLOSE_HREF || attrs.href === CLOSE_HREF) return { kind: "close" };
  const href = attrs.href ?? "";
  if (href.startsWith("#") && href.length > 1) return { kind: "anchor", anchor: href.slice(1) };
  if (formPrefix && href.startsWith(formPrefix)) return { kind: "form", href };
  return { kind: "link", href };
}

/**
 * 按钮链接能写的地址：http(s)、#锚点、mailto:、tel:（去掉首尾空白；地址里夹的空白与控制字符照浏览器规则先去掉再看协议，
 * 所以「java\tscript:」这类变体也拦得住）。服务端保存同样拦可执行地址（server/landing-pages/ops.ts execUrlInTree）。
 */
export function isSafeHref(raw: string): boolean {
  // i18n-ignore：结构 · 地址里的空白与控制字符（与语言无关）
  const v = raw.trim().replace(/[\u0000-\u0020\u007f]+/g, "");
  // i18n-ignore：结构 · 允许的地址写法（与语言无关；没命中就不写进去）
  return /^(?:https?:\/\/|#[A-Za-z][\w-]*$|mailto:|tel:)/i.test(v);
}

/** 动作 → 要写的属性（null = 删掉这个属性） */
export function buttonAttrsFor(a: ButtonAction): { href: string | null; "data-pt-href": string | null; target: string | null } {
  if (a.kind === "close") return { href: null, "data-pt-href": CLOSE_HREF, target: null };
  if (a.kind === "anchor") return { href: `#${a.anchor}`, "data-pt-href": null, target: null };
  if (a.kind === "form") return { href: a.href, "data-pt-href": null, target: "_blank" };
  return { href: a.href || null, "data-pt-href": null, target: null };
}

/** 检查项的说法（规则 → 一句给人看的话；params 填进去） */
export function checkText(rule: string, params: Record<string, string | number> = {}): string {
  switch (rule) {
    case "ONSITE_CLOSE_MISSING":
      return t("没有关闭按钮：访客要能随时关掉弹窗");
    case "ONSITE_COMPONENT":
      return t("用了弹窗里不能放的东西（{what}）", { what: String(params.what ?? "") });
    case "ONSITE_SECTIONS":
      return t("弹窗里只能有一块内容");
    case "ONSITE_SCRIPT":
      return t("弹窗里有脚本：投放时不会运行，请去掉");
    case "ONSITE_IMAGE_NOT_PUBLIC":
      return t("有图片不在 Kumi 的公开地址上（访客会看不到），重新上传这张图");
    case "ONSITE_TOO_LARGE":
      return t("弹窗太大：{size}，上限 {max}", { size: kb(Number(params.bytes ?? 0)), max: kb(Number(params.max ?? 0)) });
    case "ONSITE_MOBILE_MASK":
      return t("手机上用了全屏遮罩：搜索引擎会给移动端的侵入式弹窗降权");
    case "ONSITE_CONTRAST":
      return t("「{text}」与背景对比度 {ratio}:1，建议 ≥ {min}:1", { text: String(params.text ?? ""), ratio: String(params.ratio ?? ""), min: String(params.min ?? "") });
    case "ONSITE_FORM_IFRAME":
      return t("弹窗里嵌表单还在和投放平台确认；确认前发布时会提醒，也可以改成「按钮 → 打开表单页」");
    case "FORM_NOT_PUBLISHED":
      return t("弹窗里的 Kumi 表单还没发布");
    case "COMPILE_FAILED":
      return t("弹窗没能生成成品，请检查里面的元素");
    default:
      return t("没通过检查（{rule}）", { rule });
  }
}

export const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))}KB`;
