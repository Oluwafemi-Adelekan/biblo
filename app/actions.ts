"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerClient } from "@supabase/ssr";
import { COOKIE, token } from "@/lib/auth";
import { getSettings, saveSettings, type Settings } from "@/lib/settings";
import { viewerId } from "@/lib/viewer";
import { getCategories } from "@/lib/data";
import { parseEntry } from "@/lib/parse";
import { MAX_FILES, MAX_FILE_BYTES, tooManyFiles } from "@/lib/limits";
import {
  addCategory,
  addExpense,
  addMessage,
  completeMessage,
  deleteExpense,
  getFile,
  saveBudget,
  setMessageMeta,
  signUpload,
  setProgress,
} from "@/lib/store";
import { buildPile, itemIds } from "@/lib/evidence";
import {
  aiConfigured,
  readWithAI,
  type AiEditT,
  type AiBudgetT,
  type AiNewCategoryT,
  type AiExpenseT,
  type MonthContext,
} from "@/lib/ai";
import { Attachment, type Message } from "@/lib/schema";
import { allInOne, buildSteps, chosen, isEmpty, picked, split, type Answer, type Names, type Step } from "@/lib/approval";
import { dayLabel, naira } from "@/lib/format";
import { z } from "zod";

/* Sending a message is the only way anything gets into Biblo.

   The app answers immediately for anything it can read on its own,
   so the thread is useful before Claude has seen it. What it cannot
   read stays marked pending, and Claude replies into the same
   thread later. */

export async function sendMessage(_prev: unknown, form: FormData) {
  const text = String(form.get("text") ?? "").trim();

  let attachments: Attachment[] = [];
  const raw = String(form.get("attachments") ?? "");
  if (raw) {
    const parsed = z.array(Attachment).safeParse(JSON.parse(raw));
    if (parsed.success) attachments = parsed.data;
  }

  if (!text && attachments.length === 0) {
    return { ok: false as const, error: "Nothing to send." };
  }

  const categories = await getCategories();

  if (attachments.length > 0) {
    const msg = await addMessage({
      from: "you",
      text: text || undefined,
      attachments,
      status: "pending",
    });
    const what =
      attachments.length === 1
        ? attachments[0].name
        : `${attachments.length} files`;
    /* Anything the reader can open itself: pictures, PDFs, text
       files. Only then does the message go to it; otherwise the
       honest fallback below. */
    const readable = attachments.some(
      (a) =>
        a.type.startsWith("image/") ||
        a.type === "application/pdf" ||
        a.type.startsWith("text/") ||
        a.type === "application/json" ||
        /\.(pdf|csv|txt|json|md)$/i.test(a.name),
    );

    if (aiConfigured() && readable) {
      // No ack bubble: the thinking line opens with "Got N files,
      // opening them" - the same sentence, in the right place.
      after(() => processWithReader(msg.id));
    } else {
      // Nobody is scheduled to read what the reader cannot, so say
      // so plainly rather than promising a "shortly" that never comes.
      await completeMessage(msg.id);
      await addMessage({
        from: "app",
        text: aiConfigured()
          ? `I can't read ${what} - only photos, PDFs and CSV or text files. Tell me the figures and I'll file them.`
          : `Got ${what}. I'll go through it shortly.`,
      });
    }
    revalidatePath("/", "layout");
    return { ok: true as const };
  }

  const p = parseEntry(text, categories);

  if (p.amount === null || p.categoryId === null) {
    const msg = await addMessage({ from: "you", text, status: "pending" });

    if (aiConfigured()) {
      // No ack for text: the assistant's reply lands in a moment and
      // an ack would just be noise above it.
      after(() => processWithReader(msg.id));
    } else {
      await addMessage({
        from: "app",
        text: p.check?.startsWith("More than one amount")
          ? "There's more than one expense in that, so I'll go through it properly and file each one shortly."
          : p.amount === null
            ? "I couldn't find an amount in that at a glance, so I'll read it properly shortly."
            : "I'll work out where that belongs and file it shortly.",
      });
    }
    revalidatePath("/", "layout");
    return { ok: true as const };
  }

  const row = await addExpense({
    date: p.date,
    time: new Date().toTimeString().slice(0, 5),
    label: p.label,
    amount: p.amount,
    categoryId: p.categoryId,
    raw: text,
    guessed: p.guessed,
  });

  const category = categories.find((c) => c.id === p.categoryId)?.name ?? "";
  await addMessage({ from: "you", text, expenseId: row.id });
  await addMessage({
    from: "app",
    text: `${naira(p.amount, { decimals: 0 })} · ${row.label} → ${category} · ${dayLabel(row.date)}`,
    expenseId: row.id,
  });

  revalidatePath("/", "layout");
  return { ok: true as const };
}

/* --- the resident reader ------------------------------------------
   Runs after the response is sent (Next's after()), so sending never
   waits on the model. Anything that goes wrong leaves the message
   pending, which is the Claude path — the reader can fail without
   anything being lost. */
async function processWithReader(messageId: string) {
  /* after() runs past the request, where there are no cookies to say
     who is asking - but the message row itself says whose work this
     is, and everything below scopes through that. */
  try {
    const { db } = await import("@/lib/supabase");
    const { runAsUser } = await import("@/lib/viewer");
    const { data: m } = await db()
      .from("messages")
      .select("user_id")
      .eq("id", messageId)
      .maybeSingle();
    if (m?.user_id) await runAsUser(m.user_id, () => processScoped(messageId));
  } catch {
    // The inner function owns its own failures; anything escaping
    // here is the lookup itself, and the sweep below still catches it.
  }
}

