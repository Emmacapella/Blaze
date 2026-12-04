"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Bubble Shooter — classic aim-and-shoot bubble matcher.
// Grid of coloured bubbles hangs from the top (hex-offset rows, 8 cols).
// Launcher at the bottom fires the current bubble; it bounces off the
// side walls and sticks to the grid or ceiling. 3+ of a colour pop (+10
// each); bubbles left floating drop (+20 each). 90 second round, a new
// row pushes in every 15 seconds. Game ends on time out or when the
// stack crosses the danger line. The page sends ONLY the final score;
// the server decides the tokens (10 score = 1 token).
//
// Game sessions (Security Review C4): when a signed-in round starts, the
// page POSTs /api/games/start and keeps the returned sessionId for that
// round only; the submit-score call carries it. The first submit consumes
// the session — it is never retried or reused; every new round starts a
// fresh session, and only after the previous round's submit has settled,
// so sessions never overlap.

const W = 400;
const H = 600;
const COLS = 8;
const R = 25; // bubble radius — diameter = W / COLS = 50
const ROW_H = Math.round(R * 1.74); // ~ hex row spacing (sqrt(3) * R ≈ 43)
const TOP = 6;
const DANGER_Y = H - 104;
const LAUNCHER_X = W / 2;
const LAUNCHER_Y = H - 38;
const ROUND_SECONDS = 90;
const ROW_INTERVAL = 15;
const START_ROWS = 5;
const MAX_ROWS = 14;
const FLY_SPEED = 560;

const BUBBLE_COLORS = [
  { name: "Red", hex: "#ef4444", dark: "#991b1b", light: "#fca5a5" },
  { name: "Blue", hex: "#38bdf8", dark: "#0369a1", light: "#bae6fd" },
  { name: "Green", hex: "#22c55e", dark: "#166534", light: "#bbf7d0" },
  { name: "Yellow", hex: "#facc15", dark: "#a16207", light: "#fef08a" },
  { name: "Purple", hex: "#a78bfa", dark: "#6d28d9", light: "#ddd6fe" },
];

const BEST_KEY = "blaze_best_bubble";

// Session errors come back from /api/games/start and /api/games/submit-score
// once enforcement is on. Players never see the raw codes — any of them
// means the round simply couldn't be banked and the next round starts clean.
const SESSION_ERROR_CODES = new Set(["SESSION_REQUIRED", "SESSION_INVALID", "SESSION_OVERLAP", "SESSION_EXPIRED"]);
const SESSION_ERROR_MESSAGE = "This round couldn't be banked — its play session wasn't valid any more. Your next round will start fresh.";

type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

type Cell = number; // -1 empty, else colour index

