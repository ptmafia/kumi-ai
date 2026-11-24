// A/B 测试界面的纯函数（计划 2026-11-22-ptengine-native Task 19–20；设计 §4；静态稿 p3-01 / p3-02）：
// 状态文案、流量（合计 100%）、入口前提 → 原因与下一步按钮、发布前检查（阻止 vs 提醒）、转化目标的选项与叫法。
// 界面一律叫「A/B 测试 / 测试」，不出现「实验 / 体验」（tests/abtests-ui-model.test.ts 扫描本模块文案与英日译文）。不调接口、不碰 DOM。
import { t } from "@/lib/i18n";
import { actionLabel } from "@/features/landing-pages/publish/ptengineModel";
import type { AbChangedBlock, AbPrereqAction, AbTestPrereq } from "../../../shared/abtests/api.ts";
import type { AbDiffProblem } from "../../../shared/abtests/diff.ts";
import type { LandingPageIssue } from "../../../shared/landing-pages/api.ts";
import { AB_DEFAULT_WIN_RULE, AB_TEST_ACTIVE, trafficProblem, type AbGoal, type AbTestSettings, type AbTestStatus, type AbTraffic } from "../../../shared/abtests/schema.ts";

export const AB_STATUS_LABEL: Record<AbTestStatus, string> = {
  draft: t("abtest::草稿"),
  publishing: t("abtest::发布中"),
  running: t("abtest::测试中"),
  promoting: t("abtest::推全中"),
  promoted: t("abtest::已推全"),
  kept: t("abtest::保留原版"),
  stopped: t("abtest::已停止"),
};

export const isActiveTest = (s: { status: AbTestStatus }) => AB_TEST_ACTIVE.includes(s.status);

// ── 流量 ──

/** 滑杆只拖版本 B 的比例：原版 = 100 − B，所以合计永远是 100%（取整、夹在 1–99） */
export function trafficFromB(b: number): AbTraffic {
  const v = Math.min(99, Math.max(1, Math.round(Number.isFinite(b) ? b : 50)));
  return { control: 100 - v, b: v };
}
/** 流量的一句话：均等分配 / 原版 X% · 版本 B Y% / 合计不是 100%（库里坏数据才会出现，发布前检查会拦） */
export function trafficLine(tr: AbTraffic): string {
  if (trafficProblem(tr)) return t("合计 {sum}%，必须是 100%", { sum: tr.control + tr.b });
  if (tr.control === tr.b) return t("均等分配：一半访客看原版、一半看版本 B。");
  return t("{c}% 的访客看原版、{b}% 看版本 B。", { c: tr.control, b: tr.b });
}

// ── 「B 改了」 ──

/** 一个改动块的标记：在版本 B 里看（B 改了 / B 新增 / B 删掉 / B 挪了位置）；在原版里看（B 有另一版 / B 新增 / B 里删掉了） */
export function changeLabel(c: Pick<AbChangedBlock, "change">, view: "b" | "original"): string {
  if (view === "original") return c.change === "removed" ? t("B 里删掉了") : c.change === "added" ? t("B 新增") : t("B 有另一版");
  switch (c.change) {
    case "added":
      return t("B 新增");
    case "removed":
      return t("B 删掉");
    case "moved":
      return t("B 挪了位置");
    default:
      return t("B 改了");
  }
}
/** 切换上的「版本 B · 改了 N 处」 */
export const variantTabLabel = (n: number | null) => (n === null ? t("版本 B") : n === 0 ? t("版本 B · 还没改") : t("版本 B · 改了 {n} 处", { n }));

// ── 入口前提 → 原因与下一步按钮 ──

const EXTERNAL = new Set<AbPrereqAction["kind"]>(["open_ptengine_settings", "enable_v5", "open_ptengine", "upgrade_plan"]);

export type PrereqButton = { action: AbPrereqAction; label: string; external: boolean };
export type PrereqView = {
  title: string;
  body: string;
  /** 主按钮（调用者能做的第一个动作）；没有能做的为 null（只有「知道了」） */
  primary: PrereqButton | null;
  secondary: PrereqButton[];
  /** 不能做的那一步找谁（「请联系 Aki 重新连接档案。」）；没有为 null */
  blocked: string | null;
};

function prereqActionLabel(a: AbPrereqAction): string {
  if (a.kind === "upgrade_plan") return t("到 Ptengine 升级");
  if (a.kind === "recheck_plan") return t("重新检查");
  return actionLabel(a.kind, { state: "not_published", pending: false, kept: null });
}

