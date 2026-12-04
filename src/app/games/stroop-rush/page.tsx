"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

const COLORS = [
  { name: "RED", hex: "#ef4444" },
  { name: "BLUE", hex: "#38bdf8" },
  { name: "GREEN", hex: "#22c55e" },
  { name: "YELLOW", hex: "#facc15" },
];
const ROUND_SECONDS = 60;

type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

function wordLimit(answered: number): number {
  return Math.max(1.2, 3.0 - Math.floor(answered / 8) * 0.25);
}

export default function StroopRushPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const submitted = useRef(false);
  // Game sessions (Security Review C4): each round gets a server session
  // from POST /api/games/start; its id rides the submit-score call and is
  // consumed by that first submit — never reused, never retried.
  const sessionStart = useRef<Promise<string | null> | null>(null);
  const pendingSubmit = useRef<Promise<void> | null>(null);

  const G = useRef({
    score: 0, streak: 0, bestStreak: 0, correct: 0, answered: 0,
    reactions: [] as number[],
    wordIdx: 0, inkIdx: 1, wordStart: 0, limit: 3.0,
    endsAt: 0, now: 0, flash: "" as "" | "good" | "bad",
  });

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem("blaze_best_stroop") ?? 0));
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
  }, []);

  function nextWord() {
    const g = G.current;
    const wordIdx = Math.floor(Math.random() * COLORS.length);
    let inkIdx = Math.floor(Math.random() * COLORS.length);
    if (Math.random() < 0.8) {
      while (inkIdx === wordIdx) inkIdx = Math.floor(Math.random() * COLORS.length);
    }
    g.wordIdx = wordIdx; g.inkIdx = inkIdx;
    g.limit = wordLimit(g.answered);
    g.wordStart = Date.now();
  }

  function start() {
    const g = G.current;
    g.score = 0; g.streak = 0; g.bestStreak = 0; g.correct = 0; g.answered = 0;
    g.reactions = []; g.flash = "";
    g.endsAt = Date.now() + ROUND_SECONDS * 1000;
    g.now = Date.now();
    submitted.current = false;
    setSave({ status: "idle" });
    // Start this round's server session (signed-in players only — guests
    // never submit). Sequenced AFTER any previous round's submit settles,
    // so a player's sessions never overlap.
    const token = localStorage.getItem("blaze_token");
    sessionStart.current = token
      ? (async () => {
          try {
            if (pendingSubmit.current) {
              try { await pendingSubmit.current; } catch { /* previous save already reported its own outcome */ }
            }
            const r = await fetch("/api/games/start", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
              body: JSON.stringify({ game: "stroop_rush" }),
            });
            if (!r.ok) return null;
            const d = await r.json();
            return typeof d.sessionId === "string" ? d.sessionId : null;
          } catch { return null; }
        })()
      : null;
    nextWord();
    setPhase("playing");
  }

  useEffect(() => {
    if (phase !== "playing") return;
    const t = setInterval(() => {
      const g = G.current;
      g.now = Date.now();
      if (g.now >= g.endsAt) {
        clearInterval(t);
        pendingSubmit.current = finish();
        return;
      }
      if (g.now - g.wordStart > g.limit * 1000) {
        // timeout counts as a miss — same −50 penalty as a wrong pick.
        // Option A display rule: the in-round score may go negative on
        // screen (visible sting); only the SUBMITTED score is floored.
        g.score -= 50;
        g.streak = 0; g.answered++; g.flash = "bad";
        nextWord();
      }
      force();
    }, 50);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function answer(chosen: number) {
    if (phase !== "playing") return;
    const g = G.current;
    const rt = Date.now() - g.wordStart;
    if (chosen === g.inkIdx) {
      // Clean scheme (Emmanuel, 29 Nov 2026): +100 per correct pick.
      // Speed bonus and the old +25 streak bonus are dropped — they
      // conflicted with the clean +100/−50 numbers.
      g.streak++;
      g.bestStreak = Math.max(g.bestStreak, g.streak);
      g.score += 100; g.correct++; g.reactions.push(rt); g.flash = "good";
    } else {
      g.score -= 50;
      g.streak = 0; g.flash = "bad";
    }
    g.answered++;
    nextWord();
    force();
  }

  async function finish() {
    const g = G.current;
    setPhase("done");
    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem("blaze_best_stroop", String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // This round's session id (C4): the FIRST well-formed submit consumes
    // it, accepted or not — so resolve it, clear it, and send it once.
    const sid = sessionStart.current ? await sessionStart.current : null;
    sessionStart.current = null;
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        // Option A: a round can never reduce a player's balance — the
        // submitted score is floored at 0 even when the displayed
        // in-round score went negative. A negative round earns 0 tokens.
        body: JSON.stringify({ game: "stroop_rush", score: Math.max(0, g.score), ...(sid ? { sessionId: sid } : {}) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.code ?? d.error ?? "Could not save");
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human error copy (clean-up pass): never show a raw server or
      // network string to the player. Account-standing messages
      // (suspended / flagged) pass through — the player needs those.
      const raw = e instanceof Error ? e.message : "";
      const message = /SESSION_/.test(raw)
        ? "That round couldn't be saved — its session had closed. Play again and it will save as normal."
        : /suspend|flag/i.test(raw)
        ? raw
        : /fetch|network|load failed|offline/i.test(raw)
          ? "Couldn't save your score — no connection. Check your internet; your next round will save as normal."
          : "Couldn't save your score this time — please play another round and it should save.";
      setSave({ status: "error", message });
    }
  }

  const g = G.current;
  const timeLeft = phase === "playing" ? Math.max(0, (g.endsAt - g.now) / 1000) : ROUND_SECONDS;
  const wordLeft = phase === "playing" ? Math.max(0, 1 - (g.now - g.wordStart) / (g.limit * 1000)) : 1;
  const accuracy = g.answered ? Math.round((g.correct / g.answered) * 100) : 0;
  const avgReaction = g.reactions.length ? Math.round(g.reactions.reduce((a, b) => a + b, 0) / g.reactions.length) : 0;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .chip-btn{border:none;border-radius:16px;padding:20px 0;font-size:19px;font-weight:900;color:#0c0a09;cursor:pointer;width:100%}
        .chip-btn:active{transform:scale(.97)}
        button:focus-visible, a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none", display: "inline-block", padding: "10px 8px", margin: "-10px -8px" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>⚡</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Stroop Rush</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Tap the <b>colour of the ink</b> — not the word. 60 seconds. 100 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Correct tap: <b style={{ color: "#fafaf9" }}>+100</b>.
            Wrong tap or timeout: <b style={{ color: "#fafaf9" }}>−50</b> — finish below zero and the round earns nothing. The words speed up as you score.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start round" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start round</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 15 }}>
            <span>⏱ {timeLeft.toFixed(0)}s</span>
            <span style={{ color: g.score < 0 ? "#f87171" : "#fb923c" }}>Score {g.score}</span>
            <span>{g.streak >= 2 ? `🔥×${g.streak}` : `Streak ${g.streak}`}</span>
          </div>
          <div style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${(timeLeft / ROUND_SECONDS) * 100}%`, background: "#f97316", transition: "width .1s linear" }} />
          </div>

          <div style={{ background: g.flash === "good" ? "#14532d" : g.flash === "bad" ? "#450a0a" : "#1c1917", border: "1px solid #292524", borderRadius: 20, padding: "38px 10px 30px", textAlign: "center", marginTop: 16, transition: "background .15s" }}>
            <div style={{ fontSize: 56, fontWeight: 900, letterSpacing: 2, color: COLORS[g.inkIdx].hex }}>
              {COLORS[g.wordIdx].name}
            </div>
            {/* Correct/wrong feedback is NOT colour alone: a ✓/✗ glyph backs up the green/red flash, so colour-blind players get the same signal. Fixed height — no layout shift. */}
            <div aria-hidden="true" style={{ height: 28, fontSize: 22, fontWeight: 900, color: g.flash === "good" ? "#4ade80" : g.flash === "bad" ? "#f87171" : "transparent" }}>
              {g.flash === "good" ? "✓ Correct" : g.flash === "bad" ? "✗ Wrong" : "·"}
            </div>
            <div style={{ height: 6, background: "#292524", borderRadius: 99, margin: "22px auto 0", width: "70%", overflow: "hidden" }}>
              <div style={{ height: "100%", width: `${wordLeft * 100}%`, background: "#facc15" }} />
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
            {COLORS.map((c, i) => (
              <button key={c.name} className="chip-btn" style={{ background: c.hex }} onClick={() => answer(i)} aria-label={`Answer ${c.name}`}>{c.name}</button>
            ))}
          </div>
        </div>
      )}

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: g.score < 0 ? "#f87171" : "#fb923c" }}>{g.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Accuracy <b style={{ color: "#fafaf9" }}>{accuracy}%</b></span>
            <span>Best streak <b style={{ color: "#fafaf9" }}>×{g.bestStreak}</b></span>
            <span>Avg reaction <b style={{ color: "#fafaf9" }}>{avgReaction}ms</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn't banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to earn tokens.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>{save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", marginTop: 18 }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Stroop Rush" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="stroop_rush" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
