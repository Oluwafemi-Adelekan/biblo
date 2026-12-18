import "server-only";
import { files, BUCKET } from "./supabase";
import { viewerId } from "./viewer";
import { getSettings, saveSettings, type ShareIndexEntry } from "./settings";

/* ============================================================
   SHARED LINKS

   A page of your books that someone without an account can open.
   Built for the case that keeps coming up: a trip everyone chipped
   into, and nine people who need to see the same arithmetic without
   being handed a spreadsheet or signing into anything.

   A share is a SNAPSHOT, not a live view. What the link shows is
   written once, when the link is made, and never re-read from the
   books. That is the whole safety story: revoking a link cannot
   leak anything it had not already shown, and a stale link cannot
   start showing entries filed after it.

   Where it lives: the payload is a JSON object in the attachments
   bucket under a `share--` key, and the owner's profile settings
   keep a small index of what they have shared so they can revoke it.
   No new table, because DDL on this project needs a management token
   the owner mints by hand and which expires within the hour.
   ============================================================ */

export type SharedLine = {
  label: string;
  /** In the document's currency, already converted. */
  amount: number;
  /** As it was actually spent, when that was a different currency. */
  original?: { amount: number; currency: string };
  /** Who the line belongs to. Empty means everyone. */
  who?: string[];
  note?: string;
};

export type SharedPerson = {
  name: string;
  paidIn: number;
  used: number;
  /** paidIn - used. Positive is owed back to them. */
  balance: number;
};

/** A pot several people paid into, spent down, and now have to settle. */
export type LedgerDoc = {
  kind: "ledger";
  people: SharedPerson[];
  lines: SharedLine[];
  totalIn: number;
  totalSpent: number;
  /** Credited to every person for money the pot did not spend, so a
   *  single person's lines add up to what they actually used. */
  creditEach?: number;
  /** Anything the arithmetic could not place, said plainly. */
  open?: string[];
  /** The day everyone had paid back (YYYY-MM-DD). The page then says
   *  so and stops asking for money; the figures stay as they were, so
   *  anyone can still see what they paid back. */
  settled?: string;
  /** A receipt nobody has finished claiming, by group: what is on
   *  it, who has said what is theirs, and how many are left. */
  unclaimed?: {
    group: string;
    items: {
      fr?: string;
      name: string;
      qty: number;
      unit: number;
      claimed: string[];
      left: number;
    }[];
  }[];
};

/** A stretch of one person's own books. */
/** A trip written for other people to follow: what to sort before
 *  leaving, the border, a day-by-day plan, where to stay, and an
 *  optional extension that carries its own warning. */
export type GuideStop = {
  name: string;
  /** One line on what it is and why go. */
  what: string;
  /** What it cost, as paid on the trip this came from. */
  cost?: string;
  /** Something to watch for. */
  warn?: string;
  /** When it is open, e.g. "Wed to Mon, 10am to 6pm. Closed Tuesdays." */
  hours?: string;
  /** A number to call or book on, as written locally. */
  phone?: string;
  /** How far it is from where the group is staying, and how to get there. */
  from?: string;
  link?: string;
};

export type GuideDay = {
  day: string;
  title: string;
  stops: GuideStop[];
  night?: string;
};

export type GuideStay = {
  name: string;
  where: string;
  sleeps: string;
  note?: string;
  url: string;
  /** The listing's own preview image and title, read when published. */
  image?: string;
  listing?: string;
  /** Marks the group's own pick, or a host they recommend. */
  tag?: string;
};

export type GuideDoc = {
  kind: "guide";
  /** One line: the route and the length. */
  summary: string;
  facts: { label: string; value: string }[];
  before: { title: string; points: string[] }[];
  days: GuideDay[];
  stays: GuideStay[];
  extension?: { title: string; adds: string; warning: string; days: GuideDay[] };
  /** What it costs each person, line by line, with the totals marked. */
  budget?: {
    intro: string;
    rows: { item: string; each: string; strong?: boolean }[];
    total?: string;
  };
  short?: string;
  /** A photo at the top of the page, from /public. */
  cover?: string;
  /** Places grouped by kind instead of laid out day by day: a city
   *  guide where the order is the reader's to choose. */
  sections?: { title: string; intro?: string; stops: GuideStop[] }[];
  /** Heading over "before"; defaults to "Before you leave". */
  beforeTitle?: string;
  /** The small print at the bottom. */
  footer?: string;
};

/** A front page for several guides: one link that opens onto all of
 *  them, each as a card that tells its story in a line or two. */
export type CollectionDoc = {
  kind: "collection";
  heading: string;
  intro?: string;
  /** Placeholder in the search field. */
  search?: string;
  items: {
    /** The share token of the guide this card opens. */
    token: string;
    title: string;
    story: string;
    image: string;
    /** What the photo shows, for anyone who cannot see it. */
    alt: string;
    /** "Road trip", "City": also the filter chips. */
    tag: string;
    /** One short line: "10 days · from Lagos". */
    meta: string;
  }[];
};

