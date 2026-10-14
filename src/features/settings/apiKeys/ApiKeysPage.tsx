import { useCallback, useEffect, useRef, useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { ResourceRow } from "@/components/ResourceRow";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { ChoiceList } from "@/components/ChoiceList";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { EMPTY_KEY, KEY_EXPIRY_OPTIONS, MAX_KEY_AGENTS, keyDescription, keyPills, keyStatus, toApiKeyPayload, validateApiKey, type ApiKeyRecord } from "./apiKeys";
import { KeyRevealDialog } from "./KeyRevealDialog";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; keys: ApiKeyRecord[] };

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms）），与 ProvidersPage.tsx 一致（F5）。 */
const DRAWER_EXIT_MS = 180;

/**
 * 设置 · API Key（spec §12.3）：列表（创建时间、过期时间、过期标"已过期"）、创建、吊销。只有所有者进得来。
 *
 * 创建抽屉的关闭动画（与 ProvidersPage.tsx 同一套写法，F5）：open={creating} 先触发 Sheet 的退场动画，
 * mounted 延迟 180ms 才变 false 再真正卸载。创建成功时先 closeCreate() 关抽屉、再打开明文弹窗——
 * 两者都用各自的 useDiscardGuard，注册与注销的顺序不冲突（m3-facts §9.6，裁定 M3-24）。
 */
export function ApiKeysPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyRecord | null>(null);
  const shown = useRef<ApiKeyRecord | null>(null);
  const reload = useCallback(
    () =>
      api<ApiKeyRecord[]>("/api-keys")
        .then((keys) => setLoad({ status: "ready", keys }))
        .catch((e) => setLoad({ status: "error", message: (e as Error).message })),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const [creating, setCreating] = useState(false);
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const openCreate = () => {
    clearUnmountTimer();
    setMounted(true);
    setCreating(true);
  };
  const closeCreate = () => {
    setCreating(false);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };

  const now = Date.now();
  const target = revoking ?? shown.current;
  const create = (
    <Button onClick={openCreate}>
      <Plus />
      {t("创建 API Key")}
    </Button>
  );

  return (
    <>
      <SettingsHeader title={t("API Key")} description={t("供外部系统发起会话、调用 Kumi 或指定的 Agent。Key 只在创建时显示一次。")} action={create} />
      {load.status === "loading" && (
        <div className="mx-4 md:mx-8 flex flex-col gap-2" aria-label={t("正在加载 API Key")}>
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}
      {load.status === "error" && <LoadError what={t("API Key 列表")} message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && load.keys.length === 0 && (
        <EmptyState className="flex-none" icon={KeyRound} title={t("还没有 API Key")} description={t("创建后，外部系统可以用它发起会话。")} action={create} />
      )}
      {load.status === "ready" && load.keys.length > 0 && (
        <ul aria-label={t("API Key")} className="mx-4 md:mx-8 mt-0 mb-6 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
          {load.keys.map((k) => (
            <ResourceRow
              key={k.id}
              icon={<KeyRound />}
              name={k.name}
              description={{ text: keyDescription(k), tone: "muted", mono: false }}
              pills={keyPills(k, now)}
              primary={
                keyStatus(k, now) === "revoked"
                  ? null
                  : {
                      label: t("吊销"),
                      onClick: () => {
                        shown.current = k;
                        setRevoking(k);
                      },
                    }
              }
              menu={[]}
              menuLabel={t("更多操作 · {name}", { name: k.name })}
            />
          ))}
        </ul>
      )}
      {mounted && (
        <ApiKeyDrawer
          open={creating}
          agents={data.resources.filter((r) => r.kind === "agent") as Resource<AgentConfig>[]}
          onClose={closeCreate}
          onCreated={async (key) => {
            closeCreate();
            setSecret(key);
            await reload();
          }}
        />
      )}
      {secret && <KeyRevealDialog secret={secret} onClose={() => setSecret(null)} />}
      <ConfirmDialog
        open={!!revoking}
        onClose={() => setRevoking(null)}
        title={t("吊销 API Key「{name}」？", { name: target?.name ?? "" })}
        description={t("吊销后立即生效，无法恢复。用这个 Key 的外部系统会马上调用失败，需要换成新 Key。")}
        confirmLabel={t("吊销")}
        errorPrefix={t("吊销 API Key 失败：")}
        successMessage={t("API Key 已吊销")}
        onConfirm={async () => {
          await del(`/api-keys/${revoking!.id}`);
          await reload();
        }}
      />
    </>
  );
}

/**
 * 创建 API Key 抽屉。`open` 由调用方传入（关闭后还会继续渲染 180ms 播完退场动画，这期间 open 已经是
 * false——dirty、canSubmit 都要跟着立刻失效，与 ProviderDrawer.tsx 同一套写法）。submit 用 ref 挡住重入。
 */
/** 「可访问的 Agent」：共用的多选列表（搜索、已选在前、已选 n / 共 m、最多 50 个、限高滚动）；不勾选 = 全部 */
export function ApiKeyAgentScope({ agents, value, onChange }: { agents: Resource<AgentConfig>[]; value: string[]; onChange: (ids: string[]) => void }) {
  const full = value.length >= MAX_KEY_AGENTS;
  const chosen = new Set(value);
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-ui font-medium text-ink">{t("可访问的 Agent")}</legend>
      <p className="m-0 text-caption text-ink-3">{t("不勾选表示可访问全部 Agent，包括以后新建的。建议只勾选要用的，最多 {n} 个。", { n: MAX_KEY_AGENTS })}</p>
      {agents.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有 Agent。")}</p>
      ) : (
        <ChoiceList
          label={t("可访问的 Agent")}
          aside={<span className={full ? "text-caption text-warn-fg" : "text-caption text-ink-3"}>{full ? t("已选满 {n} 个。", { n: MAX_KEY_AGENTS }) : t("最多 {n} 个", { n: MAX_KEY_AGENTS })}</span>}
          onToggle={(id, next) => onChange(next ? [...value, id] : value.filter((x) => x !== id))}
          items={agents.map((a) => ({
            id: a.id,
            label: a.name,
            checked: chosen.has(a.id),
            disabled: full && !chosen.has(a.id),
            tooltip: full && !chosen.has(a.id) ? t("已选满 {n} 个。", { n: MAX_KEY_AGENTS }) : undefined,
            searchText: a.data?.description,
            description: a.data?.description || undefined,
            leading: <AgentAvatar {...agentAvatarProps(a)} size="xs" />,
            tags: a.data?.status !== "ready" ? <Badge variant="outline">{t("草稿")}</Badge> : undefined,
          }))}
        />
      )}
    </fieldset>
  );
}

