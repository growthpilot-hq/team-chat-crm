"use client";

import { useState } from "react";
import { MessageCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WhatsAppFlow } from "@/components/inbox/whatsapp-flow";

/**
 * Gives a salesman their own WhatsApp number: ask for the name the lead system knows
 * them by, then show the QR code to scan with their company phone.
 */
export function LinkWhatsApp({
  userId,
  defaultName,
  onLinked,
}: {
  userId: string;
  defaultName: string;
  onLinked: () => void;
}) {
  const t = useTranslations("Settings.members");
  const [asking, setAsking] = useState(false);
  const [label, setLabel] = useState(defaultName);
  const [sending, setSending] = useState(false);
  const [watching, setWatching] = useState<string | null>(null);

  const start = async () => {
    setSending(true);
    try {
      const res = await fetch("/api/team/whatsapp/link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, label }),
      });
      const body = await res.json().catch(() => ({}));
      if (body.error === "helper_offline") return toast.error(t("linkHelperOffline"));
      if (body.error === "busy") return toast.error(t("linkBusy"));
      if (body.error === "already_linked") return toast.error(t("linkAlready"));
      if (!res.ok || !body.id) return toast.error(t("linkFailed"));
      setAsking(false);
      setWatching(body.id);
    } catch {
      toast.error(t("linkFailed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setAsking(true)} className="gap-1.5">
        <MessageCircle className="size-4" />
        {t("linkWhatsapp")}
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("linkTitle", { name: defaultName })}</DialogTitle>
            <DialogDescription>{t("linkNameHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`wa-name-${userId}`}>{t("linkNameLabel")}</Label>
            <Input
              id={`wa-name-${userId}`}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="text-base md:text-sm"
            />
          </div>
          <Button onClick={start} disabled={sending || label.trim().length < 2}>
            {t("linkStart")}
          </Button>
        </DialogContent>
      </Dialog>
      <WhatsAppFlow
        id={watching}
        onClose={() => {
          setWatching(null);
          onLinked();
        }}
      />
    </>
  );
}