function contactLine(a: AbPrereqAction): string {
  const name = a.contact?.name?.trim();
  if ("needs" in a && a.needs === "login") return t("这一步需要登录 Kumi。");
  if (a.kind === "reconnect") return name ? t("请联系 {name} 重新连接档案。", { name }) : t("请联系档案的管理者重新连接。");
  if (a.kind === "publish" || a.kind === "publish_to_domain") return name ? t("请联系 {name} 发布这个页面。", { name }) : t("请联系有这个页面编辑权限的人发布。");
  if (a.kind === "choose_profile" || a.kind === "open_domain" || a.kind === "recheck_registration") return name ? t("请联系域名的所有者 {name} 处理。", { name }) : t("请联系域名的所有者处理。");
  if (a.kind === "request_access") return name ? t("请 {name} 把这个档案共享给你。", { name }) : t("请工作空间的所有者把这个档案共享给你。");
  if (a.kind === "recheck_plan") return t("查看者不能重新检查，请联系工作空间的成员或管理者");
  return name ? t("请联系 {name} 处理。", { name }) : t("请联系有权限的人处理。");
}

/**
 * 入口前提不满足时说什么、给哪个按钮（entry reason to action）：按服务端给的第一个原因写标题与正文，按 actions 给按钮——
 * 第一个能做的是主按钮（与发布页同一个动作、同一个叫法），不能做的写找谁。o.host：页面所在的域名（没有为 null）；o.url：现在的地址。
 * ok 的前提返回 null（直接新建）。
 */
export function prereqView(p: AbTestPrereq, o: { host: string | null; url: string | null }): PrereqView | null {
  if (p.ok || !p.code) return null;
  const profile = p.profile?.name ?? "";
  const host = o.host ?? "";
  let title = t("这个页面现在还不能做 A/B 测试");
  let body = "";
  switch (p.code) {
    case "abtest_not_on_domain":
      if (p.reason === "not_published") {
        title = t("先把页面发布到你的域名");
        body = t("A/B 测试由 Ptengine 在访客的浏览器里分流，只能跑在已经发布到你自己域名上的页面。这个页面还没发布。");
      } else if (p.reason === "domain_issue") {
        title = t("页面所在的域名现在不可用");
        body = t("A/B 测试要在你的域名上分流，域名「{host}」现在用不了：先在域名详情里处理。", { host });
      } else {
        title = t("先把页面发布到你的域名");
        body = o.url
          ? t("A/B 测试由 Ptengine 在访客的浏览器里分流，只能跑在你自己域名上的页面。现在的地址是 {url}；发到你的域名后就能新建，旧地址会自动跳到新地址。", { url: o.url })
          : t("A/B 测试由 Ptengine 在访客的浏览器里分流，只能跑在你自己域名上的页面。发到你的域名后就能新建。");
      }
      break;
    case "abtest_no_profile":
      title = t("域名还没归到 Ptengine 档案");
      body =
        p.reason === "no_access"
          ? t("「{host}」所属的 Ptengine 档案没有共享给你。A/B 测试需要档案来分流和统计。", { host })
          : t("「{host}」还没归到 Ptengine 档案。A/B 测试需要档案来分流和统计：给域名选一个档案。", { host });
      break;
    case "abtest_awaiting_registration":
      title = t("等 Ptengine 登记这个域名");
      body = t("档案「{profile}」还没开始采集「{host}」。登记好之后就能新建 A/B 测试。", { profile, host });
      break;
    case "abtest_profile_reconnect":
      title = t("档案需要重新连接");
      body = t("档案「{profile}」需要重新连接，暂时不能新建或发布 A/B 测试。", { profile });
      break;
    case "abtest_plan_excludes_ab":
      title = t("这个档案还不能发布 A/B 测试");
      body = t("档案「{profile}」的 Ptengine 套餐不含 A/B 测试。升级后回到这里就能新建。", { profile });
      break;
    case "abtest_plan_unchecked":
      title = t("这次没能确认档案的套餐");
      body = t("Ptengine 暂时没有回答（{code}），不知道档案「{profile}」的套餐含不含 A/B 测试。稍后重新检查。", { code: p.reason ?? "-", profile });
      break;
    case "abtest_profile_cannot_publish":
      title = t("这个档案还不能发布 A/B 测试");
      body =
        p.reason === "v5_not_enabled"
          ? t("档案「{profile}」要先在 Ptengine 开通新版分析，开通后回到这里重新检查。", { profile })
          : p.reason === "v5_unchecked"
            ? t("还没确认档案「{profile}」能不能用新版分析，重新检查一次。", { profile })
            : t("Ptengine 还没有为档案「{profile}」开放 A/B 测试发布。请联系你的 Ptengine 客户经理开通。", { profile });
      break;
  }
  const doable = p.actions.filter((a) => a.allowed && (!EXTERNAL.has(a.kind) || !!("href" in a && a.href)));
  const buttons = doable.map((a) => ({ action: a, label: prereqActionLabel(a), external: EXTERNAL.has(a.kind) }));
  const lines = [...new Set(p.actions.filter((a) => !a.allowed).map(contactLine))];
  return { title, body, primary: buttons[0] ?? null, secondary: buttons.slice(1), blocked: lines.length ? lines.join(" ") : null };
}

