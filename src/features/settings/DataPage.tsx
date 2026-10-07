import type { Bootstrap } from "../../../shared/types";
import { ROLE_LABEL } from "@/app/permissions";
import { PI_CORE_VERSION } from "@/lib/buildInfo";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";

/** 设置 · 数据与存储（spec §12.5：内容不变，所有人能看）。运行时版本从构建时注入的依赖版本读取。 */
export function DataPage({ data }: { data: Bootstrap }) {
  const rows: [string, string][] = [
    [t("当前工作空间"), data.workspace.name],
    [t("你的角色"), ROLE_LABEL[data.workspace.role]],
    [t("Agent 运行时"), `Pi Core ${PI_CORE_VERSION}`],
    [t("配置与会话"), t("本地 SQLite")],
    [t("Skills 文件"), t("本地工作空间目录")],
    [t("私有网络集成"), data.settings.allowPrivateIntegrations ? t("按 .env 主机清单允许") : t("未开启")],
  ];
  return (
    <>
      <SettingsHeader title={t("数据与存储")} description={t("这些信息只读，改动需要在服务端的配置里完成。")} />
      <dl className="mx-8 mt-0 mb-4 grid max-w-xl grid-cols-[140px_1fr] overflow-hidden rounded-lg border border-border-soft bg-surface text-ui">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="border-b border-divider px-4 py-2.5 text-ink-3">{k}</dt>
            <dd className="m-0 border-b border-divider px-4 py-2.5 font-medium text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="mx-8 mb-8 flex max-w-xl flex-col gap-2 text-caption text-ink-3">
        <p className="m-0">{t("备份时停止服务，完整复制 data 目录，包含数据库、技能文件和加密密钥。密钥文件丢失后无法解密已保存的凭证。")}</p>
        <p className="m-0">{t("连接本地 MCP 或 Ollama 等服务时，在 .env 中设置 ALLOW_PRIVATE_INTEGRATIONS 与 PRIVATE_INTEGRATION_HOSTS 后重启。")}</p>
      </div>
    </>
  );
}
