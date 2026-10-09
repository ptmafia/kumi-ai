/**
 * 创建应用的前端纯逻辑（docs/superpowers/specs/2026-10-07-app-creation-design.md §3、§4）：内置模板、前置条件说明、应用阶段。
 */
import { appBuildTitle } from "../../../shared/session-title.ts";
import type { AppCreateReadiness, AppSummary } from "../../../shared/types";
import type { SettingsTab } from "@/app/routes";
import { t } from "@/lib/i18n";

export type CreateMode = "describe" | "template" | "asset" | "iterate";

export type BuiltinTemplate = { id: string; icon: string; title: string; summary: string; prompt: string };

/** 内置模板：选中后把预设描述填进「描述」，可以改了再发 */
export const BUILTIN_TEMPLATES: BuiltinTemplate[] = [
  {
    id: "form",
    icon: "ClipboardList",
    title: t("表单收集"),
    summary: t("收集信息，自动汇总成表"),
    prompt: t("做一个表单收集应用：大家填写表单（姓名、部门、内容、附件说明），提交后汇总到一张工作空间共享的表里，可以按部门筛选、导出 CSV。"),
  },
  {
    id: "dashboard",
    icon: "LayoutDashboard",
    title: t("数据看板"),
    summary: t("把数据做成图表和指标卡"),
    prompt: t("做一个数据看板：可以粘贴或上传 CSV，自动生成关键指标卡和趋势图、分类占比图，支持按日期范围筛选，并请 Agent 用三句话总结变化。"),
  },
  {
    id: "approval",
    icon: "BadgeCheck",
    title: t("审批流"),
    summary: t("提交申请，负责人审批"),
    prompt: t("做一个审批应用：成员提交申请（类型、金额、事由），负责人在列表里批准或驳回并填写意见，申请人能看到进度；数据在工作空间内共享。"),
  },
  {
    id: "crm",
    icon: "Contact",
    title: t("客户名录"),
    summary: t("记录客户与跟进情况"),
    prompt: t("做一个客户名录：记录客户公司、联系人、阶段、下次跟进日期和备注，支持搜索和按阶段筛选，到期未跟进的标红；数据在工作空间内共享。"),
  },
  {
    id: "weekly",
    icon: "NotebookPen",
    title: t("周报生成器"),
    summary: t("要点变成成文周报"),
    prompt: t("做一个周报生成器：填写本周完成、问题、下周计划几条要点，让 Agent 整理成格式统一的周报，可以复制和保存到资产库；历史周报只自己可见。"),
  },
  {
    id: "kanban",
    icon: "KanbanSquare",
    title: t("待办看板"),
    summary: t("按状态拖动管理任务"),
    prompt: t("做一个待办看板：待处理 / 进行中 / 已完成三列，任务有标题、负责人、截止日期，可以拖动换列，过期任务醒目提示；数据在工作空间内共享。"),
  },
  {
    id: "survey",
    icon: "ListChecks",
    title: t("问卷调查"),
    summary: t("发问卷，看统计结果"),
    prompt: t("做一个问卷调查应用：可以设置单选、多选、文本题，成员作答后自动统计每题的分布，文本回答让 Agent 归纳主要观点。"),
  },
  {
    id: "kb",
    icon: "BookOpenText",
    title: t("知识库问答"),
    summary: t("基于资料回答问题"),
    prompt: t("做一个知识库问答应用：从资产库选择几份资料，提问后由 Agent 依据这些资料回答并注明出处，常见问题可以收藏。"),
  },
];

/** 前置条件缺什么：说明 + 所有者去哪里设置（成员只能联系管理员） */
export function missingInfo(m: AppCreateReadiness["missing"][number]): { label: string; settings?: SettingsTab } {
  switch (m) {
    case "viewer":
      return { label: t("你是查看者，不能做应用。需要编辑权限时请联系工作空间所有者。") };
    case "member":
      return { label: t("你是成员，可以使用应用，但不能做应用。需要编辑权限时请联系工作空间所有者。") };
    case "publish_unavailable":
      return { label: t("还没有开通应用发布，请联系平台管理员。") };
    case "publish_disabled":
      return { label: t("工作空间还没有开启应用发布。"), settings: "publish" };
    case "sandbox_missing":
      return { label: t("工作空间还没有配置执行服务，Agent 要用它来开发和构建应用。"), settings: "sandbox" };
  }
}

export type AppStage = "private" | "folder" | "shared" | "listed";

/** 我的应用处在哪个阶段：仅自己可见 → 已分享到空间 → 已上架商店 */
export function stageOf(a: Pick<AppSummary, "listed" | "visibility">): AppStage {
  if (a.listed) return "listed";
  return a.visibility === "workspace" ? "shared" : a.visibility === "folder" ? "folder" : "private";
}

export const STAGE_LABEL: Record<AppStage, string> = { private: t("仅自己可见"), folder: t("跟随目录"), shared: t("已分享到工作空间"), listed: t("已上架商店") };

/** 会话标题预览（与服务端同一个函数）：有应用名用应用名，否则是描述的短标题（≤ 24 字） */
export function titleOf(description: string, name?: string): string {
  return appBuildTitle(description, name);
}

/** 「选素材」的一页（规模化审查 S-48）：服务端只给我能编辑的 HTML 页面与 zip 项目包，分页、按名称搜索 */
export function materialsPath(q: string, cursor: string | null): string {
  const p = new URLSearchParams({ kind: "page,file", flat: "1", need: "edit", publishable: "1", limit: "50" });
  if (q.trim()) p.set("q", q.trim());
  if (cursor) p.set("cursor", cursor);
  return `/assets?${p}`;
}
