"use client";

import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Bubble Blast — a Zuma-style chain marble shooter (Part 28, Emmanuel,
// 30 Nov 2026). A chain of coloured marbles rolls along a serpentine
// track toward a skull; the player shoots marbles from a fixed shooter
// at the bottom centre. A shot that hits the chain inserts into it;
// 3+ contiguous marbles of one colour pop (+10 each, combo pops from a
// closing gap pay ×2 / ×3 by chain depth). Clear a level's whole chain
// for a +500 bonus, then the next level is faster / longer (a 4th
// colour joins from level 3). If the chain's head reaches the skull
// the run ends and the final score is submitted ONCE. The page sends
// ONLY { game: "bubble_blast", score }; the server decides tokens
// (60 score = 1 token, see src/lib/games.ts).

const W = 680;
const H = 500;
const R = 13; // marble radius
const SPACING = 27; // centre-to-centre distance along the track
const SHOOTER = { x: W / 2, y: H - 38 };
const LEVEL_BONUS = 500;
const BEST_KEY = "blaze_best_bubble_blast";

// === CORE LOGIC START ===
// Pure chain/path helpers — no React, no DOM. (Kept self-contained so
// the pop / combo / generation rules can be exercised headlessly.)
type Pt = { x: number; y: number };

const COLOURS = ["#ef4444", "#3b82f6", "#22c55e", "#eab308", "#a855f7"];
const COLOUR_NAMES = ["red", "blue", "green", "yellow", "purple"];

function colourCountForLevel(level: number): number {
  return level >= 3 ? 4 : 3;
}
function chainLengthForLevel(level: number): number {
  return 28 + (level - 1) * 6;
}
function speedForLevel(level: number): number {
  // px per second along the track; L1 crosses the whole track in ~75s
  // if the player never pops anything (see PATH_LEN below).
  return Math.min(46, 26 + (level - 1) * 3);
}

/** Serpentine (S-shaped) track as a smooth sampled polyline. */
function buildPath(): { pts: Pt[]; cum: number[]; length: number } {
  const ctrl: Pt[] = [
    { x: -30, y: 64 },
    { x: 150, y: 44 },
    { x: 420, y: 44 },
    { x: 640, y: 74 },
    { x: 648, y: 128 },
    { x: 470, y: 162 },
    { x: 210, y: 162 },
    { x: 42, y: 188 },
    { x: 48, y: 244 },
    { x: 250, y: 272 },
    { x: 520, y: 272 },
    { x: 652, y: 300 },
    { x: 640, y: 352 },
    { x: 470, y: 382 },
  ];
  // Catmull-Rom sampling through the control points.
  const pts: Pt[] = [];
  const ext = [ctrl[0], ...ctrl, ctrl[ctrl.length - 1]];
  for (let i = 0; i < ext.length - 3; i++) {
    const p0 = ext[i], p1 = ext[i + 1], p2 = ext[i + 2], p3 = ext[i + 3];
    const steps = 24;
    for (let s = 0; s < steps; s++) {
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      pts.push({
        x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  pts.push(ctrl[ctrl.length - 1]);
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  return { pts, cum, length: cum[cum.length - 1] };
}

function posAt(path: { pts: Pt[]; cum: number[]; length: number }, s: number): Pt {
  if (s <= 0) return path.pts[0];
  if (s >= path.length) return path.pts[path.pts.length - 1];
  let lo = 0, hi = path.cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (path.cum[mid] <= s) lo = mid; else hi = mid;
  }
  const span = path.cum[hi] - path.cum[lo] || 1;
  const t = (s - path.cum[lo]) / span;
  return {
    x: path.pts[lo].x + (path.pts[hi].x - path.pts[lo].x) * t,
    y: path.pts[lo].y + (path.pts[hi].y - path.pts[lo].y) * t,
  };
}

/** Generate a level chain: runs of at most 2 of a colour, so nothing
 *  is pre-popped — every pop is earned by a shot. */
function makeChain(level: number, rand: () => number): number[] {
  const n = chainLengthForLevel(level);
  const colours = colourCountForLevel(level);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let c = Math.floor(rand() * colours);
    if (i >= 2 && out[i - 1] === c && out[i - 2] === c) c = (c + 1) % colours;
    out.push(c);
  }
  return out;
}

/** Contiguous same-colour run [start, end) containing idx. */
function runAt(chain: number[], idx: number): [number, number] {
  const c = chain[idx];
  let a = idx, b = idx + 1;
  while (a > 0 && chain[a - 1] === c) a--;
  while (b < chain.length && chain[b] === c) b++;
  return [a, b];
}

type PopResult = { chain: number[]; gained: number; popped: number; maxDepth: number };

/** After inserting at insertIdx, resolve pops: the run containing the
 *  inserted marble pops at depth 1 (×1); when the gap closes and the
 *  two meeting ends form a 3+ run of one colour, that pops at depth 2
 *  (×2), then depth 3 (×3), and so on. */
function resolvePops(chainIn: number[], insertIdx: number): PopResult {
  let chain = chainIn.slice();
  let gained = 0, popped = 0, depth = 0;
  let checkIdx: number | null = insertIdx;
  while (checkIdx !== null && chain.length > 0) {
    const idx = Math.max(0, Math.min(checkIdx, chain.length - 1));
    const [a, b] = runAt(chain, idx);
    if (b - a < 3) break;
    depth++;
    gained += (b - a) * 10 * depth;
    popped += b - a;
    chain = chain.slice(0, a).concat(chain.slice(b));
    // The gap just closed at position a: the marbles now meeting there
    // are a-1 (ahead) and a (behind). If they share a colour, checking
    // the run at a-1 catches a combo pop on the next loop.
    if (a > 0 && a < chain.length && chain[a - 1] === chain[a]) checkIdx = a - 1;
    else checkIdx = null;
  }
  return { chain, gained, popped, maxDepth: depth };
}
// === CORE LOGIC END ===

const PATH = buildPath();
const PATH_LEN = PATH.length;
const SKULL = posAt(PATH, PATH_LEN);

type Phase = "intro" | "playing" | "paused" | "done";
interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}
interface Projectile { x: number; y: number; vx: number; vy: number; colour: number }
interface Floater { x: number; y: number; text: string; born: number; colour: string }

function fmtTime(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function BubbleBlastPage() {
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [endReason, setEndReason] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [hud, setHud] = useState({ score: 0, level: 1, remaining: 0, seconds: 0, current: 0, next: 1, popped: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const submitted = useRef(false);
  // Game-session wiring (Security Review C4): every round gets a fresh
  // server session from POST /api/games/start; its id rides along on
  // the single submit-score call, which consumes it. Never reused.
  const sessionRef = useRef<string | null>(null);
  const sessionSeq = useRef(0);
  const phaseRef = useRef<Phase>("intro");
  phaseRef.current = phase;

  const G = useRef({
    chain: [] as number[],
    headDist: 0, // path distance of the head (index 0) marble
    level: 1,
    score: 0,
    poppedTotal: 0,
    levelsCleared: 0,
    bestCombo: 0,
    current: 0,
    next: 1,
    aim: -Math.PI / 2,
    proj: null as Projectile | null,
    floaters: [] as Floater[],
    startedAt: 0,
    elapsedBeforePause: 0,
    pausedAt: 0,
    lastTs: 0,
    endReason: "",
  });

  /** Player-friendly line for a session error code — raw codes and
   *  server strings never reach the player. */
  function sessionErrorMessage(code: string): string | null {
    switch (code) {
      case "SESSION_REQUIRED":
        return "this round didn't start properly, so it couldn't be banked. Your next round will count as normal.";
      case "SESSION_INVALID":
        return "this round's session was no longer valid, so it couldn't be banked. Your next round will count as normal.";
      case "SESSION_OVERLAP":
        return "this round overlapped another one, so it couldn't be banked. Your next round will count as normal.";
      case "SESSION_EXPIRED":
        return "this round's session expired before it could be banked. Your next round will count as normal.";
      default:
        return null;
    }
  }

  function sessionCodeOf(d: unknown): string {
    if (!d || typeof d !== "object") return "";
    const o = d as Record<string, unknown>;
    for (const v of [o.code, o.error_code, o.errorCode, o.error]) {
      if (typeof v === "string" && v.startsWith("SESSION_")) return v;
    }
    return "";
  }

  /** Open a fresh server session for the round that is starting.
   *  Guests have no token and never submit, so they skip this. Any
   *  failure (including SESSION_OVERLAP from an abandoned earlier
   *  round) discards the id and play continues — the next round
   *  starts clean. */
  async function startSession() {
    // Sequence guard: if a newer round has already started, this
    // call's result is stale and must not overwrite its session.
    const seq = ++sessionSeq.current;
    sessionRef.current = null;
    const token = typeof window !== "undefined" ? localStorage.getItem("blaze_token") : null;
    if (!token) return;
    try {
      const r = await fetch("/api/games/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "bubble_blast" }),
      });
      const d = await r.json().catch(() => null);
      if (seq !== sessionSeq.current) return;
      if (r.ok && d && typeof d.sessionId === "string") {
        sessionRef.current = d.sessionId;
      } else {
        // Discard on any session error — never carry a stale id.
        sessionRef.current = null;
      }
    } catch {
      if (seq === sessionSeq.current) sessionRef.current = null;
    }
  }

  function randomShooterColour(): number {
    const g = G.current;
    const present = Array.from(new Set(g.chain));
    if (present.length === 0) return Math.floor(Math.random() * colourCountForLevel(g.level));
    return present[Math.floor(Math.random() * present.length)];
  }

  function syncHud() {
    const g = G.current;
    const seconds = Math.floor(g.elapsedBeforePause / 1000) || Math.floor((phaseRef.current === "playing" ? performance.now() - g.startedAt : g.elapsedBeforePause) / 1000);
    const next = {
      score: g.score, level: g.level, remaining: g.chain.length,
      seconds: Number.isFinite(seconds) ? seconds : 0,
      current: g.current, next: g.next, popped: g.poppedTotal,
    };
    setHud((h) => (JSON.stringify(h) === JSON.stringify(next) ? h : next));
  }

  function startLevel(level: number) {
    const g = G.current;
    g.level = level;
    g.chain = makeChain(level, Math.random);
    // Head starts just entering the track; the tail streams in behind.
    g.headDist = SPACING;
    g.proj = null;
    g.current = randomShooterColour();
    g.next = randomShooterColour();
  }

  function start() {
    const g = G.current;
    g.score = 0;
    g.poppedTotal = 0;
    g.levelsCleared = 0;
    g.bestCombo = 0;
    g.floaters = [];
    g.startedAt = performance.now();
    g.elapsedBeforePause = 0;
    g.pausedAt = 0;
    setEndReason("");
    startLevel(1);
    submitted.current = false;
    // Fresh session for this round (fire-and-forget: a round lasts
    // far longer than this request, and a failed start simply leaves
    // no id — see startSession).
    void startSession();
    setSave({ status: "idle" });
    syncHud();
    setPhase("playing");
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
    const pausedFor = performance.now() - g.pausedAt;
    g.startedAt += pausedFor;
    g.lastTs = 0;
    setPhase("playing");
  }

  function swapMarbles() {
    if (phaseRef.current !== "playing") return;
    const g = G.current;
    const t = g.current;
    g.current = g.next;
    g.next = t;
    syncHud();
  }

  function shoot() {
    const g = G.current;
    if (phaseRef.current !== "playing" || g.proj) return;
    const speed = 640;
    g.proj = {
      x: SHOOTER.x + Math.cos(g.aim) * (R + 6),
      y: SHOOTER.y + Math.sin(g.aim) * (R + 6),
      vx: Math.cos(g.aim) * speed,
      vy: Math.sin(g.aim) * speed,
      colour: g.current,
    };
    g.current = g.next;
    g.next = randomShooterColour();
    syncHud();
  }

  /** Insert the projectile into the chain at the hit marble. `ahead`
   *  is true when the shot centre is further along the track than the
   *  hit marble's centre (insert in front of it, toward the skull). */
  function insertProjectile(hitIdx: number, ahead: boolean) {
    const g = G.current;
    const p = g.proj!;
    const at = ahead ? hitIdx : hitIdx + 1;
    const chain = g.chain.slice();
    chain.splice(at, 0, p.colour);
    const insertPos = posAt(PATH, g.headDist - at * SPACING);
    const res = resolvePops(chain, at);
    g.chain = res.chain;
    if (res.popped > 0) {
      g.score += res.gained;
      g.poppedTotal += res.popped;
      g.bestCombo = Math.max(g.bestCombo, res.maxDepth);
      // Popping buys breathing room: the head eases back a little.
      g.headDist = Math.max(SPACING, g.headDist - res.popped * 6);
      g.floaters.push({
        x: insertPos.x, y: insertPos.y - 18,
        text: res.maxDepth > 1 ? `+${res.gained} COMBO ×${res.maxDepth}!` : `+${res.gained}`,
        born: performance.now(), colour: res.maxDepth > 1 ? "#facc15" : "#fafaf9",
      });
    }
    g.proj = null;
    if (g.chain.length === 0) {
      // Level cleared.
      g.score += LEVEL_BONUS;
      g.levelsCleared++;
      g.floaters.push({
        x: W / 2, y: 210, text: `LEVEL ${g.level} CLEAR! +${LEVEL_BONUS}`,
        born: performance.now(), colour: "#4ade80",
      });
      startLevel(g.level + 1);
      // Keep the shooter's loaded marbles from startLevel.
    }
    syncHud();
  }

  async function finish(reason: string) {
    const g = G.current;
    if (phaseRef.current === "done") return;
    g.elapsedBeforePause = performance.now() - g.startedAt;
    setEndReason(reason);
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
    // Take this round's session id and discard it immediately: the
    // first well-formed submit consumes it, accepted or not, and it
    // must never be retried or reused by the next round. Bumping the
    // sequence also voids any start request still in flight.
    sessionSeq.current++;
    const sessionId = sessionRef.current;
    sessionRef.current = null;
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          game: "bubble_blast",
          score: Math.max(0, Math.floor(g.score)),
          ...(sessionId ? { sessionId } : {}),
        }),
      });
      const d = await r.json();
      if (!r.ok) {
        // Session errors get a friendly player line, never a raw code.
        const friendly = sessionErrorMessage(sessionCodeOf(d));
        if (friendly) throw new Error(friendly);
        throw new Error(d.error ?? "Could not save");
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human copy only: server-provided messages are already written
      // for players; raw network/parse errors get a plain-English line.
      const raw = e instanceof Error ? e.message : "";
      const friendly = !raw || /fetch|json|network|load failed/i.test(raw)
        ? "please check your connection, make sure you're signed in, then play again to bank this score."
        : raw;
      setSave({ status: "error", message: friendly });
    }
  }

  /* ---------------- per-frame update ---------------- */
  function update(dt: number, now: number) {
    const g = G.current;
    if (phaseRef.current !== "playing") return;
    g.headDist += speedForLevel(g.level) * dt;
    if (g.headDist >= PATH_LEN) {
      void finish("The chain reached the skull 💀");
      return;
    }
    // Projectile flight + chain collision.
    const p = g.proj;
    if (p) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.x < -30 || p.x > W + 30 || p.y < -30 || p.y > H + 30) {
        g.proj = null;
      } else {
        for (let i = 0; i < g.chain.length; i++) {
          const s = g.headDist - i * SPACING;
          if (s < 0 || s > PATH_LEN) continue;
          const mp = posAt(PATH, s);
          const dx = p.x - mp.x, dy = p.y - mp.y;
          if (dx * dx + dy * dy <= (R * 2 - 2) * (R * 2 - 2)) {
            // Ahead = shot is further along the track direction at
            // the hit point than the marble centre.
            const aheadPt = posAt(PATH, Math.min(PATH_LEN, s + 6));
            const behindPt = posAt(PATH, Math.max(0, s - 6));
            const tx = aheadPt.x - behindPt.x, ty = aheadPt.y - behindPt.y;
            const ahead = dx * tx + dy * ty > 0;
            insertProjectile(i, ahead);
            break;
          }
        }
      }
    }
    g.floaters = g.floaters.filter((f) => now - f.born < 1400);
    g.elapsedBeforePause = now - g.startedAt;
    syncHud();
  }

  /* ---------------- drawing ---------------- */
  function drawMarble(ctx: CanvasRenderingContext2D, x: number, y: number, colour: number, r: number) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = COLOURS[colour];
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.32, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.fill();
  }

  function draw(now: number) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const g = G.current;

    // Stage — dark navy.
    ctx.fillStyle = "#0b1226";
    ctx.fillRect(0, 0, W, H);

    // Track.
    ctx.beginPath();
    PATH.pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.strokeStyle = "#1e2a4a";
    ctx.lineWidth = R * 2 + 10;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.beginPath();
    PATH.pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
    ctx.strokeStyle = "#27355c";
    ctx.lineWidth = R * 2 + 4;
    ctx.stroke();

    // Skull at the track's end.
    ctx.font = "30px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("💀", SKULL.x, SKULL.y);

    // Chain marbles (tail first so the head draws on top).
    for (let i = g.chain.length - 1; i >= 0; i--) {
      const s = g.headDist - i * SPACING;
      if (s < 0 || s > PATH_LEN) continue;
      const mp = posAt(PATH, s);
      drawMarble(ctx, mp.x, mp.y, g.chain[i], R);
    }

    // Dashed aim line.
    if (phaseRef.current === "playing" || phaseRef.current === "paused" || phaseRef.current === "intro") {
      ctx.save();
      ctx.setLineDash([6, 8]);
      ctx.beginPath();
      ctx.moveTo(SHOOTER.x + Math.cos(g.aim) * (R + 10), SHOOTER.y + Math.sin(g.aim) * (R + 10));
      ctx.lineTo(SHOOTER.x + Math.cos(g.aim) * 120, SHOOTER.y + Math.sin(g.aim) * 120);
      ctx.strokeStyle = "rgba(250,250,249,.65)";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Projectile.
    if (g.proj) drawMarble(ctx, g.proj.x, g.proj.y, g.proj.colour, R);

    // Shooter base + loaded / next marbles.
    ctx.beginPath();
    ctx.arc(SHOOTER.x, SHOOTER.y, R + 11, 0, Math.PI * 2);
    ctx.fillStyle = "#1c2547";
    ctx.fill();
    ctx.strokeStyle = "#f97316";
    ctx.lineWidth = 2.5;
    ctx.stroke();
    drawMarble(ctx, SHOOTER.x, SHOOTER.y, g.current, R + 2);
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.fillStyle = "#a5b4d4";
    ctx.fillText("NEXT", SHOOTER.x + 52, SHOOTER.y - 14);
    drawMarble(ctx, SHOOTER.x + 52, SHOOTER.y + 8, g.next, R - 3);

    // Floaters (pop / combo / level-clear announcements).
    for (const f of g.floaters) {
      const age = (now - f.born) / 1400;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - age);
      ctx.font = "900 17px system-ui, sans-serif";
      ctx.fillStyle = f.colour;
      ctx.fillText(f.text, f.x, f.y - age * 26);
      ctx.restore();
    }

    if (phaseRef.current === "intro") {
      ctx.fillStyle = "rgba(5,8,20,.62)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = "900 26px system-ui, sans-serif";
      ctx.fillStyle = "#fafaf9";
      ctx.fillText("Stop the chain before the skull!", W / 2, H / 2 - 12);
      ctx.font = "700 15px system-ui, sans-serif";
      ctx.fillStyle = "#d6d3d1";
      ctx.fillText("Point anywhere · Tap to shoot · Match 3+ to pop", W / 2, H / 2 + 18);
    }
    if (phaseRef.current === "paused") {
      ctx.fillStyle = "rgba(5,8,20,.62)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = "900 28px system-ui, sans-serif";
      ctx.fillStyle = "#facc15";
      ctx.fillText("Paused", W / 2, H / 2);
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
    // Preview chain behind the intro overlay.
    startLevel(1);
    G.current.headDist = SPACING * 18;
    syncHud();

    let raf = 0;
    const loop = (ts: number) => {
      const g = G.current;
      const dt = g.lastTs ? Math.min(0.05, (ts - g.lastTs) / 1000) : 0;
      g.lastTs = ts;
      update(dt, ts);
      draw(ts);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pause when the tab is hidden (brief requirement).
  useEffect(() => {
    function onVis() { if (document.hidden) pauseGame(); }
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keyboard play (desktop): ←/→ or A/D rotate the aim, Space shoots,
  // S swaps the marbles, P or Esc pauses/resumes. Without this the game
  // was pointer-only — a dead end for keyboard players.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (phaseRef.current !== "playing" && phaseRef.current !== "paused") return;
      const k = e.key;
      if (k === "ArrowLeft" || k === "ArrowRight" || k === " " || k === "a" || k === "d" || k === "A" || k === "D") e.preventDefault();
      if (phaseRef.current === "paused") {
        if (k === "p" || k === "P" || k === "Escape" || k === " " || k === "Enter") resumeGame();
        return;
      }
      if (k === "ArrowLeft" || k === "a" || k === "A") G.current.aim -= 0.11;
      else if (k === "ArrowRight" || k === "d" || k === "D") G.current.aim += 0.11;
      else if (k === " ") shoot();
      else if (k === "s" || k === "S") swapMarbles();
      else if (k === "p" || k === "P" || k === "Escape") pauseGame();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function canvasPoint(e: React.PointerEvent): Pt {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * W,
      y: ((e.clientY - rect.top) / rect.height) * H,
    };
  }

  function onPointerMove(e: React.PointerEvent) {
    if (phaseRef.current !== "playing") return;
    const pt = canvasPoint(e);
    G.current.aim = Math.atan2(pt.y - SHOOTER.y, pt.x - SHOOTER.x);
  }

  function onPointerDown(e: React.PointerEvent) {
    if (phaseRef.current !== "playing") return;
    const pt = canvasPoint(e);
    const dShooter = Math.hypot(pt.x - SHOOTER.x, pt.y - SHOOTER.y);
    if (dShooter <= R + 16) { swapMarbles(); return; }
    G.current.aim = Math.atan2(pt.y - SHOOTER.y, pt.x - SHOOTER.x);
    shoot();
  }

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(760px,94vw)} }
        .bb-canvas{width:100%;height:auto;display:block;border-radius:14px;border:1px solid #27355c;touch-action:none;background:#0b1226;cursor:crosshair}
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
        <div style={{ fontSize: 40 }}>🫧</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Bubble Blast</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Stop the marble chain before it reaches the skull. Match 3+ to pop — combos pay double and triple. 60 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            A chain of marbles rolls toward the <b style={{ color: "#fafaf9" }}>skull 💀</b> — if the head reaches it, the run ends.
            <b style={{ color: "#fafaf9" }}> Point anywhere</b> to aim and <b style={{ color: "#fafaf9" }}>tap to shoot</b>.
            Land a marble so <b style={{ color: "#fafaf9" }}>3 or more of a colour touch</b> and they pop for <b style={{ color: "#fafaf9" }}>+10 each</b>;
            when the gap closes into another match it pops again as a <b style={{ color: "#fafaf9" }}>combo (×2, ×3…)</b>.
            Clear the whole chain for a <b style={{ color: "#fafaf9" }}>+500 level bonus</b> — the next level is longer and faster, with a 4th colour from level 3.
            Tap the shooter (or Swap) to swap the loaded and next marbles.
            On a keyboard: <b style={{ color: "#fafaf9" }}>← →</b> aim, <b style={{ color: "#fafaf9" }}>Space</b> shoots, <b style={{ color: "#fafaf9" }}>S</b> swaps, <b style={{ color: "#fafaf9" }}>P</b> pauses.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && (phase === "playing" || phase === "paused" || phase === "done") && (
        <div aria-live="polite" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16, background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "10px 16px", fontWeight: 800, fontSize: 14.5, flexWrap: "wrap", gap: 8 }}>
          <span style={{ color: "#fb923c" }}>Score {hud.score}</span>
          <span>Level {hud.level}</span>
          <span>🎯 {hud.remaining} marbles left</span>
          <span>⏱ {fmtTime(hud.seconds)}</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span aria-label={`Current marble: ${COLOUR_NAMES[hud.current]}`} style={{ width: 14, height: 14, borderRadius: 999, background: COLOURS[hud.current], display: "inline-block" }} />
            →
            <span aria-label={`Next marble: ${COLOUR_NAMES[hud.next]}`} style={{ width: 12, height: 12, borderRadius: 999, background: COLOURS[hud.next], display: "inline-block" }} />
          </span>
          {phase === "playing" && (
            <>
              <button type="button" onClick={swapMarbles} aria-label="Swap current and next marble" style={{ background: "#292524", color: "#fafaf9", border: "1px solid #44403c", fontWeight: 800, padding: "10px 14px", minHeight: 40, borderRadius: 9, cursor: "pointer", fontSize: 13 }}>⇄ Swap</button>
              <button type="button" onClick={pauseGame} aria-label="Pause game" style={{ background: "#292524", color: "#fafaf9", border: "1px solid #44403c", fontWeight: 800, padding: "10px 14px", minHeight: 40, borderRadius: 9, cursor: "pointer", fontSize: 13 }}>⏸ Pause</button>
            </>
          )}
          {phase === "paused" && (
            <button type="button" onClick={resumeGame} aria-label="Resume game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "10px 16px", minHeight: 40, borderRadius: 9, cursor: "pointer", fontSize: 13 }}>▶ Resume</button>
          )}
        </div>
      )}

      <div style={{ marginTop: 14, position: "relative" }}>
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          className="bb-canvas"
          role="img"
          aria-label="Bubble Blast game board: a chain of coloured marbles rolls along a winding track toward a skull. Point to aim the shooter at the bottom centre, tap or click to shoot, and tap the shooter to swap marbles."
          onPointerMove={onPointerMove}
          onPointerDown={onPointerDown}
        />
        {mounted && (phase === "playing" || phase === "paused") && (
          <div aria-hidden="true" style={{ textAlign: "center", color: "#a8a29e", fontSize: 13, marginTop: 8, fontWeight: 700 }}>Point anywhere · Tap to shoot</div>
        )}
      </div>

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ color: "#f87171", fontWeight: 800, marginBottom: 4 }}>{endReason}</div>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{hud.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Marbles popped <b style={{ color: "#fafaf9" }}>{hud.popped}</b></span>
            <span>Levels cleared <b style={{ color: "#fafaf9" }}>{G.current.levelsCleared}</b></span>
            <span>Best combo <b style={{ color: "#fafaf9" }}>{G.current.bestCombo > 0 ? `×${G.current.bestCombo}` : "—"}</b></span>
            <span>Time <b style={{ color: "#fafaf9" }}>{fmtTime(hud.seconds)}</b></span>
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
            <ShareScore game="Bubble Blast" score={hud.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      {mounted && <GameLeaderboard game="bubble_blast" />}
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
