import type { Metadata } from "next";

import { site } from "@/content/site";

// Plan r3.4 7.3: GET shows one button and does no database work. The token goes only into a
// hidden field; it is never logged or rendered elsewhere.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

const copy = site.waitlistForm.status;

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string | string[] }>;
}) {
  const raw = (await searchParams).t;
  const t = typeof raw === "string" ? raw.slice(0, 128) : "";
  return (
    <main id="main" className="container max-w-lg py-16 lg:py-24">
      <form method="post" action="/api/waitlist/unsubscribe" className="glass flex flex-col items-center gap-3 rounded-2xl p-8 text-center">
        <input type="hidden" name="t" value={t} />
        <button type="submit" className="inline-flex min-h-11 items-center rounded-md bg-forge-gold px-6 font-semibold text-forge-navy">
          {copy.unsubscribeButton}
        </button>
      </form>
    </main>
  );
}
