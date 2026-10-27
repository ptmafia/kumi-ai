// 限制 F：展示层脱敏。
//
// 工具输出必须原样到达模型（会话 JSONL、lane.*、after_tool、call_agent 返回给父
// Agent 的文本都不经过这里），但同一份内容还会被推给浏览器：events 表 / SSE 的
// tool_started / tool_finished / message_saved / approval_required、actions.result、
// GET /sessions/:id（含 export）与 GET /runs/:id。这些**展示路径**在这里脱敏。
//
// 两层：
//   1. 已知密钥：应用自己解密得到的值（collectWorkspaceSecrets），精确替换，外加
//      URL 编码与 base64 / base64url 形式（Basic 认证、被编码进 URL 的 token）。
//   2. 模式：sk-…、Bearer …、Basic …、JWT、GitHub / Slack / AWS 令牌、本应用的
//      API Key（kumi_ 前缀，库里只存哈希，只能靠模式认）、查询串里的 token/key/
//      secret/password 值。
// 误伤只影响展示，不影响模型——这正是当初不修 F 的理由不再成立的原因。
//
// 与 server/runtime.ts 的 redactSecrets 的区别：那个用于错误文案，会截断到 1200
// 字符；这里不截断、保持 JSON 形状、只替换字符串叶子、不原地修改输入（输入常常是
// 模型那一侧正在用的内存消息对象）。
import { repo, outsideTx, afterTx } from "./db/data-source.ts";

export const REDACTED = "[已隐藏]";
/** 已知密钥参与精确替换的最短长度：更短的值（"json"、"true"）替换了只会误伤。 */
export const MIN_SECRET_LENGTH = 8;

/**
 * 脱敏函数。spans / maxKnownLength 供流式增量的保留缓冲（server/engine/events.ts 的
 * text_delta）判断"切在哪里不会把一个密钥劈成两半"；调用方自己注入的简单函数可以没有。
 */
export interface Redactor {
  <T>(value: T): T;
  /** 原文里会被替换的区间 [start, end)（各规则分别在原文上求，近似即可）。 */
  spans?: (text: string) => Array<[number, number]>;
  /** 已知密钥各形式里最长的长度。 */
  maxKnownLength?: () => number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Basic 凭据是 base64("user:pass")：解码后必须是可打印 ASCII 且含冒号才算，
// 这样 "Basic understanding" 这种普通英文不会被误伤。
function looksLikeBasicCredential(b64: string): boolean {
  if (b64.replace(/=+$/, "").length % 4 === 1) return false;
  const decoded = Buffer.from(b64, "base64").toString("latin1");
  return decoded.includes(":") && /^[\x20-\x7e]+$/.test(decoded);
}
// 查询串里名字像密钥、其实是分页/排序游标的参数，不遮
const NON_SECRET_PARAM =
  /^[?&](?:sort|order|group|partition|primary|foreign|page|next_?page|prev_?page|previous_?page|continuation|sync|cache|idempotency)[_-]?(?:key|token)=$/i;

type Rule = { re: RegExp; replace: (m: string, ...groups: string[]) => string };
// 顺序有讲究：先 JWT（否则被 Bearer 规则吃掉一半），认证方式前缀（Bearer/Basic）
// 保留，只遮值；替换结果里的 "[已隐藏]" 不含 ASCII 字母数字，任何一条规则都不会
// 再匹配它——这保证了幂等。
const RULES: Rule[] = [
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, replace: () => REDACTED },
  // Bearer 后面必须像令牌：≥ 20 个令牌字符且含数字（JWT 形状已由上一条处理），
  // "Bearer instruments are negotiable" 不动；大小写不敏感
  {
    re: /\b(bearer\s+)(?=[A-Za-z0-9._~+/-]*\d)[A-Za-z0-9._~+/-]{20,}=*/gi,
    replace: (_m, p) => p + REDACTED,
  },
  {
    re: /\b(basic\s+)([A-Za-z0-9+/]{8,}={0,2})(?![A-Za-z0-9+/=])/gi,
    replace: (m, p, v) => (looksLikeBasicCredential(v) ? p + REDACTED : m),
  },
  { re: /\bsk-[A-Za-z0-9_\-.]{8,}/g, replace: () => REDACTED },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, replace: () => REDACTED },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/g, replace: () => REDACTED },
  { re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/g, replace: () => REDACTED },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replace: () => REDACTED },
  // 应用令牌：server/engine/apps/tokens.ts，"app_" + 32 字节 base64url
  {
    re: /(?<![A-Za-z0-9_-])app_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
    replace: () => REDACTED,
  },
  // 本应用的 API Key：store.ts createApiKey 生成 "kumi_" + 32 字节 base64url，恰好 43 字符
  {
    re: /(?<![A-Za-z0-9_-])kumi_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
    replace: () => REDACTED,
  },
  // 查询串参数：参数名是 token/key/secret/password/apikey，或以 _token/-key 之类结尾；
  // 分页/排序游标（page_token、sort_key……）除外
  {
    re: /([?&](?:[A-Za-z0-9]+[_-])*(?:token|key|secret|password|passwd|apikey|api_key)=)([^&#\s"'<>]+)/gi,
    replace: (m, p) => (NON_SECRET_PARAM.test(p) ? m : p + REDACTED),
  },
];

function secretForms(secret: string): string[] {
  const forms = new Set<string>([secret]);
  try {
    forms.add(encodeURIComponent(secret));
  } catch {
    // 孤立的代理对编码不了，跳过这一形式
  }
  // 工具输出常是 JSON 文本：含引号 / 反斜杠的密钥在里面是转义后的样子
  forms.add(JSON.stringify(secret).slice(1, -1));
  const buf = Buffer.from(secret);
  forms.add(buf.toString("base64"));
  forms.add(buf.toString("base64").replace(/=+$/, ""));
  forms.add(buf.toString("base64url"));
  return [...forms].filter((f) => f.length >= MIN_SECRET_LENGTH);
}

/**
 * 只遮给定的几个值（含 URL 编码、JSON 转义、base64 形式），不套模式规则：run_skill_script 把注入给脚本的环境变量从输出里
 * 去掉再交给模型（server/engine/tools.ts）。比 MIN_SECRET_LENGTH 短、但至少 4 个字符的值也遮原文——它是确定注入过的密钥。
 */
export function maskKnownValues(text: string, secrets: Iterable<string>): string {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (typeof s !== "string" || s.length < 4) continue;
    forms.add(s);
    for (const f of secretForms(s)) forms.add(f);
  }
  if (!forms.size) return text;
  const re = new RegExp([...forms].sort((a, b) => b.length - a.length).map(escapeRe).join("|"), "g");
  return text.replace(re, REDACTED);
}

