"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Pattern Recall — ported from the Part 5 prototype (public/parts/pattern-recall.html).
// Exact prototype rules: 4 pads, the sequence grows by one each level and
// plays a little faster, tones with a sound toggle, ONE mistake ends the run.
// Scoring (prototype): +10 per step in every sequence you finish, so clearing
// level L adds 10 × L score. The page sends ONLY that final score to the
// server; the server decides the tokens (100 score = 1 token,
// src/lib/games.ts tokenDivisor, capped per play server-side). Tokens
// convert to points automatically once approved. Each run opens a server
// game session (POST /api/games/start) and the run's single submit carries
// its sessionId — proof-of-play wiring for Security Review fix C4.

const PADS = [
  { name: "Orange", hex: "#ff6a00", shadow: "#9c3f00", freq: 329.63, glyph: "●" },
  { name: "Gold", hex: "#ffb020", shadow: "#9c6d00", freq: 392.0, glyph: "▲" },
  { name: "Teal", hex: "#12c2a0", shadow: "#0a6d59", freq: 523.25, glyph: "■" },
  { name: "Rose", hex: "#ff4d6d", shadow: "#9c2438", freq: 659.25, glyph: "◆" },
];

const BEST_KEY = "blaze_best_pattern";
const LEGACY_BEST_KEY = "blaze-pattern-recall-best"; // prototype stored sequences completed

type Phase = "intro" | "showing" | "input" | "between" | "over";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

/** Prototype best was a count of completed sequences; convert it to score. */
function scoreFromCompleted(n: number): number {
  return 5 * n * (n + 1); // sum of 10×L for L = 1..n
}

/** Turn raw save failures into lines a player understands. Server messages
 *  written for players ("Too fast — finish a real round first", "Account
 *  flagged for review") pass through unchanged. */
function humanSaveError(raw: string): string {
  if (/SESSION_(REQUIRED|INVALID|OVERLAP|EXPIRED)/.test(raw)) return "This round couldn't be saved — please play again.";
  if (/failed to fetch|networkerror|load failed/i.test(raw)) return "No connection — this score wasn't saved. Check your internet and play again.";
  if (/not configured/i.test(raw)) return "Saving is unavailable right now — please try again later.";
  if (/not signed in/i.test(raw)) return "Your session has expired — sign in again to save your scores.";
  if (/could not save|could not credit|invalid request|unknown game|score out of range|profile not found/i.test(raw)) return "Something went wrong saving this score — please play again.";
  if (/SCORE_IMPLAUSIBLE/.test(raw)) return "That score couldn't be verified for this round — please play again.";
  if (/TOO_FAST|TOO_SOON|MIN_DURATION/.test(raw)) return "That round finished too quickly to count — please play again.";
  if (/^[A-Z][A-Z0-9_]+$/.test(raw.trim())) return "Something went wrong saving this score — please play again."; // never show a raw error code
  return raw;
}

