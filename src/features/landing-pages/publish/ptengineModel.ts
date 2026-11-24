// 落地页「Ptengine 分析」（「数据」页签）与「先接上 Ptengine」前提卡（「数据」「优化」页签）的纯函数（计划 2026-11-22-ptengine-native Task 14；设计 2026-11-22-ptengine-native-design.md §3.1；静态稿 p2-01）：
// 服务端推导的分析状态（server/landing-pages/block-metrics.ts analysisState）→ 标题、状态标签、正文、按钮（第一个是主按钮）、不能做时该找谁；
// 就绪时三项小数字的格式。状态与动作以 shared/landing-pages/block-metrics.ts 为准（比设计表里的七种多：没发布、域名不可用、看不到档案、五种区块配置状态）。
import type { AnalysisAction, AnalysisActionKind, AnalysisState, PageMetricValues } from "../../../../shared/landing-pages/block-metrics.ts";
import { BLOCK_DATA_DELAY_MIN } from "../../../../shared/landing-pages/block-metrics.ts";
import { displayHost } from "@/features/domains/model";
import { reconnectReason } from "@/features/ptengine/reasons";
import { formatDuration } from "@/lib/format";
import { locale, localeTag, t } from "@/lib/i18n";
import type { Tone } from "@/components/StatusPill";

/** 一个按钮：external = 外部链接（Ptengine，新标签页打开，带 ↗） */
export type AnalysisButton = { kind: AnalysisActionKind; label: string; external: boolean; action: AnalysisAction };

export type AnalysisCopy = {
  /** 就绪 / 采集中 / 连接失效时是「Ptengine 分析」；其余未就绪时是「用 Ptengine 分析这个页面」 */
  title: string;
  pill: { tone: Tone; label: string } | null;
  body: string;
  /** 调用者能点的按钮（第一个是主按钮） */
  buttons: AnalysisButton[];
  /** 不能点的那几步该找谁（「请档案的管理者 Mika 重新连接」）；没有为 null */
  blocked: string | null;
  /** 显示页面整体的三项小数字（访客、平均停留、转化率）：此刻取得到数（level 不是 none），采集中刚上线时不显示 */
  numbers: boolean;
  /** 这一版有区块数据在采集（就绪后的脚注：区块配置随每次发布自动更新） */
  blocksNote: string | null;
};

/** 按钮文案（同一个动作在各状态下叫法一致） */
export function actionLabel(kind: AnalysisActionKind, s: Pick<AnalysisState, "state" | "pending" | "kept">): string {
  switch (kind) {
    case "publish":
      return t("发布");
    case "publish_to_domain":
      return t("发布到我的域名");
    case "open_domain":
      return t("处理域名");
    case "choose_profile":
      return t("选择档案");
    case "request_access":
      return t("申请查看权限");
    case "reconnect":
      return t("重新连接");
    case "open_ptengine_settings":
      return t("打开 Ptengine 档案设置");
    case "recheck_registration":
      return t("已在 Ptengine 添加，重新检查");
    case "enable_v5":
      return t("到 Ptengine 开通");
    case "recheck_v5":
      return t("开通了，重新检查");
    case "takeover_blocks":
      return s.kept ? t("改为接管") : t("接管");
    case "keep_blocks":
      return t("保留");
    case "open_heatmap":
      return t("打开热图");
    case "retry_blocks":
      return s.state === "blocks_denied" ? t("用我的权限写入") : s.state === "blocks_pending" ? t("写入区块配置") : t("重试");
    case "view_data":
      return t("在编辑器里看区块数据");
    case "open_ptengine":
      return t("在 Ptengine 打开");
  }
}