/**
 * 生成一个脱敏函数：递归遍历 JSON 值，只替换字符串叶子，返回新对象（不改输入）。
 * secrets 里短于 MIN_SECRET_LENGTH 的值被忽略；按长度从长到短替换。
 */
export function makeRedactor(secrets: Iterable<string>): Redactor {
  const forms = new Set<string>();
  for (const s of secrets)
    if (typeof s === "string" && s.length >= MIN_SECRET_LENGTH)
      for (const f of secretForms(s)) forms.add(f);
  const known = [...forms].sort((a, b) => b.length - a.length);
  const knownRe = known.length ? new RegExp(known.map(escapeRe).join("|"), "g") : null;
  const maxKnown = known[0]?.length ?? 0;

  const redactString = (text: string): string => {
    let out = knownRe ? text.replace(knownRe, REDACTED) : text;
    for (const { re, replace } of RULES) out = out.replace(re, replace as any);
    return out;
  };
  const walk = (v: any): any => {
    if (typeof v === "string") return redactString(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      // 只遍历普通对象（JSON 形状）；Date/Buffer 之类原样返回
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return v;
      const out: Record<string, any> = {};
      for (const [k, x] of Object.entries(v)) out[k] = walk(x);
      return out;
    }
    return v;
  };
  const spans = (text: string): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (const re of [...(knownRe ? [knownRe] : []), ...RULES.map((r) => r.re)])
      for (const m of text.matchAll(re)) out.push([m.index!, m.index! + m[0].length]);
    return out;
  };
  const r = walk as Redactor;
  r.spans = spans;
  r.maxKnownLength = () => maxKnown;
  return r;
}

/**
 * 流式文本增量的脱敏（text_delta）。真实 provider 一次只吐几个字符，逐段脱敏时任何
 * 一段都不含完整密钥，而每段都会单独落一行 events 并回放给所有 SSE 客户端——拼起来
 * 就是原文。所以这里带一个保留缓冲：
 * - 每来一段就追加进缓冲，只发出到最后一个安全边界（空白、引号、括号、逗号、中文标点等）为止
 *   的部分，末尾那个还没写完的"词"留着；
 * - 如果切点落在某个已识别的密钥 / 模式匹配中间，切点退到匹配开头；
 * - 末尾没有边界的词最多留 max(最长已知密钥形式 + 16, 128) 个字符，超过就强制切；
 * - 发出的每一段在一小段已发出的上文（64 字符）之后脱敏，"Bearer " 已经发出、令牌
 *   后到的情形也遮得住；
 * - flush() 把剩下的全部（脱敏后）发出。调用方在文本块结束、消息结束、任何其它事件
 *   之前以及退订时调用它，文本不会丢、也不会乱序。
 * 发出的各段拼起来等于（或非常接近）redact(全文)。已知边界：本身含空白 / 引号的密钥
 * 如果还没写完，它前半截可能已经发出。
 */
