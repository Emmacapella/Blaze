"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { setSfxEnabled, sfx } from "@/lib/sfx";
import SeedSettingSheet from "@/components/wager/SeedSetting";
import AdSlot from "@/components/AdSlot";
// Display-only copies of the public Tower formulas (the server engine in
// src/lib/wager/tower.ts is the authority and imports node:crypto via
// fair.ts, so it must never be imported from a client component).
type TowerDifficulty = "easy" | "medium" | "hard" | "extreme" | "nightmare";
const TOWER_DIFFICULTIES: Record<TowerDifficulty, { tiles: number; traps: number; safe: number; label: string; emoji: string }> = {
  easy: { tiles: 4, traps: 1, safe: 3, label: "Easy", emoji: "🍎" },
  medium: { tiles: 3, traps: 1, safe: 2, label: "Medium", emoji: "🍉" },
  hard: { tiles: 2, traps: 1, safe: 1, label: "Hard", emoji: "🍌" },
  extreme: { tiles: 3, traps: 2, safe: 1, label: "Extreme", emoji: "🥭" },
  nightmare: { tiles: 4, traps: 3, safe: 1, label: "Nightmare", emoji: "🥝" },
};
function multiplierCents(k: number, diff: TowerDifficulty): number {
  if (!Number.isInteger(k) || k <= 0) return 100;
  const sp = TOWER_DIFFICULTIES[diff];
  return Math.floor(97 * (sp.tiles / sp.safe) ** k);
}
function ladderCents(diff: TowerDifficulty): number[] {
  return Array.from({ length: 9 }, (_, i) => multiplierCents(i + 1, diff));
}

// Tower Legend screen — DISPLAY ONLY: every floor's traps are derived on
// the server from the bet's stored seed + nonce + floor. The client sends
// only a stake, a difficulty and tile picks; it never computes an outcome
// (the Verify code below only recomputes REVEALED, settled boards).

type Pick = { floor: number; tile: number; traps: number[]; correct: boolean };
type TowerLive = { difficulty: TowerDifficulty; tiles: number; trapsPerFloor: number; cleared: number; multiplierCents: number; cashoutPoints: number; picks: Pick[] };
type BetResult = { difficulty?: TowerDifficulty; cleared?: number; multiplierCents?: number; picks?: Pick[]; board?: number[][]; cashedOut?: boolean; reason?: string } | null;
type Bet = {
  id: string; game: string; stake: number; payout: number;
  state: "placed" | "settled" | "cashed_out" | "busted";
  nonce: number | null; clientSeed: string | null; serverSeedHash: string;
  revealedServerSeed: string | null;
  params: { difficulty?: TowerDifficulty };
  result: BetResult; tower: TowerLive | null;
  createdAt: string; settledAt: string | null;
};
type Seeds = {
  serverSeedHash: string; clientSeed: string; nextNonce: number;
  lastRevealed: { serverSeed: string | null; serverSeedHash: string; clientSeed: string; bets: number } | null;
};

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");
const mult = (cents: number) => `${(cents / 100).toFixed(2)}×`;
// Emmanuel's ruling (7 Dec 2026): the moment a climb takes the cash-out value
// to the cap, the bet auto-settles at exactly the maximum payout and the
// settled result shows "Max win" — the raw ladder multiplier is never shown
// for a cap bet, because stake x multiplier would exceed what was paid.
const isMaxWin = (b: Bet, cap: number) => b.state === "cashed_out" && b.payout >= cap;
const QUICK = [10, 50, 100, 500];
const DIFFS = Object.keys(TOWER_DIFFICULTIES) as TowerDifficulty[];

// ----- in-browser verification (decides nothing; recomputes REVEALED seeds) -----
const hexOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function trapsFromSeed(serverSeed: string, clientSeed: string, nonce: number, floor: number, diff: TowerDifficulty): Promise<number[]> {
  const spec = TOWER_DIFFICULTIES[diff];
  const out: number[] = [];
  let round = 0;
  while (out.length < spec.traps) {
    const msg = round === 0 ? `${clientSeed}:${nonce}:${floor}` : `${clientSeed}:${nonce}:${floor}:${round}`;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(serverSeed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg));
    const digest = hexOf(sig);
    for (let i = 0; i + 8 <= 64 && out.length < spec.traps; i += 8) {
      const u = parseInt(digest.slice(i, i + 8), 16) / 2 ** 32;
      const tile = Math.floor(u * spec.tiles);
      if (!out.includes(tile)) out.push(tile);
    }
    round += 1;
  }
  return out;
}

