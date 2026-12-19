import { NextResponse } from "next/server";
import { site } from "@/content/site";
import { getSupabase } from "@/lib/supabase";
import type { Rpc } from "@/lib/waitlist-join";
import type { WaitlistHttpResult } from "@/lib/waitlist-post";
import { handleRetentionCron } from "@/lib/waitlist-join";

// Plan r3.4 10.1: Vercel Cron. Bearer check first; 401 does no work; p_dry_run false passed explicitly.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const rpc: Rpc = async (fn, args) => {
  const supabase = getSupabase();
  if (!supabase) return { error: { code: "no_client" } };
  const { data, error } = await supabase.rpc(fn, args);
  return { data, error: error ? { code: error.code ?? null, message: error.message ?? null } : null };
};
// Codes only: never an address, token, hash, row id or secret (SEC-5).
const log = (event: string, info?: Record<string, unknown>) => console.info("[waitlist]", event, info ?? {});
function toResponse(result: WaitlistHttpResult): NextResponse {
  if (result.location) return NextResponse.redirect(new URL(result.location, site.seo.url), 303);
  const response = NextResponse.json(result.body ?? { ok: false }, { status: result.status });
  for (const [k, v] of Object.entries(result.headers ?? {})) response.headers.set(k, v);
  return response;
}

export async function GET(req: Request) {
  return toResponse(await handleRetentionCron(req, { cronSecret: process.env.CRON_SECRET, jobSecret: process.env.WAITLIST_JOB_SECRET, rpc, log }));
}
