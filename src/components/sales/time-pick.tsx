"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QUICK_TIMES, quickTime, toLocalInput } from "@/lib/sales/sales";

/** Pick when: one tap for the common times, or any date and time. */
export function TimePick({
  label,
  quick = true,
  initial,
  disabled,
  onPick,
}: {
  label: string;
  /** Off for appointments, which are never "in 2 hours" by habit. */
  quick?: boolean;
  initial?: string;
  disabled?: boolean;
  onPick: (at: Date) => void;
}) {
  const t = useTranslations("Sales");
  const [value, setValue] = useState(() => (initial ? toLocalInput(new Date(initial)) : ""));

  return (
    <div className="flex flex-col gap-2">
      {quick && (
        <div className="flex flex-wrap gap-1.5">
          {QUICK_TIMES.map((choice) => (
            <Button
              key={choice}
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => onPick(quickTime(choice, new Date()))}
            >
              {t(`quick.${choice}`)}
            </Button>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <Input
          type="datetime-local"
          aria-label={label}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="min-w-0 flex-1 text-base md:text-sm"
        />
        <Button size="sm" disabled={disabled || !value} onClick={() => onPick(new Date(value))}>
          {t("set")}
        </Button>
      </div>
    </div>
  );
}
