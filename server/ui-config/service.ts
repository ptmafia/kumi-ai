// 界面配置资产（设计 docs/superpowers/specs/2026-10-24-ui-config-asset-design.md；纯规则在 shared/ui-config.ts）。
// 存储：资产类型 ui_config，明细表 asset_ui_configs。团队默认每个工作空间一份（所有者改，成员可查看），个人界面每人一份（只存补丁、默认私有）。
// 版本沿用资产版本（updateAsset 先把改之前的存进 asset_versions）：当前版本号 = 存档数 + 1。
// 写一律走这里：先按角色与归属检查，再用 system 身份写（团队默认的资产所有者可能已经转让、查看者也能改自己的界面）。
import { In, IsNull } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Assets, AssetUiConfigs, Users } from "../db/entities.ts";
import { fail, type Context } from "../store.ts";
import { assetVersion, assetVersions, createAsset, getAsset, updateAsset } from "../assets/repo.ts";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import {
  applyUiPatch,
  diffUiPatch,
  ignoredSignature,
  noteOf,
  parseUiConfig,
  parseUiPatch,
  productDefaultUiConfig,
  sameUiConfig,
  sidebarItemOf,
  uiStamp,
  applyUiChanges,
  areaIds,
  UI_HOME_PINS_MAX,
  type UiArea,
  type UiHomePin,
  UiConfigError,
  UI_PROMOTED_MAX,
  type UiChangeNote,
  type UiConfig,
  type UiNoteAction,
  type UiPatch,
  type UiAssetView,
  type UiSidebarEntry,
  type UiState,
  withNewTodaySections,
} from "../../shared/ui-config.ts";
import { TODAY_KINDS } from "../../shared/today.ts";

export type UiScope = "me" | "team";
type LayerContent = { config: UiConfig } | { patch: UiPatch };
const sys = (ctx: Context): Context => ({ ...ctx, system: true });

/** data.known：存下这份团队默认时产品有哪些「今天」板块（之后新加的板块读的时候补进来，withNewTodaySections） */
type Layer = { assetId: string; locatorId: string; version: number; ownerId: string; updatedAt: number; updatedBy: string; createdAt: number; createdBy: string; data: { config?: unknown; patch?: unknown; note?: UiChangeNote | null; known?: string[] }; noticeAck: string };

async function layerOf(workspaceId: string, scope: "team" | "personal", userId: string): Promise<Layer | null> {
  const details = await repo(AssetUiConfigs).find({ where: { workspaceId, scope, userId } });
  if (!details.length) return null;
  const asset = await repo(Assets).findOne({ where: { workspaceId, kind: "ui_config", locatorId: In(details.map((d) => d.id)), deletedAt: IsNull() }, order: { createdAt: "DESC" } });
  if (!asset) return null;
  const d = details.find((x) => x.id === asset.locatorId)!;
  let content: Layer["data"] = {};
  try {
    content = JSON.parse(d.content || "{}");
  } catch {
    content = {};
  }
  return { assetId: asset.id, locatorId: d.id, version: Number(asset.version) + 1, ownerId: asset.ownerId, updatedAt: Number(asset.updatedAt), updatedBy: asset.updatedBy, createdAt: Number(asset.createdAt), createdBy: asset.createdBy, data: content, noticeAck: d.noticeAck ?? "" };
}

const teamLayer = (ctx: Context) => layerOf(ctx.workspaceId, "team", "");

/** 团队默认（孵化用）：有没有、第几版、内容、这一版怎么来的（hatch = 上手时孵化出来的）；没有 null */
export async function teamUiInfo(ctx: Context): Promise<{ assetId: string; version: number; config: UiConfig; action: UiNoteAction | null } | null> {
  const l = await teamLayer(ctx);
  return l ? { assetId: l.assetId, version: l.version, config: teamConfigOf(l), action: l.data.note?.action ?? null } : null;
}
const personalLayer = (ctx: Context) => layerOf(ctx.workspaceId, "personal", ctx.userId);

