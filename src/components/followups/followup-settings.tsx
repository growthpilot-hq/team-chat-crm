"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

interface Settings {
  enabled: boolean;
  days: number[];
  instructions: string;
  auto_first: boolean;
  ai_ready: boolean;
}

const SLOTS = [0, 1, 2];

/** The boss's part of the follow-ups page. */
export function FollowupSettingsCard({ onSaved }: { onSaved: () => void }) {
  const t = useTranslations("Followups");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [days, setDays] = useState<string[]>(["", "", ""]);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/team/followups/settings")
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data: Settings) => {
        if (cancelled) return;
        setSettings(data);
        setDays(SLOTS.map((i) => String(data.days[i] ?? "")));
        setOpen(!data.enabled);
      })
      .catch(() => toast.error(t("loadFailed")));
    return () => {
      cancelled = true;
    };
  }, [t]);

  if (!settings) return null;

  const save = async () => {
    setSaving(true);
    const body = { ...settings, days: days.filter((d) => d.trim()).map(Number) };
    const res = await fetch("/api/team/followups/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(false);
    if (!res?.ok) {
      const reason = res ? (await res.json().catch(() => null))?.error : null;
      toast.error(reason === "days" ? t("badDays") : t("saveFailed"));
      return;
    }
    setSettings(body);
    toast.success(t("saved"));
    onSaved();
  };

  return (
    <Card className="gap-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Switch
            id="followups-enabled"
            checked={settings.enabled}
            onCheckedChange={(enabled) => {
              setSettings({ ...settings, enabled });
              setOpen(true);
            }}
          />
          <Label htmlFor="followups-enabled">{t("enabled")}</Label>
        </div>
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t("settings")}
        </Button>
      </div>

      {open && (
        <div className="flex flex-col gap-4">
          {!settings.ai_ready && (
            <p className="text-sm text-amber-500">
              {t("noAi")}{" "}
              <Link href="/agents" className="underline">
                {t("addKey")}
              </Link>
            </p>
          )}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t("days")}</legend>
            <div className="flex flex-wrap gap-3">
              {SLOTS.map((i) => (
                <div key={i} className="flex flex-col gap-1">
                  <Label htmlFor={`followup-day-${i}`} className="text-xs text-muted-foreground">
                    {t("dayLabel", { step: i + 1 })}
                  </Label>
                  <Input
                    id={`followup-day-${i}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={30}
                    className="w-24"
                    value={days[i]}
                    onChange={(e) => setDays(days.map((d, j) => (j === i ? e.target.value : d)))}
                  />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t("daysHint")}</p>
          </fieldset>
          <div className="flex flex-col gap-1">
            <Label htmlFor="followup-instructions">{t("instructions")}</Label>
            <Textarea
              id="followup-instructions"
              rows={3}
              maxLength={2000}
              placeholder={t("instructionsPlaceholder")}
              value={settings.instructions}
              onChange={(e) => setSettings({ ...settings, instructions: e.target.value })}
            />
          </div>
          <div className="flex items-start gap-3">
            <Switch
              id="followup-auto"
              checked={settings.auto_first}
              onCheckedChange={(auto_first) => setSettings({ ...settings, auto_first })}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="followup-auto">{t("autoFirst")}</Label>
              <p className="text-xs text-muted-foreground">{t("autoFirstHint")}</p>
            </div>
          </div>
        </div>
      )}

      <div>
        <Button size="sm" onClick={save} disabled={saving}>
          {t("save")}
        </Button>
      </div>
    </Card>
  );
}
