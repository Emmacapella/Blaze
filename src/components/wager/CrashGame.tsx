"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import { SITE_URL } from "../../lib/site";
import AdSlot from "../AdSlot";

// Crash screen — SHARED ROUNDS (BC.Game model). DISPLAY ONLY: rounds run
// on a permanent server-side schedule whether anyone bets or not. Every
// number that matters (round timing, stakes accepted, outcomes, payouts,
// balances) comes from the server. The client never knows a live round's
// crash point or seed; both are revealed only after the round crashes,
// and the history section below lets anyone recompute a finished round.

type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  roundNumber: number | null;
  params: { autoCashoutCents?: number; slot?: string };
  result: { crashPoint?: number; cashedOutAt?: number | null; reason?: string; round?: number } | null;
  serverSeedHash: string;
  round: { crashPoint: number; revealedServerSeed: string | null } | null;
  createdAt: string; settledAt: string | null;
};
type RoundView = {
  number: number; phase: "betting" | "flying" | "crashed";
  bettingOpensAt: string; startedAt: string; crashedAt: string; serverSeedHash: string;
};
type FeedRow = { name: string; stake: number; payout: number; state: string; cashedOutAt: number | null; maxWin: boolean };
type StateData = {
  round: RoundView; bettable: { number: number; startedAt: string };
  recentCrashes: { number: number; crashPoint: number }[];
  myBets: Bet[]; feed: FeedRow[]; balance: number;
  limits: { minStake: number; maxStake: number; maxPayout: number }; serverNow: number;
};
type HistRound = {
  number: number; crashPoint: number; serverSeedHash: string;
  revealedServerSeed: string; startedAt: string; crashedAt: string;
};
type TableRow = {
  name: string; roundNumber: number | null; stake: number; payout: number;
  profit: number; state: string; multiplier: number | null; crashPoint: number | null; at: string;
  maxWin: boolean;
};
type Tables = { history: TableRow[]; highRollers: TableRow[]; biggestWin: TableRow | null };
type Analysis = {
  total: number;
  ranges: { label: string; count: number; pct: number; maxStreak: number }[];
  latest: { number: number; crashPoint: number }[];
};
type CoLabel = { id: number; name: string; mult: number; maxWin: boolean };

const GROWTH = 0.12;
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

// ----- in-browser verification (decides nothing; recomputes a REVEALED seed) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256HexStr(s: string): Promise<string> {
  return hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function crashFromSeed(seed: string, round: number): Promise<number> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(seed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`crash:${round}`));
  const digest = hexOf(sig);
  const r = parseInt(digest.slice(0, 13), 16) / 2 ** 52;
  return Math.min(1000, Math.max(1, Math.floor((0.97 / (1 - r)) * 100) / 100));
}

// ----- smooth display clock -----
// The state poll lands about once a second and its server timestamp is
// stale by the network latency, which swings wildly on mobile data. The
// old code recomputed the clock offset from every poll, so the displayed
// multiplier TELEPORTED whenever latency changed (Emmanuel, 29 Nov 2026:
// "it is skipping… suddenly you just see that it is already over 2 odds").
// This clock anchors to each poll but only SLEWS toward new estimates —
// it advances at real-time rate, speeds up or slows down by at most ~35%
// to correct, and never jumps or runs backwards.
type Clock = { anchorServer: number; anchorPerf: number; display: number; lastPerf: number };
const newClock = (): Clock => ({ anchorServer: 0, anchorPerf: 0, display: 0, lastPerf: 0 });
function anchorClock(c: Clock, serverNow: number) {
  c.anchorServer = serverNow;
  c.anchorPerf = performance.now();
  if (!c.display) { c.display = serverNow; c.lastPerf = c.anchorPerf; }
}
function tickClock(c: Clock): number {
  if (!c.anchorServer) return Date.now();
  const perf = performance.now();
  const raw = c.anchorServer + (perf - c.anchorPerf);
  if (!c.display) { c.display = raw; c.lastPerf = perf; return raw; }
  const dt = Math.max(0, perf - c.lastPerf);
  c.lastPerf = perf;
  let next = c.display + dt;
  if (raw > next) next = Math.min(raw, next + dt * 0.35 + 2);
  else if (raw < next) next = Math.max(raw, next - dt * 0.35);
  if (next < c.display) next = c.display;
  c.display = next;
  return next;
}
/** Instant (unslewed) server-time estimate for panel logic at poll rate. */
function peekClock(c: Clock): number {
  if (!c.anchorServer) return Date.now();
  return c.anchorServer + (performance.now() - c.anchorPerf);
}