/** 团队默认（坏数据当产品默认） */
const teamConfigOf = (l: Layer | null): UiConfig => {
  if (!l) return productDefaultUiConfig();
  try {
    // 存下之后产品新加的板块（例如「广告落地页」）补进来，存下时就有、被去掉的不补
    return withNewTodaySections(parseUiConfig(l.data.config), Array.isArray(l.data.known) ? l.data.known : undefined);
  } catch {
    return productDefaultUiConfig();
  }
};
const patchOf = (l: Layer | null): UiPatch => {
  if (!l) return { ops: [] };
  try {
    return parseUiPatch(l.data.patch);
  } catch {
    return { ops: [] };
  }
};

export const canEditTeam = (ctx: Context) => ctx.role === "owner" && !ctx.apiKeyId;
function requireTeam(ctx: Context) {
  if (!canEditTeam(ctx)) fail(403, "只有工作空间所有者能改团队默认的界面；可以只改你自己的");
}

/** 应用项：当前用户打得开就给名字与图标，打不开 null（删了、不再分享、下架） */
async function appEntry(ctx: Context, ref: string): Promise<{ name: string; iconUrl?: string } | null> {
  try {
    const { loadApp } = await import("../engine/apps/installs.ts");
    const app = await loadApp({ ...ctx, trusted: false }, ref as never);
    if (!app.available) return null;
    return { name: app.name, ...(app.iconData ? { iconUrl: app.iconData } : {}) };
  } catch {
    return null;
  }
}

type Effective = {
  team: Layer | null;
  personal: Layer | null;
  base: UiConfig;
  config: UiConfig;
  sidebar: UiSidebarEntry[];
  ignored: { op: string; area: UiArea; item: string }[];
  /** 团队默认里这个人打不开的应用（侧栏里不画）：他存自己的界面时原样放回，不当成他去掉的 */
  hidden: string[];
  /** 首页放上来的看板（打得开的，带名字） */
  home: UiHomePin[];
  /** 团队默认首页里这个人打不开的看板：同 hidden，存自己的界面时放回 */
  hiddenHome: string[];
};

/** 生效 = 团队默认 ⊕ 个人补丁；侧栏里打不开的应用拿掉（个人加的记进失效，团队默认里的静默拿掉） */
async function effectiveOf(ctx: Context): Promise<Effective> {
  const [team, personal] = await Promise.all([teamLayer(ctx), personalLayer(ctx)]);
  const base = teamConfigOf(team);
  const patch = patchOf(personal);
  const { config, ignored } = applyUiPatch(base, patch);
  const added = new Set(patch.ops.filter((o) => o.op !== "remove" && o.area === "sidebar").map((o) => o.item));
  const sidebar: UiSidebarEntry[] = [];
  const out: UiConfig = { ...config, sidebar: { promoted: [] } };
  const lost: Effective["ignored"] = [...ignored];
  const hidden: string[] = [];
  for (const item of config.sidebar.promoted) {
    if (item.kind === "nav") {
      sidebar.push({ id: `nav:${item.key}`, kind: "nav", key: item.key });
      out.sidebar.promoted.push(item);
      continue;
    }
    const app = await appEntry(ctx, item.ref);
    if (!app) {
      if (added.has(`app:${item.ref}`)) lost.push({ op: "add", area: "sidebar", item: `app:${item.ref}` });
      else hidden.push(`app:${item.ref}`);
      continue;
    }
    sidebar.push({ id: `app:${item.ref}`, kind: "app", ref: item.ref, ...app });
    out.sidebar.promoted.push(item);
  }
  // 首页的看板：打不开的（删了、不再分享、下架）不画；自己放的记进失效，团队默认里的静默拿掉
  const home: UiHomePin[] = [];
  const hiddenHome: string[] = [];
  const addedHome = new Set(patch.ops.filter((o) => o.op !== "remove" && o.area === "home").map((o) => o.item));
  for (const id of areaIds(config, "home")) {
    const ref = id.slice(4);
    const app = await appEntry(ctx, ref);
    if (!app) {
      if (addedHome.has(id)) lost.push({ op: "add", area: "home", item: id });
      else hiddenHome.push(id);
      continue;
    }
    home.push({ id, ref, ...app });
  }
  if (home.length) out.home = { pins: home.map((x) => x.id) };
  else delete out.home;
  return { team, personal, base, config: out, sidebar, ignored: lost, hidden, home, hiddenHome };
}

