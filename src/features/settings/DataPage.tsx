import { useState } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { patch } from "@/api";
import { isOwner } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { SwitchRow } from "@/components/FormRow";
import { Switch } from "@/components/ui/switch";
import type { Bootstrap } from "../../../shared/types";
import { StatusPill } from "@/components/StatusPill";
import { ROLE_LABEL } from "@/app/permissions";
import { PI_CORE_VERSION } from "@/lib/buildInfo";
import { t } from "@/lib/i18n";
import { SettingsHeader } from "./SettingsHeader";

/** 服务端在 settings 里带的存储信息（server/api.ts workspaceData）；旧服务端没有时按默认值说 */
type Storage = { database: "sqlite" | "postgres" | "mysql"; retentionDays: number };
const storageOf = (settings: Bootstrap["settings"]): Storage => {
  const s = (settings as { storage?: Partial<Storage> } | undefined)?.storage ?? {};
  return { database: s.database ?? "sqlite", retentionDays: Number(s.retentionDays) || 90 };
};
const DATABASE_LABEL: Record<Storage["database"], string> = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL" };

/**
 * 数据处理说明（日文评审第 34 条；走查 K-48 改成面向客户的写法）：存在哪、哪些加密、保留多久、模型服务商收到什么。
 * 不写数据库类型、加密算法、哈希、数据目录这些实现信息——它们只给平台管理员看（下面的「部署运维」）。
 */
export function dataHandlingStatements(storage: Storage): string[] {
  return [
    t("工作空间的 Agent、会话、资产、上传的文件与设置都保存在 Kumi 的服务端，只有有权限的成员能看到。"),
    t("模型连接、MCP、工具与系统集成的密钥加密后保存；登录密码与 API Key 不保存原文，任何人都无法查看。"),
    t("运行的事件与追踪明细在运行结束 {n} 天后删除（运行记录本身保留）；回收站里的内容 30 天后彻底删除；操作审计不会自动删除。", { n: storage.retentionDays }),
    t("运行 Agent 时，提示词、对话历史、工具结果以及用到的技能和记忆会发送给「模型连接」里配置的模型服务商；服务商是否保存或用于训练，以服务商的条款为准。"),
    t("开着个人记忆时，对话结束 30 分钟后，AI 会读这段对话里你和它说的话（不读工具结果），整理出关于你的记忆与对话摘要；只有你本人看得到，所有者也看不到内容。删除对话时它的摘要一起删除；可以在「工作空间设置 → 个性化」里查看、导出、删除或清空。"),
  ];
}

/** bootstrap 的 settings 原样带上工作空间存的 personalMemory（server/api.ts workspaceData）；没设置过 = 开 */
export const personalMemoryEnabled = (settings: Bootstrap["settings"]) => (settings as { personalMemory?: { enabled?: boolean } }).personalMemory?.enabled !== false;

/**
 * 个人记忆的工作空间开关（docs/superpowers/specs/2026-10-12-personal-memory-design.md §6）：所有者整体打开 / 关闭，其他人只看状态。
 * 关掉后不再整理、不再注入；每个人已有的记忆保留，本人仍能在「个性化」里查看、删除。整理用模型，计入用量（「记忆整理」）。
 */
