"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, MessageSquare, Phone } from "lucide-react";
import { toast } from "sonner";
import { AiDrafts } from "@/components/followups/ai-drafts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useAuth } from "@/hooks/use-auth";
import { canSendMessages } from "@/lib/auth/roles";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  dueBucket,
  every,
  LEAD_SELECT,
  SALES_CHANGED,
  salesAction,
  setupPayload,
  type Appointment,
  type Lead,
  type LeadTask,
} from "@/lib/sales/sales";
import { LeadPanel } from "./lead-panel";
import { TeamReport } from "./team-report";
import { useSalesText } from "./use-sales-text";

const TABS = ["today", "upcoming", "none", "noShow", "appointments", "drafts", "team"] as const;
type Tab = (typeof TABS)[number];

interface Loaded {
  on: boolean;
  pipelineId: string;
  days: number[];
  leads: Lead[];
  tasks: LeadTask[];
  appointments: Appointment[];
  people: { id: string; name: string; userId: string }[];
}

/** The salesman's day: what is due, who to chase, who is coming in. */
export function SalesBoard() {
  const { t } = useSalesText();
  const { accountId, accountRole, user } = useAuth();
  const isBoss = accountRole === "owner" || accountRole === "admin";
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("today");
  const [who, setWho] = useState("");
  const [open, setOpen] = useState<Lead | null>(null);
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    if (!accountId) return;
    const db = createClient();
    try {
      const settings = await db.from("sales_settings").select("pipeline_id, followup_days").maybeSingle();
      if (settings.error) throw settings.error;
      if (!settings.data) {
        setData({ on: false, pipelineId: "", days: [], leads: [], tasks: [], appointments: [], people: [] });
        setFailed(false);
        return;
      }
      const pipelineId = settings.data.pipeline_id as string;
      const [leads, tasks, appointments, profiles] = await Promise.all([
        every<Lead>((a, b) =>
          db.from("deals").select(LEAD_SELECT).eq("pipeline_id", pipelineId).eq("is_lead", true).eq("status", "open").order("id").range(a, b),
        ),
        every<LeadTask>((a, b) => db.from("lead_tasks").select("*").is("done_at", null).order("due_at").order("id").range(a, b)),
        every<Appointment>((a, b) =>
          db.from("lead_appointments").select("*").in("status", ["booked", "confirmed"]).order("starts_at").order("id").range(a, b),
        ),
        db.from("profiles").select("id, user_id, full_name").eq("account_id", accountId).order("full_name"),
      ]);
      setNow(new Date());
      setFailed(false);
      setData({
        on: true,
        pipelineId,
        days: settings.data.followup_days as number[],
        leads,
        tasks,
        appointments,
        people: (profiles.data ?? []).map((p) => ({ id: p.id as string, userId: p.user_id as string, name: (p.full_name as string) || "—" })),
      });
    } catch (err) {
      console.error("[sales] load failed", err);
      setFailed(true);
    }
  }, [accountId]);

  useEffect(() => {
    load();
    window.addEventListener(SALES_CHANGED, load);
    // Times pass while the page sits open.
    const timer = setInterval(load, 5 * 60_000);
    return () => {
      window.removeEventListener(SALES_CHANGED, load);
      clearInterval(timer);
    };
  }, [load]);

  if (failed) {
    return (
      <div className="flex flex-col items-center gap-2 py-8">
        <p className="text-sm text-destructive">{t("loadFailed")}</p>
        <Button variant="outline" onClick={load}>
          {t("retry")}
        </Button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="flex h-32 items-center justify-center" aria-label={t("loading")}>
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!data.on) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        {isBoss && <Setup onDone={load} />}
        <AiDrafts />
      </div>
    );
  }

  const { leads, tasks, appointments, people } = data;
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const taskByLead = new Map(tasks.map((task) => [task.deal_id, task]));
  const apptByLead = new Map(appointments.map((a) => [a.deal_id, a]));
  const mine = (lead: Lead) => !who || lead.assigned_to === who;
  const byDue = tasks.flatMap((task) => {
    const lead = leadById.get(task.deal_id);
    return lead && mine(lead) ? [{ lead, task }] : [];
  });

  const lists: Record<"today" | "upcoming" | "none" | "noShow" | "appointments", Lead[]> = {
    today: byDue.filter(({ task }) => dueBucket(task.due_at, now) !== "upcoming").map((r) => r.lead),
    upcoming: byDue.filter(({ task }) => dueBucket(task.due_at, now) === "upcoming").map((r) => r.lead),
    none: leads.filter((l) => mine(l) && !taskByLead.has(l.id) && !apptByLead.has(l.id)),
    noShow: leads.filter((l) => mine(l) && l.stage?.sales_key === "no_show"),
    appointments: appointments.flatMap((a) => {
      const lead = leadById.get(a.deal_id);
      return lead && mine(lead) ? [lead] : [];
    }),
  };

  const shown = TABS.filter((key) => key !== "team" || isBoss);
  const names = new Map(people.map((p) => [p.id, p.name]));

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label={t("lists")} className="-mx-1 flex max-w-full gap-1 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
          {shown.map((key) => {
            const count = key in lists ? lists[key as keyof typeof lists].length : 0;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => setTab(key)}
                className={cn(
                  "shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                  tab === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
                )}
              >
                {t(`tab.${key}`)}
                {count > 0 && <span className="ml-1.5 tabular-nums opacity-70">{count}</span>}
              </button>
            );
          })}
        </div>
        {isBoss && tab !== "drafts" && tab !== "team" && (
          <select
            aria-label={t("salesman")}
            value={who}
            onChange={(e) => setWho(e.target.value)}
            className="ml-auto h-9 rounded-lg border border-border bg-card px-2 text-sm"
          >
            <option value="">{t("everyone")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {tab === "drafts" ? (
        <AiDrafts />
      ) : tab === "team" ? (
        <TeamReport pipelineId={data.pipelineId} days={data.days} people={people} onSaved={load} />
      ) : lists[tab].length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{t(`empty.${tab}`)}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {lists[tab].map((lead) => (
            <LeadCard
              key={lead.id}
              lead={lead}
              task={taskByLead.get(lead.id)}
              appointment={apptByLead.get(lead.id)}
              owner={isBoss ? names.get(lead.assigned_to ?? "") : undefined}
              now={now}
              canAct={!!accountRole && canSendMessages(accountRole) && !!user}
              onOpen={() => setOpen(lead)}
            />
          ))}
        </ul>
      )}

      <Sheet open={!!open} onOpenChange={(next) => !next && setOpen(null)}>
        <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-[92%]">
          {open && (
            <>
              <SheetHeader>
                <SheetTitle>{open.contact?.name || open.contact?.phone || "—"}</SheetTitle>
                <p className="text-sm text-muted-foreground">{open.contact?.phone}</p>
                <Contact lead={open} />
              </SheetHeader>
              <div className="px-4 pb-6">
                <LeadPanel contactId={open.contact_id!} conversationId={open.conversation_id} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

const linkButton =
  "inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium transition-colors hover:bg-muted";

function Contact({ lead }: { lead: Lead }) {
  const { t } = useSalesText();
  const phone = lead.contact?.phone?.replace(/\D/g, "");
  return (
    <div className="flex gap-2">
      {lead.conversation_id && (
        <Link href={`/inbox?c=${lead.conversation_id}`} className={linkButton}>
          <MessageSquare className="h-4 w-4" />
          {t("chat")}
        </Link>
      )}
      {phone && (
        <a href={`tel:+${phone}`} className={linkButton}>
          <Phone className="h-4 w-4" />
          {t("call")}
        </a>
      )}
    </div>
  );
}

function LeadCard({
  lead,
  task,
  appointment,
  owner,
  now,
  canAct,
  onOpen,
}: {
  lead: Lead;
  task?: LeadTask;
  appointment?: Appointment;
  owner?: string;
  now: Date;
  canAct: boolean;
  onOpen: () => void;
}) {
  const { t, when, taskName } = useSalesText();
  const [busy, setBusy] = useState(false);
  const overdue = task ? dueBucket(task.due_at, now) === "overdue" : false;
  // The time has come and nobody has said whether they turned up.
  const unmarked = appointment && Date.parse(appointment.starts_at) < now.getTime();

  const mark = async (status: "showed" | "no_show") => {
    setBusy(true);
    try {
      await salesAction(createClient(), "sales_appointment", { p_appointment: appointment!.id, p_status: status });
    } catch {
      toast.error(t("failed"));
    }
    setBusy(false);
  };

  return (
    <li>
      <Card className={cn("gap-2 p-4", overdue && "border-l-2 border-l-destructive")}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">{lead.contact?.name || lead.contact?.phone || "—"}</h2>
          {lead.stage && (
            <span
              className="rounded-full px-2 py-0.5 text-xs font-medium"
              style={{ backgroundColor: `${lead.stage.color}1f`, color: `color-mix(in oklab, ${lead.stage.color} 75%, var(--foreground))` }}
            >
              {lead.stage.name}
            </span>
          )}
        </div>
        {task && (
          <p className={cn("text-sm tabular-nums", overdue ? "font-medium text-destructive" : "text-muted-foreground")}>
            {taskName(task)} · {when(task.due_at)}
          </p>
        )}
        {task?.note && <p className="line-clamp-2 text-xs text-muted-foreground">{task.note}</p>}
        {appointment && (
          <p className="text-sm tabular-nums">
            {t("appointment")}: {when(appointment.starts_at)} · {t(`apptStatus.${appointment.status}`)}
          </p>
        )}
        {owner && <p className="text-xs text-muted-foreground">{owner}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {canAct && unmarked && (
            <>
              <span className="text-xs font-medium">{t("didTheyCome")}</span>
              <Button size="sm" disabled={busy} onClick={() => mark("showed")}>
                {t("apptAction.showed")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => mark("no_show")}>
                {t("apptAction.no_show")}
              </Button>
            </>
          )}
          <div className="ml-auto flex gap-2">
            <Contact lead={lead} />
            <Button onClick={onOpen}>{t("update")}</Button>
          </div>
        </div>
      </Card>
    </li>
  );
}

function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const { t } = useSalesText();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await salesAction(createClient(), "sales_setup", setupPayload((key) => t(key)));
      await onDone();
    } catch (err) {
      console.error("[sales] setup failed", err);
      toast.error(t("failed"));
    }
    setBusy(false);
  };
  return (
    <Card className="gap-3 p-4">
      <h2 className="font-medium">{t("setupTitle")}</h2>
      <p className="text-sm text-muted-foreground">{t("setupBody")}</p>
      <div>
        <Button onClick={start} disabled={busy}>
          {t("setupButton")}
        </Button>
      </div>
    </Card>
  );
}
