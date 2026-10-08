import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { post, put } from "@/api";
import type { Resource } from "../../../shared/types";
import { Field, Pick } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { OpenArtifact } from "./ArtifactSplit";
import { t } from "@/lib/i18n";

/**
 * 保存到资产库（字段与逻辑同旧版，基线 §1）：本会话已有资产时才出现"保存方式"，
 * 可以新建，也可以"更新到「X」"（PUT，服务端存一个新版本）。归属由用户选，不自动猜。
 */
export function SaveArtifactDialog({
  open,
  onClose,
  artifact,
  sessionArtifacts,
  agentId,
  sessionId,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  artifact: OpenArtifact;
  sessionArtifacts: Resource[];
  agentId: string;
  sessionId: string;
  onSaved: () => Promise<void>;
}) {
  const [target, setTarget] = useState("new");
  const [name, setName] = useState(artifact.title.slice(0, 80));
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTarget("new");
    // <title> 提取的资产标题可能超过服务端 80 字上限（会返回 400），提前截断
    setName(artifact.title.slice(0, 80));
    setDesc("");
  }, [open, artifact.title]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error(t("请输入资产名称"));
      return;
    }
    setBusy(true);
    try {
      const body = {
        kind: "artifact",
        name: name.trim(),
        data: { format: "html", content: artifact.content, description: desc.trim(), agentId, sessionId },
      };
      if (target === "new") await post("/resources", body);
      else await put(`/resources/${target}`, body);
      toast.success(target === "new" ? t("已保存到资产库") : t("已保存为新版本"));
      onClose();
      await onSaved().catch((refreshErr) => {
        // 保存本身已经成功（上面的 toast 已经提示了），这里只是刷新列表失败，
        // 不能把它当成保存失败重新抛出，但也不能悄悄吞掉——用户需要知道该手动刷新了。
        // i18n-ignore：控制台日志，不是界面文案
        console.warn("保存后刷新资产列表失败", refreshErr);
        toast.error(t("已保存，但列表刷新失败，请刷新页面后再继续"));
      });
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("保存到资产库")}</DialogTitle>
          <DialogDescription>{t("留存这份产出，之后可以在「资产库」里找到它。")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="contents">
        <DialogBody>
            {sessionArtifacts.length > 0 && (
              <Field label={t("保存方式")}>
                <Pick
                  label={t("保存方式")}
                  value={target}
                  onChange={setTarget}
                  options={[{ value: "new", label: t("新建资产") }, ...sessionArtifacts.map((r) => ({ value: r.id, label: t("更新到「{name}」", { name: r.name }) }))]}
                />
              </Field>
            )}
            <Field label={t("名称")}>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("给这份资产起个名字")} maxLength={80} />
            </Field>
            <Field label={t("描述")} help={t("一句话说明它是什么，方便以后找到它。")}>
              <Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t("可留空")} maxLength={500} />
            </Field>
        </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner aria-hidden />}
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
