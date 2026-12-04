"use client";

import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Snake — classic grid snake. Eat the apple (+100), grow, speed creeps up.
// Hitting a wall or yourself ends the round. No round timer — a round
// lasts until death. The page sends ONLY the final score; the server
// decides the tokens (30 score = 1 token, see src/lib/games.ts).

const GRID = 17;
const CELL = 24;
const W = GRID * CELL;
const H = GRID * CELL;
const BEST_KEY = "blaze_best_snake";

const DIRS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
} as const;
type DirName = keyof typeof DIRS;

type Phase = "intro" | "playing" | "paused" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

function speedMs(apples: number): number {
  // Starts relaxed, creeps up with every apple, floors at a fast but fair pace.
  return Math.max(70, 165 - apples * 4);
}

function fmtTime(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function SnakePage() {
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [hud, setHud] = useState({ score: 0, apples: 0, seconds: 0, length: 3 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const submitted = useRef(false);
  // Game session (Security Review C4): a round's score only banks against
  // a server-issued play session. The id is created when the round starts,
  // sent once with the submit (the first well-formed submit consumes it,
  // accepted or not — it is never retried or reused), and discarded on any
  // session error so the next round always starts clean.
  const sessionRef = useRef<{ id: string | null; promise: Promise<string | null> | null }>({ id: null, promise: null });
  const sessionGen = useRef(0);
  const phaseRef = useRef<Phase>("intro");
  phaseRef.current = phase;
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const G = useRef({
    snake: [] as Array<{ x: number; y: number }>,
    dir: "right" as DirName,
    queue: [] as DirName[],
    apple: { x: 12, y: 8 },
    score: 0,
    apples: 0,
    startedAt: 0,
    elapsedBeforePause: 0,
    pausedAt: 0,
    lastTick: 0,
    lastTs: 0,
    deadFlash: 0,
  });

  function placeApple() {
    const g = G.current;
    const occupied = new Set(g.snake.map((s) => `${s.x},${s.y}`));
    const free: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (!occupied.has(`${x},${y}`)) free.push({ x, y });
      }
    }
    if (free.length === 0) return;
    g.apple = free[Math.floor(Math.random() * free.length)];
  }

  function syncHud() {
    const g = G.current;
    const seconds =
      phaseRef.current === "playing"
        ? Math.floor((performance.now() - g.startedAt) / 1000)
        : phaseRef.current === "paused"
          ? Math.floor(g.elapsedBeforePause / 1000)
          : Math.floor(g.elapsedBeforePause / 1000);
    setHud((h) =>
      h.score === g.score && h.apples === g.apples && h.seconds === seconds && h.length === g.snake.length
        ? h
        : { score: g.score, apples: g.apples, seconds, length: g.snake.length },
    );
  }

  function beginSession(token: string) {
    // Always discard any previous round's id first — sessions never overlap.
    const gen = ++sessionGen.current;
    sessionRef.current = { id: null, promise: null };
    const p = (async (): Promise<string | null> => {
      try {
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "snake" }),
        });
        if (!r.ok) return null; // e.g. SESSION_OVERLAP — discard; this round just doesn't bank, the next starts clean.
        const d = await r.json().catch(() => ({}));
        const id = typeof d.sessionId === "string" ? d.sessionId : null;
        // Only store the id if no newer round has superseded this request.
        if (sessionGen.current === gen) sessionRef.current.id = id;
        return id;
      } catch {
        return null;
      }
    })();
    sessionRef.current.promise = p;
  }

  function start() {
    const g = G.current;
    g.snake = [
      { x: 8, y: 8 },
      { x: 7, y: 8 },
      { x: 6, y: 8 },
    ];
    g.dir = "right";
    g.queue = [];
    g.score = 0;
    g.apples = 0;
    g.startedAt = performance.now();
    g.elapsedBeforePause = 0;
    g.pausedAt = 0;
    g.lastTick = performance.now();
    g.deadFlash = 0;
    placeApple();
    submitted.current = false;
    setSave({ status: "idle" });
    syncHud();
    setPhase("playing");
    // Open this round's play session (signed-in players only — guests
    // never submit a score, so they never need one).
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") : null;
    if (token) beginSession(token);
    else sessionRef.current = { id: null, promise: null };
  }

  function pauseGame() {
    if (phaseRef.current !== "playing") return;
    const g = G.current;
    g.elapsedBeforePause = performance.now() - g.startedAt;
    g.pausedAt = performance.now();
    setPhase("paused");
    syncHud();
  }

  function resumeGame() {
    if (phaseRef.current !== "paused") return;
    const g = G.current;
    // Shift the start clock forward by the paused duration so round time
    // and tick timing don't jump.
    const pausedFor = performance.now() - g.pausedAt;
    g.startedAt += pausedFor;
    g.lastTick = performance.now();
    setPhase("playing");
  }

  function queueDir(dir: DirName) {
    if (phaseRef.current !== "playing") return;
    const g = G.current;
    // Compare against the last queued direction (or current dir) so a
    // fast double-turn can't smuggle in a 180° reversal, and ignore any
    // 180° reversal outright — it would be instant self-collision.
    const last = g.queue.length ? g.queue[g.queue.length - 1] : g.dir;
    if (dir === last) return;
    const d = DIRS[dir];
    const l = DIRS[last];
    if (d.x === -l.x && d.y === -l.y) return;
    if (g.queue.length < 3) g.queue.push(dir);
  }

  function step() {
    const g = G.current;
    if (g.queue.length) {
      const next = g.queue.shift()!;
      const d = DIRS[next];
      const c = DIRS[g.dir];
      // Final guard at move time: never reverse into yourself.
      if (!(d.x === -c.x && d.y === -c.y)) g.dir = next;
    }
    const head = g.snake[0];
    const d = DIRS[g.dir];
    const nx = head.x + d.x;
    const ny = head.y + d.y;

    // Wall collision ends the round.
    if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) {
      void finish();
      return;
    }
    const eating = nx === g.apple.x && ny === g.apple.y;
    // Self collision: when not eating, the tail cell vacates this tick,
    // so it doesn't count; when eating, the whole body counts.
    const bodyToCheck = eating ? g.snake : g.snake.slice(0, -1);
    if (bodyToCheck.some((s) => s.x === nx && s.y === ny)) {
      void finish();
      return;
    }

    g.snake.unshift({ x: nx, y: ny });
    if (eating) {
      g.score += 100;
      g.apples++;
      placeApple();
    } else {
      g.snake.pop();
    }
    syncHud();
  }

  async function finish() {
    const g = G.current;
    if (phaseRef.current === "done") return;
    g.elapsedBeforePause =
      phaseRef.current === "paused" ? g.elapsedBeforePause : performance.now() - g.startedAt;
    g.deadFlash = performance.now();
    draw(performance.now());
    setPhase("done");
    syncHud();
    if (g.score > best) {
      setBest(g.score);
      try { localStorage.setItem(BEST_KEY, String(g.score)); } catch {}
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") : null;
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // The round can end before the start-of-round session request returns
    // (a very fast wall hit) — wait for it so this submit carries the id.
    let sid = sessionRef.current.id;
    if (sessionRef.current.promise) {
      sid = await sessionRef.current.promise;
    }
    // This submit consumes the session whatever happens next — clear the
    // id now so it can never be retried or reused by a later round.
    sessionRef.current = { id: null, promise: null };
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "snake", score: g.score, ...(sid ? { sessionId: sid } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        // Human copy only — never surface raw server error strings/codes.
        const code = typeof d.error === "string" ? d.error : typeof d.code === "string" ? d.code : "";
        const friendly = code.includes("SESSION_")
          ? "That round couldn't be banked — its play session wasn't valid any more. Your next round starts fresh and will count as normal."
          : r.status === 429
            ? "That round came a little too soon after your last one to count. Wait a few seconds, play another round, and it will bank as normal."
            : r.status === 401
              ? "Your sign-in has expired. Sign in again, then play a round to bank your score."
              : r.status === 403
                ? "This account can't bank scores right now. If you think that's a mistake, get in touch via the Contact page."
                : "We couldn't save that score. Check your connection and play again — your next round will try again.";
        throw new Error(friendly);
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      setSave({
        status: "error",
        message: e instanceof Error && e.message.length > 0 && !e.message.includes("fetch")
          ? e.message
          : "We couldn't save that score. Check your connection and play again — your next round will try again.",
      });
    }
  }

  /* ---------------- drawing ---------------- */
  function draw(now: number) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const g = G.current;

    // Board — subtle checkerboard on a dark base.
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#14532d" : "#166534";
        ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
      }
    }
    // Very light inner vignette grid lines are skipped for data/perf simplicity.

    // Apple — bright red with leaf + highlight, gentle pulse.
    {
      const cx = g.apple.x * CELL + CELL / 2;
      const cy = g.apple.y * CELL + CELL / 2;
      const pulse = phaseRef.current === "playing" ? Math.sin(now / 220) * 1.1 : 0;
      const r = 8.5 + pulse * 0.4;
      ctx.beginPath();
      ctx.arc(cx, cy + 1.5, r, 0, Math.PI * 2);
      ctx.fillStyle = "#ef4444";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx - 3, cy - 1.5, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#fca5a5";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx + 3.5, cy - 9, 4.5, 2.4, -0.5, 0, Math.PI * 2);
      ctx.fillStyle = "#4ade80";
      ctx.fill();
      ctx.fillStyle = "#92400e";
      ctx.fillRect(cx - 0.8, cy - 10.5, 1.8, 4);
    }

    // Snake — bright gradient body, Blaze-orange head with eyes facing travel.
    const dead = phaseRef.current === "done";
    for (let i = g.snake.length - 1; i >= 0; i--) {
      const seg = g.snake[i];
      const px = seg.x * CELL;
      const py = seg.y * CELL;
      const inset = i === 0 ? 1.5 : 2.5;
      const radius = i === 0 ? 7 : 6;
      ctx.beginPath();
      ctx.roundRect(px + inset, py + inset, CELL - inset * 2, CELL - inset * 2, radius);
      if (i === 0) {
        ctx.fillStyle = dead ? "#b91c1c" : "#f97316";
      } else {
        // Fade tail slightly for depth.
        const t = g.snake.length > 1 ? i / (g.snake.length - 1) : 0;
        ctx.fillStyle = dead ? "#78716c" : t < 0.5 ? "#22c55e" : "#16a34a";
      }
      ctx.fill();
      if (i === 0) {
        const cx = px + CELL / 2;
        const cy = py + CELL / 2;
        const d = DIRS[g.dir];
        // Eyes offset toward travel direction, pupils further that way.
        const ex = d.x * 3, ey = d.y * 3;
        const perpX = d.y, perpY = d.x;
        for (const s of [-1, 1]) {
          const eyeX = cx + perpX * s * 4.5 + ex;
          const eyeY = cy + perpY * s * 4.5 + ey;
          ctx.beginPath();
          ctx.arc(eyeX, eyeY, 3.1, 0, Math.PI * 2);
          ctx.fillStyle = "#fafaf9";
          ctx.fill();
          ctx.beginPath();
          ctx.arc(eyeX + d.x * 1.4, eyeY + d.y * 1.4, 1.6, 0, Math.PI * 2);
          ctx.fillStyle = "#1c0a00";
          ctx.fill();
        }
      }
    }

    if (phaseRef.current === "intro") {
      ctx.fillStyle = "rgba(12,10,9,.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = "900 25px system-ui, sans-serif";
      ctx.fillStyle = "#fafaf9";
      ctx.textAlign = "center";
      ctx.fillText("Eat the apples. Grow long.", W / 2, H / 2 - 10);
      ctx.font = "700 15px system-ui, sans-serif";
      ctx.fillStyle = "#d6d3d1";
      ctx.fillText("Don't hit a wall — or yourself.", W / 2, H / 2 + 18);
    }
    if (phaseRef.current === "paused") {
      ctx.fillStyle = "rgba(12,10,9,.62)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = "900 28px system-ui, sans-serif";
      ctx.fillStyle = "#facc15";
      ctx.textAlign = "center";
      ctx.fillText("Paused", W / 2, H / 2 + 4);
      ctx.font = "700 14px system-ui, sans-serif";
      ctx.fillStyle = "#d6d3d1";
      ctx.fillText("Tap Resume to keep going", W / 2, H / 2 + 28);
    }
  }

  /* ---------------- loop + setup ---------------- */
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
    // Initial board behind the intro overlay.
    const g = G.current;
    g.snake = [
      { x: 8, y: 8 },
      { x: 7, y: 8 },
      { x: 6, y: 8 },
    ];
    g.dir = "right";
    placeApple();

    let raf = 0;
    const loop = (ts: number) => {
      const gg = G.current;
      gg.lastTs = ts;
      if (phaseRef.current === "playing") {
        const interval = speedMs(gg.apples);
        if (ts - gg.lastTick >= interval) {
          // Advance one cell per interval; if the tab stalled, don't
          // fast-forward multiple cells into a wall unfairly — one step.
          gg.lastTick = ts;
          step();
        }
        // Keep the clock fresh (1s granularity via syncHud check).
        syncHud();
      }
      draw(ts);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pause automatically when the tab loses focus / is hidden.
  useEffect(() => {
    function onVis() {
      if (document.hidden) pauseGame();
    }
    function onBlur() {
      pauseGame();
    }
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard: arrows / WASD, prevent page scroll on game keys.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const map: Record<string, DirName> = {
        ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
        w: "up", s: "down", a: "left", d: "right",
        W: "up", S: "down", A: "left", D: "right",
      };
      const dir = map[e.key];
      if (dir) {
        e.preventDefault();
        if (phaseRef.current === "paused") return;
        queueDir(dir);
        return;
      }
      if (e.key === " " || e.key === "Enter") {
        if (phaseRef.current === "intro" || phaseRef.current === "done") {
          // Let the focused button handle it; don't hijack.
          return;
        }
        if (phaseRef.current === "playing" || phaseRef.current === "paused") {
          e.preventDefault();
          if (phaseRef.current === "playing") pauseGame();
          else resumeGame();
        }
      }
      if (e.key === "Escape" && phaseRef.current === "playing") pauseGame();
      if ((e.key === "p" || e.key === "P")) {
        if (phaseRef.current === "playing") pauseGame();
        else if (phaseRef.current === "paused") resumeGame();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Block scroll/overscroll on swipes over the board (non-passive).
  useEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    function prevent(e: TouchEvent) {
      if (phaseRef.current === "playing") e.preventDefault();
    }
    el.addEventListener("touchmove", prevent, { passive: false });
    return () => el.removeEventListener("touchmove", prevent);
  }, [mounted]);

  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchMove(e: React.TouchEvent) {
    // Steer mid-swipe: as soon as the finger crosses the threshold, turn
    // and re-anchor — players don't have to lift their finger (and lose a
    // beat) for every direction change.
    const startPos = touchStart.current;
    if (!startPos) return;
    const t = e.touches[0];
    const dx = t.clientX - startPos.x;
    const dy = t.clientY - startPos.y;
    if (Math.abs(dx) < 24 && Math.abs(dy) < 24) return;
    const dir: DirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
    queueDir(dir);
    touchStart.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const startPos = touchStart.current;
    touchStart.current = null;
    if (!startPos) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - startPos.x;
    const dy = t.clientY - startPos.y;
    if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;
    const dir: DirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
    queueDir(dir);
  }
  function onDPad(dir: DirName) {
    queueDir(dir);
  }

  const finalSeconds = hud.seconds;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .snake-canvas{width:100%;height:auto;display:block;border-radius:14px;border:1px solid #292524;touch-action:none;background:#14532d}
        .dpad-btn{background:#1c1917;border:1px solid #44403c;color:#fafaf9;border-radius:12px;font-size:19px;font-weight:900;padding:12px 0;cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:manipulation}
        .dpad-btn:active{background:#292524;transform:scale(.96)}
        .shell button:focus-visible,.shell a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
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
        <div style={{ fontSize: 40 }}>🐍</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Snake</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Eat the apple, grow longer, don&apos;t bite yourself. 30 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Every apple: <b style={{ color: "#fafaf9" }}>+100</b> and your snake grows — and gets a little faster.
            Hit a wall or yourself and the round ends. There&apos;s <b style={{ color: "#fafaf9" }}>no timer</b> — survive as long as you can.
            Steer with <b style={{ color: "#fafaf9" }}>swipe</b> or the <b style={{ color: "#fafaf9" }}>direction buttons</b> on mobile, or <b style={{ color: "#fafaf9" }}>arrow keys / WASD</b> on desktop.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && (phase === "playing" || phase === "paused" || phase === "done") && (
        <div aria-live="polite" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16, background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "10px 16px", fontWeight: 800, fontSize: 14.5, flexWrap: "wrap", gap: 8 }}>
          <span style={{ color: "#fb923c" }}>Score {hud.score}</span>
          <span>🍎 {hud.apples}</span>
          <span>⏱ {fmtTime(hud.seconds)}</span>
          <span>Length {hud.length}</span>
          {phase === "playing" && (
            <button type="button" onClick={pauseGame} aria-label="Pause game" style={{ background: "#292524", color: "#fafaf9", border: "1px solid #44403c", fontWeight: 800, padding: "6px 12px", borderRadius: 9, cursor: "pointer", fontSize: 13 }}>⏸ Pause</button>
          )}
          {phase === "paused" && (
            <button type="button" onClick={resumeGame} aria-label="Resume game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "6px 14px", borderRadius: 9, cursor: "pointer", fontSize: 13 }}>▶ Resume</button>
          )}
        </div>
      )}

      <div
        ref={boardRef}
        style={{ marginTop: 14, position: "relative", maxWidth: 480, marginLeft: "auto", marginRight: "auto" }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <canvas ref={canvasRef} width={W} height={H} className="snake-canvas" role="img" aria-label="Snake game board: steer the snake to eat apples and grow, without hitting a wall or yourself. Steer with swipe, arrow keys, WASD, or the direction buttons below." />
        {!mounted && (
          <div role="status" style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#14532d", borderRadius: 14, color: "#fafaf9", fontWeight: 800, fontSize: 16 }}>
            Loading game…
          </div>
        )}
      </div>

      {mounted && phase === "playing" && (
        <div role="group" aria-label="Direction controls" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, maxWidth: 240, margin: "14px auto 0" }}>
          <span />
          <button type="button" className="dpad-btn" aria-label="Up" onPointerDown={() => onDPad("up")}>↑</button>
          <span />
          <button type="button" className="dpad-btn" aria-label="Left" onPointerDown={() => onDPad("left")}>←</button>
          <button type="button" className="dpad-btn" aria-label="Down" onPointerDown={() => onDPad("down")}>↓</button>
          <button type="button" className="dpad-btn" aria-label="Right" onPointerDown={() => onDPad("right")}>→</button>
        </div>
      )}

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{hud.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Apples eaten <b style={{ color: "#fafaf9" }}>{hud.apples}</b></span>
            <span>Round time <b style={{ color: "#fafaf9" }}>{fmtTime(finalSeconds)}</b></span>
            <span>Length <b style={{ color: "#fafaf9" }}>{hud.length}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}>You played as a guest, so this score wasn&apos;t banked. <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to earn tokens.</span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>Score couldn&apos;t be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Snake" score={hud.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="snake" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