function colsForRow(row: number): number {
  return row % 2 === 0 ? COLS : COLS - 1;
}
function cellCenter(row: number, col: number): { x: number; y: number } {
  const x = R + col * R * 2 + (row % 2 === 1 ? R : 0);
  const y = TOP + R + row * ROW_H;
  return { x, y };
}
function neighborsOf(row: number, col: number): Array<[number, number]> {
  // Hex-offset neighbours depend on row parity.
  if (row % 2 === 0) {
    return [
      [row, col - 1], [row, col + 1],
      [row - 1, col - 1], [row - 1, col],
      [row + 1, col - 1], [row + 1, col],
    ];
  }
  return [
    [row, col - 1], [row, col + 1],
    [row - 1, col], [row - 1, col + 1],
    [row + 1, col], [row + 1, col + 1],
  ];
}
export default function BubbleShooterPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [starting, setStarting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const submitted = useRef(false);
  const sessionIdRef = useRef<string | null>(null);
  const submitInFlightRef = useRef<Promise<void> | null>(null);
  const rafId = useRef(0);
  const lastTs = useRef(0);
  const phaseRef = useRef<Phase>("intro");
  phaseRef.current = phase;

  const G = useRef({
    grid: [] as Cell[][], // grid[row][col]
    score: 0,
    popped: 0, // total bubbles removed (popped + dropped)
    poppedByMatch: 0,
    dropped: 0,
    bestChain: 0,
    shots: 0,
    current: 0,
    next: 0,
    aimAngle: 0, // radians from vertical, -1.25..1.25
    flying: null as null | { x: number; y: number; vx: number; vy: number; color: number },
    falling: [] as Array<{ x: number; y: number; vy: number; color: number; alpha: number }>,
    popping: [] as Array<{ x: number; y: number; color: number; t: number }>,
    endsAt: 0,
    now: 0,
    nextRowAt: 0,
    endReason: "" as "" | "time" | "danger",
    pointerDownAt: 0,
    pointerDownPos: null as null | { x: number; y: number },
  });

  /* ---------- helpers ---------- */
  function colorsInGrid(): number[] {
    const set = new Set<number>();
    for (const row of G.current.grid) for (const c of row) if (c >= 0) set.add(c);
    return set.size ? [...set] : BUBBLE_COLORS.map((_, i) => i);
  }
  function pickColor(): number {
    const avail = colorsInGrid();
    return avail[Math.floor(Math.random() * avail.length)];
  }
  function ensureRows(n: number) {
    const g = G.current;
    while (g.grid.length < n) g.grid.push(new Array(colsForRow(g.grid.length)).fill(-1));
  }
  function isOccupied(r: number, c: number): boolean {
    const g = G.current;
    return r >= 0 && r < g.grid.length && c >= 0 && c < (g.grid[r]?.length ?? 0) && g.grid[r][c] >= 0;
  }

  /* ---------- game flow ---------- */
  async function start() {
    if (starting) return;
    // Signed-in rounds run under a server game session: create it before
    // the round (and its timer) actually begins. If the previous round's
    // submit is still settling, wait for it first so sessions never
    // overlap. Guests hold no token and never submit, so they skip this.
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") : null;
    sessionIdRef.current = null;
    if (token) {
      setStarting(true);
      try {
        if (submitInFlightRef.current) await submitInFlightRef.current;
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "bubble_shooter" }),
        });
        const d = await r.json().catch(() => ({}));
        // Any failure (incl. SESSION_OVERLAP from a stuck earlier session)
        // leaves the round session-less rather than blocking play: the id
        // is discarded and the submit surfaces a friendly message if the
        // server won't bank the round.
        sessionIdRef.current = r.ok && typeof d.sessionId === "string" ? d.sessionId : null;
      } catch {
        sessionIdRef.current = null;
      } finally {
        setStarting(false);
      }
    }
    const g = G.current;
    g.grid = [];
    for (let r = 0; r < START_ROWS; r++) {
      const n = colsForRow(r);
      g.grid.push(Array.from({ length: n }, () => Math.floor(Math.random() * 5)));
    }
    ensureRows(MAX_ROWS);
    g.score = 0; g.popped = 0; g.poppedByMatch = 0; g.dropped = 0; g.bestChain = 0; g.shots = 0;
    g.flying = null; g.falling = []; g.popping = [];
    g.aimAngle = 0;
    g.current = pickColor();
    g.next = pickColor();
    g.endsAt = Date.now() + ROUND_SECONDS * 1000;
    g.now = Date.now();
    g.nextRowAt = g.now + ROW_INTERVAL * 1000;
    g.endReason = "";
    submitted.current = false;
    setSave({ status: "idle" });
    lastTs.current = 0;
    setPhase("playing");
    force();
  }

  function addRowFromTop() {
    const g = G.current;
    // Build a fresh row for index 0 and push everything down one row.
    // Colours come from what's already on the board so matches stay possible.
    const pool = colorsInGrid();
    const newRow: Cell[] = Array.from({ length: colsForRow(0) }, () => pool[Math.floor(Math.random() * pool.length)]);
    g.grid.unshift(newRow);
    // Row lengths must follow parity after the shift — rebuild each row's
    // length, preserving bubbles where the column still exists.
    for (let r = 0; r < g.grid.length; r++) {
      const want = colsForRow(r);
      const old = g.grid[r];
      const fixed: Cell[] = new Array(want).fill(-1);
      for (let c = 0; c < Math.min(want, old.length); c++) fixed[c] = old[c];
      g.grid[r] = fixed;
    }
    ensureRows(MAX_ROWS);
    if (checkDanger()) void finish("danger");
  }

  function checkDanger(): boolean {
    const g = G.current;
    for (let r = 0; r < g.grid.length; r++) {
      for (let c = 0; c < g.grid[r].length; c++) {
        if (g.grid[r][c] >= 0) {
          const { y } = cellCenter(r, c);
          if (y + R >= DANGER_Y) return true;
        }
      }
    }
    return false;
  }

  function swapBubbles() {
    const g = G.current;
    if (g.flying) return;
    const t = g.current; g.current = g.next; g.next = t;
    force();
  }

  function shoot() {
    const g = G.current;
    if (phaseRef.current !== "playing" || g.flying) return;
    const angle = g.aimAngle;
    g.flying = {
      x: LAUNCHER_X, y: LAUNCHER_Y,
      vx: Math.sin(angle) * FLY_SPEED,
      vy: -Math.cos(angle) * FLY_SPEED,
      color: g.current,
    };
    g.current = g.next;
    g.next = pickColor();
    g.shots++;
    force();
  }

  function snapFlying() {
    const g = G.current;
    const f = g.flying;
    if (!f) return;
    // Find the closest empty cell that touches the ceiling or a bubble.
    let bestCell: { r: number; c: number; d: number } | null = null;
    for (let r = 0; r < MAX_ROWS; r++) {
      ensureRows(r + 1);
      for (let c = 0; c < colsForRow(r); c++) {
        if (g.grid[r][c] >= 0) continue;
        // Must be in row 0 or adjacent to an occupied cell
        let anchored = r === 0;
        if (!anchored) {
          for (const [nr, nc] of neighborsOf(r, c)) if (isOccupied(nr, nc)) { anchored = true; break; }
        }
        if (!anchored) continue;
        const { x, y } = cellCenter(r, c);
        const d = Math.hypot(x - f.x, y - f.y);
        if (!bestCell || d < bestCell.d) bestCell = { r, c, d };
      }
    }
    if (!bestCell) { g.flying = null; return; }
    g.grid[bestCell.r][bestCell.c] = f.color;
    const landedR = bestCell.r, landedC = bestCell.c;
    g.flying = null;
    resolveMatches(landedR, landedC);
    if (phaseRef.current === "playing") {
      if (checkDanger()) { void finish("danger"); return; }
      // Board cleared — deal a fresh set of rows so play continues.
      if (colorsInGrid().length === 0 || g.grid.every((row) => row.every((c) => c < 0))) {
        for (let r = 0; r < 3; r++) {
          if (g.grid[r].every((c) => c < 0)) {
            g.grid[r] = Array.from({ length: colsForRow(r) }, () => Math.floor(Math.random() * 5));
          }
        }
        g.current = pickColor(); g.next = pickColor();
      }
    }
    force();
  }

  function resolveMatches(r: number, c: number) {
    const g = G.current;
    const color = g.grid[r]?.[c];
    if (color === undefined || color < 0) return;
    // BFS same-colour cluster
    const seen = new Set<string>([`${r},${c}`]);
    const queue: Array<[number, number]> = [[r, c]];
    const cluster: Array<[number, number]> = [];
    while (queue.length) {
      const [cr, cc] = queue.shift()!;
      cluster.push([cr, cc]);
      for (const [nr, nc] of neighborsOf(cr, cc)) {
        const key = `${nr},${nc}`;
        if (seen.has(key)) continue;
        if (isOccupied(nr, nc) && g.grid[nr][nc] === color) { seen.add(key); queue.push([nr, nc]); }
      }
    }
    if (cluster.length < 3) return;
    // Pop them
    for (const [cr, cc] of cluster) {
      const { x, y } = cellCenter(cr, cc);
      g.popping.push({ x, y, color, t: 0 });
      g.grid[cr][cc] = -1;
    }
    g.score += cluster.length * 10;
    g.popped += cluster.length;
    g.poppedByMatch += cluster.length;
    g.bestChain = Math.max(g.bestChain, cluster.length);

    // Floating check: BFS from row 0 over any colour
    const anchored = new Set<string>();
    const q: Array<[number, number]> = [];
    for (let c0 = 0; c0 < (g.grid[0]?.length ?? 0); c0++) {
      if (g.grid[0][c0] >= 0) { anchored.add(`0,${c0}`); q.push([0, c0]); }
    }
    while (q.length) {
      const [cr, cc] = q.shift()!;
      for (const [nr, nc] of neighborsOf(cr, cc)) {
        const key = `${nr},${nc}`;
        if (anchored.has(key)) continue;
        if (isOccupied(nr, nc)) { anchored.add(key); q.push([nr, nc]); }
      }
    }
    let droppedCount = 0;
    for (let rr = 0; rr < g.grid.length; rr++) {
      for (let cc = 0; cc < g.grid[rr].length; cc++) {
        if (g.grid[rr][cc] >= 0 && !anchored.has(`${rr},${cc}`)) {
          const { x, y } = cellCenter(rr, cc);
          g.falling.push({ x, y, vy: 60, color: g.grid[rr][cc], alpha: 1 });
          g.grid[rr][cc] = -1;
          droppedCount++;
        }
      }
    }
    if (droppedCount > 0) {
      g.score += droppedCount * 20;
      g.popped += droppedCount;
      g.dropped += droppedCount;
      g.bestChain = Math.max(g.bestChain, cluster.length + droppedCount);
    }
  }

  async function finish(reason: "time" | "danger") {
    const g = G.current;
    if (phaseRef.current !== "playing") return;
    g.endReason = reason;
    g.flying = null;
    setPhase("done");
    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem(BEST_KEY, String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionIdRef.current = null; setSave({ status: "guest" }); return; }
    // The first submit consumes the session, accepted or not — take the id
    // and clear it immediately so it can never be retried or reused.
    const sessionId = sessionIdRef.current;
    sessionIdRef.current = null;
    setSave({ status: "saving" });
    const submit = (async () => {
      try {
        const r = await fetch("/api/games/submit-score", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "bubble_shooter", score: g.score, ...(sessionId ? { sessionId } : {}) }),
        });
        const d = await r.json();
        if (!r.ok) {
          const code = typeof d.code === "string" ? d.code : typeof d.error === "string" ? d.error : d.error && typeof d.error.code === "string" ? d.error.code : "";
          if (SESSION_ERROR_CODES.has(code)) throw new Error(SESSION_ERROR_MESSAGE);
          throw new Error(typeof d.error === "string" && d.error ? d.error : "Could not save your score");
        }
        setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
        if (d.totals) setBalance(d.totals.available + d.totals.pending);
      } catch (e) {
        setSave({ status: "error", message: e instanceof Error ? e.message : "Could not save your score — please check your connection" });
      }
    })();
    submitInFlightRef.current = submit;
    await submit;
    if (submitInFlightRef.current === submit) submitInFlightRef.current = null;
  }

  /* ---------- lifecycle ---------- */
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
    return () => cancelAnimationFrame(rafId.current);
  }, []);

  /* ---------- main loop + canvas draw ---------- */
  useEffect(() => {
    if (phase !== "playing") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr;
    canvas.height = H * dpr;

    function frame(ts: number) {
      const g = G.current;
      if (phaseRef.current !== "playing") return;
      const dt = lastTs.current ? Math.min((ts - lastTs.current) / 1000, 0.05) : 0.016;
      lastTs.current = ts;
      g.now = Date.now();

      if (g.now >= g.endsAt) { void finish("time"); draw(ctx!, dpr); return; }
      if (g.now >= g.nextRowAt) {
        g.nextRowAt += ROW_INTERVAL * 1000;
        addRowFromTop();
        if (phaseRef.current !== "playing") { draw(ctx!, dpr); return; }
      }

      // Flying bubble physics
      if (g.flying) {
        const f = g.flying;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        if (f.x < R) { f.x = R; f.vx = Math.abs(f.vx); }
        if (f.x > W - R) { f.x = W - R; f.vx = -Math.abs(f.vx); }
        let hit = f.y <= TOP + R;
        if (!hit) {
          outer: for (let r = 0; r < g.grid.length; r++) {
            for (let c = 0; c < g.grid[r].length; c++) {
              if (g.grid[r][c] < 0) continue;
              const { x, y } = cellCenter(r, c);
              if (Math.hypot(x - f.x, y - f.y) < R * 2 - 4) { hit = true; break outer; }
            }
          }
        }
        if (hit) snapFlying();
      }
      // Falling bubbles animation
      for (const fb of g.falling) { fb.y += fb.vy * dt; fb.vy += 900 * dt; fb.alpha = Math.max(0, fb.alpha - dt * 0.6); }
      g.falling = g.falling.filter((fb) => fb.y < H + R && fb.alpha > 0);
      for (const p of g.popping) p.t += dt * 3;
      g.popping = g.popping.filter((p) => p.t < 1);

      draw(ctx!, dpr);
      force();
      rafId.current = requestAnimationFrame(frame);
    }
    rafId.current = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function drawBubble(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, colorIdx: number, alpha = 1) {
    const col = BUBBLE_COLORS[colorIdx];
    ctx.save();
    ctx.globalAlpha = alpha;
    const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.15, x, y, radius);
    grad.addColorStop(0, col.light);
    grad.addColorStop(0.45, col.hex);
    grad.addColorStop(1, col.dark);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - radius * 0.32, y - radius * 0.38, radius * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fill();
    ctx.restore();
  }

  function draw(ctx: CanvasRenderingContext2D, dpr: number) {
    const g = G.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Background
    ctx.fillStyle = "#171008";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#1c1917";
    ctx.fillRect(0, 0, W, DANGER_Y);

    // Grid bubbles
    for (let r = 0; r < g.grid.length; r++) {
      for (let c = 0; c < g.grid[r].length; c++) {
        const v = g.grid[r][c];
        if (v < 0) continue;
        const { x, y } = cellCenter(r, c);
        if (y - R > DANGER_Y + 40) continue;
        drawBubble(ctx, x, y, R - 1.5, v);
      }
    }
    // Popping effects
    for (const p of g.popping) {
      ctx.save();
      ctx.globalAlpha = 1 - p.t;
      ctx.beginPath();
      ctx.arc(p.x, p.y, (R - 1.5) * (1 + p.t * 0.9), 0, Math.PI * 2);
      ctx.strokeStyle = BUBBLE_COLORS[p.color].hex;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();
    }
    // Falling bubbles
    for (const fb of g.falling) drawBubble(ctx, fb.x, fb.y, R - 1.5, fb.color, fb.alpha);

    // Danger line
    ctx.save();
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath(); ctx.moveTo(0, DANGER_Y); ctx.lineTo(W, DANGER_Y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#f87171";
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.fillText("DANGER", 8, DANGER_Y - 6);
    ctx.restore();

    // Aim guide (with one wall bounce)
    if (!g.flying && phaseRef.current === "playing") {
      const angle = g.aimAngle;
      let dx = Math.sin(angle), dy = -Math.cos(angle);
      let x = LAUNCHER_X, y = LAUNCHER_Y;
      ctx.save();
      ctx.strokeStyle = "rgba(250,250,249,0.55)";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([2, 9]);
      ctx.lineCap = "round";
      for (let seg = 0; seg < 2; seg++) {
        // distance to wall or ceiling/grid area
        let tMax = 340 - seg * 120;
        if (dx > 0) tMax = Math.min(tMax, (W - R - x) / dx);
        if (dx < 0) tMax = Math.min(tMax, (R - x) / dx);
        if (dy < 0) tMax = Math.min(tMax, (TOP + R - y) / dy);
        tMax = Math.max(tMax, 0);
        const ex = x + dx * tMax, ey = y + dy * tMax;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, ey); ctx.stroke();
        if (ex <= R + 1 || ex >= W - R - 1) { dx = -dx; x = ex; y = ey; } else break;
      }
      ctx.restore();
    }

    // Launcher base
    ctx.save();
    ctx.fillStyle = "#292524";
    ctx.beginPath(); ctx.arc(LAUNCHER_X, LAUNCHER_Y, R + 11, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#44403c"; ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();

    // Flying bubble
    if (g.flying) drawBubble(ctx, g.flying.x, g.flying.y, R - 1.5, g.flying.color);
    else if (phaseRef.current === "playing") drawBubble(ctx, LAUNCHER_X, LAUNCHER_Y, R - 1.5, g.current);

    // Next bubble
    ctx.save();
    ctx.fillStyle = "#a8a29e";
    ctx.font = "700 10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("NEXT", LAUNCHER_X + 62, LAUNCHER_Y - R - 16);
    ctx.restore();
    drawBubble(ctx, LAUNCHER_X + 62, LAUNCHER_Y, 15, g.next);
    ctx.save();
    ctx.fillStyle = "#a8a29e";
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("tap launcher to swap", LAUNCHER_X, H - 4);
    ctx.restore();
  }

  // Draw one static frame on intro so the board preview area isn't blank —
  // the canvas only exists while playing, so nothing needed here.

  /* ---------- pointer handling ---------- */
  function pointerToLogical(e: React.PointerEvent): { x: number; y: number } {
    const rect = (canvasRef.current as HTMLCanvasElement).getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  }
  function updateAim(p: { x: number; y: number }) {
    const g = G.current;
    const dx = p.x - LAUNCHER_X;
    const dy = p.y - LAUNCHER_Y;
    if (dy > -12) return; // don't aim downwards
    let angle = Math.atan2(dx, -dy);
    angle = Math.max(-1.25, Math.min(1.25, angle));
    g.aimAngle = angle;
  }
  function onPointerMove(e: React.PointerEvent) {
    if (phase !== "playing") return;
    updateAim(pointerToLogical(e));
  }
  function onPointerDown(e: React.PointerEvent) {
    if (phase !== "playing") return;
    const p = pointerToLogical(e);
    const g = G.current;
    g.pointerDownAt = Date.now();
    g.pointerDownPos = p;
    updateAim(p);
  }
  function onPointerUp(e: React.PointerEvent) {
    if (phase !== "playing") return;
    const p = pointerToLogical(e);
    const g = G.current;
    // Tap on launcher / next bubble = swap
    const dLauncher = Math.hypot(p.x - LAUNCHER_X, p.y - LAUNCHER_Y);
    const dNext = Math.hypot(p.x - (LAUNCHER_X + 62), p.y - LAUNCHER_Y);
    if (dLauncher < 38 || dNext < 30) { swapBubbles(); return; }
    updateAim(p);
    shoot();
  }

  const g = G.current;
  const timeLeft = phase === "playing" ? Math.max(0, (g.endsAt - g.now) / 1000) : ROUND_SECONDS;
  const nextRowIn = phase === "playing" ? Math.max(0, (g.nextRowAt - g.now) / 1000) : ROW_INTERVAL;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(560px,94vw)} }
        .bs-canvas{display:block;width:100%;height:auto;border-radius:18px;border:1px solid #292524;touch-action:none;user-select:none;-webkit-user-select:none;background:#171008}
        .shell button:focus-visible,.shell a:focus-visible,.shell canvas:focus-visible{outline:3px solid #facc15;outline-offset:2px}
        .shell button:focus,.shell a:focus,.shell canvas:focus{outline:3px solid #facc15;outline-offset:2px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" aria-label="Back to lobby" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none", display: "inline-flex", alignItems: "center", minHeight: 40, padding: "8px 6px" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        {balance !== null && (
          <div aria-label={`Points balance: ${balance} points`} style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
            {`🪙 ${balance} pts`}
          </div>
        )}
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🫧</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Bubble Shooter</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Aim, shoot and match 3+ bubbles to pop them. 90 seconds. 10 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" aria-live="polite" aria-label="Loading game" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 32, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0, textAlign: "left" }}>
            <b style={{ color: "#fafaf9" }}>Aim</b> by moving or dragging — the dotted line shows your shot, and it bounces off the walls. <b style={{ color: "#fafaf9" }}>Release / click to shoot.</b><br />
            Match <b style={{ color: "#fafaf9" }}>3 or more</b> of the same colour to pop them: <b style={{ color: "#fafaf9" }}>+10 per bubble</b>. Bubbles left floating drop for <b style={{ color: "#fafaf9" }}>+20 each</b>.<br />
            A new row pushes in <b style={{ color: "#fafaf9" }}>every 15 seconds</b>. If the stack crosses the red danger line (labelled “DANGER” on the board), the round ends early. Tap the launcher bubble to <b style={{ color: "#fafaf9" }}>swap</b> current / next.
          </p>
          <div aria-label="Bubble colours in this game" style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginBottom: 14 }}>
            {BUBBLE_COLORS.map((c) => (
              <span key={c.name} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#292524", borderRadius: 999, padding: "5px 10px", fontSize: 12.5, fontWeight: 700, color: "#fafaf9" }}>
                <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: "50%", background: c.hex, display: "inline-block" }} />
                {c.name}
              </span>
            ))}
          </div>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button type="button" onClick={start} disabled={starting} aria-label="Start Bubble Shooter round" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: starting ? "wait" : "pointer", opacity: starting ? 0.6 : 1 }}>{starting ? "Starting…" : "▶ Start round"}</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" aria-label="Sign in to bank tokens from your scores" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 15 }} aria-live="polite">
            <span aria-label={`${timeLeft.toFixed(0)} seconds remaining`}>⏱ {timeLeft.toFixed(0)}s</span>
            <span style={{ color: "#fb923c" }} aria-label={`Score ${g.score}`}>Score {g.score}</span>
            <span aria-label={`${g.popped} bubbles popped`}>🫧 {g.popped} popped</span>
          </div>
          <div role="progressbar" aria-label="Time remaining" aria-valuemin={0} aria-valuemax={ROUND_SECONDS} aria-valuenow={Math.round(timeLeft)} style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${(timeLeft / ROUND_SECONDS) * 100}%`, background: "#f97316", transition: "width .1s linear" }} />
          </div>
          <div style={{ fontSize: 12.5, color: "#a8a29e", marginTop: 6, textAlign: "right" }}>New row in {nextRowIn.toFixed(0)}s</div>
          <canvas
            ref={canvasRef}
            className="bs-canvas"
            style={{ marginTop: 8 }}
            width={W}
            height={H}
            tabIndex={0}
            role="img"
            aria-label={`Bubble Shooter game board. Current bubble is ${BUBBLE_COLORS[g.current]?.name ?? ""}, next bubble is ${BUBBLE_COLORS[g.next]?.name ?? ""}. Score ${g.score}. Aim with mouse or touch and release to shoot. The danger line is labelled DANGER on the board.`}
            onPointerMove={onPointerMove}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
          />
          <div aria-label={`Current bubble is ${BUBBLE_COLORS[g.current]?.name ?? ""}, next bubble is ${BUBBLE_COLORS[g.next]?.name ?? ""}`} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, fontSize: 13, fontWeight: 700, color: "#d6d3d1" }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#1c1917", border: "1px solid #292524", borderRadius: 999, padding: "5px 10px" }}>
              <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: "50%", background: BUBBLE_COLORS[g.current]?.hex, display: "inline-block" }} />
              Current: {BUBBLE_COLORS[g.current]?.name}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#1c1917", border: "1px solid #292524", borderRadius: 999, padding: "5px 10px" }}>
              <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: "50%", background: BUBBLE_COLORS[g.next]?.hex, display: "inline-block" }} />
              Next: {BUBBLE_COLORS[g.next]?.name}
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6, background: "#1c1917", border: "1px solid #292524", borderRadius: 999, padding: "5px 10px" }}>⚠ Danger line labelled “DANGER”</span>
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
            <button type="button" onClick={swapBubbles} disabled={!!g.flying} aria-label="Swap current and next bubble" style={{ flex: 1, background: "#292524", color: "#fafaf9", border: "1px solid #44403c", fontWeight: 800, padding: "12px 0", borderRadius: 11, cursor: g.flying ? "not-allowed" : "pointer", opacity: g.flying ? 0.45 : 1 }}>⇄ Swap bubble</button>
            <button type="button" onClick={shoot} disabled={!!g.flying} aria-label="Shoot current bubble" style={{ flex: 1, background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 0", borderRadius: 11, cursor: g.flying ? "not-allowed" : "pointer", opacity: g.flying ? 0.45 : 1 }}>Shoot</button>
          </div>
        </div>
      )}

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{g.score}</div>
          {g.endReason === "danger" && <div style={{ color: "#f87171", fontWeight: 700, fontSize: 14, marginBottom: 6 }}>The bubbles crossed the danger line!</div>}
          {g.endReason === "time" && <div style={{ color: "#a8a29e", fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Time&apos;s up!</div>}
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Bubbles popped <b style={{ color: "#fafaf9" }}>{g.popped}</b></span>
            <span>Best chain <b style={{ color: "#fafaf9" }}>{g.bestChain}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>+{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}><a href="/account" aria-label="Sign in to bank your tokens" style={{ color: "#fb923c", fontWeight: 800, display: "inline-block", padding: "10px 8px" }}>Sign in to bank your tokens</a></span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>Score couldn&apos;t be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" onClick={start} disabled={starting} aria-label="Play Bubble Shooter again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: starting ? "wait" : "pointer", opacity: starting ? 0.6 : 1 }}>{starting ? "Starting…" : "Play again"}</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Bubble Shooter" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="bubble_shooter" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
