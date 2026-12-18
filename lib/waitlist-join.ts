/**
 * Consented join, confirm and unsubscribe handlers (plan r3.4 §7.1-7.3, §9.2, §10.1). Pure: no Next.js, no
 * Supabase import, so node --test runs them with fakes. Written 2026-12-13 (UTC+3) by Valentina Cruz.
 */
import { ACCEPTED, SERVER_ERROR, TOO_MANY, clientIp, coerceSource, limiterKey, rpcErrorOutcome } from "./waitlist-route";
import { formResultForInvalid, isAllowedRequestOrigin, isFormRequest, isJsonContentType, readPayload, respond, type WaitlistHttpResult } from "./waitlist-post";
import { waitlistRedirectPath } from "./waitlist-result";
import { bearerMatches, emailHash, newConfirmToken, sha256Hex, signUnsubscribe, verifyUnsubscribe, normalizeEmail, type TokenKeys } from "./waitlist-crypto";
import { buildConfirmEmail, type Transport } from "./waitlist-email";

export type RpcResult = { data?: unknown; error: { code?: string | null; message?: string | null } | null };
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<RpcResult>;

export type JoinDeps = {
  rateLimited: (key: string) => boolean;
  isConfigured: boolean;
  secret: string | null;
  validateSignup: (input: { email?: unknown; track?: unknown; source?: unknown }) =>
    | { ok: true; data: { email: string; track: string | null; source: string } }
    | { ok: false; error: string };
  pepper: Buffer | null;
  tokenKeys: TokenKeys | null;
  mailingAddress: string | null;
  transport: Transport | null;
  siteUrl: string;
  notice: { version: string; sha256: string };
  rpc: Rpc;
  after: (task: () => Promise<void>) => void;
  log?: (event: string, info?: Record<string, unknown>) => void;
};

const CONSENT_NEEDED = { ok: false, error: "consent_required" } as const;

export async function handleWaitlistJoin(req: Request, d: JoinDeps): Promise<WaitlistHttpResult> {
  if (req.method !== "POST") return { status: 405, headers: { Allow: "POST" }, body: { ok: false } };
  if (!isAllowedRequestOrigin(req)) return respond(req, 403, { ok: false }, "error");
  if (!isFormRequest(req) && !isJsonContentType(req.headers.get("content-type"))) return { status: 415, body: { ok: false } };
  const ip = clientIp(req.headers);
  if (d.rateLimited(limiterKey(ip))) return respond(req, 429, TOO_MANY, "rate");
  const parsed = await readPayload(req);
  if (!parsed.ok) return respond(req, 400, { ok: false, error: "Invalid request." }, "error");
  const p = parsed.payload;
  if (typeof p.company === "string" && p.company.trim() !== "") return respond(req, 200, ACCEPTED, "ok");
  const v = d.validateSignup(p);
  if (!v.ok) return respond(req, 400, { ok: false, error: v.error }, formResultForInvalid(p));
  // Consent and the 16+ statement must be literally true (AC-1).
  if (p.consent !== true || p.ageAttested !== true) return respond(req, 400, CONSENT_NEEDED, "consent");
  // A stale form (client notice version not current) is refused (C9).
  if (p.noticeVersion !== undefined && p.noticeVersion !== d.notice.version) return respond(req, 400, SERVER_ERROR, "error");
  const source = coerceSource(v.data.source);
  if (!d.isConfigured) {
    const email = v.data.email;
    d.log?.("local", { domain: email.slice(email.lastIndexOf("@") + 1), track: v.data.track, source });
    return respond(req, 200, { ...ACCEPTED, mode: "local" }, "ok");
  }
  // Fail closed before the RPC (8.1 pepper, P33-3 token key, 7.1 address gate, 9.1 transport, route secret).
  if (!d.secret || !d.pepper || !d.tokenKeys || !d.mailingAddress || !d.transport) {
    d.log?.("not_configured");
    return respond(req, 500, SERVER_ERROR, "error");
  }
  const normalized = normalizeEmail(v.data.email);
  if (!normalized) return respond(req, 400, { ok: false, error: "That doesn't look like a valid email address." }, "invalid");
  const hash = emailHash(d.pepper, normalized);
  const { token, hash: tokenHash } = newConfirmToken();
  const { data, error } = await d.rpc("join_waitlist_v2", {
    p_email: normalized, p_email_hash: hash, p_hash_version: 1, p_track: v.data.track, p_source: source,
    p_client_ip: ip, p_consent: true, p_age_attested: true, p_notice_version: d.notice.version,
    p_notice_sha256: d.notice.sha256, p_confirm_token_hash: tokenHash, p_route_secret: d.secret,
  });
  if (error) {
    const outcome = rpcErrorOutcome(error);
    if (outcome.logCode) d.log?.("join_failed", { code: outcome.logCode });
    return respond(req, outcome.status, outcome.body, outcome.status === 429 ? "rate" : outcome.status === 400 ? "invalid" : "error");
  }
  const row = (Array.isArray(data) ? data[0] : data) as { send_now?: boolean; row_id?: string | null } | undefined;
  if (row?.send_now === true && typeof row.row_id === "string") {
    const rowId = row.row_id;
    const keys = d.tokenKeys, transport = d.transport, secret = d.secret, address = d.mailingAddress;
    // Links and the provider call only inside after() (N10). The row id and tokens are never logged.
    d.after(async () => {
      const base = new URL(d.siteUrl).origin;
      const msg = buildConfirmEmail({
        to: normalized,
        confirmUrl: base + "/waitlist/confirm?t=" + token,
        unsubscribeUrl: base + "/waitlist/unsubscribe?t=" + signUnsubscribe(keys, rowId),
        mailingAddress: address,
      });
      const sent = await transport.send(msg);
      if (!sent.ok) { d.log?.("send_failed"); return; }
      const mark = await d.rpc("waitlist_mark_confirm_sent", { p_token_hash: tokenHash, p_route_secret: secret });
      if (mark.error) d.log?.("mark_failed", { code: mark.error.code ?? "unknown" });
    });
  }
  return respond(req, 200, ACCEPTED, "ok");
}

