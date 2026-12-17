"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CaretLeft, CaretRight, X } from "@phosphor-icons/react";

/* The receipts a shared page was built from. Thumbnails sit under the
   note; a tap opens them full screen as slides, swiped on a phone and
   stepped with the arrows or keyboard elsewhere. The slides are a
   native scroll-snap strip, so the swipe is the phone's own. */
export function Receipts({ token, items }: { token: string; items: { alt: string }[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const src = (i: number) => `/s/${token}/receipt/${i}`;

  return (
    <section className="mt-10">
      <h2 className="text-label uppercase text-ink/50">
        {items.length === 1 ? "The receipt" : `The receipts · ${items.length} photos`}
      </h2>
      {/* Uniform squares side by side, as several photos sit in the chat. */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {items.map((r, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setOpen(i)}
            aria-label={`Open photo ${i + 1} of ${items.length}: ${r.alt}`}
            className="size-28 shrink-0 overflow-hidden bg-ink/5 transition-transform duration-press ease-out-strong active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={src(i)} alt="" width={112} height={112} loading="lazy" decoding="async" className="size-full object-cover" />
          </button>
        ))}
      </div>
      {open !== null ? <Slides start={open} items={items} src={src} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function Slides({
  start,
  items,
  src,
  onClose,
}: {
  start: number;
  items: { alt: string }[];
  src: (i: number) => string;
  onClose: () => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState(start);

  const go = useCallback((i: number) => {
    const el = strip.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * el.clientWidth, behavior: reduce ? "auto" : "smooth" });
  }, []);

  /* Open on the photo that was tapped, hold the page still behind it,
     and put focus where a keyboard user can leave. */
  useEffect(() => {
    const el = strip.current;
    if (el) el.scrollLeft = start * el.clientWidth;
    close.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [start]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") go(Math.min(items.length - 1, at + 1));
      if (e.key === "ArrowLeft") go(Math.max(0, at - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [at, go, items.length, onClose]);

  const step = "absolute top-1/2 hidden size-11 -translate-y-1/2 items-center justify-center rounded-full bg-bone/12 text-bone transition-opacity hover:bg-bone/20 disabled:opacity-0 sm:flex";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Receipt photos"
      className="fixed inset-0 z-50 flex flex-col bg-ink/95 motion-safe:animate-[rise_180ms_var(--ease-out-strong)]"
    >
      <div className="flex items-center justify-between px-4 py-3" style={{ paddingTop: "calc(env(safe-area-inset-top) + 0.75rem)" }}>
        <p className="tnum text-meta text-bone/75" aria-live="polite">
          {at + 1} of {items.length}
        </p>
        <button
          ref={close}
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="flex size-10 items-center justify-center rounded-full bg-bone/12 text-bone hover:bg-bone/20"
        >
          <X size={20} weight="bold" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        <div
          ref={strip}
          onScroll={(e) => {
            const el = e.currentTarget;
            setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
          }}
          className="flex h-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {items.map((r, i) => (
            <div key={i} className="flex h-full w-full shrink-0 snap-center items-center justify-center px-3 pb-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src(i)} alt={r.alt} decoding="async" className="max-h-full max-w-full object-contain" />
            </div>
          ))}
        </div>
        <button type="button" aria-label="Previous photo" disabled={at === 0} onClick={() => go(at - 1)} className={`${step} left-4`}>
          <CaretLeft size={20} weight="bold" />
        </button>
        <button type="button" aria-label="Next photo" disabled={at === items.length - 1} onClick={() => go(at + 1)} className={`${step} right-4`}>
          <CaretRight size={20} weight="bold" />
        </button>
      </div>

      {items.length > 1 ? (
        <div className="flex justify-center gap-1.5 pb-5" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 1.25rem)" }} aria-hidden>
          {items.map((_, i) => (
            <span key={i} className={`h-1.5 w-1.5 rounded-full ${i === at ? "bg-bone" : "bg-bone/30"}`} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