/** 生效的界面（首页「今天」排序、工具说明用） */
export async function effectiveUiConfig(ctx: Context): Promise<UiConfig> {
  return (await effectiveOf(ctx)).config;
}

/** 应用名（版本说明、失效提示里写名字） */
function labelsOf(sidebar: UiSidebarEntry[], prior?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...prior };
  for (const e of sidebar) if (e.kind === "app") out[e.id] = e.name;
  return out;
}

/** bootstrap 的 ui */
export async function uiStateFor(ctx: Context): Promise<UiState> {
  const e = await effectiveOf(ctx);
  const signature = ignoredSignature(e.ignored);
  const labels = (e.personal?.data.note?.labels ?? {}) as Record<string, string>;
  return {
    effective: e.config,
    sidebar: e.sidebar,
    home: e.home,
    team: { assetId: e.team?.assetId ?? null, version: e.team?.version ?? 0 },
    personal: { assetId: e.personal?.assetId ?? null, version: e.personal?.version ?? 0, customized: patchOf(e.personal).ops.length > 0 },
    canEditTeam: canEditTeam(ctx),
    stamp: uiStamp(e.config),
    ...(signature && signature !== e.personal?.noticeAck ? { notice: { signature, items: e.ignored.map((o) => ({ area: o.area, id: o.item, ...(labels[o.item] ? { label: labels[o.item] } : {}) })) } } : {}),
  };
}

/** 失效提示看过了：记下签名，同一组不再提示 */
export async function ackUiNotice(ctx: Context, signature: unknown): Promise<{ ok: true }> {
  const p = await personalLayer(ctx);
  if (p && typeof signature === "string" && signature.length <= 4000) await repo(AssetUiConfigs).update({ id: p.locatorId }, { noticeAck: signature });
  return { ok: true };
}

async function localeOf(userId: string): Promise<Locale> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, locale: true } });
  return u?.locale === "en" || u?.locale === "ja" ? u.locale : "zh";
}
async function userName(userId: string): Promise<string> {
  const u = await repo(Users).findOne({ where: { id: userId }, select: { id: true, name: true, email: true } });
  return u?.name || u?.email || "";
}

/** 写一层（新建或改；改的时候旧的进版本历史） */
async function writeLayer(ctx: Context, scope: UiScope, content: LayerContent, note: UiChangeNote): Promise<void> {
  const existing = scope === "team" ? await teamLayer(ctx) : await personalLayer(ctx);
  const data = scope === "team" ? { scope: "team", ...content, known: [...TODAY_KINDS], note } : { scope: "personal", userId: ctx.userId, ...content, note };
  if (existing) {
    await updateAsset(sys(ctx), existing.assetId, { data });
    return;
  }
  const locale = await localeOf(ctx.userId);
  const name = scope === "team" ? translate(locale, "团队默认界面") : translate(locale, "{name} 的界面", { name: (await userName(ctx.userId)) || translate(locale, "我") });
  await createAsset(sys(ctx), "ui_config", name, data, { visibility: scope === "team" ? "view" : "private", ownerId: ctx.userId });
}

