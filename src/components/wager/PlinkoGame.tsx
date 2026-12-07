"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import { PLINKO_MODES, plinkoTableCents, type PlinkoMode } from "../../lib/wager/plinko";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "../AdSlot";

// Plinko screen — INSTANT wager game (BC.Game model). DISPLAY + inputs
// only: the stake, mode and rows are sent to POST /api/wager/bet and the
// SERVER derives the ball's path (HMAC_SHA512 fairness), the slot, the
// multiplier and the payout, settling instantly. The client animates the
// ball along the exact path the server returned — it never decides an
// outcome, and a bet is already settled before the ball lands on screen.

type BetResult = { path?: string; slot?: number; multiplier?: number; mode?: string; rows?: number } | null;
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { mode?: string; rows?: number };
  result: BetResult;
  createdAt: string; settledAt: string | null;
};
type Seeds = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/** Max win (Emmanuel, 7 Dec): a settled payout is capped when it equals the
 *  wager-settings cap (limits.maxPayout, from admin_settings
 *  max_payout_points via /api/wager/history — never hardcoded here) AND the
 *  uncapped amount (stake × multiplier, rounded to cents) would have been
 *  higher. A payout that lands exactly on the cap without exceeding it is
 *  not capped. The settle path is untouched — the server already caps. */
function isMaxWin(b: Bet, cap: number): boolean {
  const m = b.result?.multiplier;
  return b.payout > 0 && b.payout >= cap && typeof m === "number"
    && Math.round(b.stake * m * 100) / 100 > cap;
}
const SPEEDS = { normal: 260, fast: 150, hyper: 80 } as const;
type Speed = keyof typeof SPEEDS;

/** Slot chip colour by multiplier value (BC.Game: pink/red outermost ->
 *  orange/yellow -> lime/green -> teal centre), on a log scale. */
function slotColor(cents: number, minC: number, maxC: number): string {
  const lo = Math.log(Math.max(10, minC)), hi = Math.log(Math.max(11, maxC));
  const t = hi > lo ? (Math.log(Math.max(10, cents)) - lo) / (hi - lo) : 0;
  if (t < 0.18) return "#14b8a6";
  if (t < 0.38) return "#22c55e";
  if (t < 0.55) return "#a3e635";
  if (t < 0.7) return "#eab308";
  if (t < 0.85) return "#f97316";
  if (t < 0.95) return "#ef4444";
  return "#ec4899";
}

function fmtMult(cents: number): string {
  const v = cents / 100;
  return `${Number.isInteger(v) ? v.toString() : v.toFixed(2).replace(/0$/, "")}×`;
}

/** Compact chip label (display only — the exact multiplier lives in the
 *  bet result): big values round so the label always fits its slot. */
function fmtChip(cents: number): string {
  const v = cents / 100;
  if (v >= 100) return `${Math.round(v)}×`;
  if (v >= 10) return `${v.toFixed(1).replace(/\.0$/, "")}×`;
  return fmtMult(cents);
}

