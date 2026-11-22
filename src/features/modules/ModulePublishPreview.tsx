import { ExternalLink, TriangleAlert } from "lucide-react";
import { t } from "@/lib/i18n";

/** module_publish 确认卡的预览数据（server/modules/tools.ts publishPlan）：summary / blocking 由服务端按用户的界面语言写好 */
export type ModulePublishPreviewData = {
  assetId: string;
  module: "form" | "landing_page";
  name: string;
  /** code：改已发布落地页的代码标签（module_edit { code }，改了当场对线上生效，同一种确认卡） */
  action: "publish" | "pause" | "resume" | "code";
  note?: string;
  url?: string;
  summary: string[];
  blocking: string[];
  /** 发到客户域名时：域名与它预览时绑的档案（服务端执行前比对，界面不显示） */
  domain?: { id: string; profileAssetId: string | null };
};

/**
 * 对话里「发布表单 / 落地页」的确认卡正文（设计 §14-1）：将发布到的地址、这次改了什么、还挡着发布的问题。
 * 有阻止项时服务端直接拒绝、不出卡；暂停时 blocking 照样列出（不挡暂停）。
 */
export function ModulePublishPreview({ data }: { data: ModulePublishPreviewData }) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 rounded-md border border-warn-border bg-surface p-3" data-module-publish-preview={data.action}>
      {data.url && (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-caption text-ink-3">{data.action === "publish" ? t("发布到") : data.action === "code" ? t("立即生效的页面") : t("公开地址")}</span>
          <a href={data.url} target="_blank" rel="noreferrer noopener" className="relative hit-area inline-flex min-w-0 items-center gap-1 font-mono text-caption break-all text-accent-ink hover:underline">
            {data.url}
            <ExternalLink aria-hidden className="size-3 shrink-0" />
          </a>
        </div>
      )}
      {data.note && <p className="m-0 text-caption text-ink-2">{t("这一版：{note}", { note: data.note })}</p>}
      {data.summary.length > 0 && (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-caption text-ink-3">{data.action === "publish" || data.action === "code" ? t("这次的改动") : t("说明")}</span>
          <ul className="m-0 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
            {data.summary.slice(0, 12).map((s, i) => (
              <li key={i} className="break-words">
                {s}
              </li>
            ))}
            {data.summary.length > 12 && <li className="list-none text-ink-3">{t("还有 {n} 处", { n: data.summary.length - 12 })}</li>}
          </ul>
        </div>
      )}
      {data.blocking.length > 0 && (
        <div role="alert" className="flex min-w-0 gap-2 rounded-md bg-warn-surface px-2.5 py-2 text-caption text-warn-fg">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0">
            {data.action !== "publish" && <li className="font-medium">{t("不影响这次操作；发布新版本前要先处理：")}</li>}
            {data.blocking.map((b, i) => (
              <li key={i} className="break-words">
                {b}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 确认卡的标题与主按钮 */
export function modulePublishSummary(d: Partial<ModulePublishPreviewData> | null): { title: string; confirm: string } {
  const name = d?.name ?? "";
  if (d?.action === "pause") return { title: name ? t("暂停「{name}」", { name }) : t("module::暂停"), confirm: t("module::暂停") };
  if (d?.action === "resume") return { title: name ? t("恢复「{name}」", { name }) : t("module::恢复"), confirm: t("module::恢复") };
  if (d?.action === "code") return { title: name ? t("更新「{name}」的线上代码", { name }) : t("更新线上代码"), confirm: t("更新代码") };
  // 发布：标题带目标地址（主机 + 路径，不写协议），一眼看出发到哪
  const target = addressOf(d?.url);
  if (target) return { title: name ? t("发布「{name}」到 {target}", { name, target }) : t("发布到 {target}", { target }), confirm: t("module::发布") };
  return { title: name ? t("发布「{name}」", { name }) : t("module::发布"), confirm: t("module::发布") };
}

/** 地址的主机 + 路径（去掉协议与结尾的 /）；不是网址时空 */
function addressOf(url: string | undefined): string {
  try {
    const u = new URL(String(url ?? ""));
    return `${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}
