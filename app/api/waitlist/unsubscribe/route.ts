import { NextResponse } from "next/server";
import { site } from "@/content/site";
import { getSupabase } from "@/lib/supabase";
import { routeSecret } from "@/lib/waitlist-route";
import type { Rpc } from "@/lib/waitlist-join";
import type { WaitlistHttpResult } from "@/lib/waitlist-post";
import { handleUnsubscribePost } from "@/lib/waitlist-join";
import { tokenKeys } from "@/lib/waitlist-crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
  return toResponse(await handleUnsubscribePost(req, { secret: routeSecret(process.env), tokenKeys: tokenKeys(process.env, (code) => log("token_key_warning", { code })), rpc, log }));
}
export async function GET() {
  return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
}
