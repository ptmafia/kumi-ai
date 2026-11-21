/**
 * 表单的 AI 编辑层适配器（server/modules/adapter.ts 的契约；设计 §6.3）：Agent 看到、交回的是 EditableForm（不含收集规则、事件、密钥），
 * 交回的整份过 repairForm（补缺省、去重 id、保住老题 key 与选项 value、清掉坏逻辑），差异由程序算，lint 问题附在摘要后面（草稿可以暂时不完整，发布时才拦）。
 * 模块加载时注册；server/modules/tools.ts 静态 import 这个文件，编辑层工具编译时一定看得到它。
 */
import { publicBaseUrl } from "../oauth.ts";
import { fail } from "../store";
import { translate } from "../../shared/i18n/index.ts";
import { registerModuleAdapter, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { editableOf, repairForm, type EditableForm } from "../../shared/forms/aiEdit.ts";
import { lintForm } from "../../shared/forms/lint.ts";
import { formDiffSummary } from "../../shared/forms/diff.ts";
import { createBlankForm, isLocale } from "../../shared/forms/form.ts";
import { isTemplateId } from "../../shared/forms/templates.ts";
import {
  checkDraft, createForm, draftOf, formPageUrl, isPublicCode, issueText, loadForm, publishForm, publishSummary, setFormStatus, userLocale, writeDraft,
} from "./service.ts";

/** AI 交回的东西修成合法定义；修不了（不是对象、没有步骤）时整笔不生效 */
function repaired(before: ReturnType<typeof draftOf>, change: unknown) {
  try {
    return checkDraft(repairForm(before, change));
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    // i18n-ignore：details 给模型看（期望的形状）
    fail(400, "改动不是一份完整的表单（至少要有一个步骤），这次没有生效", undefined, { code: "invalid_change", details: { expected: "change 是改好的整份 EditableForm 对象（module_read 读到的 content 改好原样交回，至少一个步骤），不要包成字符串" } });
  }
}

export const formAdapter: ModuleAdapter<EditableForm> = {
  id: "form",

  async create(ctx, input) {
    const initial = input.initial;
    const ui = await userLocale(ctx.userId);
    if (isTemplateId(initial)) return createForm(ctx, { name: input.name, template: initial }, ui);
    if (initial && typeof initial === "object") {
      // repairForm 沿用原表单的默认语言：拿 AI 给的默认语言起一份空白表单当底
      const locale = (initial as { defaultLocale?: unknown }).defaultLocale;
      return createForm(ctx, { name: input.name, def: repaired(createBlankForm(isLocale(locale) ? locale : "zh-CN", input.name), initial) }, ui);
    }
    return createForm(ctx, { name: input.name }, ui);
  },

  async read(ctx, id) {
    const { row } = await loadForm(ctx, id);
    return { rev: row.draftRev, content: editableOf(draftOf(row)) };
  },

  async applyChange(ctx, id, baseRev, change, _label) {
    const { row } = await loadForm(ctx, id, "edit");
    if (row.draftRev !== baseRev) staleRev(row.draftRev);
    const before = draftOf(row);
    const after = repaired(before, change);
    const rev = await writeDraft(ctx, row.id, baseRev, after);
    const ui = await userLocale(ctx.userId);
    const summary = formDiffSummary(before, after, ui);
    if (!summary.length) summary.push(translate(ui, "没有变化"));
    for (const i of lintForm(after)) summary.push(translate(ui, "发布前要处理：{issue}", { issue: issueText(ui, i) }));
    return { rev, summary, event: { form: after } };
  },

  async snapshot(ctx, id) {
    const { row } = await loadForm(ctx, id);
    return { rev: row.draftRev, snapshot: row.draft };
  },

  async restore(ctx, id, snapshot, baseRev) {
    const { row } = await loadForm(ctx, id, "edit");
    if (row.draftRev !== baseRev) staleRev(row.draftRev);
    let raw: unknown;
    try {
      raw = JSON.parse(snapshot);
    } catch {
      fail(400, "草稿格式不对");
    }
    const def = checkDraft(raw);
    const rev = await writeDraft(ctx, row.id, baseRev, def);
    return { rev, event: { form: draftOf({ draft: JSON.stringify(def), settings: row.settings }) } };
  },

  async publish(ctx, id, action, note) {
    if (action === "publish") {
      const r = await publishForm(ctx, id, publicBaseUrl(), note);
      const { row } = await loadForm(ctx, id);
      return { url: r.url, version: r.version, status: row.status };
    }
    await setFormStatus(ctx, id, action === "pause" ? "paused" : "collecting");
    const { row } = await loadForm(ctx, id);
    return { url: isPublicCode(row.code) ? formPageUrl(publicBaseUrl(), row.code) : undefined, ...(row.publishedVersion ? { version: row.publishedVersion } : {}), status: row.status };
  },

  async publishPreview(ctx, id, action) {
    const { row } = await loadForm(ctx, id, "edit");
    const url = isPublicCode(row.code) ? formPageUrl(publicBaseUrl(), row.code) : undefined;
    // 确认卡上给人看：按用户的界面语言
    const ui = await userLocale(ctx.userId);
    if (action === "publish") {
      const blocking = lintForm(draftOf(row)).map((i) => issueText(ui, i));
      return { url, summary: await publishSummary(row, ui), blocking };
    }
    if (!row.publishedVersion) return { url, summary: [], blocking: [translate(ui, "表单还没有发布")] };
    return { url, summary: [action === "pause" ? translate(ui, "暂停后不再收新的答卷，链接仍能打开") : translate(ui, "恢复后继续收答卷")], blocking: [] };
  },

  async stats(ctx, id, period) {
    // 和分析页同一套程序算好的数（Agent 只转述）；文字说明按用户的界面语言
    const { formStats, periodFilter } = await import("./analytics.ts");
    return formStats(ctx, id, periodFilter(period), await userLocale(ctx.userId));
  },
};

registerModuleAdapter(formAdapter);