/** A message can also be orphaned without any error reaching us -
 *  the background work is killed mid-flight, so no catch ever runs
 *  and the spinner turns forever. The chat calls this when it
 *  notices one has been waiting far longer than any read takes. */
export async function reclaimStale() {
  const { getMessages } = await import("@/lib/data");
  const cutoff = Date.now() - 4 * 60_000;
  let freed = 0;
  for (const m of await getMessages()) {
    if (m.from !== "you" || m.status !== "pending") continue;
    if (Date.parse(m.at) > cutoff) continue;
    await completeMessage(m.id);
    freed++;
  }
  if (freed > 0) {
    await addMessage({
      from: "app",
      text:
        freed === 1
          ? "That one didn't go through on my side - nothing was filed. Send it again and I'll read it properly."
          : `${freed} messages didn't go through on my side - nothing was filed. Send them again and I'll read them properly.`,
    });
    revalidatePath("/", "layout");
  }
  return { ok: true as const, freed };
}

/** Nothing read it, nothing answered, and nobody is coming. Say so
 *  and give the message back, rather than leaving a spinner turning
 *  for hours - which is exactly what it did before this existed. */
async function giveUp(messageId: string, why: string) {
  try {
    const { getMessages } = await import("@/lib/data");
    const msg = (await getMessages()).find((m) => m.id === messageId);
    if (!msg || msg.status !== "pending") return;
    await completeMessage(messageId);
    await addMessage({ from: "app", text: why });
    revalidatePath("/", "layout");
  } catch {
    // Nothing further to try.
  }
}

/** A phone photo is 4000 pixels across and a megabyte or more; a
 *  receipt reads just as well at 2000. Sending them full size made a
 *  batch of eight take longer than the reader is allowed to run, so
 *  big ones go out smaller. Anything sharp cannot open goes as it was. */
