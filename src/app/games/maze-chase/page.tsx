"use client";

import { useEffect, useRef, useState } from "react";
import AdSlot from "@/components/AdSlot";
import ShareScore from "@/components/ShareScore";
import GameLeaderboard from "@/components/GameLeaderboard";

// Maze Chase — an ORIGINAL maze-chase game inspired by the classic genre.
// Original maze layout, original characters: the hero is a small Blaze
// flame; the four chasers are original "shade" sprites in distinct colours
// with simple distinct behaviours. No third-party names, layouts or art.
//
// Rules (v1): pellets +10, corner power orbs +50 and frighten the shades
// for ~7s (level 1) — eaten shades chain 200/400/800/1600. A bonus sun
// fruit appears in the centre periodically for +300. 3 lives; clearing
// every pellet advances a level (faster shades, shorter fright). The page
// sends ONLY the final score; the server decides the tokens
// (10 score = 1 token).

const COLS = 19;
const ROWS = 21;
const TILE = 24;
const W = COLS * TILE;
const H = ROWS * TILE;
const BEST_KEY = "blaze_best_maze_chase";

// # wall · . pellet · o power orb · - shade-house door · G shade house ·
// P hero start · (space) empty corridor
const MAZE = [
  "###################",
  "#o.......#.......o#",
  "#.###.##.#.##.###.#",
  "#.................#",
  "#.##.#.#####.#.##.#",
  "#....#...#...#....#",
  "####.###.#.###.####",
  "####.#.......#.####",
  "####.#.##-##.#.####",
  "#......#GGG#......#",
  "####.#.#####.#.####",
  "####.#.......#.####",
  "####.#.#####.#.####",
  "#........#........#",
  "#.##.###.#.###.##.#",
  "#....#...P...#....#",
  "#.##.#.#####.#.##.#",
  "#....#...#...#....#",
  "#.######.#.######.#",
  "#o...............o#",
  "###################",
];

const DIRS = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
} as const;
type DirName = keyof typeof DIRS;
const DIR_LIST = Object.entries(DIRS) as Array<[DirName, { x: number; y: number }]>;

const SHADES = [
  { name: "Ember", color: "#ef4444", dark: "#7f1d1d" },   // direct chase
  { name: "Frost", color: "#38bdf8", dark: "#075985" },   // ambush ahead
  { name: "Vine", color: "#f472b6", dark: "#831843" },    // flank
  { name: "Dusk", color: "#fb923c", dark: "#7c2d12" },    // shy
];

type Phase = "intro" | "playing" | "done";

interface SaveState {
  status: "idle" | "saving" | "saved" | "guest" | "error";
  tokens?: number;
  message?: string;
}

interface Ent {
  x: number; y: number;
  dir: DirName | null;
  speed: number;
}

interface Ghost extends Ent {
  idx: number;
  want: DirName | null;
  inHouse: boolean;
  releaseAt: number; // ms timestamp (run clock) when it may leave the house
  eyesUntil: number; // ms — returning to house after being eaten
  decidedTile: string;
}

function tileAt(tx: number, ty: number): string {
  if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return "#";
  return MAZE[ty][tx];
}
function isWall(tx: number, ty: number): boolean {
  return tileAt(tx, ty) === "#";
}
function passable(tx: number, ty: number, forGhost: boolean, eyes: boolean): boolean {
  const t = tileAt(tx, ty);
  if (t === "#") return false;
  if (t === "G" && !forGhost) return false;
  if (t === "-" && !forGhost) return false;
  if (t === "-" && forGhost && !eyes) return true;
  return true;
}

