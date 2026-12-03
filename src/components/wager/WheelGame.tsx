"use client";

import { useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "@/lib/sfx";
import AdSlot from "@/components/AdSlot";
import SeedSettingSheet from "./SeedSetting";
import {
  MAX_SEGMENTS, MIN_SEGMENTS, wheelCounts, wheelLayout, wheelPayoutsCents,
  type WheelRisk,
} from "@/lib/wager/wheel";

// Wheel — full wagering game (Part 24). The client is a DISPLAY only:
// stakes and inputs go to POST /api/wager/bet, and the server draws the
// position from the player's seed pair, looks the payout up in the public
// layout (src/lib/wager/wheel.ts) and settles instantly. The wheel drawn
// here is exactly the server's layout for the chosen segments + risk;
// the spin animation lands on the segment index the SERVER returned.

type BetResult = { segments: number; risk: WheelRisk; position: number; segmentIndex: number; multiplier: number };
type Bet = {
  id: string; game: string; stake: number; payout: number; state: string;
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { segments?: number; risk?: WheelRisk };
  result: BetResult | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };

const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20 };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, padding: "11px 12px", color: "#fafaf9", fontSize: 15, fontWeight: 700 };
const tabBtn = (on: boolean): React.CSSProperties => ({ flex: 1, background: on ? "#f97316" : "#292524", color: on ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" });
const chipBtn = (on: boolean): React.CSSProperties => ({ background: on ? "#f97316" : "#292524", color: on ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" });

// Segment colours by tier index (0 = the 0x tier). The legend chips use
// the same colours, each underlined in its segment colour (BC.Game).
const TIER_COLORS = ["#e7e5e4", "#3b82f6", "#22c55e", "#eab308", "#a855f7"];
const TIER_TEXT = ["#1c1917", "#eff6ff", "#052e16", "#1c1400", "#faf5ff"];

function tierIndexFor(risk: WheelRisk, segments: number, cents: number): number {
  return wheelPayoutsCents(risk, segments).indexOf(cents);
}

function polar(cx: number, cy: number, r: number, degFromTop: number): [number, number] {
  const rad = ((degFromTop - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function wedgePath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${cx} ${cy} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ display: "grid", gap: 12, color: "#d6d3d1", lineHeight: 1.6, fontSize: 14.5 }}>
      <div>
        <b style={{ color: "#fafaf9" }}>How a spin is decided</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Your account holds a secret server seed. Only its SHA-256 hash is shown (in Seed Setting) before you bet — the seed itself is revealed only when you rotate it, so no result can be changed after the hash was published.</li>
          <li>For each bet the server computes <code>hash = HMAC-SHA256(serverSeed, clientSeed + &quot;:&quot; + nonce)</code>. The nonce counts up from 0 with every bet under that seed pair.</li>
          <li>Position: take the first 8 hex digits of the hash as a big-endian integer ÷ 4,294,967,296 to get u in [0, 1), then <code>position = min(segments, floor(u × segments) + 1)</code>. The wheel layout — which segment pays what — is public and fixed per segments + risk level; the payout is the multiplier printed on the segment at that position.</li>
          <li>Rotate your seeds any time (Seed Setting) to reveal the old server seed, then re-check any past bet yourself: SHA-256(revealed seed) must equal the hash shown at bet time, and the formula above must land on the same segment.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: 14, display: "grid", gap: 5, overflowWrap: "anywhere" }}>
        <b style={{ color: "#fafaf9" }}>Worked example (real numbers, check them with any HMAC tool)</b>
        <div>Server seed: <code>blaze-wheel-example-server-seed</code> — its SHA-256 is <code>4674dbc6b9c20eb1700cb1493f1e2bd49fcd6b68384e4f7555a4757c4c7d213d</code></div>
        <div>Client seed: <code>blaze-wheel-example-client</code> · nonce: <code>1</code> · game: 20 segments, Medium risk</div>
        <div>HMAC-SHA256(serverSeed, &quot;blaze-wheel-example-client:1&quot;) = <code>d4b49c2f8e48c507ab70a8f69a0d96c861fd6b30048c4e573832137bab8b7fe2</code></div>
        <div>First 8 hex <code>d4b49c2f</code> = 3,568,606,255 → u = 3,568,606,255 ÷ 4,294,967,296 = 0.83088089…</div>
        <div>Position = min(20, floor(0.83088089 × 20) + 1) = min(20, 17) = <b style={{ color: "#fafaf9" }}>17</b> → segment 17 (counting clockwise from the pointer) pays <b style={{ color: "#fafaf9" }}>2.93×</b> on Medium/20 — a 100 pt stake pays 293 pts.</div>
      </div>
      <div>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a spin?</b> No. Changing the server seed after its hash is published would break the SHA-256 check, and the position follows from the seed by the public formula — anyone can recompute it after rotation.
      </div>
    </div>
  );
}

export default function WheelGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalanceState] = useState<number | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 100, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seedOpen, setSeedOpen] = useState(false);

  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [stake, setStake] = useState("50");
  const [segments, setSegments] = useState(20);
  const [risk, setRisk] = useState<WheelRisk>("low");

  const [spinning, setSpinning] = useState(false);
  const spinningRef = useRef(false);
  const [rot, setRot] = useState(0);
  const [spinMs, setSpinMs] = useState(4200);
  const [stageLayout, setStageLayout] = useState<number[]>(() => wheelLayout(20, "low"));
  const [stageMeta, setStageMeta] = useState<{ segments: number; risk: WheelRisk }>({ segments: 20, risk: "low" });
  const [landedIndex, setLandedIndex] = useState<number | null>(null);
  const [lastBet, setLastBet] = useState<Bet | null>(null);
  const [error, setError] = useState("");
  const [openBet, setOpenBet] = useState<string | null>(null);

  const [sheet, setSheet] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [showFair, setShowFair] = useState(false);
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  // Instant Bet (Emmanuel, 30 Nov 2026; Wheel brief 3 Dec 2026): the
  // shared `blaze-instant` key, same as Limbo. ON skips ONLY the client
  // spin animation — the outcome is computed server-side either way;
  // the landed segment shows the moment the server answers, with a
  // subtle pulse on the stage while the bet is in flight. OFF keeps
  // the full spin.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  const instantRef = useRef(instantOn);

  const [autoCfg, setAutoCfg] = useState({ stake: "50", count: "", onWinMode: "reset" as "reset" | "inc", onWinPct: "0", onLossMode: "reset" as "reset" | "inc", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoOn, setAutoOn] = useState(false);
  const autoStopRef = useRef(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);

  function setBalance(n: number) {
    setBalanceState(n);
    onBalance(n);
  }

  async function loadHistory(tok: string) {
    try {
      const r = await fetch("/api/wager/history?game=wheel", { headers: { Authorization: `Bearer ${tok}` } });
      const d = await r.json();
      if (r.ok) {
        setHistory((d.bets ?? []) as Bet[]);
        if (typeof d.balance === "number") setBalance(d.balance);
        if (d.limits) setLimits(d.limits as Limits);
      }
    } catch { /* history refresh is best-effort */ }
  }

  useEffect(() => {
    const tok = localStorage.getItem("blaze_token");
    setToken(tok);
    if (tok) {
      void loadHistory(tok);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // My bets scroll box: sized from the MEASURED heights of the first
  // 15 rendered rows (+ the 14 gaps of 6px between them), so exactly
  // 15 rows are visible at whatever height rows render at on this
  // device — rows wrap taller on narrow phones, so a flat pixel
  // height would show the wrong count on one of phone/desktop.
  // Skipped while a bet is expanded — an open row is taller than a
  // closed one and would stretch the box.
  const betsBoxRef = useRef<HTMLDivElement>(null);
  const [betsBoxH, setBetsBoxH] = useState<number | null>(null);
  useEffect(() => {
    if (openBet) return;
    const el = betsBoxRef.current;
    if (!el || el.children.length === 0) return;
    const n = Math.min(15, el.children.length);
    let h = 0;
    for (let i = 0; i < n; i++) h += (el.children[i] as HTMLElement).offsetHeight;
    if (h > 0) setBetsBoxH(h + (n - 1) * 6);
  }, [history, openBet]);

  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  useEffect(() => { instantRef.current = instantOn; try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);

  // When idle, the stage always shows the layout for the current selection.
  useEffect(() => {
    if (!spinningRef.current) {
      setStageLayout(wheelLayout(segments, risk));
      setStageMeta({ segments, risk });
      setLandedIndex(null);
    }
  }, [segments, risk]);

  const stakeNum = Number(stake) || 0;
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake && (balance === null || stakeNum <= balance);

  /** Place one bet and spin the wheel onto the server's segment. Returns
   *  the settled bet, or null (error already surfaced). */
  async function placeOne(stakePts: number, segs: number, rsk: WheelRisk, durationMs: number): Promise<Bet | null> {
    if (!token || spinningRef.current) return null;
    spinningRef.current = true;
    setSpinning(true);
    setError("");
    setLandedIndex(null);
    setLastBet(null);
    try {
      const r = await fetch("/api/wager/bet", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ game: "wheel", stake: stakePts, idempotencyKey: crypto.randomUUID(), params: { segments: segs, risk: rsk } }),
      });
      const d = await r.json();
      if (!r.ok || !d.bet) {
        setError(d.error ?? "Could not place the bet.");
        if (typeof d.balance === "number") setBalance(d.balance);
        return null;
      }
      const bet = d.bet as Bet;
      if (typeof d.balance === "number") setBalance(d.balance);
      if (!bet.result) {
        setError("The spin could not be settled — check My bets below.");
        return null;
      }
      // Draw exactly the layout this bet was settled against, then spin —
      // or, with Instant Bet ON, snap straight onto the settled segment
      // the moment the answer lands: no spin animation, no added waits.
      const layout = wheelLayout(segs, rsk);
      setStageLayout(layout);
      setStageMeta({ segments: segs, risk: rsk });
      const instant = instantRef.current;
      if (!instant && sfxOn) sfx.spin();
      const segAngle = 360 / segs;
      const idx = bet.result.segmentIndex;
      setSpinMs(instant ? 0 : durationMs);
      setRot((cur) => {
        const curMod = ((cur % 360) + 360) % 360;
        const targetMod = ((-(idx + 0.5) * segAngle) % 360 + 360) % 360;
        const delta = ((targetMod - curMod) % 360 + 360) % 360;
        return instant ? cur + delta : cur + 5 * 360 + delta;
      });
      if (!instant) await sleep(durationMs + 120);
      setLandedIndex(idx);
      setLastBet(bet);
      setHistory((h) => [bet, ...h.filter((b) => b.id !== bet.id)].slice(0, 50));
      if (bet.payout > 0) { if (sfxOn) sfx.win(); } else { if (sfxOn) sfx.crash(); }
      return bet;
    } catch {
      setError("Network error — the bet was not placed. If your balance changed, check My bets.");
      if (token) void loadHistory(token);
      return null;
    } finally {
      spinningRef.current = false;
      setSpinning(false);
    }
  }

  async function placeManual() {
    if (!stakeOk || spinningRef.current) return;
    await placeOne(stakeNum, segments, risk, 4200);
  }

  function stopAuto(msg: string) {
    autoStopRef.current = true;
    setAutoOn(false);
    if (msg) setAutoMsg(msg);
  }

  async function runAuto() {
    if (!token || autoOn) return;
    const base = Number(autoCfg.stake) || 0;
    if (!Number.isInteger(base) || base < limits.minStake || base > limits.maxStake) {
      setAutoMsg(`Amount must be between ${limits.minStake} and ${limits.maxStake} pts.`);
      return;
    }
    autoStopRef.current = false;
    setAutoOn(true);
    setAutoMsg("");
    let cur = base;
    let placed = 0;
    let profit = 0;
    const total = autoCfg.count === "" ? Infinity : Math.max(0, parseInt(autoCfg.count, 10) || 0);
    setAutoStats({ placed: 0, profit: 0, nextStake: cur });
    while (!autoStopRef.current && placed < total) {
      const bet = await placeOne(cur, segments, risk, 1400);
      if (!bet) { setAutoMsg("Auto bet stopped — a bet could not be placed."); break; }
      placed++;
      profit += bet.payout - bet.stake;
      const won = bet.payout > bet.stake;
      if (won) {
        cur = autoCfg.onWinMode === "inc" ? Math.ceil(cur * (1 + (Number(autoCfg.onWinPct) || 0) / 100)) : base;
      } else {
        cur = autoCfg.onLossMode === "inc" ? Math.ceil(cur * (1 + (Number(autoCfg.onLossPct) || 0) / 100)) : base;
      }
      cur = Math.min(limits.maxStake, Math.max(limits.minStake, cur));
      setAutoStats({ placed, profit, nextStake: cur });
      if (autoCfg.stopWin !== "" && profit >= (Number(autoCfg.stopWin) || 0)) { setAutoMsg(`Auto bet stopped — session profit reached ${profit} pts.`); break; }
      if (autoCfg.stopLoss !== "" && -profit >= (Number(autoCfg.stopLoss) || 0)) { setAutoMsg(`Auto bet stopped — session loss reached ${-profit} pts.`); break; }
      if (balance !== null && cur > balance) { setAutoMsg("Auto bet stopped — the next stake is more than your available points."); break; }
      await sleep(300);
    }
    if (placed >= total && total !== Infinity) setAutoMsg(`Auto bet finished — ${placed} bets placed.`);
    setAutoOn(false);
  }

  // HotKeys (BC.Game): A halves the stake, S doubles it, Space bets.
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return;
      if (e.code === "KeyA") {
        if (mode === "manual") setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))));
        else setAutoCfg((c) => ({ ...c, stake: String(Math.max(limits.minStake, Math.floor((Number(c.stake) || 0) / 2))) }));
      } else if (e.code === "KeyS") {
        if (mode === "manual") setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))));
        else setAutoCfg((c) => ({ ...c, stake: String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(c.stake) || 0) * 2))) }));
      } else if (e.code === "Space") {
        e.preventDefault();
        if (mode === "manual" && !spinningRef.current && stakeOk) void placeManual();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  // Seeds are handled by the shared Seed Setting sheet (Part 34).

  // Live Stats: this session's Wheel numbers since the page opened (or reset).
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    profit: sessionBets.filter((b) => b.state === "cashed_out" || b.state === "busted").reduce((a, b) => a + b.payout - b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };

  const segRiskControls = (
    <>
      <label style={{ fontSize: 13, fontWeight: 800 }}>Segments: {segments}</label>
      <input type="range" min={MIN_SEGMENTS} max={MAX_SEGMENTS} step={1} value={segments} disabled={spinning || autoOn}
        onChange={(e) => setSegments(Number(e.target.value))} aria-label="Number of segments"
        style={{ width: "100%", accentColor: "#f97316", margin: "6px 0 2px" }} />
      <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12, marginBottom: 12 }}>
        <span>{MIN_SEGMENTS}</span><span>{MAX_SEGMENTS}</span>
      </div>
      <label style={{ fontSize: 13, fontWeight: 800 }}>Risk Level</label>
      <div style={{ display: "flex", gap: 6, margin: "6px 0 14px" }} role="tablist" aria-label="Risk level">
        {(["low", "medium", "high"] as WheelRisk[]).map((r) => (
          <button key={r} type="button" role="tab" aria-selected={risk === r} disabled={spinning || autoOn} onClick={() => setRisk(r)}
            style={{ flex: 1, background: risk === r ? "#f97316" : "#292524", color: risk === r ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 9, padding: "9px 0", fontWeight: 900, cursor: "pointer", textTransform: "capitalize" }}>
            {r}
          </button>
        ))}
      </div>
    </>
  );

  const fairnessCard = (
    <div style={card}>
      <button type="button" onClick={() => setShowFair(!showFair)} aria-expanded={showFair} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, fontSize: 17 }}>
        <span>🛡️ Fairness — is this game fair?</span><span aria-hidden="true">{showFair ? "▾" : "▸"}</span>
      </button>
      {showFair && <div style={{ marginTop: 12 }}><FairnessContent /></div>}
    </div>
  );

  if (!token) {
    return (
      <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
        <div style={{ ...card, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
          <p style={{ color: "#d6d3d1" }}>Wheel uses your Available points. Every spin is decided by the server and settled instantly.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const segAngle = 360 / stageMeta.segments;
  const layoutCounts = new Map<number, number>();
  for (const c of stageLayout) layoutCounts.set(c, (layoutCounts.get(c) ?? 0) + 1);
  const legend = [...layoutCounts.entries()].sort((a, b) => a[0] - b[0]);

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`.wheel-grid{display:grid;gap:16px}@media(min-width:900px){.wheel-grid{grid-template-columns:320px 1fr}}@keyframes wheelinstpulse{0%,100%{opacity:1}50%{opacity:.55}}.wheel-inst-pulse{animation:wheelinstpulse .45s ease-in-out infinite}`}</style>

      <div className="wheel-grid">
        {/* ----- bet panel ----- */}
        <div style={card}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{balance === null ? "—" : `${balance} pts`}</div>

          <div style={{ display: "flex", gap: 8, marginBottom: 14 }} role="tablist" aria-label="Bet mode">
            <button type="button" role="tab" aria-selected={mode === "manual"} style={tabBtn(mode === "manual")} onClick={() => setMode("manual")}>Manual</button>
            <button type="button" role="tab" aria-selected={mode === "auto"} style={tabBtn(mode === "auto")} onClick={() => setMode("auto")}>Auto</button>
          </div>

          {mode === "manual" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <input style={input} inputMode="numeric" value={stake} disabled={spinning} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Stake in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={spinning} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={chipBtn(false)}>½</button>
                <button type="button" disabled={spinning} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={chipBtn(false)}>2×</button>
                {[10, 50, 100].map((v) => (
                  <button key={v} type="button" disabled={spinning} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, v))))} style={chipBtn(false)}>{v}</button>
                ))}
              </div>
              {segRiskControls}
              <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 14 }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts. Betting with 0 is not available — minimum stake applies.</div>
              <button type="button" onClick={() => void placeManual()} disabled={spinning || !stakeOk}
                style={{ width: "100%", background: stakeOk && !spinning ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk && !spinning ? "pointer" : "not-allowed" }}>
                {spinning ? "Spinning…" : "Bet"}
              </button>
              <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
                <span>⚡ Instant Bet</span>
                <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
              </button>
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

              <label style={{ fontSize: 13, fontWeight: 800 }}>Number of Bets</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" placeholder="∞" value={autoCfg.count} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Number of auto bets" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={chipBtn(autoCfg.count === "")}>∞</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "10" })} style={chipBtn(autoCfg.count === "10")}>10</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "100" })} style={chipBtn(autoCfg.count === "100")}>100</button>
              </div>

              {!autoOn ? (
                <button type="button" onClick={() => void runAuto()} disabled={spinning} style={{ width: "100%", background: "#22c55e", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Start Auto Bet</button>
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

              <div style={{ borderTop: "1px solid #292524", marginTop: 16, paddingTop: 14 }}>
                {segRiskControls}
              </div>

              <div style={{ color: "#a8a29e", fontSize: 12 }}>
                {autoOn
                  ? <>Running — bets placed: <b style={{ color: "#fafaf9" }}>{autoStats.placed}</b> · next stake: <b style={{ color: "#fafaf9" }}>{autoStats.nextStake} pts</b> · session P/L: <b style={{ color: autoStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{autoStats.profit >= 0 ? "+" : ""}{autoStats.profit} pts</b></>
                  : "Auto bet runs while this page is open — closing the page stops it. Auto Bet is optional and should be used responsibly, in line with your limits."}
              </div>
              {autoMsg && <div style={{ color: "#facc15", fontWeight: 700, fontSize: 13, marginTop: 8 }}>{autoMsg}</div>}
            </>
          )}

          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, fontSize: 13.5, marginTop: 12 }}>{error}</div>}

          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
        </div>

        {/* ----- stage ----- */}
        <div style={{ ...card, background: "radial-gradient(circle at 50% 38%, #1e3a5f 0%, #172554 55%, #0c0a09 100%)", textAlign: "center", overflow: "hidden" }}>
          <div className={instantOn && spinning ? "wheel-inst-pulse" : undefined} style={{ position: "relative", width: "min(420px, 88vw)", margin: "0 auto" }}>
            <div aria-hidden="true" style={{ position: "absolute", left: "50%", top: -4, transform: "translateX(-50%)", zIndex: 3, fontSize: 30, filter: "drop-shadow(0 3px 4px rgba(0,0,0,.5))" }}>🔻</div>
            <svg viewBox="0 0 340 340" role="img" aria-label={`Wheel with ${stageMeta.segments} segments, ${stageMeta.risk} risk`} style={{ width: "100%", height: "auto", display: "block" }}>
              <circle cx={170} cy={170} r={166} fill="#f5f5f4" />
              <circle cx={170} cy={170} r={158} fill="#1c1917" />
              <g style={{ transform: `rotate(${rot}deg)`, transformOrigin: "170px 170px", transition: spinning ? `transform ${spinMs}ms cubic-bezier(0.12, 0.8, 0.08, 1)` : "none" }}>
                {stageLayout.map((cents, i) => {
                  const ti = tierIndexFor(stageMeta.risk, stageMeta.segments, cents);
                  const a0 = i * segAngle;
                  const a1 = (i + 1) * segAngle;
                  const mid = a0 + segAngle / 2;
                  const [tx, ty] = polar(170, 170, 122, mid);
                  const fontSize = stageMeta.segments <= 20 ? 13 : stageMeta.segments <= 35 ? 10.5 : 8.5;
                  return (
                    <g key={i}>
                      <path d={wedgePath(170, 170, 152, a0 + 0.4, a1 - 0.4)} fill={TIER_COLORS[ti]} stroke="#1c1917" strokeWidth={1} />
                      <text x={tx} y={ty} fill={TIER_TEXT[ti]} fontSize={fontSize} fontWeight={800} textAnchor="middle" dominantBaseline="middle"
                        transform={`rotate(${mid} ${tx} ${ty})`}>
                        {(cents / 100).toFixed(2)}
                      </text>
                    </g>
                  );
                })}
                {stageLayout.map((cents, i) => {
                  const [dx, dy] = polar(170, 170, 158, i * segAngle);
                  const ti = tierIndexFor(stageMeta.risk, stageMeta.segments, cents);
                  return <circle key={`d${i}`} cx={dx} cy={dy} r={3.4} fill={TIER_COLORS[ti]} stroke="#f5f5f4" strokeWidth={1} />;
                })}
              </g>
              <circle cx={170} cy={170} r={44} fill="#0c0a09" stroke="#f5f5f4" strokeWidth={3} />
              <text x={170} y={170} fill="#facc15" fontSize={landedIndex !== null && lastBet ? 17 : 24} fontWeight={900} textAnchor="middle" dominantBaseline="middle">
                {landedIndex !== null && lastBet ? `${lastBet.result?.multiplier.toFixed(2)}×` : "🎡"}
              </text>
            </svg>
          </div>

          {/* legend — payout chips underlined in their segment colour */}
          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 14 }} aria-label="Payouts on this wheel">
            {legend.map(([cents, count]) => {
              const ti = tierIndexFor(stageMeta.risk, stageMeta.segments, cents);
              return (
                <span key={cents} style={{ background: "#0c0a09", color: "#fafaf9", borderRadius: 9, padding: "7px 12px", fontWeight: 900, fontSize: 14, borderBottom: `4px solid ${TIER_COLORS[ti]}` }}>
                  {(cents / 100).toFixed(2)}× <span style={{ color: "#a8a29e", fontWeight: 700, fontSize: 12 }}>· {count}</span>
                </span>
              );
            })}
          </div>

          <div style={{ minHeight: 30, marginTop: 12, fontWeight: 900, fontSize: 17 }} aria-live="polite">
            {spinning && <span style={{ color: "#facc15" }}>Spinning…</span>}
            {!spinning && lastBet && landedIndex !== null && (
              lastBet.payout > 0
                ? <span style={{ color: "#22c55e" }}>Segment {lastBet.result?.position} — {lastBet.result?.multiplier.toFixed(2)}× · won {lastBet.payout} pts</span>
                : <span style={{ color: "#ef4444" }}>Segment {lastBet.result?.position} — 0.00× · lost {lastBet.stake} pts</span>
            )}
            {!spinning && !lastBet && <span style={{ color: "#d6d3d1", fontSize: 14.5, fontWeight: 700 }}>Set your stake, segments and risk, then Bet — the pointer segment pays out.</span>}
          </div>
        </div>
      </div>

      {/* In-component mid ads (Emmanuel, 3 Dec 2026): 3 of the page's
          mid units live inside the game component, ABOVE My bets —
          never inside the game panel itself. With the page shell's
          mid seam at 3, Wheel totals 2 top + 3 here + 3 shell + 6
          bottom = 14 ads at all times. */}
      <AdSlot placement="mid" count={3} />

      {/* Verify link (Part 34 follow-up): any player can recompute a
          spin themselves on the public /verify page. */}
      <div style={{ textAlign: "right" }}>
        <a href="/verify" style={{ color: "#facc15", fontWeight: 800, fontSize: 14.5, textDecoration: "none" }}>🔍 Verify your bet →</a>
      </div>

      {/* ----- my bets ----- */}
      <div style={card}>
        <h2 style={{ margin: "0 0 6px", fontSize: 19 }}>My bets</h2>
        <p style={{ color: "#a8a29e", margin: "0 0 12px", fontSize: 13.5 }}>Your last 20 bets — your full bet history lives in your Profile.</p>
        {history.length === 0 && <p style={{ color: "#a8a29e", margin: 0 }}>No Wheel bets yet — your settled spins will appear here with their verification details.</p>}
        {/* BC.Game-style history table (Emmanuel, 30 Nov 2026): header
            Game | Multiplier | Profit, then spacious rounded row cards —
            game left, the landed multiplier centred, profit right
            (wins green with +, losses plain with −, in points). Stake,
            segments/risk, time and verification detail live in the
            tap-to-expand panel. Recent-20 window in an internal scroll
            box showing exactly 15 rows (height measured from the real
            rows at runtime, so it is 15 on phone and desktop alike);
            rows 16–20 scroll inside the box and the page never grows.
            Slicing is render-only — Live Stats still reads the full
            loaded history. Wheel bets only (history is fetched with
            ?game=wheel). */}
        {history.length > 0 && (
          <div aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", padding: "0 14px", marginBottom: 8, color: "#a8a29e", fontSize: 12, fontWeight: 800, letterSpacing: 0.4, textTransform: "uppercase" }}>
            <span>Game</span>
            <span style={{ textAlign: "center" }}>Multiplier</span>
            <span style={{ textAlign: "right" }}>Profit</span>
          </div>
        )}
        <div ref={betsBoxRef} className="wheel-my-bets" style={{ display: "grid", gap: 6, maxHeight: betsBoxH ?? 720, overflowY: "auto" }}>
          {history.slice(0, 20).map((b) => {
            const open = openBet === b.id;
            const profit = b.payout - b.stake;
            const won = b.state === "cashed_out" && profit > 0;
            return (
              <div key={b.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px" }}>
                <button type="button" onClick={() => setOpenBet(open ? null : b.id)} aria-expanded={open}
                  style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", width: "100%", fontWeight: 800, gap: 8 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <span aria-hidden="true" style={{ fontSize: 18 }}>🎡</span>
                    <span>Wheel</span>
                    {b.state === "placed" && <span aria-hidden="true" style={{ fontSize: 13 }}>⏳</span>}
                  </span>
                  <span style={{ textAlign: "center", fontVariantNumeric: "tabular-nums" }}>{b.state === "placed" ? "—" : `${(b.result?.multiplier ?? 0).toFixed(2)}×`}</span>
                  <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", color: b.state === "placed" ? "#a8a29e" : won ? "#22c55e" : "#fafaf9" }}>
                    {b.state === "placed" ? "open" : `${won ? "+" : "−"}${Math.abs(profit)} pts`}
                  </span>
                </button>
                {open && (
                  <div style={{ color: "#d6d3d1", fontSize: 13, display: "grid", gap: 4, marginTop: 10, overflowWrap: "anywhere" }}>
                    <div>Stake: {b.stake} pts · Segments: {b.params.segments ?? "—"} · Risk: {(b.params.risk ?? "—").toString()} · Payout: {b.payout} pts</div>
                    <div>Position: {b.result ? `${b.result.position} of ${b.result.segments} (segment index ${b.result.segmentIndex})` : "—"}</div>
                    <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                    <div>Server seed hash (at bet time): <code>{b.serverSeedHash}</code></div>
                    <div>Revealed server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "revealed when you rotate in Seed Setting"}</div>
                    <div>Placed: {new Date(b.createdAt).toLocaleString()}</div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {fairnessCard}

      {/* ----- seed setting (shared sheet, Part 34) ----- */}
      <button type="button" onClick={() => setSeedOpen(true)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "14px 16px", cursor: "pointer", color: "#fafaf9", fontFamily: "inherit", textAlign: "left" }}>
        <span>
          <span style={{ display: "block", fontWeight: 800, fontSize: 15 }}>🌱 Seed Setting</span>
          <span style={{ display: "block", color: "#a8a29e", fontSize: 12.5, marginTop: 2 }}>Current &amp; next seed hashes, rotate and reveal</span>
        </span>
        <span aria-hidden="true" style={{ color: "#a8a29e", fontSize: 18 }}>›</span>
      </button>
      <SeedSettingSheet token={token ?? ""} open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { if (token) void loadHistory(token); }} />

      {/* ----- settings sheet ----- */}
      {sheet && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Settings">
          <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.6)" }} onClick={() => setSheet(false)} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", width: "min(560px,94vw)", maxHeight: "88vh", overflowY: "auto", background: "#1c1917", border: "1px solid #44403c", borderRadius: 18, padding: 22 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              <b style={{ fontSize: 17 }}>Settings</b>
              <button type="button" onClick={() => setSheet(false)} aria-label="Close settings" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 12px", fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>

            <div style={{ fontWeight: 900, margin: "12px 0 4px" }}>Help</div>
            {[
              { id: "what", label: "What Game Is This?" },
              { id: "fairness", label: "Fairness" },
              { id: "max", label: "Max Profits" },
            ].map((tp) => (
              <div key={tp.id} style={{ borderBottom: "1px solid #292524" }}>
                <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id}
                  style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "11px 0" }}>
                  <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "▸"}</span>
                </button>
                {topic === tp.id && tp.id === "what" && (
                  <div style={{ color: "#d6d3d1", lineHeight: 1.6, paddingBottom: 12, display: "grid", gap: 6 }}>
                    <div>1. Set your Amount, choose the number of Segments (10–50) with the slider, and pick a Risk Level — Low, Medium or High.</div>
                    <div>2. Tap Bet. The wheel spins and the segment under the pointer at the top decides your payout: the multiplier printed on that segment × your stake. A 0.00× segment loses the stake.</div>
                    <div>3. Low pays smaller multipliers on more segments; High puts everything on a single winning segment worth segments × 0.97. Every spin is settled instantly.</div>
                  </div>
                )}
                {topic === tp.id && tp.id === "fairness" && <div style={{ paddingBottom: 12 }}><FairnessContent /></div>}
                {topic === tp.id && tp.id === "max" && (
                  <div style={{ color: "#d6d3d1", lineHeight: 1.6, paddingBottom: 12 }}>
                    Stakes run from {limits.minStake} to {limits.maxStake} pts per spin, and the most a single bet can pay out is {limits.maxPayout} pts — a spin that would pay more pays exactly that. These limits are read live from the server.
                  </div>
                )}
              </div>
            ))}

            <button type="button" onClick={() => setSfxOn(!sfxOn)} aria-pressed={sfxOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "12px 0", borderBottom: "1px solid #292524" }}>
              <span>🔊 Sound Effects</span>
              <span style={{ background: sfxOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{sfxOn ? "On" : "Off"}</span>
            </button>
            <button type="button" onClick={() => setHotkeysOn(!hotkeysOn)} aria-pressed={hotkeysOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "12px 0", borderBottom: "1px solid #292524" }}>
              <span>⌨️ HotKeys <span style={{ color: "#a8a29e", fontWeight: 600, fontSize: 12.5 }}>A = half · S = double · Space = bet</span></span>
              <span style={{ background: hotkeysOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{hotkeysOn ? "On" : "Off"}</span>
            </button>
            <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "12px 0", borderBottom: "1px solid #292524" }}>
              <span>⚡ Instant Bet</span>
              <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
            </button>

            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>SEED</div>
            <button type="button" onClick={() => { setSheet(false); setSeedOpen(true); }} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
              <span>🌱 Seed Setting</span><span aria-hidden="true">›</span>
            </button>

            <a href="https://wa.me/?text=I%27m%20playing%20Wheel%20on%20Blaze%20%E2%80%94%20spin%20for%20multipliers%2C%20every%20spin%20provably%20fair.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fwheel" target="_blank" rel="noreferrer"
              style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: 14, fontWeight: 800, color: "#fafaf9", textDecoration: "none", marginTop: 18 }}>
              <span>💬 Share on WhatsApp</span><span aria-hidden="true">→</span>
            </a>
          </div>
        </div>
      )}

      {/* ----- live stats popup ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live Stats">
          <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,.6)" }} onClick={() => setStatsOpen(false)} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", width: "min(440px,94vw)", background: "#1c1917", border: "1px solid #44403c", borderRadius: 18, padding: 22 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <b style={{ fontSize: 17 }}>Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 12px", fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              {[
                { label: "Wagered", value: `${liveStats.wagered} pts` },
                { label: "Profit", value: `${liveStats.profit >= 0 ? "+" : ""}${liveStats.profit} pts` },
                { label: "Wins", value: String(liveStats.wins) },
                { label: "Losses", value: String(liveStats.losses) },
              ].map((s) => (
                <div key={s.label} style={{ background: "#0c0a09", borderRadius: 12, padding: 14 }}>
                  <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 700 }}>{s.label}</div>
                  <div style={{ fontSize: 20, fontWeight: 900 }}>{s.value}</div>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setStatsSince(Date.now())} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: 11, fontWeight: 800, cursor: "pointer", marginTop: 14 }}>Reset session stats</button>
            <p style={{ color: "#a8a29e", fontSize: 12, margin: "10px 0 0" }}>Session numbers only — this page, since it was opened or last reset.</p>
          </div>
        </div>
      )}
    </div>
  );
}
