"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import { every, teamReport, type Appointment, type Lead, type LeadTask, type SalesmanRow } from "@/lib/sales/sales";
import { useSalesText } from "./use-sales-text";

const COLUMNS = ["open", "overdue", "noNextStep", "followUps", "booked", "showed", "noShow", "showRate", "won", "lost"] as const;
const PERIODS = [7, 30, 90] as const;
const SLOTS = [0, 1, 2, 3, 4];

/** The boss's view: how each salesman is following up, and the timing rules. */
export function TeamReport({
  pipelineId,
  days,
  people,
  onSaved,
}: {
  pipelineId: string;
  days: number[];
  people: { id: string; name: string }[];
  onSaved: () => Promise<void>;
}) {
  const { t } = useSalesText();
  const [period, setPeriod] = useState<number>(30);
  const [rows, setRows] = useState<SalesmanRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const db = createClient();
      const now = new Date();
      const from = new Date(now.getTime() - period * 86_400_000);
      const since = from.toISOString();
      try {
        const [leads, openTasks, doneTasks, appointments] = await Promise.all([
          every<Pick<Lead, "id" | "assigned_to" | "status" | "stage_since">>((a, b) =>
            db.from("deals").select("id, assigned_to, status, stage_since").eq("pipeline_id", pipelineId).eq("is_lead", true).order("id").range(a, b),
          ),
          every<Pick<LeadTask, "deal_id" | "assigned_to" | "due_at">>((a, b) =>
            db.from("lead_tasks").select("deal_id, assigned_to, due_at").is("done_at", null).order("id").range(a, b),
          ),
          every<Pick<LeadTask, "assigned_to" | "done_at">>((a, b) =>
            db.from("lead_tasks").select("assigned_to, done_at").gte("done_at", since).order("id").range(a, b),
          ),
          every<Pick<Appointment, "assigned_to" | "starts_at" | "status">>((a, b) =>
            db.from("lead_appointments").select("assigned_to, starts_at, status").gte("starts_at", since).order("id").range(a, b),
          ),
        ]);
        if (!cancelled) setRows(teamReport({ people, leads, openTasks, doneTasks, appointments, from, now }));
      } catch (err) {
        console.error("[sales] report failed", err);
        if (!cancelled) toast.error(t("loadFailed"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pipelineId, people, period, t]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-1">
        {PERIODS.map((p) => (
          <Button key={p} size="sm" variant={p === period ? "default" : "outline"} aria-pressed={p === period} onClick={() => setPeriod(p)}>
            {t("lastDays", { days: p })}
          </Button>
        ))}
      </div>
      {rows === null ? (
        <div className="flex h-24 items-center justify-center" aria-label={t("loading")}>
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th scope="col" className="sticky left-0 bg-card px-3 py-2 text-left font-medium">
                  {t("salesman")}
                </th>
                {COLUMNS.map((c) => (
                  <th key={c} scope="col" className="px-3 py-2 text-right font-medium">
                    {t(`column.${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border last:border-0">
                  <th scope="row" className="sticky left-0 whitespace-nowrap bg-card px-3 py-2 text-left font-medium">
                    {row.name}
                  </th>
                  {COLUMNS.map((c) => (
                    <td key={c} className={`px-3 py-2 text-right ${c === "overdue" && row.overdue ? "font-semibold text-destructive" : ""}`}>
                      {c === "showRate" ? (row.showRate === null ? "—" : `${row.showRate}%`) : row[c]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      <Timing days={days} onSaved={onSaved} />
    </div>
  );
}

/** How long to wait before each follow-up. */
function Timing({ days, onSaved }: { days: number[]; onSaved: () => Promise<void> }) {
  const { t } = useSalesText();
  const [values, setValues] = useState(() => SLOTS.map((i) => String(days[i] ?? "")));
  const [busy, setBusy] = useState(false);

  const save = async () => {
    // A blank ends the list: fewer boxes filled, fewer follow-ups.
    const firstBlank = values.findIndex((v) => !v.trim());
    const list = values.slice(0, firstBlank === -1 ? values.length : firstBlank).map(Number);
    if (!list.length || list.some((d) => !Number.isInteger(d) || d < 1 || d > 90)) {
      toast.error(t("badDays"));
      return;
    }
    setBusy(true);
    const db = createClient();
    const settings = await db.from("sales_settings").select("account_id").maybeSingle();
    const { error } = await db.from("sales_settings").update({ followup_days: list }).eq("account_id", settings.data?.account_id);
    setBusy(false);
    if (error) {
      toast.error(t("failed"));
      return;
    }
    toast.success(t("saved"));
    await onSaved();
  };

  return (
    <Card className="gap-3 p-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{t("timing")}</legend>
        <div className="flex flex-wrap gap-3">
          {SLOTS.map((i) => (
            <div key={i} className="flex flex-col gap-1">
              <Label htmlFor={`sales-day-${i}`} className="text-xs text-muted-foreground">
                {t("task.follow_up", { step: i + 1 })}
              </Label>
              <Input
                id={`sales-day-${i}`}
                type="number"
                inputMode="numeric"
                min={1}
                max={90}
                className="w-28"
                value={values[i]}
                onChange={(e) => setValues(values.map((v, j) => (j === i ? e.target.value : v)))}
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t("timingHint")}</p>
      </fieldset>
      <div>
        <Button size="sm" onClick={save} disabled={busy}>
          {t("save")}
        </Button>
      </div>
    </Card>
  );
}
