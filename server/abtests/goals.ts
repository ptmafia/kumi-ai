/**
 * A/B 测试的转化目标映射（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；检查点 CP-8）。
 *
 * Kumi 的页面目标在访客浏览器里都会变成 ptengine.track 事件（Task 12 信标、表单 embed.js）：
 *   form_submit → 事件 kumi_form_submit（server/forms/runtime：表单提交在宿主页面派发、页面有 Ptengine 时 ptengine.track）；
 *   cta_click   → 这个按钮的埋点名（data-pt-track，取法同 compile.ts trackName；信标点击时 ptengine.track(埋点名)）——两个版本里这个按钮都要带同一个埋点名。
 * Ptengine 的 A/B 测试只能绑档案里已有的转化目标（engagev4 goals → goal 表，engagev5 goalBindings 按 id 绑已有目标 / 转化，
 * backend engagev4.service.ts:1809-1829、engagev5/contracts.ts:397-410）。目标列表：5.0 读 data-query 的 List-Catalog（kind=goals：ptx 目标 + PTI 转化，
 * backend open-api-mcp/tools/catalog-shaping.ts shapePtxGoalRow：trigger.type = event 时 trigger.raw.value 是事件名；catalog.controller.ts 带 ProfileAccessGuard = 要新版分析权限）；
 * 4.0 读 GraphQL getGoalsConfig（goal.resolver.ts:22-27 → goal.service.ts:127-135，goal.content 同一个形状 { type: 'event', value: [事件名], condition, where }，
 * services/goal-config.util.ts parseGoalContent）。
 *   1. 页面目标：找档案里由这个事件触发（trigger.type event、value 含事件名、没有附加条件）的 ptx 目标；也认名字就是事件名的目标（Task 13 的约定）；
 *   2. 找不到：退到让人从档案已有的转化目标里选（只读列表，阻止项带上可选的目标）；
 *   3. 档案里一个能绑的目标都没有：阻止发布并说明（在 Ptengine 建一个以这个事件触发的目标）。
 * 直接选的档案目标（ptengine_goal）要还在列表里；4.0 只能绑 ptx 目标（PTI 转化不在 goal 表里，backend assertSameProfile 会拒）。
 * Kumi 不替人在 Ptengine 建目标（CP-8 答复或授权验证前不写）。
 */
import { ApiError, type Context } from "../store";
import { msg, translate, type Locale } from "../../shared/i18n/index.ts";

/** 拦下的原因：源文案与参数（确认卡按界面语言翻译；编排失败时原样记在行上，看的人按自己的语言翻译）、details.goals = 可以改选的档案目标 */
export type GoalBlock = { code: string; source: string; params?: Params; details?: Record<string, unknown> };
import { GOAL_ID_RE, KUMI_FORM_SUBMIT } from "../../shared/landing-pages/block-metrics.ts";
import type { AbGoal, AbEngageVersion } from "../../shared/abtests/schema.ts";
import type { AbGoalBinding } from "../../shared/abtests/publish.ts";
import type { Params } from "../../shared/i18n/index.ts";
import type { LoadedProfile } from "../integrations/ptengine/profiles.ts";

/** 档案里的一个转化目标（List-Catalog kind=goals） */
export type CatalogGoal = { id: string; name: string; source: "ptx" | "pti"; trigger: { type: string; event: string[]; condition: string | null; filtered: boolean } };

/**
 * 读档案的转化目标列表（凭证失效由代理标「需要重新连接」并抛 409 ptengine_reconnect；Ptengine 没回答时抛 502 abtest_goals_unavailable）：
 *   5.0：data-query List-Catalog kind=goals（ptx 目标 + PTI 转化；要新版分析权限，5.0 的档案都有）；
 *   4.0：GraphQL getGoalsConfig（goal 表，只过登录校验，不要新版分析权限——4.0 档案多半没开新版分析，List-Catalog 会回 PROFILE_NOT_AUTHORIZED；4.0 记录本来也只能绑这些）。
 */
