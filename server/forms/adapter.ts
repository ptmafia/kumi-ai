/**
 * 表单的 AI 编辑层适配器（server/modules/adapter.ts 的契约；设计 §6.3）：Agent 看到、交回的是 EditableForm（不含收集规则、事件、密钥），
 * 交回的整份过 repairForm（补缺省、去重 id、保住老题 key 与选项 value、清掉坏逻辑），差异由程序算，lint 问题附在摘要后面（草稿可以暂时不完整，发布时才拦）。
 * 模块加载时注册；server/modules/tools.ts 静态 import 这个文件，编辑层工具编译时一定看得到它。
 */
import { publicBaseUrl } from "../oauth.ts";
import { fail, type Context } from "../store";
import { registerModuleAdapter, staleRev, type ModuleAdapter } from "../modules/adapter.ts";
import { editableOf, repairForm, type EditableForm } from "../../shared/forms/aiEdit.ts";
import { lintForm } from "../../shared/forms/lint.ts";
import { formDiffSummary } from "../../shared/forms/diff.ts";
import { createBlankForm, isLocale } from "../../shared/forms/form.ts";
import { isTemplateId } from "../../shared/forms/templates.ts";
import {
  checkDraft, createForm, draftOf, formCounts, formPageUrl, isPublicCode, loadForm, publishForm, publishSummary, setFormStatus, writeDraft,
} from "./service.ts";

/** AI 交回的东西修成合法定义；修不了（不是对象、没有步骤）时整笔不生效 */
function repaired(before: ReturnType<typeof draftOf>, change: unknown) {
  try {
    return checkDraft(repairForm(before, change));
  } catch (e) {
    if ((e as { status?: number })?.status) throw e;
    fail(400, "改动不是一份完整的表单（至少要有一个步骤），这次没有生效");
  }
}

export const formAdapter: ModuleAdapter<EditableForm> = {
  id: "form",

  async create(ctx, input) {
    const initial = input.initial;
    if (isTemplateId(initial)) return createForm(ctx, { name: input.name, template: initial });
    if (initial && typeof initial === "object") {
      // repairForm 沿用原表单的默认语言：拿 AI 给的默认语言起一份空白表单当底
      const locale = (initial as { defaultLocale?: unknown }).defaultLocale;
      return createForm(ctx, { name: input.name, def: repaired(createBlankForm(isLocale(locale) ? locale : "zh-CN", input.name), initial) });
    }
    return createForm(ctx, { name: input.name });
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
    const summary = formDiffSummary(before, after);
    if (!summary.length) summary.push("没有变化");
    for (const i of lintForm(after)) summary.push(`发布前要处理：${i.message}`);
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
    if (action === "publish") {
      const blocking = lintForm(draftOf(row)).map((i) => i.message);
      return { url, summary: await publishSummary(row), blocking };
    }
    if (!row.publishedVersion) return { url, summary: [], blocking: ["表单还没有发布"] };
    return { url, summary: [action === "pause" ? "暂停后不再收新的答卷，链接仍能打开" : "恢复后继续收答卷"], blocking: [] };
  },

  async stats(ctx, id) {
    return formCounts(ctx, id);
  },
};

registerModuleAdapter(formAdapter);