/** 把团队默认里这个人打不开的应用放回原来的位置（排在默认里它前面那一项后面），再和团队默认比出补丁；放不下（超上限）就不放 */
export function withHidden(target: UiConfig, e: Pick<Effective, "hidden" | "base"> & { hiddenHome?: string[] }): UiConfig {
  // 首页：团队默认里他打不开的看板按原来的先后放回（放不下就不放）
  const lostHome = (e.hiddenHome ?? []).filter((h) => !areaIds(target, "home").includes(h));
  if (lostHome.length) {
    const pins = [...areaIds(target, "home")];
    for (const h of lostHome) if (pins.length < UI_HOME_PINS_MAX) pins.splice(Math.min(areaIds(e.base, "home").indexOf(h), pins.length), 0, h);
    target = { ...target, home: { pins } };
  }
  if (!e.hidden.length) return target;
  const base = e.base.sidebar.promoted.map((x) => (x.kind === "nav" ? `nav:${x.key}` : `app:${x.ref}`));
  let ids = target.sidebar.promoted.map((x) => (x.kind === "nav" ? `nav:${x.key}` : `app:${x.ref}`));
  for (const h of e.hidden) {
    if (ids.includes(h) || ids.length >= UI_PROMOTED_MAX) continue;
    const before = base.slice(0, base.indexOf(h)).reverse().find((x) => ids.includes(x));
    const at = before ? ids.indexOf(before) + 1 : 0;
    ids = [...ids.slice(0, at), h, ...ids.slice(at)];
  }
  return { ...target, sidebar: { promoted: ids.map((i) => sidebarItemOf(i)!).filter(Boolean) } };
}

/** 资产页给当前用户看的样子：他打不开的应用不列（表单保存时由 withHidden 放回） */
async function visibleTo(ctx: Context, c: UiConfig): Promise<UiConfig> {
  const promoted: UiConfig["sidebar"]["promoted"] = [];
  for (const x of c.sidebar.promoted) if (x.kind === "nav" || (await appEntry(ctx, x.ref))) promoted.push(x);
  const pins: string[] = [];
  for (const id of areaIds(c, "home")) if (await appEntry(ctx, id.slice(4))) pins.push(id);
  const { home: _h, ...rest } = c;
  return { ...rest, sidebar: { promoted }, ...(pins.length ? { home: { pins } } : {}) };
}

/** 新加的应用必须是这个人打得开的（团队默认按所有者自己的权限看） */
async function checkApps(ctx: Context, before: UiConfig, target: UiConfig) {
  const had = new Set(before.sidebar.promoted.map((x) => (x.kind === "app" ? x.ref : "")));
  for (const x of target.sidebar.promoted) if (x.kind === "app" && !had.has(x.ref) && !(await appEntry(ctx, x.ref))) fail(400, "找不到这个应用，或你打不开它：{ref}", { ref: x.ref });
  const hadHome = new Set(areaIds(before, "home"));
  for (const id of areaIds(target, "home")) if (!hadHome.has(id) && !(await appEntry(ctx, id.slice(4)))) fail(400, "找不到这个应用，或你打不开它：{ref}", { ref: id.slice(4) });
}

const asBad = (e: unknown): never => {
  if (e instanceof UiConfigError) fail(400, e.message);
  throw e;
};

/** 现在的样子（工具出卡、表单用）：scope = me 是我的生效界面，team 是团队默认 */
export async function currentFor(ctx: Context, scope: UiScope): Promise<{ config: UiConfig; sidebar: UiSidebarEntry[]; version: number; teamVersion: number }> {
  const e = await effectiveOf(ctx);
  if (scope === "me") return { config: e.config, sidebar: e.sidebar, version: e.personal?.version ?? 0, teamVersion: e.team?.version ?? 0 };
  const sidebar: UiSidebarEntry[] = [];
  for (const x of e.base.sidebar.promoted) {
    if (x.kind === "nav") sidebar.push({ id: `nav:${x.key}`, kind: "nav", key: x.key });
    else {
      const app = await appEntry(ctx, x.ref);
      sidebar.push({ id: `app:${x.ref}`, kind: "app", ref: x.ref, name: app?.name ?? x.ref, ...(app?.iconUrl ? { iconUrl: app.iconUrl } : {}) });
    }
  }
  return { config: e.base, sidebar, version: e.team?.version ?? 0, teamVersion: e.team?.version ?? 0 };
}