function FairnessContent({ limits }: { limits: { minStake: number; maxStake: number; maxPayout: number } }) {
  return (
    <div style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, marginTop: 12, display: "grid", gap: 12 }}>
      <p style={{ margin: 0 }}>
        Every floor&apos;s traps are decided <b style={{ color: "#fafaf9" }}>before you pick</b>, from a server seed
        whose SHA-256 hash is shown in the Seeds panel before you bet. Only the current floor&apos;s traps stay
        hidden while you climb — past floors are revealed by play, future floors are never sent to your browser
        before the bet settles, and the settled board is published in My bets so anyone can recompute it.
      </p>
      <div>
        <b style={{ color: "#fafaf9" }}>How it works</b>
        <ol style={{ margin: "6px 0 0", paddingLeft: 20, display: "grid", gap: 6 }}>
          <li>For floor f (counting from 0 at the bottom): digest = HMAC-SHA256(server seed, client seed + &quot;:&quot; + nonce + &quot;:&quot; + f).</li>
          <li>Traps are drawn from successive 8-hex slices of the digest: u = slice ÷ 2<sup>32</sup>, tile = floor(u × tiles in the row), skipping duplicates, until the floor&apos;s trap count is reached.</li>
          <li>After k cleared floors your multiplier is 0.97 × (tiles ÷ safe)<sup>k</sup>, computed fresh from k and floored to cents. The 0.97 is the house edge: reaching floor k has probability (safe ÷ tiles)<sup>k</sup>, so cashing at any floor returns exactly 97% in expectation before cent-flooring.</li>
          <li>Cashing out pays floor(stake × multiplier), never more than the {limits.maxPayout.toLocaleString()} pts maximum, and clearing the top floor or reaching the maximum cashes out automatically.</li>
          <li>Rotate your seeds to reveal the old server seed, then use Verify in My bets: SHA-256(revealed seed) must equal the hash shown before, and every floor&apos;s trap grid must recompute exactly.</li>
        </ol>
      </div>
      <div style={{ background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 12.5, wordBreak: "break-all", display: "grid", gap: 4 }}>
        <b style={{ color: "#fafaf9", fontSize: 13 }}>Worked example — floor 0 traps</b>
        <div>Server seed (revealed): <code>blaze-doc-example-server-seed</code> — SHA-256 <code>d43f1b2ac5034a8bd3d09a8108dadd1af5dbcb8580f7bfbca7cfa929dbf38dd5</code></div>
        <div>Client seed: <code>blaze-doc-example-client</code> · Nonce: <code>7</code> · Floor: <code>0</code></div>
        <div>HMAC(seed, &quot;blaze-doc-example-client:7:0&quot;) = <code>4239c9aeec63a28b623eaf2a037c72e66d01c6dd1a463a39059e6578d264ba77</code></div>
        <div>Slice 0 <code>4239c9ae</code> = 1,111,083,438 → u = 0.258694… → Easy (4 tiles): floor(u×4) = <b style={{ color: "#fafaf9" }}>trap tile 1</b>. Medium trap = 0, Hard trap = 0.</div>
        <div>Slice 1 <code>ec63a28b</code> → u = 0.923395… → Extreme (3 tiles, 2 traps): traps <b style={{ color: "#fafaf9" }}>[0, 2]</b>. Slices 2–3 give Nightmare (4 tiles, 3 traps): <b style={{ color: "#fafaf9" }}>[1, 3, 0]</b>.</div>
        <div>Easy floor 1 pays floor(97 × 4/3) = 129 cents = <b style={{ color: "#fafaf9" }}>1.29×</b>; Nightmare floor 1 pays <b style={{ color: "#fafaf9" }}>3.88×</b>.</div>
      </div>
      <p style={{ margin: 0 }}>
        <b style={{ color: "#fafaf9" }}>Can the platform move a trap?</b> No. Changing the seed after its hash is
        published would break the SHA-256 check, and each floor follows from the seed by the public formula above.
      </p>
    </div>
  );
}

