import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Lock, Plus, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { api, post, put } from "@/api";
import { go } from "@/app/useRoute";
import { allNavItems } from "@/app/sidebarNav";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AppIcon } from "@/features/apps/AppIcon";
import { formatTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TODAY_KINDS } from "../../../shared/today.ts";
import { areaIds, isRequiredSection, sameUiConfig, sidebarItemOf, UI_NAV_KEYS, UI_PROMOTED_MAX, UI_HOME_PINS_MAX, type UiArea, type UiAssetView, type UiConfig, type UiState } from "../../../shared/ui-config.ts";
import { itemLabel, noteText } from "./model";
import { uiChangedLocally, undoUiChange } from "./live";
import { UiConfigCompare } from "./UiConfigCard";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; view: UiAssetView };

/** 一区换成新的顺序（侧栏存 {kind, key|ref}，首页「今天」存板块 key，首页的看板存应用标识） */
function withArea(c: UiConfig, area: UiArea, ids: string[]): UiConfig {
  if (area === "sidebar") return { ...c, sidebar: { promoted: ids.map((i) => sidebarItemOf(i)!).filter(Boolean) } };
  if (area === "today") return { ...c, today: { sections: ids as UiConfig["today"]["sections"] } };
  const { home: _h, ...rest } = c;
  return ids.length ? { ...rest, home: { pins: ids } } : rest;
}

/**
 * 资产库里的「界面」资产（#/assets/:id，OtherAssetPage 的正文）：页签「版本」「内容」；分享、删除在页头。
 *   - 版本：当前一版在最上面，每一版写清怎么来的、改了什么、谁什么时候；旧版本能「对比」（与当前）、「回退到此」；
 *     个人界面最下面一行是团队默认（「恢复默认」）；
 *   - 内容：同一 schema 的表单（侧栏提上来的入口与应用、首页「今天」的板块，上移 / 下移 / 去掉 / 添加），能改的人才有按钮；
 *   - 别人分享给我的个人界面：顶部「用这份界面」（先看和我现在的对比再确认）。
 * 改完都有「撤回」；改动当场生效（侧栏、首页），新加的短暂高亮。
 */
