"use client";

import { Eye, EyeSlash } from "@phosphor-icons/react";
import { useIncomeVisible } from "@/lib/useIncomeVisible";

/* The eye beside the headline, the way a bank app does it: one tap
   shows or hides every total on the screen. Same switch as the one
   in Profile, so the two never disagree. */
export function EyeToggle() {
  const { visible, toggle } = useIncomeVisible();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={!visible}
      aria-label={visible ? "Hide amounts" : "Show amounts"}
      className="-my-1.5 inline-flex size-8 items-center justify-center text-ink/45 transition-[transform,color] duration-press ease-out-strong hover:text-ink active:scale-[0.9]"
    >
      {visible ? <Eye size={16} /> : <EyeSlash size={16} />}
    </button>
  );
}