// The stage (curve, big multiplier, countdown, status) as its own small
// component driven by requestAnimationFrame, so the heavy page around it
// never re-renders at frame rate and the flight climbs smoothly.
function StageDisplay({ round, flash, topCrash, clock, labels }: {
  round: RoundView | null;
  flash: { number: number; crashPoint: number } | null;
  topCrash: { number: number; crashPoint: number } | null;
  clock: React.RefObject<Clock>;
  labels: CoLabel[];
}) {
  const [, setFrame] = useState(0);
  useEffect(() => {
    let alive = true;
    let raf = 0;
    const loop = () => { if (!alive) return; setFrame((f) => f + 1); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => { alive = false; cancelAnimationFrame(raf); };
  }, []);

  const t = clock.current ? tickClock(clock.current) : Date.now();
  const startedMs = round ? Date.parse(round.startedAt) : 0;
  const crashedMs = round ? Date.parse(round.crashedAt) : 0;
  const phase: "betting" | "flying" | "crashed" = !round ? "betting" : t < startedMs ? "betting" : t < crashedMs ? "flying" : "crashed";
  const flightSec = round ? Math.max(0, (crashedMs - startedMs) / 1000) : 0;
  const elapsed = phase === "flying" || phase === "crashed" ? Math.min(Math.max(0, (t - startedMs) / 1000), flightSec) : 0;
  const mult = Math.exp(GROWTH * elapsed);
  const countdown = phase === "betting" && round ? Math.max(0, Math.ceil((startedMs - t) / 1000)) : 0;
  const justCrashed = phase === "betting" && !!flash && !!topCrash && flash.number === topCrash.number && round !== null && flash.number === round.number - 1 ? flash : null;
  const stageColor = phase === "crashed" ? "#f43f5e" : phase === "flying" ? (mult >= 5 ? "#22c55e" : mult >= 2 ? "#a3e635" : "#f97316") : "#a8a29e";

  const curve = (() => {
    const tEnd = phase === "betting" ? 0 : elapsed;
    const W = 600, H = 300, tMax = Math.max(8, tEnd * 1.1), mMax = Math.max(2, Math.exp(GROWTH * tEnd) * 1.15);
    const xy = (tt: number) => ({ x: (tt / tMax) * W, y: H - (Math.log(Math.exp(GROWTH * tt)) / Math.log(mMax)) * H });
    const pts: string[] = [];
    for (let i = 0; i <= 60; i++) {
      const q = xy((tEnd * i) / 60);
      pts.push(`${q.x.toFixed(1)},${q.y.toFixed(1)}`);
    }
    const head = xy(tEnd);
    const prev = xy(tEnd * 0.94);
    // Screen-space slope of the curve at the head; the 🚀 glyph points
    // up-right by default (-45deg), so rotate by slope + 45.
    const angle = tEnd > 0 ? (Math.atan2(head.y - prev.y, head.x - prev.x) * 180) / Math.PI + 45 : -45;
    const trail = [0.78, 0.86, 0.93].map((f) => xy(tEnd * f));
    return { W, H, d: pts.join(" "), hx: head.x, hy: head.y, angle, trail };
  })();

  return (
    <>
      <div style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${curve.W} ${curve.H}`} width="100%" role="img" aria-label="Multiplier curve" style={{ background: "#0c0a09", borderRadius: 12, display: "block" }}>
        <defs>
          <linearGradient id="crashGrad" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%" stopColor="#f97316" />
            <stop offset="55%" stopColor="#a3e635" />
            <stop offset="100%" stopColor="#22c55e" />
          </linearGradient>
        </defs>
        {curve.d && <polyline points={curve.d} fill="none" stroke={phase === "crashed" ? "#f43f5e" : "url(#crashGrad)"} strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" style={{ filter: `drop-shadow(0 0 6px ${stageColor})` }} />}
        {phase !== "betting" && (
          <>
            {curve.trail.map((tp, i) => (
              <circle key={i} cx={tp.x} cy={tp.y} r={3 + i * 1.6} fill={stageColor} opacity={0.14 + i * 0.12} />
            ))}
            <circle cx={curve.hx} cy={curve.hy} r="12" fill={stageColor} opacity="0.35" />
            {phase === "flying" && (
              <circle cx={curve.hx} cy={curve.hy} r="12" fill="none" stroke={stageColor} strokeWidth="2">
                <animate attributeName="r" values="12;24" dur="1.1s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="0.55;0" dur="1.1s" repeatCount="indefinite" />
              </circle>
            )}
            <circle cx={curve.hx} cy={curve.hy} r="4.5" fill="#ffffff" />
            {phase === "flying" && (
              <text x={curve.hx} y={curve.hy} fontSize="27" textAnchor="middle" dominantBaseline="central" transform={`rotate(${curve.angle.toFixed(1)} ${curve.hx.toFixed(1)} ${curve.hy.toFixed(1)})`} style={{ pointerEvents: "none" }}>🚀</text>
            )}
          </>
        )}
        {phase === "crashed" && [0, 45, 90, 135, 180, 225, 270, 315].map((a) => {
          const rad = (a * Math.PI) / 180;
          return <line key={a} x1={curve.hx + 11 * Math.cos(rad)} y1={curve.hy + 11 * Math.sin(rad)} x2={curve.hx + 21 * Math.cos(rad)} y2={curve.hy + 21 * Math.sin(rad)} stroke="#f43f5e" strokeWidth="3" strokeLinecap="round" />;
        })}
      </svg>
      {/* cash-out labels (item 5): float at the stage's right edge as
          players cash out; the parent caps the list at ~5 and expires
          each after a few seconds */}
      {labels.map((l, i) => (
        <div key={l.id} className="co-label" style={{ position: "absolute", right: 8, top: 8 + i * 26, background: "rgba(41,37,36,0.92)", color: "#d6d3d1", borderRadius: 999, padding: "3px 10px", fontSize: 12, fontWeight: 800, pointerEvents: "none", whiteSpace: "nowrap" }}>
          {l.name} {l.maxWin ? <span style={{ color: "#4ade80" }}>Max win</span> : <span style={{ color: "#4ade80" }}>@{l.mult.toFixed(2)}</span>}
        </div>
      ))}
      </div>
      <div style={{ fontSize: 34, fontWeight: 900, color: stageColor, marginTop: 2, lineHeight: 1.1 }} aria-live="polite">
        {phase === "betting" ? `${countdown}` : `${mult.toFixed(2)}×`}
      </div>
      <div style={{ minHeight: 20, fontWeight: 800, fontSize: 14.5 }}>
        {phase === "betting" && (round
          ? justCrashed
            ? `💥 Round #${justCrashed.number} crashed at ${justCrashed.crashPoint.toFixed(2)}× — Round #${round.number} starts in ${countdown}s`
            : `Round #${round.number} starts in ${countdown}s — place your bet`
          : "Loading rounds…")}
        {phase === "flying" && `🚀 Round #${round?.number} is flying…`}
        {phase === "crashed" && `💥 Round #${round?.number} crashed at ${mult.toFixed(2)}×`}
      </div>
      <div style={{ color: "#a8a29e", fontSize: 11, marginTop: 2, display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Round #{round?.number} fairness hash: <code>{round?.serverSeedHash ? `${round.serverSeedHash.slice(0, 28)}…` : "…"}</code>
        </span>
        <a href="/verify" style={{ color: "#facc15", fontWeight: 800, textDecoration: "underline", flexShrink: 0 }}>Verify your bet</a>
      </div>
    </>
  );
}

type AutoCfg = {
  stake: string; cashout: string; count: string;
  onWinMode: "reset" | "inc"; onWinPct: string;
  onLossMode: "reset" | "inc"; onLossPct: string;
  stopWin: string; stopLoss: string;
};
type AutoSession = {
  id: string; placedRounds: Set<number>; betIds: Map<string, { stake: number; counted: boolean }>;
  placedCount: number; profit: number; baseStake: number; nextStake: number;
};

// Fixed-height internal scroll box for the bet-table lists (the standing
// pattern): exactly 15 rows visible, the rest scroll inside the box.
// Height is measured from a rendered row at runtime, so it holds at any
// width. expandedFirst: pass true when row 1 may be expanded taller —
// the second row is measured instead.
function ScrollBox15({ gap, expandedFirst, children }: { gap: number; expandedFirst?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.children.length === 0) return;
    const idx = expandedFirst && el.children.length > 1 ? 1 : 0;
    const rowH = (el.children[idx] as HTMLElement).offsetHeight;
    if (rowH > 0) setH(15 * rowH + 14 * gap);
  }, [children, gap, expandedFirst]);
  return <div ref={ref} style={{ display: "grid", gap, maxHeight: h ?? 640, overflowY: "auto" }}>{children}</div>;
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
        <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
          <p style={{ margin: 0 }}>
            Yes. Every round&apos;s crash point is decided <b style={{ color: "#fafaf9" }}>before the round starts</b> and cannot be
            changed after bets are placed. Blaze cannot move a crash point to make a player lose, and no result is
            calculated after the game begins — it already exists, locked to a hash you can see in advance.
          </p>
          <div>
            <b style={{ color: "#fafaf9" }}>How it works</b>
            <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
              <li>Before a round is created, the server generates a secret seed for it and publishes the seed&apos;s SHA-256 hash immediately — you can see it under the stage while the round runs, before it crashes.</li>
              <li>The crash point comes from that seed by a public formula: HMAC-SHA256(seed, &quot;crash:&quot; + round number), take the first 13 hex digits ÷ 2<sup>52</sup> to get r, then crash = floor(0.97 ÷ (1 − r) × 100) ÷ 100 — never below 1.00×, never above 1000×. The 0.97 is the house edge: about 3 in 100 rounds bust instantly at 1.00×.</li>
              <li>When the round crashes, the seed is revealed in Round History above. Check that SHA-256(revealed seed) equals the hash that was published before the round — then recompute the crash point yourself with the Verify button, the form above, or any HMAC tool.</li>
            </ol>
          </div>
          <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
            <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — Round #70 (crashed at 1.89×)</b>
            <div>Hash published before the round: <code>dfdab1dd1c9f69cffb514a5a18a3bc1952055d989de7d9f3ba852b705439dca6</code></div>
            <div>Seed revealed after the crash: <code>8f27cab263f2da970c3d1af529929b091c937a6efa7c299688ef405c6dcbc4d6</code> — its SHA-256 is exactly the hash above.</div>
            <div>HMAC-SHA256(seed, &quot;crash:70&quot;) = <code>7d3c05c35db90c853abbf627371dff1ec055a73f1947f023dce3587c37197134</code></div>
            <div>First 13 hex digits: <code>7d3c05c35db90</code> = 2,203,147,971,189,648 → r = 2,203,147,971,189,648 ÷ 2<sup>52</sup> ≈ 0.4892</div>
            <div>0.97 ÷ (1 − 0.4892) ≈ 1.899 → rounded down → <b style={{ color: "#fafaf9" }}>1.89×</b> — the exact crash point of Round #70.</div>
          </div>
          <p style={{ margin: 0 }}>
            <b style={{ color: "#fafaf9" }}>Can the platform manipulate a round?</b> No. Changing the seed after its hash is
            published would break the SHA-256 check, and the crash point follows from the seed by the public formula —
            there is nothing left to adjust. That is what &quot;provably fair&quot; means here: don&apos;t trust us, verify.
          </p>
          <a href="/verify" style={{ justifySelf: "start", background: "#facc15", color: "#1c0a00", fontWeight: 900, padding: "10px 18px", borderRadius: 11, textDecoration: "none" }}>Verify your bet →</a>
        </div>
  );
}

