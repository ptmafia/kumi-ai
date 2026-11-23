import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { toHash } from "@/app/routes";
import { joinList, t } from "@/lib/i18n";
import type { ApiError } from "@/lib/apiClient";
import { Section, SettingRow } from "@/features/forms/publish/ui";
import type { DomainListItem, DomainPageRef, DomainRoutingInput } from "../../../shared/domains/api.ts";
import { listDomains, setDomainRouting, type DomainView } from "./api";
import { HelpLink } from "./DomainStatus";
import { displayHost, redirectTargets, routingErrorField } from "./model";

/** Radix Select 的值不能是空串：「不跳转」「默认 404 页」用这个 */
const NONE = "__none";

/**
 * 域名的访问设置（域名详情左栏，设计 2026-11-22-native-p1-no-compromise C2 / C4）：
 *   - 跳转到另一个域名：只能选同一工作空间另一个已连接、自己不再跳转的域名；设了之后整域 301（保留路径与查询串），这个域名上不能发页面；
 *     有在线页面时不能设（先下线或换地址）。改了马上生效，toast 可撤销，也可「取消跳转」。
 *   - 404 页：选一个发布在这个域名上的页面，找不到的路径显示它（状态码 404）；页面下线 / 换地址时服务端自动改回默认。
 *   - 跳到这个域名的别的域名（redirectedFrom）列在最上面，点了去那个域名。
 * 错误码就地写在对应那一行（routingErrorField）。
 */
