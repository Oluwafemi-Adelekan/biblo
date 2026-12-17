import { readReceipt } from "@/lib/share";

/* A receipt photo on a shared page. Same permission as the page: the
   22-character link. A revoked share takes its photos with it. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ token: string; n: string }> },
) {
  const { token, n } = await params;
  const blob = await readReceipt(token, Number(n));
  if (!blob) return new Response("Not found", { status: 404 });

  return new Response(blob, {
    headers: {
      "Content-Type": "image/jpeg",
      /* Private: a shared phone or a proxy should not keep someone
         else's receipt. An hour is plenty for flicking back and forth. */
      "Cache-Control": "private, max-age=3600",
    },
  });
}
