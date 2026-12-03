"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "@/lib/sfx";
import SeedSettingSheet from "@/components/wager/SeedSetting";
import AdSlot from "@/components/AdSlot";
import { SITE_URL } from "@/lib/site";

// Coin Flip screen — SERIES staking game (BC.Game CoinFlip model). DISPLAY
// ONLY: every flip is resolved on the server from the bet's stored seed +
// nonce + round (the series step). The client sends only a stake and its
// heads/tails calls; it never computes an outcome. Manual only — BC.Game
// has no Auto or Advanced mode for CoinFlip, and neither do we.

type Side = "heads" | "tails";
type FlipRecord = { round: number; choice: Side; side: Side; correct: boolean };
type Live = { series: number; multiplierCents: number; cashoutPoints: number; flips: FlipRecord[] };
type BetResult = { series?: number; multiplierCents?: number; flips?: FlipRecord[]; cashedOut?: boolean; reason?: string } | null;
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { choice?: Side };
  result: BetResult;
  live: Live | null;
  createdAt: string; settledAt: string | null;
};
type Seeds = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");
const mult = (cents: number) => `${(cents / 100).toFixed(2)}×`;
const QUICK = [10, 50, 100, 500];

// ----- in-browser verification (decides nothing; recomputes REVEALED seeds) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function flipFromSeed(serverSeed: string, clientSeed: string, nonce: number, round: number): Promise<Side> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${clientSeed}:${nonce}:${round}`));
  const digest = hexOf(sig);
  return parseInt(digest.slice(0, 8), 16) < 2 ** 31 ? "heads" : "tails";
}

function FairnessContent({ limits }: { limits: { minStake: number; maxStake: number; maxPayout: number } }) {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Every flip in a series is decided <b style={{ color: "#fafaf9" }}>before you call it</b>, from a server seed
        whose SHA-256 hash is shown in the Seeds panel before you bet. Blaze cannot change a flip after your call,
        and the seed is revealed when you rotate it — then anyone can recompute every flip.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>For flip number <i>round</i> of a series (rounds count from 0 within the series): digest = HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce + &quot;:&quot; + round). The bet&apos;s nonce is fixed for the whole series — the round in the hash input is what separates one flip from the next.</li>
          <li>Take the first 8 hex digits of the digest as a number v. x = v ÷ 2<sup>32</sup> × 2, so x is in [0, 2). <b style={{ color: "#fafaf9" }}>floor(x) = 0 (v &lt; 2<sup>31</sup>) is heads; floor(x) = 1 is tails.</b></li>
          <li>After n correct calls in a row your multiplier is 2<sup>n</sup> × 0.97 (1 win 1.94×, 2 wins 3.88×, 3 wins 7.76×, 4 wins 15.52×). The 0.97 is the house edge — every flip is a fair 50/50, so the game returns 97% over time. Cashing out pays floor(stake × multiplier), never more than the {limits.maxPayout.toLocaleString()} pts maximum, and a flip that reaches the maximum cashes the series out automatically.</li>
          <li>Rotate your seeds in the Seeds panel to reveal the old server seed, then check any finished series with the Verify button in My bets: SHA-256(revealed seed) must equal the hash shown before, and every flip must recompute exactly.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — a 3-win series (7.76×)</b>
        <div>Server seed (revealed): <code>blaze-doc-example-server-seed</code> — its SHA-256 is <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code>, the hash published before the bet.</div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code></div>
        <div>Round 0: HMAC(seed, &quot;blaze-doc-example-client:7:0&quot;) = <code>4239c9aeec63a28b…</code> → first 8 hex <code>4239c9ae</code> = 1,111,083,438 → x = 0.517389… → <b style={{ color: "#fafaf9" }}>heads</b></div>
        <div>Round 1: HMAC(seed, &quot;blaze-doc-example-client:7:1&quot;) = <code>f213bec3f9005233…</code> → first 8 hex <code>f213bec3</code> = 4,061,380,291 → x = 1.891228… → <b style={{ color: "#fafaf9" }}>tails</b></div>
        <div>Round 2: HMAC(seed, &quot;blaze-doc-example-client:7:2&quot;) = <code>c9d0b92bb1babb56…</code> → first 8 hex <code>c9d0b92b</code> = 3,385,899,307 → x = 1.576682… → <b style={{ color: "#fafaf9" }}>tails</b></div>
        <div>Calling heads, tails, tails wins 3 straight → series 3 → multiplier 2<sup>3</sup> × 0.97 = <b style={{ color: "#fafaf9" }}>7.76×</b>.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform manipulate a flip?</b> No. Changing the seed after its hash is
        published would break the SHA-256 check, and each flip follows from the seed by the public formula above —
        there is nothing left to adjust.
      </p>
    </div>
  );
}