async function shrink(buf: Buffer): Promise<Buffer | null> {
  if (buf.length < 600_000) return null;
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(buf).rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

async function processScoped(messageId: string) {
  try {
    const { getMessages, getCategories } = await import("@/lib/data");
    const messages = await getMessages();
    const msg = messages.find((m) => m.id === messageId);
    if (!msg || msg.status !== "pending") return;

    /* What it is doing, said as it does it: the chat shows these lines
       instead of a canned script. Written in order, never twice in a
       row, and never allowed to hold up the read. */
    let lastLine = "";
    let queue: Promise<void> = Promise.resolve();
    const say = (line: string) => {
      if (line === lastLine) return;
      lastLine = line;
      queue = queue.then(() => setProgress(messageId, line));
    };
    if (msg.attachments.length > 0) {
      const n = msg.attachments.length;
      const pics = msg.attachments.every((a) => a.type.startsWith("image/"));
      say(`Opening ${n === 1 ? (pics ? "your receipt" : "your file") : `${n} ${pics ? "receipts" : "files"}`}`);
    } else {
      say("Reading your message");
    }

    const cats = await getCategories();

    /* Images go to the model as pictures, PDFs as documents, and
       plain text files (CSV, JSON, txt) as text - it reads all three
       itself. A message used to park for a human the moment a PDF
       was attached, which with no human on a schedule meant a spinner
       that never ended. Only true spreadsheets (xlsx) and Word files
       are beyond it, and those get an honest answer, not silence. */
    const images: { type: string; base64: string; label?: string }[] = [];
    const documents: { name: string; base64: string; label?: string }[] = [];
    const texts: { name: string; text: string }[] = [];
    const unreadable: string[] = [];

    /* A follow-up ("just log the fuel and the offering") is about the
       receipts sent a moment ago, not about nothing. Receipts from
       the person's recent messages ride along with this one - back
       to the last message that actually produced a filing, since
       anything before that is settled. A short window, so an old
       thread does not turn every message into a pile of pictures. */
    /* The conversation travels with its pictures, the way a chat app
       does it: every receipt from the last ten messages comes along
       with this one, whether or not this one has its own, whether or
       not those turns were filed. "Look at the receipt again" then
       means what it says. Older receipts are not forgotten either -
       they became entries with line items, listed below, which is a
       sharper memory than the picture. Capped so a busy thread does
       not turn into a slow, expensive upload on every message. */
    const idx = messages.findIndex((x) => x.id === messageId);
    const carried: { a: (typeof msg.attachments)[number]; when: string }[] = [];
    for (let i = idx - 1; i >= 0 && i >= idx - 10; i--) {
      const prev = messages[i];
      if (prev.from !== "you") continue;
      const when = new Date(prev.at).toLocaleString("en-GB", {
        timeZone: "Africa/Lagos",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      for (const a of prev.attachments) {
        /* Kept deliberately small. Every one of these is sent at high
           detail, and a dozen of them in one request is what turns a
           four-second read into a timeout. */
        if (carried.length + msg.attachments.length >= 6) break;
        if (!msg.attachments.some((b) => b.url === a.url)) carried.push({ a, when });
      }
    }
    /* Each file is announced by name before it is shown, so "this
       receipt" is never a guess. Without these labels the model saw
       an unordered pile and answered about the wrong one. */
    const tagged = [
      ...msg.attachments.map((a) => ({ a, label: `ATTACHED TO THIS MESSAGE - "${a.name}"` })),
      ...carried.map(({ a, when }) => ({
        a,
        label: `FROM AN EARLIER MESSAGE (${when}), context only, NOT the file they mean by "this" - "${a.name}"`,
      })),
    ];
    const carriedNote =
      carried.length > 0
        ? `(Files below are labelled. Only the ones marked ATTACHED TO THIS MESSAGE are what "this receipt" means; the rest are older ones kept in view so you can refer back.)`
        : "";

    for (const { a, label } of tagged) {
      const blob = await getFile(a.url.replace("/api/file/", ""));
      if (!blob) continue;
      const buf = Buffer.from(await blob.arrayBuffer());
      const lower = a.name.toLowerCase();
      if (a.type.startsWith("image/")) {
        const small = await shrink(buf);
        images.push(small ? { type: "image/jpeg", base64: small.toString("base64"), label } : { type: a.type, base64: buf.toString("base64"), label });
      } else if (a.type === "application/pdf" || lower.endsWith(".pdf")) {
        documents.push({ name: a.name, base64: buf.toString("base64"), label });
      } else if (
        a.type.startsWith("text/") ||
        a.type === "application/json" ||
        /\.(csv|txt|json|md)$/.test(lower)
      ) {
        texts.push({ name: a.name, text: buf.toString("utf8").slice(0, 60_000) });
      } else {
        unreadable.push(a.name);
      }
    }

    const { getMonth } = await import("@/lib/data");
    const m = await getMonth();
    const context: MonthContext = {
      month: m.month,
      spent: m.spent,
      budgetTotal: m.budget.total,
      income: m.budget.income,
      earned: m.earned,
      categoryLines: m.categoryRows
        .filter((r) => r.total > 0 || r.cap > 0)
        .map(
          (r) =>
            `${r.category.name}: ${r.total.toLocaleString()} of ${r.cap.toLocaleString()}${r.over ? " OVER" : ""}`,
        ),
      recentLines: [] as string[],
      /* The budget it is allowed to change, in the ids it must use.
         Where the month has none of its own, say so and say where the
         standing budget lives. */
      budgetLines: [
        m.inheritedFrom
          ? `${m.month} has no budget of its own; it runs on the standing budget, set in ${m.inheritedFrom}. Changing ${m.month} gives it its own; changing ${m.inheritedFrom} changes every month that relies on it.`
          : `${m.month} has its own budget.`,
        `income ${m.budget.income.toLocaleString()}; caps by id: ${Object.entries(m.budget.caps).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(", ") || "none"}`,
      ],
      historyLines: [] as string[],
      /* The last few turns, so "move that one" means something. */
      /* The dollar rate moves, so it is whatever they last said it
         was: "rate is 1347", "conversion rate we are using is 1,350". */
      usdRate: (() => {
        for (const x of [...messages].reverse()) {
          if (x.from !== "you" || !x.text) continue;
          const m = x.text.match(/(?:rate|conversion|exchange)[^0-9₦]{0,40}₦?\s?(\d{1,2},?\d{3}(?:\.\d+)?)/i);
          const rate = m ? Number(m[1].replace(/,/g, "")) : NaN;
          if (rate >= 300 && rate <= 10000) return { rate, said: x.at ? `said ${x.at.slice(0, 10)}` : "said earlier" };
        }
        return undefined;
      })(),
      threadLines: messages
        .slice(-21, -1)
        .map((x) => {
          const who = x.from === "you" ? "you" : "assistant";
          const files = x.attachments.length > 0 ? ` [sent ${x.attachments.length} file${x.attachments.length === 1 ? "" : "s"}]` : "";
          const ask = x.meta?.approval ? ` [asked for a button: ${x.meta.approval.state}]` : "";
          return `${who}${files}${ask}: ${(x.text ?? "").slice(0, 400)}`;
        }),
    };
    const allExpenses = await (await import("@/lib/data")).getExpenses();
    /* Sixty most recent entries always; and when the message names a
       thing or a figure that matches an older entry - "that Jendol
       receipt", "the 136k floor" - that entry rides along too, so a
       question about a receipt from weeks ago has its answer in view. */
    const said = (msg.text ?? "").toLowerCase();
    const words = said.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
    const figures = (said.match(/\d[\d,]*/g) ?? []).map((n) => Number(n.replace(/,/g, ""))).filter((n) => n >= 100);
    /* Any entry can be corrected, not just recent ones, so older ones
       come along whenever the message points at them: an id, a month
       ("in September"), a day ("3 September", "Sept 3"), a figure, or
       a word from the label, note or line items. */
    const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];
    const monthsSaid = MONTHS.map((name, i) => ({ i, hit: new RegExp(`\\b${name.slice(0, 3)}(${name.slice(3)})?\\b`).test(said) }))
      .filter((m) => m.hit).map((m) => String(m.i + 1).padStart(2, "0"));
    const daysSaid = [...said.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/g)]
      .map((m) => {
        const day = m[1] ?? m[4];
        const mon = String(MONTHS.findIndex((x) => x.startsWith(m[2] ?? m[3])) + 1).padStart(2, "0");
        return `-${mon}-${day.padStart(2, "0")}`;
      });
    const idsSaid = new Set(said.match(/exp_\d{3,}/g) ?? []);
    const recent = allExpenses.slice(0, 60);
    const recalled = allExpenses.slice(60).filter((e) => {
      if (idsSaid.has(e.id)) return true;
      if (daysSaid.some((d) => e.date.endsWith(d))) return true;
      if (monthsSaid.includes(e.date.slice(5, 7)) && e.entry.how !== "sample") return true;
      const hay = `${e.label} ${e.note ?? ""} ${(e.items ?? []).map((i) => i.name).join(" ")}`.toLowerCase();
      return words.some((w) => hay.includes(w)) || figures.some((n) => Math.abs(e.amountNGN) === n);
    }).slice(0, 150);
    context.recentLines = [...recent, ...recalled]
      .map((e) => {
        const head = `${e.id} ${e.date} ${e.label} ${Math.abs(e.amountNGN).toLocaleString()} [${e.categoryId}]`;
        if (!e.items?.length) return head;
        const items = e.items
          .map((i) => `${i.name} x${i.qty} @${i.unit}`)
          .join("; ")
          .slice(0, 600);
        return `${head}\n  items: ${items}`;
      });
    const validIds = new Set(allExpenses.map((e) => e.id));

    /* The whole history, already added up - see lib/history. */
    context.historyLines = (await import("@/lib/history")).historyLines(allExpenses, cats);

    /* The assistant addresses whoever this chat belongs to. */
    const { getSettings } = await import("@/lib/settings");
    const { viewerEmail } = await import("@/lib/viewer");
    const [prefs, email] = await Promise.all([getSettings(), viewerEmail()]);
    const userName =
      prefs.name?.trim().split(/\s+/)[0] || email?.split("@")[0] || "friend";

    /* Words typed on a card instead of a button. Without the change
       the question was holding, "yes, workmanship" got filed as a new
       bare entry and the breakdown they had already given was lost. */
    const answering = msg.meta?.answering?.length
      ? `THIS MESSAGE ANSWERS QUESTIONS FROM AN APPROVAL CARD. None of the held changes below has been filed. For each one, file the held change as their reply corrects it: keep every line item, amount, date, time, method and note from the held change unless the reply changes that thing. Do not ask the same question again; ask only if the reply leaves something genuinely open.
${msg.meta.answering
          .map(
            (a, i) =>
              `${i + 1}. Question: ${a.question}${a.detail ? ` (${a.detail})` : ""}
   Held change: ${a.held}
   Their reply: ${a.said}`,
          )
          .join("\n")}`
      : undefined;

    const ask = {
      answering,
      text: carriedNote ? `${msg.text ?? ""}

${carriedNote}` : msg.text,
      images,
      documents,
      texts,
      unreadable,
      categories: cats,
      context,
      validIds,
      userName,
    };
    /* Name what it is looking through, from the words they used: the
       most telling word that actually appears in their records. */
    const STOP = new Set(["much","spent","spend","have","what","this","that","month","with","from","been","they","there","about","cost","money","total","naira","receipt","receipts","today","yesterday","please","also","just","then","when","where","which","does","much","many","much","week","year","since","last","into","over","under","more","less","able","your","mine","help","tell","show","confirm","logged","recorded","check"]);
    const hits = words
      .filter((w) => !STOP.has(w))
      .map((w) => ({
        w,
        n: allExpenses.filter((e) =>
          `${e.label} ${e.note ?? ""} ${(e.items ?? []).map((i) => i.name).join(" ")}`.toLowerCase().includes(w),
        ).length,
      }))
      .filter((h) => h.n > 0 && h.n < 150)
      .sort((a, b) => a.n - b.n);
    if (hits[0]) {
      say(`Looking through ${hits[0].n} ${hits[0].n === 1 ? "entry" : "entries"} that mention ${hits[0].w}`);
    } else if (monthsSaid.length) {
      say(`Pulling up ${MONTHS[Number(monthsSaid[0]) - 1].replace(/^./, (c) => c.toUpperCase())}`);
    }
    say(images.length + documents.length > 0 ? "Reading the receipts against your month" : "Working it out");

    let reading = await readWithAI({ ...ask, onProgress: say });

    /* Giving up is not a real answer: there is no queue behind it.
       Splitting a long receipt between two people is the work, not
       grounds for a shrug - so ask once more, plainly, before
       telling someone their message went nowhere. */
    if (reading.kind === "defer") {
      say("Taking a second, closer look");
      reading = await readWithAI({ ...ask, insist: true, onProgress: say });
    }

    /* Femi's rule, made mechanical: some changes go through the
       approval card even when the model is sure of itself. Changing
       an amount the person typed with their own hands, or deleting
       an entry from a past day, is exactly where a wrong guess
       corrupts the books - so the button asks first, whether the
       model thought to or not. */
    if (reading.kind === "filed") {
      const byId = new Map(allExpenses.map((e) => [e.id, e] as const));
      const today = new Date().toLocaleDateString("en-CA", {
        timeZone: "Africa/Lagos",
      });
      const risky: string[] = [];
      const riskySteps: Step[] = [];
      const one = (): Omit<Step, "question"> => ({ expenses: [], edits: [], deletes: [], newCategories: [] });
      for (const [i, ed] of reading.edits.entries()) {
        const cur = byId.get(ed.id);
        if (
          cur &&
          ed.set.amount !== undefined &&
          cur.entry.how === "typed" &&
          Math.abs(cur.amountNGN) !== Math.abs(ed.set.amount)
        ) {
          risky.push(
            `change "${cur.label}" (${cur.date}) from ${Math.abs(cur.amountNGN).toLocaleString()} to ${Math.abs(ed.set.amount).toLocaleString()}`,
          );
          riskySteps.push({ ...one(), edits: [i], question: `Okay to ${risky[risky.length - 1]}?` });
        }
      }
      for (const [i, id] of reading.deletes.entries()) {
        const cur = byId.get(id);
        if (cur && cur.date !== today) {
          risky.push(
            `remove "${cur.label}" (${Math.abs(cur.amountNGN).toLocaleString()}, ${cur.date})`,
          );
          riskySteps.push({ ...one(), deletes: [i], question: `Okay to ${risky[risky.length - 1]}?` });
        }
      }
      if (risky.length > 0) {
        reading = {
          kind: "ask",
          question:
            risky.length === 1
              ? `Okay to ${risky[0]}?`
              : `Okay to make ${risky.length} changes to earlier entries?`,
          detail: risky.length > 1 ? risky.join("; ").slice(0, 280) : undefined,
          expenses: reading.expenses,
          edits: reading.edits,
          deletes: reading.deletes,
          budget: reading.budget,
          newCategories: reading.newCategories,
          questions: riskySteps,
          filedReply: `${reading.reply} The changes to earlier entries wait for your yes.`,
        };
      }
    }

    // Pure conversation: reply and close it out; nothing for Claude.
    if (reading.kind === "chat") {
      /* An answer about the records carries the lines it rests on,
         added up here from every entry, not from the model's sum. */
      let pile = null;
      let text = reading.reply;
      const ev = reading.evidence;
      if (ev) {
        const ids = ev.kind === "items" && ev.match ? itemIds(allExpenses, ev.match, ev.from, ev.to) : ev.ids.filter((id) => validIds.has(id));
        pile = buildPile(allExpenses, { title: ev.title, kind: ev.kind, ids, match: ev.match });
        if (pile && ev.total !== undefined && Math.abs(ev.total - pile.total) > 1) {
          text += ` Counting every entry on record, it comes to ${naira(pile.total, { decimals: 0 })}.`;
        } else if (pile && ev.total === undefined) {
          /* The model left the sum to the app: say it, in a sentence. */
          const what = pile.kind === "items" ? (Number.isInteger(pile.units) ? `${pile.units} ${pile.units === 1 ? "pack" : "packs"}` : "the lines below") : `${pile.units} ${pile.units === 1 ? "entry" : "entries"}`;
          text += ` All together: ${naira(pile.total, { decimals: 0 })} across ${what} on ${pile.days} ${pile.days === 1 ? "day" : "days"}.`;
        }
      }
      await queue;
      await completeMessage(messageId);
      await addMessage({ from: "ai", text, meta: pile ? { pile } : undefined });
      revalidatePath("/", "layout");
      return;
    }

    if (reading.kind === "defer") {
      /* It gave up twice. Rather than park the message forever, say
         plainly that it was not done - and leave the real reason in
         the server log, since the chat only shows the polite one. */
      console.error(`[reader] ${messageId} gave up: ${reading.reason}`);
      await giveUp(
        messageId,
        "I couldn't work that one out well enough to file it. Tell me the figures and I'll put them in.",
      );
      return;
    }
    /* A question with the change attached. The composer becomes the
       card; a button applies or drops the proposal. */
    if (reading.kind === "ask") {
      /* What the model was sure of is filed now; only what its
         questions name waits, and the card asks those one at a time. */
      const whole = {
        expenses: reading.expenses,
        edits: reading.edits,
        deletes: reading.deletes,
        budget: reading.budget,
        newCategories: reading.newCategories,
      };
      const { now, held, asked } = split(whole, reading.questions);
      const byId = new Map(allExpenses.map((e) => [e.id, e] as const));
      const names: Names = {
        category: (id) => cats.find((c) => c.id === id)?.name ?? id,
        entry: (id) => {
          const e = byId.get(id);
          return e ? `"${e.label}" (${Math.abs(e.amountNGN).toLocaleString()}, ${e.date})` : undefined;
        },
      };
      const steps =
        reading.questions.length > 0
          ? buildSteps(held, asked, names)
          : [allInOne(held, reading.question, reading.detail)];

      if (!isEmpty(now)) {
        const touched = await applyProposal(
          now,
          msg.text,
          images.length > 0 || documents.length > 0 ? "photo" : "typed",
        );
        await addMessage({
          from: "ai",
          text: reading.filedReply ?? reading.question,
          expenseId: touched[0],
          meta: touched.length > 1 ? { expenseIds: touched } : undefined,
        });
      }

      /* Card first, then close the question that raised it. The
         other order left one instant where nothing was pending and
         no card existed yet - a phone that polled at that instant
         stopped polling and sat on the thinking line forever. */
      if (steps.length > 0) {
        await addMessage({
          from: "ai",
          text:
            steps.length === 1
              ? steps[0].question
              : `${steps.length} quick questions`,
          meta: {
            approval: {
              state: "open",
              detail: steps.length === 1 ? steps[0].detail : undefined,
              proposal: {
                expenses: held.expenses as unknown as Record<string, unknown>[],
                edits: held.edits as unknown as Record<string, unknown>[],
                deletes: held.deletes,
                budget: held.budget as unknown as Record<string, unknown> | undefined,
                newCategories: held.newCategories as unknown as Record<string, unknown>[],
              },
              steps,
              raw: msg.text,
            },
          },
        });
      }
      await completeMessage(messageId);
      revalidatePath("/", "layout");
      return;
    }

    const touched = await applyProposal(
      reading,
      msg.text,
      images.length > 0 || documents.length > 0 ? "photo" : "typed",
    );

    await completeMessage(messageId, touched[0]);
    await addMessage({
      from: "ai",
      text: reading.reply,
      expenseId: touched[0],
      // One card per expense in the thread, not just the first.
      meta: touched.length > 1 ? { expenseIds: touched } : undefined,
    });
    revalidatePath("/", "layout");
  } catch {
    await giveUp(
      messageId,
      "That one didn't go through on my side - nothing was filed. Send it again and I'll read it properly.",
    );
  }
}

/* The one way changes land, whether filed outright or held for a
   button press. Edits first: "move that to giving" should not lose
   to a new row filed in the same breath. */
async function applyProposal(
  p: {
    expenses: AiExpenseT[];
    edits: AiEditT[];
    deletes: string[];
    budget?: AiBudgetT;
    newCategories?: AiNewCategoryT[];
  },
  raw: string | undefined,
  how: "photo" | "typed",
): Promise<string[]> {
  const { editExpense, addCategory, saveBudget } = await import("@/lib/store");
  const { getMonth } = await import("@/lib/data");
  const touched: string[] = [];
  /* New categories go in before anything is filed into them. */
  for (const c of p.newCategories ?? []) {
    await addCategory({
      name: c.name,
      icon: c.icon,
      kind: c.kind,
      cap: 0,
      month: p.budget?.month ?? new Date().toISOString().slice(0, 7),
    });
  }
  for (const ed of p.edits) {
    await editExpense(ed.id, ed.set);
    touched.push(ed.id);
  }
  for (const id of p.deletes) {
    await deleteExpense(id);
  }
  for (const e of p.expenses) {
    const row = await addExpense({
      date: e.date,
      time: e.time,
      label: e.label,
      amount: e.amount,
      categoryId: e.categoryId,
      note: e.note,
      raw,
      guessed: false,
      items: e.items,
      method: e.method,
      refund: e.refund,
      how,
      ai: true,
    });
    touched.push(row.id);
  }
  /* The budget last, merged over what that month already runs on -
     its own, or the standing one - so a single cap change does not
     wipe the rest. A cap given with a new category lands here too. */
  const caps: Record<string, number> = { ...(p.budget?.caps ?? {}) };
  for (const c of p.newCategories ?? []) {
    if (c.cap && c.kind === "spend") {
      caps[c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32)] = c.cap;
    }
  }
  if (p.budget || Object.keys(caps).length) {
    /* No month named means the standing budget, so a new category's
       cap reaches every month - not the current month alone, which
       would quietly give it a budget of its own. */
    const now = await getMonth();
    const month = p.budget?.month ?? now.inheritedFrom ?? now.month;
    const current = (await getMonth(month)).budget;
    await saveBudget(month, p.budget?.income ?? current.income, { ...current.caps, ...caps });
  }
  return touched;
}

