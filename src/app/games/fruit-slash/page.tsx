"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Fruit Slash — Fruit-Ninja-style canvas slasher.
// Fruits launch from the bottom with gravity + spin; the player slices by
// touch-drag / mouse-drag (blade trail). A sliced fruit splits into two
// halves that fall with physics, with a juice splash. +10 per fruit,
// Combo +30 for 3+ fruits in a single swipe, bombs cost 1 life, 3 lives,
// missed fruits cost nothing, 60s round, spawn rate ramps up.
// The page sends ONLY {game:"fruit_slash", score}; the server recomputes
// tokens (10 score = 1 token). Tokens convert to points automatically
// once approved — no ratio is ever shown to users.

const ROUND_SECONDS = 60;
const BEST_KEY = "blaze_best_fruit_slash";
const GRAVITY = 1150;

type Phase = "intro" | "playing" | "done";
type FruitKind = "watermelon" | "orange" | "apple" | "lemon" | "kiwi";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

interface FruitDef { kind: FruitKind; juice: string; radius: number }
const FRUIT_DEFS: FruitDef[] = [
  { kind: "watermelon", juice: "#ef4444", radius: 36 },
  { kind: "orange", juice: "#fb923c", radius: 30 },
  { kind: "apple", juice: "#f87171", radius: 29 },
  { kind: "lemon", juice: "#fde047", radius: 28 },
  { kind: "kiwi", juice: "#84cc16", radius: 27 },
];

interface Body {
  id: number; kind: FruitKind | "bomb"; isBomb: boolean;
  x: number; y: number; vx: number; vy: number;
  angle: number; va: number; radius: number;
}
interface Half {
  kind: FruitKind; x: number; y: number; vx: number; vy: number;
  angle: number; va: number; radius: number; side: number; alpha: number;
}
interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; maxLife: number;
  color: string; size: number;
}
interface Popup { x: number; y: number; text: string; color: string; life: number }
interface TrailPoint { x: number; y: number; t: number }

let nextId = 1;

function drawFruitShape(ctx: CanvasRenderingContext2D, kind: FruitKind, r: number) {
  if (kind === "watermelon") {
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fillStyle = "#16a34a"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.84, 0, Math.PI * 2); ctx.fillStyle = "#dcfce7"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.74, 0, Math.PI * 2); ctx.fillStyle = "#ef4444"; ctx.fill();
    ctx.fillStyle = "#1c1917";
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2; const d = r * 0.42;
      ctx.beginPath(); ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d, 2.2, 3.2, a, 0, Math.PI * 2); ctx.fill();
    }
  } else if (kind === "orange") {
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fillStyle = "#f97316"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.82, 0, Math.PI * 2); ctx.fillStyle = "#fb923c"; ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, -r * 0.92, r * 0.34, r * 0.18, -0.5, 0, Math.PI * 2); ctx.fillStyle = "#22c55e"; ctx.fill();
    ctx.strokeStyle = "#92400e"; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(0, -r * 0.78); ctx.lineTo(2, -r * 1.02); ctx.stroke();
  } else if (kind === "apple") {
    ctx.beginPath(); ctx.arc(-r * 0.32, r * 0.12, r * 0.68, 0, Math.PI * 2); ctx.fillStyle = "#dc2626"; ctx.fill();
    ctx.beginPath(); ctx.arc(r * 0.32, r * 0.12, r * 0.68, 0, Math.PI * 2); ctx.fillStyle = "#dc2626"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, r * 0.28, r * 0.62, 0, Math.PI * 2); ctx.fillStyle = "#ef4444"; ctx.fill();
    ctx.strokeStyle = "#78350f"; ctx.lineWidth = 3.5; ctx.beginPath(); ctx.moveTo(0, -r * 0.28); ctx.quadraticCurveTo(3, -r * 0.7, 6, -r * 0.95); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(r * 0.42, -r * 0.62, r * 0.36, r * 0.17, 0.5, 0, Math.PI * 2); ctx.fillStyle = "#22c55e"; ctx.fill();
    ctx.beginPath(); ctx.ellipse(-r * 0.34, -r * 0.18, r * 0.2, r * 0.34, 0.6, 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,.28)"; ctx.fill();
  } else if (kind === "lemon") {
    ctx.beginPath(); ctx.ellipse(0, 0, r * 1.12, r * 0.78, 0, 0, Math.PI * 2); ctx.fillStyle = "#eab308"; ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 0, r * 0.94, r * 0.6, 0, 0, Math.PI * 2); ctx.fillStyle = "#fde047"; ctx.fill();
    ctx.beginPath(); ctx.ellipse(-r * 0.28, -r * 0.18, r * 0.24, r * 0.14, -0.5, 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,.35)"; ctx.fill();
  } else {
    // kiwi
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fillStyle = "#854d0e"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.84, 0, Math.PI * 2); ctx.fillStyle = "#65a30d"; ctx.fill();
    ctx.beginPath(); ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2); ctx.fillStyle = "#ecfccb"; ctx.fill();
    ctx.strokeStyle = "rgba(236,252,203,.7)"; ctx.lineWidth = 1.6;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * r * 0.4, Math.sin(a) * r * 0.4); ctx.lineTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78); ctx.stroke();
    }
    ctx.fillStyle = "#1a2e05";
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2; const d = r * 0.58;
      ctx.beginPath(); ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 1.4, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawBomb(ctx: CanvasRenderingContext2D, r: number, now: number) {
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fillStyle = "#27272a"; ctx.fill();
  ctx.beginPath(); ctx.arc(-r * 0.3, -r * 0.3, r * 0.42, 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,.22)"; ctx.fill();
  ctx.fillStyle = "#52525b"; ctx.fillRect(-r * 0.18, -r * 1.18, r * 0.36, r * 0.28);
  ctx.strokeStyle = "#a16207"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, -r * 1.16); ctx.quadraticCurveTo(r * 0.4, -r * 1.5, r * 0.62, -r * 1.28); ctx.stroke();
  const flicker = 1 + Math.sin(now / 55) * 0.25;
  ctx.save(); ctx.translate(r * 0.62, -r * 1.28); ctx.scale(flicker, flicker);
  ctx.fillStyle = "#facc15";
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2; const len = i % 2 === 0 ? 8 : 3.5;
    ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
  }
  ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, 3, 0, Math.PI * 2); ctx.fillStyle = "#f97316"; ctx.fill();
  ctx.restore();
}

