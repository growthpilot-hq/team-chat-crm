"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { FollowupSettingsCard } from "@/components/followups/followup-settings";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { FOLLOWUPS_CHANGED } from "@/hooks/use-due-followups";
import { createClient } from "@/lib/supabase/client";

interface Followup {
  id: string;
  conversation_id: string;
  quiet_since: string;
  step: number;
  total_steps: number;
  customer_said: string;
  draft: string;
  note: string | null;
  conversation: { wa_session_id: string | null; contact: { name: string | null; phone: string | null } | null } | null;
}

const NOTES = ["no_ai", "ai_failed", "auto_blocked", "send_failed", "maybe_sent"];

/** Messages the AI wrote for customers who went quiet, waiting to be checked. */
export function AiDrafts() {
  const t = useTranslations("Followups");
  const { accountId, accountRole } = useAuth();
  const isBoss = accountRole === "owner" || accountRole === "admin";
  const canSend = accountRole !== "viewer";

  const [rows, setRows] = useState<Followup[] | null>(null);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(true);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    if (!accountId) return;
    const supabase = createClient();
    const [due, numbers, settings] = await Promise.all([
      supabase
        .from("team_followups")
        .select(
          "id, conversation_id, quiet_since, step, total_steps, customer_said, draft, note, conversation:conversations(wa_session_id, contact:contacts(name, phone))",
        )
        .eq("account_id", accountId)
        .eq("status", "due")
        .order("quiet_since", { ascending: false }),
      supabase.from("team_numbers").select("session_id, label").eq("account_id", accountId),
      fetch("/api/team/followups/settings")
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null),
    ]);
    setFailed(!!due.error);
    setNow(Date.now());
    setRows((due.data ?? []) as unknown as Followup[]);
    setOwners(Object.fromEntries((numbers.data ?? []).map((n) => [n.session_id, n.label ?? ""])));
    setEnabled(settings?.enabled !== false);
    window.dispatchEvent(new Event(FOLLOWUPS_CHANGED));
  }, [accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <div className="flex w-full flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {isBoss && <FollowupSettingsCard onSaved={load} />}

      {rows === null ? (
        <div className="flex h-32 items-center justify-center" aria-label={t("loading")}>
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : failed ? (
        <div className="flex flex-col items-center gap-2 py-8">
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <Button variant="outline" onClick={load}>
            {t("retry")}
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {enabled ? t("empty") : isBoss ? t("offBoss") : t("offStaff")}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <FollowupCard
              key={row.id}
              row={row}
              days={Math.floor((now - Date.parse(row.quiet_since)) / 86_400_000)}
              owner={isBoss ? owners[row.conversation?.wa_session_id ?? ""] : undefined}
              canSend={canSend}
              onDone={load}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function FollowupCard({
  row,
  days,
  owner,
  canSend,
  onDone,
}: {
  row: Followup;
  days: number;
  owner?: string;
  canSend: boolean;
  onDone: () => Promise<void>;
}) {
  const t = useTranslations("Followups");
  const [text, setText] = useState(row.draft);
  const [busy, setBusy] = useState(false);
  const contact = row.conversation?.contact;
  const name = contact?.name || contact?.phone || "—";

  const act = async (action: "send" | "skip" | "stop") => {
    setBusy(true);
    const res = await fetch(`/api/team/followups/${row.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, text }),
    }).catch(() => null);
    if (res?.ok) {
      toast.success(t(action === "send" ? "sent" : action === "skip" ? "skipped" : "stopped"));
    } else {
      const reason = res ? (await res.json().catch(() => null))?.error : null;
      // No answer at all: it may have gone through.
      toast.error(
        !res ? t("note_maybe_sent") : reason === "replied" ? t("replied") : reason === "gone" ? t("gone") : reason?.includes(" ") ? reason : t("failed"),
      );
    }
    await onDone();
    setBusy(false);
  };

  return (
    <li>
      <Card className="gap-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="font-medium">{name}</h2>
          <p className="text-xs tabular-nums text-muted-foreground">
            {t("quiet", { days, step: row.step, total: row.total_steps })}
            {owner ? ` · ${owner}` : ""}
          </p>
        </div>
        {row.customer_said && (
          <p className="line-clamp-3 border-l-2 border-border pl-3 text-sm text-muted-foreground">
            <span className="sr-only">{t("theySaid")}: </span>
            {row.customer_said}
          </p>
        )}
        {row.note && NOTES.includes(row.note) && <p className="text-xs text-amber-500">{t(`note_${row.note}`)}</p>}
        <Textarea
          aria-label={t("draftLabel", { name })}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={!canSend || busy}
          className="text-base md:text-sm"
        />
        <div className="flex flex-wrap items-center gap-2">
          {canSend && (
            <>
              <Button size="sm" onClick={() => act("send")} disabled={busy || !text.trim()}>
                {t("send")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => act("skip")} disabled={busy}>
                {t("skip")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => act("stop")} disabled={busy}>
                {t("stop")}
              </Button>
            </>
          )}
          <Link href={`/inbox?c=${row.conversation_id}`} className="ml-auto text-sm underline-offset-4 hover:underline">
            {t("openChat")}
          </Link>
        </div>
      </Card>
    </li>
  );
}
