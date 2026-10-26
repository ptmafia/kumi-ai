// 学一下的 Kumi 工具 save_learnings（docs/superpowers/specs/2026-10-26-l-design.md §6）：模型读完原文、对照现有记录后声明「和现在不一样的几条」，
// 服务端核对原话、算去处（server/learn/plan.ts），出「学到的 N 条」确认卡（预览组件 learn，勾选框改 skip）；确认后逐条写进去（server/learn/service.ts），
// 结果 details 带批次号，会话里出结果卡（现取、能撤回）。意思由模型理解（任何语言），不按关键词认；说明写在工具上，系统提示词不变。
// 一律确认（tc.forced：Solo 与免确认名单都不放行）；只给 Kumi 自己回答的顶层对话（评估、自动化会话、API Key 没有）。
import { Type, type Static } from "typebox";
import type { KumiTool, ChordContext } from "../engine/agent-types.ts";
import type { PreviewView } from "../../shared/cards/types.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { OntologyToolKit } from "../ontology/tools.ts";
import { CallRefused } from "../engine/approval.ts";
import { runOf } from "../engine/run-context.ts";
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { ApiError } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { LEARN_KINDS, LEARN_MAX_ITEMS, LEARN_TOOL, type LearnedDetails } from "../../shared/learn.ts";
import { planLearning, type SaveArgs } from "./plan.ts";

export const LEARN_TOOL_LABEL = "学一下";
const ALWAYS_CONFIRM = "学到的内容要人看过对比卡再记";
const zh = (e: unknown) => (e instanceof ApiError ? translate("zh", e.message, e.params as never) : e instanceof Error ? e.message : String(e));

const itemSchema = Type.Object({
  kind: Type.Union(LEARN_KINDS.map((k) => Type.Literal(k)), { description: "strategy 策略原则 / decision 已做的决定 / featured 主推商品 / note 团队要注意的事 / definition 指标口径或叫法 / preference 只关于用户自己的偏好" }),
  title: Type.String({ maxLength: 200, description: "是什么：一句话" }),
  after: Type.String({ maxLength: 600, description: "学完是什么（要记下的内容）" }),
  before: Type.Optional(Type.String({ maxLength: 400, description: "现在是什么（对照现有记录；没有就不写）" })),
  replaces: Type.Optional(Type.String({ maxLength: 80, description: "替换的已有背景信息条目 id（find_context 给的）" })),
  usage: Type.String({ maxLength: 300, description: "以后怎么用：一句结果" }),
  quote: Type.String({ maxLength: 400, description: "原文里照抄的一句（原文的语言、原样的字）" }),
  start: Type.Optional(Type.String({ description: "生效 / 决定日期 YYYY-MM-DD" })),
  end: Type.Optional(Type.String({ description: "失效日期 YYYY-MM-DD" })),
  products: Type.Optional(Type.Array(Type.String({ maxLength: 120 }), { maxItems: 20, description: "featured：商品名" })),
  term: Type.Optional(Type.String({ maxLength: 80, description: "definition：指标叫法" })),
});
const params = Type.Object({
  title: Type.String({ maxLength: 120, description: "原文名，例如「双 11 复盘会纪要」" }),
  source: Type.Object(
    {
      kind: Type.Union([Type.Literal("conversation"), Type.Literal("attachment"), Type.Literal("asset"), Type.Literal("integration")], { description: "conversation 用户在对话里粘贴的 / attachment 附件 / asset 资产库 / integration 已接集成的读动作（Notion 页面等）" }),
      id: Type.Optional(Type.String({ maxLength: 100, description: "attachment / asset 的 id" })),
      integration: Type.Optional(Type.String({ maxLength: 100 })),
      action: Type.Optional(Type.String({ maxLength: 100, description: "读页面的动作名" })),
      input: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    },
    { description: "原文在哪" },
  ),
  items: Type.Array(itemSchema, { minItems: 1, maxItems: LEARN_MAX_ITEMS, description: "和现在不一样的几条" }),
  same: Type.Optional(Type.Integer({ minimum: 0, maximum: 99, description: "另有几条和现在记下的一致（不列出来）" })),
  unclear: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 3, description: "没读懂、先不记的几处" })),
  skip: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { description: "界面用：用户勾掉的条目序号，不用写" })),
});
type Args = Static<typeof params>;

/** 工具说明（对所有人一样：说明按人变会让共享会话里每轮的工具表都不同） */
export const LEARN_DESCRIPTION =
  "学一下：用户交来一段讨论、纪要、文档或已接上的 Notion 页，要你「学一下」「记住这份」「以后按这个来」（任何语言）时用。" +
  "先读原文（附件在消息里；资产用 read_reference；Notion 等先加载已接集成的读动作读一页），再用 find_context 查现有的策略、决策、主推，只列和现在不一样的（一张卡最多 8 条，一致的只数个数写进 same）。" +
  "每条写类别、是什么、学完、以后怎么用、原文里照抄的一句；替换已有条目时写 replaces；有期限写 start / end；没读懂的写进 unclear。" +
  "会出一张对比卡给用户确认，确认后逐条写进去（策略与原则、决策记录、主推、团队记忆、个人记忆），能逐条撤回；成员的团队条目交给所有者确认。" +
  "没有新东西、原文读不了（公开网页、PDF）时不要调用：直接说明，请用户粘贴正文或上传 Word / 文本。口径类确认后接着在这个对话里出本体变更卡（检查过、发布后才生效）。";

