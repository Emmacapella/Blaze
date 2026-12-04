"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

const ROUND_SECONDS = 60;

type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

interface Question {
  text: string;
  answer: number;
  options: number[];
  level: number; // 1 warm-up, 2 multiply/divide, 3 sprint
  levelLabel: string;
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function makeOptions(answer: number, a: number, b: number): number[] {
  const candidates: number[] = [];
  const offsets = [1, -1, 2, -2, 3, -3, 5, -5, 10, -10, 4, -4, 6, -6, 8, -8, 12, -12, 20, -20];
  // Plausible near-misses tied to the operands — classic mistakes.
  candidates.push(answer + a, answer - a, answer + b, answer - b, answer + 1, answer - 1);
  for (const off of shuffle(offsets)) candidates.push(answer + off);
  // For multiplication-style answers, off-by-one-operand mistakes.
  if (b > 1) candidates.push(answer + a, answer - a, (a + 1) * b, (a - 1) * b);
  if (a > 1) candidates.push(answer + b, answer - b, a * (b + 1), a * (b - 1));

  const set = new Set<number>();
  set.add(answer);
  for (const c of candidates) {
    if (set.size >= 4) break;
    if (c !== answer && c >= 0 && !set.has(c)) set.add(c);
  }
  // Fallback: walk upward until we have 4 distinct options.
  let step = 1;
  while (set.size < 4) {
    const c = answer + step;
    if (!set.has(c)) set.add(c);
    step++;
  }
  return shuffle([...set]);
}

function generateQuestion(answered: number, elapsedRatio: number): Question {
  // Difficulty escalates as the round progresses — use whichever
  // signal (time elapsed or questions answered) is further along.
  const progress = Math.max(elapsedRatio, Math.min(1, answered / 28));
  let level: number;
  let levelLabel: string;
  if (progress < 0.33) {
    level = 1;
    levelLabel = "Warm-up · + / −";
  } else if (progress < 0.68) {
    level = 2;
    levelLabel = "Level up · × / ÷";
  } else {
    level = 3;
    levelLabel = "Sprint · Mixed, bigger numbers";
  }

  let a = 0;
  let b = 0;
  let answer = 0;
  let text = "";

  if (level === 1) {
    // + / − under 20
    const op = Math.random() < 0.5 ? "+" : "−";
    if (op === "+") {
      a = randInt(2, 19);
      b = randInt(2, 19);
      answer = a + b;
      text = `${a} + ${b} = ?`;
    } else {
      a = randInt(3, 20);
      b = randInt(1, a);
      answer = a - b;
      text = `${a} − ${b} = ?`;
    }
  } else if (level === 2) {
    // × and ÷ join in, plus slightly bigger + / −
    const ops = ["×", "÷", "+", "−", "×", "÷"];
    const op = ops[randInt(0, ops.length - 1)];
    if (op === "×") {
      a = randInt(2, 12);
      b = randInt(2, 12);
      answer = a * b;
      text = `${a} × ${b} = ?`;
    } else if (op === "÷") {
      b = randInt(2, 12);
      answer = randInt(2, 12);
      a = b * answer;
      text = `${a} ÷ ${b} = ?`;
    } else if (op === "+") {
      a = randInt(11, 49);
      b = randInt(11, 49);
      answer = a + b;
      text = `${a} + ${b} = ?`;
    } else {
      a = randInt(15, 60);
      b = randInt(2, a - 1);
      answer = a - b;
      text = `${a} − ${b} = ?`;
    }
  } else {
    // Mixed with bigger numbers
    const ops = ["×", "÷", "+", "−", "×", "+", "÷", "−"];
    const op = ops[randInt(0, ops.length - 1)];
    if (op === "×") {
      // One small, one bigger — e.g. 7 × 14, 13 × 8
      a = randInt(3, 15);
      b = randInt(3, 15);
      if (Math.random() < 0.4) b = randInt(11, 19);
      answer = a * b;
      text = `${a} × ${b} = ?`;
    } else if (op === "÷") {
      b = randInt(3, 15);
      answer = randInt(3, 15);
      a = b * answer;
      text = `${a} ÷ ${b} = ?`;
    } else if (op === "+") {
      a = randInt(27, 99);
      b = randInt(18, 99);
      answer = a + b;
      text = `${a} + ${b} = ?`;
    } else {
      a = randInt(35, 120);
      b = randInt(12, a - 1);
      answer = a - b;
      text = `${a} − ${b} = ?`;
    }
  }

  return { text, answer, options: makeOptions(answer, a, b), level, levelLabel };
}

const OPTION_COLORS = ["#f97316", "#38bdf8", "#22c55e", "#e879f9"];

export default function MathSprintPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  // Bumped when a round finishes so the leaderboard remounts and
  // refetches — the player sees their new score on the board without
  // reloading the page.
  const [boardKey, setBoardKey] = useState(0);
  const submitted = useRef(false);
  // Game-session contract (Security Review C4): one session per round,
  // started when the round begins, consumed by the first submit. The
  // promise resolves to the session id (or null) so finish() submits
  // against its OWN round's session even if the next round has begun.
  const sessionPromiseRef = useRef<Promise<string | null> | null>(null);
  const submitPromiseRef = useRef<Promise<void> | null>(null);

