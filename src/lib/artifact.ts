import { t } from "./i18n";
/** 从 Agent 回复里识别出的可渲染产物 */
export type DetectedArtifact = { title: string; content: string };

/**
 * 门槛：必须是一份完整文档（含 doctype / html / body 之一）才算 artifact。
 *
 * 没有这道门槛，Agent 讲解时贴的 HTML 片段会被误判成可渲染产物。门槛偏严是
 * 有意的——漏判的代价是用户看到一个普通代码块，误判的代价是消息流里冒出一堆
 * 打不开的假卡片。
 */
const LOOKS_LIKE_DOCUMENT = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

/** 只认显式标了 html 的围栏；语言标记缺失或写成别的，一律不识别 */
const HTML_FENCE = /```html\r?\n([\s\S]*?)```/gi;

export function detectArtifact(markdown: string): DetectedArtifact | null {
  HTML_FENCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HTML_FENCE.exec(markdown))) {
    const content = m[1].trim();
    if (!LOOKS_LIKE_DOCUMENT.test(content)) continue;
    const title = content.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
    return { title: title || t("未命名页面"), content };
  }
  return null;
}

/**
 * 注入运行策略：允许内联脚本，禁止一切外部加载与外发连接。
 *
 * 配合 iframe 元素上的 `sandbox="allow-scripts"`（**不给 allow-same-origin**，两者并存
 * 时 iframe 内脚本可以移除自身的 sandbox 属性，隔离就形同虚设）。
 *
 * 注入到最前面有两个原因：一是它之前的脚本不受约束，二是多条 CSP 取交集——
 * artifact 自带一条更宽松的策略也绕不过去，合并结果只会更严。
 */
const POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; img-src data:; font-src data:;";

/**
 * 文档以 doctype 开头时，策略放在 doctype 紧后面（进 <head>、仍在一切内容之前），不把 doctype 挤到后面变成 quirks 模式。
 * 不按调用方放宽 img-src：srcdoc 帧还继承主应用 index.html 的 img-src（'self' data: blob:），这里放宽也挡不住外链图片；
 * 要显示外链图片的（表单编辑器的预览）先换成 data: 地址再交进来。
 */
export function withCsp(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? `${doctype[0]}\n${meta}${html.slice(doctype[0].length)}` : `${meta}\n${html}`;
}