export default function MazeChasePage() {
  const [phase, setPhase] = useState<Phase>("intro");
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [signedIn, setSignedIn] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [best, setBest] = useState(0);
  const [ready, setReady] = useState(false);
  const [hud, setHud] = useState({ score: 0, lives: 3, level: 1, pellets: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const submitted = useRef(false);
  // Game session (Security Review C4): one session per round, opened when
  // the round begins, consumed by the round's single submit — never reused.
  const sessionId = useRef<string | null>(null);
  const sessionPromise = useRef<Promise<void> | null>(null);
  const phaseRef = useRef<Phase>("intro");
  phaseRef.current = phase;
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  const G = useRef({
    pellets: new Set<string>(),
    totalPellets: 0,
    pelletsEaten: 0,
    score: 0,
    lives: 3,
    level: 1,
    hero: { x: 9, y: 15, dir: null, speed: 7.2 } as Ent & { want: DirName | null },
    ghosts: [] as Ghost[],
    frightUntil: 0,
    chain: 0,
    fruit: { active: false, x: 9, y: 7, until: 0, nextAt: 0 },
    popups: [] as Array<{ x: number; y: number; text: string; until: number }>,
    freezeUntil: 0,
    banner: "",
    startedAt: 0,
    lastTs: 0,
  });

  /* ---------------- setup ---------------- */
  function buildPellets() {
    const g = G.current;
    g.pellets = new Set<string>();
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const t = MAZE[y][x];
        if (t === "." || t === "o") g.pellets.add(`${x},${y}`);
      }
    }
    g.totalPellets = g.pellets.size;
  }

  function heroSpeed() { return 7.2; }
  function ghostSpeed() {
    const g = G.current;
    return Math.min(7.6, 6.3 + (g.level - 1) * 0.35);
  }
  function frightMs() {
    const g = G.current;
    return Math.max(2500, 7000 - (g.level - 1) * 700);
  }

  function resetPositions(now: number) {
    const g = G.current;
    g.hero.x = 9; g.hero.y = 15; g.hero.dir = null; g.hero.want = null;
    g.hero.speed = heroSpeed();
    const starts: Array<{ x: number; y: number; inHouse: boolean; delay: number }> = [
      { x: 9, y: 7, inHouse: false, delay: 0 },       // Ember starts out, hunting
      { x: 8, y: 9, inHouse: true, delay: 1200 },     // Frost
      { x: 9, y: 9, inHouse: true, delay: 3200 },     // Vine
      { x: 10, y: 9, inHouse: true, delay: 5200 },    // Dusk
    ];
    g.ghosts = starts.map((s, i) => ({
      idx: i, x: s.x, y: s.y, dir: null, want: null,
      speed: ghostSpeed(), inHouse: s.inHouse,
      releaseAt: now + s.delay, eyesUntil: 0, decidedTile: "",
    }));
    g.frightUntil = 0;
    g.chain = 0;
  }

  // Open this round's play session (signed-in players only — guests never
  // submit). Fire-and-forget: the round starts immediately and finish()
  // awaits this promise before submitting. ANY failure (including
  // SESSION_OVERLAP from an abandoned earlier round) leaves the round
  // session-less rather than blocking play; the next round starts clean.
  function beginSession() {
    // Sessions never overlap: if one is already open for this round (e.g.
    // a double-fired start), keep it — a second start would be rejected.
    if (sessionPromise.current) return;
    sessionId.current = null;
    const token = localStorage.getItem("blaze_token");
    if (!token) { sessionPromise.current = null; return; }
    sessionPromise.current = (async () => {
      try {
        const r = await fetch("/api/games/start", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ game: "maze_chase" }),
        });
        const d = await r.json().catch(() => null);
        if (r.ok && d && typeof d.sessionId === "string") sessionId.current = d.sessionId;
      } catch { /* session-less round — never block the game on this */ }
    })();
  }

  function start() {
    const g = G.current;
    beginSession();
    buildPellets();
    g.pelletsEaten = 0;
    g.score = 0;
    g.lives = 3;
    g.level = 1;
    g.popups = [];
    g.fruit = { active: false, x: 9, y: 7, until: 0, nextAt: performance.now() + 12000 };
    g.freezeUntil = 0;
    g.banner = "";
    g.startedAt = performance.now();
    resetPositions(g.startedAt);
    submitted.current = false;
    setSave({ status: "idle" });
    syncHud();
    setPhase("playing");
  }

  function syncHud() {
    const g = G.current;
    setHud((h) => (h.score === g.score && h.lives === g.lives && h.level === g.level && h.pellets === g.pelletsEaten
      ? h
      : { score: g.score, lives: g.lives, level: g.level, pellets: g.pelletsEaten }));
  }

  /* ---------------- movement ---------------- */
  function tryApplyWant(e: Ent & { want: DirName | null }) {
    if (!e.want || e.want === e.dir) return;
    const d = DIRS[e.want];
    // Reversing is always allowed.
    if (e.dir && d.x === -DIRS[e.dir].x && d.y === -DIRS[e.dir].y) {
      e.dir = e.want;
      return;
    }
    // Turning needs to be near the tile centre on the cross axis. The
    // snap target tile itself must be passable too — never snap an entity
    // onto a tile it could not legally occupy.
    const cx = Math.round(e.x), cy = Math.round(e.y);
    if (Math.abs(e.x - cx) < 0.22 && Math.abs(e.y - cy) < 0.22) {
      if (!isWall(cx, cy) && !isWall(cx + d.x, cy + d.y)) {
        e.x = cx; e.y = cy;
        e.dir = e.want;
      }
    }
  }

  // Positions are CENTRE-based: tile t's centre is coordinate t and the
  // tile spans [t - 0.5, t + 0.5]. Converting a position to its tile must
  // therefore be floor(p + 0.5) — a plain Math.floor is off by half a tile
  // and let the centre cross ~0.14 into a wall tile before the probe saw
  // the wall, after which the old stop-snap rounded the centre INTO the
  // wall tile and the sprite came to rest inside the wall (Emmanuel's
  // 3 Dec bug reports, two screenshots). tileOf() is the only correct
  // conversion.
  function tileOf(p: number): number {
    return Math.floor(p + 0.5);
  }

  function stepEntity(e: Ent, dist: number, forGhost: boolean, eyes: boolean) {
    if (!e.dir) return;
    const d = DIRS[e.dir];
    // Defence in depth: if an entity's centre is EVER found inside a
    // blocked tile (any path, any bug), eject it to the nearest passable
    // tile centre before moving — a sprite must never rest inside a wall.
    if (!passable(tileOf(e.x), tileOf(e.y), forGhost, eyes)) {
      const bx = Math.round(e.x), by = Math.round(e.y);
      let best: { x: number; y: number; dd: number } | null = null;
      for (let oy = -2; oy <= 2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          const tx = bx + ox, ty = by + oy;
          if (passable(tx, ty, forGhost, eyes)) {
            const dd = ox * ox + oy * oy;
            if (!best || dd < best.dd) best = { x: tx, y: ty, dd };
          }
        }
      }
      if (best) { e.x = best.x; e.y = best.y; }
    }
    // Resting exactly on a tile centre with a wall ahead: stay put, so a
    // sprite held against a wall rests still instead of creeping/snapping.
    const cx = Math.round(e.x), cy = Math.round(e.y);
    if (Math.abs(e.x - cx) < 0.001 && Math.abs(e.y - cy) < 0.001 && !passable(cx + d.x, cy + d.y, forGhost, eyes)) {
      return;
    }
    let remaining = dist;
    while (remaining > 0) {
      const step = Math.min(remaining, 0.04);
      const nx = e.x + d.x * step;
      const ny = e.y + d.y * step;
      const probeX = tileOf(nx + d.x * 0.36);
      const probeY = tileOf(ny + d.y * 0.36);
      // The centre itself must also never enter a blocked tile.
      if (!passable(probeX, probeY, forGhost, eyes) || !passable(tileOf(nx), tileOf(ny), forGhost, eyes)) {
        // Stop flush at the centre of the tile we are still in — snap
        // ONLY the movement axis (the probe now fires before the centre
        // crosses the tile boundary, so rounding stays in the corridor).
        if (d.x !== 0) e.x = Math.round(e.x); else e.y = Math.round(e.y);
        return;
      }
      e.x = nx; e.y = ny;
      remaining -= step;
    }
  }

  function ghostTarget(gh: Ghost, now: number): { x: number; y: number } {
    const g = G.current;
    const hero = g.hero;
    const hx = Math.round(hero.x), hy = Math.round(hero.y);
    if (now < gh.eyesUntil || (gh.eyesUntil > 0 && Math.round(gh.x) === 9 && Math.round(gh.y) === 9)) {
      return { x: 9, y: 9 };
    }
    if (gh.inHouse) return { x: 9, y: 7 };
    const hd = hero.dir ? DIRS[hero.dir] : { x: 0, y: 0 };
    switch (gh.idx) {
      case 0: return { x: hx, y: hy }; // Ember — direct chase
      case 1: return { x: hx + hd.x * 4, y: hy + hd.y * 4 }; // Frost — ambush ahead
      case 2: { // Vine — flank: mirror Ember's position across the hero
        const ember = g.ghosts[0];
        if (ember) return { x: hx * 2 - Math.round(ember.x), y: hy * 2 - Math.round(ember.y) };
        return { x: hx + 3, y: hy + 3 };
      }
      default: { // Dusk — shy: chase from afar, retreat to a corner when close
        const dx = gh.x - hero.x, dy = gh.y - hero.y;
        if (dx * dx + dy * dy < 64) return { x: 1, y: 19 };
        return { x: hx, y: hy };
      }
    }
  }

  function decideGhost(gh: Ghost, now: number) {
    const cx = Math.round(gh.x), cy = Math.round(gh.y);
    if (Math.abs(gh.x - cx) > 0.09 || Math.abs(gh.y - cy) > 0.09) return;
    const key = `${cx},${cy},${gh.dir}`;
    const frightened = now < G.current.frightUntil && now >= gh.eyesUntil;
    const options = DIR_LIST.filter(([name, d]) => {
      if (gh.dir && name !== gh.dir && d.x === -DIRS[gh.dir].x && d.y === -DIRS[gh.dir].y) {
        // No reversing unless it is the only way out.
        return false;
      }
      return passable(cx + d.x, cy + d.y, true, now < gh.eyesUntil);
    });
    let opts = options;
    if (opts.length === 0 && gh.dir) {
      const rev = DIR_LIST.filter(([, d]) => d.x === -DIRS[gh.dir!].x && d.y === -DIRS[gh.dir!].y);
      opts = rev.filter(([, d]) => passable(cx + d.x, cy + d.y, true, now < gh.eyesUntil));
    }
    if (opts.length === 0) return;
    // Only re-decide at a fresh tile or when blocked ahead.
    const aheadBlocked = !gh.dir || !passable(cx + DIRS[gh.dir].x, cy + DIRS[gh.dir].y, true, now < gh.eyesUntil);
    if (gh.decidedTile === key && !aheadBlocked && opts.some(([n]) => n === gh.dir)) return;
    gh.decidedTile = key;
    gh.x = cx; gh.y = cy;
    if (frightened) {
      gh.dir = opts[Math.floor(Math.random() * opts.length)][0];
      return;
    }
    const target = ghostTarget(gh, now);
    let bestName: DirName = opts[0][0];
    let bestDist = Infinity;
    for (const [name, d] of opts) {
      const tx = cx + d.x, ty = cy + d.y;
      const dist = (tx - target.x) ** 2 + (ty - target.y) ** 2;
      if (dist < bestDist) { bestDist = dist; bestName = name; }
    }
    gh.dir = bestName;
  }

  /* ---------------- game logic ---------------- */
  function eatAtHero(now: number) {
    const g = G.current;
    const tx = Math.round(g.hero.x), ty = Math.round(g.hero.y);
    const key = `${tx},${ty}`;
    if (!g.pellets.has(key)) return;
    const t = tileAt(tx, ty);
    g.pellets.delete(key);
    g.pelletsEaten++;
    if (t === "o") {
      g.score += 50;
      g.frightUntil = now + frightMs();
      g.chain = 0;
      g.popups.push({ x: tx, y: ty, text: "+50", until: now + 800 });
      // Frightened shades reverse.
      for (const gh of g.ghosts) {
        if (gh.dir && now >= gh.eyesUntil) {
          const rev = DIR_LIST.find(([, d]) => d.x === -DIRS[gh.dir!].x && d.y === -DIRS[gh.dir!].y);
          if (rev) { gh.dir = rev[0]; gh.decidedTile = ""; }
        }
      }
    } else {
      g.score += 10;
    }
    if (g.fruit.active && tx === g.fruit.x && ty === g.fruit.y) {
      // handled below (fruit sits on an empty tile, checked separately)
    }
    if (g.pellets.size === 0) {
      g.level++;
      g.banner = `Level ${g.level}!`;
      g.freezeUntil = now + 1400;
      buildPellets();
      // pelletsEaten stays cumulative across levels for the result screen.
      resetPositions(now);
      g.fruit.nextAt = now + 12000;
      g.fruit.active = false;
    }
  }

  function checkFruit(now: number) {
    const g = G.current;
    if (!g.fruit.active && now >= g.fruit.nextAt) {
      g.fruit.active = true;
      g.fruit.until = now + 9000;
    }
    if (g.fruit.active && now > g.fruit.until) {
      g.fruit.active = false;
      g.fruit.nextAt = now + 18000;
    }
    if (g.fruit.active && Math.round(g.hero.x) === g.fruit.x && Math.round(g.hero.y) === g.fruit.y) {
      g.score += 300;
      g.popups.push({ x: g.fruit.x, y: g.fruit.y, text: "+300", until: now + 900 });
      g.fruit.active = false;
      g.fruit.nextAt = now + 18000;
    }
  }

  function checkCollisions(now: number) {
    const g = G.current;
    for (const gh of g.ghosts) {
      const dx = gh.x - g.hero.x, dy = gh.y - g.hero.y;
      if (dx * dx + dy * dy > 0.42) continue;
      if (now < gh.eyesUntil) continue;
      if (now < g.frightUntil) {
        const pts = 200 * 2 ** g.chain;
        g.chain = Math.min(3, g.chain + 1);
        g.score += pts;
        g.popups.push({ x: Math.round(gh.x), y: Math.round(gh.y), text: `+${pts}`, until: now + 900 });
        gh.eyesUntil = now + 2600;
        gh.inHouse = true;
        gh.releaseAt = now + 2600;
        gh.decidedTile = "";
      } else {
        // Hero caught.
        g.lives--;
        syncHud();
        if (g.lives <= 0) {
          void finish();
          return;
        }
        g.banner = "Caught!";
        g.freezeUntil = now + 1200;
        resetPositions(now);
        return;
      }
    }
  }

  function update(now: number, dt: number) {
    const g = G.current;
    if (now < g.freezeUntil) return;
    g.banner = "";
    // Hero
    tryApplyWant(g.hero);
    stepEntity(g.hero, g.hero.speed * dt, false, false);
    eatAtHero(now);
    checkFruit(now);
    // Ghosts
    for (const gh of g.ghosts) {
      if (gh.inHouse && now >= gh.eyesUntil && now < gh.releaseAt && Math.round(gh.y) === 9) {
        // Bob in the house until released.
        gh.y = 9 + Math.sin(now / 280 + gh.idx) * 0.18;
        continue;
      }
      if (gh.inHouse && now >= gh.releaseAt) gh.inHouse = false;
      const frightened = now < g.frightUntil && now >= gh.eyesUntil;
      const speed = now < gh.eyesUntil ? 9.5 : frightened ? ghostSpeed() * 0.55 : ghostSpeed();
      decideGhost(gh, now);
      stepEntity(gh, speed * dt, true, now < gh.eyesUntil);
      if (now >= gh.eyesUntil && gh.eyesUntil > 0 && Math.round(gh.x) === 9 && Math.round(gh.y) === 9) {
        gh.eyesUntil = 0;
      }
    }
    checkCollisions(now);
    g.popups = g.popups.filter((p) => p.until > now);
    syncHud();
  }

  /* ---------------- drawing ---------------- */
  function draw(now: number) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const g = G.current;
    ctx.fillStyle = "#0c0a09";
    ctx.fillRect(0, 0, W, H);

    // Walls
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        if (!isWall(x, y)) continue;
        const px = x * TILE, py = y * TILE;
        ctx.fillStyle = "#1e3a5f";
        ctx.fillRect(px, py, TILE, TILE);
        ctx.fillStyle = "#2b5296";
        // Inner highlight only where a neighbour is open, for a maze feel.
        if (!isWall(x, y + 1)) ctx.fillRect(px, py + TILE - 5, TILE, 5);
        if (!isWall(x, y - 1)) ctx.fillRect(px, py, TILE, 5);
        if (!isWall(x + 1, y)) ctx.fillRect(px + TILE - 5, py, 5, TILE);
        if (!isWall(x - 1, y)) ctx.fillRect(px, py, 5, TILE);
      }
    }
    // House door
    ctx.fillStyle = "#f9a8d4";
    ctx.fillRect(9 * TILE + 3, 8 * TILE + 10, TILE - 6, 4);

    // Pellets
    for (const key of g.pellets) {
      const [x, y] = key.split(",").map(Number);
      const cx = x * TILE + TILE / 2, cy = y * TILE + TILE / 2;
      if (tileAt(x, y) === "o") {
        const r = 7 + Math.sin(now / 180) * 1.6;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = "#fef08a";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(254,240,138,.35)";
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fillStyle = "#fde68a";
        ctx.fill();
      }
    }

    // Bonus sun fruit
    if (g.fruit.active) {
      const cx = g.fruit.x * TILE + TILE / 2, cy = g.fruit.y * TILE + TILE / 2;
      ctx.beginPath();
      ctx.arc(cx, cy + 2, 8, 0, Math.PI * 2);
      ctx.fillStyle = "#f97316";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx - 2.5, cy - 0.5, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#fdba74";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx + 4, cy - 7, 5, 2.6, -0.6, 0, Math.PI * 2);
      ctx.fillStyle = "#22c55e";
      ctx.fill();
    }

    // Hero — Blaze flame
    drawFlame(ctx, g.hero.x * TILE + TILE / 2, g.hero.y * TILE + TILE / 2, g.hero.dir, now);

    // Shades
    const frightened = now < g.frightUntil;
    for (const gh of g.ghosts) {
      drawShade(ctx, gh, frightened && now >= gh.eyesUntil, now < gh.eyesUntil, now);
    }

    // Popups
    ctx.font = "800 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    for (const p of g.popups) {
      ctx.fillStyle = "#4ade80";
      ctx.fillText(p.text, p.x * TILE + TILE / 2, p.y * TILE + 4);
    }

    // Banner / freeze overlay
    if (g.banner || now < g.freezeUntil) {
      ctx.fillStyle = "rgba(12,10,9,.45)";
      ctx.fillRect(0, H / 2 - 34, W, 68);
      ctx.font = "900 26px system-ui, sans-serif";
      ctx.fillStyle = "#facc15";
      ctx.textAlign = "center";
      ctx.fillText(g.banner || "Ready?", W / 2, H / 2 + 9);
    }
    if (phaseRef.current === "intro") {
      ctx.fillStyle = "rgba(12,10,9,.55)";
      ctx.fillRect(0, 0, W, H);
      ctx.font = "900 24px system-ui, sans-serif";
      ctx.fillStyle = "#fafaf9";
      ctx.textAlign = "center";
      ctx.fillText("Eat every pellet.", W / 2, H / 2 - 8);
      ctx.font = "700 15px system-ui, sans-serif";
      ctx.fillStyle = "#d6d3d1";
      ctx.fillText("Don't let the shades catch the flame.", W / 2, H / 2 + 20);
    }
  }

  function drawFlame(ctx: CanvasRenderingContext2D, cx: number, cy: number, dir: DirName | null, now: number) {
    const flick = Math.sin(now / 90) * 1.2;
    const tilt = dir === "left" ? -0.35 : dir === "right" ? 0.35 : 0;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(tilt);
    // Outer flame
    ctx.beginPath();
    ctx.moveTo(0, -11 - flick);
    ctx.bezierCurveTo(6, -4, 9, 1, 9, 5);
    ctx.bezierCurveTo(9, 10.5, 5, 13, 0, 13);
    ctx.bezierCurveTo(-5, 13, -9, 10.5, -9, 5);
    ctx.bezierCurveTo(-9, 1, -6, -4, 0, -11 - flick);
    ctx.fillStyle = "#f97316";
    ctx.fill();
    // Inner flame
    ctx.beginPath();
    ctx.moveTo(0, -4 - flick * 0.6);
    ctx.bezierCurveTo(4, 0, 5.5, 3, 5.5, 6);
    ctx.bezierCurveTo(5.5, 9.5, 3, 11, 0, 11);
    ctx.bezierCurveTo(-3, 11, -5.5, 9.5, -5.5, 6);
    ctx.bezierCurveTo(-5.5, 3, -4, 0, 0, -4 - flick * 0.6);
    ctx.fillStyle = "#facc15";
    ctx.fill();
    // Eyes
    ctx.fillStyle = "#1c0a00";
    ctx.beginPath(); ctx.arc(-2.8, 4.5, 1.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(2.8, 4.5, 1.4, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  function drawShade(ctx: CanvasRenderingContext2D, gh: Ghost, fright: boolean, eyesOnly: boolean, now: number) {
    const cx = gh.x * TILE + TILE / 2, cy = gh.y * TILE + TILE / 2;
    const def = SHADES[gh.idx];
    if (!eyesOnly) {
      const flash = fright && G.current.frightUntil - now < 1800 && Math.floor(now / 220) % 2 === 0;
      ctx.beginPath();
      ctx.moveTo(cx - 9, cy + 10);
      ctx.lineTo(cx - 9, cy - 2);
      ctx.arc(cx, cy - 2, 9, Math.PI, 0);
      ctx.lineTo(cx + 9, cy + 10);
      // Wavy hem
      const wave = Math.floor(now / 160 + gh.idx) % 2 === 0 ? 0 : 2;
      ctx.lineTo(cx + 4.5, cy + 7 + wave);
      ctx.lineTo(cx, cy + 10 - wave);
      ctx.lineTo(cx - 4.5, cy + 7 + wave);
      ctx.closePath();
      ctx.fillStyle = fright ? (flash ? "#f8fafc" : "#2563eb") : def.color;
      ctx.fill();
    }
    if (fright) {
      ctx.fillStyle = "#fde68a";
      ctx.beginPath(); ctx.arc(cx - 3.2, cy - 3, 1.7, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 3.2, cy - 3, 1.7, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 5, cy + 4);
      ctx.lineTo(cx - 2.5, cy + 2);
      ctx.lineTo(cx, cy + 4);
      ctx.lineTo(cx + 2.5, cy + 2);
      ctx.lineTo(cx + 5, cy + 4);
      ctx.stroke();
      return;
    }
    // Eyes look toward travel direction.
    const d = gh.dir ? DIRS[gh.dir] : { x: 0, y: 0 };
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(cx + s * 3.6 + d.x * 1.2, cy - 3 + d.y * 1.2, 2.5, 3.1, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#f8fafc";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx + s * 3.6 + d.x * 2.1, cy - 3 + d.y * 2.1, 1.4, 0, Math.PI * 2);
      ctx.fillStyle = "#1e3a8a";
      ctx.fill();
    }
  }

  /* ---------------- loop + input ---------------- */
  useEffect(() => {
    setBest(Number(localStorage.getItem(BEST_KEY) ?? 0));
    const token = localStorage.getItem("blaze_token");
    if (token) {
      setSignedIn(true);
      fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json())
        .then((d) => { if (d.points) setBalance(d.points.available + d.points.pending); })
        .catch(() => {});
    }
    buildPellets();
    resetPositions(performance.now());
    setReady(true);
    let raf = 0;
    const loop = (ts: number) => {
      const g = G.current;
      const dt = Math.min(0.05, g.lastTs ? (ts - g.lastTs) / 1000 : 0.016);
      g.lastTs = ts;
      if (phaseRef.current === "playing") update(ts, dt);
      draw(ts);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const map: Record<string, DirName> = {
        ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
        w: "up", s: "down", a: "left", d: "right",
        W: "up", S: "down", A: "left", D: "right",
      };
      const dir = map[e.key];
      if (!dir) return;
      e.preventDefault();
      G.current.hero.want = dir;
      if (phaseRef.current === "playing" && !G.current.hero.dir) G.current.hero.dir = dir;
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function onTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    touchStart.current = { x: t.clientX, y: t.clientY };
  }
  function onTouchEnd(e: React.TouchEvent) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x, dy = t.clientY - start.y;
    if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;
    const dir: DirName = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
    G.current.hero.want = dir;
    if (phaseRef.current === "playing" && !G.current.hero.dir) G.current.hero.dir = dir;
  }
  function onDPad(dir: DirName) {
    G.current.hero.want = dir;
    if (phaseRef.current === "playing" && !G.current.hero.dir) G.current.hero.dir = dir;
  }

  /* ---------------- submit ---------------- */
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
    if (!token) { setSave({ status: "guest" }); return; }
    setSave({ status: "saving" });
    // Settle the session opened when this round began (normally resolved
    // long before game over), then take the id for THIS submit only: the
    // first well-formed submit consumes the session, accepted or not, so
    // the id is cleared here and never retried or reused — the next round
    // opens a fresh one in start().
    if (sessionPromise.current) { try { await sessionPromise.current; } catch { /* handled below */ } }
    const sid = sessionId.current;
    sessionId.current = null;
    sessionPromise.current = null;
    try {
      const r = await fetch("/api/games/submit-score", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "maze_chase", score: g.score, ...(sid ? { sessionId: sid } : {}) }),
      });
      const d = await r.json();
      if (!r.ok) {
        const code = typeof d?.error === "string" ? d.error : (typeof d?.code === "string" ? d.code : "");
        if (code === "SESSION_REQUIRED" || code === "SESSION_INVALID" || code === "SESSION_OVERLAP" || code === "SESSION_EXPIRED") {
          throw new Error("session_expired");
        }
        throw new Error("save_failed");
      }
      setSave({ status: "saved", tokens: d.tokensAwarded ?? d.pointsAwarded });
      if (d.totals) setBalance(d.totals.available + d.totals.pending);
    } catch (e) {
      // Human copy only — never surface raw server/network error text or
      // session codes. A session failure just means this round can't be
      // banked; the id is already discarded and the next round starts clean.
      if (e instanceof Error && e.message === "session_expired") {
        setSave({ status: "error", message: "This round's play session expired, so the score couldn't be banked. Your next round starts fresh." });
      } else {
        setSave({ status: "error", message: "Your score couldn't be saved. Check your connection and play again to retry." });
      }
    }
  }

  const finalPellets = hud.pellets;

  return (
    <main className="shell">
      <style>{`
        .shell{width:min(480px,94vw);margin:0 auto;padding:24px 0 48px}
        @media (min-width:900px){ .shell{width:min(720px,94vw)} }
        .mc-canvas{width:100%;height:auto;display:block;border-radius:14px;border:1px solid #292524;touch-action:none;background:#0c0a09}
        .dpad-btn{background:#1c1917;border:1px solid #44403c;color:#fafaf9;border-radius:12px;font-size:19px;font-weight:900;padding:10px 0;min-height:48px;cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
        .dpad-btn:active{background:#292524;transform:scale(.96)}
        .shell button:focus-visible,.shell a:focus-visible{outline:3px solid #facc15;outline-offset:2px;border-radius:8px}
      `}</style>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <a href="/account" style={{ color: "#fb923c", fontWeight: 800, textDecoration: "none" }}>← Lobby</a>
        <div style={{ fontWeight: 800 }}>🔥 BLAZE</div>
        {signedIn ? (
          <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5 }}>
            {balance === null ? "🪙 …" : `🪙 ${balance} pts`}
          </div>
        ) : (
          <a href="/account" style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 999, padding: "6px 12px", fontWeight: 800, color: "#fb923c", fontSize: 13.5, textDecoration: "none" }}>
            🪙 Sign in
          </a>
        )}
      </div>

      <AdSlot placement="top" />

      <div style={{ textAlign: "center", marginTop: 18 }}>
        <div style={{ fontSize: 40 }}>🔥</div>
        <h1 style={{ margin: "4px 0", fontSize: 30 }}>Maze Chase</h1>
        <p style={{ color: "#d6d3d1", margin: 0 }}>Guide the Blaze flame through the maze, eat every pellet, and dodge the shades. 10 score = 1 token.</p>
      </div>

      {phase === "intro" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "center" }}>
          <p style={{ color: "#d6d3d1", lineHeight: 1.55, marginTop: 0 }}>
            Pellets <b style={{ color: "#fafaf9" }}>+10</b>. Corner power orbs <b style={{ color: "#fafaf9" }}>+50</b> turn the shades blue —
            eat them for <b style={{ color: "#fafaf9" }}>200 / 400 / 800 / 1600</b>. A sun fruit appears in the centre for <b style={{ color: "#fafaf9" }}>+300</b>.
            You have <b style={{ color: "#fafaf9" }}>3 lives</b>; clear all pellets to reach the next level.
            Steer with <b style={{ color: "#fafaf9" }}>swipe</b> on mobile or <b style={{ color: "#fafaf9" }}>arrow keys / WASD</b> on desktop.
          </p>
          {best > 0 && <div style={{ color: "#facc15", fontWeight: 800, marginBottom: 12 }}>Your best: {best}</div>}
          <button onClick={start} aria-label="Start game" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, fontSize: 18, padding: "14px 42px", borderRadius: 12, cursor: "pointer" }}>▶ Start game</button>
          {!signedIn && <p style={{ color: "#a8a29e", fontSize: 13.5, marginBottom: 0 }}>Playing as guest — <a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>sign in</a> to bank tokens from your scores.</p>}
        </div>
      )}

      {(phase === "playing" || phase === "done") && (
        <div aria-live="polite" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 16, background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "10px 16px", fontWeight: 800, fontSize: 14.5 }}>
          <span style={{ color: "#fb923c" }}>Score {hud.score}</span>
          <span aria-label={`${hud.lives} lives left`}>Lives {"🔥".repeat(Math.max(0, hud.lives)) || "—"} <span aria-hidden="true">({hud.lives})</span></span>
          <span>Level {hud.level}</span>
        </div>
      )}

      <div style={{ marginTop: 14, position: "relative" }} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <canvas ref={canvasRef} width={W} height={H} className="mc-canvas" role="img" aria-label="Maze Chase game board: guide the Blaze flame to eat every pellet while avoiding the four shades. Steer with swipe, arrow keys, WASD, or the direction buttons below." />
        {!ready && (
          <div role="status" style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#0c0a09", borderRadius: 14, color: "#d6d3d1", fontWeight: 800, fontSize: 16 }}>
            Loading game…
          </div>
        )}
      </div>

      {phase === "playing" && (
        <div role="group" aria-label="Direction controls" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, maxWidth: 240, margin: "14px auto 0" }}>
          <span />
          <button type="button" className="dpad-btn" aria-label="Up" onPointerDown={() => onDPad("up")} onClick={() => onDPad("up")}>↑</button>
          <span />
          <button type="button" className="dpad-btn" aria-label="Left" onPointerDown={() => onDPad("left")} onClick={() => onDPad("left")}>←</button>
          <button type="button" className="dpad-btn" aria-label="Down" onPointerDown={() => onDPad("down")} onClick={() => onDPad("down")}>↓</button>
          <button type="button" className="dpad-btn" aria-label="Right" onPointerDown={() => onDPad("right")} onClick={() => onDPad("right")}>→</button>
        </div>
      )}

      {phase === "done" && (
        <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 22, marginTop: 20, textAlign: "center" }}>
          <div style={{ fontSize: 15, color: "#a8a29e", fontWeight: 700 }}>FINAL SCORE</div>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#fb923c" }}>{hud.score}</div>
          <div style={{ display: "flex", justifyContent: "center", gap: 22, color: "#d6d3d1", fontSize: 14.5, flexWrap: "wrap" }}>
            <span>Level reached <b style={{ color: "#fafaf9" }}>{hud.level}</b></span>
            <span>Pellets eaten <b style={{ color: "#fafaf9" }}>{finalPellets}</b></span>
            <span>Best <b style={{ color: "#fafaf9" }}>{best}</b></span>
          </div>
          <div style={{ marginTop: 16, fontSize: 15.5 }}>
            {save.status === "saving" && <span style={{ color: "#a8a29e" }}>Saving your score…</span>}
            {save.status === "saved" && <><span style={{ color: "#4ade80", fontWeight: 800 }}>+{save.tokens} tokens earned</span><div style={{ color: "#a8a29e", fontSize: 13.5, marginTop: 6 }}>Tokens convert to points automatically once approved</div></>}
            {save.status === "guest" && <span style={{ color: "#facc15" }}><a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in to bank your tokens</a></span>}
            {save.status === "error" && <span style={{ color: "#f87171" }}>{save.message}</span>}
          </div>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", alignItems: "center", flexWrap: "wrap", marginTop: 18 }}>
            <button onClick={start} aria-label="Play again" style={{ background: "#f97316", color: "#1c0a00", border: "none", fontWeight: 900, padding: "12px 26px", borderRadius: 11, cursor: "pointer" }}>Play again</button>
            <a href="/tournament" aria-label="Go to tournament" style={{ background: "#292524", color: "#fafaf9", fontWeight: 800, padding: "12px 22px", borderRadius: 11, textDecoration: "none" }}>Tournament</a>
            <ShareScore game="Maze Chase" score={hud.score} />
          </div>
        </div>
      )}

      {/* Ad counts (Emmanuel, 3 Dec 2026): 14 at ALL times — top 2 + bottom 6 fixed; the two mid seams carry a constant 3 each (below the game panel + below the leaderboard). */}
      <AdSlot placement="mid" count={3} />
      <GameLeaderboard game="maze_chase" />
      <AdSlot placement="mid" count={3} />

      <AdSlot placement="bottom" />
    </main>
  );
}
