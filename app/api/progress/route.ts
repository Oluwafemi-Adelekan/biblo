import { NextResponse, type NextRequest } from "next/server";
import { db, META_TYPE } from "@/lib/supabase";
import { viewerId } from "@/lib/viewer";

/* The one line the reader is on, for a message still being read. The
   chat asks every second or so while it waits; a full page refresh
   for each line would be far heavier. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id") ?? "";
  if (!/^msg_\d{3,}$/.test(id)) return NextResponse.json({ progress: null, done: true });
  const { data } = await db()
    .from("messages")
    .select("attachments,status")
    .eq("user_id", await viewerId())
    .eq("id", id)
    .maybeSingle();
  const carrier = ((data?.attachments ?? []) as { type: string; url: string }[]).find((a) => a.type === META_TYPE);
  let progress: string | null = null;
  try {
    progress = carrier ? (JSON.parse(carrier.url).progress ?? null) : null;
  } catch {}
  return NextResponse.json({ progress, done: !data || data.status !== "pending" });
}
