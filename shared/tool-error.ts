// 工具失败的人话（稳定性反馈 2026-10-14 C1、I4）：步骤行、发布失败说明、工作卡片「没做完」、子 Agent 失败、自动规则「检查出错」、
// MCP 连接失败都从这里取一句给人看的原因；原文留在「查看原始数据 / 详情」。
//   - 解包：pi-durable 的 <harness> 诊断段（嵌套、没收尾、[warn]/[warning]/[info]/[next] 行；命令输出在前时取 [error] 那条）、
//     MCP 的内容块数组 `[{"type":"text","text":"…"}]`、`{"error":{"message":…}}`；
//   - 分句：Intl.Segmenter（shared/text/segment.ts），括号里断开的接回去——「data.user」「v1.2」里的点不断（C1）；
//   - 认出几类：调到没有的工具、参数校验失败、回答太长被截断、运行停止时没跑完、HTTP 失败（人话化在解包之后跑）、超时、
//     平台写在结构里的错误码（先于文字）、拉丁字母写的原文（分不清英文堆栈与西语人话，不直接给人看；别的文字写的照原样给人看，审计 #135）。
// 纯函数，前后端共用；文案是 msg() 原文，前端 t() / 服务端 translate() 出语言。
import { msg, translate, type Locale, type Params } from "./i18n/index.ts";
import { graphemeLength, graphemes } from "./text/segment.ts";
import { hasNonLatinLetter, WIDE } from "./text/script.ts";

const LINE = /^\[(error|warning|warn|info|next)\]\s?/;

/** 诊断段里的 [error] 说明（多行的接在上一条后面）；没有 [error] 时取 [warn]/[warning] */
function diagnostics(body: string): { severity: string; message: string }[] {
  const out: { severity: string; message: string }[] = [];
  for (const line of body.split("\n")) {
    if (/^\s*<\/?harness>\s*$/.test(line)) continue;
    const head = LINE.exec(line);
    if (head) out.push({ severity: head[1], message: line.slice(head[0].length).replace(/^Tool call blocked:\s*/, "") });
    else if (out.length && line.trim()) out[out.length - 1].message += "\n" + line;
  }
  return out;
}

/** MCP / 平台把错误包成 JSON：取里面的文字 */
function jsonText(text: string): string | null {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return null;
  let v: any;
  try {
    v = JSON.parse(t);
  } catch {
    return null;
  }
  if (Array.isArray(v)) {
    const s = v.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
    return s ? (jsonText(s) ?? s) : null;
  }
  const pick = [v?.error?.message, v?.message, v?.error_description, typeof v?.error === "string" ? v.error : undefined, Array.isArray(v?.errors) ? v.errors[0]?.message : undefined];
  const hit = pick.find((x) => typeof x === "string" && x.trim());
  return hit ? String(hit).trim() : null;
}

// 机器写的错误码（gRPC / Google API / 常见 REST 的状态名，不是自然语言）→ HTTP 状态。
// INTERNAL / DEADLINE_EXCEEDED 这类故障码不收：有平台用 INTERNAL 报「查询没完成，换个问法」（3008 里 Ptengine 的真实报错），
// 按 5xx 算会白白重试一次、并对模型说成平台故障
const CODE_STATUS: Record<string, number> = {
  BAD_REQUEST: 400, INVALID_ARGUMENT: 400, FAILED_PRECONDITION: 400, OUT_OF_RANGE: 400,
  UNAUTHENTICATED: 401, UNAUTHORIZED: 401, INVALID_TOKEN: 401, TOKEN_EXPIRED: 401,
  PERMISSION_DENIED: 403, FORBIDDEN: 403, ACCESS_DENIED: 403, INSUFFICIENT_SCOPE: 403,
  NOT_FOUND: 404,
  RESOURCE_EXHAUSTED: 429, RATE_LIMITED: 429, RATE_LIMIT_EXCEEDED: 429, TOO_MANY_REQUESTS: 429,
  UNAVAILABLE: 503, SERVICE_UNAVAILABLE: 503,
};

