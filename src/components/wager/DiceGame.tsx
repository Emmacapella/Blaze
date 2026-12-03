"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "../AdSlot";

// Classic Dice screen — BC.Game layout, Blaze maths. DISPLAY ONLY: every
// roll, payout and balance is decided by the server (POST /api/wager/bet,
// game "dice"). The client sends only stake + mode + chance + an
// idempotency key; it never sends a result, a payout or a balance. The
// payout/chance/slider sync below is a local mirror of the server formula
// (payout = floor(97 / chance)) so the panel feels instant — the server's
// numbers are the ones that settle.
//
// Blaze edge is 3%: payout = 97 / chance% (50% -> 1.94x, 10% -> 9.70x,
// 1% -> 97.00x). Chance is an integer 1..96.

type DiceBet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null;
  serverSeedHash: string; revealedServerSeed: string | null;
  params: { mode?: string; chance?: number };
  result: { roll?: number; mode?: string; chance?: number; target?: number; payoutMultiplier?: number; win?: boolean } | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };
// My bets windowing (Emmanuel, 1 Dec 2026): at most the last 20 bets, in a
// scroll box showing exactly 15 rows. Rows are fixed-height, single-line
// and flexShrink 0, so the visible count is pure arithmetic —
// 15 x 56 + 14 x 8 = 952px — identical at phone and desktop widths.
const MY_BETS_MAX = 20;
const MY_BETS_VISIBLE = 15;
const BET_ROW_H = 56;
const BET_ROW_GAP = 8;
type LastResult = { roll: number; win: boolean; payout: number; stake: number; multiplier: number; mode: string; target: number };

const MIN_CHANCE = 1;
const MAX_CHANCE = 96;
const clampChance = (c: number) => Math.min(MAX_CHANCE, Math.max(MIN_CHANCE, Math.round(c)));
const payoutCents = (chance: number) => Math.floor(9700 / clampChance(chance));
const targetFor = (mode: "under" | "over", chance: number) => (mode === "under" ? chance : 100 - chance);
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

// ----- in-browser verification (decides nothing; recomputes a REVEALED seed) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function rollFromSeed(serverSeed: string, clientSeed: string, nonce: number): Promise<number> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${clientSeed}:${nonce}`));
  const digest = hexOf(sig);
  return Math.floor((parseInt(digest.slice(0, 8), 16) / 2 ** 32) * 10001) / 100;
}
async function sha256HexStr(s: string): Promise<string> {
  return hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Yes. Every roll is decided from a seed pair <b style={{ color: "#fafaf9" }}>before you bet</b>: the hash of the
        server seed is shown in Seed Setting before you play, and the roll follows from the seeds by a
        public formula. Blaze cannot change a roll after your bet is placed.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Your account has an active seed pair: a secret server seed (only its SHA-256 hash is shown) and a client seed you can change. Each bet uses the pair with a nonce that counts up 0, 1, 2, …</li>
          <li>The roll is HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce). Take the first 8 hex digits as a number ÷ 2<sup>32</sup> × 10001, rounded down, ÷ 100 — a roll from 0.00 to 100.00.</li>
          <li>The payout is 97 ÷ your win chance — the 97 is the house edge (3%). Roll Under T wins when the roll is below T; Roll Over T wins when it is above T; landing exactly on T loses.</li>
          <li>When you rotate your seeds (Seed Setting), the old server seed is revealed. Check that SHA-256(revealed seed) equals the hash shown before, then recompute any roll from that pair yourself — every bet in My bets carries its nonce and client seed, and a Verify button appears once its seed is revealed.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a real recomputed roll</b>
        <div>Server seed (example): <code>blaze-doc-example-server-seed</code> — its SHA-256 is <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code></div>
        <div>HMAC-SHA256(server seed, &quot;blaze-doc-example-client:7&quot;) = <code>27946ad25c5e6dbf020f39f4028a104dabd96d6ccef0a01c2c4f5fbea6fc797b</code></div>
        <div>First 8 hex digits: <code>27946ad2</code> = 664,038,098 → ÷ 2<sup>32</sup> ≈ 0.1546084 → × 10001 ≈ 1546.46 → rounded down = 1546</div>
        <div>Roll = <b style={{ color: "#fafaf9" }}>15.46</b> — a Roll Under 50 bet (50% chance, 1.94×) wins with this roll; a Roll Under 10 bet loses.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a roll?</b> No. Changing the server seed after its
        hash is published would break the SHA-256 check, and the roll follows from the seeds by the public formula —
        there is nothing left to adjust. That is what &quot;provably fair&quot; means here: don&apos;t trust us, verify.
      </p>
    </div>
  );
}

