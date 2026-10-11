// 结构化日志：生产（NODE_ENV=production）默认 JSON 一行一条，方便日志平台检索；开发默认人读格式。
//   LOG_FORMAT=json|pretty  LOG_LEVEL=debug|info|warn|error（默认 info）
// 所有输出过一遍密钥脱敏（sk- / Bearer token、平台模型 Key）。
type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
type Fields = Record<string, unknown>;

// 平台模型 Key（计费 B1：KUMI_MODEL_KEY_*）不一定是 sk- 开头，按已配置的明文精确替换
const platformKeys = () =>
  Object.entries(process.env)
    .filter(([k, v]) => k.startsWith("KUMI_MODEL_KEY_") && String(v ?? "").trim().length >= 8)
    .map(([, v]) => String(v).trim());
const redact = (s: string) => {
  for (const k of platformKeys()) s = s.split(k).join("[redacted]");
  return s.replace(/(?:sk-|Bearer\s+)[a-zA-Z0-9_\-.]{8,}/g, "[redacted]");
};

function serializeError(e: unknown) {
  if (e instanceof Error) return { name: e.name, message: e.message, ...(e.stack ? { stack: e.stack } : {}) };
  return { message: String(e) };
}

export function createLogger(o: { format?: "json" | "pretty"; level?: string; write?: (line: string) => void } = {}) {
  const format = o.format ?? (process.env.LOG_FORMAT === "json" || (process.env.NODE_ENV === "production" && process.env.LOG_FORMAT !== "pretty") ? "json" : "pretty");
  const min = ORDER[(o.level ?? process.env.LOG_LEVEL ?? "info") as Level] ?? ORDER.info;
  const write =
    o.write ??
    ((line: string, level?: Level) => {
      if (level === "error" || level === "warn") process.stderr.write(line + "\n");
      else process.stdout.write(line + "\n");
    });
  const emit = (level: Level, msg: string, fields: Fields = {}) => {
    if (ORDER[level] < min) return;
    const f: Fields = {};
    for (const [k, v] of Object.entries(fields)) f[k] = v instanceof Error || k === "err" ? serializeError(v) : v;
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
