/**
 * 营销起步模板与一键起步（计划 M2-8）的接口与界面模型（node 测试直接加载这里的纯函数）：
 * GET /ontology/templates、POST /ontology/templates/:id/apply、GET /ontology/setting-options/:key、GET /ontology/data-access
 * （server/ontology/templates/apply.ts）。
 */
import { api, post } from "@/api";
import { joinList, t } from "@/lib/i18n";
import type { Tone } from "@/components/StatusPill";
import type { StepNext } from "../../../shared/ontology/step-next.ts";
import type { OntologyDetail } from "./types";

export type TemplateId = "dtc" | "b2b";
export type PlatformKey = "meta" | "google_ads" | "shopify" | "ga4" | "ptengine";
export type PackProblem = { code: "integration_missing" | "integration_draft" | "actions_missing" | "actions_mismatch" | "not_connected" | "setting_missing"; message: string; params?: Record<string, string | number>; next?: StepNext };
export type SourceView = {
  platform: PlatformKey;
  label: string;
  settings: { key: string; title: string; help: string; required: boolean; default?: string; from?: { action: string } }[];
  integration: { id: string; name: string; slug: string; ready: boolean; connected: boolean; missing: string[] } | null;
  problems: PackProblem[];
  ready: boolean;
  usable: boolean;
};
export type TemplateView = { id: TemplateId; title: string; line: string; description: string; platforms: { platform: PlatformKey; role: "ads" | "shop" | "analytics"; brings: string }[]; questions: number; decisions: string[] };
export type TemplatesOverview = { templates: TemplateView[]; sources: SourceView[]; core: { empty: boolean; published: boolean; draftHash: string; timezone: string; currency: string; values: Record<string, string> } };
export type ApplyResult = { detail: OntologyDetail; changes: number; included: PlatformKey[]; missing: { platform: PlatformKey; label: string; next: StepNext | null }[]; questions: { added: number; total: number }; scenario: { id: string; name: string; created: boolean } | null };
export type SettingOption = { value: string; label: string; also?: Record<string, string>; /** 跟在名字后面的补充（Ptengine 站点的域名） */ detail?: string };
/** suggested：推荐的那一项（Ptengine 站点和广告落地页同一个域名） */
export type SettingOptions = { key: string; platform: PlatformKey; integration: { id: string; name: string }; options: SettingOption[]; truncated: boolean; suggested?: { value: string; domain: string } };
export type AccessNext = StepNext | { kind: "template"; template: string } | { kind: "upload"; type: string };
export type DataAccessItem = {
  key: string;
  kind: "platform" | "upload";
  platform?: PlatformKey;
  label: string;
  status: "missing_integration" | "integration_draft" | "missing_actions" | "not_connected" | "missing_settings" | "not_in_core" | "empty" | "read_only";
  next: AccessNext | null;
  questions: string[];
  later: string[];
  brings?: string;
};

const enc = encodeURIComponent;
export const loadTemplates = () => api<TemplatesOverview>("/ontology/templates");
export const applyTemplate = (id: TemplateId, b: { timezone?: string; currency?: string; settings?: Record<string, string>; expectedDraftHash?: string }) => post<ApplyResult>(`/ontology/templates/${enc(id)}/apply`, b, { timeoutMs: 70_000 });
/** context：列候选要用到的别的设置（对话框 / 抽屉里还没保存的值，例如 Ptengine 的目标列表要先有站点），按 with.<键> 带上 */
export const loadSettingOptions = (key: string, context: Record<string, string> = {}) => {
  const q = Object.entries(context)
    .filter(([k, v]) => k !== key && v.trim() && v.length <= 200)
    .slice(0, 10)
    .map(([k, v]) => `with.${enc(k)}=${enc(v.trim())}`)
    .join("&");
  return api<SettingOptions>(`/ontology/setting-options/${enc(key)}${q ? `?${q}` : ""}`, { timeoutMs: 40_000 });
};
export const loadDataAccess = () => api<{ items: DataAccessItem[]; questions: number }>("/ontology/data-access");

/** 能从连接的账号里点选的本体设置（与服务端数据包设置的 from 一致，tests/ontology-template-ui.test.ts 核对） */
export const PICKABLE_SETTINGS = ["meta_account_id", "meta_account_currency", "google_customer_id", "ptengine_profile_id", "ptengine_goal_id"];