export default function CrashGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [st, setSt] = useState<StateData | null>(null);
  const [rounds, setRounds] = useState<HistRound[]>([]);
  const [history, setHistory] = useState<Bet[]>([]);
  const [tab, setTab] = useState<"mine" | "rounds" | "all" | "top">("mine");
  const [roundsTab, setRoundsTab] = useState<"history" | "analysis">("history");
  const [roundsLimit, setRoundsLimit] = useState(30);
  const roundsLimitRef = useRef(30);
  const [tables, setTables] = useState<Tables>({ history: [], highRollers: [], biggestWin: null });
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [detail, setDetail] = useState<number | null>(null);
  const [detailBets, setDetailBets] = useState<TableRow[] | null>(null);
  const [copied, setCopied] = useState("");
  const [coLabels, setCoLabels] = useState<CoLabel[]>([]);
  const [winnerBanner, setWinnerBanner] = useState<{ name: string; payout: number; round: number } | null>(null);
  const historyCardRef = useRef<HTMLDivElement | null>(null);
  const prevFeedRef = useRef<{ round: number; states: Map<string, string> }>({ round: 0, states: new Map() });
  const feedSnapRef = useRef<{ round: number; rows: FeedRow[] }>({ round: 0, rows: [] });
  const [stake, setStake] = useState("50");
  const [auto, setAuto] = useState("");
  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", cashout: "2.00", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  const [sideBetOn, setSideBetOn] = useState(() => { try { return localStorage.getItem("blaze-sidebet") === "on"; } catch { return false; } });
  const [sideStake, setSideStake] = useState("25");
  const [sideAuto, setSideAuto] = useState("");
  const [sideBusy, setSideBusy] = useState(false);
  const sideIdem = useRef<string | null>(null);
  useEffect(() => { try { localStorage.setItem("blaze-sidebet", sideBetOn ? "on" : "off"); } catch { /* private mode */ } }, [sideBetOn]);
  const sfxPlayedRef = useRef<Set<string>>(new Set());
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  const [topic, setTopic] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flash, setFlash] = useState<{ number: number; crashPoint: number } | null>(null);
  const [openRound, setOpenRound] = useState<number | null>(null);
  const [openBet, setOpenBet] = useState<string | null>(null);
  // My bets scroll box: sized from the MEASURED first-row height so
  // exactly 15 rows are visible at whatever height rows render at on
  // this device (rows wrap taller on narrow phones). 15 rows + 14 gaps.
  const mineBoxRef = useRef<HTMLDivElement>(null);
  const [mineBoxH, setMineBoxH] = useState<number | null>(null);
  useEffect(() => {
    const el = mineBoxRef.current;
    if (!el || el.children.length === 0) return;
    const rowH = (el.children[0] as HTMLElement).offsetHeight;
    if (rowH > 0) setMineBoxH(15 * rowH + 14 * 6);
  }, [tab, history]);
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});
  const [vSeed, setVSeed] = useState("");
  const [vRound, setVRound] = useState("");
  const [vResult, setVResult] = useState("");
  const clock = useRef<Clock>(newClock());
  const idemKey = useRef<string | null>(null);
  const lastCrashNum = useRef(0);
  const session = useRef<AutoSession | null>(null);
  const placing = useRef(false);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBalance = useCallback((n: unknown) => {
    if (typeof n === "number") onBalance(n);
  }, [onBalance]);

  const syncClock = (serverNow: unknown) => { if (typeof serverNow === "number") anchorClock(clock.current, serverNow); };

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history");
    if (res.ok) setHistory((data.bets as Bet[]).filter((b) => b.game === "crash"));
  }, [api]);

  const loadTables = useCallback(async () => {
    const { res, data } = await api("/api/wager/crash-bets");
    if (res.ok) setTables(data as Tables);
  }, [api]);

  const loadAnalysis = useCallback(async () => {
    try {
      const res = await fetch("/api/wager/crash-analysis", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setAnalysis(data as Analysis);
    } catch { /* analysis is best-effort */ }
  }, []);

  const loadRounds = useCallback(async () => {
    try {
      const res = await fetch(`/api/wager/crash-rounds?limit=${roundsLimitRef.current}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setRounds(data.rounds as HistRound[]);
    } catch { /* history is best-effort */ }
  }, []);

  // "Show More" in Rounds → History: page back 30 rounds at a time.
  function showMoreRounds() {
    const next = roundsLimitRef.current + 30;
    roundsLimitRef.current = next;
    setRoundsLimit(next);
    void (async () => {
      try {
        const res = await fetch(`/api/wager/crash-rounds?limit=${next}`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (res.ok) setRounds(data.rounds as HistRound[]);
      } catch { /* best-effort */ }
    })();
  }

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);

  // ----- auto-bet engine (client-orchestrated over the normal bet endpoint) -----
  const stopAuto = useCallback((msg: string) => {
    session.current = null;
    setAutoOn(false);
    setAutoMsg(msg);
  }, []);

  const reconcileAuto = useCallback((hist: Bet[], lim: { minStake: number; maxStake: number }) => {
    const s = session.current;
    if (!s) return;
    let changed = false;
    for (const b of hist) {
      const rec = s.betIds.get(b.id);
      if (rec && !rec.counted && b.state !== "placed") {
        rec.counted = true;
        s.profit += b.payout - rec.stake;
        // BC.Game progression: after a win/loss, the next stake either
        // resets to the base amount or increases by the configured %.
        const won = b.payout > rec.stake;
        const mode = won ? autoCfg.onWinMode : autoCfg.onLossMode;
        const pct = Number(won ? autoCfg.onWinPct : autoCfg.onLossPct);
        let next = mode === "inc" && Number.isFinite(pct) && pct > 0
          ? Math.round(rec.stake * (1 + pct / 100))
          : s.baseStake;
        next = Math.min(lim.maxStake, Math.max(lim.minStake, next));
        s.nextStake = next;
        changed = true;
      }
    }
    if (changed) setAutoStats({ placed: s.placedCount, profit: s.profit, nextStake: s.nextStake });
    const sw = Number(autoCfg.stopWin);
    if (autoCfg.stopWin.trim() && Number.isFinite(sw) && sw > 0 && s.profit >= sw) {
      stopAuto(`Stopped — session profit reached ${s.profit} pts (stop-on-win ${sw}).`);
      return;
    }
    const sl = Number(autoCfg.stopLoss);
    if (autoCfg.stopLoss.trim() && Number.isFinite(sl) && sl > 0 && -s.profit >= sl) {
      stopAuto(`Stopped — session loss reached ${-s.profit} pts (stop-on-loss ${sl}).`);
    }
  }, [autoCfg, stopAuto]);

  const tryAutoBet = useCallback(async (data: StateData) => {
    const s = session.current;
    if (!s || placing.current) return;
    const target = data.bettable.number;
    if (s.placedRounds.has(target)) return;
    const count = Number(autoCfg.count);
    if (autoCfg.count.trim() && Number.isFinite(count) && count > 0 && s.placedCount >= count) {
      stopAuto(`Done — placed ${s.placedCount} auto bets.`);
      return;
    }
    const stakeN = s.nextStake;
    const cashN = Number(autoCfg.cashout);
    if (!Number.isInteger(stakeN) || stakeN < data.limits.minStake || stakeN > data.limits.maxStake || !Number.isFinite(cashN) || cashN < 1.01) {
      stopAuto("Stopped — check the auto-bet settings.");
      return;
    }
    if (typeof data.balance === "number" && stakeN > data.balance) {
      stopAuto(`Stopped — the next stake (${stakeN} pts) is more than your balance.`);
      return;
    }
    placing.current = true;
    try {
      const { res, data: out } = await api("/api/wager/bet", {
        method: "POST",
        body: JSON.stringify({ game: "crash", stake: stakeN, idempotencyKey: `auto-${s.id}-${target}`.slice(0, 64), params: { autoCashout: cashN } }),
      });
      if (out.balance !== undefined) applyBalance(out.balance);
      if (res.ok && out.bet) {
        s.placedRounds.add(target);
        s.betIds.set(out.bet.id, { stake: stakeN, counted: false });
        s.placedCount += 1;
        setAutoStats({ placed: s.placedCount, profit: s.profit, nextStake: s.nextStake });
      } else if (res.status === 409 && out.bet) {
        s.placedRounds.add(target); // already on that round — never double-bet
        if (!s.betIds.has(out.bet.id)) { s.betIds.set(out.bet.id, { stake: stakeN, counted: false }); s.placedCount += 1; }
      } else {
        stopAuto(`Stopped — ${out.error || "bet rejected"}.`);
      }
    } catch {
      // network hiccup: the idempotency key makes the next poll's retry safe
    }
    placing.current = false;
  }, [api, applyBalance, autoCfg, stopAuto]);

  const poll = useCallback(async () => {
    const { res, data } = await api("/api/wager/state?game=crash");
    if (!res.ok) { if (res.status === 503) setError(data.error || "Wagering is temporarily unavailable"); return; }
    syncClock(data.serverNow);
    applyBalance(data.balance);
    setSt(data as StateData);
    const top = (data.recentCrashes as { number: number; crashPoint: number }[])[0];
    if (top && lastCrashNum.current && top.number > lastCrashNum.current) setFlash(top);
    if (top) lastCrashNum.current = Math.max(lastCrashNum.current, top.number);
    if (session.current) { void tryAutoBet(data as StateData); }
  }, [api, applyBalance, tryAutoBet]);

  useEffect(() => {
    if (!token) return;
    void poll(); void loadRounds(); void loadHistory(); void loadTables(); void loadAnalysis();
    const p = setInterval(() => { void poll(); }, 1000);
    const r = setInterval(() => { void loadRounds(); void loadHistory(); void loadTables(); void loadAnalysis(); }, 5000);
    return () => { clearInterval(p); clearInterval(r); };
  }, [token, poll, loadRounds, loadHistory, loadTables, loadAnalysis]);

  useEffect(() => { if (session.current) reconcileAuto(history, st?.limits ?? { minStake: 10, maxStake: 1000 }); }, [history, st?.limits, reconcileAuto]);

  // ----- actions -----
  async function place() {
    if (!st) return;
    setError(""); setBusy(true);
    if (!idemKey.current) idemKey.current = newKey();
    try {
      const params: Record<string, unknown> = {};
      if (auto.trim()) params.autoCashout = Number(auto);
      const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "crash", stake: Number(stake), idempotencyKey: idemKey.current, params }) });
      if (res.ok || res.status === 409 || res.status === 400 || res.status === 403) idemKey.current = null;
      if (data.balance !== undefined) applyBalance(data.balance);
      syncClock(data.serverNow);
      if (!res.ok) setError(data.error || "Could not place bet");
      else sfx.click();
      void poll();
    } catch { setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  // Side Bet placement (item 2): same endpoint, same bettable round, with
  // params.slot = "side" and its own idempotency key. Settlement and
  // cash-out are the ordinary per-bet paths — cashOut(betId) serves both.
  async function placeSide() {
    if (!st) return;
    setError(""); setSideBusy(true);
    if (!sideIdem.current) sideIdem.current = newKey();
    try {
      const params: Record<string, unknown> = { slot: "side" };
      if (sideAuto.trim()) params.autoCashout = Number(sideAuto);
      const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "crash", stake: Number(sideStake), idempotencyKey: sideIdem.current, params }) });
      if (res.ok || res.status === 409 || res.status === 400 || res.status === 403) sideIdem.current = null;
      if (data.balance !== undefined) applyBalance(data.balance);
      syncClock(data.serverNow);
      if (!res.ok) setError(data.error || "Could not place side bet");
      else sfx.click();
      void poll();
    } catch { setError("Network problem — tap again to retry safely"); }
    setSideBusy(false);
  }

  async function cashOut(betId: string) {
    setBusy(true); setError("");
    try {
      const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId }) });
      if (data.balance !== undefined) applyBalance(data.balance);
      syncClock(data.serverNow);
      if (!res.ok) setError(data.error || "Cash-out failed");
      else { sfxPlayedRef.current.add(betId); sfx.cashout(); }
      void poll(); void loadHistory();
    } catch { setError("Network problem — try again"); }
    setBusy(false);
  }

  function startAuto() {
    setAutoMsg("");
    const cashN = Number(autoCfg.cashout);
    if (!Number.isFinite(cashN) || cashN < 1.01) { setAutoMsg("Auto mode needs an auto cash-out of at least 1.01×."); return; }
    const stakeN = Number(autoCfg.stake);
    const lim = st?.limits ?? { minStake: 10, maxStake: 1000 };
    if (!Number.isInteger(stakeN) || stakeN < lim.minStake || stakeN > lim.maxStake) { setAutoMsg(`Stake must be a whole number between ${lim.minStake} and ${lim.maxStake} pts.`); return; }
    session.current = { id: newKey().slice(0, 24), placedRounds: new Set(), betIds: new Map(), placedCount: 0, profit: 0, baseStake: stakeN, nextStake: stakeN };
    setAutoStats({ placed: 0, profit: 0, nextStake: stakeN });
    setAutoOn(true);
    if (st) void tryAutoBet(st);
  }

  async function verifyRound(r: HistRound) {
    setVerifyOut((v) => ({ ...v, [r.number]: "Checking…" }));
    try {
      const [hash, crash] = await Promise.all([sha256HexStr(r.revealedServerSeed), crashFromSeed(r.revealedServerSeed, r.number)]);
      const ok = hash === r.serverSeedHash && Math.abs(crash - r.crashPoint) < 0.001;
      setVerifyOut((v) => ({ ...v, [r.number]: ok ? `✓ Verified — recomputed crash ${crash.toFixed(2)}× and the seed hashes to the value published before the round.` : `✗ Mismatch — recomputed ${crash.toFixed(2)}×, hash ${hash === r.serverSeedHash ? "matches" : "DIFFERS"}.` }));
    } catch { setVerifyOut((v) => ({ ...v, [r.number]: "Verification needs a modern browser (WebCrypto)." })); }
  }

  async function verifyCustom() {
    const n = Number(vRound);
    if (!vSeed.trim() || !Number.isInteger(n) || n <= 0) { setVResult("Enter a revealed server seed and a round number."); return; }
    try {
      const [hash, crash] = await Promise.all([sha256HexStr(vSeed.trim()), crashFromSeed(vSeed.trim(), n)]);
      setVResult(`Round #${n}: crash point ${crash.toFixed(2)}× · sha256(seed) = ${hash}`);
    } catch { setVResult("Verification needs a modern browser (WebCrypto)."); }
  }

  // ----- display derivation (panel logic at poll rate; the animated
  // stage lives in StageDisplay on its own smooth clock) -----
  const round = st?.round ?? null;
  const phase = round?.phase ?? "betting";
  const startedMs = round ? Date.parse(round.startedAt) : 0;
  const crashedMsPanel = round ? Date.parse(round.crashedAt) : 0;
  const elapsedEst = phase === "flying"
    ? Math.min(Math.max(0, (peekClock(clock.current) - startedMs) / 1000), Math.max(0, (crashedMsPanel - startedMs) / 1000))
    : 0;
  const mult = phase === "flying" ? Math.exp(GROWTH * elapsedEst) : 1;

  // Bet slots (item 2): main = slot absent or 'main'; side = 'side'.
  const slotOf = (b: Bet) => (b.params?.slot === "side" ? "side" : "main");
  const myLiveBet = st?.myBets.find((b) => b.state === "placed" && b.roundNumber === round?.number && slotOf(b) === "main") ?? null;
  const myNextBet = st?.myBets.find((b) => b.state === "placed" && b.roundNumber === st?.bettable.number && slotOf(b) === "main") ?? null;
  const myLiveSideBet = st?.myBets.find((b) => b.state === "placed" && b.roundNumber === round?.number && slotOf(b) === "side") ?? null;
  const myNextSideBet = st?.myBets.find((b) => b.state === "placed" && b.roundNumber === st?.bettable.number && slotOf(b) === "side") ?? null;
  const limits = st?.limits ?? { minStake: 10, maxStake: 1000, maxPayout: 10000 };
  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const sideStakeNum = Number(sideStake);
  const sideStakeOk = Number.isInteger(sideStakeNum) && sideStakeNum >= limits.minStake && sideStakeNum <= limits.maxStake;

  const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18 };
  const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", color: "#fafaf9", border: "2px solid #44403c", borderRadius: 10, padding: "11px 12px", fontSize: 16, fontWeight: 700 };
  const chip = (cp: number): React.CSSProperties => ({ background: cp < 2 ? "#3f1d1d" : "#14532d", color: cp < 2 ? "#fca5a5" : "#86efac", borderRadius: 999, padding: "4px 10px", fontWeight: 800, fontSize: 12.5, whiteSpace: "nowrap" });
  const tabBtn = (active: boolean): React.CSSProperties => ({ flex: 1, background: active ? "#f97316" : "#292524", color: active ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" });
  // BC.Game history face (Emmanuel's standard): header Game | Multiplier |
  // Profit; spacious rounded card rows — icon + name left, multiplier
  // centred, profit right (wins green with +, losses plain with −).
  const histHead: React.CSSProperties = { display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 8, color: "#a8a29e", fontSize: 12, fontWeight: 800, padding: "0 14px", marginBottom: 8 };
  const histRow: React.CSSProperties = { display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 8, alignItems: "center", background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 14.5, fontWeight: 700 };
  const histIcon: React.CSSProperties = { width: 38, height: 38, borderRadius: 10, background: "#292524", display: "grid", placeItems: "center", fontSize: 19, flexShrink: 0 };
  const profitCell = (profit: number): { text: string; color: string } =>
    profit > 0 ? { text: `+${profit.toLocaleString()} pts`, color: "#22c55e" } : profit < 0 ? { text: `−${Math.abs(profit).toLocaleString()} pts`, color: "#e7e5e4" } : { text: "0 pts", color: "#a8a29e" };

  // Sound effects on settle transitions the polls reveal (auto cash-outs
  // and busts; manual cash-out marks its bet id first so it never doubles).
  useEffect(() => {
    for (const b of st?.myBets ?? []) {
      if ((b.state === "cashed_out" || b.state === "busted") && !sfxPlayedRef.current.has(b.id)) {
        sfxPlayedRef.current.add(b.id);
        if (b.state === "cashed_out") sfx.cashout(); else sfx.crash();
      }
    }
  }, [st?.myBets]);

  // Cash-out labels (item 5): watch the feed across polls for rows that
  // transition INTO cashed_out during a flight and float a label for each.
  useEffect(() => {
    if (!st) return;
    const prev = prevFeedRef.current;
    if (prev.round !== st.round.number) { prev.round = st.round.number; prev.states = new Map(); }
    const next = new Map<string, string>();
    for (const f of st.feed) {
      const k = `${f.name}|${f.stake}`;
      next.set(k, f.state);
      const was = prev.states.get(k);
      if (was && was !== "cashed_out" && f.state === "cashed_out" && f.cashedOutAt) {
        const id = Date.now() + Math.random();
        const label: CoLabel = { id, name: f.name, mult: f.cashedOutAt, maxWin: f.maxWin };
        setCoLabels((ls) => [...ls.slice(-4), label]);
        setTimeout(() => setCoLabels((ls) => ls.filter((l) => l.id !== id)), 4200);
      }
    }
    prev.states = next;
  }, [st]);

  // Winner banner (item 4): when the round rolls over, the just-crashed
  // round's biggest payout (from the last feed snapshot of that round)
  // becomes the banner; it stays until the next round ends.
  useEffect(() => {
    if (!st) return;
    const snap = feedSnapRef.current;
    if (snap.round && st.round.number > snap.round) {
      const winners = snap.rows.filter((f) => f.state === "cashed_out" && f.payout > 0);
      if (winners.length) {
        const topRow = winners.reduce((a, b) => (b.payout > a.payout ? b : a));
        setWinnerBanner({ name: topRow.name, payout: topRow.payout, round: snap.round });
      } else {
        setWinnerBanner(null);
      }
    }
    if (st.round.number >= snap.round) feedSnapRef.current = { round: st.round.number, rows: st.feed };
  }, [st]);

  // Round detail modal (item 3): settled bets for the clicked round.
  async function openDetail(n: number) {
    setDetail(n);
    setDetailBets(null);
    setCopied("");
    const { res, data } = await api(`/api/wager/crash-bets?round=${n}`);
    if (res.ok) setDetailBets((data.bets as TableRow[]) ?? []);
    else setDetailBets([]);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(""), 1600);
    } catch { /* clipboard unavailable — the text stays selectable */ }
  }

  function verifyFromModal(r: HistRound) {
    setDetail(null);
    // The verifier lives in the Rounds → History sub-tab now (the old
    // standalone Round History card is gone): switch to it, expand the
    // round there, run the verifier and scroll to the tables card.
    setTab("rounds");
    setRoundsTab("history");
    setOpenRound(r.number);
    void verifyRound(r);
    requestAnimationFrame(() => historyCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  // HotKeys (BC.Game): A halves the stake, S doubles it, Space bets or
  // cashes out. Off by default; never fires while typing in a field.
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "a") {
        e.preventDefault();
        setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2))));
      } else if (k === "s") {
        e.preventDefault();
        setStake((s) => String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(s) || 0) * 2))));
      } else if (k === " ") {
        e.preventDefault();
        if (mode !== "manual" || busy) return;
        if (phase === "flying" && myLiveBet) void cashOut(myLiveBet.id);
        else if (!myNextBet && stakeOk) void place();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // Live Stats (BC.Game): this session's Crash numbers, from your bets
  // since the page opened (or since the last reset inside the popup).
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    profit: sessionBets.filter((b) => b.state === "cashed_out" || b.state === "busted").reduce((a, b) => a + b.payout - b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };

  const fairnessCard = (
    <div style={card}>
      <button type="button" onClick={() => setShowFair(!showFair)} aria-expanded={showFair} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, fontSize: 17 }}>
        <span>🛡️ Fairness — is this game fair?</span><span aria-hidden="true">{showFair ? "▾" : "▸"}</span>
      </button>
      {showFair && <FairnessContent />}
    </div>
  );

  if (!token) {
    return (
      <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
        <div style={{ ...card, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
          <p style={{ color: "#d6d3d1" }}>Crash uses your Available points. Rounds run non-stop — sign in to join one.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`.crash-grid{display:grid;gap:16px}@media(min-width:900px){.crash-grid{grid-template-columns:320px 1fr}}.co-label{animation:cofade 4.2s ease forwards}@keyframes cofade{0%{opacity:0;transform:translateX(8px)}8%{opacity:1;transform:none}80%{opacity:1}100%{opacity:0}}`}</style>

      {/* recent crashes strip — chips are buttons (item 3): a click opens
          the round detail modal */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }} aria-label="Recent crash points">
        {(st?.recentCrashes ?? []).map((r) => <button key={r.number} type="button" onClick={() => void openDetail(r.number)} style={{ ...chip(r.crashPoint), border: 0, cursor: "pointer", fontFamily: "inherit" }} title={`Round #${r.number} — view details`} aria-label={`Round ${r.number} crashed at ${r.crashPoint.toFixed(2)} times — view details`}>{r.crashPoint.toFixed(2)}×</button>)}
        {(st?.recentCrashes ?? []).length === 0 && <span style={{ color: "#a8a29e", fontSize: 13 }}>Rounds are running — results will appear here.</span>}
      </div>

      <div className="crash-grid">
        {/* ----- bet panel ----- */}
        <div style={card}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{st === null ? "—" : `${st.balance} pts`}</div>

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Bet mode">
            <button type="button" role="tab" aria-selected={mode === "manual"} style={tabBtn(mode === "manual")} onClick={() => setMode("manual")}>Manual</button>
            <button type="button" role="tab" aria-selected={mode === "auto"} style={tabBtn(mode === "auto")} onClick={() => setMode("auto")}>Auto</button>
          </div>

          {mode === "manual" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Stake (points)</label>
              <input style={input} inputMode="numeric" value={stake} disabled={busy} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Stake in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={busy} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>½</button>
                <button type="button" disabled={busy} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>2×</button>
                {[limits.minStake, 50, 100, 500, limits.maxStake].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <button key={v} type="button" disabled={busy} onClick={() => setStake(String(v))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>{v}</button>
                ))}
              </div>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Auto cash-out at (optional, ×)</label>
              <input style={input} inputMode="decimal" placeholder="e.g. 2.00" value={auto} disabled={busy} onChange={(e) => setAuto(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Auto cash-out multiplier" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 4px", flexWrap: "wrap" }}>
                {[1.5, 2, 5, 10, 100].map((v) => (
                  <button key={v} type="button" disabled={busy} onClick={() => setAuto(String(v))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>{v}×</button>
                ))}
                <button type="button" disabled={busy} onClick={() => setAuto("")} style={{ background: "#292524", color: "#a8a29e", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>Off</button>
              </div>
              <div style={{ color: "#a8a29e", fontSize: 12, margin: "6px 0 14px" }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts.</div>

              {phase === "flying" && myLiveBet ? (
                <button type="button" onClick={() => cashOut(myLiveBet.id)} disabled={busy} style={{ width: "100%", background: "#facc15", color: "#1c1400", border: 0, borderRadius: 12, padding: 15, fontSize: 18, fontWeight: 900, cursor: "pointer", marginBottom: 10 }}>
                  {busy ? "…" : `Cash out ≈ ${Math.min(limits.maxPayout, Math.floor(myLiveBet.stake * Math.floor(mult * 100) / 100)).toLocaleString()} pts`}
                </button>
              ) : null}

              {myNextBet ? (
                <div style={{ background: "#14532d", color: "#bbf7d0", borderRadius: 12, padding: 13, fontWeight: 800, textAlign: "center" }}>
                  ✓ Bet placed — {myNextBet.stake} pts on Round #{myNextBet.roundNumber}
                  {myNextBet.params.autoCashoutCents ? ` · auto @ ${(myNextBet.params.autoCashoutCents / 100).toFixed(2)}×` : ""}
                </div>
              ) : (
                <button type="button" onClick={place} disabled={busy || !stakeOk || !st} style={{ width: "100%", background: stakeOk ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk ? "pointer" : "not-allowed" }}>
                  {busy ? "Placing…" : phase === "flying" ? `Bet (Next Round #${st?.bettable.number ?? ""})` : `Place bet — Round #${st?.bettable.number ?? ""}`}
                </button>
              )}
              {phase === "flying" && !myLiveBet && !myNextBet && <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>This round is flying — your bet joins the next one.</div>}
            </>
          )}

          {mode === "auto" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.stake} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stake: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Auto bet amount in points" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.max(limits.minStake, Math.floor((Number(autoCfg.stake) || 0) / 2))) })} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>½</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.min(limits.maxStake, (Number(autoCfg.stake) || 0) * 2)) })} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>2×</button>
              </div>

              <label style={{ fontSize: 13, fontWeight: 800 }}>Cash out at (×)</label>
              <input style={{ ...input, marginBottom: 4 }} inputMode="decimal" value={autoCfg.cashout} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, cashout: e.target.value.replace(/[^0-9.]/g, "") })} aria-label="Auto cash-out multiplier" />
              <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 12 }}>
                {Number(autoCfg.cashout) >= 1.01 ? <>Chance of reaching {Number(autoCfg.cashout).toFixed(2)}× ≈ <b style={{ color: "#fafaf9" }}>{Math.min(99, 97 / Number(autoCfg.cashout)).toFixed(1)}%</b></> : "Every auto bet cashes out at this multiplier."}
              </div>

              <label style={{ fontSize: 13, fontWeight: 800 }}>Number of bets</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" placeholder="∞" value={autoCfg.count} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Number of auto bets" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={{ background: autoCfg.count === "" ? "#f97316" : "#292524", color: autoCfg.count === "" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>∞</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "10" })} style={{ background: autoCfg.count === "10" ? "#f97316" : "#292524", color: autoCfg.count === "10" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>10</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "100" })} style={{ background: autoCfg.count === "100" ? "#f97316" : "#292524", color: autoCfg.count === "100" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>100</button>
              </div>

              {!autoOn ? (
                <button type="button" onClick={startAuto} disabled={!st} style={{ width: "100%", background: "#22c55e", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Start Auto Bet</button>
              ) : (
                <button type="button" onClick={() => stopAuto("Auto bet stopped.")} style={{ width: "100%", background: "#ef4444", color: "#450a0a", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Stop Auto Bet</button>
              )}

              <button type="button" onClick={() => setShowAdv(!showAdv)} aria-expanded={showAdv} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, margin: "16px 0 4px", color: "#fafaf9" }}>
                <span>Advanced Options</span><span aria-hidden="true">{showAdv ? "▾" : "▸"}</span>
              </button>
              {showAdv && (
                <div style={{ display: "grid", gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>On win</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onWinMode: "reset" })} style={{ flex: 1, background: autoCfg.onWinMode === "reset" ? "#f97316" : "#292524", color: autoCfg.onWinMode === "reset" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Reset</button>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onWinMode: "inc" })} style={{ flex: 1, background: autoCfg.onWinMode === "inc" ? "#f97316" : "#292524", color: autoCfg.onWinMode === "inc" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Increase by</button>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                        <input style={input} inputMode="numeric" value={autoCfg.onWinPct} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, onWinPct: e.target.value.replace(/[^0-9]/g, "") })} aria-label="On win increase percent" />
                        <span style={{ fontWeight: 800 }}>%</span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>On loss</div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onLossMode: "reset" })} style={{ flex: 1, background: autoCfg.onLossMode === "reset" ? "#f97316" : "#292524", color: autoCfg.onLossMode === "reset" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Reset</button>
                      <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, onLossMode: "inc" })} style={{ flex: 1, background: autoCfg.onLossMode === "inc" ? "#f97316" : "#292524", color: autoCfg.onLossMode === "inc" ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 800, cursor: "pointer" }}>Increase by</button>
                      <div style={{ display: "flex", alignItems: "center", gap: 4, flex: 1 }}>
                        <input style={input} inputMode="numeric" value={autoCfg.onLossPct} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, onLossPct: e.target.value.replace(/[^0-9]/g, "") })} aria-label="On loss increase percent" />
                        <span style={{ fontWeight: 800 }}>%</span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 800 }}>Stop on win — session profit (pts, blank = off)</label>
                    <input style={{ ...input, marginTop: 6 }} inputMode="numeric" value={autoCfg.stopWin} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stopWin: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Stop on win amount" />
                  </div>
                  <div>
                    <label style={{ fontSize: 13, fontWeight: 800 }}>Stop on loss — session loss (pts, blank = off)</label>
                    <input style={{ ...input, marginTop: 6 }} inputMode="numeric" value={autoCfg.stopLoss} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stopLoss: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Stop on loss amount" />
                  </div>
                </div>
              )}

              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 12 }}>
                {autoOn
                  ? <>Running — bets placed: <b style={{ color: "#fafaf9" }}>{autoStats.placed}</b> · next stake: <b style={{ color: "#fafaf9" }}>{autoStats.nextStake} pts</b> · session P/L: <b style={{ color: autoStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{autoStats.profit >= 0 ? "+" : ""}{autoStats.profit} pts</b></>
                  : "Auto bet runs while this page is open — closing the page stops it. Auto Bet is optional and should be used responsibly, in line with your limits."}
              </div>
              {autoMsg && <div style={{ color: "#facc15", fontWeight: 700, fontSize: 13, marginTop: 8 }}>{autoMsg}</div>}
            </>
          )}
          {/* ----- side bet panel (item 2): a second independent bet in
              the same round, enabled from Settings → Side Bet ----- */}
          {sideBetOn && (
            <div style={{ border: "1px solid #44403c", borderRadius: 14, padding: 14, marginTop: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                <b style={{ fontSize: 15 }}>🎯 Side Bet</b>
                <span style={{ color: "#a8a29e", fontSize: 12, fontWeight: 700 }}>Round #{st?.bettable.number ?? "—"}</span>
              </div>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Side stake (points)</label>
              <input style={input} inputMode="numeric" value={sideStake} disabled={sideBusy} onChange={(e) => setSideStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Side bet stake in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                {[limits.minStake, 50, 100, 500, limits.maxStake].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <button key={v} type="button" disabled={sideBusy} onClick={() => setSideStake(String(v))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>{v}</button>
                ))}
              </div>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Side auto cash-out at (optional, ×)</label>
              <input style={input} inputMode="decimal" placeholder="e.g. 2.00" value={sideAuto} disabled={sideBusy} onChange={(e) => setSideAuto(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Side bet auto cash-out multiplier" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                {[1.5, 2, 5, 10, 100].map((v) => (
                  <button key={v} type="button" disabled={sideBusy} onClick={() => setSideAuto(String(v))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>{v}×</button>
                ))}
                <button type="button" disabled={sideBusy} onClick={() => setSideAuto("")} style={{ background: "#292524", color: "#a8a29e", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" }}>Off</button>
              </div>

              {phase === "flying" && myLiveSideBet ? (
                <button type="button" onClick={() => cashOut(myLiveSideBet.id)} disabled={busy} style={{ width: "100%", background: "#facc15", color: "#1c1400", border: 0, borderRadius: 12, padding: 13, fontSize: 16, fontWeight: 900, cursor: "pointer", marginBottom: 8 }}>
                  {busy ? "…" : `Cash out side ≈ ${Math.min(limits.maxPayout, Math.floor(myLiveSideBet.stake * Math.floor(mult * 100) / 100)).toLocaleString()} pts`}
                </button>
              ) : null}

              {myNextSideBet ? (
                <div style={{ background: "#14532d", color: "#bbf7d0", borderRadius: 12, padding: 12, fontWeight: 800, textAlign: "center", fontSize: 14 }}>
                  ✓ Side bet placed — {myNextSideBet.stake} pts on Round #{myNextSideBet.roundNumber}
                  {myNextSideBet.params.autoCashoutCents ? ` · auto @ ${(myNextSideBet.params.autoCashoutCents / 100).toFixed(2)}×` : ""}
                </div>
              ) : (
                <button type="button" onClick={placeSide} disabled={sideBusy || !sideStakeOk || !st} style={{ width: "100%", background: sideStakeOk ? "#38bdf8" : "#44403c", color: "#082f49", border: 0, borderRadius: 12, padding: 13, fontSize: 16, fontWeight: 900, cursor: sideStakeOk ? "pointer" : "not-allowed" }}>
                  {sideBusy ? "Placing…" : `Place side bet — Round #${st?.bettable.number ?? ""}`}
                </button>
              )}
              {mode === "auto" && <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8 }}>Note: the Auto tab drives your MAIN bet only — side bets are always placed from this panel.</div>}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        {/* ----- stage ----- */}
        <div style={{ ...card, textAlign: "center" }}>
          <StageDisplay round={round} flash={flash} topCrash={st?.recentCrashes[0] ?? null} clock={clock} labels={coLabels} />

          {/* live feed */}
          <div style={{ textAlign: "left", marginTop: 10 }}>
            <h3 style={{ margin: "0 0 6px", fontSize: 14 }}>Live bets — Round #{round?.number}</h3>
            {/* feed header stats + winner banner (item 4), computed from
                the state feed rows */}
            <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
              <span>{(st?.feed ?? []).filter((f) => f.state === "cashed_out").length}/{(st?.feed ?? []).length} Players</span>
              <span>Total wagered {(st?.feed ?? []).reduce((a, f) => a + f.stake, 0).toLocaleString()} pts</span>
            </div>
            {winnerBanner && (
              <div style={{ background: "#422006", border: "1px solid #92400e", color: "#fde68a", borderRadius: 10, padding: "8px 12px", fontWeight: 800, fontSize: 13.5, marginBottom: 8 }}>
                🎉 Congrats @{winnerBanner.name} won the most! {winnerBanner.payout.toLocaleString()} pts <span style={{ color: "#a8a29e", fontWeight: 600 }}>· Round #{winnerBanner.round}</span>
              </div>
            )}
            {(st?.feed ?? []).length === 0 && <div style={{ color: "#a8a29e", fontSize: 13 }}>No bets on this round yet.</div>}
            <div style={{ display: "grid", gap: 5, maxHeight: 168, overflowY: "auto" }}>
              {(st?.feed ?? []).map((f, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 9, padding: "6px 11px", fontSize: 13.5, fontWeight: 700 }}>
                  <span>{f.name}</span>
                  <span style={{ color: "#a8a29e" }}>{f.stake} pts</span>
                  <span style={{ color: f.state === "cashed_out" ? "#22c55e" : f.state === "busted" ? "#ef4444" : "#facc15" }}>
                    {f.state === "cashed_out" ? (f.maxWin ? `✅ ${f.payout} pts · Max win` : `✅ ${f.payout} pts @ ${f.cashedOutAt?.toFixed(2)}×`) : f.state === "busted" ? "💥 busted" : "⏳ riding"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ----- mid ads: 3 units above My bets (Emmanuel's 14-per-page
          arrangement, 3 Dec) — between the game panel and the bet
          tables, never inside the gameplay surface ----- */}
      <AdSlot placement="mid" count={3} />

      {/* ----- bet tables: My bets / Rounds / All bets / High Roller (BC.Game arrangement) ----- */}
      <div style={card} ref={historyCardRef}>
        {tables.biggestWin && (
          <div style={{ display: "flex", alignItems: "center", gap: 10, background: "#292524", borderRadius: 12, padding: "10px 14px", marginBottom: 14, fontWeight: 800 }}>
            <span aria-hidden="true" style={{ fontSize: 20 }}>🏆</span>
            <span style={{ color: "#facc15" }}>{tables.biggestWin.maxWin ? "Max win" : tables.biggestWin.multiplier ? `${tables.biggestWin.multiplier.toFixed(2)}×` : `${tables.biggestWin.payout} pts`}</span>
            <span style={{ color: "#e7e5e4" }}>{tables.biggestWin.name} won {tables.biggestWin.payout.toLocaleString()} pts</span>
            <span style={{ marginLeft: "auto", color: "#a8a29e", fontSize: 12 }}>Max win per bet: {limits.maxPayout.toLocaleString()} pts</span>
          </div>
        )}
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Bet tables">
          <button type="button" role="tab" aria-selected={tab === "mine"} style={tabBtn(tab === "mine")} onClick={() => setTab("mine")}>My bets</button>
          <button type="button" role="tab" aria-selected={tab === "rounds"} style={tabBtn(tab === "rounds")} onClick={() => setTab("rounds")}>Rounds</button>
          <button type="button" role="tab" aria-selected={tab === "all"} style={tabBtn(tab === "all")} onClick={() => setTab("all")}>All bets</button>
          <button type="button" role="tab" aria-selected={tab === "top"} style={tabBtn(tab === "top")} onClick={() => setTab("top")}>High Roller</button>
        </div>

        {tab === "mine" && (
          <>
            {history.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
            {history.length > 0 && (
              <div style={histHead} aria-hidden="true">
                <span>Game</span><span style={{ textAlign: "center" }}>Multiplier</span><span style={{ textAlign: "right" }}>Profit</span>
              </div>
            )}
            {/* My bets is a recent-20 window: capped list in an internal
                scroll box (~15 rows visible) so the tab never stretches
                the page. Full history lives in the Profile section.
                Slicing is render-only — Live Stats still reads the full
                loaded history. */}
            <div ref={mineBoxRef} style={{ display: "grid", gap: 6, maxHeight: mineBoxH ?? 640, overflowY: "auto" }}>
              {history.slice(0, 20).map((b) => {
                const mult = b.state === "placed" ? null : b.result?.cashedOutAt ?? b.result?.crashPoint ?? null;
                const isMaxWin = b.state === "cashed_out" && b.result?.reason === "cap";
                const profit = b.payout - b.stake;
                const pc = profitCell(profit);
                return (
                <div key={b.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                  <button type="button" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id} style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1.4fr 1fr 1fr", gap: 8, alignItems: "center", width: "100%", fontWeight: 700 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <span style={histIcon} aria-hidden="true">🚀</span>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: "block", fontWeight: 800 }}>Crash</span>
                        <span style={{ display: "block", color: "#a8a29e", fontSize: 12, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{b.roundNumber ? `#${b.roundNumber} · ` : ""}{b.stake.toLocaleString()} pts</span>
                      </span>
                    </span>
                    <span style={{ textAlign: "center", color: b.state === "cashed_out" ? "#4ade80" : "#a8a29e", fontWeight: 800 }}>{isMaxWin ? "Max win" : mult ? `${mult.toFixed(2)}×` : "—"}</span>
                    {b.state === "placed"
                      ? <span style={{ textAlign: "right", color: "#facc15", fontWeight: 800 }}>Open</span>
                      : <span style={{ textAlign: "right", color: pc.color, fontWeight: 800 }}>{pc.text}</span>}
                  </button>
                  {openBet === b.id && (
                    <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 3, wordBreak: "break-all" }}>
                      <div>Payout: {b.payout} pts</div>
                      {b.result && <div>Crashed at: {b.result.crashPoint?.toFixed(2)}× · Cashed out at: {isMaxWin ? "Max win" : b.result.cashedOutAt ? `${b.result.cashedOutAt.toFixed(2)}×` : "—"}</div>}
                      <div>Round seed hash: <code>{b.serverSeedHash}</code></div>
                      <div>Round seed: {b.round?.revealedServerSeed ? <code>{b.round.revealedServerSeed}</code> : "revealed when the round crashes"}</div>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          </>
        )}

        {tab === "all" && (
          <>
            {tables.history.length === 0 && <div style={{ color: "#a8a29e" }}>No settled bets yet — be the first.</div>}
            {tables.history.length > 0 && (
              <div style={histHead} aria-hidden="true">
                <span>Game</span><span style={{ textAlign: "center" }}>Multiplier</span><span style={{ textAlign: "right" }}>Profit</span>
              </div>
            )}
            <ScrollBox15 gap={6}>
              {tables.history.map((r, i) => {
                const pc = profitCell(r.profit);
                return (
                <div key={i} style={histRow}>
                  <span style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <span style={histIcon} aria-hidden="true">🚀</span>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</span>
                      <span style={{ display: "block", color: "#a8a29e", fontSize: 12, fontWeight: 600 }}>Crash · #{r.roundNumber} · {r.stake.toLocaleString()} pts</span>
                    </span>
                  </span>
                  <span style={{ textAlign: "center", color: r.state === "cashed_out" ? "#4ade80" : "#a8a29e", fontWeight: 800 }}>{r.maxWin ? "Max win" : r.state === "cashed_out" ? `${r.multiplier?.toFixed(2)}×` : `${r.crashPoint?.toFixed(2)}×`}</span>
                  <span style={{ textAlign: "right", color: pc.color, fontWeight: 800 }}>{pc.text}</span>
                </div>
                );
              })}
            </ScrollBox15>
          </>
        )}

        {tab === "top" && (
          <>
            {tables.highRollers.length === 0 && <div style={{ color: "#a8a29e" }}>No big wins yet — the board is waiting.</div>}
            {tables.highRollers.length > 0 && (
              <div style={histHead} aria-hidden="true">
                <span>Game</span><span style={{ textAlign: "center" }}>Multiplier</span><span style={{ textAlign: "right" }}>Profit</span>
              </div>
            )}
            <ScrollBox15 gap={6}>
              {tables.highRollers.map((r, i) => {
                const pc = profitCell(r.profit);
                return (
                <div key={i} style={histRow}>
                  <span style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <span style={histIcon} aria-hidden="true">{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : "🚀"}</span>
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</span>
                      <span style={{ display: "block", color: "#a8a29e", fontSize: 12, fontWeight: 600 }}>Crash · #{r.roundNumber} · {r.stake.toLocaleString()} pts</span>
                    </span>
                  </span>
                  <span style={{ textAlign: "center", color: "#4ade80", fontWeight: 800 }}>{r.maxWin ? "Max win" : `${r.multiplier?.toFixed(2)}×`}</span>
                  <span style={{ textAlign: "right", color: pc.color, fontWeight: 800 }}>{pc.text}</span>
                </div>
                );
              })}
            </ScrollBox15>
          </>
        )}

        {tab === "rounds" && (
          <>
            <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Rounds views">
              <button type="button" role="tab" aria-selected={roundsTab === "history"} style={tabBtn(roundsTab === "history")} onClick={() => setRoundsTab("history")}>History</button>
              <button type="button" role="tab" aria-selected={roundsTab === "analysis"} style={tabBtn(roundsTab === "analysis")} onClick={() => setRoundsTab("analysis")}>Analysis</button>
            </div>

            {roundsTab === "history" && (
              <>
                <p style={{ color: "#a8a29e", fontSize: 13, margin: "0 0 12px" }}>
                  Every round is recognised by its Game ID — its round number. Each crash point is fixed before betting opens: the seed hash is published in advance, the seed is revealed when the round crashes, and the crash point is HMAC-SHA256(seed, &quot;crash:&quot; + round number) → max(1, floor(0.97 ÷ (1 − r) × 100) ÷ 100), capped at 1000×. Click a Game ID for the full round detail.
                </p>
                {rounds.length === 0 && <div style={{ color: "#a8a29e" }}>No finished rounds yet.</div>}
                {rounds.length > 0 && (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12, fontWeight: 800, padding: "0 11px", gap: 8, marginBottom: 5 }}>
                      <span style={{ flex: 1 }}>Game ID</span><span style={{ flex: 1, textAlign: "center" }}>Result</span><span style={{ flex: 2, textAlign: "right" }}>Hash</span>
                    </div>
                    <ScrollBox15 gap={5} expandedFirst={rounds.length > 1 && openRound === rounds[0].number}>
                    {rounds.map((r) => (
                      <div key={r.number} style={{ background: "#0c0a09", borderRadius: 9, padding: "7px 11px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13.5, fontWeight: 700, gap: 8 }}>
                          <span style={{ flex: 1 }}>
                            <button type="button" onClick={() => void openDetail(r.number)} style={{ all: "unset", cursor: "pointer", color: "#fb923c", fontWeight: 800 }} aria-label={`Open round ${r.number} details`}>{r.number}</button>
                            <button type="button" onClick={() => setOpenRound(openRound === r.number ? null : r.number)} aria-expanded={openRound === r.number} aria-label={`Toggle verification for round ${r.number}`} style={{ background: "none", border: 0, color: "#a8a29e", cursor: "pointer", fontWeight: 900, padding: "0 4px" }}>{openRound === r.number ? "▾" : "▸"}</button>
                          </span>
                          <span style={{ flex: 1, textAlign: "center" }}>{r.crashPoint.toFixed(2)}</span>
                          <span style={{ flex: 2, textAlign: "right", display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 7, minWidth: 0 }}>
                            <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 99, flexShrink: 0, background: r.crashPoint < 2 ? "#f97316" : r.crashPoint < 10 ? "#22c55e" : "#facc15" }} />
                            <code style={{ color: "#a8a29e", fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.serverSeedHash.slice(0, 14)}…</code>
                          </span>
                        </div>
                        {openRound === r.number && (
                          <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 4, wordBreak: "break-all" }}>
                            <div>Seed hash (published before the round): <code>{r.serverSeedHash}</code></div>
                            <div>Revealed seed: <code>{r.revealedServerSeed}</code></div>
                            <button type="button" onClick={() => verifyRound(r)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this round</button>
                            {verifyOut[r.number] && <div style={{ fontWeight: 700 }}>{verifyOut[r.number]}</div>}
                          </div>
                        )}
                      </div>
                    ))}
                    </ScrollBox15>
                  </>
                )}
                {rounds.length >= roundsLimit && (
                  <button type="button" onClick={showMoreRounds} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 12 }}>Show More</button>
                )}
                <div style={{ marginTop: 16, borderTop: "1px solid #292524", paddingTop: 14 }}>
                  <div style={{ fontWeight: 800, marginBottom: 8 }}>Verify any round yourself</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input style={{ ...input, flex: "2 1 220px", width: "auto" }} placeholder="Revealed server seed" value={vSeed} onChange={(e) => setVSeed(e.target.value)} aria-label="Revealed server seed" />
                    <input style={{ ...input, flex: "1 1 110px", width: "auto" }} placeholder="Round #" inputMode="numeric" value={vRound} onChange={(e) => setVRound(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Round number" />
                    <button type="button" onClick={verifyCustom} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 18px", fontWeight: 900, cursor: "pointer" }}>Compute</button>
                  </div>
                  {vResult && <div style={{ fontSize: 12.5, marginTop: 8, wordBreak: "break-all", fontWeight: 700 }}>{vResult}</div>}
                </div>
              </>
            )}

            {roundsTab === "analysis" && (
              <>
            {!analysis && <div style={{ color: "#a8a29e" }}>Loading analysis…</div>}
            {analysis && analysis.total === 0 && <div style={{ color: "#a8a29e" }}>No finished rounds yet.</div>}
            {analysis && analysis.total > 0 && (
              <>
                <div style={{ color: "#a8a29e", fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Last {analysis.total.toLocaleString()} rounds — computed by the server from the round record</div>
                <div style={{ display: "grid", gap: 5 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12, fontWeight: 800, padding: "0 11px" }}>
                    <span style={{ flex: 1 }}>Range</span><span style={{ flex: 1, textAlign: "right" }}>Chance</span><span style={{ flex: 1, textAlign: "right" }}>Count</span><span style={{ flex: 1, textAlign: "right" }}>Max streak</span>
                  </div>
                  {analysis.ranges.map((r) => (
                    <div key={r.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0c0a09", borderRadius: 9, padding: "7px 11px", fontSize: 13.5, fontWeight: 700 }}>
                      <span style={{ flex: 1 }}>{r.label}</span>
                      <span style={{ flex: 1, textAlign: "right" }}>{r.pct.toFixed(2)}%</span>
                      <span style={{ flex: 1, textAlign: "right", color: "#a8a29e" }}>{r.count.toLocaleString()}</span>
                      <span style={{ flex: 1, textAlign: "right", color: "#facc15" }}>{r.maxStreak}</span>
                    </div>
                  ))}
                </div>
                <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>LATEST {analysis.latest.length} RESULTS</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }} aria-label="Latest results zigzag">
                  {analysis.latest.map((r) => (
                    <span key={r.number} title={`Round #${r.number}`} style={{ background: r.crashPoint < 2 ? "#7c2d12" : "#14532d", color: r.crashPoint < 2 ? "#fdba74" : "#86efac", borderRadius: 999, padding: "3px 9px", fontWeight: 800, fontSize: 12 }}>{r.crashPoint.toFixed(2)}×</span>
                  ))}
                </div>
              </>
            )}
              </>
            )}
          </>
        )}
      </div>

      {/* ----- settings sheet (BC.Game arrangement: Help topics + Share) ----- */}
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
                { id: "auto", label: "Auto cash out" },
                { id: "max", label: "Max Profits" },
              ].map((tp) => (
                <div key={tp.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                  <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                    <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "›"}</span>
                  </button>
                  {topic === tp.id && tp.id === "what" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Crash is a multiplayer multiplier game. A curve climbs from 1.00× — cash out before it crashes and you win your stake × the multiplier at that moment; if it crashes first, you lose your stake. Everyone plays the same rounds, and the rounds run non-stop whether anyone is betting or not. If a round is already flying when you place a bet, your bet joins the next round.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "auto" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Set an auto cash-out multiplier and your bet cashes out by itself the moment the flight reaches it — no tap needed. If the round crashes below your target, the bet is lost. In Auto mode, every bet uses the cash-out you set. If your target would pay more than the maximum win, you are cashed out at the maximum win instead.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts. A bet riding toward a huge multiplier is automatically cashed out the moment its payout would reach the cap — riding longer can never pay more than the cap.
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half stake · S = double stake · Space = place bet / cash out. Works when you are not typing in a field.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setSideBetOn(!sideBetOn)} aria-pressed={sideBetOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>🎯 Side Bet</span>
                  <span style={{ background: sideBetOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{sideBetOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A second, independent bet in the same round, with its own amount and auto cash-out. Turn it on and the Side Bet panel appears under the bet panel.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href={`https://wa.me/?text=${encodeURIComponent(`I'm playing Crash on Blaze — rounds run non-stop and every round is provably fair. Join: ${SITE_URL}/games/crash`)}`} target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>🔗 Share</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}


      {/* ----- live stats popup (BC.Game) ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live Stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(92vw, 430px)", background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <b style={{ fontSize: 17 }}>Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Crash · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Crash bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}

      {/* ----- round detail modal (item 3) ----- */}
      {detail !== null && (() => {
        const info = rounds.find((r) => r.number === detail) ?? null;
        const chipInfo = (st?.recentCrashes ?? []).find((r) => r.number === detail) ?? null;
        const cp = info?.crashPoint ?? chipInfo?.crashPoint ?? null;
        return (
          <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label={`Round ${detail} details`}>
            <div onClick={() => setDetail(null)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
            <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(92vw, 480px)", maxHeight: "86vh", overflowY: "auto", background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, boxSizing: "border-box" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <b style={{ fontSize: 17 }}>Round #{detail}</b>
                <button type="button" onClick={() => setDetail(null)} aria-label="Close round details" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
              </div>
              <div style={{ textAlign: "center", fontSize: 46, fontWeight: 900, color: cp !== null && cp >= 2 ? "#4ade80" : "#f43f5e", margin: "10px 0 2px" }}>
                {cp !== null ? `${cp.toFixed(2)}×` : "…"}
              </div>
              <div style={{ textAlign: "center", color: "#a8a29e", fontSize: 13, fontWeight: 700, marginBottom: 14 }}>crashed</div>

              <div style={{ display: "grid", gap: 10, fontSize: 12.5, wordBreak: "break-all" }}>
                <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 12px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <b>Server seed hash</b>
                    {info && <button type="button" onClick={() => void copyText(info.serverSeedHash, "hash")} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "5px 10px", fontWeight: 800, cursor: "pointer", flexShrink: 0 }}>{copied === "hash" ? "✓ Copied" : "Copy"}</button>}
                  </div>
                  <code style={{ color: "#d6d3d1" }}>{info?.serverSeedHash ?? "—"}</code>
                </div>
                <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 12px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                    <b>Revealed seed</b>
                    {info && <button type="button" onClick={() => void copyText(info.revealedServerSeed, "seed")} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "5px 10px", fontWeight: 800, cursor: "pointer", flexShrink: 0 }}>{copied === "seed" ? "✓ Copied" : "Copy"}</button>}
                  </div>
                  <code style={{ color: "#d6d3d1" }}>{info?.revealedServerSeed ?? "—"}</code>
                </div>
              </div>

              <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>BETS THIS ROUND</div>
              {detailBets === null && <div style={{ color: "#a8a29e", fontSize: 13.5 }}>Loading bets…</div>}
              {detailBets !== null && detailBets.length === 0 && <div style={{ color: "#a8a29e", fontSize: 13.5 }}>No settled bets on this round.</div>}
              <div style={{ display: "grid", gap: 5 }}>
                {(detailBets ?? []).map((r, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "#0c0a09", borderRadius: 9, padding: "7px 11px", fontSize: 13.5, fontWeight: 700, gap: 8 }}>
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
                    <span style={{ color: "#a8a29e" }}>{r.stake} pts</span>
                    <span>{r.maxWin ? "Max win" : r.state === "cashed_out" ? `${r.multiplier?.toFixed(2)}×` : "Busted"}</span>
                    <span style={{ color: r.payout > 0 ? "#22c55e" : "#ef4444" }}>{r.payout > 0 ? `${r.payout.toLocaleString()} pts` : "0"}</span>
                  </div>
                ))}
              </div>

              {info ? (
                <button type="button" onClick={() => verifyFromModal(info)} style={{ width: "100%", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 16 }}>Verify this round</button>
              ) : (
                <div style={{ color: "#a8a29e", fontSize: 12.5, marginTop: 14, textAlign: "center" }}>Open this round in the Rounds tab below to verify it.</div>
              )}
            </div>
          </div>
        );
      })()}

    </div>
  );
}
