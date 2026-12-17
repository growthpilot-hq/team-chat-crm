"use client";

import { format } from "date-fns";
import { useLocale, useTranslations } from "next-intl";
import { getDateLocale } from "@/i18n/date-locale";
import type { LeadTask } from "@/lib/sales/sales";

/** The wording every sales screen shares. */
export function useSalesText() {
  const t = useTranslations("Sales");
  const dateLocale = getDateLocale(useLocale());
  return {
    t,
    when: (at: string) => format(new Date(at), "EEE d MMM, h:mm a", { locale: dateLocale }),
    taskName: (task: Pick<LeadTask, "kind" | "step">) => t(`task.${task.kind}`, { step: task.step ?? 1 }),
  };
}
