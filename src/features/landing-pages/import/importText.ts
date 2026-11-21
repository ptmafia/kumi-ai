/**
 * 导入网页的给人看的文案（审阅页、进度、编辑器页面检查共用）：还原风险、处理阶段、脚本类别。
 */
import { t } from "@/lib/i18n";
import type { ImportPhase, ImportRisk, ImportScript, ImportView } from "../../../../shared/landing-pages/import.ts";

/** 一条还原风险 → 一句话 */
export function riskText(r: Pick<ImportRisk, "kind" | "count" | "detail">): string {
  const n = r.count;
  switch (r.kind) {
    case "iframe":
      return r.detail ? t("嵌入内容（{hosts}）{n} 处没有还原", { hosts: r.detail, n }) : t("嵌入内容（视频、地图等）{n} 处没有还原", { n });
    case "canvas":
      return t("画布动画 {n} 处没有还原", { n });
    case "form":
      return t("表单 {n} 个已留成 Kumi 表单区块：在页面检查里选一份表单", { n });
    case "video":
      return t("压缩包里的视频 {n} 个没有带过来", { n });
    case "carousel":
      return t("轮播 {n} 处按静态排列还原：可以换成内置轮播组件", { n });
    case "animation":
      return t("页面的动画效果没有还原");
    case "fixed":
      return t("悬浮固定的元素 {n} 处按普通位置放了", { n });
    case "image_missing":
      return r.detail ? t("图片 {n} 张没取到（{files}），用了占位或原地址", { n, files: r.detail }) : t("图片 {n} 张没取到，用了占位或原地址", { n });
    case "styles_partial":
      return t("样式太多，只按结构还原了一部分");
    case "truncated":
      return t("页面太长，后面的内容没有全部转换");
    case "page_scripts":
      return t("页面自己的脚本没有保留：原来的交互（折叠、切换等）需要重新做");
    case "code_budget":
      return t("保留的代码超出页面代码上限，{n} 条没有放进去", { n });
    case "gradient":
      return t("渐变背景 {n} 处没有还原", { n });
  }
  return t("有 {n} 处没有还原", { n });
}

export function phaseText(v: Pick<ImportView, "phase" | "progress" | "status">): string {
  const p: ImportPhase | undefined = v.phase;
  if (v.status === "queued") return t("排队中…");
  if (p === "fetch") return t("正在读取网页…");
  if (p === "unpack") return t("正在解开文件…");
  if (p === "assets") return v.progress?.total ? t("正在取图片与样式 {done} / {total}", { done: v.progress.done, total: v.progress.total }) : t("正在取样式…");
  if (p === "convert") return t("正在转成可编辑的页面…");
  return t("正在处理…");
}

export function scriptKindText(k: ImportScript["kind"]): string {
  switch (k) {
    case "ga":
      return t("访问统计");
    case "gtm":
      return t("标签管理");
    case "meta":
      return t("广告像素");
    case "form":
      return t("外部表单");
    case "other":
      return t("其他第三方");
    case "page":
      return t("页面脚本");
  }
}

export const sourceLabel = (v: Pick<ImportView, "source">): string => v.source.url ?? v.source.name;
