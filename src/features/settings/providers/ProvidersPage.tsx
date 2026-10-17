import { useEffect, useRef, useState } from "react";
import { pickDefaultProvider } from "../../../../shared/default-model.ts";
import { go, replaceRoute } from "@/app/useRoute";
import { MoreHorizontal, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CopyProviderDialog } from "./CopyProviderDialog";
import { copyTargets } from "./copyModel";
import { KIND_ICON } from "@/features/assets/assetIcon";
import { toast } from "sonner";
import { del, patch, post } from "@/api";
import { LONG_TIMEOUT_MS } from "@/lib/apiClient";
import { t } from "@/lib/i18n";
import type { Bootstrap, Resource } from "../../../../shared/types";
import { isOwner } from "@/app/permissions";
import { agentsUsing, inUseReason, providerUsageText } from "@/app/usage";
import { assistantSettingsOf } from "../../../../shared/assistant.ts";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { ResourceRow } from "@/components/ResourceRow";
import { Button } from "@/components/ui/button";
import { SettingsHeader } from "../SettingsHeader";
import { ProviderDrawer } from "./ProviderDrawer";
import { inheritedRow, isInheritedResource, providerDeleteImpact, providerPills, testFailureText, testSuccessText } from "./providerForm";
import { isKumiProvider } from "@/features/agents/runtime";
import type { KumiModelOption } from "../../../../shared/billing/models.ts";

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms）），与 ConnectionsTab.tsx 一致（F5）。 */
const DRAWER_EXIT_MS = 180;

/**
 * 设置 · 模型连接（spec §12.2）：所有人能看，只有所有者能写。「测试」测的是已保存的配置（POST /providers/:id/test），
 * 同一时间只测一个（基线 §6），正在测试时页头下写明是哪一个。
 *
 * 抽屉关闭动画（参考 ConnectionsTab.tsx，F5）：open={!!drawer} 先触发 Sheet 的退场动画，mounted 延迟 180ms 才变 false，
 * 动画播完再真正卸载；key 只在打开抽屉时递增（新建的连接保存后抽屉换成这一条，onSaved 只改 id，不重新挂载）。
 */
