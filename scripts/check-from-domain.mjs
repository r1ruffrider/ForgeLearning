// Plan r3.4 9.3 / AC-24: fail a production build when WAITLIST_FROM_EMAIL is not on WAITLIST_SENDING_DOMAIN or
// is on send.inspirebusinesstechnology.com (eu-west-1). Enabled when VERCEL_ENV=production or
// WAITLIST_CHECK_FROM_DOMAIN=1. Prints no value. Written 2026-12-13 (UTC+3).
import { fromAddressProblem } from "../lib/waitlist-config.ts";
const enabled = process.env.VERCEL_ENV === "production" || process.env.WAITLIST_CHECK_FROM_DOMAIN === "1";
if (enabled) {
  const problem = fromAddressProblem(process.env);
  if (problem) {
    console.error("[check-from-domain] " + problem);
    process.exit(1);
  }
}
