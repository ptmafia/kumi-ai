/**
 * 界面配置资产的前端逻辑（规则在 shared/ui-config.ts，服务端 server/ui-config/）：项的名字、每一版的改动说明、确认卡的标题、
 * 侧栏提上来的项、失效提示。纯逻辑（node 测试直接加载）；会话里确认后的当场生效与「撤回」在 live.ts。
 */
import { allNavItems, moduleNav, type TeamNavItem } from "@/app/sidebarNav";
import { appRouteRef } from "@/features/apps/appMenu";
import type { Route } from "@/app/routes";
import { locale, t } from "@/lib/i18n";
import type { PreviewView } from "../../../shared/cards/types";
import type { Bootstrap } from "../../../shared/types";
import { TODAY_KIND_LABEL, type TodayKind } from "../../../shared/today.ts";
import { WORK_ROLE_LABEL } from "../../../shared/onboarding.ts";
import { diffUiConfig, isTodaySection, type UiArea, type UiChangeNote, type UiConfigCardData, type UiSidebarEntry } from "../../../shared/ui-config.ts";

/** 一项的名字：入口用「工作空间」菜单里的名字，应用用名字（没有时「应用」），首页板块用「今天」设置里的类名 */
export function itemLabel(id: string, labels: Record<string, string> = {}): string {
  if (id.startsWith("nav:")) return allNavItems().find((n) => n.key === id.slice(4))?.label ?? id;
  if (id.startsWith("app:")) return labels[id] ?? t("nav::应用");
  if (isTodaySection(id)) return t(TODAY_KIND_LABEL[id as TodayKind]);
  return id;
}

const sep = () => t("ui::；");

/** 一处改动写成一句（「侧栏加「自动化」」「首页「今天」去掉「指标异常」」） */
function changeText(c: UiChangeNote["changes"][number], labels: Record<string, string>): string {
  const name = itemLabel(c.id, labels);
  if (c.area === "sidebar") return c.mark === "added" ? t("ui::侧栏加「{name}」", { name }) : c.mark === "moved" ? t("ui::侧栏调了「{name}」的位置", { name }) : t("ui::侧栏去掉「{name}」", { name });
  if (c.area === "home") return c.mark === "added" ? t("ui::首页放上「{name}」", { name }) : c.mark === "moved" ? t("ui::首页调了看板「{name}」的位置", { name }) : t("ui::首页拿掉「{name}」", { name });
  return c.mark === "added" ? t("ui::首页显示「{name}」", { name }) : c.mark === "moved" ? t("ui::首页调了「{name}」的位置", { name }) : t("ui::首页去掉「{name}」", { name });
}

/** 一版的改动说明（版本列表）：怎么来的 + 改了什么 */
export function noteText(note: UiChangeNote | null, labels: Record<string, string> = {}): string {
  if (!note) return t("ui::最初的版本");
  const all = { ...labels, ...note.labels };
  const what = note.changes.map((c) => changeText(c, all)).join(sep());
  const head =
    note.action === "undo"
      ? t("ui::撤回上一次修改")
      : note.action === "revert"
        ? t("ui::回退到 v{n}", { n: note.version ?? 0 })
        : note.action === "reset"
          ? t("ui::恢复团队默认")
          : note.action === "use"
            ? t("ui::用了 {name} 的界面", { name: note.from || t("ui::同事") })
            : note.action === "hatch"
              ? t("ui::按「{role}」孵化", { role: note.role ? t(WORK_ROLE_LABEL[note.role]) : "" })
              : "";
  if (!head) return what || t("ui::没有变化");
  return what ? t("ui::{head}：{what}", { head, what }) : head;
}

/** 确认卡的标题与按钮（src/features/conversation/approvalSummary.ts） */
export function uiConfigSummary(preview: PreviewView | undefined, a: Record<string, unknown>): { title: string; facts: string[]; code: never[]; confirm: string } {
  const d = preview?.component === "ui_config" ? (preview.data as unknown as UiConfigCardData) : null;
  const team = (d?.scope ?? a.scope) === "team";
  const action = d?.action ?? (a.action as string | undefined) ?? "change";
  if (action === "undo") return { title: team ? t("ui::撤回团队默认界面的上一次修改") : t("ui::撤回界面修改"), facts: [], code: [], confirm: t("ui::撤回") };
  if (action === "reset") return { title: t("ui::恢复团队默认界面"), facts: [t("ui::清掉你自己对侧栏和首页的改动；以后想改随时再说")], code: [], confirm: t("ui::恢复") };
  const diff = d ? diffUiConfig(d.before, d.after) : null;
  const side = !diff || diff.sidebar.changed;
  const home = !diff || diff.today.changed;
  const where = side && home ? t("ui::侧栏和首页") : side ? t("ui::侧栏") : t("ui::首页「今天」");
  return { title: team ? t("ui::修改团队默认界面：{where}", { where }) : t("ui::修改界面：你的{where}", { where }), facts: [], code: [], confirm: t("ui::应用") };
}

/** 侧栏里提上来的一项（展开的侧栏、图标栏共用） */
export type PromotedItem =
  | { id: string; kind: "nav"; nav: TeamNavItem; count: number }
  | { id: string; kind: "app"; ref: string; name: string; iconUrl?: string };

/** modules：开着的 Kumi 自带模块（null = 还没取到）；关掉的、还没取到时模块入口不显示 */
export function promotedItems(data: Pick<Bootstrap, "ui" | "automations">, modules: readonly string[] | null = null): PromotedItem[] {
  const navs = allNavItems();
  const off = new Set(moduleNav().filter((m) => !modules?.includes(m.module)).map((m) => m.key as string));
  return (data.ui?.sidebar ?? ([] as UiSidebarEntry[])).flatMap((e): PromotedItem[] => {
    if (e.kind === "app") return [{ id: e.id, kind: "app", ref: e.ref, name: e.name, ...(e.iconUrl ? { iconUrl: e.iconUrl } : {}) }];
    if (off.has(e.key)) return [];
    const nav = navs.find((n) => n.key === e.key);
    return nav ? [{ id: e.id, kind: "nav", nav, count: e.key === "automations" ? (data.automations ?? 0) : 0 }] : [];
  });
}
export const promotedActive = (item: PromotedItem, route: Route) => (item.kind === "nav" ? item.nav.active(route) : appRouteRef(route) === item.ref);
export const promotedRoute = (item: PromotedItem): Route => (item.kind === "nav" ? item.nav.route : { name: "app", ref: item.ref as `res:${string}` });

/** 失效提示一次的那句话 */
export function noticeText(items: { area: UiArea; id: string; label?: string }[]): string {
  const names = items.map((x) => (x.label ? x.label : itemLabel(x.id))).slice(0, 3);
  const list = names.map((n) => t("「{name}」", { name: n })).join(locale() === "en" ? ", " : "、");
  return items.length > 3 ? t("ui::你的界面里 {list} 等 {n} 项改动没生效：团队默认变了，或应用打不开了", { list, n: items.length }) : t("ui::你的界面里 {list} 没生效：团队默认变了，或应用打不开了", { list });
}
