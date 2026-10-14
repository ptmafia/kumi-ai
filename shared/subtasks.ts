/**
 * 临时子 Agent（run_subtasks，设计 docs/superpowers/specs/2026-10-15-temp-subagents-design.md）：Kumi 把一件事拆成 2–N 件相互独立的子任务，
 * 系统为每件临时建一个子 conversation 并行去做，全部回来后交给 Kumi 汇总。这里是前后端共用的常量、类型、能力黑名单与意图判断（纯函数）。
 *
 *   - 能力：子任务只拿到它声明的工具，且必须是 Kumi 这次运行当时可用的；SUBTASK_DENIED 里的一律不给——编排（再派子任务、委派、
 *     进入 / 结束搭建、任务标题）、和用户打交道（提问、卡片）、交付（保存 / 发布本体与应用、建自动化 / 规则、写记忆、产出资产）只由 Kumi 主运行做。
 *     写操作（本体动作、系统集成的写动作、MCP 写工具…）照常经确认卡，确认卡写明来自哪个子任务。
 *   - 上限：一次最多 SUBTASK_LIMITS.maxTasks 件；同时做几件按「Kumi 助手 → 权限与执行 → 运行上限」的并行子任务数（默认 4，1 = 不并行）；
 *     每件的轮数 / 时长上限与一次调用的总 tokens 预算见 subtaskLimits()（服务端可用环境变量调）。
 */

/** 工具名 */
export const SUBTASK_TOOL = "run_subtasks";
/** 子任务在界面上的伪步骤工具名（工作卡片里「同时做 N 件事」下面的每一行） */
export const SUBTASK_STEP_TOOL = "subtask";

/** 并行子任务数的设置范围（1 = 不并行：不给 run_subtasks） */
export const SUBTASK_PARALLEL = { min: 1, max: 8, default: 4 } as const;

export type SubtaskLimits = {
  /** 一次最多几件 */
  maxTasks: number;
  /** 每件最多几轮（到了先收尾给总结） */
  maxTurns: number;
  /** 每件最长多少秒（不算等人确认的时间；到了先收尾给总结） */
  timeoutSeconds: number;
  /** 一次调用全部子任务合计最多用多少 tokens（输入 + 输出 + 缓存写入，不算缓存命中） */
  tokenBudget: number;
};

const envInt = (env: Record<string, string | undefined> | undefined, key: string, def: number, min: number, max: number): number => {
  const n = Number(env?.[key]);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, Math.round(n))) : def;
};

/** 上限（服务端传 process.env；前端不需要） */
export function subtaskLimits(env?: Record<string, string | undefined>): SubtaskLimits {
  return {
    maxTasks: envInt(env, "KUMI_SUBTASK_MAX_TASKS", 6, 2, 12),
    maxTurns: envInt(env, "KUMI_SUBTASK_MAX_TURNS", 16, 2, 60),
    timeoutSeconds: envInt(env, "KUMI_SUBTASK_TIMEOUT_SECONDS", 300, 30, 3600),
    tokenBudget: envInt(env, "KUMI_SUBTASK_TOKEN_BUDGET", 1_200_000, 10_000, 20_000_000),
  };
}

/**
 * 子任务拿不到的工具：编排、和用户打交道、交付动作。按名字认（还有 start_ / end_build、publish_ / save_ 前缀兜底）。
 * 读取类（describe_ontology、compute_metric、sample_source、preview_metric…）、本体动作 onto_*、集成 int_*、MCP、HTTP 工具照常可以给。
 */
export const SUBTASK_DENIED: ReadonlySet<string> = new Set([
  // 编排
  SUBTASK_TOOL,
  "call_agent",
  "start_build",
  "end_build",
  "set_task_title",
  "load_mcp_tools",
  "enable_mcp_tools",
  "enable_ontology_action",
  // 和用户打交道（子任务看不到用户）
  "ask_user",
  "show_card",
  "start_review",
  // 交付（保存 / 发布 / 建东西只由 Kumi 主运行做；子任务交回草稿与分析结果）
  "publish_app",
  "publish_ontology",
  "save_ontology",
  "create_scenario",
  "propose_ontology_changes",
  "update_build_progress",
  "save_benchmark_questions",
  "import_objects",
  "save_agent",
  "submit_agent_draft",
  "save_integration",
  "save_mcp",
  "create_skill",
  "create_automation",
  "update_automation",
  "create_rule",
  "update_rule",
  "pause_rule",
  "remember",
  "update_memory",
  "forget_memory",
  "create_artifact",
  "save_asset",
  "table_insert",
  "table_update",
  "open_app_project",
  "preview_app",
  // 沙箱里改文件：几个子任务共用一个执行环境，写同一个目录会互相覆盖
  "write",
  "edit",
]);

