/**
 * 审批卡的人话摘要（K-07）：内置工具（沙箱命令、读写文件、技能脚本、保存系统集成、发布应用…）和系统集成动作
 * 用一句话说清「要做什么」，原始参数留给卡片上的「查看详情」。
 * 长命令 / 源码放进 code：等宽、可滚动，超过 CODE_FOLD_LINES 行或很长时默认折叠。
 * 不认识的工具返回 null：审批卡照旧显示参数键值表。
 */
import { standardReadOnlyPlatform } from "../../../shared/connect-first.ts";
import { publishCardSummary } from "@/features/abtests/PublishCard";
import type { AbPublishPlan } from "../../../shared/abtests/publish.ts";
import type { AbStopPlan, AbTrafficPlan } from "../../../shared/abtests/report.ts";
import { stopCardSummary, trafficCardSummary } from "@/features/abtests/RunningCards";
import { deleteCardSummary, keepCardSummary, promoteCardSummary } from "@/features/abtests/PromoteCard";
import { publishCardSummary as onsitePublishSummary } from "@/features/onsite/PublishCard";
import { updateCardSummary as onsiteUpdateSummary } from "@/features/onsite/UpdateCard";
import { stopCardSummary as onsiteStopSummary } from "@/features/onsite/StopCard";
import { actionCardSummary as onsiteActionSummary } from "@/features/onsite/ActionCard";
import type { OnsitePlan } from "../../../shared/onsite/publish.ts";
import type { AbDeletePlan, AbKeepPlan, AbPromotePlan } from "../../../shared/abtests/promote.ts";
import { modulePublishSummary, type ModulePublishPreviewData } from "@/features/modules/ModulePublishPreview";
import { type IntegrationAction, type IntegrationConfig, type Resource } from "../../../shared/types";
import { batchVerb } from "../cards/bodies/ontologyActionModel";
import type { AgentSavePreviewData, AppPublishPreviewData, BenchmarkSavePreviewData, OntologyActionPreviewData, OntologyEnableActionData, PreviewView } from "../../../shared/cards/types";
import { hasUsers, type IntegrationActionBrief, type IntegrationActionField, type IntegrationActionUsers, type IntegrationSavePreviewData } from "../../../shared/integration-diff";
import { msg } from "../../../shared/i18n/index.ts";
import { joinList, locale, t } from "@/lib/i18n";
import type { OntologyChangesData } from "../../../shared/ontology/changes";
import { appliesOnConfirm } from "../cards/bodies/ontologyChangesModel";
import { automationSummary } from "../automations/cardSummary";
import { uiConfigSummary } from "../ui-config/model";
import { learnSummary } from "../learn/summary";
import { coreDisplayName, isDefaultCoreName } from "../../../shared/ontology/core-titles.ts";

/** label：代码块的无障碍名；toggle：折叠时展开按钮上的字（「查看内容（120 行）」） */
export type ApprovalCode = { label: string; toggle: string; text: string; lines: number; collapsed: boolean; /** 文字（不是代码）：换行显示 */ prose?: boolean };
/** subject：动作作用的对象（一行，写在确认卡标题下面、预览之前；有预览面板时也显示） */
/** confirm：确认按钮的字（不写 =「允许执行」），例如本体变更全部直接生效时「保存并生效」；
 *  warnings：要明显提醒的（确认卡上的警示框），例如要删除的系统集成动作还在被使用 */
/** confirm：主按钮文案（默认「允许执行」）；confirmEdited：改过参数后的主按钮（默认「修改后执行」） */
export type ApprovalSummary = {
  title: string;
  facts: string[];
  code: ApprovalCode[];
  subject?: string;
  confirm?: string;
  confirmEdited?: string;
  warnings?: string[];
  /** 不能确认的原因（例如自动规则试跑没能完成）：确认按钮禁用，旁边写原因；只能拒绝 */
  blocked?: string;
  /** 拒绝按钮的字（不写 =「拒绝」；学一下是「不用」） */
  deny?: string;
  /** 主按钮随参数变的字（学一下：勾掉几条，「记下这 N 条」跟着变）；返回 null = 现在不能确认（一条都没勾），写 blockedFor */
  confirmFor?: (args: Record<string, unknown>) => string | null;
  /** confirmFor 返回 null 时旁边写的原因 */
  blockedFor?: string;
  /** confirmFor 返回 null 时主按钮（不能点）上的字 */
  confirmEmpty?: string;
  /** 预览面板里直接改参数（勾选框），不出「直接改」开关 */
  inlineEdit?: boolean;
};

/** 超过这么多行（或字符）的代码块默认折叠 */
const CODE_FOLD_LINES = 8;
const CODE_FOLD_CHARS = 600;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const lineCount = (s: string) => (s ? s.replace(/\n$/, "").split("\n").length : 0);
const linesText = (n: number) => (n === 1 ? t("lines::1 行") : t("lines::{n} 行", { n }));

const CODE_TEXT = {
  command: () => ({ label: t("命令"), toggle: (lines: string) => t("查看命令（{lines}）", { lines }) }),
  content: () => ({ label: t("文件内容"), toggle: (lines: string) => t("查看内容（{lines}）", { lines }) }),
  diff: () => ({ label: t("修改内容"), toggle: (lines: string) => t("查看修改（{lines}）", { lines }) }),
  instructions: () => ({ label: t("指令"), toggle: (lines: string) => t("查看指令（{lines}）", { lines }) }),
};