/** The third way out of an approval card: say something instead of
 *  pressing a button. The held change is dropped as "answered", and
 *  the words go into the thread as a normal message, with the
 *  original question quoted so the reader knows what they refer to. */
export async function answerApproval(id: string, text: string, answers: Answer[] = []) {
  const { getMessages } = await import("@/lib/data");
  const messages = await getMessages();
  const msg = messages.find((m) => m.id === id);
  const ap = msg?.meta?.approval;
  if (!ap || ap.state !== "open") {
    return { ok: false as const, error: "That question is no longer open." };
  }
  const said = text.trim();
  if (!said) return { ok: false as const, error: "Nothing to send." };

  /* The words answer the question on screen; the ones before it keep
     their buttons. (The card now walks on after typed words; this is
     the way in for a card that was open before it did.) */
  const full: Answer[] = [...answers];
  full[answers.length] = said;
  await finish(msg!, full);
  revalidatePath("/", "layout");
  return { ok: true as const };
}

/** The button on the approval card. Applies or drops the held
 *  change, then says what happened in the thread. */
export async function resolveApproval(id: string, approved: boolean | Answer[]) {
  const { getMessages } = await import("@/lib/data");
  const messages = await getMessages();
  const msg = messages.find((m) => m.id === id);
  const ap = msg?.meta?.approval;
  if (!ap || ap.state !== "open") {
    return { ok: false as const, error: "That question is no longer open." };
  }
  const steps = stepsOf(msg!);
  await finish(
    msg!,
    steps.map((_, i) => (Array.isArray(approved) ? (approved[i] ?? false) : approved)),
  );
  revalidatePath("/", "layout");
  return { ok: true as const };
}