function drawHalf(ctx: CanvasRenderingContext2D, h: Half) {
  ctx.save();
  ctx.translate(h.x, h.y);
  ctx.rotate(h.angle);
  ctx.globalAlpha = Math.max(0, h.alpha);
  ctx.beginPath();
  // Semicircle: side -1 = left half, +1 = right half (flat edge vertical)
  if (h.side < 0) ctx.arc(0, 0, h.radius, Math.PI / 2, Math.PI * 1.5);
  else ctx.arc(0, 0, h.radius, -Math.PI / 2, Math.PI / 2);
  ctx.closePath();
  ctx.clip();
  drawFruitShape(ctx, h.kind, h.radius);
  // cut face
  ctx.fillStyle = "rgba(255,255,255,.18)";
  ctx.fillRect(h.side < 0 ? -3 : 0, -h.radius, 3, h.radius * 2);
  ctx.restore();
  ctx.globalAlpha = 1;
}

function segDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx, cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export default function FruitSlashPage() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [paused, setPaused] = useState(false);
  const [mounted, setMounted] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const submitted = useRef(false);
  // Game session (Security Review C4): one server session per round, opened
  // when the round starts and consumed by the round's single submit.
  const sessionRef = useRef<{ id: string | null; promise: Promise<string | null> | null; seq: number }>({ id: null, promise: null, seq: 0 });
  const phaseRef = useRef<Phase>("intro");
  const pausedRef = useRef(false);

  const G = useRef({
    score: 0, lives: 3, sliced: 0, bestCombo: 0,
    elapsed: 0, lastTs: 0, spawnTimer: 0.35,
    bodies: [] as Body[], halves: [] as Half[], particles: [] as Particle[], popups: [] as Popup[],
    pointerDown: false, px: 0, py: 0, prevX: 0, prevY: 0,
    trail: [] as TrailPoint[],
    swipeSliced: new Set<number>(), comboAwarded: false,
    flashUntil: 0, shakeUntil: 0, w: 480, h: 520,
  });

  useEffect(() => { phaseRef.current = phase; }, [phase]);

  useEffect(() => {
    setMounted(true);
    setBest(Number(localStorage.getItem(BEST_KEY) ?? 0) || 0);
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
  }, []);

  // Pause when the tab loses focus / becomes hidden
  useEffect(() => {
    const onVis = () => {
      if (document.hidden && phaseRef.current === "playing") { pausedRef.current = true; setPaused(true); }
    };
    const onBlur = () => { if (phaseRef.current === "playing") { pausedRef.current = true; setPaused(true); } };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("blur", onBlur); };
  }, []);

  function resume() {
    pausedRef.current = false;
    G.current.lastTs = 0;
    setPaused(false);
  }

  function spawnBody() {
    const g = G.current;
    const isBomb = g.elapsed > 4 && Math.random() < 0.12;
    const def = FRUIT_DEFS[Math.floor(Math.random() * FRUIT_DEFS.length)];
    const radius = isBomb ? 27 : def.radius;
    const x = g.w * (0.14 + Math.random() * 0.72);
    const targetApex = g.h * (0.55 + Math.random() * 0.3);
    const vy = -Math.sqrt(2 * GRAVITY * (g.h - targetApex + radius));
    g.bodies.push({
      id: nextId++, kind: isBomb ? "bomb" : def.kind, isBomb,
      x, y: g.h + radius + 4, vx: (Math.random() - 0.5) * 130 + (g.w / 2 - x) * 0.18,
      vy, angle: Math.random() * Math.PI * 2, va: (Math.random() - 0.5) * 5, radius,
    });
  }

  function juice(x: number, y: number, color: string, n: number, power = 1) {
    const g = G.current;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2; const sp = (60 + Math.random() * 260) * power;
      g.particles.push({
        x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60,
        life: 0, maxLife: 0.45 + Math.random() * 0.4, color, size: 2 + Math.random() * 4.5,
      });
    }
  }

  function sliceBody(b: Body, angle: number) {
    const g = G.current;
    if (b.isBomb) {
      g.lives -= 1;
      g.flashUntil = performance.now() + 260;
      g.shakeUntil = performance.now() + 320;
      juice(b.x, b.y, "#facc15", 22, 1.5);
      juice(b.x, b.y, "#27272a", 14, 1.2);
      g.popups.push({ x: b.x, y: b.y - 20, text: "Bomb! -1 life", color: "#f87171", life: 0 });
      if (g.lives <= 0) { void finish(); }
      return;
    }
    const kind = b.kind as FruitKind;
    const def = FRUIT_DEFS.find((d) => d.kind === kind);
    g.score += 10;
    g.sliced += 1;
    g.swipeSliced.add(b.id);
    if (g.swipeSliced.size > g.bestCombo) g.bestCombo = g.swipeSliced.size;
    if (g.swipeSliced.size >= 3 && !g.comboAwarded) {
      g.comboAwarded = true;
      g.score += 30;
      g.popups.push({ x: b.x, y: b.y - 34, text: "Combo +30", color: "#facc15", life: 0 });
    } else {
      g.popups.push({ x: b.x, y: b.y - 24, text: "+10", color: "#fafaf9", life: 0 });
    }
    juice(b.x, b.y, def?.juice ?? "#ef4444", 16);
    const perp = angle + Math.PI / 2;
    const spread = 95;
    for (const side of [-1, 1]) {
      g.halves.push({
        kind, x: b.x + Math.cos(perp) * side * 6, y: b.y + Math.sin(perp) * side * 6,
        vx: b.vx + Math.cos(perp) * spread * side, vy: b.vy * 0.55 + Math.sin(perp) * spread * side - 30,
        angle: b.angle, va: b.va + side * 2.4, radius: b.radius, side, alpha: 1,
      });
    }
  }

  async function finish() {
    if (phaseRef.current === "done") return;
    const g = G.current;
    phaseRef.current = "done";
    setPhase("done");
    setPaused(false); pausedRef.current = false;
    if (g.score > best) {
      setBest(g.score);
      localStorage.setItem(BEST_KEY, String(g.score));
    }
    if (submitted.current) return;
    submitted.current = true;
    const token = localStorage.getItem("blaze_token");
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // Resolve this round's session id, then clear it BEFORE sending: the
    // first well-formed submit consumes the session, accepted or not, and a
    // submit is never retried with the same id.
    let sessionId: string | null = sessionRef.current.id;
    if (!sessionId && sessionRef.current.promise) {
      sessionId = await sessionRef.current.promise;
    }
    sessionRef.current = { id: null, promise: null, seq: sessionRef.current.seq };
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "fruit_slash", score: g.score, ...(sessionId ? { sessionId } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        const raw = String(d?.error ?? d?.code ?? "");
        // Session problems get a friendly line, never a raw code; the id is
        // already discarded, so the next round starts clean.
        if (raw.includes("SESSION_REQUIRED") || raw.includes("SESSION_INVALID") || raw.includes("SESSION_OVERLAP") || raw.includes("SESSION_EXPIRED")) {
          throw new Error("We couldn't verify that round, so it wasn't counted. Your next round will start fresh.");
        }
        throw new Error(raw || "Could not save");
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      setSave({ status: "error", message: e instanceof Error ? e.message : "Could not save" });
    }
  }

  function start() {
    const g = G.current;
    g.score = 0; g.lives = 3; g.sliced = 0; g.bestCombo = 0;
    g.elapsed = 0; g.lastTs = 0; g.spawnTimer = 0.3;
    g.bodies = []; g.halves = []; g.particles = []; g.popups = []; g.trail = [];
    g.pointerDown = false; g.swipeSliced = new Set(); g.comboAwarded = false;
    submitted.current = false;
    pausedRef.current = false; setPaused(false);
    setSave({ status: "idle" });
    // Open this round's game session (signed-in players only; guests never
    // bank scores). The round plays immediately — the session id is awaited
    // at submit time. A failed start leaves no id, and the submit surfaces a
    // friendly message instead of a raw code.
    const seq = sessionRef.current.seq + 1;
    sessionRef.current = { id: null, promise: null, seq };
    const token = localStorage.getItem("blaze_token");
    if (token) {
      sessionRef.current.promise = fetch("/api/games/start", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "fruit_slash" }),
      })
        .then(async (r) => {
          if (!r.ok) return null;
          const j = await r.json().catch(() => null);
          return typeof j?.sessionId === "string" ? j.sessionId : null;
        })
        .catch(() => null)
        .then((id) => {
          // Only the current round may claim the id — a stale start from an
          // earlier round must never leak into a later round's submit.
          if (sessionRef.current.seq === seq) sessionRef.current.id = id;
          return id;
        });
    }
    phaseRef.current = "playing";
    setPhase("playing");
  }

  // Main loop: physics + canvas rendering, active only while playing
  useEffect(() => {
    if (phase !== "playing") return;
    let raf = 0;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const g = G.current;

    const resize = () => {
      const w = wrap.clientWidth;
      const h = Math.round(Math.min(560, Math.max(440, w * 1.05)));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.w = w; g.h = h;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    let hudTimer = 0;
    const loop = (ts: number) => {
      raf = requestAnimationFrame(loop);
      if (pausedRef.current) { g.lastTs = 0; return; }
      if (!g.lastTs) g.lastTs = ts;
      const dt = Math.min(0.033, (ts - g.lastTs) / 1000);
      g.lastTs = ts;
      g.elapsed += dt;

      if (g.elapsed >= ROUND_SECONDS) { void finish(); return; }

      // Spawn ramp: ~0.95s early -> ~0.42s late, sometimes two at once late
      g.spawnTimer -= dt;
      if (g.spawnTimer <= 0) {
        const t = g.elapsed / ROUND_SECONDS;
        g.spawnTimer = (0.95 - 0.53 * t) * (0.75 + Math.random() * 0.5);
        spawnBody();
        if (g.elapsed > 22 && Math.random() < 0.35) spawnBody();
      }

      // Physics
      for (const b of g.bodies) { b.vy += GRAVITY * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.angle += b.va * dt; }
      g.bodies = g.bodies.filter((b) => b.y - b.radius < g.h + 70);
      for (const hf of g.halves) { hf.vy += GRAVITY * dt; hf.x += hf.vx * dt; hf.y += hf.vy * dt; hf.angle += hf.va * dt; if (hf.y > g.h - 30) hf.alpha -= dt * 1.6; }
      g.halves = g.halves.filter((hf) => hf.alpha > 0 && hf.y < g.h + 80);
      for (const p of g.particles) { p.life += dt; p.vy += GRAVITY * 0.55 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
      g.particles = g.particles.filter((p) => p.life < p.maxLife);
      for (const p of g.popups) { p.life += dt; p.y -= 34 * dt; }
      g.popups = g.popups.filter((p) => p.life < 0.9);
      const nowMs = performance.now();
      g.trail = g.trail.filter((p) => nowMs - p.t < 110);

      // ---- Render ----
      ctx.clearRect(0, 0, g.w, g.h);
      const grad = ctx.createLinearGradient(0, 0, 0, g.h);
      grad.addColorStop(0, "#292019"); grad.addColorStop(1, "#171310");
      ctx.fillStyle = grad; ctx.fillRect(0, 0, g.w, g.h);
      // wooden-board lines
      ctx.strokeStyle = "rgba(255,255,255,.045)"; ctx.lineWidth = 1;
      for (let y = 60; y < g.h; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.w, y); ctx.stroke(); }

      ctx.save();
      if (nowMs < g.shakeUntil) ctx.translate((Math.random() - 0.5) * 10, (Math.random() - 0.5) * 8);

      for (const p of g.particles) {
        ctx.globalAlpha = Math.max(0, 1 - p.life / p.maxLife);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fillStyle = p.color; ctx.fill();
      }
      ctx.globalAlpha = 1;

      for (const hf of g.halves) drawHalf(ctx, hf);

      for (const b of g.bodies) {
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.angle);
        if (b.isBomb) drawBomb(ctx, b.radius, nowMs); else drawFruitShape(ctx, b.kind as FruitKind, b.radius);
        ctx.restore();
      }

      // Blade trail
      if (g.trail.length > 1) {
        ctx.save();
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        for (let pass = 0; pass < 2; pass++) {
          ctx.beginPath();
          g.trail.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
          ctx.strokeStyle = pass === 0 ? "rgba(125,211,252,.35)" : "rgba(255,255,255,.95)";
          ctx.lineWidth = pass === 0 ? 9 : 3.5;
          ctx.shadowColor = "#7dd3fc"; ctx.shadowBlur = pass === 0 ? 12 : 4;
          ctx.stroke();
        }
        ctx.restore();
      }

      for (const p of g.popups) {
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - p.life / 0.9);
        ctx.font = p.text.startsWith("Combo") || p.text.startsWith("Bomb") ? "900 21px system-ui, sans-serif" : "800 16px system-ui, sans-serif";
        ctx.textAlign = "center"; ctx.fillStyle = p.color;
        ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 6;
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      }
      ctx.restore();

      if (nowMs < g.flashUntil) { ctx.fillStyle = "rgba(239,68,68,.28)"; ctx.fillRect(0, 0, g.w, g.h); }

      hudTimer += dt;
      if (hudTimer > 0.1) { hudTimer = 0; force(); }
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  function canvasPoint(e: React.PointerEvent): { x: number; y: number } {
    const rect = canvasRef.current!.getBoundingClientRect();
    const g = G.current;
    return { x: ((e.clientX - rect.left) / rect.width) * g.w, y: ((e.clientY - rect.top) / rect.height) * g.h };
  }

  function onPointerDown(e: React.PointerEvent) {
    if (phase !== "playing" || pausedRef.current) return;
    const g = G.current;
    const p = canvasPoint(e);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    g.pointerDown = true; g.px = p.x; g.py = p.y; g.prevX = p.x; g.prevY = p.y;
    g.swipeSliced = new Set(); g.comboAwarded = false;
    g.trail = [{ x: p.x, y: p.y, t: performance.now() }];
  }

  function onPointerMove(e: React.PointerEvent) {
    const g = G.current;
    if (!g.pointerDown || phase !== "playing" || pausedRef.current) return;
    const p = canvasPoint(e);
    g.prevX = g.px; g.prevY = g.py; g.px = p.x; g.py = p.y;
    g.trail.push({ x: p.x, y: p.y, t: performance.now() });
    const segLen = Math.hypot(p.x - g.prevX, p.y - g.prevY);
    if (segLen < 3) return;
    const angle = Math.atan2(p.y - g.prevY, p.x - g.prevX);
    const hit = g.bodies.filter((b) => segDist(b.x, b.y, g.prevX, g.prevY, p.x, p.y) < b.radius + 4);
    if (hit.length) {
      const hitIds = new Set(hit.map((b) => b.id));
      g.bodies = g.bodies.filter((b) => !hitIds.has(b.id));
      for (const b of hit) sliceBody(b, angle);
    }
  }

  function onPointerUp() {
    const g = G.current;
    g.pointerDown = false;
    g.swipeSliced = new Set(); g.comboAwarded = false;
  }

  const g = G.current;
  const timeLeft = phase === "playing" ? Math.max(0, ROUND_SECONDS - g.elapsed) : ROUND_SECONDS;
  const livesDisplay = phase === "intro" ? 3 : g.lives;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .fs-canvas{display:block;border-radius:18px;touch-action:none;user-select:none;-webkit-user-select:none;cursor:crosshair}
        .shell a:focus-visible,.shell button:focus-visible,.shell canvas:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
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
        <div style={{ fontSize: 40 }}>⚔️</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Fruit Slash</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Swipe through the fruit as it flies. Dodge the bombs. 60 seconds. 10 score = 1 token.</p>
      </div>

      {!mounted && (
        <div role="status" aria-live="polite" aria-label="Loading game" style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center", color: "#d6d3d1", fontWeight: 700 }}>
          Loading game…
        </div>
      )}

      {mounted && phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Drag your finger or mouse to slice: <b style={{ color: "#fafaf9" }}>+10 per fruit</b>.
            Slice <b style={{ color: "#fafaf9" }}>3 or more in one swipe</b> for a <b style={{ color: "#fafaf9" }}>Combo +30</b>.
            Slicing a <b style={{ color: "#fafaf9" }}>bomb costs 1 life</b> — you have 3. Missed fruit costs nothing.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button type="button" onClick={start} aria-label="Start Fruit Slash round" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start round</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" aria-label="Sign in to bank tokens from your scores" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {mounted && phase === "playing" && (
        <div style={{ marginTop: 20 }}>
          <div aria-live="polite" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontWeight: 800, fontSize: 15 }}>
            <span aria-label={`${timeLeft.toFixed(0)} seconds left`}>⏱ Time {timeLeft.toFixed(0)}s</span>
            <span style={{ color: "#fb923c" }}>Score {g.score}</span>
            <span role="img" aria-label={`Lives: ${livesDisplay} of 3 left`}><span aria-hidden="true">{"❤️".repeat(Math.max(0, livesDisplay))}{"🖤".repeat(Math.max(0, 3 - livesDisplay))}</span> Lives {livesDisplay}/3</span>
          </div>
          <div role="progressbar" aria-label="Time remaining" aria-valuemin={0} aria-valuemax={ROUND_SECONDS} aria-valuenow={Math.round(timeLeft)} style={{ height: 8, background: "#292524", borderRadius: 99, marginTop: 8, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${(timeLeft / ROUND_SECONDS) * 100}%`, background: "#f97316", transition: "width .1s linear" }} />
          </div>

          <div ref={wrapRef} style={{ position: "relative", marginTop: 14, border: "1px solid #292524", borderRadius: 18, overflow: "hidden" }}>
            <canvas
              ref={canvasRef}
              className="fs-canvas"
              role="img"
              aria-label="Fruit Slash play area. Drag across fruit to slice it. Avoid black bombs, which cost one life."
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerLeave={onPointerUp}
            />
            {paused && (
              <div style={{ position: "absolute", inset: 0, background: "rgba(12,10,9,.78)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, zIndex: 2 }}>
                <div style={{ fontSize: 22, fontWeight: 900 }}>Paused</div>
                <div style={{ color: "#d6d3d1", fontSize: 14 }}>The game paused because the tab lost focus.</div>
                <button type="button" onClick={resume} aria-label="Resume Fruit Slash game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 28px", borderRadius: 11, cursor: "pointer" }}>Resume</button>
              </div>
            )}
          </div>
          <p style={{ color: "#a8a29e", fontSize: 13, textAlign: "center", margin: "10px 0 0" }}>Drag across fruit to slice · avoid bombs · 3+ in one swipe = Combo +30</p>
        </div>
      )}

      {mounted && phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{g.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Fruits sliced <b style={{ color: "#fafaf9" }}>{g.sliced}</b></span>
            <span>Best combo <b style={{ color: "#fafaf9" }}>{g.bestCombo > 0 ? `${g.bestCombo} in one swipe` : "—"}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>✓ +{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}><a href="/account" aria-label="Sign in to bank your tokens" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in to bank your tokens</a></span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>⚠ Score couldn't be saved: {save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 18, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" onClick={start} aria-label="Play Fruit Slash again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Fruit Slash" score={g.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      {mounted && <GameLeaderboard game="fruit_slash" />}
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