// ----- the pegboard -----
function Board({ rows, mode, anim, landedSlot }: {
  rows: number; mode: PlinkoMode;
  anim: { path: string; perRow: number; nonce: number; startedAt: number } | null;
  landedSlot: number | null;
}) {
  const table = plinkoTableCents(mode, rows);
  const minC = Math.min(...table), maxC = Math.max(...table);
  const U = 34;
  const W = (rows + 1) * U + 20;
  const cx = W / 2;
  const H = (rows + 0.55) * U + 48;
  // Ball/peg geometry: the ball (r 6) makes CONTACT with one peg (r 3) per
  // row — at a contact its centre is exactly PEG_R + BALL_R above the peg
  // centre — and BOUNCES off it along a lifted arc to the next peg. The
  // curve set below was verified by a numeric sweep (every path shape,
  // rows 8/9/12/16, 0.2%-of-segment sampling): the ball centre never comes
  // closer than the contact distance to any peg, so it touches and
  // deflects at every row and never passes through a peg.
  const PEG_R = 3, BALL_R = 6, CONTACT = PEG_R + BALL_R, LIFT = 12;
  const [, setFrame] = useState(0);
  const animRef = useRef<typeof anim>(null);
  animRef.current = anim;
  const tickRef = useRef(0);

  useEffect(() => {
    if (!anim) return;
    tickRef.current = 0;
    let raf = 0;
    const loop = () => { setFrame((f) => f + 1); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [anim]);

  // Ball position from the animation clock. The drop is a chain of
  // segments between CONTACT POINTS: spawn -> apex peg -> one peg per row
  // (the peg at the ball's cumulative offset, where the next path step
  // deflects it) -> the slot. Segment count = rows + 1, each perRow ms.
  let ball: { x: number; y: number } | null = null;
  let activeSlot: number | null = landedSlot;
  let flashPeg: { x: number; y: number } | null = null;
  if (anim) {
    const cum: number[] = [0];
    let rights = 0;
    for (let r = 1; r <= rows; r++) {
      if (anim.path[r - 1] === "R") rights++;
      cum.push(rights - r / 2);
    }
    const pts: { x: number; y: number }[] = [{ x: cx, y: 0.55 * U - 30 }];
    for (let r = 0; r <= rows - 1; r++) {
      pts.push({ x: cx + cum[r] * U, y: (r + 0.55) * U - CONTACT });
    }
    pts.push({ x: cx + cum[rows] * U, y: (rows + 0.55) * U + 25 });
    const totalSegs = rows + 1;
    const segFloat = Math.max(0, (performance.now() - anim.startedAt) / anim.perRow);
    if (segFloat >= totalSegs) {
      ball = pts[pts.length - 1];
      activeSlot = cum[rows] + rows / 2;
    } else {
      const seg = Math.floor(segFloat);
      const t = segFloat - seg;
      const A = pts[seg], B = pts[seg + 1];
      const ss = t * t * (3 - 2 * t);
      if (seg === 0) {
        // Lead-in: a straight accelerating fall onto the apex peg.
        ball = { x: A.x, y: A.y + (B.y - A.y) * t * t };
      } else if (seg === rows) {
        // Final fall: hop off the last peg, accelerate into the slot.
        ball = { x: A.x + (B.x - A.x) * ss, y: A.y + (B.y - A.y) * t * t - LIFT * Math.sin(Math.PI * t) };
      } else {
        // Peg to peg: smoothstep sideways, lifted arc — the ball springs
        // off the peg it just touched and drops onto the next one.
        ball = { x: A.x + (B.x - A.x) * ss, y: A.y + (B.y - A.y) * t - LIFT * Math.sin(Math.PI * t) };
      }
      if (seg > tickRef.current) {
        tickRef.current = seg;
        if (seg >= 1 && seg <= rows) sfx.tick(seg);
      }
      // Peg reaction: the peg the ball just bounced off flashes briefly.
      if (seg >= 1 && t < 0.4) {
        const c = seg - 1;
        flashPeg = { x: cx + cum[c] * U, y: (c + 0.55) * U };
      }
    }
  }

  // Peg rows 0..rows-1: the apex peg plus one row per deflection. There is
  // deliberately NO peg row below the last contact row — those pegs would
  // sit exactly on the slot centres and the ball would have to pass
  // through one to land; the slots themselves are the guides there.
  const pegs: { x: number; y: number; key: string }[] = [{ x: cx, y: 0.55 * U, key: "0-0" }];
  for (let r = 1; r <= rows - 1; r++) {
    for (let j = 0; j <= r; j++) {
      pegs.push({ x: cx + (j - r / 2) * U, y: (r + 0.55) * U, key: `${r}-${j}` });
    }
  }

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Plinko board, ${rows} rows`} style={{ background: "#0c0a09", borderRadius: 12, display: "block" }}>
        {pegs.map((p) => {
          const hit = flashPeg !== null && Math.abs(p.x - flashPeg.x) < 0.01 && Math.abs(p.y - flashPeg.y) < 0.01;
          return (
            <circle key={p.key} cx={p.x} cy={p.y} r={hit ? 4.4 : PEG_R} fill={hit ? "#facc15" : "#d6d3d1"} opacity="0.9" />
          );
        })}
        {ball && (
          <>
            <circle cx={ball.x} cy={ball.y} r={BALL_R + 3.5} fill="#f97316" opacity="0.3" />
            <circle cx={ball.x} cy={ball.y} r={BALL_R} fill="#fb923c" stroke="#fff7ed" strokeWidth="1.5" />
          </>
        )}
        {!ball && !anim && (
          <circle cx={cx} cy={0.55 * U - CONTACT} r={BALL_R} fill="#fb923c" stroke="#fff7ed" strokeWidth="1.5" opacity="0.9" />
        )}
        {/* Slot chips live INSIDE the SVG so they scale with the board —
            the page can never overflow horizontally at phone width. */}
        {table.map((c, k) => {
          const sx = cx + (k - rows / 2) * U;
          const active = activeSlot === k;
          return (
            <g key={k}>
              <rect x={sx - (U - 3) / 2} y={(rows + 0.55) * U + 10} width={U - 3} height={30} rx={7}
                fill={slotColor(c, minC, maxC)}
                stroke={active ? "#fafaf9" : "none"} strokeWidth={active ? 2.5 : 0} />
              <text x={sx} y={(rows + 0.55) * U + 30.5} textAnchor="middle"
                fontSize={rows >= 15 ? 9 : rows >= 12 ? 10 : 11.5} fontWeight={900} fill="#1c0a00">
                {fmtChip(c)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Yes. Every drop is decided by seeds fixed <b style={{ color: "#fafaf9" }}>before you bet</b>: your active
        server seed&apos;s SHA-256 hash is shown in the Seeds panel before any drop, and the path follows from it
        by a public formula — Blaze cannot steer a ball after seeing your stake, mode or rows.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>hash = HMAC-SHA512(key = server seed, message = client seed + &quot;:&quot; + nonce). The nonce counts up by 1 with every bet under that seed pair.</li>
          <li>Split the hash into 16 groups of 8 hex characters. Each group is a number in [0, 1): below 0.5 the ball falls <b style={{ color: "#fafaf9" }}>left</b> at that row, otherwise <b style={{ color: "#fafaf9" }}>right</b>. One group per row — only the first <i>rows</i> groups are used.</li>
          <li>The slot is simply the number of rights, and the slot&apos;s multiplier in the table for your mode and rows decides the payout (capped at the max win). Every table is priced so a drop returns 97% on average — the 3% house edge.</li>
          <li>Rotate your seeds (Seeds panel) to reveal the old server seed, then check SHA-256(revealed seed) equals the hash shown before, and recompute any past drop from My bets — each bet shows its path, nonce and seeds.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a 12-row High drop paying 6.67×</b>
        <div>Server seed (revealed after rotation): <code>blaze-plinko-example-server-seed</code> — its SHA-256 is <code>b945c4a2b8331b30044740c66f9f04f05aa1fc05ae098b121db3df106e04b72d</code>, the hash that was published before the drop.</div>
        <div>Client seed <code>blaze-plinko-example-client</code>, nonce <code>1</code> → HMAC-SHA512 = <code>4eb88b3f4820ecd23f2ee5e8552ac947a77afa6c3fdcaccd91db3b06329e30f364f342805760311f56230d58388e6ce3e7337b85abfb39dc85fbc3de3917351f</code></div>
        <div>First groups: <code>4eb88b3f</code> = 0.308 → L · <code>4820ecd2</code> = 0.282 → L · <code>3f2ee5e8</code> = 0.247 → L · <code>552ac947</code> = 0.333 → L · <code>a77afa6c</code> = 0.654 → R … the full 12-row path is <code>LLLLRLRLLLLL</code>.</div>
        <div>Rights = 2 → slot 2 → High 12-row multiplier <b style={{ color: "#fafaf9" }}>6.67×</b> — a 100-pt stake pays <b style={{ color: "#fafaf9" }}>667 pts</b>.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a drop?</b> No. Changing the server seed after
        its hash is published would break the SHA-256 check, and the path follows from the seeds by the public
        formula — there is nothing left to adjust. Don&apos;t trust us, verify.
      </p>
    </div>
  );
}

const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20 };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, color: "#fafaf9", padding: "11px 12px", fontSize: 15, fontWeight: 700 };
const label: React.CSSProperties = { color: "#a8a29e", fontSize: 12.5, fontWeight: 800, margin: "0 0 6px" };

export default function PlinkoGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 100, maxPayout: 10000 });
  const [bets, setBets] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [clientSeedDraft, setClientSeedDraft] = useState("");
  const [tab, setTab] = useState<"manual" | "auto">("manual");
  const [stake, setStake] = useState("50");
  const [mode, setMode] = useState<PlinkoMode>("high");
  const [rows, setRows] = useState(12);
  const [speed, setSpeed] = useState<Speed>("fast");
  const [autoStake, setAutoStake] = useState("50");
  const [autoCount, setAutoCount] = useState("");
  const [autoMode, setAutoMode] = useState<PlinkoMode>("high");
  const [autoRows, setAutoRows] = useState(12);
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoPlaced, setAutoPlaced] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [anim, setAnim] = useState<{ path: string; perRow: number; nonce: number; startedAt: number } | null>(null);
  const [landedSlot, setLandedSlot] = useState<number | null>(null);
  const [lastResult, setLastResult] = useState<{ bet: Bet } | null>(null);
  const [openBet, setOpenBet] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });

  const autoRun = useRef(false);
  const landedResolver = useRef<(() => void) | null>(null);
  const idem = useRef<string>(newKey());

  const boardRows = tab === "auto" && autoOn ? autoRows : tab === "auto" ? autoRows : rows;
  const boardMode = tab === "auto" ? autoMode : mode;

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, {
      ...init, cache: "no-store",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}`, ...(init?.headers ?? {}) },
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=plinko");
    if (res.ok) {
      setBets((data.bets ?? []) as Bet[]);
      if (data.limits) setLimits(data.limits as Limits);
      if (typeof data.balance === "number") onBalance(data.balance);
    }
  }, [api, onBalance]);

  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds");
    if (res.ok) {
      setSeeds(data as Seeds);
      setClientSeedDraft((data as Seeds).clientSeed);
    }
  }, [api]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); void loadSeeds(); } }, [token, loadHistory, loadSeeds]);
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  // Instant Bet (shared with Limbo — one blaze-instant setting across games).
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);

  /** One full drop: server bet -> animate the returned path -> land. */
  const dropOnce = useCallback(async (stakePts: number, m: PlinkoMode, r: number): Promise<Bet | null> => {
    idem.current = newKey();
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "plinko", stake: stakePts, idempotencyKey: idem.current, params: { mode: m, rows: r } }),
    });
    if (!res.ok) {
      setError(typeof data.error === "string" ? data.error : "Could not place the bet");
      return null;
    }
    const bet = data.bet as Bet;
    const path = bet.result?.path ?? "";
    if (bet.state === "placed" || !path) {
      setError("The drop could not be settled — check My bets in a moment");
      void loadHistory();
      return null;
    }
    setLandedSlot(null);
    setLastResult(null);
    if (instantOn) {
      // Instant Bet: no drop animation at all — the settled result applies
      // the moment the server answers. The outcome was computed server-side
      // either way; instant only skips the client animation.
      const slot = bet.result?.slot ?? null;
      setLandedSlot(slot);
      setLastResult({ bet });
      sfx.land(bet.payout > bet.stake);
      if (typeof data.balance === "number") onBalance(data.balance);
      void loadHistory();
      void loadSeeds();
      return bet;
    }
    const perRow = SPEEDS[speed];
    const startedAt = performance.now();
    setAnim({ path, perRow, nonce: bet.nonce ?? 0, startedAt });
    await new Promise<void>((resolve) => {
      landedResolver.current = resolve;
      setTimeout(resolve, perRow * (r + 1) + 450); // safety net if the tab throttles rAF (drop = rows + 1 segments)
    });
    landedResolver.current = null;
    setAnim(null);
    const slot = bet.result?.slot ?? null;
    setLandedSlot(slot);
    setLastResult({ bet });
    sfx.land(bet.payout > bet.stake);
    if (typeof data.balance === "number") onBalance(data.balance);
    void loadHistory();
    void loadSeeds();
    return bet;
  }, [api, speed, instantOn, loadHistory, loadSeeds, onBalance]);

  // The board signals landing by the animation timeout in dropOnce; the
  // resolver fires from a matching timer here so the visual and the flow
  // stay in step even while the component re-renders.
  useEffect(() => {
    if (!anim) return;
    const t = setTimeout(() => { landedResolver.current?.(); }, anim.perRow * (anim.path.length + 1) + 420);
    return () => clearTimeout(t);
  }, [anim]);

  async function manualBet() {
    if (busy || autoOn) return;
    const s = Number(stake);
    if (!Number.isInteger(s) || s < limits.minStake || s > limits.maxStake) {
      setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake.toLocaleString()}`);
      return;
    }
    setError("");
    setBusy(true);
    try { await dropOnce(s, mode, rows); } finally { setBusy(false); }
  }

  async function startAuto() {
    if (autoOn || busy) return;
    const s = Number(autoStake);
    if (!Number.isInteger(s) || s < limits.minStake || s > limits.maxStake) {
      setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake.toLocaleString()}`);
      return;
    }
    const count = autoCount.trim() === "" ? 0 : Number(autoCount);
    if (!Number.isInteger(count) || count < 0) { setError("Number of bets must be 0 (∞) or a whole number"); return; }
    setError("");
    autoRun.current = true;
    setAutoOn(true);
    setAutoPlaced(0);
    setAutoMsg("Auto Bet running…");
    let placed = 0;
    try {
      while (autoRun.current && (count === 0 || placed < count)) {
        const bet = await dropOnce(s, autoMode, autoRows);
        if (!bet) break;
        placed++;
        setAutoPlaced(placed);
        if (bet.payout > 0 && bet.payout >= limits.maxPayout) { /* cap reached is fine, keep going */ }
      }
    } finally {
      autoRun.current = false;
      setAutoOn(false);
      setAutoMsg(`Auto Bet stopped · ${placed} Bets`);
    }
  }

  function stopAuto() {
    autoRun.current = false;
  }

  async function saveClientSeed() {
    const v = clientSeedDraft.trim();
    if (!v) { setError("Client seed cannot be empty"); return; }
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ clientSeed: v }) });
    if (!res.ok) { setError(typeof data.error === "string" ? data.error : "Could not save the client seed"); return; }
    setError("");
    void loadSeeds();
  }

  async function rotateSeeds() {
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: JSON.stringify({}) });
    if (!res.ok) { setError(typeof data.error === "string" ? data.error : "Could not rotate seeds"); return; }
    setError("");
    void loadSeeds();
    void loadHistory();
  }

  const adjustStake = useCallback((fn: (n: number) => number) => {
    setStake((cur) => {
      const n = Number(cur);
      const base = Number.isFinite(n) && n > 0 ? n : limits.minStake;
      return String(Math.max(limits.minStake, Math.min(limits.maxStake, Math.round(fn(base)))));
    });
  }, [limits]);

  // HotKeys (BC.Game): A = half stake, S = double stake, Space = bet.
  useEffect(() => {
    if (!hotkeysOn) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
      if (e.key === "a" || e.key === "A") adjustStake((n) => n / 2);
      else if (e.key === "s" || e.key === "S") adjustStake((n) => n * 2);
      else if (e.key === " " && tab === "manual") { e.preventDefault(); void manualBet(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeysOn, adjustStake, tab, stake, mode, rows, busy, autoOn, limits]);

  const sessionBets = bets.filter((b) => Date.parse(b.createdAt) >= statsSince && b.state !== "placed");
  const liveStats = {
    profit: sessionBets.reduce((a, b) => a + (b.payout - b.stake), 0),
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    wins: sessionBets.filter((b) => b.payout > b.stake).length,
    losses: sessionBets.filter((b) => b.payout <= b.stake).length,
  };

  const modeTabs = (value: PlinkoMode, set: (m: PlinkoMode) => void, disabled: boolean) => (
    <div style={{ display: "flex", gap: 6 }} role="tablist" aria-label="Game mode">
      {PLINKO_MODES.map((m) => (
        <button key={m} type="button" role="tab" aria-selected={value === m} disabled={disabled} onClick={() => set(m)}
          style={{ flex: 1, padding: "9px 4px", borderRadius: 10, border: 0, fontWeight: 900, fontSize: 13.5, cursor: disabled ? "default" : "pointer", background: value === m ? "#f97316" : "#292524", color: value === m ? "#1c0a00" : "#fafaf9", opacity: disabled ? 0.6 : 1 }}>
          {m === "nightmare" ? "🌙 Nightmare" : m === "high" ? "🔥 High" : "Regular"}
        </button>
      ))}
    </div>
  );

  const rowsSlider = (value: number, set: (n: number) => void, disabled: boolean) => (
    <div>
      <p style={label}>Rows: <span style={{ color: "#fafaf9" }}>{value}</span></p>
      <input type="range" min={8} max={16} step={1} value={value} disabled={disabled} aria-label="Rows"
        onChange={(e) => set(Number(e.target.value))} style={{ width: "100%", accentColor: "#f97316" }} />
      <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 11, fontWeight: 700 }}><span>8</span><span>16</span></div>
    </div>
  );

  const stakeField = (value: string, set: (v: string) => void, disabled: boolean) => (
    <div>
      <p style={label}>Amount (pts)</p>
      <div style={{ display: "flex", gap: 6 }}>
        <input style={{ ...input, flex: 1 }} inputMode="numeric" value={value} disabled={disabled} aria-label="Bet amount in points"
          onChange={(e) => set(e.target.value.replace(/[^0-9]/g, ""))} />
        <button type="button" disabled={disabled} aria-label="Half amount" onClick={() => { const n = Number(value); if (n > 0) set(String(Math.max(limits.minStake, Math.floor(n / 2)))); }}
          style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 13px", fontWeight: 900, cursor: "pointer" }}>½</button>
        <button type="button" disabled={disabled} aria-label="Double amount" onClick={() => { const n = Number(value); if (n > 0) set(String(Math.min(limits.maxStake, n * 2))); }}
          style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 13px", fontWeight: 900, cursor: "pointer" }}>2×</button>
      </div>
      <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
        {[10, 50, 100].map((q) => (
          <button key={q} type="button" disabled={disabled} onClick={() => set(String(q))}
            style={{ flex: 1, background: "#0c0a09", color: "#d6d3d1", border: "1px solid #292524", borderRadius: 8, padding: "6px 0", fontWeight: 800, fontSize: 12.5, cursor: "pointer" }}>{q}</button>
        ))}
      </div>
    </div>
  );

  if (!token) {
    return (
      <div>
        <div style={{ ...card, textAlign: "center" }}>
          <div style={{ fontSize: 34 }} aria-hidden="true">🔴</div>
          <h2 style={{ margin: "8px 0 6px" }}>Sign in to play Plinko</h2>
          <p style={{ color: "#d6d3d1", lineHeight: 1.6, margin: "0 auto 16px", maxWidth: 430 }}>
            Drop a ball through the pegs and watch it bounce. Where it lands decides your multiplier — the edges pay big, the middle plays safe.
          </p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Sign in / Create account</a>
        </div>
        <div style={card}>
          <h3 style={{ margin: 0 }}>🎯 Fairness — is Plinko rigged?</h3>
          <FairnessContent />
        </div>
      </div>
    );
  }

  const resultBet = lastResult?.bet;
  const profit = resultBet ? resultBet.payout - resultBet.stake : 0;

  return (
    <div>
      <div style={{ ...card, marginTop: 18 }}>
        {/* stage header: speed tabs */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ fontWeight: 900 }}>🔴 Plinko</div>
          <div style={{ display: "flex", gap: 6 }} role="tablist" aria-label="Animation speed">
            {(Object.keys(SPEEDS) as Speed[]).map((s) => (
              <button key={s} type="button" role="tab" aria-selected={speed === s} onClick={() => setSpeed(s)}
                style={{ padding: "6px 12px", borderRadius: 999, border: 0, fontWeight: 800, fontSize: 12.5, cursor: "pointer", background: speed === s ? "#facc15" : "#292524", color: speed === s ? "#1c0a00" : "#fafaf9" }}>
                {s === "normal" ? "Normal" : s === "fast" ? "Fast" : "Hyper"}
              </button>
            ))}
          </div>
        </div>

        <style>{`@keyframes plinkoinstpulse{0%,100%{opacity:1}50%{opacity:.35}}.plinko-inst-pulse{animation:plinkoinstpulse .45s ease-in-out infinite}`}</style>
        <div style={{ marginTop: 14 }}>
          <Board rows={boardRows} mode={boardMode} anim={anim ? { ...anim } : null} landedSlot={anim ? null : landedSlot} />
        </div>

        <div style={{ minHeight: 30, marginTop: 12, textAlign: "center" }} aria-live="polite">
          {anim && <span style={{ fontWeight: 800, color: "#facc15" }}>Ball dropping…</span>}
          {!anim && busy && instantOn && <span className="plinko-inst-pulse" style={{ fontWeight: 800, color: "#facc15" }}>Dropping…</span>}
          {!anim && !(busy && instantOn) && resultBet && (
            <span style={{ fontWeight: 900, color: profit > 0 ? "#22c55e" : "#f43f5e" }}>
              Slot {resultBet.result?.slot} · {resultBet.result?.multiplier}× — {isMaxWin(resultBet, limits.maxPayout) ? "Max win · " : ""}{resultBet.payout > 0 ? `paid ${resultBet.payout.toLocaleString()} pts` : "no payout"}
              {profit !== 0 ? ` (${profit > 0 ? "+" : ""}${profit.toLocaleString()})` : ""}
            </span>
          )}
          {!anim && !(busy && instantOn) && !resultBet && <span style={{ color: "#a8a29e", fontWeight: 700 }}>Set your amount, mode and rows, then drop a ball.</span>}
        </div>

        {/* bet panel */}
        <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
          {(["manual", "auto"] as const).map((m) => (
            <button key={m} type="button" onClick={() => setTab(m)} aria-pressed={tab === m}
              style={{ flex: 1, padding: "10px 0", borderRadius: 11, border: 0, fontWeight: 900, cursor: "pointer", background: tab === m ? "#f97316" : "#292524", color: tab === m ? "#1c0a00" : "#fafaf9" }}>
              {m === "manual" ? "Manual" : "Auto"}
            </button>
          ))}
        </div>

        {tab === "manual" && (
          <div style={{ display: "grid", gap: 14, marginTop: 14 }}>
            {stakeField(stake, setStake, busy || autoOn)}
            <div>
              <p style={label}>Game Mode</p>
              {modeTabs(mode, setMode, busy || autoOn)}
            </div>
            {rowsSlider(rows, setRows, busy || autoOn)}
            <button type="button" onClick={() => void manualBet()} disabled={busy || autoOn || !!anim}
              style={{ background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 15, fontSize: 16, fontWeight: 900, cursor: "pointer", opacity: busy || anim ? 0.65 : 1 }}>
              {anim ? "Dropping…" : "Bet"}
            </button>
            <p style={{ color: "#a8a29e", fontSize: 12.5, margin: 0, textAlign: "center" }}>Betting with points you don&apos;t have isn&apos;t possible — stakes run {limits.minStake}–{limits.maxStake.toLocaleString()} pts, max win {limits.maxPayout.toLocaleString()} pts per drop.</p>
          </div>
        )}

        {tab === "auto" && (
          <div style={{ display: "grid", gap: 14, marginTop: 14 }}>
            {stakeField(autoStake, setAutoStake, autoOn)}
            <div>
              <p style={label}>Number of Bets (0 = ∞)</p>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCount} disabled={autoOn} aria-label="Number of bets"
                  onChange={(e) => setAutoCount(e.target.value.replace(/[^0-9]/g, ""))} placeholder="0" />
                {["", "10", "100"].map((v) => (
                  <button key={v || "inf"} type="button" disabled={autoOn} onClick={() => setAutoCount(v)}
                    style={{ background: autoCount === v ? "#facc15" : "#292524", color: autoCount === v ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>{v === "" ? "∞" : v}</button>
                ))}
              </div>
            </div>
            <div>
              <p style={label}>Game Mode</p>
              {modeTabs(autoMode, setAutoMode, autoOn)}
            </div>
            {rowsSlider(autoRows, setAutoRows, autoOn)}
            {!autoOn ? (
              <button type="button" onClick={() => void startAuto()} disabled={busy}
                style={{ background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 15, fontSize: 16, fontWeight: 900, cursor: "pointer" }}>Start Auto Bet</button>
            ) : (
              <button type="button" onClick={stopAuto}
                style={{ background: "#ef4444", color: "#fff", border: 0, borderRadius: 12, padding: 15, fontSize: 16, fontWeight: 900, cursor: "pointer" }}>Stop Auto Bet</button>
            )}
            <p style={{ color: "#a8a29e", fontSize: 12.5, margin: 0, textAlign: "center" }} aria-live="polite">
              {autoOn ? `Auto Bet running… ${autoPlaced} placed` : autoMsg || "Auto Bet is optional and should be used responsibly, in line with your limits."}
            </p>
          </div>
        )}

        {error && <div role="alert" style={{ background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca", borderRadius: 12, padding: "11px 14px", fontWeight: 700, marginTop: 14 }}>{error}</div>}

        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
          <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
        </div>
        <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
          <span>⚡ Instant Bet</span>
          <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
        </button>
      </div>

      {/* Mid-page ads (Emmanuel, 3 Dec): 3 units above My bets, mounted
          inside the component between the game panel and the My bets
          section — never inside the gameplay surface. Page total:
          2 top + 3 here + 3 shell seam + 6 bottom = 14. */}
      <AdSlot placement="mid" count={3} />

      {/* ----- seeds panel ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 6px" }}>🎲 Seeds — provably fair</h3>
        <p style={{ color: "#a8a29e", fontSize: 13, margin: "0 0 12px" }}>
          Your active server seed stays secret, but its SHA-256 hash is fixed and shown here before you bet.
          Rotate the pair to reveal the old seed and verify every past drop yourself.
        </p>
        {seeds ? (
          <div style={{ display: "grid", gap: 10, fontSize: 13 }}>
            <div style={{ wordBreak: "break-all" }}><span style={{ color: "#a8a29e", fontWeight: 700 }}>Active server seed hash: </span><code>{seeds.serverSeedHash}</code></div>
            <div><span style={{ color: "#a8a29e", fontWeight: 700 }}>Next nonce: </span>{seeds.nextNonce}</div>
            <div>
              <p style={label}>Client seed</p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input style={{ ...input, flex: "2 1 200px", width: "auto" }} value={clientSeedDraft} maxLength={64} onChange={(e) => setClientSeedDraft(e.target.value)} aria-label="Client seed" />
                <button type="button" onClick={() => void saveClientSeed()} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 18px", fontWeight: 900, cursor: "pointer" }}>Save</button>
                <button type="button" onClick={() => setClientSeedDraft(newKey().slice(0, 16))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>🎲 Random</button>
              </div>
              <p style={{ color: "#a8a29e", fontSize: 12, margin: "6px 0 0" }}>Saving a new client seed after bets have been placed rotates the server seed too — the old one is revealed below.</p>
            </div>
            {seeds.lastRevealed?.serverSeed && (
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", wordBreak: "break-all", display: "grid", gap: 4 }}>
                <b>Last revealed pair</b>
                <div>Server seed: <code>{seeds.lastRevealed.serverSeed}</code></div>
                <div>Its hash: <code>{seeds.lastRevealed.serverSeedHash}</code></div>
                <div>Client seed: <code>{seeds.lastRevealed.clientSeed}</code> · bets made: {seeds.lastRevealed.bets}</div>
              </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" onClick={() => void rotateSeeds()} style={{ background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 10, padding: "10px 18px", fontWeight: 900, cursor: "pointer" }}>Rotate seeds (reveal old server seed)</button>
              <button type="button" onClick={() => setSeedOpen(true)} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "10px 18px", fontWeight: 900, cursor: "pointer" }}>🌱 Seed Setting</button>
            </div>
          </div>
        ) : (
          <div style={{ color: "#a8a29e" }}>Loading seeds…</div>
        )}
      </div>

      {/* ----- my bets: last 20, exactly 15 rows visible in a scroll box,
              BC.Game Game | Multiplier | Profit design (Emmanuel's rule) ----- */}
      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "0 0 10px" }}>
          <h3 style={{ margin: 0 }}>My bets</h3>
          <a href="/verify" style={{ color: "#fb923c", fontWeight: 800, fontSize: 13.5, textDecoration: "none" }}>Verify your bet →</a>
        </div>
        {bets.length === 0 && <div style={{ color: "#a8a29e" }}>No Plinko bets yet — your drops will appear here. Your full history lives in Profile.</div>}
        {bets.length > 0 && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 76px 92px", gap: 8, padding: "0 12px 8px", color: "#a8a29e", fontSize: 12, fontWeight: 800 }} aria-hidden="true">
              <span>Game</span><span style={{ textAlign: "right" }}>Multiplier</span><span style={{ textAlign: "right" }}>Profit</span>
            </div>
            <div style={{ maxHeight: 984, overflowY: "auto", display: "grid", gap: 6, alignContent: "start" }}>
              {bets.slice(0, 20).map((b) => {
                const p = b.payout - b.stake;
                return (
                  <div key={b.id}>
                    <button type="button" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id}
                      style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1fr 76px 92px", gap: 8, alignItems: "center", width: "100%", height: 60, boxSizing: "border-box", background: "#0c0a09", borderRadius: 10, padding: "0 12px", fontWeight: 800 }}>
                      <span style={{ minWidth: 0, overflow: "hidden", whiteSpace: "nowrap" }}>
                        <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>🔴 Plinko</span>
                        <span style={{ display: "block", color: "#a8a29e", fontSize: 11, fontWeight: 700, textTransform: "capitalize", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {b.params?.mode ?? "—"} · {b.params?.rows ?? "—"} rows · {new Date(b.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </span>
                      <span style={{ textAlign: "right" }}>
                        {b.result?.multiplier !== undefined ? `${b.result.multiplier}×` : "…"}
                        {isMaxWin(b, limits.maxPayout) && <span style={{ display: "block", fontSize: 10, fontWeight: 900, color: "#facc15", letterSpacing: 0.5 }}>MAX WIN</span>}
                      </span>
                      <span style={{ textAlign: "right", color: p > 0 ? "#22c55e" : p < 0 ? "#f43f5e" : "#a8a29e" }}>{p > 0 ? "+" : ""}{p.toLocaleString()}</span>
                    </button>
                    {openBet === b.id && (
                      <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 6, background: "#0c0a09", borderRadius: 10, padding: "10px 12px", display: "grid", gap: 4, wordBreak: "break-all" }}>
                        <div>Stake: {b.stake} pts · Payout: {b.payout} pts{isMaxWin(b, limits.maxPayout) && <span style={{ color: "#facc15", fontWeight: 900 }}> · Max win</span>}</div>
                        <div>Path: <code>{b.result?.path ?? "—"}</code> → slot {b.result?.slot ?? "—"}</div>
                        <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                        <div>Server seed hash (at bet time): <code>{b.serverSeedHash}</code></div>
                        <div>Revealed server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : <span style={{ color: "#a8a29e" }}>revealed when you rotate seeds</span>}</div>
                        <div style={{ color: "#a8a29e" }}>{new Date(b.createdAt).toLocaleString()}</div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ----- settings sheet ----- */}
      {sheet && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Settings">
          <div onClick={() => setSheet(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, background: "#1c1917", borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, maxHeight: "84vh", overflowY: "auto", maxWidth: 640, margin: "0 auto", boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <b style={{ fontSize: 17 }}>Settings</b>
              <button type="button" onClick={() => setSheet(false)} aria-label="Close settings" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "6px 0 8px" }}>HELP</div>
            <div style={{ display: "grid", gap: 8 }}>
              {[
                { id: "what", label: "What Game Is This?" },
                { id: "fairness", label: "Fairness" },
                { id: "max", label: "Max Profits" },
              ].map((tp) => (
                <div key={tp.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                  <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                    <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "›"}</span>
                  </button>
                  {topic === tp.id && tp.id === "what" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Plinko is a ball-drop game. Set your amount, pick a Game Mode (Regular, High or Nightmare) and
                      choose 8–16 rows, then Bet — a ball drops through the triangular pegboard, bouncing left or
                      right at every peg, and lands in one of the slots at the bottom. The slot pays its multiplier
                      on your stake: the middle slots play safe, the edges pay big. Nightmare has the wildest edges
                      and the thinnest middle. Every drop is instant and provably fair.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single drop can pay is {limits.maxPayout.toLocaleString()} pts — a 10-pt stake landing
                      a 1000× slot pays exactly that, and bigger stakes are capped there too. Stakes run from{" "}
                      {limits.minStake} to {limits.maxStake.toLocaleString()} pts.
                    </p>
                  )}
                </div>
              ))}
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>GAME</div>
            <div style={{ display: "grid", gap: 8 }}>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setSfxOn(!sfxOn)} aria-pressed={sfxOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>🔊 Sound Effects</span>
                  <span style={{ background: sfxOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{sfxOn ? "On" : "Off"}</span>
                </button>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setHotkeysOn(!hotkeysOn)} aria-pressed={hotkeysOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⌨️ HotKeys</span>
                  <span style={{ background: hotkeysOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{hotkeysOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half bet amount · S = double bet amount · Space = bet. Works when you are not typing in a field. Off by default.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: the landing slot shows the moment the server answers — no ball-drop animation. Off: the ball bounces peg to peg as usual. The result itself is decided on the server either way.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>SEED</div>
            <button type="button" onClick={() => { setSheet(false); setSeedOpen(true); }} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9" }}>
              <span>🌱 Seed Setting</span><span aria-hidden="true">›</span>
            </button>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Plinko%20on%20Blaze%20%E2%80%94%20drop%20a%20ball%2C%20the%20edges%20pay%20up%20to%201000%C3%97%2C%20and%20every%20drop%20is%20provably%20fair.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fplinko" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>🔗 Share</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}

      {/* ----- live stats popup ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live Stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(92vw, 430px)", background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <b style={{ fontSize: 17 }}>Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Plinko · this session</div>
            <div style={{ background: "#0c0a09", borderRadius: 14, padding: 16, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700 }}>Profit</div>
                <div style={{ fontWeight: 900, fontSize: 17, color: liveStats.profit > 0 ? "#22c55e" : liveStats.profit < 0 ? "#ef4444" : "#fafaf9" }}>{liveStats.profit > 0 ? "+" : ""}{liveStats.profit.toLocaleString()} pts</div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700, marginTop: 14 }}>Wagered</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.wagered.toLocaleString()} pts</div>
              </div>
              <div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700 }}>WIN</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.wins}</div>
                <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 700, marginTop: 14 }}>LOSE</div>
                <div style={{ fontWeight: 900, fontSize: 17 }}>{liveStats.losses}</div>
              </div>
            </div>
            <button type="button" onClick={() => setStatsSince(Date.now())} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 14 }}>↻ Reset stats</button>
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Plinko bets from when this page opened, or from the last reset. A drop counts as a win when it pays more than the stake.</div>
          </div>
        </div>
      )}

      {/* ----- seed setting sheet (shared, Part 34) ----- */}
      <SeedSettingSheet token={token ?? ""} open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadSeeds(); void loadHistory(); }} />
    </div>
  );
}
