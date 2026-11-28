import "server-only";
import {
  BUCKET,
  db,
  files,
  fromExpense,
  fromMessage,
  META_TYPE,
  metaEntry,
  toExpense,
  toMessage,
} from "./supabase";
import type { Attachment, Category, Expense, LineItem, Message } from "./schema";
import { ownerId, viewerId } from "./viewer";

/* ============================================================
   WRITES. All of them, in one place.

   Everything goes through the secret key on the server. Nothing
   here runs in the browser, and nothing here touches the local
   filesystem, which is what makes the app deployable: a Vercel
   function has no disk to write to.
   ============================================================ */

function boom(what: string, error: { message: string }): never {
  throw new Error(`Could not ${what}: ${error.message}`);
}

/** Ids stay human-readable (exp_0049) so they are easy to talk about
 *  when correcting a row by hand. Derived from the current maximum
 *  rather than a counter, so it survives a restore. */
async function nextId(table: "expenses" | "messages", prefix: string) {
  const { data, error } = await db()
    .from(table)
    .select("id")
    .order("id", { ascending: false })
    .limit(1);
  if (error) boom(`read the last ${table} id`, error);
  const last = data?.[0]?.id as string | undefined;
  const n = last ? Number(last.split("_")[1]) : 0;
  return `${prefix}_${String((Number.isFinite(n) ? n : 0) + 1).padStart(4, "0")}`;
}

/* --- expenses ------------------------------------------------- */

export async function addExpense(input: {
  date: string;
  time?: string;
  label: string;
  amount: number;
  categoryId: string;
  note?: string;
  raw?: string;
  guessed: boolean;
  check?: string;
  items?: LineItem[];
  how?: Expense["entry"]["how"];
  method?: Expense["method"];
  ai?: boolean;
  /** Money coming BACK into a spend category: a loan repaid, a
   *  refund, a friend settling their share. It is not income - it
   *  cancels the outgoing it belongs to, so the category shows the
   *  net and the month's income is not flattered by it. */
  refund?: boolean;
}): Promise<Expense> {
  const uid = await viewerId();

  /* Direction belongs to the category, not the caller: spend rows go
     negative, income rows positive. This used to hardcode negative,
     which filed a 22,000 debt repayment as spending (exp_0063). */
  const { data: cat } = await db()
    .from("categories")
    .select("kind")
    .eq("user_id", uid)
    .eq("id", input.categoryId)
    .maybeSingle();
  // Income is positive; spending negative; money coming back into a
  // spend category positive, so it nets against that category.
  const dir = cat?.kind === "income" || input.refund ? 1 : -1;

  const row: Expense = {
    id: await nextId("expenses", "exp"),
    date: input.date,
    time: input.time,
    label: input.label,
    amount: dir * Math.abs(input.amount),
    currency: "NGN",
    amountNGN: dir * Math.abs(input.amount),
    categoryId: input.categoryId,
    method: input.method ?? "unknown",
    note: input.note,
    items: input.items ?? [],
    entry: {
      how: input.how ?? "typed",
      raw: input.raw,
      at: new Date().toISOString(),
      guessed: input.guessed,
      check: input.check,
      ...(input.ai ? { ai: true } : {}),
    },
  };

  const { data, error } = await db()
    .from("expenses")
    .insert({ ...fromExpense(row), user_id: uid })
    .select()
    .single();
  if (error) boom("save that expense", error);
  return toExpense(data);
}

/** A field-whitelisted update, used by the assistant when Femi asks
 *  for a change in the chat. Direction is recomputed from the
 *  category that will own the row - preserving the old sign once
 *  made a wrong minus unfixable: the assistant "fixed" it, the tool
 *  kept the sign, and Femi was told something untrue. */