/** 子任务标题：去空白、截到 40 字，同名的依次加「 2」「 3」（服务端计划与界面同一套，界面按标题认转发来的步骤） */
export function subtaskTitles(raw: readonly unknown[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((x, i) => {
    // i18n-ignore：兜底标题与服务端计划同一个写法（给模型与运行记录）
    const base = String(x ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || `子任务 ${i + 1}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  });
}

/** 这个工具能不能给子任务 */
export const subtaskToolAllowed = (name: string): boolean => !SUBTASK_DENIED.has(name) && !/^(publish|save|start|end)_/.test(name);

/** 一件子任务的状态：completed 做完 · failed 没做成 · cancelled 停止了 · skipped 没有开始（预算用完 / 没有空闲名额 / 父运行已停） */
export type SubtaskStatus = "running" | "queued" | "completed" | "failed" | "cancelled" | "skipped";

/** 一件子任务（工具结果 details.subtasks 的一项；界面按它画「同时做 N 件事」下面的每一行） */
export type SubtaskInfo = {
  index: number;
  title: string;
  goal: string;
  status: SubtaskStatus;
  /** 子运行号（开始了才有）：界面按它把子运行的步骤挂上来 */
  runId?: string;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  /** 给了它哪些工具 / 声明了但这次用不了（不在 Kumi 当前可用工具里、或交付类不给子任务）的工具 */
  tools: string[];
  denied?: string[];
  /** 没做成 / 没开始的原因（给人看的一句） */
  error?: string;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; credits: number };
};

/** run_subtasks 的结果 details */
export type SubtaskDetails = {
  subtasks: SubtaskInfo[];
  /** 同时做几件（并行上限、空闲名额取小的） */
  parallel: number;
  /** 一次调用的 tokens 预算与用掉的 */
  budget: { tokens: number; used: number };
  /** 降级说明：serial = 名额不够，按顺序做；budget = 预算用完，后面的没开始；busy = 没有空闲名额，一件都没开始 */
  degraded?: "serial" | "budget" | "busy";
};

export const isSubtaskDetails = (v: unknown): v is SubtaskDetails => !!v && typeof v === "object" && Array.isArray((v as { subtasks?: unknown }).subtasks);

// ---------------------------------------------------------------- 什么时候用（意图，三语）

// i18n-ignore：按用户的话认意图（三语）
/** 分配的说法：分别 / 各自 / each / respectively / それぞれ */
const EACH = /(分别|各自|逐个|逐一|一个一个|每个(平台|渠道|模块|来源|业务|市场|店铺|账户|品类)|各(平台|渠道|模块|来源|市场|店铺)|\beach\b|\brespectively\b|\bseparately\b|\bone by one\b|\bper (platform|channel|source|module|market|store)\b|\bfor every\b|それぞれ|別々に|個別に|ごとに|一つずつ)/i;
// i18n-ignore：同上
/** 每件都要做好几步的活：分析、复盘、诊断、取样、核对、起草… */
const HEAVY = /(分析|复盘|诊断|调研|取样|采样|核对|对账|起草|梳理|评估|拆解|排查|试算|画像|盘点|研究|\banaly[sz]e|\banalysis|\breview|\bdiagnos|\baudit|\binvestigat|\bsample|\bprofile|\bdraft|\breconcile|\bbreak ?down|\bevaluate|\bdeep[- ]?dive|\bassess|\brecap|分析|振り返|診断|調査|サンプル|下書き|起草|照合|突き合わせ|評価|洗い出|棚卸し)/i;
// i18n-ignore：同上
/** 只是问几个数（「分别是多少」）：一次取数就够，不拆 */
const JUST_NUMBERS = /(分别是多少|各是多少|分别多少|各多少|\bhow (much|many)\b[^.?!]{0,40}\beach\b|\beach\b[^.?!]{0,20}\bhow (much|many)\b|それぞれいくら|それぞれ何)/i;
// i18n-ignore：同上
const PLATFORMS = /(Meta|Facebook|Instagram|Google(?: Ads)?|GA4|Shopify|TikTok|抖音|小红书|快手|微信|天猫|淘宝|京东|拼多多|Amazon|亚马逊|LINE|Yahoo|YouTube|Klaviyo|HubSpot|Salesforce|Criteo|Pinterest|Snapchat|Bing|Microsoft Ads|楽天|Rakuten)/gi;
// i18n-ignore：同上
/** 「三个模块 / 3 个渠道 / three platforms / 3つの媒体」 */
const COUNTED = /(([2-9两二三四五六七八九])\s*(个|家|条)?\s*(平台|渠道|模块|来源|业务|市场|店铺|账户|品类|部分)|\b(two|three|four|five|six|2|3|4|5|6)\s+(platforms|channels|modules|sources|markets|stores|accounts|areas)\b|([2-9二三四五六])\s*(つ|個)の?\s*(媒体|チャネル|モジュール|プラットフォーム|ソース|市場))/i;

export type SubtaskIntent = { parts: string[] };

/** 列举出来的几项（平台名；没有平台名时按「、，,/和与及 and & と や」拆的短项） */
function enumerated(text: string): string[] {
  const named = [...new Set((text.match(PLATFORMS) ?? []).map((x) => x.trim()))];
  if (named.length >= 2) return named;
  const m = text.match(/([^\s、，,。？?！!]{1,12}(?:\s*[、，,/]\s*[^\s、，,。？?！!]{1,12}){1,}\s*(?:和|与|及|以及|还有|、|and|&|と|や)\s*[^\s、，,。？?！!]{1,12})/i);
  if (!m) return named;
  // 末项常带着后文（「门店三个模块分别起草…」）：在数量词、「分别 / 各自 / 的」处截断
  // 首项前的动词（「把 / 帮我 / 对」）去掉；末项常带着后文（「门店三个模块分别起草…」）：在数量词、「分别 / 各自 / 的」处截断，截断后就不再往后取
  const out: string[] = [];
  for (const [k, raw] of m[1].split(/\s*(?:[、，,/]|和|与|及|以及|还有|\band\b|&|と|や)\s*/i).entries()) {
    const head = k === 0 ? raw.replace(/^(帮我把|帮我|请把|把|将|对|给)/, "") : raw;
    const item = head.replace(/([两二三四五六七八九\d]+\s*(个|家|条|つ|個)|分别|各自|それぞれ|的|の).*$/, "").trim();
    if (item && item.length <= 12) out.push(item);
    if (item !== head.trim()) break;
  }
  return out;
}

/**
 * 这句话适不适合拆成几件同时做：要有「分别 / each / それぞれ」这类分配说法、每件都是要做好几步的活（分析、复盘、取样、起草…），
 * 而且列出了两项以上（平台、模块…）或说了「三个渠道」。只是问几个数（「Meta 和 Google 上周花费分别是多少」）不算——一次取数按维度分组就够。
 */
export function subtaskIntent(text: string): SubtaskIntent | null {
  const t = String(text ?? "").slice(0, 1200);
  if (!t.trim() || !EACH.test(t) || !HEAVY.test(t) || JUST_NUMBERS.test(t)) return null;
  const parts = enumerated(t);
  if (parts.length >= 2) return { parts: parts.slice(0, 8) };
  return COUNTED.test(t) ? { parts: [] } : null;
}

/** 给模型的一句提示（服务端加在这条消息前，server/engine/intent-hints.ts） */
export function subtaskIntentHint(intent: SubtaskIntent): string {
  const which = intent.parts.length ? `（${intent.parts.map((p) => `「${p}」`).join("、")}）` : "";
  // i18n-ignore：给模型看的提示
  return `这一条可以拆成几件相互独立的事${which}。先看每件要做多少：每件只是一两次取数（按平台分组算、或在同一轮里一起调用几个 compute_metric 就能拿全）时，自己在一轮里并行取数更快，不要拆；每件都要多轮往下做（逐个找原因、取样再核对、起草再试算）时，用 run_subtasks 同时做（每件一句写全的目标：时间范围、口径、要算哪几个指标、要交回什么；只给它要的工具），全部回来后由你汇总成一个回答；保存、发布、确认卡、提问都由你来做。`;
}
