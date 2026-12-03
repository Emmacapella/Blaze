"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "../AdSlot";

// Limbo screen (Part 25) — BC.Game layout, Blaze maths (3% edge).
// DISPLAY ONLY: every roll is drawn and settled on the server inside
// POST /api/wager/bet (seed pair + nonce, see src/lib/wager/limbo.ts).
// The client sends only stake + target; it never sends a result, a
// payout or a balance, and the reveal animation below only displays
// what the server already settled.

type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { targetCents?: number };
  result: { roll?: number; target?: number; win?: boolean } | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };
type AutoCfg = {
  stake: string; count: string;
  onWinMode: "reset" | "inc"; onWinPct: string;
  onLossMode: "reset" | "inc"; onLossPct: string;
  stopWin: string; stopLoss: string;
};

const MIN_CENTS = 101;
const MAX_CENTS = 999_999;
const clampCents = (c: number) => Math.min(MAX_CENTS, Math.max(MIN_CENTS, Math.round(c)));
// My bets windowing (Emmanuel, 1 Dec 2026): at most the last 20 bets, in a
// scroll box showing exactly 15 rows. Rows are fixed-height, single-line
// and flexShrink 0, so the visible count is pure arithmetic —
// 15 x 56 + 14 x 8 = 952px — identical at phone and desktop widths.
const MY_BETS_MAX = 20;
const MY_BETS_VISIBLE = 15;
const BET_ROW_H = 56;
const BET_ROW_GAP = 8;
const chanceOf = (cents: number) => 9700 / cents;
const fmtChance = (cents: number) => {
  const c = chanceOf(cents);
  return c >= 10 ? c.toFixed(2) : c >= 1 ? c.toFixed(3) : c.toFixed(4);
};
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

// ----- in-browser verification (decides nothing; recomputes a REVEALED seed) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function rollFromSeed(serverSeed: string, clientSeed: string, nonce: number): Promise<number> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${clientSeed}:${nonce}`));
  const digest = hexOf(sig);
  const r = parseInt(digest.slice(0, 13), 16) / 2 ** 52;
  return Math.max(100, Math.floor((0.97 / (1 - r)) * 100)) / 100;
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Yes. Your roll is decided <b style={{ color: "#fafaf9" }}>before you bet</b> by your own seed pair and cannot be
        changed afterwards. Blaze cannot pick a roll to make you lose — the roll already exists, locked to a hash
        you can see in advance in Seed Setting.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Your account holds a secret server seed (only its SHA-256 hash is shown while it is active), a client seed you can change, and a nonce that counts up with every bet.</li>
          <li>Each bet&apos;s roll comes from that pair by a public formula: HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce), take the first 13 hex digits ÷ 2<sup>52</sup> to get X, then roll = floor(0.97 ÷ (1 − X) × 100) ÷ 100 — never below 1.00×. The 0.97 is the house edge, so about 3.96% of rolls land on exactly 1.00×.</li>
          <li>You win when the roll is at or above your target payout. Your win chance is 97 ÷ target — a 2.00× target wins 48.5% of the time, a 10.00× target 9.7%.</li>
          <li>When you rotate your seeds (Seed Setting), the old server seed is revealed. Check that SHA-256(revealed seed) equals the hash shown before, then recompute any bet made under it with the Verify button in My bets, or any HMAC tool.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a bet that rolled 14.80×</b>
        <div>Server seed hash shown before the bet: <code>c7ab25c7927c9d138bb6d334d937f5ed92b23ade789f0c65c52fd812275eddc5</code></div>
        <div>Server seed revealed on rotation: <code>743b80e4a35e1e9a0b635ee2806dde4654e7ab9fa6f1a7f89484d2898ca5dcd9</code> — its SHA-256 is exactly the hash above.</div>
        <div>Client seed: <code>limbo-player-42</code> · Nonce: <code>3</code></div>
        <div>HMAC-SHA256(server seed, &quot;limbo-player-42:3&quot;) = <code>ef38e7f9a70229f7ff427f997cb2b9a48dcaf27b36c27f6c21dbf40acc04a4a7</code></div>
        <div>First 13 hex digits: <code>ef38e7f9a7022</code> = 4,208,443,025,682,466 → X = 4,208,443,025,682,466 ÷ 2<sup>52</sup> ≈ 0.934462</div>
        <div>0.97 ÷ (1 − 0.934462) ≈ 14.8006 → rounded down → <b style={{ color: "#fafaf9" }}>14.80×</b> — the exact roll of that bet. A 100-pt bet at a 2.00× target would have won 200 pts.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a roll?</b> No. Changing the server seed after its
        hash is published would break the SHA-256 check, and the roll follows from the seeds by the public formula —
        there is nothing left to adjust. That is what &quot;provably fair&quot; means here: don&apos;t trust us, verify.
      </p>
    </div>
  );
}