export function UiConfigAssetView({ assetId, onChanged }: { assetId: string; onChanged: () => void }) {
  const [state, setState] = useState<Load>({ status: "loading" });
  const [tab, setTab] = useState("versions");
  const [comparing, setComparing] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [using, setUsing] = useState(false);
  const load = useCallback(() => {
    api<UiAssetView>(`/ui-config/assets/${encodeURIComponent(assetId)}`)
      .then((view) => setState({ status: "ready", view }))
      .catch((e) => setState({ status: "error", message: (e as Error).message }));
  }, [assetId]);
  useEffect(load, [load]);

  if (state.status === "loading")
    return (
      <div aria-busy="true" aria-label={t("正在加载…")} className="mx-auto flex max-w-[720px] flex-col gap-3">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    );
  if (state.status === "error")
    return (
      <p role="alert" className="m-0 flex flex-wrap items-center gap-2 text-ui text-ink-3">
        {t("ui::界面没能加载：{error}", { error: state.message })}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={load}>
          {t("重试")}
        </Button>
      </p>
    );
  const v = state.view;
  const scopeKey = v.scope;

  /** 改完：重取这一页、全局数据（侧栏、首页）跟着换，提示里带「撤回」 */
  const after = (next: UiState, message: string, added: string[] = []) => {
    load();
    onChanged();
    uiChangedLocally(added);
    const version = scopeKey === "team" ? next.team.version : next.personal.version;
    toast.success(message, { action: { label: t("ui::撤回"), onClick: () => void undoUiChange({ scope: scopeKey, version }).then(load) } });
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const revert = (version: number) => run(async () => after(await post<UiState>(`/ui-config/assets/${encodeURIComponent(assetId)}/revert`, { version }), t("ui::已回退到 v{n}", { n: version })));
  const reset = () => run(async () => after(await post<UiState>("/ui-config/reset", {}), t("ui::已恢复团队默认界面")));

  const canReset = v.mine && v.customized;
  return (
    <div data-ui-config-asset={v.scope} className="mx-auto flex max-w-[720px] flex-col gap-4">
      <p className="m-0 text-ui text-ink-2">
        {v.scope === "team"
          ? t("ui::团队默认：工作空间所有人从它开始，各自的改动叠在上面；团队默认更新后，个人改动照样保留。")
          : v.mine
            ? v.teamVersion
              ? t("ui::你的界面：只记你在团队默认（现在是 v{n}）之上的改动，只影响你自己。", { n: v.teamVersion })
              : t("ui::你的界面：只记你在默认界面之上的改动，只影响你自己。")
            : t("ui::{name} 的界面：只记 TA 在团队默认之上的改动。用这份界面会把这些改动复制成你自己的，之后各改各的。", { name: v.ownerName || t("ui::同事") })}
      </p>
      {!v.mine && v.scope === "me" && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
          <span className="min-w-0 flex-1 text-ui text-ink">{t("ui::想和 TA 一样？")}</span>
          <Button size="sm" variant="primary" data-ui-use onClick={() => setUsing(true)}>
            {t("ui::用这份界面")}
          </Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t("ui::界面")}>
          <TabsTrigger value="versions">{t("版本")}</TabsTrigger>
          <TabsTrigger value="content">{t("内容")}</TabsTrigger>
        </TabsList>
        <TabsContent value="versions" className="pt-3">
          <ol aria-label={t("版本")} className="m-0 flex list-none flex-col p-0">
            <VersionRow
              version={v.version}
              current
              text={noteText(v.note, v.labels)}
              meta={`${formatTime(v.updatedAt)}${v.updatedByName ? ` · ${v.updatedByName}` : ""}`}
              sessionId={v.note?.sessionId}
            />
            {v.versions.map((r) => (
              <VersionRow
                key={r.version}
                version={r.version}
                text={noteText(r.note, v.labels)}
                meta={`${formatTime(r.createdAt)}${r.byName ? ` · ${r.byName}` : ""}`}
                sessionId={r.note?.sessionId}
                comparing={comparing === r.version}
                onCompare={() => setComparing((c) => (c === r.version ? null : r.version))}
                onRevert={v.canEdit && !sameUiConfig(r.config, v.config) ? () => void revert(r.version) : undefined}
                busy={busy}
              >
                {comparing === r.version && (
                  <div className="mt-2">
                    <UiConfigCompare before={r.config} after={v.config} labels={v.labels} beforeTitle={`v${r.version}`} afterTitle={t("ui::当前 v{n}", { n: v.version })} />
                  </div>
                )}
              </VersionRow>
            ))}
            {v.scope === "me" && (
              <li data-ui-team-row className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-soft py-3">
                <span className="w-10 shrink-0 text-caption text-ink-4">—</span>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-ui text-ink-2">{v.teamVersion ? t("ui::团队默认 v{n}", { n: v.teamVersion }) : t("ui::默认界面")}</span>
                  <span className="text-caption text-ink-3">{t("ui::所有者维护；你的改动叠在它上面")}</span>
                </div>
                {canReset && (
                  <Button size="sm" variant="secondary" disabled={busy} data-ui-reset onClick={() => void reset()}>
                    <RotateCcw />
                    {t("ui::恢复默认")}
                  </Button>
                )}
              </li>
            )}
          </ol>
        </TabsContent>
        <TabsContent value="content" className="pt-3">
          <UiConfigEditor view={v} onSaved={(next, added) => after(next, t("ui::界面已保存"), added)} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={using}
        onClose={() => setUsing(false)}
        tone="primary"
        title={t("ui::用 {name} 的界面？", { name: v.ownerName || t("ui::同事") })}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("ui::你自己的改动会换成 TA 的；之后可以撤回，或在你的「界面」里回退。")}</span>
            <UiConfigCompare before={v.mineNow} after={v.config} labels={v.labels} beforeTitle={t("ui::你现在的")} afterTitle={t("ui::用了之后")} />
          </span>
        }
        confirmLabel={t("ui::用这份界面")}
        onConfirm={async () => {
          const next = await post<UiState>(`/ui-config/assets/${encodeURIComponent(assetId)}/use`, {});
          after(next, t("ui::已换成 {name} 的界面", { name: v.ownerName || t("ui::同事") }));
        }}
      />
    </div>
  );
}