// ---------------------------------------------------------------- 平台一行的状态

export type RowStatus = "ready" | "missing_integration" | "integration_draft" | "missing_actions" | "not_connected" | "missing_settings";

const ROW_LABEL: Record<RowStatus, string> = {
  ready: t("template-status::已接通"),
  missing_integration: t("template-status::没有集成"),
  integration_draft: t("template-status::集成是草稿"),
  missing_actions: t("template-status::接入不完整"),
  not_connected: t("template-status::未连接"),
  missing_settings: t("template-status::缺设置"),
};
const ROW_TONE: Record<RowStatus, Tone> = { ready: "ok", missing_integration: "neutral", integration_draft: "warn", missing_actions: "warn", not_connected: "warn", missing_settings: "warn" };
const CODE_STATUS: Record<PackProblem["code"], RowStatus> = {
  integration_missing: "missing_integration",
  integration_draft: "integration_draft",
  actions_missing: "missing_actions",
  actions_mismatch: "missing_actions",
  not_connected: "not_connected",
  setting_missing: "missing_settings",
};

/**
 * 模板对话框里一个平台的状态：按处理顺序取第一个问题。缺设置时如果对话框里已经填了（values），不算缺。
 * next 是一步就能完成的动作（缺设置除外：对话框里就地填）。
 */
export function platformRow(s: SourceView, values: Record<string, string>): { status: RowStatus; label: string; tone: Tone; next: StepNext | null; missingSettings: SourceView["settings"] } {
  const missingSettings = s.settings.filter((x) => x.required && !(values[x.key] ?? "").trim() && !x.default);
  const first = s.problems.find((p) => p.code !== "setting_missing");
  const status: RowStatus = first ? CODE_STATUS[first.code] : missingSettings.length ? "missing_settings" : "ready";
  return { status, label: ROW_LABEL[status], tone: ROW_TONE[status], next: first?.next ?? null, missingSettings };
}

/** 主按钮能不能按：至少一个平台能放进本体（集成在、已发布、动作齐） */
export const canStart = (sources: SourceView[], platforms: PlatformKey[]) => sources.some((s) => platforms.includes(s.platform) && s.usable);

/** 浏览器的时区；不认识时 UTC */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** 按界面语言猜报表币种（只是默认值，对话框里能改） */
export const guessCurrency = (locale: string) => (locale.startsWith("ja") ? "JPY" : locale.startsWith("zh") ? "CNY" : "USD");

// ---------------------------------------------------------------- 数据接入清单

export const ACCESS_STATUS: Record<DataAccessItem["status"], string> = {
  missing_integration: t("template-status::没有集成"),
  integration_draft: t("template-status::集成是草稿"),
  missing_actions: t("template-status::接入不完整"),
  not_connected: t("template-status::未连接"),
  missing_settings: t("template-status::缺设置"),
  not_in_core: t("template-status::已接通，还没放进本体"),
  empty: t("template-status::还没有数据"),
  read_only: t("data-status::能读，不能改"),
};

/** 清单一项的标题：「接入 GA4 后可以回答」「上传营销活动后可以回答」 */
export function accessHeadline(x: DataAccessItem): string {
  if (x.kind === "upload") return t("上传「{type}」后可以回答", { type: x.label });
  switch (x.status) {
    case "not_connected":
      return t("连接 {platform} 后可以回答", { platform: x.label });
    case "missing_settings":
      return t("填好 {platform} 的设置后可以回答", { platform: x.label });
    case "not_in_core":
      return t("把 {platform} 放进本体后可以回答", { platform: x.label });
    case "integration_draft":
      return t("发布 {platform} 的集成后可以回答", { platform: x.label });
    case "missing_actions":
      return t("给 {platform} 的集成补上动作后可以回答", { platform: x.label });
    default:
      return t("接入 {platform} 后可以回答", { platform: x.label });
  }
}

/** 一个平台都没接时「交给 Kumi 帮我接数据」的预填：用哪个模板、要接哪些平台，接好后再起步 */
export const connectFirstPrefill = (template: string, platforms: string[]) =>
  t("用营销起步模板「{template}」搭建本体。我还没接入平台：先带我接上 {platforms}（有一个就能起步），接好后再按模板起步。", { template, platforms: joinList(platforms) });
