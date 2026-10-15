// 安全的 XML → JSON（外部信号的 RSS / Atom、集成动作声明 responseFormat: "xml" 时的响应）：
// - 不支持 DTD：出现 <!DOCTYPE / <!ENTITY 一律拒绝（防 XXE、实体膨胀）；只认 5 个预定义实体与数字字符引用；
// - 上限：输入字节、嵌套深度、元素个数，超出就拒绝（不截断成半个结构）；
// - 形状（与常见 xml2json 一致）：只有文字、没有属性的元素 → 字符串；有属性 → 对象（属性键 "@名字"，文字 "#text"）；
//   同名子元素出现多次 → 数组；命名空间前缀原样保留在键里（"media:content"）；注释、处理指令丢掉，CDATA 当文字。
// 纯函数，不访问网络、不读文件。

export class XmlError extends Error {}

export type XmlLimits = { maxBytes?: number; maxDepth?: number; maxNodes?: number };
const DEFAULTS = { maxBytes: 4 * 1024 * 1024, maxDepth: 64, maxNodes: 50_000 };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** 文字里的实体：只认预定义实体与数字字符引用，别的原样留着（不展开、不报错） */
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,6});/g, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
      return String.fromCodePoint(code);
    }
    return ENTITIES[e] ?? m;
  });
}

type Node = { name: string; attrs: Record<string, string>; children: Node[]; text: string[] };

const NAME = /^[A-Za-z_][\w.:-]*/;

/** 解析 XML 文本；格式不对、含 DTD、超出上限时抛 XmlError */
export function parseXml(input: string, limits: XmlLimits = {}): Record<string, unknown> {
  const lim = { ...DEFAULTS, ...limits };
  if (Buffer.byteLength(input, "utf8") > lim.maxBytes) throw new XmlError("XML 太大");
  const s = input.replace(/^﻿/, "");
  if (/<!DOCTYPE|<!ENTITY/i.test(s)) throw new XmlError("不支持带 DTD 的 XML");
  const root: Node = { name: "#root", attrs: {}, children: [], text: [] };
  const stack: Node[] = [root];
  let nodes = 0;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    const top = stack[stack.length - 1];
    if (lt < 0) {
      top.text.push(decodeEntities(s.slice(i)));
      break;
    }
    if (lt > i) top.text.push(decodeEntities(s.slice(i, lt)));
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt + 4);
      if (end < 0) throw new XmlError("注释没有结束");
      i = end + 3;
    } else if (s.startsWith("<![CDATA[", lt)) {
      const end = s.indexOf("]]>", lt + 9);
      if (end < 0) throw new XmlError("CDATA 没有结束");
      top.text.push(s.slice(lt + 9, end));
      i = end + 3;
    } else if (s.startsWith("<?", lt)) {
      const end = s.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("处理指令没有结束");
      i = end + 2;
    } else if (s.startsWith("<!", lt)) {
      throw new XmlError("不支持的 XML 声明");
    } else if (s[lt + 1] === "/") {
      const end = s.indexOf(">", lt);
      if (end < 0) throw new XmlError("结束标签不完整");
      const name = s.slice(lt + 2, end).trim();
      if (stack.length < 2 || top.name !== name) throw new XmlError(`结束标签 </${name}> 对不上`);
      stack.pop();
      i = end + 1;
    } else {
      const m = NAME.exec(s.slice(lt + 1, lt + 201));
      if (!m) throw new XmlError("标签名不合法");
      const node: Node = { name: m[0], attrs: {}, children: [], text: [] };
      let j = lt + 1 + m[0].length;
      // 属性
      for (;;) {
        while (j < s.length && /\s/.test(s[j])) j++;
        if (j >= s.length) throw new XmlError("标签没有结束");
        if (s[j] === ">" || (s[j] === "/" && s[j + 1] === ">")) break;
        const am = NAME.exec(s.slice(j, j + 200));
        if (!am) throw new XmlError("属性名不合法");
        j += am[0].length;
        while (/\s/.test(s[j] ?? "")) j++;
        if (s[j] !== "=") throw new XmlError("属性缺少取值");
        j++;
        while (/\s/.test(s[j] ?? "")) j++;
        const q = s[j];
        if (q !== '"' && q !== "'") throw new XmlError("属性值要加引号");
        const close = s.indexOf(q, j + 1);
        if (close < 0) throw new XmlError("属性值没有结束");
        node.attrs[am[0]] = decodeEntities(s.slice(j + 1, close));
        j = close + 1;
      }
      if (++nodes > lim.maxNodes) throw new XmlError("XML 元素太多");
      top.children.push(node);
      if (s[j] === "/") i = j + 2;
      else {
        if (stack.length > lim.maxDepth) throw new XmlError("XML 嵌套太深");
        stack.push(node);
        i = j + 1;
      }
    }
  }
  if (stack.length !== 1) throw new XmlError(`标签 <${stack[stack.length - 1].name}> 没有结束`);
  const elems = root.children;
  if (elems.length !== 1) throw new XmlError("XML 要有且只有一个根元素");
  return { [elems[0].name]: toJson(elems[0]) };
}

