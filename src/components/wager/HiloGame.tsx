"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "../../lib/sfx";
import SeedSettingSheet from "@/components/wager/SeedSetting";
import AdSlot from "@/components/AdSlot";

// Hi-Lo screen — DISPLAY ONLY. Every card, multiplier, payout and balance
// comes from the server (/api/wager/*): the client sends only a stake and
// an action (higher / lower / skip / cash out). The chance % and next-step
// multipliers shown are the PUBLIC formulas (0.97 / P, integer cents,
// floored per step) recomputed here for display — they decide nothing.
//
// NOTE: this file deliberately does NOT import src/lib/wager/hilo.ts —
// that module pulls in the server fairness core (node:crypto). The two
// tiny display formulas are duplicated below on purpose.

type CardT = { rank: number; suit: number };
type HiloResult = {
  cards: CardT[]; multiplierCents: number; correctGuesses: number; skips: number;
  /** Every card drawn in the round, in draw order (present on bets
   *  settled after the Dec 2026 draw-counter fix) — verification
   *  recomputes these at draw indices 0,1,2,… */
  draws?: CardT[];
  cashedOut?: boolean; reason?: string;
};
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: Record<string, unknown>; result: HiloResult | null;
  /** Live state of a still-placed bet (betView.hilo): the face-up cards
   *  dealt so far + running multiplier. Null once settled — then the
   *  final state is in `result`. */
  hilo: HiloResult | null;
  createdAt: string; settledAt: string | null;
};
type SeedInfo = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const SUITS = ["♠", "♥", "♦", "♣"];
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

// Display formulas (mirror src/lib/wager/hilo.ts exactly).
const winRanks = (idx: number, a: "higher" | "lower") => (a === "higher" ? 13 - idx : idx + 1);
const chancePct = (idx: number, a: "higher" | "lower") => (winRanks(idx, a) / 13) * 100;
const stepCents = (cents: number, idx: number, a: "higher" | "lower") => Math.floor((cents * 97 * 13) / (100 * winRanks(idx, a)));
const payoutAt = (stake: number, cents: number, cap: number) => Math.min(cap, Math.floor((stake * cents) / 100));

// ----- in-browser verification (decides nothing; recomputes REVEALED seeds) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256HexStr(s: string): Promise<string> {
  return hexOf(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function cardFromSeed(seed: string, client: string, nonce: number, round: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(seed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msg = round === 0 ? `${client}:${nonce}` : `${client}:${nonce}:${round}`;
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
  const d = hexOf(sig);
  const rank = Math.floor((parseInt(d.slice(0, 8), 16) / 2 ** 32) * 13);
  const suit = Math.floor((parseInt(d.slice(8, 16), 16) / 2 ** 32) * 4);
  return `${RANKS[rank]}${SUITS[suit]}`;
}

function FairnessContent() {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65 }}>
      <p style={{ margin: "10px 0" }}>
        Every card is drawn by a formula fixed <b style={{ color: "#fafaf9" }}>before</b> you bet, from a seed pair
        you can inspect and change at any time:
      </p>
      <ol style={{ margin: "0 0 10px", paddingLeft: 20, display: "grid", gap: 6 }}>
        <li>Your account holds a secret <b style={{ color: "#fafaf9" }}>server seed</b> — only its SHA-256 hash is shown while it is active — plus a <b style={{ color: "#fafaf9" }}>client seed</b> you can read and change, and a <b style={{ color: "#fafaf9" }}>nonce</b> that counts your bets.</li>
        <li>Draw number <i>round</i> of a bet (the dealt card is round 0) is drawn as: <code>digest = HMAC-SHA256(server seed, client seed + ":" + nonce + ":" + round)</code> — for round 0 the message is just <code>client seed + ":" + nonce</code>. Every step you take — a guess <b>or a skip</b> — consumes exactly one draw, in order, so the cards you see are draws 0, 1, 2, … Take the first 8 hex digits as a number ÷ 2<sup>32</sup> to get u: the rank is <code>floor(u × 13)</code> (A lowest … K highest). The next 8 hex digits give the suit the same way: <code>floor(u2 × 4)</code> — ♠ ♥ ♦ ♣. Suits are just for looks.</li>
        <li>When you rotate your seeds (Seed panel below), the old server seed is <b style={{ color: "#fafaf9" }}>revealed</b>. Check that SHA-256(revealed seed) equals the hash shown before, then recompute any card of any bet under that pair — the Verify button on a finished bet does exactly this in your browser.</li>
      </ol>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: 14, display: "grid", gap: 8, fontSize: 13, wordBreak: "break-all" }}>
        <b style={{ color: "#fafaf9" }}>Worked example — check it with any HMAC tool</b>
        <div>Server seed: <code>blaze-doc-example-server-seed</code> · Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code></div>
        <div>SHA-256(server seed) = <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Card 0: HMAC(seed, &quot;blaze-doc-example-client:7&quot;) = <code>27946ad2…</code> → u = 0.1546… → rank <code>floor(0.1546 × 13) = 2</code> → <b style={{ color: "#fafaf9" }}>3♥</b></div>
        <div>Card 1: HMAC(seed, &quot;blaze-doc-example-client:7:1&quot;) = <code>f213bec3…</code> → u = 0.9456… → rank 12 → <b style={{ color: "#fafaf9" }}>K♣</b></div>
        <div>From 3♥, &quot;Higher Or Same&quot; wins with 11 of 13 ranks (84.62%), so a correct guess multiplies by 0.97 ÷ (11/13): <code>floor(100 × 97 × 13 ÷ (100 × 11)) = 114</code> cents = <b style={{ color: "#fafaf9" }}>1.14×</b>. K♣ is higher — the guess wins.</div>
      </div>
      <p style={{ margin: "10px 0 0" }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a card?</b> No. The server seed is committed by its
        hash before any card is drawn, every card follows from the seeds by the public formula above, and changing
        a seed after the fact would break the SHA-256 check. Blaze never sees a future card early either — each
        card is drawn on the server only when you take that step.
      </p>
    </div>
  );
}