export default function LimboGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalanceLocal] = useState<number | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seedOpen, setSeedOpen] = useState(false);

  const [stake, setStake] = useState("50");
  const [targetCents, setTargetCents] = useState(200);
  const [payoutText, setPayoutText] = useState("2.00");
  const [chanceText, setChanceText] = useState("48.50");
  const [editing, setEditing] = useState<"payout" | "chance" | null>(null);

  const [lastRoll, setLastRoll] = useState<{ rollCents: number; targetCents: number; win: boolean; payout: number; stake: number } | null>(null);
  const [rolling, setRolling] = useState(false);
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const displayRef = useRef(100);
  const [displayCents, setDisplayCents] = useState(100);
  const rollTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoTargetCents, setAutoTargetCents] = useState(200);
  const [autoTargetText, setAutoTargetText] = useState("2.00");
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const autoRun = useRef(false);

  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  // Instant Bet (Emmanuel, 30 Nov 2026): ON skips ONLY the client reveal
  // animation — the outcome is computed server-side from the seed at
  // placement either way, so nothing about the bet itself changes.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [openBet, setOpenBet] = useState<string | null>(null);
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBalance = useCallback((n: unknown) => {
    if (typeof n === "number") { setBalanceLocal(n); onBalance(n); }
  }, [onBalance]);

  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=limbo");
    if (res.ok) {
      setHistory(data.bets as Bet[]);
      applyBalance(data.balance);
      if (data.limits) setLimits(data.limits as Limits);
    }
  }, [api, applyBalance]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); } }, [token, loadHistory]);

  // Keep the payout / chance text fields in step with the target whenever
  // the change did not come from the field being typed in.
  useEffect(() => { if (editing !== "payout") setPayoutText((targetCents / 100).toFixed(2)); }, [targetCents, editing]);
  useEffect(() => { if (editing !== "chance") setChanceText(fmtChance(targetCents)); }, [targetCents, editing]);

  function setTarget(cents: number) { setTargetCents(clampCents(cents)); }

  function onPayoutText(v: string) {
    setPayoutText(v);
    const x = Number(v);
    if (Number.isFinite(x) && x > 0) setTargetCents(clampCents(Math.round(x * 100)));
  }
  function onChanceText(v: string) {
    setChanceText(v);
    const x = Number(v);
    if (Number.isFinite(x) && x > 0) setTargetCents(clampCents(Math.round(9700 / x)));
  }

  // ----- betting -----
  // DISPLAY INTEGRITY (Emmanuel, 3 Dec 2026): the roll NEVER shows a
  // number the server didn't settle. The old random tumble is gone — it
  // could flash values above the bet's actual result. Now: on the tap
  // the stage goes to 1.00x (the minimum possible result, so it carries
  // no information about the outcome while the POST is in flight), and
  // once the settled result is known the display CLIMBS from 1.00x to
  // that exact result via climbTo — every frame at or below it.
  const beginRoll = useCallback(() => {
    if (rollTimer.current) clearInterval(rollTimer.current);
    if (settleTimer.current) clearInterval(settleTimer.current);
    displayRef.current = 100;
    setDisplayCents(100);
    setRolling(true);
  }, []);
  const stopScramble = useCallback((finalCents: number) => {
    if (rollTimer.current) clearInterval(rollTimer.current);
    displayRef.current = finalCents;
    setDisplayCents(finalCents);
    setRolling(false);
  }, []);
  // The bounded climb (~600ms, ease-out): rises monotonically from
  // 100 (1.00x) to finalCents. Every frame is FLOORED and then CLAMPED
  // to finalCents, so no frame can ever display a value above the
  // settled result — not even a one-frame rounding flash of +0.01x —
  // and a monotonic guard keeps the sequence non-decreasing. The last
  // frame is set to exactly finalCents. Duration is fixed whatever the
  // result size: a 50x climbs in the same ~600ms as a 1.23x (bigger
  // steps, same frame count, no stutter). A 1.00x result never calls
  // this — it does not roll at all. Instant mode never calls it either.
  const climbTo = (finalCents: number) => new Promise<void>((resolve) => {
    setRolling(false);
    setSettling(true);
    const t0 = performance.now();
    let prev = 100;
    if (settleTimer.current) clearInterval(settleTimer.current);
    settleTimer.current = setInterval(() => {
      const t = Math.min(1, (performance.now() - t0) / 600);
      const eased = 1 - Math.pow(1 - t, 3);
      let c = Math.floor(100 + (finalCents - 100) * eased);
      if (c > finalCents) c = finalCents;
      if (c < prev) c = prev;
      prev = c;
      displayRef.current = c;
      setDisplayCents(c);
      if (t >= 1) {
        if (settleTimer.current) clearInterval(settleTimer.current);
        displayRef.current = finalCents;
        setDisplayCents(finalCents);
        setSettling(false);
        resolve();
      }
    }, 30);
  });
  // Tap-to-result timing (testing aid): read medians off
  // window.__limboTimings or the console after a few bets in each mode.
  const recordTiming = (mode: "instant" | "normal", ms: number) => {
    try {
      const w = window as unknown as { __limboTimings?: { mode: string; ms: number }[] };
      (w.__limboTimings ??= []).push({ mode, ms: Math.round(ms) });
      console.info(`[limbo-timing] ${mode} tap-to-result ${Math.round(ms)}ms`);
    } catch { /* ignore */ }
  };
  useEffect(() => () => { if (rollTimer.current) clearInterval(rollTimer.current); if (settleTimer.current) clearInterval(settleTimer.current); }, []);

  // Warm connection: while the page is open and visible, a HEAD ping to
  // this page's own origin every ~20s keeps DNS/TCP/TLS hot, so the bet
  // POST doesn't pay connection setup inside the tap. Stops when hidden.
  useEffect(() => {
    const ping = () => {
      if (document.visibilityState !== "visible") return;
      void fetch(window.location.pathname, { method: "HEAD", cache: "no-store" }).catch(() => { /* best effort */ });
    };
    ping();
    const id = setInterval(ping, 20000);
    const onVis = () => { if (document.visibilityState === "visible") ping(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, []);

  const placeOnce = useCallback(async (stakeN: number, target: number): Promise<{ ok: boolean; bet?: Bet; error?: string; balance?: number }> => {
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "limbo", stake: stakeN, idempotencyKey: newKey(), params: { targetCents: target } }),
    });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Could not place bet", balance: typeof data.balance === "number" ? data.balance : undefined };
    return { ok: true, bet: data.bet as Bet, balance: typeof data.balance === "number" ? data.balance : undefined };
  }, [api, applyBalance]);

  async function placeManual() {
    if (busy || rolling || autoOn) return;
    const stakeN = Number(stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    setError(""); setBusy(true);
    const t0p = performance.now();
    // Rolling belongs to NORMAL mode only (Emmanuel, 2 Dec 2026):
    // Instant ON never rolls — the stage keeps the previous value
    // (pulsing) and the final multiplier pops in on the server answer.
    // Instant OFF: the stage goes to 1.00x on the tap, then climbs to
    // the settled result once it is known (display integrity, above).
    if (!instantOn) beginRoll();
    const reveal = (rollC: number) => { if (instantOn) { if (rollTimer.current) clearInterval(rollTimer.current); displayRef.current = rollC; setDisplayCents(rollC); setRolling(false); } else stopScramble(rollC); };
    try {
      const out = await placeOnce(stakeN, targetCents);
      if (!out.ok || !out.bet) { reveal(lastRoll?.rollCents ?? 100); setError(out.error || "Could not place bet"); }
      else {
        const rollC = Math.round((out.bet.result?.roll ?? 1) * 100);
        if (instantOn) {
          // Instant: ZERO added waits — lock the moment the answer lands.
          reveal(rollC);
        } else if (rollC <= 100) {
          // 1.00x result: NO roll at all — the value simply shows 1.00x
          // (it is already there from beginRoll) and locks.
          if (rollTimer.current) clearInterval(rollTimer.current);
          displayRef.current = 100;
          setDisplayCents(100);
          setRolling(false);
        } else {
          // Normal: the bounded climb, 1.00x -> the settled result.
          await climbTo(rollC);
        }
        const win = out.bet.state === "cashed_out";
        setLastRoll({ rollCents: rollC, targetCents: out.bet.params?.targetCents ?? targetCents, win, payout: out.bet.payout, stake: out.bet.stake });
        recordTiming(instantOn ? "instant" : "normal", performance.now() - t0p);
        if (win) sfx.cashout(); else sfx.crash();
        void loadHistory();
      }
    } catch { reveal(lastRoll?.rollCents ?? 100); setError("Network problem — tap again to retry safely"); }
    setBusy(false);
  }

  // ----- auto bet (client-orchestrated over the same bet endpoint) -----
  function stopAuto(msg: string) {
    autoRun.current = false;
    setAutoOn(false);
    setAutoMsg(msg);
  }

  async function startAuto() {
    setAutoMsg("");
    const stakeN = Number(autoCfg.stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setAutoMsg(`Amount must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    const countN = Number(autoCfg.count);
    const hasCount = autoCfg.count.trim() !== "" && Number.isFinite(countN) && countN > 0;
    autoRun.current = true;
    setAutoOn(true);
    let placed = 0; let profit = 0; let nextStake = stakeN; let localBalance = balance;
    setAutoStats({ placed, profit, nextStake });
    while (autoRun.current) {
      if (hasCount && placed >= countN) { stopAuto(`Done — placed ${placed} auto bets.`); break; }
      if (localBalance !== null && nextStake > localBalance) { stopAuto(`Stopped — the next stake (${nextStake} pts) is more than your balance.`); break; }
      const out = await placeOnce(nextStake, autoTargetCents);
      if (typeof out.balance === "number") localBalance = out.balance;
      if (!out.ok || !out.bet) { stopAuto(`Stopped — ${out.error || "bet rejected"}.`); break; }
      placed += 1;
      const won = out.bet.state === "cashed_out";
      profit += out.bet.payout - nextStake;
      setLastRoll({ rollCents: Math.round((out.bet.result?.roll ?? 1) * 100), targetCents: autoTargetCents, win: won, payout: out.bet.payout, stake: nextStake });
      setDisplayCents(Math.round((out.bet.result?.roll ?? 1) * 100));
      if (won) sfx.cashout(); else sfx.crash();
      const modeW = won ? autoCfg.onWinMode : autoCfg.onLossMode;
      const pct = Number(won ? autoCfg.onWinPct : autoCfg.onLossPct);
      nextStake = modeW === "inc" && Number.isFinite(pct) && pct > 0
        ? Math.min(limits.maxStake, Math.max(limits.minStake, Math.round(nextStake * (1 + pct / 100))))
        : stakeN;
      setAutoStats({ placed, profit, nextStake });
      const sw = Number(autoCfg.stopWin);
      if (autoCfg.stopWin.trim() && Number.isFinite(sw) && sw > 0 && profit >= sw) { stopAuto(`Stopped — session profit reached ${profit} pts (stop-on-win ${sw}).`); break; }
      const sl = Number(autoCfg.stopLoss);
      if (autoCfg.stopLoss.trim() && Number.isFinite(sl) && sl > 0 && -profit >= sl) { stopAuto(`Stopped — session loss reached ${-profit} pts (stop-on-loss ${sl}).`); break; }
      // Auto speed pass (Emmanuel, 2 Dec 2026): NO dead pause — the next
      // bet fires as soon as this answer is processed; the server round
      // trip is the only pacing. And My bets refreshes at most every 10
      // bets during a run (plus once when the run stops, below), so the
      // history GET stops competing with the next bet POST for bandwidth.
      // Bets stay strictly sequential: this answer still decides the next
      // stake and every stop check above, exactly as before.
      if (placed % 10 === 0) void loadHistory();
    }
    void loadHistory();
  }

  // ----- seeds: handled by the shared Seed Setting sheet (Part 34) -----

  // ----- verification -----
  async function verifyBet(b: Bet) {
    if (!b.revealedServerSeed || b.clientSeed === null || b.nonce === null) return;
    setVerifyOut((v) => ({ ...v, [b.id]: "Checking…" }));
    try {
      const roll = await rollFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce);
      const actual = b.result?.roll ?? null;
      const ok = actual !== null && Math.abs(roll - actual) < 0.001;
      setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — recomputed roll ${roll.toFixed(2)}× from the revealed seed.` : `✗ Mismatch — recomputed ${roll.toFixed(2)}×, bet shows ${actual?.toFixed(2)}×.` }));
    } catch { setVerifyOut((v) => ({ ...v, [b.id]: "Verification needs a modern browser (WebCrypto)." })); }
  }

  // ----- hotkeys (BC.Game Limbo): A half, S double, SPACE bet,
  // W payout −0.02, E payout +0.02. Off by default; never while typing. -----
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "a") { e.preventDefault(); setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (k === "s") { e.preventDefault(); setStake((s) => String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(s) || 0) * 2)))); }
      else if (k === "w") { e.preventDefault(); setTargetCents((c) => clampCents(c - 2)); }
      else if (k === "e") { e.preventDefault(); setTargetCents((c) => clampCents(c + 2)); }
      else if (k === " ") { e.preventDefault(); if (mode === "manual") void placeManual(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

  const myBets = history.slice(0, MY_BETS_MAX);
  const selectedBet = myBets.find((b) => b.id === openBet) ?? null;

  // ----- live stats (this session, from history since page open / reset) -----
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    profit: sessionBets.filter((b) => b.state === "cashed_out" || b.state === "busted").reduce((a, b) => a + b.payout - b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };

  const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18 };
  const input: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#0c0a09", color: "#fafaf9", border: "2px solid #44403c", borderRadius: 10, padding: "11px 12px", fontSize: 16, fontWeight: 700 };
  const chipBtn: React.CSSProperties = { background: "#292524", color: "#fafaf9", border: 0, borderRadius: 8, padding: "6px 10px", fontWeight: 800, cursor: "pointer" };
  const tabBtn = (active: boolean): React.CSSProperties => ({ flex: 1, background: active ? "#f97316" : "#292524", color: active ? "#1c0a00" : "#fafaf9", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" });
  const stepBtn: React.CSSProperties = { background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer", fontSize: 16 };

  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const potentialPayout = Math.min(limits.maxPayout, Math.floor(((Number.isInteger(stakeNum) ? stakeNum : 0) * targetCents) / 100));
  const shownCents = rolling || settling ? displayCents : (lastRoll?.rollCents ?? 100);
  const stageColor = rolling || settling ? "#fafaf9" : lastRoll ? (lastRoll.win ? "#22c55e" : "#f43f5e") : "#fafaf9";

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
          <p style={{ color: "#d6d3d1" }}>Limbo uses your Available points. Name your multiplier, stake, and beat the rocket.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const payoutField = (id: string) => (
    <div style={{ display: "flex", gap: 6 }}>
      <button type="button" style={stepBtn} aria-label="Decrease payout by 1" onClick={() => setTarget(targetCents - 100)}>−</button>
      <div style={{ position: "relative", flex: 1 }}>
        <input id={id} style={{ ...input, paddingRight: 30 }} inputMode="decimal" value={payoutText}
          onFocus={() => setEditing("payout")} onBlur={() => { setEditing(null); setPayoutText((targetCents / 100).toFixed(2)); }}
          onChange={(e) => onPayoutText(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Target payout multiplier" />
        <span style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", color: "#a8a29e", fontWeight: 800 }}>×</span>
      </div>
      <button type="button" style={stepBtn} aria-label="Increase payout by 1" onClick={() => setTarget(targetCents + 100)}>+</button>
    </div>
  );

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`
        .limbo-grid{display:grid;gap:16px}
        @media(min-width:900px){.limbo-grid{grid-template-columns:320px 1fr}}
        .limbo-stage{background:#000;background-image:radial-gradient(1px 1px at 12% 22%,#fff 50%,transparent 51%),radial-gradient(1.5px 1.5px at 32% 68%,#e7e5e4 50%,transparent 51%),radial-gradient(1px 1px at 54% 14%,#fff 50%,transparent 51%),radial-gradient(1px 1px at 71% 42%,#d6d3d1 50%,transparent 51%),radial-gradient(1.5px 1.5px at 86% 76%,#fff 50%,transparent 51%),radial-gradient(1px 1px at 44% 86%,#e7e5e4 50%,transparent 51%),radial-gradient(1px 1px at 92% 18%,#fff 50%,transparent 51%),radial-gradient(1px 1px at 6% 58%,#d6d3d1 50%,transparent 51%),radial-gradient(1px 1px at 63% 92%,#fff 50%,transparent 51%),radial-gradient(1.5px 1.5px at 24% 44%,#fff 50%,transparent 51%);border-radius:12px}
        @keyframes rocketshake{0%,100%{transform:translateY(0) rotate(0deg)}25%{transform:translateY(-4px) rotate(-3deg)}75%{transform:translateY(-9px) rotate(3deg)}}
        .rocket-live{animation:rocketshake .28s ease-in-out infinite}
        @keyframes instpulse{0%,100%{opacity:1}50%{opacity:.35}}
        .limbo-inst-pulse{animation:instpulse .45s ease-in-out infinite}
      `}</style>

      {/* recent rolls strip (mine) */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }} aria-label="My recent rolls">
        {history.slice(0, 20).map((b) => (
          <span key={b.id} style={{ background: b.state === "cashed_out" ? "#14532d" : "#3f1d1d", color: b.state === "cashed_out" ? "#86efac" : "#fca5a5", borderRadius: 999, padding: "4px 10px", fontWeight: 800, fontSize: 12.5, whiteSpace: "nowrap" }}>
            {(b.result?.roll ?? 0).toFixed(2)}×
          </span>
        ))}
        {history.length === 0 && <span style={{ color: "#a8a29e", fontSize: 13 }}>Your rolls will appear here.</span>}
      </div>

      <div className="limbo-grid">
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
              <input style={input} inputMode="numeric" value={stake} disabled={busy || rolling} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Amount in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={busy || rolling} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={chipBtn}>½</button>
                <button type="button" disabled={busy || rolling} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={chipBtn}>2×</button>
                {[limits.minStake, 50, 100, 500, limits.maxStake].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <button key={v} type="button" disabled={busy || rolling} onClick={() => setStake(String(v))} style={chipBtn}>{v}</button>
                ))}
              </div>

              <div style={{ display: "flex", gap: 6, margin: "0 0 8px", flexWrap: "wrap" }} aria-label="Payout presets">
                {[101, 200, 1000, 10000].map((c) => (
                  <button key={c} type="button" onClick={() => setTarget(c)} style={{ ...chipBtn, background: targetCents === c ? "#f97316" : "#292524", color: targetCents === c ? "#1c0a00" : "#fafaf9" }}>{(c / 100).toFixed(c === 101 ? 2 : 0)}×</button>
                ))}
              </div>

              <label htmlFor="limbo-payout" style={{ fontSize: 13, fontWeight: 800 }}>Payout</label>
              {payoutField("limbo-payout")}
              <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12.5, margin: "8px 0 14px", fontWeight: 700 }}>
                <span>Chance <b style={{ color: "#fafaf9" }}>{fmtChance(targetCents)}%</b></span>
                <span>Win <b style={{ color: "#22c55e" }}>{potentialPayout} pts</b> (+{Math.max(0, potentialPayout - (Number.isInteger(stakeNum) ? stakeNum : 0))})</span>
              </div>

              <button type="button" onClick={() => void placeManual()} disabled={busy || rolling || autoOn || !stakeOk} style={{ width: "100%", background: stakeOk ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk ? "pointer" : "not-allowed" }}>
                {rolling || settling ? "Rolling…" : "Bet"}
              </button>
              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts.</div>
            </>
          )}

          {mode === "auto" && (
            <>
              <label style={{ fontSize: 13, fontWeight: 800 }}>Amount (points)</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" value={autoCfg.stake} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, stake: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Auto bet amount in points" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.max(limits.minStake, Math.floor((Number(autoCfg.stake) || 0) / 2))) })} style={stepBtn}>½</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, stake: String(Math.min(limits.maxStake, (Number(autoCfg.stake) || 0) * 2)) })} style={stepBtn}>2×</button>
              </div>

              <label style={{ fontSize: 13, fontWeight: 800 }}>Number of Bets</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <input style={{ ...input, flex: 1 }} inputMode="numeric" placeholder="∞" value={autoCfg.count} disabled={autoOn} onChange={(e) => setAutoCfg({ ...autoCfg, count: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Number of auto bets" />
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "" })} style={{ ...stepBtn, background: autoCfg.count === "" ? "#f97316" : "#292524", color: autoCfg.count === "" ? "#1c0a00" : "#fafaf9" }}>∞</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "10" })} style={{ ...stepBtn, background: autoCfg.count === "10" ? "#f97316" : "#292524", color: autoCfg.count === "10" ? "#1c0a00" : "#fafaf9" }}>10</button>
                <button type="button" disabled={autoOn} onClick={() => setAutoCfg({ ...autoCfg, count: "100" })} style={{ ...stepBtn, background: autoCfg.count === "100" ? "#f97316" : "#292524", color: autoCfg.count === "100" ? "#1c0a00" : "#fafaf9" }}>100</button>
              </div>

              <button type="button" onClick={() => setShowAdv(!showAdv)} aria-expanded={showAdv} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", width: "100%", fontWeight: 900, margin: "2px 0 4px", color: "#fafaf9" }}>
                <span>Advanced Options</span><span aria-hidden="true">{showAdv ? "▾" : "▸"}</span>
              </button>
              {showAdv && (
                <div style={{ display: "grid", gap: 12, marginBottom: 12 }}>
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

              <label htmlFor="limbo-auto-payout" style={{ fontSize: 13, fontWeight: 800 }}>Payout</label>
              <div style={{ display: "flex", gap: 6, marginBottom: 4 }}>
                <button type="button" disabled={autoOn} style={stepBtn} aria-label="Decrease auto payout by 1" onClick={() => { const c = clampCents(autoTargetCents - 100); setAutoTargetCents(c); setAutoTargetText((c / 100).toFixed(2)); }}>−</button>
                <div style={{ position: "relative", flex: 1 }}>
                  <input id="limbo-auto-payout" style={{ ...input, paddingRight: 30 }} inputMode="decimal" value={autoTargetText} disabled={autoOn}
                    onChange={(e) => { const v = e.target.value.replace(/[^0-9.]/g, ""); setAutoTargetText(v); const x = Number(v); if (Number.isFinite(x) && x > 0) setAutoTargetCents(clampCents(Math.round(x * 100))); }}
                    onBlur={() => setAutoTargetText((autoTargetCents / 100).toFixed(2))} aria-label="Auto target payout multiplier" />
                  <span style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", color: "#a8a29e", fontWeight: 800 }}>×</span>
                </div>
                <button type="button" disabled={autoOn} style={stepBtn} aria-label="Increase auto payout by 1" onClick={() => { const c = clampCents(autoTargetCents + 100); setAutoTargetCents(c); setAutoTargetText((c / 100).toFixed(2)); }}>+</button>
              </div>
              <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 12 }}>Chance <b style={{ color: "#fafaf9" }}>{fmtChance(autoTargetCents)}%</b> — every auto bet uses this target.</div>

              {!autoOn ? (
                <button type="button" onClick={() => void startAuto()} style={{ width: "100%", background: "#22c55e", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Start Auto Bet</button>
              ) : (
                <button type="button" onClick={() => stopAuto("Auto bet stopped.")} style={{ width: "100%", background: "#ef4444", color: "#450a0a", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: "pointer" }}>Stop Auto Bet</button>
              )}

              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 12 }} aria-live="polite">
                {autoOn
                  ? <>Running — bets placed: <b style={{ color: "#fafaf9" }}>{autoStats.placed}</b> · next stake: <b style={{ color: "#fafaf9" }}>{autoStats.nextStake} pts</b> · session P/L: <b style={{ color: autoStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{autoStats.profit >= 0 ? "+" : ""}{autoStats.profit} pts</b></>
                  : <>Auto Bet stopped {autoStats.placed} Bets. Auto bet runs while this page is open — closing the page stops it. Auto Bet is optional and should be used responsibly, in line with your limits.</>}
              </div>
              {autoMsg && <div style={{ color: "#facc15", fontWeight: 700, fontSize: 13, marginTop: 8 }}>{autoMsg}</div>}
            </>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
          <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
            <span>⚡ Instant Bet</span>
            <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
          </button>
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        {/* ----- stage ----- */}
        <div style={{ ...card, textAlign: "center", display: "flex", flexDirection: "column" }}>
          <div className="limbo-stage" style={{ padding: "30px 16px 26px", position: "relative", overflow: "hidden" }}>
            <div className={rolling || settling ? "rocket-live" : undefined} style={{ fontSize: 52 }} aria-hidden="true">🚀</div>
            <div className={instantOn && busy ? "limbo-inst-pulse" : undefined} style={{ fontSize: 64, fontWeight: 900, color: stageColor, lineHeight: 1.05, marginTop: 6, fontVariantNumeric: "tabular-nums" }} aria-live="polite">
              {(shownCents / 100).toFixed(2)}×
            </div>
            <div style={{ minHeight: 22, fontWeight: 800, fontSize: 14.5, color: "#d6d3d1", marginTop: 6 }}>
              {rolling || settling ? "Rolling…" : lastRoll
                ? lastRoll.win
                  ? <span style={{ color: "#4ade80" }}>🎉 Won {lastRoll.payout} pts — rolled {(lastRoll.rollCents / 100).toFixed(2)}× ≥ {(lastRoll.targetCents / 100).toFixed(2)}× target</span>
                  : <span style={{ color: "#fca5a5" }}>Rolled {(lastRoll.rollCents / 100).toFixed(2)}× — below your {(lastRoll.targetCents / 100).toFixed(2)}× target</span>
                : "Game result will be displayed here"}
            </div>
          </div>

          {/* stage footer: editable Payout + Win Chance (BC.Game) */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 14, textAlign: "left" }}>
            <div>
              <label htmlFor="limbo-foot-payout" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Payout</label>
              <div style={{ position: "relative", marginTop: 4 }}>
                <input id="limbo-foot-payout" style={{ ...input, paddingRight: 30 }} inputMode="decimal" value={payoutText}
                  onFocus={() => setEditing("payout")} onBlur={() => { setEditing(null); setPayoutText((targetCents / 100).toFixed(2)); }}
                  onChange={(e) => onPayoutText(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Payout multiplier (stage footer)" />
                <span style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", color: "#a8a29e", fontWeight: 800 }}>×</span>
              </div>
            </div>
            <div>
              <label htmlFor="limbo-foot-chance" style={{ fontSize: 12.5, fontWeight: 800, color: "#a8a29e" }}>Win Chance</label>
              <div style={{ position: "relative", marginTop: 4 }}>
                <input id="limbo-foot-chance" style={{ ...input, paddingRight: 30 }} inputMode="decimal" value={chanceText}
                  onFocus={() => setEditing("chance")} onBlur={() => { setEditing(null); setChanceText(fmtChance(targetCents)); }}
                  onChange={(e) => onChanceText(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Win chance percent (stage footer)" />
                <span style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", color: "#a8a29e", fontWeight: 800 }}>%</span>
              </div>
            </div>
          </div>
          <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10 }}>Chance = 97 ÷ payout. Editing either field updates the other — and the bet panel.</div>
        </div>
      </div>

      {/* ----- mid ads above My bets (Emmanuel, 3 Dec 2026): 3 units
          between the game panel and My bets — never inside gameplay.
          Page total: 2 top + these 3 + 3 shell mid + 6 bottom = 14. ----- */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets: last 20, 15 visible in a scroll box (BC.Game table) ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>My bets</h3>
        <div style={{ color: "#a8a29e", fontSize: 12, marginBottom: 10 }}>Your last {MY_BETS_MAX} Limbo bets — tap a bet for its fairness details.</div>
        <div style={{ display: "flex", alignItems: "center", padding: "0 14px", marginBottom: 6, color: "#a8a29e", fontSize: 12, fontWeight: 800 }} aria-hidden="true">
          <span style={{ flex: 1.2 }}>Game</span>
          <span style={{ flex: 1, textAlign: "center" }}>Multiplier</span>
          <span style={{ flex: 1, textAlign: "right" }}>Profit</span>
        </div>
        {myBets.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: BET_ROW_GAP, maxHeight: MY_BETS_VISIBLE * BET_ROW_H + (MY_BETS_VISIBLE - 1) * BET_ROW_GAP, overflowY: "auto" }} role="list" aria-label="My last 20 bets">
          {myBets.map((b) => {
            const profit = b.payout - b.stake;
            return (
              <button key={b.id} type="button" role="listitem" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id}
                style={{ flex: `0 0 ${BET_ROW_H}px`, height: BET_ROW_H, boxSizing: "border-box", display: "flex", alignItems: "center", padding: "0 14px", background: "#0c0a09", border: openBet === b.id ? "1px solid #f97316" : "1px solid transparent", borderRadius: 14, cursor: "pointer", color: "#fafaf9", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
                <span style={{ flex: 1.2, display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
                  <span aria-hidden="true" style={{ flexShrink: 0, width: 32, height: 32, borderRadius: 9, background: "#292524", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>🚀</span>
                  <span style={{ fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Limbo</span>
                </span>
                <span style={{ flex: 1, textAlign: "center", fontWeight: 800, fontSize: 14.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                  {b.state === "placed" ? "…" : `${(b.result?.roll ?? 0).toFixed(2)}×`}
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
            <div><b style={{ color: "#fafaf9" }}>Bet details</b> — stake {selectedBet.stake} pts · target {((selectedBet.params?.targetCents ?? 0) / 100).toFixed(2)}× · roll {(selectedBet.result?.roll ?? 0).toFixed(2)}× · payout {selectedBet.payout} pts</div>
            <div>Nonce: {selectedBet.nonce ?? "—"} · Client seed: <code>{selectedBet.clientSeed ?? "—"}</code></div>
            <div>Server seed hash (published before the bet): <code>{selectedBet.serverSeedHash}</code></div>
            <div>Server seed: {selectedBet.revealedServerSeed ? <code>{selectedBet.revealedServerSeed}</code> : "still secret — rotate your seeds in Seed Setting to reveal it, then verify this bet"}</div>
            {selectedBet.revealedServerSeed && (
              <button type="button" onClick={() => void verifyBet(selectedBet)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this bet</button>
            )}
            {verifyOut[selectedBet.id] && <div style={{ fontWeight: 700 }}>{verifyOut[selectedBet.id]}</div>}
          </div>
        )}
      </div>

      {fairnessCard}

      {/* ----- verify your bet: public verification page (Part 34) ----- */}
      <a href="/verify" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#1c1917", border: "1px solid #292524", borderRadius: 14, padding: "14px 16px", cursor: "pointer", color: "#fafaf9", fontFamily: "inherit", textAlign: "left", textDecoration: "none" }}>
        <span>
          <span style={{ display: "block", fontWeight: 800, fontSize: 15 }}>🔍 Verify your bet</span>
          <span style={{ display: "block", color: "#a8a29e", fontSize: 12.5, marginTop: 2 }}>Recompute any bet from its seeds on the public verify page</span>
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
      <SeedSettingSheet token={token} game="limbo" gameLabel="Limbo" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadHistory(); }} />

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
                      Limbo is an instant multiplier game. Name your target payout and stake your points — a rocket rolls a
                      multiplier, and if the roll lands at or above your target, your stake comes back multiplied by the
                      target. Set the target low for frequent small wins, or high for rare big ones: your win chance is
                      always 97 ÷ target, so a 2.00× target wins 48.5% of rolls and a 100× target wins 0.97%.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts.
                      If your stake × target would pay more than the cap, you are paid the cap instead.
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>SEED</div>
            <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
              <button type="button" onClick={() => { setSheet(false); setSeedOpen(true); }} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                <span>🌱 Seed Setting</span><span aria-hidden="true">›</span>
              </button>
              <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.55, margin: "0 0 10px" }}>
                Your server seed hash and next nonce, a new client seed, or fresh seeds — rotating reveals the old server seed so past bets stay verifiable.
              </p>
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half amount · S = double amount · Space = bet · W = payout −0.02 · E = payout +0.02. Works when you are not typing in a field.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: bets settle the moment the server answers — no reveal animation. Off: the rocket reveal plays as usual. The result itself is decided on the server either way.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Limbo%20on%20Blaze%20%E2%80%94%20name%20your%20multiplier%2C%20stake%20your%20points%2C%20beat%20the%20rocket.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Flimbo" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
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
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Limbo · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Limbo bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
