import crypto from "node:crypto";
import { domainToASCII } from "node:url";

/**
 * Waitlist keyed hash, keys and the signed unsubscribe token (plan r3.4 §7.3, §8; Natalia's ruling 0bc8d35b,
 * P33-2, P33-3). Server-only. Only erasable TypeScript syntax, so node --test runs it directly.
 * Written 2026-12-13 (UTC+3). Keys are never logged, returned or put in NEXT_PUBLIC_*.
 */

export type Env = Record<string, string | undefined>;

/** A server key: base64, at least 32 bytes after decoding. Anything else is null (fail closed). */
export function decodeKey(value: string | undefined): Buffer | null {
  const v = value?.trim();
  if (!v || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  const buf = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  return buf.length >= 32 ? buf : null;
}

/** 8.1 normalisation: NFC, trim, lowercase, drop one trailing domain dot, IDN to punycode (reject on failure). */
export function normalizeEmail(input: string): string | null {
  const s = input.normalize("NFC").trim().toLowerCase();
  const at = s.lastIndexOf("@");
  if (at < 1 || at === s.length - 1) return null;
  const local = s.slice(0, at);
  let domain = s.slice(at + 1);
  if (domain.endsWith(".")) domain = domain.slice(0, -1);
  const ascii = domainToASCII(domain);
  if (!ascii) return null;
  return local + "@" + ascii;
}

export const SUPPRESSION_LABEL = "forge-waitlist-suppression:v1:";
/** HMAC-SHA-256(pepper, label || normalized address), lowercase hex (N1). */
export function emailHash(pepper: Buffer, normalized: string): string {
  return crypto.createHmac("sha256", pepper).update(SUPPRESSION_LABEL + normalized, "utf8").digest("hex");
}

/** 256-bit confirm token (base64url) and its sha256 hex (SEC-2). */
export function newConfirmToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, hash: sha256Hex(token) };
}
export function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

/**
 * Token key slots by version digit (8.2; Elena r3.4 optional 1: any version with a configured slot).
 * Current: WAITLIST_TOKEN_KEY under WAITLIST_TOKEN_KEY_VERSION (default 1).
 * Previous (rotation window only): WAITLIST_TOKEN_KEY_PREV under WAITLIST_TOKEN_KEY_PREV_VERSION.
 */
export type TokenKeys = { current: { version: number; key: Buffer }; slots: Map<number, Buffer> };
export function tokenKeys(env: Env, onWarn?: (code: string) => void): TokenKeys | null {
  const version = parseVersion(env.WAITLIST_TOKEN_KEY_VERSION ?? "1");
  const key = decodeKey(env.WAITLIST_TOKEN_KEY);
  if (version === null || !key) return null;
  const slots = new Map<number, Buffer>([[version, key]]);
  const pv = env.WAITLIST_TOKEN_KEY_PREV_VERSION;
  const pk = decodeKey(env.WAITLIST_TOKEN_KEY_PREV);
  const prevVersion = pv === undefined ? null : parseVersion(pv);
  if (prevVersion !== null && pk && prevVersion !== version) slots.set(prevVersion, pk);
  // Natalia O-6: a previous key that is set but unusable (bad base64, under 32 bytes, bad or equal version, or a key with
  // no version) fails closed, so old links quietly stop working. Report a value-free code so a rotation gone wrong is
  // noticed. The code is a fixed string: no key, no version and no length is ever passed to the callback.
  const prevSet = [env.WAITLIST_TOKEN_KEY_PREV, env.WAITLIST_TOKEN_KEY_PREV_VERSION].some((v) => v !== undefined && v.trim() !== "");
  if (prevSet && slots.size < 2) onWarn?.("prev_token_key_invalid");
  return { current: { version, key }, slots };
}
function parseVersion(v: string): number | null {
  return /^[1-9]$/.test(v.trim()) ? Number(v.trim()) : null;
}
const unsubLabel = (v: number) => Buffer.from("forge-waitlist-unsubscribe:v" + v + ":", "utf8");

export function uuidToBytes(id: string): Buffer | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return Buffer.from(id.replace(/-/g, ""), "hex");
}
export function bytesToUuid(b: Buffer): string {
  const h = b.toString("hex");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}

/** t = "<v>." + base64url_nopad(id16 || HMAC-SHA-256(key_v, label_v || id16)) (P33-2). */
export function signUnsubscribe(keys: TokenKeys, rowId: string): string {
  const id16 = uuidToBytes(rowId);
  if (!id16) throw new Error("bad_row_id");
  const { version, key } = keys.current;
  const mac = crypto.createHmac("sha256", key).update(Buffer.concat([unsubLabel(version), id16])).digest();
  return version + "." + Buffer.concat([id16, mac]).toString("base64url");
}

/** Strict verification before any database call (7.3 steps 1-5). Returns the row id, or null. */
export function verifyUnsubscribe(keys: TokenKeys | null, t: unknown): string | null {
  if (!keys || typeof t !== "string") return null;
  const m = /^([1-9])\.([A-Za-z0-9_-]{64})$/.exec(t);
  if (!m) return null;
  const key = keys.slots.get(Number(m[1]));
  if (!key) return null;
  const raw = Buffer.from(m[2], "base64url");
  if (raw.length !== 48 || raw.toString("base64url") !== m[2]) return null;
  const id16 = raw.subarray(0, 16);
  const mac = raw.subarray(16);
  const expect = crypto.createHmac("sha256", key).update(Buffer.concat([unsubLabel(Number(m[1])), id16])).digest();
  if (expect.length !== mac.length || !crypto.timingSafeEqual(expect, mac)) return null;
  return bytesToUuid(Buffer.from(id16));
}

/** Constant-time bearer compare over sha256 digests (N8, SEC-7). */
export function bearerMatches(header: string | null, secret: string | undefined): boolean {
  const s = secret?.trim();
  if (!s || !header) return false;
  const a = crypto.createHash("sha256").update(header, "utf8").digest();
  const b = crypto.createHash("sha256").update("Bearer " + s, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}