const go = (result: "confirmed" | "confirm-invalid" | "unsubscribed"): WaitlistHttpResult => ({ status: 303, location: waitlistRedirectPath(result) });

async function formField(req: Request, name: string): Promise<string | undefined> {
  if (!isFormRequest(req)) return undefined;
  try {
    const v = (await req.formData()).get(name);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** POST /api/waitlist/confirm (7.2). Same-origin, then waitlist_confirm; one invalid page for every failure. */
export async function handleConfirmPost(req: Request, d: { secret: string | null; rpc: Rpc; log?: JoinDeps["log"] }): Promise<WaitlistHttpResult> {
  if (req.method !== "POST" || !isAllowedRequestOrigin(req)) return go("confirm-invalid");
  const t = await formField(req, "t");
  if (!t || !/^[A-Za-z0-9_-]{43}$/.test(t) || !d.secret) return go("confirm-invalid");
  const { data, error } = await d.rpc("waitlist_confirm", { p_token_hash: sha256Hex(t), p_route_secret: d.secret });
  if (error) { d.log?.("confirm_failed", { code: error.code ?? "unknown" }); return go("confirm-invalid"); }
  return data === true ? go("confirmed") : go("confirm-invalid");
}

/**
 * POST /api/waitlist/unsubscribe (7.3). Every outcome ends on the same static page. Origin, key presence
 * (Catalina r3.4 O-1) and the token are checked before any database call (N3-O1, P33-2).
 */
export async function handleUnsubscribePost(req: Request, d: { secret: string | null; tokenKeys: TokenKeys | null; rpc: Rpc; log?: JoinDeps["log"] }): Promise<WaitlistHttpResult> {
  if (req.method !== "POST" || !isAllowedRequestOrigin(req) || !d.tokenKeys || !d.secret) return go("unsubscribed");
  const rowId = verifyUnsubscribe(d.tokenKeys, await formField(req, "t"));
  if (!rowId) return go("unsubscribed");
  const { error } = await d.rpc("waitlist_unsubscribe", { p_row_id: rowId, p_route_secret: d.secret });
  if (error) d.log?.("unsubscribe_failed", { code: error.code ?? "unknown" });
  return go("unsubscribed");
}

/** GET /api/cron/waitlist-retention (10.1). Bearer check first: 401 with no database work. */
export async function handleRetentionCron(req: Request, d: { cronSecret: string | undefined; jobSecret: string | undefined; rpc: Rpc; log?: JoinDeps["log"] }): Promise<WaitlistHttpResult> {
  if (!bearerMatches(req.headers.get("authorization"), d.cronSecret)) return { status: 401, body: { ok: false } };
  if (!d.jobSecret?.trim()) { d.log?.("job_secret_missing"); return { status: 500, body: { ok: false } }; }
  const { data, error } = await d.rpc("waitlist_purge_due", { p_job_secret: d.jobSecret.trim(), p_dry_run: false, p_batch: 500 });
  if (error) { d.log?.("purge_failed", { code: error.code ?? "unknown" }); return { status: 500, body: { ok: false } }; }
  d.log?.("purged", (data ?? {}) as Record<string, unknown>);
  return { status: 200, body: { ok: true, counts: data } };
}
