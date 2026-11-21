/**
 * 代码继承（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「代码继承」、§10-4；照 Ptengine frontend-base views/landing-pages/folder-scripts/*）：
 * 文件夹上、页面上都是同一种「代码标签」列表；服务端与编辑器共用这里的模型、校验与渲染。
 *
 * - 一条标签 = { id, name, enabled, type, position?, code?, containerId?, managed? }：
 *   gtm 只填容器 ID（GTM_CONTAINER_ID_RE），代码由系统展开成官方片段（head）+ noscript（body 开头），不吃 position；
 *   custom 原样注入到 position（head / body 开头 / body 结尾），head 位置的代码不能把 head 提前闭合（headProbeHtml + 各端解析器判）。
 * - 顺序有语义：同一位置里按数组顺序展开，靠前的先执行（GTM 容器要排在依赖它的埋点之前）。
 * - 生效：沿目录从根到叶累加，再接页面自己的；页面可以按 id「本页停用」继承来的某条（mergeCode）。
 * - managed：由系统管理的标签（以后「用 Ptengine 分析这个页面」自动加的追踪代码），用户保存时原样保留、不能改删，界面只读。
 *   type 可扩展：新的系统类型在 SNIPPET_TYPES 与 renderSnippet 各加一处。
 * - 不完整的条目（GTM 没填对、自定义没写代码、head 代码不合法）渲染时跳过，一个字都不注入（与上游 renderScriptEntry 同口径）。
 */

export type CodePosition = "head" | "bodyStart" | "bodyEnd";
export const CODE_POSITIONS: readonly CodePosition[] = ["head", "bodyStart", "bodyEnd"];
export type CodeSnippetType = "gtm" | "custom";
export const SNIPPET_TYPES: readonly CodeSnippetType[] = ["gtm", "custom"];

export interface CodeSnippet {
  id: string;
  name: string;
  /** 缺省视为启用 */
  enabled: boolean;
  type: CodeSnippetType;
  /** custom 的注入位置（缺省 head）；gtm 不用 */
  position?: CodePosition;
  /** custom 的代码（原样注入） */
  code?: string;
  /** gtm 的容器 ID */
  containerId?: string;
  /** 由系统管理（例如以后的 Ptengine 追踪代码）：用户保存时原样保留，界面只读 */
  managed?: string;
}

/** 页面 settings 里的代码：自己的标签 + 停用的继承项（只记 id） */
export interface PageCode {
  snippets: CodeSnippet[];
  disabledInherited: string[];
}

/** 一个文件夹 / 一个页面最多几条、合计多大（超过 64KB 的内容按规则要进对象存储，代码标签不该到这个量级） */
export const CODE_LIMITS = { snippets: 30, totalBytes: 64 * 1024, name: 80, disabled: 200 } as const;

/**
 * GTM 容器 ID：这个值会被拼进 <script> 里的 JS 字符串字面量，必须严格白名单（与上游 GTM_CONTAINER_ID_RE 逐字一致）。
 * i18n-ignore：结构——容器 ID 的格式（与语言无关）；没命中就是 ID 不合法、不注入
 */
export const GTM_CONTAINER_ID_RE = /^GTM-[A-Z0-9]+$/;
export const isValidGtmId = (id: unknown): boolean => typeof id === "string" && GTM_CONTAINER_ID_RE.test(id.trim());

// i18n-ignore：结构——标签 id 的格式（前端生成的 uuid 或服务端补的）；没命中就是坏数据、丢弃
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const utf8Bytes = (s: string): number => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c <= 0xdbff ? (i++, 4) : 3;
  }
  return n;
};
export const codeBytes = (snippets: CodeSnippet[]): number => utf8Bytes(JSON.stringify(snippets));

/** 读：宽松地把存下的值还原成标签列表（坏条目丢弃，不完整的保留——界面上标「待补全」，渲染时跳过） */
export function readSnippets(raw: unknown): CodeSnippet[] {
  if (!Array.isArray(raw)) return [];
  const out: CodeSnippet[] = [];
  const seen = new Set<string>();
  for (const x of raw.slice(0, CODE_LIMITS.snippets * 2)) {
    const s = snippetOf(x);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    out.push(s);
  }
  return out;
}