/**
 * A/B 测试自己的前提（档案套餐、新版分析）——不是「接上 Ptengine」那三步（发布到你的域名、域名归到档案、档案开始采集 / 重新连接）。
 * 那三步在「优化」页签顶部的共享卡里说，A/B 测试小节只补说它自己的。
 */
export const abOnlyPrereq = (code: AbTestPrereq["code"]): boolean => code === "abtest_plan_excludes_ab" || code === "abtest_plan_unchecked" || code === "abtest_profile_cannot_publish";

// ── 发布前检查 ──

export type AbCheckKey = "checking" | "no_changes" | "no_goal" | "traffic" | "prereq" | "base_outdated" | "variant" | "unpublished" | "no_hypothesis" | "anti_flicker_off" | "low_win_rate" | "plan_unchecked";
/** id：同一类有多条时区分（版本 B 的每个问题一条） */
export type AbCheck = { key: AbCheckKey; level: "block" | "warn"; title: string; detail: string; id?: string };

/** 版本 B 自己的问题（GET /ab-tests/:id/changes 的 problems / issues）：改动清单的问题与版本 B 的页面检查阻止项 */
export type AbVariantHealth = { baseOutdated: boolean; publishedVersion: number | null; problems: readonly AbDiffProblem[]; issues: readonly LandingPageIssue[] };

const kb = (n: number) => Math.ceil(n / 1024);
/** 页面检查阻止项的说明（与服务端 server/landing-pages/compile.ts blockerText 同一套文案） */
function issueText(rule: string): string {
  switch (rule) {
    case "PLACEHOLDER_UNRESOLVED":
      return t("页面里还有未上传的图片占位");
    case "INLINE_STYLE":
      return t("页面里还有写在元素上的内联样式");
    case "MEDIA_MISSING":
      return t("页面里有图片文件找不到了，请重新上传");
    case "COMPILE_FAILED":
      return t("页面没能生成成品，请在编辑器里检查页面结构");
    case "COMPONENT_MISSING":
      return t("页面用到的组件找不到了（已删除或你没有权限）");
    case "FORM_NOT_PUBLISHED":
      return t("表单还没发布");
    default:
      return t("没通过页面检查（{rule}）", { rule });
  }
}

/** 版本 B 现在发布不了的每一条原因（一条一句；改动清单为空不在这里说——「版本 B 还没有改动」另有一条） */
export function variantProblemLines(h: Pick<AbVariantHealth, "problems" | "issues">): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  for (const p of h.problems) {
    switch (p.kind) {
      case "block_too_large":
        out.push({ id: `size:${p.id}`, text: t("「{name}」改动太大（{kb} KB，一块最多 {limit} KB）：拆成几块", { name: p.name, kb: kb(p.bytes), limit: kb(p.limit) }) });
        break;
      case "changes_too_large":
        out.push({ id: "size", text: t("版本 B 的改动合计太大（{kb} KB，最多 {limit} KB）：少改几块", { kb: kb(p.bytes), limit: kb(p.limit) }) });
        break;
      case "block_unaddressable":
        out.push({ id: `addr:${p.id}`, text: t("「{name}」在页面里对不上唯一的一块：重新放一次这块", { name: p.name }) });
        break;
      case "no_anchor":
        out.push({ id: `anchor:${p.id}`, text: t("新增的「{name}」前后没有能挨着放的块：放到一块没改过的块旁边", { name: p.name }) });
        break;
      case "block_has_script":
        out.push({ id: `script:${p.id}`, text: t("「{name}」里有脚本：访客看版本 B 时脚本不会执行，效果会和编辑器里不一样", { name: p.name }) });
        break;
    }
  }
  const rules = [...new Set(h.issues.filter((i) => i.blocking).map((i) => i.rule))];
  for (const r of rules) out.push({ id: `issue:${r}`, text: t("版本 B：{text}", { text: issueText(r) }) });
  return out;
}

