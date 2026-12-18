import { after, NextResponse } from "next/server";
import { site } from "@/content/site";
import { getSupabase } from "@/lib/supabase";
import { routeSecret } from "@/lib/waitlist-route";
import type { Rpc } from "@/lib/waitlist-join";
import type { WaitlistHttpResult } from "@/lib/waitlist-post";
import { validateSignup } from "@/lib/validation";
import { isSupabaseConfigured } from "@/lib/supabase";
import { handleWaitlistJoin } from "@/lib/waitlist-join";
import { decodeKey, tokenKeys } from "@/lib/waitlist-crypto";
import { mailingAddress } from "@/lib/waitlist-config";
import { resendTransport } from "@/lib/waitlist-email";
import { CURRENT_NOTICE_SHA256, CURRENT_NOTICE_VERSION } from "@/content/notices";

// Plan r3.4 7.1 (2026-12-13): consented join through join_waitlist_v2; email sent after the response (9.2).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** Best-effort in-memory per-IP limiter (unchanged); the boundary is in the database (0025 buckets). */
const WINDOW_MS = 60_000;
const MAX_HITS = 5;
const hits = new Map<string, { count: number; resetAt: number }>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now > entry.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_HITS;
}
function sweep() {
  if (hits.size < 5_000) return;
  const now = Date.now();
  for (const [ip, entry] of hits) if (now > entry.resetAt) hits.delete(ip);
}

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

export async function POST(req: Request) {
  sweep();
  const env = process.env;
  const result = await handleWaitlistJoin(req, {
    rateLimited,
    isConfigured: isSupabaseConfigured,
    secret: routeSecret(env),
    validateSignup,
    pepper: decodeKey(env.WAITLIST_SUPPRESSION_PEPPER),
    tokenKeys: tokenKeys(env, (code) => log("token_key_warning", { code })),
    mailingAddress: mailingAddress(env),
    transport: resendTransport(env),
    siteUrl: site.seo.url,
    notice: { version: CURRENT_NOTICE_VERSION, sha256: CURRENT_NOTICE_SHA256 },
    rpc,
    after: (task) => after(task),
    log,
  });
  return toResponse(result);
}

/** GET must not sign anyone up (no body parsed, no insert). */
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
