// 在会话里改界面（设计 docs/superpowers/specs/2026-10-24-ui-config-asset-design.md「修改流程」）：用户说出想要的界面变化（任何语言），
// Kumi 调 update_ui_config，参数是结构化的改动 + scope。不靠自然语言规则判断意图——模型声明结构，服务端按白名单校验。
// 一律出确认卡（tc.forced：Solo 与免确认名单都不放行）：卡上是侧栏 / 首页「今天」的迷你前后对比；确认后写新版本、发 ui_config_updated，
// 前端当场换界面、新项短暂高亮、底部「撤回」。只给 Kumi 自己回答的顶层对话；评估、自动化会话、API Key 没有。
import { Type, type Static } from "typebox";
import type { KumiTool, ChordContext } from "../engine/agent-types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { OntologyToolKit } from "../ontology/tools.ts";
import { CallRefused } from "../engine/approval";
import { emit } from "../runtime.ts";
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { ApiError, type Context } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { TODAY_KINDS, TODAY_KIND_LABEL } from "../../shared/today.ts";
import { applyUiChanges, diffUiConfig, LOCKED_MESSAGE, sameUiConfig, UI_NAV_KEYS, UI_PROMOTED_MAX, UiConfigError, type UiChange, type UiConfig, type UiConfigCardData, type UiConfigUpdatedEvent } from "../../shared/ui-config.ts";
import { canEditTeam, currentFor, planUndo, promotableApps, resetUi, saveUi, undoUi, uiStateFor, type UiScope } from "./service.ts";

export const UI_CONFIG_TOOL = "update_ui_config";
export const UI_CONFIG_TOOL_LABEL = "修改界面";
const ALWAYS_CONFIRM = "界面改动要先看前后对比再确认";
const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.source, e.params as never) : e instanceof Error ? e.message : String(e));

const NAV_NAME: Record<(typeof UI_NAV_KEYS)[number], string> = { ontology: "本体", assets: "资产库", automations: "自动化", connections: "连接与能力", landingPages: "落地页", forms: "表单", plans: "企划" };

const changeSchema = Type.Object({
  op: Type.Union([Type.Literal("add"), Type.Literal("remove"), Type.Literal("move")], { description: "add 加上 / remove 去掉 / move 调位置" }),
  area: Type.Union([Type.Literal("sidebar"), Type.Literal("today")], { description: "sidebar 侧栏（从「工作空间」菜单提到侧栏的入口与应用）/ today 首页「今天」的板块" }),
  item: Type.String({ maxLength: 120, description: "sidebar：ontology / assets / automations / connections，或 app:<应用名或应用 ref>；today：板块 key（见工具说明里的列表）" }),
  position: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "改完后在那一区里排第几（从 1 起）。add 不写 = 放最后；move 必填" })),
});
const params = Type.Object({
  scope: Type.Union([Type.Literal("me"), Type.Literal("team")], { description: "me 只改用户自己的界面（默认）；team 改团队默认（只有工作空间所有者能改，用户明确说「给团队 / 所有人」时才用）" }),
  action: Type.Optional(Type.Union([Type.Literal("change"), Type.Literal("undo"), Type.Literal("reset")], { description: "change 按 changes 改（默认）；undo 撤回最近一次界面修改；reset 恢复团队默认（清掉用户自己的改动，只用于 scope=me）" })),
  changes: Type.Optional(Type.Array(changeSchema, { maxItems: 20, description: "action=change 时的改动，按顺序执行" })),
});
type Args = Static<typeof params>;

/** 模型写的项 → 标准标识：侧栏的入口可以只写 key，应用可以写 ref 或完整的应用名（按名字精确查，不做模糊匹配） */
function normalize(c: { area: string; item: string }, apps: { ref: string; name: string }[]): string {
  const raw = String(c.item ?? "").trim();
  if (c.area !== "sidebar") return raw;
  if ((UI_NAV_KEYS as readonly string[]).includes(raw)) return `nav:${raw}`;
  if (raw.startsWith("nav:") || raw.startsWith("app:")) {
    const rest = raw.slice(4);
    if (raw.startsWith("app:") && !rest.includes(":")) {
      const byName = apps.filter((a) => a.name.toLowerCase() === rest.toLowerCase());
      if (byName.length === 1) return `app:${byName[0].ref}`;
    }
    return raw;
  }
  if (raw.startsWith("res:") || raw.startsWith("store:")) return `app:${raw}`;
  const byName = apps.filter((a) => a.name.toLowerCase() === raw.toLowerCase());
  return byName.length === 1 ? `app:${byName[0].ref}` : raw;
}

type Plan = { scope: UiScope; action: "change" | "undo" | "reset"; before: UiConfig; after: UiConfig; labels: Record<string, string>; teamVersion: number; version: number };