export async function editExpense(
  id: string,
  set: {
    date?: string;
    time?: string;
    label?: string;
    amount?: number;
    categoryId?: string;
    note?: string;
    items?: { name: string; qty: number; unit: number; total: number }[];
  },
) {
  const uid = await viewerId();
  const { data: current, error: readErr } = await db()
    .from("expenses")
    .select("*")
    .eq("user_id", uid)
    .eq("id", id)
    .single();
  if (readErr) boom(`find ${id}`, readErr);

  const patch: Record<string, unknown> = {};
  if (set.date) patch.spent_on = set.date;
  if (set.time) patch.spent_at = set.time;
  if (set.label) patch.label = set.label;
  if (set.note !== undefined) patch.note = set.note;
  if (set.categoryId) patch.category_id = set.categoryId;
  if (set.items) patch.items = set.items;
  if (set.amount !== undefined || set.categoryId) {
    const owner = set.categoryId ?? current.category_id;
    const { data: cat } = await db()
      .from("categories")
      .select("kind")
      .eq("user_id", uid)
      .eq("id", owner)
      .maybeSingle();
    /* An edit keeps the row's own direction: a refund stays a
       refund, spending stays spending. Only the category's kind can
       flip it, never the mere act of correcting a figure. */
    const wasRefund =
      Number(current.amount_ngn) > 0 && cat?.kind !== "income";
    const dir = cat?.kind === "income" || wasRefund ? 1 : -1;
    const abs = Math.abs(
      set.amount !== undefined ? set.amount : Number(current.amount_ngn),
    );
    patch.amount = dir * abs;
    patch.amount_ngn = dir * abs;
  }
  patch.entry = { ...current.entry, aiEdited: true };

  const { error } = await db()
    .from("expenses")
    .update(patch)
    .eq("user_id", uid)
    .eq("id", id);
  if (error) boom(`edit ${id}`, error);
}

export async function deleteExpense(id: string) {
  const { error } = await db()
    .from("expenses")
    .delete()
    .eq("user_id", await viewerId())
    .eq("id", id);
  if (error) boom("delete that expense", error);
}

/* --- the thread ----------------------------------------------- */

export async function addMessage(input: {
  from: Message["from"];
  text?: string;
  attachments?: Attachment[];
  expenseId?: string;
  status?: Message["status"];
  meta?: Message["meta"];
}): Promise<Message> {
  const row: Message = {
    id: await nextId("messages", "msg"),
    at: new Date().toISOString(),
    from: input.from,
    text: input.text,
    attachments: input.attachments ?? [],
    expenseId: input.expenseId,
    status: input.status ?? "done",
    meta: input.meta,
  };

  const uid = await viewerId();
  let { data, error } = await db()
    .from("messages")
    .insert({ ...fromMessage(row), user_id: uid })
    .select()
    .single();

  /* Until the 003 migration runs, the database only knows you, app
     and claude. The reader's replies fall back to the app's name
     rather than failing, so the feature works either way. */
  if (error && input.from === "ai") {
    ({ data, error } = await db()
      .from("messages")
      .insert({ ...fromMessage({ ...row, from: "app" }), user_id: uid })
      .select()
      .single());
  }
  if (error) boom("send that message", error);
  return toMessage(data);
}

/** Rewrites the structured state riding on a message - an approval
 *  moving from open to approved or denied. */
export async function setMessageMeta(
  id: string,
  meta: NonNullable<Message["meta"]>,
) {
  const uid = await viewerId();
  const { data, error: readErr } = await db()
    .from("messages")
    .select("attachments")
    .eq("user_id", uid)
    .eq("id", id)
    .single();
  if (readErr) boom(`find ${id}`, readErr);
  const rest = ((data.attachments ?? []) as Attachment[]).filter(
    (a) => a.type !== META_TYPE,
  );
  const { error } = await db()
    .from("messages")
    .update({ attachments: [...rest, metaEntry(meta)] })
    .eq("user_id", uid)
    .eq("id", id);
  if (error) boom(`update ${id}`, error);
}

/** Takes a message off the pending list once handled. */
export async function completeMessage(id: string, expenseId?: string) {
  const patch: Record<string, unknown> = { status: "done" };
  if (expenseId) patch.expense_id = expenseId;
  const { error } = await db()
    .from("messages")
    .update(patch)
    .eq("user_id", await viewerId())
    .eq("id", id);
  if (error) boom("mark that message handled", error);
}

/* --- files ----------------------------------------------------- */

/** A one-time URL the browser can PUT a file straight to.
 *
 *  Files do not pass through this app any more. A Vercel function
 *  caps its request body at 4.5MB, which is smaller than most photos
 *  a phone takes, so routing uploads through it failed for exactly
 *  the files most worth sending. The browser now talks to Supabase
 *  Storage directly; the bucket stays private, and reads still come
 *  back through /api/file. */
