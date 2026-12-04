"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Odd One Out — 60-second spot-the-difference grid.
// A grid of near-identical tiles; exactly ONE differs. Correct tap: +100
// and a fresh grid. Wrong tap: -50 (grid stays, so the player can retry
// the same grid — every tap counts toward accuracy).
// Difficulty: grid grows 3x3 -> 4x4 -> 5x5 -> 6x6 as finds accumulate,
// and the difference gets subtler on every axis (size gap shrinks,
// shade/brightness gap shrinks, rotation gap shrinks).
// Colourblind-safe by design: differences are NEVER hue alone. They are
// size, filled-vs-outline twin glyphs, luminance (brightness), or
// rotation — all visible regardless of colour vision.
// Option A (Emmanuel): the in-round score may display negative, but the
// SUBMITTED score is Math.max(0, score) — a round can never reduce a
// player's balance. The server computes all tokens from the score.

const ROUND_SECONDS = 60;
const BEST_KEY = "blaze_best_odd_one_out";

const PALETTE = [
  { name: "Orange", hex: "#f97316" },
  { name: "Teal", hex: "#14b8a6" },
  { name: "Sky", hex: "#38bdf8" },
  { name: "Violet", hex: "#a855f7" },
  { name: "Lime", hex: "#84cc16" },
  { name: "Pink", hex: "#ec4899" },
  { name: "Amber", hex: "#facc15" },
  { name: "Rose", hex: "#fb7185" },
];

// Filled / outline twin pairs — same shape family, different fill.
const TWIN_PAIRS: [string, string][] = [
  ["●", "○"],
  ["■", "□"],
  ["▲", "△"],
  ["◆", "◇"],
  ["★", "☆"],
  ["♥", "♡"],
];

const PLAIN_GLYPHS = ["●", "■", "▲", "◆", "★"];

type DiffType = "size" | "twin" | "shade" | "rotation";
type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

interface GridSpec {
  size: number; // 3..6 (grid is size x size)
  oddIndex: number;
  colorHex: string;
  glyph: string;
  oddGlyph: string;
  diffType: DiffType;
  oddScale: number; // 1 = same size
  oddBrightness: number; // 1 = same brightness
  oddRotate: number; // degrees, 0 = same
}

function gridSizeFor(finds: number): number {
  if (finds >= 10) return 6;
  if (finds >= 6) return 5;
  if (finds >= 3) return 4;
  return 3;
}

function makeGrid(finds: number): GridSpec {
  const size = gridSizeFor(finds);
  const count = size * size;
  const oddIndex = Math.floor(Math.random() * count);
  const color = PALETTE[Math.floor(Math.random() * PALETTE.length)];
  // Subtlety 0 (obvious) -> 1 (hardest) as finds accumulate.
  const s = Math.min(1, finds / 14);
  const diffTypes: DiffType[] = ["size", "twin", "shade", "rotation"];
  const diffType = diffTypes[Math.floor(Math.random() * diffTypes.length)];

  let glyph = PLAIN_GLYPHS[Math.floor(Math.random() * PLAIN_GLYPHS.length)];
  let oddGlyph = glyph;
  let oddScale = 1;
  let oddBrightness = 1;
  let oddRotate = 0;

  if (diffType === "size") {
    // Odd tile clearly smaller/larger early, gap closes later.
    const smaller = Math.random() < 0.5;
    const gap = 0.42 - 0.24 * s; // 0.42 -> 0.18
    oddScale = smaller ? 1 - gap : 1 + gap;
  } else if (diffType === "twin") {
    const pair = TWIN_PAIRS[Math.floor(Math.random() * TWIN_PAIRS.length)];
    glyph = pair[0];
    oddGlyph = pair[1];
  } else if (diffType === "shade") {
    // Luminance only (brightness), never a hue shift alone.
    const brighter = Math.random() < 0.5;
    const gap = 0.75 - 0.45 * s; // 1.75/0.25-ish -> much closer
    oddBrightness = brighter ? 1 + gap : Math.max(0.35, 1 - gap * 0.7);
  } else {
    // Rotation: triangles/arrows read clearly; use ▲ so rotation shows.
    glyph = "▲";
    oddGlyph = "▲";
    const angles = [90, 180, 270];
    oddRotate = angles[Math.floor(Math.random() * angles.length)];
    // At high subtlety, a 45° tilt is the hard version of this type.
    if (s > 0.6 && Math.random() < 0.5) oddRotate = 45;
  }

  return {
    size,
    oddIndex,
    colorHex: color.hex,
    glyph,
    oddGlyph,
    diffType,
    oddScale,
    oddBrightness,
    oddRotate,
  };
}