/** 算出确认后的样子；不合法、没有变化时拒绝（原因交给模型改好再调） */
async function plan(ctx: Context, a: Args): Promise<Plan> {
  const scope: UiScope = a.scope === "team" ? "team" : "me";
  const action = a.action ?? "change";
  if (scope === "team" && !canEditTeam(ctx)) throw new CallRefused("只有工作空间所有者能改团队默认的界面。用户不是所有者：改成 scope=me 只改他自己的，并告诉他团队默认要找所有者改。");
  const cur = await currentFor(asUser(ctx), scope);
  const labels: Record<string, string> = {};
  for (const e of cur.sidebar) if (e.kind === "app") labels[e.id] = e.name;
  const base = { scope, action, before: cur.config, labels, teamVersion: cur.teamVersion, version: cur.version } as const;
  if (action === "reset") {
    if (scope !== "me") throw new CallRefused("reset 只用于 scope=me（恢复团队默认）。要改团队默认用 action=change。");
    const st = await uiStateFor(asUser(ctx));
    if (!st.personal.customized) throw new CallRefused("用户的界面就是团队默认，没有要恢复的。直接告诉用户。");
    const team = await currentFor(asUser(ctx), "team");
    for (const e of team.sidebar) if (e.kind === "app") labels[e.id] = e.name;
    return { ...base, after: team.config };
  }
  if (action === "undo") {
    const p = await planUndo(asUser(ctx), scope);
    if (!p) throw new CallRefused("没有可以撤回的界面修改。直接告诉用户。");
    return { ...base, after: p.after, labels: { ...p.labels, ...labels } };
  }
  if (!a.changes?.length) throw new CallRefused("action=change 要给 changes。");
  const apps = await promotableApps(asUser(ctx));
  for (const x of apps) labels[`app:${x.ref}`] = x.name;
  const changes: UiChange[] = a.changes.map((c) => ({ op: c.op, area: c.area, item: normalize(c, apps), ...(c.position !== undefined ? { position: c.position } : {}) }));
  for (const c of changes) if (c.area === "sidebar" && c.item.startsWith("app:") && !labels[c.item] && c.op === "add") throw new CallRefused(`找不到应用「${c.item.slice(4)}」，或用户打不开它。能放进侧栏的应用：${apps.map((x) => `${x.name}（app:${x.ref}）`).join("、") || "（没有）"}`);
  let after: UiConfig;
  try {
    after = applyUiChanges(cur.config, changes);
  } catch (e) {
    if (e instanceof UiConfigError) throw new CallRefused(`${e.message}。按原因改好参数再调用；用户要改的是不可改的部分时，直接告诉他这部分由产品保证、改不了。`);
    throw e;
  }
  if (sameUiConfig(cur.config, after)) throw new CallRefused("改完和现在一样，没有变化。直接告诉用户现在已经是这样。");
  return { ...base, after };
}

function card(p: Plan): PreviewView {
  const data: UiConfigCardData = { scope: p.scope, action: p.action, before: p.before, after: p.after, labels: p.labels, teamVersion: p.teamVersion, nextVersion: p.version + 1 };
  return { component: "ui_config", data: data as unknown as Record<string, unknown>, impact: [], editable: [], schema: params as unknown as Record<string, unknown>, fields: {}, warnings: [] };
}

const todayName = (k: (typeof TODAY_KINDS)[number]) => translate("zh", TODAY_KIND_LABEL[k]).replace(/^today::/, "");

/** 工具说明里的可选项：对所有人都一样（工具说明按人变会让共享会话里每轮的工具表都不同，见 tests/security-review.test.ts F） */
const OPTIONS_TEXT =
  `\n侧栏能提上来的入口：${UI_NAV_KEYS.map((k) => `${k}（${NAV_NAME[k]}）`).join("、")}，以及用户打得开的应用（app:<应用名>）；侧栏最多 ${UI_PROMOTED_MAX} 个。` +
  `\n首页「今天」的全部板块：${TODAY_KINDS.map((k) => `${k}（${todayName(k)}）`).join("、")}。`;

/** 这位用户现在的样子与能放进侧栏的应用（按人现取）：只放进工具结果——参数不对被拒时附上，模型照着改 */
async function stateText(ctx: Context): Promise<string> {
  try {
    const me = await currentFor(asUser(ctx), "me");
    const apps = await promotableApps(asUser(ctx));
    const side = me.sidebar.map((e) => (e.kind === "nav" ? `${e.key}（${NAV_NAME[e.key]}）` : `app:${e.ref}（${e.name}）`)).join("、") || "（没有，只有固定部分）";
    const today = me.config.today.sections.map((k) => `${k}（${todayName(k)}）`).join("、") || "（全部去掉了）";
    return (
      `\n现在用户的侧栏提上来的：${side}。首页「今天」显示的板块（按顺序）：${today}。` +
      `\n能放进侧栏的应用：${apps.map((a) => `app:${a.ref}（${a.name}）`).join("、") || "（用户还没装应用）"}。` +
      `\n用户${canEditTeam(ctx) ? "是工作空间所有者，可以改团队默认（scope=team）" : "不是所有者，只能改自己的（scope=me）"}。`
    );
  } catch {
    return "";
  }
}

