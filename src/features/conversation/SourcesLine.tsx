/**
 * 回答上方的「用到：」一行与来源面板（单一主助手设计 §3.2「出处」、§4.2；效果图 03a / 03b）：
 * - 一行：「用到：」+ 每个出处一个小标签（本体 · DTC 投放 / 资产 · 双11复盘 / 记忆 · 你偏好先给结论），同类多于 2 个折叠成「本体 · 3 个」；
 *   末尾「来源 ⌄」，点开在这一行下面展开来源面板，按钮变成「收起来源 ⌃」；点任何一个标签也展开。
 * - 面板：每个出处一行——图标、「本体 · X」+ 版本、用到了什么（指标 / 对象 / 读取 / 引用 / 关于你）、右侧「打开」（本体、资产）或「管理」（记忆）。
 * - 没有用到任何来源时整行不显示。出处来自 sources_used 事件（server/engine/sources.ts）与会话详情的 runs[].sources。
 */
import { useId, useState } from "react";
import { BookOpen, Brain, ChevronDown, ChevronUp, FileText, GraduationCap, Network, type LucideIcon } from "lucide-react";
import { go } from "@/app/useRoute";
import { cn } from "@/lib/utils";
import { joinList, locale, t } from "@/lib/i18n";
import { coreDisplayName } from "../../../shared/ontology/core-titles.ts";
import { msg } from "../../../shared/i18n/index.ts";
import { sourceChips, type SourceChip, type SourceKind, type SourceRef } from "../../../shared/sources";
import { isLearnKind, learnTargetLabel } from "../../../shared/learn.ts";
import { formatDay } from "@/lib/format";

const ICON: Record<SourceKind, LucideIcon> = { ontology: Network, asset: FileText, memory: Brain, help: BookOpen, learned: GraduationCap };
const KIND_LABEL: Record<SourceKind, string> = { ontology: msg("sources::本体"), asset: msg("sources::资产"), memory: msg("sources::记忆"), help: msg("sources::帮助中心"), learned: msg("learn::学到的") };

/** 一个标签的文字：「本体·DTC 投放」；折叠的：「本体·3 个」 */
export function chipLabel(c: SourceChip): string {
  return c.folded ? t("{kind}·{n} 个", { kind: t(KIND_LABEL[c.kind]), n: c.items.length }) : t("{kind}·{name}", { kind: t(KIND_LABEL[c.kind]), name: c.items[0].name });
}

/** 标签上的本体版本（UX 审查 #25）：单个本体标签带「v3」，与来源面板一致；折叠的、没有版本的不带 */
export const chipVersion = (c: SourceChip): string | null => (!c.folded && c.kind === "ontology" && c.items[0].version ? `v${c.items[0].version}` : null);

const ASSET_KIND: Record<string, string> = {
  page: msg("页面"),
  file: msg("文件"),
  message: msg("消息"),
  table: msg("数据表"),
  app: msg("应用"),
  ontology: msg("本体"),
  conversation: msg("对话"),
  folder: msg("目录"),
};

/** 面板里一个出处的说明（一到两行） */
export function sourceDetail(s: SourceRef): string[] {
  const d = s.detail ?? [];
  if (s.kind === "ontology") {
    const metrics = d.filter((x) => x.startsWith("metric:")).map((x) => x.slice(7));
    const types = d.filter((x) => x.startsWith("type:")).map((x) => x.slice(5));
    const used = [metrics.length ? t("指标：{list}", { list: joinList(metrics) }) : "", types.length ? t("对象：{list}", { list: joinList(types) }) : ""].filter(Boolean);
    return [used.length ? used.join(t("sources::；")) : t("查看了定义"), s.layer === "core" ? t("公共本体") : t("sources::场景本体")];
  }
  if (s.kind === "asset") {
    const how = d.includes("mention") ? t("你在消息里引用了它") : d.includes("query") ? t("查询了数据") : t("读取了内容");
    const kind = s.assetKind && ASSET_KIND[s.assetKind] ? t(ASSET_KIND[s.assetKind]) : undefined;
    return kind ? [how, kind] : [how];
  }
  if (s.kind === "help") return [t("引用了帮助中心的原文"), t("Kumi 的公开使用说明")];
  // 学一下学来的（设计 docs/superpowers/specs/2026-10-26-l-design.md §5）：写进哪 · 来自哪份原文 · 哪天；原话
  if (s.kind === "learned") {
    const l = s.learn;
    if (!l) return [t("learn::学一下学来的")];
    const target = isLearnKind(l.kind) ? t(learnTargetLabel(l.kind)) : t("learn::学一下学来的");
    return [
      t("learn::{target} · 来自「{source}」· {date}", { target, source: l.source, date: formatDay(l.at) }),
      l.paragraph ? t("learn::第 {n} 段：「{quote}」", { n: l.paragraph, quote: l.quote }) : t("learn::原话：「{quote}」", { quote: l.quote }),
    ];
  }
  return [d.includes("search") ? t("按你的问题检索到的记忆") : t("关于你的记忆，每次对话都会带上"), t("从你的会话里记下，只对你生效")];
}