const typedAt = (a: Answer | undefined): a is string => typeof a === "string" && a.trim() !== "";

/** Close a card on its answers: buttons apply now, typed words go to
 *  the reader as one message from them, each carrying its question
 *  and the change that question was holding. */
async function finish(msg: Message, given: Answer[]) {
  const ap = msg.meta!.approval!;
  const steps = stepsOf(msg);
  const answers: Answer[] = steps.map((_, i) => given[i] ?? false);
  const typed = steps.flatMap((s, i) => {
    const a = answers[i];
    return typedAt(a) ? [{ s, said: a.trim() }] : [];
  });

  if (steps.some((s, i) => picked(s, answers[i]))) {
    await settle(msg, answers, typed.length > 0);
  } else {
    await setMessageMeta(msg.id, {
      approval: { ...ap, state: typed.length ? "approved" : "denied", answers },
    });
    if (!typed.length) await addMessage({ from: "ai", text: "Okay, left it alone." });
  }
  if (!typed.length) return;

  const p = ap.proposal as unknown as Held;
  const answering = typed.map(({ s, said }) => ({
    question: s.question,
    detail: s.detail,
    said,
    held: JSON.stringify({
      expenses: s.expenses.map((i) => p.expenses[i]).filter(Boolean),
      edits: s.edits.map((i) => p.edits[i]).filter(Boolean),
      deletes: s.deletes.map((i) => p.deletes[i]).filter(Boolean),
      newCategories: s.newCategories.map((i) => (p.newCategories ?? [])[i]).filter(Boolean),
      budget: s.budget ? p.budget : undefined,
    }),
  }));
  const m = await addMessage({
    from: "you",
    text: typed.map((t) => t.said).join("\n\n"),
    status: "pending",
    meta: { answering },
  });
  if (aiConfigured()) after(() => processWithReader(m.id));
}