function VersionRow({
  version,
  current,
  text,
  meta,
  sessionId,
  comparing,
  onCompare,
  onRevert,
  busy,
  children,
}: {
  version: number;
  current?: boolean;
  text: string;
  meta: string;
  sessionId?: string;
  comparing?: boolean;
  onCompare?: () => void;
  onRevert?: () => void;
  busy?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <li data-ui-version={version} className={cn("flex flex-col border-t border-border-soft py-3 first:border-t-0 first:pt-0")}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <span className="w-10 shrink-0 pt-px text-ui font-semibold text-ink tabular-nums">v{version}</span>
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
          <span className="text-ui break-words text-ink">
            {text}
            {current && <span className="ml-2 inline-flex rounded-full bg-accent-soft px-1.5 py-px align-[1px] text-micro font-medium text-accent-ink">{t("ui::当前")}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-x-1 text-caption text-ink-3">
            {meta}
            {sessionId && (
              <>
                {" · "}
                <Button variant="link" size="sm" className="h-auto p-0 text-caption" onClick={() => go({ name: "chat", sessionId })}>
                  {t("来自会话")}
                </Button>
              </>
            )}
          </span>
        </div>
        {(onCompare || onRevert) && (
          <div className="flex shrink-0 items-center gap-1.5">
            {onCompare && (
              <Button size="sm" variant="ghost" aria-expanded={comparing} aria-label={t("ui::和当前对比 v{n}", { n: version })} onClick={onCompare}>
                {comparing ? t("ui::收起对比") : t("ui::对比")}
              </Button>
            )}
            {onRevert && (
              <Button size="sm" variant="secondary" disabled={busy} aria-label={t("ui::回退到 v{n}", { n: version })} onClick={onRevert}>
                {t("ui::回退到此")}
              </Button>
            )}
          </div>
        )}
      </div>
      {children}
    </li>
  );
}

/** 「内容」：同一 schema 的表单。能改的人有上移 / 下移 / 去掉 / 添加与保存；不能改的人只看 */
function UiConfigEditor({ view, onSaved }: { view: UiAssetView; onSaved: (next: UiState, added: string[]) => void }) {
  const [draft, setDraft] = useState<UiConfig>(view.config);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(view.config), [view]);
  const dirty = !sameUiConfig(draft, view.config);
  const guard = useDiscardGuard({ active: dirty, onDiscard: () => setDraft(view.config) });
  const labels = useMemo(() => {
    const out = { ...view.labels };
    for (const a of view.apps) out[`app:${a.ref}`] = a.name;
    return out;
  }, [view]);
  const options: Record<UiArea, string[]> = {
    sidebar: [...UI_NAV_KEYS.map((k) => `nav:${k}`), ...view.apps.map((a) => `app:${a.ref}`)],
    today: [...TODAY_KINDS],
    home: view.apps.map((a) => `app:${a.ref}`),
  };
  const save = async () => {
    setSaving(true);
    try {
      const next = await put<UiState>("/ui-config", { scope: view.scope, config: draft });
      const was = new Set([...areaIds(view.config, "sidebar"), ...areaIds(view.config, "today"), ...areaIds(view.config, "home")]);
      onSaved(next, [...areaIds(draft, "sidebar"), ...areaIds(draft, "today"), ...areaIds(draft, "home")].filter((id) => !was.has(id)));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };
  const edit = view.canEdit;
  return (
    <div className="flex flex-col gap-5">
      <AreaList
        area="sidebar"
        title={t("ui::侧栏")}
        help={t("ui::「新会话」「等你处理」、会话列表、「工作空间」和账号行始终在侧栏，不能改。下面是从「工作空间」菜单提到侧栏的，最多 {n} 个。", { n: UI_PROMOTED_MAX })}
        empty={t("ui::还没有提到侧栏的入口或应用")}
        ids={areaIds(draft, "sidebar")}
        options={options.sidebar}
        labels={labels}
        edit={edit}
        full={draft.sidebar.promoted.length >= UI_PROMOTED_MAX}
        onChange={(ids) => setDraft((d) => withArea(d, "sidebar", ids))}
      />
      <AreaList
        area="today"
        title={t("today::首页「今天」")}
        help={t("ui::显示哪些板块、按什么顺序。全部显示且没调过顺序时按重要性排。「等你处理的事」「连接需要重新授权」是人必须看到的卡点，只能调顺序、不能去掉。")}
        empty={t("ui::首页不显示「今天」")}
        ids={areaIds(draft, "today")}
        options={options.today}
        labels={labels}
        edit={edit}
        full={false}
        onChange={(ids) => setDraft((d) => withArea(d, "today", ids))}
      />
      <AreaList
        area="home"
        title={t("ui::首页的看板")}
        help={t("ui::放在首页「今天」下面、每天打开就能看的应用，最多 {n} 个。也可以在应用的 ⋯ 菜单里「放到首页」。", { n: UI_HOME_PINS_MAX })}
        empty={t("ui::首页还没有放看板")}
        ids={areaIds(draft, "home")}
        options={options.home}
        labels={labels}
        edit={edit}
        full={areaIds(draft, "home").length >= UI_HOME_PINS_MAX}
        onChange={(ids) => setDraft((d) => withArea(d, "home", ids))}
      />
      {edit ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-soft pt-3">
          {dirty && <span className="mr-auto text-caption text-ink-3">{t("ui::有还没保存的修改")}</span>}
          <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(view.config)}>
            {t("放弃更改")}
          </Button>
          <Button variant="primary" disabled={!dirty || saving} data-ui-save onClick={() => void save()}>
            {saving ? t("保存中…") : t("保存")}
          </Button>
        </div>
      ) : (
        <p className="m-0 text-caption text-ink-3">{view.scope === "team" ? t("ui::只有工作空间所有者能改团队默认；想改自己的，在会话里对 Kumi 说一句就行。") : t("ui::这是别人的界面，只能查看；可以「用这份界面」。")}</p>
      )}
      {guard.dialog}
    </div>
  );
}

