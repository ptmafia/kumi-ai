// 结构化日志：生产（NODE_ENV=production）默认 JSON 一行一条，方便日志平台检索；开发默认人读格式。
//   LOG_FORMAT=json|pretty  LOG_LEVEL=debug|info|warn|error（默认 info）
// 所有输出过一遍密钥脱敏（sk- / Bearer token、平台模型 Key）。
import { maskPersonalText } from "../shared/pii-text.ts";
import { UPSTREAM_KEY_ENV } from "../shared/billing/models.ts";
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
type Fields = Record<string, unknown>;

// 平台模型 Key（计费 B1：KUMI_MODEL_KEY_*）不一定是 sk- 开头，按已配置的明文精确替换。
// 以前每写一行日志都枚举一遍全部环境变量（稳定性审查 M23）。现在：已知的上游 Key 变量名（UPSTREAM_KEY_ENV，6 个）每次按名直接读，
// 其余 KUMI_MODEL_KEY_* 变量名只在首次用到时枚举一次并缓存；运行中新加了别的 KUMI_MODEL_KEY_* 变量（测试）调 refreshLogRedaction()。
let extraKeyNames: string[] | null = null;
const knownKeyNames = Object.values(UPSTREAM_KEY_ENV);
/** Kumi 托管的平台授权应用的 secret（ho，server/integrations/hosted.ts HOSTED_SECRET_ENV）：同样按名直接读、按明文替换 */
const HOSTED_SECRET_NAMES = ["KUMI_GOOGLE_CLIENT_SECRET", "KUMI_SHOPIFY_CLIENT_SECRET"];
const platformKeys = (): string[] => {
  extraKeyNames ??= Object.keys(process.env).filter((k) => k.startsWith("KUMI_MODEL_KEY_") && !knownKeyNames.includes(k));
  const out: string[] = [];
  for (const k of knownKeyNames.concat(extraKeyNames, HOSTED_SECRET_NAMES)) {
    const v = String(process.env[k] ?? "").trim();
    if (v.length >= 8) out.push(v);
  }
  return out;
};
/** 运行中新加了 KUMI_MODEL_KEY_* 环境变量之后调用：下一行日志重新枚举变量名 */
export function refreshLogRedaction(): void {
  extraKeyNames = null;
}
const redact = (s: string) => {
  for (const k of platformKeys()) s = s.split(k).join("[redacted]");
  return s.replace(/(?:sk-|Bearer\s+)[a-zA-Z0-9_\-.]{8,}/g, "[redacted]");
};

// 错误文本过个人信息打码（手机号、邮箱、身份证号，shared/pii-text.ts；安全复审 Q）：外部服务的报错常把请求参数原样带回来
function serializeError(e: unknown) {
  if (e instanceof Error) return { name: e.name, message: maskPersonalText(e.message), ...(e.stack ? { stack: maskPersonalText(e.stack) } : {}) };
  return { message: maskPersonalText(String(e)) };
}

// ---------- 标准输出 / 错误管道断开（稳定性审查 I5） ----------
// 日志采集进程 / 父进程挂掉后，写 stdout / stderr 会异步报 EPIPE：没人监听 error 事件时它变成 uncaughtException，
// 处理函数又写日志 → 又 EPIPE → 又 uncaughtException……事件循环被这个循环占满（100% CPU），SIGTERM 也停不下来。
// guardStdio() 给两条流各挂一个常驻 error 监听：管道断了就记下「这条流已断」，之后的日志直接丢弃（不再写），其他写错误也静默吞掉
// （日志写不出去时没有别的地方可报）。console.* 写同一条流产生的错误同样落到这个监听上，不会再变成未捕获异常。
const brokenStreams = new WeakSet<NodeJS.WritableStream>();
const guardedStreams = new WeakSet<NodeJS.WritableStream>();
const PIPE_GONE = new Set(["EPIPE", "ERR_STREAM_DESTROYED", "ERR_STREAM_WRITE_AFTER_END"]);
/** 是不是「输出管道已经断了」这类错误（uncaughtException 处理据此不再写日志） */
export function isBrokenPipeError(e: unknown): boolean {
  return !!e && typeof e === "object" && PIPE_GONE.has(String((e as { code?: unknown }).code ?? ""));
}
/** 进程启动时调用一次（server/index.ts）：stdout / stderr 的写错误不再变成未捕获异常，管道断了之后不再往里写。 */
export function guardStdio(streams: NodeJS.WritableStream[] = [process.stdout, process.stderr]): void {
  for (const s of streams) {
    if (guardedStreams.has(s)) continue;
    guardedStreams.add(s);
    // 输出流上的任何写错误都说明它已不可用：记为已断，之后不再写
    s.on("error", () => brokenStreams.add(s));
  }
}
/** 这条输出流是否已断（断了就别再写） */
export function streamBroken(s: NodeJS.WritableStream): boolean {
  const w = s as NodeJS.WritableStream & { destroyed?: boolean; writableEnded?: boolean };
  return brokenStreams.has(s) || !!w.destroyed || !!w.writableEnded;
}
/** 往 stdout / stderr 写一行：已断的流直接丢弃；同步抛出的写错误吞掉（没有别的地方可报） */
export function safeWrite(s: NodeJS.WritableStream, text: string): void {
  if (streamBroken(s)) return;
  try {
    s.write(text);
  } catch {
    brokenStreams.add(s);
  }
}

