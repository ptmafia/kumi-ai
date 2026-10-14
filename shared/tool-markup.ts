// 模型把工具调用标记当文字写进了回答（3008 走查 2026-10-14：DeepSeek 类模型的正文里出现
// `parameter name="ontology" string="true">ontology_13317d…`）：从给人看的文字里去掉。
//
// 认的标记（代码块、行内代码里的不动）：
//   - 成对的块：<function_calls>…</function_calls>、<tool_call(s)>…、<invoke name=…>…</invoke>、<parameter name=…>…</parameter>；
//     标签可以带前缀（antml:、｜DSML｜ 这类）；没有收尾标签时去到文字末尾（后面多半还是调用的残片）；
//   - 丢了「<」的开头：`parameter name="x" …>`、`invoke name="x">`（同样去到对应的收尾标签或文字末尾）；
//   - 单独的收尾标签（</parameter>、</invoke>…）；
//   - 只剩尾巴的参数残片（3008 2026-10-14 21:02，Ontology Atlas 会话：`app" string="true">artifact_8c34…`，缺了「<parameter name=」）：
//     `名字" … string="true|false">` 在空白后；行首的 `名字">`、`name="名字">`（同样去到 </parameter> 或文字末尾）。
// 流式（createToolMarkupStream）：可能是标记开头的尾巴先压着，等能判断了再放出去；放出去的始终是整段去掉标记后的前缀。

const PREFIX = String.raw`(?:[A-Za-z]+:|[｜|]\s*DSML\s*[｜|])?`;
const NAMES = String.raw`(?:function_calls|function_call|tool_calls|tool_call|invoke|parameter)`;
/** 开始 / 收尾标签，或丢了「<」的 invoke / parameter 开头 */
const ATTRS = String.raw`(?:\s+[\w-]+="[^"\n]*")*`;
/** 参数残片：名字后面紧跟引号（name=" 可有可无），再跟属性；空白后要带 string="true|false"（DeepSeek 类模型的写法），行首的什么属性都行 */
const FRAGMENT = String.raw`(?<=^|[\s>])(?:name=")?[A-Za-z_][\w.-]*"${ATTRS}\s+string="(?:true|false)"${ATTRS}\s*>|(?<=^|\n)(?:name=")?[A-Za-z_][\w.-]*"${ATTRS}\s*>`;
const MARKER = new RegExp(String.raw`<(\/?)${PREFIX}(${NAMES})\b[^<>\n]*>|(?<=^|[\s>])${PREFIX}(invoke|parameter)\s+name="[^"\n]*"[^<>\n]*>|(${FRAGMENT})`, "g");
const MAYBE = /function_call|tool_call|invoke|parameter|">/;

/** 代码块（``` / ~~~ 围起来的，没收尾的到末尾）与行内代码的范围 */
function codeRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  let pos = 0;
  let fence: { start: number; mark: string } | null = null;
  for (const line of text.split("\n")) {
    const end = pos + line.length;
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.mark[0] && m[1].length >= fence.mark.length) {
        out.push([fence.start, end]);
        fence = null;
      }
    } else if (m) fence = { start: pos, mark: m[1] };
    else
      for (const c of line.matchAll(/(`+)[^`]+?\1/g)) out.push([pos + c.index!, pos + c.index! + c[0].length]);
    pos = end + 1;
  }
  if (fence) out.push([fence.start, text.length]);
  return out;
}

/** 去掉标记，不整理空白（流式按前缀比较用） */
function strip(text: string): string {
  if (!MAYBE.test(text)) return text;
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([a, b]) => i >= a && i < b);
  const re = new RegExp(MARKER.source, "g");
  let out = "";
  let from = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index < from || inCode(m.index)) continue;
    out += text.slice(from, m.index);
    let end = m.index + m[0].length;
    if (!m[1]) {
      // 开始标签 / 丢了「<」的开头：去到同名的收尾标签，没有就到末尾
      const name = (m[2] ?? m[3] ?? "parameter").replace(/s$/, "");
      const close = new RegExp(String.raw`<\/${PREFIX}${name}s?\s*>`, "g");
      close.lastIndex = end;
      const c = close.exec(text);
      end = c ? c.index + c[0].length : text.length;
    }
    from = end;
    re.lastIndex = end;
  }
  return from === 0 && !out ? text : out + text.slice(from);
}

/** 去掉回答里的工具调用标记（代码里的不动）；去掉了东西时顺带把多出来的空行收一收 */
export function stripToolMarkup(text: string): string {
  const out = strip(text);
  return out === text ? text : out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 回答里有没有工具调用标记（运行保护据此请模型用真正的工具调用重发一次） */
export const hasToolMarkup = (text: string): boolean => strip(text) !== text;

/** 尾巴可能是标记的开头（还没写完）：从哪里开始先压着 */
function holdFrom(raw: string): number {
  let cut = raw.length;
  const lt = raw.lastIndexOf("<");
  // 「<」后面紧跟字母、「/」或「｜」才可能是标签（「ROAS < 3」不是）
  if (lt >= 0 && raw.length - lt <= 200 && /^<\/?(?:[A-Za-z｜|][^<>\n]*)?$/.test(raw.slice(lt))) cut = lt;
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
  return cut;
}

/** 流式去标记：push 进来的是原文的增量，out 收到的是去掉标记后的增量；flush 把压着的放出去（一段文字结束时调用） */
export function createToolMarkupStream(out: (delta: string) => void) {
  let raw = "";
  let sent = "";
  const emit = (upto: number) => {
    const cur = strip(raw.slice(0, upto));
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
