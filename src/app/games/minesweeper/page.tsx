"use client";

import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Minesweeper — Part 12. Classic 9×9 board, 10 mines.
// Board is generated AFTER the first tap so the first tap is never a mine.
// Scoring: +10 per safe cell revealed, +500 bonus for clearing every safe
// cell. Hitting a mine ends the run — the score earned so far stands.
// Timer counts up from the first tap; a run auto-ends at 300 seconds.
// The page sends ONLY the final score to the server; the server decides
// the tokens (15 score = 1 token, src/lib/games.ts tokenDivisor). Tokens
// convert to points automatically once approved (backend approvalCapacity).

const SIZE = 9;
const CELLS = SIZE * SIZE;
const MINES = 10;
const SAFE = CELLS - MINES; // 71
const MAX_SECONDS = 300;
const BEST_KEY = "blaze_best_minesweeper";

const NUM_COLORS: Record<number, string> = {
  1: "#60a5fa",
  2: "#4ade80",
  3: "#f87171",
  4: "#a78bfa",
  5: "#fb923c",
  6: "#2dd4bf",
  7: "#facc15",
  8: "#e7e5e4",
};

type Phase = "intro" | "playing" | "done";
type Mode = "reveal" | "flag";
type Outcome = "win" | "boom" | "timeout" | null;

interface Cell {
  mine: boolean;
  revealed: boolean;
  flagged: boolean;
  count: number;
}

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

function emptyBoard(): Cell[] {
  return Array.from({ length: CELLS }, () => ({ mine: false, revealed: false, flagged: false, count: 0 }));
}

function neighbours(idx: number): number[] {
  const r = Math.floor(idx / SIZE), c = idx % SIZE;
  const out: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < SIZE && nc >= 0 && nc < SIZE) out.push(nr * SIZE + nc);
    }
  }
  return out;
}

function generateBoard(firstIdx: number): Cell[] {
  const board = emptyBoard();
  const placed = new Set<number>();
  while (placed.size < MINES) {
    const i = Math.floor(Math.random() * CELLS);
    if (i === firstIdx || placed.has(i)) continue;
    placed.add(i);
  }
  placed.forEach((i) => { board[i].mine = true; });
  for (let i = 0; i < CELLS; i++) {
    if (board[i].mine) continue;
    board[i].count = neighbours(i).filter((n) => board[n].mine).length;
  }
  return board;
}

// Server save errors are written for logs, not players — translate the
// known ones into plain, human copy for the result screen. Session errors
// (Security Review C4) are matched by their code first: the player just
// needs to know the round didn't bank and the next one starts clean.
function friendlySaveError(raw: string, code?: string): string {
  const key = (code ?? "").toUpperCase();
  if (key.startsWith("SESSION_")) return "That round couldn't be verified, so this score couldn't be banked. Your next round starts fresh and will count as normal.";
  if (key === "SCORE_TOO_FAST") return "That round was too quick to count — play a full round and your score will bank as normal.";
  if (key === "SCORE_IMPLAUSIBLE") return "That score couldn't be verified — play again and the next one will count.";
  if (/too fast/i.test(raw)) return "That round was too quick to count — play a full round and your score will bank as normal.";
  if (/not signed in/i.test(raw)) return "You're not signed in, so this score couldn't be banked.";
  if (/out of range/i.test(raw)) return "That score couldn't be verified — play again and the next one will count.";
  if (/flagged/i.test(raw)) return "This account is under review, so scores can't be banked right now.";
  return "Something went wrong on our side while saving — your score is shown above, and your next game will bank as normal.";
}

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

