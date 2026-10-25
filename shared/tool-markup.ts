// 模型把工具调用标记当文字写进了回答（3008 走查 2026-10-14：DeepSeek 类模型的正文里出现
// `parameter name="ontology" string="true">ontology_13317d…`）：从给人看的文字里去掉。
// 给人看的文字统一走 shared/human-text.ts（它在这里之上再去行内 Markdown 等）；这里是「去掉什么」的引擎。
//
// 认的形态（代码块、缩进代码块、行内代码里的不动）：
//   - 成对的块：<function_calls>…</function_calls>、<tool_call(s)>…、<invoke name=…>…</invoke>、<parameter name=…>…</parameter>；
//     标签可以带前缀（antml:、｜DSML｜ 这类）；没有收尾标签时去到文字末尾（后面多半还是调用的残片）；
//   - 丢了「<」的开头：`parameter name="x" …>`、`invoke name="x">`（同样去到对应的收尾标签或文字末尾）；
//   - 单独的收尾标签（</parameter>、</invoke>…）；
//   - 只剩尾巴的参数残片（3008 2026-10-14 21:02，Ontology Atlas 会话：`app" string="true">artifact_8c34…`，缺了「<parameter name=」）：
//     `名字" … string="true|false">` 在空白后；行首的 `名字">`、`name="名字">`（同样去到 </parameter> 或文字末尾）。
//   - 各家模型的原生调用记号（稳定性反馈 M1）：DeepSeek `<｜tool▁calls▁begin｜>…<｜tool▁calls▁end｜>`、
//     Kimi `<|tool_calls_section_begin|>…<|tool_calls_section_end|>`、Llama `<|python_tag|>…<|eom_id|>` 与 `<function=x>…</function>`、
//     Mistral `[TOOL_CALLS]…`（跟着的 JSON 去到配平为止）、GLM 没有开头的 `x\n<arg_key>…</arg_key><arg_value>…</arg_value></tool_call>`；
//     单独的特殊记号（`<｜end▁of▁sentence｜>`、`<|eot_id|>`）；
//   - JSON 伪调用：一整段（前后是空行）正好是一次调用 `{"name":"compute_metric","arguments":{…}}`，且工具名是认得的工具；
//     代码块里的不动（用户要的示例）；
//   - 思考过程（M3）：`<think>…</think>`（没收尾去到末尾；单独的 `</think>` 只去标签）；
//   - 步骤标记（I6）：`[step:<调用号>]`——给模型引用出处的约定，界面不显示。
//   - 下一步记号 `{{next:…}}`；单独占一行、不是已知指令的 `{{…}}`（模型造的，合并标签 `{{unsubscribe}}` 这类不算）。
// 流式（createToolMarkupStream）：可能是标记开头的尾巴先压着，等能判断了再放出去；放出去的始终是整段去掉标记后的前缀。

import { NEXT_TOKEN_SOURCE } from "./next-steps.ts";

/** 认得的工具名（JSON 伪调用、正文里露出的工具名；这次运行没装的也认） */
export const KNOWN_TOOLS: readonly string[] = [
  "compute_metric", "show_card", "ask_user", "get_ontology", "save_ontology", "describe_ontology", "query_objects", "resolve_entity",
  "update_build_progress", "start_build", "end_build", "load_skill", "read_skill_file", "create_scenario", "publish_ontology", "sample_source",
  "apply_platform_pack", "preview_metric", "run_ontology_checks", "save_benchmark_questions", "list_sources", "propose_type_from_data",
  "report_ontology_gap", "search_assets", "read_reference", "query_table", "start_review",
  "set_task_title", "call_agent", "remember", "forget_memory", "update_memory", "search_memory", "search_history", "web_search", "web_fetch",
  "read_help",
];