/** 算出确认后的样子；被拒时在原因后面附上这位用户现在的样子与可选的应用 */
async function planWithState(ctx: Context, a: Args): Promise<Plan> {
  try {
    return await plan(ctx, a);
  } catch (e) {
    if (e instanceof CallRefused) throw new CallRefused(e.message + (await stateText(ctx)));
    throw e;
  }
}

export async function compileUiConfigTool(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext> | null> {
  if (tc.ontologyEval || tc.ctx.apiKeyId || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg)) return null;
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  if (!s || s.kind === "eval" || s.kind === "automation") return null;
  tc.labels.set(UI_CONFIG_TOOL, UI_CONFIG_TOOL_LABEL);
  tc.approvalPolicy.set(UI_CONFIG_TOOL, () => true);
  kit.markIdempotent(tc, UI_CONFIG_TOOL, false);
  (tc.forced ??= new Map()).set(UI_CONFIG_TOOL, async () => ALWAYS_CONFIRM);
  (tc.previews ??= new Map()).set(UI_CONFIG_TOOL, async (raw: unknown) => card(await planWithState(tc.ctx, (raw ?? {}) as Args)));
  return {
    name: UI_CONFIG_TOOL,
    label: UI_CONFIG_TOOL_LABEL,
    description:
      "改 Kumi 的界面：侧栏直接放哪些入口 / 应用（从「工作空间」菜单提到侧栏、调顺序、拿掉）、首页「今天」显示哪些板块和顺序；也能撤回最近一次界面修改（action=undo）、恢复团队默认（action=reset）。" +
      "用户用任何语言说想要的界面变化时用它（「自动化我天天看，放回侧栏」「首页先放等我处理的」「把 X 应用放到侧栏第一个」），不要只给步骤。" +
      "会出改动前后对比的确认卡，确认后当场生效、可撤回。" +
      `${LOCKED_MESSAGE}；首页「今天」的 pending、connection 只能调顺序、不能去掉；主题、配色、字体、对象默认视图现在也不能改——用户要改这些时直接说明，不要调用。` +
      OPTIONS_TEXT,
    parameters: params,
    executionMode: "sequential",
    async execute(_id: string, p: Args, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      const pl = await planWithState(t.ctx, p).catch((e) => {
        throw new Error(e instanceof CallRefused ? e.message : zh(e));
      });
      const ctx = asUser(t.ctx);
      let st;
      try {
        st = pl.action === "undo" ? await undoUi(ctx, pl.scope, pl.version) : pl.action === "reset" ? await resetUi(ctx) : await saveUi(ctx, pl.scope, pl.after, { action: "change", sessionId: t.sessionId });
      } catch (e) {
        throw new Error(zh(e));
      }
      const d = diffUiConfig(pl.before, pl.after);
      const added = [...d.sidebar.after, ...d.today.after].filter((r) => r.mark === "added" || r.mark === "moved").map((r) => r.id);
      const version = pl.scope === "team" ? st.team.version : st.personal.version;
      const ev: UiConfigUpdatedEvent = { scope: pl.scope, version, added, action: pl.action };
      emit(t.ctx, t.runId, "ui_config_updated", ev);
      if (pl.scope === "team") {
        const { audit } = await import("../store");
        await audit(t.ctx, "ui_config.team", st.team.assetId ?? t.ctx.workspaceId, { via: "chat", action: pl.action });
      }
      return kit.textResult({
        scope: pl.scope,
        version,
        next:
          pl.scope === "team"
            ? `已生效：团队默认界面现在是第 ${version} 版，成员自己的改动照样保留。用用户的语言、一两句话告诉用户改了什么；页面底部弹出的提示里有撤回按钮，资产库里这份界面资产上能看版本、回退。`
            : `已生效：用户的界面现在是第 ${version} 版${st.team.version ? `（基于团队默认第 ${st.team.version} 版）` : ""}。用用户的语言、一两句话告诉用户改了什么；页面底部弹出的提示里有撤回按钮，也可以直接让你撤回或恢复团队默认，资产库里这份界面资产上能看版本、回退。`,
      });
    },
  } as unknown as KumiTool<ToolContext>;
}
