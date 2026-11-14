import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Archivo } from "next/font/google";
import { BARE } from "@/lib/bare";
import { BottomNav } from "@/components/BottomNav";
import { DesktopHeader } from "@/components/DesktopHeader";
import { UpdateNudge } from "@/components/UpdateNudge";
import { getSettings } from "@/lib/settings";
import { getMonth } from "@/lib/data";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-archivo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Biblo",
  description: "Type what you spent. That is the whole app.",
  /* iOS reads these, not the manifest, for Add to Home Screen. */
  appleWebApp: {
    capable: true,
    title: "Biblo",
    statusBarStyle: "default",
  },
};

export const viewport: Viewport = {
  themeColor: "#B4B9A4",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  /* A shared page is read by people with no account here, so it gets
     the ground and the type and nothing else: no tabs, no header, no
     update nudge. The middleware marks those requests. */
  if ((await headers()).get(BARE)) {
    return (
      <html lang="en" className={archivo.variable}>
        <body className="bg-sage-dim">
          {children}
          <Analytics />
        </body>
      </html>
    );
  }

  /* This fetch exists to put a dot on the chat tab. If it fails, the
     right outcome is no dot - not the platform's crash page over the
     entire app, which is what an unhandled throw here produces. */
  let pending = 0;
  let hideIncome = false;
  let avatar: string | null = null;
  try {
    const s = await getSettings();
    hideIncome = s.hideIncome;
    avatar = s.avatar ?? null;
  } catch {}
  try {
    const m = await getMonth();
    pending = m.pending.length;
  } catch {
    pending = 0;
  }

  return (
    <html lang="en" className={archivo.variable}>
      <body className="bg-sage-dim" data-hide-income={hideIncome ? "1" : "0"}>
        {/* Phone: the familiar column. Desktop (lg+): the nav becomes
            a left rail, a header runs across the top, and the pages
            sit as cards on the open ground - no enclosed column,
            purely additive - the phone classes are untouched. A phone is
            the whole screen at any width, so a phone set to a smaller
            display size never shows the column's edges; only from a
            tablet up does it sit as a 430px column. */}
        <div className="mx-auto flex h-dvh w-full flex-col overflow-hidden bg-sage sm:max-w-[430px] sm:shadow-[0_0_0_1px_var(--color-rule)] lg:max-w-none lg:flex-row lg:bg-sage-dim lg:shadow-none">
          <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain lg:order-2 lg:items-center">
            <DesktopHeader />
            <div className="flex w-full flex-1 flex-col lg:max-w-[760px] lg:px-8">
              {children}
            </div>
          </main>
          <BottomNav pending={pending} avatar={avatar} />
        </div>
        <UpdateNudge commit={(process.env.VERCEL_GIT_COMMIT_SHA ?? "local-dev").slice(0, 7)} />
        <Analytics />
      </body>
    </html>
  );
}