function BoardGrid({ diff, board, picks, highlight }: { diff: TowerDifficulty; board: number[][]; picks: Pick[]; highlight?: boolean }) {
  const spec = TOWER_DIFFICULTIES[diff];
  const pickByFloor = new Map(picks.map((p) => [p.floor, p]));
  return (
    <div style={{ display: "grid", gap: 4, marginTop: 8 }}>
      {Array.from({ length: 9 }, (_, i) => 8 - i).map((f) => (
        <div key={f} style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <span style={{ width: 26, color: "#a8a29e", fontSize: 11, fontWeight: 800 }}>F{f + 1}</span>
          {Array.from({ length: spec.tiles }, (_, t) => {
            const isTrap = board[f]?.includes(t);
            const isPick = pickByFloor.get(f)?.tile === t;
            return (
              <span key={t} style={{ flex: 1, textAlign: "center", borderRadius: 7, padding: "5px 0", fontSize: 12, fontWeight: 900,
                background: isTrap ? "#7f1d1d" : "#14532d", color: isTrap ? "#fecaca" : "#bbf7d0",
                outline: isPick ? "2px solid #facc15" : "none", opacity: highlight === false ? 0.9 : 1 }}>
                {isTrap ? "💣" : "✓"}{isPick ? "•" : ""}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export default function TowerGame({ onBalance }: { onBalance: (n: number) => void }) {
  const [token, setToken] = useState<string | null>(null);
  const [bet, setBet] = useState<Bet | null>(null);
  const [history, setHistory] = useState<Bet[]>([]);
  const [seeds, setSeeds] = useState<Seeds | null>(null);
  const [limits, setLimits] = useState({ minStake: 10, maxStake: 1000, maxPayout: 10000 });
  const [stake, setStake] = useState("50");
  const [difficulty, setDifficulty] = useState<TowerDifficulty>("easy");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState(false);
  const [seedOpen, setSeedOpen] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsSince, setStatsSince] = useState(() => Date.now());
  const [sfxOn, setSfxOn] = useState(() => { try { return localStorage.getItem("blaze-sfx") !== "off"; } catch { return true; } });
  const [hotkeysOn, setHotkeysOn] = useState(() => { try { return localStorage.getItem("blaze-hotkeys") === "on"; } catch { return false; } });
  // Instant Bet (Emmanuel, 2 Dec spec): shared blaze-instant key (same as Limbo).
  // ON skips ONLY the client pick-reveal hold — each step settles the moment the
  // server answers; outcomes are always server-computed.
  const [instantOn, setInstantOn] = useState(() => { try { return localStorage.getItem("blaze-instant") === "on"; } catch { return false; } });
  const [clientSeedInput, setClientSeedInput] = useState("");
  const [seedMsg, setSeedMsg] = useState("");
  const [verifyOut, setVerifyOut] = useState<Record<string, string>>({});
  const [detailId, setDetailId] = useState<string | null>(null);
  // Auto
  const [mode, setMode] = useState<"manual" | "auto">("manual");
  const [pattern, setPattern] = useState<(number | null)[]>(Array(9).fill(null));
  const [patternOpen, setPatternOpen] = useState(false);
  const [autoCount, setAutoCount] = useState("10");
  const [onWin, setOnWin] = useState<"reset" | "increase">("reset");
  const [onWinPct, setOnWinPct] = useState("0");
  const [onLoss, setOnLoss] = useState<"reset" | "increase">("reset");
  const [onLossPct, setOnLossPct] = useState("0");
  const [stopWin, setStopWin] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [autoStatus, setAutoStatus] = useState("");
  const autoStop = useRef(false);
  const [autoRunning, setAutoRunning] = useState(false);
  const idem = useRef<string | null>(null);

  useEffect(() => { setToken(localStorage.getItem("blaze_token")); }, []);
  useEffect(() => { setSfxEnabled(sfxOn); try { localStorage.setItem("blaze-sfx", sfxOn ? "on" : "off"); } catch { /* noop */ } }, [sfxOn]);
  useEffect(() => { try { localStorage.setItem("blaze-hotkeys", hotkeysOn ? "on" : "off"); } catch { /* noop */ } }, [hotkeysOn]);
  useEffect(() => { try { localStorage.setItem("blaze-instant", instantOn ? "on" : "off"); } catch { /* noop */ } }, [instantOn]);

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
      setHistory((h) => [b, ...h.filter((x) => x.id !== b.id)].slice(0, 20));
      if (b.state === "cashed_out") sfx.cashout();
      if (b.state === "busted") sfx.crash();
    }
  }, [onBalance]);

  const loadAll = useCallback(async () => {
    const { res, data } = await api("/api/wager/history?game=tower_legend");
    if (res.ok) {
      const bets = (data.bets as Bet[]) ?? [];
      setHistory(bets.filter((b) => b.state !== "placed").slice(0, 20));
      const active = bets.find((b) => b.state === "placed") ?? null;
      if (active) { setBet(active); if (active.tower) setDifficulty(active.tower.difficulty); }
      if (typeof data.balance === "number") onBalance(data.balance);
      if (data.limits) setLimits(data.limits);
    }
    const s = await api("/api/wager/seeds");
    if (s.res.ok) { setSeeds(s.data as Seeds); setClientSeedInput((s.data as Seeds).clientSeed); }
  }, [api, onBalance]);

  useEffect(() => { if (token) void loadAll(); }, [token, loadAll]);

  async function placeBet(stakeNum: number, diff: TowerDifficulty): Promise<Bet | null> {
    if (!idem.current) idem.current = newKey();
    const { res, data } = await api("/api/wager/bet", { method: "POST", body: JSON.stringify({ game: "tower_legend", stake: stakeNum, idempotencyKey: idem.current, params: { difficulty: diff } }) });
    if (!res.ok) { setError(data.error ?? "Could not place the bet"); if (data.bet) applyBet(data.bet as Bet, data.balance); return null; }
    idem.current = null;
    applyBet(data.bet as Bet, data.balance);
    return data.bet as Bet;
  }

  async function startManual() {
    if (busy || bet) return;
    const stakeNum = Number(stake);
    if (!Number.isInteger(stakeNum) || stakeNum < limits.minStake || stakeNum > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts`); return; }
    setBusy(true); setError("");
    await placeBet(stakeNum, difficulty);
    setBusy(false);
  }

  async function doStep(tile: number, target?: Bet): Promise<Bet | null> {
    const b = target ?? bet;
    if (!b) return null;
    const { res, data } = await api("/api/wager/step", { method: "POST", body: JSON.stringify({ betId: b.id, params: { tile } }) });
    if (!res.ok) { setError(data.error ?? "Could not pick that tile"); return null; }
    applyBet(data.bet as Bet, data.balance);
    if ((data.bet as Bet).state === "placed") sfx.flip();
    // Normal mode: brief pick-reveal hold before controls unlock (the pick
    // animation). Instant ON skips it entirely — the step is done the moment
    // the server answer lands, so instant steps run at network speed only.
    if (!instantOn) await new Promise((r) => setTimeout(r, 320));
    return data.bet as Bet;
  }

  async function step(tile: number) {
    if (busy || !bet) return;
    setBusy(true); setError("");
    await doStep(tile);
    setBusy(false);
  }

  async function doCashout(target?: Bet): Promise<Bet | null> {
    const b = target ?? bet;
    if (!b) return null;
    const { res, data } = await api("/api/wager/cashout", { method: "POST", body: JSON.stringify({ betId: b.id }) });
    if (!res.ok) { setError(data.error ?? "Could not cash out"); return null; }
    applyBet(data.bet as Bet, data.balance);
    return data.bet as Bet;
  }

  async function cashOut() {
    if (busy || !bet) return;
    setBusy(true); setError("");
    await doCashout();
    setBusy(false);
  }

  function pickRandom() {
    const live = bet?.tower;
    if (!live) return;
    void step(Math.floor(Math.random() * live.tiles));
  }

  // ----- Auto: client-orchestrated, pattern steps then cash out -----
  async function runAuto() {
    if (autoRunning || bet) return;
    const base = Number(stake);
    if (!Number.isInteger(base) || base < limits.minStake || base > limits.maxStake) { setError(`Stake must be a whole number between ${limits.minStake} and ${limits.maxStake} pts`); return; }
    if (!pattern.some((x) => x !== null)) { setError("Build a pattern first — pick at least one tile per floor in Preview."); return; }
    const total = autoCount === "inf" ? Infinity : Math.max(1, parseInt(autoCount, 10) || 0);
    autoStop.current = false; setAutoRunning(true); setError("");
    let cur = base; let placedCount = 0; let profit = 0;
    while (placedCount < total && !autoStop.current) {
      setAutoStatus(`Auto: placing bet ${placedCount + 1}${total === Infinity ? "" : ` of ${total}`} · stake ${cur} · session P/L ${profit >= 0 ? "+" : ""}${profit}`);
      let b = await placeBet(cur, difficulty);
      if (!b) break;
      placedCount += 1;
      // Step through the pattern in floor order; stop at a missing floor.
      while (b && b.state === "placed" && !autoStop.current) {
        const cleared = b.tower?.cleared ?? 0;
        const tile = pattern[cleared];
        if (tile === null || tile === undefined) break;
        b = await doStep(tile, b);
      }
      if (b && b.state === "placed") b = await doCashout(b);
      if (!b) break;
      const delta = b.payout - b.stake;
      profit += delta;
      const sw = Number(stopWin); if (stopWin !== "" && Number.isFinite(sw) && profit >= sw) { setAutoStatus(`Auto stopped — stop-on-win reached (${profit >= 0 ? "+" : ""}${profit} pts).`); break; }
      const sl = Number(stopLoss); if (stopLoss !== "" && Number.isFinite(sl) && -profit >= sl) { setAutoStatus(`Auto stopped — stop-on-loss reached (${profit} pts).`); break; }
      if (b.state === "cashed_out") cur = onWin === "increase" ? Math.min(limits.maxStake, Math.floor(cur * (1 + (Number(onWinPct) || 0) / 100))) : base;
      else cur = onLoss === "increase" ? Math.min(limits.maxStake, Math.floor(cur * (1 + (Number(onLossPct) || 0) / 100))) : base;
      if (cur < limits.minStake) break;
    }
    if (autoStop.current) setAutoStatus((s) => s || "Auto stopped.");
    else setAutoStatus((s) => (s.startsWith("Auto stopped") ? s : `Auto finished — ${placedCount} bet(s), session P/L ${profit >= 0 ? "+" : ""}${profit} pts.`));
    setAutoRunning(false);
  }

  useEffect(() => {
    if (!hotkeysOn) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "KeyA") setStake((s) => String(Math.max(limits.minStake, Math.floor((Number(s) || 0) / 2))));
      else if (e.code === "KeyS") setStake((s) => String(Math.min(limits.maxStake, (Number(s) || 0) * 2)));
      else if (e.code === "KeyP") { if (bet) pickRandom(); }
      else if (e.code === "Space") { e.preventDefault(); if (bet?.tower && bet.tower.cleared >= 1) void cashOut(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeysOn, bet, busy, limits]);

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
    const diff = b.result?.difficulty ?? b.params.difficulty;
    if (!b.revealedServerSeed || b.clientSeed == null || b.nonce == null || !b.result?.board || !diff) {
      setVerifyOut((v) => ({ ...v, [b.id]: "Rotate your seeds first — verification needs the revealed server seed, and a settled board." }));
      return;
    }
    let ok = true;
    for (let f = 0; f < 9; f++) {
      const traps = await trapsFromSeed(b.revealedServerSeed, b.clientSeed, b.nonce, f, diff);
      const want = [...(b.result.board[f] ?? [])].sort().join(",");
      if (traps.sort().join(",") !== want) { ok = false; break; }
    }
    const mc = b.result.cleared ? multiplierCents(b.result.cleared, diff) : 100;
    if (ok && b.result.multiplierCents && b.result.multiplierCents !== mc && b.result.reason !== "manual") ok = mc === b.result.multiplierCents;
    setVerifyOut((v) => ({ ...v, [b.id]: ok ? "✓ Verified — the full trap grid recomputes exactly from the revealed seed." : "✗ Mismatch — a floor does not recompute. Please contact support." }));
  }

  const live = bet?.tower ?? null;
  const activeDiff = live?.difficulty ?? difficulty;
  const spec = TOWER_DIFFICULTIES[activeDiff];
  const ladder = ladderCents(activeDiff);
  const sessionBets = history.filter((b) => Date.parse(b.createdAt) >= statsSince);
  const liveStats = {
    profit: sessionBets.reduce((a, b) => a + (b.payout - b.stake), 0),
    wagered: sessionBets.reduce((a, b) => a + b.stake, 0),
    wins: sessionBets.filter((b) => b.state === "cashed_out").length,
    losses: sessionBets.filter((b) => b.state === "busted").length,
  };
  const lastSettled = history[0] ?? null;
  const detailBet = history.find((b) => b.id === detailId) ?? null;
  const shareText = lastSettled && lastSettled.state === "cashed_out"
    ? `I just climbed ${lastSettled.result?.cleared ?? 0} floors on Tower Legend on Blaze and cashed out ${lastSettled.payout} pts at ${mult(lastSettled.result?.multiplierCents ?? 0)}! Every floor is provably fair. Play: https://blaze-tau.vercel.app/games/tower-legend`
    : "I'm playing Tower Legend on Blaze — climb 9 floors, dodge the traps, cash out whenever you dare. Every floor is provably fair. Play: https://blaze-tau.vercel.app/games/tower-legend";

  if (!token) {
    return (
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 28, marginTop: 20, textAlign: "center" }}>
        <div style={{ fontSize: 40 }} aria-hidden="true">🗼</div>
        <h2 style={{ margin: "10px 0 6px", fontSize: 22 }}>Sign in to play Tower Legend</h2>
        <p style={{ color: "#d6d3d1", lineHeight: 1.6, margin: "0 auto 18px", maxWidth: 440 }}>
          Climb a 9-floor tower, one tile at a time. Every safe pick raises your multiplier — one trap ends the climb. Cash out whenever you dare.
        </p>
        <a href="/account" style={{ background: "#f97316", color: "#1c0a00", fontWeight: 900, padding: "12px 26px", borderRadius: 11, textDecoration: "none", display: "inline-block" }}>Sign in</a>
        <div style={{ textAlign: "left", marginTop: 10 }}><FairnessContent limits={limits} /></div>
      </div>
    );
  }

  const pickByFloor = new Map((live?.picks ?? []).map((p) => [p.floor, p]));

  return (
    <div style={{ marginTop: 20 }}>
      {/* ----- result chips (stage top) ----- */}
      {history.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }} aria-label="Recent results">
          {history.slice(0, 10).map((b) => (
            <button key={b.id} type="button" onClick={() => setDetailId(detailId === b.id ? null : b.id)}
              style={{ border: 0, borderRadius: 999, padding: "6px 12px", fontWeight: 900, fontSize: 12.5, cursor: "pointer",
                background: b.state === "cashed_out" ? "#14532d" : "#7f1d1d", color: b.state === "cashed_out" ? "#bbf7d0" : "#fecaca" }}>
              {isMaxWin(b, limits.maxPayout) ? "🏆 Max win" : b.state === "cashed_out" ? mult(b.result?.multiplierCents ?? 0) : "💣 Bust"}
            </button>
          ))}
        </div>
      )}
      {detailBet?.result?.board && (
        <div style={{ background: "#1c1917", border: "1px solid #44403c", borderRadius: 14, padding: 14, marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <b>Bet detail — {TOWER_DIFFICULTIES[detailBet.result.difficulty ?? "easy"].label}</b>
            <span style={{ color: "#a8a29e", fontSize: 12.5 }}>{detailBet.stake} pts · {detailBet.state === "cashed_out" ? `+${detailBet.payout} pts` : "busted"}{isMaxWin(detailBet, limits.maxPayout) ? " · 🏆 Max win" : ""}</span>
          </div>
          <BoardGrid diff={detailBet.result.difficulty ?? "easy"} board={detailBet.result.board} picks={detailBet.result.picks ?? []} />
          <button type="button" onClick={() => void verifyBet(detailBet)} style={{ background: "none", border: 0, color: "#fb923c", fontWeight: 800, cursor: "pointer", padding: "8px 0 0", fontSize: 12.5 }}>Verify fairness</button>
          {verifyOut[detailBet.id] && <div style={{ color: "#d6d3d1", fontSize: 12.5, marginTop: 2 }}>{verifyOut[detailBet.id]}</div>}
        </div>
      )}

      {/* ----- stage: the tower ----- */}
      <style>{`@keyframes towerinstpulse{0%,100%{opacity:1}50%{opacity:.45}} .tower-inst-pulse{animation:towerinstpulse .45s ease-in-out infinite}`}</style>
      <div className={instantOn && busy ? "tower-inst-pulse" : undefined} style={{ borderRadius: 18, border: "1px solid #292524", background: "linear-gradient(180deg,#0b1026 0%,#1e1b4b 60%,#1c1917 100%)", padding: "18px 14px" }}>
        <div style={{ display: "grid", gap: 6 }}>
          {Array.from({ length: 9 }, (_, i) => 8 - i).map((f) => {
            const isActive = !!live && live.cleared === f;
            const pick = pickByFloor.get(f);
            const clearedFloor = !!pick?.correct;
            return (
              <div key={f} style={{ display: "flex", gap: 6, alignItems: "stretch", opacity: live && f > live.cleared ? 0.55 : 1 }}>
                <div style={{ width: 64, display: "flex", flexDirection: "column", justifyContent: "center", textAlign: "right", paddingRight: 4 }}>
                  <span style={{ color: "#a8a29e", fontSize: 11, fontWeight: 800 }}>FLOOR {f + 1}</span>
                  <span style={{ color: "#facc15", fontSize: 12.5, fontWeight: 900 }}>{mult(ladder[f])}</span>
                </div>
                {Array.from({ length: spec.tiles }, (_, t) => {
                  const isPick = pick?.tile === t;
                  const isTrap = clearedFloor && pick.traps.includes(t);
                  const bg = isPick && clearedFloor ? "#22c55e" : isTrap ? "#7f1d1d" : isActive ? "#312e81" : clearedFloor ? "#292524" : "#1c1917";
                  return (
                    <button key={t} type="button" disabled={!isActive || busy || autoRunning}
                      onClick={() => void step(t)}
                      aria-label={`Floor ${f + 1} tile ${t + 1}`}
                      style={{ flex: 1, border: isActive ? "2px solid #818cf8" : "1px solid #44403c", borderRadius: 10, padding: "11px 0", fontSize: 16, fontWeight: 900,
                        background: bg, color: "#fafaf9", cursor: isActive && !busy ? "pointer" : "default" }}>
                      {isPick && clearedFloor ? "✓" : isTrap ? "💣" : isActive ? spec.emoji : clearedFloor ? "·" : "?"}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div style={{ textAlign: "center", color: "#d6d3d1", fontSize: 13, fontWeight: 700, marginTop: 12 }}>
          {!live ? `Pick a difficulty and bet to start climbing — ${spec.traps} trap${spec.traps > 1 ? "s" : ""} hidden in every row of ${spec.tiles}.`
            : live.cleared === 0 ? "Floor 1 is lit — pick a tile."
            : `You cleared ${live.cleared} floor${live.cleared > 1 ? "s" : ""} at ${mult(live.multiplierCents)} — cash out ${live.cashoutPoints} pts or climb on.`}
        </div>
        {live && (
          <button type="button" disabled={busy || autoRunning} onClick={pickRandom}
            style={{ display: "block", margin: "12px auto 0", background: "#facc15", color: "#1c0a00", border: 0, borderRadius: 999, padding: "9px 18px", fontWeight: 900, cursor: "pointer" }}>
            🪄 Pick a Randomly
          </button>
        )}
      </div>

      {/* ----- bet panel ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
          {(["manual", "auto"] as const).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)} disabled={!!live || autoRunning}
              style={{ flex: 1, border: 0, borderRadius: 10, padding: 10, fontWeight: 900, cursor: "pointer", textTransform: "capitalize",
                background: mode === m ? "#f97316" : "#292524", color: mode === m ? "#1c0a00" : "#d6d3d1" }}>{m}</button>
          ))}
        </div>

        <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box", background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: "11px 13px", marginBottom: 14, fontSize: 14.5, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
          <span>⚡ Instant Bet</span>
          <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
        </button>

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
            <label style={{ display: "block", color: "#a8a29e", fontSize: 12.5, fontWeight: 800, margin: "14px 0 6px" }}>DIFFICULTY</label>
            <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as TowerDifficulty)} aria-label="Difficulty"
              style={{ width: "100%", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "12px", fontSize: 15, fontWeight: 800 }}>
              {DIFFS.map((d) => (
                <option key={d} value={d}>{TOWER_DIFFICULTIES[d].emoji} {TOWER_DIFFICULTIES[d].label} — {TOWER_DIFFICULTIES[d].tiles} tiles, {TOWER_DIFFICULTIES[d].traps} trap{TOWER_DIFFICULTIES[d].traps > 1 ? "s" : ""} · top {mult(ladderCents(d)[8])}</option>
              ))}
            </select>

            {mode === "manual" && (
              <button type="button" disabled={busy} onClick={() => void startManual()}
                style={{ width: "100%", background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 14, fontSize: 16, fontWeight: 900, cursor: busy ? "wait" : "pointer", marginTop: 16, opacity: busy ? 0.6 : 1 }}>
                Bet
              </button>
            )}

            {mode === "auto" && (
              <div style={{ marginTop: 14, display: "grid", gap: 10 }}>
                <button type="button" onClick={() => setPatternOpen(!patternOpen)} style={{ background: "#292524", color: "#fafaf9", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer" }}>
                  🗼 Preview pattern {pattern.some((x) => x !== null) ? `(${pattern.filter((x) => x !== null).length}/9 floors set)` : ""} {patternOpen ? "▾" : "›"}
                </button>
                {patternOpen && (
                  <div style={{ background: "#0c0a09", borderRadius: 12, padding: 12 }}>
                    <div style={{ display: "grid", gap: 4 }}>
                      {Array.from({ length: 9 }, (_, i) => 8 - i).map((f) => (
                        <div key={f} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          <span style={{ width: 26, color: "#a8a29e", fontSize: 11, fontWeight: 800 }}>F{f + 1}</span>
                          {Array.from({ length: spec.tiles }, (_, t) => (
                            <button key={t} type="button" onClick={() => setPattern((p) => p.map((x, idx) => (idx === f ? t : x)))}
                              style={{ flex: 1, border: 0, borderRadius: 7, padding: "7px 0", fontWeight: 900, cursor: "pointer",
                                background: pattern[f] === t ? "#f97316" : "#292524", color: pattern[f] === t ? "#1c0a00" : "#a8a29e" }}>{t + 1}</button>
                          ))}
                        </div>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                      <button type="button" onClick={() => setPattern(Array(9).fill(null))} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, padding: 9, fontWeight: 800, cursor: "pointer" }}>Clear</button>
                      <button type="button" onClick={() => setPattern(Array.from({ length: 9 }, () => Math.floor(Math.random() * spec.tiles)))} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 9, padding: 9, fontWeight: 800, cursor: "pointer" }}>Random</button>
                    </div>
                    <p style={{ color: "#a8a29e", fontSize: 12, margin: "10px 0 0", lineHeight: 1.5 }}>Auto climbs your pattern floor by floor, then cashes out at the first floor with no pattern tile (or the top).</p>
                  </div>
                )}
                <label style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800 }}>NUMBER OF BETS
                  <select value={autoCount} onChange={(e) => setAutoCount(e.target.value)} style={{ display: "block", width: "100%", marginTop: 6, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }}>
                    <option value="inf">∞</option><option value="10">10</option><option value="100">100</option>
                  </select>
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <label style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800 }}>ON WIN
                    <select value={onWin} onChange={(e) => setOnWin(e.target.value as "reset" | "increase")} style={{ display: "block", width: "100%", marginTop: 6, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }}>
                      <option value="reset">Reset</option><option value="increase">Increase by %</option>
                    </select>
                    {onWin === "increase" && <input value={onWinPct} onChange={(e) => setOnWinPct(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="On win increase percent" style={{ width: "100%", marginTop: 6, boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }} />}
                  </label>
                  <label style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800 }}>ON LOSS
                    <select value={onLoss} onChange={(e) => setOnLoss(e.target.value as "reset" | "increase")} style={{ display: "block", width: "100%", marginTop: 6, background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }}>
                      <option value="reset">Reset</option><option value="increase">Increase by %</option>
                    </select>
                    {onLoss === "increase" && <input value={onLossPct} onChange={(e) => setOnLossPct(e.target.value.replace(/[^0-9.]/g, ""))} aria-label="On loss increase percent" style={{ width: "100%", marginTop: 6, boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }} />}
                  </label>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <label style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800 }}>STOP ON WIN (profit pts)
                    <input value={stopWin} onChange={(e) => setStopWin(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Optional" style={{ display: "block", width: "100%", marginTop: 6, boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }} />
                  </label>
                  <label style={{ color: "#a8a29e", fontSize: 12.5, fontWeight: 800 }}>STOP ON LOSS (pts)
                    <input value={stopLoss} onChange={(e) => setStopLoss(e.target.value.replace(/[^0-9]/g, ""))} placeholder="Optional" style={{ display: "block", width: "100%", marginTop: 6, boxSizing: "border-box", background: "#0c0a09", border: "1px solid #44403c", borderRadius: 11, color: "#fafaf9", padding: "11px", fontWeight: 800 }} />
                  </label>
                </div>
                {!autoRunning
                  ? <button type="button" onClick={() => void runAuto()} style={{ width: "100%", background: "#22c55e", color: "#052e12", border: 0, borderRadius: 12, padding: 14, fontSize: 16, fontWeight: 900, cursor: "pointer" }}>Start Auto Bet</button>
                  : <button type="button" onClick={() => { autoStop.current = true; }} style={{ width: "100%", background: "#ef4444", color: "#fff", border: 0, borderRadius: 12, padding: 14, fontSize: 16, fontWeight: 900, cursor: "pointer" }}>Stop Auto Bet</button>}
                {autoStatus && <div style={{ color: "#d6d3d1", fontSize: 13 }}>{autoStatus}</div>}
              </div>
            )}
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
                <div style={{ color: "#a8a29e", fontSize: 11.5, fontWeight: 800 }}>NEXT FLOOR</div>
                <div style={{ fontWeight: 900, fontSize: 16 }}>{live.cleared < 9 ? mult(ladder[live.cleared]) : "—"}</div>
              </div>
            </div>
            <button type="button" disabled={busy || live.cleared < 1 || autoRunning} onClick={() => void cashOut()}
              style={{ width: "100%", background: live.cleared >= 1 ? "#22c55e" : "#44403c", color: live.cleared >= 1 ? "#052e12" : "#a8a29e", border: 0, borderRadius: 12, padding: 14, fontSize: 16, fontWeight: 900, cursor: live.cleared >= 1 && !busy ? "pointer" : "not-allowed", marginTop: 14, opacity: busy ? 0.6 : 1 }}>
              {live.cleared >= 1 ? `Cash out ${live.cashoutPoints} pts` : "Cash out (clear a floor first)"}
            </button>
          </>
        )}

        {error && <div role="alert" style={{ background: "#450a0a", border: "1px solid #7f1d1d", color: "#fecaca", borderRadius: 11, padding: "10px 12px", fontWeight: 700, fontSize: 13.5, marginTop: 14 }}>{error}</div>}

        {lastSettled && !live && (
          <div style={{ marginTop: 14, background: "#0c0a09", borderRadius: 12, padding: "12px 14px", fontSize: 14 }}>
            {lastSettled.state === "cashed_out" ? (
              <span>{isMaxWin(lastSettled, limits.maxPayout) ? (<>🏆 <b>Max win!</b> Cashed out <b>{lastSettled.payout} pts</b> — {lastSettled.result?.cleared ?? 0} floors cleared{lastSettled.result?.reason === "cap" ? ", auto cashed out" : ""} at the {limits.maxPayout.toLocaleString()} pts maximum.{" "}</>) : (<>🎉 Cashed out <b>{lastSettled.payout} pts</b> — {lastSettled.result?.cleared ?? 0} floors at {mult(lastSettled.result?.multiplierCents ?? 0)}{lastSettled.result?.reason === "top" ? " (top floor!)" : ""}.{" "}</>)}
                <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer" style={{ color: "#4ade80", fontWeight: 800 }}>Share on WhatsApp</a></span>
            ) : (
              <span>💣 Trap on floor {(lastSettled.result?.picks?.length ?? 1)} — the tower busts and the stake is lost. The full board is in My bets below.</span>
            )}
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
          <button type="button" onClick={() => setSheet(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>⚙️ Settings</button>
          <button type="button" onClick={() => setStatsOpen(true)} style={{ flex: 1, background: "#292524", color: "#fafaf9", border: 0, borderRadius: 12, padding: 13, fontSize: 15, fontWeight: 900, cursor: "pointer" }}>📊 Live Stats</button>
        </div>
      </div>

      {/* ----- seeds panel ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>🔐 Seeds — provably fair</h3>
        <p style={{ color: "#a8a29e", fontSize: 12.5, margin: "0 0 12px", lineHeight: 1.55 }}>The server seed stays secret while active — only its hash is shown. Rotate to reveal it and verify past towers.</p>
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
          ↻ Rotate seeds{live ? " (finish your climb first)" : ""}
        </button>
        {seedMsg && <div style={{ color: "#d6d3d1", fontSize: 13, marginTop: 10 }}>{seedMsg}</div>}
        <button type="button" onClick={() => setSeedOpen(true)} style={{ width: "100%", background: "#ea580c", color: "#fff", border: 0, borderRadius: 11, padding: 12, fontWeight: 900, cursor: "pointer", marginTop: 10 }}>
          🌱 Seed Setting
        </button>
      </div>
      <SeedSettingSheet token={token ?? ""} game="tower_legend" gameLabel="Tower Legend" open={seedOpen} onClose={() => setSeedOpen(false)} onRotated={() => { void loadAll(); }} />

      {/* ----- in-component mid ads: 3 units above My bets (Emmanuel, 3 Dec — every game page carries 14 ads at all times: 2 top + 3 here + 3 in the page shell + 6 bottom). Never inside the gameplay surface. ----- */}
      <AdSlot placement="mid" count={3} />

      {/* ----- my bets ----- */}
      <div style={{ background: "#1c1917", border: "1px solid #292524", borderRadius: 18, padding: 18, marginTop: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <h3 style={{ margin: "0 0 4px", fontSize: 16 }}>My bets</h3>
          <a href="/verify" style={{ color: "#4ade80", fontSize: 13, fontWeight: 800, textDecoration: "none", whiteSpace: "nowrap" }}>✓ Verify your bet</a>
        </div>
        <p style={{ color: "#a8a29e", fontSize: 12.5, margin: "0 0 12px" }}>Your last 20 bets — 15 shown, scroll for the rest. Your full bet history is in your Profile. Tap a bet for its stake, time and trap grid.</p>
        {/* BC.Game-style history: header Game | Multiplier | Profit, one spacious card per bet.
            Scroll box height is EXACTLY 15 rows by construction: every collapsed row is a fixed
            68px tall (height + border-box, single-line nowrap face, so phone wrapping cannot
            change it) and the grid gap is 6px: 15 x 68 + 14 x 6 = 1104px. Rows 16-20 scroll
            inside the box at every width. An expanded row grows to auto height (detail only). */}
        {history.length === 0 && <div style={{ color: "#a8a29e", fontSize: 13.5 }}>No Tower Legend bets yet — your finished climbs will appear here with their full trap grids.</div>}
        {history.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", padding: "0 14px 8px", color: "#a8a29e", fontSize: 12, fontWeight: 700, letterSpacing: 0.4 }}>
            <span>Game</span>
            <span style={{ textAlign: "center" }}>Multiplier</span>
            <span style={{ textAlign: "right" }}>Profit</span>
          </div>
        )}
        <div style={{ display: "grid", gap: 6, maxHeight: 1104, overflowY: "auto", overscrollBehavior: "contain", paddingRight: 4 }}>
          {history.map((b) => {
            const won = b.state === "cashed_out";
            const diffKey = b.result?.difficulty ?? b.params.difficulty ?? "easy";
            return (
              <div key={b.id} style={{ background: "#0c0a09", borderRadius: 14, padding: detailId === b.id ? "12px 14px" : "0 14px", fontSize: 14, boxSizing: "border-box", height: detailId === b.id ? "auto" : 68, overflow: detailId === b.id ? "visible" : "hidden", flexShrink: 0, display: "flex", flexDirection: "column", justifyContent: "center" }}>
                <div onClick={() => setDetailId(detailId === b.id ? null : b.id)} style={{ display: "grid", gridTemplateColumns: "auto 1fr auto", alignItems: "center", gap: 8, whiteSpace: "nowrap", overflow: "hidden", cursor: "pointer" }} role="button" aria-label="Bet details">
                  <span style={{ display: "flex", alignItems: "center", gap: 9, fontWeight: 800, minWidth: 0 }}>
                    <span aria-hidden style={{ background: "#292524", borderRadius: 9, width: 34, height: 34, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 17, flexShrink: 0 }}>🗼</span>
                    Tower Legend
                  </span>
                  <span style={{ textAlign: "center", fontWeight: 800, color: isMaxWin(b, limits.maxPayout) ? "#facc15" : won ? "#fafaf9" : "#a8a29e" }}>{isMaxWin(b, limits.maxPayout) ? "🏆 Max win" : mult(b.result?.multiplierCents ?? 0)}</span>
                  {won
                    ? <span style={{ textAlign: "right", color: "#4ade80", fontWeight: 900 }}>+{b.payout - b.stake} pts</span>
                    : <span style={{ textAlign: "right", color: "#d6d3d1", fontWeight: 800 }}>−{b.stake} pts</span>}
                </div>
                {detailId === b.id && (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ color: "#d6d3d1", fontSize: 13 }}>
                      Stake {b.stake} pts · {TOWER_DIFFICULTIES[diffKey].label} · {b.result?.cleared ?? 0} floors cleared{won ? ` · paid out ${b.payout} pts` : " · busted"}{isMaxWin(b, limits.maxPayout) ? " · 🏆 Max win" : ""}
                    </div>
                    <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 4 }}>{new Date(b.createdAt).toLocaleString()}</div>
                    {b.result?.board && (
                      <>
                        <BoardGrid diff={diffKey} board={b.result.board} picks={b.result.picks ?? []} />
                        <button type="button" onClick={() => void verifyBet(b)} style={{ background: "none", border: 0, color: "#fb923c", fontWeight: 800, cursor: "pointer", padding: "8px 0 0", fontSize: 12.5 }}>Verify fairness</button>
                        {verifyOut[b.id] && <div style={{ color: "#d6d3d1", fontSize: 12.5, marginTop: 2 }}>{verifyOut[b.id]}</div>}
                      </>
                    )}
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
                      Tower Legend is a 9-floor climb. Pick one tile per floor: a safe tile lights the next floor and grows your multiplier, a trap busts the tower and loses the stake. Cash out any time after the first cleared floor. Five difficulties trade tiles against traps — Easy has 4 tiles and 1 trap per row, Nightmare has 4 tiles and 3 traps, so a single safe tile carries the whole climb.
                    </p>
                  )}
                  {topic === tp.id && tp.id === "fairness" && <FairnessContent limits={limits} />}
                  {topic === tp.id && tp.id === "max" && (
                    <p style={{ color: "#d6d3d1", fontSize: 14, lineHeight: 1.65, margin: "0 0 12px" }}>
                      The most a single bet can pay is {limits.maxPayout.toLocaleString()} pts. Stakes run from {limits.minStake} to {limits.maxStake.toLocaleString()} pts. If a cleared floor would take your payout to the maximum, the bet cashes out automatically at the maximum.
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
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>A = half stake · S = double stake · Space = cash out · P = pick a tile (random). Works when you are not typing in a field. Off by default.</p>
              </div>
              <div style={{ background: "#0c0a09", borderRadius: 12, padding: "4px 14px" }}>
                <button type="button" onClick={() => setInstantOn(!instantOn)} aria-pressed={instantOn} style={{ all: "unset", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", fontWeight: 800, padding: "10px 0" }}>
                  <span>⚡ Instant Bet</span>
                  <span style={{ background: instantOn ? "#22c55e" : "#44403c", color: "#fff", borderRadius: 999, padding: "3px 12px", fontSize: 12.5 }}>{instantOn ? "On" : "Off"}</span>
                </button>
                <p style={{ color: "#a8a29e", fontSize: 12.5, lineHeight: 1.6, margin: "0 0 10px" }}>On: picks settle the moment the server answers — no reveal animation. Off: normal pick animation. Shared with Limbo (same setting).</p>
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
            <div style={{ color: "#a8a29e", fontSize: 12.5, marginBottom: 12 }}>Tower Legend · this session</div>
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
            <div style={{ color: "#a8a29e", fontSize: 12, marginTop: 10, textAlign: "center" }}>Counts your Tower Legend bets from when this page opened, or from the last reset.</div>
          </div>
        </div>
      )}
    </div>
  );
}