/** 不能做时找谁（联系人名字取不到时写「有权限的人」） */
function blockedLine(a: AnalysisAction, s: Pick<AnalysisState, "kept">): string {
  const name = a.contact?.name?.trim();
  if (a.needs === "login") return t("打开热图需要登录 Kumi。");
  switch (a.kind) {
    case "publish":
    case "publish_to_domain":
      return name ? t("你没有这个页面的编辑权限，请 {name} 发布。", { name }) : t("你没有这个页面的编辑权限，请有编辑权限的人发布。");
    case "open_domain":
    case "recheck_registration":
      return name ? t("你看不到这个域名，请域名的所有者 {name} 处理。", { name }) : t("你看不到这个域名，请域名的所有者处理。");
    case "choose_profile":
      return name ? t("选择档案需要域名的编辑权限，请 {name} 处理。", { name }) : t("选择档案需要域名的编辑权限，请域名的所有者处理。");
    case "request_access":
      return name ? t("请 {name} 把这个档案共享给你。", { name }) : t("请工作空间的所有者把这个档案共享给你。");
    case "reconnect":
      return name ? t("请档案的管理者 {name} 重新连接。", { name }) : t("请档案的管理者重新连接。");
    case "open_heatmap":
      return name ? t("打开热图会生成一个分享链接，需要页面的编辑权限，请 {name} 打开。", { name }) : t("打开热图会生成一个分享链接，需要页面的编辑权限，请有编辑权限的人打开。");
    case "takeover_blocks":
      if (s.kept) return name ? t("改为接管需要页面与档案的编辑权限，请 {name} 处理。", { name }) : t("改为接管需要页面与档案的编辑权限，请档案的所有者处理。");
      return name ? t("这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请 {name} 处理。", { name }) : t("这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请档案的所有者处理。");
    case "keep_blocks":
    case "retry_blocks":
      return name ? t("这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请 {name} 处理。", { name }) : t("这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请档案的所有者处理。");
    default:
      return name ? t("请 {name} 处理。", { name }) : t("请有权限的人处理。");
  }
}

/** 区块配置没写进去的原因（blocks_denied / blocks_failed 的 reason） */
export function blockReason(state: AnalysisState["state"], reason: string | null, profile: string): string {
  if (state === "blocks_denied") {
    if (reason === "no_user") return t("发布这一版的人已经不在工作空间里");
    if (reason === "role") return t("发布这一版的人不是编辑者");
    if (reason === "profile_edit") return t("发布这一版的人没有档案「{name}」的编辑权限", { name: profile });
    return t("发布这一版的人没有写这个档案的权限");
  }
  if (reason === "measure_timeout") return t("量区块位置超时了（页面加载太慢）");
  if (reason === "measure_crash") return t("量区块位置时页面没能正常打开");
  if (reason === "measure_unavailable") return t("量区块位置的服务暂时不可用");
  if (reason === "SAVE_REJECTED") return t("Ptengine 没有接受这份区块配置");
  if (reason === "reconnect") return t("档案「{name}」需要重新连接", { name: profile });
  return reason ? t("写入时出错（{code}）", { code: reason }) : t("写入时出错");
}

const EXTERNAL = new Set<AnalysisActionKind>(["open_ptengine_settings", "enable_v5", "open_ptengine"]);

/**
 * 状态 → 文案与按钮（state to copy and primary action）。
 * o.domains：这个部署能不能发到客户域名（平台没配齐自定义域名时「发布到我的域名」不给按钮，说清楚）。
 * o.now：现在（采集中写「约 HH:mm 后」用）。
 */