const PREFIX = String.raw`(?:[A-Za-z]+:|[｜|]\s*DSML\s*[｜|])?`;
const NAMES = String.raw`(?:function_calls|function_call|tool_calls|tool_call|invoke|parameter)`;
/** 开始 / 收尾标签，或丢了「<」的 invoke / parameter 开头 */
const ATTRS = String.raw`(?:\s+[\w-]+="[^"\n]*")*`;
/** 参数残片：名字后面紧跟引号（name=" 可有可无），再跟属性；空白后要带 string="true|false"（DeepSeek 类模型的写法），行首的什么属性都行 */
const FRAGMENT = String.raw`(?<=^|[\s>])(?:name=")?[A-Za-z_][\w.-]*"${ATTRS}\s+string="(?:true|false)"${ATTRS}\s*>|(?<=^|\n)(?:name=")?[A-Za-z_][\w.-]*"${ATTRS}\s*>`;
const MARKER = new RegExp(String.raw`<(\/?)${PREFIX}(${NAMES})\b[^<>\n]*>|(?<=^|[\s>])${PREFIX}(invoke|parameter)\s+name="[^"\n]*"[^<>\n]*>|(${FRAGMENT})`, "g");
/**
 * 特殊记号：<｜tool▁calls▁begin｜>、<|tool_call_begin|>、<|eot_id|>、<｜end▁of▁sentence｜>（中间没有空白）。
 * 前面多一个「<」的是记号嵌在别的标签里吐出来的残片（DeepSeek `<<｜place▁holder▁no▁571｜> calls>`）：连同记号后面那截「 calls>」一起去掉
 */
const SPECIAL = /(<)?<[｜|]([\w▁]{2,48})[｜|]>/g;
const MISTRAL = /\[TOOL_CALLS\]/g;
const LLAMA_FN = /<function=[\w.-]{1,80}>/g;
const GLM_ARG = /<arg_(?:key|value)>/g;
const THINK = /<(\/?)(think|thinking)>/g;
const STEP = /\[step:[^\]\s]{1,200}\]/g;
/** 下一步按钮的记号（shared/next-steps.ts）：界面收成按钮，给人看的文字里不留 */
const NEXT = new RegExp(NEXT_TOKEN_SOURCE, "gi");
/**
 * 单独占一行的 {{…}}（3008 2026-10-25：DeepSeek Flash 在回答末尾写了「{{on the Deleting conditionless code comments}}」）：
 * 不是已知指令（下一步记号）就不显示。只认整行：行内的、合并标签（{{unsubscribe}}、{{ customer.name }}）、代码里的不动
 */
// i18n-ignore：结构（记号语法）
const STRAY_BRACE = /(?<=^|\n)[ \t]*\{\{([^{}\n]{1,200})\}\}[ \t]*(?=\n|$)/g;
const MERGE_TAG = /^\s*[A-Za-z_][\w.]*\s*$/;
const JSON_PARA = /(?:^|\n[ \t]*\n)([ \t]*\{[\s\S]*?)(?=\n[ \t]*\n|$)/g;
const MAYBE = /function_call|tool_call|invoke|parameter|">|<[｜|]|\[TOOL_CALLS\]|<function=|<arg_|think|\[step:|"name"|\{\{/;

/** 代码块（``` / ~~~ 围起来的，没收尾的到末尾；空行后 4 个空格或制表符缩进的）与行内代码的范围 */
export function codeRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  let pos = 0;
  let fence: { start: number; mark: string } | null = null;
  let indent: { start: number; end: number } | null = null;
  let prevBlank = true;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    const blank = !line.trim();
    if (fence) {
      if (m && m[1][0] === fence.mark[0] && m[1].length >= fence.mark.length) {
        out.push([fence.start, end]);
        fence = null;
      }
    } else if (!blank && /^(?: {4}|\t)/.test(line) && (prevBlank || indent)) {
      // 缩进代码块（稳定性反馈 M2）：只认空行后开始的（列表里接着上一行的缩进不算开头）
      if (indent) indent.end = end;
      else indent = { start: pos, end };
    } else if (!blank) {
      if (indent) {
        out.push([indent.start, indent.end]);
        indent = null;
      }
      if (m) fence = { start: pos, mark: m[1] };
      else for (const c of line.matchAll(/(`+)[^`]+?\1/g)) out.push([pos + c.index!, pos + c.index! + c[0].length]);
    }
    prevBlank = blank;
    pos = end + 1;
  }
  if (indent) out.push([indent.start, indent.end]);
  if (fence) out.push([fence.start, text.length]);
  return out;
}