const card: React.CSSProperties = { background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 20 };
const input: React.CSSProperties = { background: "#0c0a09", border: "1px solid #44403c", borderRadius: 10, color: "#fafaf9", padding: "11px 12px", fontSize: 15, fontWeight: 700, width: "100%", boxSizing: "border-box" };

function PlayingCard({ c, big }: { c: CardT; big?: boolean }) {
  const red = c.suit === 1 || c.suit === 2;
  return (
    <div aria-label={`Card ${RANKS[c.rank]} of ${SUITS[c.suit]}`} style={{
      background: "#fafaf9", color: red ? "#dc2626" : "#1c1917", borderRadius: big ? 18 : 10,
      width: big ? 150 : 52, height: big ? 210 : 72, display: "flex", flexDirection: "column",
      alignItems: "center", justifyContent: "center", fontWeight: 900,
      fontSize: big ? 64 : 22, boxShadow: "0 10px 30px rgba(0,0,0,0.45)", flexShrink: 0,
    }}>
      <span>{RANKS[c.rank]}</span>
      <span style={{ fontSize: big ? 54 : 19, lineHeight: 1 }}>{SUITS[c.suit]}</span>
    </div>
  );
}

export default function HiloGame({ onBalance }: { onBalance: (n: number | null) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [bet, setBet] = useState<Bet | null>(null);
  const [lastSettled, setLastSettled] = useState<Bet | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [limits, setLimits] = useState({ minStake: 10, maxStake: 100, maxPayout: 10000 });
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<SeedInfo | null>(null);
  const [clientSeedInput, setClientSeedInput] = useState("");
  const [seedMsg, setSeedMsg] = useState("");
  const [stake, setStake] = useState("50");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [showFair, setShowFair] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [openBet, setOpenBet] = useState<string | null>(null);
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  // Instant Bet (Emmanuel, 3 Dec 2026; shared key with Limbo): ON skips
  // ONLY the client card-flip — each guess settles the moment the server
  // answers, with a subtle pulse on the card while the answer is in
  // flight. OFF plays the normal flip. Outcomes are always computed
  // server-side; instant changes nothing but the animation.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  // The bet a step just produced, held back for one flip (Instant OFF
  // only) before it is committed to state; the stage renders from it
  // while it is set, so the new card is seen flipping in.
  const [pending, setPending] = useState<Bet | null>(null);
  const [dealFlip, setDealFlip] = useState(false);
  const flipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idem = useRef<string | null>(null);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);
  useEffect(() => () => { if (flipTimer.current) clearTimeout(flipTimer.current); }, []);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBalance = useCallback((n: unknown) => {
    if (typeof n === "number") { setBalance(n); onBalance(n); }
  }, [onBalance]);

  // History doubles as the resume path (same as Coin Flip / Mines /
  // Tower on current main): it returns limits + balance, and a still-
  // placed bet carries its live state in betView.hilo, so a reload mid-
  // round picks the round back up exactly where it stopped.
  const loadHistory = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=hi_lo");
    if (!res.ok) return;
    const bets = (data.bets as Bet[]).filter((b) => b.game === "hi_lo");
    setHistory(bets);
    if (data.limits) setLimits(data.limits);
    applyBalance(data.balance);
    const open = bets.find((b) => b.state === "placed");
    if (open) setBet((prev) => prev ?? open);
  }, [api, applyBalance]);

  const loadSeeds = useCallback(async () => {
    const { res, data } = await api("/api/wager/seeds?game=hi_lo");
    if (res.ok) setSeeds(data as SeedInfo);
  }, [api]);

  useEffect(() => {
    if (!token) return;
    void loadHistory(); void loadSeeds();
  }, [token, loadHistory, loadSeeds]);

  const stakeNum = parseInt(stake, 10);
  const stakeOk = Number.isInteger(stakeNum) && stakeNum >= limits.minStake && stakeNum <= limits.maxStake;
  const live = bet && bet.state === "placed" ? bet : null;
  const result = live?.hilo ?? null;
  const current = result && result.cards.length ? result.cards[result.cards.length - 1] : null;
  // Stage display values: while a flip is pending (Instant OFF) the stage
  // already shows the incoming bet's cards; everything else (panel maths,
  // cash-out value) stays on the committed bet until the flip lands.
  const stageBet = pending ?? live;
  const stageResult = stageBet?.hilo ?? null;
  const stageCurrent = stageResult && stageResult.cards.length ? stageResult.cards[stageResult.cards.length - 1] : null;
  const stagePast = stageResult ? stageResult.cards.slice(0, -1) : [];
  const canCashOut = !!live && !!result && result.correctGuesses >= 1;
  // A settled bet whose payout hit the wager-settings cap
  // (limits.maxPayout, served from history — never a hardcoded 10,000):
  // its displayed result is "Max win", because the raw multiplier would
  // imply a bigger payout than was actually paid.
  const isMaxWin = (b: Bet) => b.state === "cashed_out" && b.payout >= limits.maxPayout;
  const cashOutValue = live && result ? payoutAt(live.stake, result.multiplierCents, limits.maxPayout) : 0;

  const finishIfSettled = useCallback((b: Bet) => {
    if (b.state === "cashed_out" || b.state === "busted") {
      setLastSettled(b);
      setBet(null);
      idem.current = null;
      if (b.state === "cashed_out") sfx.cashout(); else sfx.crash();
      void loadHistory();
    } else {
      setBet((prev) => {
        if (prev?.hilo && b.hilo && b.hilo.correctGuesses > prev.hilo.correctGuesses) sfx.click();
        return b;
      });
    }
  }, [loadHistory]);

  const place = useCallback(async () => {
    if (busy || live || !stakeOk) return;
    setBusy(true); setError(""); setLastSettled(null);
    if (!idem.current) idem.current = newKey();
    const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "hi_lo", stake: stakeNum, idempotencyKey: idem.current, params: {} }) });
    setBusy(false);
    applyBalance(data.balance);
    if (!res.ok) {
      if (data.bet) setBet(data.bet as Bet); // 409: a round is already live — resume it
      setError(data.error ?? "Could not place the bet");
      return;
    }
    idem.current = null;
    setBet(data.bet as Bet);
    sfx.click();
    if (!instantOn) { setDealFlip(true); flipTimer.current = setTimeout(() => setDealFlip(false), 300); }
  }, [api, busy, live, stakeOk, stakeNum, applyBalance, instantOn]);

  const step = useCallback(async (action: "higher" | "lower" | "skip") => {
    if (busy || !live) return;
    setBusy(true); setError("");
    const { res, data } = await api("/api/wager/step", { method: "POST", body: JSON.stringify({ betId: live.id, params: { action } }) });
    applyBalance(data.balance);
    if (!res.ok) { setBusy(false); setError(data.error ?? "That step could not be taken"); return; }
    const b = data.bet as Bet;
    // Instant ON: zero added waits — commit the moment the answer lands.
    if (instantOn) { setBusy(false); finishIfSettled(b); return; }
    // Instant OFF: the new card flips in on the stage first (300ms), then
    // the bet commits. Busy stays on through the flip, so no second step
    // can slip in mid-animation.
    setPending(b);
    flipTimer.current = setTimeout(() => { setPending(null); finishIfSettled(b); setBusy(false); }, 300);
  }, [api, busy, live, applyBalance, finishIfSettled, instantOn]);

  const cashOut = useCallback(async () => {
    if (busy || !live || !canCashOut) return;
    setBusy(true); setError("");
    const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId: live.id }) });
    setBusy(false);
    applyBalance(data.balance);
    if (!res.ok) { setError(data.error ?? "Cash out failed"); if (data.bet) setBet(data.bet as Bet); return; }
    const b = data.bet as Bet;
    // The shared cash-out route leaves a bet "placed" when there is
    // nothing to claim yet (server-side rule: >= 1 correct guess).
    if (b.state === "placed") { setBet(b); setError("Make at least one correct guess before cashing out"); return; }
    finishIfSettled(b);
  }, [api, busy, live, canCashOut, applyBalance, finishIfSettled]);

  // HotKeys (BC.Game pattern, default off): A half, S double, Space bet /
  // cash out, ↑ Higher Or Same, ↓ Lower Or Same.
  useEffect(() => {
    if (!hotkeysOn) return;
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === "a") setStake((s) => String(Math.max(limits.minStake, Math.floor((parseInt(s, 10) || 0) / 2))));
      else if (k === "s") setStake((s) => String(Math.min(limits.maxStake, (parseInt(s, 10) || 0) * 2)));
      else if (k === "arrowup" && live) { e.preventDefault(); void step("higher"); }
      else if (k === "arrowdown" && live) { e.preventDefault(); void step("lower"); }
      else if (e.code === "Space") {
        e.preventDefault();
        if (live && canCashOut) void cashOut();
        else if (!live) void place();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [hotkeysOn, limits, live, canCashOut, step, cashOut, place]);

  const rotateSeeds = async () => {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: JSON.stringify({ game: "hi_lo" }) });
    if (!res.ok) { setSeedMsg(data.error ?? "Rotation is refused while a round is live"); return; }
    setSeedMsg(`Rotated. Revealed server seed: ${data.revealed.serverSeed} (used for ${data.revealed.bets} bets) — you can now verify every bet made under it.`);
    void loadSeeds();
  };
  const saveClientSeed = async () => {
    const v = clientSeedInput.trim();
    if (!v) return;
    setSeedMsg("");
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ game: "hi_lo", clientSeed: v }) });
    if (!res.ok) { setSeedMsg(data.error ?? "Could not save the client seed"); return; }
    setClientSeedInput("");
    setSeedMsg(data.rotated ? "Client seed saved — the server seed was rotated too, and the old one revealed below in the seed history." : "Client seed saved.");
    void loadSeeds();
  };

  const verifyBet = async (b: Bet) => {
    if (!b.revealedServerSeed || b.clientSeed == null || b.nonce == null || !b.result) {
      setVerifyOut((v) => ({ ...v, [b.id]: "Rotate your seeds first — verification needs the revealed server seed for this bet's pair." }));
      return;
    }
    const hash = await sha256HexStr(b.revealedServerSeed);
    // Post-fix bets store every draw (including cards a skip replaced):
    // draw n is recomputed at round n and compared in draw order. Older
    // bets have no draw record, so fall back to comparing the visible
    // cards at rounds 0..n (exact for rounds without a skip).
    const record = b.result.draws && b.result.draws.length ? b.result.draws : b.result.cards;
    const drawn: string[] = [];
    for (let r = 0; r < record.length; r++) drawn.push(await cardFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce, r));
    const stored = record.map((c) => `${RANKS[c.rank]}${SUITS[c.suit]}`);
    const ok = hash === b.serverSeedHash && drawn.join(",") === stored.join(",");
    setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — seed hashes to the value published before the bet, and every drawn card recomputes exactly: ${drawn.join(" · ")}` : `✗ Mismatch — recomputed cards ${drawn.join(" · ")} vs stored ${stored.join(" · ")}; hash ${hash === b.serverSeedHash ? "matches" : "DIFFERS"}.` }));
  };

  // Live Stats (BC.Game): this session's Hi-Lo numbers from your bets.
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
      <div style={{ marginTop: 10 }}>
        <a href="/verify" style={{ color: "#93c5fd", fontWeight: 800, fontSize: 13.5, textDecoration: "none" }}>🔍 Verify your bet →</a>
      </div>
    </div>
  );

  if (!token) {
    return (
      <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
        <div style={{ ...card, textAlign: "center" }}>
          <h2 style={{ margin: "0 0 8px" }}>Sign in to play</h2>
          <p style={{ color: "#d6d3d1" }}>Hi-Lo uses your Available points. Sign in to stake, guess higher or lower, and cash out whenever you dare.</p>
          <a href="/account" style={{ display: "inline-block", background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none" }}>Go to sign in</a>
        </div>
        {fairnessCard}
      </div>
    );
  }

  const guessBtn = (a: "higher" | "lower") => {
    const isHi = a === "higher";
    const disabled = busy || !live;
    return (
      <button type="button" disabled={disabled} onClick={() => void step(a)} aria-label={isHi ? "Guess higher or same" : "Guess lower or same"}
        style={{ flex: 1, background: disabled ? "#292524" : isHi ? "#14532d" : "#172554", color: disabled ? "#a8a29e" : "#fafaf9", border: `1px solid ${isHi ? "#22c55e" : "#3b82f6"}`, borderRadius: 12, padding: "12px 8px", fontWeight: 900, cursor: disabled ? "not-allowed" : "pointer", fontSize: 14.5 }}>
        {isHi ? "▲ Higher Or Same" : "▼ Lower Or Same"}
        <div style={{ fontSize: 12.5, fontWeight: 800, opacity: 0.85, marginTop: 3 }}>
          {current ? `${chancePct(current.rank, a).toFixed(2)}% chance` : "— % chance"}
        </div>
      </button>
    );
  };

  return (
    <div style={{ marginTop: 20, display: "grid", gap: 16 }}>
      <style>{`.hilo-grid{display:grid;gap:16px}@media(min-width:900px){.hilo-grid{grid-template-columns:320px 1fr}}@keyframes hiloFlipIn{0%{transform:rotateY(88deg);opacity:.35}100%{transform:rotateY(0deg);opacity:1}}.hilo-flip{animation:hiloFlipIn .28s ease-out}@keyframes hiloInstPulse{0%,100%{opacity:1}50%{opacity:.35}}.hilo-inst-pulse{animation:hiloInstPulse .45s ease-in-out infinite}`}</style>

      {lastSettled && (
        <div role="status" style={{ ...card, textAlign: "center", borderColor: lastSettled.state === "cashed_out" ? "#22c55e" : "#ef4444" }}>
          {lastSettled.state === "cashed_out" ? (
            // Max win (Emmanuel, 7 Dec 2026): when the payout reached the
            // settings cap (limits.maxPayout, from wager settings — never
            // hardcoded), the settled result shows "Max win" and the exact
            // payout, never a raw multiplier that would imply more than
            // was actually paid. Covers both the automatic cap cash-out
            // (reason "cap") and a manual cash-out that landed on the cap.
            isMaxWin(lastSettled) ? (
              <span style={{ fontWeight: 900, fontSize: 18, color: "#facc15" }}>🎉 Max win — {lastSettled.payout.toLocaleString()} pts</span>
            ) : (
              <span style={{ fontWeight: 900, fontSize: 18, color: "#4ade80" }}>🎉 Cashed out {lastSettled.payout.toLocaleString()} pts at {((lastSettled.result?.multiplierCents ?? 100) / 100).toFixed(2)}×</span>
            )
          ) : (
            <span style={{ fontWeight: 900, fontSize: 18, color: "#f87171" }}>💥 Wrong guess — {lastSettled.stake.toLocaleString()} pts lost. The cards were: {lastSettled.result?.cards.map((c) => `${RANKS[c.rank]}${SUITS[c.suit]}`).join(" · ")}</span>
          )}
        </div>
      )}

      <div className="hilo-grid">
        {/* ----- bet panel ----- */}
        <div style={card}>
          <div style={{ fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 4 }}>Available</div>
          <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15", marginBottom: 14 }}>{balance === null ? "—" : `${balance.toLocaleString()} pts`}</div>

          <label style={{ display: "block", fontSize: 13, color: "#a8a29e", fontWeight: 700, marginBottom: 6 }} htmlFor="hilo-amount">Amount (pts)</label>
          <div style={{ display: "flex", gap: 8 }}>
            <input id="hilo-amount" style={{ ...input, flex: 1, minWidth: 0 }} inputMode="numeric" value={stake} disabled={!!live}
              onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} aria-label="Stake amount in points" />
            <button type="button" disabled={!!live} onClick={() => setStake(String(Math.max(limits.minStake, Math.floor((stakeNum || 0) / 2))))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>½</button>
            <button type="button" disabled={!!live} onClick={() => setStake(String(Math.min(limits.maxStake, (stakeNum || 0) * 2)))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>2×</button>
          </div>
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            {[10, 50, 100].map((q) => (
              <button key={q} type="button" disabled={!!live || q < limits.minStake || q > limits.maxStake} onClick={() => setStake(String(q))}
                style={{ flex: 1, background: "#292524", color: "#d6d3d1", border: 0, borderRadius: 8, padding: "7px 0", fontWeight: 800, fontSize: 12.5, cursor: "pointer" }}>{q.toLocaleString()}</button>
            ))}
          </div>
          {!stakeOk && !live && <div style={{ color: "#fca5a5", fontSize: 12.5, marginTop: 8 }}>Stake must be {limits.minStake}–{limits.maxStake.toLocaleString()} pts</div>}

          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            {guessBtn("higher")}
            {guessBtn("lower")}
          </div>
          <button type="button" disabled={busy || !live} onClick={() => void step("skip")}
            style={{ width: "100%", marginTop: 8, background: "#292524", color: live ? "#fafaf9" : "#a8a29e", border: "1px solid #44403c", borderRadius: 12, padding: 11, fontWeight: 900, cursor: live && !busy ? "pointer" : "not-allowed" }}>
            ⏭ Skip card
          </button>

          {live ? (
            <button type="button" disabled={busy || !canCashOut} onClick={() => void cashOut()}
              style={{ width: "100%", marginTop: 14, background: canCashOut ? "#22c55e" : "#292524", color: canCashOut ? "#052e16" : "#a8a29e", border: 0, borderRadius: 12, padding: 15, fontSize: 16.5, fontWeight: 900, cursor: canCashOut && !busy ? "pointer" : "not-allowed" }}>
              {canCashOut ? `Cash Out — ${cashOutValue.toLocaleString()} pts` : "Cash Out (guess correctly first)"}
            </button>
          ) : (
            <button type="button" disabled={busy || !stakeOk} onClick={() => void place()}
              style={{ width: "100%", marginTop: 14, background: stakeOk ? "#22c55e" : "#292524", color: stakeOk ? "#052e16" : "#a8a29e", border: 0, borderRadius: 12, padding: 15, fontSize: 16.5, fontWeight: 900, cursor: stakeOk && !busy ? "pointer" : "not-allowed" }}>
              {busy ? "Dealing…" : "Bet"}
            </button>
          )}
          {error && <div role="alert" style={{ color: "#fca5a5", fontSize: 13.5, marginTop: 10, fontWeight: 700 }}>{error}</div>}
          <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.55, margin: "12px 0 0" }}>
            Ace is lowest, King highest. An equal card wins on <b>both</b> sides (&quot;or same&quot;). Skip swaps the card without a guess. No Auto in Hi-Lo — every call is yours.
          </p>

          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
            <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
          </div>
          <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
            <span>⚡ Instant Bet</span>
            <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
          </button>
        </div>

        {/* ----- stage ----- */}
        <div style={{ ...card, textAlign: "center" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 14, minHeight: 230 }}>
            <button type="button" disabled={busy || !live} onClick={() => void step("higher")} aria-label="HI — higher or same"
              style={{ background: "none", border: 0, cursor: live && !busy ? "pointer" : "not-allowed", opacity: live ? 1 : 0.4, padding: 0 }}>
              <div style={{ width: 0, height: 0, borderLeft: "34px solid transparent", borderRight: "34px solid transparent", borderBottom: "58px solid #22c55e" }} />
              <div style={{ color: "#4ade80", fontWeight: 900, marginTop: 6, fontSize: 13 }}>HI</div>
            </button>
            {stageCurrent ? <div className={pending || dealFlip ? "hilo-flip" : instantOn && busy ? "hilo-inst-pulse" : undefined}><PlayingCard c={stageCurrent} big /></div> : (
              <div style={{ width: 150, height: 210, borderRadius: 18, border: "2px dashed #44403c", display: "flex", alignItems: "center", justifyContent: "center", color: "#a8a29e", fontWeight: 800, padding: 12, boxSizing: "border-box" }}>Your first card is dealt when you bet</div>
            )}
            <button type="button" disabled={busy || !live} onClick={() => void step("lower")} aria-label="LO — lower or same"
              style={{ background: "none", border: 0, cursor: live && !busy ? "pointer" : "not-allowed", opacity: live ? 1 : 0.4, padding: 0 }}>
              <div style={{ width: 0, height: 0, borderLeft: "34px solid transparent", borderRight: "34px solid transparent", borderTop: "58px solid #3b82f6" }} />
              <div style={{ color: "#60a5fa", fontWeight: 900, marginTop: 6, fontSize: 13 }}>LO</div>
            </button>
          </div>
          {stageBet && (
            <button type="button" disabled={busy} onClick={() => void step("skip")}
              style={{ marginTop: 10, background: "#292524", color: "#fafaf9", border: "1px solid #44403c", borderRadius: 999, padding: "7px 22px", fontWeight: 900, cursor: busy ? "not-allowed" : "pointer" }}>
              ⏭ Skip
            </button>
          )}
          <div style={{ minHeight: 26, fontWeight: 800, marginTop: 12 }} aria-live="polite">
            {!stageBet && !lastSettled && "Place a bet — your first card is dealt face-up."}
            {stageBet && stageResult && (stageResult.correctGuesses === 0 && stageResult.skips === 0 ? "Higher or lower than this card? Or skip it." : stageResult.correctGuesses === 0 ? "Card skipped — fresh card, same multiplier." : `✓ ${stageResult.correctGuesses} correct — cash out, or push your luck.`)}
          </div>

          {/* past-cards strip */}
          <div style={{ background: "#0c0a09", borderRadius: 12, padding: "10px 12px", marginTop: 8 }}>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, textAlign: "left", marginBottom: stagePast.length ? 8 : 0 }}>Past cards</div>
            {stagePast.length ? (
              <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
                {stagePast.map((c, i) => <PlayingCard key={i} c={c} />)}
              </div>
            ) : <div style={{ color: "#78716c", fontSize: 12.5, textAlign: "left" }}>Cards you move past will appear here.</div>}
          </div>

          {/* profit bar */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 12, fontSize: 13 }}>
            <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 6px" }}>
              <div style={{ color: "#4ade80", fontWeight: 800 }}>▲ Profit Higher</div>
              <div style={{ fontWeight: 900, marginTop: 3 }}>{live && current && result ? `${(stepCents(result.multiplierCents, current.rank, "higher") / 100).toFixed(2)}×` : "0×"}</div>
              <div style={{ color: "#a8a29e" }}>{live && current && result ? `${payoutAt(live.stake, stepCents(result.multiplierCents, current.rank, "higher"), limits.maxPayout).toLocaleString()} pts` : "0 pts"}</div>
            </div>
            <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 6px", border: "1px solid #44403c" }}>
              <div style={{ color: "#facc15", fontWeight: 800 }}>Total Profit</div>
              <div style={{ fontWeight: 900, marginTop: 3 }}>{result ? `${(result.multiplierCents / 100).toFixed(2)}×` : "0×"}</div>
              <div style={{ color: "#a8a29e" }}>{live ? `${cashOutValue.toLocaleString()} pts` : "0 pts"}</div>
            </div>
            <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 6px" }}>
              <div style={{ color: "#60a5fa", fontWeight: 800 }}>▼ Profit Lower</div>
              <div style={{ fontWeight: 900, marginTop: 3 }}>{live && current && result ? `${(stepCents(result.multiplierCents, current.rank, "lower") / 100).toFixed(2)}×` : "0×"}</div>
              <div style={{ color: "#a8a29e" }}>{live && current && result ? `${payoutAt(live.stake, stepCents(result.multiplierCents, current.rank, "lower"), limits.maxPayout).toLocaleString()} pts` : "0 pts"}</div>
            </div>
          </div>
        </div>
      </div>

      {fairnessCard}

      {/* In-component mid ads (Emmanuel, 3 Dec 2026): 3 of the page's 6 mid
          units sit inside the game component, ABOVE My bets — never inside
          the gameplay surface. Page total: 2 top + 3 here + 3 shell mid +
          6 bottom = 14 at all times. */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets: last 20, BC.Game Game | Multiplier | Profit rows,
             62px rows in a scroll box showing exactly 15 (15 x 62 = 930px)
             at phone AND desktop widths (Emmanuel's standing rule) ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 12px", fontSize: 17 }}>My bets</h3>
        {history.length === 0 && <div style={{ color: "#a8a29e" }}>No Hi-Lo bets yet. Your rounds will appear here.</div>}
        {history.length > 0 && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 1fr", gap: 8, padding: "0 14px 8px", color: "#a8a29e", fontSize: 12, fontWeight: 800 }} aria-hidden="true">
              <span>Game</span><span>Multiplier</span><span style={{ textAlign: "right" }}>Profit</span>
            </div>
            <div style={{ maxHeight: 930, overflowY: "auto" }}>
              {history.slice(0, 20).map((b) => {
                const liveRes = b.state === "placed" ? b.hilo : b.result;
                const mult = liveRes ? (liveRes.multiplierCents / 100).toFixed(2) : "1.00";
                const open = openBet === b.id;
                const profit = b.state === "placed" ? null : b.payout - b.stake;
                return (
                  <div key={b.id} style={{ background: "#0c0a09", borderBottom: "1px solid #292524" }}>
                    <button type="button" onClick={() => setOpenBet(open ? null : b.id)} aria-expanded={open}
                      style={{ all: "unset", cursor: "pointer", display: "grid", gridTemplateColumns: "1.2fr 1fr 1fr", gap: 8, alignItems: "center", width: "100%", height: 62, boxSizing: "border-box", padding: "0 14px", fontWeight: 800, fontSize: 14 }}>
                      <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>🃏 Hi-Lo<br /><span style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 700 }}>{new Date(b.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {b.stake.toLocaleString()} pts</span></span>
                      {b.state === "placed" ? (
                        <span>{`${mult}× · live`}</span>
                      ) : isMaxWin(b) ? (
                        <span title={`${mult}× — capped at the ${limits.maxPayout.toLocaleString()} pts max payout`} style={{ color: "#facc15" }}>Max win</span>
                      ) : (
                        <span>{`${mult}×`}</span>
                      )}
                      <span style={{ textAlign: "right", color: b.state === "placed" ? "#facc15" : profit !== null && profit > 0 ? "#4ade80" : "#f87171" }}>
                        {b.state === "placed" ? "open" : profit !== null && profit > 0 ? `+${profit.toLocaleString()}` : profit !== null && profit < 0 ? `−${Math.abs(profit).toLocaleString()}` : "0"}
                      </span>
                    </button>
                    {open && (
                      <div style={{ color: "#d6d3d1", fontSize: 12.5, padding: "0 14px 12px", display: "grid", gap: 5, wordBreak: "break-all" }}>
                        <div>Cards: {liveRes ? liveRes.cards.map((c) => `${RANKS[c.rank]}${SUITS[c.suit]}`).join(" · ") : "—"}</div>
                        <div>Correct guesses: {liveRes?.correctGuesses ?? 0} · Skips: {liveRes?.skips ?? 0} · Payout: {b.payout.toLocaleString()} pts{isMaxWin(b) ? ` · Max win — multiplier reached ${mult}×, capped at the ${limits.maxPayout.toLocaleString()} pts max payout` : ""}</div>
                        <div>Nonce: {b.nonce ?? "—"} · Client seed: <code>{b.clientSeed ?? "—"}</code></div>
                        <div>Server seed hash (published before the bet): <code>{b.serverSeedHash}</code></div>
                        <div>Revealed server seed: {b.revealedServerSeed ? <code>{b.revealedServerSeed}</code> : "rotate your seeds (Seed panel) to reveal it, then verify"}</div>
                        {b.state !== "placed" && (
                          <button type="button" onClick={() => void verifyBet(b)} style={{ justifySelf: "start", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, padding: "8px 16px", fontWeight: 900, cursor: "pointer", marginTop: 4 }}>Verify</button>
                        )}
                        {verifyOut[b.id] && <div style={{ color: "#d6d3d1" }}>{verifyOut[b.id]}</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ----- seed panel ----- */}
      <div style={card}>
        <h3 style={{ margin: "0 0 6px", fontSize: 17 }}>🎲 Your seeds</h3>
        <p style={{ color: "#a8a29e", fontSize: 13, lineHeight: 1.55, margin: "0 0 12px" }}>
          Cards are drawn from this pair. The server seed stays secret while active — only its hash is public — and is revealed when you rotate.
        </p>
        <div style={{ display: "grid", gap: 8, fontSize: 12.5, wordBreak: "break-all", color: "#d6d3d1" }}>
          <div>Active server seed hash: <code>{seeds?.serverSeedHash ?? "—"}</code></div>
          <div>Client seed: <code>{seeds?.clientSeed ?? "—"}</code> · Next nonce: {seeds?.nextNonce ?? "—"}</div>
          {seeds?.lastRevealed?.serverSeed && <div>Last revealed server seed: <code>{seeds.lastRevealed.serverSeed}</code> (hash <code>{seeds.lastRevealed.serverSeedHash}</code>, {seeds.lastRevealed.bets} bets)</div>}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
          <input style={{ ...input, flex: "2 1 200px", width: "auto" }} placeholder="New client seed" value={clientSeedInput} onChange={(e) => setClientSeedInput(e.target.value)} aria-label="New client seed" maxLength={64} />
          <button type="button" onClick={() => void saveClientSeed()} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 10, padding: "11px 16px", fontWeight: 900, cursor: "pointer" }}>Save client seed</button>
          <button type="button" disabled={!!live} onClick={() => void rotateSeeds()} style={{ background: "#292524", color: live ? "#a8a29e" : "#fafaf9", border: 0, borderRadius: 10, padding: "11px 16px", fontWeight: 900, cursor: live ? "not-allowed" : "pointer" }}>Rotate seeds</button>
        </div>
        {live && <div style={{ color: "#a8a29e", fontSize: 12.5, marginTop: 8 }}>Rotation is refused while a round is live — finish or bust this round first.</div>}
        {seedMsg && <div style={{ color: "#d6d3d1", fontSize: 13, marginTop: 10, wordBreak: "break-all" }}>{seedMsg}</div>}
        <button type="button" onClick={() => setSeedOpen(true)} style={{ width: "100%", background: "#ea580c", color: "#fff", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 12 }}>
          🌱 Seed Setting
        </button>
      </div>
      <SeedSettingSheet token={token ?? ""} game="hi_lo" gameLabel="Hi-Lo" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadSeeds(); void loadHistory(); }} />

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
                      Hi-Lo is a card-guessing game with no timer. Bet, and a first card is dealt face-up. Guess whether the next card will be Higher Or Same or Lower Or Same (Ace lowest, King highest — an equal card wins on both sides), or Skip to swap the card without guessing. Every correct guess multiplies your payout; cash out whenever you dare and collect, or keep pushing your luck. One wrong guess and the stake is lost.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts. If a correct guess takes your payout to the maximum, you are cashed out at the maximum automatically — pushing further can never pay more.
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half stake · S = double stake · Space = bet / cash out · ↑ = Higher Or Same · ↓ = Lower Or Same. Works when you are not typing in a field.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href="https://wa.me/?text=I%27m%20playing%20Hi-Lo%20on%20Blaze%20%E2%80%94%20guess%20higher%20or%20lower%2C%20raise%20the%20multiplier%2C%20cash%20out%20whenever%20you%20dare.%20Join%3A%20https%3A%2F%2Fblaze-tau.vercel.app%2Fgames%2Fhi-lo" target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
              <span>🔗 Share on WhatsApp</span><span aria-hidden="true">›</span>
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
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Hi-Lo · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Hi-Lo bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
