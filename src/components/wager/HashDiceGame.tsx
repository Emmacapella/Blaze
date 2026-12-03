"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import SeedSettingSheet from "./SeedSetting";
import AdSlot from "@/components/AdSlot";

// Hash Dice screen (Part 32) — BC.Game layout, Blaze maths (3% edge).
// DISPLAY ONLY: every roll is drawn and settled on the server inside
// POST /api/wager/bet (seed pair + nonce, see src/lib/wager/hashdice.ts).
// The client sends only stake + payout + side; it never sends a roll, a
// win flag or a payout amount, and the reel animation below only displays
// what the server already settled.

type Side = "low" | "high";
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { targetCents?: number; side?: Side };
  result: { roll?: number; winCount?: number; side?: Side; win?: boolean; target?: number } | null;
  createdAt: string; settledAt: string | null;
};
type Limits = { minStake: number; maxStake: number; maxPayout: number };
type Seeds = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};
type AutoCfg = {
  stake: string; count: string;
  onWinMode: "reset" | "inc"; onWinPct: string;
  onLossMode: "reset" | "inc"; onLossPct: string;
  stopWin: string; stopLoss: string;
};

const MIN_CENTS = 101;
const MAX_CENTS = 10_000;
const clampCents = (c: number) => Math.min(MAX_CENTS, Math.max(MIN_CENTS, Math.round(c)));
const winCountOf = (cents: number) => Math.floor(9_700_000 / cents);
const chanceOf = (cents: number) => winCountOf(cents) / 1000;
const fmtChance = (cents: number) => {
  const c = chanceOf(cents);
  return c >= 10 ? c.toFixed(2) : c >= 1 ? c.toFixed(3) : c.toFixed(3);
};
const pad5 = (v: number) => String(Math.max(0, Math.min(99_999, Math.floor(v)))).padStart(5, "0");
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

