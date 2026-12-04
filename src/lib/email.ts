// Email normalisation + disposable-domain block (Security &
// Correctness Review, 3 Dec 2026 — H1).
//
// New sign-ups are keyed by their NORMALISED address so the obvious
// variants of one mailbox cannot become separate accounts:
//   - lowercased and trimmed (already the old behaviour)
//   - "+tag" stripped for every provider (mail routes to the base
//     address; the tag is not part of the mailbox identity)
//   - dots removed and googlemail.com folded to gmail.com for Gmail
//     only (Gmail ignores dots; other providers do not, so their
//     dots are left exactly as typed)
// Accounts created before this change keep the address they
// registered with — normalisation applies at sign-up, and login
// keeps using the address as typed.
export function normalizeEmail(raw: string): string {
  const e = String(raw ?? "").toLowerCase().trim();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}

// Small built-in list of well-known disposable / throwaway inbox
// domains. These cannot receive payouts or recover an account
// reliably, and they are the standard vehicle for multi-account
// farming. Extend deliberately, not by the hundred.
const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com",
  "10minutemail.com", "tempmail.com", "temp-mail.org", "throwawaymail.com",
  "yopmail.com", "trashmail.com", "getnada.com", "fakeinbox.com",
  "maildrop.cc", "dispostable.com", "tempinbox.com", "mohmal.com",
  "emailondeck.com", "mintemail.com", "mytemp.email", "tempmailo.com",
  "mailcatch.com", "spamgourmet.com", "33mail.com", "tempail.com",
]);

export function isDisposableEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  return DISPOSABLE_DOMAINS.has(email.slice(at + 1));
}