const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20, marginTop: 20, textAlign: "left" };
const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, color: "#fafaf9", padding: "11px 12px", fontWeight: 800, fontSize: 15 };
const smallBtn: React.CSSProperties = { background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, padding: "8px 12px", fontWeight: 800, cursor: "pointer", fontSize: 13 };

type AutoCfg = {
  stake: string; count: string;
  onWinMode: "reset" | "inc"; onWinPct: string;
  onLossMode: "reset" | "inc"; onLossPct: string;
  stopWin: string; stopLoss: string;
};

export default function DiceGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [history, setHistory] = useState<DiceBet[]>([]);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [seedOpen, setSeedOpen] = useState(false);
  const [mode, setMode] = useState<"under" | "over">("under");
  const [chance, setChance] = useState(50);
  const [stake, setStake] = useState("50");
  const [tab, setTab] = useState<"manual" | "auto">("manual");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [last, setLast] = useState<LastResult | null>(null);
  const [openBet, setOpenBet] = useState<string | null>(null);
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});
  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);
  const [rolling, setRolling] = useState(false);
  const [displayRoll, setDisplayRoll] = useState<number | null>(null);
  const tumbleRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTumble = useCallback(() => { if (tumbleRef.current) { clearInterval(tumbleRef.current); tumbleRef.current = null; } }, []);
  useEffect(() => () => stopTumble(), [stopTumble]);
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);

  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const autoRun = useRef<{ stop: boolean } | null>(null);

  const myBets = history.slice(0, MY_BETS_MAX);
  const selectedBet = myBets.find((b) => b.id === openBet) ?? null;
  const target = targetFor(mode, chance);
  const pCents = payoutCents(chance);
  const stakeNum = Math.floor(Number(stake)) || 0;
  const potentialPayout = stakeNum > 0 ? Math.min(limits.maxPayout, Math.floor((stakeNum * pCents) / 100)) : 0;

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=dice");
    if (res.ok) {
      setHistory(data.bets as DiceBet[]);
      if (data.limits) setLimits(data.limits as Limits);
      if (typeof data.balance === "number") onBalance(data.balance);
    }
  }, [api, onBalance]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); } }, [token, loadHistory]);

  const placeBet = useCallback(async (stakeValue: number, useMode: "under" | "over", useChance: number): Promise<{ bet: DiceBet; balance: number } | { error: string }> => {
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "dice", stake: stakeValue, idempotencyKey: newKey(), params: { mode: useMode, chance: useChance } }),
    });
    if (!res.ok) return { error: (data as { error?: string }).error ?? "Bet failed" };
    return { bet: data.bet as DiceBet, balance: data.balance as number };
  }, [api]);

  const applyResult = useCallback((bet: DiceBet, stakeValue: number) => {
    const r = bet.result;
    const win = bet.state === "cashed_out";
    if (r && typeof r.roll === "number") {
      setLast({ roll: r.roll, win, payout: bet.payout, stake: stakeValue, multiplier: r.payoutMultiplier ?? payoutCents(r.chance ?? 50) / 100, mode: r.mode ?? "under", target: r.target ?? 0 });
    }
    if (win) sfx.cashout(); else sfx.crash();
  }, []);

  const doBet = useCallback(async () => {
    if (busy || autoOn) return;
    setError("");
    if (!token) { setError("Sign in to place a bet."); return; }
    if (!Number.isInteger(stakeNum) || stakeNum < limits.minStake || stakeNum > limits.maxStake) {
      setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`);
      return;
    }
    setBusy(true);
    sfx.click();
    // Instant Bet (Emmanuel, settled 2 Dec 2026; shared `blaze-instant`
    // key with Limbo): ON = no rolling at all — the hexagon keeps the
    // previous roll (pulsing) and the final roll shows the moment the
    // server answers, zero added waits. OFF = the normal roll: the
    // hexagon tumbles while the bet is in flight and for at least
    // ~650ms, then settles on the server's roll. The outcome is always
    // computed server-side; instant only skips client animation.
    const t0 = Date.now();
    if (!instantOn) {
      setRolling(true);
      tumbleRef.current = setInterval(() => setDisplayRoll(Math.floor(Math.random() * 10001) / 100), 60);
    }
    try {
      const out = await placeBet(stakeNum, mode, chance);
      if ("error" in out) { stopTumble(); setRolling(false); setError(out.error); return; }
      if (!instantOn) {
        const wait = 650 - (Date.now() - t0);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      stopTumble();
      setRolling(false);
      applyResult(out.bet, stakeNum);
      if (typeof out.balance === "number") onBalance(out.balance);
      await loadHistory();
    } catch { stopTumble(); setRolling(false); setError("Bet failed — check your connection and try again."); }
    finally { setBusy(false); }
  }, [busy, autoOn, token, stakeNum, limits, mode, chance, placeBet, applyResult, onBalance, loadHistory, instantOn, stopTumble]);

  // ----- auto bet (client-orchestrated over the normal bet endpoint) -----
  const stopAuto = useCallback((msg: string) => {
    if (autoRun.current) autoRun.current.stop = true;
    setAutoOn(false);
    setAutoMsg(msg);
  }, []);

  const startAuto = useCallback(async () => {
    if (autoOn || busy) return;
    setError("");
    if (!token) { setError("Sign in to place a bet."); return; }
    const base = Math.floor(Number(autoCfg.stake)) || 0;
    if (!Number.isInteger(base) || base < limits.minStake || base > limits.maxStake) {
      setError(`Auto stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`);
      return;
    }
    const total = Math.floor(Number(autoCfg.count)) || 0; // 0 = unlimited
    const run = { stop: false };
    autoRun.current = run;
    setAutoOn(true);
    setAutoMsg("Auto bet running…");
    let next = base;
    let placed = 0;
    let profit = 0;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    while (!run.stop) {
      if (total > 0 && placed >= total) { setAutoMsg(`Auto bet stopped — ${placed} bets placed.`); break; }
      const out = await placeBet(next, mode, chance);
      if ("error" in out) { setAutoMsg(`Auto bet stopped — ${out.error}`); break; }
      placed++;
      const won = out.bet.state === "cashed_out";
      profit += out.bet.payout - next;
      applyResult(out.bet, next);
      if (typeof out.balance === "number") onBalance(out.balance);
      setAutoStats({ placed, profit, nextStake: next });
      void loadHistory();
      // stop conditions
      const stopWin = Number(autoCfg.stopWin) || 0;
      const stopLoss = Number(autoCfg.stopLoss) || 0;
      if (stopWin > 0 && profit >= stopWin) { setAutoMsg(`Auto bet stopped — profit reached +${profit} pts.`); break; }
      if (stopLoss > 0 && profit <= -stopLoss) { setAutoMsg(`Auto bet stopped — loss reached ${profit} pts.`); break; }
      // progression
      if (won) {
        next = autoCfg.onWinMode === "inc" ? Math.floor(next * (1 + (Number(autoCfg.onWinPct) || 0) / 100)) : base;
      } else {
        next = autoCfg.onLossMode === "inc" ? Math.floor(next * (1 + (Number(autoCfg.onLossPct) || 0) / 100)) : base;
      }
      next = Math.max(limits.minStake, next);
      if (next > limits.maxStake) { setAutoMsg(`Auto bet stopped — next stake ${next} pts exceeds the ${limits.maxStake} pt maximum.`); break; }
      setAutoStats({ placed, profit, nextStake: next });
      await sleep(instantOn ? 120 : 450);
    }
    autoRun.current = null;
    setAutoOn(false);
    void loadHistory();
  }, [autoOn, busy, token, autoCfg, limits, mode, chance, placeBet, applyResult, onBalance, loadHistory, instantOn]);

  useEffect(() => () => { if (autoRun.current) autoRun.current.stop = true; }, []);

  // ----- hotkeys: A half, S double, SPACE bet (toggle, default off) -----
  useEffect(() => {
    if (!hotkeysOn) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      if (e.key === "a" || e.key === "A") { setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (e.key === "s" || e.key === "S") { setStake((s) => String(Math.min(limits.maxStake, Math.floor((Number(s) || 0) * 2)))); }
      else if (e.key === " " && tab === "manual") { e.preventDefault(); void doBet(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkeysOn, limits, tab, doBet]);

  const halfStake = () => setStake(String(Math.max(limits.minStake, Math.floor(stakeNum / 2) || limits.minStake)));
  const doubleStake = () => setStake(String(Math.min(limits.maxStake, stakeNum > 0 ? stakeNum * 2 : limits.minStake)));

  const onSlider = (v: number) => {
    const t = Math.min(100, Math.max(0, Math.round(v)));
    if (mode === "under") setChance(clampChance(t));
    else setChance(clampChance(100 - t));
  };
  const onPayoutText = (txt: string) => {
    const x = Number(txt);
    if (Number.isFinite(x) && x > 1) setChance(clampChance(Math.round(97 / x)));
  };
  const stepPayout = (dir: 1 | -1) => {
    const cur = pCents / 100;
    const nextVal = Math.max(1.01, Math.round((cur + dir * 0.01) * 100) / 100);
    setChance(clampChance(Math.round(97 / nextVal)));
  };

  const verifyBet = async (b: DiceBet) => {
    if (!b.revealedServerSeed || b.clientSeed == null || b.nonce == null || !b.result?.roll) return;
    const [hash, roll] = await Promise.all([sha256HexStr(b.revealedServerSeed), rollFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce)]);
    const ok = hash === b.serverSeedHash && Math.abs(roll - b.result.roll) < 0.001;
    setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — recomputed roll ${roll.toFixed(2)} and the seed hashes to the value published before the bet.` : `✗ Mismatch — recomputed ${roll.toFixed(2)}, hash ${hash === b.serverSeedHash ? "matches" : "DIFFERS"}.` }));
  };

  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    profit: sessionBets.reduce((a, b) => a + b.payout - b.stake, 0),
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };

  const sliderBg = mode === "under"
    ? `linear-gradient(to right, #22c55e 0%, #22c55e ${target}%, #f43f5e ${target}%, #f43f5e 100%)`
    : `linear-gradient(to right, #f43f5e 0%, #f43f5e ${target}%, #22c55e ${target}%, #22c55e 100%)`;

  const topics = [
    { id: "what", label: "What Game Is This?" },
    { id: "fairness", label: "Fairness" },
    { id: "max", label: "Max Profits" },
  ] as const;

  return (
    <div>
      <style>{`
        .dice-layout{display:grid;gap:16px}
        @media (min-width:900px){ .dice-layout{grid-template-columns:340px 1fr} }
        @keyframes diceinstpulse{0%,100%{opacity:1}50%{opacity:.55}}
        .dice-inst-pulse{animation:diceinstpulse .45s ease-in-out infinite}
        .dice-footer{display:grid;grid-template-columns:1fr 1.2fr 1fr;gap:8px}
        .dice-footer>div{min-width:0}
        .dice-footer input{min-width:0}
        .dice-slider{-webkit-appearance:none;appearance:none;width:100%;height:14px;border-radius:999px;outline-offset:4px;cursor:pointer}
        .dice-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:26px;height:26px;border-radius:6px;background:#fafaf9;border:3px solid #1c1917;box-shadow:0 2px 8px rgba(0,0,0,.55);cursor:grab}
        .dice-slider::-moz-range-thumb{width:22px;height:22px;border-radius:6px;background:#fafaf9;border:3px solid #1c1917;box-shadow:0 2px 8px rgba(0,0,0,.55);cursor:grab}
      `}</style>

      <div style={card}>
        <div className="dice-layout">
          {/* ---------- bet panel ---------- */}
          <div>
            <div style={{ display: "flex", background: "#0c0a09", borderRadius: 11, padding: 4, gap: 4 }} role="tablist" aria-label="Bet mode">
              {(["manual", "auto"] as const).map((m) => (
                <button key={m} type="button" role="tab" aria-selected={tab === m} onClick={() => setTab(m)} style={{ flex: 1, background: tab === m ? "#292524" : "transparent", color: "#fafaf9", border: 0, borderRadius: 8, padding: "9px 0", fontWeight: 900, cursor: "pointer", textTransform: "capitalize" }}>{m}</button>
              ))}
            </div>

            {tab === "manual" && (
              <div style={{ marginTop: 14, display: "grid", gap: 12 }}>
                <div>
                  <label htmlFor="dice-amount" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Amount (pts)</label>
                  <div style={{ display: "flex", gap: 6, marginTop: 5 }}>
                    <input id="dice-amount" style={{ ...input, flex: 1 }} inputMode="numeric" value={stake} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Bet amount in points" />
                    <button type="button" onClick={halfStake} style={smallBtn} aria-label="Half amount">½</button>
                    <button type="button" onClick={doubleStake} style={smallBtn} aria-label="Double amount">2×</button>
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                    {[10, 50, 100].map((q) => (
                      <button key={q} type="button" onClick={() => setStake(String(q))} style={{ ...smallBtn, flex: 1, padding: "6px 0", fontSize: 12.5 }}>{q}</button>
                    ))}
                  </div>
                </div>
                <div>
                  <label htmlFor="dice-winamount" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Win Amount (payout if you win)</label>
                  <input id="dice-winamount" style={{ ...input, marginTop: 5, color: "#4ade80" }} value={potentialPayout.toLocaleString()} disabled aria-label="Payout if you win" />
                </div>
                <button type="button" onClick={() => void doBet()} disabled={busy || autoOn} style={{ background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: busy ? "wait" : "pointer", opacity: busy ? 0.7 : 1 }}>
                  {busy ? "Rolling…" : "Bet"}
                </button>
                {!token && <div style={{ fontSize: 13, color: "#a8a29e" }}><a href="/account" style={{ color: "#fb923c", fontWeight: 800 }}>Sign in</a> to place a bet with real points.</div>}
              </div>
            )}

            {tab === "auto" && (
              <div style={{ marginTop: 14, display: "grid", gap: 12 }}>
                <div>
                  <label htmlFor="dice-auto-amount" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Amount (pts)</label>
                  <div style={{ display: "flex", gap: 6, marginTop: 5 }}>
                    <input id="dice-auto-amount" style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.stake} onChange={(e) => setAutoCfg({ ...autoCfg, stake: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Auto bet amount in points" />
                    <button type="button" onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.max(limits.minStake, Math.floor((Number(autoCfg.stake) || 0) / 2))) })} style={smallBtn} aria-label="Half auto amount">½</button>
                    <button type="button" onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.min(limits.maxStake, (Number(autoCfg.stake) || 0) * 2)) })} style={smallBtn} aria-label="Double auto amount">2×</button>
                  </div>
                </div>
                <div>
                  <label htmlFor="dice-auto-count" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Number of Bets (0 = ∞)</label>
                  <div style={{ display: "flex", gap: 6, marginTop: 5 }}>
                    <input id="dice-auto-count" style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.count} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} placeholder="0 = ∞" aria-label="Number of auto bets" />
                    {[10, 100].map((q) => (
                      <button key={q} type="button" onClick={() => setAutoCfg({ ...autoCfg, count: String(q) })} style={smallBtn}>{q}</button>
                    ))}
                    <button type="button" onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={smallBtn} aria-label="Unlimited bets">∞</button>
                  </div>
                </div>
                <button type="button" onClick={() => (autoOn ? stopAuto("Auto bet stopped.") : void startAuto())} style={{ background: autoOn ? "#f43f5e" : "#22c55e", color: autoOn ? "#fff" : "#052e12", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>
                  {autoOn ? "Stop Auto Bet" : "Start Auto Bet"}
                </button>
                <div style={{ fontSize: 13, color: "#a8a29e", minHeight: 18 }} aria-live="polite">
                  {autoMsg || "Auto Bet stopped · 0 Bets"}
                  {autoOn && ` · Placed ${autoStats.placed} · P/L ${autoStats.profit >= 0 ? "+" : ""}${autoStats.profit} pts · Next ${autoStats.nextStake} pts`}
                </div>
                <button type="button" onClick={() => setShowAdv(!showAdv)} aria-expanded={showAdv} style={{ ...smallBtn, justifySelf: "start" }}>Advanced Options {showAdv ? "▾" : "›"}</button>
                {showAdv && (
                  <div style={{ display: "grid", gap: 10, background: "#0c0a09", borderRadius: 12, padding: 12 }}>
                    {([
                      { label: "On win", modeKey: "onWinMode", pctKey: "onWinPct" },
                      { label: "On loss", modeKey: "onLossMode", pctKey: "onLossPct" },
                    ] as const).map((row) => (
                      <div key={row.label} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13, fontWeight: 800, width: 52 }}>{row.label}</span>
                        <button type="button" onClick={() => setAutoCfg({ ...autoCfg, [row.modeKey]: "reset" })} style={{ ...smallBtn, background: autoCfg[row.modeKey] === "reset" ? "#f97316" : "#292524", color: autoCfg[row.modeKey] === "reset" ? "#1c0a00" : "#fafaf9" }}>Reset</button>
                        <button type="button" onClick={() => setAutoCfg({ ...autoCfg, [row.modeKey]: "inc" })} style={{ ...smallBtn, background: autoCfg[row.modeKey] === "inc" ? "#f97316" : "#292524", color: autoCfg[row.modeKey] === "inc" ? "#1c0a00" : "#fafaf9" }}>Increase by</button>
                        <input style={{ ...input, width: 76, padding: "8px 10px" }} inputMode="numeric" value={autoCfg[row.pctKey]} onChange={(e) => setAutoCfg({ ...autoCfg, [row.pctKey]: e.target.value.replace(/[^0-9]/g, "") })} aria-label={`${row.label} increase percent`} />
                        <span style={{ fontWeight: 800 }}>%</span>
                      </div>
                    ))}
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ fontSize: 13, fontWeight: 800, width: 52 }}>Stop win</span>
                      <input style={{ ...input, flex: 1, padding: "8px 10px" }} inputMode="numeric" value={autoCfg.stopWin} onChange={(e) => setAutoCfg({ ...autoCfg, stopWin: e.target.value.replace(/[^0-9]/g, "") })} placeholder="Profit pts" aria-label="Stop on win profit" />
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span style={{ fontSize: 13, fontWeight: 800, width: 52 }}>Stop loss</span>
                      <input style={{ ...input, flex: 1, padding: "8px 10px" }} inputMode="numeric" value={autoCfg.stopLoss} onChange={(e) => setAutoCfg({ ...autoCfg, stopLoss: e.target.value.replace(/[^0-9]/g, "") })} placeholder="Loss pts" aria-label="Stop on loss amount" />
                    </div>
                    <p style={{ margin: 0, fontSize: 12, color: "#a8a29e", lineHeight: 1.55 }}>Auto Bet is optional and should be used responsibly, in line with your limits. It uses the Roll {mode === "under" ? "Under" : "Over"} target and win chance set on the stage.</p>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
              <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
            </div>
            <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
              <span>⚡ Instant Bet</span>
              <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
            </button>
            {error && <div role="alert" style={{ marginTop: 12, background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca", borderRadius: 11, padding: "10px 12px", fontWeight: 700, fontSize: 13.5 }}>{error}</div>}
          </div>

          {/* ---------- stage ---------- */}
          <div style={{ background: "#0c0a09", borderRadius: 14, padding: "22px 18px 16px", textAlign: "center" }}>
            <div className={instantOn && busy ? "dice-inst-pulse" : undefined} style={{ position: "relative", width: 168, height: 146, margin: "0 auto" }} aria-live="polite" aria-label={rolling ? "Rolling" : last ? `Last roll ${last.roll.toFixed(2)}` : "No roll yet"}>
              <div style={{ position: "absolute", inset: 0, background: "#facc15", clipPath: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)" }} />
              <div style={{ position: "absolute", inset: 5, background: rolling ? "#fafaf9" : last ? (last.win ? "#dcfce7" : "#ffe4e6") : "#fafaf9", clipPath: "polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <span style={{ fontSize: 34, fontWeight: 900, color: "#1c1917" }}>{rolling && displayRoll != null ? displayRoll.toFixed(2) : last ? last.roll.toFixed(2) : "50.00"}</span>
              </div>
            </div>
            <div style={{ minHeight: 26, fontWeight: 900, marginTop: 10, fontSize: 16 }} aria-live="polite">
              {rolling ? <span style={{ color: "#a8a29e" }}>Rolling…</span> : last ? (last.win
                ? <span style={{ color: "#4ade80" }}>🎉 Rolled {last.roll.toFixed(2)} — you won {last.payout.toLocaleString()} pts ({last.multiplier.toFixed(2)}×)</span>
                : <span style={{ color: "#fb7185" }}>Rolled {last.roll.toFixed(2)} — no win this time</span>)
                : <span style={{ color: "#a8a29e" }}>Pick a target and roll</span>}
            </div>

            <div style={{ position: "relative", marginTop: 18, paddingTop: 10 }}>
              {last && (
                <div aria-hidden="true" style={{ position: "absolute", top: -2, left: `calc(${last.roll}% - 1px)`, width: 2, height: 22, background: "#fafaf9", borderRadius: 2 }} />
              )}
              <input className="dice-slider" type="range" min={0} max={100} step={1} value={target} onChange={(e) => onSlider(Number(e.target.value))} style={{ background: sliderBg }} aria-label={`Roll target ${target}`} />
              <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12, fontWeight: 800, marginTop: 5 }}>
                <span>0</span><span>25</span><span>50</span><span>75</span><span>100</span>
              </div>
            </div>

            {/* stage footer: Payout / Roll toggle / Win Chance — always in sync */}
            <div className="dice-footer" style={{ marginTop: 16, textAlign: "left" }}>
              <div>
                <label htmlFor="dice-payout" style={{ fontSize: 12, fontWeight: 800, color: "#a8a29e" }}>Payout</label>
                <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4 }}>
                  <input id="dice-payout" style={{ ...input, padding: "9px 8px", fontSize: 14 }} value={(pCents / 100).toFixed(2)} onChange={(e) => onPayoutText(e.target.value)} inputMode="decimal" aria-label="Payout multiplier" />
                  <span style={{ fontWeight: 900 }}>×</span>
                  <div style={{ display: "grid", gap: 3 }}>
                    <button type="button" onClick={() => stepPayout(1)} style={{ ...smallBtn, padding: "2px 8px", fontSize: 11 }} aria-label="Increase payout">▲</button>
                    <button type="button" onClick={() => stepPayout(-1)} style={{ ...smallBtn, padding: "2px 8px", fontSize: 11 }} aria-label="Decrease payout">▼</button>
                  </div>
                </div>
              </div>
              <div>
                <span style={{ fontSize: 12, fontWeight: 800, color: "#a8a29e" }}>Roll {mode === "under" ? "Under" : "Over"}</span>
                <button type="button" onClick={() => setMode(mode === "under" ? "over" : "under")} style={{ width: "100%", marginTop: 4, background: "#292524", color: "#fafaf9", border: "1px solid #44403c", borderRadius: 10, padding: "9px 8px", fontWeight: 900, fontSize: 15, cursor: "pointer" }} aria-label={`Switch to Roll ${mode === "under" ? "Over" : "Under"}`}>
                  {target} <span aria-hidden="true">⇄</span>
                </button>
              </div>
              <div>
                <label htmlFor="dice-chance" style={{ fontSize: 12, fontWeight: 800, color: "#a8a29e" }}>Win Chance</label>
                <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4 }}>
                  <input id="dice-chance" style={{ ...input, padding: "9px 8px", fontSize: 14 }} value={chance} onChange={(e) => { const v = Number(e.target.value.replace(/[^0-9]/g, "")); if (Number.isFinite(v) && v > 0) setChance(clampChance(v)); }} inputMode="numeric" aria-label="Win chance percent" />
                  <span style={{ fontWeight: 900 }}>%</span>
                  <div style={{ display: "grid", gap: 3 }}>
                    <button type="button" onClick={() => setChance(clampChance(chance + 1))} style={{ ...smallBtn, padding: "2px 8px", fontSize: 11 }} aria-label="Increase win chance">▲</button>
                    <button type="button" onClick={() => setChance(clampChance(chance - 1))} style={{ ...smallBtn, padding: "2px 8px", fontSize: 11 }} aria-label="Decrease win chance">▼</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ----- mid ads: 3 units above My bets (Emmanuel, 3 Dec 2026 — every game page carries 14 ads at all times: 2 top + 3 here + 3 in the page shell's mid seam + 6 bottom; never inside the gameplay surface) ----- */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets: last 20, 15 visible in a scroll box (BC.Game table) ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>My bets</h3>
        <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 10 }}>Your last {MY_BETS_MAX} Dice bets — tap a bet for its fairness details.</div>
        <div style={{ display: "flex", alignItems: "center", padding: "0 14px", marginBottom: 6, color: "#a8a29e", fontSize: 12, fontWeight: 800 }} aria-hidden="true">
          <span style={{ flex: 1.2 }}>Game</span>
          <span style={{ flex: 1, textAlign: "center" }}>Multiplier</span>
          <span style={{ flex: 1, textAlign: "right" }}>Profit</span>
        </div>
        {!token && <div style={{ color: "#a8a29e" }}>Sign in to see your Dice bets.</div>}
        {token && myBets.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: BET_ROW_GAP, maxHeight: MY_BETS_VISIBLE * BET_ROW_H + (MY_BETS_VISIBLE - 1) * BET_ROW_GAP, overflowY: "auto" }} role="list" aria-label="My last 20 bets">
          {myBets.map((b) => {
            const profit = b.payout - b.stake;
            return (
              <button key={b.id} type="button" role="listitem" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id}
                style={{ flex: `0 0 ${BET_ROW_H}px`, height: BET_ROW_H, boxSizing: "border-box", display: "flex", alignItems: "center", padding: "0 14px", background: "#0c0a09", border: openBet === b.id ? "1px solid #f97316" : "1px solid transparent", borderRadius: 14, cursor: "pointer", color: "#fafaf9", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
                <span style={{ flex: 1.2, display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                  <span aria-hidden="true" style={{ flexShrink: 0, width: 32, height: 32, borderRadius: 9, background: "#292524", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>🎲</span>
                  <span style={{ fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Dice</span>
                </span>
                <span style={{ flex: 1, textAlign: "center", fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                  {b.state === "placed" ? "…" : `${(b.result?.payoutMultiplier ?? 0).toFixed(2)}×`}
                </span>
                <span style={{ flex: 1, textAlign: "right", fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: b.state === "cashed_out" ? "#22c55e" : "#d6d3d1" }}>
                  {b.state === "placed" ? "open" : b.state === "cashed_out" ? `+${profit.toLocaleString()} pts` : `\u2212${b.stake.toLocaleString()} pts`}
                </span>
              </button>
            );
          })}
        </div>
        {selectedBet && (
          <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 12, display: "grid", gap: 3, wordBreak: "break-all", background: "#0c0a09", borderRadius: 12, padding: "10px 12px" }}>
            <div><b style={{ color: "#fafaf9" }}>Bet details</b> — stake {selectedBet.stake} pts · roll {(selectedBet.result?.roll ?? 0).toFixed(2)} · {selectedBet.result?.mode === "over" ? "Roll Over" : "Roll Under"} {selectedBet.result?.target} · chance {selectedBet.result?.chance}% · payout {selectedBet.payout} pts</div>
            <div>Nonce: {selectedBet.nonce ?? "—"} · Client seed: <code>{selectedBet.clientSeed ?? "—"}</code></div>
            <div>Server seed hash (published before the bet): <code>{selectedBet.serverSeedHash}</code></div>
            <div>Server seed: {selectedBet.revealedServerSeed ? <code>{selectedBet.revealedServerSeed}</code> : "still secret — rotate your seeds in Seed Setting to reveal it, then verify this bet"}</div>
            {selectedBet.revealedServerSeed && (
              <button type="button" onClick={() => void verifyBet(selectedBet)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this bet</button>
            )}
            {verifyOut[selectedBet.id] && <div style={{ fontWeight: 700 }}>{verifyOut[selectedBet.id]}</div>}
            <div style={{ color: "#a8a29e" }}>{new Date(selectedBet.createdAt).toLocaleString()}</div>
          </div>
        )}
      </div>

      {/* ---------- fairness card ---------- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 6px" }}>Provably fair</h3>
        <p style={{ color: "#a8a29e", fontSize: 13, margin: "0 0 4px" }}>Every roll is locked to a seed pair whose server-seed hash was published before the bet. Rotate your seeds in Seed Setting to reveal the old server seed, then re-check any bet under it.</p>
        <button type="button" onClick={() => setShowFair(!showFair)} aria-expanded={showFair} style={{ ...smallBtn, marginTop: 8 }}>{showFair ? "Hide" : "How"} fairness works {showFair ? "▾" : "›"}</button>
        {showFair && <FairnessContent />}
      </div>

      {/* ----- verify your bet: public fairness checker (Part 34) ----- */}
      <a href="/verify" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "14px 16px", color: "#fafaf9", textDecoration: "none" }}>
        <span>
          <span style={{ display: "block", fontWeight: 800, fontSize: 15 }}>🔍 Verify your bet</span>
          <span style={{ display: "block", color: "#a8a29e", fontSize: 12.5, marginTop: 2 }}>Recompute any roll yourself on the public fairness page</span>
        </span>
        <span aria-hidden="true" style={{ fontSize: 18, color: "#a8a29e" }}>›</span>
      </a>

      {/* ----- seed setting: visible entry point + shared sheet (Part 34) ----- */}
      <button type="button" onClick={() => setSeedOpen(true)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "14px 16px", cursor: "pointer", color: "#fafaf9", fontFamily: "inherit", textAlign: "left" }}>
        <span>
          <span style={{ display: "block", fontWeight: 800, fontSize: 15 }}>🌱 Seed Setting</span>
          <span style={{ display: "block", color: "#a8a29e", fontSize: 12.5, marginTop: 2 }}>Server seed hash · client seed · nonce — set new seeds any time</span>
        </span>
        <span aria-hidden="true" style={{ fontSize: 18, color: "#a8a29e" }}>›</span>
      </button>
      <SeedSettingSheet token={token} game="dice" gameLabel="Dice" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadHistory(); }} />

      {/* ---------- settings sheet ---------- */}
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
              {topics.map((tp) => (
                <div key={tp.id} style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                  <button type="button" onClick={() => setTopic(topic === tp.id ? null : tp.id)} aria-expanded={topic === tp.id} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                    <span>{tp.label}</span><span aria-hidden="true">{topic === tp.id ? "▾" : "›"}</span>
                  </button>
                  {topic === tp.id && tp.id === "what" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      Classic Dice is an instant roll game. Set your stake, pick a win chance (1–96%), and choose Roll Under or Roll Over. The server rolls a number from 0.00 to 100.00 — if it lands on your side of the target, you win your stake × the payout. A lower chance means a riskier target and a bigger payout: payout = 97 ÷ chance, so 50% pays 1.94× and 10% pays 9.70×.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts. If a winning roll would pay more than the cap, you are paid the cap.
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half bet amount · S = double bet amount · SPACE = bet. Works when you are not typing in a field.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Classic%20Dice%20on%20Blaze%20%E2%80%94%20pick%20a%20target%2C%20roll%20and%20win%20up%20to%2097x.%20Every%20roll%20is%20provably%20fair.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fdice" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>🔗 Share</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}

      {/* ---------- live stats popup ---------- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live Stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: "min(92vw, 430px)", background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
              <b style={{ fontSize: 17 }}>Live Stats</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Dice · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Dice bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