function code(kind: keyof typeof CODE_TEXT, text: string): ApprovalCode {
  const lines = lineCount(text);
  const c = CODE_TEXT[kind]();
  return { label: c.label, toggle: c.toggle(linesText(lines)), text, lines, collapsed: lines > CODE_FOLD_LINES || text.length > CODE_FOLD_CHARS, ...(kind === "instructions" ? { prose: true } : {}) };
}

function valueText(v: unknown): string {
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

/** 参数逐个写成「标签：值」：标签优先用 schema 里的 description / title，没有才用键名 */
function argFacts(args: unknown, schema?: Record<string, any>): string[] {
  if (!isObj(args)) return [];
  const props = isObj(schema?.properties) ? (schema!.properties as Record<string, any>) : {};
  return Object.entries(args).map(([k, v]) => {
    const p = isObj(props[k]) ? props[k] : {};
    const label = str(p.title) || str(p.description) || k;
    return t("{label}：{value}", { label, value: valueText(v) });
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function authFact(auth: unknown, scope: unknown, secretHeaders?: unknown): string {
  const type = isObj(auth) ? str(auth.type) : "";
  if (type === "none") return Array.isArray(secretHeaders) && secretHeaders.length ? "" : t("不需要凭据");
  if (type === "oauth2" && isObj(auth) && isObj(auth.oauth) && auth.oauth.grantType === "client_credentials") return t("工作空间共用一组 Client ID 与 Client Secret（所有者填写），访问令牌自动获取");
  if (type === "oauth2") return scope === "user" ? t("每个人用自己的账号授权") : t("工作空间共用一个授权账号（所有者授权）");
  if (!type) return "";
  return scope === "user" ? t("每个人填自己的凭据") : t("工作空间共用一份凭据（所有者填写）");
}

/** 额外密钥请求头：只列名字（值由用户在界面里填） */
function secretHeadersFact(list: unknown): string {
  const names = Array.isArray(list) ? list.map((h) => (isObj(h) ? str(h.name) : "")).filter(Boolean) : [];
  return names.length ? t("另需填写请求头：{list}", { list: joinList(names) }) : "";
}

const actionText = (a: Pick<Partial<IntegrationAction>, "title" | "name" | "effect">) =>
  t("{title}（{effect}）", { title: str(a.title) || str(a.name), effect: a.effect === "write" ? t("会修改数据") : t("只读") });

/** 系统集成动作改了哪一项（save_integration 确认卡「修改动作：读取广告数据（改了地址、参数）」） */
const ACTION_FIELD_LABEL: Record<IntegrationActionField, string> = {
  title: msg("名称"),
  description: msg("说明"),
  method: msg("请求方式"),
  path: msg("field::地址"),
  input: msg("参数"),
  query: msg("查询参数"),
  effect: msg("读写"),
  approval: msg("确认要求"),
  preview: msg("预览"),
};

type Integration = Resource<IntegrationConfig>;
const integrationsOf = (resources: Resource[]) => resources.filter((r): r is Integration => r.kind === "integration");

function findIntegration(resources: Resource[], idOrSlug: string): Integration | undefined {
  return integrationsOf(resources).find((r) => r.id === idOrSlug || r.data?.slug === idOrSlug);
}

const BUILTIN: Record<string, (a: Record<string, unknown>, resources: Resource[], preview?: PreviewView) => ApprovalSummary> = {
  // 评审单的样子在预览里（ReviewPreview），原始参数收进「查看详情」
  start_review: () => ({ title: t("请同事评审这张卡片，确认后会通知评审人"), facts: [], code: [] }),
  // 上传导入（server/ontology/import-tools.ts）：对应关系、计数、同意书在预览面板（ImportApprovalNotes）里
  import_objects: (_a, _r, preview) => {
    const d = isObj(preview?.data?.ontologyImport) ? (preview!.data.ontologyImport as { type?: string; file?: string }) : null;
    return { title: d?.type ? t("导入数据到「{type}」", { type: d.type }) : t("导入数据"), facts: [], code: [] };
  },
  // 本体变更清单（server/ontology/change-tools.ts）：分组、前后对比、依据在预览面板（OntologyChangesView）里
  save_ontology: (a, _r, preview) => ontologyChangesSummary(preview, "save", a),
  propose_ontology_changes: (a, _r, preview) => ontologyChangesSummary(preview, "propose", a),
  create_scenario: (a) => ({
    title: t("新建场景本体「{name}」", { name: str(a.name) }),
    facts: [str(a.description), Array.isArray(a.uses) && a.uses.length ? t("引用公共本体的 {n} 个类型", { n: a.uses.length }) : "", t("所有者是你，建好后是草稿")].filter(Boolean),
    code: [],
  }),
  // 记忆写入（安全复审 H）：团队记忆、或这次对话读到过外部内容后才会要确认；写明记下什么 / 改成什么 / 停用哪条
  remember: (a) => ({ title: t("保存一条记忆"), facts: [str(a.title) && t("标题：{title}", { title: str(a.title) }), str(a.content) && t("内容：{content}", { content: str(a.content) })].filter(Boolean), code: [] }),
  update_memory: (a) => ({ title: t("修改一条记忆"), facts: [str(a.title) && t("新标题：{title}", { title: str(a.title) }), str(a.content) && t("改成：{content}", { content: str(a.content) })].filter(Boolean), code: [] }),
  forget_memory: () => ({ title: t("停用一条记忆（之后不再用到它）"), facts: [], code: [] }),
  bash: (a) => {
    const cmd = str(a.command);
    // 主行写人话，命令本身在「查看详情」的参数里（UX 审查 #24）
    if (!cmd.includes("\n")) return { title: t("在执行环境里执行一条命令"), facts: [], code: [] };
    return { title: t("在执行环境里执行一段命令（{lines}）", { lines: linesText(lineCount(cmd)) }), facts: [], code: [] };
  },
  write: (a) => {
    const content = typeof a.content === "string" ? a.content : "";
    return {
      title: t("写入文件 {path}（{lines}）", { path: str(a.path), lines: linesText(lineCount(content)) }),
      facts: [],
      code: [code("content", content)],
    };
  },
  edit: (a) => {
    const edits = Array.isArray(a.edits) ? (a.edits as unknown[]).filter(isObj) : [];
    const diff = edits
      .map((e) => [
        ...String(e.oldText ?? "").split("\n").map((l) => `- ${l}`),
        ...String(e.newText ?? "").split("\n").map((l) => `+ ${l}`),
      ].join("\n"))
      .join("\n\n");
    const n = edits.length;
    return {
      title: n === 1 ? t("编辑文件 {path}（1 处修改）", { path: str(a.path) }) : t("编辑文件 {path}（{n} 处修改）", { path: str(a.path), n }),
      facts: [],
      code: diff ? [code("diff", diff)] : [],
    };
  },
  run_skill_script: (a) => {
    const args = Array.isArray(a.arguments) ? (a.arguments as unknown[]).map(String) : [];
    return {
      title: t("执行技能「{name}」的脚本 {path}", { name: str(a.name), path: str(a.path) }),
      facts: args.length ? [t("参数：{args}", { args: args.join(" ") })] : [],
      code: [],
    };
  },
  create_skill: (a) => {
    const dir = str(a.source_dir).replace(/\/+$/, "");
    const files = Array.isArray(a.files) ? (a.files as unknown[]).filter(isObj) : [];
    const skillMd = files.find((f) => str(f.path) === "SKILL.md");
    const nameFromMd = skillMd ? /^name:\s*(.+)$/m.exec(String(skillMd.content ?? ""))?.[1]?.trim() : undefined;
    const name = dir ? dir.slice(dir.lastIndexOf("/") + 1) : (nameFromMd ?? "");
    const facts: string[] = [];
    if (files.length) facts.push(files.length === 1 ? t("1 个文件") : t("{n} 个文件", { n: files.length }));
    if (a.replace_existing === true) facts.push(t("覆盖同名技能（保留版本历史）"));
    return { title: name ? t("新建技能「{name}」", { name }) : t("新建技能"), facts, code: [] };
  },
  // 新建 Agent（server/engine/agent-build-tools.ts）：服务端预览 agent_save 把引用换成了名字、确认方式按工作空间上限收紧过
  save_agent: (a, _resources, preview) => agentSaveSummary(a, preview),
  // 接入 MCP（server/engine/mcp-build-tools.ts）：地址与授权方式；启用哪些工具
  save_mcp: (a, resources) => {
    const name = str(a.name);
    const id = str(a.id);
    const update = !!id && resources.some((r) => r.kind === "mcp" && r.id === id);
    // 没带 id、同一地址已有连接：服务端更新那个连接、名字不变（mcp-build-tools.ts save_mcp），卡上照实写
    const url = str(a.url).trim();
    const sameUrl = !id && url ? resources.find((r) => r.kind === "mcp" && String(r.data?.url ?? "").trim() === url) : undefined;
    const auth = str(a.auth);
    const authText = auth === "oauth" ? t("OAuth 登录授权") : auth === "bearer" ? t("密钥（之后在 MCP 连接页面填）") : t("不需要");
    const title = sameUrl ? t("更新已有 MCP 连接「{name}」（同一地址，不新建、不改名）", { name: sameUrl.name }) : update ? t("更新 MCP 连接「{name}」", { name }) : t("新建 MCP 连接「{name}」", { name });
    return { title, facts: [t("地址：{url}", { url: str(a.url) }), t("授权方式：{auth}", { auth: authText }), str(a.description)].filter(Boolean), code: [] };
  },
  enable_mcp_tools: (a, resources) => {
    const tools = Array.isArray(a.tools) ? (a.tools as unknown[]).map(String) : [];
    const name = resources.find((r) => r.kind === "mcp" && r.id === str(a.id))?.name ?? "MCP";
    // 0 个是「全部关掉」（稳定性反馈 M26：以前写「启用 0 个工具」）
    if (!tools.length) return { title: t("关掉「{name}」里的全部工具", { name }), facts: [], code: [] };
    return { title: tools.length === 1 ? t("在「{name}」里启用 1 个工具", { name }) : t("在「{name}」里启用 {n} 个工具", { name, n: tools.length }), facts: [joinList(tools)], code: [] };
  },
  save_integration: (a, _resources, preview) => {
    const actions = Array.isArray(a.actions) ? (a.actions as unknown[]).filter(isObj) : [];
    const name = str(a.name) || str(a.slug);
    const n = actions.length;
    // 服务端的预览（server/integrations/save-preview.ts）：新建还是更新哪个已有集成、动作改了什么、被删的动作谁在用
    const p = preview?.component === "integration_save" ? (preview.data as unknown as IntegrationSavePreviewData) : null;
    const update = p ? p.mode === "update" : !!str(a.id);
    const current = p?.current?.name || name;
    const title = update
      ? t("更新已有集成「{name}」", { name: current })
      : n === 1
        ? t("新建集成「{name}」：1 个动作", { name })
        : t("新建集成「{name}」：{n} 个动作", { name, n });
    const host = hostOf(str(a.baseUrl));
    const list = (xs: IntegrationActionBrief[]) => joinList(xs.map((x) => actionText(x)));
    const actionFacts = !update || !p
      ? [n ? t("动作：{list}", { list: joinList(actions.map((x) => actionText(x as Partial<IntegrationAction>))) }) : ""]
      : [
          p.added.length ? t("新增动作：{list}", { list: list(p.added) }) : "",
          p.removed.length ? t("删除动作：{list}", { list: list(p.removed) }) : "",
          p.renamed.length ? t("改了动作名：{list}", { list: joinList(p.renamed.map((r) => t("「{from}」→「{to}」", { from: r.from.name, to: r.to.name }))) }) : "",
          p.changed.length ? t("修改动作：{list}", { list: joinList(p.changed.map((c) => t("{title}（改了{fields}）", { title: c.title, fields: joinList(c.fields.map((f) => t(ACTION_FIELD_LABEL[f]))) }))) }) : "",
          !p.added.length && !p.removed.length && !p.renamed.length && !p.changed.length ? t("动作没有变化") : p.unchanged ? t("其余 {n} 个动作不变", { n: p.unchanged }) : "",
        ];
    const facts = [
      update && p?.current && p.name !== p.current.name ? t("改名为「{name}」", { name: p.name }) : "",
      host && t("连接到 {host}", { host }),
      authFact(a.auth, a.credentialScope, a.secretHeaders),
      secretHeadersFact(a.secretHeaders),
      ...actionFacts,
      update
        ? p?.current?.status === "ready"
          ? t("这个集成已发布：保存后用它的 Agent 和应用马上按新的定义调用")
          : ""
        : // 按标准建的只读集成（先接后答）：填好凭据、试调用通过就自动发布，不用再点「发布」（r12）
          standardReadOnlyPlatform((a.actions ?? []) as never)
          ? t("按标准建的只读集成：填好凭据、试调用通过后会自动发布，Kumi 马上就能用")
          : t("新建的集成是草稿：要在集成详情里点「发布」后 Agent 和应用才能用"),
    ].filter(Boolean);
    // 被删除 / 改名的动作还有人在用：明显提醒（确认卡上的警示框）
    const who = (u: IntegrationActionUsers) =>
      joinList([...u.agents.map((x) => t("Agent「{name}」", { name: x })), ...u.apps.map((x) => t("应用「{name}」", { name: x })), ...u.ontologies.map((x) => t("本体「{name}」的数据来源", { name: x }))]);
    const warnings = p
      ? [
          ...p.removed.filter((r) => hasUsers(r.users)).map((r) => t("要删除的动作「{action}」还在被使用：{who}。删掉后它们调用这个动作会失败。", { action: r.title, who: who(r.users!) })),
          ...p.renamed.filter((r) => hasUsers(r.users)).map((r) => t("动作「{from}」改名为「{to}」：{who}还在用旧名字，改名后会找不到它。", { from: r.from.name, to: r.to.name, who: who(r.users!) })),
        ]
      : [];
    return { title, facts, code: [], ...(warnings.length ? { warnings } : {}) };
  },
  test_integration: (a, resources) => {
    const r = findIntegration(resources, str(a.id));
    const action = r?.data?.actions?.find((x) => x.name === a.action);
    return {
      title: t("试调用「{name}」的动作「{action}」", { name: r?.name ?? str(a.id), action: action?.title || str(a.action) }),
      facts: argFacts(a.input, action?.input),
      code: [],
    };
  },
  // 给 Agent 打开本体动作（server/ontology/action-tools.ts）：「给『投放分析』打开『暂停广告活动』」
  enable_ontology_action: (a, _resources, preview) => {
    const p = preview?.component === "ontology_enable_action" ? (preview.data as Partial<OntologyEnableActionData>) : null;
    const action = str(p?.actionTitle) || str(a.action);
    return { title: p?.agentName ? t("给「{agent}」打开「{action}」", { agent: str(p.agentName), action }) : t("打开本体动作「{action}」", { action }), facts: [t("确认后这个 Agent 就能用它")], code: [], confirm: t("允许使用") };
  },
  // 自动规则（server/ontology/rule-tools.ts，P1 N7）：句子、试跑、现在符合的在预览面板（OntologyRuleView）里
  create_rule: (a, _r, preview) => ruleSummary(preview, a, "create"),
  update_rule: (a, _r, preview) => ruleSummary(preview, a, "update"),
  pause_rule: (a, _r, preview) => ruleSummary(preview, a, a.resume === true ? "resume" : "pause"),
  // 按时间的自动化（server/automations/tools.ts）：时间、每次做什么、发给谁在预览面板（AutomationCardView）里
  // 外部信号（server/ontology/signals/tools.ts）：会访问哪些外部来源、地区、关键词、每天几点采集
  setup_external_signals: (a, _r, preview) => externalSignalsSummary(preview, a, "setup"),
  collect_external_signals: (a, _r, preview) => externalSignalsSummary(preview, a, "collect"),
  create_automation: (a, _r, preview) => automationSummary(preview, a, "create"),
  update_automation: (a, _r, preview) => automationSummary(preview, a, "update"),
  // 改界面（server/ui-config/tool.ts）：前后对比在预览面板（UiConfigCardView）里；标题写改谁的、主按钮「应用」
  update_ui_config: (a, _r, preview) => uiConfigSummary(preview, a),
  // 学一下（server/learn/tool.ts）：学到的 N 条在预览面板（LearnPreview）里，勾选直接改参数；主按钮「记下这 N 条」随勾选变，拒绝写「不用」
  save_learnings: (a, _r, preview) => learnSummary(preview, a),
  // 按需同步（server/ontology/sync-tools.ts）：同步什么、回填多久、条数与容量在预览面板（SyncCardView）里；主按钮「开始同步」
  // 标题与卡头的工具名相同（「同步数据到 Kumi」）就不再另起一个框重复；具体同步什么写在面板第一行
  sync_data: () => ({ title: t("同步数据到 Kumi"), facts: [], code: [], confirm: t("开始同步") }),
  save_benchmark_questions: (_a, _resources, preview) => {
    // 只有会删掉已有的题时才要确认（server/ontology/checks.ts）：写明会删掉几道、是哪几道
    const p = preview?.component === "benchmark_save" ? (preview.data as BenchmarkSavePreviewData) : null;
    if (!p) return { title: t("保存基准问题"), facts: [], code: [] };
    const facts = [
      p.added ? t("新增 {n} 道", { n: p.added }) : "",
      p.updated ? t("改 {n} 道", { n: p.updated }) : "",
      t("保存后一共 {n} 道", { n: p.total }),
      ...p.removed.slice(0, 20).map((q) => t("删掉：{question}", { question: q })),
    ].filter(Boolean);
    return { title: t("保存「{name}」的基准问题", { name: p.ontologyName }), facts, code: [], ...(p.removed.length ? { warnings: [t("会删掉 {n} 道已有的基准问题", { n: p.removed.length })] } : {}) };
  },
  // 发布 / 暂停 / 恢复表单或落地页（server/modules/tools.ts）：正文是 ModulePublishPreview，标题写名字，主按钮写动作
  module_publish: (_a, _resources, preview) => {
    const d = preview?.component === "module_publish" && isObj(preview.data) ? (preview.data as Partial<ModulePublishPreviewData>) : null;
    const s = modulePublishSummary(d);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  // 添加客户自定义域名（server/domains/tools.ts）：正文是 DomainAddPreview（主机名、档案、两条 DNS 记录、Ptengine 登记），标题写主机名，主按钮「添加」
  domain_add: (a, _resources, preview) => {
    const d = preview?.component === "domain_add" && isObj(preview.data) ? (preview.data as { unicode?: unknown }) : null;
    const host = str(d?.unicode) || str(a.host);
    // 档案在卡上直接「换一个」（inlineEdit），改了主按钮仍是「添加」
    return { title: host ? t("添加域名 {host}", { host }) : t("添加域名"), facts: [], code: [], confirm: t("添加"), confirmEdited: t("添加"), inlineEdit: true };
  },
  // 发布 A/B 测试（server/abtests/tools.ts）：正文是 PublishCard（与编辑器的发布对话框同一份），标题写测试名，主按钮「发布测试」/ 接着上次的「接着发布」
  abtest_publish: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_publish" && isObj(preview.data) ? (preview.data as Partial<AbPublishPlan>) : null;
    const s = publishCardSummary(d ? { name: d.name ?? "", resumeFrom: d.resumeFrom ?? null } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  // 放弃一次失败的 A/B 测试发布：删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿
  abtest_discard: () => ({ title: t("放弃发布 A/B 测试"), facts: [t("删掉 Ptengine 里还没对访客生效的草稿"), t("页面恢复成只有原版"), t("测试回到草稿，版本 B 与设置都留着")], code: [], confirm: t("放弃发布") }),
  // 测试中改流量 / 停止（server/abtests/tools.ts，Task 23）：正文是 TrafficCard / StopCard（与面板上的对话框同一份）
  abtest_traffic: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_traffic" && isObj(preview.data) ? (preview.data as Partial<AbTrafficPlan>) : null;
    const s = trafficCardSummary(d ? { name: d.name ?? "" } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  abtest_stop: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_stop" && isObj(preview.data) ? (preview.data as Partial<AbStopPlan>) : null;
    const s = stopCardSummary(d ? { name: d.name ?? "" } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm, tone: "danger" as const };
  },
  // A/B 测试收尾（server/abtests/tools.ts，Task 24）：正文是 PromoteCard / KeepCard / DeleteCard（与测试面板上的对话框同一份）
  abtest_promote: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_promote" && isObj(preview.data) ? (preview.data as Partial<AbPromotePlan>) : null;
    const s = promoteCardSummary(d ? { name: d.name ?? "", resumeFrom: d.resumeFrom ?? null } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  abtest_keep_original: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_keep_original" && isObj(preview.data) ? (preview.data as Partial<AbKeepPlan>) : null;
    const s = keepCardSummary(d ? { name: d.name ?? "", resumeFrom: d.resumeFrom ?? null } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  abtest_delete: (_a, _resources, preview) => {
    const d = preview?.component === "abtest_delete" && isObj(preview.data) ? (preview.data as Partial<AbDeletePlan>) : null;
    const s = deleteCardSummary(d ? { name: d.name ?? "" } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm, tone: "danger" as const };
  },
  // 站内触达（server/onsite/tools.ts，Task 29）：正文是 PublishCard / UpdateCard / StopCard（与编辑页的对话框同一份）
  onsite_publish: (_a, _resources, preview) => {
    const d = preview?.component === "onsite_publish" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsitePublishSummary(d ? { items: d.items ?? [], resumeFrom: d.resumeFrom ?? null } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  onsite_update: (_a, _resources, preview) => {
    const d = preview?.component === "onsite_update" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsiteUpdateSummary(d ? { items: d.items ?? [], resync: !!d.resync } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  onsite_stop: (_a, _resources, preview) => {
    const d = preview?.component === "onsite_stop" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsiteStopSummary(d ? { items: d.items ?? [] } : null);
    // 「记一条结论」在卡上直接勾（inlineEdit），改了主按钮仍是「停止投放」
    return { title: s.title, facts: [], code: [], confirm: s.confirm, confirmEdited: s.confirm, inlineEdit: true, tone: "danger" as const };
  },
  onsite_ab_end: (_a, _resources, preview) => {
    const d = preview?.component === "onsite_ab_end" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsiteUpdateSummary(d ? { items: d.items ?? [], resync: false, action: "end_ab", ab: d.ab } : null);
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  onsite_job: (a, _resources, preview) => {
    const d = preview?.component === "onsite_job" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsiteActionSummary({ action: d?.action ?? (a.op === "discard" ? "discard" : "retry"), items: d?.items ?? [] });
    return { title: s.title, facts: [], code: [], confirm: s.confirm, ...(s.danger ? { tone: "danger" as const } : {}) };
  },
  onsite_delete: (_a, _resources, preview) => {
    const d = preview?.component === "onsite_delete" && isObj(preview.data) ? (preview.data as Partial<OnsitePlan>) : null;
    const s = onsiteActionSummary({ action: "delete", items: d?.items ?? [] });
    return { title: s.title, facts: [], code: [], confirm: s.confirm, tone: "danger" as const };
  },
  // 改已发布落地页的代码标签（module_edit { code }，server/modules/tools.ts）：同一种确认卡（ModulePublishPreview，action code）；别的 module_edit 不用确认
  module_edit: (_a, _resources, preview) => {
    const d = preview?.component === "module_publish" && isObj(preview.data) ? (preview.data as Partial<ModulePublishPreviewData>) : null;
    const s = modulePublishSummary(d ? { ...d, action: "code" } : { action: "code" });
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  // 撤回 AI 对已发布落地页代码标签的改动（module_undo）：同一种确认卡；别的撤回不用确认
  module_undo: (_a, _resources, preview) => {
    const d = preview?.component === "module_publish" && isObj(preview.data) ? (preview.data as Partial<ModulePublishPreviewData>) : null;
    const s = modulePublishSummary(d ? { ...d, action: "code" } : { action: "code" });
    return { title: s.title, facts: [], code: [], confirm: s.confirm };
  },
  // 在会话里发布本体（server/ontology/checks.ts publish_ontology，效果图 05）：正文是发布检查（OntologyPublishPreview），主按钮「发布」
  publish_ontology: (_a, _resources, preview) => {
    const p = preview?.component === "ontology_publish" && isObj(preview.data) ? (preview.data as { name?: string; v?: number; withCore?: { name?: string; v?: number } }) : null;
    const name = str(p?.name);
    // 场景是空的、这次搭的都在公共本体里：一起发布两者（标题写明两者）
    if (name && p?.withCore) return { title: t("发布「{core}」v{coreV} 和「{name}」v{v}", { core: coreDisplayName(str(p.withCore.name), locale()), coreV: p.withCore.v ?? 1, name, v: p.v ?? 1 }), facts: [], code: [], confirm: t("发布") };
    return { title: name ? t("发布「{name}」v{v}", { name, v: p?.v ?? 1 }) : t("发布本体"), facts: [], code: [], confirm: t("发布") };
  },
  publish_app: (a, _resources, preview) => {
    const changes = str(a.changes) && t("这一版：{changes}", { changes: str(a.changes) });
    // 服务端的预览（server/engine/apps/publish-preview.ts）说清这次是新建还是更新哪个已有应用
    if (preview?.component === "app_publish") {
      const p = preview.data as AppPublishPreviewData;
      const update = p.mode === "update" && p.current;
      const facts = [
        update && p.title !== p.current!.name ? t("发布后改名为「{title}」", { title: p.title }) : "",
        update ? t("版本：v{from} → v{to}", { from: p.current!.version, to: p.version }) : "",
        update && p.owner ? t("这是{owner}的应用：作者不变，这一版记在你名下", { owner: p.owner }) : "",
        t("地址标识：{address}", { address: p.address }),
        str(a.description),
        changes,
        update ? "" : t("发布后只有你能看到，可以再分享"),
        p.sameName ? t("工作空间里已经有一个叫「{name}」的应用，发布后会有两个同名的应用", { name: p.sameName }) : "",
      ].filter(Boolean);
      return { title: update ? t("更新已有应用「{name}」", { name: p.current!.name }) : t("新建应用「{name}」", { name: p.title }), facts, code: [] };
    }
    const appId = str(a.appId);
    const facts = [str(a.description), changes, appId ? "" : t("发布后只有你能看到，可以再分享")].filter(Boolean);
    const name = str(a.title) || str(a.name);
    return { title: appId ? t("发布应用新版本") : t("发布应用「{name}」", { name }), facts, code: [] };
  },
};

function ruleSummary(preview: PreviewView | undefined, a: Record<string, unknown>, op: "create" | "update" | "pause" | "resume"): ApprovalSummary {
  const d = preview?.component === "ontology_rule" && isObj(preview.data) ? (preview.data as { title?: string; ontology?: { name?: string } }) : null;
  const title = str(d?.title) || str(a.title);
  if (op === "pause") return { title: title ? t("暂停自动规则「{title}」：到点不再检查，之后可以在本体概览里恢复", { title }) : t("暂停自动规则"), facts: [], code: [], confirm: t("暂停") };
  if (op === "resume") return { title: title ? t("恢复自动规则「{title}」", { title }) : t("恢复自动规则"), facts: [], code: [], confirm: t("automations::恢复") };
  // 试跑没能完成：不能开始运行（真实模型走查 11 严重 3）
  const blocked = isObj(preview?.data) && isObj(preview!.data.blocked) ? { blocked: t("试跑没通过，不能开始运行：拒绝后让 Kumi 先改好「条件」") } : {};
  if (op === "update") return { title: title ? t("修改自动规则「{title}」", { title }) : t("修改自动规则"), facts: [], code: [], confirm: t("保存修改"), ...blocked };
  // 预览里是存着的本体名：默认名「公共本体」（任一语言建的）按界面语言显示，用户改过的名字原样（走查 12 N13）
  const raw = str(d?.ontology?.name);
  const name = raw && coreDisplayName(raw, locale());
  return { title: name ? t("在「{name}」下建一条自动规则，确认后开始运行；以后在本体概览「管理 → 自动规则」里能停、能改", { name }) : t("建一条自动规则，确认后开始运行"), facts: [], code: [], confirm: t("开始运行"), ...blocked };
}

function ontologyChangesSummary(preview: PreviewView | undefined, kind: "save" | "propose", args: Record<string, unknown>): ApprovalSummary {
  const base = ontologyChangesSummaryBase(preview, kind, args);
  // 改公共本体、工作空间里有场景：标题先写清会影响所有场景（稳定性 S3），原来的说法放进说明
  const d = isObj(preview?.data) ? (preview!.data as Partial<OntologyChangesData>) : null;
  if (d?.layer === "core" && d.affectsScenarios) return { ...base, title: t("改公共本体（会影响所有场景）"), facts: [base.title, ...base.facts] };
  return base;
}

function ontologyChangesSummaryBase(preview: PreviewView | undefined, kind: "save" | "propose", args: Record<string, unknown>): ApprovalSummary {
  const d = isObj(preview?.data) ? (preview!.data as { ontologyName?: string }) : null;
  const name = str(d?.ontologyName);
  // 每一条都会直接生效（例如新增分群，P1 N1）：确认就是这次的评审，主按钮写「保存并生效」
  if (d && Array.isArray((d as OntologyChangesData).groups) && appliesOnConfirm(d as OntologyChangesData, args))
    return { title: name ? t("保存进本体「{name}」并直接生效（可以在概览里撤销）", { name }) : t("保存本体变更并直接生效"), facts: [], code: [], confirm: t("保存并生效"), confirmEdited: t("按修改保存并生效") };
  // 场景里改到公共本体的条目拆进公共本体（走查 12 N4）：卡尾和卡头「这些改的是公共本体」说法一致
  const split = d ? (d as OntologyChangesData).split : undefined;
  if (split?.groups.some((g) => g.items.length)) {
    const core = isDefaultCoreName(split.coreName) ? t("公共本体") : t("公共本体「{name}」", { name: split.coreName });
    const own = ((d as OntologyChangesData).groups ?? []).some((g) => g.items.length);
    if (own && name)
      return kind === "propose"
        ? { title: t("提议修改本体「{name}」和{core}（写进各自的草稿，评审后由人发布）", { name, core }), facts: [], code: [] }
        : { title: t("把这些变更分别写进本体「{name}」和{core}的草稿", { name, core }), facts: [], code: [] };
    return kind === "propose"
      ? { title: t("提议修改{core}（写进草稿，由公共本体的管理者评审和发布）", { core }), facts: [], code: [] }
      : { title: t("把这些变更写进{core}的草稿（由公共本体的管理者评审和发布）", { core }), facts: [], code: [] };
  }
  if (kind === "propose") return { title: name ? t("提议修改本体「{name}」（写进草稿，评审后由人发布）", { name }) : t("提议修改本体"), facts: [], code: [] };
  // 你能发布这个本体：确认就是评审（单一主助手 §3.3「同一张卡，不叠加」），必须评审的条目确认后记为评审通过
  if (d && (d as OntologyChangesData).confirmApproves)
    return { title: name ? t("把这些变更写进本体「{name}」的草稿；你能发布它，确认即评审通过", { name }) : t("保存本体变更；确认即评审通过"), facts: [], code: [], confirm: t("保存并通过"), confirmEdited: t("按修改保存并通过") };
  return { title: name ? t("把这些变更写进本体「{name}」的草稿", { name }) : t("保存本体变更"), facts: [], code: [] };
}

/** tool：原始工具名（approval_required.tool）；resources 用来找系统集成动作的显示名与参数说明；preview：服务端给的预览（发布应用用它写明新建还是更新） */
export function summarizeApproval(tool: string | undefined, args: unknown, resources: Resource[] = [], preview?: PreviewView): ApprovalSummary | null {
  if (!tool) return null;
  const a = isObj(args) ? args : {};
  const builtin = BUILTIN[tool];
  if (builtin) return builtin(a, resources, preview);
  // 本体动作（server/ontology/action-preview.ts）：前后对比、关联的对象、提醒在预览面板里，这里写动作名与对象（subject：标题下面一行）
  if (tool.startsWith("onto_")) {
    const o = isObj(preview?.data?.ontologyAction) ? (preview!.data.ontologyAction as Partial<OntologyActionPreviewData>) : null;
    // 批量（objects）：一张卡「暂停 13 个」；按钮写动词 + 个数，修改（取消勾选）后写「按勾选的执行」
    if (o?.batch) {
      const n = o.batch.objects.length;
      const verb = batchVerb(str(o.title), str(o.typeTitle));
      return { title: t("{action} · {n} 个{type}", { action: str(o.title) || tool.slice(5), n, type: str(o.typeTitle) }), facts: [], code: [], confirm: t("{verb} {n} 个", { verb, n }), confirmEdited: t("按勾选的执行") };
    }
    const subject = o?.object ? t("对象：{type}「{title}」", { type: str(o.typeTitle), title: str(o.object.title) }) : o?.op === "create" ? t("新建一个{type}", { type: str(o.typeTitle) }) : "";
    return { title: t("本体动作 · {name}", { name: str(o?.title) || tool.slice(5) }), facts: [], code: [], ...(subject ? { subject } : {}) };
  }
  if (tool.startsWith("int_")) {
    for (const r of integrationsOf(resources)) {
      // 工具名 int_<集成 id 后 N 位>_<动作名>：撞名时服务端会用更长的 id 后缀，所以按「id 以中间段结尾」匹配
      const action = r.data?.actions?.find((x) => {
        if (!tool.endsWith(`_${x.name}`)) return false;
        const idPart = tool.slice(4, tool.length - x.name.length - 1);
        return idPart.length >= 8 && r.id.endsWith(idPart);
      });
      if (action) return { title: `${r.name} · ${action.title || action.name}`, facts: argFacts(a, action.input), code: [] };
    }
  }
  return null;
}

const SIGNAL_SOURCE_TEXT: Record<string, () => string> = { weather: () => t("天气"), holidays: () => t("公共节假日"), news: () => t("新闻热点"), x: () => t("X 帖子") };

/** 外部信号的确认卡：做什么、会访问的外部来源（主机名）、地区、关键词、每天几点自动采集 */
function externalSignalsSummary(preview: PreviewView | undefined, a: Record<string, unknown>, mode: "setup" | "collect"): ApprovalSummary {
  const d = preview?.component === "external_signals" && isObj(preview.data) ? (preview.data as { hosts?: string[]; regions?: string[]; regionsFrom?: string; keywords?: string[]; sources?: string[]; time?: string; target?: string }) : null;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
  const sources = strs(d?.sources ?? a.sources);
  const regions = strs(d?.regions ?? a.regions);
  const keywords = strs(d?.keywords ?? a.keywords);
  const hosts = strs(d?.hosts);
  const kinds = joinList(sources.map((s) => SIGNAL_SOURCE_TEXT[s]?.() ?? s));
  const facts = [
    hosts.length ? t("会访问这些外部来源：{hosts}", { hosts: joinList(hosts) }) : "",
    regions.length ? (d?.regionsFrom === "meta" ? t("投放地区（来自 Meta 广告组的定向）：{regions}", { regions: joinList(regions) }) : t("投放地区：{regions}", { regions: joinList(regions) })) : "",
    keywords.length ? t("关键词：{keywords}", { keywords: joinList(keywords) }) : "",
    mode === "setup" ? t("公共本体里加「外部事件」，每天 {time} 自动采集一次（在「自动化」里能暂停）", { time: str(d?.time) || str(a.time) || "07:30" }) : "",
    t("只读取公开信息，不会发布或修改任何外部内容"),
  ].filter(Boolean);
  return mode === "setup"
    ? { title: kinds ? t("接入外部信号：{kinds}", { kinds }) : t("接入外部信号"), facts, code: [], confirm: t("接入") }
    : { title: kinds ? t("现在采集外部信号：{kinds}", { kinds }) : t("现在采集外部信号"), facts, code: [], confirm: t("采集") };
}

const APPROVAL_TEXT = { ask: () => t("始终询问"), sandbox: () => t("重要操作时询问"), solo: () => t("自动运行") } as const;

/** save_agent 的确认卡：新建 / 修改哪个 Agent，说明、模型、能力（按类分行）、确认方式、谁能用、是否发布；指令放进可折叠的代码块 */
function agentSaveSummary(a: Record<string, unknown>, preview?: PreviewView): ApprovalSummary {
  const p = preview?.component === "agent_save" ? (preview.data as unknown as AgentSavePreviewData) : null;
  if (!p) {
    const name = str(a.name);
    return { title: str(a.id) ? t("修改 Agent「{name}」", { name }) : t("新建 Agent「{name}」", { name }), facts: [str(a.description)].filter(Boolean), code: str(a.instructions) ? [code("instructions", str(a.instructions))] : [] };
  }
  const c = p.capabilities;
  const group = (label: string, list: string[]) => (list.length ? t("{label}：{list}", { label, list: joinList(list) }) : "");
  const caps = [
    group(t("本体"), c.ontologies),
    group(t("系统集成"), c.integrations),
    group(t("MCP 服务"), c.mcps),
    group(t("kind::技能"), c.skills),
    group(t("工具"), c.tools),
    group(t("子 Agent"), c.agents),
  ].filter(Boolean);
  const facts = [
    p.description,
    p.currentName ? t("改名为「{name}」", { name: p.name }) : "",
    p.model ? t("模型：{model}", { model: p.model }) : "",
    ...(caps.length ? caps : [t("能力：只用对话和指令，不连数据")]),
    t("确认方式：{mode}", { mode: APPROVAL_TEXT[p.approval]() }),
    p.visibility === "private" ? t("谁能用：只有我") : t("谁能用：团队都能用"),
    p.publish ? t("保存后发布：在对话里 @「{name}」就能用", { name: p.name }) : t("先存成草稿，发布后才能 @ 它"),
  ].filter(Boolean);
  const warnings = [
    p.capped ? t("要的确认方式比工作空间上限宽，会按上限「{mode}」保存", { mode: APPROVAL_TEXT[p.approval]() }) : "",
    p.sameName ? t("工作空间里已经有一个叫「{name}」的 Agent，保存后会有两个同名的", { name: p.name }) : "",
  ].filter(Boolean);
  return {
    title: p.mode === "update" ? t("修改 Agent「{name}」", { name: p.currentName ?? p.name }) : t("新建 Agent「{name}」", { name: p.name }),
    facts,
    code: p.instructions ? [code("instructions", p.instructions)] : [],
    confirm: p.publish ? t("保存并发布") : t("保存"),
    ...(warnings.length ? { warnings } : {}),
  };
}
