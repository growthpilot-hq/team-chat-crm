"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Progress = { kind: "working" } | { kind: "scan"; qr: string | null };
type Outcome = "ready" | "scan" | "failed" | "helper_offline" | "slow";

/** Longest we wait for the office computer to answer. */
const GIVE_UP_MS = 240_000;

/**
 * Follows one restart note until the Mac helper has finished with it.
 * Reports the QR code while the number waits to be linked.
 */
function Watch({
  id,
  onProgress,
  onDone,
}: {
  id: string;
  onProgress: (p: Progress) => void;
  onDone: (outcome: Outcome) => void;
}) {
  const latest = useRef({ onProgress, onDone });
  useEffect(() => {
    latest.current = { onProgress, onDone };
  });

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const look = async () => {
      try {
        const res = await fetch(`/api/team/whatsapp/restart?id=${encodeURIComponent(id)}`, { cache: "no-store" });
        const body = await res.json().catch(() => ({}));
        if (stop) return;
        if (!res.ok) return latest.current.onDone("failed");
        if (body.state === "ready") return latest.current.onDone("ready");
        if (body.state === "failed") return latest.current.onDone("failed");
        if (body.state === "helper_offline") return latest.current.onDone("helper_offline");
        if (body.state === "scan") {
          // Staff cannot scan: the boss is told instead.
          if (!body.qr) return latest.current.onDone("scan");
          latest.current.onProgress({ kind: "scan", qr: body.qr });
        } else {
          latest.current.onProgress({ kind: "working" });
        }
      } catch {
        // A blip on the phone's connection: keep trying until the time is up.
      }
      if (stop) return;
      if (Date.now() - started > GIVE_UP_MS) return latest.current.onDone("slow");
      timer = setTimeout(look, 2500);
    };
    look();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [id]);

  return null;
}


/**
 * The window shown while the office Mac works on a restart or a new number:
 * a spinner, then the QR code if one must be scanned, then a toast with the result.
 */
export function WhatsAppFlow({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useTranslations("Inbox.reconnect");
  const [progress, setProgress] = useState<Progress>({ kind: "working" });

  const finish = (outcome: Outcome) => {
    setProgress({ kind: "working" });
    onClose();
    if (outcome === "ready") toast.success(t("done"));
    else if (outcome === "scan") toast.error(t("needsScanAskBoss"));
    else if (outcome === "helper_offline") toast.error(t("helperOffline"));
    else if (outcome === "slow") toast.error(t("slow"));
    else toast.error(t("failed"));
  };

  const qr = progress.kind === "scan" ? progress.qr : null;
  return (
    <>
      <Dialog open={!!id} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{qr ? t("scanTitle") : t("working")}</DialogTitle>
            <DialogDescription>{qr ? t("scanSteps") : t("waitNote")}</DialogDescription>
          </DialogHeader>
          <div className="flex h-64 items-center justify-center rounded-lg bg-white">
            {qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt={t("scanTitle")} className="h-60 w-60 [image-rendering:pixelated]" />
            ) : (
              <RefreshCw className="h-8 w-8 animate-spin text-neutral-400" />
            )}
          </div>
        </DialogContent>
      </Dialog>
      {id && <Watch id={id} onProgress={setProgress} onDone={finish} />}
    </>
  );
}