export default function CoinFlipGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [bet, setBet] = useState<Bet | null>(null);
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [limits, setLimits] = useState({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [stake, setStake] = useState("50");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [flipping, setFlipping] = useState(false);
  const [lastChoice, setLastChoice] = useState<Side>("heads");
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  const [clientSeedInput, setClientSeedInput] = useState("");
  const [seedMsg, setSeedMsg] = useState("");
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});
  const [expandedBet, setExpandedBet] = useState<string | null>(null);
  const idem = useRef<string | null>(null);
  const flipTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* private mode */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* private mode */ } }, [hotkeysOn]);
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* private mode */ } }, [instantOn]);

  const api = useCallback(async (path: string, init?: RequestInit) => {
    const res = await fetch(path, { ...init, cache: "no-store", headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }, [token]);

  const applyBet = useCallback((b: Bet | null, balance: unknown) => {
    if (typeof balance === "number") onBalance(balance);
    if (!b) return;
    setBet(b.state === "placed" ? b : null);
    if (b.state !== "placed") {
      setHistory((h) => [b, ...h.filter((x) => x.id !== b.id)].slice(0, 50));
      if (b.state === "cashed_out") sfx.cashout();
      if (b.state === "busted") sfx.crash();
    }
  }, [onBalance]);

  const loadAll = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=coinflip");
    if (res.ok) {
      const bets = (data.bets as Bet[]) ?? [];
      setHistory(bets.filter((b) => b.state !== "placed"));
      const active = bets.find((b) => b.state === "placed") ?? null;
      if (active) setBet(active);
      if (typeof data.balance === "number") onBalance(data.balance);
      if (data.limits) setLimits(data.limits);
    }
    const s = await api("/api/wager/seeds");
    if (s.res.ok) { setSeeds(s.data as Seeds); setClientSeedInput((s.data as Seeds).clientSeed); }
  }, [api, onBalance]);

  useEffect(() => { if (token) void loadAll(); }, [token, loadAll]);

  const animateFlip = useCallback(() => {
    setFlipping(true);
    if (flipTimer.current) clearTimeout(flipTimer.current);
    flipTimer.current = setTimeout(() => setFlipping(false), 580);
  }, []);

  async function placeBet(choice: Side) {
    if (busy) return;
    const stakeNum = Number(stake);
    if (!Number.isInteger(stakeNum) || stakeNum < limits.minStake || stakeNum > limits.maxStake) {
      setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts`);
      return;
    }
    setBusy(true); setError(""); setLastChoice(choice);
    if (!idem.current) idem.current = newKey();
    const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "coin_flip", stake: stakeNum, idempotencyKey: idem.current, params: { choice } }) });
    setBusy(false);
    if (!res.ok) { setError(data.error ?? "Could not place the bet"); if (data.bet) applyBet(data.bet as Bet, data.balance); return; }
    idem.current = null;
    sfx.flip(); if (!instantOn) animateFlip();
    applyBet(data.bet as Bet, data.balance);
  }

  async function step(choice: Side) {
    if (busy || !bet) return;
    setBusy(true); setError(""); setLastChoice(choice);
    const { res, data } = await api("/api/wager/step", { method: "POST", body: JSON.stringify({ betId: bet.id, params: { choice } }) });
    setBusy(false);
    if (!res.ok) { setError(data.error ?? "Could not flip"); return; }
    sfx.flip(); if (!instantOn) animateFlip();
    applyBet(data.bet as Bet, data.balance);
  }

  async function cashOut() {
    if (busy || !bet) return;
    setBusy(true); setError("");
    const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId: bet.id }) });
    setBusy(false);
    if (!res.ok) { setError(data.error ?? "Could not cash out"); return; }
    applyBet(data.bet as Bet, data.balance);
  }

  // HotKeys (BC.Game): A halves the stake, S doubles it, Space acts —
  // cash out while a series is live, otherwise flip with the last call.
  useEffect(() => {
    if (!hotkeysOn) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "KeyA") { setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2)))); }
      else if (e.code === "KeyS") { setStake((s) => String(Math.min(limits.maxStake, (Number(s) || 0) * 2))); }
      else if (e.code === "Space") {
        e.preventDefault();
        if (bet) void cashOut(); else void placeBet(lastChoice);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeysOn, bet, busy, stake, limits]);

  async function rotateSeeds() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/seeds/rotate", { method: "POST", body: "{}" });
    if (!res.ok) { setSeedMsg(data.error ?? "Could not rotate seeds"); return; }
    setSeedMsg("Seeds rotated — the old server seed is now revealed below.");
    await loadAll();
  }

  async function saveClientSeed() {
    setSeedMsg("");
    const { res, data } = await api("/api/wager/client-seed", { method: "POST", body: JSON.stringify({ clientSeed: clientSeedInput }) });
    if (!res.ok) { setSeedMsg(data.error ?? "Could not save the client seed"); return; }
    setSeedMsg(data.rotated ? "Client seed saved and the server seed rotated — the old one is revealed below." : "Client seed saved.");
    await loadAll();
  }

  async function verifyBet(b: Bet) {
    if (!b.revealedServerSeed || b.clientSeed == null || b.nonce == null || !b.result?.flips) {
      setVerifyOut((v) => ({ ...v, [b.id]: "Rotate your seeds first — verification needs the revealed server seed." }));
      return;
    }
    const flips = b.result.flips;
    let ok = true;
    for (const f of flips) {
      const side = await flipFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce, f.round);
      if (side !== f.side) { ok = false; break; }
    }
    setVerifyOut((v) => ({ ...v, [b.id]: ok ? `✓ Verified — all ${flips.length} flip(s) recompute exactly from the revealed seed.` : "✗ Mismatch — a flip does not recompute. Please contact support." }));
  }

  const live = bet?.live ?? null;
  const settledFlips = history[0]?.result?.flips ?? [];
  const lastFlip = live?.flips[live.flips.length - 1] ?? settledFlips[settledFlips.length - 1] ?? null;
  const coinSide: Side = lastFlip?.side ?? "heads";
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    profit: sessionBets.reduce((a, b) => a + (b.payout - b.stake), 0),
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };
  const lastSettled = history[0] ?? null;
  const shareText = lastSettled && lastSettled.state === "cashed_out"
    ? `I just cashed out ${lastSettled.payout} pts on Coin Flip on Blaze — a ${lastSettled.result?.series ?? 0}-flip streak at ${mult(lastSettled.result?.multiplierCents ?? 0)}! Every flip is provably fair. Play: ${SITE_URL}/games/coin-flip`
    : `I'm playing Coin Flip on Blaze — call heads or tails, ride the streak, cash out whenever you dare. Every flip is provably fair. Play: ${SITE_URL}/games/coin-flip`;

  if (!token) {
    return (
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center" }}>
        <div style={{ fontSize: 40 }} aria-hidden="true">🪙</div>
        <h2 style={{ margin: "10px 0 6px", fontSize: 22 }}>Sign in to play Coin Flip</h2>
        <p style={{ color: "#d6d3d1", lineHeight: 1.6, margin: "0 auto 18px", maxWidth: 440 }}>
          Stake points, call heads or tails, and ride a winning streak — each correct call doubles your multiplier (×0.97). Cash out after any win, or lose the stake on a wrong call.
        </p>
        <a href="/account" style={{ background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none", display: "inline-block" }}>Sign in</a>
        <div style={{ textAlign: "left", marginTop: 10 }}>
          <FairnessContent limits={limits} />
        </div>
      </div>
    );
  }

  const panelBtn = (bg: string, color: string): React.CSSProperties => ({
    background: bg, color, border: 0, borderRadius: 12, padding: "13px 10px", fontSize: 15, fontWeight: 900, cursor: busy ? "wait" : "pointer", flex: 1, opacity: busy ? 0.6 : 1,
  });

  return (
    <div style={{ marginTop: 20 }}>
      <style>{`
        @keyframes cfspin { 0% { transform: rotateY(0deg) } 100% { transform: rotateY(1080deg) } }
        .cf-coin { transition: transform .2s }
        .cf-spinning { animation: cfspin .58s ease-out }
        @keyframes cfpulse { 0%,100% { opacity:1 } 50% { opacity:.35 } }
        .cf-inst-pulse { animation: cfpulse .45s ease-in-out infinite }
        @keyframes cfmoon { 0%,100% { opacity:.85 } 50% { opacity:1 } }
      `}</style>

      {/* ----- stage: night scene, big coin, Series + Multiply cards ----- */}
      <div style={{ position: "relative", overflow: "hidden", borderRadius: 18, border: "1px solid #292524", background: "linear-gradient(180deg,#0b1026 0%,#131a3a 55%,#1c1917 100%)", padding: "26px 16px 20px", textAlign: "center" }}>
        <div aria-hidden="true" style={{ position: "absolute", top: 16, right: 22, width: 44, height: 44, borderRadius: "50%", background: "radial-gradient(circle at 35% 35%, #fef9c3, #fde68a)", boxShadow: "0 0 34px 8px rgba(253,230,138,.35)", animation: "cfmoon 5s ease-in-out infinite" }} />
        <div aria-hidden="true" style={{ position: "absolute", top: 30, left: 30, color: "#e7e5e4", fontSize: 11 }}>✦</div>
        <div aria-hidden="true" style={{ position: "absolute", top: 64, left: 64, color: "#a8a29e", fontSize: 9 }}>✦</div>
        <div aria-hidden="true" style={{ position: "absolute", top: 22, left: "42%", color: "#a8a29e", fontSize: 9 }}>✦</div>

        <div className={`cf-coin ${flipping ? "cf-spinning" : ""} ${instantOn && busy ? "cf-inst-pulse" : ""}`} aria-label={coinSide === "heads" ? "Coin showing heads" : "Coin showing tails"}
          style={{ width: 128, height: 128, margin: "8px auto 4px", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 52, fontWeight: 900,
            background: coinSide === "heads" ? "radial-gradient(circle at 35% 30%, #fef08a, #eab308 70%)" : "radial-gradient(circle at 35% 30%, #f5f5f4, #a8a29e 70%)",
            color: coinSide === "heads" ? "#713f12" : "#44403c", border: "5px solid rgba(0,0,0,.25)", boxShadow: "0 14px 30px rgba(0,0,0,.5)" }}>
          {coinSide === "heads" ? "H" : "T"}
        </div>
        <div style={{ color: "#d6d3d1", fontSize: 13, fontWeight: 700 }}>
          {flipping ? "Flipping…" : lastFlip ? `Last flip: ${lastFlip.side} — you called ${lastFlip.choice} ${lastFlip.correct ? "✓" : "✗"}` : "Call heads or tails to start a series"}
        </div>
        <div aria-hidden="true" style={{ width: 150, height: 12, margin: "10px auto 0", borderRadius: "50%", background: "rgba(0,0,0,.45)" }} />

        <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 16, flexWrap: "wrap" }}>
          <div style={{ background: "rgba(12,10,9,.75)", border: "1px solid #44403c", borderRadius: 14, padding: "10px 22px", minWidth: 130 }}>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>SERIES</div>
            <div style={{ fontSize: 24, fontWeight: 900 }}>{live ? live.series : 0}</div>
          </div>
          <div style={{ background: "rgba(12,10,9,.75)", border: "1px solid #44403c", borderRadius: 14, padding: "10px 22px", minWidth: 130 }}>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800 }}>MULTIPLY</div>
            <div style={{ fontSize: 24, fontWeight: 900, color: "#facc15" }}>{live ? mult(live.multiplierCents) : "×0.00"}</div>
          </div>
        </div>

        {live && live.flips.length > 0 && (
          <div style={{ display: "flex", gap: 6, justifyContent: "center", marginTop: 14, flexWrap: "wrap" }} aria-label="Flips so far">
            {live.flips.map((f) => (
              <span key={f.round} title={`Flip ${f.round + 1}: ${f.side}`} style={{ width: 30, height: 30, borderRadius: "50%", display: "inline-flex", alignItems: "center", justifyContent: "center", fontWeight: 900, fontSize: 13,
                background: f.side === "heads" ? "#eab308" : "#d6d3d1", color: "#1c0a00", border: "2px solid rgba(0,0,0,.3)" }}>{f.side === "heads" ? "H" : "T"}</span>
            ))}
          </div>
        )}
      </div>

      {/* ----- bet panel ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        {!live && (
          <>
            <label style={{ display: "block", color: "#a8a29e", fontSize: 12.5, fontWeight: 800, marginBottom: 6 }}>AMOUNT (pts)</label>
            <div style={{ display: "flex", gap: 8 }}>
              <input value={stake} onChange={(e) => setStake(e.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" aria-label="Stake amount in points"
                style={{ flex: 1, minWidth: 0, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "12px", fontSize: 16, fontWeight: 800 }} />
              <button type="button" onClick={() => setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2))))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>½</button>
              <button type="button" onClick={() => setStake((s) => String(Math.min(limits.maxStake, (Number(s) || 0) * 2)))} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: "0 14px", fontWeight: 900, cursor: "pointer" }}>2×</button>
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              {QUICK.map((q) => (
                <button key={q} type="button" onClick={() => setStake(String(q))} style={{ flex: 1, background: "#292524", color: "#d6d3d1", border: 0, borderRadius: 9, padding: "8px 0", fontWeight: 800, cursor: "pointer", fontSize: 13 }}>{q}</button>
              ))}
            </div>
            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button type="button" disabled={busy} onClick={() => void placeBet("heads")} style={panelBtn("#eab308", "#1c0a00")}>🪙 Bet Heads</button>
              <button type="button" disabled={busy} onClick={() => void placeBet("tails")} style={panelBtn("#d6d3d1", "#1c1917")}>🪙 Bet Tails</button>
            </div>
            <p style={{ color: "#a8a29e", fontSize: 12.5, margin: "12px 0 0", lineHeight: 1.55 }}>
              Manual only — no auto mode. Win a flip to start your series at 1.94×; every extra correct call doubles it (×0.97). A wrong call loses the stake.
            </p>
          </>
        )}

        {live && bet && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, textAlign: "center" }}>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "10px 6px" }}>
                <div style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 800 }}>STAKE</div>
                <div style={{ fontWeight: 900, fontSize: 16 }}>{bet.stake} pts</div>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "10px 6px" }}>
                <div style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 800 }}>MULTIPLIER</div>
                <div style={{ fontWeight: 900, fontSize: 16, color: "#facc15" }}>{mult(live.multiplierCents)}</div>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "10px 6px" }}>
                <div style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 800 }}>CASH OUT</div>
                <div style={{ fontWeight: 900, fontSize: 16, color: "#4ade80" }}>{live.cashoutPoints} pts</div>
              </div>
            </div>
            <button type="button" disabled={busy} onClick={() => void cashOut()} style={{ width: "100%", background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 14, fontSize: 16, fontWeight: 900, cursor: busy ? "wait" : "pointer", marginTop: 14, opacity: busy ? 0.6 : 1 }}>
              Cash Out {live.cashoutPoints} pts
            </button>
            <div style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800, margin: "16px 0 8px" }}>OR FLIP AGAIN — NEXT MULTIPLIER {mult(live.multiplierCents * 2)}</div>
            <div style={{ display: "flex", gap: 10 }}>
              <button type="button" disabled={busy} onClick={() => void step("heads")} style={panelBtn("#eab308", "#1c0a00")}>🪙 Heads</button>
              <button type="button" disabled={busy} onClick={() => void step("tails")} style={panelBtn("#d6d3d1", "#1c1917")}>🪙 Tails</button>
            </div>
          </>
        )}

        {error && <div role="alert" style={{ background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca", borderRadius: 11, padding: "10px 12px", fontWeight: 700, fontSize: 13.5, marginTop: 14 }}>{error}</div>}

        {lastSettled && !live && (
          <div style={{ marginTop: 14, background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 14 }}>
            {lastSettled.state === "cashed_out" ? (
              <span>🎉 Cashed out <b>{lastSettled.payout} pts</b> — series of {lastSettled.result?.series ?? 0} at {mult(lastSettled.result?.multiplierCents ?? 0)}{lastSettled.result?.reason === "cap" ? " (maximum payout reached — auto cashed out)" : ""}.{" "}
                <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" style={{ color: "#4ade80", fontWeight: 800 }}>Share on WhatsApp</a></span>
            ) : (
              <span>💥 Busted — the flip landed {lastSettled.result?.flips?.[lastSettled.result.flips.length - 1]?.side} against your call. Stake lost.</span>
            )}
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
          <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
          <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
        </div>
        <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginTop: 8, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
          <span>⚡ Instant Bet</span>
          <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
        </button>
      </div>

      {/* ----- seeds panel ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>🔐 Seeds — provably fair</h3>
        <p style={{ color: "#a8a29e", fontSize: 12.5, margin: "0 0 12px", lineHeight: 1.55 }}>The server seed stays secret while active — only its hash is shown. Rotate to reveal it and verify past series.</p>
        <div style={{ display: "grid", gap: 8, fontSize: 12.5, wordBreak: "break-all" }}>
          <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 12px" }}><b>Active server seed hash</b><br /><code style={{ color: "#d6d3d1" }}>{seeds?.serverSeedHash ?? "…"}</code></div>
          <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 12px" }}><b>Next nonce</b><br /><span style={{ color: "#d6d3d1" }}>{seeds?.nextNonce ?? "…"}</span></div>
          {seeds?.lastRevealed?.serverSeed && (
            <div style={{ background: "#0c0a09", borderRadius: 10, padding: "9px 12px" }}><b>Last revealed server seed</b> ({seeds.lastRevealed.bets} bets)<br /><code style={{ color: "#d6d3d1" }}>{seeds.lastRevealed.serverSeed}</code></div>
          )}
        </div>
        <label style={{ display: "block", color: "#a8a29e", fontSize: 12.5, fontWeight: 800, margin: "14px 0 6px" }}>CLIENT SEED</label>
        <div style={{ display: "flex", gap: 8 }}>
          <input value={clientSeedInput} onChange={(e) => setClientSeedInput(e.target.value)} aria-label="Client seed" maxLength={64}
            style={{ flex: 1, minWidth: 0, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontSize: 14, fontWeight: 700 }} />
          <button type="button" onClick={() => void saveClientSeed()} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: "0 16px", fontWeight: 900, cursor: "pointer" }}>Save</button>
        </div>
        <button type="button" onClick={() => void rotateSeeds()} disabled={!!live} style={{ width: "100%", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: live ? "not-allowed" : "pointer", marginTop: 10, opacity: live ? 0.5 : 1 }}>
          ↻ Rotate seeds{live ? " (finish your series first)" : ""}
        </button>
        {seedMsg && <div style={{ color: "#d6d3d1", fontSize: 13, marginTop: 10 }}>{seedMsg}</div>}
        <button type="button" onClick={() => setSeedOpen(true)} style={{ width: "100%", background: "rgba(34,197,94,0.12)", color: "#86efac", border: "1px solid rgba(34,197,94,0.4)", borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 10 }}>
          🌱 Seed Setting
        </button>
      </div>
      <SeedSettingSheet token={token} game="coin_flip" gameLabel="Coin Flip" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadAll(); }} />

      {/* Mid ads (Emmanuel, 3 Dec 2026): 3 units ABOVE My bets — the page
          totals 14 ads at all times (2 top + 3 here + 3 shell mid + 6
          bottom). Mounted at this seam only, never inside gameplay. */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>My bets</h3>
        <p style={{ color: "#a8a29e", fontSize: 12.5, margin: "0 0 12px" }}>Your last 20 bets — your full bet history is in your Profile.</p>
        {history.length === 0 && <div style={{ color: "#a8a29e", fontSize: 13.5 }}>No Coin Flip bets yet — your finished series will appear here.</div>}
        {/* BC.Game history design (Emmanuel, 30 Nov 2026): header
            Game | Multiplier | Profit over spacious rounded cards —
            icon + name left, multiplier centred, profit right (wins
            green with +, losses plain with −). Stake / flips / time /
            verify live in the tap-to-expand detail, not on the face.
            Recent-20 window with EXACTLY 15 rows visible: each collapsed
            card face is a FIXED 68px by construction at every width, so
            the box is exact on phone and desktop alike:
            15 x 68px + 14 gaps x 8px = 1132px. Rows 16-20 scroll inside. */}
        <div aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", padding: "0 14px", marginBottom: 8, color: "#a8a29e", fontSize: 12, fontWeight: 800, textTransform: "uppercase", letterSpacing: 0.4 }}>
          <span>Game</span>
          <span style={{ textAlign: "center" }}>Multiplier</span>
          <span style={{ textAlign: "right" }}>Profit</span>
        </div>
        <div style={{ display: "grid", gap: 8, maxHeight: 1132, overflowY: "auto", overscrollBehavior: "contain", paddingRight: 4 }}>
          {history.slice(0, 20).map((b) => {
            const profit = b.state === "cashed_out" ? b.payout - b.stake : -b.stake;
            const open = expandedBet === b.id;
            return (
              <div key={b.id} data-bet-row style={{ background: "#0c0a09", borderRadius: 14, overflow: "hidden" }}>
                <button type="button" onClick={() => setExpandedBet(open ? null : b.id)} aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} bet details`}
                  style={{ all: "unset", boxSizing: "border-box", cursor: "pointer", display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", width: "100%", height: 68, padding: "0 14px" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                    <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: "50%", background: "radial-gradient(circle at 35% 30%, #fef08a, #eab308 70%)", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 19, flexShrink: 0, border: "2px solid rgba(0,0,0,.25)" }}>🪙</span>
                    <span style={{ fontWeight: 800, fontSize: 15, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>Coin Flip</span>
                  </span>
                  <span style={{ fontWeight: 900, fontSize: 16, color: "#facc15", textAlign: "center", whiteSpace: "nowrap" }}>{mult(b.result?.multiplierCents ?? 0)}</span>
                  <span style={{ fontWeight: 900, fontSize: 15, textAlign: "right", whiteSpace: "nowrap", color: profit > 0 ? "#4ade80" : "#d6d3d1" }}>
                    {profit > 0 ? `+${profit.toLocaleString()}` : profit < 0 ? `−${Math.abs(profit).toLocaleString()}` : "0"} pts <span aria-hidden="true" style={{ color: "#a8a29e", fontSize: 11 }}>{open ? "▾" : "▸"}</span>
                  </span>
                </button>
                {open && (
                  <div style={{ padding: "0 14px 14px", fontSize: 13, color: "#d6d3d1", display: "grid", gap: 5 }}>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a8a29e" }}>Stake</span><b>{b.stake.toLocaleString()} pts</b></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a8a29e" }}>Series</span><b>{b.result?.series ?? 0} win{(b.result?.series ?? 0) === 1 ? "" : "s"}</b></div>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}><span style={{ color: "#a8a29e" }}>Flips</span><b style={{ textAlign: "right" }}>{(b.result?.flips ?? []).map((f) => `${f.side === "heads" ? "H" : "T"}${f.correct ? "" : "✗"}`).join(" · ") || "—"}</b></div>
                    {b.state === "cashed_out" && <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a8a29e" }}>Paid out</span><b>{b.payout.toLocaleString()} pts{b.result?.reason === "cap" ? " (maximum)" : ""}</b></div>}
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a8a29e" }}>Time</span><b>{new Date(b.createdAt).toLocaleString()}</b></div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}><span style={{ color: "#a8a29e" }}>Nonce</span><b>{b.nonce ?? "—"}</b></div>
                    <button type="button" onClick={() => void verifyBet(b)} style={{ background: "none", border: 0, color: "#fb923c", fontWeight: 800, cursor: "pointer", padding: "4px 0 0", fontSize: 12.5, textAlign: "left" }}>Verify fairness</button>
                    {verifyOut[b.id] && <div style={{ color: "#d6d3d1", fontSize: 12.5 }}>{verifyOut[b.id]}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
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
                      Coin Flip is a series game. Stake points, then call heads or tails. Every correct call extends your series and doubles your multiplier (×0.97 for the house edge): 1 win pays 1.94×, 2 pay 3.88×, 3 pay 7.76×, 4 pay 15.52×. Cash out after any correct call and collect stake × multiplier — one wrong call ends the series and the stake is lost. There is no auto mode: every flip is your call.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent limits={limits} />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts. If a correct flip would take your payout to the maximum, the series cashes out automatically at the maximum — riding longer can never pay more.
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half stake · S = double stake · Space = cash out during a series, otherwise flip with your last call. Works when you are not typing in a field. Off by default.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: flips settle the moment the server answers — no coin animation, just a pulse while the bet is in flight. Off: the coin flip animation plays as usual. The result itself is decided on the server either way.</p>
              </div>
            </div>
            <div style={{ color: "#a8a29e", fontSize: 12, fontWeight: 800, margin: "16px 0 8px" }}>MORE</div>
            <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", background: "#0c0a09", borderRadius: 12, padding: "14px", fontWeight: 800, color: "#fafaf9", textDecoration: "none" }}>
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
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Coin Flip · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Coin Flip bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
