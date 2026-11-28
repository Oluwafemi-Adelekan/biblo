"use client";

import { useIncomeVisible } from "@/lib/useIncomeVisible";

/* Wraps any headline total: what's left, spent, budget, income.

   One switch (Profile, or the eye on Home), and it reaches everywhere
   those totals appear, like a bank app hiding the balance. Category
   rows and individual entries are left alone deliberately: hiding
   those would make the lists useless, and the point is that a glance
   at the screen should not hand over the headline numbers. */

export function MaskIncome({
  children,
  dots = "••••",
  className,
}: {
  children: React.ReactNode;
  dots?: string;
  className?: string;
}) {
  const { visible } = useIncomeVisible();
  if (visible) return <>{children}</>;
  return (
    <span className={className ?? "text-ink/40"} aria-label="Amount hidden">
      {dots}
    </span>
  );
}
