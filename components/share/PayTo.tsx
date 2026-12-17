"use client";

import { useState } from "react";
import { Check, Copy } from "@phosphor-icons/react";

/* Where to send your share, set apart from the prose: the number large
   and copyable, the bank and the name under it so a transfer app's
   name check can be matched at a glance. */
export function PayTo({ bank, number, name }: { bank: string; number: string; name: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(number);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard refused (an old browser or no permission): the number is still on screen to select.
    }
  };

  return (
    <section className="mt-6 border-y border-rule py-4">
      <p className="text-label uppercase text-ink/50">Send your share to</p>
      <div className="mt-2 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="tnum select-all text-title font-semibold tracking-wide text-ink">{number}</p>
          <p className="mt-0.5 text-meta text-ink/70">
            {bank} · {name}
          </p>
        </div>
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Account number copied" : "Copy account number"}
          className="flex h-10 shrink-0 items-center gap-1.5 rounded-full border border-ink/20 px-4 text-meta font-medium text-ink transition-[transform,border-color] duration-press ease-out-strong hover:border-ink/50 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          {copied ? <Check size={16} weight="bold" /> : <Copy size={16} weight="bold" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
    </section>
  );
}
