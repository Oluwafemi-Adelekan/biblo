"use client";

import { useState, useTransition } from "react";
import { ArrowUp, CircleNotch } from "@phosphor-icons/react";
import { askLab } from "@/app/lab/actions";
import type { Pile } from "@/lib/evidence";
import { PileCard } from "@/components/PileCard";

type Turn = {
  q: string;
  status: "thinking" | "done" | "error";
  reply?: string;
  pile?: Pile | null;
  seconds?: number;
  claimed?: number;
  error?: string;
};


export function Lab({ suggestions }: { suggestions: string[] }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, start] = useTransition();

  const ask = (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    const history = turns.filter((t) => t.status === "done").map((t) => ({ q: t.q, a: t.reply ?? "" }));
    const at = turns.length;
    setTurns((ts) => [...ts, { q: question, status: "thinking" }]);
    setDraft("");
    start(async () => {
      const r = await askLab(question, history);
      setTurns((ts) =>
        ts.map((t, i) =>
          i !== at ? t : r.ok
            ? { ...t, status: "done", reply: r.reply, pile: r.pile, seconds: r.seconds, claimed: r.claimed }
            : { ...t, status: "error", error: r.error },
        ),
      );
    });
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[44rem] flex-col px-5 pb-6 pt-6">
      <p className="text-label uppercase text-ink/50">Lab</p>
      <p className="mt-1 text-meta text-ink/60">
        Reads your real records. Writes nothing. Nothing here reaches your chat.
      </p>

      <div className="mt-6 flex flex-1 flex-col gap-6">
        {turns.map((t, i) => (
          <div key={i} className="flex flex-col gap-2">
            <p className="ml-auto max-w-[85%] bg-moss px-3.5 py-2.5 text-body text-bone">{t.q}</p>
            {t.status === "thinking" ? (
              <p className="flex items-center gap-2 text-meta text-ink/60">
                <CircleNotch size={14} weight="bold" className="animate-spin" />
                Reading your records
              </p>
            ) : t.status === "error" ? (
              <p className="text-meta text-ember">{t.error}</p>
            ) : (
              <>
                <p className="text-body text-ink">{t.reply}</p>
                {t.pile ? <PileCard pile={t.pile} claimed={t.claimed} /> : null}
                <p className="text-label uppercase text-ink/40">{t.seconds}s</p>
              </>
            )}
          </div>
        ))}
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            disabled={busy}
            onClick={() => ask(s)}
            className="border border-ink/20 px-3 py-1.5 text-left text-meta text-ink/80 transition-colors duration-press hover:border-ink/50 disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
        className="mt-3 flex items-end gap-2 border border-rule bg-bone px-3 py-2"
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask(draft);
            }
          }}
          rows={1}
          placeholder="Ask about your records"
          className="chat-field max-h-32 min-h-[1.5rem] flex-1 resize-none bg-transparent py-1 text-body text-ink outline-none placeholder:text-ink/35"
        />
        <button
          type="submit"
          aria-label="Ask"
          disabled={busy || !draft.trim()}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-ink text-bone transition-transform duration-press ease-out-strong active:scale-[0.92] disabled:opacity-40"
        >
          {busy ? <CircleNotch size={15} weight="bold" className="animate-spin" /> : <ArrowUp size={16} weight="bold" />}
        </button>
      </form>
    </div>
  );
}
