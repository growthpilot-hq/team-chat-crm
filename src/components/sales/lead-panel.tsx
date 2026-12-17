"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, History, ListChecks, TrendingUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { canSendMessages } from "@/lib/auth/roles";
import { addContactTag, deleteContactTag } from "@/lib/contacts/tag-api";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  dueBucket,
  LEAD_SELECT,
  LOST_REASONS,
  SALES_CHANGED,
  salesAction,
  TEMPERATURES,
  type Appointment,
  type Lead,
  type LeadEvent,
  type LeadTask,
  type Outcome,
} from "@/lib/sales/sales";
import { TimePick } from "./time-pick";
import { useSalesText } from "./use-sales-text";

interface Loaded {
  contactId: string;
  lead: Lead | null;
  task: LeadTask | null;
  appointment: Appointment | null;
  events: LeadEvent[];
  stages: { sales_key: string; name: string }[];
  tags: { id: string; key: string; name: string; on: boolean }[];
}

type Form = "done" | "follow" | "book" | "move" | "lost" | null;

const chip = (on: boolean) =>
  cn(
    "min-h-10 rounded-full border px-3 text-xs font-medium transition-colors disabled:opacity-50 lg:min-h-7 lg:px-2.5",
    on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:bg-muted",
  );

const Heading = ({ icon: Icon, children }: { icon: typeof History; children: React.ReactNode }) => (
  <h4 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
    <Icon className="h-3 w-3" />
    {children}
  </h4>
);

/**
 * Where this customer is and what to do next: the salesman's controls, in the
 * chat's side panel and on the follow-ups page. Shows nothing until the boss
 * has turned sales follow-up on.
 */
