import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Drawer } from "@/components/Drawer";
import { drawerSubject, remoteSaveReason, saveRequest } from "@/components/remoteChangeState";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { useRemoteChange } from "@/components/useRemoteChange";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { t } from "@/lib/i18n";
import { ConnectionFields } from "./ConnectionFields";
import { HistoryPanel } from "./HistoryPanel";
import { McpToolsPanel, type McpTool } from "./McpToolsPanel";
import {
  canSubmitConnection,
  draftFromResource,
  isDraftDirty,
  savedSecretAfterSave,
  toConnectionPayload,
  toggleTool,
  setToolApproval,
  setToolsEnabled,
  validateConnection,
  type ConnField,
} from "./form";
import { draftAfterDiscover, drawerAuthState, drawerCanTest, drawerTestFailure, type ConnKind } from "./model";

export type DrawerTab = "config" | "tools" | "history";
const FIELD_ORDER: ConnField[] = ["name", "description", "url", "headersText", "schemaText"];
const FIELD_DOM: Record<ConnField, string> = { name: "name", description: "description", url: "url", headersText: "headers", schemaText: "schema" };
const LIVE: ConnField[] = ["headersText", "schemaText"];

/**
 * 工具 / MCP 的抽屉（spec §10.3）：新建、编辑、查看都在这里。标签页：配置、工具（MCP）、历史。
 * - 非所有者以只读方式打开（spec §10.5），底部只有「关闭」；
 * - JSON 字段实时校验，其余字段点「保存」后才标红（spec §10.4）；
 * - 有未保存的更改时，关闭、后退、刷新都先确认（裁定 M3-9）；
 * - MCP 底部左侧是「连接测试」，有未保存的更改时是「保存并测试」；测试成功后切到「工具」页（spec §17 第 8 条）。
 *   新建的连接一保存成功就地换成"编辑这一条"（onShow），测试失败也不会停在"新建"：再点保存走 PUT，关掉也不再提示内容会丢；
 * - OAuth 还没授权过时不给连接测试（必然 Unauthorized），说明里写明先去列表点「授权」（spec §14.1 规则 2）；
 * - 已存密钥会不会被沿用按服务端规则算（savedSecretAfterSave）：OAuth 与其他方式之间切换，保存时服务端会清掉旧凭证；
 * - 会发请求的入口（按 Enter、「保存」、「保存并测试」）都先过 canSubmitConnection，并用 ref 挡住重入（Task 2 修复 F1）；
 *   关闭后调用方还会渲染 180ms 播退场动画，这期间 open 为 false，什么都不能再提交（F5）；
 * - 有没有未保存的内容通过 onDirtyChange 报给父组件：列表行的连接测试返回时，有内容就不替换抽屉（修复第 1 轮 F1）；
 * - 这条连接在别处被删除或修改（终审 I1、M1，useRemoteChange）：删除后抽屉不关、草稿留着，保存、保存并测试、连接测试都禁用并写明原因；
 *   别处改过而表单没有改动时直接换成最新版本，有改动时顶部提示、保存前确认覆盖。自己保存、测试、回滚得到的版本先 seen() 记下；
 * - 新建后自己 POST 出来的那一条记在 created 里（复审 N1）：保存后的刷新失败、最新的 bootstrap 里还没有它时，
 *   仍按"编辑这一条"算（PUT、标题、「连接测试」、没有改动不能保存），不会再 POST 出第二条。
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
  onShow,
  discover,
  onDirtyChange,
  skillId,
}: {
  kind: ConnKind;
  /** 工具附带在哪个技能下（新建时从技能详情打开；一致性审查附录 A-10） */
  skillId?: string;
  resource: Resource | null;
  /** 是否处于打开状态（F5）：抽屉关闭后调用方会继续渲染这个组件播完退场动画，这时 open 已经是 false。 */
  open: boolean;
  tab: DrawerTab;
  onTab: (tab: DrawerTab) => void;
  readOnly: boolean;
  refresh: () => Promise<void>;
  onClose: () => void;
  /** 新建后第一次保存成功时，让父组件把抽屉换成这个资源（不重新挂载，抽屉里的状态保留） */
  onShow: (id: string, tab: DrawerTab) => void;
  /** MCP 的连接测试（父组件负责提示、记录失败原因和刷新） */
  discover?: (r: Resource) => Promise<{ updated: Resource } | { error: string }>;
  /** 有没有未保存的内容变化时通知父组件（卸载时报 false） */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [base, setBase] = useState(() => draftFromResource(kind, resource));
  const [draft, setDraft] = useState(base);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  // open 参与判断：关闭后（哪怕还在播退场动画）不再算"脏"，关闭确认、密钥提醒等都该立刻失效（F5）
  const dirty = !readOnly && open && isDraftDirty(draft, base);
  const busy = saving || testing;
  // 连接测试是异步的：结果回来时按那一刻的表单判断有没有改动（F6），不用发起时闭包里的旧值
  const latest = useRef({ draft, base });
  latest.current = { draft, base };

  /** 把表单的基准换成这一份（刚保存好的、别处改过的最新版本）：之后没有改动就不算脏，关闭也不再确认 */
  const adopt = (saved: Resource) => {
    const next = draftFromResource(kind, saved);
    setBase(next);
    setDraft(next);
    setTried(false);
    return next;
  };
  const remote = useRemoteChange({ resource, dirty, noun: t("noun::连接"), paused: testing, adopt: (r) => isDraftDirty(adopt(r), latest.current.draft) });
  const deletedElsewhere = remote.change === "deleted";
  // 这个抽屉自己 POST 出来的那一条（复审 N1）；抽屉按打开次数换 key，重新打开就是新实例，这里自然复位
  const created = useRef<Resource | null>(null);
  // 正在编辑的已保存资源：最新 bootstrap 里的那一份，找不到时是自己刚建出来的那一份。决定 PUT 还是 POST、有没有"没有改动"
  const existing = drawerSubject(resource, created.current);
  // 被删除后 resource 是 null：标题、密钥说明、授权状态、工具列表照旧按最后见到的那一版显示
  const shown = resource ?? remote.known ?? created.current;
  // 已经没法保存了，"放弃未保存的更改"没有意义——关闭前不再拦（与记忆抽屉一致）
  const guard = useDiscardGuard({ active: dirty && !deletedElsewhere, onDiscard: onClose });
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), []);
  const all = validateConnection(kind, draft);
  const errors = Object.fromEntries(FIELD_ORDER.filter((f) => all[f] && (tried || LIVE.includes(f))).map((f) => [f, all[f]]));
  const formId = `${kind}-form`;
  const carry = savedSecretAfterSave(kind, shown, draft.auth, draft.url);
  // 授权状态看"保存之后"（F8 抽成纯函数）：新建或者这次才切到 OAuth，都还没授权，不给连接测试
  const authState = drawerAuthState(kind, shown, draft.auth);
  const canTest = drawerCanTest(kind, authState, readOnly) && !!discover;
  // 能不能提交（F1）：「保存」、按 Enter 和「保存并测试」共用同一个判断
  const canSubmit = canSubmitConnection({ deletedElsewhere, readOnly, busy, open, hasResource: !!existing, dirty });
  // 「保存并测试」要先保存，走 canSubmit；没有改动时的「连接测试」不保存，只要求抽屉开着、没在忙
  const testSaves = !existing || dirty;
  const canRunTest = canTest && !deletedElsewhere && (testSaves ? canSubmit : open && !busy);
  const saveReason = remoteSaveReason(t("noun::连接"), { change: remote.change, hasResource: !!existing, dirty });
  // 挡住重入（F1）：连按两次 Enter、按 Enter 又点「保存」、连点「保存并测试」，都不该发出两次请求
  const submitting = useRef(false);
  const testRunning = useRef(false);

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
      // 别处改过（M1）：先问要不要覆盖，取消就不保存，草稿留着
      if (!(await remote.confirmOverwrite())) return null;
      setSaving(true);
      try {
        const body = toConnectionPayload(kind, draft, existing, { skillId });
        const req = saveRequest(existing);
        const saved = req.method === "PUT" ? await put<Resource>(req.path, body) : await post<Resource>(req.path, body);
        // 最新的 bootstrap 里还没有它（新建，或者新建后刷新失败）：记下来，下一次保存 PUT 到这一条
        if (!resource) created.current = saved;
        remote.seen(saved);
        await refresh().catch(() => {});
        toast.success(t("连接已保存"));
        return saved;
      } catch (e) {
        toast.error(t("保存连接失败：{error}", { error: (e as Error).message }));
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

  const onTest = async () => {
    if (!discover || !canRunTest || testRunning.current) return;
    testRunning.current = true;
    try {
      let target = existing;
      if (testSaves) {
        const saved = await save();
        if (!saved) return;
        target = saved;
        adopt(saved);
        if (!existing) onShow(saved.id, "config");
      }
      setTesting(true);
      setTestError(null);
      try {
        const result = await discover(target!);
        if ("error" in result) setTestError(drawerTestFailure(target!, result.error));
        else {
          if (created.current?.id === result.updated.id) created.current = result.updated;
          remote.seen(result.updated);
          // F6：没有改动就整份换成新结果（服务端去掉了已经不存在的已选工具）；有改动只同步已选工具
          const next = draftAfterDiscover(kind, latest.current, result.updated);
          setBase(next.base);
          setDraft(next.draft);
          onTab("tools");
        }
      } finally {
        setTesting(false);
      }
    } finally {
      testRunning.current = false;
    }
  };

  const title = shown?.name ?? (kind === "tool" ? t("添加工具") : t("添加 MCP 服务"));
  const tools: McpTool[] = shown?.data?.tools ?? [];
  // 被删除后「历史」拿不到了（版本接口 404），停在那一页的切回「配置」
  const history = deletedElsewhere ? null : existing;
  const shownTab = !history && tab === "history" ? "config" : tab;
  // 底栏（docs/ui-patterns.md）：连接测试是辅助操作，靠左；取消 / 保存靠右
  const footerStart = canTest ? (
    <Button variant="ghost" disabled={!canRunTest} onClick={() => void onTest()}>
      {testing && <Spinner label={t("连接中")} className="size-3.5" />}
      {testSaves ? t("保存并测试") : t("连接测试")}
    </Button>
  ) : undefined;
  const footer = readOnly ? (
    <Button variant="secondary" onClick={onClose}>
      {t("关闭")}
    </Button>
  ) : (
    <>
      {saveReason && <span className="text-caption text-ink-3">{saveReason}</span>}
      <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
        {t("取消")}
      </Button>
      {/* 配置页常驻挂载（forceMount + hidden），在「工具」「历史」页上这个按钮照样提交配置表单 */}
      <Button type="submit" form={formId} disabled={!canSubmit}>
        {saving && <Spinner aria-hidden className="size-3.5" />}
        {saving ? t("保存中…") : t("保存")}
      </Button>
    </>
  );

  return (
    <>
      <Drawer
        open={open}
        onClose={readOnly ? onClose : guard.requestClose}
        busy={busy}
        eyebrow={kind === "tool" ? t("工具") : t("MCP 服务")}
        title={title}
        description={readOnly ? t("只有工作空间所有者可以修改连接。") : undefined}
        footer={footer}
        footerStart={footerStart}
      >
        {remote.banner}
        {/* F5：放在页签上方，「工具」「历史」页上测试失败也看得到 */}
        {testError && (
          <p role="alert" className="mt-0 mb-4 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
            {testError}
          </p>
        )}
        <Tabs value={shownTab} onValueChange={(v) => onTab(v as DrawerTab)}>
          <TabsList aria-label={t("详情分页")} className="-mx-5 mb-4 px-3">
            <TabsTrigger value="config">{t("配置")}</TabsTrigger>
            {kind === "mcp" && shown && <TabsTrigger value="tools">{t("工具")}</TabsTrigger>}
            {history && <TabsTrigger value="history">{t("历史")}</TabsTrigger>}
          </TabsList>
          <TabsContent value="config" forceMount hidden={shownTab !== "config"}>
            {/* 手动填写的说明（UX 审查 #15：从 MCP 页挪到这里，只有手填的人才需要） */}
            {kind === "mcp" && !shown && !readOnly && (
              <p data-mcp-manual-note className="mt-0 mb-3 text-caption text-ink-3">
                {t("填服务方给的 MCP 地址就能连。连上后先勾选允许使用的工具并保存，之后 Kumi 就能用。只能在本机运行的服务，要请技术同事先部署成网络地址。")}
              </p>
            )}
            {/* form-submit: only-if !readOnly — 只读时不能保存，底栏只有「关闭」，回车也不该提交 */}
            <form
              id={formId}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                // F1（评审 Important）：按 Enter 会走到这里；只读、正在保存、没有改动或抽屉已经关闭时不该发起请求
                // （只读抽屉之前会因此发出 PUT，被服务端 403 拒绝）
                if (!canSubmit) return;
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
                authState={authState}
                authSwitchNote={carry.note}
              />
            </form>
          </TabsContent>
          {kind === "mcp" && shown && (
            <TabsContent value="tools">
              <McpToolsPanel
                tools={tools}
                enabled={draft.enabledTools}
                readOnly={readOnly}
                onToggle={(name) => setDraft((d) => toggleTool(d, name))}
                onSetMany={(names, on) => setDraft((d) => setToolsEnabled(d, names, on))}
                approvals={draft.toolApproval}
                onApproval={readOnly ? undefined : (name, v) => setDraft((d) => setToolApproval(d, name, v))}
              />
            </TabsContent>
          )}
          {history && (
            <TabsContent value="history">
              <HistoryPanel
                kind={kind}
                resource={history}
                canRollback={!readOnly}
                blockedReason={dirty ? t("有未保存的更改：先保存或放弃，再回滚。") : null}
                onRolledBack={async (updated) => {
                  remote.seen(updated);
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
      {remote.dialog}
    </>
  );
}
