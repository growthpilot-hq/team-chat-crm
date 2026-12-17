"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { WhatsAppFlow } from "@/components/inbox/whatsapp-flow";

/** Restarts WhatsApp through the office Mac, and says plainly if it cannot. */
export function ReconnectWhatsApp() {
  const t = useTranslations("Inbox.reconnect");
  const [starting, setStarting] = useState(false);
  const [watching, setWatching] = useState<string | null>(null);

  const restart = async () => {
    setStarting(true);
    try {
      const res = await fetch("/api/team/whatsapp/restart", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (body.error === "helper_offline") return toast.error(t("helperOffline"));
      if (!res.ok || !body.id) return toast.error(t("failed"));
      setWatching(body.id);
    } catch {
      toast.error(t("failed"));
    } finally {
      setStarting(false);
    }
  };

  const busy = starting || !!watching;
  return (
    <>
      <button
        type="button"
        onClick={restart}
        disabled={busy}
        title={t("button")}
        aria-label={t("button")}
        className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
      >
        <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
        <span className="hidden sm:inline">{busy ? t("working") : t("button")}</span>
      </button>
      <WhatsAppFlow id={watching} onClose={() => setWatching(null)} />
    </>
  );
}