export async function catalogGoals(ctx: Context, p: LoadedProfile, v: AbEngageVersion): Promise<CatalogGoal[]> {
  const unavailable = (upstream: string) =>
    new ApiError(502, msg("这次没能读到档案「{name}」的转化目标，稍后重试"), { params: { name: p.asset.name }, code: "abtest_goals_unavailable", details: { upstream: upstream.slice(0, 64) } });
  if (v === "v4") {
    const { callInternalGraphql } = await import("../integrations/ptengine/proxy.ts");
    const { GOALS_CONFIG_QUERY } = await import("../integrations/ptengine/engage/wire.ts");
    const { errorCodeOf } = await import("../integrations/ptengine/client.ts");
    const r = await callInternalGraphql(ctx, p, { query: GOALS_CONFIG_QUERY, variables: { profileId: p.row.sid } });
    const j = r.json as { data?: { getGoalsConfig?: unknown } | null; errors?: unknown[] } | null;
    const list = j?.data?.getGoalsConfig;
    if (r.status >= 300 || j?.errors?.length || !Array.isArray(list)) throw unavailable(errorCodeOf(j) || `http_${r.status}`);
    return (list as Record<string, unknown>[])
      .filter((g) => g && String(g.sid ?? p.row.sid) === p.row.sid && (g.status === undefined || g.status === null || Number(g.status) === 1))
      .map((g) => {
        let c: Record<string, unknown> = {};
        try {
          c = (typeof g.content === "string" ? JSON.parse(g.content) : g.content) as Record<string, unknown>;
        } catch {
          c = {};
        }
        c = c && typeof c === "object" ? c : {};
        return {
          id: String(g.id ?? ""),
          name: String(g.name ?? ""),
          source: "ptx" as const,
          trigger: { type: typeof c.type === "string" ? c.type.toLowerCase() : "unknown", event: Array.isArray(c.value) ? (c.value as unknown[]).map(String) : [], condition: typeof c.condition === "string" ? c.condition : null, filtered: Array.isArray(c.where) && (c.where as unknown[]).length > 0 },
        };
      })
      .filter((g) => GOAL_ID_RE.test(g.id));
  }
  const { callProfileJson } = await import("../integrations/ptengine/proxy.ts");
  const r = await callProfileJson(ctx, p, { kind: "rest", method: "POST", path: "/api/v1/data-query/catalog", body: { profile_id: p.row.sid, kind: "goals", params: {} } });
  const j = r.json as { status?: unknown; goals?: unknown; error?: { code?: unknown } } | null;
  if (r.status >= 300 || j?.status !== "success" || !Array.isArray(j.goals)) throw unavailable(String(j?.error?.code ?? `http_${r.status}`));
  return (j.goals as Record<string, unknown>[])
    .map((g) => {
      const t = (g?.trigger ?? {}) as { type?: unknown; raw?: { value?: unknown; condition?: unknown; where?: unknown } | null };
      const raw = t.raw ?? null;
      return {
        id: String(g?.goal_id ?? g?.id ?? ""),
        name: String(g?.name ?? ""),
        source: g?.source === "pti" ? ("pti" as const) : ("ptx" as const),
        trigger: {
          type: typeof t.type === "string" ? t.type.toLowerCase() : "unknown",
          event: Array.isArray(raw?.value) ? (raw!.value as unknown[]).map(String) : [],
          condition: typeof raw?.condition === "string" ? raw.condition : null,
          filtered: Array.isArray(raw?.where) && (raw!.where as unknown[]).length > 0,
        },
      };
    })
    .filter((g) => GOAL_ID_RE.test(g.id));
}

/** 这一代能绑的目标（4.0 只有 ptx） */
export const bindable = (goals: CatalogGoal[], v: AbEngageVersion): CatalogGoal[] => goals.filter((g) => v === "v5" || g.source === "ptx");

/** 页面目标对应的 ptengine.track 事件名；按钮在两个版本里埋点名不一致 / 没埋点时 null（原因见 reason） */
export function goalEvent(goal: AbGoal, base: Document, variant: Document): { event: string | null; reason?: "no_track" | "track_differs" | "missing" } {
  if (goal.kind === "form_submit") return { event: KUMI_FORM_SUBMIT };
  if (goal.kind !== "cta_click") return { event: null };
  const sel = `[data-pt-id="${goal.ptId}"]`;
  const a = base.querySelector(sel);
  const b = variant.querySelector(sel);
  if (!a || !b) return { event: null, reason: "missing" };
  const name = (el: Element) => trackNameOf(el.getAttribute("data-pt-track"));
  if (!name(a) || !name(b)) return { event: null, reason: "no_track" };
  if (name(a) !== name(b)) return { event: null, reason: "track_differs" };
  return { event: name(a) };
}

/** 同 server/landing-pages/compile.ts trackName（这里不 import compile.ts，免得把整套编译拉进来） */
function trackNameOf(raw: string | null): string {
  const v = (raw ?? "").trim();
  if (!v) return "";
  try {
    const p = JSON.parse(v) as { eventName?: unknown };
    if (p && typeof p === "object" && typeof p.eventName === "string") return p.eventName.trim();
  } catch {
    /* 不是 JSON：就是名字本身 */
  }
  return v;
}

/** 由这个事件触发、没有附加条件的目标（ptx 优先），其次名字就是事件名的事件型目标（类型一律小写比；4.0 goal.content.type 写法不一） */
export function goalForEvent(goals: CatalogGoal[], event: string): CatalogGoal | null {
  const byTrigger = goals.filter((g) => g.trigger.type === "event" && g.trigger.event.includes(event) && !g.trigger.filtered && (g.trigger.condition === null || g.trigger.condition === "=="));
  // 按名字兜底只认事件型（或认不出类型的）目标：名字恰好叫这个事件名的网址目标不算
  return byTrigger.find((g) => g.source === "ptx") ?? byTrigger[0] ?? goals.find((g) => g.name === event && (g.trigger.type === "event" || g.trigger.type === "unknown")) ?? null;
}