type Held = {
  expenses: AiExpenseT[];
  edits: AiEditT[];
  deletes: string[];
  budget?: AiBudgetT;
  newCategories?: AiNewCategoryT[];
};

/** A card's steps; a card from before the flow is one step. */
function stepsOf(msg: Message): Step[] {
  const ap = msg.meta!.approval!;
  const p = ap.proposal as unknown as Held;
  return ap.steps?.length ? ap.steps : [allInOne(p, msg.text ?? "", ap.detail)];
}

/** Apply the changes whose question got a yes, and say what happened. */
async function settle(msg: Message, answers: Answer[], quiet: boolean) {
  const ap = msg.meta!.approval!;
  const id = msg.id;
  const steps = stepsOf(msg);
  const p = chosen(ap.proposal as unknown as Held, steps, answers);
  /* An expense only lands in a category that exists or was just
     agreed to; one whose new category got a no waits for another go. */
  const { getCategories } = await import("@/lib/data");
  const slug = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
  const known = new Set([
    ...(await getCategories()).map((c) => c.id),
    ...(p.newCategories ?? []).map((c) => slug(c.name)),
  ]);
  p.expenses = p.expenses.filter((e) => known.has(e.categoryId));
  /* Typed answers are not "left alone": the reader takes them next. */
  const left = steps.filter((s, i) => !picked(s, answers[i]) && !typedAt(answers[i])).length;
  /* A card can sit open while the same money gets filed another way
     (by hand, or from a later message). Approving it then would file
     it twice, so anything already filed since the card was asked -
     same day, same amount, same category - is skipped. */
  const { getExpenses } = await import("@/lib/data");
  const since = msg!.at;
  const later = (await getExpenses()).filter((e) => (e.entry.at ?? "") > since);
  const fresh = p.expenses.filter(
    (x) =>
      !later.some(
        (e) =>
          e.date === x.date &&
          e.categoryId === x.categoryId &&
          Math.abs(Math.abs(e.amountNGN) - x.amount) < 1,
      ),
  );
  const skipped = p.expenses.length - fresh.length;
  const touched = await applyProposal({ ...p, expenses: fresh }, ap.raw, "typed");
  await setMessageMeta(id, { approval: { ...ap, state: "approved", answers } });
  if (skipped > 0) {
    await addMessage({
      from: "ai",
      text: `${skipped} of those were already filed, so I left them out instead of adding them twice.`,
    });
  }

  const parts: string[] = [];
  if (p.expenses.length > 0)
    parts.push(p.expenses.length === 1 ? "filed it" : `filed ${p.expenses.length} entries`);
  if (p.edits.length > 0)
    parts.push(p.edits.length === 1 ? "updated the entry" : `updated ${p.edits.length} entries`);
  if (p.deletes.length > 0)
    parts.push(p.deletes.length === 1 ? "removed it" : `removed ${p.deletes.length} entries`);
  if (p.budget) parts.push("changed the budget");
  if (p.newCategories?.length) parts.push(p.newCategories.length === 1 ? "added the category" : "added the categories");
  if (quiet && parts.length === 0) return;
  const rest = left > 0 ? ` Left the other ${left === 1 ? "one" : left} alone.` : "";
  await addMessage({
    from: "ai",
    text: parts.length ? `Done, ${parts.join(" and ")}.${rest}` : "Nothing new to file.",
    expenseId: touched[0],
    meta: touched.length > 1 ? { expenseIds: touched } : undefined,
  });
}