export function createLogger(o: { format?: "json" | "pretty"; level?: string; write?: (line: string) => void } = {}) {
  const format = o.format ?? (process.env.LOG_FORMAT === "json" || (process.env.NODE_ENV === "production" && process.env.LOG_FORMAT !== "pretty") ? "json" : "pretty");
  const min = ORDER[(o.level ?? process.env.LOG_LEVEL ?? "info") as Level] ?? ORDER.info;
  const write =
    o.write ??
    ((line: string, level?: Level) => {
      safeWrite(level === "error" || level === "warn" ? process.stderr : process.stdout, line + "\n");
    });
  const emit = (level: Level, msg: string, fields: Fields = {}) => {
    if (ORDER[level] < min) return;
    const f: Fields = {};
    for (const [k, v] of Object.entries(fields)) f[k] = v instanceof Error || k === "err" ? serializeError(v) : k === "error" && typeof v === "string" ? maskPersonalText(v) : v;
    let line: string;
    if (format === "json") {
      line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...f });
    } else {
      const extra = Object.entries(f)
        .filter(([k]) => k !== "err")
        .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(" ");
      const err = f.err as { stack?: string; message?: string } | undefined;
      line = `${new Date().toISOString()} ${level.toUpperCase()} ${msg}${extra ? " " + extra : ""}${err ? "\n" + (err.stack || err.message) : ""}`;
    }
    (write as (l: string, lv?: Level) => void)(redact(line), level);
  };
  return {
    debug: (msg: string, f?: Fields) => emit("debug", msg, f),
    info: (msg: string, f?: Fields) => emit("info", msg, f),
    warn: (msg: string, f?: Fields) => emit("warn", msg, f),
    error: (msg: string, f?: Fields) => emit("error", msg, f),
  };
}

export const log = createLogger();

/**
 * 服务端里大量直接 console.warn / console.error 的报错（「[tools] …失败：<外部服务的错误>」）：启动时包一层，
 * 字符串参数与 Error 过密钥脱敏与个人信息打码（安全复审 Q）。只包一次；测试不调用它。
 */
export function maskConsoleErrors(): void {
  const c = console as Console & { __kumiMasked?: boolean };
  if (c.__kumiMasked) return;
  c.__kumiMasked = true;
  const clean = (a: unknown) => (typeof a === "string" ? maskPersonalText(redact(a)) : a instanceof Error ? Object.assign(new Error(maskPersonalText(redact(a.message))), { name: a.name, stack: a.stack ? maskPersonalText(redact(a.stack)) : undefined }) : a);
  for (const k of ["warn", "error"] as const) {
    const orig = c[k].bind(c);
    // stderr 已断（I5）：不再写，免得每次都再触发一次写错误
    c[k] = (...args: unknown[]) => (streamBroken(process.stderr) ? undefined : orig(...args.map(clean)));
  }
}

/** 测试用：一段文字经过日志的脱敏与打码后的样子 */
export const _maskLogTextForTests = (s: string): string => maskPersonalText(redact(s));