const T = {
  none: msg("档案「{profile}」里还没有能绑定的转化目标：在 Ptengine 建一个以事件 {event} 触发的转化目标，或换一个目标"),
  unmapped: msg("档案「{profile}」里还没有以事件 {event} 触发的转化目标：在 Ptengine 建一个，或从档案已有的 {n} 个目标里选一个"),
  noTrack: msg("按钮「{name}」没有埋点名，访客点它不会发给 Ptengine：给它加上埋点，或从档案已有的转化目标里选一个"),
  trackDiffers: msg("按钮「{name}」在两个版本里的埋点名不一样，比不出达成率：改成同一个埋点名"),
  missing: msg("目标里的按钮在其中一个版本里不在了：换一个两个版本都有的按钮"),
  goneExisting: msg("选的转化目标在档案「{profile}」里已经不在了：重新选一个"),
  ptiOnV4: msg("「{name}」是 Ptengine 新版分析的转化，这个档案的 A/B 测试只能绑转化目标：换一个"),
  noGoal: msg("还没有转化目标：选一个目标，按它算每个版本的达成"),
  formLabel: msg("Kumi 表单提交"),
  ctaLabel: msg("点击「{name}」"),
};

/**
 * 解析目标（发布前检查、确认卡、编排的「建草稿」「绑定目标」两步同一个函数）。返回绑定（label 按 ui 写好），或一条阻止项（details.goals = 可以改选的档案目标）
 * 与选着的目标的叫法（label；还没选 / 已经不在了为 null）。
 * base / variant：对照组与版本 B 的源（cta_click 要两个版本里的按钮）。
 */
export function resolveGoal(
  goal: AbGoal | null,
  goals: CatalogGoal[],
  o: { engageVersion: AbEngageVersion; profileName: string; base: Document; variant: Document; ui: Locale },
): { binding: AbGoalBinding } | { block: GoalBlock; label: string | null } {
  const ui = o.ui;
  const pick = bindable(goals, o.engageVersion);
  const choices = pick.slice(0, 50).map((g) => ({ id: g.id, name: g.name, source: g.source }));
  if (!goal) return { block: { code: "abtest_goal_missing", source: T.noGoal, details: { goals: choices } }, label: null };
  if (goal.kind === "ptengine_goal") {
    const g = goals.find((x) => x.id === goal.goalId);
    if (!g) return { block: { code: "abtest_goal_gone", source: T.goneExisting, params: { profile: o.profileName }, details: { goals: choices } }, label: null };
    if (!pick.includes(g)) return { block: { code: "abtest_goal_unsupported", source: T.ptiOnV4, params: { name: g.name }, details: { goals: choices } }, label: g.name || g.id };
    return { binding: { goal, label: g.name || g.id, ptengine: { id: g.id, name: g.name, source: g.source }, via: "existing", event: null } };
  }
  const btn = goal.kind === "cta_click" ? (o.variant.querySelector(`[data-pt-id="${goal.ptId}"]`) ?? o.base.querySelector(`[data-pt-id="${goal.ptId}"]`)) : null;
  const btnName = btn ? (btn.getAttribute("data-pt-name") || btn.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40) || (goal as { ptId: string }).ptId : "";
  const label = goal.kind === "form_submit" ? translate(ui, T.formLabel) : translate(ui, T.ctaLabel, { name: btnName });
  const ev = goalEvent(goal, o.base, o.variant);
  if (!ev.event) {
    const details = { goals: choices };
    if (ev.reason === "track_differs") return { block: { code: "abtest_goal_track_differs", source: T.trackDiffers, params: { name: btnName }, details }, label };
    if (ev.reason === "missing") return { block: { code: "abtest_goal_missing_button", source: T.missing, details }, label: null };
    return { block: { code: "abtest_goal_no_track", source: T.noTrack, params: { name: btnName }, details }, label };
  }
  const g = goalForEvent(pick, ev.event);
  if (g) return { binding: { goal, label, ptengine: { id: g.id, name: g.name, source: g.source }, via: "event", event: ev.event } };
  if (!pick.length) return { block: { code: "abtest_goal_none", source: T.none, params: { profile: o.profileName, event: ev.event }, details: { goals: [], event: ev.event } }, label };
  return { block: { code: "abtest_goal_unmapped", source: T.unmapped, params: { profile: o.profileName, event: ev.event, n: pick.length }, details: { goals: choices, event: ev.event } }, label };
}