/**
 * 把界面改成 target（会话里确认后、资产页表单保存）：team 只有所有者；me 存成相对团队默认的最小补丁。
 * 和现在一样时不写新版本。返回新的状态。
 */
export async function saveUi(ctx: Context, scope: UiScope, rawTarget: unknown, o: { action?: UiNoteAction; sessionId?: string; extra?: Partial<UiChangeNote> } = {}): Promise<UiState> {
  if (scope === "team") requireTeam(ctx);
  let target: UiConfig;
  try {
    target = parseUiConfig(rawTarget);
  } catch (e) {
    return asBad(e);
  }
  const e = await effectiveOf(ctx);
  const before = scope === "team" ? e.base : e.config;
  await checkApps(ctx, before, target);
  if (sameUiConfig(before, target)) return uiStateFor(ctx);
  const labels = labelsOf(e.sidebar, e.personal?.data.note?.labels);
  for (const x of target.sidebar.promoted) if (x.kind === "app" && !labels[`app:${x.ref}`]) labels[`app:${x.ref}`] = (await appEntry(ctx, x.ref))?.name ?? x.ref;
  for (const x of e.home) labels[x.id] = x.name;
  for (const id of areaIds(target, "home")) if (!labels[id]) labels[id] = (await appEntry(ctx, id.slice(4)))?.name ?? id.slice(4);
  const note = noteOf(before, target, o.action ?? "change", { labels, ...(o.sessionId ? { sessionId: o.sessionId } : {}), ...o.extra });
  if (scope === "team") await writeLayer(ctx, "team", { config: target }, note);
  else await writeLayer(ctx, "me", { patch: diffUiPatch(e.base, withHidden(target, e)) }, note);
  return uiStateFor(ctx);
}

/**
 * 「放到首页 / 从首页拿掉」（应用 ⋯ 菜单，h 流 2.5）：只改我的界面（个人补丁，新的一版、能撤回）。
 * 已经在 / 本来就不在：原样返回；满了：400「首页最多放 2 个看板，先拿掉一个」；打不开的应用：404。
 */
export async function pinHome(ctx: Context, ref: string, pinned: boolean): Promise<UiState> {
  const id = `app:${ref}`;
  if (sidebarItemOf(id)?.kind !== "app") fail(400, "不是应用：{ref}", { ref });
  const e = await effectiveOf(ctx);
  const has = areaIds(e.config, "home").includes(id);
  if (pinned === has) return uiStateFor(ctx);
  if (pinned && !(await appEntry(ctx, ref))) fail(404, "找不到这个应用，或你打不开它：{ref}", { ref });
  if (pinned && areaIds(e.config, "home").length >= UI_HOME_PINS_MAX) fail(400, "首页最多放 2 个看板，先拿掉一个");
  let target: UiConfig;
  try {
    target = applyUiChanges(e.config, [{ op: pinned ? "add" : "remove", area: "home", item: id }]);
  } catch (err) {
    return asBad(err);
  }
  return saveUi(ctx, "me", target, { action: "change" });
}

/** 恢复团队默认：清空个人补丁（新的一版） */
export async function resetUi(ctx: Context): Promise<UiState> {
  const e = await effectiveOf(ctx);
  if (!e.personal || !patchOf(e.personal).ops.length) return uiStateFor(ctx);
  await writeLayer(ctx, "me", { patch: { ops: [] } }, noteOf(e.config, e.base, "reset", { labels: labelsOf(e.sidebar, e.personal.data.note?.labels) }));
  return uiStateFor(ctx);
}

/**
 * 撤回最近一次修改：回到上一版（存档里最新的那份）；没有存档时个人界面 = 恢复团队默认、团队默认 = 回到产品默认。
 * expect：界面上「撤回」对应的版本号——中间又改过了就不撤，告诉人去资产库回退。
 */