/* --- the profile screen ---------------------------------------- */

export async function updateSettings(patch: {
  hideIncome?: boolean;
  showTime?: boolean;
  monthStart?: number;
  avatar?: string;
  name?: string;
}) {
  const { isAvatar } = await import("@/lib/avatars");
  const clean: Partial<Settings> = {};
  if (typeof patch.hideIncome === "boolean") clean.hideIncome = patch.hideIncome;
  if (typeof patch.showTime === "boolean") clean.showTime = patch.showTime;
  if (typeof patch.avatar === "string" && isAvatar(patch.avatar))
    clean.avatar = patch.avatar;
  if (typeof patch.name === "string") {
    const name = patch.name.trim().slice(0, 40);
    if (name) clean.name = name;
  }
  if (
    Number.isInteger(patch.monthStart) &&
    patch.monthStart! >= 1 &&
    patch.monthStart! <= 28
  ) {
    clean.monthStart = patch.monthStart;
  }
  await saveSettings(clean);
  revalidatePath("/", "layout");
  return { ok: true as const };
}

const PIN_COOKIE = "biblo_pin";
const pinCookieOpts = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  maxAge: 60 * 60 * 24 * 180,
  path: "/",
};
const pinHashFor = async (uid: string, pin: string) =>
  token(process.env.BIBLO_SESSION_SECRET ?? "biblo-pin", `pin:${uid}:${pin}`);