/**
 * 发布前检查（pre-publish checks block vs warn）：
 *   阻止——版本 B 没有改动、没有目标、流量合计不是 100%、档案需要重新连接、档案不能发布（以及页面不在档案域名上等前提不满足）；前提还在查时也先不放行；
 *   提醒——原版有没发布的改动（对照组是线上版本，这些改动不进测试）、没写假设、关了防闪烁、胜率门槛低于默认、这次没能确认套餐（发布时会再查一次）。
 * 返回的顺序：阻止项在前。
 */
export function prePublishChecks(i: {
  changes: number;
  settings: AbTestSettings;
  prereq: Pick<AbTestPrereq, "ok" | "code" | "profile"> | null;
  original: { unpublished: boolean; liveVersion: number | null };
  /** 版本 B 自己的问题与对照组是否过时（还没取到为 null，不算） */
  variant?: AbVariantHealth | null;
  /** 建测试时的线上版本（对照组） */
  baseVersion?: number;
}): AbCheck[] {
  const block: AbCheck[] = [];
  const warn: AbCheck[] = [];
  const tr = i.settings.traffic;
  // 草稿阶段原版发布了新版本：对照组已经不是线上那一版，先对齐（改动清单要按新的线上版本算）
  if (i.variant?.baseOutdated)
    block.push({
      key: "base_outdated",
      level: "block",
      title: t("原版发布了新版本，测试还对着旧的"),
      detail: i.variant.publishedVersion && i.baseVersion ? t("测试的对照组是第 {old} 版，线上现在是第 {now} 版：把版本 B 对齐到新的线上版本再发布。", { old: i.baseVersion, now: i.variant.publishedVersion }) : t("把版本 B 对齐到新的线上版本再发布。"),
    });
  else if (i.variant) for (const l of variantProblemLines(i.variant)) block.push({ key: "variant", level: "block", title: l.text, detail: t("在版本 B 里改好就行，原版照常发布、不受影响。"), id: l.id });
  if (i.changes === 0) block.push({ key: "no_changes", level: "block", title: t("版本 B 还没有改动"), detail: t("先在版本 B 里改要测的块，两版一样就测不出差别。") });
  if (!i.settings.goal) block.push({ key: "no_goal", level: "block", title: t("还没有转化目标"), detail: t("没有目标就算不出哪个版本更好。") });
  if (trafficProblem(tr)) block.push({ key: "traffic", level: "block", title: t("流量合计 {sum}%", { sum: tr.control + tr.b }), detail: t("原版 {c}% + 版本 B {b}%，合计必须是 100%。", { c: tr.control, b: tr.b }) });
  if (!i.prereq) block.push({ key: "checking", level: "block", title: t("正在检查页面与档案"), detail: t("确认页面在你的域名上、档案连接正常、能发布 A/B 测试。") });
  else if (!i.prereq.ok && i.prereq.code === "abtest_plan_unchecked")
    warn.push({ key: "plan_unchecked", level: "warn", title: t("这次没能确认档案的套餐"), detail: t("发布时会再向 Ptengine 确认一次；套餐不含 A/B 测试时发不出去。") });
  else if (!i.prereq.ok)
    block.push({
      key: "prereq",
      level: "block",
      title:
        i.prereq.code === "abtest_profile_reconnect"
          ? t("档案「{name}」需要重新连接", { name: i.prereq.profile?.name ?? "" })
          : i.prereq.code === "abtest_plan_excludes_ab" || i.prereq.code === "abtest_profile_cannot_publish"
            ? t("这个档案还不能发布 A/B 测试")
            : t("页面现在不在可以测试的域名上"),
      detail: t("点「处理」看原因和下一步。"),
    });
  if (i.original.unpublished)
    warn.push({
      key: "unpublished",
      level: "warn",
      title: t("原版有还没发布的改动"),
      detail: i.original.liveVersion
        ? t("测试的原版是线上第 {v} 版，草稿里没发布的改动不会进测试。想一起测，先发布原版。", { v: i.original.liveVersion })
        : t("测试的原版是线上版本，草稿里没发布的改动不会进测试。想一起测，先发布原版。"),
    });
  if (!i.settings.hypothesis.trim()) warn.push({ key: "no_hypothesis", level: "warn", title: t("还没写假设"), detail: t("写下为什么觉得版本 B 会更好，测完回看结论时用得上。") });
  if (!i.settings.antiFlicker) warn.push({ key: "anti_flicker_off", level: "warn", title: t("防闪烁关着"), detail: t("访客可能先看到原版、再跳成版本 B。") });
  if (i.settings.winRule.minWinRate < AB_DEFAULT_WIN_RULE.minWinRate)
    warn.push({ key: "low_win_rate", level: "warn", title: t("胜率门槛低于 {n}%", { n: AB_DEFAULT_WIN_RULE.minWinRate }), detail: t("判出的胜者更可能只是偶然。") });
  return [...block, ...warn];
}
export const publishBlocked = (checks: readonly AbCheck[]) => checks.some((c) => c.level === "block");

