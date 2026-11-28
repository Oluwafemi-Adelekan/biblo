"use client";

import { useState } from "react";
import Link from "next/link";
import { CaretDown, Receipt, WarningDiamond } from "@phosphor-icons/react";
import type { Pile } from "@/lib/evidence";
import { naira } from "@/lib/format";

const n0 = (v: number) => naira(v, { decimals: 0 });

/* One folded line under the answer; open it for the pile, sectioned
   by day (or by month over a long stretch). Each line opens the entry
   it came from. */
export function PileCard({ pile, claimed }: { pile: Pile; claimed?: number }) {
  const [open, setOpen] = useState(false);
  const whole = pile.groups.every((g) => g.rows.every((r) => r.qty === undefined || Number.isInteger(r.qty)));
  const unit =
    pile.kind === "items"
      ? whole ? (pile.units === 1 ? "pack" : "packs") : "items"
      : pile.units === 1 ? "entry" : "entries";
  const units = Number.isInteger(pile.units) ? pile.units : Math.round(pile.units * 100) / 100;

  return (
    <div className="border border-rule bg-bone">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
      >
        <Receipt size={15} className="shrink-0 text-ink/60" />
        <span className="min-w-0 flex-1 text-meta text-ink">
          {pile.title} · {units} {unit} · <span className="tnum">{n0(pile.total)}</span> · {pile.days}{" "}
          {pile.days === 1 ? "day" : "days"}
        </span>
        <CaretDown
          size={12}
          weight="bold"
          className={"shrink-0 text-ink/50 transition-transform duration-press ease-out-strong " + (open ? "rotate-180" : "")}
        />
      </button>

      {claimed !== undefined && Math.abs(claimed - pile.total) > 1 ? (
        <p className="flex gap-1.5 border-t border-rule px-3 py-2 text-meta text-ink/80">
          <WarningDiamond size={14} weight="fill" className="mt-[0.2em] shrink-0 text-ember" />
          The reply said {n0(claimed)}; these records add up to {n0(pile.total)}.
        </p>
      ) : null}

      {open ? (
        <div className="border-t border-rule">
          {pile.groups.map((g) => (
            <div key={g.key}>
              <div className="flex items-center justify-between bg-sage-dim px-3 py-1.5">
                <span className="text-label uppercase text-ink/60">{g.label}</span>
                <span className="tnum text-meta text-ink/70">{n0(g.subtotal)}</span>
              </div>
              {g.rows.map((r, i) => (
                <Link
                  key={`${r.expenseId}-${i}`}
                  href={`/expenses/${r.expenseId}`}
                  className="flex items-start justify-between gap-3 border-t border-rule px-3 py-2 transition-colors duration-press hover:bg-ink/5"
                >
                  <span className="min-w-0">
                    <span className="block text-meta text-ink">{r.name}</span>
                    {r.where ? (
                      <span className="block truncate text-label uppercase text-ink/45">{r.where}</span>
                    ) : null}
                  </span>
                  <span className="tnum shrink-0 text-meta text-ink/80">
                    {r.qty !== undefined && r.unit !== undefined
                      ? `${r.qty} × ${n0(r.unit)} = ${n0(r.total)}`
                      : n0(r.total)}
                  </span>
                </Link>
              ))}
            </div>
          ))}
          {pile.unknownIds.length ? (
            <p className="border-t border-rule px-3 py-2 text-label text-ink/45">
              {pile.unknownIds.length} {pile.unknownIds.length === 1 ? "id" : "ids"} the model named do not exist
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