export default function OddOneOutPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const submitted = useRef(false);

  const G = useRef({
    score: 0,
    streak: 0,
    bestStreak: 0,
    finds: 0,
    answered: 0,
    endsAt: 0,
    now: 0,
    flash: "" as "" | "good" | "bad",
    flashAt: 0,
    grid: null as GridSpec | null,
    wrongIndex: -1,
    // Game session (Security Review C4): one session per round, started
    // when the round begins, consumed by the round's single submit.
    sessionId: null as string | null,
    sessionPromise: null as Promise<string | null> | null,
  });

  // Ask the server to open a session for this round. Any failure —
  // including SESSION_OVERLAP (a previous session is still open) —
  // resolves to null: the round is played without an id and the NEXT
  // round starts clean. Never throws, never blocks gameplay.
  async function startSession(): Promise<string | null> {
    const token = localStorage.getItem("blaze_token");
    if (!token) return null;
    try {
      const r = await fetch("/api/games/start", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ game: "odd_one_out" }),
      });
      if (!r.ok) return null;
      const d = await r.json();
      return typeof d.sessionId === "string" ? d.sessionId : null;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem(BEST_KEY) ?? 0) || 0);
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

  function start() {
    const g = G.current;
    g.score = 0;
    g.streak = 0;
    g.bestStreak = 0;
    g.finds = 0;
    g.answered = 0;
    g.flash = "";
    g.wrongIndex = -1;
    g.endsAt = Date.now() + ROUND_SECONDS * 1000;
    g.now = Date.now();
    g.grid = makeGrid(0);
    // Open this round's session as the round actually begins (previous
    // round's submit has already happened — sessions never overlap).
    g.sessionId = null;
    const p = startSession();
    g.sessionPromise = p;
    void p.then((id) => {
      if (G.current.sessionPromise === p) G.current.sessionId = id;
    });
    submitted.current = false;
    setSave({ status: "idle" });
    setPhase("playing");
  }

  useEffect(() => {
    if (phase !== "playing") return;
    const t = setInterval(() => {
      const g = G.current;
      g.now = Date.now();
      if (g.flash && g.now - g.flashAt > 450) {
        g.flash = "";
        g.wrongIndex = -1;
      }
      if (g.now >= g.endsAt) {
        clearInterval(t);
        finish();
        return;
      }
      force();
    }, 50);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function tap(index: number) {
    if (phase !== "playing") return;
    const g = G.current;
    if (!g.grid) return;
    g.answered++;
    if (index === g.grid.oddIndex) {
      g.score += 100;
      g.finds++;
      g.streak++;
      g.bestStreak = Math.max(g.bestStreak, g.streak);
      g.flash = "good";
      g.flashAt = Date.now();
      g.wrongIndex = -1;
      g.grid = makeGrid(g.finds);
    } else {
      // Option A display rule: score may go negative on screen;
      // only the submitted score is floored at 0.
      g.score -= 50;
      g.streak = 0;
      g.flash = "bad";
      g.flashAt = Date.now();
      g.wrongIndex = index;
    }
    force();
  }

  async function finish() {
    const g = G.current;
    setPhase("done");
    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem(BEST_KEY, String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) {
      setSave({ status: "guest" });
      return;
    }
    setSave({ status: "saving" });
    // Resolve this round's session id (the start request was fired when
    // the round began; await it here so the submit always carries the
    // id when one was issued). The FIRST well-formed submit consumes
    // the session, accepted or not — this id is never submitted twice:
    // it is discarded below whatever the outcome, and the next round
    // always opens a fresh session.
    const sessionPromise = g.sessionPromise;
    let sessionId: string | null = g.sessionId;
    if (!sessionId && sessionPromise) {
      try {
        sessionId = await sessionPromise;
      } catch {
        sessionId = null;
      }
    }
    if (g.sessionPromise === sessionPromise) {
      g.sessionPromise = null;
      g.sessionId = null;
    }
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          game: "odd_one_out",
          score: Math.max(0, g.score),
          ...(sessionId ? { sessionId } : {}),
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.code ?? d.error ?? "Could not save");
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human copy only — never show the player a raw server message
      // or a raw session code. Session errors (SESSION_REQUIRED /
      // SESSION_INVALID / SESSION_OVERLAP / SESSION_EXPIRED): the id
      // was already discarded above, so the next round starts clean.
      const raw = e instanceof Error ? e.message : "";
      const message = /SESSION_EXPIRED/.test(raw)
        ? "That round's save window closed, so it wasn't banked. Play again — a fresh round will count."
        : /SESSION_/.test(raw)
          ? "We couldn't verify that round, so it wasn't banked. Play again — the next round will count."
          : /too fast/i.test(raw)
        ? "You're playing faster than we can save! Wait a few seconds, then play again — this score wasn't banked."
        : /not signed in/i.test(raw)
          ? "Your sign-in has expired, so this score wasn't banked. Sign in again, then play to earn."
          : /flagged/i.test(raw)
            ? "This account is under review, so this score couldn't be banked."
            : "We couldn't save that score — check your connection and play again. Nothing was taken from your balance.";
      setSave({ status: "error", message });
    }
  }

  const g = G.current;
  const timeLeft =
    phase === "playing" ? Math.max(0, (g.endsAt - g.now) / 1000) : ROUND_SECONDS;
  const accuracy = g.answered ? Math.round((g.finds / g.answered) * 100) : 0;
  const grid = g.grid;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .tile{border:1px solid #292524;border-radius:14px;background:#1c1917;cursor:pointer;width:100%;aspect-ratio:1/1;padding:0;display:flex;align-items:center;justify-content:center;touch-action:manipulation;user-select:none;-webkit-user-select:none;transition:transform .08s ease,background .12s ease}
        .tile:active{transform:scale(.94)}
        .tile.wrong{background:#450a0a}
        button:focus-visible, a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
        .tile:focus-visible{outline:3px solid #fafaf9;outline-offset:2px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>
          ← Lobby
        </a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div
          style={{
            background: "#1c1917",
            border: "1px solid #44403c",
            borderRadius: 999,
            padding: "6px 12px",
            fontWeight: 800,
            color: "#fb923c",
            fontSize: 13.5,
          }}
        >
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🔍</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Odd One Out</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>
          Spot the one tile that&apos;s different and tap it. 60 seconds. 40 score = 1 token.
        </p>
      </div>

      {!mounted && (
        <div
          role="status"
          style={{
            background: "#1c1917",
            border: "1px solid #292524",
            borderRadius: 18,
            padding: 28,
            marginTop: 20,
            textAlign: "center",
            color: "#d6d3d1",
            fontWeight: 700,
          }}
        >
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div
          style={{
            background: "#1c1917",
            border: "1px solid #292524",
            borderRadius: 18,
            padding: 20,
            marginTop: 20,
            textAlign: "center",
          }}
        >
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Every grid hides <b style={{ color: "#fafaf9" }}>one different tile</b> — a
            different size, a hollow twin, a brighter or dimmer shade, or a turned shape.
            Correct tap: <b style={{ color: "#fafaf9" }}>+100</b>. Wrong tap:{" "}
            <b style={{ color: "#fafaf9" }}>−50</b> — finish below zero and the round
            earns nothing. The grid grows from 3×3 to 6×6 and the odd one gets
            harder to spot as your finds pile up.
          </p>
          {best > 0 && (
            <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>
              Your best: {best}
            </div>
          )}
          <button
            onClick={start}
            aria-label="Start round"
            style={{
              background: "#f97316",
              color: "#1c0a00",
              border: "none",
              fontWeight: 900,
              fontSize: 18,
              padding: "14px 42px",
              borderRadius: 12,
              cursor: "pointer",
            }}
          >
            ▶ Start round
          </button>
          {!signedIn && (
            <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>
              Playing as guest —{" "}
              <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>
                sign in
              </a>{" "}
              to bank points from your scores.
            </p>
          )}
        </div>
      )}

      {mounted && phase === "playing" && grid && (
        <div style={{ marginTop: 20, maxWidth: 520, marginLeft: "auto", marginRight: "auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 15 }}>
            <span>⏱ {timeLeft.toFixed(0)}s</span>
            <span style={{ color: g.score < 0 ? "#f87171" : "#fb923c" }}>Score {g.score}</span>
            <span>{g.streak >= 2 ? `🔥×${g.streak}` : `Streak ${g.streak}`}</span>
          </div>
          <div
            style={{
              height: 8,
              background: "#292524",
              borderRadius: 99,
              marginTop: 8,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${(timeLeft / ROUND_SECONDS) * 100}%`,
                background: "#f97316",
                transition: "width .1s linear",
              }}
            />
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: 12,
              fontSize: 14,
              fontWeight: 700,
              color: "#d6d3d1",
            }}
          >
            <span>
              Finds <b style={{ color: "#fafaf9" }}>{g.finds}</b> · Grid{" "}
              <b style={{ color: "#fafaf9" }}>
                {grid.size}×{grid.size}
              </b>
            </span>
            {/* Feedback is glyph + text, never colour alone. Fixed height — no layout shift. */}
            <span
              aria-live="polite"
              style={{
                height: 20,
                fontWeight: 900,
                color: g.flash === "good" ? "#4ade80" : g.flash === "bad" ? "#f87171" : "transparent",
              }}
            >
              {g.flash === "good" ? "✓ Found it +100" : g.flash === "bad" ? "✗ Not that one −50" : ""}
            </span>
          </div>

          <div
            role="group"
            aria-label={`Odd one out grid, ${grid.size} by ${grid.size}. Find the different tile.`}
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${grid.size}, 1fr)`,
              gap: grid.size >= 6 ? 6 : 9,
              marginTop: 12,
              background:
                g.flash === "good" ? "#14532d33" : g.flash === "bad" ? "#450a0a33" : "transparent",
              borderRadius: 18,
              padding: 4,
              transition: "background .15s",
            }}
          >
            {Array.from({ length: grid.size * grid.size }, (_, i) => {
              const isOdd = i === grid.oddIndex;
              const glyph = isOdd ? grid.oddGlyph : grid.glyph;
              const scale = isOdd ? grid.oddScale : 1;
              const brightness = isOdd ? grid.oddBrightness : 1;
              const rotate = isOdd ? grid.oddRotate : 0;
              // Base glyph size shrinks as the grid grows, so tiles stay
              // tappable and uncrowded on low-end phones.
              const basePx = grid.size <= 3 ? 44 : grid.size === 4 ? 38 : grid.size === 5 ? 32 : 27;
              return (
                <button
                  key={`${g.finds}-${i}`}
                  type="button"
                  className={`tile${g.wrongIndex === i ? " wrong" : ""}`}
                  onClick={() => tap(i)}
                  aria-label={`Tile row ${Math.floor(i / grid.size) + 1}, column ${(i % grid.size) + 1}`}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      fontSize: basePx,
                      lineHeight: 1,
                      color: grid.colorHex,
                      display: "inline-block",
                      transform: `scale(${scale}) rotate(${rotate}deg)`,
                      filter: `brightness(${brightness})`,
                      textShadow: "0 2px 8px rgba(0,0,0,.35)",
                    }}
                  >
                    {glyph}
                  </span>
                </button>
              );
            })}
          </div>
          <p style={{ color: "#a8a29e", fontSize: 13, textAlign: "center", margin: "12px 0 0" }}>
            One tile is different — size, fill, brightness or direction. Tap it.
          </p>
        </div>
      )}

      {mounted && phase === "done" && (
        <div
          style={{
            background: "#1c1917",
            border: "1px solid #292524",
            borderRadius: 18,
            padding: 22,
            marginTop: 20,
            textAlign: "center",
          }}
        >
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: g.score < 0 ? "#f87171" : "#fb923c" }}>
            {g.score}
          </div>
          <div
            style={{
              display: "flex",
              justifyContent: "center",
              gap: 22,
              color: "#d6d3d1",
              fontSize: 14.5,
              flexWrap: "wrap",
            }}
          >
            <span>
              Finds <b style={{ color: "#fafaf9" }}>{g.finds}</b>
            </span>
            <span>
              Accuracy <b style={{ color: "#fafaf9" }}>{accuracy}%</b>
            </span>
            <span>
              Best streak <b style={{ color: "#fafaf9" }}>×{g.bestStreak}</b>
            </span>
            <span>
              Best <b style={{ color: "#fafaf9" }}>{best}</b>
            </span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && (
              <>
                <span style={{ color: "#4ade80", fontWeight: 800 }}>
                  ✓ +{save.tokens} tokens earned
                </span>
                <div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>
                  Tokens convert to points automatically once approved
                </div>
              </>
            )}
            {save.status === "guest" && (
              <span style={{ color: "#facc15" }}>
                You played as a guest, so this score wasn&apos;t banked.{" "}
                <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>
                  Sign in
                </a>{" "}
                to earn points.
              </span>
            )}
            {save.status === "error" && (
              <span style={{ color: "#f87171" }}>{save.message}</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button
              onClick={start}
              aria-label="Play again"
              style={{
                background: "#f97316",
                color: "#1c0a00",
                border: "none",
                fontWeight: 900,
                padding: "12px 26px",
                borderRadius: 11,
                cursor: "pointer",
              }}
            >
              Play again
            </button>
            <a
              href="/tournament"
              aria-label="Go to tournament"
              style={{
                background: "#292524",
                color: "#fafaf9",
                fontWeight: 800,
                padding: "12px 22px",
                borderRadius: 11,
                textDecoration: "none",
              }}
            >
              Tournament
            </a>
            <ShareScore game="Odd One Out" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="odd_one_out" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