export async function undoUi(ctx: Context, scope: UiScope, expect?: number): Promise<UiState> {
  if (scope === "team") requireTeam(ctx);
  const plan = await planUndo(ctx, scope);
  if (!plan) fail(409, "没有可以撤回的界面修改");
  if (expect !== undefined && plan!.layer.version !== expect) fail(409, "界面之后又改过了，撤回不了这一次；可以在资产库的「界面」里回退到某一版");
  await writeLayer(ctx, scope, plan!.content, noteOf(plan!.before, plan!.after, "undo", { labels: plan!.labels }));
  return uiStateFor(ctx);
}

/** 撤回会变成什么样（会话里撤回时出对比卡用）；没有可撤回的 null */
export async function planUndo(ctx: Context, scope: UiScope): Promise<{ layer: Layer; content: LayerContent; before: UiConfig; after: UiConfig; labels: Record<string, string> } | null> {
  const layer = scope === "team" ? await teamLayer(ctx) : await personalLayer(ctx);
  if (!layer) return null;
  const e = await effectiveOf(ctx);
  const prev = (await assetVersions(sys(ctx), layer.assetId))[0];
  const content: LayerContent = prev
    ? scope === "team"
      ? { config: teamConfigOf({ ...layer, data: prev.data }) }
      : { patch: patchOf({ ...layer, data: prev.data }) }
    : scope === "team"
      ? { config: productDefaultUiConfig() }
      : { patch: { ops: [] } };
  const after = "config" in content ? content.config : applyUiPatch(e.base, content.patch).config;
  return { layer, content, before: scope === "team" ? e.base : e.config, after, labels: labelsOf(e.sidebar, layer.data.note?.labels) };
}

/** 这份界面资产是谁的、我能不能改 */
async function assetLayer(ctx: Context, assetId: string): Promise<{ scope: UiScope; layer: Layer; mine: boolean }> {
  const a = await getAsset(ctx, assetId, { kinds: ["ui_config"] });
  const d = a.data as { scope?: string; userId?: string };
  const scope: UiScope = d.scope === "team" ? "team" : "me";
  const layer = await layerOf(ctx.workspaceId, d.scope === "team" ? "team" : "personal", d.scope === "team" ? "" : String(d.userId ?? ""));
  if (!layer || layer.assetId !== assetId) fail(404, "找不到资产，或资产不属于当前工作空间");
  return { scope, layer: layer!, mine: scope === "me" && d.userId === ctx.userId };
}

/** 回退到某一版（资产库「回退到此」）：那一版的内容成为新的一版 */
export async function revertUi(ctx: Context, assetId: string, version: number): Promise<UiState> {
  const { scope, layer, mine } = await assetLayer(ctx, assetId);
  if (scope === "team") requireTeam(ctx);
  else if (!mine) fail(403, "这是别人的界面，你只能「用这份界面」");
  const snap = await assetVersion(sys(ctx), assetId, version);
  const e = await effectiveOf(ctx);
  const content: LayerContent = scope === "team" ? { config: teamConfigOf({ ...layer, data: snap.data }) } : { patch: patchOf({ ...layer, data: snap.data }) };
  const after = "config" in content ? content.config : applyUiPatch(e.base, content.patch).config;
  await writeLayer(ctx, scope, content, noteOf(scope === "team" ? e.base : e.config, after, "revert", { version, labels: labelsOf(e.sidebar, layer.data.note?.labels) }));
  return uiStateFor(ctx);
}

/** 用同事分享的界面：把对方的补丁复制成自己的（新的一版） */
export async function useSharedUi(ctx: Context, assetId: string): Promise<UiState> {
  const { scope, layer, mine } = await assetLayer(ctx, assetId);
  if (scope === "team") return resetUi(ctx);
  if (mine) fail(400, "这已经是你的界面");
  const e = await effectiveOf(ctx);
  const patch = patchOf(layer);
  const after = applyUiPatch(e.base, patch).config;
  await checkApps(ctx, e.config, after);
  const from = await userName(layer.ownerId);
  await writeLayer(ctx, "me", { patch }, noteOf(e.config, after, "use", { from, labels: { ...labelsOf(e.sidebar), ...(layer.data.note?.labels ?? {}) } }));
  return uiStateFor(ctx);
}