/** 帮助中心页面的地址：只认 http(s)（出处来自事件数据，不信任别的协议） */
export const helpUrlOf = (s: SourceRef): string | null => (s.kind === "help" && typeof s.url === "string" && /^https?:\/\//i.test(s.url) ? s.url : null);

function openSource(s: SourceRef) {
  if (s.kind === "help") {
    const url = helpUrlOf(s);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  if (s.kind === "ontology") return go(s.layer === "core" ? { name: "ontologyCore" } : { name: "ontologyScene", id: s.id });
  if (s.kind === "asset") return go({ name: "asset", assetId: s.id });
  if (s.kind === "learned") return s.learn?.assetId ? go({ name: "asset", assetId: s.learn.assetId }) : undefined;
  return go({ name: "settings", tab: "personalization" });
}

/** 来源面板（可静态渲染测试） */
export function SourcesPanel({ sources, onOpen = openSource }: { sources: SourceRef[]; onOpen?: (s: SourceRef) => void }) {
  return (
    <ul data-sources-panel className="m-0 flex list-none flex-col divide-y divide-divider overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
      {sources.map((s) => {
        const Icon = ICON[s.kind];
        const [first, ...rest] = sourceDetail(s);
        return (
          <li key={`${s.kind}:${s.id}`} data-source={s.kind} className="flex items-start gap-3 px-3 py-2.5">
            <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-2 text-ink-2">
              <Icon className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5 text-ui text-ink">
                <span className={cn("min-w-0", s.kind === "learned" ? "break-words" : "truncate")} data-user-content>
                  {t("{kind} · {name}", { kind: t(KIND_LABEL[s.kind]), name: s.name })}
                </span>
                {s.kind === "ontology" && !!s.version && <span className="shrink-0 rounded-xs bg-ok-bg px-1.5 text-micro text-ok-fg">v{s.version}</span>}
              </div>
              <div className="text-caption text-ink-3">{first}</div>
              {rest.map((x) => (
                <div key={x} className="text-caption text-ink-3">
                  {x}
                </div>
              ))}
            </div>
            {/* 会话主人的个人记忆（别人看时服务端已遮住，id 以 private: 开头）：没有可打开的 */}
            {!(s.kind === "memory" && s.id.startsWith("private:")) && !(s.kind === "help" && !helpUrlOf(s)) && !(s.kind === "learned" && !s.learn?.assetId) && (
              <button type="button" className="relative hit-area shrink-0 rounded-xs px-1.5 py-0.5 text-caption text-ink-2 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus" onClick={() => onOpen(s)}>
                {s.kind === "memory" ? t("管理") : s.kind === "learned" ? t("learn::打开原文") : t("打开")}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 「用到：」一行 + 来源面板；没有来源时不显示 */
export function SourcesLine({ sources: raw, defaultOpen = false }: { sources: SourceRef[] | undefined; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  if (!raw?.length) return null;
  // 公共本体的默认名按界面语言显示（门槛 K04、一致性审查附录 A-34）：英日界面不出现「公共本体」
  const sources = raw.map((s) => (s.kind === "ontology" && s.layer === "core" ? { ...s, name: coreDisplayName(s.name, locale()) } : s));
  const chips = sourceChips(sources);
  return (
    <div data-sources-line className="flex min-w-0 flex-col gap-2">
      {/* 「来源」与标签在同一行（UX 审查 #25）：标签多了在自己的区里换行，「来源」固定在第一行末尾 */}
      <div className="flex min-w-0 items-start gap-1.5 text-caption text-ink-3">
        <span className="shrink-0 py-0.5">{t("用到：")}</span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {chips.map((c) => {
          const Icon = ICON[c.kind];
          return (
            <button
              key={`${c.kind}:${c.folded ? "folded" : c.items[0].id}`}
              type="button"
              data-source-chip={c.kind}
              title={c.folded ? joinList(c.items.map((s) => s.name)) : undefined}
              className={cn("relative hit-area inline-flex max-w-[16rem] min-w-0 items-center gap-1 rounded-xs px-1.5 py-0.5 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus", c.kind === "learned" ? "bg-info-bg text-info-fg hover:bg-info-bg hover:text-info-fg hover:brightness-95" : "bg-surface-2 text-ink-2")}
              onClick={() => setOpen(true)}
            >
              <Icon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate" data-user-content>
                {chipLabel(c)}
              </span>
              {chipVersion(c) && (
                <span className="shrink-0 tabular-nums text-ink-3" data-source-version>
                  {chipVersion(c)}
                </span>
              )}
            </button>
          );
        })}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          className={cn("relative hit-area inline-flex shrink-0 items-center gap-0.5 rounded-xs px-1 py-0.5 outline-none hover:bg-hover hover:text-ink focus-visible:shadow-focus")}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t("收起来源") : t("来源")}
          {open ? <ChevronUp aria-hidden className="size-3.5" /> : <ChevronDown aria-hidden className="size-3.5" />}
        </button>
      </div>
      {open && (
        <div id={panelId}>
          <SourcesPanel sources={sources} />
        </div>
      )}
    </div>
  );
}
