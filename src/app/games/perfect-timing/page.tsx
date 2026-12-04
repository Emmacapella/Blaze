"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

const ROUNDS = 10;
const PERFECT_HALF = 2.5; // half-width of the gold core, in track units (0-100)
const SCORE_RANGE = 30; // distance beyond the core where score falls to 0

type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

type FeedbackKind = "perfect" | "great" | "good" | "miss" | "";

function speedFor(round: number): number {
  // Track units per second; ramps up each round (exact prototype rule).
  return 52 + (round - 1) * 12;
}

export default function PerfectTimingPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0); // session best, as in the prototype
  const [isNewBest, setIsNewBest] = useState(false);
  const submitted = useRef(false);
  // Game-session contract (Security Review C4): one session per play,
  // started when the play begins, consumed by the first submit.
  const sessionIdRef = useRef<string | null>(null);
  const sessionPromiseRef = useRef<Promise<void> | null>(null);
  const rafId = useRef<number>(0);
  const lastTs = useRef(0);
  const timeoutId = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStart = useRef(false);
  const markerRef = useRef<HTMLDivElement | null>(null);

  const G = useRef({
    round: 1, score: 0, perfects: 0, streak: 0, bestStreak: 0,
    pos: 0, dir: 1, center: 50, running: false, locked: false,
    results: [] as Array<"perfect" | "hit" | "miss">,
    feedback: "Get ready…", feedbackKind: "" as FeedbackKind,
    feedbackSub: "Tap STOP when the marker hits the zone",
  });

  useEffect(() => {
    setMounted(true);
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => {
          if (d.points) setBalance(d.points.available + d.points.pending);
          else setSignedIn(false); // stale/invalid token — show the sign-in chip instead of a dead balance
        })
        .catch(() => {});
    }
    return () => {
      cancelAnimationFrame(rafId.current);
      if (timeoutId.current) clearTimeout(timeoutId.current);
    };
  }, []);

  function tick(ts: number) {
    const g = G.current;
    if (!g.running) return;
    if (lastTs.current) {
      const dt = Math.min((ts - lastTs.current) / 1000, 0.05);
      g.pos += g.dir * speedFor(g.round) * dt;
      if (g.pos >= 100) { g.pos = 100; g.dir = -1; }
      if (g.pos <= 0) { g.pos = 0; g.dir = 1; }
      if (markerRef.current) markerRef.current.style.left = `${g.pos}%`;
    }
    lastTs.current = ts;
    rafId.current = requestAnimationFrame(tick);
  }

  function startRound() {
    const g = G.current;
    g.center = 22 + Math.random() * 56; // 22..78
    g.pos = Math.random() < 0.5 ? 0 : 100;
    g.dir = g.pos === 0 ? 1 : -1;
    g.locked = false;
    g.running = true;
    g.feedback = `Round ${g.round}`;
    g.feedbackKind = "";
    g.feedbackSub = `Speed ${Math.round(speedFor(g.round))} — tap STOP in the zone`;
    if (markerRef.current) markerRef.current.style.left = `${g.pos}%`;
    lastTs.current = 0;
    cancelAnimationFrame(rafId.current);
    rafId.current = requestAnimationFrame(tick);
    force();
  }

  // Open a fresh server session for this play. Any previous id is discarded
  // first (sessions never overlap); failures leave the id null and the play
  // proceeds — the submit path reports a friendly message if the server
  // requires a session we don't hold.
  function beginSession() {
    sessionIdRef.current = null;
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionPromiseRef.current = null; return; }
    sessionPromiseRef.current = (async () => {
      try {
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "perfect_timing" }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.sessionId) sessionIdRef.current = d.sessionId;
        else sessionIdRef.current = null; // includes SESSION_OVERLAP — start clean next play
      } catch {
        sessionIdRef.current = null;
      }
    })();
  }

  function start() {
    beginSession();
    const g = G.current;
    g.round = 1; g.score = 0; g.perfects = 0; g.streak = 0; g.bestStreak = 0;
    g.pos = 0; g.dir = 1; g.center = 50; g.running = false; g.locked = false;
    g.results = [];
    g.feedback = "Get ready…"; g.feedbackKind = "";
    g.feedbackSub = "Tap STOP when the marker hits the zone";
    submitted.current = false;
    setSave({ status: "idle" });
    setIsNewBest(false);
    pendingStart.current = true;
    setPhase("playing");
    force();
  }

  // Start round 1 once the game screen has mounted.
  useEffect(() => {
    if (phase === "playing" && pendingStart.current) {
      pendingStart.current = false;
      startRound();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function stop() {
    const g = G.current;
    if (phase !== "playing" || !g.running || g.locked) return;
    g.locked = true;
    g.running = false;
    cancelAnimationFrame(rafId.current);

    const d = Math.abs(g.pos - g.center);
    let roundScore: number;
    let kind: FeedbackKind;
    let label: string;
    let sub: string;

    if (d <= PERFECT_HALF) {
      g.streak += 1;
      g.bestStreak = Math.max(g.bestStreak, g.streak);
      const mult = Math.min(1 + g.streak, 4); // first perfect ×2, then ×3, ×4 cap
      roundScore = 100 * mult;
      g.perfects += 1;
      kind = "perfect";
      label = `PERFECT! ×${mult}`;
      sub = `+${roundScore} points — dead centre`;
    } else {
      g.streak = 0;
      const closeness = Math.max(0, 1 - (d - PERFECT_HALF) / SCORE_RANGE);
      roundScore = Math.round(100 * closeness);
      if (roundScore >= 70) { kind = "great"; label = "So close!"; }
      else if (roundScore >= 35) { kind = "good"; label = "Good timing"; }
      else if (roundScore > 0) { kind = "good"; label = "Off the mark"; }
      else { kind = "miss"; label = "Missed it"; }
      sub = roundScore > 0 ? `+${roundScore} points` : "No points — the marker stopped outside the zone";
    }

    g.score += roundScore;
    g.results.push(kind === "perfect" ? "perfect" : roundScore > 0 ? "hit" : "miss");
    g.feedback = label;
    g.feedbackKind = kind;
    g.feedbackSub = sub;
    force();

    timeoutId.current = setTimeout(() => {
      if (G.current.round >= ROUNDS) {
        finish();
      } else {
        G.current.round += 1;
        startRound();
      }
    }, 950);
  }

  async function finish() {
    const g = G.current;
    setPhase("done");
    if (g.score > best) {
      setBest(g.score);
      setIsNewBest(g.score > 0);
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    try {
      // Make sure the session opened at play start has landed before we
      // submit against it, then send its id. The first well-formed submit
      // consumes the session, so the id is discarded whatever happens next
      // and is never retried.
      if (sessionPromiseRef.current) { try { await sessionPromiseRef.current; } catch { /* handled below via missing id */ } }
      const sessionId = sessionIdRef.current;
      sessionIdRef.current = null;
      sessionPromiseRef.current = null;
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "perfect_timing", score: g.score, ...(sessionId ? { sessionId } : {}) }),
      });
      const d = await r.json();
      if (!r.ok) {
        const code = String(d.code ?? d.error ?? "");
        if (code.startsWith("SESSION_")) {
          // Session missing / invalid / overlapping / expired — the id is
          // already discarded; the next play starts a clean session.
          throw new Error("your play session had expired. Play again and your score will bank as normal");
        }
        throw new Error(d.error ?? "please check your connection and try again");
      }
      // Token model: the server credits TOKENS (pointsAwarded is a legacy
      // alias for the same number). Prefer tokensAwarded when present.
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      setSave({ status: "error", message: e instanceof Error ? e.message : "please check your connection and try again" });
    }
  }

  // Keyboard play (desktop): Space / Enter stops the marker.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.code === "Space" || e.code === "Enter") && phase === "playing") {
        e.preventDefault();
        stop();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const g = G.current;
  const dotsSummary = `Round results so far: ${g.results.filter((r) => r === "perfect").length} perfect, ${g.results.filter((r) => r === "hit").length} scored, ${g.results.filter((r) => r === "miss").length} missed. Round ${g.round} of ${ROUNDS}.`;
  const feedbackColor =
    g.feedbackKind === "perfect" ? "#ffc21f" :
    g.feedbackKind === "great" ? "#ffb347" :
    g.feedbackKind === "miss" ? "#8f7350" : "#fdf3e7";

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .stop-btn{border:none;border-radius:14px;padding:20px 0;font-size:22px;font-weight:900;letter-spacing:.06em;color:#1c0d00;cursor:pointer;width:100%;background:#ff6a00;box-shadow:0 6px 22px rgba(255,106,0,.35);margin-top:16px}
        .stop-btn:active{transform:scale(.98);background:#ffb347}
        .stop-btn:disabled{background:#2a1c0d;color:#8f7350;box-shadow:none;cursor:default}
        .dot{width:12px;height:12px;border-radius:50%;background:#2a1c0d;border:1px solid #3a2712;display:inline-block}
        .dot.now{border-color:#ffb347;box-shadow:0 0 0 2px rgba(255,106,0,.35)}
        .dot.perfect{background:#ffc21f;border-color:#ffc21f}
        .dot.hit{background:#ff6a00;border-color:#ff6a00}
        .dot.miss{background:transparent;border-color:#8f7350;opacity:.55}
        .shell a:focus-visible,.shell button:focus-visible{outline:3px solid #ffc21f;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        {signedIn ? (
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
            {balance === null ? "🪙 …" : `🪙 ${balance} pts`}
          </div>
        ) : (
          <a href="/account" aria-label="Sign in to bank tokens" style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5, textDecoration: "none" }}>🪙 Sign in</a>
        )}
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🎯</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Perfect Timing</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Stop the marker in the glowing zone — dead centre is a perfect hit. 10 rounds. 10 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" aria-live="polite" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          ⏳ Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0, textAlign: "left" }}>
            <b style={{ color: "#fafaf9" }}>10 rounds.</b> The marker gets faster every round and the zone jumps to a new spot.<br />
            <b style={{ color: "#fafaf9" }}>Closer = more points</b> — up to 100 per round.<br />
            <b style={{ color: "#fafaf9" }}>Perfect hit</b> (gold core) pays a bonus multiplier — chain perfects to raise it up to <b style={{ color: "#fafaf9" }}>×4</b>.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Best this session: {best}</div>}
          <button onClick={start} aria-label="Start game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            {[
              { label: "Round", value: `${g.round} / ${ROUNDS}`, hot: false },
              { label: "Score", value: String(g.score), hot: true },
              { label: "Perfects", value: String(g.perfects), hot: false },
            ].map((c) => (
              <div key={c.label} style={{ background: "#1d1409", border: "1px solid #3a2712", borderRadius: 14, padding: "9px 10px", textAlign: "center" }}>
                <div style={{ fontSize: 10.5, letterSpacing: ".1em", textTransform: "uppercase", color: "#8f7350", fontWeight: 700 }}>{c.label}</div>
                <div style={{ fontSize: 22, fontWeight: 800, color: c.hot ? "#ffb347" : "#fdf3e7" }}>{c.value}</div>
              </div>
            ))}
          </div>

          <div
            onPointerDown={(e) => { e.preventDefault(); stop(); }}
            aria-label="Game track. Tap here or press the Stop button to stop the marker in the orange perfect zone; the gold centre is a perfect hit."
            style={{ background: "#171008", border: "1px solid #3a2712", borderRadius: 20, padding: "22px 16px 18px", marginTop: 14, overflow: "hidden", touchAction: "manipulation" }}
          >
            <div aria-live="polite" style={{ minHeight: 44, textAlign: "center", fontSize: 26, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", color: feedbackColor }}>{g.feedback}</div>
            <div style={{ textAlign: "center", color: "#c9a87f", fontSize: 13.5, minHeight: 20, marginBottom: 14 }}>{g.feedbackSub}</div>

            <div style={{ padding: "26px 2px 8px" }}>
              <div style={{ position: "relative", height: 34, background: "#2a1c0d", borderRadius: 999, border: "1px solid #3a2712" }}>
                <div style={{ position: "absolute", top: -4, bottom: -4, left: `${g.center - 7}%`, width: "14%", background: "#ff6a00", borderRadius: 6, opacity: 0.9 }} />
                <div style={{ position: "absolute", top: -4, bottom: -4, left: `${g.center - PERFECT_HALF}%`, width: `${PERFECT_HALF * 2}%`, background: "#ffc21f", borderRadius: 3 }} />
                <div ref={markerRef} style={{ position: "absolute", top: "50%", left: `${g.pos}%`, width: 6, height: 52, marginTop: -26, marginLeft: -3, background: "#fdf3e7", borderRadius: 3, boxShadow: "0 0 0 2px rgba(0,0,0,.45), 0 0 14px rgba(255,179,71,.55)" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#8f7350", marginTop: 8, fontWeight: 600, letterSpacing: ".05em" }}>
                <span>EARLY</span><span>PERFECT ZONE</span><span>LATE</span>
              </div>
              <div style={{ textAlign: "center", fontSize: 11.5, color: "#c9a87f", marginTop: 6 }}>
                <span aria-hidden="true">🟧</span> Orange = perfect zone · <span aria-hidden="true">🟨</span> Gold centre = perfect hit
              </div>
            </div>

            <div role="img" aria-label={dotsSummary} style={{ display: "flex", gap: 6, justifyContent: "center", margin: "16px 0 4px", flexWrap: "wrap" }}>
              {Array.from({ length: ROUNDS }, (_, i) => {
                const r = g.results[i];
                const cls = r ? r : i === g.round - 1 ? "now" : "";
                return <span key={i} className={`dot ${cls}`} aria-hidden="true" />;
              })}
            </div>
          </div>

          <button className="stop-btn" onClick={stop} disabled={g.locked} aria-label="Stop the marker">STOP</button>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      {mounted && phase === "done" && (
        <>
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{g.score}</div>
          {isNewBest && <div style={{ display: "inline-block", background: "#ffc21f", color: "#241a00", fontWeight: 800, fontSize: 12.5, padding: "5px 12px", borderRadius: 999, marginBottom: 8 }}>New session best</div>}
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Perfect hits <b style={{ color: "#fafaf9" }}>{g.perfects} / {ROUNDS}</b></span>
            <span>Best streak <b style={{ color: "#fafaf9" }}>{g.bestStreak > 0 ? `×${Math.min(1 + g.bestStreak, 4)}` : "—"}</b></span>
            <span>Best this session <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div aria-live="polite" style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && (
              <span>
                <span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span>
                <span style={{ display: "block", color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved.</span>
              </span>
            )}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn&apos;t banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to bank tokens.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>Score couldn&apos;t be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="View tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Perfect Timing" score={g.score} />
          </div>
        </div>
        <GameLeaderboard game="perfect_timing" />
        </>
      )}
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