/** 从 i 起（跳过空白）一个配平的 JSON 值的结尾；没写完到文字末尾 */
function jsonEnd(text: string, i: number): number {
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== "{" && text[i] !== "[") return i;
  let depth = 0;
  let str = false;
  for (let k = i; k < text.length; k++) {
    const c = text[k];
    if (str) {
      if (c === "\\") k++;
      else if (c === '"') str = false;
    } else if (c === '"') str = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return k + 1;
  }
  return text.length;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CALL_KEYS = new Set(["name", "arguments", "parameters", "args", "input", "id", "type"]);
/** 一整段是不是一次工具调用（工具名认得、参数是对象、没有别的键） */
function isJsonCall(para: string, tools: ReadonlySet<string>): boolean {
  let v: unknown;
  try {
    v = JSON.parse(para.trim());
  } catch {
    return false;
  }
  if (!isObj(v)) return false;
  const call = isObj(v.function) && v.type === "function" && Object.keys(v).every((k) => k === "type" || k === "function" || k === "id") ? v.function : v;
  if (typeof call.name !== "string" || !tools.has(call.name)) return false;
  if (!Object.keys(call).every((k) => CALL_KEYS.has(k))) return false;
  return ["arguments", "parameters", "args", "input"].some((k) => isObj(call[k]) || (typeof call[k] === "string" && /^\s*\{/.test(call[k] as string)));
}

/** 去掉的东西是什么：call 是没真正调用的工具调用（运行保护请模型重发）；其余只是不显示 */
export type MarkupKind = "call" | "token" | "think" | "step" | "next";
type Hit = { start: number; end: number; kind: MarkupKind };

function hits(text: string, tools: ReadonlySet<string>): Hit[] {
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const out: Hit[] = [];
  const each = (re: RegExp, fn: (m: RegExpExecArray) => Hit | null) => {
    const g = new RegExp(re.source, re.flags);
    for (let m = g.exec(text); m; m = g.exec(text)) {
      if (m[0] === "") g.lastIndex++;
      const h = fn(m);
      if (h && !inCode(h.start)) out.push(h);
    }
  };
  const until = (re: RegExp, from: number) => {
    const g = new RegExp(re.source, "g");
    g.lastIndex = from;
    const c = g.exec(text);
    return c ? c.index + c[0].length : text.length;
  };
  each(MARKER, (m) => {
    let end = m.index + m[0].length;
    if (!m[1]) {
      // 开始标签 / 丢了「<」的开头：去到同名的收尾标签，没有就到末尾
      const name = (m[2] ?? m[3] ?? "parameter").replace(/s$/, "");
      end = until(new RegExp(String.raw`<\/${PREFIX}${name}s?\s*>`), end);
    }
    return { start: m.index, end, kind: "call" };
  });
  each(SPECIAL, (m) => {
    const name = m[2];
    const begin = /^(.*tool.*?)[▁_]begin$/i.exec(name);
    let end = m.index + m[0].length;
    if (m[1]) return { start: m.index, end: end + (/^[ \t]*[\w▁]{0,24}>/.exec(text.slice(end))?.[0].length ?? 0), kind: "token" };
    if (begin) end = until(new RegExp(String.raw`<[｜|]${begin[1].replace(/[▁_]/g, "[▁_]")}[▁_]end[｜|]>`), end);
    else if (/^python_tag$/i.test(name)) end = until(/<[｜|](?:eom_id|eot_id)[｜|]>/, end);
    else return { start: m.index, end, kind: "token" };
    return { start: m.index, end, kind: "call" };
  });
  each(LLAMA_FN, (m) => ({ start: m.index, end: until(/<\/function>/, m.index + m[0].length), kind: "call" }));
  each(MISTRAL, (m) => {
    const after = /^\s*(?:[A-Za-z_][\w.-]*\s*)?(?:\[CALL_ID\]\s*[\w-]+\s*)?(?:\[ARGS\]\s*)?/.exec(text.slice(m.index + m[0].length))!;
    return { start: m.index, end: jsonEnd(text, m.index + m[0].length + after[0].length), kind: "call" };
  });
  each(GLM_ARG, (m) => {
    // 前一行只有一个工具名（GLM 丢了 <tool_call> 开头）：从那一行开始去
    const head = text.slice(Math.max(0, m.index - 120), m.index);
    const before = /(?:^|\n)([A-Za-z_][\w.-]*[ \t]*\n?[ \t]*)$/.exec(head);
    const start = before ? m.index - before[1].length : m.index;
    return { start, end: until(/<\/tool_call>/, m.index), kind: "call" };
  });
  each(THINK, (m) => ({ start: m.index, end: m[1] ? m.index + m[0].length : until(new RegExp(String.raw`<\/${m[2]}>`), m.index + m[0].length), kind: "think" }));
  each(STEP, (m) => ({ start: m.index, end: m.index + m[0].length, kind: "step" }));
  each(NEXT, (m) => ({ start: m.index, end: m.index + m[0].length, kind: "next" }));
  each(STRAY_BRACE, (m) => (MERGE_TAG.test(m[1]) || /^\s*next\s*:/i.test(m[1]) ? null : { start: m.index, end: m.index + m[0].length, kind: "token" }));
  each(JSON_PARA, (m) => {
    const start = m.index + m[0].length - m[1].length;
    return isJsonCall(m[1], tools) ? { start, end: start + m[1].length, kind: "call" } : null;
  });
  return out.sort((a, b) => a.start - b.start || b.end - a.end);
}

const DEFAULT_TOOLS: ReadonlySet<string> = new Set(KNOWN_TOOLS);
const toolSet = (tools?: Iterable<string>): ReadonlySet<string> => (tools ? new Set([...KNOWN_TOOLS, ...tools]) : DEFAULT_TOOLS);

/**
 * 去掉标记；kinds 收到去掉了哪几类。tidy：步骤标记后面紧跟中文标点时，把标记前的空格一起去掉（「美元 [step:x]，」→「美元，」）——
 * 只给整段用；流式不整理（放出去的必须始终是前缀，前面的空格可能已经放出去了）
 */
function strip(text: string, tools: ReadonlySet<string>, kinds?: Set<MarkupKind>, tidy = false): string {
  if (!MAYBE.test(text)) return text;
  let out = "";
  let from = 0;
  for (const h of hits(text, tools)) {
    if (h.start < from) continue;
    out += text.slice(from, h.start);
    if (tidy && h.kind === "step" && /^[，。、；：！？）」』]/.test(text.slice(h.end))) out = out.replace(/[ \t]+$/, "");
    from = h.end;
    kinds?.add(h.kind);
  }
  return from === 0 && !out ? text : out + text.slice(from);
}

export type MarkupOptions = { tools?: Iterable<string> };

/** 去掉回答里的工具调用标记、思考过程、步骤标记（代码里的不动）；去掉了东西时顺带把多出来的空行收一收 */
export function stripToolMarkup(text: string, o: MarkupOptions = {}): string {
  const out = strip(text, toolSet(o.tools), undefined, true);
  return out === text ? text : out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 回答里去掉了哪几类（空集合 = 没有） */
export function markupKinds(text: string, o: MarkupOptions = {}): Set<MarkupKind> {
  const kinds = new Set<MarkupKind>();
  strip(text, toolSet(o.tools), kinds);
  return kinds;
}

/** 回答里有没有没真正调用的工具调用标记（运行保护据此请模型用真正的工具调用重发一次）；思考过程、步骤标记、单独的特殊记号不算 */
export const hasToolMarkup = (text: string, o: MarkupOptions = {}): boolean => markupKinds(text, o).has("call");

/** 尾巴可能是标记的开头（还没写完）：从哪里开始先压着 */
function holdFrom(raw: string): number {
  let cut = raw.length;
  const lt = raw.lastIndexOf("<");
  // 「<」后面紧跟字母、「/」或「｜」才可能是标签（「ROAS < 3」不是）
  if (lt >= 0 && raw.length - lt <= 200 && /^<\/?(?:[A-Za-z｜|][^<>\n]*)?$/.test(raw.slice(lt))) cut = lt > 0 && raw[lt - 1] === "<" ? lt - 1 : lt;
  // 占位记号残片写到一半：「<<｜place▁holder▁no▁571｜> cal」（后面那截「 calls>」还没到）
  const ph = /<<[｜|][\w▁]{2,48}[｜|]>[ \t]*[\w▁]{0,24}$/.exec(raw);
  if (ph) cut = Math.min(cut, ph.index);
  // 丢了「<」的开头写了一半：「parameter」「invoke name="on」……
  const frag = /(?:^|[\s>])((?:[｜|]\s*DSML\s*[｜|])?(?:invoke|parameter)(?:\s+[^\n>]*)?)$/.exec(raw);
  if (frag && frag[1].length <= 200) cut = Math.min(cut, raw.length - frag[1].length);
  const word = /(?:^|[\s>])([a-z]{1,8})$/.exec(raw);
  if (word && ["invoke", "parameter"].some((k) => k.startsWith(word[1]))) cut = Math.min(cut, raw.length - word[1].length);
  // 没有「<」的 DSML 前缀写了一半：「｜DSM」「｜DSML｜parame」
  const dsml = /(?:^|[\s>])([｜|](?:\s*D(?:S(?:M(?:L(?:\s*[｜|](?:[a-z]{1,9})?)?)?)?)?)?)$/.exec(raw);
  if (dsml) cut = Math.min(cut, raw.length - dsml[1].length);
  // 参数残片写了一半：「app」「app" str」「name="app" string="tr」……（名字后面还可能跟上引号与属性，先压着；跟了别的字就放出去）
  const tail = /(?:^|[\s>])((?:name=")?[A-Za-z_][\w.-]*(?:=(?:"[\w.-]*)?)?(?:"(?:\s+[\w-]+="[^"\n]*")*(?:\s+[\w-]*(?:=(?:"[^"\n]*)?)?)?\s*)?)$/.exec(raw);
  if (tail && tail[1].length <= 200) cut = Math.min(cut, raw.length - tail[1].length);
  // GLM 丢了开头：一行只有工具名、下一行可能是 <arg_key>（看到别的字就放出去）
  const glm = /(?:^|\n)([A-Za-z_][\w.-]*[ \t]*\n[ \t]*(?:<[^\n]*)?)$/.exec(raw);
  if (glm && glm[1].length <= 200) cut = Math.min(cut, raw.length - glm[1].length);
  // 「[TOOL_CALLS]」「[step:…]」写了一半
  const bracket = /(\[(?:T(?:O(?:O(?:L(?:_(?:C(?:A(?:L(?:L(?:S)?)?)?)?)?)?)?)?)?|s(?:t(?:e(?:p(?::[^\]\s]{0,200})?)?)?)?)?)$/.exec(raw);
  if (bracket) cut = Math.min(cut, raw.length - bracket[1].length);
  // 下一步按钮的记号写了一半：「{」「{{nex」「{{next:看每天」
  const brace = /(\{(?:\{(?:\s*n(?:e(?:x(?:t(?:\s*:[^{}\n]{0,200})?)?)?)?)?)?)$/i.exec(raw);
  if (brace) cut = Math.min(cut, raw.length - brace[1].length);
  // 以「{{」开头的一行还没写完：整行写完（换行）再判断是不是要去掉的 {{…}}
  const braceLine = /(?:^|\n)([ \t]*\{\{[^{}\n]{0,200}(?:\}\}?)?[ \t]*)$/.exec(raw);
  if (braceLine) cut = Math.min(cut, raw.length - braceLine[1].length);
  // 一段以「{」开头（可能是 JSON 伪调用）：整段写完（空行）再判断
  const para = /(?:^|\n[ \t]*\n)([ \t]*\{(?:(?!\n[ \t]*\n)[\s\S])*)$/.exec(raw);
  if (para && para[1].length <= 8000) cut = Math.min(cut, raw.length - para[1].length);
  return cut;
}

/** 流式去标记：push 进来的是原文的增量，out 收到的是去掉标记后的增量；flush 把压着的放出去（一段文字结束时调用） */
export function createToolMarkupStream(out: (delta: string) => void, o: MarkupOptions = {}) {
  const tools = toolSet(o.tools);
  let raw = "";
  let sent = "";
  const emit = (upto: number) => {
    const cur = strip(raw.slice(0, upto), tools);
    if (cur.length > sent.length && cur.startsWith(sent)) {
      out(cur.slice(sent.length));
      sent = cur;
    }
  };
  return {
    push(delta: string) {
      if (!delta) return;
      raw += delta;
      emit(holdFrom(raw));
    },
    flush() {
      emit(raw.length);
      raw = "";
      sent = "";
    },
  };
}