/** 资产页：一份界面资产的内容与版本（版本的样子都按现在的团队默认叠出来；类型见 shared/ui-config.ts UiAssetView） */
export async function uiAssetView(ctx: Context, assetId: string): Promise<UiAssetView> {
  const { scope, layer, mine } = await assetLayer(ctx, assetId);
  const team = await teamLayer(ctx);
  const base = teamConfigOf(team);
  const raw = (data: Layer["data"]) => (scope === "team" ? teamConfigOf({ ...layer, data }) : applyUiPatch(base, patchOf({ ...layer, data })).config);
  const shapes = new Map<Layer["data"], UiConfig>();
  for (const d of [layer.data, ...(await assetVersions(sys(ctx), assetId)).map((r) => r.data as Layer["data"])]) shapes.set(d, await visibleTo(ctx, raw(d)));
  const shape = (data: Layer["data"]) => shapes.get(data) ?? raw(data);
  const rows = await assetVersions(sys(ctx), assetId);
  // 存档第 k 份是第 k 版被替换时存的：第 k 版是在第 k-1 份存档时（被谁）改出来的，第 1 版是资产新建时
  const byVersion = new Map(rows.map((r) => [r.version, r]));
  const madeAt = (k: number) => (k <= 1 ? { at: layer.createdAt, by: layer.createdBy } : byVersion.has(k - 1) ? { at: byVersion.get(k - 1)!.createdAt, by: byVersion.get(k - 1)!.createdBy } : { at: byVersion.get(k)?.createdAt ?? layer.createdAt, by: byVersion.get(k)?.createdBy ?? layer.createdBy });
  const names = new Map<string, string>();
  for (const id of new Set([...rows.map((r) => r.createdBy), layer.createdBy])) names.set(id, await userName(id));
  const labels: Record<string, string> = {};
  for (const r of [...rows].reverse()) Object.assign(labels, (r.data as Layer["data"]).note?.labels ?? {});
  Object.assign(labels, layer.data.note?.labels ?? {});
  const me = await effectiveOf(ctx);
  Object.assign(labels, labelsOf(me.sidebar));
  const apps = await promotableApps(ctx);
  for (const a of apps) labels[`app:${a.ref}`] = a.name;
  return {
    scope,
    mine,
    canEdit: scope === "team" ? canEditTeam(ctx) : mine,
    ownerName: await userName(layer.ownerId),
    version: layer.version,
    teamVersion: team?.version ?? 0,
    config: shape(layer.data),
    note: layer.data.note ?? null,
    labels,
    versions: rows.map((r) => {
      const m = madeAt(r.version);
      return { version: r.version, note: (r.data as Layer["data"]).note ?? null, config: shape(r.data as Layer["data"]), createdAt: m.at, createdBy: m.by, byName: names.get(m.by) ?? "" };
    }),
    mineNow: me.config,
    apps,
    customized: scope === "me" && !sameUiConfig(shape(layer.data), base),
    updatedAt: layer.updatedAt,
    updatedByName: await userName(layer.updatedBy),
  };
}

/** 侧栏可以提上来的应用（工具说明、表单用）：自己装了的、打得开的，最多 30 个 */
export async function promotableApps(ctx: Context): Promise<{ ref: string; name: string }[]> {
  const { AppInstalls } = await import("../db/entities.ts");
  const rows = await repo(AppInstalls).find({ where: { workspaceId: ctx.workspaceId, userId: ctx.userId }, order: { position: "ASC" }, take: 30 });
  const out: { ref: string; name: string }[] = [];
  for (const r of rows) {
    const app = await appEntry(ctx, r.appRef);
    if (app && sidebarItemOf(`app:${r.appRef}`)) out.push({ ref: r.appRef, name: app.name });
  }
  return out;
}
