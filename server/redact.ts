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
//      API Key（pi_ 前缀，库里只存哈希，只能靠模式认）、查询串里的 token/key/
//      secret/password 值。
// 误伤只影响展示，不影响模型——这正是当初不修 F 的理由不再成立的原因。
//
// 与 server/runtime.ts 的 redactSecrets 的区别：那个用于错误文案，会截断到 1200
// 字符；这里不截断、保持 JSON 形状、只替换字符串叶子、不原地修改输入（输入常常是
// 模型那一侧正在用的内存消息对象）。
import { repo, outsideTx } from "./db/data-source.ts";
import { Resources, Workspaces } from "./db/entities.ts";

export const REDACTED = "[已隐藏]";
/** 已知密钥参与精确替换的最短长度：更短的值（"json"、"true"）替换了只会误伤。 */
export const MIN_SECRET_LENGTH = 8;

export type Redactor = <T>(value: T) => T;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 顺序有讲究：先 JWT（否则被 Bearer 规则吃掉一半），认证方式前缀（Bearer/Basic）
// 保留，只遮值；替换结果里的 "[已隐藏]" 不含 ASCII 字母数字，任何一条规则都不会
// 再匹配它——这保证了幂等。
const PATTERNS: Array<[RegExp, string]> = [
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, REDACTED],
  [/\b(Bearer\s+)[A-Za-z0-9_\-.~+/]{8,}=*/g, `$1${REDACTED}`],
  [/\b(Basic\s+)[A-Za-z0-9+/]{8,}={0,2}/g, `$1${REDACTED}`],
  [/\bsk-[A-Za-z0-9_\-.]{8,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  // 本应用的 API Key：store.ts createApiKey 生成 "pi_" + 32 字节 base64url（43 字符）
  [/\bpi_[A-Za-z0-9_-]{40,}/g, REDACTED],
  // 查询串参数：参数名是 token/key/secret/password/apikey，或以 _token/-key 之类结尾
  [
    /([?&](?:[A-Za-z0-9]+[_-])*(?:token|key|secret|password|passwd|apikey|api_key)=)[^&#\s"'<>]+/gi,
    `$1${REDACTED}`,
  ],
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

  const redactString = (text: string): string => {
    let out = knownRe ? text.replace(knownRe, REDACTED) : text;
    for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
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
  return walk as Redactor;
}

/** 只有模式、没有已知密钥：工作区密钥还没加载时的兜底。 */
export const patternRedactor: Redactor = makeRedactor([]);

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
 * 一个工作区里应用自己知道的全部密钥明文：资源密钥（provider API Key、HTTP 工具
 * bearer、MCP bearer；OAuth 连接存的是 JSON，取 access/refresh token 与 client
 * secret）、工作区沙箱密钥、工具与 MCP 资源 data.headers 里的字面值。
 * 异步数据库访问——不要在 tx() 体内调用。
 */
export async function collectWorkspaceSecrets(workspaceId: string): Promise<string[]> {
  // 惰性导入：store.ts 导入时会读写 DATA_DIR 下的加密主密钥，且它自己要导入本文件
  // 的失效函数；顶层导入会形成循环，也会让纯函数单元测试碰到数据目录。
  const { decrypt } = await import("./store.ts");
  const out: string[] = [];
  const rows = await repo(Resources).find({
    where: { workspaceId },
    select: { id: true, kind: true, data: true, secret: true },
  });
  const ws = await repo(Workspaces).findOne({
    where: { id: workspaceId },
    select: { id: true, secret: true },
  });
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
      if (raw.startsWith("{")) pushOAuthSecrets(raw, out);
      else out.push(raw);
    }
    if (r.kind === "tool" || r.kind === "mcp") {
      try {
        const headers = JSON.parse(r.data)?.headers;
        if (headers && typeof headers === "object")
          for (const v of Object.values(headers)) if (typeof v === "string") out.push(v);
      } catch {
        // data 不是合法 JSON：没有可取的 header
      }
    }
  }
  const sandbox = decrypted(ws?.secret);
  if (sandbox) out.push(sandbox);
  return [...new Set(out.filter((s) => s.length >= MIN_SECRET_LENGTH))];
}

// ---- 按工作区缓存 ----------------------------------------------------------
//
// 失效策略：显式失效 + 60 秒 TTL 兜底。
// - 显式失效点：store.ts 的 addResource / updateResource（含回滚、autoApprove 更新）、
//   资源删除、工作区沙箱密钥写入（api.ts 设置接口）、oauth.ts 的 patchAuth（token
//   刷新、客户端注册、授权完成都走它）。失效时保留旧脱敏函数继续用，同时在事务上下文
//   之外（outsideTx）后台重载；重载完成前的几毫秒里新密钥只靠模式兜底。
// - TTL 兜底：多实例部署（pg/mysql）时别的进程改了密钥，本进程收不到失效通知；
//   workspaceRedactor() 发现条目超过 60 秒就先重载再返回。
// - 事件回调是同步的，拿不了 await：workspaceRedactor() 返回的是"活"的函数，每次
//   调用都读缓存里的最新条目，所以运行中途刷新的 OAuth token 在重载后也会被遮住。
const TTL_MS = 60_000;
type Entry = { redact: Redactor; loadedAt: number; stale: boolean };
const cache = new Map<string, Entry>();
const generation = new Map<string, number>();

async function reload(workspaceId: string): Promise<void> {
  const gen = (generation.get(workspaceId) ?? 0) + 1;
  generation.set(workspaceId, gen);
  const secrets = await collectWorkspaceSecrets(workspaceId);
  // 并发重载时只让最后发起的那次生效，旧结果不覆盖新结果
  if (generation.get(workspaceId) !== gen) return;
  cache.set(workspaceId, { redact: makeRedactor(secrets), loadedAt: Date.now(), stale: false });
}

/** 同步版：直接用缓存里的当前条目，没有就只做模式脱敏。供同步事件回调用。 */
export function liveRedactor(workspaceId: string): Redactor {
  return ((v: any) => (cache.get(workspaceId)?.redact ?? patternRedactor)(v)) as Redactor;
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
 * fire-and-forget，不 await 任何数据库调用），但更推荐在事务提交之后调用——否则
 * 后台重载可能读到提交前的旧值（TTL 兜底会在 60 秒内纠正）。省略 workspaceId
 * 表示所有已缓存的工作区。
 */
export function invalidateWorkspaceSecrets(workspaceId?: string): void {
  const ids = workspaceId ? [workspaceId] : [...cache.keys()];
  for (const id of ids) {
    const e = cache.get(id);
    if (!e) continue;
    e.stale = true;
    outsideTx(() => {
      reload(id).catch((err) =>
        console.warn(
          "[redact] 重载工作区密钥失败：" + (err instanceof Error ? err.message : String(err)),
        ),
      );
    });
  }
}

/** 测试用：清空缓存。 */
export function resetRedactCache(): void {
  cache.clear();
  generation.clear();
}