function toJson(n: Node): unknown {
  const text = n.text.join("").trim();
  const attrs = Object.entries(n.attrs);
  if (!n.children.length && !attrs.length) return text;
  const out: Record<string, unknown> = {};
  for (const [k, v] of attrs) out[`@${k}`] = v;
  const multi = new Set<string>();
  for (const c of n.children) {
    const v = toJson(c);
    if (!Object.hasOwn(out, c.name)) out[c.name] = v;
    else if (multi.has(c.name)) (out[c.name] as unknown[]).push(v);
    else {
      out[c.name] = [out[c.name], v];
      multi.add(c.name);
    }
  }
  if (text) out["#text"] = text;
  return out;
}

/** 元素的文字：字符串原样；带属性的取 #text */
export function xmlText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && typeof (v as Record<string, unknown>)["#text"] === "string") return (v as Record<string, string>)["#text"];
  return "";
}

export type FeedItem = { title: string; link: string; published: string | null; summary: string; source: string; sourceUrl: string; guid: string };

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]);
const stripHtml = (s: string) => decodeEntities(s.replace(/<\/?[A-Za-z][^>]*>/g, " ").replace(/&nbsp;/g, " ")).replace(/\s+/g, " ").trim();

/** RSS 2.0（channel.item）与 Atom（feed.entry）的条目；不认识的形状返回空数组 */
export function feedItems(json: Record<string, unknown>): FeedItem[] {
  const rss = json.rss as Record<string, unknown> | undefined;
  if (rss && typeof rss === "object") {
    const channel = rss.channel as Record<string, unknown> | undefined;
    return asList(channel?.item).map((raw) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      const src = it.source;
      return {
        title: stripHtml(xmlText(it.title)),
        link: xmlText(it.link).trim(),
        published: xmlText(it.pubDate).trim() || null,
        summary: stripHtml(xmlText(it.description)),
        source: stripHtml(xmlText(src)),
        sourceUrl: src && typeof src === "object" ? String((src as Record<string, unknown>)["@url"] ?? "") : "",
        guid: xmlText(it.guid).trim(),
      };
    });
  }
  const feed = json.feed as Record<string, unknown> | undefined;
  if (feed && typeof feed === "object")
    return asList(feed.entry).map((raw) => {
      const it = (raw ?? {}) as Record<string, unknown>;
      const links = asList(it.link);
      const alt = links.find((l) => l && typeof l === "object" && ((l as Record<string, unknown>)["@rel"] ?? "alternate") === "alternate") ?? links[0];
      const href = alt && typeof alt === "object" ? String((alt as Record<string, unknown>)["@href"] ?? "") : xmlText(alt);
      return {
        title: stripHtml(xmlText(it.title)),
        link: href.trim(),
        published: (xmlText(it.published) || xmlText(it.updated)).trim() || null,
        summary: stripHtml(xmlText(it.summary) || xmlText(it.content)),
        // 作者是个人名字：不取
        source: "",
        sourceUrl: "",
        guid: xmlText(it.id).trim(),
      };
    });
  return [];
}