export function PersonalMemorySection({ data }: { data: Bootstrap }) {
  const owner = isOwner(data.workspace.role);
  const [enabled, setEnabled] = useState(personalMemoryEnabled(data.settings));
  const [busy, setBusy] = useState(false);
  const change = async (v: boolean) => {
    setBusy(true);
    try {
      await patch("/settings/personal-memory", { enabled: v });
      setEnabled(v);
      toast.success(v ? t("已开启个人记忆") : t("已关闭个人记忆"));
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="personal-memory" aria-label={t("个人记忆")} className="mx-4 md:mx-8 mb-6 flex max-w-2xl flex-col gap-2">
      {/* 所有者：开关的名字就是标题；其他人：标题 + 状态 */}
      {!owner && (
        <h2 id="data-memory" className="m-0 text-ui font-semibold text-ink">
          {t("个人记忆")}
        </h2>
      )}
      {owner ? (
        <SwitchRow title={t("个人记忆")} description={t("打开后，AI 会在每个人和它的对话结束后，整理关于这个人的角色、项目和偏好，并参考他以往的对话。每个人的记忆只有本人看得到，所有者也看不到内容。整理会用模型，计入用量（「记忆整理」）。")}>
          <Switch checked={enabled} disabled={busy} onCheckedChange={(v) => void change(v)} aria-label={t("个人记忆")} />
        </SwitchRow>
      ) : (
        <p className="m-0 text-ui text-ink-2">{enabled ? t("这个工作空间开着个人记忆。每个人的记忆只有本人看得到。") : t("工作空间所有者关闭了个人记忆。")}</p>
      )}
      <p className="m-0 text-caption text-ink-3">
        <button type="button" className="underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "settings", tab: "personalization" })}>
          {t("管理我的记忆")}
        </button>
      </p>
    </section>
  );
}

/**
 * 执行服务（只读）：平台统一开通，所有工作空间继承，工作空间这边不能改，所以不单独占一个设置分区，放在「数据与存储」里
 * （它也回答「Agent 处理的文件在哪里」）。不露供应商名；没开通时只有平台管理员能处理，写明去找谁。
 */
export function SandboxSection({ ready }: { ready: boolean }) {
  return (
    <section id="sandbox" aria-labelledby="data-sandbox" className="mx-4 md:mx-8 mb-6 flex max-w-2xl flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="data-sandbox" className="m-0 text-ui font-semibold text-ink">
          {t("执行服务")}
        </h2>
        {ready ? (
          <StatusPill tone="ok">{t("由 Kumi 提供 · 已就绪")}</StatusPill>
        ) : (
          <StatusPill tone="warn" icon={CircleAlert}>
            {t("未开通")}
          </StatusPill>
        )}
      </div>
      <p className="m-0 text-ui text-ink-2">{t("Agent 跑命令、处理文件、运行技能里的脚本、做应用，都在一个隔离的执行环境里进行；同一个会话里的这些操作共用一个环境。")}</p>
      {ready ? (
        <>
          <p className="m-0 text-ui text-ink-2">{t("会话空闲一段时间后，环境里的临时文件会被清掉；要保留的请存到资产库。")}</p>
          <p className="m-0 text-ui text-ink-2">{t("Agent 的代码执行默认不用逐次确认（在 Agent 的「代码执行前确认」里改），运行技能里的脚本每次都要确认。")}</p>
        </>
      ) : (
        <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">{t("平台还没有开通执行服务，这些能力暂时用不了。请联系平台管理员。")}</p>
      )}
    </section>
  );
}

/** 设置 · 数据与存储（所有人能看）。自建部署的运维说明只给平台管理员看；其他人看到的是数据处理说明。 */
export function DataPage({ data }: { data: Bootstrap }) {
  const storage = storageOf(data.settings);
  const admin = data.isPlatformAdmin === true;
  const rows: [string, string][] = [
    [t("当前工作空间"), data.workspace.name],
    [t("你的角色"), ROLE_LABEL[data.workspace.role]],
    // 运行时版本是部署信息，对业务用户没有意义：只给平台管理员看，标签也不写内部组件名
    ...(admin ? ([[t("运行时版本"), PI_CORE_VERSION]] as [string, string][]) : []),
    // 数据库类型是部署信息（走查 K-48）：只给平台管理员看
    ...(admin ? ([[t("数据库"), DATABASE_LABEL[storage.database]]] as [string, string][]) : []),
    ...(admin ? ([[t("内网访问"), data.settings.allowPrivateIntegrations ? t("已开启（只允许清单里的地址）") : t("未开启")]] as [string, string][]) : []),
  ];
  return (
    <>
      <SettingsHeader title={t("数据与存储")} description={t("你的数据存放在哪里、如何保护、保留多久，以及 Agent 在哪里运行代码。")} />
      <dl className="mx-4 md:mx-8 mt-0 mb-4 grid max-w-2xl grid-cols-[200px_1fr] overflow-hidden rounded-lg border border-border-soft bg-surface text-ui">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="border-b border-divider px-4 py-2.5 text-ink-3">{k}</dt>
            <dd className="m-0 border-b border-divider px-4 py-2.5 font-medium text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <SandboxSection ready={data.settings.sandboxReady === true} />
      <PersonalMemorySection data={data} />
      <section aria-labelledby="data-handling" className="mx-4 md:mx-8 mb-6 flex max-w-2xl flex-col gap-2">
        <h2 id="data-handling" className="m-0 text-ui font-semibold text-ink">
          {t("数据处理说明")}
        </h2>
        <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-ui text-ink-2">
          {dataHandlingStatements(storage).map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ul>
      </section>
      {admin && (
        <section aria-labelledby="data-ops" className="mx-4 md:mx-8 mb-8 flex max-w-2xl flex-col gap-2 text-caption text-ink-3">
          <h2 id="data-ops" className="m-0 text-ui font-semibold text-ink-2">
            {t("部署运维（仅平台管理员可见）")}
          </h2>
          <p className="m-0">{t("数据存在 {db} 数据库与服务端数据目录；密钥用 AES-256-GCM 加密，登录密码与 API Key 只存哈希。", { db: DATABASE_LABEL[storage.database] })}</p>
          <p className="m-0">{t("备份时先对数据库做快照，再对数据目录做快照；主密钥（KUMI_ENCRYPTION_KEY）丢失后无法解密已保存的凭据。详见 docs/DEPLOY.md。")}</p>
          <p className="m-0">{t("连接本地 MCP 或 Ollama 等服务时，在 .env 中设置 ALLOW_PRIVATE_INTEGRATIONS 与 PRIVATE_INTEGRATION_HOSTS 后重启。")}</p>
        </section>
      )}
    </>
  );
}
