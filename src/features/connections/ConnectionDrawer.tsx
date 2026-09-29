import { useRef, useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionFields } from "./ConnectionFields";
import { HistoryPanel } from "./HistoryPanel";
import { canSubmitConnection, draftFromResource, isDraftDirty, savedSecretAfterSave, toConnectionPayload, validateConnection, type ConnField } from "./form";
import type { ConnKind } from "./model";

export type DrawerTab = "config" | "history";
const FIELD_ORDER: ConnField[] = ["name", "description", "url", "headersText", "schemaText"];
const FIELD_DOM: Record<ConnField, string> = { name: "name", description: "description", url: "url", headersText: "headers", schemaText: "schema" };
const LIVE: ConnField[] = ["headersText", "schemaText"];

/**
 * 工具的抽屉（spec §10.3）：新建、编辑、查看都在这里。标签页：配置、历史（Task 3 给 MCP 加「工具」页和连接测试）。
 * - 非所有者以只读方式打开（spec §10.5），底部只有「关闭」；
 * - JSON 字段实时校验，其余字段点「保存」后才标红（spec §10.4）；
 * - 有未保存的更改时，关闭、后退、刷新都先确认（裁定 M3-9）。
 */
export function ConnectionDrawer({
  kind,
  resource,
  open,
  tab,
  onTab,
  readOnly,
  refresh,
  onClose,
}: {
  kind: ConnKind;
  resource: Resource | null;
  /** 是否处于打开状态（F5）：抽屉关闭后调用方会继续渲染这个组件播完退场动画，这时 open 已经是 false。 */
  open: boolean;
  tab: DrawerTab;
  onTab: (tab: DrawerTab) => void;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
}) {
  const [base, setBase] = useState(() => draftFromResource(kind, resource));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  // open 参与判断：关闭后（哪怕还在播退场动画）不再算"脏"，讨论关闭确认、密钥提醒等都该立刻失效（F5）
  const dirty = !readOnly && open && isDraftDirty(draft, base);
  const busy = saving;
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateConnection(kind, draft);
  const errors = Object.fromEntries(FIELD_ORDER.filter((f) => all[f] && (tried || LIVE.includes(f))).map((f) => [f, all[f]]));
  const formId = `${kind}-form`;
  // 已存密钥会不会被沿用按服务端规则算（OAuth 与其他方式之间切换时会被清掉）
  const carry = savedSecretAfterSave(kind, resource, draft.auth);
  // 挡住重入（F1）：连按两次 Enter 或者按 Enter 又点「保存」，不该发出两次请求
  const submitting = useRef(false);

  const save = async (): Promise<Resource | null> => {
    if (submitting.current) return null;
    submitting.current = true;
    try {
      setTried(true);
      const first = FIELD_ORDER.find((f) => all[f]);
      if (first) {
        onTab("config");
        requestAnimationFrame(() => document.getElementById(`${kind}-${FIELD_DOM[first]}`)?.focus());
        return null;
      }
      setSaving(true);
      try {
        const body = toConnectionPayload(kind, draft, resource);
        const saved = resource ? await put<Resource>(`/resources/${resource.id}`, body) : await post<Resource>("/resources", body);
        await refresh().catch(() => {});
        toast.success("连接已保存");
        return saved;
      } catch (e) {
        toast.error(`保存连接失败：${(e as Error).message}`);
        return null;
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
    }
  };

  const onSave = async () => {
    if (await save()) onClose();
  };

  const title = resource?.name ?? (kind === "tool" ? "添加工具" : "添加 MCP 服务");
  const footer = (
    <div className="flex w-full items-center gap-2">
      <span className="ml-auto" />
      {readOnly ? (
        <Button variant="secondary" onClick={onClose}>
          关闭
        </Button>
      ) : (
        <>
          {resource && !dirty && <span className="text-caption text-ink-4">没有需要保存的更改</span>}
          <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
            取消
          </Button>
          {/* 不用 type="submit" form=…：「工具」「历史」页上配置表单已经卸载（Radix Tabs 只渲染当前页），按钮会失效 */}
          <Button disabled={!canSubmitConnection({ readOnly, busy, open, hasResource: !!resource, dirty })} onClick={() => void onSave()}>
            {saving && <Spinner label="保存中" className="size-3.5" />}
            保存
          </Button>
        </>
      )}
    </div>
  );

  return (
    <>
      <Drawer
        open={open}
        onClose={readOnly ? onClose : guard.requestClose}
        busy={busy}
        eyebrow={kind === "tool" ? "工具" : "MCP 服务"}
        title={title}
        description={readOnly ? "只有工作空间所有者可以修改连接。" : undefined}
        footer={footer}
      >
        <Tabs value={tab} onValueChange={(v) => onTab(v as DrawerTab)}>
          <TabsList aria-label="抽屉内容" className="-mx-5 mb-4 px-3">
            <TabsTrigger value="config">配置</TabsTrigger>
            {resource && <TabsTrigger value="history">历史</TabsTrigger>}
          </TabsList>
          <TabsContent value="config">
            <form
              id={formId}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                // F1（评审 Important）：按 Enter 会走到这里；只读、正在保存、或没有改动时不该发起请求
                // （只读抽屉之前会因此发出 PUT，被服务端 403 拒绝）
                if (!canSubmitConnection({ readOnly, busy, open, hasResource: !!resource, dirty })) return;
                void onSave();
              }}
            >
              <ConnectionFields
                kind={kind}
                draft={draft}
                errors={errors}
                onChange={setDraft}
                readOnly={readOnly}
                hasSecret={carry.keepsSecret}
                authState="none"
                authSwitchNote={carry.note}
              />
            </form>
          </TabsContent>
          {resource && (
            <TabsContent value="history">
              <HistoryPanel
                kind={kind}
                resource={resource}
                canRollback={!readOnly}
                blockedReason={dirty ? "有未保存的更改：先保存或放弃，再回滚。" : null}
                onRolledBack={async (updated) => {
                  await refresh().catch(() => {});
                  const next = draftFromResource(kind, updated);
                  setBase(next);
                  setDraft(next);
                }}
              />
            </TabsContent>
          )}
        </Tabs>
      </Drawer>
      {guard.dialog}
    </>
  );
}