// ----- in-browser verification (decides nothing; recomputes a REVEALED seed) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
function rollFromDigestHex(digest: string): number {
  for (let i = 0; i < 25; i++) {
    const v = parseInt(digest.slice(i * 5, i * 5 + 5), 16);
    if (Number.isFinite(v) && v < 1_000_000) return v % 100_000;
  }
  return parseInt(digest.slice(125, 128), 16) % 100_000;
}
async function rollFromSeed(serverSeed: string, clientSeed: string, nonce: number): Promise<number> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${clientSeed}:${nonce}`));
  return rollFromDigestHex(hexOf(sig));
}

// The fairness explainer body — used by the guest card and the Help sheet.
function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Yes. Your roll is decided <b style={{ color: "#fafaf9" }}>before you bet</b> by your own seed pair and cannot be
        changed afterwards. Blaze cannot pick a roll to make you lose — the roll already exists, locked to a hash
        you can see in advance in Settings → Seed.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>Your account holds a secret server seed (only its SHA-256 hash is shown while it is active), a client seed you can change, and a nonce that counts up with every bet.</li>
          <li>Each bet&apos;s roll comes from that pair by BC.Game&apos;s published Hash Dice method: HMAC-SHA512(server seed as key, client seed + &quot;:&quot; + nonce as message). Walk the digest in blocks of 5 hex characters (each 0–1,048,575): the first block below 1,000,000 decides — if all 25 blocks fail, the last 3 hex characters are used. Roll = that value mod 100,000, shown as five digits with leading zeros.</li>
          <li>You pick a payout and a side. Your winning numbers are counted exactly: win count = floor(9,700,000 ÷ payout in cents) out of 100,000 — so your chance is 97 ÷ payout (a 1.96× payout wins 49.489% of rolls, a 100× payout 0.97%). <b style={{ color: "#fafaf9" }}>Low</b> wins when the roll is below the win count; <b style={{ color: "#fafaf9" }}>High</b> wins when it is at or above 100,000 − win count. Because the count is floored, the expected return is never above 97% — that is the house edge, in the open.</li>
          <li>When you rotate your seeds (Settings → Seed), the old server seed is revealed. Check that SHA-256(revealed seed) equals the hash shown before, then recompute any bet made under it with the Verify button in My bets, or any HMAC tool.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a roll that skipped two blocks</b>
        <div>Server seed hash shown before the bet: <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Server seed revealed on rotation: <code>blaze-doc-example-server-seed</code> — its SHA-256 is exactly the hash above.</div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>27</code></div>
        <div>HMAC-SHA512(server seed, &quot;blaze-doc-example-client:27&quot;) = <code>f65f8f976636514b21515a13b1515db0f06002316f6f32e88aa58b6494a4e3cf3aeb8dce9acf1eb160fa6070d68464088a48ac71c1e41ccc8489f073f5b29be0</code></div>
        <div>Block 1 <code>f65f8</code> = 1,009,144 — at or above 1,000,000, skipped. Block 2 <code>f9766</code> = 1,021,798 — skipped. Block 3 <code>36514</code> = 222,484 — below 1,000,000, it decides.</div>
        <div>Roll = 222,484 mod 100,000 = <b style={{ color: "#fafaf9" }}>22484</b> — the reels show &quot;22484&quot;. At a 1.96× payout on Low (win count 49,489) that roll wins; on High (wins from 50511) it loses.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a roll?</b> No. Changing the server seed after its
        hash is published would break the SHA-256 check, and the roll follows from the seeds by the public formula —
        there is nothing left to adjust. That is what &quot;provably fair&quot; means here: don&apos;t trust us, verify.
      </p>
    </div>
  );
}

export default function HashDiceGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [balance, setBalanceLocal] = useState<number | null>(null);
  const [limits, setLimits] = useState<Limits>({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [clientSeedDraft, setClientSeedDraft] = useState("");
  const [seedMsg, setSeedMsg] = useState("");

  const [stake, setStake] = useState("50");
  const [payoutCents, setPayoutCents] = useState(196);
  const [payoutText, setPayoutText] = useState("1.96");
  const [editing, setEditing] = useState(false);
  const [side, setSide] = useState<Side>("low");

  const [lastRoll, setLastRoll] = useState<{ roll: number; payoutCents: number; side: Side; win: boolean; payout: number; stake: number } | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [digits, setDigits] = useState("00000");
  const [locked, setLocked] = useState(5);
  const spinTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const lockTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [autoCfg, setAutoCfg] = useState<AutoCfg>({ stake: "50", count: "", onWinMode: "reset", onWinPct: "0", onLossMode: "reset", onLossPct: "0", stopWin: "", stopLoss: "" });
  const [autoOn, setAutoOn] = useState(false);
  const [autoMsg, setAutoMsg] = useState("");
  const [autoStats, setAutoStats] = useState({ placed: 0, profit: 0, nextStake: 0 });
  const [showAdv, setShowAdv] = useState(false);
  const autoRun = useRef(false);

  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  // Instant Bet (shared key with Limbo — one preference across games):
  // ON skips the reel animation entirely; the settled roll shows the moment
  // the server answers. Outcomes are server-computed either way.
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
    const { res, data } = await api("/api/wager/history?game=hash_dice");
    if (res.ok) {
      setHistory(data.bets as Bet[]);
      applyBalance(data.balance);
      if (data.limits) setLimits(data.limits as Limits);
    }
  }, [api, applyBalance]);

  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds");
    if (res.ok) { setSeeds(data as Seeds); setClientSeedDraft((data as Seeds).clientSeed); }
  }, [api]);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { if (token) { void loadHistory(); void loadSeeds(); } }, [token, loadHistory, loadSeeds]);
  useEffect(() => { if (!editing) setPayoutText((payoutCents / 100).toFixed(2)); }, [payoutCents, editing]);

  function onPayoutText(v: string) {
    setPayoutText(v);
    const x = Number(v);
    if (Number.isFinite(x) && x > 0) setPayoutCents(clampCents(Math.round(x * 100)));
  }

  // ----- reel animation (display only; the server has already settled) -----
  const stopTimers = useCallback(() => {
    if (spinTimer.current) clearInterval(spinTimer.current);
    if (lockTimer.current) clearInterval(lockTimer.current);
    spinTimer.current = null; lockTimer.current = null;
  }, []);
  useEffect(() => stopTimers, [stopTimers]);

  const animateTo = useCallback((roll: number) => {
    stopTimers();
    const final = pad5(roll);
    setSpinning(true);
    setLocked(0);
    let lockedCount = 0;
    setDigits("00000");
    spinTimer.current = setInterval(() => {
      setDigits((prev) => {
        let out = "";
        for (let i = 0; i < 5; i++) out += i < lockedCount ? final[i] : String(Math.floor(Math.random() * 10));
        return out || prev;
      });
    }, 55);
    lockTimer.current = setInterval(() => {
      lockedCount += 1;
      setLocked(lockedCount);
      if (lockedCount >= 5) {
        stopTimers();
        setDigits(final);
        setSpinning(false);
      }
    }, 260);
  }, [stopTimers]);

  const showInstant = useCallback((roll: number) => {
    stopTimers();
    setLocked(5);
    setDigits(pad5(roll));
    setSpinning(false);
  }, [stopTimers]);

  // ----- betting -----
  const placeOnce = useCallback(async (stakeN: number, cents: number, sd: Side): Promise<{ ok: boolean; bet?: Bet; error?: string; balance?: number }> => {
    const { res, data } = await api("/api/wager/bet", {
      method: "POST",
      body: JSON.stringify({ game: "hash_dice", stake: stakeN, idempotencyKey: newKey(), params: { targetCents: cents, side: sd } }),
    });
    if (data.balance !== undefined) applyBalance(data.balance);
    if (!res.ok || !data.bet) return { ok: false, error: data.error || "Could not place bet", balance: typeof data.balance === "number" ? data.balance : undefined };
    return { ok: true, bet: data.bet as Bet, balance: typeof data.balance === "number" ? data.balance : undefined };
  }, [api, applyBalance]);

  async function placeManual() {
    if (busy || spinning || autoOn) return;
    const stakeN = Number(stake);
    if (!Number.isInteger(stakeN) || stakeN < limits.minStake || stakeN > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts.`); return; }
    setError(""); setBusy(true);
    try {
      const out = await placeOnce(stakeN, payoutCents, side);
      if (!out.ok || !out.bet) { setError(out.error || "Could not place bet"); }
      else {
        const roll = out.bet.result?.roll ?? 0;
        const win = out.bet.state === "cashed_out";
        setLastRoll({ roll, payoutCents: out.bet.params?.targetCents ?? payoutCents, side: out.bet.params?.side ?? side, win, payout: out.bet.payout, stake: out.bet.stake });
        if (instantOn) {
          // Instant Bet: no rolling at all — the final value is already here.
          showInstant(roll);
          if (win) sfx.cashout(); else sfx.crash();
        } else {
          animateTo(roll);
          // Sound lands with the last reel.
          setTimeout(() => { if (win) sfx.cashout(); else sfx.crash(); }, 1350);
        }
        void loadHistory(); void loadSeeds();
      }
    } catch { setError("Network problem — tap again to retry safely"); }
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
      const out = await placeOnce(nextStake, payoutCents, side);
      if (typeof out.balance === "number") localBalance = out.balance;
      if (!out.ok || !out.bet) { stopAuto(`Stopped — ${out.error || "bet rejected"}.`); break; }
      placed += 1;
      const won = out.bet.state === "cashed_out";
      profit += out.bet.payout - nextStake;
      const roll = out.bet.result?.roll ?? 0;
      setLastRoll({ roll, payoutCents, side, win: won, payout: out.bet.payout, stake: nextStake });
      showInstant(roll);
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
      void loadHistory();
      await new Promise((r) => setTimeout(r, 450));
    }
    void loadHistory(); void loadSeeds();
  }

  // ----- seeds -----
  async function rotateSeeds() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: JSON.stringify({}) });
    if (!res.ok) { setSeedMsg(data.error || "Could not rotate seeds"); return; }
    setSeedMsg("Seeds rotated — the old server seed is now revealed below.");
    void loadSeeds();
  }
  async function saveClientSeed() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ clientSeed: clientSeedDraft }) });
    if (!res.ok) { setSeedMsg(data.error || "Could not save client seed"); return; }
    setSeedMsg(data.rotated ? "Client seed saved — the server seed rotated too, and the old one is revealed below." : "Client seed saved.");
    void loadSeeds();
  }

  // ----- verification -----
  async function verifyBet(b: Bet) {
    if (!b.revealedServerSeed || b.clientSeed === null || b.nonce === null) return;
    setVerifyOut((v) => ({ ...v, [b.id]: "Checking…" }));
    try {
      const roll = await rollFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce);
      const actual = b.result?.roll ?? null;
      const ok = actual !== null && roll === actual;
      setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — recomputed roll ${pad5(roll)} from the revealed seed.` : `✗ Mismatch — recomputed ${pad5(roll)}, bet shows ${actual !== null ? pad5(actual) : "—"}.` }));
    } catch { setVerifyOut((v) => ({ ...v, [b.id]: "Verification needs a modern browser (WebCrypto)." })); }
  }

  // ----- hotkeys (BC.Game Hash Dice): A half, S double, SPACE bet,
  // Q toggle Low/High. Off by default; never while typing. -----
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === "a") { e.preventDefault(); setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (k === "s") { e.preventDefault(); setStake((s) => String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(s) || 0) * 2)))); }
      else if (k === "q") { e.preventDefault(); setSide((sd) => (sd === "low" ? "high" : "low")); }
      else if (k === " ") { e.preventDefault(); if (mode === "manual") void placeManual(); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });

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
  const sideBtn = (active: boolean): React.CSSProperties => ({ flex: 1, background: active ? "#22c55e" : "#292524", color: active ? "#052e16" : "#fafaf9", border: 0, borderRadius: 10, padding: "11px 0", fontWeight: 900, cursor: "pointer", fontSize: 15 });

  const stakeNum = Number(stake);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const winCount = winCountOf(payoutCents);
  const potentialPayout = Math.min(limits.maxPayout, Math.floor(((Number.isInteger(stakeNum) ? stakeNum : 0) * payoutCents) / 100));
  const thresholdText = side === "low" ? `Roll < ${pad5(winCount)}` : `Roll > ${pad5(100_000 - winCount - 1)}`;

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
          <p style={{ color: "#d6d3d1" }}>Hash Dice uses your Available points. Pick a payout, choose Low or High, and spin the reels.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const payoutField = (id: string, disabled: boolean) => (
    <div style={{ display: "flex", gap: 6 }}>
      <button type="button" style={stepBtn} disabled={disabled} aria-label="Decrease payout by 1" onClick={() => setPayoutCents(clampCents(payoutCents - 100))}>−</button>
      <div style={{ position: "relative", flex: 1 }}>
        <input id={id} style={{ ...input, paddingRight: 30 }} inputMode="decimal" value={payoutText} disabled={disabled}
          onFocus={() => setEditing(true)} onBlur={() => { setEditing(false); setPayoutText((payoutCents / 100).toFixed(2)); }}
          onChange={(e) => onPayoutText(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="Payout multiplier" />
        <span style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", color: "#a8a29e", fontWeight: 800 }}>×</span>
      </div>
      <button type="button" style={stepBtn} disabled={disabled} aria-label="Increase payout by 1" onClick={() => setPayoutCents(clampCents(payoutCents + 100))}>+</button>
    </div>
  );

  const sideToggle = (disabled: boolean) => (
    <div style={{ display: "flex", gap: 8 }} role="group" aria-label="Low or High">
      <button type="button" style={sideBtn(side === "low")} disabled={disabled} aria-pressed={side === "low"} onClick={() => setSide("low")}>Low · &lt; {pad5(winCount)}</button>
      <button type="button" style={sideBtn(side === "high")} disabled={disabled} aria-pressed={side === "high"} onClick={() => setSide("high")}>High · &gt; {pad5(100_000 - winCount - 1)}</button>
    </div>
  );

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`
        .hd-grid{display:grid;gap:16px}
        @media(min-width:900px){.hd-grid{grid-template-columns:320px 1fr}}
        .hd-cabinet{background:linear-gradient(180deg,#7c2d12,#451a03 55%,#292524);border:2px solid #b45309;border-radius:22px;padding:18px 14px 20px;box-shadow:inset 0 2px 0 rgba(255,255,255,.25),0 10px 30px rgba(0,0,0,.45)}
        .hd-reel{background:#fafaf9;color:#1c1917;border-radius:10px;font-size:44px;font-weight:900;line-height:1.15;text-align:center;font-variant-numeric:tabular-nums;box-shadow:inset 0 -6px 0 rgba(0,0,0,.15)}
        .hd-reel.locked{background:#fef3c7}
        @keyframes instpulse{0%,100%{opacity:1}50%{opacity:.35}}
        .hd-inst-pulse{animation:instpulse .45s ease-in-out infinite}
      `}</style>

      {/* recent rolls strip (mine) */}
      <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }} aria-label="My recent rolls">
        {history.slice(0, 20).map((b) => (
          <span key={b.id} style={{ background: b.state === "cashed_out" ? "#14532d" : "#3f1d1d", color: b.state === "cashed_out" ? "#86efac" : "#fca5a5", borderRadius: 999, padding: "4px 10px", fontWeight: 800, fontSize: 12.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
            {pad5(b.result?.roll ?? 0)}
          </span>
        ))}
        {history.length === 0 && <span style={{ color: "#a8a29e", fontSize: 13 }}>Your rolls will appear here.</span>}
      </div>

      <div className="hd-grid">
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
              <input style={input} inputMode="numeric" value={stake} disabled={busy || spinning} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Amount in points" />
              <div style={{ display: "flex", gap: 6, margin: "8px 0 12px", flexWrap: "wrap" }}>
                <button type="button" disabled={busy || spinning} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((Number(stake) || 0) / 2))))} style={chipBtn}>½</button>
                <button type="button" disabled={busy || spinning} onClick={() => setStake(String(Math.min(limits.maxStake, Math.max(limits.minStake, (Number(stake) || 0) * 2))))} style={chipBtn}>2×</button>
                {[10, 50, 100].map((v) => (
                  <button key={v} type="button" disabled={busy || spinning} onClick={() => setStake(String(Math.min(v, limits.maxStake)))} style={chipBtn}>{v}</button>
                ))}
              </div>

              <div style={{ display: "flex", gap: 6, margin: "0 0 8px", flexWrap: "wrap" }} aria-label="Payout presets">
                {[101, 200, 1000, 10000].map((c) => (
                  <button key={c} type="button" onClick={() => setPayoutCents(c)} style={{ ...chipBtn, background: payoutCents === c ? "#f97316" : "#292524", color: payoutCents === c ? "#1c0a00" : "#fafaf9" }}>{(c / 100).toFixed(c === 101 ? 2 : 0)}×</button>
                ))}
              </div>

              <label htmlFor="hd-payout" style={{ fontSize: 13, fontWeight: 800 }}>Payout</label>
              {payoutField("hd-payout", busy || spinning)}
              <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12.5, margin: "8px 0 14px", fontWeight: 700 }}>
                <span>Chance <b style={{ color: "#fafaf9" }}>{fmtChance(payoutCents)}%</b></span>
                <span>Win <b style={{ color: "#22c55e" }}>{potentialPayout} pts</b> (+{Math.max(0, potentialPayout - (Number.isInteger(stakeNum) ? stakeNum : 0))})</span>
              </div>

              <button type="button" onClick={() => void placeManual()} disabled={busy || spinning || autoOn || !stakeOk} style={{ width: "100%", background: stakeOk ? "#22c55e" : "#44403c", color: "#052e16", border: 0, borderRadius: 12, padding: 15, fontSize: 17, fontWeight: 900, cursor: stakeOk ? "pointer" : "not-allowed" }}>
                {spinning ? "Spinning…" : "Bet"}
              </button>
              <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8, textAlign: "center" }}>Stake {limits.minStake}–{limits.maxStake} pts. Max win per bet {limits.maxPayout} pts. You can also spin from the machine.</div>
              <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 10, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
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

              <label htmlFor="hd-auto-payout" style={{ fontSize: 13, fontWeight: 800 }}>Payout</label>
              {payoutField("hd-auto-payout", autoOn)}
              <div style={{ color: "#a8a29e", fontSize: 12, margin: "8px 0 10px" }}>Chance <b style={{ color: "#fafaf9" }}>{fmtChance(payoutCents)}%</b> · {thresholdText} — every auto bet uses this payout and the side below.</div>
              <div style={{ marginBottom: 12 }}>{sideToggle(autoOn)}</div>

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
          {error && <div role="alert" style={{ color: "#fca5a5", fontWeight: 700, marginTop: 10 }}>{error}</div>}
        </div>

        {/* ----- stage: the slot-machine cabinet ----- */}
        <div style={card}>
          <div className="hd-cabinet">
            {/* result chip at the stage top after each roll */}
            <div style={{ minHeight: 30, display: "flex", justifyContent: "center", marginBottom: 12 }} aria-live="polite">
              {lastRoll && !spinning ? (
                <span style={{ background: lastRoll.win ? "#14532d" : "#450a0a", color: lastRoll.win ? "#86efac" : "#fca5a5", borderRadius: 999, padding: "6px 14px", fontWeight: 900, fontSize: 13.5, fontVariantNumeric: "tabular-nums" }}>
                  {pad5(lastRoll.roll)} · {lastRoll.side === "low" ? "Low" : "High"} @ {(lastRoll.payoutCents / 100).toFixed(2)}× — {lastRoll.win ? `🎉 Won ${lastRoll.payout} pts` : "No win"}
                </span>
              ) : spinning ? (
                <span style={{ background: "#292524", color: "#facc15", borderRadius: 999, padding: "6px 14px", fontWeight: 900, fontSize: 13.5 }}>Spinning…</span>
              ) : (
                <span style={{ color: "#fde68a", fontWeight: 800, fontSize: 13.5 }}>🎰 Hash Dice</span>
              )}
            </div>

            {/* five digit reels — they stop one by one, left to right
                (with Instant Bet on there is no roll: the reels only pulse
                subtly while the bet is in flight) */}
            <div className={instantOn && busy ? "hd-inst-pulse" : undefined} style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 8 }} role="img" aria-label={`Current roll ${digits}`}>
              {digits.split("").map((d, i) => (
                <div key={i} className={`hd-reel${i < locked ? " locked" : ""}`}>{d}</div>
              ))}
            </div>

            {/* the Spin button ON the machine places the bet */}
            <button type="button" onClick={() => { if (mode === "manual") void placeManual(); }} disabled={mode !== "manual" || busy || spinning || autoOn || !stakeOk}
              style={{ display: "block", margin: "18px auto 4px", background: "#22c55e", color: "#052e16", border: "3px solid #bbf7d0", borderRadius: 999, padding: "14px 52px", fontSize: 20, fontWeight: 900, cursor: mode === "manual" && stakeOk ? "pointer" : "not-allowed", boxShadow: "0 6px 0 #14532d" }}>
              {spinning ? "···" : "SPIN"}
            </button>
            <div style={{ textAlign: "center", color: "#fde68a", fontSize: 12, fontWeight: 700, marginTop: 8 }}>
              {mode === "manual" ? "Spin places your bet with the panel settings" : "Switch to Manual to spin from the machine"}
            </div>
          </div>

          {/* Low/High toggle under the machine */}
          <div style={{ marginTop: 14 }}>{sideToggle(busy || spinning || autoOn)}</div>
          <div style={{ display: "flex", justifyContent: "space-between", color: "#a8a29e", fontSize: 12.5, marginTop: 10, fontWeight: 700 }}>
            <span>Chance <b style={{ color: "#fafaf9" }}>{fmtChance(payoutCents)}%</b></span>
            <span>{thresholdText}</span>
            <span>Payout <b style={{ color: "#fafaf9" }}>{(payoutCents / 100).toFixed(2)}×</b></span>
          </div>
          <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 8 }}>Chance = 97 ÷ payout. Low wins below the count, High wins above the mirror — same chance, your call.</div>
        </div>
      </div>

      {/* mid-page ads: 3 units between the game panel and My bets
          (Emmanuel's 14-per-game-page layout, 3 Dec — never inside gameplay) */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets: last 20 only, in an internal scroll box (the page
           never grows with the list; full history lives in Profile) ----- */}
      <div style={card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10, margin: "0 0 12px" }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>My bets</h3>
          <div style={{ textAlign: "right" }}>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 700 }}>Last 20 · full history in Profile</div>
            <a href="/verify" style={{ color: "#fb923c", fontSize: 12.5, fontWeight: 800, textDecoration: "none" }}>Verify your bet →</a>
          </div>
        </div>
        {history.length === 0 && <div style={{ color: "#a8a29e" }}>No bets yet.</div>}
        {history.length > 0 && (
          <>
            {/* BC.Game history layout: Game | Multiplier | Profit */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", gap: 8, padding: "0 14px", margin: "0 0 8px", color: "#a8a29e", fontSize: 11.5, fontWeight: 800, letterSpacing: 0.6 }} aria-hidden="true">
              <span>GAME</span><span style={{ textAlign: "center" }}>MULTIPLIER</span><span style={{ textAlign: "right" }}>PROFIT</span>
            </div>
            {/* Box height is sized FROM the row: rows are single-line by
                construction (nowrap + fixed 24px line height + 12px vertical
                padding = exactly 48px per row at ANY width), so
                15 rows x 48px + 14 gaps x 6px = 804px shows exactly 15 bets;
                rows 16-20 scroll inside the box. */}
            <div style={{ display: "grid", gap: 6, maxHeight: 804, overflowY: "auto", overscrollBehavior: "contain", paddingRight: 4 }}>
              {history.slice(0, 20).map((b) => (
                <div key={b.id} style={{ background: "#0c0a09", borderRadius: 14, padding: "12px 14px" }}>
                  <button type="button" onClick={() => setOpenBet(openBet === b.id ? null : b.id)} aria-expanded={openBet === b.id} style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", width: "100%", fontWeight: 800, gap: 8, whiteSpace: "nowrap", overflow: "hidden", lineHeight: "24px" }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>🎰 Hash Dice</span>
                    <span style={{ textAlign: "center", fontVariantNumeric: "tabular-nums" }}>{((b.params?.targetCents ?? 0) / 100).toFixed(2)}×</span>
                    {b.state === "placed"
                      ? <span style={{ textAlign: "right", color: "#a8a29e" }}>open</span>
                      : b.payout > b.stake
                        ? <span style={{ textAlign: "right", color: "#22c55e", fontVariantNumeric: "tabular-nums" }}>+{b.payout - b.stake} pts</span>
                        : <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>−{b.stake} pts</span>}
                  </button>
                  {openBet === b.id && (
                    <div style={{ fontSize: 12, color: "#d6d3d1", marginTop: 8, display: "grid", gap: 3, wordBreak: "break-all" }}>
                      <div>Stake: {b.stake} pts · {new Date(b.createdAt).toLocaleString()} · Payout: {b.payout} pts · Roll: {pad5(b.result?.roll ?? 0)} · Win count: {b.result?.winCount ?? "—"} · Side: {b.params?.side ?? "—"}</div>
                  <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                  <div>Server seed hash (published before the bet): <code>{b.serverSeedHash}</code></div>
                  <div>Server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "still secret — rotate your seeds in Settings to reveal it, then verify this bet"}</div>
                  {b.revealedServerSeed && (
                    <button type="button" onClick={() => void verifyBet(b)} style={{ justifySelf: "start", background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 9, padding: "7px 14px", fontWeight: 900, cursor: "pointer", marginTop: 2 }}>Verify this bet</button>
                  )}
                      {verifyOut[b.id] && <div style={{ fontWeight: 700 }}>{verifyOut[b.id]}</div>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {fairnessCard}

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
                      Hash Dice is a slot-machine dice roll. The machine spins five reels to a number from 00000 to
                      99999. Pick a payout and a side: Low wins when the roll lands under your winning count, High
                      wins when it lands above the mirror count. Your chance is always 97 ÷ payout — a 1.96× payout
                      wins 49.489% of rolls, a 100× payout wins 0.97%. Low and High have the same chance; only the
                      numbers that win change.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts.
                      If your stake × payout would pay more than the cap, you are paid the cap instead.
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>SEED</div>
            <button type="button" onClick={() => setSeedOpen(true)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", background: "#0c0a09", color: "#fafaf9", border: 0, borderRadius: 12, padding: "14px", fontWeight: 800, fontSize: 15, cursor: "pointer", margin: "0 0 8px", boxSizing: "border-box" }}>
              <span>🌱 Seed Setting</span><span aria-hidden="true">›</span>
            </button>
            <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", display: "grid", gap: 8, fontSize: 12.5, wordBreak: "break-all" }}>
              <div>Active server seed hash: <code style={{ color: "#d6d3d1" }}>{seeds?.serverSeedHash ?? "…"}</code></div>
              <div>Next nonce: <b>{seeds?.nextNonce ?? "—"}</b> (setting new seeds resets the bet count to zero)</div>
              <label style={{ fontSize: 13, fontWeight: 800, color: "#fafaf9" }}>Client seed</label>
              <div style={{ display: "flex", gap: 6 }}>
                <input style={{ ...input, flex: 1 }} value={clientSeedDraft} onChange={(e) => setClientSeedDraft(e.target.value)} aria-label="Client seed" maxLength={64} />
                <button type="button" onClick={() => void saveClientSeed()} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>Save</button>
              </div>
              <button type="button" onClick={() => void rotateSeeds()} style={{ background: "#f97316", color: "#1c0a00", border: 0, borderRadius: 10, padding: "10px 0", fontWeight: 900, cursor: "pointer" }}>Use New Seeds (rotate)</button>
              {seeds?.lastRevealed?.serverSeed && (
                <div>Last revealed server seed: <code style={{ color: "#d6d3d1" }}>{seeds.lastRevealed.serverSeed}</code> ({seeds.lastRevealed.bets} bets under it) — verify those bets in My bets.</div>
              )}
              {seedMsg && <div style={{ fontWeight: 700, color: "#facc15" }}>{seedMsg}</div>}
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half amount · S = double amount · Space = spin · Q = toggle Low/High. Works when you are not typing in a field.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: no reel roll — your result shows the moment the server answers. The same setting applies in Limbo.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Hash%20Dice%20on%20Blaze%20%E2%80%94%20pick%20a%20payout%2C%20choose%20Low%20or%20High%2C%20spin%20the%20reels.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fhash-dice" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>💬 Share on WhatsApp</span><span aria-hidden="true">›</span>
            </a>
          </div>
        </div>
      )}

      {/* ----- live stats popup ----- */}
      {statsOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60 }} role="dialog" aria-label="Live stats">
          <div onClick={() => setStatsOpen(false)} style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.65)" }} />
          <div style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", background: "#1c1917", borderRadius: 20, padding: 20, width: "min(380px, 92vw)", boxSizing: "border-box" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <b style={{ fontSize: 17 }}>📊 Live Stats — this session</b>
              <button type="button" onClick={() => setStatsOpen(false)} aria-label="Close live stats" style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, width: 34, height: 34, fontWeight: 900, cursor: "pointer" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: 12 }}><div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>WAGERED</div><div style={{ fontSize: 20, fontWeight: 900 }}>{liveStats.wagered} pts</div></div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: 12 }}><div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>PROFIT</div><div style={{ fontSize: 20, fontWeight: 900, color: liveStats.profit >= 0 ? "#22c55e" : "#ef4444" }}>{liveStats.profit >= 0 ? "+" : ""}{liveStats.profit} pts</div></div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: 12 }}><div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>WIN</div><div style={{ fontSize: 20, fontWeight: 900, color: "#22c55e" }}>{liveStats.wins}</div></div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: 12 }}><div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>LOSE</div><div style={{ fontSize: 20, fontWeight: 900, color: "#ef4444" }}>{liveStats.losses}</div></div>
            </div>
            <button type="button" onClick={() => setStatsSince(Date.now())} style={{ width: "100%", marginTop: 14, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer" }}>Reset stats</button>
          </div>
        </div>
      )}

      {/* ----- shared Seed Setting sheet (Part 34 component, as-is) ----- */}
      <SeedSettingSheet
        token={token}
        game="hash_dice"
        gameLabel="Hash Dice"
        open={seedOpen}
        onClose={() => setSeedOpen(false)}
        onRotated={() => { void loadSeeds(); }}
      />
    </div>
  );
}