export function analysisCopy(s: AnalysisState, o: { domains: boolean; now?: number } = { domains: true }): AnalysisCopy {
  const host = s.domain ? displayHost(s.domain.host).primary : "";
  const profile = s.profile?.name ?? "";
  const unready = t("用 Ptengine 分析这个页面");
  const named = t("Ptengine 分析");
  const buttonsOf = (acts: AnalysisAction[]) =>
    acts.filter((a) => a.allowed && (a.kind !== "publish_to_domain" || o.domains) && (!EXTERNAL.has(a.kind) || !!a.href)).map((a) => ({ kind: a.kind, label: actionLabel(a.kind, s), external: EXTERNAL.has(a.kind), action: a }));
  const blockedOf = (acts: AnalysisAction[]) => {
    const lines = [...new Set(acts.filter((a) => !a.allowed).map((a) => blockedLine(a, s)))];
    return lines.length ? lines.join(" ") : null;
  };
  const base = { buttons: buttonsOf(s.actions), blocked: blockedOf(s.actions), numbers: s.level !== "none", blocksNote: null as string | null };
  switch (s.state) {
    case "not_published":
      return { ...base, title: unready, pill: null, body: t("页面发到你的域名后，Ptengine 自动开始采集：访客怎么看、看到哪里流失，会回到编辑器和本体里。") };
    case "kumi_address":
      return {
        ...base,
        title: unready,
        pill: null,
        body: o.domains
          ? t("Ptengine 只能采集你自己域名上的页面。发到你的域名后，热图、区块数据会回到编辑器和本体，不用再到处找数。")
          : t("Ptengine 只能采集你自己域名上的页面；这个 Kumi 还没开通自定义域名，开通后就能把页面发到你的域名。"),
      };
    case "domain_issue":
      return { ...base, title: unready, pill: { tone: "warn", label: t("域名不可用") }, body: t("页面所在的 {host} 现在不可用，访客打不开，Ptengine 也采集不到。处理好后会自动恢复。", { host }) };
    case "no_profile":
      return { ...base, title: unready, pill: null, body: t("把 {host} 归到一个 Ptengine 档案后就开始采集：上面的页面会在后台带上那个档案的追踪代码，不用重新发布。", { host }) };
    case "no_access":
      return { ...base, title: unready, pill: null, body: t("{host} 上的访问计入一个你还没有查看权限的 Ptengine 档案，所以这里看不到数据。", { host }) };
    case "reconnect":
      return {
        ...base,
        title: named,
        pill: { tone: "err", label: t("连接已失效") },
        body: [t("追踪代码照常在页面上采集，但 Kumi 暂时取不到「{name}」的数据。", { name: profile }), reconnectReason(s.reason), base.buttons.length ? t("重新登录一次 Ptengine 就能恢复。") : ""].filter(Boolean).join(sentenceGap()),
      };
    case "awaiting_registration":
      return {
        ...base,
        title: unready,
        pill: { tone: "warn", label: t("等待登记") },
        body: t("追踪代码已装上。在 Ptengine 档案「{name}」的设置里加上 {host}，这个页面的访问才会被采集；加好后不用重新发布。", { name: profile, host }),
      };
    case "v5_not_enabled":
      return { ...base, title: unready, pill: null, body: t("访问已在采集。区块数据（每一块看到多少、停多久、在哪里流失）需要档案「{name}」开通 Ptengine 新版分析。", { name: profile }) };
    case "blocks_pending":
      return s.pending
        ? { ...base, title: named, pill: { tone: "info", label: t("正在准备") }, body: t("访问已在采集，正在把这一版的区块位置写进 Ptengine，通常几分钟内完成；先看页面整体的数。") }
        : { ...base, title: named, pill: { tone: "warn", label: t("区块配置没写") }, body: t("访问已在采集。这一版的区块位置还没写进 Ptengine，写进去后才有每一块的数据。") };
    case "blocks_waiting_ptengine":
      return { ...base, title: named, pill: { tone: "info", label: t("页面级数据") }, body: t("访问已在采集，先看页面整体的数。每一块的数据要等 Ptengine 开放区块配置写入，开放后发布时自动写好，不用你操作。") };
    case "blocks_conflict":
      // 有人选了保留：结论记在服务端，大家看到同一句；保留期间不写入，能接管的人可以改为接管
      if (s.kept)
        return {
          ...base,
          title: named,
          pill: { tone: "neutral", label: t("已保留原有配置") },
          body: s.kept.by
            ? t("已保留你在 Ptengine 的区块配置（{name} 选的），Kumi 不会覆盖它，这页只看页面整体的数。想换成 Kumi 的区块：在 Ptengine 删掉原来的配置后点「改为接管」，或直接接管（整份覆盖）。", { name: s.kept.by })
            : t("已保留你在 Ptengine 的区块配置，Kumi 不会覆盖它，这页只看页面整体的数。想换成 Kumi 的区块：在 Ptengine 删掉原来的配置后点「改为接管」，或直接接管（整份覆盖）。"),
        };
      return {
        ...base,
        title: named,
        pill: { tone: "warn", label: t("需要你决定") },
        body: t("Ptengine 里这个地址已经有一份不是 Kumi 写的区块配置。接管：按这一版的区块整份覆盖它；保留：不动它，这页只看页面整体的数。"),
      };
    case "blocks_denied":
      return { ...base, title: named, pill: { tone: "warn", label: t("区块配置没写") }, body: t("访问已在采集，先看页面整体的数。区块配置没写进 Ptengine：{reason}。", { reason: blockReason(s.state, s.reason, profile) }) };
    case "blocks_failed":
      return { ...base, title: named, pill: { tone: "err", label: t("区块配置没写") }, body: t("访问已在采集，先看页面整体的数。区块配置没写进 Ptengine：{reason}。", { reason: blockReason(s.state, s.reason, profile) }) };
    case "collecting": {
      const at = s.readyAt ? new Date(s.readyAt).toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit" }) : null;
      return {
        ...base,
        numbers: false,
        title: named,
        pill: { tone: "info", label: t("已开始采集") },
        body: at
          ? t("第 {v} 版已上线，区块配置已写好。通常 {n} 分钟后有区块数据（约 {time}），到时这里和编辑器会自动显示。", { v: s.version ?? 0, n: BLOCK_DATA_DELAY_MIN, time: at })
          : t("第 {v} 版已上线，区块配置已写好。通常 {n} 分钟后有区块数据，到时这里和编辑器会自动显示。", { v: s.version ?? 0, n: BLOCK_DATA_DELAY_MIN }),
      };
    }
    case "ready":
      return {
        ...base,
        title: named,
        pill: null,
        body: "",
        blocksNote: s.blocks ? t("区块配置随每次发布自动更新（{n} 个区块）。", { n: s.blocks }) : null,
      };
  }
}