function snippetOf(x: unknown): CodeSnippet | null {
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== "string" || !ID_RE.test(o.id)) return null;
  if (o.type !== "gtm" && o.type !== "custom") return null;
  const s: CodeSnippet = { id: o.id, name: typeof o.name === "string" ? o.name.slice(0, CODE_LIMITS.name) : "", enabled: o.enabled !== false, type: o.type };
  if (o.type === "gtm") s.containerId = typeof o.containerId === "string" ? o.containerId.trim().slice(0, 40) : "";
  else {
    s.position = o.position === "bodyStart" || o.position === "bodyEnd" ? o.position : "head";
    s.code = typeof o.code === "string" ? o.code : "";
  }
  if (typeof o.managed === "string" && o.managed) s.managed = o.managed.slice(0, 40);
  return s;
}

export function readPageCode(raw: unknown): PageCode {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const disabled = Array.isArray(o.disabledInherited) ? [...new Set(o.disabledInherited.filter((x): x is string => typeof x === "string" && ID_RE.test(x)))].slice(0, CODE_LIMITS.disabled) : [];
  return { snippets: readSnippets(o.snippets), disabledInherited: disabled };
}

/** 一条填全了没有：GTM 要有合法容器 ID，自定义要有非空代码（只做界面提示与渲染跳过） */
export const isCompleteSnippet = (s: CodeSnippet): boolean => (s.type === "gtm" ? isValidGtmId(s.containerId) : (s.code ?? "").trim().length > 0);

/** 两条内容是否相同（判断「这条这次改过没有」：只校验改过的，没动过的老条目原样放行，不让一条坏的老数据卡住整份保存） */
export const sameSnippet = (a: CodeSnippet, b: CodeSnippet): boolean =>
  a.id === b.id && a.name === b.name && a.enabled === b.enabled && a.type === b.type && (a.position ?? "") === (b.position ?? "") && (a.code ?? "") === (b.code ?? "") && (a.containerId ?? "") === (b.containerId ?? "") && (a.managed ?? "") === (b.managed ?? "");

export type SnippetProblem = { id: string; name: string; rule: "too_many" | "too_large" | "gtm_invalid" | "code_required" | "head_unsafe" | "managed" | "duplicate_id" | "bad_entry" };

/**
 * 写：用户整份交来的标签（整份覆盖，顺序即语义）。和 stored 比：
 *   - 由系统管理的条目一律按 stored 原样放回原位（交来的同 id 条目被忽略；交来的新 managed 条目拒收）；
 *   - 新的 / 改过的条目严格校验（GTM 容器 ID、自定义代码非空、head 代码不能闭合 head），没改过的老条目原样放行；
 *   - 条数与合计大小有上限。
 * headCloses：各端的解析器判定（服务端 jsdom、浏览器 DOMParser，都基于 headProbeHtml）。
 */
export function checkSnippets(input: unknown, stored: CodeSnippet[], headCloses: (code: string) => boolean): { ok: true; snippets: CodeSnippet[] } | { ok: false; problem: SnippetProblem } {
  if (!Array.isArray(input)) return { ok: false, problem: { id: "", name: "", rule: "bad_entry" } };
  const before = new Map(stored.map((s) => [s.id, s]));
  const out: CodeSnippet[] = [];
  const seen = new Set<string>();
  for (const x of input) {
    const s = snippetOf(x);
    if (!s) return { ok: false, problem: { id: "", name: "", rule: "bad_entry" } };
    if (seen.has(s.id)) return { ok: false, problem: { id: s.id, name: s.name, rule: "duplicate_id" } };
    seen.add(s.id);
    const old = before.get(s.id);
    if (old?.managed) {
      out.push(old);
      continue;
    }
    if (s.managed) return { ok: false, problem: { id: s.id, name: s.name, rule: "managed" } };
    if (s.type === "gtm") s.containerId = (s.containerId ?? "").trim();
    if (!old || !sameSnippet(old, s)) {
      if (s.type === "gtm" && !isValidGtmId(s.containerId)) return { ok: false, problem: { id: s.id, name: s.name, rule: "gtm_invalid" } };
      if (s.type === "custom" && !(s.code ?? "").trim()) return { ok: false, problem: { id: s.id, name: s.name, rule: "code_required" } };
      if (s.type === "custom" && s.position === "head" && headCloses(s.code ?? "")) return { ok: false, problem: { id: s.id, name: s.name, rule: "head_unsafe" } };
    }
    out.push(s);
  }
  // 交来的里面漏掉的系统条目：放回（排在最前，保持它们原来的相对顺序）
  const missing = stored.filter((s) => s.managed && !seen.has(s.id));
  const snippets = [...missing, ...out];
  if (snippets.length > CODE_LIMITS.snippets) return { ok: false, problem: { id: "", name: "", rule: "too_many" } };
  if (codeBytes(snippets) > CODE_LIMITS.totalBytes) return { ok: false, problem: { id: "", name: "", rule: "too_large" } };
  return { ok: true, snippets };
}

