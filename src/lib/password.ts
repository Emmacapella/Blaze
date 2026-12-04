// One shared password policy (Security Review A05): every route
// that sets a password — register, reset, change — uses this, so
// the weakest path can never undercut the others. Mirrored by the
// sign-up form's copy/gate on /account.
const COMMON_PASSWORDS = new Set([
  "password", "password1", "password123", "12345678", "123456789",
  "1234567890", "11111111", "qwerty123", "qwertyuiop", "abc12345",
  "letmein123", "iloveyou", "admin123", "welcome1", "football",
  "charlie", "sunshine", "princess", "dragon123", "monkey123",
  "blaze123", "nigeria1",
]);

/** Returns a human error message, or null when the password passes. */
export function passwordIssue(password: string, email?: string): string | null {
  if (password.length < 8) return "Password must be at least 8 characters.";
  // bcrypt (Supabase Auth) silently ignores bytes beyond 72 — cap
  // there so the tail of a long password is never dead weight.
  if (password.length > 72) return "Password must be 72 characters or fewer.";
  const local = (email ?? "").split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && password.toLowerCase() === local) {
    return "Your password can't be your email name.";
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return "That password is too common — pick something less guessable.";
  }
  return null;
}