/** 把几句话接成一段：中文、日文直接接，英文句子之间空一格 */
export const sentenceGap = () => (locale() === "en" ? " " : "");

/** 三项小数字的格式（取不到 / 没选转化目标时是「—」） */
export function metricText(p: PageMetricValues | null, which: "visitors" | "duration" | "conversion"): string {
  if (!p) return "—";
  if (which === "visitors") return Math.round(p.visitors).toLocaleString(localeTag());
  if (which === "duration") return formatDuration(Math.max(0, p.avgDurationSec) * 1000);
  if (p.conversionRate == null) return "—";
  const pct = p.conversionRate * 100;
  return `${pct.toLocaleString(localeTag(), { maximumFractionDigits: pct < 10 ? 1 : 0, minimumFractionDigits: 0 })}%`;
}

/** 「第 3 版上线以来（2 天）」：上线到现在按整天算，不满一天写「今天」 */
export function sinceLine(s: Pick<AnalysisState, "version" | "publishedAt">, now = Date.now()): string {
  const v = s.version ?? 0;
  if (!s.publishedAt) return t("第 {v} 版上线以来", { v });
  const days = Math.floor((now - s.publishedAt) / 86_400_000);
  return days < 1 ? t("第 {v} 版上线以来（今天）", { v }) : t("第 {v} 版上线以来（{n} 天）", { v, n: days });
}

/** Kumi 表单提交的事件名：档案里同名的转化目标默认用来算转化率（与服务端冻结时的排序同一口径） */
// 默认目标的算法与服务端（Agent 的区块数据工具）同一份：shared/landing-pages/block-metrics.ts
import { KUMI_FORM_SUBMIT } from "../../../../shared/landing-pages/block-metrics.ts";
export { defaultGoal, KUMI_FORM_SUBMIT } from "../../../../shared/landing-pages/block-metrics.ts";

/** 转化目标显示名：Kumi 表单提交的事件名换成人话，其余照 Ptengine 里的名字（没名字写编号） */
export const goalLabel = (g: { id: string; name: string }) => (g.name === KUMI_FORM_SUBMIT ? t("Kumi 表单提交") : g.name || g.id);


/** 下一次自动刷新状态的时间（毫秒后）：后台正在写区块配置 → 5 秒；采集中 → 到预计时间；等登记 / 未开通 → 60 秒（人在 Ptengine 那边操作）；其余不刷 */
export function refreshDelay(s: AnalysisState, now = Date.now()): number | null {
  if (s.state === "blocks_pending" && s.pending) return 5_000;
  if (s.state === "collecting" && s.readyAt) return Math.max(1_000, Math.min(s.readyAt - now + 1_000, 30 * 60_000));
  if (s.state === "awaiting_registration" || s.state === "v5_not_enabled" || s.state === "domain_issue") return 60_000;
  return null;
}

// ── 接上 Ptengine 的前提（「优化」页签顶部、「数据」页签的共享卡） ──

/** 接上 Ptengine 的三步：1 发布到你的域名 → 2 域名归到档案 → 3 档案开始采集 */
export type ConnectStep = 1 | 2 | 3;

/**
 * 页面还差哪一步才算接上 Ptengine（A/B 测试、站内触达、Ptengine 数据共同的前提）；已接上（之后是新版分析、区块配置这些数据侧的事）为 null。
 * 连接失效算第 3 步：档案在，但 Kumi 现在拿不到它的数据、也不能在它上面投放。
 */
export function connectStep(s: AnalysisState["state"]): ConnectStep | null {
  switch (s) {
    case "not_published":
    case "kumi_address":
    case "domain_issue":
      return 1;
    case "no_profile":
    case "no_access":
      return 2;
    case "awaiting_registration":
    case "reconnect":
      return 3;
    default:
      return null;
  }
}

/** 三步的名字（卡上的步骤条） */
export const connectStepLabels = (): [string, string, string] => [t("发布到你的域名"), t("域名归到档案"), t("档案开始采集")];

/** 卡上这一步的标题（与 A/B 测试前提说明同一套说法） */
export function connectTitle(s: AnalysisState["state"]): string {
  switch (s) {
    case "domain_issue":
      return t("页面所在的域名现在不可用");
    case "no_profile":
      return t("域名还没归到 Ptengine 档案");
    case "no_access":
      return t("域名所属的 Ptengine 档案没有共享给你");
    case "awaiting_registration":
      return t("等 Ptengine 登记这个域名");
    case "reconnect":
      return t("档案需要重新连接");
    default:
      return t("先把页面发布到你的域名");
  }
}
