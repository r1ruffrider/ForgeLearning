/**
 * Confirmation email (plan r3.4 §9.1, §7.3 S-1). One shipped transport: Resend by fetch, no SDK. The transport
 * type accepts only kind "confirm" (FW-10). Tests inject a fake. Written 2026-12-13 (UTC+3).
 * Copy: subject, body, unsubscribe line and footer wording are Julieta's (RG-4, J7). The strings below marked
 * SLOT are placeholders that must be replaced by her approved text before release; no copy is invented here
 * beyond the sender identification AC-3 requires.
 */
export type ConfirmMessage = { kind: "confirm"; to: string; subject: string; text: string; html: string };
export type Transport = { send(msg: ConfirmMessage): Promise<{ ok: boolean }> };

export const SENDER_NAME = "Forge Learning (Inspire Business Group LLC)";
export const SLOT_SUBJECT = "Confirm your email for the Forge Learning waitlist";
export const SLOT_BODY = "You asked to join the Forge Learning waitlist (United States only, ages 16+) to receive product news from Inspire Business Group LLC. Confirmed entries are deleted 12 months after we first send you this email unless you leave sooner; unconfirmed entries are deleted after 7 days. To confirm your email address, open the link below:";
export const SLOT_UNSUBSCRIBE_LINE = "You can withdraw your consent or leave the waitlist at any time (we remove you within 10 business days) by emailing info@inspirebusinesstechnology.com or using this unsubscribe link:";
export const SLOT_IGNORE = "If you did not request this, you can ignore this email. You will not receive waitlist emails unless the address is confirmed, and your unconfirmed entry will be deleted after 7 days.";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function buildConfirmEmail(a: { to: string; confirmUrl: string; unsubscribeUrl: string; mailingAddress: string }): ConfirmMessage {
  const footer = "Inspire Business Group LLC, operator of Forge Learning. " + a.mailingAddress;
  const text = [SLOT_BODY, a.confirmUrl, "", SLOT_IGNORE, "", SLOT_UNSUBSCRIBE_LINE, a.unsubscribeUrl, "", footer].join("\n");
  const html =
    "<p>" + esc(SLOT_BODY) + "</p><p><a href=\"" + esc(a.confirmUrl) + "\">" + esc(a.confirmUrl) + "</a></p>" +
    "<p>" + esc(SLOT_IGNORE) + "</p><p>" + esc(SLOT_UNSUBSCRIBE_LINE) + " <a href=\"" + esc(a.unsubscribeUrl) + "\">" + esc(a.unsubscribeUrl) + "</a></p>" +
    "<p>" + esc(footer) + "</p>";
  return { kind: "confirm", to: a.to, subject: SLOT_SUBJECT, text, html };
}

/** Resend by fetch (as forge-app services/dispute-alert-email.ts). null when unset: the route then fails closed. */
export function resendTransport(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Transport | null {
  const key = env.RESEND_API_KEY?.trim();
  const from = env.WAITLIST_FROM_EMAIL?.trim();
  if (!key || !from) return null;
  return {
    async send(msg) {
      if (msg.kind !== "confirm") return { ok: false };
      try {
        const res = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ from: SENDER_NAME + " <" + from + ">", to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
        });
        return { ok: res.ok };
      } catch {
        return { ok: false };
      }
    },
  };
}