  const G = useRef({
    score: 0,
    streak: 0,
    bestStreak: 0,
    correct: 0,
    answered: 0,
    question: null as Question | null,
    endsAt: 0,
    now: 0,
    flash: "" as "" | "good" | "bad",
    lastCorrect: null as boolean | null,
  });

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem("blaze_best_math_sprint") ?? 0));
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => {
          if (d.points) setBalance(d.points.available + d.points.pending);
        })
        .catch(() => {});
    }
  }, []);

  function nextQuestion() {
    const g = G.current;
    const elapsedRatio = g.endsAt ? Math.min(1, Math.max(0, 1 - (g.endsAt - Date.now()) / (ROUND_SECONDS * 1000))) : 0;
    g.question = generateQuestion(g.answered, elapsedRatio);
  }

  // Open a fresh server session for this round (sessions never
  // overlap — see the await of the previous submit below). Failures
  // resolve to null and the round proceeds — the submit path reports
  // a friendly message if the server requires a session we don't
  // hold. Guests have no token and never bank, so they hold no
  // session.
  function beginSession() {
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionPromiseRef.current = null; return; }
    sessionPromiseRef.current = (async () => {
      // No overlap: if the previous round's submit is still in
      // flight, let it consume its session before this one opens.
      if (submitPromiseRef.current) { try { await submitPromiseRef.current; } catch { /* submit path reports its own errors */ } }
      try {
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "math_sprint" }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.status === 201 && d.sessionId) return d.sessionId as string;
        return null; // includes SESSION_OVERLAP — start clean next round
      } catch {
        return null;
      }
    })();
  }

  function start() {
    beginSession();
    const g = G.current;
    g.score = 0;
    g.streak = 0;
    g.bestStreak = 0;
    g.correct = 0;
    g.answered = 0;
    g.flash = "";
    g.lastCorrect = null;
    g.endsAt = Date.now() + ROUND_SECONDS * 1000;
    g.now = Date.now();
    submitted.current = false;
    setSave({ status: "idle" });
    nextQuestion();
    setPhase("playing");
  }

  useEffect(() => {
    if (phase !== "playing") return;
    const t = setInterval(() => {
      const g = G.current;
      g.now = Date.now();
      if (g.now >= g.endsAt) {
        clearInterval(t);
        submitPromiseRef.current = finish();
        return;
      }
      force();
    }, 50);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function answer(chosen: number) {
    if (phase !== "playing") return;
    const g = G.current;
    if (!g.question) return;
    if (chosen === g.question.answer) {
      // Clean scheme, same as Stroop: +100 per correct answer.
      g.streak++;
      g.bestStreak = Math.max(g.bestStreak, g.streak);
      g.score += 100;
      g.correct++;
      g.flash = "good";
      g.lastCorrect = true;
    } else {
      // Option A display rule: in-round score may go negative on
      // screen (visible sting); only the SUBMITTED score is floored.
      g.score -= 50;
      g.streak = 0;
      g.flash = "bad";
      g.lastCorrect = false;
    }
    g.answered++;
    nextQuestion();
    force();
  }

  async function finish() {
    const g = G.current;
    setPhase("done");
    setBoardKey((k) => k + 1);
    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem("blaze_best_math_sprint", String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) {
      sessionPromiseRef.current = null;
      setSave({ status: "guest" });
      return;
    }
    setSave({ status: "saving" });
    try {
      // Wait for the session opened at round start, then submit
      // against THIS round's id. The first well-formed submit
      // consumes the session, accepted or not, so the id is used
      // exactly once and never retried — the next round always
      // starts a fresh session. Only this round's promise ref is
      // cleared, and only if a newer round hasn't replaced it.
      const mySessionPromise = sessionPromiseRef.current;
      const sessionId = mySessionPromise ? await mySessionPromise.catch(() => null) : null;
      if (sessionPromiseRef.current === mySessionPromise) sessionPromiseRef.current = null;
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        // Option A: a round can never reduce a player's balance — the
        // submitted score is floored at 0 even when the displayed
        // in-round score went negative. A negative round earns 0 tokens.
        body: JSON.stringify({ game: "math_sprint", score: Math.max(0, g.score), ...(sessionId ? { sessionId } : {}) }),
      });
      const d = await r.json();
      if (!r.ok) {
        const code = String(d.code ?? d.error ?? "");
        if (code.startsWith("SESSION_")) {
          // Session required / invalid / overlapped / expired — the id
          // is already discarded; the next round starts a clean
          // session. Friendly words only, never the raw code.
          throw new Error(code === "SESSION_EXPIRED"
            ? "this round's session expired — play again and your score will bank as normal"
            : "this round couldn't be counted — play again and your score will bank as normal");
        }
        throw new Error(d.error ?? "Could not save");
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human messages only — never show the player a raw browser or
      // parser error ("Failed to fetch", "Unexpected token…"). Server
      // errors from submit-score are already written for players.
      const message =
        e instanceof TypeError
          ? "no connection — check your internet and play again"
          : e instanceof SyntaxError
            ? "something went wrong on our side — play again in a moment"
            : e instanceof Error
              ? e.message
              : "please play again in a moment";
      setSave({ status: "error", message });
    }
  }

  const g = G.current;
  const timeLeft = phase === "playing" ? Math.max(0, (g.endsAt - g.now) / 1000) : ROUND_SECONDS;
  const accuracy = g.answered ? Math.round((g.correct / g.answered) * 100) : 0;
  const q = g.question;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .ans-btn{border:none;border-radius:16px;padding:20px 0;min-height:68px;font-size:22px;font-weight:900;color:#0c0a09;cursor:pointer;width:100%;touch-action:manipulation;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}
        .ans-btn:active{transform:scale(.97)}
        button:focus-visible, a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🧮</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Math Sprint</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>How many can you solve in 60 seconds? 40 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Correct answer: <b style={{ color: "#fafaf9" }}>+100</b>.
            Wrong answer: <b style={{ color: "#fafaf9" }}>−50</b> — finish below zero and the round earns nothing.
            It starts easy with + and − under 20, then × and ÷ join in, and the numbers get bigger as the clock runs down.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start round" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start round</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && q && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 15 }}>
            <span style={{ color: timeLeft <= 10 ? "#f87171" : undefined }}>⏱ {timeLeft.toFixed(0)}s</span>
            <span style={{ color: g.score < 0 ? "#f87171" : "#fb923c" }}>Score {g.score}</span>
            <span>{g.streak >= 2 ? `🔥×${g.streak}` : `Streak ${g.streak}`}</span>
          </div>
          <div style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${(timeLeft / ROUND_SECONDS) * 100}%`, background: timeLeft <= 10 ? "#ef4444" : "#f97316", transition: "width .1s linear" }} />
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 14, color: "#a8a29e", fontSize: 13, fontWeight: 700 }}>
            <span>{q.levelLabel}</span>
            <span>Answered {g.answered}</span>
          </div>

          <div style={{ background: g.flash === "good" ? "#14532d" : g.flash === "bad" ? "#450a0a" : "#1c1917", border: "1px solid #292524", borderRadius: 20, padding: "34px 10px 26px", textAlign: "center", marginTop: 10, transition: "background .15s" }}>
            <div style={{ fontSize: "clamp(36px, 11vw, 52px)", fontWeight: 900, letterSpacing: 1, color: "#fafaf9", whiteSpace: "nowrap" }}>
              {q.text}
            </div>
            {/* Correct/wrong feedback is NOT colour alone: a ✓/✗ glyph backs up the green/red flash. Fixed height — no layout shift. */}
            <div aria-hidden="true" style={{ height: 28, fontSize: 22, fontWeight: 900, color: g.flash === "good" ? "#4ade80" : g.flash === "bad" ? "#f87171" : "transparent" }}>
              {g.flash === "good" ? "✓ Correct" : g.flash === "bad" ? "✗ Wrong" : "·"}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 16 }}>
            {q.options.map((opt, i) => (
              <button key={`${g.answered}-${opt}-${i}`} className="ans-btn" style={{ background: OPTION_COLORS[i % OPTION_COLORS.length] }} onClick={() => answer(opt)} aria-label={`Answer ${opt}`}>{opt}</button>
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
            <span>Answered <b style={{ color: "#fafaf9" }}>{g.answered}</b></span>
            <span>Correct <b style={{ color: "#fafaf9" }}>{g.correct}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn&apos;t banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to earn tokens.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>Score couldn&apos;t be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", alignItems: "center", flexWrap: "wrap", marginTop: 18 }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Math Sprint" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard key={boardKey} game="math_sprint" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