export function ProvidersPage({ data, refresh, openAdd }: { data: Bootstrap; refresh: () => Promise<void>; openAdd?: true }) {
  const owner = isOwner(data.workspace.role);
  const providers = data.resources.filter((r) => r.kind === "provider");
  // 复制到 / 从其他工作空间（server/provider-copy.ts）：当前空间是所有者、且还有别的自己是所有者的空间时才有
  const targets = copyTargets(data.workspaces, data.workspace);
  // 关闭后留着（open = false）播完退场动画；下次打开换 key 重新挂载
  const [copying, setCopying] = useState<{ key: number; provider: Resource | null; open: boolean } | null>(null);
  const copyKey = useRef(0);
  const startCopy = (provider: Resource | null) => setCopying({ key: ++copyKey.current, provider, open: true });
  const endCopy = () => setCopying((c) => (c ? { ...c, open: false } : c));
  // 工作空间默认模型（走查 K-03）：新建 Agent 默认用它；没设时是第一个有密钥的连接，同样标出来
  const defaultProvider = pickDefaultProvider(providers, data.settings.defaultProviderId);
  // Kumi 现在用哪条：「Kumi 助手」里选的（还在的话），否则工作空间默认
  const kumiChosen = assistantSettingsOf(data.settings)?.providerId;
  const kumiProviderId = kumiChosen && providers.some((p) => p.id === kumiChosen) ? kumiChosen : defaultProvider?.id;
  // key 只在打开抽屉时变：新建后第一次保存会把 id 换成新连接，抽屉不重新挂载（测试结果不丢）
  const [drawer, setDrawer] = useState<{ key: number; id: string | null } | null>(null);
  const opened = useRef(0);
  // 关闭后是否仍然渲染 ProviderDrawer：mounted 延迟 180ms 才变 false，动画播完再真正卸载（F5）
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const open = (id: string | null) => {
    clearUnmountTimer();
    setMounted(true);
    setDrawer({ key: ++opened.current, id });
  };
  const closeDrawer = () => {
    setDrawer(null);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };
  // 关闭动画期间 drawer 已经是 null，标题和正文要继续显示刚才那一项
  const lastDrawer = useRef<typeof drawer>(null);
  if (drawer) lastDrawer.current = drawer;
  const slot = drawer ?? lastDrawer.current;
  const [testing, setTesting] = useState<Resource | null>(null);
  const [deleting, setDeleting] = useState<Resource | null>(null);
  const shown = useRef<Resource | null>(null);
  const current = slot?.id ? (providers.find((p) => p.id === slot.id) ?? null) : null;
  // 抽屉开着时这一项在别处被删掉了。终审 I1：所有者的抽屉不关，由 ProviderDrawer 留住草稿、写明"已在别处被删除"、禁用保存；
  // 只读抽屉没有草稿可留，关掉并提示一句（与 ConnectionsTab、Skill 抽屉一致）
  useEffect(() => {
    if (!drawer?.id || current || owner) return;
    closeDrawer();
    toast.info(t("这条模型连接已在别处被删除"));
  }, [drawer?.id, current, owner]);
  const target = deleting ?? shown.current;
  // 首页「去添加模型」带 ?add=1：直接打开添加表单（走查 K-05），然后把参数去掉，刷新页面不会再弹
  const fromHome = useRef(!!openAdd);
  const firstProvider = useRef(providers.length === 0);
  useEffect(() => {
    if (!openAdd) return;
    if (owner) open(null);
    replaceRoute({ name: "settings", tab: "models" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时处理一次
  }, []);
  const makeDefault = async (p: Resource) => {
    try {
      await patch("/settings/default-model", { providerId: p.id });
      await refresh().catch(() => {});
      toast.success(t("已把「{name}」设为默认模型", { name: p.name }));
    } catch (e) {
      toast.error(t("没能设为默认模型：{error}", { error: (e as Error).message }));
    }
  };

  const test = async (p: Resource) => {
    setTesting(p);
    try {
      const r = await post<{ message: string }>(`/providers/${p.id}/test`, {}, { timeoutMs: LONG_TIMEOUT_MS });
      toast.success(testSuccessText(r.message));
    } catch (e) {
      toast.error(testFailureText((e as Error).message));
    } finally {
      setTesting(null);
    }
  };

  const add = owner ? (
    <span className="flex items-center gap-1">
      <Button onClick={() => open(null)}>
        <Plus />
        {t("添加模型连接")}
      </Button>
      {targets.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("更多添加方式")} data-provider-add-more>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => startCopy(null)} data-provider-copy-from>
              {t("从其他工作空间复制")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  ) : null;

  return (
    <>
      <SettingsHeader
        title={t("nav::模型连接")}
        description={
          providers.some(isKumiProvider)
            ? t("工作空间已经接好 Kumi 模型，不用设置就能用（按积分计费）。想用自己公司的模型账号时，再在这里填模型服务给你的地址和密钥。")
            : t("Kumi 默认用标着「默认模型」的连接，在「Kumi 助手」里可以换。填模型服务给你的地址和密钥即可。")
        }
        action={add}
      />
      {testing && (
        <p role="status" className="mx-4 md:mx-8 mt-0 mb-3 text-caption text-ink-3">
          {t("正在测试「{name}」，一次只能测试一个连接。", { name: testing.name })}
        </p>
      )}
      {providers.length === 0 ? (
        <EmptyState
          className="flex-none"
          icon={KIND_ICON.provider}
          title={t("添加模型连接后就能处理真实任务")}
          description={owner ? t("还没有模型时，可以先用演示模式试一试。") : t("还没有模型时，可以先用演示模式试一试。请联系工作空间所有者添加模型。")}
          action={add ?? undefined}
        />
      ) : (
        <ul aria-label={t("nav::模型连接")} className="mx-4 md:mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {/* Kumi 模型（平台托管，计费 B1）排最上面：Key 在平台，没有「测试」「编辑」「删除」，只能设为默认 */}
          {providers.filter(isKumiProvider).map((p) => {
            const models = ((p.data as { models?: KumiModelOption[] })?.models ?? []).map((m) => m.label);
            return (
              <ResourceRow
                key={p.id}
                icon={<KIND_ICON.provider />}
                name={t("Kumi 模型")}
                description={{ text: t("由 Kumi 提供，用积分计费，不用填 API Key"), tone: "muted", mono: false }}
                pills={[
                  ...(p.id === defaultProvider?.id ? [{ tone: "ok" as const, icon: "check" as const, label: t("默认模型") }] : []),
                  { tone: "neutral" as const, icon: null, label: t("{n} 个模型", { n: models.length }), title: models.join("、") },
                ]}
                usage={providerUsageText(p, data.resources, p.id === kumiProviderId)}
                primary={null}
                menu={owner && !(p.id === defaultProvider?.id && data.settings.defaultProviderId === p.id) ? [{ key: "default", label: t("设为默认模型"), onSelect: () => void makeDefault({ ...p, name: t("Kumi 模型") }) }] : []}
                menuLabel={t("更多操作 · {name}", { name: t("Kumi 模型") })}
              />
            );
          })}
          {/* 沿用别的空间的模型（server/provider-inherit.ts）：只读，人话说明来自哪里；只能设为默认、删除 */}
          {providers.filter(isInheritedResource).map((p) => {
            const row = inheritedRow(p, { isDefault: p.id === defaultProvider?.id, owner, explicitDefault: data.settings.defaultProviderId === p.id });
            return (
              <ResourceRow
                key={p.id}
                icon={<KIND_ICON.provider />}
                name={p.name}
                description={{ text: row.description, tone: "muted", mono: false }}
                pills={row.pills}
                usage={providerUsageText(p, data.resources, p.id === kumiProviderId)}
                primary={null}
                menu={row.menu.map((k) =>
                  k === "default"
                    ? { key: "default", label: t("设为默认模型"), onSelect: () => void makeDefault(p) }
                    : {
                        key: "delete",
                        label: t("删除"),
                        destructive: true,
                        onSelect: () => {
                          shown.current = p;
                          setDeleting(p);
                        },
                      },
                )}
                menuLabel={t("更多操作 · {name}", { name: p.name })}
              />
            );
          })}
          {providers.filter((p) => !isKumiProvider(p)).filter((p) => !isInheritedResource(p)).map((p) => (
            <ResourceRow
              key={p.id}
              icon={<KIND_ICON.provider />}
              name={p.name}
              // 列表只写连接名与人话状态：服务商给的模型名、接口地址收进详情（乔布斯评审 P0-2「界面不露供应商名」；地址本来就只给所有者，界面扫描 M3）
              description={{ text: "", tone: "muted", mono: true }}
              pills={[...(p.id === defaultProvider?.id ? [{ tone: "ok" as const, icon: "check" as const, label: t("默认模型") }] : []), ...providerPills(p, { withProtocol: false })]}
              usage={providerUsageText(p, data.resources, p.id === kumiProviderId)}
              primary={
                owner
                  ? { label: testing?.id === p.id ? t("测试中…") : t("测试"), busy: testing?.id === p.id, disabled: !!testing && testing.id !== p.id, onClick: () => void test(p) }
                  : { label: t("查看"), onClick: () => open(p.id) }
              }
              menu={
                owner
                  ? [
                      { key: "edit", label: t("编辑"), onSelect: () => open(p.id) },
                      ...(p.id === defaultProvider?.id && data.settings.defaultProviderId === p.id ? [] : [{ key: "default", label: t("设为默认模型"), onSelect: () => void makeDefault(p) }]),
                      ...(targets.length ? [{ key: "copy", label: t("复制到其他工作空间"), onSelect: () => startCopy(p) }] : []),
                      {
                        key: "delete",
                        label: t("删除"),
                        destructive: true,
                        onSelect: () => {
                          shown.current = p;
                          setDeleting(p);
                        },
                      },
                    ]
                  : []
              }
              menuLabel={t("更多操作 · {name}", { name: p.name })}
            />
          ))}
        </ul>
      )}
      {mounted && slot && (
        <ProviderDrawer
          key={slot.key}
          provider={current}
          data={data}
          open={!!drawer}
          readOnly={!owner}
          refresh={refresh}
          onClose={closeDrawer}
          onSaved={(id) => setDrawer((d) => (d ? { ...d, id } : d))}
          // 从首页「添加模型连接」来、这是工作空间的第一个模型连接（Kumi 默认就用它）：测试通过就回首页接着问
          // 等抽屉按保存后的状态重新渲染（不再算「有未保存的更改」）再走，免得离开前又问一次「放弃未保存的更改？」
          onTestedNew={fromHome.current && firstProvider.current ? () => window.setTimeout(() => go({ name: "home" }), 50) : undefined}
          copyTargets={targets}
        />
      )}
      {copying &&
        (copying.provider ? (
          <CopyProviderDialog key={copying.key} mode="push" provider={copying.provider} targets={targets} open={copying.open} onClose={endCopy} refresh={refresh} />
        ) : (
          <CopyProviderDialog key={copying.key} mode="pull" workspaceName={data.workspace.name} open={copying.open} onClose={endCopy} refresh={refresh} />
        ))}
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={t("删除模型连接「{name}」？", { name: target?.name ?? "" })}
        description={
          <>
            <p className="m-0">{t("删除后无法恢复。仍有 Agent 在用这个连接时不能删除，需要先在它们的「基本」页签里换成其他连接。")}</p>
            {/* 删的是默认模型 / Kumi 在用的：说清删后改用哪条（稳定性反馈 M15） */}
            {target &&
              providerDeleteImpact(target, providers, data.settings).map((line) => (
                <p key={line} className="mt-2 mb-0 font-medium text-ink" data-provider-delete-impact>
                  {line}
                </p>
              ))}
          </>
        }
        blockedReason={target ? inUseReason(agentsUsing(target, data.resources)) : null}
        errorPrefix={t("删除模型连接失败：")}
        successMessage={t("模型连接已删除")}
        onConfirm={async () => {
          await del(`/resources/${deleting!.id}`);
          await refresh().catch(() => {});
        }}
      />
    </>
  );
}