export type PeriodDoc = {
  kind: "period";
  from: string;
  to: string;
  rows: {
    date: string;
    label: string;
    category: string;
    amount: number;
    note?: string;
  }[];
  totalOut: number;
  totalIn: number;
};

export type SharePayload = {
  v: 1;
  token: string;
  /** Who made it. Carried so a revoke can check ownership without
   *  reading every profile in the database. */
  owner: string;
  by: string;
  title: string;
  note?: string;
  createdAt: string;
  revoked?: boolean;
  doc: LedgerDoc | PeriodDoc | GuideDoc | CollectionDoc;
  /** Photos of the receipts the page was built from, in order. Stored
   *  beside the share under receiptKey() and served only through the
   *  share's own link, so they are as private as the page. */
  receipts?: { alt: string }[];
  /** Where people settle up: shown as its own panel with a copy button,
   *  rather than an account number buried in a sentence. */
  payTo?: { bank: string; number: string; name: string };
};

/** Where a share's nth receipt photo is stored. */
export const receiptKey = (token: string, n: number) => `share--${token}--receipt-${n}.jpg`;

/** A receipt photo, only if the share is live and lists it. */
export async function readReceipt(token: string, n: number): Promise<Blob | null> {
  if (!TOKEN.test(token) || !Number.isInteger(n) || n < 0) return null;
  const share = await readShare(token);
  if (!share || n >= (share.receipts?.length ?? 0)) return null;
  const { data, error } = await files().storage.from(BUCKET).download(receiptKey(token, n));
  return error || !data ? null : data;
}

export type { ShareIndexEntry };

const key = (token: string) => `share--${token}.json`;

/* 22 characters of base62: unguessable, and short enough to read
   out over the phone if it comes to that. Deliberately not a uuid -
   a uuid in a URL looks like something that might be enumerable. */
const ALPHABET =
  "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(22));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const TOKEN = /^[0-9A-Za-z]{22}$/;

/** Read a share. Public: no session, no ownership check, because
 *  holding the link is the permission. Returns null for a token
 *  that never existed and for one that has been revoked - those
 *  two cases look identical from outside on purpose. */
export async function readShare(token: string): Promise<SharePayload | null> {
  /* Local previews: on a dev machine, a file in .local-shares/ named
     after the token wins over storage, so an update to a real guide can
     be followed through the app exactly as it will look live, before
     anything is published. local-* tokens exist only as files. */
  const local = /^local-[a-z0-9-]+$/.test(token);
  if (process.env.NODE_ENV !== "production" && (local || TOKEN.test(token))) {
    try {
      const { readFile } = await import("node:fs/promises");
      return JSON.parse(await readFile(`${process.cwd()}/.local-shares/${token}.json`, "utf8")) as SharePayload;
    } catch {
      if (local) return null;
    }
  }
  if (!TOKEN.test(token)) return null;

  const { data, error } = await files().storage.from(BUCKET).download(key(token));
  if (error || !data) return null;

  try {
    const payload = JSON.parse(await data.text()) as SharePayload;
    if (payload.v !== 1 || payload.revoked) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Publish a document and return its token. */
export async function createShare(input: {
  title: string;
  note?: string;
  by: string;
  doc: LedgerDoc | PeriodDoc | GuideDoc | CollectionDoc;
}): Promise<string> {
  const uid = await viewerId();
  const token = newToken();

  const payload: SharePayload = {
    v: 1,
    token,
    owner: uid,
    by: input.by,
    title: input.title,
    note: input.note,
    createdAt: new Date().toISOString(),
    doc: input.doc,
  };

  await write(payload);

  const settings = await getSettings();
  const index = [
    {
      token,
      title: input.title,
      kind: input.doc.kind,
      createdAt: payload.createdAt,
    },
    ...(settings.shares ?? []),
  ].slice(0, 50);
  await saveSettings({ shares: index });

  return token;
}

/** Stop a link working. The payload stays, flagged, so a link that
 *  is quietly turned off reads the same as one that never was. */
export async function revokeShare(token: string): Promise<boolean> {
  if (!TOKEN.test(token)) return false;
  const uid = await viewerId();

  const { data } = await files().storage.from(BUCKET).download(key(token));
  if (!data) return false;

  let payload: SharePayload;
  try {
    payload = JSON.parse(await data.text()) as SharePayload;
  } catch {
    return false;
  }
  if (payload.owner !== uid) return false;

  await write({ ...payload, revoked: true });

  const settings = await getSettings();
  await saveSettings({
    shares: (settings.shares ?? []).map((s) =>
      s.token === token ? { ...s, revoked: true } : s,
    ),
  });
  return true;
}

/** The viewer's own links, newest first. */
export async function listShares(): Promise<ShareIndexEntry[]> {
  return (await getSettings()).shares ?? [];
}

async function write(payload: SharePayload) {
  const { error } = await files()
    .storage.from(BUCKET)
    .upload(key(payload.token), JSON.stringify(payload), {
      contentType: "application/json",
      upsert: true,
    });
  if (error) throw new Error(`Could not save that link: ${error.message}`);
}
