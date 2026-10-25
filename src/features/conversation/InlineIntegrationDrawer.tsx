import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api";
import type { Bootstrap, Resource } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { IntegrationDrawer } from "@/features/connections/integrations/IntegrationDrawer";
import { configOf, connectionState, type Connection } from "@/features/connections/integrations/model";
import { conversationReload, integrationChanged, registerIntegrationHost } from "./inlineIntegration";

/** Sheet 的退场动画时长（同集成页） */
const EXIT_MS = 180;

/**
 * 对话页里的集成详情抽屉（设计复核 C1）：盖在对话上打开，背后还是这条对话。接好（已发布 + 已连接）就关上，只留一条「接好了」，
 * 通知卡片重新取状态——卡片接着出第一个数、替用户接着答。删除、复制这些不常用的操作去集成页做
 */
export function InlineIntegrationDrawer({ data }: { data: Bootstrap }) {
  const [id, setId] = useState<string | null>(null);
  const [resource, setResource] = useState<Resource | null>(null);
  const [connection, setConnection] = useState<Connection | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const wasReady = useRef<boolean | null>(null);
  useEffect(() => {
    registerIntegrationHost((next) => {
      wasReady.current = null;
      setConnection(undefined);
      setId(next);
      setOpen(true);
    });
    return () => registerIntegrationHost(null);
  }, []);
  const load = async () => {
    if (!id) return;
    const r = await api<Resource>(`/resources/${id}`).catch(() => null);
    if (!r) {
      toast.error(t("找不到这个系统集成，可能已被删除或你没有查看权限"));
      setOpen(false);
      return;
    }
    setResource(r);
  };
  useEffect(() => {
    void load();
  }, [id]);
  // 接好了：关上抽屉、通知卡片；打开时就已经接好的不关
  const ready = !!resource && !!connection && connectionState(connection) === "connected" && configOf(resource).status === "ready";
  useEffect(() => {
    if (!open || !resource || !connection) return;
    if (wasReady.current === null) {
      wasReady.current = ready;
      return;
    }
    if (!wasReady.current && ready) {
      // 一次接好只留一条提示（复核 C3：保存凭据、自动发布、回到对话三条叠在一起，还压住内容）
      // 等保存凭据 / 请求头那一下自己的提示出完再收拢（它在重新取集成之后才弹）
      const name = resource.name;
      setTimeout(() => {
        toast.dismiss();
        toast.success(t("「{name}」接好了", { name }));
      }, 500);
      integrationChanged(resource.id);
      // 接好后服务端已经退出接入模式：页头不再挂「正在接入」
      setTimeout(conversationReload, 600);
      setOpen(false);
    }
    wasReady.current = ready;
  }, [ready, open, !!connection]);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => {
      setId(null);
      setResource(null);
    }, EXIT_MS);
    if (id) integrationChanged(id);
    return () => clearTimeout(timer);
  }, [open]);
  if (!id || !resource) return null;
  return (
    <IntegrationDrawer
      key={resource.id}
      resource={resource}
      open={open}
      role={data.workspace.role}
      connection={connection}
      onConnection={setConnection}
      refresh={load}
      onClose={() => setOpen(false)}
      onDelete={(r) => go({ name: "connections", tab: "integrations", id: r.id })}
      inChat
    />
  );
}