export async function setPin(pin: string | null) {
  const uid = await viewerId();
  const jar = await cookies();
  if (pin === null) {
    await saveSettings({ pinHash: null } as unknown as Partial<Settings>);
    jar.delete(PIN_COOKIE);
  } else {
    if (!/^\d{4,8}$/.test(pin)) {
      return { ok: false as const, error: "A PIN is 4 to 8 digits." };
    }
    const hash = await pinHashFor(uid, pin);
    await saveSettings({ pinHash: hash });
    jar.set(PIN_COOKIE, hash, pinCookieOpts);
  }
  revalidatePath("/", "layout");
  return { ok: true as const };
}

export async function verifyPin(_prev: unknown, form: FormData) {
  const pin = String(form.get("pin") ?? "");
  const uid = await viewerId();
  const s = await getSettings();
  if (s.pinHash) {
    const hash = await pinHashFor(uid, pin);
    if (hash !== s.pinHash) {
      return { ok: false as const, error: "That is not it. Try again." };
    }
    (await cookies()).set(PIN_COOKIE, hash, pinCookieOpts);
  }
  redirect("/");
}

export async function markToured() {
  await saveSettings({ toured: true });
  revalidatePath("/", "layout");
  return { ok: true as const };
}

export async function signOutAction() {
  const jar = await cookies();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => jar.getAll(),
        setAll: (all) =>
          all.forEach(({ name, value, options }) => jar.set(name, value, options)),
      },
    },
  );
  await supabase.auth.signOut();
  // The owner's passcode cookie and any PIN go too: signing out
  // means the next person at this screen starts from the door.
  jar.delete(COOKIE);
  jar.delete(PIN_COOKIE);
  redirect("/login");
}

/** Anything you might reasonably have a receipt in. */
const ALLOWED = [
  "image/",
  "application/pdf",
  "text/",
  "application/json",
  "application/vnd.openxmlformats-officedocument",
  "application/vnd.ms-excel",
  "application/msword",
  "application/csv",
];


export async function prepareUploads(
  wanted: { name: string; type: string; size: number }[],
) {
  if (wanted.length === 0) {
    return { ok: false as const, error: "Send at least one file." };
  }
  if (wanted.length > MAX_FILES) {
    return { ok: false as const, error: tooManyFiles(wanted.length) };
  }

  const targets = [];
  for (const f of wanted) {
    if (f.size > MAX_FILE_BYTES) {
      return {
        ok: false as const,
        error: `${f.name} is ${(f.size / 1_048_576).toFixed(1)}MB. The limit is 25MB.`,
      };
    }
    const type = f.type || "application/octet-stream";
    if (!ALLOWED.some((a) => type.startsWith(a))) {
      return { ok: false as const, error: `Cannot take ${type} yet.` };
    }
    const { key, url } = await signUpload(f.name);
    targets.push({ key, url, name: f.name, type, size: f.size });
  }

  return { ok: true as const, targets };
}

export async function removeExpense(id: string) {
  await deleteExpense(id);
  revalidatePath("/", "layout");
}

export async function updateBudget(_prev: unknown, form: FormData) {
  const month = String(form.get("month"));
  const income = Number(String(form.get("income") ?? "0").replace(/[^\d.]/g, "")) || 0;

  const caps: Record<string, number> = {};
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("cap:")) continue;
    const n = Number(String(value).replace(/[^\d.]/g, ""));
    if (Number.isFinite(n) && n > 0) caps[key.slice(4)] = n;
  }

  await saveBudget(month, income, caps);
  revalidatePath("/", "layout");
  return { ok: true as const, saved: new Date().toISOString() };
}

export async function createCategory(_prev: unknown, form: FormData) {
  const name = String(form.get("name") ?? "").trim();
  const cap = Number(String(form.get("cap") ?? "0").replace(/[^\d.]/g, "")) || 0;
  const icon = String(form.get("icon") ?? "Tag");
  const month = String(form.get("month"));
  const kind = String(form.get("kind")) === "income" ? "income" : "spend";

  if (!name) return { ok: false as const, error: "Give it a name." };

  try {
    // You do not cap money coming in.
    await addCategory({ name, icon, cap: kind === "income" ? 0 : cap, month, kind });
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }

  revalidatePath("/", "layout");
  return { ok: true as const, name };
}