// ── 转化目标 ──

/** 下拉里的一项：value 是选择框里的值（form / cta:<data-pt-id> / goal:<编号>） */
export type GoalOption = { value: string; goal: AbGoal; label: string; group: "page" | "ptengine" };
export const goalValue = (g: AbGoal | null): string => (!g ? "" : g.kind === "form_submit" ? "form" : g.kind === "cta_click" ? `cta:${g.ptId}` : `goal:${g.goalId}`);

/**
 * 转化目标的选项：页面上（页面有 Kumi 表单时「Kumi 表单提交」、两版都有的按钮的「点击『…』」）+ 档案里已有的 Ptengine 转化目标（usePageGoal 取到的）。
 * 现在选着的目标不在列表里（按钮删掉了、目标列表没取到）时也留一项，不让选择框变空。
 */
export function goalOptions(i: { hasForm: boolean; buttons: { id: string; label: string }[]; goals: { id: string; label: string }[]; current: AbGoal | null }): GoalOption[] {
  const out: GoalOption[] = [];
  if (i.hasForm) out.push({ value: "form", goal: { kind: "form_submit" }, label: t("Kumi 表单提交"), group: "page" });
  for (const b of i.buttons) out.push({ value: `cta:${b.id}`, goal: { kind: "cta_click", ptId: b.id }, label: t("点击「{name}」", { name: b.label }), group: "page" });
  for (const g of i.goals) out.push({ value: `goal:${g.id}`, goal: { kind: "ptengine_goal", goalId: g.id }, label: g.label, group: "ptengine" });
  const cur = goalValue(i.current);
  if (i.current && !out.some((o) => o.value === cur))
    out.push({
      value: cur,
      goal: i.current,
      label: i.current.kind === "form_submit" ? t("Kumi 表单提交") : i.current.kind === "cta_click" ? t("点击按钮（{id}）", { id: i.current.ptId }) : t("Ptengine 转化目标（{id}）", { id: i.current.goalId }),
      group: i.current.kind === "ptengine_goal" ? "ptengine" : "page",
    });
  return out;
}

/** 目标下面那行说明 */
export function goalHint(g: AbGoal | null): string {
  if (!g) return t("选一个目标：按它算每个版本的达成和胜率。");
  if (g.kind === "form_submit") return t("Kumi 表单提交时同时发给 Ptengine，按这个事件算每个版本的达成。");
  if (g.kind === "cta_click") return t("访客点这个按钮记一次达成（两个版本里都有这个按钮）。");
  return t("按档案里这个 Ptengine 转化目标算每个版本的达成。");
}

// ── 测试进行中时发布页的说明（Task 23） ──

/**
 * 发布页「这页正在 A/B 测试」的说明（host.ts AbPageLive）：没有进入发布的测试 → null。
 * 测试中、没在改流量 / 停止：可以照常发布新版本（测试中的块两版都锁定，发布后版本 B 跟着其余部分一起变），换地址、下线不行；
 * 发布中 / 推全中 / 正在改流量或停止：发布新版本也要等这一步做完。
 */
export function abPageLive(test: { status: AbTestStatus; stage: string | null } | null): import("./host").AbPageLive | null {
  if (!test || !(["publishing", "running", "promoting"] as AbTestStatus[]).includes(test.status)) return null;
  const address = t("这页正在 A/B 测试：结束或推全之后再换地址或下线");
  if (test.status === "running" && !test.stage)
    return { note: t("这页正在 A/B 测试：可以照常发布新版本，测试中的块两个版本都锁定，发布后版本 B 跟着其余部分一起变；换地址、下线要等结束或推全之后。"), address, version: null };
  const version = test.status === "publishing" ? t("这页的 A/B 测试正在发布：等发布做完再发布新版本、换地址或下线") : test.status === "promoting" ? t("这页的 A/B 测试正在推全：等推全做完再发布新版本、换地址或下线") : t("这页的 A/B 测试正在改流量或停止：等这一步做完再发布新版本、换地址或下线");
  return { note: version, address: version, version };
}
