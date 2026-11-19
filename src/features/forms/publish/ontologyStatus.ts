/**
 * 「答卷去哪」的本体状态（设计 §7「本体」、§14-4；服务端 server/forms/ontology.ts）：
 *   - 两个类型（表单答卷 form_response、线索 lead）在表单发布时按模板确保存在：发布人能发布本体就直接发布，否则进本体草稿；
 *   - 类型还在草稿里时只存答卷，类型发布后补写（下一次提交或打开分析页时）；
 *   - 「线索」含联系方式（姓名、邮箱、电话），要工作空间所有者在本体里同意保存后才能发布。
 * onto = 公共本体里已发布 / 草稿里的类型名；null = 看不到本体（没有查看权限或没取到）。
 */
import { allQuestions, type FormDef } from "../../../../shared/forms/form.ts";
import type { FormOntologySettings } from "../../../../shared/forms/api.ts";
import { t } from "@/lib/i18n";

export const RESPONSE_TYPE = "form_response";
export const LEAD_TYPE = "lead";

export type OntologyTypeState = "off" | "no_contact" | "after_publish" | "live" | "draft" | "missing" | "unknown";
export interface OntologyTypeStatus {
  state: OntologyTypeState;
  text: string;
}

export const hasContactQuestion = (def: FormDef) => allQuestions(def).some(({ q }) => q.type === "email" || q.type === "phone");

export function ontologyStatus(p: {
  settings: FormOntologySettings;
  def: FormDef;
  formPublished: boolean;
  onto: { published: string[]; draft: string[] } | null;
}): { responses: OntologyTypeStatus; leads: OntologyTypeStatus; needsOntologyPage: boolean } {
  const of = (type: string, on: boolean, leads: boolean): OntologyTypeStatus => {
    if (!on) return { state: "off", text: leads ? t("已关闭：留资不写成线索") : t("已关闭：新答卷不写进本体") };
    if (leads && !hasContactQuestion(p.def)) return { state: "no_contact", text: t("表单里没有邮箱或电话题，不会写成线索") };
    if (!p.formPublished)
      return { state: "after_publish", text: leads ? t("第一次发布时在本体里准备「线索」类型") : t("第一次发布时在本体里准备「表单答卷」类型") };
    if (!p.onto) return { state: "unknown", text: t("看不到本体的状态：你没有本体的查看权限") };
    if (p.onto.published.includes(type))
      return { state: "live", text: leads ? t("正在写入：留了邮箱或电话的答卷写成「线索」，按邮箱去重") : t("正在写入：每份完整答卷写成一个「表单答卷」对象") };
    if (p.onto.draft.includes(type))
      return {
        state: "draft",
        text: leads
          ? t("「线索」类型在本体草稿里：它含联系方式（姓名、邮箱、电话），要工作空间所有者在本体里同意保存联系方式、再发布本体后才开始写入；之前收到的答卷会补写")
          : t("「表单答卷」类型在本体草稿里：等本体发布后开始写入；之前收到的答卷会补写"),
      };
    return {
      state: "missing",
      text: leads ? t("本体里还没有「线索」类型：有本体编辑权限的人再发布一次这份表单时会建好") : t("本体里还没有「表单答卷」类型：有本体编辑权限的人再发布一次这份表单时会建好"),
    };
  };
  const responses = of(RESPONSE_TYPE, p.settings.responses, false);
  const leads = of(LEAD_TYPE, p.settings.leads, true);
  const needsOntologyPage = [responses, leads].some((s) => s.state === "draft" || s.state === "missing");
  return { responses, leads, needsOntologyPage };
}
