import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { createServiceSupabase } from "@/lib/supabase";
import { userFromToken } from "@/lib/accounts";
import { GAMES, SESSION_MAX_AGE_SEC, getEarnCaps, type GameKey } from "@/lib/games";
import { clientIp, rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

// POST /api/games/start — open a server-side session for one earn-game
// play (Security Review C4). The client calls this BEFORE playing and
// passes the returned sessionId to /api/games/submit-score when the
// round ends. The session's started_at lives only on the server, so
// the duration and score-rate plausibility checks at submit time rest
// on a clock the client cannot forge. A session is single-use: the
// submit consumes it atomically, accepted or not.
//
// Contract for game clients:
//   Request:  Bearer auth, JSON { game: GameKey, fingerprint?: string }
//   201:      { ok: true, sessionId, game, startedAt, expiresAt }
//   Errors:   401 not signed in · 403 flagged · 400 unknown game ·
//             429 { code: "SESSION_CAP", scope } when an hourly
//             session cap (user / IP / device) is reached.
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function POST(req: Request) {
  const svc = createServiceSupabase();
  if (!svc) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const user = await userFromToken(svc, token);
  if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const { data: profile } = await svc
    .from("profiles").select("flagged").eq("id", user.id).maybeSingle();
  if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });
  if (profile.flagged) return NextResponse.json({ error: "Account flagged for review" }, { status: 403 });

  let body: { game?: string; fingerprint?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid request" }, { status: 400 }); }

  const game = body.game as GameKey;
  if (!GAMES[game]) return NextResponse.json({ error: "Unknown game" }, { status: 400 });

  // Coarse per-IP brake on session creation itself (Postgres-backed,
  // migration-023) — the caps below are the real control.
  const ip = clientIp(req);
  // Recheck N2: fail closed — session creation is a named sensitive
  // surface; if the Postgres limiter errors, it pauses too.
  const brake = await rateLimit(`games:start:ip:${ip}`, 60, 60_000, { failClosed: true });
  if (!brake.ok) {
    return NextResponse.json(
      { error: "Too many sessions — slow down", code: "SESSION_CAP", scope: "ip_burst", retryAfterSeconds: brake.retryAfterSec },
      { status: 429 },
    );
  }

  const ipHash = sha256(ip);
  const deviceHash = typeof body.fingerprint === "string" && body.fingerprint.trim()
    ? sha256(body.fingerprint.trim().slice(0, 300))
    : null;

  // Hourly session caps (admin_settings "earn_caps"). Sessions are
  // counted from the sessions table itself — server-side truth, no
  // client input involved beyond the (hashed) identifiers.
  const caps = await getEarnCaps(svc);
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const countSince = async (column: string, value: string) => {
    const { count } = await svc
      .from("game_sessions")
      .select("id", { count: "exact", head: true })
      .eq(column, value)
      .gte("started_at", hourAgo);
    return count ?? 0;
  };
  const checks: Array<[string, string, number]> = [
    ["user_id", user.id, caps.sessionsPerUserPerHour],
    ["ip_hash", ipHash, caps.sessionsPerIpPerHour],
  ];
  if (deviceHash) checks.push(["device_hash", deviceHash, caps.sessionsPerDevicePerHour]);
  for (const [column, value, cap] of checks) {
    if (cap > 0 && (await countSince(column, value)) >= cap) {
      const scope = column === "user_id" ? "user" : column === "ip_hash" ? "ip" : "device";
      return NextResponse.json(
        { error: "Hourly session limit reached — try again later", code: "SESSION_CAP", scope },
        { status: 429 },
      );
    }
  }

  const { data: session, error } = await svc
    .from("game_sessions")
    .insert({ user_id: user.id, game, ip_hash: ipHash, device_hash: deviceHash })
    .select("id, started_at")
    .single();
  if (error || !session) return NextResponse.json({ error: "Could not start session" }, { status: 500 });

  const startedAt = new Date(session.started_at);
  return NextResponse.json({
    ok: true,
    sessionId: session.id,
    game,
    startedAt: startedAt.toISOString(),
    expiresAt: new Date(startedAt.getTime() + SESSION_MAX_AGE_SEC * 1000).toISOString(),
  }, { status: 201 });
}
