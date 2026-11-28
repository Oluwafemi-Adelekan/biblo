import type { Expense } from "./schema";

/* What an answer about the records rests on. The model names the
   entries it counted; the app pulls the lines and does the sum
   itself, so a number the model got wrong cannot hide behind a
   confident sentence. */

export type Evidence = {
  title: string;
  /** items: only the matching lines inside each entry (Kemps on a
   *  grocery receipt); entries: the whole entry (fuel, Timmy). */
  kind: "items" | "entries";
  ids: string[];
  /** Words a line's name must contain, for kind "items". */
  match?: string;
};

export type PileRow = {
  expenseId: string;
  date: string;
  where: string;
  name: string;
  qty?: number;
  unit?: number;
  total: number;
};
export type PileGroup = { key: string; label: string; rows: PileRow[]; subtotal: number };
export type Pile = {
  title: string;
  kind: Evidence["kind"];
  total: number;
  units: number;
  days: number;
  groups: PileGroup[];
  unknownIds: string[];
};

const asDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export function buildPile(all: Expense[], ev: Evidence): Pile | null {
  const byId = new Map(all.map((e) => [e.id, e]));
  const ids = [...new Set(ev.ids)];
  const unknownIds = ids.filter((id) => !byId.has(id));
  const words = (ev.match ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const kind = ev.kind === "items" && words.length ? "items" : "entries";

  const rows: PileRow[] = [];
  for (const id of ids) {
    const e = byId.get(id);
    if (!e) continue;
    if (kind === "items") {
      /* Some tills print every pack as its own line; the same product
         at the same price on one receipt reads as one row, 10 x 130. */
      const same = new Map<string, PileRow>();
      for (const it of e.items) {
        const name = it.name.toLowerCase();
        if (!words.every((w) => name.includes(w))) continue;
        const k = `${name}@${it.unit}`;
        const prev = same.get(k);
        if (prev) {
          prev.qty = (prev.qty ?? 0) + it.qty;
          prev.total += it.total;
        } else {
          const row = { expenseId: e.id, date: e.date, where: e.label, name: it.name, qty: it.qty, unit: it.unit, total: it.total };
          same.set(k, row);
          rows.push(row);
        }
      }
    } else {
      rows.push({ expenseId: e.id, date: e.date, where: e.note ?? "", name: e.label, total: Math.abs(e.amountNGN) });
    }
  }
  if (rows.length === 0) return null;

  /* A few weeks reads best day by day; anything longer, by month. */
  const dates = rows.map((r) => r.date).sort();
  const span = (asDate(dates[dates.length - 1]).getTime() - asDate(dates[0]).getTime()) / 86_400_000;
  const byMonth = span > 62;

  const groups = new Map<string, PileGroup>();
  for (const r of [...rows].sort((a, b) => b.date.localeCompare(a.date))) {
    const key = byMonth ? r.date.slice(0, 7) : r.date;
    let g = groups.get(key);
    if (!g) {
      const d = asDate(byMonth ? `${key}-01` : key);
      const label = byMonth
        ? d.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
        : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
      g = { key, label, rows: [], subtotal: 0 };
      groups.set(key, g);
    }
    g.rows.push(r);
    g.subtotal += r.total;
  }

  return {
    title: ev.title,
    kind,
    total: rows.reduce((n, r) => n + r.total, 0),
    units: kind === "items" ? rows.reduce((n, r) => n + (r.qty ?? 1), 0) : rows.length,
    days: new Set(dates).size,
    groups: [...groups.values()],
    unknownIds,
  };
}

/** Every entry, in an optional date range, with a line whose name has
 *  all the words in match. The model only sees the newest entries, so
 *  an item question is answered from all of them here instead. */
export function itemIds(all: Expense[], match: string, from?: string, to?: string): string[] {
  const words = match.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return all
    .filter((e) => (!from || e.date >= from) && (!to || e.date <= to))
    .filter((e) => e.items.some((i) => words.every((w) => i.name.toLowerCase().includes(w))))
    .map((e) => e.id);
}
