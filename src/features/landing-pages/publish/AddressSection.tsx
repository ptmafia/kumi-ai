import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PencilLine } from "lucide-react";
import type { LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import { SLUG_RE } from "../../../../shared/landing-pages/source.ts";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { CopyField, Section } from "@/features/forms/publish/ui";
import { changeLandingAddress } from "../api";
import { addressPreview, hostingLabel } from "../model";

/**
 * 地址（静态稿 07 左上）：线上地址（没发布时是发布后会用的地址）、托管方式（不写供应商名）、复制、改地址。
 * 改地址 = 已发布的把线上那一版发到新地址、旧地址下线（和应用一样）；没发布只改地址。
 */
export function AddressSection({
  record,
  canEdit,
  onRecord,
}: {
  record: LandingPageRecord;
  canEdit: boolean;
  onRecord: (r: LandingPageRecord) => void;
}) {
  const [editing, setEditing] = useState(false);
  const published = record.publishedVersion !== null && !!record.url;
  const url = published ? record.url! : record.planned.url;
  const host = hostingLabel(
    published && record.host ? record.host : record.planned.host,
  );
  // 已发布在 Kumi 托管、但现在发布会去独立站点（工作空间刚开通应用发布）：下次发布换地址
  const moving = published && record.host !== record.planned.host;
  return (
    <Section
      title={t("地址")}
      description={
        published
          ? t("PC 与手机同一个地址，按屏幕宽度切换。")
          : t("发布后在这个地址打开；PC 与手机同一个地址。")
      }
      actions={
        canEdit && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setEditing(true)}
            data-lp-address-edit
          >
            <PencilLine />
            {t("改地址")}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-2" data-lp-address>
        <CopyField value={url} label={t("落地页地址")} />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span
            className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-2"
            data-lp-host={
              published && record.host ? record.host : record.planned.host
            }
          >
            {host.title}
          </span>
          <span className="min-w-0 flex-1 text-caption text-ink-3">
            {host.hint}
          </span>
        </div>
        {moving && (
          <p className="m-0 text-caption text-warn-fg">
            {t("下次发布会发到新的地址：{url}；现在的地址随之下线。", {
              url: record.planned.url,
            })}
          </p>
        )}
      </div>
      {canEdit && (
        <AddressDialog
          open={editing}
          onOpenChange={setEditing}
          record={record}
          published={published}
          onRecord={onRecord}
        />
      )}
    </Section>
  );
}

function AddressDialog({
  open,
  onOpenChange,
  record,
  published,
  onRecord,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  record: LandingPageRecord;
  published: boolean;
  onRecord: (r: LandingPageRecord) => void;
}) {
  const [slug, setSlug] = useState(record.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (open) {
      setSlug(record.slug);
      setError("");
    }
  }, [open, record.slug]);
  const next = slug.trim().toLowerCase();
  const valid = SLUG_RE.test(next);
  const preview = addressPreview(record.planned, record.slug, next);
  /** 已发布：旧地址会马上失效，先危险确认（和「下线」一样）；没发布直接改 */
  const submit = () => {
    if (!valid || busy || next === record.slug) return;
    if (published) setConfirming(true);
    else void save();
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      onRecord(await changeLandingAddress(record.id, next));
      toast.success(
        published ? t("已发到新地址，旧地址已下线") : t("地址已改好"),
      );
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{t("改地址")}</DialogTitle>
            <DialogDescription>
              {published
                ? t(
                    "线上那一版会重新发到新地址，旧地址马上失效：投出去的广告和发出去的链接要换成新地址。",
                  )
                : t("还没发布，只改发布后用的地址。")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-2">
            <Label htmlFor="lp-slug" className="text-caption text-ink-2">
              {t("地址里的名字")}
            </Label>
            <Input
              id="lp-slug"
              autoFocus
              value={slug}
              maxLength={50}
              aria-invalid={(!valid && slug !== "") || !!error || undefined}
              aria-describedby="lp-slug-hint"
              onChange={(e) => (setSlug(e.target.value), setError(""))}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              className="font-mono"
            />
            <p
              id="lp-slug-hint"
              className={
                !valid && slug !== ""
                  ? "m-0 text-caption text-err-fg"
                  : "m-0 text-caption text-ink-3"
              }
            >
              {!valid && slug !== "" ? (
                t(
                  "只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾",
                )
              ) : (
                <span className="font-mono break-all">{preview}</span>
              )}
            </p>
            {error && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              {t("取消")}
            </Button>
            <Button
              disabled={busy || !valid || next === record.slug}
              onClick={submit}
              data-lp-address-save
            >
              {busy && <Spinner className="size-3.5" />}
              {published ? t("发到新地址") : t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t("发到新地址、旧地址下线？")}
        description={t(
          "线上那一版发到 {url}，旧地址 {old} 马上打不开：投放中的广告、发出去的链接要换成新地址。",
          { url: preview, old: record.url ?? "" },
        )}
        confirmLabel={t("发到新地址")}
        tone="danger"
        errorPrefix={t("没能改地址：")}
        onConfirm={save}
      />
    </>
  );
}