/** 一个值里的 HTTP 状态：数字 400–599（或这样的数字串）、或认得的错误码名；别的（JSON-RPC 的负数码等）null */
function statusValue(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v >= 400 && v <= 599) return v;
  if (typeof v === "string") {
    const s = v.trim();
    if (/^[45]\d\d$/.test(s)) return Number(s);
    const k = s.toUpperCase().replace(/[\s-]+/g, "_");
    if (CODE_STATUS[k]) return CODE_STATUS[k];
  }
  return null;
}

/**
 * 结构化错误里的状态（审计 #135 #149：先读错误码，再看文字）：顶层或 error 下的 status / statusCode / httpStatus / code。
 * 认不出 null。MCP 的 structuredContent、错误 JSON 都用它。
 */
export function errorStatusOf(v: unknown): number | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const err = o.error && typeof o.error === "object" && !Array.isArray(o.error) ? (o.error as Record<string, unknown>) : null;
  for (const src of [err, o]) {
    if (!src) continue;
    for (const k of ["status", "statusCode", "status_code", "httpStatus", "http_status", "code"]) {
      const s = statusValue(src[k]);
      if (s !== null) return s;
    }
  }
  return null;
}

/** 文字是错误 JSON（含 MCP 内容块数组包着的）且带错误码：状态与里面的说明 */
function structuredError(text: string | undefined): { status: number; message: string | null } | null {
  const parse = (t: string): unknown => {
    const s = t.trim();
    if (!/^[[{]/.test(s)) return null;
    try {
      const v = JSON.parse(s);
      if (Array.isArray(v)) {
        const inner = v.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
        return inner ? parse(inner) : null;
      }
      return v;
    } catch {
      return null;
    }
  };
  const raw = (text ?? "").trim();
  const v = parse(raw) ?? (raw.includes("<harness>") ? parse(unwrapToolError(raw)) : null);
  const status = errorStatusOf(v);
  if (status === null) return null;
  const m = jsonText(JSON.stringify(v));
  return { status, message: m ? m.slice(0, 300) : null };
}

/**
 * 工具结果文本去掉包装，只留说明：有 <harness> 段时取 [error] 诊断（没有就取 [warn]），段外的命令输出不要；
 * 嵌套的、没收尾的段同样处理；内容块数组 / {error:{message}} 取里面的文字。没有包装原样（去首尾空白）。
 */
export function unwrapToolError(text: string | undefined): string {
  let t = (text ?? "").trim();
  if (!t) return "";
  if (t.includes("<harness>")) {
    const start = t.indexOf("<harness>");
    const end = t.lastIndexOf("</harness>");
    const body = t.slice(start + "<harness>".length, end > start ? end : t.length).replace(/<\/?harness>/g, "\n");
    const d = diagnostics(body);
    const errors = d.filter((x) => x.severity === "error");
    const warns = d.filter((x) => x.severity === "warning" || x.severity === "warn");
    const pick = errors.length ? errors : warns;
    if (pick.length) t = pick.map((x) => x.message.trim()).join("\n");
    else {
      // 没有诊断行：段外的文字 + 段里的文字
      t = (t.slice(0, start) + "\n" + body).replace(/^\[(?:info|next)\].*$/gm, "").trim();
    }
  }
  return jsonText(t) ?? t;
}

/**
 * 第一句（最多 max 个字素）：在括号外的句末标点处断——全宽的（「。」「！」「？」）直接断，其余（「.」「!」「।」「؟」）
 * 后面跟空白或到结尾才断（「data.user」「v1.2」「<!DOCTYPE」不断）。句末标点、开 / 闭括号都按 Unicode 属性
 * （Sentence_Terminal、Ps / Pe）认，不列具体符号。不用 Intl.Segmenter：它在「<!DOCTYPE」里断开，又把「。「…」」整段连上（3008 真实报错对照）。
 */
export function firstSentence(text: string | undefined, max = 120): string {
  const s = (unwrapToolError(text).split("\n").find((l) => l.trim()) ?? "").trim();
  const cs = Array.from(s);
  let depth = 0;
  let end = cs.length;
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (/\p{Ps}/u.test(c)) depth++;
    else if (/\p{Pe}/u.test(c)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && /\p{Sentence_Terminal}/u.test(c) && (WIDE.test(c) || i + 1 === cs.length || /\s/u.test(cs[i + 1]))) {
      end = i + 1;
      break;
    }
  }
  const one = cs.slice(0, end).join("").trim();
  const gs = graphemes(one);
  return gs.length > max ? gs.slice(0, max - 1).join("") + "…" : one;
}

export type HttpFailure = { status: number; platformMessage: string | null };

const HTTP_PATTERNS = [
  // i18n-ignore：匹配服务端系统集成调用失败的固定句式
  /^「[^」]*」返回了 HTTP (?<status>\d{3})：(?<detail>[\s\S]*)$/,
  // i18n-ignore：匹配服务端 HTTP 工具调用失败的固定句式
  /^工具请求失败（HTTP (?<status>\d{3})）：(?<detail>[\s\S]*)$/,
];

/** HTTP 失败（系统集成、HTTP 工具返回非 2xx）：先解包再认（I4：在 <harness> 包装下也认得） */
export function parseHttpFailure(result: string | undefined): HttpFailure | null {
  const r = unwrapToolError(result);
  if (!r) return null;
  for (const re of HTTP_PATTERNS) {
    const m = re.exec(r);
    if (m?.groups) {
      const detail = m.groups.detail.trim().replace(/ …$/, "");
      const pm = jsonText(detail);
      return { status: Number(m.groups.status), platformMessage: pm ? pm.slice(0, 300) : null };
    }
  }
  return null;
}

/** 状态码 → 人话（msg 原文 + 状态码） */
export function httpReasonView(status: number): ErrorView {
  const reason =
    status === 400
      ? msg("请求的参数不对")
      : status === 401
        ? msg("凭据无效或已过期")
        : status === 403
          ? msg("没有权限")
          : status === 404
            ? msg("找不到这个对象")
            : status === 429
              ? msg("请求太频繁，请稍后重试")
              : status >= 500
                ? msg("平台出错，请稍后重试")
                : msg("请求失败");
  return { key: reason, params: { status } };
}

export type ErrorView = { key: string; params?: Params };

/** 工具失败的种类：message 是可以直接给人看的一句（Kumi 自己写的中文提示），其余按种类出固定人话 */
export type ToolFailure =
  | { kind: "unavailable"; tool: string }
  | { kind: "invalid_args" }
  | { kind: "truncated" }
  | { kind: "aborted" }
  | { kind: "denied"; /** 「不，改成…」时用户写的那句（T 可信与可控） */ revise?: string }
  | { kind: "expired" }
  | { kind: "http"; status: number; platformMessage: string | null }
  | { kind: "timeout" }
  | { kind: "message"; text: string }
  | { kind: "unknown" };


/** 工具失败的结果文本 → 种类（步骤行、子 Agent、规则检查共用） */
export function toolFailure(result: string | undefined): ToolFailure {
  const r = unwrapToolError(result);
  // pi-durable 的英文原生报错（I4）
  let m = /^Tool "?([\w.-]+)"? (?:is not available|is unavailable)\b/.exec(r);
  if (m) return { kind: "unavailable", tool: m[1] };
  if (/^Validation failed for tool\b/.test(r)) return { kind: "invalid_args" };
  if (/hit the output token limit|arguments may be truncated/i.test(r)) return { kind: "truncated" };
  if (/^Tool "?[\w.-]+"? was aborted\b|AgentHarness was closed/.test(r)) return { kind: "aborted" };
  if (/^用户拒绝了本次工具调用/.test(r)) {
    // 「不，改成…」（server/engine/approval.ts reviseReason）：取出用户写的那句
    // i18n-ignore：结构——认服务端自己写的固定格式（reviseReason），不是用户的话；没命中只会写成「你拒绝了」
    const said = /^用户拒绝了本次工具调用，并要求改成：「([\s\S]*)」。这一步没有执行/.exec(r);
    return said ? { kind: "denied", revise: said[1] } : { kind: "denied" };
  }
  // 确认卡等到时限没人点（server/engine/approval.ts APPROVAL_TIMEOUT_TOOL_TEXT）：不是拒绝，也没执行
  if (/^审批超时未处理/.test(r)) return { kind: "expired" };
  const http = parseHttpFailure(result);
  if (http) return { kind: "http", ...http };
  if (!r) return { kind: "unknown" };
  // 拉丁字母以外的文字写的（Kumi 自己的中文提示、韩国 / 泰国平台的「권한이 없습니다」）：是给人看的话，取第一句（最具体）。
  // 按 Unicode 文字系统判断，不按语言（审计 #135）
  const first = firstSentence(r);
  if (hasNonLatinLetter(first)) return { kind: "message", text: first };
  // 平台把错误码写在结构里（{"error":{"code":403,…}}、{"status":"PERMISSION_DENIED"}）：按错误码说——拉丁字母写的原因
  // 分不清是英文堆栈还是西语人话（「Permiso denegado」），错误码与语言无关
  const coded = structuredError(result);
  if (coded) return { kind: "http", status: coded.status, platformMessage: coded.message };
  if (/timed? ?out|ETIMEDOUT|deadline exceeded/i.test(r)) return { kind: "timeout" };
  // 英文 / JSON 原文、命令输出：不直接给人看（原文在详情里）
  return { kind: "unknown" };
}

/** 种类 → 一句人话（不含步骤名）；message 原样 */
export function toolFailureView(f: ToolFailure): ErrorView {
  switch (f.kind) {
    case "unavailable":
      return { key: msg("这次对话里用不了这个工具") };
    case "invalid_args":
      return { key: msg("参数不对，Kumi 会改好再试") };
    case "truncated":
      return { key: msg("这一步写得太长被截断了，没有执行，Kumi 会重试") };
    case "aborted":
      return { key: msg("运行停止时还没执行完") };
    case "denied":
      return f.revise ? { key: msg("你让 Kumi 改成：「{text}」"), params: { text: f.revise } } : { key: msg("你拒绝了这一步") };
    case "expired":
      return { key: msg("确认已过期，这一步没有执行") };
    case "http": {
      const v = httpReasonView(f.status);
      return { key: msg("{reason}（{status}）"), params: { reason: v.key, status: f.status } };
    }
    case "timeout":
      return { key: msg("等太久没有响应，请稍后再试") };
    case "message":
      return { key: "{reason}", params: { reason: f.text } };
    case "unknown":
      return { key: msg("执行出错了（原始信息在详情里）") };
  }
}

/** 服务端用：工具 / 检查失败的一句人话（按语言）；http 的 reason 也翻 */
export function humanToolError(result: string | undefined, locale: Locale = "zh"): string {
  const f = toolFailure(result);
  const v = toolFailureView(f);
  if (f.kind === "http") return translate(locale, v.key, { reason: translate(locale, httpReasonView(f.status).key), status: f.status });
  return translate(locale, v.key, v.params);
}

/** 连接外部服务（MCP、集成）失败的原因 → 人话（M7）：认证、连不上、超时、协议不对；认不出给通用一句 */
export function connectionFailureView(raw: string | undefined): ErrorView {
  const r = unwrapToolError(raw);
  const status = /\b(?:HTTP|status(?: code)?)\s*[:=]?\s*(\d{3})\b|\b(\d{3})\b(?= (?:Unauthorized|Forbidden|Not Found))/i.exec(r);
  // 文字里没写状态码时读结构里的错误码；结构里的说明是拉丁字母以外的文字写的（人话，最具体）就留给下面照原样显示
  const coded = status ? null : structuredError(raw);
  const code = status ? Number(status[1] ?? status[2]) : coded && !hasNonLatinLetter(coded.message ?? "") ? coded.status : null;
  if (code === 401 || code === 403 || /unauthori[sz]ed|forbidden|invalid[_ ]token|api[_ ]?key|authentication|oauth|认证|授权|凭据/i.test(r)) return { key: msg("凭据无效或已过期，请重新授权") };
  if (code === 404 || /not found|404/i.test(r)) return { key: msg("找不到这个服务地址，请检查地址") };
  if (/timed? ?out|ETIMEDOUT|超时/i.test(r)) return { key: msg("连接超时，请稍后重试") };
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed|getaddrinfo|socket hang up|network|连不上|不可达/i.test(r)) return { key: msg("连不上这个服务，请检查地址或稍后重试") };
  if (code !== null && code >= 500) return { key: msg("服务出错了，请稍后重试") };
  if (hasNonLatinLetter(r) && graphemeLength(r) <= 80 && !/[{}<>]/.test(r)) return { key: "{reason}", params: { reason: firstSentence(r) } };
  return { key: msg("服务没有正常响应，请检查服务设置或稍后重试") };
}