export default function PatternRecallPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [soundOn, setSoundOn] = useState(true);
  const [mounted, setMounted] = useState(false);
  const submitted = useRef(false);
  // Game-session wiring (Security Review C4): one server session per run,
  // started when the run begins and consumed by the run's single submit.
  const sessionIdRef = useRef<string | null>(null);
  const sessionPromiseRef = useRef<Promise<void> | null>(null);
  const submitPromiseRef = useRef<Promise<void> | null>(null);
  const sessionRunRef = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const audioCtx = useRef<AudioContext | null>(null);
  const soundOnRef = useRef(true);

  const G = useRef({
    sequence: [] as number[],
    inputIndex: 0,
    score: 0,
    completed: 0,
    lit: -1,
    pressed: -1,
    wrong: -1,
    msg: "Ready when you are",
    sub: "Tap Start, then watch the pads.",
  });

  function later(fn: () => void, ms: number) {
    timers.current.push(setTimeout(fn, ms));
  }
  function clearTimers() {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  }

  useEffect(() => {
    setMounted(true);
    let stored = Number(localStorage.getItem(BEST_KEY) ?? NaN);
    if (!Number.isFinite(stored)) {
      const legacy = Number(localStorage.getItem(LEGACY_BEST_KEY) ?? 0);
      stored = legacy > 0 ? scoreFromCompleted(legacy) : 0;
      if (stored > 0) localStorage.setItem(BEST_KEY, String(stored));
    }
    setBest(stored);
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
    return () => clearTimers();
  }, []);

  /* ---------- audio (WebAudio tones, visual flash works with sound off) ---------- */
  function ensureAudio(): AudioContext | null {
    if (!soundOnRef.current) return null;
    if (!audioCtx.current) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      audioCtx.current = new AC();
    }
    if (audioCtx.current.state === "suspended") void audioCtx.current.resume();
    return audioCtx.current;
  }
  function tone(freq: number, durSec: number) {
    if (!soundOnRef.current) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + durSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durSec + 0.05);
  }
  function errorBuzz() {
    if (!soundOnRef.current) return;
    const ctx = ensureAudio();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(160, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(70, ctx.currentTime + 0.35);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.38);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  }
  function toggleSound() {
    const next = !soundOn;
    soundOnRef.current = next;
    setSoundOn(next);
    if (next) {
      // resume/create on this tap so the confirmation tone can play
      soundOnRef.current = true;
      tone(PADS[0].freq, 0.15);
    }
  }

  /* ---------- game flow ---------- */
  function flashPad(i: number, ms: number) {
    const g = G.current;
    g.lit = i;
    force();
    tone(PADS[i].freq, ms / 1000);
    later(() => { if (G.current.lit === i) { G.current.lit = -1; force(); } }, ms);
  }

  function start() {
    clearTimers();
    const g = G.current;
    g.sequence = [];
    g.inputIndex = 0;
    g.score = 0;
    g.completed = 0;
    g.lit = -1; g.pressed = -1; g.wrong = -1;
    submitted.current = false;
    setSave({ status: "idle" });
    ensureAudio();
    // Open this run's server session (C4). Sessions must not overlap, so the
    // start request waits for any previous run's submit to finish first;
    // gameplay itself never waits on the network. Any failure (including a
    // session error) simply leaves this run sessionless — the id is only
    // ever set from a 201 response for THIS run.
    sessionIdRef.current = null;
    const token = localStorage.getItem("blaze_token");
    if (token) {
      const myRun = ++sessionRunRef.current;
      const prevSubmit = submitPromiseRef.current;
      sessionPromiseRef.current = (async () => {
        if (prevSubmit) { try { await prevSubmit; } catch { /* settled either way */ } }
        try {
          const r = await fetch("/api/games/start", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ game: "pattern_recall" }),
          });
          const d = await r.json().catch(() => null) as { sessionId?: string } | null;
          if (r.ok && d?.sessionId && sessionRunRef.current === myRun) {
            sessionIdRef.current = d.sessionId;
          }
        } catch { /* best-effort until enforcement switches on */ }
      })();
    } else {
      sessionPromiseRef.current = null;
    }
    nextLevel();
  }

  function nextLevel() {
    const g = G.current;
    g.sequence.push(Math.floor(Math.random() * PADS.length));
    g.inputIndex = 0;
    const len = g.sequence.length;
    g.msg = "Watch the pattern…";
    g.sub = `Level ${len} — ${len} step${len === 1 ? "" : "s"}`;
    setPhase("showing");
    force();
    playSequence();
  }

  function playSequence() {
    const g = G.current;
    const len = g.sequence.length;
    // Prototype pacing: speeds up gently as levels grow, with a floor.
    const onMs = Math.max(240, 430 - (len - 1) * 18);
    const gapMs = Math.max(110, 190 - (len - 1) * 8);
    const step = onMs + gapMs;
    later(() => {
      g.sequence.forEach((padIdx, i) => {
        later(() => flashPad(padIdx, onMs), i * step);
      });
      later(() => {
        G.current.msg = "Your turn";
        G.current.sub = "Tap the pattern back — one mistake ends the run.";
        setPhase("input");
        force();
      }, len * step + 60);
    }, 550);
  }

  function onPadTap(i: number) {
    if (phase !== "input") return;
    const g = G.current;
    g.pressed = i;
    force();
    later(() => { if (G.current.pressed === i) { G.current.pressed = -1; force(); } }, 130);

    if (i !== g.sequence[g.inputIndex]) {
      void gameOver(i);
      return;
    }
    tone(PADS[i].freq, 0.18);
    g.inputIndex++;

    if (g.inputIndex === g.sequence.length) {
      const len = g.sequence.length;
      g.score += len * 10;
      g.completed = len;
      g.msg = "Correct!";
      g.sub = `Level ${len} cleared · +${len * 10} score`;
      setPhase("between");
      force();
      later(nextLevel, 900);
      return;
    }
    force();
  }

  async function gameOver(wrongPad: number) {
    const g = G.current;
    g.wrong = wrongPad;
    g.msg = "Run over";
    g.sub = `You reached level ${g.sequence.length}.`;
    setPhase("over");
    errorBuzz();
    force();
    later(() => { G.current.wrong = -1; force(); }, 450);

    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem(BEST_KEY, String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    const finalScore = g.score;
    // The submit is tracked so the NEXT run's session start can wait for it
    // (sessions must not overlap). This run's session id is read once and
    // cleared before the request — the first well-formed submit consumes
    // the session, so it is never retried or reused.
    const run = (async () => {
      if (sessionPromiseRef.current) {
        try { await sessionPromiseRef.current; } catch { /* settled either way */ }
      }
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      try {
        const r = await fetch("/api/games/submit-score", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "pattern_recall", score: finalScore, ...(sid ? { sessionId: sid } : {}) }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.code ?? d.error ?? "Could not save");
        setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
        if (d.totals) setBalance(d.totals.available + d.totals.pending);
      } catch (e) {
        setSave({ status: "error", message: humanSaveError(e instanceof Error ? e.message : "Could not save") });
      }
    })();
    submitPromiseRef.current = run;
    await run;
  }

  const g = G.current;
  const inRun = phase === "showing" || phase === "input" || phase === "between";
  const level = g.sequence.length;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .pad{position:relative;border:none;border-radius:22px;cursor:pointer;width:100%;aspect-ratio:1.15/1;padding:0;touch-action:manipulation;user-select:none;-webkit-user-select:none;transition:filter 90ms ease,transform 90ms ease,box-shadow 90ms ease}
        .pad:disabled{cursor:default}
        .pad.lit{filter:brightness(1.65) saturate(1.2);transform:scale(1.045)}
        .pad.pressed{transform:scale(.96);filter:brightness(1.35)}
        @keyframes pr-shake{0%,100%{transform:translateX(0)}20%{transform:translateX(-7px)}40%{transform:translateX(7px)}60%{transform:translateX(-5px)}80%{transform:translateX(5px)}}
        .pad.wrong{animation:pr-shake .4s ease;filter:brightness(.55) saturate(.4)}
        button:focus-visible,a:focus-visible{outline:3px solid #facc15;outline-offset:2px}
        .pad:focus-visible{outline:3px solid #fafaf9;outline-offset:3px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to the game lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        {balance !== null ? (
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
            🪙 {balance} pts
          </div>
        ) : signedIn ? (
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
            🪙 …
          </div>
        ) : (
          <a href="/account" aria-label="Sign in to see your points balance" style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5, textDecoration: "none" }}>
            Sign in
          </a>
        )}
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🧠</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Pattern Recall</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Watch the pads light up, then tap the pattern back. Every level adds one step. 100 score = 1 token.</p>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16 }}>
        <button onClick={toggleSound} aria-pressed={soundOn} aria-label={soundOn ? "Sound is on — tap to turn sound off" : "Sound is off — tap to turn sound on"} style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "7px 14px", fontWeight: 800, color: soundOn ? "#4ade80" : "#a8a29e", fontSize: 13.5, cursor: "pointer" }}>
          {soundOn ? "🔊 Sound on" : "🔇 Sound off"}
        </button>
        {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, fontSize: 14 }}>Best score: {best}</div>}
      </div>

      {!mounted ? (
        <div role="status" aria-live="polite" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 14, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          ⏳ Loading game…
        </div>
      ) : (<>
      {phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 14, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            The pads flash a pattern — it only plays once. Tap it back in the same order. Every pad has its own colour, shape (● ▲ ■ ◆) and tone, so you never have to rely on colour alone.
            Each cleared level adds <b style={{ color: "#fafaf9" }}>+10 score per step</b> in that sequence.
            <b style={{ color: "#fafaf9" }}> One mistake ends the run</b> — no second chances.
          </p>
          <button onClick={start} aria-label="Start game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {inRun && (
        <div style={{ marginTop: 14 }}>
          <div role="status" aria-live="polite" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#1c1917", border: "1px solid #292524", borderRadius: 16, padding: "12px 16px" }}>
            <div>
              <div style={{ fontSize: 16.5, fontWeight: 800 }}>{g.msg}</div>
              <div style={{ fontSize: 13, color: "#a8a29e", marginTop: 2 }}>{g.sub}</div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 26, fontWeight: 900, color: "#fb923c", lineHeight: 1 }}>{level || "–"}</div>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".08em", color: "#a8a29e" }}>LEVEL</div>
            </div>
          </div>

          <div aria-hidden="true" style={{ display: "flex", gap: 5, flexWrap: "wrap", margin: "12px 2px 0", minHeight: 10 }}>
            {g.sequence.map((_, i) => (
              <span key={i} style={{ width: 10, height: 10, borderRadius: "50%", background: phase === "input" && i < g.inputIndex ? "#f97316" : phase === "input" && i === g.inputIndex ? "#facc15" : "#3a2a16", boxShadow: phase === "input" && i === g.inputIndex ? "0 0 0 3px rgba(250,204,21,.18)" : "none" }} />
            ))}
          </div>
          <div style={{ fontWeight: 800, fontSize: 14.5, color: "#fb923c", marginTop: 8 }}>Score {g.score}{phase === "input" && <span style={{ color: "#d6d3d1", fontWeight: 700 }}> · Step {Math.min(g.inputIndex + 1, level)} of {level}</span>}</div>
        </div>
      )}

      {(inRun || phase === "over") && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 14 }}>
          {PADS.map((p, i) => (
            <button
              key={p.name}
              type="button"
              aria-label={`${p.name} pad`}
              disabled={phase !== "input"}
              onClick={() => onPadTap(i)}
              className={`pad${g.lit === i ? " lit" : ""}${g.pressed === i ? " pressed" : ""}${g.wrong === i ? " wrong" : ""}`}
              style={{ background: p.hex, boxShadow: g.lit === i ? `0 6px 0 ${p.shadow}, 0 0 42px 6px ${p.hex}99` : `0 6px 0 ${p.shadow}`, display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              <span aria-hidden="true" style={{ fontSize: 34, color: "rgba(255,255,255,.85)", textShadow: "0 2px 6px rgba(0,0,0,.35)", lineHeight: 1 }}>{p.glyph}</span>
            </button>
          ))}
        </div>
      )}

      {phase === "over" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{g.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Sequences completed <b style={{ color: "#fafaf9" }}>{g.completed}</b></span>
            <span>Level reached <b style={{ color: "#fafaf9" }}>{level}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && (
              <>
                <span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span>
                <div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div>
              </>
            )}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn't banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to earn tokens.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>⚠️ {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button onClick={start} aria-label="Play again — start a new run" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to the weekly tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Pattern Recall" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="pattern_recall" />
      <AdSlot placement="mid" count={3} />
      </>)}

      <AdSlot placement="bottom" />
    </main>
  );
}