export function DomainRouting({ view, onView }: { view: DomainView; onView: (v: DomainView) => void }) {
  const canEdit = view.permission !== "view";
  const [list, setList] = useState<DomainListItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "redirect" | "notFound">(null);
  const [errors, setErrors] = useState<{ redirect?: string; notFound?: string }>({});
  // 撤销回来时可能已经换到别的域名的详情：只在还是同一个域名时更新界面
  const currentId = useRef(view.id);
  currentId.current = view.id;
  const triggers = { redirect: useRef<HTMLButtonElement>(null), notFound: useRef<HTMLButtonElement>(null) };
  const load = useCallback(() => {
    setListError(null);
    listDomains().then(
      (r) => setList(r.items),
      (e) => setListError((e as Error).message),
    );
  }, []);
  // 跳转目标要工作空间的域名列表；别处改了跳转（详情刷新）时重取，免得下拉里还是旧的
  useEffect(load, [load, view.redirectHost, view.redirectedFrom.length]);

  const host = displayHost(view.host, view.unicode).primary;
  const live = view.pages.length + view.hiddenPages;
  const targets = list ? redirectTargets(list, view.id) : [];
  const shown = (h: string) => displayHost(h).primary;

  /** 改设置：成功后 toast 可撤销（把这一项改回原值）；失败按错误码写在那一行 */
  const apply = async (field: "redirect" | "notFound", body: DomainRoutingInput, done: (v: DomainView) => string, undo: DomainRoutingInput) => {
    setBusy(field);
    setErrors({});
    try {
      const v = await setDomainRouting(view.id, body);
      if (v.id === currentId.current) onView(v);
      // 点的按钮随结果消失（「取消跳转」）时焦点回到这一行的下拉
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) triggers[field].current?.focus();
      });
      toast.success(done(v), {
        action: {
          label: t("undo::撤销"),
          onClick: () =>
            void setDomainRouting(view.id, undo).then(
              (back) => {
                if (back.id === currentId.current) onView(back);
                toast.success(t("已改回原来的设置"));
              },
              (e) => toast.error(t("没能改回：{error}", { error: (e as Error).message })),
            ),
        },
      });
    } catch (e) {
      const err = e as ApiError;
      const at = routingErrorField(err.code) ?? field;
      // 还有在线页面：列出看得到的页面名字
      const pages = err.code === "domain_has_pages" && Array.isArray(err.details?.pages) ? (err.details!.pages as DomainPageRef[]).map((p) => p.name) : [];
      setErrors({ [at]: pages.length ? t("{error}（{pages}）", { error: err.message, pages: joinList(pages) }) : err.message });
    } finally {
      setBusy(null);
    }
  };

  const pickRedirect = (value: string) => {
    if (busy) return;
    const next = value === NONE ? null : value;
    if (next === view.redirectHost) return;
    const prev = view.redirectHost;
    void apply(
      "redirect",
      { redirectHost: next },
      () => (next ? t("已设置：{from} 跳转到 {to}", { from: host, to: shown(next) }) : t("已取消 {host} 的跳转", { host })),
      { redirectHost: prev },
    );
  };
  const pickNotFound = (value: string) => {
    if (busy) return;
    const next = value === NONE ? null : value;
    if (next === (view.notFoundPage?.id ?? null)) return;
    const prev = view.notFoundPage?.id ?? null;
    void apply(
      "notFound",
      { notFoundPageId: next },
      (v) => (v.notFoundPage ? t("404 页改成了「{name}」", { name: v.notFoundPage.name }) : t("404 页改回默认")),
      { notFoundPageId: prev },
    );
  };

  // 跳转这一行的说明
  let redirectHint: React.ReactNode;
  if (view.redirectHost) redirectHint = t("访客打开 {host} 的任何路径都会跳到 {to} 的同一路径（301）。这个域名上不能发页面。", { host, to: shown(view.redirectHost) });
  // 已有域名跳到这里：这个域名再跳就成了连跳（服务端 domain_redirected_here）
  else if (view.redirectedFrom.length) redirectHint = t("有域名正跳转到这里（{hosts}）：这个域名不能再跳转。要换目标，先把它们改成直接跳到别处或取消。", { hosts: joinList(view.redirectedFrom.map(shown)) });
  else if (live) redirectHint = t("这个域名上有 {n} 个在线页面：先把它们下线或换到别的地址，才能设跳转。", { n: live });
  else if (list && !targets.length) redirectHint = t("还没有别的已连接域名可选：先接入另一个域名，例如 www 或根域名。");
  else redirectHint = t("常用于 www 与根域名二选一：访客打开这个域名时跳到选中的域名，保留路径。");
  // 保存中不禁用下拉（禁用会让焦点丢掉）：pick 里挡掉重复改动
  const redirectLocked = !canEdit || (!view.redirectHost && (!!live || view.redirectedFrom.length > 0 || !list || !targets.length));
  // 已设的跳转目标不在可选列表里（目标后来自己也设了跳转等）：照样显示当前值
  const redirectOptions = view.redirectHost && !targets.some((o) => o.host === view.redirectHost) ? [{ host: view.redirectHost, label: shown(view.redirectHost) }, ...targets] : targets;

  // 404 页这一行
  let notFoundHint: React.ReactNode;
  if (view.redirectHost) notFoundHint = t("设了跳转，这个域名不显示自己的页面。");
  else if (view.notFoundPage) notFoundHint = t("找不到的路径显示「{name}」，状态码仍是 404；这一页在 {path} 上照常能打开，不进站点地图。下线或换地址时自动改回默认。", { name: view.notFoundPage.name, path: view.notFoundPage.path || "/" });
  else if (!view.pages.length) notFoundHint = t("先发布一个页面到这个域名，才能选它作 404 页。现在找不到的路径显示中性的 404 页（不带品牌）。");
  else notFoundHint = t("找不到的路径现在显示中性的 404 页（不带品牌）；可以换成发布在这个域名上的一个页面。");
  const notFoundLocked = !canEdit || !!view.redirectHost || !view.pages.length;
  // 来源域名（跳到这里的）：按主机名找到 id，可以点过去
  const fromLinks = view.redirectedFrom.map((h) => ({ host: h, id: list?.find((d) => d.host === h)?.id ?? null }));

  return (
    <Section title={t("访问设置")} description={t("整域跳转，以及访客打开不存在的路径时看到什么。")}>
      <div className="flex min-w-0 flex-col gap-3" data-domain-routing>
        {fromLinks.length > 0 && (
          <p className="m-0 text-caption text-ink-2 [overflow-wrap:anywhere]" data-domain-redirected-from>
            {t("跳到这里的域名：")}
            {fromLinks.map((f, i) => (
              <span key={f.host}>
                {i > 0 && t("、")}
                {f.id ? (
                  <Button variant="link" size="sm" className="align-baseline" asChild>
                    <a href={toHash({ name: "asset", assetId: f.id })}>{shown(f.host)}</a>
                  </Button>
                ) : (
                  <span data-user-content>{shown(f.host)}</span>
                )}
              </span>
            ))}
          </p>
        )}
        <SettingRow
          label={t("跳转到另一个域名")}
          htmlFor={`domain-redirect-${view.id}`}
          hint={
            <span className="flex flex-col gap-1" data-domain-redirect-hint>
              <span className="[overflow-wrap:anywhere]">{redirectHint}</span>
              {errors.redirect && (
                <span role="alert" className="text-err-fg [overflow-wrap:anywhere]" data-domain-routing-error="redirect">
                  {errors.redirect}
                </span>
              )}
              {listError && (
                <span role="alert" className="text-err-fg">
                  {t("域名列表没取到：{error}", { error: listError })}{" "}
                  <Button variant="link" size="sm" className="align-baseline" onClick={load}>
                    {t("重试")}
                  </Button>
                </span>
              )}
            </span>
          }
        >
          {busy === "redirect" && <Spinner className="size-3.5" label={t("正在保存…")} />}
          <Select value={view.redirectHost ?? NONE} onValueChange={pickRedirect} disabled={redirectLocked}>
            <SelectTrigger ref={triggers.redirect} id={`domain-redirect-${view.id}`} className="w-56" data-domain-redirect>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("domain::不跳转")}</SelectItem>
              {redirectOptions.length > 0 && <SelectSeparator />}
              {redirectOptions.map((o) => (
                <SelectItem key={o.host} value={o.host}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
        {view.redirectHost && canEdit && (
          <div className="-mt-1 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => pickRedirect(NONE)} data-domain-redirect-cancel>
              {t("取消跳转")}
            </Button>
            <HelpLink anchor="redirect" />
          </div>
        )}
        <SettingRow
          label={t("404 页")}
          htmlFor={`domain-404-${view.id}`}
          hint={
            <span className="flex flex-col gap-1" data-domain-404-hint>
              <span className="[overflow-wrap:anywhere]">{notFoundHint}</span>
              {errors.notFound && (
                <span role="alert" className="text-err-fg [overflow-wrap:anywhere]" data-domain-routing-error="notFound">
                  {errors.notFound}
                </span>
              )}
            </span>
          }
        >
          {busy === "notFound" && <Spinner className="size-3.5" label={t("正在保存…")} />}
          <Select value={view.notFoundPage?.id ?? NONE} onValueChange={pickNotFound} disabled={notFoundLocked}>
            <SelectTrigger ref={triggers.notFound} id={`domain-404-${view.id}`} className="w-56" data-domain-404>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("默认 404 页")}</SelectItem>
              {view.pages.length > 0 && <SelectSeparator />}
              {[...view.pages]
                .sort((a, b) => (a.path || "/").localeCompare(b.path || "/"))
                .map((p) => (
                  <SelectItem key={p.id} value={p.id} hint={p.path || "/"}>
                    {p.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </SettingRow>
      </div>
    </Section>
  );
}