function ApiKeyDrawer({
  open,
  agents,
  onClose,
  onCreated,
}: {
  open: boolean;
  agents: Resource<AgentConfig>[];
  onClose: () => void;
  onCreated: (key: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(EMPTY_KEY);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = open && JSON.stringify(draft) !== JSON.stringify(EMPTY_KEY);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateApiKey(draft);
  const errors = tried ? all : {};
  const canSubmit = open && !saving;
  const submitting = useRef(false);
  const submit = async () => {
    if (submitting.current || !canSubmit) return;
    submitting.current = true;
    try {
      setTried(true);
      if (all.name || all.days) {
        document.getElementById(all.name ? "apikey-name" : "apikey-days")?.focus();
        return;
      }
      setSaving(true);
      try {
        const r = await post<{ key: string }>("/api-keys", toApiKeyPayload(draft));
        await onCreated(r.key);
      } catch (e) {
        toast.error(t("创建 API Key 失败：{message}", { message: (e as Error).message }));
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
    }
  };
  return (
    <>
      <Drawer
        open={open}
        onClose={guard.requestClose}
        busy={saving}
        eyebrow={t("API Key")}
        title={t("创建 API Key")}
        footer={
          <>
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              {t("取消")}
            </Button>
            <Button type="submit" form="apikey-form" disabled={!canSubmit}>
              {saving && <Spinner aria-hidden className="size-3.5" />}
              {saving ? t("创建中…") : t("创建")}
            </Button>
          </>
        }
      >
        <form
          id="apikey-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSubmit) return;
            void submit();
          }}
        >
          <FormRow id="apikey-name" label={t("用途名称")} help={t("写清楚谁在用，方便日后吊销。")} error={errors.name} counter={`${draft.name.length} / 80`}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t("例如：CI 流水线")} />}
          </FormRow>
          <FormRow id="apikey-role" label={t("权限")} help={t("只读 Key 不能发起运行。Key 的权限不会超过创建人的角色，创建人被降级时 Key 跟着降级。")}>
            {(a) => (
              <Pick
                {...a}
                label={t("权限")}
                value={draft.role}
                onChange={(v) => setDraft({ ...draft, role: v as "editor" | "member" | "viewer" })}
                options={[
                  { value: "editor", label: t("可编辑（可发起运行，也能修改 Agent 等配置）") },
                  { value: "member", label: t("可使用（可发起运行，不能改配置）") },
                  { value: "viewer", label: t("只读") },
                ]}
              />
            )}
          </FormRow>
          <ApiKeyAgentScope agents={agents} value={draft.agentIds} onChange={(agentIds) => setDraft({ ...draft, agentIds })} />
          <FormRow id="apikey-days" label={t("有效期")} help={t("到期后这个 Key 自动失效，需要时再新建。建议不要选择长期有效。")} error={errors.days}>
            {(a) => <Pick {...a} label={t("有效期")} value={draft.days} onChange={(v) => setDraft({ ...draft, days: v })} options={KEY_EXPIRY_OPTIONS} />}
          </FormRow>
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
