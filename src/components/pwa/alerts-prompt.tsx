"use client";

import { useEffect, useState } from "react";
import { Bell, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import {
  alertsKey,
  alertsOn,
  alertsSupported,
  isInstalled,
  isIphone,
  turnAlertsOn,
} from "@/lib/pwa/alerts-client";

const DISMISSED = "team:alerts-prompt-dismissed";

/** A one-line offer above the inbox until this phone has alerts on. */
export function AlertsPrompt() {
  const t = useTranslations("Inbox.alerts");
  // "install": an iPhone only allows alerts for an app on the home screen.
  const [offer, setOffer] = useState<"install" | { key: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (localStorage.getItem(DISMISSED)) return;
      if (isIphone() && !isInstalled()) {
        if (!cancelled) setOffer("install");
        return;
      }
      if (!alertsSupported() || Notification.permission === "denied" || (await alertsOn())) return;
      const key = await alertsKey();
      if (!cancelled && key) setOffer({ key });
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!offer) return null;

  const turnOn = async (key: string) => {
    setBusy(true);
    const ok = await turnAlertsOn(key).catch(() => false);
    setBusy(false);
    if (ok) {
      setOffer(null);
      toast.success(t("on"));
    } else {
      toast.error(t("failed"));
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-1.5">
      <Bell className="h-4 w-4 shrink-0 text-primary" />
      <p className="min-w-0 flex-1 text-xs text-foreground">{offer === "install" ? t("install") : t("offer")}</p>
      {offer !== "install" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => turnOn(offer.key)}
          className="h-9 shrink-0 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-60"
        >
          {t("turnOn")}
        </button>
      )}
      <button
        type="button"
        aria-label={t("dismiss")}
        onClick={() => {
          localStorage.setItem(DISMISSED, "1");
          setOffer(null);
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
