"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { SALES_CHANGED } from "@/lib/sales/sales";

/** The follow-ups page fires this after one is sent or skipped. */
export const FOLLOWUPS_CHANGED = "team:followups-changed";

/** How many follow-ups wait for this person, for the sidebar. */
export function useDueFollowups(): number {
  const { accountId } = useAuth();
  const pathname = usePathname();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const load = async () => {
      const db = createClient();
      const endOfToday = new Date();
      endOfToday.setHours(23, 59, 59, 999);
      const [drafts, steps] = await Promise.all([
        db.from("team_followups").select("id", { count: "exact", head: true }).eq("account_id", accountId).eq("status", "due"),
        db
          .from("lead_tasks")
          .select("id", { count: "exact", head: true })
          .eq("account_id", accountId)
          .is("done_at", null)
          .lte("due_at", endOfToday.toISOString()),
      ]);
      if (!cancelled && !drafts.error) setCount((drafts.count ?? 0) + (steps.error ? 0 : (steps.count ?? 0)));
    };
    void load();
    const timer = setInterval(load, 5 * 60_000);
    window.addEventListener(FOLLOWUPS_CHANGED, load);
    window.addEventListener(SALES_CHANGED, load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(FOLLOWUPS_CHANGED, load);
      window.removeEventListener(SALES_CHANGED, load);
    };
  }, [accountId, pathname]);

  return count;
}