export default function MinesweeperPage() {
  const [mounted, setMounted] = useState(false);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [board, setBoard] = useState<Cell[]>(() => emptyBoard());
  const [mode, setMode] = useState<Mode>("reveal");
  const [score, setScore] = useState(0);
  const [revealedCount, setRevealedCount] = useState(0);
  const [flags, setFlags] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [explodedIdx, setExplodedIdx] = useState(-1);

  const startedRef = useRef(false);
  const startedAtRef = useRef(0);
  const boardRef = useRef<Cell[]>(board);
  const scoreRef = useRef(0);
  const revealedRef = useRef(0);
  const phaseRef = useRef<Phase>("intro");
  const submitted = useRef(false);
  // Game session (Security Review C4): one session per round, opened when
  // the round starts, consumed by the round's single submit — never reused.
  const sessionIdRef = useRef<string | null>(null);
  const sessionPromiseRef = useRef<Promise<void> | null>(null);
  const submitPromiseRef = useRef<Promise<void> | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);

  boardRef.current = board;
  phaseRef.current = phase;

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem(BEST_KEY) ?? 0));
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
  }, []);

  // Timer — counts up from first tap, auto-ends at 300s
  useEffect(() => {
    if (phase !== "playing") return;
    const t = setInterval(() => {
      if (!startedRef.current) return;
      const s = Math.floor((Date.now() - startedAtRef.current) / 1000);
      setElapsed(Math.min(s, MAX_SECONDS));
      if (s >= MAX_SECONDS) {
        clearInterval(t);
        void finish("timeout", boardRef.current, scoreRef.current);
      }
    }, 250);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Open this round's game session (signed-in players only — guests never
  // submit). Sessions must not overlap: wait for any in-flight submit from
  // the previous round to settle before asking for a new session.
  async function beginSession() {
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionIdRef.current = null; return; }
    if (submitPromiseRef.current) {
      try { await submitPromiseRef.current; } catch { /* settled either way */ }
    }
    try {
      const r = await fetch("/api/games/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "minesweeper" }),
      });
      const d = await r.json().catch(() => ({}));
      sessionIdRef.current = r.ok && d.sessionId ? String(d.sessionId) : null;
    } catch {
      sessionIdRef.current = null;
    }
  }

  function start() {
    sessionIdRef.current = null;
    sessionPromiseRef.current = beginSession();
    setBoard(emptyBoard());
    boardRef.current = emptyBoard();
    setMode("reveal");
    setScore(0); scoreRef.current = 0;
    setRevealedCount(0); revealedRef.current = 0;
    setFlags(0);
    setElapsed(0);
    setOutcome(null);
    setExplodedIdx(-1);
    startedRef.current = false;
    submitted.current = false;
    setSave({ status: "idle" });
    setPhase("playing");
  }

  function toggleFlag(idx: number, base: Cell[]): Cell[] | null {
    const cell = base[idx];
    if (cell.revealed) return null;
    const next = base.map((c, i) => (i === idx ? { ...c, flagged: !c.flagged } : c));
    setFlags(next.filter((c) => c.flagged).length);
    return next;
  }

  function reveal(idx: number, base: Cell[]): { next: Cell[]; newly: number; hitMine: boolean } {
    const next = base.map((c) => ({ ...c }));
    if (next[idx].mine) {
      next[idx].revealed = true;
      return { next, newly: 0, hitMine: true };
    }
    let newly = 0;
    const stack = [idx];
    const seen = new Set<number>();
    while (stack.length) {
      const i = stack.pop()!;
      if (seen.has(i)) continue;
      seen.add(i);
      const cell = next[i];
      if (cell.revealed || cell.flagged || cell.mine) continue;
      cell.revealed = true;
      newly++;
      if (cell.count === 0) {
        for (const n of neighbours(i)) if (!seen.has(n)) stack.push(n);
      }
    }
    return { next, newly, hitMine: false };
  }

  function handleCell(idx: number, forceFlag = false) {
    if (phaseRef.current !== "playing") return;
    let base = boardRef.current;

    // First tap: generate the board so this tap is never a mine, start timer
    if (!startedRef.current) {
      // If the very first action is a flag, don't generate/start yet
      if (forceFlag || mode === "flag") {
        const flagged = toggleFlag(idx, base);
        if (flagged) { setBoard(flagged); boardRef.current = flagged; }
        return;
      }
      // Preserve any flags placed before the first reveal — generating the
      // board must not silently wipe them or desync the mines-left counter.
      const preFlags = new Set(base.map((c, i) => (c.flagged ? i : -1)).filter((i) => i >= 0));
      base = generateBoard(idx);
      if (preFlags.size) base = base.map((c, i) => (preFlags.has(i) ? { ...c, flagged: true } : c));
      startedRef.current = true;
      startedAtRef.current = Date.now();
      setElapsed(0);
    }

    if (forceFlag || mode === "flag") {
      const flagged = toggleFlag(idx, base);
      if (flagged) { setBoard(flagged); boardRef.current = flagged; }
      return;
    }

    const cell = base[idx];
    if (cell.revealed || cell.flagged) { setBoard(base); boardRef.current = base; return; }

    const { next, newly, hitMine } = reveal(idx, base);

    if (hitMine) {
      // Show the exploded board: reveal every mine
      const shown = next.map((c) => (c.mine ? { ...c, revealed: true } : c));
      setBoard(shown); boardRef.current = shown;
      setExplodedIdx(idx);
      void finish("boom", shown, scoreRef.current);
      return;
    }

    const newRevealed = revealedRef.current + newly;
    let newScore = scoreRef.current + newly * 10;
    revealedRef.current = newRevealed;
    setRevealedCount(newRevealed);

    if (newRevealed >= SAFE) {
      newScore += 500;
      scoreRef.current = newScore;
      setScore(newScore);
      setBoard(next); boardRef.current = next;
      void finish("win", next, newScore);
      return;
    }

    scoreRef.current = newScore;
    setScore(newScore);
    setBoard(next); boardRef.current = next;
  }

  async function finish(out: Outcome, finalBoard: Cell[], finalScore: number) {
    if (submitted.current) return;
    submitted.current = true;
    setOutcome(out);
    setPhase("done");
    // Keep final elapsed accurate for non-timeout endings
    if (startedRef.current && out !== "timeout") {
      setElapsed(Math.min(MAX_SECONDS, Math.floor((Date.now() - startedAtRef.current) / 1000)));
    }
    if (out === "timeout") setElapsed(MAX_SECONDS);
    void finalBoard;

    if (finalScore > best) {
      setBest(finalScore);
      localStorage.setItem(BEST_KEY, String(finalScore));
    }
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // The submit carries this round's sessionId. The FIRST well-formed
    // submit consumes the session, accepted or not — so the id is cleared
    // before the request fires and is never retried or reused.
    const run = (async () => {
      try {
        if (sessionPromiseRef.current) {
          try { await sessionPromiseRef.current; } catch { /* settled either way */ }
        }
        const sid = sessionIdRef.current;
        sessionIdRef.current = null;
        sessionPromiseRef.current = null;
        const r = await fetch("/api/games/submit-score", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "minesweeper", score: finalScore, ...(sid ? { sessionId: sid } : {}) }),
        });
        const d = await r.json();
        if (!r.ok) {
          const err = new Error(d.error ?? "Could not save") as Error & { code?: string };
          err.code = typeof d.code === "string" ? d.code : undefined;
          throw err;
        }
        setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
        if (d.totals) setBalance(d.totals.available + d.totals.pending);
      } catch (e) {
        const code = (e as { code?: string })?.code;
        setSave({ status: "error", message: friendlySaveError(e instanceof Error ? e.message : "", code) });
      }
    })();
    submitPromiseRef.current = run;
  }

  function onPointerDown(idx: number, e: React.PointerEvent) {
    if (e.button !== 0) return;
    longPressed.current = false;
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = setTimeout(() => {
      longPressed.current = true;
      handleCell(idx, true);
    }, 450);
  }
  function onPointerUp() {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  }
  function onClickCell(idx: number) {
    if (longPressed.current) { longPressed.current = false; return; }
    handleCell(idx, false);
  }

  const minesLeft = MINES - flags;
  const showBoard = phase === "playing" || phase === "done";

  if (!mounted) {
    return (
      <main className="shell">
        <style>{`
          .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
          @media (min-width:900px){ .shell{width:min(720px,94vw)} }
          @media (max-width:480px){ .shell{width:96vw} }
          .shell button:focus-visible,.shell a:focus-visible{outline:3px solid #facc15;outline-offset:2px}
        `}</style>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <a href="/account" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
          <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>🪙 —</div>
        </div>
        <div role="status" aria-live="polite" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          <div style={{ fontSize: 40 }} aria-hidden="true">💣</div>
          Loading game…
        </div>
      </main>
    );
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .board{display:grid;grid-template-columns:repeat(9,1fr);gap:4px;touch-action:manipulation}
        @media (max-width:480px){ .shell{width:96vw} .board{gap:3px} }
        .cell{aspect-ratio:1/1;border:none;border-radius:7px;font-weight:900;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;line-height:1}
        .cell.hidden{background:#44403c;box-shadow:inset 0 -3px 0 #292524}
        .cell.hidden:active{transform:scale(.94)}
        .cell.open{background:#1c1917;cursor:default}
        .cell.mine{background:#7f1d1d}
        .cell.boom{background:#dc2626;box-shadow:inset 0 0 0 3px #fff}
        .mode-btn{flex:1;border-radius:11px;padding:11px 0;font-weight:900;font-size:15px;cursor:pointer;border:1px solid #44403c}
        .shell button:focus-visible,.shell a:focus-visible{outline:3px solid #facc15;outline-offset:2px}
        .cell:focus-visible{outline:3px solid #facc15;outline-offset:1px;z-index:1}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
          {balance === null ? "🪙 —" : `🪙 ${balance} pts`}
        </div>
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>💣</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Minesweeper</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Clear the 9×9 board without hitting a mine. 10 mines hidden. 15 score = 1 token.</p>
      </div>

      {phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Tap a cell to reveal it — your first tap is always safe. Numbers tell you how many mines touch that cell.
            Every safe cell: <b style={{ color: "#fafaf9" }}>+10</b>. Clear every safe cell for a <b style={{ color: "#fafaf9" }}>+500 bonus</b>.
            Hit a mine and the run ends — the score you earned stands. Use Flag mode (or long-press / right-click) to mark mines. You have 5 minutes.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button type="button" aria-label="Start game" onClick={start} style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {showBoard && (
        <div style={{ marginTop: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 15 }}>
            <span aria-label={`${minesLeft} mines remaining`}>💣 {minesLeft}</span>
            <span aria-label={`Score ${score}`} style={{ color: "#fb923c" }}>Score {score}</span>
            <span aria-label={`Time elapsed ${fmtTime(elapsed)}`}>⏱ {fmtTime(elapsed)}</span>
          </div>
          <div style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.max(0, (1 - elapsed / MAX_SECONDS)) * 100}%`, background: "#f97316", transition: "width .25s linear" }} />
          </div>

          {phase === "playing" && (
            <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
              <button type="button" className="mode-btn" aria-label="Reveal mode — tap a cell to reveal it" aria-pressed={mode === "reveal"} onClick={() => setMode("reveal")} style={{ background: mode === "reveal" ? "#f97316" : "#1c1917", color: mode === "reveal" ? "#1c0a00" : "#fafaf9" }}>👆 Reveal</button>
              <button type="button" className="mode-btn" aria-label="Flag mode — tap a cell to flag or unflag it" aria-pressed={mode === "flag"} onClick={() => setMode("flag")} style={{ background: mode === "flag" ? "#f97316" : "#1c1917", color: mode === "flag" ? "#1c0a00" : "#fafaf9" }}>🚩 Flag</button>
            </div>
          )}

          <div className="board" role="group" aria-label="Minesweeper board, 9 by 9 grid, 10 mines hidden" style={{ marginTop: 14 }} onContextMenu={(e) => e.preventDefault()}>
            {board.map((cell, idx) => {
              const isBoom = idx === explodedIdx;
              const row = Math.floor(idx / SIZE) + 1;
              const col = (idx % SIZE) + 1;
              let cls = "cell hidden";
              let content: React.ReactNode = "";
              let fontSize = "clamp(13px,4.2vw,20px)";
              let stateLabel = "covered";
              if (cell.revealed && cell.mine) {
                cls = isBoom ? "cell open mine boom" : "cell open mine";
                content = "💣";
                stateLabel = isBoom ? "revealed, mine — this mine ended the run" : "revealed, mine";
              } else if (cell.revealed) {
                cls = "cell open";
                content = cell.count > 0 ? <span style={{ color: NUM_COLORS[cell.count] }}>{cell.count}</span> : "";
                stateLabel = cell.count > 0
                  ? `revealed, ${cell.count} neighbouring mine${cell.count === 1 ? "" : "s"}`
                  : "revealed, no neighbouring mines";
              } else if (cell.flagged) {
                content = "🚩";
                stateLabel = "flagged, covered";
              }
              return (
                <button
                  key={idx}
                  type="button"
                  aria-label={`Row ${row}, column ${col}, ${stateLabel}`}
                  className={cls}
                  style={{ fontSize }}
                  disabled={phase !== "playing"}
                  onClick={() => onClickCell(idx)}
                  onContextMenu={(e) => { e.preventDefault(); if (phase === "playing") handleCell(idx, true); }}
                  onPointerDown={(e) => onPointerDown(idx, e)}
                  onPointerUp={onPointerUp}
                  onPointerLeave={onPointerUp}
                  onPointerCancel={onPointerUp}
                >
                  {content}
                </button>
              );
            })}
          </div>
          {phase === "playing" && (
            <p style={{ color: "#a8a29e", fontSize: 13, textAlign: "center", marginTop: 10 }}>
              {mode === "flag" ? "Flag mode: tap a cell to flag / unflag it." : "Tap to reveal. Long-press or right-click to flag."} Cells revealed: {revealedCount}/{SAFE}
            </p>
          )}
        </div>
      )}

      {phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 30 }}>{outcome === "win" ? "🏆" : outcome === "boom" ? "💥" : "⏰"}</div>
          <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>
            {outcome === "win" ? "Board cleared!" : outcome === "boom" ? "Boom — you hit a mine" : "Time's up"}
          </div>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700, marginTop: 10 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Cells revealed <b style={{ color: "#fafaf9" }}>{revealedCount}/{SAFE}</b></span>
            <span>Time <b style={{ color: "#fafaf9" }}>{fmtTime(elapsed)}</b></span>
            <span>Outcome <b style={{ color: "#fafaf9" }}>{outcome === "win" ? "Win" : outcome === "boom" ? "Boom" : "Time up"}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}><a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in to bank your tokens</a></span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>{save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", alignItems: "center", flexWrap: "wrap", marginTop: 18 }}>
            <button type="button" aria-label="Play again — restart game" onClick={start} style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Minesweeper" score={score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="minesweeper" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