export async function signUpload(name: string) {
  const ext = (/\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? "bin").toLowerCase();
  /* The uploader's id is baked into the key, so getFile can tell
     whose file a key names without another lookup. */
  const key = `${await viewerId()}--${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const { data, error } = await files()
    .storage.from(BUCKET)
    .createSignedUploadUrl(key);
  if (error) boom("prepare that upload", error);

  return { key, url: data.signedUrl };
}

export async function getFile(key: string) {
  /* A key names its owner; a key from before accounts names nobody
     and belongs to the owner of the house. Anyone else asking for a
     file that is not theirs gets the same nothing a bad key gets. */
  const uid = await viewerId();
  const owned = key.includes("--")
    ? key.startsWith(`${uid}--`)
    : uid === (await ownerId());
  if (!owned) return null;

  const { data, error } = await files().storage.from(BUCKET).download(key);
  if (error) return null;
  return data;
}

/* --- budget ---------------------------------------------------- */

export async function saveBudget(
  month: string,
  income: number,
  caps: Record<string, number>,
) {
  const total = Object.values(caps).reduce((a, c) => a + c, 0);
  const { error } = await db()
    .from("budgets")
    .upsert(
      {
        user_id: await viewerId(),
        month,
        income,
        total,
        caps,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,month" },
    );
  if (error) boom("save that budget", error);
  return { month, income, total, caps };
}

/* --- categories ------------------------------------------------ */

/** Adds a category and, if given a cap, writes it into that month's
 *  budget in the same pass so the two never drift apart. */
export async function addCategory(input: {
  name: string;
  icon: string;
  cap: number;
  month: string;
  /** A place money goes, or a place it comes from. */
  kind?: "spend" | "income";
}): Promise<Category> {
  const id = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);

  if (!id) throw new Error("That name has no letters in it.");

  const uid = await viewerId();
  const existing = await db()
    .from("categories")
    .select("id")
    .eq("user_id", uid)
    .eq("id", id)
    .maybeSingle();
  if (existing.data) throw new Error(`${input.name} already exists.`);

  const kind = input.kind === "income" ? "income" : "spend";
  // Spending sorts above income, and each new one goes below its own.
  const { data: top } = await db()
    .from("categories")
    .select("sort")
    .eq("user_id", uid)
    .eq("kind", kind)
    .order("sort", { ascending: false })
    .limit(1);

  const { data, error } = await db()
    .from("categories")
    .insert({
      user_id: uid,
      id,
      name: input.name,
      icon: input.icon,
      group: null,
      // Its own name is the first thing to match on; Claude adds more.
      matches: [input.name.toLowerCase()],
      kind,
      sort: (top?.[0]?.sort ?? 0) + 1,
    })
    .select()
    .single();
  if (error) boom("add that category", error);

  if (input.cap > 0) {
    const { data: b } = await db()
      .from("budgets")
      .select("*")
      .eq("user_id", uid)
      .eq("month", input.month)
      .maybeSingle();
    if (b) {
      const caps = { ...(b.caps as Record<string, number>), [id]: input.cap };
      await saveBudget(input.month, Number(b.income), caps);
    }
  }

  return {
    id: data.id,
    name: data.name,
    icon: data.icon,
    group: data.group ?? undefined,
    matches: data.matches ?? [],
    kind: data.kind,
  };
}

/** What the reader is doing right now, one line, on the message it
 *  is reading. The chat shows it in place of a canned script. Merged
 *  into whatever meta the message already carries. Best effort: a
 *  failed write must never stop the read itself. */
export async function setProgress(id: string, line: string) {
  try {
    const uid = await viewerId();
    const { data } = await db().from("messages").select("attachments").eq("user_id", uid).eq("id", id).single();
    const all = (data?.attachments ?? []) as Attachment[];
    const carrier = all.find((a) => a.type === META_TYPE);
    let meta: NonNullable<Message["meta"]> = {};
    if (carrier) {
      try {
        meta = JSON.parse(carrier.url);
      } catch {}
    }
    const rest = all.filter((a) => a.type !== META_TYPE);
    await db()
      .from("messages")
      .update({ attachments: [...rest, metaEntry({ ...meta, progress: line })] })
      .eq("user_id", uid)
      .eq("id", id);
  } catch {}
}