// ── head 合法性 ────────────────────────────────────────────────────────

/** 哨兵：判据是「哨兵注释还在不在 head 里」（不是「body 有没有内容」：`</head>`、`<body>` 本身就把 head 关掉了，body 仍可能是空的） */
export const HEAD_PROBE_TOKEN = "kumi-head-close-probe";
// i18n-ignore：结构——找下一个 <script / <style / <noscript 开标签或注释开头（与语言无关）；没命中就是后面没有这些块
const BLOCK_OPEN_RE = /<!--|<(script|style|noscript)\b[^>]*>/gi;

/**
 * 整块剥掉 <noscript>（各端解析器对它的处理天生不同：服务端发布管线按 scripting 开着、内容是原样文本；浏览器 DOMParser 按关着解析，
 * 以发布管线为准）。<script> / <style> 的内容与注释原样跳过——里面出现的「<noscript>」只是文字，不能当成块去剥（否则会把后面真正顶开 head 的内容一起剥掉、误判为合法）。
 */
export function stripNoscript(code: string): string {
  let out = "";
  let i = 0;
  BLOCK_OPEN_RE.lastIndex = 0;
  for (let m = BLOCK_OPEN_RE.exec(code); m; m = BLOCK_OPEN_RE.exec(code)) {
    const start = m.index;
    const afterOpen = start + m[0].length;
    if (m[0] === "<!--") {
      const end = code.indexOf("-->", afterOpen);
      const stop = end < 0 ? code.length : end + 3;
      out += code.slice(i, stop);
      i = stop;
    } else {
      const tag = m[1]!.toLowerCase();
      const close = code.toLowerCase().indexOf(`</${tag}`, afterOpen);
      const closeEnd = close < 0 ? code.length : (code.indexOf(">", close) < 0 ? code.length : code.indexOf(">", close) + 1);
      out += tag === "noscript" ? code.slice(i, start) : code.slice(i, closeEnd);
      i = closeEnd;
    }
    BLOCK_OPEN_RE.lastIndex = i;
  }
  return out + code.slice(i);
}

/** 拿去给解析器判定的整份文档：用户代码在 head 里、后面跟哨兵注释（用户代码里恰好有同一串时先剥掉，免得判定反转） */
export function headProbeHtml(code: string): string {
  const probed = stripNoscript(code).split(HEAD_PROBE_TOKEN).join("");
  return `<!DOCTYPE html><html><head>${probed}<!--${HEAD_PROBE_TOKEN}--></head><body></body></html>`;
}

// ── 继承合并 ───────────────────────────────────────────────────────────

/** 继承来的一条：来自哪个文件夹（名字看不到时 null）、本页停用了没有；hidden：来自你看不到的上级文件夹，名字与代码不给（只有类型、位置、启用） */
export type InheritedSnippet = CodeSnippet & { folderId: string; folderName: string | null; disabledOnPage: boolean; hidden?: boolean };

/**
 * 合并：chain 是从根到叶的各级文件夹（只放有标签的），own 是页面自己的。
 * effective = 继承的（文件夹里启用、本页没停用）+ 自己的（启用），按这个顺序注入。
 */
export function mergeCode(chain: { folderId: string; folderName: string | null; snippets: (CodeSnippet & { hidden?: boolean })[] }[], own: PageCode): { inherited: InheritedSnippet[]; effective: CodeSnippet[] } {
  const off = new Set(own.disabledInherited);
  const inherited: InheritedSnippet[] = [];
  for (const f of chain) for (const s of f.snippets) inherited.push({ ...s, folderId: f.folderId, folderName: f.folderName, disabledOnPage: off.has(s.id) });
  const effective: CodeSnippet[] = [...inherited.filter((s) => s.enabled && !s.disabledOnPage && !s.hidden).map(({ folderId: _f, folderName: _n, disabledOnPage: _d, ...s }) => s), ...own.snippets.filter((s) => s.enabled)];
  return { inherited, effective };
}

// ── 渲染与注入 ─────────────────────────────────────────────────────────

export type CodeParts = Record<CodePosition, string>;
export const emptyParts = (): CodeParts => ({ head: "", bodyStart: "", bodyEnd: "" });

