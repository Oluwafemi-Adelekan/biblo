"use server";

import { buildPile, type Evidence, type Pile } from "@/lib/evidence";

/* The lab: questions about the records, answered from the real books
   and never written anywhere. No message, no entry, no approval. It
   exists to try the evidence pile before it goes near the chat. */

type Result =
  | { ok: true; reply: string; pile: Pile | null; seconds: number; claimed?: number }
  | { ok: false; error: string };

/** The last top-level {...} in the text, by brace depth outside strings. */
function lastObject(raw: string): string | undefined {
  let depth = 0, start = -1, inStr = false, esc = false, last: string | undefined;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth++ === 0) start = i; }
    else if (c === "}" && depth > 0 && --depth === 0) last = raw.slice(start, i + 1);
  }
  return last;
}

export async function askLab(question: string, history: { q: string; a: string }[]): Promise<Result> {
  if (process.env.NODE_ENV === "production") return { ok: false, error: "The lab only runs on a local machine." };
  const t = Date.now();
  try {
    const { getExpenses, getCategories } = await import("@/lib/data");
    const [expenses, cats] = await Promise.all([getExpenses(), getCategories()]);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });

    const ledger = expenses
      .map((e) => {
        const head = `${e.id} | ${e.date} | ${e.label} | ${Math.abs(e.amountNGN)} | ${e.amountNGN > 0 ? "in" : "out"} | ${e.categoryId} | ${e.note ?? ""}`;
        return e.items.length
          ? `${head} | items: ${e.items.map((i) => `${i.name} x${i.qty} @${i.unit} =${i.total}`).join("; ")}`
          : head;
      })
      .join("\n");

    const SYSTEM = `You answer questions about Femi's own money records in the Biblo budgeting app, using ONLY the ledger below. Today is ${today} (Africa/Lagos). Amounts are naira.

Keep the reply to at most three short sentences, plain and warm, no emoji, never an em dash. Name the total and how many. Never invent an entry.

When the answer rests on records, also return evidence: the exact ids you counted.
- kind "items" when the question is about a product (Kemps, eggs, Ribena): match is the shortest distinctive word or words that appear in those line item names (e.g. "kemps"), and ids lists EVERY entry whose items contain it.
- kind "entries" when the question is about a category, a person, a merchant or a kind of spending (fuel, Timmy, transport): ids lists every matching entry.
- Fuel for the car is transport or car; generator fuel is electricity. Money coming back to a spend category ("in") nets off it.
- For greetings, advice, or questions that do not rest on records, evidence is null.

Output EXACTLY one JSON object and nothing else:
{"reply":"...","evidence":{"title":"short name of what was counted","kind":"items","ids":["exp_0001"],"match":"kemps"} or null,"total":number or null}

CATEGORIES
${cats.map((c) => `- ${c.id} (${c.name}, ${c.kind})`).join("\n")}

LEDGER (id | date | label | amount | in/out | category | note | items)
${ledger}`;

    const res = await fetch(`${process.env.AZURE_OPENAI_ENDPOINT}/openai/v1/responses`, {
      method: "POST",
      headers: { "api-key": process.env.AZURE_OPENAI_KEY!, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.AZURE_OPENAI_DEPLOYMENT,
        ...(process.env.AZURE_OPENAI_REASONING ? { reasoning: { effort: process.env.AZURE_OPENAI_REASONING } } : {}),
        max_output_tokens: 3000,
        input: [
          { role: "system", content: SYSTEM },
          ...history.slice(-4).flatMap((h) => [
            { role: "user", content: h.q },
            { role: "assistant", content: h.a },
          ]),
          { role: "user", content: question },
        ],
      }),
    });
    if (!res.ok) return { ok: false, error: `The model could not be reached (${res.status}).` };

    const body = (await res.json()) as { output?: { type?: string; content?: { text?: string }[] }[] };
    const text = (body.output ?? [])
      .filter((o) => o.type === "message")
      .map((o) => (o.content ?? []).map((c) => c.text ?? "").join(""))
      .join("")
      .replace(/```(?:json)?/g, "");
    const json = lastObject(text);
    let parsed: { reply?: unknown; evidence?: unknown; total?: unknown };
    try {
      parsed = JSON.parse(json ?? "");
    } catch {
      return { ok: false, error: "The answer could not be read. Try asking again." };
    }

    let pile: Pile | null = null;
    const ev = parsed.evidence as Partial<Evidence> | null | undefined;
    if (ev && Array.isArray(ev.ids)) {
      pile = buildPile(expenses, {
        title: String(ev.title ?? "What was counted"),
        kind: ev.kind === "items" ? "items" : "entries",
        ids: ev.ids.map(String),
        match: typeof ev.match === "string" ? ev.match : undefined,
      });
    }
    const claimed = typeof parsed.total === "number" && Number.isFinite(parsed.total) ? parsed.total : undefined;
    return {
      ok: true,
      reply: String(parsed.reply ?? ""),
      pile,
      claimed,
      seconds: Math.round((Date.now() - t) / 100) / 10,
    };
  } catch (e) {
    return { ok: false, error: "Something went wrong: " + (e instanceof Error ? e.message : String(e)) };
  }
}