/** 「+ → 学一下」加在消息前面的字（src/features/learn/model.ts learnPrefix） */
const LEARN_PREFIXES = (["zh", "en", "ja"] as const).map((l) => translate(l, msg("learn::学一下：")).trim()).filter(Boolean);
/** 一段「长」消息（粘贴的讨论、纪要）至少多少字 */
const PASTED_MIN_CHARS = 200;
/**
 * 这个对话里有没有可学的材料（首轮工具满了时才看，server/engine/tools.ts）：发过附件、@ 过资产，或用户最近的几条消息里
 * 有链接 / 一大段文字（200 字以上或三行以上）。只看结构（有没有、多长），不看说的是什么、哪种语言。没有材料时学一下让位，用户贴了材料的那一轮就有。
 */
export async function learnMaterialPresent(tc: Pick<ToolContext, "ctx" | "sessionId" | "userText" | "messageBlocks">): Promise<boolean> {
  if (tc.messageBlocks) return true;
  // 选了「+ → 学一下」发出的话带着界面加的前缀（三种界面语言之一）：用户明确要学，材料可能是资产名、已接的 Notion 页
  const said = (tc.userText ?? "").trim();
  if (LEARN_PREFIXES.some((p) => said.startsWith(p))) return true;
  const rich = (t: string) => t.length >= PASTED_MIN_CHARS || t.trim().split(/\n+/).length >= 3 || /https?:\/\//i.test(t);
  if (rich(tc.userText ?? "")) return true;
  if (!tc.sessionId) return false;
  const { listUploads } = await import("../engine/uploads.ts");
  if ((await listUploads(tc.ctx, tc.sessionId).catch(() => [])).some((u) => !u.pending)) return true;
  const { scopeRows } = await import("../engine/references.ts");
  if ((await scopeRows(tc.ctx, tc.sessionId).catch(() => [])).length) return true;
  const { recentUserTexts } = await import("../engine/durable/read.ts");
  return (await recentUserTexts({ workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }, 5).catch(() => [] as string[])).some(rich);
}

function card(plan: Awaited<ReturnType<typeof planLearning>>): PreviewView {
  return { component: "learn", data: plan.card as unknown as Record<string, unknown>, impact: [], editable: ["/skip"], schema: params as unknown as Record<string, unknown>, fields: {}, warnings: [] };
}

export async function compileLearnTool(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext> | null> {
  if (tc.ontologyEval || tc.ctx.apiKeyId || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || tc.ctx.role === "viewer") return null;
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: tc.ctx.workspaceId }, select: { id: true, kind: true } });
  if (!s || s.kind === "eval" || s.kind === "automation") return null;
  tc.labels.set(LEARN_TOOL, LEARN_TOOL_LABEL);
  tc.approvalPolicy.set(LEARN_TOOL, () => true);
  kit.markIdempotent(tc, LEARN_TOOL, false);
  (tc.forced ??= new Map()).set(LEARN_TOOL, async () => ALWAYS_CONFIRM);
  (tc.previews ??= new Map()).set(LEARN_TOOL, async (raw: unknown) => card(await planLearning(tc, (raw ?? {}) as SaveArgs)));
  return {
    name: LEARN_TOOL,
    label: LEARN_TOOL_LABEL,
    description: LEARN_DESCRIPTION,
    parameters: params,
    executionMode: "sequential",
    async execute(_id: string, p: Args, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      const locale: Locale = runOf(t.runId)?.locale ?? "zh";
      let plan: Awaited<ReturnType<typeof planLearning>>;
      try {
        plan = await planLearning(t, p as SaveArgs);
      } catch (e) {
        // i18n-ignore：给模型看的工具错误
        throw new Error(e instanceof CallRefused ? e.message : zh(e));
      }
      const { applyLearning } = await import("./service.ts");
      let r: Awaited<ReturnType<typeof applyLearning>>;
      try {
        r = await applyLearning(t, plan, new Set((p.skip ?? []).map(Number)), { locale });
      } catch (e) {
        throw new Error(zh(e));
      }
      const by = (k: string) => r.items.filter((x) => x.status === k);
      const defs = r.items.filter((x) => x.kind === "definition" && x.route === "team");
      const details: LearnedDetails = { kind: "learned", v: 1, batchId: r.batchId };
      return {
        ...kit.textResult({
          saved: by("active").map((x) => x.title),
          ...(by("pending_owner").length ? { sentToOwner: by("pending_owner").map((x) => x.title), owner: plan.ownerName } : {}),
          ...(by("failed").length ? { failed: by("failed").map((x) => ({ title: x.title, reason: x.error ? translate("zh", x.error.m, x.error.p) : "" })) } : {}),
          ...(defs.length ? { definitions: defs.map((x) => plan.items[x.index]).map((x) => ({ term: x.input.term, after: x.after })) } : {}),
          note:
            "卡片下面已经出了结果卡（每条写进了哪、能撤回），不要再逐条复述；用一两句话说记下了什么、以后怎么用。" +
            (by("pending_owner").length ? `交给 ${plan.ownerName} 的几条：他点头前用户自己的回答先按新的来（口径类除外），写明还没定。` : "") +
            (defs.length ? "口径类还没生效：接着在这个对话里先调用 start_build（kind: ontology）进入搭建本体，再把它们加进公共本体、出本体变更卡，检查过、用户发布后才生效；不要让用户自己去搭建。" : ""),
        }),
        details: details as never,
      };
    },
  } as unknown as KumiTool<ToolContext>;
}
