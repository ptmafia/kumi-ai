import { ShieldCheck } from "lucide-react";
import type { AppDetail } from "../../../shared/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { AgentCombobox } from "@/components/AgentCombobox";
import { Spinner } from "@/components/ui/spinner";
import { AppIcon } from "./AppIcon";
import { t } from "@/lib/i18n";

/**
 * 授权页（spec 2026-10-06 §3 / §4.2）：第一次打开、新版本多申请了权限、或有 Agent 插槽没绑定时显示。
 * 列出每项权限的说明；每个插槽选一个自己空间里的 Agent。确认 = 授权当前 manifest 申请的全部权限。
 */
export function AppConsentView({
  detail,
  bindings,
  onBind,
  busy,
  onConfirm,
  onCancel,
  pin,
  onPin,
}: {
  detail: AppDetail;
  bindings: Record<string, string>;
  onBind: (slot: string, agentId: string) => void;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** K-39：第一次安装时是否固定（让用户选；固定的应用在「工作空间」菜单里） */
  pin?: boolean;
  onPin?: (v: boolean) => void;
}) {
  const update = detail.install.installed;
  const slots = Object.entries(detail.manifest.agents);
  const bound = (slot: string) => bindings[slot] ?? detail.install.agentBindings[slot];
  // K-39：什么权限都不申请、也不给 Agent 提供工具的应用，标题直接说它只是一个页面（不再写「会以你的身份」）
  const plainPage = !update && detail.permissions.length === 0 && detail.manifest.tools.length === 0;
  const ready = slots.every(([slot]) => !!bound(slot)) && (slots.length === 0 || detail.agents.length > 0);
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-5 px-6 py-12">
      <div className="flex items-center gap-3">
        <AppIcon name={detail.name} iconUrl={detail.iconUrl} className="size-12 rounded-xl text-heading" />
        <div className="min-w-0">
          <h1 className="m-0 truncate font-serif text-title font-semibold text-ink">{detail.name}</h1>
          <p className="m-0 text-caption text-ink-3">
            {detail.ownerName || t("未知作者")} · v{detail.version}
          </p>
        </div>
      </div>
      {detail.description && <p className="m-0 text-ui text-ink-2">{detail.description}</p>}
      <section className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface-2 p-4">
        <p className="m-0 flex items-center gap-1.5 text-ui font-medium text-ink">
          <ShieldCheck className="size-4" />
          {plainPage
            ? t("这个应用只是一个页面，不会代你做任何操作")
            : !update
            ? t("这个应用会以你的身份：")
            : detail.install.pendingScopes.length > 0
              ? t("新版本申请了新的权限")
              : detail.install.toolsChanged
                ? t("新版本给 Agent 的工具或它能访问的外部网站有变化；确认前，Agent 暂时不能用这些工具")
                : t("请为应用重新选择 Agent（之前选的已不可用）")}
        </p>
        {detail.permissions.length === 0 ? (
          !plainPage && <p className="m-0 text-caption text-ink-3">{t("不需要访问你的数据。")}</p>
        ) : (
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-ink-2">
            {detail.permissions.map((p) => (
              <li key={p.scope} className={detail.install.pendingScopes.includes(p.scope) ? "" : "text-ink-3"}>
                {p.label}
                {update && !detail.install.pendingScopes.includes(p.scope) && t("（已授权）")}
              </li>
            ))}
          </ul>
        )}
        {detail.manifest.tools.length > 0 && (
          <p className="m-0 text-ui text-ink-2">
            {detail.manifest.tools.length === 1
              ? t("还提供 1 个工具给 Agent 用（{tools}）；装好后在「权限」里选择哪些 Agent 可以用。", { tools: detail.manifest.tools[0].description })
              : t("还提供 {n} 个工具给 Agent 用（{tools}）；装好后在「权限」里选择哪些 Agent 可以用。", {
                  n: detail.manifest.tools.length,
                  tools: detail.manifest.tools.map((tool) => tool.description).join(t("、")),
                })}
            {detail.manifest.network.length > 0 && t(" 工具可以访问：{hosts}。", { hosts: detail.manifest.network.join(t("、")) })}
          </p>
        )}
        <p className="m-0 text-caption text-ink-3">{t("应用拿不到你的任何密钥；Agent 需要你确认的操作仍会在 Kumi 里请你确认。")}</p>
      </section>
      {slots.length > 0 && (
        <section className="flex flex-col gap-3">
          <p className="m-0 text-ui font-medium text-ink">{t("为应用选择 Agent")}</p>
          <p className="m-0 text-caption text-ink-3">{t("应用会以你的身份和这个 Agent 对话，用的是它的模型和工具，会产生对应的模型费用。之后要换，先卸载再重新安装。")}</p>
          {detail.agents.length === 0 && <p className="m-0 text-caption text-warn-fg">{t("这个工作空间还没有 Agent，请先在「Agent」里新建一个。")}</p>}
          {slots.map(([slot, s]) => (
            <label key={slot} className="flex flex-col gap-1.5 text-caption text-ink-3">
              {s.description || t("应用要用的 Agent（{slot}）", { slot })}
              <AgentCombobox label={t("为「{name}」选择 Agent", { name: s.description || slot })} placeholder={t("选择一个 Agent")} value={bound(slot) ?? ""} onChange={(v) => onBind(slot, v)} agents={detail.agents} />
            </label>
          ))}
        </section>
      )}
      {!update && onPin && (
        <label className="flex items-start gap-2 text-ui text-ink-2">
          <Checkbox className="mt-0.5" checked={pin !== false} onCheckedChange={(v) => onPin(!!v)} />
          <span className="flex flex-col gap-0.5">
            {t("固定")}
            <span className="text-caption text-ink-3">{t("固定后出现在「工作空间」菜单，也可以让 Kumi 把它提到侧栏。")}</span>
          </span>
        </label>
      )}
      {/* 操作右对齐、取消在主按钮左边（docs/ui-patterns.md「按钮位置」） */}
      <div className="flex items-center justify-end gap-2">
        {!ready && !busy && slots.length > 0 && <span className="text-caption text-ink-3">{t("先为每一项选择一个 Agent")}</span>}
        <Button variant="ghost" onClick={onCancel}>
          {t("取消")}
        </Button>
        <Button onClick={onConfirm} disabled={!ready || busy}>
          {busy && <Spinner label={t("处理中…")} className="size-3.5" />}
          {update ? t("确认并打开") : t("安装并打开")}
        </Button>
      </div>
    </div>
  );
}
