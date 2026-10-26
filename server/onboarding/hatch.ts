/**
 * 孵化你的 Kumi（docs/superpowers/specs/2026-10-25-hatch-your-kumi-design.md；纯函数在 shared/hatch.ts）：从已有数据收集格子的事实，
 * 给侧栏名字与进度、首页空白画布 / 格子（bootstrap 的 hatch），写诞生记录，确认卡上改名。
 *
 * 不新增表：界面 = 团队默认（界面配置资产）存在；连接 = 有接好的平台（先答后建的状态）；本体 = 公共本体已发布；规则 = 有自动规则。
 * 孵化的时间点记在上手状态 JSON 的 hatch 里（shared/onboarding.ts HatchState）。
 */
import { repo } from "../db/data-source.ts";
import { Onboarding, OntoRules, Workspaces, type OnboardingRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { msg, translate, normalizeLocale, type Locale } from "../../shared/i18n/index.ts";
import { allReal, birthNext, hatchCells, hatchPhase, hatchSkipped, HATCH_VISIBLE_MS, litCount, planOf, planSource, tightCjk, type BirthItem, type BirthRecord, type HatchFacts, type HatchView } from "../../shared/hatch.ts";
import type { OnboardingState } from "../../shared/onboarding.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { platformList } from "./copy.ts";
import type { StandardPlatform } from "../../shared/ontology/standard-actions.ts";
import { teamUiInfo } from "../ui-config/service.ts";

/** 接好了、能直接问的平台（先答后建的状态；不生成、不算数）；ontologyId：公共本体 */
export async function connectedPlatforms(ctx: Context, locale: Locale): Promise<{ platforms: { platform: StandardPlatform; label: string }[]; state: string; ontologyId?: string }> {
  const { answerFirst } = await import("../ontology/default-core.ts");
  const s = await answerFirst(ctx, locale, { answer: false }).catch(() => null);
  if (!s) return { platforms: [], state: "unavailable" };
  return { platforms: ["default", "confirmed", "ready", "waiting"].includes(s.state) ? s.platforms : [], state: s.state, ...(s.ontologyId ? { ontologyId: s.ontologyId } : {}) };
}

type Facts = { facts: HatchFacts; platforms: { platform: StandardPlatform; label: string }[]; ontologyId?: string; rule?: { id: string; ontologyId: string; title: string; createdAt: number }; ui?: { assetId: string; version: number } };

/** 四格的事实（现算） */
export async function hatchFacts(ctx: Context, s: Pick<OnboardingState, "via">, locale: Locale): Promise<Facts> {
  const [ui, c, rule] = await Promise.all([
    teamUiInfo(ctx),
    connectedPlatforms(ctx, locale),
    repo(OntoRules).findOne({ where: { workspaceId: ctx.workspaceId }, order: { createdAt: "ASC" }, select: { id: true, ontologyId: true, title: true, createdAt: true } }),
  ]);
  const connected = c.platforms.length > 0 || c.state === "choose" || c.state === "custom";
  const ontology = ["default", "confirmed", "custom"].includes(c.state);
  return {
    facts: { ui: !!ui, connected, ontology, rule: !!rule, sample: s.via === "sample" },
    platforms: c.platforms,
    ...(c.ontologyId ? { ontologyId: c.ontologyId } : {}),
    ...(rule ? { rule: { id: rule.id, ontologyId: rule.ontologyId, title: rule.title, createdAt: Number(rule.createdAt) } } : {}),
    ...(ui ? { ui: { assetId: ui.assetId, version: ui.version } } : {}),
  };
}

const workspaceName = async (workspaceId: string) => (await repo(Workspaces).findOne({ where: { id: workspaceId }, select: { id: true, name: true } }))?.name ?? "";

/**
 * bootstrap 的 hatch（只给所有者）：还在上手第一步、没有团队默认的（真正的 0），或孵化过的；「直接开始」、已有团队默认、
 * 孵化完 7 天后都是 null。四格全亮时记下「已孵化」的时间（比较后写，失败忽略）。
 */
export async function hatchView(ctx: Context): Promise<HatchView | null> {
  if (ctx.role !== "owner" || ctx.apiKeyId || !ctx.userId) return null;
  const row = await repo(Onboarding).findOneBy({ workspaceId: ctx.workspaceId, userId: ctx.userId });
  if (!row?.sessionId || row.track !== "owner") return null;
  const s = JSON.parse(row.state) as OnboardingState;
  if (!s.hatch) {
    if (s.current !== "role" || (await teamUiInfo(ctx))) return null;
  } else if (!s.hatch.confirmedAt && s.current !== "hatch") return null;
  // 过了显示期（已孵化 / 走完上手 7 天后）：不再查事实，bootstrap 不再为它付代价
  const now = Date.now();
  const doneAt = s.hatch?.hatchedAt ?? (row.finishedAt ? Number(row.finishedAt) : null);
  if (doneAt !== null && now - doneAt > HATCH_VISIBLE_MS) return null;
  const locale: Locale = normalizeLocale(row.locale) ?? "zh";
  const f = await hatchFacts(ctx, s, locale);
  const cells = hatchCells(f.facts);
  // 「已孵化」的时间现算（最后一格长出的时刻），不在读里写状态：读 bootstrap 和运行结束钩子的比较后写会撞上
  const hatchedAt = s.hatch?.confirmedAt && allReal(cells) ? Math.max(s.hatch.confirmedAt, s.hatch.connectedAt ?? 0, s.hatch.ruleAt ?? 0, f.rule?.createdAt ?? 0) : null;
  const phase = hatchPhase({ confirmed: !!s.hatch?.confirmedAt, cells, hatchedAt, finishedAt: row.finishedAt ? Number(row.finishedAt) : null, now: Date.now() });
  if (!phase) return null;
  // 环在对话以外合上（过几天在连接页接上平台、在别处建了规则）：按当时的资产重写一份诞生记录（只写一次，比较后写）
  if (phase === "hatched") await (await import("./service.ts")).closeBirth(ctx, row, s).catch(() => false);
  return {
    phase,
    name: await workspaceName(ctx.workspaceId),
    role: s.role,
    platform: planOf(s).platform,
    ...(planOf(s).source ? { source: planOf(s).source } : {}),
    cells,
    lit: litCount(cells),
    skipped: hatchSkipped(cells, s.skipped),
    startedAt: s.hatch?.startedAt || Number(row.createdAt),
    detail: { ...(f.ui ? { uiAssetId: f.ui.assetId, uiVersion: f.ui.version } : {}), ...(f.rule ? { rule: f.rule.title } : {}) },
    platforms: f.platforms.map((p) => integrationName(p.platform, locale)),
    hatchedAt,
    sessionId: row.sessionId,
    current: s.current,
  };
}

/** 确认卡上改名（名字 = 工作空间名，只有所有者能改）：去掉首尾空白、1–60 字；和原来一样时不改，返回 false */
export async function renameWorkspace(ctx: Context, name: string): Promise<boolean> {
  if (ctx.role !== "owner" || ctx.apiKeyId) fail(403, "只有所有者能改工作空间名");
  const next = name.trim();
  if (!next || next.length > 60) fail(400, "名字要 1 到 60 个字");
  if (next === (await workspaceName(ctx.workspaceId))) return false;
  await repo(Workspaces).update({ id: ctx.workspaceId }, { name: next });
  return true;
}

const CONNECT_PROMPT = msg("帮我接入 {platform} 的数据");

/** 集成的显示名（按界面语言）：Meta 是「Meta 广告」，其余就是平台名 */
const INTEGRATION_NAME: Partial<Record<StandardPlatform, string>> = { meta: msg("Meta 广告") };
export const integrationName = (p: StandardPlatform, locale: Locale) => (INTEGRATION_NAME[p] ? translate(locale, INTEGRATION_NAME[p]!) : platformLabel(p, p));

/** 第一个答案的主题：「上周花费和 ROAS」（指标名去掉括号里的口径说明）；上传表格时「你上传的表格」 */
function answerTopic(s: OnboardingState, locale: Locale): string {
  const tr = (x: string, p?: Record<string, string | number>) => translate(locale, x, p);
  // i18n-ignore：结构（去掉指标名末尾括号里的口径说明，中英日括号）
  const names = (s.hatch?.answerMetrics ?? []).map((m) => m.replace(/\s*[（(][^（）()]*[）)]\s*$/, "").trim()).filter(Boolean);
  // 中日文与英文数字之间留半角空格（「花费和 ROAS」）
  const spaced = (x: string) => x.replace(/([\u3040-\u30ff\u4e00-\u9fff])([A-Za-z0-9])/g, "$1 $2").replace(/([A-Za-z0-9])([\u3040-\u30ff\u4e00-\u9fff])/g, "$1 $2");
  if (names.length) return spaced(tr(msg("上周{metrics}"), { metrics: platformList(names, tr) }));
  return s.via === "upload" ? tr(msg("你上传的表格")) : tr(msg("上周的数"));
}
const RULE_PROMPT = msg("帮我建一条每天检查的自动规则");

/** 诞生记录：从 0（进上手）到现在、按时间顺序长出的资产（每项能点开），与最多 2 条「还能长出来的」 */
export async function birthRecord(ctx: Context, row: Pick<OnboardingRow, "createdAt" | "firstAnswerAt">, s: OnboardingState, locale: Locale): Promise<BirthRecord> {
  const tr = (x: string, p?: Record<string, string | number>) => translate(locale, x, p);
  const h = s.hatch!;
  const now = Date.now();
  const start = h.startedAt || Number(row.createdAt);
  const f = await hatchFacts(ctx, s, locale);
  const cells = hatchCells(f.facts);
  const items: BirthItem[] = [];
  if (f.ui) items.push({ kind: "ui", at: h.confirmedAt ?? now, label: tr(msg("团队默认 v{n}"), { n: f.ui.version }), route: { name: "asset", assetId: f.ui.assetId } });
  const connectedAt = h.connectedAt ?? h.confirmedAt ?? now;
  if (cells.connection === "lit") {
    const { platformSources } = await import("../ontology/packs/sources.ts");
    const sources = await platformSources(ctx, { locale }).catch(() => []);
    const integ = h.integrationId ?? sources.find((x) => x.integration?.connected)?.integration?.id;
    const label = f.platforms.map((p) => integrationName(p.platform, locale)).join(" · ") || tr(msg("数据连接"));
    items.push({ kind: "connection", at: connectedAt, label, route: integ ? { name: "connection", id: integ } : { name: "ontologyCore" } });
  }
  if (cells.ontology === "lit") items.push({ kind: "ontology", at: connectedAt + 1, label: tr(msg("公共本体")), route: { name: "ontologyCore" } });
  const answered = h.answeredAt ?? (row.firstAnswerAt ? Number(row.firstAnswerAt) : null);
  if (answered || s.via === "sample" || s.via === "upload") items.push({ kind: "answer", at: answered ?? connectedAt + 2, label: answerTopic(s, locale), ...(s.via === "sample" && cells.connection !== "lit" ? { sample: true } : {}), route: { name: "answer" } });
  if (f.rule) items.push({ kind: "rule", at: h.ruleAt ?? Number(f.rule.createdAt), label: f.rule.title, route: { name: "rule", ontologyId: f.rule.ontologyId, ruleId: f.rule.id } });
  items.sort((a, b) => a.at - b.at);
  const src = planSource(planOf(s));
  const connectLabel = src.label ? tightCjk(tr(msg("接上 {platform}"), { platform: src.label })) : tr(msg("接上数据"));
  const next = birthNext({ cells, sample: s.via === "sample", role: s.role, connected: f.platforms.map((p) => p.platform) }).map((n) =>
    n.kind === "real"
      ? { label: tr(msg("接上真实数据")), resume: true as const }
      : n.kind === "connect"
        ? // 跳过了接数据：回到那一步；接过别的（上传了表格）：在这段对话里接
          s.skipped.includes("connect")
          ? { label: connectLabel, resume: true as const }
          : // 接过别的（上传了表格）：在这段对话里接；没有首选来源时替用户说「帮我接入数据」，由 Kumi 问接哪个
            { label: connectLabel, send: src.label ? tightCjk(tr(CONNECT_PROMPT, { platform: src.label })) : tr(msg("帮我接入数据")) }
        : n.kind === "rule"
          ? { label: tr(msg("建第一条自动规则")), send: tr(RULE_PROMPT) }
          : { label: tr(msg("再接上 {platform}"), { platform: platformLabel(n.platform!, n.platform!) }), send: tr(CONNECT_PROMPT, { platform: platformLabel(n.platform!, n.platform!) }) },
  );
  return { name: await workspaceName(ctx.workspaceId), start, ms: Math.max(0, now - start), items, next, cells, skipped: hatchSkipped(cells, s.skipped) };
}