// 中文标点也是断点（否则中文回复首句要攒到 128 字符上限或 flush 才发出）；换行属于 \s。
// 已识别的密钥 / 模式都不含这些全角标点，切在它们上不会把密钥劈开（切点落在匹配中间时仍会退回匹配开头）。
const BOUNDARY = /[\s"'`<>()[\]{},;，。！？；：、]/;
const CONTEXT = 64;
export function createStreamRedactor(redact: Redactor, out: (chunk: string) => void) {
  let raw = "";
  let emitted = 0;
  const redactSegment = (from: number, to: number): string => {
    const ctxStart = Math.max(0, from - CONTEXT);
    const context = raw.slice(ctxStart, from);
    const segment = raw.slice(from, to);
    if (!context) return redact(segment);
    const redContext = redact(context);
    const whole = redact(context + segment);
    return whole.startsWith(redContext) ? whole.slice(redContext.length) : redact(segment);
  };
  const emitUpTo = (cut: number) => {
    if (cut <= emitted) return;
    const chunk = redactSegment(emitted, cut);
    emitted = cut;
    if (chunk) out(chunk);
  };
  return {
    push(delta: string) {
      raw += delta;
      const pending = raw.slice(emitted);
      let cut = 0;
      for (let i = pending.length - 1; i >= 0; i--)
        if (BOUNDARY.test(pending[i])) {
          cut = i + 1;
          break;
        }
      const cap = Math.max((redact.maxKnownLength?.() ?? 0) + 16, 128);
      if (pending.length - cut > cap) cut = pending.length - cap;
      const spans = redact.spans?.(pending) ?? [];
      for (let moved = true; moved; ) {
        moved = false;
        for (const [a, b] of spans)
          if (a < cut && cut < b) {
            cut = a;
            moved = true;
          }
      }
      emitUpTo(emitted + cut);
    },
    flush() {
      emitUpTo(raw.length);
      raw = "";
      emitted = 0;
    },
  };
}

/** 只有模式、没有已知密钥：工作区密钥还没加载时的兜底。 */
export const patternRedactor: Redactor = makeRedactor([]);

const SECRET_HEADER =
  /^(?:authorization|proxy-authorization|cookie|set-cookie)$|key|token|secret|auth|password|session|signature/i;

function pushOAuthSecrets(raw: string, out: string[]) {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  const t = parsed?.tokens;
  const c = parsed?.clientInformation;
  for (const v of [t?.access_token, t?.refresh_token, t?.id_token, c?.client_secret])
    if (typeof v === "string") out.push(v);
}

/**
 * 系统集成的凭据信封（JSON）：只收真正的密钥字段——apiKey、token、password、clientSecret、OAuth 的 access / refresh token、
 * AWS 的 Access Key ID / Secret Access Key / Session Token、额外密钥请求头的值。
 * 用户名、OAuth scope（常是 https://… 地址）、过期时间不收：它们会正常出现在输出里，遮掉只会误伤。
 */
function pushEnvelopeStrings(raw: string, out: string[]) {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    out.push(raw);
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const add = (v: unknown) => {
    if (typeof v === "string" && v) out.push(v);
  };
  for (const k of ["apiKey", "token", "password", "clientSecret"]) add(parsed[k]);
  add(parsed.oauth?.accessToken);
  add(parsed.oauth?.refreshToken);
  add(parsed.aws?.accessKeyId);
  add(parsed.aws?.secretAccessKey);
  add(parsed.aws?.sessionToken);
  if (parsed.headers && typeof parsed.headers === "object") for (const v of Object.values(parsed.headers)) add(v);
  // Basic 认证：「用户名:密码」整体算密钥（它的 base64 形式就是请求头里的凭据）；用户名单独出现不遮
  if (typeof parsed.username === "string" && typeof parsed.password === "string" && parsed.password) add(`${parsed.username}:${parsed.password}`);
}

/**
 * 一个工作区里应用自己知道的全部密钥明文：资源密钥（provider API Key、HTTP 工具
 * bearer、MCP bearer；OAuth 连接存的是 JSON，取 access/refresh token 与 client
 * secret；系统集成的全空间与每个人凭据信封里的密钥字段）、工具与 MCP 资源 data.headers 里名字像凭据的 header 值。
 * 异步数据库访问——不要在 tx() 体内调用。
 */
export async function collectWorkspaceSecrets(workspaceId: string): Promise<string[]> {
  // 惰性导入：store.ts 导入时会读写 DATA_DIR 下的加密主密钥，且它自己要导入本文件
  // 的失效函数；顶层导入会形成循环，也会让纯函数单元测试碰到数据目录。
  const { decrypt } = await import("./store.ts");
  const out: string[] = [];
  // 资产里的配置与密钥（server/assets/secrets.ts：模型连接、工具、MCP、系统集成）
  const { configRowsOf, integrationCredentialSecrets } = await import("./assets/secrets.ts");
  const rows = await configRowsOf(workspaceId);
  const decrypted = (v: string | null | undefined) => {
    if (!v) return "";
    try {
      return decrypt(v);
    } catch {
      return "";
    }
  };
  for (const r of rows) {
    const raw = decrypted(r.secret);
    if (raw) {
      if (r.kind === "integration") pushEnvelopeStrings(raw, out);
      else if (raw.startsWith("{")) pushOAuthSecrets(raw, out);
      else out.push(raw);
    }
    if (r.kind === "tool" || r.kind === "mcp") {
      try {
        const headers = r.config?.headers;
        // 只收名字像凭据的 header：Content-Type / Accept / 日期之类的值若也当密钥，
        // 会把正常输出里的 application/json 之类遮掉
        if (headers && typeof headers === "object")
          for (const [k, v] of Object.entries(headers))
            if (typeof v === "string" && SECRET_HEADER.test(k)) out.push(v);
      } catch {
        // 没有可取的 header
      }
    }
  }
  // 沿用别的空间的模型（server/provider-inherit.ts）：Key 不在本空间的库里，但运行时会用到，同样要遮
  try {
    const { inheritedSecretSources } = await import("./provider-inherit.ts");
    for (const x of await inheritedSecretSources(workspaceId)) {
      out.push(x.key);
      // 记下「谁沿用了谁」：来源空间的密钥一变，沿用它的空间一起刷新（安全复核 4）
      (inheritors.get(x.sourceWorkspaceId) ?? inheritors.set(x.sourceWorkspaceId, new Set()).get(x.sourceWorkspaceId)!).add(workspaceId);
    }
  } catch {
    // 取不到时只靠模式兜底
  }
  // 系统集成每个人的凭据（integration_credentials）：同样是信封
  for (const enc of await integrationCredentialSecrets(workspaceId)) {
    const raw = decrypted(enc);
    if (raw) pushEnvelopeStrings(raw, out);
  }
  // 技能的环境变量（server/skill-env.ts）：共用的与每个人的值，只该进 run_skill_script 的那一次脚本执行
  try {
    const { skillEnvSecrets } = await import("./skill-env.ts");
    for (const enc of await skillEnvSecrets(workspaceId)) {
      const raw = decrypted(enc);
      if (raw) out.push(raw);
    }
  } catch {
    // 取不到时只靠模式兜底
  }
  // 平台内置 Cloudflare 的凭据（server/engine/cloudflare-platform.ts）：所有工作空间共用，同样只该出现在服务端
  for (const k of ["CF_API_TOKEN", "CF_SANDBOX_TOKEN"]) {
    const v = String(process.env[k] ?? "").trim();
    if (v) out.push(v);
  }
  // Kumi 托管的平台授权应用（ho，server/integrations/hosted.ts）：Google 与 Shopify 的 client secret
  for (const k of ["KUMI_GOOGLE_CLIENT_SECRET", "KUMI_SHOPIFY_CLIENT_SECRET"]) {
    const v = String(process.env[k] ?? "").trim();
    if (v) out.push(v);
  }
  // Kumi 模型的平台 Key（计费 B1，KUMI_MODEL_KEY_*）：同上，所有工作空间共用、只该出现在服务端
  for (const [k, v] of Object.entries(process.env)) if (k.startsWith("KUMI_MODEL_KEY_") && String(v ?? "").trim()) out.push(String(v).trim());
  return [...new Set(out.filter((s) => s.length >= MIN_SECRET_LENGTH))];
}

// ---- 按工作区缓存 ----------------------------------------------------------
//
// 失效策略：显式失效 + 60 秒 TTL 兜底。
// - 显式失效点：store.ts 的 addResource / updateResource（含回滚、autoApprove 更新）、
//   oauth.ts 的 patchAuth（token 刷新、客户端
//   注册、授权完成都走它）。失效时保留旧脱敏函数继续用，同时在事务上下文之外
//   （outsideTx）后台重载；重载完成前的几毫秒里新密钥只靠模式兜底。
// - 资源删除不是失效点：删掉的密钥多留在清单里只会多遮，不会漏遮；下次重载（TTL）
//   后它按下面的保留期自然过期。
// - 轮换保留：重载时不在新清单里的旧值再保留 10 分钟（OAuth token 刷新后，刚刚还在
//   用的旧 token 仍可能出现在稍早的工具输出与会话历史里）。
// - TTL 兜底：多实例部署（pg）时别的进程改了密钥，本进程收不到失效通知；
//   workspaceRedactor() 发现条目超过 60 秒就先重载再返回。
// - 事件回调是同步的，拿不了 await：workspaceRedactor() 返回的是"活"的函数，每次
//   调用都读缓存里的最新条目，所以运行中途刷新的 OAuth token 在重载后也会被遮住。
const TTL_MS = 60_000;
export const ROTATED_RETENTION_MS = 10 * 60_000;
/** known：密钥 → 最近一次出现在清单里的时间。 */
type Entry = { redact: Redactor; known: Map<string, number>; loadedAt: number; stale: boolean };
const cache = new Map<string, Entry>();
const generation = new Map<string, number>();

async function reload(workspaceId: string): Promise<void> {
  const gen = (generation.get(workspaceId) ?? 0) + 1;
  generation.set(workspaceId, gen);
  const secrets = await collectWorkspaceSecrets(workspaceId);
  // 并发重载时只让最后发起的那次生效，旧结果不覆盖新结果
  if (generation.get(workspaceId) !== gen) return;
  const t = Date.now();
  const known = new Map<string, number>();
  for (const [s, seen] of cache.get(workspaceId)?.known ?? [])
    if (t - seen < ROTATED_RETENTION_MS) known.set(s, seen);
  for (const s of secrets) known.set(s, t);
  cache.set(workspaceId, {
    redact: makeRedactor(known.keys()),
    known,
    loadedAt: t,
    stale: false,
  });
}

/** 同步版：直接用缓存里的当前条目，没有就只做模式脱敏。供同步事件回调用。 */
export function liveRedactor(workspaceId: string): Redactor {
  const current = () => cache.get(workspaceId)?.redact ?? patternRedactor;
  const r = ((v: any) => current()(v)) as Redactor;
  r.spans = (text) => current().spans!(text);
  r.maxKnownLength = () => current().maxKnownLength!();
  return r;
}

/** 确保工作区密钥已加载且未过期，返回"活"的脱敏函数。不要在 tx() 体内调用。 */
export async function workspaceRedactor(workspaceId: string): Promise<Redactor> {
  const e = cache.get(workspaceId);
  if (!e || e.stale || Date.now() - e.loadedAt > TTL_MS) {
    try {
      await reload(workspaceId);
    } catch (err) {
      // 读密钥失败不能让运行或接口失败：退回已有条目或纯模式
      console.warn(
        "[redact] 加载工作区密钥失败：" + (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  return liveRedactor(workspaceId);
}

/**
 * 密钥可能已变更：标记失效并在事务上下文之外后台重载。可以在事务体里调用（只做
 * fire-and-forget，不 await 任何数据库调用）：这时重载推迟到事务落定之后（afterTx），
 * 不会读到提交前的旧值。省略 workspaceId
 * 表示所有已缓存的工作区。
 */
/** 来源空间 → 沿用它的模型的空间（collectWorkspaceSecrets 加载时记下；只用来连带刷新，多记不会漏遮） */
const inheritors = new Map<string, Set<string>>();

export function invalidateWorkspaceSecrets(workspaceId?: string): void {
  const ids = workspaceId ? [workspaceId, ...(inheritors.get(workspaceId) ?? [])] : [...cache.keys()];
  for (const id of ids) {
    const e = cache.get(id);
    if (!e) continue;
    e.stale = true;
    // 在事务体里失效时等事务落定再重载：否则 pg 的后台重载读到提交前的旧值，又把 stale 清掉，
    // 新密钥要等 TTL（60 秒）才会被遮住
    afterTx(() =>
      outsideTx(() => {
        // 事务进行中别处触发的重载可能已把 stale 清掉（读到的是旧值）：落定后再标一次，下一次 workspaceRedactor() 一定重读
        const cur = cache.get(id);
        if (cur) cur.stale = true;
        reload(id).catch((err) =>
          console.warn(
            "[redact] 重载工作区密钥失败：" + (err instanceof Error ? err.message : String(err)),
          ),
        );
      }),
    );
  }
}

/** 测试用：清空缓存。 */
export function resetRedactCache(): void {
  cache.clear();
  generation.clear();
}