/** 一区的有序列表：每项上移 / 下移 / 去掉（图标按钮，读屏名字写清哪一项）；底部「添加」菜单列出还没加的 */
function AreaList({
  area,
  title,
  help,
  empty,
  ids,
  options,
  labels,
  edit,
  full,
  onChange,
}: {
  area: UiArea;
  title: string;
  help: string;
  empty: string;
  ids: string[];
  options: string[];
  labels: Record<string, string>;
  edit: boolean;
  full: boolean;
  onChange: (ids: string[]) => void;
}) {
  const navs = allNavItems();
  const rest = options.filter((o) => !ids.includes(o));
  /** 挪完把焦点留在这一项的同一个按钮上（到头了换另一个方向），键盘可以连着挪 */
  const refocus = (id: string, dir: "up" | "down") =>
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-ui-row="${area}:${CSS.escape(id)}"]`);
      const btn = row?.querySelector<HTMLButtonElement>(`[data-move="${dir}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>("[data-move]:not(:disabled)");
      btn?.focus();
    });
  const move = (i: number, d: -1 | 1) => {
    const next = [...ids];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
    refocus(ids[i], d < 0 ? "up" : "down");
  };
  const icon = (id: string) => {
    if (id.startsWith("nav:")) {
      const n = navs.find((x) => `nav:${x.key}` === id);
      return n ? <n.icon aria-hidden className="size-4 shrink-0 text-ink-3" /> : null;
    }
    if (id.startsWith("app:")) return <AppIcon name={labels[id] ?? ""} />;
    return null;
  };
  return (
    <section aria-labelledby={`ui-area-${area}`} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 id={`ui-area-${area}`} className="m-0 text-ui font-semibold text-ink">
          {title}
        </h3>
        <p className="m-0 text-caption text-ink-3">{help}</p>
      </div>
      {ids.length === 0 ? (
        <p className="m-0 rounded-md border border-dashed border-border-strong px-3 py-2.5 text-caption text-ink-3">{empty}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col divide-y divide-border-soft rounded-md border border-border-soft bg-surface p-0">
          {ids.map((id, i) => {
            const name = itemLabel(id, labels);
            return (
              <li key={id} data-ui-row={`${area}:${id}`} className="flex min-h-10 items-center gap-2.5 py-1 pr-1.5 pl-3">
                <span className="w-4 shrink-0 text-caption text-ink-4 tabular-nums">{i + 1}</span>
                {icon(id)}
                <span className="min-w-0 flex-1 truncate text-ui text-ink">{name}</span>
                {edit && (
                  <span className="flex shrink-0 items-center">
                    <Button variant="ghost" size="icon-sm" data-move="up" disabled={i === 0} aria-label={t("ui::上移「{name}」", { name })} onClick={() => move(i, -1)}>
                      <ArrowUp />
                    </Button>
                    <Button variant="ghost" size="icon-sm" data-move="down" disabled={i === ids.length - 1} aria-label={t("ui::下移「{name}」", { name })} onClick={() => move(i, 1)}>
                      <ArrowDown />
                    </Button>
                    {area === "today" && isRequiredSection(id) ? (
                      <span className="inline-flex size-7 items-center justify-center text-ink-4" title={t("ui::人必须看到的卡点，只能调顺序")}>
                        <Lock aria-hidden className="size-3.5" />
                        <span className="sr-only">{t("ui::人必须看到的卡点，只能调顺序")}</span>
                      </span>
                    ) : (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      data-remove
                      aria-label={t("ui::去掉「{name}」", { name })}
                      onClick={() => {
                        onChange(ids.filter((x) => x !== id));
                        // 焦点交给下一项（没有时上一项、再没有时「添加」）
                        const to = ids[i + 1] ?? ids[i - 1];
                        requestAnimationFrame(() =>
                          (to
                            ? document.querySelector<HTMLElement>(`[data-ui-row="${area}:${CSS.escape(to)}"] [data-remove]`)
                            : document.querySelector<HTMLElement>(`[data-ui-add="${area}"]`)
                          )?.focus(),
                        );
                      }}
                    >
                      <X />
                    </Button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {edit && rest.length > 0 && (
        <div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="sm" data-ui-add={area} disabled={full}>
                <Plus />
                {area === "sidebar" ? t("ui::添加到侧栏") : area === "home" ? t("ui::放一个看板") : t("ui::显示板块")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              {area === "sidebar" ? (
                <>
                  {rest.filter((x) => x.startsWith("nav:")).length > 0 && <DropdownMenuLabel className="text-micro">{t("nav::工作空间")}</DropdownMenuLabel>}
                  {rest
                    .filter((x) => x.startsWith("nav:"))
                    .map((id) => (
                      <DropdownMenuItem key={id} onSelect={() => onChange([...ids, id])} className="gap-2.5">
                        {icon(id)}
                        {itemLabel(id, labels)}
                      </DropdownMenuItem>
                    ))}
                  {rest.some((x) => x.startsWith("app:")) && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel className="text-micro">{t("nav::应用")}</DropdownMenuLabel>
                    </>
                  )}
                  {rest
                    .filter((x) => x.startsWith("app:"))
                    .map((id) => (
                      <DropdownMenuItem key={id} onSelect={() => onChange([...ids, id])} className="gap-2.5">
                        {icon(id)}
                        <span className="min-w-0 truncate">{itemLabel(id, labels)}</span>
                      </DropdownMenuItem>
                    ))}
                </>
              ) : (
                rest.map((id) => (
                  <DropdownMenuItem key={id} onSelect={() => onChange([...ids, id])} className="gap-2.5">
                    {icon(id)}
                    <span className="min-w-0 truncate">{itemLabel(id, labels)}</span>
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          {full && <span className="ml-2 text-caption text-ink-3">{area === "home" ? t("ui::首页最多 {n} 个看板", { n: UI_HOME_PINS_MAX }) : t("ui::侧栏最多 {n} 个", { n: UI_PROMOTED_MAX })}</span>}
        </div>
      )}
    </section>
  );
}