/** GTM 官方片段（head）与 noscript（body 开头）；id 已过白名单 */
export function gtmHead(id: string): string {
  return (
    "<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});" +
    "var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;" +
    `j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${id}');</script>`
  );
}
export function gtmNoscript(id: string): string {
  return `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${id}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>`;
}

/** 一条标签展开成各位置的代码；不完整 / 不合法的返回 null（一个字都不注入） */
export function renderSnippet(s: CodeSnippet, headCloses: (code: string) => boolean): Partial<CodeParts> | null {
  if (!s.enabled || !isCompleteSnippet(s)) return null;
  if (s.type === "gtm") {
    const id = s.containerId!.trim();
    return { head: gtmHead(id), bodyStart: gtmNoscript(id) };
  }
  const pos = s.position ?? "head";
  const code = s.code ?? "";
  if (pos === "head" && headCloses(code)) return null;
  return { [pos]: code };
}

/** 生效的标签按位置拼好（同一位置按顺序）；any = 有没有真正注入任何东西（托管页据此放开 CSP） */
export function renderCode(effective: CodeSnippet[], headCloses: (code: string) => boolean): { parts: CodeParts; any: boolean } {
  const parts = emptyParts();
  let any = false;
  for (const s of effective) {
    const r = renderSnippet(s, headCloses);
    if (!r) continue;
    for (const p of CODE_POSITIONS) {
      if (!r[p]) continue;
      parts[p] += (parts[p] ? "\n" : "") + r[p];
      any = true;
    }
  }
  return { parts, any };
}

/**
 * 注入到成品里：head 代码在 </head> 前，body 开头在 <body…> 后，body 结尾在最后一个 </body> 前（找不到锚点时依次退到文档首尾）。
 * 三个锚点都在原始成品上先找好，再从后往前插（插进去的代码里即使写着「<body」「</head>」也不会把后面的锚点带偏）。
 */
export function injectCode(html: string, parts: CodeParts): string {
  const headAt = html.search(/<\/head\s*>/i);
  const bodyOpen = /<body\b[^>]*>/i.exec(html);
  const bodyStartAt = bodyOpen ? bodyOpen.index + bodyOpen[0].length : -1;
  const bodyEndAt = html.toLowerCase().lastIndexOf("</body");
  const inserts: { at: number; text: string }[] = [];
  const prepend: string[] = [];
  const append: string[] = [];
  if (parts.head) headAt >= 0 ? inserts.push({ at: headAt, text: parts.head + "\n" }) : prepend.push(parts.head + "\n");
  if (parts.bodyStart) bodyStartAt >= 0 ? inserts.push({ at: bodyStartAt, text: "\n" + parts.bodyStart }) : prepend.push(parts.bodyStart + "\n");
  if (parts.bodyEnd) bodyEndAt >= 0 ? inserts.push({ at: bodyEndAt, text: parts.bodyEnd + "\n" }) : append.push("\n" + parts.bodyEnd);
  let out = html;
  // 从后往前插：前面的位置不受影响；同一位置按 head → body 开头 → body 结尾的先后
  for (const x of inserts.map((x, k) => ({ ...x, k })).sort((a, b) => b.at - a.at || b.k - a.k)) out = out.slice(0, x.at) + x.text + out.slice(x.at);
  return prepend.join("") + out + append.join("");
}

// ── 线上更新的结果（边缘站点重新部署；文件夹按后台任务，页面同步）─────────

/**
 * 一次「让改动对线上生效」的结果。total = 要更新的线上页面（文件夹子树里发布在边缘的），processed = 已处理（成功 + 失败），
 * hosted = Kumi 托管、出页时注入、当场就是新代码的页面数。
 * status：none 子树里没有需要重新部署的页面 / queued 排队 / running 进行中 / done 全部成功 / partial 部分失败 / truncated 每次最多 200 页、还有没处理的（给「继续」）/ failed 全部失败或没法部署。
 */
export type RedeployStatus = "none" | "queued" | "running" | "done" | "partial" | "truncated" | "failed";
export interface RedeployState {
  status: RedeployStatus;
  total: number;
  processed: number;
  ok: number;
  failed: { id: string; name: string }[];
  /** 失败的原因（没法部署时，例如工作空间关了应用发布；给人看的一句） */
  error?: string;
  hosted: number;
  startedAt: number;
  finishedAt: number | null;
  /** 第几次请求（同一文件夹再改一次就 +1：前端据此认出「这是不是我这次的结果」） */
  seq: number;
}
/** 边缘站点重新部署：每次最多处理多少页（超出按截断报告、给「继续」） */
export const REDEPLOY_BATCH = 200;
