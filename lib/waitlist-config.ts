/**
 * Shared server-side config checks (plan r3.4 §7.1 R2-13/C11, §9.3). Written 2026-12-13 (UTC+3).
 * The mailing address is a reviewed, non-secret Vercel value (WAITLIST_MAILING_ADDRESS); never committed here.
 */
export type Env = Record<string, string | undefined>;

/** One check for the page, the route and the email footer: non-empty after trim and contains a digit. */
export function mailingAddress(env: Env): string | null {
  const v = env.WAITLIST_MAILING_ADDRESS?.trim();
  return v && /\d/.test(v) ? v : null;
}

export const EU_DOMAIN = "send.inspirebusinesstechnology.com";
const domainOf = (s: string) => s.slice(s.lastIndexOf("@") + 1).trim().toLowerCase().replace(/\.$/, "");

/** 9.3 / AC-24: the from-address must sit on WAITLIST_SENDING_DOMAIN and never on the eu-west-1 domain. */
export function fromAddressProblem(env: Env): string | null {
  const from = env.WAITLIST_FROM_EMAIL?.trim();
  const sending = env.WAITLIST_SENDING_DOMAIN?.trim().toLowerCase().replace(/\.$/, "");
  if (!from || !from.includes("@")) return "WAITLIST_FROM_EMAIL missing";
  const d = domainOf(from);
  if (d === EU_DOMAIN || d.endsWith("." + EU_DOMAIN)) return "from-address is on the eu-west-1 domain";
  if (!sending) return "WAITLIST_SENDING_DOMAIN missing";
  if (d !== sending) return "from-address is not on the configured sending domain";
  return null;
}