export function LeadPanel({
  contactId,
  conversationId,
  className,
}: {
  contactId: string;
  conversationId?: string | null;
  /** Spacing from the surrounding panel; applied only when there is something to show. */
  className?: string;
}) {
  const { t, when, taskName } = useSalesText();
  const { accountRole } = useAuth();
  const canAct = accountRole ? canSendMessages(accountRole) : false;
  const [data, setData] = useState<Loaded | null>(null);
  const [off, setOff] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [allHistory, setAllHistory] = useState(false);

  const load = useCallback(async () => {
    const db = createClient();
    const settings = await db.from("sales_settings").select("pipeline_id").maybeSingle();
    if (!settings.data) {
      setOff(true);
      return;
    }
    const pipeline = settings.data.pipeline_id as string;
    const [lead, task, appointment, events, stages, tags, links] = await Promise.all([
      db.from("deals").select(LEAD_SELECT).eq("contact_id", contactId).eq("pipeline_id", pipeline).eq("is_lead", true).maybeSingle(),
      db.from("lead_tasks").select("*").eq("contact_id", contactId).is("done_at", null).limit(1),
      db.from("lead_appointments").select("*").eq("contact_id", contactId).in("status", ["booked", "confirmed"]).limit(1),
      db.from("lead_events").select("id, kind, detail, created_at").eq("contact_id", contactId).order("created_at", { ascending: false }).limit(50),
      db.from("pipeline_stages").select("sales_key, name").eq("pipeline_id", pipeline).order("position"),
      db.from("tags").select("id, name, sales_key").like("sales_key", "flag:%"),
      db.from("contact_tags").select("tag_id").eq("contact_id", contactId),
    ]);
    const on = new Set((links.data ?? []).map((l) => l.tag_id as string));
    setOff(false);
    setData({
      contactId,
      lead: (lead.data as unknown as Lead | null) ?? null,
      task: (task.data?.[0] as LeadTask | undefined) ?? null,
      appointment: (appointment.data?.[0] as Appointment | undefined) ?? null,
      events: (events.data ?? []) as LeadEvent[],
      stages: (stages.data ?? []).filter((s) => s.sales_key) as Loaded["stages"],
      tags: (tags.data ?? []).map((tag) => ({
        id: tag.id as string,
        key: (tag.sales_key as string).slice("flag:".length),
        name: tag.name as string,
        on: on.has(tag.id as string),
      })),
    });
  }, [contactId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    window.addEventListener(SALES_CHANGED, load);
    return () => window.removeEventListener(SALES_CHANGED, load);
  }, [load]);

  const close = () => {
    setForm(null);
    setOutcome(null);
    setNote("");
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      close();
    } catch (err) {
      console.error("[sales]", err);
      // P0002: someone else already did it, or it moved.
      toast.error((err as { code?: string }).code === "P0002" ? t("stale") : t("failed"));
      await load();
    }
    setBusy(false);
  };

  const act = (name: string, args: Record<string, unknown>) => run(() => salesAction(createClient(), name, args));

  // A different customer is on screen: never show the last one's controls.
  if (off || !data || data.contactId !== contactId) return null;
  const { lead, task, appointment, events, stages, tags } = data;

  const tagToggle = (tag: Loaded["tags"][number]) =>
    run(async () => {
      if (tag.on) await deleteContactTag(contactId, tag.id);
      else {
        // Hot, warm and cold are one choice, not three.
        const others = (TEMPERATURES as readonly string[]).includes(tag.key)
          ? tags.filter((o) => o.on && (TEMPERATURES as readonly string[]).includes(o.key))
          : [];
        for (const other of others) await deleteContactTag(contactId, other.id);
        await addContactTag(contactId, tag.id);
      }
      window.dispatchEvent(new Event(SALES_CHANGED));
    });

  if (!lead) {
    if (!canAct) return null;
    return (
      <div className={cn("flex flex-col gap-2", className)}>
        <Heading icon={TrendingUp}>{t("lead")}</Heading>
        <p className="text-xs text-muted-foreground">{t("notALead")}</p>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => act("sales_add_lead", { p_contact: contactId, p_conversation: conversationId ?? null })}
        >
          {t("addLead")}
        </Button>
      </div>
    );
  }

  const open = lead.status === "open";
  const bucket = task ? dueBucket(task.due_at, new Date()) : null;
  const move = (key: string, reason?: string) => act("sales_move", { p_deal: lead.id, p_key: key, p_reason: reason ?? null });
  const done = (result: Outcome, next: Date | null = null) =>
    act("sales_task_done", { p_task: task!.id, p_outcome: result, p_next: next?.toISOString() ?? null, p_note: note || null });

  const eventText = (e: LeadEvent) => {
    const d = e.detail;
    if (e.kind === "stage") {
      const name = stages.find((s) => s.sales_key === d.key)?.name ?? d.key ?? "";
      const reason = d.reason && (LOST_REASONS as readonly string[]).includes(d.reason) ? t(`reason.${d.reason}`) : d.reason;
      return reason ? t("history.stageReason", { name, reason }) : t("history.stage", { name });
    }
    if (e.kind === "task") {
      const name = taskName({ kind: d.kind!, step: d.step ?? null });
      return t("history.task", { name, outcome: t(`outcome.${d.outcome ?? "done"}`) });
    }
    if (e.kind === "appointment") return t(`history.appointment_${d.status!}`, { time: when(d.starts_at!) });
    return t(`history.${e.kind}`, { name: d.name ?? "" });
  };

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      {/* Stage */}
      <div className="flex flex-col gap-2">
        <Heading icon={TrendingUp}>{t("lead")}</Heading>
        <select
          aria-label={t("stageLabel")}
          value={lead.stage?.sales_key ?? ""}
          disabled={!canAct || busy}
          onChange={(e) => (e.target.value === "lost" ? setForm("lost") : void move(e.target.value))}
          className="h-9 w-full rounded-lg border border-border bg-card px-2 text-base font-medium text-foreground md:text-sm"
        >
          {stages.map((s) => (
            <option key={s.sales_key} value={s.sales_key}>
              {s.name}
            </option>
          ))}
        </select>
        {lead.status === "lost" && lead.lost_reason && (
          <p className="text-xs text-muted-foreground">
            {(LOST_REASONS as readonly string[]).includes(lead.lost_reason) ? t(`reason.${lead.lost_reason}`) : lead.lost_reason}
          </p>
        )}
        {form === "lost" && (
          <div className="flex flex-col gap-2 rounded-lg border border-border p-2">
            <p className="text-xs font-medium">{t("whyLost")}</p>
            <div className="flex flex-wrap gap-1.5">
              {LOST_REASONS.map((reason) => (
                <button key={reason} type="button" disabled={busy} className={chip(false)} onClick={() => move("lost", reason)}>
                  {t(`reason.${reason}`)}
                </button>
              ))}
            </div>
            <Button size="sm" variant="ghost" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap gap-1.5">
          {tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              aria-pressed={tag.on}
              disabled={!canAct || busy}
              className={chip(tag.on)}
              onClick={() => tagToggle(tag)}
            >
              {tag.name}
            </button>
          ))}
        </div>
      </div>

      {/* Next step */}
      {open && (
        <div className="flex flex-col gap-2">
          <Heading icon={ListChecks}>{t("nextStep")}</Heading>
          <div
            className={cn(
              "rounded-lg border p-3",
              bucket === "overdue" ? "border-destructive/50 bg-destructive/5" : "border-border bg-muted",
            )}
          >
            {task ? (
              <>
                <p className="text-sm font-medium">{taskName(task)}</p>
                <p className={cn("text-xs tabular-nums", bucket === "overdue" ? "font-medium text-destructive" : "text-muted-foreground")}>
                  {bucket === "overdue" ? `${t("overdue")} · ` : ""}
                  {when(task.due_at)}
                </p>
                {task.note && <p className="mt-1 whitespace-pre-wrap text-xs text-muted-foreground">{task.note}</p>}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t("noNextStep")}</p>
            )}
          </div>
          {canAct && (
            <div className="flex flex-wrap gap-1.5">
              {task && (
                <Button size="sm" onClick={() => (form === "done" ? close() : setForm("done"))} aria-expanded={form === "done"}>
                  {t("done")}
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={() => (form === "follow" ? close() : setForm("follow"))} aria-expanded={form === "follow"}>
                {task ? t("changeTime") : t("setFollowUp")}
              </Button>
            </div>
          )}
          {form === "done" && task && (
            <div className="flex flex-col gap-2 rounded-lg border border-border p-2">
              {/* Above the buttons: one tap on a result saves. */}
              <Input
                aria-label={t("noteLabel")}
                placeholder={t("noteLabel")}
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                className="text-base md:text-sm"
              />
              <p className="text-xs font-medium">{t("whatHappened")}</p>
              <div className="flex flex-wrap gap-1.5">
                {(["no_reply", "replied", "done", "not_interested", "wrong_number", "won"] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    disabled={busy}
                    aria-pressed={outcome === o}
                    className={chip(outcome === o)}
                    // Replies need a next time first; the rest are decided.
                    onClick={() => (o === "replied" || o === "done" ? setOutcome(o) : void done(o))}
                  >
                    {t(`outcome.${o}`)}
                  </button>
                ))}
              </div>
              {outcome && (
                <>
                  <p className="text-xs font-medium">{t("nextWhen")}</p>
                  <TimePick label={t("nextWhen")} disabled={busy} onPick={(at) => void done(outcome, at)} />
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => done(outcome)}>
                    {t("noDateYet")}
                  </Button>
                </>
              )}
            </div>
          )}
          {form === "follow" && (
            <div className="flex flex-col gap-2 rounded-lg border border-border p-2">
              <Input
                aria-label={t("noteLabel")}
                placeholder={t("noteLabel")}
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                className="text-base md:text-sm"
              />
              <TimePick
                label={t("setFollowUp")}
                disabled={busy}
                onPick={(at) => void act("sales_follow_up", { p_deal: lead.id, p_due: at.toISOString(), p_note: note || null })}
              />
            </div>
          )}
        </div>
      )}

      {/* Appointment */}
      {open && (
        <div className="flex flex-col gap-2">
          <Heading icon={CalendarClock}>{t("appointment")}</Heading>
          {appointment ? (
            <>
              <p className="text-sm">
                <span className="font-medium tabular-nums">{when(appointment.starts_at)}</span>
                <span className="text-muted-foreground"> · {t(`apptStatus.${appointment.status}`)}</span>
              </p>
              {canAct && (
                <div className="flex flex-wrap gap-1.5">
                  {(["confirmed", "showed", "no_show", "cancelled"] as const)
                    .filter((s) => s !== appointment.status)
                    .map((s) => (
                      <button
                        key={s}
                        type="button"
                        disabled={busy}
                        className={chip(false)}
                        onClick={() => act("sales_appointment", { p_appointment: appointment.id, p_status: s })}
                      >
                        {t(`apptAction.${s}`)}
                      </button>
                    ))}
                  <button type="button" className={chip(form === "move")} onClick={() => (form === "move" ? close() : setForm("move"))}>
                    {t("apptAction.move")}
                  </button>
                </div>
              )}
            </>
          ) : (
            canAct && (
              <Button size="sm" variant="outline" onClick={() => (form === "book" ? close() : setForm("book"))} aria-expanded={form === "book"}>
                {t("book")}
              </Button>
            )
          )}
          {(form === "book" || form === "move") && (
            <TimePick
              label={t("appointment")}
              quick={false}
              initial={appointment?.starts_at}
              disabled={busy}
              onPick={(at) => void act("sales_book", { p_deal: lead.id, p_starts: at.toISOString() })}
            />
          )}
        </div>
      )}

      {/* History */}
      {events.length > 0 && (
        <div className="flex flex-col gap-2">
          <Heading icon={History}>{t("historyTitle")}</Heading>
          <ul className="flex flex-col gap-2 border-l border-border pl-3">
            {(allHistory ? events : events.slice(0, 5)).map((e) => (
              <li key={e.id} className="text-xs">
                <p className="text-foreground">{eventText(e)}</p>
                {e.detail.note && <p className="whitespace-pre-wrap text-muted-foreground">{e.detail.note}</p>}
                <p className="tabular-nums text-muted-foreground">{when(e.created_at)}</p>
              </li>
            ))}
          </ul>
          {events.length > 5 && (
            <Button size="sm" variant="ghost" onClick={() => setAllHistory(!allHistory)}>
              {allHistory ? t("lessHistory") : t("moreHistory")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
