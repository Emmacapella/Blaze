import { createHash, randomBytes } from "crypto";

// Server-issued device cookie (Security & Correctness Review,
// 3 Dec 2026 — H1). The browser-computed fingerprint is a weak,
// spoofable signal (and identical phone models collide), so the
// server ALSO issues its own random device token in an HttpOnly
// cookie at register/login. Only the SHA-256 hash is stored
// (devices.cookie_hash, migration-027); the raw value never leaves
// the cookie. A cookie that maps to a different account is a much
// stronger "same device" signal than the fingerprint — but under
// the review's ruling it still never auto-suspends anyone: at login
// it records a review flag, at registration it blocks the sign-up
// as a review case.
export const DEVICE_COOKIE = "blaze_device";

export function newDeviceCookieValue(): string {
  return randomBytes(32).toString("hex");
}

export function hashDeviceCookie(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Read the device cookie from a request's Cookie header. */
export function readDeviceCookie(req: Request): string | null {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === DEVICE_COOKIE) {
      const v = part.slice(eq + 1).trim();
      if (!v) return null;
      try {
        return decodeURIComponent(v);
      } catch {
        // Malformed percent-encoding (recheck N4): a junk cookie
        // must never throw into an auth call — treat it as no
        // cookie and let sign-up/sign-in proceed without the
        // device signal.
        return null;
      }
    }
  }
  return null;
}

/** Cookie attributes for the device token: ~400 days (browser cap). */
export const deviceCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: 400 * 24 * 60 * 60,
};
